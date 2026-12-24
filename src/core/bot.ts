/**
 * A very simple opponent: it places a modest defense near enemies' routes, expands spawners across its land,
 * and launches waves at the weakest enemy once its garrison fills up.
 * Its spirit stays on its castle and flies as the wisp to build anywhere on its land, unless it is a keeper (below).
 */
import { blockedCells, cellCosts, distances, nextStep, terrainAt } from './grid';
import { CELL, alive, checkBuild, checkPlaceBase, enemies, garrisonRoom, hasBase, inReach, inTerritory, machineInReach, players, spawnerLocalCap, spiritDef, walkable } from './sim';
import type { Action, Config, Player, SpiritMode, State } from './types';

export interface BotOptions {
  /**
   * A keeper walks to the map's machines: 10 to 30 seconds in, then every 60 to 120 seconds (seeded), its body walks to the nearest one,
   * cranks it toward its other state until it changes, and walks home. Off by default, so bots play as before.
   */
  keeper?: boolean;
}

/** Small seeded random numbers (mulberry32), so bot matches can be repeated. */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return (t ^ (t >>> 14)) >>> 0;
  };
}

export function createBot(player: Player, seed: number, options: BotOptions = {}) {
  const random = rng(seed);
  let want: string | null = null;
  let attackShare = 60 + (random() % 41);
  const maxShooters = 7 + (random() % 2);
  const keeper = options.keeper ? createKeeper(player, seed) : null;
  let scoutGoal: number | null = null;
  let scoutDir = { x: 0, y: 0 };
  return (s: State, cfg: Config): Action[] => {
    if (s.winner !== null || !alive(s, player)) return [];
    if (!hasBase(s, player)) {
      if (scoutGoal === null || checkPlaceBase(s, cfg, player, scoutGoal % s.width, Math.floor(scoutGoal / s.width), true) !== null) {
        scoutGoal = pickBaseSite(s, cfg, player, random);
      }
      if (scoutGoal === null) return [];
      const gx = scoutGoal % s.width, gy = Math.floor(scoutGoal / s.width);
      if (inReach(s, cfg, player, scoutGoal) && checkPlaceBase(s, cfg, player, gx, gy) === null) {
        const out: Action[] = [];
        if (scoutDir.x || scoutDir.y) {
          scoutDir = { x: 0, y: 0 };
          out.push({ type: 'spirit-move', player, x: 0, y: 0 });
        }
        out.push({ type: 'place-base', player, x: gx, y: gy });
        scoutGoal = null;
        return out;
      }
      if (s.tick % 6 !== 0) return [];
      const sp = s.spirits[player];
      const dx = gx * CELL - sp.x, dy = gy * CELL - sp.y;
      const nx = Math.abs(dx) > CELL / 4 ? Math.sign(dx) : 0;
      const ny = Math.abs(dy) > CELL / 4 ? Math.sign(dy) : 0;
      if (nx !== scoutDir.x || ny !== scoutDir.y) {
        scoutDir = { x: nx, y: ny };
        return [{ type: 'spirit-move', player, x: nx, y: ny }];
      }
      return [];
    }
    // While the keeper is out walking, the bot doesn't fly off to build.
    if (keeper) {
      const walk = keeper(s, cfg);
      if (walk) return walk;
    }
    if (s.tick % 90 !== 0) return [];
    const actions: Action[] = [];
    // Mode changes and the move go in the same tick; actions apply in order.
    const as = (mode: SpiritMode, action: Action): Action[] =>
      s.spirits[player].mode === mode ? [action] : [{ type: 'spirit-mode', player, mode }, action];
    const foes = players(s).filter((q) => alive(s, q) && hasBase(s, q) && enemies(s, player, q));
    const castleArmy = Object.values(s.garrison[player]).reduce((a, b) => a + b, 0);
    const defenderArmy = cfg.garrisons?.localDefenders
      ? s.troops.filter((t) => t.player === player && t.role === 'defend' && t.hp > 0).length
      : 0;
    const army = castleArmy + defenderArmy;
    const cap = cfg.garrisons?.localDefenders
      ? s.towers.filter((t) => t.player === player && t.demolish === 0).reduce((sum, t) => sum + spawnerLocalCap(cfg, t.id), 0)
      : Object.keys(cfg.content.troops).reduce((sum, id) => sum + garrisonRoom(s, cfg, player, id), 0);
    const attackAt = cap > 0 ? Math.min(cap, Math.max(4, Math.floor((cap * attackShare) / 100))) : 1;
    if (army >= attackAt && foes.length) {
      attackShare = 60 + (random() % 41);
      // The weakest castle; a tie is broken at random, so bots don't all pick on the same player.
      const weakest = foes.filter((q) => s.baseHealth[q] === Math.min(...foes.map((f) => s.baseHealth[f])));
      const target = weakest[random() % weakest.length];
      actions.push({ type: 'launch', player, target });
    }
    // Build a modest defense of shooters, then invest in spawners so armies keep growing.
    const kit = spiritDef(s, cfg, player).kit;
    const shooters = kit.filter((id) => cfg.content.towers[id].kind === 'shooter');
    const spawners = kit.filter((id) => cfg.content.towers[id].kind === 'spawner');
    const shooterCount = s.towers.filter(
      (t) => t.player === player && t.demolish === 0 && cfg.content.towers[t.id].kind === 'shooter',
    ).length;
    if (want === null) {
      const pickShooter = shooters.length > 0 && (!spawners.length || (shooterCount < maxShooters && random() % 10 < 7));
      const pool = pickShooter ? shooters : spawners;
      if (!pool.length) return actions;
      want = pool[random() % pool.length];
    }
    if (s.gold[player] < cfg.content.towers[want].cost) return actions;
    const def = cfg.content.towers[want];
    const cell = pickBuildCell(s, cfg, player, want, foes, random);
    if (cell === null) {
      // If a shooter has no open spot covering an enemy route, switch to a spawner instead of stalling.
      want = def.kind === 'shooter' && spawners.length ? spawners[random() % spawners.length] : null;
      return actions;
    }
    const x = cell % s.width, y = Math.floor(cell / s.width);
    const tower = want;
    want = null;
    actions.push(...as('cursor', { type: 'build', player, tower, x, y }));
    return actions;
  };
}

