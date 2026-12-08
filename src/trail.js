import * as THREE from 'three';
import { ATMOSPHERE_GLSL } from './atmosphere.js';
import { GROUND_LIGHT_GLSL } from './ground-light.glsl.js';
import { GROUND_DETAIL_GLSL } from './ground-detail.glsl.js';
import { BIOME_SURFACE_GLSL } from './biome.glsl.js';
import { CELL } from './ground-grid.js';
import { solveRidgeTrail, treadPositions } from './trail-route.js';
import { TrailWalk } from './trail-walk.js';
import { CAMERA, TRAIL } from './config.js';

const TREAD_VERTEX = /* glsl */`
  attribute float aAcross;    // -1 .. 1 across the tread

  varying vec3  vWorldPos;
  varying vec2  vRel;
  varying float vAcross;

  void main() {
    vAcross = aAcross;
    vWorldPos = position;
    vRel = position.xz - cameraPosition.xz;
    gl_Position = projectionMatrix * viewMatrix * vec4(vWorldPos, 1.0);
  }
`;

const TREAD_FRAGMENT = /* glsl */`
  ${ATMOSPHERE_GLSL}
  ${GROUND_LIGHT_GLSL}
  uniform sampler2D uHeight;
  uniform vec2 uField;
  uniform sampler2D uBiome;
  uniform float uTexel;

  ${GROUND_DETAIL_GLSL}
  ${BIOME_SURFACE_GLSL}

  varying vec3  vWorldPos;
  varying vec2  vRel;
  varying float vAcross;

  void main() {
    // Start from the same surface the terrain draws here, so the ribbon's edge
    // cannot be told from the ground beside it.
    float dist = length(vWorldPos - cameraPosition);
    vec3 surface, n, detail;
    groundSurface(vRel, vWorldPos.y, dist, surface, n, detail);

    // Worn earth and gravel down the middle. Where the surface is bright the path
    // is trodden snow rather than dirt, so less earth shows through.
    float facing = viewFacing(vWorldPos, n);
    float footprint = pixelFootprint(facing, dist);
    float grazing = grazingFade(facing);
    float wear = speckle(vRel, 1.7, 0.18 * grazing, footprint) * speckle(vRel, 7.0, 0.25 * grazing, footprint)
               * speckle(vRel, 24.0, 0.2 * grazing, footprint);
    vec3 earth = vec3(1.06, 0.97, 0.84) * uGround.x * 1.45 * wear;

    float brightness = dot(surface, vec3(0.2126, 0.7152, 0.0722)) / uGround.x;
    float worn = (1.0 - smoothstep(0.30, 0.95, abs(vAcross)))
               * (0.9 - 0.65 * smoothstep(1.4, 2.2, brightness));
    vec3 albedo = mix(surface, earth, worn);

    gl_FragColor = vec4(shadeGround(albedo, n, vWorldPos), 1.0);
  }
`;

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
    this.walk = new TrailWalk(points, heightfield.sample, CAMERA.trailLookRadius);
    if (stats.gradeCap > TRAIL.maxGrade) console.warn('Ridge trail required a relaxed grade cap', stats.gradeCap);

    const shared = {
      uHeight: { value: heightfield.texture },
      uField:  { value: new THREE.Vector2(heightfield.min, heightfield.size) },
      uTexel:  { value: CELL },
      uBiome:  { value: terrain.biomeTexture },
      ...terrain.groundUniforms,
    };

    this.group = new THREE.Group();
    this.group.add(this._buildTread(atmosphere, shared));
    this.group.add(this._buildMarkers(atmosphere, terrain.groundUniforms));
  }

  _tangent(i) {
    const n = this.path.length;
    const a = this.path[(i - 1 + n) % n], b = this.path[(i + 1) % n];
    const tx = b.x - a.x, tz = b.z - a.z;
    const len = Math.hypot(tx, tz) || 1;
    return [tx / len, tz / len];
  }

  _buildTread(atmosphere, shared) {
    const n = this.path.length;

    const positions = treadPositions(this.path);
    const across = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      across[i * 2] = -1;
      across[i * 2 + 1] = 1;
    }

    const index = [];
    for (let i = 0; i < n; i++) {
      const a = i * 2, b = a + 1;
      const c = ((i + 1) % n) * 2, d = c + 1;   // wraps, closing the loop
      index.push(a, c, b, b, c, d);
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('aAcross', new THREE.BufferAttribute(across, 1));
    geometry.setIndex(index);
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity);

    const material = new THREE.ShaderMaterial({
      uniforms: { ...atmosphere.uniforms, ...shared },
      vertexShader: TREAD_VERTEX,
      fragmentShader: TREAD_FRAGMENT,
      side: THREE.DoubleSide,
      // Coplanar with the terrain by construction, so it needs both a small
      // lift and a depth bias to stay out of a z-fight.
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
      fog: false,
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    return mesh;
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
        positions.push(base.x + lx * tz + lz * tx, base.h + TRAIL.lift + ly, base.z - lx * tx + lz * tz);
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
