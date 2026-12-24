import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createBot } from '../src/core/bot';
import { content, gameRules, matchPresets, parseMatchSettings } from '../src/core/config';
import { choices, configFor, contentProblems, defaultChoice, maps } from '../src/core/maps';
import { Match, fingerprint, runReplay } from '../src/core/match';
import {
  SCENARIO_VERSION,
  defaultScenarioId,
  parseScenarioManifest,
  resolveScenario,
  resolveScenarioConfig,
  scenarioManifestProblems,
  scenarioProblemsIn,
} from '../src/core/scenario';
import {
  configForScenario,
  isScenario,
  scenarioChoices,
  scenarioContent,
  scenarioDefaultChoice,
  scenarioIds,
  scenarioMetaFor,
  scenarioProblems,
  scenarioRules,
  scenarioSupports,
  scenarioTheme,
  scenarios,
} from '../src/core/scenarios';
import { CELL, createMatch, step } from '../src/core/sim';
import type { Config, MatchPresetId, MatchSettings, State } from '../src/core/types';
import { problems } from '../src/core/validate';

function runBots(config: Config, ticks = 60 * 30) {
  const match = new Match(config);
  const bots = config.teams.map((_, p) => createBot(p, 12 + p));
  while (match.state.tick < ticks && match.state.winner === null) {
    match.step(bots.flatMap((bot) => bot(match.state, config)));
  }
  return match;
}

function minimalManifest(overrides: Record<string, unknown> = {}) {
  return {
    version: SCENARIO_VERSION,
    id: 'test-pack',
    name: 'Test Pack',
    description: 'A minimal valid scenario pack for tests.',
    maps: [{ id: 'rocky-pass', modes: ['duel'] }],
    content: {
      troops: { use: ['soldier', 'knight'] },
      towers: { use: ['archer', 'barracks', 'knight_hall'] },
      spirits: { use: ['wisp', 'mire'] },
      terrain: { use: ['ground', 'rock'] },
      machines: { use: [] },
    },
    ...overrides,
  };
}