/** Pick a defensible base location during free-base-placement: favors natural rock cover and reasonable walking distance. */
function pickBaseSite(s: State, cfg: Config, player: Player, random: () => number): number | null {
  const sp = s.spirits[player];
  const sx = Math.round(sp.x / CELL), sy = Math.round(sp.y / CELL);
  const scored: { cell: number; score: number }[] = [];
  for (let y = 0; y < s.height; y++) {
    for (let x = 0; x < s.width; x++) {
      if (checkPlaceBase(s, cfg, player, x, y, true) !== null) continue;
      let cover = 0;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= s.width || ny >= s.height) continue;
          if (!terrainAt(s, cfg, ny * s.width + nx).troops) cover++;
        }
      }
      const walkDist = Math.abs(x - sx) + Math.abs(y - sy);
      // Prefer moderate travel (2..6 tiles) with rock cover nearby, plus seeded variety.
      const distPenalty = walkDist > 6 ? (walkDist - 6) * 4 : walkDist === 0 ? 4 : 0;
      const edgeBonus = x === 0 || x === s.width - 1 || y === 0 || y === s.height - 1 ? 2 : 0;
      const score = Math.min(cover, 5) * 4 + edgeBonus - distPenalty + (random() % 7);
      scored.push({ cell: y * s.width + x, score });
    }
  }
  if (!scored.length) return null;
  scored.sort((a, b) => b.score - a.score || a.cell - b.cell);
  return scored[0].cell;
}

