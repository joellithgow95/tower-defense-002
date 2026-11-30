/** Tiny synthesised sounds, so the sandbox needs no audio files. */
import type { Note } from './rules';

let ctx: AudioContext | null = null;
const audio = () => {
  if (!ctx) ctx = new AudioContext();
  if (ctx.state === 'suspended') void ctx.resume();
  return ctx;
};
/** Browsers only allow sound after the player has pressed something. */
export const unlockAudio = () => { try { audio(); } catch { /* no audio, no problem */ } };

function tone(freq: number, dur: number, type: OscillatorType, gain: number, endFreq = freq, delay = 0) {
  try {
    const a = audio(), t = a.currentTime + delay;
    const o = a.createOscillator(), g = a.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    o.frequency.exponentialRampToValueAtTime(endFreq, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(a.destination);
    o.start(t);
    o.stop(t + dur + 0.05);
  } catch { /* ignore */ }
}

function noise(dur: number, gain: number, cutoff: number) {
  try {
    const a = audio(), t = a.currentTime;
    const buf = a.createBuffer(1, Math.ceil(a.sampleRate * dur), a.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
    const src = a.createBufferSource(), f = a.createBiquadFilter(), g = a.createGain();
    src.buffer = buf; f.type = 'lowpass'; f.frequency.value = cutoff; g.gain.value = gain;
    src.connect(f).connect(g).connect(a.destination);
    src.start(t);
  } catch { /* ignore */ }
}

const NOTE_FREQ: Record<Note, number> = { low: 523, mid: 659, high: 784 };

export const sound = {
  /** A breathy reed note. */
  note: (n: Note) => { tone(NOTE_FREQ[n], 0.45, 'triangle', 0.18); tone(NOTE_FREQ[n] * 2, 0.3, 'sine', 0.03); noise(0.25, 0.04, 2500); },
  wrong: () => tone(220, 0.35, 'sawtooth', 0.05, 160),
  cry: () => { tone(2500, 0.22, 'sine', 0.08, 1700); tone(2300, 0.3, 'sine', 0.07, 1500, 0.25); },
  whoosh: () => noise(0.5, 0.25, 900),
  ring: () => { for (const [f, g] of [[392, 0.12], [588, 0.06], [988, 0.04]] as const) tone(f, 2.4, 'sine', g); },
  splash: () => noise(0.4, 0.4, 700),
  rumble: () => { noise(3, 0.35, 160); tone(55, 3, 'sine', 0.15, 40); },
  blip: () => tone(880, 0.06, 'square', 0.02),
  hum: () => { tone(110, 2.5, 'sine', 0.12, 116); tone(165, 2.5, 'sine', 0.06, 172); },
  jump: () => tone(300, 0.12, 'sine', 0.04, 520),
};
