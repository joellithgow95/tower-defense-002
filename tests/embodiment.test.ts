import { describe, expect, it } from 'vitest';
import { createBot } from '../src/core/bot';
import { content, defaultMatchSettings, gameRules, modes } from '../src/core/config';
import { blockedCells, cellCosts, distances } from '../src/core/grid';
import { configFor, defaultChoice, defaultConfig, maps } from '../src/core/maps';
import { Match, fingerprint, runReplay } from '../src/core/match';
import { SCENARIO_VERSION, parseScenarioManifest, resolveScenarioConfig } from '../src/core/scenario';
import { configForScenario, isScenario, scenarioIds, scenarioProblems, scenarioTheme } from '../src/core/scenarios';
import { AVATAR_HEAL_TICKS, CELL, REPAIR_CHUNK_HP, avatarAttackTarget, avatarIgniteTarget, createMatch, isAvatarTargetable, step } from '../src/core/sim';
import type { Action, Config, EmbodimentMechanicConfig, FireMechanicConfig, GameEvent, MapDef } from '../src/core/types';
import { problems } from '../src/core/validate';
import { Lockstep } from '../src/net/lockstep';
import { TURN_TICKS, type ClientMessage, type ServerMessage } from '../src/net/protocol';
import { RoomCore } from '../src/net/room';

const BASE_EMBODIMENT: EmbodimentMechanicConfig = {
  maxHealth: 40,
  moveSpeedPercent: 100,
  attackDamage: 5,
  attackRange: 1500,
  attackCooldownTicks: 30,
  respawnTicks: 120,
  suspendedTargetable: false,
  ability: 'ignite',
  abilityCooldownTicks: 60,
  abilityRange: 1500,
};

const SLOW_AMBIENT_FIRE: FireMechanicConfig = {
  ignitionTick: 36_000,
  ignitionIntervalTicks: 36_000,
  telegraphTicks: 3,
  spreadTicks: 10,
  burnTickInterval: 2,
  burnDamage: 4,
};

function embodiedTestConfig(opts: {
  embodiment?: Partial<EmbodimentMechanicConfig>;
  fire?: FireMechanicConfig | null;
  rows?: string[];
  startingTowers?: MapDef['startingTowers'];
  teams?: number[];
  spirits?: string[];
} = {}): Config {
  const cfg = configForScenario('woodland-siege', { map: 'rocky-pass', mode: 'duel' });
  cfg.map = {
    name: 'Embodiment test',
    rows: opts.rows ?? [
      '...........',
      '...........',
      '1.........2',
      '...........',
      '...........',
    ],
    startingTowers: opts.startingTowers ?? [],
  };
  cfg.rules = { ...cfg.rules, incomeTicks: 10_000, startingGold: 100 };
  if (opts.teams) cfg.teams = [...opts.teams];
  if (opts.spirits) cfg.spirits = [...opts.spirits];
  if (opts.fire === null) delete cfg.fire;
  else cfg.fire = { ...(opts.fire ?? SLOW_AMBIENT_FIRE) };
  cfg.embodiment = { ...BASE_EMBODIMENT, ...opts.embodiment };
  return cfg;
}

describe('embodiment mechanic: switching, movement and anti-exploit guarantees', () => {
  it('drops onto spirit location on first embodiment, then moves separately and resumes without teleporting or healing', () => {
    const cfg = embodiedTestConfig({ embodiment: { moveSpeedPercent: 150 } });
    const s = createMatch(cfg);

    const base0 = s.bases[0];
    const base0X = (base0 % s.width) * CELL;
    const base0Y = Math.floor(base0 / s.width) * CELL;

    // Initial state: undeployed at castle with full HP and zero timers.
    expect(s.spirits[0].mode).toBe('walk');
    expect(s.spirits[0].avatar).toEqual({
      hp: 40,
      status: 'suspended',
      x: base0X,
      y: base0Y,
      respawnTimer: 0,
      attackCooldown: 0,
      abilityCooldown: 0,
      undeployed: true,
    });

    // Walk the overhead spirit south first so spirit (x, y) diverges from castle.
    step(s, cfg, [{ type: 'spirit-move', player: 0, x: 0, y: 1 }]);
    for (let i = 0; i < 10; i++) step(s, cfg);
    const walkedSpiritPos = { x: s.spirits[0].x, y: s.spirits[0].y };
    expect(walkedSpiritPos.y).toBeGreaterThan(base0Y);

    // First embodiment materializes right at the spirit's current location (no snap back to castle!).
    step(s, cfg, [{ type: 'spirit-mode', player: 0, mode: 'embodied' }]);
    expect(s.spirits[0].mode).toBe('embodied');
    expect(s.spirits[0].avatar!.status).toBe('active');
    expect(s.spirits[0].avatar!.undeployed).toBeUndefined();
    expect(s.spirits[0].avatar!.x).toBe(walkedSpiritPos.x);
    expect(s.spirits[0].avatar!.y).toBe(walkedSpiritPos.y);
    expect(s.spirits[0].dx).toBe(0);
    expect(s.spirits[0].dy).toBe(0);

    // Move east while embodied: moves avatar at 150% walkSpeed, leaving overhead spirit body untouched.
    const expectedStep = Math.floor((cfg.content.spirits[s.spirits[0].id].walkSpeed * 150) / 100);
    step(s, cfg, [{ type: 'spirit-move', player: 0, x: 1, y: 0 }]);
    expect(s.spirits[0].avatar!.x).toBe(walkedSpiritPos.x + expectedStep);
    expect(s.spirits[0].avatar!.y).toBe(walkedSpiritPos.y);
    expect({ x: s.spirits[0].x, y: s.spirits[0].y }).toEqual(walkedSpiritPos);

    for (let i = 0; i < 19; i++) step(s, cfg);
    const savedPos = { x: s.spirits[0].avatar!.x, y: s.spirits[0].avatar!.y };
    expect(savedPos.x).toBe(walkedSpiritPos.x + expectedStep * 20);

    // Simulate damage to avatar, then switch back to cursor mode (match never pauses).
    s.spirits[0].avatar!.hp = 17;
    const tickBefore = s.tick;
    step(s, cfg, [{ type: 'spirit-mode', player: 0, mode: 'cursor' }]);
    expect(s.tick).toBe(tickBefore + 1);
    expect(s.spirits[0].mode).toBe('cursor');
    expect(s.spirits[0].dx).toBe(0);
    expect(s.spirits[0].dy).toBe(0);
    expect(s.spirits[0].avatar).toMatchObject({ status: 'suspended', hp: 17, x: savedPos.x, y: savedPos.y });

    // Advance while in overhead mode: suspended avatar does not drift or heal.
    for (let i = 0; i < 15; i++) step(s, cfg);
    expect(s.spirits[0].avatar).toMatchObject({ status: 'suspended', hp: 17, x: savedPos.x, y: savedPos.y });

    // Return to embodied mode: exact saved position (NEVER teleports to walkedSpiritPos again) and exact damaged HP!
    step(s, cfg, [{ type: 'spirit-mode', player: 0, mode: 'embodied' }]);
    expect(s.spirits[0].mode).toBe('embodied');
    expect(s.spirits[0].avatar).toMatchObject({ status: 'active', hp: 17, x: savedPos.x, y: savedPos.y });
  });

  it('heals active embodied avatars at their home castle and lets walking spirits repair damaged non-burning towers for gold', () => {
    const cfg = embodiedTestConfig({
      startingTowers: [{ player: 0, id: 'archer', x: 2, y: 2 }],
    });
    const s = createMatch(cfg);

    // 1. Active embodied avatar regenerates at home castle (+1 HP per AVATAR_HEAL_TICKS) and stops at maxHealth.
    step(s, cfg, [{ type: 'spirit-mode', player: 0, mode: 'embodied' }]);
    s.spirits[0].avatar!.hp = 35;
    for (let i = 0; i < AVATAR_HEAL_TICKS * 3; i++) step(s, cfg);
    expect(s.spirits[0].avatar!.hp).toBe(38);

    // Away from home castle, avatar does not regenerate.
    s.spirits[0].avatar!.x = 5 * CELL;
    for (let i = 0; i < AVATAR_HEAL_TICKS * 3; i++) step(s, cfg);
    expect(s.spirits[0].avatar!.hp).toBe(38);

    // 2. Walking spirit repairs a damaged friendly tower within reach for 1g per 2 HP (up to REPAIR_CHUNK_HP per action).
    step(s, cfg, [{ type: 'spirit-mode', player: 0, mode: 'walk' }]);
    const archer = s.towers[0];
    archer.hp = 3; // missing 9 HP (max 12)
    // Out of reach at castle (0,2) -> archer is at (2,2) (dist 2.0 > wisp reach 1.5).
    expect(step(s, cfg, [{ type: 'repair', player: 0, x: 2, y: 2 }])).toContainEqual(
      expect.objectContaining({ type: 'refused', reason: 'out-of-reach' }),
    );
    // Walk within reach of (2,2).
    s.spirits[0].x = 2 * CELL;
    s.spirits[0].y = 2 * CELL;
    // Refuses while actively burning.
    archer.fire = { phase: 'burning', timer: 0, spreadTimer: 10, burnTimer: 10 };
    expect(step(s, cfg, [{ type: 'repair', player: 0, x: 2, y: 2 }])).toContainEqual(
      expect.objectContaining({ type: 'refused', reason: 'burning' }),
    );
    delete archer.fire;

    const goldBefore = s.gold[0];
    const r1 = step(s, cfg, [{ type: 'repair', player: 0, x: 2, y: 2 }]);
    expect(r1).toContainEqual({ type: 'repaired', player: 0, uid: archer.uid, cell: archer.cell, amount: REPAIR_CHUNK_HP, cost: 3 });
    expect(archer.hp).toBe(3 + REPAIR_CHUNK_HP); // 9 HP
    expect(s.gold[0]).toBe(goldBefore - 3);

    // Second repair tops off the remaining 3 HP for 2 gold.
    const r2 = step(s, cfg, [{ type: 'repair', player: 0, x: 2, y: 2 }]);
    expect(r2).toContainEqual({ type: 'repaired', player: 0, uid: archer.uid, cell: archer.cell, amount: 3, cost: 2 });
    expect(archer.hp).toBe(12);
    // Already at full health -> refused cleanly.
    expect(step(s, cfg, [{ type: 'repair', player: 0, x: 2, y: 2 }])).toContainEqual(
      expect.objectContaining({ type: 'refused', reason: 'full-health' }),
    );
  });

  it('respects terrain obstacles and enemy buildings while embodied, and refuses build/sell/hold while allowing launch', () => {
    const cfg = embodiedTestConfig({
      rows: [
        '...........',
        '.#.........',
        '1#........2',
        '...........',
        '...........',
      ],
      startingTowers: [
        { player: 0, id: 'barracks', x: 0, y: 1 },
        { player: 1, id: 'archer', x: 2, y: 3 },
      ],
    });
    const s = createMatch(cfg);
    s.garrison[0].soldier = 2;

    step(s, cfg, [{ type: 'spirit-mode', player: 0, mode: 'embodied' }]);

    // Rock at (1,2) blocks walking directly east from castle (0,2).
    step(s, cfg, [{ type: 'spirit-move', player: 0, x: 1, y: 0 }]);
    for (let i = 0; i < 40; i++) step(s, cfg);
    expect(s.spirits[0].avatar!.x).toBeLessThan(CELL / 2);

    // Build and sell are refused with 'needs-spirit', hold with 'needs-walk', while launch succeeds!
    const buildAction: Action = { type: 'build', player: 0, tower: 'archer', x: 0, y: 3 };
    const sellAction: Action = { type: 'sell', player: 0, x: 0, y: 1 };
    const holdAction: Action = { type: 'hold', player: 0, x: 0, y: 2, way: 1 };
    const launchAction: Action = { type: 'launch', player: 0, target: 1 };
    const events = step(s, cfg, [buildAction, sellAction, holdAction, launchAction]);
    expect(events).toContainEqual({ type: 'refused', action: buildAction, reason: 'needs-spirit' });
    expect(events).toContainEqual({ type: 'refused', action: sellAction, reason: 'needs-spirit' });
    expect(events).toContainEqual({ type: 'refused', action: holdAction, reason: 'needs-walk' });
    expect(events).toContainEqual({ type: 'launched', player: 0, target: 1, count: 2 });
  });
});

