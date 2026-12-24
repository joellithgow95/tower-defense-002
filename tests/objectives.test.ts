import { describe, expect, it } from 'vitest';
import { configFor } from '../src/core/maps';
import { fingerprint, Match, runReplay } from '../src/core/match';
import { evaluateObjective } from '../src/core/objectives';
import { createMatch, step } from '../src/core/sim';
import type { Config } from '../src/core/types';

const config = configFor({ map: 'three-crowns', mode: 'twoVsOne' });

describe('match objectives', () => {
  it('continues while at least two teams have a castle, even after an ally falls', () => {
    const state = createMatch(config);
    expect(evaluateObjective(state)).toBeNull();
    state.baseHealth[0] = 0;
    expect(evaluateObjective(state)).toBeNull();
    state.baseHealth[2] = 0;
    expect(evaluateObjective(state)).toBe(0);
  });

  it('reports a draw when no team has a standing castle', () => {
    const state = createMatch(config);
    state.baseHealth.fill(0);
    step(state, config);
    expect(state.winner).toBe('draw');
  });

  it('produces the same state and replay for default and explicit elimination', () => {
    const explicitConfig: Config = { ...config, objective: { kind: 'elimination' } };
    const implicit = new Match(config);
    const explicit = new Match(explicitConfig);
    for (let tick = 0; tick < 600; tick++) {
      implicit.step();
      explicit.step();
    }
    expect(fingerprint(explicit.state)).toBe(fingerprint(implicit.state));
    expect(fingerprint(runReplay(JSON.parse(JSON.stringify(explicit.replay()))))).toBe(fingerprint(explicit.state));
    expect(fingerprint(runReplay(JSON.parse(JSON.stringify(implicit.replay()))))).toBe(fingerprint(implicit.state));
  });
});
