import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryCounter } from '../src/counter';
import { configFromEnv, handle, resetGlobalCache, type Deps, type LogEntry } from '../src/handler';
import { DAY_MS, GUMROAD_VERIFY_URL, MemoryLicence, normaliseKey, cleanLabel } from '../src/pass';
import { RECHECK_MS } from '../src/passRoutes';

const PRODUCT = 'VP5MQ4WLedDV6l-pxK8kSQ==';
const KEY = '85DB562A-C11D4B06-A2335A6B-8C079166';
const OTHER_KEY = '11111111-22222222-33333333-44444444';
const A = '6f1c2a1e-1111-4222-8333-944455556661';
const B = '6f1c2a1e-1111-4222-8333-944455556662';
const C = '6f1c2a1e-1111-4222-8333-944455556663';
const D = '6f1c2a1e-1111-4222-8333-944455556664';
const NOON = Date.UTC(2026, 10, 20, 12, 0, 0);
const BOUGHT = NOON - DAY_MS; // bought yesterday: expires 13 days from now

interface Sale {
  refunded?: boolean;
  chargebacked?: boolean;
  disputed?: boolean;
  dispute_won?: boolean;
  timestamp?: number;
}

/** Stub Gumroad's license API. `sales` maps keys to purchases; anything else is "not found". */
function gumroad(sales: Record<string, Sale>, opts: { down?: boolean } = {}) {
  const calls: URLSearchParams[] = [];
  const fetcher = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    expect(String(url)).toBe(GUMROAD_VERIFY_URL);
    const params = new URLSearchParams(String(init?.body));
    calls.push(params);
    if (opts.down) return new Response('down', { status: 503 });
    const sale = params.get('product_id') === PRODUCT ? sales[params.get('license_key') ?? ''] : undefined;
    if (!sale) return Response.json({ success: false, message: 'That license does not exist for the provided product.' }, { status: 404 });
    return Response.json({
      success: true,
      uses: 0,
      purchase: {
        sale_id: `sale-${params.get('license_key')}`,
        sale_timestamp: new Date(sale.timestamp ?? BOUGHT).toISOString(),
        license_key: params.get('license_key'),
        refunded: sale.refunded ?? false,
        chargebacked: sale.chargebacked ?? false,
        disputed: sale.disputed ?? false,
        dispute_won: sale.dispute_won ?? false,
        email: 'buyer@example.com',
      },
    });
  });
  return { fetcher: fetcher as unknown as typeof fetch, calls };
}

/** Stub Jev for /v1/classify. */
function stubJev(tokens = 1000) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { questions: Record<string, unknown> };
      const answers = Object.fromEntries(Object.keys(body.questions).map((id) => [id, { type: 'noul', noul: 0.1 }]));
      return Response.json({ model: 'jev-latest', answers, usage: { input_tokens: tokens, output_tokens: 4 } });
    }),
  );
}

function setup(sales: Record<string, Sale> = { [KEY]: {} }, opts: { down?: boolean; productId?: string } = {}) {
  const installs = new Map<string, MemoryCounter>();
  const licences = new Map<string, MemoryLicence>();
  const global = new MemoryCounter();
  const logs: LogEntry[] = [];
  const pending: Promise<unknown>[] = [];
  let now = NOON;
  const g = gumroad(sales, opts);
  const deps: Deps = {
    config: {
      ...configFromEnv({ TYPESAFE_API_KEY: 'k', JEV_ENDPOINT: 'https://jev.test', INSTALL_DAILY_TOKENS: '2000', UPGRADE_URL: 'https://veil.test/#pass', GUMROAD_PRODUCT_ID: opts.productId ?? PRODUCT }),
      pass: { productId: opts.productId ?? PRODUCT, days: 14, maxDevices: 3, maxRemovals: 3, dailyTokens: 50_000 },
    },
    counters: {
      install: (id) => {
        if (!installs.has(id)) installs.set(id, new MemoryCounter());
        return installs.get(id)!;
      },
      global: () => global,
    },
    licences: (hash) => {
      if (!licences.has(hash)) licences.set(hash, new MemoryLicence());
      return licences.get(hash)!;
    },
    fetch: g.fetcher,
    now: () => now,
    log: (e) => logs.push(e),
    waitUntil: (p) => pending.push(p),
  };
  return {
    deps,
    logs,
    global,
    gumroad: g,
    install: (id: string) => deps.counters.install(id) as MemoryCounter,
    setNow: (t: number) => (now = t),
    settle: async () => {
      while (pending.length) await pending.shift();
    },
  };
}

