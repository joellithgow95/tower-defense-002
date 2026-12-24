import { type Choice, choices as defaultChoices, maps } from '../core/maps';
import { modes } from '../core/config';

/** Only maps and formats supported by the selected scenario are offered. */
export function createMapPicker(
  mapSelect: HTMLSelectElement,
  modeSelect: HTMLSelectElement,
  onPick: (choice: Choice) => void,
  initialChoices: Choice[] = defaultChoices,
) {
  let available: Choice[] = [];

  function setChoices(next: Choice[]) {
    available = next;
    mapSelect.replaceChildren(
      ...Array.from(new Set(available.map(({ map }) => map)), (id) => new Option(maps[id]?.name ?? id, id)),
    );
    modeSelect.dataset.map = '';
  }

  function show(choice: Choice) {
    mapSelect.value = choice.map;
    if (modeSelect.dataset.map !== choice.map) {
      modeSelect.dataset.map = choice.map;
      modeSelect.replaceChildren(...available
        .filter(({ map }) => map === choice.map)
        .map(({ mode }) => new Option(modes[mode].label, mode)));
    }
    modeSelect.value = choice.mode;
  }

  function pick() {
    const compatible = available.filter(({ map }) => map === mapSelect.value);
    const choice = compatible.find(({ mode }) => mode === modeSelect.value) ?? compatible[0];
    if (!choice) return;
    show(choice);
    onPick(choice);
  }

  setChoices(initialChoices);
  mapSelect.onchange = modeSelect.onchange = pick;
  return { show, setChoices };
}