describe('embodiment mechanic: tower targeting, death, respawn and suspendedTargetable', () => {
  it('lets hostile towers kill an embodied avatar, forces spirit view, blocks re-entry until exact respawnTicks, then respawns at castle', () => {
    const cfg = embodiedTestConfig({
      embodiment: { maxHealth: 6, respawnTicks: 60 },
      startingTowers: [{ player: 1, id: 'archer', x: 5, y: 2 }], // damage 2, fireTicks 48, range 2500
    });
    const s = createMatch(cfg);
    // Enter embodied mode and place avatar inside enemy archer range at (3, 2).
    step(s, cfg, [{ type: 'spirit-mode', player: 0, mode: 'embodied' }]);
    s.spirits[0].avatar!.x = 3 * CELL;
    s.spirits[0].avatar!.y = 2 * CELL;
    s.spirits[0].dx = 1;

    // Archer shoots 3 times (2 * 3 = 6 >= 6 HP): ticks 48, 96, 144.
    let deathTick = -1;
    let shots = 0;
    for (let i = 0; i < 160; i++) {
      const events = step(s, cfg);
      for (const e of events) {
        if (e.type === 'shot' && e.avatar === 0) shots++;
        if (e.type === 'avatar-death' && e.player === 0) deathTick = s.tick;
      }
      if (deathTick >= 0) break;
    }

    expect(shots).toBe(3);
    expect(deathTick).toBeGreaterThan(0);
    expect(s.spirits[0].mode).toBe('walk');
    expect(s.spirits[0].dx).toBe(0);
    expect(s.spirits[0].dy).toBe(0);
    expect(s.spirits[0].avatar).toMatchObject({ hp: 0, status: 'dead', respawnTimer: 60 });

    // Re-entering embodied mode and avatar actions are refused while dead.
    const reenter: Action = { type: 'spirit-mode', player: 0, mode: 'embodied' };
    const atk: Action = { type: 'avatar-attack', player: 0 };
    const abil: Action = { type: 'avatar-ability', player: 0 };
    const refused = step(s, cfg, [reenter, atk, abil]);
    expect(refused).toContainEqual({ type: 'refused', action: reenter, reason: 'avatar-dead' });
    expect(refused).toContainEqual({ type: 'refused', action: atk, reason: 'avatar-dead' });
    expect(refused).toContainEqual({ type: 'refused', action: abil, reason: 'avatar-dead' });
    expect(s.spirits[0].avatar!.respawnTimer).toBe(59);

    // Step 58 more ticks: still dead at respawnTimer === 1.
    for (let i = 0; i < 58; i++) step(s, cfg);
    expect(s.spirits[0].avatar!.status).toBe('dead');
    expect(s.spirits[0].avatar!.respawnTimer).toBe(1);

    // Tick deathTick + 60: exact respawn at castle in suspended state with full HP.
    const respawnEvents = step(s, cfg);
    const base0 = s.bases[0];
    const base0X = (base0 % s.width) * CELL;
    const base0Y = Math.floor(base0 / s.width) * CELL;
    expect(s.tick).toBe(deathTick + 60);
    expect(respawnEvents).toContainEqual({ type: 'avatar-respawn', player: 0, x: base0X, y: base0Y });
    expect(s.spirits[0].avatar).toEqual({
      hp: 6,
      status: 'suspended',
      x: base0X,
      y: base0Y,
      respawnTimer: 0,
      attackCooldown: 0,
      abilityCooldown: 0,
    });

    // Can re-enter embodied mode after respawn.
    const reenterOk = step(s, cfg, [reenter]);
    expect(reenterOk.filter((e) => e.type === 'refused')).toEqual([]);
    expect(s.spirits[0].mode).toBe('embodied');
    expect(s.spirits[0].avatar!.status).toBe('active');
  });

  it('respects suspendedTargetable false (protected) vs true (vulnerable) and prioritizes troops over avatars', () => {
    // 1. suspendedTargetable: false protects suspended avatar.
    const safeCfg = embodiedTestConfig({
      embodiment: { maxHealth: 10, suspendedTargetable: false },
      startingTowers: [{ player: 1, id: 'archer', x: 5, y: 2 }],
    });
    const safe = createMatch(safeCfg);
    safe.spirits[0].avatar!.x = 4 * CELL;
    safe.spirits[0].avatar!.y = 2 * CELL;
    expect(isAvatarTargetable(safe, safeCfg, 0)).toBe(false);
    for (let i = 0; i < 120; i++) step(safe, safeCfg);
    expect(safe.spirits[0].avatar!.hp).toBe(10);

    // 2. suspendedTargetable: true exposes suspended avatar to hostile tower fire.
    const vulnCfg = embodiedTestConfig({
      embodiment: { maxHealth: 4, suspendedTargetable: true },
      startingTowers: [{ player: 1, id: 'archer', x: 5, y: 2 }],
    });
    const vuln = createMatch(vulnCfg);
    step(vuln, vulnCfg, [{ type: 'spirit-mode', player: 0, mode: 'cursor' }]);
    vuln.spirits[0].avatar!.x = 4 * CELL;
    vuln.spirits[0].avatar!.y = 2 * CELL;
    expect(isAvatarTargetable(vuln, vulnCfg, 0)).toBe(true);

    // Put an enemy troop (player 0 soldier) in range: archer must shoot the troop FIRST before shooting the avatar!
    vuln.troops.push({ uid: 500, id: 'soldier', player: 0, target: 1, hp: 100, from: 2 * vuln.width + 4, to: 2 * vuln.width + 5, progress: 0 });
    vuln.towers[0].timer = 1;
    const firstShot = step(vuln, vulnCfg);
    expect(firstShot).toContainEqual(expect.objectContaining({ type: 'shot', target: 500 }));
    expect(vuln.spirits[0].avatar!.hp).toBe(4);

    // Remove the troop: now archer shoots twice (2 * 2 = 4) and kills the suspended avatar while player remains in cursor mode.
    vuln.troops = [];
    const events: GameEvent[] = [];
    for (let i = 0; i < 100; i++) events.push(...step(vuln, vulnCfg));
    expect(events).toContainEqual(expect.objectContaining({ type: 'avatar-death', player: 0 }));
    expect(vuln.spirits[0].avatar!.status).toBe('dead');
    expect(vuln.spirits[0].mode).toBe('cursor');
  });

  it('breaks tower avatar-targeting ties deterministically by lowest player index', () => {
    const cfg = embodiedTestConfig({
      rows: [
        '1.........2',
        '...........',
        '.....3.....',
      ],
      teams: [0, 1, 2],
      spirits: ['wisp', 'wisp', 'wisp'],
      embodiment: { maxHealth: 20, suspendedTargetable: true },
      startingTowers: [{ player: 2, id: 'archer', x: 5, y: 1 }],
    });
    const s = createMatch(cfg);
    // Place both player 0 and player 1 avatars at the exact same distance (1 cell) from tower at (5, 1).
    s.spirits[0].avatar!.x = 4 * CELL;
    s.spirits[0].avatar!.y = 1 * CELL;
    s.spirits[1].avatar!.x = 6 * CELL;
    s.spirits[1].avatar!.y = 1 * CELL;
    s.towers[0].timer = 1;

    const events = step(s, cfg);
    expect(events).toContainEqual(expect.objectContaining({ type: 'shot', avatar: 0 }));
    expect(s.spirits[0].avatar!.hp).toBe(18);
    expect(s.spirits[1].avatar!.hp).toBe(20);
  });
});

