/* =====================================================================
   TEXAS HOLD'EM — heads
   A simple head: one subdivided skull with a jaw, plus a painted face.
   The brows, lips and nostrils are pixels on a canvas texture rather than
   extra geometry, so the model stays light and a new face is a few canvas
   strokes instead of another dozen tubes.

   tools/blender/poker_head.py builds and exports the same skull as
   models/poker-head.glb; keep the numbers below in step with it.
   ===================================================================== */

import * as THREE from 'three';
import { accessoryMaterial } from './lowpoly.js';

const CENTRE = [0, 0.118, 0.020];
const RADII = [0.112, 0.118, 0.108];
const RINGS = 24;
const SEGMENTS = 30;

const EYE_X = 0.039;
const EYE_Y = 0.101;
const EYE_SOCKET_Y = 0.120;
const MOUTH_Y = 0.042;

const SKULL_BOTTOM = CENTRE[1] - RADII[1];
const SKULL_HEIGHT = RADII[1] * 2;

const clamp = (value, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const bell = (value, centre, width) => {
  const t = (value - centre) / width;
  return Math.exp(-(t * t));
};

/* The two deformations that matter: a jaw and a brow. Everything else is
   painted. */
function deform(x, y, z) {
  const taper = clamp((0.070 - y) / 0.070);
  x *= 1 - 0.24 * Math.pow(taper, 1.2);
  z *= 1 - 0.14 * Math.pow(taper, 1.5);
  x *= 1 + 0.06 * bell(y, 0.078, 0.026);
  z += 0.012 * bell(y, 0.020, 0.030) * bell(x, 0, 0.040);
  z += 0.009 * bell(y, 0.128, 0.018) * bell(z, 0.075, 0.060);
  for (const side of [-1, 1]) {
    x -= side * 0.005 * bell(x, side * 0.090, 0.020) * bell(y, 0.150, 0.030);
  }
  z -= 0.006 * bell(y, 0.185, 0.040) * clamp(z / 0.06);
  return [x, y, z];
}

function surfaceZ(x, y) {
  const nx = (x - CENTRE[0]) / RADII[0];
  const ny = (y - CENTRE[1]) / RADII[1];
  const remaining = 1 - nx * nx - ny * ny;
  if (remaining <= 0) return null;
  return deform(x, y, CENTRE[2] + RADII[2] * Math.sqrt(remaining))[2];
}

/* Face texture coordinates: a flat projection of the front of the head, so the
   painted features and the geometry share one mapping. Everything past the
   sides clamps to the plain edge of the texture; the back of the head reads the
   same edge, so no face wraps round it. */
const FACE_X = 0.072;

function faceUV(x, y, z) {
  const front = z >= CENTRE[2];
  const raw = (x + FACE_X) / (FACE_X * 2);
  const u = front ? clamp(raw, 0, 1) : x < 0 ? 0 : 1;
  return [u, (y - SKULL_BOTTOM) / SKULL_HEIGHT];
}

function skull() {
  const vertices = [];
  const uvs = [];
  const faces = [];
  for (let i = 0; i <= RINGS; i++) {
    const phi = (Math.PI * i) / RINGS;
    const yDir = Math.cos(phi);
    const rDir = Math.sin(phi);
    for (let j = 0; j <= SEGMENTS; j++) {
      const theta = (2 * Math.PI * j) / SEGMENTS;
      const raw = [
        CENTRE[0] + rDir * Math.cos(theta) * RADII[0],
        CENTRE[1] + yDir * RADII[1],
        CENTRE[2] + rDir * Math.sin(theta) * RADII[2]
      ];
      const point = deform(raw[0], raw[1], raw[2]);
      vertices.push(point);
      uvs.push(faceUV(raw[0], raw[1], raw[2]));
    }
  }
  for (let i = 0; i < RINGS; i++) {
    for (let j = 0; j < SEGMENTS; j++) {
      const a = i * (SEGMENTS + 1) + j;
      const b = a + SEGMENTS + 1;
      faces.push([a, b, b + 1, a + 1]);
    }
  }
  return { vertices, faces, uvs };
}

function tube(sections, sides = 8) {
  const vertices = [];
  const faces = [];
  for (const [centre, halfWidth, halfDepth] of sections) {
    for (let s = 0; s < sides; s++) {
      const angle = (2 * Math.PI * s) / sides;
      vertices.push([
        centre[0] + Math.cos(angle) * halfWidth,
        centre[1],
        centre[2] + Math.sin(angle) * halfDepth
      ]);
    }
  }
  for (let ring = 0; ring < sections.length - 1; ring++) {
    for (let s = 0; s < sides; s++) {
      const a = ring * sides + s;
      const b = ring * sides + ((s + 1) % sides);
      faces.push([a, b, b + sides, a + sides]);
    }
  }
  const first = [];
  for (let s = sides - 1; s >= 0; s--) first.push(s);
  faces.push(first);
  const last = [];
  const base = (sections.length - 1) * sides;
  for (let s = 0; s < sides; s++) last.push(base + s);
  faces.push(last);
  return { vertices, faces };
}

/* The painted face rides on its own patch of the skull, lifted a couple of
   millimetres clear of it. Keeping it a separate mesh keeps its flat uvs
   simple: u across the face, v chin to crown. */
const PATCH_LIFT = 0.0004;

function facePatchGeometry() {
  const columns = [];
  for (let j = 0; j <= SEGMENTS; j++) {
    const theta = (2 * Math.PI * j) / SEGMENTS;
    const front = Math.sin(theta) > 0;
    if (front && Math.abs(Math.cos(theta) * RADII[0]) <= FACE_X) columns.push(j);
  }
  const positions = [];
  const uvs = [];
  const indices = [];
  for (let i = 0; i <= RINGS; i++) {
    const phi = (Math.PI * i) / RINGS;
    const yDir = Math.cos(phi);
    const rDir = Math.sin(phi);
    for (const j of columns) {
      const theta = (2 * Math.PI * j) / SEGMENTS;
      const raw = [
        CENTRE[0] + rDir * Math.cos(theta) * RADII[0],
        CENTRE[1] + yDir * RADII[1],
        CENTRE[2] + rDir * Math.sin(theta) * RADII[2]
      ];
      const point = deform(raw[0], raw[1], raw[2]);
      const nx = (raw[0] - CENTRE[0]) / (RADII[0] * RADII[0]);
      const ny = (raw[1] - CENTRE[1]) / (RADII[1] * RADII[1]);
      const nz = (raw[2] - CENTRE[2]) / (RADII[2] * RADII[2]);
      const length = Math.hypot(nx, ny, nz) || 1;
      positions.push(
        point[0] + (nx / length) * PATCH_LIFT,
        point[1] + (ny / length) * PATCH_LIFT,
        point[2] + (nz / length) * PATCH_LIFT
      );
      uvs.push(
        clamp((raw[0] - CENTRE[0]) / (FACE_X * 2) + 0.5),
        clamp((raw[1] - SKULL_BOTTOM) / SKULL_HEIGHT)
      );
    }
  }
  const width = columns.length;
  for (let i = 0; i < RINGS; i++) {
    for (let k = 0; k < width - 1; k++) {
      const a = i * width + k;
      const b = a + width;
      indices.push(a, b, b + 1, a, b + 1, a + 1);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/* The only modelled feature left: a nose, because it carries the silhouette. */
function nose() {
  const rows = [
    [0.118, 0.0080, 0.008, 0.0020],
    [0.106, 0.0100, 0.009, 0.0035],
    [0.094, 0.0130, 0.010, 0.0055],
    [0.082, 0.0170, 0.011, 0.0075],
    [0.070, 0.0210, 0.012, 0.0095],
    [0.062, 0.0235, 0.010, 0.0080]
  ].map(([y, width, depth, proud]) => [[0, y, (surfaceZ(0, y) ?? 0.10) + proud], width, depth]);
  return tube(rows, 10);
}

function ears() {
  const all = { vertices: [], faces: [] };
  for (const side of [-1, 1]) {
    const ear = tube([
      [[side * 0.104, 0.132, 0.012], 0.011, 0.020],
      [[side * 0.112, 0.112, 0.004], 0.015, 0.034],
      [[side * 0.113, 0.090, 0.002], 0.014, 0.030],
      [[side * 0.106, 0.074, 0.008], 0.008, 0.016]
    ], 8);
    const offset = all.vertices.length;
    all.vertices.push(...ear.vertices);
    for (const face of ear.faces) all.faces.push(face.map((index) => index + offset));
  }
  return all;
}

/* Flat skin, for the parts that are all one colour. */
const PLAIN_UV = [0.78, 0.62];

function merge(parts) {
  const positions = [];
  const uvs = [];
  const indices = [];
  const groups = [];
  for (const [part, material] of parts) {
    const offset = positions.length / 3;
    part.vertices.forEach((vertex, index) => {
      positions.push(vertex[0], vertex[1], vertex[2]);
      uvs.push(...(part.uvs ? part.uvs[index] : PLAIN_UV));
    });
    const start = indices.length;
    for (const face of part.faces) {
      for (let i = 1; i < face.length - 1; i++) {
        indices.push(face[0] + offset, face[i] + offset, face[i + 1] + offset);
      }
    }
    groups.push([start, indices.length - start, material]);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  for (const [start, count, material] of groups) geometry.addGroup(start, count, material);
  geometry.computeBoundingSphere();
  return geometry;
}

/* ---------------- the painted face ---------------------------------- */

const TEXTURE_W = 640;
const TEXTURE_H = 1024;
// the texture spans the face, so its pixels are close to square
const PIXELS_PER_METRE = TEXTURE_H / SKULL_HEIGHT;

function shade(hex, amount) {
  const colour = new THREE.Color(hex);
  colour.offsetHSL(0, 0, amount);
  return `#${colour.getHexString()}`;
}

function paintFace(look) {
  const canvas = document.createElement('canvas');
  canvas.width = TEXTURE_W;
  canvas.height = TEXTURE_H;
  const ctx = canvas.getContext('2d');
  const px = (metres) => Math.max(1, metres * PIXELS_PER_METRE);

  // where a point on the head lands on the canvas
  const at = (x, y) => {
    const z = surfaceZ(x, y) ?? 0.1;
    const [u, v] = faceUV(x, y, z);
    return [u * TEXTURE_W, (1 - v) * TEXTURE_H];
  };

  ctx.fillStyle = look.skin;
  ctx.fillRect(0, 0, TEXTURE_W, TEXTURE_H);

  // warmth across the face, cooler at the edges of the wrap
  const [fx, fy] = at(0, 0.10);
  const glow = ctx.createRadialGradient(fx, fy, px(0.005), fx, fy, px(0.075));
  glow.addColorStop(0, 'rgba(255,214,190,0.18)');
  glow.addColorStop(1, 'rgba(255,214,190,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, TEXTURE_W, TEXTURE_H);

  // cheekbones
  for (const side of [-1, 1]) {
    const [cx, cy] = at(side * 0.062, 0.086);
    const cheek = ctx.createRadialGradient(cx, cy, px(0.002), cx, cy, px(0.030));
    cheek.addColorStop(0, 'rgba(255,196,170,0.22)');
    cheek.addColorStop(1, 'rgba(255,196,170,0)');
    ctx.fillStyle = cheek;
    ctx.fillRect(0, 0, TEXTURE_W, TEXTURE_H);
  }

  // eye sockets
  for (const side of [-1, 1]) {
    const [ex, ey] = at(side * EYE_X, EYE_SOCKET_Y);
    const socket = ctx.createRadialGradient(ex, ey, px(0.002), ex, ey, px(0.024));
    socket.addColorStop(0, 'rgba(56,32,22,0.38)');
    socket.addColorStop(1, 'rgba(56,32,22,0)');
    ctx.fillStyle = socket;
    ctx.fillRect(0, 0, TEXTURE_W, TEXTURE_H);
  }

  // brows
  ctx.strokeStyle = shade(look.hair, -0.02);
  ctx.lineCap = 'round';
  for (const side of [-1, 1]) {
    const inner = at(side * 0.010, 0.130);
    const outer = at(side * 0.062, 0.122);
    const mid = at(side * 0.036, 0.137);
    ctx.lineWidth = px(0.0075);
    ctx.beginPath();
    ctx.moveTo(inner[0], inner[1]);
    ctx.quadraticCurveTo(mid[0], mid[1], outer[0], outer[1]);
    ctx.stroke();
  }

  // mouth: a shaded crease with the lower lip catching the light
  const left = at(-0.030, MOUTH_Y + 0.001);
  const right = at(0.030, MOUTH_Y + 0.001);
  const centre = at(0, MOUTH_Y + 0.003);
  ctx.strokeStyle = 'rgba(74,34,32,0.85)';
  ctx.lineWidth = px(0.009);
  ctx.beginPath();
  ctx.moveTo(left[0], left[1]);
  ctx.quadraticCurveTo(centre[0], centre[1] + px(0.002), right[0], right[1]);
  ctx.stroke();
  ctx.strokeStyle = shade(look.skin, -0.055);
  ctx.lineWidth = px(0.007);
  ctx.beginPath();
  ctx.moveTo(left[0], left[1] + px(0.009));
  ctx.quadraticCurveTo(centre[0], centre[1] + px(0.014), right[0], right[1] + px(0.009));
  ctx.stroke();

  // philtrum
  ctx.strokeStyle = 'rgba(60,30,20,0.14)';
  ctx.lineWidth = px(0.002);
  ctx.beginPath();
  ctx.moveTo(centre[0], centre[1] - px(0.004));
  ctx.lineTo(centre[0], centre[1] - px(0.016));
  ctx.stroke();

  // nostrils
  for (const side of [-1, 1]) {
    const [nx, ny] = at(side * 0.010, 0.058);
    ctx.fillStyle = 'rgba(44,22,14,0.55)';
    ctx.beginPath();
    ctx.ellipse(nx, ny, px(0.004), px(0.0026), side * 0.35, 0, Math.PI * 2);
    ctx.fill();
  }

  // soft shadow under the jaw
  const [jx, jy] = at(0, 0.012);
  const jaw = ctx.createRadialGradient(jx, jy, px(0.004), jx, jy, px(0.045));
  jaw.addColorStop(0, 'rgba(48,26,16,0.26)');
  jaw.addColorStop(1, 'rgba(48,26,16,0)');
  ctx.fillStyle = jaw;
  ctx.fillRect(0, 0, TEXTURE_W, TEXTURE_H);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

let cachedGeometry = null;
function headGeometry() {
  if (!cachedGeometry) {
    cachedGeometry = merge([
      [skull(), 0],
      [nose(), 0],
      [ears(), 0]
    ]);
  }
  return cachedGeometry;
}

/* The whole head, hung straight on the head bone. */
export function buildHead(look) {
  const group = new THREE.Group();
  group.name = 'head';

  const skin = new THREE.MeshStandardMaterial({ map: paintFace(look), roughness: 0.74 });
  const mesh = new THREE.Mesh(headGeometry(), skin);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);

  const faceSkin = skin.clone();
  faceSkin.side = THREE.DoubleSide;
  faceSkin.polygonOffset = true;
  faceSkin.polygonOffsetFactor = -2;
  faceSkin.polygonOffsetUnits = -2;
  const face = new THREE.Mesh(facePatchGeometry(), faceSkin);
  face.receiveShadow = true;
  group.add(face);

  if (look.earrings) {
    const gold = accessoryMaterial(look.gold || '#b08c55', { roughness: 0.32, metalness: 0.75 });
    const earring = new THREE.SphereGeometry(1, 6, 5);
    for (const side of [-1, 1]) {
      const stud = new THREE.Mesh(earring, gold);
      stud.scale.set(0.009, 0.011, 0.009);
      stud.position.set(side * 0.107, 0.055, 0.02);
      group.add(stud);
    }
  }

  if (look.beard) {
    const beard = accessoryMaterial(look.beardColour || look.hair, { roughness: 0.92 });
    const jaw = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 1), beard);
    jaw.scale.set(0.082, 0.066, 0.070);
    jaw.position.set(0, 0.020, 0.058);
    group.add(jaw);
    const moustache = new THREE.Mesh(new THREE.BoxGeometry(0.058, 0.011, 0.011), beard);
    moustache.position.set(0, 0.056, 0.112);
    group.add(moustache);
  }

  group.traverse((object) => {
    if (object.isMesh) {
      object.castShadow = true;
      object.receiveShadow = true;
    }
  });
  return group;
}
