/**
 * The people you can talk to in the sandbox, and what they say.
 *
 * Want to change a line, add a person or move someone? This is the file.
 * Every line here is a placeholder written by an agent from the "opening possibility" in
 * docs/narrative/campaign.md and the sketches in docs/worldbuilding/. None of it is canon:
 * not the human protagonist, not who lives in Lythgoe, not what the mechanism is.
 */
import type { Flags } from './rules';

export type Look = 'leader' | 'scout' | 'cook' | 'kid' | 'mender' | 'tinkerer';

export type Choice = { label: string; action: 'match' | 'none' };

export type Talk = {
  lines: string[];
  /** Buttons shown after the last line. */
  choices?: Choice[];
  /** Runs once the player has read the lines. */
  after?: (f: Flags) => void;
};

export type Person = {
  id: string;
  name: string;
  look: Look;
  x: number;
  z: number;
  /** Which way they face, in radians. 0 faces +z (south, towards the camp). */
  facing: number;
  talk: (f: Flags, visits: number) => Talk;
};

export const PEOPLE: Person[] = [
  // ---------- the settlers' camp, on the south shore ----------
  {
    id: 'cook', name: 'The Cook', look: 'cook', x: 8.5, z: 10.5, facing: -2.2,
    talk: (f, visits) => visits === 0
      ? { lines: [
          "You're up! We found you on the shingle at first light, like a bit of driftwood.",
          "Sit by the fire a while. Nobody walks out of that mist on purpose.",
          'The others will want a look at you. Our leader especially.',
        ] }
      : f.sawLythgoe
        ? { lines: ["You've been over to the ruins, haven't you. You've got that look. Everyone comes back quieter."] }
        : { lines: ['Soup when you want it. It is mostly reeds.'] },
  },
  {
    id: 'leader', name: 'The Camp Leader', look: 'leader', x: 13.5, z: 8.5, facing: -1.2,
    talk: (f) => ({
      lines: f.metMender
        ? [
            "You talked to someone over there? Nobody lives over there. Nobody has, in living memory.",
            '…Then who has been mending the nets on those steps?',
            'Whatever they are, the creatures still come up from the water at dusk. Will you help us hold the camp tonight?',
          ]
        : [
            'Our grandparents farmed this valley before the water rose. Old Lyth, they called it, before it went wild.',
            "We're taking it back, slowly. Field by field. The creatures don't make it easy.",
            'They come up from the ruins at dusk. Will you help us hold the camp tonight?',
          ],
      choices: [{ label: 'Hold the camp (start a match)', action: 'match' }, { label: 'Not yet', action: 'none' }],
    }),
  },
  {
    id: 'scout', name: 'The Scout', look: 'scout', x: 4.5, z: 1.5, facing: Math.PI,
    talk: (f) => f.sawLythgoe
      ? { lines: ['You went into Lythgoe on your own? And you came back?', "Huh. Maybe the ruins like you. They don't like me."] }
      : { lines: [
          "That's Lythgoe, across the old causeway. The only thing in Old Lyth still standing.",
          "Don't go alone. Things move in there at night. We hear them on the water.",
          'Half the causeway is under the lake now. Mind the gaps.',
        ] },
  },
  {
    id: 'kid', name: 'Kid on the shore', look: 'kid', x: -1.5, z: -3, facing: 2.8,
    talk: (_f, visits) => visits === 0
      ? { lines: [
          "You're the one from the shingle! Can you jump? You'll have to, the causeway has holes in it.",
          "(Space to jump. Or the big Jump button, if you're poking at a screen.)",
          'Ospreys nest on the very top of the broken tower over there. My gran says they come when you play the old song.',
        ] }
      : { lines: ["Nobody knows the old song though. Gran says it's written down somewhere up high."] },
  },

  // ---------- Lythgoe ----------
  {
    id: 'mender', name: 'The Net-mender', look: 'mender', x: -4, z: -34.5, facing: 0.4,
    talk: (_f, visits) => visits === 0
      ? { lines: [
          'Mind the net. It took me all spring.',
          'The camp across the water calls this place lost. My family has mended nets on these steps for longer than they have been telling that story.',
          '…You stand where the old ones used to stand. Most of your people will not come past the arches.',
        ], after: (fl) => { fl.metMender = true; } }
      : { lines: ['The water was here before the stones. The stones will be gone before the water is.'] },
  },
  {
    id: 'tinkerer', name: 'The Tinkerer', look: 'tinkerer', x: 2.8, z: -45.5, facing: -2.6,
    talk: (f) => f.heardMechanism
      ? { lines: [
          "It's humming. It's HUMMING. Eleven years I've been poking this ring and it has never once hummed for me.",
          "What did you do? Don't tell me. Yes, tell me. No, I'll work it out.",
        ] }
      : { lines: ['Old ring. Older than the hall, maybe. Nobody knows what it did. I mean to find out.'] },
  },
];

/** What you read on things that aren't people. */
export const SIGNS = {
  wake: [
    'Cold shingle. Grey water. Mist so thick the far shore could be anything.',
    'Somewhere along the beach: voices, and the smell of woodsmoke.',
  ],
  reed: [
    'Whistle reed, growing out of the cracks at the very top of the tower.',
    'Beside it, four notches are carved into the stone at different heights. A song, maybe.',
  ],
  osprey: 'The osprey wheels out over Old Lyth and is gone into the mist.',
};

/** Place names shown when you first walk into somewhere. */
export const PLACES = { camp: "The settlers' camp", lythgoe: 'Lythgoe', tower: 'The broken tower' };
