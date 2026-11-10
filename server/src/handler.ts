// POST /v1/classify: validation → limits → buildRequest → Jev → parseResponses → scores + quota.
//
// A pure function of (request, deps), so tests run it with in-memory counters and a stubbed Jev.
// Request building lives here, not in the extension, so a leaked install id cannot run arbitrary
// prompts on our key; the prompts themselves are the extension's (src/classifier.ts, src/presets).
//
// Privacy: logs hold counts, status codes and latency only. Never post text, topics or images.

import { buildRequest, parseResponses } from '../../src/classifier';
import { JevError, JEV_ENDPOINT, callJevWithRetry } from '../../src/jev';
import { presetForLabel } from '../../src/presets';
import type { ClassifierInput, JevImageAsset, JevRequest, JevResponse, Preset, Quota, ServerClassifyResponse, ServerError } from '../../src/types';
import { nextUtcMidnight, utcDay, type Counter, type FirstSeen, type InstallCounter } from './counter';
import { goodbyeHtml } from './goodbye';
import { legalHtmlResponse } from './legal';
import { refundsHtml, termsHtml } from './terms';
import { isInstallId, sha256, type LicenceStore } from './pass';
import { passEndpoint, ping, release, type PassDeps } from './passRoutes';
import { privacyHtml } from './privacy';
import { download, indexPage, subscribe, type AssetFetcher, type SignupStore } from './site';
import { MAX_BODY_BYTES, ValidationError, validate } from './validate';

export interface Config {
  apiKey: string;
  jevEndpoint: string;
  installDailyTokens: number;
  globalDailyUsd: number;
  /** All-time Jev spend ceiling in USD across every install. 0 = no all-time ceiling. */
  totalUsdCap: number;
  pricePerMTok: number;
  maxTopics: number;
  upgradeUrl: string;
  /** Shown on the privacy policy, goodbye and landing pages. */
  contactEmail: string;
  /** Chrome Web Store listing. Empty: the landing page offers the zip download instead. */
  storeUrl: string;
  /** New installs per IP per UTC day that get the full free allowance on their first day. 0 = no limit. */
  newInstallsPerIp: number;
  /** Share of the free allowance for an install's first day once its IP is past that. */
  newInstallFraction: number;
  /** GTA 6 Pass. An empty product id turns the pass endpoints off. */
  pass: { productId: string; days: number; maxDevices: number; maxRemovals: number; dailyTokens: number; verifyUrl?: string };
}

export interface Deps {
  config: Config;
  /** `total` is an all-time counter (never resets); absent means no all-time ceiling is enforced. */
  counters: {
    install(id: string): InstallCounter;
    global(): Counter;
    total?(): Counter;
    /** New installs seen per IP per day, by a hash of the IP. Absent: no per-IP limit. */
    newInstalls?(ipHash: string): Counter;
  };
  /** GTA 6 Pass licences by sha256(key). Absent: the pass endpoints answer 503. */
  licences?: (hash: string) => LicenceStore;
  /** For calls to Gumroad; the global fetch when absent. */
  fetch?: typeof fetch;
  /** Static site files (the ASSETS binding); serves GET /. */
  assets?: AssetFetcher;
  /** The notification list (the SIGNUPS KV binding). Absent: POST /v1/subscribe answers 503. */
  signups?: SignupStore;
  /** Per-IP burst check; resolves false when over the limit. Absent (local dev) means no limit. */
  rateLimit?: (key: string) => Promise<boolean>;
  /** Lets work finish after the response (Cloudflare's ctx.waitUntil). Awaited inline when absent. */
  waitUntil?: (p: Promise<unknown>) => void;
  now?: () => number;
  log?: (entry: LogEntry) => void;
}

/** Counts, status and latency only. */
export type LogEntry = Record<string, string | number | boolean>;

/** Used only if Jev's response has no `usage`. Measured: ~1,000 tokens per text post, +~220 per extra topic, +~670 for the first 480×360 image (incl. the image question), +~480 per further image. */
const ESTIMATE = { base: 1000, perTopic: 220, perImage: 700 } as const;

const num = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return v !== undefined && v.trim() !== '' && Number.isFinite(n) && n >= 0 ? n : fallback;
};

