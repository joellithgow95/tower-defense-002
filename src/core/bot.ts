/**
 * A very simple opponent: now and then it builds near an enemy's route, and it attacks the weakest enemy once its garrison is big enough.
 * Its spirit stays on its castle and flies as the wisp to build anywhere on its land, unless it is a keeper (below).
 */
import { blockedCells, cellCosts, distances, nextStep } from './grid';
import { CELL, alive, checkBuild, enemies, machineInReach, players, spiritDef, walkable } from './sim';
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
  let attackAt = 4 + (random() % 6);
  const keeper = options.keeper ? createKeeper(player, seed) : null;
  return (s: State, cfg: Config): Action[] => {
    if (s.winner !== null || !alive(s, player)) return [];
    // While the keeper is out walking, the bot doesn't fly off to build.
    if (keeper) {
      const walk = keeper(s, cfg);
      if (walk) return walk;
    }
    if (s.tick % 90 !== 0) return [];
    // Mode changes and the move go in the same tick; actions apply in order.
    const as = (mode: SpiritMode, action: Action): Action[] =>
      s.spirits[player].mode === mode ? [action] : [{ type: 'spirit-mode', player, mode }, action];
    const foes = players(s).filter((q) => alive(s, q) && enemies(s, player, q));
    const army = Object.values(s.garrison[player]).reduce((a, b) => a + b, 0);
    if (army >= attackAt && foes.length) {
      attackAt = 4 + (random() % 6);
      // The weakest castle; a tie is broken at random, so bots don't all pick on the same player.
      const weakest = foes.filter((q) => s.baseHealth[q] === Math.min(...foes.map((f) => s.baseHealth[f])));
      const target = weakest[random() % weakest.length];
      return [{ type: 'launch', player, target }];
    }
    // Mostly shooters, sometimes a spawner, from its spirit's kit.
    if (want === null) {
      const kit = spiritDef(s, cfg, player).kit;
      const shooters = kit.filter((id) => cfg.content.towers[id].kind === 'shooter');
      const spawners = kit.filter((id) => cfg.content.towers[id].kind === 'spawner');
      const pool = (random() % 10 < 6 && shooters.length) || !spawners.length ? shooters : spawners;
      want = pool[random() % pool.length];
    }
    if (s.gold[player] < cfg.content.towers[want].cost) return [];
    // Cells on or beside the routes enemies take to our castle.
    const goal = s.bases[player], cost = cellCosts(s, cfg), d = distances(s, goal, blockedCells(s, cfg), cost);
    const path: number[] = [];
    for (const q of foes) {
      for (let c = nextStep(s, s.bases[q], goal, d, cost); c !== null && c !== goal; c = nextStep(s, c, goal, d, cost)) path.push(c);
    }
    const options: Action[] = [];
    for (let y = 0; y < s.height; y++) {
      for (let x = 0; x < s.width; x++) {
        const near = path.some((c) => Math.abs((c % s.width) - x) + Math.abs(Math.floor(c / s.width) - y) <= 1);
        if (near && !checkBuild(s, cfg, player, want, x, y)) options.push({ type: 'build', player, tower: want, x, y });
      }
    }
    if (!options.length) return [];
    want = null;
    return as('cursor', options[random() % options.length]);
  };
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
