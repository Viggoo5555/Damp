import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/BufferGeometryUtils.js';
import { GLTFLoader } from 'three/addons/GLTFLoader.js';

/**
 * Vehicle catalogue and procedural low-poly models.
 * Everything is built from primitives so the whole game stays self-contained.
 */

const MAT = {
  tire: new THREE.MeshStandardMaterial({ color: 0x14161a, roughness: 0.92, metalness: 0.05 }),
  tread: new THREE.MeshStandardMaterial({ color: 0x1b1e22, roughness: 0.95 }),
  rim: new THREE.MeshStandardMaterial({ color: 0x9a9d9f, roughness: 0.38, metalness: 0.75 }),
  dark: new THREE.MeshStandardMaterial({ color: 0x22262a, roughness: 0.7, metalness: 0.25 }),
  black: new THREE.MeshStandardMaterial({ color: 0x121416, roughness: 0.6, metalness: 0.3 }),
  glass: new THREE.MeshPhysicalMaterial({
    color: 0x1b3033, roughness: 0.12, metalness: 0.2, transmission: 0.15, transparent: true, opacity: 0.82,
  }),
  chrome: new THREE.MeshStandardMaterial({ color: 0xc9ced1, roughness: 0.24, metalness: 0.9 }),
  headlight: new THREE.MeshStandardMaterial({ color: 0xfff6da, emissive: 0xffe9b0, emissiveIntensity: 1.4, roughness: 0.3 }),
  taillight: new THREE.MeshStandardMaterial({ color: 0x7a1512, emissive: 0xff2a17, emissiveIntensity: 0.35, roughness: 0.4 }),
  amberLamp: new THREE.MeshStandardMaterial({ color: 0xffb64a, emissive: 0xff9a1f, emissiveIntensity: 0.9 }),
  seat: new THREE.MeshStandardMaterial({ color: 0x2c2a26, roughness: 0.9 }),
  wood: new THREE.MeshStandardMaterial({ color: 0x6e5236, roughness: 0.9 }),
};

const paint = (color) => new THREE.MeshStandardMaterial({
  color, roughness: 0.46, metalness: 0.36,
});

function rb(w, h, d, material, radius = 0.07) {
  const geo = new RoundedBoxGeometry(w, h, d, 2, Math.min(radius, Math.min(w, h, d) / 2.08));
  const mesh = new THREE.Mesh(geo, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function box(w, h, d, material) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function cyl(rTop, rBottom, h, material, seg = 12) {
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBottom, h, seg), material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

const _up = new THREE.Vector3(0, 1, 0);
function bar(a, b, r, material, seg = 7) {
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, seg), material);
  mesh.position.copy(a).addScaledVector(dir, 0.5);
  mesh.quaternion.setFromUnitVectors(_up, dir.normalize());
  mesh.castShadow = true;
  return mesh;
}

/** Build a chunky offroad wheel: tyre + rim + tread blocks, merged where possible. */
function createWheel(radius, width) {
  const group = new THREE.Group();
  const spin = new THREE.Group();
  group.add(spin);

  const tire = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, width, 18), MAT.tire);
  tire.rotation.z = Math.PI / 2;
  tire.castShadow = true;
  spin.add(tire);

  const shoulder = new THREE.Mesh(new THREE.TorusGeometry(radius * 0.94, width * 0.22, 5, 18), MAT.tire);
  shoulder.rotation.y = Math.PI / 2;
  spin.add(shoulder);

  const rim = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.55, radius * 0.55, width + 0.02, 12), MAT.rim);
  rim.rotation.z = Math.PI / 2;
  spin.add(rim);

  const hub = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.2, radius * 0.2, width + 0.08, 8), MAT.dark);
  hub.rotation.z = Math.PI / 2;
  spin.add(hub);

  const treads = [];
  const count = 14;
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2;
    const t = new THREE.BoxGeometry(width * 0.92, radius * 0.19, radius * 0.2);
    t.translate(0, 0, 0);
    const m = new THREE.Matrix4()
      .makeRotationX(a)
      .setPosition(0, Math.cos(a) * radius * 0.98, Math.sin(a) * radius * 0.98);
    t.applyMatrix4(m);
    treads.push(t);
  }
  const treadMesh = new THREE.Mesh(mergeGeometries(treads), MAT.tread);
  treadMesh.castShadow = true;
  spin.add(treadMesh);

  group.traverse((o) => { if (o.isMesh) o.castShadow = true; });
  return { group, spin };
}

function addWheels(model, spec, tireScale = 1) {
  const wheels = [];
  const { radius, width, base, track } = spec.wheel;
  // Physics convention: +Z is forward, so the front axle sits at +base/2.
  const positions = [
    [-track / 2, -(spec.wheel.hubY + spec.wheel.rest), base / 2],
    [track / 2, -(spec.wheel.hubY + spec.wheel.rest), base / 2],
    [-track / 2, -(spec.wheel.hubY + spec.wheel.rest), -base / 2],
    [track / 2, -(spec.wheel.hubY + spec.wheel.rest), -base / 2],
  ];
  for (const p of positions) {
    const w = createWheel(radius * tireScale, width * tireScale);
    w.group.position.set(p[0], p[1], p[2]);
    model.add(w.group);
    wheels.push(w);
  }
  return wheels;
}

