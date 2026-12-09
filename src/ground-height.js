// The height of the ground, on the CPU and in the shaders.
//
// The mesh, the shading normal, the camera and the markers all read this one
// function, so they cannot disagree. It is a smooth spline through the baked
// heightmap, plus real bumps close to the camera.
//
// The bumps use an integer hash because it gives the same bits in JavaScript and
// GLSL. The fract hashes elsewhere round differently on the CPU, and here that
// would put the camera at a different height from the ground it is drawn on.

// Each octave fades out while the mesh around it can still draw it, so no level
// of detail ever holds a bump too small for its cells.
const OCTAVES = [
  { wavelength: 90.0, height: 3.20, full: 1200, gone: 2100, snow: 0.85, angle: 3.6 },
  { wavelength: 38.0, height: 1.80, full: 500, gone: 860, snow: 0.70, angle: 5.3 },
  { wavelength: 16.0, height: 0.62, full: 260, gone: 450, snow: 0.60, angle: 0.5 },
  { wavelength: 6.1,  height: 0.28, full: 68,  gone: 112,  snow: 0.40, angle: 1.7 },
  { wavelength: 2.3,  height: 0.10, full: 32,  gone: 54,  snow: 0.15, angle: 2.9 },
  { wavelength: 0.93, height: 0.04, full: 16,  gone: 28,  snow: 0.05, angle: 4.1 },
];

const TUSSOCK_SHARE = 0.72;   // bumps on tussock, relative to bare alpine ground
const BUMPS_REACH = Math.max(...OCTAVES.map(o => o.gone));

const smoothstep = (a, b, x) => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
};

function octaveHash(x, z, seed) {
  let h = Math.imul(x, 1597334677) ^ Math.imul(z, 381201580) ^ Math.imul(seed, 279879641);
  h ^= h >>> 16;
  h = Math.imul(h, 2246822519);
  h ^= h >>> 13;
  h = Math.imul(h, 3266489917);
  return (h ^ (h >>> 16)) >>> 0;
}

function gradientDot(cx, cz, seed, dx, dz) {
  const h = octaveHash(cx, cz, seed);
  return ((h & 65535) / 32767.5 - 1) * dx + ((h >>> 16) / 32767.5 - 1) * dz;
}

function noiseAt(px, pz, seed) {
  const cx = Math.floor(px), cz = Math.floor(pz);
  const fx = px - cx, fz = pz - cz;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
  const a = gradientDot(cx, cz, seed, fx, fz);
  const b = gradientDot(cx + 1, cz, seed, fx - 1, fz);
  const c = gradientDot(cx, cz + 1, seed, fx, fz - 1);
  const d = gradientDot(cx + 1, cz + 1, seed, fx - 1, fz - 1);
  return a + ux * (b - a) + uz * (c - a) + ux * uz * (a - b - c + d);
}

// Bare rock breaks into crests rather than rolling: the noise folded about zero.
// Lower down there are only outcrops through the tussock, and none through snow.
const TUSSOCK_CRAG = 0.35;
const cragShare = (height, bands) =>
  (TUSSOCK_CRAG + (1 - TUSSOCK_CRAG) * smoothstep(bands.alpine - 70, bands.alpine + 70, height)) *
  (1 - smoothstep(bands.snow, bands.snowFull, height));

// How much of an octave applies at a base height: nothing at the shore, so the
// waterline holds still, and mostly long drifts rather than fine lumps on snow.
function octaveScale(octave, height, bands) {
  const land = smoothstep(2, 12, height);
  const rock = TUSSOCK_SHARE + (1 - TUSSOCK_SHARE) * smoothstep(bands.alpine - 70, bands.alpine + 70, height);
  const snow = 1 + (octave.snow - 1) * smoothstep(bands.snow, bands.snowFull, height);
  return land * rock * snow;
}

export function bumpsAt(x, z, baseHeight, bands) {
  let sum = 0;
  const crag = cragShare(baseHeight, bands);
  OCTAVES.forEach((octave, i) => {
    const f = 1 / octave.wavelength;
    const cos = Math.cos(octave.angle), sin = Math.sin(octave.angle);
    const px = (cos * x - sin * z) * f, pz = (sin * x + cos * z) * f;
    const n = noiseAt(px, pz, i + 1);
    const shaped = n + ((0.2 - Math.abs(n)) * 1.6 - n) * crag;
    sum += 2 * octave.height * octaveScale(octave, baseHeight, bands) * shaped;
  });
  return sum;
}

// Full height at a point close to the camera, where every octave is at strength.
export function createGroundHeight(smoothHeight, bands) {
  return (x, z) => {
    const base = smoothHeight(x, z);
    return base + bumpsAt(x, z, base, bands);
  };
}

const glslList = (key) => `float[${OCTAVES.length}](${OCTAVES.map(o => o[key].toFixed(6)).join(', ')})`;