/** Pick a valid cell for `tower`: shooters near an enemy route, spawners anywhere on our land (preferring off-route). */
function pickBuildCell(
  s: State,
  cfg: Config,
  player: Player,
  tower: string,
  foes: Player[],
  random: () => number,
): number | null {
  const goal = s.bases[player], blocked = blockedCells(s, cfg), cost = cellCosts(s, cfg), d = distances(s, goal, blocked, cost);
  const path: number[] = [];
  for (const q of foes) {
    for (let c = nextStep(s, s.bases[q], goal, d, cost); c !== null && c !== goal; c = nextStep(s, c, goal, d, cost)) path.push(c);
  }
  const onPath = new Set(path);
  const def = cfg.content.towers[tower];
  const primary: number[] = [];
  const fallback: number[] = [];

  for (let y = 0; y < s.height; y++) {
    for (let x = 0; x < s.width; x++) {
      const cell = y * s.width + x;
      if (blocked[cell] || !inTerritory(s, cfg.rules, player, cell, cfg.content.towers)) continue;
      if (def.kind === 'shooter') {
        const adjacent = path.some((c) => Math.abs((c % s.width) - x) + Math.abs(Math.floor(c / s.width) - y) <= 1);
        if (adjacent) primary.push(cell);
        else {
          const rangeSq = def.range * def.range;
          const inRange = path.some((c) => {
            const dx = ((c % s.width) - x) * 1000, dy = (Math.floor(c / s.width) - y) * 1000;
            return dx * dx + dy * dy <= rangeSq;
          });
          if (inRange) fallback.push(cell);
        }
      } else {
        if (!onPath.has(cell)) primary.push(cell);
        else fallback.push(cell);
      }
    }
  }

  for (const pool of [primary, fallback]) {
    while (pool.length) {
      const i = random() % pool.length;
      const cell = pool[i];
      pool[i] = pool[pool.length - 1];
      pool.pop();
      if (!checkBuild(s, cfg, player, tower, cell % s.width, Math.floor(cell / s.width))) return cell;
    }
  }
  return null;
}

/**
 * The keeper's walk: idle, then out to a machine, crank it, and home again. It returns the actions for this tick,
 * or null when it is idle and the bot may do as usual. It steers by the route finder over cells its body can walk.
 */