/* ------------------------------------------------------------------ */
/*  Dingo 4x4 — short, light, open-top trail jeep                     */
/* ------------------------------------------------------------------ */
function buildDingo(spec) {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const paintMat = paint(spec.color);
  const accent = paint(0x8d3c16);
  const trim = new THREE.MeshStandardMaterial({ color: 0x2b2d2c, roughness: 0.72, metalness: 0.22 });

  // Chassis rails
  for (const sx of [-0.56, 0.56]) {
    const rail = box(0.14, 0.14, 3.36, trim);
    rail.position.set(sx, -0.3, 0.02);
    body.add(rail);
  }

  // Tub, rocker and doors
  const tub = rb(1.74, 0.5, 2.74, paintMat, 0.09);
  tub.position.set(0, 0.12, 0.06);
  body.add(tub);
  const rocker = box(1.78, 0.12, 2.5, trim);
  rocker.position.set(0, -0.14, 0.06);
  body.add(rocker);
  for (const sx of [-1, 1]) {
    const door = rb(0.07, 0.36, 1.42, accent, 0.03);
    door.position.set(sx * 0.875, 0.1, -0.02);
    body.add(door);
    const inset = box(0.03, 0.2, 1.18, trim);
    inset.position.set(sx * 0.913, 0.14, -0.02);
    body.add(inset);
    const handle = box(0.05, 0.05, 0.18, MAT.chrome);
    handle.position.set(sx * 0.92, 0.26, -0.42);
    body.add(handle);
    const step = box(0.24, 0.08, 1.6, trim);
    step.position.set(sx * 0.92, -0.32, 0.05);
    body.add(step);
  }

  // Bonnet
  const hood = rb(1.62, 0.34, 1.18, paintMat, 0.08);
  hood.position.set(0, 0.4, -1.16);
  body.add(hood);
  const ridge = rb(0.94, 0.12, 1.02, paintMat, 0.05);
  ridge.position.set(0, 0.55, -1.16);
  body.add(ridge);
  const vent = box(0.66, 0.04, 0.44, trim);
  vent.position.set(0, 0.62, -1.28);
  body.add(vent);
  const cowl = box(1.66, 0.12, 0.22, trim);
  cowl.position.set(0, 0.55, -0.55);
  body.add(cowl);

  // Grille and face
  const grille = box(1.5, 0.42, 0.12, trim);
  grille.position.set(0, 0.26, -1.77);
  body.add(grille);
  for (let i = -3; i <= 3; i++) {
    const slat = box(0.045, 0.32, 0.04, MAT.chrome);
    slat.position.set(i * 0.19, 0.26, -1.84);
    body.add(slat);
  }
  const lights = { head: [], brake: [] };
  for (const sx of [-0.53, 0.53]) {
    const bezel = cyl(0.17, 0.17, 0.07, MAT.chrome, 14);
    bezel.rotation.x = Math.PI / 2;
    bezel.position.set(sx, 0.36, -1.83);
    body.add(bezel);
    const hl = cyl(0.135, 0.135, 0.1, MAT.headlight, 14);
    hl.rotation.x = Math.PI / 2;
    hl.position.set(sx, 0.36, -1.86);
    body.add(hl);
    lights.head.push(hl);
    const ind = box(0.12, 0.08, 0.05, MAT.amberLamp);
    ind.position.set(sx * 1.2, 0.2, -1.85);
    body.add(ind);
    const tl = box(0.2, 0.16, 0.07, MAT.taillight.clone());
    tl.position.set(sx * 1.26, 0.26, 1.49);
    body.add(tl);
    lights.brake.push(tl);
  }
  const bumperF = box(1.82, 0.2, 0.24, trim);
  bumperF.position.set(0, -0.06, -1.86);
  body.add(bumperF);
  const skid = box(1.2, 0.09, 0.6, MAT.chrome);
  skid.position.set(0, -0.28, -1.62);
  body.add(skid);
  const bumperR = box(1.82, 0.2, 0.24, trim);
  bumperR.position.set(0, -0.06, 1.62);
  body.add(bumperR);
  for (const sx of [-0.55, 0.55]) {
    const hook = cyl(0.06, 0.06, 0.18, MAT.chrome, 8);
    hook.rotation.z = Math.PI / 2;
    hook.position.set(sx, -0.1, -1.92);
    body.add(hook);
  }

  // Fenders
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const fender = rb(0.36, 0.2, 1.24, paintMat, 0.07);
      fender.position.set(sx * 0.93, 0.0, sz * 1.06);
      body.add(fender);
      const well = box(0.9, 0.08, 0.98, trim);
      well.position.set(sx * 0.92, -0.1, sz * 1.06);
      body.add(well);
      const flap = box(0.42, 0.26, 0.04, trim);
      flap.position.set(sx * 0.92, -0.32, sz * 0.4);
      body.add(flap);
    }
  }

  // Cabin: floor, dash, seats, wheel
  const floor = box(1.46, 0.07, 1.62, trim);
  floor.position.set(0, 0.3, 0.15);
  body.add(floor);
  const dash = rb(1.5, 0.24, 0.3, trim, 0.04);
  dash.position.set(0, 0.46, -0.45);
  body.add(dash);
  for (let i = 0; i < 3; i++) {
    const gauge = cyl(0.065, 0.065, 0.03, MAT.headlight, 10);
    gauge.rotation.x = Math.PI / 2;
    gauge.position.set(-0.42 + i * 0.2, 0.52, -0.31);
    body.add(gauge);
  }
  for (const sx of [-0.4, 0.4]) {
    const seat = rb(0.56, 0.18, 0.62, MAT.seat, 0.06);
    seat.position.set(sx, 0.42, 0.06);
    body.add(seat);
    const back = rb(0.54, 0.56, 0.16, MAT.seat, 0.06);
    back.position.set(sx, 0.67, 0.34);
    back.rotation.x = -0.18;
    body.add(back);
    const head = rb(0.26, 0.18, 0.13, MAT.seat, 0.04);
    head.position.set(sx, 0.99, 0.4);
    body.add(head);
  }
  const wheelMesh = new THREE.Mesh(new THREE.TorusGeometry(0.155, 0.03, 6, 16), MAT.black);
  wheelMesh.position.set(-0.4, 0.62, -0.24);
  wheelMesh.rotation.x = -1.15;
  body.add(wheelMesh);
  const gearStick = cyl(0.025, 0.025, 0.2, MAT.chrome, 6);
  gearStick.position.set(0, 0.55, -0.1);
  gearStick.rotation.x = 0.3;
  body.add(gearStick);

  // Roll cage
  const cageMat = new THREE.MeshStandardMaterial({ color: 0x1f2224, roughness: 0.55, metalness: 0.35 });
  const c = 0.79;
  const cage = [
    [new THREE.Vector3(-c, 0.3, -0.56), new THREE.Vector3(-c * 0.92, 1.24, -0.44)],
    [new THREE.Vector3(c, 0.3, -0.56), new THREE.Vector3(c * 0.92, 1.24, -0.44)],
    [new THREE.Vector3(-c, 0.3, 0.78), new THREE.Vector3(-c * 0.92, 1.26, 0.72)],
    [new THREE.Vector3(c, 0.3, 0.78), new THREE.Vector3(c * 0.92, 1.26, 0.72)],
    [new THREE.Vector3(-c * 0.92, 1.24, -0.44), new THREE.Vector3(-c * 0.92, 1.26, 0.72)],
    [new THREE.Vector3(c * 0.92, 1.24, -0.44), new THREE.Vector3(c * 0.92, 1.26, 0.72)],
    [new THREE.Vector3(-c * 0.92, 1.25, -0.44), new THREE.Vector3(c * 0.92, 1.25, -0.44)],
    [new THREE.Vector3(-c * 0.92, 1.26, 0.72), new THREE.Vector3(c * 0.92, 1.26, 0.72)],
    [new THREE.Vector3(-c, 0.3, 0.78), new THREE.Vector3(c, 0.3, 0.78)],
    [new THREE.Vector3(-c * 0.92, 1.26, 0.72), new THREE.Vector3(c * 0.92, 1.24, -0.44)],
  ];
  for (const [a, b] of cage) body.add(bar(a, b, 0.042, cageMat));

  // Windscreen
  body.add(bar(new THREE.Vector3(-0.79, 0.4, -0.62), new THREE.Vector3(-0.73, 1.24, -0.44), 0.036, cageMat));
  body.add(bar(new THREE.Vector3(0.79, 0.4, -0.62), new THREE.Vector3(0.73, 1.24, -0.44), 0.036, cageMat));
  body.add(bar(new THREE.Vector3(-0.73, 1.24, -0.44), new THREE.Vector3(0.73, 1.24, -0.44), 0.036, cageMat));
  const glass = new THREE.Mesh(new THREE.PlaneGeometry(1.42, 0.68), MAT.glass);
  glass.position.set(0, 0.83, -0.53);
  glass.rotation.x = -0.2;
  body.add(glass);

  // Rear bed and cargo
  const bedFloor = box(1.46, 0.07, 1.0, trim);
  bedFloor.position.set(0, 0.36, 1.02);
  body.add(bedFloor);
  const tailgate = rb(1.6, 0.36, 0.1, paintMat, 0.04);
  tailgate.position.set(0, 0.25, 1.47);
  body.add(tailgate);
  const handle = box(0.3, 0.045, 0.05, MAT.chrome);
  handle.position.set(0, 0.34, 1.54);
  body.add(handle);
  const toolbox = rb(0.58, 0.24, 0.4, trim, 0.03);
  toolbox.position.set(0.38, 0.5, 1.0);
  body.add(toolbox);
  const jerry = rb(0.24, 0.42, 0.3, paint(0xb8422f), 0.03);
  jerry.position.set(-0.44, 0.57, 1.06);
  body.add(jerry);
  const tarp = rb(0.5, 0.2, 0.38, MAT.wood, 0.05);
  tarp.position.set(-0.34, 0.48, 0.66);
  body.add(tarp);

  // Snorkel
  body.add(bar(new THREE.Vector3(0.88, 0.18, -1.05), new THREE.Vector3(0.92, 1.18, -0.5), 0.05, trim));
  const sHead = box(0.16, 0.13, 0.28, trim);
  sHead.position.set(0.92, 1.22, -0.44);
  body.add(sHead);

  return { root, body, lights };
}

