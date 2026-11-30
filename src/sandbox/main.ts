/**
 * The overworld sandbox: an opening scene at the edge of Old Lyth.
 * Wake on the lake shore, meet the settlers' camp, cross the broken causeway to the ruins of Lythgoe
 * and find the people who never left. Climb the drowned pillars to the broken tower, play the song
 * carved there, and launch the osprey once out over the lake.
 *
 * Run `npm run dev` and open /sandbox.html.
 */
import * as THREE from 'three';
import { PLAYER_COLORS } from '../game/models';
import { createInput } from './input';
import { PEOPLE, PLACES, SIGNS, type Choice, type Person, type Talk } from './people';
import { DEEP_WATER, inside, newFlags, OSPREY_SONG, pushOut, songProgress, surfaceBelow, type Note, type Solid } from './rules';
import { sound, unlockAudio } from './sound';
import { AREAS, buildWorld, groundHeight, ospreyModel, personModel, REED_SPOT, START, travelerModel, type Figure } from './world';

// ---------- feel: tweak these ----------
const WALK_SPEED = 6.2;
const GRAVITY = 28;
const JUMP_SPEED = 10;
const COYOTE = 0.12;       // seconds you can still jump after walking off an edge
const JUMP_BUFFER = 0.12;  // seconds a jump press is remembered before landing
const TALK_RANGE = 2.4;
const OSPREY_SPEED = 24;
const OSPREY_FLIGHT = 3.6; // seconds the camera rides behind the osprey
const WATCH_LEAVING = 2.2; // seconds the camera then watches it fly off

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
let sawReed = false;

const showTouch = () => { $('touch').hidden = false; };
const input = createInput(canvas, showTouch);
if (matchMedia('(pointer: coarse)').matches) { input.touch = true; showTouch(); }

// ---------- you: a traveller ----------
const player = {
  pos: START.clone(),
  vel: new THREE.Vector3(),
  grounded: false,
  on: null as Solid | null,
  coyote: 0,
  jumpBuffer: 0,
  safe: START.clone(),
  heading: 2.64, // looking out across the lake towards Lythgoe
  stride: 0,
};
const you = travelerModel(PLAYER_COLORS[0]);
const avatar = you.group;
const glow = new THREE.PointLight(PLAYER_COLORS[0], 4, 6, 1.3);
glow.position.set(0.4, 0.7, 0.2);
avatar.add(glow);
scene.add(avatar);

/** Swings arms and legs by how fast a figure is moving. */
function animateFigure(f: Figure, stride: number, speed: number, airborne = false) {
  const swing = airborne ? 0.5 : Math.sin(stride) * Math.min(1, speed / WALK_SPEED) * 0.7;
  f.legs.forEach((l, i) => { l.rotation.x = airborne ? (i ? -0.5 : 0.3) : (i ? swing : -swing); });
  f.arms.forEach((a, i) => { a.rotation.x = airborne ? -0.6 : (i ? -swing : swing) * 0.8; });
}

// ---------- people ----------
type Npc = { person: Person; fig: Figure; visits: number; marker: THREE.Mesh };
const markerMat = new THREE.MeshBasicMaterial({ color: 0xffd166 });
const npcs: Npc[] = PEOPLE.map((person) => {
  const fig = personModel(person.look);
  fig.group.position.set(person.x, groundHeight(person.x, person.z), person.z);
  fig.group.rotation.y = person.facing;
  scene.add(fig.group);
  world.solids.push({ kind: 'cyl', x: person.x, z: person.z, r: 0.4, top: 3 });
  const marker = new THREE.Mesh(new THREE.OctahedronGeometry(0.14, 0), markerMat);
  scene.add(marker);
  return { person, fig, visits: 0, marker };
});

// ---------- the osprey ----------
const osprey = ospreyModel();
osprey.group.scale.setScalar(1.25);
osprey.group.visible = false;
scene.add(osprey.group);
type BirdState = 'away' | 'arriving' | 'perched' | 'flying' | 'leaving';
const bird = { state: 'away' as BirdState, t: 0, from: new THREE.Vector3(), dir: new THREE.Vector3(), launched: false };

// ---------- modes ----------
type Mode = 'intro' | 'walk' | 'talk' | 'song' | 'aim' | 'watch';
let mode: Mode = 'intro';
const cam = { yaw: -0.5, pitch: 0.32, dist: 7, lastManual: -10, aimYaw: 0, aimPitch: 0.12 };

