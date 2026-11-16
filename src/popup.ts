// Toolbar popup: master switch, the daily-limit card, the Sites chips, the GTA 6 Pass (buy, activate a key, devices),
// the muted list (toggle, rename inline, remove, add), today's count, link to settings.

import { SUPPORT_EMAIL } from './config';
import { MAX_MUTES, topicItem } from './presets';
import { quotaExhausted, readPublic } from './storage';
import type { KeyStatus, LocalStore, MuteItem, PassDevice, PassRequest, PassResponse, PassState, QuotaState, Settings, Site } from './types';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/**
 * The settings page shows this same UI in a frame (popup.html?embed), above its extra settings.
 * There it fills the frame's width, has no settings button, and never closes itself.
 */
const embedded = new URLSearchParams(location.search).has('embed');
if (embedded) document.body.dataset.embed = '';
const closePopup = () => {
  if (!embedded) window.close();
};

const master = $<HTMLButtonElement>('enabled');
const siteChips = [...document.querySelectorAll<HTMLButtonElement>('.site-chip')];
const items = $<HTMLUListElement>('items');
const template = $<HTMLTemplateElement>('row-template');
const addForm = $<HTMLFormElement>('add-form');
const addInput = $<HTMLInputElement>('add-input');
const addBtn = addForm.querySelector<HTMLButtonElement>('.add-btn')!;
const count = $<HTMLElement>('count');
const countLabel = $<HTMLElement>('count-label');
const keyDot = $<HTMLSpanElement>('key-dot');
const quotaCard = $<HTMLElement>('quota');
const quotaTitle = $<HTMLElement>('quota-title');
const quotaBody = $<HTMLElement>('quota-body');
const quotaPending = $<HTMLElement>('quota-pending');
const upgradeBtn = $<HTMLButtonElement>('upgrade');
const havePass = $<HTMLButtonElement>('have-pass');
const passEndedCard = $<HTMLElement>('pass-ended');
const passPanel = $<HTMLElement>('pass-panel');
const passTitle = $<HTMLElement>('pass-title');
const passBody = $<HTMLElement>('pass-body');
const keyForm = $<HTMLFormElement>('key-form');
const keyInput = $<HTMLInputElement>('key-input');
const keySubmit = $<HTMLButtonElement>('key-submit');
const devicesList = $<HTMLUListElement>('devices');
const passStatus = $<HTMLElement>('pass-status');
const passActions = $<HTMLElement>('pass-actions');
const removeSelf = $<HTMLButtonElement>('remove-self');
const passChip = $<HTMLButtonElement>('pass-chip');
const planUsage = $<HTMLButtonElement>('plan-usage');
const planUpgrade = $<HTMLButtonElement>('plan-upgrade');
const planMeter = $<HTMLElement>('plan-meter');
const planUsageLine = $<HTMLElement>('plan-usage-line');
const planPosts = $<HTMLElement>('plan-posts');
const planReset = $<HTMLElement>('plan-reset');
const planNote = $<HTMLElement>('plan-note');
const planOffer = $<HTMLElement>('plan-offer');
const planHave = $<HTMLButtonElement>('plan-have');
const quotaOffer = $<HTMLElement>('quota-offer');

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

function renderSites(sites: Settings['sites']): void {
  for (const chip of siteChips) chip.setAttribute('aria-pressed', String(sites[chip.dataset.site as Site]));
}

function renderMaster(enabled: boolean): void {
  master.setAttribute('aria-checked', String(enabled));
  document.body.dataset.enabled = String(enabled);
  countLabel.textContent = enabled ? 'hidden today' : 'hidden today · paused';
  renderQuota();
}

// ---------------------------------------------------------------------------
// Daily limit (free mode only: no own key)
// ---------------------------------------------------------------------------

let quota: QuotaState | null = null;
let keyless = true;

/** "in 6 h", or "in under an hour". */
function resetsIn(resetAt: number, now = Date.now()): string {
  const hours = (resetAt - now) / 3_600_000;
  return hours < 1 ? 'in under an hour' : `in ${Math.round(hours)} h`;
}

