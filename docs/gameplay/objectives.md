---
id: gameplay.objectives
title: Match objectives
status: proposed
created: 2026-12-23
updated: 2026-12-23
---
# Match objectives

`src/core/objectives.ts` evaluates the result at the end of each tick, after combat and player knockouts. Elimination remains the existing rule: one standing team wins, no standing teams draw, and two or more standing teams continue. A missing `Config.objective` means elimination, including in old version 5 replays.

## Adding a new objective

1. Add its kind and any integer parameters to the `Objective` type in `src/core/types.ts`.
2. Add its evaluation in `evaluateObjective`. Return the winning team, `'draw'`, or `null` while the match continues. Use only deterministic state and config.
3. If the objective needs new progress counters, initialize them in `createMatch` and update them inside `step`, before evaluation. Keep progress separate from the winning result.
4. Test the ending tick, ties, multiplayer teams and replay. If the objective is selectable, validate and synchronize its full parameters in the room's start and reconnect configuration.

The game UI, bots and lockstep use `State.winner` to know when play ends. The result remains a team ID, a draw or an unfinished match. The replay already copies all of `Config`, and the fingerprint covers the entire `State`. If a future objective adds state fields, check fingerprint and replay compatibility before choosing a replay version.

## Exploring score later

Timed games or puzzles could count integer metrics by team (for example, completed objectives or points earned during a mission). A future objective can read those counters to decide the outcome at a fixed tick. Which metrics count, how to award them, and how to break ties need a game design decision first. The current implementation adds no score state.
