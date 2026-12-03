import * as THREE from 'three';
import RAPIER from '../../../vendor/rapier/rapier.es.js';
import { buildWorld, loadForestAssets, setupEnvironment, updateWind } from './world.js';
import { VEHICLES, getVehicleSpec, createVehicleModel, preloadVehicleModels } from './vehicles.js';
import { Vehicle } from './vehicle.js';

/* ------------------------------------------------------------------ */
/*  Persistence                                                        */
/* ------------------------------------------------------------------ */

const SAVE_KEY = 'damp.offroad.v1';

const defaults = () => ({
  coins: 0,
  owned: ['dingo'],
  selected: 'dingo',
  totalDistance: 0,
  bestRun: null,
  collected: [],
  discovered: [],
  seed: null,
  settings: { quality: 'high', camera: 9.5, steer: 1, sound: true },
});

function loadSave() {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return defaults();
    const data = JSON.parse(raw);
    const base = defaults();
    return {
      ...base,
      ...data,
      settings: { ...base.settings, ...(data.settings || {}) },
      owned: Array.isArray(data.owned) && data.owned.length ? data.owned : base.owned,
      collected: Array.isArray(data.collected) ? data.collected : [],
      discovered: Array.isArray(data.discovered) ? data.discovered : [],
    };
  } catch {
    return defaults();
  }
}

const save = loadSave();

/* ------------------------------------------------------------------ */
/*  Map seeds                                                          */
/* ------------------------------------------------------------------ */

const randomSeed = () => 1000 + Math.floor(Math.random() * 998000);

// ?seed=1234 or ?seed=pine-ridge both give a reproducible map.
function seedFromParam(value) {
  if (!value) return null;
  const n = Number(value);
  if (Number.isFinite(n) && n > 0) return Math.floor(n) % 1000000;
  let h = 2166136261;
  for (let i = 0; i < value.length; i++) h = Math.imul(h ^ value.charCodeAt(i), 16777619);
  return (h >>> 0) % 1000000;
}

const trailNumber = (seed) => String(seed % 100).padStart(2, '0');

function persist() {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(save));
  } catch {
    /* storage can be unavailable in private modes */
  }
}

/* ------------------------------------------------------------------ */
/*  DOM                                                                */
/* ------------------------------------------------------------------ */

const $ = (id) => document.getElementById(id);
const ui = {
  app: $('app'),
  boot: $('boot'),
  bootBar: $('boot-bar'),
  bootText: $('boot-text'),
  menu: $('menu'),
  garage: $('garage'),
  settings: $('settings'),
  pause: $('pause'),
  hud: $('hud'),
  coins: $('hud-coins'),
  distance: $('hud-distance'),
  speed: $('speed-value'),
  gear: $('gear'),
  boostRow: $('boost-row'),
  boostFill: $('boost-fill'),
  hullRow: $('hull-row'),
  hullFill: $('hull-fill'),
  gaugeFill: $('gauge-fill'),
  gaugeTicks: $('gauge-ticks'),
  cpKicker: $('cp-kicker'),
  cpMain: $('cp-main'),
  cpSub: $('cp-sub'),
  toasts: $('toasts'),
  minimap: $('minimap'),
  garageList: $('garage-list'),
  menuCoins: $('menu-coins'),
  menuVehicle: $('menu-vehicle'),
  menuDistance: $('menu-distance'),
  menuBest: $('menu-best'),
  menuSeed: $('menu-seed'),
  menuTrail: $('menu-trail'),
  pauseDistance: $('pause-distance'),
  pauseCoins: $('pause-coins'),
};

const setBoot = (text, pct) => {
  ui.bootText.textContent = text;
  ui.bootBar.style.width = `${pct}%`;
};

/* ------------------------------------------------------------------ */
/*  Sound                                                              */
/* ------------------------------------------------------------------ */

class Sound {
  constructor(enabled) {
    this.enabled = enabled;
    this.ctx = null;
    this.ready = false;
    this.lastSurface = 'dirt';
  }

  ensure() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC());
    this.master = ctx.createGain();
    this.master.gain.value = 0.55;
    this.master.connect(ctx.destination);

    // Engine: two detuned saws through a low-pass.
    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0;
    this.engineFilter = ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 520;
    this.engineFilter.Q.value = 3.5;
    this.engineGain.connect(this.master);
    this.engineFilter.connect(this.engineGain);
    this.oscA = ctx.createOscillator();
    this.oscA.type = 'sawtooth';
    this.oscB = ctx.createOscillator();
    this.oscB.type = 'square';
    this.oscA.frequency.value = 45;
    this.oscB.frequency.value = 45;
    this.oscB.detune.value = -12;
    const oscBGain = ctx.createGain();
    oscBGain.gain.value = 0.35;
    this.oscA.connect(this.engineFilter);
    this.oscB.connect(oscBGain).connect(this.engineFilter);
    this.oscA.start();
    this.oscB.start();

    // Tyre noise
    const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * 0.6;
    this.noise = ctx.createBufferSource();
    this.noise.buffer = buf;
    this.noise.loop = true;
    this.noiseFilter = ctx.createBiquadFilter();
    this.noiseFilter.type = 'bandpass';
    this.noiseFilter.frequency.value = 900;
    this.noiseFilter.Q.value = 0.7;
    this.noiseGain = ctx.createGain();
    this.noiseGain.gain.value = 0;
    this.noise.connect(this.noiseFilter).connect(this.noiseGain).connect(this.master);
    this.noise.start();
    this.ready = true;
  }

  setEnabled(on) {
    this.enabled = on;
    if (this.master) this.master.gain.value = on ? 0.55 : 0;
    if (on) this.ensure();
  }

  update(active, speed, throttle, surface, maxSpeed, boost = false) {
    if (!this.ready) return;
    const ctx = this.ctx;
    const target = active ? (this.enabled ? 0.055 : 0) : 0;
    const t = ctx.currentTime;
    this.engineGain.gain.setTargetAtTime(target, t, 0.12);
    const ratio = Math.min(1, Math.abs(speed) / (maxSpeed * 3.6));
    const freq = 42 + ratio * 95 + Math.abs(throttle) * 18 + (boost ? 24 : 0);
    this.oscA.frequency.setTargetAtTime(freq, t, 0.08);
    this.oscB.frequency.setTargetAtTime(freq * 0.5, t, 0.08);
    this.engineFilter.frequency.setTargetAtTime(380 + ratio * 900 + (boost ? 480 : 0), t, 0.1);
    const grit = active && this.enabled ? (0.008 + ratio * 0.05) * (surface === 'mud' ? 1.5 : 1) : 0;
    this.noiseGain.gain.setTargetAtTime(grit, t, 0.1);
    this.noiseFilter.frequency.setTargetAtTime(surface === 'gravel' ? 1500 : surface === 'dirt' ? 1050 : 700, t, 0.2);
    this.lastSurface = surface;
  }

  blip(freq, duration = 0.14, type = 'sine', gain = 0.16, delay = 0) {
    if (!this.ready || !this.enabled) return;
    const ctx = this.ctx;
    const t = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, t + duration);
    osc.connect(g).connect(this.master);
    osc.start(t);
    osc.stop(t + duration + 0.05);
  }

  coin() {
    this.blip(980, 0.1, 'triangle', 0.13);
    this.blip(1480, 0.22, 'sine', 0.1, 0.06);
  }

  checkpoint() {
    this.blip(520, 0.22, 'triangle', 0.16);
    this.blip(780, 0.3, 'sine', 0.13, 0.1);
    this.blip(1040, 0.4, 'sine', 0.1, 0.2);
  }

  buy() {
    this.blip(420, 0.2, 'square', 0.08);
    this.blip(660, 0.3, 'square', 0.07, 0.08);
  }

  thud() {
    if (!this.ready || !this.enabled) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(120, t);
    osc.frequency.exponentialRampToValueAtTime(45, t + 0.22);
    g.gain.setValueAtTime(0.3, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
    osc.connect(g).connect(this.master);
    osc.start(t);
    osc.stop(t + 0.32);
  }

  /** Sheet metal folding: a filtered noise crack over a deep thump. */
  crash(severity = 0.5) {
    if (!this.ready || !this.enabled) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const s = Math.min(1, Math.max(0.15, severity));
    const dur = 0.3 + s * 0.45;
    const buf = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * dur), ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) {
      const f = 1 - i / data.length;
      data[i] = (Math.random() * 2 - 1) * f * f;
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = 800 + s * 1100;
    band.Q.value = 0.85;
    const g = ctx.createGain();
    g.gain.value = 0.18 + s * 0.5;
    src.connect(band).connect(g).connect(this.master);
    src.start(t);

    const osc = ctx.createOscillator();
    const og = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(150, t);
    osc.frequency.exponentialRampToValueAtTime(38, t + 0.24 + s * 0.2);
    og.gain.setValueAtTime(0.26 + s * 0.34, t);
    og.gain.exponentialRampToValueAtTime(0.0001, t + 0.3 + s * 0.3);
    osc.connect(og).connect(this.master);
    osc.start(t);
    osc.stop(t + 0.7 + s * 0.4);
  }
}

