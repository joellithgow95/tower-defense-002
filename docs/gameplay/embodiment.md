---
id: gameplay.embodiment
title: Embodied avatar combat and spirit-view switching
status: exploratory
created: 2026-12-23
updated: 2026-12-23
---
# Embodied avatar combat and spirit-view switching

An exploratory scenario pack (`avatar-breach`) and opt-in `mechanics.embodiment` ruleset that lets players switch between overhead spirit management (`walk` / `cursor`) and a close third-person embodied avatar (`embodied`) to fight enemy troops, rally garrison defenders, and ignite wooden mazes (GitHub issue `#38`) on top of the [scenario pack](scenarios.md) system without changing the standard `default` game.

## Goals of the experiment

- Test whether dropping down into a mortal, third-person combat avatar—and switching back to overhead spirit view to build—creates an exciting push-and-pull between macro defense and micro hero play.
- Enforce strict anti-exploit rules so view switching is a real tactical commitment rather than a free escape or teleport.
- Keep third-person camera framing and avatar artwork 100% presentation-only so deterministic simulation, v5 replays, and online lockstep never depend on camera angle or client view state.
- Keep `default` matches, legacy replays, and fingerprints (`00abcb25`) bit-identical whenever `mechanics.embodiment` is omitted.

## Configuration fields (`mechanics.embodiment`)

A scenario opts in via `mechanics.embodiment` in its `scenario.json`:

| Field | Values / Bounds | Purpose |
|---|---|---|
| `maxHealth` | `1..10000` | Whole-number HP of each player's embodied avatar. |
| `moveSpeedPercent` | `25..200` | Movement speed modifier while embodied as a percent of the player's spirit `walkSpeed`. |
| `attackDamage` | `1..1000` | Whole-number damage dealt by `avatar-attack` to an enemy troop. |
| `attackRange` | `500..10000` | Thousandths of a cell within which `avatar-attack` strikes the nearest hostile troop. |
| `attackCooldownTicks` | `1..600` | Ticks between `avatar-attack` strikes. |
| `respawnTicks` | `60..36000` | Ticks after avatar death before respawning at the player's castle. |
| `suspendedTargetable` | `true` \| `false` | Whether a suspended avatar body remains targetable by hostile shooter towers while the player is in overhead spirit view. |
| `ability` | `"ignite"` (optional) | Scenario-specific avatar ability. `"ignite"` requires `mechanics.fire` to be enabled. |
| `abilityCooldownTicks` | `1..36000` | Required when `ability` is set; ticks between ability uses. |
| `abilityRange` | `500..10000` | Required when `ability` is set; thousandths of a cell within which the ability can target. |

## Spirit/embodied loop and anti-exploit guarantees

When `mechanics.embodiment` is active, each player's `Spirit` carries an independent `avatar` state initialized at their castle (`status: "suspended"`, full `hp`, zero timers):

- **Separate physical positions**: the embodied avatar's `(x, y)` is completely separate from the overhead spirit's walking body `(x, y)` and `wispCell`. Switching into `embodied` mode resumes control at the avatar's exact last physical location—never teleporting to the spirit or cursor.
- **Real-time switching**: switching between `embodied` and `walk` / `cursor` never pauses the match, never heals the avatar, and never resets cooldowns.
- **Role separation**: while `embodied`, players move through walkable terrain and friendly towers (blocked by rock, deep water, trees, and enemy buildings), strike hostile troops (`avatar-attack`), trigger scenario abilities (`avatar-ability`), and launch/rally troops (`launch`, `garrison-order`). Building (`build`) and selling (`sell`) require overhead spirit mode (`needs-spirit`), and turning map wheels (`hold`) requires `walk` mode (`needs-walk`).

## Suspended body semantics and `suspendedTargetable`

Returning from `embodied` to `walk` or `cursor` mode leaves the avatar's physical body at its last coordinates in `status: "suspended"` (rendered as a collapsed resting figure in the player's colour):