async function call(deps: Deps, path: string, payload: unknown) {
  const res = await handle(
    new Request(`https://veil.test${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.9' },
      body: JSON.stringify(payload),
    }),
    deps,
  );
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}

const activate = (deps: Deps, install: string, key = KEY, label = 'Chrome on macOS') => call(deps, '/v1/pass/activate', { install, key, label });

function classify(deps: Deps, install: string) {
  return call(deps, '/v1/classify', {
    install,
    post: { kind: 'tweet', author: '@a', title: '', text: 'hello', quoted: '', cardTitle: '', imageAlts: [] },
    topics: ['AI'],
  });
}

function pingRequest(fields: Record<string, string>) {
  return new Request('https://veil.test/v1/gumroad/ping', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  });
}

beforeEach(() => {
  vi.unstubAllGlobals();
  resetGlobalCache();
});
afterEach(() => vi.unstubAllGlobals());

describe('activate', () => {
  it('unlocks the install for 14 days from purchase, checking the key with Gumroad without counting a use', async () => {
    const { deps, install, gumroad: g } = setup();
    const { status, json } = await activate(deps, A, ` ${KEY.toLowerCase()} `);
    expect(status).toBe(200);
    expect(json.pass.expiresAt).toBe(BOUGHT + 14 * DAY_MS);
    expect(json.pass.devices).toEqual([{ id: expect.stringMatching(/^[0-9a-f]{16}$/), label: 'Chrome on macOS', addedAt: NOON, current: true }]);
    expect(JSON.stringify(json)).not.toContain(A);
    expect(install(A).pass).toEqual({ licence: expect.stringMatching(/^[0-9a-f]{64}$/), expiresAt: BOUGHT + 14 * DAY_MS });
    expect(g.calls).toHaveLength(1);
    expect(Object.fromEntries(g.calls[0]!)).toEqual({ product_id: PRODUCT, license_key: KEY, increment_uses_count: 'false' });
  });

  it('activating the same install twice keeps one slot and trusts the recent check', async () => {
    const { deps, gumroad: g } = setup();
    await activate(deps, A);
    const { status, json } = await activate(deps, A);
    expect(status).toBe(200);
    expect(json.pass.devices).toHaveLength(1);
    expect(g.calls).toHaveLength(1);
  });

  it('rejects unknown and malformed keys', async () => {
    const { deps, install } = setup();
    expect((await activate(deps, A, OTHER_KEY)).json).toEqual({ error: 'invalid_key' });
    expect((await activate(deps, A, 'not a key')).status).toBe(404);
    expect((await call(deps, '/v1/pass/activate', { install: 'nope', key: KEY })).status).toBe(400);
    expect(install(A).pass).toBeNull();
  });

  it('refunded, charged back and lost disputes are revoked; a won dispute is fine', async () => {
    const keys = ['AAAAAAAA-AAAAAAAA-AAAAAAAA-AAAAAAA1', 'AAAAAAAA-AAAAAAAA-AAAAAAAA-AAAAAAA2', 'AAAAAAAA-AAAAAAAA-AAAAAAAA-AAAAAAA3', 'AAAAAAAA-AAAAAAAA-AAAAAAAA-AAAAAAA4'];
    const { deps } = setup({ [keys[0]!]: { refunded: true }, [keys[1]!]: { chargebacked: true }, [keys[2]!]: { disputed: true }, [keys[3]!]: { disputed: true, dispute_won: true } });
    for (const k of keys.slice(0, 3)) expect((await activate(deps, A, k)).json).toEqual({ error: 'pass_revoked' });
    expect((await activate(deps, A, keys[3]!)).status).toBe(200);
  });

  it('an expired pass says when it ended', async () => {
    const { deps } = setup({ [KEY]: { timestamp: NOON - 15 * DAY_MS } });
    const { status, json } = await activate(deps, A);
    expect(status).toBe(410);
    expect(json).toEqual({ error: 'pass_expired', expiresAt: NOON - DAY_MS });
  });

  it('Gumroad down: a new key cannot be checked (503), a known one still works', async () => {
    const { deps } = setup({ [KEY]: {} }, { down: true });
    expect((await activate(deps, A)).json).toEqual({ error: 'unavailable' });

    const ok = setup();
    await activate(ok.deps, A);
    ok.setNow(NOON + RECHECK_MS + 1);
    ok.deps.fetch = gumroad({}, { down: true }).fetcher;
    expect((await activate(ok.deps, B)).status).toBe(200);
  });

  it('switching an install to another key frees its slot on the old one', async () => {
    const { deps } = setup({ [KEY]: {}, [OTHER_KEY]: {} });
    await activate(deps, A);
    await activate(deps, B);
    await activate(deps, A, OTHER_KEY);
    const { json } = await call(deps, '/v1/pass/status', { install: B });
    expect(json.pass.devices).toHaveLength(1);
  });

  it('is off without a product id', async () => {
    const { deps } = setup({ [KEY]: {} }, { productId: '' });
    expect((await activate(deps, A)).status).toBe(503);
  });
});

describe('devices', () => {
  it('a fourth device gets the list instead, removes one with the key, then fits', async () => {
    const { deps, install } = setup();
    for (const id of [A, B, C]) expect((await activate(deps, id)).status).toBe(200);
    const full = await activate(deps, D, KEY, 'Edge on Windows');
    expect(full.status).toBe(409);
    expect(full.json.error).toBe('devices_full');
    expect(full.json.devices).toHaveLength(3);
    expect(full.json.devices.every((d: { current: boolean }) => !d.current)).toBe(true);
    expect(JSON.stringify(full.json)).not.toMatch(/6f1c2a1e/);

    const removed = await call(deps, '/v1/pass/remove', { install: D, key: KEY, device: full.json.devices[0].id });
    expect(removed.status).toBe(200);
    expect(removed.json.pass.devices).toHaveLength(2);
    expect(install(A).pass).toBeNull();

    const again = await activate(deps, D, KEY, 'Edge on Windows');
    expect(again.status).toBe(200);
    expect(again.json.pass.devices.map((d: { label: string; current: boolean }) => [d.label, d.current])).toContainEqual(['Edge on Windows', true]);
  });

  it('removing other devices is limited to 3 a week; removing yourself never is', async () => {
    const { deps, setNow } = setup();
    const devices = async () => {
      const r = await activate(deps, D);
      if (!r.json.devices) throw new Error(`expected devices_full, got ${r.status} ${JSON.stringify(r.json)}`);
      return r.json.devices as Array<{ id: string }>;
    };
    // In order, so the oldest device (removed first below) is the one re-added next.
    for (const id of [A, B, C]) expect((await activate(deps, id)).status).toBe(200);
    for (const replacement of [A, B, C]) {
      const list = await devices();
      expect((await call(deps, '/v1/pass/remove', { install: D, key: KEY, device: list[0]!.id })).status).toBe(200);
      expect((await activate(deps, replacement)).status).toBe(200); // refill the slot
    }
    const list = await devices();
    expect((await call(deps, '/v1/pass/remove', { install: D, key: KEY, device: list[0]!.id })).json).toEqual({ error: 'too_many_removals' });
    expect((await call(deps, '/v1/pass/remove', { install: A })).status).toBe(200);
    setNow(NOON + 7 * DAY_MS + 1);
    expect((await activate(deps, D)).status).toBe(200); // A left, so D fits
  });

  it('removing needs the right key and a known device', async () => {
    const { deps } = setup({ [KEY]: {}, [OTHER_KEY]: {} });
    await activate(deps, A);
    const { json } = await call(deps, '/v1/pass/status', { install: A });
    expect((await call(deps, '/v1/pass/remove', { install: B, key: OTHER_KEY, device: json.pass.devices[0].id })).status).toBe(404);
    expect((await call(deps, '/v1/pass/remove', { install: B, key: KEY, device: '0000000000000000' })).status).toBe(404);
    expect((await call(deps, '/v1/pass/remove', { install: B, key: KEY, device: 'zz' })).status).toBe(400);
  });

  it('"Remove this device" frees the slot and the install goes back to free', async () => {
    const { deps, install } = setup();
    await activate(deps, A);
    expect((await call(deps, '/v1/pass/remove', { install: A })).json).toEqual({ pass: null });
    expect(install(A).pass).toBeNull();
    expect((await call(deps, '/v1/pass/status', { install: A })).json).toEqual({ pass: null });
  });

  it('uninstalling (the goodbye page with ?i=) frees the slot', async () => {
    const { deps, install, settle } = setup();
    await activate(deps, A);
    const res = await handle(new Request(`https://veil.test/goodbye?i=${A}`), deps);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    await settle();
    expect(install(A).pass).toBeNull();
    const plain = await handle(new Request('https://veil.test/goodbye'), deps);
    expect(plain.headers.get('Cache-Control')).toBe('public, max-age=3600');
  });
});

