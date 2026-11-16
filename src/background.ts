// Service worker: talks to Jev (own key) or our server (no key), caches scores, counts hidden posts.
// MV3 workers sleep and restart at will, so all state is either cheap to lose or mirrored
// to chrome.storage.session.

import { BadResponseError, buildRequest, decideAll, parseResponses, type Scored } from './classifier';
import { PASS_URL, SERVER_URL } from './config';
import { loadImageAssets } from './images';
import { JevError, callJevWithRetry, type CallResult } from './jev';
import { activeTopics, type ActiveTopic } from './presets';
import { QuotaError, callPass, callServerWithRetry } from './server';
import { anyEnabled, isActive, quotaExhausted, readApiKey, readInstallId, readPublic, today } from './storage';
import type {
  ClassifierInput,
  ClassifyResponse,
  FailureReason,
  Item,
  JevImageAsset,
  JevRequest,
  KeyStatus,
  LocalStore,
  Message,
  PassInfo,
  PassRequest,
  PassResponse,
  PassState,
  PassView,
  Preset,
  Quota,
  QuotaState,
  ResponseFor,
  Scores,
  ServerClassifyRequest,
  Settings,
  Verdict,
} from './types';

// ---------------------------------------------------------------------------
// Concurrency: at most 6 requests in flight, halved on 429/529, regrown slowly.
// LIFO so the posts the user just scrolled to are served first.
// ---------------------------------------------------------------------------

class Limiter {
  private limit: number;
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  private lastThrottle = 0;

  constructor(private readonly max: number) {
    this.limit = max;
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) await new Promise<void>((resolve) => this.waiting.push(resolve));
    this.active++;
    try {
      const result = await task();
      this.recover();
      return result;
    } finally {
      this.active--;
      this.next();
    }
  }

  throttle(): void {
    this.limit = Math.max(1, Math.floor(this.limit / 2));
    this.lastThrottle = Date.now();
  }

  private recover(): void {
    if (this.limit < this.max && Date.now() - this.lastThrottle > 10_000) {
      this.limit++;
      this.lastThrottle = Date.now();
      this.next();
    }
  }

  private next(): void {
    while (this.active < this.limit && this.waiting.length) this.waiting.pop()!();
  }
}

const limiter = new Limiter(6);

// ---------------------------------------------------------------------------
// Session state (scores, reveals, counted ids), mirrored to chrome.storage.session.
// ---------------------------------------------------------------------------

const scoreCache = new Map<string, Scores>();
const inflight = new Map<string, Promise<Scores>>();
let reveals = new Set<string>();
let counted = new Set<string>();
let countedDay = today();
const MAX_SESSION_IDS = 3000;

const sessionReady = (async () => {
  const data = await chrome.storage.session.get(['reveals', 'counted']);
  if (Array.isArray(data.reveals)) reveals = new Set(data.reveals as string[]);
  const c = data.counted as { day: string; ids: string[] } | undefined;
  if (c && c.day === countedDay) counted = new Set(c.ids);
})().catch(() => undefined);

function capped(set: Set<string>): string[] {
  const all = [...set];
  return all.length > MAX_SESSION_IDS ? all.slice(-MAX_SESSION_IDS) : all;
}

function scoreKey(preset: Preset, id: string, images: boolean): string {
  return `s:${preset.id}@${preset.version}:${images ? 'i' : 't'}:${id}`;
}

async function cachedScores(key: string): Promise<Scores | undefined> {
  const mem = scoreCache.get(key);
  if (mem) return mem;
  const stored = (await chrome.storage.session.get(key))[key] as Scores | undefined;
  if (stored) scoreCache.set(key, stored);
  return stored;
}

function storeScores(key: string, scores: Scores): void {
  scoreCache.set(key, scores);
  void chrome.storage.session.set({ [key]: scores }).catch(() => undefined);
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

type WorkerState = Pick<LocalStore, 'settings' | 'keyStatus' | 'quota' | 'pass'>;
const readState = () => readPublic(['settings', 'keyStatus', 'quota', 'pass']);
let state: Promise<WorkerState> = readState();

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.settings || changes.keyStatus || changes.quota || changes.pass) {
    state = readState();
    void state.then(refreshBadge);
  }
  if (changes.apiKey) {
    const key = typeof changes.apiKey.newValue === 'string' ? changes.apiKey.newValue.trim() : '';
    void verifyKey(key);
  }
});

