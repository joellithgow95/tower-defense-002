/** Plain-English checks for the files in content/, so a typo says what to fix. */
import { MAP_ID, isMode, modes } from './config';
import { blockedCells, cellCosts, distances, nextStep, terrainWith } from './grid';
import { MAX_PLAYERS, castleCells, createMatch, enemies, spiritIds } from './sim';
import type { Config, MapDef } from './types';

/** Where a map's mistakes are reported: its file if it has one, otherwise its name. */
const mapWhere = (map: MapDef) => (map.id ? `content/maps/${map.id}.json` : `map "${map.name}"`);

export function problems(config: Config): string[] {
  const { content, map, rules, teams } = config;
  const out: string[] = [];
  const whole = (where: string, obj: object, keys: string[]) => {
    for (const k of keys) {
      const v = (obj as Record<string, unknown>)[k];
      if (!Number.isInteger(v) || (v as number) <= 0) out.push(`${where}: "${k}" must be a whole number above 0 (it is ${JSON.stringify(v)}).`);
    }
  };
  for (const [id, t] of Object.entries(content.troops)) {
    const where = `content/troops.json → ${id}`;
    if (!t.label) out.push(`${where}: give it a "label", the name players see.`);
    whole(where, t, ['health', 'speed', 'damage', 'bounty']);
    if (t.speed >= 60000) out.push(`${where}: "speed" is too fast; keep it under 60000.`);
  }
  for (const [id, t] of Object.entries(content.towers)) {
    const where = `content/towers.json → ${id}`;
    if (!t.label) out.push(`${where}: give it a "label", the name players see.`);
    if (t.kind === 'shooter') {
      whole(where, t, ['cost', 'range', 'fireTicks', 'damage']);
      if (t.targeting !== undefined && t.targeting !== 'nearest' && t.targeting !== 'strongest') {
        out.push(`${where}: "targeting" must be "nearest" or "strongest". Leave it out for nearest.`);
      }
    } else if (t.kind === 'spawner') {
      if ('targeting' in t) out.push(`${where}: only shooters can have "targeting". Remove it from this spawner.`);
      whole(where, t, ['cost', 'spawnTicks', 'garrison']);
      if (!Object.hasOwn(content.troops, t.troop)) out.push(`${where}: there is no troop called "${t.troop}" in content/troops.json.`);
    } else out.push(`${where}: "kind" must be "shooter" or "spawner".`);
    if (t.material !== undefined && t.material !== 'wood' && t.material !== 'stone') {
      out.push(`${where}: "material" must be "wood" or "stone" (it is ${JSON.stringify(t.material)}).`);
    }
    if (t.health !== undefined && (!Number.isInteger(t.health) || t.health <= 0)) {
      out.push(`${where}: "health" must be a whole number above 0 (it is ${JSON.stringify(t.health)}).`);
    }
    if (config.fire !== undefined && t.material === 'wood' && (t.health === undefined || !Number.isInteger(t.health) || t.health <= 0)) {
      out.push(`${where}: wood buildings need a whole-number "health" above 0 when the fire mechanic is active.`);
    }
    if (t.extendsTerritory !== undefined && typeof t.extendsTerritory !== 'boolean') {
      out.push(`${where}: "extendsTerritory" must be true or false.`);
    }
    if (t.kind === 'shooter' && t.targetsTowers !== undefined && typeof t.targetsTowers !== 'boolean') {
      out.push(`${where}: "targetsTowers" must be true or false.`);
    }
  }
  for (const [id, sp] of Object.entries(content.spirits)) {
    const where = `content/spirits.json → ${id}`;
    if (!sp.label) out.push(`${where}: give it a "label", the name players see.`);
    if (!sp.passive) out.push(`${where}: describe its passive in "passive", in words players see.`);
    whole(where, sp, ['walkSpeed', 'reach']);
    if (sp.walkSpeed >= 60000) out.push(`${where}: "walkSpeed" is too fast; keep it under 60000.`);
    if (!Array.isArray(sp.kit) || !sp.kit.length) out.push(`${where}: "kit" must list at least one tower it can build, e.g. ["archer"].`);
    else for (const tower of sp.kit) if (!Object.hasOwn(content.towers, tower)) out.push(`${where}: its kit lists "${tower}", but there is no tower called that in content/towers.json.`);
    for (const k of ['troopSpeedPercent', 'troopHealthPercent'] as const) {
      const v = sp[k];
      if (v !== undefined && (!Number.isInteger(v) || v < 50 || v > 200)) out.push(`${where}: "${k}" must be a whole number from 50 to 200 (it is ${JSON.stringify(v)}). Leave it out for 100.`);
    }
  }
  const letters = new Map<string, string>();
  for (const [id, t] of Object.entries(content.terrain)) {
    const where = `content/terrain.json → ${id}`;
    if (!t.label) out.push(`${where}: give it a "label", the name players see.`);
    if (typeof t.letter !== 'string' || [...t.letter].length !== 1 || /[0-9]/.test(t.letter)) {
      out.push(`${where}: "letter" must be one character that isn't a digit (digits are castles), like ",". It is ${JSON.stringify(t.letter)}.`);
    } else if (t.letter === '-') {
      out.push(`${where}: "-" means "no change" in a machine's "opened" layer, so it can't be a terrain letter.`);
    } else if (letters.has(t.letter)) {
      out.push(`${where}: its letter "${t.letter}" is already used by ${letters.get(t.letter)}. Give each kind its own letter.`);
    } else letters.set(t.letter, id);
    if (typeof t.troops !== 'boolean') out.push(`${where}: "troops" must be true (troops can cross it) or false (it blocks them).`);
    if (typeof t.build !== 'boolean') out.push(`${where}: "build" must be true (towers may be built on it) or false.`);
    if (t.troops === true && (!Number.isInteger(t.speedPercent) || (t.speedPercent as number) < 25 || (t.speedPercent as number) > 200)) {
      out.push(`${where}: "speedPercent" must be a whole number from 25 to 200 (it is ${JSON.stringify(t.speedPercent)}). Use 100 for normal speed.`);
    }
    if (t.troops === false && t.speedPercent !== undefined) out.push(`${where}: troops can't cross it, so remove "speedPercent".`);
  }
  if (!content.terrain.ground) out.push('content/terrain.json: there must be a "ground" kind: castles stand on it.');
  for (const [id, m] of Object.entries(content.machines ?? {})) {
    const where = `content/machines.json → ${id}`;
    if (!m.label) out.push(`${where}: give it a "label", the name players see.`);
    whole(where, m, ['crankTicks', 'slipTicks', 'settleTicks']);
  }

  whole('content/rules.json', rules, ['startingGold', 'goldPerIncome', 'incomeTicks', 'baseHealth', 'refundPercent', 'demolishTicks', 'buildRadius', 'launchGapTicks']);
  if (!Number.isInteger(rules.castleNoBuildRadius) || rules.castleNoBuildRadius < 0) {
    out.push(`content/rules.json: "castleNoBuildRadius" must be a whole number, 0 or more (it is ${JSON.stringify(rules.castleNoBuildRadius)}). Use 0 to turn it off.`);
  }
  if (config.fire !== undefined) {
    if (!config.fire || typeof config.fire !== 'object' || Array.isArray(config.fire)) {
      out.push('fire mechanic: must be an object with whole-number timing and damage parameters.');
    } else {
      whole('fire mechanic', config.fire, ['ignitionTick', 'ignitionIntervalTicks', 'telegraphTicks', 'spreadTicks', 'burnTickInterval', 'burnDamage']);
    }
  }
  if (config.garrisons !== undefined) {
    const g = config.garrisons;
    if (!g || typeof g !== 'object' || Array.isArray(g)) {
      out.push('garrisons mechanic: must be an object with spawn origin, deployment policy, and defender parameters.');
    } else {
      if (g.spawnOrigin !== 'castle' && g.spawnOrigin !== 'spawner') {
        out.push(`garrisons mechanic: "spawnOrigin" must be "castle" or "spawner" (it is ${JSON.stringify(g.spawnOrigin)}).`);
      }
      if (g.deploymentPolicy !== 'manual' && g.deploymentPolicy !== 'auto') {
        out.push(`garrisons mechanic: "deploymentPolicy" must be "manual" or "auto" (it is ${JSON.stringify(g.deploymentPolicy)}).`);
      }
      if (typeof g.localDefenders !== 'boolean') {
        out.push(`garrisons mechanic: "localDefenders" must be true or false (it is ${JSON.stringify(g.localDefenders)}).`);
      }
      if (typeof g.consumeCapacityWhileDeployed !== 'boolean') {
        out.push(`garrisons mechanic: "consumeCapacityWhileDeployed" must be true or false (it is ${JSON.stringify(g.consumeCapacityWhileDeployed)}).`);
      }
      const inRange = (k: keyof typeof g, min: number, max: number) => {
        const v = g[k];
        if (!Number.isInteger(v) || (v as number) < min || (v as number) > max) {
          out.push(`garrisons mechanic: "${k}" must be a whole number from ${min} to ${max} (it is ${JSON.stringify(v)}).`);
        }
      };
      inRange('localCapacity', 1, 20);
      inRange('guardRadius', 500, 10_000);
      if (g.rallyRadius !== undefined) inRange('rallyRadius', 500, 20_000);
      inRange('meleeDamage', 1, 1_000);
      inRange('meleeTicks', 1, 600);
    }
  }
  if (config.embodiment !== undefined) {
    const emb = config.embodiment;
    if (!emb || typeof emb !== 'object' || Array.isArray(emb)) {
      out.push('embodiment mechanic: must be an object with whole-number avatar parameters.');
    } else {
      const checkRange = (key: string, v: unknown, min: number, max: number) => {
        if (!Number.isInteger(v) || (v as number) < min || (v as number) > max) {
          out.push(`embodiment mechanic: "${key}" must be a whole number from ${min} to ${max} (it is ${JSON.stringify(v)}).`);
        }
      };
      checkRange('maxHealth', emb.maxHealth, 1, 10_000);
      checkRange('moveSpeedPercent', emb.moveSpeedPercent, 25, 200);
      checkRange('attackDamage', emb.attackDamage, 1, 1_000);
      checkRange('attackRange', emb.attackRange, 500, 10_000);
      checkRange('attackCooldownTicks', emb.attackCooldownTicks, 1, 600);
      checkRange('respawnTicks', emb.respawnTicks, 60, 36_000);
      if (typeof emb.suspendedTargetable !== 'boolean') {
        out.push(`embodiment mechanic: "suspendedTargetable" must be true or false (it is ${JSON.stringify(emb.suspendedTargetable)}).`);
      }
      if (emb.ability !== undefined) {
        if (emb.ability !== 'ignite') {
          out.push(`embodiment mechanic: "ability" must be "ignite" (it is ${JSON.stringify(emb.ability)}).`);
        } else if (config.fire === undefined) {
          out.push('embodiment mechanic: ability "ignite" requires the fire mechanic to be enabled.');
        }
        checkRange('abilityCooldownTicks', emb.abilityCooldownTicks, 1, 36_000);
        checkRange('abilityRange', emb.abilityRange, 500, 10_000);
      } else {
        if (emb.abilityCooldownTicks !== undefined) {
          out.push('embodiment mechanic: "abilityCooldownTicks" is only allowed when "ability" is set.');
        }
        if (emb.abilityRange !== undefined) {
          out.push('embodiment mechanic: "abilityRange" is only allowed when "ability" is set.');
        }
      }
      if (emb.powers !== undefined) {
        for (const [spiritId, power] of Object.entries(emb.powers)) {
          if (!Object.hasOwn(content.spirits, spiritId)) {
            out.push(`embodiment mechanic: power defined for unknown spirit "${spiritId}".`);
          }
          if (power.kind !== 'wildfire' && power.kind !== 'quake') {
            out.push(`embodiment mechanic: powers.${spiritId}.kind must be "wildfire" or "quake".`);
          }
          checkRange(`powers.${spiritId}.radius`, power.radius, 500, 10_000);
          checkRange(`powers.${spiritId}.cooldownTicks`, power.cooldownTicks, 60, 36_000);
          checkRange(`powers.${spiritId}.troopDamage`, power.troopDamage, 0, 1_000);
          checkRange(`powers.${spiritId}.towerDamage`, power.towerDamage, 0, 1_000);
          if (power.ignitesWood && config.fire === undefined) {
            out.push(`embodiment mechanic: powers.${spiritId}.ignitesWood requires the fire mechanic to be enabled.`);
          }
        }
      }
    }
  }

  const where = mapWhere(map);
  const width = map.rows[0]?.length ?? 0;
  if (!width || map.rows.some((r) => r.length !== width)) out.push(`${where}: every row must be the same length.`);
  const flat = map.rows.join('');
  const unknown = [...new Set([...flat].filter((ch) => !letters.has(ch) && !/[1-9]/.test(ch)))];
  if (unknown.length) {
    const legend = [...letters].map(([ch, id]) => `${ch} (${content.terrain[id].label})`).join(', ');
    out.push(`${where}: ${unknown.map((ch) => JSON.stringify(ch)).join(', ')} ${unknown.length > 1 ? "aren't terrain letters" : "isn't a terrain letter"}. The letters are ${legend}, and 1, 2, 3... for each player's castle.`);
  }
  const castles = castleCells(map.rows).length;
  if (castles < 2) out.push(`${where}: put at least two castles on it, "1" and "2".`);
  if (castles > MAX_PLAYERS) out.push(`${where}: has ${castles} castles; the most a map may have is ${MAX_PLAYERS}.`);
  for (let digit = 1; digit <= 9; digit++) {
    const count = flat.split(String(digit)).length - 1;
    if (digit <= castles && count !== 1) out.push(`${where}: there must be exactly one "${digit}".`);
    if (digit > castles && count) out.push(`${where}: castle "${digit}" needs castles 1 to ${digit - 1} too.`);
  }
  if (teams.length !== castles) out.push(`${where} has ${castles} castles, but this game mode has ${teams.length} players.`);
  const chosen = spiritIds(config);
  if (chosen.length !== teams.length) out.push(`This game mode has ${teams.length} players but ${chosen.length} spirits; give each player one.`);
  for (const id of chosen) if (!Object.hasOwn(content.spirits, id)) out.push(`There is no spirit called "${id}" in content/spirits.json.`);
  if (new Set(teams).size < 2) out.push(`${where}: a game needs at least two teams.`);
  for (const t of map.startingTowers) {
    if (!(t.player >= 0 && t.player < castles)) out.push(`${where}: a starting ${t.id} belongs to player ${t.player}, who has no castle.`);
    if (!Object.hasOwn(content.towers, t.id)) out.push(`${where}: there is no tower called "${t.id}".`);
    const ch = map.rows[t.y]?.[t.x];
    const kind = letters.get(ch ?? '');
    if (ch === undefined) out.push(`${where}: the starting ${t.id} at x ${t.x}, y ${t.y} is off the board.`);
    else if (!kind || !content.terrain[kind].build) {
      const on = kind ? content.terrain[kind].label : /[1-9]/.test(ch) ? 'a castle' : JSON.stringify(ch);
      out.push(`${where}: the starting ${t.id} at x ${t.x}, y ${t.y} is on ${on}, which can't be built on.`);
    }
  }

  out.push(...machineProblems(config, letters));

  // Every castle needs a route to every enemy castle over the map's own terrain and starting buildings,
  // and again with each machine open. Only checked once the rest is right, because it builds the match.
  if (!out.length) {
    const s = createMatch(config);
    const boards = [{ when: '', terrain: s.terrain }, ...(map.machines ?? []).map((m, i) => ({
      when: `when the ${content.machines[m.kind].label.toLowerCase()} is open, `, terrain: terrainWith(s, config, i, true),
    }))];
    for (const { when, terrain } of boards) {
      const board = { ...s, terrain };
      const blocked = blockedCells(board, config), cost = cellCosts(board, config);
      for (let q = 0; q < castles; q++) {
        const d = distances(board, s.bases[q], blocked, cost);
        for (let p = 0; p < q; p++) {
          if (enemies(s, p, q) && nextStep(board, s.bases[p], s.bases[q], d, cost) === null) {
            out.push(`${where}: ${when}castle ${p + 1} has no route to castle ${q + 1}. Leave a path of terrain troops can cross (like ground, shallows or causeway) between them.`);
          }
        }
      }
    }
  }
  return out;
}

