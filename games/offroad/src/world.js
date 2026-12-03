import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/BufferGeometryUtils.js';
import { GLTFLoader } from 'three/addons/GLTFLoader.js';
import { RGBELoader } from 'three/addons/RGBELoader.js';

/**
 * Procedural world: terrain, water, road, props and static colliders.
 * A map is generated from a seed at build time — trail loop, lake, river,
 * river jump, gradients, gates and props all come out of the seed — so a new seed
 * is a new place to drive. Nothing here is loaded from disk.
 */

export const WORLD = {
  size: 1400,
  segments: 200,
  waterY: 0,
  fogColor: 0x3b4631,
};

/* --------------------------- forest assets --------------------------- */

const FOREST_DIR = new URL('../assets/forest/', import.meta.url);
const forestLoader = new GLTFLoader();
let forestCache;

// Shared clock for the foliage sway (updated from the frame loop).
const windUniform = { value: 0 };
export function updateWind(t) {
  windUniform.value = t;
}

/** Push a gentle sway through instanced foliage, driven by world position. */
function addWind(mat) {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWind = windUniform;
    shader.vertexShader = 'uniform float uWind;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      #ifdef USE_INSTANCING
        float phase = instanceMatrix[3][0] * 0.31 + instanceMatrix[3][2] * 0.23;
        float sway = sin(uWind * 1.6 + phase) * 0.011 + sin(uWind * 3.3 + phase * 1.7) * 0.005;
        transformed.x += sway * max(position.y, 0.0);
        transformed.z += sway * 0.55 * max(position.y, 0.0);
      #endif`,
    );
  };
  mat.customProgramCacheKey = () => 'wind';
}

/**
 * Standard shading is expensive per pixel, and everything large and matte in
 * the forest (ground, trail, foliage, logs, rocks) reads the same under
 * Lambert, which is much cheaper to shade. This is the single biggest win on
 * integrated GPUs, where the frame is fill-rate bound.
 */
function cheapLit(src, opts = {}) {
  const mat = new THREE.MeshLambertMaterial({
    color: (src.color || new THREE.Color(0xffffff)).clone(),
    map: src.map || null,
    normalMap: src.normalMap || null,
    vertexColors: src.vertexColors || !!opts.vertexColors,
    side: opts.side ?? src.side ?? THREE.FrontSide,
    alphaTest: opts.alphaTest ?? src.alphaTest ?? 0,
    flatShading: opts.flatShading ?? !!src.flatShading,
  });
  if (src.normalScale) mat.normalScale.copy(src.normalScale);
  if (src.emissive) mat.emissive.copy(src.emissive);
  return mat;
}

function forestMaterial(src, foliage) {
  const mat = cheapLit(src, { alphaTest: foliage ? 0.4 : 0, side: foliage ? THREE.DoubleSide : undefined });
  if (foliage) {
    mat.transparent = false;
    mat.depthWrite = true;
    addWind(mat);
  }
  return mat;
}

function flattenModel(gltf) {
  const groups = new Map();
  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse((node) => {
    if (!node.isMesh) return;
    const geo = node.geometry.clone();
    geo.applyMatrix4(node.matrixWorld);
    const foliage = /needle|twig|leaf|fern|grass/i.test(node.material.name || '');
    const key = node.material.uuid + (foliage ? ':f' : ':s');
    if (!groups.has(key)) groups.set(key, { mat: forestMaterial(node.material, foliage), parts: [] });
    groups.get(key).parts.push(geo);
  });
  const meshes = [];
  for (const { mat, parts } of groups.values()) {
    const geo = parts.length === 1 ? parts[0] : mergeGeometries(parts, false);
    meshes.push({ geo, mat });
  }
  const box = new THREE.Box3().setFromObject(gltf.scene);
  return { meshes, height: Math.max(0.1, box.max.y - box.min.y) };
}

async function loadModel(file) {
  const gltf = await forestLoader.loadAsync(new URL(file, FOREST_DIR).href);
  return flattenModel(gltf);
}

/**
 * Load the Blender-built forest once. Returns null if the assets are missing,
 * in which case the world falls back to its procedural pines.
 */
export async function loadForestAssets() {
  if (forestCache !== undefined) return forestCache;
  try {
    const species = await Promise.all(
      ['pine_a', 'pine_b', 'pine_c', 'pine_d'].map(async (name) => ({
        near: await loadModel(name + '.glb'),
        far: await loadModel(name + '_lod.glb'),
      })),
    );
    const [fern, fernMid, fernLod, snag, grass, grassLod] = await Promise.all([
      loadModel('fern.glb'),
      loadModel('fern_mid.glb'),
      loadModel('fern_lod.glb'),
      loadModel('snag_lod.glb'),
      loadModel('grass.glb'),
      loadModel('grass_lod.glb'),
    ]);
    // Weathered dead trunks read almost white in direct sun; knock them back
    // so they sit in the forest rather than glowing.
    for (const { mat } of snag.meshes) mat.color.multiplyScalar(0.5);
    forestCache = { species, fern, fernMid, fernLod, snag, grass, grassLod };
  } catch (err) {
    console.warn('[world] forest assets unavailable, using procedural pines', err);
    forestCache = null;
  }
  return forestCache;
}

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

/* --------------------------- map state --------------------------- */

const ROAD_SAMPLES = 220;
const ROAD_HALF = 3.8;
// Nothing solid may stand closer to the trail centre-line than this.
const ROAD_CLEAR = ROAD_HALF + 2.9;

// The map the query helpers below answer for. buildWorld() replaces it, so a
// new seed is a new world.
let M = null;

function lakeRadiusAt(x, z) {
  const a = Math.atan2(z - M.lake.z, x - M.lake.x);
  const p = M.lake.shape;
  return M.lake.r * (1 + 0.14 * Math.sin(3 * a + p[0]) + 0.07 * Math.sin(5 * a + p[1]) + 0.05 * Math.sin(8 * a + p[2]));
}

