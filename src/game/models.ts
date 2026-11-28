/**
 * Every model is built in code from simple shapes. One cell is 1 unit wide.
 * Art ideas start here: change a colour or add a shape, save, and look at the game.
 */
import * as THREE from 'three';
import type { Player, SpiritMode } from '../core/types';

/** One colour per player: blue, orange, yellow, purple. Player 0's is first. */
export const PLAYER_COLORS = [0x4da3ff, 0xff7a59, 0xffd166, 0xb07cff] as const;
/** A fallen player's buildings turn to grey ruins. */
const RUIN = 0x6f6a62;

const materials = new Map<number, THREE.MeshLambertMaterial>();
const mat = (color: number) => {
  let m = materials.get(color);
  if (!m) materials.set(color, (m = new THREE.MeshLambertMaterial({ color, flatShading: true })));
  return m;
};
const geometries = new Map<string, THREE.BufferGeometry>();
const geo = (key: string, make: () => THREE.BufferGeometry) => {
  let g = geometries.get(key);
  if (!g) geometries.set(key, (g = make()));
  return g;
};

function part(group: THREE.Group, g: THREE.BufferGeometry, color: number, x: number, y: number, z: number) {
  const mesh = new THREE.Mesh(g, mat(color));
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  return mesh;
}
const box = (w: number, h: number, d: number) => geo(`b${w},${h},${d}`, () => new THREE.BoxGeometry(w, h, d));
const tube = (top: number, bottom: number, h: number, sides: number) => geo(`c${top},${bottom},${h},${sides}`, () => new THREE.CylinderGeometry(top, bottom, h, sides));
const cone = (r: number, h: number, sides: number) => geo(`k${r},${h},${sides}`, () => new THREE.ConeGeometry(r, h, sides));
const lump = (r: number) => geo(`d${r}`, () => new THREE.DodecahedronGeometry(r, 0));

// Spirit art: visual dimensions only, independent of collision and movement.
const MIST = 0xe4ddba, SAGE = 0xb7c2ae, DEEP_MIST = 0x374a49;
const MOSS = 0x788e57, YOUNG_MOSS = 0xa6b578, PEAT = 0x847253, ROOT = 0x514b3a;

const spiritMaterials = new Map<number, THREE.MeshBasicMaterial>();
function spiritLight(g: THREE.Group, color: number, y: number, w: number, h: number) {
  let material = spiritMaterials.get(color);
  if (!material) spiritMaterials.set(color, (material = new THREE.MeshBasicMaterial({ color })));
  const light = new THREE.Mesh(geo('spirit-light', () => new THREE.OctahedronGeometry(1, 0)), material);
  light.position.y = y;
  light.scale.set(w / 2, h / 2, w / 2);
  g.add(light);
}

function wispWalk(g: THREE.Group, color: number) {
  // Open lantern mantle: the light is exposed between the folds.
  part(g, cone(0.19, 0.25, 6), MIST, 0, 0.735, 0);
  part(g, tube(0.11, 0.18, 0.09, 6), DEEP_MIST, 0, 0.585, 0);
  spiritLight(g, color, 0.48, 0.24, 0.22);
  part(g, tube(0.095, 0.13, 0.07, 6), color, 0, 0.35, 0);
  for (let i = 0; i < 3; i++) {
    const a = i * Math.PI * 2 / 3;
    const fold = part(g, cone(0.115, 0.25, 4), i === 1 ? SAGE : MIST,
      Math.sin(a) * 0.095, 0.205, Math.cos(a) * 0.095);
    fold.rotation.y = a;
  }
  // Ownership accent on the crown, visible from steep camera angles.
  part(g, tube(0.065, 0.105, 0.045, 6), color, 0, 0.76, 0);
}

