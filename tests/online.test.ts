/** Online play with no network: a real RoomCore, several Lockstep browsers, and messages delivered late or in bursts. */
import { describe, expect, it } from 'vitest';
import { defaultMatchSettings } from '../src/core/config';
import { fingerprint, runReplay } from '../src/core/match';
import { configFor } from '../src/core/maps';
import { SCENARIO_VERSION, defaultScenarioId } from '../src/core/scenario';
import { configForScenario } from '../src/core/scenarios';
import type { MatchSettings } from '../src/core/types';
import { Lockstep, paceOnline } from '../src/net/lockstep';
import { TURN_MS, TURN_TICKS, type ClientMessage, type ServerMessage } from '../src/net/protocol';
import { RoomCore, advanceTurnClock } from '../src/net/room';

/** A browser: an inbox the test empties when it likes, and a match once the server starts one. */
class FakeBrowser {
  inbox: ServerMessage[] = [];
  game: Lockstep | null = null;
  seat: number | null = null;
  scenario: string | null = null;
  settings: MatchSettings | null = null;
  desync = false;
  constructor(readonly id: string, readonly room: RoomCore) {}
  connect(build = 'test') { return this.room.join(this.id, this.id, build, (m) => this.inbox.push(structuredClone(m))); }
  send(m: ClientMessage) { this.room.receive(this.id, structuredClone(m)); }
  /** Read every waiting message, then run as far as the server allows. */
  catchUp() {
    for (const m of this.inbox.splice(0)) {
      if (m.t === 'room') {
        this.seat = m.you;
        this.scenario = m.scenario;
        this.settings = m.settings;
        if (m.phase === 'lobby') this.game = null;
      }
      if (m.t === 'start') this.game = new Lockstep(m, configForScenario(m.scenario, m, m.settings));
      if (m.t === 'turn') this.game?.receive(m);
      if (m.t === 'desync') this.desync = true;
    }
    for (let r = this.game?.step(); r; r = this.game!.step()) if (r.report) this.send({ t: 'fingerprint', ...r.report });
  }
  get state() { return this.game!.match.state; }
}

/** Seeded so a failure can be repeated. */
function seeded(seed: number) { let a = seed; return () => ((a = (a * 1103515245 + 12345) % 2 ** 31) / 2 ** 31); }

