// The line the camera walks along the ridge trail, parameterised by distance.
//
// The solved route is a polyline with occasional sharp kinks, up to about 115
// degrees where it switches back. Pose is a pure function of distance, so the
// path taken and the view from it are identical at every speed:
//   - position rounds the corners over a few metres, staying close to the tread;
//   - heading comes from a much wider smoothing, so the gaze eases into a bend
//     before reaching it rather than snapping round at the corner.

import { CAMERA, TRAIL } from './config.js';

const CORNER_RADIUS = 1;   // stations
const CORNER_PASSES = 2;
const LOOK_PASSES = 3;     // three box passes are close enough to a gaussian
const RIDE_SAMPLES = 4;    // either side of the feet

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

const smoothstep = (a, b, x) => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
};

// Speed multiplier for a signed climb angle: positive is uphill.
export function paceFactor(climbDeg, { levelDeg, steepDeg, change } = CAMERA.trailPace) {
  return 1 - Math.sign(climbDeg) * change * smoothstep(levelDeg, steepDeg, Math.abs(climbDeg));
}

export class TrailWalk {
  constructor(points, sampleGround, lookRadius) {
    const n = points.length;
    this.count = n;

    this.x = smoothLoop(points.map(p => p.x), CORNER_RADIUS, CORNER_PASSES);
    this.z = smoothLoop(points.map(p => p.z), CORNER_RADIUS, CORNER_PASSES);

    this.sampleGround = sampleGround;

    // A smoothed height for measuring the walk. The head's height is worked out
    // from the ground itself, in rideHeight.
    this.y = smoothLoop(points.map((_, i) => sampleGround(this.x[i], this.z[i])),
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

    // Climb over the same window as the gaze, so a single rough station cannot
    // make the pace flicker. Run is arc length, which a tight bend does not shrink.
    const lookY = smoothLoop(this.y, radius, LOOK_PASSES);
    this.climb = new Float64Array(n);
    this.side = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const a = (i - 1 + n) % n, b = (i + 1) % n;
      const run = i === 0 ? this.at[1] + this.length - this.at[n - 1] : this.at[i + 1] - this.at[i - 1];
      this.climb[i] = Math.asin(Math.max(-1, Math.min(1, (lookY[b] - lookY[a]) / run))) * 180 / Math.PI;

      const span = TRAIL.tiltSpan;
      const rise = sampleGround(this.x[i] - this.tz[i] * span, this.z[i] + this.tx[i] * span) -
                   sampleGround(this.x[i] + this.tz[i] * span, this.z[i] - this.tx[i] * span);
      this.side[i] = Math.atan(Math.abs(rise) / (2 * span)) * 180 / Math.PI;
    }

    this.sidehills = this._findSidehills();
  }

  // Stretches steeper sideways than TRAIL.sidehillDeg, merged over short easings.
  _findSidehills() {
    const n = this.count;
    const steep = i => this.side[i % n] > TRAIL.sidehillDeg;

    let origin = 0;
    while (origin < n && steep(origin)) origin++;
    if (origin === n) return [{ start: 0, length: this.length, peak: Math.max(...this.side) }];

    const measure = (a, b) => this.wrap(this.at[b % n] - this.at[a % n]);
    const runs = [];
    for (let i = origin + 1; i <= origin + n; i++) {
      if (!steep(i)) continue;
      const last = runs.at(-1);
      if (last && measure(last.last, i) <= TRAIL.sidehillMerge) last.last = i;
      else runs.push({ first: i, last: i });
    }

    return runs
      .map(({ first, last }) => {
        let peak = 0;
        for (let i = first; i <= last; i++) peak = Math.max(peak, this.side[i % n]);
        return { start: this.at[first % n], length: measure(first, last), peak };
      })
      .filter(section => section.length >= TRAIL.sidehillMinimum)
      .sort((a, b) => a.start - b.start);
  }

