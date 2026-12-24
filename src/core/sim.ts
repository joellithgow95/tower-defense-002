/**
 * The whole game, with no graphics, clock or randomness.
 * Same config + same actions on the same ticks = the same match, on any machine.
 * Keep it that way: whole numbers only, and no Math.random, Date, sin, cos or sqrt.
 */
import { blockedCells, cellCosts, distances, machineCells, neighbours, nextStep, terrainAt, terrainFromRows, terrainIds, terrainWith } from './grid';
import { evaluateObjective } from './objectives';
import type { Action, Config, GameEvent, Player, Refusal, Spirit, SpiritDef, SpiritPowerDef, State, TargetingStrategy, Tower, Troop } from './types';

export const TICKS_PER_SECOND = 60;
/** The most castles a map may have. Each player needs a colour in src/game/models.ts. */
export const MAX_PLAYERS = 4;
/** Distance units per cell. A speed in thousandths of a cell per second is then also units per tick. */
export const CELL = 60_000;
const UNITS_PER_THOUSANDTH = CELL / 1000;
const CELL_SQ = CELL * CELL;
const MELEE_CONTACT = CELL / 2;
const MELEE_CONTACT_SQ = MELEE_CONTACT * MELEE_CONTACT;

/** Every player number, in order. */
export const players = (s: State): Player[] => s.bases.map((_, p) => p);
/** Still in the match: their castle stands. */
export const alive = (s: State, p: Player) => s.baseHealth[p] > 0;
/** Whether player `p` has a planted home castle (always true unless free-base-placement is active). */
export const hasBase = (s: State, p: Player) => !s.basePlaced || s.basePlaced[p] === true;
export const enemies = (s: State, a: Player, b: Player) => s.teams[a] !== s.teams[b];

/** Where each castle is in the map rows: player 0 is `1`, player 1 is `2`, and so on. */
export function castleCells(rows: string[]): number[] {
  const flat = rows.join(''), cells: number[] = [];
  for (let digit = 1; flat.includes(String(digit)); digit++) cells.push(flat.indexOf(String(digit)));
  return cells;
}

/** Wisp, Mire, Wisp, Mire: so in 2 v 2 each team has one of each. */
export const defaultSpirits = (count: number): string[] => Array.from({ length: count }, (_, p) => (p % 2 ? 'mire' : 'wisp'));
/** Each player's spirit id: the config's choice, or the default. */
/** A config with each player's chosen spirit. */
export const withSpirits = (config: Config, spirits: string[]): Config => ({ ...config, spirits: [...spirits] });
export const spiritIds = (cfg: Config): string[] => cfg.spirits ?? defaultSpirits(cfg.teams.length);
export const spiritDef = (s: State, cfg: Config, p: Player): SpiritDef => cfg.content.spirits[s.spirits[p].id];

export function createMatch(cfg: Config): State {
  const { map, rules, content, teams, spirits } = cfg;
  const height = map.rows.length, width = map.rows[0].length;
  const bases = castleCells(map.rows);
  const each = <T>(make: () => T) => bases.map(make);
  const s: State = {
    tick: 0, width, height,
    teams: [...teams],
    gold: each(() => rules.startingGold),
    baseHealth: each(() => rules.baseHealth),
    bases,
    terrain: terrainFromRows(cfg, map.rows),
    towers: [], troops: [],
    garrison: each(() => emptyGarrison(content)),
    departures: each(() => []),
    departTimer: each(() => 0),
    spirits: [],
    // Every machine starts closed: the board as the map's rows draw it.
    machines: (map.machines ?? []).map(() => ({ turn: 0, open: false, settle: 0 })),
    nextUid: 1, winner: null,
  };
  if (cfg.basePlacement) {
    s.basePlaced = bases.map(() => false);
  }
  // Every spirit starts standing on its castle (or spawn cell during free base placement), walking.
  const ids = spirits ?? defaultSpirits(teams.length);
  s.spirits = bases.map((cell, p): Spirit => {
    const x = (cell % width) * CELL, y = Math.floor(cell / width) * CELL;
    const spirit: Spirit = { id: ids[p], mode: 'walk', x, y, dx: 0, dy: 0, wispCell: cell, hold: null };
    // Keep Spirit keys identical to legacy state when the opt-in embodiment mechanic is inactive.
    if (cfg.embodiment) {
      spirit.avatar = {
        hp: cfg.embodiment.maxHealth,
        status: 'suspended',
        x,
        y,
        respawnTimer: 0,
        attackCooldown: 0,
        abilityCooldown: 0,
        undeployed: true,
      };
      if (cfg.embodiment.powers) spirit.avatar.powerCooldown = 0;
    }
    return spirit;
  });
  if (cfg.basePlacement) {
    // Convert fixed starting towers into starting gold so players place their opening spawners around their chosen castle.
    for (const t of map.startingTowers) {
      const def = cfg.content.towers[t.id];
      if (def && t.player in s.gold) s.gold[t.player] += def.cost;
    }
  } else {
    for (const t of map.startingTowers) addTower(s, cfg, t.id, t.player, t.y * width + t.x);
  }
  return s;
}

/** Every troop id at 0, always in the same order, so fingerprints match on every machine. */
const emptyGarrison = (content: Config['content']) => Object.fromEntries(Object.keys(content.troops).map((id) => [id, 0]));

/** How many of `troop` your castle can hold: the sum of `garrison` over your standing buildings that train it. */
export function garrisonRoom(s: State, cfg: Config, player: Player, troop: string): number {
  let room = 0;
  for (const t of s.towers) {
    const def = cfg.content.towers[t.id];
    if (t.player === player && t.demolish === 0 && def.kind === 'spawner' && def.troop === troop) room += def.garrison;
  }
  return room;
}

/**
 * First deterministic legal walkable orthogonal neighbor of `spawnerCell` (not blocked, walkable terrain).
 * When `toTarget` is provided, chooses the reachable exit with lowest route cost to the target castle
 * (ties broken by lowest cell index); otherwise returns the first legal exit in N/E/S/W order.
 * Returns null if every orthogonal neighbor is blocked or unreachable.
 */
export function spawnerExitCell(
  s: State,
  cfg: Config,
  spawnerCell: number,
  blocked: boolean[],
  toTarget?: number[],
): number | null {
  const legal = neighbours(s, spawnerCell).filter((n) => !blocked[n] && terrainAt(s, cfg, n).troops);
  if (!legal.length) return null;
  if (!toTarget) return legal[0];
  let best: number | null = null;
  let bestCost = 0;
  for (const n of legal) {
    if (toTarget[n] < 0) continue;
    const c = toTarget[n];
    if (best === null || c < bestCost || (c === bestCost && n < best)) {
      best = n;
      bestCost = c;
    }
  }
  return best;
}

/** Max persistent local defenders a spawner building may sustain when `cfg.garrisons?.localDefenders` is active. */
export function spawnerLocalCap(cfg: Config, towerId: string): number {
  const def = cfg.content.towers[towerId];
  if (!cfg.garrisons?.localDefenders || def.kind !== 'spawner') return 0;
  return Math.min(cfg.garrisons.localCapacity, def.garrison);
}

/** Active troops currently counting toward `towerUid`'s local defender capacity. */
export function spawnerDefenderCount(s: State, cfg: Config, towerUid: number): number {
  const consumeDeployed = cfg.garrisons?.consumeCapacityWhileDeployed ?? true;
  let count = 0;
  for (const t of s.troops) {
    if (t.hp <= 0 || t.homeTowerUid !== towerUid) continue;
    if (consumeDeployed || t.role === 'defend') count++;
  }
  return count;
}

/** Standing spawners owned by `player` that train `troop`, in ascending `uid` order. */
function standingSpawnersFor(s: State, cfg: Config, player: Player, troop: string): Tower[] {
  return s.towers
    .filter((t) => {
      const def = cfg.content.towers[t.id];
      return t.player === player && t.demolish === 0 && def.kind === 'spawner' && def.troop === troop;
    })
    .sort((a, b) => a.uid - b.uid);
}

/** Whether `cell` lies inside any standing hostile shooter tower's range. */
function inEnemyShooterRange(s: State, cfg: Config, player: Player, cell: number): boolean {
  const cx = (cell % s.width) * CELL, cy = Math.floor(cell / s.width) * CELL;
  for (const t of s.towers) {
    if (t.demolish > 0 || !alive(s, t.player) || !enemies(s, player, t.player)) continue;
    const def = cfg.content.towers[t.id];
    if (def.kind !== 'shooter') continue;
    const tx = (t.cell % s.width) * CELL, ty = Math.floor(t.cell / s.width) * CELL;
    const rangeSq = (def.range * UNITS_PER_THOUSANDTH) ** 2;
    if ((cx - tx) ** 2 + (cy - ty) ** 2 <= rangeSq) return true;
  }
  return false;
}

/** Pick a legal orthogonal exit/station cell around `spawnerCell`, preferring reachable exits out of enemy tower fire, then least crowded (N/E/S/W tiebreak). */
function pickDefenderStationCell(
  s: State,
  cfg: Config,
  spawnerCell: number,
  blocked: boolean[],
  owner?: Player,
  reachable?: number[],
): number | null {
  const legal = neighbours(s, spawnerCell).filter(
    (n) => !blocked[n] && terrainAt(s, cfg, n).troops && (!reachable || reachable[n] >= 0),
  );
  if (!legal.length) return null;
  let best = legal[0];
  let bestThreatened = true;
  let bestCount = Number.MAX_SAFE_INTEGER;
  for (const cell of legal) {
    const threatened = owner !== undefined && inEnemyShooterRange(s, cfg, owner, cell);
    let stationed = 0;
    for (const t of s.troops) {
      if (t.hp > 0 && t.role === 'defend' && t.stationCell === cell) stationed++;
    }
    if (
      (threatened !== bestThreatened && !threatened) ||
      (threatened === bestThreatened && stationed < bestCount)
    ) {
      best = cell;
      bestThreatened = threatened;
      bestCount = stationed;
    }
  }
  return best;
}

/** Clear any mutual 1v1 melee engagement on `t` cleanly. */
function disengageTroop(t: Troop, byUid: Map<number, Troop>, meleeTicks: number) {
  if (t.engagedWith !== undefined && t.engagedWith !== null) {
    const foe = byUid.get(t.engagedWith);
    if (foe && foe.engagedWith === t.uid) {
      foe.engagedWith = null;
      foe.meleeTimer = meleeTicks;
    }
  }
  t.engagedWith = null;
  t.meleeTimer = meleeTicks;
}

/** Deterministic anchor position for garrison mobilization orders when no explicit (x, y) is given. */
function garrisonAnchor(s: State, player: Player): { x: number; y: number; follow?: 'avatar' | 'spirit' } {
  const sp = s.spirits[player];
  if (sp.mode === 'embodied' && sp.avatar?.status === 'active') {
    return { x: sp.avatar.x, y: sp.avatar.y, follow: 'avatar' };
  }
  if (sp.mode === 'walk') {
    return { x: sp.x, y: sp.y, follow: 'spirit' };
  }
  return {
    x: (sp.wispCell % s.width) * CELL,
    y: Math.floor(sp.wispCell / s.width) * CELL,
  };
}

/** Nearest walkable (!blocked) cell to distance-unit point (x, y); lowest cell index breaks ties. */
function nearestWalkableCell(s: State, blocked: boolean[], x: number, y: number): number | null {
  const direct = cellOf(s, x, y);
  if (direct >= 0 && direct < blocked.length && !blocked[direct]) return direct;
  let best: number | null = null;
  let bestDist = 0;
  for (let cell = 0; cell < blocked.length; cell++) {
    if (blocked[cell]) continue;
    const dx = (cell % s.width) * CELL - x;
    const dy = Math.floor(cell / s.width) * CELL - y;
    const dist = dx * dx + dy * dy;
    if (best === null || dist < bestDist) {
      best = cell;
      bestDist = dist;
    }
  }
  return best;
}

/**
 * Mobilize standing or rallied local defenders belonging to `player` to march on `target`'s castle.
 * Clears any active melee engagements cleanly and preserves `homeTowerUid` for replenishment accounting.
 * Returns the number of mobilized troops.
 */
export function mobilizeDefenders(
  s: State,
  cfg: Config,
  player: Player,
  target: Player,
  filter?: (t: Troop) => boolean,
): number {
  const gar = cfg.garrisons;
  if (!gar?.localDefenders) return 0;
  const byUid = new Map<number, Troop>();
  for (const t of s.troops) byUid.set(t.uid, t);
  const candidates = s.troops
    .filter((t) => t.player === player && (t.role === 'defend' || t.role === 'rally') && t.hp > 0 && (!filter || filter(t)))
    .sort((a, b) => a.uid - b.uid);
  for (const t of candidates) {
    disengageTroop(t, byUid, gar.meleeTicks);
    t.role = 'march';
    t.target = target;
    delete t.rallyCell;
    delete t.rallyFollow;
  }
  return candidates.length;
}

/** Orphan surviving defenders whose home spawner was sold or destroyed, keeping their `stationCell` as their last post. */
function orphanDefenders(s: State, removedTowerUids: Set<number>) {
  if (!removedTowerUids.size) return;
  for (const t of s.troops) {
    if (t.homeTowerUid !== undefined && removedTowerUids.has(t.homeTowerUid)) {
      delete t.homeTowerUid;
    }
  }
}

function addTower(s: State, cfg: Config, id: string, player: Player, cell: number) {
  const def = cfg.content.towers[id];
  const tower: Tower = { uid: s.nextUid++, id, player, cell, demolish: 0, timer: def.kind === 'shooter' ? def.fireTicks : def.spawnTicks };
  // Keep Tower keys identical to legacy state when the scenario does not configure building health.
  if (def.health !== undefined) tower.hp = def.health;
  s.towers.push(tower);
}

/**
 * When a tower is placed on a tile where stationary troops (e.g. garrison defenders or rallied troops)
 * are standing, step them cleanly onto an open neighbor and update their station/rally cell.
 */
function displaceTroopsFromCell(s: State, cfg: Config, cell: number) {
  const affected = s.troops.filter(
    (t) =>
      t.hp > 0 &&
      ((t.from === cell && t.to === cell) ||
        t.stationCell === cell ||
        t.rallyCell === cell ||
        (t.to === cell && t.engagedWith !== undefined && t.engagedWith !== null)),
  );
  if (!affected.length) return;
  const blocked = blockedCells(s, cfg);
  const open = neighbours(s, cell).filter((n) => !blocked[n] && terrainAt(s, cfg, n).troops);
  const byUid = cfg.garrisons?.localDefenders ? new Map<number, Troop>(s.troops.map((t) => [t.uid, t])) : null;
  const towerByUid = cfg.garrisons?.localDefenders ? new Map<number, Tower>(s.towers.map((tw) => [tw.uid, tw])) : null;
  for (const t of affected) {
    if (byUid && cfg.garrisons && (t.from === cell || t.to === cell)) {
      disengageTroop(t, byUid, cfg.garrisons.meleeTicks);
    }
    const home = t.homeTowerUid !== undefined ? towerByUid?.get(t.homeTowerUid) : undefined;
    const nextStation = home ? pickDefenderStationCell(s, cfg, home.cell, blocked, t.player) : null;
    const fallback = open[0] ?? nearestWalkableCell(s, blocked, (cell % s.width) * CELL, Math.floor(cell / s.width) * CELL);
    if (t.from === cell && t.to === cell && fallback !== null) {
      if (open.includes(fallback)) {
        t.to = fallback;
        t.progress = 0;
      } else {
        t.from = fallback;
        t.to = fallback;
        t.progress = 0;
      }
    }
    if (t.stationCell === cell) {
      t.stationCell = nextStation ?? fallback ?? t.stationCell;
    }
    if (t.rallyCell === cell && fallback !== null) {
      t.rallyCell = fallback;
    }
  }
  for (const tw of s.towers) {
    if (tw.rallyCell === cell) {
      const next = open[0] ?? nearestWalkableCell(s, blocked, (cell % s.width) * CELL, Math.floor(cell / s.width) * CELL);
      if (next !== null) tw.rallyCell = next;
      else delete tw.rallyCell;
    }
  }
}

/** Cells apart, counting a diagonal step as one: a square ring around a cell. */
const cellsApart = (s: State, a: number, b: number) =>
  Math.max(Math.abs((a % s.width) - (b % s.width)), Math.abs(Math.floor(a / s.width) - Math.floor(b / s.width)));

