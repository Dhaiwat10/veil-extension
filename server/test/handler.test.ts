import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryCounter, nextUtcMidnight, utcDay, bump, usedOn } from '../src/counter';
import { handle, configFromEnv, resetGlobalCache, type Config, type Deps, type LogEntry } from '../src/handler';
import { MAX_IMAGE_BYTES } from '../src/validate';
import type { JevRequest } from '../../src/types';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const ENDPOINT = 'https://jev.test/v1/systemone';
const INSTALL = '6f1c2a1e-1111-4222-8333-944455556666';
const SECRET_TEXT = 'they killed Lucia in the last mission';
const NOON = Date.UTC(2026, 10, 20, 12, 0, 0);

interface JevCall {
  body: JevRequest;
  images: boolean;
}

/** Stub Jev: answers every question with `noul`, reports `tokens` input tokens. */
function stubJev(opts: { noul?: number; tokens?: number | null; status?: (call: JevCall) => number } = {}) {
  const calls: JevCall[] = [];
  const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    expect(String(url)).toBe(ENDPOINT);
    const headers = new Headers(init?.headers);
    expect(headers.get('Authorization')).toBe('Bearer test-key');
    const call: JevCall = { body: JSON.parse(String(init?.body)) as JevRequest, images: headers.get('TypeSafe-Danger-Zone-Images') === 'true' };
    calls.push(call);
    const status = opts.status?.(call) ?? 200;
    if (status !== 200) return new Response('nope', { status });
    const answers = Object.fromEntries(Object.keys(call.body.questions).map((id) => [id, { type: 'noul', noul: opts.noul ?? 0.9 }]));
    const usage = opts.tokens === null ? undefined : { input_tokens: opts.tokens ?? 1000, output_tokens: 4 };
    return Response.json({ model: 'jev-latest', answers, ...(usage ? { usage } : {}) });
  });
  vi.stubGlobal('fetch', fetchMock);
  return calls;
}

function setup(overrides: Partial<Config> = {}, extra: Partial<Deps> = {}) {
  const installs = new Map<string, MemoryCounter>();
  const global = new MemoryCounter();
  const total = new MemoryCounter();
  const logs: LogEntry[] = [];
  let now = NOON;
  const deps: Deps = {
    config: {
      apiKey: 'test-key',
      jevEndpoint: ENDPOINT,
      installDailyTokens: 10_000,
      globalDailyUsd: 50,
      totalUsdCap: 0,
      pricePerMTok: 0.042,
      maxTopics: 6,
      upgradeUrl: 'https://example.test/upgrade',
      contactEmail: 'privacy@example.test',
      storeUrl: '',
      newInstallsPerIp: 0,
      newInstallFraction: 0.1,
      pass: { productId: '', days: 14, maxDevices: 3, maxRemovals: 3, dailyTokens: 100_000 },
      ...overrides,
    },
    counters: {
      install: (id) => {
        if (!installs.has(id)) installs.set(id, new MemoryCounter());
        return installs.get(id)!;
      },
      global: () => global,
      total: () => total,
    },
    now: () => now,
    log: (e) => logs.push(e),
    ...extra,
  };
  return {
    deps,
    logs,
    global,
    total,
    install: () => deps.counters.install(INSTALL),
    setNow: (t: number) => (now = t),
  };
}

const jpeg = (bytes: number) => btoa('x'.repeat(bytes));

function body(patch: Record<string, unknown> = {}) {
  return {
    install: INSTALL,
    post: { kind: 'tweet', author: '@a', title: '', text: SECRET_TEXT, quoted: '', cardTitle: '', imageAlts: [] },
    topics: ['GTA 6 spoilers'],
    ...patch,
  };
}

function post(payload: unknown, headers: Record<string, string> = {}): Request {
  return new Request('https://server.test/v1/classify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
  });
}

async function send(deps: Deps, payload: unknown, headers?: Record<string, string>) {
  const res = await handle(post(payload, headers), deps);
  return { status: res.status, json: (await res.json()) as Record<string, any>, headers: res.headers };
}

beforeEach(() => {
  vi.unstubAllGlobals();
  resetGlobalCache();
});
afterEach(() => vi.unstubAllGlobals());

// ---------------------------------------------------------------------------

