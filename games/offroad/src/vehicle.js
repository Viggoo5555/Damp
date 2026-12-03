import * as THREE from 'three';
import { createVehicleModel } from './vehicles.js';

/**
 * Car physics after Marco Monster's "Car Physics for Games" (v1.9).
 *
 * The chassis is a Rapier rigid body and each wheel is a downward raycast that
 * finds the contact point and terrain normal, so hills, bumps and airtime come
 * from the solver. The force model on top is the tutorial's:
 *
 *   - engine torque curve sampled at rpm, through gearbox, differential and
 *     transmission efficiency, to a drive force at the contact patch
 *   - wheel angular velocity integrated from drive, brake and traction torque,
 *     so wheelspin and lockup are emergent rather than scripted
 *   - slip ratio -> longitudinal force and slip angle -> lateral force through
 *     normalized Pacejka-style curves, scaled by each wheel's load
 *   - axle loads from Wf = (c/L)W - (h/L)Ma and Wr = (b/L)W + (h/L)Ma, which
 *     is the tutorial's weight transfer; suspension travel follows the load
 *   - aerodynamic drag (-Cdrag*v*|v|) and rolling resistance (-Crr*v)
 *
 * The trucks are 4x4, so drive torque is split across all four wheels; the
 * tutorial's rear-wheel-only derivation becomes the same with two driven wheels.
 */

const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _fwd = new THREE.Vector3();
const _up = new THREE.Vector3();
const _right = new THREE.Vector3();
const _hub = new THREE.Vector3();
const _down = new THREE.Vector3();
const _point = new THREE.Vector3();
const _vel = new THREE.Vector3();
const _wheelFwd = new THREE.Vector3();
const _wheelRight = new THREE.Vector3();
const _force = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _dir = new THREE.Vector3();

const SURFACE_GRIP = { dirt: 1, gravel: 0.9, grass: 0.93, mud: 0.62 };
// The world runs gravity at 11.8 m/s^2; loads must use the same value or the
// truck sits lower than its own weight transfer expects.
const GRAVITY = 11.8;
const RAD_TO_RPM = 60 / (2 * Math.PI);

