/**
 * The sandbox map: a small corner of the Drowned Woods around a village, built in code.
 * Islands, shallows, the sluice bridge, the drowned stumps up to the osprey tower,
 * three calling stones out on the fen, and a sunken road that rises when they ring.
 *
 * Moving something? Change its numbers here. Units are metres-ish: the player is about 1.3 tall.
 */
import * as THREE from 'three';
import { sluiceWheel } from '../game/models';
import type { Look } from './people';
import type { Solid } from './rules';

// ---------- palette (from docs/worldbuilding/ideas/drowned-woods-visual-language.md) ----------
const MOSS = 0x788e57, YOUNG_MOSS = 0x93a467, PEAT = 0x6f5d43, SILT = 0xb8b08f, DEEP = 0x3b4a45;
const STONE = 0xa29d8c, DARK_STONE = 0x6f6a5d, WOOD = 0x6b5238, DEAD_WOOD = 0x9a968a, THATCH = 0xb59a5e, LEAF = 0x4f6a3a;
export const FOG = 0xb4bfb2;

const materials = new Map<number, THREE.MeshLambertMaterial>();
export const mat = (color: number) => {
  let m = materials.get(color);
  if (!m) materials.set(color, (m = new THREE.MeshLambertMaterial({ color, flatShading: true })));
  return m;
};
export function mesh(g: THREE.BufferGeometry, color: number | THREE.Material, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(g, typeof color === 'number' ? mat(color) : color);
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

/** A small seeded random so the wood looks the same every time. */
function seeded(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- the land ----------
type Island = { x: number; z: number; r: number; h: number };
const ISLANDS: Island[] = [
  { x: 0, z: 0, r: 11, h: 0.5 },      // the village
  { x: 7, z: 5, r: 7, h: 0.55 },      // the Elder's end of the village
  { x: -1, z: -29, r: 6, h: 0.5 },    // across the sluice
  { x: -30, z: -10, r: 2.5, h: 0.4 }, // calling stone islet
  { x: -14, z: 28, r: 2.5, h: 0.3 },  // calling stone islet
  { x: -36, z: 12, r: 4, h: 0.5 },    // the islet the sunken road leads to
];

/** Ground height at (x, z). Water is at 0; below DEEP_WATER (rules.ts) is too deep to wade. */
export function groundHeight(x: number, z: number) {
  let best = -2;
  for (const i of ISLANDS) {
    const e = Math.hypot(x - i.x, z - i.z) - i.r;
    let y: number;
    if (e <= 0) y = i.h + 0.06 * Math.sin(x * 0.9 + z * 0.4) * Math.cos(z * 0.7);
    else {
      y = i.h - 0.25 * e;                      // a gentle slope into silty shallows
      const lip = (i.h + 0.3) / 0.25;
      if (e > lip) y = -0.3 - (e - lip) * 1.4; // then a drop into the dark channel
    }
    best = Math.max(best, y);
  }
  return Math.max(best, -2);
}

// ---------- places the story uses ----------
export const START = new THREE.Vector3(-3, 0.5, 6.5);
export const PERCH = new THREE.Vector3(33.5, 7.6, 10.5);
export const REED_SPOT = new THREE.Vector3(34.4, 7.6, 11.4);
export const CARVING_SPOT = new THREE.Vector3(-37.2, 0.5, 13);
/** Where the rune band of each calling stone glows: what the osprey has to hit. */
export const STONES = [
  new THREE.Vector3(-30, 2.6, -10),
  new THREE.Vector3(14, 3.6, -38),
  new THREE.Vector3(-14, 2.4, 28),
];

export type Mover = { solid: Extract<Solid, { kind: 'box' }>; mesh: THREE.Object3D; baseZ: number; amp: number; speed: number; dz: number };
export type CallingStone = { rune: THREE.MeshBasicMaterial; ring: THREE.Mesh; group: THREE.Group; rungAt: number };
export type Causeway = { solids: Extract<Solid, { kind: 'cyl' }>[]; meshes: THREE.Object3D[]; rise: number };

export type World = {
  scene: THREE.Scene;
  sun: THREE.DirectionalLight;
  solids: Solid[];
  movers: Mover[];
  stones: CallingStone[];
  causeway: Causeway;
  wheel: THREE.Object3D;
  reed: THREE.Group;
  water: THREE.Mesh;
  update: (t: number, dt: number) => void;
};

export function buildWorld(): World {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(FOG);
  scene.fog = new THREE.Fog(FOG, 28, 130);

  scene.add(new THREE.HemisphereLight(0xe8efe0, 0x4a4a38, 1.6));
  const sun = new THREE.DirectionalLight(0xfff1d6, 1.9);
  sun.position.set(20, 40, 15);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  const sc = sun.shadow.camera;
  sc.left = -22; sc.right = 22; sc.top = 22; sc.bottom = -22; sc.near = 1; sc.far = 120;
  sun.shadow.bias = -0.0008;
  scene.add(sun, sun.target);

  const solids: Solid[] = [];
  const rand = seeded(7);

  // Terrain: one big flat-shaded sheet coloured by height.
  const size = 240, segs = 170;
  const terrain = new THREE.PlaneGeometry(size, size, segs, segs);
  terrain.rotateX(-Math.PI / 2);
  const pos = terrain.attributes.position as THREE.BufferAttribute;
  const colors: number[] = [];
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const y = groundHeight(pos.getX(i), pos.getZ(i));
    pos.setY(i, y);
    c.setHex(y > 0.35 ? (rand() < 0.3 ? YOUNG_MOSS : MOSS) : y > 0.05 ? PEAT : y > -0.45 ? SILT : DEEP);
    colors.push(c.r, c.g, c.b);
  }
  terrain.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  terrain.computeVertexNormals();
  const ground = new THREE.Mesh(terrain, new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }));
  ground.receiveShadow = true;
  scene.add(ground);

  const water = new THREE.Mesh(
    new THREE.PlaneGeometry(600, 600).rotateX(-Math.PI / 2),
    new THREE.MeshLambertMaterial({ color: 0x6d8a80, transparent: true, opacity: 0.72 }),
  );
  water.position.y = -0.02;
  water.receiveShadow = true;
  scene.add(water);

  // ---------- village ----------
  const hut = (x: number, z: number, rot: number, w = 3, d = 2.6) => {
    const g = new THREE.Group();
    g.position.set(x, groundHeight(x, z), z);
    g.rotation.y = rot;
    for (const [px, pz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) g.add(mesh(new THREE.CylinderGeometry(0.1, 0.12, 0.7, 5), WOOD, px * (w / 2 - 0.2), 0.35, pz * (d / 2 - 0.2)));
    g.add(mesh(new THREE.BoxGeometry(w, 1.6, d), 0x8d7a5c, 0, 1.5, 0));
    const roof = mesh(new THREE.ConeGeometry(Math.hypot(w, d) / 2 + 0.4, 1.6, 4), THATCH, 0, 3.1, 0);
    roof.rotation.y = Math.PI / 4;
    g.add(roof);
    g.add(mesh(new THREE.BoxGeometry(0.6, 1, 0.05), 0x3b2f22, 0, 1.2, d / 2 + 0.01));
    scene.add(g);
    // Huts are axis-aligned for bumping; rotations are kept to quarter turns.
    const turned = Math.abs(Math.sin(rot)) > 0.5;
    solids.push({ kind: 'box', x, z, hw: (turned ? d : w) / 2, hd: (turned ? w : d) / 2, top: 4 });
  };
  hut(-2, 2.5, 0);
  hut(3.5, -1, Math.PI / 2);
  hut(-6.5, -3, Math.PI);
  hut(13, 4.8, -Math.PI / 2, 3.2, 2.8); // the Elder's house, with the stumps behind it

  // A little pier off the kid's bank.
  for (let i = 0; i < 4; i++) {
    const z = 9.5 + i * 1.2, x = -7.5;
    scene.add(mesh(new THREE.BoxGeometry(1.6, 0.12, 1.1), WOOD, x, 0.62, z));
    solids.push({ kind: 'box', x, z, hw: 0.8, hd: 0.55, top: 0.68 });
  }
  for (const z of [10, 13]) scene.add(mesh(new THREE.CylinderGeometry(0.08, 0.08, 2, 5), WOOD, -8.4, 0, z));

  // Lantern poles marking the safe ways in the mist.
  const lanternGlow = new THREE.MeshBasicMaterial({ color: 0xffd98a });
  for (const [x, z] of [[-4, 7], [1, -9], [9, -2], [-9, 5], [-1, -23]]) {
    const y = groundHeight(x, z);
    scene.add(mesh(new THREE.CylinderGeometry(0.06, 0.08, 2.2, 5), WOOD, x, y + 1.1, z));
    scene.add(mesh(new THREE.OctahedronGeometry(0.16, 0), lanternGlow, x + 0.18, y + 2.0, z));
    solids.push({ kind: 'cyl', x, z, r: 0.12, top: 3 });
  }

  // Sacks and a peat stack by the Steward.
  for (let i = 0; i < 2; i++) scene.add(mesh(new THREE.DodecahedronGeometry(0.35, 0), 0xc9b48a, 5.2 + i * 0.6, 0.75, -6.6));
  for (let i = 0; i < 6; i++) scene.add(mesh(new THREE.BoxGeometry(0.5, 0.25, 0.3), 0x4c3a28, 6 + (i % 3) * 0.52, 0.65 + Math.floor(i / 3) * 0.26, -5));

  // Living trees on the islands.
  for (const [x, z, s] of [[-8, -7, 1.2], [8, -6, 1], [-9, 1, 0.9], [2, 8, 1.1], [-2, -30, 1], [3, -32, 1.2], [-38, 9, 0.9]]) {
    const y = groundHeight(x, z);
    scene.add(mesh(new THREE.CylinderGeometry(0.15 * s, 0.25 * s, 1.4 * s, 5), WOOD, x, y + 0.7 * s, z));
    scene.add(mesh(new THREE.ConeGeometry(1.3 * s, 2.4 * s, 6), LEAF, x, y + 2.4 * s, z));
    scene.add(mesh(new THREE.ConeGeometry(1 * s, 1.8 * s, 6), 0x5c7a42, x, y + 3.4 * s, z));
    solids.push({ kind: 'cyl', x, z, r: 0.3 * s, top: 5 });
  }

  // ---------- the sluice bridge ----------
  const bridge = { x: -2, z: -16.75, hw: 1.6, hd: 5.4 };
  scene.add(mesh(new THREE.BoxGeometry(bridge.hw * 2, 0.4, bridge.hd * 2), STONE, bridge.x, 0.5, bridge.z));
  solids.push({ kind: 'box', ...bridge, top: 0.7 });
  for (const side of [-1, 1]) {
    const x = bridge.x + side * (bridge.hw - 0.1);
    scene.add(mesh(new THREE.BoxGeometry(0.2, 0.5, bridge.hd * 2), DARK_STONE, x, 1, bridge.z));
    solids.push({ kind: 'box', x, z: bridge.z, hw: 0.1, hd: bridge.hd, top: 1.25 });
    for (const dz of [-3, 0, 3]) scene.add(mesh(new THREE.BoxGeometry(0.9, 2.5, 0.9), DARK_STONE, x + side * 0.4, -0.7, bridge.z + dz));
  }
  // Gate leaves hanging between the piers, and a big wheel.
  for (const dz of [-1.5, 1.5]) scene.add(mesh(new THREE.BoxGeometry(2.6, 1.1, 0.18), 0x5a4532, bridge.x, -0.1, bridge.z + dz));
  const w = sluiceWheel();
  w.group.scale.setScalar(2.4);
  w.group.position.set(bridge.x - bridge.hw - 0.7, 0.4, bridge.z + 3.5);
  scene.add(w.group);
  solids.push({ kind: 'cyl', x: w.group.position.x, z: w.group.position.z, r: 0.5, top: 3 });

  // An arch on the far side: where a match would begin.
  const arch = new THREE.Group();
  arch.position.set(-1, 0.5, -31.5);
  arch.add(mesh(new THREE.BoxGeometry(0.6, 3.2, 0.6), STONE, -1.6, 1.6, 0), mesh(new THREE.BoxGeometry(0.6, 3.2, 0.6), STONE, 1.6, 1.6, 0));
  arch.add(mesh(new THREE.BoxGeometry(4, 0.6, 0.7), STONE, 0, 3.4, 0));
  for (const [i, color] of [0x4da3ff, 0xff7a59, 0xffd166, 0xb07cff].entries())
    arch.add(mesh(new THREE.OctahedronGeometry(0.15, 0), new THREE.MeshBasicMaterial({ color }), -0.9 + i * 0.6, 3.85, 0));
  scene.add(arch);
  solids.push({ kind: 'box', x: -2.6, z: -31.5, hw: 0.3, hd: 0.3, top: 4 }, { kind: 'box', x: 0.6, z: -31.5, hw: 0.3, hd: 0.3, top: 4 });

  // ---------- the drowned stumps: the secret way up ----------
  const stump = (x: number, z: number, r: number, top: number, color = DEAD_WOOD) => {
    const h = top + 2;
    const m = mesh(new THREE.CylinderGeometry(r * 0.9, r * 1.1, h, 7), color, x, top - h / 2, z);
    m.rotation.y = rand() * 3;
    scene.add(m);
    // A broken snag sticking up off the edge, purely for looks.
    scene.add(mesh(new THREE.ConeGeometry(r * 0.25, 0.8, 4), color, x + r * 0.65, top + 0.35, z - r * 0.4));
    solids.push({ kind: 'cyl', x, z, r, top });
  };
  stump(18.5, 7.5, 0.85, 0.9);
  stump(21, 9.5, 0.8, 1.9);
  // A fallen log that drifts back and forth. Stand on it and it carries you.
  const log = new THREE.Group();
  const logMesh = mesh(new THREE.CylinderGeometry(0.45, 0.45, 2.6, 7), 0x8a8274);
  logMesh.rotation.z = Math.PI / 2;
  log.add(logMesh);
  log.position.set(23.8, 2.4 - 0.45, 8);
  scene.add(log);
  const logSolid = { kind: 'box' as const, x: 23.8, z: 8, hw: 1.3, hd: 0.45, top: 2.4 };
  solids.push(logSolid);
  // Two old posts the log is tethered between.
  for (const z of [5.6, 10.4]) scene.add(mesh(new THREE.CylinderGeometry(0.12, 0.12, 5, 5), WOOD, 23.8, 0, z));
  const movers: Mover[] = [{ solid: logSolid, mesh: log, baseZ: 8, amp: 1.6, speed: 0.9, dz: 0 }];
  stump(26.5, 6, 0.8, 3.3);
  // Broken masonry: the start of the old tower.
  scene.add(mesh(new THREE.BoxGeometry(1.4, 6.4, 1.4), STONE, 28.5, 4.4 - 3.2, 3.8));
  solids.push({ kind: 'box', x: 28.5, z: 3.8, hw: 0.7, hd: 0.7, top: 4.4 });
  stump(31, 4.5, 0.75, 5.5);
  stump(32.5, 7.2, 0.6, 6.6);

  // The ruined calling tower and its perch.
  const towerR = 2.4;
  scene.add(mesh(new THREE.CylinderGeometry(towerR, towerR + 0.5, 9.6, 8), STONE, PERCH.x, PERCH.y - 4.8, PERCH.z));
  solids.push({ kind: 'cyl', x: PERCH.x, z: PERCH.z, r: towerR, top: PERCH.y });
  for (let i = 0; i < 8; i++) {
    if (i === 2 || i === 3 || i === 6) continue; // gaps where the crenellations fell
    const a = (i / 8) * Math.PI * 2 + 0.2;
    const x = PERCH.x + Math.cos(a) * (towerR - 0.25), z = PERCH.z + Math.sin(a) * (towerR - 0.25);
    const merlon = mesh(new THREE.BoxGeometry(0.6, 0.6 + (i % 3) * 0.3, 0.5), DARK_STONE, x, PERCH.y + 0.4, z);
    merlon.rotation.y = -a;
    scene.add(merlon);
  }
  // Carved song notches on the floor of the perch.
  for (let i = 0; i < 4; i++) scene.add(mesh(new THREE.BoxGeometry(0.18, 0.04, 0.5), 0x4b473e, PERCH.x - 0.8 + i * 0.5, PERCH.y + 0.02, PERCH.z - 0.8 + [0.25, 0, 0.5, 0][i]));
  // An osprey nest.
  const nest = mesh(new THREE.TorusGeometry(0.55, 0.22, 5, 9), 0x7a6545, PERCH.x - 1.1, PERCH.y + 0.25, PERCH.z + 0.9);
  nest.rotation.x = Math.PI / 2;
  scene.add(nest);
  // The whistle reed: tall pale stems that sway, with a soft glint.
  const reed = new THREE.Group();
  reed.position.copy(REED_SPOT);
  for (let i = 0; i < 7; i++) {
    const stem = mesh(new THREE.ConeGeometry(0.035, 1.3 + (i % 3) * 0.25, 3), 0xd6d3a4);
    stem.position.set(Math.cos(i * 2.4) * 0.18, 0.65, Math.sin(i * 2.4) * 0.18);
    stem.rotation.set(Math.sin(i) * 0.15, 0, Math.cos(i) * 0.15);
    reed.add(stem);
  }
  const glint = new THREE.Mesh(new THREE.OctahedronGeometry(0.1, 0), new THREE.MeshBasicMaterial({ color: 0xfff6c2 }));
  glint.position.y = 1.5;
  reed.add(glint);
  scene.add(reed);

  // ---------- drowned trees out in the deep water ----------
  const avoid = (x: number, z: number) =>
    groundHeight(x, z) > -0.8 ||
    (x > 15 && x < 37 && z > 1 && z < 14) ||          // the stump path
    (x < -10 && x > -38 && z > -2 && z < 16) ||       // the sunken road
    (x > -6 && x < 2 && z > -24 && z < -10);          // the sluice
  for (let n = 0; n < 70; n++) {
    const a = rand() * Math.PI * 2, d = 12 + rand() * 50;
    const x = Math.cos(a) * d, z = Math.sin(a) * d;
    if (avoid(x, z)) continue;
    const h = 4 + rand() * 5, r = 0.25 + rand() * 0.3;
    scene.add(mesh(new THREE.CylinderGeometry(r * 0.5, r, h, 5), DEAD_WOOD, x, h / 2 - 1.5, z));
    for (let b = 0; b < 2; b++) {
      const branch = mesh(new THREE.CylinderGeometry(0.05, 0.1, 1.6, 4), DEAD_WOOD, x, h * (0.5 + b * 0.2) - 1.5, z);
      branch.rotation.set(0.9 * (b ? 1 : -1), rand() * 3, 0.6);
      scene.add(branch);
    }
    solids.push({ kind: 'cyl', x, z, r: r + 0.1, top: 20 });
  }

  // ---------- reeds along the shallows ----------
  const reedGeo = new THREE.ConeGeometry(0.05, 1, 3);
  reedGeo.translate(0, 0.5, 0);
  const reeds = new THREE.InstancedMesh(reedGeo, mat(0x9aa266), 1400);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), s = new THREE.Vector3();
  let count = 0;
  for (let tries = 0; tries < 30000 && count < reeds.count; tries++) {
    const x = (rand() - 0.5) * 100, z = (rand() - 0.5) * 100;
    const y = groundHeight(x, z);
    if (y < -0.4 || y > 0.15) continue;
    if (Math.abs(x + 2) < 2.5 && z < -10 && z > -23) continue; // keep the bridge clear
    e.set((rand() - 0.5) * 0.3, rand() * 3, (rand() - 0.5) * 0.3);
    q.setFromEuler(e);
    const hgt = 0.6 + rand() * 0.9;
    s.set(1, hgt, 1);
    m4.compose(new THREE.Vector3(x, y, z), q, s);
    reeds.setMatrixAt(count++, m4);
  }
  reeds.count = count;
  scene.add(reeds);

  // ---------- calling stones ----------
  const stones: CallingStone[] = STONES.map((p, i) => {
    const g = new THREE.Group();
    const base = i === 1 ? -1.5 : groundHeight(p.x, p.z);
    g.position.set(p.x, base, p.z);
    const height = p.y - base + 1.2;
    const body = mesh(new THREE.CylinderGeometry(0.55, 0.85, height, 4), STONE, 0, height / 2, 0);
    body.rotation.y = 0.4 + i;
    g.add(body);
    if (i === 1) g.add(mesh(new THREE.DodecahedronGeometry(1.4, 0), DARK_STONE, 0, 1, 0)); // a rock it stands on
    const rune = new THREE.MeshBasicMaterial({ color: 0x3d4f52 });
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.72, 0.72, 0.35, 4, 1, true), rune);
    band.rotation.y = 0.4 + i;
    band.position.y = p.y - base;
    g.add(band);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1, 0.06, 4, 24), new THREE.MeshBasicMaterial({ color: 0xbfe8ff, transparent: true, opacity: 0 }));
    ring.rotation.x = Math.PI / 2;
    ring.position.y = p.y - base;
    g.add(ring);
    scene.add(g);
    solids.push({ kind: 'cyl', x: p.x, z: p.z, r: 0.8, top: 20 });
    return { rune, ring, group: g, rungAt: -1 };
  });

  // ---------- the sunken road ----------
  const from = new THREE.Vector2(-13.5, 3), to = new THREE.Vector2(-32.5, 10.8);
  const steps = 9;
  const causeway: Causeway = { solids: [], meshes: [], rise: 0 };
  for (let i = 0; i < steps; i++) {
    const t = (i + 0.5) / steps;
    const x = from.x + (to.x - from.x) * t, z = from.y + (to.y - from.y) * t;
    const slab = mesh(new THREE.CylinderGeometry(1.25, 1.35, 2.4, 6), STONE, x, -1.5 - 1.2, z);
    slab.rotation.y = rand();
    scene.add(slab);
    const solid = { kind: 'cyl' as const, x, z, r: 1.25, top: -1.5 };
    solids.push(solid);
    causeway.solids.push(solid);
    causeway.meshes.push(slab);
  }
  // The carving at the end of the road.
  const carving = mesh(new THREE.BoxGeometry(1.8, 2.2, 0.4), 0x8c8a78, CARVING_SPOT.x - 0.6, 0.5 + 1.1, CARVING_SPOT.z - 0.9);
  carving.rotation.y = 0.5;
  scene.add(carving);
  scene.add(mesh(new THREE.BoxGeometry(1.9, 0.5, 0.45), 0x6f8455, CARVING_SPOT.x - 0.6, 0.5 + 2.2, CARVING_SPOT.z - 0.9));
  solids.push({ kind: 'cyl', x: CARVING_SPOT.x - 0.6, z: CARVING_SPOT.z - 0.9, r: 0.8, top: 5 });

  const update = (t: number, dt: number) => {
    for (const m of movers) {
      const z = m.baseZ + Math.sin(t * m.speed) * m.amp;
      m.dz = z - m.solid.z;
      m.solid.z = z;
      m.mesh.position.z = z;
      m.mesh.position.y = m.solid.top - 0.45 + Math.sin(t * 2.1) * 0.03;
    }
    w.spin.rotation.x += dt * 0.25;
    reed.children.forEach((stem, i) => { stem.rotation.z = Math.cos(i) * 0.15 + Math.sin(t * 1.6 + i) * 0.06; });
    glint.visible = Math.sin(t * 3) > 0.2;
    for (const [i, stone] of stones.entries()) {
      if (stone.rungAt < 0) continue;
      const age = t - stone.rungAt;
      const ring = stone.ring;
      (ring.material as THREE.MeshBasicMaterial).opacity = Math.max(0, 1 - age / 1.6);
      ring.scale.setScalar(1 + age * 4);
      stone.rune.color.setHSL(0.53, 0.7, 0.62 + Math.sin(t * 2 + i) * 0.08);
    }
    if (causeway.rise > 0) {
      causeway.solids.forEach((s, i) => {
        const local = Math.min(1, Math.max(0, causeway.rise * 1.6 - i * 0.07));
        s.top = -1.5 + local * 1.8;
        causeway.meshes[i].position.y = s.top - 1.2;
      });
    }
  };

  return { scene, sun, solids, movers, stones, causeway, wheel: w.spin, reed, water, update };
}

