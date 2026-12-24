import { describe, expect, it } from 'vitest';
import { createBot } from '../src/core/bot';
import { content, gameRules, modes } from '../src/core/config';
import { blockedCells, cellCosts, distances } from '../src/core/grid';
import { configFor, defaultChoice, defaultConfig, maps } from '../src/core/maps';
import { Match, fingerprint, runReplay } from '../src/core/match';
import { SCENARIO_VERSION, parseScenarioManifest } from '../src/core/scenario';
import { configForScenario, isScenario, scenarioIds, scenarioProblems } from '../src/core/scenarios';
import {
  CELL,
  adjacent,
  createMatch,
  spawnerDefenderCount,
  spawnerExitCell,
  spawnerLocalCap,
  step,
  troopHealth,
  troopPosition,
} from '../src/core/sim';
import type { Action, Config, EmbodimentMechanicConfig, GarrisonMechanicConfig, GameEvent, MapDef, TowerDef } from '../src/core/types';
import { problems } from '../src/core/validate';
import { Lockstep } from '../src/net/lockstep';
import type { ClientMessage, ServerMessage } from '../src/net/protocol';
import { RoomCore } from '../src/net/room';

const BASE_GARRISONS: GarrisonMechanicConfig = {
  spawnOrigin: 'spawner',
  deploymentPolicy: 'manual',
  localDefenders: true,
  localCapacity: 3,
  guardRadius: 2500,
  meleeDamage: 2,
  meleeTicks: 10,
  consumeCapacityWhileDeployed: true,
};

function patchSpawner(cfg: Config, id: string, patch: Partial<Extract<TowerDef, { kind: 'spawner' }>>) {
  const cur = cfg.content.towers[id];
  if (cur.kind !== 'spawner') throw new Error(`Expected spawner ${id}`);
  cfg.content.towers[id] = { ...cur, ...patch };
}

function patchShooter(cfg: Config, id: string, patch: Partial<Extract<TowerDef, { kind: 'shooter' }>>) {
  const cur = cfg.content.towers[id];
  if (cur.kind !== 'shooter') throw new Error(`Expected shooter ${id}`);
  cfg.content.towers[id] = { ...cur, ...patch };
}

function garrisonTestConfig(
  startingTowers: MapDef['startingTowers'],
  garrisons: Partial<GarrisonMechanicConfig> = {},
  rows: string[] = [
    '...........',
    '...........',
    '1.........2',
    '...........',
    '...........',
  ],
  teams: number[] = [0, 1],
): Config {
  const cfg = structuredClone(defaultConfig);
  cfg.map = { name: 'Garrison test', rows, startingTowers };
  cfg.teams = [...teams];
  cfg.rules = { ...cfg.rules, incomeTicks: 10_000, startingGold: 100, launchGapTicks: 2 };
  patchSpawner(cfg, 'barracks', { spawnTicks: 10, garrison: 5 });
  cfg.garrisons = { ...BASE_GARRISONS, ...garrisons };
  return cfg;
}

describe('spawnerExitCell deterministic exit selection', () => {
  it('picks lowest route cost to target, breaks ties by lowest cell index, and returns null when boxed in', () => {
    // Spawner at (5,2) = cell 27 on 11-wide board. Castle 2 at (10,2) = cell 32.
    const openCfg = garrisonTestConfig([{ player: 0, id: 'barracks', x: 5, y: 2 }]);
    const sOpen = createMatch(openCfg);
    const blockedOpen = blockedCells(sOpen, openCfg);
    const costOpen = cellCosts(sOpen, openCfg);
    const toEnemy = distances(sOpen, sOpen.bases[1], blockedOpen, costOpen);
    // East cell (6,2) = 28 is strictly closest to castle 2.
    expect(spawnerExitCell(sOpen, openCfg, 2 * 11 + 5, blockedOpen, toEnemy)).toBe(2 * 11 + 6);
    // Without toTarget, picks first orthogonal neighbor in N, E, S, W order -> North (5,1) = 16.
    expect(spawnerExitCell(sOpen, openCfg, 2 * 11 + 5, blockedOpen)).toBe(1 * 11 + 5);

    // Block east neighbor (6,2) with rock: North (5,1)=16 and South (5,3)=38 have equal route cost; lowest cell index 16 wins.
    const tieCfg = garrisonTestConfig(
      [{ player: 0, id: 'barracks', x: 5, y: 2 }],
      {},
      [
        '...........',
        '...........',
        '1.....#...2',
        '...........',
        '...........',
      ],
    );
    const sTie = createMatch(tieCfg);
    const blockedTie = blockedCells(sTie, tieCfg);
    const costTie = cellCosts(sTie, tieCfg);
    const toEnemyTie = distances(sTie, sTie.bases[1], blockedTie, costTie);
    expect(toEnemyTie[1 * 11 + 5]).toBe(toEnemyTie[3 * 11 + 5]);
    expect(spawnerExitCell(sTie, tieCfg, 2 * 11 + 5, blockedTie, toEnemyTie)).toBe(1 * 11 + 5);

    // Box spawner completely in with rocks on all 4 orthogonal sides -> null.
    const boxedCfg = garrisonTestConfig(
      [{ player: 0, id: 'barracks', x: 5, y: 2 }],
      {},
      [
        '...........',
        '.....#.....',
        '1...#.#...2',
        '.....#.....',
        '...........',
      ],
    );
    const sBoxed = createMatch(boxedCfg);
    const blockedBoxed = blockedCells(sBoxed, boxedCfg);
    expect(spawnerExitCell(sBoxed, boxedCfg, 2 * 11 + 5, blockedBoxed)).toBeNull();
  });
});

describe('independent experiment A: spawnOrigin spawner without localDefenders', () => {
  it('launches troops round-robin from standing spawners instead of the castle and omits defender keys', () => {
    const cfg = garrisonTestConfig(
      [
        { player: 0, id: 'barracks', x: 3, y: 1 }, // uid 1 -> cell 14, east exit 15
        { player: 0, id: 'barracks', x: 3, y: 3 }, // uid 2 -> cell 36, east exit 37
      ],
      { spawnOrigin: 'spawner', deploymentPolicy: 'manual', localDefenders: false },
    );
    const s = createMatch(cfg);
    // Let each barracks train 2 soldiers into castle garrison (20 ticks -> 4 soldiers).
    for (let i = 0; i < 20; i++) step(s, cfg);
    expect(s.garrison[0].soldier).toBe(4);
    expect(s.troops).toEqual([]);

    const spawnedFrom: number[] = [];
    let seen = 0;
    step(s, cfg, [{ type: 'launch', player: 0, target: 1 }]);
    for (let i = 0; i < 12; i++) {
      while (seen < s.troops.length) {
        const t = s.troops[seen++];
        spawnedFrom.push(t.from);
        // No local-defender fields when localDefenders is false!
        expect(Object.keys(t)).toEqual(['uid', 'id', 'player', 'target', 'hp', 'from', 'to', 'progress']);
      }
      step(s, cfg);
    }
    while (seen < s.troops.length) spawnedFrom.push(s.troops[seen++].from);

    // Barracks 1 at (3,1) -> tied min-cost exits (4,1)=15 and (3,2)=25 -> lowest cell index 15.
    // Barracks 2 at (3,3) -> tied min-cost exits (3,2)=25 and (4,3)=37 -> lowest cell index 25.
    expect(spawnedFrom).toEqual([1 * 11 + 4, 2 * 11 + 3, 1 * 11 + 4, 2 * 11 + 3]);
    expect(spawnedFrom.every((cell) => cell !== s.bases[0])).toBe(true);
  });

  it('falls back to another open spawner when one is boxed in, waits cleanly when all are blocked, and falls back to castle when none stand', () => {
    // 1. One boxed-in barracks (5,2) + one open barracks (3,1) -> all launches emerge from the open barracks.
    const partialCfg = garrisonTestConfig(
      [
        { player: 0, id: 'barracks', x: 5, y: 2 }, // uid 1: boxed in
        { player: 0, id: 'barracks', x: 3, y: 1 }, // uid 2: open
      ],
      { spawnOrigin: 'spawner', deploymentPolicy: 'manual', localDefenders: false },
      [
        '...........',
        '.....#.....',
        '1...#.#...2',
        '.....#.....',
        '...........',
      ],
    );
    const s1 = createMatch(partialCfg);
    s1.garrison[0].soldier = 2;
    step(s1, partialCfg, [{ type: 'launch', player: 0, target: 1 }]);
    for (let i = 0; i < 6; i++) step(s1, partialCfg);
    expect(s1.troops).toHaveLength(2);
    expect(s1.troops.every((t) => adjacent(s1, 1 * 11 + 3, t.from))).toBe(true);

    // 2. All spawners boxed in (walled by rocks on 3 sides + player tower on 4th) -> stays queued, never spawns in wall, emerges once tower is sold!
    const allBoxedCfg = garrisonTestConfig(
      [
        { player: 0, id: 'barracks', x: 5, y: 2 }, // uid 1
        { player: 0, id: 'archer', x: 6, y: 2 }, // uid 2 blocking the only open exit (6,2)
      ],
      { spawnOrigin: 'spawner', deploymentPolicy: 'manual', localDefenders: false },
      [
        '...........',
        '.....#.....',
        '1...#.....2',
        '.....#.....',
        '...........',
      ],
    );
    allBoxedCfg.rules.demolishTicks = 3;
    const s2 = createMatch(allBoxedCfg);
    s2.garrison[0].soldier = 1;
    step(s2, allBoxedCfg, [{ type: 'launch', player: 0, target: 1 }]);
    for (let i = 0; i < 5; i++) step(s2, allBoxedCfg);
    // Still safely queued in departures, zero troops spawned inside walls.
    expect(s2.troops).toHaveLength(0);
    expect(s2.departures[0]).toHaveLength(1);

    // Sell the blocking archer at (6,2) from within walking reach: once demolished (3 ticks), the queued soldier emerges at (6,2)!
    s2.spirits[0].x = 6 * CELL;
    s2.spirits[0].y = 2 * CELL;
    step(s2, allBoxedCfg, [{ type: 'sell', player: 0, x: 6, y: 2 }]);
    for (let i = 0; i < 4; i++) step(s2, allBoxedCfg);
    expect(s2.departures[0]).toHaveLength(0);
    expect(s2.troops).toHaveLength(1);
    expect(s2.troops[0].from).toBe(2 * 11 + 6);

    // 3. No standing spawner left after training -> falls back cleanly to castle.
    const fallbackCfg = garrisonTestConfig(
      [],
      { spawnOrigin: 'spawner', deploymentPolicy: 'manual', localDefenders: false },
    );
    const s3 = createMatch(fallbackCfg);
    s3.garrison[0].soldier = 1;
    step(s3, fallbackCfg, [{ type: 'launch', player: 0, target: 1 }]);
    expect(s3.troops).toHaveLength(1);
    expect(s3.troops[0].from).toBe(s3.bases[0]);
  });
});

