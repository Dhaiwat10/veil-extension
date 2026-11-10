// Shared shell for the legal pages: privacy (src/privacy.ts), terms and refunds (src/terms.ts).

export function legalPage(title: string, description: string, effective: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Veil</title>
<meta name="description" content="${description}">
<style>
  :root { --bg:#fff; --text:#111214; --text-2:#5e6168; --border:rgb(0 0 0 / .08); --accent:#5e6ad2; color-scheme: light dark; }
  @media (prefers-color-scheme: dark) { :root { --bg:#08090a; --text:#f7f8f8; --text-2:#8a8f98; --border:rgb(255 255 255 / .08); --accent:#7c83fd; } }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--text); font:400 15px/1.65 "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; -webkit-font-smoothing:antialiased; }
  main { max-width: 680px; margin: 0 auto; padding: 72px 20px 96px; }
  header { margin-bottom: 40px; padding-bottom: 24px; border-bottom: 1px solid var(--border); }
  .brand { display:flex; align-items:center; gap:10px; font-weight:600; font-size:14px; letter-spacing:-.01em; margin-bottom: 28px; }
  .brand svg { width:22px; height:22px; }
  h1 { font-size: 30px; line-height: 1.2; letter-spacing: -.025em; margin: 0 0 8px; font-weight: 640; }
  .meta { color: var(--text-2); font-size: 14px; margin: 0; }
  h2 { font-size: 17px; letter-spacing: -.01em; margin: 40px 0 10px; font-weight: 620; }
  p, li { color: var(--text); }
  ul { padding-left: 20px; margin: 10px 0; }
  li { margin: 6px 0; }
  li::marker { color: var(--text-2); }
  .summary { border: 1px solid var(--border); border-radius: 10px; padding: 18px 22px; margin: 0 0 8px; }
  .summary ul { margin: 0; }
  a { color: var(--accent); text-underline-offset: 2px; }
  code { font: 13px ui-monospace, "SF Mono", Menlo, monospace; }
  footer { margin-top: 56px; padding-top: 20px; border-top: 1px solid var(--border); color: var(--text-2); font-size: 13px; }
</style>
</head>
<body>
<main>
<header>
  <div class="brand">
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect width="24" height="24" rx="6" fill="#111214"/><path d="M4.5 12c2-3.7 4.6-5.5 7.5-5.5s5.5 1.8 7.5 5.5c-2 3.7-4.6 5.5-7.5 5.5S6.5 15.7 4.5 12Z" stroke="#f7f8f8" stroke-width="1.6" stroke-linejoin="round"/><circle cx="12" cy="12" r="2.6" fill="#7c83fd"/></svg>
    Veil
  </div>
  <h1>${title}</h1>
  <p class="meta">Effective ${effective}</p>
</header>

${body}
<footer>Veil · Effective ${effective}</footer>
</main>
</body>
</html>`;
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function contactLink(contact: string, fallback: string): string {
  return contact ? `<a href="mailto:${escapeHtml(contact)}">${escapeHtml(contact)}</a>` : fallback;
}

export function legalHtmlResponse(html: string): Response {
  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=3600' } });
}