/* ------------------------------------------------------------------ */
/*  Ranger — closed expedition SUV                                    */
/* ------------------------------------------------------------------ */
function buildRanger(spec) {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const paintMat = paint(spec.color);
  const accent = paint(spec.accent);

  // Lower body
  const lower = rb(1.86, 0.6, 3.9, paintMat, 0.1);
  lower.position.set(0, 0, 0);
  body.add(lower);
  const sill = box(1.82, 0.16, 3.4, MAT.dark);
  sill.position.set(0, -0.3, 0);
  body.add(sill);

  // Bonnet
  const bonnet = rb(1.78, 0.26, 1.18, paintMat, 0.08);
  bonnet.position.set(0, 0.4, -1.4);
  body.add(bonnet);
  const scoop = box(0.7, 0.06, 0.4, MAT.dark);
  scoop.position.set(0, 0.53, -1.35);
  body.add(scoop);

  // Greenhouse
  const cabin = rb(1.7, 0.66, 2.34, paintMat, 0.09);
  cabin.position.set(0, 0.72, 0.34);
  body.add(cabin);
  const roof = rb(1.62, 0.1, 2.2, paintMat, 0.05);
  roof.position.set(0, 1.06, 0.34);
  body.add(roof);

  // Glass: windscreen, sides, rear
  const ws = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 0.56), MAT.glass);
  ws.position.set(0, 0.76, -0.85);
  ws.rotation.x = -0.42;
  body.add(ws);
  for (const sx of [-1, 1]) {
    const side = new THREE.Mesh(new THREE.PlaneGeometry(1.96, 0.46), MAT.glass);
    side.position.set(sx * 0.851, 0.74, 0.36);
    side.rotation.y = Math.PI / 2;
    body.add(side);
    const pillar = box(0.06, 0.6, 0.1, MAT.dark);
    pillar.position.set(sx * 0.86, 0.72, 0.34);
    body.add(pillar);
  }
  const rear = new THREE.Mesh(new THREE.PlaneGeometry(1.48, 0.46), MAT.dark);
  rear.position.set(0, 0.76, 1.515);
  body.add(rear);

  // Orange side stripe like the reference SUV
  for (const sx of [-1, 1]) {
    const stripe = box(0.02, 0.16, 3.1, accent);
    stripe.position.set(sx * 0.937, 0.12, 0.05);
    body.add(stripe);
    const step = box(0.28, 0.08, 1.7, MAT.dark);
    step.position.set(sx * 0.92, -0.34, 0.1);
    body.add(step);
  }

  // Bull bar + lights
  const bull = new THREE.Group();
  bull.add(bar(new THREE.Vector3(-0.8, -0.16, -1.98), new THREE.Vector3(-0.8, 0.34, -1.98), 0.05, MAT.dark));
  bull.add(bar(new THREE.Vector3(0.8, -0.16, -1.98), new THREE.Vector3(0.8, 0.34, -1.98), 0.05, MAT.dark));
  bull.add(bar(new THREE.Vector3(-0.8, 0.3, -1.98), new THREE.Vector3(0.8, 0.3, -1.98), 0.05, MAT.dark));
  bull.add(bar(new THREE.Vector3(0, -0.14, -1.98), new THREE.Vector3(0, 0.5, -1.98), 0.055, MAT.dark));
  body.add(bull);

  const lights = { head: [], brake: [] };
  for (const sx of [-0.62, 0.62]) {
    const hl = box(0.4, 0.18, 0.06, MAT.headlight);
    hl.position.set(sx, 0.3, -1.98);
    body.add(hl);
    lights.head.push(hl);
    const tl = box(0.16, 0.38, 0.06, MAT.taillight.clone());
    tl.position.set(sx * 1.28, 0.28, 1.96);
    body.add(tl);
    lights.brake.push(tl);
  }

  // Roof rack + cargo
  const rackY = 1.18;
  for (const sz of [-0.9, 1.15]) {
    body.add(bar(new THREE.Vector3(-0.74, rackY, sz), new THREE.Vector3(0.74, rackY, sz), 0.035, MAT.dark));
  }
  for (const sx of [-0.74, 0.74]) {
    body.add(bar(new THREE.Vector3(sx, rackY, -0.9), new THREE.Vector3(sx, rackY, 1.15), 0.035, MAT.dark));
  }
  const box1 = rb(0.8, 0.26, 0.56, MAT.dark, 0.04);
  box1.position.set(-0.22, rackY + 0.16, 0.5);
  body.add(box1);
  const can = cyl(0.13, 0.13, 0.5, MAT.wood, 10);
  can.rotation.z = Math.PI / 2;
  can.position.set(0.34, rackY + 0.18, -0.2);
  body.add(can);

  // Spare on the back
  const spare = createWheel(spec.wheel.radius * 0.92, spec.wheel.width * 0.8);
  spare.group.position.set(0, 0.38, 2.06);
  spare.group.rotation.y = Math.PI / 2;
  body.add(spare.group);

  // Flares
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const flare = rb(0.22, 0.12, 1.2, MAT.dark, 0.05);
      flare.position.set(sx * 0.94, 0.06, sz * 1.28);
      body.add(flare);
    }
  }

  return { root, body, lights };
}

