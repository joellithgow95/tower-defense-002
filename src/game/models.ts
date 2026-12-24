/**
 * Every model is built in code from simple shapes. One cell is 1 unit wide.
 * Art ideas start here: change a colour or add a shape, save, and look at the game.
 */
import * as THREE from 'three';
import type { Player, ScenarioThemeOverrides, SpiritMode } from '../core/types';

type ModelBuilder = (group: THREE.Group, color: number) => void;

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

const spiritModels = {
  'mist-lantern': { walk: wispWalk, cursor: wispCursor },
  'moss-stone': { walk: mireWalk, cursor: mireCursor },
} satisfies Record<string, Record<'walk' | 'cursor', ModelBuilder>>;

const STONE = 0xb8b2a6, WOOD = 0x8a5a3b, SKIN = 0xf2c29b, STEEL = 0xc9d3dd;

// Model names describe the artwork. Gameplay IDs are mapped to them below.
const towerModels = {
  'round-watchtower'(g, color) {
    part(g, tube(0.28, 0.36, 0.8, 7), STONE, 0, 0.4, 0);
    part(g, tube(0.38, 0.34, 0.18, 7), WOOD, 0, 0.88, 0);
    part(g, cone(0.42, 0.45, 7), color, 0, 1.28, 0);
  },
  'roofed-house'(g, color) {
    part(g, box(0.82, 0.4, 0.7), STONE, 0, 0.2, 0);
    part(g, cone(0.64, 0.42, 4), color, 0, 0.61, 0).rotation.y = Math.PI / 4;
    part(g, box(0.2, 0.26, 0.05), WOOD, 0, 0.13, 0.36);
  },
  'fortified-hall'(g, color) {
    part(g, box(0.86, 0.55, 0.74), STONE, 0, 0.28, 0);
    for (const x of [-0.34, 0.34]) {
      part(g, tube(0.14, 0.16, 0.95, 6), STONE, x, 0.48, -0.26);
      part(g, cone(0.2, 0.32, 6), color, x, 1.11, -0.26);
    }
    part(g, box(0.9, 0.12, 0.78), color, 0, 0.6, 0);
    part(g, box(0.28, 0.34, 0.05), WOOD, 0, 0.17, 0.38);
  },
  // A small alternate model for comparing art with identical game rules.
  'square-watchtower'(g, color) {
    part(g, box(0.55, 0.8, 0.55), STONE, 0, 0.4, 0);
    part(g, box(0.75, 0.18, 0.75), WOOD, 0, 0.88, 0);
    part(g, cone(0.53, 0.45, 4), color, 0, 1.28, 0).rotation.y = Math.PI / 4;
  },
} satisfies Record<string, ModelBuilder>;

const troopModels = {
  'light-infantry'(g, color) {
    part(g, tube(0.1, 0.15, 0.28, 6), color, 0, 0.2, 0);
    part(g, lump(0.11), SKIN, 0, 0.43, 0);
    part(g, cone(0.12, 0.14, 6), STEEL, 0, 0.55, 0);
  },
  'armored-knight'(g, color) {
    part(g, box(0.34, 0.38, 0.28), STEEL, 0, 0.27, 0);
    part(g, box(0.22, 0.22, 0.22), STEEL, 0, 0.58, 0);
    part(g, box(0.06, 0.16, 0.2), color, 0, 0.76, 0);
    part(g, box(0.07, 0.3, 0.26), color, 0.23, 0.28, 0.04);
  },
} satisfies Record<string, ModelBuilder>;

/** Presentation only. Keys are stable content IDs; values select artwork from the registries above. */
export interface ModelTheme {
  readonly towers: Readonly<Partial<Record<string, keyof typeof towerModels>>>;
  readonly troops: Readonly<Partial<Record<string, keyof typeof troopModels>>>;
  readonly spirits: Readonly<Partial<Record<string, keyof typeof spiritModels>>>;
}

export const defaultModelTheme: ModelTheme = {
  towers: { archer: 'round-watchtower', stone_tower: 'square-watchtower', barracks: 'roofed-house', knight_hall: 'fortified-hall' },
  troops: { soldier: 'light-infantry', knight: 'armored-knight' },
  spirits: { wisp: 'mist-lantern', mire: 'moss-stone' },
};

