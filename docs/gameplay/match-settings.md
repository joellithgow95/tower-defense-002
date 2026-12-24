---
id: gameplay.match-settings
title: Experimental match settings
status: proposed
created: 2026-12-23
updated: 2026-12-23
---
# Experimental match settings

You can run balance experiments without editing the shared files in `content/`. Each match starts with a fresh configuration, so changing the balance for one match has no effect on the next one.

Two built-in presets come with the game.

- `default` uses the normal content files.
- `quick-start` starts each player with 120 gold and gives them four gold each income tick, to try faster opening strategies.

Try a preset with the headless bot simulator.

```sh
npm run sim -- 3 --preset quick-start --map rocky-pass
```

To try individual changes on top of a preset, save a JSON file such as `balance.json` with this content.

```json
{
  "rules": { "startingGold": 90, "baseHealth": 40 },
  "troops": { "soldier": { "health": 8, "speed": 2000 } },
  "towers": { "archer": { "damage": 3 }, "barracks": { "spawnTicks": 180 } }
}
```

```sh
npm run sim -- 3 --preset quick-start --overrides balance.json
```

The selected preset replaces the given defaults, then the individual overrides replace the given preset values. In this example, starting gold is 90, income remains four gold per income tick, soldier health is eight, and the barracks trains every three seconds. Leave out any fields you want to keep as they are. The simulator prints the settings used alongside each experimental result.

## Try settings in an online room

Host a game, open **Match settings** in the lobby, and choose a preset. Enter individual changes in the numbered fields, leaving blank fields at their shown preset values. Select **Apply settings** before starting the match. Everyone in the room sees the confirmed choices, and only the host can edit them. Use **Reset defaults** to return to normal balance.

A match keeps the configuration with which it started, including when a player reconnects. Returning to the lobby keeps the previous settings for the next experiment. The match's bug report contains its effective configuration and can be replayed locally.

The lobby exposes starting gold, income, castle health, troop health/speed/damage/bounty and spawner training intervals. The simulator supports the additional fields below.

## Allowed fields

Values must be whole numbers within the ranges below. All times ending in `Ticks` are sixtieths of a second. Speeds are thousandths of a cell per second, and shooter ranges are thousandths of a cell.

| Section | Fields | Allowed values |
|---|---|---|
| `rules` | `startingGold`, `baseHealth` | 1–10,000 |
| `rules` | `goldPerIncome` | 1–1,000 |
| `rules` | `incomeTicks`, `demolishTicks`, `launchGapTicks` | 1–36,000 |
| `rules` | `refundPercent` | 1–100 |
| `rules` | `buildRadius` | 1–50 cells |
| `rules` | `castleNoBuildRadius` | 0–50 cells |
| `troops`, each troop ID | `health`, `damage`, `bounty` | 1–10,000 |
| `troops`, each troop ID | `speed` | 10–10,000 |
| `towers`, each tower ID | `cost` | 1–10,000 |
| Shooters | `range` | 1–50,000 |
| Shooters | `fireTicks` | 1–36,000 |
| Shooters | `damage` | 1–10,000 |
| Spawners | `spawnTicks` | 1–36,000 |
| Spawners | `garrison` | 1–50 |

The range limits keep the arithmetic whole and provide useful experimental bounds. In particular, a troop must still move on slow terrain after spirit speed modifiers. Tower kind, troop and tower IDs, map terrain, spirit abilities and other gameplay behavior are fixed by the content files.

For programmers, `parseMatchSettings` in [`src/core/config.ts`](../../src/core/config.ts) validates a settings object, for example `{ "preset": "quick-start", "overrides": { "rules": { "baseHealth": 40 } } }`. `configFor(choice, settings)` in [`src/core/maps.ts`](../../src/core/maps.ts) resolves it to a fresh config in the same order as the original content files. A replay already saves the resolved configuration, so replaying a recorded match gives it the same balance even if the defaults or preset change later.