describe('embodiment mechanic: avatar-attack deterministic combat', () => {
  it('strikes nearest hostile troop (lowest uid on tie), awards bounty on kill, respects cooldown/range, and ignores allies', () => {
    const cfg = embodiedTestConfig({
      rows: [
        '1.........2',
        '...........',
        '.....3.....',
      ],
      teams: [0, 0, 1], // Players 0 and 1 are allies; player 2 is hostile.
      spirits: ['wisp', 'wisp', 'wisp'],
      embodiment: { attackDamage: 6, attackRange: 1500, attackCooldownTicks: 10 },
    });
    const s = createMatch(cfg);
    step(s, cfg, [{ type: 'spirit-mode', player: 0, mode: 'embodied' }]);
    s.spirits[0].avatar!.x = 5 * CELL;
    s.spirits[0].avatar!.y = 1 * CELL;

    // Ally troop right on top of avatar -> ignored!
    s.troops.push({ uid: 10, id: 'soldier', player: 1, target: 2, hp: 10, from: 1 * s.width + 5, to: 1 * s.width + 6, progress: 0 });
    // Hostile troop out of range (3 cells away) -> ignored!
    s.troops.push({ uid: 11, id: 'soldier', player: 2, target: 0, hp: 10, from: 1 * s.width + 8, to: 1 * s.width + 7, progress: 0 });

    const noTargetEvents = step(s, cfg, [{ type: 'avatar-attack', player: 0 }]);
    expect(noTargetEvents).toContainEqual({ type: 'refused', action: { type: 'avatar-attack', player: 0 }, reason: 'no-target' });
    expect(s.spirits[0].avatar!.attackCooldown).toBe(0);
    expect(s.troops.find((t) => t.uid === 10)!.hp).toBe(10);

    // Two hostile troops at equal distance (1 cell away), inserted in reverse uid order: lowest uid (20) must be struck first!
    s.troops.push({ uid: 25, id: 'soldier', player: 2, target: 0, hp: 6, from: 1 * s.width + 6, to: 1 * s.width + 5, progress: 0 });
    s.troops.push({ uid: 20, id: 'soldier', player: 2, target: 0, hp: 6, from: 1 * s.width + 4, to: 1 * s.width + 5, progress: 0 });
    expect(avatarAttackTarget(s, cfg, 0)?.uid).toBe(20);

    const goldBefore = s.gold[0];
    const hit1 = step(s, cfg, [{ type: 'avatar-attack', player: 0 }]);
    expect(hit1).toContainEqual({ type: 'avatar-attack', player: 0, target: 20, x: 4 * CELL, y: 1 * CELL });
    expect(hit1).toContainEqual({ type: 'death', x: 4 * CELL, y: 1 * CELL, player: 2 });
    expect(s.gold[0]).toBe(goldBefore + cfg.content.troops.soldier.bounty);
    expect(s.troops.find((t) => t.uid === 20)).toBeUndefined();
    expect(s.spirits[0].avatar!.attackCooldown).toBe(9);

    // Next tick: refused with 'on-cooldown'.
    const cooling = step(s, cfg, [{ type: 'avatar-attack', player: 0 }]);
    expect(cooling).toContainEqual({ type: 'refused', action: { type: 'avatar-attack', player: 0 }, reason: 'on-cooldown' });

    // Advance remaining 8 cooldown ticks (total 10 ticks since attack).
    for (let i = 0; i < 8; i++) step(s, cfg);
    expect(s.spirits[0].avatar!.attackCooldown).toBe(0);

    // Keep troop 25 in range and strike again cleanly on exact cooldown tick.
    const t25 = s.troops.find((t) => t.uid === 25)!;
    t25.from = 1 * s.width + 5;
    t25.to = 1 * s.width + 6;
    t25.progress = 0;
    const hit2 = step(s, cfg, [{ type: 'avatar-attack', player: 0 }]);
    expect(hit2).toContainEqual(expect.objectContaining({ type: 'avatar-attack', player: 0, target: 25 }));
    expect(s.troops.find((t) => t.uid === 25)).toBeUndefined();
  });

  it('refuses avatar-attack when not in embodied mode', () => {
    const cfg = embodiedTestConfig();
    const s = createMatch(cfg);
    const events = step(s, cfg, [{ type: 'avatar-attack', player: 0 }]);
    expect(events).toContainEqual({ type: 'refused', action: { type: 'avatar-attack', player: 0 }, reason: 'needs-embodied' });
  });
});

