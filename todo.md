# To do

## Check once the terrain has been walked

- **Bumps on the track.** Nothing keeps ground bumps off the track, on purpose: real tracks have things on them, and the camera rides over them. The track is painted onto the bumpy ground, so it cannot be buried. If it reads as too rough to be a path, fade the bumps near it using the distance field the track is already painted from (`src/trail-field.js`).
- **Bench cut on sidehills.** Not done, and it depends on the same distance field. Flatten the ground to track level inside the corridor if sidehills still feel wrong. The near levels are fine enough to draw it now.

## Tune later

- **Shadows from stones and tussock.** They cast none, which stands out with a sun this low. The ground would need to know where they are; the placement textures in `src/ground-cover.js` could feed that.
- **Altitude bands.** Aim for about 25% treeline, 50% alpine and 25% snow along the lap. Currently about 17 / 44 / 39, because the bands are equal heights rather than equal walking time. Leave until the route has settled, then set the band edges from the route's altitude distribution.
- **Sharp kinks in the ridge trail.** Measured on the old route, which had 34 corners over 30 degrees, the worst about 115 degrees; the current route has not been recounted. The walking camera smooths through them, but they sweep quickly at high speed. Not a problem yet; revisit if they start to bother us.
- **More gradations of ground cover with distance.** The steps out from the walker (25, 55, 150 and 900 m) can still read as separate bands. Add steps between them, or vary density and size more gradually with distance.
- **Ocean fizz.** From the ridge the ocean looks like coarse flickering static. It predates the terrain surface work; its ripple noise has no distance fade.

## Performance, if it is needed again
- Measured at 1080p, about 7-8 ms a frame. Terrain pixels are still the largest part (2-3.5 ms), then bloom (1 ms) and god rays when the sun is in view (1 ms).
- Next options: render god rays at half resolution, a depth pre-pass for the terrain, cheaper far ground noise.
- Ground cover stops at 900 m. Beyond that it is painted ground only.
