---
id: gameplay.wildlife
title: Neutral wildlife
status: exploratory
created: 2026-12-23
updated: 2026-12-23
---
# Neutral wildlife

A design note for neutral wildlife that reacts to how players build (issue #19). It answers what a habitat is in content terms, how disturbance and deterministic 2–4 player targeting work, how wildlife fits "never wall anyone in", whether calming or taming belongs in a first version, how wildlife interacts with existing mechanics, and which one or two creatures to start with.

Nothing here is built or accepted. It draws on existing rules in [design.md](../design.md), [terrain](terrain.md), [the sluice](sluice.md) and [spirits](spirits.md), and borrows creature names only as exploratory concepts from [the founding discussion](../worldbuilding/ideas/founding-discussion.md), [ecology](../worldbuilding/ecology.md) and [Drowned Woods](../worldbuilding/locations/drowned-woods.md). Proposed lore does not set game rules.

## The proposal in one paragraph

A **habitat** is a small group of map cells listed in a map file's `habitats` array (like `machines` in [the sluice](sluice.md)), paired with a new `content/wildlife.json` table. Habitat cells keep their underlying terrain (such as shallows on Drowned Woods) and cannot be built on in v1, so a nest can never be paved over. Building a tower inside a habitat's **1-cell disturbance ring** adds whole-number **blame** to that player, and every standing tower left in the ring keeps adding blame each tick. When total anger crosses the habitat's threshold, it launches a small raid of wild creatures at the player with the highest blame (with a deterministic tie-break for 2–4 players). Selling or clearing the encroaching towers lets blame decay naturally back to zero. Active tending, feeding, winning creatures over, and cross-map spawning runs wait for follow-up experiments.

## 1. Habitat in content terms

### Map file cells vs a new map layer

There are two ways to author habitats in [`content/maps/`](../../content/maps/):

| Option | How it works | Tradeoffs |
|---|---|---|
| **A. A new terrain kind (`h`) in `content/terrain.json`** | Add `"habitat"` with letter `h` and draw it straight into `rows` (as the early sketch in [maps](maps.md) suggested). | Easy to read in `rows`, but a cell can only hold one terrain kind. It loses the underlying terrain's speed (shallows vs ground), breaks if rising water or a sluice floods the cell, and has nowhere to store which creature lives there, its anger threshold, or paired spawning-run habitats. |
| **B. A `habitats` list on the map file + `content/wildlife.json` (recommended)** | Keep `rows` as pure terrain (`,` shallows on Drowned Woods). Add an optional `habitats` list to `MapDef`—using `at: { x, y }[]`, the same pattern as `machines[].at` in [`drowned-woods.json`](../../content/maps/drowned-woods.json)—and define creature species and habitat tuning in `content/wildlife.json`. | Underlying terrain stays intact when water rises or shifts. Maps with no wildlife need zero changes. Scenario packs and future campaign maps can mix species, adjust starting anger, or pair habitats for spawning runs without adding new terrain letters. |

**Recommendation: Option B.** A habitat is a feature *on* terrain, just like a sluice. Using `at: { x, y }[]` keeps small 2×2 patches compact; if a future map ever needs a large scattered wetland preserve, a `rows`-sized mask layer (like `machines[].opened`) can be added alongside it.

Example entry on [`content/maps/drowned-woods.json`](../../content/maps/drowned-woods.json) (matching the `hh` patches in the [Drowned Woods sketch](map-events.md#drowned-woods-map-multiplayer-sketch), at `(5,7)–(6,8)` and its half-turn mirror `(15,3)–(16,4)`):

```json
"habitats": [
  {
    "creature": "mireback",
    "at": [{ "x": 5, "y": 7 }, { "x": 6, "y": 7 }, { "x": 5, "y": 8 }, { "x": 6, "y": 8 }]
  },
  {
    "creature": "mireback",
    "at": [{ "x": 15, "y": 3 }, { "x": 16, "y": 3 }, { "x": 15, "y": 4 }, { "x": 16, "y": 4 }]
  }
]
```

**Can you build directly on a habitat cell?**
- **Unbuildable (recommended for v1):** Building on any cell in `habitat.at` is refused (e.g. `'habitat'`), while troops and walking spirits still cross it at the underlying terrain's `speedPercent`. Keeping the nest cells clear guarantees creatures always have open spawn tiles and prevents a player from erasing a habitat for 20 gold.
- **Buildable (alternative):** Allowing builds on habitat cells—at the cost of a large immediate anger spike or permanently destroying the nest—gives a sharper "reclaim vs preserve" edge (closer to [campaign missions](campaign-missions.md)), but in competitive multiplayer it invites cheesing the nest away early. Worth revisiting for campaign scenarios once buildings have health.

### Diegetic presentation (no HUD bars)

Per Joel's 2026-11-28 direction in [map events](map-events.md#show-it-in-the-world-not-on-the-hud) and the muted wetland palette in [Drowned Woods visual language](../worldbuilding/ideas/drowned-woods-visual-language.md), habitat state reads directly from the board:

| Habitat state | What shows from the fixed camera |
|---|---|
| **Calm** (`anger == 0`) | Clustered reeds, mud mounds or half-submerged burrows on the habitat cells, quiet water ripples, and small idle silhouettes tucked inside the patch. |
| **Disturbed** (`0 < anger < threshold`) | Faster ripples, swaying reeds, churning silt or mud bubbles; silhouettes surface and face the highest-blame player's side. A faint warning ring highlights encroaching towers when hovering a build inside the disturbance ring (so players see the consequence *before* placing a tower). |
| **Raiding** (spawning wave) | A burst of spray and churning water as creatures file out of the habitat. Wild creatures wear a distinct neutral coat (slate-ochre or pale bone-amber) that cannot be mistaken for any of the four player colours. |
| **Cooling / cooldown** | Churn subsides and burrows quieten while the habitat settles between raids. |

## 2. Triggers and deterministic 2–4 player targeting

### What wildlife reacts to

1. **Building in the disturbance ring (primary trigger).** Any cell with `cellsApart <= 1` from any cell in `habitat.at` (square ring, counting diagonals—the same `cellsApart` helper `src/core/sim.ts` already uses for `buildRadius` and `castleNoBuildRadius`) is the habitat's disturbance ring.
   - **On placement:** building a tower in the ring immediately adds `disturbOnBuild` to that player's blame. That stops quick build-and-sell dodging.
   - **While standing:** each tick, every standing tower (`demolish === 0` and owner alive) inside the ring adds `disturbPerTick` to its owner's blame. Ruins of fallen players and towers being demolished (`demolish > 0`) stop adding blame.
2. **Terrain changes hitting the habitat (sluice / rising water).** If a habitat specifies a preferred terrain (e.g. `shallows`) and a machine changes any cell in `habitat.at` away from it, the habitat takes a `disturbOnTerrain` burst, blamed on the spirit(s) holding the wheel in the winning direction on the tick it flipped (split equally, rounded down). Map-wide rising water (no player caused it) spreads anger equally across all standing players rather than singling one out.
3. **What does *not* trigger anger in v1 (and why):**
   - **Passing troops:** players do not steer troops directly; the shortest-path router sends them. Punishing Player A because Player B's maze routed A's army across a habitat would feel unfair.
   - **Shooting hostile raiders:** towers fire automatically in `src/core/sim.ts`. If defending yourself against an active raid added more blame, one provocation would lock a player into an infinite raid loop. (If calm cross-map spawning runs are added later, shooting *calm* creatures should either be disallowed or be an explicit trigger.)

### Per-player blame and raid cadence (whole numbers only)

Each habitat in `State` keeps whole-number state:
- `blame: number[]` — one integer per player (`>= 0`).
- `cooldown: number` — ticks remaining before the habitat can launch another raid.
- `queue: { id: string; target: Player }[]` and `spawnTimer: number` — raiders filing out one every `spawnGapTicks`, mirroring castle `departures`.
- `lastTarget: number` — last player targeted, for fair tie-breaking.

Each tick inside `step()` (after `runMachines` and before routing):
1. For each standing player `p`, count their standing towers in the habitat's disturbance ring.
   - If count `> 0`, add `count * disturbPerTick` to `blame[p]`.
   - If count `=== 0`, reduce `blame[p]` by `calmPerTick`, clamped at `0`.
2. If `cooldown > 0`, decrement it and stop.
3. Compute `total = sum(blame[p] for alive p)`. When `total >= angerThreshold`:
   - Pick the target player `target` using the deterministic tie-break below.
   - Enqueue the habitat's raid group against `target`.
   - Subtract `angerThreshold` from `blame[target]` (clamped at `0`) so the player who drew the raid absorbs the release while any other player's remaining blame stays intact.
   - Set `cooldown = raidCooldownTicks` and `lastTarget = target`.

Tracking blame **per player** while triggering on **`total`** (rather than independent per-player thresholds) makes contested habitats interesting in 2–4 player games: two neighbours crowding the same nest both push it toward erupting, and a player can intentionally nudge a shared habitat over the edge while an opponent holds the larger share of blame.

### Deterministic 2–4 player tie-breaking

When a habitat triggers and two or more standing players are eligible, pick `target` in strict order (whole numbers only, no randomness):

1. **Highest `blame[p]`** among standing players (`alive(s, p)`).
2. **Most standing towers** currently inside the habitat's disturbance ring.
3. **Lowest route cost** from the habitat's anchor cell (`at[0]`, in map file order) to `s.bases[p]`, using the core's existing whole-number `toCastles[p]` Dijkstra table.
4. **Next player after `lastTarget`** in cyclic seat order `(lastTarget + 1) % n` (wrapping through standing players). On a symmetric board where two players mirror each other identically, rotating prevents player 0 from taking every tie. *(Simpler alternative: lowest player number, matching `nearestEnemy()` in `src/core/sim.ts`.)*

**When a player is knocked out:** their `blame[p]` resets to `0` (ruins stop disturbing habitats). Any wild raiders already marching on a fallen player retarget the standing player with the highest blame at their home habitat, falling back to the nearest standing castle by route cost (same rule as player troops in `moveTroops`).

### Who shoots wild raiders?

Wild raiders use a neutral owner (`WILD_PLAYER = -1`, never allied with any player team). Two options for tower targeting:

| Option | Rule | Tradeoffs |
|---|---|---|
| **A. All towers shoot wild raiders (recommended)** | `enemies(s, a, b)` returns `true` whenever either side is `WILD_PLAYER`. Whoever lands the killing shot gets the bounty. | Simplest core rule; matches the sketch in [terrain](terrain.md#later-prs-in-joels-order). Allies naturally help each other in 2 v 2. On FFA boards, a third player's border towers can intercept raiders passing nearby—which is why raid bounties must stay low (section 6). |
| **B. Only the target's team shoots them** | A tower shoots a wild raider only if `s.teams[tower.player] === s.teams[raider.target]`. | Prevents opponents from accidentally defending you or farming your raiders for gold, at the cost of a slightly less obvious rule ("why isn't my archer shooting that monster walking past it?"). |

## 3. Routing and "never wall anyone in"

### Do wild creatures block troops or spirits?

**No.** Wild creatures are moving units like player troops (`s.troops`), never added to `blockedCells`. Player troops and walking spirits pass through them without re-routing. That preserves the core's single route-finder pass per tick and avoids glitches where a moving creature temporarily seals a choke.

### May a build wall a habitat in?

Two options, with a clear tension between today's rules and future ones:

| Option | Rule | Pros | Cons |
|---|---|---|---|
| **A. Refuse builds that enclose a habitat (recommended for v1)** | `checkBuild` requires every habitat to keep a route to every standing castle (checked in both sluice states, just like castle-to-castle routes). A build that severs it is refused with `'blocks-habitat'`. | Upholds [design.md](../design.md)'s "a build that would wall anyone in is refused" invariant. **Costs zero extra Dijkstra passes** because `checkBuild` already computes `toCastles` for every standing castle—it just checks `nextStep` from one habitat cell per habitat. Keeps spawning guaranteed and prevents a player from trapping a nest inside a ring of indestructible towers. | Players cannot intentionally cage a habitat as a risky play; adds another build refusal players must read. |
| **B. Allow walling it in; trigger anger instead** | Builds that enclose a habitat succeed, spiking blame to maximum so the habitat erupts. | Fits the ecological fantasy ("box them in and they break out") and avoids an extra refusal. | **Broken until buildings have health.** Today in `src/core/`, towers are indestructible walls ([design.md](../design.md) puts building health under "Next"). Without wall-breaking or wall-climbing, an angry creature trapped in a cage either sits stuck forever (an easy exploit) or has to teleport/fly over walls, undermining maze routing. |

**Recommendation: Option A for v1.** Once buildings get health and attackers can damage towers, revisit Option B so heavy enraged wildlife (such as a Mireback) can smash a blocking tower to break out instead of the build being refused.

**Note on future spawning runs (habitat A → habitat B):** Because the terrain graph is undirected, if habitat A and habitat B both have routes to standing castles, they automatically have a route to each other—so Option A never lets a player sever a spawning run either. Walling off a *short* run (forcing the run to take a much longer detour, measured by increased Dijkstra cost between A and B) can then add anger without ever allowing a total seal-off.

## 4. Calming, feeding, or winning over

**Recommendation for v1: passive calming only.** Leave active tending, feeding, and recruiting out of the first version.

- **In v1 (disturbance + natural calming):** You provoke a habitat by building in its disturbance ring; you calm it by selling or not replacing those towers. Because selling takes 3 seconds (`demolishTicks: 180`), you cannot flick towers off to dodge a raid at the last instant, and once the ring is clear your blame ticks down naturally to `0`. This adds **zero new actions** (`src/core/types.ts` and `src/net/room.ts` stay lean) and still delivers the core building-ethics dilemma: crowd the nest for a tighter maze and pay in raids, or give it room.
- **Deferred to v2 (`tend` action in walk mode):** Walking your spirit within reach of a habitat and holding `tend` (Joel's third verb in [map events](map-events.md)) to soothe anger faster or quiet a contested nest. Fits cleanly once single-habitat disturbance is fun on its own.
- **Deferred to later experiments (feeding / winning over):**
  - **Feeding** (spending gold or bringing a carried item such as seeds) depends on the carry-object system (PR 4 in [terrain](terrain.md)).
  - **Winning wildlife over** so a restored habitat sends allies or improves nearby terrain fits the proposed campaign loop in [vision.md](../vision.md) and [ecology.md](../worldbuilding/ecology.md), not competitive v1. In versus play, letting one player permanently flip a neutral nest risks snowballing—the same concern raised for capturable machines in [the sluice](sluice.md#neutral-or-capturable).

## 5. Fit with existing mechanics

- **`buildRadius` and `castleNoBuildRadius` ([`content/rules.json`](../../content/rules.json)):** Land rules stay unchanged (defaults 3 and 3). On Drowned Woods, castle 1 is at `(0,5)` with a starting barracks at `(2,4)`, and the west habitat sits at `(5,7)–(6,8)` (mirroring `(15,3)–(16,4)` on the east). The starting barracks is 3 cells away—outside the habitat's 1-cell disturbance ring—so neither player provokes wildlife on tick 0, while the ring's inner edge sits right where players naturally extend their early shallows maze. Map validation should enforce that no starting tower sits inside a habitat's disturbance ring and no habitat overlaps `castleNoBuildRadius`.
- **Comet Crash garrison launch ([design.md](../design.md#armies-inspired-by-comet-crash)):** Habitats do not use a garrison or the Space launch button; they spawn directly from their cells on a fixed gap. Strategically, they pair tightly with launches: timing your own garrison launch to coincide with an enemy's wild raid splits their archer fire (default `'nearest'` targeting pulls shooters onto whichever wave enters range first) and hits their maze from two angles.
- **Spirits — walk mode vs cursor mode ([spirits](spirits.md)):**
  - In v1, walking spirits are not targeted by wildlife and do not block it (matching how troops pass through bodies today, and avoiding "wisping away" before spirit health exists).
  - Building in cursor (fly) mode still credits blame to the building's owner—flying lets you build from afar, not dodge ecological consequences.
  - Spirit passives (`troopSpeedPercent`, `troopHealthPercent`) do not apply to neutral wildlife.
  - In a later `tend` follow-up, tending will require walk mode within `reach` (adding `{ kind: 'habitat'; cell: number; habitat: number }` to `withinReach()`), giving the Mire's 2-cell reach another natural advantage.
- **Terrain and the sluice ([terrain](terrain.md), [the sluice](sluice.md)):**
  - Wildlife routes with the same whole-number Dijkstra and half-cell terrain speeds as player troops (unless a species explicitly overrides a terrain penalty—see Mireback below).
  - On Drowned Woods, opening the sluice cuts the causeway and surfaces the fords at rows 2 and 9 without changing the habitat cells themselves, pulling both armies' mazes straight into the shallows around both habitats.
  - On a map where a sluice *does* drain or flood a habitat cell (or when rising water arrives in PR 5), changing a habitat cell away from its preferred terrain adds `disturbOnTerrain` blame as described in section 2.
  - `checkBuild` verifies habitat connectivity in both sluice states so no player can trap a habitat behind an open or closed gate.
- **2–4 player modes (FFA and teams):**
  - **1 v 1 (duel):** One symmetric habitat per bank (as on Drowned Woods) puts equal pressure on both sides' expansion.
  - **3–4 player FFA (`[0, 1, 2]`, `[0, 1, 2, 3]`):** Border habitats between neighbours become political leverage—pushing total anger over the threshold while a neighbour holds more blame turns the nest on them without spending a launch.
  - **Teams (`2 v 2`, `2 v 1`):** Blame is per-player so each castle's builder stays accountable for their own maze, while allies' towers help shoot down raiders (under Option A in section 2). In asymmetric `2 v 1`, map layout must avoid placing habitats so close to the solo seat that it fights wildlife on every flank.

## 6. First creatures

For scale, existing troops in [`content/troops.json`](../../content/troops.json) and shooters in [`content/towers.json`](../../content/towers.json):
- `soldier`: `health: 6`, `speed: 1500` (1.5 cells/s), `damage: 1`, `bounty: 2` (3 Archer shots, 2.4 s).
- `knight`: `health: 30`, `speed: 875` (0.875 cells/s), `damage: 3`, `bounty: 4` (15 Archer shots, 12 s).
- `archer`: cost 20, range `2500` (2.5 cells), `fireTicks: 48` (0.8 s), `damage: 2` (2.5 DPS).

Both candidates below borrow names from the exploratory concepts in [the founding discussion](../worldbuilding/ideas/founding-discussion.md) and [Drowned Woods](../worldbuilding/locations/drowned-woods.md). All numbers are starting guesses for playtesting, using whole numbers in `content/troops.json` units.

### Candidate 1: Mireback (solo heavy bruiser)

```json
"mireback": {
  "label": "Mireback",
  "health": 48,
  "speed": 700,
  "damage": 4,
  "bounty": 3,
  "raidCount": 1,
  "ignoresSlowTerrain": true
}
```

- **Feel:** A heavy, mud-shelled wetland beast that emerges alone (1 per raid) when its bank is crowded, lumbering straight for the offending castle.
- **Job no existing card does better** ([design.md](../design.md) balance rule): Neither Soldier nor Knight ignores shallows slowdown, and neither emerges *inside* a player's own mid-board maze. At `speed: 700` with `ignoresSlowTerrain: true`, a Mireback moves faster through shallows than a Knight (`700` vs `437`), soaking 24 Archer shots (~19 s of single-tower fire) and taking 4 of your 20 castle health if it gets through. Because its `bounty` is only `3` (less than a Knight's `4` for 60% more HP), provoking Mirebacks can never be farmed for gold—it is strictly a spatial price for crowding the nest.

### Candidate 2: Reedling (fast short-range pack)

```json
"reedling": {
  "label": "Reedling",
  "health": 10,
  "speed": 1800,
  "damage": 1,
  "bounty": 1,
  "raidCount": 4,
  "ignoresSlowTerrain": false
}
```

- **Feel:** A skittish reed-bank dweller that darts out in a burst of 4 when disturbed.
- **Job no existing card does better:** A castle-launched Soldier wave on Drowned Woods gives 10.8 to 19.1 seconds of travel warning. A provoked Reedling pack spawns 6–8 cells from your castle at `speed: 1800` (faster than a Soldier's `1500`) and slightly tougher (`10` HP = 5 Archer shots each), punishing greedy outer mazes that leave the back line thin. Four Reedlings together pay only `4` gold total, keeping farming unprofitable.

### Why not Lantern Moth yet?

A flying Lantern Moth (also listed in the founding discussion) would ignore walls and terrain altogether—an exciting distinct job later, especially for a non-wetland or campaign map, but risky for v1 because it bypasses maze routing entirely before basic disturbance rules have been playtested.

**Starting suggestion:** Ship **Mireback alone** in the first implementation PR if keeping scope tiny is the priority (one creature, one terrain twist, clear silhouette from the fixed camera), or pair **Mireback + Reedling** so different maps (or different nests) can test slow-heavy vs fast-pack pressure.

## 7. Smallest core footprint (for when an implementation issue is filed)

To keep future scope clear—nothing here is implemented yet:
- **Content:** `content/wildlife.json` (species stats + default disturbance/calm/cooldown ticks) and optional `MapDef.habitats` (`creature`, `at`, optional `preferredTerrain`). Plain-English checks in `src/core/validate.ts` (valid creature id, cells on board and walkable, no overlap with castles/starting towers/other habitats, every habitat reachable from every castle).
- **State & sim (`src/core/`):** `State.habitats` (per-player `blame`, `cooldown`, `queue`, `spawnTimer`, `lastTarget`), `WILD_PLAYER = -1` on `Troop`, disturbance check in `apply('build')`, `runHabitats()` in `step()`, `'habitat'` and `'blocks-habitat'` refusals in `checkBuild`, and a replay version bump. No new player actions in v1.
- **View (`src/game/`):** Placeholder nest mounds/reeds, ripple/churn intensity from `sum(blame) / angerThreshold`, a neutral creature model, and a disturbance-ring highlight when hovering a build cell beside a habitat.

## 8. Open questions for Joel

Before any implementation issue is filed, these decisions need your call (recommended v1 defaults in **bold**):

1. **Where wildlife lives:** Should neutral habitats appear in competitive multiplayer maps (starting with Drowned Woods), or stay campaign/scenario-only? (**Multiplayer maps that opt in via `habitats`, starting with Drowned Woods.**)
2. **Building on habitat cells:** **Refuse builds on habitat cells** (`'habitat'`, disturbance happens in the 1-cell ring around them), or allow paving over a nest for a large immediate retaliation?
3. **Walling off a habitat:** **Refuse builds that cut a habitat off from castles (`'blocks-habitat'`)** until buildings have health, or wait to ship wildlife until enraged creatures can break blocking walls?
4. **Who shoots wild raiders:** **All standing towers shoot hostile wildlife** (simpler, matches [terrain](terrain.md)), or only the targeted player and their allies?
5. **Bounty on wild creatures:** **Low non-farmable bounty** (e.g. `3` for Mireback, `1` for Reedling), or **`0` bounty** so provoking wildlife never pays anything?
6. **First creature(s):** Ship **Mireback alone** first, or **Mireback and Reedling** together? And should Mireback ignore shallows slowdown (`ignoresSlowTerrain: true`)?
7. **Sluice interaction on Drowned Woods:** Should cranking the sluice only affect habitats indirectly (pushing routes into the shallows around them), or also directly anger them and blame the cranker? (**Indirect only on Drowned Woods unless a map's sluice actually alters a habitat cell's terrain.**)
8. **Equal-blame tie-break:** **Rotate after `lastTarget`** for symmetry fairness, or **lowest player number** to match `nearestEnemy()`?
9. **Calming in v1:** **Passive natural calming only** when encroaching towers are sold/cleared (no new action), or include the walk-mode `tend` action in the first PR?
10. **Spawning runs:** **Defer cross-map spawning runs** (habitat A → habitat B) to a follow-up PR after single-habitat disturbance and retaliation are playtested?
