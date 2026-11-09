// Request validation for POST /v1/classify. Anything unexpected is a 400; nothing is coerced
// except missing optional post fields, which default to empty.

import type { ClassifierInput, ItemKind, JevImageAsset, ServerClassifyRequest } from '../../src/types';

export const MAX_BODY_BYTES = 1.5 * 1024 * 1024;
export const MAX_TOPIC_CHARS = 60;
export const MAX_IMAGES = 2;
export const MAX_IMAGE_BYTES = 600 * 1024;
const MAX_ALTS = 8;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const KINDS: readonly ItemKind[] = ['tweet', 'video', 'short', 'comment'];
const POST_STRINGS = ['author', 'title', 'text', 'quoted', 'cardTitle'] as const;

export class ValidationError extends Error {
  override name = 'ValidationError';
}

function fail(detail: string): never {
  throw new ValidationError(detail);
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Decoded size of a padded base64 string. */
export function base64Bytes(s: string): number {
  const padding = s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0;
  return (s.length / 4) * 3 - padding;
}

function post(raw: unknown): ClassifierInput {
  if (!isObject(raw)) fail('post must be an object');
  if (typeof raw.kind !== 'string' || !KINDS.includes(raw.kind as ItemKind)) fail('post.kind is invalid');
  const out: ClassifierInput = { kind: raw.kind as ItemKind, author: '', title: '', text: '', quoted: '', cardTitle: '', imageAlts: [] };
  for (const field of POST_STRINGS) {
    const v = raw[field];
    if (v === undefined) continue;
    if (typeof v !== 'string') fail(`post.${field} must be a string`);
    out[field] = v;
  }
  if (raw.imageAlts !== undefined) {
    const alts = raw.imageAlts;
    if (!Array.isArray(alts) || alts.length > MAX_ALTS || !alts.every((a) => typeof a === 'string')) {
      fail('post.imageAlts must be up to 8 strings');
    }
    out.imageAlts = alts as string[];
  }
  return out;
}

function topics(raw: unknown, maxTopics: number): string[] {
  if (!Array.isArray(raw) || raw.length === 0) fail('topics must be a non-empty array');
  if (raw.length > maxTopics) fail(`at most ${maxTopics} topics`);
  return raw.map((t) => {
    if (typeof t !== 'string' || !t.trim()) fail('each topic must be a non-empty string');
    if (t.length > MAX_TOPIC_CHARS) fail(`each topic must be at most ${MAX_TOPIC_CHARS} characters`);
    return t;
  });
}

function image(raw: unknown): JevImageAsset {
  if (!isObject(raw) || raw.type !== 'image') fail('image.type must be "image"');
  if (raw.format !== 'jpg' && raw.format !== 'png') fail('image.format must be jpg or png');
  const data = raw.data_base64;
  if (typeof data !== 'string' || !data || data.length % 4 !== 0 || !BASE64.test(data)) fail('image.data_base64 must be base64');
  if (base64Bytes(data) > MAX_IMAGE_BYTES) fail('image is larger than 600 KB');
  return { type: 'image', format: raw.format, data_base64: data };
}

export function validate(body: unknown, maxTopics: number): ServerClassifyRequest {
  if (!isObject(body)) fail('body must be a JSON object');
  if (typeof body.install !== 'string' || !UUID.test(body.install)) fail('install must be a UUID');
  const req: ServerClassifyRequest = { install: body.install.toLowerCase(), post: post(body.post), topics: topics(body.topics, maxTopics) };
  if (body.images !== undefined) {
    if (!Array.isArray(body.images) || body.images.length > MAX_IMAGES) fail(`images must be an array of at most ${MAX_IMAGES}`);
    if (body.images.length) req.images = body.images.map(image);
  }
  return req;
}
