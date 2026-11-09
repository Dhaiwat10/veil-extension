// Everything that knows about X's markup lives here. When X changes its DOM, this is the file to fix.

import type { Item, MediaFlags } from './types';

export const SEL = {
  article: 'article[data-testid="tweet"]',
  text: '[data-testid="tweetText"]',
  photo: '[data-testid="tweetPhoto"]',
  video: '[data-testid="videoPlayer"]',
  card: '[data-testid="card.wrapper"]',
  userName: '[data-testid="User-Name"]',
  permalink: 'a[href*="/status/"]',
  /** X wraps a quoted tweet in a focusable div with role="link". */
  quote: 'div[role="link"]',
} as const;

export type RegionKind = 'text' | 'photo' | 'video' | 'card';

/** Blurrable regions, in the order the reveal icon prefers to sit on them. */
export const REGIONS: ReadonlyArray<readonly [RegionKind, string]> = [
  ['text', SEL.text],
  ['photo', SEL.photo],
  ['video', SEL.video],
  ['card', SEL.card],
];
export const REGION_SELECTOR = REGIONS.map(([, s]) => s).join(',');

export function regionKind(el: Element): RegionKind | null {
  for (const [kind, sel] of REGIONS) if (el.matches(sel)) return kind;
  return null;
}

const STATUS_RE = /\/status(?:es)?\/(\d+)/;

/** The tweet's own status id. Prefers the timestamp link, which X renders for the main tweet first. */
export function readTweetId(article: Element): string | null {
  const links = article.querySelectorAll<HTMLAnchorElement>(SEL.permalink);
  let fallback: string | null = null;
  for (const a of links) {
    const id = STATUS_RE.exec(a.getAttribute('href') ?? '')?.[1];
    if (!id) continue;
    if (a.querySelector('time')) return id;
    fallback ??= id;
  }
  return fallback;
}

/** Text content including emoji, which X renders as <img alt="…">. */
function readText(el: Element | null | undefined): string {
  if (!el) return '';
  let out = '';
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === Node.TEXT_NODE) out += n.nodeValue ?? '';
    else if (n instanceof HTMLImageElement && n.alt) out += n.alt;
    else if (n instanceof HTMLBRElement) out += '\n';
  }
  return out.replace(/[ \t]+/g, ' ').trim();
}

function readAuthor(article: Element): string {
  const name = article.querySelector(SEL.userName);
  if (!name) return '';
  for (const span of name.querySelectorAll('span')) {
    const t = span.textContent?.trim() ?? '';
    if (/^@\w{1,15}$/.test(t)) return t;
  }
  const href = name.querySelector('a[href^="/"]')?.getAttribute('href') ?? '';
  return href ? `@${href.slice(1).split('/')[0]}` : '';
}

function isInQuote(el: Element, article: Element): boolean {
  const quote = el.parentElement?.closest(SEL.quote);
  return !!quote && article.contains(quote);
}

/** Cheap stable hash for tweets without a permalink (ads, some embeds). */
function hash(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

const GENERIC_ALT = new Set(['image', 'imagen', 'bild', 'photo', 'embedded video', 'gif']);

export function readMediaFlags(article: Element): MediaFlags {
  const photos = [...article.querySelectorAll(SEL.photo)].filter((p) => !p.querySelector(SEL.video));
  return {
    hasPhoto: photos.length > 0,
    hasVideo: !!article.querySelector(SEL.video),
    hasCard: !!article.querySelector(SEL.card),
  };
}

export function extractTweet(article: Element): Item {
  const texts = [...article.querySelectorAll(SEL.text)];
  const main = texts.find((t) => !isInQuote(t, article)) ?? texts[0];
  const quoted = texts.find((t) => t !== main);

  const card = article.querySelector(SEL.card);
  const imageAlts: string[] = [];
  const imageUrls: string[] = [];

  for (const img of article.querySelectorAll<HTMLImageElement>(`${SEL.photo} img`)) {
    const alt = img.alt.trim();
    if (alt && !GENERIC_ALT.has(alt.toLowerCase())) imageAlts.push(alt);
    if (img.src) imageUrls.push(img.src);
  }
  for (const v of article.querySelectorAll<HTMLVideoElement>(`${SEL.video} video[poster]`)) {
    if (v.poster) imageUrls.push(v.poster);
  }

  const fields: Omit<Item, 'id'> = {
    site: 'x',
    kind: 'tweet',
    author: readAuthor(article),
    title: '',
    text: readText(main),
    quoted: readText(quoted),
    cardTitle: card ? readText(card).slice(0, 300) : '',
    imageAlts,
    imageUrls: [...new Set(imageUrls)],
    media: readMediaFlags(article),
  };
  const id = readTweetId(article) ?? `h:${hash(`${fields.author}|${fields.text}|${fields.quoted}|${fields.cardTitle}`)}`;
  return { id, ...fields };
}

/** True when the article has nothing we would ever blur. */
export function hasBlurrableContent(article: Element): boolean {
  return !!article.querySelector(REGION_SELECTOR);
}
