// Content script for x.com / twitter.com, injected at document_start.
//
// Minimally invasive by design: it never removes, moves or resizes anything of X's. It sets
// `data-nsa*` attributes on tweet <article>s and inserts at most one <button> per tweet;
// content.css turns those attributes into blur. CSS hides first, so there is no flash before
// this script runs; if the script dies, it fails open by switching the whole thing off.

import { REGIONS, SEL, extractTweet, hasBlurrableContent, readTweetId, regionKind } from './dom';
import { isActive, readPublic } from './storage';
import type { FailureReason, Message, ResponseFor, Settings, Verdict } from './types';

type State = 'pending' | 'spoiler' | 'media' | 'error' | 'clear' | 'revealed';

const ATTR = { state: 'data-nsa', blur: 'data-nsa-blur', id: 'data-nsa-id', off: 'data-nsa-off' } as const;
const BUTTON_CLASS = 'nsa-eye';
const ERROR_RETRY_MS = 20_000;

const root = document.documentElement;

// Per-tab session state, keyed by tweet id. X re-renders and recycles nodes, so nothing is keyed by element.
const verdicts = new Map<string, Verdict>();
const failures = new Map<string, number>(); // id -> time of last failure
const reveals = new Set<string>();
const inflight = new Set<string>();

let active = true; // hide-first until settings say otherwise
let dead = false;
let current: string | null = null; // serialised rules: sensitivity, images, enabled mutes

// ---------------------------------------------------------------------------
// Messaging (worker may be asleep; the extension may have been reloaded under us)
// ---------------------------------------------------------------------------

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function contextAlive(): boolean {
  try {
    return !!chrome.runtime?.id;
  } catch {
    return false;
  }
}

async function send<M extends Message>(msg: M): Promise<ResponseFor<M> | undefined> {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!contextAlive()) {
      shutdown();
      return undefined;
    }
    try {
      return (await chrome.runtime.sendMessage(msg)) as ResponseFor<M> | undefined;
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      if (/context invalidated/i.test(text)) {
        shutdown();
        return undefined;
      }
      // The worker can be mid-restart; one short retry covers it.
      if (attempt === 0 && /receiving end does not exist|message port closed/i.test(text)) {
        await sleep(250);
        continue;
      }
      return undefined;
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// State -> attributes
// ---------------------------------------------------------------------------

function stateFor(id: string): { state: State; blur: string } {
  let state: State = 'pending';
  let blur = '';
  const verdict = verdicts.get(id);
  const failedAt = failures.get(id);

  if (verdict) {
    state = verdict.kind;
    if (verdict.kind === 'media') {
      // Video and cards stay blurred whenever present, even if X mounted them after classification.
      blur = [verdict.blur.photo && 'photo', 'video', 'card'].filter(Boolean).join(' ');
    }
  } else if (failedAt !== undefined) {
    // Stays looking like an error while it waits to be retried.
    state = 'error';
  }

  if (state !== 'clear' && reveals.has(id)) return { state: 'revealed', blur: '' };
  return { state, blur };
}

function setAttr(el: Element, name: string, value: string | null): void {
  if (value === null) {
    if (el.hasAttribute(name)) el.removeAttribute(name);
  } else if (el.getAttribute(name) !== value) {
    el.setAttribute(name, value);
  }
}

function tweetIdOf(article: HTMLElement): string {
  return readTweetId(article) ?? extractTweet(article).id;
}

/** Brings one article in line with what we know. Synchronous and cheap: runs inside MutationObserver callbacks, before paint. */
function apply(article: HTMLElement): void {
  if (dead || !active) return;
  // Nothing blurrable yet (still mounting): leave it alone; CSS will blur regions as they appear.
  if (!hasBlurrableContent(article)) return;

  const id = tweetIdOf(article);
  setAttr(article, ATTR.id, id);
  const { state, blur } = stateFor(id);
  setAttr(article, ATTR.state, state);
  setAttr(article, ATTR.blur, blur || null);
  syncButton(article, state);

  // Watch for the viewport while there is no verdict yet (including failed ones awaiting a retry).
  if (verdicts.has(id)) intersection.unobserve(article);
  else intersection.observe(article);
}

function applyId(id: string): void {
  for (const article of document.querySelectorAll<HTMLElement>(`${SEL.article}[${ATTR.id}="${CSS.escape(id)}"]`)) {
    apply(article);
  }
}

function applyAll(): void {
  for (const article of document.querySelectorAll<HTMLElement>(SEL.article)) apply(article);
}

// ---------------------------------------------------------------------------
// Classification, only for tweets near the viewport
// ---------------------------------------------------------------------------

async function classify(article: HTMLElement): Promise<void> {
  const tweet = extractTweet(article);
  if (inflight.has(tweet.id) || verdicts.has(tweet.id)) return;
  inflight.add(tweet.id);
  const res = await send({ type: 'classify', item: tweet });
  inflight.delete(tweet.id);
  if (dead) return;

  if (res?.revealed) reveals.add(tweet.id);
  const verdict: Verdict = res?.verdict ?? { kind: 'error', reason: 'network' satisfies FailureReason };
  if (verdict.kind === 'error') {
    failures.set(tweet.id, Date.now());
  } else {
    failures.delete(tweet.id);
    verdicts.set(tweet.id, verdict);
  }
  applyId(tweet.id);
}

const intersection = new IntersectionObserver(
  (entries) => {
    if (dead || !active) return;
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const article = entry.target as HTMLElement;
      const id = article.getAttribute(ATTR.id);
      if (id && !verdicts.has(id) && !inflight.has(id)) {
        const failedAt = failures.get(id);
        if (failedAt === undefined || Date.now() - failedAt >= ERROR_RETRY_MS) void classify(article);
      }
    }
  },
  // Roughly one viewport above and below, so verdicts are usually ready before the tweet is on screen.
  { rootMargin: '100% 0px 100% 0px' },
);

