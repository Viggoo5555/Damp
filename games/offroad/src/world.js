import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/BufferGeometryUtils.js';

/**
 * Procedural world: terrain, water, road, props and static colliders.
 * One seeded map, built once at load. Nothing here is loaded from disk.
 */

export const WORLD = {
  size: 1400,
  segments: 200,
  waterY: 0,
  fogColor: 0xbfcbc4,
};

const HALF = WORLD.size / 2;
const ROAD_SAMPLES = 220;
const ROAD_HALF = 4.4;
// Nothing solid may stand closer to the trail centre-line than this.
const ROAD_CLEAR = ROAD_HALF + 3.4;
const LAKE = { x: -128, z: -158, r: 96 };

/* ------------------------------ noise ------------------------------ */

function hash2(x, y) {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function vnoise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi);
  const b = hash2(xi + 1, yi);
  const c = hash2(xi, yi + 1);
  const d = hash2(xi + 1, yi + 1);
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}

function fbm(x, y, octaves = 4) {
  let sum = 0, amp = 0.5, freq = 1, norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += vnoise(x * freq, y * freq) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return sum / norm;
}

function smoothstep(edge0, edge1, x) {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

const lerp = THREE.MathUtils.lerp;

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* --------------------------- road + river --------------------------- */

const roadPoints = [];
for (let i = 0; i < ROAD_SAMPLES; i++) {
  const a = (i / ROAD_SAMPLES) * Math.PI * 2;
  const r = 243 + 52 * Math.sin(3 * a + 0.7) + 24 * Math.cos(5 * a + 1.4) + 26 * Math.sin(2 * a - 0.5);
  roadPoints.push(new THREE.Vector2(Math.cos(a) * r, Math.sin(a) * r));
}

const BRIDGE_INDEX = 55;
const bridgePos = new THREE.Vector2(roadPoints[BRIDGE_INDEX].x, roadPoints[BRIDGE_INDEX].y);
const bridgeTangent = new THREE.Vector2().subVectors(
  roadPoints[(BRIDGE_INDEX + 1) % ROAD_SAMPLES],
  roadPoints[(BRIDGE_INDEX - 1 + ROAD_SAMPLES) % ROAD_SAMPLES],
).normalize();

// The deck is a straight slab, so pull the trail straight across it. With the
// road's natural curvature in place the driving line walked off the side of the
// bridge and into the gorge; ±3 samples are dead straight, then it eases back.
{
  for (let k = -11; k <= 11; k++) {
    const i = (BRIDGE_INDEX + k + ROAD_SAMPLES) % ROAD_SAMPLES;
    const p = roadPoints[i];
    const s = (p.x - bridgePos.x) * bridgeTangent.x + (p.y - bridgePos.y) * bridgeTangent.y;
    const tx = bridgePos.x + bridgeTangent.x * s;
    const tz = bridgePos.y + bridgeTangent.y * s;
    const a = Math.abs(k);
    const w = a <= 3 ? 1 : Math.max(0, 1 - (a - 3) / 8);
    roadPoints[i] = new THREE.Vector2(lerp(p.x, tx, w), lerp(p.y, tz, w));
  }
}

// River: lake -> bridge crossing -> off the map.
const riverPoints = [];
{
  const lakeEdge = new THREE.Vector2(LAKE.x + 68, LAKE.z + 46);
  const p0 = new THREE.Vector2(LAKE.x + 20, LAKE.z + 30);
  const p1 = new THREE.Vector2(-40, -60);
  const p2 = new THREE.Vector2(40, 30);
  const mid = bridgePos.clone();
  for (let i = 0; i <= 14; i++) {
    const t = i / 14;
    const a = p0.clone().lerp(p1, t).lerp(p2, t * 0.6);
    riverPoints.push(a);
  }
  riverPoints.push(mid.clone());
  const out = bridgePos.clone().normalize();
  for (let i = 1; i <= 8; i++) {
    const t = i / 8;
    const p = bridgePos.clone().addScaledVector(out, t * 420);
    p.x += Math.sin(t * 5 + 1) * 28;
    p.y += Math.cos(t * 4) * 22;
    riverPoints.push(p);
  }
  void lakeEdge;
}

function riverDistance(x, z) {
  let best = 1e9;
  for (let i = 0; i < riverPoints.length - 1; i++) {
    const a = riverPoints[i], b = riverPoints[i + 1];
    const dx = b.x - a.x, dz = b.y - a.y;
    const len2 = dx * dx + dz * dz;
    let t = 0;
    if (len2 > 0) t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.y) * dz) / len2));
    const px = a.x + dx * t, pz = a.y + dz * t;
    const d = (x - px) * (x - px) + (z - pz) * (z - pz);
    if (d < best) best = d;
  }
  return Math.sqrt(best);
}

function lakeRadiusAt(x, z) {
  const a = Math.atan2(z - LAKE.z, x - LAKE.x);
  return LAKE.r * (1 + 0.15 * Math.sin(3 * a + 0.7) + 0.075 * Math.sin(5 * a - 1.2) + 0.05 * Math.sin(8 * a + 2.1));
}

/* -------------------------- height function ------------------------- */

function baseHeight(x, z) {
  let h = 6.5 + fbm(x * 0.0022 + 11.3, z * 0.0022 - 4.7, 4) * 23;
  h += fbm(x * 0.0075 - 3.1, z * 0.0075 + 8.2, 3) * 4.2;

  const d = Math.hypot(x, z);
  const rim = smoothstep(320, 640, d);
  const ridges = Math.pow(1 - Math.abs(2 * fbm(x * 0.0032 + 21.7, z * 0.0032 - 7.3, 4) - 1), 1.7);
  h += rim * rim * (70 + 165 * ridges + 85 * fbm(x * 0.0017 + 9.2, z * 0.0017 - 4.1, 4));

  const dl = Math.hypot(x - LAKE.x, z - LAKE.z);
  const lr = lakeRadiusAt(x, z);
  h -= 19 * (1 - smoothstep(lr * 0.36, lr * 1.13, dl));

  const dr = riverDistance(x, z);
  h -= 15 * Math.exp(-(dr * dr) / (2 * 7.5 * 7.5));

  return h;
}

// Pre-compute a smooth height and frame for each road sample.
const roadH = [];
const roadFrames = [];
for (let i = 0; i < ROAD_SAMPLES; i++) {
  const p = roadPoints[i];
  roadH.push(baseHeight(p.x, p.y));
}
// circular smoothing so the road grade is gentle
for (let pass = 0; pass < 3; pass++) {
  const copy = roadH.slice();
  for (let i = 0; i < ROAD_SAMPLES; i++) {
    let sum = 0;
    for (let k = -3; k <= 3; k++) sum += copy[(i + k + ROAD_SAMPLES) % ROAD_SAMPLES];
    roadH[i] = sum / 7;
  }
}
// The bridge is one flat slab, so the road has to be level across it and ramp
// back to the banks either side. Leaving the grade in place put a wall at the
// bridge mouth and the trucks launched themselves into the gorge.
{
  const idx = (k) => (BRIDGE_INDEX + k + ROAD_SAMPLES) % ROAD_SAMPLES;
  // Sit the deck on the average of the two banks: the raw sample at the span
  // sits down in the gorge the river carved.
  const deckY = (roadH[idx(-6)] + roadH[idx(6)]) / 2;
  for (let k = -4; k <= 4; k++) roadH[idx(k)] = deckY;
  for (let k = 5; k <= 12; k++) {
    const t = (k - 4) / 8;
    roadH[idx(k)] = lerp(deckY, roadH[idx(k)], t);
    roadH[idx(-k)] = lerp(deckY, roadH[idx(-k)], t);
  }
}
for (let i = 0; i < ROAD_SAMPLES; i++) {
  const p = roadPoints[i];
  const next = roadPoints[(i + 1) % ROAD_SAMPLES];
  const prev = roadPoints[(i - 1 + ROAD_SAMPLES) % ROAD_SAMPLES];
  const tangent = new THREE.Vector2(next.x - prev.x, next.y - prev.y).normalize();
  roadFrames.push({ x: p.x, z: p.y, y: roadH[i], tx: tangent.x, tz: tangent.y });
}

// Spatial hash so heightAt() is cheap.
const roadGrid = new Map();
const GRID_CELL = 24;
const gridKey = (cx, cz) => `${cx},${cz}`;
for (let i = 0; i < roadFrames.length; i++) {
  const f = roadFrames[i];
  const cx = Math.floor(f.x / GRID_CELL);
  const cz = Math.floor(f.z / GRID_CELL);
  for (let ox = -1; ox <= 1; ox++) {
    for (let oz = -1; oz <= 1; oz++) {
      const k = gridKey(cx + ox, cz + oz);
      let list = roadGrid.get(k);
      if (!list) { list = []; roadGrid.set(k, list); }
      list.push(i);
    }
  }
}

