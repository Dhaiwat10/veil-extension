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

// ---------------------------------------------------------------------------
// Colour contrast for the reveal button
// ---------------------------------------------------------------------------

/** Parses `#rgb`, `#rrggbb(aa)` and `rgb()/rgba()` into 0–255 channels; null for anything else. */
function parseColor(c: string): [number, number, number] | null {
  const s = c.trim();
  const hex = /^#([\da-f]{3}|[\da-f]{6}|[\da-f]{8})$/i.exec(s)?.[1];
  if (hex) {
    const h = hex.length === 3 ? [...hex].map((d) => d + d).join('') : hex.slice(0, 6);
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
  }
  const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(s);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function luminance([r, g, b]: [number, number, number]): number {
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/**
 * Keeps the site's colours when they contrast enough (WCAG 4.5:1), otherwise picks black or
 * white text for the background. Guards against a theme whose colours resolve unexpectedly.
 */
export function readable({ fg, bg }: { fg: string; bg: string }): { fg: string; bg: string } {
  const b = parseColor(bg);
  if (!b) return { fg, bg };
  const lb = luminance(b);
  const f = parseColor(fg);
  if (f) {
    const lf = luminance(f);
    const ratio = (Math.max(lf, lb) + 0.05) / (Math.min(lf, lb) + 0.05);
    if (ratio >= 4.5) return { fg, bg };
  }
  return { fg: lb > 0.4 ? '#0f1419' : '#f7f9f9', bg };
}

/** Whether a background colour is dark; null when it cannot be parsed. */
export function isDarkColor(c: string): boolean | null {
  const rgb = parseColor(c);
  return rgb ? luminance(rgb) <= 0.4 : null;
}
