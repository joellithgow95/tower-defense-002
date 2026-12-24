/** Host-edited match settings. The room's confirmed settings are always the source of truth. */
import { content, matchPresets, parseMatchSettings, ruleOverrideBounds, spawnerOverrideBounds, troopOverrideBounds } from '../core/config';
import { configForScenario, defaultScenarioId, isScenario, scenarioContent, scenarioDefaultChoice, scenarioMetaFor } from '../core/scenarios';
import type { BalanceOverrides, Config, Content, MatchPresetId, MatchSettings } from '../core/types';

type Field<Key extends string> = { key: Key; label: string; bounds: readonly [number, number] };
type Editor = { input: HTMLInputElement; fill: (base: Config, overrides: BalanceOverrides) => void; write: (overrides: BalanceOverrides) => void };

export function createLobbySettings(send: (settings: MatchSettings) => void) {
  const toggle = document.getElementById('balance-toggle') as HTMLButtonElement;
  const form = document.getElementById('room-balance') as HTMLFormElement;
  const preset = document.getElementById('balance-preset') as HTMLSelectElement;
  const garrisons = document.getElementById('balance-garrisons') as HTMLInputElement;
  const embodiment = document.getElementById('balance-embodiment') as HTMLInputElement;
  const fire = document.getElementById('balance-fire') as HTMLInputElement;
  const freeBase = document.getElementById('balance-free-base') as HTMLInputElement;
  const flooding = document.getElementById('balance-flooding') as HTMLInputElement;
  const fields = document.getElementById('balance-fields')!;
  const status = document.getElementById('balance-status')!;
  const apply = document.getElementById('balance-apply') as HTMLButtonElement;
  const reset = document.getElementById('balance-reset') as HTMLButtonElement;
  const start = document.getElementById('start') as HTMLButtonElement;
  const editors: Editor[] = [];
  let scenarioId: string = defaultScenarioId;
  let currentContent: Content = scenarioContent(defaultScenarioId);
  let confirmed: MatchSettings | null = null;
  let draftOverrides: BalanceOverrides = {};
  let host = false;
  let dirty = false;
  let pending: MatchSettings | null = null;

  function group<Key extends string>(title: string, entries: Field<Key>[],
    values: (config: Config) => Record<Key, number>,
    read: (overrides: BalanceOverrides) => Partial<Record<Key, number>> | undefined,
    write: (overrides: BalanceOverrides) => Partial<Record<Key, number>>) {
    const fieldset = document.createElement('fieldset');
    fieldset.append(Object.assign(document.createElement('legend'), { textContent: title }));
    for (const { key, label, bounds: [min, max] } of entries) {
      const input = Object.assign(document.createElement('input'), { type: 'number', min: String(min), max: String(max), step: '1' });
      const element = document.createElement('label');
      element.append(label, input);
      fieldset.append(element);
      editors.push({
        input,
        fill(base, overrides) {
          input.placeholder = String(values(base)[key]);
          input.value = String(read(overrides)?.[key] ?? '');
        },
        write(overrides) {
          if (!input.validity.valid) throw new Error(`${title} — ${label} must be a whole number from ${min} to ${max}.`);
          if (input.value !== '') write(overrides)[key] = input.valueAsNumber;
          else if (read(overrides)) delete write(overrides)[key];
        },
      });
    }
    fields.append(fieldset);
  }

  function buildFields(nextContent: Content) {
    fields.replaceChildren();
    editors.length = 0;

    group('Match economy and castles', [
      { key: 'startingGold', label: 'Starting gold', bounds: ruleOverrideBounds.startingGold },
      { key: 'goldPerIncome', label: 'Gold per income', bounds: ruleOverrideBounds.goldPerIncome },
      { key: 'incomeTicks', label: 'Income interval (ticks)', bounds: ruleOverrideBounds.incomeTicks },
      { key: 'baseHealth', label: 'Castle health', bounds: ruleOverrideBounds.baseHealth },
    ], (config) => config.rules, (overrides) => overrides.rules, (overrides) => overrides.rules ??= {});

    for (const [id, troop] of Object.entries(nextContent.troops)) {
      group(troop.label, [
        { key: 'health', label: 'Health', bounds: troopOverrideBounds.health },
        { key: 'speed', label: 'Speed (1/1000 cell/s)', bounds: troopOverrideBounds.speed },
        { key: 'damage', label: 'Damage', bounds: troopOverrideBounds.damage },
        { key: 'bounty', label: 'Bounty', bounds: troopOverrideBounds.bounty },
      ], (config) => config.content.troops[id], (overrides) => overrides.troops?.[id], (overrides) => (overrides.troops ??= {})[id] ??= {});
    }
    for (const [id, tower] of Object.entries(nextContent.towers)) {
      if (tower.kind !== 'spawner') continue;
      group(tower.label, [{ key: 'spawnTicks', label: 'Training interval (ticks)', bounds: spawnerOverrideBounds.spawnTicks }],
        (config) => {
          const def = config.content.towers[id];
          if (def.kind !== 'spawner') throw new Error(`Expected ${id} to train troops.`);
          return def;
        }, (overrides) => overrides.towers?.[id], (overrides) => (overrides.towers ??= {})[id] ??= {});
    }
  }

  buildFields(currentContent);
  for (const [id, def] of Object.entries(matchPresets)) preset.append(new Option(def.label, id));

  function fill() {
    const activeScenario = isScenario(scenarioId) ? scenarioId : defaultScenarioId;
    const base = configForScenario(activeScenario, scenarioDefaultChoice(activeScenario), { preset: preset.value as MatchPresetId });
    for (const editor of editors) editor.fill(base, draftOverrides);
  }

  function nativeFeatures() {
    const activeScenario = isScenario(scenarioId) ? scenarioId : defaultScenarioId;
    const meta = scenarioMetaFor(activeScenario);
    return {
      garrisons: !!meta.mechanics?.garrisons?.localDefenders,
      embodiment: !!meta.mechanics?.embodiment,
      fire: !!meta.mechanics?.fire,
    };
  }

  function updateControls() {
    preset.disabled = !host || pending !== null;
    garrisons.disabled = embodiment.disabled = fire.disabled = preset.disabled;
    freeBase.disabled = preset.disabled;
    flooding.disabled = preset.disabled;
    for (const { input } of editors) input.disabled = preset.disabled;
    apply.hidden = reset.hidden = !host;
    apply.disabled = reset.disabled = pending !== null;
    start.disabled = host && (dirty || pending !== null);
    if (!confirmed) return;
    const { rules, troops, towers } = confirmed.overrides ?? {};
    const custom = Object.keys(rules ?? {}).length > 0 || Object.values(troops ?? {}).some((stats) => Object.keys(stats).length > 0)
      || Object.values(towers ?? {}).some((stats) => Object.keys(stats).length > 0);
    const native = nativeFeatures();
    const tags: string[] = [];
    if (confirmed.garrisons ?? native.garrisons) tags.push('Garrisons');
    if (confirmed.embodiment ?? native.embodiment) tags.push('Avatars');
    if (confirmed.fire ?? native.fire) tags.push('Fire');
    if (confirmed.flooding) tags.push('Flooding');
    if (confirmed.freeBasePlacement) tags.push('Free base');
    const tagStr = tags.length ? ` · ${tags.join(' · ')}` : '';
    const change = pending ? ' · applying…' : dirty ? ' · unapplied' : '';
    toggle.textContent = `Match settings · ${matchPresets[confirmed.preset].label}${custom ? ' (custom)' : ''}${tagStr}${change}`;
  }

  function edited() {
    dirty = true;
    status.textContent = 'Apply settings before starting the match.';
    updateControls();
  }

  function request(settings: MatchSettings) {
    pending = settings;
    status.textContent = 'Waiting for the room to confirm…';
    updateControls();
    send(settings);
    // A lost connection or a refused message must not leave the form locked.
    setTimeout(() => {
      if (pending !== settings) return;
      pending = null;
      dirty = true;
      status.textContent = 'Settings were not confirmed. Apply again.';
      updateControls();
    }, 5000);
  }

  preset.onchange = () => {
    draftOverrides = {};
    fill();
    edited();
  };
  form.oninput = edited;
  form.onsubmit = (event) => {
    event.preventDefault();
    if (!host || pending) return;
    const overrides = structuredClone(draftOverrides);
    try {
      for (const editor of editors) editor.write(overrides);
      const raw: Record<string, unknown> = { preset: preset.value, overrides };
      const native = nativeFeatures();
      if (garrisons.checked !== native.garrisons) raw.garrisons = garrisons.checked;
      if (embodiment.checked !== native.embodiment) raw.embodiment = embodiment.checked;
      if (fire.checked !== native.fire) raw.fire = fire.checked;
      if (freeBase.checked) raw.freeBasePlacement = true;
      if (flooding.checked) raw.flooding = true;
      request(parseMatchSettings(raw, currentContent));
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : 'Check the match settings.';
    }
  };
  reset.onclick = () => {
    if (!host || pending) return;
    preset.value = 'default';
    const native = nativeFeatures();
    garrisons.checked = native.garrisons;
    embodiment.checked = native.embodiment;
    fire.checked = native.fire;
    freeBase.checked = false;
    flooding.checked = false;
    draftOverrides = {};
    fill();
    request({ preset: 'default' });
  };
  toggle.onclick = () => {
    form.hidden = !form.hidden;
    toggle.setAttribute('aria-expanded', String(!form.hidden));
  };

  return {
    show(next: MatchSettings, isHost: boolean, nextScenario: string = defaultScenarioId) {
      const scenarioChanged = nextScenario !== scenarioId;
      if (scenarioChanged) {
        scenarioId = nextScenario;
        currentContent = isScenario(nextScenario) ? scenarioContent(nextScenario) : content;
        buildFields(currentContent);
      }
      const incoming = JSON.stringify(next);
      const acknowledged = pending !== null && incoming === JSON.stringify(pending);
      // Seat/name updates should not erase edits that the host hasn't applied yet.
      if (!scenarioChanged && !acknowledged && incoming === JSON.stringify(confirmed) && host === isHost) return;
      confirmed = next;
      host = isHost;
      pending = null;
      dirty = false;
      draftOverrides = structuredClone(next.overrides ?? {});
      preset.value = next.preset;
      const native = nativeFeatures();
      garrisons.checked = next.garrisons ?? native.garrisons;
      embodiment.checked = next.embodiment ?? native.embodiment;
      fire.checked = next.fire ?? native.fire;
      freeBase.checked = !!next.freeBasePlacement;
      flooding.checked = !!next.flooding;
      fill();
      status.textContent = host ? (acknowledged ? 'Settings applied.' : '') : 'The host chooses the match settings.';
      updateControls();
    },
    disconnected() {
      if (!pending) return;
      pending = null;
      dirty = true;
      status.textContent = 'Connection interrupted. Apply settings again when reconnected.';
      updateControls();
    },
  };
}
