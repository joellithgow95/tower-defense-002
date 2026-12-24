import { describe, expect, it } from 'vitest';
import { createBot } from '../src/core/bot';
import { materializeMap, withMapSeed } from '../src/core/mapgen';
import { configFor, defaultConfig as cfg, maps } from '../src/core/maps';
import { Match, fingerprint, runReplay } from '../src/core/match';
import { blockedCells, cellCosts, distances, neighbours, nextStep, terrainAt } from '../src/core/grid';
import { CELL, checkBuild, createMatch, step, walkable } from '../src/core/sim';
import type { Action, Config, State } from '../src/core/types';
import { problems } from '../src/core/validate';

// Small boards with no castle no-build ring, so every cell can be tried.
const board = (rows: string[], startingTowers: Config['map']['startingTowers'] = []): Config =>
  ({ ...cfg, map: { name: 'test', startingTowers, rows }, rules: { ...cfg.rules, castleNoBuildRadius: 0, buildRadius: 6, startingGold: 1000 } });
const at = (s: State, x: number, y: number) => y * s.width + x;
const fly: Action = { type: 'spirit-mode', player: 0, mode: 'cursor' };

describe('terrain content', () => {
  it('has the six first kinds, in a fixed order', () => {
    expect(Object.keys(cfg.content.terrain)).toEqual(['ground', 'rock', 'shallows', 'deep', 'causeway', 'tree']);
  });
  it('explains a mistake in content/terrain.json in plain English', () => {
    const bad = structuredClone(cfg);
    bad.content.terrain.shallows.letter = '.';
    bad.content.terrain.deep.speedPercent = 50;
    bad.content.terrain.causeway.speedPercent = 500;
    const found = problems(bad);
    expect(found).toContain('content/terrain.json → shallows: its letter "." is already used by ground. Give each kind its own letter.');
    expect(found).toContain('content/terrain.json → deep: troops can\'t cross it, so remove "speedPercent".');
    expect(found).toContain('content/terrain.json → causeway: "speedPercent" must be a whole number from 25 to 200 (it is 500). Use 100 for normal speed.');
  });
  it('names the letters a map may use', () => {
    expect(problems(board(['1.w.2'])).join(' ')).toContain('"w" isn\'t a terrain letter. The letters are . (Ground), # (Rock), , (Shallows), ~ (Deep water), = (Causeway), T (Drowned tree), and 1, 2, 3...');
  });
  it('keeps starting buildings off terrain that can\'t be built on', () => {
    expect(problems(board(['1.~.2'], [{ player: 0, id: 'barracks', x: 2, y: 0 }])))
      .toContain('map "test": the starting barracks at x 2, y 0 is on Deep water, which can\'t be built on.');
  });
  it('needs a route between enemy castles over the map\'s terrain', () => {
    expect(problems(board(['1.~.2'])).join(' ')).toContain('castle 1 has no route to castle 2');
    expect(problems(board(['1.,.2']))).toEqual([]);
  });
});

