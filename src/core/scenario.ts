/**
 * Pure scenario pack manifest contract, validation and deterministic resolution.
 *
 * This module has zero `import.meta.glob` or Vite-only APIs, so both the browser and the online server (worker/)
 * can safely import its types, regexes and validation helpers. Vite file discovery lives in `src/core/scenarios.ts`.
 */
import {
  MAP_ID,
  type Mode,
  applyMatchFeatureFlags,
  buildMatchConfig,
  checkKeys,
  content as sharedContentDefaults,
  gameRules as sharedRulesDefaults,
  isMode,
  matchPresets,
  modes,
  numericOverrides,
  objectAt,
  parseMatchSettings,
  ruleOverrideBounds,
  shooterOverrideBounds,
  spawnerOverrideBounds,
  troopOverrideBounds,
} from './config';
import { castleCells } from './sim';
import type {
  BalanceOverrides,
  BuildingMaterial,
  Config,
  Content,
  EmbodimentMechanicConfig,
  FireMechanicConfig,
  GarrisonMechanicConfig,
  MachineDef,
  MapDef,
  MatchPresetId,
  MatchSettings,
  Objective,
  Rules,
  ScenarioMechanics,
  ScenarioRef,
  ScenarioThemeOverrides,
  SpiritDef,
  SpiritPowerDef,
  TargetingStrategy,
  TerrainDef,
  TowerDef,
  TroopDef,
} from './types';
import { problems } from './validate';

export type { ScenarioMechanics, ScenarioRef, ScenarioThemeOverrides };

export const SCENARIO_VERSION = 1 as const;
/** Scenario pack ids match folder names in content/scenarios/: lowercase letters, numbers and dashes. */
export const SCENARIO_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
/** Shared and scenario-defined content ids: lowercase letters, numbers, underscores and dashes. */
export const CONTENT_ID = /^[a-z0-9]+([_-][a-z0-9]+)*$/;
/** Artwork model names in src/game/models.ts: lowercase letters, numbers and dashes. */
export const MODEL_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const defaultScenarioId = 'default' as const;

const MAX_ID_LENGTH = 40;
const asciiCompare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const spiritBounds = {
  walkSpeed: [10, 10_000],
  reach: [1, 50_000],
  troopSpeedPercent: [50, 200],
  troopHealthPercent: [50, 200],
} as const;
const terrainSpeedBounds = [25, 200] as const;
const machineBounds = {
  crankTicks: [1, 36_000],
  slipTicks: [1, 36_000],
  settleTicks: [1, 36_000],
} as const;
const towerHealthBounds = [1, 10_000] as const;
export const fireMechanicBounds = {
  ignitionTick: [1, 36_000],
  ignitionIntervalTicks: [1, 36_000],
  telegraphTicks: [1, 36_000],
  spreadTicks: [1, 36_000],
  burnTickInterval: [1, 36_000],
  burnDamage: [1, 10_000],
} as const;
export const garrisonMechanicBounds = {
  localCapacity: [1, 20],
  guardRadius: [500, 10_000],
  rallyRadius: [500, 20_000],
  meleeDamage: [1, 1_000],
  meleeTicks: [1, 600],
} as const;
export const embodimentMechanicBounds = {
  maxHealth: [1, 10_000],
  moveSpeedPercent: [25, 200],
  attackDamage: [1, 1_000],
  attackRange: [500, 10_000],
  attackCooldownTicks: [1, 600],
  respawnTicks: [60, 36_000],
  abilityCooldownTicks: [1, 36_000],
  abilityRange: [500, 10_000],
} as const;
export const spiritPowerBounds = {
  radius: [500, 10_000],
  cooldownTicks: [60, 36_000],
  troopDamage: [0, 1_000],
  towerDamage: [0, 1_000],
  slowTicks: [1, 3_600],
  slowPercent: [25, 99],
} as const;

function parseSpiritPower(value: unknown, where: string): SpiritPowerDef {
  const fields = objectAt(value, where);
  checkKeys(fields, {
    kind: true,
    label: true,
    radius: true,
    cooldownTicks: true,
    troopDamage: true,
    towerDamage: true,
    slowTicks: true,
    slowPercent: true,
    ignitesWood: true,
  }, where);
  if (fields.kind !== 'wildfire' && fields.kind !== 'quake') {
    throw new Error(`${where}.kind must be "wildfire" or "quake".`);
  }
  if (typeof fields.label !== 'string' || !fields.label.trim()) {
    throw new Error(`${where}.label must be a non-empty string.`);
  }
  const out: SpiritPowerDef = {
    kind: fields.kind,
    label: fields.label.trim(),
    radius: requireInt(fields.radius, spiritPowerBounds.radius, `${where}.radius`),
    cooldownTicks: requireInt(fields.cooldownTicks, spiritPowerBounds.cooldownTicks, `${where}.cooldownTicks`),
    troopDamage: requireInt(fields.troopDamage, spiritPowerBounds.troopDamage, `${where}.troopDamage`),
    towerDamage: requireInt(fields.towerDamage, spiritPowerBounds.towerDamage, `${where}.towerDamage`),
  };
  if (Object.hasOwn(fields, 'slowTicks') || Object.hasOwn(fields, 'slowPercent')) {
    out.slowTicks = requireInt(fields.slowTicks, spiritPowerBounds.slowTicks, `${where}.slowTicks`);
    out.slowPercent = requireInt(fields.slowPercent, spiritPowerBounds.slowPercent, `${where}.slowPercent`);
  }
  if (Object.hasOwn(fields, 'ignitesWood')) {
    if (typeof fields.ignitesWood !== 'boolean') throw new Error(`${where}.ignitesWood must be true or false.`);
    out.ignitesWood = fields.ignitesWood;
  }
  return out;
}

/**
 * Typed registry of deterministic gameplay mechanics a scenario pack may opt into.
 * Unknown mechanic IDs are rejected; scenario packs may never supply arbitrary executable scripts.
 */