describe('scenario discovery and validation', () => {
  it('discovers every scenario folder under content/scenarios/ with default first', () => {
    const folders = readdirSync('content/scenarios', { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
    expect([...scenarioIds].sort()).toEqual(folders.sort());
    expect(scenarioIds[0]).toBe(defaultScenarioId);
    expect(scenarioIds).toContain('stronghold-trial');
    expect(isScenario('default')).toBe(true);
    expect(isScenario('stronghold-trial')).toBe(true);
    expect(isScenario('missing-pack')).toBe(false);
    expect(isScenario('constructor')).toBe(false);
  });

  it('passes scenarioProblems() and contentProblems() with zero errors', () => {
    expect(scenarioProblems()).toEqual([]);
    expect(contentProblems()).toEqual([]);
  });

  it('exposes player-facing metadata and allowed map/mode choices per scenario', () => {
    const meta = scenarioMetaFor('stronghold-trial');
    expect(meta).toEqual({
      id: 'stronghold-trial',
      version: 1,
      name: 'Stronghold Trial',
      description: expect.any(String),
      maps: [
        { id: 'rocky-pass' },
        { id: 'courtyard-clash' },
        { id: 'shattered-quarry' },
        { id: 'floodplain-crossing' },
        { id: 'drowned-woods' },
        { id: 'three-crowns' },
        { id: 'four-crossroads' },
      ],
      mechanics: { objective: { kind: 'elimination' } },
    });
    expect(scenarioChoices('stronghold-trial')).toHaveLength(choices.length);
    expect(scenarioDefaultChoice('stronghold-trial')).toEqual({ map: 'rocky-pass', mode: 'duel' });
    expect(scenarioSupports('stronghold-trial', 'rocky-pass', 'duel')).toBe(true);
    expect(scenarioSupports('stronghold-trial', 'drowned-woods', 'duel')).toBe(true);
    expect(scenarioSupports('stronghold-trial', 'four-crossroads', 'twoVsTwo')).toBe(true);
    expect(scenarioSupports('stronghold-trial', 'rocky-pass', 'ffa')).toBe(false);
    expect(scenarioDefaultChoice('default')).toEqual(defaultChoice);
    expect(scenarioChoices('default')).toHaveLength(choices.length);
  });
});

describe('default scenario backward compatibility', () => {
  it('resolves bit-identically to configFor() across all choices and presets', () => {
    for (const choice of choices) {
      for (const preset of Object.keys(matchPresets) as MatchPresetId[]) {
        const legacy = configFor(choice, { preset });
        const fromScenario = configForScenario(defaultScenarioId, choice, { preset });
        expect(fromScenario).toEqual(legacy);
        expect(JSON.stringify(fromScenario)).toBe(JSON.stringify(legacy));
        expect('scenario' in fromScenario).toBe(false);
      }
    }
  });

  it('produces the exact same bot match fingerprint and v5 replay as configFor()', () => {
    const legacy = runBots(configFor(defaultChoice));
    const fromScenario = runBots(configForScenario(defaultScenarioId, defaultChoice));
    expect(fingerprint(fromScenario.state)).toBe(fingerprint(legacy.state));
    const replay = JSON.parse(JSON.stringify(fromScenario.replay()));
    expect(replay.version).toBe(5);
    expect(replay.config).toEqual(configFor(defaultChoice));
    expect(fingerprint(runReplay(replay))).toBe(fingerprint(fromScenario.state));
  });

  it('preserves the pre-refactor combat fingerprint 00abcb25', () => {
    const cfg = configForScenario(defaultScenarioId, defaultChoice);
    cfg.map = {
      name: 'Combat replay',
      rows: ['...........', '...........', '1.........2', '...........', '...........'],
      startingTowers: [{ player: 0, id: 'archer', x: 4, y: 1 }, { player: 1, id: 'barracks', x: 9, y: 1 }],
    };
    const match = new Match(cfg);
    let shots = 0, deaths = 0;
    while (match.state.tick < 1200) {
      const events = match.step(match.state.tick > 0 && match.state.tick % 240 === 0 ? [{ type: 'launch', player: 1, target: 0 }] : []);
      shots += events.filter((e) => e.type === 'shot').length;
      deaths += events.filter((e) => e.type === 'death').length;
    }
    expect([shots, deaths, fingerprint(match.state)]).toEqual([14, 3, '00abcb25']);
  });
});

describe('stronghold-trial fixture pack', () => {
  it('resolves scoped overrides, new watchtower definition, spirit kits and scenario metadata cleanly', () => {
    const cfg = configForScenario('stronghold-trial', { map: 'rocky-pass', mode: 'duel' });
    expect(problems(cfg)).toEqual([]);
    expect(cfg.scenario).toEqual({ id: 'stronghold-trial', version: 1 });
    expect(cfg.objective).toEqual({ kind: 'elimination' });
    expect(cfg.rules).toMatchObject({ startingGold: 80, baseHealth: 25, goldPerIncome: gameRules.goldPerIncome });
    expect(cfg.content.towers.archer).toEqual({
      label: 'Archer Tower',
      kind: 'shooter',
      cost: 25,
      range: 2500,
      fireTicks: 48,
      damage: 3,
    });
    expect(cfg.content.towers.stronghold_watchtower).toEqual({
      label: 'Watchtower',
      kind: 'shooter',
      cost: 35,
      range: 3000,
      fireTicks: 60,
      damage: 4,
      targeting: 'strongest',
    });
    expect(cfg.content.spirits.wisp.kit).toEqual(['archer', 'stronghold_watchtower', 'barracks']);
    expect(cfg.content.spirits.mire.kit).toEqual(['archer', 'stronghold_watchtower', 'knight_hall']);
    expect(Object.keys(cfg.content.terrain)).toEqual(['ground', 'rock', 'shallows', 'deep', 'causeway', 'tree']);
    expect(Object.keys(cfg.content.machines)).toEqual(['sluice']);
  });

  it('uses stronghold_watchtower strongest targeting in combat and replays a deterministic bot match', () => {
    const cfg = configForScenario('stronghold-trial', { map: 'rocky-pass', mode: 'duel' });
    const combatCfg = structuredClone(cfg);
    combatCfg.map = {
      name: 'Watchtower test',
      rows: ['...........', '...........', '1.........2', '...........', '...........'],
      startingTowers: [{ player: 0, id: 'stronghold_watchtower', x: 4, y: 2 }],
    };
    const s: State = createMatch(combatCfg);
    s.towers[0].timer = 1;
    // Near soldier (6 HP) vs slightly farther knight (30 HP): strongest targeting must hit the knight.
    s.troops.push(
      { uid: 100, id: 'soldier', player: 1, target: 0, hp: 6, from: 2 * s.width + 5, to: 2 * s.width + 4, progress: 0 },
      { uid: 101, id: 'knight', player: 1, target: 0, hp: 30, from: 2 * s.width + 6, to: 2 * s.width + 5, progress: 0 },
    );
    const events = step(s, combatCfg);
    expect(events).toEqual([{ type: 'shot', from: s.towers[0].cell, target: 101, x: 6 * CELL, y: 2 * CELL }]);
    expect(s.troops.find((t) => t.uid === 101)?.hp).toBe(26);

    const match = runBots(cfg, 60 * 60);
    expect(match.state.gold[0]).not.toBe(0);
    const replay = JSON.parse(JSON.stringify(match.replay()));
    expect(replay.version).toBe(5);
    expect(replay.config.scenario).toEqual({ id: 'stronghold-trial', version: 1 });
    expect(fingerprint(runReplay(replay))).toBe(fingerprint(match.state));
  });

  it('rejects unknown maps, unsupported modes, or unknown scenarios', () => {
    expect(() => configForScenario('stronghold-trial', { map: 'missing-map', mode: 'duel' })).toThrow('no map called "missing-map"');
    expect(() => configForScenario('stronghold-trial', { map: 'rocky-pass', mode: 'ffa' })).toThrow('can\'t play "rocky-pass" as "ffa"');
    expect(() => configForScenario('unknown-scenario', defaultChoice)).toThrow('no scenario called "unknown-scenario"');
  });
});

describe('merge precedence, key-order stability and isolation', () => {
  it('merges shared defaults < scenario overrides < lobby preset < lobby overrides, including scenario-defined towers', () => {
    const trialContent = scenarioContent('stronghold-trial');
    const settings: MatchSettings = {
      preset: 'quick-start',
      overrides: {
        rules: { baseHealth: 35 },
        towers: {
          archer: { damage: 5 },
          stronghold_watchtower: { cost: 45, range: 3500 },
        },
      },
    };
    // Lobby settings validation accepts scenario-defined towers when given scenario content, and rejects them on default content.
    expect(() => parseMatchSettings(settings)).toThrow('unknown field or id "stronghold_watchtower"');
    expect(parseMatchSettings(settings, trialContent)).toEqual(settings);

    const resolved = configForScenario('stronghold-trial', { map: 'rocky-pass', mode: 'duel' }, settings);
    expect(problems(resolved)).toEqual([]);
    // startingGold: shared 60 -> scenario 80 -> preset quick-start 120
    expect(resolved.rules.startingGold).toBe(120);
    // goldPerIncome: shared 2 -> preset quick-start 4
    expect(resolved.rules.goldPerIncome).toBe(4);
    // baseHealth: shared 20 -> scenario 25 -> lobby override 35
    expect(resolved.rules.baseHealth).toBe(35);
    // archer: cost 25 from scenario, damage 5 from lobby override, range 2500 from shared
    expect(resolved.content.towers.archer).toMatchObject({ cost: 25, damage: 5, range: 2500 });
    // stronghold_watchtower: cost 45 & range 3500 from lobby override, damage 4 & targeting strongest from scenario define
    expect(resolved.content.towers.stronghold_watchtower).toMatchObject({
      cost: 45,
      range: 3500,
      damage: 4,
      targeting: 'strongest',
    });
  });

  it('produces byte-identical resolved Config regardless of JSON key order in the manifest', () => {
    const manifestA = parseScenarioManifest({
      version: 1,
      id: 'order-test',
      name: 'Order Test',
      description: 'Checks deterministic canonical ordering.',
      maps: ['rocky-pass'],
      rules: { startingGold: 90, baseHealth: 30 },
      content: {
        troops: { use: ['soldier', 'knight'], overrides: { soldier: { health: 8, bounty: 3 }, knight: { damage: 4 } } },
        towers: {
          use: ['archer', 'barracks', 'knight_hall'],
          overrides: { archer: { cost: 22, damage: 3 } },
          define: {
            alpha_tower: { label: 'Alpha', kind: 'shooter', cost: 30, range: 2600, fireTicks: 50, damage: 3, targeting: 'strongest' },
            beta_tower: { label: 'Beta', kind: 'shooter', cost: 28, range: 2400, fireTicks: 40, damage: 2 },
          },
        },
        spirits: { use: ['wisp', 'mire'] },
        terrain: { use: ['ground', 'rock'] },
        machines: { use: [] },
      },
      theme: { towers: { alpha_tower: 'round-watchtower', beta_tower: 'square-watchtower' } },
    });

    const manifestB = parseScenarioManifest({
      theme: { towers: { beta_tower: 'square-watchtower', alpha_tower: 'round-watchtower' } },
      content: {
        machines: { use: [] },
        terrain: { use: ['rock', 'ground'] },
        spirits: { use: ['mire', 'wisp'] },
        towers: {
          define: {
            beta_tower: { damage: 2, fireTicks: 40, range: 2400, cost: 28, kind: 'shooter', label: 'Beta' },
            alpha_tower: { targeting: 'strongest', damage: 3, fireTicks: 50, range: 2600, cost: 30, kind: 'shooter', label: 'Alpha' },
          },
          overrides: { archer: { damage: 3, cost: 22 } },
          use: ['knight_hall', 'barracks', 'archer'],
        },
        troops: { overrides: { knight: { damage: 4 }, soldier: { bounty: 3, health: 8 } }, use: ['knight', 'soldier'] },
      },
      rules: { baseHealth: 30, startingGold: 90 },
      maps: [{ id: 'rocky-pass' }],
      description: 'Checks deterministic canonical ordering.',
      name: 'Order Test',
      id: 'order-test',
      version: 1,
    });

    const configA = resolveScenarioConfig(manifestA, maps['rocky-pass'], 'duel');
    const configB = resolveScenarioConfig(manifestB, maps['rocky-pass'], 'duel');
    expect(JSON.stringify(configA)).toBe(JSON.stringify(configB));
    expect(Object.keys(configA.content.terrain)).toEqual(['ground', 'rock']);
    expect(Object.keys(configA.content.towers)).toEqual(['archer', 'barracks', 'knight_hall', 'alpha_tower', 'beta_tower']);
  });

  it('isolates resolved scenario configs, rules, content, themes and metadata from mutation', () => {
    const first = configForScenario('stronghold-trial', { map: 'rocky-pass', mode: 'duel' });
    first.rules.startingGold = 1;
    first.content.troops.soldier.health = 1;
    first.content.towers.archer.cost = 999;
    first.content.spirits.wisp.kit.push('knight_hall');
    first.map.rows[0] = '#';
    first.teams[0] = 99;
    first.scenario!.id = 'mutated';

    const theme = scenarioTheme('stronghold-trial');
    theme.towers!.archer = 'mutated-model';
    const meta = scenarioMetaFor('stronghold-trial');
    meta.maps.push({ id: 'drowned-woods' });
    const rulesCopy = scenarioRules('stronghold-trial');
    rulesCopy.startingGold = 1;
    const contentCopy = scenarioContent('stronghold-trial');
    contentCopy.towers.archer.cost = 1;

    const second = configForScenario('stronghold-trial', { map: 'rocky-pass', mode: 'duel' });
    expect(second.rules.startingGold).toBe(80);
    expect(second.content.troops.soldier.health).toBe(6);
    expect(second.content.towers.archer.cost).toBe(25);
    expect(second.content.spirits.wisp.kit).toEqual(['archer', 'stronghold_watchtower', 'barracks']);
    expect(second.map.rows[0]).toBe(maps['rocky-pass'].rows[0]);
    expect(second.teams).toEqual([0, 1]);
    expect(second.scenario).toEqual({ id: 'stronghold-trial', version: 1 });
    expect(scenarioTheme('stronghold-trial').towers?.archer).toBe('square-watchtower');
    expect(scenarioMetaFor('stronghold-trial').maps).toEqual([
      { id: 'rocky-pass' },
      { id: 'courtyard-clash' },
      { id: 'shattered-quarry' },
      { id: 'floodplain-crossing' },
      { id: 'drowned-woods' },
      { id: 'three-crowns' },
      { id: 'four-crossroads' },
    ]);
    expect(gameRules.startingGold).toBe(60);
    expect(content.towers.archer.cost).toBe(20);
    expect(content.spirits.wisp.kit).toEqual(['archer', 'barracks']);
  });
});

describe('presentation theme separation', () => {
  it('returns presentation theme separately and keeps it out of Config, State and fingerprints', () => {
    expect(scenarioTheme('default')).toEqual({});
    expect(scenarioTheme('stronghold-trial')).toEqual({
      towers: {
        archer: 'square-watchtower',
        stronghold_watchtower: 'round-watchtower',
      },
    });

    const cfg = configForScenario('stronghold-trial', { map: 'rocky-pass', mode: 'duel' });
    expect('theme' in cfg).toBe(false);
    const match = runBots(cfg, 60 * 15);
    expect('theme' in match.state).toBe(false);
    expect(JSON.stringify(cfg)).not.toContain('square-watchtower');
    expect(JSON.stringify(match.state)).not.toContain('square-watchtower');

    const manifestNoTheme = parseScenarioManifest(minimalManifest({ id: 'theme-check' }));
    const manifestWithTheme = parseScenarioManifest(minimalManifest({
      id: 'theme-check',
      theme: { towers: { archer: 'square-watchtower' }, troops: { soldier: 'armored-knight' } },
    }));
    const cfgA = resolveScenarioConfig(manifestNoTheme, maps['rocky-pass'], 'duel');
    const cfgB = resolveScenarioConfig(manifestWithTheme, maps['rocky-pass'], 'duel');
    expect(JSON.stringify(cfgA)).toBe(JSON.stringify(cfgB));
    expect(fingerprint(runBots(cfgA, 60 * 15).state)).toBe(fingerprint(runBots(cfgB, 60 * 15).state));
  });
});

describe('strict manifest validation', () => {
  it.each([
    ['null manifest', null, 'must be an object'],
    ['bad version', minimalManifest({ version: 2 }), '.version must be 1'],
    ['missing version', (() => { const m = minimalManifest(); delete (m as Record<string, unknown>).version; return m; })(), '.version must be 1'],
    ['uppercase id', minimalManifest({ id: 'StrongholdTrial' }), '.id must be a scenario id'],
    ['underscore id', minimalManifest({ id: 'stronghold_trial' }), '.id must be a scenario id'],
    ['unknown field extends (no inheritance)', minimalManifest({ extends: 'default' }), 'unknown field or id "extends"'],
    ['unknown top-level field', minimalManifest({ author: 'someone' }), 'unknown field or id "author"'],
    ['empty name', minimalManifest({ name: '   ' }), '.name must be a non-empty string'],
    ['empty description', minimalManifest({ description: '' }), '.description must be a non-empty string'],
    ['empty maps', minimalManifest({ maps: [] }), '.maps must list at least one map'],
    ['duplicate map', minimalManifest({ maps: ['rocky-pass', { id: 'rocky-pass' }] }), 'duplicate map "rocky-pass"'],
    ['unknown mode in map', minimalManifest({ maps: [{ id: 'rocky-pass', modes: ['capture'] }] }), 'unknown game mode'],
    ['duplicate mode in map', minimalManifest({ maps: [{ id: 'rocky-pass', modes: ['duel', 'duel'] }] }), 'duplicate game mode "duel"'],
    ['duplicate content use', minimalManifest({ content: { ...minimalManifest().content, troops: { use: ['soldier', 'soldier'] } } }), 'duplicate id "soldier"'],
    ['override not listed in use', minimalManifest({ content: { ...minimalManifest().content, troops: { use: ['soldier'], overrides: { knight: { health: 40 } } } } }), 'is not listed in'],
    ['id collision between use and define', minimalManifest({
      content: {
        ...minimalManifest().content,
        towers: {
          use: ['archer', 'barracks'],
          define: { archer: { label: 'Dup', kind: 'shooter', cost: 20, range: 2500, fireTicks: 48, damage: 2 } },
        },
      },
    }), 'collides with'],
    ['changing kind in tower override', minimalManifest({
      content: {
        ...minimalManifest().content,
        towers: { use: ['archer', 'barracks'], overrides: { archer: { kind: 'spawner' } } },
      },
    }), 'unknown field or id "kind"'],
    ['out-of-bounds rule override', minimalManifest({ rules: { startingGold: 0 } }), '.rules.startingGold must be a whole number from 1 to 10000'],
    ['non-integer rule override', minimalManifest({ rules: { baseHealth: 12.5 } }), '.rules.baseHealth must be a whole number'],
    ['out-of-bounds refundPercent', minimalManifest({ rules: { refundPercent: 101 } }), '.rules.refundPercent must be a whole number from 1 to 100'],
    ['out-of-bounds troop speed', minimalManifest({
      content: { ...minimalManifest().content, troops: { use: ['soldier'], overrides: { soldier: { speed: 60000 } } } },
    }), 'speed must be a whole number from 10 to 10000'],
    ['unknown mechanic', minimalManifest({ mechanics: { weather: { wind: 5 } } }), 'unknown mechanic "weather"'],
    ['arbitrary script mechanic', minimalManifest({ mechanics: { script: 'return 1' } }), 'unknown mechanic "script"'],
    ['invalid objective mechanic kind', minimalManifest({ mechanics: { objective: { kind: 'king-of-the-hill' } } }), 'must be "elimination"'],
    ['invalid theme section', minimalManifest({ theme: { terrain: { ground: 'grass' } } }), 'unknown field or id "terrain"'],
    ['invalid theme model name', minimalManifest({ theme: { towers: { archer: 'Square Watchtower!' } } }), 'must be a model name'],
  ])('rejects invalid manifest: %s', (_label, raw, expectedError) => {
    expect(() => parseScenarioManifest(raw)).toThrow(expectedError);
  });

  it('rejects folder/id mismatch', () => {
    expect(() => parseScenarioManifest(minimalManifest({ id: 'other-pack' }), 'test-pack'))
      .toThrow('must match folder name "test-pack"');
  });

  it('rejects missing shared references, shared-library define collisions, tower kind mismatches and dangling theme refs on resolution', () => {
    // Missing shared ref
    const missingRef = parseScenarioManifest(minimalManifest({
      content: { ...minimalManifest().content, towers: { use: ['archer', 'laser_cannon'] } },
    }));
    expect(() => resolveScenario(missingRef)).toThrow('shared content id "laser_cannon" does not exist');

    // Define collides with shared library (even when omitted from `use`)
    const sharedCollision = parseScenarioManifest(minimalManifest({
      content: {
        ...minimalManifest().content,
        towers: {
          use: ['barracks'],
          define: { archer: { label: 'Shadow Archer', kind: 'shooter', cost: 20, range: 2500, fireTicks: 48, damage: 2 } },
        },
      },
    }));
    expect(() => resolveScenario(sharedCollision)).toThrow('collides with the shared content library');

    // Shooter override applied to spawner
    const wrongKind = parseScenarioManifest(minimalManifest({
      content: {
        ...minimalManifest().content,
        towers: { use: ['archer', 'barracks'], overrides: { barracks: { damage: 5 } } },
      },
    }));
    expect(() => resolveScenario(wrongKind)).toThrow('cannot set shooter field "damage" on spawner tower');

    // Theme references a tower not in this scenario
    const badTheme = parseScenarioManifest(minimalManifest({
      content: { ...minimalManifest().content, towers: { use: ['archer', 'barracks'] } },
      theme: { towers: { knight_hall: 'fortified-hall' } },
    }));
    expect(() => resolveScenario(badTheme)).toThrow('tower "knight_hall" is not part of this scenario\'s content');
  });

  it('reports map/mode mismatches, missing maps, missing default pack, and simulation problems via scenarioManifestProblems', () => {
    const missingMap = minimalManifest({ maps: ['missing-map'] });
    expect(scenarioManifestProblems(missingMap, 'test-pack', maps).join(' ')).toContain('map "missing-map" does not exist');

    const unsupportedMode = minimalManifest({ maps: [{ id: 'rocky-pass', modes: ['ffa'] }] });
    expect(scenarioManifestProblems(unsupportedMode, 'test-pack', maps).join(' ')).toContain('does not support mode "ffa"');

    // Starting tower on rocky-pass is "barracks": omitting it fails problems(resolvedConfig).
    const missingStartingTower = minimalManifest({
      content: {
        troops: { use: ['soldier', 'knight'] },
        towers: { use: ['archer', 'knight_hall'] },
        spirits: { use: ['wisp', 'mire'], overrides: { wisp: { kit: ['archer'] } } },
        terrain: { use: ['ground', 'rock'] },
        machines: { use: [] },
      },
    });
    expect(scenarioManifestProblems(missingStartingTower, 'test-pack', maps).join(' '))
      .toContain('there is no tower called "barracks"');

    // Missing default pack in catalog
    expect(scenarioProblemsIn({ 'stronghold-trial': scenarios['stronghold-trial'] }, maps).join(' '))
      .toContain('default scenario pack is missing');
  });
});
