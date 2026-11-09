// Everything that knows about YouTube's markup lives here (plus the matching selectors in
// src/sites/youtube.css). When YouTube changes its DOM, these are the files to fix.
//
// Element names and ids (`ytd-thumbnail`, `#video-title`) and href shapes (`/watch?v=`) are
// preferred over generated class names, which change more often. Selector misses fail open:
// a listing we cannot find is simply not blurred.

import type { Item, ItemKind, MediaFlags } from '../types';
import type { RegionKind, SiteAdapter } from './types';
import { hash, readText } from './util';

/** Video listings: home grid (both renderers), search results, watch-page sidebar. */
const VIDEO_HOSTS = ['ytd-rich-grid-media', 'ytd-video-renderer', 'ytd-compact-video-renderer', 'yt-lockup-view-model'];
/** Shorts shelf. Unverified against the live site: built from public markup samples. */
const SHORTS_HOSTS = ['ytm-shorts-lockup-view-model', 'ytm-shorts-lockup-view-model-v2', 'ytd-reel-item-renderer'];
/** Comment threads and replies (siblings, never nested in each other). */
const COMMENT_HOST = 'ytd-comment-view-model';

const LISTING_HOSTS = [...VIDEO_HOSTS, ...SHORTS_HOSTS];
const HOSTS = [...LISTING_HOSTS, COMMENT_HOST];
const HOST = HOSTS.join(',');
const within = (hosts: readonly string[], sel: string) => `:is(${hosts.join(',')}) ${sel}`;

const SEL = {
  /** Thumbnail containers exist before the lazy image loads, so blurring them never flashes. */
  thumbnail: 'ytd-thumbnail, yt-thumbnail-view-model',
  /** The Shorts lockup's thumbnail is a plain image inside its /shorts/ link. */
  shortThumbnail: within(
    ['ytm-shorts-lockup-view-model', 'ytm-shorts-lockup-view-model-v2'],
    'a[href^="/shorts/"]:has(img):not(:has(ytd-thumbnail, yt-thumbnail-view-model))',
  ),
  /** The title heading, in every listing renderer (a comment's <h3> is its author, so not there). */
  title: within(LISTING_HOSTS, 'h3'),
  commentText: `${COMMENT_HOST} #content-text`,
  /** Search-result description snippet (two generations of markup; never both on one element). */
  snippet: '.metadata-snippet-container, #description-text:not(.metadata-snippet-container #description-text)',
} as const;

/** Blurrable regions; the thumbnail comes first so the eye sits on it. */
const REGIONS: ReadonlyArray<readonly [RegionKind, string]> = [
  ['photo', `${SEL.thumbnail}, ${SEL.shortThumbnail}`],
  ['text', `${SEL.title}, ${SEL.snippet}, ${SEL.commentText}`],
];