/** Land spreads from your castle and standing buildings that project territory; buildings being sold no longer count. */
export function inTerritory(
  s: State,
  rules: Config['rules'],
  player: Player,
  cell: number,
  towers?: Config['content']['towers'],
): boolean {
  if (!hasBase(s, player)) return false;
  if (cellsApart(s, s.bases[player], cell) <= rules.buildRadius) return true;
  return s.towers.some(
    (t) =>
      t.player === player &&
      t.demolish === 0 &&
      towers?.[t.id]?.extendsTerritory !== false &&
      cellsApart(s, t.cell, cell) <= rules.buildRadius,
  );
}

/** Inside the ring around a standing enemy castle, where `player` may not build. */
export const nearEnemyCastle = (s: State, rules: Config['rules'], player: Player, cell: number) =>
  players(s).some((q) => alive(s, q) && hasBase(s, q) && enemies(s, player, q) && cellsApart(s, s.bases[q], cell) <= rules.castleNoBuildRadius);

/** The cost of the cheapest route from `from` to player `q`'s castle, or -1 if there is none. `from` may be a castle. */
function costTo(s: State, from: number, q: Player, toCastle: number[], cost: number[]): number {
  if (from === s.bases[q]) return 0;
  if (toCastle[from] >= 0) return toCastle[from];
  let best = -1;
  for (const n of neighbours(s, from)) {
    const d = n === s.bases[q] ? cost[from] + cost[n] : toCastle[n] >= 0 ? toCastle[n] + cost[from] + cost[n] : -1;
    if (d >= 0 && (best < 0 || d < best)) best = d;
  }
  return best;
}

/** The standing enemy of `player` with the quickest route from `from`; ties go to the lower player number. -1 if none. */
function nearestEnemy(s: State, player: Player, from: number, toCastles: number[][], cost: number[]): Player {
  let best = -1, bestSteps = -1;
  for (const q of players(s)) {
    if (!alive(s, q) || !hasBase(s, q) || !enemies(s, player, q)) continue;
    const steps = costTo(s, from, q, toCastles[q], cost);
    if (steps >= 0 && (bestSteps < 0 || steps < bestSteps)) { best = q; bestSteps = steps; }
  }
  return best;
}

/** Is `cell` within reach of where `player`'s spirit stands? Squared distances, like tower range. */
export function inReach(s: State, cfg: Config, player: Player, cell: number): boolean {
  const sp = s.spirits[player], reach = spiritDef(s, cfg, player).reach * UNITS_PER_THOUSANDTH;
  const dx = (cell % s.width) * CELL - sp.x, dy = Math.floor(cell / s.width) * CELL - sp.y;
  return dx * dx + dy * dy <= reach * reach;
}

/** Is any of machine `i`'s cells within reach of `player`'s spirit? */
export const machineInReach = (s: State, cfg: Config, player: Player, i: number) =>
  (cfg.map.machines?.[i]?.at ?? []).some(({ x, y }) => inReach(s, cfg, player, y * s.width + x));

/** The machine with a cell at x, y, or -1. */
export const machineAt = (cfg: Config, x: number, y: number) => (cfg.map.machines ?? []).findIndex((m) => m.at.some((c) => c.x === x && c.y === y));

/**
 * What a walking spirit can act on from where it stands, nearest first (the castle first on a tie).
 * Empty in cursor mode. A machine is listed by its nearest cell in reach; the `hold` action cranks it.
 */
export type Reachable = { kind: 'castle'; cell: number } | { kind: 'building'; cell: number } | { kind: 'machine'; cell: number; machine: number };
export function withinReach(s: State, cfg: Config, player: Player): Reachable[] {
  const sp = s.spirits[player];
  if (sp.mode !== 'walk' || !alive(s, player)) return [];
  const found: (Reachable & { d: number })[] = [];
  const distance = (cell: number) => ((cell % s.width) * CELL - sp.x) ** 2 + (Math.floor(cell / s.width) * CELL - sp.y) ** 2;
  if (inReach(s, cfg, player, s.bases[player])) found.push({ kind: 'castle', cell: s.bases[player], d: distance(s.bases[player]) });
  for (const t of s.towers) {
    if (t.player === player && t.demolish === 0 && inReach(s, cfg, player, t.cell)) found.push({ kind: 'building', cell: t.cell, d: distance(t.cell) });
  }
  (cfg.map.machines ?? []).forEach((m, machine) => {
    let best: { kind: 'machine'; cell: number; machine: number; d: number } | null = null;
    for (const { x, y } of m.at) {
      const cell = y * s.width + x;
      if (inReach(s, cfg, player, cell) && (!best || distance(cell) < best.d)) best = { kind: 'machine', cell, machine, d: distance(cell) };
    }
    if (best) found.push(best);
  });
  // A stable sort, and the castle went in first, so ties keep it in front.
  found.sort((a, b) => a.d - b.d);
  return found.map(({ d: _, ...thing }) => thing);
}

/** Route costs to every planted castle, for one board layout. */
const castleDistances = (s: State, blocked: boolean[], cost: number[]) =>
  s.bases.map((base, q) => (hasBase(s, q) ? distances(s, base, blocked, cost) : new Array<number>(s.width * s.height).fill(-1)));

/** Why planting a home castle at (x, y) would be refused, or null if legal. Changes nothing. */
export function checkPlaceBase(
  s: State,
  cfg: Config,
  player: Player,
  x: number,
  y: number,
  ignoreReach = false,
): Refusal | null {
  const bp = cfg.basePlacement;
  if (s.winner !== null) return 'game-over';
  if (!alive(s, player)) return 'knocked-out';
  if (!bp || hasBase(s, player)) return 'bad-move';
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= s.width || y >= s.height) return 'outside';
  const cell = y * s.width + x;
  const terr = terrainAt(s, cfg, cell);
  if (!terr.build || !terr.troops) return 'cant-build-here';
  if (s.towers.some((t) => t.cell === cell)) return 'occupied';
  if (players(s).some((q) => hasBase(s, q) && s.bases[q] === cell)) return 'occupied';
  if (!ignoreReach && !inReach(s, cfg, player, cell)) return 'out-of-reach';
  if (players(s).some((q) => alive(s, q) && hasBase(s, q) && enemies(s, player, q) && cellsApart(s, s.bases[q], cell) < bp.minEnemyDistance)) {
    return 'near-enemy-castle';
  }
  const blocked = blockedCells(s, cfg);
  blocked[cell] = true;
  const cost = cellCosts(s, cfg);
  for (const q of players(s)) {
    if (!alive(s, q) || !hasBase(s, q) || !enemies(s, player, q)) continue;
    const d = distances(s, s.bases[q], blocked, cost);
    if (nextStep(s, cell, s.bases[q], d, cost) === null) return 'blocks-route';
  }
  if (neighbours(s, cell).every((n) => blocked[n] || !terrainAt(s, cfg, n).troops)) return 'blocks-route';
  return null;
}

function placeBase(s: State, player: Player, cell: number, events: GameEvent[]) {
  s.bases[player] = cell;
  if (s.basePlaced) s.basePlaced[player] = true;
  s.spirits[player].wispCell = cell;
  events.push({ type: 'base-placed', player, cell });
}

/** Auto-plant any remaining unplanted players when the scouting countdown expires. */
function autoPlaceBases(s: State, cfg: Config, events: GameEvent[]) {
  const bp = cfg.basePlacement;
  if (!bp || !s.basePlaced || s.tick < bp.timeoutTicks) return;
  for (const p of players(s)) {
    if (!alive(s, p) || hasBase(s, p)) continue;
    const sp = s.spirits[p];
    let best: number | null = null;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let cell = 0; cell < s.width * s.height; cell++) {
      const x = cell % s.width, y = Math.floor(cell / s.width);
      if (checkPlaceBase(s, cfg, p, x, y, true) !== null) continue;
      const d = (x * CELL - sp.x) ** 2 + (y * CELL - sp.y) ** 2;
      if (d < bestDist || (d === bestDist && (best === null || cell < best))) {
        bestDist = d;
        best = cell;
      }
    }
    if (best === null) {
      const blocked = blockedCells(s, cfg);
      for (let cell = 0; cell < s.width * s.height; cell++) {
        const terr = terrainAt(s, cfg, cell);
        if (blocked[cell] || !terr.build || !terr.troops) continue;
        const d = ((cell % s.width) * CELL - sp.x) ** 2 + (Math.floor(cell / s.width) * CELL - sp.y) ** 2;
        if (d < bestDist) { bestDist = d; best = cell; }
      }
    }
    placeBase(s, p, best ?? s.bases[p], events);
  }
}

/** Why a build would be refused, or null if it is allowed. Changes nothing. */
export function checkBuild(s: State, cfg: Config, player: Player, id: string, x: number, y: number): Refusal | null {
  const def = cfg.content.towers[id];
  if (s.winner !== null) return 'game-over';
  if (!alive(s, player)) return 'knocked-out';
  if (!hasBase(s, player)) return 'needs-base';
  if (!def) return 'unknown-tower';
  if (!spiritDef(s, cfg, player).kit.includes(id)) return 'not-in-kit';
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= s.width || y >= s.height) return 'outside';
  const cell = y * s.width + x;
  if (!inTerritory(s, cfg.rules, player, cell, cfg.content.towers)) return 'not-your-land';
  if (nearEnemyCastle(s, cfg.rules, player, cell)) return 'near-enemy-castle';
  const blocked = blockedCells(s, cfg);
  if (!terrainAt(s, cfg, cell).build) return 'cant-build-here';
  if (blocked[cell]) return 'occupied';
  // Troops in the way back off (see moveTroops), unless one has just stepped out of a blocked cell (like its castle).
  if (s.troops.some((t) => t.to === cell && t.from !== cell && blocked[t.from])) return 'occupied';
  if (s.gold[player] < def.cost) return 'no-gold';

  // Nobody may be walled in: every standing castle needs a route to every standing enemy castle,
  // and every troop needs one to its target.
  blocked[cell] = true;
  if (
    s.troops.some((t) => t.from === cell && t.to === cell) &&
    neighbours(s, cell).every((n) => blocked[n] || !terrainAt(s, cfg, n).troops)
  ) {
    return 'blocks-route';
  }
  const cost = cellCosts(s, cfg);
  const toCastles = castleDistances(s, blocked, cost);
  const reaches = (from: number, q: Player) => nextStep(s, from, s.bases[q], toCastles[q], cost) !== null;
  for (const p of players(s)) {
    for (const q of players(s)) {
      if (p < q && alive(s, p) && alive(s, q) && hasBase(s, p) && hasBase(s, q) && enemies(s, p, q) && !reaches(s.bases[p], q)) return 'blocks-route';
    }
  }
  // A troop walking into the new building turns back to where it came from, so its route starts there.
  const stuckAfter = s.troops.filter((t) => alive(s, t.target) && !reaches(t.to === cell ? t.from : t.to, t.target));
  if (stuckAfter.length > 0) {
    // Only refuse if this build is what cut the troop off (never lock the whole board if an unrelated troop was already trapped).
    blocked[cell] = false;
    const beforeToCastles = castleDistances(s, blocked, cost);
    const reachedBefore = (from: number, q: Player) => nextStep(s, from, s.bases[q], beforeToCastles[q], cost) !== null;
    if (stuckAfter.some((t) => reachedBefore(t.to, t.target))) return 'blocks-route';
    blocked[cell] = true;
  }

  // A machine can change the board, so the castles must keep their routes with each machine in its other state too.
  // Otherwise a wall that is harmless now could jam a sluice for good (docs/gameplay/sluice.md).
  for (let i = 0; i < s.machines.length; i++) {
    const other = { ...s, terrain: terrainWith(s, cfg, i, !s.machines[i].open) };
    const otherBlocked = blockedCells(other, cfg);
    otherBlocked[cell] = true;
    const otherCost = cellCosts(other, cfg);
    const otherTo = castleDistances(other, otherBlocked, otherCost);
    for (const p of players(s)) {
      for (const q of players(s)) {
        if (p < q && alive(s, p) && alive(s, q) && hasBase(s, p) && hasBase(s, q) && enemies(s, p, q) && nextStep(other, s.bases[p], s.bases[q], otherTo[q], otherCost) === null) return 'blocks-sluice';
      }
    }
  }
  return null;
}

/** The only way terrain changes during a match. The view sees the event; routes see it on the same tick. */
export function setTerrain(s: State, cell: number, kind: number, events: GameEvent[]) {
  s.terrain[cell] = kind;
  events.push({ type: 'terrain', cell, kind });
}

/**
 * Change machine `i` to its other state, if that leaves every route open ("water holds back").
 * The whole machine changes at once, or not at all, so no half-changed board is ever seen.
 * Build checks already keep the castles' routes open in both states; this also waits for a troop
 * that could only get out through cells about to close.
 */
function flipMachine(s: State, cfg: Config, i: number, events: GameEvent[]): boolean {
  const m = s.machines[i];
  const next = { ...s, terrain: terrainWith(s, cfg, i, !m.open) };
  const blocked = blockedCells(next, cfg), cost = cellCosts(next, cfg), toCastles = castleDistances(next, blocked, cost);
  const reaches = (from: number, q: Player) => from === s.bases[q] || nextStep(next, from, s.bases[q], toCastles[q], cost) !== null;
  for (const p of players(s)) {
    for (const q of players(s)) {
      if (p < q && alive(s, p) && alive(s, q) && enemies(s, p, q) && !reaches(s.bases[p], q)) return false;
    }
  }
  // A troop heading into a cell that closes turns back, so its route starts where it came from.
  if (s.troops.some((t) => alive(s, t.target) && !reaches(blocked[t.to] && !blocked[t.from] ? t.from : t.to, t.target))) return false;
  for (const c of machineCells(cfg, i)) {
    const kind = m.open ? c.closed : c.opened;
    if (s.terrain[c.cell] !== kind) setTerrain(s, c.cell, kind, events);
  }
  m.open = !m.open;
  m.settle = cfg.content.machines[cfg.map.machines![i].kind].settleTicks;
  events.push({ type: 'machine', machine: i, open: m.open });
  return true;
}

/**
 * Turn each machine's wheel by the spirits holding it: each hand pushes one way, allies add up, and equal hands stall.
 * With nobody holding, it slips back toward the state it is in. Whole numbers: a hand moves it `slipTicks` a tick and
 * slipping `crankTicks`, so one hand takes exactly `crankTicks` ticks and a full slip exactly `slipTicks`.
 */
function runMachines(s: State, cfg: Config, events: GameEvent[]) {
  s.machines.forEach((m, i) => {
    const def = cfg.content.machines[cfg.map.machines![i].kind];
    const full = def.crankTicks * def.slipTicks;
    let hands = 0, net = 0;
    for (const p of players(s)) {
      const sp = s.spirits[p];
      if (!sp.hold || sp.hold.machine !== i) continue;
      // Walked out of reach, took off as the wisp, or fell: the hand comes off.
      if (!alive(s, p) || sp.mode !== 'walk' || !machineInReach(s, cfg, p, i)) { sp.hold = null; continue; }
      hands++;
      net += sp.hold.way;
    }
    if (m.settle > 0) { m.settle--; return; }
    if (!hands) m.turn = m.open ? Math.min(full, m.turn + def.crankTicks) : Math.max(0, m.turn - def.crankTicks);
    else m.turn = Math.min(full, Math.max(0, m.turn + net * def.slipTicks));
    // At the far end it changes, unless that would wall someone in: then it waits there, juddering, and tries again.
    if (m.open ? m.turn === 0 : m.turn === full) flipMachine(s, cfg, i, events);
  });
}

