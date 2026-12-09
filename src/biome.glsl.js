import { WORLD, TRAIL, glslFloat } from './config.js';

// Biomes are not drawn as regions with borders. Two heavily domain-warped
// noise fields — moisture and substrate — are baked once, and everything else
// is read off that plane. Boundaries come out ragged and interlocking rather
// than Voronoi-crisp, and adjacent biomes always share a gradient.
//
// They differ mostly in VALUE and TEXTURE, barely in hue. Colour is meant to
// arrive from the sky; a desert sitting next to a swamp next to a forest in
// saturated colour would read as a tech demo.

// The altitude bands the walk passes through, from the height range of the route
// itself: treeline in its lower third, rock and alpine plants in the middle,
// snow on top. Bound to the route so that retuning it cannot strand the snow.
export function altitudeBands(minY, maxY) {
  const third = (maxY - minY) / 3;
  const alpine = minY + third, snow = minY + 2 * third;
  return { low: minY, alpine, snow, snowFull: snow + 0.4 * third };
}

export const BIOME_FIELD_GLSL = /* glsl */`
vec4 biomeField(vec2 p) {
  // Warp first, so no boundary can follow a circle of constant radius.
  vec2 w = vec2(fbm(p * 0.00021 + 11.3), fbm(p * 0.00021 - 7.1)) - 0.5;
  vec2 q = p + w * 2600.0;

  float moisture  = fbm(q * 0.00013 + 3.1);
  float substrate = fbm(q * 0.00019 + 31.7);

  // Braided channels: the iso-line of a noise field, which gives connected
  // curvilinear courses rather than blobs. fbm is centred on 0.5, so this band
  // has to be narrow — at 0.74 it would cover half the valley.
  float ridge = 1.0 - abs(fbm(q * 0.00040 + 5.5) * 2.0 - 1.0);
  float channel = smoothstep(0.945, 0.99, ridge);

  // Channels only make sense on the flats.
  channel *= 1.0 - smoothstep(${glslFloat(WORLD.valleyRadius * 0.82)}, ${glslFloat(WORLD.valleyRadius)}, length(p));

  return vec4(moisture, substrate, channel, 1.0);
}
`;