/** Normalized tyre force from a slip value: the Pacejka-style curve. */
function tyreForce(slip, B, C, E) {
  const s = B * slip;
  return Math.sin(C * Math.atan(s - E * (s - Math.atan(s))));
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export class Vehicle {
  constructor({ scene, RAPIER, physics, world, specId, spawn, quality = 'high' }) {
    this.scene = scene;
    this.RAPIER = RAPIER;
    this.physics = physics;
    this.world = world;
    this.spec = null;
    this.model = null;
    this.wheelSpin = [0, 0, 0, 0];
    this.wheelOmega = [0, 0, 0, 0];
    this.wheelLoad = [0, 0, 0, 0];
    this.suspLen = [0, 0, 0, 0];
    this.contact = [false, false, false, false];
    this.wheelSlip = [0, 0, 0, 0];
    this.wheelSlipAngle = [0, 0, 0, 0];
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
    this.gearIndex = 1;
    this.rpm = 900;
    this.gearLabel = 'N';
    this._shiftTimer = 0;
    this._aLong = 0;
    this._prevFwd = 0;
    this._lastPosition = new THREE.Vector3();
    this._ray = null;
    // Crash state: how bent the truck is (0..1), whether the engine is dead,
    // and the velocity the tyres left it with, so postStep() can tell a hit
    // from ordinary suspension work.
    this.damage = 0;
    this.wrecked = false;
    this.crashCount = 0;
    this._crashCooldown = 0;
    this._preVel = { x: 0, y: 0, z: 0 };

    this._create(specId, spawn);
  }

  _create(specId, spawn) {
    const { RAPIER, physics, scene } = this;
    const spec = (this.spec = createVehicleModel(specId));
    this.model = spec;
    this.specData = spec.spec;
    scene.add(spec.root);

    const s = spec.spec;
    // spawn.y is already a chassis-origin height (the world adds clearance).
    const pos = spawn;
    const quat = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, spawn.yaw, 0));

    const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(pos.x, pos.y, pos.z)
      .setRotation(quat)
      .setLinearDamping(0)
      .setAngularDamping(0.7)
      .setCcdEnabled(true);
    this.body = physics.createRigidBody(bodyDesc);

    const colDesc = RAPIER.ColliderDesc
      .cuboid(s.body.w / 2, s.body.h / 2, s.body.l / 2)
      .setTranslation(0, -s.body.h * 0.3, 0)
      .setMass(s.mass)
      .setFriction(0.35)
      .setRestitution(0.03);
    this.collider = physics.createCollider(colDesc, this.body);

    const w = s.wheel;
    this.connections = [
      { x: -(w.track / 2), y: -w.hubY, z: w.base / 2, front: true },
      { x: w.track / 2, y: -w.hubY, z: w.base / 2, front: true },
      { x: -(w.track / 2), y: -w.hubY, z: -w.base / 2, front: false },
      { x: w.track / 2, y: -w.hubY, z: -w.base / 2, front: false },
    ];

    // Load-to-travel constant: the corner sits 0.11 m into its travel at rest.
    // Corner springs. The algebraic weight share holds the truck up, and this
    // term puts the body at its rest height: without it the support force is
    // the same at any height, so the chassis drifts down until its collider
    // rests on the terrain and drags.
    this.loadK = (s.mass * GRAVITY / 4) / 0.12;
    this.springK = (s.mass * GRAVITY / 4) / 0.12;
    this.springC = 2 * Math.sqrt(this.springK * (s.mass / 4)) * 0.45;
    this.maxLoad = s.mass * GRAVITY * 1.4;
    // CG height for the weight-transfer term. Kept a little lower than the
    // geometric centre: a high CG plus full tyre grip is exactly the rollover
    // threshold, and the tutorial's own Corvette numbers are lower than a
    // lifted 4x4's silhouette suggests.
    this.cgHeight = w.radius * 0.9 + w.hubY * 0.4;
    this._normals = [null, null, null, null];
    this.wheelInertia = 0.5 * (s.mass * 0.05) * w.radius * w.radius;
    this.drivetrain = s.drivetrain;
    this.Cdrag = s.drivetrain.Cdrag;
    this.Crr = s.drivetrain.Crr;

    // Peak of this tyre's slip-ratio curve: the most grip it can make, and the
    // slip at which that happens. Used to map a wanted force onto a slip.
    const t = s.drivetrain.tyre;
    let peakSlip = 0.1;
    let peakValue = 0;
    for (let i = 1; i <= 60; i++) {
      const sl = i * 0.01;
      const val = tyreForce(sl, t.B, t.C, t.E);
      if (val > peakValue) { peakValue = val; peakSlip = sl; }
    }
    this._tyrePeak = { slip: peakSlip, value: peakValue };

    this._setupLights();
    this._syncVisuals(0);
    this._lastPosition.copy(this.position);
    this.setQuality(this.quality);
  }

  _setupLights() {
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
    return this.gearLabel;
  }

  get upDot() {
    _up.set(0, 1, 0).applyQuaternion(this.body.rotation());
    return _up.y;
  }

  /** Slip ratio on the rising branch that produces normalized force n. */
  _slipForForce(n) {
    const t = this.drivetrain.tyre;
    let lo = 0;
    let hi = this._tyrePeak.slip;
    for (let i = 0; i < 18; i++) {
      const mid = (lo + hi) / 2;
      if (tyreForce(mid, t.B, t.C, t.E) < n) lo = mid;
      else hi = mid;
    }
    return (lo + hi) / 2;
  }

  /** Torque curve: linear interpolation between the (rpm, Nm) points. */
  _torqueAt(rpm) {
    const curve = this.drivetrain.torque;
    if (rpm <= curve[0][0]) return curve[0][1];
    for (let i = 1; i < curve.length; i++) {
      if (rpm <= curve[i][0]) {
        const [r0, t0] = curve[i - 1];
        const [r1, t1] = curve[i];
        return t0 + ((t1 - t0) * (rpm - r0)) / (r1 - r0);
      }
    }
    return curve[curve.length - 1][1];
  }

  _updateDrivetrain(dt, input, speed) {
    const d = this.drivetrain;

    // Reverse is a gear of its own, selected from the throttle while stopped.
    if (speed < 0.6 && input.throttle < -0.05 && this.gearIndex !== -1) {
      this.gearIndex = -1;
      this._shiftTimer = 0.3;
    } else if (this.gearIndex === -1 && (input.throttle > 0.05 || speed > 1.2)) {
      this.gearIndex = 1;
      this._shiftTimer = 0.3;
    }

    // rpm comes back from the driven wheels, as in the tutorial.
    let omegaSum = 0;
    for (let i = 0; i < 4; i++) omegaSum += this.wheelOmega[i];
    const avgOmega = omegaSum / 4;

    const ratio = this.gearIndex === -1 ? d.reverseGear : d.gears[this.gearIndex - 1];
    const total = ratio * d.finalDrive;
    this.rpm = clamp(Math.abs(avgOmega * RAD_TO_RPM * total), d.idle, d.redline);

    // Automatic shifting with a short torque cut. The lock stops it hunting
    // between two gears when a shift lands the rpm near the other threshold.
    this._shiftTimer = Math.max(0, this._shiftTimer - dt);
    this._shiftLock = Math.max(0, (this._shiftLock || 0) - dt);
    if (this._shiftTimer === 0 && this._shiftLock === 0 && this.gearIndex > 0 && speed > 1.5) {
      if (this.rpm > d.shiftUp && this.gearIndex < d.gears.length) {
        this.gearIndex++;
        this._shiftTimer = 0.2;
        this._shiftLock = 0.9;
      } else if (this.rpm < d.shiftDown && this.gearIndex > 1) {
        this.gearIndex--;
        this._shiftTimer = 0.2;
        this._shiftLock = 0.9;
      }
    }

    // Reverse drives from throttle below zero, forward from above it; braking
    // from speed must not also command engine torque.
    const wantsDrive = this.gearIndex === -1 ? input.throttle < 0 : input.throttle > 0;
    const throttle = this._shiftTimer > 0 || !wantsDrive ? 0 : Math.abs(input.throttle);
    // Crash damage costs compression: a bent truck pulls less.
    const maxTorque = this._torqueAt(this.rpm) * (1 - 0.55 * this.damage);
    let engineTorque = throttle * maxTorque;

    // Nitro is an overboost on top of the engine's own torque curve. The
    // fuel tank and when it may fire are the game's business, not the car's.
    if (input.boost && throttle > 0.02) engineTorque *= 1.6;

    // Closed throttle: the engine drags the wheels instead of driving them.
    if (throttle <= 0.02) {
      engineTorque = -Math.sign(avgOmega || speed) * maxTorque * 0.08;
    }
    if (this.gearIndex === -1) engineTorque = -engineTorque;

    this.gearLabel = this.gearIndex === -1
      ? 'R'
      : Math.abs(speed) < 0.4 && this.rpm < d.idle + 150 ? 'N' : String(this.gearIndex);

    const driveTorque = engineTorque * total * d.efficiency;
    this.driveTorquePerWheel = driveTorque / (d.drivenWheels || 4);
  }

  update(dt, input) {
    const s = this.specData;
    const d = this.drivetrain;

    // A wrecked truck still rolls and steers, but the engine is dead.
    if (this.wrecked) input = { ...input, throttle: 0, boost: false, handbrake: true };

    const speed = this.forwardSpeed;
    const absSpeed = Math.abs(speed);
    this.throttleInput = input.throttle;

    // Longitudinal acceleration, used for the tutorial's weight transfer.
    const rawAccel = clamp((speed - this._prevFwd) / Math.max(dt, 1e-4), -16, 16);
    this._prevFwd = speed;
    this._aLong = THREE.MathUtils.damp(this._aLong, rawAccel, 10, dt);

    // Steering from the driver, tightened with speed so a keyboard behaves like
    // a steering rack instead of a slot-car switch.
    const speedFactor = 1 / (1 + absSpeed * 0.045);
    const targetSteer = input.steer * s.steer * speedFactor * 1.1;
    const steerRate = s.steerSpeed * (input.steer === 0 ? 2.2 : 1);
    this.steerAngle = THREE.MathUtils.damp(this.steerAngle, targetSteer, steerRate, dt);

    this._updateDrivetrain(dt, input, speed);

    const t = this.body.translation();
    const q = this.body.rotation();
    _q.set(q.x, q.y, q.z, q.w);
    _fwd.set(0, 0, 1).applyQuaternion(_q).setY(0).normalize();
    _right.set(1, 0, 0).applyQuaternion(_q).setY(0).normalize();
    _down.set(0, -1, 0).applyQuaternion(_q);
    const linvel = this.body.linvel();
    const angvel = this.body.angvel();

    this.braking = input.throttle < -0.05 && speed > 0.8;
    const brakeTorque = this.braking ? s.brakeForce * 9 : 0;

    // Nitro pushes the chassis directly as well as through the drivetrain:
    // extra engine torque alone just spins the tyres once they are at the
    // friction limit, which is most of the time on dirt.
    if (input.boost && input.throttle > 0.05) {
      _force.copy(_fwd).multiplyScalar(s.mass * 7.5 * dt);
      this.body.applyImpulse(_force, true);
    }

    // --- Weight transfer (tutorial: Wf/Wr with acceleration a) --------------
    const W = s.mass * GRAVITY;
    const L = s.wheel.base;
    const h = this.cgHeight;
    const shiftFront = Math.max(0, (0.5 * W - (h / L) * s.mass * this._aLong) / 2);
    const shiftRear = Math.max(0, (0.5 * W + (h / L) * s.mass * this._aLong) / 2);

    // Pass 1: which wheels are down. A ray that is only as long as the ride
    // height misses on any slope once the body pitches, which dropped corners
    // and let the chassis sink into the terrain.
    this.wheelContact = 0;
    this._ensureRay();
    const rayLen = (s.wheel.rest + 0.34 + s.wheel.radius) * 1.5;
    for (let i = 0; i < 4; i++) {
      const c = this.connections[i];
      _hub.set(c.x, c.y, c.z).applyQuaternion(_q).add(_v.set(t.x, t.y, t.z));
      const hit = this._castRay(_hub, _down, rayLen);
      this.contact[i] = hit !== null;
      if (hit) this.wheelContact++;
    }
    // A wheel hanging in a dip cannot carry its corner, so the others take it.
    const loadShare = this.wheelContact ? Math.min(4 / this.wheelContact, 1.6) : 0;

    for (let i = 0; i < 4; i++) {
      const c = this.connections[i];
      const R = s.wheel.radius;
      const rest = s.wheel.rest;
      const maxTravel = 0.34;

      _hub.set(c.x, c.y, c.z).applyQuaternion(_q).add(_v.set(t.x, t.y, t.z));
      const hit = this._castRay(_hub, _down, rayLen);
      const isContact = hit !== null;
      this._normals[i] = isContact ? hit.normal : null;

      let load = 0;
      if (isContact) {
        _point.copy(_hub).addScaledVector(_down, hit.toi);
        const n = hit.normal;

        // Height regulation: a spring around the rest length, damped by the
        // contact patch's velocity along the ground normal.
        const len = hit.toi - R;
        const rx0 = _point.x - t.x;
        const ry0 = _point.y - t.y;
        const rz0 = _point.z - t.z;
        const vn = linvel.x * n.x + linvel.y * n.y + linvel.z * n.z
          + (angvel.y * rz0 - angvel.z * ry0) * n.x
          + (angvel.z * rx0 - angvel.x * rz0) * n.y
          + (angvel.x * ry0 - angvel.y * rx0) * n.z;
        const spring = this.springK * (rest - len) - this.springC * vn;
        load = (c.front ? shiftFront : shiftRear) * loadShare + spring;
        load = clamp(load, 0, this.maxLoad);
        this.suspLen[i] = clamp(len, 0, rest + maxTravel);

        // Support force along the terrain normal at the contact patch.
        _force.set(n.x, n.y, n.z).multiplyScalar(load * dt);
        this.body.applyImpulseAtPoint(_force, _point, true);

        // --- Tyre frame ----------------------------------------------------
        const steer = c.front ? this.steerAngle : 0;
        _axis.set(0, 1, 0);
        _wheelFwd.copy(_fwd).applyAxisAngle(_axis, steer);
        _wheelRight.copy(_right).applyAxisAngle(_axis, steer);

        // Contact patch velocity from the rigid body.
        const rx = _point.x - t.x;
        const ry = _point.y - t.y;
        const rz = _point.z - t.z;
        _vel.set(
          linvel.x + (angvel.y * rz - angvel.z * ry),
          linvel.y + (angvel.z * rx - angvel.x * rz),
          linvel.z + (angvel.x * ry - angvel.y * rx),
        );

        const vLong = _vel.dot(_wheelFwd);
        const vLat = _vel.dot(_wheelRight);

        // Slip angle: wheel heading versus direction of travel.
        const slipAngle = Math.atan2(vLat, Math.max(Math.abs(vLong), 1.5));
        this.wheelSlipAngle[i] = slipAngle;

        const surface = this.world.surfaceAt(_point.x, _point.z);
        if (i === 0) this.surface = surface;
        const mu = s.grip * 1.05 * (SURFACE_GRIP[surface] || 1);
        // The handbrake only takes a little lateral grip on top of what the
        // locked wheels already lose through the friction ellipse; the old
        // 0.45 multiplier double-counted it and span the truck on the spot.
        const lateralScale = input.handbrake && i > 1 ? 0.78 : 1;
        const denom = Math.max(Math.abs(vLong), 2.4);
        const maxF = mu * load;
        const peak = this._tyrePeak;

        // Longitudinal slip is *commanded* from the force the drivetrain wants,
        // not integrated from torque. The tyre's torque gradient is orders of
        // magnitude stiffer than a frame, so integrating it only oscillates;
        // commanding slip still puts the force through the slip-ratio curve, so
        // the grip limit and wheelspin past the peak behave as described.
        const brakeT = input.handbrake
          ? (c.front ? 0 : s.brakeForce * 9)
          : brakeTorque;
        const wantF = this.driveTorquePerWheel / R;
        let slipCmd = 0;
        if (maxF > 1) {
          if (brakeT > 0) {
            const n = clamp(brakeT / R / maxF + Math.abs(wantF) / maxF, 0, 1.15);
            slipCmd = -Math.sign(vLong || 1) * n * peak.slip;
          } else {
            const n = Math.abs(wantF) / maxF;
            slipCmd = n <= peak.value
              ? Math.sign(wantF) * this._slipForForce(n)
              : Math.sign(wantF) * (peak.slip + (n - peak.value) * 0.5);
          }
        }
        this.wheelSlip[i] = slipCmd;

        let fx = tyreForce(slipCmd, d.tyre.B, d.tyre.C, d.tyre.E) * maxF;
        // Cornering force only exists while the tyre rolls: at walking pace a
        // sideways drift must not eat the whole friction budget, or the truck
        // cannot pull away from rest. Lateral grip also sits a little below
        // longitudinal, as real tyres corner worse than they brake.
        const rollFactor = clamp(Math.abs(vLong) / 2.5, 0, 1);
        let fy = -tyreForce(slipAngle, d.tyre.latB, d.tyre.latC, d.tyre.latE)
          * maxF * lateralScale * rollFactor * 0.88;

        // Friction ellipse: both forces share one grip budget.
        const mag = Math.hypot(fx, fy);
        const scale = mag > maxF && mag > 1e-6 ? maxF / mag : 1;
        fx *= scale;
        fy *= scale;

        _force.copy(_wheelFwd).multiplyScalar(fx * dt)
          .addScaledVector(_wheelRight, fy * dt);
        this.body.applyImpulseAtPoint(_force, _point, true);

        // Wheel speed follows the commanded slip, so wheelspin, lock-up and the
        // handbrake are all visible on the rims.
        const omegaTarget = (vLong + slipCmd * denom) / R;
        this.wheelOmega[i] += (omegaTarget - this.wheelOmega[i]) * Math.min(1, dt * 20);
        this.wheelOmega[i] = clamp(this.wheelOmega[i], -170, 170);
      } else {
        this.wheelSlip[i] = 0;
        this.wheelSlipAngle[i] = 0;
        // In the air the wheel just spins up on throttle and keeps its inertia.
        const omega = this.wheelOmega[i] + ((this.driveTorquePerWheel || 0) / this.wheelInertia) * dt;
        this.wheelOmega[i] = clamp(omega, -170, 170);
      }

      this.wheelLoad[i] = load;
      if (!isContact) this.suspLen[i] = rest + 0.12;
    }

    // --- Drag and rolling resistance on the whole car -----------------------
    _vel.set(linvel.x, 0, linvel.z);
    const vmag = _vel.length();
    if (vmag > 0.05) {
      const resist = this.Cdrag * (1 + this.damage * 0.5) * vmag * vmag + this.Crr * vmag;
      _force.copy(_vel).multiplyScalar((-resist / vmag) * dt);
      this.body.applyImpulse(_force, true);
    }

    // Roll and pitch stiffness. Corner loads here are algebraic, so unlike a
    // sprung chassis nothing resists the body rolling; this stands in for the
    // springs and anti-roll bars, so a fast corner slides instead of tipping.
    if (this.wheelContact >= 2) {
      let nx = 0, ny = 0, nz = 0, n = 0;
      for (let i = 0; i < 4; i++) {
        const hn = this._normals[i];
        if (!hn) continue;
        nx += hn.x; ny += hn.y; nz += hn.z;
        n++;
      }
      if (n > 0) {
        const len = Math.hypot(nx, ny, nz) || 1;
        _up.set(0, 1, 0).applyQuaternion(q);
        const groundUp = _dir.set(nx / len, ny / len, nz / len);
        // Rotation that would stand the body up onto the ground normal.
        const axis = new THREE.Vector3().crossVectors(_up, groundUp);
        const sinLean = clamp(axis.length(), -1, 1);
        const lean = Math.asin(sinLean);
        if (lean > 0.001) axis.normalize().multiplyScalar(lean);
        else axis.set(0, 0, 0);

        // Damp the component of spin that is tipping the truck.
        const w = this.body.angvel();
        const along = w.x * groundUp.x + w.y * groundUp.y + w.z * groundUp.z;
        const kRoll = s.mass * 42;
        const cDamp = s.mass * 5.5;
        axis.multiplyScalar(kRoll);
        axis.x -= (w.x - groundUp.x * along) * cDamp;
        axis.y -= (w.y - groundUp.y * along) * cDamp;
        axis.z -= (w.z - groundUp.z * along) * cDamp;
        this.body.applyTorqueImpulse({ x: axis.x * dt, y: axis.y * dt, z: axis.z * dt }, true);
      }
    }

    // Keep the truck from spinning wildly after big hits.
    const ang = this.body.angvel();
    const maxYaw = 4.5;
    const maxPitchRoll = 6;
    if (Math.abs(ang.y) > maxYaw || Math.abs(ang.x) > maxPitchRoll || Math.abs(ang.z) > maxPitchRoll) {
      this.body.setAngvel({
        x: clamp(ang.x, -maxPitchRoll, maxPitchRoll),
        y: clamp(ang.y, -maxYaw, maxYaw),
        z: clamp(ang.z, -maxPitchRoll, maxPitchRoll),
      }, true);
    }

    // Yaw damping. Once the rear axle lets go, nothing in the tyre model slows
    // the rotation, so a handbrake pull used to spin the truck past recovery in
    // one hit. Real cars scrub that off through the rear contact patches; this
    // ramps in past 0.6 rad/s so ordinary cornering is untouched.
    if (this.wheelContact >= 3 && Math.abs(ang.y) > 0.6) {
      const excess = Math.min(2, Math.abs(ang.y) - 0.6);
      const damp = s.mass * (0.35 + 1.1 * excess) * excess * dt;
      this.body.applyTorqueImpulse({ x: 0, y: -Math.sign(ang.y) * damp, z: 0 }, true);
    }

    if (this.upDot < 0.25) this.rolloverTime += dt;
    else this.rolloverTime = 0;

    const brakeOn = this.braking || input.handbrake || (input.throttle < -0.05 && speed > 0.5);
    this.spec.lights.brake.forEach((m) => {
      m.material.emissiveIntensity = brakeOn ? 2.4 : 0.3;
    });

    // The velocity the tyres left the truck with. postStep() compares it with
    // what the solver returns, so contact forces show up as a crash.
    const pv = this.body.linvel();
    this._preVel.x = pv.x;
    this._preVel.y = pv.y;
    this._preVel.z = pv.z;
  }

  /**
   * Collision response, called straight after physics.step(). The tyres can only
   * change the chassis velocity by a fraction of a m/s per step, so anything
   * bigger came from the solver pushing back against terrain, rock or tree.
   * Returns null, or { severity, dv, speed, damage, wrecked, point, normal }.
   */
  postStep() {
    this._crashCooldown = Math.max(0, this._crashCooldown - 1 / 60);
    const v = this.body.linvel();
    const dvx = v.x - this._preVel.x;
    const dvy = v.y - this._preVel.y;
    const dvz = v.z - this._preVel.z;
    const dv = Math.hypot(dvx, dvy, dvz);
    if (dv < 2.4 || this._crashCooldown > 0) return null;

    const travelling = Math.hypot(this._preVel.x, this._preVel.z);
    const severity = clamp((dv - 2.4) / 13, 0, 1);
    this._crashCooldown = 0.4;
    this.crashCount++;

    // The contact is on the side the truck was travelling towards; the normal
    // points from whatever it hit back into the truck, so panels dent inward.
    const t = this.body.translation();
    const q = this.body.rotation();
    const reach = this.specData.body.l / 2 - 0.1;
    const hs = travelling || 1;
    const normal = { x: -dvx / dv, y: -dvy / dv, z: -dvz / dv };
    const point = {
      x: t.x + (this._preVel.x / hs) * reach,
      y: t.y - 0.05,
      z: t.z + (this._preVel.z / hs) * reach,
    };

    this.damage = clamp(this.damage + severity * 0.5, 0, 1);
    if (severity > 0.1) {
      // Dents are placed in the chassis frame, not world space: the visual model
      // follows the physics a frame behind, so a world point would land on the
      // wrong panel (or miss the truck entirely) at speed.
      _q.set(q.x, q.y, q.z, q.w).invert();
      _dir.set(normal.x, normal.y, normal.z).applyQuaternion(_q);
      _vel.set(this._preVel.x / hs, 0, this._preVel.z / hs).applyQuaternion(_q);
      this.model.dent?.(
        { x: _vel.x * reach, y: -0.05, z: _vel.z * reach },
        { x: _dir.x, y: _dir.y, z: _dir.z },
        severity,
      );
    }
    if (this.damage >= 0.999 && !this.wrecked) this.wrecked = true;

    return { severity, dv, speed: travelling * 3.6, damage: this.damage, wrecked: this.wrecked, point, normal };
  }

  _ensureRay() {
    if (!this._ray && this.RAPIER && this.RAPIER.Ray) {
      this._ray = new this.RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
    }
  }

  /**
   * Suspension raycast. Prefers castRayAndGetNormal because the terrain normal
   * is what keeps the truck planted on slopes; falls back to castRay.
   */
  _castRay(origin, dir, maxToi) {
    const physics = this.physics;
    this._ensureRay();
    if (!this._ray) return null;
    const o = this._ray.origin;
    const dd = this._ray.dir;
    o.x = origin.x; o.y = origin.y; o.z = origin.z;
    dd.x = dir.x; dd.y = dir.y; dd.z = dir.z;

    const args = [this._ray, maxToi, true, undefined, undefined, this.collider, this.body];
    let hit = null;
    try {
      hit = typeof physics.castRayAndGetNormal === 'function'
        ? physics.castRayAndGetNormal(...args)
        : physics.castRay(...args);
    } catch (err) {
      return null;
    }
    if (!hit) return null;

    const toi = hit.timeOfImpact !== undefined ? hit.timeOfImpact : hit.toi;
    if (toi === undefined || toi === null) return null;
    const n = hit.normal || { x: 0, y: 1, z: 0 };
    return { toi, normal: { x: n.x, y: n.y, z: n.z } };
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

    // Bent chassis: the body sags on its mounts and leans as the damage adds up.
    if (this.model.body) {
      const bent = Math.min(1, this.damage);
      this.model.body.position.y = -bent * 0.07;
      this.model.body.rotation.z = bent * 0.055;
    }

    for (let i = 0; i < 4; i++) {
      const c = this.connections[i];
      const wheel = this.model.wheels[i];
      const len = this.suspLen[i] || s.wheel.rest;

      wheel.group.position.set(c.x, c.y - len, c.z);

      // Spin from the simulated wheel, so wheelspin and lockup are visible.
      this.wheelSpin[i] -= this.wheelOmega[i] * dt;
      const steer = c.front ? this.steerAngle : 0;
      wheel.group.rotation.set(this.wheelSpin[i], steer, 0, 'YXZ');
    }

    void speed;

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
    this.gearIndex = 1;
    this.gearLabel = 'N';
    this._shiftTimer = 0;
    this._shiftLock = 0;
    this._aLong = 0;
    this._prevFwd = 0;
    this.rpm = this.drivetrain ? this.drivetrain.idle : 900;
    this.damage = 0;
    this.wrecked = false;
    this._crashCooldown = 0;
    this._preVel.x = 0; this._preVel.y = 0; this._preVel.z = 0;
    this.model.repair?.();
    this.wheelOmega.fill(0);
    this.wheelLoad.fill(0);
    this._lastPosition.set(x, y, z);
    this._syncVisuals(0);
  }

  /** Place the truck at the nearest checkpoint (used by R after the first gate). */
  respawnAtCheckpoint(cp) {
    this.respawn(cp.x, cp.y + this.rideHeight + 0.2, cp.z, cp.yaw);
  }

  get rideHeight() {
    const w = this.specData.wheel;
    return w.rest + w.hubY + w.radius;
  }

  dispose() {
    this.scene.remove(this.model.root);
    this.headlights.forEach((l) => this.scene.remove(l));
    this.spotTargets.forEach((t) => this.scene.remove(t));
    this.physics.removeRigidBody(this.body);
  }
}