function apply(s: State, cfg: Config, a: Action, events: GameEvent[]) {
  const refuse = (reason: Refusal) => events.push({ type: 'refused', action: a, reason });
  if (!(a.player in s.bases)) return refuse('knocked-out');
  const spirit = s.spirits[a.player];
  if (a.type === 'build') {
    if (spirit.mode === 'embodied') {
      return refuse(s.winner !== null ? 'game-over' : !alive(s, a.player) ? 'knocked-out' : 'needs-spirit');
    }
    // A body at the wheel has its hands full.
    if (spirit.hold) return refuse('holding');
    const reason = checkBuild(s, cfg, a.player, a.tower, a.x, a.y);
    if (reason) return refuse(reason);
    const cell = a.y * s.width + a.x;
    // The wisp builds anywhere on your land; the walking body only within its reach.
    if (spirit.mode === 'walk' && !inReach(s, cfg, a.player, cell)) return refuse('out-of-reach');
    s.gold[a.player] -= cfg.content.towers[a.tower].cost;
    addTower(s, cfg, a.tower, a.player, cell);
    displaceTroopsFromCell(s, cfg, cell);
    // The build says where, so the wisp's every move need not be sent: it is seen where it built.
    if (spirit.mode === 'cursor') spirit.wispCell = cell;
    return;
  }
  if (s.winner !== null) return refuse('game-over');
  if (!alive(s, a.player)) return refuse('knocked-out');
  if (a.type === 'place-base') {
    const reason = checkPlaceBase(s, cfg, a.player, a.x, a.y);
    if (reason) return refuse(reason);
    placeBase(s, a.player, a.y * s.width + a.x, events);
    return;
  }
  if (a.type === 'spirit-mode') {
    if (a.mode !== 'walk' && !hasBase(s, a.player)) return refuse('needs-base');
    if (a.mode === 'embodied') {
      if (!cfg.embodiment || !spirit.avatar) return refuse('not-available');
      if (spirit.avatar.status === 'dead') return refuse('avatar-dead');
      if (spirit.avatar.undeployed) {
        spirit.avatar.x = spirit.x;
        spirit.avatar.y = spirit.y;
        delete spirit.avatar.undeployed;
      }
      spirit.mode = 'embodied';
      spirit.avatar.status = 'active';
      spirit.dx = 0;
      spirit.dy = 0;
      spirit.hold = null;
      return;
    }
    if (a.mode !== 'walk' && a.mode !== 'cursor') return refuse('bad-move');
    if (spirit.mode === 'embodied' && spirit.avatar && spirit.avatar.status === 'active') {
      spirit.avatar.status = 'suspended';
    }
    spirit.mode = a.mode;
    // The body rests while the wisp flies, so it doesn't drift off, and it lets go of any wheel.
    spirit.dx = 0;
    spirit.dy = 0;
    spirit.hold = null;
    return;
  }
  if (a.type === 'spirit-move') {
    if (![-1, 0, 1].includes(a.x) || ![-1, 0, 1].includes(a.y)) return refuse('bad-move');
    if (spirit.mode !== 'walk' && spirit.mode !== 'embodied') return refuse('needs-walk');
    spirit.dx = a.x;
    spirit.dy = a.y;
    // Walking off lets go of the wheel; a stop doesn't.
    if (a.x || a.y) spirit.hold = null;
    return;
  }
  if (a.type === 'hold') {
    if (![-1, 0, 1].includes(a.way)) return refuse('bad-move');
    if (a.way === 0) { spirit.hold = null; return; }
    if (!hasBase(s, a.player)) return refuse('needs-base');
    if (spirit.mode !== 'walk') return refuse('needs-walk');
    const machine = Number.isInteger(a.x) && Number.isInteger(a.y) ? machineAt(cfg, a.x, a.y) : -1;
    if (machine < 0) return refuse('no-machine');
    if (!machineInReach(s, cfg, a.player, machine)) return refuse('out-of-reach');
    spirit.hold = { machine, way: a.way };
    // Holding the wheel means standing at it.
    spirit.dx = 0;
    spirit.dy = 0;
    return;
  }
  if (a.type === 'avatar-attack') {
    const emb = cfg.embodiment;
    if (!emb || !spirit.avatar) return refuse('not-available');
    if (spirit.avatar.status === 'dead') return refuse('avatar-dead');
    if (spirit.mode !== 'embodied' || spirit.avatar.status !== 'active') return refuse('needs-embodied');
    if (spirit.avatar.attackCooldown > 0) return refuse('on-cooldown');
    const foe = avatarAttackTarget(s, cfg, a.player);
    if (foe) {
      const pos = troopPosition(s, foe);
      spirit.avatar.attackCooldown = emb.attackCooldownTicks;
      events.push({ type: 'avatar-attack', player: a.player, target: foe.uid, x: pos.x, y: pos.y });
      damageTroop(s, cfg, foe, emb.attackDamage, a.player, events);
      s.troops = s.troops.filter((t) => t.hp > 0);
      return;
    }
    const towerFoe = avatarAttackTowerTarget(s, cfg, a.player);
    if (!towerFoe) return refuse('no-target');
    const tx = (towerFoe.cell % s.width) * CELL, ty = Math.floor(towerFoe.cell / s.width) * CELL;
    spirit.avatar.attackCooldown = emb.attackCooldownTicks;
    events.push({ type: 'avatar-attack', player: a.player, target: -1, x: tx, y: ty, tower: towerFoe.uid });
    towerFoe.hp = Math.max(0, towerFoe.hp! - emb.attackDamage);
    if (towerFoe.hp <= 0) {
      const gone = new Set([towerFoe.uid]);
      s.towers = s.towers.filter((t) => t.uid !== towerFoe.uid);
      if (cfg.garrisons?.localDefenders) orphanDefenders(s, gone);
      const def = cfg.content.towers[towerFoe.id];
      if (def.kind === 'spawner') {
        s.garrison[towerFoe.player][def.troop] = Math.min(s.garrison[towerFoe.player][def.troop], garrisonRoom(s, cfg, towerFoe.player, def.troop));
      }
      events.push({ type: 'tower-destroyed', uid: towerFoe.uid, cell: towerFoe.cell, player: towerFoe.player });
    }
    return;
  }
  if (a.type === 'avatar-ability') {
    const emb = cfg.embodiment;
    if (!emb || !spirit.avatar || !emb.ability) return refuse('not-available');
    if (spirit.avatar.status === 'dead') return refuse('avatar-dead');
    if (spirit.mode !== 'embodied' || spirit.avatar.status !== 'active') return refuse('needs-embodied');
    if (spirit.avatar.abilityCooldown > 0) return refuse('on-cooldown');
    if (emb.ability !== 'ignite' || !cfg.fire) return refuse('not-available');
    const rangeSquared = ((emb.abilityRange ?? 0) * UNITS_PER_THOUSANDTH) ** 2;
    let target: Tower | null = null;
    if (a.x !== undefined || a.y !== undefined) {
      if (!Number.isInteger(a.x) || !Number.isInteger(a.y) || a.x! < 0 || a.y! < 0 || a.x! >= s.width || a.y! >= s.height) {
        return refuse('outside');
      }
      const cell = a.y! * s.width + a.x!;
      const atCell = s.towers.find(
        (t) => t.cell === cell && t.demolish === 0 && enemies(s, a.player, t.player) && isCombustible(cfg, t) && t.fire?.phase !== 'burning',
      );
      if (!atCell) return refuse('no-target');
      const tx = (atCell.cell % s.width) * CELL, ty = Math.floor(atCell.cell / s.width) * CELL;
      if ((tx - spirit.avatar.x) ** 2 + (ty - spirit.avatar.y) ** 2 > rangeSquared) return refuse('out-of-reach');
      target = atCell;
    } else {
      target = avatarIgniteTarget(s, cfg, a.player);
      if (!target) return refuse('no-target');
    }
    spirit.avatar.abilityCooldown = emb.abilityCooldownTicks ?? 1;
    if (target.fire?.phase === 'telegraph') {
      target.fire = { phase: 'burning', timer: 0, spreadTimer: cfg.fire.spreadTicks, burnTimer: cfg.fire.burnTickInterval };
      events.push({ type: 'fire', kind: 'ignite', uid: target.uid, cell: target.cell });
    } else {
      target.fire = { phase: 'telegraph', timer: cfg.fire.telegraphTicks, spreadTimer: 0, burnTimer: 0 };
      events.push({ type: 'fire', kind: 'telegraph', uid: target.uid, cell: target.cell });
    }
    events.push({ type: 'avatar-ability', player: a.player, ability: 'ignite', cell: target.cell });
    return;
  }
  if (a.type === 'avatar-power') {
    const emb = cfg.embodiment;
    const power = emb?.powers?.[spirit.id];
    if (!emb || !spirit.avatar || !power) return refuse('not-available');
    if (spirit.avatar.status === 'dead') return refuse('avatar-dead');
    if (spirit.mode !== 'embodied' || spirit.avatar.status !== 'active') return refuse('needs-embodied');
    if ((spirit.avatar.powerCooldown ?? 0) > 0) return refuse('on-cooldown');

    const radiusSq = (power.radius * UNITS_PER_THOUSANDTH) ** 2;
    const ax = spirit.avatar.x, ay = spirit.avatar.y;
    let troopsHit = 0;
    let towersHit = 0;

    // 1. Damage (and optionally slow) every hostile troop in radius in ascending uid order.
    const orderedTroops = s.troops
      .filter((t) => t.hp > 0 && enemies(s, a.player, t.player))
      .sort((u, v) => u.uid - v.uid);
    for (const t of orderedTroops) {
      const tp = troopPosition(s, t);
      if ((tp.x - ax) ** 2 + (tp.y - ay) ** 2 > radiusSq) continue;
      troopsHit++;
      if (power.troopDamage > 0) damageTroop(s, cfg, t, power.troopDamage, a.player, events);
      if (t.hp > 0 && power.slowTicks && power.slowPercent) {
        t.slowTimer = Math.max(t.slowTimer ?? 0, power.slowTicks);
        t.slowPercent = Math.min(t.slowPercent ?? 100, power.slowPercent);
      }
    }
    s.troops = s.troops.filter((t) => t.hp > 0);

    // 2. Damage (and optionally ignite wood) every standing hostile building in radius in ascending uid order.
    const orderedTowers = s.towers
      .filter((t) => alive(s, t.player) && enemies(s, a.player, t.player))
      .sort((u, v) => u.uid - v.uid);
    const destroyed: Tower[] = [];
    for (const t of orderedTowers) {
      const tx = (t.cell % s.width) * CELL, ty = Math.floor(t.cell / s.width) * CELL;
      if ((tx - ax) ** 2 + (ty - ay) ** 2 > radiusSq) continue;
      let hit = false;
      if (power.towerDamage > 0 && t.hp !== undefined) {
        t.hp = Math.max(0, t.hp - power.towerDamage);
        hit = true;
        if (t.hp <= 0) destroyed.push(t);
      }
      if ((t.hp === undefined || t.hp > 0) && power.ignitesWood && cfg.fire && t.demolish === 0 && isCombustible(cfg, t) && t.fire?.phase !== 'burning') {
        t.fire = { phase: 'burning', timer: 0, spreadTimer: cfg.fire.spreadTicks, burnTimer: cfg.fire.burnTickInterval };
        events.push({ type: 'fire', kind: 'ignite', uid: t.uid, cell: t.cell });
        hit = true;
      }
      if (hit) towersHit++;
    }
    if (destroyed.length > 0) {
      const gone = new Set(destroyed.map((t) => t.uid));
      s.towers = s.towers.filter((t) => !gone.has(t.uid));
      if (cfg.garrisons?.localDefenders) orphanDefenders(s, gone);
      for (const t of destroyed) {
        const def = cfg.content.towers[t.id];
        if (def.kind === 'spawner') {
          s.garrison[t.player][def.troop] = Math.min(s.garrison[t.player][def.troop], garrisonRoom(s, cfg, t.player, def.troop));
        }
        events.push({ type: 'tower-destroyed', uid: t.uid, cell: t.cell, player: t.player });
      }
    }

    spirit.avatar.powerCooldown = power.cooldownTicks;
    // Wisp's Wildfire Surge also scorches dry ground around the blast when Fire is enabled.
    if (power.ignitesWood && cfg.fire) {
      const center = cellOf(s, ax, ay);
      for (const c of [center, ...neighbours(s, center)]) {
        if (!s.towers.some((tw) => tw.cell === c)) {
          addGroundFire(s, cfg, c, GROUND_FIRE_COLLAPSE_TICKS);
        }
      }
    }
    events.push({ type: 'avatar-power', player: a.player, kind: power.kind, x: ax, y: ay, radius: power.radius, troopsHit, towersHit });
    return;
  }
  if (a.type === 'spawner-rally') {
    const gar = cfg.garrisons;
    if (!gar?.localDefenders) return refuse('not-available');
    if (!Number.isInteger(a.x) || !Number.isInteger(a.y) || a.x < 0 || a.y < 0 || a.x >= s.width || a.y >= s.height) return refuse('outside');
    const tower = s.towers.find((t) => t.cell === a.y * s.width + a.x && t.player === a.player && t.demolish === 0);
    if (!tower || cfg.content.towers[tower.id].kind !== 'spawner') return refuse('no-target');
    const byUid = new Map<number, Troop>(s.troops.map((t) => [t.uid, t]));
    const owned = s.troops.filter((t) => t.hp > 0 && t.homeTowerUid === tower.uid);

    if (a.target !== undefined) {
      if (!(a.target in s.bases) || !alive(s, a.target) || !hasBase(s, a.target) || !enemies(s, a.player, a.target)) return refuse('bad-target');
      tower.rallyTarget = a.target;
      delete tower.rallyCell;
      for (const t of owned) {
        if (t.role === 'defend' || t.role === 'rally') {
          disengageTroop(t, byUid, gar.meleeTicks);
          t.role = 'march';
          t.target = a.target;
          delete t.rallyCell;
          delete t.rallyFollow;
        }
      }
      events.push({ type: 'spawner-rally', player: a.player, uid: tower.uid, target: a.target });
      return;
    }

    if (a.destX !== undefined || a.destY !== undefined) {
      if (!Number.isInteger(a.destX) || !Number.isInteger(a.destY) || a.destX! < 0 || a.destY! < 0 || a.destX! >= s.width || a.destY! >= s.height) {
        return refuse('outside');
      }
      let dest = a.destY! * s.width + a.destX!;
      const blocked = blockedCells(s, cfg);
      if (blocked[dest] || !terrainAt(s, cfg, dest).troops) {
        const clickedTower = s.towers.find((t) => t.cell === dest && t.demolish === 0 && !enemies(s, a.player, t.player));
        if (!clickedTower) return refuse('bad-move');
        const candidates = adjacentWalkableCells(s, cfg, dest, blocked);
        if (!candidates.length) return refuse('bad-move');
        const sx = tower.cell % s.width, sy = Math.floor(tower.cell / s.width);
        candidates.sort((u, v) => {
          const du = ((u % s.width) - sx) ** 2 + (Math.floor(u / s.width) - sy) ** 2;
          const dv = ((v % s.width) - sx) ** 2 + (Math.floor(v / s.width) - sy) ** 2;
          return du - dv || u - v;
        });
        dest = candidates[0];
      }
      const dx = (dest % s.width) - (tower.cell % s.width);
      const dy = Math.floor(dest / s.width) - Math.floor(tower.cell / s.width);
      if ((dx * 1000) ** 2 + (dy * 1000) ** 2 > SPAWNER_RALLY_RANGE * SPAWNER_RALLY_RANGE) {
        return refuse('out-of-reach');
      }
      tower.rallyCell = dest;
      delete tower.rallyTarget;
      for (const t of owned) {
        if (t.role === 'defend' || t.role === 'rally' || t.role === 'march') {
          disengageTroop(t, byUid, gar.meleeTicks);
          t.role = 'defend';
          t.stationCell = dest;
          delete t.rallyCell;
          delete t.rallyFollow;
        }
      }
      events.push({ type: 'spawner-rally', player: a.player, uid: tower.uid, cell: dest });
      return;
    }

    // Reset to default nearby station around the spawner.
    delete tower.rallyCell;
    delete tower.rallyTarget;
    const blocked = blockedCells(s, cfg);
    const defaultStation = pickDefenderStationCell(s, cfg, tower.cell, blocked, a.player);
    for (const t of owned) {
      disengageTroop(t, byUid, gar.meleeTicks);
      t.role = 'defend';
      if (defaultStation !== null) t.stationCell = defaultStation;
      delete t.rallyCell;
      delete t.rallyFollow;
    }
    events.push({ type: 'spawner-rally', player: a.player, uid: tower.uid });
    return;
  }
  if (a.type === 'garrison-order') {
    const gar = cfg.garrisons;
    if (!gar?.localDefenders) return refuse('not-available');
    const rallyRadiusUnits = (gar.rallyRadius ?? gar.guardRadius) * UNITS_PER_THOUSANDTH;
    const rallyRadiusSq = rallyRadiusUnits * rallyRadiusUnits;
    const byUid = new Map<number, Troop>();
    for (const t of s.troops) byUid.set(t.uid, t);

    if (a.order === 'rally') {
      const blocked = blockedCells(s, cfg);
      let ax: number, ay: number, destCell: number, follow: 'avatar' | 'spirit' | undefined;
      if (a.x !== undefined || a.y !== undefined) {
        if (!Number.isInteger(a.x) || !Number.isInteger(a.y) || a.x! < 0 || a.y! < 0 || a.x! >= s.width || a.y! >= s.height) {
          return refuse('outside');
        }
        const cell = a.y! * s.width + a.x!;
        if (blocked[cell]) return refuse('bad-move');
        ax = a.x! * CELL;
        ay = a.y! * CELL;
        destCell = cell;
        follow = undefined;
      } else {
        const anchor = garrisonAnchor(s, a.player);
        ax = anchor.x;
        ay = anchor.y;
        follow = anchor.follow;
        const nearest = nearestWalkableCell(s, blocked, ax, ay);
        if (nearest === null) return refuse('bad-move');
        destCell = nearest;
      }
      const recruited = s.troops
        .filter((t) => {
          if (t.player !== a.player || t.hp <= 0 || (t.role !== 'defend' && t.role !== 'rally')) return false;
          const pos = troopPosition(s, t);
          return (pos.x - ax) ** 2 + (pos.y - ay) ** 2 <= rallyRadiusSq;
        })
        .sort((u, v) => u.uid - v.uid);
      if (!recruited.length) return refuse('no-target');
      for (const t of recruited) {
        disengageTroop(t, byUid, gar.meleeTicks);
        t.role = 'rally';
        t.rallyCell = destCell;
        if (follow) t.rallyFollow = follow;
        else delete t.rallyFollow;
      }
      events.push({ type: 'garrison-order', player: a.player, order: 'rally', count: recruited.length, cell: destCell });
      return;
    }

    if (a.order === 'defend') {
      const recalled = s.troops
        .filter((t) => t.player === a.player && t.hp > 0 && (t.role === 'rally' || (t.role === 'march' && t.stationCell !== undefined)))
        .sort((u, v) => u.uid - v.uid);
      if (!recalled.length) return refuse('no-target');
      for (const t of recalled) {
        disengageTroop(t, byUid, gar.meleeTicks);
        t.role = 'defend';
        delete t.rallyCell;
        delete t.rallyFollow;
      }
      events.push({ type: 'garrison-order', player: a.player, order: 'defend', count: recalled.length });
      return;
    }

    if (a.order === 'assault') {
      if (a.target === undefined || !(a.target in s.bases) || !alive(s, a.target) || !hasBase(s, a.target) || !enemies(s, a.player, a.target)) {
        return refuse('bad-target');
      }
      let selected = s.troops
        .filter((t) => t.player === a.player && t.hp > 0 && t.role === 'rally')
        .sort((u, v) => u.uid - v.uid);
      if (!selected.length) {
        let ax: number, ay: number;
        if (a.x !== undefined || a.y !== undefined) {
          if (!Number.isInteger(a.x) || !Number.isInteger(a.y) || a.x! < 0 || a.y! < 0 || a.x! >= s.width || a.y! >= s.height) {
            return refuse('outside');
          }
          ax = a.x! * CELL;
          ay = a.y! * CELL;
        } else {
          const anchor = garrisonAnchor(s, a.player);
          ax = anchor.x;
          ay = anchor.y;
        }
        selected = s.troops
          .filter((t) => {
            if (t.player !== a.player || t.hp <= 0 || t.role !== 'defend') return false;
            const pos = troopPosition(s, t);
            return (pos.x - ax) ** 2 + (pos.y - ay) ** 2 <= rallyRadiusSq;
          })
          .sort((u, v) => u.uid - v.uid);
      }
      if (!selected.length) return refuse('no-target');
      for (const t of selected) {
        disengageTroop(t, byUid, gar.meleeTicks);
        t.role = 'march';
        t.target = a.target;
        delete t.rallyCell;
        delete t.rallyFollow;
      }
      events.push({ type: 'garrison-order', player: a.player, order: 'assault', count: selected.length, target: a.target });
      return;
    }

    return refuse('bad-move');
  }
  // Launching works in any mode; selling requires overhead spirit mode (walk or cursor).
  if (a.type === 'launch') {
    if (!hasBase(s, a.player)) return refuse('needs-base');
    if (!(a.target in s.bases) || !alive(s, a.target) || !hasBase(s, a.target) || !enemies(s, a.player, a.target)) return refuse('bad-target');
    const garrison = s.garrison[a.player];
    const spawnerOrigin = cfg.garrisons?.spawnOrigin === 'spawner';
    let count = 0;
    // They leave in content/troops.json order.
    for (const id of Object.keys(garrison)) {
      const queued = garrison[id];
      if (queued > 0) {
        const spawners = spawnerOrigin ? standingSpawnersFor(s, cfg, a.player, id) : [];
        for (let i = 0; i < queued; i++) {
          if (spawners.length > 0) {
            s.departures[a.player].push({ id, target: a.target, sourceTowerUid: spawners[i % spawners.length].uid });
          } else {
            s.departures[a.player].push({ id, target: a.target });
          }
        }
        count += queued;
        garrison[id] = 0;
      }
    }
    // When local defenders are enabled and castle garrison is empty, launching mobilizes standing defenders.
    if (!count && cfg.garrisons?.localDefenders) {
      count += mobilizeDefenders(s, cfg, a.player, a.target);
    }
    if (!count) return refuse('empty-garrison');
    if (s.departures[a.player].length > 0 && s.departTimer[a.player] === 0) s.departTimer[a.player] = 1;
    events.push({ type: 'launched', player: a.player, target: a.target, count });
  } else if (a.type === 'sell') {
    if (spirit.mode === 'embodied') return refuse('needs-spirit');
    if (spirit.mode !== 'walk') return refuse('needs-walk');
    if (spirit.hold) return refuse('holding');
    const tower = s.towers.find((t) => t.cell === a.y * s.width + a.x && t.player === a.player && t.demolish === 0);
    if (!tower) return refuse('nothing-to-sell');
    if (!inReach(s, cfg, a.player, tower.cell)) return refuse('out-of-reach');
    if (tower.fire?.phase === 'burning') return refuse('burning');
    tower.demolish = cfg.rules.demolishTicks;
  } else if (a.type === 'repair') {
    if (spirit.mode === 'embodied') return refuse('needs-spirit');
    if (spirit.mode !== 'walk') return refuse('needs-walk');
    if (spirit.hold) return refuse('holding');
    if (!Number.isInteger(a.x) || !Number.isInteger(a.y) || a.x < 0 || a.y < 0 || a.x >= s.width || a.y >= s.height) return refuse('outside');
    const tower = s.towers.find((t) => t.cell === a.y * s.width + a.x && alive(s, t.player) && !enemies(s, a.player, t.player) && t.demolish === 0);
    if (!tower) return refuse('no-target');
    if (!inReach(s, cfg, a.player, tower.cell)) return refuse('out-of-reach');
    if (tower.fire?.phase === 'burning') return refuse('burning');
    const maxHp = cfg.content.towers[tower.id].health;
    if (tower.hp === undefined || maxHp === undefined) return refuse('not-available');
    if (tower.hp >= maxHp) return refuse('full-health');
    const missing = maxHp - tower.hp;
    const maxAffordableHp = s.gold[a.player] * 2;
    if (maxAffordableHp <= 0) return refuse('no-gold');
    const healed = Math.min(REPAIR_CHUNK_HP, missing, maxAffordableHp);
    const cost = Math.max(1, Math.ceil(healed / 2));
    s.gold[a.player] -= cost;
    tower.hp += healed;
    events.push({ type: 'repaired', player: a.player, uid: tower.uid, cell: tower.cell, amount: healed, cost });
  }
}

