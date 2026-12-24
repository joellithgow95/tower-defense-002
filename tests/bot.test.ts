import { describe, expect, it } from 'vitest';
import { createBot } from '../src/core/bot';
import { choices, configFor } from '../src/core/maps';
import { Match, fingerprint, runReplay } from '../src/core/match';
import { withSpirits } from '../src/core/sim';
import type { Config } from '../src/core/types';

const MAX_TICKS = 60 * 600;

function runBotMatch(cfg: Config, seed: number, maxTicks = MAX_TICKS) {
  const match = new Match(cfg);
  const bots = cfg.teams.map((_, p) => createBot(p, seed + 1000 * p));
  while (match.state.winner === null && match.state.tick < maxTicks) {
    match.step(bots.flatMap((b) => b(match.state, cfg)));
  }
  return match;
}

describe('bot matches finish without stalling', () => {
  it('finishes the previously stalled Drowned Woods duel seed 1 without touching the sluice', () => {
    const cfg = configFor({ map: 'drowned-woods', mode: 'duel' });
    const match = runBotMatch(cfg, 1);
    expect(match.state.winner).not.toBeNull();
    expect(match.state.tick).toBeLessThan(MAX_TICKS);
    expect(match.state.machines[0]).toMatchObject({ turn: 0, open: false });
  });

  it('finishes the previously stalled Four Crossroads 4-way seed 4', () => {
    const cfg = configFor({ map: 'four-crossroads', mode: 'fourWay' });
    const match = runBotMatch(cfg, 4);
    expect(match.state.winner).not.toBeNull();
    expect(match.state.tick).toBeLessThan(MAX_TICKS);
  });

  it.each(['rocky-pass', 'drowned-woods'] as const)(
    'finishes Wisp vs Wisp mirror matches on %s without locking behind archer walls',
    (map) => {
      const cfg = withSpirits(configFor({ map, mode: 'duel' }), ['wisp', 'wisp']);
      for (const seed of [1, 2, 3]) {
        const match = runBotMatch(cfg, seed);
        expect(match.state.winner).not.toBeNull();
        expect(match.state.tick).toBeLessThan(MAX_TICKS);
      }
    },
  );

  it.each(choices)(
    'finishes $map ($mode) for default bots',
    (choice) => {
      const cfg = configFor(choice);
      for (const seed of [1, 2]) {
        const match = runBotMatch(cfg, seed);
        expect(match.state.winner, `${choice.map} ${choice.mode} seed ${seed}`).not.toBeNull();
        expect(match.state.tick).toBeLessThan(MAX_TICKS);
      }
    },
  );
});

describe('bot behavior and determinism', () => {
  it('always launches when a single starting barracks fills up', () => {
    const cfg = configFor({ map: 'rocky-pass', mode: 'duel' });
    // No gold to build extra spawners: cap stays at 5, so every seed must still launch.
    const poor: Config = { ...cfg, rules: { ...cfg.rules, startingGold: 0, goldPerIncome: 0 } };
    for (let seed = 1; seed <= 10; seed++) {
      const match = new Match(poor);
      const bot = createBot(0, seed);
      let launched = false;
      while (match.state.tick < 60 * 30 && !launched) {
        const events = match.step(bot(match.state, poor));
        if (events.some((e) => e.type === 'launched' && e.player === 0)) launched = true;
      }
      expect(launched, `seed ${seed} failed to launch with 5-troop garrison cap`).toBe(true);
    }
  });

  it('can launch and build on the same decision tick', () => {
    const cfg = configFor({ map: 'rocky-pass', mode: 'duel' });
    const match = new Match(cfg);
    match.state.garrison[0].soldier = 5;
    match.state.gold[0] = 200;
    const bot = createBot(0, 1);
    const actions = bot(match.state, cfg);
    expect(actions.some((a) => a.type === 'launch')).toBe(true);
    expect(actions.some((a) => a.type === 'build')).toBe(true);
  });

  it('is deterministic and replays to the exact same state', () => {
    const cfg = configFor({ map: 'drowned-woods', mode: 'duel' });
    const first = runBotMatch(cfg, 1);
    const second = runBotMatch(cfg, 1);
    expect(second.state.winner).toBe(first.state.winner);
    expect(second.state.tick).toBe(first.state.tick);
    expect(fingerprint(second.state)).toBe(fingerprint(first.state));
    const replay = JSON.parse(JSON.stringify(first.replay()));
    expect(fingerprint(runReplay(replay))).toBe(fingerprint(first.state));
  });
});
