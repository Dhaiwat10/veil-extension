// The page Chrome opens after Veil is removed (chrome.runtime.setUninstallURL in the extension),
// served at GET /goodbye?i=<install id>. One line and a feedback link. The install id only frees that
// install's GTA 6 Pass slot (handler.ts); nothing else is collected.

export function goodbyeHtml(contact: string): string {
  const feedback = contact ? `<a href="mailto:${escape(contact)}?subject=Veil%20feedback">Send feedback</a>` : '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Veil</title>
<meta name="robots" content="noindex">
<style>
  :root { --bg:#f7f7f8; --text:#111214; --text-2:#6b6f76; --accent:#5e6ad2; color-scheme: light dark; }
  @media (prefers-color-scheme: dark) { :root { --bg:#08090a; --text:#f7f8f8; --text-2:#8a8f98; --accent:#7c83fd; } }
  * { box-sizing: border-box; }
  html, body { height: 100%; }
  body { margin:0; display:grid; place-items:center; background:var(--bg); color:var(--text); font:400 13px/1.45 "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; letter-spacing:-.003em; -webkit-font-smoothing:antialiased; }
  main { display:flex; flex-direction:column; align-items:center; gap:14px; padding:24px; text-align:center; }
  svg { width:32px; height:32px; display:block; }
  h1 { margin:0; font-size:15px; font-weight:590; letter-spacing:-.012em; }
  a { color:var(--text-2); font-size:12px; font-weight:510; text-decoration:none; border-radius:4px; transition:color 120ms cubic-bezier(.25,.1,.25,1); }
  a:hover { color:var(--text); }
  a:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
</style>
</head>
<body>
<main>
  <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect width="24" height="24" rx="6" fill="#111214"/><path d="M4.5 12c2-3.7 4.6-5.5 7.5-5.5s5.5 1.8 7.5 5.5c-2 3.7-4.6 5.5-7.5 5.5S6.5 15.7 4.5 12Z" stroke="#f7f8f8" stroke-width="1.6" stroke-linejoin="round"/><circle cx="12" cy="12" r="2.6" fill="#7c83fd"/></svg>
  <h1>Veil was removed.</h1>
  ${feedback}
</main>
</body>
</html>`;
}

function escape(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
