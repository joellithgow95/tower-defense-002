/**
 * Rules, buildings, troops, terrain, machines and game modes. Maps live in content/maps/ and are found by src/core/maps.ts.
 * This file imports no maps, so the online server (worker/) can use the modes without them.
 */
import rules from '../../content/rules.json';
import towers from '../../content/towers.json';
import troops from '../../content/troops.json';
import spirits from '../../content/spirits.json';
import terrain from '../../content/terrain.json';
import machines from '../../content/machines.json';
import type { BalanceOverrides, Config, Content, EmbodimentMechanicConfig, FireMechanicConfig, FloodingConfig, GarrisonMechanicConfig, MachineDef, MapDef, MatchPresetId, MatchSettings, Rules, SpiritDef, TerrainDef, TowerDef, TowerOverrides, TroopOverrides } from './types';

export const content: Content = { troops, towers: towers as Record<string, TowerDef>, spirits: spirits as Record<string, SpiritDef>, terrain: terrain as Record<string, TerrainDef>, machines: machines as Record<string, MachineDef> };
export const gameRules: Rules = rules;

/**
 * Ways to play. `teams[p]` is player p's team: different numbers fight, equal numbers are allies.
 * A map says which of these it supports in its "modes" list; a mode needs one castle per player.
 */
export const modes = {
  duel: { label: '1 v 1', teams: [0, 1] },
  ffa: { label: '3-way free-for-all', teams: [0, 1, 2] },
  fourWay: { label: '4-way free-for-all', teams: [0, 1, 2, 3] },
  twoVsTwo: { label: '2 v 2', teams: [0, 0, 1, 1] },
  twoVsOne: { label: '2 v 1', teams: [0, 0, 1] },
  oneVsTwo: { label: '1 v 2', teams: [0, 1, 1] },
} satisfies Record<string, { label: string; teams: number[] }>;

export type Mode = keyof typeof modes;
export const isMode = (id: unknown): id is Mode => typeof id === 'string' && Object.hasOwn(modes, id);

/** What a match is played on: a map id (its file name in content/maps/) and one of the modes it supports. */
export interface Choice { map: string; mode: Mode }
export const defaultChoice: Choice = { map: 'rocky-pass', mode: 'duel' };
/** Map ids are file names: lowercase letters, numbers and dashes. */
export const MAP_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Named starting points for balance experiments. The default uses content as written. */
export const matchPresets = {
  default: { label: 'Default', overrides: {} },
  'quick-start': { label: 'Quick start', overrides: { rules: { startingGold: 120, goldPerIncome: 4 } } },
} satisfies Record<MatchPresetId, { label: string; overrides: BalanceOverrides }>;
export const defaultMatchSettings: MatchSettings = { preset: 'default' };
/** Default opening base-placement phase: 15s scouting timer before auto-plant. */
export const DEFAULT_BASE_PLACEMENT_TIMEOUT = 900;
/** Default seasonal river-flooding cadence: warns at 40s for 4s, floods riverbanks for 12s, repeats every 50s. */
export const DEFAULT_FLOODING: FloodingConfig = {
  firstFloodTicks: 2400,
  intervalTicks: 3000,
  warnTicks: 240,
  durationTicks: 720,
  towerDamage: 4,
};
/** Default modular Garrison mechanic used when toggled ON in Custom Match rules. */
export const DEFAULT_GARRISONS: GarrisonMechanicConfig = {
  spawnOrigin: 'spawner',
  deploymentPolicy: 'manual',
  localDefenders: true,
  localCapacity: 3,
  guardRadius: 2500,
  rallyRadius: 4000,
  meleeDamage: 3,
  meleeTicks: 30,
  consumeCapacityWhileDeployed: true,
};
/** Default modular Fire & Firestorms mechanic used when toggled ON in Custom Match rules. */
export const DEFAULT_FIRE: FireMechanicConfig = {
  ignitionTick: 4800,
  ignitionIntervalTicks: 3600,
  telegraphTicks: 180,
  spreadTicks: 120,
  burnTickInterval: 60,
  burnDamage: 2,
};
/** Default modular Embodied Avatar mechanic used when toggled ON in Custom Match rules. */
export const DEFAULT_EMBODIMENT: EmbodimentMechanicConfig = {
  maxHealth: 30,
  moveSpeedPercent: 100,
  attackDamage: 4,
  attackRange: 1500,
  attackCooldownTicks: 30,
  respawnTicks: 1800,
  suspendedTargetable: false,
  powers: {
    wisp: {
      kind: 'wildfire',
      label: 'Wildfire Surge',
      radius: 2800,
      cooldownTicks: 1200,
      troopDamage: 12,
      towerDamage: 4,
      ignitesWood: true,
    },
    mire: {
      kind: 'quake',
      label: 'Mire Quake',
      radius: 3000,
      cooldownTicks: 1200,
      troopDamage: 10,
      towerDamage: 10,
      slowTicks: 300,
      slowPercent: 45,
    },
  },
};
const DEFAULT_STONE_TOWER: TowerDef = {
  label: 'Stone Tower',
  kind: 'shooter',
  cost: 40,
  range: 2500,
  fireTicks: 48,
  damage: 2,
  material: 'stone',
  health: 24,
  targetsTowers: false,
  extendsTerritory: false,
};