function nearestRoad(x, z) {
  const k = gridKey(Math.floor(x / GRID_CELL), Math.floor(z / GRID_CELL));
  const list = roadGrid.get(k);
  let best = 1e9, bestI = -1;
  if (list) {
    for (let n = 0; n < list.length; n++) {
      const f = roadFrames[list[n]];
      const d = (x - f.x) * (x - f.x) + (z - f.z) * (z - f.z);
      if (d < best) { best = d; bestI = list[n]; }
    }
  } else {
    for (let i = 0; i < roadFrames.length; i += 2) {
      const f = roadFrames[i];
      const d = (x - f.x) * (x - f.x) + (z - f.z) * (z - f.z);
      if (d < best) { best = d; bestI = i; }
    }
  }
  return { d: Math.sqrt(best), i: bestI, frame: bestI >= 0 ? roadFrames[bestI] : null };
}

function heightAt(x, z) {
  let h = baseHeight(x, z);

  const near = nearestRoad(x, z);
  if (near.frame) {
    // Flatten the whole driving surface to the road height, then blend out
    // across the shoulders. Anything less leaves the terrain poking through
    // the ribbon and the tyres ride a washboard.
    const w = 1 - smoothstep(ROAD_HALF + 0.6, ROAD_HALF + 10, near.d);
    h = lerp(h, near.frame.y, w);
  }

  // A short, steep gorge under the wooden bridge.
  const dBridge = Math.hypot(x - bridgePos.x, z - bridgePos.y);
  const gorge = 1 - smoothstep(11, 19, dBridge);
  if (gorge > 0) h -= gorge * 15;

  // Start clearing
  const spawn = roadFrames[0];
  const ds = Math.hypot(x - spawn.x, z - spawn.z);
  if (ds < 30) {
    const w = 1 - smoothstep(16, 30, ds);
    h = lerp(h, roadH[0], w * 0.85);
  }
  return h;
}

export function surfaceAt(x, z) {
  const near = nearestRoad(x, z);
  if (near.d < ROAD_HALF + 1.2) return 'dirt';
  const h = heightAt(x, z);
  if (h < WORLD.waterY + 1.4) return 'mud';
  if (near.d < 13) return 'gravel';
  return 'grass';
}

/* --------------------------- textures --------------------------- */

function canvasTexture(size, draw, repeat = 1, isColor = true) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  draw(ctx, size);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeat);
  tex.anisotropy = 4;
  if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeGroundTexture() {
  return canvasTexture(512, (ctx, s) => {
    const rand = mulberry32(9);
    ctx.fillStyle = '#cfc9b8';
    ctx.fillRect(0, 0, s, s);
    for (let i = 0; i < 9000; i++) {
      const x = rand() * s, y = rand() * s;
      const a = 0.035 + rand() * 0.14;
      const dark = rand() > 0.45;
      ctx.fillStyle = dark ? `rgba(58,52,40,${a})` : `rgba(255,250,232,${a})`;
      const r = 0.6 + rand() * 2.4;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    for (let i = 0; i < 90; i++) {
      ctx.fillStyle = `rgba(64,58,44,${0.02 + rand() * 0.05})`;
      ctx.beginPath();
      ctx.ellipse(rand() * s, rand() * s, 8 + rand() * 38, 5 + rand() * 24, rand() * 3.14, 0, Math.PI * 2);
      ctx.fill();
    }
  }, 110);
}

function makeDirtTexture() {
  return canvasTexture(256, (ctx, s) => {
    const rand = mulberry32(31);
    ctx.fillStyle = '#c8b391';
    ctx.fillRect(0, 0, s, s);
    for (let i = 0; i < 5200; i++) {
      const a = 0.05 + rand() * 0.2;
      ctx.fillStyle = rand() > 0.5 ? `rgba(78,60,40,${a})` : `rgba(238,224,196,${a})`;
      ctx.fillRect(rand() * s, rand() * s, 1 + rand() * 3, 1 + rand() * 2);
    }
    for (let i = 0; i < 70; i++) {
      ctx.strokeStyle = `rgba(84,66,46,${0.05 + rand() * 0.1})`;
      ctx.lineWidth = 1 + rand() * 2;
      ctx.beginPath();
      const x = rand() * s, y = rand() * s;
      ctx.moveTo(x, y);
      ctx.bezierCurveTo(x + rand() * 30, y + rand() * 10, x + rand() * 40, y + rand() * 22, x + rand() * 60, y + rand() * 10);
      ctx.stroke();
    }
  }, 1);
}

function makeNormalTexture() {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  const h = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      h[y * size + x] = fbm(x * 0.09, y * 0.09, 3);
    }
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const l = h[y * size + ((x - 1 + size) % size)];
      const r = h[y * size + ((x + 1) % size)];
      const u = h[((y - 1 + size) % size) * size + x];
      const d = h[((y + 1) % size) * size + x];
      const nx = (l - r) * 2.2, ny = (u - d) * 2.2;
      const nz = 1;
      const len = Math.hypot(nx, ny, nz);
      const i = (y * size + x) * 4;
      img.data[i] = ((nx / len) * 0.5 + 0.5) * 255;
      img.data[i + 1] = ((ny / len) * 0.5 + 0.5) * 255;
      img.data[i + 2] = ((nz / len) * 0.5 + 0.5) * 255;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(60, 60);
  return tex;
}

/* ------------------- Poly Haven ground textures -------------------- */
// CC0 textures from polyhaven.com, shipped with the game: no runtime fetch.
const TEX_BASE = 'assets/textures/';

function applyPhotoMap(material, diffuse, normal, repeatX, repeatY, lift = 0) {
  const loader = new THREE.TextureLoader();
  loader.load(TEX_BASE + diffuse, (img) => {
    let tex = img;
    if (lift > 0) {
      // Photographic ground is darker than the hand-painted canvas it replaces;
      // a screen lift keeps the vertex-colour tint readable in the fog.
      const c = document.createElement('canvas');
      c.width = img.image.width;
      c.height = img.image.height;
      const ctx = c.getContext('2d');
      ctx.drawImage(img.image, 0, 0);
      ctx.globalCompositeOperation = 'screen';
      ctx.fillStyle = `rgb(${lift},${lift},${lift})`;
      ctx.fillRect(0, 0, c.width, c.height);
      tex = new THREE.CanvasTexture(c);
    }
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeatX, repeatY);
    tex.anisotropy = 8;
    tex.colorSpace = THREE.SRGBColorSpace;
    material.map = tex;
    material.needsUpdate = true;
  }, undefined, () => {});
  if (normal) {
    loader.load(TEX_BASE + normal, (tex) => {
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(repeatX, repeatY);
      tex.anisotropy = 8;
      material.normalMap = tex;
      material.normalScale.set(0.5, 0.5);
      material.needsUpdate = true;
    }, undefined, () => {});
  }
}

/* --------------------------- environment --------------------------- */

export function setupEnvironment(scene, renderer) {
  scene.background = new THREE.Color(0x9db4b8);
  scene.fog = new THREE.FogExp2(WORLD.fogColor, 0.0014);

  const hemi = new THREE.HemisphereLight(0xd3e4ee, 0x5a4c34, 0.86);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xffdcae, 3.4);
  sun.position.set(-150, 190, 110);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.near = 10;
  sun.shadow.camera.far = 420;
  sun.shadow.camera.left = -48;
  sun.shadow.camera.right = 48;
  sun.shadow.camera.top = 48;
  sun.shadow.camera.bottom = -48;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.25;
  sun.shadow.camera.updateProjectionMatrix();
  scene.add(sun);
  scene.add(sun.target);

  const fill = new THREE.DirectionalLight(0x9fc3d8, 0.35);
  fill.position.set(140, 90, -160);
  scene.add(fill);

  // Sky dome with a warm horizon and a soft sun bloom.
  const skyGeo = new THREE.SphereGeometry(1180, 32, 20);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      zenith: { value: new THREE.Color(0x6a92b0) },
      horizon: { value: new THREE.Color(0xf3dfc3) },
      sunDir: { value: new THREE.Vector3(-0.52, 0.5, 0.42).normalize() },
      sunColor: { value: new THREE.Color(0xfff1ce) },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vDir;
      uniform vec3 zenith, horizon, sunDir, sunColor;
      void main() {
        float h = clamp(vDir.y * 1.25 + 0.06, 0.0, 1.0);
        vec3 col = mix(horizon, zenith, pow(h, 0.62));
        float sun = max(dot(normalize(vDir), sunDir), 0.0);
        col += sunColor * (pow(sun, 220.0) * 1.4 + pow(sun, 12.0) * 0.22);
        col = mix(col, horizon * 0.94, smoothstep(0.05, -0.15, vDir.y));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const sky = new THREE.Mesh(skyGeo, skyMat);
  sky.frustumCulled = false;
  scene.add(sky);

  return { sun, hemi, sky };
}

