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

  varying vec3 vWorldPos;
  varying vec3 vTint;
  varying vec3 vNormal;

  void main() {
    vTint = aTint;
    vNormal = normal;
    vWorldPos = position;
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

  _tangent(i) {
    const n = this.path.length;
    const a = this.path[(i - 1 + n) % n], b = this.path[(i + 1) % n];
    const tx = b.x - a.x, tz = b.z - a.z;
    const len = Math.hypot(tx, tz) || 1;
    return [tx / len, tz / len];
  }

  _buildMarkers(atmosphere, shared) {
    // A DOC-style orange triangle on a weathered post, plate square to the
    // direction of travel so it faces you as you walk up to it.
    const post = new THREE.BoxGeometry(0.07, 1.35, 0.07)
      .translate(0, 0.675, 0).toNonIndexed();
    const postPos = post.attributes.position.array;
    const postNrm = post.attributes.normal.array;

    const plate = new Float32Array([
      -0.13, 1.00, 0.0,   0.13, 1.00, 0.0,   0.0, 1.33, 0.0,
    ]);
    const plateNrm = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]);

    const POST_TINT = new THREE.Color().setHex(0x2b2620, THREE.SRGBColorSpace);
    const PLATE_TINT = new THREE.Color().setHex(0xff6a13, THREE.SRGBColorSpace);

    const spacing = Math.max(20, TRAIL.markerSpacing);

    const positions = [], normals = [], tints = [];

    const emit = (src, nrm, tint, base, tx, tz) => {
      for (let v = 0; v < src.length; v += 3) {
        const lx = src[v], ly = src[v + 1], lz = src[v + 2];
        // Rotate so local +z runs along the trail.
        positions.push(base.x + lx * tz + lz * tx, this.ground(base.x, base.z) + ly, base.z - lx * tx + lz * tz);
        normals.push(nrm[v] * tz + nrm[v + 2] * tx, nrm[v + 1],
                     -nrm[v] * tx + nrm[v + 2] * tz);
        tints.push(tint.r, tint.g, tint.b);
      }
    };

    let distance = 0, nextMarker = 0;
    for (let i = 0; i < this.path.length; i++) {
      const p = this.path[i], q = this.path[(i + 1) % this.path.length];
      if (distance >= nextMarker) {
        const [tx, tz] = this._tangent(i);
        emit(postPos, postNrm, POST_TINT, p, tx, tz);
        emit(plate, plateNrm, PLATE_TINT, p, tx, tz);
        nextMarker += spacing;
      }
      distance += Math.hypot(q.x - p.x, q.z - p.z);
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geometry.setAttribute('aTint', new THREE.Float32BufferAttribute(tints, 3));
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