/** A troop's full health, after its spirit's passive. Whole numbers, rounded down. */
export const troopHealth = (s: State, cfg: Config, p: Player, id: string) =>
  Math.max(1, Math.floor((cfg.content.troops[id].health * (spiritDef(s, cfg, p).troopHealthPercent ?? 100)) / 100));
/** A troop's speed, after its spirit's passive and any active slow debuff. */
const troopSpeed = (s: State, cfg: Config, t: Troop) => {
  const base = Math.floor((cfg.content.troops[t.id].speed * (spiritDef(s, cfg, t.player).troopSpeedPercent ?? 100)) / 100);
  return t.slowPercent !== undefined && (t.slowTimer ?? 0) > 0 ? Math.max(1, Math.floor((base * t.slowPercent) / 100)) : base;
};

/** The signature AoE power configured for `player`'s spirit, if any. */
export function avatarPowerFor(s: State, cfg: Config, player: Player): SpiritPowerDef | null {
  const sp = s.spirits[player];
  if (!sp || !cfg.embodiment?.powers) return null;
  return cfg.embodiment.powers[sp.id] ?? null;
}

/** Create a marching troop; omits garrison-specific fields unless `cfg.garrisons?.localDefenders` is active. */
function spawnMarchTroop(s: State, cfg: Config, player: Player, id: string, target: Player, from: number, to: number) {
  const troop: Troop = {
    uid: s.nextUid++,
    id,
    player,
    target,
    hp: troopHealth(s, cfg, player, id),
    from,
    to,
    progress: 0,
  };
  if (cfg.garrisons?.localDefenders) {
    troop.role = 'march';
    troop.engagedWith = null;
    troop.meleeTimer = cfg.garrisons.meleeTicks;
  }
  s.troops.push(troop);
}

/** Launched troops leave the castle (or their spawner when `spawnOrigin === 'spawner'`) in single file. */
function marchOut(s: State, cfg: Config, blocked: boolean[], toCastles: number[][], cost: number[]) {
  const spawnerOrigin = cfg.garrisons?.spawnOrigin === 'spawner';
  for (const p of players(s)) {
    const queue = s.departures[p];
    if (!queue.length || --s.departTimer[p] > 0) continue;

    if (!spawnerOrigin) {
      const home = s.bases[p];
      // If their target fell while they waited (or auto-deploy queued target -1), pick the nearest enemy.
      if (!alive(s, queue[0].target)) queue[0].target = nearestEnemy(s, p, home, toCastles, cost);
      const { id, target } = queue[0];
      const next = target < 0 ? null : nextStep(s, home, s.bases[target], toCastles[target], cost);
      // Building never seals a castle in, so there is always a way out; wait a tick just in case.
      if (next === null) { s.departTimer[p] = 1; continue; }
      queue.shift();
      spawnMarchTroop(s, cfg, p, id, target, home, next);
      s.departTimer[p] = queue.length ? cfg.rules.launchGapTicks : 0;
      continue;
    }

    // Spawner-origin deployment: pick a standing spawner (preferring sourceTowerUid, falling back across other
    // standing spawners of the same troop, and to the castle only if no standing spawner for that troop exists).
    let spawned = false;
    for (let idx = 0; idx < queue.length; idx++) {
      const dep = queue[idx];
      const spawners = standingSpawnersFor(s, cfg, p, dep.id);
      if (!spawners.length) {
        const home = s.bases[p];
        const target = alive(s, dep.target) ? dep.target : nearestEnemy(s, p, home, toCastles, cost);
        const next = target < 0 ? null : nextStep(s, home, s.bases[target], toCastles[target], cost);
        if (next === null) continue;
        queue.splice(idx, 1);
        spawnMarchTroop(s, cfg, p, dep.id, target, home, next);
        spawned = true;
        break;
      }

      const startIdx = dep.sourceTowerUid !== undefined
        ? Math.max(0, spawners.findIndex((t) => t.uid === dep.sourceTowerUid))
        : 0;
      for (let offset = 0; offset < spawners.length; offset++) {
        const spawner = spawners[(startIdx + offset) % spawners.length];
        const target = alive(s, dep.target) ? dep.target : nearestEnemy(s, p, spawner.cell, toCastles, cost);
        if (target < 0) continue;
        const exit = spawnerExitCell(s, cfg, spawner.cell, blocked, toCastles[target]);
        if (exit === null) continue;
        const next = nextStep(s, exit, s.bases[target], toCastles[target], cost);
        if (next === null) continue;
        queue.splice(idx, 1);
        spawnMarchTroop(s, cfg, p, dep.id, target, exit, next);
        spawned = true;
        break;
      }
      if (spawned) break;
    }

    if (spawned) {
      s.departTimer[p] = queue.length ? cfg.rules.launchGapTicks : 0;
    } else {
      // Every standing spawner for queued troops has blocked exits; wait cleanly without dropping troops into walls.
      s.departTimer[p] = 1;
    }
  }
}

/** Train persistent on-map defenders at each standing spawner when `cfg.garrisons?.localDefenders` is enabled. */
function spawnLocalDefenders(
  s: State,
  cfg: Config,
  blocked: boolean[],
  toCastles: number[][],
  cost: number[],
  events: GameEvent[],
) {
  const gar = cfg.garrisons;
  if (!gar?.localDefenders) return;

  for (const tower of s.towers) {
    if (tower.demolish > 0 || !alive(s, tower.player)) continue;
    const def = cfg.content.towers[tower.id];
    if (def.kind !== 'spawner') continue;
    if (--tower.timer > 0) continue;

    const cap = spawnerLocalCap(cfg, tower.id);
    const current = spawnerDefenderCount(s, cfg, tower.uid);
    if (current < cap) {
      const firstFoe = players(s).find((q) => alive(s, q) && enemies(s, tower.player, q));
      const exitCell = pickDefenderStationCell(
        s,
        cfg,
        tower.cell,
        blocked,
        tower.player,
        firstFoe !== undefined ? toCastles[firstFoe] : undefined,
      );
      if (exitCell === null) {
        // Blocked exit: keep training ready and retry cleanly once an orthogonal neighbor opens.
        tower.timer = 1;
        continue;
      }
      tower.timer = def.spawnTicks;
      // Clear stale rallyTarget if that enemy castle has fallen.
      if (tower.rallyTarget !== undefined && (!alive(s, tower.rallyTarget) || !enemies(s, tower.player, tower.rallyTarget))) {
        delete tower.rallyTarget;
      }
      if (tower.rallyCell !== undefined && (blocked[tower.rallyCell] || !terrainAt(s, cfg, tower.rallyCell).troops)) {
        delete tower.rallyCell;
      }
      const autoTarget = tower.rallyTarget;
      let target = autoTarget ?? nearestEnemy(s, tower.player, exitCell, toCastles, cost);
      if (target < 0) target = players(s).find((q) => alive(s, q) && enemies(s, tower.player, q)) ?? tower.player;
      const stationCell = tower.rallyCell ?? exitCell;
      s.troops.push({
        uid: s.nextUid++,
        id: def.troop,
        player: tower.player,
        target,
        hp: troopHealth(s, cfg, tower.player, def.troop),
        from: exitCell,
        to: exitCell,
        progress: 0,
        homeTowerUid: tower.uid,
        role: autoTarget !== undefined ? 'march' : 'defend',
        stationCell,
        engagedWith: null,
        meleeTimer: gar.meleeTicks,
      });
      events.push({ type: 'trained', player: tower.player, troop: def.troop });
      continue;
    }

    tower.timer = def.spawnTicks;
    if (gar.deploymentPolicy === 'auto') {
      const hasFoe = players(s).some((q) => alive(s, q) && enemies(s, tower.player, q));
      const queued = s.departures[tower.player].filter((d) => d.id === def.troop).length;
      if (hasFoe && queued < garrisonRoom(s, cfg, tower.player, def.troop)) {
        if (gar.spawnOrigin === 'spawner') {
          s.departures[tower.player].push({ id: def.troop, target: -1, sourceTowerUid: tower.uid });
        } else {
          s.departures[tower.player].push({ id: def.troop, target: -1 });
        }
        if (s.departTimer[tower.player] === 0) s.departTimer[tower.player] = 1;
        events.push({ type: 'trained', player: tower.player, troop: def.troop });
      }
    }
  }
}

/** Integer squared distance check between two troops for melee contact (`<= CELL / 2`). */
function inMeleeContact(s: State, a: Troop, b: Troop): boolean {
  const pa = troopPosition(s, a), pb = troopPosition(s, b);
  const dx = pa.x - pb.x, dy = pa.y - pb.y;
  return dx * dx + dy * dy <= MELEE_CONTACT_SQ;
}

function guardAnchorCell(t: Troop, towerByUid: Map<number, Tower>): number {
  const home = t.homeTowerUid !== undefined ? towerByUid.get(t.homeTowerUid) : undefined;
  if (home?.rallyCell !== undefined) return home.rallyCell;
  return home ? home.cell : (t.stationCell ?? t.from);
}

function withinCellRadius(s: State, cell: number, pos: { x: number; y: number }, radiusSq: number): boolean {
  const cx = (cell % s.width) * CELL, cy = Math.floor(cell / s.width) * CELL;
  const dx = pos.x - cx, dy = pos.y - cy;
  return dx * dx + dy * dy <= radiusSq;
}

