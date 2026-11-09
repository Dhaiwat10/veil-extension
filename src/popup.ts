// Toolbar popup: master switch, the muted list (toggle, rename inline, remove, add),
// today's count, link to settings.

import { MAX_MUTES, topicItem } from './presets';
import { readPublic } from './storage';
import type { KeyStatus, LocalStore, MuteItem, Settings } from './types';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const master = $<HTMLButtonElement>('enabled');
const items = $<HTMLUListElement>('items');
const template = $<HTMLTemplateElement>('row-template');
const addForm = $<HTMLFormElement>('add-form');
const addInput = $<HTMLInputElement>('add-input');
const addBtn = addForm.querySelector<HTMLButtonElement>('.add-btn')!;
const count = $<HTMLElement>('count');
const countLabel = $<HTMLElement>('count-label');
const keyDot = $<HTMLSpanElement>('key-dot');

let mutes: MuteItem[] = [];

// ---------------------------------------------------------------------------
// Writes: always read-modify-write the latest settings so other pages' changes aren't lost.
// ---------------------------------------------------------------------------

async function save(update: (current: Settings) => Settings): Promise<void> {
  const { settings } = await readPublic(['settings']);
  const next = update(settings);
  mutes = next.mutes;
  renderList();
  await chrome.storage.local.set({ settings: next });
}

const saveMutes = (update: (list: MuteItem[]) => MuteItem[]) => save((s) => ({ ...s, mutes: update(s.mutes) }));

function nudge(input: HTMLInputElement): void {
  input.setAttribute('aria-invalid', 'true');
  setTimeout(() => input.removeAttribute('aria-invalid'), 600);
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

/** Commits an inline rename. Returns false (and nudges) when the new name can't be used. */
function rename(item: MuteItem, input: HTMLInputElement): boolean {
  const next = topicItem(input.value);
  if (!next) {
    input.value = item.label; // emptied: put the old name back
    return true;
  }
  if (next.label === item.label) return true;
  if (next.id !== item.id && mutes.some((m) => m.id === next.id)) {
    nudge(input);
    return false;
  }
  // Same position and on/off state; a new id means fresh scores for the new wording.
  void saveMutes((list) => list.map((m) => (m.id === item.id ? { ...next, enabled: m.enabled } : m)));
  return true;
}

function renderRow(item: MuteItem): HTMLLIElement {
  const row = template.content.firstElementChild!.cloneNode(true) as HTMLLIElement;
  row.dataset.id = item.id;
  row.dataset.enabled = String(item.enabled);

  const label = row.querySelector<HTMLInputElement>('.row-label')!;
  label.value = item.label;
  label.title = item.label;

  const remove = row.querySelector<HTMLButtonElement>('.remove')!;

  label.setAttribute('aria-label', `Rename ${item.label}`);

  let cancelled = false;
  label.addEventListener('focus', () => {
    cancelled = false;
    label.select();
  });
  label.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (rename(item, label)) label.blur();
    } else if (e.key === 'Escape') {
      e.preventDefault(); // keep the popup open
      cancelled = true;
      label.value = item.label;
      label.blur();
    }
  });
  label.addEventListener('blur', () => {
    if (cancelled) return;
    if (!rename(item, label)) label.value = item.label; // clicked away from a duplicate: revert
    label.scrollLeft = 0;
  });

  remove.setAttribute('aria-label', `Remove ${item.label}`);
  remove.title = 'Remove';
  remove.addEventListener('click', () => {
    // Keep keyboard focus in the list after the row disappears.
    const sibling = (row.nextElementSibling ?? row.previousElementSibling) as HTMLElement | null;
    void saveMutes((list) => list.filter((m) => m.id !== item.id)).then(() => {
      const id = sibling?.dataset.id;
      const target = id ? items.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"] .switch`) : null;
      (target ?? addInput).focus();
    });
  });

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
  if (rows.length !== items.children.length || rows.some((row, i) => items.children[i] !== row)) {
    items.replaceChildren(...rows);
  }
  const full = mutes.length >= MAX_MUTES;
  addInput.disabled = full;
  addBtn.disabled = full;
  addInput.placeholder = full ? 'List is full' : 'Add a topic';
}

function renderMaster(enabled: boolean): void {
  master.setAttribute('aria-checked', String(enabled));
  document.body.dataset.enabled = String(enabled);
  countLabel.textContent = enabled ? 'hidden today' : 'hidden today · paused';
}

function render({ settings, keyStatus, stats }: Pick<LocalStore, 'settings' | 'keyStatus' | 'stats'>): void {
  mutes = settings.mutes;
  renderList();
  renderMaster(settings.enabled);
  count.textContent = new Intl.NumberFormat().format(stats.hidden);
  // Only an own key that was rejected needs attention; no key at all is the normal free mode.
  const rejected = keyStatus === 'rejected';
  keyDot.hidden = !rejected;
  keyDot.dataset.status = keyStatus satisfies KeyStatus;
  $<HTMLButtonElement>('settings').title = rejected ? 'Your API key was rejected' : 'Settings';
}

async function refresh(): Promise<void> {
  render(await readPublic(['settings', 'keyStatus', 'stats']));
}

// ---------------------------------------------------------------------------
// Master switch
// ---------------------------------------------------------------------------

master.addEventListener('click', () => {
  const enabled = master.getAttribute('aria-checked') !== 'true';
  renderMaster(enabled); // optimistic
  void save((s) => ({ ...s, enabled }));
});

// ---------------------------------------------------------------------------
// Add
// ---------------------------------------------------------------------------

addForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const item = topicItem(addInput.value);
  if (!item) return addInput.focus();
  const existing = mutes.find((m) => m.id === item.id);
  if (existing) {
    // Already muted: switch it back on if it was off, otherwise nudge.
    if (existing.enabled) return nudge(addInput);
    void saveMutes((list) => list.map((m) => (m.id === item.id ? { ...m, enabled: true } : m)));
  } else {
    if (mutes.length >= MAX_MUTES) return nudge(addInput);
    void saveMutes((list) => [...list, item]);
  }
  addInput.value = '';
  addInput.focus();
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
