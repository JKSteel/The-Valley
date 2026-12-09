// Check the reveal on the offline terrain mirror. Run with node tools/check-reveal.js.
import { CAMERA, MIST, OCEAN, WORLD } from '../src/config.js';
import { solveRidgeTrail } from '../src/trail-route.js';
import { createGroundSampler } from './terrain-mirror.js';

const ground = createGroundSampler();
const H = MIST.halfHeight / Math.LN2;

// Open water, and the top of the fog bank beyond it.
const SEA = { radius: (WORLD.coastRadius + OCEAN.fog.radius) / 2, y: 0 };
const FOG = { radius: OCEAN.fog.radius + OCEAN.fog.edge, y: OCEAN.fog.height };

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

// The far edge of the floor gives the sight lines the longest run-up.
let fogMargin = Infinity, oceanMargin = Infinity;
for (let i = 0; i < 720; i++) {
  const angle = 2 * Math.PI * i / 720;
  const ux = Math.cos(angle), uz = Math.sin(angle);
  const start = -WORLD.valleyRadius, eye = ground(ux * start, uz * start) + CAMERA.eyeHeight;
  fogMargin = Math.min(fogMargin, obstruction(ux, uz, start, eye, FOG));
  oceanMargin = Math.min(oceanMargin, obstruction(ux, uz, start, eye, SEA));
}

const { points } = solveRidgeTrail(ground);
const samples = 128;
let shoreViews = 0, seaViews = 0, fogViews = 0, both = 0;
for (let i = 0; i < samples; i++) {
  const p = points[Math.floor(i * points.length / samples)];
  const start = Math.hypot(p.x, p.z), ux = p.x / start, uz = p.z / start;
  const eye = ground(p.x, p.z) + CAMERA.eyeHeight;
  const visible = target => obstruction(ux, uz, start, eye, target) <= 0 &&
    transmittance(eye, target.y, target.radius - start) >= 0.12;
  let shoreRadius = WORLD.coastRadius;
  while (shoreRadius < SEA.radius && ground(ux * shoreRadius, uz * shoreRadius) > 0) shoreRadius += 25;
  if (visible({ radius: shoreRadius + 25, y: 0 })) shoreViews++;
  const seesSea = visible(SEA), seesFog = visible(FOG);
  if (seesSea) seaViews++;
  if (seesFog) fogViews++;
  if (seesSea && seesFog) both++;
}

console.log(`Minimum blocking terrain above floor sight lines: fog ${fogMargin.toFixed(0)} m, ocean ${oceanMargin.toFixed(0)} m`);
console.log(`Outward views from ${samples} trail stations: near shore ${shoreViews}, open ocean ${seaViews}, fog bank ${fogViews}, both ${both}`);
const ok = fogMargin > 150 && oceanMargin > 150 && shoreViews > 0 && both > 0;
console.log(ok ? 'invariant holds' : 'INVARIANT BROKEN');
process.exitCode = ok ? 0 : 1;