function createKeeper(player: Player, seed: number) {
  const random = rng(seed ^ 0x5eed);
  const SECOND = 60;
  const gap = () => (60 + (random() % 61)) * SECOND;
  let phase: 'idle' | 'out' | 'crank' | 'home' = 'idle';
  // The first trip comes early (10 to 30 seconds in), so even a short bot match sees the machine used.
  let nextTrip = (10 + (random() % 21)) * SECOND, machine = -1, wasOpen = false, crankUntil = 0, giveUpAt = 0;
  let sent = { x: 0, y: 0 };

  /** Which way to step toward the nearest goal cell, over cells the body can walk, or null if it is there. */
  function steer(s: State, cfg: Config, goals: (cell: number) => boolean): { x: number; y: number } | null {
    const sp = s.spirits[player];
    const here = Math.floor((sp.y + CELL / 2) / CELL) * s.width + Math.floor((sp.x + CELL / 2) / CELL);
    const centred = Math.abs(sp.x - (here % s.width) * CELL) < CELL / 8 && Math.abs(sp.y - Math.floor(here / s.width) * CELL) < CELL / 8;
    if (goals(here) && centred) return null;
    // Breadth-first from where it stands; the first step of the shortest walk to a goal cell.
    const first = new Map<number, number>([[here, -1]]);
    const queue = [here];
    let found = goals(here) ? here : -1;
    for (let i = 0; i < queue.length && found < 0; i++) {
      const c = queue[i], x = c % s.width, y = Math.floor(c / s.width);
      for (const n of [y > 0 ? c - s.width : -1, x < s.width - 1 ? c + 1 : -1, y < s.height - 1 ? c + s.width : -1, x > 0 ? c - 1 : -1]) {
        if (n < 0 || first.has(n) || !walkable(s, cfg, player, n)) continue;
        first.set(n, first.get(c) === -1 ? n : first.get(c)!);
        if (goals(n)) { found = n; break; }
        queue.push(n);
      }
    }
    if (found < 0) return { x: 0, y: 0 };
    // Head for the centre of the next cell (or of this one, once there), one axis at a time.
    const to = found === here ? here : first.get(found)!;
    const dx = (to % s.width) * CELL - sp.x, dy = Math.floor(to / s.width) * CELL - sp.y;
    const near = CELL / 16;
    if (Math.abs(dx) > near) return { x: Math.sign(dx), y: 0 };
    if (Math.abs(dy) > near) return { x: 0, y: Math.sign(dy) };
    return { x: 0, y: 0 };
  }

  const move = (dir: { x: number; y: number }): Action[] => {
    if (dir.x === sent.x && dir.y === sent.y) return [];
    sent = dir;
    return [{ type: 'spirit-move', player, ...dir }];
  };

  return (s: State, cfg: Config): Action[] | null => {
    const machines = cfg.map.machines ?? [];
    if (!machines.length) return null;
    const sp = s.spirits[player];
    const walk = (actions: Action[]): Action[] => (sp.mode === 'walk' ? actions : [{ type: 'spirit-mode', player, mode: 'walk' }, ...actions]);
    if (phase === 'idle') {
      if (s.tick < nextTrip) return null;
      // The nearest machine, by straight-line distance from the castle; the first on a tie.
      const home = s.bases[player], hx = home % s.width, hy = Math.floor(home / s.width);
      const far = (i: number) => Math.min(...machines[i].at.map(({ x, y }) => (x - hx) ** 2 + (y - hy) ** 2));
      machine = machines.map((_, i) => i).reduce((a, b) => (far(b) < far(a) ? b : a));
      phase = 'out';
      giveUpAt = s.tick + 30 * SECOND;
      sent = { x: 0, y: 0 };
    }
    if (phase === 'out') {
      // Can't get there (walled off by enemy buildings, say): go home and build instead.
      if (s.tick >= giveUpAt) { phase = 'home'; return move({ x: 0, y: 0 }); }
      if (machineInReach(s, cfg, player, machine)) {
        phase = 'crank';
        wasOpen = s.machines[machine].open;
        crankUntil = s.tick + 45 * SECOND;
        const { x, y } = machines[machine].at[0];
        sent = { x: 0, y: 0 };
        return walk([{ type: 'hold', player, x, y, way: wasOpen ? -1 : 1 }]);
      }
      const at = machines[machine].at.map(({ x, y }) => y * s.width + x);
      // Aim for a cell well inside reach, so stopping a little off its centre still reaches.
      const reach = spiritDef(s, cfg, player).reach * (CELL / 1000) - CELL / 4;
      const reachFrom = (cell: number) => at.some((m) => inReachOfCell(s, cell, m, reach));
      return walk(move(steer(s, cfg, reachFrom) ?? { x: 0, y: 0 }));
    }
    if (phase === 'crank') {
      const m = s.machines[machine];
      // Done once it has changed, or given up after 45 seconds of being held back.
      if (m.open !== wasOpen || s.tick >= crankUntil) {
        phase = 'home';
        return [{ type: 'hold', player, x: 0, y: 0, way: 0 }];
      }
      // Something knocked the hand off (it can't while the keeper stands still, but just in case): hold again.
      if (!sp.hold && sp.mode === 'walk') {
        const { x, y } = machines[machine].at[0];
        return [{ type: 'hold', player, x, y, way: wasOpen ? -1 : 1 }];
      }
      return [];
    }
    // Home: back onto the castle, then idle until the next trip.
    const dir = steer(s, cfg, (cell) => cell === s.bases[player]);
    if (!dir) {
      phase = 'idle';
      nextTrip = s.tick + gap();
      return move({ x: 0, y: 0 });
    }
    return walk(move(dir));
  };
}

/** Would a body standing on the centre of `from` reach `cell`? The same squared-distance rule as `inReach`. */
function inReachOfCell(s: State, from: number, cell: number, reach: number): boolean {
  const dx = ((cell % s.width) - (from % s.width)) * CELL, dy = (Math.floor(cell / s.width) - Math.floor(from / s.width)) * CELL;
  return dx * dx + dy * dy <= reach * reach;
}
