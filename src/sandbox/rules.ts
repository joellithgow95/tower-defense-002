/**
 * Pure rules for the overworld sandbox: no Three.js, no DOM, so tests can run them.
 * The sandbox is a prototype outside the match, so unlike `src/core/` it uses ordinary
 * floating-point numbers and real time.
 */

/** Something the player can stand on or bump into. Heights are the top surface. */
export type Solid =
  | { kind: 'cyl'; x: number; z: number; r: number; top: number }
  | { kind: 'box'; x: number; z: number; hw: number; hd: number; top: number };

/** How far up the player steps without jumping, like a kerb or a boardwalk edge. */
export const STEP_UP = 0.5;
/** The player's body radius for bumping into things. */
export const BODY_RADIUS = 0.35;
/** Ground below this is deep water: the player sinks and is put back on the bank. */
export const DEEP_WATER = -0.45;

export function inside(s: Solid, x: number, z: number, pad = 0) {
  if (s.kind === 'cyl') return (x - s.x) ** 2 + (z - s.z) ** 2 <= (s.r + pad) ** 2;
  return Math.abs(x - s.x) <= s.hw + pad && Math.abs(z - s.z) <= s.hd + pad;
}

/**
 * The highest surface under (x, z) that the feet at `feetY` could be standing on:
 * the ground, or a solid whose top is no more than a step above the feet.
 * Returns the height and the solid, if it was one.
 */
export function surfaceBelow(solids: readonly Solid[], ground: number, x: number, z: number, feetY: number) {
  let height = ground;
  let on: Solid | null = null;
  for (const s of solids) {
    if (s.top > height && s.top <= feetY + STEP_UP && inside(s, x, z)) {
      height = s.top;
      on = s;
    }
  }
  return { height, on };
}

/**
 * Pushes the body out of any solid that stands taller than a step above the feet.
 * Returns the corrected position.
 */
export function pushOut(solids: readonly Solid[], x: number, z: number, feetY: number) {
  for (const s of solids) {
    if (s.top <= feetY + STEP_UP) continue;
    if (s.kind === 'cyl') {
      const dx = x - s.x, dz = z - s.z;
      const d = Math.hypot(dx, dz);
      const min = s.r + BODY_RADIUS;
      if (d < min && d > 1e-6) { x = s.x + (dx / d) * min; z = s.z + (dz / d) * min; }
    } else {
      const ox = s.hw + BODY_RADIUS - Math.abs(x - s.x);
      const oz = s.hd + BODY_RADIUS - Math.abs(z - s.z);
      if (ox > 0 && oz > 0) {
        if (ox < oz) x += Math.sign(x - s.x || 1) * ox;
        else z += Math.sign(z - s.z || 1) * oz;
      }
    }
  }
  return { x, z };
}

/** The three notes of the whistle reed. */
export type Note = 'low' | 'mid' | 'high';

/** The calling song carved on the stone at the top of the old tower. */
export const OSPREY_SONG: readonly Note[] = ['mid', 'high', 'low', 'high'];

/** Whether the notes played so far are on their way to the song, wrong, or the whole song. */
export function songProgress(played: readonly Note[], song: readonly Note[] = OSPREY_SONG): 'wrong' | 'partial' | 'done' {
  for (let i = 0; i < played.length; i++) if (played[i] !== song[i]) return 'wrong';
  return played.length >= song.length ? 'done' : 'partial';
}

type Vec = { x: number; y: number; z: number };

/**
 * How close a straight flight from `from` along the unit vector `dir` passes to `target`,
 * and how far along the flight that happens. Used for the osprey's aim assist and hits.
 */
export function closestApproach(from: Vec, dir: Vec, target: Vec) {
  const tx = target.x - from.x, ty = target.y - from.y, tz = target.z - from.z;
  const along = Math.max(0, tx * dir.x + ty * dir.y + tz * dir.z);
  const px = from.x + dir.x * along - target.x;
  const py = from.y + dir.y * along - target.y;
  const pz = from.z + dir.z * along - target.z;
  return { distance: Math.hypot(px, py, pz), along };
}

/** The story flags: what the player has done in the sandbox so far. */
export type Flags = {
  /** Has set foot in the ruins of Lythgoe. */
  sawLythgoe: boolean;
  /** Has talked to the net-mender, who lives in the ruins. */
  metMender: boolean;
  /** Has stood near the old mechanism while it hummed. */
  heardMechanism: boolean;
  /** Has called the osprey from the top of the tower. */
  calledOsprey: boolean;
};

export const newFlags = (): Flags => ({ sawLythgoe: false, metMender: false, heardMechanism: false, calledOsprey: false });
