// Service worker: owns the API key, talks to Jev, caches scores, counts hidden tweets.
// MV3 workers sleep and restart at will, so all state is either cheap to lose or mirrored
// to chrome.storage.session.

import { BadResponseError, buildRequest, decideAll, parseResponses, type Scored } from './classifier';
import { loadImageAssets } from './images';
import { JevError, callJevWithRetry, type CallResult } from './jev';
import { activePresets } from './presets';
import { anyEnabled, isActive, readApiKey, readPublic, today } from './storage';
import type {
  ClassifyResponse,
  FailureReason,
  JevImageAsset,
  JevRequest,
  KeyStatus,
  LocalStore,
  Message,
  Preset,
  ResponseFor,
  Scores,
  Settings,
  TweetFields,
  Verdict,
} from './types';

// ---------------------------------------------------------------------------
// Concurrency: at most 6 requests in flight, halved on 429/529, regrown slowly.
// LIFO so the tweets the user just scrolled to are served first.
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

let state: Promise<Pick<LocalStore, 'settings' | 'keyStatus'>> = readPublic(['settings', 'keyStatus']);

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.settings || changes.keyStatus) {
    state = readPublic(['settings', 'keyStatus']);
    void state.then(({ settings, keyStatus }) => refreshBadge(settings, keyStatus));
  }
  if (changes.apiKey) {
    const key = typeof changes.apiKey.newValue === 'string' ? changes.apiKey.newValue.trim() : '';
    void verifyKey(key);
  }
});

// ---------------------------------------------------------------------------
// Jev calls
// ---------------------------------------------------------------------------

function call(body: JevRequest, apiKey: string, images: boolean): Promise<CallResult> {
  return limiter.run(() => callJevWithRetry(body, { apiKey, images, onThrottle: () => limiter.throttle() }));
}

/** One Jev request covering every preset passed in; returns scores in the same order. */
async function fetchScores(presets: Preset[], tweet: TweetFields, scanImages: boolean, apiKey: string): Promise<Scores[]> {
  let assets: JevImageAsset[] = [];
  if (scanImages && tweet.imageUrls.length && (tweet.media.hasPhoto || tweet.media.hasVideo)) {
    assets = await loadImageAssets(tweet.imageUrls);
  }

  if (assets.length) {
    try {
      const { response } = await call(buildRequest(presets, tweet, assets), apiKey, true);
      return parseResponses(response, presets, true);
    } catch (err) {
      if (err instanceof JevError && err.reason === 'auth') throw err;
      // Image input is experimental: any other failure retries once as text only.
      console.debug('[nsa] image request failed, retrying text-only:', err instanceof Error ? err.message : err);
    }
  }

  const { response } = await call(buildRequest(presets, tweet), apiKey, false);
  return parseResponses(response, presets, false);
}

/**
 * Scores per muted item. Cached per item, so toggling an item or adding a new one only asks Jev
 * about the items it hasn't seen for this tweet, all in one request.
 */
async function getScores(presets: Preset[], tweet: TweetFields, settings: Settings, apiKey: string): Promise<Scored[]> {
  const keys = presets.map((p) => scoreKey(p, tweet.id, settings.scanImages));
  const cached = await Promise.all(keys.map((k) => cachedScores(k)));
  const found: Array<Scores | Promise<Scores> | undefined> = keys.map((k, i) => cached[i] ?? inflight.get(k));

  const missing = presets.map((_, i) => i).filter((i) => !found[i]);
  if (missing.length) {
    const batch = fetchScores(missing.map((i) => presets[i]!), tweet, settings.scanImages, apiKey);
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

async function classify(tweet: TweetFields): Promise<ClassifyResponse> {
  await sessionReady;
  const revealed = reveals.has(tweet.id);
  const { settings, keyStatus } = await state;
  const apiKey = await readApiKey();
  if (!isActive(settings, keyStatus) || !apiKey) {
    return { verdict: { kind: 'error', reason: 'inactive' }, revealed };
  }

  const presets = activePresets(settings.mutes);
  let verdict: Verdict;
  try {
    const scored = await getScores(presets, tweet, settings, apiKey);
    verdict = decideAll(scored, tweet.media, settings.sensitivity);
  } catch (err) {
    const reason = failureReason(err);
    if (reason === 'auth') void markRejected(apiKey);
    console.warn(`[nsa] classify failed (${reason})`);
    verdict = { kind: 'error', reason };
  }

  if (verdict.kind === 'spoiler') void countHidden(tweet.id);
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
// Toolbar badge: a quiet dot when the extension is on but has no usable key.
// ---------------------------------------------------------------------------

function refreshBadge(settings: Settings, keyStatus: KeyStatus): void {
  const needsKey = anyEnabled(settings) && (keyStatus === 'unset' || keyStatus === 'rejected');
  void chrome.action.setBadgeText({ text: needsKey ? ' ' : '' });
  if (needsKey) void chrome.action.setBadgeBackgroundColor({ color: keyStatus === 'rejected' ? '#eb5757' : '#7c83fd' });
}

async function init(): Promise<void> {
  const { settings, keyStatus } = await state;
  refreshBadge(settings, keyStatus);
  // A verification interrupted by the worker going to sleep is resumed here.
  if (keyStatus === 'checking') void verifyKey(await readApiKey());
}

// Top-level code runs on every worker start (install, browser start, wake-up).
void init();

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

async function handle(msg: Message): Promise<ResponseFor<Message>> {
  switch (msg.type) {
    case 'classify':
      return classify(msg.tweet);
    case 'setReveal':
      await setReveal(msg.id, msg.revealed);
      return { ok: true };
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