describe('independent experiment: deploymentPolicy auto without localDefenders', () => {
  it('auto-dispatches trained troops from castle or spawner without manual launch', () => {
    // Auto-deploy from castle
    const castleAutoCfg = garrisonTestConfig(
      [{ player: 0, id: 'barracks', x: 3, y: 1 }],
      { spawnOrigin: 'castle', deploymentPolicy: 'auto', localDefenders: false },
    );
    const sc = createMatch(castleAutoCfg);
    for (let i = 0; i < 10; i++) step(sc, castleAutoCfg);
    expect(sc.garrison[0].soldier).toBe(0);
    expect(sc.troops).toHaveLength(1);
    expect(sc.troops[0].from).toBe(sc.bases[0]);
    expect(sc.troops[0].target).toBe(1);

    // Auto-deploy from spawner
    const spawnerAutoCfg = garrisonTestConfig(
      [{ player: 0, id: 'barracks', x: 3, y: 1 }],
      { spawnOrigin: 'spawner', deploymentPolicy: 'auto', localDefenders: false },
    );
    const ss = createMatch(spawnerAutoCfg);
    for (let i = 0; i < 10; i++) step(ss, spawnerAutoCfg);
    expect(ss.garrison[0].soldier).toBe(0);
    expect(ss.troops).toHaveLength(1);
    expect(ss.troops[0].from).toBe(1 * 11 + 4); // East exit of (3,1) toward castle 2
    expect(ss.troops[0].target).toBe(1);
  });
});