function riverDistance(x, z) {
  const pts = M.riverPoints;
  let best = 1e9;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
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

/* -------------------------- height function ------------------------- */

// Terrain before the water carves its way in. Kept separate so the lake can be
// dug to a depth that actually reaches the water line on any seed.
function terrainHeight(x, z) {
  const o = M.noise;
  let h = 6.5 + fbm(x * 0.0022 + o.a, z * 0.0022 + o.b, 4) * M.relief;
  h += fbm(x * 0.0075 + o.c, z * 0.0075 + o.d, 3) * 4.2;

  const d = Math.hypot(x - M.roadCenter.x, z - M.roadCenter.y);
  const rim = smoothstep(320, 640, d);
  const ridges = Math.pow(1 - Math.abs(2 * fbm(x * 0.0032 + o.e, z * 0.0032 + o.f, 4) - 1), 1.7);
  h += rim * rim * (70 + 165 * ridges + 85 * fbm(x * 0.0017 + o.g, z * 0.0017 + o.h, 4));
  return h;
}

function baseHeight(x, z) {
  let h = terrainHeight(x, z);

  const dl = Math.hypot(x - M.lake.x, z - M.lake.z);
  const lr = lakeRadiusAt(x, z);
  h -= M.lakeDepth * (1 - smoothstep(lr * 0.36, lr * 1.13, dl));

  const dr = riverDistance(x, z);
  h -= M.riverDepth * Math.exp(-(dr * dr) / (2 * M.riverWidth * M.riverWidth));

  return h;
}

/* --------------------------- generation --------------------------- */

/**
 * Build the whole layout for one seed: trail loop, lake, river, jump,
 * gradients, checkpoint and cabin spots. Nothing here touches the scene.
 */
function generateMap(seed) {
  const s = (seed >>> 0) || 1;
  const rng = mulberry32(s);
  const rr = (a, b) => a + (b - a) * rng();

  const map = {
    seed: s,
    roadCenter: new THREE.Vector2(rr(-46, 46), rr(-46, 46)),
    relief: rr(18, 27),
    noise: {
      a: rr(-90, 90), b: rr(-90, 90), c: rr(-90, 90), d: rr(-90, 90),
      e: rr(-90, 90), f: rr(-90, 90), g: rr(-90, 90), h: rr(-90, 90),
    },
    lake: { x: 0, z: 0, r: 0, shape: [rng() * 6.28, rng() * 6.28, rng() * 6.28] },
  };
  M = map;

  // Trail: a closed loop of seeded harmonics around the map centre.
  map.harmonics = [
    { k: 3, amp: rr(30, 54), phase: rng() * Math.PI * 2 },
    { k: 5, amp: rr(10, 24), phase: rng() * Math.PI * 2 },
    { k: 2, amp: rr(12, 28), phase: rng() * Math.PI * 2 },
  ];
  const baseR = rr(242, 282);
  map.roadPoints = [];
  for (let i = 0; i < ROAD_SAMPLES; i++) {
    const a = (i / ROAD_SAMPLES) * Math.PI * 2;
    let r = baseR;
    for (const h of map.harmonics) r += h.amp * Math.sin(h.k * a + h.phase);
    map.roadPoints.push(new THREE.Vector2(
      map.roadCenter.x + Math.cos(a) * r,
      map.roadCenter.y + Math.sin(a) * r,
    ));
  }

  // Lake inside the loop, with the trail kept well clear of its shore.
  const lakeAngle = rng() * Math.PI * 2;
  let roadR = baseR;
  for (const h of map.harmonics) roadR += h.amp * Math.sin(h.k * lakeAngle + h.phase);
  map.lake.r = Math.min(rr(64, 100), Math.max(46, roadR - 96));
  const lakeDist = Math.max(30, roadR - map.lake.r - rr(46, 66));
  map.lake.x = map.roadCenter.x + Math.cos(lakeAngle) * lakeDist;
  map.lake.z = map.roadCenter.y + Math.sin(lakeAngle) * lakeDist;

  // The river crossing sits on the stretch of loop furthest from the lake, so
  // the river only crosses the trail once. Kept away from the spawn at sample 0.
  let bridgeIndex = 24;
  let bestScore = -1e9;
  for (let i = 24; i <= ROAD_SAMPLES - 24; i++) {
    const p = map.roadPoints[i];
    const score = Math.hypot(p.x - map.lake.x, p.y - map.lake.z);
    if (score > bestScore) { bestScore = score; bridgeIndex = i; }
  }
  map.bridgeIndex = bridgeIndex;
  const bridgePos = new THREE.Vector2(map.roadPoints[bridgeIndex].x, map.roadPoints[bridgeIndex].y);
  map.bridgePos = bridgePos;
  map.bridgeTangent = new THREE.Vector2().subVectors(
    map.roadPoints[(bridgeIndex + 1) % ROAD_SAMPLES],
    map.roadPoints[(bridgeIndex - 1 + ROAD_SAMPLES) % ROAD_SAMPLES],
  ).normalize();

  // The jump needs a straight run-up and a straight landing, so pull the trail
  // straight across the crossing. ±3 samples are dead straight, then it eases
  // back into the natural curve.
  {
    for (let k = -11; k <= 11; k++) {
      const i = (bridgeIndex + k + ROAD_SAMPLES) % ROAD_SAMPLES;
      const p = map.roadPoints[i];
      const s2 = (p.x - bridgePos.x) * map.bridgeTangent.x + (p.y - bridgePos.y) * map.bridgeTangent.y;
      const tx = bridgePos.x + map.bridgeTangent.x * s2;
      const tz = bridgePos.y + map.bridgeTangent.y * s2;
      const a = Math.abs(k);
      const w = a <= 3 ? 1 : Math.max(0, 1 - (a - 3) / 8);
      map.roadPoints[i] = new THREE.Vector2(lerp(p.x, tx, w), lerp(p.y, tz, w));
    }
  }

  // A loop of harmonics can bulge back toward a lake placed by radius alone, so
  // walk the lake toward the middle and shrink it until the trail is clear all
  // the way round.
  {
    const clearance = 34;
    for (let pass = 0; pass < 40; pass++) {
      let gap = 1e9;
      for (const p of map.roadPoints) gap = Math.min(gap, Math.hypot(p.x - map.lake.x, p.y - map.lake.z) - map.lake.r);
      if (gap >= clearance) break;
      const push = Math.min(0.35, (clearance - gap) / Math.max(40, map.lake.r));
      map.lake.r = Math.max(32, map.lake.r * (1 - push * 0.55));
      map.lake.x = lerp(map.lake.x, map.roadCenter.x, push * 0.7);
      map.lake.z = lerp(map.lake.z, map.roadCenter.y, push * 0.7);
    }
  }

  // Depth follows the terrain under the final lake position, so the basin
  // always reaches the water line.
  map.lakeDepth = Math.max(13, terrainHeight(map.lake.x, map.lake.z) - WORLD.waterY + 8);

  // River: lake -> crossing -> off the map.
  map.riverWidth = rr(6.8, 8.6);
  map.riverDepth = rr(12, 18);
  map.riverPoints = [];
  {
    const mid = bridgePos.clone();
    const out = mid.clone().sub(map.roadCenter).normalize();
    const dir = mid.clone().sub(new THREE.Vector2(map.lake.x, map.lake.z));
    const perp = new THREE.Vector2(-dir.y, dir.x).normalize();
    const c1 = new THREE.Vector2(map.lake.x, map.lake.z)
      .addScaledVector(dir, 0.34).addScaledVector(perp, rr(-0.22, 0.22) * dir.length());
    const c2 = new THREE.Vector2(map.lake.x, map.lake.z)
      .addScaledVector(dir, 0.68).addScaledVector(perp, rr(-0.18, 0.18) * dir.length());
    const p0 = new THREE.Vector2(map.lake.x, map.lake.z);
    for (let i = 0; i <= 14; i++) {
      const t = i / 14;
      const a = p0.clone().lerp(c1, t);
      const b = c1.clone().lerp(c2, t);
      const c = c2.clone().lerp(mid, t);
      map.riverPoints.push(a.lerp(b, t).lerp(b.clone().lerp(c, t), t));
    }
    map.riverPoints.push(mid.clone());
    for (let i = 1; i <= 8; i++) {
      const t = i / 8;
      const p = mid.clone().addScaledVector(out, t * 420);
      p.x += Math.sin(t * 5 + 1) * 28;
      p.y += Math.cos(t * 4) * 22;
      map.riverPoints.push(p);
    }
  }

  // Pre-compute a smooth height and frame for each road sample.
  map.roadH = [];
  for (let i = 0; i < ROAD_SAMPLES; i++) {
    const p = map.roadPoints[i];
    map.roadH.push(baseHeight(p.x, p.y));
  }
  // circular smoothing so the road grade is gentle
  for (let pass = 0; pass < 3; pass++) {
    const copy = map.roadH.slice();
    for (let i = 0; i < ROAD_SAMPLES; i++) {
      let sum = 0;
      for (let k = -3; k <= 3; k++) sum += copy[(i + k + ROAD_SAMPLES) % ROAD_SAMPLES];
      map.roadH[i] = sum / 7;
    }
  }
  // Kicker and landing both sit on the trail, so the road has to be level
  // across the crossing. Leaving the grade in place put a wall at the ramp
  // mouth and the trucks launched themselves sideways.
  {
    const idx = (k) => (bridgeIndex + k + ROAD_SAMPLES) % ROAD_SAMPLES;
    // Sit the deck on the average of the two banks: the raw sample at the span
    // sits down in the gorge the river carved.
    const deckY = (map.roadH[idx(-6)] + map.roadH[idx(6)]) / 2;
    for (let k = -4; k <= 4; k++) map.roadH[idx(k)] = deckY;
    for (let k = 5; k <= 12; k++) {
      const t = (k - 4) / 8;
      map.roadH[idx(k)] = lerp(deckY, map.roadH[idx(k)], t);
      map.roadH[idx(-k)] = lerp(deckY, map.roadH[idx(-k)], t);
    }
  }
  map.gorgeDepth = Math.max(16, map.roadH[bridgeIndex] - WORLD.waterY + 8);
  map.roadFrames = [];
  for (let i = 0; i < ROAD_SAMPLES; i++) {
    const p = map.roadPoints[i];
    const next = map.roadPoints[(i + 1) % ROAD_SAMPLES];
    const prev = map.roadPoints[(i - 1 + ROAD_SAMPLES) % ROAD_SAMPLES];
    const tangent = new THREE.Vector2(next.x - prev.x, next.y - prev.y).normalize();
    map.roadFrames.push({ x: p.x, z: p.y, y: map.roadH[i], tx: tangent.x, tz: tangent.y });
  }

  // Spatial hash so heightAt() is cheap.
  map.grid = new Map();
  map.gridCell = 24;
  for (let i = 0; i < map.roadFrames.length; i++) {
    const f = map.roadFrames[i];
    const cx = Math.floor(f.x / map.gridCell);
    const cz = Math.floor(f.z / map.gridCell);
    for (let ox = -1; ox <= 1; ox++) {
      for (let oz = -1; oz <= 1; oz++) {
        const k = `${cx + ox},${cz + oz}`;
        let list = map.grid.get(k);
        if (!list) { list = []; map.grid.set(k, list); }
        list.push(i);
      }
    }
  }

  // Gates spread around the loop, first one a comfortable run from the spawn.
  map.checkpointIdx = [0.08, 0.305, 0.51, 0.72, 0.915]
    .map((f) => ((Math.round(f * ROAD_SAMPLES) + Math.floor(rr(-4, 5))) % ROAD_SAMPLES + ROAD_SAMPLES) % ROAD_SAMPLES)
    // ...but never over the river jump, where a gate would be a wall.
    .map((j) => {
      const gap = Math.min(Math.abs(j - bridgeIndex), ROAD_SAMPLES - Math.abs(j - bridgeIndex));
      return gap >= 6 ? j : (bridgeIndex + 9) % ROAD_SAMPLES;
    })
    .sort((a, b) => a - b);

  // Cabins beside the trail, spread out and clear of the gates.
  map.cabinIdx = [];
  for (let attempt = 0; attempt < 40 && map.cabinIdx.length < 3; attempt++) {
    const i = Math.floor(rr(14, ROAD_SAMPLES - 14));
    if (map.cabinIdx.some((j) => Math.min(Math.abs(j - i), ROAD_SAMPLES - Math.abs(j - i)) < 34)) continue;
    if (map.checkpointIdx.some((j) => Math.min(Math.abs(j - i), ROAD_SAMPLES - Math.abs(j - i)) < 14)) continue;
    map.cabinIdx.push(i);
  }
  while (map.cabinIdx.length < 3) map.cabinIdx.push(24 + map.cabinIdx.length * 61);

  // Ramps: evenly spread kickers, kept clear of gates, cabins and the jump.
  // They sit on alternate sides of the trail and always face the direction of
  // travel, so a lap can hit all of them without turning around.
  map.rampIdx = [];
  const RAMP_COUNT = 6;
  for (let i = 0; i < RAMP_COUNT; i++) {
    const target = Math.round((i + 0.5) * ROAD_SAMPLES / RAMP_COUNT);
    let chosen = -1;
    for (let d = 0; d < 80 && chosen < 0; d++) {
      for (const cand of [target + d, target - d]) {
        const j = ((cand % ROAD_SAMPLES) + ROAD_SAMPLES) % ROAD_SAMPLES;
        const near = (list, gap) =>
          list.some((k) => Math.min(Math.abs(k - j), ROAD_SAMPLES - Math.abs(k - j)) < gap);
        if (near(map.checkpointIdx, 9) || near(map.cabinIdx, 9)) continue;
        if (near(map.rampIdx.map((r) => r.idx), 11)) continue;
        const bridgeGap = Math.min(Math.abs(map.bridgeIndex - j), ROAD_SAMPLES - Math.abs(map.bridgeIndex - j));
        if (bridgeGap < 15) continue;
        chosen = j;
        break;
      }
    }
    if (chosen < 0) continue;
    map.rampIdx.push({
      idx: chosen,
      side: i % 2 === 0 ? 1 : -1,
      length: 8.5 + rng() * 2.5,
      height: 1.5 + rng() * 0.7,
      width: 3.4,
    });
  }

  map.rand = mulberry32((s * 2654435761) >>> 0);
  M = map;
  return map;
}

/* --------------------------- map queries --------------------------- */

function nearestRoad(x, z) {
  const cell = M.gridCell;
  const k = `${Math.floor(x / cell)},${Math.floor(z / cell)}`;
  const list = M.grid.get(k);
  let best = 1e9, bestI = -1;
  if (list) {
    for (let n = 0; n < list.length; n++) {
      const f = M.roadFrames[list[n]];
      const d = (x - f.x) * (x - f.x) + (z - f.z) * (z - f.z);
      if (d < best) { best = d; bestI = list[n]; }
    }
  } else {
    for (let i = 0; i < M.roadFrames.length; i += 2) {
      const f = M.roadFrames[i];
      const d = (x - f.x) * (x - f.x) + (z - f.z) * (z - f.z);
      if (d < best) { best = d; bestI = i; }
    }
  }
  return { d: Math.sqrt(best), i: bestI, frame: bestI >= 0 ? M.roadFrames[bestI] : null };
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

  // A short, steep gorge under the river jump.
  const dBridge = Math.hypot(x - M.bridgePos.x, z - M.bridgePos.y);
  const gorge = 1 - smoothstep(3, 6, dBridge);
  if (gorge > 0) h -= gorge * (M.gorgeDepth || 16);

  // Start clearing
  const spawn = M.roadFrames[0];
  const ds = Math.hypot(x - spawn.x, z - spawn.z);
  if (ds < 30) {
    const w = 1 - smoothstep(16, 30, ds);
    h = lerp(h, M.roadH[0], w * 0.85);
  }
  return h;
}

export function surfaceAt(x, z) {
  if (!M) return 'grass';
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

function applyPhotoMap(material, diffuse, normal, repeatX, repeatY, lift = 0, bump = 0.5) {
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
    tex.anisotropy = 16;
    tex.colorSpace = THREE.SRGBColorSpace;
    material.map = tex;
    material.needsUpdate = true;
  }, undefined, () => {});
  if (normal) {
    loader.load(TEX_BASE + normal, (tex) => {
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(repeatX, repeatY);
      tex.anisotropy = 16;
      material.normalMap = tex;
      material.normalScale.set(bump, bump);
      material.needsUpdate = true;
    }, undefined, () => {});
  }
}