function renderQuota(): void {
  const show = !!quota && keyless && master.getAttribute('aria-checked') === 'true' && quotaExhausted(quota) && passPanel.hidden;
  quotaCard.hidden = !show;
  if (!show) return;
  const fairUse = !!quota!.fairUse;
  quotaTitle.textContent = fairUse ? "You've reached today's fair-use limit" : 'Out of free posts for today';
  if (fairUse) {
    quotaBody.textContent = `Your GTA 6 Pass covers about 9,000 posts a day in each browser. New posts stay blurred until it resets ${resetsIn(quota!.resetAt)}.`;
  } else {
    quotaBody.replaceChildren(
      'New posts stay blurred until ',
      Object.assign(document.createElement('span'), { id: 'quota-reset', textContent: timeFmt.format(quota!.resetAt) }),
      '.',
    );
  }
  quotaOffer.hidden = fairUse;
  quotaPending.hidden = fairUse || !checkoutAt || Date.now() - checkoutAt > 30 * 60_000;
}

$<HTMLButtonElement>('turn-off').addEventListener('click', () => {
  renderMaster(false);
  void save((s) => ({ ...s, enabled: false }));
  master.focus();
});

// Keeps "resets in N h" current while the popup stays open.
setInterval(renderQuota, 60_000);

// ---------------------------------------------------------------------------
// GTA 6 Pass. The service worker talks to the server (it alone knows the install id); the popup
// only sends requests and renders what comes back.
// ---------------------------------------------------------------------------

let pass: PassState | null = null;
let passEnded = 0;
let checkoutAt = 0;
type PanelMode = 'closed' | 'free' | 'key' | 'full' | 'manage';
let mode: PanelMode = 'closed';
/** The key being activated, kept in memory only for the "remove a browser, then retry" step. */
let pendingKey = '';

const dateFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

function send(req: PassRequest): Promise<PassResponse> {
  return chrome.runtime.sendMessage<PassRequest, PassResponse | undefined>(req).then(
    (res) => res ?? { ok: false, error: 'unavailable' },
    () => ({ ok: false, error: 'unavailable' }),
  );
}

function errorText(res: Extract<PassResponse, { ok: false }>): string {
  switch (res.error) {
    case 'invalid_key':
      return "That key doesn't match a GTA 6 Pass. Check your Gumroad receipt.";
    case 'pass_expired':
      return `That pass ended on ${dateFmt.format(res.expiresAt)}.`;
    case 'pass_revoked':
      return 'That pass was refunded, so it no longer works.';
    case 'too_many_removals':
      return "You've moved this pass a lot this week. Try again in a few days.";
    case 'rate_limited':
      return 'Too many tries. Wait a moment and try again.';
    case 'not_found':
      return 'That browser was already removed.';
    case 'devices_full':
      return '';
    default:
      return "Couldn't reach Veil. Check your connection and try again.";
  }
}

function setStatus(text: string, kind: '' | 'error' = ''): void {
  passStatus.textContent = text;
  passStatus.dataset.kind = kind;
}

function renderDevices(devices: PassDevice[], removable: boolean): void {
  devicesList.replaceChildren(
    ...devices.map((d) => {
      const row = document.createElement('li');
      row.className = 'device';
      const label = Object.assign(document.createElement('span'), { className: 'device-label', textContent: d.label, title: d.label });
      const meta = Object.assign(document.createElement('span'), {
        className: 'device-meta',
        textContent: d.current ? 'This browser' : `Added ${dateFmt.format(d.addedAt)}`,
      });
      row.append(label, meta);
      if (removable && !d.current) {
        const btn = Object.assign(document.createElement('button'), { className: 'btn', type: 'button', textContent: 'Remove' });
        btn.setAttribute('aria-label', `Remove ${d.label}`);
        btn.addEventListener('click', () => void removeOther(d, btn));
        row.append(btn);
      }
      return row;
    }),
  );
  devicesList.hidden = devices.length === 0;
}

/**
 * The server meters the free plan in tokens; the popup shows posts. A text post costs about this
 * many tokens (INSTALL_DAILY_TOKENS 1,100,000 ≈ 1,000 posts), so the count is an estimate:
 * posts with images use more.
 */
const TOKENS_PER_POST = 1100;
const numberFmt = new Intl.NumberFormat();

/** Today's free allowance in posts, or null before the server has reported one today. */
function postsToday(): { used: number; limit: number } | null {
  if (!quota || quota.limit <= 0) return null;
  const limit = Math.max(1, Math.round(quota.limit / TOKENS_PER_POST));
  if (Date.now() >= quota.resetAt) return { used: 0, limit };
  return { used: Math.min(limit, Math.round((quota.used / quota.limit) * limit)), limit };
}

