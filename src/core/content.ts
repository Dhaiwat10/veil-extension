// Site-neutral content script core, injected at document_start through a per-site entry
// (src/sites/*.ts) that hands it that site's adapter.
//
// Minimally invasive by design: it never removes, moves or resizes anything of the site's. It sets
// `data-nsa*` attributes on post hosts and inserts at most one <button> per post; the site's CSS
// turns those attributes into blur. The only other addition is one short note, shown on each page
// load while the free daily limit keeps new posts blurred, until closed (core/note.ts). CSS hides first, so there is no flash before this script runs;
// if the script dies, it fails open by switching the whole thing off.

import type { RegionKind, SiteAdapter } from '../adapters/types';
import { isDarkColor, readable } from '../adapters/util';
import { isActive, readPublic } from '../storage';
import { ICON_EYE, ICON_EYE_OFF } from './icons';
import { showQuotaNote } from './note';
import type { FailureReason, ItemKind, Message, ResponseFor, Verdict } from '../types';

type State = 'pending' | 'spoiler' | 'media' | 'error' | 'clear' | 'revealed';

const ATTR = {
  state: 'data-nsa',
  blur: 'data-nsa-blur',
  id: 'data-nsa-id',
  off: 'data-nsa-off',
  hover: 'data-nsa-hover',
} as const;
const BUTTON_CLASS = 'nsa-eye';
const ERROR_RETRY_MS = 20_000;
/**
 * A post near the screen that has waited this long for its verdict (slow network, image posts,
 * a queue after rate limiting) switches to the error look, which has the eye, so nothing stays
 * blurred without a way to reveal it. The late answer still lands when it comes.
 */
const PENDING_EYE_MS = 10_000;
const WATCHDOG_MS = 2_000;

const POINTER_EVENTS = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'auxclick', 'dblclick'] as const;