// ---------------------------------------------------------------------------
// Classification: own key → Jev directly; no key → our server, under a free daily limit.
// ---------------------------------------------------------------------------

function call(body: JevRequest, apiKey: string, images: boolean): Promise<CallResult> {
  return limiter.run(() => callJevWithRetry(body, { apiKey, images, onThrottle: () => limiter.throttle() }));
}

/** One request covering every topic passed in; returns scores in the same order. */
async function fetchScores(topics: ActiveTopic[], item: Item, scanImages: boolean, apiKey: string): Promise<Scores[]> {
  let assets: JevImageAsset[] = [];
  if (scanImages && item.imageUrls.length && (item.media.hasPhoto || item.media.hasVideo)) {
    assets = await loadImageAssets(item.imageUrls);
  }
  return apiKey ? fetchDirect(topics.map((t) => t.preset), item, assets, apiKey) : fetchFromServer(topics, item, assets);
}

async function fetchDirect(presets: Preset[], item: Item, assets: JevImageAsset[], apiKey: string): Promise<Scores[]> {
  if (assets.length) {
    try {
      const { response } = await call(buildRequest(presets, item, assets), apiKey, true);
      return parseResponses(response, presets, true);
    } catch (err) {
      if (err instanceof JevError && err.reason === 'auth') throw err;
      // Image input is experimental: any other failure retries once as text only.
      console.debug('[nsa] image request failed, retrying text-only:', err instanceof Error ? err.message : err);
    }
  }

  const { response } = await call(buildRequest(presets, item), apiKey, false);
  return parseResponses(response, presets, false);
}

/** The server builds the Jev request from the labels; it answers scores keyed by preset id. */
async function fetchFromServer(topics: ActiveTopic[], item: Item, assets: JevImageAsset[]): Promise<Scores[]> {
  const { quota } = await state;
  // At the daily limit nothing is sent until it resets; posts stay blurred.
  if (quotaExhausted(quota)) throw new QuotaError(quota, quota.upgradeUrl);

  const post: ClassifierInput = {
    kind: item.kind,
    author: item.author,
    title: item.title,
    text: item.text,
    quoted: item.quoted,
    cardTitle: item.cardTitle,
    imageAlts: item.imageAlts,
  };
  const body: ServerClassifyRequest = { install: await install(), post, topics: topics.map((t) => t.label) };
  if (assets.length) body.images = assets;

  try {
    const { response } = await limiter.run(() => callServerWithRetry(SERVER_URL, body, { onThrottle: () => limiter.throttle() }));
    void noteQuota(response.quota, false);
    void syncPass(response.pass);
    return topics.map(({ preset }) => {
      const scores = response.scores[preset.id];
      if (!scores || typeof scores.spoiler !== 'number' || typeof scores.aboutTopic !== 'number') {
        throw new BadResponseError('Server response is missing a topic');
      }
      return scores;
    });
  } catch (err) {
    // Stored before answering, so the page sees the exhausted quota when its note asks for it.
    if (err instanceof QuotaError) await noteQuota(err.quota, true, err.upgradeUrl, err.fairUse).catch(() => undefined);
    throw err;
  }
}

/** Whole percent of the allowance used, as the popup shows it. */
const percent = (q: Pick<Quota, 'used' | 'limit'>) => (q.limit > 0 ? Math.min(100, Math.floor((q.used / q.limit) * 100)) : 0);

/**
 * Mirrors the server's quota into storage, where the popup, badge and content scripts read it.
 * Written only when something they show changes (exhausted, a new day, or the whole percent used),
 * not on every post.
 */
async function noteQuota(quota: Quota, exhausted: boolean, upgradeUrl?: string, fairUse = false): Promise<void> {
  const current = (await state).quota;
  if (
    current.exhausted === exhausted &&
    current.resetAt === quota.resetAt &&
    !!current.fairUse === fairUse &&
    current.limit === quota.limit &&
    percent(current) === percent(quota)
  ) {
    return;
  }
  const next: QuotaState = { ...quota, exhausted };
  if (upgradeUrl) next.upgradeUrl = upgradeUrl;
  if (fairUse) next.fairUse = true;
  state = state.then((s) => ({ ...s, quota: next }));
  await chrome.storage.local.set({ quota: next });
  if (exhausted) void chrome.alarms.create(QUOTA_ALARM, { when: quota.resetAt + 1000 });
}

