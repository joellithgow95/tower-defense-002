/**
 * One game room's rules, with no networking: the server (worker/index.ts) feeds it messages and a clock,
 * and tests drive it directly. It never runs the game; it only orders actions and keeps the turn clock.
 */
import { MAP_ID, type Mode, defaultChoice, defaultMatchSettings, isMode, modes, parseMatchSettings } from '../core/config';
import { CONTENT_ID, SCENARIO_ID, SCENARIO_VERSION, defaultScenarioId, parseScenarioMatchSettings } from '../core/scenario';
import spiritContent from '../../content/spirits.json';
import { defaultSpirits } from '../core/sim';
import type { Action } from '../core/types';
import { type ClientMessage, MAX_NAME, type ServerMessage, type Stamped, TURN_MS, TURN_TICKS } from './protocol';

/** Maximum catch-up turns emitted in a single server timer callback (1 second at 50 ms/turn). */
const MAX_CATCHUP_TURNS = 20;

/**
 * Wall-clock turn scheduler for the online room server (worker/index.ts).
 * Keeps match speed locked to real time even if edge timers drift or fire late, while still
 * advancing 1 turn if the runtime freezes `Date.now()` between pure timer callbacks.
 */
export function advanceTurnClock(
  lastTurnAt: number | null,
  now: number,
  turnMs = TURN_MS,
  maxCatchup = MAX_CATCHUP_TURNS,
): { turns: number; nextLastTurnAt: number; delayMs: number } {
  if (lastTurnAt === null) return { turns: 0, nextLastTurnAt: now, delayMs: turnMs };
  const elapsed = now - lastTurnAt;
  // If Date.now() did not advance across a timer boundary (or moved backwards), still emit one turn so the room never stalls.
  if (elapsed <= 0) return { turns: 1, nextLastTurnAt: now, delayMs: turnMs };
  // Timer woke noticeably early: wait for the rest of the turn window.
  if (elapsed < turnMs - 4) return { turns: 0, nextLastTurnAt: lastTurnAt, delayMs: Math.max(1, turnMs - elapsed) };
  // Within 4 ms jitter tolerance of the target boundary: close one turn and keep the grid aligned.
  if (elapsed < turnMs) {
    const nextLastTurnAt = lastTurnAt + turnMs;
    return { turns: 1, nextLastTurnAt, delayMs: Math.max(1, nextLastTurnAt + turnMs - now) };
  }
  const rawTurns = Math.floor(elapsed / turnMs);
  const turns = Math.min(rawTurns, maxCatchup);
  const nextLastTurnAt = rawTurns > maxCatchup ? now : lastTurnAt + turns * turnMs;
  return { turns, nextLastTurnAt, delayMs: Math.max(1, nextLastTurnAt + turnMs - now) };
}

/** Limits that keep one misbehaving browser from flooding a room. */
const MAX_PEOPLE = 12;
const MAX_ACTIONS_PER_TURN = 20;

interface Person { name: string; send: (m: ServerMessage) => void; online: boolean; actionsThisTurn: number }

export class RoomCore {
  phase: 'lobby' | 'playing' = 'lobby';
  /**
   * The scenario, map id and mode. The room has no scenario or map files (the server isn't built with them),
   * so it checks only that their ids are valid; the host's game offers only valid combinations.
   */
  scenario: string = defaultScenarioId;
  map: string = defaultChoice.map;
  mode: Mode = defaultChoice.mode;
  /** Selected in the lobby, frozen for the duration of each match and retained on return to the lobby. */
  private settings = parseMatchSettings(defaultMatchSettings);
  /** seats[p] is the client id sitting as player p, or null for a bot. */
  seats: (string | null)[] = [null, null];
  /** spirits[p] is seat p's spirit, kept when someone stands up so a bot plays it. */
  spirits: string[] = defaultSpirits(2);
  people = new Map<string, Person>();
  build: string | null = null;
  host: string | null = null;

