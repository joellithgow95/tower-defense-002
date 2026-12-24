/**
 * The sandbox map: the lake at the edge of Old Lyth, at dawn.
 * The south shore where you wake, the settlers' camp, a broken causeway across the water,
 * and the ruins of Lythgoe, where people still live. East of the ruins, a broken tower
 * stands in the lake, and the only way up is across the drowned pillars.
 *
 * Moving something? Change its numbers here. Units are metres-ish: the player is about 1.7 tall.
 */
import * as THREE from 'three';
import type { Look } from './people';
import type { Solid } from './rules';

// ---------- palette (from docs/worldbuilding/ideas/drowned-woods-visual-language.md, warmed for dawn) ----------
const MOSS = 0x788e57, YOUNG_MOSS = 0x93a467, PEAT = 0x6f5d43, SILT = 0xb8b08f, DEEP = 0x34433f;
const STONE = 0xb2ab98, OLD_STONE = 0x8f8a79, DARK_STONE = 0x6f6a5d, MOSSY = 0x6f8455;
const WOOD = 0x6b5238, DEAD_WOOD = 0x9a968a, CANVAS = 0xd8ccb0, LEAF = 0x4f6a3a;
export const FOG = 0xd2c8b8;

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
const glowMat = (color: number) => new THREE.MeshBasicMaterial({ color });

/** A small seeded random so the place looks the same every time. */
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
  { x: 0, z: 8, r: 13, h: 0.5 },      // the south shore
  { x: 12, z: 12, r: 9, h: 0.6 },     // the settlers' camp
  { x: -12, z: 5, r: 6, h: 0.45 },    // the shingle where you wake
  { x: 0, z: -44, r: 12, h: 1 },      // Lythgoe
  { x: 8, z: -52, r: 7, h: 1 },       // Lythgoe's east end
  { x: -26, z: -18, r: 3, h: 0.4 },   // reedy islets out in the lake
  { x: 24, z: -16, r: 2.5, h: 0.3 },
];

/** Ground height at (x, z). Water is at 0; below DEEP_WATER (rules.ts) is too deep to wade. */
export function groundHeight(x: number, z: number) {
  let best = -2.5;
  for (const i of ISLANDS) {
    const e = Math.hypot(x - i.x, z - i.z) - i.r;
    let y: number;
    if (e <= 0) y = i.h + 0.06 * Math.sin(x * 0.9 + z * 0.4) * Math.cos(z * 0.7);
    else {
      y = i.h - 0.25 * e;                      // a gentle slope into silty shallows
      const lip = (i.h + 0.3) / 0.25;
      if (e > lip) y = -0.3 - (e - lip) * 1.4; // then a drop into the dark lake
    }
    best = Math.max(best, y);
  }
  return Math.max(best, -2.5);
}

// ---------- places the story uses ----------
export const START = new THREE.Vector3(-12, 0.45, 4);
export const TOWER = { x: 25.5, z: -52.3, r: 2.6, top: 10 };
export const PERCH = new THREE.Vector3(TOWER.x, TOWER.top, TOWER.z);
export const REED_SPOT = new THREE.Vector3(TOWER.x + 0.9, TOWER.top, TOWER.z + 0.7);
export const MECHANISM = new THREE.Vector3(0, 3.2, -48.5);
/** Where each place is, for the place-name card. */
export const AREAS = {
  camp: (x: number, z: number) => Math.hypot(x - 12, z - 10) < 7,
  lythgoe: (_x: number, z: number) => z < -31,
  tower: (x: number, z: number) => Math.hypot(x - TOWER.x, z - TOWER.z) < 3.5,
};

export type Mover = { solid: Extract<Solid, { kind: 'box' }>; mesh: THREE.Object3D; baseZ: number; amp: number; speed: number; dz: number };

export type World = {
  scene: THREE.Scene;
  sun: THREE.DirectionalLight;
  solids: Solid[];
  movers: Mover[];
  /** Moves what moves. Returns how strongly the old ring is answering the player, 0 to 1. */
  update: (t: number, dt: number, player: THREE.Vector3) => { mechanism: number };
};

