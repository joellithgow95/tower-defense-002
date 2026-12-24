import { describe, expect, it } from 'vitest';
import { createBot } from '../src/core/bot';
import { content, gameRules, modes } from '../src/core/config';
import { blockedCells, cellCosts, distances } from '../src/core/grid';
import { configFor, defaultChoice, defaultConfig, maps } from '../src/core/maps';
import { Match, fingerprint, runReplay } from '../src/core/match';
import { SCENARIO_VERSION, parseScenarioManifest } from '../src/core/scenario';
import { configForScenario, isScenario, scenarioIds, scenarioProblems, scenarioTheme } from '../src/core/scenarios';
import { CELL, DOUSE_BURNING_TICKS, DOUSE_TELEGRAPH_TICKS, createMatch, garrisonRoom, step } from '../src/core/sim';
import type { Config, FireMechanicConfig, GameEvent, MapDef } from '../src/core/types';
import { problems } from '../src/core/validate';
import { Lockstep } from '../src/net/lockstep';
import type { ClientMessage, ServerMessage } from '../src/net/protocol';
import { RoomCore } from '../src/net/room';

const FAST_FIRE: FireMechanicConfig = {
  ignitionTick: 10,
  ignitionIntervalTicks: 10,
  telegraphTicks: 3,
  spreadTicks: 4,
  burnTickInterval: 2,
  burnDamage: 2,
};

function fireTestConfig(
  startingTowers: MapDef['startingTowers'],
  fire: FireMechanicConfig = FAST_FIRE,
  rows: string[] = [
    '...........',
    '...........',
    '1.........2',
    '...........',
    '...........',
  ],
): Config {
  const cfg = configForScenario('woodland-siege', { map: 'rocky-pass', mode: 'duel' });
  cfg.map = { name: 'Fire test', rows, startingTowers };
  cfg.rules = { ...cfg.rules, incomeTicks: 10_000, startingGold: 100 };
  cfg.fire = { ...fire };
  return cfg;
}

describe('fire mechanic: isolated wood building lifecycle', () => {
  it('telegraphs at ignitionTick, ignites after telegraphTicks, burns every burnTickInterval, and collapses with zero refund and zero bounty', () => {
    const cfg = fireTestConfig([{ player: 0, id: 'archer', x: 3, y: 1 }]);
    // archer has health 12; burnDamage 2 every 2 ticks -> 6 burn intervals (12 ticks after ignite).
    const s = createMatch(cfg);
    expect(s.towers[0].hp).toBe(12);
    expect(s.towers[0].fire).toBeUndefined();

    const log: { tick: number; event: GameEvent }[] = [];
    for (let i = 0; i < 30; i++) {
      for (const event of step(s, cfg)) {
        if (event.type === 'fire') log.push({ tick: s.tick, event });
      }
      if (s.tick === 9) {
        expect(s.towers[0].fire).toBeUndefined();
      } else if (s.tick === 10) {
        expect(s.towers[0].fire).toEqual({ phase: 'telegraph', timer: 3, spreadTimer: 0, burnTimer: 0 });
        expect(s.towers[0].hp).toBe(12);
      } else if (s.tick === 13) {
        expect(s.towers[0].fire).toEqual({ phase: 'burning', timer: 0, spreadTimer: 4, burnTimer: 2 });
        expect(s.towers[0].hp).toBe(12);
      } else if (s.tick === 15) {
        expect(s.towers[0].hp).toBe(10);
      } else if (s.tick === 17) {
        expect(s.towers[0].hp).toBe(8);
      } else if (s.tick === 23) {
        expect(s.towers[0].hp).toBe(2);
      } else if (s.tick === 25) {
        expect(s.towers).toEqual([]);
      }
    }

    const cell = 1 * s.width + 3;
    expect(log).toEqual([
      { tick: 10, event: { type: 'fire', kind: 'telegraph', uid: 1, cell, source: 'storm' } },
      { tick: 13, event: { type: 'fire', kind: 'ignite', uid: 1, cell } },
      { tick: 25, event: { type: 'fire', kind: 'destroyed', uid: 1, cell, player: 0 } },
    ]);
    // Environmental hazard: zero refund to owner, zero bounty to opponent.
    expect(s.gold).toEqual([100, 100]);
  });
});

