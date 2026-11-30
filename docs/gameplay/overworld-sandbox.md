---
id: gameplay.overworld-sandbox
title: Overworld sandbox
status: exploratory
created: 2026-11-29
updated: 2026-11-29
---
# Overworld sandbox

A playable prototype of the time *between* matches: walk around as your spirit, talk to people, find secrets. It lives at `sandbox.html` (`npm run dev`, then open `/sandbox.html`) and shares nothing with the match except a few models. It doesn't touch `src/core/`.

**Where ideas came from:**
- **Joel (2026-11-29):** a world to walk around and talk to people in, between tower defense matches; storytelling and player experience; and a secret like the hawk grass in *Zelda: Twilight Princess*, where a hidden jump puzzle leads to grass you play like an instrument to call a hawk, then aim and launch it.
- **Everything else** is an agent suggestion: the village, the people and every line they say (drawn from the character sketches in [contested Lyth](../worldbuilding/ideas/contested-lyth.md)), the osprey, the calling stones and the sunken road. None of it is canon.

## What's in it
- **The village**, on an island in the Drowned Woods, with six people to talk to. What they say changes as you do things.
- **Deep water** you can't wade: fall in and you wash back up on your last safe footing. Pale shallows are fine.
- **The secret:** drowned stumps behind the Elder's house climb to a ruined tower where ospreys nest. One stump is a drifting log you have to time. The Naturalist hints at it.
- **The whistle reed** on top. The stone beside it is carved with four notches at different heights: that's the song. Play it (← low, ↑ mid, → high) and an osprey answers and lands on you.
- **Aim and launch:** an over-the-shoulder aim with a reticle that locks on when a calling stone is in line, then a chase camera behind the osprey.
- **Three calling stones** out on the fen, too far to walk to. Ring all three and a sunken road rises to an islet with a carving that keeps the sluice's mystery open.
- **The hand-off to a match:** the Sluice-keeper across the bridge offers to start one. Today that just opens the game's home screen.

Keyboard, mouse, gamepad and touch all work. `sandbox.teleport(x, y, z)` and `sandbox.flags` in the browser console help playtesting.

## Where to change things
| I want to… | Edit |
|---|---|
| Change what someone says, or add a person | `src/sandbox/people.ts` |
| Move or add a stump, stone or house | `src/sandbox/world.ts` |
| Change the song | `OSPREY_SONG` in `src/sandbox/rules.ts` |
| Make jumping or the osprey feel different | the numbers at the top of `src/sandbox/main.ts` |

## Open questions
- Is the overworld one hub (Lythgoe?) or a map of regions you travel between?
- Do choices here change matches (which map, which allies, the sluice's starting state), or only the story?
- Is the player always a spirit, or someone the spirit belongs to?
- What else can the osprey do: scout a match map before it starts, carry things, find nests?
- Should songs become a collection, each found somewhere hidden and each calling a different creature?