function renderFreePanel(): void {
  const posts = postsToday();
  passTitle.textContent = 'Free plan';
  passBody.hidden = posts !== null;
  passBody.textContent = 'A daily limit applies.';
  planUsageLine.hidden = posts === null;
  planMeter.hidden = posts === null;
  if (posts) {
    planPosts.replaceChildren(
      Object.assign(document.createElement('b'), { textContent: numberFmt.format(posts.used) }),
      ` of ${numberFmt.format(posts.limit)} posts today`,
    );
    planReset.textContent = Date.now() < quota!.resetAt ? `resets ${timeFmt.format(quota!.resetAt)}` : '';
    (planMeter.firstElementChild as HTMLElement).style.width = `${(posts.used / posts.limit) * 100}%`;
  }
}

function openPanel(next: PanelMode, devices: PassDevice[] = []): void {
  mode = next;
  passPanel.hidden = next === 'closed';
  keyForm.hidden = next !== 'key';
  passActions.hidden = next !== 'manage';
  planOffer.hidden = next !== 'free';
  planNote.hidden = next !== 'free';
  if (next !== 'free') {
    planMeter.hidden = true;
    planUsageLine.hidden = true;
    passBody.hidden = false;
  }
  if (next !== 'full') setStatus('');
  if (next === 'free') {
    renderFreePanel();
    renderDevices([], false);
  } else if (next === 'key') {
    passTitle.textContent = 'Activate your GTA 6 Pass';
    passBody.textContent = 'Paste the license key from your Gumroad receipt.';
    renderDevices([], false);
    keyInput.focus();
  } else if (next === 'full') {
    passTitle.textContent = `Your GTA 6 Pass is on ${devices.length} browsers`;
    passBody.textContent = 'Remove one to use it here.';
    renderDevices(devices, true);
  } else if (next === 'manage' && pass) {
    passTitle.textContent = 'GTA 6 Pass';
    passBody.textContent = `No daily limit until ${dateFmt.format(pass.expiresAt)}.`;
    renderDevices(pass.devices, false);
  }
  renderQuota();
  renderPass();
}

/** The footer always says which plan this is: "180/1,000 posts [Upgrade]" or "GTA 6 Pass · until 24 Nov". */
function renderPlanChip(): void {
  passChip.hidden = !keyless || !pass;
  planUpgrade.hidden = !keyless || !!pass;
  const posts = postsToday();
  planUsage.hidden = !keyless || !!pass || posts === null;
  planUpgrade.setAttribute('aria-expanded', String(mode === 'free' || mode === 'key'));
  if (pass) {
    passChip.textContent = `GTA 6 Pass · until ${dateFmt.format(pass.expiresAt)}`;
  } else if (posts) {
    planUsage.replaceChildren(Object.assign(document.createElement('b'), { textContent: numberFmt.format(posts.used) }), `/${numberFmt.format(posts.limit)} posts`);
    planUsage.title = 'How your free posts are counted';
  }
}

function renderPass(): void {
  renderPlanChip();
  passEndedCard.hidden = !passEnded || !!pass || mode !== 'closed';
  // The panel follows the pass: activation lands here while it's open, removal closes it.
  if ((mode === 'key' || mode === 'free' || mode === 'full') && pass) openPanel('manage');
  else if (mode === 'manage' && !pass) openPanel('closed');
  else if (mode === 'free') renderFreePanel();
  else if (mode === 'manage' && pass) {
    passBody.textContent = `No daily limit until ${dateFmt.format(pass.expiresAt)}.`;
    renderDevices(pass.devices, false);
  }
}

async function activate(key: string): Promise<void> {
  keySubmit.disabled = true;
  setStatus('Checking your key…');
  const res = await send({ type: 'pass', action: 'activate', key });
  keySubmit.disabled = false;
  if (res.ok) {
    pendingKey = '';
    setStatus('');
    return; // storage changes re-render into "manage"
  }
  if (res.error === 'devices_full') {
    pendingKey = key;
    setStatus('');
    openPanel('full', res.devices);
    return;
  }
  setStatus(errorText(res), 'error');
}

