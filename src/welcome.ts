// Welcome page, opened once on install. Quick picks and free text edit the same muted list as the
// popup (settings.mutes); a sample feed of made-up posts blurs as you pick, using the real eye
// button and blur strengths. The pin hint goes away once Veil is on the toolbar.

import { SERVER_URL } from './config';
import { ICON_EYE, ICON_EYE_OFF } from './core/icons';
import { MAX_MUTES, parseTopic, topicItem } from './presets';
import { readPublic } from './storage';
import type { MuteItem, Settings } from './types';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------------------------------------------------------------------------
// Sample posts and the demo verdict
// ---------------------------------------------------------------------------

export interface SamplePost {
  id: string;
  name: string;
  handle: string;
  text: string;
  /** What the post is about, normalised; null for a post about nothing on the quick-pick list. */
  subject: string | null;
  aliases: readonly string[];
  spoiler: boolean;
  hasPhoto: boolean;
  /** Avatar gradient stops, and the photo's CSS background. */
  avatar: readonly [string, string];
  photo?: string;
}

export const SAMPLE_POSTS: readonly SamplePost[] = [
  {
    id: 'ren',
    name: 'Ren',
    handle: '@ren_nightdrive',
    text: 'GTA 6 ending explained: every twist in the last three missions',
    subject: 'gta 6',
    aliases: ['gta vi', 'grand theft auto 6'],
    spoiler: true,
    hasPhoto: true,
    avatar: ['#ff7a59', '#c2185b'],
    photo:
      'repeating-linear-gradient(90deg, #ffd27a 0 16px, transparent 16px 40px) left 0 bottom 7% / 100% 2px no-repeat, ' +
      'linear-gradient(#110a26, #110a26) bottom / 100% 16% no-repeat, ' +
      'linear-gradient(#1d1442, #1d1442) left 2% bottom 26px / 9% 52% no-repeat, ' +
      'linear-gradient(#271b55, #271b55) left 12% bottom 26px / 6% 70% no-repeat, ' +
      'linear-gradient(#1a123d, #1a123d) left 20% bottom 26px / 8% 40% no-repeat, ' +
      'linear-gradient(#2b1f5e, #2b1f5e) left 31% bottom 26px / 5% 82% no-repeat, ' +
      'linear-gradient(#21174b, #21174b) left 40% bottom 26px / 10% 48% no-repeat, ' +
      'linear-gradient(#251a52, #251a52) left 58% bottom 26px / 7% 64% no-repeat, ' +
      'linear-gradient(#1c1341, #1c1341) left 70% bottom 26px / 9% 36% no-repeat, ' +
      'linear-gradient(#2a1e5c, #2a1e5c) left 82% bottom 26px / 6% 74% no-repeat, ' +
      'linear-gradient(#20164a, #20164a) left 94% bottom 26px / 8% 50% no-repeat, ' +
      'linear-gradient(#1b1240, #1b1240) left 100% bottom 26px / 5% 60% no-repeat, ' +
      'radial-gradient(circle at 64% 58%, #ffd27a 0 30px, transparent 31px), ' +
      'linear-gradient(180deg, #1b1446 0%, #4b1d6b 45%, #e2557a 80%, #ffb347 100%)',
  },
  {
    id: 'marguerite',
    name: 'Marguerite',
    handle: '@marg_k',
    text: 'Preorder done. 19 November, hurry up.',
    subject: 'gta 6',
    aliases: ['gta vi', 'grand theft auto 6'],
    spoiler: false,
    hasPhoto: true,
    avatar: ['#36d1dc', '#5b86e5'],
    photo:
      'linear-gradient(#ffffff, #ffffff) 50% 74% / 14% 4% no-repeat, ' +
      'linear-gradient(160deg, #ff6fd8, #7b2ff7) center / 24% 74% no-repeat, ' +
      'repeating-linear-gradient(135deg, rgb(255 255 255 / 0.06) 0 2px, transparent 2px 14px), ' +
      'radial-gradient(70% 90% at 22% 30%, #3ee8c5 0%, transparent 60%), ' +
      'linear-gradient(135deg, #0f2b4c 0%, #12507a 100%)',
  },
  {
    id: 'pixelfarm',
    name: 'Pixelfarm',
    handle: '@pixelfarm',
    text: "Another week, another model release. Benchmarks up, nobody's workflow changed.",
    subject: 'ai',
    aliases: ['artificial intelligence', 'llm'],
    spoiler: false,
    hasPhoto: false,
    avatar: ['#a18cd1', '#5f72bd'],
  },
  {
    id: 'lowtide',
    name: 'J',
    handle: '@lowtide_j',
    text: 'Woke up to a 12% candle. Not selling.',
    subject: 'crypto',
    aliases: ['bitcoin', 'btc'],
    spoiler: false,
    hasPhoto: false,
    avatar: ['#f7b733', '#fc4a1a'],
  },
  {
    id: 'cass',
    name: 'Cass',
    handle: '@cass_builds',
    text: 'Debate night. Three hours, one memorable line.',
    subject: 'politics',
    aliases: ['election'],
    spoiler: false,
    hasPhoto: false,
    avatar: ['#43e97b', '#2b8a6e'],
  },
  {
    id: 'okaybutwhy',
    name: 'Okay But Why',
    handle: '@okaybutwhy',
    text: 'New espresso grinder arrived. The kitchen smells incredible.',
    subject: null,
    aliases: [],
    spoiler: false,
    hasPhoto: true,
    avatar: ['#d4a373', '#7f5539'],
    photo:
      'radial-gradient(circle at 50% 54%, #3d2416 0 26px, #f6efe6 27px 38px, rgb(0 0 0 / 0.18) 39px 44px, transparent 45px), ' +
      'radial-gradient(circle at 74% 30%, #2b2b2e 0 18px, #8a8f98 19px 22px, transparent 23px), ' +
      'repeating-linear-gradient(90deg, #c08a5c 0 34px, #b07a4f 34px 36px, #c99568 36px 70px, #a8714a 70px 72px)',
  },
];

