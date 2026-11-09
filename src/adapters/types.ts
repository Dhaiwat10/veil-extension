// The contract between the site-neutral core (src/core/content.ts) and one site's markup.
// Everything a site's DOM decides lives in its adapter; the core only knows hosts and regions.

import type { Item, ItemKind, Site } from '../types';

/** Blurrable parts of a post. `photo` covers X photos and YouTube thumbnails. */
export type RegionKind = 'text' | 'photo' | 'video' | 'card';

export interface SiteAdapter {
  site: Site;
  /**
   * Selector for the leaf element that holds one post (the "host"). The core sets its `data-nsa*`
   * attributes on it and appends at most one button to it. A host nested inside another host is skipped.
   */
  item: string;
  /** Blurrable regions inside a host, in the order the reveal icon prefers to sit on them. */
  regions: ReadonlyArray<readonly [RegionKind, string]>;
  /** The post's id, cheap enough to run on every mutation. Null when the markup has none (yet). */
  readId(host: Element): string | null;
  /** Full extraction for classification. `id` must equal `readId(host)` when that is non-null. */
  extract(host: Element): Item;
  /** Colours for the reveal button, taken from the site's own theme. */
  theme(host: HTMLElement): { fg: string; bg: string };
  /** Attributes on <html> / <body> whose change means the site switched theme. */
  themeAttributes: readonly string[];
  /** Extra MutationObserver options, e.g. YouTube rebinds nodes by rewriting `href`. */
  observe?: Pick<MutationObserverInit, 'attributes' | 'attributeFilter'>;
  /** Window events after which the whole page is re-scanned (SPA navigations). */
  navigationEvents?: readonly string[];
  /** Hover events swallowed in capture over blurred posts, so the site never starts a hover preview. */
  hoverEvents?: readonly string[];
  /** Which corner of the anchor region holds the eye once a post is revealed. Default `right`. */
  revealedCorner?: 'left' | 'right';
  /** Accessible label for the reveal button. */
  label(kind: ItemKind, mode: 'show' | 'showMedia' | 'hide'): string;
}