describe('embodiment mechanic: avatar-ability (ignite) and maze-breaching sacrifice', () => {
  it('ignites nearest wood wall (or explicit x,y), promotes telegraphed wood to burning, and reopens route even after avatar dies', () => {
    // Rock wall across x=5 with a wooden gate at (5,2) and a guarding stone tower at (6,2) that kills the avatar!
    const rows = [
      '...........',
      '.....#.....',
      '1.........2',
      '.....#.....',
      '.....#.....',
    ];
    const cfg = embodiedTestConfig({
      rows,
      startingTowers: [
        { player: 1, id: 'archer', x: 5, y: 2 }, // uid 1: wooden gate (health 12)
        { player: 1, id: 'woodland_stone_tower', x: 6, y: 1 }, // uid 2: stone guard (non-combustible, damage 2, range 2500)
      ],
      embodiment: { maxHealth: 2, ability: 'ignite', abilityRange: 1500, abilityCooldownTicks: 5, respawnTicks: 120 },
      fire: { ignitionTick: 36_000, ignitionIntervalTicks: 36_000, telegraphTicks: 3, spreadTicks: 100, burnTickInterval: 2, burnDamage: 4 },
    });
    const s = createMatch(cfg);
    const gateCell = 2 * s.width + 5;

    const routeCost = () => {
      const blocked = blockedCells(s, cfg);
      const cost = cellCosts(s, cfg);
      const d = distances(s, s.bases[1], blocked, cost);
      return Math.min(...[s.bases[0] + 1, s.bases[0] - s.width, s.bases[0] + s.width].filter((n) => d[n] >= 0).map((n) => d[n] + cost[n]));
    };
    const blockedCost = routeCost();

    // Enter embodied mode right next to the wooden gate at (4, 2).
    step(s, cfg, [{ type: 'spirit-mode', player: 0, mode: 'embodied' }]);
    s.spirits[0].avatar!.x = 4 * CELL;
    s.spirits[0].avatar!.y = 2 * CELL;
    expect(avatarIgniteTarget(s, cfg, 0)?.uid).toBe(1);

    // Explicit target on stone tower is refused with 'no-target' (not combustible).
    const stoneTry: Action = { type: 'avatar-ability', player: 0, x: 6, y: 1 };
    expect(step(s, cfg, [stoneTry])).toContainEqual({ type: 'refused', action: stoneTry, reason: 'no-target' });

    // Arm the guarding stone tower to kill the avatar on the very same tick as ignition!
    s.towers.find((t) => t.uid === 2)!.timer = 1;

    // Avatar sacrifices itself to ignite the wooden gate!
    const igniteEvents = step(s, cfg, [{ type: 'avatar-ability', player: 0 }]);
    expect(igniteEvents).toContainEqual({ type: 'fire', kind: 'telegraph', uid: 1, cell: gateCell });
    expect(igniteEvents).toContainEqual({ type: 'avatar-ability', player: 0, ability: 'ignite', cell: gateCell });
    expect(igniteEvents).toContainEqual({ type: 'avatar-death', player: 0, x: 4 * CELL, y: 2 * CELL });
    expect(s.spirits[0].avatar!.status).toBe('dead');
    expect(s.spirits[0].mode).toBe('walk');

    // Even with the avatar dead, the fire finishes telegraphing, burns the wooden gate down, and reopens the route!
    let destroyed = false;
    for (let i = 0; i < 20; i++) {
      for (const e of step(s, cfg)) {
        if (e.type === 'fire' && e.kind === 'destroyed' && e.uid === 1) destroyed = true;
      }
    }
    expect(destroyed).toBe(true);
    expect(s.towers.map((t) => t.uid)).toEqual([2]); // Stone guard stands; wood gate collapsed.
    expect(routeCost()).toBeLessThan(blockedCost);
  });

  it('promotes an already-telegraphed wood tower immediately to burning and refuses abilities when not configured', () => {
    const cfg = embodiedTestConfig({
      startingTowers: [
        { player: 1, id: 'archer', x: 5, y: 2 }, // uid 1
        { player: 1, id: 'archer', x: 3, y: 2 }, // uid 2
      ],
      embodiment: { ability: 'ignite', abilityCooldownTicks: 2, abilityRange: 1500 },
      fire: { ignitionTick: 36_000, ignitionIntervalTicks: 36_000, telegraphTicks: 20, spreadTicks: 100, burnTickInterval: 10, burnDamage: 4 },
    });
    const s = createMatch(cfg);
    step(s, cfg, [{ type: 'spirit-mode', player: 0, mode: 'embodied' }]);
    s.spirits[0].avatar!.x = 4 * CELL;
    s.spirits[0].avatar!.y = 2 * CELL;

    // Equal distance to uid 1 (5,2) and uid 2 (3,2) -> lowest uid (1) chosen.
    const e1 = step(s, cfg, [{ type: 'avatar-ability', player: 0 }]);
    expect(e1).toContainEqual({ type: 'fire', kind: 'telegraph', uid: 1, cell: 2 * s.width + 5 });
    expect(s.towers.find((t) => t.uid === 1)!.fire?.phase).toBe('telegraph');

    // Cooldown prevents immediate second activation.
    expect(step(s, cfg, [{ type: 'avatar-ability', player: 0, x: 5, y: 2 }])).toContainEqual({
      type: 'refused',
      action: { type: 'avatar-ability', player: 0, x: 5, y: 2 },
      reason: 'on-cooldown',
    });

    // After cooldown expires, targeting the telegraphed tower promotes it straight to 'burning'!
    const e2 = step(s, cfg, [{ type: 'avatar-ability', player: 0, x: 5, y: 2 }]);
    expect(e2).toContainEqual({ type: 'fire', kind: 'ignite', uid: 1, cell: 2 * s.width + 5 });
    expect(e2).toContainEqual({ type: 'avatar-ability', player: 0, ability: 'ignite', cell: 2 * s.width + 5 });
    expect(s.towers.find((t) => t.uid === 1)!.fire?.phase).toBe('burning');

    // Out-of-range and outside checks for explicit coordinates.
    step(s, cfg);
    expect(step(s, cfg, [{ type: 'avatar-ability', player: 0, x: 99, y: 2 }])).toContainEqual({
      type: 'refused',
      action: { type: 'avatar-ability', player: 0, x: 99, y: 2 },
      reason: 'outside',
    });
    s.spirits[0].avatar!.x = 0;
    expect(step(s, cfg, [{ type: 'avatar-ability', player: 0, x: 3, y: 2 }])).toContainEqual({
      type: 'refused',
      action: { type: 'avatar-ability', player: 0, x: 3, y: 2 },
      reason: 'out-of-reach',
    });

    // Scenario with embodiment WITHOUT ability refuses avatar-ability cleanly.
    const noAbilityCfg = embodiedTestConfig({
      fire: null,
      embodiment: {
        maxHealth: 40,
        moveSpeedPercent: 100,
        attackDamage: 5,
        attackRange: 1500,
        attackCooldownTicks: 30,
        respawnTicks: 120,
        suspendedTargetable: false,
        ability: undefined,
        abilityCooldownTicks: undefined,
        abilityRange: undefined,
      },
    });
    delete noAbilityCfg.embodiment!.ability;
    delete noAbilityCfg.embodiment!.abilityCooldownTicks;
    delete noAbilityCfg.embodiment!.abilityRange;
    expect(problems(noAbilityCfg)).toEqual([]);
    const ns = createMatch(noAbilityCfg);
    step(ns, noAbilityCfg, [{ type: 'spirit-mode', player: 0, mode: 'embodied' }]);
    expect(step(ns, noAbilityCfg, [{ type: 'avatar-ability', player: 0 }])).toContainEqual({
      type: 'refused',
      action: { type: 'avatar-ability', player: 0 },
      reason: 'not-available',
    });
  });

  it('never ignites own or allied wooden towers via auto-target or explicit coordinates', () => {
    const cfg = embodiedTestConfig({
      rows: [
        '1.......2',
        '.........',
        '....3....',
      ],
      teams: [0, 0, 1],
      startingTowers: [
        { player: 0, id: 'archer', x: 3, y: 1 }, // own wood (uid 1)
        { player: 1, id: 'archer', x: 5, y: 1 }, // allied wood (uid 2)
      ],
      embodiment: { ability: 'ignite', abilityCooldownTicks: 2, abilityRange: 2000 },
      fire: { ignitionTick: 36_000, ignitionIntervalTicks: 36_000, telegraphTicks: 20, spreadTicks: 100, burnTickInterval: 10, burnDamage: 4 },
    });
    const s = createMatch(cfg);
    step(s, cfg, [{ type: 'spirit-mode', player: 0, mode: 'embodied' }]);
    s.spirits[0].avatar!.x = 4 * CELL;
    s.spirits[0].avatar!.y = 1 * CELL;

    expect(avatarIgniteTarget(s, cfg, 0)).toBeNull();
    expect(step(s, cfg, [{ type: 'avatar-ability', player: 0 }])).toContainEqual({
      type: 'refused',
      action: { type: 'avatar-ability', player: 0 },
      reason: 'no-target',
    });
    expect(step(s, cfg, [{ type: 'avatar-ability', player: 0, x: 3, y: 1 }])).toContainEqual({
      type: 'refused',
      action: { type: 'avatar-ability', player: 0, x: 3, y: 1 },
      reason: 'no-target',
    });
    expect(step(s, cfg, [{ type: 'avatar-ability', player: 0, x: 5, y: 1 }])).toContainEqual({
      type: 'refused',
      action: { type: 'avatar-ability', player: 0, x: 5, y: 1 },
      reason: 'no-target',
    });
    expect(s.towers.every((t) => t.fire === undefined)).toBe(true);
  });
});