export const mechanicRegistry = {
  objective: {
    description: 'Match-ending victory condition.',
    parse(value: unknown, where: string): Objective {
      const fields = objectAt(value, where);
      checkKeys(fields, { kind: true }, where);
      if (fields.kind !== 'elimination') {
        throw new Error(`${where}.kind must be "elimination".`);
      }
      return { kind: 'elimination' };
    },
  },
  fire: {
    description: 'Telegraphed ignitions, orthogonal fire spread across wood buildings, and burn damage.',
    parse(value: unknown, where: string): FireMechanicConfig {
      const fields = objectAt(value, where);
      checkKeys(fields, fireMechanicBounds, where);
      return {
        ignitionTick: requireInt(fields.ignitionTick, fireMechanicBounds.ignitionTick, `${where}.ignitionTick`),
        ignitionIntervalTicks: requireInt(fields.ignitionIntervalTicks, fireMechanicBounds.ignitionIntervalTicks, `${where}.ignitionIntervalTicks`),
        telegraphTicks: requireInt(fields.telegraphTicks, fireMechanicBounds.telegraphTicks, `${where}.telegraphTicks`),
        spreadTicks: requireInt(fields.spreadTicks, fireMechanicBounds.spreadTicks, `${where}.spreadTicks`),
        burnTickInterval: requireInt(fields.burnTickInterval, fireMechanicBounds.burnTickInterval, `${where}.burnTickInterval`),
        burnDamage: requireInt(fields.burnDamage, fireMechanicBounds.burnDamage, `${where}.burnDamage`),
      };
    },
  },
  garrisons: {
    description: 'Configurable troop spawn origin, deployment policy, and persistent on-map defensive garrisons.',
    parse(value: unknown, where: string): GarrisonMechanicConfig {
      const fields = objectAt(value, where);
      checkKeys(fields, {
        spawnOrigin: true,
        deploymentPolicy: true,
        localDefenders: true,
        localCapacity: true,
        guardRadius: true,
        rallyRadius: true,
        meleeDamage: true,
        meleeTicks: true,
        consumeCapacityWhileDeployed: true,
      }, where);
      if (fields.spawnOrigin !== 'castle' && fields.spawnOrigin !== 'spawner') {
        throw new Error(`${where}.spawnOrigin must be "castle" or "spawner".`);
      }
      if (fields.deploymentPolicy !== 'manual' && fields.deploymentPolicy !== 'auto') {
        throw new Error(`${where}.deploymentPolicy must be "manual" or "auto".`);
      }
      if (typeof fields.localDefenders !== 'boolean') {
        throw new Error(`${where}.localDefenders must be true or false.`);
      }
      if (typeof fields.consumeCapacityWhileDeployed !== 'boolean') {
        throw new Error(`${where}.consumeCapacityWhileDeployed must be true or false.`);
      }
      const out: GarrisonMechanicConfig = {
        spawnOrigin: fields.spawnOrigin,
        deploymentPolicy: fields.deploymentPolicy,
        localDefenders: fields.localDefenders,
        localCapacity: requireInt(fields.localCapacity, garrisonMechanicBounds.localCapacity, `${where}.localCapacity`),
        guardRadius: requireInt(fields.guardRadius, garrisonMechanicBounds.guardRadius, `${where}.guardRadius`),
        meleeDamage: requireInt(fields.meleeDamage, garrisonMechanicBounds.meleeDamage, `${where}.meleeDamage`),
        meleeTicks: requireInt(fields.meleeTicks, garrisonMechanicBounds.meleeTicks, `${where}.meleeTicks`),
        consumeCapacityWhileDeployed: fields.consumeCapacityWhileDeployed,
      };
      if (Object.hasOwn(fields, 'rallyRadius')) {
        out.rallyRadius = requireInt(fields.rallyRadius, garrisonMechanicBounds.rallyRadius, `${where}.rallyRadius`);
      }
      return out;
    },
  },
  embodiment: {
    description: 'Embodied physical avatar combat, spirit-view switching, death and respawn.',
    parse(value: unknown, where: string): EmbodimentMechanicConfig {
      const fields = objectAt(value, where);
      checkKeys(fields, {
        maxHealth: true,
        moveSpeedPercent: true,
        attackDamage: true,
        attackRange: true,
        attackCooldownTicks: true,
        respawnTicks: true,
        suspendedTargetable: true,
        ability: true,
        abilityCooldownTicks: true,
        abilityRange: true,
        powers: true,
      }, where);
      if (typeof fields.suspendedTargetable !== 'boolean') {
        throw new Error(`${where}.suspendedTargetable must be true or false.`);
      }
      const out: EmbodimentMechanicConfig = {
        maxHealth: requireInt(fields.maxHealth, embodimentMechanicBounds.maxHealth, `${where}.maxHealth`),
        moveSpeedPercent: requireInt(fields.moveSpeedPercent, embodimentMechanicBounds.moveSpeedPercent, `${where}.moveSpeedPercent`),
        attackDamage: requireInt(fields.attackDamage, embodimentMechanicBounds.attackDamage, `${where}.attackDamage`),
        attackRange: requireInt(fields.attackRange, embodimentMechanicBounds.attackRange, `${where}.attackRange`),
        attackCooldownTicks: requireInt(fields.attackCooldownTicks, embodimentMechanicBounds.attackCooldownTicks, `${where}.attackCooldownTicks`),
        respawnTicks: requireInt(fields.respawnTicks, embodimentMechanicBounds.respawnTicks, `${where}.respawnTicks`),
        suspendedTargetable: fields.suspendedTargetable,
      };
      if (Object.hasOwn(fields, 'ability')) {
        if (fields.ability !== 'ignite') {
          throw new Error(`${where}.ability must be "ignite".`);
        }
        out.ability = 'ignite';
        out.abilityCooldownTicks = requireInt(fields.abilityCooldownTicks, embodimentMechanicBounds.abilityCooldownTicks, `${where}.abilityCooldownTicks`);
        out.abilityRange = requireInt(fields.abilityRange, embodimentMechanicBounds.abilityRange, `${where}.abilityRange`);
      } else {
        if (Object.hasOwn(fields, 'abilityCooldownTicks')) {
          throw new Error(`${where}.abilityCooldownTicks is only allowed when ability is set.`);
        }
        if (Object.hasOwn(fields, 'abilityRange')) {
          throw new Error(`${where}.abilityRange is only allowed when ability is set.`);
        }
      }
      if (Object.hasOwn(fields, 'powers')) {
        const rawPowers = objectAt(fields.powers, `${where}.powers`);
        const powers: Record<string, SpiritPowerDef> = {};
        for (const spiritId of Object.keys(rawPowers).sort()) {
          if (!CONTENT_ID.test(spiritId) || spiritId.length > 40) {
            throw new Error(`${where}.powers: invalid spirit id "${spiritId}".`);
          }
          powers[spiritId] = parseSpiritPower(rawPowers[spiritId], `${where}.powers.${spiritId}`);
        }
        out.powers = powers;
      }
      return out;
    },
  },
} as const;

export type MechanicId = keyof typeof mechanicRegistry;

export interface ScenarioMapRef {
  id: string;
  /** Optional subset of the map's supported modes; omit to allow every mode the map supports. */
  modes?: Mode[];
}

export type ScenarioTroopOverrides = Partial<TroopDef>;
export type ScenarioTowerOverrides = Partial<{
  label: string;
  cost: number;
  range: number;
  fireTicks: number;
  damage: number;
  targeting: TargetingStrategy;
  troop: string;
  spawnTicks: number;
  garrison: number;
  material: BuildingMaterial;
  health: number;
  targetsTowers: boolean;
  extendsTerritory: boolean;
}>;
export type ScenarioSpiritOverrides = Partial<SpiritDef>;
export type ScenarioTerrainOverrides = Partial<Pick<TerrainDef, 'label' | 'troops' | 'speedPercent' | 'build'>>;
export type ScenarioMachineOverrides = Partial<MachineDef>;

export interface ScenarioContentCategory<TDef, TOverride> {
  /** Shared library IDs explicitly included in this scenario. */
  use: string[];
  /** Scoped overrides applied only to IDs listed in `use`. */
  overrides?: Record<string, TOverride>;
  /** New scenario-scoped content definitions; IDs must not collide with `use` or the shared library. */
  define?: Record<string, TDef>;
}