  // The current match.
  seed = 0;
  humans: boolean[] = [];
  upTo = 0;
  actions: Stamped[] = [];
  private pending: Stamped[] = [];
  private fingerprints = new Map<number, string>();
  private desynced = false;

  constructor(private random: () => number = Math.random) {}

  /** The clock should run only during a match with someone connected. */
  get running() { return this.phase === 'playing' && [...this.people.values()].some((p) => p.online); }

  /** A browser connected and said hello. Returns false (after telling it why) if it can't join. */
  join(client: string, rawName: string, build: string, send: (m: ServerMessage) => void): boolean {
    const known = this.people.get(client);
    if (!known && this.people.size >= MAX_PEOPLE) { send({ t: 'error', message: 'This room is full.' }); return false; }
    if (this.build && this.build !== build && (this.phase === 'playing' || this.anyoneOnline())) {
      send({ t: 'error', message: 'This room is running a different version of the game. Refresh the page to update.' });
      return false;
    }
    this.build = build;
    const name = (rawName.trim() || 'Player').slice(0, MAX_NAME);
    this.people.set(client, { name, send, online: true, actionsThisTurn: 0 });
    if (!this.host || !this.people.get(this.host)?.online) this.host = client;
    // A newcomer to the lobby takes the first empty seat.
    if (this.phase === 'lobby' && !this.seats.includes(client)) {
      const free = this.seats.indexOf(null);
      if (free >= 0) this.seats[free] = client;
    }
    if (this.phase === 'playing') send(this.startMessage());
    this.broadcastRoom();
    return true;
  }

  leave(client: string) {
    const person = this.people.get(client);
    if (!person) return;
    person.online = false;
    // In the lobby you lose your seat; in a match it waits for you to reconnect.
    if (this.phase === 'lobby') {
      this.seats = this.seats.map((s) => (s === client ? null : s));
      this.people.delete(client);
    }
    if (this.host === client) this.host = [...this.people.entries()].find(([, p]) => p.online)?.[0] ?? null;
    this.broadcastRoom();
  }

