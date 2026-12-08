// Solves the ridge trail against a CPU mirror of the terrain and reports
// whether the result is actually walkable.  node tools/check-trail.js
//
// Re-run after touching MOUNTAIN, TRAIL or the radial profile — mountain
// roughness and route quality are tightly coupled, and it is easy to make the
// range look better while quietly making the track a scramble.

import { solveRidgeTrail, treadPositions } from '../src/trail-route.js';
import { TrailWalk, paceFactor } from '../src/trail-walk.js';
import { CAMERA, TRAIL } from '../src/config.js';
import { createGroundSampler } from './terrain-mirror.js';

const deg = (grade) => Math.atan(grade) * 180 / Math.PI;
const pct = (n, d) => ((n / d) * 100).toFixed(0) + '%';

const t0 = Date.now();
const ground = createGroundSampler();
const { points, stats } = solveRidgeTrail(ground);
const elapsed = Date.now() - t0;

console.log(`solved ${points.length} stations in ${elapsed} ms\n`);
console.log(`  length           ${(stats.length / 1000).toFixed(1)} km`);
console.log(`  ascent           ${stats.ascent.toFixed(0)} m   descent ${stats.descent.toFixed(0)} m`);
console.log(`  altitude         ${stats.minY.toFixed(0)} m to ${stats.maxY.toFixed(0)} m`);
console.log(`  median grade     ${deg(stats.medianGrade).toFixed(1)} deg`);
console.log(`  95th pct grade   ${deg(stats.p95Grade).toFixed(1)} deg`);
console.log(`  99th pct grade   ${deg(stats.p99Grade).toFixed(1)} deg`);
console.log(`  steepest         ${deg(stats.steepestGrade).toFixed(1)} deg  ` +
            `(cap ${deg(stats.gradeCap).toFixed(1)} deg)`);
console.log(`  mean below crest ${stats.meanBelowCrest.toFixed(0)} m`);

// Thresholds pitched at a DOC alpine route: sustained walking grade, pinches
// that may be a real scramble, and a line that stays on the skyline rather than
// escaping to easier ground below.
const ribbon = treadPositions(points);
const midpoint = (i, axis) => (ribbon[6 * i + axis] + ribbon[6 * i + 3 + axis]) / 2;
let maxTread = 0, maxWalk = 0;
for (let i = 0; i < points.length; i++) {
  const j = (i + 1) % points.length;
  const x = midpoint(i, 0), z = midpoint(i, 2);
  const nextX = midpoint(j, 0), nextZ = midpoint(j, 2);
  const run = Math.hypot(nextX - x, nextZ - z);
  maxTread = Math.max(maxTread, Math.abs(midpoint(j, 1) - midpoint(i, 1)) / run);
  maxWalk = Math.max(maxWalk, Math.abs(ground(nextX, nextZ) - ground(x, z)) / run);
}
console.log(`  finished tread   ${deg(maxTread).toFixed(3)} deg, walking surface ${deg(maxWalk).toFixed(3)} deg`);

// The line the camera actually takes, sampled the way a walker experiences it.
const walk = new TrailWalk(points, ground, CAMERA.trailLookRadius);
let minEye = Infinity, maxEye = 0, maxTurn = 0, maxOffset = 0, floatingMetres = 0;
let previous = walk.poseAt(0);
for (let s = 1; s < walk.length; s++) {
  const pose = walk.poseAt(s);
  const eye = pose.y + CAMERA.eyeHeight - ground(pose.x, pose.z);
  minEye = Math.min(minEye, eye);
  maxEye = Math.max(maxEye, eye);
  if (eye > CAMERA.eyeHeight + 2) floatingMetres++;
  const turn = Math.abs(Math.atan2(previous.tx * pose.tz - previous.tz * pose.tx,
                                   previous.tx * pose.tx + previous.tz * pose.tz));
  maxTurn = Math.max(maxTurn, turn * 180 / Math.PI * CAMERA.trailSpeed);
  previous = pose;
}
let minEyeOverTread = Infinity;
for (let i = 0; i < points.length; i++) {
  const offset = Math.hypot(walk.x[i] - points[i].x, walk.z[i] - points[i].z);
  maxOffset = Math.max(maxOffset, offset);
  // Only where the walk is actually over the tread; a rounded corner leaves it.
  if (offset <= TRAIL.width / 2) {
    minEyeOverTread = Math.min(minEyeOverTread, walk.y[i] + CAMERA.eyeHeight - (points[i].h + TRAIL.lift));
  }
}
const lapHours = walk.length / CAMERA.trailSpeed / 3600;
console.log(`  walk lap         ${(walk.length / 1000).toFixed(1)} km, ${lapHours.toFixed(1)} h at ${CAMERA.trailSpeed} m/s, ` +
            `${(lapHours * 60 / 64).toFixed(1)} min at 64x`);