export type DemoVerdict = 'spoiler' | 'media' | 'clear';

/** Lowercase, anything but letters and digits as single spaces; the same shape as preset ids. */
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function matches(post: SamplePost, subject: string): boolean {
  if (!post.subject || !subject) return false;
  if (subject === post.subject || post.aliases.includes(subject)) return true;
  return ` ${post.subject} `.includes(` ${subject} `);
}

/**
 * What the real extension would do with a sample post, from the labels alone: "X spoilers" hides
 * a spoiler for X and blurs only the photo of any other post about X; anything else hides every
 * post about it.
 */
export function demoVerdict(post: SamplePost, mutes: readonly MuteItem[]): DemoVerdict {
  let spoilersOnly = false;
  for (const m of mutes) {
    if (!m.enabled) continue;
    const { mode, subject } = parseTopic(m.label);
    if (!matches(post, norm(subject))) continue;
    if (mode === 'everything') return 'spoiler';
    spoilersOnly = true;
  }
  if (!spoilersOnly) return 'clear';
  return post.spoiler ? 'spoiler' : post.hasPhoto ? 'media' : 'clear';
}

// ---------------------------------------------------------------------------
// Muted content: quick picks plus everything already on the list
// ---------------------------------------------------------------------------

const QUICK_PICKS = ['GTA 6 spoilers', 'AI', 'crypto', 'politics'].map((label) => topicItem(label)!);

const chips = $<HTMLDivElement>('chips');
const addForm = $<HTMLFormElement>('add-form');
const addInput = $<HTMLInputElement>('add-input');
const addBtn = addForm.querySelector<HTMLButtonElement>('.add-btn')!;

let mutes: MuteItem[] = [];

async function saveMutes(update: (list: MuteItem[]) => MuteItem[]): Promise<void> {
  const { settings } = await readPublic(['settings']);
  const next: Settings = { ...settings, mutes: update(settings.mutes) };
  mutes = next.mutes;
  render();
  await chrome.storage.local.set({ settings: next });
}

function nudge(el: HTMLElement): void {
  el.setAttribute('aria-invalid', 'true');
  setTimeout(() => el.removeAttribute('aria-invalid'), 600);
}

