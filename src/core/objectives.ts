/** Deterministic match-ending conditions, evaluated after the tick's combat and knockouts. */
import type { Objective, State } from './types';

export function evaluateObjective(state: State, objective: Objective = { kind: 'elimination' }): State['winner'] {
  switch (objective.kind) {
    case 'elimination': {
      const teamsLeft = new Set(state.bases.flatMap((_, player) => state.baseHealth[player] > 0 ? [state.teams[player]] : []));
      if (teamsLeft.size === 0) return 'draw';
      if (teamsLeft.size === 1) return [...teamsLeft][0];
      return null;
    }
    default:
      throw new Error('Unknown match objective.');
  }
}