/** A local art experiment. All other models use the default artwork. */
const previewOverrides: ScenarioThemeOverrides = {
  towers: { archer: 'square-watchtower' },
};
const previewModelTheme: ModelTheme = {
  ...defaultModelTheme,
  towers: { ...defaultModelTheme.towers, archer: 'square-watchtower' },
};

function mergeThemeSection<T extends string>(
  table: Record<T, unknown>,
  base: Readonly<Partial<Record<string, T>>>,
  overrides?: Readonly<Record<string, string>>,
): Readonly<Partial<Record<string, T>>> {
  if (!overrides) return { ...base };
  const merged: Partial<Record<string, T>> = { ...base };
  for (const [id, model] of Object.entries(overrides)) {
    if (Object.hasOwn(table, model)) merged[id] = model as T;
  }
  return merged;
}

/** Merge presentation-only scenario theme overrides onto a base theme, safely ignoring unknown model names. */
export function resolveModelTheme(base: ModelTheme, overrides?: ScenarioThemeOverrides): ModelTheme {
  if (!overrides) return base;
  return {
    towers: mergeThemeSection(towerModels, base.towers, overrides.towers),
    troops: mergeThemeSection(troopModels, base.troops, overrides.troops),
    spirits: mergeThemeSection(spiritModels, base.spirits, overrides.spirits),
  };
}

/**
 * Choose a theme using a local URL parameter and optional scenario overrides; unknown names use the default.
 * A local `?theme=preview` composes cleanly on top of scenario artwork without affecting simulation state.
 */
export function modelThemeFor(name: string | null, scenarioOverrides?: ScenarioThemeOverrides): ModelTheme {
  if (!scenarioOverrides) return name === 'preview' ? previewModelTheme : defaultModelTheme;
  const withScenario = resolveModelTheme(defaultModelTheme, scenarioOverrides);
  return name === 'preview' ? resolveModelTheme(withScenario, previewOverrides) : withScenario;
}

function mappedModel<T>(table: Record<string, T>, mapping: Readonly<Partial<Record<string, string>>>, id: string): T | undefined {
  const model = Object.hasOwn(mapping, id) ? mapping[id] : undefined;
  return model && Object.hasOwn(table, model) ? table[model] : undefined;
}

/** A player's spirit, by content ID and mode. An unmapped spirit shows as a plain light. */
export function spiritModel(id: string, mode: SpiritMode, player: Player, theme = defaultModelTheme) {
  const g = new THREE.Group();
  const color = PLAYER_COLORS[player];
  const model = mappedModel(spiritModels, theme.spirits, id);
  const form = mode === 'cursor' ? 'cursor' : 'walk';
  if (model) model[form](g, color);
  else spiritLight(g, color, 0.2, 0.25, 0.3);
  if (mode === 'cursor') for (const c of g.children) c.position.y += CURSOR_HEIGHT;
  return g;
}

/** An unmapped tower or troop shows as a player-coloured block, so new content still works. */
function build(builder: ModelBuilder | undefined, color: number) {
  const g = new THREE.Group();
  if (builder) builder(g, color);
  else part(g, box(0.5, 0.5, 0.5), color, 0, 0.25, 0);
  return g;
}
export const towerModel = (id: string, player: Player, ruined = false, theme = defaultModelTheme) => {
  const g = build(mappedModel(towerModels, theme.towers, id), ruined ? RUIN : PLAYER_COLORS[player]);
  if (ruined) g.scale.y = 0.6;
  return g;
};
export const troopModel = (id: string, player: Player, theme = defaultModelTheme) => {
  const g = build(mappedModel(troopModels, theme.troops, id), PLAYER_COLORS[player]);
  g.scale.setScalar(1.35);
  return g;
};

const ARMOR_DARK = 0x46515f, VISOR = 0x222933, BLADE = 0xe6eef6, GOLD = 0xffd166;
const SUSPENDED_STEEL = 0x7b8591, SUSPENDED_BLADE = 0x8c96a3;