describe('status', () => {
  it('re-checks with Gumroad after 6 hours and drops a refunded pass', async () => {
    const { deps, install, setNow } = setup();
    await activate(deps, A);
    setNow(NOON + RECHECK_MS);
    deps.fetch = gumroad({ [KEY]: { refunded: true } }).fetcher;
    expect((await call(deps, '/v1/pass/status', { install: A })).json).toEqual({ pass: null });
    expect(install(A).pass).toBeNull();
  });

  it('an expired pass reads as none', async () => {
    const { deps, setNow } = setup();
    await activate(deps, A);
    setNow(BOUGHT + 14 * DAY_MS);
    expect((await call(deps, '/v1/pass/status', { install: A })).json).toEqual({ pass: null });
  });
});

describe('classify with a pass', () => {
  it('lifts the free limit, reports the pass, and keeps paid usage out of the free spend counters', async () => {
    stubJev(1500);
    const { deps, global } = setup();
    // Free: 2,000 tokens a day, so the second post hits the limit.
    expect((await classify(deps, A)).status).toBe(200);
    expect((await classify(deps, A)).status).toBe(200);
    const limited = await classify(deps, A);
    expect(limited.status).toBe(429);
    expect(limited.json.upgradeUrl).toBeDefined();
    const freeSpend = await global.used('2026-11-20');

    await activate(deps, A);
    const paid = await classify(deps, A);
    expect(paid.status).toBe(200);
    expect(paid.json.pass).toEqual({ expiresAt: BOUGHT + 14 * DAY_MS });
    expect(paid.json.quota.limit).toBe(50_000);
    expect(await global.used('2026-11-20')).toBe(freeSpend);
  });

  it('skips the free spend ceilings', async () => {
    stubJev();
    const { deps, global } = setup();
    await global.add('2026-11-20', 10_000_000_000); // far over the $100 daily ceiling
    expect((await classify(deps, A)).json).toEqual({ error: 'busy' });
    await activate(deps, A);
    expect((await classify(deps, A)).status).toBe(200);
  });

  it('hits the fair-use limit with the pass attached, not the upgrade link', async () => {
    stubJev(30_000);
    const { deps } = setup();
    await activate(deps, A);
    await classify(deps, A);
    await classify(deps, A);
    const { status, json } = await classify(deps, A);
    expect(status).toBe(429);
    expect(json.pass).toBeDefined();
    expect(json.upgradeUrl).toBeUndefined();
  });

  it('after it expires, the free limit applies again', async () => {
    stubJev(1500);
    const { deps, setNow } = setup();
    await activate(deps, A);
    setNow(BOUGHT + 14 * DAY_MS + 1000);
    const res = await classify(deps, A);
    expect(res.json.pass).toBeUndefined();
    expect(res.json.quota.limit).toBe(2000);
  });
});

