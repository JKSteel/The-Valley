import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CELL, groundSampler, splineSampler } from '../src/ground-grid.js';
import { bumpsAt, createGroundHeight } from '../src/ground-height.js';
import { bakeTrailField } from '../src/trail-field.js';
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

test('the head rides real bumps, averages what the legs absorb, and clears a crest', () => {
  // A 5 m wave along the first leg is followed nearly in full.
  const wave = (x) => 0.5 * Math.sin(2 * Math.PI * x / 5);
  const rolling = new TrailWalk(squareLoop(), wave, 12);
  const at = (s) => rolling.poseAt(s);
  assert.ok(Math.abs(at(21.25).y - wave(at(21.25).x)) < 0.2);

  // A ripple much shorter than a stride is mostly smoothed away.
  const fine = (x) => 0.2 * Math.sin(2 * Math.PI * x / 0.5);
  const smoothed = new TrailWalk(squareLoop(), fine, 12);
  assert.ok(Math.abs(smoothed.poseAt(20.125).y) < 0.05);

  // A steady slope is not lowered or raised by the averaging.
  const slope = new TrailWalk(squareLoop(), (x) => x * 0.5, 12);
  const on = slope.poseAt(20);
  assert.ok(Math.abs(on.y - on.x * 0.5) < 1e-9);

  // A spike taller than the averaging could cope with still clears the eye.
  const spike = (x, z) => (Math.abs(x - 20) < 0.1 && Math.abs(z) < 2 ? 9 : 0);
  const pose = new TrailWalk(squareLoop(), spike, 12).poseAt(20);
  assert.ok(pose.y + CAMERA.eyeHeight - spike(pose.x, pose.z) >= CAMERA.trailMinHead - 1e-9);
});

test('a wider ride smooths bumps further without moving the walker', () => {
  const walk = new TrailWalk(squareLoop(), (x) => Math.sin(x), 12);
  const narrow = walk.poseAt(21, {}, 1), wide = walk.poseAt(21, {}, 8);
  assert.equal(narrow.x, wide.x);
  assert.ok(Math.abs(wide.y) < Math.abs(narrow.y));
});

test('the spline surface is continuous and flat ground stays flat', () => {
  const flat = splineSampler(() => 7);
  assert.ok(Math.abs(flat(123.4, -56.7) - 7) < 1e-9);

  const hash = (x, z) => ((x * 73856093) ^ (z * 19349663)) % 11;
  const bumpy = splineSampler(hash);
  for (let x = -40; x < 40; x += CELL) {
    const step = Math.abs(bumpy(x + 1e-4, 3.3) - bumpy(x - 1e-4, 3.3));
    assert.ok(step < 0.01, String(step));
  }
});

const BANDS = altitudeBands(2000, 2900);

test('bumps vanish at the shore, soften in snow, and repeat exactly', () => {
  assert.equal(bumpsAt(30, 40, 0, BANDS), 0);
  assert.equal(bumpsAt(30, 40, 2200, BANDS), bumpsAt(30, 40, 2200, BANDS));

  const spread = (base) => {
    let sum = 0;
    for (let i = 0; i < 400; i++) sum += Math.abs(bumpsAt(i * 3.3, i * 1.7, base, BANDS));
    return sum / 400;
  };
  assert.ok(spread(2900) < spread(2500));
  assert.ok(spread(2500) > 0.3);

  const ground = createGroundHeight(() => 2500, BANDS);
  assert.equal(ground(10, 20), 2500 + bumpsAt(10, 20, 2500, BANDS));
});

test('the trail field is signed, and filtering recovers the line between texels', () => {
  // A circle of radius 100, on a grid with a 10 m texel like the real field's 9 m.
  const n = 256, res = 64, size = 640, min = -size / 2, reach = 24;
  const xs = Array.from({ length: n }, (_, i) => 100 * Math.cos(2 * Math.PI * i / n));
  const zs = Array.from({ length: n }, (_, i) => 100 * Math.sin(2 * Math.PI * i / n));
  const field = bakeTrailField(xs, zs, { res, min, size, reach });
  const signed = (i, j) => (field[j * res + i] / 255 - 0.5) * 2 * reach;

  const toIndex = (v) => (v - min) / (size / res) - 0.5;
  const at = (x, z) => {
    const gx = toIndex(x), gz = toIndex(z);
    const i = Math.floor(gx), j = Math.floor(gz), fx = gx - i, fz = gz - j;
    return (signed(i, j) * (1 - fx) + signed(i + 1, j) * fx) * (1 - fz) +
           (signed(i, j + 1) * (1 - fx) + signed(i + 1, j + 1) * fx) * fz;
  };

  // Negative inside, positive outside, saturated well away from the line.
  assert.equal(signed(Math.round(toIndex(0)), Math.round(toIndex(0))), -reach);
  assert.equal(signed(0, 0), reach);

  for (let a = 0; a < 40; a++) {
    const angle = 2 * Math.PI * a / 40;
    for (const radius of [97, 100, 103]) {
      const value = at(radius * Math.cos(angle), radius * Math.sin(angle));
      assert.ok(Math.abs(value - (radius - 100)) < 0.6, `${radius}: ${value}`);
    }
  }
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

test('markers stand off the line, on both sides, and avoid a hairpin strand', () => {
  const walk = new TrailWalk(squareLoop(), () => 0, 12);
  const posts = walk.markers(20, 1.8);
  assert.equal(posts.length, 16);
  assert.ok(posts.some(post => post.side > 0) && posts.some(post => post.side < 0));
  for (const post of posts) {
    let nearest = Infinity;
    for (let i = 0; i < walk.count; i++) nearest = Math.min(nearest, Math.hypot(walk.x[i] - post.x, walk.z[i] - post.z));
    assert.ok(nearest > 1.27, String(nearest));
  }

  // Two strands 2 m apart: a post can only stand on the outer side of each.
  const n = 80;
  const hairpin = [
    ...Array.from({ length: n }, (_, i) => ({ x: i * 2, z: 0, h: 0 })),
    ...Array.from({ length: n }, (_, i) => ({ x: (n - 1 - i) * 2, z: 2, h: 0 })),
  ];
  const narrow = new TrailWalk(hairpin, () => 0, 2);
  for (const post of narrow.markers(30, 1.8)) {
    for (let i = 0; i < narrow.count; i++) {
      assert.ok(Math.hypot(narrow.x[i] - post.x, narrow.z[i] - post.z) >= 1.8 * Math.SQRT1_2 - 1e-9);
    }
  }
});

test('joining finds the closest part of the walk', () => {
  const walk = new TrailWalk(squareLoop(), () => 0, 12);
  const s = walk.nearestDistance(40, -5);
  const pose = walk.poseAt(s);
  assert.ok(Math.hypot(pose.x - 40, pose.z) < 2);
});