- **`suspendedTargetable: false`** (used in `avatar-breach`): hostile shooter towers ignore a suspended avatar, letting players safely step back into overhead mode to place towers without being sniped mid-build, while still committing to the avatar's physical position when re-embodying.
- **`suspendedTargetable: true`**: hostile shooter towers can continue shooting a suspended avatar if left in range (always prioritizing enemy troops over avatars, breaking avatar ties by lowest player index). This makes parking your body behind cover before switching back to spirit view a strict survival requirement.

## Combat, ignition, and the death/respawn tradeoff

- **`avatar-attack`**: strikes the nearest living hostile troop within `attackRange` (lowest `uid` breaks ties), pays the troop's normal gold bounty on kill, and starts `attackCooldownTicks`. Allied troops are never struck.
- **`avatar-ability` (`"ignite"`)**: targets the nearest standing non-burning enemy combustible (`material: "wood"`) tower within `abilityRange` (or an explicit valid `(x, y)` cell), starting a fire telegraph—or immediately promoting an already-telegraphed wood tower to burning. Stone buildings (`material: "stone"`) and your own or allied towers cannot be ignited.
- **Death and respawn**: hostile shooter towers target enemy troops first, then targetable enemy avatars. If an avatar's HP reaches `0`, it emits `avatar-death`, returns the player to overhead `walk` mode, stops any rallied squad from following (clearing `rallyFollow` so the squad holds its last `rallyCell` instead of teleporting), and starts `respawnTicks`. Until the timer reaches `0`, re-embodying and avatar actions are refused (`avatar-dead`). Once `respawnTicks` elapses, the avatar respawns at the player's castle in `status: "suspended"` at full HP (`avatar-respawn`).
- **Sacrificial breach**: because fire continues spreading and burning independently once started, a player can sprint their avatar into enemy turret fire to ignite a wooden choke point—trading `respawnTicks` of avatar uptime to crack open a maze for an assaulting wave.

## Presentation-only third-person camera and visuals

All camera movement and avatar visuals live strictly in [`src/game/view.ts`](../../src/game/view.ts) and [`src/game/models.ts`](../../src/game/models.ts) and never mutate `State`:

- **Camera switching**: `frame()` saves the board-fitted overhead camera position and target. While the local player is alive in `embodied` mode with `avatar.status === "active"`, `draw()` smoothly glides the camera to a close, board-aligned third-person angle behind and above the avatar (`(x, 4.6, z + 6.0)` looking at `(x, 0.55, z)`). Keeping the camera aligned with board axes keeps `WASD` movement intuitive with no disorienting spin. Returning to spirit mode or dying smoothly glides back to the overhead camera.
- **Deterministic isolation**: because camera transforms are local presentation only, two browsers in online lockstep can be in completely different camera angles (one overhead, one third-person, a spectator overhead) while staying bit-identical on every tick fingerprint and v5 replay.
- **Visual cues**: active avatars render as tall player-coloured champions with cape, pauldrons, visor, glowing lantern, blade, subtle local `attackRange` ring, and an HP bar when damaged. Suspended avatars render as a resting figure on the ground. Events trigger slash flashes (`avatar-attack`), fiery ember bursts (`avatar-ability`), player-coloured dissolve puffs (`avatar-death`), and rising respawn rings (`avatar-respawn`).

## Controls

In scenarios with `mechanics.embodiment`, `#game-controls` reveals `#embodiment-controls` (hidden on `default` scenarios) and the player badge shows `Avatar HP/Max` (or `Respawn Ns` while recovering):

- **`V` / Embody–Spirit button**: toggle between overhead spirit mode (`walk`) and third-person `embodied` mode.
- **`WASD` / Arrow keys / Hold mouse button**: move your avatar while embodied (and move your spirit body while walking).
- **`F` / Strike button**: execute `avatar-attack` against the nearest hostile troop in range.
- **`G` / Ignite button**: trigger `avatar-ability` (`ignite`) on a nearby enemy wooden tower (shown only when `ability: "ignite"` is configured).
- **`Q`**: switch cleanly between overhead `walk` and `cursor` modes (leaving `embodied` mode if active).
- **`R` / `H` / `Space`** (when combined with [defensive garrisons](garrisons.md)): rally nearby defenders to follow your embodied avatar (`R`), recall them (`H`), or launch/assault (`Space`).

