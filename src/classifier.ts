// Pure classification logic shared by the service worker and the eval harness.
// item fields -> request body, response -> scores, scores + rules -> verdict.
// No I/O here: the HTTP call lives in jev.ts, image fetching in images.ts.

import type {
  ClassifierInput,
  JevImageAsset,
  JevNoulQuestion,
  JevRequest,
  JevResponse,
  JsonObject,
  MediaFlags,
  NoulSpec,
  Preset,
  Scores,
  Sensitivity,
  Verdict,
} from './types';

export const JEV_MODEL = 'jev-latest';

/** Question ids are ours; they come back as keys in `answers`. */
export const Q = {
  aboutTopic: 'about_topic',
  spoiler: 'spoiler',
  imageSpoiler: 'image_spoiler',
} as const;

const LIMITS = { title: 200, text: 1200, quoted: 800, card: 240, alt: 300, alts: 4 } as const;

function clip(value: string, max: number): string {
  const s = value.replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** Each preset in a request gets its own slot: `state.topics.m0`, questions `m0_spoiler`, … */
const slot = (i: number) => `m${i}`;
const qid = (i: number, q: string) => `${slot(i)}_${q}`;

/** Presets are written against `state.topic`; point them at their own slot in a shared request. */
function bind(spec: NoulSpec, i: number): JevNoulQuestion {
  const ref = `state.topics.${slot(i)}`;
  const swap = (s: string) => s.replaceAll('state.topic', ref);
  return {
    type: 'noul',
    instructions: swap(spec.instructions),
    criteria: { true: swap(spec.criteria.true), false: swap(spec.criteria.false) },
  };
}

/**
 * Builds one request asking every preset's questions about one item (tweet, video listing,
 * Short or comment). Jev answers all questions in parallel against the same state, so muting
 * several topics costs barely any extra latency. State is structured JSON rather than prose so
 * text inside a post cannot pose as part of the prompt.
 */
export function buildRequest(
  presets: Preset | readonly Preset[],
  item: ClassifierInput,
  images: readonly JevImageAsset[] = [],
): JevRequest {
  const list = Array.isArray(presets) ? presets : [presets as Preset];
  const t: JsonObject = { kind: item.kind, author: clip(item.author, 64) };
  if (item.title.trim()) t.title = clip(item.title, LIMITS.title);
  // A tweet always carries its text (even empty); a video listing only when it has a snippet.
  if (item.text.trim() || !item.title.trim()) t.text = clip(item.text, LIMITS.text);
  if (item.quoted.trim()) t.quoted = clip(item.quoted, LIMITS.quoted);
  if (item.cardTitle.trim()) t.card = clip(item.cardTitle, LIMITS.card);
  const alts = item.imageAlts.map((a) => clip(a, LIMITS.alt)).filter(Boolean).slice(0, LIMITS.alts);
  if (alts.length) t.image_alt = alts;

  const topics: JsonObject = {};
  const questions: Record<string, JevNoulQuestion> = {};
  list.forEach((preset, i) => {
    topics[slot(i)] = preset.topic;
    questions[qid(i, Q.spoiler)] = bind(preset.questions.spoiler, i);
    // For a muted topic the topic question *is* the hide question, so it isn't asked twice.
    if (preset.kind === 'spoilers') questions[qid(i, Q.aboutTopic)] = bind(preset.questions.about_topic, i);
    if (images.length) questions[qid(i, Q.imageSpoiler)] = bind(preset.questions.image_spoiler, i);
  });

  const req: JevRequest = { model: JEV_MODEL, state: { topics, post: t }, questions };
  if (images.length) {
    const refs = images.map((_, i) => `img-${i}`);
    t.images = refs;
    req.assets = Object.fromEntries(refs.map((ref, i) => [ref, images[i]!]));
  }
  return req;
}

export class BadResponseError extends Error {
  override name = 'BadResponseError';
}

function readNoul(res: JevResponse, id: string): number | undefined {
  const a = res.answers?.[id];
  if (!a || a.type !== 'noul' || !('noul' in a)) return undefined;
  const n = a.noul;
  return typeof n === 'number' && Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : undefined;
}

/** Scores for each preset, in the order passed to buildRequest. Throws if a required answer is missing. */
export function parseResponses(res: JevResponse, presets: readonly Preset[], askedImages: boolean): Scores[] {
  return presets.map((preset, i) => {
    const spoiler = readNoul(res, qid(i, Q.spoiler));
    const aboutTopic = preset.kind === 'spoilers' ? readNoul(res, qid(i, Q.aboutTopic)) : spoiler;
    if (aboutTopic === undefined || spoiler === undefined) {
      throw new BadResponseError('Response is missing a noul answer');
    }
    const scores: Scores = { aboutTopic, spoiler };
    if (askedImages) {
      const imageSpoiler = readNoul(res, qid(i, Q.imageSpoiler));
      if (imageSpoiler !== undefined) scores.imageSpoiler = imageSpoiler;
    }
    return scores;
  });
}

/** Single-preset convenience for the eval harness. */
export function parseResponse(res: JevResponse, preset: Preset, askedImages: boolean): Scores {
  return parseResponses(res, [preset], askedImages)[0]!;
}

export interface Scored {
  preset: Preset;
  scores: Scores;
}

/**
 * The rules. Kept separate from requests so a sensitivity change re-uses cached scores.
 * An item is hidden if any muted topic says so; on-topic media is blurred for spoiler presets.
 */
export function decideAll(entries: readonly Scored[], media: MediaFlags, sensitivity: Sensitivity): Verdict {
  for (const { preset, scores } of entries) {
    const threshold = preset.thresholds.spoiler[sensitivity];
    if (scores.spoiler >= threshold || (scores.imageSpoiler ?? 0) >= threshold) return { kind: 'spoiler' };
  }

  const blur = { photo: false, video: false, card: false };
  for (const { preset, scores } of entries) {
    if (preset.kind !== 'spoilers' || scores.aboutTopic < preset.thresholds.topic) continue;
    // Photos (and video posters) that were looked at and judged safe can be shown.
    blur.photo ||= media.hasPhoto && scores.imageSpoiler === undefined;
    // A poster frame says little about the rest of a video, so on-topic video stays blurred.
    blur.video ||= media.hasVideo;
    // Link-card thumbnails are not sent to the model, so they follow the plain media rule.
    blur.card ||= media.hasCard;
  }
  if (blur.photo || blur.video || blur.card) return { kind: 'media', blur };

  return { kind: 'clear' };
}

export function decide(scores: Scores, media: MediaFlags, sensitivity: Sensitivity, preset: Preset): Verdict {
  return decideAll([{ preset, scores }], media, sensitivity);
}

/** Convenience for the eval harness: is this item's text hidden at this sensitivity? */
export function isHidden(scores: Scores, sensitivity: Sensitivity, preset: Preset): boolean {
  return decide(scores, { hasPhoto: false, hasVideo: false, hasCard: false }, sensitivity, preset).kind === 'spoiler';
}
