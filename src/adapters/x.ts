// Everything that knows about X's markup lives here. When X changes its DOM, this is the file to fix.

import type { Item, MediaFlags } from '../types';
import type { RegionKind, SiteAdapter } from './types';
import { hash, readText } from './util';

const SEL = {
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

/** Blurrable regions, in the order the reveal icon prefers to sit on them. */
const REGIONS: ReadonlyArray<readonly [RegionKind, string]> = [
  ['text', SEL.text],
  ['photo', SEL.photo],
  ['video', SEL.video],
  ['card', SEL.card],
];

const STATUS_RE = /\/status(?:es)?\/(\d+)/;

/** The tweet's own status id. Prefers the timestamp link, which X renders for the main tweet first. */
function readTweetId(article: Element): string | null {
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

const GENERIC_ALT = new Set(['image', 'imagen', 'bild', 'photo', 'embedded video', 'gif']);

function readMediaFlags(article: Element): MediaFlags {
  const photos = [...article.querySelectorAll(SEL.photo)].filter((p) => !p.querySelector(SEL.video));
  return {
    hasPhoto: photos.length > 0,
    hasVideo: !!article.querySelector(SEL.video),
    hasCard: !!article.querySelector(SEL.card),
  };
}

function extractTweet(article: Element): Item {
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

function themeColors(article: HTMLElement): { fg: string; bg: string } {
  const ref = article.querySelector(`${SEL.userName} span`) ?? article.querySelector(SEL.text) ?? article;
  const fg = getComputedStyle(ref).color;
  let bg = document.body ? getComputedStyle(document.body).backgroundColor : '';
  if (!bg || bg === 'transparent' || /rgba\(.*,\s*0\)$/.test(bg)) {
    const [r = 0, g = 0, b = 0] = (fg.match(/\d+(\.\d+)?/g) ?? []).map(Number);
    bg = 0.299 * r + 0.587 * g + 0.114 * b > 128 ? '#000' : '#fff';
  }
  return { fg, bg };
}

export const x: SiteAdapter = {
  site: 'x',
  item: SEL.article,
  regions: REGIONS,
  readId: readTweetId,
  extract: extractTweet,
  theme: themeColors,
  // X switches light / dim / dark by restyling <html> and <body>.
  themeAttributes: ['class', 'style', 'data-theme'],
  label: (_kind, mode) => (mode === 'hide' ? 'Hide tweet' : mode === 'showMedia' ? 'Show media' : 'Show tweet'),
};