describe('online play', () => {
  it('keeps two browsers in sync while both build, sell and launch', () => {
    const room = new RoomCore(seeded(1));
    const [a, b] = [new FakeBrowser('a', room), new FakeBrowser('b', room)];
    a.connect(); b.connect();
    a.catchUp(); b.catchUp();
    expect([a.seat, b.seat]).toEqual([0, 1]);
    a.send({ t: 'start' });
    const random = seeded(2);
    for (let turn = 0; turn < 600; turn++) {
      // Each browser acts now and then; b sends actions claiming to be player 0, which the server must correct.
      // Building far from the body needs the wisp (cursor mode); walking again in between exercises the mode switch.
      if (turn % 7 === 0) {
        a.send({ t: 'action', action: { type: 'spirit-mode', player: 0, mode: 'cursor' } });
        a.send({ t: 'action', action: { type: 'build', player: 0, tower: 'archer', x: 1 + (turn % 3), y: 2 + (turn % 5) } });
      }
      if (turn % 11 === 0) {
        b.send({ t: 'action', action: { type: 'spirit-mode', player: 0, mode: 'cursor' } });
        b.send({ t: 'action', action: { type: 'build', player: 0, tower: 'archer', x: 20 - (turn % 3), y: 3 + (turn % 7) } });
      }
      if (turn % 90 === 0) {
        for (const [x, player] of [[a, 0], [b, 1]] as const) {
          x.send({ t: 'action', action: { type: 'spirit-mode', player, mode: 'walk' } });
          x.send({ t: 'action', action: { type: 'launch', player, target: 1 - player } });
        }
      }
      if (turn % 45 === 0) {
        a.send({ t: 'action', action: { type: 'spirit-mode', player: 0, mode: 'walk' } });
        a.send({ t: 'action', action: { type: 'sell', player: 0, x: 1, y: 4 } });
      }
      room.turn();
      // Messages arrive late and in bursts.
      if (random() < 0.5) a.catchUp();
      if (random() < 0.3) b.catchUp();
    }
    a.catchUp(); b.catchUp();
    expect(a.state.tick).toBe(b.state.tick);
    expect(a.state.towers.filter((t) => t.player === 1).length).toBeGreaterThan(1);
    expect(fingerprint(a.state)).toBe(fingerprint(b.state));
    expect(a.desync || b.desync).toBe(false);
  });

  it('catches up a tab that was hidden, and a browser that reconnects mid-match', () => {
    const room = new RoomCore(seeded(3));
    const [a, b, c] = ['a', 'b', 'c'].map((id) => new FakeBrowser(id, room));
    a.connect(); b.connect();
    a.send({ t: 'setup', map: 'three-crowns', mode: 'ffa' });
    a.send({ t: 'start' }); // seat 2 is a bot
    for (let turn = 0; turn < 900; turn++) {
      if (turn % 13 === 0) a.send({ t: 'action', action: { type: 'build', player: 0, tower: 'archer', x: 3, y: 10 + (turn % 3) } });
      if (turn % 17 === 0) b.send({ t: 'action', action: { type: 'build', player: 1, tower: 'archer', x: 19, y: 10 + (turn % 3) } });
      if (turn % 120 === 0) b.send({ t: 'action', action: { type: 'launch', player: 1, target: 2 } });
      room.turn();
      a.catchUp();
      // b's tab is hidden for a while: messages pile up unread.
      if (turn < 200 || turn > 400) b.catchUp();
      // b drops off and comes back; c joins late to watch.
      if (turn === 500) { room.leave('b'); b.inbox = []; b.game = null; }
      if (turn === 520) b.connect();
      if (turn === 600) c.connect();
      if (turn >= 600) c.catchUp();
    }
    for (const x of [a, b, c]) x.catchUp();
    expect(b.seat).toBe(1);
    expect(c.seat).toBeNull();
    expect(fingerprint(b.state)).toBe(fingerprint(a.state));
    expect(fingerprint(c.state)).toBe(fingerprint(a.state));
    expect([a, b, c].some((x) => x.desync)).toBe(false);
  });

  it('carries spirit choices and walking to every browser', () => {
    const room = new RoomCore(seeded(6));
    const [a, b] = [new FakeBrowser('a', room), new FakeBrowser('b', room)];
    a.connect(); b.connect();
    b.send({ t: 'spirit', spirit: 'wisp' });
    a.send({ t: 'spirit', spirit: 'heron' }); // no such spirit: ignored
    a.send({ t: 'start' });
    b.send({ t: 'spirit', spirit: 'mire' }); // too late: the match has started
    // Malformed moves are cleaned up: -5 becomes -1, a made-up mode is dropped.
    b.send({ t: 'action', action: { type: 'spirit-move', player: 0, x: -5, y: 0 } });
    b.send({ t: 'action', action: { type: 'spirit-mode', player: 1, mode: 'swim' as 'walk' } });
    for (let turn = 0; turn < 20; turn++) { room.turn(); a.catchUp(); b.catchUp(); }
    for (const x of [a, b]) {
      expect(x.state.spirits.map((sp) => sp.id)).toEqual(['wisp', 'wisp']);
      expect(x.state.spirits[1]).toMatchObject({ dx: -1, mode: 'walk' });
    }
    expect(a.state.spirits[1].x).toBeLessThan(21 * 60_000);
    expect(fingerprint(a.state)).toBe(fingerprint(b.state));
  });

  it('carries holding the sluice wheel to every browser, cleaning a malformed way', () => {
    const room = new RoomCore(seeded(8));
    const [a, b] = [new FakeBrowser('a', room), new FakeBrowser('b', room)];
    a.connect(); b.connect();
    a.send({ t: 'setup', map: 'drowned-woods', mode: 'duel' });
    a.send({ t: 'start' });
    for (const x of [a, b]) x.catchUp();
    // Walk player 0 east along the causeway until the gate is in reach, then take hold (5 is cleaned to 1).
    a.send({ t: 'action', action: { type: 'spirit-move', player: 0, x: 1, y: 0 } });
    for (let turn = 0; turn < Math.ceil(360 / TURN_TICKS) && a.state.spirits[0].x < 8.6 * 60_000; turn++) { room.turn(); a.catchUp(); b.catchUp(); }
    a.send({ t: 'action', action: { type: 'spirit-move', player: 0, x: 0, y: 0 } });
    a.send({ t: 'action', action: { type: 'hold', player: 0, x: 10, y: 5, way: 5 } });
    a.send({ t: 'action', action: { type: 'hold', player: 0, x: 'ten' as unknown as number, y: 5, way: 1 } });
    for (let turn = 0; turn < Math.ceil(420 / TURN_TICKS); turn++) { room.turn(); a.catchUp(); b.catchUp(); }
    for (const x of [a, b]) expect(x.state.machines[0].open).toBe(true);
    expect(fingerprint(a.state)).toBe(fingerprint(b.state));
    expect([a, b].some((x) => x.desync)).toBe(false);
  });

  it('keeps existing seats on format changes and fills holes before dropping players', () => {
    const room = new RoomCore(seeded(7));
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((id) => new FakeBrowser(id, room));
    a.connect();
    a.send({ t: 'setup', map: 'four-crossroads', mode: 'fourWay' });
    b.connect(); c.connect(); d.connect();
    b.send({ t: 'sit', seat: null });
    a.send({ t: 'setup', map: 'four-crossroads', mode: 'twoVsTwo' });
    for (const browser of [a, b, c, d]) browser.catchUp();
    expect([a.seat, b.seat, c.seat, d.seat]).toEqual([0, null, 2, 3]);
    a.send({ t: 'setup', map: 'rocky-pass', mode: 'duel' });
    for (const browser of [a, b, c, d]) browser.catchUp();
    expect([a.seat, b.seat, c.seat, d.seat]).toEqual([0, null, 1, null]);
  });

  it('spots a desync from fingerprints', () => {
    const room = new RoomCore(seeded(4));
    const [a, b] = [new FakeBrowser('a', room), new FakeBrowser('b', room)];
    a.connect(); b.connect();
    a.send({ t: 'start' });
    a.send({ t: 'fingerprint', tick: 0, fingerprint: 'aaaa' });
    b.send({ t: 'fingerprint', tick: 0, fingerprint: 'bbbb' });
    a.catchUp();
    expect(a.desync).toBe(true);
  });

  it('turns away a different version of the game, and only lets the host start', () => {
    const room = new RoomCore(seeded(5));
    const [a, b] = [new FakeBrowser('a', room), new FakeBrowser('b', room)];
    a.connect('v1');
    expect(b.connect('v2')).toBe(false);
    expect(b.inbox).toContainEqual(expect.objectContaining({ t: 'error' }));
    expect(b.connect('v1')).toBe(true);
    b.send({ t: 'start' });
    expect(room.phase).toBe('lobby');
    a.send({ t: 'start' });
    expect(room.phase).toBe('playing');
  });

  it('shares host-selected settings, rejects guest and malformed edits, and keeps settings after the match', () => {
    const room = new RoomCore(seeded(10));
    const [a, b] = [new FakeBrowser('a', room), new FakeBrowser('b', room)];
    a.connect(); b.connect();
    a.catchUp(); b.catchUp();
    expect([a.settings, b.settings]).toEqual([defaultMatchSettings, defaultMatchSettings]);
    const selected: MatchSettings = { preset: 'quick-start', overrides: { rules: { startingGold: 235, baseHealth: 130 } } };
    a.send({ t: 'settings', settings: selected });
    b.send({ t: 'settings', settings: defaultMatchSettings });
    // Wrong shapes, unknown presets, forbidden fields, invalid numbers and oversized junk all leave settings intact.
    const invalid = [
      null,
      [],
      { preset: 'missing' },
      { preset: 'default', overrides: { rules: { incomeTicks: 0 } } },
      { preset: 'default', overrides: { troops: { soldier: { speed: 1.5 } } } },
      { preset: 'default', overrides: { towers: { nonexistent: { cost: 5 } } } },
      { preset: 'default', overrides: { towers: { archer: { kind: 'spawner' } } } },
      { preset: 'default', junk: 'x'.repeat(3000) },
    ];
    for (const settings of invalid) a.send({ t: 'settings', settings: settings as MatchSettings });
    a.catchUp(); b.catchUp();
    expect([a.settings, b.settings]).toEqual([selected, selected]);

    a.send({ t: 'start' });
    a.send({ t: 'settings', settings: defaultMatchSettings }); // Match settings are frozen.
    b.send({ t: 'settings', settings: defaultMatchSettings });
    a.catchUp(); b.catchUp();
    for (const x of [a, b]) {
      expect(x.state.gold).toEqual([235, 235]);
      expect(x.state.baseHealth).toEqual([130, 130]);
    }
    a.send({ t: 'lobby' });
    a.catchUp(); b.catchUp();
    expect([a.settings, b.settings]).toEqual([selected, selected]);
    expect(room.phase).toBe('lobby');
    a.send({ t: 'settings', settings: defaultMatchSettings });
    a.send({ t: 'start' });
    a.catchUp(); b.catchUp();
    const defaults = configFor({ map: 'rocky-pass', mode: 'duel' });
    for (const x of [a, b]) {
      expect(x.settings).toEqual(defaultMatchSettings);
      expect(x.game!.config.rules).toEqual(defaults.rules);
      expect(x.state.gold).toEqual([defaults.rules.startingGold, defaults.rules.startingGold]);
    }
  });

  it('reconnects and replays with the exact settings from match start', () => {
    const room = new RoomCore(seeded(11));
    const [a, b, c] = ['a', 'b', 'c'].map((id) => new FakeBrowser(id, room));
    const settings: MatchSettings = {
      preset: 'quick-start',
      overrides: {
        rules: { startingGold: 90, goldPerIncome: 8, incomeTicks: 30, baseHealth: 120, launchGapTicks: 6 },
        troops: { soldier: { health: 12, speed: 1700, damage: 2 } },
        towers: { barracks: { spawnTicks: 6 } },
      },
    };
    a.connect(); b.connect();
    a.send({ t: 'settings', settings });
    a.send({ t: 'start' });
    a.catchUp(); b.catchUp();
    a.send({ t: 'action', action: { type: 'spirit-mode', player: 0, mode: 'cursor' } });
    a.send({ t: 'action', action: { type: 'build', player: 0, tower: 'archer', x: 1, y: 4 } });
    for (let turn = 0; turn < 300; turn++) {
      if (turn % 20 === 2) a.send({ t: 'action', action: { type: 'launch', player: 0, target: 1 } });
      if (turn === 50) { room.leave('b'); b.inbox = []; b.game = null; }
      if (turn === 60) a.send({ t: 'settings', settings: defaultMatchSettings });
      if (turn === 70) b.connect();
      if (turn === 90) c.connect();
      room.turn();
      a.catchUp(); b.catchUp(); c.catchUp();
    }
    expect(b.seat).toBe(1);
    expect(c.seat).toBeNull();
    for (const x of [a, b, c]) {
      expect(x.settings).toEqual(settings);
      expect(x.game!.config.rules).toMatchObject(settings.overrides!.rules!);
      expect(x.game!.config.content.troops.soldier).toMatchObject(settings.overrides!.troops!.soldier);
      expect(x.game!.config.content.towers.barracks).toMatchObject(settings.overrides!.towers!.barracks);
      expect(x.game!.config).toEqual(a.game!.config);
      expect(fingerprint(x.state)).toBe(fingerprint(a.state));
      const replay = JSON.parse(JSON.stringify(x.game!.match.replay()));
      expect(replay.config).toEqual(a.game!.config);
      expect(fingerprint(runReplay(replay))).toBe(fingerprint(x.state));
      expect(x.desync).toBe(false);
    }
  });

  it('copies settings on input and for each recipient', () => {
    const room = new RoomCore(seeded(12));
    room.join('a', 'a', 'test', (m) => {
      if (m.t === 'room' || m.t === 'start') {
        if (m.settings.overrides?.rules) m.settings.overrides.rules.startingGold = 1;
      }
    });
    const b = new FakeBrowser('b', room);
    b.connect(); b.catchUp();
    const selected: MatchSettings = { preset: 'default', overrides: { rules: { startingGold: 200 } } };
    room.receive('a', { t: 'settings', settings: selected });
    selected.overrides!.rules!.startingGold = 2;
    b.catchUp();
    expect(b.settings?.overrides?.rules?.startingGold).toBe(200);
    room.receive('a', { t: 'start' });
    b.catchUp();
    expect(b.state.gold).toEqual([200, 200]);
  });

  it('keeps a paused match on the original build even when all browsers have disconnected', () => {
    const room = new RoomCore(seeded(13));
    const a = new FakeBrowser('a', room);
    a.connect('v1');
    a.send({ t: 'settings', settings: { preset: 'quick-start' } });
    a.send({ t: 'start' });
    room.leave('a');
    expect(room.running).toBe(false);
    a.inbox = [];
    expect(a.connect('v2')).toBe(false);
    expect(a.inbox).toContainEqual(expect.objectContaining({ t: 'error' }));
    expect(a.connect('v1')).toBe(true);
    a.catchUp();
    expect(a.settings).toEqual({ preset: 'quick-start' });
  });

  it('plays the map the host picks, on every browser, with a seat for each player', () => {
    const room = new RoomCore(seeded(7));
    const [a, b] = [new FakeBrowser('a', room), new FakeBrowser('b', room)];
    a.connect(); b.connect();
    b.send({ t: 'setup', map: 'four-crossroads', mode: 'twoVsTwo' });
    expect([room.map, room.mode]).toEqual(['rocky-pass', 'duel']);
    a.send({ t: 'setup', map: 'Not A Map!', mode: 'twoVsTwo' });
    expect(room.map).toBe('rocky-pass');
    a.send({ t: 'setup', map: 'four-crossroads', mode: 'twoVsTwo' });
    a.catchUp(); b.catchUp();
    expect(room.seats).toHaveLength(4);
    a.send({ t: 'start' });
    for (let turn = 0; turn < 300; turn++) {
      if (turn % 40 === 0) a.send({ t: 'action', action: { type: 'build', player: 0, tower: 'archer', x: 4, y: 4 + (turn % 3) } });
      room.turn();
      a.catchUp(); b.catchUp();
    }
    for (const browser of [a, b]) {
      expect(browser.game!.config.map.id).toBe('four-crossroads');
      expect(browser.game!.config.teams).toEqual([0, 0, 1, 1]);
      expect(browser.state.bases).toHaveLength(4);
    }
    expect(fingerprint(a.state)).toBe(fingerprint(b.state));
    // A bug report from either browser says which map it was.
    expect(a.game!.match.replay().config.map.id).toBe('four-crossroads');
  });

  it('switches scenarios for host only, rejects malformed scenario ids, and resets stale overrides on switch', () => {
    const room = new RoomCore(seeded(14));
    const [a, b] = [new FakeBrowser('a', room), new FakeBrowser('b', room)];
    a.connect(); b.connect();
    a.catchUp(); b.catchUp();
    expect([a.scenario, b.scenario]).toEqual([defaultScenarioId, defaultScenarioId]);

    // Set non-default overrides on the default scenario.
    const defaultOverride: MatchSettings = { preset: 'quick-start', overrides: { rules: { startingGold: 150 } } };
    a.send({ t: 'settings', settings: defaultOverride });
    a.catchUp(); b.catchUp();
    expect([a.settings, b.settings]).toEqual([defaultOverride, defaultOverride]);

    // Guest scenario changes and malformed scenario IDs are ignored without touching settings or map.
    b.send({ t: 'setup', scenario: 'stronghold-trial', map: 'rocky-pass', mode: 'duel' });
    a.send({ t: 'setup', scenario: 'Not A Scenario!', map: 'rocky-pass', mode: 'duel' });
    a.send({ t: 'setup', scenario: 'a'.repeat(41), map: 'rocky-pass', mode: 'duel' });
    a.send({ t: 'setup', scenario: '', map: 'rocky-pass', mode: 'duel' });
    a.catchUp(); b.catchUp();
    expect([a.scenario, b.scenario]).toEqual([defaultScenarioId, defaultScenarioId]);
    expect([a.settings, b.settings]).toEqual([defaultOverride, defaultOverride]);

    // Host switches to stronghold-trial: scenario updates and stale default overrides reset cleanly.
    a.send({ t: 'setup', scenario: 'stronghold-trial', map: 'rocky-pass', mode: 'duel' });
    a.catchUp(); b.catchUp();
    expect([a.scenario, b.scenario]).toEqual(['stronghold-trial', 'stronghold-trial']);
    expect([a.settings, b.settings]).toEqual([defaultMatchSettings, defaultMatchSettings]);

    // Scenario-specific tower override is accepted on stronghold-trial, while mixed shooter/spawner fields are rejected.
    const scenarioOverride: MatchSettings = {
      preset: 'default',
      overrides: { towers: { stronghold_watchtower: { cost: 30, damage: 5 } } },
    };
    a.send({ t: 'settings', settings: scenarioOverride });
    a.send({ t: 'settings', settings: { preset: 'default', overrides: { towers: { stronghold_watchtower: { damage: 5, spawnTicks: 60 } } } } });
    a.catchUp(); b.catchUp();
    expect([a.settings, b.settings]).toEqual([scenarioOverride, scenarioOverride]);

    // Switching back to default resets scenario-specific overrides so they do not leak into default.
    a.send({ t: 'setup', scenario: defaultScenarioId, map: 'rocky-pass', mode: 'duel' });
    a.catchUp(); b.catchUp();
    expect([a.scenario, b.scenario]).toEqual([defaultScenarioId, defaultScenarioId]);
    expect([a.settings, b.settings]).toEqual([defaultMatchSettings, defaultMatchSettings]);
  });

  it('synchronizes stronghold-trial with lobby overrides across start, reconnect, spectator join and replay', () => {
    const room = new RoomCore(seeded(15));
    const [a, b, c] = ['a', 'b', 'c'].map((id) => new FakeBrowser(id, room));
    const settings: MatchSettings = {
      preset: 'quick-start',
      overrides: {
        rules: { startingGold: 140, baseHealth: 30 },
        towers: { stronghold_watchtower: { cost: 30, damage: 5 } },
      },
    };
    a.connect(); b.connect();
    a.send({ t: 'setup', scenario: 'stronghold-trial', map: 'rocky-pass', mode: 'duel' });
    a.send({ t: 'settings', settings });
    a.send({ t: 'start' });
    a.catchUp(); b.catchUp();

    // Build the scenario-defined Watchtower and launch troops while b reconnects and c joins to watch.
    a.send({ t: 'action', action: { type: 'spirit-mode', player: 0, mode: 'cursor' } });
    a.send({ t: 'action', action: { type: 'build', player: 0, tower: 'stronghold_watchtower', x: 1, y: 4 } });
    b.send({ t: 'action', action: { type: 'spirit-mode', player: 1, mode: 'cursor' } });
    b.send({ t: 'action', action: { type: 'build', player: 1, tower: 'stronghold_watchtower', x: 20, y: 4 } });
    for (let turn = 0; turn < 240; turn++) {
      if (turn % 40 === 10) a.send({ t: 'action', action: { type: 'launch', player: 0, target: 1 } });
      if (turn === 60) { room.leave('b'); b.inbox = []; b.game = null; }
      if (turn === 80) b.connect();
      if (turn === 100) c.connect();
      room.turn();
      a.catchUp(); b.catchUp(); c.catchUp();
    }

    expect(b.seat).toBe(1);
    expect(c.seat).toBeNull();
    expect(a.state.towers.some((t) => t.id === 'stronghold_watchtower')).toBe(true);
    for (const browser of [a, b, c]) {
      expect(browser.scenario).toBe('stronghold-trial');
      expect(browser.settings).toEqual(settings);
      expect(browser.game!.config.scenario).toEqual({ id: 'stronghold-trial', version: SCENARIO_VERSION });
      expect(browser.game!.config.rules.startingGold).toBe(140);
      expect(browser.game!.config.rules.baseHealth).toBe(30);
      expect(browser.game!.config.content.towers.stronghold_watchtower).toMatchObject({ cost: 30, damage: 5, targeting: 'strongest' });
      expect(browser.game!.config).toEqual(a.game!.config);
      expect(fingerprint(browser.state)).toBe(fingerprint(a.state));
      const replay = JSON.parse(JSON.stringify(browser.game!.match.replay()));
      expect(replay.config.scenario).toEqual({ id: 'stronghold-trial', version: SCENARIO_VERSION });
      expect(fingerprint(runReplay(replay))).toBe(fingerprint(browser.state));
      expect(browser.desync).toBe(false);
    }
  });

  it('rejects a Lockstep config whose scenario id or version mismatches the start message', () => {
    const start: Extract<ServerMessage, { t: 'start' }> = {
      t: 'start',
      scenario: 'stronghold-trial',
      scenarioVersion: SCENARIO_VERSION,
      map: 'rocky-pass',
      mode: 'duel',
      settings: defaultMatchSettings,
      seed: 1,
      humans: [true, true],
      spirits: ['wisp', 'mire'],
      actions: [],
      upTo: 0,
    };
    const wrongScenario = configForScenario(defaultScenarioId, { map: 'rocky-pass', mode: 'duel' });
    expect(() => new Lockstep(start, wrongScenario)).toThrow(/stronghold-trial/);

    const wrongVersion = configForScenario('stronghold-trial', { map: 'rocky-pass', mode: 'duel' });
    wrongVersion.scenario = { id: 'stronghold-trial', version: SCENARIO_VERSION + 1 };
    expect(() => new Lockstep(start, wrongVersion)).toThrow(/v1/);
  });

  it('keeps server turn speed locked to wall clock on delayed timers and never stalls on frozen Date.now()', () => {
    expect(advanceTurnClock(null, 1000, TURN_MS)).toEqual({ turns: 0, nextLastTurnAt: 1000, delayMs: TURN_MS });
    // Exact boundary.
    expect(advanceTurnClock(1000, 1000 + TURN_MS, TURN_MS)).toEqual({ turns: 1, nextLastTurnAt: 1000 + TURN_MS, delayMs: TURN_MS });
    // Slight early wakeup (within 4 ms tolerance) closes one turn on the grid.
    expect(advanceTurnClock(1000, 1000 + TURN_MS - 2, TURN_MS)).toEqual({ turns: 1, nextLastTurnAt: 1000 + TURN_MS, delayMs: TURN_MS + 2 });
    // Very early wakeup waits for the remainder of the turn window.
    expect(advanceTurnClock(1000, 1010, TURN_MS)).toEqual({ turns: 0, nextLastTurnAt: 1000, delayMs: TURN_MS - 10 });
    // Delayed edge timer (160 ms elapsed at 50 ms/turn) catches up 3 turns at once and keeps residual aligned.
    expect(advanceTurnClock(1000, 1160, TURN_MS)).toEqual({ turns: 3, nextLastTurnAt: 1150, delayMs: 40 });
    // Huge stall clamps catch-up turns and resets baseline to now.
    expect(advanceTurnClock(1000, 5000, TURN_MS, 20)).toEqual({ turns: 20, nextLastTurnAt: 5000, delayMs: TURN_MS });
    // Frozen Date.now() across a pure timer callback still advances 1 turn so rooms never stall.
    expect(advanceTurnClock(1000, 1000, TURN_MS)).toEqual({ turns: 1, nextLastTurnAt: 1000, delayMs: TURN_MS });

    // RoomCore.turn(n) advances upTo in one turn message and stays in sync across browsers.
    const room = new RoomCore(seeded(21));
    const [a, b] = [new FakeBrowser('a', room), new FakeBrowser('b', room)];
    a.connect(); b.connect();
    a.send({ t: 'start' });
    a.send({ t: 'action', action: { type: 'spirit-move', player: 0, x: 1, y: 0 } });
    room.turn(4);
    a.catchUp(); b.catchUp();
    expect(a.state.tick).toBe(4 * TURN_TICKS);
    expect(fingerprint(a.state)).toBe(fingerprint(b.state));
  });

  it('paces confirmed online ticks smoothly at 1 tick/frame at 60 Hz instead of bursting whole turns', () => {
    // Simulate a 60 Hz browser receiving 1 turn (3 ticks) every 3 frames (50 ms), starting with 2 starved frames.
    let behind = 0;
    let owed = 0;
    const stepsPerFrame: number[] = [];
    for (let frame = 0; frame < 18; frame++) {
      if (frame >= 2 && (frame - 2) % TURN_TICKS === 0) behind += TURN_TICKS;
      const p = paceOnline(1 / 60, behind, owed, 60);
      expect(p.racing).toBe(false);
      owed = p.owed;
      behind -= p.steps;
      stepsPerFrame.push(p.steps);
    }
    // After the first turn arrives on frame 2, every single frame steps smoothly at 1 tick (never 3-0-0 bursts!).
    expect(stepsPerFrame.slice(2)).toEqual(Array(16).fill(1));

    // When jitter drops two turns at once (behind = 6), playback gently speeds up without dumping all 6 ticks on one frame.
    const jitter = paceOnline(1 / 60, 2 * TURN_TICKS, 0, 60);
    expect(jitter.racing).toBe(false);
    expect(jitter.steps).toBe(1);

    // When far behind (hidden tab / reconnect), racing mode fast-forwards cleanly leaving one turn of buffer.
    const catchup = paceOnline(1 / 60, 50, 0, 60);
    expect(catchup.racing).toBe(true);
    expect(catchup.steps).toBe(50 - TURN_TICKS);
    expect(catchup.owed).toBe(0);
  });
});