describe('embodiment mechanic: manifest registration and validation', () => {
  const baseManifest = {
    version: SCENARIO_VERSION,
    id: 'avatar-test',
    name: 'Avatar Test',
    description: 'Validates embodiment mechanic registration.',
    maps: [{ id: 'rocky-pass', modes: ['duel'] }],
    content: {
      troops: { use: ['soldier', 'knight'] },
      towers: {
        use: ['archer', 'barracks', 'knight_hall'],
        overrides: {
          archer: { material: 'wood', health: 12 },
          barracks: { material: 'wood', health: 18 },
          knight_hall: { material: 'wood', health: 24 },
        },
      },
      spirits: { use: ['wisp', 'mire'] },
      terrain: { use: ['ground', 'rock'] },
      machines: { use: [] },
    },
  };

  it('parses and resolves valid embodiment mechanics with and without ignite ability', () => {
    const withIgnite = parseScenarioManifest({
      ...baseManifest,
      mechanics: { fire: SLOW_AMBIENT_FIRE, embodiment: BASE_EMBODIMENT },
    });
    const cfgWithIgnite = resolveScenarioConfig(withIgnite, maps['rocky-pass'], 'duel');
    expect(cfgWithIgnite.embodiment).toEqual(BASE_EMBODIMENT);
    expect(problems(cfgWithIgnite)).toEqual([]);

    const { ability: _a, abilityCooldownTicks: _c, abilityRange: _r, ...combatOnly } = BASE_EMBODIMENT;
    const withoutIgnite = parseScenarioManifest({
      ...baseManifest,
      mechanics: { embodiment: combatOnly },
    });
    const cfgWithoutIgnite = resolveScenarioConfig(withoutIgnite, maps['rocky-pass'], 'duel');
    expect(cfgWithoutIgnite.embodiment).toEqual(combatOnly);
    expect('fire' in cfgWithoutIgnite).toBe(false);
    expect(problems(cfgWithoutIgnite)).toEqual([]);
  });

  it('rejects malformed embodiment configs and ignite without fire', () => {
    expect(() => parseScenarioManifest({
      ...baseManifest,
      mechanics: { embodiment: { ...BASE_EMBODIMENT, maxHealth: 0 } },
    })).toThrow('embodiment.maxHealth must be a whole number from 1 to 10000');

    expect(() => parseScenarioManifest({
      ...baseManifest,
      mechanics: { embodiment: { ...BASE_EMBODIMENT, respawnTicks: 30 } },
    })).toThrow('embodiment.respawnTicks must be a whole number from 60 to 36000');

    expect(() => parseScenarioManifest({
      ...baseManifest,
      mechanics: { embodiment: { ...BASE_EMBODIMENT, suspendedTargetable: 'yes' } },
    })).toThrow('embodiment.suspendedTargetable must be true or false');

    expect(() => parseScenarioManifest({
      ...baseManifest,
      mechanics: { embodiment: { ...BASE_EMBODIMENT, ability: 'fireball' } },
    })).toThrow('embodiment.ability must be "ignite"');

    const { ability: _a, ...strayAbilityFields } = BASE_EMBODIMENT;
    expect(() => parseScenarioManifest({
      ...baseManifest,
      mechanics: { embodiment: strayAbilityFields },
    })).toThrow('abilityCooldownTicks is only allowed when ability is set');

    // Ignite requested without fire mechanic fails validate.ts with a plain-English message.
    const manifestMissingFire = parseScenarioManifest({
      ...baseManifest,
      mechanics: { embodiment: BASE_EMBODIMENT },
    });
    const badCfg = resolveScenarioConfig(manifestMissingFire, maps['rocky-pass'], 'duel');
    expect(problems(badCfg)).toContain('embodiment mechanic: ability "ignite" requires the fire mechanic to be enabled.');
  });
});