On a controller (solo or online, default bindings), the stick or D-pad moves the avatar and other buttons change meaning while embodied:

- **`Y` / Triangle**: enter or leave your avatar. It shares the wheel-holding binding, so while walking with a map wheel in reach it holds the wheel instead.
- **`A` / Cross** strikes and **`X` / Square** ignites, in place of build and sell.
- **`B` / Circle** returns to overhead `walk`, and **`RT` / `R2`** launches or assaults.

Rallying and recalling defenders have no controller button yet, and local multiplayer has no embodied controls yet.

## Scenario pack (`avatar-breach`)

Defined in [`content/scenarios/avatar-breach/scenario.json`](../../content/scenarios/avatar-breach/scenario.json) on Rocky Pass, combining embodiment, [spreading fire](woodland-siege.md), and [defensive garrisons](garrisons.md):

- **Destructible wood vs. stone**: `archer` (`wood`, 12 HP), `barracks` (`wood`, 18 HP), `knight_hall` (`wood`, 24 HP), plus scenario-defined `breach_stone_tower` (`stone`, 40 HP, cost 35, `square-watchtower` theme) in both `wisp` and `mire` kits.
- **Fire**: long passive ignition timer (`ignitionTick: 3600`, `ignitionIntervalTicks: 1800`) so avatar-triggered `ignite` is the main breach tool (`telegraphTicks: 180`, `spreadTicks: 120`, `burnTickInterval: 60`, `burnDamage: 2`).
- **Garrisons**: `spawnOrigin: "spawner"`, `deploymentPolicy: "manual"`, `localDefenders: true`, `localCapacity: 3`, `guardRadius: 2500`, `rallyRadius: 4000`, `meleeDamage: 2`, `meleeTicks: 30`, `consumeCapacityWhileDeployed: true`.
- **Embodiment**: `maxHealth: 40`, `moveSpeedPercent: 100`, `attackDamage: 5`, `attackRange: 1500`, `attackCooldownTicks: 30`, `respawnTicks: 1800` (30s), `suspendedTargetable: false`, `ability: "ignite"`, `abilityCooldownTicks: 300` (5s), `abilityRange: 1500`.

## How to playtest

Run headless bot matches:

```sh
npm run sim -- 2 --scenario avatar-breach
```

In the browser, run `npm run dev`, open **Custom Solo** or host an **Online Multiplayer** room, and pick **Avatar Breach (Embodiment + Fire + Garrisons)**. Build wooden towers and stone firebreaks in overhead view, press `V` to drop into your avatar, press `R` near your spawners to rally defenders behind you, fight troops with `F`, and push into enemy wooden mazes with `G` to ignite a breach.

## Open playtest questions

These questions from `#38` should guide whether any part of this experiment graduates beyond `exploratory`:

1. **Overhead vs. third-person cadence**: Does switching between macro tower building (`Q` / `V`) and close third-person combat feel fluid and rewarding, or does switching cameras mid-match feel disorienting?
2. **Suspended body safety (`suspendedTargetable`)**: Does protecting the suspended body (`false`) feel fair while building, or does making the parked body vulnerable (`true`) create better positional tension?
3. **Combat vs. ignition power**: At `40` HP, `5` melee damage every `0.5s`, and a `5s` ignite cooldown, is the avatar too fragile against Archer mazes, or too strong at clearing early waves and burning wooden choke points?
4. **Death penalty (`respawnTicks: 1800`)**: Does a 30-second respawn make sacrificial maze breaches a meaningful risk, or does waiting half a minute feel too punishing?
5. **Camera framing and readability**: Does the fixed-axis third-person angle (`y = 4.6, z + 6.0`) keep `WASD` movement, melee range, and incoming enemy fire clear through dense mazes, or do tall towers obscure the view?
6. **Garrison + fire synergy**: Does leading a rallied garrison squad (`R`) behind an embodied avatar to punch through a burning wooden wall create memorable moments worth developing further?
