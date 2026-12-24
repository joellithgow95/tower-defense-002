import { describe, expect, it } from 'vitest';
import { defaultConfig } from '../src/core/maps';
import { Match, fingerprint, runReplay } from '../src/core/match';
import { CELL, createMatch, step } from '../src/core/sim';
import type { Config, State, TargetingStrategy } from '../src/core/types';
import { problems } from '../src/core/validate';

function combatConfig(targeting?: TargetingStrategy): Config {
  const cfg = structuredClone(defaultConfig);
  cfg.teams = [0, 0, 1];
  cfg.map = {
    name: 'Combat test',
    rows: ['...........', '...........', '1.........3', '...........', '2..........'],
    startingTowers: [{ player: 0, id: 'archer', x: 4, y: 2 }],
  };
  cfg.content.towers.archer = { label: 'Test Tower', kind: 'shooter', cost: 20, range: 2500, fireTicks: 48, damage: 2, targeting };
  return cfg;
}

function readyTower(cfg: Config): State {
  const s = createMatch(cfg);
  s.towers[0].timer = 1;
  return s;
}

function addTroop(s: State, uid: number, player: number, hp: number, x: number, y: number, progress = 0) {
  const from = y * s.width + x;
  s.troops.push({ uid, player, hp, id: 'soldier', target: player === 2 ? 0 : 2, from, to: from - 1, progress });
}

describe('shooter targeting', () => {
  it.each([undefined, 'nearest'] as const)('picks the nearest living enemy (targeting %s)', (targeting) => {
    const cfg = combatConfig(targeting), s = readyTower(cfg);
    addTroop(s, 101, 2, 20, 6, 2); // Farther enemy (and more health).
    addTroop(s, 102, 1, 20, 4, 1); // Allied troop.
    addTroop(s, 103, 0, 20, 4, 3); // Own troop.
    addTroop(s, 104, 2, 0, 4, 1); // Dead troop.
    addTroop(s, 105, 2, 6, 5, 2); // Nearest living enemy.
    const events = step(s, cfg);
    expect(events).toEqual([{ type: 'shot', from: s.towers[0].cell, target: 105, x: 5 * CELL, y: 2 * CELL }]);
    expect(s.troops.find((t) => t.uid === 105)?.hp).toBe(4);
    expect(s.troops.filter((t) => t.uid < 104).map((t) => t.hp)).toEqual([20, 20, 20]);
    expect(s.gold[0]).toBe(cfg.rules.startingGold);
    expect(s.towers[0].timer).toBe(48);
  });

  it('keeps state order when enemy distances tie', () => {
    const cfg = combatConfig(), s = readyTower(cfg);
    addTroop(s, 900, 2, 6, 4, 1);
    addTroop(s, 100, 2, 20, 4, 3);
    expect(step(s, cfg)).toEqual([expect.objectContaining({ type: 'shot', target: 900 })]);
  });

  it('can choose the strongest enemy by remaining health; equal health keeps state order', () => {
    const cfg = combatConfig('strongest'), s = readyTower(cfg);
    addTroop(s, 100, 2, 4, 5, 2);
    addTroop(s, 900, 2, 20, 6, 2);
    addTroop(s, 101, 2, 20, 4, 3);
    addTroop(s, 102, 1, 30, 4, 1); // High-health ally is ineligible.
    expect(step(s, cfg)).toEqual([expect.objectContaining({ type: 'shot', target: 900 })]);
  });

  it.each(['nearest', 'strongest'] as const)('includes the range boundary, but never a troop beyond it (%s)', (targeting) => {
    const cfg = combatConfig(targeting), s = readyTower(cfg);
    // One distance unit outside and exactly 2.5 cells left of the tower, respectively.
    addTroop(s, 101, 2, 30, 2, 2, CELL / 2 + 1);
    addTroop(s, 102, 2, 6, 2, 2, CELL / 2);
    expect(step(s, cfg)).toEqual([{ type: 'shot', from: s.towers[0].cell, target: 102, x: CELL * 3 / 2, y: 2 * CELL }]);
    expect(s.troops.find((t) => t.uid === 101)?.hp).toBe(30);
  });

  it('tries again the next tick when no enemy is in range', () => {
    const cfg = combatConfig(), s = readyTower(cfg);
    addTroop(s, 101, 2, 6, 2, 2, CELL / 2 + 1);
    expect(step(s, cfg)).toEqual([]);
    expect(s.towers[0].timer).toBe(1);
  });
});

describe('troop damage', () => {
  it('pays the first tower to kill a troop, emits shot then death, and removes the target before the next tower fires', () => {
    const cfg = combatConfig();
    cfg.map.startingTowers.push({ player: 1, id: 'archer', x: 4, y: 3 });
    const s = readyTower(cfg);
    s.towers[1].timer = 1;
    addTroop(s, 101, 2, 2, 5, 2);
    const events = step(s, cfg);
    expect(events).toEqual([
      { type: 'shot', from: s.towers[0].cell, target: 101, x: 5 * CELL, y: 2 * CELL },
      { type: 'death', player: 2, x: 5 * CELL, y: 2 * CELL },
    ]);
    expect(s.troops).toEqual([]);
    expect(s.gold).toEqual([cfg.rules.startingGold + cfg.content.troops.soldier.bounty, cfg.rules.startingGold, cfg.rules.startingGold]);
    expect(s.towers[1].timer).toBe(1);
  });
});