/** Inclusive whole-number limits for experimental overrides, also used by the lobby. */
type Bounds<T> = { [K in keyof T]-?: readonly [number, number] };
export const ruleOverrideBounds = {
  startingGold: [1, 10_000], goldPerIncome: [1, 1_000], incomeTicks: [1, 36_000],
  baseHealth: [1, 10_000], refundPercent: [1, 100], demolishTicks: [1, 36_000],
  buildRadius: [1, 50], castleNoBuildRadius: [0, 50], launchGapTicks: [1, 36_000],
} satisfies Bounds<Rules>;
export const troopOverrideBounds = {
  health: [1, 10_000], speed: [10, 10_000], damage: [1, 10_000], bounty: [1, 10_000],
} satisfies Bounds<TroopOverrides>;
export const shooterOverrideBounds = {
  cost: [1, 10_000], range: [1, 50_000], fireTicks: [1, 36_000], damage: [1, 10_000],
} satisfies Bounds<Pick<TowerOverrides, 'cost' | 'range' | 'fireTicks' | 'damage'>>;
export const spawnerOverrideBounds = {
  cost: [1, 10_000], spawnTicks: [1, 36_000], garrison: [1, 50],
} satisfies Bounds<Pick<TowerOverrides, 'cost' | 'spawnTicks' | 'garrison'>>;

/** JSON object with only its own keys; arrays and unknown fields are errors. */
export function objectAt(value: unknown, where: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    throw new Error(`${where} must be an object.`);
  }
  return value as Record<string, unknown>;
}
export function checkKeys(value: Record<string, unknown>, allowed: object, where: string) {
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(allowed, key)) throw new Error(`${where}: unknown field or id "${key}".`);
  }
}
export function numericOverrides<T extends Record<string, readonly [number, number]>>(value: unknown, bounds: T, where: string): Partial<Record<keyof T, number>> {
  const fields = objectAt(value, where);
  checkKeys(fields, bounds, where);
  const result: Partial<Record<keyof T, number>> = {};
  for (const field of Object.keys(bounds) as (keyof T & string)[]) {
    if (!Object.hasOwn(fields, field)) continue;
    const n = fields[field];
    const [min, max] = bounds[field];
    if (typeof n !== 'number' || !Number.isInteger(n) || n < min || n > max) {
      throw new Error(`${where}.${field} must be a whole number from ${min} to ${max}.`);
    }
    result[field] = n;
  }
  return result;
}