/* --------------------------- environment --------------------------- */

export function setupEnvironment(scene, renderer) {
  // Deep forest: no horizon, no blue sky. The fog is the main thing that
  // makes the map feel closed in; trees do the rest.
  scene.background = new THREE.Color(WORLD.fogColor);
  scene.fog = new THREE.FogExp2(WORLD.fogColor, 0.0165);

  // Image-based lighting: the forest HDR gives the car paint, chrome and glass
  // something real to reflect, and adds soft green bounce to the whole scene.
  const pmrem = new THREE.PMREMGenerator(renderer);
  new RGBELoader().load(
    new URL('../assets/textures/env_forest.hdr', import.meta.url).href,
    (hdr) => {
      hdr.mapping = THREE.EquirectangularReflectionMapping;
      const env = pmrem.fromEquirectangular(hdr).texture;
      scene.environment = env;
      scene.environmentIntensity = 0.3;
      hdr.dispose();
      pmrem.dispose();
    },
    undefined,
    () => pmrem.dispose(),
  );

  const hemi = new THREE.HemisphereLight(0xb6c79e, 0x3a3122, 1.35);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xf4e8c6, 3.45);
  sun.position.set(-150, 190, 110);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.camera.near = 10;
  sun.shadow.camera.far = 420;
  sun.shadow.camera.left = -40;
  sun.shadow.camera.right = 40;
  sun.shadow.camera.top = 40;
  sun.shadow.camera.bottom = -40;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.25;
  sun.shadow.radius = 2;
  sun.shadow.camera.updateProjectionMatrix();
  scene.add(sun);
  scene.add(sun.target);

  const fill = new THREE.DirectionalLight(0x8fa888, 0.28);
  fill.position.set(140, 90, -160);
  scene.add(fill);

  // Sky dome with a warm horizon and a soft sun bloom.
  const skyGeo = new THREE.SphereGeometry(1180, 32, 20);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      zenith: { value: new THREE.Color(0x5a6f4d) },
      horizon: { value: new THREE.Color(0x7c8a63) },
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
  floor: new THREE.Color(0x30291a),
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
  // Light columns mark the gate from far away without blocking the driving line.
  const beamMat = new THREE.MeshBasicMaterial({
    color: 0xf0c069,
    transparent: true,
    opacity: 0.09,
    side: THREE.DoubleSide,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
  });
  const beamGeo = new THREE.CylinderGeometry(0.3, 0.55, 22, 7, 1, true);
  for (const sx of [-1, 1]) {
    const beam = new THREE.Mesh(beamGeo, beamMat);
    beam.position.set(sx * 6.8, 16, 0);
    g.add(beam);
  }
  return g;
}

