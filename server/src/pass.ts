// The GTA 6 Pass: a one-time Gumroad purchase that lifts the free daily limit for PASS_DAYS days
// on up to PASS_MAX_DEVICES installs.
//
// Gumroad is the source of truth. Every key is checked against its license API before it unlocks
// anything; a ping (Gumroad's sale notification, which can be forged) is only a trigger to do that
// check. Refunds, chargebacks and lost disputes turn a key off.
//
// State lives in two places, both Durable Objects:
//   licence:<sha256(key)>  the purchase (sale, expiry, revoked) and the installs using it
//   install:<uuid>         the existing per-install counter, which also holds a link to its licence,
//                          so /v1/classify learns about the pass from the read it already makes
//
// Pure functions here; src/limits.ts wraps them in the Durable Objects, tests use the Memory* stores.

/** A device as the server keeps it. `install` is a bearer id and never leaves the server. */
export interface Device {
  install: string;
  label: string;
  addedAt: number;
}

export interface LicenceRecord {
  /** Normalised key. Kept so the server can re-check it with Gumroad later. */
  key: string;
  saleId: string;
  purchasedAt: number;
  expiresAt: number;
  /** Refunded, charged back, or a dispute that was lost. */
  revoked: boolean;
  /** Last successful check with Gumroad. */
  checkedAt: number;
  devices: Device[];
  /** When devices were removed with the key (not "Remove this device"), for the weekly limit. */
  removals: number[];
}

/** What an install stores about its pass. */
export interface PassLink {
  /** sha256 of the key: the licence instance's name. */
  licence: string;
  expiresAt: number;
}

/** A device as the extension sees it: an opaque ref instead of the install id. */
export interface DeviceView {
  id: string;
  label: string;
  addedAt: number;
  current: boolean;
}

export interface PassView {
  expiresAt: number;
  devices: DeviceView[];
}

/** Storage for one licence. The Durable Object's input gate makes each method atomic. */
export interface LicenceStore {
  get(): Promise<LicenceRecord | null>;
  /** Writes the purchase facts, keeping devices and removals. */
  save(facts: Omit<LicenceRecord, 'devices' | 'removals'>): Promise<LicenceRecord>;
  addDevice(install: string, label: string, now: number, max: number): Promise<AddResult>;
  /** Removes by install id. `limited` counts it against the weekly removal limit. */
  removeDevice(install: string, now: number, limited: boolean, maxPerWeek: number): Promise<RemoveResult>;
}

export type AddResult = { ok: true; record: LicenceRecord } | { ok: false; reason: 'full' | 'missing'; record: LicenceRecord | null };
export type RemoveResult = { ok: true; record: LicenceRecord } | { ok: false; reason: 'limit' | 'missing'; record: LicenceRecord | null };

export const WEEK_MS = 7 * 24 * 3_600_000;
export const DAY_MS = 24 * 3_600_000;

// ---------------------------------------------------------------------------
// Pure licence logic (shared by the Durable Object and the in-memory store)
// ---------------------------------------------------------------------------

export function withFacts(current: LicenceRecord | null, facts: Omit<LicenceRecord, 'devices' | 'removals'>): LicenceRecord {
  return { ...facts, devices: current?.devices ?? [], removals: current?.removals ?? [] };
}

export function addDevice(current: LicenceRecord | null, install: string, label: string, now: number, max: number): AddResult {
  if (!current) return { ok: false, reason: 'missing', record: null };
  if (current.devices.some((d) => d.install === install)) return { ok: true, record: current };
  if (current.devices.length >= max) return { ok: false, reason: 'full', record: current };
  return { ok: true, record: { ...current, devices: [...current.devices, { install, label, addedAt: now }] } };
}

export function removeDevice(current: LicenceRecord | null, install: string, now: number, limited: boolean, maxPerWeek: number): RemoveResult {
  if (!current || !current.devices.some((d) => d.install === install)) return { ok: false, reason: 'missing', record: current };
  const recent = current.removals.filter((t) => now - t < WEEK_MS);
  if (limited && recent.length >= maxPerWeek) return { ok: false, reason: 'limit', record: current };
  return {
    ok: true,
    record: { ...current, devices: current.devices.filter((d) => d.install !== install), removals: limited ? [...recent, now] : recent },
  };
}

