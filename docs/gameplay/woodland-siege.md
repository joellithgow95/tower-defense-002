---
id: gameplay.woodland-siege
title: Woodland Siege (destructible mazes and spreading fire)
status: exploratory
created: 2026-12-23
updated: 2026-12-23
---
# Woodland Siege (destructible mazes and spreading fire)

An exploratory scenario pack (`woodland-siege`) that tests destructible mazes, building materials, and deterministic spreading fire (GitHub issue `#35`) on top of the [scenario pack](scenarios.md) system without changing the standard `default` game.

## Goals of the experiment

- Test whether wooden mazes that can burn down—and stone buildings that act as firebreaks—make maze layout and mid-match repair more interesting than permanent walls.
- Keep the mechanic strictly opt-in behind `mechanics.fire` in a scenario manifest so `default` matches, replays, and fingerprints stay bit-identical.
- Keep simulation state deterministic (whole numbers only, fixed tick intervals, no randomness) and keep fire telegraph/flame/scorch visuals purely presentational.

## Fire rules

When a scenario enables `mechanics.fire`, buildings with `"material": "wood"` become combustible and track whole-number durability (`hp`) initialized from their definition's `health`. Buildings with `"material": "stone"` (or no material) never ignite or catch spread fire, acting as firebreaks.

Every tick in `step()` (after building demolish and tower actions, and before spirit movement, machines, and route calculation):

1. **Telegraph progression**: any tower in `phase: "telegraph"` decrements its warning `timer`. At `0`, it transitions to `phase: "burning"` with fresh `spreadTimer = spreadTicks` and `burnTimer = burnTickInterval`, emitting `{ type: "fire", kind: "ignite", uid, cell }`.
2. **Orthogonal spread**: each tower that was already burning at the start of the tick decrements `spreadTimer`. At `0`, it resets to `spreadTicks` and queues every orthogonally adjacent cell (North, East, South, West—never diagonals) that contains a standing (`demolish === 0`, owner alive) combustible (`material: "wood"`) tower not already telegraphed or burning.
   - Snapshotting burning towers at the start of the tick guarantees fire never cascades multiple hops in a single tick.
   - Queued targets are ignited once in ascending `uid` order, so simultaneous convergence from multiple burning neighbors is deterministic and emits one `{ type: "fire", kind: "spread", uid, cell }` event per newly ignited tower.
3. **Burn damage**: each tower already burning at the start of the tick decrements `burnTimer`. At `0`, it resets to `burnTickInterval` and subtracts `burnDamage` from `hp`.
4. **Collapse**: any tower whose `hp <= 0` is removed from `state.towers` and emits `{ type: "fire", kind: "destroyed", uid, cell, player }`.
5. **Periodic telegraphed ignition**: if no tower is currently telegraphed or burning, and `tick >= ignitionTick` with `(tick - ignitionTick) % ignitionIntervalTicks === 0`, the simulation selects one standing combustible tower deterministically (`candidates[cycle % candidates.length]` in ascending `uid` order), sets it to `phase: "telegraph"` for `telegraphTicks`, and emits `{ type: "fire", kind: "telegraph", uid, cell }`.

## Destroyed-building policy

To keep rules predictable during playtesting, destroyed buildings follow one explicit policy:

- **Destroyed spawners and garrison capacity**: when a burning spawner collapses, its owner's castle garrison for that troop is immediately trimmed to `Math.min(current, garrisonRoom(...))` over remaining standing spawners.
- **No gold refund and no enemy bounty**: environmental fire grants `0` gold to the building's owner and `0` bounty to opposing players.
- **Selling while burning**: selling a telegraphed or burning building starts its normal `demolishTicks` countdown, but fire continues ticking on it. If the sell completes before `hp <= 0`, the normal refund applies; if fire destroys it first, it collapses with no refund.
- **Immediate route reopening**: collapsed buildings leave `state.towers` before routing runs on that tick, so `blockedCells` immediately clears the cell and troops re-route through the breach on the same tick.
- **Ruined buildings**: a fallen player's ruined towers never start new periodic ignitions and are skipped by fire spread; a tower already burning when its owner falls finishes burning down cleanly without error.

## Scenario pack (`woodland-siege`)

Defined in [`content/scenarios/woodland-siege/scenario.json`](../../content/scenarios/woodland-siege/scenario.json) on Rocky Pass (`duel`):

| Tower | Material | Health | Cost | Role |
|---|---|---:|---:|---|
| `archer` (shared override) | `wood` | 12 | 20 | Cheap shooter; burns down in 6s once ignited |
| `barracks` (shared override) | `wood` | 18 | 40 | Soldier spawner; burns down in 9s |
| `knight_hall` (shared override) | `wood` | 24 | 70 | Knight spawner; burns down in 12s |
| `woodland_stone_tower` (scenario-defined) | `stone` | 40 | 35 | Fireproof shooter and maze firebreak (`square-watchtower` theme) |

Fire timing parameters in `woodland-siege`:

- `ignitionTick: 600` (10s)
- `ignitionIntervalTicks: 600` (10s between quiet cycles)
- `telegraphTicks: 180` (3s amber warning before flames catch)
- `spreadTicks: 120` (2s orthogonal spread pulse)
- `burnTickInterval: 60` (1s damage pulse)
- `burnDamage: 2` HP per second

## Comparing `default` vs `woodland-siege`

Run headless bot matches side by side:

```sh
npm run sim -- 3
npm run sim -- 3 --scenario woodland-siege
```

To inspect visually in the browser, run `npm run dev`, open **Custom Solo**, and select **Woodland Siege (Fire Experiment)**. Watch for the amber warning ring and floating spark during telegraphing, flickering flames while burning, and the scorch/ember puff when a building collapses.

## Open playtest questions

These questions from `#35` remain open and should guide whether any part of this experiment graduates beyond `exploratory`:

1. **Pacing**: Does a 3-second telegraph + 2-second orthogonal spread give players enough time to react (for example, by selling a choke building as a firebreak), or does fire feel too fast or too slow?
2. **Wood vs. stone pricing**: At `35` gold vs. `20` gold for an Archer Tower, is `woodland_stone_tower` a real tactical choice for firebreaks, or does everyone default to all-stone or all-wood?
3. **Counterplay**: Is selling/firebreak placement enough counterplay, or should a walking spirit eventually be able to extinguish or repair a burning tower?
4. **Ignition targeting**: Is periodic deterministic cycling across standing wooden towers fair and legible, or should ignitions come from a map hazard, spell, or siege troop instead?
5. **Maze vs. economy impact**: Losing a Barracks trims waiting garrison and costs `40` gold to rebuild—does fire pressure spawners too harshly compared to maze walls?
