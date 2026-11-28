/** The Drowned Woods sluice: cranking it, the tug-of-war, what it does to the board, and its build rule. See docs/gameplay/sluice.md. */
import { describe, expect, it } from 'vitest';
import { createBot } from '../src/core/bot';
import { configFor, defaultConfig } from '../src/core/maps';
import { Match, fingerprint, runReplay } from '../src/core/match';
import { CELL, checkBuild, createMatch, step, withinReach } from '../src/core/sim';
import type { Action, Config, GameEvent, State } from '../src/core/types';
import { problems } from '../src/core/validate';

// Drowned Woods: castle 1 (player 0, the Wisp) at x 0, y 5; castle 2 (player 1, the Mire) at x 21, y 6.
// The sluice gate is x 10 and 11, y 5 and 6; its fords are x 10 and 11 at y 2 and y 9.
const cfg = configFor({ map: 'drowned-woods', mode: 'duel' });
const W = 22;
const at = (x: number, y: number) => y * W + x;
const kind = (id: string) => Object.keys(cfg.content.terrain).indexOf(id);
const GATE = [at(10, 5), at(11, 5), at(10, 6), at(11, 6)], FORDS = [at(10, 2), at(11, 2), at(10, 9), at(11, 9)];
const def = cfg.content.machines.sluice, FULL = def.crankTicks * def.slipTicks;

const hold = (way: number, player = 0, x = 10, y = 5): Action => ({ type: 'hold', player, x, y, way });
const reason = (events: GameEvent[]) => events.find((e) => e.type === 'refused')?.reason;
/** Stand a spirit's body on a cell centre: setting up a test, not playing. */
function stand(s: State, player: number, x: number, y: number) {
  s.spirits[player].x = x * CELL;
  s.spirits[player].y = y * CELL;
}
function run(s: State, c: Config, ticks: number, actions: Action[] = []) {
  const events: GameEvent[] = [];
  for (let i = 0; i < ticks; i++) events.push(...step(s, c, i === 0 ? actions : []));
  return events;
}
/** Open the gate: one spirit walks up, cranks it all the way, then lets go. */
function openGate(s: State, c: Config = cfg) {
  stand(s, 0, 9, 5);
  run(s, c, def.crankTicks, [{ type: 'spirit-mode', player: 0, mode: 'walk' }, hold(1)]);
  step(s, c, [hold(0)]);
  expect(s.machines[0].open).toBe(true);
}
/** Ticks from launching one soldier to it hitting the enemy castle, and whether it waded a ford. */
function march(s: State, c: Config = cfg) {
  const start = s.tick;
  let forded = false;
  s.garrison[0].soldier = 1;
  step(s, c, [{ type: 'launch', player: 0, target: 1 }]);
  while (s.tick - start < 60 * 120) {
    const hit = step(s, c).some((e) => e.type === 'base-hit');
    if (s.troops.some((t) => FORDS.includes(t.to))) forded = true;
    if (hit) break;
  }
  return { ticks: s.tick - start, forded };
}

