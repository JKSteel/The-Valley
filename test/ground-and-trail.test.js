import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CELL, groundSampler } from '../src/ground-grid.js';
import { solveRidgeTrail } from '../src/trail-route.js';
import { TRAIL } from '../src/config.js';

test('ground queries follow both triangles of a cell at negative coordinates', () => {
  const vertices = [[0, 4], [8, 20]];
  const sample = groundSampler((x, z) => vertices[z + 1][x + 1]);
  const at = (u, v) => sample((u - 1) * CELL, (v - 1) * CELL);
  assert.equal(at(0, 0), 0);
  assert.equal(at(0.25, 0.25), 3);
  assert.equal(at(0.5, 0.5), 6);
  assert.equal(at(0.75, 0.75), 13);
});

test('a failed starting radius does not relax a feasible closed loop', () => {
  const rows = [[2, 9, 7, 2], [0, 7, 3, 8], [10, 11, 8, 9], [5, 5, 9, 1]];
  const sample = (x, z) => {
    const angle = (Math.round(Math.atan2(z, x) * 2 / Math.PI) + 4) % 4;
    return rows[angle][Math.round((Math.hypot(x, z) - 1) / 2)];
  };
  const { points, stats } = solveRidgeTrail(sample, {
    ...TRAIL, angularSamples: 4, radialCells: 4, bandHalfWidth: 3,
    maxLateralStep: 1, width: 0, station: 20, smoothPasses: 0,
  }, 4);
  assert.equal(points.length, 4);
  assert.equal(stats.gradeCap, TRAIL.maxGrade);
  assert.ok(stats.steepestGrade <= TRAIL.maxGrade);
});

test('a climb between solver stations diverts the finished ribbon', () => {
  // Two square loops have level corner stations. The inner loop crosses a
  // narrow hill on its closing segment. Only the outer loop is walkable.
  const height = (x, z) => Math.max(0, 1 - Math.hypot(x - 2, z + 2)) * 4;
  const { points, stats } = solveRidgeTrail(height, {
    ...TRAIL, angularSamples: 4, radialCells: 2, bandHalfWidth: 2,
    maxLateralStep: 0, width: 0.2, station: 0.25, smoothPasses: 0,
  }, 6);
  assert.equal(stats.gradeCap, TRAIL.maxGrade);
  assert.equal(points[0].x, 8);
  for (let i = 0; i < points.length; i++) {
    const p = points[i], q = points[(i + 1) % points.length];
    const distance = Math.hypot(q.x - p.x, q.z - p.z);
    assert.ok(distance <= 0.250001);
    assert.ok(Math.abs(q.h - p.h) <= TRAIL.maxGrade * distance);
  }
});