export interface ScenarioContentSpec {
  troops: ScenarioContentCategory<TroopDef, ScenarioTroopOverrides>;
  towers: ScenarioContentCategory<TowerDef, ScenarioTowerOverrides>;
  spirits: ScenarioContentCategory<SpiritDef, ScenarioSpiritOverrides>;
  terrain: ScenarioContentCategory<TerrainDef, ScenarioTerrainOverrides>;
  machines: ScenarioContentCategory<MachineDef, ScenarioMachineOverrides>;
}

/** Validated, normalized scenario manifest parsed from content/scenarios/<id>/scenario.json. */
export interface ScenarioManifest {
  version: typeof SCENARIO_VERSION;
  id: string;
  name: string;
  description: string;
  maps: ScenarioMapRef[];
  content: ScenarioContentSpec;
  rules?: Partial<Rules>;
  mechanics?: ScenarioMechanics;
  theme?: ScenarioThemeOverrides;
}

/** Lightweight player-facing summary of a scenario pack for menus and lobbies. */
export interface ScenarioMeta {
  id: string;
  version: number;
  name: string;
  description: string;
  maps: ScenarioMapRef[];
  mechanics?: ScenarioMechanics;
}

/** Fully resolved scenario components; `theme` stays outside simulation `Config`. */
export interface ResolvedScenario {
  manifest: ScenarioManifest;
  content: Content;
  rules: Rules;
  theme: ScenarioThemeOverrides;
}

function requireText(value: unknown, where: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${where} must be a non-empty string.`);
  return value;
}

function requireId(value: unknown, pattern: RegExp, description: string, where: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_ID_LENGTH || !pattern.test(value)) {
    throw new Error(`${where} must be ${description} (1 to ${MAX_ID_LENGTH} characters).`);
  }
  return value;
}

function requireInt(value: unknown, [min, max]: readonly [number, number], where: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${where} must be a whole number from ${min} to ${max}.`);
  }
  return value;
}

function parseTargeting(value: unknown, where: string): TargetingStrategy {
  if (value !== 'nearest' && value !== 'strongest') {
    throw new Error(`${where} must be "nearest" or "strongest".`);
  }
  return value;
}

function parseMaterial(value: unknown, where: string): BuildingMaterial {
  if (value !== 'wood' && value !== 'stone') {
    throw new Error(`${where} must be "wood" or "stone".`);
  }
  return value;
}

function parseTerrainLetter(value: unknown, where: string): string {
  if (typeof value !== 'string' || [...value].length !== 1 || /[0-9]/.test(value) || value === '-') {
    throw new Error(`${where} must be a single non-digit character other than "-".`);
  }
  return value;
}

function parseIdList(value: unknown, pattern: RegExp, description: string, where: string, allowEmpty: boolean): string[] {
  if (!Array.isArray(value)) throw new Error(`${where} must be a list.`);
  if (!allowEmpty && value.length === 0) throw new Error(`${where} must list at least one entry.`);
  const out: string[] = [];
  const seen = new Set<string>();
  value.forEach((entry, i) => {
    const id = requireId(entry, pattern, description, `${where}[${i}]`);
    if (seen.has(id)) throw new Error(`${where}: duplicate id "${id}".`);
    seen.add(id);
    out.push(id);
  });
  return out;
}

function canonicalTroop(def: TroopDef): TroopDef {
  return { label: def.label, health: def.health, speed: def.speed, damage: def.damage, bounty: def.bounty };
}

function canonicalTower(def: TowerDef): TowerDef {
  if (def.kind === 'shooter') {
    const out: TowerDef = { label: def.label, kind: 'shooter', cost: def.cost, range: def.range, fireTicks: def.fireTicks, damage: def.damage };
    if (def.targeting !== undefined) out.targeting = def.targeting;
    if (def.material !== undefined) out.material = def.material;
    if (def.health !== undefined) out.health = def.health;
    if (def.targetsTowers !== undefined) out.targetsTowers = def.targetsTowers;
    if (def.extendsTerritory !== undefined) out.extendsTerritory = def.extendsTerritory;
    return out;
  }
  const out: TowerDef = { label: def.label, kind: 'spawner', cost: def.cost, troop: def.troop, spawnTicks: def.spawnTicks, garrison: def.garrison };
  if (def.material !== undefined) out.material = def.material;
  if (def.health !== undefined) out.health = def.health;
  if (def.extendsTerritory !== undefined) out.extendsTerritory = def.extendsTerritory;
  return out;
}

function canonicalSpirit(def: SpiritDef): SpiritDef {
  const out: SpiritDef = {
    label: def.label,
    about: def.about,
    walkSpeed: def.walkSpeed,
    reach: def.reach,
    kit: [...def.kit],
    passive: def.passive,
  };
  if (def.troopSpeedPercent !== undefined) out.troopSpeedPercent = def.troopSpeedPercent;
  if (def.troopHealthPercent !== undefined) out.troopHealthPercent = def.troopHealthPercent;
  return out;
}

function canonicalTerrain(def: TerrainDef): TerrainDef {
  const out: TerrainDef = { label: def.label, letter: def.letter, troops: def.troops, build: def.build };
  if (def.speedPercent !== undefined) {
    return { label: def.label, letter: def.letter, troops: def.troops, speedPercent: def.speedPercent, build: def.build };
  }
  return out;
}

function canonicalMachine(def: MachineDef): MachineDef {
  return { label: def.label, crankTicks: def.crankTicks, slipTicks: def.slipTicks, settleTicks: def.settleTicks };
}

function parseTroopDef(value: unknown, where: string): TroopDef {
  const fields = objectAt(value, where);
  checkKeys(fields, { label: true, health: true, speed: true, damage: true, bounty: true }, where);
  return {
    label: requireText(fields.label, `${where}.label`),
    health: requireInt(fields.health, troopOverrideBounds.health, `${where}.health`),
    speed: requireInt(fields.speed, troopOverrideBounds.speed, `${where}.speed`),
    damage: requireInt(fields.damage, troopOverrideBounds.damage, `${where}.damage`),
    bounty: requireInt(fields.bounty, troopOverrideBounds.bounty, `${where}.bounty`),
  };
}

function parseTroopOverride(value: unknown, where: string): ScenarioTroopOverrides {
  const fields = objectAt(value, where);
  checkKeys(fields, { label: true, health: true, speed: true, damage: true, bounty: true }, where);
  const out: ScenarioTroopOverrides = {};
  if (Object.hasOwn(fields, 'label')) out.label = requireText(fields.label, `${where}.label`);
  for (const key of Object.keys(troopOverrideBounds) as (keyof typeof troopOverrideBounds)[]) {
    if (Object.hasOwn(fields, key)) out[key] = requireInt(fields[key], troopOverrideBounds[key], `${where}.${key}`);
  }
  return out;
}