const sound = new Sound(save.settings.sound);

/* ------------------------------------------------------------------ */
/*  Bootstrap                                                          */
/* ------------------------------------------------------------------ */

let renderer, scene, camera, physics, world, env, vehicle;
let clockLast = performance.now();
let accumulator = 0;
let mode = 'boot';
let prevMode = 'menu';
let camMode = 0;
let camDistance = save.settings.camera;
let cameraPos = new THREE.Vector3();
let cameraLook = new THREE.Vector3();
let menuAngle = 2.35;
let input = { throttle: 0, steer: 0, handbrake: false };
let trip = 0;
let lastOdo = 0;
let sessionCoins = 0;
let lastSaveAt = 0;
let nextCp = 0;
let runStart = 0;
let runTime = 0;
let challengeDone = false;
let activeToasts = [];
let dust = null;
let clouds = null;
let menuFill = null;
let cpMarker = null;
let previewCache = null;
let settingsReturn = 'menu';
let garageReturn = 'menu';
let clickSuppress = 0;
let boostFuel = 1;
let boosting = false;
let airTime = 0;
let camShake = 0;
let smokeTimer = 0;
let wreckAnnounced = false;
let sparks = null;
let smoke = null;
let debris = null;

const collected = new Set(save.collected);
const discovered = new Set(save.discovered);

const STEP = 1 / 60;
const CAMERA_MODES = [
  { name: 'Chase', dist: 1, height: 1 },
  { name: 'Far', dist: 1.55, height: 1.35 },
  { name: 'Hood', dist: 0, height: 0 },
];

function makeRenderer() {
  const r = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  r.setPixelRatio(save.settings.quality === 'high' ? Math.min(window.devicePixelRatio || 1, 1.5) : 1);
  r.setSize(window.innerWidth, window.innerHeight);
  r.outputColorSpace = THREE.SRGBColorSpace;
  r.toneMapping = THREE.ACESFilmicToneMapping;
  r.toneMappingExposure = 1.36;
  r.shadowMap.enabled = save.settings.quality === 'high';
  r.shadowMap.type = THREE.PCFShadowMap;
  return r;
}

async function init() {
  setBoot('Starting the engine…', 8);
  await RAPIER.init();
  setBoot('Laying the trail…', 22);

  renderer = makeRenderer();
  ui.app.appendChild(renderer.domElement);

  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(58, window.innerWidth / window.innerHeight, 0.4, 1600);
  camera.position.set(30, 20, 30);

  env = setupEnvironment(scene, renderer);
  menuFill = new THREE.DirectionalLight(0xffe9c9, 0);
  scene.add(menuFill);
  menuFill.target = new THREE.Object3D();
  scene.add(menuFill.target);
  physics = new RAPIER.World({ x: 0, y: -11.8, z: 0 });
  physics.timestep = STEP;

  await new Promise((r) => requestAnimationFrame(r));
  setBoot('Growing the pines…', 46);
  forestAssets = await loadForestAssets();

  const urlSeed = seedFromParam(new URLSearchParams(window.location.search).get('seed'));
  const seed = urlSeed ?? save.seed ?? randomSeed();
  world = buildWorld(scene, RAPIER, physics, seed, forestAssets);
  save.seed = world.seed;
  persist();
  setBoot('Opening the garage…', 84);
  await new Promise((r) => requestAnimationFrame(r));

  buildClouds();
  buildDust();
  buildBursts();
  buildCheckpointMarker();
  populateMenu();

  spawnVehicle(save.selected, world.spawn);
  setBoot('Ready', 100);
  setTimeout(() => {
    ui.boot.classList.add('done');
    ui.boot.hidden = true;
  }, 420);

  mode = 'menu';
  ui.menu.hidden = false;
  ui.hud.hidden = true;
  snapCameraToMenu();

  applySettings(false);
  bindUi();
  window.addEventListener('resize', onResize);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && mode === 'playing') pauseGame();
    persist();
  });
  requestAnimationFrame(frame);
}

function spawnVehicle(id, spawn) {
  if (vehicle) {
    vehicle.dispose();
    vehicle = null;
  }
  const spec = getVehicleSpec(id);
  const y = spawn.y !== undefined ? spawn.y : world.heightAt(spawn.x, spawn.z) + 1.4;
  vehicle = new Vehicle({
    scene,
    RAPIER,
    physics,
    world,
    specId: spec.id,
    spawn: { x: spawn.x, y, z: spawn.z, yaw: spawn.yaw },
    quality: save.settings.quality,
  });
  vehicle.setHeadlights(true);
  lastOdo = 0;
  snapCameraToChase();
  if (mode === 'playing') soundEngineStart();
}

/* ------------------------------------------------------------------ */
/*  Scene extras                                                       */
/* ------------------------------------------------------------------ */

function buildClouds() {
  clouds = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({
    color: 0xf6f4ec, roughness: 1, metalness: 0, fog: true, emissive: 0x9aa4a2, emissiveIntensity: 0.18,
  });
  const geo = new THREE.SphereGeometry(1, 7, 5);
  const rand = (() => { let s = 99; return () => { s = (s * 16807) % 2147483647; return s / 2147483647; }; })();
  for (let i = 0; i < 16; i++) {
    const cluster = new THREE.Group();
    const a = rand() * Math.PI * 2;
    const r = 220 + rand() * 520;
    cluster.position.set(Math.cos(a) * r, 130 + rand() * 90, Math.sin(a) * r);
    const bits = 3 + Math.floor(rand() * 3);
    for (let b = 0; b < bits; b++) {
      const puff = new THREE.Mesh(geo, mat);
      puff.position.set((rand() - 0.5) * 46, (rand() - 0.5) * 8, (rand() - 0.5) * 26);
      const s = 9 + rand() * 16;
      puff.scale.set(s, s * 0.55, s * 0.8);
      cluster.add(puff);
    }
    clouds.add(cluster);
  }
  scene.add(clouds);
}