describe('embodiment mechanic: online lockstep sync, RoomCore cleaning and v5 replay', () => {
  it('synchronizes two browsers, reconnect and spectator across switching, combat, ignite, death and respawn with zero desync', () => {
    let seed = 77;
    const rng = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const room = new RoomCore(rng);

    const buildEmbodiedConfig = () => {
      const cfg = configForScenario('woodland-siege', { map: 'rocky-pass', mode: 'duel' }, defaultMatchSettings);
      cfg.embodiment = {
        maxHealth: 4,
        moveSpeedPercent: 180,
        attackDamage: 6,
        attackRange: 2500,
        attackCooldownTicks: 15,
        respawnTicks: 60,
        suspendedTargetable: true,
        ability: 'ignite',
        abilityCooldownTicks: 30,
        abilityRange: 2500,
      };
      return cfg;
    };

    class FakeBrowser {
      inbox: ServerMessage[] = [];
      game: Lockstep | null = null;
      desync = false;
      events: GameEvent[] = [];
      constructor(readonly id: string) {}
      connect() { room.join(this.id, this.id, 'test', (m) => this.inbox.push(structuredClone(m))); }
      send(m: ClientMessage) { room.receive(this.id, structuredClone(m)); }
      catchUp() {
        for (const m of this.inbox.splice(0)) {
          if (m.t === 'start') this.game = new Lockstep(m, buildEmbodiedConfig());
          if (m.t === 'turn') this.game?.receive(m);
          if (m.t === 'desync') this.desync = true;
        }
        for (let r = this.game?.step(); r; r = this.game!.step()) {
          this.events.push(...r.events);
          if (r.report) this.send({ t: 'fingerprint', ...r.report });
        }
      }
    }

    const [a, b, spectator] = ['a', 'b', 'c'].map((id) => new FakeBrowser(id));
    a.connect();
    b.connect();
    a.send({ t: 'setup', scenario: 'woodland-siege', map: 'rocky-pass', mode: 'duel' });
    a.send({ t: 'start' });

    const totalTurns = Math.ceil(1560 / TURN_TICKS);
    const scale = 6 / TURN_TICKS;
    for (let turn = 0; turn < totalTurns; turn++) {
      // Build wooden towers on both sides, launch troops, then enter embodied mode and engage.
      if (turn === Math.round(2 * scale)) {
        a.send({ t: 'action', action: { type: 'spirit-mode', player: 0, mode: 'cursor' } });
        a.send({ t: 'action', action: { type: 'build', player: 0, tower: 'archer', x: 3, y: 5 } });
        b.send({ t: 'action', action: { type: 'spirit-mode', player: 1, mode: 'cursor' } });
        b.send({ t: 'action', action: { type: 'build', player: 1, tower: 'archer', x: 18, y: 5 } });
      }
      if (turn === Math.round(5 * scale)) {
        // Spoofed player id & malformed coordinates must be cleaned/dropped consistently by RoomCore.
        b.send({ t: 'action', action: { type: 'spirit-mode', player: 0, mode: 'embodied' } });
        b.send({ t: 'action', action: { type: 'avatar-ability', player: 0, x: 3.5 as number, y: 5 } });
        a.send({ t: 'action', action: { type: 'spirit-mode', player: 0, mode: 'embodied' } });
        a.send({ t: 'action', action: { type: 'spirit-move', player: 0, x: 1, y: 0 } });
        b.send({ t: 'action', action: { type: 'spirit-move', player: 1, x: -1, y: 0 } });
      }
      if (turn === Math.round(45 * scale) || turn === Math.round(90 * scale)) {
        // Launch trained troops (barracks trains every 240 ticks) so embodied avatars strike enemy troops!
        a.send({ t: 'action', action: { type: 'launch', player: 0, target: 1 } });
        b.send({ t: 'action', action: { type: 'launch', player: 1, target: 0 } });
      }
      if (turn >= Math.round(50 * scale) && turn % Math.round(5 * scale) === 0) {
        a.send({ t: 'action', action: { type: 'avatar-attack', player: 0 } });
        b.send({ t: 'action', action: { type: 'avatar-attack', player: 1 } });
        a.send({ t: 'action', action: { type: 'avatar-ability', player: 0 } });
        b.send({ t: 'action', action: { type: 'avatar-ability', player: 1 } });
      }
      if (turn === Math.round(70 * scale)) {
        // Briefly switch back to spirit mode, then back to embodied.
        a.send({ t: 'action', action: { type: 'spirit-mode', player: 0, mode: 'walk' } });
      }
      if (turn === Math.round(75 * scale)) {
        a.send({ t: 'action', action: { type: 'spirit-mode', player: 0, mode: 'embodied' } });
        a.send({ t: 'action', action: { type: 'spirit-move', player: 0, x: 1, y: 0 } });
      }
      room.turn();
      a.catchUp();
      if (turn < Math.round(120 * scale) || turn > Math.round(150 * scale)) b.catchUp();
      if (turn === Math.round(120 * scale)) { room.leave('b'); b.inbox = []; b.game = null; }
      if (turn === Math.round(150 * scale)) b.connect();
      if (turn === Math.round(180 * scale)) spectator.connect();
      if (turn >= Math.round(180 * scale)) spectator.catchUp();
    }
    for (const browser of [a, b, spectator]) browser.catchUp();

    expect(a.game!.match.state.tick).toBe(totalTurns * TURN_TICKS);
    // Confirm embodied combat, ignite, death and respawn actually happened during the online match!
    expect(a.events.some((e) => e.type === 'avatar-attack')).toBe(true);
    expect(a.events.some((e) => e.type === 'avatar-ability')).toBe(true);
    expect(a.events.some((e) => e.type === 'avatar-death')).toBe(true);
    expect(a.events.some((e) => e.type === 'avatar-respawn')).toBe(true);

    const fp = fingerprint(a.game!.match.state);
    expect(fingerprint(b.game!.match.state)).toBe(fp);
    expect(fingerprint(spectator.game!.match.state)).toBe(fp);
    expect(a.desync || b.desync || spectator.desync).toBe(false);

    // v5 replay reproduces the exact state fingerprint!
    const replay = JSON.parse(JSON.stringify(a.game!.match.replay()));
    expect(replay.version).toBe(5);
    expect(replay.config.embodiment).toEqual(a.game!.config.embodiment);
    expect(fingerprint(runReplay(replay))).toBe(fp);
  });

  it('unleashes Wisp Wildfire Surge (AoE damage + wood ignition) and Mire Quake (AoE damage + stone damage + slow debuff)', () => {
    const cfg = configForScenario('avatar-breach', { map: 'rocky-pass', mode: 'duel' });
    cfg.map = {
      name: 'Spirit powers test',
      rows: ['...........', '...........', '1.........2', '...........', '...........'],
      startingTowers: [
        { player: 1, id: 'archer', x: 5, y: 1 }, // wood (12 HP)
        { player: 1, id: 'breach_stone_tower', x: 6, y: 2 }, // stone (40 HP)
        { player: 0, id: 'breach_stone_tower', x: 3, y: 2 }, // player 0 stone (40 HP)
      ],
    };
    const s = createMatch(cfg);
    // P0 is Wisp, P1 is Mire. Enter embodied mode for both.
    step(s, cfg, [
      { type: 'spirit-mode', player: 0, mode: 'embodied' },
      { type: 'spirit-mode', player: 1, mode: 'embodied' },
    ]);
    s.spirits[0].avatar!.x = 5 * CELL;
    s.spirits[0].avatar!.y = 2 * CELL;
    // Place two enemy troops near P0: a Soldier (6 HP, killed) and a Knight (36 HP, damaged).
    s.troops.push(
      { uid: 500, id: 'soldier', player: 1, target: 0, hp: 6, from: 2 * s.width + 5, to: 2 * s.width + 4, progress: 0 },
      { uid: 501, id: 'knight', player: 1, target: 0, hp: 36, from: 2 * s.width + 6, to: 2 * s.width + 5, progress: 0 },
    );

    const wispEvents = step(s, cfg, [{ type: 'avatar-power', player: 0 }]);
    expect(wispEvents).toContainEqual(expect.objectContaining({ type: 'avatar-power', player: 0, kind: 'wildfire', troopsHit: 2, towersHit: 2 }));
    expect(s.troops.some((t) => t.uid === 500)).toBe(false); // Soldier killed by 12 AoE damage
    expect(s.troops.find((t) => t.uid === 501)?.hp).toBe(24); // Knight took 12 damage
    expect(s.towers.find((t) => t.uid === 1)?.fire?.phase).toBe('burning'); // Enemy wood archer ignited!
    expect(s.towers.find((t) => t.uid === 1)?.hp).toBe(8); // 12 - 4 towerDamage
    expect(s.towers.find((t) => t.uid === 2)?.hp).toBe(20); // Enemy stone took 4 towerDamage (24 - 4)
    expect(s.spirits[0].avatar!.powerCooldown).toBe(1199);

    // Cooldown prevents immediate recast.
    expect(step(s, cfg, [{ type: 'avatar-power', player: 0 }])).toContainEqual({
      type: 'refused',
      action: { type: 'avatar-power', player: 0 },
      reason: 'on-cooldown',
    });

    // Now test P1 (Mire) Mire Quake near P0's stone tower and a P0 knight!
    s.spirits[1].avatar!.x = 3 * CELL;
    s.spirits[1].avatar!.y = 2 * CELL;
    s.troops.push({ uid: 600, id: 'knight', player: 0, target: 1, hp: 30, from: 2 * s.width + 3, to: 2 * s.width + 4, progress: 0 });
    const mireEvents = step(s, cfg, [{ type: 'avatar-power', player: 1 }]);
    expect(mireEvents).toContainEqual(expect.objectContaining({ type: 'avatar-power', player: 1, kind: 'quake', troopsHit: 1, towersHit: 1 }));
    expect(s.towers.find((t) => t.uid === 3)?.hp).toBe(14); // Stone tower took 10 siege damage (24 - 10)!
    const slowed = s.troops.find((t) => t.uid === 600)!;
    expect(slowed.hp).toBe(20); // Took 10 AoE damage
    expect(slowed.slowPercent).toBe(45);
    expect(slowed.slowTimer).toBe(299);
    // Verify slowed troop moves slower than normal speed.
    const progressBefore = slowed.progress;
    step(s, cfg);
    const normalStep = Math.floor((cfg.content.troops.knight.speed * 115) / 100);
    expect(slowed.progress - progressBefore).toBeLessThan(normalStep);
  });
});