function parseTowerDef(value: unknown, where: string): TowerDef {
  const fields = objectAt(value, where);
  if (fields.kind === 'shooter') {
    checkKeys(fields, { label: true, kind: true, cost: true, range: true, fireTicks: true, damage: true, targeting: true, material: true, health: true, targetsTowers: true, extendsTerritory: true }, where);
    const out: TowerDef = {
      label: requireText(fields.label, `${where}.label`),
      kind: 'shooter',
      cost: requireInt(fields.cost, shooterOverrideBounds.cost, `${where}.cost`),
      range: requireInt(fields.range, shooterOverrideBounds.range, `${where}.range`),
      fireTicks: requireInt(fields.fireTicks, shooterOverrideBounds.fireTicks, `${where}.fireTicks`),
      damage: requireInt(fields.damage, shooterOverrideBounds.damage, `${where}.damage`),
    };
    if (Object.hasOwn(fields, 'targeting')) out.targeting = parseTargeting(fields.targeting, `${where}.targeting`);
    if (Object.hasOwn(fields, 'material')) out.material = parseMaterial(fields.material, `${where}.material`);
    if (Object.hasOwn(fields, 'health')) out.health = requireInt(fields.health, towerHealthBounds, `${where}.health`);
    if (Object.hasOwn(fields, 'targetsTowers')) {
      if (typeof fields.targetsTowers !== 'boolean') throw new Error(`${where}.targetsTowers must be true or false.`);
      out.targetsTowers = fields.targetsTowers;
    }
    if (Object.hasOwn(fields, 'extendsTerritory')) {
      if (typeof fields.extendsTerritory !== 'boolean') throw new Error(`${where}.extendsTerritory must be true or false.`);
      out.extendsTerritory = fields.extendsTerritory;
    }
    return out;
  }
  if (fields.kind === 'spawner') {
    checkKeys(fields, { label: true, kind: true, cost: true, troop: true, spawnTicks: true, garrison: true, material: true, health: true, extendsTerritory: true }, where);
    const out: TowerDef = {
      label: requireText(fields.label, `${where}.label`),
      kind: 'spawner',
      cost: requireInt(fields.cost, spawnerOverrideBounds.cost, `${where}.cost`),
      troop: requireId(fields.troop, CONTENT_ID, 'a valid troop id', `${where}.troop`),
      spawnTicks: requireInt(fields.spawnTicks, spawnerOverrideBounds.spawnTicks, `${where}.spawnTicks`),
      garrison: requireInt(fields.garrison, spawnerOverrideBounds.garrison, `${where}.garrison`),
    };
    if (Object.hasOwn(fields, 'material')) out.material = parseMaterial(fields.material, `${where}.material`);
    if (Object.hasOwn(fields, 'health')) out.health = requireInt(fields.health, towerHealthBounds, `${where}.health`);
    if (Object.hasOwn(fields, 'extendsTerritory')) {
      if (typeof fields.extendsTerritory !== 'boolean') throw new Error(`${where}.extendsTerritory must be true or false.`);
      out.extendsTerritory = fields.extendsTerritory;
    }
    return out;
  }
  throw new Error(`${where}.kind must be "shooter" or "spawner".`);
}

function parseTowerOverride(value: unknown, where: string): ScenarioTowerOverrides {
  const fields = objectAt(value, where);
  checkKeys(fields, { label: true, cost: true, range: true, fireTicks: true, damage: true, targeting: true, troop: true, spawnTicks: true, garrison: true, material: true, health: true, targetsTowers: true, extendsTerritory: true }, where);
  const out: ScenarioTowerOverrides = {};
  if (Object.hasOwn(fields, 'label')) out.label = requireText(fields.label, `${where}.label`);
  if (Object.hasOwn(fields, 'cost')) out.cost = requireInt(fields.cost, shooterOverrideBounds.cost, `${where}.cost`);
  if (Object.hasOwn(fields, 'range')) out.range = requireInt(fields.range, shooterOverrideBounds.range, `${where}.range`);
  if (Object.hasOwn(fields, 'fireTicks')) out.fireTicks = requireInt(fields.fireTicks, shooterOverrideBounds.fireTicks, `${where}.fireTicks`);
  if (Object.hasOwn(fields, 'damage')) out.damage = requireInt(fields.damage, shooterOverrideBounds.damage, `${where}.damage`);
  if (Object.hasOwn(fields, 'targeting')) out.targeting = parseTargeting(fields.targeting, `${where}.targeting`);
  if (Object.hasOwn(fields, 'troop')) out.troop = requireId(fields.troop, CONTENT_ID, 'a valid troop id', `${where}.troop`);
  if (Object.hasOwn(fields, 'spawnTicks')) out.spawnTicks = requireInt(fields.spawnTicks, spawnerOverrideBounds.spawnTicks, `${where}.spawnTicks`);
  if (Object.hasOwn(fields, 'garrison')) out.garrison = requireInt(fields.garrison, spawnerOverrideBounds.garrison, `${where}.garrison`);
  if (Object.hasOwn(fields, 'material')) out.material = parseMaterial(fields.material, `${where}.material`);
  if (Object.hasOwn(fields, 'health')) out.health = requireInt(fields.health, towerHealthBounds, `${where}.health`);
  if (Object.hasOwn(fields, 'targetsTowers')) {
    if (typeof fields.targetsTowers !== 'boolean') throw new Error(`${where}.targetsTowers must be true or false.`);
    out.targetsTowers = fields.targetsTowers;
  }
  if (Object.hasOwn(fields, 'extendsTerritory')) {
    if (typeof fields.extendsTerritory !== 'boolean') throw new Error(`${where}.extendsTerritory must be true or false.`);
    out.extendsTerritory = fields.extendsTerritory;
  }
  return out;
}

function parseSpiritDef(value: unknown, where: string): SpiritDef {
  const fields = objectAt(value, where);
  checkKeys(fields, { label: true, about: true, walkSpeed: true, reach: true, kit: true, passive: true, troopSpeedPercent: true, troopHealthPercent: true }, where);
  const out: SpiritDef = {
    label: requireText(fields.label, `${where}.label`),
    about: requireText(fields.about, `${where}.about`),
    walkSpeed: requireInt(fields.walkSpeed, spiritBounds.walkSpeed, `${where}.walkSpeed`),
    reach: requireInt(fields.reach, spiritBounds.reach, `${where}.reach`),
    kit: parseIdList(fields.kit, CONTENT_ID, 'a valid tower id', `${where}.kit`, false),
    passive: requireText(fields.passive, `${where}.passive`),
  };
  if (Object.hasOwn(fields, 'troopSpeedPercent')) {
    out.troopSpeedPercent = requireInt(fields.troopSpeedPercent, spiritBounds.troopSpeedPercent, `${where}.troopSpeedPercent`);
  }
  if (Object.hasOwn(fields, 'troopHealthPercent')) {
    out.troopHealthPercent = requireInt(fields.troopHealthPercent, spiritBounds.troopHealthPercent, `${where}.troopHealthPercent`);
  }
  return out;
}

