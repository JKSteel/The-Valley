// Close-range ground shading, shared by the terrain and the trail tread.
// Requires NOISE_GLSL, and the uHeight, uField and uTexel uniforms.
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

// Slope of a cubic B-spline through the heightmap. Linear filtering has a crease
// along every texel edge, and at head height those creases read as flat facets.
vec3 smoothNormal(vec2 wp) {
  vec2 g = (wp - uField.x) / uTexel - 0.5;
  ivec2 base = ivec2(floor(g));
  vec2 f = g - floor(g), f2 = f * f, f3 = f2 * f;

  vec2 w0 = (1.0 - 3.0 * f + 3.0 * f2 - f3) / 6.0;
  vec2 w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0;
  vec2 w2 = (1.0 + 3.0 * f + 3.0 * f2 - 3.0 * f3) / 6.0;
  vec2 w3 = f3 / 6.0;

  vec2 d0 = -(1.0 - f) * (1.0 - f) / 2.0;
  vec2 d1 = (3.0 * f2 - 4.0 * f) / 2.0;
  vec2 d2 = (1.0 + 2.0 * f - 3.0 * f2) / 2.0;
  vec2 d3 = f2 / 2.0;

  mat4 h;
  for (int j = 0; j < 4; j++) {
    for (int i = 0; i < 4; i++) {
      h[j][i] = texelFetch(uHeight, base + ivec2(i - 1, j - 1), 0).r;
    }
  }

  vec4 wx = vec4(w0.x, w1.x, w2.x, w3.x), wz = vec4(w0.y, w1.y, w2.y, w3.y);
  vec4 dx = vec4(d0.x, d1.x, d2.x, d3.x), dz = vec4(d0.y, d1.y, d2.y, d3.y);
  float gx = dot(wz, vec4(dot(dx, h[0]), dot(dx, h[1]), dot(dx, h[2]), dot(dx, h[3])));
  float gz = dot(dz, vec4(dot(wx, h[0]), dot(wx, h[1]), dot(wx, h[2]), dot(wx, h[3])));
  return normalize(vec3(-gx / uTexel, 1.0, -gz / uTexel));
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
