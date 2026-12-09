import * as THREE from 'three';
import { ATMOSPHERE_GLSL } from './atmosphere.js';
import { GROUND_LIGHT_GLSL } from './ground-light.glsl.js';
import { GROUND_HEIGHT_GLSL } from './ground-height.js';
import { GROUND_DETAIL_GLSL } from './ground-detail.glsl.js';
import { BIOME_SURFACE_GLSL } from './biome.glsl.js';
import { BAKE_VERTEX } from './bake.js';
import { CELL } from './ground-grid.js';
import { COVER, TRAIL, glslFloat } from './config.js';

// Stones and tussock around the camera.
//
// Each kind is a square of grid cells that follows the camera, with at most one
// object per cell. Everything about an object comes from its cell's hash and the
// ground there, so objects stay put as the window slides over them and nothing has
// to be stored or streamed.
//
// A small texture holds one pixel per object, and a pass redraws it whenever the
// camera crosses into a new grid cell, with the same functions the ground uses. That is what puts an object on the visible
// surface in the right biome and colour: running those functions for every vertex
// of every object instead would cost far more, and on the CPU they do not exist.
//
// A kind can have several meshes. All of them read the same texture, the nearer ones
// only its middle, and each object changes mesh at a distance of its own, so there is
// no ring where the detail visibly drops. Objects shrink away only at the outer edge
// of the kind, and at its inner edge if it has one.

const PLACE_PASS = (kind) => /* glsl */`
  precision highp float;
  ${ATMOSPHERE_GLSL}
  ${GROUND_LIGHT_GLSL}
  uniform sampler2D uBiome;
  ${GROUND_HEIGHT_GLSL}
  ${GROUND_DETAIL_GLSL}
  ${BIOME_SURFACE_GLSL}

  uniform vec2 uBase;     // the grid cell under the camera
  uniform vec3 uEye;

  layout(location = 0) out vec4 outPlace;   // position, size
  layout(location = 1) out vec4 outLook;    // colour, spin

  // Plants need real cover. The thin edge of a patch is still bare ground to look at.
  float growing(float amount) {
    return smoothstep(0.3, 0.7, amount);
  }

  float chance(ivec2 cell, int seed) {
    return float(octaveHash(cell, seed)) / 4294967295.0;
  }

  void main() {
    ivec2 cell = ivec2(uBase) + ivec2(gl_FragCoord.xy) - ivec2(${kind.count / 2});
    float r = chance(cell, ${kind.seed} + 2);
    float tint = chance(cell, ${kind.seed} + 3);

    vec2 wp = (vec2(cell) + vec2(chance(cell, ${kind.seed}), chance(cell, ${kind.seed} + 1))) * ${glslFloat(kind.spacing)};

    vec2 slope;
    float base = splineGround(wp, slope);
    float height = base + groundBumps(wp, length(wp - uEye.xz), base).x;
    float steep = 1.0 - normalize(vec3(-slope.x, 1.0, -slope.y)).y;

    // This pass draws with a camera at the origin, so wp works as the relative
    // position too. The footprint is zero because nothing here is on screen.
    vec3 albedo, detail, foliage;
    float snow;
    vec4 cover;
    surfaceAt(texture2D(uBiome, (wp - uField.x) / uField.y), wp, wp, height, steep, 0.0,
              albedo, detail, snow, cover, foliage);
    float tone = uGround.x * (0.78 + 0.44 * vnoise(wp * 0.0016));

    float size, sink, share;
    vec3 colour;
    ${kind.choose}

    if (chance(cell, ${kind.seed} + 4) > share) size = 0.0;

    // Clear of the walked line, unless it is small enough to step over.
    float away = abs(texture2D(uTrail, (wp - uField.x) / uField.y).r - 0.5) * ${glslFloat(2 * TRAIL.fieldReach)};
    if (away < ${glslFloat(kind.clearance)} + size * 0.7) size *= ${glslFloat(kind.onTrack)};

    outPlace = vec4(wp.x, height + sink * size, wp.y, size);
    outLook = vec4(colour, chance(cell, ${kind.seed} + 5));
  }
`;