function parseSpiritOverride(value: unknown, where: string): ScenarioSpiritOverrides {
  const fields = objectAt(value, where);
  checkKeys(fields, { label: true, about: true, walkSpeed: true, reach: true, kit: true, passive: true, troopSpeedPercent: true, troopHealthPercent: true }, where);
  const out: ScenarioSpiritOverrides = {};
  if (Object.hasOwn(fields, 'label')) out.label = requireText(fields.label, `${where}.label`);
  if (Object.hasOwn(fields, 'about')) out.about = requireText(fields.about, `${where}.about`);
  if (Object.hasOwn(fields, 'walkSpeed')) out.walkSpeed = requireInt(fields.walkSpeed, spiritBounds.walkSpeed, `${where}.walkSpeed`);
  if (Object.hasOwn(fields, 'reach')) out.reach = requireInt(fields.reach, spiritBounds.reach, `${where}.reach`);
  if (Object.hasOwn(fields, 'kit')) out.kit = parseIdList(fields.kit, CONTENT_ID, 'a valid tower id', `${where}.kit`, false);
  if (Object.hasOwn(fields, 'passive')) out.passive = requireText(fields.passive, `${where}.passive`);
  if (Object.hasOwn(fields, 'troopSpeedPercent')) {
    out.troopSpeedPercent = requireInt(fields.troopSpeedPercent, spiritBounds.troopSpeedPercent, `${where}.troopSpeedPercent`);
  }
  if (Object.hasOwn(fields, 'troopHealthPercent')) {
    out.troopHealthPercent = requireInt(fields.troopHealthPercent, spiritBounds.troopHealthPercent, `${where}.troopHealthPercent`);
  }
  return out;
}

function parseTerrainDef(value: unknown, where: string): TerrainDef {
  const fields = objectAt(value, where);
  checkKeys(fields, { label: true, letter: true, troops: true, speedPercent: true, build: true }, where);
  if (typeof fields.troops !== 'boolean') throw new Error(`${where}.troops must be true or false.`);
  if (typeof fields.build !== 'boolean') throw new Error(`${where}.build must be true or false.`);
  if (fields.troops) {
    return {
      label: requireText(fields.label, `${where}.label`),
      letter: parseTerrainLetter(fields.letter, `${where}.letter`),
      troops: true,
      speedPercent: requireInt(fields.speedPercent, terrainSpeedBounds, `${where}.speedPercent`),
      build: fields.build,
    };
  }
  if (Object.hasOwn(fields, 'speedPercent')) {
    throw new Error(`${where}.speedPercent is not allowed when troops is false.`);
  }
  return {
    label: requireText(fields.label, `${where}.label`),
    letter: parseTerrainLetter(fields.letter, `${where}.letter`),
    troops: false,
    build: fields.build,
  };
}

function parseTerrainOverride(value: unknown, where: string): ScenarioTerrainOverrides {
  const fields = objectAt(value, where);
  checkKeys(fields, { label: true, troops: true, speedPercent: true, build: true }, where);
  const out: ScenarioTerrainOverrides = {};
  if (Object.hasOwn(fields, 'label')) out.label = requireText(fields.label, `${where}.label`);
  if (Object.hasOwn(fields, 'troops')) {
    if (typeof fields.troops !== 'boolean') throw new Error(`${where}.troops must be true or false.`);
    out.troops = fields.troops;
  }
  if (Object.hasOwn(fields, 'speedPercent')) {
    out.speedPercent = requireInt(fields.speedPercent, terrainSpeedBounds, `${where}.speedPercent`);
  }
  if (Object.hasOwn(fields, 'build')) {
    if (typeof fields.build !== 'boolean') throw new Error(`${where}.build must be true or false.`);
    out.build = fields.build;
  }
  if (out.troops === false && out.speedPercent !== undefined) {
    throw new Error(`${where}.speedPercent is not allowed when troops is false.`);
  }
  return out;
}

function parseMachineDef(value: unknown, where: string): MachineDef {
  const fields = objectAt(value, where);
  checkKeys(fields, { label: true, crankTicks: true, slipTicks: true, settleTicks: true }, where);
  return {
    label: requireText(fields.label, `${where}.label`),
    crankTicks: requireInt(fields.crankTicks, machineBounds.crankTicks, `${where}.crankTicks`),
    slipTicks: requireInt(fields.slipTicks, machineBounds.slipTicks, `${where}.slipTicks`),
    settleTicks: requireInt(fields.settleTicks, machineBounds.settleTicks, `${where}.settleTicks`),
  };
}

function parseMachineOverride(value: unknown, where: string): ScenarioMachineOverrides {
  const fields = objectAt(value, where);
  checkKeys(fields, { label: true, crankTicks: true, slipTicks: true, settleTicks: true }, where);
  const out: ScenarioMachineOverrides = {};
  if (Object.hasOwn(fields, 'label')) out.label = requireText(fields.label, `${where}.label`);
  for (const key of Object.keys(machineBounds) as (keyof typeof machineBounds)[]) {
    if (Object.hasOwn(fields, key)) out[key] = requireInt(fields[key], machineBounds[key], `${where}.${key}`);
  }
  return out;
}

function parseCategory<TDef, TOverride>(
  value: unknown,
  where: string,
  parseOverride: (v: unknown, w: string) => TOverride,
  parseDef: (v: unknown, w: string) => TDef,
): ScenarioContentCategory<TDef, TOverride> {
  const fields = objectAt(value, where);
  checkKeys(fields, { use: true, overrides: true, define: true }, where);
  const use = parseIdList(fields.use, CONTENT_ID, 'a valid content id', `${where}.use`, true);
  const useSet = new Set(use);
  const category: ScenarioContentCategory<TDef, TOverride> = { use };

  if (Object.hasOwn(fields, 'overrides')) {
    const rawOverrides = objectAt(fields.overrides, `${where}.overrides`);
    const overrides: Record<string, TOverride> = {};
    for (const id of Object.keys(rawOverrides).sort(asciiCompare)) {
      if (!useSet.has(id)) {
        throw new Error(`${where}.overrides.${id}: "${id}" is not listed in ${where}.use.`);
      }
      overrides[id] = parseOverride(rawOverrides[id], `${where}.overrides.${id}`);
    }
    category.overrides = overrides;
  }

  if (Object.hasOwn(fields, 'define')) {
    const rawDefine = objectAt(fields.define, `${where}.define`);
    const define: Record<string, TDef> = {};
    for (const id of Object.keys(rawDefine).sort(asciiCompare)) {
      requireId(id, CONTENT_ID, 'a valid content id', `${where}.define.${id}`);
      if (useSet.has(id)) {
        throw new Error(`${where}.define.${id}: id "${id}" collides with ${where}.use. Use "${where}.overrides" to modify a shared item.`);
      }
      define[id] = parseDef(rawDefine[id], `${where}.define.${id}`);
    }
    category.define = define;
  }

  return category;
}