export class MemoryLicence implements LicenceStore {
  record: LicenceRecord | null = null;
  async get() {
    return this.record;
  }
  async save(facts: Omit<LicenceRecord, 'devices' | 'removals'>) {
    this.record = withFacts(this.record, facts);
    return this.record;
  }
  async addDevice(install: string, label: string, now: number, max: number) {
    const r = addDevice(this.record, install, label, now, max);
    if (r.ok) this.record = r.record;
    return r;
  }
  async removeDevice(install: string, now: number, limited: boolean, maxPerWeek: number) {
    const r = removeDevice(this.record, install, now, limited, maxPerWeek);
    if (r.ok) this.record = r.record;
    return r;
  }
}

// ---------------------------------------------------------------------------
// Keys, ids, labels
// ---------------------------------------------------------------------------

const KEY = /^[0-9A-F]{8}-[0-9A-F]{8}-[0-9A-F]{8}-[0-9A-F]{8}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Gumroad keys look like `85DB562A-C11D4B06-A2335A6B-8C079166`. Spaces and case are forgiven. */
export function normaliseKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const key = raw.replace(/\s+/g, '').toUpperCase();
  return KEY.test(key) ? key : null;
}

export function isInstallId(v: unknown): v is string {
  return typeof v === 'string' && UUID.test(v);
}

/** "Chrome on macOS" and the like, as sent by the extension. Anything odd becomes "Browser". */
export function cleanLabel(raw: unknown): string {
  if (typeof raw !== 'string') return 'Browser';
  const label = raw.replace(/[^\p{L}\p{N} ._()-]/gu, '').trim().slice(0, 40);
  return label || 'Browser';
}

export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The ref the extension sees for a device. Not reversible to the install id. */
export async function deviceRef(install: string): Promise<string> {
  return (await sha256(`device:${install}`)).slice(0, 16);
}

export async function view(record: LicenceRecord, install: string): Promise<PassView> {
  const devices = await Promise.all(
    record.devices.map(async (d) => ({ id: await deviceRef(d.install), label: d.label, addedAt: d.addedAt, current: d.install === install })),
  );
  return { expiresAt: record.expiresAt, devices };
}

// ---------------------------------------------------------------------------
// Gumroad
// ---------------------------------------------------------------------------

export const GUMROAD_VERIFY_URL = 'https://api.gumroad.com/v2/licenses/verify';

export type Verification =
  | { status: 'valid'; saleId: string; purchasedAt: number; revoked: boolean }
  | { status: 'invalid' }
  /** Gumroad unreachable or answering 5xx. Callers fall back to what they already know. */
  | { status: 'unavailable' };

interface GumroadPurchase {
  sale_id?: unknown;
  id?: unknown;
  sale_timestamp?: unknown;
  created_at?: unknown;
  refunded?: unknown;
  chargebacked?: unknown;
  disputed?: unknown;
  dispute_won?: unknown;
}

export async function verifyKey(fetcher: typeof fetch, productId: string, key: string, url = GUMROAD_VERIFY_URL): Promise<Verification> {
  let res: Response;
  try {
    res = await fetcher(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ product_id: productId, license_key: key, increment_uses_count: 'false' }),
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return { status: 'unavailable' };
  }
  if (res.status >= 500) return { status: 'unavailable' };
  let body: { success?: unknown; purchase?: GumroadPurchase };
  try {
    body = (await res.json()) as typeof body;
  } catch {
    return { status: 'unavailable' };
  }
  if (body.success !== true || !body.purchase) return { status: 'invalid' };
  const p = body.purchase;
  const purchasedAt = Date.parse(String(p.sale_timestamp ?? p.created_at ?? ''));
  if (!Number.isFinite(purchasedAt)) return { status: 'unavailable' };
  const revoked = p.refunded === true || p.chargebacked === true || (p.disputed === true && p.dispute_won !== true);
  return { status: 'valid', saleId: String(p.sale_id ?? p.id ?? ''), purchasedAt, revoked };
}