const QUOTA_ALARM = 'quota-reset';
const PASS_ALARM = 'pass-end';

chrome.alarms.onAlarm.addListener((alarm) => {
  // At reset the stored state flips back, so the badge, popup and pages update without a new call.
  if (alarm.name === QUOTA_ALARM) {
    void readPublic(['quota']).then(({ quota }) => {
      if (!quota.exhausted) return chrome.storage.local.set({ quota: { ...quota, exhausted: false } });
    });
  }
  // When a pass runs out, confirm with the server and go back to the free plan.
  if (alarm.name === PASS_ALARM) void refreshPass();
});

// ---------------------------------------------------------------------------
// GTA 6 Pass. The server is the source of truth; storage mirrors it for the popup and badge.
// Buying opens the Gumroad checkout with this install's id, so the sale unlocks this browser
// directly; while the checkout tab is open the worker keeps asking the server until it does.
// ---------------------------------------------------------------------------

let installId: Promise<string> | undefined;
const install = () => (installId ??= readInstallId());

/** "Brave on macOS", shown in the pass's device list. Best effort; "Chrome" when unknown. */
function deviceLabel(): string {
  const data = (navigator as Navigator & { userAgentData?: { brands?: Array<{ brand: string }>; platform?: string } }).userAgentData;
  const brands = data?.brands?.map((b) => b.brand) ?? [];
  const named = brands.find((b) => /Brave|Edge|Opera|Vivaldi/.test(b))?.replace('Microsoft ', '');
  const browser = named ?? (brands.some((b) => b === 'Google Chrome') ? 'Chrome' : 'Chromium');
  return data?.platform ? `${browser} on ${data.platform}` : browser;
}

/** Mirrors the server's answer into storage. A newly active pass lifts the limit at once. */
async function applyPass(view: PassView | null): Promise<void> {
  const current = await state;
  const next: PassState | null = view && view.expiresAt > Date.now() ? { expiresAt: view.expiresAt, devices: view.devices } : null;
  const patch: Partial<LocalStore> = { pass: next };
  if (next && !current.pass) {
    patch.checkoutAt = 0;
    patch.passEnded = 0;
    // Clearing the limit makes every open page ask again about the posts it left blurred.
    if (current.quota.exhausted) patch.quota = { used: current.quota.used, limit: current.quota.limit, resetAt: current.quota.resetAt, exhausted: false };
  }
  if (next) void chrome.alarms.create(PASS_ALARM, { when: next.expiresAt + 1000 });
  if (!next && current.pass) {
    void chrome.alarms.clear(PASS_ALARM);
    // Ran out (not removed by hand): the popup says so once.
    if (current.pass.expiresAt <= Date.now() + 60_000) patch.passEnded = current.pass.expiresAt;
  }
  state = state.then((s) => ({ ...s, ...patch }));
  await chrome.storage.local.set(patch);
}

let refreshing: Promise<PassResponse> | null = null;

/** One status call at a time: a burst of classify answers asks once. */
function refreshPass(): Promise<PassResponse> {
  refreshing ??= (async () => {
    const res = await callPass(SERVER_URL, 'status', { install: await install() });
    if (res.ok) await applyPass(res.pass);
    return res;
  })().finally(() => (refreshing = null));
  return refreshing;
}

