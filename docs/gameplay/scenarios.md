---
id: gameplay.scenarios
title: Scenario packs
status: proposed
created: 2026-12-23
updated: 2026-12-23
---
# Scenario packs

A **scenario pack** is a self-contained game variant built from the shared content library in `content/`. Scenarios let you curate maps, tune rules and unit stats, introduce scenario-specific towers, troops or spirits, opt into registered gameplay mechanics, and apply presentation-only model themes—without duplicating or modifying the shared base game.

The standard game itself is a scenario pack (`default`), so every match follows the same deterministic resolution pipeline while keeping default gameplay and replays unchanged.

## Directory layout

Each scenario pack lives in its own folder under `content/scenarios/` with a single `scenario.json` manifest:

```text
content/scenarios/
  default/
    scenario.json
  stronghold-trial/
    scenario.json
```

Vite discovers scenario packs automatically via `src/core/scenarios.ts`. The folder name is the scenario's stable ID (`lowercase letters, numbers and dashes`, 1–40 characters) and must match the manifest's `id` field. Never rename an existing scenario ID once replays or bug reports refer to it; change `name` to rename how it appears in menus.

## Manifest schema

Every `scenario.json` is strictly validated by `parseScenarioManifest` in [`src/core/scenario.ts`](../../src/core/scenario.ts). Unknown fields—including implicit inheritance keys such as `extends`—are rejected.

| Field | Required | Meaning |
|---|---|---|
| `version` | yes | Manifest format version. Currently `1`. |
| `id` | yes | Stable scenario ID matching the folder name (`[a-z0-9]+(-[a-z0-9]+)*`). |
| `name` | yes | Display name shown in menus and lobbies. |
| `description` | yes | Short player-facing summary of the scenario. |
| `maps` | yes | Ordered list of playable maps. Each entry is either a map ID string (all modes the map supports) or `{ "id": "<map>", "modes": ["duel", ...] }`. |
| `content` | yes | Explicit content selection for `troops`, `towers`, `spirits`, `terrain`, and optional `machines`. |
| `rules` | no | Partial overrides over `content/rules.json`, checked against whole-number bounds. |
| `mechanics` | no | Parameters for registered deterministic mechanics (see below). |
| `theme` | no | Presentation-only artwork mappings for `towers`, `troops`, and `spirits`. |

## Shared content library references

Every category under `content` (`troops`, `towers`, `spirits`, `terrain`, `machines`) uses three explicit sections:

```json
"towers": {
  "use": ["archer", "barracks", "knight_hall"],
  "overrides": {
    "archer": { "cost": 25, "damage": 3 }
  },
  "define": {
    "stronghold_watchtower": {
      "label": "Watchtower",
      "kind": "shooter",
      "cost": 35,
      "range": 3000,
      "fireTicks": 60,
      "damage": 4,
      "targeting": "strongest"
    }
  }
}
```

- **`use`**: Shared IDs from `content/*.json` explicitly included in this scenario. Nothing is pulled in implicitly.
- **`overrides`**: Scoped field changes applied only to IDs listed in `use`. Every numeric field uses whole numbers within the same safe bounds as [experimental match settings](match-settings.md). Shooter and spawner fields cannot be mixed.
- **`define`**: New scenario-scoped definitions. Defined IDs must match `[a-z0-9]+([_-][a-z0-9]+)*` and cannot collide with `use` or with any ID in the shared library (use `use` + `overrides` to adjust a shared item).

Canonical key ordering is preserved deterministically: shared items appear in shared library order, followed by scenario-defined items in ASCII order. Cross-references are validated automatically (every spirit's `kit` must reference included towers, every spawner's `troop` must exist in `troops`, and every map's terrain letters, starting towers, and machines must exist in the scenario's resolved content).

## Deterministic merge precedence

Every match resolves a fresh simulation `Config` in four deterministic layers:

1. **Shared defaults** (`content/*.json`)
2. **Scenario overrides and definitions** (`content/scenarios/<id>/scenario.json`)
3. **Lobby preset** (`default` or `quick-start`)
4. **Lobby overrides** (individual numeric tweaks applied by the host or `--overrides`)

`resolveScenarioConfig` and `configForScenario` produce a fresh `Config` with zero mutation of shared defaults. For `default`, the resolved `Config` is bit-identical to the legacy base config (with no `scenario` tag). For non-default scenarios, `config.scenario = { id, version }` is stamped onto the resolved `Config` and stored inside match replays and bug reports.