describe('local defenders: capacity cap, blocked exits, and replenishment policy', () => {
  it('caps defenders at localCapacity, replenishes on death, and respects consumeCapacityWhileDeployed', () => {
    const cfgConsume = garrisonTestConfig(
      [{ player: 0, id: 'barracks', x: 3, y: 2 }],
      { localDefenders: true, localCapacity: 3, consumeCapacityWhileDeployed: true },
    );
    const s = createMatch(cfgConsume);
    expect(spawnerLocalCap(cfgConsume, 'barracks')).toBe(3);

    // Run 60 ticks (6 spawn cycles): must stop cleanly at 3 local defenders and 0 castle garrison.
    for (let i = 0; i < 60; i++) step(s, cfgConsume);
    expect(s.garrison[0].soldier).toBe(0);
    expect(s.troops).toHaveLength(3);
    expect(spawnerDefenderCount(s, cfgConsume, 1)).toBe(3);
    for (const t of s.troops) {
      expect(t.role).toBe('defend');
      expect(t.homeTowerUid).toBe(1);
      expect(t.stationCell).toBeDefined();
      expect(adjacent(s, 2 * 11 + 3, t.stationCell!)).toBe(true);
      expect(t.from).toBe(t.stationCell);
      expect(t.to).toBe(t.stationCell);
      expect(t.progress).toBe(0);
    }

    // Launching mobilizes all 3 defenders to march; because consumeCapacityWhileDeployed is true, spawner does NOT train replacements!
    const launchEvents = step(s, cfgConsume, [{ type: 'launch', player: 0, target: 1 }]);
    expect(launchEvents).toContainEqual({ type: 'launched', player: 0, target: 1, count: 3 });
    expect(s.troops.every((t) => t.role === 'march' && t.homeTowerUid === 1)).toBe(true);
    for (let i = 0; i < 25; i++) step(s, cfgConsume);
    expect(s.troops).toHaveLength(3);
    expect(spawnerDefenderCount(s, cfgConsume, 1)).toBe(3);

    // Kill one mobilized soldier -> spawner replenishes 1 new defender within a spawn cycle.
    s.troops.pop();
    expect(spawnerDefenderCount(s, cfgConsume, 1)).toBe(2);
    for (let i = 0; i < 15; i++) step(s, cfgConsume);
    expect(s.troops).toHaveLength(3);
    expect(s.troops.filter((t) => t.role === 'defend')).toHaveLength(1);

    // Now test consumeCapacityWhileDeployed: false -> mobilizing immediately frees capacity for replacements!
    const cfgReplenish = garrisonTestConfig(
      [{ player: 0, id: 'barracks', x: 3, y: 2 }],
      { localDefenders: true, localCapacity: 2, consumeCapacityWhileDeployed: false },
    );
    const sFree = createMatch(cfgReplenish);
    for (let i = 0; i < 25; i++) step(sFree, cfgReplenish);
    expect(sFree.troops).toHaveLength(2);
    step(sFree, cfgReplenish, [{ type: 'launch', player: 0, target: 1 }]);
    expect(spawnerDefenderCount(sFree, cfgReplenish, 1)).toBe(0);
    for (let i = 0; i < 20; i++) step(sFree, cfgReplenish);
    expect(sFree.troops.filter((t) => t.role === 'march')).toHaveLength(2);
    expect(sFree.troops.filter((t) => t.role === 'defend')).toHaveLength(2);
  });

  it('does not crash or spawn into walls when a local-defender spawner is boxed in, and spawns once an exit opens', () => {
    const cfg = garrisonTestConfig(
      [
        { player: 0, id: 'barracks', x: 5, y: 2 },
        { player: 0, id: 'archer', x: 6, y: 2 },
      ],
      { localDefenders: true, localCapacity: 2 },
      [
        '...........',
        '.....#.....',
        '1...#.....2',
        '.....#.....',
        '...........',
      ],
    );
    cfg.rules.demolishTicks = 2;
    const s = createMatch(cfg);
    for (let i = 0; i < 20; i++) step(s, cfg);
    expect(s.troops).toHaveLength(0);

    // Sell blocking archer from within walking reach -> defender spawns immediately at (6,2) on the tick the wall clears!
    s.spirits[0].x = 6 * CELL;
    s.spirits[0].y = 2 * CELL;
    step(s, cfg, [{ type: 'sell', player: 0, x: 6, y: 2 }]);
    step(s, cfg);
    expect(s.troops).toHaveLength(1);
    expect(s.troops[0].stationCell).toBe(2 * 11 + 6);
    expect(s.troops[0].from).toBe(2 * 11 + 6);
  });

  it('allows building a tower on top of a stationary defender and steps the defender cleanly onto an open tile', () => {
    const cfg = garrisonTestConfig(
      [{ player: 0, id: 'barracks', x: 3, y: 2 }],
      { localDefenders: true, localCapacity: 1 },
    );
    const s = createMatch(cfg);
    for (let i = 0; i < 10; i++) step(s, cfg);
    expect(s.troops).toHaveLength(1);
    const cell = s.troops[0].stationCell!;
    const events = step(s, cfg, [
      { type: 'spirit-mode', player: 0, mode: 'cursor' },
      { type: 'build', player: 0, tower: 'archer', x: cell % s.width, y: Math.floor(cell / s.width) },
    ]);
    expect(events.filter((e) => e.type === 'refused')).toEqual([]);
    expect(s.towers.some((t) => t.id === 'archer' && t.cell === cell)).toBe(true);
    expect(s.troops[0].stationCell).not.toBe(cell);
    // Defender steps cleanly off the newly built tile over the next ticks.
    for (let i = 0; i < 60; i++) step(s, cfg);
    expect(s.troops[0].from).not.toBe(cell);
    expect(s.troops[0].to).not.toBe(cell);
  });

  it('directs a spawner to guard any custom tile on the map or stream-assault an enemy castle, and avoids enemy shooter range by default', () => {
    const cfg = garrisonTestConfig(
      [
        { player: 0, id: 'barracks', x: 3, y: 2 },
        { player: 1, id: 'archer', x: 5, y: 2 }, // Covers (4,2) to the east of barracks, NOT (2,2) to the west
      ],
      { localDefenders: true, localCapacity: 2, guardRadius: 2000 },
    );
    const s = createMatch(cfg);
    // Default station cell avoids (4,2) which is inside the enemy archer's range (2.5 cells from (5,2)).
    for (let i = 0; i < 12; i++) step(s, cfg);
    expect(s.troops).toHaveLength(1);
    expect(s.troops[0].stationCell).not.toBe(2 * s.width + 4);

    // Guard flag beyond SPAWNER_RALLY_RANGE (6.5 cells) is refused with 'out-of-reach' (barracks at (3,2) -> open tile (10,0) is ~7.3 cells).
    const farEvents = step(s, cfg, [{ type: 'spawner-rally', player: 0, x: 3, y: 2, destX: 10, destY: 0 }]);
    expect(farEvents).toContainEqual(expect.objectContaining({ type: 'refused', reason: 'out-of-reach' }));

    // Plant guard flag within range at (8, 3) (~5.1 cells): existing and newly trained defenders head there!
    const dest = 3 * s.width + 8;
    const flagEvents = step(s, cfg, [{ type: 'spawner-rally', player: 0, x: 3, y: 2, destX: 8, destY: 3 }]);
    expect(flagEvents).toContainEqual({ type: 'spawner-rally', player: 0, uid: 1, cell: dest });
    expect(s.towers[0].rallyCell).toBe(dest);
    expect(s.troops[0].stationCell).toBe(dest);

    for (let i = 0; i < 12; i++) step(s, cfg);
    expect(s.troops.length).toBe(2);
    expect(s.troops.every((t) => t.stationCell === dest && t.role === 'defend')).toBe(true);

    // Point spawner at enemy castle 1: existing defenders immediately switch to march AND future spawns march automatically!
    const assaultEvents = step(s, cfg, [{ type: 'spawner-rally', player: 0, x: 3, y: 2, target: 1 }]);
    expect(assaultEvents).toContainEqual({ type: 'spawner-rally', player: 0, uid: 1, target: 1 });
    expect(s.towers[0].rallyTarget).toBe(1);
    expect(s.towers[0].rallyCell).toBeUndefined();
    expect(s.troops.every((t) => t.role === 'march' && t.target === 1)).toBe(true);
  });

  it('never spawns defenders into an enclosed dead-end pocket and never lets a trapped troop block unrelated builds', () => {
    // Barracks at (3,2) has a 1-tile enclosed pocket to its north at (3,1) surrounded by rocks at (2,1), (4,1), (3,0),
    // while its south/east/west exits are open to the board.
    const cfg = garrisonTestConfig(
      [{ player: 0, id: 'barracks', x: 3, y: 2 }],
      { localDefenders: true, localCapacity: 2 },
      [
        '...#.......',
        '..#.#......',
        '1.........2',
        '...........',
        '...........',
      ],
    );
    const s = createMatch(cfg);
    for (let i = 0; i < 25; i++) step(s, cfg);
    expect(s.troops).toHaveLength(2);
    const pocket = 1 * s.width + 3;
    expect(s.troops.every((t) => t.stationCell !== pocket && t.from !== pocket)).toBe(true);

    // Even if a troop somehow exists inside the pocket, building on an unrelated open tile is still allowed.
    s.troops.push({
      uid: 999, id: 'soldier', player: 1, target: 0, hp: 6,
      from: pocket, to: pocket, progress: 0, role: 'defend', stationCell: pocket, engagedWith: null, meleeTimer: 10,
    });
    const buildEvents = step(s, cfg, [
      { type: 'spirit-mode', player: 0, mode: 'cursor' },
      { type: 'build', player: 0, tower: 'archer', x: 2, y: 3 },
    ]);
    expect(buildEvents.filter((e) => e.type === 'refused')).toEqual([]);
    expect(s.towers.some((t) => t.id === 'archer' && t.cell === 3 * s.width + 2)).toBe(true);
  });
});