/** Update rally destinations for troops following an embodied avatar or a walking spirit. */
function updateRallyDestinations(s: State, cfg: Config, blocked: boolean[]) {
  if (!cfg.garrisons?.localDefenders) return;
  for (const t of s.troops) {
    if (t.hp <= 0 || t.role !== 'rally') continue;
    if (t.rallyFollow === 'avatar') {
      const sp = s.spirits[t.player];
      if (!sp || !alive(s, t.player) || !sp.avatar || sp.avatar.status === 'dead') {
        // Avatar died (or player fell): hold the last rallyCell cleanly rather than teleporting.
        delete t.rallyFollow;
      } else if (sp.avatar.status === 'active') {
        const next = nearestWalkableCell(s, blocked, sp.avatar.x, sp.avatar.y);
        if (next !== null) t.rallyCell = next;
      }
      // When avatar.status === 'suspended' (player returned briefly to spirit view), hold at the forward avatar position.
    } else if (t.rallyFollow === 'spirit') {
      const sp = s.spirits[t.player];
      if (!sp || !alive(s, t.player)) {
        delete t.rallyFollow;
      } else if (sp.mode === 'walk') {
        const next = nearestWalkableCell(s, blocked, sp.x, sp.y);
        if (next !== null) t.rallyCell = next;
      }
    }
    if (t.rallyCell === undefined || blocked[t.rallyCell]) {
      const fallback = t.rallyCell !== undefined
        ? nearestWalkableCell(s, blocked, (t.rallyCell % s.width) * CELL, Math.floor(t.rallyCell / s.width) * CELL)
        : null;
      t.rallyCell = fallback ?? (!blocked[t.from] ? t.from : !blocked[t.to] ? t.to : t.from);
    }
  }
}

/** Clean up stale/out-of-range engagements and deterministically pair defenders & rallied troops 1-on-1 with nearby hostiles. */
function updateEngagements(s: State, cfg: Config) {
  const gar = cfg.garrisons;
  if (!gar?.localDefenders) return;

  const guardRadiusUnits = gar.guardRadius * UNITS_PER_THOUSANDTH;
  const guardRadiusSq = guardRadiusUnits * guardRadiusUnits;
  const byUid = new Map<number, Troop>();
  for (const t of s.troops) byUid.set(t.uid, t);
  const towerByUid = new Map<number, Tower>();
  for (const tw of s.towers) towerByUid.set(tw.uid, tw);

  const isInterceptor = (t: Troop) => t.role === 'defend' || t.role === 'rally';
  const inEngageRange = (t: Troop, foe: Troop): boolean => {
    const fp = troopPosition(s, foe);
    if (t.role === 'defend') {
      return withinCellRadius(s, guardAnchorCell(t, towerByUid), fp, guardRadiusSq);
    }
    if (t.role === 'rally') {
      const tp = troopPosition(s, t);
      if ((fp.x - tp.x) ** 2 + (fp.y - tp.y) ** 2 <= CELL_SQ) return true;
      return t.rallyCell !== undefined && withinCellRadius(s, t.rallyCell, fp, guardRadiusSq);
    }
    return false;
  };

  const clearEngagement = (t: Troop) => {
    t.engagedWith = null;
    t.meleeTimer = gar.meleeTicks;
  };

  // 1a. Clean up stale, allied, or out-of-range engagements.
  for (const t of s.troops) {
    if (t.engagedWith === undefined || t.engagedWith === null) continue;
    const foe = byUid.get(t.engagedWith);
    if (!foe || foe.hp <= 0 || !enemies(s, t.player, foe.player)) {
      clearEngagement(t);
      continue;
    }
    if (isInterceptor(t) && !inEngageRange(t, foe)) {
      clearEngagement(t);
      if (foe.engagedWith === t.uid) clearEngagement(foe);
    }
  }

  // 1b. Non-interceptors stay engaged only while their partner is still engaged with them.
  for (const t of s.troops) {
    if (isInterceptor(t) || t.engagedWith === undefined || t.engagedWith === null) continue;
    const foe = byUid.get(t.engagedWith);
    if (!foe || foe.hp <= 0 || !enemies(s, t.player, foe.player) || foe.engagedWith !== t.uid) {
      clearEngagement(t);
    }
  }

  // 2. Deterministic pairing in ascending defender/rally uid order.
  const interceptors = s.troops
    .filter((t) => isInterceptor(t) && t.hp > 0)
    .sort((a, b) => a.uid - b.uid);

  // If an interceptor is still engaged with a hostile whose previous partner just fell, re-link the hostile to it.
  for (const d of interceptors) {
    if (d.engagedWith === undefined || d.engagedWith === null) continue;
    const foe = byUid.get(d.engagedWith);
    if (foe && foe.hp > 0 && (foe.engagedWith === undefined || foe.engagedWith === null)) {
      foe.engagedWith = d.uid;
      if (foe.meleeTimer === undefined) foe.meleeTimer = gar.meleeTicks;
    }
  }

  // Pair unengaged interceptors with hostiles in range: prefer unengaged hostiles, nearest, lowest foe uid.
  for (const d of interceptors) {
    if (d.engagedWith !== undefined && d.engagedWith !== null) continue;
    const dp = troopPosition(s, d);
    let best: Troop | null = null;
    let bestUnengaged = false;
    let bestDist = 0;

    for (const foe of s.troops) {
      if (foe.hp <= 0 || !enemies(s, d.player, foe.player)) continue;
      if (!inEngageRange(d, foe)) continue;
      const fp = troopPosition(s, foe);
      const unengaged = foe.engagedWith === undefined || foe.engagedWith === null;
      const dist = (fp.x - dp.x) ** 2 + (fp.y - dp.y) ** 2;
      const better =
        best === null ||
        (unengaged !== bestUnengaged ? unengaged : dist !== bestDist ? dist < bestDist : foe.uid < best.uid);
      if (better) {
        best = foe;
        bestUnengaged = unengaged;
        bestDist = dist;
      }
    }

    if (best) {
      d.engagedWith = best.uid;
      d.meleeTimer = gar.meleeTicks;
      if (best.engagedWith === undefined || best.engagedWith === null) {
        best.engagedWith = d.uid;
        best.meleeTimer = gar.meleeTicks;
      }
    }
  }
}

/** Resolve deterministic 1v1 melee strikes for engaged troops in melee contact; simultaneous kills are order-independent. */
function resolveMelee(s: State, cfg: Config, events: GameEvent[]) {
  const gar = cfg.garrisons;
  if (!gar?.localDefenders) return;

  const byUid = new Map<number, Troop>();
  for (const t of s.troops) byUid.set(t.uid, t);

  const ordered = [...s.troops].sort((a, b) => a.uid - b.uid);
  const strikes: { attacker: Troop; target: Troop }[] = [];

  for (const t of ordered) {
    if (t.hp <= 0 || t.engagedWith === undefined || t.engagedWith === null) continue;
    const foe = byUid.get(t.engagedWith);
    if (!foe || foe.hp <= 0 || !enemies(s, t.player, foe.player)) continue;
    if (!inMeleeContact(s, t, foe)) continue;
    const nextTimer = (t.meleeTimer ?? gar.meleeTicks) - 1;
    if (nextTimer > 0) {
      t.meleeTimer = nextTimer;
      continue;
    }
    t.meleeTimer = gar.meleeTicks;
    strikes.push({ attacker: t, target: foe });
  }

  if (!strikes.length) return;

  const killed = new Map<number, Player>();
  for (const { attacker, target } of strikes) {
    const pos = troopPosition(s, target);
    events.push({ type: 'melee', attacker: attacker.uid, target: target.uid, x: pos.x, y: pos.y });
    const wasAlive = target.hp > 0;
    target.hp -= gar.meleeDamage;
    if (wasAlive && target.hp <= 0) killed.set(target.uid, attacker.player);
  }

  if (killed.size > 0) {
    const victimUids = [...killed.keys()].sort((a, b) => a - b);
    for (const uid of victimUids) {
      const victim = byUid.get(uid)!;
      const killer = killed.get(uid)!;
      s.gold[killer] += cfg.content.troops[victim.id].bounty;
      const p = troopPosition(s, victim);
      events.push({ type: 'death', x: p.x, y: p.y, player: victim.player });
    }
    s.troops = s.troops.filter((t) => t.hp > 0);
  }
}

/** Where a troop is, in distance units, measured from the board's top-left cell centre. */
export function troopPosition(s: State, t: Troop): { x: number; y: number } {
  const fx = t.from % s.width, fy = Math.floor(t.from / s.width);
  return {
    x: fx * CELL + (t.to % s.width - fx) * t.progress,
    y: fy * CELL + (Math.floor(t.to / s.width) - fy) * t.progress,
  };
}

function moveDefender(
  s: State,
  cfg: Config,
  t: Troop,
  dest: number,
  blocked: boolean[],
  cost: number[],
  percent: (cell: number) => number,
  distCache: Map<number, number[]>,
) {
  const distTo = (goal: number) => {
    let d = distCache.get(goal);
    if (!d) {
      d = distances(s, goal, blocked, cost);
      distCache.set(goal, d);
    }
    return d;
  };
  const stepToward = (from: number, goal: number) => {
    const next = nextStep(s, from, goal, distTo(goal), cost);
    return next !== null && !blocked[next] ? next : null;
  };

  if (t.from === t.to) {
    if (t.from === dest) {
      t.progress = 0;
      return;
    }
    const next = stepToward(t.from, dest);
    if (next === null) {
      t.progress = 0;
      return;
    }
    t.to = next;
    t.progress = 0;
  } else {
    if (blocked[t.to] && !blocked[t.from]) {
      [t.from, t.to] = [t.to, t.from];
      t.progress = CELL - t.progress;
    } else if (!blocked[t.from]) {
      const d = distTo(dest);
      if (t.from === dest || (d[t.from] >= 0 && d[t.to] >= 0 && d[t.from] < d[t.to])) {
        if (t.progress === 0) {
          if (t.from === dest) {
            t.to = t.from;
            return;
          }
          const next = stepToward(t.from, dest);
          if (next !== null) t.to = next;
        } else {
          [t.from, t.to] = [t.to, t.from];
          t.progress = CELL - t.progress;
        }
      }
    }
  }

  t.progress += Math.floor((troopSpeed(s, cfg, t) * percent(t.progress < CELL / 2 ? t.from : t.to)) / 100);
  while (t.progress >= CELL) {
    t.from = t.to;
    t.progress -= CELL;
    if (t.from === dest) {
      t.to = t.from;
      t.progress = 0;
      break;
    }
    const next = stepToward(t.from, dest);
    if (next === null) {
      t.to = t.from;
      t.progress = 0;
      break;
    }
    t.to = next;
  }
}

function moveTroops(s: State, cfg: Config, blocked: boolean[], toCastles: number[][], cost: number[], events: GameEvent[]) {
  const arrived = new Set<number>();
  const kinds = terrainIds(cfg).map((id) => cfg.content.terrain[id].speedPercent ?? 100);
  const percent = (cell: number) => kinds[s.terrain[cell]];

  const localDefenders = !!cfg.garrisons?.localDefenders;
  const troopByUid = localDefenders ? new Map<number, Troop>(s.troops.map((t) => [t.uid, t])) : null;
  const towerByUid = localDefenders ? new Map<number, Tower>(s.towers.map((tw) => [tw.uid, tw])) : null;
  const distCache = localDefenders ? new Map<number, number[]>() : null;
  const lockedInMelee = new Set<number>();

  if (localDefenders && troopByUid) {
    for (const t of s.troops) {
      if (t.engagedWith === undefined || t.engagedWith === null) continue;
      const foe = troopByUid.get(t.engagedWith);
      if (foe && foe.hp > 0 && enemies(s, t.player, foe.player) && inMeleeContact(s, t, foe)) {
        lockedInMelee.add(t.uid);
        if (foe.engagedWith === t.uid) lockedInMelee.add(foe.uid);
      }
    }
  }

  for (const t of s.troops) {
    if (localDefenders && lockedInMelee.has(t.uid)) continue;

    if (localDefenders && (t.role === 'defend' || t.role === 'rally')) {
      let dest: number | undefined;
      if (t.engagedWith !== undefined && t.engagedWith !== null) {
        const foe = troopByUid!.get(t.engagedWith);
        if (foe && foe.hp > 0) {
          const primary = foe.progress >= CELL / 2 ? foe.to : foe.from;
          dest = !blocked[primary] ? primary : !blocked[foe.to] ? foe.to : !blocked[foe.from] ? foe.from : primary;
        }
      }
      if (dest === undefined) {
        const fireCell = isFireResponder(s, t, towerByUid!)
          ? pickFireResponseCell(s, cfg, t, t.stationCell, blocked)
          : null;
        if (fireCell !== null) {
          dest = fireCell;
        } else if (t.role === 'rally') {
          if (t.rallyCell === undefined || blocked[t.rallyCell]) {
            const fallback = t.rallyCell !== undefined
              ? nearestWalkableCell(s, blocked, (t.rallyCell % s.width) * CELL, Math.floor(t.rallyCell / s.width) * CELL)
              : null;
            t.rallyCell = fallback ?? (!blocked[t.from] ? t.from : !blocked[t.to] ? t.to : t.from);
          }
          dest = t.rallyCell;
        } else {
          if (t.stationCell === undefined || blocked[t.stationCell]) {
            const home = t.homeTowerUid !== undefined ? towerByUid!.get(t.homeTowerUid) : undefined;
            const nextStation = home ? pickDefenderStationCell(s, cfg, home.cell, blocked, t.player) : null;
            t.stationCell = nextStation ?? (!blocked[t.from] ? t.from : !blocked[t.to] ? t.to : t.from);
          }
          dest = t.stationCell;
        }
      }
      moveDefender(s, cfg, t, dest, blocked, cost, percent, distCache!);
      continue;
    }

    // Their target fell: march on the nearest enemy still standing.
    if (!alive(s, t.target)) {
      const target = nearestEnemy(s, t.player, t.to, toCastles, cost);
      if (target < 0) continue;
      t.target = target;
    }
    const goal = s.bases[t.target];
    // Mobilized defenders start stationary (`from === to`); pick their first route step immediately.
    if (t.from === t.to) {
      const next = nextStep(s, t.from, goal, toCastles[t.target], cost);
      if (next === null) continue;
      t.to = next;
      t.progress = 0;
    }
    // A wall appeared ahead: turn round on the spot.
    if (t.to !== goal && blocked[t.to] && !blocked[t.from]) {
      [t.from, t.to] = [t.to, t.from];
      t.progress = CELL - t.progress;
    }
    // The first half of a step is in the cell it left, the second half in the cell ahead: each half at its terrain's speed.
    t.progress += Math.floor((troopSpeed(s, cfg, t) * percent(t.progress < CELL / 2 ? t.from : t.to)) / 100);
    while (t.progress >= CELL) {
      if (t.to === goal) {
        s.baseHealth[t.target] = Math.max(0, s.baseHealth[t.target] - cfg.content.troops[t.id].damage);
        events.push({ type: 'base-hit', player: t.target });
        arrived.add(t.uid);
        break;
      }
      const next = nextStep(s, t.to, goal, toCastles[t.target], cost);
      if (next === null) { t.progress = CELL; break; }
      t.from = t.to;
      t.to = next;
      t.progress -= CELL;
    }
  }
  s.troops = s.troops.filter((t) => !arrived.has(t.uid));
}

/** Pick a living enemy in range. Ties keep the first troop in state order, even for strongest targeting. */
function selectTroopTarget(s: State, tower: Tower, range: number, targeting: TargetingStrategy = 'nearest'): Troop | null {
  const tx = (tower.cell % s.width) * CELL, ty = Math.floor(tower.cell / s.width) * CELL;
  const rangeSquared = (range * UNITS_PER_THOUSANDTH) ** 2;
  let target: Troop | null = null, bestDistance = rangeSquared + 1;
  for (const t of s.troops) {
    if (!enemies(s, t.player, tower.player) || t.hp <= 0) continue;
    const p = troopPosition(s, t);
    const distance = (p.x - tx) ** 2 + (p.y - ty) ** 2;
    if (distance > rangeSquared) continue;
    const better = targeting === 'strongest' ? target === null || t.hp > target.hp : distance < bestDistance;
    if (better) { target = t; bestDistance = distance; }
  }
  return target;
}

