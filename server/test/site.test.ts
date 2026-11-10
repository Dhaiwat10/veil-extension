import { describe, expect, it } from 'vitest';
import { MemoryCounter } from '../src/counter';
import { configFromEnv, handle, type Deps, type LogEntry } from '../src/handler';
import { CONFIG_PLACEHOLDER, MAX_EMAIL, normaliseEmail, type SignupStore } from '../src/site';

const NOON = Date.UTC(2026, 10, 20, 12, 0, 0);

class MemoryKv implements SignupStore {
  data = new Map<string, string>();
  puts = 0;
  async get(key: string) {
    return this.data.get(key) ?? null;
  }
  async put(key: string, value: string) {
    this.puts++;
    this.data.set(key, value);
  }
}

function setup(extra: Partial<Deps> = {}, env: Record<string, string> = {}) {
  const logs: LogEntry[] = [];
  const kv = new MemoryKv();
  const deps: Deps = {
    config: configFromEnv({ CONTACT_EMAIL: 'hi@example.test', ...env }),
    counters: { install: () => new MemoryCounter(), global: () => new MemoryCounter() },
    signups: kv,
    now: () => NOON,
    log: (e) => logs.push(e),
    ...extra,
  };
  return { deps, kv, logs };
}

async function subscribe(deps: Deps, payload: unknown, headers: Record<string, string> = {}) {
  const res = await handle(
    new Request('https://veil.test/v1/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.7', ...headers },
      body: typeof payload === 'string' ? payload : JSON.stringify(payload),
    }),
    deps,
  );
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

describe('POST /v1/subscribe', () => {
  it('stores the lowercased email with the time', async () => {
    const { deps, kv } = setup();
    const { status, json } = await subscribe(deps, { email: '  Someone@Example.COM ' });
    expect(status).toBe(200);
    expect(json).toEqual({ ok: true });
    expect([...kv.data.keys()]).toEqual(['someone@example.com']);
    expect(JSON.parse(kv.data.get('someone@example.com')!)).toEqual({ at: '2026-11-20T12:00:00.000Z', lists: ['store'] });
  });

  it('records the unlimited list, and adds a second list to an existing signup', async () => {
    const { deps, kv } = setup();
    expect((await subscribe(deps, { email: 'a@example.com', list: 'unlimited' })).status).toBe(200);
    expect(JSON.parse(kv.data.get('a@example.com')!)).toEqual({ at: '2026-11-20T12:00:00.000Z', lists: ['unlimited'] });
    kv.data.set('b@example.com', JSON.stringify({ at: '2026-11-01T00:00:00.000Z' })); // signed up before lists existed
    expect((await subscribe(deps, { email: 'b@example.com', list: 'unlimited' })).status).toBe(200);
    expect(JSON.parse(kv.data.get('b@example.com')!)).toEqual({ at: '2026-11-01T00:00:00.000Z', lists: ['store', 'unlimited'] });
  });

  it('rejects an unknown list', async () => {
    const { deps, kv } = setup();
    const { status } = await subscribe(deps, { email: 'a@example.com', list: 'vip' });
    expect(status).toBe(400);
    expect(kv.puts).toBe(0);
  });

  it('answers ok for a duplicate and keeps the first time', async () => {
    const { deps, kv } = setup();
    kv.data.set('someone@example.com', JSON.stringify({ at: '2026-11-01T00:00:00.000Z' }));
    const { status, json } = await subscribe(deps, { email: 'SOMEONE@example.com' });
    expect(status).toBe(200);
    expect(json).toEqual({ ok: true });
    expect(kv.puts).toBe(0);
    expect(JSON.parse(kv.data.get('someone@example.com')!).at).toBe('2026-11-01T00:00:00.000Z');
  });

  it('rejects bad shapes and lengths', async () => {
    const { deps, kv } = setup();
    const long = `${'a'.repeat(64)}@${'b'.repeat(MAX_EMAIL - 64 - 4)}.com`; // 255 chars
    expect(long.length).toBe(MAX_EMAIL + 1);
    for (const email of ['', 'nope', 'a@b', '@example.com', 'a b@example.com', 'a@@example.com', 'a@example..com', long, 42, null]) {
      const { status, json } = await subscribe(deps, { email });
      expect(status, String(email)).toBe(400);
      expect(json.error).toBe('bad_request');
    }
    expect((await subscribe(deps, 'not json')).status).toBe(400);
    expect((await subscribe(deps, '"just a string"')).status).toBe(400);
    expect(kv.puts).toBe(0);
  });

  it('accepts an email of exactly 254 characters', async () => {
    const email = `${'a'.repeat(64)}@${'b'.repeat(MAX_EMAIL - 64 - 4)}.co`;
    expect(email.length).toBe(MAX_EMAIL);
    expect(normaliseEmail(email)).toBe(email);
  });

  it('rejects an oversized body', async () => {
    const { deps } = setup();
    const { status } = await subscribe(deps, { email: 'a@example.com', pad: 'x'.repeat(4000) });
    expect(status).toBe(413);
  });

  it('honeypot: answers ok and stores nothing', async () => {
    const { deps, kv, logs } = setup();
    const { status, json } = await subscribe(deps, { email: 'bot@example.com', website: 'https://spam.example' });
    expect(status).toBe(200);
    expect(json).toEqual({ ok: true });
    expect(kv.puts).toBe(0);
    expect(logs[0]).toMatchObject({ honeypot: true });
  });

  it('503 when the SIGNUPS binding is missing', async () => {
    const { deps } = setup();
    delete deps.signups;
    const { status, json } = await subscribe(deps, { email: 'a@example.com' });
    expect(status).toBe(503);
    expect(json).toEqual({ error: 'unavailable' });
  });

  it('rate limits per IP, on its own key', async () => {
    const keys: string[] = [];
    const { deps, kv } = setup({ rateLimit: async (k) => (keys.push(k), false) });
    const { status, json } = await subscribe(deps, { email: 'a@example.com' });
    expect(status).toBe(429);
    expect(json).toEqual({ error: 'rate_limited' });
    expect(keys).toEqual(['subscribe:203.0.113.7']);
    expect(kv.puts).toBe(0);
  });

  it('a failing limiter does not block', async () => {
    const { deps, kv } = setup({ rateLimit: async () => Promise.reject(new Error('down')) });
    expect((await subscribe(deps, { email: 'a@example.com' })).status).toBe(200);
    expect(kv.puts).toBe(1);
  });

  it('only POST', async () => {
    const { deps } = setup();
    const res = await handle(new Request('https://veil.test/v1/subscribe'), deps);
    expect(res.status).toBe(405);
  });

  it('never logs the email', async () => {
    const { deps, logs } = setup();
    await subscribe(deps, { email: 'secret.person@example.com' });
    await subscribe(deps, { email: 'secret.person@example.com' });
    await subscribe(deps, { email: 'secret.person@' });
    expect(logs).toHaveLength(3);
    expect(JSON.stringify(logs)).not.toContain('secret');
  });
});