// ---------------------------------------------------------------------------
// Reveal button
// ---------------------------------------------------------------------------

const ICON_EYE =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12s-3.5 6.5-9.5 6.5S2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.75"/></svg>';
const ICON_EYE_OFF =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M9.9 5.8A9.7 9.7 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.6 3.4M6.3 7.2C3.9 8.9 2.5 12 2.5 12s3.5 6.5 9.5 6.5c1.6 0 3-.4 4.2-1"/>' +
  '<path d="M9.9 10a2.75 2.75 0 0 0 3.9 3.9"/><path d="m3.5 3.5 17 17"/></svg>';

const resize = new ResizeObserver((entries) => {
  for (const e of entries) toPlace.add(e.target as HTMLElement);
  scheduleFrame();
});

function buttonOf(article: Element): HTMLButtonElement | null {
  return article.querySelector<HTMLButtonElement>(`:scope > button.${BUTTON_CLASS}`);
}

function syncButton(article: HTMLElement, state: State): void {
  let button = buttonOf(article);
  if (state === 'pending' || state === 'clear') {
    if (button) {
      button.remove();
      resize.unobserve(article);
    }
    return;
  }

  if (!button) {
    button = document.createElement('button');
    button.type = 'button';
    button.className = BUTTON_CLASS;
    article.append(button);
    resize.observe(article);
  }

  const mode = state === 'revealed' ? 'revealed' : 'hidden';
  if (button.dataset.state !== mode) {
    button.dataset.state = mode;
    button.innerHTML = mode === 'revealed' ? ICON_EYE_OFF : ICON_EYE;
  }
  const label = mode === 'revealed' ? 'Hide tweet' : state === 'media' ? 'Show media' : 'Show tweet';
  if (button.getAttribute('aria-label') !== label) {
    button.setAttribute('aria-label', label);
    button.title = label;
  }
  toPlace.add(article);
  scheduleFrame();
}

function isRegionBlurred(article: Element, region: Element): boolean {
  const state = (article.getAttribute(ATTR.state) ?? 'pending') as State;
  if (state === 'clear' || state === 'revealed') return false;
  if (state !== 'media') return true;
  const kind = regionKind(region);
  return !!kind && (article.getAttribute(ATTR.blur) ?? '').split(' ').includes(kind);
}