  receive(client: string, m: ClientMessage) {
    const person = this.people.get(client);
    if (!person?.online || !m || typeof m !== 'object') return;
    const isHost = client === this.host;
    if (m.t === 'name') {
      person.name = String(m.name ?? '').trim().slice(0, MAX_NAME) || person.name;
      this.broadcastRoom();
    } else if (m.t === 'sit' && this.phase === 'lobby') {
      if (m.seat !== null && (!Number.isInteger(m.seat) || m.seat < 0 || m.seat >= this.seats.length || this.seats[m.seat] !== null)) return;
      this.seats = this.seats.map((s) => (s === client ? null : s));
      if (m.seat !== null) this.seats[m.seat] = client;
      this.broadcastRoom();
    } else if (m.t === 'setup' && isHost && this.phase === 'lobby' && isMode(m.mode) && typeof m.map === 'string' && MAP_ID.test(m.map) && m.map.length <= 40) {
      const nextScenario = m.scenario === undefined ? this.scenario : m.scenario;
      if (typeof nextScenario !== 'string' || !SCENARIO_ID.test(nextScenario) || nextScenario.length > 40) return;
      const scenarioChanged = nextScenario !== this.scenario;
      this.scenario = nextScenario;
      this.map = m.map;
      this.mode = m.mode;
      // Reset overrides when switching scenarios so stale overrides from another scenario do not leak.
      if (scenarioChanged) this.settings = parseMatchSettings(defaultMatchSettings);
      const size = modes[m.mode].teams.length;
      const overflow = this.seats.slice(size).filter((seat) => seat !== null);
      this.seats = Array.from({ length: size }, (_, i) => this.seats[i] ?? null);
      for (const client of overflow) {
        const free = this.seats.indexOf(null);
        if (free >= 0) this.seats[free] = client;
      }
      this.spirits = scenarioChanged ? defaultSpirits(size) : this.seatSpirits();
      this.broadcastRoom();
    } else if (m.t === 'settings' && isHost && this.phase === 'lobby') {
      // An invalid message leaves the room's last valid settings intact, like other lobby setup messages.
      try {
        this.settings = this.scenario === defaultScenarioId
          ? parseMatchSettings(m.settings)
          : parseScenarioMatchSettings(m.settings);
      } catch { return; }
      this.broadcastRoom();
    } else if (m.t === 'spirit' && this.phase === 'lobby') {
      const seat = this.seats.indexOf(client);
      const validSpirit = typeof m.spirit === 'string' && (
        this.scenario === defaultScenarioId
          ? Object.hasOwn(spiritContent, m.spirit)
          : CONTENT_ID.test(m.spirit) && m.spirit.length <= 40
      );
      if (seat < 0 || !validSpirit) return;
      this.spirits[seat] = m.spirit;
      this.broadcastRoom();
    } else if (m.t === 'start' && isHost && this.phase === 'lobby') {
      this.startMatch();
    } else if (m.t === 'lobby' && isHost && this.phase === 'playing') {
      this.phase = 'lobby';
      for (const [id, p] of this.people) if (!p.online) { this.people.delete(id); this.seats = this.seats.map((s) => (s === id ? null : s)); }
      this.broadcastRoom();
    } else if (m.t === 'action' && this.phase === 'playing') {
      const seat = this.seats.indexOf(client);
      if (seat < 0 || person.actionsThisTurn >= MAX_ACTIONS_PER_TURN) return;
      const action = cleanAction(m.action, seat);
      if (!action) return;
      person.actionsThisTurn++;
      // Nobody has simulated tick `upTo` yet, so every browser can still apply this action on it.
      const stamped = { tick: this.upTo, action };
      this.pending.push(stamped);
      this.actions.push(stamped);
    } else if (m.t === 'fingerprint' && this.phase === 'playing' && Number.isInteger(m.tick) && m.tick <= this.upTo) {
      const seen = this.fingerprints.get(m.tick);
      if (seen === undefined) this.fingerprints.set(m.tick, String(m.fingerprint));
      else if (seen !== m.fingerprint && !this.desynced) {
        this.desynced = true;
        this.broadcast({ t: 'desync', tick: m.tick });
      }
      for (const tick of this.fingerprints.keys()) if (tick < this.upTo - 3600) this.fingerprints.delete(tick);
    }
  }

  /** Close `turns` turns (normally 1; more when catching up after a delayed server timer). */
  turn(turns = 1) {
    if (this.phase !== 'playing' || !Number.isInteger(turns) || turns <= 0) return;
    this.upTo += TURN_TICKS * turns;
    this.broadcast({ t: 'turn', upTo: this.upTo, actions: this.pending });
    this.pending = [];
    for (const p of this.people.values()) p.actionsThisTurn = 0;
  }

  private startMatch() {
    this.phase = 'playing';
    this.seed = Math.floor(this.random() * 2 ** 31);
    this.humans = this.seats.map((s) => s !== null);
    this.upTo = 0;
    this.actions = [];
    this.pending = [];
    this.fingerprints.clear();
    this.desynced = false;
    for (const p of this.people.values()) if (p.online) p.send(this.startMessage());
    this.broadcastRoom();
  }

  private startMessage(): ServerMessage {
    return { t: 'start', scenario: this.scenario, scenarioVersion: SCENARIO_VERSION, map: this.map, mode: this.mode, settings: structuredClone(this.settings), seed: this.seed, humans: this.humans, spirits: this.seatSpirits(), actions: this.actions.filter((a) => a.tick < this.upTo), upTo: this.upTo };
  }

  /** One spirit per seat: the one chosen for it, or the default. */
  private seatSpirits() { return defaultSpirits(this.seats.length).map((id, i) => this.spirits[i] ?? id); }

  private anyoneOnline() { return [...this.people.values()].some((p) => p.online); }

  private broadcast(m: ServerMessage) { for (const p of this.people.values()) if (p.online) p.send(m); }