describe('happy path', () => {
  it('returns scores keyed by preset id and the quota', async () => {
    const calls = stubJev({ noul: 0.8, tokens: 1234 });
    const { deps } = setup();
    const { status, json } = await send(deps, body({ topics: ['GTA 6 spoilers', 'AI'] }));
    expect(status).toBe(200);
    expect(json.scores).toEqual({
      'spoilers:gta 6': { aboutTopic: 0.8, spoiler: 0.8 },
      'topic:ai': { aboutTopic: 0.8, spoiler: 0.8 },
    });
    expect(json.quota).toEqual({ used: 1234, limit: 10_000, resetAt: Date.UTC(2026, 10, 21) });
    expect(json.images).toBe(false);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.images).toBe(false);
    expect(calls[0]!.body.state).toMatchObject({ topics: { m0: 'GTA 6', m1: 'AI' } });
  });

  it('collapses equivalent wordings into one preset', async () => {
    const calls = stubJev();
    const { deps } = setup();
    const { json } = await send(deps, body({ topics: ['GTA 6 spoilers', 'spoilers for GTA 6'] }));
    expect(Object.keys(json.scores)).toEqual(['spoilers:gta 6']);
    expect(Object.keys(calls[0]!.body.questions)).toEqual(['m0_spoiler', 'm0_about_topic']);
  });

  it('defaults missing optional post fields', async () => {
    stubJev();
    const { deps } = setup();
    const { status } = await send(deps, body({ post: { kind: 'video', title: 'GTA 6 ending explained' } }));
    expect(status).toBe(200);
  });

  it('estimates tokens when Jev reports no usage', async () => {
    stubJev({ tokens: null });
    const { deps } = setup();
    const { json } = await send(deps, body({ topics: ['a', 'b'] }));
    expect(json.quota.used).toBe(1220);
  });
});

// ---------------------------------------------------------------------------

describe('validation', () => {
  const cases: Array<[string, unknown]> = [
    ['non-object body', [1, 2]],
    ['install not a UUID', body({ install: 'abc' })],
    ['missing install', body({ install: undefined })],
    ['no topics', body({ topics: [] })],
    ['too many topics', body({ topics: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] })],
    ['topic too long', body({ topics: ['x'.repeat(61)] })],
    ['blank topic', body({ topics: ['  '] })],
    ['non-string topic', body({ topics: [42] })],
    ['missing post', body({ post: undefined })],
    ['bad post kind', body({ post: { kind: 'essay', text: 'x' } })],
    ['non-string post field', body({ post: { kind: 'tweet', text: 42 } })],
    ['non-string alt', body({ post: { kind: 'tweet', text: 'x', imageAlts: [1] } })],
    ['too many images', body({ images: [1, 2, 3].map(() => ({ type: 'image', format: 'jpg', data_base64: jpeg(30) })) })],
    ['bad image format', body({ images: [{ type: 'image', format: 'gif', data_base64: jpeg(30) }] })],
    ['bad base64', body({ images: [{ type: 'image', format: 'jpg', data_base64: 'not base64!' }] })],
    ['image too large', body({ images: [{ type: 'image', format: 'png', data_base64: jpeg(MAX_IMAGE_BYTES + 3) }] })],
    ['images not an array', body({ images: 'x' })],
  ];

  it.each(cases)('rejects %s with 400', async (_name, payload) => {
    const calls = stubJev();
    const { deps } = setup();
    const { status, json } = await send(deps, payload);
    expect(status).toBe(400);
    expect(json.error).toBe('bad_request');
    expect(calls).toHaveLength(0);
  });

  it('rejects invalid JSON', async () => {
    stubJev();
    const { deps } = setup();
    const { status, json } = await send(deps, '{nope');
    expect(status).toBe(400);
    expect(json.detail).toBe('body must be JSON');
  });

  it('rejects a body over 1.5 MB', async () => {
    const calls = stubJev();
    const { deps } = setup();
    const big = body({ post: { kind: 'tweet', text: 'x'.repeat(1.6 * 1024 * 1024) } });
    expect((await send(deps, big)).status).toBe(413);
    expect(calls).toHaveLength(0);
  });

  it('accepts an image right at 600 KB', async () => {
    stubJev();
    const { deps } = setup();
    const { status } = await send(deps, body({ images: [{ type: 'image', format: 'jpg', data_base64: jpeg(MAX_IMAGE_BYTES) }] }));
    expect(status).toBe(200);
  });

  it('honours MAX_TOPICS', async () => {
    stubJev();
    const { deps } = setup({ maxTopics: 2 });
    expect((await send(deps, body({ topics: ['a', 'b', 'c'] }))).status).toBe(400);
  });
});