const INSTANCE_GLSL = (kind, mesh) => /* glsl */`
  uniform sampler2D uPlace;
  uniform sampler2D uLook;
  uniform ivec2 uSlots;    // where this mesh's part of the texture starts

  vec4 place, look;
  float scale;

  // Sets place, look and scale. False if this object is not there, or belongs to
  // another of this kind's meshes at this distance.
  bool readInstance() {
    ivec2 slot = ivec2(gl_InstanceID % ${mesh.count}, gl_InstanceID / ${mesh.count}) + uSlots;
    place = texelFetch(uPlace, slot, 0);
    if (place.w <= 0.0) return false;

    look = texelFetch(uLook, slot, 0);
    float dist = length(place.xyz - cameraPosition);

    // Handing over a cell early also covers the side of the square that lies a cell
    // nearer when the camera is at the far side of its own cell.
    float swap = ${glslFloat(kind.spacing)} + fract(look.w * 37.0) * ${glslFloat(SWAP_SCATTER)};
    if (dist < ${glslFloat(mesh.from)} - swap) return false;
    ${mesh.to < kind.reach ? `if (dist >= ${glslFloat(mesh.to)} - swap) return false;` : ''}

    scale = place.w * (1.0 - smoothstep(${glslFloat(kind.reach * 0.72)}, ${glslFloat(kind.reach * 0.95)}, dist));
    ${kind.from ? `scale *= smoothstep(${glslFloat(kind.from)}, ${glslFloat(kind.from * 1.4)}, dist);` : ''}
    return scale > 0.0;
  }

  vec3 spun(vec3 p, float angle) {
    float c = cos(angle), s = sin(angle);
    return vec3(c * p.x + s * p.z, p.y, c * p.z - s * p.x);
  }
`;

const STONE_VERTEX = (kind, mesh) => /* glsl */`
  ${INSTANCE_GLSL(kind, mesh)}

  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec3 vColour;
  varying vec3 vSurface;
  varying float vLift;

  void main() {
    if (!readInstance()) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }

    // Every stone is one shape, so its proportions and lean vary a lot.
    float spin = look.w;
    vec3 shape = vec3(0.7 + 0.5 * fract(spin * 9.1), 0.5 + 0.4 * fract(spin * 3.7), 1.0);
    float lean = (fract(spin * 5.3) - 0.5) * 0.8;
    float cl = cos(lean), sl = sin(lean);

    vec3 p = position * shape;
    p = vec3(p.x, cl * p.y - sl * p.z, sl * p.y + cl * p.z);
    p = spun(p, spin * 6.2832);

    vec3 n = normal / shape;
    n = vec3(n.x, cl * n.y - sl * n.z, sl * n.y + cl * n.z);

    // Facets turned from a low sun would turn a far boulder into a black dot.
    vNormal = mix(spun(n, spin * 6.2832), vec3(0.0, 1.0, 0.0), ${glslFloat(mesh.soften)} * length(n));
    vColour = look.rgb;
    vSurface = position * 3.1 + spin * 40.0;
    vLift = p.y;
    vWorldPos = place.xyz + p * scale;
    gl_Position = projectionMatrix * viewMatrix * vec4(vWorldPos, 1.0);
  }
`;

const STONE_FRAGMENT = /* glsl */`
  ${ATMOSPHERE_GLSL}
  ${GROUND_LIGHT_GLSL}

  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec3 vColour;
  varying vec3 vSurface;
  varying float vLift;

  void main() {
    vec3 n = normalize(vNormal);

    // Mottled, and dark where it meets the ground, which is most of what seats it.
    float mottle = vnoise(vSurface.xy * 2.3 + vSurface.z) * 0.6 + vnoise(vSurface.zx * 7.0) * 0.4;
    float seated = mix(0.5, 1.0, smoothstep(-0.25, 0.3, vLift));
    vec3 albedo = vColour * (0.72 + 0.56 * mottle) * seated;

    gl_FragColor = vec4(shadeGround(albedo, n, vWorldPos), 1.0);
  }
`;