function buildDust() {
  const count = 110;
  const geo = new THREE.BufferGeometry();
  const positions = new Float32Array(count * 3);
  const alphas = new Float32Array(count);
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('alpha', new THREE.BufferAttribute(alphas, 1));
  const dc = document.createElement('canvas');
  dc.width = dc.height = 64;
  const dctx = dc.getContext('2d');
  const grad = dctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  grad.addColorStop(0, 'rgba(255,255,255,0.85)');
  grad.addColorStop(0.5, 'rgba(255,255,255,0.35)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  dctx.fillStyle = grad;
  dctx.fillRect(0, 0, 64, 64);
  const dustTex = new THREE.CanvasTexture(dc);
  const mat = new THREE.PointsMaterial({
    map: dustTex, color: 0xb5a184, size: 1.25, transparent: true, opacity: 0.2,
    depthWrite: false, sizeAttenuation: true, alphaTest: 0.01,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  scene.add(points);
  const parts = [];
  for (let i = 0; i < count; i++) {
    parts.push({ life: 0, max: 1, vx: 0, vy: 0, vz: 0, x: 0, y: -999, z: 0 });
  }
  dust = { points, parts, cursor: 0, timer: 0 };
}

/* Impact debris: hot sparks off metal and grey engine smoke once the truck is
 * beaten up. Two pooled Points systems, nothing allocated per hit. */
function buildBursts() {
  // Soft round sprite, so smoke reads as puffs rather than squares.
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const cctx = canvas.getContext('2d');
  const grad = cctx.createRadialGradient(32, 32, 1, 32, 32, 31);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.45, 'rgba(255,255,255,0.5)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  cctx.fillStyle = grad;
  cctx.fillRect(0, 0, 64, 64);
  const puffTex = new THREE.CanvasTexture(canvas);

  const make = (count, size, color, additive, opacity) => {
    const geo = new THREE.BufferGeometry();
    const positions = new Float32Array(count * 3).fill(-9999);
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({
      map: puffTex, color, size, transparent: true, opacity, depthWrite: false,
      sizeAttenuation: true, alphaTest: 0.01,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    const points = new THREE.Points(geo, mat);
    points.frustumCulled = false;
    scene.add(points);
    const parts = [];
    for (let i = 0; i < count; i++) parts.push({ life: 0, max: 1, x: 0, y: -9999, z: 0, vx: 0, vy: 0, vz: 0 });
    return { points, parts, cursor: 0 };
  };
  sparks = make(44, 0.3, 0xffb45a, true, 0.95);
  smoke = make(80, 1.35, 0x6f6a62, false, 0.5);
  debris = make(40, 0.34, 0x2a2521, false, 0.95);
}

function burstSparks(point, normal, severity) {
  if (!sparks) return;
  const n = Math.round(6 + severity * 18);
  for (let i = 0; i < n; i++) {
    const p = sparks.parts[sparks.cursor++ % sparks.parts.length];
    const push = 2 + severity * 8;
    p.x = point.x + (Math.random() - 0.5) * 0.5;
    p.y = point.y + 0.15 + Math.random() * 0.4;
    p.z = point.z + (Math.random() - 0.5) * 0.5;
    p.vx = normal.x * push * (0.4 + Math.random()) + (Math.random() - 0.5) * 3;
    p.vy = 1.4 + Math.random() * 3 + severity * 2;
    p.vz = normal.z * push * (0.4 + Math.random()) + (Math.random() - 0.5) * 3;
    p.life = p.max = 0.2 + Math.random() * 0.45;
  }
  // Body trim and paint flake off with it.
  if (debris) {
    const chunks = Math.round(2 + severity * 8);
    for (let i = 0; i < chunks; i++) {
      const p = debris.parts[debris.cursor++ % debris.parts.length];
      p.x = point.x + (Math.random() - 0.5) * 0.7;
      p.y = point.y + Math.random() * 0.5;
      p.z = point.z + (Math.random() - 0.5) * 0.7;
      p.vx = normal.x * (1 + Math.random() * 4) + (Math.random() - 0.5) * 4;
      p.vy = 2 + Math.random() * 4;
      p.vz = normal.z * (1 + Math.random() * 4) + (Math.random() - 0.5) * 4;
      p.life = p.max = 0.7 + Math.random() * 0.8;
    }
  }
}

function updateBursts(dt) {
  const step = (sys, accelY, drag) => {
    if (!sys) return;
    const pos = sys.points.geometry.attributes.position.array;
    for (let i = 0; i < sys.parts.length; i++) {
      const p = sys.parts[i];
      if (p.life <= 0) { pos[i * 3 + 1] = -9999; continue; }
      p.life -= dt;
      if (p.life <= 0) { pos[i * 3 + 1] = -9999; continue; }
      p.vy += accelY * dt;
      p.vx -= p.vx * drag * dt;
      p.vz -= p.vz * drag * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      pos[i * 3] = p.x;
      pos[i * 3 + 1] = p.y;
      pos[i * 3 + 2] = p.z;
    }
    sys.points.geometry.attributes.position.needsUpdate = true;
  };
  step(sparks, -16, 0.9);
  step(debris, -18, 0.5);
  step(smoke, 1.1, 1.3);
}

/** A hit came back from vehicle.postStep(): make it felt and seen. */
function handleCrash(e) {
  if (e.severity > 0.08) {
    sound.crash(e.severity);
    camShake = Math.min(0.95, camShake + e.severity * 0.85);
    burstSparks(e.point, e.normal, e.severity);
  }
  if (e.severity > 0.4) {
    toast(`<b>Crunch</b> ${Math.round(e.speed)} km/h · hull ${Math.round((1 - e.damage) * 100)}%`);
  }
  if (e.wrecked && !wreckAnnounced) {
    wreckAnnounced = true;
    toast('<b>Truck wrecked</b> · press R to repair');
  }
}

function buildCheckpointMarker() {
  const geo = new THREE.OctahedronGeometry(1.5, 0);
  const mat = new THREE.MeshStandardMaterial({
    color: 0xe8b45a, emissive: 0xd69022, emissiveIntensity: 1.4, roughness: 0.3, metalness: 0.4,
  });
  cpMarker = new THREE.Mesh(geo, mat);
  cpMarker.visible = false;
  scene.add(cpMarker);
}

/* ------------------------------------------------------------------ */
/*  Camera                                                             */
/* ------------------------------------------------------------------ */

function chaseDesired(outPos, outLook) {
  const p = vehicle.position;
  const yawQ = vehicle.body.rotation();
  const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(yawQ);
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(yawQ);
  const speed = vehicle.forwardSpeed;
  const speedRatio = Math.min(1, Math.abs(speed) / 20);
  const spec = getVehicleSpec(save.selected);
  const modeConf = CAMERA_MODES[camMode];

  if (camMode === 2) {
    outPos.set(p.x, p.y, p.z)
      .addScaledVector(fwd, spec.body.l / 2 - 0.9)
      .add(new THREE.Vector3(0, spec.body.h * 0.5 + 0.42, 0));
    outLook.copy(outPos).addScaledVector(fwd, 30).add(new THREE.Vector3(0, -1.4, 0));
    return;
  }

  // Chase the direction of travel, not just the nose. Hammering the handbrake
  // used to whip the camera round with the body, which made the truck look like
  // it was pivoting on a post; blending towards the course lets a slide read as
  // the truck swinging out while it keeps moving the way it was going.
  const follow = fwd.clone().setY(0).normalize();
  const vel = vehicle.body.linvel();
  const ground = Math.hypot(vel.x, vel.z);
  if (ground > 4) {
    const course = new THREE.Vector3(vel.x / ground, 0, vel.z / ground);
    const slip = Math.acos(THREE.MathUtils.clamp(follow.dot(course), -1, 1));
    const blend = Math.min(0.72, (slip / 0.7) * 0.72) * Math.min(1, (ground - 4) / 9);
    follow.lerp(course, blend).normalize();
  }

  const dist = camDistance * modeConf.dist;
  const height = 2.6 + dist * 0.2 * modeConf.height;
  outPos.copy(p)
    .addScaledVector(follow, -dist)
    .addScaledVector(right, vehicle.steerAngle * -0.6 + input.steer * 0.2)
    .add(new THREE.Vector3(0, height + speedRatio * 0.3, 0));

  outLook.copy(p).addScaledVector(follow, 7 + speedRatio * 3).add(new THREE.Vector3(0, 1.35, 0));
}

function updateChaseCamera(dt) {
  if (!vehicle) return;
  const desiredPos = new THREE.Vector3();
  const desiredLook = new THREE.Vector3();
  chaseDesired(desiredPos, desiredLook);

  // Keep the lens above the ground and pull it out of hillsides.
  const ground = world.heightAt(desiredPos.x, desiredPos.z);
  desiredPos.y = Math.max(desiredPos.y, ground + 1.35);
  const midX = (desiredPos.x + vehicle.position.x) / 2;
  const midZ = (desiredPos.z + vehicle.position.z) / 2;
  const midGround = world.heightAt(midX, midZ);
  if (desiredPos.y < midGround + 1.1) desiredPos.y = midGround + 1.1;

  const smooth = camMode === 2 ? 22 : 7.5;
  cameraPos.lerp(desiredPos, 1 - Math.exp(-smooth * dt));
  cameraLook.lerp(desiredLook, 1 - Math.exp(-10 * dt));

  // Slight, speed-dependent shake for rough surfaces.
  const rough = vehicle.surface === 'mud' || vehicle.surface === 'gravel' ? 1 : 0.35;
  const speed = vehicle.speedKmh;
  let shake = Math.min(0.06, speed * 0.0016) * rough;
  const t = performance.now() / 1000;

  // Crash shake: a hard blow throws the lens around for a moment.
  camShake = Math.max(0, camShake - dt * 2.4);
  const punch = camShake * camShake;
  shake += punch * 0.22;

  camera.position.set(
    cameraPos.x + Math.sin(t * 19) * shake + Math.sin(t * 57) * punch * 0.5,
    cameraPos.y + Math.sin(t * 23 + 2) * shake * 0.7 + Math.cos(t * 71) * punch * 0.4,
    cameraPos.z + Math.cos(t * 17) * shake + Math.cos(t * 61) * punch * 0.5,
  );
  camera.lookAt(
    cameraLook.x + Math.sin(t * 47) * punch * 0.35,
    cameraLook.y + Math.cos(t * 53) * punch * 0.3,
    cameraLook.z + Math.cos(t * 43) * punch * 0.35,
  );

  const targetFov = 60 + Math.min(9, speed * 0.13) + (boosting ? 5 : 0);
  camera.fov += (targetFov - camera.fov) * Math.min(1, dt * 3);
  camera.updateProjectionMatrix();
}

function snapCameraToChase() {
  if (!vehicle) return;
  const pos = new THREE.Vector3();
  const look = new THREE.Vector3();
  chaseDesired(pos, look);
  cameraPos.copy(pos);
  cameraLook.copy(look);
  camera.position.copy(pos);
  camera.lookAt(look);
}

function snapCameraToMenu() {
  const p = vehicle ? vehicle.position : new THREE.Vector3(0, 0, 0);
  const a = menuAngle;
  camera.position.set(p.x + Math.cos(a) * 13, p.y + 5.4, p.z + Math.sin(a) * 13);
  camera.lookAt(p.x, p.y + 1.1, p.z);
  cameraPos.copy(camera.position);
  cameraLook.set(p.x, p.y + 1.1, p.z);
}

function updateMenuCamera(dt) {
  if (!vehicle) return;
  menuAngle = 2.35 + Math.sin(performance.now() / 14000) * 0.32;
  const p = vehicle.position;
  const desired = new THREE.Vector3(p.x + Math.cos(menuAngle) * 12.6, p.y + 4.2, p.z + Math.sin(menuAngle) * 12.6);
  const ground = world.heightAt(desired.x, desired.z);
  desired.y = Math.max(desired.y, ground + 2.4);
  camera.position.lerp(desired, 1 - Math.exp(-2.4 * dt));
  const look = new THREE.Vector3(p.x, p.y + 1.05, p.z);
  if (window.innerWidth > 900) {
    // Frame the truck to the right of the menu panel.
    const dir = new THREE.Vector3().subVectors(look, camera.position);
    const right = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 1, 0)).normalize();
    look.addScaledVector(right, -4.6);
  }
  camera.lookAt(look);
  camera.fov += (54 - camera.fov) * Math.min(1, dt * 2);
  camera.updateProjectionMatrix();
}

function onResize() {
  if (!renderer) return;
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
}

/* ------------------------------------------------------------------ */
/*  Input                                                              */
/* ------------------------------------------------------------------ */

const keys = new Set();
let touchState = { left: false, right: false, gas: false, brake: false, boost: false };

function readInput() {
  if (mode !== 'playing') return { throttle: 0, steer: 0, handbrake: false };
  let throttle = 0;
  let steer = 0;
  let handbrake = false;

  if (keys.has('KeyW') || keys.has('ArrowUp')) throttle += 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) throttle -= 1;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) steer += 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) steer -= 1;
  if (keys.has('Space')) handbrake = true;
  const boost = keys.has('ShiftLeft') || keys.has('ShiftRight') || touchState.boost;

  if (touchState.gas) throttle += 1;
  if (touchState.brake) throttle -= 1;
  if (touchState.left) steer += 1;
  if (touchState.right) steer -= 1;

  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  for (const pad of pads) {
    if (!pad) continue;
    const axis = pad.axes[0] || 0;
    if (Math.abs(axis) > 0.18) steer += -axis;
    const rt = pad.buttons[7]?.value || 0;
    const lt = pad.buttons[6]?.value || 0;
    if (rt > 0.06) throttle += rt;
    if (lt > 0.06) throttle -= lt;
    if (pad.buttons[0]?.pressed) handbrake = true;
    break;
  }

  throttle = Math.max(-1, Math.min(1, throttle));
  steer = Math.max(-1, Math.min(1, steer)) * save.settings.steer;
  return { throttle, steer, handbrake, boost };
}