function mireWalk(g: THREE.Group, color: number) {
  for (const x of [-0.205, 0.205]) for (const z of [-0.17, 0.17]) {
    const foot = part(g, lump(0.105), ROOT, x, 0.10, z);
    foot.scale.set(0.95, 1.0, 0.95);
  }
  part(g, tube(0.30, 0.24, 0.16, 7), PEAT, 0, 0.19, 0);
  // A full circumferential fissure, not a face on one side.
  part(g, tube(0.285, 0.30, 0.065, 7), color, 0, 0.3025, 0);
  part(g, tube(0.21, 0.34, 0.14, 7), MOSS, 0, 0.405, 0);
  const cap = part(g, lump(0.21), YOUNG_MOSS, -0.025, 0.46, 0.015);
  cap.scale.set(1.12, 0.35, 0.9);
  // Exposed light atop the moss makes ownership legible from above.
  const pool = part(g, lump(0.085), color, 0.11, 0.53, 0.065);
  pool.scale.set(1, 0.28, 0.72);
  for (const [x, z, tilt] of [[-0.13, -0.08, -0.28], [-0.19, -0.04, 0.22]]) {
    const sedge = part(g, cone(0.025, 0.11, 3), YOUNG_MOSS, x, 0.49, z);
    sedge.rotation.z = tilt;
  }
}

// Cursor builders use a local origin at the base of the light. The view owns altitude.
function wispCursor(g: THREE.Group, color: number) {
  spiritLight(g, color, 0.18, 0.19, 0.30);
  for (const sign of [-1, 1]) {
    const shard = part(g, cone(0.045, 0.12, 3), sign === 1 ? SAGE : MIST,
      sign * 0.09, 0.09, 0);
    shard.rotation.z = sign * 0.35;
    shard.castShadow = false;
  }
}

function mireCursor(g: THREE.Group, color: number) {
  spiritLight(g, color, 0.16, 0.25, 0.18);
  for (let i = 0; i < 3; i++) {
    const a = i * Math.PI * 2 / 3;
    const shard = part(g, lump(0.065), i === 0 ? YOUNG_MOSS : MOSS,
      Math.sin(a) * 0.105, 0.055, Math.cos(a) * 0.105);
    shard.scale.set(1, 0.55, 1);
    shard.castShadow = false;
  }
}

/** Height the cursor form floats at; the view only bobs it around ground level. */
const CURSOR_HEIGHT = 0.74;

/** A player's spirit, by spirit id and mode. An unknown spirit shows as a plain light. */
export function spiritModel(id: string, mode: SpiritMode, player: Player) {
  const g = new THREE.Group();
  const color = PLAYER_COLORS[player];
  if (id === 'wisp') (mode === 'walk' ? wispWalk : wispCursor)(g, color);
  else if (id === 'mire') (mode === 'walk' ? mireWalk : mireCursor)(g, color);
  else spiritLight(g, color, 0.2, 0.25, 0.3);
  if (mode === 'cursor') for (const c of g.children) c.position.y += CURSOR_HEIGHT;
  return g;
}

const STONE = 0xb8b2a6, WOOD = 0x8a5a3b, SKIN = 0xf2c29b, STEEL = 0xc9d3dd;

const towers: Record<string, (g: THREE.Group, color: number) => void> = {
  archer(g, color) {
    part(g, tube(0.28, 0.36, 0.8, 7), STONE, 0, 0.4, 0);
    part(g, tube(0.38, 0.34, 0.18, 7), WOOD, 0, 0.88, 0);
    part(g, cone(0.42, 0.45, 7), color, 0, 1.28, 0);
  },
  barracks(g, color) {
    part(g, box(0.82, 0.4, 0.7), STONE, 0, 0.2, 0);
    part(g, cone(0.64, 0.42, 4), color, 0, 0.61, 0).rotation.y = Math.PI / 4;
    part(g, box(0.2, 0.26, 0.05), WOOD, 0, 0.13, 0.36);
  },
  knight_hall(g, color) {
    part(g, box(0.86, 0.55, 0.74), STONE, 0, 0.28, 0);
    for (const x of [-0.34, 0.34]) {
      part(g, tube(0.14, 0.16, 0.95, 6), STONE, x, 0.48, -0.26);
      part(g, cone(0.2, 0.32, 6), color, x, 1.11, -0.26);
    }
    part(g, box(0.9, 0.12, 0.78), color, 0, 0.6, 0);
    part(g, box(0.28, 0.34, 0.05), WOOD, 0, 0.17, 0.38);
  },
};

