import * as THREE from 'three';
import { bakeField } from './bake.js';
import { NOISE_GLSL } from './noise.glsl.js';
import { TERRAIN_HEIGHT_GLSL } from './terrain-height.glsl.js';
import { WORLD } from './config.js';
import { FIELD_RES, FIELD_SIZE, FIELD_MIN, HEIGHT_SCALE, groundSampler, splineSampler } from './ground-grid.js';

const BAKE_GLSL = /* glsl */`
  ${NOISE_GLSL}
  ${TERRAIN_HEIGHT_GLSL}
  uniform vec2 uExtent;
  varying vec2 vUv;
  void main() {
    float h = terrainHeight(uExtent.x + vUv * uExtent.y);
    float code = clamp(round(h * ${HEIGHT_SCALE}.0), -32768.0, 32767.0);
    gl_FragColor = vec4(code / ${HEIGHT_SCALE}.0, 0.0, 0.0, 1.0);
  }
`;

// Two signed heights fit in one portable RGBA8 readback pixel. Read the
// actual vertex samples back once, without running terrain noise a second time.
const PACK_GLSL = /* glsl */`
  uniform sampler2D uHeight;
  vec2 packHeight(ivec2 p) {
    float code = texelFetch(uHeight, p, 0).r * ${HEIGHT_SCALE}.0 + 32768.0;
    return vec2(floor(code / 256.0), mod(code, 256.0)) / 255.0;
  }
  void main() {
    ivec2 pixel = ivec2(gl_FragCoord.xy) * ivec2(2, 1);
    gl_FragColor = vec4(packHeight(pixel), packHeight(pixel + ivec2(1, 0)));
  }
`;

export async function createHeightfield(renderer) {
  if (!renderer.extensions.has('EXT_color_buffer_float')) {
    throw new Error('Terrain needs WebGL2 with float render targets');
  }
  const target = bakeField(renderer, {
    res: FIELD_RES, format: THREE.RedFormat, type: THREE.FloatType,
    filter: renderer.extensions.has('OES_texture_float_linear') ? THREE.LinearFilter : THREE.NearestFilter,
    uniforms: { uExtent: { value: new THREE.Vector2(FIELD_MIN, FIELD_SIZE) } },
    fragmentShader: BAKE_GLSL,
  });
  const width = FIELD_RES / 2;
  const packed = bakeField(renderer, {
    res: FIELD_RES, width, format: THREE.RGBAFormat, type: THREE.UnsignedByteType,
    filter: THREE.NearestFilter, uniforms: { uHeight: { value: target.texture } },
    fragmentShader: PACK_GLSL,
  });
  const bytes = new Uint8Array(width * FIELD_RES * 4);
  try {
    await renderer.readRenderTargetPixelsAsync(packed, 0, 0, width, FIELD_RES, bytes);
  } finally {
    packed.dispose();
  }

  const index = i => Math.max(0, Math.min(i + FIELD_RES / 2, FIELD_RES - 1));
  const vertexHeight = (x, z) => {
    const offset = 2 * (index(z) * FIELD_RES + index(x));
    return (bytes[offset] * 256 + bytes[offset + 1] - 32768) / HEIGHT_SCALE;
  };
  const sample = groundSampler(vertexHeight);
  if (Math.abs(sample(0, 0) - WORLD.valleyFloorY) > 25 || sample(WORLD.coastRadius + 3000, 0) > -100) {
    throw new Error('Terrain height readback failed its valley and offshore checks');
  }
  return { sample, smooth: splineSampler(vertexHeight), texture: target.texture, min: FIELD_MIN, size: FIELD_SIZE };
}