// ---------- HUD helpers ----------
let toastTimer = 0;
function toast(text: string, seconds = 3.4) {
  const el = $('toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove('show'), seconds * 1000);
}
let placeTimer = 0;
const seenPlaces = new Set<string>();
function placeCard(name: string) {
  const el = $('place');
  el.textContent = name;
  el.classList.add('show');
  clearTimeout(placeTimer);
  placeTimer = window.setTimeout(() => el.classList.remove('show'), 2800);
}
$('help-toggle').addEventListener('click', () => {
  const help = $('help');
  help.hidden = !help.hidden;
  $('help-toggle').setAttribute('aria-expanded', String(!help.hidden));
});

// ---------- dialogue ----------
const talk = { lines: [] as string[], i: 0, shown: 0, choices: [] as Choice[], sel: 0, after: null as Talk['after'] | null, npc: null as Npc | null, then: null as (() => void) | null };
function openTalk(name: string, t: Talk, npc: Npc | null = null, then: (() => void) | null = null) {
  mode = 'talk';
  document.body.classList.add('talking');
  Object.assign(talk, { lines: t.lines, i: 0, shown: 0, choices: t.choices ?? [], sel: 0, after: t.after ?? null, npc, then });
  $('dialogue').hidden = false;
  $('dialogue').classList.toggle('narration', !name);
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
  else toast('This is where the story would hand off to a tower defense match.', 4);
}

// ---------- the whistle reed song ----------
const notchEls = OSPREY_SONG.map((n) => {
  const s = document.createElement('span');
  s.className = n;
  $('notches').appendChild(s);
  return s;
});
const song = { played: [] as Note[] };
function openSong() {
  mode = 'song';
  document.body.classList.add('singing');
  song.played = [];
  notchEls.forEach((el) => el.classList.remove('hit'));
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
    return;
  }
  notchEls[song.played.length - 1].classList.add('hit');
  if (p === 'done') setTimeout(() => { closeSong(); callOsprey(); }, 500);
}