const troops: Record<string, (g: THREE.Group, color: number) => void> = {
  soldier(g, color) {
    part(g, tube(0.1, 0.15, 0.28, 6), color, 0, 0.2, 0);
    part(g, lump(0.11), SKIN, 0, 0.43, 0);
    part(g, cone(0.12, 0.14, 6), STEEL, 0, 0.55, 0);
  },
  knight(g, color) {
    part(g, box(0.34, 0.38, 0.28), STEEL, 0, 0.27, 0);
    part(g, box(0.22, 0.22, 0.22), STEEL, 0, 0.58, 0);
    part(g, box(0.06, 0.16, 0.2), color, 0, 0.76, 0);
    part(g, box(0.07, 0.3, 0.26), color, 0.23, 0.28, 0.04);
  },
};

/** A tower or troop the code has no model for yet shows as a player-coloured block, so new content still works. */
function build(table: typeof towers, id: string, color: number) {
  const g = new THREE.Group();
  if (table[id]) table[id](g, color);
  else part(g, box(0.5, 0.5, 0.5), color, 0, 0.25, 0);
  return g;
}
export const towerModel = (id: string, player: Player, ruined = false) => {
  const g = build(towers, id, ruined ? RUIN : PLAYER_COLORS[player]);
  if (ruined) g.scale.y = 0.6;
  return g;
};
export const troopModel = (id: string, player: Player) => {
  const g = build(troops, id, PLAYER_COLORS[player]);
  g.scale.setScalar(1.35);
  return g;
};

export function castleModel(player: Player) {
  const g = new THREE.Group();
  part(g, box(0.8, 0.7, 0.8), STONE, 0, 0.35, 0);
  for (const x of [-0.4, 0.4]) for (const z of [-0.4, 0.4]) {
    part(g, tube(0.17, 0.19, 1, 6), STONE, x, 0.5, z);
    part(g, cone(0.24, 0.38, 6), PLAYER_COLORS[player], x, 1.19, z);
  }
  part(g, box(0.05, 0.6, 0.05), WOOD, 0, 1, 0);
  part(g, box(0.34, 0.2, 0.03), PLAYER_COLORS[player], 0.18, 1.18, 0);
  return g;
}

export function rockModel(seed: number) {
  const g = new THREE.Group();
  part(g, lump(0.38), 0x7d8594, 0, 0.2, 0).rotation.set(seed, seed * 1.7, 0);
  part(g, lump(0.19), 0x9aa1ad, 0.26, 0.1, 0.22).rotation.set(seed * 2.3, seed, 0);
  return g;
}


// Terrain: water sits a little below the ground, so towers and troops stand in it. See docs/gameplay/terrain.md.
const waters = new Map<number, THREE.MeshLambertMaterial>();
const water = (color: number, opacity: number) => {
  let m = waters.get(color);
  if (!m) waters.set(color, (m = new THREE.MeshLambertMaterial({ color, transparent: true, opacity, depthWrite: false })));
  return m;
};
const MUD = 0x6b6446, DEEP_BED = 0x243b4a, REED = 0x9bb05a, PLANK = 0x9a7a52, DEAD_WOOD = 0x7d776b;

/** A flat sheet of water at height `y`. */
function surface(group: THREE.Group, color: number, opacity: number, y: number) {
  const mesh = new THREE.Mesh(geo('water', () => new THREE.PlaneGeometry(1, 1)), water(color, opacity));
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = y;
  group.add(mesh);
}
/** A muddy bed with shallow water over it, and a few reeds. */
function shallowsBase(g: THREE.Group, seed: number, reeds: number) {
  part(g, box(1, 0.3, 1), MUD, 0, -0.27, 0).castShadow = false;
  surface(g, 0x7cc0c8, 0.7, -0.04);
  for (let i = 0; i < reeds; i++) {
    const a = seed * 2.39 + i * 2.1, h = 0.22 + ((seed + i) % 3) * 0.06;
    part(g, box(0.03, h, 0.03), REED, Math.cos(a) * 0.34, h / 2 - 0.05, Math.sin(a) * 0.34);
  }
}