/** /v1/classify reports the pass on every answer; ask for the full picture only when it changes. */
async function syncPass(info: PassInfo | undefined): Promise<void> {
  const { pass } = await state;
  if (info ? pass?.expiresAt !== info.expiresAt : !!pass) await refreshPass();
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let watching = false;

/** Asks every 3 s while the checkout tab is open (up to 20 min), then a few times more after it closes. */
async function watchCheckout(tabId: number | undefined): Promise<void> {
  if (watching) return;
  watching = true;
  try {
    const until = Date.now() + 20 * 60_000;
    let after = 5;
    while (Date.now() < until && after > 0) {
      await sleep(3000);
      const res = await refreshPass();
      if (res.ok && res.pass) return;
      const open = tabId !== undefined && (await chrome.tabs.get(tabId).then(() => true, () => false));
      if (!open) after--;
    }
  } finally {
    watching = false;
  }
}

async function buyPass(): Promise<PassResponse> {
  const url = new URL(PASS_URL);
  url.searchParams.set('install', await install());
  url.searchParams.set('device', deviceLabel());
  url.searchParams.set('wanted', 'true');
  await chrome.storage.local.set({ checkoutAt: Date.now() });
  const tab = await chrome.tabs.create({ url: url.toString() });
  void watchCheckout(tab.id);
  return { ok: true, pass: null };
}

async function handlePass(msg: PassRequest): Promise<PassResponse> {
  switch (msg.action) {
    case 'buy':
      return buyPass();
    case 'status': {
      // Opening the popup soon after a checkout resumes the wait if the worker slept through it.
      const { checkoutAt } = await readPublic(['checkoutAt']);
      if (checkoutAt && Date.now() - checkoutAt < 30 * 60_000) void watchCheckout(undefined);
      return refreshPass();
    }
    case 'activate': {
      const res = await callPass(SERVER_URL, 'activate', { install: await install(), key: msg.key, label: deviceLabel() });
      if (res.ok) await applyPass(res.pass);
      return res;
    }
    case 'remove': {
      const res = await callPass(SERVER_URL, 'remove', { install: await install() });
      if (res.ok) await applyPass(null);
      return res;
    }
    case 'removeOther':
      return callPass(SERVER_URL, 'remove', { install: await install(), key: msg.key, device: msg.device });
  }
}

/**
 * Scores per muted topic. Cached per topic, so toggling a topic or adding a new one only asks Jev
 * about the topics it hasn't seen for this post, all in one request.
 */
async function getScores(topics: ActiveTopic[], item: Item, settings: Settings, apiKey: string): Promise<Scored[]> {
  const presets = topics.map((t) => t.preset);
  const keys = presets.map((p) => scoreKey(p, item.id, settings.scanImages));
  const cached = await Promise.all(keys.map((k) => cachedScores(k)));
  const found: Array<Scores | Promise<Scores> | undefined> = keys.map((k, i) => cached[i] ?? inflight.get(k));

  const missing = presets.map((_, i) => i).filter((i) => !found[i]);
  if (missing.length) {
    const batch = fetchScores(missing.map((i) => topics[i]!), item, settings.scanImages, apiKey);
    missing.forEach((i, j) => {
      const key = keys[i]!;
      const pending = batch.then((all) => {
        storeScores(key, all[j]!);
        return all[j]!;
      });
      inflight.set(key, pending);
      void pending.finally(() => inflight.delete(key)).catch(() => undefined);
      found[i] = pending;
    });
  }

  const scores = await Promise.all(found as Array<Scores | Promise<Scores>>);
  return presets.map((preset, i) => ({ preset, scores: scores[i]! }));
}

function failureReason(err: unknown): FailureReason {
  if (err instanceof JevError) return err.reason;
  if (err instanceof BadResponseError) return 'bad_response';
  return 'unknown';
}

async function classify(item: Item): Promise<ClassifyResponse> {
  await sessionReady;
  const revealed = reveals.has(item.id);
  const { settings, keyStatus } = await state;
  if (!isActive(settings, keyStatus, item.site)) {
    return { verdict: { kind: 'error', reason: 'inactive' }, revealed };
  }
  const apiKey = await readApiKey();

  const topics = activeTopics(settings.mutes);
  let verdict: Verdict;
  try {
    const scored = await getScores(topics, item, settings, apiKey);
    verdict = decideAll(scored, item.media, settings.sensitivity);
  } catch (err) {
    const reason = failureReason(err);
    if (reason === 'auth' && apiKey) void markRejected(apiKey);
    if (reason !== 'quota') console.warn(`[nsa] classify failed (${reason})`);
    verdict = { kind: 'error', reason };
  }

  if (verdict.kind === 'spoiler') void countHidden(item.id);
  return { verdict, revealed };
}

// ---------------------------------------------------------------------------
// Stats and reveals
// ---------------------------------------------------------------------------

async function countHidden(id: string): Promise<void> {
  const day = today();
  if (day !== countedDay) {
    countedDay = day;
    counted = new Set();
  }
  if (counted.has(id)) return;
  counted.add(id);
  void chrome.storage.session.set({ counted: { day, ids: capped(counted) } }).catch(() => undefined);

  // Serialised so concurrent verdicts don't lose increments.
  statsWrite = statsWrite.then(async () => {
    const { stats } = await readPublic(['stats']);
    await chrome.storage.local.set({ stats: { day, hidden: stats.hidden + 1 } });
  }).catch(() => undefined);
  await statsWrite;
}

let statsWrite: Promise<void> = Promise.resolve();

async function setReveal(id: string, revealed: boolean): Promise<void> {
  await sessionReady;
  if (revealed) reveals.add(id);
  else reveals.delete(id);
  await chrome.storage.session.set({ reveals: capped(reveals) });
}

// ---------------------------------------------------------------------------
// Key verification: a tiny real noul call whenever the key changes.
// ---------------------------------------------------------------------------

const PING: JevRequest = {
  model: 'jev-latest',
  state: { word: 'hello' },
  questions: {
    ping: {
      type: 'noul',
      instructions: 'Decide whether state.word is a greeting.',
      criteria: { true: 'It is a greeting such as hello or hi.', false: 'It is not a greeting.' },
    },
  },
};

async function setKeyStatusIfCurrent(key: string, status: KeyStatus): Promise<void> {
  if ((await readApiKey()) === key) await chrome.storage.local.set({ keyStatus: status });
}

async function markRejected(key: string): Promise<void> {
  await setKeyStatusIfCurrent(key, 'rejected');
}

async function verifyKey(key: string): Promise<void> {
  if (!key) {
    await chrome.storage.local.set({ keyStatus: 'unset' satisfies KeyStatus });
    return;
  }
  await setKeyStatusIfCurrent(key, 'checking');
  let status: KeyStatus;
  try {
    await callJevWithRetry(PING, { apiKey: key, retries: 1 });
    status = 'verified';
  } catch (err) {
    status = err instanceof JevError && err.reason === 'auth' ? 'rejected' : 'unreachable';
  }
  await setKeyStatusIfCurrent(key, status);
}

// ---------------------------------------------------------------------------
// Toolbar badge: a quiet dot when the extension is on but cannot classify new posts:
// an own key that was rejected (red), or, without a key, today's free limit reached (accent).
// ---------------------------------------------------------------------------

function refreshBadge({ settings, keyStatus, quota }: WorkerState): void {
  const on = anyEnabled(settings);
  const rejected = on && keyStatus === 'rejected';
  const limited = on && keyStatus === 'unset' && quotaExhausted(quota);
  void chrome.action.setBadgeText({ text: rejected || limited ? ' ' : '' });
  if (rejected || limited) void chrome.action.setBadgeBackgroundColor({ color: rejected ? '#eb5757' : '#7c83fd' });
}

async function init(): Promise<void> {
  const current = await state;
  const { keyStatus } = current;
  refreshBadge(current);
  // A verification interrupted by the worker going to sleep is resumed here.
  if (keyStatus === 'checking') void verifyKey(await readApiKey());
  void setGoodbye();
}

/**
 * The page Chrome opens after Veil is removed. It carries the install id so that browser's place
 * on a GTA 6 Pass is freed for another one.
 */
async function setGoodbye(): Promise<void> {
  await chrome.runtime.setUninstallURL(`${SERVER_URL}/goodbye?i=${await install()}`).catch(() => undefined);
}

// Top-level code runs on every worker start (install, browser start, wake-up).
void init();

// ---------------------------------------------------------------------------
// First run: the welcome page once on install (updates and dev reloads stay quiet), and a
// goodbye page on uninstall. Registered synchronously so the install event is never missed.
// ---------------------------------------------------------------------------

chrome.runtime.onInstalled.addListener(({ reason }) => {
  void setGoodbye();
  if (reason === chrome.runtime.OnInstalledReason.INSTALL) void welcome();
});

async function welcome(): Promise<void> {
  const { welcomedAt } = await readPublic(['welcomedAt']);
  if (welcomedAt) return;
  await chrome.storage.local.set({ welcomedAt: Date.now() });
  await chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') });
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

async function handle(msg: Message): Promise<ResponseFor<Message>> {
  switch (msg.type) {
    case 'classify':
      return classify(msg.item);
    case 'setReveal':
      await setReveal(msg.id, msg.revealed);
      return { ok: true };
    case 'pass':
      return handlePass(msg);
  }
}

chrome.runtime.onMessage.addListener((msg: Message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !msg || typeof msg !== 'object') return false;
  handle(msg).then(sendResponse, (err: unknown) => {
    console.warn('[nsa] message failed:', err instanceof Error ? err.message : err);
    sendResponse(undefined);
  });
  return true; // keep the channel open for the async response
});