/* ----------------------------- helpers ----------------------------- */

const COLORS = {
  grassA: new THREE.Color(0x4e6f3a),
  grassB: new THREE.Color(0x658443),
  grassDry: new THREE.Color(0x8f8a51),
  dirt: new THREE.Color(0x8b6a45),
  gravel: new THREE.Color(0x9b886a),
  rock: new THREE.Color(0x767168),
  rockLight: new THREE.Color(0x968e80),
  sand: new THREE.Color(0xb9a87b),
  mud: new THREE.Color(0x554c3a),
  snow: new THREE.Color(0xe2e4dc),
};

function pineGeometry(variant = 0) {
  const parts = [];
  const trunkColor = new THREE.Color(0x584331);
  const greens = [0x2f5234, 0x38603a, 0x2a4a30, 0x3f6440];
  const trunk = new THREE.CylinderGeometry(0.16, 0.3, 3.2, 6);
  trunk.translate(0, 1.6, 0);
  parts.push(colorize(trunk, trunkColor));
  const layers = 5;
  const width = 1.28 + variant * 0.18;
  for (let i = 0; i < layers; i++) {
    const t = i / (layers - 1);
    const r = width * (1 - t * 0.78);
    const h = 3.0 - t * 0.6;
    const cone = new THREE.ConeGeometry(r, h, 7);
    cone.translate(0, 2.1 + i * 1.42, 0);
    parts.push(colorize(cone, new THREE.Color(greens[(variant + i) % greens.length])));
  }
  const geo = mergeGeometries(parts);
  geo.computeVertexNormals();
  return geo;
}

function colorize(geo, color) {
  const count = geo.attributes.position.count;
  const arr = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    arr[i * 3] = color.r;
    arr[i * 3 + 1] = color.g;
    arr[i * 3 + 2] = color.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

function rockGeometry(seed) {
  const geo = new THREE.IcosahedronGeometry(1, 1);
  const pos = geo.attributes.position;
  const rand = mulberry32(seed);
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    v.multiplyScalar(0.78 + rand() * 0.44);
    v.y *= 0.82;
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  return geo;
}

function grassGeometry() {
  const a = new THREE.PlaneGeometry(1.1, 0.85);
  a.translate(0, 0.42, 0);
  const b = a.clone();
  b.rotateY(Math.PI / 2);
  return mergeGeometries([a, b]);
}

function makeGrassTexture() {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 96;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 128, 96);
  const blades = 13;
  for (let i = 0; i < blades; i++) {
    const x = 12 + (i / (blades - 1)) * 104 + (i % 3) * 2;
    const lean = (i % 2 === 0 ? 1 : -1) * (6 + (i % 4) * 5);
    const tall = 48 + ((i * 37) % 42);
    const width = 5 + (i % 3) * 1.6;
    const g = ctx.createLinearGradient(0, 96, 0, 96 - tall);
    const dark = i % 3 === 0;
    g.addColorStop(0, dark ? '#3d5528' : '#4f6a31');
    g.addColorStop(1, dark ? '#7d9449' : '#a3b462');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(x - width, 96);
    ctx.quadraticCurveTo(x - width * 0.4 + lean * 0.4, 96 - tall * 0.55, x + lean, 96 - tall);
    ctx.quadraticCurveTo(x + width * 0.5 + lean * 0.4, 96 - tall * 0.5, x + width, 96);
    ctx.closePath();
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function makeSignTexture(text) {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 256;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#5b452c';
  ctx.fillRect(0, 0, 512, 256);
  ctx.strokeStyle = '#3f2f1d';
  ctx.lineWidth = 10;
  ctx.strokeRect(10, 10, 492, 236);
  ctx.fillStyle = '#efe4c8';
  ctx.font = '700 74px "Big Shoulders", Arial Narrow, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 256, 132);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function makeCheckpointTexture(n) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 128;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#1c2b21';
  ctx.fillRect(0, 0, 256, 128);
  ctx.fillStyle = '#e8b45a';
  ctx.fillRect(0, 0, 256, 14);
  ctx.fillRect(0, 114, 256, 14);
  ctx.fillStyle = '#f2ecdc';
  ctx.font = '800 74px "Big Shoulders", Arial Narrow, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(`CP ${n}`, 128, 68);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/* --------------------------- structures --------------------------- */

function buildCabin(seed) {
  const rand = mulberry32(seed);
  const g = new THREE.Group();
  const tile = new THREE.MeshStandardMaterial({ color: 0x8a7d67, roughness: 0.85 });
  const logMat = new THREE.MeshStandardMaterial({ color: 0x6a533a, roughness: 0.92 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0x4b4038, roughness: 0.9 });
  const doorMat = new THREE.MeshStandardMaterial({ color: 0x3a2c1f, roughness: 0.9 });

  const width = 7.2, depth = 5.4, wallH = 3.2;
  for (let i = 0; i < 8; i++) {
    const log = new THREE.Mesh(new THREE.BoxGeometry(width + 0.2, 0.36, depth + 0.2), logMat);
    log.position.y = 0.18 + i * 0.4;
    log.castShadow = true;
    log.receiveShadow = true;
    g.add(log);
  }
  // Gable ends
  const shape = new THREE.Shape();
  shape.moveTo(-width / 2, 0);
  shape.lineTo(width / 2, 0);
  shape.lineTo(0, 2.4);
  shape.lineTo(-width / 2, 0);
  const gable = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: 0.25, bevelEnabled: false }), tile);
  gable.position.set(0, wallH, -depth / 2);
  gable.castShadow = true;
  g.add(gable);
  const gable2 = gable.clone();
  gable2.position.z = depth / 2 - 0.25;
  g.add(gable2);

  // Roof slabs
  const roofL = new THREE.Mesh(new THREE.BoxGeometry(width * 0.62, 0.24, depth + 1.2), roofMat);
  roofL.position.set(-width * 0.27, wallH + 1.42, 0);
  roofL.rotation.z = 0.62;
  roofL.castShadow = true;
  g.add(roofL);
  const roofR = roofL.clone();
  roofR.position.x = width * 0.27;
  roofR.rotation.z = -0.62;
  g.add(roofR);
  const ridge = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.24, depth + 1.3), roofMat);
  ridge.position.set(0, wallH + 1.95, 0);
  g.add(ridge);
  // A missing patch of roof
  const hole = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.3, 1.2), logMat);
  hole.position.set(-1.6, wallH + 1.4, 1.2);
  g.add(hole);

  // Door + windows
  const door = new THREE.Mesh(new THREE.BoxGeometry(1.1, 2.1, 0.16), doorMat);
  door.position.set(-1.4, 1.05, depth / 2 + 0.1);
  g.add(door);
  const frame = new THREE.Mesh(new THREE.BoxGeometry(1.3, 2.25, 0.08), tile);
  frame.position.set(-1.4, 1.12, depth / 2 + 0.04);
  g.add(frame);
  for (const sx of [1.3, -2.5]) {
    const win = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.9, 0.1), new THREE.MeshStandardMaterial({ color: 0x1a2326, roughness: 0.4 }));
    win.position.set(sx, 2.1, depth / 2 + 0.1);
    g.add(win);
  }

  // Chimney
  const chimney = new THREE.Mesh(new THREE.BoxGeometry(0.8, 2.6, 0.8), new THREE.MeshStandardMaterial({ color: 0x77736a, roughness: 0.95 }));
  chimney.position.set(2.1, wallH + 1.5, -0.8);
  chimney.castShadow = true;
  g.add(chimney);

  // Porch
  const deck = new THREE.Mesh(new THREE.BoxGeometry(width + 1.4, 0.2, 1.8), logMat);
  deck.position.set(0, 0.34, depth / 2 + 0.9);
  deck.receiveShadow = true;
  g.add(deck);
  for (const sx of [-width / 2 - 0.2, width / 2 + 0.2]) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.16, 2.4, 0.16), logMat);
    post.position.set(sx, 1.5, depth / 2 + 1.6);
    post.castShadow = true;
    g.add(post);
  }
  const porchRoof = new THREE.Mesh(new THREE.BoxGeometry(width + 1.8, 0.16, 2.1), roofMat);
  porchRoof.position.set(0, 2.72, depth / 2 + 0.9);
  porchRoof.rotation.x = 0.14;
  g.add(porchRoof);

  // Firewood + barrel details
  for (let i = 0; i < 5; i++) {
    const log = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 1.2, 6), new THREE.MeshStandardMaterial({ color: 0x5d4831, roughness: 1 }));
    log.rotation.z = Math.PI / 2;
    log.position.set(-width / 2 - 1.4, 0.18 + i * 0.22, depth / 2 - 0.4 + (i % 2) * 0.26);
    g.add(log);
  }
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.95, 10), new THREE.MeshStandardMaterial({ color: 0x6d5638, roughness: 0.9 }));
  barrel.position.set(width / 2 + 1.2, 0.48, depth / 2 + 1.6);
  barrel.castShadow = true;
  g.add(barrel);
  barrel.rotation.z = rand() > 0.5 ? 0.08 : 0;
  return g;
}

