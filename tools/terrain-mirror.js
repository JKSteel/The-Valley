// CPU mirror of terrain-height.glsl.js, for offline route work.
//
// It will not match the GPU bit for bit — float32 vs float64 in the hash — but
// it is the same function with the same statistics, which is what tuning the
// route weights needs. The shipped route is always solved against the real
// baked heightmap.

import { FIELD_RES, CELL, HEIGHT_SCALE, groundSampler, splineSampler } from '../src/ground-grid.js';
import { WORLD, MOUNTAIN } from '../src/config.js';

const fract = (x) => x - Math.floor(x);
const mix = (a, b, t) => a + (b - a) * t;

export function smoothstep(e0, e1, x) {
  const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1);
  return t * t * (3 - 2 * t);
}

function hash21(px, pz) {
  let x = fract(px * 0.1031), y = fract(pz * 0.1031), z = fract(px * 0.1031);
  const d = x * (y + 33.33) + y * (z + 33.33) + z * (x + 33.33);
  x += d; y += d; z += d;
  return fract((x + y) * z);
}

export function vnoise(px, pz) {
  const ix = Math.floor(px), iz = Math.floor(pz);
  const fx = px - ix, fz = pz - iz;
  const ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz);
  return mix(mix(hash21(ix, iz),     hash21(ix + 1, iz),     ux),
             mix(hash21(ix, iz + 1), hash21(ix + 1, iz + 1), ux), uz);
}

export function fbm(px, pz) {
  let a = 0.5, s = 0, norm = 0;
  for (let i = 0; i < 5; i++) {
    s += a * vnoise(px, pz); norm += a;
    px *= 2.03; pz *= 2.03; a *= 0.5;
  }
  return s / norm;
}

function ridged(px, pz) {
  let a = 1, s = 0, f = 1, norm = 0;
  for (let i = 0; i < MOUNTAIN.octaves; i++) {
    let n = vnoise(px * f, pz * f);
    n = 1 - Math.abs(n * 2 - 1);
    s += n * n * a;
    norm += a;
    f *= MOUNTAIN.lacunarity; a *= MOUNTAIN.roughness;
  }
  return s / norm;
}

export function terrainHeight(x, z) {
  const r = Math.hypot(x, z);
  const warpFade = 0.4 + 0.6 * (1 - smoothstep(WORLD.ridgeRadius, WORLD.coastRadius, r));
  const rw = r + (fbm(x * 0.00016, z * 0.00016) - 0.5) * 1800 * warpFade;

  const foot    = smoothstep(WORLD.valleyRadius, WORLD.foothillRadius, rw);
  const wall    = smoothstep(WORLD.foothillRadius, WORLD.ridgeRadius, rw);
  const descent = smoothstep(WORLD.ridgeRadius, WORLD.coastRadius, rw);
  const envelope = (foot * 0.10 + Math.pow(wall, 1.45) * 0.90) * (1 - descent);

  let h = WORLD.valleyFloorY + envelope * WORLD.ridgePeakY;
  h += ridged(x * MOUNTAIN.baseFrequency, z * MOUNTAIN.baseFrequency)
       * WORLD.ridgePeakY * MOUNTAIN.relief * envelope;
  h += (fbm(x * 0.00035, z * 0.00035) - 0.5) * 30 * (1 - foot);
  return mix(h, -140, smoothstep(WORLD.coastRadius, WORLD.coastRadius + 1400, rw));
}

// Lazily bake only the vertices visited by the offline trail and visibility checks.
export function createGroundSamplers() {
  const codes = new Uint16Array(FIELD_RES * FIELD_RES);
  const half = FIELD_RES / 2;
  const vertexHeight = (x, z) => {
    x = Math.max(-half, Math.min(half - 1, x));
    z = Math.max(-half, Math.min(half - 1, z));
    const i = (z + half) * FIELD_RES + x + half;
    if (!codes[i]) codes[i] = Math.max(0, Math.min(65535,
      Math.round(terrainHeight(x * CELL, z * CELL) * HEIGHT_SCALE) + 32768));
    return (codes[i] - 32768) / HEIGHT_SCALE;
  };
  return { sample: groundSampler(vertexHeight), smooth: splineSampler(vertexHeight) };
}

export const createGroundSampler = () => createGroundSamplers().sample;
