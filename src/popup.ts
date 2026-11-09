// Toolbar popup: the muted list (toggle, remove, add), today's count, link to settings.

import { MAX_MUTES, topicItem } from './presets';
import { readPublic } from './storage';
import type { KeyStatus, LocalStore, MuteItem, Settings } from './types';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const items = $<HTMLUListElement>('items');
const template = $<HTMLTemplateElement>('row-template');
const addForm = $<HTMLFormElement>('add-form');
const addInput = $<HTMLInputElement>('add-input');
const count = $<HTMLElement>('count');
const keyDot = $<HTMLSpanElement>('key-dot');

let mutes: MuteItem[] = [];

// ---------------------------------------------------------------------------
// Writes: always read-modify-write the latest settings so other pages' changes aren't lost.
// ---------------------------------------------------------------------------

async function saveMutes(update: (current: MuteItem[]) => MuteItem[]): Promise<void> {
  const { settings } = await readPublic(['settings']);
  const next: Settings = { ...settings, mutes: update(settings.mutes) };
  mutes = next.mutes;
  renderList();
  await chrome.storage.local.set({ settings: next });
}

// ---------------------------------------------------------------------------
// Render
// ---------------------------------------------------------------------------

function renderRow(item: MuteItem): HTMLLIElement {
  const row = template.content.firstElementChild!.cloneNode(true) as HTMLLIElement;
  row.dataset.id = item.id;
  row.dataset.enabled = String(item.enabled);

  const label = row.querySelector<HTMLSpanElement>('.row-label')!;
  label.textContent = item.label;
  label.title = item.label;

  const remove = row.querySelector<HTMLButtonElement>('.remove')!;
  if (item.kind === 'gta6') {
    remove.remove(); // the built-in preset can be switched off, not deleted
  } else {
    remove.setAttribute('aria-label', `Remove ${item.label}`);
    remove.title = 'Remove';
    remove.addEventListener('click', () => {
      // Keep keyboard focus in the list after the row disappears.
      const sibling = row.nextElementSibling ?? row.previousElementSibling;
      void saveMutes((list) => list.filter((m) => m.id !== item.id)).then(() => {
        const target = sibling && items.querySelector<HTMLElement>(`[data-id="${CSS.escape((sibling as HTMLElement).dataset.id ?? '')}"] .switch`);
        (target ?? addInput).focus();
      });
    });
  }

  const toggle = row.querySelector<HTMLButtonElement>('.switch')!;
  toggle.setAttribute('aria-checked', String(item.enabled));
  toggle.setAttribute('aria-label', `Mute ${item.label}`);
  toggle.addEventListener('click', () => {
    const enabled = toggle.getAttribute('aria-checked') !== 'true';
    toggle.setAttribute('aria-checked', String(enabled)); // optimistic
    row.dataset.enabled = String(enabled);
    void saveMutes((list) => list.map((m) => (m.id === item.id ? { ...m, enabled } : m)));
  });

  return row;
}

/** Keyed update: existing rows are kept (so switches animate and focus stays put), new ones created. */
function renderList(): void {
  const existing = new Map([...items.children].map((el) => [(el as HTMLElement).dataset.id, el as HTMLLIElement]));
  const rows = mutes.map((item) => {
    const row = existing.get(item.id);
    if (!row) return renderRow(item);
    row.dataset.enabled = String(item.enabled);
    row.querySelector('.switch')!.setAttribute('aria-checked', String(item.enabled));
    return row;
  });
  // Only touch the DOM when the set or order of rows changed.
  if (rows.length !== items.children.length || rows.some((row, i) => items.children[i] !== row)) {
    items.replaceChildren(...rows);
  }
  addInput.disabled = mutes.length >= MAX_MUTES;
  addInput.placeholder = addInput.disabled ? 'List is full' : 'Add a topic';
}

function render({ settings, keyStatus, stats }: Pick<LocalStore, 'settings' | 'keyStatus' | 'stats'>): void {
  mutes = settings.mutes;
  renderList();
  count.textContent = new Intl.NumberFormat().format(stats.hidden);
  const needsKey = keyStatus === 'unset' || keyStatus === 'rejected';
  keyDot.hidden = !needsKey;
  keyDot.dataset.status = keyStatus satisfies KeyStatus;
  $<HTMLButtonElement>('settings').title = needsKey ? 'Add your API key' : 'Settings';
}

async function refresh(): Promise<void> {
  render(await readPublic(['settings', 'keyStatus', 'stats']));
}

// ---------------------------------------------------------------------------
// Add
// ---------------------------------------------------------------------------

function reject(): void {
  addInput.setAttribute('aria-invalid', 'true');
  setTimeout(() => addInput.removeAttribute('aria-invalid'), 240);
}

addForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const item = topicItem(addInput.value);
  if (!item) return;
  const existing = mutes.find((m) => m.id === item.id);
  if (existing) {
    // Already muted: switch it back on if it was off, otherwise just nudge.
    if (existing.enabled) return reject();
    void saveMutes((list) => list.map((m) => (m.id === item.id ? { ...m, enabled: true } : m)));
  } else {
    if (mutes.length >= MAX_MUTES) return reject();
    void saveMutes((list) => [...list, item]);
  }
  addInput.value = '';
});

addInput.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && addInput.value) {
    e.preventDefault();
    addInput.value = '';
  }
});

// ---------------------------------------------------------------------------
// Settings link + live updates
// ---------------------------------------------------------------------------

$<HTMLButtonElement>('settings').addEventListener('click', () => {
  void chrome.runtime.openOptionsPage();
  window.close();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.settings || changes.keyStatus || changes.stats)) void refresh();
});

void refresh();