describe('routes over terrain', () => {
  it('takes a longer dry route over a shorter wade when it is quicker', () => {
    // Straight through the shallows costs 22000; round by the ground below costs 16000.
    const wade = board(['#######', '1,,,,,2', '.......']);
    const s = createMatch(wade), cost = cellCosts(s, wade);
    const d = distances(s, s.bases[1], blockedCells(s, wade), cost);
    expect(nextStep(s, s.bases[0], s.bases[1], d, cost)).toBe(at(s, 0, 2));
    // On dry ground the straight route is shorter, so it goes straight.
    const dry = board(['#######', '1.....2', '.......']);
    const t = createMatch(dry), dryCost = cellCosts(t, dry);
    expect(nextStep(t, t.bases[0], t.bases[1], distances(t, t.bases[1], blockedCells(t, dry), dryCost), dryCost)).toBe(at(t, 1, 1));
  });
  it('breaks a tie by the fixed neighbour order: up, right, down, left', () => {
    const tie = board(['1.', '..', '.2']);
    const s = createMatch(tie), cost = cellCosts(s, tie);
    const d = distances(s, s.bases[1], blockedCells(s, tie), cost);
    expect(nextStep(s, s.bases[0], s.bases[1], d, cost)).toBe(at(s, 1, 0));
  });
  it('costs exactly 2000 a step on ground and rock, so the old maps keep their routes', () => {
    for (const id of ['rocky-pass', 'three-crowns', 'four-crossroads']) {
      const config = configFor({ map: id, mode: maps[id].modes[0] as never });
      const s = createMatch(config), blocked = blockedCells(s, config), cost = cellCosts(s, config);
      for (const goal of s.bases) {
        // Plain step counting, as routes were found before terrain.
        const steps = new Array<number>(blocked.length).fill(-1);
        steps[goal] = 0;
        const queue = [goal];
        for (let i = 0; i < queue.length; i++) {
          for (const n of neighbours(s, queue[i])) if (steps[n] === -1 && !blocked[n]) { steps[n] = steps[queue[i]] + 1; queue.push(n); }
        }
        expect(distances(s, goal, blocked, cost)).toEqual(steps.map((v) => (v < 0 ? -1 : v * 2000)));
      }
    }
  });
  it('lets troops cross Drowned Woods only by the causeway, never through deep water', () => {
    const dw = configFor({ map: 'drowned-woods', mode: 'duel' });
    const match = new Match(dw);
    const bots = [createBot(0, 3), createBot(1, 4)];
    let crossed = false;
    while (match.state.tick < 60 * 120 && match.state.winner === null) {
      match.step(bots.flatMap((b) => b(match.state, dw)));
      for (const t of match.state.troops) {
        expect(terrainAt(match.state, dw, t.to).troops).toBe(true);
        // The channel is columns 10 and 11.
        const x = t.to % match.state.width;
        if (x === 10 || x === 11) { crossed = true; expect(terrainAt(match.state, dw, t.to)).toBe(dw.content.terrain.causeway); }
      }
    }
    expect(crossed).toBe(true);
  });
});

describe('speed over terrain', () => {
  const troopAfterOneTick = (rows: string[], progress = 0) => {
    const config = board(rows);
    const s = createMatch(config);
    s.troops.push({ uid: 999, id: 'soldier', player: 0, target: 1, hp: 10, from: at(s, 1, 0), to: at(s, 2, 0), progress });
    step(s, config);
    return s.troops.find((t) => t.uid === 999)!.progress - progress;
  };
  it('halves a troop\'s speed in shallows', () => {
    const dry = troopAfterOneTick(['1....2']);
    expect(troopAfterOneTick(['1,,,,2'])).toBe(Math.floor((dry * 50) / 100));
  });
  it('uses the cell it left for the first half of a step, and the cell ahead for the second', () => {
    const dry = troopAfterOneTick(['1....2']);
    expect(troopAfterOneTick(['1.,..2'])).toBe(dry);
    expect(troopAfterOneTick(['1.,..2'], CELL / 2)).toBe(Math.floor((dry * 50) / 100));
  });
  it('slows a walking body in shallows', () => {
    const run = (rows: string[]) => {
      const config = board(rows);
      const s = createMatch(config);
      step(s, config, [{ type: 'spirit-move', player: 0, x: 1, y: 0 }]);
      return s.spirits[0].x;
    };
    expect(run(['1,,,,2'])).toBe(run(['1....2']));  // it stands on its castle, which is ground
    const config = board([',,,,,', '1...2']);
    const s = createMatch(config);
    s.spirits[0].y = 0;
    step(s, config, [{ type: 'spirit-move', player: 0, x: 1, y: 0 }]);
    expect(s.spirits[0].x).toBe(Math.floor((config.content.spirits.wisp.walkSpeed * 50) / 100));
  });
});

describe('what blocks', () => {
  it('stops troops and the walking body at deep water and trees, not at shallows or causeway', () => {
    const config = board(['.~T,=', '1...2']);
    const s = createMatch(config), blocked = blockedCells(s, config);
    expect([1, 2, 3, 4].map((x) => blocked[at(s, x, 0)])).toEqual([true, true, false, false]);
    expect([1, 2, 3, 4].map((x) => walkable(s, config, 0, at(s, x, 0)))).toEqual([false, false, true, true]);
  });
  it('builds on ground and shallows, never on rock, deep water, a causeway or a tree', () => {
    const config = board(['.#~=T,', '1....2']);
    const s = createMatch(config);
    step(s, config, [fly]);
    expect([0, 1, 2, 3, 4, 5].map((x) => checkBuild(s, config, 0, 'archer', x, 0)))
      .toEqual([null, 'cant-build-here', 'cant-build-here', 'cant-build-here', 'cant-build-here', null]);
  });
});