describe('deterministic 1v1 melee combat, disengagement, and return to station', () => {
  it('pairs 1v1, pauses both troops in melee contact, resolves simultaneous fatal blows, and pays bounties deterministically', () => {
    const cfg = garrisonTestConfig(
      [{ player: 0, id: 'barracks', x: 5, y: 2 }],
      { localDefenders: true, localCapacity: 1, guardRadius: 2500, meleeDamage: 2, meleeTicks: 5 },
    );
    patchSpawner(cfg, 'barracks', { spawnTicks: 1000 });
    const s1 = createMatch(cfg);
    const s2 = createMatch(cfg);
    const cell = 2 * 11 + 6; // East of barracks (5,2)

    for (const s of [s1, s2]) {
      // Equal 4 HP combatants starting in melee contact at (6,2): should strike on ticks 5 and 10 and kill each other simultaneously!
      s.troops.push(
        {
          uid: 10,
          id: 'soldier',
          player: 0,
          target: 1,
          hp: 4,
          from: cell,
          to: cell,
          progress: 0,
          homeTowerUid: 1,
          role: 'defend',
          stationCell: cell,
          engagedWith: null,
          meleeTimer: 5,
        },
        {
          uid: 11,
          id: 'soldier',
          player: 1,
          target: 0,
          hp: 4,
          from: cell + 1,
          to: cell,
          progress: CELL - 10_000, // 10_000 units away <= CELL/2 (30_000) -> already in melee contact!
          role: 'march',
          engagedWith: null,
          meleeTimer: 5,
        },
      );
    }

    const log: { tick: number; event: GameEvent }[] = [];
    for (let i = 0; i < 12; i++) {
      for (const e of step(s1, cfg)) {
        if (e.type === 'melee' || e.type === 'death') log.push({ tick: s1.tick, event: e });
      }
      step(s2, cfg);
      if (s1.tick === 1) {
        // Paired 1v1 and both paused in melee contact (marcher did not advance).
        expect(s1.troops[0].engagedWith).toBe(11);
        expect(s1.troops[1].engagedWith).toBe(10);
        expect(s1.troops[1].progress).toBe(CELL - 10_000);
      }
      if (s1.tick === 5) {
        expect(s1.troops.map((t) => t.hp)).toEqual([2, 2]);
      }
    }

    // Both died simultaneously on tick 10; both players earned soldier bounty (2 gold).
    expect(s1.troops).toEqual([]);
    expect(s1.gold).toEqual([102, 102]);
    expect(log.filter((x) => x.event.type === 'melee')).toHaveLength(4);
    expect(log.filter((x) => x.event.type === 'death' && x.tick === 10)).toHaveLength(2);
    expect(fingerprint(s1)).toBe(fingerprint(s2));
  });

  it('prefers unengaged hostiles for 1v1 pairing, chases within guardRadius, kills hostile, and returns to stationCell', () => {
    const cfg = garrisonTestConfig(
      [{ player: 0, id: 'barracks', x: 5, y: 2 }],
      { localDefenders: true, localCapacity: 2, guardRadius: 2500, meleeDamage: 3, meleeTicks: 4 },
    );
    patchSpawner(cfg, 'barracks', { spawnTicks: 1000 });
    const s = createMatch(cfg);
    const stationA = 1 * 11 + 5; // (5,1)
    const stationB = 2 * 11 + 6; // (6,2)
    s.troops.push(
      {
        uid: 10, id: 'soldier', player: 0, target: 1, hp: 12,
        from: stationA, to: stationA, progress: 0,
        homeTowerUid: 1, role: 'defend', stationCell: stationA, engagedWith: null, meleeTimer: 4,
      },
      {
        uid: 11, id: 'soldier', player: 0, target: 1, hp: 12,
        from: stationB, to: stationB, progress: 0,
        homeTowerUid: 1, role: 'defend', stationCell: stationB, engagedWith: null, meleeTimer: 4,
      },
      // Two hostile soldiers entering guardRadius from the east.
      {
        uid: 20, id: 'soldier', player: 1, target: 0, hp: 6,
        from: 1 * 11 + 7, to: 1 * 11 + 6, progress: 0,
        role: 'march', engagedWith: null, meleeTimer: 4,
      },
      {
        uid: 21, id: 'soldier', player: 1, target: 0, hp: 6,
        from: 2 * 11 + 7, to: 2 * 11 + 6, progress: 0,
        role: 'march', engagedWith: null, meleeTimer: 4,
      },
    );

    step(s, cfg);
    // Strict 1v1 pairing: each defender picks its own distinct unengaged hostile!
    const d10 = s.troops.find((t) => t.uid === 10)!;
    const d11 = s.troops.find((t) => t.uid === 11)!;
    expect(d10.engagedWith).not.toBeNull();
    expect(d11.engagedWith).not.toBeNull();
    expect(d10.engagedWith).not.toBe(d11.engagedWith);

    // Run until both hostiles die and defenders walk back to their exact stationCells.
    for (let i = 0; i < 120; i++) step(s, cfg);
    expect(s.troops.map((t) => t.uid).sort((a, b) => a - b)).toEqual([10, 11]);
    for (const d of s.troops) {
      expect(d.engagedWith).toBeNull();
      expect(d.from).toBe(d.stationCell);
      expect(d.to).toBe(d.stationCell);
      expect(d.progress).toBe(0);
    }
  });

  it('disengages cleanly when a hostile escapes guardRadius and walks back to stationCell', () => {
    const cfg = garrisonTestConfig(
      [{ player: 0, id: 'barracks', x: 5, y: 2 }],
      { localDefenders: true, localCapacity: 1, guardRadius: 2000, meleeDamage: 2, meleeTicks: 10 },
    );
    patchSpawner(cfg, 'barracks', { spawnTicks: 1000 });
    const s = createMatch(cfg);
    const station = 1 * 11 + 5; // (5,1)
    s.troops.push(
      {
        uid: 10, id: 'soldier', player: 0, target: 1, hp: 6,
        from: station, to: station, progress: 0,
        homeTowerUid: 1, role: 'defend', stationCell: station, engagedWith: null, meleeTimer: 10,
      },
      // Enemy right at the north edge of guardRadius (5,0) marching west to (4,0), which exits radius 2.0 immediately!
      {
        uid: 20, id: 'soldier', player: 1, target: 0, hp: 6,
        from: 0 * 11 + 5, to: 0 * 11 + 4, progress: 0,
        role: 'march', engagedWith: null, meleeTimer: 10,
      },
    );

    // Tick 1: pairs at (5,0) (dist = 2.0 cells <= 2.0), defender starts moving north; enemy steps west past radius 2.0.
    step(s, cfg);
    expect(s.troops.find((t) => t.uid === 10)?.engagedWith).toBe(20);
    expect(s.troops.find((t) => t.uid === 10)?.progress).toBeGreaterThan(0);

    // Tick 2: enemy is now strictly outside guardRadius -> both disengage immediately!
    step(s, cfg);
    const defender = s.troops.find((t) => t.uid === 10)!;
    const enemy = s.troops.find((t) => t.uid === 20)!;
    expect(defender.engagedWith).toBeNull();
    expect(enemy.engagedWith).toBeNull();

    // Defender returns smoothly back to stationCell and holds still.
    for (let i = 0; i < 15; i++) step(s, cfg);
    expect(defender.from).toBe(station);
    expect(defender.to).toBe(station);
    expect(defender.progress).toBe(0);
    // Enemy kept marching west unimpeded after disengaging.
    expect(troopPosition(s, enemy).x).toBeLessThan(5 * CELL - 20_000);
  });
});

describe('allies, shooters, and sold or fire-destroyed spawners', () => {
  it('never pairs or deals melee damage between allied troops in team modes', () => {
    const cfg = garrisonTestConfig(
      [
        { player: 0, id: 'barracks', x: 5, y: 1 },
        { player: 1, id: 'barracks', x: 5, y: 3 },
      ],
      { localDefenders: true, localCapacity: 1, guardRadius: 3000, meleeDamage: 2, meleeTicks: 2 },
      [
        '...........',
        '1..........',
        '..........3',
        '2..........',
        '...........',
      ],
      [0, 0, 1], // Players 0 and 1 are allies against player 2!
    );
    const s = createMatch(cfg);
    for (let i = 0; i < 30; i++) {
      const events = step(s, cfg);
      expect(events.filter((e) => e.type === 'melee')).toEqual([]);
    }
    expect(s.troops).toHaveLength(2);
    expect(s.troops.every((t) => t.engagedWith === null && t.hp === troopHealth(s, cfg, t.player, t.id))).toBe(true);
  });

  it('allows enemy shooters to target and kill on-map defenders', () => {
    const cfg = garrisonTestConfig(
      [
        { player: 0, id: 'barracks', x: 4, y: 2 },
        { player: 1, id: 'archer', x: 6, y: 2 }, // range 2.5 cells covers defender at (4,1) and (5,2)
      ],
      { localDefenders: true, localCapacity: 1 },
    );
    patchShooter(cfg, 'archer', { range: 3500, fireTicks: 5, damage: 3 });
    patchSpawner(cfg, 'barracks', { spawnTicks: 10 });
    const s = createMatch(cfg);
    let shots = 0, deaths = 0;
    for (let i = 0; i < 25; i++) {
      for (const e of step(s, cfg)) {
        if (e.type === 'shot') shots++;
        if (e.type === 'death' && e.player === 0) deaths++;
      }
    }
    expect(shots).toBeGreaterThanOrEqual(2);
    expect(deaths).toBeGreaterThanOrEqual(1);
    expect(s.gold[1]).toBeGreaterThan(100);
  });

  it('keeps surviving defenders alive and orphaned when their spawner is sold or destroyed by fire', () => {
    // 1. Sold spawner
    const sellCfg = garrisonTestConfig(
      [{ player: 0, id: 'barracks', x: 4, y: 2 }],
      { localDefenders: true, localCapacity: 2, guardRadius: 2500, meleeDamage: 2, meleeTicks: 5 },
    );
    sellCfg.rules.demolishTicks = 3;
    const sSell = createMatch(sellCfg);
    for (let i = 0; i < 20; i++) step(sSell, sellCfg);
    expect(sSell.troops).toHaveLength(2);
    const savedStations = sSell.troops.map((t) => t.stationCell);

    sSell.spirits[0].x = 4 * CELL;
    sSell.spirits[0].y = 2 * CELL;
    step(sSell, sellCfg, [{ type: 'sell', player: 0, x: 4, y: 2 }]);
    for (let i = 0; i < 25; i++) step(sSell, sellCfg);
    expect(sSell.towers).toEqual([]);
    expect(sSell.troops).toHaveLength(2);
    expect(sSell.troops.every((t) => t.homeTowerUid === undefined && t.role === 'defend')).toBe(true);
    expect(sSell.troops.map((t) => t.stationCell)).toEqual(savedStations);

    // Verify orphaned defenders still engage and kill a hostile near their stationCell, and do not replenish.
    sSell.troops.push({
      uid: 99, id: 'soldier', player: 1, target: 0, hp: 4,
      from: 2 * 11 + 6, to: 2 * 11 + 5, progress: 0,
      role: 'march', engagedWith: null, meleeTimer: 5,
    });
    for (let i = 0; i < 60; i++) step(sSell, sellCfg);
    expect(sSell.troops.some((t) => t.uid === 99)).toBe(false);
    expect(sSell.troops.length).toBeLessThanOrEqual(2);

    // 2. Fire-destroyed spawner
    const fireCfg = garrisonTestConfig(
      [{ player: 0, id: 'barracks', x: 4, y: 2 }],
      { localDefenders: true, localCapacity: 1 },
    );
    patchSpawner(fireCfg, 'barracks', { material: 'wood', health: 4, spawnTicks: 5 });
    fireCfg.fire = {
      ignitionTick: 8,
      ignitionIntervalTicks: 200,
      telegraphTicks: 2,
      spreadTicks: 50,
      burnTickInterval: 2,
      burnDamage: 4,
    };
    const sFire = createMatch(fireCfg);
    for (let i = 0; i < 25; i++) step(sFire, fireCfg);
    expect(sFire.towers).toEqual([]);
    expect(sFire.troops).toHaveLength(1);
    expect(sFire.troops[0].homeTowerUid).toBeUndefined();
    expect(sFire.troops[0].role).toBe('defend');
  });
});

