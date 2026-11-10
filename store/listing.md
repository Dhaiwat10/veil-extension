# Chrome Web Store submission: Veil 1.0.0

Upload: `store/veil-1.0.0.zip` (built from `dist/`, points at the live server).
Images: `store/screenshots/` (four 1280×800 screenshots, a 440×280 promo tile, a 1400×560 marquee). Sources in `store/design/`; re-render with `node store/design/render.mjs` (see the header of that file). Icon: taken from the zip.

---

## Store listing tab

**Name** (from the manifest)
Veil – Mute topics & spoilers on Twitter and YouTube

**Summary** (from the manifest, 112/132)
Blurs posts about topics you mute, or spoilers for any game or show, on Twitter and YouTube before you see them.

**Description**

```
Veil blurs posts you don't want to see on Twitter (X) and YouTube, before you see them.

Tell it what to mute in plain words:
• "GTA 6 spoilers" or "Severance spoilers" hides story, endings and deaths, and leaves trailers, hype and reviews alone.
• "AI", "crypto" or "politics" hides everything about the topic.

Each post is checked as it scrolls into view. A match is blurred in place, and one click on the eye shows it. Nothing is removed from the page and nothing else about the site changes.

Works on Twitter/X timelines, YouTube home, search, the watch-page sidebar and comments.

Free to use, with a daily limit. Posts are checked and discarded, never stored. No account, no ads, no tracking.

Privacy policy: https://veil.dhaiwat.com/privacy
```

**Category**: Productivity (alternative: Social & Communication)
**Language**: English

**Screenshots** (upload in this order; all 1280×800, real captures from `store/raw/`, feeds only: no search bars, tabs or chips)
1. `1-twitter-spoilers.png` — "Spoilers blur before you see them" / "On Twitter and YouTube. Click the eye to look." The Twitter feed from the Top results for "GTA 6" (`x-gta6.png`) below the tabs row: two consecutive blurred GTA 6 posts with eye controls, the feed continuing off the bottom. First because it is the listing preview: the product in one glance.
2. `2-youtube.png` — "Thumbnails and titles too" / "YouTube home, search, the watch page sidebar and comments." The YouTube results column from `yt-gta6.png` below the filter chips: three blurred rows (thumbnails and titles). Chosen over `yt-ai.png`, which shows fewer rows and has an unblurred description line. The "Grand Theft Auto VI" info panel on the right is cropped out.
3. `3-mute-in-plain-words.png` — "Mute anything in plain words" / "Whole topics, muted by meaning. Twitter's own mute only matches words." The real popup with GTA 6 spoilers, Severance spoilers, AI and crypto; shows how it is controlled and why it is not a keyword mute.
4. `4-privacy.png` — "No account. No ads. No tracking." / "Free with a daily limit." Typographic only; answers the trust question an extension that reads your feed always gets.

**Small promo tile**: `promo-440x280.png` (logo, name, "Blur spoilers on Twitter and YouTube").
**Marquee promo tile**: `marquee-1400x560.png` (same headline, Twitter feed from `x-gta6.png` below the tabs row bleeding off the edge) — upload it; a marquee is required to be eligible for featuring.

**Official URL / Homepage**: leave empty for now (no site yet).
**Support URL**: leave empty, or `mailto:dhaiwatpandya@gmail.com` if a URL is required.

---

## Privacy practices tab

**Single purpose**

```
Veil blurs posts on Twitter/X and YouTube that match topics the user chooses to mute, so they don't see them until they choose to.
```

**Permission justifications**

| Permission | Justification |
|---|---|
| `storage` | Saves the user's muted topics, settings, an anonymous install ID for the free daily limit and the optional GTA 6 Pass, and which posts they revealed, on their device. |
| `alarms` | Clears the "daily limit reached" state at the daily reset, and checks when a GTA 6 Pass ends, so the toolbar badge and blurred posts update without the user doing anything. |
| Host `https://x.com/*`, `https://twitter.com/*`, `https://www.youtube.com/*` (content scripts) | Reads the text of posts as they scroll into view and blurs the ones that match a muted topic. This is the extension's only function. |
| Host `https://veil.dhaiwat.com/*` | The extension's own classification server. It receives a post's text (and optionally its thumbnail) and returns whether it matches a muted topic. It also confirms the optional GTA 6 Pass. |
| Host `https://api.typesafe.ai/*` | Used only if the user enters their own TypeSafe API key in settings: posts are then classified directly by TypeSafe instead of through our server. |
| Host `https://pbs.twimg.com/*`, `https://i.ytimg.com/*` | Downloads a post's image or video thumbnail (from the same servers the page already loads it from) so it can be checked for spoilers when "Scan images" is on. |

**Remote code**: No, I am not using remote code. (All JavaScript is in the package; the server returns only scores as JSON.)

**Data usage**: check these data types as collected:
- **Website content**: yes (text, images, and the author's handle of posts shown on the supported sites, sent for classification and not stored).
- Everything else: **no** (personally identifiable information, health, financial, authentication, personal communications, location, web history, user activity).

Then tick all three certifications:
- I do not sell or transfer user data to third parties, outside of the approved use cases.
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

**Privacy policy URL**: https://veil.dhaiwat.com/privacy

---

## Distribution tab

- **Payments**: **Contains in-app purchases** (the optional GTA 6 Pass, $5, sold through Gumroad). The extension stays free; the pass lifts the daily limit for 14 days.
- **Visibility**: Public (or Unlisted for a quiet first review, then switch to Public).
- **Regions**: All regions.

---

## Before you submit

- Account tab: a verified contact email, and the "trader" declaration if asked (EU). Now that the pass is sold, declare **trader**: Chrome then shows your contact details on the listing.
- 1.1 adds the GTA 6 Pass: tick in-app purchases (Distribution tab) and mention the pass in the description, e.g. "Free with a daily limit. The optional GTA 6 Pass ($5) removes it for two weeks."
- Reviewers may test without a TypeSafe key: the server path handles that, under the free daily limit.
- If review asks why so many hosts: point to the table above. `api.typesafe.ai` is only for the optional own-key mode.
