import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createBot } from '../src/core/bot';
import { defaultConfig } from '../src/core/maps';
import { Match, fingerprint } from '../src/core/match';
import { PLAYER_COLORS, defaultModelTheme, modelThemeFor, spiritModel, towerModel, troopModel, type ModelTheme } from '../src/game/models';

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
});
