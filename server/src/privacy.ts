// The privacy policy, served at GET /privacy so the Chrome Web Store listing can link to it.
// Keep it in step with what the extension and server actually do: if data handling changes,
// change this page and its effective date in the same commit.

export const PRIVACY_EFFECTIVE = '11 November 2026';

export function privacyHtml(contact: string): string {
  const contactLine = contact
    ? `<a href="mailto:${escape(contact)}">${escape(contact)}</a>`
    : 'the contact address on the Chrome Web Store listing';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Privacy policy · Veil</title>
<meta name="description" content="How Veil handles your data.">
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
  <h1>Privacy policy</h1>
  <p class="meta">Effective ${PRIVACY_EFFECTIVE}</p>
</header>

<div class="summary">
  <ul>
    <li>To decide what to blur, the extension sends the text of posts you're about to see, and optionally their thumbnails, to be classified. Nothing else from your browser is sent.</li>
    <li>That content is classified and discarded. It is never stored, logged, sold or used for advertising.</li>
    <li>There are no accounts, no analytics and no tracking.</li>
  </ul>
</div>

<h2>What the extension does</h2>
<p>Veil is a Chrome extension that blurs posts on X (x.com, twitter.com) and YouTube (www.youtube.com) that are about topics you choose to mute, such as "AI" or "Dune spoilers". It runs only on those sites. To decide whether a post matches a muted topic, it has the post classified by TypeSafe's Jev model.</p>

<h2>What is sent, and to whom</h2>
<p>For each post that comes near your screen on a supported site, the extension sends:</p>
<ul>
  <li><strong>The post's visible text:</strong> the author's handle or channel name, the post or video title, the post text or description snippet, quoted text, link-card title, image descriptions, or comment text.</li>
  <li><strong>Images, if "Scan images" is on:</strong> up to two of the post's images or video thumbnails, resized.</li>
  <li><strong>Your muted topics:</strong> the words in your muted list, so the post can be checked against them.</li>
  <li><strong>An anonymous install ID:</strong> a random identifier created when you install the extension, used only to apply the free daily limit. It is not linked to your name, email, X or Google account, or any other identity.</li>
</ul>
<p>Where it goes depends on how you use the extension:</p>
<ul>
  <li><strong>By default</strong>, it goes to our classification server, which runs on Cloudflare Workers. The server forwards the post content and muted topics to TypeSafe's API (<code>api.typesafe.ai</code>), receives yes/no scores back, and returns those scores to your browser. The install ID is not sent to TypeSafe.</li>
  <li><strong>If you enter your own TypeSafe API key</strong> in the extension's settings, posts are sent from your browser directly to TypeSafe and never reach our server.</li>
</ul>
<p>The extension does not send your browsing history, the pages you visit outside the supported sites, your account details on X or YouTube, your messages, or anything you type.</p>

<h2>What we store</h2>
<ul>
  <li><strong>Post content, images and muted topics:</strong> not stored. They are held only in memory for the time it takes to classify a post, then discarded. They are never written to logs.</li>
  <li><strong>Usage counter:</strong> for each install ID, the number of classification units used today, so the free daily limit can be applied. It is overwritten each day.</li>
  <li><strong>Operational logs:</strong> for each request, the response status, how long it took, how many topics and images it contained, and how many units it used. These logs contain no post content, topics, images, install IDs or IP addresses, and Cloudflare keeps them for a few days.</li>
  <li><strong>IP addresses:</strong> used by Cloudflare's rate limiter to prevent abuse, and not stored by us.</li>
</ul>

<h2>What stays on your device</h2>
<p>Your settings, muted list, the optional API key you enter, the anonymous install ID, today's hidden-post count, your daily usage, and which posts you chose to reveal are stored in Chrome's extension storage on your device. Classification results are cached in your browser session so the same post isn't sent twice. Uninstalling the extension deletes all of this.</p>

<h2>Third parties</h2>
<ul>
  <li><strong>TypeSafe</strong> provides the Jev model that classifies posts. It receives post content and muted topics as described above. Its handling of that data is governed by <a href="https://typesafe.ai/privacy">TypeSafe's privacy policy</a>.</li>
  <li><strong>Cloudflare</strong> hosts our classification server and processes requests to it. See <a href="https://www.cloudflare.com/privacypolicy/">Cloudflare's privacy policy</a>.</li>
  <li><strong>X and YouTube images:</strong> when "Scan images" is on, the extension downloads post images from <code>pbs.twimg.com</code> and <code>i.ytimg.com</code>, the same servers your browser already loads them from.</li>
</ul>
<p>We do not sell, rent or share your data with anyone else, and we do not use it for advertising, profiling, credit decisions or any purpose other than blurring posts.</p>

<h2>The website</h2>
<p>The Veil website (<code>veil.dhaiwat.com</code>) loads nothing from third parties and sets no cookies. If you join a list to hear when Veil is on the Chrome Web Store or when Veil Unlimited is available, your email address is stored, with the time you signed up and which list you joined, only to tell you that. It is never shared, sold or used for anything else, and it is deleted on request: write to the contact address below. Like every request to our server, signup requests pass through Cloudflare's rate limiter, which uses your IP address and does not store it for us.</p>

<h2>Chrome Web Store Limited Use</h2>
<p>The use of information received from Chrome APIs and from the pages the extension runs on adheres to the <a href="https://developer.chrome.com/docs/webstore/program-policies/limited-use">Chrome Web Store User Data Policy</a>, including the Limited Use requirements. Data is used only to provide the extension's single purpose, blurring posts about topics you mute, and is not transferred, sold or used for any other purpose.</p>

<h2>Your choices</h2>
<ul>
  <li>Turn the extension off at any time with the switch in its popup. Nothing is sent while it is off.</li>
  <li>Turn off "Scan images" in settings to send text only.</li>
  <li>Enter your own TypeSafe API key to bypass our server entirely.</li>
  <li>Uninstall the extension to delete everything stored on your device. The daily usage counter for your install ID then stops being updated and holds only a single number with no link to you.</li>
</ul>

<h2>Children</h2>
<p>The extension is not directed at children under 13, and we do not knowingly collect information from them.</p>

<h2>Changes</h2>
<p>If this policy changes, the new version will be posted on this page with a new effective date. Material changes will also be noted in the extension's Chrome Web Store listing.</p>

<h2>Contact</h2>
<p>Questions about this policy or your data: ${contactLine}.</p>

<footer>Veil · Effective ${PRIVACY_EFFECTIVE}</footer>
</main>
</body>
</html>`;
}

function escape(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
