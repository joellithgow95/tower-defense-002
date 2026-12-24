---
id: gameplay.garrisons
title: Local troop spawning and defensive garrisons
status: exploratory
created: 2026-12-23
updated: 2026-12-23
---
# Local troop spawning and defensive garrisons

An exploratory scenario pack (`garrison-outpost`) and opt-in `mechanics.garrisons` ruleset that tests spawner-origin troop deployment, persistent on-map defensive garrisons, deterministic 1v1 melee combat, and tactical mobilization orders (GitHub issue `#39`) on top of the [scenario pack](scenarios.md) system without changing the standard `default` game.

## Goals of the experiment

- Test whether making spawners physically deploy troops from their own exits—and station persistent local defenders around themselves—makes spawner placement on the map a real spatial and tactical decision instead of safe backline economy.
- Keep every axis independently configurable so playtests can compare castle vs. spawner origin, manual vs. automatic dispatch, persistent local defenders, and capacity replenishment policies without branching code.
- Keep `default` matches, legacy replays, and fingerprints (`00abcb25`) bit-identical whenever `mechanics.garrisons` is omitted.
- Keep simulation state deterministic (whole numbers only, no floating point or unseeded randomness) and keep indicator rings and melee sparks purely presentational.

## Independent configuration toggles

A scenario opts in via `mechanics.garrisons` in its `scenario.json`:

| Field | Values / Bounds | Purpose |
|---|---|---|
| `spawnOrigin` | `"castle"` \| `"spawner"` | Where launched or auto-dispatched troops physically emerge. `"spawner"` uses deterministic exit selection (lowest route cost to target, lowest cell index tiebreak) and waits safely if all exits are blocked. |
| `deploymentPolicy` | `"manual"` \| `"auto"` | `"manual"` queues trained troops until launched; `"auto"` dispatches trained troops automatically toward the nearest standing enemy. |
| `localDefenders` | `true` \| `false` | When `true`, each standing spawner trains persistent on-map defenders stationed on open orthogonal neighbor cells instead of filling the castle garrison. |
| `localCapacity` | `1..20` | Max persistent defenders per spawner (further capped by that spawner's own `garrison`). |
| `guardRadius` | `500..10000` | Thousandths of a cell around the home spawner where standing defenders intercept hostiles. |
| `rallyRadius` | `500..20000` (optional) | Thousandths of a cell around the rally anchor for recruiting defenders; defaults to `guardRadius` when omitted. |
| `meleeDamage` | `1..1000` | Whole-number damage dealt per strike in 1v1 melee combat. |
| `meleeTicks` | `1..600` | Ticks between melee strikes while two opposing troops are in melee contact (`<= CELL / 2`). |
| `consumeCapacityWhileDeployed` | `true` \| `false` | When `true`, rallied or assaulting defenders still count against their home spawner's `localCapacity` until they die, preventing free replacement armies while the squad is alive. |

## Local defenders and 1v1 melee rules

When `localDefenders` is `true`:

- **Local stations**: each spawner trains defenders directly onto its least-crowded walkable orthogonal neighbor cell (`stationCell`) up to `min(localCapacity, tower.garrison)`. If every orthogonal exit is blocked, the spawner holds ready (`timer = 1`) and spawns cleanly as soon as an exit opens.
- **Deterministic 1v1 pairing**: standing defenders (`role: "defend"`) and rallied troops (`role: "rally"`) scan for living enemy troops in ascending `uid` order, preferring unengaged hostiles, then nearest squared distance, then lowest enemy `uid`. Allied troops never pair or strike each other.
- **Melee contact and simultaneous strikes**: once two engaged troops come within `CELL / 2`, both pause movement and exchange blows every `meleeTicks`. Simultaneous lethal blows resolve in the same tick without order bias and award each attacker the troop's normal gold bounty.
- **Leash and return**: if an enemy escapes a defender's `guardRadius`, both disengage cleanly and the defender walks back to its `stationCell`.
- **Orphaned defenders**: if a home spawner is sold or destroyed by fire, its surviving defenders remain alive on the map guarding their `stationCell` without replenishing.

## Mobilization orders (`garrison-order`)

When `localDefenders` is enabled, players can issue three deterministic mobilization orders via `{ type: "garrison-order", player, order, x?, y?, target? }`:

1. **`rally`**: recruits eligible defenders (`role` is `"defend"` or `"rally"`) within `rallyRadius` of the anchor position (ascending `uid` order) and transitions them to `role: "rally"`.
   - **Anchor resolution**: if explicit `(x, y)` is provided, validates bounds (`"outside"`) and walkability (`"bad-move"`), and rallies to that fixed cell (no follow). Without explicit `(x, y)`, uses the active embodied avatar (`rallyFollow = "avatar"`), else the walking spirit body (`rallyFollow = "spirit"`), else `wispCell` (no follow).
   - **Following, suspension & avatar death**: troops with `rallyFollow = "avatar"` track the embodied avatar while active, hold cleanly at the forward suspended avatar if the player briefly returns to overhead spirit view (never pulled back to the spirit's castle), and clear `rallyFollow` on avatar death (`status === "dead"`) so the squad holds its last `rallyCell`. Troops with `rallyFollow = "spirit"` track the walking spirit while in `walk` mode.
   - **En-route interception & counterattack risk**: rallied troops leave their spawner posts—exposing the spawner's lane to enemy counterattacks—and engage hostiles within `CELL` along the way or within `guardRadius` of `rallyCell`.
2. **`defend` (recall)**: recalls mobilized garrison troops (`role === "rally"`, or `role === "march"` with a `stationCell`) back to `role: "defend"`, clearing rally fields and active melee engagements so they return to their `stationCell` and resume guarding.
3. **`assault`**: requires a valid standing enemy `target` (else `"bad-target"`). Mobilizes all currently `"rally"` troops—or if none are rallied, recruits `"defend"` troops within `rallyRadius` of the anchor—to `role: "march"` toward `target`'s castle while preserving `homeTowerUid` for `consumeCapacityWhileDeployed` replenishment accounting.

Sending `garrison-order` in a scenario without `localDefenders: true` is refused cleanly with `"not-available"`.

## Controls and visual cues

In scenarios with `localDefenders: true`, `#game-controls` reveals three opt-in buttons (hidden on `default` scenarios):

- **Rally (`R`)**: rallies defenders within `rallyRadius` to the hovered cell in cursor mode, or to your avatar/body position in embodied/walk mode (with follow).
- **Recall (`H`)**: recalls rallied and assaulting garrison defenders back to their stations.
- **Assault (`Space` when troops are rallied, or the Assault button)**: sends your rallied squad (or nearby defenders) to assault your current target castle.

Presentation-only indicators in `src/game/view.ts`:
- Steady light-blue ring beneath troops with `role === "defend"`.
- Subtle pulsing amber ring beneath troops with `role === "rally"`.
- Brief golden clash spark on `{ type: "melee" }` hits.

## Scenario pack (`garrison-outpost`)

Defined in [`content/scenarios/garrison-outpost/scenario.json`](../../content/scenarios/garrison-outpost/scenario.json) on Rocky Pass (`duel`):

- `spawnOrigin: "spawner"`
- `deploymentPolicy: "manual"`
- `localDefenders: true`
- `localCapacity: 3`
- `guardRadius: 2500` (2.5 cells)
- `rallyRadius: 4000` (4.0 cells)
- `meleeDamage: 2`
- `meleeTicks: 30` (0.5s between strikes)
- `consumeCapacityWhileDeployed: true`

## How to playtest

Compare headless bot matches side by side:

```sh
npm run sim -- 3
npm run sim -- 3 --scenario garrison-outpost
```

In the browser, run `npm run dev`, open **Custom Solo** (or host an **Online Multiplayer** room), and select **Garrison Outpost (Local Spawning Experiment)**. Build Barracks or Knight Halls near choke points, press `R` to rally nearby defenders into a strike force, `Space` or **Assault** to push an enemy castle, and `H` to pull them back when counterattacked.

## Open playtest questions

These questions from `#39` should guide whether any part of this experiment graduates beyond `exploratory`:

1. **Spawner placement**: Does spawning from spawner exits plus local defenders make forward Barracks/Knight Halls exciting high-risk strongholds, or do players still tuck them safely behind their castle?
2. **Manual vs. auto dispatch**: Does manual rally/assault feel rewarding, or does `deploymentPolicy: "auto"` paired with a small defender cap play smoother in fast multiplayer matches?
3. **Melee pacing and lethality**: At `meleeDamage: 2` every `30` ticks (`localCapacity: 3`), do defenders stall waves long enough for nearby Archer Towers to shine without stalemating the lane?
4. **Rally radius and counterattack risk**: Is `rallyRadius: 4000` large enough to assemble a squad without accidentally stripping every flank bare?
5. **Capacity replenishment policy**: Does `consumeCapacityWhileDeployed: true` prevent runaway snowballs cleanly, or do players feel punished when a mobilized squad gets stuck walking across the map?
6. **Embodied avatar synergy**: When combined with embodied avatar mode (`#38`), does rallying defenders to follow your avatar create a fun "lead the charge" loop, and does holding position on avatar death feel fair?
