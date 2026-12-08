import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CELL, groundSampler } from '../src/ground-grid.js';
import { solveRidgeTrail } from '../src/trail-route.js';
import { TrailWalk } from '../src/trail-walk.js';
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

// A flat square loop: 40 stations a side, 2 m apart, with four right-angle corners.
function squareLoop() {
  const side = 40, spacing = 2, points = [];
  const edges = [[1, 0], [0, 1], [-1, 0], [0, -1]];
  let x = 0, z = 0;
  for (const [ex, ez] of edges) {
    for (let i = 0; i < side; i++) {
      points.push({ x, z, h: 10 });
      x += ex * spacing;
      z += ez * spacing;
    }
  }
  return points;
}

test('the walk covers ground at a constant rate and closes on itself', () => {
  const walk = new TrailWalk(squareLoop(), () => 0, 12);
  const a = walk.poseAt(5), b = walk.poseAt(6);
  assert.ok(Math.abs(Math.hypot(b.x - a.x, b.z - a.z) - 1) < 1e-9);

  const start = walk.poseAt(0), lap = walk.poseAt(walk.length);
  assert.ok(Math.hypot(lap.x - start.x, lap.z - start.z) < 1e-9);
  const before = walk.poseAt(-0.5), after = walk.poseAt(0.5);
  assert.ok(Math.hypot(after.x - before.x, after.z - before.z) < 1.01);
});

test('the gaze eases round a corner the position turns sharply', () => {
  const walk = new TrailWalk(squareLoop(), () => 0, 12);
  let steepest = 0, previous = walk.poseAt(0);
  for (let s = 0.25; s < walk.length; s += 0.25) {
    const pose = walk.poseAt(s);
    const turn = Math.abs(Math.atan2(
      previous.tx * pose.tz - previous.tz * pose.tx,
      previous.tx * pose.tx + previous.tz * pose.tz));
    steepest = Math.max(steepest, turn / 0.25);
    previous = pose;
  }
  // 90 degrees spread over tens of metres, not taken at one station.
  assert.ok(steepest * 180 / Math.PI < 8, String(steepest * 180 / Math.PI));
});

test('the walk stands on whichever is higher, tread or ground', () => {
  assert.equal(new TrailWalk(squareLoop(), () => 0, 12).poseAt(20).y, 10);
  assert.equal(new TrailWalk(squareLoop(), () => 15, 12).poseAt(20).y, 15);
});

test('the walk clears a sharp crest but keeps its height on a steady slope', () => {
  const crest = squareLoop().map((p, i) => ({ ...p, h: i === 20 ? 14 : 10 }));
  const peak = new TrailWalk(crest, () => 0, 12);
  assert.ok(peak.y[20] >= 14 - 1e-9);
  assert.equal(new TrailWalk(squareLoop(), () => 0, 12).y[60], 10);
});

test('joining finds the closest part of the walk', () => {
  const walk = new TrailWalk(squareLoop(), () => 0, 12);
  const s = walk.nearestDistance(40, -5);
  const pose = walk.poseAt(s);
  assert.ok(Math.hypot(pose.x - 40, pose.z) < 2);
});