// ---------------------------------------------------------------------------

describe('per-install daily allowance', () => {
  it('lets the request that crosses the line through, then answers 429 daily_limit with the quota', async () => {
    const calls = stubJev({ tokens: 6000 });
    const { deps } = setup();
    expect((await send(deps, body())).json.quota.used).toBe(6000);
    expect((await send(deps, body())).json.quota.used).toBe(12_000);
    const third = await send(deps, body());
    expect(third.status).toBe(429);
    expect(third.json).toEqual({
      error: 'daily_limit',
      quota: { used: 12_000, limit: 10_000, resetAt: Date.UTC(2026, 10, 21) },
      upgradeUrl: 'https://example.test/upgrade',
    });
    expect(calls).toHaveLength(2); // checked before calling Jev
  });

  it('is per install', async () => {
    stubJev({ tokens: 20_000 });
    const { deps } = setup();
    await send(deps, body());
    expect((await send(deps, body())).status).toBe(429);
    expect((await send(deps, body({ install: '6f1c2a1e-1111-4222-8333-000000000000' }))).status).toBe(200);
  });

  it('treats the install id case-insensitively', async () => {
    stubJev({ tokens: 20_000 });
    const { deps } = setup();
    await send(deps, body());
    expect((await send(deps, body({ install: INSTALL.toUpperCase() }))).status).toBe(429);
  });

  it('resets at 00:00 UTC', async () => {
    stubJev({ tokens: 20_000 });
    const { deps, setNow } = setup();
    setNow(Date.UTC(2026, 10, 20, 23, 59, 0));
    await send(deps, body());
    const late = await send(deps, body());
    expect(late.status).toBe(429);
    expect(late.json.quota.resetAt).toBe(Date.UTC(2026, 10, 21));

    setNow(Date.UTC(2026, 10, 21, 0, 0, 1));
    const next = await send(deps, body());
    expect(next.status).toBe(200);
    expect(next.json.quota).toEqual({ used: 20_000, limit: 10_000, resetAt: Date.UTC(2026, 10, 22) });
  });
});

// ---------------------------------------------------------------------------

describe('global spend ceiling', () => {
  it('answers 503 busy once the day’s spend reaches GLOBAL_DAILY_USD, and recovers the next day', async () => {
    const calls = stubJev({ tokens: 1000 });
    // $0.042 per 1M tokens: 1000 tokens cost $0.000042.
    const { deps, setNow } = setup({ globalDailyUsd: 0.00004, installDailyTokens: 1e9 });
    expect((await send(deps, body())).status).toBe(200);
    const busy = await send(deps, body({ install: '6f1c2a1e-1111-4222-8333-000000000001' }));
    expect(busy.status).toBe(503);
    expect(busy.json).toEqual({ error: 'busy' });
    expect(calls).toHaveLength(1);

    setNow(NOON + 24 * 3600 * 1000);
    expect((await send(deps, body())).status).toBe(200);
  });

  it('counts tokens from every install', async () => {
    stubJev({ tokens: 700 });
    const { deps, global } = setup();
    await send(deps, body());
    await send(deps, body({ install: '6f1c2a1e-1111-4222-8333-000000000001' }));
    expect(await global.used(utcDay(NOON))).toBe(1400);
  });

  it('answers 503 busy once all-time spend reaches TOTAL_USD_CAP, across days', async () => {
    const calls = stubJev({ tokens: 1000 });
    // $0.042 per 1M tokens: 1000 tokens cost $0.000042. Daily ceiling high, all-time cap at one request's worth.
    const { deps, setNow, total } = setup({ totalUsdCap: 0.00004, globalDailyUsd: 50, installDailyTokens: 1e9 });
    expect((await send(deps, body())).status).toBe(200);
    expect(await total.used('all-time')).toBe(1000);
    setNow(NOON + 24 * 3600 * 1000 + 11_000); // next day, past the cache window: the all-time total does not reset
    const busy = await send(deps, body({ install: '6f1c2a1e-1111-4222-8333-000000000001' }));
    expect(busy.status).toBe(503);
    expect(busy.json).toEqual({ error: 'busy' });
    expect(calls).toHaveLength(1);
  });

  it('ignores the all-time counter when TOTAL_USD_CAP is 0', async () => {
    stubJev({ tokens: 1000 });
    const { deps, total } = setup({ totalUsdCap: 0 });
    expect((await send(deps, body())).status).toBe(200);
    expect(await total.used('all-time')).toBe(0);
  });

  it('reads the shared global counter at most once per cache window, not on every request', async () => {
    stubJev({ tokens: 700 });
    const { deps, global, setNow } = setup();
    const read = vi.spyOn(global, 'used');
    await send(deps, body());
    await send(deps, body({ install: '6f1c2a1e-1111-4222-8333-000000000001' }));
    expect(read).toHaveBeenCalledTimes(1);
    setNow(NOON + 11_000);
    await send(deps, body());
    expect(read).toHaveBeenCalledTimes(2);
  });
});