/**
 * Presentation-only embodied avatar model (docs/gameplay/embodiment.md).
 * Active: tall champion silhouette with cape, pauldrons, crest, blade and glowing lantern in player colour.
 * Suspended: collapsed resting form on the ground marking the avatar's physical location while in spirit view.
 */
export function avatarModel(player: Player, status: 'active' | 'suspended') {
  const g = new THREE.Group();
  const color = PLAYER_COLORS[player];
  if (status === 'active') {
    // Armored lower greaves and skirt.
    part(g, tube(0.24, 0.30, 0.34, 6), ARMOR_DARK, 0, 0.17, 0);
    // Broad armored torso.
    part(g, box(0.46, 0.44, 0.34), STEEL, 0, 0.54, 0);
    // Player-coloured pauldrons visible from overhead and close third-person angles.
    part(g, box(0.18, 0.18, 0.28), color, -0.30, 0.68, 0);
    part(g, box(0.18, 0.18, 0.28), color, 0.30, 0.68, 0);
    // Flowing cape in player colour.
    const cape = part(g, box(0.46, 0.58, 0.08), color, 0, 0.44, 0.23);
    cape.rotation.x = 0.24;
    // Helmet, dark forward visor (-z), and prominent player-coloured crest.
    part(g, box(0.28, 0.26, 0.28), STEEL, 0, 0.92, 0);
    part(g, box(0.24, 0.07, 0.05), VISOR, 0, 0.92, -0.14);
    part(g, box(0.09, 0.26, 0.36), color, 0, 1.15, 0.04);
    part(g, cone(0.16, 0.18, 6), color, 0, 1.24, 0.02);
    // Glowing chest core and left-hand lantern in player colour.
    spiritLight(g, color, 0.56, 0.22, 0.24);
    let lanternMat = spiritMaterials.get(color);
    if (!lanternMat) spiritMaterials.set(color, (lanternMat = new THREE.MeshBasicMaterial({ color })));
    const lantern = new THREE.Mesh(geo('avatar-lantern', () => new THREE.OctahedronGeometry(0.12, 0)), lanternMat);
    lantern.position.set(-0.34, 0.52, -0.16);
    g.add(lantern);
    // Right-hand champion blade angled forward.
    part(g, box(0.07, 0.16, 0.07), WOOD, 0.36, 0.48, -0.12);
    part(g, box(0.18, 0.06, 0.08), GOLD, 0.36, 0.56, -0.15);
    const blade = part(g, box(0.06, 0.66, 0.11), BLADE, 0.36, 0.86, -0.22);
    blade.rotation.x = -0.24;
    return g;
  }
  // Suspended: collapsed/resting form on the ground in player colour so its physical position stays legible.
  part(g, tube(0.36, 0.44, 0.10, 7), color, 0, 0.05, 0);
  const torso = part(g, box(0.42, 0.20, 0.32), SUSPENDED_STEEL, 0, 0.17, 0.02);
  torso.rotation.set(0.34, 0, 0.16);
  const helm = part(g, box(0.24, 0.20, 0.24), SUSPENDED_STEEL, 0.04, 0.26, -0.16);
  helm.rotation.x = 0.48;
  const crest = part(g, box(0.08, 0.12, 0.24), color, 0.04, 0.36, -0.12);
  crest.rotation.x = 0.48;
  const restingBlade = part(g, box(0.06, 0.05, 0.54), SUSPENDED_BLADE, 0.34, 0.04, -0.04);
  restingBlade.rotation.y = 0.26;
  return g;
}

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


// Drowned Woods: opaque, layered colours suggest submerged surfaces without
// transparent sorting issues. All heights are visual; the board origin stays y=0.
const WET_PEAT = 0x929d69, WET_SILT = 0x899e89, SHALLOW = 0xa5bdb0;
const CHANNEL = 0x354f55, PAVING = 0xc5bda2, SILVERWOOD = 0xbfb8a6;
const SEDGE = 0x687d49, CATTAIL = 0x8e7550;

function wetDetail(g: THREE.Group, geometry: THREE.BufferGeometry, color: number,
  x: number, y: number, z: number) {
  const mesh = part(g, geometry, color, x, y, z);
  mesh.castShadow = false;
  return mesh;
}

