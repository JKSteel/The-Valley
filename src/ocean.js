import * as THREE from 'three';
import { ATMOSPHERE_GLSL } from './atmosphere.js';
import { OCEAN, glslFloat } from './config.js';

// The sea as seen from a ridge kilometres away: no wave is drawn as geometry, and
// most are never drawn at all.
//
// A wave too small for its pixel still tilts the water, so instead of being sampled,
// which is what fizzes, its slope goes into a statistic: how rough the water is here.
// Sun glitter and sky reflection both read that statistic, and they come out smooth at
// any distance. Waves that do span several pixels add to the surface's actual tilt.
//
// The surface is a disc that travels with the camera and reaches almost to the horizon.
// Each pixel works out where its ray meets the water itself, so nothing depends on how
// finely the disc is divided.

const swellRows = OCEAN.swell.map(({ turn, wavelength, slope }) => {
  const angle = THREE.MathUtils.degToRad(OCEAN.windBearing + turn);
  return `vec4(${glslFloat(Math.sin(angle))}, ${glslFloat(Math.cos(angle))}, ${glslFloat(wavelength)}, ${glslFloat(slope)})`;
}).join(', ');

const windAngle = THREE.MathUtils.degToRad(OCEAN.windBearing);
const WIND = `vec2(${glslFloat(Math.sin(windAngle))}, ${glslFloat(Math.cos(windAngle))})`;

const VERTEX = /* glsl */`
  varying vec3 vRay;

  void main() {
    // Relative to the camera throughout: the outer rings are too far out to be
    // added to a world position and still mean anything.
    vRay = vec3(position.x, -cameraPosition.y, position.z);
    gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * vRay, 1.0);
  }
`;

