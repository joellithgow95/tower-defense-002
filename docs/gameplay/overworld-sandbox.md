---
id: gameplay.overworld-sandbox
title: Overworld sandbox
status: exploratory
created: 2026-11-29
updated: 2026-11-29
---
# Overworld sandbox

A playable prototype of the story *between* matches: an opening scene at the edge of Old Lyth. It lives at `sandbox.html` (`npm run dev`, then open `/sandbox.html`) and shares nothing with the match except the player colours. It doesn't touch `src/core/`.

**Where ideas came from:**
- **Joel (2026-11-29):** a world to walk around and talk to people in, between tower defense matches; a secret like the hawk grass in *Zelda: Twilight Princess* (a hidden jump puzzle up to grass you play like an instrument to call a hawk, then aim and launch it); the osprey is a one-off bit of fun, not an item you keep or a bird you launch again and again; a human protagonist and a scene set in Old Lyth.
- **Existing docs:** the "opening possibility" in [campaign foundations](../narrative/campaign.md) (waking near the lake, taken in by a struggling human settlement), the vision line about a world "never lost to those who continued living in it" ([decision 0002](../decisions/0002-cultural-coexistence.md)), and [Lythgoe](../worldbuilding/locations/lythgoe.md) as the one recognisable structure of Old Lyth.
- **Everything else** is an agent suggestion: the layout, the people, every line they say, the old ring, the broken tower and the osprey. None of it is canon. The human protagonist and the opening are still undecided in decision 0002.

## The scene
- **You wake** on the shingle of the lake shore at dawn, as a human traveller with a lantern and a scarf in the player's colour.
- **The settlers' camp:** tents, a cookfire, a half-dug field. The Cook, the Camp Leader, the Scout and a kid. Their story is the first one you hear: this was their grandparents' farmland, it went wild, and the creatures come up from the ruins at dusk. The Leader offers the hand-off to a match ("Hold the camp"); today that opens the game's home screen.
- **The old causeway** across the lake, with two slabs sunk, so you learn to jump on the way.
- **Lythgoe:** a plaza, a broken hall, columns. People live here: drying racks, fish traps, a net on the steps, a lean-to. The Net-mender says her family has been here all along. After you meet her, the Leader's lines change. The Tinkerer has been poking at an old stone ring for years, and it hums when *you* come near. That's a hint, not an answer, in line with the campaign doc's open mystery.
- **The secret:** stairs up to a terrace, then drowned pillars and a drifting beam out to a broken tower in the lake. On top: whistle reed, and a song carved into the floor. Play it (← low, ↑ mid, → high), an osprey lands on your arm, you aim over your shoulder and launch it once. The camera rides behind it out over the lake, then watches it go into the mist. That's it: no item, no repeat. You can play the reed again if you climb back up.

Keyboard, mouse, gamepad and touch all work. `sandbox.teleport(x, y, z)` and `sandbox.flags` in the browser console help playtesting.

## Where to change things
| I want to… | Edit |
|---|---|
| Change what someone says, or add a person | `src/sandbox/people.ts` |
| Move or add a building, pillar or person's spot | `src/sandbox/world.ts` |
| Change the song | `OSPREY_SONG` in `src/sandbox/rules.ts` |
| Make jumping or the osprey feel different | the numbers at the top of `src/sandbox/main.ts` |

## Open questions
- Is this the campaign's opening, or a hub you come back to between matches?
- Do choices here change matches (which map, who you defend, what's at stake), or only the story?
- How does a human protagonist fit with the spirits you play in a match ([spirits](spirits.md))?
- Should the Leader's framing of "the creatures" carry into how the first match is briefed, so the player discovers later that it was one side of the story?

The first version of this sandbox (2026-11-29) was a Drowned Woods village where you played as your Wisp and launched the osprey at three calling stones. Joel preferred a human protagonist in Old Lyth and a one-off osprey, so it was replaced; it's in the PR history.
