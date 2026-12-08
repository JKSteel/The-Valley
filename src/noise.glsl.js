// Shared noise. Included by the atmosphere (cirrus) and by the heightfield
// bake, so both stay in step.
export const NOISE_GLSL = /* glsl */`
// Uniform on [0,1). The obvious formulation — fract(p.x * p.y) after both have
// already been fract'd — returns a product of two uniforms, so it has mean 0.25
// and piles up near zero. Thresholds placed across 0..1 then only ever catch
// the tails.
float hash21(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i),                 hash21(i + vec2(1.0, 0.0)), u.x),
             mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x), u.y);
}

// Wrapped first: with lattice coordinates in the hundreds of thousands, which fine
// noise reaches 10 km from the origin, a 32-bit hash decays into smooth moire arcs.
vec2 hash22(vec2 p) {
  p = mod(p, 1024.0);
  vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.xx + q.yz) * q.zy) * 2.0 - 1.0;
}

// Gradient noise: value in x, derivatives in yz, roughly -0.7 to 0.7 about zero.
// Value noise lines up with its square lattice, which reads as a tartan once
// octaves stack close to the camera. Gradient noise has no such grain.
vec3 gradientNoise(vec2 i, vec2 f) {
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);

  vec2 ga = hash22(i), gb = hash22(i + vec2(1.0, 0.0));
  vec2 gc = hash22(i + vec2(0.0, 1.0)), gd = hash22(i + vec2(1.0, 1.0));
  float va = dot(ga, f), vb = dot(gb, f - vec2(1.0, 0.0));
  float vc = dot(gc, f - vec2(0.0, 1.0)), vd = dot(gd, f - vec2(1.0, 1.0));

  float k = va - vb - vc + vd;
  return vec3(
    va + u.x * (vb - va) + u.y * (vc - va) + u.x * u.y * k,
    ga + u.x * (gb - ga) + u.y * (gc - ga) + u.x * u.y * (ga - gb - gc + gd)
       + du * (u.yx * k + vec2(vb, vc) - va));
}

float fbm(vec2 p) {
  float a = 0.5, s = 0.0, norm = 0.0;
  for (int i = 0; i < 5; i++) { s += a * vnoise(p); norm += a; p *= 2.03; a *= 0.5; }
  return s / norm;   // normalised, so callers can reason about the distribution
}
`;