describe('Gumroad ping', () => {
  const sale = (extra: Record<string, string> = {}) =>
    pingRequest({ product_id: PRODUCT, license_key: KEY, sale_id: 's1', resource_name: 'sale', 'url_params[install]': A, 'url_params[device]': 'Chrome on Linux', ...extra });

  it('a sale with ?install= unlocks that install', async () => {
    const { deps, install, settle, logs } = setup();
    const res = await handle(sale(), deps);
    expect(res.status).toBe(200);
    await settle();
    expect(install(A).pass?.expiresAt).toBe(BOUGHT + 14 * DAY_MS);
    expect((await call(deps, '/v1/pass/status', { install: A })).json.pass.devices[0].label).toBe('Chrome on Linux');
    expect(JSON.stringify(logs)).not.toContain(KEY);
  });

  it('reads url_params sent as one dictionary', async () => {
    const { deps, install, settle } = setup();
    await handle(pingRequest({ product_id: PRODUCT, license_key: KEY, url_params: `{'install': '${A}', 'wanted': 'true'}` }), deps);
    await settle();
    expect(install(A).pass).not.toBeNull();
  });

  it('ignores other products and keys Gumroad does not know (a forged ping)', async () => {
    const { deps, install, settle } = setup();
    await handle(sale({ product_id: 'someone-else' }), deps);
    await handle(sale({ license_key: OTHER_KEY }), deps);
    await settle();
    expect(install(A).pass).toBeNull();
  });

  it('a refund ping re-checks the key and turns every device off', async () => {
    const { deps, install, settle } = setup();
    await activate(deps, A);
    await activate(deps, B);
    deps.fetch = gumroad({ [KEY]: { refunded: true } }).fetcher;
    await handle(pingRequest({ product_id: PRODUCT, license_key: KEY, resource_name: 'refund', refunded: 'true' }), deps);
    await settle();
    expect(install(A).pass).toBeNull();
    expect(install(B).pass).toBeNull();
    expect((await activate(deps, C)).json).toEqual({ error: 'pass_revoked' });
  });

  it('only POST', async () => {
    const { deps } = setup();
    expect((await handle(new Request('https://veil.test/v1/gumroad/ping'), deps)).status).toBe(405);
  });
});

describe('helpers', () => {
  it('normalises keys and labels', () => {
    expect(normaliseKey('85db562a-c11d4b06-a2335a6b-8c079166\n')).toBe(KEY);
    expect(normaliseKey('85DB562A C11D4B06')).toBeNull();
    expect(cleanLabel('Chrome on macOS')).toBe('Chrome on macOS');
    expect(cleanLabel('<script>alert(1)</script>')).toBe('scriptalert(1)script');
    expect(cleanLabel(42)).toBe('Browser');
  });
});