function anchorRegion(article: HTMLElement, revealed: boolean): Element | null {
  for (const [, sel] of REGIONS) {
    for (const el of article.querySelectorAll(sel)) {
      if (revealed || isRegionBlurred(article, el)) return el;
    }
  }
  return null;
}

function themeColors(article: HTMLElement): { fg: string; bg: string } {
  const ref = article.querySelector(`${SEL.userName} span`) ?? article.querySelector(SEL.text) ?? article;
  const fg = getComputedStyle(ref).color;
  let bg = document.body ? getComputedStyle(document.body).backgroundColor : '';
  if (!bg || bg === 'transparent' || /rgba\(.*,\s*0\)$/.test(bg)) {
    const [r = 0, g = 0, b = 0] = (fg.match(/\d+(\.\d+)?/g) ?? []).map(Number);
    bg = 0.299 * r + 0.587 * g + 0.114 * b > 128 ? '#000' : '#fff';
  }
  return { fg, bg };
}

/** Centers the eye on the first blurred region; a revealed tweet keeps it small at the region's top-right. */
function place(article: HTMLElement): void {
  const button = buttonOf(article);
  if (!button || !article.isConnected) return;
  const revealed = button.dataset.state === 'revealed';
  const region = anchorRegion(article, revealed);
  if (!region) return;

  const a = article.getBoundingClientRect();
  const r = region.getBoundingClientRect();
  if (a.width === 0) return;
  const x = revealed ? a.width - 14 : r.left - a.left + r.width / 2;
  const y = revealed ? r.top - a.top + 12 : r.top - a.top + r.height / 2;

  const { fg, bg } = themeColors(article);
  button.style.left = `${Math.round(x)}px`;
  button.style.top = `${Math.round(y)}px`;
  button.style.setProperty('--nsa-fg', fg);
  button.style.setProperty('--nsa-bg', bg);
}

// ---------------------------------------------------------------------------
// Reveal / re-hide
// ---------------------------------------------------------------------------

function setRevealed(article: HTMLElement, revealed: boolean): void {
  const id = article.getAttribute(ATTR.id) ?? tweetIdOf(article);
  if (revealed) reveals.add(id);
  else reveals.delete(id);
  applyId(id);
  void send({ type: 'setReveal', id, revealed });
}

const POINTER_EVENTS = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'auxclick', 'dblclick'] as const;

/**
 * Capture-phase guard on window: a click on a blurred region reveals it instead of reaching X
 * (which would open the tweet, the photo viewer or play the video). Our button is handled here too.
 */
function onPointer(e: Event): void {
  if (dead || !active || !(e.target instanceof Element)) return;
  const button = e.target.closest(`button.${BUTTON_CLASS}`);
  const article = (button ?? e.target).closest<HTMLElement>(SEL.article);
  if (!article) return;

  if (button) {
    e.stopPropagation();
    if (e.type === 'click') {
      e.preventDefault();
      setRevealed(article, button.getAttribute('data-state') !== 'revealed');
    }
    return;
  }

  const region = e.target.closest(REGIONS.map(([, s]) => s).join(','));
  if (!region || !article.contains(region) || !isRegionBlurred(article, region)) return;
  e.stopPropagation();
  e.preventDefault();
  if (e.type === 'click') setRevealed(article, true);
}

/** Enter / Space on our button must not reach X's keyboard handling (which opens the tweet). */
function onKey(e: KeyboardEvent): void {
  if (dead || !(e.target instanceof Element)) return;
  if ((e.key === 'Enter' || e.key === ' ') && e.target.closest(`button.${BUTTON_CLASS}`)) e.stopPropagation();
}

for (const type of POINTER_EVENTS) window.addEventListener(type, onPointer, { capture: true });
window.addEventListener('keydown', onKey, { capture: true });

// ---------------------------------------------------------------------------
// DOM watching
// ---------------------------------------------------------------------------

const toPlace = new Set<HTMLElement>();
let frame = 0;