describe('garrison-outpost scenario pack, validation, replay v5, and online sync', () => {
  it('discovers and validates garrison-outpost with zero errors', () => {
    expect(scenarioIds).toContain('garrison-outpost');
    expect(isScenario('garrison-outpost')).toBe(true);
    expect(scenarioProblems()).toEqual([]);

    const cfg = configForScenario('garrison-outpost', { map: 'rocky-pass', mode: 'duel' });
    expect(problems(cfg)).toEqual([]);
    expect(cfg.scenario).toEqual({ id: 'garrison-outpost', version: 1 });
    expect(cfg.garrisons).toEqual({
      spawnOrigin: 'spawner',
      deploymentPolicy: 'manual',
      localDefenders: true,
      localCapacity: 3,
      guardRadius: 2500,
      rallyRadius: 4000,
      meleeDamage: 2,
      meleeTicks: 30,
      consumeCapacityWhileDeployed: true,
    });
  });

  it('rejects malformed garrison mechanic configs in scenario parser and validate.ts', () => {
    const baseManifest = {
      version: SCENARIO_VERSION,
      id: 'bad-garrisons',
      name: 'Bad Garrisons',
      description: 'Validation test.',
      maps: ['rocky-pass'],
      content: {
        troops: { use: ['soldier', 'knight'] },
        towers: { use: ['archer', 'barracks', 'knight_hall'] },
        spirits: { use: ['wisp', 'mire'] },
        terrain: { use: ['ground', 'rock'] },
        machines: { use: [] },
      },
    };

    expect(() => parseScenarioManifest({ ...baseManifest, mechanics: { garrisons: { ...BASE_GARRISONS, spawnOrigin: 'anywhere' } } }))
      .toThrow('spawnOrigin must be "castle" or "spawner"');
    expect(() => parseScenarioManifest({ ...baseManifest, mechanics: { garrisons: { ...BASE_GARRISONS, deploymentPolicy: 'burst' } } }))
      .toThrow('deploymentPolicy must be "manual" or "auto"');
    expect(() => parseScenarioManifest({ ...baseManifest, mechanics: { garrisons: { ...BASE_GARRISONS, localCapacity: 0 } } }))
      .toThrow('localCapacity must be a whole number from 1 to 20');
    expect(() => parseScenarioManifest({ ...baseManifest, mechanics: { garrisons: { ...BASE_GARRISONS, guardRadius: 200 } } }))
      .toThrow('guardRadius must be a whole number from 500 to 10000');
    expect(() => parseScenarioManifest({ ...baseManifest, mechanics: { garrisons: { ...BASE_GARRISONS, rallyRadius: 499 } } }))
      .toThrow('rallyRadius must be a whole number from 500 to 20000');
    expect(() => parseScenarioManifest({ ...baseManifest, mechanics: { garrisons: { ...BASE_GARRISONS, rallyRadius: 20_001 } } }))
      .toThrow('rallyRadius must be a whole number from 500 to 20000');
    expect(() => parseScenarioManifest({ ...baseManifest, mechanics: { garrisons: { ...BASE_GARRISONS, meleeDamage: 1.5 } } }))
      .toThrow('meleeDamage must be a whole number from 1 to 1000');
    expect(() => parseScenarioManifest({ ...baseManifest, mechanics: { garrisons: { ...BASE_GARRISONS, meleeTicks: 601 } } }))
      .toThrow('meleeTicks must be a whole number from 1 to 600');
    expect(() => parseScenarioManifest({ ...baseManifest, mechanics: { garrisons: { ...BASE_GARRISONS, localDefenders: 'yes' } } }))
      .toThrow('localDefenders must be true or false');
    expect(() => parseScenarioManifest({ ...baseManifest, mechanics: { garrisons: { ...BASE_GARRISONS, consumeCapacityWhileDeployed: 1 } } }))
      .toThrow('consumeCapacityWhileDeployed must be true or false');

    // Omitting rallyRadius is valid and keeps the key absent; setting a valid integer preserves it.
    const parsedOmitted = parseScenarioManifest({ ...baseManifest, mechanics: { garrisons: { ...BASE_GARRISONS } } });
    expect('rallyRadius' in parsedOmitted.mechanics!.garrisons!).toBe(false);
    const parsedExplicit = parseScenarioManifest({ ...baseManifest, mechanics: { garrisons: { ...BASE_GARRISONS, rallyRadius: 6000 } } });
    expect(parsedExplicit.mechanics!.garrisons!.rallyRadius).toBe(6000);

    // validate.ts problems() checks direct Config.garrisons mutations too.
    const cfg = configForScenario('garrison-outpost', { map: 'rocky-pass', mode: 'duel' });
    cfg.garrisons!.localCapacity = 25;
    cfg.garrisons!.guardRadius = 100;
    cfg.garrisons!.rallyRadius = 25_000;
    cfg.garrisons!.meleeTicks = 0;
    const found = problems(cfg).join(' ');
    expect(found).toContain('"localCapacity" must be a whole number from 1 to 20');
    expect(found).toContain('"guardRadius" must be a whole number from 500 to 10000');
    expect(found).toContain('"rallyRadius" must be a whole number from 500 to 20000');
    expect(found).toContain('"meleeTicks" must be a whole number from 1 to 600');
  });

  it('plays a deterministic garrison-outpost bot match with melee combat and replays v5 to identical fingerprint', () => {
    const cfg = configForScenario('garrison-outpost', { map: 'rocky-pass', mode: 'duel' });
    const match = new Match(cfg);
    const bots = [createBot(0, 1), createBot(1, 1001)];
    let trained = 0, launched = 0, melee = 0;

    while (match.state.tick < 60 * 120 && match.state.winner === null) {
      for (const e of match.step(bots.flatMap((b) => b(match.state, cfg)))) {
        if (e.type === 'trained') trained++;
        if (e.type === 'launched') launched++;
        if (e.type === 'melee') melee++;
      }
    }

    expect(trained).toBeGreaterThan(0);
    expect(launched).toBeGreaterThan(0);
    expect(melee).toBeGreaterThan(0);

    const replay = JSON.parse(JSON.stringify(match.replay()));
    expect(replay.version).toBe(5);
    expect(replay.config.scenario).toEqual({ id: 'garrison-outpost', version: 1 });
    expect(replay.config.garrisons).toEqual(cfg.garrisons);
    expect(fingerprint(runReplay(replay))).toBe(fingerprint(match.state));
  });

  it('synchronizes garrison-outpost across RoomCore and Lockstep without desync (including reconnect and spectator)', () => {
    let seed = 77;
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
    a.send({ t: 'setup', scenario: 'garrison-outpost', map: 'rocky-pass', mode: 'duel' });
    a.send({ t: 'start' });

    for (let turn = 0; turn < 350; turn++) {
      if (turn === 125) a.send({ t: 'action', action: { type: 'launch', player: 0, target: 1 } });
      if (turn === 140) b.send({ t: 'action', action: { type: 'launch', player: 1, target: 0 } });
      room.turn();
      a.catchUp();
      if (turn < 180 || turn > 220) b.catchUp();
      if (turn === 180) { room.leave('b'); b.inbox = []; b.game = null; }
      if (turn === 220) b.connect();
      if (turn === 260) spectator.connect();
      if (turn >= 260) spectator.catchUp();
    }
    for (const browser of [a, b, spectator]) browser.catchUp();

    expect(a.game!.match.state.tick).toBeGreaterThan(1000);
    expect(fingerprint(b.game!.match.state)).toBe(fingerprint(a.game!.match.state));
    expect(fingerprint(spectator.game!.match.state)).toBe(fingerprint(a.game!.match.state));
    expect(a.desync || b.desync || spectator.desync).toBe(false);
  });

  it('synchronizes garrison-order (rally, assault, defend) across RoomCore/Lockstep, cleans malformed inputs, and replays v5', () => {
    let seed = 91;
    const rng = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const room = new RoomCore(rng);

    class FakeBrowser {
      inbox: ServerMessage[] = [];
      game: Lockstep | null = null;
      desync = false;
      orders: GameEvent[] = [];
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
          for (const e of r.events) if (e.type === 'garrison-order') this.orders.push(e);
          if (r.report) this.send({ t: 'fingerprint', ...r.report });
        }
      }
    }

    const [a, b, spectator] = ['a', 'b', 'c'].map((id) => new FakeBrowser(id));
    a.connect();
    b.connect();
    a.send({ t: 'setup', scenario: 'garrison-outpost', map: 'rocky-pass', mode: 'duel' });
    a.send({ t: 'start' });
    a.catchUp();
    b.catchUp();

    // Build barracks close to each castle on Rocky Pass, then train defenders, rally, recall, and assault.
    for (let turn = 0; turn < 280; turn++) {
      if (turn === 2) {
        a.send({ t: 'action', action: { type: 'spirit-mode', player: 0, mode: 'cursor' } });
        a.send({ t: 'action', action: { type: 'build', player: 0, tower: 'barracks', x: 2, y: 6 } });
        b.send({ t: 'action', action: { type: 'spirit-mode', player: 1, mode: 'cursor' } });
        // Spoof player: 0 -> RoomCore must stamp player: 1 from seat!
        b.send({ t: 'action', action: { type: 'build', player: 0, tower: 'barracks', x: 19, y: 6 } });
      }
      if (turn === 120) {
        // Malformed garrison-orders must be dropped cleanly by RoomCore.
        a.send({ t: 'action', action: { type: 'garrison-order', player: 0, order: 'charge' as 'rally' } });
        a.send({ t: 'action', action: { type: 'garrison-order', player: 0, order: 'rally', x: 3.5, y: 6 } });
        a.send({ t: 'action', action: { type: 'garrison-order', player: 0, order: 'rally', x: 3 } });
        a.send({ t: 'action', action: { type: 'garrison-order', player: 0, order: 'assault', target: '1' as unknown as number } });
        // Valid rally near barracks (2,6) -> cell (4,6) within rallyRadius 4000.
        a.send({ t: 'action', action: { type: 'garrison-order', player: 0, order: 'rally', x: 4, y: 6 } });
        // Player 1 sends spoofed player: 0 rally -> RoomCore stamps player: 1.
        b.send({ t: 'action', action: { type: 'garrison-order', player: 0, order: 'rally', x: 17, y: 6 } });
      }
      if (turn === 150) {
        // Recall player 0 defenders back to station.
        a.send({ t: 'action', action: { type: 'garrison-order', player: 0, order: 'defend' } });
      }
      if (turn === 175) {
        // Re-rally then assault enemy castle!
        a.send({ t: 'action', action: { type: 'garrison-order', player: 0, order: 'rally', x: 4, y: 6 } });
      }
      if (turn === 185) {
        a.send({ t: 'action', action: { type: 'garrison-order', player: 0, order: 'assault', target: 1 } });
        b.send({ t: 'action', action: { type: 'garrison-order', player: 1, order: 'assault', target: 0 } });
      }
      room.turn();
      a.catchUp();
      if (turn < 195 || turn > 225) b.catchUp();
      if (turn === 195) { room.leave('b'); b.inbox = []; b.game = null; }
      if (turn === 225) b.connect();
      if (turn === 240) spectator.connect();
      if (turn >= 240) spectator.catchUp();
    }
    for (const browser of [a, b, spectator]) browser.catchUp();

    expect(a.orders.some((e) => e.type === 'garrison-order' && e.player === 0 && e.order === 'rally' && e.count > 0)).toBe(true);
    expect(a.orders.some((e) => e.type === 'garrison-order' && e.player === 0 && e.order === 'defend' && e.count > 0)).toBe(true);
    expect(a.orders.some((e) => e.type === 'garrison-order' && e.player === 0 && e.order === 'assault' && e.target === 1 && e.count > 0)).toBe(true);
    expect(a.orders.some((e) => e.type === 'garrison-order' && e.player === 1 && e.order === 'rally' && e.count > 0)).toBe(true);
    expect(a.orders.some((e) => e.type === 'garrison-order' && e.player === 1 && e.order === 'assault' && e.target === 0 && e.count > 0)).toBe(true);

    expect(fingerprint(b.game!.match.state)).toBe(fingerprint(a.game!.match.state));
    expect(fingerprint(spectator.game!.match.state)).toBe(fingerprint(a.game!.match.state));
    expect(a.desync || b.desync || spectator.desync).toBe(false);

    const replay = JSON.parse(JSON.stringify(a.game!.match.replay()));
    expect(replay.version).toBe(5);
    expect(replay.actions.some((entry: { action: Action }) => entry.action.type === 'garrison-order')).toBe(true);
    expect(fingerprint(runReplay(replay))).toBe(fingerprint(a.game!.match.state));
  });
});