/** A map's machines: their kind, their cells and their "opened" layer. `letters` maps each terrain letter to its kind. */
function machineProblems(config: Config, letters: Map<string, string>): string[] {
  const { content, map } = config;
  const out: string[] = [];
  const where = mapWhere(map);
  if (map.machines === undefined) return out;
  if (!Array.isArray(map.machines)) return [`${where}: "machines" must be a list, like [{ "kind": "sluice", "at": [...], "opened": [...] }].`];
  const height = map.rows.length, width = map.rows[0]?.length ?? 0;
  const castles = new Set(castleCells(map.rows));
  const owner = new Map<number, number>();
  const walkable = (ch: string | undefined) => ch !== undefined && (/[1-9]/.test(ch) || content.terrain[letters.get(ch) ?? '']?.troops === true);
  map.machines.forEach((m, i) => {
    const what = `${where}: machine ${i + 1}`;
    if (!m || typeof m.kind !== 'string' || !Object.hasOwn(content.machines, m.kind)) {
      out.push(`${what} is a ${JSON.stringify(m?.kind)}, but there is no machine called that in content/machines.json. The machines are ${Object.keys(content.machines).map((k) => `"${k}"`).join(', ')}.`);
      return;
    }
    const at = Array.isArray(m.at) ? m.at : [];
    const onBoard = (c: { x: number; y: number }) => Number.isInteger(c?.x) && Number.isInteger(c?.y) && c.x >= 0 && c.y >= 0 && c.x < width && c.y < height;
    if (!at.length || !at.every(onBoard)) {
      out.push(`${what} needs at least one cell in "at", each one on the board, like { "x": 10, "y": 5 }.`);
      return;
    }
    const layer = m.opened;
    if (!Array.isArray(layer) || layer.length !== height || layer.some((r) => typeof r !== 'string' || r.length !== width)) {
      out.push(`${what}'s "opened" layer must have ${height} rows of ${width} letters, like "rows".`);
      return;
    }
    const flat = layer.join(''), rows = map.rows.join('');
    const unknown = [...new Set([...flat].filter((ch) => ch !== '-' && !letters.has(ch)))];
    if (unknown.length) {
      out.push(`${what}'s "opened" layer has ${unknown.map((ch) => JSON.stringify(ch)).join(', ')}, which ${unknown.length > 1 ? "aren't terrain letters" : "isn't a terrain letter"}. Use "-" for cells that don't change.`);
      return;
    }
    let changes = 0;
    const opened = [...rows].map((ch, cell) => (flat[cell] === '-' ? ch : flat[cell]));
    [...flat].forEach((ch, cell) => {
      if (ch === '-') return;
      changes++;
      const x = cell % width, y = Math.floor(cell / width);
      if (castles.has(cell)) out.push(`${what}'s "opened" layer changes x ${x}, y ${y}, which is castle ${rows[cell]}. Castles never change.`);
      const tower = map.startingTowers.find((t) => t.x === x && t.y === y);
      if (tower) out.push(`${what}'s "opened" layer changes x ${x}, y ${y}, where a starting ${tower.id} stands.`);
      if (owner.has(cell)) out.push(`${where}: machines ${owner.get(cell)! + 1} and ${i + 1} both change x ${x}, y ${y}. A cell may belong to one machine.`);
      else owner.set(cell, i);
    });
    if (!changes) out.push(`${what} changes no cells; mark at least one in "opened" with the terrain letter it becomes.`);
    // A walking spirit must be able to stand on or next to one of its cells, open and closed.
    const near = (board: string[]) => at.some(({ x, y }) => [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) =>
      x + dx >= 0 && x + dx < width && y + dy >= 0 && y + dy < height && walkable(board[(y + dy) * width + x + dx])));
    if (!near([...rows]) || !near(opened)) out.push(`${what} can't be reached: put one of its "at" cells on or next to terrain a spirit can walk on, both closed and open.`);
  });
  return out;
}

