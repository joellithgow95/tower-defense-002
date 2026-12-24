/**
 * Visual game configuration screen for Custom Solo and Local Multiplayer:
 * scenario cards with mechanic badges, mini-map cards, format pills, spirit kit cards,
 * and match preset / rule tuning controls. Works with mouse, keyboard and controller.
 */
import { type Choice, type Mode, defaultMatchSettings, matchPresets, modes, parseMatchSettings, ruleOverrideBounds } from '../core/config';
import { materializeMap } from '../core/mapgen';
import { maps } from '../core/maps';
import {
  configForScenario,
  defaultScenarioId,
  scenarioChoices,
  scenarioContent,
  scenarioDefaultChoice,
  scenarioIds,
  scenarioMetaFor,
  scenarioSupports,
} from '../core/scenarios';
import { castleCells } from '../core/sim';
import type { BalanceOverrides, MatchPresetId, MatchSettings, Rules, SpiritDef } from '../core/types';
import { PLAYER_COLORS } from './models';

export interface SetupState {
  scenario: string;
  choice: Choice;
  spirit: string;
  settings: MatchSettings;
  local: boolean;
}

const TERRAIN_PREVIEW_COLORS: Record<string, string> = {
  '.': '#6fae5a',
  '#': '#7d8594',
  ',': '#92b3a4',
  '~': '#354f55',
  '=': '#c5bda2',
  T: '#5a6d4c',
};

const TUNING_FIELDS: { key: keyof Pick<Rules, 'startingGold' | 'goldPerIncome' | 'baseHealth' | 'launchGapTicks'>; label: string; hint: string }[] = [
  { key: 'startingGold', label: 'Starting gold', hint: 'gold' },
  { key: 'goldPerIncome', label: 'Income / sec', hint: 'gold' },
  { key: 'baseHealth', label: 'Castle HP', hint: 'HP' },
  { key: 'launchGapTicks', label: 'Wave gap', hint: 'ticks' },
];

function scenarioBadges(scenarioId: string): { label: string; tone: string }[] {
  const meta = scenarioMetaFor(scenarioId);
  const badges: { label: string; tone: string }[] = [];
  if (meta.mechanics?.embodiment) badges.push({ label: 'Avatar', tone: 'avatar' });
  if (meta.mechanics?.fire) badges.push({ label: 'Fire', tone: 'fire' });
  if (meta.mechanics?.garrisons?.localDefenders) badges.push({ label: 'Garrisons', tone: 'garrison' });
  const content = scenarioContent(scenarioId);
  if (Object.values(content.towers).some((t) => t.kind === 'shooter' && t.targeting === 'strongest')) {
    badges.push({ label: 'Watchtower', tone: 'tower' });
  }
  if (!badges.length) badges.push({ label: 'Classic', tone: 'classic' });
  return badges;
}

function drawMiniMap(rows: string[]): HTMLCanvasElement {
  const height = rows.length;
  const width = rows[0]?.length ?? 1;
  const scale = 4;
  const canvas = document.createElement('canvas');
  canvas.className = 'minimap';
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const ch = rows[y][x];
      const digit = Number(ch);
      if (digit >= 1 && digit <= PLAYER_COLORS.length) {
        ctx.fillStyle = TERRAIN_PREVIEW_COLORS['.'];
        ctx.fillRect(x * scale, y * scale, scale, scale);
        ctx.fillStyle = `#${PLAYER_COLORS[digit - 1].toString(16).padStart(6, '0')}`;
        ctx.fillRect(x * scale - 1, y * scale - 1, scale + 2, scale + 2);
      } else {
        ctx.fillStyle = TERRAIN_PREVIEW_COLORS[ch] ?? '#6fae5a';
        ctx.fillRect(x * scale, y * scale, scale, scale);
      }
    }
  }
  return canvas;
}

