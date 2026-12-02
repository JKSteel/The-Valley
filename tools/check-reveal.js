// Check the reveal on the offline terrain mirror. Run with node tools/check-reveal.js.
import { CAMERA, ICE, MIST, WORLD } from '../src/config.js';
import { solveRidgeTrail } from '../src/trail-route.js';
import { createGroundSampler, fbm, vnoise, smoothstep } from './terrain-mirror.js';

const ground = createGroundSampler();
const H = MIST.halfHeight / Math.LN2;

// Crest of the shelf at this bearing, following the vertex displacement in ice-wall.js.
function wallTop(ux, uz) {
  const crest = fbm(ux * 9, uz * 9);
  const y = WORLD.iceWallBase + WORLD.iceWallHeight * (1 + ICE.topVariation * (crest - 0.5));
  const broad = fbm(ux * 9 + y * 0.00026, uz * 9 - y * 0.00016);
  const flute = 1 - Math.abs(2 * vnoise(ux * 150 + y * 0.0004, uz * 150 - y * 0.00024) - 1);
  const face = 0.45 * broad + 0.55 * smoothstep(0, 1, flute);
  const foot = 1 - smoothstep(80, 460, y);
  const relief = face * (1 - 0.8 * foot) + foot * ICE.foot / Math.max(1, ICE.displace);
  const radius = WORLD.iceWallRadius + (fbm(ux * 5, uz * 5) - 0.5) * ICE.waviness
               - (relief - 0.5) * ICE.displace;
  return { radius, y };
}

function transmittance(eye, target, horizontal) {
  const dist = Math.hypot(horizontal, target - eye);
  const change = (target - eye) / H;
  const baseline = MIST.density * Math.exp(-(eye - WORLD.valleyFloorY) / H);
  const mean = Math.abs(change) < 1e-6 ? 1 : -Math.expm1(-change) / change;
  return Math.exp(-baseline * dist * mean);
}

// Largest terrain protrusion above the line joining the eye to the target.
function obstruction(ux, uz, start, eye, target) {
  let highest = -Infinity;
  const length = target.radius - start;
  const steps = Math.ceil(length / 25);
  for (let i = 1; i < steps; i++) {
    const t = i / steps, r = start + length * t;
    highest = Math.max(highest, ground(ux * r, uz * r) - (eye + (target.y - eye) * t));
  }
  return highest;
}

// The far edge of the floor gives the wall sight line the longest run-up.
let wallMargin = Infinity, oceanMargin = Infinity;
for (let i = 0; i < 720; i++) {
  const angle = 2 * Math.PI * i / 720;
  const ux = Math.cos(angle), uz = Math.sin(angle);
  const start = -WORLD.valleyRadius, eye = ground(ux * start, uz * start) + CAMERA.eyeHeight;
  const wall = wallTop(ux, uz);
  const sea = { radius: (WORLD.coastRadius + wall.radius) / 2, y: 0 };
  wallMargin = Math.min(wallMargin, obstruction(ux, uz, start, eye, wall));
  oceanMargin = Math.min(oceanMargin, obstruction(ux, uz, start, eye, sea));
}

const { points } = solveRidgeTrail(ground);
const samples = 128;
let shoreViews = 0, seaViews = 0, wallViews = 0, both = 0;
for (let i = 0; i < samples; i++) {
  const p = points[Math.floor(i * points.length / samples)];
  const start = Math.hypot(p.x, p.z), ux = p.x / start, uz = p.z / start;
  const eye = ground(p.x, p.z) + CAMERA.eyeHeight;
  const wall = wallTop(ux, uz);
  const sea = { radius: (WORLD.coastRadius + wall.radius) / 2, y: 0 };
  const visible = target => obstruction(ux, uz, start, eye, target) <= 0 &&
    transmittance(eye, target.y, target.radius - start) >= 0.12;
  let shoreRadius = WORLD.coastRadius;
  while (shoreRadius < sea.radius && ground(ux * shoreRadius, uz * shoreRadius) > 0) shoreRadius += 25;
  if (visible({ radius: shoreRadius + 25, y: 0 })) shoreViews++;
  const seesSea = visible(sea), seesWall = visible(wall);
  if (seesSea) seaViews++;
  if (seesWall) wallViews++;
  if (seesSea && seesWall) both++;
}

console.log(`Minimum blocking terrain above floor sight lines: wall ${wallMargin.toFixed(0)} m, ocean ${oceanMargin.toFixed(0)} m`);
console.log(`Outward views from ${samples} trail stations: near shore ${shoreViews}, open ocean ${seaViews}, ice wall ${wallViews}, both ${both}`);
const ok = wallMargin > 150 && oceanMargin > 150 && shoreViews > 0 && both > 0;
console.log(ok ? 'invariant holds' : 'INVARIANT BROKEN');
process.exitCode = ok ? 0 : 1;
