import { BACK_BUTTON, SELECT_BUTTON } from './controller-preferences';
import { ROOM_CODE } from './online';

export type MenuScreen = 'home' | 'setup' | 'online-menu' | 'lobby' | 'options-menu' | 'match-menu';

export function readInvite(value: string) {
  const code = value.trim().toLowerCase();
  if (ROOM_CODE.test(code)) return code;
  try {
    const url = new URL(value.trim());
    const room = url.searchParams.get('room')?.toLowerCase();
    if ((url.protocol === 'https:' || url.protocol === 'http:') && room && ROOM_CODE.test(room)) return room;
  } catch { /* Treat malformed input as an invalid invite. */ }
  return null;
}

export function createMenu(root: HTMLElement) {
  const panels = Array.from(root.querySelectorAll<HTMLElement>('.menu-panel'));
  let panel: HTMLElement | undefined;

  function controls() {
    return Array.from(panel?.querySelectorAll<HTMLButtonElement | HTMLSelectElement | HTMLInputElement>('button, select, input') ?? [])
      .filter((element) => !element.disabled && !element.closest('[hidden], [inert]'));
  }

  function show(screen: MenuScreen | null, focusId?: string) {
    panel = panels.find((element) => element.id === screen);
    root.hidden = !panel;
    for (const element of panels) element.hidden = element !== panel;
    if (panel) {
      const focus = controls();
      (focus.find((element) => element.id === focusId) ?? focus[0])?.focus();
    } else if (document.activeElement instanceof HTMLElement && root.contains(document.activeElement)) {
      document.activeElement.blur();
    }
  }

  function handle(pressed: number[], move?: { x: number; y: number }) {
    const items = controls();
    const index = items.findIndex((element) => element === document.activeElement);
    const current = items[index];
    if (pressed.includes(BACK_BUTTON)) {
      panel?.querySelector<HTMLButtonElement>('[data-back]')?.click();
    } else if (pressed.includes(SELECT_BUTTON)) {
      if (current instanceof HTMLButtonElement) current.click();
      else if (current instanceof HTMLInputElement) current.focus();
      else if (!current) items[0]?.focus();
    } else if (move?.x && current instanceof HTMLSelectElement) {
      const next = Math.max(0, Math.min(current.options.length - 1, current.selectedIndex + move.x));
      if (next !== current.selectedIndex) {
        current.selectedIndex = next;
        current.dispatchEvent(new Event('change', { bubbles: true }));
      }
    } else if (move) {
      const delta = move.y || move.x;
      items[index < 0 ? 0 : (index + delta + items.length) % items.length]?.focus();
    }
  }

  return { show, handle };
}