## Registered mechanics boundary

Scenario packs are pure data. They may never supply arbitrary executable scripts or expressions. Instead, a scenario may opt into typed, deterministic mechanics registered in `mechanicRegistry` in [`src/core/scenario.ts`](../../src/core/scenario.ts).

Currently registered mechanics:

- **`objective`**: `{ "kind": "elimination" }` (see [Match objectives](objectives.md)).
- **`fire`**: `{ "ignitionTick", "ignitionIntervalTicks", "telegraphTicks", "spreadTicks", "burnTickInterval", "burnDamage" }` — opt-in telegraphed ignition, orthogonal fire spread across `wood` buildings, and burn damage (see [Woodland Siege](woodland-siege.md)).
- **`garrisons`**: `{ "spawnOrigin", "deploymentPolicy", "localDefenders", "localCapacity", "guardRadius", "rallyRadius?", "meleeDamage", "meleeTicks", "consumeCapacityWhileDeployed" }` — opt-in spawner-origin deployment, persistent on-map defenders, deterministic 1v1 melee combat, and tactical mobilization orders (see [Local troop spawning and defensive garrisons](garrisons.md)).
- **`embodiment`**: `{ "maxHealth", "moveSpeedPercent", "attackDamage", "attackRange", "attackCooldownTicks", "respawnTicks", "suspendedTargetable", "ability?", "abilityCooldownTicks?", "abilityRange?" }` — opt-in embodied avatar mode, melee strikes, optional ignition breaching, and presentation-only third-person view switching (see [Embodied avatar combat and spirit-view switching](embodiment.md)).

Any unknown mechanic ID fails validation during `npm run check`.

## Presentation-only `theme` boundary

A scenario's `theme` section maps content IDs in that scenario to artwork model names registered in [`src/game/models.ts`](../../src/game/models.ts):

```json
"theme": {
  "towers": {
    "archer": "square-watchtower",
    "stronghold_watchtower": "round-watchtower"
  }
}
```

- `theme` is **presentation only**: it never enters simulation `Config` or `State` and never changes match fingerprints or replay data.
- Unknown model names are ignored safely at render time (falling back to the default model or a player-coloured placeholder block).
- A local `?theme=preview` URL parameter still composes cleanly on top of scenario themes for local art testing without affecting online sync.

## Try a scenario

### Headless simulator

Pass `--scenario <id>` to `npm run sim`:

```sh
npm run sim -- 2 --scenario stronghold-trial
```

You can combine `--scenario` with `--preset` and `--overrides` (validated against that scenario's resolved content, including scenario-defined towers and troops):

```sh
npm run sim -- 3 --scenario stronghold-trial --preset quick-start
```

Non-default simulator output includes `"scenario": "<id>"` in each JSON result line.

### Solo, local, and online play

- **Quick Play** always starts the standard `default` scenario (`Rocky Pass · 1 v 1`).
- **Custom Solo** and **Local Multiplayer** include a **Scenario** selector above Map and Format. Switching scenarios updates the available maps, formats, spirit choices, build cards, board preview, and presentation theme.
- **Online Multiplayer**: the host chooses **Scenario**, **Map**, **Format**, and **Match settings** in the lobby. Switching to a different scenario resets lobby match settings to defaults so stale overrides from another scenario cannot leak. When the match starts, every browser resolves the same scenario, version, map, mode, settings, and spirits—staying in lockstep across start, reconnect, spectator join, and replay.

## Create a new scenario pack

1. Pick a short lowercase ID with dashes, such as `siege-duel`, and create `content/scenarios/siege-duel/scenario.json`.
2. Start from [`content/scenarios/stronghold-trial/scenario.json`](../../content/scenarios/stronghold-trial/scenario.json) as a working example. Set `version: 1`, `id: "siege-duel"`, `name`, `description`, and the `maps` you want to allow.
3. Under `content`, list the shared `troops`, `towers`, `spirits`, `terrain`, and `machines` to `use`, add any `overrides` or `define` entries, and make sure every spirit's `kit` includes the towers you want playable.
4. Optionally tune `rules`, opt into registered `mechanics`, and map any new content IDs to existing artwork under `theme`.
5. Validate everything and test bot matches:

   ```sh
   npm run check
   npm run sim -- 5 --scenario siege-duel
   ```

6. Run `npm run dev`, open **Custom Solo**, select your scenario, and play it.
