/**
 * The people you can talk to in the sandbox, and what they say.
 *
 * Want to change a line, add a person or move someone? This is the file.
 * Every name and line here is a placeholder written by an agent from the character
 * sketches in docs/worldbuilding/ideas/contested-lyth.md. None of it is canon.
 */
import { stonesRung, type Flags } from './rules';

export type Look = 'steward' | 'naturalist' | 'elder' | 'engineer' | 'kid' | 'keeper';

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
  /** Which way they face, in radians. 0 faces +z. */
  facing: number;
  talk: (f: Flags, visits: number) => Talk;
};

export const PEOPLE: Person[] = [
  {
    id: 'kid', name: 'Kid on the bank', look: 'kid', x: -6, z: 9, facing: 2.6,
    talk: (f, visits) => visits === 0
      ? { lines: [
          "You're one of those lights, aren't you? Gran said you'd come wandering.",
          "Pale water's safe to wade. Dark water's the old ditches. It'll swallow your light and spit you back on the bank.",
          "If you want to hop the stumps, press Space. Or the jump button, if you're one of those touchy-screen lights.",
        ] }
      : stonesRung(f) === 3
        ? { lines: ['The stones were SINGING. Did you do that? Gran went white as a heron.'] }
        : { lines: ['Ospreys only come for the old song. Everyone knows that. Nobody knows the song though.'] },
  },
  {
    id: 'steward', name: 'The Steward', look: 'steward', x: 4, z: -6, facing: -0.4,
    talk: (f) => f.causewayRisen
      ? { lines: [
          'A road came up out of the water. A whole road.',
          "If the old ways can rise, maybe the fields can too. I'm not saying they should. I'm saying I have mouths to feed.",
        ] }
      : { lines: [
          'Seed stores are down to the last two sacks. The good soil is all under that water.',
          "The engineer says the sluice could drain the low fields. The Elder says that'd drown their spawning runs. They're both right, and we still need to eat.",
        ] },
  },
  {
    id: 'naturalist', name: 'The Naturalist', look: 'naturalist', x: 7, z: 8, facing: 3.4,
    talk: (f) => f.hasReed
      ? { lines: [
          "You found the whistle reed! I've only ever read about it.",
          'The carvings out on the fen are calling stones. If something could reach them from the air…',
        ] }
      : { lines: [
          "I keep telling the Steward: we don't need to drain the wood, we need to learn how the people here already live with it.",
          "Look at the ospreys. They nest on the broken tower east of the Elder's house, right on top. There's whistle reed growing up there, so the old songs say.",
          "The drowned stumps behind the Elder's place climb almost all the way. I'm too old to try. You're… very floaty.",
        ], after: (fl) => { fl.heardHint = true; } },
  },
  {
    id: 'elder', name: 'The Wetland Elder', look: 'elder', x: 11, z: 1.5, facing: -1.9,
    talk: (f) => stonesRung(f) === 3
      ? { lines: [
          'The stones have not spoken to each other since before my grandmother.',
          'You woke something. Walk carefully on that road. Not everything it leads to wants to be found.',
        ] }
      : f.hasReed
        ? { lines: ['So the tower let you up. The ospreys do not answer just anyone.', 'Hm. Maybe you are listening after all.'] }
        : { lines: [
            'Your people come asking what the water took from them.',
            'The water took nothing. It is still here. So are we.',
          ] },
  },
  {
    id: 'engineer', name: 'The Goblin Engineer', look: 'engineer', x: -5.5, z: -11.5, facing: 0.3,
    talk: (f) => f.causewayRisen
      ? { lines: ["Did you see that? Stone on stone, no hands, no gears I could find. I need to know how it works. I NEED to."] }
      : { lines: [
          'This wheel still turns, you know. Everyone wants me to turn it a different way.',
          "There are three calling stones out on the fen. Ring all three and something old shifts, or so the scratchings say.",
          "Can't reach them on foot. Can't reach them by boat, the mist eats you. You'd need wings.",
        ] },
  },
  {
    id: 'keeper', name: 'Sluice-keeper', look: 'keeper', x: -1.5, z: -27, facing: 0,
    talk: () => ({
      lines: [
        'Mire-things are coming up the channel again, and the field families want the gate open by nightfall.',
        "Whoever holds the sluice decides who crosses dry. Will you help hold it?",
      ],
      choices: [{ label: 'Defend the sluice (start a match)', action: 'match' }, { label: 'Not yet', action: 'none' }],
    }),
  },
];

/** What you read on things that aren't people. */
export const SIGNS = {
  reed: [
    'Whistle reed, growing out of the cracks in the old tower. You pluck a stem.',
    'The stone at your feet is carved with four notches, set at different heights. A song, maybe.',
  ],
  carving: [
    'A carving, half-eaten by moss. It shows the sluice and the wood around it, and people of many shapes on its banks.',
    'Whether the sluice gates are drawn open or shut has worn away completely.',
  ],
  stonesDone: 'The three stones ring together. Somewhere to the west, water churns.',
};
