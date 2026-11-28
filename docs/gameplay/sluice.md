---
id: gameplay.sluice
title: The sluice
status: exploratory
created: 2026-11-28
updated: 2026-11-28
---
# The sluice

A design for the first map machine: the sluice on [Drowned Woods](../../content/maps/drowned-woods.json). It covers what the sluice does to the board, how spirits crank it, what happens to routes, how it looks, how it paces a match, what the core needs, and the smallest PR (pull request) that builds it. Joel approved the design on 2026-11-28 (below), and PR 2a builds it on the `joellithgow95/sluice-design` branch.

It builds on [terrain](terrain.md) (static terrain, PR 1, merged in #26), [map machinery and events](map-events.md) and [spirits](spirits.md).

**Where ideas came from:**
- **Joel (2026-11-28):** deep water blocks troops, shallows slow them and can be built on; matches last 6 to 12 minutes, never more than 15; diegetic UI; machines are a mix of capturable and map-wide; interactions happen in walk mode, within reach; the verbs are hold, carry and tend; two spirits at one machine make a tug-of-war; Mire is naturally better at holding, but affinities come later.
- **Joel (2026-11-28), approving this note:** build the gate and fords design. The defaults below were chosen for PR 2a from the recommendations in this note.
- **Everything else** is an agent suggestion. It replaces the drain-and-flood sketch first written in [map events](map-events.md) and [terrain](terrain.md); see "Why not the sketch" below. Those pages now point here.

## Decided (Joel, 2026-11-28)

Joel approved the gate and fords design and asked for it to be built. For the open questions in section 8, PR 2a uses the recommended defaults. They are starting numbers for playtesting and stay changeable; the note stays `exploratory` until they have been played:

| Question | Default in PR 2a |
|---|---|
| Fords | Rows 2 and 9, as shallows that can be built on |
| Timing | A 6-second solo crank, a 12-second slip back, 30 seconds of settling |
| Ownership | Neutral, with no gold cost. Allies' hands add up, and equal hands stall the wheel |
| Start | Closed |
| Routes | Every build is checked against both gate states; "water holds back" is the safety net |
| Replays | Version 5, in this PR |
| Controls | Hold F, or hold Y / Triangle on a controller (restart shares Y, but only works while paused or after a match) |
| Building while holding | Refused: let go of the wheel first |
| The north-ford tie | Two drowned trees are added at (14,2), (15,2) and (6,9), (7,9), so the two banks of each ford are mirror images (section 1) |

Rising water, habitats, the sluice key and the full art are follow-ups, not part of PR 2a.

### What PR 2a measured once built

- **The crossing:** a Wisp soldier from castle 1 takes 647 ticks (10.8 s) closed and 1,149 ticks (19.15 s) open, through the north ford. The earlier figure of 19.1 s below was rounded down from the same number.
- **Other maps play the same.** On 20 bot seeds of every mode, Rocky Pass, Three Crowns and Four Crossroads give the same winner, length and castle health as before. Their fingerprints change, because the state's shape did.
- **Drowned Woods without keepers:** 17 of 20 seeds are the same. The other 3 come from the mirrored trees. The machine's own build rule moves one of them by 4 seconds.
- **Drowned Woods with keepers** (`npm run sim -- 20 --map drowned-woods --keeper`): the gate changes 1 to 5 times in every game and stands open 36 to 157 seconds. Each castle wins 10. Bot matches are still far shorter than 6 to 12 minutes, so pacing needs playtests.

## The recommendation in one paragraph

The sluice is a **gate in the causeway** where it crosses the channel. **Closed** (how the match starts), the gate lies flat and the causeway is one fast lane, as today. **Open**, the gate leaf is wound up out of the roadway, so the causeway is cut at the channel. The water runs off through the sluice, the channel drops, and two old **fords** surface in it, north and south. Every troop must leave the causeway, wade the shallows to a ford and wade back, and the shallows can be built on, so the crossing becomes a maze. It changes **8 cells**. It is **neutral and map-wide**: any walking spirit within reach can crank it, with no gold cost, and it settles for 30 seconds after each change. Spirits at the wheel push it toward the state they want, and the side with more hands on it wins. A build is refused if it would wall anyone in **with the gate in either state**, so nobody can jam the sluice (section 3 shows how one player could, without that rule).

## Measurements

From a scratch script outside the repo (not committed) that runs the core directly, on `origin/main` at `492aa46`, Apple M3 Pro, Node 22. "Soldier" is one soldier launched on an empty board, timed from launch to hitting the castle. Players are named by castle: "P1" is castle 1's player (player 0 in code), the Wisp by default, whose troops are 15% faster; "P2" is castle 2's player (player 1 in code), the Mire. That passive, not the map, is why the two directions differ: with two Wisps, both directions take the same time.

| Board | Cells changed | Buildable cells | Soldier P1→P2 (Wisp) | Soldier P2→P1 (Mire) | Knight P1→P2 | Cells on the route |
|---|---|---|---|---|---|---|
| Today (sluice closed) | 0 | 188 | 10.8 s | 12.4 s | 18.5 s | 22 |
| Sketch "open": every shallows cell drains to ground | 108 | 188 | 10.8 s | 12.4 s | 18.5 s | 22 |
| Sketch "closed": every shallows cell floods to deep | 108 | 80 | 10.8 s | 12.4 s | 18.5 s | 22 |
| **Gate open, fords at rows 2 and 9 (recommended)** | **8** | 192 | **19.1 s** | **22.0 s** | **32.8 s** | 28 |
| Gate open, fords at rows 1 and 10 | 8 | 192 | 21.5 s | 24.7 s | 36.8 s | 30 |
| Gate open, fords at rows 3 and 8 | 8 | 192 | 16.8 s | 19.3 s | 28.8 s | 26 |
| Gate open, fords at rows 4 and 7 | 8 | 192 | 14.5 s | 16.7 s | 24.9 s | 24 |
| Gate open, fords at 2 and 9, ford banks also drain to ground | 24 | 192 | 15.7 s | 18.0 s | 26.8 s | 28 |

Costs, same machine:

| What | Time |
|---|---|
| One `distances()` pass to one castle, Drowned Woods | 7.6 µs |
| A full re-route (`blockedCells`, `cellCosts`, both castles) | 16.8 µs. `step()` already does this every tick |
| An idle `step()` on Drowned Woods | 17.4 µs |
| One `checkBuild` | 17.0 µs |
| The extra pass that checks a build against the other gate state | 16.2 µs, so a build check roughly doubles |
| `npm run sim -- 20 --map drowned-woods` | 3.4 s |

### Why not the sketch

The sketch says opening drains the shallows to peat and closing floods them. Measured, **neither changes a single troop's route or timing**: the soldier takes 10.8 s down the same 22 cells in all three boards. Troops never leave the causeway, so what happens to the shallows doesn't touch them. Draining only matters for building, and shallows can already be built on (Joel, 2026-11-28). Flooding takes the board from 188 buildable cells to 80 and leaves only the ground by each castle, so it shrinks the maze space and makes the lane problem ([terrain open question 11](terrain.md#7-open-questions-for-joel)) worse.

Cutting the causeway is the only change measured here that moves troops: 8 cells nearly double the crossing time (10.8 to 19.1 s), and the extra time is spent in shallows, at half speed, on cells both players can build on.

## 1. What the sluice does to the board

The sluice is the four causeway cells where the causeway crosses the channel: x 10 and 11, y 5 and 6. In the diagrams below, `S` marks those cells (they are `=` in the map file), `*` marks a soldier's route from castle 1 to castle 2, and `F` marks a ford.

### Closed: the lane (the match starts here)

```
    0123456789012345678901
 0  TT...,,,,~~~~,,,,...TT
 1  T...,,,,,,~~,,,,,,...T
 2  ..#.,,TT,,~~,,,,,,....
 3  ....,,,,,,~~,,,,,,....
 4  ....,,,,,,~~,,,,,,....
 5  1*********SS*******...
 6  ...=======SS======***2
 7  ....,,,,,,~~,,,,,,....
 8  ....,,,,,,~~,,,,,,....
 9  ....,,,,,,~~,,TT,,.#..
10  T...,,,,,,~~,,,,,,...T
11  TT...,,,,~~~~,,,,...TT
```

Today's board; the route crosses the gate cells. The gate lies flat and is part of the causeway: walkable at 125% speed, not buildable. The channel is full. Soldier 10.8 s, 22 cells, never off the causeway.

### Open: the maze

```
    0123456789012345678901
 0  TT...,,,,~~~~,,,,...TT
 1  T...,,,,,,~~,,,,,,...T
 2  ..#.,,TT,*FF*,,,,,....
 3  ....,,,,,*~~*,,,,,....
 4  ....,,,,,*~~*,,,,,....
 5  1*********~~*******...
 6  ...=======~~======***2
 7  ....,,,,,,~~,,,,,,....
 8  ....,,,,,,~~,,,,,,....
 9  ....,,,,,,FF,,TT,,.#..
10  T...,,,,,,~~,,,,,,...T
11  TT...,,,,~~~~,,,,...TT
```

| Cells | Closed | Open |
|---|---|---|
| The gate: (10,5), (11,5), (10,6), (11,6) | Causeway `=` | Deep water `~` (the gate leaf stands in the gap) |
| North ford: (10,2), (11,2) | Deep water `~` | Shallows `,` |
| South ford: (10,9), (11,9) | Deep water `~` | Shallows `,` |

Turning the board half a turn gives the same board with the castles swapped, in both states, so the layout is fair.

**How fast.** All 8 cells change on the tick the wheel reaches the end of its turn. The warning is the crank itself: a solo crank takes 6 seconds, and everyone can see the gate leaf rising (section 4). Changing the cells in stages (water draining over a few seconds) would look nicer but adds in-between boards that each need the route rule. If Joel wants it, stage the view, not the core.

**The map-wide effect.** Every troop of every player takes the detour while it's open. Both armies cross the same way, so the state itself favours nobody.

**What the holder gets.** The sluice is neutral (section 2), so it pays its cranker through **timing and preparation**, not a bonus:
- Open it just as the enemy's launch reaches the causeway, and their whole wave wades through the shallows you have built up around the fords.
- Close it as your own wave launches, and they run the lane.
- The player who has built around the fords gains from it being open. The player who has put their gold by the causeway ends gains from it being closed. So whether to crank it is a real choice, and it changes with the board.
- *Later, an affinity (not in the first PR):* the Mire's reach is 2 cells to the Wisp's 1.5, so a Mire can already crank from one cell further back. A `holdPercent` on spirits would make the Mire crank faster, as Joel suggested.

### Measured cost of the open state, and its knob

The ford rows are the tuning knob. Rows 2 and 9 add 8.3 s to a Wisp soldier and 14.3 s to a knight on an empty board, and more once players build. Rows 1 and 10 add more, rows 4 and 7 less. Also draining the ford banks to ground (24 cells changed) gives 15.7 s. **Recommendation: rows 2 and 9, without bank draining.** That's the fewest cells for a clear effect, and the detour goes through 3 rows of shallows on each bank, which is room to maze.

### One thing to watch: both armies use the north ford

On an empty board the two fords cost exactly the same for both armies. That happens with any pair of fords placed symmetrically, because the castles sit on rows 5 and 6. `nextStep` breaks the tie by trying up first, so **both** armies take the north ford, through the north-west quadrant (castle 1's side, with the trees at (6,2) and (7,2)) and the north-east (castle 2's side, with none). The first tower on either route breaks the tie, so it may not matter in play, but it is a small asymmetry. Two fixes:
- **Break ties differently for each player** (player p tries the neighbours starting from a different side). It makes every map's half-turn symmetry exact, but it changes routes and match results on every existing map.
- **Mirror the trees (chosen for PR 2a).** Add drowned trees at (14,2) and (15,2), mirroring (6,2) and (7,2), and by the half turn at (6,9) and (7,9). Then the two banks of each ford are mirror images. Whichever ford wins the tie, each player defends the same ground on their own bank. Costs are the same whichever way troops walk, so on a board that a half turn maps onto itself the two fords always tie; mirrored ground makes the tie harmless instead. It touches only Drowned Woods, and no other map's play changes.

## 2. The hold interaction

### Who, where and how

- **Who:** any player whose castle stands, in **walk mode**, with the body **within reach of any of the four gate cells** (`inReach`, squared distances, as for building). One wheel stands at each end of the gate, so from the causeway on either side the gate is 1 cell away. That is inside both spirits' reach, and both sides get to it the same way.
- **How long:** one spirit alone turns it from one state to the other in **6 seconds** (`crankTicks: 360`).
- **Letting go:** an unattended wheel slips back toward the state the gate is in, taking **12 seconds** from fully wound to rest (`slipTicks: 720`). Stepping away for a moment loses a little progress, not all of it.
- **Settling:** after a change the gate **settles for 30 seconds** (`settleTicks: 1800`) and the wheel won't move. Spirits may already stand at it and hold, ready. Like the 3-second sell, this stops routes being flipped back and forth.
- **Cost:** no gold. The cost is the body: while you hold the wheel you aren't walking, you aren't flying, so you can't build beyond your reach, and you're standing where an enemy body can contest you.
- **Ending a hold:** sending a hold with `way: 0`, sending a move direction, switching to fly, going out of reach, or your castle falling. Holding stops the body, as switching mode does.

### The tug-of-war: more hands win

The wheel is one whole number, `turn`, from 0 (closed) to full (open). Each tick, after the settle time:
- each holding spirit pushes **+1 for open** or **−1 for closed**; allies add up;
- **net above 0:** the wheel turns toward open, faster with more hands (two hands take 3 seconds);
- **net below 0:** the wheel turns toward closed;
- **net 0 with hands on it:** the wheel stands still and judders. A stalemate;
- **no hands:** it slips back toward the state the gate is in.

When `turn` reaches the far end, the gate changes state, the 8 cells change, and the settle time starts. Pushing toward the state the gate is already in is how you **defend** it: you hold the wheel against someone winding it.

**2 to 4 spirits:**
- **1 v 1:** a pure tug. Equal hands means a stalemate until someone lets go, so a holder has to choose between keeping the gate and getting back to building.
- **2 v 2:** two allies against one enemy turn the wheel at one hand's net speed, so 6 seconds for a full turn. Two against two stalls.
- **Free-for-all:** each spirit pushes its own way, and the side with more pushes wins. Two players who both want it open crank together without agreeing to. That's a natural, temporary alliance, and because the effect is map-wide, nobody snowballs from it.

### Neutral or capturable

**Recommendation: neutral and map-wide**, as in Joel's sketch. Nobody owns it, and the effect falls on everyone. Neutral means nothing to snowball in a free-for-all, and the routing stays one board for all players.

Alternatives:
- **A toll gate (capturable).** Whoever last turned it owns it, and the owner's troops can cross the gate while it's open, so the owner gets the lane and everyone else the maze. Strong and easy to read, but troops of different teams would need different blocked cells. Each castle's distances would then depend on who's attacking, so it needs one route pass per attacking team, and a team-aware build check.
- **A keeper's bonus (capturable).** Whoever last turned it gets a little gold while it stays in their state. Cheap to build, but it's a reward bolted on, not a reason in the world.
- **Sluice key (carry, a follow-up).** The [sluice key](map-events.md#carry-on-this-map-the-sluice-key-agent-suggestion) needs no change to the hold rules: cranking just also needs the key in the hands of a spirit at the wheel. It's the natural way to bring Joel's favourite verb in.

## 3. Flooding and routes

### The jam, measured

Under "water holds back" ([terrain](terrain.md#a-build-that-walls-anyone-in-is-refused-with-water)), a cell that would cut a route doesn't flood. For the sluice, that lets **one player jam the gate for good**, on their own bank:

```
    0123456789012345678901
 2  ..#.,,TT,AFF,,,,,,....    A: an archer at (9,2), the north ford's only way out on the west bank
 3  ...a,,a,,,~~,,,,,,....
 7  ...a,,,,,,~~,,,,,,....
 8  ....,,a,,,~~,,,,,,....
 9  ....,,,,,AFF,,TT,,.#..    A: an archer at (9,9), the south ford's only way out on the west bank
```

`F` marks where the fords would surface. Measured with the normal land rules and a real match: castle 1's player builds four archers (`a`, at (3,3), (6,3), (3,7) and (6,8)) to creep their land out over the shallows, then the two plugs (`A`). With the gate closed, the causeway carries the route, so all six builds are allowed by today's check. That's 120 gold, and four of the towers are ordinary defence anyway. But the plugs block each ford's only west exit, so if the gate opened, no route would cross the channel. Water holds back, so the gate never opens, and one player has switched off the machine for the whole match. (Castle 2's player can do the same on the east bank, at (12,2) and (12,9).)

### Recommendation: check builds against both gate states

A machine with two states gives exactly two boards, so the "plan for the worst" rule is exact and cheap here:
- **`checkBuild` checks the board with every machine in its current state, and again with each machine in its other state.** A build that would wall anyone in on either board is refused with a new refusal, `'blocks-sluice'`: "That would wall someone in when the sluice opens."
- **Cost:** one more route pass per build check, 16.2 µs on Drowned Woods, so a build check goes from 17 to about 33 µs. Players build rarely. A bot checks every cell beside the enemy route each time it decides, every 1.5 seconds, so it pays a few dozen extra passes then (an estimate, not measured): about a millisecond per bot decision.
- **The jam above becomes impossible:** the first plug is fine (the south ford still connects), and the second is refused.
- The check for troops' own routes stays on the current board only, as today.

**"Water holds back" stays, as the safety net**, and is all-or-nothing for a machine: when a gate is due to change, the core builds the new board, runs the same route check a build does (every castle to every enemy castle, and every troop to its target), and only then changes the cells. If it fails, the gate **stays wound, juddering**, and tries again the next tick a hand is on it. With the both-states rule, castle routes can never fail it. The case left is a troop stranded in a pocket that only connects through a ford. The gate waits until that troop has waded out, which it is already doing. Changing every cell at once on one tick means no half-changed board is ever seen, so the order of cells within a change can't cut a route.

With several machines on one map, "each machine flipped alone" isn't every combination. That's fine for one sluice; a later map with two machines needs another look.

### What happens to things on changed cells

| On the cell | Gate opens (causeway → deep) | Ford opens (deep → shallows) | Ford closes (shallows → deep) | Gate closes (deep → causeway) |
|---|---|---|---|---|
| Tower or ruin | Can't happen: nobody builds on the causeway | Can't happen: nobody builds on deep water | Stays, as an island, and still a wall. Routes were already round it | Can't happen |
| Troop | One stepping onto the gate turns round (`moveTroops` already does this for a new wall). One already on the gate scrambles off the far side, because `nextStep` works from a blocked cell | Carries on | Wades out to the bank. The ford's only open neighbours are the banks | Carries on, faster |
| Walking body | May walk out either side ("a body caught inside may always walk out"). It can keep cranking from there | Carries on | Walks out | Carries on |

A tower built on a ford while it is open plugs that ford for the rest of the match. That's mazing, and the both-states rule stops anyone plugging the second ford.

## 4. Showing it in the world

Everything reads from the state: the view draws `turn`, `open`, the settle timer and who is holding. No HUD bars.

| What | How it shows from the fixed camera |
|---|---|
| **Closed** | The gate leaf lies flush with the causeway planks. The channel water is high, up to the bank tops, and the ford rows look like any other deep water. Both wheels are at rest, chains slack |
| **Open** | The gate leaf stands upright in the gap, a tall dark timber slab between two stone piers, the tallest thing on the board so it reads from above. White water pours under it. The channel surface is visibly lower, and a wet dark band on the piers shows where the water was. At rows 2 and 9 a line of flat kerb stones (the drowned old road) breaks the surface, with ripples |
| **Crank progress** | The leaf's height follows `turn`, so the gate *is* the progress bar. The wheels' spokes turn with it, and a counterweight stone slides down notches on a post beside each wheel |
| **Slipping back** | The wheels turn backward slowly, and the leaf sinks a little |
| **Settling** | The water still rushes and foams, dying down over the 30 seconds. A pawl drops into the wheel's teeth and lifts when it can turn again |
| **Who's holding** | A spirit at a wheel leans on a spoke, and that spoke glows in the player's colour |
| **Contest** | With hands pushing both ways, the wheels judder back and forth, the leaf shakes, and spray kicks up. Each side's glow shows on its own wheel |
| **In reach** | When your body is in reach, the wheel's handle lights up in your colour, as a cell lights up for a walking build |
| **Jammed** (rare) | The leaf shudders at the top and the water laps without falling, until the troop it is waiting for wades out |

### Art brief for an art agent

**What:** the Drowned Woods sluice, a gate-bridge machine over 2 by 2 cells: x 10 and 11, y 5 and 6.

**Style:** [`AGENTS.md`](../../AGENTS.md) Art rules: low-poly, flat-shaded, built in code from boxes and cylinders in `src/game/models.ts`, one cell is 1 unit, readable from the fixed tilted camera. Use the existing wetland materials (`PLANK`, `WOOD`, `DEAD_WOOD`, `DEEP_BED`, the water `surface`). Grey-green weathered stone for the piers, older than anything else on the board. The only player colour is the glow on a held spoke and a lit handle.

**Parts:**
1. **Two stone piers**, one on each bank of the gate: north of y 5 and south of y 6, standing in the channel cells beside the gate, about 0.4 wide and 1.2 tall, with a wet-mark band halfway up.
2. **The gate leaf:** a timber slab 2 cells wide, 0.15 thick and about 1.3 tall, held between the piers. Its height is one number from 0 (flush with the deck, its top drawn as planks matching the causeway) to 1 (fully raised, its bottom edge above the water). It must not hide troops on the causeway behind it from the camera: keep it thin, or let it go a little see-through while raised.
3. **Two capstan wheels**, one at the west end (x 9 side) and one at the east end (x 12 side), facing each player's approach. Each is about 0.5 across, with an 8-sided rim and 6 spokes, and turns about a horizontal axis. One spoke per holding player can glow.
4. **Counterweight posts** beside each wheel: a notched post with a stone that slides down as the leaf rises.
5. **Ford stones:** at (10,2), (11,2), (10,9) and (11,9), a line of flat kerb stones that rises from below the deep-water surface to just above the shallows surface as the gate opens.
6. **Water:** a lower channel surface while open, a foam strip under the raised leaf, and ripples at the fords.

**Animation inputs** (all read from state, never written): leaf height and wheel angle from `turn` divided by its full value; the slip direction; the foam fading with the settle timer; judder while hands push both ways; a glow per holding player. Deliver `sluiceModel()` returning a group with named parts the view can move, plus a `fordStones()` model.

**Check:** the leaf reads at a glance as up or down from the default camera on a laptop screen, and four players' glows can be told apart.

## 5. Pacing

**What the two states do to a match:**
- **Closed favours attackers.** A wave crosses in 11 to 12 seconds, never off a cell nobody can build on.
- **Open favours defenders.** The same wave takes 19 to 22 seconds, knights 33, and the extra time is in shallows that both players can fill with towers.

So the sluice is a lever on the match's tempo that players fight over. A player who is behind opens it to defend; a player who is ahead closes it to push. That gives the trailing side a way back, which stretches short matches toward the 6-minute floor.

**What the bots show, and don't.** On static boards with the 10-minute sim cap, 20 seeds each: with the gate closed all match, games last a median of 95 s (49 to 298 s). With it open all match, the median is 106 s, but 4 games ran past 400 s and one hit the cap with no winner (seed 4: castles at 17 and 16 health, 139 troops on the board, 1,928 and 3,036 gold unspent). Bots are far weaker than people, so these lengths say nothing about the 6 to 12 minute target; **only playtests can**. They do suggest that an open maze can stall, so the late game needs something that ends it.

**Rising water ends it** (PR 5 in [terrain](terrain.md)). One whole-number gauge fills over time:
- it fills **more slowly while the sluice is open** (the water is running off) and **faster while it is closed**, as in Joel's events table;
- at each stage, cells written in the map's flood order turn ground to shallows and shallows to deep, from the edges in, shrinking the maze space toward the causeway, with the water marks on the sluice piers and on posts showing the stage;
- **at the last stage the water tops the sluice sill:** the gate is forced closed and the wheel won't turn again. The endgame is the lane, which favours attackers, so a stalled match ends.

Set the stage times so the sill is topped at about 10 minutes when nobody touches the sluice, and about 12 if it has been open for most of the match. That keeps the hard 15-minute cap a backstop that a normal match never reaches.

## 6. Core changes

### Content

A new `content/machines.json`, a table like `terrain.json`:

```json
{
  "sluice": { "label": "Sluice", "crankTicks": 360, "slipTicks": 720, "settleTicks": 1800 }
}
```

A `machines` list in the map file. The board in `rows` is the closed state. `opened` is a drain layer the same size as `rows`: `-` means "this cell doesn't change", and a terrain letter means "this cell becomes this kind when the machine is open".

```json
"machines": [
  {
    "kind": "sluice",
    "at": [{ "x": 10, "y": 5 }, { "x": 11, "y": 5 }, { "x": 10, "y": 6 }, { "x": 11, "y": 6 }],
    "opened": [
      "----------------------",
      "----------------------",
      "----------,,----------",
      "----------------------",
      "----------------------",
      "----------~~----------",
      "----------~~----------",
      "----------------------",
      "----------------------",
      "----------,,----------",
      "----------------------",
      "----------------------"
    ]
  }
]
```

A layer shows the changed cells where they are on the board, so it's easy to draw and to check by eye, and when the gate closes each cell goes back to its letter in `rows`. No new terrain kind and no `S` letter are needed: the gate cells are causeway in `rows`, and the machine's `at` cells say where it is drawn and where it can be reached.

### State, actions and events (`src/core/types.ts`)

- `State.machines: { turn: number; open: boolean; settle: number }[]`, one per map machine, in file order. Whole numbers.
- `Spirit.hold: { machine: number; way: 1 | -1 } | null`, in a fixed key order, so fingerprints match.
- A new action, `{ type: 'hold'; player; x; y; way: -1 | 0 | 1 }`: `x`, `y` is any of the machine's cells, `1` pushes toward open, `-1` toward closed, `0` lets go. It **sets** the hold, like `spirit-mode` sets a mode, so a repeated message changes nothing. The screen picks the way: pressing hold pushes toward the state the gate isn't in, or against whoever is cranking it.
- New refusals: `'no-machine'` (nothing to crank there) and `'blocks-sluice'` (section 3). The existing `'needs-walk'` and `'out-of-reach'` cover the rest.
- New events: `{ type: 'machine'; machine; open }` when a gate changes, and `{ type: 'terrain'; cell; kind }` for each changed cell, so the view can animate it.
- `MapDef.machines`, a `MachineDef` type, and `Content.machines`.
- `withinReach()` gains `{ kind: 'machine'; machine: number; cell: number }`, so the screen can light the wheel's handle.

### Rules (`src/core/sim.ts`)

- `setTerrain(s, cfg, cell, kind, events)` is the only writer of `s.terrain`, as [terrain](terrain.md) planned.
- `apply` handles `hold`: refused unless walking, alive, and in reach of one of the machine's cells. A `spirit-move` with a direction, `spirit-mode`, or being knocked out clears `hold`.
- A new `runMachines(s, cfg, events)` runs in `step()` **after `moveSpirits` and before routes are found**. Holds whose body has left reach are dropped there, and gates that change do so in time for every troop to re-route on the same tick. It goes through machines in file order and holders in player order.
- In whole numbers: the wheel's full value is `crankTicks × slipTicks`. Each hand adds `slipTicks` per tick and slipping takes away `crankTicks` per tick, so a solo crank takes exactly `crankTicks` ticks and slipping back from full exactly `slipTicks`. No division and no randomness.
- `checkBuild` adds the both-states pass (section 3).
- **Re-routing costs nothing new.** `step()` already re-finds every route each tick (16.8 µs on this board), so a gate change is seen at once.

### Validation, in plain English (`src/core/validate.ts`)

- "content/machines.json → sluice: "crankTicks" must be a whole number above 0."
- "content/maps/drowned-woods.json: machine 1 is a "slooce", but there is no machine called that in content/machines.json."
- "…: machine 1's "opened" layer must have 12 rows of 22 letters, like "rows"."
- "…: machine 1's "opened" layer has "w", which isn't a terrain letter. Use "-" for cells that don't change."
- "…: machine 1's "opened" layer changes x 0, y 5, which is castle 1. Castles never change."
- "…: machine 1's "opened" layer changes x 2, y 4, where a starting barracks stands."
- "…: machine 1 changes no cells; mark at least one in "opened"."
- "…: machine 1 needs at least one cell in "at", on the board, that a walking spirit can reach."
- "…: machines 1 and 2 both change x 10, y 2. A cell may belong to one machine."
- "…: when the sluice is open, castle 1 has no route to castle 2." The route check from PR 1 runs on each machine's open board, too.
- In `terrain.json`, for any kind: "content/terrain.json → marsh: "-" means "no change" in machine layers, so it can't be a terrain letter."

### Determinism and replays

- Whole numbers only, fixed orders everywhere, no randomness.
- `fingerprint()` covers `machines` and `hold` through `JSON.stringify`, and `observe()` gains `machines`.
- **Replays become version 5.** `State` and `Action` change, so every map's fingerprints change, even maps with no machines (they gain `machines: []` and `hold: null`). Add the last version-4 commit to `lastCommitFor` in `scripts/replay.ts`.
- The online room (`src/net/room.ts`) must clean the new action in `cleanAction`: `way` clamped to -1..1, `x`, `y` whole numbers. Otherwise it's dropped silently and the sluice does nothing online.

### Drawing (`src/game/`)

- `view.ts` builds terrain meshes once, in `reset()`, and `drawLand`'s `landKey` doesn't look at terrain. So a changed cell would stay drawn as it was, and the build overlay would offer cells that can't be built on. The view should **compare `state.terrain` with what it drew each frame** and re-mesh changed cells. That works after an online catch-up too, when no `terrain` events were seen. Add terrain to `landKey`.
- A hold key: **hold F** (press sends the way, release sends `0`), and **hold Y / Triangle** on a controller as a new rebindable `hold` binding.

### What bots do, and how `npm run sim` still exercises the sluice

Bots don't walk today, so a plain `npm run sim` never touches the sluice. Two ways in, both through real actions, so replays and fingerprints cover the machine:
- **Tests** drive a spirit with scripted `spirit-move` and `hold` actions: walk castle 1's spirit (player 0 in code) east along row 5 until it's in reach, hold, and check the board changes on the right tick.
- **A keeper bot option.** `createBot(player, seed, { keeper: true })`, turned on by `npm run sim -- --map drowned-woods --keeper`. Every 60 to 120 seconds (from the bot's seeded `rng`), the keeper walks its body to the nearest machine cell, cranks toward the other state until the gate changes, and walks home. It steers with the route finder over cells the body can walk (on Drowned Woods that's a straight walk along the causeway). It then switches to fly to build, as bots do now. Without `--keeper`, bots behave as before.

Keepers on both seats give tug-of-wars in the sim, and the sim prints how long each state lasted, so match lengths can be compared with and without the sluice.

## 7. The smallest implementation PR, then follow-ups

### PR 2a: the sluice gate (approved 2026-11-28)

One PR, because a core-only half would change the replay format without anything to play. It includes:
- `content/machines.json`, and the `machines` entry and `opened` layer in `content/maps/drowned-woods.json`. Also update that map's `description`, the tooltip in the #25 map picker: it says one causeway crosses the channel, which stops being true when the gate opens;
- the types, `setTerrain`, `runMachines`, `hold`, `withinReach`, the both-states build check and the all-or-nothing safety net in `sim.ts`;
- validation, replay version 5, `cleanAction`;
- the keeper option and `--keeper`;
- placeholder drawing (a box leaf that rises with `turn`, a box wheel that turns, terrain re-meshing), and the hold key.

The full model comes from the art brief, in a later PR. If Joel prefers one idea per PR more strictly, the keeper and `--keeper` can split out as PR 2b, since the scripted tests already cover the core; acceptance criterion 10 then moves with it.

**Acceptance criteria:**
1. A walking spirit within reach of a gate cell, holding toward open alone, opens the gate exactly 360 ticks after the hold was applied. The 8 cells change on that tick and nothing else does.
2. With the default spirits (castle 1's player is the Wisp) and the gate opened before the launch, a soldier from castle 1 reaches castle 2 in 19.1 s on an empty board (10.8 s closed), crossing at a ford.
3. Two enemy spirits holding opposite ways leave `turn` unchanged. Two allies against one turn it at net one hand.
4. Letting go loses progress at the slip rate; the wheel doesn't move during the 30-second settle; walking, flying or leaving reach ends a hold.
5. A hold out of reach, in fly mode, or on a cell that isn't a machine is refused with a plain reason.
6. The jam from section 3 is refused with `'blocks-sluice'`, and every other build check gives the same answer as before on boards with no machines.
7. A troop on the gate when it opens leaves it; a troop on a ford when it closes wades out. A tower on a ford stays as an island.
8. The content test catches each mistake in the validation list.
9. `npm run sim -- 20 --map all` still finishes every game. Every map without machines (Rocky Pass, Three Crowns, Four Crossroads) gives the same winners and lengths as before for every seed (their fingerprints change only because the state's shape did).
10. `npm run sim -- 20 --map drowned-woods --keeper` runs with the gate changing in every game, and a replay of one of those games gives the same fingerprint.
11. In the game (`npm run dev`), the gate can be cranked with F and a controller, the board redraws after a change, the build overlay stops offering the deep gate cells, and the same works online with two browsers.
12. `npm run check` passes.

### Follow-ups, in a suggested order

1. **Sluice art:** the full model from the art brief, foam, ford stones, glows.
2. **Keeper bots in solo play,** so a solo player has someone to contest the wheel. Until then, Custom Solo bots never touch it, so a solo player who opens the gate keeps it open all match. Decide whether keepers are on by default for bots or a toggle in the match setup from #25.
3. **Rising water** (PR 5 in [terrain](terrain.md)), with the sluice changing how fast the gauge fills and the sill stage that forces it closed. This is the piece that holds matches to 6 to 12 minutes.
4. **The sluice key** (carry), reusing the machine list: cranking needs the key at the wheel.
5. **Calling stones,** reusing `machines`, `hold` and the settle timer.
6. **Holding affinity:** a `holdPercent` on spirits, with the Mire's above 100.
7. **Tie-breaks per player,** if playtests show both armies always taking the north ford (section 1).

## 8. Open questions for Joel

Joel approved the design on 2026-11-28, and PR 2a takes the defaults in "Decided" above. These stay open for playtesting:

1. **A gate that cuts the causeway when open,** with fords, instead of the sketch's draining and flooding? The sketch's version changes no route (measured), and this one is the fix proposed for the lane problem.
2. **Which ford rows:** 2 and 9 (19.1 s for a soldier, recommended), 1 and 10 (21.5 s), or 3 and 8 (16.8 s)? And should a ford be buildable (a tower can plug one; the both-states rule saves the other), or a new kind that can't be built on?
3. **The numbers:** a 6-second solo crank, a 12-second slip back, and 30 seconds of settling?
4. **Do allies' hands add up,** so two beat one? Or does the side with more hands win at a single hand's speed?
5. **Neutral, or the toll gate,** where the last cranker's troops keep the lane?
6. **Is a build refused with "that would wall someone in when the sluice opens"** a fair rule for players? The alternative is a sluice that one player can jam for good with two well-placed archers.
7. **Should the match start closed** (today's lane, so early rushes are quick), or open?
8. **Should rising water force the sluice closed for the endgame** at about 10 minutes, so stalled matches end in a lane race?
9. **Controls:** hold F, and hold Y / Triangle? Can a spirit build within reach while it holds the wheel?
10. **Habitats:** the sketch says opening dries the spawning grounds and angers the wildlife. Should that wait for the habitats design ([issue #19](https://github.com/joellithgow95/tower-defense-002/issues/19)), as this note assumes?
11. **The lane while closed:** this design keeps today's lane in the closed state. Is that the right contrast, or should the causeway also become buildable away from the sluice ([terrain question 11](terrain.md#7-open-questions-for-joel))?
12. **Replay version 5:** ship it with this PR, or hold it to batch with the other machinery PRs ([terrain question 9](terrain.md#7-open-questions-for-joel))?
