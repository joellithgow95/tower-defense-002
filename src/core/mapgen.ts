/**
 * Deterministic procedural map materialization (randomized winding rivers & rock formations).
 * Pure integer math only: the same map + seed always yields the exact same board across browsers,
 * reconnects, spectators, and replays.
 */
import type { Config, MapDef } from './types';

function createRng(seed: number) {
  let state = (Math.trunc(seed) ^ 0x9e3779b9) >>> 0;
  const nextU32 = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
  return (bound: number) => (bound <= 1 ? 0 : nextU32() % bound);
}

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;

const isWalkableChar = (ch: string, treatShallowsAsFlooded: boolean) =>
  ch === '.' || ch === '=' || /[1-9]/.test(ch) || (!treatShallowsAsFlooded && ch === ',');

/** Verify every castle can reach every other castle and every starting tower has a reachable open exit. */
function isLayoutConnected(
  cells: string[],
  width: number,
  height: number,
  castles: number[],
  towerCells: Set<number>,
  treatShallowsAsFlooded = false,
): boolean {
  if (castles.length < 2) return true;
  const visited = new Uint8Array(width * height);
  const queue: number[] = [castles[0]];
  visited[castles[0]] = 1;
  let head = 0;

  while (head < queue.length) {
    const c = queue[head++];
    const x = c % width, y = Math.floor(c / width);
    for (const [dx, dy] of DIRS) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const n = ny * width + nx;
      if (visited[n] || towerCells.has(n)) continue;
      if (!isWalkableChar(cells[n], treatShallowsAsFlooded)) continue;
      visited[n] = 1;
      queue.push(n);
    }
  }

  for (const c of castles) {
    if (!visited[c]) return false;
  }
  for (const tc of towerCells) {
    const x = tc % width, y = Math.floor(tc / width);
    let hasExit = false;
    for (const [dx, dy] of DIRS) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      if (visited[ny * width + nx]) { hasExit = true; break; }
    }
    if (!hasExit) return false;
  }
  return true;
}

/** Carve a meandering river of deep water (`~`) lined with floodable shallows (`,`) and causeway bridges (`=`). */
function carveRandomRiver(
  cells: string[],
  width: number,
  height: number,
  protectedCells: Set<number>,
  bridges: number,
  bankWidth: number,
  nextInt: (bound: number) => number,
) {
  const minCol = Math.min(4, Math.max(1, Math.floor(width / 3)));
  const maxCol = Math.max(minCol, width - 1 - minCol);
  // Start near the middle column with random lateral offset and slight curve drift.
  let col = Math.floor(width / 2) - 1 + nextInt(3);
  col = Math.max(minCol, Math.min(maxCol, col));
  const centerCols: number[] = [];

  for (let y = 0; y < height; y++) {
    if (y > 0) {
      const roll = nextInt(100);
      if (roll < 28 && col > minCol) col--;
      else if (roll >= 72 && col < maxCol) col++;
    }
    centerCols.push(col);
  }

  // Pick well-spaced bridge rows so north & south crossings always remain clear even during high-tide floods.
  const bridgeRows = new Set<number>();
  const count = Math.max(1, Math.min(bridges, Math.max(1, height - 2)));
  for (let i = 0; i < count; i++) {
    const bandStart = Math.max(1, Math.floor(((i * height) / count) + 1));
    const bandEnd = Math.min(height - 2, Math.floor((((i + 1) * height) / count) - 1));
    const row = bandEnd >= bandStart ? bandStart + nextInt(bandEnd - bandStart + 1) : Math.min(height - 2, Math.max(1, bandStart));
    bridgeRows.add(row);
  }

  const deepCells = new Set<number>();
  for (let y = 0; y < height; y++) {
    const cx = centerCols[y];
    const primary = y * width + cx;
    if (!protectedCells.has(primary) && cells[primary] === '.') {
      cells[primary] = '~';
      deepCells.add(primary);
    }
    // At bends or randomly (~35%), widen the river channel by 1 tile for organic flow.
    const prev = y > 0 ? centerCols[y - 1] : cx;
    const widenX = prev !== cx ? prev : (nextInt(100) < 35 ? cx + (nextInt(2) === 0 ? -1 : 1) : -1);
    if (widenX >= minCol && widenX <= maxCol) {
      const wide = y * width + widenX;
      if (!protectedCells.has(wide) && cells[wide] === '.') {
        cells[wide] = '~';
        deepCells.add(wide);
      }
    }
  }

  // Line deep water with floodable shallow banks (`,`) up to `bankWidth` Manhattan steps.
  let frontier = [...deepCells];
  for (let step = 0; step < bankWidth; step++) {
    const nextFrontier: number[] = [];
    for (const c of frontier) {
      const x = c % width, y = Math.floor(c / width);
      for (const [dx, dy] of DIRS) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const n = ny * width + nx;
        if (protectedCells.has(n) || cells[n] !== '.') continue;
        cells[n] = ',';
        nextFrontier.push(n);
      }
    }
    frontier = nextFrontier;
  }

  // Span each bridge row with solid causeway (`=`) across all river water & shallow bank tiles on that row.
  for (const y of bridgeRows) {
    let minX = width, maxX = -1;
    for (let x = 0; x < width; x++) {
      const ch = cells[y * width + x];
      if (ch === '~' || ch === ',') {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }
    if (maxX >= minX) {
      for (let x = minX; x <= maxX; x++) {
        const c = y * width + x;
        if (!protectedCells.has(c) && (cells[c] === '~' || cells[c] === ',' || cells[c] === '.')) {
          cells[c] = '=';
        }
      }
    }
  }
}