function buildBridge(length = 30) {
  const g = new THREE.Group();
  const plankMat = new THREE.MeshStandardMaterial({ color: 0x7c5f3e, roughness: 0.94 });
  const beamMat = new THREE.MeshStandardMaterial({ color: 0x53402b, roughness: 0.95 });
  const width = 12;
  const planks = 22;
  for (let i = 0; i < planks; i++) {
    const plank = new THREE.Mesh(new THREE.BoxGeometry(width, 0.18, length / planks - 0.06), plankMat);
    plank.position.set(0, 0, -length / 2 + (i + 0.5) * (length / planks));
    plank.rotation.y = (i % 3) * 0.006 - 0.006;
    plank.castShadow = true;
    plank.receiveShadow = true;
    g.add(plank);
  }
  // Under-beams
  for (const sx of [-width / 2 + 0.7, 0, width / 2 - 0.7]) {
    const beam = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.4, length), beamMat);
    beam.position.set(sx, -0.28, 0);
    beam.castShadow = true;
    g.add(beam);
  }
  // Rails
  for (const sx of [-1, 1]) {
    for (let i = 0; i < 7; i++) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.2, 1.1, 0.2), beamMat);
      post.position.set(sx * (width / 2 - 0.2), 0.55, -length / 2 + 1.2 + i * ((length - 2.4) / 6));
      post.castShadow = true;
      g.add(post);
    }
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.16, length - 1.4), plankMat);
    rail.position.set(sx * (width / 2 - 0.2), 1.02, 0);
    g.add(rail);
  }
  // Supports in the gorge
  for (const sz of [-length / 2 + 3, length / 2 - 3]) {
    for (const sx of [-width / 2 + 0.8, width / 2 - 0.8]) {
      const pile = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.34, 7, 6), beamMat);
      pile.position.set(sx, -3.4, sz);
      pile.castShadow = true;
      g.add(pile);
    }
  }
  return g;
}

function buildGate(n) {
  const g = new THREE.Group();
  const wood = new THREE.MeshStandardMaterial({ color: 0x6f5537, roughness: 0.9 });
  const red = new THREE.MeshStandardMaterial({ color: 0xc2543a, roughness: 0.7 });
  const postGeo = new THREE.BoxGeometry(0.34, 5.0, 0.34);
  for (const sx of [-1, 1]) {
    for (let i = 0; i < 3; i++) {
      const p = new THREE.Mesh(postGeo, i % 2 ? red : wood);
      p.position.set(sx * 6.8, 2.1 + i * 0.05, 0);
      p.scale.y = i === 1 ? 0.92 : 0.66;
      p.position.y = i === 1 ? 4.1 : 2.5;
      p.castShadow = true;
      g.add(p);
    }
  }
  const beam = new THREE.Mesh(new THREE.BoxGeometry(14.3, 0.4, 0.36), wood);
  beam.position.set(0, 5.6, 0);
  beam.castShadow = true;
  g.add(beam);
  const signMat = new THREE.MeshStandardMaterial({ map: makeCheckpointTexture(n), roughness: 0.8, side: THREE.DoubleSide });
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 1.6), signMat);
  sign.position.set(0, 4.6, 0.06);
  g.add(sign);
  const flagMat = new THREE.MeshStandardMaterial({ color: 0xe8b45a, roughness: 0.8, side: THREE.DoubleSide });
  for (const sx of [-1, 1]) {
    const flag = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.5), flagMat);
    flag.position.set(sx * 6.8, 6.1, 0);
    g.add(flag);
  }
  return g;
}

/* ----------------------------- world ----------------------------- */