describe('garrison mobilization orders: rally, defend (recall), assault, and counterattack risk', () => {
  it('refuses garrison-order when localDefenders is disabled, and validates bounds/walkability/target', () => {
    const offCfg = garrisonTestConfig([{ player: 0, id: 'barracks', x: 3, y: 2 }], { localDefenders: false });
    const sOff = createMatch(offCfg);
    expect(step(sOff, offCfg, [{ type: 'garrison-order', player: 0, order: 'rally', x: 4, y: 2 }])).toContainEqual({
      type: 'refused',
      action: { type: 'garrison-order', player: 0, order: 'rally', x: 4, y: 2 },
      reason: 'not-available',
    });

    const onCfg = garrisonTestConfig(
      [{ player: 0, id: 'barracks', x: 3, y: 2 }],
      { localDefenders: true, localCapacity: 1, rallyRadius: 2000 },
      [
        '...........',
        '...........',
        '1....#....2',
        '...........',
        '...........',
      ],
    );
    const s = createMatch(onCfg);
    for (let i = 0; i < 12; i++) step(s, onCfg);

    // Off-board -> outside
    expect(step(s, onCfg, [{ type: 'garrison-order', player: 0, order: 'rally', x: 99, y: 2 }])).toContainEqual({
      type: 'refused',
      action: { type: 'garrison-order', player: 0, order: 'rally', x: 99, y: 2 },
      reason: 'outside',
    });
    // Unwalkable rock at (5,2) -> bad-move
    expect(step(s, onCfg, [{ type: 'garrison-order', player: 0, order: 'rally', x: 5, y: 2 }])).toContainEqual({
      type: 'refused',
      action: { type: 'garrison-order', player: 0, order: 'rally', x: 5, y: 2 },
      reason: 'bad-move',
    });
    // Occupied tower cell at (3,2) -> bad-move
    expect(step(s, onCfg, [{ type: 'garrison-order', player: 0, order: 'rally', x: 3, y: 2 }])).toContainEqual({
      type: 'refused',
      action: { type: 'garrison-order', player: 0, order: 'rally', x: 3, y: 2 },
      reason: 'bad-move',
    });
    // Valid cell (9,2) with no defenders within rallyRadius 2000 -> no-target
    expect(step(s, onCfg, [{ type: 'garrison-order', player: 0, order: 'rally', x: 9, y: 2 }])).toContainEqual({
      type: 'refused',
      action: { type: 'garrison-order', player: 0, order: 'rally', x: 9, y: 2 },
      reason: 'no-target',
    });
    // Recall with no mobilized troops -> no-target
    expect(step(s, onCfg, [{ type: 'garrison-order', player: 0, order: 'defend' }])).toContainEqual({
      type: 'refused',
      action: { type: 'garrison-order', player: 0, order: 'defend' },
      reason: 'no-target',
    });
    // Assault with invalid or self target -> bad-target
    expect(step(s, onCfg, [{ type: 'garrison-order', player: 0, order: 'assault', target: 0 }])).toContainEqual({
      type: 'refused',
      action: { type: 'garrison-order', player: 0, order: 'assault', target: 0 },
      reason: 'bad-target',
    });
  });

  it('recruits ONLY defenders within rallyRadius deterministically and leaves distant defenders on post', () => {
    const cfg = garrisonTestConfig(
      [
        { player: 0, id: 'barracks', x: 2, y: 2 }, // uid 1 (near)
        { player: 0, id: 'barracks', x: 8, y: 2 }, // uid 2 (far)
      ],
      { localDefenders: true, localCapacity: 2, guardRadius: 2000, rallyRadius: 2500 },
    );
    const s = createMatch(cfg);
    for (let i = 0; i < 25; i++) step(s, cfg);
    expect(s.troops).toHaveLength(4);

    // Rally at (3,2) with rallyRadius 2500: recruits the 2 defenders around (2,2), leaves the 2 at (8,2) on post!
    const dest = 2 * 11 + 3;
    const events = step(s, cfg, [{ type: 'garrison-order', player: 0, order: 'rally', x: 3, y: 2 }]);
    expect(events).toContainEqual({ type: 'garrison-order', player: 0, order: 'rally', count: 2, cell: dest });

    const nearTroops = s.troops.filter((t) => t.homeTowerUid === 1);
    const farTroops = s.troops.filter((t) => t.homeTowerUid === 2);
    expect(nearTroops.every((t) => t.role === 'rally' && t.rallyCell === dest && t.rallyFollow === undefined)).toBe(true);
    expect(farTroops.every((t) => t.role === 'defend' && t.rallyCell === undefined && t.rallyFollow === undefined)).toBe(true);

    // Run ticks until rallied troops reach rallyCell (3,2) and hold there while distant troops remain on their stationCells.
    for (let i = 0; i < 80; i++) step(s, cfg);
    for (const t of nearTroops) {
      expect(t.from).toBe(dest);
      expect(t.to).toBe(dest);
      expect(t.progress).toBe(0);
    }
    for (const t of farTroops) {
      expect(t.role).toBe('defend');
      expect(t.from).toBe(t.stationCell);
      expect(t.to).toBe(t.stationCell);
    }
  });

  it('exposes the spawner lane to counterattack when defenders rally away, and recall pulls them back to intercept', () => {
    const cfg = garrisonTestConfig(
      [{ player: 0, id: 'barracks', x: 5, y: 2 }],
      { localDefenders: true, localCapacity: 2, guardRadius: 2000, rallyRadius: 5000, meleeDamage: 3, meleeTicks: 4 },
      [
        '...........',
        '...........',
        '1.........2',
        '...........',
        '...........',
        '...........',
        '...........',
      ],
    );
    patchSpawner(cfg, 'barracks', { spawnTicks: 1000 });
    const s = createMatch(cfg);
    const stationA = 1 * 11 + 5; // (5,1)
    const stationB = 2 * 11 + 6; // (6,2)
    s.troops.push(
      {
        uid: 10, id: 'soldier', player: 0, target: 1, hp: 10,
        from: stationA, to: stationA, progress: 0,
        homeTowerUid: 1, role: 'defend', stationCell: stationA, engagedWith: null, meleeTimer: 4,
      },
      {
        uid: 11, id: 'soldier', player: 0, target: 1, hp: 10,
        from: stationB, to: stationB, progress: 0,
        homeTowerUid: 1, role: 'defend', stationCell: stationB, engagedWith: null, meleeTimer: 4,
      },
    );

    // Rally both defenders far south to (5,6), leaving the barracks lane at y=2 completely unguarded!
    step(s, cfg, [{ type: 'garrison-order', player: 0, order: 'rally', x: 5, y: 6 }]);
    for (let i = 0; i < 280; i++) step(s, cfg);
    expect(s.troops.every((t) => t.from === 6 * 11 + 5 && t.role === 'rally')).toBe(true);

    // Spawn an enemy wave marching west along y=2 past the unguarded barracks -> reaches castle 1 with ZERO melee interference!
    s.troops.push({
      uid: 30, id: 'soldier', player: 1, target: 0, hp: 6,
      from: 2 * 11 + 9, to: 2 * 11 + 8, progress: 0,
      role: 'march', engagedWith: null, meleeTimer: 4,
    });
    let meleeWhileAway = 0;
    let baseHits = 0;
    for (let i = 0; i < 520; i++) {
      for (const e of step(s, cfg)) {
        if (e.type === 'melee') meleeWhileAway++;
        if (e.type === 'base-hit' && e.player === 0) baseHits++;
      }
    }
    expect(meleeWhileAway).toBe(0);
    expect(baseHits).toBe(1);

    // Now recall (`defend`) the rallied defenders back to their stations!
    const recallEvents = step(s, cfg, [{ type: 'garrison-order', player: 0, order: 'defend' }]);
    expect(recallEvents).toContainEqual({ type: 'garrison-order', player: 0, order: 'defend', count: 2 });
    expect(s.troops.every((t) => t.role === 'defend' && t.rallyCell === undefined && t.rallyFollow === undefined)).toBe(true);

    for (let i = 0; i < 280; i++) step(s, cfg);
    expect(s.troops.find((t) => t.uid === 10)!.from).toBe(stationA);
    expect(s.troops.find((t) => t.uid === 11)!.from).toBe(stationB);

    // Send a second enemy wave along y=2 -> now the recalled defenders intercept and kill it!
    s.troops.push({
      uid: 31, id: 'soldier', player: 1, target: 0, hp: 6,
      from: 2 * 11 + 9, to: 2 * 11 + 8, progress: 0,
      role: 'march', engagedWith: null, meleeTimer: 4,
    });
    let meleeAfterRecall = 0;
    for (let i = 0; i < 220; i++) {
      for (const e of step(s, cfg)) {
        if (e.type === 'melee') meleeAfterRecall++;
      }
    }
    expect(meleeAfterRecall).toBeGreaterThan(0);
    expect(s.troops.some((t) => t.uid === 31)).toBe(false);
  });

  it('recalls assaulting (`march`) garrison troops back to stationCell and enforces consumeCapacityWhileDeployed on assault', () => {
    const cfg = garrisonTestConfig(
      [{ player: 0, id: 'barracks', x: 2, y: 2 }],
      { localDefenders: true, localCapacity: 2, guardRadius: 2000, rallyRadius: 3000, consumeCapacityWhileDeployed: true },
    );
    const s = createMatch(cfg);
    for (let i = 0; i < 25; i++) step(s, cfg);
    expect(s.troops).toHaveLength(2);
    const stations = new Map(s.troops.map((t) => [t.uid, t.stationCell!]));

    // Rally then assault enemy castle 1!
    step(s, cfg, [{ type: 'garrison-order', player: 0, order: 'rally', x: 3, y: 2 }]);
    const assaultEvents = step(s, cfg, [{ type: 'garrison-order', player: 0, order: 'assault', target: 1 }]);
    expect(assaultEvents).toContainEqual({ type: 'garrison-order', player: 0, order: 'assault', count: 2, target: 1 });
    expect(s.troops.every((t) => t.role === 'march' && t.target === 1 && t.homeTowerUid === 1 && t.rallyCell === undefined)).toBe(true);

    // Advance 30 ticks (3 spawn cycles): consumeCapacityWhileDeployed is true, so NO free replacement defenders spawn!
    for (let i = 0; i < 30; i++) step(s, cfg);
    expect(s.troops).toHaveLength(2);
    expect(spawnerDefenderCount(s, cfg, 1)).toBe(2);

    // Recall (`defend`) works on assaulting garrison troops (`role === 'march'` with `stationCell !== undefined`)!
    const recallEvents = step(s, cfg, [{ type: 'garrison-order', player: 0, order: 'defend' }]);
    expect(recallEvents).toContainEqual({ type: 'garrison-order', player: 0, order: 'defend', count: 2 });
    expect(s.troops.every((t) => t.role === 'defend')).toBe(true);
    for (let i = 0; i < 120; i++) step(s, cfg);
    for (const t of s.troops) {
      expect(t.from).toBe(stations.get(t.uid));
      expect(t.to).toBe(stations.get(t.uid));
    }

    // Assault again directly from `'defend'` (no rallied troops -> recruits defenders within rallyRadius of anchor),
    // let them reach enemy castle and die -> spawner then replenishes!
    step(s, cfg, [{ type: 'garrison-order', player: 0, order: 'assault', target: 1, x: 2, y: 2 }]);
    expect(s.troops.every((t) => t.role === 'march')).toBe(true);
    // Kill one assaulting soldier -> spawner immediately trains 1 replacement within a spawn cycle.
    s.troops.pop();
    expect(spawnerDefenderCount(s, cfg, 1)).toBe(1);
    for (let i = 0; i < 15; i++) step(s, cfg);
    expect(s.troops).toHaveLength(2);
    expect(s.troops.filter((t) => t.role === 'defend')).toHaveLength(1);
  });
});