function parseMaps(value: unknown, where: string): ScenarioMapRef[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`${where} must list at least one map.`);
  }
  const out: ScenarioMapRef[] = [];
  const seen = new Set<string>();
  value.forEach((entry, i) => {
    const entryWhere = `${where}[${i}]`;
    let ref: ScenarioMapRef;
    if (typeof entry === 'string') {
      ref = { id: requireId(entry, MAP_ID, 'a map id (lowercase letters, numbers and dashes)', entryWhere) };
    } else {
      const obj = objectAt(entry, entryWhere);
      checkKeys(obj, { id: true, modes: true }, entryWhere);
      ref = { id: requireId(obj.id, MAP_ID, 'a map id (lowercase letters, numbers and dashes)', `${entryWhere}.id`) };
      if (Object.hasOwn(obj, 'modes')) {
        if (!Array.isArray(obj.modes) || obj.modes.length === 0) {
          throw new Error(`${entryWhere}.modes must list at least one game mode.`);
        }
        const allowedModes: Mode[] = [];
        const seenModes = new Set<string>();
        obj.modes.forEach((mode, j) => {
          if (!isMode(mode)) {
            throw new Error(`${entryWhere}.modes[${j}]: unknown game mode ${JSON.stringify(mode)}.`);
          }
          if (seenModes.has(mode)) {
            throw new Error(`${entryWhere}.modes: duplicate game mode "${mode}".`);
          }
          seenModes.add(mode);
          allowedModes.push(mode);
        });
        ref.modes = allowedModes;
      }
    }
    if (seen.has(ref.id)) throw new Error(`${where}: duplicate map "${ref.id}".`);
    seen.add(ref.id);
    out.push(ref);
  });
  return out;
}

function parseMechanics(value: unknown, where: string): ScenarioMechanics {
  const fields = objectAt(value, where);
  const known = Object.keys(mechanicRegistry);
  for (const key of Object.keys(fields)) {
    if (!Object.hasOwn(mechanicRegistry, key)) {
      throw new Error(`${where}: unknown mechanic "${key}". Registered mechanics: ${known.join(', ')}.`);
    }
  }
  const out: ScenarioMechanics = {};
  if (Object.hasOwn(fields, 'objective')) out.objective = mechanicRegistry.objective.parse(fields.objective, `${where}.objective`);
  if (Object.hasOwn(fields, 'fire')) out.fire = mechanicRegistry.fire.parse(fields.fire, `${where}.fire`);
  if (Object.hasOwn(fields, 'garrisons')) out.garrisons = mechanicRegistry.garrisons.parse(fields.garrisons, `${where}.garrisons`);
  if (Object.hasOwn(fields, 'embodiment')) out.embodiment = mechanicRegistry.embodiment.parse(fields.embodiment, `${where}.embodiment`);
  return out;
}

function parseThemeSection(value: unknown, where: string): Record<string, string> {
  const fields = objectAt(value, where);
  const out: Record<string, string> = {};
  for (const id of Object.keys(fields).sort(asciiCompare)) {
    requireId(id, CONTENT_ID, 'a valid content id', `${where}.${id}`);
    out[id] = requireId(fields[id], MODEL_NAME, 'a model name (lowercase letters, numbers and dashes)', `${where}.${id}`);
  }
  return out;
}

function parseTheme(value: unknown, where: string): ScenarioThemeOverrides {
  const fields = objectAt(value, where);
  checkKeys(fields, { towers: true, troops: true, spirits: true }, where);
  const out: ScenarioThemeOverrides = {};
  if (Object.hasOwn(fields, 'towers')) out.towers = parseThemeSection(fields.towers, `${where}.towers`);
  if (Object.hasOwn(fields, 'troops')) out.troops = parseThemeSection(fields.troops, `${where}.troops`);
  if (Object.hasOwn(fields, 'spirits')) out.spirits = parseThemeSection(fields.spirits, `${where}.spirits`);
  return out;
}

/**
 * Strictly parse and normalize a scenario manifest JSON object.
 * Rejects unknown fields (including implicit inheritance keys such as `extends`), invalid versions,
 * mismatched folder IDs, out-of-bounds numbers, and unknown mechanics.
 */
export function parseScenarioManifest(value: unknown, expectedId?: string): ScenarioManifest {
  const where = expectedId ? `content/scenarios/${expectedId}/scenario.json` : 'scenario manifest';
  const fields = objectAt(value, where);
  checkKeys(fields, {
    version: true,
    id: true,
    name: true,
    description: true,
    maps: true,
    content: true,
    rules: true,
    mechanics: true,
    theme: true,
  }, where);

  if (fields.version !== SCENARIO_VERSION) {
    throw new Error(`${where}.version must be ${SCENARIO_VERSION} (got ${JSON.stringify(fields.version)}).`);
  }
  const id = requireId(fields.id, SCENARIO_ID, 'a scenario id (lowercase letters, numbers and dashes)', `${where}.id`);
  if (expectedId !== undefined && id !== expectedId) {
    throw new Error(`${where}.id "${id}" must match folder name "${expectedId}".`);
  }
  const name = requireText(fields.name, `${where}.name`);
  const description = requireText(fields.description, `${where}.description`);
  const maps = parseMaps(fields.maps, `${where}.maps`);

  const rawContent = objectAt(fields.content, `${where}.content`);
  checkKeys(rawContent, { troops: true, towers: true, spirits: true, terrain: true, machines: true }, `${where}.content`);
  const content: ScenarioContentSpec = {
    troops: parseCategory(rawContent.troops, `${where}.content.troops`, parseTroopOverride, parseTroopDef),
    towers: parseCategory(rawContent.towers, `${where}.content.towers`, parseTowerOverride, parseTowerDef),
    spirits: parseCategory(rawContent.spirits, `${where}.content.spirits`, parseSpiritOverride, parseSpiritDef),
    terrain: parseCategory(rawContent.terrain, `${where}.content.terrain`, parseTerrainOverride, parseTerrainDef),
    machines: Object.hasOwn(rawContent, 'machines')
      ? parseCategory(rawContent.machines, `${where}.content.machines`, parseMachineOverride, parseMachineDef)
      : { use: [] },
  };

  const manifest: ScenarioManifest = { version: SCENARIO_VERSION, id, name, description, maps, content };
  if (Object.hasOwn(fields, 'rules')) manifest.rules = numericOverrides(fields.rules, ruleOverrideBounds, `${where}.rules`);
  if (Object.hasOwn(fields, 'mechanics')) manifest.mechanics = parseMechanics(fields.mechanics, `${where}.mechanics`);
  if (Object.hasOwn(fields, 'theme')) manifest.theme = parseTheme(fields.theme, `${where}.theme`);
  return manifest;
}

function mergeTower(base: TowerDef, override: ScenarioTowerOverrides, where: string): TowerDef {
  if (base.kind === 'shooter') {
    for (const forbidden of ['troop', 'spawnTicks', 'garrison'] as const) {
      if (Object.hasOwn(override, forbidden)) {
        throw new Error(`${where}: cannot set spawner field "${forbidden}" on shooter tower.`);
      }
    }
    return canonicalTower({ ...base, ...override, kind: 'shooter' });
  }
  for (const forbidden of ['range', 'fireTicks', 'damage', 'targeting', 'targetsTowers'] as const) {
    if (Object.hasOwn(override, forbidden)) {
      throw new Error(`${where}: cannot set shooter field "${forbidden}" on spawner tower.`);
    }
  }
  return canonicalTower({ ...base, ...override, kind: 'spawner' });
}

function mergeTerrain(base: TerrainDef, override: ScenarioTerrainOverrides, where: string): TerrainDef {
  const troops = override.troops ?? base.troops;
  const speedPercent = override.speedPercent ?? (troops ? base.speedPercent : undefined);
  if (!troops && Object.hasOwn(override, 'speedPercent')) {
    throw new Error(`${where}: cannot set "speedPercent" when troops cannot cross this terrain.`);
  }
  if (troops && speedPercent === undefined) {
    throw new Error(`${where}: "speedPercent" is required when troops can cross this terrain.`);
  }
  return canonicalTerrain({
    label: override.label ?? base.label,
    letter: base.letter,
    troops,
    ...(troops ? { speedPercent } : {}),
    build: override.build ?? base.build,
  });
}