/** Whether `player`'s avatar can currently be targeted by hostile towers. */
export function isAvatarTargetable(s: State, cfg: Config, player: Player): boolean {
  const emb = cfg.embodiment;
  const avatar = s.spirits[player]?.avatar;
  if (!emb || !avatar || !alive(s, player)) return false;
  return avatar.status === 'active' || (avatar.status === 'suspended' && emb.suspendedTargetable);
}

/** Nearest standing hostile troop within `player`'s embodied avatar `attackRange`, breaking ties by lowest troop uid. */
export function avatarAttackTarget(s: State, cfg: Config, player: Player): Troop | null {
  const emb = cfg.embodiment;
  const avatar = s.spirits[player]?.avatar;
  if (!emb || !avatar || avatar.status === 'dead') return null;
  const rangeSquared = (emb.attackRange * UNITS_PER_THOUSANDTH) ** 2;
  let target: Troop | null = null, bestDistance = rangeSquared + 1;
  for (const t of s.troops) {
    if (!enemies(s, t.player, player) || t.hp <= 0) continue;
    const p = troopPosition(s, t);
    const distance = (p.x - avatar.x) ** 2 + (p.y - avatar.y) ** 2;
    if (distance > rangeSquared) continue;
    if (distance < bestDistance || (distance === bestDistance && target !== null && t.uid < target.uid)) {
      target = t;
      bestDistance = distance;
    }
  }
  return target;
}

/** Nearest standing enemy building with HP within `player`'s embodied avatar `attackRange`, lowest uid on tie. */
export function avatarAttackTowerTarget(s: State, cfg: Config, player: Player): Tower | null {
  const emb = cfg.embodiment;
  const avatar = s.spirits[player]?.avatar;
  if (!emb || !avatar || avatar.status === 'dead') return null;
  const rangeSquared = (emb.attackRange * UNITS_PER_THOUSANDTH) ** 2;
  let target: Tower | null = null, bestDistance = rangeSquared + 1;
  for (const t of s.towers) {
    if (t.hp === undefined || t.hp <= 0 || t.demolish > 0 || !alive(s, t.player) || !enemies(s, player, t.player)) continue;
    const tx = (t.cell % s.width) * CELL, ty = Math.floor(t.cell / s.width) * CELL;
    const distance = (tx - avatar.x) ** 2 + (ty - avatar.y) ** 2;
    if (distance > rangeSquared) continue;
    if (distance < bestDistance || (distance === bestDistance && target !== null && t.uid < target.uid)) {
      target = t;
      bestDistance = distance;
    }
  }
  return target;
}

/** Nearest standing non-burning enemy combustible wood tower within `player`'s embodied avatar `abilityRange`, lowest uid on tie. */
export function avatarIgniteTarget(s: State, cfg: Config, player: Player): Tower | null {
  const emb = cfg.embodiment;
  const avatar = s.spirits[player]?.avatar;
  if (!emb || !avatar || avatar.status === 'dead' || emb.ability !== 'ignite' || !cfg.fire) return null;
  const rangeSquared = ((emb.abilityRange ?? 0) * UNITS_PER_THOUSANDTH) ** 2;
  let target: Tower | null = null, bestDistance = rangeSquared + 1;
  for (const t of s.towers) {
    if (t.demolish > 0 || !enemies(s, player, t.player) || !isCombustible(cfg, t) || t.fire?.phase === 'burning') continue;
    const tx = (t.cell % s.width) * CELL, ty = Math.floor(t.cell / s.width) * CELL;
    const distance = (tx - avatar.x) ** 2 + (ty - avatar.y) ** 2;
    if (distance > rangeSquared) continue;
    if (distance < bestDistance || (distance === bestDistance && target !== null && t.uid < target.uid)) {
      target = t;
      bestDistance = distance;
    }
  }
  return target;
}

/** Pick a standing enemy building with HP in range when no troop or avatar is in range. Never targets allies, ruins, or castles. */
function selectTowerTarget(s: State, tower: Tower, range: number, targeting: TargetingStrategy = 'nearest'): Tower | null {
  const tx = (tower.cell % s.width) * CELL, ty = Math.floor(tower.cell / s.width) * CELL;
  const rangeSquared = (range * UNITS_PER_THOUSANDTH) ** 2;
  let target: Tower | null = null, bestDistance = rangeSquared + 1;
  for (const other of s.towers) {
    if (other.hp === undefined || other.hp <= 0 || !alive(s, other.player) || !enemies(s, tower.player, other.player)) continue;
    const ox = (other.cell % s.width) * CELL, oy = Math.floor(other.cell / s.width) * CELL;
    const distance = (ox - tx) ** 2 + (oy - ty) ** 2;
    if (distance > rangeSquared) continue;
    const better = targeting === 'strongest' ? target === null || other.hp > target.hp! : distance < bestDistance;
    if (better) { target = other; bestDistance = distance; }
  }
  return target;
}

/** Pick an enemy avatar in range when no enemy troop is in range. Ties break by lowest player index. */
function selectAvatarTarget(s: State, cfg: Config, tower: Tower, range: number, targeting: TargetingStrategy = 'nearest'): Player | null {
  if (!cfg.embodiment) return null;
  const tx = (tower.cell % s.width) * CELL, ty = Math.floor(tower.cell / s.width) * CELL;
  const rangeSquared = (range * UNITS_PER_THOUSANDTH) ** 2;
  let target: Player | null = null, bestDistance = rangeSquared + 1, bestHp = -1;
  for (const p of players(s)) {
    if (!enemies(s, p, tower.player) || !isAvatarTargetable(s, cfg, p)) continue;
    const avatar = s.spirits[p].avatar!;
    const distance = (avatar.x - tx) ** 2 + (avatar.y - ty) ** 2;
    if (distance > rangeSquared) continue;
    const better = targeting === 'strongest' ? target === null || avatar.hp > bestHp : distance < bestDistance;
    if (better) { target = p; bestDistance = distance; bestHp = avatar.hp; }
  }
  return target;
}

/** Apply damage at once to an embodied or suspended avatar; death returns the player to spirit mode and starts respawn. */
function damageAvatar(s: State, cfg: Config, target: Player, damage: number, events: GameEvent[]) {
  const emb = cfg.embodiment;
  const sp = s.spirits[target];
  const avatar = sp?.avatar;
  if (!emb || !avatar || avatar.status === 'dead') return;
  avatar.hp -= damage;
  if (avatar.hp > 0) return;
  avatar.hp = 0;
  avatar.status = 'dead';
  avatar.respawnTimer = emb.respawnTicks;
  if (sp.mode === 'embodied') {
    sp.mode = 'walk';
    sp.dx = 0;
    sp.dy = 0;
    sp.hold = null;
  }
  if (cfg.garrisons?.localDefenders) {
    // Rallied troops following the fallen avatar automatically charge the nearest standing enemy castle instead of stalling under tower fire.
    const foes = players(s).filter((q) => alive(s, q) && enemies(s, target, q));
    let assaultTarget: Player | null = null;
    let bestDist = 0;
    for (const q of foes) {
      const bx = (s.bases[q] % s.width) * CELL, by = Math.floor(s.bases[q] / s.width) * CELL;
      const dist = (bx - avatar.x) ** 2 + (by - avatar.y) ** 2;
      if (assaultTarget === null || dist < bestDist) {
        assaultTarget = q;
        bestDist = dist;
      }
    }
    const byUid = new Map<number, Troop>(s.troops.map((t) => [t.uid, t]));
    for (const t of s.troops) {
      if (t.player === target && t.role === 'rally' && t.rallyFollow === 'avatar') {
        delete t.rallyFollow;
        if (assaultTarget !== null) {
          disengageTroop(t, byUid, cfg.garrisons.meleeTicks);
          t.role = 'march';
          t.target = assaultTarget;
          delete t.rallyCell;
        }
      }
    }
  }
  events.push({ type: 'avatar-death', player: target, x: avatar.x, y: avatar.y });
}

/** Ticks per +1 HP healed while an active embodied avatar rests near its home castle (+4 HP/sec). */
export const AVATAR_HEAL_TICKS = 15;
/** Distance (thousandths of a cell) from home castle within which an active avatar regenerates HP. */
export const AVATAR_HEAL_RADIUS = 1800;
/** Max HP restored per explicit walking-spirit repair action (costs 1 gold per 2 HP). */
export const REPAIR_CHUNK_HP = 6;

/** Whether `player`'s active embodied avatar is currently near its home castle and healing. */
export function isAvatarHealingAtBase(s: State, cfg: Config, player: Player): boolean {
  const emb = cfg.embodiment;
  const avatar = s.spirits[player]?.avatar;
  if (!emb || !avatar || avatar.status !== 'active' || avatar.hp >= emb.maxHealth || !alive(s, player)) return false;
  const base = s.bases[player];
  const bx = (base % s.width) * CELL, by = Math.floor(base / s.width) * CELL;
  const radiusSq = (AVATAR_HEAL_RADIUS * UNITS_PER_THOUSANDTH) ** 2;
  return (avatar.x - bx) ** 2 + (avatar.y - by) ** 2 <= radiusSq;
}

/** Advance avatar cooldowns, home-castle self-healing, and respawn timers for scenarios that opt into `cfg.embodiment`. */
function runAvatars(s: State, cfg: Config, events: GameEvent[]) {
  const emb = cfg.embodiment;
  if (!emb) return;
  for (const p of players(s)) {
    const avatar = s.spirits[p]?.avatar;
    if (!avatar) continue;
    if (avatar.attackCooldown > 0) avatar.attackCooldown--;
    if (avatar.abilityCooldown > 0) avatar.abilityCooldown--;
    if (avatar.powerCooldown !== undefined && avatar.powerCooldown > 0) avatar.powerCooldown--;
    if (s.tick % AVATAR_HEAL_TICKS === 0 && isAvatarHealingAtBase(s, cfg, p)) {
      avatar.hp = Math.min(emb.maxHealth, avatar.hp + 1);
    }
    if (avatar.status !== 'dead' || !alive(s, p)) continue;
    if (--avatar.respawnTimer <= 0) {
      const base = s.bases[p];
      avatar.hp = emb.maxHealth;
      avatar.status = 'suspended';
      avatar.x = (base % s.width) * CELL;
      avatar.y = Math.floor(base / s.width) * CELL;
      avatar.respawnTimer = 0;
      events.push({ type: 'avatar-respawn', player: p, x: avatar.x, y: avatar.y });
    }
  }
}

/** Apply damage at once. A death pays its attacker once; step removes dead troops after the tower acts. */
function damageTroop(s: State, cfg: Config, target: Troop, damage: number, attacker: Player, events: GameEvent[]) {
  if (target.hp <= 0) return;
  target.hp -= damage;
  if (target.hp > 0) return;
  s.gold[attacker] += cfg.content.troops[target.id].bounty;
  const p = troopPosition(s, target);
  events.push({ type: 'death', x: p.x, y: p.y, player: target.player });
}

function runTower(s: State, cfg: Config, tower: Tower, events: GameEvent[]) {
  const def = cfg.content.towers[tower.id];
  // Local defender spawners run in `spawnLocalDefenders` after board routes and blocked cells are current.
  if (def.kind === 'spawner' && cfg.garrisons?.localDefenders) return;
  if (--tower.timer > 0) return;
  if (def.kind === 'spawner') {
    tower.timer = def.spawnTicks;
    if (cfg.garrisons?.deploymentPolicy === 'auto') {
      const hasFoe = players(s).some((q) => alive(s, q) && enemies(s, tower.player, q));
      const queued = s.departures[tower.player].filter((d) => d.id === def.troop).length;
      if (!hasFoe || queued >= garrisonRoom(s, cfg, tower.player, def.troop)) return;
      if (cfg.garrisons.spawnOrigin === 'spawner') {
        s.departures[tower.player].push({ id: def.troop, target: -1, sourceTowerUid: tower.uid });
      } else {
        s.departures[tower.player].push({ id: def.troop, target: -1 });
      }
      if (s.departTimer[tower.player] === 0) s.departTimer[tower.player] = 1;
      events.push({ type: 'trained', player: tower.player, troop: def.troop });
      return;
    }
    // Train one troop into the castle's garrison. A full garrison waits a whole cycle before trying again.
    if (s.garrison[tower.player][def.troop] >= garrisonRoom(s, cfg, tower.player, def.troop)) return;
    s.garrison[tower.player][def.troop]++;
    events.push({ type: 'trained', player: tower.player, troop: def.troop });
    return;
  }
  const target = selectTroopTarget(s, tower, def.range, def.targeting);
  if (target) {
    tower.timer = def.fireTicks;
    // Hits land at once; the arrow you see is only for show.
    const p = troopPosition(s, target);
    events.push({ type: 'shot', from: tower.cell, target: target.uid, x: p.x, y: p.y });
    damageTroop(s, cfg, target, def.damage, tower.player, events);
    return;
  }
  const avatarTarget = selectAvatarTarget(s, cfg, tower, def.range, def.targeting);
  if (avatarTarget !== null) {
    tower.timer = def.fireTicks;
    const avatar = s.spirits[avatarTarget].avatar!;
    events.push({ type: 'shot', from: tower.cell, target: -1, x: avatar.x, y: avatar.y, avatar: avatarTarget });
    damageAvatar(s, cfg, avatarTarget, def.damage, events);
    return;
  }
  if (def.targetsTowers !== false) {
    const towerTarget = selectTowerTarget(s, tower, def.range, def.targeting);
    if (towerTarget) {
      tower.timer = def.fireTicks;
      const ox = (towerTarget.cell % s.width) * CELL, oy = Math.floor(towerTarget.cell / s.width) * CELL;
      events.push({ type: 'shot', from: tower.cell, target: -1, x: ox, y: oy, tower: towerTarget.uid });
      towerTarget.hp = Math.max(0, towerTarget.hp! - def.damage);
      return;
    }
  }
  tower.timer = 1;
}

/** The cell a point (in distance units) is in. Cell centres are whole multiples of CELL. */
const cellOf = (s: State, x: number, y: number) => Math.floor((y + CELL / 2) / CELL) * s.width + Math.floor((x + CELL / 2) / CELL);

/**
 * Can `player`'s walking body step into `cell`? Terrain troops can't cross (rock, deep water, trees) and enemy buildings
 * (castles and ruins included) stop it; its own and its allies' buildings don't. Troops never stop it, and it never
 * stops troops: this is not routing. Slow terrain slows it (see moveSpirits).
 */
export function walkable(s: State, cfg: Config, player: Player, cell: number): boolean {
  if (!terrainAt(s, cfg, cell).troops) return false;
  const owner = s.bases.indexOf(cell);
  if (owner >= 0 && hasBase(s, owner)) return !enemies(s, player, owner);
  const tower = s.towers.find((t) => t.cell === cell);
  return !tower || !enemies(s, player, tower.player);
}

/** Move a walking spirit or active embodied avatar by its held direction, one axis at a time, so it slides along walls. */
function moveBody(s: State, cfg: Config, p: Player, pos: { x: number; y: number }, dx: number, dy: number, speedPercent: number) {
  const maxX = (s.width - 1) * CELL, maxY = (s.height - 1) * CELL;
  // A body caught inside something (an enemy built on it) may always walk out.
  const here = cellOf(s, pos.x, pos.y);
  // It walks at the speed of the terrain it stands in.
  let speed = Math.floor((spiritDef(s, cfg, p).walkSpeed * (terrainAt(s, cfg, here).speedPercent ?? 100)) / 100);
  if (speedPercent !== 100) speed = Math.floor((speed * speedPercent) / 100);
  // No square roots in the core: 707/1000 is close enough to one over root two for a diagonal.
  if (dx && dy) speed = Math.floor((speed * 707) / 1000);
  const x = Math.min(maxX, Math.max(0, pos.x + dx * speed));
  const toX = cellOf(s, x, pos.y);
  if (toX === here || walkable(s, cfg, p, toX)) pos.x = x;
  const y = Math.min(maxY, Math.max(0, pos.y + dy * speed));
  const from = cellOf(s, pos.x, pos.y), toY = cellOf(s, pos.x, y);
  if (toY === from || walkable(s, cfg, p, toY)) pos.y = y;
}

/** Walking spirits and active embodied avatars move by their held direction, keeping spirit and avatar positions separate. */
function moveSpirits(s: State, cfg: Config) {
  for (const p of players(s)) {
    const sp = s.spirits[p];
    if (!sp.dx && !sp.dy) continue;
    if (sp.mode === 'walk') {
      moveBody(s, cfg, p, sp, sp.dx, sp.dy, hasBase(s, p) ? 100 : 125);
    } else if (sp.mode === 'embodied' && cfg.embodiment && sp.avatar && sp.avatar.status === 'active') {
      moveBody(s, cfg, p, sp.avatar, sp.dx, sp.dy, cfg.embodiment.moveSpeedPercent);
    }
  }
}