export const GROUND_HEIGHT_GLSL = /* glsl */`
uniform sampler2D uHeight;
uniform vec2  uField;      // world min, world size
uniform float uTexel;      // world metres per heightmap texel
uniform vec4  uBands;      // route low, alpine start, snow start, full snow

// Height of a cubic B-spline through the heightmap, with its slope. Bilinear
// filtering creases along every texel edge, which at head height reads as facets.
float splineGround(vec2 wp, out vec2 slope) {
  vec2 g = (wp - uField.x) / uTexel - 0.5;
  ivec2 base = ivec2(floor(g));
  vec2 f = g - floor(g), f2 = f * f, f3 = f2 * f;

  vec4 wx = vec4(1.0 - 3.0 * f.x + 3.0 * f2.x - f3.x, 4.0 - 6.0 * f2.x + 3.0 * f3.x,
                 1.0 + 3.0 * f.x + 3.0 * f2.x - 3.0 * f3.x, f3.x) / 6.0;
  vec4 wz = vec4(1.0 - 3.0 * f.y + 3.0 * f2.y - f3.y, 4.0 - 6.0 * f2.y + 3.0 * f3.y,
                 1.0 + 3.0 * f.y + 3.0 * f2.y - 3.0 * f3.y, f3.y) / 6.0;
  vec4 dx = vec4(-(1.0 - f.x) * (1.0 - f.x), 3.0 * f2.x - 4.0 * f.x,
                 1.0 + 2.0 * f.x - 3.0 * f2.x, f2.x) / 2.0;
  vec4 dz = vec4(-(1.0 - f.y) * (1.0 - f.y), 3.0 * f2.y - 4.0 * f.y,
                 1.0 + 2.0 * f.y - 3.0 * f2.y, f2.y) / 2.0;

  // The outer clipmap levels run past the edge of the field.
  ivec2 top = textureSize(uHeight, 0) - 1;
  mat4 h;
  for (int j = 0; j < 4; j++) {
    for (int i = 0; i < 4; i++) {
      h[j][i] = texelFetch(uHeight, clamp(base + ivec2(i - 1, j - 1), ivec2(0), top), 0).r;
    }
  }

  vec4 alongX = wx * h;    // one value per row, weighted across x
  slope = vec2(dot(wz, dx * h), dot(dz, alongX)) / uTexel;
  return dot(wz, alongX);
}

uint octaveHash(ivec2 c, int seed) {
  uint h = uint(c.x) * 1597334677u ^ uint(c.y) * 381201580u ^ uint(seed) * 279879641u;
  h ^= h >> 16u;
  h *= 2246822519u;
  h ^= h >> 13u;
  h *= 3266489917u;
  return h ^ (h >> 16u);
}

vec2 octaveGradient(ivec2 c, int seed) {
  uint h = octaveHash(c, seed);
  return vec2(float(h & 65535u), float(h >> 16u)) / 32767.5 - 1.0;
}

// Value in x, derivatives in yz.
vec3 octaveNoise(vec2 p, int seed) {
  vec2 cell = floor(p), f = p - cell;
  ivec2 c = ivec2(cell);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);

  vec2 ga = octaveGradient(c, seed), gb = octaveGradient(c + ivec2(1, 0), seed);
  vec2 gc = octaveGradient(c + ivec2(0, 1), seed), gd = octaveGradient(c + ivec2(1, 1), seed);
  float va = dot(ga, f), vb = dot(gb, f - vec2(1.0, 0.0));
  float vc = dot(gc, f - vec2(0.0, 1.0)), vd = dot(gd, f - vec2(1.0, 1.0));

  float k = va - vb - vc + vd;
  return vec3(
    va + u.x * (vb - va) + u.y * (vc - va) + u.x * u.y * k,
    ga + u.x * (gb - ga) + u.y * (gc - ga) + u.x * u.y * (ga - gb - gc + gd)
       + du * (u.yx * k + vec2(vb, vc) - va));
}

// Height of the bumps in x, its slope in yz. dist is horizontal, from the camera.
vec3 groundBumps(vec2 wp, float dist, float height) {
  vec3 sum = vec3(0.0);
  if (dist >= ${BUMPS_REACH.toFixed(1)}) return sum;

  const float WAVELENGTH[${OCTAVES.length}] = ${glslList('wavelength')};
  const float HEIGHT[${OCTAVES.length}] = ${glslList('height')};
  const float FULL[${OCTAVES.length}] = ${glslList('full')};
  const float GONE[${OCTAVES.length}] = ${glslList('gone')};
  const float SNOW[${OCTAVES.length}] = ${glslList('snow')};
  const float ANGLE[${OCTAVES.length}] = ${glslList('angle')};

  float land = smoothstep(2.0, 12.0, height);
  float rock = mix(${TUSSOCK_SHARE.toFixed(3)}, 1.0, smoothstep(uBands.y - 70.0, uBands.y + 70.0, height));
  float snowy = smoothstep(uBands.z, uBands.w, height);
  float crag = mix(${TUSSOCK_CRAG.toFixed(3)}, 1.0, smoothstep(uBands.y - 70.0, uBands.y + 70.0, height)) * (1.0 - snowy);

  for (int i = 0; i < ${OCTAVES.length}; i++) {
    float near = 1.0 - smoothstep(FULL[i], GONE[i], dist);
    if (near <= 0.0) continue;

    float f = 1.0 / WAVELENGTH[i];
    float c = cos(ANGLE[i]), s = sin(ANGLE[i]);
    vec3 n = octaveNoise(vec2(c * wp.x - s * wp.y, s * wp.x + c * wp.y) * f, i + 1);
    n = mix(n, vec3((0.2 - abs(n.x)) * 1.6, -sign(n.x) * 1.6 * n.yz), crag);

    float amount = 2.0 * HEIGHT[i] * near * land * rock * mix(1.0, SNOW[i], snowy);
    // The rotated derivative goes back into world axes.
    sum += amount * vec3(n.x, (c * n.y + s * n.z) * f, (c * n.z - s * n.y) * f);
  }
  return sum;
}
`;