describe('the sluice in content', () => {
  it('is in content/machines.json and on Drowned Woods, closed at the start', () => {
    expect(cfg.content.machines.sluice).toMatchObject({ crankTicks: 360, slipTicks: 720, settleTicks: 1800 });
    expect(createMatch(cfg).machines).toEqual([{ turn: 0, open: false, settle: 0 }]);
    expect(problems(cfg)).toEqual([]);
  });
  it('explains each mistake in a machine in plain English', () => {
    const bad = (change: (m: NonNullable<Config['map']['machines']>[number], c: Config) => void) => {
      const c = structuredClone(cfg);
      change(c.map.machines![0], c);
      return problems(c).join(' ');
    };
    const where = 'content/maps/drowned-woods.json: machine 1';
    expect(bad((m) => { m.kind = 'slooce'; })).toContain(`${where} is a "slooce", but there is no machine called that in content/machines.json.`);
    expect(bad((m) => { m.opened = m.opened.slice(1); })).toContain(`${where}'s "opened" layer must have 12 rows of 22 letters, like "rows".`);
    expect(bad((m) => { m.opened[0] = 'w' + m.opened[0].slice(1); })).toContain(`${where}'s "opened" layer has "w", which isn't a terrain letter. Use "-" for cells that don't change.`);
    expect(bad((m) => { m.opened[5] = ',' + m.opened[5].slice(1); })).toContain(`${where}'s "opened" layer changes x 0, y 5, which is castle 1. Castles never change.`);
    expect(bad((m) => { m.opened[4] = '--,' + m.opened[4].slice(3); })).toContain(`${where}'s "opened" layer changes x 2, y 4, where a starting barracks stands.`);
    expect(bad((m) => { m.opened = m.opened.map((r) => '-'.repeat(r.length)); })).toContain(`${where} changes no cells`);
    expect(bad((m) => { m.at = []; })).toContain(`${where} needs at least one cell in "at"`);
    expect(bad((m) => { m.at = [{ x: 10, y: 0 }]; })).toContain(`${where} can't be reached`);
    expect(bad((m, c) => { c.map.machines!.push(structuredClone(m)); })).toContain('machines 1 and 2 both change x 10, y 2. A cell may belong to one machine.');
    // Open, with no fords, nothing crosses the channel.
    expect(bad((m) => { m.opened[2] = '-'.repeat(22); m.opened[9] = '-'.repeat(22); }))
      .toContain('content/maps/drowned-woods.json: when the sluice is open, castle 1 has no route to castle 2.');
    expect(bad((_, c) => { c.content.machines.sluice.crankTicks = 0; })).toContain('content/machines.json → sluice: "crankTicks" must be a whole number above 0');
    expect(bad((_, c) => { c.content.terrain.shallows.letter = '-'; })).toContain('content/terrain.json → shallows: "-" means "no change"');
  });
});