export function buildWorld(): World {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(FOG);
  scene.fog = new THREE.Fog(FOG, 26, 120);

  scene.add(new THREE.HemisphereLight(0xf6e6d2, 0x4a4a38, 1.5));
  const sun = new THREE.DirectionalLight(0xffcf9c, 2.1); // low dawn sun from the east
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  const sc = sun.shadow.camera;
  sc.left = -24; sc.right = 24; sc.top = 24; sc.bottom = -24; sc.near = 1; sc.far = 140;
  sun.shadow.bias = -0.0008;
  scene.add(sun, sun.target);

  const solids: Solid[] = [];
  const rand = seeded(11);
  const at = (x: number, z: number) => groundHeight(x, z);
  const add = (...o: THREE.Object3D[]) => scene.add(...o);
  const block = (x: number, z: number, hw: number, hd: number, top: number) => solids.push({ kind: 'box', x, z, hw, hd, top });
  const post = (x: number, z: number, r: number, top: number) => solids.push({ kind: 'cyl', x, z, r, top });

  // Terrain: one big flat-shaded sheet coloured by height.
  const terrain = new THREE.PlaneGeometry(260, 260, 180, 180);
  terrain.rotateX(-Math.PI / 2);
  terrain.translate(0, 0, -20);
  const pos = terrain.attributes.position as THREE.BufferAttribute;
  const colors: number[] = [];
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const y = at(pos.getX(i), pos.getZ(i));
    pos.setY(i, y);
    c.setHex(y > 0.35 ? (rand() < 0.3 ? YOUNG_MOSS : MOSS) : y > 0.05 ? PEAT : y > -0.45 ? SILT : DEEP);
    colors.push(c.r, c.g, c.b);
  }
  terrain.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  terrain.computeVertexNormals();
  const ground = new THREE.Mesh(terrain, new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }));
  ground.receiveShadow = true;
  add(ground);

  const water = new THREE.Mesh(
    new THREE.PlaneGeometry(700, 700).rotateX(-Math.PI / 2),
    new THREE.MeshLambertMaterial({ color: 0x6a8680, transparent: true, opacity: 0.74 }),
  );
  water.position.y = -0.02;
  water.receiveShadow = true;
  add(water);

  // ---------- the shingle where you wake ----------
  for (let i = 0; i < 40; i++) {
    const a = rand() * Math.PI * 2, d = 2 + rand() * 5;
    const x = -12 + Math.cos(a) * d, z = 5 + Math.sin(a) * d;
    add(mesh(new THREE.DodecahedronGeometry(0.08 + rand() * 0.14, 0), rand() < 0.5 ? 0x9d978a : 0x7c776c, x, at(x, z), z));
  }
  const driftwood = mesh(new THREE.CylinderGeometry(0.15, 0.2, 3, 5), DEAD_WOOD, -14, 0.5, 2.5);
  driftwood.rotation.set(0, 0.6, Math.PI / 2);
  add(driftwood);

  // ---------- the settlers' camp ----------
  const tent = (x: number, z: number, rot: number) => {
    const g = new THREE.Group();
    g.position.set(x, at(x, z), z);
    g.rotation.y = rot;
    const body = mesh(new THREE.ConeGeometry(1.9, 2.4, 4), CANVAS, 0, 1.2, 0);
    body.rotation.y = Math.PI / 4;
    body.scale.set(1, 1, 1.4);
    g.add(body);
    g.add(mesh(new THREE.BoxGeometry(0.7, 1.1, 0.05), 0x3b2f22, 0, 0.55, 1.75));
    g.add(mesh(new THREE.CylinderGeometry(0.04, 0.04, 2.8, 4), WOOD, 0, 1.4, 0));
    add(g);
    post(x, z, 1.5, 3);
  };
  tent(9, 6, 0.3);
  tent(15.5, 5.5, -0.4);
  tent(17, 12.5, -1.4);
  tent(12, 16, 3);
  // The cookfire.
  const fire = new THREE.Group();
  fire.position.set(11, at(11, 10.5), 10.5);
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2;
    fire.add(mesh(new THREE.DodecahedronGeometry(0.18, 0), DARK_STONE, Math.cos(a) * 0.6, 0.1, Math.sin(a) * 0.6));
  }
  const flame = new THREE.Mesh(new THREE.ConeGeometry(0.32, 0.8, 5), glowMat(0xffa64a));
  flame.position.y = 0.45;
  const flame2 = new THREE.Mesh(new THREE.ConeGeometry(0.18, 0.5, 5), glowMat(0xffe08a));
  flame2.position.y = 0.4;
  fire.add(flame, flame2);
  const fireLight = new THREE.PointLight(0xff9a4a, 8, 9, 1.4);
  fireLight.position.y = 1;
  fire.add(fireLight);
  add(fire);
  post(11, 10.5, 0.7, 0.9);
  // Logs to sit on, a cart, crates and seed sacks.
  for (const [x, z, r] of [[9.2, 9.4, 0.5], [12.8, 11.8, 2.2], [11.4, 12.5, 1.4]]) {
    const log = mesh(new THREE.CylinderGeometry(0.22, 0.22, 1.6, 6), WOOD, x, at(x, z) + 0.22, z);
    log.rotation.set(0, r, Math.PI / 2);
    add(log);
  }
  const cart = new THREE.Group();
  cart.position.set(6, at(6, 14), 14);
  cart.rotation.y = 0.5;
  cart.add(mesh(new THREE.BoxGeometry(1.6, 0.5, 2.4), WOOD, 0, 0.8, 0));
  for (const s of [-1, 1]) {
    const wheel = mesh(new THREE.CylinderGeometry(0.5, 0.5, 0.1, 8), 0x4c3a28, s * 0.85, 0.5, 0);
    wheel.rotation.z = Math.PI / 2;
    cart.add(wheel);
  }
  for (let i = 0; i < 3; i++) cart.add(mesh(new THREE.DodecahedronGeometry(0.33, 0), 0xc9b48a, -0.3 + i * 0.3, 1.3, -0.5 + i * 0.4));
  add(cart);
  block(6, 14, 1.2, 1.4, 2);
  for (const [x, z] of [[15, 9], [15.6, 9.7], [8, 4]]) { add(mesh(new THREE.BoxGeometry(0.7, 0.6, 0.7), 0x8a6a44, x, at(x, z) + 0.3, z)); block(x, z, 0.35, 0.35, at(x, z) + 0.6); }
  // A rough fence and a field the settlers have started to dig.
  for (let i = 0; i < 9; i++) { const x = 18 + i * 1.2, z = 18 - i * 0.6; add(mesh(new THREE.CylinderGeometry(0.06, 0.08, 1.1, 4), WOOD, x, at(x, z) + 0.5, z)); }
  for (let i = 0; i < 6; i++) add(mesh(new THREE.BoxGeometry(5, 0.08, 0.35), 0x5a4632, 19, at(19, 13 + i * 0.8) + 0.04, 13 + i * 0.8));

  // Living trees.
  for (const [x, z, s] of [[-4, 14, 1.2], [3, 17, 1], [-8, 11, 0.9], [20, 9, 1.1], [7, 19, 1.2], [-6, -38, 0.8], [11, -56, 1]]) {
    const y = at(x, z);
    add(mesh(new THREE.CylinderGeometry(0.15 * s, 0.25 * s, 1.4 * s, 5), WOOD, x, y + 0.7 * s, z));
    add(mesh(new THREE.ConeGeometry(1.3 * s, 2.4 * s, 6), LEAF, x, y + 2.4 * s, z));
    add(mesh(new THREE.ConeGeometry(1 * s, 1.8 * s, 6), 0x5c7a42, x, y + 3.4 * s, z));
    post(x, z, 0.3 * s, 5);
  }

  // ---------- the old causeway: slabs, with two of them sunk ----------
  for (let i = 0; i < 9; i++) {
    const z = -7.5 - i * 2.5;
    if (i === 3 || i === 6) {
      // Missing: the sunk slab shows under the water, so you can see where the road was.
      const sunk = mesh(new THREE.BoxGeometry(2.8, 0.4, 2.1), OLD_STONE, 0.2, -0.9, z);
      sunk.rotation.z = 0.25;
      add(sunk);
      continue;
    }
    const slab = mesh(new THREE.BoxGeometry(3, 0.5, 2.46), i % 2 ? STONE : OLD_STONE, 0, 0.45, z);
    slab.rotation.z = (rand() - 0.5) * 0.04;
    add(slab);
    add(mesh(new THREE.BoxGeometry(3.2, 2.5, 2.4), DARK_STONE, 0, -1.1, z));
    block(0, z, 1.5, 1.25, 0.7);
    if (i % 3 === 1) add(mesh(new THREE.BoxGeometry(0.3, 0.25, 0.3), MOSSY, 1.2, 0.8, z + 0.6));
  }
  // Low steps up onto the causeway at each end.
  for (const z of [-6, -29.3]) {
    add(mesh(new THREE.BoxGeometry(2.6, 0.8, 1.2), OLD_STONE, 0, 0.05, z));
    block(0, z, 1.3, 0.6, 0.45);
  }
  // Lantern poles the settlers planted as far as they dared.
  for (const [x, z] of [[1.9, -6], [1.9, -12.5]]) {
    add(mesh(new THREE.CylinderGeometry(0.06, 0.08, 2.2, 5), WOOD, x, Math.max(0, at(x, z)) + 1.1, z));
    add(mesh(new THREE.OctahedronGeometry(0.16, 0), glowMat(0xffd98a), x - 0.2, Math.max(0, at(x, z)) + 2, z));
  }

  // ---------- Lythgoe ----------
  const Y = 1;
  // A wide stone plaza, with steps down to the water where the net-mender works.
  add(mesh(new THREE.BoxGeometry(14, 0.3, 10), OLD_STONE, 0, Y - 0.1, -41));
  for (let i = 0; i < 3; i++) add(mesh(new THREE.BoxGeometry(10 - i, 0.3, 0.9), STONE, -1, 0.7 - i * 0.3, -35 + i * 0.9));
  // The hall: three tall, broken walls around the old ring.
  const wall = (x: number, z: number, w: number, d: number, h: number) => {
    add(mesh(new THREE.BoxGeometry(w, h, d), STONE, x, Y + h / 2, z));
    add(mesh(new THREE.BoxGeometry(w + 0.1, 0.3, d + 0.1), MOSSY, x, Y + h + 0.05, z));
    block(x, z, w / 2, d / 2, Y + h);
  };
  wall(-5.2, -47, 0.8, 8, 6.5);
  wall(5.2, -46, 0.8, 6, 4.2); // the east wall has fallen lower
  wall(-2, -51.2, 7.2, 0.8, 7.5);
  wall(3.4, -51.2, 2.2, 0.8, 3);
  // Columns along the open front, some broken.
  for (const [i, h] of [5.5, 2.2, 5.5, 1.2, 4.8].entries()) {
    const x = -4.2 + i * 2.1, z = -42.4;
    add(mesh(new THREE.CylinderGeometry(0.45, 0.5, h, 8), i % 2 ? OLD_STONE : STONE, x, Y + h / 2, z));
    if (h > 5) add(mesh(new THREE.BoxGeometry(1.2, 0.35, 1.2), STONE, x, Y + h + 0.17, z));
    post(x, z, 0.5, Y + h);
  }
  // A fallen column across the plaza.
  for (let k = 0; k < 3; k++) {
    const drum = mesh(new THREE.CylinderGeometry(0.48, 0.48, 1.1, 8), OLD_STONE, -6.8 + k * 1.15, Y + 0.45, -39.5 + k * 0.25);
    drum.rotation.set(0, 0.2, Math.PI / 2);
    add(drum);
  }
  block(-5.6, -39.2, 1.8, 0.5, Y + 0.9);
  // The old ring in the hall: a stone hoop on a plinth, with a light inside that answers you.
  const ringGroup = new THREE.Group();
  ringGroup.position.copy(MECHANISM);
  const hoop = mesh(new THREE.TorusGeometry(1.5, 0.28, 6, 16), DARK_STONE);
  ringGroup.add(hoop);
  const rune = new THREE.MeshBasicMaterial({ color: 0x3d4f52 });
  const inner = new THREE.Mesh(new THREE.TorusGeometry(1.5, 0.1, 4, 16), rune);
  inner.position.z = 0.22;
  ringGroup.add(inner);
  const heart = new THREE.Mesh(new THREE.OctahedronGeometry(0.3, 0), rune);
  ringGroup.add(heart);
  const ringLight = new THREE.PointLight(0x9fe6ff, 0, 8, 1.4);
  ringGroup.add(ringLight);
  add(ringGroup);
  add(mesh(new THREE.BoxGeometry(2.4, 1.3, 1.2), OLD_STONE, MECHANISM.x, Y + 0.4, MECHANISM.z));
  block(MECHANISM.x, MECHANISM.z, 1.6, 0.6, 4);
  // Signs that people live here: drying racks with fish, traps, a net, lanterns, a lean-to against the wall.
  const rack = (x: number, z: number, rot: number) => {
    const g = new THREE.Group();
    g.position.set(x, at(x, z), z);
    g.rotation.y = rot;
    for (const s of [-1, 1]) g.add(mesh(new THREE.CylinderGeometry(0.05, 0.05, 1.8, 4), WOOD, s * 0.9, 0.9, 0));
    g.add(mesh(new THREE.CylinderGeometry(0.03, 0.03, 2, 4).rotateZ(Math.PI / 2), WOOD, 0, 1.7, 0));
    for (let i = 0; i < 5; i++) {
      const fish = mesh(new THREE.OctahedronGeometry(0.12, 0), 0xb9b6a2, -0.7 + i * 0.35, 1.45, 0);
      fish.scale.set(0.6, 2, 0.4);
      g.add(fish);
    }
    add(g);
    post(x, z, 0.3, 2);
  };
  rack(-7.5, -37, 0.3);
  rack(-1, -38.5, -0.1);
  for (const [x, z] of [[-6, -33.6], [-1, -32.8], [3, -33.4]]) {
    const trap = mesh(new THREE.ConeGeometry(0.35, 1, 6, 1, true), 0x9c8a5c, x, 0.05, z);
    trap.rotation.x = Math.PI / 2;
    add(trap);
  }
  add(mesh(new THREE.BoxGeometry(2.4, 0.03, 1.6), 0x6b6650, -3.2, 0.88, -35.7)); // the net, spread on the steps
  const leanTo = new THREE.Group();
  leanTo.position.set(-7.6, Y, -45);
  leanTo.add(mesh(new THREE.BoxGeometry(2.4, 0.1, 3.4), 0x8a7a50, 0, 2.1, 0));
  leanTo.children[0].rotation.z = -0.35;
  for (const z of [-1.5, 1.5]) leanTo.add(mesh(new THREE.CylinderGeometry(0.06, 0.06, 1.8, 4), WOOD, -1, 0.9, z));
  add(leanTo);
  for (const [x, z, h] of [[-3.5, -36.6, 2.2], [1.5, -36.4, 2.0], [-7.2, -43.6, 2.2]]) {
    add(mesh(new THREE.CylinderGeometry(0.05, 0.06, h, 5), WOOD, x, Y + h / 2, z));
    add(mesh(new THREE.OctahedronGeometry(0.14, 0), glowMat(0xbfe8d0), x + 0.15, Y + h - 0.1, z));
  }

  // ---------- stairs up to the east terrace ----------
  for (let i = 0; i < 4; i++) {
    const x = 6.8 + i * 0.8, top = Y + 0.4 * (i + 1);
    add(mesh(new THREE.BoxGeometry(0.8, top + 1, 2.4), i % 2 ? STONE : OLD_STONE, x, (top - 1) / 2, -47.8));
    block(x, -47.8, 0.4, 1.2, top);
  }
  const terrace = { x: 11.4, z: -48.4, hw: 1.8, hd: 2.6, top: 2.6 };
  add(mesh(new THREE.BoxGeometry(terrace.hw * 2, terrace.top + 1, terrace.hd * 2), STONE, terrace.x, (terrace.top - 1) / 2, terrace.z));
  add(mesh(new THREE.BoxGeometry(terrace.hw * 2 + 0.1, 0.12, terrace.hd * 2 + 0.1), MOSSY, terrace.x, terrace.top + 0.02, terrace.z));
  block(terrace.x, terrace.z, terrace.hw, terrace.hd, terrace.top);

  // ---------- the drowned pillars up to the broken tower: the secret way ----------
  const pillar = (x: number, z: number, r: number, top: number) => {
    const h = top + 2.5;
    const m = mesh(new THREE.CylinderGeometry(r * 0.92, r * 1.05, h, 8), rand() < 0.5 ? STONE : OLD_STONE, x, top - h / 2, z);
    m.rotation.y = rand() * 3;
    add(m);
    add(mesh(new THREE.CylinderGeometry(r * 1.02, r * 1.02, 0.1, 8), MOSSY, x, top + 0.02, z));
    post(x, z, r, top);
  };
  pillar(15.2, -46, 0.75, 3.4);
  pillar(17.6, -44.6, 0.7, 4.3);
  // A fallen beam that drifts back and forth on its chains. Stand on it and it carries you.
  const log = new THREE.Group();
  const logMesh = mesh(new THREE.CylinderGeometry(0.45, 0.45, 2.6, 7), 0x8a8274);
  logMesh.rotation.z = Math.PI / 2;
  log.add(logMesh);
  log.position.set(20.4, 5 - 0.45, -45.5);
  add(log);
  const logSolid = { kind: 'box' as const, x: 20.4, z: -45.5, hw: 1.3, hd: 0.45, top: 5 };
  solids.push(logSolid);
  for (const z of [-48.2, -42.8]) add(mesh(new THREE.CylinderGeometry(0.12, 0.12, 9, 5), WOOD, 20.4, 1.5, z));
  const movers: Mover[] = [{ solid: logSolid, mesh: log, baseZ: -45.5, amp: 1.5, speed: 0.9, dz: 0 }];
  pillar(23.4, -44.8, 0.7, 5.9);
  add(mesh(new THREE.BoxGeometry(1.4, 9.5, 1.4), STONE, 25.8, 7 - 4.75, -46.2));
  block(25.8, -46.2, 0.7, 0.7, 7);
  pillar(28.2, -47.6, 0.65, 8);
  pillar(28.6, -50.4, 0.6, 9);

  // The broken tower and its perch.
  add(mesh(new THREE.CylinderGeometry(TOWER.r, TOWER.r + 0.6, TOWER.top + 2.5, 9), STONE, TOWER.x, (TOWER.top - 2.5) / 2, TOWER.z));
  add(mesh(new THREE.CylinderGeometry(TOWER.r + 0.05, TOWER.r + 0.05, 0.15, 9), MOSSY, TOWER.x, TOWER.top + 0.02, TOWER.z));
  post(TOWER.x, TOWER.z, TOWER.r, TOWER.top);
  for (let i = 0; i < 9; i++) {
    if (i === 1 || i === 2 || i === 6) continue; // gaps where the crenellations fell
    const a = (i / 9) * Math.PI * 2 + 0.2;
    const merlon = mesh(new THREE.BoxGeometry(0.6, 0.6 + (i % 3) * 0.3, 0.5), DARK_STONE, TOWER.x + Math.cos(a) * (TOWER.r - 0.25), TOWER.top + 0.4, TOWER.z + Math.sin(a) * (TOWER.r - 0.25));
    merlon.rotation.y = -a;
    add(merlon);
  }
  // The four song notches carved into the floor.
  for (let i = 0; i < 4; i++) add(mesh(new THREE.BoxGeometry(0.18, 0.04, 0.5), 0x4b473e, TOWER.x - 0.8 + i * 0.5, TOWER.top + 0.03, TOWER.z - 0.8 + [0.25, 0, 0.5, 0][i]));
  const nest = mesh(new THREE.TorusGeometry(0.55, 0.22, 5, 9), 0x7a6545, TOWER.x - 1.1, TOWER.top + 0.25, TOWER.z + 0.9);
  nest.rotation.x = Math.PI / 2;
  add(nest);
  const reed = new THREE.Group();
  reed.position.copy(REED_SPOT);
  for (let i = 0; i < 7; i++) {
    const stem = mesh(new THREE.ConeGeometry(0.035, 1.3 + (i % 3) * 0.25, 3), 0xd6d3a4);
    stem.position.set(Math.cos(i * 2.4) * 0.18, 0.65, Math.sin(i * 2.4) * 0.18);
    reed.add(stem);
  }
  const glint = new THREE.Mesh(new THREE.OctahedronGeometry(0.1, 0), glowMat(0xfff6c2));
  glint.position.y = 1.5;
  reed.add(glint);
  add(reed);

  // ---------- drowned trees and fallen masonry out in the lake ----------
  const avoid = (x: number, z: number) =>
    at(x, z) > -0.9 ||
    (Math.abs(x) < 4 && z < -4 && z > -31) ||   // the causeway
    (x > 12 && x < 31 && z > -56 && z < -41);   // the pillars and the tower
  for (let n = 0; n < 80; n++) {
    const x = (rand() - 0.5) * 110, z = 10 - rand() * 90;
    if (avoid(x, z)) continue;
    if (rand() < 0.25) {
      const b = mesh(new THREE.BoxGeometry(1 + rand(), 1 + rand() * 2, 1 + rand()), OLD_STONE, x, -0.4, z);
      b.rotation.set(rand() * 0.4, rand() * 3, rand() * 0.4);
      add(b);
      post(x, z, 0.8, 1.5);
      continue;
    }
    const h = 4 + rand() * 5, r = 0.25 + rand() * 0.3;
    add(mesh(new THREE.CylinderGeometry(r * 0.5, r, h, 5), DEAD_WOOD, x, h / 2 - 1.5, z));
    for (let b = 0; b < 2; b++) {
      const branch = mesh(new THREE.CylinderGeometry(0.05, 0.1, 1.6, 4), DEAD_WOOD, x, h * (0.5 + b * 0.2) - 1.5, z);
      branch.rotation.set(0.9 * (b ? 1 : -1), rand() * 3, 0.6);
      add(branch);
    }
    post(x, z, r + 0.1, 20);
  }

  // ---------- reeds along the shallows ----------
  const reedGeo = new THREE.ConeGeometry(0.05, 1, 3);
  reedGeo.translate(0, 0.5, 0);
  const reeds = new THREE.InstancedMesh(reedGeo, mat(0x9aa266), 1600);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), s = new THREE.Vector3(), p = new THREE.Vector3();
  let count = 0;
  for (let tries = 0; tries < 40000 && count < reeds.count; tries++) {
    const x = (rand() - 0.5) * 110, z = 25 - rand() * 95;
    const y = at(x, z);
    if (y < -0.4 || y > 0.15) continue;
    if (Math.abs(x) < 2.2 && z < -4 && z > -31) continue; // keep the causeway clear
    e.set((rand() - 0.5) * 0.3, rand() * 3, (rand() - 0.5) * 0.3);
    q.setFromEuler(e);
    s.set(1, 0.6 + rand() * 0.9, 1);
    m4.compose(p.set(x, y, z), q, s);
    reeds.setMatrixAt(count++, m4);
  }
  reeds.count = count;
  add(reeds);

  const update = (t: number, dt: number, player: THREE.Vector3) => {
    for (const m of movers) {
      const z = m.baseZ + Math.sin(t * m.speed) * m.amp;
      m.dz = z - m.solid.z;
      m.solid.z = z;
      m.mesh.position.z = z;
      m.mesh.position.y = m.solid.top - 0.45 + Math.sin(t * 2.1) * 0.03;
    }
    const flick = 0.85 + Math.sin(t * 11) * 0.08 + Math.sin(t * 17.3) * 0.07;
    flame.scale.set(1, flick, 1);
    flame2.scale.set(1, 2 - flick, 1);
    fireLight.intensity = 8 * flick;
    reed.children.forEach((stem, i) => { stem.rotation.z = Math.cos(i) * 0.15 + Math.sin(t * 1.6 + i) * 0.06; });
    glint.visible = Math.sin(t * 3) > 0.2;
    // The ring wakes as you come near: 0 far away, 1 standing right at it.
    const near = Math.max(0, 1 - Math.hypot(player.x - MECHANISM.x, player.z - MECHANISM.z) / 7);
    const pulse = near * (0.75 + Math.sin(t * 4) * 0.25);
    rune.color.setRGB(0.24 + pulse * 0.5, 0.31 + pulse * 0.6, 0.32 + pulse * 0.68);
    ringLight.intensity = pulse * 6;
    heart.rotation.y += dt * (0.3 + near * 3);
    hoop.rotation.z += dt * near * 0.4;
    return { mechanism: near };
  };

  return { scene, sun, solids, movers, update };
}