function toggleChip(item: MuteItem, chip: HTMLButtonElement): void {
  const current = mutes.find((m) => m.id === item.id);
  if (current?.enabled) {
    void saveMutes((list) => list.filter((m) => m.id !== item.id));
  } else if (current) {
    void saveMutes((list) => list.map((m) => (m.id === item.id ? { ...m, enabled: true } : m)));
  } else if (mutes.length >= MAX_MUTES) {
    nudge(chip);
  } else {
    void saveMutes((list) => [...list, { ...item, enabled: true }]);
  }
}

function makeChip(item: MuteItem): HTMLButtonElement {
  const chip = document.createElement('button');
  chip.type = 'button';
  chip.className = 'chip';
  chip.dataset.id = item.id;
  const text = document.createElement('span');
  text.textContent = item.label;
  chip.append(text);
  chip.addEventListener('click', () => toggleChip(item, chip));
  return chip;
}

/** Keyed, so a chip keeps its focus and transitions when the list changes underneath it. */
function renderChips(): void {
  const shown = [...QUICK_PICKS.map((q) => mutes.find((m) => m.id === q.id) ?? { ...q, enabled: false })];
  for (const m of mutes) if (!shown.some((s) => s.id === m.id)) shown.push(m);

  const existing = new Map([...chips.children].map((el) => [(el as HTMLElement).dataset.id, el as HTMLButtonElement]));
  const els = shown.map((item) => {
    const chip = existing.get(item.id) ?? makeChip(item);
    chip.setAttribute('aria-pressed', String(item.enabled));
    chip.firstElementChild!.textContent = item.label;
    chip.title = item.label;
    return chip;
  });
  if (els.length !== chips.children.length || els.some((el, i) => chips.children[i] !== el)) {
    const focused = document.activeElement;
    chips.replaceChildren(...els);
    // A removed free-text chip had focus: move it to the add field rather than losing it.
    if (focused instanceof HTMLElement && focused.classList.contains('chip') && !focused.isConnected) addInput.focus();
  }

  const full = mutes.length >= MAX_MUTES;
  addInput.disabled = full;
  addBtn.disabled = full;
  addInput.placeholder = full ? 'List is full' : 'Dune spoilers';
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
// Sample feed
// ---------------------------------------------------------------------------

const feed = $<HTMLUListElement>('feed');
const count = $<HTMLElement>('count');
/** Posts the visitor revealed; dropped when a post clears, so picking again blurs it again. */
const revealed = new Set<string>();

interface PostEls {
  el: HTMLLIElement;
  text: HTMLParagraphElement;
  photo: HTMLDivElement | null;
  eye: HTMLButtonElement;
  verdict: DemoVerdict;
}

const posts = new Map<string, PostEls>();

function buildPost(post: SamplePost): PostEls {
  const el = document.createElement('li');
  el.className = 'post';
  el.dataset.state = 'clear';
  el.style.setProperty('--a', post.avatar[0]);
  el.style.setProperty('--b', post.avatar[1]);

  const avatar = document.createElement('div');
  avatar.className = 'avatar';
  avatar.setAttribute('aria-hidden', 'true');

  const body = document.createElement('div');
  body.className = 'post-body';
  const head = document.createElement('div');
  head.className = 'post-head';
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = post.name;
  const handle = document.createElement('span');
  handle.className = 'handle';
  handle.textContent = post.handle;
  head.append(name, handle);

  const text = document.createElement('p');
  text.className = 'post-text';
  text.textContent = post.text;
  body.append(head, text);

  let photo: HTMLDivElement | null = null;
  if (post.hasPhoto && post.photo) {
    photo = document.createElement('div');
    photo.className = 'photo';
    photo.style.setProperty('--photo', post.photo);
    photo.setAttribute('aria-hidden', 'true');
    body.append(photo);
  }

  const eye = document.createElement('button');
  eye.type = 'button';
  eye.className = 'nsa-eye';
  eye.hidden = true;

  el.append(avatar, body, eye);

  eye.addEventListener('click', () => setRevealed(post.id, !revealed.has(post.id)));
  // A click on a blurred region reveals it, as on X.
  for (const region of [text, photo]) {
    region?.addEventListener('click', () => {
      if (isBlurred(el.dataset.state, region === photo)) setRevealed(post.id, true);
    });
  }

  return { el, text, photo, eye, verdict: 'clear' };
}

function isBlurred(state: string | undefined, isPhoto: boolean): boolean {
  return state === 'spoiler' || (state === 'media' && isPhoto);
}

function setRevealed(id: string, on: boolean): void {
  if (on) revealed.add(id);
  else revealed.delete(id);
  renderFeed();
  posts.get(id)?.eye.focus();
}

/** Centred on the first blurred region; once revealed, small at the post's top right. */
function placeEye(p: PostEls): void {
  const state = p.el.dataset.state;
  if (state === 'clear') return;
  const region = state === 'media' ? p.photo : p.text;
  if (!region) return;
  const a = p.el.getBoundingClientRect();
  const r = region.getBoundingClientRect();
  if (a.width === 0) return;
  // Revealed: in the right margin, level with the name row.
  const isRevealed = state === 'revealed';
  const x = isRevealed ? a.width - 20 : r.left - a.left + r.width / 2;
  const y = isRevealed ? 22 : r.top - a.top + r.height / 2;
  p.eye.style.left = `${Math.round(x)}px`;
  p.eye.style.top = `${Math.round(y)}px`;
  p.eye.dataset.surface = !isRevealed && region === p.photo ? 'media' : 'page';
}

const LABELS = { show: 'Show post', showMedia: 'Show media', hide: 'Hide post' } as const;

function renderFeed(): void {
  let blurred = 0;
  for (const post of SAMPLE_POSTS) {
    let p = posts.get(post.id);
    if (!p) {
      p = buildPost(post);
      posts.set(post.id, p);
      feed.append(p.el);
    }
    const verdict = demoVerdict(post, mutes);
    if (verdict === 'clear') revealed.delete(post.id);
    else blurred++;
    p.verdict = verdict;

    const state = verdict !== 'clear' && revealed.has(post.id) ? 'revealed' : verdict;
    p.el.dataset.state = state;
    if (state === 'spoiler') p.text.setAttribute('aria-hidden', 'true');
    else p.text.removeAttribute('aria-hidden');

    p.eye.hidden = state === 'clear';
    if (state !== 'clear') {
      const mode = state === 'revealed' ? 'revealed' : 'hidden';
      if (p.eye.dataset.state !== mode) {
        p.eye.dataset.state = mode;
        p.eye.innerHTML = mode === 'revealed' ? ICON_EYE_OFF : ICON_EYE;
      }
      const label = mode === 'revealed' ? LABELS.hide : state === 'media' ? LABELS.showMedia : LABELS.show;
      p.eye.setAttribute('aria-label', label);
      p.eye.title = label;
    }
    placeEye(p);
  }
  count.textContent = String(blurred);
}

new ResizeObserver(() => posts.forEach(placeEye)).observe(feed);

function render(): void {
  renderChips();
  renderFeed();
}

// ---------------------------------------------------------------------------
// Pin hint
// ---------------------------------------------------------------------------

const pin = $<HTMLDivElement>('pin');
let pollTimer = 0;

function hidePin(animate: boolean): void {
  clearInterval(pollTimer);
  if (pin.hidden) return;
  if (!animate || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    pin.hidden = true;
    return;
  }
  pin.dataset.leaving = '';
  setTimeout(() => {
    pin.hidden = true;
    delete pin.dataset.leaving;
  }, 150);
}

async function isPinned(): Promise<boolean | null> {
  try {
    return (await chrome.action.getUserSettings()).isOnToolbar;
  } catch {
    return null; // can't tell (older Chrome): keep the hint
  }
}

async function watchPin(): Promise<void> {
  if (await isPinned()) return;
  pin.hidden = false;
  const changed = chrome.action.onUserSettingsChanged as typeof chrome.action.onUserSettingsChanged | undefined;
  if (changed?.addListener) {
    changed.addListener((change) => {
      if (change.isOnToolbar) hidePin(true);
    });
  } else {
    pollTimer = window.setInterval(() => {
      void isPinned().then((on) => on && hidePin(true));
    }, 1500);
  }
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

$<HTMLAnchorElement>('privacy').href = `${SERVER_URL}/privacy`;

async function refresh(): Promise<void> {
  mutes = (await readPublic(['settings'])).settings.mutes;
  render();
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings) void refresh();
});

void refresh();
void watchPin();