// ---------- osprey: called once, launched once, gone ----------
const arm = new THREE.Vector3();
function armPosition(out: THREE.Vector3) {
  // The osprey sits on your left arm so it doesn't block the over-the-right-shoulder aim.
  const right = new THREE.Vector3(Math.cos(cam.aimYaw), 0, -Math.sin(cam.aimYaw));
  return out.copy(player.pos).addScaledVector(right, -0.5).add(new THREE.Vector3(0, 1.45, 0));
}
function callOsprey() {
  sound.cry();
  bird.state = 'arriving';
  bird.t = 0;
  bird.from.copy(player.pos).add(new THREE.Vector3(-35, 22, -25));
  osprey.group.visible = true;
  cam.aimYaw = cam.yaw;
  toast('An osprey answers the song.');
}
function enterAim() {
  mode = 'aim';
  cam.aimYaw = cam.yaw;
  cam.aimPitch = 0.12;
  document.body.classList.add('aiming');
  $('reticle').hidden = false;
  $('btn-launch').hidden = false;
  $('btn-cancel').hidden = false;
  $('btn-jump').hidden = true;
  $('btn-act').hidden = true;
  toast(input.touch ? 'Drag to aim, then Launch.' : 'Drag to aim. Click, F or Space to launch.', 4);
}
function exitAim() {
  document.body.classList.remove('aiming');
  $('reticle').hidden = true;
  $('btn-launch').hidden = true;
  $('btn-cancel').hidden = true;
  $('btn-jump').hidden = false;
  $('btn-act').hidden = false;
  cam.yaw = cam.aimYaw;
}
function aimDirection(out: THREE.Vector3) {
  const cp = Math.cos(cam.aimPitch);
  return out.set(-Math.sin(cam.aimYaw) * cp, Math.sin(cam.aimPitch), -Math.cos(cam.aimYaw) * cp);
}
function launch() {
  armPosition(arm);
  const aimPoint = camera.position.clone().addScaledVector(aimDirection(new THREE.Vector3()), 60);
  bird.dir.copy(aimPoint).sub(arm).normalize();
  // Never dive straight into the lake: the osprey levels out at least a little.
  bird.dir.y = Math.max(bird.dir.y, -0.15);
  bird.dir.normalize();
  bird.state = 'flying';
  bird.t = 0;
  bird.launched = true;
  osprey.group.position.copy(arm);
  $('toast').classList.remove('show');
  sound.whoosh();
  exitAim();
  mode = 'watch';
  document.body.classList.add('watching');
}
function updateBird(t: number, dt: number) {
  if (bird.state === 'away') return;
  const g = osprey.group;
  bird.t += dt;
  const flap = (speed: number, amp: number) => osprey.wings.forEach((w, i) => { w.rotation.z = (i ? -1 : 1) * Math.sin(t * speed) * amp; });
  armPosition(arm);
  if (bird.state === 'arriving') {
    const k = Math.min(1, bird.t / 2.6);
    const ctrl = arm.clone().add(new THREE.Vector3(0, 6, 0));
    const a = new THREE.Vector3().lerpVectors(bird.from, ctrl, k), b = new THREE.Vector3().lerpVectors(ctrl, arm, k);
    const next = a.lerp(b, k);
    if (k < 0.98) g.lookAt(next.clone().multiplyScalar(2).sub(g.position));
    g.position.copy(next);
    flap(k > 0.85 ? 22 : 9, k > 0.85 ? 1.1 : 0.6);
    if (k >= 1) { bird.state = 'perched'; enterAim(); }
  } else if (bird.state === 'perched') {
    g.position.copy(arm);
    g.rotation.set(0, cam.aimYaw + Math.PI, 0);
    osprey.wings.forEach((w, i) => { w.rotation.z = (i ? -1 : 1) * (1.2 + Math.sin(t * 2) * 0.05); });
  } else if (bird.state === 'flying' || bird.state === 'leaving') {
    // It flies where you sent it, then climbs away into the mist.
    if (bird.state === 'leaving') bird.dir.y = Math.min(0.5, bird.dir.y + dt * 0.25);
    const floor = groundHeight(g.position.x, g.position.z) + 1.2;
    if (g.position.y < Math.max(floor, 1.5)) bird.dir.y = Math.max(bird.dir.y, 0.25);
    bird.dir.normalize();
    g.position.addScaledVector(bird.dir, OSPREY_SPEED * dt);
    g.lookAt(g.position.clone().add(bird.dir));
    flap(bird.state === 'flying' ? 14 : 8, bird.state === 'flying' ? 0.5 : 0.7);
    if (bird.state === 'flying' && bird.t > OSPREY_FLIGHT) {
      bird.state = 'leaving';
      bird.t = 0;
      sound.cry();
      flags.calledOsprey = true;
      toast(SIGNS.osprey, 4.5);
    } else if (bird.state === 'leaving' && bird.launched && bird.t > WATCH_LEAVING && mode === 'watch') {
      // Back to you, with a blink rather than a long swoop.
      mode = 'walk';
      document.body.classList.remove('watching');
      bird.launched = false;
      $('fade').classList.add('on');
      setTimeout(() => $('fade').classList.remove('on'), 250);
      snapCamera = true;
    } else if (bird.state === 'leaving' && bird.t > 6) {
      bird.state = 'away';
      g.visible = false;
    }
  }
}

// ---------- what's nearby ----------
type Target = { label: string; run: () => void };
function nearbyTarget(): Target | null {
  const p = player.pos;
  let best: Target | null = null, bestD = TALK_RANGE;
  for (const n of npcs) {
    const d = Math.hypot(n.person.x - p.x, n.person.z - p.z);
    if (d < bestD && Math.abs(n.fig.group.position.y - p.y) < 2) {
      bestD = d;
      best = { label: `Talk to ${n.person.name}`, run: () => {
        n.fig.group.rotation.y = Math.atan2(p.x - n.person.x, p.z - n.person.z);
        openTalk(n.person.name, n.person.talk(flags, n.visits), n, () => { n.fig.group.rotation.y = n.person.facing; });
      } };
    }
  }
  if (p.distanceTo(REED_SPOT) < 2 && bird.state === 'away') best = {
    label: 'Play the whistle reed',
    run: () => {
      if (sawReed) openSong();
      else { sawReed = true; openTalk('', { lines: SIGNS.reed }, null, openSong); }
    },
  };
  return best;
}

