/** Plain-English checks for the files in content/, so a typo says what to fix. */
import { MAP_ID, isMode, modes } from './config';
import { blockedCells, cellCosts, distances, nextStep } from './grid';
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
    if (t.kind === 'shooter') whole(where, t, ['cost', 'range', 'fireTicks', 'damage']);
    else if (t.kind === 'spawner') {
      whole(where, t, ['cost', 'spawnTicks', 'garrison']);
      if (!content.troops[t.troop]) out.push(`${where}: there is no troop called "${t.troop}" in content/troops.json.`);
    } else out.push(`${where}: "kind" must be "shooter" or "spawner".`);
  }
  for (const [id, sp] of Object.entries(content.spirits)) {
    const where = `content/spirits.json → ${id}`;
    if (!sp.label) out.push(`${where}: give it a "label", the name players see.`);
    if (!sp.passive) out.push(`${where}: describe its passive in "passive", in words players see.`);
    whole(where, sp, ['walkSpeed', 'reach']);
    if (sp.walkSpeed >= 60000) out.push(`${where}: "walkSpeed" is too fast; keep it under 60000.`);
    if (!Array.isArray(sp.kit) || !sp.kit.length) out.push(`${where}: "kit" must list at least one tower it can build, e.g. ["archer"].`);
    else for (const tower of sp.kit) if (!content.towers[tower]) out.push(`${where}: its kit lists "${tower}", but there is no tower called that in content/towers.json.`);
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

  whole('content/rules.json', rules, ['startingGold', 'goldPerIncome', 'incomeTicks', 'baseHealth', 'refundPercent', 'demolishTicks', 'buildRadius', 'launchGapTicks']);
  if (!Number.isInteger(rules.castleNoBuildRadius) || rules.castleNoBuildRadius < 0) {
    out.push(`content/rules.json: "castleNoBuildRadius" must be a whole number, 0 or more (it is ${JSON.stringify(rules.castleNoBuildRadius)}). Use 0 to turn it off.`);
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
  for (const id of chosen) if (!content.spirits[id]) out.push(`There is no spirit called "${id}" in content/spirits.json.`);
  if (new Set(teams).size < 2) out.push(`${where}: a game needs at least two teams.`);
  for (const t of map.startingTowers) {
    if (!(t.player >= 0 && t.player < castles)) out.push(`${where}: a starting ${t.id} belongs to player ${t.player}, who has no castle.`);
    if (!content.towers[t.id]) out.push(`${where}: there is no tower called "${t.id}".`);
    const ch = map.rows[t.y]?.[t.x];
    const kind = letters.get(ch ?? '');
    if (ch === undefined) out.push(`${where}: the starting ${t.id} at x ${t.x}, y ${t.y} is off the board.`);
    else if (!kind || !content.terrain[kind].build) {
      const on = kind ? content.terrain[kind].label : /[1-9]/.test(ch) ? 'a castle' : JSON.stringify(ch);
      out.push(`${where}: the starting ${t.id} at x ${t.x}, y ${t.y} is on ${on}, which can't be built on.`);
    }
  }

  // Every castle needs a route to every enemy castle over the map's own terrain and starting buildings.
  // Only checked once the rest is right, because it builds the match.
  if (!out.length) {
    const s = createMatch(config);
    const blocked = blockedCells(s, config), cost = cellCosts(s, config);
    for (let q = 0; q < castles; q++) {
      const d = distances(s, s.bases[q], blocked, cost);
      for (let p = 0; p < q; p++) {
        if (enemies(s, p, q) && nextStep(s, s.bases[p], s.bases[q], d, cost) === null) {
          out.push(`${where}: castle ${p + 1} has no route to castle ${q + 1}. Leave a path of terrain troops can cross (like ground, shallows or causeway) between them.`);
        }
      }
    }
  }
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
  return out;
}
