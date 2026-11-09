// Optional image path (Jev image input is experimental and untested against the live API).
// Fetches up to two post images (X photos, YouTube thumbnails) in the service worker, fits them into Jev's accepted size
// range, and returns them as base64 assets. Every failure degrades to "no image" rather than
// failing the tweet; the caller falls back to text-only if the image request itself fails.

import type { JevImageAsset } from './types';

export const MAX_IMAGES = 2;
const MIN_SIDE = 280;
const MAX_SIDE = 1568;
const FETCH_TIMEOUT_MS = 2500;
const MAX_BYTES = 4 * 1024 * 1024;

const YT_THUMB_RE = /^\/vi(?:_webp)?\/([\w-]{11})\//;

/** Only X's and YouTube's image CDNs, over https. Anything else is ignored. */
export function normalizeImageUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (url.hostname === 'i.ytimg.com') {
    // Any thumbnail variant becomes hqdefault.jpg: 480×360 JPEG, exists for every video.
    const id = YT_THUMB_RE.exec(url.pathname)?.[1];
    return id ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : null;
  }
  if (url.hostname !== 'pbs.twimg.com') return null;
  // `name=small` is ~680 px on the long side, inside Jev's range and cheap to transfer.
  url.searchParams.set('format', 'jpg');
  url.searchParams.set('name', 'small');
  return url.toString();
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Scale factor that brings both sides into [MIN_SIDE, MAX_SIDE], or null if the aspect ratio makes that impossible. */
function fitScale(w: number, h: number): number | null {
  const short = Math.min(w, h);
  const long = Math.max(w, h);
  if (short >= MIN_SIDE && long <= MAX_SIDE) return 1;
  const scale = long > MAX_SIDE ? MAX_SIDE / long : MIN_SIDE / short;
  if (short * scale < MIN_SIDE || long * scale > MAX_SIDE) return null;
  return scale;
}

async function loadAsset(url: string): Promise<JevImageAsset | null> {
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), credentials: 'omit' });
  if (!res.ok) return null;
  const blob = await res.blob();
  if (blob.size === 0 || blob.size > MAX_BYTES) return null;

  const bitmap = await createImageBitmap(blob);
  try {
    const scale = fitScale(bitmap.width, bitmap.height);
    if (scale === null) return null;

    const isJpeg = blob.type === 'image/jpeg';
    const isPng = blob.type === 'image/png';
    if (scale === 1 && (isJpeg || isPng)) {
      return { type: 'image', format: isPng ? 'png' : 'jpg', data_base64: toBase64(new Uint8Array(await blob.arrayBuffer())) };
    }

    // Resize (or transcode an unexpected format) to JPEG with OffscreenCanvas.
    const w = Math.round(bitmap.width * scale);
    const h = Math.round(bitmap.height * scale);
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, w, h);
    const out = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
    return { type: 'image', format: 'jpg', data_base64: toBase64(new Uint8Array(await out.arrayBuffer())) };
  } finally {
    bitmap.close();
  }
}

/** Loads up to MAX_IMAGES usable assets. Never throws. */
export async function loadImageAssets(urls: readonly string[]): Promise<JevImageAsset[]> {
  const targets = [...new Set(urls.map(normalizeImageUrl).filter((u): u is string => u !== null))].slice(0, MAX_IMAGES);
  const results = await Promise.allSettled(targets.map(loadAsset));
  return results.flatMap((r) => (r.status === 'fulfilled' && r.value ? [r.value] : []));
}
