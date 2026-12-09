import * as THREE from 'three';
import { ATMOSPHERE_GLSL } from './atmosphere.js';

// The sky is a small sphere parented to the camera, pinned to the far plane and
// drawn after all the land and water, so only the pixels that actually show sky pay
// for it.
export function createSky(atmosphere) {
  const material = new THREE.ShaderMaterial({
    uniforms: atmosphere.uniforms,
    depthWrite: false,
    side: THREE.BackSide,
    fog: false,

    vertexShader: /* glsl */`
      varying vec3 vDir;
      void main() {
        vDir = normalize(mat3(modelMatrix) * position);
        gl_Position = (projectionMatrix * modelViewMatrix * vec4(position, 1.0)).xyww;
      }
    `,

    fragmentShader: /* glsl */`
      ${ATMOSPHERE_GLSL}
      varying vec3 vDir;
      void main() {
        gl_FragColor = vec4(skyColor(vDir), 1.0);
      }
    `,
  });

  const mesh = new THREE.Mesh(new THREE.SphereGeometry(10, 48, 32), material);
  mesh.renderOrder = 1000;
  mesh.frustumCulled = false;
  return mesh;
}
