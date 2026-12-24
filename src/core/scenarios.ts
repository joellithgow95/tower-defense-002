/// <reference types="vite/client" />
/**
 * Every scenario pack in content/scenarios/<id>/scenario.json, found automatically by Vite.
 *
 * `import.meta.glob` is a Vite feature, so the online server (worker/), which isn't built by Vite,
 * must never import this file. Pure types and validation helpers live in `src/core/scenario.ts`.
 */
import type { Choice, Mode } from './config';
import { maps, supports } from './maps';
import {
  SCENARIO_ID,
  SCENARIO_VERSION,
  type ScenarioManifest,
  type ScenarioMechanics,
  type ScenarioMeta,
  type ScenarioRef,
  type ScenarioThemeOverrides,
  defaultScenarioId,
  parseScenarioManifest,
  resolveScenarioConfig,
  resolveScenarioContent,
  resolveScenarioRules,
  scenarioIdFromPath,
  scenarioMeta,
  scenarioProblemsIn,
} from './scenario';
import type { Config, Content, MatchSettings, Rules } from './types';

export {
  SCENARIO_ID,
  SCENARIO_VERSION,
  defaultScenarioId,
  type ScenarioManifest,
  type ScenarioMechanics,
  type ScenarioMeta,
  type ScenarioRef,
  type ScenarioThemeOverrides,
};

const asciiCompare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const rawFiles = import.meta.glob<unknown>('../../content/scenarios/*/scenario.json', { eager: true, import: 'default' });

const parsedEntries: [string, ScenarioManifest][] = [];
const loadErrors = new Map<string, string>();

for (const [path, raw] of Object.entries(rawFiles)) {
  const id = scenarioIdFromPath(path);
  try {
    parsedEntries.push([id, parseScenarioManifest(raw, id)]);
  } catch (err) {
    loadErrors.set(id, err instanceof Error ? err.message : String(err));
  }
}

parsedEntries.sort(([a], [b]) => (a === defaultScenarioId ? -1 : b === defaultScenarioId ? 1 : asciiCompare(a, b)));

/** Valid scenario packs discovered under content/scenarios/, with "default" first and the rest alphabetical. */
export const scenarios: Record<string, ScenarioManifest> = Object.fromEntries(parsedEntries);

/** Scenario pack ids in deterministic menu order ("default" first, then alphabetical). */
export const scenarioIds: string[] = Object.keys(scenarios);

export const isScenario = (id: unknown): id is string => typeof id === 'string' && Object.hasOwn(scenarios, id);

function requireScenario(scenarioId: string): ScenarioManifest {
  if (loadErrors.has(scenarioId)) throw new Error(loadErrors.get(scenarioId)!);
  if (!isScenario(scenarioId)) throw new Error(`There is no scenario called "${scenarioId}" in content/scenarios/.`);
  return scenarios[scenarioId];
}

/** Player-facing summary for menus and lobbies (fresh copy). */
export function scenarioMetaFor(scenarioId: string): ScenarioMeta {
  return scenarioMeta(requireScenario(scenarioId));
}

/** Whether a scenario pack allows playing `map` in `mode`. */
export function scenarioSupports(scenarioId: string, map: string, mode: string): mode is Mode {
  if (!isScenario(scenarioId) || !supports(map, mode)) return false;
  const entry = scenarios[scenarioId].maps.find((m) => m.id === map);
  if (!entry) return false;
  return entry.modes ? entry.modes.includes(mode) : true;
}

/** Every playable map and mode in a scenario pack, in the manifest's declared order. */
export function scenarioChoices(scenarioId: string): Choice[] {
  const manifest = requireScenario(scenarioId);
  const out: Choice[] = [];
  for (const ref of manifest.maps) {
    if (!Object.hasOwn(maps, ref.id)) continue;
    const allowed = ref.modes ?? (maps[ref.id].modes ?? []);
    for (const mode of allowed) {
      if (supports(ref.id, mode)) out.push({ map: ref.id, mode });
    }
  }
  return out;
}

/** The first playable map and mode in a scenario pack. */
export function scenarioDefaultChoice(scenarioId: string): Choice {
  const list = scenarioChoices(scenarioId);
  if (!list.length) throw new Error(`Scenario "${scenarioId}" has no playable maps.`);
  return list[0];
}

/** Fresh resolved simulation Content for a scenario pack (useful for lobby validation and spirit pickers). */
export function scenarioContent(scenarioId: string): Content {
  return resolveScenarioContent(requireScenario(scenarioId));
}

/** Fresh resolved simulation Rules for a scenario pack. */
export function scenarioRules(scenarioId: string): Rules {
  return resolveScenarioRules(requireScenario(scenarioId));
}

/** Presentation-only artwork overrides for a scenario pack (fresh copy, never included in Config or State). */
export function scenarioTheme(scenarioId: string): ScenarioThemeOverrides {
  return structuredClone(requireScenario(scenarioId).theme ?? {});
}

/** Resolve a fresh match Config for a scenario pack, map, mode and optional lobby settings. */
export function configForScenario(scenarioId: string, { map, mode }: Choice, settings?: MatchSettings): Config {
  const manifest = requireScenario(scenarioId);
  if (!Object.hasOwn(maps, map)) throw new Error(`There is no map called "${map}" in content/maps/.`);
  const entry = manifest.maps.find((m) => m.id === map);
  if (!entry) throw new Error(`Scenario "${scenarioId}" does not include map "${map}".`);
  if (!scenarioSupports(scenarioId, map, mode)) {
    throw new Error(`Scenario "${scenarioId}" can't play "${map}" as "${mode}".`);
  }
  return resolveScenarioConfig(manifest, maps[map], mode, settings);
}

/** Every mistake across all scenario packs in content/scenarios/. Empty means all good. */
export function scenarioProblems(): string[] {
  return scenarioProblemsIn(rawFiles, maps);
}
