/* =====================================================================
   TEXAS HOLD'EM — things on the felt
   Cards with real thickness, clay chips, dealer puck and blind markers.
   ===================================================================== */

import * as THREE from 'three';
import { RoundedBoxGeometry } from '../../../vendor/three/RoundedBoxGeometry.js';
import {
  cardFaceTexture, cardBackTexture, chipTextures, makePuckTexture
} from './assets.js';
import { tween, easeOutCubic } from './tween.js';

// Standard poker card: 63.5 x 88.9 mm, 0.5 mm stock.
export const CARD_WIDTH = 0.0635;
export const CARD_HEIGHT = 0.0889;

const bodyGeometry = new RoundedBoxGeometry(CARD_WIDTH, CARD_HEIGHT, 0.0007, 1, 0.0016);
const faceGeometry = new THREE.PlaneGeometry(CARD_WIDTH * 0.965, CARD_HEIGHT * 0.967);
const bodyMaterial = new THREE.MeshStandardMaterial({ color: '#d8cbb8', roughness: 0.78 });
const backMaterial = new THREE.MeshStandardMaterial({
  map: cardBackTexture(), transparent: true, roughness: 0.58, metalness: 0.02
});
const faceMaterialCache = new Map();

function faceMaterial(card) {
  if (!faceMaterialCache.has(card.id)) {
    faceMaterialCache.set(card.id, new THREE.MeshBasicMaterial({
      map: cardFaceTexture(card), color: '#f2eadb', transparent: true, toneMapped: false
    }));
  }
  return faceMaterialCache.get(card.id);
}

const glowGeometry = new THREE.RingGeometry(0.045, 0.058, 32);
const glowMaterial = new THREE.MeshBasicMaterial({
  color: '#e7c27b', transparent: true, opacity: 0.55,
  blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide
});

export function createCard(card, faceUp = true) {
  const root = new THREE.Group();
  root.rotation.order = 'YXZ';
  root.rotation.x = -Math.PI / 2;
  const inner = new THREE.Group();
  root.add(inner);

  const body = new THREE.Mesh(bodyGeometry, bodyMaterial);
  body.castShadow = true;
  body.receiveShadow = true;
  inner.add(body);

  const front = new THREE.Mesh(faceGeometry, faceMaterial(card));
  front.position.z = 0.001;
  front.receiveShadow = true;
  inner.add(front);

  const back = new THREE.Mesh(faceGeometry, backMaterial);
  back.position.z = -0.001;
  back.rotation.y = Math.PI;
  inner.add(back);

  const glow = new THREE.Mesh(glowGeometry, glowMaterial.clone());
  glow.position.z = -0.0012;
  glow.scale.set(0.95, 1.32, 1);
  glow.visible = false;
  root.add(glow);

  root.userData = {
    card,
    inner,
    front,
    back,
    glow,
    faceUp,
    baseY: 0,
    baseYaw: 0,
    highlighted: false,
    ringPhase: Math.random() * 6
  };
  setCardFace(root, faceUp);
  return root;
}

export function setCardFace(cardObject, faceUp) {
  const data = cardObject.userData;
  data.faceUp = faceUp;
  data.front.visible = faceUp;
  data.back.visible = !faceUp;
  data.inner.rotation.y = faceUp ? 0 : Math.PI;
}

export function flipCard(cardObject, faceUp, options = {}) {
  const data = cardObject.userData;
  if (data.faceUp === faceUp) return;
  const start = data.inner.rotation.y;
  const target = faceUp ? 0 : Math.PI;
  const baseY = data.baseY || cardObject.position.y;
  const duration = options.duration || 0.42;
  let swapped = false;
  tween({
    duration,
    delay: options.delay || 0,
    ease: (t) => t,
    onUpdate: (eased) => {
      data.inner.rotation.y = start + (target - start) * eased;
      cardObject.position.y = baseY + Math.sin(eased * Math.PI) * 0.012;
      if (!swapped && eased >= 0.5) {
        swapped = true;
        data.front.visible = faceUp;
        data.back.visible = !faceUp;
        data.faceUp = faceUp;
      }
    },
    onDone: () => {
      cardObject.position.y = baseY;
      data.inner.rotation.y = target;
      data.front.visible = faceUp;
      data.back.visible = !faceUp;
      data.faceUp = faceUp;
      if (options.onDone) options.onDone();
    }
  });
}

