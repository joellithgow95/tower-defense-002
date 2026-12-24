/**
 * The browser's half of online play: runs the match only as far as the server has confirmed,
 * applying each action on the tick the server stamped it with. No networking here, so tests can drive it.
 * The caller resolves the start message's scenario, map, mode and settings into a config (src/core/scenarios.ts),
 * so this file needs no map or scenario files.
 */
import { createBot } from '../core/bot';
import { withMapSeed } from '../core/mapgen';
import { SCENARIO_VERSION, defaultScenarioId } from '../core/scenario';
import { withSpirits } from '../core/sim';
import { Match, fingerprint } from '../core/match';
import type { Action, Config, GameEvent } from '../core/types';
import { FINGERPRINT_EVERY, TURN_TICKS, type ServerMessage, type Stamped } from './protocol';

/** Beyond this many confirmed ticks behind (300 ms at 60 Hz), race through the backlog without drawing effects. */
export const ONLINE_RACE_BEHIND = 6 * TURN_TICKS;

/**
 * Smoothly pace confirmed online ticks across animation frames instead of bursting an entire turn on one frame
 * and freezing the next frames. Gently speeds up when jitter queues extra turns, and races if far behind.
 */
export function paceOnline(
  seconds: number,
  behind: number,
  owed: number,
  ticksPerSecond = 60,
): { steps: number; owed: number; racing: boolean } {
  if (behind > ONLINE_RACE_BEHIND) {
    return { steps: Math.min(behind - TURN_TICKS, 1200), owed: 0, racing: true };
  }
  if (behind <= 0) {
    // Cap idle fractional debt to half a tick so the next turn starts immediately at 1 tick/frame instead of bursting.
    return { steps: 0, owed: Math.min(owed + seconds * ticksPerSecond, 0.5), racing: false };
  }
  const speed = behind > TURN_TICKS ? 1 + Math.min(0.5, (behind - TURN_TICKS) * 0.08) : 1;
  const nextOwed = Math.min(owed + seconds * ticksPerSecond * speed, 2 * TURN_TICKS);
  const steps = Math.min(Math.floor(nextOwed), behind);
  return { steps, owed: nextOwed - steps, racing: false };
}

type Start = Extract<ServerMessage, { t: 'start' }>;

export class Lockstep {
  readonly match: Match;
  /** The server has confirmed every tick before this one. */
  upTo: number;
  private due = new Map<number, Action[]>();
  private bots;

  readonly config: Config;

  constructor(start: Start, config: Config) {
    // Every browser must play the same scenario, map and player count, or the matches drift apart.
    const configScenario = config.scenario?.id ?? defaultScenarioId;
    const configVersion = config.scenario?.version ?? SCENARIO_VERSION;
    if (
      configScenario !== start.scenario ||
      configVersion !== start.scenarioVersion ||
      config.map.id !== start.map ||
      config.teams.length !== start.humans.length
    ) {
      throw new Error(
        `This room plays ${start.scenario} (v${start.scenarioVersion}) on ${start.map} with ${start.humans.length} players, not ${configScenario} (v${configVersion}) on ${config.map.id} with ${config.teams.length}.`,
      );
    }
    const availableSpirits = Object.keys(config.content.spirits);
    const spirits = start.spirits.map((id, p) => (Object.hasOwn(config.content.spirits, id) ? id : availableSpirits[p % availableSpirits.length]));
    this.config = withMapSeed(withSpirits(config, spirits), start.seed);
    this.match = new Match(this.config);
    // Empty seats are bots. Every browser runs the same bots with the same seed, so their moves match too.
    this.bots = start.humans.flatMap((human, p) => (human ? [] : [createBot(p, start.seed + p)]));
    this.upTo = start.upTo;
    this.add(start.actions);
  }

  /** A turn arrived from the server. */
  receive(turn: { upTo: number; actions: Stamped[] }) {
    this.add(turn.actions);
    this.upTo = Math.max(this.upTo, turn.upTo);
  }

  /** Ticks we are allowed to run but haven't yet. */
  get behind() { return this.match.state.winner === null ? this.upTo - this.match.state.tick : 0; }

  /** Run one tick if the server has confirmed it. Returns its events and, now and then, a fingerprint to report. */
  step(): { events: GameEvent[]; report?: { tick: number; fingerprint: string } } | null {
    const s = this.match.state;
    if (this.behind <= 0) return null;
    const actions = [...(this.due.get(s.tick) ?? []), ...this.bots.flatMap((bot) => bot(s, this.config))];
    this.due.delete(s.tick);
    const events = this.match.step(actions);
    const report = s.tick % FINGERPRINT_EVERY === 0 ? { tick: s.tick, fingerprint: fingerprint(s) } : undefined;
    return { events, report };
  }

  private add(actions: Stamped[]) {
    for (const { tick, action } of actions) {
      const list = this.due.get(tick) ?? [];
      list.push(action);
      this.due.set(tick, list);
    }
  }
}
