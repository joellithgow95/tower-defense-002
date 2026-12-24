/**
 * Connects the player, the bots or the online room, the rules and the picture.
 * Offline (no ?room= in the address) you are player 0 against bots. Online, src/net/lockstep.ts runs the
 * match only as far as the room's server has confirmed, so every browser sees the same game.
 */
import { createBot } from '../core/bot';
import { content, defaultMatchSettings, isMode, modes, parseMatchSettings } from '../core/config';
import { withMapSeed } from '../core/mapgen';
import { type Choice, contentProblems, defaultChoice, mapFor } from '../core/maps';
import { Match, fingerprint } from '../core/match';
import {
  configForScenario,
  defaultScenarioId,
  isScenario,
  scenarioChoices,
  scenarioContent,
  scenarioDefaultChoice,
  scenarioIds,
  scenarioMetaFor,
  scenarioSupports,
  scenarioTheme,
} from '../core/scenarios';
import { CELL, TICKS_PER_SECOND, alive, avatarAttackTarget, avatarAttackTowerTarget, avatarIgniteTarget, avatarPowerFor, checkBuild, checkPlaceBase, defaultSpirits, enemies, garrisonRoom, hasBase, inReach, players, spawnerLocalCap, withSpirits, withinReach } from '../core/sim';
import spiritContent from '../../content/spirits.json';
import type { Action, Config, GameEvent, MatchSettings, Player, Refusal, SpiritDef, SpiritMode, State } from '../core/types';
import { Lockstep, ONLINE_RACE_BEHIND, paceOnline } from '../net/lockstep';
import { MAX_NAME, type ServerMessage } from '../net/protocol';
import { BACK_BUTTON, BUTTON_LABELS, SELECT_BUTTON, SETTINGS_BUTTON, defaults, loadPreferences, type ControllerPreferences } from './controller-preferences';
import { createControllerSettings } from './controller-settings';
import { createSingleGamepadInput } from './gamepad';
import { createLocalControllers } from './local-controllers';
import { createLobbySettings } from './lobby-settings';
import { createMapPicker } from './map-picker';
import { createMenu, readInvite, type MenuScreen } from './menu';
import { PLAYER_COLORS, type ModelTheme, modelThemeFor } from './models';
import { ROOM_CODE, connect, newRoomCode } from './online';
import { createSetupScreen } from './setup-screen';
import { playActionTick, playAvatarDeath, playAvatarIgnite, playAvatarRespawn, playAvatarStrike, playBasePlaced, playEmbodyEnter, playEmbodyExit, playExtinguish, playFireWarning, playFloodSurge, playFloodWarn, playQuake, playRepair, playWildfire, unlockSfx } from './sfx';
import { type LocalSpirit, createView } from './view';

const $ = (id: string) => document.getElementById(id)!;
const canvas = $('board') as HTMLCanvasElement;
{
  const mistakes = contentProblems();
  if (mistakes.length) {
    $('message').textContent = mistakes.join(' ');
    throw new Error(mistakes.join('\n'));
  }
}

const urlTheme = new URLSearchParams(location.search).get('theme');
const urlFp = new URLSearchParams(location.search).get('fp') === '1';
const themeFor = (scenarioId: string): ModelTheme =>
  modelThemeFor(urlTheme, isScenario(scenarioId) ? scenarioTheme(scenarioId) : undefined);

const view = createView(canvas, themeFor(defaultScenarioId));
let experimentalFirstPerson = urlFp;
try {
  if (!urlFp && localStorage.getItem('experimentalFirstPerson') === 'true') experimentalFirstPerson = true;
} catch { /* default off */ }
view.setFirstPersonEnabled(experimentalFirstPerson);
const fpToggle = $('options-first-person') as HTMLInputElement;
fpToggle.checked = experimentalFirstPerson;
fpToggle.onchange = () => {
  experimentalFirstPerson = fpToggle.checked;
  view.setFirstPersonEnabled(experimentalFirstPerson);
  if (!experimentalFirstPerson) exitFpPointerLock();
  try { localStorage.setItem('experimentalFirstPerson', String(experimentalFirstPerson)); } catch { /* ignore */ }
};
const gamepad = createSingleGamepadInput();
const controllers = createLocalControllers();
const settings = createControllerSettings($('controller-settings') as HTMLDialogElement, suspendControllers);
const soloProfile = loadPreferences();
const joinProfile = defaults();
const localProfiles = new Map<Player, ControllerPreferences>();
const controllerHelp = $('controller-help');
const menu = createMenu($('menu'));
const gameControls = $('game-controls');
let screen: MenuScreen | null = 'home';
let showingResult = false;
let local = false;
const inLocalSetup = () => local && screen === 'setup';

function profileFor(seat?: Player) {
  if (!local) return soloProfile;
  if (seat === undefined) return joinProfile;
  let profile = localProfiles.get(seat);
  if (!profile) {
    profile = loadPreferences(seat);
    localProfiles.set(seat, profile);
  }
  return profile;
}

$('controller-open').onclick = () => settings.open(profileFor(me), local ? me : undefined);
function suspendControllers() {
  gamepad.suspend();
  controllers.suspend();
  stopWalking();
}

const roomParam = new URLSearchParams(location.search).get('room');
const roomCode = roomParam && ROOM_CODE.test(roomParam) ? roomParam : null;

/** Which player you are: always 0 offline; online, your seat, or -1 while watching. */
let me: Player = 0;
let soloScenario: string = defaultScenarioId;
let localScenario: string = defaultScenarioId;
let activeScenario: string = defaultScenarioId;
let soloChoice = defaultChoice;
let localChoice: Choice = { map: mapFor('fourWay'), mode: 'fourWay' };
let soloSettings: MatchSettings = { ...defaultMatchSettings, freeBasePlacement: true };
let localSettings: MatchSettings = { ...defaultMatchSettings, freeBasePlacement: true };
let activeSettings: MatchSettings = structuredClone(soloSettings);
let choice: Choice = defaultChoice, config: Config = configForScenario(defaultScenarioId, choice);
let match: Match = new Match(config);
let bots: ((s: State, cfg: Config) => Action[])[] = [], paused = false, queued: Action[] = [];
let target: Player = -1;
let selected = Object.keys(content.towers)[0];
type Cell = { x: number; y: number };
let hover: Cell | null = null;
let selectedSpawnerUid: number | null = null;
let draggingSpawner = false;
let spawnerPressWasSelected = false;
let messageUntil = 0;
let controllerActive = false;
let cursor: Cell = { x: 0, y: 0 };
let owed = 0;
type Dir = { x: number; y: number };
/** `held` is the walking direction last sent for this seat. */
type Seat = { target: Player; selected: string; cursor: Cell; held: Dir; holding: boolean };
let seats: Seat[] = [];

// Spirits. The match state is the truth; `spiritModes` is what this screen last asked for, so a quick
// second press of Q flips back even before the server has confirmed the first.
const spiritList = spiritContent as Record<string, SpiritDef>;
let mySpirit = Object.keys(spiritList)[0];
let localSpirits: string[] = [];
let spiritModes: SpiritMode[] = [];
const keysDown = new Set<string>();
let padHeld: Dir = { x: 0, y: 0 };
/** Mouse walking: while a button is held in walk mode, the body walks toward the pointer. */
let mouseWalk: { x: number; y: number } | null = null;
let mouseHeld: Dir = { x: 0, y: 0 };
let lastFpPointer: { x: number; y: number } | null = null;
let fpEdgeTurn = 0;
let sentHeld: Dir = { x: 0, y: 0 };
const STILL: Dir = { x: 0, y: 0 };
const WALK_KEYS: Record<string, Dir> = {
  w: { x: 0, y: -1 }, arrowup: { x: 0, y: -1 }, s: { x: 0, y: 1 }, arrowdown: { x: 0, y: 1 },
  a: { x: -1, y: 0 }, arrowleft: { x: -1, y: 0 }, d: { x: 1, y: 0 }, arrowright: { x: 1, y: 0 },
};

// Online only.
let room: Extract<ServerMessage, { t: 'room' }> | null = null;
let lock: Lockstep | null = null;
let net: ReturnType<typeof connect> | null = null;
let roomStatus = '';
let seatNotice = '';

function showScreen(next: MenuScreen | null, focusId?: string) {
  stopWalking();
  screen = next;
  gameControls.hidden = next !== null;
  $('players').hidden = next !== null;
  controllerHelp.hidden = next !== null;
  $('message').textContent = '';
  hover = null;
  selectedSpawnerUid = null;
  controllerActive = false;
  suspendControllers();
  menu.show(next, focusId);
}

const reasons = (): Record<Refusal, string> => ({
  'game-over': 'The match is over.',
  'knocked-out': 'Your castle has fallen. You can watch the rest of the match.',
  'unknown-tower': 'That tower does not exist.',
  outside: 'That is off the board.',
  'not-your-land': `Build within ${config.rules.buildRadius} cells of your castle or one of your buildings.`,
  'near-enemy-castle': 'Too close to an enemy castle.',
  occupied: 'Something is already there.',
  'no-gold': 'Not enough gold yet.',
  'blocks-route': 'That would wall someone in. Leave a route open.',
  'nothing-to-sell': 'Point at one of your towers to sell it.',
  'empty-garrison': 'Your castle has no troops yet. Build a Barracks or Knight Hall to train some.',
  'bad-target': 'You can only attack an enemy castle that is still standing.',
  'not-in-kit': 'Your spirit\'s followers can\'t build that.',
  'needs-walk': 'Walk to do that (Q).',
  'out-of-reach': 'Walk closer: that is out of your spirit\'s reach.',
  'bad-move': 'That move is not allowed.',
  'cant-build-here': 'Nothing can be built there: not on rock, deep water, a causeway or a drowned tree.',
  'no-machine': 'There is no wheel there to turn.',
  'blocks-sluice': 'That would wall someone in when the sluice changes. Leave a route open both ways.',
  holding: 'Let go of the wheel first.',
  'not-available': 'That ability is not enabled in this scenario.',
  'avatar-dead': 'Your avatar is recovering at your castle.',
  'needs-embodied': 'Enter embodied avatar mode to do that.',
  'needs-spirit': 'Return to overhead spirit mode to build or sell.',
  'on-cooldown': 'That avatar action is still cooling down.',
  'no-target': 'There is no valid target in range.',
  burning: 'You cannot do that while the building is burning — douse it first!',
  'full-health': 'That building is already at full health.',
  'needs-base': 'Plant your castle first — walk to your spot and click (or press E).',
});

function say(text: string, seconds = 2.5) {
  $('message').textContent = text;
  messageUntil = performance.now() + seconds * 1000;
}

const human = (p: Player) => local ? controllers.seat(p) !== null : p === me;

function name(p: Player) {
  if (local) return human(p) ? `Player ${p + 1}` : `Bot ${p + 1}`;
  if (room) return `${room.seats[p]?.name ?? 'Bot'}${p === me ? ' (you)' : ''}`;
  return p === me ? 'You' : enemies(match.state, me, p) ? `Bot ${p + 1}` : `Ally ${p + 1}`;
}
const colorOf = (p: Player) => `#${PLAYER_COLORS[p].toString(16).padStart(6, '0')}`;
/** Enemies you can still attack; none once your own castle has fallen, or while you watch. */
const foes = (s: State, player: Player = me) =>
  (player >= 0 && alive(s, player) && hasBase(s, player) ? players(s).filter((p) => alive(s, p) && hasBase(s, p) && enemies(s, player, p)) : []);

/** Aim at the next standing enemy after the current one. */
function cycleTarget() {
  const list = foes(match.state);
  if (!list.length) return;
  target = list[(list.indexOf(target) + 1) % list.length];
}