describe('procedural random rocks (Shattered Quarry)', () => {
  const countRocks = (rows: string[]) => rows.join('').split('').filter((c) => c === '#').length;

  it('deterministically varies rock count and placement across seeds while staying valid and connected', () => {
    const map = maps['shattered-quarry'];
    expect(map.randomRocks).toBeDefined();

    // Same seed -> exact same layout.
    const a = materializeMap(map, 12345);
    const b = materializeMap(map, 12345);
    expect(a.rows).toEqual(b.rows);
    expect(a.randomRocks).toBeUndefined();

    // Across 40 seeds, both rock count and rock placement vary, and every generated board passes problems().
    const counts = new Set<number>();
    const layouts = new Set<string>();
    for (let seed = 1; seed <= 40; seed++) {
      const seeded = withMapSeed(configFor({ map: 'shattered-quarry', mode: 'duel' }), seed);
      expect(problems(seeded)).toEqual([]);
      const n = countRocks(seeded.map.rows);
      expect(n).toBeGreaterThanOrEqual(map.randomRocks!.min);
      expect(n).toBeLessThanOrEqual(map.randomRocks!.max);
      counts.add(n);
      layouts.add(seeded.map.rows.join('\n'));
    }
    expect(counts.size).toBeGreaterThanOrEqual(5);
    expect(layouts.size).toBeGreaterThanOrEqual(35);
  });

  it('replays a randomized Shattered Quarry match to the exact same fingerprint', () => {
    const seeded = withMapSeed(configFor({ map: 'shattered-quarry', mode: 'duel' }), 777);
    const match = new Match(seeded);
    const bots = [createBot(0, 777), createBot(1, 778)];
    for (let i = 0; i < 60 * 10; i++) {
      match.step(bots.flatMap((bot) => bot(match.state, seeded)));
    }
    const replay = JSON.parse(JSON.stringify(match.replay()));
    expect(replay.config.map.rows).toEqual(seeded.map.rows);
    expect(fingerprint(runReplay(replay))).toBe(fingerprint(match.state));
  });

  it('generates Floodplain Crossing as a square 14x14 map with randomized winding river, bridges, shallow banks, and light rocks', () => {
    const map = maps['floodplain-crossing'];
    expect(map).toBeDefined();
    expect(map.rows).toHaveLength(14);
    expect(map.rows[0]).toHaveLength(14);
    expect(map.randomRiver).toBeDefined();
    expect(map.randomRocks).toBeDefined();

    // Same seed -> exact same layout.
    const a = materializeMap(map, 2026);
    const b = materializeMap(map, 2026);
    expect(a.rows).toEqual(b.rows);
    expect(a.randomRiver).toBeUndefined();
    expect(a.randomRocks).toBeUndefined();

    // Across 35 seeds, every map passes problems(), has deep river + shallow banks + bridges + 3..7 rocks, and varies widely.
    const layouts = new Set<string>();
    const riverSignatures = new Set<string>();
    for (let seed = 1; seed <= 35; seed++) {
      const seeded = withMapSeed(configFor({ map: 'floodplain-crossing', mode: 'duel' }), seed);
      expect(problems(seeded)).toEqual([]);
      const flat = seeded.map.rows.join('');
      expect(flat).toContain('~');
      expect(flat).toContain(',');
      expect(flat).toContain('=');
      const rocks = countRocks(seeded.map.rows);
      expect(rocks).toBeGreaterThanOrEqual(map.randomRocks!.min);
      expect(rocks).toBeLessThanOrEqual(map.randomRocks!.max);
      layouts.add(seeded.map.rows.join('\n'));
      riverSignatures.add(flat.replace(/[^~=]/g, '.'));
    }
    expect(layouts.size).toBeGreaterThanOrEqual(30);
    expect(riverSignatures.size).toBeGreaterThanOrEqual(20);
  });
});