/**
 * The model for one cell of terrain, or null for ground (the view draws its tiles itself).
 * `seed` varies each cell's details; it is only for looks.
 */
export function terrainModel(kind: string, seed: number): THREE.Group | null {
  const g = new THREE.Group();
  if (kind === 'shallows') shallowsBase(g, seed, 3);
  else if (kind === 'deep') {
    part(g, box(1, 0.3, 1), DEEP_BED, 0, -0.45, 0).castShadow = false;
    surface(g, 0x2f6f99, 0.85, -0.08);
  } else if (kind === 'causeway') {
    shallowsBase(g, seed, 0);
    // Planks across the way, on two beams.
    for (const z of [-0.33, 0, 0.33]) part(g, box(0.96, 0.05, 0.28), PLANK, 0, 0.0, z);
    for (const x of [-0.42, 0.42]) part(g, box(0.08, 0.12, 0.98), WOOD, x, -0.06, 0);
  } else if (kind === 'tree') {
    shallowsBase(g, seed, 1);
    part(g, tube(0.08, 0.16, 1.1, 6), DEAD_WOOD, 0, 0.5, 0).rotation.z = ((seed % 5) - 2) * 0.04;
    part(g, box(0.05, 0.4, 0.05), DEAD_WOOD, 0.14, 0.85, 0).rotation.z = -0.7;
    part(g, box(0.05, 0.32, 0.05), DEAD_WOOD, -0.12, 0.7, 0.05).rotation.z = 0.8;
    for (let i = 0; i < 3; i++) {
      const a = seed + i * 2.1;
      part(g, box(0.06, 0.06, 0.3), DEAD_WOOD, Math.cos(a) * 0.15, -0.01, Math.sin(a) * 0.15).rotation.y = a;
    }
  } else return null;
  return g;
}

// The sluice (docs/gameplay/sluice.md). A placeholder until the full art: a gate leaf that rises as the wheel turns,
// and a capstan wheel at each end. The view moves the parts from the match state.
const GATE_WOOD = 0x5a4532, PIER = 0x8b9187;

/** The gate leaf: a timber slab `length` cells long and 1.3 tall, its bottom edge at y 0. */
export function sluiceLeaf(length: number) {
  const g = new THREE.Group();
  part(g, box(0.16, 1.3, length - 0.04), GATE_WOOD, 0, 0.65, 0);
  for (const y of [0.2, 0.65, 1.1]) part(g, box(0.2, 0.07, length), DEAD_WOOD, 0, y, 0);
  return g;
}

/**
 * A capstan wheel on a stone post. `spin` turns about the axle (x). `hands[p]` is a light in player p's colour,
 * shown while that player holds the wheel.
 */
export function sluiceWheel() {
  const g = new THREE.Group();
  part(g, box(0.26, 0.5, 0.26), PIER, 0, 0.25, 0);
  const spin = new THREE.Group();
  spin.position.y = 0.62;
  g.add(spin);
  part(spin, tube(0.3, 0.3, 0.06, 8), WOOD, 0, 0, 0).rotation.z = Math.PI / 2;
  for (let k = 0; k < 3; k++) part(spin, box(0.08, 0.68, 0.05), GATE_WOOD, 0, 0, 0).rotation.x = (k * Math.PI) / 3;
  const hands = PLAYER_COLORS.map((color, p) => {
    const light = new THREE.Mesh(geo('spirit-light', () => new THREE.OctahedronGeometry(1, 0)), new THREE.MeshBasicMaterial({ color }));
    light.scale.setScalar(0.07);
    light.position.set(0, 1.02, (p - 1.5) * 0.14);
    light.visible = false;
    g.add(light);
    return light;
  });
  return { group: g, spin, hands };
}