/* ------------------------------------------------------------------ */
/*  Bison — large crew-cab pickup                                     */
/* ------------------------------------------------------------------ */
function buildBison(spec) {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const paintMat = paint(spec.color);
  const accent = paint(spec.accent);

  // Long chassis
  const lower = rb(2.02, 0.62, 4.7, paintMat, 0.1);
  lower.position.set(0, 0.02, 0.1);
  body.add(lower);
  const rocker = box(1.98, 0.16, 4.2, MAT.dark);
  rocker.position.set(0, -0.28, 0.1);
  body.add(rocker);

  // Bonnet, grille, bumper
  const bonnet = rb(1.94, 0.3, 1.3, paintMat, 0.08);
  bonnet.position.set(0, 0.46, -1.72);
  body.add(bonnet);
  const grille = box(1.5, 0.36, 0.1, MAT.black);
  grille.position.set(0, 0.28, -2.36);
  body.add(grille);
  for (let i = -2; i <= 2; i++) {
    body.add((() => {
      const b = box(0.07, 0.28, 0.06, MAT.chrome);
      b.position.set(i * 0.26, 0.28, -2.41);
      return b;
    })());
  }
  const bumper = rb(2.08, 0.26, 0.3, MAT.dark, 0.06);
  bumper.position.set(0, -0.08, -2.4);
  body.add(bumper);
  const winch = cyl(0.13, 0.13, 0.5, MAT.chrome, 10);
  winch.rotation.z = Math.PI / 2;
  winch.position.set(0, 0.12, -2.42);
  body.add(winch);

  // Crew cab
  const cab = rb(1.86, 0.74, 2.0, paintMat, 0.09);
  cab.position.set(0, 0.78, -0.35);
  body.add(cab);
  const roof = rb(1.78, 0.1, 1.9, paintMat, 0.04);
  roof.position.set(0, 1.16, -0.35);
  body.add(roof);

  const ws = new THREE.Mesh(new THREE.PlaneGeometry(1.62, 0.6), MAT.glass);
  ws.position.set(0, 0.84, -1.3);
  ws.rotation.x = -0.36;
  body.add(ws);
  for (const sx of [-1, 1]) {
    for (let i = 0; i < 2; i++) {
      const side = new THREE.Mesh(new THREE.PlaneGeometry(0.78, 0.5), MAT.glass);
      side.position.set(sx * 0.936, 0.82, -0.9 + i * 0.86);
      side.rotation.y = Math.PI / 2;
      body.add(side);
    }
    const pillar = box(0.06, 0.66, 0.08, MAT.dark);
    pillar.position.set(sx * 0.94, 0.8, -0.2);
    body.add(pillar);
    const step = box(0.3, 0.08, 2.0, MAT.dark);
    step.position.set(sx * 1.0, -0.3, -0.3);
    body.add(step);
  }

  // Bed with rails and cargo
  const bedFloor = box(1.94, 0.1, 2.05, MAT.dark);
  bedFloor.position.set(0, 0.34, 1.62);
  body.add(bedFloor);
  for (const sx of [-1, 1]) {
    const wall = rb(0.12, 0.5, 2.05, paintMat, 0.04);
    wall.position.set(sx * 0.97, 0.56, 1.62);
    body.add(wall);
  }
  const tail = rb(1.94, 0.5, 0.12, paintMat, 0.04);
  tail.position.set(0, 0.56, 2.62);
  body.add(tail);
  const railL = box(0.06, 0.06, 2.0, MAT.chrome);
  railL.position.set(-0.86, 0.84, 1.62);
  body.add(railL);
  const railR = railL.clone();
  railR.position.x = 0.86;
  body.add(railR);

  const crate = rb(0.85, 0.4, 0.7, MAT.wood, 0.04);
  crate.position.set(-0.4, 0.62, 2.0);
  body.add(crate);
  const gear = rb(0.6, 0.3, 0.6, accent, 0.05);
  gear.position.set(0.45, 0.58, 1.5);
  body.add(gear);

  // Lights, roof bar
  const lights = { head: [], brake: [] };
  for (const sx of [-0.66, 0.66]) {
    const hl = box(0.44, 0.2, 0.06, MAT.headlight);
    hl.position.set(sx, 0.34, -2.43);
    body.add(hl);
    lights.head.push(hl);
    const tl = box(0.18, 0.42, 0.06, MAT.taillight.clone());
    tl.position.set(sx * 1.3, 0.6, 2.68);
    body.add(tl);
    lights.brake.push(tl);
  }
  const barMesh = box(1.2, 0.12, 0.16, MAT.dark);
  barMesh.position.set(0, 1.34, -1.0);
  body.add(barMesh);
  for (let i = -2; i <= 2; i++) {
    const lamp = cyl(0.075, 0.075, 0.08, MAT.amberLamp, 8);
    lamp.rotation.x = Math.PI / 2;
    lamp.position.set(i * 0.24, 1.34, -1.08);
    body.add(lamp);
  }

  // Snorkel and fender flares
  const snorkel = bar(new THREE.Vector3(1.02, 0.2, -1.6), new THREE.Vector3(1.06, 1.3, -1.1), 0.055, MAT.dark);
  body.add(snorkel);
  const sHead = box(0.18, 0.14, 0.3, MAT.dark);
  sHead.position.set(1.06, 1.34, -1.05);
  body.add(sHead);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const flare = rb(0.26, 0.14, 1.34, MAT.dark, 0.05);
      flare.position.set(sx * 1.04, 0.12, sz * 1.56);
      body.add(flare);
    }
  }

  // Spare under the bed
  const spare = createWheel(spec.wheel.radius * 0.9, spec.wheel.width * 0.8);
  spare.group.position.set(0, -0.3, 2.2);
  spare.group.rotation.y = Math.PI / 2;
  spare.group.rotation.x = 0.12;
  body.add(spare.group);

  return { root, body, lights };
}