export function createSetupScreen(onChange: (next: SetupState) => void) {
  const scenariosBox = document.getElementById('setup-scenarios')!;
  const scenarioDesc = document.getElementById('setup-scenario-desc')!;
  const mapsBox = document.getElementById('setup-maps')!;
  const mapDesc = document.getElementById('setup-map-desc')!;
  const modesWrap = document.getElementById('setup-modes-wrap')!;
  const modesBox = document.getElementById('setup-modes')!;
  const spiritsBox = document.getElementById('setup-spirits')!;
  const presetsBox = document.getElementById('setup-presets')!;
  const garrisonsInput = document.getElementById('setup-garrisons') as HTMLInputElement;
  const embodimentInput = document.getElementById('setup-embodiment') as HTMLInputElement;
  const fireInput = document.getElementById('setup-fire') as HTMLInputElement;
  const freeBaseInput = document.getElementById('setup-free-base') as HTMLInputElement;
  const floodingInput = document.getElementById('setup-flooding') as HTMLInputElement;
  const tuningToggle = document.getElementById('setup-tuning-toggle') as HTMLButtonElement;
  const tuningBox = document.getElementById('setup-tuning')!;
  const tuningFields = document.getElementById('setup-tuning-fields')!;
  const tuningReset = document.getElementById('setup-tuning-reset') as HTMLButtonElement;
  const tuningStatus = document.getElementById('setup-tuning-status')!;
  const summaryEl = document.getElementById('setup-summary')!;
  const subtitleEl = document.getElementById('setup-subtitle')!;
  const stepPills = Array.from(document.querySelectorAll<HTMLButtonElement>('#setup-stepper .step-pill'));
  const stepFinalPill = document.getElementById('step-pill-final')!;
  const pages = Array.from(document.querySelectorAll<HTMLElement>('#setup .setup-page'));
  const homeBtn = document.getElementById('setup-home') as HTMLButtonElement;
  const prevBtn = document.getElementById('setup-prev') as HTMLButtonElement;
  const nextBtn = document.getElementById('setup-next') as HTMLButtonElement;
  const startBtn = document.getElementById('setup-start') as HTMLButtonElement;

  let step = 0;

  let current: SetupState = {
    scenario: defaultScenarioId,
    choice: scenarioDefaultChoice(defaultScenarioId),
    spirit: 'wisp',
    settings: structuredClone(defaultMatchSettings),
    local: false,
  };

  function setStep(nextStep: number) {
    step = Math.max(0, Math.min(2, nextStep));
    pages.forEach((page, i) => { page.hidden = i !== step; });
    stepPills.forEach((pill, i) => {
      if (i === step) pill.setAttribute('aria-current', 'step');
      else pill.removeAttribute('aria-current');
      pill.dataset.done = String(i < step);
    });
    const finalLabel = current.local ? 'Players' : 'Character';
    stepFinalPill.replaceChildren(Object.assign(document.createElement('span'), { textContent: '3' }), ` ${finalLabel}`);
    subtitleEl.textContent = step === 0
      ? 'Step 1 of 3 — Pick a game mode preset and mix any gameplay features, environment rules, or pace.'
      : step === 1
        ? 'Step 2 of 3 — Choose your map and match format (preview updates live behind).'
        : current.local
          ? 'Step 3 of 3 — Join with controllers, pick spirits, and start the match.'
          : 'Step 3 of 3 — Choose your character and launch the match.';
    homeBtn.hidden = step !== 0;
    prevBtn.hidden = step === 0;
    nextBtn.hidden = step === 2;
    startBtn.hidden = step !== 2;
    if (step === 0) nextBtn.textContent = 'Next: Map →';
    else if (step === 1) nextBtn.textContent = current.local ? 'Next: Players →' : 'Next: Character →';
  }

  for (const pill of stepPills) {
    pill.onclick = () => setStep(Number(pill.dataset.goto ?? 0));
  }
  prevBtn.onclick = () => setStep(step - 1);
  nextBtn.onclick = () => setStep(step + 1);

  const tuningInputs = new Map<keyof Rules, HTMLInputElement>();
  for (const field of TUNING_FIELDS) {
    const [min, max] = ruleOverrideBounds[field.key];
    const label = document.createElement('label');
    const title = Object.assign(document.createElement('span'), { textContent: `${field.label} (${field.hint})` });
    const input = Object.assign(document.createElement('input'), {
      type: 'number',
      min: String(min),
      max: String(max),
      step: '1',
    });
    input.oninput = () => applyTuningInputs();
    label.append(title, input);
    tuningFields.append(label);
    tuningInputs.set(field.key, input);
  }

  tuningToggle.onclick = () => {
    tuningBox.hidden = !tuningBox.hidden;
    tuningToggle.setAttribute('aria-expanded', String(!tuningBox.hidden));
    tuningToggle.textContent = tuningBox.hidden ? 'Custom rule tuning ▸' : 'Custom rule tuning ▾';
  };

  function withFlags(base: MatchSettings, keepFeatures = true): MatchSettings {
    const next: MatchSettings = { ...base };
    if (current.settings.freeBasePlacement) next.freeBasePlacement = true;
    if (current.settings.flooding) next.flooding = true;
    if (keepFeatures) {
      if (current.settings.garrisons !== undefined) next.garrisons = current.settings.garrisons;
      if (current.settings.embodiment !== undefined) next.embodiment = current.settings.embodiment;
      if (current.settings.fire !== undefined) next.fire = current.settings.fire;
    }
    return next;
  }

  function toggleFeature(flag: 'garrisons' | 'embodiment' | 'fire', checked: boolean) {
    tuningStatus.textContent = '';
    const meta = scenarioMetaFor(current.scenario);
    const nativeOn = flag === 'garrisons'
      ? !!meta.mechanics?.garrisons?.localDefenders
      : flag === 'embodiment'
        ? !!meta.mechanics?.embodiment
        : !!meta.mechanics?.fire;
    const next = structuredClone(current.settings);
    if (checked === nativeOn) delete next[flag];
    else next[flag] = checked;
    emit({ ...current, settings: next });
  }

  garrisonsInput.onchange = () => toggleFeature('garrisons', garrisonsInput.checked);
  embodimentInput.onchange = () => toggleFeature('embodiment', embodimentInput.checked);
  fireInput.onchange = () => toggleFeature('fire', fireInput.checked);

  tuningReset.onclick = () => {
    tuningStatus.textContent = '';
    emit({ ...current, settings: withFlags({ preset: current.settings.preset }) });
  };
  freeBaseInput.onchange = () => {
    tuningStatus.textContent = '';
    const next = structuredClone(current.settings);
    if (freeBaseInput.checked) next.freeBasePlacement = true;
    else delete next.freeBasePlacement;
    emit({ ...current, settings: next });
  };
  floodingInput.onchange = () => {
    tuningStatus.textContent = '';
    const next = structuredClone(current.settings);
    if (floodingInput.checked) next.flooding = true;
    else delete next.flooding;
    emit({ ...current, settings: next });
  };

  function applyTuningInputs() {
    const overrides: BalanceOverrides = {};
    const rules: Partial<Rules> = {};
    let hasRule = false;
    for (const field of TUNING_FIELDS) {
      const input = tuningInputs.get(field.key)!;
      if (input.value === '') continue;
      const [min, max] = ruleOverrideBounds[field.key];
      const n = input.valueAsNumber;
      if (!Number.isInteger(n) || n < min || n > max) {
        tuningStatus.textContent = `${field.label} must be a whole number from ${min} to ${max}.`;
        return;
      }
      rules[field.key] = n;
      hasRule = true;
    }
    tuningStatus.textContent = '';
    if (hasRule) overrides.rules = rules;
    try {
      const candidate = withFlags({ preset: current.settings.preset });
      if (hasRule) candidate.overrides = overrides;
      const parsed = parseMatchSettings(candidate, scenarioContent(current.scenario));
      emit({ ...current, settings: parsed });
    } catch (err) {
      tuningStatus.textContent = err instanceof Error ? err.message : 'Check the custom rule values.';
    }
  }

  function emit(next: SetupState) {
    current = next;
    render();
    onChange(next);
  }

  function renderScenarios() {
    scenariosBox.replaceChildren(
      ...scenarioIds.map((id) => {
        const meta = scenarioMetaFor(id);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'choice-card scenario-card';
        btn.setAttribute('aria-pressed', String(id === current.scenario));
        const head = document.createElement('div');
        head.className = 'card-head';
        const title = Object.assign(document.createElement('strong'), { textContent: meta.name.replace(/\s*\([^)]*\)\s*$/, '') });
        const pills = document.createElement('span');
        pills.className = 'pill-row';
        for (const badge of scenarioBadges(id)) {
          pills.append(Object.assign(document.createElement('span'), { className: `pill pill-${badge.tone}`, textContent: badge.label }));
        }
        head.append(title, pills);
        btn.append(head);
        btn.onclick = () => {
          if (
            id === current.scenario &&
            current.settings.garrisons === undefined &&
            current.settings.embodiment === undefined &&
            current.settings.fire === undefined
          ) return;
          const available = scenarioChoices(id);
          const nextChoice = scenarioSupports(id, current.choice.map, current.choice.mode)
            ? current.choice
            : (current.local ? available.find((c) => modes[c.mode].teams.length > 2) : undefined) ?? scenarioDefaultChoice(id);
          const spirits = scenarioContent(id).spirits;
          const nextSpirit = Object.hasOwn(spirits, current.spirit) ? current.spirit : Object.keys(spirits)[0];
          tuningStatus.textContent = '';
          emit({
            ...current,
            scenario: id,
            choice: nextChoice,
            spirit: nextSpirit,
            settings: withFlags({ preset: current.settings.preset }, false),
          });
        };
        return btn;
      }),
    );
    scenarioDesc.textContent = scenarioMetaFor(current.scenario).description;
  }

  function renderMapsAndModes() {
    const available = scenarioChoices(current.scenario);
    const mapList = Array.from(new Set(available.map((c) => c.map)));
    mapsBox.replaceChildren(
      ...mapList.map((mapId) => {
        const def = maps[mapId];
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'choice-card map-card';
        btn.setAttribute('aria-pressed', String(mapId === current.choice.map));
        const players = castleCells(def.rows).length;
        const sizeLabel = `${def.rows[0].length}×${def.rows.length}`;
        const isRandom = !!(def.randomRiver || def.randomRocks);
        const meta = document.createElement('div');
        meta.className = 'map-meta';
        meta.append(
          Object.assign(document.createElement('strong'), { textContent: def.name }),
          Object.assign(document.createElement('small'), {
            textContent: `${sizeLabel} · ${players}P${def.machines?.length ? ' · Sluice' : ''}${def.randomRiver ? ' · Random river' : ''}${def.randomRocks ? ' · Random rocks' : ''}`,
          }),
        );
        btn.append(drawMiniMap((isRandom ? materializeMap(def, 42) : def).rows), meta);
        btn.onclick = () => {
          if (mapId === current.choice.map && !isRandom) return;
          const compatible = available.filter((c) => c.map === mapId);
          const nextChoice = compatible.find((c) => c.mode === current.choice.mode) ?? compatible[0];
          if (nextChoice) emit({ ...current, choice: nextChoice });
        };
        return btn;
      }),
    );
    mapDesc.textContent = maps[current.choice.map]?.description ?? '';

    const mapModes = available.filter((c) => c.map === current.choice.map).map((c) => c.mode);
    modesWrap.hidden = mapModes.length <= 1;
    modesBox.replaceChildren(
      ...mapModes.map((mode: Mode) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'pill-button';
        btn.textContent = modes[mode].label;
        btn.setAttribute('aria-pressed', String(mode === current.choice.mode));
        btn.onclick = () => {
          if (mode === current.choice.mode) return;
          emit({ ...current, choice: { map: current.choice.map, mode } });
        };
        return btn;
      }),
    );
  }

  function renderSpirits() {
    const resolved = configForScenario(current.scenario, current.choice, current.settings);
    const content = resolved.content;
    const powers = resolved.embodiment?.powers;
    const entries = Object.entries(content.spirits) as [string, SpiritDef][];
    spiritsBox.replaceChildren(
      ...entries.map(([id, sp]) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'choice-card spirit-card';
        btn.setAttribute('aria-pressed', String(id === current.spirit));
        const head = document.createElement('div');
        head.className = 'card-head';
        head.append(Object.assign(document.createElement('strong'), { textContent: sp.label }));
        const power = powers?.[id];
        if (power) {
          head.append(Object.assign(document.createElement('span'), {
            className: `pill ${power.kind === 'wildfire' ? 'pill-fire' : 'pill-avatar'}`,
            textContent: `${power.label} · AoE`,
          }));
        }
        const passive = Object.assign(document.createElement('span'), { className: 'spirit-passive', textContent: sp.passive });
        const about = Object.assign(document.createElement('small'), { textContent: sp.about });
        const kit = document.createElement('div');
        kit.className = 'pill-row';
        for (const towerId of sp.kit) {
          const def = content.towers[towerId];
          if (!def) continue;
          kit.append(Object.assign(document.createElement('span'), {
            className: 'pill pill-kit',
            textContent: `${def.label} ${def.cost}g`,
          }));
        }
        btn.append(head, passive, about, kit);
        btn.onclick = () => {
          if (id === current.spirit) return;
          emit({ ...current, spirit: id });
        };
        return btn;
      }),
    );
  }

  function renderPresetsAndTuning() {
    const presetIds = Object.keys(matchPresets) as MatchPresetId[];
    presetsBox.replaceChildren(
      ...presetIds.map((presetId) => {
        const cfg = configForScenario(current.scenario, current.choice, { preset: presetId });
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'choice-card preset-card';
        btn.setAttribute('aria-pressed', String(presetId === current.settings.preset));
        btn.append(
          Object.assign(document.createElement('strong'), { textContent: matchPresets[presetId].label }),
          Object.assign(document.createElement('small'), {
            textContent: `${cfg.rules.startingGold}g start · +${cfg.rules.goldPerIncome}g/s · ${cfg.rules.baseHealth} HP`,
          }),
        );
        btn.onclick = () => {
          if (presetId === current.settings.preset) return;
          tuningStatus.textContent = '';
          emit({
            ...current,
            settings: withFlags({ preset: presetId }),
          });
        };
        return btn;
      }),
    );

    const resolved = configForScenario(current.scenario, current.choice, current.settings);
    garrisonsInput.checked = !!resolved.garrisons?.localDefenders;
    embodimentInput.checked = !!resolved.embodiment;
    fireInput.checked = !!resolved.fire;
    freeBaseInput.checked = !!current.settings.freeBasePlacement;
    floodingInput.checked = !!current.settings.flooding;
    const baseCfg = configForScenario(current.scenario, current.choice, { preset: current.settings.preset });
    const ruleOverrides = current.settings.overrides?.rules ?? {};
    const customCount = Object.keys(ruleOverrides).length;
    tuningReset.hidden = customCount === 0;
    for (const field of TUNING_FIELDS) {
      const input = tuningInputs.get(field.key)!;
      input.placeholder = String(baseCfg.rules[field.key]);
      const desired = ruleOverrides[field.key] !== undefined ? String(ruleOverrides[field.key]) : '';
      if (document.activeElement !== input && input.value !== desired) input.value = desired;
    }

    const meta = scenarioMetaFor(current.scenario);
    const mapName = maps[current.choice.map]?.name ?? current.choice.map;
    const modeLabel = modes[current.choice.mode].label;
    const spiritName = current.local ? '' : ` · ${resolved.content.spirits[current.spirit]?.label ?? current.spirit}`;
    const hasCustomFeatures =
      current.settings.garrisons !== undefined ||
      current.settings.embodiment !== undefined ||
      current.settings.fire !== undefined;
    const modeTitle = hasCustomFeatures && current.scenario === defaultScenarioId
      ? 'Custom'
      : meta.name.replace(/\s*\([^)]*\)\s*$/, '');
    const tags: string[] = [];
    if (resolved.garrisons?.localDefenders) tags.push('Garrisons');
    if (resolved.embodiment) tags.push('Avatars');
    if (resolved.fire) tags.push('Fire');
    if (current.settings.flooding) tags.push('Flooding');
    if (current.settings.freeBasePlacement) tags.push('Free base');
    const tagStr = tags.length ? ` · ${tags.join(' · ')}` : '';
    summaryEl.textContent = `${modeTitle} · ${mapName} (${modeLabel})${spiritName} · ${resolved.rules.startingGold}g · ${resolved.rules.baseHealth} HP${tagStr}`;
  }

  function render() {
    renderScenarios();
    renderMapsAndModes();
    if (!current.local) renderSpirits();
    renderPresetsAndTuning();
  }

  return {
    show(next: SetupState) {
      current = {
        ...next,
        settings: structuredClone(next.settings),
      };
      tuningStatus.textContent = '';
      render();
      setStep(0);
    },
  };
}
