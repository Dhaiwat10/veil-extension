// Welcome page, opened once on install. Two steps in one centred column:
//   1. What should Veil hide? The popup's switch list: quick picks plus free text over the same
//      muted list (settings.mutes), so both stay in sync.
//   2. Pin Veil (an arrow points at the browser's extensions button), then try it on Twitter or YouTube.
//      If Veil is already pinned, or gets pinned here, the pin hint goes away.

import { SERVER_URL } from './config';
import { MAX_MUTES, topicItem } from './presets';
import { readPublic } from './storage';
import type { MuteItem, Settings } from './types';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------------------------------------------------------------------------
// Step 1: muted content, quick picks plus everything already on the list
// ---------------------------------------------------------------------------

const QUICK_PICKS = ['GTA 6 spoilers', 'AI', 'crypto', 'politics'].map((label) => topicItem(label)!);
const PLACEHOLDER = 'Add a topic, like Severance spoilers';

const items = $<HTMLUListElement>('items');
const addForm = $<HTMLFormElement>('add-form');
const addInput = $<HTMLInputElement>('add-input');
const addBtn = addForm.querySelector<HTMLButtonElement>('.add-btn')!;

let mutes: MuteItem[] = [];

async function saveMutes(update: (list: MuteItem[]) => MuteItem[]): Promise<void> {
  const { settings } = await readPublic(['settings']);
  const next: Settings = { ...settings, mutes: update(settings.mutes) };
  mutes = next.mutes;
  renderList();
  await chrome.storage.local.set({ settings: next });
}

function nudge(el: HTMLElement): void {
  el.setAttribute('aria-invalid', 'true');
  setTimeout(() => el.removeAttribute('aria-invalid'), 600);
}

/** Switching a row on adds it to the list (or re-enables it); off keeps it, switched off, like the popup. */
function toggle(item: MuteItem, sw: HTMLButtonElement): void {
  const current = mutes.find((m) => m.id === item.id);
  if (current) {
    void saveMutes((list) => list.map((m) => (m.id === item.id ? { ...m, enabled: !m.enabled } : m)));
  } else if (mutes.length >= MAX_MUTES) {
    nudge(sw);
  } else {
    void saveMutes((list) => [...list, { ...item, enabled: true }]);
  }
}

function makeRow(item: MuteItem): HTMLLIElement {
  const row = document.createElement('li');
  row.className = 'row';
  row.dataset.id = item.id;
  const label = document.createElement('span');
  label.className = 'row-label';
  const sw = document.createElement('button');
  sw.type = 'button';
  sw.className = 'switch';
  sw.setAttribute('role', 'switch');
  row.append(label, sw);
  sw.addEventListener('click', (e) => {
    e.stopPropagation();
    toggle(item, sw);
  });
  // The whole row is the target; the switch is what it looks like.
  row.addEventListener('click', () => toggle(item, sw));
  return row;
}

/** Quick picks first, then anything else on the list. Keyed, so switches animate and keep focus. */
function renderList(): void {
  const shown = QUICK_PICKS.map((q) => mutes.find((m) => m.id === q.id) ?? { ...q, enabled: false });
  for (const m of mutes) if (!shown.some((s) => s.id === m.id)) shown.push(m);

  const existing = new Map([...items.children].map((el) => [(el as HTMLElement).dataset.id, el as HTMLLIElement]));
  const rows = shown.map((item) => {
    const row = existing.get(item.id) ?? makeRow(item);
    row.dataset.enabled = String(item.enabled);
    row.querySelector('.row-label')!.textContent = item.label;
    row.title = item.label;
    const sw = row.querySelector<HTMLButtonElement>('.switch')!;
    sw.setAttribute('aria-checked', String(item.enabled));
    sw.setAttribute('aria-label', `Mute ${item.label}`);
    return row;
  });
  if (rows.length !== items.children.length || rows.some((row, i) => items.children[i] !== row)) {
    items.replaceChildren(...rows);
  }

  const full = mutes.length >= MAX_MUTES;
  addInput.disabled = full;
  addBtn.disabled = full;
  addInput.placeholder = full ? 'List is full' : PLACEHOLDER;
}

addForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const item = topicItem(addInput.value);
  if (!item) return addInput.focus();
  const existing = mutes.find((m) => m.id === item.id);
  if (existing) {
    if (existing.enabled) return nudge(addInput);
    void saveMutes((list) => list.map((m) => (m.id === item.id ? { ...m, enabled: true } : m)));
  } else {
    if (mutes.length >= MAX_MUTES) return nudge(addInput);
    void saveMutes((list) => [...list, item]);
  }
  addInput.value = '';
  if (!addInput.disabled) addInput.focus();
});

addInput.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && addInput.value) {
    e.preventDefault();
    addInput.value = '';
  }
});

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

const stepTopics = $<HTMLElement>('step-topics');
const stepReady = $<HTMLElement>('step-ready');
const readyTitle = $<HTMLHeadingElement>('ready-title');
const how = $<HTMLDivElement>('how');
const arrow = $<HTMLDivElement>('toolbar-arrow');

/** null while we can't tell (older Chrome): then the pin hint stays. */
let pinned: boolean | null = null;

function showStep(step: 'topics' | 'ready'): void {
  stepTopics.hidden = step !== 'topics';
  stepReady.hidden = step !== 'ready';
  renderPin(false);
  const focusTarget = step === 'topics' ? addInput : stepReady.querySelector<HTMLElement>('.btn-primary');
  focusTarget?.focus({ preventScroll: true });
}

$<HTMLButtonElement>('continue').addEventListener('click', () => showStep('ready'));
$<HTMLButtonElement>('back').addEventListener('click', () => showStep('topics'));

// ---------------------------------------------------------------------------
// Step 2: pin hint, the arrow at the toolbar and the two icons
// ---------------------------------------------------------------------------

function renderPin(animate: boolean): void {
  const onReady = !stepReady.hidden;
  const needsPin = pinned !== true;
  readyTitle.textContent = needsPin ? 'Pin Veil for quick access' : 'You’re all set';
  how.hidden = !needsPin;

  const showArrow = onReady && needsPin;
  if (showArrow) {
    delete arrow.dataset.leaving;
    arrow.hidden = false;
  } else if (!arrow.hidden) {
    if (animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      arrow.dataset.leaving = '';
      setTimeout(() => {
        arrow.hidden = true;
        delete arrow.dataset.leaving;
      }, 150);
    } else {
      arrow.hidden = true;
    }
  }
}

async function readPinned(): Promise<boolean | null> {
  try {
    return (await chrome.action.getUserSettings()).isOnToolbar;
  } catch {
    return null;
  }
}

async function watchPin(): Promise<void> {
  pinned = await readPinned();
  renderPin(false);
  if (pinned) return;
  const changed = chrome.action.onUserSettingsChanged as typeof chrome.action.onUserSettingsChanged | undefined;
  if (changed?.addListener) {
    changed.addListener((change) => {
      if (typeof change.isOnToolbar !== 'boolean') return;
      pinned = change.isOnToolbar;
      renderPin(true);
    });
  } else {
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      void readPinned().then((on) => {
        if (on === null || on === pinned) return;
        pinned = on;
        renderPin(true);
        if (on) clearInterval(timer);
      });
    }, 1500);
  }
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

$<HTMLAnchorElement>('privacy').href = `${SERVER_URL}/privacy`;

async function refresh(): Promise<void> {
  mutes = (await readPublic(['settings'])).settings.mutes;
  renderList();
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings) void refresh();
});

void refresh();
void watchPin();