/* ------------------------------------------------------------------ */
/*  Catalogue                                                          */
/* ------------------------------------------------------------------ */

export const VEHICLES = [
  {
    id: 'dingo',
    name: 'Dingo 4x4',
    price: 0,
    color: 0xd9662b,
    blurb: 'Short wheelbase, open top, zero excuses. The little jeep turns tight and climbs like a goat.',
    stats: { speed: 0.52, grip: 0.9, climb: 0.86 },
    mass: 880,
    engineForce: 1750,
    brakeForce: 62,
    maxSpeed: 23,
    steer: 0.6,
    steerSpeed: 4.6,
    grip: 1.05,
    // Torque curve at the crank, gearbox, final drive and drag per Marco
    // Monster's "Car Physics for Games". Cdrag*30 = Crr, as the tutorial's
    // crossover at 30 m/s implies.
    drivetrain: {
      torque: [[900, 120], [1800, 175], [3200, 210], [4400, 190], [5600, 140]],
      gears: [3.8, 2.3, 1.45, 1.0],
      reverseGear: 3.4,
      finalDrive: 4.3,
      efficiency: 0.72,
      drivenWheels: 4,
      idle: 850,
      redline: 5800,
      shiftUp: 5200,
      shiftDown: 1750,
      Cdrag: 1.04,
      Crr: 31.2,
      tyre: { B: 12, C: 1.65, E: 0.9, latB: 10, latC: 1.35, latE: 0.92 },
    },
    body: { w: 1.78, h: 0.92, l: 3.5, y: 0.18 },
    wheel: { radius: 0.46, width: 0.38, base: 2.4, track: 1.7, hubY: 0.3, rest: 0.38, stiffness: 34, damping: 2.4 },
    build: buildDingo,
  },
  {
    id: 'ranger',
    name: 'Ranger SUV',
    price: 650,
    color: 0x3f7c78,
    accent: 0xe08a3c,
    blurb: 'A closed expedition wagon. Heavier, calmer on gravel and happy to sit at speed on the long road.',
    stats: { speed: 0.72, grip: 0.82, climb: 0.72 },
    mass: 1360,
    engineForce: 2450,
    brakeForce: 78,
    maxSpeed: 27,
    steer: 0.52,
    steerSpeed: 4.2,
    grip: 1.0,
    drivetrain: {
      torque: [[900, 180], [1800, 265], [3200, 330], [4400, 300], [5600, 220]],
      gears: [3.6, 2.2, 1.4, 1.0],
      reverseGear: 3.2,
      finalDrive: 4.0,
      efficiency: 0.72,
      drivenWheels: 4,
      idle: 800,
      redline: 5600,
      shiftUp: 5000,
      shiftDown: 1700,
      Cdrag: 1.24,
      Crr: 37.1,
      tyre: { B: 11.5, C: 1.62, E: 0.9, latB: 10.5, latC: 1.3, latE: 0.94 },
    },
    body: { w: 1.9, h: 0.9, l: 4.2, y: 0.22 },
    wheel: { radius: 0.45, width: 0.34, base: 2.86, track: 1.72, hubY: 0.3, rest: 0.4, stiffness: 32, damping: 2.6 },
    build: buildRanger,
  },
  {
    id: 'bison',
    name: 'Bison Pickup',
    price: 1500,
    color: 0xa6332b,
    accent: 0x3e4a3a,
    blurb: 'Crew cab, long bed, big tyres. Slow to turn, impossible to rush, brilliant once the trail disappears.',
    stats: { speed: 0.86, grip: 0.74, climb: 0.97 },
    mass: 1980,
    engineForce: 3250,
    brakeForce: 100,
    maxSpeed: 29,
    steer: 0.46,
    steerSpeed: 3.9,
    grip: 0.94,
    drivetrain: {
      torque: [[850, 260], [1600, 380], [3000, 470], [4200, 430], [5400, 330]],
      gears: [4.0, 2.4, 1.5, 1.0],
      reverseGear: 3.6,
      finalDrive: 3.9,
      efficiency: 0.72,
      drivenWheels: 4,
      idle: 750,
      redline: 5400,
      shiftUp: 4800,
      shiftDown: 1650,
      Cdrag: 1.36,
      Crr: 40.8,
      tyre: { B: 11, C: 1.6, E: 0.88, latB: 10, latC: 1.28, latE: 0.95 },
    },
    body: { w: 2.06, h: 0.96, l: 4.9, y: 0.3 },
    wheel: { radius: 0.51, width: 0.4, base: 3.3, track: 1.88, hubY: 0.36, rest: 0.44, stiffness: 30, damping: 2.8 },
    build: buildBison,
  },
];