  private broadcastRoom() {
    const spirits = this.seatSpirits();
    const seats = this.seats.map((id, i) => {
      const p = id ? this.people.get(id) : undefined;
      return { name: p?.name ?? null, online: !!p?.online, spirit: spirits[i] };
    });
    const watching = [...this.people.entries()].filter(([id, p]) => p.online && !this.seats.includes(id)).map(([, p]) => p.name);
    for (const [id, p] of this.people) {
      if (!p.online) continue;
      const seat = this.seats.indexOf(id);
      p.send({ t: 'room', phase: this.phase, scenario: this.scenario, map: this.map, mode: this.mode, settings: structuredClone(this.settings), seats, watching, you: seat >= 0 ? seat : null, host: id === this.host });
    }
  }
}

/** Rebuild an action from known fields only, as the sender's own player. Anything malformed is dropped. */
function cleanAction(a: Action, player: number): Action | null {
  if (!a || typeof a !== 'object') return null;
  const int = (v: unknown) => (Number.isInteger(v) ? (v as number) : null);
  if (a.type === 'build') {
    const x = int(a.x), y = int(a.y);
    return x === null || y === null || typeof a.tower !== 'string' ? null : { type: 'build', player, tower: a.tower.slice(0, 40), x, y };
  }
  if (a.type === 'sell') {
    const x = int(a.x), y = int(a.y);
    return x === null || y === null ? null : { type: 'sell', player, x, y };
  }
  if (a.type === 'repair') {
    const x = int(a.x), y = int(a.y);
    return x === null || y === null ? null : { type: 'repair', player, x, y };
  }
  if (a.type === 'place-base') {
    const x = int(a.x), y = int(a.y);
    return x === null || y === null ? null : { type: 'place-base', player, x, y };
  }
  if (a.type === 'launch') {
    const target = int(a.target);
    return target === null ? null : { type: 'launch', player, target };
  }
  if (a.type === 'spirit-move') {
    const x = int(a.x), y = int(a.y);
    return x === null || y === null ? null : { type: 'spirit-move', player, x: Math.sign(x), y: Math.sign(y) };
  }
  if (a.type === 'spirit-mode') {
    return a.mode === 'walk' || a.mode === 'cursor' || a.mode === 'embodied'
      ? { type: 'spirit-mode', player, mode: a.mode }
      : null;
  }
  if (a.type === 'hold') {
    const x = int(a.x), y = int(a.y), way = int(a.way);
    return x === null || y === null || way === null ? null : { type: 'hold', player, x, y, way: Math.sign(way) };
  }
  if (a.type === 'avatar-attack') {
    return { type: 'avatar-attack', player };
  }
  if (a.type === 'avatar-ability') {
    if (a.x === undefined && a.y === undefined) return { type: 'avatar-ability', player };
    const x = int(a.x), y = int(a.y);
    return x === null || y === null ? null : { type: 'avatar-ability', player, x, y };
  }
  if (a.type === 'avatar-power') {
    return { type: 'avatar-power', player };
  }
  if (a.type === 'spawner-rally') {
    const x = int(a.x), y = int(a.y);
    if (x === null || y === null) return null;
    const out: Extract<Action, { type: 'spawner-rally' }> = { type: 'spawner-rally', player, x, y };
    if (a.destX !== undefined || a.destY !== undefined) {
      const destX = int(a.destX), destY = int(a.destY);
      if (destX === null || destY === null) return null;
      out.destX = destX;
      out.destY = destY;
    }
    if (a.target !== undefined) {
      const target = int(a.target);
      if (target === null) return null;
      out.target = target;
    }
    return out;
  }
  if (a.type === 'garrison-order') {
    if (a.order !== 'defend' && a.order !== 'rally' && a.order !== 'assault') return null;
    const out: Extract<Action, { type: 'garrison-order' }> = { type: 'garrison-order', player, order: a.order };
    if (a.x !== undefined || a.y !== undefined) {
      const x = int(a.x), y = int(a.y);
      if (x === null || y === null) return null;
      out.x = x;
      out.y = y;
    }
    if (a.target !== undefined) {
      const target = int(a.target);
      if (target === null) return null;
      out.target = target;
    }
    return out;
  }
  return null;
}
