import { WORLD, TRAIL } from './config.js';

// Search a polar grid for a closed route. Evaluate each transition at the same
// spacing and across the same ribbon the renderer builds, including the seam.
export function solveRidgeTrail(sampleHeight, settings = TRAIL, ridgeRadius = WORLD.ridgeRadius) {
  const { angularSamples: angles, radialCells: cells, maxLateralStep: reach } = settings;
  const half = settings.width / 2;
  function section(x, z) {
    // Radial cross-sections have one orientation at a shared endpoint,
    // independent of which incoming/outgoing segment the solver chooses.
    const scale = half / Math.hypot(x, z);
    const dx = x * scale, dz = z * scale;
    const left = sampleHeight(x - dx, z - dz), right = sampleHeight(x + dx, z + dz);
    // Measured radially, like the cross-section: the route runs mostly around
    // the ring, so this approximates the slope across the direction of travel.
    let tilt = 0;
    if (settings.tiltWeight) {
      const span = settings.tiltSpan / Math.hypot(x, z);
      tilt = Math.abs(sampleHeight(x + x * span, z + z * span) -
                      sampleHeight(x - x * span, z - z * span)) / (2 * settings.tiltSpan);
    }
    return { x, z, dx, dz, left, right, tilt, ground: sampleHeight(x, z), h: (left + right) / 2 };
  }

  const grid = [], crest = new Float64Array(angles);
  const inner = ridgeRadius - settings.bandHalfWidth;
  const step = 2 * settings.bandHalfWidth / (cells - 1);
  for (let a = 0; a < angles; a++) {
    const angle = 2 * Math.PI * a / angles;
    const ux = Math.cos(angle), uz = Math.sin(angle);
    let highest = -Infinity;
    for (let i = 0; i < cells; i++) {
      const r = inner + i * step;
      const point = section(r * ux, r * uz);
      grid.push(point);
      highest = Math.max(highest, point.h);
    }
    crest[a] = highest;
  }

  // When output is supplied, emit exactly the stations that passed the test.
  // Each edge owns its start and omits its end, including the wrap to angle 0.
  function edgeCost(p, q, gradeCap, output) {
    const dx = q.x - p.x, dz = q.z - p.z;
    const distance = Math.hypot(dx, dz);
    if (Math.abs(q.h - p.h) > gradeCap * distance) return Infinity;
    const count = Math.max(1, Math.ceil(distance / settings.station));
    const spacing = distance / count;
    let previous = p, cost = 0;
    for (let i = 1; i <= count; i++) {
      const point = i === count ? q : section(p.x + dx * i / count, p.z + dz * i / count);
      const grade = (point.h - previous.h) / spacing;
      if (Math.abs(grade) > gradeCap || Math.abs(point.ground - previous.ground) > gradeCap * spacing) return Infinity;
      cost += spacing * Math.sqrt(1 + grade * grade) *
        (1 + settings.slopeWeight * grade * grade + settings.tiltWeight * point.tilt * point.tilt);
      if (output) output.push(previous);
      previous = point;
    }
    return cost;
  }

  const width = 2 * reach + 1;
  const costs = new Float64Array(grid.length * width);
  const back = new Uint16Array(grid.length);
  let current = new Float64Array(cells), next = new Float64Array(cells);

  function search(start, gradeCap) {
    current.fill(start < 0 ? 0 : Infinity);
    if (start >= 0) current[start] = 0;
    for (let a = 0; a < angles; a++) {
      const following = (a + 1) % angles;
      next.fill(Infinity);
      for (let i = 0; i < cells; i++) {
        if (!Number.isFinite(current[i])) continue;
        const from = a * cells + i;
        for (let j = Math.max(0, i - reach); j <= Math.min(cells - 1, i + reach); j++) {
          const to = following * cells + j;
          const key = from * width + j - i + reach;
          if (costs[key] === 0) {
            const p = grid[from], q = grid[to];
            const pull = settings.crestWeight * (crest[following] - q.h);
            // The constant-grade chord is a lower bound on both 3D distance
            // and the convex slope cost. Skip the fine samples if it already loses.
            const run = Math.hypot(q.x - p.x, q.z - p.z), rise = q.h - p.h;
            const grade = rise / run;
            const lowerBound = Math.hypot(run, rise) * (1 + settings.slopeWeight * grade * grade);
            if (current[i] + lowerBound + pull >= next[j]) continue;
            costs[key] = edgeCost(p, q, gradeCap) + pull;
          }
          const total = current[i] + costs[key];
          if (total < next[j]) {
            next[j] = total;
            back[to] = i;
          }
        }
      }
      [current, next] = [next, current];
    }
  }

  let start = -1, gradeCap = settings.maxGrade;
  for (const cap of [settings.maxGrade, settings.maxGrade * 1.25, settings.maxGrade * 1.6, Infinity]) {
    costs.fill(0);
    search(-1, cap);
    // Every closed loop must end at a radius reached by the unrestricted lap.
    // Try likely starts first, then exhaust the others before relaxing the cap.
    const candidates = Array.from(current, (cost, i) => ({ cost, i }))
      .filter(c => Number.isFinite(c.cost)).sort((a, b) => a.cost - b.cost);
    for (const candidate of candidates) {
      search(candidate.i, cap);
      if (Number.isFinite(current[candidate.i])) {
        start = candidate.i;
        break;
      }
    }
    if (start >= 0) { gradeCap = cap; break; }
  }
  if (start < 0) throw new Error('No closed ridge route exists');

  const route = new Array(angles);
  let j = start;
  for (let a = angles - 1; a >= 0; a--) {
    const following = (a + 1) % angles;
    route[following] = grid[following * cells + j];
    j = back[following * cells + j];
  }

  for (let pass = 0; pass < settings.smoothPasses; pass++) {
    for (let a = 0; a < angles; a++) {
      const p = route[(a - 1 + angles) % angles], q = route[(a + 1) % angles], old = route[a];
      const radius = Math.hypot(old.x, old.z);
      const target = (Math.hypot(p.x, p.z) + Math.hypot(q.x, q.z)) / 2;
      if (Math.abs(target - radius) < 0.1) continue;
      const scale = (radius + target) / (2 * radius);
      const candidate = section(old.x * scale, old.z * scale);
      if (Number.isFinite(edgeCost(p, candidate, gradeCap)) &&
          Number.isFinite(edgeCost(candidate, q, gradeCap))) route[a] = candidate;
    }
  }

  const points = [];
  let belowCrest = 0;
  for (let a = 0; a < angles; a++) {
    edgeCost(route[a], route[(a + 1) % angles], gradeCap, points);
    belowCrest += crest[a] - route[a].h;
  }
  return { points, stats: { ...routeStats(points), meanBelowCrest: belowCrest / angles, gradeCap } };
}

