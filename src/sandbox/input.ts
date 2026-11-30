/**
 * Keyboard, mouse, touch and gamepad, merged into one set of controls.
 *
 * Keyboard: WASD / arrows walk, mouse drag turns the camera, Space jumps, E talks,
 * R plays the whistle reed, click or F launches the osprey, Esc cancels.
 * In the song: ← low, ↑ mid, → high (or 1 2 3).
 * Gamepad: left stick walks, right stick looks, A jumps, X talks, Y reed, RT launches, B cancels.
 */
import type { Note } from './rules';

export type Action = 'jump' | 'act' | 'reed' | 'launch' | 'cancel' | Note;

export type Input = {
  /** Walking direction, each axis -1..1. y is forward. */
  move: { x: number; y: number };
  /** Takes the camera turning since last frame, in radians. */
  takeLook: () => { yaw: number; pitch: number };
  /** Whether an action was pressed since last frame. Each press is used once. */
  pressed: (a: Action) => boolean;
  /** Call once per frame, after the game has read the input. */
  endFrame: () => void;
  press: (a: Action) => void;
  touch: boolean;
};

export function createInput(canvas: HTMLCanvasElement, onTouch: () => void): Input {
  const keys = new Set<string>();
  const presses = new Set<Action>();
  let lookYaw = 0, lookPitch = 0;
  const stick = { x: 0, y: 0 };
  const pad = { x: 0, y: 0 };
  let padPrev: boolean[] = [];
  const input: Input = {
    move: { x: 0, y: 0 },
    takeLook: () => { const l = { yaw: lookYaw, pitch: lookPitch }; lookYaw = lookPitch = 0; return l; },
    pressed: (a) => presses.has(a),
    endFrame: () => presses.clear(),
    press: (a) => presses.add(a),
    touch: false,
  };

  const keyAction: Record<string, Action> = {
    Space: 'jump', KeyE: 'act', Enter: 'act', KeyR: 'reed', KeyF: 'launch', Escape: 'cancel',
    ArrowLeft: 'low', ArrowUp: 'mid', ArrowRight: 'high', Digit1: 'low', Digit2: 'mid', Digit3: 'high',
  };
  addEventListener('keydown', (e) => {
    if (e.repeat) return;
    keys.add(e.code);
    const a = keyAction[e.code];
    if (a) presses.add(a);
    if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
  });
  addEventListener('keyup', (e) => keys.delete(e.code));
  addEventListener('blur', () => keys.clear());

  // Mouse or finger dragging on the canvas turns the camera. A mouse click without a drag launches.
  const drags = new Map<number, { x: number; y: number; moved: number }>();
  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch') { input.touch = true; onTouch(); }
    drags.set(e.pointerId, { x: e.clientX, y: e.clientY, moved: 0 });
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    const d = drags.get(e.pointerId);
    if (!d) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    d.x = e.clientX; d.y = e.clientY; d.moved += Math.abs(dx) + Math.abs(dy);
    const speed = e.pointerType === 'touch' ? 0.006 : 0.005;
    lookYaw -= dx * speed;
    lookPitch += dy * speed;
  });
  const end = (e: PointerEvent) => {
    const d = drags.get(e.pointerId);
    drags.delete(e.pointerId);
    if (d && d.moved < 6 && e.pointerType === 'mouse') presses.add('launch');
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);

  // The on-screen stick for touch.
  const zone = document.getElementById('stick')!;
  const knob = document.getElementById('knob')!;
  let stickId = -1, cx = 0, cy = 0;
  const R = 50;
  zone.addEventListener('pointerdown', (e) => {
    stickId = e.pointerId;
    const r = zone.getBoundingClientRect();
    cx = r.left + r.width / 2; cy = r.top + r.height / 2;
    zone.setPointerCapture(e.pointerId);
    moveStick(e);
  });
  const moveStick = (e: PointerEvent) => {
    if (e.pointerId !== stickId) return;
    let dx = e.clientX - cx, dy = e.clientY - cy;
    const d = Math.hypot(dx, dy);
    if (d > R) { dx *= R / d; dy *= R / d; }
    knob.style.transform = `translate(${dx}px, ${dy}px)`;
    stick.x = dx / R; stick.y = -dy / R;
  };
  zone.addEventListener('pointermove', moveStick);
  const stickEnd = (e: PointerEvent) => {
    if (e.pointerId !== stickId) return;
    stickId = -1; stick.x = stick.y = 0;
    knob.style.transform = '';
  };
  zone.addEventListener('pointerup', stickEnd);
  zone.addEventListener('pointercancel', stickEnd);

  // Buttons with data-action, on screen and in the song panel.
  for (const b of document.querySelectorAll<HTMLElement>('[data-action]')) {
    b.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); presses.add(b.dataset.action as Action); });
  }

  const pollPad = (dt: number) => {
    const gp = [...(navigator.getGamepads?.() ?? [])].find(Boolean);
    pad.x = pad.y = 0;
    if (!gp) return;
    const dz = (v: number) => (Math.abs(v) < 0.2 ? 0 : v);
    pad.x = dz(gp.axes[0] ?? 0); pad.y = -dz(gp.axes[1] ?? 0);
    lookYaw -= dz(gp.axes[2] ?? 0) * 2.6 * dt;
    lookPitch += dz(gp.axes[3] ?? 0) * 1.8 * dt;
    const now = gp.buttons.map((b) => b.pressed);
    const map: [number, Action][] = [[0, 'jump'], [2, 'act'], [3, 'reed'], [7, 'launch'], [5, 'launch'], [1, 'cancel'], [14, 'low'], [12, 'mid'], [15, 'high']];
    for (const [i, a] of map) if (now[i] && !padPrev[i]) presses.add(a);
    padPrev = now;
  };

  let last = performance.now();
  const tick = () => {
    const t = performance.now();
    pollPad(Math.min(0.05, (t - last) / 1000));
    last = t;
    const kx = Number(keys.has('KeyD') || keys.has('ArrowRight')) - Number(keys.has('KeyA') || keys.has('ArrowLeft'));
    const ky = Number(keys.has('KeyW') || keys.has('ArrowUp')) - Number(keys.has('KeyS') || keys.has('ArrowDown'));
    let x = kx + stick.x + pad.x, y = ky + stick.y + pad.y;
    const len = Math.hypot(x, y);
    if (len > 1) { x /= len; y /= len; }
    input.move.x = x; input.move.y = y;
    requestAnimationFrame(tick);
  };
  tick();
  return input;
}