/** The checks a file in content/maps/ needs on top of `problems`: its file name, name, description and modes. */
export function mapProblems(map: MapDef): string[] {
  const out: string[] = [];
  const where = mapWhere(map);
  if (!MAP_ID.test(map.id ?? '')) {
    out.push(`${where}: name the file with lowercase letters, numbers and dashes only, like "misty-ford.json".`);
  }
  if (typeof map.name !== 'string' || !map.name.trim()) out.push(`${where}: give it a "name", the name players see.`);
  if (typeof map.description !== 'string' || !map.description.trim()) {
    out.push(`${where}: give it a "description", a sentence or two players see when choosing a map.`);
  }
  const castles = castleCells(map.rows ?? []).length;
  const list = Object.entries(modes).map(([id, m]) => `"${id}" (${m.label})`).join(', ');
  if (!Array.isArray(map.modes) || !map.modes.length) {
    out.push(`${where}: list the game modes it can be played as in "modes", e.g. ["duel"]. The modes are ${list}.`);
    return out;
  }
  for (const id of map.modes) {
    if (!isMode(id)) out.push(`${where}: there is no game mode called ${JSON.stringify(id)}. The modes are ${list}.`);
    else if (modes[id].teams.length !== castles) {
      out.push(`${where}: "${id}" (${modes[id].label}) needs ${modes[id].teams.length} castles, but this map has ${castles}.`);
    }
  }
  if (new Set(map.modes).size !== map.modes.length) out.push(`${where}: a mode is listed twice in "modes".`);
  if (map.randomRocks !== undefined) {
    const r = map.randomRocks;
    if (!r || typeof r !== 'object' || Array.isArray(r)) {
      out.push(`${where}: "randomRocks" must be an object with whole numbers "min" and "max".`);
    } else {
      if (!Number.isInteger(r.min) || r.min < 0) out.push(`${where}: "randomRocks.min" must be a whole number 0 or above.`);
      if (!Number.isInteger(r.max) || r.max < (Number.isInteger(r.min) ? r.min : 0)) {
        out.push(`${where}: "randomRocks.max" must be a whole number greater than or equal to "min".`);
      }
      if (r.castleClearRadius !== undefined && (!Number.isInteger(r.castleClearRadius) || r.castleClearRadius < 1)) {
        out.push(`${where}: "randomRocks.castleClearRadius" must be a whole number 1 or above.`);
      }
    }
  }
  if (map.randomRiver !== undefined) {
    const rv = map.randomRiver;
    if (!rv || typeof rv !== 'object' || Array.isArray(rv)) {
      out.push(`${where}: "randomRiver" must be an object with a whole number "bridges" >= 1.`);
    } else {
      if (!Number.isInteger(rv.bridges) || rv.bridges < 1) out.push(`${where}: "randomRiver.bridges" must be a whole number 1 or above.`);
      if (rv.bankWidth !== undefined && (!Number.isInteger(rv.bankWidth) || rv.bankWidth < 0 || rv.bankWidth > 3)) {
        out.push(`${where}: "randomRiver.bankWidth" must be a whole number from 0 to 3.`);
      }
    }
  }
  return out;
}
