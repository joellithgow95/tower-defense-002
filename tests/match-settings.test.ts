import { describe, expect, it } from 'vitest';
import { createBot } from '../src/core/bot';
import { content, gameRules, matchPresets, modes, parseMatchSettings } from '../src/core/config';
import { withMapSeed } from '../src/core/mapgen';
import { configFor, defaultChoice, maps } from '../src/core/maps';
import { Match, fingerprint, runReplay } from '../src/core/match';
import { hasBase } from '../src/core/sim';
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

  it('supports free base placement: instant economy & building on plant, spacing rules, timeout auto-plant, and bot replay', () => {
    const cfg = withMapSeed(configFor({ map: 'shattered-quarry', mode: 'duel' }, { preset: 'default', freeBasePlacement: true }), 42);
    expect(cfg.basePlacement).toBeDefined();
    expect(problems(cfg)).toEqual([]);

    const match = new Match(cfg);
    // Starting towers are refunded into starting gold (60 + 40 = 100) and no bases are planted yet.
    expect(match.state.towers).toEqual([]);
    expect(match.state.gold).toEqual([100, 100]);
    expect(hasBase(match.state, 0)).toBe(false);
    expect(hasBase(match.state, 1)).toBe(false);

    // Building before planting is refused with needs-base, and no passive income ticks while unplanted.
    expect(match.step([{ type: 'build', player: 0, tower: 'barracks', x: 2, y: 4 }])).toContainEqual(
      expect.objectContaining({ type: 'refused', reason: 'needs-base' }),
    );
    for (let i = 0; i < cfg.rules.incomeTicks * 2; i++) match.step();
    expect(match.state.gold).toEqual([100, 100]);

    // Player 0 plants their castle at (1, 4) -> economy and building begin immediately while Player 1 is still scouting!
    const placed0 = match.step([{ type: 'place-base', player: 0, x: 1, y: 4 }]);
    expect(placed0).toContainEqual({ type: 'base-placed', player: 0, cell: 4 * match.state.width + 1 });
    expect(hasBase(match.state, 0)).toBe(true);
    expect(hasBase(match.state, 1)).toBe(false);

    for (let i = 0; i < cfg.rules.incomeTicks; i++) match.step();
    expect(match.state.gold[0]).toBeGreaterThan(100);
    expect(match.state.gold[1]).toBe(100);

    // Player 0 can build immediately around their planted castle!
    const built = match.step([{ type: 'build', player: 0, tower: 'barracks', x: 2, y: 4 }]);
    expect(built).not.toContainEqual(expect.objectContaining({ type: 'refused' }));
    expect(match.state.towers).toHaveLength(1);

    // Timeout auto-plants Player 1 cleanly if they haven't planted yet.
    while (match.state.tick < cfg.basePlacement!.timeoutTicks) match.step();
    expect(hasBase(match.state, 1)).toBe(true);

    // Full bot match on Shattered Quarry with free base placement scouts, plants, plays, and replays identically!
    const botCfg = withMapSeed(configFor({ map: 'shattered-quarry', mode: 'duel' }, { preset: 'default', freeBasePlacement: true }), 99);
    const botGame = botMatch(botCfg);
    expect(hasBase(botGame.state, 0)).toBe(true);
    expect(hasBase(botGame.state, 1)).toBe(true);
    expect(botGame.state.towers.length).toBeGreaterThan(0);
    const replay = JSON.parse(JSON.stringify(botGame.replay()));
    expect(fingerprint(runReplay(replay))).toBe(fingerprint(botGame.state));
  });

  it('supports Flooding environment rule: warns, floods shallows into deep water, douses fires, damages riverbank towers, recedes, and replays identically', () => {
    expect(parseMatchSettings({ preset: 'default', flooding: true })).toEqual({ preset: 'default', flooding: true });
    expect(parseMatchSettings({ preset: 'default', flooding: false })).toEqual({ preset: 'default' });
    expect(() => parseMatchSettings({ preset: 'default', flooding: 'yes' })).toThrow('true or false');

    const cfg = withMapSeed(configFor({ map: 'floodplain-crossing', mode: 'duel' }, { preset: 'default', flooding: true }), 42);
    expect(cfg.flooding).toBeDefined();
    expect(problems(cfg)).toEqual([]);
    // Shorten timers for a fast full-cycle test and enable tower health + fire to verify flood interactions.
    cfg.flooding = { firstFloodTicks: 10, intervalTicks: 200, warnTicks: 5, durationTicks: 250, towerDamage: 4 };
    cfg.content.towers.archer.health = 10;

    const match = new Match(cfg);
    const kinds = Object.keys(cfg.content.terrain);
    const shallowsIdx = kinds.indexOf('shallows');
    const deepIdx = kinds.indexOf('deep');
    const firstShallow = match.state.terrain.findIndex((k) => k === shallowsIdx);
    expect(firstShallow).toBeGreaterThanOrEqual(0);

    // Put a burning archer tower on a shallow riverbank cell to test extinguishing + erosion damage.
    match.state.towers.push({
      uid: match.state.nextUid++,
      id: 'archer',
      player: 0,
      cell: firstShallow,
      demolish: 0,
      timer: 48,
      hp: 10,
      fire: { phase: 'burning', timer: 0, spreadTimer: 120, burnTimer: 60 },
    });

    // Advance to warning tick.
    let warned = false;
    for (let i = 0; i < 10; i++) {
      if (match.step().some((e) => e.type === 'flood' && e.phase === 'warn')) warned = true;
    }
    expect(warned).toBe(true);
    expect(match.state.flood?.phase).toBe('warn');
    expect(match.state.terrain[firstShallow]).toBe(shallowsIdx);

    // Advance through warning -> high tide floods shallows into deep water & extinguishes riverbank fire!
    let flooded = false;
    let extinguished = false;
    for (let i = 0; i < 5; i++) {
      const ev = match.step();
      if (ev.some((e) => e.type === 'flood' && e.phase === 'flooded')) flooded = true;
      if (ev.some((e) => e.type === 'fire' && e.kind === 'extinguished' && e.cell === firstShallow)) extinguished = true;
    }
    expect(flooded).toBe(true);
    expect(extinguished).toBe(true);
    expect(match.state.flood?.phase).toBe('flooded');
    expect(match.state.terrain[firstShallow]).toBe(deepIdx);

    // Advance through high tide -> submerged riverbank tower takes erosion damage, then water recedes back to shallows!
    let receded = false;
    for (let i = 0; i < 260; i++) {
      if (match.step().some((e) => e.type === 'flood' && e.phase === 'receded')) receded = true;
    }
    expect(receded).toBe(true);
    expect(match.state.flood).toBeUndefined();
    expect(match.state.terrain[firstShallow]).toBe(shallowsIdx);
    const survivor = match.state.towers.find((t) => t.cell === firstShallow);
    expect(survivor?.hp).toBeLessThan(10);

    // Full bot match on Floodplain Crossing with Flooding replays to the exact same fingerprint.
    const botCfg = withMapSeed(configFor({ map: 'floodplain-crossing', mode: 'duel' }, { preset: 'default', flooding: true }), 101);
    botCfg.flooding = { firstFloodTicks: 180, intervalTicks: 480, warnTicks: 60, durationTicks: 180, towerDamage: 4 };
    const botGame = botMatch(botCfg);
    const replay = JSON.parse(JSON.stringify(botGame.replay()));
    expect(fingerprint(runReplay(replay))).toBe(fingerprint(botGame.state));
  });

  it('supports modular gameplay feature flags (garrisons, embodiment, fire) in Custom matches', () => {
    const settings = parseMatchSettings({ preset: 'default', garrisons: true, embodiment: true, fire: true, flooding: true });
    expect(settings).toEqual({ preset: 'default', garrisons: true, embodiment: true, fire: true, flooding: true });

    const customCfg = withMapSeed(configFor({ map: 'floodplain-crossing', mode: 'duel' }, settings), 77);
    expect(problems(customCfg)).toEqual([]);
    expect(customCfg.garrisons?.localDefenders).toBe(true);
    expect(customCfg.embodiment?.ability).toBe('ignite');
    expect(customCfg.embodiment?.powers?.wisp?.kind).toBe('wildfire');
    expect(customCfg.embodiment?.powers?.mire?.kind).toBe('quake');
    expect(customCfg.fire).toBeDefined();
    expect(customCfg.content.towers.stone_tower?.material).toBe('stone');
    expect(customCfg.content.spirits.wisp.kit).toContain('stone_tower');
    expect(customCfg.content.spirits.mire.kit).toContain('stone_tower');

    // Turning fire off while keeping embodiment on omits ignite cleanly.
    const noFireCfg = configFor(defaultChoice, { preset: 'default', embodiment: true, fire: false });
    expect(problems(noFireCfg)).toEqual([]);
    expect(noFireCfg.embodiment).toBeDefined();
    expect(noFireCfg.embodiment?.ability).toBeUndefined();
    expect(noFireCfg.fire).toBeUndefined();

    // Full bot match with all custom features enabled replays identically.
    const game = botMatch(customCfg);
    const replay = JSON.parse(JSON.stringify(game.replay()));
    expect(fingerprint(runReplay(replay))).toBe(fingerprint(game.state));
  });
});