describe('GET /', () => {
  const page = `<html><head>${CONFIG_PLACEHOLDER}</head><body>Veil</body></html>`;
  const assets = { fetch: async (req: Request) => (new URL(req.url).pathname === '/' ? new Response(page) : new Response('nope', { status: 404 })) };

  it('fills in the config from the env', async () => {
    const { deps } = setup({ assets }, { STORE_URL: 'https://chromewebstore.google.com/detail/veil/abc' });
    const res = await handle(new Request('https://veil.test/'), deps);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/html');
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=300');
    expect(res.headers.get('Content-Security-Policy')).toContain("default-src 'self'");
    const html = await res.text();
    expect(html).toContain('{"storeUrl":"https://chromewebstore.google.com/detail/veil/abc","contact":"hi@example.test"}');
    expect(html).not.toContain(CONFIG_PLACEHOLDER);
  });

  it('empty store url by default; drops non-http links; escapes <', async () => {
    const { deps } = setup({ assets });
    expect(await (await handle(new Request('https://veil.test/'), deps)).text()).toContain('{"storeUrl":"","contact":"hi@example.test"}');
    const bad = setup({ assets }, { STORE_URL: 'javascript:alert(1)', CONTACT_EMAIL: '</script><b>' }).deps;
    const html = await (await handle(new Request('https://veil.test/'), bad)).text();
    expect(html).toContain('"storeUrl":""');
    expect(html).not.toContain('</script><b>');
  });

  it('404 without the ASSETS binding', async () => {
    const { deps } = setup();
    expect((await handle(new Request('https://veil.test/'), deps)).status).toBe(404);
  });
});

describe('GET /download', () => {
  it('redirects old links to the store listing, or home until one is set', async () => {
    const store = 'https://chromewebstore.google.com/detail/veil/abc';
    const withStore = await handle(new Request('https://veil.test/download'), setup({}, { STORE_URL: store }).deps);
    expect(withStore.status).toBe(302);
    expect(withStore.headers.get('Location')).toBe(store);
    const without = await handle(new Request('https://veil.test/download'), setup().deps);
    expect(without.headers.get('Location')).toBe('https://veil.test/');
  });
});