// Nitro burns while held and refills when it is not. Coins top it up too.
function updateBoost(dt) {
  const wants = mode === 'playing' && vehicle && vehicle.throttleInput > 0.05
    && (keys.has('ShiftLeft') || keys.has('ShiftRight') || touchState.boost);
  boosting = !!(wants && boostFuel > 0.02);
  if (boosting) boostFuel = Math.max(0, boostFuel - dt * 0.28);
  else boostFuel = Math.min(1, boostFuel + dt * 0.11);
}

function bindUi() {
  window.addEventListener('keydown', (e) => {
    if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(e.code)) {
      if (mode === 'playing') e.preventDefault();
    }
    if (e.repeat) return;
    keys.add(e.code);

    if (e.code === 'Escape') {
      if (mode === 'playing') pauseGame();
      else if (mode === 'paused') resumeGame();
      else if (mode === 'garage') closeGarage();
      else if (mode === 'settings') closeSettings();
      return;
    }
    if (mode === 'playing') {
      if (e.code === 'KeyC') {
        camMode = (camMode + 1) % CAMERA_MODES.length;
        toast(`Camera: ${CAMERA_MODES[camMode].name}`);
      }
      if (e.code === 'KeyR') resetVehicle();
      if (e.code === 'KeyH') {
        vehicle.setHeadlights(!vehicle.headOn);
        toast(`Headlights ${vehicle.headOn ? 'on' : 'off'}`);
      }
    }
  });
  window.addEventListener('keyup', (e) => keys.delete(e.code));
  window.addEventListener('blur', () => keys.clear());

  $('play').addEventListener('click', startGame);
  $('open-garage').addEventListener('click', () => openGarage('menu'));
  $('open-settings').addEventListener('click', () => openSettings('menu'));
  $('garage-close').addEventListener('click', closeGarage);
  $('settings-close').addEventListener('click', closeSettings);
  $('resume').addEventListener('click', resumeGame);
  $('pause-garage').addEventListener('click', () => openGarage('paused'));
  $('pause-settings').addEventListener('click', () => openSettings('paused'));
  $('quit').addEventListener('click', quitToMenu);
  $('new-map').addEventListener('click', () => newMap());
  $('pause-new-map').addEventListener('click', () => newMap());

  $('set-quality').value = save.settings.quality;
  $('set-camera').value = save.settings.camera;
  $('set-steer').value = save.settings.steer;
  $('set-sound').checked = save.settings.sound;

  $('set-quality').addEventListener('change', (e) => {
    save.settings.quality = e.target.value;
    applySettings(true);
    persist();
  });
  $('set-camera').addEventListener('input', (e) => {
    save.settings.camera = parseFloat(e.target.value);
    camDistance = save.settings.camera;
    persist();
  });
  $('set-steer').addEventListener('input', (e) => {
    save.settings.steer = parseFloat(e.target.value);
    persist();
  });
  $('set-sound').addEventListener('change', (e) => {
    save.settings.sound = e.target.checked;
    sound.setEnabled(save.settings.sound);
    persist();
  });
  $('reset-save').addEventListener('click', () => {
    if (!window.confirm('Reset all Offroad Explorer progress? Coins, unlocked trucks and trail records will be cleared.')) return;
    localStorage.removeItem(SAVE_KEY);
    window.location.reload();
  });

  // Touch controls
  const bindHold = (el, key) => {
    const on = (e) => { e.preventDefault(); touchState[key] = true; };
    const off = (e) => { e.preventDefault(); touchState[key] = false; };
    el.addEventListener('pointerdown', on);
    el.addEventListener('pointerup', off);
    el.addEventListener('pointercancel', off);
    el.addEventListener('pointerleave', off);
  };
  bindHold($('t-left'), 'left');
  bindHold($('t-right'), 'right');
  bindHold($('t-gas'), 'gas');
  bindHold($('t-boost'), 'boost');
  bindHold($('t-brake'), 'brake');

  if (window.matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window) {
    document.body.classList.add('touch');
  }

  renderer.domElement.addEventListener('wheel', (e) => {
    if (mode !== 'playing') return;
    camDistance = THREE.MathUtils.clamp(camDistance + Math.sign(e.deltaY) * 0.6, 5, 12);
    save.settings.camera = camDistance;
    $('set-camera').value = camDistance;
  }, { passive: true });

  // Pause when the player clicks away from the game to the page around it.
  renderer.domElement.addEventListener('pointerdown', () => {
    if (mode === 'playing') clickSuppress = performance.now();
  });

  // Gauge ticks
  const ticks = ui.gaugeTicks;
  for (let i = 0; i <= 10; i++) {
    const a = Math.PI - (i / 10) * Math.PI;
    const x1 = 90 + Math.cos(a) * 70;
    const y1 = 96 - Math.sin(a) * 70;
    const x2 = 90 + Math.cos(a) * 62;
    const y2 = 96 - Math.sin(a) * 62;
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    line.setAttribute('x1', x1.toFixed(1));
    line.setAttribute('y1', y1.toFixed(1));
    line.setAttribute('x2', x2.toFixed(1));
    line.setAttribute('y2', y2.toFixed(1));
    ticks.appendChild(line);
  }
}

