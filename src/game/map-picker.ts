import { type Choice, choices, maps } from '../core/maps';
import { modes } from '../core/config';

/** Only formats supported by the selected map are offered. */
export function createMapPicker(mapSelect: HTMLSelectElement, modeSelect: HTMLSelectElement, onPick: (choice: Choice) => void) {
  for (const id of new Set(choices.map(({ map }) => map))) {
    mapSelect.append(new Option(maps[id].name, id));
  }

  function show(choice: Choice) {
    mapSelect.value = choice.map;
    if (modeSelect.dataset.map !== choice.map) {
      modeSelect.dataset.map = choice.map;
      modeSelect.replaceChildren(...choices
        .filter(({ map }) => map === choice.map)
        .map(({ mode }) => new Option(modes[mode].label, mode)));
    }
    modeSelect.value = choice.mode;
  }

  function pick() {
    const compatible = choices.filter(({ map }) => map === mapSelect.value);
    const choice = compatible.find(({ mode }) => mode === modeSelect.value) ?? compatible[0];
    if (!choice) return;
    show(choice);
    onPick(choice);
  }

  mapSelect.onchange = modeSelect.onchange = pick;
  return { show };
}
