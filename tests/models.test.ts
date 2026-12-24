import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createBot } from '../src/core/bot';
import { defaultConfig } from '../src/core/maps';
import { Match, fingerprint } from '../src/core/match';
import { configForScenario, scenarioTheme } from '../src/core/scenarios';
import { PLAYER_COLORS, avatarModel, defaultModelTheme, modelThemeFor, resolveModelTheme, spiritModel, towerModel, troopModel, type ModelTheme } from '../src/game/models';

function meshes(group: THREE.Group): THREE.Mesh<THREE.BufferGeometry, THREE.MeshLambertMaterial | THREE.MeshBasicMaterial>[] {
  return group.children.filter((child) => child instanceof THREE.Mesh);
}

function colors(group: THREE.Group) {
  return meshes(group).map((mesh) => mesh.material.color.getHex());
}

describe('model themes', () => {
  it('preserves artwork for the original content IDs', () => {
    for (const id of ['archer', 'barracks', 'knight_hall']) {
      expect(towerModel(id, 0).children.length).toBeGreaterThan(1);
    }
    for (const id of ['soldier', 'knight']) {
      expect(troopModel(id, 0).children.length).toBeGreaterThan(1);
    }
    for (const id of ['wisp', 'mire']) {
      expect(spiritModel(id, 'walk', 0).children.length).toBeGreaterThan(1);
      expect(spiritModel(id, 'cursor', 0).children.length).toBeGreaterThan(1);
    }
  });

  it('keeps player-coloured placeholders for unmapped content', () => {
    for (const id of ['new-model', 'constructor']) {
      for (const model of [towerModel(id, 1), troopModel(id, 1)]) {
        expect(meshes(model).map((mesh) => mesh.geometry.type)).toEqual(['BoxGeometry']);
        expect(colors(model)).toEqual([PLAYER_COLORS[1]]);
      }
      expect(colors(spiritModel(id, 'walk', 1))).toEqual([PLAYER_COLORS[1]]);
      expect(colors(spiritModel(id, 'cursor', 1))).toEqual([PLAYER_COLORS[1]]);
    }
  });

  it('changes the archer silhouette without losing the owners or ruin colours', () => {
    const preview = modelThemeFor('preview');
    expect(modelThemeFor(null)).toBe(defaultModelTheme);
    expect(modelThemeFor('unknown-theme')).toBe(defaultModelTheme);
    for (const [player, color] of PLAYER_COLORS.entries()) {
      const original = towerModel('archer', player);
      const alternate = towerModel('archer', player, false, preview);
      expect(meshes(original)[0].geometry.type).toBe('CylinderGeometry');
      expect(meshes(alternate)[0].geometry.type).toBe('BoxGeometry');
      expect(colors(original)).toContain(color);
      expect(colors(alternate)).toContain(color);
      const ruin = towerModel('archer', player, true, preview);
      expect(ruin.scale.y).toBe(0.6);
      expect(colors(ruin)).not.toContain(color);
    }
  });

  it('lets new content IDs reuse existing artwork', () => {
    const theme: ModelTheme = {
      ...defaultModelTheme,
      towers: { ...defaultModelTheme.towers, 'new-archer': 'round-watchtower' },
    };
    const original = towerModel('archer', 0);
    const reused = towerModel('new-archer', 0, false, theme);
    expect(meshes(reused).map((m) => m.geometry)).toEqual(meshes(original).map((m) => m.geometry));
    expect(towerModel('new-archer', 0).children).toHaveLength(1);
  });

  it('keeps match fingerprints and replay data identical between themes', () => {
    function play(theme: ModelTheme) {
      const match = new Match(structuredClone(defaultConfig));
      const bots = [createBot(0, 7), createBot(1, 8)];
      while (match.state.tick < 600 && match.state.winner === null) {
        match.step(bots.flatMap((bot) => bot(match.state, match.config)));
        if (match.state.tick % 30 === 0) {
          for (const t of match.state.towers) towerModel(t.id, t.player, false, theme);
          for (const t of match.state.troops) troopModel(t.id, t.player, theme);
          for (const [player, sp] of match.state.spirits.entries()) spiritModel(sp.id, sp.mode, player, theme);
        }
      }
      expect(match.state.towers.some((t) => t.id === 'archer')).toBe(true);
      return { replay: match.replay(), fingerprint: fingerprint(match.state) };
    }
    expect(play(modelThemeFor('preview'))).toEqual(play(defaultModelTheme));
  });

  it('applies stronghold-trial theme overrides and ignores unknown model names safely', () => {
    const theme = resolveModelTheme(defaultModelTheme, scenarioTheme('stronghold-trial'));
    const roundArcher = towerModel('archer', 0, false, defaultModelTheme);
    const squareArcher = towerModel('archer', 0, false, theme);
    const watchtower = towerModel('stronghold_watchtower', 0, false, theme);

    // stronghold-trial renders archer as square-watchtower and stronghold_watchtower as round-watchtower.
    expect(meshes(squareArcher)[0].geometry.type).toBe('BoxGeometry');
    expect(meshes(watchtower)[0].geometry.type).toBe('CylinderGeometry');
    expect(meshes(watchtower).map((m) => m.geometry)).toEqual(meshes(roundArcher).map((m) => m.geometry));
    expect(colors(squareArcher)).toContain(PLAYER_COLORS[0]);
    expect(colors(watchtower)).toContain(PLAYER_COLORS[0]);
    // Unchanged default models remain mapped.
    expect(towerModel('barracks', 0, false, theme).children.length).toBeGreaterThan(1);
    expect(troopModel('soldier', 0, theme).children.length).toBeGreaterThan(1);

    // Unknown model names fall back cleanly without breaking existing or placeholder rendering.
    const withUnknown = resolveModelTheme(defaultModelTheme, {
      towers: { archer: 'nonexistent-model', custom_tower: 'nonexistent-model' },
      troops: { soldier: 'missing-troop' },
      spirits: { wisp: 'missing-spirit' },
    });
    expect(meshes(towerModel('archer', 0, false, withUnknown))[0].geometry.type).toBe('CylinderGeometry');
    expect(meshes(towerModel('custom_tower', 1, false, withUnknown)).map((m) => m.geometry.type)).toEqual(['BoxGeometry']);
    expect(troopModel('soldier', 0, withUnknown).children.length).toBeGreaterThan(1);
    expect(spiritModel('wisp', 'walk', 0, withUnknown).children.length).toBeGreaterThan(1);
  });

  it('keeps stronghold-trial fingerprints and replay data identical across themes and free of theme data', () => {
    const scenarioOverrides = scenarioTheme('stronghold-trial');
    const scenarioModelTheme = resolveModelTheme(defaultModelTheme, scenarioOverrides);
    const previewComposed = modelThemeFor('preview', scenarioOverrides);

    function play(theme: ModelTheme) {
      const cfg = configForScenario('stronghold-trial', { map: 'rocky-pass', mode: 'duel' });
      expect('theme' in cfg).toBe(false);
      const match = new Match(cfg);
      const bots = [createBot(0, 19), createBot(1, 20)];
      while (match.state.tick < 600 && match.state.winner === null) {
        match.step(bots.flatMap((bot) => bot(match.state, match.config)));
        if (match.state.tick % 30 === 0) {
          for (const t of match.state.towers) towerModel(t.id, t.player, false, theme);
          for (const t of match.state.troops) troopModel(t.id, t.player, theme);
          for (const [player, sp] of match.state.spirits.entries()) spiritModel(sp.id, sp.mode, player, theme);
        }
      }
      const replay = match.replay();
      expect('theme' in replay.config).toBe(false);
      return { replay, fingerprint: fingerprint(match.state) };
    }

    const withDefault = play(defaultModelTheme);
    expect(play(scenarioModelTheme)).toEqual(withDefault);
    expect(play(previewComposed)).toEqual(withDefault);
  });

  it('builds distinct player-coloured active and suspended avatar models without affecting simulation fingerprints', () => {
    for (const [player, color] of PLAYER_COLORS.entries()) {
      const active = avatarModel(player, 'active');
      const suspended = avatarModel(player, 'suspended');
      const activeMeshes = meshes(active);
      const suspendedMeshes = meshes(suspended);
      expect(activeMeshes.length).toBeGreaterThan(suspendedMeshes.length);
      expect(suspendedMeshes.length).toBeGreaterThan(1);
      expect(colors(active)).toContain(color);
      expect(colors(suspended)).toContain(color);

      const activeTop = Math.max(...activeMeshes.map((m) => m.position.y));
      const suspendedTop = Math.max(...suspendedMeshes.map((m) => m.position.y));
      expect(activeTop).toBeGreaterThan(suspendedTop);
      expect(activeMeshes.map((m) => m.geometry)).not.toEqual(suspendedMeshes.map((m) => m.geometry));
    }

    // Building avatar models during a match has zero effect on simulation state or fingerprints.
    function run(renderAvatars: boolean) {
      const cfg = configForScenario('avatar-breach', { map: 'rocky-pass', mode: 'duel' });
      const match = new Match(cfg);
      const bots = [createBot(0, 31), createBot(1, 32)];
      while (match.state.tick < 600 && match.state.winner === null) {
        match.step(bots.flatMap((bot) => bot(match.state, cfg)));
        if (renderAvatars && match.state.tick % 30 === 0) {
          for (const [player, sp] of match.state.spirits.entries()) {
            const status = sp.avatar?.status === 'active' ? 'active' : 'suspended';
            avatarModel(player, status);
          }
        }
      }
      return fingerprint(match.state);
    }

    expect(run(true)).toBe(run(false));
  });
});