function resetVehicle() {
  camShake = 0;
  wreckAnnounced = false;
  const cp = world.checkpoints[nextCp - 1];
  if (nextCp > 0 && cp) {
    vehicle.respawnAtCheckpoint(cp);
    toast('Back on the trail');
  } else {
    vehicle.reset();
    toast('Truck reset');
  }
  snapCameraToChase();
}

/* ------------------------------------------------------------------ */
/*  Menus                                                              */
/* ------------------------------------------------------------------ */

function hideScreens() {
  ui.menu.hidden = true;
  ui.garage.hidden = true;
  ui.settings.hidden = true;
  ui.pause.hidden = true;
}

function populateMenu() {
  ui.menuCoins.textContent = String(save.coins);
  ui.menuSeed.textContent = String(save.seed ?? '—');
  ui.menuTrail.textContent = trailNumber(save.seed ?? 7);
  ui.menuVehicle.textContent = getVehicleSpec(save.selected).name;
  ui.menuDistance.textContent = `${(save.totalDistance / 1000).toFixed(1)} km`;
  ui.menuBest.textContent = formatTime(save.bestRun);
}

function startGame() {
  sound.ensure();
  hideScreens();
  ui.hud.hidden = false;
  mode = 'playing';
  nextCp = 0;
  challengeDone = false;
  runStart = 0;
  runTime = 0;
  trip = 0;
  sessionCoins = 0;
  lastOdo = 0;
  boostFuel = 1;
  airTime = 0;
  camShake = 0;
  wreckAnnounced = false;
  vehicle.respawn(world.spawn.x, world.spawn.y, world.spawn.z, world.spawn.yaw);
  camMode = 0;
  snapCameraToChase();
  updateHud(true);
  toast('Follow the amber markers');
}

function pauseGame() {
  if (mode !== 'playing') return;
  prevMode = 'playing';
  mode = 'paused';
  ui.pause.hidden = false;
  ui.pauseDistance.textContent = `${Math.round(trip)} m`;
  ui.pauseCoins.textContent = String(sessionCoins);
  sound.update(false, 0, 0, 'dirt', 20);
  persist();
}

function resumeGame() {
  hideScreens();
  mode = 'playing';
  snapCameraToChase();
}

function quitToMenu() {
  hideScreens();
  mode = 'menu';
  ui.hud.hidden = true;
  nextCp = 0;
  challengeDone = false;
  runStart = 0;
  vehicle.reset();
  ui.menu.hidden = false;
  populateMenu();
  menuAngle = 2.35;
  snapCameraToMenu();
  persist();
}

/* ------------------------------------------------------------------ */
/*  New map                                                            */
/* ------------------------------------------------------------------ */

// Tear the current map down and build the one for `seed`. The physics world is
// recreated so every collider from the old map goes with it.
function rebuildMap(seed) {
  if (vehicle) {
    vehicle.dispose();
    vehicle = null;
  }
  if (world) {
    world.dispose?.();
    world = null;
  }
  physics.free();
  physics = new RAPIER.World({ x: 0, y: -11.8, z: 0 });
  physics.timestep = STEP;

  mapBg = null;
  world = buildWorld(scene, RAPIER, physics, seed, forestAssets);
  save.seed = world.seed;
  if (world.water) {
    world.water.material.normalScale.setScalar(save.settings.quality === 'high' ? 0.42 : 0.2);
  }

  nextCp = 0;
  challengeDone = false;
  runStart = 0;
  runTime = 0;
  trip = 0;
  lastOdo = 0;
  sessionCoins = 0;
  boostFuel = 1;
  airTime = 0;
  collected.clear();
  save.collected = [];
  persist();

  spawnVehicle(save.selected, world.spawn);
}

async function newMap(seed = randomSeed()) {
  const onTrail = mode === 'playing' || mode === 'paused';
  hideScreens();
  ui.hud.hidden = true;
  ui.menu.hidden = true;

  // Let the boot overlay paint before the (synchronous) build blocks the frame.
  ui.boot.hidden = false;
  ui.boot.classList.remove('done');
  setBoot('Shaping a new trail…', 45);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

  try {
    rebuildMap(seed);
  } catch (err) {
    console.error(err);
    setBoot('That map would not build. Try another seed.', 100);
    ui.bootText.textContent = String(err?.message || err);
    mode = 'boot';
    return;
  }

  setBoot('Ready', 100);
  ui.bootBar.style.background = '';
  ui.boot.classList.add('done');
  setTimeout(() => { ui.boot.hidden = true; }, 420);

  if (onTrail) {
    mode = 'playing';
    ui.hud.hidden = false;
    snapCameraToChase();
    updateHud(true);
  } else {
    mode = 'menu';
    ui.menu.hidden = false;
    populateMenu();
    menuAngle = 2.35;
    snapCameraToMenu();
  }
  toast(`New map · trail <b>${trailNumber(world.seed)}</b> · ${world.checkpoints.length} gates`);
}

function openGarage(from) {
  garageReturn = from;
  prevMode = mode;
  mode = 'garage';
  hideScreens();
  ui.garage.hidden = false;
  ui.hud.hidden = true;
  renderGarage();
}

function closeGarage() {
  hideScreens();
  if (garageReturn === 'paused') {
    mode = 'paused';
    ui.pause.hidden = false;
    ui.hud.hidden = false;
  } else {
    mode = 'menu';
    ui.menu.hidden = false;
    ui.hud.hidden = true;
    populateMenu();
  }
}

function openSettings(from) {
  settingsReturn = from;
  mode = 'settings';
  hideScreens();
  ui.settings.hidden = false;
  ui.hud.hidden = true;
}

function closeSettings() {
  hideScreens();
  if (settingsReturn === 'paused') {
    mode = 'paused';
    ui.pause.hidden = false;
    ui.hud.hidden = false;
  } else {
    mode = 'menu';
    ui.menu.hidden = false;
    ui.hud.hidden = true;
    populateMenu();
  }
}

function applySettings(rebuild) {
  if (!renderer) return;
  const high = save.settings.quality === 'high';
  renderScale = 1;
  renderer.setPixelRatio(high ? Math.min(window.devicePixelRatio || 1, 1.5) : 1);
  renderer.shadowMap.enabled = high;
  env.sun.castShadow = high;
  world?.setQuality?.(save.settings.quality);
  if (world?.water) {
    world.water.material.normalScale.setScalar(high ? 0.42 : 0.2);
  }
  if (vehicle) vehicle.setQuality(save.settings.quality);
  scene?.traverse((o) => {
    if (o.isMesh && o.material && o.material.map) o.material.needsUpdate = true;
  });
  camDistance = save.settings.camera;
  sound.setEnabled(save.settings.sound);
  void rebuild;
}

/* ------------------------------------------------------------------ */
/*  Garage                                                             */
/* ------------------------------------------------------------------ */

