import * as THREE from 'three';
import { createVehicleModel } from './vehicles.js';

/**
 * Rapier raycast-vehicle wrapper: chassis rigid body, four raycast wheels,
 * engine/brake/steering, surface-dependent grip and a reset.
 */

const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _fwd = new THREE.Vector3();
const _up = new THREE.Vector3();
const SURFACE_GRIP = { dirt: 1, gravel: 0.9, grass: 0.93, mud: 0.6 };

export class Vehicle {
  constructor({ scene, RAPIER, physics, world, specId, spawn, quality = 'high' }) {
    this.scene = scene;
    this.RAPIER = RAPIER;
    this.physics = physics;
    this.world = world;
    this.spec = null;
    this.model = null;
    this.wheelSpin = [0, 0, 0, 0];
    this.steerAngle = 0;
    this.braking = false;
    this.throttleInput = 0;
    this.surface = 'dirt';
    this.wheelContact = 4;
    this.rolloverTime = 0;
    this.distance = 0;
    this.headlights = [];
    this.spotTargets = [];
    this.quality = quality;
    this._lastPosition = new THREE.Vector3();

    this._create(specId, spawn);
  }

  _create(specId, spawn) {
    const { RAPIER, physics, scene, world } = this;
    const spec = (this.spec = createVehicleModel(specId));
    this.model = spec;
    this.specData = spec.spec;
    scene.add(spec.root);

    const s = spec.spec;
    const pos = spawn;
    const quat = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, spawn.yaw, 0));

    const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(pos.x, pos.y, pos.z)
      .setRotation(quat)
      .setLinearDamping(0.08)
      .setAngularDamping(1.7)
      .setCcdEnabled(true);
    this.body = physics.createRigidBody(bodyDesc);

    const colDesc = RAPIER.ColliderDesc
      .cuboid(s.body.w / 2, s.body.h / 2, s.body.l / 2)
      .setTranslation(0, -s.body.h * 0.3, 0)
      .setMass(s.mass)
      .setFriction(0.55)
      .setRestitution(0.04);
    this.collider = physics.createCollider(colDesc, this.body);

    this.controller = physics.createVehicleController(this.body);
    this.controller.indexUpAxis = 1;
    // Rapier's vehicle forward axis is +Z by default.

    const w = s.wheel;
    this.connections = [
      { x: -(w.track / 2), y: -w.hubY, z: w.base / 2, front: true },
      { x: w.track / 2, y: -w.hubY, z: w.base / 2, front: true },
      { x: -(w.track / 2), y: -w.hubY, z: -w.base / 2, front: false },
      { x: w.track / 2, y: -w.hubY, z: -w.base / 2, front: false },
    ];

    for (let i = 0; i < 4; i++) {
      const c = this.connections[i];
      this.controller.addWheel(
        { x: c.x, y: c.y, z: c.z },
        { x: 0, y: -1, z: 0 },
        { x: 1, y: 0, z: 0 },
        w.rest,
        w.radius,
      );
      this.controller.setWheelSuspensionStiffness(i, w.stiffness);
      this.controller.setWheelSuspensionCompression(i, 0.72);
      this.controller.setWheelSuspensionRelaxation(i, 1.0);
      this.controller.setWheelMaxSuspensionTravel(i, 0.32);
      this.controller.setWheelMaxSuspensionForce(i, s.mass * 60);
      this.controller.setWheelFrictionSlip(i, s.grip * 1.65);
      this.controller.setWheelSideFrictionStiffness(i, 0.85);
      this.controller.setWheelSteering(i, 0);
      this.controller.setWheelEngineForce(i, 0);
      this.controller.setWheelBrake(i, 0);
    }

    this._setupLights();
    this._syncVisuals(0);
    this._lastPosition.copy(this.position);
    this.setQuality(this.quality);
  }

  _setupLights() {
    const s = this.specData;
    const headMat = new THREE.SpotLight(0xffe3b3, 0, 42, 0.62, 0.5, 1.4);
    for (let i = 0; i < 2; i++) {
      const light = headMat.clone();
      const target = new THREE.Object3D();
      this.scene.add(target);
      this.scene.add(light);
      light.target = target;
      this.headlights.push(light);
      this.spotTargets.push(target);
    }
    this.headOn = true;
    void s;
  }

  setQuality(quality) {
    this.quality = quality;
    const on = quality === 'high';
    this.headlights.forEach((l) => { l.visible = this.headOn && on; });
    this.model.root.traverse((o) => {
      if (o.isMesh && o.material && o.material.isMeshStandardMaterial) {
        o.castShadow = on;
      }
    });
  }

  setHeadlights(on) {
    this.headOn = on;
    const visible = on && this.quality === 'high';
    this.headlights.forEach((l) => { l.visible = visible; });
  }

  get position() {
    return _v.copy(this.body.translation());
  }

  get forwardVector() {
    return _fwd.set(0, 0, 1).applyQuaternion(this.body.rotation());
  }

  get speedKmh() {
    const v = this.body.linvel();
    return Math.hypot(v.x, v.z) * 3.6;
  }

  get forwardSpeed() {
    const v = this.body.linvel();
    const f = this.forwardVector;
    return v.x * f.x + v.z * f.z;
  }

  get gear() {
    const sp = this.forwardSpeed;
    if (sp < -0.6) return 'R';
    if (Math.abs(sp) < 0.4) return 'N';
    const max = this.specData.maxSpeed;
    const ratio = Math.min(0.999, Math.abs(sp) / max);
    return String(1 + Math.floor(ratio * 5));
  }

  get upDot() {
    _up.set(0, 1, 0).applyQuaternion(this.body.rotation());
    return _up.y;
  }

  update(dt, input) {
    const s = this.specData;
    const controller = this.controller;

    const speed = this.forwardSpeed;
    const absSpeed = Math.abs(speed);
    this.throttleInput = input.throttle;

    // Steering eases in and tightens up at speed.
    const speedFactor = 1 / (1 + absSpeed * 0.055);
    const targetSteer = input.steer * s.steer * speedFactor * 1.15;
    const steerRate = s.steerSpeed * (input.steer === 0 ? 2.2 : 1);
    this.steerAngle = THREE.MathUtils.damp(this.steerAngle, targetSteer, steerRate, dt);

    // Engine / brake / reverse
    let engineTotal = 0;
    this.braking = false;
    if (input.throttle > 0.05) {
      const limit = Math.max(0, 1 - Math.pow(Math.max(0, speed) / s.maxSpeed, 2));
      engineTotal = s.engineForce * 1.8 * limit;
    } else if (input.throttle < -0.05) {
      if (speed > 0.8) {
        this.braking = true;
      } else {
        const limit = Math.max(0, 1 - Math.pow(Math.max(0, -speed) / (s.maxSpeed * 0.4), 2));
        engineTotal = -s.engineForce * 1.1 * limit;
      }
    }

    let brake = 0;
    if (this.braking) brake = s.brakeForce * 45;
    if (input.handbrake) brake = Math.max(brake, s.brakeForce * 70);

    for (let i = 0; i < 4; i++) {
      controller.setWheelSteering(i, this.connections[i].front ? this.steerAngle : 0);
      const drive = this.wheelContact > 0 ? engineTotal / 4 : 0;
      // The raycast vehicle's +force drives backwards down its local Z, so invert.
      controller.setWheelEngineForce(i, -drive);
      controller.setWheelBrake(i, brake);
    }

    // Surface grip at each wheel
    this.wheelContact = 0;
    for (let i = 0; i < 4; i++) {
      const contact = controller.wheelIsInContact(i);
      if (contact) this.wheelContact++;
      const p = controller.wheelContactPoint(i);
      const px = p ? p.x : this.position.x;
      const pz = p ? p.z : this.position.z;
      const surface = this.world.surfaceAt(px, pz);
      if (i === 0) this.surface = surface;
      let grip = s.grip * 1.65 * (SURFACE_GRIP[surface] || 1);
      if (input.handbrake && i > 1) grip *= 0.62;
      controller.setWheelFrictionSlip(i, grip * (contact ? 1 : 0.4));
    }

    // Handbrake pulls the nose in a little, like a real trail brake.
    if (input.handbrake && absSpeed > 3) {
      this.body.applyTorqueImpulse({ x: 0, y: input.steer * 220, z: 0 }, true);
    }

    // Anti-roll: gently level the truck while its tyres are on the ground.
    if (this.wheelContact >= 2) {
      const q = this.body.rotation();
      _up.set(0, 1, 0).applyQuaternion(q);
      const righting = new THREE.Vector3(0, 1, 0).cross(_up);
      const lean = righting.length();
      if (lean > 0.001) {
        righting.multiplyScalar((lean * s.mass * 3.2 * dt) / lean);
        this.body.applyTorqueImpulse({ x: righting.x, y: righting.y, z: righting.z }, true);
      }
    }

    // Keep the truck from spinning wildly after big hits.
    const ang = this.body.angvel();
    const maxYaw = 4.5;
    const maxPitchRoll = 6;
    if (Math.abs(ang.y) > maxYaw || Math.abs(ang.x) > maxPitchRoll || Math.abs(ang.z) > maxPitchRoll) {
      this.body.setAngvel({
        x: THREE.MathUtils.clamp(ang.x, -maxPitchRoll, maxPitchRoll),
        y: THREE.MathUtils.clamp(ang.y, -maxYaw, maxYaw),
        z: THREE.MathUtils.clamp(ang.z, -maxPitchRoll, maxPitchRoll),
      }, true);
    }

    if (this.upDot < 0.25) this.rolloverTime += dt;
    else this.rolloverTime = 0;

    controller.updateVehicle(dt);

    // Brake lights
    const brakeOn = this.braking || input.handbrake || (input.throttle < -0.05 && speed > 0.5);
    this.spec.lights.brake.forEach((m) => {
      m.material.emissiveIntensity = brakeOn ? 2.4 : 0.3;
    });
  }

  syncVisuals(dt) {
    this._syncVisuals(dt);
  }

  _syncVisuals(dt) {
    const t = this.body.translation();
    const r = this.body.rotation();
    this.model.root.position.set(t.x, t.y, t.z);
    this.model.root.quaternion.set(r.x, r.y, r.z, r.w);
    this.model.root.updateMatrixWorld(true);

    const s = this.specData;
    const speed = this.forwardSpeed;
    const q = this.body.rotation();
    _q.set(q.x, q.y, q.z, q.w);

    for (let i = 0; i < 4; i++) {
      const c = this.connections[i];
      const wheel = this.model.wheels[i];
      const len = this.controller.wheelSuspensionLength(i) || s.wheel.rest;
      const side = i % 2 === 0 ? -1 : 1;
      void side;

      wheel.group.position.set(c.x, c.y - Math.min(len, s.wheel.rest + 0.2), c.z);

      this.wheelSpin[i] -= (speed / s.wheel.radius) * dt;
      const steer = this.connections[i].front ? this.steerAngle : 0;
      wheel.group.rotation.set(this.wheelSpin[i], steer, 0, 'YXZ');
    }

    // Headlights aim a little down the trail.
    if (this.headlights.length) {
      _fwd.set(0, 0, 1).applyQuaternion(_q);
      for (let i = 0; i < this.headlights.length; i++) {
        const light = this.headlights[i];
        const side = i === 0 ? -0.55 : 0.55;
        const off = _v.set(side, 0.32, s.body.l / 2 - 0.15).applyQuaternion(_q);
        light.position.set(t.x + off.x, t.y + off.y, t.z + off.z);
        const tgt = this.spotTargets[i];
        tgt.position.set(t.x + _fwd.x * 30, t.y + _fwd.y * 30 - 2.2, t.z + _fwd.z * 30);
      }
    }

    // Distance driven (horizontal, only when actually moving)
    const dx = t.x - this._lastPosition.x;
    const dz = t.z - this._lastPosition.z;
    if (dt > 0 && Math.abs(speed) > 0.4) this.distance += Math.hypot(dx, dz);
    this._lastPosition.set(t.x, t.y, t.z);
  }

  reset() {
    const spawn = this.world.spawn;
    this.respawn(spawn.x, spawn.y, spawn.z, spawn.yaw);
  }

  respawn(x, y, z, yaw) {
    const quat = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, 0));
    this.body.setTranslation({ x, y, z }, true);
    this.body.setRotation({ x: quat.x, y: quat.y, z: quat.z, w: quat.w }, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.steerAngle = 0;
    this.rolloverTime = 0;
    this._lastPosition.set(x, y, z);
    this._syncVisuals(0);
  }

  /** Place the truck at the nearest checkpoint (used by R after the first gate). */
  respawnAtCheckpoint(cp) {
    const y = cp.y + this.rideHeight + 0.35;
    this.respawn(cp.x, y, cp.z, cp.yaw);
  }

  get rideHeight() {
    const w = this.specData.wheel;
    return w.rest + w.hubY + w.radius;
  }

  dispose() {
    this.scene.remove(this.model.root);
    this.headlights.forEach((l) => this.scene.remove(l));
    this.spotTargets.forEach((t) => this.scene.remove(t));
    this.physics.removeVehicleController(this.controller);
    this.physics.removeRigidBody(this.body);
  }
}