const TUFT_VERTEX = (kind, mesh) => /* glsl */`
  ${INSTANCE_GLSL(kind, mesh)}
  uniform float uTime;

  attribute vec3 aSide;    // half the blade's width, as a direction
  attribute float aAlong;  // 0 at the root, 1 at the tip

  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec3 vColour;
  varying float vAlong;

  void main() {
    if (!readInstance()) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }

    float spin = look.w * 6.2832;
    float dist = length(place.xyz - cameraPosition);

    // Blades wider than life further out: a thin one would break up between pixels.
    // A mesh with fewer of them widens to keep the same mass.
    vec3 p = position + aSide * (1.0 + dist * 0.07) * ${glslFloat(mesh.widen)};
    p = spun(p, spin) * scale;

    // A slow lean in the wind, more toward the tip.
    float bend = aAlong * aAlong * scale * 0.05;
    p.xz += bend * vec2(sin(uTime * 0.8 + spin), cos(uTime * 0.6 + spin * 1.3));

    vNormal = spun(normal, spin);
    vColour = look.rgb;
    vAlong = aAlong;
    vWorldPos = place.xyz + p;
    gl_Position = projectionMatrix * viewMatrix * vec4(vWorldPos, 1.0);
  }
`;

const TUFT_FRAGMENT = /* glsl */`
  ${ATMOSPHERE_GLSL}
  ${GROUND_LIGHT_GLSL}

  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec3 vColour;
  varying float vAlong;

  void main() {
    vec3 n = normalize(vNormal);
    vec3 albedo = vColour * mix(0.45, 1.25, vAlong);

    // Thin blades glow when the sun is behind them, tips most of all.
    vec3 toEye = normalize(cameraPosition - vWorldPos);
    float glow = pow(max(dot(toEye, -uSunDir), 0.0), 3.0) * vAlong * 0.8;
    vec3 lit = surfaceLight(albedo, n) + albedo * uSunLight * uGround.z * glow;

    gl_FragColor = vec4(applyAerial(lit, vWorldPos, cameraPosition), 1.0);
  }
`;

// A small repeatable random source, so every load builds the same shapes.
function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = Math.imul(state ^ (state >>> 15), 2246822519) + 1 >>> 0;
    return ((state ^ (state >>> 13)) >>> 0) / 4294967296;
  };
}

// An angular boulder: flat faces, pushed in and out by a function of direction, so
// that vertices shared between faces stay together.
export function stoneGeometry(detail) {
  const geometry = new THREE.IcosahedronGeometry(1, detail);
  const p = geometry.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const k = 1 + 0.2 * Math.sin(x * 4.1 + z * 1.7) + 0.14 * Math.sin(y * 5.3 - x * 2.3) + 0.1 * Math.sin(z * 7.7 + y * 3.1);
    p.setXYZ(i, x * k, y * k, z * k);
  }
  geometry.computeVertexNormals();
  return geometry;
}