// ---------- people ----------
const SKIN = [0xc79a76, 0x9a6b4e, 0xe0b996, 0x7a5a43];
export function personModel(look: Look) {
  const g = new THREE.Group();
  const body = (color: number, h = 1.1, r = 0.38) => g.add(mesh(new THREE.CylinderGeometry(r * 0.55, r, h, 6), color, 0, h / 2, 0));
  const head = (color: number, y: number, r = 0.24) => g.add(mesh(new THREE.DodecahedronGeometry(r, 0), color, 0, y, 0));
  switch (look) {
    case 'kid':
      body(0x7d8f6a, 0.75, 0.28); head(SKIN[2], 0.92, 0.2);
      g.add(mesh(new THREE.BoxGeometry(0.42, 0.1, 0.1), 0xc06a3d, 0, 0.62, 0.12));
      break;
    case 'steward':
      body(0x8a6a44); head(SKIN[0], 1.32);
      g.add(mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.08, 7), 0x5b4a33, 0, 1.5, 0));
      g.add(mesh(new THREE.BoxGeometry(0.6, 0.12, 0.5), 0xc9b48a, 0, 0.9, 0));
      break;
    case 'naturalist':
      body(0x5f7461, 1.15, 0.36); head(SKIN[3], 1.36);
      g.add(mesh(new THREE.BoxGeometry(0.28, 0.36, 0.06), 0xe6dcc0, 0.22, 0.9, 0.3)); // notebook
      g.add(mesh(new THREE.TorusGeometry(0.09, 0.02, 3, 8), 0x2d2a26, 0.08, 1.38, 0.2)); // spectacles
      break;
    case 'elder':
      body(0x52614c, 1.35, 0.45); head(0x8f9e86, 1.55, 0.26);
      g.add(mesh(new THREE.ConeGeometry(0.42, 0.7, 6), 0x6f8455, 0, 1.85, 0)); // moss hood
      g.add(mesh(new THREE.CylinderGeometry(0.04, 0.04, 1.9, 4), DEAD_WOOD, 0.45, 0.95, 0.1)); // staff
      break;
    case 'engineer':
      body(0x7a6444, 0.85, 0.36); head(0x7f9a54, 1.05, 0.26);
      for (const side of [-1, 1]) {
        const ear = mesh(new THREE.ConeGeometry(0.08, 0.4, 3), 0x7f9a54, side * 0.3, 1.1, 0);
        ear.rotation.z = -side * 1.2;
        g.add(ear);
      }
      g.add(mesh(new THREE.TorusGeometry(0.14, 0.04, 4, 8), 0xb08d4a, 0, 1.12, 0.2)); // goggles
      g.add(mesh(new THREE.BoxGeometry(0.1, 0.5, 0.1), DARK_STONE, 0.38, 0.45, 0.12)); // wrench
      break;
    case 'keeper':
      body(0x3e4a5c, 1.2, 0.4); head(SKIN[1], 1.42);
      g.add(mesh(new THREE.CylinderGeometry(0.03, 0.03, 2.2, 4), WOOD, -0.45, 1.1, 0)); // punt pole
      g.add(mesh(new THREE.BoxGeometry(0.5, 0.25, 0.08), 0xd9c27a, 0, 1.05, 0.33));    // gate badge
      break;
  }
  return g;
}