export function highlightCard(cardObject, on = true) {
  if (!cardObject) return;
  cardObject.userData.highlighted = on;
  cardObject.userData.glow.visible = on;
}

/* ---------- lathed clay ------------------------------------------------
   Chips and the dealer button are one 2D profile swept round: a rounded rim,
   a flat ring, then a shallow recessed inlay the value sits in. That profile
   is what makes a disc read as a chip. tools/blender/poker_models.py carries
   the same numbers and exports models/poker-chip.glb and dealer-button.glb.
   --------------------------------------------------------------------- */

const CHIP_SPEC = {
  radius: 0.0195, thickness: 0.0033, bevel: 0.00055,
  inlayRadius: 0.014, inlayDepth: 0.00035, segments: 24
};
const PUCK_SPEC = {
  radius: 0.025, thickness: 0.008, bevel: 0.0011,
  inlayRadius: 0.0195, inlayDepth: 0.0004, segments: 24
};
const BEVEL_STEPS = 3;

function bevelArc(cx, cy, radius, start, end) {
  const points = [];
  for (let i = 1; i <= BEVEL_STEPS; i++) {
    const angle = start + (end - start) * (i / BEVEL_STEPS);
    points.push([
      cx + radius * Math.cos(angle), cy + radius * Math.sin(angle),
      Math.cos(angle), Math.sin(angle)
    ]);
  }
  return points;
}

// Bottom to top: [radius, height, normal radius, normal height].
function latheProfile(spec) {
  const { radius, thickness, bevel, inlayRadius, inlayDepth } = spec;
  const half = thickness / 2;
  return [
    ['bottom', [[0, -half, 0, -1], [radius - bevel, -half, 0, -1]]],
    ['side', bevelArc(radius - bevel, -half + bevel, bevel, -Math.PI / 2, 0)],
    ['side', [[radius, -half + bevel, 1, 0], [radius, half - bevel, 1, 0]]],
    ['side', bevelArc(radius - bevel, half - bevel, bevel, 0, Math.PI / 2)],
    ['top', [[radius - bevel, half, 0, 1], [inlayRadius, half, 0, 1]]],
    ['top', [[inlayRadius, half, -1, 0], [inlayRadius, half - inlayDepth, -1, 0]]],
    ['top', [[inlayRadius, half - inlayDepth, 0, 1], [0, half - inlayDepth, 0, 1]]]
  ];
}