function wetPlane(g: THREE.Group, color: number, y: number, w = 1, d = 1, x = 0, z = 0) {
  const mesh = wetDetail(g, geo(`wet-plane-${w}-${d}`, () => new THREE.PlaneGeometry(w, d)), color, x, y, z);
  mesh.rotation.x = -Math.PI / 2;
  return mesh;
}

function sedges(g: THREE.Group, x: number, z: number, seed: number, height: number) {
  for (let i = 0; i < 3; i++) {
    const a = seed * 2.39 + i * 2.1;
    const blade = wetDetail(g, cone(0.025, height, 3), i === 1 ? YOUNG_MOSS : SEDGE,
      x + Math.cos(a) * 0.045, height / 2 - 0.035, z + Math.sin(a) * 0.045);
    blade.rotation.z = (i - 1) * 0.24;
  }
  if (height > 0.2) {
    wetDetail(g, tube(0.013, 0.014, 0.055, 4), CATTAIL, x, height - 0.035, z);
  }
}

function peatBase(g: THREE.Group, seed: number, edge: boolean) {
  part(g, box(1, 0.3, 1), seed % 4 === 0 ? 0xa0aa77 : WET_PEAT, 0, -0.15, 0).castShadow = false;
  if (seed % 3 === 0) {
    const patch = wetPlane(g, PEAT, 0.001, 0.23, 0.13, -0.3, 0.25);
    patch.rotation.z = seed % 5;
  }
  if (edge && seed % 2 === 0) sedges(g, 0.34, -0.31, seed, 0.11);
}

function shallowsBase(g: THREE.Group, seed: number, edge: boolean) {
  part(g, box(1, 0.3, 1), PEAT, 0, -0.34, 0).castShadow = false;
  wetPlane(g, SHALLOW, -0.04);
  // Flat, muted bed markings are painted through the water, never stepping stones.
  if (seed % 4 === 0) {
    wetPlane(g, WET_SILT, -0.039, 0.32, 0.20, -0.23, 0.18);
    wetPlane(g, 0xa0ad99, -0.038, 0.29, 0.12, 0.20, -0.16);
  }
  if (seed % 5 === 0) wetPlane(g, 0xdfe7d7, -0.037, 0.24, 0.018, 0.22, 0.30);
  if (edge && seed % 2 === 0) {
    sedges(g, -0.34, -0.31, seed, 0.24);
    const pad = wetDetail(g, tube(0.075, 0.075, 0.012, 5), MOSS, 0.31, -0.027, 0.29);
    pad.rotation.y = seed;
  }
}

function wetRock(g: THREE.Group, seed: number) {
  const stone = part(g, lump(0.38), 0x858a80, 0, 0.24, 0);
  stone.scale.set(1, 0.88, 0.86);
  stone.rotation.y = seed;
  const cap = part(g, lump(0.29), MOSS, -0.035, 0.47, 0.02);
  cap.scale.set(0.95, 0.25, 0.82);
  part(g, lump(0.15), 0xa3a79a, 0.29, 0.12, 0.18);
  sedges(g, -0.34, 0.26, seed, 0.24);
  sedges(g, 0.28, -0.32, seed + 1, 0.19);
}

function drownedTree(g: THREE.Group, seed: number) {
  const height = 0.82 + (seed % 3) * 0.12;
  const trunk = part(g, tube(0.065, 0.14, height, 5), SILVERWOOD, 0, height / 2 - 0.04, 0);
  trunk.rotation.z = ((seed % 5) - 2) * 0.035;
  const branches = seed % 3 === 0 ? 1 : 2;
  for (let i = 0; i < branches; i++) {
    const a = seed * 2.39 + i * Math.PI;
    const branch = part(g, tube(0.018, 0.055, 0.34, 4), 0x9e9788,
      Math.cos(a) * 0.12, height * (0.55 + i * 0.13), Math.sin(a) * 0.12);
    branch.rotation.z = -Math.cos(a) * 0.85;
    branch.rotation.x = Math.sin(a) * 0.85;
  }
  for (let i = 0; i < 3; i++) {
    const a = seed + i * 2.1;
    const root = part(g, box(0.065, 0.065, 0.28), 0x9e9788,
      Math.sin(a) * 0.13, -0.005, Math.cos(a) * 0.13);
    root.rotation.y = a;
  }
  const moss = wetDetail(g, lump(0.12), MOSS, 0.07, 0.035, 0.04);
  moss.scale.set(1.2, 0.45, 1.0);
  sedges(g, -0.32, 0.29, seed, 0.20);
}