async function removeOther(device: PassDevice, btn: HTMLButtonElement): Promise<void> {
  btn.disabled = true;
  setStatus('');
  const res = await send({ type: 'pass', action: 'removeOther', key: pendingKey, device: device.id });
  if (!res.ok) {
    btn.disabled = false;
    setStatus(errorText(res), 'error');
    return;
  }
  // A place is free: take it.
  await activate(pendingKey);
}

function buy(): void {
  void send({ type: 'pass', action: 'buy' });
  closePopup();
}
upgradeBtn.addEventListener('click', buy);
$<HTMLButtonElement>('plan-buy').addEventListener('click', buy);
planHave.addEventListener('click', () => openPanel('key'));

$<HTMLButtonElement>('buy-again').addEventListener('click', () => {
  void chrome.storage.local.set({ passEnded: 0 });
  void send({ type: 'pass', action: 'buy' });
  closePopup();
});

$<HTMLButtonElement>('dismiss-ended').addEventListener('click', () => {
  passEnded = 0;
  renderPass();
  void chrome.storage.local.set({ passEnded: 0 });
});

havePass.addEventListener('click', () => openPanel('key'));
passChip.addEventListener('click', () => openPanel(mode === 'manage' ? 'closed' : 'manage'));
const togglePlan = () => openPanel(mode === 'free' || mode === 'key' ? 'closed' : 'free');
planUpgrade.addEventListener('click', togglePlan);
planUsage.addEventListener('click', togglePlan);
$<HTMLButtonElement>('pass-close').addEventListener('click', () => {
  pendingKey = '';
  openPanel('closed');
});

keyForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const key = keyInput.value.trim();
  if (!key) {
    nudge(keyInput);
    keyInput.focus();
    return;
  }
  void activate(key);
});

removeSelf.addEventListener('click', async () => {
  removeSelf.disabled = true;
  const res = await send({ type: 'pass', action: 'remove' });
  removeSelf.disabled = false;
  if (!res.ok) setStatus(errorText(res), 'error');
});

function render({ settings, keyStatus, stats, quota: q, pass: p, passEnded: ended, checkoutAt: checkout }: Pick<LocalStore, 'settings' | 'keyStatus' | 'stats' | 'quota' | 'pass' | 'passEnded' | 'checkoutAt'>): void {
  mutes = settings.mutes;
  quota = q;
  pass = p;
  passEnded = ended;
  checkoutAt = checkout;
  keyless = keyStatus === 'unset';
  renderList();
  renderMaster(settings.enabled);
  renderSites(settings.sites);
  count.textContent = new Intl.NumberFormat().format(stats.hidden);
  // Only an own key that was rejected needs attention; no key at all is the normal free mode.
  const rejected = keyStatus === 'rejected';
  keyDot.hidden = !rejected;
  keyDot.dataset.status = keyStatus satisfies KeyStatus;
  $<HTMLButtonElement>('settings').title = rejected ? 'Your API key was rejected' : 'Settings';
  renderPass();
}

async function refresh(): Promise<void> {
  render(await readPublic(['settings', 'keyStatus', 'stats', 'quota', 'pass', 'passEnded', 'checkoutAt']));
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
// Sites
// ---------------------------------------------------------------------------

for (const chip of siteChips) {
  chip.addEventListener('click', () => {
    const site = chip.dataset.site as Site;
    const on = chip.getAttribute('aria-pressed') !== 'true';
    chip.setAttribute('aria-pressed', String(on)); // optimistic
    void save((s) => ({ ...s, sites: { ...s.sites, [site]: on } }));
  });
}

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

$<HTMLButtonElement>('support').addEventListener('click', () => {
  const version = chrome.runtime.getManifest().version;
  void chrome.tabs.create({ url: `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(`Veil ${version} support`)}` });
  closePopup();
});

$<HTMLButtonElement>('settings').addEventListener('click', () => {
  void chrome.runtime.openOptionsPage();
  closePopup();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.settings || changes.keyStatus || changes.stats || changes.quota || changes.pass || changes.passEnded || changes.checkoutAt)) {
    void refresh();
  }
});

void refresh().then(async () => {
  // Confirm the pass with the server on every open in free mode, so a pass bought outside the
  // extension shows up too. The answer lands in storage and re-renders.
  const { keyStatus: k } = await readPublic(['keyStatus']);
  if (k === 'unset') void send({ type: 'pass', action: 'status' });
});
