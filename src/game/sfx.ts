/**
 * Lightweight synthesized Web Audio feedback (zero dependencies, presentation-only).
 * Lazily unlocks on user interaction and stays silent if audio is unavailable.
 */

let ctx: AudioContext | null = null;

function audio(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!ctx) {
    try { ctx = new Ctor(); } catch { return null; }
  }
  if (ctx.state === 'suspended') {
    ctx.resume().catch(() => {});
  }
  return ctx.state === 'running' ? ctx : null;
}

function tone(
  ac: AudioContext,
  type: OscillatorType,
  startFreq: number,
  endFreq: number,
  duration: number,
  gainPeak: number,
  delay = 0,
) {
  const now = ac.currentTime + delay;
  const osc = ac.createOscillator();
  const gain = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(startFreq, now);
  osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + duration);
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.linearRampToValueAtTime(gainPeak, now + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
  osc.connect(gain);
  gain.connect(ac.destination);
  osc.start(now);
  osc.stop(now + duration + 0.02);
}

function noiseBurst(ac: AudioContext, duration: number, highpassHz: number, gainPeak: number, delay = 0) {
  const sampleCount = Math.max(1, Math.floor(ac.sampleRate * duration));
  const buffer = ac.createBuffer(1, sampleCount, ac.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < sampleCount; i++) data[i] = Math.random() * 2 - 1;
  const src = ac.createBufferSource();
  src.buffer = buffer;
  const filter = ac.createBiquadFilter();
  filter.type = 'highpass';
  filter.frequency.value = highpassHz;
  const gain = ac.createGain();
  const now = ac.currentTime + delay;
  gain.gain.setValueAtTime(gainPeak, now);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
  src.connect(filter);
  filter.connect(gain);
  gain.connect(ac.destination);
  src.start(now);
  src.stop(now + duration + 0.02);
}

/** Unlock the Web Audio context from a user gesture so combat SFX play immediately. */
export function unlockSfx() {
  audio();
}

/** Crisp blade slash + punchy hit when an embodied avatar strikes an enemy troop. */
export function playAvatarStrike(killed: boolean) {
  const ac = audio();
  if (!ac) return;
  noiseBurst(ac, 0.09, 1400, 0.14);
  tone(ac, 'triangle', 420, 120, 0.11, 0.18);
  tone(ac, 'sawtooth', 780, 260, 0.07, 0.08);
  if (killed) {
    tone(ac, 'sine', 520, 880, 0.12, 0.12, 0.05);
  }
}

/** Fiery whoosh + crackle when igniting an enemy wooden tower. */
export function playAvatarIgnite() {
  const ac = audio();
  if (!ac) return;
  noiseBurst(ac, 0.22, 600, 0.16);
  tone(ac, 'sawtooth', 190, 480, 0.18, 0.12);
  tone(ac, 'triangle', 320, 160, 0.22, 0.09, 0.05);
}

/** Descending chime when your embodied avatar falls. */
export function playAvatarDeath() {
  const ac = audio();
  if (!ac) return;
  tone(ac, 'triangle', 340, 140, 0.24, 0.16);
  tone(ac, 'sine', 220, 95, 0.3, 0.12, 0.1);
}

/** Rising chime when your avatar respawns at your castle. */
export function playAvatarRespawn() {
  const ac = audio();
  if (!ac) return;
  tone(ac, 'triangle', 330, 495, 0.16, 0.12);
  tone(ac, 'sine', 495, 660, 0.2, 0.12, 0.09);
}

/** Subtle dull click when striking/igniting out of range or on cooldown. */
export function playActionTick() {
  const ac = audio();
  if (!ac) return;
  tone(ac, 'sine', 170, 110, 0.06, 0.08);
}

/** Roaring AoE fire blast for Wisp's Wildfire Surge. */
export function playWildfire() {
  const ac = audio();
  if (!ac) return;
  noiseBurst(ac, 0.42, 420, 0.22);
  tone(ac, 'sawtooth', 160, 520, 0.22, 0.16);
  tone(ac, 'triangle', 380, 110, 0.36, 0.16, 0.06);
}

/** Deep earth-shaking slam for Mire's Mire Quake. */
export function playQuake() {
  const ac = audio();
  if (!ac) return;
  noiseBurst(ac, 0.35, 180, 0.2);
  tone(ac, 'triangle', 140, 42, 0.4, 0.24);
  tone(ac, 'sine', 95, 36, 0.45, 0.2, 0.04);
}

/** Crackling warning chime when a firestorm ember strikes a wooden tower. */
export function playFireWarning() {
  const ac = audio();
  if (!ac) return;
  noiseBurst(ac, 0.16, 1200, 0.12);
  tone(ac, 'triangle', 580, 440, 0.14, 0.12);
  tone(ac, 'triangle', 440, 620, 0.16, 0.1, 0.11);
}

/** Cool steam hiss + chime when a walking spirit extinguishes a fire. */
export function playExtinguish() {
  const ac = audio();
  if (!ac) return;
  noiseBurst(ac, 0.24, 2200, 0.14);
  tone(ac, 'sine', 420, 660, 0.16, 0.1, 0.04);
}

/** Crisp double-chime + tap when repairing a friendly building. */
export function playRepair() {
  const ac = audio();
  if (!ac) return;
  tone(ac, 'triangle', 440, 660, 0.1, 0.12);
  tone(ac, 'sine', 660, 880, 0.14, 0.11, 0.07);
}

/** Deep slam + triumphant chime when planting your home castle. */
export function playBasePlaced() {
  const ac = audio();
  if (!ac) return;
  noiseBurst(ac, 0.2, 260, 0.16);
  tone(ac, 'triangle', 160, 75, 0.22, 0.2);
  tone(ac, 'triangle', 330, 495, 0.18, 0.13, 0.06);
  tone(ac, 'sine', 495, 660, 0.22, 0.12, 0.14);
}

/** Dramatic rushing dive whoosh + thump when dropping into first-person embodiment. */
export function playEmbodyEnter() {
  const ac = audio();
  if (!ac) return;
  noiseBurst(ac, 0.38, 700, 0.14);
  tone(ac, 'sine', 520, 110, 0.34, 0.16);
  tone(ac, 'triangle', 140, 65, 0.18, 0.18, 0.24);
}

/** Crisp upward spirit-ascension whoosh when launching back out to overhead view. */
export function playEmbodyExit() {
  const ac = audio();
  if (!ac) return;
  noiseBurst(ac, 0.26, 1400, 0.1);
  tone(ac, 'sine', 180, 560, 0.28, 0.12);
}

/** Low rushing swell warning that riverbanks are about to flood. */
export function playFloodWarn() {
  const ac = audio();
  if (!ac) return;
  noiseBurst(ac, 0.36, 480, 0.13);
  tone(ac, 'sine', 240, 340, 0.28, 0.11);
  tone(ac, 'triangle', 170, 220, 0.32, 0.09, 0.08);
}

/** Deep rushing surge when high-tide floodwaters submerge riverbanks. */
export function playFloodSurge() {
  const ac = audio();
  if (!ac) return;
  noiseBurst(ac, 0.55, 320, 0.18);
  tone(ac, 'sine', 150, 75, 0.42, 0.16);
  tone(ac, 'triangle', 260, 120, 0.36, 0.1, 0.05);
}