export interface Env {
  TYPESAFE_API_KEY?: string;
  JEV_ENDPOINT?: string;
  INSTALL_DAILY_TOKENS?: string;
  GLOBAL_DAILY_USD?: string;
  TOTAL_USD_CAP?: string;
  PRICE_PER_MTOK?: string;
  MAX_TOPICS?: string;
  UPGRADE_URL?: string;
  CONTACT_EMAIL?: string;
  STORE_URL?: string;
  NEW_INSTALLS_PER_IP?: string;
  NEW_INSTALL_FRACTION?: string;
  GUMROAD_PRODUCT_ID?: string;
  PASS_DAYS?: string;
  PASS_MAX_DEVICES?: string;
  PASS_MAX_REMOVALS?: string;
  PASS_DAILY_TOKENS?: string;
  /** Local testing only: a stand-in for Gumroad's license API. */
  GUMROAD_VERIFY_URL?: string;
}

export function configFromEnv(env: Env): Config {
  return {
    apiKey: env.TYPESAFE_API_KEY?.trim() ?? '',
    jevEndpoint: env.JEV_ENDPOINT?.trim() || JEV_ENDPOINT,
    installDailyTokens: num(env.INSTALL_DAILY_TOKENS, 1_100_000),
    globalDailyUsd: num(env.GLOBAL_DAILY_USD, 50),
    totalUsdCap: num(env.TOTAL_USD_CAP, 0),
    pricePerMTok: num(env.PRICE_PER_MTOK, 0.042),
    maxTopics: Math.max(1, Math.floor(num(env.MAX_TOPICS, 6))),
    upgradeUrl: env.UPGRADE_URL?.trim() ?? '',
    contactEmail: env.CONTACT_EMAIL?.trim() ?? '',
    storeUrl: env.STORE_URL?.trim() ?? '',
    newInstallsPerIp: Math.floor(num(env.NEW_INSTALLS_PER_IP, 10)),
    newInstallFraction: Math.min(1, num(env.NEW_INSTALL_FRACTION, 0.1)),
    pass: {
      productId: env.GUMROAD_PRODUCT_ID?.trim() ?? '',
      days: num(env.PASS_DAYS, 14),
      maxDevices: Math.max(1, Math.floor(num(env.PASS_MAX_DEVICES, 3))),
      maxRemovals: Math.floor(num(env.PASS_MAX_REMOVALS, 3)),
      dailyTokens: num(env.PASS_DAILY_TOKENS, 10_000_000),
      ...(env.GUMROAD_VERIFY_URL?.trim() ? { verifyUrl: env.GUMROAD_VERIFY_URL.trim() } : {}),
    },
  };
}

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

function cors(request: Request): Record<string, string> {
  const origin = request.headers.get('Origin') ?? '';
  // Requests come from the extension's service worker with host permission, so CORS rarely
  // applies; when it does, only extension origins are allowed.
  return origin.startsWith('chrome-extension://') ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {};
}

function json(request: Request, body: ServerClassifyResponse | ServerError | { ok: true } | object, status = 200): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...cors(request) } });
}

// ---------------------------------------------------------------------------
// Jev
// ---------------------------------------------------------------------------

interface JevOutcome {
  response: JevResponse;
  askedImages: boolean;
  fellBack: boolean;
}

async function askJev(config: Config, presets: Preset[], post: ClassifierInput, images: JevImageAsset[]): Promise<JevOutcome> {
  const call = (req: JevRequest, withImages: boolean) =>
    callJevWithRetry(req, { apiKey: config.apiKey, endpoint: config.jevEndpoint, images: withImages });

  if (images.length) {
    try {
      const { response } = await call(buildRequest(presets, post, images), true);
      return { response, askedImages: true, fellBack: false };
    } catch (err) {
      if (err instanceof JevError && err.reason === 'auth') throw err;
      // Image input is experimental: any other failure retries once as text only, like the extension.
    }
  }
  const { response } = await call(buildRequest(presets, post), false);
  return { response, askedImages: false, fellBack: images.length > 0 };
}