export function getVehicleSpec(id) {
  return VEHICLES.find((v) => v.id === id) || VEHICLES[0];
}

/* ------------------------------------------------------------------ */
/*  Blender-authored models                                            */
/* ------------------------------------------------------------------ */

const DETAILED_DIR = new URL('../assets/models/', import.meta.url);
const WHEEL_NODES = ['wheel_FL', 'wheel_FR', 'wheel_RL', 'wheel_RR'];
const gltfLoader = new GLTFLoader();
const detailedCache = new Map();

function loadDetailed(id) {
  if (!detailedCache.has(id)) {
    detailedCache.set(
      id,
      gltfLoader.loadAsync(new URL(`${id}.glb`, DETAILED_DIR).href).catch((err) => {
        console.warn(`[vehicles] ${id}.glb not available, keeping the procedural truck`, err);
        return null;
      }),
    );
  }
  return detailedCache.get(id);
}

/** Load every truck's GLB up front (used before rendering garage previews). */
export function preloadVehicleModels() {
  return Promise.all(VEHICLES.map((v) => loadDetailed(v.id)));
}

/**
 * Swap the procedural stand-in for the Blender model, in place, so whatever
 * already holds model.root keeps working. The GLB carries one mesh per
 * material plus four wheel nodes with their origins at the hub centres.
 */
