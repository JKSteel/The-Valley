// Reports how much of the world each biome actually covers, and how much snow
// sits on the tops.  node tools/check-biomes.js
//
// Written because thresholds that look reasonable across 0..1 can sit at the
// 97th percentile of the noise that feeds them, leaving a valley that is
// entirely one biome with slivers of everything else. Percentiles are not
// guessable; measure them.

import { WORLD, TRAIL } from '../src/config.js';
import { altitudeBands } from '../src/biome.glsl.js';
import { solveRidgeTrail } from '../src/trail-route.js';
import { fbm, vnoise, terrainHeight, createGroundSampler } from './terrain-mirror.js';

const ground = createGroundSampler();
const { points: route, stats: routeStats } = solveRidgeTrail(ground);
const bands = altitudeBands(routeStats.minY, routeStats.maxY);

const smoothstep = (e0, e1, x) => {
  const t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1);
  return t * t * (3 - 2 * t);
};

// Mirrors BIOME_FIELD_GLSL.
function biomeField(x, z) {
  const wx = fbm(x * 0.00021 + 11.3, z * 0.00021 + 11.3) - 0.5;
  const wz = fbm(x * 0.00021 - 7.1, z * 0.00021 - 7.1) - 0.5;
  const qx = x + wx * 2600, qz = z + wz * 2600;

  const moisture  = fbm(qx * 0.00013 + 3.1, qz * 0.00013 + 3.1);
  const substrate = fbm(qx * 0.00019 + 31.7, qz * 0.00019 + 31.7);

  const ridge = 1 - Math.abs(fbm(qx * 0.00040 + 5.5, qz * 0.00040 + 5.5) * 2 - 1);
  let channel = smoothstep(0.945, 0.99, ridge);
  channel *= 1 - smoothstep(WORLD.valleyRadius * 0.82, WORLD.valleyRadius, Math.hypot(x, z));

  return { moisture, substrate, channel };
}

// Mirrors the weighting in surfaceAt, reported as the dominant surface.
function classify(field, height, slope, x, z) {
  const dryness = 1 - smoothstep(0.425, 0.495, field.moisture);
  const wetness = smoothstep(0.505, 0.575, field.moisture);
  const coarse = smoothstep(0.40, 0.60, field.substrate);

  const mountain = smoothstep(WORLD.valleyFloorY + 500, WORLD.valleyFloorY + 1300, height);
  const alt = height + (vnoise(x * 0.0023, z * 0.0023) - 0.5) * 140 + (vnoise(x * 0.021, z * 0.021) - 0.5) * 50;
  const snow = smoothstep(bands.snow, bands.snowFull, alt) * (1 - smoothstep(0.34, 0.70, slope));
  const alpineBand = smoothstep(bands.alpine - 70, bands.alpine + 70, alt);
  const bluff = smoothstep(0.26, 0.44, slope);

  // Exact weights of the sequential mixes in surfaceAt:
  //   mix(mix(mix(TUSSOCK, dry, dryness), wet, wetness), BRAID, channel)
  const w = {
    tussock: (1 - dryness) * (1 - wetness),
    dune:    dryness * (1 - wetness) * (1 - coarse),
    salt:    dryness * (1 - wetness) * coarse,
    swamp:   wetness * (1 - coarse),
    forest:  wetness * coarse,
  };
  for (const k of Object.keys(w)) w[k] = Math.max(w[k], 0) * (1 - field.channel) * (1 - mountain);
  w.braid = field.channel * (1 - mountain);

  // Surfaces below are grouped by band; check-biomes is after balance, not texture.
  const open = mountain * (1 - snow) * (1 - bluff);
  w.treeline = open * (1 - alpineBand);
  w.alpine   = open * alpineBand;
  w.bluff    = mountain * (1 - snow) * bluff;
  w.snow     = mountain * snow;

  return Object.entries(w).sort((a, b) => b[1] - a[1])[0][0];
}

function survey(rMax, label) {
  const counts = {};
  let n = 0;
  const step = 60;
  for (let x = -rMax; x <= rMax; x += step) {
    for (let z = -rMax; z <= rMax; z += step) {
      const r = Math.hypot(x, z);
      if (r > rMax) continue;
      const h = terrainHeight(x, z);
      const e = 25;
      const gx = (terrainHeight(x + e, z) - terrainHeight(x - e, z)) / (2 * e);
      const gz = (terrainHeight(x, z + e) - terrainHeight(x, z - e)) / (2 * e);
      // slope as used in the shader: 1 - n.y
      const slope = 1 - 1 / Math.sqrt(1 + gx * gx + gz * gz);
      const b = classify(biomeField(x, z), h, slope, x, z);
      counts[b] = (counts[b] || 0) + 1;
      n++;
    }
  }
  console.log(`\n${label} (${n} samples)`);
  for (const [b, c] of Object.entries(counts).sort((a, b) => b[1] - a[1])) {
    const share = c / n;
    console.log(`  ${b.padEnd(9)} ${'#'.repeat(Math.round(share * 44)).padEnd(44)} ${(share * 100).toFixed(1)}%`);
  }
  return counts;
}

const floor = survey(WORLD.valleyRadius, 'VALLEY FLOOR');
const band = survey(WORLD.ridgeRadius + TRAIL.bandHalfWidth, 'WHOLE WORLD to the rim');

const share = (counts, key) => {
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return (counts[key] || 0) / total;
};

// What the walker actually passes through, and how the bands divide the lap.
const walked = { treeline: 0, alpine: 0, snow: 0 };
for (const p of route) {
  const alt = p.h + (vnoise(p.x * 0.0023, p.z * 0.0023) - 0.5) * 140 + (vnoise(p.x * 0.021, p.z * 0.021) - 0.5) * 50;
  walked[alt >= bands.snow ? 'snow' : alt >= bands.alpine ? 'alpine' : 'treeline']++;
}
console.log(`\nROUTE ${routeStats.minY.toFixed(0)} to ${routeStats.maxY.toFixed(0)} m; ` +
            `bands start ${bands.alpine.toFixed(0)} (alpine), ${bands.snow.toFixed(0)} (snow, full by ${bands.snowFull.toFixed(0)})`);
for (const [band, count] of Object.entries(walked)) {
  console.log(`  ${band.padEnd(9)} ${(count / route.length * 100).toFixed(1)}% of the lap`);
}

console.log();
let failed = false;
const checks = [
  ['no biome dominates the floor', Math.max(...Object.values(floor)) /
     Object.values(floor).reduce((a, b) => a + b, 0) < 0.55],
  ['at least 5 surfaces on the floor', Object.keys(floor).filter(
     (k) => share(floor, k) > 0.03).length >= 5],
  ['dune present',   share(floor, 'dune') > 0.04],
  ['swamp present',  share(floor, 'swamp') > 0.04],
  ['braid present',  share(floor, 'braid') > 0.01],
  ['snow on the tops', share(band, 'snow') > 0.005],
  ['the walk passes through every band', Object.values(walked).every(n => n > 0.1 * route.length)],
];
for (const [label, ok] of checks) {
  console.log(`  ${ok ? ' ok ' : 'BAD '} ${label}`);
  failed ||= !ok;
}

console.log(failed ? '\nBIOMES UNBALANCED' : '\nbiomes balanced');
process.exit(failed ? 1 : 0);