describe('avatar-breach scenario pack: validation, bots, v5 replay and full combined sync', () => {
  it('discovers and validates avatar-breach with fire, garrisons, embodiment and stone firebreak theme', () => {
    expect(scenarioIds).toContain('avatar-breach');
    expect(isScenario('avatar-breach')).toBe(true);
    expect(scenarioProblems()).toEqual([]);

    const cfg = configForScenario('avatar-breach', { map: 'rocky-pass', mode: 'duel' });
    expect(problems(cfg)).toEqual([]);
    expect(cfg.scenario).toEqual({ id: 'avatar-breach', version: 1 });
    expect(cfg.content.towers.archer).toMatchObject({ material: 'wood', health: 12, extendsTerritory: false });
    expect(cfg.content.towers.barracks).toMatchObject({ material: 'wood', health: 18 });
    expect(cfg.content.towers.knight_hall).toMatchObject({ material: 'wood', health: 24 });
    expect(cfg.content.towers.breach_stone_tower).toEqual({
      label: 'Stone Tower',
      kind: 'shooter',
      cost: 40,
      range: 2500,
      fireTicks: 48,
      damage: 2,
      material: 'stone',
      health: 24,
      targetsTowers: false,
      extendsTerritory: false,
    });
    expect(cfg.content.spirits.wisp.kit).toEqual(['archer', 'breach_stone_tower', 'barracks']);
    expect(cfg.content.spirits.mire.kit).toEqual(['archer', 'breach_stone_tower', 'knight_hall']);
    expect(cfg.fire).toEqual({
      ignitionTick: 4800,
      ignitionIntervalTicks: 3600,
      telegraphTicks: 180,
      spreadTicks: 120,
      burnTickInterval: 60,
      burnDamage: 2,
    });
    expect(cfg.garrisons).toEqual({
      spawnOrigin: 'spawner',
      deploymentPolicy: 'manual',
      localDefenders: true,
      localCapacity: 3,
      guardRadius: 2500,
      rallyRadius: 4000,
      meleeDamage: 3,
      meleeTicks: 30,
      consumeCapacityWhileDeployed: true,
    });
    expect(cfg.embodiment).toEqual({
      maxHealth: 30,
      moveSpeedPercent: 100,
      attackDamage: 4,
      attackRange: 1500,
      attackCooldownTicks: 30,
      respawnTicks: 1800,
      suspendedTargetable: false,
      ability: 'ignite',
      abilityCooldownTicks: 420,
      abilityRange: 1500,
      powers: {
        mire: {
          kind: 'quake',
          label: 'Mire Quake',
          radius: 3000,
          cooldownTicks: 1200,
          troopDamage: 10,
          towerDamage: 10,
          slowTicks: 300,
          slowPercent: 45,
        },
        wisp: {
          kind: 'wildfire',
          label: 'Wildfire Surge',
          radius: 2800,
          cooldownTicks: 1200,
          troopDamage: 12,
          towerDamage: 4,
          ignitesWood: true,
        },
      },
    });
    expect(scenarioTheme('avatar-breach')).toEqual({
      towers: { breach_stone_tower: 'square-watchtower' },
    });
  });

  it('plays a deterministic avatar-breach bot match and reproduces its exact fingerprint via v5 replay', () => {
    const cfg = configForScenario('avatar-breach', { map: 'rocky-pass', mode: 'duel' });
    const match = new Match(cfg);
    const bots = [createBot(0, 11), createBot(1, 1011)];
    while (match.state.tick < 60 * 90 && match.state.winner === null) {
      match.step(bots.flatMap((b) => b(match.state, cfg)));
    }
    expect(match.state.tick).toBeGreaterThan(0);
    const fp = fingerprint(match.state);
    const replay = JSON.parse(JSON.stringify(match.replay()));
    expect(replay.version).toBe(5);
    expect(replay.config.scenario).toEqual({ id: 'avatar-breach', version: 1 });
    expect(replay.config.embodiment).toEqual(cfg.embodiment);
    expect(replay.config.garrisons).toEqual(cfg.garrisons);
    expect(replay.config.fire).toEqual(cfg.fire);
    expect(fingerprint(runReplay(replay))).toBe(fp);
  });

  it('synchronizes avatar-breach across 2 clients + reconnect + spectator through embodiment, rally, ignite, fire breach and respawn', () => {
    let seed = 109;
    const rng = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const room = new RoomCore(rng);

    class FakeBrowser {
      inbox: ServerMessage[] = [];
      game: Lockstep | null = null;
      desync = false;
      events: GameEvent[] = [];
      constructor(readonly id: string) {}
      connect() { room.join(this.id, this.id, 'test', (m) => this.inbox.push(structuredClone(m))); }
      send(m: ClientMessage) { room.receive(this.id, structuredClone(m)); }
      catchUp() {
        for (const m of this.inbox.splice(0)) {
          if (m.t === 'start') {
            const cfg = configForScenario(m.scenario, m, m.settings);
            // Keep respawn quick enough for a deterministic end-to-end breach + respawn check within the test turn budget.
            cfg.embodiment = { ...cfg.embodiment!, maxHealth: 6, respawnTicks: 90 };
            this.game = new Lockstep(m, cfg);
          }
          if (m.t === 'turn') this.game?.receive(m);
          if (m.t === 'desync') this.desync = true;
        }
        for (let r = this.game?.step(); r; r = this.game!.step()) {
          this.events.push(...r.events);
          if (r.report) this.send({ t: 'fingerprint', ...r.report });
        }
      }
    }

    const [a, b, spectator] = ['a', 'b', 'c'].map((id) => new FakeBrowser(id));
    a.connect();
    b.connect();
    a.send({ t: 'setup', scenario: 'avatar-breach', map: 'rocky-pass', mode: 'duel' });
    a.send({ t: 'start' });

    const scale = 6 / TURN_TICKS;
    for (let turn = 0; turn < Math.round(560 * scale); turn++) {
      // Wait for starting barracks to train local defenders (~240 ticks), build wooden archer on P1 side.
      if (turn === Math.round(5 * scale)) {
        b.send({ t: 'action', action: { type: 'spirit-mode', player: 1, mode: 'cursor' } });
        b.send({ t: 'action', action: { type: 'build', player: 1, tower: 'archer', x: 18, y: 5 } });
      }
      if (turn === Math.round(50 * scale)) {
        // Player 0 embodies, rallies local defenders behind the avatar, and marches east toward Player 1's wooden archer at (18, 5).
        a.send({ t: 'action', action: { type: 'spirit-mode', player: 0, mode: 'embodied' } });
        a.send({ t: 'action', action: { type: 'garrison-order', player: 0, order: 'rally' } });
        a.send({ t: 'action', action: { type: 'spirit-move', player: 0, x: 1, y: 0 } });
      }
      if (turn === Math.round(60 * scale)) {
        // Player 1 sends local defenders to assault so embodied avatar and rallied squad clash along the lane.
        b.send({ t: 'action', action: { type: 'garrison-order', player: 1, order: 'assault', target: 0 } });
      }
      if (turn >= Math.round(70 * scale) && turn <= Math.round(160 * scale) && turn % Math.round(4 * scale) === 0) {
        a.send({ t: 'action', action: { type: 'avatar-attack', player: 0 } });
        a.send({ t: 'action', action: { type: 'avatar-ability', player: 0, x: 18, y: 5 } });
      }
      room.turn();
      a.catchUp();
      if (turn < Math.round(240 * scale) || turn > Math.round(280 * scale)) b.catchUp();
      if (turn === Math.round(240 * scale)) { room.leave('b'); b.inbox = []; b.game = null; }
      if (turn === Math.round(280 * scale)) b.connect();
      if (turn === Math.round(360 * scale)) spectator.connect();
      if (turn >= Math.round(360 * scale)) spectator.catchUp();
    }
    for (const browser of [a, b, spectator]) browser.catchUp();

    expect(a.events.some((e) => e.type === 'garrison-order' && e.order === 'rally')).toBe(true);
    expect(a.events.some((e) => e.type === 'avatar-ability' && e.ability === 'ignite')).toBe(true);
    expect(a.events.some((e) => e.type === 'fire' && e.kind === 'destroyed')).toBe(true);
    expect(a.events.some((e) => e.type === 'avatar-death' && e.player === 0)).toBe(true);
    expect(a.events.some((e) => e.type === 'avatar-respawn' && e.player === 0)).toBe(true);

    const fp = fingerprint(a.game!.match.state);
    expect(fingerprint(b.game!.match.state)).toBe(fp);
    expect(fingerprint(spectator.game!.match.state)).toBe(fp);
    expect(a.desync || b.desync || spectator.desync).toBe(false);

    const replay = JSON.parse(JSON.stringify(a.game!.match.replay()));
    expect(replay.version).toBe(5);
    expect(fingerprint(runReplay(replay))).toBe(fp);
  });

  it('unleashes Wisp Wildfire Surge (AoE damage + wood ignition) and Mire Quake (AoE damage + stone damage + slow debuff)', () => {
    const cfg = configForScenario('avatar-breach', { map: 'rocky-pass', mode: 'duel' });
    cfg.map = {
      name: 'Spirit powers test',
      rows: ['...........', '...........', '1.........2', '...........', '...........'],
      startingTowers: [
        { player: 1, id: 'archer', x: 5, y: 1 }, // wood (12 HP)
        { player: 1, id: 'breach_stone_tower', x: 6, y: 2 }, // stone (40 HP)
        { player: 0, id: 'breach_stone_tower', x: 3, y: 2 }, // player 0 stone (40 HP)
      ],
    };
    const s = createMatch(cfg);
    // P0 is Wisp, P1 is Mire. Enter embodied mode for both.
    step(s, cfg, [
      { type: 'spirit-mode', player: 0, mode: 'embodied' },
      { type: 'spirit-mode', player: 1, mode: 'embodied' },
    ]);
    s.spirits[0].avatar!.x = 5 * CELL;
    s.spirits[0].avatar!.y = 2 * CELL;
    // Place two enemy troops near P0: a Soldier (6 HP, killed) and a Knight (36 HP, damaged).
    s.troops.push(
      { uid: 500, id: 'soldier', player: 1, target: 0, hp: 6, from: 2 * s.width + 5, to: 2 * s.width + 4, progress: 0 },
      { uid: 501, id: 'knight', player: 1, target: 0, hp: 36, from: 2 * s.width + 6, to: 2 * s.width + 5, progress: 0 },
    );

    const wispEvents = step(s, cfg, [{ type: 'avatar-power', player: 0 }]);
    expect(wispEvents).toContainEqual(expect.objectContaining({ type: 'avatar-power', player: 0, kind: 'wildfire', troopsHit: 2, towersHit: 2 }));
    expect(s.troops.some((t) => t.uid === 500)).toBe(false); // Soldier killed by 12 AoE damage
    expect(s.troops.find((t) => t.uid === 501)?.hp).toBe(24); // Knight took 12 damage
    expect(s.towers.find((t) => t.uid === 1)?.fire?.phase).toBe('burning'); // Enemy wood archer ignited!
    expect(s.towers.find((t) => t.uid === 1)?.hp).toBe(8); // 12 - 4 towerDamage
    expect(s.towers.find((t) => t.uid === 2)?.hp).toBe(20); // Enemy stone took 4 towerDamage (24 - 4)
    expect(s.spirits[0].avatar!.powerCooldown).toBe(1199);

    // Cooldown prevents immediate recast.
    expect(step(s, cfg, [{ type: 'avatar-power', player: 0 }])).toContainEqual({
      type: 'refused',
      action: { type: 'avatar-power', player: 0 },
      reason: 'on-cooldown',
    });

    // Now test P1 (Mire) Mire Quake near P0's stone tower and a P0 knight!
    s.spirits[1].avatar!.x = 3 * CELL;
    s.spirits[1].avatar!.y = 2 * CELL;
    s.troops.push({ uid: 600, id: 'knight', player: 0, target: 1, hp: 30, from: 2 * s.width + 3, to: 2 * s.width + 4, progress: 0 });
    const mireEvents = step(s, cfg, [{ type: 'avatar-power', player: 1 }]);
    expect(mireEvents).toContainEqual(expect.objectContaining({ type: 'avatar-power', player: 1, kind: 'quake', troopsHit: 1, towersHit: 1 }));
    expect(s.towers.find((t) => t.uid === 3)?.hp).toBe(14); // Stone tower took 10 siege damage (24 - 10)!
    const slowed = s.troops.find((t) => t.uid === 600)!;
    expect(slowed.hp).toBe(20); // Took 10 AoE damage
    expect(slowed.slowPercent).toBe(45);
    expect(slowed.slowTimer).toBe(299);
    // Verify slowed troop moves slower than normal speed.
    const progressBefore = slowed.progress;
    step(s, cfg);
    const normalStep = Math.floor((cfg.content.troops.knight.speed * 115) / 100);
    expect(slowed.progress - progressBefore).toBeLessThan(normalStep);
  });

  it('lets embodied avatars smash enemy towers with Strike, keeps Stone Towers anti-troop only, and restricts territory spread to spawners', () => {
    const cfg = configForScenario('avatar-breach', { map: 'rocky-pass', mode: 'duel' });
    cfg.map = {
      name: 'Anti-creep test',
      rows: ['...........', '...........', '1.........2', '...........', '...........'],
      startingTowers: [
        { player: 0, id: 'breach_stone_tower', x: 3, y: 2 },
        { player: 1, id: 'breach_stone_tower', x: 5, y: 2 },
        { player: 0, id: 'barracks', x: 1, y: 0 },
      ],
    };
    const s = createMatch(cfg);

    // 1. Stone Towers (targetsTowers: false) do NOT shoot each other even when 2 cells apart (within 2.5 range).
    const p0Stone = s.towers.find((t) => t.uid === 1)!;
    const p1Stone = s.towers.find((t) => t.uid === 2)!;
    for (let i = 0; i < 60; i++) step(s, cfg);
    expect(p0Stone.hp).toBe(24);
    expect(p1Stone.hp).toBe(24);

    // 2. Territory: Stone Tower at (3,2) does NOT extend territory to (6,2) (dist 3 from Stone, dist 5 from Barracks (1,0)),
    // while Barracks at (1,0) DOES extend territory to (4,0) (dist 3 from Barracks, dist 4 from Castle (0,2)).
    expect(step(s, cfg, [
      { type: 'spirit-mode', player: 0, mode: 'cursor' },
      { type: 'build', player: 0, tower: 'archer', x: 6, y: 2 },
    ])).toContainEqual(expect.objectContaining({ type: 'refused', reason: 'not-your-land' }));
    expect(step(s, cfg, [{ type: 'build', player: 0, tower: 'archer', x: 4, y: 0 }])).not.toContainEqual(
      expect.objectContaining({ type: 'refused' }),
    );

    // 3. Embodied avatar F Strike smashes enemy Stone Tower in melee (5 dmg/strike, 5 strikes destroys 24-HP Stone Tower).
    step(s, cfg, [{ type: 'spirit-mode', player: 0, mode: 'embodied' }]);
    s.spirits[0].avatar!.x = 4 * CELL;
    s.spirits[0].avatar!.y = 2 * CELL;
    let destroyed = false;
    for (let strike = 0; strike < 5 && !destroyed; strike++) {
      const events = step(s, cfg, [{ type: 'avatar-attack', player: 0 }]);
      expect(events).toContainEqual(expect.objectContaining({ type: 'avatar-attack', player: 0, tower: p1Stone.uid }));
      if (events.some((e) => e.type === 'tower-destroyed' && e.uid === p1Stone.uid)) destroyed = true;
      for (let wait = 0; wait < cfg.embodiment!.attackCooldownTicks && !destroyed; wait++) step(s, cfg);
    }
    expect(destroyed).toBe(true);
    expect(s.towers.some((t) => t.uid === p1Stone.uid)).toBe(false);
  });
});

