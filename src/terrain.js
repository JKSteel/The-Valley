import * as THREE from 'three';
import { ATMOSPHERE_GLSL } from './atmosphere.js';
import { GROUND_LIGHT_GLSL } from './ground-light.glsl.js';
import { GROUND_HEIGHT_GLSL } from './ground-height.js';
import { BIOME_SURFACE_GLSL } from './biome.glsl.js';
import { GROUND_DETAIL_GLSL } from './ground-detail.glsl.js';
import { CELL, FIELD_SIZE } from './ground-grid.js';
import { GROUND } from './config.js';

// Geometry clipmap. Nested square rings around the camera, each level twice the
// cell size of the one inside it, down to about 29 cm. Every level reads the same
// height function, so they differ only in how finely they sample it.
//
// Each level snaps to its own grid, two of its cells at a time. The ring a level
// leaves open is a little smaller than the level inside it can ever be, so the two
// always overlap rather than needing stitching geometry. The overlap is harmless:
// shading depends only on world position, so which of them wins the depth test
// makes no visible difference.

const SEGS      = 128;   // cells per side, every level
const LEVELS    = 12;
const FINEST    = CELL / 32;

const HALF = SEGS / 2;

// Keep the island inside the outer ring when the camera flies beyond the coast.
function snappedCentre(v, cell) {
  const step = 2 * cell;
  return Math.round(THREE.MathUtils.clamp(v, -FIELD_SIZE / 2, FIELD_SIZE / 2) / step) * step;
}

function buildLevelGeometry(hollow) {
  const stride = SEGS + 1;
  const positions = new Float32Array(stride * stride * 3);

  for (let j = 0; j <= SEGS; j++) {
    for (let i = 0; i <= SEGS; i++) {
      const o = (j * stride + i) * 3;
      positions[o]     = i - HALF;   // grid index, scaled by cell size in the shader
      positions[o + 1] = 0;
      positions[o + 2] = j - HALF;
    }
  }

  // The child is half this wide. It and this level can each be off centre by a
  // little, so leave open two cells less than its footprint on every side.
  const lo = SEGS / 4 + 2, hi = (SEGS * 3) / 4 - 2;
  const index = [];
  for (let j = 0; j < SEGS; j++) {
    for (let i = 0; i < SEGS; i++) {
      if (hollow && i >= lo && i < hi && j >= lo && j < hi) continue;
      const a = j * stride + i, b = a + 1, c = b + stride, d = a + stride;
      index.push(a, d, b, b, d, c);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setIndex(index);
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity);
  return geometry;
}

const VERTEX = /* glsl */`
  ${GROUND_HEIGHT_GLSL}

  uniform vec2  uCenter;
  uniform float uCell;

  varying vec3 vWorldPos;
  varying vec2 vRel;

  void main() {
    // local is vec2, so .y is the world z axis.
    vec2 local = position.xz;

    // Toward the edge, slide this level's odd vertices onto its even ones, which
    // is the next level's grid. Measured from the camera rather than the snapped
    // centre, so it moves smoothly and nothing pops as the level snaps. The camera
    // is never more than a cell from the centre, so it is complete by the edge.
    vec2 rel = uCenter + local * uCell - cameraPosition.xz;
    float d = max(abs(rel.x), abs(rel.y)) / (uCell * ${HALF.toFixed(1)});
    local -= mod(local, 2.0) * clamp((d - 0.72) / 0.24, 0.0, 1.0);

    vec2 wp = uCenter + local * uCell;
    vec2 slope;
    float base = splineGround(wp, slope);
    float dist = length(wp - cameraPosition.xz);
    vWorldPos = vec3(wp.x, base + groundBumps(wp, dist, base).x, wp.y);
    vRel = wp - cameraPosition.xz;

    gl_Position = projectionMatrix * viewMatrix * vec4(vWorldPos, 1.0);
  }
`;

const FRAGMENT = /* glsl */`
  ${ATMOSPHERE_GLSL}

  ${GROUND_LIGHT_GLSL}

  uniform sampler2D uBiome;

  ${GROUND_HEIGHT_GLSL}
  ${GROUND_DETAIL_GLSL}
  ${BIOME_SURFACE_GLSL}

  varying vec3 vWorldPos;
  varying vec2 vRel;

  void main() {
    // Normals from the heightmap rather than the mesh, so shading detail is
    // independent of which clipmap level you happen to be standing on.
    float dist = length(vWorldPos - cameraPosition);
    vec3 albedo, n, detail;
    groundSurface(vRel, vWorldPos.y, dist, albedo, n, detail);

    vec3 lit = surfaceLight(albedo, n);

    // Standing water throws the low sun straight back at you. Without this,
    // swamp reads as dark dirt rather than as something wet.
    if (detail.z > 0.01) {
      vec3 hv = normalize(normalize(cameraPosition - vWorldPos) + uSunDir);
      lit += uSunHalo * pow(max(dot(n, hv), 0.0), 90.0) * detail.z * 0.9;
    }

    gl_FragColor = vec4(applyAerial(lit, vWorldPos, cameraPosition), 1.0);
  }
`;

export class Terrain {
  constructor(atmosphere, heightfield, biomefield) {
    this.group = new THREE.Group();
    this.levels = [];

    const field = new THREE.Vector2(heightfield.min, heightfield.size);

    // Shared across every level — and with the trail — so the panel retunes
    // the whole world at once.
    this.groundUniforms = {
      uGround: {
        value: new THREE.Vector4(
          GROUND.albedo, GROUND.skyFill, GROUND.sunGain, GROUND.skyWarmth),
      },
      uChroma: { value: GROUND.chroma },
      uBands: { value: new THREE.Vector4() },   // both set once the route is solved
      uTrail: { value: null },
    };

    const solid = buildLevelGeometry(false);
    const ring = buildLevelGeometry(true);

    for (let l = 0; l < LEVELS; l++) {
      const uCenter = { value: new THREE.Vector2() };

      const material = new THREE.ShaderMaterial({
        // Spread shares the atmosphere's uniform objects, so one edit still
        // repaints every level at once.
        uniforms: {
          ...atmosphere.uniforms,
          uHeight: { value: heightfield.texture },
          uBiome:  { value: biomefield.texture },
          uField:  { value: field },
          uTexel:  { value: CELL },
          uCell:   { value: FINEST * 2 ** l },
          ...this.groundUniforms,
          uCenter,
        },
        vertexShader: VERTEX,
        fragmentShader: FRAGMENT,
        side: THREE.DoubleSide,
        fog: false,
      });

      const mesh = new THREE.Mesh(l === 0 ? solid : ring, material);
      mesh.frustumCulled = false;
      this.group.add(mesh);
      this.levels.push({ uCenter, cell: FINEST * 2 ** l });
    }
  }

  setRoute({ low, alpine, snow, snowFull }, trailField) {
    this.groundUniforms.uBands.value.set(low, alpine, snow, snowFull);
    this.groundUniforms.uTrail.value = trailField;
  }

  update(camera) {
    for (const { uCenter, cell } of this.levels) {
      uCenter.value.set(snappedCentre(camera.position.x, cell), snappedCentre(camera.position.z, cell));
    }
  }
}
