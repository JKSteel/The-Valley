// The line the camera walks along the ridge trail, parameterised by distance.
//
// The solved route is a polyline with occasional sharp kinks, up to about 115
// degrees where it switches back. Pose is a pure function of distance, so the
// path taken and the view from it are identical at every speed:
//   - position rounds the corners over a few metres, staying close to the tread;
//   - heading comes from a much wider smoothing, so the gaze eases into a bend
//     before reaching it rather than snapping round at the corner.

const CORNER_RADIUS = 1;   // stations
const CORNER_PASSES = 2;
const LOOK_PASSES = 3;     // three box passes are close enough to a gaussian

function smoothLoop(values, radius, passes) {
  const n = values.length;
  let a = Float64Array.from(values), b = new Float64Array(n);
  for (let pass = 0; pass < passes; pass++) {
    let sum = 0;
    for (let j = -radius; j <= radius; j++) sum += a[(j + n) % n];
    for (let i = 0; i < n; i++) {
      b[i] = sum / (2 * radius + 1);
      sum += a[(i + radius + 1) % n] - a[(i - radius + n) % n];
    }
    [a, b] = [b, a];
  }
  return a;
}

// Smoothing cuts the tops off sharp crests, which would put the head in the
// ground. Measure each cut, widen it to the filter's reach, and smooth that:
// the result stays at or above the surface at every station. A steady slope
// survives a box filter unchanged, so nothing is raised except at the crests.
function smoothAbove(surface, radius, passes) {
  const n = surface.length;
  const smooth = smoothLoop(surface, radius, passes);
  const reach = radius * passes;
  const lift = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const cut = surface[i] - smooth[i];
    if (cut <= 0) continue;
    for (let j = -reach; j <= reach; j++) {
      const k = (i + j + n) % n;
      lift[k] = Math.max(lift[k], cut);
    }
  }
  const raised = smoothLoop(lift, radius, passes);
  return smooth.map((v, i) => v + raised[i]);
}

export class TrailWalk {
  constructor(points, sampleGround, lookRadius) {
    const n = points.length;
    this.count = n;

    this.x = smoothLoop(points.map(p => p.x), CORNER_RADIUS, CORNER_PASSES);
    this.z = smoothLoop(points.map(p => p.z), CORNER_RADIUS, CORNER_PASSES);

    // Whichever is higher: the tread can sit a little under a sharp crest and
    // float a little over a gully, and the head has to clear both.
    this.y = smoothAbove(
      points.map((p, i) => Math.max(p.h, sampleGround(this.x[i], this.z[i]))),
      CORNER_RADIUS, CORNER_PASSES);

    // 3D, so walking pace holds along the slope rather than across the map.
    this.at = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      this.at[i + 1] = this.at[i] +
        Math.hypot(this.x[j] - this.x[i], this.y[j] - this.y[i], this.z[j] - this.z[i]);
    }
    this.length = this.at[n];

    const radius = Math.max(1, Math.round(lookRadius * n / this.length));
    const lookX = smoothLoop(this.x, radius, LOOK_PASSES);
    const lookZ = smoothLoop(this.z, radius, LOOK_PASSES);
    this.tx = new Float64Array(n);
    this.tz = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const a = (i - 1 + n) % n, b = (i + 1) % n;
      const tx = lookX[b] - lookX[a], tz = lookZ[b] - lookZ[a];
      const len = Math.hypot(tx, tz) || 1;
      this.tx[i] = tx / len;
      this.tz[i] = tz / len;
    }
  }

  wrap(distance) {
    return ((distance % this.length) + this.length) % this.length;
  }

  // y is the walking surface, without eye height. (tx, tz) is the unit heading.
  poseAt(distance, out = {}) {
    const s = this.wrap(distance);

    let lo = 0, hi = this.count;   // last station at or before s
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.at[mid] <= s) lo = mid; else hi = mid;
    }

    const j = (lo + 1) % this.count;
    const f = (s - this.at[lo]) / (this.at[lo + 1] - this.at[lo]);
    const mix = (v) => v[lo] + (v[j] - v[lo]) * f;

    out.x = mix(this.x);
    out.y = mix(this.y);
    out.z = mix(this.z);
    const tx = mix(this.tx), tz = mix(this.tz);
    const len = Math.hypot(tx, tz) || 1;
    out.tx = tx / len;
    out.tz = tz / len;
    return out;
  }

  // Distance along the walk of the station closest to a map position.
  nearestDistance(x, z) {
    let best = 0, bestD = Infinity;
    for (let i = 0; i < this.count; i++) {
      const d = (this.x[i] - x) ** 2 + (this.z[i] - z) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    return this.at[best];
  }
}
