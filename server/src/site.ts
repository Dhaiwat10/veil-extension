// The website at https://veil.dhaiwat.com/: static files in ../site (Workers Static Assets), plus
// the three routes the Worker answers for it:
//   GET /               site/index.html with the runtime config (STORE_URL, CONTACT_EMAIL) filled in
//   GET /download       redirect to the Chrome Web Store listing (old links)
//   POST /v1/subscribe  { email, list? } → signup lists in KV: "store" (tell me when it's on the
//                       Chrome Web Store, the default) or "unlimited" (tell me when the paid plan exists)
//
// Privacy: emails are never logged. The KV key is the lowercased address; the value is { at }.


/** The part of a KV namespace the signup list uses. */
export interface SignupStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
}

/** The ASSETS binding (Workers Static Assets). */
export interface AssetFetcher {
  fetch(request: Request): Promise<Response>;
}


/** The exact text in site/index.html that GET / replaces with the live config. */
export const CONFIG_PLACEHOLDER = '<script id="veil-config" type="application/json">{"storeUrl":"","contact":""}</script>';

export const MAX_EMAIL = 254;
const MAX_SUBSCRIBE_BODY = 2048;
// Deliberately loose: one @, something on both sides, a dot in the domain, no spaces.
const EMAIL_SHAPE = /^[^\s@]{1,64}@[^\s@.]+(\.[^\s@.]+)+$/;

export function normaliseEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  if (email.length > MAX_EMAIL || !EMAIL_SHAPE.test(email)) return null;
  return email;
}

/** Nothing from other origins: the page itself enforces "no tracking". */
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self'",
  "connect-src 'self'",
  "form-action 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');

export function configScript(storeUrl: string, contact: string): string {
  // JSON inside <script>: escape < so nothing can close the element; also the two JS line separators.
  const json = JSON.stringify({ storeUrl, contact }).replace(/[<\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return `<script id="veil-config" type="application/json">${json}</script>`;
}

export async function indexPage(request: Request, assets: AssetFetcher | undefined, storeUrl: string, contact: string): Promise<Response> {
  if (!assets) return new Response('Not found', { status: 404 });
  const res = await assets.fetch(new Request(new URL('/', request.url)));
  if (!res.ok) return res;
  const html = (await res.text()).replace(CONFIG_PLACEHOLDER, configScript(safeUrl(storeUrl), contact));
  return new Response(request.method === 'HEAD' ? null : html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
      'Content-Security-Policy': CSP,
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

/** Only http(s) links make it onto the page. */
function safeUrl(url: string): string {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : '';
  } catch {
    return '';
  }
}

/** Old links to /download go to the Chrome Web Store listing (the home page until one is set). */
export function download(request: Request, storeUrl: string): Response {
  const target = /^https:\/\//.test(storeUrl) ? storeUrl : new URL('/', request.url).href;
  return new Response(null, { status: 302, headers: { Location: target, 'Cache-Control': 'public, max-age=300' } });
}

type SubscribeBody = { ok: true } | { error: 'bad_request'; detail: string } | { error: 'rate_limited' } | { error: 'unavailable' };

const reply = (body: SubscribeBody, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export async function subscribe(
  request: Request,
  deps: { signups?: SignupStore | undefined; rateLimit?: ((key: string) => Promise<boolean>) | undefined; now: number },
  entry: Record<string, string | number | boolean>,
): Promise<Response> {
  entry.route = 'subscribe';
  if (request.method !== 'POST') return reply({ error: 'bad_request', detail: 'use POST' }, 405);

  if (deps.rateLimit) {
    const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
    let allowed = true;
    try {
      allowed = await deps.rateLimit(`subscribe:${ip}`);
    } catch {
      entry.ratelimit = 'error';
    }
    if (!allowed) return reply({ error: 'rate_limited' }, 429);
  }

  if (!deps.signups) {
    entry.error = 'no_signups_binding';
    return reply({ error: 'unavailable' }, 503);
  }

  if (Number(request.headers.get('Content-Length') ?? '0') > MAX_SUBSCRIBE_BODY) return reply({ error: 'bad_request', detail: 'body too large' }, 413);
  const raw = await request.text();
  if (raw.length > MAX_SUBSCRIBE_BODY) return reply({ error: 'bad_request', detail: 'body too large' }, 413);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return reply({ error: 'bad_request', detail: 'body must be JSON' }, 400);
  }
  if (!body || typeof body !== 'object') return reply({ error: 'bad_request', detail: 'body must be an object' }, 400);
  const { email: rawEmail, website, list: rawList } = body as { email?: unknown; website?: unknown; list?: unknown };
  const list = rawList === undefined ? 'store' : rawList;
  if (list !== 'store' && list !== 'unlimited') return reply({ error: 'bad_request', detail: 'unknown list' }, 400);
  entry.list = list;

  // Honeypot: a field people never see. Bots that fill it get the same answer and nothing is stored.
  if (typeof website === 'string' && website.trim() !== '') {
    entry.honeypot = true;
    return reply({ ok: true });
  }

  const email = normaliseEmail(rawEmail);
  if (!email) return reply({ error: 'bad_request', detail: 'invalid email' }, 400);

  // Duplicates answer the same and keep their original time; joining another list adds it.
  const existing = await deps.signups.get(email);
  if (existing !== null) {
    let record: { at?: string; lists?: string[] } = {};
    try {
      record = JSON.parse(existing) as typeof record;
    } catch {
      record = {};
    }
    const lists = record.lists ?? ['store']; // records from before lists existed were store signups
    if (lists.includes(list)) {
      entry.duplicate = true;
      return reply({ ok: true });
    }
    await deps.signups.put(email, JSON.stringify({ ...record, lists: [...lists, list] }));
    return reply({ ok: true });
  }
  await deps.signups.put(email, JSON.stringify({ at: new Date(deps.now).toISOString(), lists: [list] }));
  return reply({ ok: true });
}
