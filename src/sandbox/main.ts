/**
 * The overworld sandbox: walk around the village between matches, talk to people,
 * climb to the osprey tower, call the osprey with the whistle reed and launch it at the calling stones.
 *
 * Run `npm run dev` and open /sandbox.html.
 */
import * as THREE from 'three';
import { PLAYER_COLORS, spiritModel } from '../game/models';
import { createInput } from './input';
import { PEOPLE, SIGNS, type Choice, type Person, type Talk } from './people';
import { closestApproach, DEEP_WATER, newFlags, OSPREY_SONG, pushOut, songProgress, stonesRung, surfaceBelow, type Note, type Solid } from './rules';
import { sound, unlockAudio } from './sound';
import { buildWorld, CARVING_SPOT, groundHeight, ospreyModel, personModel, REED_SPOT, START, STONES } from './world';

// ---------- feel: tweak these ----------
const WALK_SPEED = 6.2;
const GRAVITY = 28;
const JUMP_SPEED = 10;
const COYOTE = 0.12;       // seconds you can still jump after walking off an edge
const JUMP_BUFFER = 0.12;  // seconds a jump press is remembered before landing
const TALK_RANGE = 2.4;
const OSPREY_SPEED = 26;
const OSPREY_FLIGHT = 3.4; // seconds before the osprey turns back
const AIM_ASSIST = 2.2;    // how close the aim line must pass a stone to lock on

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------- setup ----------
const canvas = $<HTMLCanvasElement>('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
renderer.shadowMap.enabled = true;
const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 400);
const resize = () => {
  renderer.setSize(innerWidth, innerHeight, false);
  camera.aspect = innerWidth / innerHeight;
  camera.fov = camera.aspect < 0.8 ? 72 : 60;
  camera.updateProjectionMatrix();
};
addEventListener('resize', resize);
resize();

const world = buildWorld();
const { scene } = world;
const flags = newFlags();
let songKnown = false;

const showTouch = () => { $('touch').hidden = false; };
const input = createInput(canvas, showTouch);
if (matchMedia('(pointer: coarse)').matches) { input.touch = true; showTouch(); }

// ---------- the player: your Wisp ----------
const player = {
  pos: START.clone(),
  vel: new THREE.Vector3(),
  grounded: false,
  on: null as Solid | null,
  coyote: 0,
  jumpBuffer: 0,
  safe: START.clone(),
  heading: 0,
};
const avatar = new THREE.Group();
const wisp = spiritModel('wisp', 'walk', 0);
wisp.scale.setScalar(1.6);
avatar.add(wisp);
const glow = new THREE.PointLight(PLAYER_COLORS[0], 6, 7, 1.2);
glow.position.y = 0.8;
avatar.add(glow);
scene.add(avatar);

// ---------- people ----------
type Npc = { person: Person; model: THREE.Group; visits: number; marker: THREE.Mesh };
const markerMat = new THREE.MeshBasicMaterial({ color: 0xffd166 });
const npcs: Npc[] = PEOPLE.map((person) => {
  const model = personModel(person.look);
  model.position.set(person.x, groundHeight(person.x, person.z), person.z);
  model.rotation.y = person.facing;
  scene.add(model);
  world.solids.push({ kind: 'cyl', x: person.x, z: person.z, r: 0.4, top: 3 });
  const marker = new THREE.Mesh(new THREE.OctahedronGeometry(0.14, 0), markerMat);
  marker.position.set(person.x, model.position.y + 2.3, person.z);
  scene.add(marker);
  return { person, model, visits: 0, marker };
});

// ---------- the osprey ----------
const osprey = ospreyModel();
osprey.group.scale.setScalar(1.25);
osprey.group.visible = false;
scene.add(osprey.group);
type BirdState = 'away' | 'arriving' | 'perched' | 'flying' | 'returning' | 'leaving';
const bird = {
  state: 'away' as BirdState,
  t: 0,
  from: new THREE.Vector3(),
  ctrl: new THREE.Vector3(),
  dir: new THREE.Vector3(),
  hit: false,
};

// ---------- modes ----------
type Mode = 'intro' | 'walk' | 'talk' | 'song' | 'aim';
let mode: Mode = 'intro';
const cam = { yaw: Math.PI * 0.1, pitch: 0.38, dist: 7.5, lastManual: -10, pos: new THREE.Vector3(), aimYaw: 0, aimPitch: 0.15 };