export function buildWorld(scene, RAPIER, physicsWorld) {
  const staticBody = physicsWorld.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  const groundTex = makeGroundTexture();
  const dirtTex = makeDirtTexture();

  /* ---- terrain mesh ---- */
  const geo = new THREE.PlaneGeometry(WORLD.size, WORLD.size, WORLD.segments, WORLD.segments);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  const count = pos.count;
  const roadDists = new Float32Array(count);
  const riverDists = new Float32Array(count);
  const cols = new Float32Array(count * 3);
  const tmpColor = new THREE.Color();

  for (let i = 0; i < count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const h = heightAt(x, z);
    pos.setY(i, h);
    const near = nearestRoad(x, z);
    roadDists[i] = near.d;
    riverDists[i] = riverDistance(x, z);
  }
  geo.computeVertexNormals();
  const normals = geo.attributes.normal;

  for (let i = 0; i < count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const slope = normals.getY(i);
    const rd = roadDists[i];
    const noise = fbm(x * 0.03, z * 0.03, 2);

    if (y < WORLD.waterY - 0.2) {
      tmpColor.copy(COLORS.mud);
    } else if (rd < ROAD_HALF + 0.2) {
      tmpColor.copy(COLORS.dirt).lerp(COLORS.gravel, noise * 0.5);
    } else if (y < WORLD.waterY + 1.1) {
      tmpColor.copy(COLORS.sand);
    } else if (slope < 0.74) {
      tmpColor.copy(COLORS.rock).lerp(COLORS.rockLight, noise);
    } else {
      tmpColor.copy(COLORS.grassA).lerp(COLORS.grassB, noise);
      tmpColor.lerp(COLORS.grassDry, smoothstep(0.55, 0.95, noise) * 0.7);
      if (rd < 11) tmpColor.lerp(COLORS.dirt, 0.32 * (1 - smoothstep(ROAD_HALF, 11, rd)));
      if (y > 66) tmpColor.lerp(COLORS.rock, smoothstep(66, 112, y));
      if (y > 96) tmpColor.lerp(COLORS.snow, smoothstep(96, 142, y) * 0.9);
    }
    cols[i * 3] = tmpColor.r;
    cols[i * 3 + 1] = tmpColor.g;
    cols[i * 3 + 2] = tmpColor.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));

  const terrainMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: groundTex,
    roughness: 0.97,
    metalness: 0,
    flatShading: true,
  });
  applyPhotoMap(terrainMat, 'ground_diff.jpg', null, 120, 120, 118);
  const terrain = new THREE.Mesh(geo, terrainMat);
  terrain.receiveShadow = true;
  scene.add(terrain);

  const vertices = new Float32Array(pos.array);
  const indices = new Uint32Array(geo.index.array);
  const groundCollider = physicsWorld.createCollider(
    RAPIER.ColliderDesc.trimesh(vertices, indices).setFriction(1.05),
    staticBody,
  );
  void groundCollider;

  /* ---- water ---- */
  const normalTex = makeNormalTexture();
  const waterMat = new THREE.MeshPhysicalMaterial({
    color: 0x33625e,
    roughness: 0.2,
    metalness: 0.12,
    transparent: true,
    opacity: 0.9,
    normalMap: normalTex,
    normalScale: new THREE.Vector2(0.42, 0.42),
    envMapIntensity: 0.55,
  });
  const water = new THREE.Mesh(new THREE.PlaneGeometry(WORLD.size + 300, WORLD.size + 300, 1, 1), waterMat);
  water.rotation.x = -Math.PI / 2;
  water.position.y = WORLD.waterY;
  water.receiveShadow = true;
  scene.add(water);

  // A second, still layer reads as the lake bed edge far away
  const deep = new THREE.Mesh(
    new THREE.CircleGeometry(220, 24),
    new THREE.MeshStandardMaterial({ color: 0x2d5451, roughness: 0.4, transparent: true, opacity: 0.55 }),
  );
  deep.rotation.x = -Math.PI / 2;
  deep.position.set(LAKE.x, WORLD.waterY - 0.06, LAKE.z);
  scene.add(deep);

  /* ---- road ribbon ---- */
  {
    const positions = [];
    const uvs = [];
    const norms = [];
    const idx = [];
    const N = ROAD_SAMPLES;
    for (let i = 0; i <= N; i++) {
      const f = roadFrames[i % N];
      const nx = -f.tz, nz = f.tx;
      for (let s = -1; s <= 1; s += 1) {
        const off = s * (ROAD_HALF + (s === 0 ? 0 : 0.3));
        positions.push(f.x + nx * off, f.y + 0.1, f.z + nz * off);
        uvs.push((s + 1) / 2, (i / N) * 210);
        norms.push(0, 1, 0);
      }
    }
    for (let i = 0; i < N; i++) {
      const nearBridge = Math.min(Math.abs(i - BRIDGE_INDEX), N - Math.abs(i - BRIDGE_INDEX));
      // Only leave the short span the bridge actually covers: any more and
      // there is a hole between the last ribbon quad and the deck.
      if (nearBridge <= 2) continue;
      const a = i * 3;
      const b = ((i + 1) % N) * 3;
      idx.push(a, a + 1, b, a + 1, b + 1, b);
      idx.push(a + 1, a + 2, b + 1, a + 2, b + 2, b + 1);
    }
    const rg = new THREE.BufferGeometry();
    rg.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    rg.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    rg.setAttribute('normal', new THREE.Float32BufferAttribute(norms, 3));
    rg.setIndex(idx);
    const roadMat = new THREE.MeshStandardMaterial({
      map: dirtTex, color: 0xd6c2a4, roughness: 0.96, metalness: 0,
    });
    applyPhotoMap(roadMat, 'road_diff.jpg', 'road_nor.jpg', 1, 1, 46);
    const road = new THREE.Mesh(rg, roadMat);
    road.receiveShadow = true;
    scene.add(road);

    // Ruts
    for (const off of [-1.45, 1.45]) {
      const ruts = [];
      const rind = [];
      for (let i = 0; i <= N; i++) {
        const f = roadFrames[i % N];
        const nx = -f.tz, nz = f.tx;
        ruts.push(f.x + nx * (off - 0.28), f.y + 0.115, f.z + nz * (off - 0.28));
        ruts.push(f.x + nx * (off + 0.28), f.y + 0.115, f.z + nz * (off + 0.28));
        const nearBridge = Math.min(Math.abs(i - BRIDGE_INDEX), N - Math.abs(i - BRIDGE_INDEX));
        if (i < N && nearBridge > 2) {
          const a = i * 2;
          rind.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
        }
      }
      const rutGeo = new THREE.BufferGeometry();
      rutGeo.setAttribute('position', new THREE.Float32BufferAttribute(ruts, 3));
      rutGeo.setIndex(rind);
      rutGeo.computeVertexNormals();
      const rut = new THREE.Mesh(rutGeo, new THREE.MeshStandardMaterial({
        color: 0x7a6042, roughness: 1, transparent: true, opacity: 0.55, depthWrite: false,
      }));
      rut.receiveShadow = true;
      scene.add(rut);
    }
  }

  /* ---- bridge ---- */
  const bridgeFrame = roadFrames[BRIDGE_INDEX];
  const bridgeYaw = Math.atan2(bridgeFrame.tx, bridgeFrame.tz);
  const bridge = buildBridge(42);
  bridge.position.set(bridgeFrame.x, bridgeFrame.y + 0.12, bridgeFrame.z);
  bridge.rotation.y = bridgeYaw;
  scene.add(bridge);
  const deckQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, bridgeYaw, 0));
  physicsWorld.createCollider(
    RAPIER.ColliderDesc.cuboid(6, 0.35, 23)
      .setTranslation(bridgeFrame.x, bridgeFrame.y - 0.1, bridgeFrame.z)
      .setRotation(deckQ)
      .setFriction(1),
    staticBody,
  );
  // Solid rails: without them a truck that drifts a metre wide on the approach
  // slides off the deck and drops into the gorge.
  for (const side of [-1, 1]) {
    physicsWorld.createCollider(
      RAPIER.ColliderDesc.cuboid(0.14, 0.55, 23)
        .setTranslation(
          bridgeFrame.x + Math.cos(bridgeYaw) * side * 5.8,
          bridgeFrame.y + 1.0,
          bridgeFrame.z - Math.sin(bridgeYaw) * side * 5.8,
        )
        .setRotation(deckQ)
        .setFriction(0.5),
      staticBody,
    );
  }

  /* ---- signpost at the trailhead ---- */
  {
    const spawn = roadFrames[0];
    const post = new THREE.Group();
    const pole = new THREE.Mesh(
      new THREE.CylinderGeometry(0.09, 0.11, 2.7, 6),
      new THREE.MeshStandardMaterial({ color: 0x5a4329, roughness: 0.95 }),
    );
    pole.position.y = 1.35;
    post.add(pole);
    const board = new THREE.Mesh(
      new THREE.BoxGeometry(2.4, 1.0, 0.1),
      new THREE.MeshStandardMaterial({ map: makeSignTexture('TRAIL 07'), roughness: 0.9 }),
    );
    board.position.y = 2.2;
    post.add(board);
    const nx = -spawn.tz, nz = spawn.tx;
    post.position.set(spawn.x + nx * 8.4, heightAt(spawn.x + nx * 8.4, spawn.z + nz * 8.4), spawn.z + nz * 8.4);
    post.lookAt(spawn.x, post.position.y, spawn.z);
    post.rotation.y += Math.PI;
    scene.add(post);
  }

  /* ---- vegetation ---- */
  const pineGeos = [pineGeometry(0), pineGeometry(1), pineGeometry(2)];
  const pineMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0, flatShading: true });
  const pineCounts = [0, 0, 0];
  const treeData = [[], [], []];
  const rand = mulberry32(1337);
  const cabinSpots = [];
  const cabinAnchors = [
    { idx: 24, side: 1, offset: 34 },
    { idx: 118, side: -1, offset: 40 },
    { idx: 176, side: 1, offset: 30 },
  ];
  for (const anchor of cabinAnchors) {
    const f = roadFrames[anchor.idx];
    const nx = -f.tz * anchor.side, nz = f.tx * anchor.side;
    const x = f.x + nx * anchor.offset;
    const z = f.z + nz * anchor.offset;
    cabinSpots.push({ x, z, y: heightAt(x, z), yaw: Math.atan2(f.tx, f.tz) + (anchor.side > 0 ? 1.6 : -1.6) });
  }

  let attempts = 0;
  while (attempts < 24000 && pineCounts[0] + pineCounts[1] + pineCounts[2] < 1700) {
    attempts++;
    let x, z;
    if (rand() < 0.42) {
      const f = roadFrames[Math.floor(rand() * ROAD_SAMPLES)];
      const off = 13 + rand() * 24;
      const side = rand() < 0.5 ? 1 : -1;
      x = f.x - f.tz * off * side;
      z = f.z + f.tx * off * side;
    } else {
      const a = rand() * Math.PI * 2;
      const r = Math.sqrt(rand()) * 590;
      x = Math.cos(a) * r;
      z = Math.sin(a) * r;
    }
    const h = heightAt(x, z);
    if (h < WORLD.waterY + 1.2 || h > 104) continue;
    const near = nearestRoad(x, z);
    if (near.d < ROAD_CLEAR + 5.6) continue;
    if (riverDistance(x, z) < 17) continue;
    if (Math.hypot(x - bridgePos.x, z - bridgePos.y) < 32) continue;
    if (Math.hypot(x - roadFrames[0].x, z - roadFrames[0].z) < 26) continue;
    if (cabinSpots.some((c) => Math.hypot(x - c.x, z - c.z) < 18)) continue;
    const variant = Math.floor(rand() * 3);
    if (treeData[variant].length > 560) continue;
    const scale = 0.95 + rand() * 0.95;
    treeData[variant].push({ x, y: h, z, scale, rot: rand() * Math.PI * 2 });
    pineCounts[variant]++;
  }

  const treeColliderPositions = [];
  for (let v = 0; v < 3; v++) {
    const list = treeData[v];
    const mesh = new THREE.InstancedMesh(pineGeos[v], pineMat, list.length);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const p = new THREE.Vector3();
    list.forEach((t, i) => {
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), t.rot);
      s.set(t.scale, t.scale * (0.9 + (i % 4) * 0.06), t.scale);
      p.set(t.x, t.y - 0.1, t.z);
      m.compose(p, q, s);
      mesh.setMatrixAt(i, m);
      if (t.scale > 1.1) treeColliderPositions.push({ x: t.x, y: t.y, z: t.z, s: t.scale });
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    scene.add(mesh);
  }
  // A distant, collider-free pine belt for a full forest horizon.
  {
    const list = [];
    let tries = 0;
    while (list.length < 760 && tries < 5000) {
      tries++;
      const a = rand() * Math.PI * 2;
      const r = 430 + rand() * 200;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      const h = heightAt(x, z);
      if (h < WORLD.waterY + 2 || h > 82) continue;
      list.push({ x, y: h, z, s: 1.1 + rand() * 1.2, rot: rand() * 6.28 });
    }
    const mesh = new THREE.InstancedMesh(pineGeos[0], pineMat, list.length);
    const m = new THREE.Matrix4();
    list.forEach((t, i) => {
      m.compose(
        new THREE.Vector3(t.x, t.y - 0.2, t.z),
        new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), t.rot),
        new THREE.Vector3(t.s, t.s * 1.1, t.s),
      );
      mesh.setMatrixAt(i, m);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.receiveShadow = true;
    scene.add(mesh);
  }

  for (const t of treeColliderPositions) {
    physicsWorld.createCollider(
      RAPIER.ColliderDesc.cylinder(5.6 * t.s * 0.5, 0.34 * t.s)
        .setTranslation(t.x, t.y + 5.6 * t.s * 0.5 - 0.2, t.z),
      staticBody,
    );
  }

  // Broadleaf trees for meadow edges, like the old trees around the lake.
  {
    const trunk = new THREE.CylinderGeometry(0.16, 0.34, 3.4, 6).toNonIndexed();
    trunk.translate(0, 1.7, 0);
    const parts = [colorize(trunk, new THREE.Color(0x5b4430))];
    const greens = [0x4c6833, 0x5b783c, 0x667f41, 0x435f2f];
    const randT = mulberry32(777);
    for (let i = 0; i < 5; i++) {
      const blob = new THREE.IcosahedronGeometry(1.45 + randT() * 0.5, 0);
      blob.scale(1.15, 0.82, 1.05);
      const a = (i / 5) * Math.PI * 2;
      blob.translate(Math.cos(a) * (0.9 + randT() * 0.5), 4.1 + randT() * 1.1, Math.sin(a) * (0.9 + randT() * 0.5));
      parts.push(colorize(blob, new THREE.Color(greens[i % greens.length])));
    }
    const geoB = mergeGeometries(parts);
    geoB.computeVertexNormals();
    const matB = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.94, flatShading: true });
    const spots = [];
    let tries = 0;
    while (spots.length < 190 && tries < 6000) {
      tries++;
      const a = rand() * Math.PI * 2;
      const r = 55 + Math.sqrt(rand()) * 560;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      const h = heightAt(x, z);
      if (h < WORLD.waterY + 1.4 || h > 48) continue;
      if (nearestRoad(x, z).d < 15) continue;
      if (riverDistance(x, z) < 13) continue;
      if (Math.hypot(x - bridgePos.x, z - bridgePos.y) < 26) continue;
      if (cabinSpots.some((c) => Math.hypot(x - c.x, z - c.z) < 15)) continue;
      spots.push({ x, y: h, z, s: 0.75 + rand() * 0.65, rot: rand() * 6.28 });
    }
    const mesh = new THREE.InstancedMesh(geoB, matB, spots.length);
    const m = new THREE.Matrix4();
    spots.forEach((t, i) => {
      m.compose(
        new THREE.Vector3(t.x, t.y - 0.1, t.z),
        new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), t.rot),
        new THREE.Vector3(t.s, t.s, t.s),
      );
      mesh.setMatrixAt(i, m);
      physicsWorld.createCollider(
        RAPIER.ColliderDesc.cylinder(2.2 * t.s, 0.34 * t.s).setTranslation(t.x, t.y + 2.1 * t.s, t.z),
        staticBody,
      );
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    scene.add(mesh);
  }

  // Reeds and shoreline stones give the lake a real edge.
  {
    const reedTex = makeGrassTexture();
    const reedMat = new THREE.MeshStandardMaterial({
      map: reedTex, color: 0x8d9a55, alphaTest: 0.42, side: THREE.DoubleSide, roughness: 1, metalness: 0,
    });
    const reedGeo = grassGeometry();
    const list = [];
    let tries = 0;
    while (list.length < 460 && tries < 6000) {
      tries++;
      const a = rand() * Math.PI * 2;
      const rr = lakeRadiusAt(LAKE.x + Math.cos(a) * 10, LAKE.z + Math.sin(a) * 10);
      const r = rr * (0.84 + rand() * 0.2);
      const x = LAKE.x + Math.cos(a) * r;
      const z = LAKE.z + Math.sin(a) * r;
      const h = heightAt(x, z);
      if (h < WORLD.waterY + 0.05 || h > WORLD.waterY + 1.0) continue;
      list.push({ x, y: h, z, s: 0.9 + rand() * 1.3, rot: rand() * 6.28, sy: 1.5 + rand() * 1.1 });
    }
    const reedMesh = new THREE.InstancedMesh(reedGeo, reedMat, list.length);
    const rm = new THREE.Matrix4();
    list.forEach((g, i) => {
      rm.compose(
        new THREE.Vector3(g.x, g.y - 0.08, g.z),
        new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), g.rot),
        new THREE.Vector3(g.s * 0.5, g.s * g.sy, g.s * 0.5),
      );
      reedMesh.setMatrixAt(i, rm);
    });
    reedMesh.instanceMatrix.needsUpdate = true;
    scene.add(reedMesh);

    const stoneGeo = rockGeometry(419);
    const stoneMat = new THREE.MeshStandardMaterial({ color: 0x8a8579, roughness: 0.95, flatShading: true });
    const stones = [];
    for (let i = 0; i < 46; i++) {
      const a = (i / 46) * Math.PI * 2 + rand() * 0.06;
      const rr = lakeRadiusAt(LAKE.x + Math.cos(a) * 10, LAKE.z + Math.sin(a) * 10);
      const r = rr * (0.93 + rand() * 0.13);
      const x = LAKE.x + Math.cos(a) * r;
      const z = LAKE.z + Math.sin(a) * r;
      const h = heightAt(x, z);
      if (h < WORLD.waterY - 0.6 || h > WORLD.waterY + 1.6) continue;
      stones.push({ x, y: h, z, s: 0.4 + rand() * 1.1, rot: rand() * 6.28 });
    }
    const stoneMesh = new THREE.InstancedMesh(stoneGeo, stoneMat, stones.length);
    const sm = new THREE.Matrix4();
    stones.forEach((g, i) => {
      sm.compose(
        new THREE.Vector3(g.x, g.y + g.s * 0.2, g.z),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(rand() * 0.4, g.rot, rand() * 0.4)),
        new THREE.Vector3(g.s * 1.15, g.s * 0.8, g.s),
      );
      stoneMesh.setMatrixAt(i, sm);
    });
    stoneMesh.instanceMatrix.needsUpdate = true;
    stoneMesh.castShadow = true;
    stoneMesh.receiveShadow = true;
    scene.add(stoneMesh);
  }


  // Wooden dock on the lake shore
  {
    const a = 0.55;
    const rr = lakeRadiusAt(LAKE.x + Math.cos(a) * 12, LAKE.z + Math.sin(a) * 12);
    const bx = LAKE.x + Math.cos(a) * rr * 1.02;
    const bz = LAKE.z + Math.sin(a) * rr * 1.02;
    const baseH = heightAt(bx, bz);
    const dirX = (LAKE.x - bx), dirZ = (LAKE.z - bz);
    const len = Math.hypot(dirX, dirZ) || 1;
    const nx = dirX / len, nz = dirZ / len;
    const dockY = Math.max(baseH + 0.35, WORLD.waterY + 0.95);
    const dock = new THREE.Group();
    const mkBox = (w, h, d, m) => new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    const plankMat = new THREE.MeshStandardMaterial({ color: 0x8a6a46, roughness: 0.92 });
    const postMat = new THREE.MeshStandardMaterial({ color: 0x5f4830, roughness: 0.95 });
    for (let i = 0; i < 9; i++) {
      const t = i / 8;
      const px = bx + nx * t * 13;
      const pz = bz + nz * t * 13;
      const plank = mkBox(3.5, 0.14, 1.6, plankMat);
      plank.position.set(px, dockY, pz);
      plank.rotation.y = Math.atan2(nx, nz);
      plank.castShadow = true;
      plank.receiveShadow = true;
      dock.add(plank);
      if (i % 2 === 0) {
        for (const side of [-1, 1]) {
          const post = mkBox(0.18, Math.max(1.4, dockY - WORLD.waterY + 1.4), 0.18, postMat);
          post.position.set(px + Math.cos(Math.atan2(nx, nz)) * side * 1.55, dockY - 0.8, pz - Math.sin(Math.atan2(nx, nz)) * side * 1.55);
          post.castShadow = true;
          dock.add(post);
        }
      }
    }
    scene.add(dock);
    for (let i = 0; i < 9; i++) {
      const t = (i + 0.5) / 9;
      const px = bx + nx * t * 13, pz = bz + nz * t * 13;
      const cb = physicsWorld.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(px, dockY - 0.08, pz));
      physicsWorld.createCollider(
        RAPIER.ColliderDesc.cuboid(1.75, 0.08, 0.78)
          .setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(nx, nz))),
        cb,
      );
    }
  }

  // Rocks
  const rockMat = new THREE.MeshStandardMaterial({ vertexColors: false, roughness: 0.96, metalness: 0.02, color: 0x8b887f, flatShading: true });
  const rockColliders = [];
  for (let v = 0; v < 3; v++) {
    const geoR = rockGeometry(41 + v * 7);
    const list = [];
    let tries = 0;
    const target = 70;
    while (list.length < target && tries < 4000) {
      tries++;
      const a = rand() * Math.PI * 2;
      const r = 24 + Math.sqrt(rand()) * 600;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      const h = heightAt(x, z);
      if (h < WORLD.waterY - 1) continue;
      const size = 0.5 + rand() * rand() * 2.5;
      const near = nearestRoad(x, z);
      // A big rock reaches further than a small one, so clear by its radius.
      if (near.d < ROAD_CLEAR + size * 1.1) continue;
      if (Math.hypot(x - roadFrames[0].x, z - roadFrames[0].z) < 20) continue;
      list.push({ x, y: h, z, s: size, rot: rand() * 6.28 });
    }
    const mesh = new THREE.InstancedMesh(geoR, rockMat, list.length);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const sv = new THREE.Vector3();
    const pv = new THREE.Vector3();
    list.forEach((r, i) => {
      q.setFromEuler(new THREE.Euler(rand() * 0.4, r.rot, rand() * 0.4));
      sv.set(r.s * (0.9 + rand() * 0.4), r.s, r.s * (0.9 + rand() * 0.4));
      pv.set(r.x, r.y + r.s * 0.25, r.z);
      m.compose(pv, q, sv);
      mesh.setMatrixAt(i, m);
      if (r.s > 1.3) rockColliders.push({ x: r.x, y: r.y + r.s * 0.3, z: r.z, s: r.s });
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    scene.add(mesh);
  }
  for (const r of rockColliders) {
    physicsWorld.createCollider(
      RAPIER.ColliderDesc.ball(r.s * 0.82).setTranslation(r.x, r.y, r.z),
      staticBody,
    );
  }

  // Boulders and stone shoulders along the road.
  {
    const boulderMat = new THREE.MeshStandardMaterial({ color: 0x89857a, roughness: 0.95, flatShading: true });
    const geos = [rockGeometry(311), rockGeometry(317), rockGeometry(323)];
    for (let i = 0; i < 54; i++) {
      const f = roadFrames[Math.floor((i / 54) * ROAD_SAMPLES + (i % 3) * 2) % ROAD_SAMPLES];
      const nx = -f.tz, nz = f.tx;
      const side = i % 2 === 0 ? 1 : -1;
      const size = 0.55 + rand() * rand() * 1.9;
      const off = ROAD_CLEAR + size * 1.2 + rand() * 5.5;
      const x = f.x + nx * side * off;
      const z = f.z + nz * side * off;
      if (Math.hypot(x - bridgePos.x, z - bridgePos.y) < 26) continue;
      const h = heightAt(x, z);
      if (h < WORLD.waterY + 0.6) continue;
      const rock = new THREE.Mesh(geos[i % 3], boulderMat);
      rock.position.set(x, h + size * 0.28, z);
      rock.rotation.set(rand() * 0.4, rand() * 6.28, rand() * 0.4);
      rock.scale.set(size * (0.9 + rand() * 0.35), size, size * (0.9 + rand() * 0.35));
      rock.castShadow = true;
      rock.receiveShadow = true;
      scene.add(rock);
      if (size > 0.9) {
        physicsWorld.createCollider(
          RAPIER.ColliderDesc.ball(size * 0.82).setTranslation(x, h + size * 0.34, z),
          staticBody,
        );
      }
    }
  }

  // Grass tufts
  {
    const grassTex = makeGrassTexture();
    const mat = new THREE.MeshStandardMaterial({
      map: grassTex, alphaTest: 0.42, side: THREE.DoubleSide, roughness: 1, metalness: 0,
    });
    const geoG = grassGeometry();
    const list = [];
    let tries = 0;
    while (list.length < 3400 && tries < 20000) {
      tries++;
      const a = rand() * Math.PI * 2;
      const r = 40 + Math.sqrt(rand()) * 540;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      const h = heightAt(x, z);
      if (h < WORLD.waterY + 1.4 || h > 62) continue;
      const near = nearestRoad(x, z);
      if (near.d < 5.2) continue;
      if (rand() > 0.9 && near.d > 26) continue;
      list.push({ x, y: h, z, s: 0.8 + rand() * 1.1, rot: rand() * 6.28 });
    }
    const mesh = new THREE.InstancedMesh(geoG, mat, list.length);
    const m = new THREE.Matrix4();
    list.forEach((g, i) => {
      m.compose(
        new THREE.Vector3(g.x, g.y - 0.05, g.z),
        new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), g.rot),
        new THREE.Vector3(g.s, g.s, g.s),
      );
      mesh.setMatrixAt(i, m);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.receiveShadow = true;
    scene.add(mesh);
  }

  // Bushes
  {
    const bushGeo = new THREE.IcosahedronGeometry(0.8, 1);
    bushGeo.scale(1, 0.7, 1);
    const mat = new THREE.MeshStandardMaterial({ color: 0x445f33, roughness: 1, flatShading: true });
    const list = [];
    for (let i = 0; i < 360; i++) {
      const a = rand() * Math.PI * 2;
      const r = 30 + Math.sqrt(rand()) * 560;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      const h = heightAt(x, z);
      if (h < WORLD.waterY + 1) continue;
      const near = nearestRoad(x, z);
      if (near.d < ROAD_CLEAR) continue;
      list.push({ x, y: h + 0.4, z, s: 0.6 + rand() * 0.9 });
    }
    const mesh = new THREE.InstancedMesh(bushGeo, mat, list.length);
    const m = new THREE.Matrix4();
    list.forEach((b, i) => {
      m.compose(
        new THREE.Vector3(b.x, b.y, b.z),
        new THREE.Quaternion(),
        new THREE.Vector3(b.s, b.s, b.s),
      );
      mesh.setMatrixAt(i, m);
    });
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    scene.add(mesh);
  }

  // Fallen logs
  const logs = [];
  for (let i = 0; i < 9; i++) {
    const a = rand() * Math.PI * 2;
    const r = 120 + rand() * 380;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    const h = heightAt(x, z);
    if (h < WORLD.waterY + 1) continue;
    if (nearestRoad(x, z).d < ROAD_CLEAR + 4) continue;
    const yaw = rand() * Math.PI;
    const log = new THREE.Mesh(
      new THREE.CylinderGeometry(0.32, 0.4, 5.4, 7),
      new THREE.MeshStandardMaterial({ color: 0x58432c, roughness: 1 }),
    );
    log.rotation.z = Math.PI / 2;
    log.rotation.y = yaw;
    log.position.set(x, h + 0.38, z);
    log.castShadow = true;
    log.receiveShadow = true;
    scene.add(log);
    physicsWorld.createCollider(
      RAPIER.ColliderDesc.cuboid(2.7, 0.36, 0.36)
        .setTranslation(x, h + 0.38, z)
        .setRotation(new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, 0))),
      staticBody,
    );
    logs.push(log);
  }

  // Cabins
  cabinSpots.forEach((c, i) => {
    const cabin = buildCabin(300 + i * 17);
    cabin.position.set(c.x, c.y - 0.1, c.z);
    cabin.rotation.y = c.yaw;
    scene.add(cabin);
    physicsWorld.createCollider(
      RAPIER.ColliderDesc.cuboid(4.3, 2.4, 3.2)
        .setTranslation(c.x, c.y + 2.2, c.z)
        .setRotation(new THREE.Quaternion().setFromEuler(new THREE.Euler(0, c.yaw, 0))),
      staticBody,
    );
    // porch collider
    physicsWorld.createCollider(
      RAPIER.ColliderDesc.cuboid(4.3, 0.3, 1.1)
        .setTranslation(c.x, c.y + 0.4, c.z + Math.cos(c.yaw) * 4.4)
        .setRotation(new THREE.Quaternion().setFromEuler(new THREE.Euler(0, c.yaw, 0))),
      staticBody,
    );
  });

  // Fence line near the trailhead
  {
    const postMat = new THREE.MeshStandardMaterial({ color: 0x6b5334, roughness: 0.95 });
    const fenceParts = [];
    for (const side of [-1, 1]) {
      const nodes = [];
      for (let i = 0; i < 20; i++) {
        const f = roadFrames[i * 2];
        const nx = -f.tz, nz = f.tx;
        const x = f.x + nx * side * (ROAD_CLEAR + 1.8);
        const z = f.z + nz * side * (ROAD_CLEAR + 1.8);
        nodes.push({ x, z, h: heightAt(x, z) });
      }
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        const post = new THREE.BoxGeometry(0.15, 1.25, 0.15);
        post.translate(n.x, n.h + 0.6, n.z);
        fenceParts.push(post);
        if (i < nodes.length - 1) {
          const m2 = nodes[i + 1];
          const dx = m2.x - n.x, dz = m2.z - n.z;
          const len = Math.hypot(dx, dz);
          for (const railY of [0.55, 1.0]) {
            const rail = new THREE.BoxGeometry(len, 0.09, 0.07);
            rail.applyMatrix4(new THREE.Matrix4().makeRotationY(Math.atan2(-dz, dx)));
            rail.translate((n.x + m2.x) / 2, (n.h + m2.h) / 2 + railY, (n.z + m2.z) / 2);
            fenceParts.push(rail);
          }
          // The rails are solid, or the truck drives straight through them.
          physicsWorld.createCollider(
            RAPIER.ColliderDesc.cuboid(len / 2, 0.62, 0.12)
              .setTranslation((n.x + m2.x) / 2, (n.h + m2.h) / 2 + 0.62, (n.z + m2.z) / 2)
              .setRotation(new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.atan2(-dz, dx), 0))),
            staticBody,
          );
        }
      }
    }
    const fence = new THREE.Mesh(mergeGeometries(fenceParts), postMat);
    fence.castShadow = true;
    fence.receiveShadow = true;
    scene.add(fence);
  }

  /* ---- checkpoints ---- */
  const checkpointIdx = [18, 67, 112, 158, 201];
  const checkpoints = checkpointIdx.map((idx, n) => {
    const f = roadFrames[idx];
    const gate = buildGate(n + 1);
    gate.position.set(f.x, f.y + 0.05, f.z);
    gate.rotation.y = Math.atan2(f.tx, f.tz);
    scene.add(gate);
    const postQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.atan2(f.tx, f.tz), 0));
    for (const sx of [-6.8, 6.8]) {
      physicsWorld.createCollider(
        RAPIER.ColliderDesc.cuboid(0.25, 2.6, 0.25)
          .setTranslation(f.x + Math.cos(gate.rotation.y) * sx, f.y + 2.6, f.z - Math.sin(gate.rotation.y) * sx)
          .setRotation(postQ),
        staticBody,
      );
    }
    return { id: n, number: n + 1, x: f.x, y: f.y, z: f.z, yaw: Math.atan2(f.tx, f.tz), gate };
  });

  /* ---- coins ---- */
  const coins = [];
  let coinId = 0;
  const coinGeo = new THREE.TorusGeometry(0.42, 0.14, 8, 16);
  const coinMat = new THREE.MeshStandardMaterial({
    color: 0xf0b64c, emissive: 0xb97a12, emissiveIntensity: 0.45, roughness: 0.32, metalness: 0.8,
  });
  const addCoin = (x, z, yOff = 1.1) => {
    const y = heightAt(x, z) + yOff;
    const mesh = new THREE.Mesh(coinGeo, coinMat);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    scene.add(mesh);
    coins.push({ id: coinId++, x, y, z, mesh, collected: false });
  };
  for (let i = 0; i < 34; i++) {
    const f = roadFrames[(i * 6 + 4) % ROAD_SAMPLES];
    const nx = -f.tz, nz = f.tx;
    const side = i % 2 === 0 ? 1 : -1;
    addCoin(f.x + nx * side * 2.3, f.z + nz * side * 2.3);
  }
  // coins tucked around landmarks
  for (const spot of cabinSpots) {
    addCoin(spot.x + 7, spot.z + 3);
    addCoin(spot.x - 6, spot.z - 5);
  }
  {
    const shore = lakeShorePoint();
    addCoin(shore.x, shore.z, 1.0);
    addCoin(shore.x + 12, shore.z + 8, 1.0);
  }
  {
    const f1 = roadFrames[(BRIDGE_INDEX - 4 + ROAD_SAMPLES) % ROAD_SAMPLES];
    const f2 = roadFrames[(BRIDGE_INDEX + 4) % ROAD_SAMPLES];
    addCoin(f1.x - f1.tz * 2, f1.z + f1.tx * 2);
    addCoin(f2.x + f2.tz * 2, f2.z - f2.tx * 2);
  }

  /* ---- landmarks ---- */
  const summit = highestPointNear(0, 0, 300);
  const landmarks = [
    { id: 'bridge', name: 'Old River Bridge', x: bridgeFrame.x, z: bridgeFrame.z },
    { id: 'lake', name: 'Stillwater Lake', x: lakeShorePoint().x, z: lakeShorePoint().z },
    { id: 'cabin', name: 'Trapper Cabin', x: cabinSpots[0].x, z: cabinSpots[0].z },
    { id: 'summit', name: 'Ridge Lookout', x: summit.x, z: summit.z },
  ];

  /* ---- minimap ---- */
  const minimap = buildMinimap(terrain, geo);

  const spawnFrame = roadFrames[0];
  const spawn = {
    x: spawnFrame.x,
    z: spawnFrame.z,
    y: heightAt(spawnFrame.x, spawnFrame.z) + 1.4,
    yaw: Math.atan2(spawnFrame.tx, spawnFrame.tz),
  };

  return {
    spawn,
    waterY: WORLD.waterY,
    heightAt,
    surfaceAt,
    water,
    terrain,
    bridge,
    bridgePos,
    checkpoints,
    coins,
    landmarks,
    cabins: cabinSpots,
    minimap,
    roadFrames,
    lake: LAKE,
    sunTarget: null,
    logs,
  };
}

