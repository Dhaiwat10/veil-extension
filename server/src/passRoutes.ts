// GTA 6 Pass endpoints (see src/pass.ts for the model):
//
//   POST /v1/pass/status    { install }                  → { pass: PassView | null }
//   POST /v1/pass/activate  { install, key, label }      → { pass } | 404 invalid_key | 409 devices_full | 410 pass_expired / pass_revoked
//   POST /v1/pass/remove    { install }                  → this device leaves its pass
//                           { install, key, device }     → remove another device (from the "devices full" list)
//   POST /v1/gumroad/ping   Gumroad's sale/refund notification (form-encoded)
//   GET  /goodbye?i=<install> releases that install's device slot (handler.ts calls release())
//
// Logs hold outcomes only, never keys, install ids or emails.

import type { InstallCounter } from './counter';
import {
  DAY_MS,
  cleanLabel,
  deviceRef,
  isInstallId,
  normaliseKey,
  sha256,
  verifyKey,
  view,
  type LicenceRecord,
  type LicenceStore,
  type PassView,
} from './pass';

export interface PassConfig {
  /** Gumroad product id (the license key block on the product's Content tab). Empty: the pass is off. */
  productId: string;
  days: number;
  maxDevices: number;
  /** Removals of other devices allowed per key per week. */
  maxRemovals: number;
  /** Gumroad's license API; overridable for local testing. */
  verifyUrl?: string;
}

export interface PassDeps {
  config: PassConfig;
  installs(id: string): InstallCounter;
  licences(hash: string): LicenceStore;
  fetch: typeof fetch;
  now: number;
  waitUntil(p: Promise<unknown>): void;
}

/** How long a Gumroad check is trusted before the key is checked again (for refunds). */
export const RECHECK_MS = 6 * 3_600_000;

export type Outcome =
  | { status: 200; body: { pass: PassView | null } | { ok: true } }
  | { status: 400; body: { error: 'bad_request'; detail: string } }
  | { status: 404; body: { error: 'invalid_key' } | { error: 'not_found' } }
  | { status: 409; body: { error: 'devices_full'; devices: PassView['devices'] } }
  | { status: 410; body: { error: 'pass_expired'; expiresAt: number } | { error: 'pass_revoked' } }
  | { status: 429; body: { error: 'too_many_removals' } }
  | { status: 503; body: { error: 'unavailable' } };

const bad = (detail: string): Outcome => ({ status: 400, body: { error: 'bad_request', detail } });

// ---------------------------------------------------------------------------
// Licence refresh: Gumroad check, then propagate expiry and revocation to the devices' links
// ---------------------------------------------------------------------------

type Refreshed = { record: LicenceRecord } | { error: 'invalid' | 'unavailable' };

async function refresh(deps: PassDeps, key: string, hash: string, store: LicenceStore, force: boolean): Promise<Refreshed> {
  const current = await store.get();
  if (current && !force && deps.now - current.checkedAt < RECHECK_MS) return { record: current };

  const v = await verifyKey(deps.fetch, deps.config.productId, key, deps.config.verifyUrl);
  if (v.status === 'unavailable') return current ? { record: current } : { error: 'unavailable' };
  if (v.status === 'invalid') {
    // A key that verified before and no longer does was disabled in Gumroad: treat as revoked.
    if (current && !current.revoked) await relink(deps, await store.save({ ...current, revoked: true, checkedAt: deps.now }), hash);
    return { error: 'invalid' };
  }
  const record = await store.save({
    key,
    saleId: v.saleId,
    purchasedAt: v.purchasedAt,
    expiresAt: v.purchasedAt + deps.config.days * DAY_MS,
    revoked: v.revoked,
    checkedAt: deps.now,
  });
  if (!current || current.revoked !== record.revoked || current.expiresAt !== record.expiresAt) await relink(deps, record, hash);
  return { record };
}

/** Rewrites every device's link from the record: removed when revoked, else the current expiry. */
async function relink(deps: PassDeps, record: LicenceRecord, hash: string): Promise<void> {
  await Promise.all(
    record.devices.map((d) => deps.installs(d.install).setPass(record.revoked ? null : { licence: hash, expiresAt: record.expiresAt })),
  );
}

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

export async function activate(deps: PassDeps, install: string, key: string, label: string): Promise<Outcome> {
  const hash = await sha256(key);
  const store = deps.licences(hash);
  const refreshed = await refresh(deps, key, hash, store, false);
  if ('error' in refreshed) return refreshed.error === 'invalid' ? { status: 404, body: { error: 'invalid_key' } } : { status: 503, body: { error: 'unavailable' } };
  const { record } = refreshed;
  if (record.revoked) return { status: 410, body: { error: 'pass_revoked' } };
  if (record.expiresAt <= deps.now) return { status: 410, body: { error: 'pass_expired', expiresAt: record.expiresAt } };

  const counter = deps.installs(install);
  const { pass: previous } = await counter.status('');
  const added = await store.addDevice(install, label, deps.now, deps.config.maxDevices);
  if (!added.ok) {
    if (added.reason === 'full' && added.record) return { status: 409, body: { error: 'devices_full', devices: (await view(added.record, install)).devices } };
    return { status: 503, body: { error: 'unavailable' } };
  }
  // Moving this install to a different key frees its slot on the old one.
  if (previous && previous.licence !== hash) await deps.licences(previous.licence).removeDevice(install, deps.now, false, 0);
  await counter.setPass({ licence: hash, expiresAt: added.record.expiresAt });
  return { status: 200, body: { pass: await view(added.record, install) } };
}