// ---------------------------------------------------------------------------

describe('images', () => {
  const images = [
    { type: 'image', format: 'jpg', data_base64: jpeg(3000) },
    { type: 'image', format: 'png', data_base64: jpeg(3000) },
  ];

  it('sends assets with the images header and returns imageSpoiler', async () => {
    const calls = stubJev({ noul: 0.4, tokens: 2500 });
    const { deps } = setup();
    const { json } = await send(deps, body({ images }));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.images).toBe(true);
    expect(Object.keys(calls[0]!.body.assets ?? {})).toEqual(['img-0', 'img-1']);
    expect(json.images).toBe(true);
    expect(json.scores['spoilers:gta 6']).toEqual({ aboutTopic: 0.4, spoiler: 0.4, imageSpoiler: 0.4 });
    expect(json.quota.used).toBe(2500);
  });

  it('retries once text-only when the image request fails', async () => {
    const calls = stubJev({ status: (c) => (c.images ? 400 : 200) });
    const { deps, logs } = setup();
    const { status, json } = await send(deps, body({ images }));
    expect(status).toBe(200);
    expect(calls.map((c) => c.images)).toEqual([true, false]);
    expect(calls[1]!.body.assets).toBeUndefined();
    expect(json.images).toBe(false);
    expect(json.scores['spoilers:gta 6'].imageSpoiler).toBeUndefined();
    expect(logs.at(-1)).toMatchObject({ status: 200, fallback: true });
  });

  it('does not retry text-only when the key is rejected', async () => {
    const calls = stubJev({ status: () => 401 });
    const { deps } = setup();
    const { status, json } = await send(deps, body({ images }));
    expect(status).toBe(502);
    expect(json).toEqual({ error: 'upstream', reason: 'auth' });
    expect(calls).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------

describe('errors', () => {
  it('maps a Jev 500 to 502 upstream and does not meter it', async () => {
    stubJev({ status: () => 500 });
    const { deps, install } = setup();
    const { status, json } = await send(deps, body());
    expect(status).toBe(502);
    expect(json).toEqual({ error: 'upstream', reason: 'unknown' });
    expect(await install().used(utcDay(NOON))).toBe(0);
  });

  it('retries Jev 529 and succeeds', async () => {
    let n = 0;
    const calls = stubJev({ status: () => (n++ === 0 ? 529 : 200) });
    const { deps } = setup();
    expect((await send(deps, body())).status).toBe(200);
    expect(calls).toHaveLength(2);
  });

  it('maps a response without the expected answers to 502 bad_response', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ model: 'jev-latest', answers: {} })));
    const { deps } = setup();
    const { status, json } = await send(deps, body());
    expect(status).toBe(502);
    expect(json).toEqual({ error: 'upstream', reason: 'bad_response' });
  });

  it('maps a network failure to 502', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('boom'); }));
    const { deps } = setup();
    expect((await send(deps, body())).json).toEqual({ error: 'upstream', reason: 'network' });
  });

  it('answers 502 when the server has no key', async () => {
    const calls = stubJev();
    const { deps } = setup({ apiKey: '' });
    expect((await send(deps, body())).status).toBe(502);
    expect(calls).toHaveLength(0);
  });

  it('answers 429 rate_limited when the IP limiter says no', async () => {
    const calls = stubJev();
    const { deps } = setup({}, { rateLimit: async () => false });
    const { status, json } = await send(deps, body(), { 'CF-Connecting-IP': '203.0.113.9' });
    expect(status).toBe(429);
    expect(json).toEqual({ error: 'rate_limited' });
    expect(calls).toHaveLength(0);
  });

  it('lets requests through when the IP limiter fails', async () => {
    stubJev();
    const { deps } = setup({}, { rateLimit: async () => { throw new Error('down'); } });
    expect((await send(deps, body())).status).toBe(200);
  });

  it('answers 500 internal when a counter fails', async () => {
    stubJev();
    const { deps } = setup();
    deps.counters.global = () => ({ used: async () => { throw new Error('do down'); }, add: async () => 0 });
    expect((await send(deps, body())).json).toEqual({ error: 'internal' });
  });

  it('404s unknown routes and 405s GET on classify', async () => {
    const { deps } = setup();
    expect((await handle(new Request('https://server.test/nope'), deps)).status).toBe(404);
    expect((await handle(new Request('https://server.test/v1/classify'), deps)).status).toBe(405);
  });
});