function buildPreviews() {
  const r = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  r.setSize(540, 340, false);
  r.outputColorSpace = THREE.SRGBColorSpace;
  r.toneMapping = THREE.ACESFilmicToneMapping;
  r.toneMappingExposure = 1.18;
  r.setClearColor(0x111d16, 1);
  const sc = new THREE.Scene();
  sc.background = new THREE.Color(0x101a14);
  sc.fog = new THREE.Fog(0x101a14, 12, 30);
  sc.add(new THREE.HemisphereLight(0xdfe9ea, 0x38402f, 2.2));
  const key = new THREE.DirectionalLight(0xffe6c0, 3.2);
  key.position.set(-4, 6, 5);
  sc.add(key);
  const rim = new THREE.DirectionalLight(0x9dc7d8, 2);
  rim.position.set(5, 3, -6);
  sc.add(rim);
  const floor = new THREE.Mesh(
    new THREE.CircleGeometry(9, 32),
    new THREE.MeshStandardMaterial({ color: 0x1b2a20, roughness: 0.95 }),
  );
  floor.rotation.x = -Math.PI / 2;
  sc.add(floor);
  const cam = new THREE.PerspectiveCamera(30, 540 / 340, 0.1, 60);
  cam.position.set(5.1, 2.15, 5.4);
  cam.lookAt(0, 0.72, 0);
  const shadow = new THREE.Mesh(
    new THREE.CircleGeometry(2.6, 28),
    new THREE.MeshBasicMaterial({ color: 0x06100a, transparent: true, opacity: 0.5 }),
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.01;
  shadow.scale.set(1.35, 1, 1);
  sc.add(shadow);

  const out = {};
  for (const v of VEHICLES) {
    const model = createVehicleModel(v.id);
    model.root.rotation.y = 0.62;
    sc.add(model.root);
    r.render(sc, cam);
    out[v.id] = r.domElement.toDataURL('image/jpeg', 0.85);
    sc.remove(model.root);
    model.root.traverse((o) => { if (o.isMesh) o.geometry.dispose(); });
  }
  r.dispose();
  return out;
}

function renderGarage() {
  if (!previewCache) {
    try {
      previewCache = buildPreviews();
    } catch {
      previewCache = {};
    }
    // The Blender models arrive after the procedural stand-ins, so re-render the
    // thumbnails once they are in, otherwise the garage shows the blocky trucks.
    preloadVehicleModels().then(() => {
      try {
        previewCache = buildPreviews();
      } catch {
        return;
      }
      if (mode === 'garage') renderGarage();
    });
  }
  ui.garageList.textContent = '';
  for (const v of VEHICLES) {
    const owned = save.owned.includes(v.id);
    const selected = save.selected === v.id;
    const card = document.createElement('article');
    card.className = `car-card${selected ? ' is-selected' : ''}`;

    const img = document.createElement('img');
    if (previewCache[v.id]) img.src = previewCache[v.id];
    img.alt = `${v.name} in the garage`;
    card.appendChild(img);

    const title = document.createElement('h3');
    title.textContent = v.name;
    card.appendChild(title);

    const spec = document.createElement('p');
    spec.className = 'spec';
    spec.textContent = v.blurb;
    card.appendChild(spec);

    const bars = document.createElement('div');
    bars.className = 'car-bars';
    const rows = [
      ['Speed', v.stats.speed],
      ['Grip', v.stats.grip],
      ['Climb', v.stats.climb],
    ];
    for (const [label, value] of rows) {
      const row = document.createElement('div');
      row.className = 'car-bar';
      const name = document.createElement('span');
      name.textContent = label;
      const bar = document.createElement('i');
      const fill = document.createElement('b');
      fill.style.width = `${Math.round(value * 100)}%`;
      bar.appendChild(fill);
      row.append(name, bar);
      bars.appendChild(row);
    }
    card.appendChild(bars);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `btn${selected ? '' : owned ? ' primary' : ''}`;
    if (selected) {
      btn.textContent = 'Selected';
      btn.disabled = true;
    } else if (owned) {
      btn.textContent = 'Drive this';
    } else {
      btn.textContent = `${v.price} coins to unlock`;
      btn.disabled = save.coins < v.price;
    }
    btn.addEventListener('click', () => handleGarageAction(v, owned));
    card.appendChild(btn);
    ui.garageList.appendChild(card);
  }
}

function handleGarageAction(v, owned) {
  if (owned) {
    save.selected = v.id;
    persist();
    sound.buy();
    spawnVehicle(v.id, world.spawn);
    toast(`${v.name} ready at the trailhead`);
    renderGarage();
    populateMenu();
    finishGarageSwap();
    return;
  }
  if (save.coins < v.price) {
    toast('Not enough coins yet');
    return;
  }
  save.coins -= v.price;
  save.owned.push(v.id);
  save.selected = v.id;
  persist();
  sound.buy();
  spawnVehicle(v.id, world.spawn);
  toast(`${v.name} unlocked`);
  renderGarage();
  populateMenu();
  finishGarageSwap();
}

function finishGarageSwap() {
  if (garageReturn === 'paused') {
    hideScreens();
    ui.pause.hidden = false;
    ui.hud.hidden = false;
    mode = 'paused';
  }
}

/* ------------------------------------------------------------------ */
/*  Gameplay                                                           */
/* ------------------------------------------------------------------ */

function formatTime(seconds) {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '—';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  const ms = Math.floor((seconds % 1) * 10);
  return `${m}:${String(s).padStart(2, '0')}.${ms}`;
}

function toast(text, accent = true) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.innerHTML = accent ? text : text;
  ui.toasts.appendChild(el);
  activeToasts.push({ el, born: performance.now() });
  if (activeToasts.length > 4) {
    const old = activeToasts.shift();
    old.el.remove();
  }
}

function collectCoin(coin) {
  coin.collected = true;
  coin.mesh.visible = false;
  collected.add(coin.id);
  save.collected = Array.from(collected);
  save.coins += 25;
  sessionCoins += 25;
  boostFuel = Math.min(1, boostFuel + 0.22);
  sound.coin();
  toast('<b>+25</b> coins');
  persist();
}

function discover(landmark) {
  if (discovered.has(landmark.id)) return;
  discovered.add(landmark.id);
  save.discovered = Array.from(discovered);
  save.coins += 120;
  sessionCoins += 120;
  sound.checkpoint();
  toast(`Discovered <b>${landmark.name}</b> +120`);
  persist();
}

function hitCheckpoint(cp) {
  if (challengeDone) return;
  if (cp.id !== nextCp) return;
  if (nextCp === 0) runStart = performance.now();
  nextCp++;
  save.coins += 60;
  sessionCoins += 60;
  sound.checkpoint();
  if (nextCp >= world.checkpoints.length) {
    challengeDone = true;
    runTime = (performance.now() - runStart) / 1000;
    const bonus = 400;
    save.coins += bonus;
    sessionCoins += bonus;
    if (save.bestRun === null || runTime < save.bestRun) {
      save.bestRun = runTime;
      toast(`<b>Trail cleared</b> ${formatTime(runTime)} · new best!`);
    } else {
      toast(`<b>Trail cleared</b> ${formatTime(runTime)} · +${bonus}`);
    }
  } else {
    toast(`Checkpoint ${cp.number} · +60`);
  }
  persist();
}

