import * as THREE from 'three';
import { CAMERA, SUN } from './config.js';
import { paceFactor } from './trail-walk.js';

const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

// Pointer-lock first person. Following the trail is the piece itself: the walk
// sets position and carries the view round the bends, and the mouse only turns
// the head. Free walking clamps to the ground; fly mode (F) is for scouting
// composition while the world is being built.
export class FirstPersonControls {
  constructor(camera, domElement, getGroundHeight, walk) {
    this.camera = camera;
    this.dom = domElement;
    this.getGroundHeight = getGroundHeight;
    this.walk = walk;

    this.enabled = false;
    this.entered = false;    // the walk waits at the title screen
    this.following = false;
    this.paused = false;
    this.pace = 1;           // testing multiplier on trailSpeed
    this.trailDistance = 0;
    this.sidehill = -1;      // the section a debug jump is inspecting, if any
    this._pathYaw = 0;
    this._roll = 0;
    this._pose = {};
    this.flying = false;
    this.yaw = -THREE.MathUtils.degToRad(SUN.azimuth);   // open facing the sunset
    this.pitch = 0;
    this.keys = new Set();
    this.lookSpeed = 0.0021;

    this._euler = new THREE.Euler(0, 0, 0, 'YXZ');
    this._dir = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._move = new THREE.Vector3();

    this._bind();
  }

