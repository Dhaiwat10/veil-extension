// Typed access to chrome.storage.local. Defaults live here so every context agrees on them.

import { DEFAULT_MUTES, topicItem } from './presets';
import type { DailyStats, KeyStatus, LocalStore, MuteItem, PassState, QuotaState, Settings, Site } from './types';

export const DEFAULT_SETTINGS: Settings = { enabled: true, sensitivity: 'balanced', scanImages: true, mutes: [...DEFAULT_MUTES], sites: { x: true, youtube: true } };

export function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

type PublicKey = Exclude<keyof LocalStore, 'apiKey' | 'installId'>;

/** Reads non-secret keys with defaults applied. */
export async function readPublic<K extends PublicKey>(keys: readonly K[]): Promise<Pick<LocalStore, K>> {
  const raw = (await chrome.storage.local.get([...keys])) as Partial<LocalStore>;
  const out: Partial<Record<PublicKey, unknown>> = {};
  for (const key of keys) out[key] = withDefault(key, raw[key]);
  return out as Pick<LocalStore, K>;
}

function withDefault(key: PublicKey, value: unknown): unknown {
  switch (key) {
    case 'settings': {
      const v = (value ?? {}) as Partial<Settings>;
      const mutes = Array.isArray(v.mutes) ? normalizeMutes(v.mutes) : DEFAULT_SETTINGS.mutes;
      return {
        enabled: v.enabled ?? DEFAULT_SETTINGS.enabled,
        sensitivity: v.sensitivity ?? DEFAULT_SETTINGS.sensitivity,
        scanImages: v.scanImages ?? DEFAULT_SETTINGS.scanImages,
        mutes,
        sites: {
          x: v.sites?.x !== false,
          youtube: v.sites?.youtube !== false,
        },
      } satisfies Settings;
    }
    case 'keyStatus':
      return (value as KeyStatus | undefined) ?? 'unset';
    case 'stats': {
      const stats = value as DailyStats | undefined;
      return stats && stats.day === today() ? stats : { day: today(), hidden: 0 };
    }
    case 'quota': {
      const q = value as QuotaState | undefined;
      if (!q || typeof q.resetAt !== 'number') return NO_QUOTA;
      return { ...q, exhausted: quotaExhausted(q) } satisfies QuotaState;
    }
    case 'welcomedAt':
    case 'passEnded':
    case 'checkoutAt':
      return typeof value === 'number' ? value : 0;
    case 'pass': {
      const p = value as PassState | null | undefined;
      return p && typeof p.expiresAt === 'number' && p.expiresAt > Date.now() ? { expiresAt: p.expiresAt, devices: Array.isArray(p.devices) ? p.devices : [] } : null;
    }
  }
}

const NO_QUOTA: QuotaState = { used: 0, limit: 0, resetAt: 0, exhausted: false };

/** True while the server's daily limit applies; false once its reset time has passed. */
export function quotaExhausted(q: Pick<QuotaState, 'exhausted' | 'resetAt'>, now = Date.now()): boolean {
  return q.exhausted && now < q.resetAt;
}

export async function updateSettings(patch: Partial<Settings>): Promise<Settings> {
  const { settings } = await readPublic(['settings']);
  const next = { ...settings, ...patch };
  await chrome.storage.local.set({ settings: next });
  return next;
}

/** Service worker and options page only. */
export async function readApiKey(): Promise<string> {
  const { apiKey } = (await chrome.storage.local.get('apiKey')) as Partial<LocalStore>;
  return typeof apiKey === 'string' ? apiKey.trim() : '';
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Service worker only. A random UUID created on first use; it identifies this install's daily allowance. */
export async function readInstallId(): Promise<string> {
  const { installId } = (await chrome.storage.local.get('installId')) as Partial<LocalStore>;
  if (typeof installId === 'string' && UUID.test(installId)) return installId;
  const id = crypto.randomUUID();
  await chrome.storage.local.set({ installId: id });
  return id;
}

/**
 * Re-derives every item's id from its label, so ids always match the current presets
 * (and items saved by older versions, like the old built-in GTA 6 row, keep working).
 */
function normalizeMutes(raw: unknown[]): MuteItem[] {
  const out: MuteItem[] = [];
  for (const m of raw) {
    const x = m as Partial<MuteItem> | null;
    if (!x || typeof x.label !== 'string') continue;
    const item = topicItem(x.label);
    if (!item || out.some((o) => o.id === item.id)) continue;
    out.push({ ...item, enabled: x.enabled !== false });
  }
  return out;
}

/** On, with at least one muted item switched on. */
export function anyEnabled(settings: Settings): boolean {
  return settings.enabled && settings.mutes.some((m) => m.enabled);
}

/**
 * True when the extension should do anything at all in the feed. No key is needed (our server
 * classifies then); only an own key that TypeSafe rejected switches it off. With `site`, that
 * site's switch must be on too.
 */
export function isActive(settings: Settings, keyStatus: KeyStatus, site?: Site): boolean {
  return anyEnabled(settings) && keyStatus !== 'rejected' && (site === undefined || settings.sites[site]);
}