function updateGameplay(dt) {
  const p = vehicle.position;

  // Deep water recovery: don't let the truck drive around on the lake bed.
  if (p.y < world.waterY - 0.35) {
    resetVehicle();
    toast('Pulled back onto the trail');
    return;
  }

  // Short jump: falling into the river gap resets the truck. The terrain mesh
  // is too coarse to guarantee a clean drop to the water here.
  if (world.jump) {
    const dj = Math.hypot(p.x - world.jump.x, p.z - world.jump.z);
    if (dj < 11 && p.y < world.jump.y - 2.2) {
      const start = world.jump.start;
      vehicle.respawn(start.x, start.y, start.z, start.yaw);
      snapCameraToChase();
      toast('Short jump — line up and hit it faster');
      return;
    }
  }

  // Coins
  for (const coin of world.coins) {
    if (coin.collected) continue;
    const dx = coin.x - p.x;
    const dy = coin.y - p.y;
    const dz = coin.z - p.z;
    if (dx * dx + dz * dz < 8.2 && Math.abs(dy) < 2.6) collectCoin(coin);
    coin.mesh.rotation.y += dt * 1.7;
    coin.mesh.position.y = coin.y + Math.sin(performance.now() / 500 + coin.id) * 0.12;
  }

  // Checkpoints
  for (const cp of world.checkpoints) {
    const dx = cp.x - p.x;
    const dz = cp.z - p.z;
    if (dx * dx + dz * dz < 90 && Math.abs(cp.y - p.y) < 7) hitCheckpoint(cp);
  }

  // Landmarks
  for (const lm of world.landmarks) {
    if (discovered.has(lm.id)) continue;
    const dx = lm.x - p.x;
    const dz = lm.z - p.z;
    if (dx * dx + dz * dz < 1150) discover(lm);
  }

  // Run timer
  if (runStart && !challengeDone) runTime = (performance.now() - runStart) / 1000;

  // Trip + total distance
  const odo = vehicle.distance;
  if (odo > lastOdo) {
    const delta = odo - lastOdo;
    trip += delta;
    save.totalDistance += delta;
    lastOdo = odo;
  }

  // Big air: pay out once the truck is back on its wheels.
  if (vehicle.wheelContact >= 2) {
    if (airTime > 0.55) {
      const award = Math.round(Math.min(260, airTime * 90));
      save.coins += award;
      sessionCoins += award;
      sound.coin();
      toast(`<b>Big air</b> ${airTime.toFixed(1)}s · +${award}`);
      persist();
    }
    airTime = 0;
  } else if (vehicle.speedKmh > 18) {
    airTime += dt;
  }

  // Truck rolling over for a while: put it back on its wheels.
  if (vehicle.rolloverTime > 2.2) {
    vehicle.reset();
    snapCameraToChase();
    nextCp = Math.max(0, nextCp - 1);
    toast('Truck recovered');
  }

  // Damage smokes: a bent truck starts to cook, a wrecked one pours it out.
  if (vehicle.damage > 0.32) {
    smokeTimer -= dt;
    if (smokeTimer <= 0) {
      smokeTimer = vehicle.wrecked ? 0.05 : 0.1 + (1 - vehicle.damage) * 0.55;
      const off = new THREE.Vector3(0, 0.62, getVehicleSpec(save.selected).body.l / 2 - 0.6)
        .applyQuaternion(vehicle.body.rotation());
      const p = vehicle.position;
      const part = smoke.parts[smoke.cursor++ % smoke.parts.length];
      part.x = p.x + off.x;
      part.y = p.y + off.y;
      part.z = p.z + off.z;
      part.vx = (Math.random() - 0.5) * 0.8;
      part.vy = 0.8 + Math.random() * 0.9;
      part.vz = (Math.random() - 0.5) * 0.8;
      part.life = part.max = 1.4 + Math.random() * 1.2;
    }
  }

  // Dust from the rear wheels
  updateDust(dt);
  updateBursts(dt);

  // Marker over the next gate
  if (!challengeDone && nextCp < world.checkpoints.length) {
    const cp = world.checkpoints[nextCp];
    cpMarker.visible = true;
    cpMarker.position.set(cp.x, cp.y + 8.6 + Math.sin(performance.now() / 520) * 0.35, cp.z);
    cpMarker.rotation.y += dt * 1.2;
  } else {
    cpMarker.visible = false;
  }

  const now = performance.now();
  if (now - lastSaveAt > 8000) {
    persist();
    lastSaveAt = now;
  }
}

function updateDust(dt) {
  if (!dust) return;
  const p = vehicle.position;
  const speed = vehicle.speedKmh;
  const surface = vehicle.surface;
  dust.points.material.opacity = boosting ? 0.34 : 0.2;
  dust.timer += dt;
  if (speed > 14 && surface !== 'mud' && dust.timer > 0.055) {
    dust.timer = 0;
    const behind = new THREE.Vector3(0, 0, -1).applyQuaternion(vehicle.body.rotation());
    for (const side of [-1, 1]) {
      const part = dust.parts[dust.cursor++ % dust.parts.length];
      part.x = p.x + behind.x * 1.8 + side * 0.95;
      part.z = p.z + behind.z * 1.8 + side * 0.95;
      part.y = p.y - 0.55;
      part.life = 0.7;
      part.max = 0.7;
      part.vx = (Math.random() - 0.5) * 1.6;
      part.vy = 0.5 + Math.random() * 0.9;
      part.vz = (Math.random() - 0.5) * 1.6;
    }
  }
  const positions = dust.points.geometry.attributes.position.array;
  dust.parts.forEach((part, i) => {
    if (part.life > 0) {
      part.life -= dt;
      part.x += part.vx * dt;
      part.y += part.vy * dt;
      part.z += part.vz * dt;
      part.vy -= 1.2 * dt;
      positions[i * 3] = part.x;
      positions[i * 3 + 1] = part.life > 0 ? part.y : -999;
      positions[i * 3 + 2] = part.z;
    } else {
      positions[i * 3 + 1] = -999;
    }
  });
  dust.points.geometry.attributes.position.needsUpdate = true;
}

function soundEngineStart() {
  if (!sound.ready) return;
}

/* ------------------------------------------------------------------ */
/*  HUD                                                                */
/* ------------------------------------------------------------------ */

let hudTimer = 0;
let mapBg = null;
let forestAssets = null;

function updateHud(force = false) {
  if (!vehicle) return;
  const speed = Math.round(vehicle.speedKmh);
  ui.speed.textContent = String(speed);
  ui.gear.textContent = vehicle.gear;
  if (ui.boostFill) {
    ui.boostFill.style.width = `${Math.round(boostFuel * 100)}%`;
    ui.boostRow.classList.toggle('is-hot', boosting);
  }
  const max = getVehicleSpec(save.selected).maxSpeed * 3.6 * 1.08;
  const ratio = Math.min(1, speed / max);
  ui.gaugeFill.setAttribute('stroke-dashoffset', String(245 * (1 - ratio)));
  ui.coins.textContent = save.coins.toLocaleString();
  ui.distance.textContent = `${Math.round(trip)} m`;
  if (ui.hullFill) {
    const hull = Math.max(0, 1 - vehicle.damage);
    ui.hullFill.style.width = `${Math.round(hull * 100)}%`;
    ui.hullRow?.classList.toggle('is-hurt', hull < 0.55 && hull > 0);
    ui.hullRow?.classList.toggle('is-wrecked', hull <= 0.001);
  }

  if (nextCp >= world.checkpoints.length) {
    ui.cpKicker.textContent = 'Trail cleared';
    ui.cpMain.textContent = formatTime(save.bestRun);
    ui.cpSub.textContent = 'Best run · all five checkpoints';
  } else {
    const cp = world.checkpoints[nextCp];
    const dx = cp.x - vehicle.position.x;
    const dz = cp.z - vehicle.position.z;
    const dist = Math.round(Math.hypot(dx, dz));
    ui.cpKicker.textContent = nextCp === 0 ? 'Next checkpoint' : `Checkpoint ${nextCp} of 5`;
    ui.cpMain.textContent = cp ? `${dist} m to CP ${cp.number}` : 'Find the trail';
    ui.cpSub.textContent = challengeDone
      ? ''
      : runStart
        ? formatTime(runTime)
        : `${world.checkpoints.length} gates · follow the amber marker`;
  }
  void force;
}

