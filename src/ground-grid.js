import { WORLD } from './config.js';

export const FIELD_RES = 4096;
export const FIELD_SIZE = WORLD.coastRadius * 2.5;
export const CELL = FIELD_SIZE / FIELD_RES;
// Vertex (0, 0) is the centre of a texel. Every coarser grid uses a subset.
export const FIELD_MIN = -FIELD_SIZE / 2 - CELL / 2;
export const HEIGHT_SCALE = 8; // signed 16-bit eighths of a metre

// Same diagonal as buildLevelGeometry: lower-right to upper-left in X/Z.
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