function parseBalanceOverrides(value: unknown, allowedContent: Content = content): BalanceOverrides {
  const fields = objectAt(value, 'overrides');
  checkKeys(fields, { rules: true, troops: true, towers: true }, 'overrides');
  const result: BalanceOverrides = {};
  if (Object.hasOwn(fields, 'rules')) result.rules = numericOverrides(fields.rules, ruleOverrideBounds, 'overrides.rules');
  if (Object.hasOwn(fields, 'troops')) {
    const troops = objectAt(fields.troops, 'overrides.troops');
    checkKeys(troops, allowedContent.troops, 'overrides.troops');
    result.troops = {};
    // Keep content order, independent of the order keys were entered in the settings.
    for (const id of Object.keys(allowedContent.troops)) {
      if (Object.hasOwn(troops, id)) result.troops[id] = numericOverrides(troops[id], troopOverrideBounds, `overrides.troops.${id}`);
    }
  }
  if (Object.hasOwn(fields, 'towers')) {
    const towers = objectAt(fields.towers, 'overrides.towers');
    checkKeys(towers, allowedContent.towers, 'overrides.towers');
    result.towers = {};
    for (const [id, def] of Object.entries(allowedContent.towers)) {
      if (!Object.hasOwn(towers, id)) continue;
      const where = `overrides.towers.${id}`;
      result.towers[id] = def.kind === 'shooter'
        ? numericOverrides(towers[id], shooterOverrideBounds, where)
        : numericOverrides(towers[id], spawnerOverrideBounds, where);
    }
  }
  return result;
}

/** Validate settings received as JSON and copy their keys in a predictable order. */
export function parseMatchSettings(value: unknown, allowedContent: Content = content): MatchSettings {
  const fields = objectAt(value, 'match settings');
  checkKeys(fields, { preset: true, overrides: true, freeBasePlacement: true, flooding: true, garrisons: true, embodiment: true, fire: true }, 'match settings');
  if (!Object.hasOwn(fields, 'preset') || typeof fields.preset !== 'string' || !Object.hasOwn(matchPresets, fields.preset)) {
    throw new Error(`Unknown match preset. Choose ${Object.keys(matchPresets).join(' or ')}.`);
  }
  const settings: MatchSettings = { preset: fields.preset as MatchPresetId };
  if (Object.hasOwn(fields, 'overrides')) settings.overrides = parseBalanceOverrides(fields.overrides, allowedContent);
  if (Object.hasOwn(fields, 'freeBasePlacement')) {
    if (typeof fields.freeBasePlacement !== 'boolean') throw new Error('match settings.freeBasePlacement must be true or false.');
    if (fields.freeBasePlacement) settings.freeBasePlacement = true;
  }
  if (Object.hasOwn(fields, 'flooding')) {
    if (typeof fields.flooding !== 'boolean') throw new Error('match settings.flooding must be true or false.');
    if (fields.flooding) settings.flooding = true;
  }
  for (const flag of ['garrisons', 'embodiment', 'fire'] as const) {
    if (Object.hasOwn(fields, flag)) {
      if (typeof fields[flag] !== 'boolean') throw new Error(`match settings.${flag} must be true or false.`);
      settings[flag] = fields[flag];
    }
  }
  return settings;
}

/**
 * Apply modular feature flags (`garrisons`, `embodiment`, `fire`) onto a resolved Config.
 * When a flag is omitted (`undefined`), the scenario's own mechanics remain untouched.
 */