describe('cranking the sluice', () => {
  it('opens exactly crankTicks after one spirit takes hold, changing only the gate and the fords', () => {
    const s = createMatch(cfg);
    stand(s, 0, 9, 5);
    const before = s.terrain.slice();
    run(s, cfg, def.crankTicks - 1, [hold(1)]);
    expect(s.machines[0]).toMatchObject({ open: false, turn: FULL - def.slipTicks });
    const events = step(s, cfg);
    expect(s.machines[0]).toMatchObject({ open: true, turn: FULL, settle: def.settleTicks });
    expect(events).toContainEqual({ type: 'machine', machine: 0, open: true });
    const changed = s.terrain.flatMap((k, c) => (k !== before[c] ? [c] : []));
    expect(changed.sort((a, b) => a - b)).toEqual([...GATE, ...FORDS].sort((a, b) => a - b));
    for (const c of GATE) expect(s.terrain[c]).toBe(kind('deep'));
    for (const c of FORDS) expect(s.terrain[c]).toBe(kind('shallows'));
    expect(events.filter((e) => e.type === 'terrain')).toHaveLength(8);
  });
  it('turns the lane into a detour through a ford: about 10.8 s closed, 19.1 s open, for a Wisp soldier', () => {
    const closed = march(createMatch(cfg));
    expect(closed).toEqual({ ticks: 647, forded: false });
    const s = createMatch(cfg);
    openGate(s);
    expect(march(s)).toEqual({ ticks: 1149, forded: true });
  });
  it('is a tug-of-war: equal hands stall it, and the side with more hands wins at one hand\'s speed', () => {
    const s = createMatch(cfg);
    stand(s, 0, 9, 5);
    stand(s, 1, 12, 6);
    run(s, cfg, 100, [hold(1, 0), hold(-1, 1, 11, 6)]);
    expect(s.machines[0].turn).toBe(0);
    // Pushing against a gate that is already closed keeps it there.
    run(s, cfg, 50, [hold(0, 1)]);
    expect(s.machines[0].turn).toBe(50 * def.slipTicks);
  });
  it('adds up allies\' hands', () => {
    // A small board for 2 v 1: castles 1 and 3 are allies. The gate at x 5, y 2; open, a ford at x 5, y 0.
    const map = {
      name: 'test', startingTowers: [],
      rows: ['1....~....2', '.....~.....', '3....=.....'],
      machines: [{ kind: 'sluice', at: [{ x: 5, y: 2 }], opened: ['-----,-----', '-----------', '-----~-----'] }],
    };
    const c: Config = { ...defaultConfig, map, teams: [0, 1, 0] };
    expect(problems(c)).toEqual([]);
    const s = createMatch(c);
    s.spirits[0].x = 4 * CELL; s.spirits[0].y = 2 * CELL;
    s.spirits[2].x = 4 * CELL; s.spirits[2].y = 1 * CELL;
    s.spirits[1].x = 6 * CELL; s.spirits[1].y = 2 * CELL;
    const grab = (player: number, way: number): Action => ({ type: 'hold', player, x: 5, y: 2, way });
    run(s, c, 10, [grab(0, 1), grab(2, 1)]);
    expect(s.machines[0].turn).toBe(10 * 2 * def.slipTicks);
    run(s, c, 10, [grab(1, -1)]);
    expect(s.machines[0].turn).toBe(30 * def.slipTicks);
  });
  it('slips back when let go, and won\'t turn while it settles', () => {
    const s = createMatch(cfg);
    stand(s, 0, 9, 5);
    run(s, cfg, 100, [hold(1)]);
    run(s, cfg, 40, [hold(0)]);
    expect(s.machines[0].turn).toBe(100 * def.slipTicks - 40 * def.crankTicks);
    const t = createMatch(cfg);
    openGate(t);
    // Straight back toward closed: nothing moves until the settle time is over (letting go took one tick of it).
    run(t, cfg, def.settleTicks - 1, [hold(-1)]);
    expect(t.machines[0]).toMatchObject({ open: true, turn: FULL, settle: 0 });
    step(t, cfg);
    expect(t.machines[0].turn).toBe(FULL - def.slipTicks);
  });
  it('stays open with nobody at it', () => {
    const s = createMatch(cfg);
    openGate(s);
    run(s, cfg, def.settleTicks + 100);
    expect(s.machines[0]).toMatchObject({ open: true, turn: FULL });
  });
  it('lets go when the spirit walks off, flies or leaves reach', () => {
    const s = createMatch(cfg);
    stand(s, 0, 9, 5);
    step(s, cfg, [hold(1)]);
    expect(s.spirits[0].hold).toEqual({ machine: 0, way: 1 });
    step(s, cfg, [{ type: 'spirit-move', player: 0, x: 0, y: 0 }]);
    expect(s.spirits[0].hold).not.toBeNull();
    step(s, cfg, [{ type: 'spirit-move', player: 0, x: -1, y: 0 }]);
    expect(s.spirits[0].hold).toBeNull();
    stand(s, 0, 9, 5);
    step(s, cfg, [hold(1)]);
    step(s, cfg, [{ type: 'spirit-mode', player: 0, mode: 'cursor' }]);
    expect(s.spirits[0].hold).toBeNull();
    step(s, cfg, [{ type: 'spirit-mode', player: 0, mode: 'walk' }, hold(1)]);
    stand(s, 0, 6, 5);
    step(s, cfg);
    expect(s.spirits[0].hold).toBeNull();
  });
  it('refuses a hold out of reach, while flying, or where there is no wheel, and a build while holding', () => {
    const s = createMatch(cfg);
    expect(reason(step(s, cfg, [hold(1)]))).toBe('out-of-reach');
    stand(s, 0, 9, 5);
    expect(reason(step(s, cfg, [hold(1, 0, 9, 5)]))).toBe('no-machine');
    expect(reason(step(s, cfg, [hold(2)]))).toBe('bad-move');
    step(s, cfg, [hold(1)]);
    expect(reason(step(s, cfg, [{ type: 'build', player: 0, tower: 'archer', x: 9, y: 4 }]))).toBe('holding');
    expect(reason(step(s, cfg, [{ type: 'spirit-mode', player: 0, mode: 'cursor' }, hold(1)]))).toBe('needs-walk');
  });
  it('lists the wheel among what a walking spirit can reach', () => {
    const s = createMatch(cfg);
    stand(s, 0, 9, 5);
    expect(withinReach(s, cfg, 0)).toContainEqual({ kind: 'machine', machine: 0, cell: at(10, 5) });
  });
});