/** This install leaves its pass (its own "Remove this device", or uninstalling). */
export async function release(deps: PassDeps, install: string): Promise<Outcome> {
  const counter = deps.installs(install);
  const { pass } = await counter.status('');
  if (!pass) return { status: 200, body: { pass: null } };
  await deps.licences(pass.licence).removeDevice(install, deps.now, false, 0);
  await counter.setPass(null);
  return { status: 200, body: { pass: null } };
}

/** Removes another device from the key's list, so this install can take its slot. */
async function removeOther(deps: PassDeps, install: string, key: string, device: string): Promise<Outcome> {
  const hash = await sha256(key);
  const store = deps.licences(hash);
  const record = await store.get();
  if (!record) return { status: 404, body: { error: 'invalid_key' } };
  let target: string | undefined;
  for (const d of record.devices) if ((await deviceRef(d.install)) === device) target = d.install;
  if (!target) return { status: 404, body: { error: 'not_found' } };
  const removed = await store.removeDevice(target, deps.now, target !== install, deps.config.maxRemovals);
  if (!removed.ok) return removed.reason === 'limit' ? { status: 429, body: { error: 'too_many_removals' } } : { status: 404, body: { error: 'not_found' } };
  await deps.installs(target).setPass(null);
  return { status: 200, body: { pass: await view(removed.record, install) } };
}

export async function status(deps: PassDeps, install: string): Promise<Outcome> {
  const counter = deps.installs(install);
  const { pass } = await counter.status('');
  if (!pass) return { status: 200, body: { pass: null } };
  const store = deps.licences(pass.licence);
  let record = await store.get();
  // Re-check with Gumroad now and then, so a refund turns the pass off even if its ping was lost.
  if (record && deps.now - record.checkedAt >= RECHECK_MS) {
    const refreshed = await refresh(deps, record.key, pass.licence, store, true);
    record = 'record' in refreshed ? refreshed.record : await store.get();
  }
  if (!record || record.revoked || record.expiresAt <= deps.now || !record.devices.some((d) => d.install === install)) {
    await counter.setPass(null);
    return { status: 200, body: { pass: null } };
  }
  return { status: 200, body: { pass: await view(record, install) } };
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

const MAX_JSON = 2048;

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  const raw = await request.arrayBuffer();
  if (raw.byteLength > MAX_JSON) return null;
  try {
    const v: unknown = JSON.parse(new TextDecoder().decode(raw));
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** POST /v1/pass/{status,activate,remove}. */
export async function passEndpoint(action: string, request: Request, deps: PassDeps): Promise<Outcome> {
  if (!deps.config.productId) return { status: 503, body: { error: 'unavailable' } };
  const body = await readJson(request);
  if (!body) return bad('body must be a small JSON object');
  if (!isInstallId(body.install)) return bad('install must be a UUID');
  const install = body.install.toLowerCase();

  switch (action) {
    case 'status':
      return status(deps, install);
    case 'activate': {
      const key = normaliseKey(body.key);
      if (!key) return { status: 404, body: { error: 'invalid_key' } };
      return activate(deps, install, key, cleanLabel(body.label));
    }
    case 'remove': {
      if (body.key === undefined) return release(deps, install);
      const key = normaliseKey(body.key);
      if (!key) return { status: 404, body: { error: 'invalid_key' } };
      if (typeof body.device !== 'string' || !/^[0-9a-f]{16}$/.test(body.device)) return bad('device must be a device id');
      return removeOther(deps, install, key, body.device);
    }
    default:
      return { status: 404, body: { error: 'not_found' } };
  }
}

/**
 * POST /v1/gumroad/ping. Answers 200 at once (Gumroad allows 5 s and retries only 5xx) and does
 * the work afterwards. Nothing in the ping is trusted: the key is checked with Gumroad first.
 * A sale whose product link carried ?install=<uuid> unlocks that install straight away.
 */
export async function ping(request: Request, deps: PassDeps): Promise<{ handled: string }> {
  if (!deps.config.productId) return { handled: 'off' };
  let form: URLSearchParams;
  try {
    form = new URLSearchParams(await request.text());
  } catch {
    return { handled: 'bad' };
  }
  if (form.get('product_id') !== deps.config.productId) return { handled: 'other_product' };
  const key = normaliseKey(form.get('license_key'));
  if (!key) return { handled: 'no_key' };

  const resource = form.get('resource_name') ?? 'sale';
  const install = form.get('url_params[install]') ?? urlParam(form.get('url_params'), 'install');
  const label = form.get('url_params[device]') ?? urlParam(form.get('url_params'), 'device');

  const work = async () => {
    if (resource === 'sale' && form.get('refunded') !== 'true' && isInstallId(install)) {
      await activate(deps, install.toLowerCase(), key, cleanLabel(label));
    } else {
      // Refunds, disputes and anything else: re-check the key, which revokes it if needed.
      const hash = await sha256(key);
      await refresh(deps, key, hash, deps.licences(hash), true);
    }
  };
  deps.waitUntil(work().catch(() => undefined));
  return { handled: resource };
}

/** url_params sometimes arrives as one serialised dictionary rather than bracketed fields. */
function urlParam(raw: string | null, name: string): string | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw.replace(/'/g, '"')) as Record<string, unknown>;
    const v = parsed[name];
    return typeof v === 'string' ? v : null;
  } catch {
    const m = new RegExp(`['"]?${name}['"]?\\s*[:=]\\s*['"]?([^'",}&\\s]+)`).exec(raw);
    return m ? decodeURIComponent(m[1]!) : null;
  }
}
