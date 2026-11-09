// Small DOM helpers shared by the site adapters.

/** Text content including emoji, which X and YouTube render as <img alt="…">. */
export function readText(el: Element | null | undefined): string {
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

/** Cheap stable hash for posts without a permalink (ads, some embeds). */
export function hash(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}