// ---------- HUD helpers ----------
let toastTimer = 0;
function toast(text: string, seconds = 3.2) {
  const el = $('toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove('show'), seconds * 1000);
}
function updateQuest() {
  $('quest').hidden = !flags.hasReed;
  $('stone-pips').textContent = flags.stones.map((s) => (s ? '●' : '○')).join(' ');
}
$('help-toggle').addEventListener('click', () => {
  const help = $('help');
  help.hidden = !help.hidden;
  $('help-toggle').setAttribute('aria-expanded', String(!help.hidden));
});

// ---------- dialogue ----------
const talk = { name: '', lines: [] as string[], i: 0, shown: 0, choices: [] as Choice[], sel: 0, after: null as Talk['after'] | null, npc: null as Npc | null, then: null as (() => void) | null };
function openTalk(name: string, t: Talk, npc: Npc | null = null, then: (() => void) | null = null) {
  mode = 'talk';
  document.body.classList.add('talking');
  Object.assign(talk, { name, lines: t.lines, i: 0, shown: 0, choices: t.choices ?? [], sel: 0, after: t.after ?? null, npc, then });
  $('dialogue').hidden = false;
  $('speaker').textContent = name;
  renderChoices();
}
function renderChoices() {
  const nav = $('choices');
  nav.innerHTML = '';
  const last = talk.i === talk.lines.length - 1 && talk.shown >= talk.lines[talk.i].length;
  if (!last) return;
  talk.choices.forEach((c, i) => {
    const b = document.createElement('button');
    b.textContent = c.label;
    b.classList.toggle('sel', i === talk.sel);
    b.addEventListener('pointerdown', (e) => { e.stopPropagation(); talk.sel = i; finishTalk(); });
    nav.appendChild(b);
  });
}
function advanceTalk() {
  const line = talk.lines[talk.i];
  if (talk.shown < line.length) { talk.shown = line.length; renderChoices(); return; }
  if (talk.i < talk.lines.length - 1) { talk.i++; talk.shown = 0; sound.blip(); renderChoices(); return; }
  finishTalk();
}
function finishTalk() {
  const choice = talk.choices[talk.sel];
  $('dialogue').hidden = true;
  document.body.classList.remove('talking');
  mode = 'walk';
  talk.after?.(flags);
  if (talk.npc) talk.npc.visits++;
  if (choice?.action === 'match') startMatch();
  talk.then?.();
}
$('dialogue').addEventListener('pointerdown', () => { if (mode === 'talk') advanceTalk(); });

function startMatch() {
  const url = document.body.dataset.matchUrl;
  if (url) location.href = url;
  else toast('This is where the overworld would hand off to a Drowned Woods match.', 4);
}

// ---------- the whistle reed song ----------
const notchEls = OSPREY_SONG.map((n) => {
  const s = document.createElement('span');
  s.className = n;
  $('notches').appendChild(s);
  return s;
});
const song = { played: [] as Note[], auto: -1, autoT: 0 };
function openSong(auto: boolean) {
  mode = 'song';
  document.body.classList.add('singing');
  song.played = [];
  song.auto = auto ? 0 : -1;
  song.autoT = 0.3;
  notchEls.forEach((el) => el.classList.remove('hit'));
  $('song-hint').textContent = auto ? 'You play the osprey song…' : 'Play the notches on the reed, left to right.';
  $('song').hidden = false;
}
function closeSong() {
  $('song').hidden = true;
  document.body.classList.remove('singing');
  mode = 'walk';
}
function playNote(n: Note) {
  sound.note(n);
  song.played.push(n);
  const p = songProgress(song.played);
  if (p === 'wrong') {
    sound.wrong();
    const el = $('song');
    el.classList.remove('shake'); void el.offsetWidth; el.classList.add('shake');
    song.played = [];
    setTimeout(() => notchEls.forEach((e) => e.classList.remove('hit')), 250);
    notchEls[0].classList.add('hit');
    setTimeout(() => notchEls[0].classList.remove('hit'), 200);
    return;
  }
  notchEls[song.played.length - 1].classList.add('hit');
  if (p === 'done') {
    songKnown = true;
    setTimeout(() => { closeSong(); callOsprey(); }, 500);
  }
}

// ---------- osprey behaviour ----------
const arm = new THREE.Vector3();
function armPosition(out: THREE.Vector3) {
  const right = new THREE.Vector3(Math.cos(cam.yaw), 0, -Math.sin(cam.yaw));
  // The osprey sits on your left so it doesn't block the over-the-right-shoulder aim.
  return out.copy(player.pos).addScaledVector(right, -0.55).add(new THREE.Vector3(0, 1.3, 0));
}
function callOsprey() {
  sound.cry();
  bird.state = 'arriving';
  bird.t = 0;
  bird.from.copy(player.pos).add(new THREE.Vector3(-35, 26, -25));
  osprey.group.visible = true;
  toast('An osprey answers the song.');
}
let aimTipShown = false;
function enterAim() {
  mode = 'aim';
  document.body.classList.add('aiming');
  cam.aimYaw = cam.yaw;
  cam.aimPitch = 0.12;
  $('reticle').hidden = false;
  $('btn-launch').hidden = false;
  $('btn-cancel').hidden = false;
  $('btn-jump').hidden = true;
  $('btn-act').hidden = true;
  if (!aimTipShown) toast(input.touch ? 'Drag to aim, then Launch. ✕ sends it home.' : 'Drag to aim. Click, F or Space to launch. Esc sends it home.', 4);
  aimTipShown = true;
}
function exitAim() {
  document.body.classList.remove('aiming');
  $('reticle').hidden = true;
  $('btn-launch').hidden = true;
  $('btn-cancel').hidden = true;
  $('btn-jump').hidden = false;
  $('btn-act').hidden = false;
  if (mode === 'aim') mode = 'walk';
  cam.yaw = cam.aimYaw;
}
function aimDirection(out: THREE.Vector3) {
  const cp = Math.cos(cam.aimPitch);
  return out.set(-Math.sin(cam.aimYaw) * cp, Math.sin(cam.aimPitch), -Math.cos(cam.aimYaw) * cp);
}
/** The calling stone the aim line passes near, if any. */
function lockedStone() {
  const dir = aimDirection(new THREE.Vector3());
  let best = -1, bestD = AIM_ASSIST;
  STONES.forEach((s, i) => {
    if (flags.stones[i]) return;
    const { distance, along } = closestApproach(camera.position, dir, s);
    if (along > 3 && along < OSPREY_SPEED * OSPREY_FLIGHT + 6 && distance < bestD) { bestD = distance; best = i; }
  });
  return best;
}
function launch() {
  const target = lockedStone();
  armPosition(arm);
  if (target >= 0) bird.dir.copy(STONES[target]).sub(arm).normalize();
  else {
    const aimPoint = camera.position.clone().addScaledVector(aimDirection(new THREE.Vector3()), 60);
    bird.dir.copy(aimPoint).sub(arm).normalize();
  }
  bird.state = 'flying';
  bird.t = 0;
  bird.hit = false;
  osprey.group.position.copy(arm);
  sound.whoosh();
  $('reticle').hidden = true;
  $('btn-launch').hidden = true;
}
function ringStone(i: number, t: number) {
  flags.stones[i] = true;
  world.stones[i].rungAt = t;
  sound.ring();
  updateQuest();
  const rung = stonesRung(flags);
  if (rung < 3) toast(`A calling stone rings out. (${rung}/3)`);
  else {
    toast(SIGNS.stonesDone, 5);
    setTimeout(() => { sound.rumble(); flags.causewayRisen = true; world.causeway.rise = 0.0001; }, 1200);
  }
}

function updateBird(t: number, dt: number) {
  if (bird.state === 'away') return;
  const g = osprey.group;
  bird.t += dt;
  const flap = (speed: number, amp: number) => osprey.wings.forEach((w, i) => { w.rotation.z = (i ? -1 : 1) * Math.sin(t * speed) * amp; });
  armPosition(arm);
  if (bird.state === 'arriving' || bird.state === 'returning') {
    const dur = bird.state === 'arriving' ? 2.6 : 1.6;
    const k = Math.min(1, bird.t / dur);
    const ctrl = bird.ctrl.copy(arm).add(new THREE.Vector3(0, 6, 0));
    const a = new THREE.Vector3().lerpVectors(bird.from, ctrl, k), b = new THREE.Vector3().lerpVectors(ctrl, arm, k);
    const next = a.lerp(b, k);
    const look = next.clone().add(next.clone().sub(g.position));
    g.position.copy(next);
    if (k < 0.98) g.lookAt(look);
    flap(k > 0.85 ? 22 : 9, k > 0.85 ? 1.1 : 0.6);
    if (k >= 1) {
      bird.state = 'perched';
      if (mode === 'walk' || mode === 'aim') enterAim();
    }
  } else if (bird.state === 'perched') {
    g.position.copy(arm);
    g.rotation.set(0, cam.aimYaw + Math.PI, 0);
    osprey.wings.forEach((w, i) => { w.rotation.z = (i ? -1 : 1) * (1.2 + Math.sin(t * 2) * 0.05); });
  } else if (bird.state === 'flying') {
    g.position.addScaledVector(bird.dir, OSPREY_SPEED * dt);
    g.lookAt(g.position.clone().add(bird.dir));
    flap(14, 0.5);
    for (const [i, s] of STONES.entries()) {
      if (!flags.stones[i] && g.position.distanceTo(s) < 1.8) { ringStone(i, t); bird.hit = true; }
    }
    const below = g.position.y < groundHeight(g.position.x, g.position.z) + 0.3 || g.position.y < 0.2;
    if (bird.hit || below || bird.t > OSPREY_FLIGHT) {
      if (below) sound.splash();
      bird.state = 'returning';
      bird.t = 0;
      bird.from.copy(g.position).add(new THREE.Vector3(0, 2, 0));
    }
  } else if (bird.state === 'leaving') {
    g.position.add(new THREE.Vector3(-0.6, 0.5, -0.4).multiplyScalar(OSPREY_SPEED * dt));
    g.lookAt(g.position.clone().add(new THREE.Vector3(-0.6, 0.5, -0.4)));
    flap(10, 0.7);
    if (bird.t > 2.5) { bird.state = 'away'; g.visible = false; }
  }
}

// ---------- what's nearby ----------
type Target = { label: string; run: () => void; at: THREE.Vector3 };
function nearbyTarget(): Target | null {
  const p = player.pos;
  let best: Target | null = null, bestD = TALK_RANGE;
  for (const n of npcs) {
    const d = Math.hypot(n.person.x - p.x, n.person.z - p.z);
    if (d < bestD && Math.abs(n.model.position.y - p.y) < 2) {
      bestD = d;
      best = { label: `Talk to ${n.person.name}`, at: n.model.position, run: () => {
        n.model.rotation.y = Math.atan2(p.x - n.person.x, p.z - n.person.z);
        openTalk(n.person.name, n.person.talk(flags, n.visits), n, () => { n.model.rotation.y = n.person.facing; });
      } };
    }
  }
  if (p.distanceTo(REED_SPOT) < 2) best = {
    label: flags.hasReed ? 'Look at the carving' : 'Pluck the whistle reed', at: REED_SPOT,
    run: () => {
      if (!flags.hasReed) {
        flags.hasReed = true;
        updateQuest();
        $('btn-reed').hidden = false;
        openTalk('Whistle reed', { lines: SIGNS.reed }, null, () => openSong(false));
      } else openSong(false);
    },
  };
  if (flags.causewayRisen && p.distanceTo(CARVING_SPOT) < 2.8) best = {
    label: 'Read the carving', at: CARVING_SPOT,
    run: () => { flags.readCarving = true; openTalk('Old carving', { lines: SIGNS.carving }); },
  };
  return best;
}

// ---------- player movement ----------
const tmp = new THREE.Vector3();
function movePlayer(dt: number, t: number) {
  // Ride whatever you're standing on.
  for (const m of world.movers) if (player.on === m.solid) player.pos.z += m.dz;

  const canMove = mode === 'walk';
  const mx = canMove ? input.move.x : 0, my = canMove ? input.move.y : 0;
  const fwd = tmp.set(-Math.sin(cam.yaw), 0, -Math.cos(cam.yaw));
  const right = new THREE.Vector3(Math.cos(cam.yaw), 0, -Math.sin(cam.yaw));
  const want = fwd.multiplyScalar(my).addScaledVector(right, mx).multiplyScalar(WALK_SPEED);
  const accel = player.grounded ? 16 : 6;
  const k = 1 - Math.exp(-accel * dt);
  player.vel.x += (want.x - player.vel.x) * k;
  player.vel.z += (want.z - player.vel.z) * k;
  if (Math.hypot(mx, my) > 0.1) player.heading = Math.atan2(want.x, want.z);

  // Jumping, with a little forgiveness either side of the edge.
  if (canMove && input.pressed('jump')) player.jumpBuffer = JUMP_BUFFER;
  player.jumpBuffer -= dt;
  player.coyote = player.grounded ? COYOTE : player.coyote - dt;
  if (player.jumpBuffer > 0 && player.coyote > 0) {
    player.vel.y = JUMP_SPEED;
    player.jumpBuffer = player.coyote = 0;
    player.grounded = false;
    sound.jump();
  }
  player.vel.y -= GRAVITY * dt;

  const was = player.grounded;
  const moved = pushOut(world.solids, player.pos.x + player.vel.x * dt, player.pos.z + player.vel.z * dt, player.pos.y);
  player.pos.x = moved.x; player.pos.z = moved.z;
  const ground = groundHeight(moved.x, moved.z);
  const { height, on } = surfaceBelow(world.solids, ground, moved.x, moved.z, player.pos.y);
  const nextY = player.pos.y + player.vel.y * dt;
  if (player.vel.y <= 0 && (nextY <= height || (was && player.pos.y - height < 0.3))) {
    player.pos.y = height;
    player.vel.y = 0;
    player.grounded = true;
    player.on = on;
  } else {
    player.pos.y = nextY;
    player.grounded = false;
    player.on = null;
  }

  // Deep water: sink, then wash back up on the last safe footing.
  if (player.pos.y < -0.6 || (player.grounded && height < DEEP_WATER)) {
    sound.splash();
    $('fade').classList.add('on');
    setTimeout(() => $('fade').classList.remove('on'), 350);
    player.pos.copy(player.safe);
    player.vel.set(0, 0, 0);
    if (!respawnedOnce) { toast('The dark water swallows your light and spits you back out.'); respawnedOnce = true; }
  } else if (player.grounded && height >= -0.3 && !world.movers.some((m) => m.solid === player.on)) {
    player.safe.copy(player.pos);
  }

  avatar.position.copy(player.pos);
  avatar.position.y += Math.sin(t * 3) * 0.05 + 0.05;
  const turn = mode === 'aim' ? cam.aimYaw + Math.PI : player.heading;
  avatar.rotation.y += Math.atan2(Math.sin(turn - avatar.rotation.y), Math.cos(turn - avatar.rotation.y)) * Math.min(1, dt * 12);
}
let respawnedOnce = false;

// ---------- camera ----------
const lookAt = new THREE.Vector3();
function moveCamera(dt: number, t: number) {
  const look = input.takeLook();
  const k = 1 - Math.exp(-10 * dt);
  if (mode === 'aim' && bird.state === 'perched') {
    cam.aimYaw += look.yaw * 0.7;
    cam.aimPitch = THREE.MathUtils.clamp(cam.aimPitch + look.pitch * 0.7, -0.55, 0.8);
  }
  if (bird.state === 'flying') {
    const target = osprey.group.position.clone().addScaledVector(bird.dir, -4.5).add(new THREE.Vector3(0, 1.3, 0));
    camera.position.lerp(target, 1 - Math.exp(-6 * dt));
    camera.lookAt(osprey.group.position);
    return;
  }
  if (mode === 'aim' || bird.state === 'returning') {
    const dir = aimDirection(new THREE.Vector3());
    const right = new THREE.Vector3(Math.cos(cam.aimYaw), 0, -Math.sin(cam.aimYaw));
    const target = player.pos.clone().add(new THREE.Vector3(0, 2.1, 0)).addScaledVector(right, camera.aspect < 0.8 ? 0.7 : 1.5).addScaledVector(dir, camera.aspect < 0.8 ? -4 : -3.4); // narrower shoulder offset on a tall phone screen
    camera.position.lerp(target, bird.state === 'returning' ? 1 - Math.exp(-4 * dt) : k);
    camera.lookAt(camera.position.clone().addScaledVector(dir, 10));
    $('reticle').classList.toggle('locked', bird.state === 'perched' && lockedStone() >= 0);
    return;
  }
  if (look.yaw || look.pitch) cam.lastManual = t;
  cam.yaw += look.yaw;
  cam.pitch = THREE.MathUtils.clamp(cam.pitch + look.pitch, 0.05, 1.15);
  // Gentle follow: the camera leans round as you walk sideways.
  if (mode === 'walk' && t - cam.lastManual > 0.6) cam.yaw -= input.move.x * 0.9 * dt;
  const cp = Math.cos(cam.pitch);
  const focus = lookAt.copy(player.pos).add(new THREE.Vector3(0, 1.2, 0));
  const target = focus.clone().add(new THREE.Vector3(Math.sin(cam.yaw) * cp, Math.sin(cam.pitch), Math.cos(cam.yaw) * cp).multiplyScalar(cam.dist));
  target.y = Math.max(target.y, groundHeight(target.x, target.z) + 0.4, 0.4);
  camera.position.lerp(target, k);
  camera.lookAt(focus);
}

// ---------- main loop ----------
const clock = new THREE.Clock();
let elapsed = 0;
let prompt = '';
function frame() {
  const dt = Math.min(0.05, clock.getDelta());
  elapsed += dt;
  const t = elapsed;
  const modeBefore = mode;
  world.update(t, dt);
  if (world.causeway.rise > 0 && world.causeway.rise < 1) world.causeway.rise = Math.min(1, world.causeway.rise + dt / 4);

  if (mode === 'talk') {
    if (input.pressed('act') || input.pressed('jump')) advanceTalk();
    if (talk.choices.length && $('choices').childElementCount) {
      if (input.pressed('low') || input.pressed('high')) { talk.sel = (talk.sel + 1) % talk.choices.length; renderChoices(); }
    }
    const line = talk.lines[talk.i];
    if (talk.shown < line.length) {
      talk.shown = Math.min(line.length, talk.shown + dt * 70);
      if (talk.shown >= line.length) renderChoices();
    }
    $('line').textContent = line.slice(0, Math.floor(talk.shown));
    $('more').hidden = talk.shown < line.length || !!$('choices').childElementCount;
  } else if (mode === 'song') {
    if (song.auto >= 0) {
      song.autoT -= dt;
      if (song.autoT <= 0 && song.auto < OSPREY_SONG.length) { playNote(OSPREY_SONG[song.auto]); song.auto++; song.autoT = 0.32; }
    } else {
      for (const n of ['low', 'mid', 'high'] as const) if (input.pressed(n)) playNote(n);
    }
    if (input.pressed('cancel')) closeSong();
  } else if (mode === 'walk') {
    const target = nearbyTarget();
    const key = input.touch ? '' : '<kbd>E</kbd>';
    const text = target ? `${key}${target.label}` : '';
    if (text !== prompt) { $('prompt').innerHTML = text; prompt = text; }
    $('btn-act').style.opacity = target ? '1' : '0.45';
    if (target && input.pressed('act')) { $('prompt').innerHTML = prompt = ''; target.run(); }
    if (input.pressed('reed')) {
      if (!flags.hasReed) toast("You don't have anything to play.");
      else if (bird.state === 'away') openSong(songKnown);
      else if (bird.state === 'perched') enterAim();
    }
  } else if (mode === 'aim') {
    if (bird.state === 'perched' && (input.pressed('launch') || input.pressed('jump'))) launch();
    if (input.pressed('cancel') && bird.state === 'perched') {
      exitAim();
      bird.state = 'leaving';
      bird.t = 0;
      sound.cry();
    }
  }
  if (mode !== 'walk' && prompt) { $('prompt').innerHTML = prompt = ''; }
  // A press that closed a menu shouldn't also make you jump.
  if (mode !== modeBefore) input.endFrame();

  movePlayer(dt, t);
  updateBird(t, dt);
  moveCamera(dt, t);

  // People: bob the marker over anyone you haven't talked to yet.
  for (const n of npcs) {
    n.marker.visible = n.visits === 0;
    n.marker.position.y = n.model.position.y + 2.3 + Math.sin(t * 3 + n.person.x) * 0.08;
    n.marker.rotation.y = t * 2;
  }

  // Keep the sun's shadow box centred on the player.
  world.sun.position.copy(player.pos).add(new THREE.Vector3(20, 40, 15));
  world.sun.target.position.copy(player.pos);

  input.endFrame();
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

// ---------- start ----------
camera.position.set(START.x + 4, 4, START.z + 8);
$('begin').addEventListener('click', () => {
  unlockAudio();
  $('intro').hidden = true;
  mode = 'walk';
  toast(input.touch ? 'Walk with the stick. Drag the screen to look.' : 'WASD to walk, drag to look, E to talk.', 4);
});
updateQuest();
frame();

// Handy for playtesting from the browser console: `sandbox.flags`, `sandbox.teleport(x, y, z)`.
Object.assign(window, { sandbox: { flags, player, cam, bird, camera, teleport: (x: number, y: number, z: number) => player.pos.set(x, y, z), world } });