export function applyMatchFeatureFlags(config: Config, settings: MatchSettings) {
  const ensureTowerHealth = () => {
    const defaults: Record<string, number> = { archer: 12, barracks: 18, knight_hall: 24 };
    for (const [id, def] of Object.entries(config.content.towers)) {
      if (def.health === undefined) def.health = defaults[id] ?? 16;
    }
  };

  if (settings.garrisons === true) {
    if (!config.garrisons) {
      config.garrisons = structuredClone(DEFAULT_GARRISONS);
      ensureTowerHealth();
      if (config.content.towers.barracks?.kind === 'spawner') config.content.towers.barracks.garrison = Math.min(config.content.towers.barracks.garrison, 3);
      if (config.content.towers.knight_hall?.kind === 'spawner') config.content.towers.knight_hall.garrison = Math.min(config.content.towers.knight_hall.garrison, 2);
    }
  } else if (settings.garrisons === false) {
    delete config.garrisons;
  }

  if (settings.fire === true) {
    if (!config.fire) config.fire = structuredClone(DEFAULT_FIRE);
    ensureTowerHealth();
    for (const id of ['archer', 'barracks', 'knight_hall']) {
      const def = config.content.towers[id];
      if (def && !def.material) def.material = 'wood';
    }
    const hasStoneTower = Object.values(config.content.towers).some((t) => t.kind === 'shooter' && t.material === 'stone');
    if (!hasStoneTower) {
      config.content.towers.stone_tower = structuredClone(DEFAULT_STONE_TOWER);
      for (const sp of Object.values(config.content.spirits)) {
        if (!sp.kit.includes('stone_tower')) {
          const insertAt = sp.kit.includes('archer') ? sp.kit.indexOf('archer') + 1 : 0;
          sp.kit.splice(insertAt, 0, 'stone_tower');
        }
      }
    }
  } else if (settings.fire === false) {
    delete config.fire;
  }

  if (settings.embodiment === true) {
    if (!config.embodiment) {
      config.embodiment = structuredClone(DEFAULT_EMBODIMENT);
    }
  } else if (settings.embodiment === false) {
    delete config.embodiment;
  }

  // Keep Avatar Ignite & power wood-ignition synced cleanly with whether Fire is active.
  if (config.embodiment) {
    if (config.fire && !config.embodiment.ability) {
      config.embodiment.ability = 'ignite';
      config.embodiment.abilityCooldownTicks = 420;
      config.embodiment.abilityRange = 1500;
    } else if (!config.fire) {
      if (config.embodiment.ability === 'ignite') {
        delete config.embodiment.ability;
        delete config.embodiment.abilityCooldownTicks;
        delete config.embodiment.abilityRange;
      }
      if (config.embodiment.powers) {
        for (const power of Object.values(config.embodiment.powers)) {
          if (power.ignitesWood) delete power.ignitesWood;
        }
      }
    }
  }
}

function applyOverrides(config: Config, overrides: BalanceOverrides) {
  Object.assign(config.rules, overrides.rules);
  for (const [id, fields] of Object.entries(overrides.troops ?? {})) {
    if (Object.hasOwn(config.content.troops, id)) Object.assign(config.content.troops[id], fields);
  }
  for (const [id, fields] of Object.entries(overrides.towers ?? {})) {
    if (Object.hasOwn(config.content.towers, id)) Object.assign(config.content.towers[id], fields);
  }
}

/** Resolve a fresh Config from base rules and content, applying a preset and then individual overrides. */
export function buildMatchConfig(
  map: MapDef,
  mode: Mode,
  baseRules: Rules,
  baseContent: Content,
  settings: MatchSettings = defaultMatchSettings,
  applyFeatures = true,
): Config {
  const selected = parseMatchSettings(settings, baseContent);
  const config: Config = structuredClone({ map, rules: baseRules, content: baseContent, teams: modes[mode].teams });
  applyOverrides(config, parseBalanceOverrides(matchPresets[selected.preset].overrides, config.content));
  if (selected.overrides) applyOverrides(config, selected.overrides);
  if (selected.freeBasePlacement) {
    config.basePlacement = {
      timeoutTicks: DEFAULT_BASE_PLACEMENT_TIMEOUT,
      minEnemyDistance: Math.max(4, config.rules.castleNoBuildRadius + 1),
    };
  }
  if (selected.flooding) {
    config.flooding = { ...DEFAULT_FLOODING };
  }
  if (applyFeatures) applyMatchFeatureFlags(config, selected);
  return config;
}

/** Resolve a fresh Config: content defaults, then a preset, then individual overrides. */
export function matchConfig(map: MapDef, mode: Mode, settings: MatchSettings = defaultMatchSettings): Config {
  return buildMatchConfig(map, mode, gameRules, content, settings);
}