// ---------- people ----------
const SKIN = [0xc79a76, 0x9a6b4e, 0xe0b996, 0x7a5a43];
export type Figure = { group: THREE.Group; legs: THREE.Group[]; arms: THREE.Group[] };

/** A low-poly human. Legs and arms hang on pivots so they can swing when walking. */
export function humanModel(o: { coat: number; skin: number; scarf?: number; hood?: number; height?: number; hat?: number }): Figure {
  const g = new THREE.Group();
  const k = o.height ?? 1;
  const limb = (x: number, y: number, len: number, w: number, color: number) => {
    const pivot = new THREE.Group();
    pivot.position.set(x, y, 0);
    pivot.add(mesh(new THREE.BoxGeometry(w, len, w), color, 0, -len / 2, 0));
    g.add(pivot);
    return pivot;
  };
  const legs = [limb(-0.13 * k, 0.72 * k, 0.72 * k, 0.15 * k, 0x3a3328), limb(0.13 * k, 0.72 * k, 0.72 * k, 0.15 * k, 0x3a3328)];
  g.add(mesh(new THREE.CylinderGeometry(0.22 * k, 0.33 * k, 0.75 * k, 6), o.coat, 0, 1.05 * k, 0));
  const arms = [limb(-0.33 * k, 1.36 * k, 0.6 * k, 0.12 * k, o.coat), limb(0.33 * k, 1.36 * k, 0.6 * k, 0.12 * k, o.coat)];
  g.add(mesh(new THREE.DodecahedronGeometry(0.19 * k, 0), o.skin, 0, 1.6 * k, 0));
  if (o.scarf !== undefined) g.add(mesh(new THREE.TorusGeometry(0.17 * k, 0.06 * k, 4, 8).rotateX(Math.PI / 2), o.scarf, 0, 1.42 * k, 0));
  if (o.hood !== undefined) g.add(mesh(new THREE.ConeGeometry(0.25 * k, 0.45 * k, 6), o.hood, 0, 1.78 * k, -0.04 * k));
  if (o.hat !== undefined) {
    g.add(mesh(new THREE.CylinderGeometry(0.34 * k, 0.34 * k, 0.05, 8), o.hat, 0, 1.76 * k, 0));
    g.add(mesh(new THREE.CylinderGeometry(0.17 * k, 0.2 * k, 0.22 * k, 8), o.hat, 0, 1.87 * k, 0));
  }
  return { group: g, legs, arms };
}