function drawMinimap() {
  if (!world) return;
  const ctx = ui.minimap.getContext('2d');
  const W = ui.minimap.width;
  const H = ui.minimap.height;
  if (!mapBg) {
    mapBg = document.createElement('canvas');
    mapBg.width = W;
    mapBg.height = H;
    const mctx = mapBg.getContext('2d');
    mctx.imageSmoothingEnabled = true;
    mctx.drawImage(world.minimap.canvas, 0, 0, W, H);
    // Subtle vignette
    const grad = mctx.createRadialGradient(W / 2, H / 2, W * 0.2, W / 2, H / 2, W * 0.75);
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(1, 'rgba(0,0,0,0.45)');
    mctx.fillStyle = grad;
    mctx.fillRect(0, 0, W, H);
  }
  ctx.clearRect(0, 0, W, H);
  ctx.drawImage(mapBg, 0, 0);

  const scale = W / world.minimap.range;
  const toX = (x) => (x + world.minimap.range / 2) * scale;
  const toY = (z) => (z + world.minimap.range / 2) * scale;

  // Coins
  ctx.fillStyle = '#e8b45a';
  for (const coin of world.coins) {
    if (coin.collected) continue;
    ctx.beginPath();
    ctx.arc(toX(coin.x), toY(coin.z), 2.1, 0, Math.PI * 2);
    ctx.fill();
  }

  // Landmarks
  for (const lm of world.landmarks) {
    ctx.fillStyle = discovered.has(lm.id) ? '#8cbc68' : 'rgba(238,243,230,0.35)';
    ctx.beginPath();
    ctx.arc(toX(lm.x), toY(lm.z), 3.2, 0, Math.PI * 2);
    ctx.fill();
  }

  // Checkpoints
  world.checkpoints.forEach((cp, i) => {
    const done = i < nextCp || challengeDone;
    ctx.beginPath();
    ctx.arc(toX(cp.x), toY(cp.z), i === nextCp && !challengeDone ? 7 : 5, 0, Math.PI * 2);
    ctx.fillStyle = done ? 'rgba(140,188,104,0.85)' : i === nextCp ? '#e8b45a' : 'rgba(232,180,90,0.42)';
    ctx.fill();
    if (i === nextCp && !challengeDone) {
      ctx.strokeStyle = 'rgba(232,180,90,0.45)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(toX(cp.x), toY(cp.z), 12 + Math.sin(performance.now() / 300) * 3, 0, Math.PI * 2);
      ctx.stroke();
    }
  });

  // Ramps: small amber chevrons where the trail kicks up.
  ctx.fillStyle = 'rgba(232,180,90,0.75)';
  for (const r of world.ramps) {
    ctx.beginPath();
    ctx.moveTo(toX(r.x), toY(r.z) - 3.4);
    ctx.lineTo(toX(r.x) + 2.9, toY(r.z) + 2.6);
    ctx.lineTo(toX(r.x) - 2.9, toY(r.z) + 2.6);
    ctx.closePath();
    ctx.fill();
  }

  // The river jump: a gap in the trail with a ramp on each lip.
  const jump = world.jump;
  ctx.strokeStyle = 'rgba(238,243,230,0.6)';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(toX(jump.x) - 6, toY(jump.z) + 4);
  ctx.lineTo(toX(jump.x), toY(jump.z) - 5);
  ctx.lineTo(toX(jump.x) + 6, toY(jump.z) + 4);
  ctx.stroke();

  // Player arrow
  if (vehicle) {
    const p = vehicle.position;
    const f = vehicle.forwardVector;
    const angle = Math.atan2(f.x, f.z);
    ctx.save();
    ctx.translate(toX(p.x), toY(p.z));
    ctx.rotate(-angle + Math.PI);
    ctx.fillStyle = '#f4f0e2';
    ctx.strokeStyle = 'rgba(10,16,12,0.75)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, -7);
    ctx.lineTo(5, 5);
    ctx.lineTo(0, 2.4);
    ctx.lineTo(-5, 5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  const prune = performance.now();
  activeToasts = activeToasts.filter((t) => {
    if (prune - t.born > 2800) {
      t.el.remove();
      return false;
    }
    return true;
  });
}

/* ------------------------------------------------------------------ */
/*  Main loop                                                          */
/* ------------------------------------------------------------------ */

let hudAccum = 0;
let frameNo = 0;

// Adaptive resolution: if the frame budget is blown, render fewer pixels rather
// than dropping frames. Climbs back up when there is headroom.
let renderScale = 1;
let perfAccum = 0;
let perfFrames = 0;
function adaptResolution(dt) {
  if (!renderer || save.settings.quality !== 'high' || dt <= 0 || dt > 0.5) return;
  perfAccum += dt;
  perfFrames++;
  if (perfAccum < 1.2 || perfFrames < 20) return;
  const avg = perfAccum / perfFrames;
  perfAccum = 0;
  perfFrames = 0;
  const before = renderScale;
  if (avg > 0.022 && renderScale > 0.6) renderScale = Math.max(0.6, renderScale - 0.1);
  else if (avg < 0.015 && renderScale < 1) renderScale = Math.min(1, renderScale + 0.05);
  if (renderScale === before) return;
  const base = Math.min(window.devicePixelRatio || 1, 1.5);
  renderer.setPixelRatio(base * renderScale);
}

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - clockLast) / 1000 || 0);
  clockLast = now;

  const simActive = mode === 'playing' || mode === 'menu';
  updateBoost(dt);
  if (simActive && vehicle) {
    accumulator += dt;
    let steps = 0;
    while (accumulator >= STEP && steps < 6) {
      input = readInput();
      input.boost = boosting;
      vehicle.update(STEP, mode === 'playing' ? input : { throttle: 0, steer: 0, handbrake: true });
      physics.step();
      const crash = vehicle.postStep();
      if (crash && mode === 'playing') handleCrash(crash);
      accumulator -= STEP;
      steps++;
    }
    if (steps === 6) accumulator = 0;
    vehicle.syncVisuals(dt);

    if (mode === 'playing') {
      updateGameplay(dt);
      sound.update(true, vehicle.speedKmh, input.throttle, vehicle.surface, getVehicleSpec(save.selected).maxSpeed, boosting);
    } else {
      sound.update(false, 0, 0, 'dirt', 20);
      if (vehicle.distance > 0.5) vehicle.distance = 0;
    }
  } else {
    sound.update(false, 0, 0, 'dirt', 20);
  }

  // Camera
  if (mode === 'menu') updateMenuCamera(dt);
  else if (camMode === 2 && mode === 'playing') updateChaseCamera(dt);
  else if (mode === 'playing') updateChaseCamera(dt);
  else if (vehicle && (mode === 'paused' || mode === 'garage' || mode === 'settings')) {
    // hold the last camera, but ease the FOV back
    camera.fov += (58 - camera.fov) * Math.min(1, dt * 2);
    camera.updateProjectionMatrix();
  }

  // A soft presentation light keeps the truck readable behind the menu.
  if (menuFill && vehicle) {
    const menuOn = mode === 'menu' || mode === 'garage' || mode === 'settings';
    menuFill.intensity += ((menuOn ? 1.1 : 0) - menuFill.intensity) * Math.min(1, dt * 4);
    menuFill.position.copy(camera.position).add(new THREE.Vector3(0, 3, 0));
    menuFill.target.position.copy(vehicle.position);
    menuFill.target.updateMatrixWorld();
  }

  // Sun follows the truck for crisp shadows under it.
  if (vehicle) {
    const p = vehicle.position;
    env.sun.position.set(p.x - 95, p.y + 100, p.z + 70);
    env.sun.target.position.set(p.x, p.y, p.z);
    env.sun.target.updateMatrixWorld();
  }

  if (clouds) clouds.rotation.y += dt * 0.0015;

  hudAccum += dt;
  if (mode === 'playing') {
    updateHud();
    drawMinimap();
    if (world.water) {
      world.water.material.normalMap.offset.x += dt * 0.006;
      world.water.material.normalMap.offset.y += dt * 0.004;
    }
  } else if (hudAccum > 0.2) {
    hudAccum = 0;
    if (mode === 'menu' || mode === 'garage') {
      if (vehicle) {
        const p = vehicle.position;
        env.sun.position.set(p.x - 95, p.y + 100, p.z + 70);
        env.sun.target.position.set(p.x, p.y, p.z);
        env.sun.target.updateMatrixWorld();
      }
    }
  }

  if (renderer && scene && camera) {
    updateWind(now / 1000);
    world?.cull?.(camera.position);
    // The sun and truck both move, but a shadow map that is a frame old is
    // invisible at speed, so it is refreshed every other frame.
    if (renderer.shadowMap.enabled) {
      renderer.shadowMap.autoUpdate = false;
      renderer.shadowMap.needsUpdate = (frameNo++ & 1) === 0;
    }
    renderer.render(scene, camera);
    adaptResolution(dt);
  }
}

init().catch((err) => {
  console.error(err);
  setBoot('Could not start the game.', 100);
  ui.bootText.textContent = 'WebGL or WebAssembly is unavailable in this browser.';
  ui.bootBar.style.background = '#e3785f';
  const detail = document.createElement('p');
  detail.style.maxWidth = '460px';
  detail.style.textAlign = 'center';
  detail.style.color = '#a4b0a1';
  detail.style.fontSize = '0.72rem';
  const reload = document.createElement('button');
  reload.textContent = 'Reload';
  reload.className = 'btn';
  reload.style.marginTop = '12px';
  reload.addEventListener('click', () => window.location.reload());
  detail.textContent = String(err && err.message ? err.message : err);
  ui.boot.appendChild(detail);
  ui.boot.appendChild(reload);
});

// Keep a stable reference for tuning from the console during development.
window.__offroad = {
  get vehicle() { return vehicle; },
  get world() { return world; },
  get mode() { return mode; },
  get physics() { return physics; },
  get renderer() { return renderer; },
  get scene() { return scene; },
  get save() { return save; },
  get camera() { return camera; },
  start: startGame,
  newMap,
  get seed() { return world?.seed; },
  pause: pauseGame,
  setMode: (m) => { mode = m; },
  snapCamera: snapCameraToChase,
  menuCamera: snapCameraToMenu,
  view: (x, y, z, tx, ty, tz) => {
    mode = 'paused';
    camera.position.set(x, y, z);
    camera.lookAt(tx, ty, tz);
    camera.fov = 55;
    camera.updateProjectionMatrix();
  },
};