describe('fire mechanic: orthogonal spread, stone firebreaks, and convergence', () => {
  it('spreads orthogonally on spreadTicks without cascading two hops in one tick and never spreads diagonally', () => {
    // Chain: (3,1) -> (4,1) -> (5,1), plus diagonal (4,2) relative to (3,1) — wait: (4,2) IS orthogonal to (4,1)!
    // Put diagonal tower at (2,2) so it is diagonal to (3,1) and NOT orthogonal to any tower in the chain.
    const cfg = fireTestConfig(
      [
        { player: 0, id: 'archer', x: 3, y: 1 }, // uid 1 (ignited first)
        { player: 0, id: 'archer', x: 4, y: 1 }, // uid 2 (east of uid 1)
        { player: 0, id: 'archer', x: 5, y: 1 }, // uid 3 (east of uid 2)
        { player: 0, id: 'archer', x: 2, y: 2 }, // uid 4 (diagonal to uid 1 only)
      ],
      { ignitionTick: 5, ignitionIntervalTicks: 100, telegraphTicks: 2, spreadTicks: 3, burnTickInterval: 20, burnDamage: 1 },
    );
    const s = createMatch(cfg);

    const spreadTicks = new Map<number, number>();
    for (let i = 0; i < 20; i++) {
      for (const e of step(s, cfg)) {
        if (e.type === 'fire' && e.kind === 'spread') spreadTicks.set(e.uid, s.tick);
      }
      // At tick 10 (ignite tick 7 + spreadTicks 3), uid 2 catches fire, but uid 3 must NOT ignite on the same tick.
      if (s.tick === 10) {
        expect(s.towers.find((t) => t.uid === 2)?.fire?.phase).toBe('burning');
        expect(s.towers.find((t) => t.uid === 3)?.fire).toBeUndefined();
      }
    }

    // uid 1 telegraphs at 5, ignites at 7; spreads to uid 2 at 10; uid 2 spreads to uid 3 at 13.
    expect(spreadTicks.get(2)).toBe(10);
    expect(spreadTicks.get(3)).toBe(13);
    // Diagonal neighbor uid 4 never catches fire from the chain.
    expect(spreadTicks.has(4)).toBe(false);
    expect(s.towers.find((t) => t.uid === 4)?.fire).toBeUndefined();
  });

  it('blocks fire spread across a stone firebreak tower', () => {
    const cfg = fireTestConfig(
      [
        { player: 0, id: 'archer', x: 3, y: 1 }, // uid 1: wood (ignites)
        { player: 0, id: 'woodland_stone_tower', x: 4, y: 1 }, // uid 2: stone firebreak
        { player: 0, id: 'archer', x: 5, y: 1 }, // uid 3: wood behind stone
      ],
      { ignitionTick: 5, ignitionIntervalTicks: 200, telegraphTicks: 2, spreadTicks: 3, burnTickInterval: 2, burnDamage: 2 },
    );
    const s = createMatch(cfg);
    // Advance until uid 1 burns completely down (ignite at 7, 6*2=12 ticks -> destroyed at 19).
    for (let i = 0; i < 30; i++) step(s, cfg);

    expect(s.towers.map((t) => t.uid)).toEqual([2, 3]);
    expect(s.towers.find((t) => t.uid === 2)).toMatchObject({ id: 'woodland_stone_tower', hp: 40 });
    expect(s.towers.find((t) => t.uid === 2)?.fire).toBeUndefined();
    expect(s.towers.find((t) => t.uid === 3)).toMatchObject({ id: 'archer', hp: 12 });
    expect(s.towers.find((t) => t.uid === 3)?.fire).toBeUndefined();
  });

  it('handles simultaneous spread convergence deterministically and ignites the shared neighbor once', () => {
    // Wood ring: uid 1 at (3,1) spreads simultaneously to (4,1) [uid 2] and (3,2) [uid 3],
    // which then both spread simultaneously to (4,2) [uid 4] on the exact same tick!
    const cfg = fireTestConfig(
      [
        { player: 0, id: 'archer', x: 3, y: 1 }, // uid 1
        { player: 0, id: 'archer', x: 4, y: 1 }, // uid 2 (east of 1)
        { player: 0, id: 'archer', x: 3, y: 2 }, // uid 3 (south of 1)
        { player: 0, id: 'archer', x: 4, y: 2 }, // uid 4 (south of 2 AND east of 3)
      ],
      { ignitionTick: 5, ignitionIntervalTicks: 200, telegraphTicks: 2, spreadTicks: 3, burnTickInterval: 20, burnDamage: 1 },
    );
    const s1 = createMatch(cfg);
    const s2 = createMatch(cfg);
    const spreadEvents: { tick: number; uid: number }[] = [];

    for (let i = 0; i < 20; i++) {
      for (const e of step(s1, cfg)) {
        if (e.type === 'fire' && e.kind === 'spread') spreadEvents.push({ tick: s1.tick, uid: e.uid });
      }
      step(s2, cfg);
    }

    // Tick 10: uid 1 spreads to uid 2 and uid 3 (in uid order). Tick 13: uid 2 & uid 3 converge on uid 4 once.
    expect(spreadEvents).toEqual([
      { tick: 10, uid: 2 },
      { tick: 10, uid: 3 },
      { tick: 13, uid: 4 },
    ]);
    expect(fingerprint(s1)).toBe(fingerprint(s2));
  });
});

