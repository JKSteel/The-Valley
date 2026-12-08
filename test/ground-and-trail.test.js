import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CELL, groundSampler } from '../src/ground-grid.js';
import { solveRidgeTrail } from '../src/trail-route.js';
import { TrailWalk, paceFactor } from '../src/trail-walk.js';
import { altitudeBands } from '../src/biome.glsl.js';
import { CAMERA, TRAIL } from '../src/config.js';

// Route fixtures below were built around a tight cap and no side-slope cost.
const ROUTE_FIXTURE = { ...TRAIL, maxGrade: 0.4, slopeWeight: 80, tiltWeight: 0 };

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
    ...ROUTE_FIXTURE, angularSamples: 4, radialCells: 4, bandHalfWidth: 3,
    maxLateralStep: 1, width: 0, station: 20, smoothPasses: 0,
  }, 4);
  assert.equal(points.length, 4);
  assert.equal(stats.gradeCap, ROUTE_FIXTURE.maxGrade);
  assert.ok(stats.steepestGrade <= ROUTE_FIXTURE.maxGrade);
});

test('a climb between solver stations diverts the finished ribbon', () => {
  // Two square loops have level corner stations. The inner loop crosses a
  // narrow hill on its closing segment. Only the outer loop is walkable.
  const height = (x, z) => Math.max(0, 1 - Math.hypot(x - 2, z + 2)) * 4;
  const { points, stats } = solveRidgeTrail(height, {
    ...ROUTE_FIXTURE, angularSamples: 4, radialCells: 2, bandHalfWidth: 2,
    maxLateralStep: 0, width: 0.2, station: 0.25, smoothPasses: 0,
  }, 6);
  assert.equal(stats.gradeCap, ROUTE_FIXTURE.maxGrade);
  assert.equal(points[0].x, 8);
  for (let i = 0; i < points.length; i++) {
    const p = points[i], q = points[(i + 1) % points.length];
    const distance = Math.hypot(q.x - p.x, q.z - p.z);
    assert.ok(distance <= 0.250001);
    assert.ok(Math.abs(q.h - p.h) <= ROUTE_FIXTURE.maxGrade * distance);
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

test('the walk stands on the ground under its own line', () => {
  assert.equal(new TrailWalk(squareLoop(), () => 15, 12).poseAt(20).y, 15);
});

test('the walk clears a sharp crest but keeps its height on a steady slope', () => {
  const crestAt = squareLoop()[20].x;
  const peak = new TrailWalk(squareLoop(), (x, z) => (Math.abs(x - crestAt) < 1e-6 && Math.abs(z) < 1e-6 ? 14 : 10), 12);
  assert.ok(peak.y[20] >= 14 - (CAMERA.eyeHeight - CAMERA.trailMinHead) - 1e-9);
  assert.equal(new TrailWalk(squareLoop(), () => 10, 12).y[60], 10);

  // A steady slope along an edge stays on the slope.
  const slope = new TrailWalk(squareLoop(), (x) => x * 0.5, 12);
  assert.ok(Math.abs(slope.y[20] - slope.x[20] * 0.5) < 1e-9);
});

test('pace holds near level, then slows and quickens symmetrically', () => {
  const { levelDeg, steepDeg, change } = CAMERA.trailPace;
  assert.equal(paceFactor(0), 1);
  assert.equal(paceFactor(levelDeg), 1);
  assert.equal(paceFactor(-levelDeg), 1);
  assert.ok(Math.abs(paceFactor(steepDeg) - (1 - change)) < 1e-9);
  assert.ok(Math.abs(paceFactor(-steepDeg) - (1 + change)) < 1e-9);
  assert.ok(Math.abs(paceFactor(20) + paceFactor(-20) - 2) < 1e-9);
  assert.ok(paceFactor(20) < 1 && paceFactor(-20) > 1);
});

test('pace follows height gained, not the hillside being crossed', () => {
  // Level track on a hillside rising steeply to one side.
  const hillside = (x, z) => 10 + x * 2;
  const contour = Array.from({ length: 160 }, (_, i) => ({ x: 0, z: i * 2, h: 10 }));
  contour.push(...Array.from({ length: 160 }, (_, i) => ({ x: 0.5, z: (160 - i) * 2, h: 10 })));
  const walk = new TrailWalk(contour, hillside, 12);
  const pose = walk.poseAt(100);
  assert.ok(Math.abs(pose.climb) < 0.5, String(pose.climb));
  assert.equal(paceFactor(pose.climb), 1);
  assert.ok(pose.side > 45, String(pose.side));

  // A real climb reads as positive, the matching descent as negative.
  const n = 160;
  const hilly = Array.from({ length: n }, (_, i) => {
    const a = 2 * Math.PI * i / n;
    return { x: 40 * Math.cos(a), z: 40 * Math.sin(a), h: 0 };
  });
  const loop = new TrailWalk(hilly, (x, z) => z / 2, 3);
  assert.ok(loop.poseAt(1).climb > 15);
  assert.ok(loop.poseAt(loop.length / 2).climb < -15);
});

test('sidehills are found, measured, and stepped through', () => {
  // A square loop whose eastern half crosses a 60 degree hillside. Walking the
  // two east-west legs, the hill rises across the direction of travel only on z.
  const n = 40 * 4;
  const steepZ = (x, z) => (x > 40 ? Math.tan(Math.PI / 3) * z : 0);
  const walk = new TrailWalk(squareLoop(), steepZ, 3);
  assert.ok(walk.sidehills.length >= 1);
  for (const section of walk.sidehills) {
    assert.ok(section.length >= TRAIL.sidehillMinimum);
    assert.ok(section.peak > TRAIL.sidehillDeg);
  }
  assert.equal(walk.count, n);

  const first = walk.nextSidehill(walk.sidehills[0].start - CAMERA.sidehillApproach - 5, 1);
  assert.equal(first, 0);
  // Standing on a landing point must move on, not pick the same section again.
  const landing = walk.sidehills[0].start - CAMERA.sidehillApproach;
  if (walk.sidehills.length > 1) assert.notEqual(walk.nextSidehill(landing, 1), 0);

  const flat = new TrailWalk(squareLoop(), () => 0, 3);
  assert.equal(flat.sidehills.length, 0);
  assert.equal(flat.nextSidehill(0, 1), -1);
});

test('altitude bands split the route range and reach full snow below its top', () => {
  const b = altitudeBands(2000, 2900);
  assert.equal(b.low, 2000);
  assert.equal(b.alpine, 2300);
  assert.equal(b.snow, 2600);
  assert.ok(b.snowFull > b.snow && b.snowFull < 2900);
});

test('joining finds the closest part of the walk', () => {
  const walk = new TrailWalk(squareLoop(), () => 0, 12);
  const s = walk.nearestDistance(40, -5);
  const pose = walk.poseAt(s);
  assert.ok(Math.hypot(pose.x - 40, pose.z) < 2);
});
