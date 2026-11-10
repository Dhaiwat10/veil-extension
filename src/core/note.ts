// The one note the extension ever adds to a page: shown on every page load where a post stays
// blurred because today's free limit is reached, so nobody is left wondering why their feed is
// blurred. Bottom-right, quiet, and it stays until the user closes it (for that page load).
//
// It lives in a closed shadow root on a fixed host with inline !important positioning, so the
// site's CSS cannot reach in and ours cannot leak out.

const TITLE = 'Daily free limit reached';
const BODY = 'New posts stay blurred so nothing slips through. Open Veil to get the GTA 6 Pass or turn it off.';
const FAIR_USE_TITLE = "Today's fair-use limit reached";
const FAIR_USE_BODY = 'New posts stay blurred until it resets. Open Veil to turn it off for now.';

const CSS = `
:host { all: initial; }
.note {
  --bg: #ffffff; --text: #111214; --text-2: #6b6f76; --border: rgb(0 0 0 / 0.08); --hover: rgb(0 0 0 / 0.05);
  --shadow: 0 1px 2px rgb(0 0 0 / 0.06), 0 8px 24px rgb(0 0 0 / 0.1);
  --accent: #5e6ad2;
  display: flex; align-items: flex-start; gap: 10px;
  box-sizing: border-box; width: max-content; max-width: min(340px, calc(100vw - 32px));
  padding: 11px 8px 12px 12px;
  border: 1px solid var(--border); border-radius: 8px;
  background: var(--bg); color: var(--text); box-shadow: var(--shadow);
  font: 400 13px/1.45 "Inter Variable", "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  letter-spacing: -0.003em; -webkit-font-smoothing: antialiased;
  opacity: 0; transform: translateY(4px);
  transition: opacity 150ms cubic-bezier(0.25, 0.1, 0.25, 1), transform 150ms cubic-bezier(0.25, 0.1, 0.25, 1);
}
.note[data-theme="dark"] {
  --bg: #17181a; --text: #f7f8f8; --text-2: #8a8f98; --border: rgb(255 255 255 / 0.09); --hover: rgb(255 255 255 / 0.06);
  --shadow: 0 1px 2px rgb(0 0 0 / 0.4), 0 8px 24px rgb(0 0 0 / 0.35);
  --accent: #7c83fd;
}
.note[data-open] { opacity: 1; transform: none; }
.logo { flex: none; width: 20px; height: 20px; margin-top: 1px; }
.logo svg { width: 20px; height: 20px; }
.copy { display: grid; gap: 2px; padding-top: 1px; }
.title { margin: 0; font-weight: 590; letter-spacing: -0.008em; }
.body { margin: 0; color: var(--text-2); }
button {
  all: unset; flex: none; display: grid; place-items: center; width: 22px; height: 22px; margin-top: -1px;
  border-radius: 5px; color: var(--text-2); cursor: pointer;
}
button:hover { background: var(--hover); color: var(--text); }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
svg { width: 13px; height: 13px; display: block; }
@media (prefers-reduced-motion: reduce) { .note { transition: none; transform: none; } }
`;

/** The Veil glyph, same as the toolbar icon: an eye on a dark tile with the accent pupil. */
const LOGO =
  '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect width="24" height="24" rx="6" fill="#111214"/>' +
  '<rect x=".5" y=".5" width="23" height="23" rx="5.5" stroke="rgb(255 255 255 / .1)"/>' +
  '<path d="M4.5 12c2-3.7 4.6-5.5 7.5-5.5s5.5 1.8 7.5 5.5c-2 3.7-4.6 5.5-7.5 5.5S6.5 15.7 4.5 12Z" stroke="#f7f8f8" stroke-width="1.6" stroke-linejoin="round"/>' +
  '<circle cx="12" cy="12" r="2.6" fill="#7c83fd"/></svg>';

const CLOSE =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="m7 7 10 10M17 7 7 17"/></svg>';

/** Shows the note until the user closes it; returns a function that removes it at once. */
export function showQuotaNote(dark: boolean, onClose: () => void, fairUse = false): () => void {
  const host = document.createElement('div');
  const pin: Record<string, string> = {
    all: 'initial',
    position: 'fixed',
    right: '16px',
    bottom: '16px',
    'z-index': '2147483647',
    display: 'block',
  };
  for (const [prop, value] of Object.entries(pin)) host.style.setProperty(prop, value, 'important');

  const shadow = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = CSS;
  const note = document.createElement('div');
  note.className = 'note';
  note.dataset.theme = dark ? 'dark' : 'light';
  note.setAttribute('role', 'status');
  note.setAttribute('aria-live', 'polite');
  const logo = document.createElement('span');
  logo.className = 'logo';
  logo.innerHTML = LOGO;
  const copy = document.createElement('div');
  copy.className = 'copy';
  const title = document.createElement('p');
  title.className = 'title';
  title.textContent = fairUse ? FAIR_USE_TITLE : TITLE;
  const body = document.createElement('p');
  body.className = 'body';
  body.textContent = fairUse ? FAIR_USE_BODY : BODY;
  copy.append(title, body);
  const close = document.createElement('button');
  close.type = 'button';
  close.setAttribute('aria-label', 'Close');
  close.title = 'Close';
  close.innerHTML = CLOSE;
  note.append(logo, copy, close);
  shadow.append(style, note);

  let gone = false;
  const remove = () => {
    if (gone) return;
    gone = true;
    host.remove();
  };
  const dismiss = () => {
    if (gone) return;
    onClose();
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    note.removeAttribute('data-open');
    if (reduced) remove();
    else setTimeout(remove, 160);
  };

  // Clicks and keys inside the note stay inside it (the site never sees them).
  for (const type of ['click', 'pointerdown', 'mousedown', 'keydown']) host.addEventListener(type, (e) => e.stopPropagation());
  close.addEventListener('click', dismiss);

  document.documentElement.append(host);
  // Forcing a style flush before opening lets the fade-in run without waiting for animation
  // frames, which a background tab does not get.
  void note.offsetWidth;
  note.setAttribute('data-open', '');
  return remove;
}