describe('fire mechanic: route reopening and destroyed-building policy', () => {
  it('immediately reopens troop routes through a collapsed wooden maze wall', () => {
    // Vertical rock wall across x=5 except for a wooden gate at (5,2) and a long detour via y=0.
    const rows = [
      '...........',
      '.....#.....',
      '1....#....2',
      '.....#.....',
      '.....#.....',
    ];
    // Replace (5,2) rock with ground and place a wooden archer wall there.
    rows[2] = '1.........2';
    const cfg = fireTestConfig(
      [{ player: 0, id: 'archer', x: 5, y: 2 }],
      { ignitionTick: 2, ignitionIntervalTicks: 200, telegraphTicks: 2, spreadTicks: 100, burnTickInterval: 1, burnDamage: 4 },
      rows,
    );
    // archer has 12 HP -> telegraphs tick 2, ignites tick 4, burns 4 HP on ticks 5, 6, 7 -> collapses on tick 7.
    const s = createMatch(cfg);
    const base0 = s.bases[0];
    const base1 = s.bases[1];
    const breachCell = 2 * s.width + 5;

    const routeCost = () => {
      const blocked = blockedCells(s, cfg);
      const cost = cellCosts(s, cfg);
      const d = distances(s, base1, blocked, cost);
      return Math.min(...[base0 + 1, base0 - s.width, base0 + s.width].filter((n) => d[n] >= 0).map((n) => d[n] + cost[n]));
    };

    const blockedCost = routeCost();
    // Step to tick 6: wall still stands (hp = 4).
    for (let i = 0; i < 6; i++) step(s, cfg);
    expect(s.towers).toHaveLength(1);
    expect(routeCost()).toBe(blockedCost);

    // Put a player-0 soldier right next to the breach at (4,2) marching toward (4,1) along the detour;
    // when the wall collapses on tick 7 and the troop reaches the cell boundary, it must step through (5,2) straight to castle 2!
    const beforeBreach = 2 * s.width + 4;
    s.troops.push({ uid: 900, id: 'soldier', player: 0, target: 1, hp: 10, from: beforeBreach - 1, to: beforeBreach, progress: 59_500 });

    const events = step(s, cfg); // tick 7: wall collapses AND troop steps on the same tick!
    expect(events).toContainEqual({ type: 'fire', kind: 'destroyed', uid: 1, cell: breachCell, player: 0 });
    expect(s.towers).toEqual([]);
    expect(routeCost()).toBeLessThan(blockedCost);
    // Troop arrived at beforeBreach on tick 7 and immediately chose breachCell (5,2) instead of detouring up to (4,1)!
    expect(s.troops[0].from).toBe(beforeBreach);
    expect(s.troops[0].to).toBe(breachCell);
  });

  it('refuses selling a burning tower, trims excess garrison on collapse, and grants no refund if fire destroys a tower mid-demolish', () => {
    const cfg = fireTestConfig(
      [
        { player: 0, id: 'barracks', x: 2, y: 1 }, // uid 1: health 18, garrison 5
        { player: 0, id: 'barracks', x: 6, y: 1 }, // uid 2: health 18, garrison 5 (far away, won't catch spread)
      ],
      { ignitionTick: 2, ignitionIntervalTicks: 500, telegraphTicks: 2, spreadTicks: 500, burnTickInterval: 2, burnDamage: 6 },
    );
    cfg.rules.demolishTicks = 20; // Longer than burn duration.
    const s = createMatch(cfg);
    // Stand within spirit reach of uid 1 at (2, 1).
    s.spirits[0].x = 2 * CELL;
    s.spirits[0].y = 1 * CELL;
    s.garrison[0].soldier = 8; // 8 waiting troops across 2 barracks (room = 10).
    expect(garrisonRoom(s, cfg, 0, 'soldier')).toBe(10);

    // Tick 2: uid 1 telegraphs.
    step(s, cfg);
    step(s, cfg);
    expect(s.towers[0].fire?.phase).toBe('telegraph');

    // Selling is still allowed during telegraph, and starts demolish countdown while fire keeps ticking.
    step(s, cfg, [{ type: 'sell', player: 0, x: 2, y: 1 }]);
    expect(s.towers[0].demolish).toBe(19);
    // Step spirit away so it does not actively douse the tower while we verify collapse overrides demolish refund.
    s.spirits[0].x = 0;
    s.spirits[0].y = 2 * CELL;
    const goldBeforeCollapse = s.gold[0];

    // Advance until fire ignites and destroys uid 1 well before demolish completes.
    let destroyed = false;
    for (let i = 0; i < 14; i++) {
      for (const e of step(s, cfg)) {
        if (e.type === 'fire' && e.kind === 'destroyed' && e.uid === 1) destroyed = true;
      }
    }
    expect(destroyed).toBe(true);
    expect(s.towers.map((t) => t.uid)).toEqual([2]);
    // No refund was paid even though sell had been initiated before ignition.
    expect(s.gold[0]).toBe(goldBeforeCollapse);
    // Excess garrison trimmed from 8 down to remaining garrisonRoom (5).
    expect(garrisonRoom(s, cfg, 0, 'soldier')).toBe(5);
    expect(s.garrison[0].soldier).toBe(5);

    // Once a tower is actively burning, selling it is refused with 'burning'.
    const burnCfg = fireTestConfig(
      [{ player: 0, id: 'archer', x: 2, y: 1 }],
      { ignitionTick: 2, ignitionIntervalTicks: 500, telegraphTicks: 1, spreadTicks: 500, burnTickInterval: 10, burnDamage: 2 },
    );
    const sb = createMatch(burnCfg);
    step(sb, burnCfg);
    step(sb, burnCfg);
    step(sb, burnCfg);
    expect(sb.towers[0].fire?.phase).toBe('burning');
    sb.spirits[0].x = 2 * CELL;
    sb.spirits[0].y = 1 * CELL;
    const refused = step(sb, burnCfg, [{ type: 'sell', player: 0, x: 2, y: 1 }]);
    expect(refused).toContainEqual({ type: 'refused', action: { type: 'sell', player: 0, x: 2, y: 1 }, reason: 'burning' });
    expect(sb.towers[0].demolish).toBe(0);
  });

  it('lets a walking spirit within reach suppress and extinguish a telegraphing or burning friendly tower', () => {
    const cfg = fireTestConfig(
      [{ player: 0, id: 'archer', x: 3, y: 1 }],
      { ignitionTick: 2, ignitionIntervalTicks: 500, telegraphTicks: 5, spreadTicks: 3, burnTickInterval: 2, burnDamage: 4 },
    );
    // 1. Snuff out a telegraphing ember in DOUSE_TELEGRAPH_TICKS without letting it ignite.
    const s1 = createMatch(cfg);
    step(s1, cfg);
    step(s1, cfg);
    expect(s1.towers[0].fire?.phase).toBe('telegraph');
    s1.spirits[0].x = 3 * CELL;
    s1.spirits[0].y = 1 * CELL;
    let extinguished = false;
    for (let i = 0; i < DOUSE_TELEGRAPH_TICKS; i++) {
      for (const e of step(s1, cfg)) {
        if (e.type === 'fire' && e.kind === 'extinguished' && e.uid === 1) extinguished = true;
      }
    }
    expect(extinguished).toBe(true);
    expect(s1.towers[0].fire).toBeUndefined();
    expect(s1.towers[0].hp).toBe(12);

    // 2. Extinguish an actively burning tower in DOUSE_BURNING_TICKS while suppressing burn damage.
    const s2 = createMatch(cfg);
    for (let i = 0; i < 8; i++) step(s2, cfg);
    expect(s2.towers[0].fire?.phase).toBe('burning');
    const hpWhenDouseStarts = s2.towers[0].hp!;
    s2.spirits[0].x = 3 * CELL;
    s2.spirits[0].y = 1 * CELL;
    let extinguishedBurning = false;
    for (let i = 0; i < DOUSE_BURNING_TICKS; i++) {
      for (const e of step(s2, cfg)) {
        if (e.type === 'fire' && e.kind === 'extinguished' && e.uid === 1) extinguishedBurning = true;
      }
    }
    expect(extinguishedBurning).toBe(true);
    expect(s2.towers[0].fire).toBeUndefined();
    expect(s2.towers[0].hp).toBe(hpWhenDouseStarts);

    // 3. One firefighting stream at a time: standing between two adjacent burning towers only douses the closer one first!
    const cfgTwo = fireTestConfig(
      [
        { player: 0, id: 'archer', x: 3, y: 1 },
        { player: 0, id: 'archer', x: 4, y: 1 },
      ],
      { ignitionTick: 9999, ignitionIntervalTicks: 9999, telegraphTicks: 5, spreadTicks: 60, burnTickInterval: 20, burnDamage: 1 },
    );
    const sTwo = createMatch(cfgTwo);
    sTwo.towers[0].fire = { phase: 'burning', timer: 0, spreadTimer: 60, burnTimer: 20 };
    sTwo.towers[1].fire = { phase: 'burning', timer: 0, spreadTimer: 60, burnTimer: 20 };
    // Stand closer to tower 0 at (3,1) while still within reach of tower 1 at (4,1).
    sTwo.spirits[0].x = 3 * CELL;
    sTwo.spirits[0].y = 1 * CELL;
    for (let i = 0; i < 10; i++) step(sTwo, cfgTwo);
    expect(sTwo.towers[0].fire?.douse).toBeGreaterThan(0);
    expect(sTwo.towers[1].fire?.douse).toBeUndefined();

    // 4. Firestorm warns a scatter of red danger tiles first, with only a subset actually struck on impact.
    const stormCfg = fireTestConfig(
      [{ player: 0, id: 'archer', x: 3, y: 1 }],
      { ignitionTick: 2, ignitionIntervalTicks: 100, telegraphTicks: 3, spreadTicks: 50, burnTickInterval: 50, burnDamage: 1 },
    );
    const sStorm = createMatch(stormCfg);
    step(sStorm, stormCfg);
    const warnEvents = step(sStorm, stormCfg);
    const warn = warnEvents.find((e) => e.type === 'firestorm-warning');
    expect(warn).toBeDefined();
    expect(sStorm.fireStorm).toBeDefined();
    expect(sStorm.fireStorm!.warningCells.length).toBeGreaterThan(sStorm.fireStorm!.strikeCells.length);
    let impacted = false;
    for (let i = 0; i < 3; i++) {
      for (const e of step(sStorm, stormCfg)) {
        if (e.type === 'firestorm-impact') impacted = true;
      }
    }
    expect(impacted).toBe(true);
    expect(sStorm.fireStorm).toBeUndefined();
    // Struck open-ground cells burst into ground fires that burn troops crossing them and can be doused by walking spirits!
    expect(sStorm.groundFires?.length).toBeGreaterThan(0);
    const gfCell = sStorm.groundFires![0].cell;
    sStorm.troops.push({
      uid: sStorm.nextUid++,
      id: 'soldier',
      player: 1,
      target: 0,
      hp: 6,
      from: gfCell,
      to: gfCell,
      progress: 0,
    });
    const burnEvents: GameEvent[] = [];
    for (let i = 0; i < 25; i++) {
      burnEvents.push(...step(sStorm, stormCfg));
    }
    expect(burnEvents.some((e) => e.type === 'ground-fire-burn' && e.cell === gfCell)).toBe(true);
    // Once no burning tower is in reach, a walking spirit within reach extinguishes ground fire cleanly.
    delete sStorm.towers[0].fire;
    sStorm.spirits[0].x = (gfCell % sStorm.width) * CELL;
    sStorm.spirits[0].y = Math.floor(gfCell / sStorm.width) * CELL;
    for (let i = 0; i < 60; i++) step(sStorm, stormCfg);
    expect(sStorm.groundFires?.some((g) => g.cell === gfCell) ?? false).toBe(false);
  });

  it('lets garrison defenders first-respond to nearby fires and snap spawner guard flags onto burning friendly towers', () => {
    const cfg = fireTestConfig(
      [
        { player: 0, id: 'barracks', x: 2, y: 2 },
        { player: 0, id: 'archer', x: 7, y: 2 },
      ],
      { ignitionTick: 9999, ignitionIntervalTicks: 9999, telegraphTicks: 60, spreadTicks: 60, burnTickInterval: 60, burnDamage: 1 },
    );
    cfg.garrisons = {
      spawnOrigin: 'spawner',
      deploymentPolicy: 'manual',
      localDefenders: true,
      localCapacity: 2,
      guardRadius: 2000,
      meleeDamage: 2,
      meleeTicks: 30,
      consumeCapacityWhileDeployed: true,
    };
    const barracksDef = cfg.content.towers.barracks;
    if (barracksDef.kind === 'spawner') barracksDef.spawnTicks = 10;
    const s = createMatch(cfg);
    // Keep walking spirit far away in cursor mode so only garrison troops can fight fires.
    s.spirits[0].mode = 'cursor';
    // Train 2 defenders at the barracks.
    for (let i = 0; i < 40; i++) {
      step(s, cfg);
      if (s.troops.length >= 2) break;
    }
    expect(s.troops.length).toBeGreaterThanOrEqual(2);

    // Ignite the distant archer at (7,2) — outside auto-response range (5 cells away from barracks).
    const archer = s.towers.find((t) => t.id === 'archer')!;
    archer.fire = { phase: 'burning', timer: 0, spreadTimer: 60, burnTimer: 60 };

    // Clicking directly on the burning friendly archer snaps the guard flag to an adjacent walkable tile!
    const rallyEvents = step(s, cfg, [{ type: 'spawner-rally', player: 0, x: 2, y: 2, destX: 7, destY: 2 }]);
    expect(rallyEvents).toContainEqual(expect.objectContaining({ type: 'spawner-rally', player: 0, uid: 1 }));
    const barracks = s.towers.find((t) => t.id === 'barracks')!;
    expect(barracks.rallyCell).toBeDefined();
    expect(barracks.rallyCell).not.toBe(archer.cell);

    // Garrison defenders march over and extinguish the burning archer without spirit help.
    let extinguished = false;
    for (let i = 0; i < 400 && !extinguished; i++) {
      for (const e of step(s, cfg)) {
        if (e.type === 'fire' && e.kind === 'extinguished' && e.uid === archer.uid) extinguished = true;
      }
    }
    expect(extinguished).toBe(true);
    expect(archer.fire).toBeUndefined();
  });

  it('handles burning towers owned by a knocked-out player cleanly without crashing', () => {
    const cfg = fireTestConfig(
      [{ player: 0, id: 'archer', x: 3, y: 1 }],
      { ignitionTick: 2, ignitionIntervalTicks: 50, telegraphTicks: 1, spreadTicks: 5, burnTickInterval: 1, burnDamage: 6 },
    );
    const s = createMatch(cfg);
    step(s, cfg);
    step(s, cfg); // telegraph
    step(s, cfg); // ignite
    // Player 0 falls while their wooden tower is burning.
    s.baseHealth[0] = 0;
    // Step directly (with a 3rd player standing so match does not end immediately).
    cfg.teams = [0, 1, 2];
    s.teams = [0, 1, 2];
    s.baseHealth = [0, 20, 20];
    s.bases.push(0);
    s.gold.push(100);
    s.garrison.push({ soldier: 0, knight: 0 });
    s.departures.push([]);
    s.departTimer.push(0);
    s.spirits.push({ ...s.spirits[0] });

    const events = [...step(s, cfg), ...step(s, cfg)];
    expect(events).toContainEqual({ type: 'fire', kind: 'destroyed', uid: 1, cell: 1 * s.width + 3, player: 0 });
    expect(s.towers).toEqual([]);
  });
});