function tokensUsed(res: JevResponse, topics: number, images: number): number {
  const reported = res.usage?.input_tokens;
  if (typeof reported === 'number' && Number.isFinite(reported) && reported >= 0) return reported;
  return ESTIMATE.base + ESTIMATE.perTopic * (topics - 1) + ESTIMATE.perImage * images;
}

// ---------------------------------------------------------------------------
// Global spend, cached per isolate
// ---------------------------------------------------------------------------

/** How long one isolate trusts its last read of the global counter. Overshoot is bounded by a few seconds of traffic. */
export const GLOBAL_CACHE_MS = 10_000;

/** The all-time counter reuses the daily counter with a fixed "day" that never changes. */
export const ALL_TIME = 'all-time';

const globalCache = { day: '', tokens: 0, total: 0, readAt: -Infinity };

/** Test hook: forget the cached global read. */
export function resetGlobalCache(): void {
  globalCache.day = '';
  globalCache.tokens = 0;
  globalCache.total = 0;
  globalCache.readAt = -Infinity;
}

/** Today's and all-time spend in USD, from a per-isolate cache refreshed every GLOBAL_CACHE_MS. */
async function globalSpendUsd(
  counter: Counter,
  totalCounter: Counter | undefined,
  day: string,
  now: number,
  config: Config,
): Promise<{ today: number; total: number }> {
  if (globalCache.day !== day || now - globalCache.readAt >= GLOBAL_CACHE_MS) {
    const [today, total] = await Promise.all([counter.used(day), totalCounter ? totalCounter.used(ALL_TIME) : Promise.resolve(0)]);
    globalCache.tokens = today;
    globalCache.total = total;
    globalCache.day = day;
    globalCache.readAt = now;
  }
  const usd = (t: number) => (t * config.pricePerMTok) / 1_000_000;
  return { today: usd(globalCache.tokens), total: usd(globalCache.total) };
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

export async function handle(request: Request, deps: Deps): Promise<Response> {
  const started = Date.now();
  const log = deps.log ?? ((entry: LogEntry) => console.log(JSON.stringify(entry)));
  const entry: LogEntry = {};
  const done = (res: Response) => {
    log({ status: res.status, ms: Date.now() - started, ...entry });
    return res;
  };

  try {
    return done(await route(request, deps, entry));
  } catch (err) {
    entry.error = err instanceof Error ? err.name : 'unknown';
    return done(json(request, { error: 'internal' }, 500));
  }
}

async function route(request: Request, deps: Deps, entry: LogEntry): Promise<Response> {
  const url = new URL(request.url);

  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        ...cors(request),
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '86400',
      },
    });
  }
  const read = request.method === 'GET' || request.method === 'HEAD';
  if (read && url.pathname === '/') return indexPage(request, deps.assets, deps.config.storeUrl, deps.config.contactEmail);
  if (read && url.pathname === '/download') return download(request, deps.config.storeUrl);
  if (url.pathname === '/v1/subscribe') {
    return subscribe(request, { signups: deps.signups, rateLimit: deps.rateLimit, now: (deps.now ?? Date.now)() }, entry);
  }
  if (request.method === 'GET' && url.pathname === '/health') return json(request, { ok: true });
  if (request.method === 'GET' && (url.pathname === '/privacy' || url.pathname === '/privacy/')) {
    return new Response(privacyHtml(deps.config.contactEmail), {
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
    });
  }
  if (request.method === 'GET' && (url.pathname === '/terms' || url.pathname === '/terms/')) return legalHtmlResponse(termsHtml(deps.config.contactEmail));
  if (request.method === 'GET' && (url.pathname === '/refunds' || url.pathname === '/refunds/')) return legalHtmlResponse(refundsHtml(deps.config.contactEmail));
  if (request.method === 'GET' && (url.pathname === '/goodbye' || url.pathname === '/goodbye/')) {
    // The uninstall page carries the install id so its GTA 6 Pass slot is freed for another device.
    const install = url.searchParams.get('i');
    const passDeps = passDepsFor(deps);
    if (install && isInstallId(install) && passDeps) {
      entry.goodbye = 'release';
      const work = release(passDeps, install.toLowerCase()).catch(() => undefined);
      if (deps.waitUntil) deps.waitUntil(work);
      else await work;
    }
    return new Response(goodbyeHtml(deps.config.contactEmail), {
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': install ? 'no-store' : 'public, max-age=3600' },
    });
  }
  const passAction = /^\/v1\/pass\/(status|activate|remove)$/.exec(url.pathname)?.[1];
  if (passAction || url.pathname === '/v1/gumroad/ping') {
    if (request.method !== 'POST') return json(request, { error: 'bad_request', detail: 'use POST' }, 405);
    const passDeps = passDepsFor(deps);
    if (!passDeps) return json(request, { error: 'unavailable' }, 503);
    if (!passAction) {
      const { handled } = await ping(request, passDeps);
      entry.ping = handled;
      return json(request, { ok: true });
    }
    if (deps.rateLimit) {
      let allowed = true;
      try {
        allowed = await deps.rateLimit(`pass:${request.headers.get('CF-Connecting-IP') ?? 'unknown'}`);
      } catch {
        entry.ratelimit = 'error';
      }
      if (!allowed) return json(request, { error: 'rate_limited' }, 429);
    }
    const outcome = await passEndpoint(passAction, request, passDeps);
    entry.pass = passAction;
    if ('error' in outcome.body) entry.passError = outcome.body.error;
    return json(request, outcome.body, outcome.status);
  }
  if (url.pathname !== '/v1/classify') return json(request, { error: 'not_found' }, 404);
  if (request.method !== 'POST') return json(request, { error: 'bad_request', detail: 'use POST' }, 405);

  return classify(request, deps, entry);
}