function buildRamp(length, height, width) {
  const g = new THREE.Group();
  const deckMat = new THREE.MeshStandardMaterial({ color: 0xa9814f, roughness: 0.9 });
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x6d5236, roughness: 0.94 });
  const stripeMat = new THREE.MeshStandardMaterial({ color: 0xe8b45a, roughness: 0.75 });
  const hw = width / 2, hl = length / 2;

  // Wedge: front edge on the ground, back edge up in the air.
  const verts = [
    -hw, 0, -hl, hw, 0, -hl, hw, height, hl,
    -hw, 0, -hl, hw, height, hl, -hw, height, hl,
    // back face
    -hw, height, hl, hw, height, hl, hw, 0, hl,
    -hw, height, hl, hw, 0, hl, -hw, 0, hl,
    // sides
    -hw, 0, -hl, -hw, height, hl, -hw, 0, hl,
    hw, 0, -hl, hw, 0, hl, hw, height, hl,
    // bottom
    -hw, 0, -hl, -hw, 0, hl, hw, 0, hl,
    -hw, 0, -hl, hw, 0, hl, hw, 0, -hl,
  ];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.computeVertexNormals();
  const deck = new THREE.Mesh(geo, deckMat);
  deck.castShadow = true;
  deck.receiveShadow = true;
  g.add(deck);

  // Side rails and painted chevrons so the kicker reads at speed.
  const slope = Math.atan2(height, length);
  for (const sx of [-1, 1]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.3, length), woodMat);
    rail.position.set(sx * hw, height * 0.5 + 0.16, 0);
    rail.rotation.x = -slope;
    rail.castShadow = true;
    g.add(rail);
  }
  for (let i = 0; i < 3; i++) {
    const t = 0.36 + i * 0.22;
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(width * 0.8, 0.05, 0.3), stripeMat);
    stripe.position.set(0, height * t + 0.03, -hl + length * t);
    stripe.rotation.x = -slope;
    g.add(stripe);
  }
  return g;
}

/* ----------------------------- world ----------------------------- */