/* ------------------------ world query helpers ------------------------ */

function lakeShorePoint() {
  for (let a = 0; a < Math.PI * 2; a += 0.2) {
    for (let r = 40; r < 140; r += 4) {
      const x = LAKE.x + Math.cos(a) * r;
      const z = LAKE.z + Math.sin(a) * r;
      if (heightAt(x, z) > WORLD.waterY + 1.4) return { x, z };
    }
  }
  return { x: LAKE.x + 100, z: LAKE.z };
}

function highestPointNear(cx, cz, radius) {
  let best = { x: cx, z: cz, h: -1e9 };
  for (let a = 0; a < Math.PI * 2; a += 0.12) {
    for (let r = 80; r < radius; r += 18) {
      const x = cx + Math.cos(a) * r;
      const z = cz + Math.sin(a) * r;
      const h = heightAt(x, z);
      if (h > best.h) best = { x, z, h };
    }
  }
  return best;
}

/* ------------------------------ minimap ------------------------------ */

function buildMinimap(terrain, geo) {
  const size = 220;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const range = 700;
  const img = ctx.createImageData(size, size);

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const x = (px / (size - 1) - 0.5) * range;
      const z = (py / (size - 1) - 0.5) * range;
      const h = heightAt(x, z);
      const near = nearestRoad(x, z);
      let r, g, b;
      if (h < WORLD.waterY) {
        r = 58; g = 92; b = 92;
      } else if (near.d < ROAD_HALF + 1) {
        r = 168; g = 143; b = 108;
      } else if (h < 3) {
        r = 178; g = 162; b = 122;
      } else {
        const shade = Math.max(0.45, Math.min(1.2, 0.62 + h / 150 + (fbm(x * 0.02, z * 0.02, 2) - 0.5) * 0.25));
        r = 74 * shade; g = 96 * shade; b = 62 * shade;
      }
      const i = (py * size + px) * 4;
      img.data[i] = r; img.data[i + 1] = g; img.data[i + 2] = b; img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  ctx.strokeStyle = 'rgba(240, 230, 205, 0.45)';
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, size - 1, size - 1);
  void terrain; void geo;
  return { canvas: c, range };
}