describe('embodiment + garrisons integration: leading the charge', () => {
  const EMBODIMENT: EmbodimentMechanicConfig = {
    maxHealth: 10,
    moveSpeedPercent: 100,
    attackDamage: 4,
    attackRange: 1500,
    attackCooldownTicks: 20,
    respawnTicks: 60,
    suspendedTargetable: false,
  };

  it('follows the advancing embodied avatar when rallied without coordinates, holds while suspended, and auto-assaults on avatar death', () => {
    const cfg = garrisonTestConfig(
      [
        { player: 0, id: 'barracks', x: 2, y: 2 },
        { player: 1, id: 'archer', x: 8, y: 2 }, // Range 2.5 covers x=6..10 along y=2
      ],
      { localDefenders: true, localCapacity: 2, guardRadius: 2000, rallyRadius: 3500 },
    );
    patchShooter(cfg, 'archer', { fireTicks: 200, damage: 10 });
    cfg.embodiment = { ...EMBODIMENT };
    const s = createMatch(cfg);
    // Prime the archer so it fires immediately when the avatar enters range, then stays on cooldown during respawn.
    s.towers.find((t) => t.id === 'archer')!.timer = 1;

    // Train 2 defenders around barracks (2,2).
    for (let i = 0; i < 25; i++) step(s, cfg);
    expect(s.troops).toHaveLength(2);

    // Enter embodied mode and walk east past the barracks to x ~ 3 cells.
    step(s, cfg, [
      { type: 'spirit-mode', player: 0, mode: 'embodied' },
      { type: 'spirit-move', player: 0, x: 1, y: 0 },
    ]);
    for (let i = 0; i < 65; i++) step(s, cfg);
    expect(s.spirits[0].mode).toBe('embodied');
    expect(s.spirits[0].avatar!.status).toBe('active');
    expect(s.spirits[0].avatar!.x).toBeGreaterThan(2 * CELL);

    // Issue rally WITHOUT explicit (x, y) while embodied -> recruits defenders with rallyFollow: 'avatar'!
    const rallyEvents = step(s, cfg, [{ type: 'garrison-order', player: 0, order: 'rally' }]);
    expect(rallyEvents).toContainEqual(expect.objectContaining({ type: 'garrison-order', player: 0, order: 'rally', count: 2 }));
    expect(s.troops.every((t) => t.role === 'rally' && t.rallyFollow === 'avatar')).toBe(true);
    const initialRallyCell = s.troops[0].rallyCell!;

    // Briefly switching back to overhead walk mode (spirit still at castle 0,2) suspends the avatar forward:
    // the avatar-rallied squad must HOLD near the suspended avatar rather than snapping back to the spirit's castle!
    step(s, cfg, [{ type: 'spirit-mode', player: 0, mode: 'walk' }]);
    expect(s.spirits[0].avatar!.status).toBe('suspended');
    for (let i = 0; i < 10; i++) step(s, cfg);
    expect(s.troops.every((t) => t.role === 'rally' && t.rallyFollow === 'avatar' && t.rallyCell === initialRallyCell)).toBe(true);

    // Re-embodying resumes advancing east from the suspended position and the squad resumes following!
    step(s, cfg, [
      { type: 'spirit-mode', player: 0, mode: 'embodied' },
      { type: 'spirit-move', player: 0, x: 1, y: 0 },
    ]);

    // Continue advancing east toward (6,2): rallied troops' rallyCell updates dynamically to track the live avatar!
    let avatarDiedAt: { x: number; y: number } | null = null;
    for (let i = 0; i < 160 && !avatarDiedAt; i++) {
      for (const e of step(s, cfg)) {
        if (e.type === 'avatar-death' && e.player === 0) avatarDiedAt = { x: e.x, y: e.y };
      }
    }
    expect(avatarDiedAt).not.toBeNull();
    expect(s.spirits[0].avatar!.status).toBe('dead');
    expect(s.spirits[0].mode).toBe('walk');

    // On avatar death: rallied troops following the avatar automatically switch to assault ('march') toward the enemy castle!
    expect(s.troops.every((t) => t.role === 'march' && t.target === 1 && t.rallyFollow === undefined && t.rallyCell === undefined)).toBe(true);
    expect(s.troops.every((t) => t.homeTowerUid !== undefined && t.stationCell !== undefined)).toBe(true);

    // Even after the avatar respawns back at castle (0,2), the surviving squad continues its assault cleanly without teleporting back!
    const beforeX = s.troops.map((t) => t.from % s.width);
    for (let i = 0; i < 80; i++) step(s, cfg);
    expect(s.spirits[0].avatar!.status).toBe('suspended');
    expect(s.troops.some((t, i) => t.role === 'march' && (t.from % s.width) > beforeX[i]) || s.baseHealth[1] < cfg.rules.baseHealth).toBe(true);
  });
});