describe('woodland-siege scenario pack, validation, replay and online sync', () => {
  it('discovers and validates woodland-siege with zero errors and keeps theme separate', () => {
    expect(scenarioIds).toContain('woodland-siege');
    expect(isScenario('woodland-siege')).toBe(true);
    expect(scenarioProblems()).toEqual([]);

    const cfg = configForScenario('woodland-siege', { map: 'rocky-pass', mode: 'duel' });
    expect(problems(cfg)).toEqual([]);
    expect(cfg.scenario).toEqual({ id: 'woodland-siege', version: 1 });
    expect(cfg.fire).toEqual({
      ignitionTick: 600,
      ignitionIntervalTicks: 600,
      telegraphTicks: 180,
      spreadTicks: 120,
      burnTickInterval: 60,
      burnDamage: 2,
    });
    expect(cfg.content.towers.archer).toMatchObject({ material: 'wood', health: 12 });
    expect(cfg.content.towers.barracks).toMatchObject({ material: 'wood', health: 18 });
    expect(cfg.content.towers.knight_hall).toMatchObject({ material: 'wood', health: 24 });
    expect(cfg.content.towers.woodland_stone_tower).toMatchObject({ material: 'stone', health: 40, cost: 35 });
    expect(scenarioTheme('woodland-siege')).toEqual({ towers: { woodland_stone_tower: 'square-watchtower' } });
    expect('theme' in cfg).toBe(false);
  });

  it('rejects malformed fire mechanic configs, invalid materials, and wood towers missing health', () => {
    const baseManifest = {
      version: SCENARIO_VERSION,
      id: 'bad-fire',
      name: 'Bad Fire',
      description: 'Validation test.',
      maps: [{ id: 'rocky-pass', modes: ['duel'] }],
      content: {
        troops: { use: ['soldier', 'knight'] },
        towers: { use: ['archer', 'barracks', 'knight_hall'] },
        spirits: { use: ['wisp', 'mire'] },
        terrain: { use: ['ground', 'rock'] },
        machines: { use: [] },
      },
    };

    expect(() => parseScenarioManifest({ ...baseManifest, mechanics: { fire: { ...FAST_FIRE, spreadTicks: 0 } } }))
      .toThrow('fire.spreadTicks must be a whole number from 1 to 36000');
    expect(() => parseScenarioManifest({ ...baseManifest, mechanics: { fire: { ...FAST_FIRE, burnDamage: 1.5 } } }))
      .toThrow('fire.burnDamage must be a whole number');
    expect(() => parseScenarioManifest({
      ...baseManifest,
      content: { ...baseManifest.content, towers: { use: ['archer', 'barracks'], overrides: { archer: { material: 'steel' } } } },
    })).toThrow('must be "wood" or "stone"');

    // validate.ts problems() catches wood tower without health when fire is active, and invalid material/health.
    const cfg = configForScenario('woodland-siege', { map: 'rocky-pass', mode: 'duel' });
    delete cfg.content.towers.archer.health;
    expect(problems(cfg).join(' ')).toContain('wood buildings need a whole-number "health" above 0');
    cfg.content.towers.archer.health = 0;
    expect(problems(cfg).join(' ')).toContain('"health" must be a whole number above 0');
    cfg.content.towers.archer.health = 12;
    cfg.fire!.burnDamage = 0;
    expect(problems(cfg).join(' ')).toContain('fire mechanic: "burnDamage" must be a whole number above 0');
  });

  it('runs a deterministic woodland-siege bot match with fire events and replays to the exact fingerprint', () => {
    const cfg = configForScenario('woodland-siege', { map: 'rocky-pass', mode: 'duel' });
    const match = new Match(cfg);
    const bots = [createBot(0, 101), createBot(1, 202)];
    let telegraphs = 0, ignites = 0, destroyed = 0;

    while (match.state.tick < 60 * 60 && match.state.winner === null) {
      for (const e of match.step(bots.flatMap((b) => b(match.state, cfg)))) {
        if (e.type !== 'fire') continue;
        if (e.kind === 'telegraph') telegraphs++;
        if (e.kind === 'ignite') ignites++;
        if (e.kind === 'destroyed') destroyed++;
      }
    }

    expect(telegraphs).toBeGreaterThan(0);
    expect(ignites).toBeGreaterThan(0);
    expect(destroyed).toBeGreaterThan(0);

    const replay = JSON.parse(JSON.stringify(match.replay()));
    expect(replay.version).toBe(5);
    expect(replay.config.scenario).toEqual({ id: 'woodland-siege', version: 1 });
    expect(replay.config.fire).toEqual(cfg.fire);
    expect(fingerprint(runReplay(replay))).toBe(fingerprint(match.state));
  });

  it('synchronizes woodland-siege across RoomCore and Lockstep without desync (including reconnect and spectator)', () => {
    let seed = 42;
    const rng = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const room = new RoomCore(rng);

    class FakeBrowser {
      inbox: ServerMessage[] = [];
      game: Lockstep | null = null;
      desync = false;
      constructor(readonly id: string) {}
      connect() { room.join(this.id, this.id, 'test', (m) => this.inbox.push(structuredClone(m))); }
      send(m: ClientMessage) { room.receive(this.id, structuredClone(m)); }
      catchUp() {
        for (const m of this.inbox.splice(0)) {
          if (m.t === 'start') this.game = new Lockstep(m, configForScenario(m.scenario, m, m.settings));
          if (m.t === 'turn') this.game?.receive(m);
          if (m.t === 'desync') this.desync = true;
        }
        for (let r = this.game?.step(); r; r = this.game!.step()) {
          if (r.report) this.send({ t: 'fingerprint', ...r.report });
        }
      }
    }

    const [a, b, spectator] = ['a', 'b', 'c'].map((id) => new FakeBrowser(id));
    a.connect();
    b.connect();
    a.send({ t: 'setup', scenario: 'woodland-siege', map: 'rocky-pass', mode: 'duel' });
    a.send({ t: 'start' });

    // Run 400 turns (~1600 ticks, past multiple fire ignitions and collapses).
    for (let turn = 0; turn < 400; turn++) {
      if (turn === 10) {
        a.send({ t: 'action', action: { type: 'spirit-mode', player: 0, mode: 'cursor' } });
        a.send({ t: 'action', action: { type: 'build', player: 0, tower: 'woodland_stone_tower', x: 3, y: 4 } });
      }
      if (turn === 25) {
        b.send({ t: 'action', action: { type: 'spirit-mode', player: 1, mode: 'cursor' } });
        b.send({ t: 'action', action: { type: 'build', player: 1, tower: 'archer', x: 18, y: 7 } });
      }
      room.turn();
      a.catchUp();
      if (turn < 220 || turn > 260) b.catchUp();
      if (turn === 220) { room.leave('b'); b.inbox = []; b.game = null; }
      if (turn === 260) b.connect();
      if (turn === 300) spectator.connect();
      if (turn >= 300) spectator.catchUp();
    }
    for (const browser of [a, b, spectator]) browser.catchUp();

    expect(a.game!.match.state.tick).toBeGreaterThan(1000);
    expect(fingerprint(b.game!.match.state)).toBe(fingerprint(a.game!.match.state));
    expect(fingerprint(spectator.game!.match.state)).toBe(fingerprint(a.game!.match.state));
    expect(a.desync || b.desync || spectator.desync).toBe(false);
  });
});

