import { describe, expect, it } from 'vitest';
import { createBot } from '../src/core/bot';
import { content, gameRules, matchPresets, modes, parseMatchSettings } from '../src/core/config';
import { configFor, defaultChoice, maps } from '../src/core/maps';
import { Match, fingerprint, runReplay } from '../src/core/match';
import type { Config, MatchPresetId, MatchSettings } from '../src/core/types';
import { problems } from '../src/core/validate';

function botMatch(config: Config) {
  const match = new Match(config);
  const bots = config.teams.map((_, p) => createBot(p, 12 + p));
  while (match.state.tick < 60 * 30 && match.state.winner === null) {
    match.step(bots.flatMap((bot) => bot(match.state, config)));
  }
  return match;
}

describe('match settings', () => {
  it('preserves the old config and default match results', () => {
    const before: Config = { map: maps[defaultChoice.map], rules: gameRules, content, teams: [...modes.duel.teams] };
    const after = configFor(defaultChoice);
    expect(after).toEqual(before);
    expect(fingerprint(botMatch(after).state)).toBe(fingerprint(botMatch(before).state));
  });

  it('resolves the preset first, then applies overrides without changing another match or defaults', () => {
    const settings: MatchSettings = { preset: 'quick-start', overrides: {
      rules: { startingGold: 90, baseHealth: 40 },
      troops: { soldier: { health: 18, damage: 3, speed: 2000, bounty: 5 } },
      towers: { archer: { cost: 25, damage: 4, range: 3000, fireTicks: 30 }, barracks: { cost: 50, spawnTicks: 120, garrison: 7 } },
    } };
    const custom = configFor(defaultChoice, settings);
    const standard = configFor(defaultChoice);
    expect(custom.rules).toMatchObject({ startingGold: 90, baseHealth: 40, goldPerIncome: 4 });
    expect(custom.content.troops.soldier).toMatchObject(settings.overrides!.troops!.soldier);
    expect(custom.content.towers.archer).toMatchObject(settings.overrides!.towers!.archer);
    expect(custom.content.towers.barracks).toMatchObject(settings.overrides!.towers!.barracks);
    expect(custom.content.towers.knight_hall).toEqual(standard.content.towers.knight_hall);
    expect(problems(custom)).toEqual([]);
    expect(standard.rules).toEqual(gameRules);
    expect(standard.content).toEqual(content);

    settings.overrides!.rules!.startingGold = 1;
    expect(custom.rules.startingGold).toBe(90);
    custom.content.troops.soldier.health = 1;
    custom.content.spirits.wisp.kit.push('knight_hall');
    custom.map.rows[0] = '#';
    custom.teams[0] = 10;
    expect(standard.content.troops.soldier.health).toBe(6);
    expect(content.troops.soldier.health).toBe(6);
    expect(standard.content.spirits.wisp.kit).toEqual(['archer', 'barracks']);
    expect(maps[defaultChoice.map].rows[0]).toBe(standard.map.rows[0]);
    expect(modes.duel.teams).toEqual([0, 1]);
    expect(configFor(defaultChoice, { preset: 'quick-start' }).rules.startingGold).toBe(120);
  });

  it('keeps settings and resolved content in a fixed order even if overrides arrive out of order', () => {
    const first = parseMatchSettings({ preset: 'default', overrides: { troops: { knight: { damage: 5, health: 40 }, soldier: { speed: 800 } }, rules: { baseHealth: 25, startingGold: 70 } } });
    const second = parseMatchSettings({ overrides: { rules: { startingGold: 70, baseHealth: 25 }, troops: { soldier: { speed: 800 }, knight: { health: 40, damage: 5 } } }, preset: 'default' });
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(JSON.stringify(configFor(defaultChoice, first))).toBe(JSON.stringify(configFor(defaultChoice, second)));
    expect(Object.keys(configFor(defaultChoice, first).content.troops)).toEqual(Object.keys(content.troops));
  });

  it('resolves every built-in preset to valid content', () => {
    for (const preset of Object.keys(matchPresets) as MatchPresetId[]) {
      expect(problems(configFor(defaultChoice, { preset }))).toEqual([]);
    }
  });

  it.each([
    [null, 'match settings'],
    [[], 'match settings'],
    [{}, 'Unknown match preset'],
    [{ preset: 'custom' }, 'Unknown match preset'],
    [{ preset: 'constructor' }, 'Unknown match preset'],
    [{ preset: 'default', map: 'rocky-pass' }, 'unknown field or id "map"'],
    [{ preset: 'default', overrides: null }, 'overrides must be an object'],
    [{ preset: 'default', overrides: { spirits: {} } }, 'unknown field or id "spirits"'],
    [{ preset: 'default', overrides: { rules: [] } }, 'overrides.rules must be an object'],
    [{ preset: 'default', overrides: { rules: { incomeTicks: 0 } } }, 'overrides.rules.incomeTicks'],
    [{ preset: 'default', overrides: { rules: { baseHealth: 2.5 } } }, 'overrides.rules.baseHealth'],
    [{ preset: 'default', overrides: { rules: { baseHealth: '40' } } }, 'overrides.rules.baseHealth'],
    [{ preset: 'default', overrides: { rules: { baseHealth: Infinity } } }, 'overrides.rules.baseHealth'],
    [{ preset: 'default', overrides: { rules: { refundPercent: 101 } } }, 'overrides.rules.refundPercent'],
    [{ preset: 'default', overrides: { troops: { wizard: { health: 1 } } } }, 'unknown field or id "wizard"'],
    [{ preset: 'default', overrides: { troops: { soldier: { speed: 1 } } } }, 'overrides.troops.soldier.speed'],
    [{ preset: 'default', overrides: { troops: { soldier: { speed: 60000 } } } }, 'overrides.troops.soldier.speed'],
    [{ preset: 'default', overrides: { towers: { archer: { kind: 'spawner' } } } }, 'unknown field or id "kind"'],
    [{ preset: 'default', overrides: { towers: { archer: { spawnTicks: 100 } } } }, 'unknown field or id "spawnTicks"'],
    [{ preset: 'default', overrides: { towers: { barracks: { damage: 2 } } } }, 'unknown field or id "damage"'],
    [{ preset: 'default', overrides: { towers: { barracks: { spawnTicks: 0 } } } }, 'overrides.towers.barracks.spawnTicks'],
    [JSON.parse('{"preset":"default","overrides":{"towers":{"__proto__":{"cost":1}}}}'), 'unknown field or id "__proto__"'],
    [JSON.parse('{"preset":"default","overrides":{"rules":{"toString":1}}}'), 'unknown field or id "toString"'],
  ])('rejects malformed settings (%j)', (value, message) => {
    expect(() => parseMatchSettings(value)).toThrow(message as string);
  });

  it('uses resolved balance in the match and replays the recorded configuration exactly', () => {
    const config = configFor(defaultChoice, { preset: 'quick-start', overrides: {
      rules: { baseHealth: 40, incomeTicks: 30, castleNoBuildRadius: 0, launchGapTicks: 5 },
      troops: { soldier: { health: 12, damage: 3 } },
      towers: { barracks: { spawnTicks: 120, garrison: 3 } },
    } });
    const match = new Match(config);
    expect(match.state.gold).toEqual([120, 120]);
    expect(match.state.baseHealth).toEqual([40, 40]);
    while (match.state.tick < 120) match.step();
    expect(match.state.gold).toEqual([136, 136]);
    expect(match.state.garrison[0].soldier).toBe(1);
    match.step([{ type: 'launch', player: 0, target: 1 }]);
    expect(match.state.troops[0]).toMatchObject({ id: 'soldier', hp: 12 });
    for (let i = 0; i < 100; i++) match.step();
    const report = JSON.parse(JSON.stringify(match.replay()));
    expect(report.version).toBe(5);
    expect(report.config).toEqual(config);
    expect(fingerprint(runReplay(report))).toBe(fingerprint(match.state));
  });
});