const FRAGMENT = /* glsl */`
  ${ATMOSPHERE_GLSL}

  uniform sampler2D uHeight;
  uniform vec2 uField;     // world min, world size
  uniform vec3 uDeep;
  uniform vec3 uShallow;
  uniform float uRoughness;
  uniform vec4 uFog;       // inner radius, width of the edge, height, how far the edge wanders

  varying vec3 vRay;

  const vec4 SWELL[${OCEAN.swell.length}] = vec4[](${swellRows});
  const vec2 WIND = ${WIND};

  // Drifting wind lanes, long along the wind. Calm water mirrors the sky, ruffled water
  // catches the sun, and that contrast is most of what moves at this distance.
  float windRuffle(vec2 wp, float footprint) {
    vec2 moved = wp - WIND * uTime * ${glslFloat(OCEAN.windDrift)};
    float along = dot(moved, WIND), across = dot(moved, vec2(WIND.y, -WIND.x));
    float wide = vnoise(vec2(along / 5200.0, across / 1700.0));
    float lanes = vnoise(vec2(along / 1700.0 + uTime * 0.008, across / 520.0) + 13.0);
    float fine = 0.5;
    if (footprint < 300.0) {
      fine = mix(vnoise(vec2(along / 520.0, across / 170.0) + 27.0 - uTime * 0.02), 0.5, smoothstep(60.0, 300.0, footprint));
    }
    return mix(0.12, 2.4, smoothstep(0.3, 0.7, 0.5 * wide + 0.33 * lanes + 0.17 * fine));
  }

  // Resolved waves into slope, unresolved ones into variance.
  void swell(vec2 wp, float footprint, out vec2 slope, inout float variance) {
    float warp = vnoise(wp * 0.0009);
    float groups = 0.5 + vnoise(wp * 0.0004 + 7.0);
    slope = vec2(0.0);
    for (int i = 0; i < ${OCEAN.swell.length}; i++) {
      vec4 wave = SWELL[i];
      float k = 6.28318 / wave.z;
      float amount = wave.w * groups;
      float seen = 1.0 - smoothstep(0.25, 0.6, footprint / wave.z);
      if (seen > 0.0) {
        float phase = dot(wave.xy, wp) * k - sqrt(9.81 * k) * uTime + warp * (8.0 + 2.4 * float(i));
        slope += wave.xy * amount * seen * cos(phase);
      }
      variance += 0.5 * amount * amount * (1.0 - seen);
    }
  }

  // Depth is a stand-in for distance from shore, because the bed falls away evenly.
  // Waves arrive at a walking pace in lines, until they are too thin for a pixel.
  float surf(vec2 wp, float depth, float footprint) {
    if (depth > 30.0) return 0.0;
    float lines = sin(depth * 0.55 + uTime * 0.32 + 5.0 * vnoise(wp * 0.004));
    float crest = 0.5 + 0.5 * lines;
    float seen = 1.0 - smoothstep(12.0, 45.0, footprint);
    float pulse = mix(0.35, crest * crest * crest, seen);
    float broken = smoothstep(0.25, 0.7, vnoise(wp * 0.006 + uTime * 0.01));
    float swash = 1.0 - smoothstep(0.0, 4.0, depth);
    return clamp((1.0 - smoothstep(6.0, 28.0, depth)) * (0.15 + pulse) * (0.45 + 0.55 * broken) + swash * 0.35, 0.0, 1.0);
  }

  float fogTop(vec2 p, float footprint) {
    vec2 drift = WIND * uTime * ${glslFloat(OCEAN.fogDrift)};
    vec2 q = p - drift;

    // The edge wanders at several sizes, so that it comes in as tongues and islands.
    float tongues = 0.6 * vnoise(q / 8000.0 + 3.0) + 0.28 * vnoise(q / 2600.0 + 5.0) + 0.12 * vnoise(q / 800.0 + 17.0);
    float bank = smoothstep(uFog.x, uFog.x + uFog.y, length(p) + (tongues - 0.5) * uFog.w);
    if (bank <= 0.0) return -1.0;

    float billow = 0.55 * vnoise(q / 2400.0) + 0.3 * vnoise(q / 900.0 + 9.0);
    billow += 0.15 * mix(vnoise(q / 300.0 + 21.0), 0.5, smoothstep(90.0, 400.0, footprint));
    return uFog.z * bank * (0.05 + 1.3 * billow * billow + 0.25 * billow);
  }

  // Marches the ray through the fog layer. Returns opacity; hit is how far along the
  // ray it became solid, and lit is its colour there.
  float seaFog(vec3 rd, float tSea, float pixel, out float hit, out vec3 lit) {
    hit = tSea;
    lit = vec3(0.0);
    vec3 eye = cameraPosition;

    // Nothing to do until the ray is both low enough and far enough out.
    float tTop = eye.y > uFog.z ? (eye.y - uFog.z) / -rd.y : 0.0;
    float inner = uFog.x - uFog.w * 0.5;
    float a = dot(rd.xz, rd.xz), b = dot(eye.xz, rd.xz), c = dot(eye.xz, eye.xz) - inner * inner;
    float tOut = c < 0.0 ? (-b + sqrt(max(b * b - a * c, 0.0))) / a : 0.0;
    float start = max(tTop, tOut);
    float end = min(tSea, start + 70000.0);
    if (start >= end) return 0.0;

    // Step forward to the first point inside the fog, then close in on where it starts:
    // stopping at the step alone draws every step as a contour across the bank.
    const int STEPS = 14;
    float before = start, after = -1.0;
    for (int i = 0; i < STEPS; i++) {
      float s = (float(i) + 0.7) / float(STEPS);
      float t = start + (end - start) * s * s;
      vec3 q = eye + rd * t;
      if (fogTop(q.xz, t * pixel / max(-rd.y, 0.02)) > q.y) { after = t; break; }
      before = t;
    }
    if (after < 0.0) return 0.0;

    for (int i = 0; i < 5; i++) {
      float t = 0.5 * (before + after);
      vec3 q = eye + rd * t;
      if (fogTop(q.xz, t * pixel / max(-rd.y, 0.02)) > q.y) after = t;
      else before = t;
    }
    hit = after;

    // How much fog lies behind that point decides how solid it looks.
    float tau = 0.0;
    float last = hit;
    for (int i = 1; i <= 3; i++) {
      float t = min(hit + float(i * i) * 260.0 / max(-rd.y * 12.0 + 0.4, 0.4), end);
      vec3 q = eye + rd * t;
      float top = fogTop(q.xz, t * pixel / max(-rd.y, 0.02));
      tau += clamp((top - q.y) / 110.0, 0.0, 1.0) * (t - last) * 0.0028;
      last = t;
    }
    if (tau <= 0.0) return 0.0;

    // Shaded as a surface: the tops catch a low sun and their far sides go cool.
    vec3 p = eye + rd * hit;
    float foot = hit * pixel / max(-rd.y, 0.02);
    float e = max(120.0, foot);
    float h = fogTop(p.xz, foot);
    vec3 n = normalize(vec3(h - fogTop(p.xz + vec2(e, 0.0), foot), e * 0.5, h - fogTop(p.xz + vec2(0.0, e), foot)));

    float ndl = clamp(dot(n, uSunDir) * 0.75 + 0.25, 0.0, 1.0);
    vec3 horizon = skyWith(normalize(vec3(rd.x, 0.02, rd.z)), 0.0, 0.0);
    vec3 dome = skyWith(vec3(0.0, 1.0, 0.0), 0.0, 0.0);
    // Hollows between the tops sit in their own shade.
    float raised = smoothstep(0.1, 0.9, h / uFog.z);
    lit = (horizon * 0.5 + dome * 0.28 + uSunLight * ndl * 0.14) * mix(0.62, 1.1, raised);

    // A ray skimming a crest meets little fog there, but what lies under it is still
    // more fog rather than open water.
    vec3 sea = eye + rd * tSea;
    float below = clamp(fogTop(sea.xz, tSea * pixel / max(-rd.y, 0.02)) / 160.0, 0.0, 1.0);
    return max(1.0 - exp(-tau), below);
  }

  // The usual mist, in cleaner air, with its colour taken just above the horizon. Far
  // enough out the water has to become the sky behind it, and below the horizon the sky
  // is darker.
  vec3 seaAerial(vec3 color, vec3 rd, float dist) {
    float H = uMist.y / 0.6931472;
    float baseline = uMist.x * exp(-(cameraPosition.y - ${glslFloat(OCEAN.mistFloor)}) / H);
    float optical = ${glslFloat(OCEAN.seaAir)} * baseline * H * (exp(-dist * rd.y / H) - 1.0) / max(-rd.y, 1e-4);
    float clear = exp(-clamp(optical, 0.0, 40.0));
    vec3 mist = skyWith(normalize(vec3(rd.x, 0.006, rd.z)), 0.0, 0.0);
    mist += uSunHalo * phaseHG(dot(rd, uSunDir), uMist.w) * uMist.z;
    return mix(mist, color, clear);
  }

  void main() {
    vec3 rd = normalize(vRay);
    if (rd.y >= -1e-5) discard;

    float tSea = cameraPosition.y / -rd.y;
    vec2 rel = rd.xz * tSea;
    vec2 wp = cameraPosition.xz + rel;

    // Metres of water one pixel covers along the view, the long way across it.
    const float PIXEL = 0.00115;
    float footprint = tSea * PIXEL / max(-rd.y, 0.015);

    float variance = uRoughness * windRuffle(wp, footprint);
    vec2 slope;
    swell(wp, footprint, slope, variance);

    vec3 n = normalize(vec3(-slope.x, 1.0, -slope.y));
    vec3 toEye = -rd;

    // Sloped water seen at a low angle shows mostly the sides facing the viewer, which
    // reflect higher sky. Without this the distance is a mirror of the horizon's glare.
    float spread = sqrt(variance);
    vec3 reflected = reflect(rd, n);
    reflected.y = abs(reflected.y) + spread * 1.1;
    vec3 sky = skyWith(normalize(reflected), 0.0, 0.0);
    float facing = clamp(dot(toEye, n) + spread * 0.35, 0.0, 1.0);
    float fresnel = 0.02 + 0.98 * pow(1.0 - facing, 5.0);

    // Near the land the water lightens over the shelving bed.
    vec2 uv = (wp - uField.x) / uField.y;
    float depth = max(-texture2D(uHeight, uv).r, 0.0);
    vec3 body = mix(uDeep, uShallow, exp(-depth / ${glslFloat(OCEAN.shallowDepth)}));
    vec3 col = mix(body, sky, fresnel);

    // Sun glitter: the share of the unseen wave slopes that happen to mirror the sun,
    // a Gaussian in the angle between the mean surface and the mirroring direction.
    vec3 h = normalize(toEye + uSunDir);
    float c = max(dot(h, n), 0.05);
    float tan2 = 1.0 / (c * c) - 1.0;
    float mirrored = exp(-tan2 / (2.0 * variance)) / (6.28318 * variance * c * c * c * c);
    float fresnelSun = 0.02 + 0.98 * pow(1.0 - max(dot(toEye, h), 0.0), 5.0);
    col += uSunLight * min(${glslFloat(OCEAN.glitter)} * fresnelSun * mirrored / (4.0 * max(dot(toEye, n), 0.03)), ${glslFloat(OCEAN.glitterLimit)});

    float foam = surf(wp, depth, footprint);
    if (foam > 0.0) {
      vec3 foamLit = uSunLight * max(uSunDir.y, 0.0) * 0.5 + skyWith(vec3(0.0, 1.0, 0.0), 0.0, 0.0) * 0.7;
      col = mix(col, foamLit, foam);
    }

    float hit;
    vec3 fogLit;
    float fog = seaFog(rd, tSea, PIXEL, hit, fogLit);
    col = mix(col, fogLit, fog);

    gl_FragColor = vec4(seaAerial(col, rd, fog > 0.5 ? hit : tSea), 1.0);
  }
`;

