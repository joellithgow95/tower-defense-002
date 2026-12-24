import type { Config, State, TerrainDef } from './types';

/** Fixed neighbour order, so every browser breaks path ties the same way. */
export function neighbours(s: State, c: number): number[] {
  const x = c % s.width, y = Math.floor(c / s.width), out: number[] = [];
  if (y > 0) out.push(c - s.width);
  if (x < s.width - 1) out.push(c + 1);
  if (y < s.height - 1) out.push(c + s.width);
  if (x > 0) out.push(c - 1);
  return out;
}

/** The terrain kinds in content/terrain.json, in file order: `State.terrain` holds indexes into this list. */
export const terrainIds = (cfg: Config): string[] => Object.keys(cfg.content.terrain);
/** The kind of terrain on a cell. */
export const terrainAt = (s: State, cfg: Config, cell: number): TerrainDef => cfg.content.terrain[terrainIds(cfg)[s.terrain[cell]]];

/** The terrain kind index for each letter in a map file's rows. Castles (digits) stand on ground. */
export function terrainFromRows(cfg: Config, rows: string[]): number[] {
  const ids = terrainIds(cfg), ground = Math.max(0, ids.indexOf('ground'));
  const byLetter = new Map(ids.map((id, i) => [cfg.content.terrain[id].letter, i]));
  return [...rows.join('')].map((ch) => byLetter.get(ch) ?? ground);
}

/**
 * What it costs to route through half of a cell of this kind: 100000 / speedPercent, so ground costs 1000,
 * shallows at 50% cost 2000 and a causeway at 125% costs 800. 0 for kinds troops can't cross.
 */
export const kindCost = (def: TerrainDef) => (def.troops ? Math.floor(100_000 / (def.speedPercent ?? 100)) : 0);

/** Each cell's routing cost, from its terrain. */
export function cellCosts(s: State, cfg: Config): number[] {
  const costs = terrainIds(cfg).map((id) => kindCost(cfg.content.terrain[id]));
  return s.terrain.map((k) => costs[k]);
}

/** Each machine's changed cells, worked out once per map. Not part of the state, so it can't affect fingerprints. */
const machineCache = new WeakMap<object, { cell: number; closed: number; opened: number }[][]>();

/**
 * The cells machine `i` changes: each one's kind when the machine is closed (from the map's rows) and when it is open
 * (from its `opened` layer), in cell order.
 */
export function machineCells(cfg: Config, i: number): { cell: number; closed: number; opened: number }[] {
  let all = machineCache.get(cfg.map);
  if (!all) {
    const closed = terrainFromRows(cfg, cfg.map.rows);
    const ids = terrainIds(cfg);
    const byLetter = new Map(ids.map((id, k) => [cfg.content.terrain[id].letter, k]));
    all = (cfg.map.machines ?? []).map((m) => {
      const out: { cell: number; closed: number; opened: number }[] = [];
      [...m.opened.join('')].forEach((ch, cell) => {
        const kind = byLetter.get(ch);
        if (ch !== '-' && kind !== undefined) out.push({ cell, closed: closed[cell], opened: kind });
      });
      return out;
    });
    machineCache.set(cfg.map, all);
  }
  return all[i] ?? [];
}

/** A copy of the board's terrain with machine `i` drawn open or closed. Changes nothing. */
export function terrainWith(s: State, cfg: Config, i: number, open: boolean): number[] {
  const terrain = s.terrain.slice();
  for (const c of machineCells(cfg, i)) terrain[c.cell] = open ? c.opened : c.closed;
  return terrain;
}

/** Terrain troops can't cross, towers and castles. */
export function blockedCells(s: State, cfg: Config): boolean[] {
  const walk = terrainIds(cfg).map((id) => cfg.content.terrain[id].troops);
  const b = s.terrain.map((k) => !walk[k]);
  for (const t of s.towers) b[t.cell] = true;
  s.bases.forEach((base, p) => {
    if (!s.basePlaced || s.basePlaced[p]) b[base] = true;
  });
  return b;
}

/**
 * The cheapest cost from every walkable cell to `goal` (-1 = no route). The goal itself may be a wall.
 * A step from `a` to its neighbour `b` costs `cost[a] + cost[b]`, because a troop spends half the step in each cell.
 * Whole numbers only. The cheapest cost to a cell doesn't depend on the order ties leave the queue,
 * so every machine gets the same answer.
 */
export function distances(s: State, goal: number, blocked: boolean[], cost: number[]): number[] {
  const n = blocked.length;
  const d = new Array<number>(n).fill(-1);
  const best = new Array<number>(n).fill(-1);
  // A binary heap of `distance * n + cell`, so the smallest distance comes out first.
  const heap: number[] = [];
  const push = (key: number) => {
    let i = heap.length;
    heap.push(key);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (heap[parent] <= key) break;
      heap[i] = heap[parent];
      i = parent;
    }
    heap[i] = key;
  };
  const pop = () => {
    const top = heap[0], last = heap.pop()!;
    if (heap.length) {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        if (l >= heap.length) break;
        const m = l + 1 < heap.length && heap[l + 1] < heap[l] ? l + 1 : l;
        if (heap[m] >= last) break;
        heap[i] = heap[m];
        i = m;
      }
      heap[i] = last;
    }
    return top;
  };
  best[goal] = 0;
  push(goal);
  while (heap.length) {
    const key = pop(), c = key % n, dc = (key - c) / n;
    if (d[c] !== -1) continue;
    d[c] = dc;
    for (const nb of neighbours(s, c)) {
      if (blocked[nb] || d[nb] !== -1) continue;
      const nd = dc + cost[c] + cost[nb];
      if (best[nb] === -1 || nd < best[nb]) {
        best[nb] = nd;
        push(nd * n + nb);
      }
    }
  }
  return d;
}

/**
 * The next cell on a cheapest route. Works from a blocked cell too (a castle, or a spawner's own cell).
 * On a tie, the first neighbour in the fixed order (up, right, down, left) wins.
 */
export function nextStep(s: State, from: number, goal: number, d: number[], cost: number[]): number | null {
  let best: number | null = null, bestCost = 0;
  for (const n of neighbours(s, from)) {
    if (n === goal) return n;
    if (d[n] < 0) continue;
    const via = cost[n] + d[n];
    if (best === null || via < bestCost) { best = n; bestCost = via; }
  }
  return best;
}
