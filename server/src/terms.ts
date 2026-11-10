// Terms of sale (GET /terms) and the refund policy (GET /refunds), for the GTA 6 Pass.
// Keep them in step with the pass settings in wrangler.toml (PASS_DAYS, PASS_MAX_DEVICES).

import { contactLink, legalPage } from './legal';

export const TERMS_EFFECTIVE = '11 November 2026';

export function termsHtml(contact: string): string {
  const write = contactLink(contact, 'the contact address on the Chrome Web Store listing');
  return legalPage(
    'Terms',
    'Terms for using Veil and buying the GTA 6 Pass.',
    TERMS_EFFECTIVE,
    `<h2>Veil</h2>
<p>Veil is a free browser extension that blurs posts on Twitter (X) and YouTube about topics you mute. Classification is done by an AI model and is not perfect: some posts you would want hidden may get through, and some you would want to see may be blurred. Veil is provided as is, without warranties of any kind, and you use it at your own risk.</p>
<p>Free use has a daily limit. We may change the free limit, or pause free classification when demand is too high, at any time.</p>

<h2>The GTA 6 Pass</h2>
<ul>
  <li><strong>What it is:</strong> a one-time purchase that lifts the daily limit for 14 days from the moment you buy it. It does not renew and you are not charged again.</li>
  <li><strong>Where it works:</strong> on up to three browsers at a time. You can move it between browsers from the Veil popup.</li>
  <li><strong>Fair use:</strong> each browser can check about 9,000 posts a day with the pass, far more than anyone scrolls. It exists to stop a shared or leaked key running up costs.</li>
  <li><strong>Who sells it:</strong> Gumroad, as the merchant of record. Gumroad takes the payment, adds any sales tax or VAT, and sends your receipt and license key. Its <a href="https://gumroad.com/terms">terms</a> also apply to the purchase.</li>
  <li><strong>Your key:</strong> the license key is for you and your own browsers. A key that is shared publicly, refunded or charged back stops working.</li>
  <li><strong>Refunds:</strong> see the <a href="/refunds">refund policy</a>.</li>
</ul>

<h2>Changes</h2>
<p>If these terms change, the new version will be posted here with a new effective date. A change never shortens a pass you have already bought.</p>

<h2>Contact</h2>
<p>Questions: ${write}.</p>
`,
  );
}

export function refundsHtml(contact: string): string {
  const write = contactLink(contact, 'the contact address on the Chrome Web Store listing');
  return legalPage(
    'Refund policy',
    'GTA 6 Pass purchases are final.',
    TERMS_EFFECTIVE,
    `<h2>GTA 6 Pass</h2>
<p>All sales of the GTA 6 Pass are final. Veil's free daily limit lets you try it before you buy.</p>
<p>If your pass isn't working, write to ${write} with the email address you bought it with, and we'll fix it. If we can't, or you were charged twice by mistake, you'll get a refund through Gumroad.</p>
`,
  );
}