describe('zero impact on default scenario and legacy replays', () => {
  it('adds no extra keys to default Config, State, or Spirit, refuses embodied actions cleanly, and preserves 00abcb25', () => {
    const legacy: Config = { map: maps[defaultChoice.map], rules: gameRules, content, teams: [...modes.duel.teams] };
    const defaultCfg = configFor(defaultChoice);
    const defaultScenarioCfg = configForScenario('default', defaultChoice);
    expect(defaultCfg).toEqual(legacy);
    expect(defaultScenarioCfg).toEqual(legacy);
    expect('embodiment' in defaultCfg).toBe(false);
    expect('embodiment' in defaultScenarioCfg).toBe(false);
    expect('embodiment' in configForScenario('stronghold-trial', { map: 'rocky-pass', mode: 'duel' })).toBe(false);
    expect('embodiment' in configForScenario('woodland-siege', { map: 'rocky-pass', mode: 'duel' })).toBe(false);
    expect('embodiment' in configForScenario('garrison-outpost', { map: 'rocky-pass', mode: 'duel' })).toBe(false);

    const s = createMatch(defaultScenarioCfg);
    for (const sp of s.spirits) {
      expect(Object.keys(sp)).toEqual(['id', 'mode', 'x', 'y', 'dx', 'dy', 'wispCell', 'hold']);
      expect('avatar' in sp).toBe(false);
    }

    // Embodied mode and avatar actions are refused cleanly on default scenario without crashing.
    const modeAction: Action = { type: 'spirit-mode', player: 0, mode: 'embodied' };
    const attackAction: Action = { type: 'avatar-attack', player: 0 };
    const abilityAction: Action = { type: 'avatar-ability', player: 0 };
    const events = step(s, defaultScenarioCfg, [modeAction, attackAction, abilityAction]);
    expect(events).toEqual([
      { type: 'refused', action: modeAction, reason: 'not-available' },
      { type: 'refused', action: attackAction, reason: 'not-available' },
      { type: 'refused', action: abilityAction, reason: 'not-available' },
    ]);
    expect(s.spirits[0].mode).toBe('walk');
    expect('avatar' in s.spirits[0]).toBe(false);

    // Default combat fingerprint 00abcb25 remains untouched.
    const combatCfg = structuredClone(defaultConfig);
    combatCfg.map = {
      name: 'Combat replay',
      rows: ['...........', '...........', '1.........2', '...........', '...........'],
      startingTowers: [{ player: 0, id: 'archer', x: 4, y: 1 }, { player: 1, id: 'barracks', x: 9, y: 1 }],
    };
    const match = new Match(combatCfg);
    let shots = 0, deaths = 0;
    while (match.state.tick < 1200) {
      const e = match.step(match.state.tick > 0 && match.state.tick % 240 === 0 ? [{ type: 'launch', player: 1, target: 0 }] : []);
      shots += e.filter((ev) => ev.type === 'shot').length;
      deaths += e.filter((ev) => ev.type === 'death').length;
    }
    expect([shots, deaths, fingerprint(match.state)]).toEqual([14, 3, '00abcb25']);
  });
});
