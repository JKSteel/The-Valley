import * as THREE from 'three';
import { CAMERA, SUN, WORLD } from './config.js';
import { Atmosphere } from './atmosphere.js';
import { createSky } from './sky.js';
import { createHeightfield } from './heightfield.js';
import { Biomefield } from './biomefield.js';
import { Terrain } from './terrain.js';
import { createOcean } from './ocean.js';
import { createIceWall } from './ice-wall.js';
import { Trail } from './trail.js';
import { GroundCover } from './ground-cover.js';
import { FirstPersonControls } from './controls.js';
import { Post } from './post.js';
import { createUI } from './ui.js';

async function start() {
  // No antialias: the scene reaches the canvas through the post chain's own targets,
  // so canvas multisampling would only ever smooth one full-screen quad.
  const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(innerWidth, innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;   // handled in the final post pass
  document.body.appendChild(renderer.domElement);

  // A shader that fails to compile is logged to the console and then skipped,
  // so the object simply never appears. Surface it instead.
  renderer.debug.onShaderError = (gl, program, vs, fs) => {
    const log = (shader, label) => {
      const text = gl.getShaderInfoLog(shader)?.trim();
      return text ? `--- ${label} ---\n${text}` : '';
    };
    const message = [
      gl.getProgramInfoLog(program)?.trim(),
      log(vs, 'vertex'), log(fs, 'fragment'),
    ].filter(Boolean).join('\n\n');

    console.error(message);
    window.valleyError?.('Shader failed to compile\n\n' + message);
  };

  const scene = new THREE.Scene();

  const camera = new THREE.PerspectiveCamera(
    CAMERA.fov, innerWidth / innerHeight, CAMERA.near, CAMERA.far);
  scene.add(camera);                            // the sky is parented to it

  const atmosphere = new Atmosphere();
  camera.add(createSky(atmosphere));

  const heightfield = await createHeightfield(renderer);
  const biomefield = new Biomefield(renderer, heightfield);
  const terrain = new Terrain(atmosphere, heightfield, biomefield);
  scene.add(terrain.group);
  scene.add(createOcean(atmosphere));
  scene.add(createIceWall(atmosphere, terrain.groundUniforms));

  const trail = new Trail(atmosphere, heightfield, terrain);
  scene.add(trail.group);

  const cover = new GroundCover(atmosphere, heightfield, biomefield, terrain, trail.ground);
  scene.add(cover.group);

  const controls = new FirstPersonControls(
    camera, renderer.domElement, trail.ground, trail.walk);

  // The walk runs clockwise, so its heading is a quarter turn ahead of its
  // bearing from the centre. Start where that heading is into the sunset.
  const bearing = THREE.MathUtils.degToRad(SUN.azimuth - 90);
  controls.joinTrail(trail.walk.nearestDistance(
    WORLD.ridgeRadius * Math.sin(bearing), -WORLD.ridgeRadius * Math.cos(bearing)));

  const post = new Post(renderer, scene, camera);
  const ui = createUI(atmosphere, post, terrain);

  addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
    post.setSize(innerWidth, innerHeight);
  });

  if (!document.getElementById('err').textContent) {
    document.getElementById('entry-status').textContent = 'Click to enter';
  }
  const clock = new THREE.Clock();

  renderer.setAnimationLoop(() => {
    const frameTime = clock.getDelta();
    const dt = Math.min(frameTime, 0.1);
    const elapsed = clock.elapsedTime;

    controls.update(dt);
    terrain.update(camera);
    cover.update(renderer, camera);
    atmosphere.update(elapsed);
    post.update(elapsed, atmosphere.sunDir);
    ui.update(frameTime, controls);

    post.render(dt);
  });
}

await start();