/** A fallen player's troops disband and their buildings become ruins: still walls, but they do nothing. */
function knockOut(s: State, p: Player, events: GameEvent[]) {
  s.troops = s.troops.filter((t) => t.player !== p);
  s.departures[p] = [];
  s.departTimer[p] = 0;
  for (const id of Object.keys(s.garrison[p])) s.garrison[p][id] = 0;
  const sp = s.spirits[p];
  if (sp.mode === 'embodied') sp.mode = 'walk';
  sp.dx = 0;
  sp.dy = 0;
  sp.hold = null;
  if (sp.avatar) {
    sp.avatar.hp = 0;
    sp.avatar.status = 'dead';
    sp.avatar.respawnTimer = 0;
  }
  events.push({ type: 'knocked-out', player: p });
}

/** Combustible wood buildings can catch fire and spread flames orthogonally; stone acts as a firebreak. */
const isCombustible = (cfg: Config, tower: Tower) => cfg.content.towers[tower.id].material === 'wood';

/** Ticks a walking spirit alone must stand within reach to douse a telegraphing ember (1s), burning building (2s), or ground fire (0.75s). */
export const DOUSE_TELEGRAPH_TICKS = 60;
export const DOUSE_BURNING_TICKS = 120;
export const DOUSE_GROUND_FIRE_TICKS = 45;
/** Ground fire durations, burn cadence (3x/sec so marching troops always get scorched), and damage. */
export const GROUND_FIRE_DURATION_TICKS = 720;
export const GROUND_FIRE_COLLAPSE_TICKS = 360;
export const GROUND_FIRE_BURN_TICKS = 20;
export const GROUND_FIRE_TROOP_DAMAGE = 1;
export const GROUND_FIRE_AVATAR_DAMAGE = 1;
/** Work rate per tick for a walking spirit (+2) vs each nearby garrison defender (+1). */
export const DOUSE_SPIRIT_RATE = 2;
export const DOUSE_TROOP_RATE = 1;
/** Distance (thousandths of a cell) within which a garrison defender can douse a friendly/allied tower. */
export const TROOP_DOUSE_RANGE = 1600;
/** Distance (thousandths of a cell) within which garrison defenders auto-respond to friendly fires. */
export const TROOP_FIRE_RESPONSE_RADIUS = 3500;

/** Walkable orthogonal neighbours of `cell`, falling back to walkable diagonal neighbours if orthogonals are boxed in. */
function adjacentWalkableCells(s: State, cfg: Config, cell: number, blocked: boolean[]): number[] {
  const ortho = neighbours(s, cell).filter((n) => !blocked[n] && terrainAt(s, cfg, n).troops);
  if (ortho.length > 0) return ortho;
  const cx = cell % s.width, cy = Math.floor(cell / s.width);
  const diag: number[] = [];
  for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    const nx = cx + dx, ny = cy + dy;
    if (nx < 0 || ny < 0 || nx >= s.width || ny >= s.height) continue;
    const n = ny * s.width + nx;
    if (!blocked[n] && terrainAt(s, cfg, n).troops) diag.push(n);
  }
  return diag;
}

/** Whether a garrison defender is assigned to an explicit guard flag and free to respond to friendly fires. */
function isFireResponder(s: State, troop: Troop, towerByUid?: Map<number, Tower>): boolean {
  if (troop.hp <= 0 || troop.role !== 'defend') return false;
  if (troop.engagedWith !== undefined && troop.engagedWith !== null) return false;
  if (troop.homeTowerUid === undefined) return false;
  const home = towerByUid
    ? towerByUid.get(troop.homeTowerUid)
    : s.towers.find((tw) => tw.uid === troop.homeTowerUid);
  return !!home && home.demolish === 0 && home.rallyCell !== undefined;
}

/** The single friendly/allied burning or telegraphing tower `player`'s walking spirit is actively dousing (one stream at a time). */
export function spiritDouseTarget(s: State, cfg: Config, player: Player): Tower | null {
  if (!alive(s, player)) return null;
  const sp = s.spirits[player];
  if (!sp || sp.mode !== 'walk' || sp.hold) return null;
  let best: Tower | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const t of s.towers) {
    if (!t.fire || !alive(s, t.player) || enemies(s, player, t.player) || !inReach(s, cfg, player, t.cell)) continue;
    const tx = (t.cell % s.width) * CELL, ty = Math.floor(t.cell / s.width) * CELL;
    const d = (tx - sp.x) ** 2 + (ty - sp.y) ** 2;
    if (
      best === null ||
      d < bestDist ||
      (d === bestDist && ((t.fire.douse ?? 0) > (best.fire!.douse ?? 0) || ((t.fire.douse ?? 0) === (best.fire!.douse ?? 0) && t.uid < best.uid)))
    ) {
      best = t;
      bestDist = d;
    }
  }
  return best;
}

/** The single friendly/allied tower on fire a flag-directed garrison defender is actively dousing (one stream at a time). */
export function troopDouseTarget(s: State, troop: Troop, towerByUid?: Map<number, Tower>): Tower | null {
  if (!isFireResponder(s, troop, towerByUid)) return null;
  const pos = troopPosition(s, troop);
  const rangeSq = (TROOP_DOUSE_RANGE * UNITS_PER_THOUSANDTH) ** 2;
  let best: Tower | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const t of s.towers) {
    if (!t.fire || !alive(s, t.player) || enemies(s, troop.player, t.player)) continue;
    const tx = (t.cell % s.width) * CELL, ty = Math.floor(t.cell / s.width) * CELL;
    const d = (tx - pos.x) ** 2 + (ty - pos.y) ** 2;
    if (d > rangeSq) continue;
    if (
      best === null ||
      d < bestDist ||
      (d === bestDist && ((t.fire.douse ?? 0) > (best.fire!.douse ?? 0) || ((t.fire.douse ?? 0) === (best.fire!.douse ?? 0) && t.uid < best.uid)))
    ) {
      best = t;
      bestDist = d;
    }
  }
  return best;
}

/** Whether a flag-directed garrison defender is currently eligible and focused on dousing `tower`. */
export function isTroopDousingTower(s: State, troop: Troop, tower: Tower, towerByUid?: Map<number, Tower>): boolean {
  return troopDouseTarget(s, troop, towerByUid)?.uid === tower.uid;
}

/** The single burning ground cell `player`'s walking spirit is actively dousing (only when no burning tower is in reach). */
export function spiritGroundDouseTarget(s: State, cfg: Config, player: Player): number | null {
  if (!s.groundFires?.length || !alive(s, player)) return null;
  const sp = s.spirits[player];
  if (!sp || sp.mode !== 'walk' || sp.hold) return null;
  if (spiritDouseTarget(s, cfg, player) !== null) return null;
  let bestCell: number | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const gf of s.groundFires) {
    if (!inReach(s, cfg, player, gf.cell)) continue;
    const gx = (gf.cell % s.width) * CELL, gy = Math.floor(gf.cell / s.width) * CELL;
    const d = (gx - sp.x) ** 2 + (gy - sp.y) ** 2;
    if (bestCell === null || d < bestDist || (d === bestDist && gf.cell < bestCell)) {
      bestCell = gf.cell;
      bestDist = d;
    }
  }
  return bestCell;
}

/** Ignite a dry walkable ground tile (not water, rock, or a planted castle) with embers that scorch troops crossing it. */
function addGroundFire(s: State, cfg: Config, cell: number, durationTicks: number) {
  const fireCfg = cfg.fire;
  if (!fireCfg || cell < 0 || cell >= s.terrain.length) return;
  const terr = terrainAt(s, cfg, cell);
  const kindId = terrainIds(cfg)[s.terrain[cell]];
  if (!terr.troops || kindId === 'shallows' || kindId === 'deep') return;
  if (players(s).some((p) => alive(s, p) && hasBase(s, p) && s.bases[p] === cell)) return;
  if (!s.groundFires) s.groundFires = [];
  const existing = s.groundFires.find((g) => g.cell === cell);
  if (existing) {
    existing.timer = Math.max(existing.timer, durationTicks);
    return;
  }
  s.groundFires.push({ cell, timer: durationTicks, burnTimer: GROUND_FIRE_BURN_TICKS });
  s.groundFires.sort((a, b) => a.cell - b.cell);
}

/** Maximum radius (thousandths of a cell) from a spawner where its guard flag can be planted (6.5 cells). */
export const SPAWNER_RALLY_RANGE = 6500;

/** Pick an open tile beside the nearest friendly/allied tower on fire within first-responder range. */
function pickFireResponseCell(
  s: State,
  cfg: Config,
  troop: Troop,
  anchorCell: number | undefined,
  blocked: boolean[],
): number | null {
  if (!cfg.fire) return null;
  const radiusSq = (TROOP_FIRE_RESPONSE_RADIUS * UNITS_PER_THOUSANDTH) ** 2;
  const pos = troopPosition(s, troop);
  const ax = anchorCell !== undefined ? (anchorCell % s.width) * CELL : pos.x;
  const ay = anchorCell !== undefined ? Math.floor(anchorCell / s.width) * CELL : pos.y;

  let bestCell: number | null = null;
  let bestDistSq = Number.POSITIVE_INFINITY;
  let bestUid = Number.POSITIVE_INFINITY;

  for (const tw of s.towers) {
    if (!tw.fire || !alive(s, tw.player) || enemies(s, troop.player, tw.player)) continue;
    const tx = (tw.cell % s.width) * CELL, ty = Math.floor(tw.cell / s.width) * CELL;
    const distFromAnchor = (tx - ax) ** 2 + (ty - ay) ** 2;
    const distFromTroop = (tx - pos.x) ** 2 + (ty - pos.y) ** 2;
    if (distFromAnchor > radiusSq && distFromTroop > radiusSq) continue;

    const adj = adjacentWalkableCells(s, cfg, tw.cell, blocked);
    if (!adj.length) continue;
    let adjBest = adj[0];
    let adjDist = ((adjBest % s.width) * CELL - pos.x) ** 2 + (Math.floor(adjBest / s.width) * CELL - pos.y) ** 2;
    for (let i = 1; i < adj.length; i++) {
      const n = adj[i];
      const d = ((n % s.width) * CELL - pos.x) ** 2 + (Math.floor(n / s.width) * CELL - pos.y) ** 2;
      if (d < adjDist || (d === adjDist && n < adjBest)) {
        adjDist = d;
        adjBest = n;
      }
    }
    if (distFromTroop < bestDistSq || (distFromTroop === bestDistSq && tw.uid < bestUid)) {
      bestDistSq = distFromTroop;
      bestUid = tw.uid;
      bestCell = adjBest;
    }
  }
  return bestCell;
}

/**
 * Deterministic fire progression for scenarios that opt into `cfg.fire`.
 * Runs after building demolish and tower actions and before routing, so any collapsed building
 * immediately reopens routes on the same tick.
 *
 * Policy:
 * - Walking spirits within reach and nearby friendly/allied garrison defenders actively douse fires,
 *   suppressing spread and burn damage while dousing and extinguishing once work reaches threshold.
 * - No gold refund to the owner and no enemy bounty when fire destroys a building.
 * - A burning building being sold still burns; if fire destroys it before `demolish` finishes, no refund is paid.
 * - Destroyed spawners trim excess castle garrison to the remaining `garrisonRoom`.
 */