// Rings that widen outward. The sea is flat, so these only have to keep depth accurate
// against the shoreline, which is close.
function buildDisc() {
  const SEGMENTS = 96;
  const positions = [0, 0, 0], index = [];

  let radius = 40;
  let rings = 0;
  while (radius < OCEAN.discRadius) {
    for (let s = 0; s < SEGMENTS; s++) {
      const a = (s / SEGMENTS) * Math.PI * 2;
      positions.push(Math.sin(a) * radius, 0, Math.cos(a) * radius);
    }
    radius *= 1.25;
    rings++;
  }

  const vertex = (ring, s) => 1 + ring * SEGMENTS + (s % SEGMENTS);
  for (let s = 0; s < SEGMENTS; s++) index.push(0, vertex(0, s), vertex(0, s + 1));
  for (let r = 0; r + 1 < rings; r++) {
    for (let s = 0; s < SEGMENTS; s++) {
      index.push(vertex(r, s), vertex(r + 1, s), vertex(r + 1, s + 1));
      index.push(vertex(r, s), vertex(r + 1, s + 1), vertex(r, s + 1));
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(index);
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity);
  return geometry;
}

export function createOcean(atmosphere, heightfield) {
  const { fog } = OCEAN;
  const material = new THREE.ShaderMaterial({
    uniforms: {
      ...atmosphere.uniforms,
      uHeight: { value: heightfield.texture },
      uField: { value: new THREE.Vector2(heightfield.min, heightfield.size) },
      uDeep: { value: new THREE.Vector3(...OCEAN.deep) },
      uShallow: { value: new THREE.Vector3(...OCEAN.shallow) },
      uRoughness: { value: OCEAN.roughness },
      uFog: { value: new THREE.Vector4(fog.radius, fog.edge, fog.height, fog.wander) },
    },
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    side: THREE.DoubleSide,
    fog: false,
  });

  const mesh = new THREE.Mesh(buildDisc(), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;       // let opaque land reject hidden water fragments
  return mesh;
}
