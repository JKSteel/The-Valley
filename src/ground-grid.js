import { WORLD } from './config.js';

export const FIELD_RES = 4096;
export const FIELD_SIZE = WORLD.coastRadius * 2.5;
export const CELL = FIELD_SIZE / FIELD_RES;
// Vertex (0, 0) is the centre of a texel. Every coarser grid uses a subset.
export const FIELD_MIN = -FIELD_SIZE / 2 - CELL / 2;
export const HEIGHT_SCALE = 8; // signed 16-bit eighths of a metre

// The route is solved on these flat triangles: lower-right to upper-left in X/Z.
export function groundSampler(vertexHeight) {
  return (x, z) => {
    const gx = x / CELL, gz = z / CELL;
    const ix = Math.floor(gx), iz = Math.floor(gz);
    const fx = gx - ix, fz = gz - iz;
    const b = vertexHeight(ix + 1, iz), d = vertexHeight(ix, iz + 1);
    if (fx + fz <= 1) {
      return vertexHeight(ix, iz) * (1 - fx - fz) + b * fx + d * fz;
    }
    return vertexHeight(ix + 1, iz + 1) * (fx + fz - 1) + b * (1 - fz) + d * (1 - fx);
  };
}

const splineWeights = (f) => {
  const f2 = f * f, f3 = f2 * f;
  return [(1 - 3 * f + 3 * f2 - f3) / 6, (4 - 6 * f2 + 3 * f3) / 6,
          (1 + 3 * f + 3 * f2 - 3 * f3) / 6, f3 / 6];
};

// The surface that is drawn: the cubic B-spline in GROUND_HEIGHT_GLSL.
export function splineSampler(vertexHeight) {
  return (x, z) => {
    const gx = x / CELL, gz = z / CELL;
    const ix = Math.floor(gx), iz = Math.floor(gz);
    const wx = splineWeights(gx - ix), wz = splineWeights(gz - iz);
    let sum = 0;
    for (let j = 0; j < 4; j++) {
      for (let i = 0; i < 4; i++) {
        sum += wx[i] * wz[j] * vertexHeight(ix + i - 1, iz + j - 1);
      }
    }
    return sum;
  };
}