describe('targeting content and replay', () => {
  it('accepts both targeting options and gives a helpful error for an invalid option or a spawner with targeting', () => {
    const cfg = combatConfig('strongest');
    expect(problems(cfg)).toEqual([]);
    expect(problems(combatConfig('nearest'))).toEqual([]);
    cfg.content.towers.archer = JSON.parse(JSON.stringify({ ...cfg.content.towers.archer, targeting: 'fastest' }));
    cfg.content.towers.barracks = JSON.parse(JSON.stringify({ ...cfg.content.towers.barracks, targeting: 'nearest' }));
    expect(problems(cfg)).toEqual([
      'content/towers.json → archer: "targeting" must be "nearest" or "strongest". Leave it out for nearest.',
      'content/towers.json → barracks: only shooters can have "targeting". Remove it from this spawner.',
    ]);
  });

  it.each([undefined, 'strongest'] as const)('replays combat exactly with targeting %s', (targeting) => {
    const cfg = structuredClone(defaultConfig);
    cfg.map = {
      name: 'Combat replay',
      rows: ['...........', '...........', '1.........2', '...........', '...........'],
      startingTowers: [{ player: 0, id: 'archer', x: 4, y: 1 }, { player: 1, id: 'barracks', x: 9, y: 1 }],
    };
    const archer = cfg.content.towers.archer;
    if (archer.kind === 'shooter' && targeting !== undefined) archer.targeting = targeting;
    const match = new Match(cfg);
    let shots = 0, deaths = 0;
    while (match.state.tick < 1200) {
      const events = match.step(match.state.tick > 0 && match.state.tick % 240 === 0 ? [{ type: 'launch', player: 1, target: 0 }] : []);
      shots += events.filter((e) => e.type === 'shot').length;
      deaths += events.filter((e) => e.type === 'death').length;
    }
    const replay = JSON.parse(JSON.stringify(match.replay()));
    expect(replay.config.content.towers.archer.targeting).toBe(targeting);
    expect(fingerprint(runReplay(replay))).toBe(fingerprint(match.state));
    expect(shots).toBeGreaterThan(0);
    expect(deaths).toBeGreaterThan(0);
    if (targeting === undefined) {
      // Measured on the pre-refactor simulation, version 5 replay format.
      expect([shots, deaths, fingerprint(match.state)]).toEqual([14, 3, '00abcb25']);
    }
  });
});

describe('shooter towers attacking enemy buildings', () => {
  it('prioritizes enemy troops first, then damages and destroys enemy buildings with health while ignoring allies and ruins', () => {
    const cfg = combatConfig();
    cfg.content.towers.barracks = { ...cfg.content.towers.barracks, health: 4 };
    cfg.map.startingTowers = [
      { player: 0, id: 'archer', x: 4, y: 2 },
      { player: 1, id: 'barracks', x: 4, y: 1 }, // ally building (must never be shot)
      { player: 2, id: 'barracks', x: 5, y: 2 }, // enemy building in range (4 HP)
    ];
    const s = createMatch(cfg);
    s.towers[0].timer = 1;
    s.garrison[2].soldier = 4;

    // With an enemy troop in range, the archer shoots the troop first and leaves the enemy building untouched.
    addTroop(s, 500, 2, 10, 6, 2);
    const e1 = step(s, cfg);
    expect(e1).toContainEqual(expect.objectContaining({ type: 'shot', target: 500 }));
    expect(s.towers.find((t) => t.player === 2)?.hp).toBe(4);

    // Once no troop is in range, the archer shoots the enemy building (2 damage) and destroys it on the second shot.
    s.troops = [];
    s.towers[0].timer = 1;
    const e2 = step(s, cfg);
    expect(e2).toContainEqual(expect.objectContaining({ type: 'shot', tower: 3 }));
    expect(s.towers.find((t) => t.uid === 3)?.hp).toBe(2);
    expect(s.towers.find((t) => t.player === 1)?.hp).toBe(4);

    s.towers[0].timer = 1;
    const e3 = step(s, cfg);
    expect(e3).toContainEqual(expect.objectContaining({ type: 'shot', tower: 3 }));
    expect(e3).toContainEqual({ type: 'tower-destroyed', uid: 3, cell: 2 * s.width + 5, player: 2 });
    expect(s.towers.some((t) => t.uid === 3)).toBe(false);
    // Excess garrison from the destroyed enemy spawner is trimmed to 0.
    expect(s.garrison[2].soldier).toBe(0);
  });
});