// ---------- player movement ----------
let respawnedOnce = false;
function movePlayer(dt: number, t: number) {
  for (const m of world.movers) if (player.on === m.solid) player.pos.z += m.dz; // ride what you stand on

  const canMove = mode === 'walk';
  const mx = canMove ? input.move.x : 0, my = canMove ? input.move.y : 0;
  const fwd = new THREE.Vector3(-Math.sin(cam.yaw), 0, -Math.cos(cam.yaw));
  const right = new THREE.Vector3(Math.cos(cam.yaw), 0, -Math.sin(cam.yaw));
  const want = fwd.multiplyScalar(my).addScaledVector(right, mx).multiplyScalar(WALK_SPEED);
  const k = 1 - Math.exp(-(player.grounded ? 16 : 6) * dt);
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
  const { height, on } = surfaceBelow(world.solids, groundHeight(moved.x, moved.z), moved.x, moved.z, player.pos.y);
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
    if (!respawnedOnce) { toast("The lake is deeper than it looks. You haul yourself back out."); respawnedOnce = true; }
  } else if (player.grounded && height >= -0.3 && !world.movers.some((m) => m.solid === player.on)) {
    player.safe.copy(player.pos);
  }

  avatar.position.copy(player.pos);
  const speed = Math.hypot(player.vel.x, player.vel.z);
  player.stride += dt * speed * 1.7;
  animateFigure(you, player.stride, player.grounded ? speed : 0, !player.grounded);
  const turn = mode === 'aim' ? cam.aimYaw + Math.PI : player.heading;
  avatar.rotation.y += Math.atan2(Math.sin(turn - avatar.rotation.y), Math.cos(turn - avatar.rotation.y)) * Math.min(1, dt * 12);

  // Place names, the first time you walk in.
  for (const [key, inside] of Object.entries(AREAS) as [keyof typeof AREAS, (x: number, z: number) => boolean][]) {
    if (!seenPlaces.has(key) && inside(player.pos.x, player.pos.z) && player.grounded) {
      seenPlaces.add(key);
      placeCard(PLACES[key]);
      if (key === 'lythgoe') flags.sawLythgoe = true;
    }
  }
  void t;
}

