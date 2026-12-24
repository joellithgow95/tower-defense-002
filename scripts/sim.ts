// Bots against each other with no graphics.
//   npm run sim -- 20                                      20 games of Rocky Pass, 1 v 1
//   npm run sim -- 20 --map three-crowns                   every mode Three Crowns can be played as
//   npm run sim -- --map three-crowns --mode twoVsOne      one map, one mode
//   npm run sim -- --mode ffa   (or just: npm run sim -- ffa)   every map that has that mode
//   npm run sim -- --map all                               every map, every mode
//   npm run sim -- --map drowned-woods --keeper            bots also walk to the sluice and crank it
//   npm run sim -- --preset quick-start --overrides balance.json  experiment with balance
import { readFileSync } from 'node:fs';
import { createBot } from '../src/core/bot';
import { isMode, modes, parseMatchSettings } from '../src/core/config';
import { Match, fingerprint } from '../src/core/match';
import { type Choice, choiceLabel, choices, configFor, defaultChoice, mapIds } from '../src/core/maps';
import type { MatchSettings } from '../src/core/types';
import { readArgs } from './args';

const { flags, words } = readArgs(process.argv.slice(2), ['keeper']);
const keeper = flags.keeper === 'on';
const games = Number(words.find((a) => /^\d+$/.test(a))) || 5;
const map = flags.map;
const mode = flags.mode ?? words.find((a) => isMode(a));
if (map && map !== 'all' && !mapIds.includes(map)) fail(`There is no map called "${map}". The maps are: ${mapIds.join(', ')}, or "all".`);
if (mode !== undefined && !isMode(mode)) fail(`There is no mode called "${mode}". The modes are: ${Object.keys(modes).join(', ')}.`);

const picked: Choice[] = !map && !mode ? [defaultChoice] : choices.filter((c) => (!map || map === 'all' || c.map === map) && (!mode || c.mode === mode));
if (!picked.length) fail(`${map} can't be played as ${mode}.`);

let settings: MatchSettings;
try {
  const overrides = flags.overrides === undefined ? {} : { overrides: JSON.parse(readFileSync(flags.overrides, 'utf8')) };
  settings = parseMatchSettings({ preset: flags.preset ?? 'default', ...overrides });
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
const experimental = settings.preset !== 'default' || settings.overrides !== undefined;

const started = performance.now();
for (const choice of picked) {
  const config = configFor(choice, settings);
  console.error(`${games} games of ${choiceLabel(choice)}${keeper ? ', with keepers' : ''}${experimental ? `, preset ${settings.preset}${settings.overrides ? ' with overrides' : ''}` : ''}`);
  for (let seed = 1; seed <= games; seed++) {
    const match = new Match(config);
    const bots = config.teams.map((_, p) => createBot(p, seed + 1000 * p, { keeper }));
    // How often each machine changed, and how long it stood open, in seconds.
    const changes = match.state.machines.map(() => 0), openTicks = match.state.machines.map(() => 0);
    while (match.state.winner === null && match.state.tick < 60 * 60 * 10) {
      for (const e of match.step(bots.flatMap((b) => b(match.state, config)))) if (e.type === 'machine') changes[e.machine]++;
      match.state.machines.forEach((m, i) => { if (m.open) openTicks[i]++; });
    }
    const s = match.state;
    const machines = s.machines.length ? { machines: s.machines.map((_, i) => ({ changes: changes[i], openSeconds: Math.round(openTicks[i] / 60) })) } : {};
    console.log(JSON.stringify({ map: choice.map, mode: choice.mode, seed, ...(experimental ? { settings } : {}), winner: s.winner, seconds: Math.round(s.tick / 60), baseHealth: s.baseHealth, ...machines, fingerprint: fingerprint(s) }));
  }
}
console.error(`${games * picked.length} games in ${((performance.now() - started) / 1000).toFixed(1)} s`);

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
