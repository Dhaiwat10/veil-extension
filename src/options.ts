// Options page. Everything autosaves; the service worker verifies the key whenever it changes
// and reports back through `keyStatus`, which drives the status dot. The key is optional: without
// one, posts are classified by our server under a free daily limit, and no dot is shown.

import { SERVER_URL } from './config';
import { readApiKey, readPublic, updateSettings } from './storage';
import { SENSITIVITIES, type KeyStatus, type Sensitivity } from './types';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const keyInput = $<HTMLInputElement>('key');
const keyStatus = $<HTMLSpanElement>('key-status');
const revealKey = $<HTMLButtonElement>('reveal-key');
const segmented = $<HTMLDivElement>('sensitivity');
const radios = [...segmented.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
const scanImages = $<HTMLButtonElement>('scan-images');
const mainUi = $<HTMLIFrameElement>('main-ui');

// ---------------------------------------------------------------------------
// The popup's UI, embedded: the frame follows its content's height (the plan panel opens and
// closes, the muted list grows).
// ---------------------------------------------------------------------------

function fitFrame(): void {
  const doc = mainUi.contentDocument;
  if (!doc) return;
  const size = () => {
    mainUi.style.height = `${Math.ceil(doc.documentElement.getBoundingClientRect().height)}px`;
  };
  new ResizeObserver(size).observe(doc.body);
  size();
}
mainUi.addEventListener('load', fitFrame);
if (mainUi.contentDocument?.readyState === 'complete') fitFrame();

// ---------------------------------------------------------------------------
// API key
// ---------------------------------------------------------------------------

const STATUS_LABEL: Record<KeyStatus, string> = {
  unset: 'Not set',
  checking: 'Checking',
  verified: 'Verified',
  rejected: 'Rejected',
  unreachable: 'Not verified',
};

function renderStatus(status: KeyStatus): void {
  keyStatus.hidden = !keyInput.value.trim();
  keyStatus.dataset.status = status;
  keyStatus.setAttribute('aria-label', STATUS_LABEL[status]);
  keyStatus.title = STATUS_LABEL[status];
}

let savedKey = '';
let saveTimer = 0;

async function saveKey(): Promise<void> {
  clearTimeout(saveTimer);
  const key = keyInput.value.trim();
  if (key === savedKey) return;
  savedKey = key;
  if (key) {
    renderStatus('checking');
    await chrome.storage.local.set({ apiKey: key });
  } else {
    await chrome.storage.local.remove('apiKey');
    await chrome.storage.local.set({ keyStatus: 'unset' satisfies KeyStatus });
  }
}

keyInput.addEventListener('input', () => {
  if (!keyInput.value.trim()) keyStatus.hidden = true;
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => void saveKey(), 600);
});
keyInput.addEventListener('change', () => void saveKey());
keyInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') void saveKey();
});

revealKey.addEventListener('click', () => {
  const show = keyInput.type === 'password';
  keyInput.type = show ? 'text' : 'password';
  revealKey.setAttribute('aria-pressed', String(show));
  revealKey.setAttribute('aria-label', show ? 'Hide key' : 'Show key');
});

// ---------------------------------------------------------------------------
// Sensitivity (radiogroup with roving tabindex)
// ---------------------------------------------------------------------------

function renderSensitivity(value: Sensitivity): void {
  const index = SENSITIVITIES.indexOf(value);
  segmented.style.setProperty('--index', String(index));
  radios.forEach((radio, i) => {
    radio.setAttribute('aria-checked', String(i === index));
    radio.tabIndex = i === index ? 0 : -1;
  });
}

function selectSensitivity(value: Sensitivity, focus = false): void {
  renderSensitivity(value);
  if (focus) radios[SENSITIVITIES.indexOf(value)]?.focus();
  void updateSettings({ sensitivity: value });
}

radios.forEach((radio) => {
  radio.addEventListener('click', () => selectSensitivity(radio.dataset.value as Sensitivity));
});

segmented.addEventListener('keydown', (e) => {
  const current = radios.findIndex((r) => r.getAttribute('aria-checked') === 'true');
  const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
  if (!step) return;
  e.preventDefault();
  const next = SENSITIVITIES[Math.min(SENSITIVITIES.length - 1, Math.max(0, current + step))];
  if (next) selectSensitivity(next, true);
});

// ---------------------------------------------------------------------------
// Scan images
// ---------------------------------------------------------------------------

scanImages.addEventListener('click', () => {
  const next = scanImages.getAttribute('aria-checked') !== 'true';
  scanImages.setAttribute('aria-checked', String(next));
  void updateSettings({ scanImages: next });
});

// ---------------------------------------------------------------------------
// Footer
// ---------------------------------------------------------------------------

$<HTMLAnchorElement>('privacy').href = `${SERVER_URL}/privacy`;
$<HTMLSpanElement>('version').textContent = chrome.runtime.getManifest().version;

// ---------------------------------------------------------------------------
// Load + live updates
// ---------------------------------------------------------------------------

async function load(): Promise<void> {
  const [{ settings, keyStatus: status }, key] = await Promise.all([readPublic(['settings', 'keyStatus']), readApiKey()]);
  savedKey = key;
  if (document.activeElement !== keyInput) keyInput.value = key;
  renderStatus(key ? status : 'unset');
  renderSensitivity(settings.sensitivity);
  scanImages.setAttribute('aria-checked', String(settings.scanImages));
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.keyStatus) renderStatus((changes.keyStatus.newValue as KeyStatus | undefined) ?? 'unset');
  if (changes.settings) {
    void readPublic(['settings']).then(({ settings }) => {
      renderSensitivity(settings.sensitivity);
      scanImages.setAttribute('aria-checked', String(settings.scanImages));
    });
  }
});

void load();