describe('zero impact on default scenario and legacy replays', () => {
  it('adds no extra keys to default Config, State, Tower, or Troop, refuses garrison-order, and preserves combat fingerprint 00abcb25', () => {
    const legacy: Config = { map: maps[defaultChoice.map], rules: gameRules, content, teams: [...modes.duel.teams] };
    const defaultCfg = configFor(defaultChoice);
    const defaultScenarioCfg = configForScenario('default', defaultChoice);
    expect(defaultCfg).toEqual(legacy);
    expect(defaultScenarioCfg).toEqual(legacy);
    expect('garrisons' in defaultCfg).toBe(false);
    expect('garrisons' in defaultScenarioCfg).toBe(false);

    const refusalMatch = new Match(defaultCfg);
    const refused = refusalMatch.step([{ type: 'garrison-order', player: 0, order: 'rally', x: 2, y: 2 }]);
    expect(refused).toContainEqual({
      type: 'refused',
      action: { type: 'garrison-order', player: 0, order: 'rally', x: 2, y: 2 },
      reason: 'not-available',
    });

    const combatCfg = structuredClone(defaultConfig);
    combatCfg.map = {
      name: 'Combat replay',
      rows: ['...........', '...........', '1.........2', '...........', '...........'],
      startingTowers: [{ player: 0, id: 'archer', x: 4, y: 1 }, { player: 1, id: 'barracks', x: 9, y: 1 }],
    };
    const match = new Match(combatCfg);
    expect(Object.keys(match.state)).toEqual([
      'tick', 'width', 'height', 'teams', 'gold', 'baseHealth', 'bases',
      'terrain', 'towers', 'troops', 'garrison', 'departures', 'departTimer',
      'spirits', 'machines', 'nextUid', 'winner',
    ]);
    let shots = 0, deaths = 0, checkedTroop = false;
    while (match.state.tick < 1200) {
      const events = match.step(match.state.tick > 0 && match.state.tick % 240 === 0 ? [{ type: 'launch', player: 1, target: 0 }] : []);
      shots += events.filter((e) => e.type === 'shot').length;
      deaths += events.filter((e) => e.type === 'death').length;
      if (!checkedTroop && match.state.troops.length > 0) {
        expect(Object.keys(match.state.troops[0])).toEqual(['uid', 'id', 'player', 'target', 'hp', 'from', 'to', 'progress']);
        checkedTroop = true;
      }
    }
    expect(checkedTroop).toBe(true);
    expect([shots, deaths, fingerprint(match.state)]).toEqual([14, 3, '00abcb25']);
  });
});