  _bind() {
    // Bound to the window, not the canvas: the start veil is a fixed-position
    // overlay and would otherwise swallow the click before it ever lands.
    window.addEventListener('click', (e) => {
      if (e.target?.closest?.('#panel')) return;   // let the sliders work
      this.dom.requestPointerLock();
    });

    document.addEventListener('pointerlockchange', () => {
      this.enabled = document.pointerLockElement === this.dom;
      this.entered ||= this.enabled;
      document.dispatchEvent(new CustomEvent('valley:lock', { detail: this.enabled }));
    });

    document.addEventListener('mousemove', (e) => {
      if (!this.enabled) return;
      this.yaw -= e.movementX * this.lookSpeed;
      this.pitch -= e.movementY * this.lookSpeed;
      this.pitch = THREE.MathUtils.clamp(this.pitch, -Math.PI / 2 + 0.02, Math.PI / 2 - 0.02);
    });

    window.addEventListener('keydown', (e) => {
      this.keys.add(e.code);
      if (!e.repeat) this._onKeyPress(e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
  }

  _onKeyPress(code) {
    if (code === 'KeyF') {
      const { x, z } = this.camera.position;
      if (this.following) {
        this.following = false;
        this.flying = true;
      } else if (!this.flying || this.getGroundHeight(x, z) >= CAMERA.shoreLimit) {
        this.flying = !this.flying;
      }
    } else if (code === 'KeyT') {
      if (this.following) {
        this.following = false;
      } else {
        const { x, z } = this.camera.position;
        this.joinTrail(this.walk.nearestDistance(x, z));
      }
    } else if (code === 'BracketRight') {
      this.pace = Math.min(this.pace * 2, CAMERA.trailMaxPace);
    } else if (code === 'BracketLeft') {
      this.pace = Math.max(this.pace / 2, 1);
    } else if (code === 'KeyN') {
      this._jumpToSidehill(1);
    } else if (code === 'KeyB') {
      this._jumpToSidehill(-1);
    } else if (code === 'Space' && this.following) {
      this.paused = !this.paused;
    }
  }

  // Debug: land a short walk before the next remaining sidehill.
  _jumpToSidehill(direction) {
    const from = this.following ? this.trailDistance
      : this.walk.nearestDistance(this.camera.position.x, this.camera.position.z);
    const index = this.walk.nextSidehill(from, direction);
    if (index < 0) return;
    this.joinTrail(this.walk.sidehills[index].start - CAMERA.sidehillApproach);
    this.sidehill = index;
  }

  // Start following from a distance along the walk, looking down the track.
  joinTrail(distance) {
    this.following = true;
    this.flying = false;
    this.paused = false;
    this.sidehill = -1;
    this.trailDistance = this.walk.wrap(distance);

    const { tx, tz } = this.walk.poseAt(this.trailDistance, this._pose);
    this._pathYaw = Math.atan2(-tx, -tz);
    this.yaw = this._pathYaw;
    this.pitch = 0;
    this._followTrail(0);
  }

  _followTrail(dt) {
    if (this.entered && !this.paused) {
      const speed = CAMERA.trailSpeed * this.pace * paceFactor(this._pose.climb);
      this.trailDistance = this.walk.wrap(this.trailDistance + speed * dt);
    }

    // Stop reporting a sidehill once it has been walked past.
    if (this.sidehill >= 0) {
      const { start, length } = this.walk.sidehills[this.sidehill];
      const past = this.walk.wrap(this.trailDistance - (start - CAMERA.sidehillApproach));
      if (past > CAMERA.sidehillApproach + length) this.sidehill = -1;
    }

    // The ride widens with speed: fast-forwarding should not jackhammer the view.
    const span = Math.max(CAMERA.trailRide, CAMERA.trailSpeed * this.pace * 0.12);
    const pose = this.walk.poseAt(this.trailDistance, this._pose, span);
    this.camera.position.set(pose.x, pose.y + CAMERA.eyeHeight, pose.z);
    this._bobHead(pose);

    // Add the bend to yaw rather than replacing it, so wherever the mouse has
    // turned the head stays turned as the track carries the body round.
    const pathYaw = Math.atan2(-pose.tx, -pose.tz);
    this.yaw += wrapAngle(pathYaw - this._pathYaw);
    this._pathYaw = pathYaw;
  }

  // Footsteps, tied to distance so they stop when the walk does. The head dips and
  // rises once per step and sways across once per stride, with a little roll. Gone
  // by the speeds used for scouting, where it would only be a shake.
  _bobHead(pose) {
    const { stride, lift, sway, rollDeg } = CAMERA.trailBob;
    const strength = 1 - THREE.MathUtils.smoothstep(this.pace, 2, 8);
    const step = Math.PI * this.trailDistance / stride;
    const across = strength * sway * Math.sin(step);

    this.camera.position.y += strength * lift * Math.cos(2 * step);
    this.camera.position.x -= across * pose.tz;
    this.camera.position.z += across * pose.tx;
    this._roll = strength * THREE.MathUtils.degToRad(rollDeg) * Math.sin(step);
  }

  get heading() {
    // Yaw 0 looks down -Z (north); positive yaw turns anticlockwise. Compass
    // degrees run clockwise from north, hence the negation.
    return ((-THREE.MathUtils.radToDeg(this.yaw)) % 360 + 360) % 360;
  }

  update(dt) {
    const k = this.keys;

    if (this.following) this._followTrail(dt);

    this._euler.set(this.pitch, this.yaw, this.following ? this._roll : 0);
    this.camera.quaternion.setFromEuler(this._euler);

    if (!this.enabled || this.following) return;

    const running = k.has('ShiftLeft') || k.has('ShiftRight');
    const speed = this.flying ? CAMERA.flySpeed * (running ? 4 : 1)
                              : (running ? CAMERA.runSpeed : CAMERA.walkSpeed);

    // Horizontal basis — walking should ignore pitch entirely.
    this._dir.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    this._right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));

    this._move.set(0, 0, 0);
    if (k.has('KeyW')) this._move.add(this._dir);
    if (k.has('KeyS')) this._move.sub(this._dir);
    if (k.has('KeyD')) this._move.add(this._right);
    if (k.has('KeyA')) this._move.sub(this._right);
    if (this._move.lengthSq() > 0) this._move.normalize();

    const fromX = this.camera.position.x, fromZ = this.camera.position.z;
    this.camera.position.addScaledVector(this._move, speed * dt);

    if (this.flying) {
      const lift = (k.has('Space') ? 1 : 0) - (k.has('KeyC') ? 1 : 0);
      this.camera.position.y += lift * speed * dt;
    } else {
      // The sea bed is 140 m down and perfectly walkable as far as the height
      // query is concerned, so without this you can stroll underwater to the
      // ice wall. The waterline is the edge of the world on foot.
      const ahead = this.getGroundHeight(this.camera.position.x, this.camera.position.z);
      if (ahead < CAMERA.shoreLimit) {
        this.camera.position.x = fromX;
        this.camera.position.z = fromZ;
      }

      const ground = ahead < CAMERA.shoreLimit ? this.getGroundHeight(fromX, fromZ) : ahead;
      this.camera.position.y = ground + CAMERA.eyeHeight;
    }
  }
}