function runFire(s: State, cfg: Config, events: GameEvent[]) {
  const fireCfg = cfg.fire;
  if (!fireCfg) return;

  // 0. Walking spirits and flag-directed garrison defenders each focus ONE firefighting stream at a time.
  const activelyDoused = new Set<number>();
  const hasDefenders = !!cfg.garrisons?.localDefenders;
  const towerByUid = hasDefenders ? new Map<number, Tower>(s.towers.map((tw) => [tw.uid, tw])) : undefined;
  const spiritTargets = new Map<Player, number>();
  for (const p of players(s)) {
    const focused = spiritDouseTarget(s, cfg, p);
    if (focused) spiritTargets.set(p, focused.uid);
  }
  const troopTargets = new Map<number, number>();
  if (hasDefenders) {
    for (const tr of s.troops) {
      const focused = troopDouseTarget(s, tr, towerByUid);
      if (focused) troopTargets.set(tr.uid, focused.uid);
    }
  }
  for (const t of s.towers) {
    if (!t.fire || !alive(s, t.player)) continue;
    let douser: Player | null = null;
    let work = 0;
    for (const [p, targetUid] of spiritTargets) {
      if (targetUid !== t.uid) continue;
      if (douser === null) douser = p;
      work += DOUSE_SPIRIT_RATE;
    }
    if (hasDefenders) {
      for (const tr of s.troops) {
        if (troopTargets.get(tr.uid) !== t.uid) continue;
        if (douser === null) douser = tr.player;
        work += DOUSE_TROOP_RATE;
      }
    }
    work = Math.min(work, DOUSE_SPIRIT_RATE * 3);
    if (work > 0 && douser !== null) {
      activelyDoused.add(t.uid);
      const needed = (t.fire.phase === 'telegraph' ? DOUSE_TELEGRAPH_TICKS : DOUSE_BURNING_TICKS) * DOUSE_SPIRIT_RATE;
      const next = (t.fire.douse ?? 0) + work;
      if (next >= needed) {
        delete t.fire;
        events.push({ type: 'fire', kind: 'extinguished', uid: t.uid, cell: t.cell, player: douser });
      } else {
        t.fire.douse = next;
      }
    } else if (t.fire.douse !== undefined) {
      if (t.fire.douse <= DOUSE_SPIRIT_RATE) delete t.fire.douse;
      else t.fire.douse -= DOUSE_SPIRIT_RATE;
    }
  }

  // Snapshot towers already burning at tick start so newly ignited or spread targets
  // begin counting down on the next tick and fire never chains multiple hops in one tick.
  const burningNow = s.towers.filter((t) => t.fire?.phase === 'burning' && !activelyDoused.has(t.uid));
  const towerByCell = new Map<number, Tower>();
  for (const t of s.towers) towerByCell.set(t.cell, t);

  // 1a. Advance active firestorm red-tile warning zone; on impact, emit meteor strike event & ignite struck ground patches.
  if (s.fireStorm) {
    if (--s.fireStorm.timer <= 0) {
      const struck = s.fireStorm.strikeCells;
      events.push({ type: 'firestorm-impact', strikeCells: struck });
      delete s.fireStorm;
      for (const cell of struck) {
        if (!s.towers.some((tw) => tw.cell === cell)) {
          addGroundFire(s, cfg, cell, GROUND_FIRE_DURATION_TICKS);
        }
      }
    }
  }

  // 1. Telegraph progression (paused while a spirit is actively snuffing it out).
  for (const t of s.towers) {
    if (t.fire?.phase !== 'telegraph' || activelyDoused.has(t.uid)) continue;
    if (--t.fire.timer <= 0) {
      t.fire = { phase: 'burning', timer: 0, spreadTimer: fireCfg.spreadTicks, burnTimer: fireCfg.burnTickInterval };
      events.push({ type: 'fire', kind: 'ignite', uid: t.uid, cell: t.cell });
    }
  }

  // 2. Burning progression: orthogonal spread pulses (N, E, S, W only) and burn damage.
  const spreadTargets = new Set<Tower>();
  for (const t of burningNow) {
    const f = t.fire;
    if (!f) continue;
    if (--f.spreadTimer <= 0) {
      f.spreadTimer = fireCfg.spreadTicks;
      for (const nCell of neighbours(s, t.cell)) {
        const nb = towerByCell.get(nCell);
        if (!nb || nb.fire || nb.demolish > 0 || !alive(s, nb.player) || !isCombustible(cfg, nb)) continue;
        spreadTargets.add(nb);
      }
    }
    if (--f.burnTimer <= 0) {
      f.burnTimer = fireCfg.burnTickInterval;
      if (t.hp !== undefined) t.hp -= fireCfg.burnDamage;
    }
  }

  // 3. Apply queued spread ignitions in deterministic uid order (simultaneous convergence ignites once).
  if (spreadTargets.size > 0) {
    const ordered = [...spreadTargets].sort((a, b) => a.uid - b.uid);
    for (const target of ordered) {
      target.fire = { phase: 'burning', timer: 0, spreadTimer: fireCfg.spreadTicks, burnTimer: fireCfg.burnTickInterval };
      events.push({ type: 'fire', kind: 'spread', uid: target.uid, cell: target.cell });
    }
  }

  // 4. Remove buildings reduced to 0 HP or below, trimming excess garrison for destroyed spawners.
  const destroyed: Tower[] = [];
  for (const t of s.towers) {
    if (t.hp !== undefined && t.hp <= 0) destroyed.push(t);
  }
  if (destroyed.length > 0) {
    const gone = new Set(destroyed.map((t) => t.uid));
    s.towers = s.towers.filter((t) => !gone.has(t.uid));
    if (cfg.garrisons?.localDefenders) orphanDefenders(s, gone);
    for (const t of destroyed) {
      const def = cfg.content.towers[t.id];
      if (def.kind === 'spawner') {
        s.garrison[t.player][def.troop] = Math.min(s.garrison[t.player][def.troop], garrisonRoom(s, cfg, t.player, def.troop));
      }
      events.push({ type: 'fire', kind: 'destroyed', uid: t.uid, cell: t.cell, player: t.player });
      addGroundFire(s, cfg, t.cell, GROUND_FIRE_COLLAPSE_TICKS);
    }
  }

  // 4b. Advance active ground fire patches: walking spirits can douse them; troops & avatars crossing them take burn damage.
  if (s.groundFires?.length) {
    const groundDousers = new Map<number, number>();
    for (const p of players(s)) {
      const targetCell = spiritGroundDouseTarget(s, cfg, p);
      if (targetCell !== null) groundDousers.set(targetCell, (groundDousers.get(targetCell) ?? 0) + DOUSE_SPIRIT_RATE);
    }
    const surviving: typeof s.groundFires = [];
    const burningCells = new Set<number>();
    const burnPulseCells = new Set<number>();
    for (const gf of s.groundFires) {
      const work = groundDousers.get(gf.cell) ?? 0;
      if (work > 0) {
        const nextDouse = (gf.douse ?? 0) + work;
        if (nextDouse >= DOUSE_GROUND_FIRE_TICKS * DOUSE_SPIRIT_RATE) continue;
        gf.douse = nextDouse;
      } else if (gf.douse !== undefined) {
        if (gf.douse <= DOUSE_SPIRIT_RATE) delete gf.douse;
        else gf.douse -= DOUSE_SPIRIT_RATE;
      }
      if (--gf.timer <= 0) continue;
      surviving.push(gf);
      burningCells.add(gf.cell);
      if (work === 0 && --gf.burnTimer <= 0) {
        gf.burnTimer = GROUND_FIRE_BURN_TICKS;
        burnPulseCells.add(gf.cell);
      }
    }
    if (surviving.length > 0) s.groundFires = surviving;
    else delete s.groundFires;

    if (burnPulseCells.size > 0) {
      let anyKilled = false;
      for (const t of s.troops) {
        if (t.hp <= 0) continue;
        const c = t.progress < CELL / 2 ? t.from : t.to;
        if (!burnPulseCells.has(c)) continue;
        t.hp -= GROUND_FIRE_TROOP_DAMAGE;
        const pos = troopPosition(s, t);
        events.push({ type: 'ground-fire-burn', cell: c, x: pos.x, y: pos.y, troop: t.uid });
        if (t.hp <= 0) {
          anyKilled = true;
          events.push({ type: 'death', x: pos.x, y: pos.y, player: t.player });
        }
      }
      if (anyKilled) s.troops = s.troops.filter((t) => t.hp > 0);
      if (cfg.embodiment && s.tick % 60 === 0) {
        for (const p of players(s)) {
          const sp = s.spirits[p];
          if (!alive(s, p) || sp.mode !== 'embodied' || !sp.avatar || sp.avatar.status !== 'active') continue;
          const ac = cellOf(s, sp.avatar.x, sp.avatar.y);
          if (!burningCells.has(ac)) continue;
          events.push({ type: 'ground-fire-burn', cell: ac, x: sp.avatar.x, y: sp.avatar.y, avatar: p });
          damageAvatar(s, cfg, p, GROUND_FIRE_AVATAR_DAMAGE, events);
        }
      }
    }
  }

  // 5. Periodic telegraphed ignition when no building is currently telegraphed or burning.
  if (
    s.tick >= fireCfg.ignitionTick &&
    (s.tick - fireCfg.ignitionTick) % fireCfg.ignitionIntervalTicks === 0 &&
    !s.towers.some((t) => t.fire !== undefined)
  ) {
    const candidates = s.towers
      .filter((t) => t.demolish === 0 && alive(s, t.player) && isCombustible(cfg, t))
      .sort((a, b) => a.uid - b.uid);
    if (candidates.length > 0) {
      const cycle = Math.floor((s.tick - fireCfg.ignitionTick) / fireCfg.ignitionIntervalTicks);
      const chosen = candidates[cycle % candidates.length];
      chosen.fire = { phase: 'telegraph', timer: fireCfg.telegraphTicks, spreadTimer: 0, burnTimer: 0 };
      // Light up a scatter of red warning tiles across the map (other wood towers + open cells) so only a few actually get struck!
      const totalCells = s.width * s.height;
      const warningSet = new Set<number>([chosen.cell]);
      const decoyStrikes: number[] = [];
      let hash = ((s.tick + 1) * 2654435761 ^ (chosen.uid * 1597334677)) >>> 0;
      const nextHash = () => {
        hash = (Math.imul(hash ^ (hash >>> 15), 2246822519) + 3266489917) >>> 0;
        return hash;
      };
      // Include up to 3 other wooden towers as red decoys to heighten tension across both bases.
      const otherWood = candidates.filter((c) => c.uid !== chosen.uid);
      for (let i = 0; i < Math.min(3, otherWood.length); i++) {
        const pick = otherWood[(cycle + i * 3 + (nextHash() % otherWood.length)) % otherWood.length];
        warningSet.add(pick.cell);
      }
      // Scatter additional red warning tiles on open ground around the map (~9-11 total warning tiles).
      const targetWarnCount = Math.min(totalCells, Math.max(6, Math.min(11, Math.floor(totalCells / 12))));
      for (let tries = 0; tries < 60 && warningSet.size < targetWarnCount; tries++) {
        const c = nextHash() % totalCells;
        if (warningSet.has(c) || !terrainAt(s, cfg, c).troops) continue;
        warningSet.add(c);
        if (decoyStrikes.length < 3 && !s.towers.some((tw) => tw.cell === c) && !s.bases.includes(c)) {
          const kId = terrainIds(cfg)[s.terrain[c]];
          if (kId !== 'shallows' && kId !== 'deep') decoyStrikes.push(c);
        }
      }
      const warningCells = [...warningSet].sort((a, b) => a - b);
      const strikeCells = [chosen.cell, ...decoyStrikes].sort((a, b) => a - b);
      s.fireStorm = { timer: fireCfg.telegraphTicks, warningCells, strikeCells };
      events.push({ type: 'firestorm-warning', warningCells, strikeCells });
      events.push({ type: 'fire', kind: 'telegraph', uid: chosen.uid, cell: chosen.cell, source: 'storm' });
    }
  }
}

/**
 * Deterministic seasonal river flooding when `cfg.flooding` is enabled.
 * Shallow riverbanks (`shallows`) telegraph with a warning phase, swell into impassable `deep` water
 * (extinguishing adjacent fires, nudging stranded troops to dry ground, and eroding submerged towers),
 * and then recede back to `shallows`.
 */
function runFlood(s: State, cfg: Config, events: GameEvent[]) {
  const floodCfg = cfg.flooding;
  if (!floodCfg) return;
  const kinds = terrainIds(cfg);
  const shallowsIdx = kinds.indexOf('shallows');
  const deepIdx = kinds.indexOf('deep');
  if (shallowsIdx < 0 || deepIdx < 0) return;

  const isPlantedCastle = (cell: number) =>
    players(s).some((p) => alive(s, p) && hasBase(s, p) && s.bases[p] === cell);

  if (s.flood) {
    if (s.flood.phase === 'warn') {
      if (--s.flood.timer > 0) return;
      const floodable = s.flood.cells.filter((c) => s.terrain[c] === shallowsIdx && !isPlantedCastle(c));
      if (!floodable.length) {
        delete s.flood;
        return;
      }
      const nextTerrain = [...s.terrain];
      for (const c of floodable) nextTerrain[c] = deepIdx;
      const nextState = { ...s, terrain: nextTerrain };
      const nextBlocked = blockedCells(nextState, cfg);
      const nextCost = cellCosts(nextState, cfg);
      const nextToCastles = castleDistances(nextState, nextBlocked, nextCost);
      let blocksRoute = false;
      for (const p of players(s)) {
        for (const q of players(s)) {
          if (p < q && alive(s, p) && alive(s, q) && hasBase(s, p) && hasBase(s, q) && enemies(s, p, q)) {
            if (nextStep(nextState, s.bases[p], s.bases[q], nextToCastles[q], nextCost) === null) {
              blocksRoute = true;
              break;
            }
          }
        }
        if (blocksRoute) break;
      }
      if (blocksRoute) {
        delete s.flood;
        return;
      }
      for (const c of floodable) setTerrain(s, c, deepIdx, events);
      const floodSet = new Set(floodable);
      // Rising floodwaters extinguish fires on or directly beside flooded riverbanks (both towers and ground flames!).
      for (const t of s.towers) {
        if (!t.fire) continue;
        if (floodSet.has(t.cell) || neighbours(s, t.cell).some((n) => floodSet.has(n))) {
          delete t.fire;
          events.push({ type: 'fire', kind: 'extinguished', uid: t.uid, cell: t.cell, player: t.player });
        }
      }
      if (s.groundFires?.length) {
        s.groundFires = s.groundFires.filter(
          (gf) => !floodSet.has(gf.cell) && !neighbours(s, gf.cell).some((n) => floodSet.has(n)),
        );
        if (!s.groundFires.length) delete s.groundFires;
      }
      // Rescue any troop completely trapped on flooded bank cells onto the nearest dry walkable tile.
      const byUid = cfg.garrisons?.localDefenders ? new Map<number, Troop>(s.troops.map((t) => [t.uid, t])) : null;
      for (const t of s.troops) {
        if (t.hp <= 0) continue;
        if (!floodSet.has(t.from) && !floodSet.has(t.to)) continue;
        if (nextBlocked[t.from] && nextBlocked[t.to]) {
          if (byUid && cfg.garrisons) disengageTroop(t, byUid, cfg.garrisons.meleeTicks);
          const pos = troopPosition(s, t);
          const safe = nearestWalkableCell(s, nextBlocked, pos.x, pos.y);
          if (safe !== null) {
            t.from = safe;
            t.to = safe;
            t.progress = 0;
          }
        }
      }
      s.flood = { phase: 'flooded', timer: floodCfg.durationTicks, cells: floodable };
      events.push({ type: 'flood', phase: 'flooded', cells: floodable });
      return;
    }

    // High-tide phase: erode towers sitting in flooded riverbanks every 2 seconds.
    if (s.flood.timer > 0 && s.flood.timer % 120 === 0 && floodCfg.towerDamage > 0) {
      const floodSet = new Set(s.flood.cells);
      const destroyed: Tower[] = [];
      for (const t of s.towers) {
        if (!floodSet.has(t.cell) || t.hp === undefined || t.hp <= 0 || !alive(s, t.player)) continue;
        t.hp = Math.max(0, t.hp - floodCfg.towerDamage);
        if (t.hp <= 0) destroyed.push(t);
      }
      if (destroyed.length > 0) {
        const gone = new Set(destroyed.map((t) => t.uid));
        s.towers = s.towers.filter((t) => !gone.has(t.uid));
        if (cfg.garrisons?.localDefenders) orphanDefenders(s, gone);
        for (const t of destroyed) {
          const def = cfg.content.towers[t.id];
          if (def.kind === 'spawner') {
            s.garrison[t.player][def.troop] = Math.min(s.garrison[t.player][def.troop], garrisonRoom(s, cfg, t.player, def.troop));
          }
          events.push({ type: 'tower-destroyed', uid: t.uid, cell: t.cell, player: t.player });
        }
      }
    }

    if (--s.flood.timer <= 0) {
      const cells = s.flood.cells;
      for (const c of cells) {
        if (s.terrain[c] === deepIdx) setTerrain(s, c, shallowsIdx, events);
      }
      events.push({ type: 'flood', phase: 'receded', cells });
      delete s.flood;
    }
    return;
  }

  if (s.tick >= floodCfg.firstFloodTicks && (s.tick - floodCfg.firstFloodTicks) % floodCfg.intervalTicks === 0) {
    const cells: number[] = [];
    for (let c = 0; c < s.terrain.length; c++) {
      if (s.terrain[c] === shallowsIdx && !isPlantedCastle(c)) cells.push(c);
    }
    if (cells.length > 0) {
      s.flood = { phase: 'warn', timer: floodCfg.warnTicks, cells };
      events.push({ type: 'flood', phase: 'warn', cells });
    }
  }
}

/** Advance one tick. Mutates `s` and returns what happened, for drawing and sound. */
export function step(s: State, cfg: Config, actions: Action[] = []): GameEvent[] {
  const events: GameEvent[] = [];
  for (const a of actions) apply(s, cfg, a, events);
  if (s.winner !== null) return events;
  s.tick++;
  const standing = players(s).filter((p) => alive(s, p));
  autoPlaceBases(s, cfg, events);

  if (s.tick % cfg.rules.incomeTicks === 0) for (const p of standing) if (hasBase(s, p)) s.gold[p] += cfg.rules.goldPerIncome;
  if (cfg.embodiment) {
    runAvatars(s, cfg, events);
    for (const t of s.troops) {
      if (t.slowTimer !== undefined) {
        if (--t.slowTimer <= 0) {
          delete t.slowTimer;
          delete t.slowPercent;
        }
      }
    }
  }

  const sold = new Set<number>();
  for (const tower of s.towers) {
    if (tower.hp !== undefined && tower.hp <= 0) continue;
    if (tower.demolish > 0) {
      if (--tower.demolish === 0) {
        sold.add(tower.uid);
        s.gold[tower.player] += Math.floor((cfg.content.towers[tower.id].cost * cfg.rules.refundPercent) / 100);
      }
    } else if (alive(s, tower.player)) {
      runTower(s, cfg, tower, events);
      s.troops = s.troops.filter((t) => t.hp > 0);
    }
  }
  const combatDestroyed = s.towers.filter((t) => !sold.has(t.uid) && t.hp !== undefined && t.hp <= 0);
  if (sold.size > 0 || combatDestroyed.length > 0) {
    const removed = new Set<number>(sold);
    for (const t of combatDestroyed) removed.add(t.uid);
    s.towers = s.towers.filter((t) => !removed.has(t.uid));
    if (cfg.garrisons?.localDefenders) orphanDefenders(s, removed);
    for (const t of combatDestroyed) {
      const def = cfg.content.towers[t.id];
      if (def.kind === 'spawner') {
        s.garrison[t.player][def.troop] = Math.min(s.garrison[t.player][def.troop], garrisonRoom(s, cfg, t.player, def.troop));
      }
      events.push({ type: 'tower-destroyed', uid: t.uid, cell: t.cell, player: t.player });
    }
  }

  if (cfg.fire) runFire(s, cfg, events);

  moveSpirits(s, cfg);
  // After the bodies move (so reach is current) and before routes are found (so a change re-routes everyone this tick).
  runMachines(s, cfg, events);
  if (cfg.flooding) runFlood(s, cfg, events);
  // Routes are found afresh every tick, so a new building or changed terrain re-routes every troop at once.
  const blocked = blockedCells(s, cfg);
  const cost = cellCosts(s, cfg);
  const toCastles = castleDistances(s, blocked, cost);
  if (cfg.garrisons?.localDefenders) spawnLocalDefenders(s, cfg, blocked, toCastles, cost, events);
  marchOut(s, cfg, blocked, toCastles, cost);
  if (cfg.garrisons?.localDefenders) {
    updateRallyDestinations(s, cfg, blocked);
    updateEngagements(s, cfg);
  }
  moveTroops(s, cfg, blocked, toCastles, cost, events);
  if (cfg.garrisons?.localDefenders) resolveMelee(s, cfg, events);

  for (const p of standing) if (!alive(s, p)) knockOut(s, p, events);
  s.winner = evaluateObjective(s, cfg.objective);
  return events;
}

/** Is this cell next to another? Used by tests and tools. */
export const adjacent = (s: State, a: number, b: number) => neighbours(s, a).includes(b);