// ---------- the osprey ----------
export function ospreyModel() {
  const g = new THREE.Group();
  const BACK = 0x5a4632, BELLY = 0xe8e2d0;
  const body = mesh(new THREE.OctahedronGeometry(0.3, 0), BELLY);
  body.scale.set(0.8, 0.7, 1.6);
  g.add(body);
  const back = mesh(new THREE.OctahedronGeometry(0.3, 0), BACK, 0, 0.08, 0);
  back.scale.set(0.75, 0.45, 1.5);
  g.add(back);
  const head = mesh(new THREE.DodecahedronGeometry(0.15, 0), BELLY, 0, 0.16, 0.45);
  g.add(head);
  g.add(mesh(new THREE.BoxGeometry(0.31, 0.05, 0.14), 0x3a2c20, 0, 0.19, 0.45)); // eye stripe
  const beak = mesh(new THREE.ConeGeometry(0.05, 0.16, 4), 0x2b2b2b, 0, 0.12, 0.62);
  beak.rotation.x = Math.PI / 2 + 0.4;
  g.add(beak);
  const tail = mesh(new THREE.BoxGeometry(0.22, 0.04, 0.35), BACK, 0, 0.05, -0.55);
  g.add(tail);
  const wings = [-1, 1].map((side) => {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.18, 0.1, 0.05);
    const wing = mesh(new THREE.BoxGeometry(0.85, 0.04, 0.42), BACK, side * 0.45, 0, 0);
    const tip = mesh(new THREE.BoxGeometry(0.4, 0.035, 0.3), 0x3a2c20, side * 1.0, 0, -0.05);
    pivot.add(wing, tip);
    g.add(pivot);
    return pivot;
  });
  return { group: g, wings };
}