  // The next sidehill to approach from here, travelling along (+1) or back (-1)
  // the walk. Index into sidehills, or -1 if there are none. A jump lands short
  // of the section, so measure to the landing point or it would pick itself again.
  nextSidehill(distance, direction) {
    let best = -1, bestGap = Infinity;
    this.sidehills.forEach((section, i) => {
      const landing = section.start - CAMERA.sidehillApproach;
      const gap = this.wrap(direction * (landing - distance));
      if (gap > 1 && gap < bestGap) { bestGap = gap; best = i; }
    });
    return best;
  }

  wrap(distance) {
    return ((distance % this.length) + this.length) % this.length;
  }

  // Where the walk line is at a distance along it.
  _locate(distance, out) {
    const s = this.wrap(distance);

    let lo = 0, hi = this.count;   // last station at or before s
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.at[mid] <= s) lo = mid; else hi = mid;
    }

    const j = (lo + 1) % this.count;
    out.lo = lo;
    out.hi = j;
    out.f = (s - this.at[lo]) / (this.at[lo + 1] - this.at[lo]);
    out.x = this.x[lo] + (this.x[j] - this.x[lo]) * out.f;
    out.z = this.z[lo] + (this.z[j] - this.z[lo]) * out.f;
    return out;
  }

  // The height the body is carried at: the real ground, averaged along a stride so
  // legs take up what is smaller than that. Never so low the eye reaches a crest.
  rideHeight(distance, span = CAMERA.trailRide, at = {}) {
    let sum = 0, weights = 0;
    for (let k = -RIDE_SAMPLES; k <= RIDE_SAMPLES; k++) {
      const { x, z } = this._locate(distance + span * k / RIDE_SAMPLES, at);
      const weight = RIDE_SAMPLES + 1 - Math.abs(k);
      sum += weight * this.sampleGround(x, z);
      weights += weight;
    }
    const { x, z } = this._locate(distance, at);
    return Math.max(sum / weights, this.sampleGround(x, z) - (CAMERA.eyeHeight - CAMERA.trailMinHead));
  }

  // y is the walking surface, without eye height. (tx, tz) is the unit heading,
  // climb is signed degrees along the walk, side is unsigned degrees across it.
  // span widens the ride, which keeps a fast-forwarded walk from juddering.
  poseAt(distance, out = {}, span = CAMERA.trailRide) {
    out.y = this.rideHeight(distance, span, out);
    this._locate(distance, out);
    const { lo, hi: j, f } = out;
    const mix = (v) => v[lo] + (v[j] - v[lo]) * f;

    const tx = mix(this.tx), tz = mix(this.tz);
    const len = Math.hypot(tx, tz) || 1;
    out.tx = tx / len;
    out.tz = tz / len;
    out.climb = mix(this.climb);
    out.side = mix(this.side);
    return out;
  }

  // Marker posts to one side of the line or the other. The side is a fixed
  // scatter, not chance on each load, and flips if a hairpin would put the post
  // on the track's other strand.
  markers(spacing, offset) {
    const posts = [];
    const place = (i, side) => ({
      x: this.x[i] - this.tz[i] * offset * side,
      z: this.z[i] + this.tx[i] * offset * side,
      tx: this.tx[i], tz: this.tz[i], side,
    });
    const clear = (post) => {
      for (let i = 0; i < this.count; i++) {
        const dx = this.x[i] - post.x, dz = this.z[i] - post.z;
        if (dx * dx + dz * dz < offset * offset * 0.5) return false;
      }
      return true;
    };

    let next = 0;
    for (let i = 0; i < this.count; i++) {
      if (this.at[i] < next) continue;
      next += spacing;
      const side = Math.imul(posts.length + 1, 2654435761) >>> 31 ? 1 : -1;
      const post = place(i, side);
      if (clear(post)) { posts.push(post); continue; }
      const other = place(i, -side);
      if (clear(other)) posts.push(other);
    }
    return posts;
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