function lathe(spec) {
  const half = spec.thickness / 2;
  const positions = [];
  const normals = [];
  const uvs = [];
  const buckets = [[], [], []]; // edge, top, underside — the chip material order

  const push = (r, height, nr, ny, angle, part) => {
    const sin = Math.sin(angle);
    const cos = Math.cos(angle);
    const x = r * sin;
    const z = r * cos;
    positions.push(x, height, z);
    normals.push(nr * sin, ny, nr * cos);
    // same UVs the cylinder these replace used, so the painted faces still fit
    if (part === 'side') uvs.push(angle / (Math.PI * 2), (height + half) / spec.thickness);
    else uvs.push(0.5 + z / (2 * spec.radius), 0.5 + (part === 'top' ? x : -x) / (2 * spec.radius));
    return positions.length / 3 - 1;
  };

  for (const [part, samples] of latheProfile(spec)) {
    const material = part === 'side' ? 0 : part === 'top' ? 1 : 2;
    for (let i = 0; i < spec.segments; i++) {
      const a0 = (i / spec.segments) * Math.PI * 2;
      const a1 = ((i + 1) / spec.segments) * Math.PI * 2;
      for (let j = 0; j < samples.length - 1; j++) {
        const p0 = samples[j];
        const p1 = samples[j + 1];
        const v0 = push(p0[0], p0[1], p0[2], p0[3], a0, part);
        const v1 = push(p1[0], p1[1], p1[2], p1[3], a0, part);
        const v2 = push(p1[0], p1[1], p1[2], p1[3], a1, part);
        const v3 = push(p0[0], p0[1], p0[2], p0[3], a1, part);
        if (p0[0] === 0) buckets[material].push(v1, v2, v3);
        else if (p1[0] === 0) buckets[material].push(v0, v1, v3);
        else buckets[material].push(v0, v1, v2, v0, v2, v3);
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));

  const indices = [];
  const axis = new THREE.Vector3();
  const edgeA = new THREE.Vector3();
  const edgeB = new THREE.Vector3();
  const facing = new THREE.Vector3();
  buckets.forEach((bucket, material) => {
    for (let i = 0; i < bucket.length; i += 3) {
      const a = bucket[i];
      const b = bucket[i + 1];
      const c = bucket[i + 2];
      // face the triangles the same way as the analytic normals
      edgeA.fromArray(positions, b * 3).sub(axis.fromArray(positions, a * 3));
      edgeB.fromArray(positions, c * 3).sub(axis.fromArray(positions, a * 3));
      facing.crossVectors(edgeA, edgeB);
      const dot = facing.x * (normals[a * 3] + normals[b * 3] + normals[c * 3])
        + facing.y * (normals[a * 3 + 1] + normals[b * 3 + 1] + normals[c * 3 + 1])
        + facing.z * (normals[a * 3 + 2] + normals[b * 3 + 2] + normals[c * 3 + 2]);
      const start = indices.length;
      indices.push(a, dot < 0 ? c : b, dot < 0 ? b : c);
      if (i === 0) geometry.addGroup(start, bucket.length, material);
    }
  });
  geometry.setIndex(indices);
  geometry.computeBoundingSphere();
  return geometry;
}

const chipGeometry = lathe(CHIP_SPEC);
const puckGeometry = lathe(PUCK_SPEC);
const chipMaterials = new Map();
function materialsFor(value) {
  if (!chipMaterials.has(value)) {
    const textures = chipTextures(value);
    chipMaterials.set(value, [
      new THREE.MeshStandardMaterial({ map: textures.side, roughness: 0.42, metalness: 0.05 }),
      new THREE.MeshStandardMaterial({ map: textures.top, roughness: 0.36, metalness: 0.05 }),
      new THREE.MeshStandardMaterial({ map: textures.top, roughness: 0.36, metalness: 0.05 })
    ]);
  }
  return chipMaterials.get(value);
}

export function createChip(value) {
  const chip = new THREE.Mesh(chipGeometry, materialsFor(value));
  chip.receiveShadow = true;
  chip.castShadow = false;
  chip.rotation.y = Math.random() * Math.PI;
  return chip;
}

function expandBreakdown(amount, maximum) {
  const values = [5000, 1000, 500, 100, 25];
  let rest = Math.max(0, Math.round(amount));
  const breakdown = [];
  for (const value of values) {
    while (rest >= value) { breakdown.push(value); rest -= value; }
  }
  if (rest > 0) breakdown.push(25);
  const splitMap = { 5000: 1000, 1000: 500, 500: 100, 100: 25 };
  let guard = 0;
  while (breakdown.length < 5 && guard++ < 30) {
    const index = breakdown.findIndex((value) => splitMap[value]);
    if (index < 0) break;
    const value = breakdown.splice(index, 1)[0];
    const next = splitMap[value];
    for (let i = 0; i < 5; i++) breakdown.push(next);
  }
  while (breakdown.length > maximum) {
    let combined = false;
    for (let i = 0; i < breakdown.length - 1; i++) {
      if (breakdown[i] === breakdown[i + 1] && breakdown[i] <= 1000) {
        breakdown.splice(i, 2);
        combined = true;
        break;
      }
    }
    if (!combined) breakdown.pop();
  }
  breakdown.sort((a, b) => b - a);
  return breakdown;
}

function makeContactShadow() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
  gradient.addColorStop(0, 'rgba(0,0,0,0.42)');
  gradient.addColorStop(0.6, 'rgba(0,0,0,0.18)');
  gradient.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 128, 128);
  const texture = new THREE.CanvasTexture(canvas);
  return texture;
}
const contactShadowTexture = makeContactShadow();

