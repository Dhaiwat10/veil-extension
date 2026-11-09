// Typed access to chrome.storage.local. Defaults live here so every context agrees on them.

import { GTA6_ITEM } from './presets';
import type { DailyStats, KeyStatus, LocalStore, MuteItem, Settings } from './types';

export const DEFAULT_SETTINGS: Settings = { sensitivity: 'balanced', scanImages: true, mutes: [GTA6_ITEM] };

export function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

type PublicKey = Exclude<keyof LocalStore, 'apiKey'>;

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
      const mutes = Array.isArray(v.mutes) ? v.mutes.filter(isMuteItem) : DEFAULT_SETTINGS.mutes;
      return {
        sensitivity: v.sensitivity ?? DEFAULT_SETTINGS.sensitivity,
        scanImages: v.scanImages ?? DEFAULT_SETTINGS.scanImages,
        mutes,
      } satisfies Settings;
    }
    case 'keyStatus':
      return (value as KeyStatus | undefined) ?? 'unset';
    case 'stats': {
      const stats = value as DailyStats | undefined;
      return stats && stats.day === today() ? stats : { day: today(), hidden: 0 };
    }
  }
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

function isMuteItem(m: unknown): m is MuteItem {
  const x = m as MuteItem | null;
  return !!x && typeof x.id === 'string' && typeof x.label === 'string' && (x.kind === 'gta6' || x.kind === 'topic');
}

export function anyEnabled(settings: Settings): boolean {
  return settings.mutes.some((m) => m.enabled);
}

/** True when the extension should do anything at all in the feed. */
export function isActive(settings: Settings, keyStatus: KeyStatus): boolean {
  return anyEnabled(settings) && keyStatus !== 'unset' && keyStatus !== 'rejected';
}
