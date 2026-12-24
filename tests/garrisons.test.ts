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
import type { Config, GarrisonMechanicConfig, GameEvent, MapDef, TowerDef } from '../src/core/types';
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

    // Sell the blocking archer at (6,2): once demolished (3 ticks), the queued soldier emerges at (6,2)!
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

    // Sell blocking archer -> defender spawns immediately at (6,2) on the tick the wall clears!
    step(s, cfg, [{ type: 'sell', player: 0, x: 6, y: 2 }]);
    step(s, cfg);
    expect(s.troops).toHaveLength(1);
    expect(s.troops[0].stationCell).toBe(2 * 11 + 6);
    expect(s.troops[0].from).toBe(2 * 11 + 6);
  });

  it('refuses building a tower directly on top of a stationary defender', () => {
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
    expect(events).toContainEqual({
      type: 'refused',
      action: { type: 'build', player: 0, tower: 'archer', x: cell % s.width, y: Math.floor(cell / s.width) },
      reason: 'occupied',
    });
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
    patchShooter(cfg, 'archer', { fireTicks: 5, damage: 3 });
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
    expect(() => parseScenarioManifest({ ...baseManifest, mechanics: { garrisons: { ...BASE_GARRISONS, meleeDamage: 1.5 } } }))
      .toThrow('meleeDamage must be a whole number from 1 to 1000');
    expect(() => parseScenarioManifest({ ...baseManifest, mechanics: { garrisons: { ...BASE_GARRISONS, meleeTicks: 601 } } }))
      .toThrow('meleeTicks must be a whole number from 1 to 600');
    expect(() => parseScenarioManifest({ ...baseManifest, mechanics: { garrisons: { ...BASE_GARRISONS, localDefenders: 'yes' } } }))
      .toThrow('localDefenders must be true or false');
    expect(() => parseScenarioManifest({ ...baseManifest, mechanics: { garrisons: { ...BASE_GARRISONS, consumeCapacityWhileDeployed: 1 } } }))
      .toThrow('consumeCapacityWhileDeployed must be true or false');

    // validate.ts problems() checks direct Config.garrisons mutations too.
    const cfg = configForScenario('garrison-outpost', { map: 'rocky-pass', mode: 'duel' });
    cfg.garrisons!.localCapacity = 25;
    cfg.garrisons!.guardRadius = 100;
    cfg.garrisons!.meleeTicks = 0;
    const found = problems(cfg).join(' ');
    expect(found).toContain('"localCapacity" must be a whole number from 1 to 20');
    expect(found).toContain('"guardRadius" must be a whole number from 500 to 10000');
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
});

describe('zero impact on default scenario and legacy replays', () => {
  it('adds no extra keys to default Config, State, Tower, or Troop and preserves combat fingerprint 00abcb25', () => {
    const legacy: Config = { map: maps[defaultChoice.map], rules: gameRules, content, teams: [...modes.duel.teams] };
    const defaultCfg = configFor(defaultChoice);
    const defaultScenarioCfg = configForScenario('default', defaultChoice);
    expect(defaultCfg).toEqual(legacy);
    expect(defaultScenarioCfg).toEqual(legacy);
    expect('garrisons' in defaultCfg).toBe(false);
    expect('garrisons' in defaultScenarioCfg).toBe(false);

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