export function createChipStack(amount, options = {}) {
  const group = new THREE.Group();
  const value = Math.max(0, Math.round(amount));
  if (!value) return group;
  const maximum = options.maxChips || 22;
  const breakdown = expandBreakdown(value, maximum);
  const columns = Math.min(3, Math.max(1, Math.ceil(breakdown.length / 7)));
  const perColumn = Math.ceil(breakdown.length / columns);
  const spacing = 0.043;
  const height = 0.0034;

  for (let column = 0; column < columns; column++) {
    const count = Math.min(perColumn, breakdown.length - column * perColumn);
    for (let i = 0; i < count; i++) {
      const chip = createChip(breakdown[column * perColumn + i]);
      chip.position.set(
        (column - (columns - 1) / 2) * spacing,
        0.0026 + i * height,
        (Math.random() - 0.5) * 0.0012
      );
      group.add(chip);
    }
  }

  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(0.10 + columns * 0.04, 0.07),
    new THREE.MeshBasicMaterial({ map: contactShadowTexture, transparent: true, opacity: 0.6, depthWrite: false })
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.001;
  group.add(shadow);
  return group;
}

export function createPuck(text, radius = 0.025) {
  const textures = makePuckTexture(text);
  const side = new THREE.MeshStandardMaterial({ color: '#dfd2b8', roughness: 0.45 });
  const top = new THREE.MeshStandardMaterial({ map: textures, roughness: 0.4 });
  const puck = new THREE.Mesh(puckGeometry, [side, top, top]);
  puck.scale.setScalar(radius / PUCK_SPEC.radius);
  puck.castShadow = true;
  puck.receiveShadow = true;
  return puck;
}

export function createBlindMarker(text) {
  const puck = createPuck(text, 0.021);
  const rim = new THREE.Mesh(
    new THREE.TorusGeometry(0.022, 0.0016, 5, 18),
    new THREE.MeshStandardMaterial({ color: '#b09056', metalness: 0.75, roughness: 0.3 })
  );
  rim.rotation.x = -Math.PI / 2;
  rim.position.y = PUCK_SPEC.thickness / 2; // sits in the flat ring around the inlay
  puck.add(rim);
  return puck;
}

export function animateCardDeal(cardObject, from, to, options = {}) {
  const start = from.clone();
  const end = to.clone();
  const arc = options.arc ?? 0.06;
  const duration = options.duration ?? 0.4;
  cardObject.position.copy(start);
  cardObject.rotation.y = options.startYaw ?? Math.random() * Math.PI;
  cardObject.scale.setScalar(0.96);
  tween({
    duration,
    delay: options.delay || 0,
    ease: easeOutCubic,
    onUpdate: (eased) => {
      cardObject.position.lerpVectors(start, end, eased);
      cardObject.position.y += Math.sin(eased * Math.PI) * arc;
      cardObject.rotation.y = (options.startYaw ?? 0) + ((options.endYaw ?? 0) - (options.startYaw ?? 0)) * eased;
      cardObject.scale.setScalar(0.96 + eased * 0.04);
    },
    onDone: () => {
      cardObject.position.copy(end);
      cardObject.rotation.y = options.endYaw ?? 0;
      cardObject.scale.setScalar(1);
      cardObject.userData.baseY = end.y;
      cardObject.userData.baseYaw = options.endYaw ?? 0;
      if (options.onDone) options.onDone();
    }
  });
}

export function animateChipToss(group, from, to, options = {}) {
  const start = from.clone();
  const end = to.clone();
  group.position.copy(start);
  group.scale.setScalar(0.01);
  tween({
    duration: options.duration ?? 0.32,
    delay: options.delay || 0,
    ease: easeOutCubic,
    onUpdate: (eased) => {
      group.position.lerpVectors(start, end, eased);
      group.position.y += Math.sin(eased * Math.PI) * 0.06;
      group.scale.setScalar(0.01 + eased * 0.99);
    },
    onDone: () => {
      group.position.copy(end);
      group.scale.setScalar(1);
      if (options.onDone) options.onDone();
    }
  });
}
