// Signed distance to the walk line, baked over the heightmap's grid. The shader
// paints the track from it, so the track is part of the ground rather than a
// ribbon laid on top.
//
// It has to be signed. An unsigned distance is a V along the line, and bilinear
// filtering across 9 m texels would never get close to its point. A signed one
// is a straight ramp through zero, which filtering reproduces exactly.
//
// Stored in 8 bits: 0.5 is on the line, and 0 and 1 are `reach` either side.
export function bakeTrailField(xs, zs, { res, min, size, reach }) {
  const cell = size / res;
  const n = xs.length;
  const field = new Uint8Array(res * res);
  const encode = (distance) => (distance / (2 * reach) + 0.5) * 255;

  // Inside or outside the loop, row by row: the sign, everywhere.
  const crossings = Array.from({ length: res }, () => []);
  for (let a = 0; a < n; a++) {
    const b = (a + 1) % n;
    const ga = (zs[a] - min) / cell - 0.5, gb = (zs[b] - min) / cell - 0.5;
    const first = Math.max(0, Math.ceil(Math.min(ga, gb)));
    const last = Math.min(res - 1, Math.ceil(Math.max(ga, gb)) - 1);
    for (let j = first; j <= last; j++) {
      crossings[j].push(xs[a] + (xs[b] - xs[a]) * (j - ga) / (gb - ga));
    }
  }
  crossings.forEach((row, j) => {
    const offset = j * res;
    field.fill(255, offset, offset + res);
    row.sort((p, q) => p - q);
    for (let c = 0; c + 1 < row.length; c += 2) {
      const from = Math.max(0, Math.ceil((row[c] - min) / cell - 0.5));
      const to = Math.min(res, Math.ceil((row[c + 1] - min) / cell - 0.5));
      if (to > from) field.fill(0, offset + from, offset + to);
    }
  });

  // Exact distance only near the line. Beyond reach, the sign is all that matters.
  for (let a = 0; a < n; a++) {
    const b = (a + 1) % n;
    const ax = xs[a], az = zs[a], ex = xs[b] - ax, ez = zs[b] - az;
    const lengthSq = ex * ex + ez * ez || 1;
    const range = (lo, hi) => [
      Math.max(0, Math.floor((lo - reach - min) / cell - 0.5)),
      Math.min(res - 1, Math.ceil((hi + reach - min) / cell - 0.5)),
    ];
    const [i0, i1] = range(Math.min(ax, ax + ex), Math.max(ax, ax + ex));
    const [j0, j1] = range(Math.min(az, az + ez), Math.max(az, az + ez));

    for (let j = j0; j <= j1; j++) {
      const pz = min + (j + 0.5) * cell - az;
      for (let i = i0; i <= i1; i++) {
        const px = min + (i + 0.5) * cell - ax;
        const t = Math.min(1, Math.max(0, (px * ex + pz * ez) / lengthSq));
        const distance = Math.hypot(px - t * ex, pz - t * ez);
        if (distance >= reach) continue;

        const k = j * res + i;
        const value = field[k] < 127.5 ? Math.floor(encode(-distance)) : Math.ceil(encode(distance));
        if (Math.abs(value - 127.5) < Math.abs(field[k] - 127.5)) field[k] = value;
      }
    }
  }
  return field;
}