function scheduleFrame(): void {
  if (frame || dead) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    // All layout reads, then all writes.
    const batch = [...toPlace];
    toPlace.clear();
    for (const article of batch) place(article);
  });
}

function collectArticles(node: Node, into: Set<HTMLElement>): void {
  if (!(node instanceof HTMLElement)) return;
  if (node.matches(SEL.article)) into.add(node);
  for (const a of node.querySelectorAll<HTMLElement>(SEL.article)) into.add(a);
}

const mutations = new MutationObserver((records) => {
  if (!contextAlive()) return shutdown();
  if (!active) return;
  const dirty = new Set<HTMLElement>();
  for (const record of records) {
    const target = record.target instanceof Element ? record.target : record.target.parentElement;
    const host = target?.closest<HTMLElement>(SEL.article);
    if (host) dirty.add(host);
    for (const node of record.addedNodes) collectArticles(node, dirty);
    for (const node of record.removedNodes) {
      const gone = new Set<HTMLElement>();
      collectArticles(node, gone);
      for (const a of gone) {
        intersection.unobserve(a);
        resize.unobserve(a);
      }
    }
  }
  // Applied synchronously: MutationObserver callbacks run before paint, so a recycled
  // node never shows a stale "clear" for one frame.
  for (const article of dirty) if (article.isConnected) apply(article);
});

mutations.observe(root, { childList: true, subtree: true });

// X switches light / dim / dark by restyling <html> and <body>; the eye's colours follow.
const theme = new MutationObserver(() => {
  for (const a of document.querySelectorAll<HTMLElement>(`${SEL.article}:has(> button.${BUTTON_CLASS})`)) toPlace.add(a);
  scheduleFrame();
});
const THEME_ATTRS = { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] };
theme.observe(root, THEME_ATTRS);
if (document.body) theme.observe(document.body, THEME_ATTRS);
else document.addEventListener('DOMContentLoaded', () => document.body && !dead && theme.observe(document.body, THEME_ATTRS), { once: true });

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

function setActive(next: boolean): void {
  if (dead) return;
  if (next === active && root.hasAttribute(ATTR.off) === !next) return;
  active = next;
  if (next) {
    root.removeAttribute(ATTR.off);
    applyAll();
  } else {
    root.setAttribute(ATTR.off, '');
  }
}

async function loadSettings(): Promise<void> {
  try {
    const { settings, keyStatus } = await readPublic(['settings', 'keyStatus']);
    const rules = JSON.stringify([
      settings.sensitivity,
      settings.scanImages,
      settings.mutes.filter((m) => m.enabled).map((m) => m.id),
    ]);
    const rulesChanged = current !== null && current !== rules;
    current = rules;
    if (rulesChanged) {
      // Scores are cached per muted item in the worker, so a sensitivity change or toggling an
      // item back on is instant; only a newly added topic asks Jev again.
      verdicts.clear();
      failures.clear();
    }
    setActive(isActive(settings, keyStatus));
    if (rulesChanged) applyAll();
  } catch {
    shutdown();
  }
}

function onStorage(changes: Record<string, chrome.storage.StorageChange>, area: string): void {
  if (area === 'local' && (changes.settings || changes.keyStatus)) void loadSettings();
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

/** Fail open: unblur everything, remove our buttons, stop observing. */
function shutdown(): void {
  if (dead) return;
  dead = true;
  root.setAttribute(ATTR.off, '');
  mutations.disconnect();
  theme.disconnect();
  intersection.disconnect();
  resize.disconnect();
  if (frame) cancelAnimationFrame(frame);
  for (const type of POINTER_EVENTS) window.removeEventListener(type, onPointer, { capture: true });
  window.removeEventListener('keydown', onKey, { capture: true });
  for (const b of document.querySelectorAll(`button.${BUTTON_CLASS}`)) b.remove();
  try {
    chrome.storage.onChanged.removeListener(onStorage);
  } catch {
    // context already gone
  }
}

try {
  chrome.storage.onChanged.addListener(onStorage);
  void loadSettings();
  applyAll();
} catch {
  shutdown();
}