/** One badge per player, allies side by side: name, castle health and waiting troops, plus your gold. */
let badges: { p: Player; el: HTMLElement; text: HTMLElement }[] = [];
function buildBadges() {
  const box = $('players');
  box.replaceChildren();
  badges = [];
  [...new Set(config.teams)].forEach((team, i) => {
    if (i) box.append(Object.assign(document.createElement('span'), { className: 'vs', textContent: 'vs' }));
    for (const p of players(match.state).filter((q) => config.teams[q] === team)) {
      const el = document.createElement('button');
      el.className = 'side';
      el.style.borderColor = colorOf(p);
      el.onclick = () => { if (!local && foes(match.state).includes(p)) target = p; };
      const text = document.createElement('span');
      el.append(Object.assign(document.createElement('b'), { textContent: name(p) }), text);
      box.append(el);
      badges.push({ p, el, text });
    }
  });
}

/** Show a match (or, in an online lobby, the board you are about to play on). */
function show(next: Match, nextConfig: Config, nextTheme: ModelTheme = themeFor(nextConfig.scenario?.id ?? defaultScenarioId)) {
  match = next;
  config = nextConfig;
  target = -1;
  cycleTarget();
  // The controller cursor starts on your castle.
  const { bases, width } = match.state, home = bases[Math.max(me, 0)];
  if (local) {
    const firstTower = Object.keys(config.content.towers)[0];
    seats = bases.map((cell, player) => ({
      target: foes(match.state, player)[0] ?? -1,
      selected: kitOf(player).includes(firstTower) ? firstTower : kitOf(player)[0],
      cursor: { x: cell % width, y: Math.floor(cell / width) },
      held: { ...STILL },
      holding: false,
    }));
  }
  spiritModes = match.state.spirits.map((sp) => sp.mode);
  keysDown.clear();
  padHeld = { ...STILL };
  mouseWalk = null;
  mouseHeld = { ...STILL };
  sentHeld = { ...STILL };
  holdingWheel = padHolding = wheelHinted = false;
  buildCards();
  showKit();
  $('embodiment-controls').hidden = local || !config.embodiment;
  $('avatar-ability').hidden = local || config.embodiment?.ability !== 'ignite';
  $('avatar-power').hidden = local || !avatarPowerFor(match.state, config, Math.max(me, 0));
  $('repair').hidden = local || !Object.values(config.content.towers).some((t) => t.health !== undefined);
  $('launch').replaceChildren(
    config.garrisons?.localDefenders ? 'Assault ' : 'Launch ',
    Object.assign(document.createElement('kbd'), { textContent: 'Space' }),
  );
  cursor = { x: home % width, y: Math.floor(home / width) };
  if (controllerActive) hover = cursor;
  hoverCheckKey = '';
  selectedSpawnerUid = null;
  view.reset(match.state, config, nextTheme);
  buildBadges();
}

function matchHint(online: boolean) {
  if (config.basePlacement && me >= 0 && !hasBase(match.state, me)) {
    return 'Scout the map! Walk to your favorite spot and click (or press E) to plant your castle — economy & building begin the instant you plant!';
  }
  const aim = foes(match.state).length > 1 ? ' Click an enemy castle (or press T) to pick who to attack.' : '';
  if (config.embodiment && config.garrisons?.localDefenders) {
    const ignite = config.embodiment.ability === 'ignite' ? ', G ignites wood' : '';
    const power = me >= 0 ? avatarPowerFor(match.state, config, me) : null;
    const powerHint = power ? `, E unleashes ${power.label}` : '';
    return `Press V to embody (F strikes${ignite}${powerHint}). Click any Barracks/Hall to set its guard flag or stream-assault an enemy castle.${aim}`;
  }
  if (config.garrisons?.localDefenders) {
    return `Click any of your spawners to plant its guard flag anywhere on the map (or click an enemy castle to stream-assault). Space launches all defenders.${aim}`;
  }
  if (config.embodiment) {
    const ignite = config.embodiment.ability === 'ignite' ? ', G ignites enemy wood' : '';
    return `Press V to embody your avatar (F strikes enemy troops${ignite}). Space launches your troops.${aim}`;
  }
  if (config.fire) {
    return `Wooden buildings catch and spread fire — build Stone Towers as firebreaks! Space launches your troops.${aim}`;
  }
  if (online) return `Go! Space launches your troops; walk next to a building to sell it (X).${aim}`;
  return `You are the ${spiritLabel(0)}. Walk with WASD, the arrows or by holding the mouse button. Build next to you (or press Q to fly as a wisp), and walk close to sell (X). Space launches your troops.${aim}`;
}