// ---------- camera ----------
let snapCamera = false;
function moveCamera(dt: number, t: number) {
  const look = input.takeLook();
  const k = 1 - Math.exp(-10 * dt);
  if (bird.state === 'leaving' && mode === 'watch') {
    // Hold still and watch it go.
    camera.lookAt(osprey.group.position);
    return;
  }
  if (bird.state === 'flying') {
    const target = osprey.group.position.clone().addScaledVector(bird.dir, -4.5).add(new THREE.Vector3(0, 1.3, 0));
    camera.position.lerp(target, 1 - Math.exp(-6 * dt));
    camera.lookAt(osprey.group.position);
    return;
  }
  if (mode === 'aim') {
    if (bird.state === 'perched') {
      cam.aimYaw += look.yaw * 0.7;
      cam.aimPitch = THREE.MathUtils.clamp(cam.aimPitch + look.pitch * 0.7, -0.45, 0.8);
    }
    const dir = aimDirection(new THREE.Vector3());
    const right = new THREE.Vector3(Math.cos(cam.aimYaw), 0, -Math.sin(cam.aimYaw));
    const tall = camera.aspect < 0.8; // a narrower shoulder offset on a tall phone screen
    const target = player.pos.clone().add(new THREE.Vector3(0, 2.5, 0)).addScaledVector(right, tall ? 0.85 : 1.6).addScaledVector(dir, tall ? -5 : -4.2);
    camera.position.lerp(target, k);
    camera.lookAt(camera.position.clone().addScaledVector(dir, 10));
    return;
  }
  if (look.yaw || look.pitch) cam.lastManual = t;
  cam.yaw += look.yaw;
  cam.pitch = THREE.MathUtils.clamp(cam.pitch + look.pitch, 0.05, 1.15);
  // Gentle follow: the camera leans round as you walk sideways.
  if (mode === 'walk' && t - cam.lastManual > 0.6) cam.yaw -= input.move.x * 0.9 * dt;
  const cp = Math.cos(cam.pitch);
  const focus = player.pos.clone().add(new THREE.Vector3(0, 1.4, 0));
  const target = focus.clone().add(new THREE.Vector3(Math.sin(cam.yaw) * cp, Math.sin(cam.pitch), Math.cos(cam.yaw) * cp).multiplyScalar(cam.dist));
  // Don't let walls and columns get between the camera and you: pull in until the view is clear.
  const step = target.clone().sub(focus).divideScalar(12);
  const probe = focus.clone();
  for (let i = 0; i < 12; i++) {
    probe.add(step);
    if (world.solids.some((s) => s.top > probe.y - 0.3 && inside(s, probe.x, probe.z, 0.3))) { target.copy(probe.sub(step)); break; }
  }
  target.y = Math.max(target.y, groundHeight(target.x, target.z) + 0.4, 0.4);
  camera.position.lerp(target, snapCamera ? 1 : k);
  snapCamera = false;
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
  const { mechanism } = world.update(t, dt, player.pos);
  if (mechanism > 0.55 && !flags.heardMechanism) {
    flags.heardMechanism = true;
    sound.hum();
    toast('The old ring starts to hum as you come near.');
  }

  if (mode === 'talk') {
    if (input.pressed('act') || input.pressed('jump')) advanceTalk();
    if (talk.choices.length && $('choices').childElementCount && (input.pressed('low') || input.pressed('high'))) {
      talk.sel = (talk.sel + 1) % talk.choices.length;
      renderChoices();
    }
    const line = talk.lines[talk.i];
    if (talk.shown < line.length) {
      talk.shown = Math.min(line.length, talk.shown + dt * 70);
      if (talk.shown >= line.length) renderChoices();
    }
    $('line').textContent = line.slice(0, Math.floor(talk.shown));
    $('more').hidden = talk.shown < line.length || !!$('choices').childElementCount;
  } else if (mode === 'song') {
    for (const n of ['low', 'mid', 'high'] as const) if (input.pressed(n)) playNote(n);
    if (input.pressed('cancel')) closeSong();
  } else if (mode === 'walk') {
    const target = nearbyTarget();
    const text = target ? `${input.touch ? '' : '<kbd>E</kbd>'}${target.label}` : '';
    if (text !== prompt) { $('prompt').innerHTML = text; prompt = text; }
    $('btn-act').style.opacity = target ? '1' : '0.45';
    if (target && input.pressed('act')) { $('prompt').innerHTML = prompt = ''; target.run(); }
  } else if (mode === 'aim') {
    if (bird.state === 'perched' && (input.pressed('launch') || input.pressed('jump'))) launch();
    if (bird.state === 'perched' && input.pressed('cancel')) {
      exitAim();
      mode = 'walk';
      bird.state = 'leaving';
      bird.t = 0;
      bird.dir.set(-0.6, 0.5, -0.4).normalize();
      sound.cry();
    }
  }
  if (mode !== 'walk' && prompt) $('prompt').innerHTML = prompt = '';
  // A press that closed a panel shouldn't also make you jump.
  if (mode !== modeBefore) input.endFrame();

  movePlayer(dt, t);
  updateBird(t, dt);
  moveCamera(dt, t);

  // A marker bobs over anyone you haven't talked to yet.
  for (const n of npcs) {
    n.marker.visible = n.visits === 0;
    n.marker.position.set(n.person.x, n.fig.group.position.y + 2.3 + Math.sin(t * 3 + n.person.x) * 0.08, n.person.z);
    n.marker.rotation.y = t * 2;
  }

  // Keep the low dawn sun's shadow box centred on you.
  world.sun.position.copy(player.pos).add(new THREE.Vector3(45, 22, -12));
  world.sun.target.position.copy(player.pos);

  input.endFrame();
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

// ---------- start: you wake on the shingle ----------
camera.position.set(START.x - 3, 3, START.z + 6);
$('begin').addEventListener('click', () => {
  unlockAudio();
  $('intro').hidden = true;
  $('fade').classList.add('on', 'slow');
  setTimeout(() => $('fade').classList.remove('on'), 50);
  setTimeout(() => $('fade').classList.remove('slow'), 2500);
  mode = 'walk';
  setTimeout(() => openTalk('', { lines: SIGNS.wake }, null, () => {
    toast(input.touch ? 'Walk with the stick. Drag the screen to look.' : 'WASD to walk, drag to look, E to talk.', 4);
    setTimeout(() => placeCard('Old Lyth'), 600);
  }), 1400);
});
frame();

// Handy for playtesting from the browser console: `sandbox.flags`, `sandbox.teleport(x, y, z)`.
Object.assign(window, { sandbox: { flags, player, cam, bird, camera, teleport: (x: number, y: number, z: number) => player.pos.set(x, y, z), world } });