describe('zero impact on default scenario and legacy replays', () => {
  it('adds no extra keys to default Config, State, or Tower and preserves combat fingerprint 00abcb25', () => {
    const legacy: Config = { map: maps[defaultChoice.map], rules: gameRules, content, teams: [...modes.duel.teams] };
    const defaultCfg = configFor(defaultChoice);
    const defaultScenarioCfg = configForScenario('default', defaultChoice);
    expect(defaultCfg).toEqual(legacy);
    expect(defaultScenarioCfg).toEqual(legacy);
    expect('fire' in defaultCfg).toBe(false);
    expect('fire' in defaultScenarioCfg).toBe(false);

    const s = createMatch(defaultScenarioCfg);
    for (const tower of s.towers) {
      expect(Object.keys(tower)).toEqual(['uid', 'id', 'player', 'cell', 'demolish', 'timer']);
      expect('hp' in tower).toBe(false);
      expect('fire' in tower).toBe(false);
    }

    const combatCfg = structuredClone(defaultConfig);
    combatCfg.map = {
      name: 'Combat replay',
      rows: ['...........', '...........', '1.........2', '...........', '...........'],
      startingTowers: [{ player: 0, id: 'archer', x: 4, y: 1 }, { player: 1, id: 'barracks', x: 9, y: 1 }],
    };
    const match = new Match(combatCfg);
    let shots = 0, deaths = 0;
    while (match.state.tick < 1200) {
      const events = match.step(match.state.tick > 0 && match.state.tick % 240 === 0 ? [{ type: 'launch', player: 1, target: 0 }] : []);
      shots += events.filter((e) => e.type === 'shot').length;
      deaths += events.filter((e) => e.type === 'death').length;
    }
    expect([shots, deaths, fingerprint(match.state)]).toEqual([14, 3, '00abcb25']);
  });
});