export function buildWorld(scene, RAPIER, physicsWorld, seed = 1, forest = null) {
  const map = generateMap(seed);
  // Everything this map owns hangs off one group, so it can be torn down whole
  // when the player asks for a new map.
  const roadFrames = map.roadFrames;
  const BRIDGE_INDEX = map.bridgeIndex;
  const bridgePos = map.bridgePos;
  const LAKE = map.lake;
  const root = new THREE.Group();
  root.name = `offroad-map-${map.seed}`;
  scene.add(root);
  const add = (obj) => root.add(obj);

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
      if (rd < 13) tmpColor.lerp(COLORS.floor, 0.72 * (1 - smoothstep(ROAD_HALF, 13, rd)));
      if (y > 66) tmpColor.lerp(COLORS.rock, smoothstep(66, 112, y));
      if (y > 96) tmpColor.lerp(COLORS.snow, smoothstep(96, 142, y) * 0.9);
    }
    cols[i * 3] = tmpColor.r;
    cols[i * 3 + 1] = tmpColor.g;
    cols[i * 3 + 2] = tmpColor.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));

  const terrainMat = new THREE.MeshLambertMaterial({
    vertexColors: true,
    map: groundTex,
    color: 0xffffff,
    flatShading: true,
  });
  // The photo scan is a dark forest floor; lift it so the grass and litter
  // still read in the fog without washing out the trail.
  terrainMat.color.setScalar(1.9);
  applyPhotoMap(terrainMat, 'ground_diff.jpg', 'ground_nor.jpg', 200, 200, 162, 0.85);
  const terrain = new THREE.Mesh(geo, terrainMat);
  terrain.receiveShadow = true;
  add(terrain);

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
    roughness: 0.14,
    metalness: 0.14,
    transparent: true,
    opacity: 0.92,
    normalMap: normalTex,
    normalScale: new THREE.Vector2(0.42, 0.42),
    envMapIntensity: 0.85,
  });
  const water = new THREE.Mesh(new THREE.PlaneGeometry(WORLD.size + 300, WORLD.size + 300, 1, 1), waterMat);
  water.rotation.x = -Math.PI / 2;
  water.position.y = WORLD.waterY;
  water.receiveShadow = true;
  add(water);

  // A second, still layer reads as the lake bed edge far away
  const deep = new THREE.Mesh(
    new THREE.CircleGeometry(LAKE.r * 2.1, 24),
    new THREE.MeshStandardMaterial({ color: 0x2d5451, roughness: 0.4, transparent: true, opacity: 0.55 }),
  );
  deep.rotation.x = -Math.PI / 2;
  deep.position.set(LAKE.x, WORLD.waterY - 0.06, LAKE.z);
  add(deep);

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
      // Only leave the span the jump covers: any more and there is a hole
      // between the last ribbon quad and the ramp lip.
      if (nearBridge <= 1) continue;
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
    const roadMat = new THREE.MeshLambertMaterial({
      map: dirtTex, color: 0xf0c89a,
    });
    applyPhotoMap(roadMat, 'road_dirt_diff.jpg', 'road_dirt_nor.jpg', 1, 1, 0, 1.0);
    const road = new THREE.Mesh(rg, roadMat);
    road.receiveShadow = true;
    add(road);

    // Loose gravel shoulders: the strip where the trail wears into the verge.
    {
      const shoulderMat = new THREE.MeshLambertMaterial({ color: 0xb3a894, side: THREE.DoubleSide });
      applyPhotoMap(shoulderMat, 'road_gravel_diff.jpg', 'road_gravel_nor.jpg', 1, 1, 0, 0.8);
      const pos = [];
      const uvs = [];
      const norms = [];
      const ind = [];
      for (const side of [-1, 1]) {
        const base = pos.length / 3;
        for (let i = 0; i <= N; i++) {
          const f = roadFrames[i % N];
          const nx = -f.tz, nz = f.tx;
          const inner = side * (ROAD_HALF + 0.2);
          const outer = side * (ROAD_HALF + 2.1);
          pos.push(f.x + nx * inner, f.y + 0.075, f.z + nz * inner);
          pos.push(f.x + nx * outer, f.y - 0.05, f.z + nz * outer);
          uvs.push(0, (i / N) * 300, 1.6, (i / N) * 300);
          norms.push(0, 1, 0, 0, 1, 0);
        }
        for (let i = 0; i < N; i++) {
          const k = base + i * 2;
          ind.push(k, k + 2, k + 1, k + 1, k + 2, k + 3);
        }
      }
      const sg = new THREE.BufferGeometry();
      sg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      sg.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      sg.setAttribute('normal', new THREE.Float32BufferAttribute(norms, 3));
      sg.setIndex(ind);
      const shoulder = new THREE.Mesh(sg, shoulderMat);
      shoulder.receiveShadow = true;
      add(shoulder);
    }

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
        if (i < N && nearBridge > 1) {
          const a = i * 2;
          rind.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
        }
      }
      const rutGeo = new THREE.BufferGeometry();
      rutGeo.setAttribute('position', new THREE.Float32BufferAttribute(ruts, 3));
      rutGeo.setIndex(rind);
      rutGeo.computeVertexNormals();
      const rut = new THREE.Mesh(rutGeo, new THREE.MeshLambertMaterial({
        color: 0x2a2118, transparent: true, opacity: 0.55, depthWrite: false,
      }));
      rut.receiveShadow = true;
      add(rut);
    }
  }

  /* ---- river jump: the bridge is gone, the trail leaps the gorge ---- */
  const ramps = [];
  const jump = { x: bridgePos.x, z: bridgePos.y, y: 0, yaw: 0 };
  {
    const bf = roadFrames[BRIDGE_INDEX];
    const tx = bf.tx, tz = bf.tz;
    const yaw = Math.atan2(tx, tz);
    const width = 8.2;
    const lip = 6;      // canyon edge, where the kicker ends
    const run = 9;      // ramp length
    const rise = 3.2;   // lip height
    // The trail is levelled across the crossing, so both lips sit on the road
    // height. heightAt() here would read the carved canyon floor instead.
    jump.y = bf.y;
    jump.yaw = yaw;

    const placeJumpRamp = (dirX, dirZ, fromDist, toDist, rise) => {
      const x0 = bridgePos.x + dirX * fromDist;
      const z0 = bridgePos.y + dirZ * fromDist;
      const x1 = bridgePos.x + dirX * toDist;
      const z1 = bridgePos.y + dirZ * toDist;
      const y0 = bf.y + 0.02;
      const y1 = bf.y + 0.02;
      const length = Math.abs(toDist - fromDist);
      const rampYaw = Math.atan2(x1 - x0, z1 - z0);
      const ramp = buildRamp(length, rise, width);
      ramp.position.set(x0, y0, z0);
      ramp.rotation.set(-Math.atan2(y1 - y0, length), rampYaw, 0, 'YXZ');
      add(ramp);

      const d = new THREE.Vector3(x1 - x0, y1 + rise - y0, z1 - z0);
      const pitch = Math.atan2(d.y, Math.hypot(d.x, d.z));
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-pitch, rampYaw, 0, 'YXZ'));
      const normal = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
      const centre = new THREE.Vector3(x0, y0, z0).addScaledVector(d, 0.5).addScaledVector(normal, -0.11);
      physicsWorld.createCollider(
        RAPIER.ColliderDesc.cuboid(width / 2, 0.12, d.length() / 2)
          .setTranslation(centre.x, centre.y, centre.z)
          .setRotation(q)
          .setFriction(1.05),
        staticBody,
      );
    };

    // One kicker on the approach; the far bank is flat trail. A landing ramp
    // there would be a wall for anything but a huge jump.
    placeJumpRamp(tx, tz, -lip - run, -lip, rise);
    ramps.push({ x: bridgePos.x - tx * (lip + run / 2), z: bridgePos.y - tz * (lip + run / 2), y: jump.y, yaw, length: run, height: rise });

    // A board on the approach so the jump is not a surprise.
    const sign = new THREE.Group();
    const pole = new THREE.Mesh(
      new THREE.CylinderGeometry(0.09, 0.11, 2.6, 6),
      new THREE.MeshStandardMaterial({ color: 0x5a4329, roughness: 0.95 }),
    );
    pole.position.y = 1.3;
    sign.add(pole);
    const board = new THREE.Mesh(
      new THREE.BoxGeometry(2.4, 1.0, 0.1),
      new THREE.MeshStandardMaterial({ map: makeSignTexture('JUMP'), roughness: 0.9 }),
    );
    board.position.y = 2.1;
    sign.add(board);
    const sx = -tz, sz = tx;
    const sxp = bridgePos.x - tx * (lip + run + 6) + sx * 8.4;
    const szp = bridgePos.y - tz * (lip + run + 6) + sz * 8.4;
    sign.position.set(sxp, heightAt(sxp, szp), szp);
    sign.lookAt(bridgePos.x, sign.position.y, bridgePos.y);
    sign.rotation.y += Math.PI;
    add(sign);

    // Where to put a truck that came up short: a clear run-up on the near bank.
    const sx2 = bridgePos.x - tx * 46;
    const sz2 = bridgePos.y - tz * 46;
    jump.start = { x: sx2, y: heightAt(sx2, sz2) + 1.4, z: sz2, yaw };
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
      new THREE.MeshStandardMaterial({ map: makeSignTexture(`TRAIL ${String(map.seed % 100).padStart(2, '0')}`), roughness: 0.9 }),
    );
    board.position.y = 2.2;
    post.add(board);
    const nx = -spawn.tz, nz = spawn.tx;
    post.position.set(spawn.x + nx * 8.4, heightAt(spawn.x + nx * 8.4, spawn.z + nz * 8.4), spawn.z + nz * 8.4);
    post.lookAt(spawn.x, post.position.y, spawn.z);
    post.rotation.y += Math.PI;
    add(post);
  }

  /* ---- vegetation ---- */
  const rand = map.rand;
  const cabinSpots = [];
  const cabinAnchors = map.cabinIdx.map((idx, i) => ({
    idx,
    side: i % 2 === 0 ? 1 : -1,
    offset: 28 + rand() * 14,
  }));
  for (const anchor of cabinAnchors) {
    const f = roadFrames[anchor.idx];
    const nx = -f.tz * anchor.side, nz = f.tx * anchor.side;
    const x = f.x + nx * anchor.offset;
    const z = f.z + nz * anchor.offset;
    cabinSpots.push({ x, z, y: heightAt(x, z), yaw: Math.atan2(f.tx, f.tz) + (anchor.side > 0 ? 1.6 : -1.6) });
  }

  // Dense conifer forest: a solid wall of trees 9-25 m off the trail on both
  // sides, then a looser band behind it. With the fog this closes the world
  // off a few metres past the verge.
  const speciesSpots = [[], [], [], []];
  // Trees past this distance from the trail get the low-poly version: the
  // player never leaves the trail, so it doubles as distance from the camera.
  const speciesFar = [[], [], [], []];
  const trunkColliders = [];
  const blocked = (x, z) => {
    if (riverDistance(x, z) < 10) return true;
    if (Math.hypot(x - bridgePos.x, z - bridgePos.y) < 17) return true;
    if (cabinSpots.some((c) => Math.hypot(x - c.x, z - c.z) < 12)) return true;
    return nearestRoad(x, z).d < ROAD_CLEAR;
  };
  const plant = (x, z, collide) => {
    if (blocked(x, z)) return;
    const h = heightAt(x, z);
    if (h < WORLD.waterY + 1.0 || h > 98) return;
    const s = 0.72 + rand() * 0.62;
    const v = Math.floor(rand() * speciesSpots.length);
    const spot = { x, y: h, z, s, rot: rand() * 6.283 };
    speciesSpots[v].push(spot);
    speciesFar[v].push(spot);
    if (collide) trunkColliders.push({ x, y: h, z, s });
  };

  for (let i = 0; i < ROAD_SAMPLES; i++) {
    const f = roadFrames[i];
    const nearBridge = Math.min(Math.abs(i - BRIDGE_INDEX), ROAD_SAMPLES - Math.abs(i - BRIDGE_INDEX));
    if (nearBridge <= 4) continue;
    for (const side of [-1, 1]) {
      for (let k = 0; k < 3; k++) {
        const off = 8.2 + k * 5.6 + rand() * 3.2;
        const along = (rand() - 0.5) * 5;
        plant(
          f.x - f.tz * off * side + f.tx * along,
          f.z + f.tx * off * side + f.tz * along,
          off < 24,
        );
      }
    }
  }
  {
    // Saplings and young growth right at the verge close the gaps between the
    // big trunks, so the trail feels cut through the forest rather than beside it.
    for (let i = 0; i < ROAD_SAMPLES * 3 && speciesSpots[3].length < 900; i++) {
      const f = roadFrames[Math.floor(rand() * ROAD_SAMPLES)];
      const side = rand() < 0.5 ? 1 : -1;
      const off = 6.4 + rand() * 5.6;
      const x = f.x - f.tz * off * side + (rand() - 0.5) * 3;
      const z = f.z + f.tx * off * side + (rand() - 0.5) * 3;
      if (blocked(x, z)) continue;
      const h = heightAt(x, z);
      if (h < WORLD.waterY + 0.8) continue;
      const sprout = { x, y: h, z, s: 0.3 + rand() * 0.26, rot: rand() * 6.283 };
      speciesSpots[3].push(sprout);
      speciesFar[3].push(sprout);
    }
  }
  {
    // Fill the rest of the map so the horizon is forest in every direction,
    // not just a ring either side of the trail.
    let count = 0;
    for (let i = 0; i < 9000 && count < 1500; i++) {
      const a = rand() * Math.PI * 2;
      const r = Math.sqrt(rand()) * 690;
      const before = speciesSpots.reduce((n, list) => n + list.length, 0);
      plant(Math.cos(a) * r, Math.sin(a) * r, false);
      if (speciesSpots.reduce((n, list) => n + list.length, 0) > before) count++;
    }
  }
  {
    let total = speciesSpots.reduce((n, list) => n + list.length, 0);
    for (let tries = 0; tries < 6000 && total < 3200; tries++) {
      const f = roadFrames[Math.floor(rand() * ROAD_SAMPLES)];
      const side = rand() < 0.5 ? 1 : -1;
      const off = 27 + rand() * 52;
      plant(f.x - f.tz * off * side, f.z + f.tx * off * side, false);
      total = speciesSpots.reduce((n, list) => n + list.length, 0);
    }
  }

  const tint = new THREE.Color();
  const up = new THREE.Vector3(0, 1, 0);
  // Far chunks are hidden by hand once they are past the fog, which keeps the
  // renderer from shading ground that reads as flat fog anyway.
  const farCull = [];
  // Forest draw distance, in metres. Lowered by the low quality preset, where
  // the fog is thicker to cover the shorter view.
  let cullReach = 120;
  // Full-detail geometry only inside this radius; the cheap LOD covers the rest.
  const LOD_NEAR = 60;
  const drawChunked = (assets, list, size, castShadow, lod = 1, nearReach = 0) => {
    if (!assets || !list.length) return;
    // One instanced mesh per spatial cell: the renderer can then frustum-cull
    // whole cells behind the truck instead of submitting the entire forest.
    const cells = new Map();
    for (const t of list) {
      const key = Math.floor(t.x / size) + ':' + Math.floor(t.z / size);
      let arr = cells.get(key);
      if (!arr) cells.set(key, (arr = []));
      arr.push(t);
    }
    const q = new THREE.Quaternion();
    const p = new THREE.Vector3();
    const sc = new THREE.Vector3();
    const m = new THREE.Matrix4();
    for (const arr of cells.values()) {
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const t of arr) {
        if (t.x < minX) minX = t.x;
        if (t.x > maxX) maxX = t.x;
        if (t.z < minZ) minZ = t.z;
        if (t.z > maxZ) maxZ = t.z;
      }
      const cx = (minX + maxX) / 2;
      const cz = (minZ + maxZ) / 2;
      const radius = Math.hypot(maxX - minX, maxZ - minZ) / 2 + 12;
      for (const { geo, mat } of assets.meshes) {
        const mesh = new THREE.InstancedMesh(geo, mat, arr.length);
        arr.forEach((t, i) => {
          q.setFromAxisAngle(up, t.rot);
          sc.set(t.s, t.s * (0.92 + (i % 5) * 0.04), t.s);
          p.set(t.x, t.y - 0.12, t.z);
          m.compose(p, q, sc);
          mesh.setMatrixAt(i, m);
          const r = rand();
          tint.setRGB(0.84 + r * 0.24, 0.88 + r * 0.2, 0.82 + r * 0.22);
          mesh.setColorAt(i, tint);
        });
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        mesh.castShadow = castShadow;
        mesh.receiveShadow = true;
        mesh.frustumCulled = true;
        mesh.computeBoundingSphere();
        add(mesh);
        farCull.push({ mesh, x: cx, z: cz, r: radius, lod, nr: nearReach || LOD_NEAR });
      }
    }
  };

  if (forest) {
    for (let v = 0; v < speciesSpots.length; v++) {
      drawChunked(forest.species[v].near, speciesSpots[v], 40, true, 0);
      drawChunked(forest.species[v].far, speciesFar[v], 90, false, 1);
    }
  } else {
    // Fallback if the GLBs cannot be fetched: the old low-poly pines.
    const pineGeos = [pineGeometry(0), pineGeometry(1), pineGeometry(2)];
    const pineMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0, flatShading: true });
    for (let v = 0; v < 3; v++) {
      const list = speciesSpots[v].concat(speciesFar[v]);
      if (!list.length) continue;
      const mesh = new THREE.InstancedMesh(pineGeos[v], pineMat, list.length);
      list.forEach((t, i) => {
        const q = new THREE.Quaternion().setFromAxisAngle(up, t.rot);
        mesh.setMatrixAt(i, new THREE.Matrix4().compose(
          new THREE.Vector3(t.x, t.y - 0.1, t.z),
          q,
          new THREE.Vector3(t.s, t.s, t.s),
        ));
      });
      mesh.instanceMatrix.needsUpdate = true;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      add(mesh);
    }
  }

  if (forest) {
    // Ground layer: fern clumps hug the verge, cheaper fern cards fill the
    // forest floor further out, dead logs lie in the bracken.
    const fernSpots = [];
    for (let i = 0; i < ROAD_SAMPLES * 6 && fernSpots.length < 420; i++) {
      const f = roadFrames[Math.floor(rand() * ROAD_SAMPLES)];
      const side = rand() < 0.5 ? 1 : -1;
      const off = 6.2 + rand() * 10;
      const x = f.x - f.tz * off * side + (rand() - 0.5) * 4;
      const z = f.z + f.tx * off * side + (rand() - 0.5) * 4;
      if (nearestRoad(x, z).d < ROAD_HALF + 1.1) continue;
      if (blocked(x, z)) continue;
      const h = heightAt(x, z);
      if (h < WORLD.waterY + 0.6) continue;
      fernSpots.push({ x, y: h, z, s: 0.8 + rand() * 1.1, rot: rand() * 6.283 });
    }
    drawChunked(forest.fernMid, fernSpots, 44, false, 0);
    drawChunked(forest.fernLod, fernSpots, 90, false, 1);

    const fernFar = [];
    // Ferns past the near band use the cheap card, so density costs little.
    for (let i = 0; i < 6000 && fernFar.length < 1100; i++) {
      const f = roadFrames[Math.floor(rand() * ROAD_SAMPLES)];
      const side = rand() < 0.5 ? 1 : -1;
      const off = 16 + rand() * 60;
      const x = f.x - f.tz * off * side + (rand() - 0.5) * 10;
      const z = f.z + f.tx * off * side + (rand() - 0.5) * 10;
      if (nearestRoad(x, z).d < ROAD_HALF + 1.2) continue;
      const h = heightAt(x, z);
      if (h < WORLD.waterY + 1.2 || h > 90) continue;
      fernFar.push({ x, y: h, z, s: 0.9 + rand() * 1.3, rot: rand() * 6.283 });
    }
    drawChunked(forest.fernLod, fernFar, 120, false, 1);

    // Boulders break up sightlines along the verge.
    const rockGeo = (() => {
      const g = new THREE.IcosahedronGeometry(1, 0).toNonIndexed();
      const p = g.attributes.position;
      const v = new THREE.Vector3();
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i);
        const n = hash2(Math.round(v.x * 7 + 11), Math.round(v.z * 7 + v.y * 5));
        p.setXYZ(i, v.x * (0.8 + n * 0.5), v.y * (0.55 + n * 0.4), v.z * (0.8 + n * 0.5));
      }
      g.computeVertexNormals();
      return g;
    })();
    const rockMat = new THREE.MeshLambertMaterial({ color: 0x4b4840, flatShading: true });
    const rockAsset = { meshes: [{ geo: rockGeo, mat: rockMat }] };
    const rocks = [];
    for (let i = 0; i < ROAD_SAMPLES * 2 && rocks.length < 300; i++) {
      const f = roadFrames[Math.floor(rand() * ROAD_SAMPLES)];
      const side = rand() < 0.5 ? 1 : -1;
      const off = 5.6 + rand() * 16;
      const x = f.x - f.tz * off * side + (rand() - 0.5) * 5;
      const z = f.z + f.tx * off * side + (rand() - 0.5) * 5;
      if (nearestRoad(x, z).d < ROAD_HALF + 0.9) continue;
      if (Math.hypot(x - bridgePos.x, z - bridgePos.y) < 18) continue;
      const h = heightAt(x, z);
      if (h < WORLD.waterY + 0.8) continue;
      const s = 0.45 + rand() * 1.5;
      rocks.push({ x, y: h - 0.32 * s, z, s, rot: rand() * 6.283 });
      if (s > 1.0) {
        physicsWorld.createCollider(
          RAPIER.ColliderDesc.ball(Math.max(0.5, 0.7 * s)).setTranslation(x, h + 0.35 * s, z),
          staticBody,
        );
      }
    }
    drawChunked(rockAsset, rocks, 100, false);

    // Grass: real tapered blades, dense on the verge and thinning into the
    // trees. Near tufts use the 26-blade model, everything else the 7-blade one.
    const grassSpots = [];
    for (let i = 0; i < ROAD_SAMPLES * 22 && grassSpots.length < 15000; i++) {
      const f = roadFrames[Math.floor(rand() * ROAD_SAMPLES)];
      const side = rand() < 0.5 ? 1 : -1;
      const off = 4.5 + rand() * 9;
      const x = f.x - f.tz * off * side + (rand() - 0.5) * 3.2;
      const z = f.z + f.tx * off * side + (rand() - 0.5) * 3.2;
      if (nearestRoad(x, z).d < ROAD_HALF + 0.2) continue;
      if (Math.hypot(x - bridgePos.x, z - bridgePos.y) < 14) continue;
      const h = heightAt(x, z);
      if (h < WORLD.waterY + 0.5) continue;
      const s = 0.9 + rand() * 0.9;
      grassSpots.push({ x, y: h, z, s, rot: rand() * 6.283 });
      // A second, smaller tuft beside the first: clumps, not polka dots.
      if (rand() < 0.85) {
        grassSpots.push({
          x: x + (rand() - 0.5) * 0.9,
          y: heightAt(x, z),
          z: z + (rand() - 0.5) * 0.9,
          s: s * (0.6 + rand() * 0.5),
          rot: rand() * 6.283,
        });
      }
    }
    drawChunked(forest.grass, grassSpots, 18, false, 0, 26);
    drawChunked(forest.grassLod, grassSpots, 60, false, 1);

    const grassWild = [];
    for (let i = 0; i < 5000 && grassWild.length < 1000; i++) {
      const f = roadFrames[Math.floor(rand() * ROAD_SAMPLES)];
      const side = rand() < 0.5 ? 1 : -1;
      const off = 12 + rand() * 42;
      const x = f.x - f.tz * off * side + (rand() - 0.5) * 8;
      const z = f.z + f.tx * off * side + (rand() - 0.5) * 8;
      if (nearestRoad(x, z).d < ROAD_HALF + 1.2) continue;
      const h = heightAt(x, z);
      if (h < WORLD.waterY + 0.8 || h > 92) continue;
      grassWild.push({ x, y: h, z, s: 0.7 + rand() * 0.9, rot: rand() * 6.283 });
    }
    drawChunked(forest.grassLod, grassWild, 60, false, 1);

    const logs = [];
    for (let i = 0; i < 900 && logs.length < 48; i++) {
      const f = roadFrames[Math.floor(rand() * ROAD_SAMPLES)];
      const side = rand() < 0.5 ? 1 : -1;
      const off = 8 + rand() * 22;
      const x = f.x - f.tz * off * side;
      const z = f.z + f.tx * off * side;
      if (Math.hypot(x - bridgePos.x, z - bridgePos.y) < 20) continue;
      if (nearestRoad(x, z).d < ROAD_HALF + 2) continue;
      const h = heightAt(x, z);
      if (h < WORLD.waterY + 0.8) continue;
      logs.push({ x, y: h + 0.35, z, s: 0.8 + rand() * 0.6, rot: rand() * 6.283 });
    }
    drawChunked(forest.snag, logs, 120, false);
  }

  for (const t of trunkColliders) {
    physicsWorld.createCollider(
      RAPIER.ColliderDesc.cylinder(3.4 * t.s, 0.4 * t.s).setTranslation(t.x, t.y + 3.4 * t.s, t.z),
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
    add(mesh);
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
    add(reedMesh);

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
    add(stoneMesh);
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
    add(dock);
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
    add(mesh);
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
      add(rock);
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
    const tint = new THREE.Color();
    list.forEach((g, i) => {
      m.compose(
        new THREE.Vector3(g.x, g.y - 0.05, g.z),
        new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), g.rot),
        new THREE.Vector3(g.s, g.s, g.s),
      );
      mesh.setMatrixAt(i, m);
      const r = rand();
      tint.setRGB(0.78 + r * 0.36, 0.86 + r * 0.24, 0.7 + r * 0.3);
      mesh.setColorAt(i, tint);
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.receiveShadow = true;
    add(mesh);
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
    add(mesh);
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
    add(log);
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
    add(cabin);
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
    add(fence);
  }

  /* ---- checkpoints ---- */
  const checkpointIdx = map.checkpointIdx;
  const checkpoints = checkpointIdx.map((idx, n) => {
    const f = roadFrames[idx];
    const gate = buildGate(n + 1);
    gate.position.set(f.x, f.y + 0.05, f.z);
    gate.rotation.y = Math.atan2(f.tx, f.tz);
    add(gate);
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

  /* ---- trail kickers ---- */
  for (const spot of map.rampIdx) {
    const f = roadFrames[spot.idx];
    const nx = -f.tz * spot.side, nz = f.tx * spot.side;
    const off = ROAD_HALF - 2.2;
    const cx = f.x + nx * off;
    const cz = f.z + nz * off;
    const fx = cx - f.tx * (spot.length / 2);
    const fz = cz - f.tz * (spot.length / 2);
    const bx = cx + f.tx * (spot.length / 2);
    const bz = cz + f.tz * (spot.length / 2);
    const frontY = heightAt(fx, fz) + 0.02;
    const backY = heightAt(bx, bz) + 0.02;
    const yaw = Math.atan2(f.tx, f.tz);
    const roadPitch = Math.atan2(backY - frontY, spot.length);

    const ramp = buildRamp(spot.length, spot.height, spot.width);
    ramp.position.set(fx, frontY, fz);
    ramp.rotation.set(-roadPitch, yaw, 0, 'YXZ');
    add(ramp);

    // Solid sloped slab from the front bottom edge to the raised back edge.
    const d = new THREE.Vector3(bx - fx, backY + spot.height - frontY, bz - fz);
    const pitch = Math.atan2(d.y, Math.hypot(d.x, d.z));
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-pitch, yaw, 0, 'YXZ'));
    const normal = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
    const centre = new THREE.Vector3(fx, frontY, fz).addScaledVector(d, 0.5).addScaledVector(normal, -0.11);
    physicsWorld.createCollider(
      RAPIER.ColliderDesc.cuboid(spot.width / 2, 0.12, d.length() / 2)
        .setTranslation(centre.x, centre.y, centre.z)
        .setRotation(q)
        .setFriction(1.05),
      staticBody,
    );
    ramps.push({ x: cx, z: cz, y: frontY, yaw, length: spot.length, height: spot.height });
  }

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
    add(mesh);
    coins.push({ id: coinId++, x, y, z, mesh, collected: false });
  };
  for (let i = 0; i < 34; i++) {
    const f = roadFrames[(i * 6 + 4) % ROAD_SAMPLES];
    const nx = -f.tz, nz = f.tx;
    const side = i % 2 === 0 ? 1 : -1;
    const cx = f.x + nx * side * 2.3, cz = f.z + nz * side * 2.3;
    // No coins buried inside a ramp deck.
    if (ramps.some((r) => Math.hypot(cx - r.x, cz - r.z) < r.length * 0.75)) continue;
    addCoin(cx, cz);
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
  const summit = highestPointNear(map.roadCenter.x, map.roadCenter.y, 300);
  const landmarks = [
    { id: 'jump', name: 'River Jump', x: jump.x, z: jump.z },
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
    seed: map.seed,
    root,
    spawn,
    waterY: WORLD.waterY,
    heightAt,
    surfaceAt,
    water,
    terrain,
    bridgePos,
    jump,
    ramps,
    checkpoints,
    ramps,
    coins,
    landmarks,
    cabins: cabinSpots,
    minimap,
    roadFrames,
    lake: LAKE,
    sunTarget: null,
    /**
     * Quality preset hook: the low preset trades draw distance for frame rate
     * and thickens the fog so the shorter view is not obvious.
     */
    setQuality(q) {
      const high = q === 'high';
      cullReach = high ? 120 : 70;
      if (scene.fog) scene.fog.density = high ? 0.0165 : 0.03;
    },

    /**
     * Hide forest chunks the fog has already swallowed. At 175 m the fog is
     * opaque, so culling here costs nothing visually and skips whole cells of
     * trees that would otherwise be shaded and discarded.
     */
    cull(cam) {
      for (const c of farCull) {
        const dx = c.x - cam.x;
        const dz = c.z - cam.z;
        const d2 = dx * dx + dz * dz;
        // Detail level 0 only near the camera; level 1 out to the fog line.
        const reach = c.lod === 0 ? c.nr : cullReach + Math.min(c.r, 30);
        c.mesh.visible = d2 < reach * reach;
      }
    },
    logs,
    dispose() {
      scene.remove(root);
      root.traverse((o) => {
        if (!o.isMesh && !o.isPoints) return;
        if (o.geometry) o.geometry.dispose();
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const mat of mats) {
          if (!mat) continue;
          for (const key of ['map', 'normalMap', 'alphaMap', 'emissiveMap']) mat[key]?.dispose?.();
          mat.dispose();
        }
      });
    },
  };
}

/* ------------------------ world query helpers ------------------------ */

function lakeShorePoint() {
  const lake = M.lake;
  for (let a = 0; a < Math.PI * 2; a += 0.2) {
    for (let r = lake.r * 0.4; r < lake.r * 2 + 40; r += 4) {
      const x = lake.x + Math.cos(a) * r;
      const z = lake.z + Math.sin(a) * r;
      if (heightAt(x, z) > WORLD.waterY + 1.4) return { x, z };
    }
  }
  return { x: lake.x + lake.r + 20, z: lake.z };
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