function restart(next: Choice = choice) {
  if (room) {
    if (room.host && room.phase === 'playing') net!.send({ t: 'lobby' });
    else if (room.phase === 'playing') say('Only the host can end the match.');
    return;
  }
  choice = next;
  const seed = (Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0;
  const nextConfig = withMapSeed(spiritConfig(choice), seed);
  show(new Match(nextConfig), nextConfig, themeFor(activeScenario));
  bots = players(match.state).map((p) => createBot(p, seed + p));
  queued = [];
  owed = 0;
  paused = false;
  if (local) { say(''); return; }
  say(matchHint(false), 10);
}

function spiritsFor(scenarioId: string): Record<string, SpiritDef> {
  return isScenario(scenarioId) ? scenarioContent(scenarioId).spirits : spiritList;
}

function defaultSpiritsFor(spirits: Record<string, SpiritDef>, count: number): string[] {
  const available = Object.keys(spirits);
  return defaultSpirits(count).map((id, p) => (Object.hasOwn(spirits, id) ? id : available[p % available.length]));
}

/** A mode's config with this screen's spirit and match settings: yours offline, each seat's in local multiplayer. */
function spiritConfig(next: Choice, scenarioId: string = activeScenario, matchSettings: MatchSettings = activeSettings): Config {
  let base: Config;
  try { base = configForScenario(scenarioId, next, matchSettings); }
  catch { base = configForScenario(scenarioId, next); }
  const spirits = defaultSpiritsFor(base.content.spirits, base.teams.length);
  if (local) localSpirits.forEach((id, p) => { if (p < spirits.length && Object.hasOwn(base.content.spirits, id)) spirits[p] = id; });
  else if (Object.hasOwn(base.content.spirits, mySpirit)) spirits[0] = mySpirit;
  return withSpirits(base, spirits);
}

/** The towers a player's spirit can build. */
const kitOf = (p: Player) => config.content.spirits[match.state.spirits[Math.max(p, 0)].id].kit;
const spiritLabel = (p: Player) => config.content.spirits[match.state.spirits[p].id].label;
/** The cell under a spirit's body, where its wisp sets off from. */
function bodyCell(p: Player): Cell {
  const sp = match.state.spirits[p];
  return { x: Math.round(sp.x / CELL), y: Math.round(sp.y / CELL) };
}
const walking = (p: Player = me) => p >= 0 && spiritModes[p] === 'walk';
const embodied = (p: Player = me) => p >= 0 && spiritModes[p] === 'embodied';
const movingBody = (p: Player = me) => p >= 0 && (spiritModes[p] === 'walk' || spiritModes[p] === 'embodied');

/** Only your spirit's towers get a card, numbered 1, 2, 3 in order. */
function showKit() {
  const kit = kitOf(me);
  let n = 0;
  for (const c of cards) {
    c.button.hidden = local || !kit.includes(c.id);
    if (!c.button.hidden) c.key.textContent = String(++n);
    c.cost.textContent = `${config.content.towers[c.id].cost} gold`;
  }
  if (!kit.includes(selected)) selected = kit[0];
}
const kitCards = () => cards.filter((c) => !c.button.hidden);

/** Your move: offline it waits for the next tick; online it goes to the server, which stamps it with a tick. */
function act(action: Action) {
  if (me < 0) return;
  if (net) net.send({ t: 'action', action });
  else queued.push(action);
}

type Card = { id: string; button: HTMLButtonElement; key: HTMLElement; cost: HTMLElement };
let cards: Card[] = [];

function buildCards() {
  const nav = $('cards');
  nav.replaceChildren();
  cards = Object.entries(config.content.towers).map(([id, def], i) => {
    const button = document.createElement('button');
    const key = Object.assign(document.createElement('kbd'), { textContent: String(i + 1) });
    const cost = Object.assign(document.createElement('small'), { textContent: `${def.cost} gold` });
    button.append(def.label, ' ', key, document.createElement('br'), cost);
    button.onclick = () => (selected = id);
    nav.append(button);
    return { id, button, key, cost };
  });
}

function populateScenarios(select: HTMLSelectElement) {
  select.replaceChildren(
    ...scenarioIds.map((id) => {
      const meta = scenarioMetaFor(id);
      return Object.assign(new Option(meta.name, id), { title: meta.description });
    }),
  );
}

const spiritOptions = (select: HTMLSelectElement, spirits: Record<string, SpiritDef>) => {
  select.replaceChildren(
    ...Object.entries(spirits).map(([id, sp]) => Object.assign(new Option(sp.label, id), { title: `${sp.about} ${sp.passive}` })),
  );
};
try { const saved = localStorage.getItem('spirit'); if (saved && Object.hasOwn(spiritList, saved)) mySpirit = saved; } catch { /* use the default */ }

const setupScreen = createSetupScreen((next) => {
  activeScenario = isScenario(next.scenario) ? next.scenario : defaultScenarioId;
  activeSettings = structuredClone(next.settings);
  if (!local) {
    mySpirit = next.spirit;
    try { localStorage.setItem('spirit', mySpirit); } catch { /* private window: just don't remember */ }
  }
  preview(next.choice);
});

function seatSpirit(id: string, label: string, spirit: string, spirits: Record<string, SpiritDef>, onPick: (id: string) => void) {
  const select = document.createElement('select');
  select.id = id;
  select.ariaLabel = label;
  spiritOptions(select, spirits);
  select.value = Object.hasOwn(spirits, spirit) ? spirit : Object.keys(spirits)[0];
  select.onchange = () => onPick(select.value);
  return select;
}

function botNote(count: number) {
  return count === 0 ? '' : count === 1 ? '1 bot will fill an empty seat.' : `${count} bots will fill empty seats.`;
}

function seatRow(list: HTMLElement, p: Player, team: number, occupant: string) {
  const li = document.createElement('li');
  li.style.borderColor = colorOf(p);
  li.append(Object.assign(document.createElement('b'), { textContent: occupant }), ` · Team ${team + 1}`);
  list.append(li);
  return li;
}

let setupSummary = '';
function drawSetup() {
  const occupants = config.teams.map((_, p) => {
    if (!local) return p === 0 ? 'You' : 'Bot';
    const controller = controllers.seat(p);
    return controller === null ? 'Bot' : controller === -1 ? 'Controller disconnected' : `Controller ${controller + 1}`;
  });
  const summary = JSON.stringify([activeScenario, choice, occupants, localSpirits, local]);
  if (setupSummary === summary) return;
  setupSummary = summary;
  const list = $('setup-seats');
  const focused = list.contains(document.activeElement) ? document.activeElement?.id : null;
  const activeSpirits = spiritsFor(activeScenario);
  list.replaceChildren();
  occupants.forEach((occupant, p) => {
    const row = seatRow(list, p, config.teams[p], occupant);
    const controller = controllers.seat(p);
    if (local && controller !== null && controller >= 0) {
      row.append(seatSpirit(`local-spirit-${p}`, `Controller ${controller + 1} spirit`, localSpirits[p], activeSpirits, (id) => {
        localSpirits[p] = id;
        preview(choice);
      }));
    }
  });
  if (focused) (document.getElementById(focused) ?? $('setup-start')).focus();
  const joined = local ? controllers.humans() : 1;
  ($('setup-start') as HTMLButtonElement).disabled = joined === 0 || (local && controllers.disconnected());
  const join = local ? 'Press A / Cross to join. Use the tower buttons to choose your spirit. ' : '';
  $('setup-note').textContent = join + botNote(occupants.filter((occupant) => occupant === 'Bot').length);
}

let previewSeed = 1;
function preview(next: Choice) {
  choice = next;
  const count = modes[next.mode].teams.length;
  if (local) {
    controllers.resize(count);
    const activeSpirits = spiritsFor(activeScenario);
    const fallback = defaultSpiritsFor(activeSpirits, count);
    localSpirits = fallback.map((id, p) => (localSpirits[p] && Object.hasOwn(activeSpirits, localSpirits[p]) ? localSpirits[p] : id));
  }
  const nextConfig = withMapSeed(spiritConfig(next), previewSeed++);
  show(new Match(nextConfig), nextConfig, themeFor(activeScenario));
  drawSetup();
}

function configure(isLocal: boolean, nextScenario: string, next: Choice, nextSettings: MatchSettings = isLocal ? localSettings : soloSettings) {
  setLocal(isLocal);
  activeScenario = isScenario(nextScenario) ? nextScenario : defaultScenarioId;
  activeSettings = structuredClone(nextSettings);
  const spirits = spiritsFor(activeScenario);
  if (!Object.hasOwn(spirits, mySpirit)) mySpirit = Object.keys(spirits)[0];
  const valid = scenarioSupports(activeScenario, next.map, next.mode) ? next : scenarioDefaultChoice(activeScenario);
  $('solo-spirit').hidden = local;
  $('setup-title').textContent = local ? 'Local Multiplayer' : 'Custom Solo';
  setupScreen.show({ scenario: activeScenario, choice: valid, spirit: mySpirit, settings: activeSettings, local });
  preview(valid);
  showScreen('setup', 'setup-next');
}

function setLocal(active: boolean) {
  local = active;
  document.body.classList.toggle('local', local);
  $('controller-open').textContent = local ? 'Player 1 controller settings' : 'Controller settings';
  for (const id of ['cards', 'launch', 'sell', 'repair']) $(id).hidden = local;
  $('embodiment-controls').hidden = local || !config.embodiment;
  $('avatar-ability').hidden = local || config.embodiment?.ability !== 'ignite';
  $('avatar-power').hidden = local || !avatarPowerFor(match.state, config, Math.max(me, 0));
  if (!local) $('repair').hidden = !Object.values(config.content.towers).some((t) => t.health !== undefined);
  if (!local) {
    controllers.reset(0);
    localSpirits = [];
  }
}

function startMatch(next: Choice = choice) {
  if (inLocalSetup() && (!controllers.humans() || controllers.disconnected())) return;
  if (local) {
    localScenario = activeScenario;
    localChoice = next;
    localSettings = structuredClone(activeSettings);
  }
  showScreen(null);
  restart(next);
}

function goHome(focusId = 'quick-play') {
  if (roomCode) {
    const url = new URL(location.href);
    url.searchParams.delete('room');
    location.assign(url);
    return;
  }
  setLocal(false);
  activeScenario = defaultScenarioId;
  activeSettings = structuredClone(defaultMatchSettings);
  choice = defaultChoice;
  const nextConfig = spiritConfig(choice, defaultScenarioId, defaultMatchSettings);
  show(new Match(nextConfig), nextConfig, themeFor(defaultScenarioId));
  showScreen('home', focusId);
}

function openRoom(code: string) {
  const url = new URL(location.href);
  url.searchParams.set('room', code);
  location.assign(url);
}

$('quick-play').onclick = () => {
  setLocal(false);
  activeScenario = defaultScenarioId;
  activeSettings = structuredClone(defaultMatchSettings);
  startMatch(defaultChoice);
};
$('custom').onclick = () => configure(false, soloScenario, soloChoice, soloSettings);
$('local').onclick = () => configure(true, localScenario, localChoice, localSettings);
$('setup-start').onclick = () => {
  if (!local) {
    soloScenario = activeScenario;
    soloChoice = choice;
    soloSettings = structuredClone(activeSettings);
    try {
      localStorage.setItem('scenario', activeScenario);
      localStorage.setItem('map', choice.map);
      localStorage.setItem('mode', choice.mode);
      localStorage.setItem('soloSettings', JSON.stringify(soloSettings));
    } catch { /* use the session preference */ }
  }
  startMatch();
};
$('options').onclick = () => showScreen('options-menu');
$('options-controller').onclick = () => settings.open(soloProfile);
$('online').onclick = () => showScreen('online-menu', 'host');
$('host').onclick = () => openRoom(newRoomCode());
$('join-form').onsubmit = (event) => {
  event.preventDefault();
  const code = readInvite(($('invite') as HTMLInputElement).value);
  if (code) openRoom(code);
  else {
    $('join-error').textContent = 'Enter a valid room code or invite link.';
    $('invite').focus();
  }
};
$('invite').oninput = () => { $('join-error').textContent = ''; };
$('setup').querySelector<HTMLButtonElement>('[data-back]')!.onclick = () => goHome(local ? 'local' : 'custom');
$('online-menu').querySelector<HTMLButtonElement>('[data-back]')!.onclick = () => goHome('online');
$('options-menu').querySelector<HTMLButtonElement>('[data-back]')!.onclick = () => goHome('options');
$('leave-room').onclick = () => goHome();

function exitFpPointerLock() {
  lastFpPointer = null;
  fpEdgeTurn = 0;
  if (document.pointerLockElement === canvas) {
    try { document.exitPointerLock?.(); } catch { /* ignore */ }
  }
}

function matchMenu() {
  exitFpPointerLock();
  const winner = match.state.winner;
  const ended = winner !== null;
  $('match-title').textContent = ended && winner !== null ? winText(winner) : net ? 'Match menu' : 'Paused';
  showingResult = ended;
  $('match-note').textContent = net && roomStatus ? roomStatus : room && !room.host && ended ? 'Waiting for the host to return everyone to the room.' : '';
  $('resume').hidden = ended;
  $('again').hidden = !!net;
  $('change-setup').hidden = !!net;
  $('return-room').hidden = !room?.host;
  $('match-home').textContent = net ? 'Leave room' : 'Home';
  showScreen('match-menu', ended ? (net ? 'return-room' : 'again') : 'resume');
}

$('game-menu').onclick = () => matchMenu();
function resume() {
  paused = false;
  showScreen(null);
  if (net && roomStatus.startsWith('Connection lost')) say(roomStatus, 1e6);
}
$('resume').onclick = resume;
$('again').onclick = () => startMatch();
$('change-setup').onclick = () => configure(local, activeScenario, choice);
$('return-room').onclick = () => restart();
$('match-home').onclick = () => goHome();

function build() {
  if (hover && !paused) act({ type: 'build', player: me, tower: selected, ...hover });
}
/** Sell one of your buildings while walking within reach. */
function sell() {
  if (!hover || paused) return;
  act({ type: 'sell', player: me, ...hover });
}
/** Repair a hovered damaged friendly tower within spirit reach, or the nearest damaged friendly tower in reach. */
function repair() {
  if (paused || me < 0) return;
  const s = match.state;
  let targetCell: Cell | null = null;
  if (hover) {
    const hc = cellIndex(hover);
    const hovered = s.towers.find(
      (t) => t.cell === hc && alive(s, t.player) && !enemies(s, me, t.player) && t.demolish === 0,
    );
    if (hovered) targetCell = hover;
  }
  if (!targetCell) {
    const sp = s.spirits[me];
    let bestCell: number | null = null;
    let bestDist = Number.POSITIVE_INFINITY;
    for (const t of s.towers) {
      const maxHp = config.content.towers[t.id].health;
      if (t.demolish > 0 || !alive(s, t.player) || enemies(s, me, t.player) || t.hp === undefined || maxHp === undefined || t.hp >= maxHp) continue;
      if (!inReach(s, config, me, t.cell)) continue;
      const d = ((t.cell % s.width) * CELL - sp.x) ** 2 + (Math.floor(t.cell / s.width) * CELL - sp.y) ** 2;
      if (d < bestDist) { bestDist = d; bestCell = t.cell; }
    }
    if (bestCell !== null) targetCell = { x: bestCell % s.width, y: Math.floor(bestCell / s.width) };
  }
  if (!targetCell) {
    say('Walk next to a damaged friendly building and press C to repair it.', 2.5);
    return;
  }
  act({ type: 'repair', player: me, ...targetCell });
}
/** On a controller, selling while walking targets the nearest own building within spirit reach. */
function walkSellCell(p: Player): Cell {
  const near = withinReach(match.state, config, p).find((r) => r.kind === 'building');
  if (near) return { x: near.cell % match.state.width, y: Math.floor(near.cell / match.state.width) };
  return bodyCell(p);
}
function launch() {
  if (target < 0 || paused) return;
  act({ type: 'launch', player: me, target });
}
function toggleEmbodied() {
  if (me < 0 || paused || !config.embodiment || !alive(match.state, me) || match.state.winner !== null) return;
  const next: SpiritMode = embodied() ? 'walk' : 'embodied';
  if (next === 'embodied' && !hasBase(match.state, me)) {
    act({ type: 'spirit-mode', player: me, mode: 'embodied' });
    return;
  }
  if (next === 'embodied' && match.state.spirits[me]?.avatar?.status === 'dead') {
    act({ type: 'spirit-mode', player: me, mode: 'embodied' });
    return;
  }
  holdingWheel = padHolding = false;
  selectedSpawnerUid = null;
  spiritModes[me] = next;
  act({ type: 'spirit-mode', player: me, mode: next });
  if (next === 'embodied') {
    lastFpPointer = null;
    fpEdgeTurn = 0;
    if (experimentalFirstPerson) {
      try { canvas.requestPointerLock?.(); } catch { /* free mouse-move look still works */ }
      playEmbodyEnter();
      say('First-person embodied! Move mouse to look · LMB/F Strike · RMB/G Ignite · E Power · V Exit.', 4.5);
    }
  } else {
    exitFpPointerLock();
    if (experimentalFirstPerson) playEmbodyExit();
  }
  sentHeld = { ...STILL };
  mouseWalk = null;
  mouseHeld = { ...STILL };
  syncHeld();
}
function avatarAttack() {
  if (me < 0 || paused || !config.embodiment || !alive(match.state, me) || match.state.winner !== null) return;
  act({ type: 'avatar-attack', player: me });
}
function avatarAbility() {
  if (me < 0 || paused || !config.embodiment?.ability || !alive(match.state, me) || match.state.winner !== null) return;
  act({ type: 'avatar-ability', player: me });
}
function avatarPower() {
  if (me < 0 || paused || !avatarPowerFor(match.state, config, me) || !alive(match.state, me) || match.state.winner !== null) return;
  act({ type: 'avatar-power', player: me });
}
const cellIndex = (c: Cell) => c.y * match.state.width + c.x;
/** Walking, you build within reach: on the pointed cell if it is in reach, else where you stand. */
function walkBuildCell(p: Player, pointed: Cell | null): Cell {
  return pointed && inReach(match.state, config, p, cellIndex(pointed)) ? pointed : bodyCell(p);
}

/**
 * Grab the nearest wheel in reach, pushing against an enemy already on it, with an ally, or else toward its other state.
 * Out of reach (or flying), it still asks, so the core can say why not. Null on a map with no machines.
 */
function grabWheel(p: Player): Action | null {
  const s = match.state, machines = config.map.machines ?? [];
  if (!machines.length) return null;
  const near = withinReach(s, config, p).find((r) => r.kind === 'machine');
  if (!near || near.kind !== 'machine') return { type: 'hold', player: p, ...machines[0].at[0], way: 1 };
  const i = near.machine;
  const others = players(s).filter((q) => q !== p && s.spirits[q].hold?.machine === i);
  const enemy = others.find((q) => enemies(s, p, q)), ally = others.find((q) => !enemies(s, p, q));
  const way = enemy !== undefined ? -s.spirits[enemy].hold!.way : ally !== undefined ? s.spirits[ally].hold!.way : s.machines[i].open ? -1 : 1;
  return { type: 'hold', player: p, x: near.cell % s.width, y: Math.floor(near.cell / s.width), way };
}
/** Whether `p` is walking with a wheel in reach. */
const wheelInReach = (p: Player) => walking(p) && withinReach(match.state, config, p).some((r) => r.kind === 'machine');
const letGo = (p: Player): Action => ({ type: 'hold', player: p, x: 0, y: 0, way: 0 });
/** Whether this screen's own player is holding the hold key or button. */
let holdingWheel = false, padHolding = false, wheelHinted = false;
function startHold() {
  if (me < 0 || paused || holdingWheel || !alive(match.state, me) || match.state.winner !== null) return;
  const grab = grabWheel(me);
  if (!grab) return;
  holdingWheel = true;
  act(grab);
  // Holding stops the body, so a walking key still down counts as new once you let go.
  sentHeld = { ...STILL };
}
function endHold() {
  if (!holdingWheel) return;
  holdingWheel = false;
  act(letGo(me));
  syncHeld();
}

/** Walk or fly. The body stops when the wisp takes off; the wisp sets off from where the body stands. */
function toggleMode() {
  if (me < 0 || paused || !alive(match.state, me) || match.state.winner !== null) return;
  const next: SpiritMode = walking() ? 'cursor' : 'walk';
  // Taking off lets go of the wheel (the core does too).
  holdingWheel = padHolding = false;
  selectedSpawnerUid = null;
  spiritModes[me] = next;
  act({ type: 'spirit-mode', player: me, mode: next });
  sentHeld = { ...STILL };
  if (next === 'cursor') {
    cursor = bodyCell(me);
    if (controllerActive) hover = cursor;
  } else syncHeld();
}

/** The direction you are holding: in experimental first-person, WASD maps relative to camera facing; otherwise board cardinal. */
function heldNow(): Dir {
  if (experimentalFirstPerson && embodied() && !local) {
    let fwd = (keysDown.has('w') || keysDown.has('arrowup') ? 1 : 0) - (keysDown.has('s') || keysDown.has('arrowdown') ? 1 : 0);
    let str = (keysDown.has('d') ? 1 : 0) - (keysDown.has('a') ? 1 : 0);
    if (padHeld.x || padHeld.y) {
      fwd = -padHeld.y;
      str = padHeld.x;
    }
    if (!fwd && !str) return { x: 0, y: 0 };
    const yaw = view.getLookYaw();
    const wx = Math.sin(yaw) * fwd + Math.cos(yaw) * str;
    const wz = -Math.cos(yaw) * fwd + Math.sin(yaw) * str;
    return {
      x: Math.abs(wx) >= 0.414 * Math.abs(wz) ? Math.sign(wx) : 0,
      y: Math.abs(wz) >= 0.414 * Math.abs(wx) ? Math.sign(wz) : 0,
    };
  }
  if (!padHeld.x && !padHeld.y && (mouseHeld.x || mouseHeld.y)) return mouseHeld;
  let x = padHeld.x, y = padHeld.y;
  if (!x && !y) for (const key of keysDown) { x += WALK_KEYS[key].x; y += WALK_KEYS[key].y; }
  return { x: Math.sign(x), y: Math.sign(y) };
}

/** Send your walking direction, only when it changes: a held key costs one action, not one per tick. */
function syncHeld() {
  // While the hold key is down the body stays at the wheel; walking starts again when you let go.
  if (me < 0 || !movingBody() || paused || !alive(match.state, me) || holdingWheel) return;
  const held = heldNow();
  if (held.x === sentHeld.x && held.y === sentHeld.y) return;
  sentHeld = held;
  act({ type: 'spirit-move', player: me, ...held });
}

/** Let go of everything, so a missed key-up can't leave a spirit walking on its own. */
function stopWalking() {
  endHold();
  keysDown.clear();
  padHeld = { ...STILL };
  mouseWalk = null;
  mouseHeld = { ...STILL };
  if (me >= 0 && (sentHeld.x || sentHeld.y)) act({ type: 'spirit-move', player: me, x: 0, y: 0 });
  sentHeld = { ...STILL };
  if (!local) return;
  seats.forEach((seat, player) => {
    if (seat.held.x || seat.held.y) queued.push({ type: 'spirit-move', player, x: 0, y: 0 });
    seat.held = { ...STILL };
    if (seat.holding) queued.push(letGo(player));
    seat.holding = false;
  });
}
/** Offline only: an online match can't pause for one player. */
function togglePause() {
  if (net || screen || controllers.disconnected() || match.state.winner !== null) return;
  if (!paused) stopWalking();
  paused = !paused;
  say(paused ? 'Paused' : 'Go!', paused ? 1e6 : 1);
}
$('pause').onclick = togglePause;
$('sell').onclick = () => say('Walk next to one of your buildings, point at it, and press X.');
$('repair').onclick = repair;
$('launch').onclick = launch;
$('embody-toggle').onclick = toggleEmbodied;
$('avatar-attack').onclick = avatarAttack;
$('avatar-ability').onclick = avatarAbility;
$('avatar-power').onclick = avatarPower;
$('match-report').onclick = async () => {
  const report = JSON.stringify({ ...match.replay(__BUILD__), fingerprint: fingerprint(match.state) });
  try { await navigator.clipboard.writeText(report); $('match-note').textContent = 'Bug report copied. Paste it into a new GitHub issue.'; }
  catch { prompt('Copy this bug report:', report); }
};

function point(e: PointerEvent) {
  if (screen) return;
  controllerActive = false;
  hover = view.cellAt(e.clientX, e.clientY);
}

function issueSpawnerRally(spawnerUid: number, destCell: Cell) {
  const spawner = match.state.towers.find((t) => t.uid === spawnerUid && t.player === me && t.demolish === 0);
  selectedSpawnerUid = null;
  draggingSpawner = false;
  if (!spawner) return;
  const sx = spawner.cell % match.state.width, sy = Math.floor(spawner.cell / match.state.width);
  const clickedCell = cellIndex(destCell);
  const castle = match.state.bases.indexOf(clickedCell);
  if (castle >= 0 && foes(match.state).includes(castle)) {
    act({ type: 'spawner-rally', player: me, x: sx, y: sy, target: castle });
  } else {
    act({ type: 'spawner-rally', player: me, x: sx, y: sy, destX: destCell.x, destY: destCell.y });
  }
}

/**
 * Pointing at an enemy castle aims at it. Otherwise flying builds there; walking builds there if it is
 * within reach, and if not, returns false so the press walks you toward the pointer instead.
 */
function buildOrAim(): boolean {
  if (local || paused) return true;
  if (me >= 0 && !hasBase(match.state, me)) {
    if (!hover || !inReach(match.state, config, me, cellIndex(hover))) return false;
    act({ type: 'place-base', player: me, ...hover });
    return true;
  }
  if (hover && !embodied() && config.garrisons?.localDefenders && me >= 0) {
    const clickedCell = cellIndex(hover);
    const ownSpawner = match.state.towers.find(
      (t) => t.cell === clickedCell && t.player === me && t.demolish === 0 && config.content.towers[t.id].kind === 'spawner',
    );
    if (ownSpawner && !(selectedSpawnerUid !== null && selectedSpawnerUid !== ownSpawner.uid && ownSpawner.fire)) {
      spawnerPressWasSelected = selectedSpawnerUid === ownSpawner.uid;
      selectedSpawnerUid = ownSpawner.uid;
      draggingSpawner = true;
      return true;
    }
    if (selectedSpawnerUid !== null) {
      issueSpawnerRally(selectedSpawnerUid, hover);
      return true;
    }
  }
  if (hover) {
    const castle = match.state.bases.indexOf(cellIndex(hover));
    if (castle >= 0 && foes(match.state).includes(castle)) {
      target = castle;
      return true;
    }
  }
  if (embodied()) return false;
  if (!hover) return true;
  if (walking() && !inReach(match.state, config, me, cellIndex(hover))) return false;
  build();
  return true;
}

/** Each frame while the mouse walks: head for the pointer in one of 8 directions, and stop close to it. */
function steerByMouse() {
  if (!mouseWalk || me < 0) return;
  const to = view.boardAt(mouseWalk.x, mouseWalk.y), sp = match.state.spirits[me];
  let held = { ...STILL };
  if (to && movingBody()) {
    const pos = embodied() && sp.avatar ? sp.avatar : sp;
    const dx = to.x - pos.x / CELL, dy = to.y - pos.y / CELL;
    // An axis counts once it is at least ~0.4 of the other (22.5°), and a quarter-cell from the pointer is close enough.
    if (Math.hypot(dx, dy) > 0.25) {
      held = { x: Math.abs(dx) >= 0.414 * Math.abs(dy) ? Math.sign(dx) : 0, y: Math.abs(dy) >= 0.414 * Math.abs(dx) ? Math.sign(dy) : 0 };
    }
  }
  if (held.x === mouseHeld.x && held.y === mouseHeld.y) return;
  mouseHeld = held;
  syncHeld();
}
function endMouseWalk() {
  if (draggingSpawner) {
    draggingSpawner = false;
    if (selectedSpawnerUid !== null && hover) {
      const spawner = match.state.towers.find((t) => t.uid === selectedSpawnerUid && t.player === me && t.demolish === 0);
      if (spawner && cellIndex(hover) !== spawner.cell) {
        issueSpawnerRally(spawner.uid, hover);
      } else if (spawnerPressWasSelected) {
        selectedSpawnerUid = null;
        say('Spawner unselected.', 1.2);
      } else if (spawner) {
        const label = config.content.towers[spawner.id].label;
        say(`${label} selected — drag or click inside the golden ring to plant a guard flag, or onto an enemy castle to stream-assault.`, 4);
      }
    }
  }
  if (!mouseWalk) return;
  mouseWalk = null;
  mouseHeld = { ...STILL };
  syncHeld();
}

canvas.addEventListener('pointermove', (e) => {
  if (experimentalFirstPerson && !local && !screen && !paused && embodied()) {
    if (document.pointerLockElement === canvas) {
      fpEdgeTurn = 0;
      view.lookBy(e.movementX * 0.0026, -e.movementY * 0.002);
      syncHeld();
    } else {
      // Free mouse-move camera look even without pointer lock (no click-to-drag required!).
      if (lastFpPointer) {
        const dx = e.clientX - lastFpPointer.x;
        const dy = e.clientY - lastFpPointer.y;
        view.lookBy(dx * 0.0044, -dy * 0.0024);
        syncHeld();
      }
      lastFpPointer = { x: e.clientX, y: e.clientY };
      const ratio = e.clientX / Math.max(1, window.innerWidth);
      fpEdgeTurn = ratio < 0.12 ? -((0.12 - ratio) / 0.12) : ratio > 0.88 ? (ratio - 0.88) / 0.12 : 0;
    }
    return;
  }
  point(e);
  if (mouseWalk) mouseWalk = { x: e.clientX, y: e.clientY };
});
canvas.addEventListener('pointerleave', () => {
  lastFpPointer = null;
  fpEdgeTurn = 0;
  if (!controllerActive) hover = null;
});
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('pointerdown', (e) => {
  unlockSfx();
  if (screen) return;
  if (experimentalFirstPerson && !local && !paused && embodied()) {
    if (document.pointerLockElement !== canvas) {
      try { canvas.requestPointerLock?.(); } catch { /* free mouse look continues */ }
    }
    if (e.button === 0) avatarAttack();
    else if (e.button === 2) avatarAbility();
    return;
  }
  point(e);
  if (e.button === 2 && selectedSpawnerUid !== null) {
    selectedSpawnerUid = null;
    draggingSpawner = false;
    say('Cancelled spawner waypoint.', 1.2);
    return;
  }
  // Left builds or aims; a left press out of reach, or holding the right button, walks.
  const walks = e.button === 2 || (e.button === 0 && !buildOrAim());
  if (walks && !local && movingBody() && !paused) {
    mouseWalk = { x: e.clientX, y: e.clientY };
    try { canvas.setPointerCapture(e.pointerId); } catch { /* keep walking without capture */ }
    steerByMouse();
  }
});
canvas.addEventListener('pointerup', endMouseWalk);
canvas.addEventListener('pointercancel', endMouseWalk);
addEventListener('keydown', (e) => {
  unlockSfx();
  if (settings.active || e.metaKey || e.ctrlKey || e.altKey) return;
  const key = e.key.toLowerCase();
  if (key === 'escape' && !e.repeat) {
    if (!screen && selectedSpawnerUid !== null) {
      selectedSpawnerUid = null;
      say('Cancelled spawner waypoint.', 1.2);
      return;
    }
    if (!screen) matchMenu();
    else if (screen === 'match-menu' && !showingResult) resume();
    else if (screen !== 'match-menu' && screen !== 'lobby') $(screen).querySelector<HTMLButtonElement>('[data-back]')?.click();
    return;
  }
  if (e.target instanceof HTMLSelectElement || e.target instanceof HTMLInputElement) return;
  if (screen === 'match-menu' && key === 'r' && !e.repeat && match.state.winner !== null) {
    if (net) restart();
    else startMatch();
    return;
  }
  if (screen || (key === ' ' && e.target instanceof HTMLButtonElement)) return;
  if (local) {
    if (key === 'p' && !e.repeat) togglePause();
    if (key === 'r' && !e.repeat) startMatch();
    return;
  }
  if (key in WALK_KEYS) {
    e.preventDefault();
    keysDown.add(key);
    syncHeld();
    return;
  }
  if (key === 'v' && !e.repeat && config.embodiment) toggleEmbodied();
  if (key === 'f' && !e.repeat) {
    if (config.embodiment && (embodied() || !(config.map.machines ?? []).length)) avatarAttack();
    else startHold();
  }
  if (key === 'g' && !e.repeat && config.embodiment?.ability) avatarAbility();
  if (key === 'q' && !e.repeat) toggleMode();
  if (key === 'e' && !e.repeat && !paused) {
    if (me >= 0 && !hasBase(match.state, me)) act({ type: 'place-base', player: me, ...walkBuildCell(me, hover) });
    else if (embodied() && avatarPowerFor(match.state, config, me)) avatarPower();
    else if (walking()) act({ type: 'build', player: me, tower: selected, ...walkBuildCell(me, hover) });
  }
  if (key === 'c' && !e.repeat) repair();
  if (key === 'x') sell();
  if (key === ' ') { e.preventDefault(); launch(); }
  if (key === 't') cycleTarget();
  if (key === 'p' && !e.repeat) togglePause();
  if (key === 'r' && !e.repeat) restart();
  const card = kitCards()[Number(key) - 1];
  if (card) selected = card.id;
});
addEventListener('keyup', (e) => {
  const key = e.key.toLowerCase();
  if (key === 'f') endHold();
  if (!keysDown.delete(key)) return;
  syncHeld();
});

/** "3/5 Soldiers, 1/3 Knights" in standard play, or stationed/cap (+attacking) counts in garrison scenarios. */
function playerArmyText(s: State, p: Player) {
  if (!config.garrisons?.localDefenders) {
    const parts: string[] = [];
    let totalCap = 0;
    for (const id of Object.keys(s.garrison[p])) {
      const count = s.garrison[p][id] ?? 0;
      const cap = garrisonRoom(s, config, p, id);
      totalCap += cap;
      if (count > 0 || cap > 0) parts.push(`${count}/${cap} ${config.content.troops[id].label}${cap === 1 ? '' : 's'}`);
    }
    return parts.join(', ') || `0/${totalCap} troops`;
  }
  let stationed = 0;
  let marching = 0;
  for (const t of s.troops) {
    if (t.player !== p || t.hp <= 0) continue;
    if (t.role === 'defend' || t.role === 'rally') stationed++;
    else marching++;
  }
  let cap = 0;
  for (const tw of s.towers) {
    if (tw.player === p && tw.demolish === 0) cap += spawnerLocalCap(config, tw.id);
  }
  const base = `${stationed}/${cap} stationed`;
  return marching > 0 ? `${base} (+${marching} attacking)` : base;
}

function winText(winner: number | 'draw') {
  if (winner === 'draw') return 'A draw.';
  const winners = players(match.state).filter((p) => config.teams[p] === winner);
  if (!local && me >= 0 && winner === config.teams[me]) return `${winners.length > 1 ? 'Your team wins!' : 'You win!'}`;
  return `${winners.map(name).join(' and ')} win${winners.length > 1 ? '' : 's'}.`;
}

/** What one tick did, as you see it. */
function react(events: GameEvent[], wasAlive: boolean) {
  view.show(events);
  const why = reasons();
  const hadKill = events.some((e) => e.type === 'death' || e.type === 'tower-destroyed');
  for (const e of events) {
    if (e.type !== 'refused' || !human(e.action.player)) continue;
    if (!local && e.action.player === me && (e.action.type === 'avatar-attack' || e.action.type === 'avatar-ability' || e.action.type === 'avatar-power')) {
      playActionTick();
    }
    const text = e.reason === 'out-of-reach' && e.action.type === 'build'
      ? 'Walk closer, or fly as the wisp (Q): that is out of your spirit\'s reach.'
      : e.reason === 'out-of-reach' && e.action.type === 'spawner-rally'
        ? 'Too far from that spawner — plant the guard flag inside the golden ring (or drag onto an enemy castle to stream-assault).'
        : why[e.reason];
    say(local ? `${name(e.action.player)} · ${text}` : text);
    if (!local && e.action.player === me && e.action.type === 'spirit-mode') {
      spiritModes[me] = match.state.spirits[me].mode;
    }
  }
  for (const e of events) {
    if (e.type === 'avatar-attack' && !local && e.player === me) {
      playAvatarStrike(hadKill);
    } else if (e.type === 'avatar-ability' && !local && e.player === me) {
      playAvatarIgnite();
    } else if (e.type === 'avatar-power') {
      if (!local && e.player === me) {
        if (e.kind === 'wildfire') playWildfire();
        else playQuake();
        const power = avatarPowerFor(match.state, config, e.player);
        const hits: string[] = [];
        if (e.troopsHit > 0) hits.push(`${e.troopsHit} troop${e.troopsHit === 1 ? '' : 's'}`);
        if (e.towersHit > 0) hits.push(`${e.towersHit} building${e.towersHit === 1 ? '' : 's'}`);
        say(hits.length ? `${power?.label ?? 'Spirit Power'} hit ${hits.join(' and ')}!` : `${power?.label ?? 'Spirit Power'} unleashed!`, 2.2);
      }
    } else if (e.type === 'avatar-death' && !local && e.player === me) {
      exitFpPointerLock();
      playAvatarDeath();
      spiritModes[me] = match.state.spirits[me].mode;
      sentHeld = { ...STILL };
      mouseWalk = null;
      mouseHeld = { ...STILL };
      say('Your avatar fell! Recovering at your castle.', 3);
    } else if (e.type === 'avatar-respawn' && !local && e.player === me) {
      playAvatarRespawn();
      say('Your avatar respawned at your castle. Press V to embody.', 3);
    }
  }
  for (const e of events) {
    if (e.type === 'flood') {
      if (e.phase === 'warn') {
        if (!local) playFloodWarn();
        say('Rising tide! Riverbanks will flood in 4s — move to bridges and high ground!', 4);
      } else if (e.phase === 'flooded') {
        if (!local) playFloodSurge();
        say('High tide! Riverbanks are flooded — bridges remain open.', 3.5);
      } else if (e.phase === 'receded') {
        say('Floodwaters receded — riverbanks are open again.', 2.8);
      }
    } else if (e.type === 'firestorm-warning' && !local) {
      playFireWarning();
      say('Firestorm incoming! Red tiles mark the danger zone — only a few will get struck!', 4);
    } else if (e.type === 'firestorm-impact' && !local) {
      playFireWarning();
    } else if (e.type === 'fire' && e.kind === 'extinguished' && !local && e.player === me) {
      playExtinguish();
      say('Fire extinguished!', 2);
    } else if (e.type === 'repaired' && !local && e.player === me) {
      playRepair();
      say(`Repaired +${e.amount} HP (-${e.cost}g)`, 1.6);
    } else if (e.type === 'base-placed') {
      if (!local) playBasePlaced();
      if (!local && e.player === me) say(`Castle planted! ${matchHint(!!net)}`, 6);
      else if (!local) say(`${name(e.player)} planted their castle!`, 2.5);
    }
  }
  for (const e of events) {
    if (e.type !== 'spawner-rally' || !human(e.player)) continue;
    if (e.target !== undefined) say(`Spawner set to stream-assault ${name(e.target)}!`, 2.5);
    else if (e.cell !== undefined) say('Guard flag planted — spawner defenders will march there.', 2.5);
    else say('Spawner guard flag reset.', 1.8);
  }
  for (const e of events) {
    if (e.type !== 'garrison-order' || !human(e.player)) continue;
    const troopsWord = `${e.count} defender${e.count === 1 ? '' : 's'}`;
    if (e.order === 'rally') say(`Rallied ${troopsWord}.`, 1.8);
    else if (e.order === 'defend') say(`Recalled ${troopsWord} to station.`, 1.8);
    else if (e.order === 'assault' && e.target !== undefined) say(`Sent ${troopsWord} to assault ${name(e.target)}.`, 1.8);
  }
  for (const e of events) {
    if (e.type !== 'machine') continue;
    const label = config.content.machines[config.map.machines![e.machine].kind].label;
    say(e.open ? `The ${label.toLowerCase()} opens: the causeway is cut, and two fords rise from the channel.` : `The ${label.toLowerCase()} closes: the causeway runs straight across again.`, 4);
  }
  // The first time your body comes within reach of a wheel, say how to turn it.
  const nearWheel = !local && me >= 0 && wheelInReach(me);
  if (nearWheel && !wheelHinted) {
    wheelHinted = true;
    say(`Hold F (or ${BUTTON_LABELS[soloProfile.bindings.hold]} on a controller) to turn the wheel. Other spirits at it push the other way.`, 5);
  }
  if (!local && wasAlive && !alive(match.state, me)) say('Your castle has fallen! Your buildings are ruins now. Watch how it ends.', 6);
  if (match.state.winner !== null) say(winText(match.state.winner), 1e6);
}

// ---------- Controller ----------

function availableGamepads() {
  try { return navigator.getGamepads?.() ?? []; }
  catch { return []; } // Gamepad access can be blocked in an embedded page.
}

function readController(now: number) {
  const input = gamepad.poll(availableGamepads(), now, soloProfile);
  if (!input && controllerActive && !screen) {
    controllerActive = false;
    hover = null;
    stopWalking();
    settings.close();
    if (!net && !paused && match.state.winner === null) {
      togglePause();
      say('Controller disconnected. Reconnect to resume, or press P.', 1e6);
    }
  }
  controllerHelp.hidden = !!screen || !input;
  if (!input?.ready) {
    controllerHelp.textContent = 'Release the controller buttons and center the stick.';
    return;
  }

  if (settings.active) {
    settings.handle(input.pressed, input.move);
    return;
  }
  if (screen) {
    if (screen === 'match-menu' && !showingResult && input.pressed.some((button) => button === soloProfile.bindings.pause || button === BACK_BUTTON)) {
      resume();
    } else {
      menu.handle(input.pressed, input.move);
    }
    return;
  }
  const { bindings } = soloProfile;
  const pressed = (button: number) => input.pressed.includes(button);
  const ended = match.state.winner !== null;
  const label = (button: number) => BUTTON_LABELS[button];
  const towerButtons = [bindings.previous, bindings.next].map(label).join(' · ');
  const wheelHelp = config.map.machines?.length ? ` · ${label(bindings.hold)}  Hold wheel` : '';
  const embodyHelp = config.embodiment ? ` · ${label(bindings.hold)}  Embody` : '';
  const igniteHelp = config.embodiment?.ability ? ` · ${label(bindings.sell)}  Ignite` : '';
  const activePower = me >= 0 ? avatarPowerFor(match.state, config, me) : null;
  const powerHelp = activePower ? ` · ${label(bindings.next)}  ${activePower.label}` : '';
  const pauseHelp = ` · ${label(bindings.pause)}  Menu`;
  const help = ended
    ? `${label(bindings.restart)}  ${net ? 'Lobby' : 'Play again'}`
    : paused
      ? `${label(bindings.pause)}  Resume · ${label(bindings.restart)}  Restart`
      : embodied()
        ? `Stick / D-pad  Move · ${label(bindings.build)}  Strike${igniteHelp}${powerHelp} · ${label(bindings.launch)}  Launch · ${label(bindings.mode)}  Spirit${pauseHelp}`
        : walking()
          ? `Stick / D-pad  Walk · ${towerButtons}  Tower · ${label(bindings.build)}  Build here · ${label(bindings.sell)}  Sell nearby${wheelHelp}${embodyHelp} · ${label(bindings.mode)}  Fly · ${label(bindings.launch)}  Launch${pauseHelp}`
          : `Stick / D-pad  Fly · ${towerButtons}  Tower · ${label(bindings.build)}  Build or aim · ${label(bindings.launch)}  Launch · ${label(bindings.mode)}  Walk${embodyHelp}${pauseHelp}`;
  const helpWithSettings = `${help} · View / Create  Settings`;
  if (controllerHelp.textContent !== helpWithSettings) controllerHelp.textContent = helpWithSettings;

  if (pressed(SETTINGS_BUTTON)) {
    settings.open(soloProfile);
    return;
  }
  const tower = Number(pressed(bindings.next)) - Number(pressed(bindings.previous));
  // Holding a wheel lasts while the button is down.
  if (padHolding && !input.down.includes(bindings.hold)) { padHolding = false; endHold(); }
  if (input.held.x !== padHeld.x || input.held.y !== padHeld.y) {
    padHeld = input.held;
    if (movingBody()) { controllerActive = true; syncHeld(); }
  }
  if (!input.move && !input.pressed.some((button) => Object.values(bindings).includes(button))) return;
  if (!controllerActive && hover) cursor = hover;
  controllerActive = true;
  hover = cursor;
  if (pressed(bindings.restart) && (paused || ended)) {
    restart();
    return;
  }
  if (pressed(bindings.pause)) {
    matchMenu();
    return;
  }
  if (paused || ended) return;

  if (pressed(bindings.mode)) toggleMode();
  // The hold button turns a wheel in reach; anywhere else, in an embodiment scenario, it enters or leaves your avatar.
  if (pressed(bindings.hold)) {
    if (config.embodiment && !wheelInReach(me)) toggleEmbodied();
    else if (walking()) { startHold(); padHolding = holdingWheel; }
  }
  if (input.move && !movingBody()) {
    const { width, height } = match.state;
    cursor = {
      x: Math.min(width - 1, Math.max(0, cursor.x + input.move.x)),
      y: Math.min(height - 1, Math.max(0, cursor.y + input.move.y)),
    };
    hover = cursor;
  }
  if (tower && !embodied()) {
    const kit = kitCards();
    const index = kit.findIndex((card) => card.id === selected);
    selected = kit[(index + tower + kit.length) % kit.length].id;
  }
  if (pressed(bindings.target)) cycleTarget();
  if (pressed(bindings.launch)) launch();
  if (embodied()) {
    // You can't build or sell from inside the avatar, so those buttons fight instead.
    if (pressed(bindings.build)) avatarAttack();
    if (pressed(bindings.sell)) avatarAbility();
    if (pressed(bindings.next)) avatarPower();
  } else if (pressed(bindings.sell)) {
    if (walking()) act({ type: 'sell', player: me, ...walkSellCell(me) });
    else say('Walk next to a building to sell it (press mode to walk).');
  } else if (pressed(bindings.build)) {
    if (me >= 0 && !hasBase(match.state, me)) act({ type: 'place-base', player: me, ...bodyCell(me) });
    else if (walking()) act({ type: 'build', player: me, tower: selected, ...bodyCell(me) });
    else buildOrAim();
  }
}

function readLocalControllers(now: number) {
  const inputs = controllers.poll(now, profileFor, inLocalSetup());
  const disconnect = controllers.disconnected();
  const owner = settings.owner ?? me;
  if (settings.active && controllers.seat(owner) === -1) settings.close();
  const hostBindings = profileFor(me).bindings;
  const label = (key: keyof typeof hostBindings) => BUTTON_LABELS[hostBindings[key]];
  const joining = inLocalSetup();
  const menuOwner = seats.findIndex((_, p) => (controllers.seat(p) ?? -1) >= 0);
  controllerHelp.hidden = !!screen;
  const help = disconnect
    ? 'Controller disconnected · Press A / Cross on a controller to reclaim the seat'
    : paused
      ? `${label('pause')}  Menu · ${label('restart')}  Restart · P  Resume`
      : `Stick / D-pad  Move · ${label('pause')}  Menu · View / Create  Open your controls`;
  if (controllerHelp.textContent !== help) controllerHelp.textContent = help;
  const modal = settings.active;
  for (const { pad, device, input } of inputs) {
    if (!input.ready) continue;
    const pressed = (button: number) => input.pressed.includes(button);
    if (modal) {
      if (device.seat === owner) settings.handle(input.pressed, input.move);
      continue;
    }
    if (settings.active) break;
    if (device.seat === undefined) {
      if (pressed(SELECT_BUTTON)) {
        controllers.claim(pad.index, joining);
        if (joining) drawSetup();
      }
      continue;
    }
    const player = device.seat;
    const seat = seats[player];
    const profile = profileFor(player);
    const { bindings } = profile;
    if (pressed(SETTINGS_BUTTON)) {
      settings.open(profile, player);
      break;
    }
    const turn = Number(pressed(bindings.next)) - Number(pressed(bindings.previous));
    if (joining && turn) {
      const ids = Object.keys(spiritsFor(activeScenario));
      localSpirits[player] = ids[(ids.indexOf(localSpirits[player]) + turn + ids.length) % ids.length];
      preview(choice);
      continue;
    }
    if (screen && player === menuOwner && (input.pressed.length || input.move)) {
      if (pressed(bindings.pause) && joining) startMatch();
      else if ((pressed(bindings.pause) || pressed(BACK_BUTTON)) && screen === 'match-menu' && !showingResult) resume();
      else menu.handle(input.pressed, input.move);
      break;
    }
    if (player === me) {
      if (pressed(bindings.pause)) { matchMenu(); break; }
      if (pressed(bindings.restart) && (paused || match.state.winner !== null)) { startMatch(); break; }
    }
    if (screen || disconnect || paused || match.state.winner !== null || !alive(match.state, player)) continue;
    const { width, height } = match.state;
    const { move, held } = input;
    if (pressed(bindings.mode)) {
      const next: SpiritMode = walking(player) ? 'cursor' : 'walk';
      spiritModes[player] = next;
      queued.push({ type: 'spirit-mode', player, mode: next });
      seat.held = { ...STILL };
      seat.holding = false;
      if (next === 'cursor') seat.cursor = bodyCell(player);
    }
    // Holding a wheel lasts while the button is down; holding stops the body, so the stick counts afresh after.
    if (seat.holding && !input.down.includes(bindings.hold)) { seat.holding = false; queued.push(letGo(player)); seat.held = { ...STILL }; }
    if (pressed(bindings.hold) && walking(player) && !seat.holding) {
      const grab = grabWheel(player);
      if (grab) { seat.holding = true; queued.push(grab); seat.held = { ...STILL }; }
    }
    if (walking(player) && !seat.holding) {
      if (held.x !== seat.held.x || held.y !== seat.held.y) {
        seat.held = held;
        queued.push({ type: 'spirit-move', player, ...held });
      }
    } else if (move) {
      seat.cursor = {
        x: Math.max(0, Math.min(width - 1, seat.cursor.x + move.x)),
        y: Math.max(0, Math.min(height - 1, seat.cursor.y + move.y)),
      };
    }
    if (turn) {
      const kit = kitOf(player);
      seat.selected = kit[(kit.indexOf(seat.selected) + turn + kit.length) % kit.length];
    }
    if (pressed(bindings.target)) {
      const options = foes(match.state, player);
      if (options.length) seat.target = options[(options.indexOf(seat.target) + 1) % options.length];
    }
    const aim = seat.target;
    if (pressed(bindings.launch) && aim >= 0) queued.push({ type: 'launch', player, target: aim });
    if (pressed(bindings.sell)) {
      if (walking(player)) queued.push({ type: 'sell', player, ...walkSellCell(player) });
      else say(`${name(player)} · Walk next to a building to sell it.`);
    } else if (pressed(bindings.build)) {
      if (!hasBase(match.state, player)) queued.push({ type: 'place-base', player, ...bodyCell(player) });
      // Flying, A builds at the wisp; walking, where the body stands.
      else queued.push({ type: 'build', player, tower: seat.selected, ...(walking(player) ? bodyCell(player) : seat.cursor) });
    }
  }
  if (inLocalSetup()) drawSetup();
}

addEventListener('blur', suspendControllers);
document.addEventListener('visibilitychange', suspendControllers);

// ---------- Online: the lobby and the connection ----------

const roomScenarioSelect = $('room-scenario') as HTMLSelectElement;
populateScenarios(roomScenarioSelect);
roomScenarioSelect.onchange = () => {
  if (!room?.host) return;
  const nextScenario = roomScenarioSelect.value;
  if (!isScenario(nextScenario)) return;
  const nextChoice = scenarioSupports(nextScenario, room.map, room.mode)
    ? { map: room.map, mode: room.mode }
    : scenarioDefaultChoice(nextScenario);
  net?.send({ t: 'setup', scenario: nextScenario, ...nextChoice });
};

const roomPicker = createMapPicker($('room-map') as HTMLSelectElement, $('room-mode') as HTMLSelectElement, (setup) => {
  net?.send({ t: 'setup', scenario: room?.scenario ?? defaultScenarioId, ...setup });
}, scenarioChoices(defaultScenarioId));

const lobbySettings = createLobbySettings((settings) => net?.send({ t: 'settings', settings }));

function updateRoomStatus(text: string) {
  roomStatus = text;
  $('room-status').textContent = text;
  if (screen === 'match-menu' && net) {
    $('match-note').textContent = text || (!room?.host && match.state.winner !== null ? 'Waiting for the host to return everyone to the room.' : '');
  }
}

function drawLobby() {
  if (!room || room.phase !== 'lobby') return;
  const firstUpdate = $('room-controls').hidden;
  $('room-controls').hidden = false;
  $('room-controls').inert = false;
  if (roomScenarioSelect.dataset.scenario !== room.scenario) {
    roomScenarioSelect.dataset.scenario = room.scenario;
    if (isScenario(room.scenario)) roomPicker.setChoices(scenarioChoices(room.scenario));
  }
  roomScenarioSelect.value = room.scenario;
  roomScenarioSelect.disabled = !room.host;
  roomPicker.show(room);
  lobbySettings.show(room.settings, room.host, room.scenario);
  ($('room-map') as HTMLSelectElement).disabled = !room.host;
  ($('room-mode') as HTMLSelectElement).disabled = !room.host;
  $('start').hidden = !room.host;
  const bots = botNote(room.seats.filter((seat) => !seat.name || !seat.online).length);
  $('lobby-note').textContent = [seatNotice, room.host ? '' : 'Waiting for the host to start.', bots].filter(Boolean).join(' ');
  const list = $('seats');
  const focused = list.contains(document.activeElement) ? document.activeElement?.id : null;
  const roomSpirits = spiritsFor(room.scenario);
  list.replaceChildren();
  room.seats.forEach((seat, p) => {
    const occupant = seat.name ? `${seat.name}${p === room!.you ? ' (you)' : ''}${seat.online ? '' : ' · away'}` : 'Bot';
    const row = seatRow(list, p, modes[room!.mode].teams[p], occupant);
    if (p === room!.you) {
      row.append(seatSpirit('room-spirit', 'Your spirit', seat.spirit, roomSpirits, (spirit) => net!.send({ t: 'spirit', spirit })));
      row.append(seatButton(p, 'Watch', null));
    } else if (seat.name) row.append(` · ${roomSpirits[seat.spirit]?.label ?? seat.spirit}`);
    if (!seat.name) row.append(seatButton(p, 'Sit here', p));
  });
  if (focused) (document.getElementById(focused) ?? $('copy-link')).focus();
  $('watching').textContent = room.watching.length ? `Watching: ${room.watching.join(', ')}` : '';
  if (screen !== 'lobby' || firstUpdate) showScreen('lobby', room.host ? 'copy-link' : 'name');
}

function seatButton(p: Player, text: string, seat: number | null) {
  return Object.assign(document.createElement('button'), {
    id: `room-seat-${p}`,
    textContent: text,
    ariaLabel: `${text} · Seat ${p + 1}`,
    onclick: () => { seatNotice = ''; net!.send({ t: 'sit', seat }); },
  });
}

function onServer(m: ServerMessage) {
  if (m.t === 'room') {
    const spirits = m.seats.map((seat) => seat.spirit);
    const lobbyChanged = !room || room.scenario !== m.scenario || room.map !== m.map || room.mode !== m.mode || room.phase !== m.phase || JSON.stringify(room.settings) !== JSON.stringify(m.settings) || room.seats.some((seat, p) => seat.spirit !== spirits[p]);
    if (room && room.mode !== m.mode && room.you !== null && m.you === null) {
      seatNotice = 'The host changed the format. Choose an open seat to play.';
    } else if (m.you !== null) {
      seatNotice = '';
    }
    const previousSeat = me;
    room = m;
    me = m.you ?? -1;
    if (m.phase === 'lobby' && lobbyChanged) {
      lock = null;
      if (scenarioSupports(m.scenario, m.map, m.mode)) {
        let base: Config;
        try { base = configForScenario(m.scenario, m, m.settings); }
        catch { base = configForScenario(m.scenario, m); }
        const available = Object.keys(base.content.spirits);
        const validSpirits = spirits.map((id, p) => (Object.hasOwn(base.content.spirits, id) ? id : available[p % available.length]));
        const previewCfg = withMapSeed(withSpirits(base, validSpirits), 42);
        show(new Match(previewCfg), previewCfg, themeFor(m.scenario));
      }
    }
    else if (m.phase === 'playing' && lock && previousSeat !== me) {
      // A reconnect gets the match before its seat. Refresh the local kit, aim and cursor for the confirmed seat.
      show(lock.match, lock.config, themeFor(m.scenario));
    } else buildBadges();
    drawLobby();
  } else if (m.t === 'start') {
    if (!scenarioSupports(m.scenario, m.map, m.mode)) {
      updateRoomStatus(`This scenario or map is unavailable in this build (${m.scenario} / ${m.map}). Refresh the page to update.`);
      $('room-controls').hidden = true;
      showScreen('lobby', 'leave-room');
      return;
    }
    let started: Config;
    try {
      started = configForScenario(m.scenario, m, m.settings);
    } catch (error) {
      updateRoomStatus(error instanceof Error ? error.message : 'Match settings are not valid for this scenario.');
      showScreen('lobby', 'leave-room');
      return;
    }
    const reconnecting = !!lock;
    lock = new Lockstep(m, started);
    owed = 0;
    show(lock.match, lock.config, themeFor(m.scenario));
    if (!reconnecting || screen !== 'match-menu') showScreen(null);
    say(me >= 0 ? matchHint(true) : 'You are watching this match.', 8);
  } else if (m.t === 'turn') {
    lock?.receive(m);
  } else if (m.t === 'desync') {
    say('Out of sync with the other players. Please press "Copy bug report" and post it in a GitHub issue.', 1e6);
  } else if (m.t === 'error') {
    updateRoomStatus(m.message);
    $('room-controls').hidden = true;
    showScreen('lobby', 'leave-room');
  }
}

if (roomCode) {
  $('room-code').textContent = roomCode;
  updateRoomStatus('Connecting…');
  showScreen('lobby', 'leave-room');
  let saved = '';
  try { saved = localStorage.getItem('name') ?? ''; } catch { /* no storage */ }
  const nameInput = $('name') as HTMLInputElement;
  nameInput.maxLength = MAX_NAME;
  nameInput.value = saved || `Player ${Math.floor(Math.random() * 90) + 10}`;
  try { localStorage.setItem('name', nameInput.value); } catch { /* no storage */ }
  nameInput.onchange = () => {
    try { localStorage.setItem('name', nameInput.value); } catch { /* no storage */ }
    net!.send({ t: 'name', name: nameInput.value });
  };
  $('start').onclick = () => net!.send({ t: 'start' });
  $('copy-link').onclick = async () => {
    try { await navigator.clipboard.writeText(location.href); updateRoomStatus('Invite link copied.'); }
    catch { prompt('Send your friends this link:', location.href); }
  };
  $('pause').hidden = true;
  net = connect(roomCode, nameInput.value, onServer, (connected, why) => {
    if (connected) {
      if (roomStatus.startsWith('Connection lost')) say('Back online.', 2);
      updateRoomStatus('');
    } else {
      const text = why && why !== 'Disconnected' ? why : why ? roomStatus || why : 'Connection lost. Reconnecting…';
      updateRoomStatus(text);
      $('room-controls').inert = true;
      lobbySettings.disconnected();
      if (why) {
        $('room-controls').hidden = true;
        lock = null;
        showScreen('lobby', 'leave-room');
      } else if (!screen) {
        say(text, 1e6);
      }
    }
  });
  me = -1;
  show(match, config);
} else {
  try {
    const savedScenario = localStorage.getItem('scenario');
    if (savedScenario && isScenario(savedScenario)) soloScenario = savedScenario;
    const map = localStorage.getItem('map'), mode = localStorage.getItem('mode');
    if (map && mode && scenarioSupports(soloScenario, map, mode)) soloChoice = { map, mode };
    else if (soloScenario === defaultScenarioId && isMode(mode)) soloChoice = { map: mapFor(mode), mode };
    else soloChoice = scenarioDefaultChoice(soloScenario);
    const savedSettings = localStorage.getItem('soloSettings');
    if (savedSettings) soloSettings = parseMatchSettings(JSON.parse(savedSettings), scenarioContent(soloScenario));
  } catch { /* use the default */ }
  goHome();
  if (roomParam !== null) {
    showScreen('online-menu', 'invite');
    $('join-error').textContent = 'This invite has an invalid room code.';
  }
}

// ---------- The loop ----------

const TICK = 1 / TICKS_PER_SECOND;
let last = performance.now();
function loop(now: number) {
  const seconds = Math.min((now - last) / 1000, 0.25);
  last = now;
  if (!document.hidden && document.hasFocus()) {
    if (local) readLocalControllers(now);
    else readController(now);
    if (experimentalFirstPerson && !local && embodied() && !paused && !screen) {
      const keyTurn = (keysDown.has('arrowright') ? 1 : 0) - (keysDown.has('arrowleft') ? 1 : 0);
      const turn = keyTurn || (document.pointerLockElement === canvas ? 0 : fpEdgeTurn * 1.15);
      if (turn) {
        view.lookBy(turn * 2.4 * seconds, 0);
        syncHeld();
      }
    }
    if (!local && !(experimentalFirstPerson && embodied())) steerByMouse();
  }
  // The controller settings pause an offline game; online, the match carries on.
  const suspended = !net && (paused || !!screen || settings.active || controllers.disconnected());
  if (lock) runOnline(seconds);
  else if (!net && !suspended) runOffline(seconds);
  if ((!screen || (screen === 'match-menu' && !showingResult)) && match.state.winner !== null) matchMenu();
  draw(now, suspended ? 0 : seconds);
  requestAnimationFrame(loop);
}

/** Offline: fixed ticks however fast the screen draws. Time spent in a hidden tab is dropped. */
function runOffline(seconds: number) {
  owed += seconds;
  while (owed >= TICK) {
    owed -= TICK;
    if (match.state.winner !== null) continue;
    const wasAlive = alive(match.state, me);
    react(match.step([...queued.splice(0), ...bots.flatMap((bot, p) => human(p) ? [] : bot(match.state, config))]), wasAlive);
  }
}

/**
 * Online: run confirmed ticks smoothly at 60 Hz instead of bursting whole turns on one frame.
 * If we fall well behind (a hidden tab, a reconnect, a slow frame) we race through the backlog without drawing effects.
 */
function runOnline(seconds: number) {
  const pace = paceOnline(seconds, lock!.behind, owed, TICKS_PER_SECOND);
  owed = pace.owed;
  for (let i = 0; i < pace.steps; i++) {
    const wasAlive = me >= 0 && alive(match.state, me);
    const result = lock!.step();
    if (!result) break;
    if (result.report) net!.send({ t: 'fingerprint', ...result.report });
    if (pace.racing) { if (match.state.winner !== null) say(winText(match.state.winner), 1e6); }
    else react(result.events, wasAlive);
  }
  if (pace.racing && lock!.behind <= ONLINE_RACE_BEHIND) caughtUp();
}

/**
 * After racing through a backlog (a reconnect or a hidden tab), trust the match again for your spirit:
 * its mode, and a stop if it is still walking a direction you no longer hold.
 */
function caughtUp() {
  if (me < 0) return;
  const sp = match.state.spirits[me];
  spiritModes[me] = sp.mode;
  sentHeld = { x: sp.dx, y: sp.dy };
  if (sp.mode === 'walk' || sp.mode === 'embodied') syncHeld();
}

function drawEmbodimentControls(s: State) {
  if (local || !config.embodiment) return;
  const toggleBtn = $('embody-toggle') as HTMLButtonElement;
  const attackBtn = $('avatar-attack') as HTMLButtonElement;
  const abilityBtn = $('avatar-ability') as HTMLButtonElement;
  const powerBtn = $('avatar-power') as HTMLButtonElement;
  const sp = me >= 0 ? s.spirits[me] : undefined;
  const av = sp?.avatar;
  const power = me >= 0 ? avatarPowerFor(s, config, me) : null;
  powerBtn.hidden = !power;
  const canAct = me >= 0 && alive(s, me) && hasBase(s, me) && s.winner === null && !!av;
  if (!canAct || !av || !sp) {
    toggleBtn.disabled = attackBtn.disabled = abilityBtn.disabled = powerBtn.disabled = true;
    toggleBtn.setAttribute('aria-pressed', 'false');
    return;
  }
  if (av.status === 'dead') {
    const secs = Math.max(1, Math.ceil(av.respawnTimer / TICKS_PER_SECOND));
    const label = `Respawn ${secs}s`;
    if (toggleBtn.dataset.state !== label) {
      toggleBtn.dataset.state = label;
      toggleBtn.textContent = label;
    }
    toggleBtn.disabled = true;
    toggleBtn.setAttribute('aria-pressed', 'false');
    attackBtn.disabled = true;
    abilityBtn.disabled = true;
    powerBtn.disabled = true;
    return;
  }
  const isEmbodied = sp.mode === 'embodied' && av.status === 'active';
  const stateKey = isEmbodied ? 'spirit' : 'embody';
  if (toggleBtn.dataset.state !== stateKey) {
    toggleBtn.dataset.state = stateKey;
    toggleBtn.replaceChildren(isEmbodied ? 'Spirit ' : 'Embody ', Object.assign(document.createElement('kbd'), { textContent: 'V' }));
  }
  toggleBtn.disabled = false;
  toggleBtn.setAttribute('aria-pressed', String(isEmbodied));

  const emb = config.embodiment!;
  const strikeTarget = isEmbodied ? (avatarAttackTarget(s, config, me) ?? avatarAttackTowerTarget(s, config, me)) : null;
  const igniteTarget = isEmbodied && emb.ability === 'ignite' ? avatarIgniteTarget(s, config, me) : null;

  // Strike F visual cooldown bar + ready target highlight
  const strikeFrac = av.attackCooldown > 0 ? av.attackCooldown / Math.max(1, emb.attackCooldownTicks) : 0;
  attackBtn.style.setProperty('--cd', strikeFrac.toFixed(3));
  attackBtn.dataset.ready = String(isEmbodied && av.attackCooldown === 0 && !!strikeTarget);
  attackBtn.disabled = !isEmbodied || av.attackCooldown > 0;

  // Ignite G visual cooldown bar + live tenths-of-a-second countdown + target highlight
  const igniteMax = Math.max(1, emb.abilityCooldownTicks ?? 1);
  const igniteFrac = av.abilityCooldown > 0 ? av.abilityCooldown / igniteMax : 0;
  abilityBtn.style.setProperty('--cd', igniteFrac.toFixed(3));
  abilityBtn.dataset.ready = String(isEmbodied && av.abilityCooldown === 0 && !!igniteTarget);
  const igniteKey = av.abilityCooldown > 0 ? `cd-${Math.ceil(av.abilityCooldown / 6)}` : 'ready';
  if (abilityBtn.dataset.state !== igniteKey) {
    abilityBtn.dataset.state = igniteKey;
    if (av.abilityCooldown > 0) abilityBtn.textContent = `Ignite ${(av.abilityCooldown / TICKS_PER_SECOND).toFixed(1)}s`;
    else abilityBtn.replaceChildren('Ignite ', Object.assign(document.createElement('kbd'), { textContent: 'G' }));
  }
  abilityBtn.disabled = !isEmbodied || av.abilityCooldown > 0;

  // Spirit AoE Power E visual cooldown bar + countdown
  if (power) {
    const cd = av.powerCooldown ?? 0;
    const powerFrac = cd > 0 ? cd / Math.max(1, power.cooldownTicks) : 0;
    powerBtn.style.setProperty('--cd', powerFrac.toFixed(3));
    powerBtn.dataset.ready = String(isEmbodied && cd === 0);
    const powerKey = cd > 0 ? `${power.label}-${Math.ceil(cd / TICKS_PER_SECOND)}` : `${power.label}-ready`;
    if (powerBtn.dataset.state !== powerKey) {
      powerBtn.dataset.state = powerKey;
      if (cd > 0) powerBtn.textContent = `${power.label} ${Math.ceil(cd / TICKS_PER_SECOND)}s`;
      else powerBtn.replaceChildren(`${power.label} `, Object.assign(document.createElement('kbd'), { textContent: 'E' }));
    }
    powerBtn.disabled = !isEmbodied || cd > 0;
  }

  // First-person peripheral HUD (HP bar + Strike / Ignite / Power cooldown chips)
  const showFpHud = !screen && isEmbodied && view.isFirstPerson();
  $('fp-hud').hidden = !showFpHud;
  if (showFpHud) {
    const hpRatio = Math.max(0, Math.min(1, av.hp / emb.maxHealth));
    const hpFill = $('fp-hp-fill');
    hpFill.style.width = `${(hpRatio * 100).toFixed(1)}%`;
    hpFill.style.background = hpRatio > 0.5 ? '#69f0ae' : hpRatio > 0.25 ? '#ffd166' : '#ff595e';
    $('fp-hp-text').textContent = `HP ${av.hp} / ${emb.maxHealth}`;

    const setChip = (id: string, cdTicks: number, maxTicks: number, hot: boolean, decimals: boolean) => {
      const chip = $(id);
      const frac = cdTicks > 0 ? cdTicks / Math.max(1, maxTicks) : 0;
      (chip.querySelector('.fp-cd-fill') as HTMLElement).style.width = `${(frac * 100).toFixed(1)}%`;
      chip.dataset.state = cdTicks > 0 ? 'cooling' : hot ? 'hot' : 'ready';
      chip.querySelector('.fp-cd-time')!.textContent = cdTicks > 0
        ? (decimals ? `${(cdTicks / TICKS_PER_SECOND).toFixed(1)}s` : `${Math.ceil(cdTicks / TICKS_PER_SECOND)}s`)
        : hot ? 'HIT' : 'RDY';
    };
    setChip('fp-cd-strike', av.attackCooldown, emb.attackCooldownTicks, !!strikeTarget, true);
    $('fp-cd-ignite').hidden = emb.ability !== 'ignite';
    if (emb.ability === 'ignite') setChip('fp-cd-ignite', av.abilityCooldown, igniteMax, !!igniteTarget, true);
    $('fp-cd-power').hidden = !power;
    if (power) {
      $('fp-cd-power-label').replaceChildren(`${power.label.split(' ')[0]} `, Object.assign(document.createElement('kbd'), { textContent: 'E' }));
      setChip('fp-cd-power', av.powerCooldown ?? 0, power.cooldownTicks, false, false);
    }
  }
}

let hoverCheckKey = '';
let hoverCheckOk = false;
function cachedCanBuild(s: State, player: Player, tower: string, cell: Cell | null): boolean {
  if (!cell) return false;
  const key = `${s.tick}|${player}|${tower}|${cell.x},${cell.y}|${s.gold[player]}|${s.towers.length}`;
  if (key !== hoverCheckKey) {
    hoverCheckKey = key;
    hoverCheckOk = !checkBuild(s, config, player, tower, cell.x, cell.y);
  }
  return hoverCheckOk;
}

function draw(now: number, seconds: number) {
  const s = match.state;
  if (!foes(s).includes(target)) { target = -1; cycleTarget(); }
  for (const { p, el, text } of badges) {
    if (local) {
      drawLocalSeat(p, el, text);
      continue;
    }
    const gold = p === me ? ` · ● ${s.gold[p]} gold` : '';
    const modeLabel = s.spirits[p].mode === 'cursor' ? ' (flying)' : s.spirits[p].mode === 'embodied' ? ' (embodied)' : '';
    const spirit = `${spiritLabel(p)}${modeLabel}`;
    const av = config.embodiment ? s.spirits[p].avatar : undefined;
    const avatarStatus = av
      ? av.status === 'dead'
        ? ` · Respawn ${Math.max(1, Math.ceil(av.respawnTimer / TICKS_PER_SECOND))}s`
        : ` · Avatar ${av.hp}/${config.embodiment!.maxHealth}`
      : '';
    text.textContent = !alive(s, p)
      ? 'fallen'
      : !hasBase(s, p)
        ? `${spirit} · scouting base…${gold}`
        : `${spirit} · ♥ ${s.baseHealth[p]}${gold} · ⚔ ${playerArmyText(s, p)}${avatarStatus}`;
    el.classList.toggle('target', p === target);
    el.classList.toggle('fallen', !alive(s, p));
  }
  drawEmbodimentControls(s);
  const scouting = !screen && !local && me >= 0 && alive(s, me) && !hasBase(s, me) && !!config.basePlacement;
  for (const c of cards) {
    c.button.setAttribute('aria-pressed', String(c.id === selected));
    c.button.classList.toggle('poor', me < 0 || scouting || s.gold[me] < config.content.towers[c.id].cost);
  }
  if (scouting && now > messageUntil && config.basePlacement) {
    const remain = Math.max(0, Math.ceil((config.basePlacement.timeoutTicks - s.tick) / TICKS_PER_SECOND));
    $('message').textContent = `Scout the map! Walk & click (or press E) to plant your castle — ${remain}s`;
  } else if (now > messageUntil) {
    $('message').textContent = '';
  }
  // Flying, the cursor is the wisp. Walking, it shows where you would build: the pointed cell if in reach,
  // or with a controller, where you stand. Embodied mode hides build/sell hover highlights.
  const aimCell = me < 0 || !alive(s, me) || embodied() || selectedSpawnerUid !== null ? null
    : !walking() ? hover
      : controllerActive ? bodyCell(me)
        : hover && inReach(s, config, me, cellIndex(hover)) ? hover : null;
  const own = !scouting && aimCell && s.towers.find((t) => t.cell === aimCell.y * s.width + aimCell.x);
  const def = config.content.towers[own ? own.id : selected];
  const ok = me >= 0 && (scouting
    ? !!aimCell && checkPlaceBase(s, config, me, aimCell.x, aimCell.y) === null
    : (!!own || cachedCanBuild(s, me, selected, aimCell)));
  const ringRange = scouting ? config.rules.buildRadius : def.kind === 'shooter' ? def.range / 1000 : 0;
  for (let p = 0; p < PLAYER_COLORS.length; p++) {
    if (local && p < seats.length) continue;
    const active = !screen && !local && p === me;
    view.highlight(p, active ? aimCell : null, ok, ringRange, active && target >= 0 ? s.bases[target] : -1);
  }
  const locals: LocalSpirit[] = screen ? [] : local
    ? seats.flatMap((seat, player) => (human(player) ? [{ player, wisp: walking(player) ? null : seat.cursor }] : []))
    : me >= 0 ? [{ player: me, wisp: movingBody() ? null : aimCell }] : [];
  const showFp = !screen && !local && embodied() && view.isFirstPerson();
  $('fp-crosshair').hidden = !showFp;
  if (!showFp) $('fp-hud').hidden = true;
  view.setSpawnerSelection(screen || local || embodied() ? null : selectedSpawnerUid, hover);
  view.draw(s, config, seconds, screen || local || me < 0 ? null : me, locals);
}
function drawLocalSeat(p: Player, el: HTMLElement, text: HTMLElement) {
  const s = match.state;
  const seat = seats[p];
  const options = foes(s, p);
  if (!options.includes(seat.target)) seat.target = options[0] ?? -1;
  const occupied = human(p);
  const tower = seat.selected;
  const flying = s.spirits[p].mode === 'cursor' ? ' (flying)' : '';
  el.querySelector('b')!.textContent = `${name(p)} · ${spiritLabel(p)}${flying}${controllers.seat(p) === -1 ? ' · Disconnected' : ''}`;
  const gold = occupied ? ` · ● ${s.gold[p]} gold` : '';
  const towerDef = config.content.towers[tower];
  const selection = occupied ? ` · ${towerDef.label} (${towerDef.cost} gold)` : '';
  const aim = occupied && seat.target >= 0 ? ` · Aim: ${name(seat.target)}` : '';
  text.textContent = alive(s, p) ? `♥ ${s.baseHealth[p]}${gold} · ⚔ ${playerArmyText(s, p)}${selection}${aim}` : 'fallen';
  el.classList.toggle('fallen', !alive(s, p));
  const cell = !screen && occupied && alive(s, p) ? (walking(p) ? bodyCell(p) : seat.cursor) : null;
  const scouting = !hasBase(s, p);
  const own = !scouting && cell && s.towers.find((t) => t.player === p && t.cell === cell.y * s.width + cell.x);
  const def = config.content.towers[own ? own.id : tower];
  const ok = !!cell && (scouting ? !checkPlaceBase(s, config, p, cell.x, cell.y) : (!!own || !checkBuild(s, config, p, tower, cell.x, cell.y)));
  view.highlight(p, cell, ok, scouting ? config.rules.buildRadius : def.kind === 'shooter' ? def.range / 1000 : 0, !screen && occupied && seat.target >= 0 ? s.bases[seat.target] : -1);
}

requestAnimationFrame(loop);