// A clump of arching blades, each a tapering strip. Normals lean mostly upward, so
// that the clump is lit as one soft mass rather than as hundreds of strips.
export function tuftGeometry(blades, segments) {
  const random = seededRandom(7);
  const positions = [], sides = [], normals = [], along = [], index = [];

  for (let b = 0; b < blades; b++) {
    const angle = random() * Math.PI * 2;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const root = 0.2 * Math.sqrt(random());
    const rise = 0.7 + 0.4 * random();
    const droop = 0.25 + 0.5 * random();
    const width = 0.026 + 0.016 * random();
    const first = positions.length / 3;

    for (let s = 0; s <= segments; s++) {
      const t = s / segments;
      const out = root + droop * t * t;
      const half = width * (1 - t * t);
      for (const side of [-1, 1]) {
        positions.push(cos * out, rise * t * (1 - 0.3 * droop * t), sin * out);
        sides.push(-sin * half * side, 0, cos * half * side);
        const up = 0.8;
        const len = Math.hypot(cos * (1 - up), up, sin * (1 - up));
        normals.push(cos * (1 - up) / len, up / len, sin * (1 - up) / len);
        along.push(t);
      }
    }
    for (let s = 0; s < segments; s++) {
      const a = first + s * 2;
      index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('aSide', new THREE.Float32BufferAttribute(sides, 3));
  geometry.setAttribute('aAlong', new THREE.Float32BufferAttribute(along, 1));
  geometry.setIndex(index);
  return geometry;
}

// How each kind decides, from the surface here, whether it is present and what it
// looks like. share, size and sink are per cell; r and tint are random in 0..1.
const CHOOSE_STONE = /* glsl */`
    share = cover.y * 0.6 + snow * 0.04;
    size = mix(0.1, 0.9, r * r * r * r);
    sink = -0.18;
    colour = mix(albedo, mix(C_ROCK, C_SCREE, tint), 0.75) * tone * (0.8 + 0.4 * tint);
`;

const CHOOSE_PEBBLE = /* glsl */`
    share = cover.y * 0.75 + cover.x * 0.1;
    size = mix(0.025, 0.11, r * r);
    sink = -0.1;
    colour = mix(albedo, mix(C_ROCK, C_SCREE, tint), 0.6) * tone * (0.75 + 0.5 * tint);
`;

// Far marks are sparse, so each is a large clump or boulder standing in for many.
const CHOOSE_FAR_STONE = /* glsl */`
    share = cover.y * 0.5;
    size = mix(0.3, 1.3, r * r);
    sink = -0.25;
    colour = mix(albedo, mix(C_ROCK, C_SCREE, tint), 0.45) * tone * (0.85 + 0.3 * tint);
`;

const CHOOSE_FAR_TUFT = /* glsl */`
    share = growing(cover.x) * 0.9 + growing(cover.z) * 0.4;
    size = mix(mix(0.5, 0.9, r), mix(1.3, 2.3, r), cover.x / max(cover.x + cover.z, 0.001));
    sink = -0.1;
    colour = foliage * tone * (0.65 + 0.6 * tint);
`;

const CHOOSE_TUFT = /* glsl */`
    share = growing(cover.x) * 0.78 + growing(cover.z) * 0.5;
    float tussock = cover.x / max(cover.x + cover.z, 0.001);
    size = mix(mix(0.14, 0.3, r), mix(0.65, 1.15, r), tussock);
    sink = -0.03;
    colour = foliage * tone * (0.8 + 0.4 * tint);
`;

const CHOICES = {
  stones: CHOOSE_STONE, pebbles: CHOOSE_PEBBLE, tufts: CHOOSE_TUFT,
  farStones: CHOOSE_FAR_STONE, farTufts: CHOOSE_FAR_TUFT,
};
const TUFT_KINDS = new Set(['tufts', 'farTufts']);

// How far ahead of its mesh's limit each object may change, in metres.
const SWAP_SCATTER = 8;

export class GroundCover {
  constructor(atmosphere, heightfield, biomefield, terrain, ground) {
    this.group = new THREE.Group();
    this.ground = ground;
    this.kinds = [];
    this.quarters = [];
    this._uniforms = terrain.groundUniforms;
    this._tone = this._chroma = NaN;

    const worldUniforms = {
      uHeight: { value: heightfield.texture },
      uField:  { value: new THREE.Vector2(heightfield.min, heightfield.size) },
      uTexel:  { value: CELL },
      uBiome:  { value: biomefield.texture },
      ...terrain.groundUniforms,
    };

    for (const name of Object.keys(COVER)) this._add(name, COVER[name], atmosphere, worldUniforms);
    this.reach = Math.max(...this.kinds.map(kind => kind.reach));

    this._camera = new THREE.Camera();   // at the origin: see the note in the pass
  }

  _add(name, settings, atmosphere, worldUniforms) {
    // Even, so that a cell sits at the middle.
    const cellsWithin = reach => Math.ceil(reach / settings.spacing) * 2;
    const reach = settings.meshes.at(-1).to;
    const kind = { ...settings, reach, count: cellsWithin(reach), choose: CHOICES[name] };

    const target = new THREE.WebGLRenderTarget(kind.count, kind.count, {
      count: 2, type: THREE.FloatType, format: THREE.RGBAFormat,
      minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
      depthBuffer: false, stencilBuffer: false, generateMipmaps: false,
    });

    const uBase = { value: new THREE.Vector2(NaN, NaN) };
    const uEye = { value: new THREE.Vector3() };
    const pass = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      uniforms: { ...atmosphere.uniforms, ...worldUniforms, uBase, uEye },
      vertexShader: BAKE_VERTEX,
      fragmentShader: PLACE_PASS(kind),
      depthTest: false,
      depthWrite: false,
    });
    const scene = new THREE.Scene();
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), pass);
    quad.frustumCulled = false;
    scene.add(quad);

    const tuft = TUFT_KINDS.has(name);
    const fullBlades = settings.meshes[0].blades;
    let from = 0;
    for (const { to, detail, blades, segments } of settings.meshes) {
      const shape = tuft ? tuftGeometry(blades, segments) : stoneGeometry(detail);
      const widen = tuft ? Math.sqrt(fullBlades / blades) : 1;

      // A nearer mesh only needs the middle of the square, which is what lets it have
      // so many more vertices.
      const span = Math.min(kind.count, cellsWithin(to));
      const start = (kind.count - span) / 2;

      // Past the closest objects, none can reach into view from a quarter of the
      // square the view does not enter, so each quarter is drawn only when it does.
      const pieces = from > 0
        ? [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([x, z]) => ({ x, z, span: span / 2,
            slots: [start + (x > 0 ? span / 2 : 0), start + (z > 0 ? span / 2 : 0)] }))
        : [{ span, slots: [start, start] }];

      for (const piece of pieces) {
        const mesh = { from, to, widen, count: piece.span, soften: settings.soften ?? 0 };
        const geometry = new THREE.InstancedBufferGeometry();
        geometry.index = shape.index;
        for (const key of Object.keys(shape.attributes)) geometry.setAttribute(key, shape.attributes[key]);
        geometry.instanceCount = piece.span * piece.span;
        geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity);

        const material = new THREE.ShaderMaterial({
          uniforms: {
            ...atmosphere.uniforms,
            ...worldUniforms,
            uPlace: { value: target.textures[0] },
            uLook:  { value: target.textures[1] },
            uSlots: { value: piece.slots },
          },
          vertexShader: (tuft ? TUFT_VERTEX : STONE_VERTEX)(kind, mesh),
          fragmentShader: tuft ? TUFT_FRAGMENT : STONE_FRAGMENT,
          side: tuft ? THREE.DoubleSide : THREE.FrontSide,
          fog: false,
        });
        const drawn = new THREE.Mesh(geometry, material);
        drawn.name = name;
        drawn.frustumCulled = false;
        drawn.renderOrder = -1;   // before the terrain, so its costly pixels under an object are never shaded
        this.group.add(drawn);
        if (piece.x) this.quarters.push({ drawn, x: piece.x, z: piece.z });
      }
      from = to;
    }

    this.kinds.push({ spacing: kind.spacing, reach, target, scene, uBase, uEye });
  }

  // Which quarters around the camera its view enters, from the directions of the view's
  // four corners on the ground plane. Looking steeply down, they can surround a quarter
  // without any lying in it, so everything draws. The tolerance is a few degrees: an
  // object standing just over the line still has width.
  _cullQuarters(camera) {
    const e = camera.matrixWorld.elements;
    const tanV = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2), tanH = tanV * camera.aspect;
    const steep = Math.abs(e[9]) > 0.6;

    for (const quarter of this.quarters) {
      let seen = steep;
      for (let c = 0; !seen && c < 4; c++) {
        const h = c & 1 ? tanH : -tanH, v = c & 2 ? tanV : -tanV;
        const rx = e[0] * h + e[4] * v - e[8], rz = e[2] * h + e[6] * v - e[10];
        const length = Math.hypot(rx, rz) || 1;
        seen = rx / length * quarter.x > -0.12 && rz / length * quarter.z > -0.12;
      }
      quarter.drawn.visible = seen;
    }
  }

  update(renderer, camera) {
    const { x, y, z } = camera.position;
    // Nothing is in reach from high in the air.
    this.group.visible = y - this.ground(x, z) < this.reach;
    if (!this.group.visible) return;

    this._cullQuarters(camera);

    // Objects carry their colour, so the panel's sliders have to reach them too.
    const tone = this._uniforms.uGround.value.x, chroma = this._uniforms.uChroma.value;
    const retuned = tone !== this._tone || chroma !== this._chroma;
    this._tone = tone;
    this._chroma = chroma;

    const previous = renderer.getRenderTarget();
    for (const { spacing, target, scene, uBase, uEye } of this.kinds) {
      const cellX = Math.floor(x / spacing), cellZ = Math.floor(z / spacing);
      if (!retuned && cellX === uBase.value.x && cellZ === uBase.value.y) continue;

      uBase.value.set(cellX, cellZ);
      uEye.value.set(x, y, z);
      renderer.setRenderTarget(target);
      renderer.render(scene, this._camera);
    }
    renderer.setRenderTarget(previous);
  }
}
