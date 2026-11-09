// The one note the extension ever adds to a page: shown the first time a post stays blurred
// because today's free limit is reached. Bottom-right, quiet, gone after a few seconds.
//
// It lives in a closed shadow root on a fixed host with inline !important positioning, so the
// site's CSS cannot reach in and ours cannot leak out.

const TEXT = 'Daily free limit reached. New posts stay blurred. Open No Spoilers Ahead for options.';
const VISIBLE_MS = 6000;

const CSS = `
:host { all: initial; }
.note {
  --bg: #ffffff; --text: #111214; --text-2: #6b6f76; --border: rgb(0 0 0 / 0.08); --hover: rgb(0 0 0 / 0.05);
  --shadow: 0 1px 2px rgb(0 0 0 / 0.06), 0 8px 24px rgb(0 0 0 / 0.1);
  --accent: #5e6ad2;
  display: flex; align-items: flex-start; gap: 10px;
  box-sizing: border-box; width: max-content; max-width: min(340px, calc(100vw - 32px));
  padding: 10px 6px 10px 12px;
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
.dot { flex: none; width: 6px; height: 6px; margin-top: 7px; border-radius: 50%; background: var(--accent); }
p { margin: 0; padding-top: 0; }
button {
  all: unset; flex: none; display: grid; place-items: center; width: 22px; height: 22px; margin-top: -1px;
  border-radius: 5px; color: var(--text-2); cursor: pointer;
}
button:hover { background: var(--hover); color: var(--text); }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
svg { width: 13px; height: 13px; display: block; }
@media (prefers-reduced-motion: reduce) { .note { transition: none; transform: none; } }
`;

const CLOSE =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="m7 7 10 10M17 7 7 17"/></svg>';

/** Shows the note; returns a function that removes it at once. */
export function showQuotaNote(dark: boolean): () => void {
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
  const dot = document.createElement('span');
  dot.className = 'dot';
  const text = document.createElement('p');
  text.textContent = TEXT;
  const close = document.createElement('button');
  close.type = 'button';
  close.setAttribute('aria-label', 'Dismiss');
  close.title = 'Dismiss';
  close.innerHTML = CLOSE;
  note.append(dot, text, close);
  shadow.append(style, note);

  let timer = 0;
  let gone = false;
  const onVisible = () => {
    if (document.visibilityState !== 'visible') return;
    document.removeEventListener('visibilitychange', onVisible);
    schedule(VISIBLE_MS);
  };
  const remove = () => {
    if (gone) return;
    gone = true;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', onVisible);
    host.remove();
  };
  const dismiss = () => {
    if (gone) return;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    note.removeAttribute('data-open');
    if (reduced) remove();
    else setTimeout(remove, 160);
  };
  const schedule = (ms: number) => {
    clearTimeout(timer);
    timer = window.setTimeout(dismiss, ms);
  };

  // Clicks and keys inside the note stay inside it (the site never sees them).
  for (const type of ['click', 'pointerdown', 'mousedown', 'keydown']) host.addEventListener(type, (e) => e.stopPropagation());
  close.addEventListener('click', dismiss);
  // Reading it pauses the countdown.
  host.addEventListener('mouseenter', () => clearTimeout(timer));
  host.addEventListener('mouseleave', () => schedule(2500));
  host.addEventListener('focusin', () => clearTimeout(timer));
  host.addEventListener('focusout', () => schedule(2500));

  document.documentElement.append(host);
  // Forcing a style flush before opening lets the fade-in run without waiting for animation
  // frames, which a background tab does not get.
  void note.offsetWidth;
  note.setAttribute('data-open', '');
  // The countdown starts once the tab is actually visible, so the note is never missed.
  if (document.visibilityState === 'visible') schedule(VISIBLE_MS);
  else document.addEventListener('visibilitychange', onVisible);
  return remove;
}