describe('routes and the sluice', () => {
  // Rich, so creeping out over the shallows is only a matter of building.
  const rich: Config = { ...cfg, rules: { ...cfg.rules, startingGold: 1000 } };
  const build = (s: State, c: Config, x: number, y: number) => reason(step(s, c, [{ type: 'build', player: 0, tower: 'archer', x, y }]));

  it('refuses the build that would jam the gate by plugging both fords', () => {
    const s = createMatch(rich);
    step(s, rich, [{ type: 'spirit-mode', player: 0, mode: 'cursor' }]);
    for (const [x, y] of [[3, 3], [6, 3], [9, 2], [3, 7], [6, 8]]) expect(build(s, rich, x, y)).toBeUndefined();
    expect(checkBuild(s, rich, 0, 'archer', 9, 9)).toBe('blocks-sluice');
    // While the gate is open the same plug is refused for the route it cuts now.
    openGate(s, rich);
    expect(checkBuild(s, rich, 0, 'archer', 9, 9)).toBe('blocks-route');
  });
  it('sees a troop on the gate off it, a troop on a ford out of the water, and leaves a tower on a ford as an island', () => {
    const c: Config = { ...rich, rules: { ...rich.rules, buildRadius: 30 } };
    // A troop already crossing the gate when it opens gets off and still arrives.
    const s = createMatch(c);
    stand(s, 0, 9, 5);
    s.garrison[0].soldier = 1;
    step(s, c, [{ type: 'launch', player: 0, target: 1 }]);
    while (!s.troops.some((t) => GATE.includes(t.to))) step(s, c);
    s.machines[0].turn = FULL - def.slipTicks;
    step(s, c, [hold(1)]);
    expect(s.machines[0].open).toBe(true);
    let hits = 0;
    for (let i = 0; i < 60 * 30 && !hits; i++) hits += step(s, c).filter((e) => e.type === 'base-hit').length;
    expect(hits).toBe(1);

    // Open, a tower on the north ford; then a troop on the south ford when it closes wades out.
    const t = createMatch(c);
    openGate(t, c);
    step(t, c, [{ type: 'spirit-mode', player: 0, mode: 'cursor' }]);
    expect(build(t, c, 10, 2)).toBeUndefined();
    t.garrison[0].soldier = 1;
    step(t, c, [{ type: 'launch', player: 0, target: 1 }]);
    while (!t.troops.some((tr) => FORDS.includes(tr.to))) step(t, c);
    step(t, c, [{ type: 'spirit-mode', player: 0, mode: 'walk' }]);
    stand(t, 0, 9, 5);
    t.machines[0].settle = 0;
    t.machines[0].turn = def.slipTicks;
    step(t, c, [hold(-1)]);
    expect(t.machines[0].open).toBe(false);
    expect(t.terrain[at(10, 2)]).toBe(kind('deep'));
    expect(t.towers.some((tw) => tw.cell === at(10, 2))).toBe(true);
    hits = 0;
    for (let i = 0; i < 60 * 30 && !hits; i++) hits += step(t, c).filter((e) => e.type === 'base-hit').length;
    expect(hits).toBe(1);
  });
  it('waits, wound, rather than cut a route ("water holds back")', () => {
    const s = createMatch(rich);
    // Two plugs that the build rule would refuse, placed by hand to test the safety net.
    for (const cell of [at(9, 2), at(9, 9)]) s.towers.push({ uid: s.nextUid++, id: 'archer', player: 0, cell, timer: 48, demolish: 0 });
    stand(s, 0, 9, 5);
    run(s, rich, def.crankTicks + 30, [hold(1)]);
    expect(s.machines[0]).toMatchObject({ open: false, turn: FULL });
    expect(s.terrain[at(10, 5)]).toBe(kind('causeway'));
  });
});

describe('keepers and replays', () => {
  it('a keeper bot walks to the wheel and cranks it, and the match replays to the same state', () => {
    const m = new Match(cfg);
    const bots = cfg.teams.map((_, p) => createBot(p, 7 + 1000 * p, { keeper: true }));
    let changes = 0;
    while (m.state.winner === null && m.state.tick < 60 * 90) {
      changes += m.step(bots.flatMap((b) => b(m.state, cfg))).filter((e) => e.type === 'machine').length;
    }
    expect(changes).toBeGreaterThan(0);
    const replay = m.replay();
    expect(replay.version).toBe(5);
    expect(fingerprint(runReplay(replay))).toBe(fingerprint(m.state));
  });
  it('keeps bots without the keeper off the wheel', () => {
    const m = new Match(cfg);
    const bots = cfg.teams.map((_, p) => createBot(p, 3 + 1000 * p));
    while (m.state.winner === null && m.state.tick < 60 * 90) m.step(bots.flatMap((b) => b(m.state, cfg)));
    expect(m.state.spirits.every((sp) => sp.hold === null)).toBe(true);
    expect(m.state.machines[0]).toMatchObject({ turn: 0, open: false });
  });
});