console.log(`  walk line        ${maxOffset.toFixed(2)} m furthest from the tread centre, ` +
            `eye ${minEye.toFixed(2)} to ${maxEye.toFixed(2)} m above ground, ${minEyeOverTread.toFixed(2)} m minimum above tread`);
console.log(`  walk gaze        ${maxTurn.toFixed(2)} deg/s fastest turn at walking pace`);

const sides = Array.from(walk.side).sort((a, b) => a - b);
const sidePct = (p) => sides[Math.floor(sides.length * p)].toFixed(0);
const sidehillLength = walk.sidehills.reduce((total, section) => total + section.length, 0);
console.log(`  side slope       ${sidePct(0.5)} / ${sidePct(0.9)} / ${sidePct(0.99)} deg at p50 / p90 / p99`);
console.log(`  sidehills        ${walk.sidehills.length} over ${TRAIL.sidehillDeg} deg, ` +
            `${(sidehillLength / 1000).toFixed(1)} km in total, longest ` +
            `${Math.max(0, ...walk.sidehills.map(s => s.length)).toFixed(0)} m`);

let lapSeconds = 0;
for (let i = 0; i < walk.count; i++) {
  lapSeconds += (walk.at[i + 1] - walk.at[i]) / (CAMERA.trailSpeed * paceFactor(walk.climb[i]));
}
console.log(`  paced lap        ${(lapSeconds / 3600).toFixed(1)} h, ` +
            `${(lapSeconds / 64 / 60).toFixed(1)} min at 64x`);

const checks = [
  ['closes the loop',       Math.hypot(points[0].x - points.at(-1).x,
                                       points[0].z - points.at(-1).z) <= TRAIL.station + 1e-6],
  ['median grade < 12 deg', deg(stats.medianGrade) < 12],
  ['95th pct < 34 deg',     deg(stats.p95Grade) < 34],
  ['99th pct < 38 deg',     deg(stats.p99Grade) < 38],
  ['finished tread within configured cap', maxTread <= TRAIL.maxGrade + 1e-6],
  ['walking surface within configured cap', maxWalk <= TRAIL.maxGrade + 1e-6],
  ['stays near the crest',  stats.meanBelowCrest < 320],
  ['ascent is plausible',   stats.ascent > 1500 && stats.ascent < 30000],
  ['eye clears the ground and near plane', minEye > CAMERA.near],
  ['eye rarely floats over dips in the ground', floatingMetres < 0.005 * walk.length && maxEye < CAMERA.eyeHeight + 5],
  ['eye clears the tread and near plane', minEyeOverTread > CAMERA.near],
  ['gaze turns gently at walking pace', maxTurn < 5],
];

console.log();
let failed = false;
for (const [label, ok] of checks) {
  console.log(`  ${ok ? ' ok ' : 'BAD '} ${label}`);
  failed ||= !ok;
}

// The shape of the distribution matters more than any single number.
const buckets = new Array(8).fill(0);
for (let i = 0; i < points.length; i++) {
  const p = points[i], q = points[(i + 1) % points.length];
  const horiz = Math.hypot(q.x - p.x, q.z - p.z);
  buckets[Math.min(Math.floor(deg(horiz > 0 ? Math.abs(q.h - p.h) / horiz : 0) / 5), 7)]++;
}
console.log('\n  grade distribution');
buckets.forEach((n, i) => {
  const label = i === 7 ? '35+' : `${i * 5}-${i * 5 + 5}`;
  console.log(`    ${label.padStart(5)} deg ` +
              `${'#'.repeat(Math.round(n / points.length * 50)).padEnd(50)} ${pct(n, points.length)}`);
});

console.log(failed ? '\nROUTE UNSATISFACTORY' : '\nroute is walkable');
process.exit(failed ? 1 : 0);