const WATCH_RE = /\/watch\?(?:[^#]*&)?v=([\w-]{11})/;
const SHORTS_RE = /\/shorts\/([\w-]{11})/;
/** A comment's permalink (its timestamp) carries `lc=<commentId>`; a reply's id contains a dot. */
const COMMENT_RE = /[?&]lc=([\w.-]+)/;

const isComment = (host: Element) => host.matches(COMMENT_HOST);

function commentId(host: Element): string | null {
  for (const a of host.querySelectorAll('a[href*="lc="]')) {
    const id = COMMENT_RE.exec(a.getAttribute('href') ?? '')?.[1];
    if (id) return id;
  }
  return null;
}

function videoLink(host: Element): { id: string; short: boolean } | null {
  for (const a of host.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href') ?? '';
    const watch = WATCH_RE.exec(href)?.[1];
    if (watch) return { id: watch, short: false };
    const short = SHORTS_RE.exec(href)?.[1];
    if (short) return { id: short, short: true };
  }
  return null;
}

function readId(host: Element): string | null {
  if (isComment(host)) {
    const id = commentId(host);
    return id ? `ytc:${id}` : null;
  }
  const link = videoLink(host);
  return link ? `yt:${link.id}` : null;
}

const first = (host: Element, selectors: readonly string[]): Element | null => {
  for (const sel of selectors) {
    const el = host.querySelector(sel);
    if (el && readText(el)) return el;
  }
  return null;
};

function readTitle(host: Element): string {
  const vt = host.querySelector('#video-title');
  const fromId = readText(vt) || vt?.getAttribute('title')?.trim();
  if (fromId) return fromId;
  return readText(first(host, ['h3 a', 'a[class*="lockup-metadata"][class*="title"]', 'h3']));
}

function readAuthor(host: Element): string {
  const el = first(host, [
    'ytd-channel-name #text',
    '#channel-name a',
    '#channel-name',
    // The lockup has no channel element; its channel link (or first metadata row) carries the name.
    'a[href^="/@"]',
    'a[href^="/channel/"]',
    '[class*="metadata-row"]',
  ]);
  return readText(el).split('•')[0]!.trim();
}

function readSnippet(host: Element): string {
  return readText(first(host, ['#description-text', '.metadata-snippet-text', '.metadata-snippet-container']));
}

function extractComment(host: Element): Item {
  const author = readText(host.querySelector('#author-text'));
  const text = readText(host.querySelector('#content-text'));
  const id = commentId(host);
  return {
    id: id ? `ytc:${id}` : `h:${hash(`${author}|${text}`)}`,
    site: 'youtube',
    kind: 'comment',
    author,
    title: '',
    text,
    quoted: '',
    cardTitle: '',
    imageAlts: [],
    imageUrls: [],
    media: { hasPhoto: false, hasVideo: false, hasCard: false },
  };
}

function extract(host: Element): Item {
  if (isComment(host)) return extractComment(host);
  const link = videoLink(host);
  const kind: ItemKind = link?.short || host.matches(SHORTS_HOSTS.join(',')) ? 'short' : 'video';
  const hasPhoto = !!host.querySelector(`${SEL.thumbnail}, ${SEL.shortThumbnail}`);
  const media: MediaFlags = { hasPhoto, hasVideo: false, hasCard: false };
  const fields: Omit<Item, 'id'> = {
    site: 'youtube',
    kind,
    author: readAuthor(host),
    title: readTitle(host),
    text: readSnippet(host),
    quoted: '',
    cardTitle: '',
    imageAlts: [],
    // Built from the id, never from the lazy <img>: 480×360, inside Jev's accepted size range.
    imageUrls: link && hasPhoto ? [`https://i.ytimg.com/vi/${link.id}/hqdefault.jpg`] : [],
    media,
  };
  const id = link ? `yt:${link.id}` : `h:${hash(`${fields.author}|${fields.title}|${fields.text}`)}`;
  return { id, ...fields };
}

const isUsable = (c: string) => !!c && c !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(c);

function theme(host: HTMLElement): { fg: string; bg: string } {
  const style = getComputedStyle(host);
  const dark = document.documentElement.hasAttribute('dark');
  let fg = style.getPropertyValue('--yt-spec-text-primary').trim();
  let bg = style.getPropertyValue('--yt-spec-base-background').trim();
  if (!fg) fg = getComputedStyle(host.querySelector('h3') ?? host).color;
  if (!bg) {
    const body = document.body ? getComputedStyle(document.body).backgroundColor : '';
    bg = isUsable(body) ? body : dark ? '#0f0f0f' : '#fff';
  }
  return { fg, bg };
}

const NOUN: Record<ItemKind, string> = { tweet: 'post', video: 'video', short: 'Short', comment: 'comment' };

export const youtube: SiteAdapter = {
  site: 'youtube',
  item: HOST,
  regions: REGIONS,
  readId,
  extract,
  theme,
  // YouTube's dark theme is an attribute on <html>.
  themeAttributes: ['dark'],
  // YouTube rebinds existing nodes to new videos by rewriting their links.
  observe: { attributes: true, attributeFilter: ['href'] },
  navigationEvents: ['yt-navigate-finish', 'yt-page-data-updated'],
  hoverEvents: ['mouseover', 'mouseenter', 'pointerover', 'pointerenter', 'mousemove'],
  // Thumbnail hover buttons (Watch later, Add to queue) sit top-right.
  revealedCorner: 'left',
  label: (kind, mode) => (mode === 'hide' ? `Hide ${NOUN[kind]}` : mode === 'showMedia' ? 'Show thumbnail' : `Show ${NOUN[kind]}`),
};
