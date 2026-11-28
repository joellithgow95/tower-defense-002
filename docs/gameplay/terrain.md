---
id: gameplay.terrain
title: Terrain
status: exploratory
created: 2026-11-28
updated: 2026-11-28
---
# Terrain

A plan for terrain kinds, starting with what the [Drowned Woods](map-events.md#drowned-woods-map-multiplayer-sketch) board needs: shallows, deep water, causeways and drowned trees. It covers how terrain lives in the core, how troops route over cells that cost different amounts, the replay format, where the numbers live, and the order of pull requests (PRs). PR 1 (static terrain and the Drowned Woods map, section 6) is built on the `joellithgow95/terrain-design` branch. The rest is a plan for Joel to approve or change.

It builds on [maps](maps.md) (which proposed the first cell letters), [map machinery and events](map-events.md) and [spirits](spirits.md).

## Already decided (Joel, 2026-11-28)

- Deep water blocks troops. Shallows slow them. This is in [`design.md`](../design.md).
- **You can build on shallows** (Joel, 2026-11-28, answering the first open question below). Also in `design.md`.
- Swamp waits until a map needs it. It is probably the same as shallows.
- Matches last 6 to 12 minutes, never more than 15.
- The UI is diegetic: state shows in the world, not in HUD bars.
- Machines are a mix: some can be captured, some affect the whole map.
- Map interactions happen in walk mode, within reach. The verbs are carry (Joel's favourite), hold and tend.

## 1. Terrain kinds for a first version

| Kind (id) | Letter | Troops | Build | Walking body | Drawn as |
|---|---|---|---|---|---|
| Ground `ground` | `.` | Walk, normal speed | Yes | Walks | Today's grass tiles. On Drowned Woods, dark peat-brown tiles (a look, not a different kind) |
| Rock `rock` | `#` | Blocked | No | Blocked | Today's rock model, unchanged |
| Shallows `shallows` | `,` | Walk at half speed | Yes (Joel, 2026-11-28) | Walks at half speed | A pale blue-green water plane just below ground level, with a few reed spikes |
| Deep water `deep` | `~` | Blocked | No | Blocked | A darker, lower water plane with no reeds |
| Causeway `causeway` | `=` | Walk at 125% speed | No | Walks at 125%, the same `speedPercent` as troops | A raised strip of planks or flat stones, a little above ground level |
| Drowned tree `tree` | `T` | Blocked | No | Blocked | A grey, leafless trunk standing in a ring of water, so it can't be mistaken for rock |

- Castles stand on ground. A starting tower must stand on terrain you can build on.
- Towers shoot over anything. Range and damage don't change with terrain in this version (see the open questions).
- Every kind has **one speed number**, `speedPercent`, which sets both how fast troops cross it and how much it costs to route through it (section 3). One number means troops can never prefer a route that isn't really the fastest. The walking body uses the same number.

### Letters: one set

An earlier draft of `maps.md` proposed `~` for shallows and `w` for deep water. Joel's sketch used `,` for shallows and `~` for deep water. **Recommendation: Joel's set**, which [maps](maps.md) and [map events](map-events.md) now use.

- `~` reads as "water you can't wade" almost everywhere, which suits the kind that blocks.
- It keeps every letter a punctuation mark or a capital, so letters for terrain are easy to tell from the digits used for castles.
- The catch: `,` and `.` look alike in a long row. The content test can't catch a mix-up between two valid letters, so a new map should always be checked in the game. If that proves annoying, `:` is the fallback for shallows.

The Drowned Woods board from [`map-events.md`](map-events.md), in these letters:

```
    0123456789012345678901
 0  TT...,,,,~~~~,,,,...TT
 1  T...,,,,,,~~,,,,,,...T
 2  ..C.,,TT,,~~,,,,,,....
 3  ....,,,,,,~~,,,hh,....
 4  ....,,,,,,~~,,,hh,....
 5  1..=======SS=======...
 6  ...=======SS=======..2
 7  ....,hh,,,~~,,,,,,....
 8  ....,hh,,,~~,,,,,,....
 9  ....,,,,,,~~,,TT,,.C..
10  T...,,,,,,~~,,,,,,...T
11  TT...,,,,~~~~,,,,...TT
```

`S` (sluice), `C` (calling stone) and `h` (habitat) are machines, not terrain kinds. Until their PRs land, the first map file draws them as terrain that already exists:
- `SS` as `==`: causeway. The sluice is the only crossing over the channel, so the map must have a crossing that troops can walk and nobody can build on. [The sluice](sluice.md) keeps it that way: the gate cells stay `==` in `rows`, and the map's `machines` list says where the gate is.
- `C` as `#`: a standing stone is rock until it can be rung.
- `hh` as `,,`: spawning grounds are wet ground.

## 2. State and determinism

**Today:** `State.rock` is a `boolean[]`, set once in `createMatch` from the `#` cells and never changed.

**Proposed:** replace it with `terrain: number[]`, one whole number per cell. Each number is an index into the terrain kinds in `content/terrain.json`, in file order (`Object.keys`), the same way the garrison already relies on `content/troops.json` order. Replays carry the whole config, content included, so a replay always reads the indexes the same way.

- `rock` disappears from `State`. Code that asked `s.rock[c]` asks "does this kind block troops?" instead. That touches `grid.ts` (`blockedCells`), `sim.ts` (`walkable`, `createMatch`), `match.ts` (`observe`), and `view.ts` (two places).
- **Terrain changes only inside `step()`**, through one function, e.g. `setTerrain(s, cfg, cell, kind, events)`, which also adds a `terrain` event so the view can animate it (water rising, a tree falling). Nothing else writes `s.terrain`.
- **Whole numbers only.** Speeds are percentages, costs are whole numbers (section 3), and there's no floating point anywhere.

### The core has no match randomness yet

The seeded `rng()` lives in `src/core/bot.ts` and only bots use it. `State` holds no random state, and `step()` uses none. The first version doesn't need any. Later events do:
- Tree rot can follow a fixed schedule written in the map file, so it needs no randomness. That is the recommended choice.
- Mist, or rot that varies from match to match, would need random state in `State`: a `seed` in `Config`, and the generator's current number in `State`, advanced only inside `step()`. Move `rng()` from `bot.ts` into the core when that happens. Online, the room would pick the seed and send it in its `start` message.

### When terrain changes under something

| On the cell | Becomes open (drained, tree falls) | Becomes slow (ground to shallows) | Becomes blocking (shallows to deep) |
|---|---|---|---|
| Tower or ruin | Stays | Stays | Stays, as an island. A tower is already a wall, so routes don't change |
| Troop | Carries on | Carries on, slower | Wades out. `nextStep` already works from a blocked cell (troops leave a spawner's cell that way), and a troop heading into a newly blocked cell turns round, as it does for a new building |
| Walking body | Carries on | Carries on, slower | Walks out. "A body caught inside a cell may always walk out" already covers this |

## 3. Routing with cell costs

### What it costs today (measured 2026-11-28)

Apple M3 Pro, Node 22, `origin/main` at `5e83650`. A scratch timing script outside the repo ran the same bot matches as `npm run sim`.

| What | Result |
|---|---|
| `npm run sim -- 20 --map four-crossroads` (40 games, both modes) | 23.2 s |
| Average `step()` per tick, 4-way free-for-all (204,034 ticks) | 61 µs; slowest tick 5.0 ms (up to 153 towers and 242 troops) |
| Average `step()` per tick, 2 v 2 | 43 µs |
| Today's step-counting route finder, all 4 castles, mid-match (30 towers) | 39 µs, so about two thirds of `step()` |
| A prototype whole-number Dijkstra (described below) on the same board, mixed costs | 70 µs (1.77× slower) |
| Drowned Woods size (22 by 12, 2 castles): step counting, then Dijkstra | 15 µs, then 22 µs |
| One full build check (`checkBuild`) on the Drowned Woods board | 17 µs |
| Replaying a 10-minute, 4-player match from its action log | 3.6 s |

`step()` already re-finds every route on every tick: it calls `blockedCells` and the route finder for each castle at the end of each tick. So **re-routing needs no trigger**. A terrain change made inside `step()` is seen by every troop on the same tick, just like a new tower.

What the numbers mean:
- **The frame budget isn't the problem.** A tick has 16.7 ms. Dijkstra would take a 4-player tick from about 60 to about 90 µs (a projection, not measured), well under 1% of the budget.
- **Catch-up is.** A tab that was hidden, or a player who reconnects, replays the room's whole log. Today that takes 3.6 s for 10 minutes of 4-player play. With Dijkstra, about 5 s (projected). Matches may run 15 minutes, so that grows.
- **The fix is to stop re-routing on ticks where nothing changed.** Keep the distances in a cache outside `State`, and recompute them only when the board changes: a tower is built or finishes being sold, or terrain changes. Those happen a few hundred times in a match, not 36,000. The cache isn't saved, so it can't affect fingerprints. Rough numbers (also projected): routing drops to almost nothing on most ticks, so the 10-minute replay drops by about the 39 µs a tick that routing costs today: 3.6 s − 36,000 × 39 µs ≈ 2.2 s. Section 6 puts it first, as its own PR, because it changes no behaviour and can be proved by unchanged fingerprints.

**Measured after PR 1 (same machine, 2026-11-28):** `npm run sim -- 20 --map four-crossroads` took 26.1 s (was 23.2 s), and the same 10-minute, 4-player replay 3.8 s (was 3.6 s). That is less than projected, so PR 0 is left out for now.

### The proposal: whole-number Dijkstra, half a cell at a time

- **Cost per kind:** `cost = floor(100000 / speedPercent)`. Ground (100%) costs 1000, shallows (50%) 2000, causeway (125%) 800. Blocking kinds have no speed and no cost.
- **Cost per step:** moving from cell `a` to its neighbour `b` costs `cost[a] + cost[b]`. A troop spends the first half of a step in `a` and the second half in `b`, so this matches how long it really takes. It is also the same in both directions, so searching outward from the goal castle (as `distances()` does today) still gives exact distances.
- **Troop movement:** each tick a troop moves `floor(speed × speedPercent / 100)`, using `from`'s percent while `progress < CELL / 2` and `to`'s after. That's one multiply and one divide per troop per tick, all whole numbers. It sits alongside the spirit's `troopSpeedPercent`.
- **The search:** Dijkstra with a binary heap of whole numbers. On maps with only ground and rock, every step costs 2000, so routes are the same as today's step counts. A troop's route and timing on Rocky Pass, Three Crowns and Four Crossroads don't change; only the saved state does (section 4).

**Ties.** The distance Dijkstra gives each cell is the lowest possible cost, and that doesn't depend on the order the heap hands cells out. So heap ties can't change anything. The only tie a troop can see is when two neighbours are equally good. `nextStep` keeps today's rule: pick the neighbour with the lowest `step cost + distance`, and on a tie the first in the fixed order up, right, down, left. Every browser makes the same choice.

**Every caller must use the same cost.** These places count steps today, and all of them must switch together:
- `distances` and `nextStep` in `src/core/grid.ts`;
- `stepsTo` (its `+ 1`) and `nearestEnemy` in `src/core/sim.ts`, so a troop whose target falls picks the nearest enemy by time, not by steps;
- the `reaches` check in `checkBuild` (it only asks "is there a route?", which costs don't change, but it reads the same distances);
- the bot's "build near the enemy's route" in `src/core/bot.ts`.

### "A build that walls anyone in is refused", with water

- **Static water changes nothing.** Deep water, trees and rock count as blocked in `blockedCells`, and the existing check (every standing castle keeps a route to every standing enemy castle, and every troop to its target) runs as before. Shallows and causeway are open, so they count as routes.
- **The content test gains a route check.** Today no test says the map's own terrain leaves every castle a route to every enemy castle. With water that's easy to get wrong, so `problems()` should check it with the same route finder.
- **Changing terrain can wall someone in.** The build rule only looks at the board as it is now. A player could build until the only route left runs through shallows, then shut the sluice and flood them. Two ways to stop it:
  1. **Water holds back (recommended).** When a cell is about to become blocking, `setTerrain` makes the same route check a build does. If flooding that cell would cut a route, it stays shallows for now and tries again on the next change. It's always safe and costs one route check per flooding cell. The world can show it: water lapping at the edge of a cell it can't take.
  2. **Plan for the worst.** `checkBuild` treats every cell that could ever flood as already blocked. Players can't come to rely on ground that might flood, but it costs one extra route pass per build check (about 17 µs on Drowned Woods), and it refuses builds that look fine.
- **For the sluice** (two states), [the sluice](sluice.md#3-flooding-and-routes) checks every build against both states, and keeps "water holds back" as the safety net.
- **Map rule of thumb:** keep one route between every pair of castles that never floods and can't be built on, as the Drowned Woods causeway does. Then neither rule ever has to act.

## 4. Replay format

**The first terrain PR needs version 4.** Replacing `rock` with `terrain` changes the saved state, so every report's fingerprint changes on every map, even where play is the same. Version 3 reports also have no `content.terrain` in their config.

What changes:
- `Replay.version` becomes `4` in `src/core/match.ts` (the type and the `replay()` literal), with a comment saying what 4 added.
- `scripts/replay.ts` checks for 4, and says: "This report is version 3; this game replays version 4. Check out a commit from before the terrain PR to replay it." Better still, it names that commit, from a small list in `replay.ts` of the last commit for each old version.
- The online room's version check already stops mixed builds from playing together. Nothing extra is needed there.

**Every later PR that changes `State` or `Action` bumps the version again.** The sluice, the calling stone, carrying and habitats each add state or actions. That's up to four more bumps, each making older reports unplayable on `main`. If that churn bothers Joel, batch the machinery PRs into one release, or keep a short list of "last commit per version" in `replay.ts` so any old report can still be replayed from the right commit.

## 5. Content

**Recommendation: a new file, `content/terrain.json`**, a table like `towers.json`, not more keys in `rules.json`. `rules.json` is one flat set of numbers. Terrain is a list of kinds that each have the same fields.

```json
{
  "ground":   { "label": "Ground",       "letter": ".", "troops": true,  "speedPercent": 100, "build": true },
  "rock":     { "label": "Rock",         "letter": "#", "troops": false, "build": false },
  "shallows": { "label": "Shallows",     "letter": ",", "troops": true,  "speedPercent": 50,  "build": true },
  "deep":     { "label": "Deep water",   "letter": "~", "troops": false, "build": false },
  "causeway": { "label": "Causeway",     "letter": "=", "troops": true,  "speedPercent": 125, "build": false },
  "tree":     { "label": "Drowned tree", "letter": "T", "troops": false, "build": false }
}
```

- `troops` says whether troops can walk it. The walking body follows the same rule, which matches the spirits table (deep water blocks the body, shallows slow it). A separate `body` field can come later if a kind ever needs to differ.
- The ids never change, like every content id. `label` is what players see.
- `Content` in `src/core/types.ts` gains `terrain`, and `src/core/config.ts` imports the file.

**The content test, in plain English** (in `src/core/validate.ts`):
- Each kind needs a `label`, and a `letter` that is one character, not a digit, and not used by another kind: "content/terrain.json → shallows: its letter "." is already used by ground. Give each kind its own letter."
- `speedPercent` is required when `troops` is true, and must be a whole number from 25 to 200. A kind troops can't walk must not have one: "content/terrain.json → deep: troops can't walk it, so remove "speedPercent"."
- There must be a `ground` kind, because castles stand on it.
- The map letter check is built from the letters in `terrain.json`, not a fixed pattern: "content/maps/drowned-woods.json: "w" isn't a terrain letter. The letters are . (Ground), # (Rock), , (Shallows), ~ (Deep water), = (Causeway), T (Drowned tree), and 1, 2, 3... for castles."
- Starting towers must stand on terrain you can build on: "the starting barracks at x 4, y 3 is on Deep water, which can't be built on."
- The new route check: "castle 1 has no route to castle 2 over this map's terrain."

## 6. Pull requests, smallest first

Every PR below changes `src/core/`, so per [`AGENTS.md`](../../AGENTS.md) each one needs Joel's go-ahead first. Bots don't walk, so **`npm run sim` never touches machinery**. Machinery balance needs people playing it, or a later bot that walks.

### PR 0 (optional, recommended): reuse routes until the board changes
- Cache the per-castle distances outside `State`, keyed on what blocks (tower cells, and later terrain). Recompute only when that changes.
- **No behaviour change and no new replay version.** Proof: `npm run sim -- 20 --map all` prints the same fingerprints before and after. Time the 10-minute replay before and after, too.
- It makes PR 1's slower route finder nearly free, and every later terrain change just counts as "the board changed".

### PR 1: static terrain, and Drowned Woods with no machinery
The smallest slice that lets the board be played. **Built** on `joellithgow95/terrain-design`; the list below is what it does.
- `content/terrain.json` with the six kinds above, plus its checks in `validate.ts`.
- `State.terrain` replaces `State.rock`, filled from the map letters in `createMatch`.
- `blockedCells` blocks the kinds troops can't walk. `checkBuild` gains a refusal for terrain you can't build on, e.g. `'cant-build-here'`.
- Weighted routes, and troop speed per half-cell (section 3), at every call site listed there.
- `walkable()` uses the terrain's `troops`, and `moveSpirits` its `speedPercent`.
- Drawing in `src/game/view.ts` and `src/game/models.ts`: water planes, reeds, causeway strips, trees. Land and no-build overlays skip cells you can't build on.
- `content/maps/drowned-woods.json`, drawn as in section 1 with `SS` as `==`, `C` as `#` and `hh` as `,,`, with `"modes": ["duel"]`.
- Replays become version 4.
- Tests:
  - shallows halve a troop's speed;
  - troops take a longer causeway route over a shorter wade when it's faster;
  - ties follow the neighbour order;
  - deep water blocks troops and the body;
  - you can build on shallows but not on the causeway or deep water;
  - the existing maps give the same winners and match lengths as before for every sim seed (their fingerprints change only because the state's shape did);
  - the content test catches each new mistake.
- Check that bot matches on Drowned Woods finish within the sim's 10-minute cap, as a first look at match length.

**Why building on shallows matters here.** Joel decided you can (2026-11-28). Without that, the only cells you could build on would be the ground strips by each castle, 40 per side. With it, each side has its 40 ground cells plus 54 shallows cells, and land creeps out over the water from building to building as it does today. Building in shallows doesn't make a tower weaker or dearer in this version.

**But the causeway is still a lane, not a maze.** Seen in play (2026-11-28): troops march straight down the causeway, because it is the quickest route and nobody can build on it. Towers in the shallows shoot at them as they pass, but only the few ground cells between each castle and the causeway's ends can make them detour. That is how the sketch is drawn ("the causeway can't be built on"), so this PR keeps it; see open question 11.

**Needs from the core:** a terrain table in content, `State.terrain`, weighted routing, and a speed per cell. No new actions.

### Later PRs, in Joel's order

| PR | What it adds | What it needs from the core |
|---|---|---|
| 2. Sluice (hold). Designed in [the sluice](sluice.md), approved by Joel 2026-11-28 | Hold the wheel to open or close it. Closed, the gate carries the causeway; open, the gate cuts it and two fords surface, so troops wade buildable shallows. Spirits at the wheel make a tug-of-war. (An earlier plan here drained or flooded the shallows; measured, that moved no troop) | `setTerrain` and the `terrain` event. A `machines` list in the map file with an `opened` layer, and machine state in `State`. A `hold` action with a direction, `{ type: 'hold', player, x, y, way }`, accepted only within reach. `withinReach()` gains a `machine` kind. Every build checked against both gate states, with "water holds back" as the safety net. No `S` letter: the gate cells stay causeway in `rows`. A replay version bump |
| 3. Calling stone | Ring it for a pulse that briefly pulls troops toward it. Long cooldown. Capturable | The machine list and hold action from PR 2 (ringing is a short hold). A cooldown counter. A way to pull troops: either a temporary goal for troops within a radius, or a short-lived cost discount on the cells around the stone. The second keeps "one route finder" true. The `C` letter blocks like rock. A stone glow the view can draw from the cooldown |
| 4. Carry objects | A sluice key, then perhaps a lantern. Pick up, take somewhere, drop | An `items` list in `State` (lying on a cell, or carried by a player). Pick-up and drop actions within reach. A slower walk while carrying. Drop rules from the [carry notes](map-events.md#carry-on-this-map-the-sluice-key-agent-suggestion): an enemy body touching the carrier makes it drop, using squared distances like reach. A key dropped in deep water drifts home after some ticks. The sluice checks for the key |
| 5. Rising water | The late-game clock: ground turns to shallows, shallows to deep, toward the causeway | A whole-number gauge in `State`, filled by time and moved by the sluice, with thresholds in content. A flood order written in the map file, e.g. rows of digits 1 to 9 giving the stage at which each cell floods, so no randomness is needed. `setTerrain` with the "water holds back" rule. The water marks on posts are drawn from the gauge |
| 6. Tree rot | Trees fall and open cells | Opening a cell never walls anyone in, so this is the safest terrain change. A fixed schedule in the map file (or random state in `State`, see section 2). `setTerrain` from `tree` to `shallows` or `ground`, and a falling-tree animation. *(Agent suggestion: because it can't break routes, it would be the safest first test of mid-match terrain change, if Joel wants one before the sluice.)* |
| 7. Habitats ([issue #19](https://github.com/joellithgow95/tower-defense-002/issues/19)) | Spawning grounds, wildlife that no player owns, spawning runs, tend | A `habitat` kind or a map layer (`h`). Troops that belong to no player, and so a "wild" owner that every tower shoots. Their own routes between habitats. An anger gauge per habitat. A tend action like hold. Answers to the questions in #19 first, so this needs its own design note |

## 7. Open questions for Joel

1. ~~Can you build on shallows?~~ **Yes** (Joel, 2026-11-28). What follows from it: the sluice's "drain to buildable peat" in [map events](map-events.md) no longer opens land, so opening it only speeds troops up. ~~Is that enough of a payoff, or should drained ground give something else?~~ Answered by [the sluice](sluice.md) (Joel approved 2026-11-28): opening cuts the causeway and opens fords instead. And should a tower standing in shallows ever be weaker or dearer? (Not in PR 1.)
2. **Does slow terrain change damage?** `design.md` says swamp "takes more damage". Should troops in shallows take more damage, or only move slower? Slower already means more shots, so this plan leaves damage alone for now.
3. **The speeds:** shallows at 50% and the causeway at 125% are guesses. Should the causeway be faster than ground at all, or just a lane that can't be blocked?
4. **The walking body:** the same `speedPercent` as troops (50% in shallows, 125% on the causeway), or its own numbers? Later the Mire might wade faster (the affinity idea in [spirits](spirits.md)).
5. **Letters:** `,` for shallows and `~` for deep water, as in Joel's sketch? Or `:` for shallows, if `,` and `.` look too alike in map files?
6. **Ground versus peat:** one `ground` kind drawn as peat on wetland maps, or a separate `peat` kind that can be told apart in the rules later?
7. **Flooding a route:** "water holds back" (recommended), or "plan for the worst" at build time? For the sluice's two states, [the sluice](sluice.md#3-flooding-and-routes) recommends checking builds against both, because "water holds back" alone lets two archers jam it.
8. **Towers on flooded ground:** stand on as islands (this plan), or are they destroyed or sold for a refund?
9. **Replay versions:** a version bump for each machinery PR, or batch them into one release?
10. **Four players:** the Drowned Woods board is for two. Should PR 1 also draw a four-player wetland, or wait?
11. **Causeway as a lane:** in PR 1 troops always take the causeway, and only the ground at its two ends can be mazed. Is that the feel Joel wants for Drowned Woods? If not: let towers be built on the causeway except at the sluice (the sluice alone keeps the route open), shorten it, or make it slower so the wade is sometimes quicker. [The sluice](sluice.md) proposes another answer: opening the sluice cuts the causeway at the channel, so troops wade to a ford through buildable shallows.