function routeStats(points) {
  let length = 0, ascent = 0, descent = 0, minY = Infinity, maxY = -Infinity;
  const grades = points.map((p, i) => {
    const q = points[(i + 1) % points.length];
    const horiz = Math.hypot(q.x - p.x, q.z - p.z);
    const dh = q.h - p.h;
    length += Math.hypot(horiz, dh);
    if (dh > 0) ascent += dh; else descent -= dh;
    minY = Math.min(minY, p.h);
    maxY = Math.max(maxY, p.h);
    return Math.abs(dh) / horiz;
  }).sort((a, b) => a - b);
  const percentile = p => grades[Math.floor(grades.length * p)];
  return { length, ascent, descent, minY, maxY, steepestGrade: grades.at(-1),
           medianGrade: percentile(0.5), p95Grade: percentile(0.95), p99Grade: percentile(0.99) };
}

// Used by both the WebGL mesh and the offline grade check.
export function treadPositions(points) {
  const positions = new Float32Array(points.length * 6);
  for (let i = 0; i < points.length; i++) {
    const p = points[i], o = i * 6;
    positions[o] = p.x - p.dx;
    positions[o + 1] = p.left + TRAIL.lift;
    positions[o + 2] = p.z - p.dz;
    positions[o + 3] = p.x + p.dx;
    positions[o + 4] = p.right + TRAIL.lift;
    positions[o + 5] = p.z + p.dz;
  }
  return positions;
}