function resolveCategory<TDef, TOverride>(
  spec: ScenarioContentCategory<TDef, TOverride>,
  shared: Record<string, TDef>,
  where: string,
  merge: (base: TDef, override: TOverride, itemWhere: string) => TDef,
  canonical: (def: TDef) => TDef,
): Record<string, TDef> {
  const useSet = new Set(spec.use);
  for (const id of spec.use) {
    if (!Object.hasOwn(shared, id)) {
      throw new Error(`${where}.use: shared content id "${id}" does not exist.`);
    }
  }
  const define = spec.define ?? {};
  for (const id of Object.keys(define)) {
    if (useSet.has(id)) {
      throw new Error(`${where}.define.${id}: id "${id}" collides with ${where}.use.`);
    }
    if (Object.hasOwn(shared, id)) {
      throw new Error(`${where}.define.${id}: id "${id}" collides with the shared content library. Use "${where}.use" and "${where}.overrides" instead.`);
    }
  }

  const out: Record<string, TDef> = {};
  // Emit shared references in shared library order, then scenario-defined items in ASCII order.
  for (const id of Object.keys(shared)) {
    if (!useSet.has(id)) continue;
    const base = structuredClone(shared[id]);
    const override = spec.overrides && Object.hasOwn(spec.overrides, id) ? spec.overrides[id] : undefined;
    out[id] = override ? merge(base, override, `${where}.overrides.${id}`) : canonical(base);
  }
  for (const id of Object.keys(define).sort(asciiCompare)) {
    out[id] = canonical(structuredClone(define[id]));
  }
  return out;
}

/** Resolve a scenario's simulation Content from the shared library, scoped overrides, and scenario definitions. */
export function resolveScenarioContent(manifest: ScenarioManifest, sharedContent: Content = sharedContentDefaults): Content {
  const where = `scenario "${manifest.id}"`;
  return {
    troops: resolveCategory(
      manifest.content.troops,
      sharedContent.troops,
      `${where}.content.troops`,
      (base, override) => canonicalTroop({ ...base, ...override }),
      canonicalTroop,
    ),
    towers: resolveCategory(
      manifest.content.towers,
      sharedContent.towers,
      `${where}.content.towers`,
      mergeTower,
      canonicalTower,
    ),
    spirits: resolveCategory(
      manifest.content.spirits,
      sharedContent.spirits,
      `${where}.content.spirits`,
      (base, override) => canonicalSpirit({ ...base, ...override, kit: override.kit ? [...override.kit] : [...base.kit] }),
      canonicalSpirit,
    ),
    terrain: resolveCategory(
      manifest.content.terrain,
      sharedContent.terrain,
      `${where}.content.terrain`,
      mergeTerrain,
      canonicalTerrain,
    ),
    machines: resolveCategory(
      manifest.content.machines,
      sharedContent.machines,
      `${where}.content.machines`,
      (base, override) => canonicalMachine({ ...base, ...override }),
      canonicalMachine,
    ),
  };
}

/** Resolve a scenario's Rules in canonical key order by merging scenario rule overrides over shared defaults. */
export function resolveScenarioRules(manifest: ScenarioManifest, sharedRules: Rules = sharedRulesDefaults): Rules {
  const overrides = manifest.rules ?? {};
  return {
    startingGold: overrides.startingGold ?? sharedRules.startingGold,
    goldPerIncome: overrides.goldPerIncome ?? sharedRules.goldPerIncome,
    incomeTicks: overrides.incomeTicks ?? sharedRules.incomeTicks,
    baseHealth: overrides.baseHealth ?? sharedRules.baseHealth,
    refundPercent: overrides.refundPercent ?? sharedRules.refundPercent,
    demolishTicks: overrides.demolishTicks ?? sharedRules.demolishTicks,
    buildRadius: overrides.buildRadius ?? sharedRules.buildRadius,
    castleNoBuildRadius: overrides.castleNoBuildRadius ?? sharedRules.castleNoBuildRadius,
    launchGapTicks: overrides.launchGapTicks ?? sharedRules.launchGapTicks,
  };
}

function validateThemeRefs(theme: ScenarioThemeOverrides | undefined, resolvedContent: Content, where: string) {
  if (!theme) return;
  for (const id of Object.keys(theme.towers ?? {})) {
    if (!Object.hasOwn(resolvedContent.towers, id)) {
      throw new Error(`${where}.theme.towers.${id}: tower "${id}" is not part of this scenario's content.`);
    }
  }
  for (const id of Object.keys(theme.troops ?? {})) {
    if (!Object.hasOwn(resolvedContent.troops, id)) {
      throw new Error(`${where}.theme.troops.${id}: troop "${id}" is not part of this scenario's content.`);
    }
  }
  for (const id of Object.keys(theme.spirits ?? {})) {
    if (!Object.hasOwn(resolvedContent.spirits, id)) {
      throw new Error(`${where}.theme.spirits.${id}: spirit "${id}" is not part of this scenario's content.`);
    }
  }
}

/** Resolve a scenario's content, rules, and presentation theme (kept separate from simulation Config). */
export function resolveScenario(
  manifest: ScenarioManifest,
  shared: { content?: Content; rules?: Rules } = {},
): ResolvedScenario {
  const resolvedContent = resolveScenarioContent(manifest, shared.content);
  validateThemeRefs(manifest.theme, resolvedContent, `scenario "${manifest.id}"`);
  return {
    manifest: structuredClone(manifest),
    content: resolvedContent,
    rules: resolveScenarioRules(manifest, shared.rules),
    theme: structuredClone(manifest.theme ?? {}),
  };
}

/**
 * Resolve a fresh simulation Config for a scenario, map, mode and optional lobby settings.
 * Precedence: shared defaults -> scenario overrides/definitions -> lobby preset -> lobby overrides.
 * For the default scenario without mechanics overrides, returns the exact legacy Config shape.
 */
export function resolveScenarioConfig(
  manifest: ScenarioManifest,
  map: MapDef,
  mode: Mode,
  settings?: MatchSettings,
  shared: { content?: Content; rules?: Rules } = {},
): Config {
  const resolved = resolveScenario(manifest, shared);
  const config = buildMatchConfig(map, mode, resolved.rules, resolved.content, settings, false);
  if (manifest.mechanics?.objective) {
    config.objective = { kind: manifest.mechanics.objective.kind };
  }
  if (manifest.mechanics?.fire) {
    config.fire = { ...manifest.mechanics.fire };
  }
  if (manifest.mechanics?.garrisons) {
    config.garrisons = { ...manifest.mechanics.garrisons };
  }
  if (manifest.mechanics?.embodiment) {
    config.embodiment = { ...manifest.mechanics.embodiment };
  }
  if (settings) {
    applyMatchFeatureFlags(config, parseMatchSettings(settings, resolved.content));
  }
  if (manifest.id !== defaultScenarioId) {
    config.scenario = { id: manifest.id, version: manifest.version };
  }
  return config;
}