/**
 * Give the Blender body proper automotive materials: clear-coated paint, real
 * glass, polished chrome and matte rubber. Without an environment map these
 * read as flat plastic, so the renderer supplies scene.environment.
 */
function realisticMaterial(src) {
  const name = (src.name || "").toLowerCase();
  const color = src.color ? src.color.clone() : new THREE.Color(0xffffff);
  const emissive = src.emissive ? src.emissive.clone() : new THREE.Color(0x000000);
  const make = (opts) =>
    new THREE.MeshPhysicalMaterial({
      color,
      metalness: 0,
      roughness: 0.5,
      envMapIntensity: 1.2,
      emissive,
      emissiveIntensity: src.emissiveIntensity ?? 1,
      side: src.side,
      ...opts,
    });

  if (name.includes("glass")) {
    return make({
      metalness: 0.08,
      roughness: 0.04,
      transparent: true,
      opacity: 0.55,
      clearcoat: 1,
      clearcoatRoughness: 0.03,
      envMapIntensity: 2.4,
    });
  }
  if (name.includes("paint")) {
    return make({
      metalness: 0.2,
      roughness: 0.3,
      clearcoat: 1,
      clearcoatRoughness: 0.06,
      envMapIntensity: 1.05,
    });
  }
  if (name.includes("chrome") || name.includes("rim") || name.includes("steel")) {
    return make({ metalness: 1, roughness: 0.2, envMapIntensity: 1.9 });
  }
  if (name.includes("rubber")) {
    return make({ metalness: 0, roughness: 0.96, envMapIntensity: 0.3 });
  }
  if (name.includes("headlight") || name.includes("taillight") || name.includes("amber")) {
    return make({
      roughness: 0.18,
      metalness: 0.1,
      envMapIntensity: 1.4,
      emissiveIntensity: src.emissiveIntensity ?? 1.2,
    });
  }
  return make({ metalness: 0.15, roughness: 0.62, envMapIntensity: 0.9 });
}

function upgradeCarMaterials(root) {
  const cache = new Map();
  root.traverse((o) => {
    if (!o.isMesh || !o.material) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const out = mats.map((m) => {
      if (!cache.has(m.uuid)) cache.set(m.uuid, realisticMaterial(m));
      return cache.get(m.uuid);
    });
    o.material = Array.isArray(o.material) ? out : out[0];
  });
}

/*
 * Crash damage. The Blender body is one mesh per material, so panels cannot be
 * detached; instead the sheet metal is pushed in around the impact point. Every
 * vertex keeps a copy of its rest position, so repeated hits on the same corner
 * deepen one dent instead of walks and a reset restores the shape exactly.
 */
const DENT_RADIUS = 0.56;
const DENT_DEPTH = 0.34;
const DENT_CAP = 0.21;
const _dentPoint = new THREE.Vector3();
const _dentNormal = new THREE.Vector3();
const _dentMatrix = new THREE.Matrix3();
const _dentRootInv = new THREE.Matrix4();
const _dentRel = new THREE.Matrix4();

function makeDenter(scene) {
  const entries = [];
  scene.traverse((o) => {
    if (!o.isMesh || !o.geometry || !o.geometry.attributes.position) return;
    const name = (o.material && o.material.name || '').toLowerCase();
    if (name.includes('glass') || name.includes('light') || name.includes('amber') || name.includes('rubber')) return;
    // Cloned per truck: gltf.scene.clone(true) shares geometry between the
    // garage preview and the one on the trail.
    o.geometry = o.geometry.clone();
    const pos = o.geometry.attributes.position;
    entries.push({ mesh: o, pos, rest: Float32Array.from(pos.array), dent: new Float32Array(pos.count) });
  });
  return { entries };
}