/** Stone foundation beneath a shallow-water tower. The deck meets its existing origin. */
export function shallowFoundationModel() {
  const g = new THREE.Group();
  part(g, box(0.90, 0.15, 0.90), 0x858a80, 0, -0.085, 0);
  part(g, box(0.94, 0.035, 0.94), 0xb1b2a0, 0, -0.0125, 0);
  return g;
}

/** Existing kinds and seed interface; optional wetland context preserves other maps. */
export function terrainModel(kind: string, seed: number, wetland = false, edge = false): THREE.Group | null {
  const g = new THREE.Group();
  if (kind === 'ground' && wetland) peatBase(g, seed, edge);
  else if (kind === 'rock' && wetland) { peatBase(g, seed, false); wetRock(g, seed); }
  else if (kind === 'shallows') shallowsBase(g, seed, edge);
  else if (kind === 'deep') {
    part(g, box(1, 0.3, 1), 0x243b4a, 0, -0.45, 0).castShadow = false;
    wetPlane(g, CHANNEL, -0.04);
  } else if (kind === 'causeway') {
    part(g, box(1, 0.3, 1), 0x827c68, 0, -0.15, 0).castShadow = false;
    for (const z of [-0.33, 0, 0.33]) {
      part(g, box(0.998, 0.026, 0.326), seed % 3 === 0 ? 0xd0c6ab : PAVING, 0, -0.013, z).castShadow = false;
    }
    if (seed % 5 === 0) wetPlane(g, MOSS, 0.001, 0.07, 0.2, -0.43, 0.16);
  } else if (kind === 'tree') {
    shallowsBase(g, seed, false);
    drownedTree(g, seed);
  } else return null;
  return g;
}

// The sluice (docs/gameplay/sluice.md). A placeholder until the full art: a gate leaf that rises as the wheel turns,
// and a capstan wheel at each end. The view moves the parts from the match state.
const GATE_WOOD = 0x5a4532, PIER = 0x8b9187, DEAD_WOOD = 0x7d776b;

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

const fireBasicMaterials = new Map<string, THREE.MeshBasicMaterial>();
function fireBasicMat(color: number, opacity = 1) {
  const key = `${color}:${opacity}`;
  let m = fireBasicMaterials.get(key);
  if (!m) {
    m = opacity < 1
      ? new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false })
      : new THREE.MeshBasicMaterial({ color });
    fireBasicMaterials.set(key, m);
  }
  return m;
}

/** Presentation-only fire telegraph and flame overlays attached to a tower in `view.ts`. */
export function towerFireOverlay() {
  const group = new THREE.Group();

  const telegraph = new THREE.Group();
  const warnRing = new THREE.Mesh(
    geo('fire-warn-ring', () => new THREE.RingGeometry(0.42, 0.54, 16)),
    fireBasicMat(0xffb703, 0.85),
  );
  warnRing.rotation.x = -Math.PI / 2;
  warnRing.position.y = 0.08;
  telegraph.add(warnRing);
  const spark = new THREE.Mesh(
    geo('fire-spark', () => new THREE.OctahedronGeometry(0.14, 0)),
    fireBasicMat(0xffc83d),
  );
  spark.position.y = 1.45;
  telegraph.add(spark);
  telegraph.visible = false;
  group.add(telegraph);

  const burning = new THREE.Group();
  const emberRing = new THREE.Mesh(
    geo('fire-ember-ring', () => new THREE.RingGeometry(0.38, 0.52, 16)),
    fireBasicMat(0xff4d1a, 0.85),
  );
  emberRing.rotation.x = -Math.PI / 2;
  emberRing.position.y = 0.08;
  burning.add(emberRing);
  const flames = new THREE.Group();
  const outer = new THREE.Mesh(cone(0.26, 0.62, 5), fireBasicMat(0xff4d1a));
  outer.position.set(0, 1.12, 0);
  const sideA = new THREE.Mesh(cone(0.18, 0.45, 5), fireBasicMat(0xff8c1a));
  sideA.position.set(0.16, 1.0, 0.08);
  const sideB = new THREE.Mesh(cone(0.16, 0.42, 5), fireBasicMat(0xffdf4d));
  sideB.position.set(-0.14, 1.05, -0.09);
  flames.add(outer, sideA, sideB);
  burning.add(flames);
  burning.visible = false;
  group.add(burning);

  return { group, telegraph, burning, flames };
}

