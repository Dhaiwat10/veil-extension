// The privacy policy, served at GET /privacy so the Chrome Web Store listing can link to it.
// Keep it in step with what the extension and server actually do: if data handling changes,
// change this page and its effective date in the same commit.

import { contactLink, legalPage } from './legal';

export const PRIVACY_EFFECTIVE = '11 November 2026';

export function privacyHtml(contact: string): string {
  const contactLine = contactLink(contact, 'the contact address on the Chrome Web Store listing');
  return legalPage('Privacy policy', 'How Veil handles your data.', PRIVACY_EFFECTIVE, `<div class="summary">
  <ul>
    <li>To decide what to blur, the extension sends the text of posts you're about to see, and optionally their thumbnails, to be classified. Nothing else from your browser is sent.</li>
    <li>That content is classified and discarded. It is never stored, logged, sold or used for advertising.</li>
    <li>There are no accounts, no analytics and no tracking. If you buy a GTA 6 Pass, Gumroad handles the payment and we keep only what's needed to unlock it.</li>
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
  <li><strong>An anonymous install ID:</strong> a random identifier created when you install the extension, used to apply the free daily limit and, if you buy a GTA 6 Pass, to unlock the pass in this browser. It is not linked to your name, email, X or Google account, or any other identity.</li>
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
  <li><strong>IP addresses:</strong> used by Cloudflare's rate limiter to prevent abuse. To stop the free limit being reset by reinstalling, we also keep a one-way hash of the IP address with the number of new installs seen from it that day. The IP address itself is never stored.</li>
  <li><strong>First seen:</strong> for each install ID, the day it was first seen, so a new install's first-day allowance can be applied.</li>
</ul>

<h2>The GTA 6 Pass</h2>
<p>The GTA 6 Pass is an optional purchase that lifts the daily limit for 14 days. Gumroad sells it as the merchant of record: it takes the payment, charges any sales tax, and sends the receipt. Your payment details go to Gumroad, never to us. See <a href="https://gumroad.com/privacy">Gumroad's privacy policy</a>.</p>
<ul>
  <li><strong>At checkout:</strong> the link to Gumroad carries this browser's install ID and a device name such as "Chrome on macOS", so the purchase can unlock this browser straight away.</li>
  <li><strong>From Gumroad:</strong> after a purchase Gumroad notifies our server with the sale's details, including the license key and your email address. We use the license key and do not store your email address.</li>
  <li><strong>What we store for a pass:</strong> the license key, the sale ID, when it was bought, when it ends, whether it was refunded, and, for each browser using it (up to three), its install ID, device name and the date it was added. We check the key with Gumroad's license API to confirm the purchase and catch refunds.</li>
  <li><strong>Uninstalling:</strong> the page Chrome opens after you remove Veil carries the install ID, so that browser's place on the pass is freed for another one.</li>
</ul>
<p>Pass records are kept while the pass is in use, and deleted on request: write to the contact address below.</p>

<h2>What stays on your device</h2>
<p>Your settings, muted list, the optional API key you enter, the anonymous install ID, when your GTA 6 Pass ends, today's hidden-post count, your daily usage, and which posts you chose to reveal are stored in Chrome's extension storage on your device. Classification results are cached in your browser session so the same post isn't sent twice. Uninstalling the extension deletes all of this.</p>

<h2>Third parties</h2>
<ul>
  <li><strong>TypeSafe</strong> provides the Jev model that classifies posts. It receives post content and muted topics as described above. Its handling of that data is governed by <a href="https://typesafe.ai/privacy">TypeSafe's privacy policy</a>.</li>
  <li><strong>Gumroad</strong> sells the optional GTA 6 Pass and processes its payments, as described above.</li>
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

`);
}