function dentBody(denter, root, point, normal, severity) {
  if (!denter || !root) return;
  // point/normal arrive in chassis space; each mesh's transform relative to the
  // chassis is fixed, so the dent lands on the right panel even mid-frame.
  root.updateWorldMatrix(true, false);
  _dentRootInv.copy(root.matrixWorld).invert();
  const depth = DENT_DEPTH * Math.min(1, Math.max(0, severity));
  for (const entry of denter.entries) {
    const { mesh, pos, rest, dent } = entry;
    mesh.updateWorldMatrix(true, false);
    _dentRel.multiplyMatrices(_dentRootInv, mesh.matrixWorld);
    _dentPoint.set(point.x, point.y, point.z).applyMatrix4(_dentRel);
    _dentMatrix.getNormalMatrix(_dentRel);
    _dentNormal.set(normal.x, normal.y, normal.z).applyMatrix3(_dentMatrix).normalize();
    const arr = pos.array;
    let touched = false;
    for (let i = 0; i < pos.count; i++) {
      const dx = rest[i * 3] - _dentPoint.x;
      const dy = rest[i * 3 + 1] - _dentPoint.y;
      const dz = rest[i * 3 + 2] - _dentPoint.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > DENT_RADIUS * DENT_RADIUS) continue;
      const fall = 1 - Math.sqrt(d2) / DENT_RADIUS;
      const add = Math.min(depth * fall * Math.sqrt(fall), DENT_CAP - dent[i]);
      if (add <= 0.0004) continue;
      dent[i] += add;
      arr[i * 3] = rest[i * 3] + _dentNormal.x * dent[i];
      arr[i * 3 + 1] = rest[i * 3 + 1] + _dentNormal.y * dent[i];
      arr[i * 3 + 2] = rest[i * 3 + 2] + _dentNormal.z * dent[i];
      touched = true;
    }
    if (!touched) continue;
    pos.needsUpdate = true;
    mesh.geometry.computeVertexNormals();
    mesh.geometry.computeBoundingSphere();
  }
}

function repairBody(denter) {
  if (!denter) return;
  for (const entry of denter.entries) {
    entry.pos.array.set(entry.rest);
    entry.dent.fill(0);
    entry.pos.needsUpdate = true;
    entry.mesh.geometry.computeVertexNormals();
    entry.mesh.geometry.computeBoundingSphere();
  }
}

function applyDetailedModel(model, gltf) {
  const scene = gltf.scene.clone(true);
  upgradeCarMaterials(scene);
  const wheels = [];
  for (const name of WHEEL_NODES) {
    const node = scene.getObjectByName(name);
    if (!node) {
      console.warn(`[vehicles] ${name} missing from the GLB`);
      return false;
    }
    node.removeFromParent();
    // vehicle.js drives the wheel group's transform, so the hub must sit at
    // the wheel's local origin.
    node.position.set(0, 0, 0);
    node.quaternion.identity();
    node.scale.set(1, 1, 1);
    const group = new THREE.Group();
    const spin = new THREE.Group();
    spin.add(node);
    group.add(spin);
    wheels.push({ group, spin });
  }

  const head = [];
  const brake = [];
  scene.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = true;
    const name = (o.material && o.material.name || '').toLowerCase();
    if (name.includes('headlight')) head.push(o);
    else if (name.includes('taillight')) brake.push(o);
  });

  for (const child of [...model.root.children]) {
    model.root.remove(child);
    child.traverse((o) => { if (o.isMesh) o.geometry.dispose(); });
  }

  // The Blender build faces +Y (glTF -Z); the physics chassis treats +Z as forward.
  const body = new THREE.Group();
  body.rotation.y = Math.PI;
  body.add(scene);
  model.root.add(body);
  for (const w of wheels) model.root.add(w.group);

  const denter = makeDenter(scene);
  model.dent = (point, normal, severity) => dentBody(denter, model.root, point, normal, severity);
  model.repair = () => repairBody(denter);

  model.body = body;
  model.wheels = wheels;
  model.lights = { head, brake };
  model.detailed = true;
  return true;
}

/**
 * Returns { root, body, lights } where body is the visual chassis that follows
 * physics, and lights.brake / lights.head are meshes whose emissive is animated.
 * The procedural truck appears immediately; the Blender model replaces it as
 * soon as the GLB has loaded, so a missing asset can never break the game.
 */
export function createVehicleModel(id) {
  const spec = getVehicleSpec(id);
  const model = spec.build(spec);
  // The model art faces -Z; the physics chassis treats +Z as forward.
  model.body.rotation.y = Math.PI;
  const wheels = addWheels(model.root, spec);
  model.wheels = wheels;
  model.spec = spec;
  model.root.traverse((o) => { if (o.isMesh) o.receiveShadow = true; });

  loadDetailed(id).then((gltf) => {
    if (gltf) applyDetailedModel(model, gltf);
  });

  return model;
}