// ---------------------------------------------------------------------------

describe('CORS and logging', () => {
  it('answers OPTIONS for extension origins only', async () => {
    const { deps } = setup();
    const ext = await handle(new Request('https://server.test/v1/classify', { method: 'OPTIONS', headers: { Origin: 'chrome-extension://abc' } }), deps);
    expect(ext.status).toBe(204);
    expect(ext.headers.get('Access-Control-Allow-Origin')).toBe('chrome-extension://abc');
    expect(ext.headers.get('Access-Control-Allow-Methods')).toContain('POST');
    const web = await handle(new Request('https://server.test/v1/classify', { method: 'OPTIONS', headers: { Origin: 'https://evil.test' } }), deps);
    expect(web.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  it('logs counts, status and latency only: no text, topics or images', async () => {
    stubJev({ tokens: 4321 });
    const { deps, logs } = setup();
    const image = jpeg(300);
    await send(deps, body({ topics: ['Severance spoilers'], images: [{ type: 'image', format: 'jpg', data_base64: image }] }));
    await send(deps, body({ install: 'bad' }));
    const text = JSON.stringify(logs);
    expect(text).not.toContain('Lucia');
    expect(text).not.toContain('Severance');
    expect(text).not.toContain(image.slice(0, 40));
    expect(text).not.toContain(INSTALL);
    expect(logs[0]).toMatchObject({ status: 200, topics: 1, images: 1, tokens: 4321 });
    for (const entry of logs) for (const v of Object.values(entry)) expect(['number', 'boolean', 'string']).toContain(typeof v);
  });
});

// ---------------------------------------------------------------------------

describe('counter and config helpers', () => {
  it('starts each UTC day from zero', () => {
    const s = bump(undefined, '2026-11-20', 10);
    expect(usedOn(s, '2026-11-20')).toBe(10);
    expect(usedOn(s, '2026-11-21')).toBe(0);
    expect(bump(s, '2026-11-21', 5)).toEqual({ day: '2026-11-21', used: 5 });
    expect(bump(s, '2026-11-20', -5).used).toBe(10);
  });

  it('computes UTC day and next midnight', () => {
    const t = Date.UTC(2026, 11, 31, 23, 30);
    expect(utcDay(t)).toBe('2026-12-31');
    expect(nextUtcMidnight(t)).toBe(Date.UTC(2027, 0, 1));
  });

  it('reads env with defaults', () => {
    expect(configFromEnv({})).toMatchObject({ installDailyTokens: 1_100_000, globalDailyUsd: 50, pricePerMTok: 0.042, maxTopics: 6 });
    expect(configFromEnv({ INSTALL_DAILY_TOKENS: '50', MAX_TOPICS: 'x', JEV_ENDPOINT: ENDPOINT })).toMatchObject({
      installDailyTokens: 50,
      maxTopics: 6,
      jevEndpoint: ENDPOINT,
    });
  });
});

// ---------------------------------------------------------------------------
// Privacy policy
// ---------------------------------------------------------------------------

describe('GET /privacy', () => {
  it('serves the policy as HTML with the configured contact address', async () => {
    const { deps } = setup();
    const res = await handle(new Request('https://nsa.test/privacy'), deps);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/html');
    const html = await res.text();
    expect(html).toContain('<h1>Privacy policy</h1>');
    expect(html).toContain('mailto:privacy@example.test');
    expect(html).toContain('Limited Use');
  });
});

describe('GET /goodbye', () => {
  it('serves the uninstall page with a feedback link to the contact address', async () => {
    const { deps } = setup();
    const res = await handle(new Request('https://nsa.test/goodbye'), deps);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/html');
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=3600');
    const html = await res.text();
    expect(html).toContain('Veil was removed.');
    expect(html).toContain('mailto:privacy@example.test');
    expect(html).toContain('Send feedback');
  });
});

describe('new installs per IP', () => {
  const id = (n: number) => `6f1c2a1e-1111-4222-8333-${String(n).padStart(12, '0')}`;
  const from = (ip: string) => ({ 'CF-Connecting-IP': ip });

  function withIpLimit(limit = 3) {
    const perIp = new Map<string, MemoryCounter>();
    const ctx = setup({ newInstallsPerIp: limit, newInstallFraction: 0.1, installDailyTokens: 10_000 });
    ctx.deps.counters.newInstalls = (hash) => {
      if (!perIp.has(hash)) perIp.set(hash, new MemoryCounter());
      return perIp.get(hash)!;
    };
    return { ...ctx, perIp };
  }

  it('the first N new installs on an IP get the full allowance; later ones a tenth, on their first day only', async () => {
    stubJev({ tokens: 100 });
    const { deps, setNow, perIp } = withIpLimit(3);
    for (let n = 1; n <= 3; n++) {
      const { json } = await send(deps, body({ install: id(n) }), from('198.51.100.1'));
      expect(json.quota.limit, `install ${n}`).toBe(10_000);
    }
    const fourth = await send(deps, body({ install: id(4) }), from('198.51.100.1'));
    expect(fourth.json.quota.limit).toBe(1_000);
    // Coming back the same day keeps the reduced allowance; another IP doesn't reset it.
    expect((await send(deps, body({ install: id(4) }), from('203.0.113.50'))).json.quota.limit).toBe(1_000);
    // A different IP has its own quota.
    expect((await send(deps, body({ install: id(5) }), from('203.0.113.50'))).json.quota.limit).toBe(10_000);
    // Next day: the reduced install gets the full allowance.
    setNow(NOON + 24 * 3_600_000);
    expect((await send(deps, body({ install: id(4) }), from('198.51.100.1'))).json.quota.limit).toBe(10_000);
    // IPs are stored only as hashes.
    expect([...perIp.keys()].every((k) => /^[0-9a-f]{64}$/.test(k))).toBe(true);
  });

  it('a reduced install hits the limit at a tenth of the allowance', async () => {
    stubJev({ tokens: 1000 });
    const { deps } = withIpLimit(1);
    await send(deps, body({ install: id(1) }), from('198.51.100.2'));
    await send(deps, body({ install: id(2) }), from('198.51.100.2'));
    const again = await send(deps, body({ install: id(2) }), from('198.51.100.2'));
    expect(again.status).toBe(429);
    expect(again.json.error).toBe('daily_limit');
  });

  it('installs from before this existed (with usage) are never counted or reduced', async () => {
    stubJev({ tokens: 100 });
    const { deps, perIp } = withIpLimit(1);
    const old = deps.counters.install(id(9));
    await old.add('2026-11-19', 500); // used Veil yesterday, before first-seen tracking
    await send(deps, body({ install: id(1) }), from('198.51.100.3'));
    const { json } = await send(deps, body({ install: id(9) }), from('198.51.100.3'));
    expect(json.quota.limit).toBe(10_000);
    expect(await [...perIp.values()][0]!.used('2026-11-20')).toBe(1);
  });

  it('no IP header, no limit configured, or a failing counter: never reduced', async () => {
    stubJev({ tokens: 100 });
    const { deps } = withIpLimit(1);
    for (const n of [1, 2, 3]) expect((await send(deps, body({ install: id(n) }))).json.quota.limit).toBe(10_000);
    deps.counters.newInstalls = () => ({ used: async () => 0, add: async () => Promise.reject(new Error('down')) });
    expect((await send(deps, body({ install: id(7) }), from('198.51.100.4'))).json.quota.limit).toBe(10_000);
    const off = setup({ newInstallsPerIp: 0, installDailyTokens: 10_000 });
    for (const n of [1, 2]) expect((await send(off.deps, body({ install: id(n) }), from('198.51.100.5'))).json.quota.limit).toBe(10_000);
  });
});