/** You: a traveller in a long coat, with a scarf and a lantern in the player's colour. */
export function travelerModel(color: number) {
  const h = humanModel({ coat: 0x8a7556, skin: SKIN[0], scarf: color, hood: 0x6e5d45 });
  const lantern = new THREE.Group();
  lantern.position.set(0, -0.62, 0.08);
  lantern.add(mesh(new THREE.BoxGeometry(0.16, 0.2, 0.16), 0x3a3328));
  const flameGem = new THREE.Mesh(new THREE.OctahedronGeometry(0.08, 0), glowMat(color));
  flameGem.position.z = 0.09;
  lantern.add(flameGem);
  h.arms[1].add(lantern);
  h.group.add(mesh(new THREE.CylinderGeometry(0.33, 0.42, 0.45, 6), 0x8a7556, 0, 0.6, 0)); // coat tails
  return h;
}

export function personModel(look: Look): Figure {
  switch (look) {
    case 'cook': {
      const h = humanModel({ coat: 0x8a6a44, skin: SKIN[2] });
      h.group.add(mesh(new THREE.BoxGeometry(0.42, 0.6, 0.05), 0xe6dcc0, 0, 1.0, 0.3)); // apron
      return h;
    }
    case 'leader': return humanModel({ coat: 0x4c5a6c, skin: SKIN[1], hat: 0x3b3227, height: 1.05 });
    case 'scout': {
      const h = humanModel({ coat: 0x5f7461, skin: SKIN[3], hood: 0x4f6a3a });
      const bow = mesh(new THREE.TorusGeometry(0.5, 0.025, 3, 10, Math.PI), WOOD, 0.05, 1.1, -0.25);
      bow.rotation.set(0, Math.PI / 2, Math.PI / 2);
      h.group.add(bow);
      return h;
    }
    case 'kid': return humanModel({ coat: 0x7d8f6a, skin: SKIN[2], scarf: 0xc06a3d, height: 0.68 });
    case 'mender': {
      // Who the people of Lythgoe are is left open: a cloaked figure with its face in shadow.
      const g = new THREE.Group();
      g.add(mesh(new THREE.CylinderGeometry(0.3, 0.5, 1.45, 7), 0x52614c, 0, 0.72, 0));
      g.add(mesh(new THREE.ConeGeometry(0.42, 0.75, 7), MOSSY, 0, 1.75, 0));
      g.add(mesh(new THREE.DodecahedronGeometry(0.2, 0), 0x2d3330, 0, 1.52, 0.12));
      g.add(mesh(new THREE.TorusGeometry(0.2, 0.05, 3, 8), 0xb8b08f, 0.3, 0.9, 0.3)); // a coil of twine
      return { group: g, legs: [], arms: [] };
    }
    case 'tinkerer': {
      const g = new THREE.Group();
      g.add(mesh(new THREE.CylinderGeometry(0.22, 0.36, 0.85, 6), 0x7a6444, 0, 0.42, 0));
      g.add(mesh(new THREE.DodecahedronGeometry(0.26, 0), 0x7f9a54, 0, 1.05, 0));
      for (const side of [-1, 1]) {
        const ear = mesh(new THREE.ConeGeometry(0.08, 0.4, 3), 0x7f9a54, side * 0.3, 1.1, 0);
        ear.rotation.z = -side * 1.2;
        g.add(ear);
      }
      g.add(mesh(new THREE.TorusGeometry(0.14, 0.04, 4, 8), 0xb08d4a, 0, 1.12, 0.2)); // goggles
      g.add(mesh(new THREE.BoxGeometry(0.1, 0.5, 0.1), DARK_STONE, 0.38, 0.45, 0.12)); // a hammer
      return { group: g, legs: [], arms: [] };
    }
  }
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
  g.add(mesh(new THREE.DodecahedronGeometry(0.15, 0), BELLY, 0, 0.16, 0.45));
  g.add(mesh(new THREE.BoxGeometry(0.31, 0.05, 0.14), 0x3a2c20, 0, 0.19, 0.45)); // eye stripe
  const beak = mesh(new THREE.ConeGeometry(0.05, 0.16, 4), 0x2b2b2b, 0, 0.12, 0.62);
  beak.rotation.x = Math.PI / 2 + 0.4;
  g.add(beak);
  g.add(mesh(new THREE.BoxGeometry(0.22, 0.04, 0.35), BACK, 0, 0.05, -0.55));
  const wings = [-1, 1].map((side) => {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.18, 0.1, 0.05);
    pivot.add(mesh(new THREE.BoxGeometry(0.85, 0.04, 0.42), BACK, side * 0.45, 0, 0));
    pivot.add(mesh(new THREE.BoxGeometry(0.4, 0.035, 0.3), 0x3a2c20, side * 1.0, 0, -0.05));
    g.add(pivot);
    return pivot;
  });
  return { group: g, wings };
}
