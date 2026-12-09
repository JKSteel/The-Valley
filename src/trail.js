import * as THREE from 'three';
import { ATMOSPHERE_GLSL } from './atmosphere.js';
import { GROUND_LIGHT_GLSL } from './ground-light.glsl.js';
import { altitudeBands } from './biome.glsl.js';
import { createGroundHeight } from './ground-height.js';
import { FIELD_RES } from './ground-grid.js';
import { solveRidgeTrail } from './trail-route.js';
import { bakeTrailField } from './trail-field.js';
import { TrailWalk } from './trail-walk.js';
import { CAMERA, TRAIL } from './config.js';

const MARKER_VERTEX = /* glsl */`
  attribute vec3 aTint;
  attribute vec2 aAxis;   // the pole's centre, x and z

  varying vec3 vWorldPos;
  varying vec3 vTint;
  varying vec3 vNormal;

  void main() {
    vTint = aTint;
    vNormal = normal;
    // Thicker with distance, or the next pole along would be narrower than a pixel.
    float widen = 1.0 + max(length(aAxis - cameraPosition.xz) - 30.0, 0.0) * 0.03;
    vWorldPos = position;
    vWorldPos.xz = aAxis + (position.xz - aAxis) * widen;
    gl_Position = projectionMatrix * viewMatrix * vec4(vWorldPos, 1.0);
  }
`;

const MARKER_FRAGMENT = /* glsl */`
  ${ATMOSPHERE_GLSL}
  ${GROUND_LIGHT_GLSL}

  varying vec3 vWorldPos;
  varying vec3 vTint;
  varying vec3 vNormal;

  void main() {
    vec3 n = normalize(vNormal);
    if (!gl_FrontFacing) n = -n;

    float ndl = max(dot(n, uSunDir), 0.0);
    vec3 light = uSunLight * ndl * uGround.z * 1.4 + ambientSky(n.y) * uGround.y * 1.5;

    // The orange carries a little of its own light. A marker you cannot pick
    // out of the hillside is not doing its job.
    vec3 col = vTint * light + vTint * 0.06;

    gl_FragColor = vec4(applyAerial(col, vWorldPos, cameraPosition), 1.0);
  }
`;

export class Trail {
  constructor(atmosphere, heightfield, terrain) {
    const { points, stats } = solveRidgeTrail(heightfield.sample);
    this.path = points;
    this.stats = stats;
    if (stats.gradeCap > TRAIL.maxGrade) console.warn('Ridge trail required a relaxed grade cap', stats.gradeCap);

    const bands = altitudeBands(stats.minY, stats.maxY);
    this.ground = createGroundHeight(heightfield.smooth, bands);
    this.walk = new TrailWalk(points, this.ground, CAMERA.trailLookRadius);
    terrain.setRoute(bands, this._bakeField(heightfield));

    this.group = new THREE.Group();
    this.group.add(this._buildMarkers(atmosphere, terrain.groundUniforms));
  }

  // The track itself is painted by the ground shader, from this.
  _bakeField(heightfield) {
    const field = bakeTrailField(this.walk.x, this.walk.z, {
      res: FIELD_RES, min: heightfield.min, size: heightfield.size, reach: TRAIL.fieldReach,
    });
    const texture = new THREE.DataTexture(field, FIELD_RES, FIELD_RES, THREE.RedFormat, THREE.UnsignedByteType);
    texture.minFilter = texture.magFilter = THREE.LinearFilter;
    texture.needsUpdate = true;
    return texture;
  }

  _buildMarkers(atmosphere, shared) {
    // An alpine pole: a metal rod with an orange sleeve near the top. It runs a little
    // below the ground so that bumps fading with distance cannot lift it clear.
    const rod = new THREE.CylinderGeometry(0.014, 0.014, 1.15, 8, 1, true)
      .translate(0, 0.425, 0).toNonIndexed();
    const sleeve = new THREE.CylinderGeometry(0.019, 0.019, 0.24, 12)
      .translate(0, 0.86, 0).toNonIndexed();

    const ROD_TINT = new THREE.Color().setHex(0x8f9396, THREE.SRGBColorSpace);
    const SLEEVE_TINT = new THREE.Color().setHex(0xff6a13, THREE.SRGBColorSpace);

    const spacing = Math.max(20, TRAIL.markerSpacing);

    const positions = [], normals = [], tints = [], axes = [];

    const emit = (shape, tint, x, z) => {
      const p = shape.attributes.position.array, n = shape.attributes.normal.array;
      const ground = this.ground(x, z);
      for (let v = 0; v < p.length; v += 3) {
        positions.push(x + p[v], ground + p[v + 1], z + p[v + 2]);
        normals.push(n[v], n[v + 1], n[v + 2]);
        tints.push(tint.r, tint.g, tint.b);
        axes.push(x, z);
      }
    };

    for (const { x, z } of this.walk.markers(spacing, TRAIL.markerOffset)) {
      emit(rod, ROD_TINT, x, z);
      emit(sleeve, SLEEVE_TINT, x, z);
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geometry.setAttribute('aTint', new THREE.Float32BufferAttribute(tints, 3));
    geometry.setAttribute('aAxis', new THREE.Float32BufferAttribute(axes, 2));
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity);

    const material = new THREE.ShaderMaterial({
      uniforms: { ...atmosphere.uniforms, ...shared },
      vertexShader: MARKER_VERTEX,
      fragmentShader: MARKER_FRAGMENT,
      side: THREE.DoubleSide,
      fog: false,
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    return mesh;
  }
}