/**
 * In-battle overhead spirit spark orb: floats gracefully ABOVE towers, castles, and terrain
 * with a bright core, player-colored energy halo, and orbiting spirit motes.
 * (The sculpted Wisp & Mire character models in `spiritModel` remain available for menus/social.)
 */
export function spiritOrbModel(spiritId: string, player: Player) {
  const color = PLAYER_COLORS[player];
  const group = new THREE.Group();

  // Bright inner star core
  const core = new THREE.Mesh(
    geo('orb-core', () => new THREE.IcosahedronGeometry(0.16, 1)),
    new THREE.MeshBasicMaterial({ color: 0xffffff }),
  );
  group.add(core);

  // Translucent player-colored glowing aura shell
  const halo = new THREE.Mesh(
    geo('orb-halo', () => new THREE.IcosahedronGeometry(0.3, 1)),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.45, depthWrite: false }),
  );
  group.add(halo);

  // Equatorial energy ring + orbiting spirit-flavored sparks
  const orbit = new THREE.Group();
  const ring = new THREE.Mesh(
    geo('orb-ring', () => new THREE.RingGeometry(0.33, 0.39, 24)),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.65, side: THREE.DoubleSide, depthWrite: false }),
  );
  ring.rotation.x = Math.PI / 2;
  orbit.add(ring);
  const moteColor = spiritId === 'mire' ? 0x8bc34a : 0x72efdd;
  const moteGeo = geo('orb-mote', () => new THREE.OctahedronGeometry(0.07, 0));
  for (let i = 0; i < 3; i++) {
    const a = (i * Math.PI * 2) / 3;
    const mote = new THREE.Mesh(moteGeo, new THREE.MeshBasicMaterial({ color: i === 0 ? color : moteColor }));
    mote.position.set(Math.cos(a) * 0.37, Math.sin(a * 2) * 0.06, Math.sin(a) * 0.37);
    orbit.add(mote);
  }
  group.add(orbit);

  // Subtle vertical light tether down toward ground level so the orb's tile position reads clearly
  const tether = new THREE.Mesh(
    geo('orb-tether', () => new THREE.CylinderGeometry(0.015, 0.04, 1.4, 6)),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.22, depthWrite: false }),
  );
  tether.position.y = -0.85;
  group.add(tether);

  return { group, core, halo, orbit };
}

/** First-person spirit blade & gauntlet viewmodel attached to the camera while embodied. */
export function fpWeaponModel(player: Player) {
  const color = PLAYER_COLORS[player];
  const group = new THREE.Group();

  // Hilt & gauntlet grip
  const grip = part(group, tube(0.025, 0.03, 0.16, 6), WOOD, 0, -0.1, 0);
  grip.castShadow = false;
  const guard = part(group, box(0.14, 0.03, 0.05), 0xffd166, 0, -0.01, 0);
  guard.castShadow = false;

  // Stylized glowing spirit blade
  const blade = part(group, box(0.045, 0.42, 0.018), STEEL, 0, 0.21, 0);
  blade.castShadow = false;
  const edge = new THREE.Mesh(
    geo('fp-blade-glow', () => new THREE.BoxGeometry(0.056, 0.36, 0.012)),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.72 }),
  );
  edge.position.set(0, 0.22, 0);
  group.add(edge);

  const tip = part(group, cone(0.032, 0.1, 4), STEEL, 0, 0.46, 0);
  tip.rotation.y = Math.PI / 4;
  tip.castShadow = false;

  return { group, edge };
}
