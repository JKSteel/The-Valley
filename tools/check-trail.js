// Solves the ridge trail against a CPU mirror of the terrain and reports
// whether the result is actually walkable.  node tools/check-trail.js
//
// Re-run after touching MOUNTAIN, TRAIL or the radial profile — mountain
// roughness and route quality are tightly coupled, and it is easy to make the
// range look better while quietly making the track a scramble.

import { solveRidgeTrail } from '../src/trail-route.js';
import { TrailWalk, paceFactor } from '../src/trail-walk.js';
import { altitudeBands } from '../src/biome.glsl.js';
import { createGroundHeight } from '../src/ground-height.js';
import { CAMERA, TRAIL } from '../src/config.js';
import { createGroundSamplers } from './terrain-mirror.js';

const deg = (grade) => Math.atan(grade) * 180 / Math.PI;
const pct = (n, d) => ((n / d) * 100).toFixed(0) + '%';

const t0 = Date.now();
const { sample: ground, smooth } = createGroundSamplers();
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
let maxTread = 0, maxWalk = 0;
for (let i = 0; i < points.length; i++) {
  const p = points[i], q = points[(i + 1) % points.length];
  const run = Math.hypot(q.x - p.x, q.z - p.z);
  maxTread = Math.max(maxTread, Math.abs(q.h - p.h) / run);
  maxWalk = Math.max(maxWalk, Math.abs(ground(q.x, q.z) - ground(p.x, p.z)) / run);
}
console.log(`  finished route   ${deg(maxTread).toFixed(3)} deg across its width, ${deg(maxWalk).toFixed(3)} deg down its centre`);

// The line the camera actually takes, sampled the way a walker experiences it.
const rendered = createGroundHeight(smooth, altitudeBands(stats.minY, stats.maxY));
const walk = new TrailWalk(points, rendered, CAMERA.trailLookRadius);
let minEye = Infinity, maxEye = 0, maxTurn = 0, maxOffset = 0;
const riseRates = [];
let previous = walk.poseAt(0);
for (let s = 1; s < walk.length; s++) {
  const pose = walk.poseAt(s);
  const eye = pose.y + CAMERA.eyeHeight - rendered(pose.x, pose.z);
  minEye = Math.min(minEye, eye);
  maxEye = Math.max(maxEye, eye);
  riseRates.push(Math.abs(pose.y - previous.y) * CAMERA.trailSpeed);
  const turn = Math.abs(Math.atan2(previous.tx * pose.tz - previous.tz * pose.tx,
                                   previous.tx * pose.tx + previous.tz * pose.tz));
  maxTurn = Math.max(maxTurn, turn * 180 / Math.PI * CAMERA.trailSpeed);
  previous = pose;
}
for (let i = 0; i < points.length; i++) {
  maxOffset = Math.max(maxOffset, Math.hypot(walk.x[i] - points[i].x, walk.z[i] - points[i].z));
}
riseRates.sort((a, b) => a - b);
const riseAt = (p) => riseRates[Math.floor(riseRates.length * p)].toFixed(2);
// Every marker should stand beside the track, wherever the track bends.
const posts = walk.markers(TRAIL.markerSpacing, TRAIL.markerOffset);
let nearestPost = Infinity;
for (const post of posts) {
  for (let i = 0; i < walk.count; i++) {
    const j = (i + 1) % walk.count;
    const ex = walk.x[j] - walk.x[i], ez = walk.z[j] - walk.z[i];
    const t = Math.max(0, Math.min(1, ((post.x - walk.x[i]) * ex + (post.z - walk.z[i]) * ez) / (ex * ex + ez * ez || 1)));
    nearestPost = Math.min(nearestPost, Math.hypot(post.x - walk.x[i] - t * ex, post.z - walk.z[i] - t * ez));
  }
}
const postsLeft = posts.filter(post => post.side < 0).length;
const lapHours = walk.length / CAMERA.trailSpeed / 3600;
console.log(`  walk lap         ${(walk.length / 1000).toFixed(1)} km, ${lapHours.toFixed(1)} h at ${CAMERA.trailSpeed} m/s, ` +
            `${(lapHours * 60 / 64).toFixed(1)} min at 64x`);
console.log(`  walk line        ${maxOffset.toFixed(2)} m furthest from the solved route, ` +
            `eye ${minEye.toFixed(2)} to ${maxEye.toFixed(2)} m above ground`);
console.log(`  head rises       ${riseAt(0.5)} / ${riseAt(0.99)} / ${riseRates.at(-1).toFixed(2)} m/s at p50 / p99 / max, walking`);
console.log(`  markers          ${posts.length}: ${postsLeft} left, ${posts.length - postsLeft} right, nearest ${nearestPost.toFixed(2)} m from the line`);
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
  ['route across its width within configured cap', maxTread <= TRAIL.maxGrade + 1e-6],
  ['route down its centre within configured cap', maxWalk <= TRAIL.maxGrade + 1e-6],
  ['stays near the crest',  stats.meanBelowCrest < 320],
  ['ascent is plausible',   stats.ascent > 1500 && stats.ascent < 30000],
  ['eye clears the ground and near plane', minEye >= CAMERA.trailMinHead - 1e-6],
  ['eye stays at walking height over the ground', maxEye < CAMERA.eyeHeight + 1],
  ['gaze turns gently at walking pace', maxTurn < 5],
  ['markers stand clear of the walked line', nearestPost > 1],
  ['markers are spread on both sides', postsLeft > 0.3 * posts.length && postsLeft < 0.7 * posts.length],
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