export function start(adapter: SiteAdapter): void {
  const root = document.documentElement;
  const HOST = adapter.item;
  const REGION_SELECTOR = adapter.regions.map(([, s]) => s).join(',');

  // Per-tab session state, keyed by post id. Sites re-render and recycle nodes, so nothing is keyed by element.
  const verdicts = new Map<string, Verdict>();
  const failures = new Map<string, number>(); // id -> time of last failure
  const reveals = new Set<string>();
  const inflight = new Set<string>();
  const inflightSince = new Map<string, number>();
  const kinds = new Map<string, ItemKind>();

  let active = true; // hide-first until settings say otherwise
  let dead = false;
  let current: string | null = null; // serialised rules: sensitivity, images, enabled mutes

  // -------------------------------------------------------------------------
  // Messaging (worker may be asleep; the extension may have been reloaded under us)
  // -------------------------------------------------------------------------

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
        if (attempt === 0 && /receiving end does not exist|message (port|channel) closed/i.test(text)) {
          await sleep(250);
          continue;
        }
        return undefined;
      }
    }
    return undefined;
  }

  // -------------------------------------------------------------------------
  // Hosts and regions
  // -------------------------------------------------------------------------

  /** The outermost host containing `el` (a host nested inside another host is not a host). */
  function hostOf(el: Element | null | undefined): HTMLElement | null {
    let host = el?.closest<HTMLElement>(HOST) ?? null;
    for (let outer = host?.parentElement?.closest<HTMLElement>(HOST); outer; outer = outer.parentElement?.closest<HTMLElement>(HOST)) {
      host = outer;
    }
    return host;
  }

  const isTopHost = (el: Element) => !el.parentElement?.closest(HOST);

  function allHosts(): HTMLElement[] {
    return [...document.querySelectorAll<HTMLElement>(HOST)].filter(isTopHost);
  }

  function regionKind(el: Element): RegionKind | null {
    for (const [kind, sel] of adapter.regions) if (el.matches(sel)) return kind;
    return null;
  }

  function idOf(host: HTMLElement): string {
    return adapter.readId(host) ?? adapter.extract(host).id;
  }

  function kindOf(host: HTMLElement, id: string): ItemKind {
    let kind = kinds.get(id);
    if (!kind) {
      kind = adapter.extract(host).kind;
      kinds.set(id, kind);
    }
    return kind;
  }

  // -------------------------------------------------------------------------
  // State -> attributes
  // -------------------------------------------------------------------------

  function stateFor(id: string): { state: State; blur: string } {
    let state: State = 'pending';
    let blur = '';
    const verdict = verdicts.get(id);
    const failedAt = failures.get(id);

    if (verdict) {
      state = verdict.kind;
      if (verdict.kind === 'media') {
        // Video and cards stay blurred whenever present, even if the site mounted them after classification.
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

  /** Brings one host in line with what we know. Synchronous and cheap: runs inside MutationObserver callbacks, before paint. */
  function apply(host: HTMLElement): void {
    if (dead || !active) return;
    // Nothing blurrable yet (still mounting): leave it alone; CSS will blur regions as they appear.
    if (!host.querySelector(REGION_SELECTOR)) return;

    const id = idOf(host);
    const previous = host.getAttribute(ATTR.id);
    setAttr(host, ATTR.id, id);
    const { state, blur } = stateFor(id);
    setAttr(host, ATTR.state, state);
    setAttr(host, ATTR.blur, blur || null);
    syncButton(host, id, state);

    // Watch for the viewport while there is no verdict yet (including failed ones awaiting a retry).
    // A recycled node (new id) is re-observed so the observer reports it again even if it never left the screen.
    if (verdicts.has(id)) intersection.unobserve(host);
    else {
      if (previous !== null && previous !== id) intersection.unobserve(host);
      intersection.observe(host);
    }
  }

  function applyId(id: string): void {
    for (const host of document.querySelectorAll<HTMLElement>(`${HOST}[${ATTR.id}="${CSS.escape(id)}"]`)) {
      if (isTopHost(host)) apply(host);
    }
  }

  function applyAll(): void {
    for (const host of allHosts()) apply(host);
  }

  // -------------------------------------------------------------------------
  // Classification, only for posts near the viewport
  // -------------------------------------------------------------------------

  async function classify(host: HTMLElement): Promise<void> {
    const item = adapter.extract(host);
    kinds.set(item.id, item.kind);
    if (inflight.has(item.id) || verdicts.has(item.id)) return;
    inflight.add(item.id);
    inflightSince.set(item.id, Date.now());
    const res = await send({ type: 'classify', item });
    inflight.delete(item.id);
    inflightSince.delete(item.id);
    if (dead) return;

    if (res?.revealed) reveals.add(item.id);
    const verdict: Verdict = res?.verdict ?? { kind: 'error', reason: 'network' satisfies FailureReason };
    if (verdict.kind === 'error') {
      failures.set(item.id, Date.now());
      if (verdict.reason === 'quota') void quotaNote(host);
    } else {
      failures.delete(item.id);
      verdicts.set(item.id, verdict);
    }
    applyId(item.id);
  }

  const intersection = new IntersectionObserver(
    (entries) => {
      if (dead || !active) return;
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const host = entry.target as HTMLElement;
        const id = host.getAttribute(ATTR.id);
        if (id && !verdicts.has(id) && !inflight.has(id)) {
          const failedAt = failures.get(id);
          if (failedAt === undefined || Date.now() - failedAt >= ERROR_RETRY_MS) void classify(host);
        }
      }
    },
    // Roughly one viewport above and below, so verdicts are usually ready before the post is on screen.
    { rootMargin: '100% 0px 100% 0px' },
  );

  /** Within the observer's margin: one viewport above or below the screen. */
  function nearViewport(host: Element): boolean {
    const r = host.getBoundingClientRect();
    return r.height > 0 && r.bottom > -innerHeight && r.top < 2 * innerHeight;
  }

  /**
   * Safety net behind the IntersectionObserver, every couple of seconds while active:
   * - a post still waiting after PENDING_EYE_MS gets the eye (see PENDING_EYE_MS);
   * - a failed post still near the screen is retried after ERROR_RETRY_MS, without scrolling away;
   * - a post the observer never reported, or the mutation handler never reached, is picked up.
   */
  function watchdog(): void {
    if (dead || !active || document.hidden) return;
    const now = Date.now();
    for (const host of allHosts()) {
      if (!nearViewport(host)) continue;
      try {
        apply(host); // idempotent; marks a host that slipped past the mutation handler
        const id = host.getAttribute(ATTR.id);
        if (!id || verdicts.has(id)) continue;
        if (inflight.has(id)) {
          if (!failures.has(id) && now - (inflightSince.get(id) ?? now) >= PENDING_EYE_MS) {
            failures.set(id, now);
            applyId(id);
          }
          continue;
        }
        const failedAt = failures.get(id);
        if (failedAt === undefined || now - failedAt >= ERROR_RETRY_MS) void classify(host);
      } catch (err) {
        console.debug('[nsa] watchdog skipped a post:', err);
      }
    }
  }
  const watchdogTimer = setInterval(watchdog, WATCHDOG_MS);

  // -------------------------------------------------------------------------
  // Daily limit note: on every page load while the limit keeps posts blurred, until closed
  // -------------------------------------------------------------------------

  /** Closed by the user on this page load; a refresh shows it again while the limit lasts. */
  let noteClosed = false;
  let noteShowing = false;
  let removeNote: (() => void) | null = null;

  async function quotaNote(host: HTMLElement): Promise<void> {
    if (noteShowing || noteClosed || dead || !active) return;
    noteShowing = true;
    try {
      const { quota } = await readPublic(['quota']);
      if (!quota.exhausted || dead || !active) {
        noteShowing = false;
        return;
      }
      const bg = host.isConnected ? adapter.theme(host).bg : '';
      const dark = isDarkColor(bg) ?? matchMedia('(prefers-color-scheme: dark)').matches;
      removeNote = showQuotaNote(
        dark,
        () => {
          noteClosed = true;
          noteShowing = false;
          removeNote = null;
        },
        !!quota.fairUse,
      );
    } catch {
      noteShowing = false; // context gone; nothing to show
    }
  }

  /** Takes the note down when it no longer applies (Veil switched off, limit reset). */
  function hideQuotaNote(): void {
    removeNote?.();
    removeNote = null;
    noteShowing = false;
  }

  /** At reset, posts that failed for the limit are asked about again as soon as they are near the viewport. */
  function onQuotaReset(): void {
    hideQuotaNote();
    noteClosed = false;
    for (const host of allHosts()) {
      const id = host.getAttribute(ATTR.id);
      if (id && failures.has(id)) intersection.unobserve(host); // observe() again below re-reports it
    }
    failures.clear();
    applyAll();
  }

  // -------------------------------------------------------------------------
  // Reveal button
  // -------------------------------------------------------------------------

  const toPlace = new Set<HTMLElement>();
  let frame = 0;

  const resize = new ResizeObserver((entries) => {
    for (const e of entries) toPlace.add(e.target as HTMLElement);
    scheduleFrame();
  });

  function buttonOf(host: Element): HTMLButtonElement | null {
    return host.querySelector<HTMLButtonElement>(`:scope > button.${BUTTON_CLASS}`);
  }

  function syncButton(host: HTMLElement, id: string, state: State): void {
    let button = buttonOf(host);
    if (state === 'pending' || state === 'clear') {
      if (button) {
        button.remove();
        resize.unobserve(host);
      }
      return;
    }

    if (!button) {
      button = document.createElement('button');
      button.type = 'button';
      button.className = BUTTON_CLASS;
      host.append(button);
      resize.observe(host);
    }

    const mode = state === 'revealed' ? 'revealed' : 'hidden';
    if (button.dataset.state !== mode) {
      button.dataset.state = mode;
      button.innerHTML = mode === 'revealed' ? ICON_EYE_OFF : ICON_EYE;
    }
    const label = adapter.label(kindOf(host, id), mode === 'revealed' ? 'hide' : state === 'media' ? 'showMedia' : 'show');
    if (button.getAttribute('aria-label') !== label) {
      button.setAttribute('aria-label', label);
      button.title = label;
    }
    toPlace.add(host);
    scheduleFrame();
  }

  /** True while any part of the host is blurred. */
  function isHostBlurred(host: Element): boolean {
    const state = host.getAttribute(ATTR.state) ?? 'pending';
    return state !== 'clear' && state !== 'revealed';
  }

  function isRegionBlurred(host: Element, region: Element): boolean {
    const state = (host.getAttribute(ATTR.state) ?? 'pending') as State;
    if (state === 'clear' || state === 'revealed') return false;
    if (state !== 'media') return true;
    const kind = regionKind(region);
    return !!kind && (host.getAttribute(ATTR.blur) ?? '').split(' ').includes(kind);
  }

  /** A blurred region at or around `el`, or inside it (a link wrapping a blurred thumbnail). */
  function blurredRegionAt(host: Element, el: Element): Element | null {
    const region = el.closest(REGION_SELECTOR);
    if (region && host.contains(region) && isRegionBlurred(host, region)) return region;
    for (const inner of el.querySelectorAll(REGION_SELECTOR)) if (isRegionBlurred(host, inner)) return inner;
    return null;
  }

  function anchorRegion(host: HTMLElement, revealed: boolean): Element | null {
    for (const [, sel] of adapter.regions) {
      for (const el of host.querySelectorAll(sel)) {
        if (revealed || isRegionBlurred(host, el)) return el;
      }
    }
    return null;
  }

  /** Centers the eye on the first blurred region; a revealed post keeps it small at the region's top corner. */
  function place(host: HTMLElement): void {
    const button = buttonOf(host);
    if (!button || !host.isConnected) return;
    const revealed = button.dataset.state === 'revealed';
    const region = anchorRegion(host, revealed);
    if (!region) return;

    const a = host.getBoundingClientRect();
    const r = region.getBoundingClientRect();
    if (a.width === 0) return;
    // Right: in the margin beside the region (X's text column). Left: inset over the region's corner (a thumbnail).
    const left = adapter.revealedCorner === 'left';
    const x = revealed ? (left ? r.left - a.left + 20 : a.width - 14) : r.left - a.left + r.width / 2;
    const y = revealed ? r.top - a.top + (left ? 20 : 12) : r.top - a.top + r.height / 2;

    // Over an image the eye uses fixed player-control colours (white on dark glass), whatever the
    // page theme; over text or in the margin it takes the site's colours, contrast-checked.
    const onMedia = regionKind(region) !== 'text' && (!revealed || left);
    button.dataset.surface = onMedia ? 'media' : 'page';
    button.style.left = `${Math.round(x)}px`;
    button.style.top = `${Math.round(y)}px`;
    if (!onMedia) {
      const { fg, bg } = readable(adapter.theme(host));
      button.style.setProperty('--nsa-fg', fg);
      button.style.setProperty('--nsa-bg', bg);
    }
  }

  function scheduleFrame(): void {
    if (frame || dead) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const batch = [...toPlace];
      toPlace.clear();
      for (const host of batch) place(host);
    });
  }

  // -------------------------------------------------------------------------
  // Reveal / re-hide
  // -------------------------------------------------------------------------

  function setRevealed(host: HTMLElement, revealed: boolean): void {
    const id = host.getAttribute(ATTR.id) ?? idOf(host);
    if (revealed) reveals.add(id);
    else reveals.delete(id);
    applyId(id);
    if (revealed) setAttr(root, ATTR.hover, null);
    void send({ type: 'setReveal', id, revealed });
  }

  /**
   * Capture-phase guard on window: a click on a blurred region reveals it instead of reaching the
   * site (which would open the post, the photo viewer, or play the video). Our button is handled here too.
   */
  function onPointer(e: Event): void {
    if (dead || !active || !(e.target instanceof Element)) return;
    const button = e.target.closest(`button.${BUTTON_CLASS}`);
    const host = hostOf(button ?? e.target);
    if (!host) return;

    if (button) {
      e.stopPropagation();
      if (e.type === 'click') {
        e.preventDefault();
        setRevealed(host, button.getAttribute('data-state') !== 'revealed');
      }
      return;
    }

    if (!blurredRegionAt(host, e.target)) return;
    e.stopPropagation();
    e.preventDefault();
    if (e.type === 'click') setRevealed(host, true);
  }

  /**
   * Enter / Space on our button must not reach the site's keyboard handling (which opens the post).
   * Enter on a link inside (or wrapping) a blurred region reveals instead of following it.
   */
  function onKey(e: KeyboardEvent): void {
    if (dead || !active || !(e.target instanceof Element)) return;
    if ((e.key === 'Enter' || e.key === ' ') && e.target.closest(`button.${BUTTON_CLASS}`)) {
      e.stopPropagation();
      return;
    }
    if (e.key !== 'Enter') return;
    const host = hostOf(e.target);
    if (!host || e.target === host || !blurredRegionAt(host, e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    setRevealed(host, true);
  }

  /**
   * Hover events over a blurred post never reach the site, so it does not start a hover preview.
   * `data-nsa-hover` on <html> backs that up in CSS for previews mounted outside the post.
   */
  function onHover(e: Event): void {
    if (dead || !active || !(e.target instanceof Element)) return;
    const host = hostOf(e.target);
    if (e.type === 'pointerover' || e.type === 'mouseover') {
      // Leaving a post for anything that is not a post (e.g. a preview layered over it) keeps the flag.
      if (host) setAttr(root, ATTR.hover, isHostBlurred(host) ? '' : null);
    }
    if (host && isHostBlurred(host) && !e.target.closest(`button.${BUTTON_CLASS}`)) e.stopPropagation();
  }

  const hoverEvents = adapter.hoverEvents ?? [];
  for (const type of POINTER_EVENTS) window.addEventListener(type, onPointer, { capture: true });
  for (const type of hoverEvents) window.addEventListener(type, onHover, { capture: true });
  window.addEventListener('keydown', onKey, { capture: true });

  // -------------------------------------------------------------------------
  // DOM watching
  // -------------------------------------------------------------------------

  function collectHosts(node: Node, into: Set<HTMLElement>): void {
    if (!(node instanceof HTMLElement)) return;
    if (node.matches(HOST)) into.add(node);
    for (const h of node.querySelectorAll<HTMLElement>(HOST)) into.add(h);
  }

  const mutations = new MutationObserver((records) => {
    if (!contextAlive()) return shutdown();
    if (!active) return;
    const dirty = new Set<HTMLElement>();
    for (const record of records) {
      const target = record.target instanceof Element ? record.target : record.target.parentElement;
      const host = hostOf(target);
      if (host) dirty.add(host);
      for (const node of record.addedNodes) collectHosts(node, dirty);
      for (const node of record.removedNodes) {
        const gone = new Set<HTMLElement>();
        collectHosts(node, gone);
        for (const h of gone) {
          intersection.unobserve(h);
          resize.unobserve(h);
        }
      }
    }
    // Applied synchronously: MutationObserver callbacks run before paint, so a recycled
    // node never shows a stale "clear" for one frame.
    for (const host of dirty) {
      if (!host.isConnected || !isTopHost(host)) continue;
      try {
        apply(host);
      } catch (err) {
        console.debug('[nsa] could not apply a post:', err); // the watchdog retries it
      }
    }
  });

  mutations.observe(root, { childList: true, subtree: true, ...adapter.observe });

  // The eye's colours follow the site's theme switches.
  const theme = new MutationObserver(() => {
    for (const h of document.querySelectorAll<HTMLElement>(`${HOST}:has(> button.${BUTTON_CLASS})`)) toPlace.add(h);
    scheduleFrame();
  });
  const THEME_ATTRS = { attributes: true, attributeFilter: [...adapter.themeAttributes] };
  theme.observe(root, THEME_ATTRS);
  if (document.body) theme.observe(document.body, THEME_ATTRS);
  else document.addEventListener('DOMContentLoaded', () => document.body && !dead && theme.observe(document.body, THEME_ATTRS), { once: true });

  // SPA navigations: re-scan, and drop a hover flag the old page left behind.
  function onNavigate(): void {
    if (dead) return;
    setAttr(root, ATTR.hover, null);
    applyAll();
  }
  const navigationEvents = adapter.navigationEvents ?? [];
  for (const type of navigationEvents) window.addEventListener(type, onNavigate);

  // -------------------------------------------------------------------------
  // Settings
  // -------------------------------------------------------------------------

  function setActive(next: boolean): void {
    if (dead) return;
    if (next === active && root.hasAttribute(ATTR.off) === !next) return;
    active = next;
    if (next) {
      root.removeAttribute(ATTR.off);
      applyAll();
    } else {
      root.setAttribute(ATTR.off, '');
      setAttr(root, ATTR.hover, null);
      hideQuotaNote();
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
      setActive(isActive(settings, keyStatus, adapter.site));
      if (rulesChanged) applyAll();
    } catch {
      shutdown();
    }
  }

  function onStorage(changes: Record<string, chrome.storage.StorageChange>, area: string): void {
    if (area !== 'local') return;
    if (changes.settings || changes.keyStatus) void loadSettings();
    const quota = changes.quota;
    if (quota && (quota.oldValue as { exhausted?: boolean } | undefined)?.exhausted && !(quota.newValue as { exhausted?: boolean } | undefined)?.exhausted) {
      onQuotaReset();
    }
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  /** Fail open: unblur everything, remove our buttons, stop observing. */
  function shutdown(): void {
    if (dead) return;
    dead = true;
    root.setAttribute(ATTR.off, '');
    root.removeAttribute(ATTR.hover);
    mutations.disconnect();
    theme.disconnect();
    intersection.disconnect();
    resize.disconnect();
    if (frame) cancelAnimationFrame(frame);
    clearInterval(watchdogTimer);
    for (const type of POINTER_EVENTS) window.removeEventListener(type, onPointer, { capture: true });
    for (const type of hoverEvents) window.removeEventListener(type, onHover, { capture: true });
    for (const type of navigationEvents) window.removeEventListener(type, onNavigate);
    window.removeEventListener('keydown', onKey, { capture: true });
    for (const b of document.querySelectorAll(`button.${BUTTON_CLASS}`)) b.remove();
    removeNote?.();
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
}