// Maps the baked field, plus altitude and slope, onto a surface.
// Reflectances are relative to uGround.x, so the global albedo slider still
// governs the whole world.
export const BIOME_SURFACE_GLSL = /* glsl */`
uniform sampler2D uTrail;

const vec3 C_TUSSOCK = vec3(1.06, 0.95, 0.66);
const vec3 C_DUNE    = vec3(1.28, 1.14, 0.87);
const vec3 C_SALT    = vec3(1.46, 1.43, 1.36);
const vec3 C_SWAMP   = vec3(0.44, 0.50, 0.40);
const vec3 C_FOREST  = vec3(0.31, 0.37, 0.26);
const vec3 C_BRAID   = vec3(1.31, 1.27, 1.15);
const vec3 C_SNOW    = vec3(2.60, 2.68, 2.82);

// Southern Alps. Greywacke is a cold grey-blue, and shatters into pale scree.
const vec3 C_ROCK    = vec3(0.60, 0.60, 0.62);
const vec3 C_SCREE   = vec3(0.90, 0.89, 0.88);
// Celmisia and herbfield are silver-green; vegetable sheep are pale wool-white.
const vec3 C_HERB    = vec3(0.74, 0.80, 0.62);
const vec3 C_CUSHION = vec3(1.25, 1.28, 1.12);
// Snow tussock goes red-gold, broken by dark leatherwood scrub.
const vec3 C_SNOWGRASS = vec3(1.04, 0.90, 0.62);
const vec3 C_SCRUB   = vec3(0.56, 0.59, 0.42);
// Mountain beech. New Zealand's treeline is unusually abrupt, so its edge is hard.
const vec3 C_BEECH   = vec3(0.26, 0.33, 0.23);

// detail.x = feature size, detail.y = strength, detail.z = wet sheen
// cover = how much of the ground is tussock, stones and alpine plants, for what
// stands on it. Snow buries all three. foliage is the colour of whatever grows here,
// which unlike albedo does not turn to rock or snow where the ground does.
void surfaceAt(vec4 field, vec2 wp, vec2 rel, float height, float slope, float footprint,
               out vec3 albedo, out vec3 detail, out float snow, out vec4 cover, out vec3 foliage) {
  float moisture = field.x, substrate = field.y, channel = field.z;

  // Thresholds are placed against the measured fbm distribution (mean 0.500,
  // sd 0.128), not across a notional 0..1 — see tools/check-biomes.js.
  // Narrow bands: tussock is the middle of this ramp, so a wide transition
  // leaves it covering most of the valley by default.
  float dryness = 1.0 - smoothstep(0.425, 0.495, moisture);
  float wetness = smoothstep(0.505, 0.575, moisture);

  vec3 dry = mix(C_DUNE, C_SALT, smoothstep(0.40, 0.60, substrate));
  vec3 wet = mix(C_SWAMP, C_FOREST, smoothstep(0.40, 0.60, substrate));

  albedo = C_TUSSOCK;
  albedo = mix(albedo, dry, dryness);
  albedo = mix(albedo, wet, wetness);
  albedo = mix(albedo, C_BRAID, channel);

  // Dunes ripple, swamp is glassy, gravel is coarse and busy.
  detail = vec3(0.40, 1.0, 0.0);
  detail = mix(detail, vec3(0.16, 0.7, 0.0), dryness);
  detail = mix(detail, vec3(0.55, 0.4, 0.8), wetness);
  detail = mix(detail, vec3(1.30, 1.3, 0.0), channel);

  // Altitude bands. Band edges wander by a couple of hundred metres, so no
  // boundary follows a contour line. slope here is 1 - n.y: 0.13 is 30 degrees,
  // 0.29 is 45, 0.5 is 60.
  float alt = height + (vnoise(wp * 0.0023) - 0.5) * 140.0 + (vnoise(wp * 0.021) - 0.5) * 50.0;

  float alpineBand = smoothstep(uBands.y - 70.0, uBands.y + 70.0, alt);
  float mountain = smoothstep(${glslFloat(WORLD.valleyFloorY + 500)}, ${glslFloat(WORLD.valleyFloorY + 1300)}, height);

  // Snow, which will not sit on anything steep. This is the surface that
  // actually catches the sunset.
  snow = smoothstep(uBands.z, uBands.w, alt) * (1.0 - smoothstep(0.34, 0.70, slope));

  // Each band's noise only runs where that band can show, which is most of the
  // cost of the ground: full snow and the valley floor need neither.
  float beech = 0.0, plants = 0.0;
  vec3 highGround = C_ROCK, grasses = C_SNOWGRASS, alpineFlora = C_HERB;
  if (mountain > 0.0 && snow < 1.0) {

  // Treeline: tussock and scrub, with tongues of beech that thin out with height.
  // The standing forest itself is not modelled yet; it is only the dark edge.
  vec3 treeline = C_SNOWGRASS;
  if (alpineBand < 1.0) {
  float tuft = softNoise(rel, 0.035, 0.0, footprint) * 0.6 + softNoise(rel, 0.19, 7.0, footprint) * 0.4;
  treeline = mix(C_SNOWGRASS, C_SCRUB, smoothstep(0.50, 0.60, tuft));
  float stand = softNoise(rel, 0.0042, 0.0, footprint) * 0.65 + softNoise(rel, 0.037, 3.0, footprint) * 0.35;
  float climb = clamp((alt - uBands.x) / (uBands.y - uBands.x) * 0.5 + 0.5, 0.0, 1.0);
  float beechLine = mix(0.47, 0.68, climb);
  beech = smoothstep(beechLine - 0.012, beechLine + 0.012, stand)
              * (1.0 - smoothstep(0.24, 0.38, slope));
  grasses = treeline;
  treeline = mix(treeline, C_BEECH, beech);
  }

  // Alpine: scree and bare rock, with plants only on the easier ground.
  vec3 alpineGround = C_SCREE;
  if (alpineBand > 0.0) {
  vec3 rocky = mix(C_SCREE, C_ROCK, smoothstep(0.12, 0.32, slope));
  float patches = softNoise(rel, 0.045, 0.0, footprint) * 0.55 + softNoise(rel, 0.31, 5.0, footprint) * 0.45;
  plants = smoothstep(0.49, 0.57, patches) * (1.0 - smoothstep(0.10, 0.24, slope))
               * (1.0 - smoothstep(uBands.y, uBands.z, alt));
  vec3 flora = mix(C_HERB, C_CUSHION, smoothstep(0.52, 0.62, softNoise(rel, 1.3, 9.0, footprint)));
  alpineFlora = flora;
  alpineGround = mix(rocky, flora, plants);
  }

  // Bluffs stay bare at any height.
  highGround = mix(treeline, alpineGround, alpineBand);
  highGround = mix(highGround, C_ROCK, smoothstep(0.26, 0.44, slope));
  }

  albedo = mix(albedo, highGround, mountain);
  detail = mix(detail, mix(vec3(0.70, 1.1, 0.0), vec3(1.10, 1.5, 0.0), alpineBand), mountain);

  albedo = mix(albedo, C_SNOW, snow);
  // Round bumps go well before the snow is complete. Even a tenth of their strength
  // left under snow catches the low sun and draws bright arcs around the viewer.
  detail = mix(detail, vec3(0.30, 0.0, 0.10), smoothstep(0.0, 0.45, snow));

  float bare = 1.0 - smoothstep(0.26, 0.44, slope);
  cover = vec4((1.0 - alpineBand) * (1.0 - beech) * bare,
               alpineBand * (1.0 - plants) * (1.0 - smoothstep(0.42, 0.62, slope)),
               alpineBand * plants * bare, 0.0) * mountain * (1.0 - snow);

  foliage = mix(alpineFlora, grasses, cover.x / max(cover.x + cover.z, 0.001));
  foliage = mix(vec3(dot(foliage, vec3(0.2126, 0.7152, 0.0722))), foliage, uChroma);

  // Pulling toward each surface's own luminance rather than toward grey keeps
  // the value structure intact while the chroma comes off.
  albedo = mix(vec3(dot(albedo, vec3(0.2126, 0.7152, 0.0722))), albedo, uChroma);
}

// How worn the ground is by the track, from 0 to 1. A real track has no ruled edge:
// the width wanders and the edge breaks up into the ground beside it.
float trackWear(vec2 uv, vec2 rel, float footprint) {
  float away = abs(texture2D(uTrail, uv).r - 0.5) * ${glslFloat(2 * TRAIL.fieldReach)};
  float halfWidth = ${glslFloat(TRAIL.treadWidth / 2)};
  if (away > halfWidth * 3.0) return 0.0;

  float wander = softNoise(rel, 0.31, 23.0, footprint) - 0.5;
  float broken = softNoise(rel, 1.9, 29.0, footprint) - 0.5;
  float edge = halfWidth * (1.0 + wander * 1.1 + broken * 0.8);
  float soft = max(0.25, footprint * 1.5);

  // Too far away to see the width, it thins out rather than drawing a bright line.
  return (1.0 - smoothstep(edge - soft, edge + soft, away)) * min(1.0, halfWidth / max(footprint, 0.001));
}

// The whole ground surface at a point. Requires GROUND_DETAIL_GLSL and the uBiome
// and uTrail uniforms.
void groundSurface(vec2 rel, float height, float dist, out vec3 albedo, out vec3 n, out vec3 detail) {
  vec2 wp = cameraPosition.xz + rel;
  n = groundNormal(wp, dist);
  float facing = viewFacing(vec3(wp.x, height, wp.y), n);
  float footprint = pixelFootprint(facing, dist);
  float grazing = grazingFade(facing);
  float slope = clamp(1.0 - n.y, 0.0, 1.0);

  vec2 uv = (wp - uField.x) / uField.y;
  float snow;
  vec4 cover;
  vec3 foliage;
  surfaceAt(texture2D(uBiome, uv), wp, rel, height, slope, footprint, albedo, detail, snow, cover, foliage);

  // The real bumps, which the mesh only draws at its vertices.
  vec3 bumps = groundBumps(wp, length(rel), height);
  n = normalize(n - vec3(bumps.y, 0.0, bumps.z));

  float wear = trackWear(uv, rel, footprint);

  albedo *= speckle(rel, detail.x * 4.0, 0.30 * detail.y * grazing, footprint)
          * speckle(rel, detail.x * 15.0, 0.30 * detail.y * grazing, footprint)
          * speckle(rel, detail.x * 47.0, 0.40 * detail.y * grazing, footprint);

  // Colour only. With the sun this low, tilting the normal by even a little makes
  // every ripple a bright line, and the snow looks raked.
  if (snow > 0.0) albedo *= 1.0 + 0.10 * sastrugi(rel, footprint) * snow;

  // Mottling at two scales, so the ground reads as a surface at every range
  // rather than only where the detail normal reaches. 625 m survives to the
  // horizon; 59 m is still several pixels wide at 2 km, so neither aliases.
  float macro = vnoise(wp * 0.0016);
  float meso  = softNoise(rel, 0.017, 0.0, footprint);
  albedo *= uGround.x * (0.78 + 0.44 * macro) * (1.0 + 0.5 * (meso - 0.5));

  // Worn earth and gravel. Where the ground is bright this is trodden snow rather
  // than dirt, so less earth shows through.
  if (wear > 0.0) {
    float grit = speckle(rel, 1.7, 0.18 * grazing, footprint) * speckle(rel, 7.0, 0.25 * grazing, footprint)
               * speckle(rel, 24.0, 0.2 * grazing, footprint);
    vec3 earth = vec3(1.06, 0.97, 0.84) * uGround.x * 1.45 * grit;
    float brightness = dot(albedo, vec3(0.2126, 0.7152, 0.0722)) / uGround.x;
    albedo = mix(albedo, earth, wear * (0.9 - 0.65 * smoothstep(1.4, 2.2, brightness)));
  }
}
`;