/**
 * First request from an install: counts it against its IP's new installs for today. Installs with
 * usage or a pass from before this existed are registered as known, without counting.
 */
async function registerInstall(request: Request, deps: Deps, install: InstallCounter, known: boolean, day: string, entry: LogEntry): Promise<FirstSeen> {
  const ip = request.headers.get('CF-Connecting-IP');
  const limit = deps.config.newInstallsPerIp;
  let reduced = false;
  if (!known && ip && limit > 0 && deps.counters.newInstalls) {
    try {
      const seen = await deps.counters.newInstalls(await sha256(`ip:${ip}`)).add(day, 1);
      reduced = seen > limit;
    } catch {
      entry.newInstalls = 'error'; // never block on this
    }
  }
  return install.register({ day: known ? 'before' : day, reduced });
}

function passDepsFor(deps: Deps): PassDeps | null {
  if (!deps.licences || !deps.config.pass.productId) return null;
  const wait = deps.waitUntil;
  return {
    config: deps.config.pass,
    installs: (id) => deps.counters.install(id),
    licences: deps.licences,
    fetch: deps.fetch ?? fetch,
    now: (deps.now ?? Date.now)(),
    waitUntil: (p) => (wait ? wait(p) : void p),
  };
}

async function classify(request: Request, deps: Deps, entry: LogEntry): Promise<Response> {
  const { config, counters } = deps;
  const now = (deps.now ?? Date.now)();
  const day = utcDay(now);
  const resetAt = nextUtcMidnight(now);

  // Per-IP burst limit. A missing or failing limiter never blocks a request.
  if (deps.rateLimit) {
    const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
    let allowed = true;
    try {
      allowed = await deps.rateLimit(ip);
    } catch {
      entry.ratelimit = 'error';
    }
    if (!allowed) return json(request, { error: 'rate_limited' }, 429);
  }

  // Shape.
  const declared = Number(request.headers.get('Content-Length') ?? '0');
  if (declared > MAX_BODY_BYTES) return json(request, { error: 'bad_request', detail: 'body too large' }, 413);
  const raw = await request.arrayBuffer();
  if (raw.byteLength > MAX_BODY_BYTES) return json(request, { error: 'bad_request', detail: 'body too large' }, 413);
  let req;
  try {
    req = validate(JSON.parse(new TextDecoder().decode(raw)), config.maxTopics);
  } catch (err) {
    const detail = err instanceof ValidationError ? err.message : 'body must be JSON';
    return json(request, { error: 'bad_request', detail }, 400);
  }

  // Presets by id; equivalent wordings collapse into one question set.
  const presets = [...new Map(req.topics.map((label) => presetForLabel(label)).map((p) => [p.id, p])).values()];
  const images = req.images ?? [];
  entry.topics = presets.length;
  entry.images = images.length;

  // Allowance first (reject if already over), then the global ceiling.
  // Only the caller's own counter is read per request; the global spend comes from a short-lived
  // cache (see globalSpendUsd), so every request doesn't queue behind one shared counter.
  const install = counters.install(req.install);
  const globalCounter = counters.global();
  const totalCounter = config.totalUsdCap > 0 ? counters.total?.() : undefined;
  const [status, spent] = await Promise.all([install.status(day), globalSpendUsd(globalCounter, totalCounter, day, now, config)]);
  const { used, pass } = status;
  const first = status.first ?? (await registerInstall(request, deps, install, status.known, day, entry));
  // A GTA 6 Pass swaps the free allowance for a much larger fair-use one and skips the free spend
  // ceilings, which exist to bound what free users cost.
  const paid = pass && pass.expiresAt > now ? { expiresAt: pass.expiresAt } : null;
  // Reinstalling creates a new install id, so an IP past its new-install quota gets only a taste
  // of the free allowance on that install's first day. Installs from earlier days are untouched.
  const reduced = !paid && first.reduced && first.day === day;
  if (reduced) entry.reduced = true;
  const limit = paid ? config.pass.dailyTokens : reduced ? Math.floor(config.installDailyTokens * config.newInstallFraction) : config.installDailyTokens;
  if (paid) entry.paid = true;
  const quota = (u: number): Quota => ({ used: u, limit, resetAt });
  if (used >= limit) {
    entry.limit = paid ? 'pass' : 'install';
    const body: ServerError = { error: 'daily_limit', quota: quota(used) };
    if (paid) body.pass = paid;
    else if (config.upgradeUrl) body.upgradeUrl = config.upgradeUrl;
    return json(request, body, 429);
  }
  if (!paid && spent.today >= config.globalDailyUsd) {
    entry.limit = 'global';
    return json(request, { error: 'busy' }, 503);
  }
  if (!paid && totalCounter && spent.total >= config.totalUsdCap) {
    entry.limit = 'total';
    return json(request, { error: 'busy' }, 503);
  }
  if (!config.apiKey) {
    entry.error = 'no_key';
    return json(request, { error: 'upstream', reason: 'auth' }, 502);
  }

  // Jev.
  let outcome: JevOutcome;
  const jevStarted = Date.now();
  try {
    outcome = await askJev(config, presets, req.post, images);
  } catch (err) {
    const reason = err instanceof JevError ? err.reason : 'unknown';
    entry.jev = reason;
    if (err instanceof JevError && err.status) entry.jevStatus = err.status;
    return json(request, { error: 'upstream', reason }, 502);
  }
  entry.jevMs = Date.now() - jevStarted;
  if (outcome.fellBack) entry.fallback = true;

  let scoreList;
  try {
    scoreList = parseResponses(outcome.response, presets, outcome.askedImages);
  } catch {
    entry.jev = 'bad_response';
    return json(request, { error: 'upstream', reason: 'bad_response' }, 502);
  }

  // Meter what Jev actually reported.
  const tokens = tokensUsed(outcome.response, presets.length, outcome.askedImages ? images.length : 0);
  entry.tokens = tokens;
  // Counters are updated after the response is sent; the quota returned is computed locally.
  // Paid usage stays out of the free spend counters, so it never pushes free users into "busy".
  const writes = Promise.all([
    install.add(day, tokens),
    paid ? Promise.resolve(0) : globalCounter.add(day, tokens),
    !paid && totalCounter ? totalCounter.add(ALL_TIME, tokens) : Promise.resolve(0),
  ]).catch(() => undefined);
  if (deps.waitUntil) deps.waitUntil(writes);
  else await writes;
  if (!paid) {
    globalCache.tokens += tokens;
    globalCache.total += tokens;
  }

  const scores = Object.fromEntries(presets.map((p, i) => [p.id, scoreList[i]!]));
  const body: ServerClassifyResponse = { scores, quota: quota(used + tokens), images: outcome.askedImages };
  if (paid) body.pass = paid;
  return json(request, body);
}