/**
 * Resolve any procedural terrain (`randomRiver`, `randomRocks`) into fixed `rows` using `seed`.
 * Maps without procedural specs are returned unchanged.
 */
export function materializeMap(map: MapDef, seed: number): MapDef {
  if (!map.randomRocks && !map.randomRiver) return map;

  const height = map.rows.length;
  const width = map.rows[0]?.length ?? 0;
  if (!width || !height) return map;

  const nextInt = createRng(seed);
  const cells = map.rows.join('').split('');
  const castles: number[] = [];
  for (let i = 0; i < cells.length; i++) {
    if (/[1-9]/.test(cells[i])) castles.push(i);
  }

  const protectedCells = new Set<number>();
  const clear = Math.max(1, map.randomRocks?.castleClearRadius ?? 1);
  for (const c of castles) {
    const cx = c % width, cy = Math.floor(c / width);
    for (let dy = -clear; dy <= clear; dy++) {
      for (let dx = -clear; dx <= clear; dx++) {
        const nx = cx + dx, ny = cy + dy;
        if (nx >= 0 && ny >= 0 && nx < width && ny < height) protectedCells.add(ny * width + nx);
      }
    }
  }

  const towerCells = new Set<number>();
  for (const t of map.startingTowers) {
    const c = t.y * width + t.x;
    towerCells.add(c);
    protectedCells.add(c);
    for (const [dx, dy] of DIRS) {
      const nx = t.x + dx, ny = t.y + dy;
      if (nx >= 0 && ny >= 0 && nx < width && ny < height) protectedCells.add(ny * width + nx);
    }
  }

  for (const m of map.machines ?? []) {
    for (const pos of m.at) protectedCells.add(pos.y * width + pos.x);
    const flat = m.opened.join('');
    for (let i = 0; i < flat.length; i++) if (flat[i] !== '-') protectedCells.add(i);
  }

  // 1. Carve procedural winding river first so rocks scatter cleanly on the dry banks.
  if (map.randomRiver) {
    carveRandomRiver(cells, width, height, protectedCells, map.randomRiver.bridges, map.randomRiver.bankWidth ?? 1, nextInt);
  }

  // 2. Scatter procedural rocks on remaining dry open ground while preserving connectivity (even during high tide!).
  if (map.randomRocks) {
    const spec = map.randomRocks;
    const eligible: number[] = [];
    for (let i = 0; i < cells.length; i++) {
      if (cells[i] === '.' && !protectedCells.has(i)) eligible.push(i);
    }

    const min = Math.max(0, spec.min);
    const max = Math.max(min, spec.max);
    const target = min + nextInt(max - min + 1);
    const placed: number[] = [];
    const eligibleSet = new Set(eligible);
    const hasRiver = !!map.randomRiver;

    while (placed.length < target && eligibleSet.size > 0) {
      let pick: number | null = null;
      // ~35% chance to grow an existing rock into a small natural outcrop for richer choke points.
      if (placed.length > 0 && nextInt(100) < 35) {
        const adjCandidates: number[] = [];
        for (const r of placed) {
          const rx = r % width, ry = Math.floor(r / width);
          for (const [dx, dy] of DIRS) {
            const nx = rx + dx, ny = ry + dy;
            if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
            const n = ny * width + nx;
            if (eligibleSet.has(n)) adjCandidates.push(n);
          }
        }
        if (adjCandidates.length > 0) {
          pick = adjCandidates[nextInt(adjCandidates.length)];
        }
      }
      if (pick === null) {
        const pool = [...eligibleSet];
        pick = pool[nextInt(pool.length)];
      }

      eligibleSet.delete(pick);
      cells[pick] = '#';
      if (
        isLayoutConnected(cells, width, height, castles, towerCells, false) &&
        (!hasRiver || isLayoutConnected(cells, width, height, castles, towerCells, true))
      ) {
        placed.push(pick);
      } else {
        cells[pick] = '.';
      }
    }
  }

  const rows: string[] = [];
  for (let y = 0; y < height; y++) rows.push(cells.slice(y * width, (y + 1) * width).join(''));
  const { randomRocks: _consumedRocks, randomRiver: _consumedRiver, ...rest } = map;
  return { ...rest, rows };
}

/** Return a copy of `config` with any procedural map terrain resolved deterministically from `seed`. */
export function withMapSeed(config: Config, seed: number): Config {
  if (!config.map.randomRocks && !config.map.randomRiver) return config;
  return { ...config, map: materializeMap(config.map, seed) };
}