/** Extract fresh player-facing metadata for menus and lobbies. */
export function scenarioMeta(manifest: ScenarioManifest): ScenarioMeta {
  const meta: ScenarioMeta = {
    id: manifest.id,
    version: manifest.version,
    name: manifest.name,
    description: manifest.description,
    maps: structuredClone(manifest.maps),
  };
  if (manifest.mechanics) meta.mechanics = structuredClone(manifest.mechanics);
  return meta;
}

/** Extract `<id>` from a path like `../../content/scenarios/<id>/scenario.json`. */
export function scenarioIdFromPath(path: string): string {
  const parts = path.split('/');
  return parts[parts.length - 2] ?? '';
}

function mapSupportsMode(map: MapDef, mode: string): mode is Mode {
  return isMode(mode) && (map.modes ?? []).includes(mode) && modes[mode].teams.length === castleCells(map.rows ?? []).length;
}

/** Validate a single raw scenario manifest against available maps, shared content, and simulation rules. */
export function scenarioManifestProblems(
  rawManifest: unknown,
  expectedId: string,
  availableMaps: Record<string, MapDef>,
  shared: { content?: Content; rules?: Rules } = {},
): string[] {
  const where = `content/scenarios/${expectedId}/scenario.json`;
  let manifest: ScenarioManifest;
  try {
    manifest = parseScenarioManifest(rawManifest, expectedId);
  } catch (err) {
    return [err instanceof Error ? err.message : String(err)];
  }
  try {
    resolveScenario(manifest, shared);
  } catch (err) {
    return [`${where}: ${err instanceof Error ? err.message : String(err)}`];
  }

  const out = new Set<string>();
  let playableChoices = 0;
  for (const ref of manifest.maps) {
    if (!Object.hasOwn(availableMaps, ref.id)) {
      out.add(`${where}: map "${ref.id}" does not exist in content/maps/.`);
      continue;
    }
    const map = availableMaps[ref.id];
    const requestedModes = ref.modes ?? (map.modes ?? []).filter((m): m is Mode => mapSupportsMode(map, m));
    if (requestedModes.length === 0) {
      out.add(`${where}: map "${ref.id}" has no supported game modes.`);
      continue;
    }
    for (const mode of requestedModes) {
      if (!mapSupportsMode(map, mode)) {
        out.add(`${where}: map "${ref.id}" does not support mode "${mode}".`);
        continue;
      }
      playableChoices++;
      const cfg = resolveScenarioConfig(manifest, map, mode, undefined, shared);
      for (const p of problems(cfg)) out.add(`${where} → ${p}`);
    }
  }
  if (playableChoices === 0 && out.size === 0) {
    out.add(`${where}: scenario must have at least one playable map and mode.`);
  }
  return [...out];
}

/** Validate a map of raw scenario files (keyed by glob path or folder id) against available maps and shared content. */
export function scenarioProblemsIn(
  rawFiles: Record<string, unknown>,
  availableMaps: Record<string, MapDef>,
  shared: { content?: Content; rules?: Rules } = {},
): string[] {
  const out = new Set<string>();
  const byId = new Map<string, unknown>();
  for (const [key, raw] of Object.entries(rawFiles)) {
    const id = key.includes('/') ? scenarioIdFromPath(key) : key;
    byId.set(id, raw);
  }
  if (!byId.has(defaultScenarioId)) {
    out.add(`content/scenarios/${defaultScenarioId}/scenario.json: the default scenario pack is missing.`);
  }
  const ids = [...byId.keys()].sort((a, b) =>
    a === defaultScenarioId ? -1 : b === defaultScenarioId ? 1 : asciiCompare(a, b));
  for (const id of ids) {
    for (const p of scenarioManifestProblems(byId.get(id), id, availableMaps, shared)) out.add(p);
  }
  return [...out];
}

const MAX_OVERRIDE_ENTRIES = 64;
const shooterOnlyFields = ['range', 'fireTicks', 'damage'] as const;
const spawnerOnlyFields = ['spawnTicks', 'garrison'] as const;
const allTowerOverrideFields = { ...shooterOverrideBounds, ...spawnerOverrideBounds };

/**
 * Worker-safe structural match settings parser for non-default scenarios.
 * Validates preset, bounded rule/troop/tower numeric overrides, and valid content IDs without loading
 * scenario manifests; browsers still validate strictly against the scenario's resolved Content.
 */
export function parseScenarioMatchSettings(value: unknown): MatchSettings {
  const fields = objectAt(value, 'match settings');
  checkKeys(fields, { preset: true, overrides: true }, 'match settings');
  if (!Object.hasOwn(fields, 'preset') || typeof fields.preset !== 'string' || !Object.hasOwn(matchPresets, fields.preset)) {
    throw new Error(`Unknown match preset. Choose ${Object.keys(matchPresets).join(' or ')}.`);
  }
  const settings: MatchSettings = { preset: fields.preset as MatchPresetId };
  if (!Object.hasOwn(fields, 'overrides')) return settings;

  const raw = objectAt(fields.overrides, 'overrides');
  checkKeys(raw, { rules: true, troops: true, towers: true }, 'overrides');
  const overrides: BalanceOverrides = {};
  if (Object.hasOwn(raw, 'rules')) {
    overrides.rules = numericOverrides(raw.rules, ruleOverrideBounds, 'overrides.rules');
  }
  if (Object.hasOwn(raw, 'troops')) {
    const troops = objectAt(raw.troops, 'overrides.troops');
    const ids = Object.keys(troops).sort(asciiCompare);
    if (ids.length > MAX_OVERRIDE_ENTRIES) throw new Error('overrides.troops has too many entries.');
    overrides.troops = {};
    for (const id of ids) {
      requireId(id, CONTENT_ID, 'a valid troop id', `overrides.troops.${id}`);
      overrides.troops[id] = numericOverrides(troops[id], troopOverrideBounds, `overrides.troops.${id}`);
    }
  }
  if (Object.hasOwn(raw, 'towers')) {
    const towers = objectAt(raw.towers, 'overrides.towers');
    const ids = Object.keys(towers).sort(asciiCompare);
    if (ids.length > MAX_OVERRIDE_ENTRIES) throw new Error('overrides.towers has too many entries.');
    overrides.towers = {};
    for (const id of ids) {
      const where = `overrides.towers.${id}`;
      requireId(id, CONTENT_ID, 'a valid tower id', where);
      const entry = objectAt(towers[id], where);
      checkKeys(entry, allTowerOverrideFields, where);
      const hasShooter = shooterOnlyFields.some((k) => Object.hasOwn(entry, k));
      const hasSpawner = spawnerOnlyFields.some((k) => Object.hasOwn(entry, k));
      if (hasShooter && hasSpawner) {
        throw new Error(`${where}: cannot mix shooter and spawner override fields.`);
      }
      overrides.towers[id] = hasSpawner
        ? numericOverrides(entry, spawnerOverrideBounds, where)
        : numericOverrides(entry, shooterOverrideBounds, where);
    }
  }
  settings.overrides = overrides;
  return settings;
}
