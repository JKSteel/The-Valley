// Close-range ground shading, shared by the terrain and the trail tread.
// Requires NOISE_GLSL and GROUND_HEIGHT_GLSL.
//
// Everything is a pure function of world position, so there is nothing to load
// or stream and it costs the same at any walking speed. Each layer fades by its
// own size on screen rather than by zone, which leaves no edge to see and stops
// noise fizzing once it is smaller than a pixel.
//
// Noise takes rel, the position relative to the camera, because a 32-bit world
// position ten kilometres from the origin has little precision left for noise
// this fine.
export const GROUND_DETAIL_GLSL = /* glsl */`
vec3 coarseNormal(vec2 wp) {
  vec2 uv = (wp - uField.x) / uField.y;
  float du = uTexel / uField.y;
  float hL = texture2D(uHeight, uv - vec2(du, 0.0)).r;
  float hR = texture2D(uHeight, uv + vec2(du, 0.0)).r;
  float hD = texture2D(uHeight, uv - vec2(0.0, du)).r;
  float hU = texture2D(uHeight, uv + vec2(0.0, du)).r;
  return normalize(vec3(hL - hR, 2.0 * uTexel, hD - hU));
}

vec3 smoothNormal(vec2 wp) {
  vec2 slope;
  splineGround(wp, slope);
  return normalize(vec3(-slope.x, 1.0, -slope.y));
}

// Far ground cannot show the difference, so it keeps the cheap version.
vec3 groundNormal(vec2 wp, float dist) {
  float far = smoothstep(1200.0, 2400.0, dist);
  vec3 coarse = coarseNormal(wp);
  return far >= 1.0 ? coarse : normalize(mix(smoothNormal(wp), coarse, far));
}

// World metres one pixel covers along the ground, longest where the view grazes it.
// Worked out from the smooth normal rather than dFdx: screen derivatives jump at
// every mesh triangle, and fades driven by them draw the triangles back in. The
// pixel angle is a fixed estimate, 58 degrees across roughly 900 pixels; only the
// point where each layer fades depends on it.
float viewFacing(vec3 worldPos, vec3 n) {
  return abs(dot(n, normalize(cameraPosition - worldPos)));
}

float pixelFootprint(float facing, float dist) {
  return dist * 0.00115 / max(facing, 0.08);
}

// Contrast to keep where the view grazes the ground. Foreshortening stretches any
// noise blob sideways, and only the coarse octaves are left by then, so at low
// angles it draws arcs around the viewer. Textures dodge this with anisotropic
// filtering; procedural noise cannot, so it fades out instead.
float grazingFade(float facing) {
  return 0.15 + 0.85 * smoothstep(0.10, 0.42, facing);
}

// 1 while noise of this frequency spans several pixels, 0 before it can alias.
float resolved(float frequency, float footprint) {
  return 1.0 - smoothstep(0.12, 0.32, frequency * footprint);
}

// About 37 degrees: turning each octave keeps their lattices from lining up.
const mat2 OCTAVE_TURN = mat2(0.8, 0.6, -0.6, 0.8);

// Noise at a world position given relative to the camera. The whole cell count
// comes from the camera, leaving a small and exact offset within the cell.
vec3 worldNoise(vec2 rel, float frequency, mat2 turn, float seed) {
  vec2 camera = turn * cameraPosition.xz * frequency + seed;
  vec2 cell = floor(camera);
  vec2 local = turn * rel * frequency + (camera - cell);
  return gradientNoise(cell + floor(local), fract(local));
}

// Tilts a normal by several octaves of noise, starting at the given frequency.
vec3 bumpNormal(vec3 n, vec2 rel, float frequency, float strength, float footprint) {
  vec2 g = vec2(0.0);
  mat2 turn = mat2(1.0);
  float a = 1.0;
  for (int i = 0; i < 4; i++) {
    float seen = resolved(frequency, footprint);
    if (seen > 0.0) {
      vec3 d = worldNoise(rel, frequency, turn, float(i) * 17.0);
      g += a * seen * (d.yz * turn);   // transposed, back into world axes
    }
    frequency *= 2.7;
    a *= 0.62;
    turn = OCTAVE_TURN * turn;
  }
  return normalize(n + vec3(-g.x, 0.0, -g.y) * strength);
}

// Wind-carved ripples, in the fixed direction the wind blows. Round noise on open
// snow draws arcs around the viewer however faint it is, because foreshortening
// flattens every blob toward them. These are long already, and point the same way
// wherever you stand.
const mat2 WIND = mat2(0.94, -0.094, 0.34, 0.26);   // squeezes 1:3.6 along a bearing

float sastrugi(vec2 rel, float footprint) {
  float sum = 0.0;
  float frequency = 0.8, a = 1.0;
  mat2 turn = WIND;
  for (int i = 0; i < 5; i++) {
    float seen = resolved(frequency, footprint);
    if (seen > 0.0) sum += a * seen * worldNoise(rel, frequency, turn, float(i) * 13.0 + 3.0).x;
    frequency *= 3.1;
    a *= 0.6;
    turn = mat2(0.99, 0.14, -0.14, 0.99) * turn;
  }
  return sum;
}

// Noise about 0.5 with a spread near 0.15, flattening to 0.5 before it aliases.
float softNoise(vec2 rel, float frequency, float seed, float footprint) {
  float seen = resolved(frequency, footprint);
  if (seen <= 0.0) return 0.5;
  return 0.5 + seen * worldNoise(rel, frequency, OCTAVE_TURN, seed).x * 0.7;
}

// Multiplies albedo by small-scale variation: stones, tufts, lichen.
float speckle(vec2 rel, float frequency, float amount, float footprint) {
  return 1.0 + amount * 2.0 * (softNoise(rel, frequency, 41.0, footprint) - 0.5);
}
`;
