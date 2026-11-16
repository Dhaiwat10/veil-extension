# Veil

A Chrome extension (Manifest V3) that blurs spoilers and any topic you mute on X and YouTube before you see them. Every tweet, video listing and comment near your viewport is classified in realtime by [TypeSafe](https://typesafe.ai)'s Jev model; spoilers stay blurred, everything else fades in.

It works out of the box: without a key, posts are classified by our small server ([`server/`](server/)) under a free daily limit. With your own TypeSafe key, the extension calls Jev directly with no limit.

It is built to stay out of the way. It never removes, collapses, reorders or resizes a post. The only things it adds to a page are a blur and one small eye button per post (plus, once a day at most, a short note when the free limit is reached), and you can reveal any post with one click.

## How it works

```
 x.com / youtube.com tab                     service worker                       Jev
 ───────────────────────                     ──────────────                       ───
 x.css,       blurs every post's text and
 youtube.css  media from document_start
              (hide first, no flash)
      │
 core +       MutationObserver finds posts
 site adapter IntersectionObserver (±1 viewport)
              extracts text, title, quote,
              card, alt text, image URLs
      │  { type: "classify", item }
      └──────────────────────────────────▶  cache hit? ── yes ─┐
                                            fetch ≤2 images     │
                                            (optional)          │
                                            ≤6 in flight ──────────▶  POST /v1/systemone
                                            (own key; without one,     (or our server's
                                             via our server)            /v1/classify)
                                                                │     about_topic, spoiler,
                                                                │     image_spoiler (nouls)
                                            scores ◀───────────────
                                            decide(scores, sensitivity)
      ┌──────────────────────────────────  { verdict }
      ▼
 data-nsa="spoiler | media | clear | error"  →  CSS does the rest
```

- **One request per post.** Jev answers all questions in parallel against the same state, so asking two or three nouls costs about the same as one.
- **Structured state.** The post goes in as JSON (`{ topics, post: { kind, author, title, text, quoted, card, image_alt, images } }`), never as concatenated prose, so text inside a post cannot pose as part of the question. `kind` is `tweet`, `video` (a YouTube listing: title, channel as author, description snippet as text), `short` or `comment`.
- **Scores are cached, rules are not.** The worker caches raw noul scores per post id (an X status id, `yt:<videoId>`, `ytc:<commentId>`) (memory and `chrome.storage.session`). Changing sensitivity re-runs the rules over cached scores with no new API calls.
- **Verdicts.**

  | verdict   | when                                                       | feed                         |
  | --------- | ---------------------------------------------------------- | ---------------------------- |
  | `spoiler` | `spoiler` or `image_spoiler` ≥ threshold                   | text and media blurred       |
  | `media`   | on topic (`about_topic` ≥ 0.5), has media, not a spoiler    | media (or thumbnail) blurred, text visible |
  | `clear`   | everything else                                            | blur fades off (150 ms)      |
  | `error`   | timeout, network, rate limit, daily limit, server busy     | stays blurred, can reveal    |

  When images were scanned and judged safe, photos and YouTube thumbnails are shown; on-topic video on X stays blurred, because a poster frame says little about the rest of the clip. A video title that promises story ("ending explained", "every death ranked") counts as a spoiler and is hidden, not just thumbnail-blurred.
- **Sensitivity** maps to the spoiler threshold: Relaxed 0.6, Balanced 0.3 (default), Strict 0.15.
- **The topic is data.** Questions, criteria and thresholds live in [`src/presets/gta6.ts`](src/presets/gta6.ts).
- **Mute anything.** The popup's **Muted content** list takes plain text. "AI" or "crypto" hides every post about it; "Dune spoilers", "spoilers for Severance" or "World Cup final spoilers" hides only spoilers (story, deaths, endings, results) and leaves hype, trailers and reviews visible. GTA 6 spoilers is just the default entry, not a special case: every title gets the same spoiler preset, generalised from the original hand-tuned GTA one, which it matches or beats on both GTA eval sets (`npm run eval -- --generic "GTA 6"`). All enabled items are asked about in one Jev request per post. Built by [`src/presets/index.ts`](src/presets/index.ts).
- **Always revealable.** A post near the screen that's still waiting for its verdict after 10 s (slow network, image posts, a queue after rate limiting) switches to the error look with the eye; the answer still lands when it comes. A watchdog in [`core/content.ts`](src/core/content.ts) also retries failed posts still on screen every 20 s and picks up any post the observers missed.
- **Pick your sites.** The popup's **Sites** chips switch Veil on or off for X and YouTube separately (`settings.sites`, both on by default). A site that's off is left alone, exactly like the master switch, so nothing there is blurred or sent for classification.

## Setup

Requires Node 22+ and desktop Chrome 120+.

```sh
npm install
npm run build        # bundles into dist/
```

1. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and pick `dist/`.
2. Open x.com or youtube.com. Without a key, posts go through the server at `NSA_SERVER_URL` (default: the live server, `https://veil.dhaiwat.com`; set `NSA_SERVER_URL=http://localhost:8787` to use `npm run dev` in `server/`, see [Server](#server)).
3. Optional: open the extension's settings (gear in the popup) and paste your own TypeSafe API key. The dot next to the field turns green once a real test call succeeds, red if the key is rejected. With a key, the extension calls Jev directly and the server is not used.

**First run.** A fresh install opens `welcome.html` once (guarded by `welcomedAt` in storage): two steps in one centred column: what to mute (quick picks and free text over the same muted list as the popup), then pin Veil (an arrow points at the browser's extensions button; it goes away once Veil is pinned) and try it on Twitter or YouTube. Updates and **Reload** on `chrome://extensions` open nothing; to see it again, remove and re-add the unpacked extension, or use **Welcome page** in the settings footer. Removing the extension opens the server's `/goodbye` page.

| build variable    | default                       | does |
| ----------------- | ----------------------------- | ---- |
| `NSA_SERVER_URL`  | the live server (`https://veil.dhaiwat.com`) | the classification server; its origin is added to `dist/manifest.json` host permissions |
| `NSA_UPGRADE_URL` | `https://veil.dhaiwat.com/#pass` | the GTA 6 Pass section of the website |
| `NSA_PASS_URL` | `https://dhaiwat10.gumroad.com/l/stvyc` | the GTA 6 Pass checkout; the extension adds `?install=…&device=…&wanted=true` |

```sh
NSA_SERVER_URL=https://veil.dhaiwat.com npm run build
```

| script              | does                                                |
| ------------------- | --------------------------------------------------- |
| `npm run build`     | one-off build into `dist/`                          |
| `npm run dev`       | rebuild on change (reload the extension afterwards) |
| `npm run typecheck` | `tsc --noEmit`, strict                              |
| `npm run eval`      | accuracy and latency against the labelled tweets    |
| `npm run eval -- --file eval/youtube.jsonl` | the same for labelled YouTube video listings |
| `npm run eval -- --server http://localhost:8787` | the same, through the server instead of Jev directly |
| `npm run eval:topic -- AI` | which of a mixed set of tweets and video titles a muted topic hides |
| `npm run icons`     | regenerate `icons/*.png` (dependency-free)          |
| `npm run e2e`       | live-site tests on x.com and youtube.com, see [Live-site tests](#live-site-tests) |

## Eval

`eval/tweets.jsonl` holds 45 hand-labelled synthetic tweets, 15 each of `spoiler`, `on_topic_safe` and `unrelated`, including vague spoilers with no keywords, sarcasm, hype, sales news, bug complaints, spoilers for other games, and unrelated uses of "Vice City", "Jason" and "Lucia". The plot beats are invented.

```sh
cp .env.example .env    # then paste TYPESAFE_API_KEY
npm run eval            # optional: -- --concurrency 2
```

It sends every line through the same `classifier.ts` the extension uses and prints recall and precision of the hide decision for each sensitivity, topic accuracy, every miss and false alarm with its noul values, and p50/p95 latency. Add real tweets to the file as they turn up.

`eval/youtube.jsonl` holds 42 labelled video listings (`{ "title", "channel", "text"?, "label" }`), 14 per label: story-promise titles that name nothing ("GTA 6 ENDING EXPLAINED"), no-spoiler reviews, benchmarks, GTA V and Vice City guides, Miami travel vlogs and an unrelated Jason and Lucia. Run it with `npm run eval -- --file eval/youtube.jsonl`. A line with `title` is sent as `kind: "video"`.

## Server

[`server/`](server/) is a Cloudflare Worker that holds our Jev key so the extension works without one. It has its own `package.json`.

```
extension worker ──POST /v1/classify──▶ Cloudflare Worker ──▶ Jev
   { install, post, topics[], images? }  checks limits, builds the Jev request,
   ◀── { scores per preset id, quota } ── returns scores only, logs counts only
```

- **Same prompts.** The server builds the Jev request itself with `src/classifier.ts` and `presetForLabel` from `src/presets/index.ts` (bundled by Wrangler; nothing that touches `chrome.*`), so a leaked install id cannot run arbitrary prompts on our key. The extension sends the muted labels as typed and gets scores back keyed by preset id; its score cache, thresholds and `decideAll` stay client-side, so toggles and sensitivity changes cost nothing.
- **Images.** Up to two prepared JPEG/PNG assets (≤ 600 KB each) are sent with the images header; any non-auth failure retries once text-only.
- **Limits**, metered in Jev input tokens (all vars in `server/wrangler.toml`):

  | var                    | default     | meaning |
  | ---------------------- | ----------- | ------- |
  | `INSTALL_DAILY_TOKENS` | `1100000`   | per install per UTC day (≈ 1,000 text posts). Checked before calling Jev; over it → `429 { error: "daily_limit", quota, upgradeUrl }` |
  | `GLOBAL_DAILY_USD`     | `50`        | all installs' spend per UTC day; over it → `503 { error: "busy" }` |
  | `PRICE_PER_MTOK`       | `0.042`     | USD per million input tokens |
  | `MAX_TOPICS`           | `6`         | labels per request (each ≤ 60 chars) |
  | `UPGRADE_URL`          | `/#pass`    | returned with `daily_limit` (1.0 builds open it) |
  | `GUMROAD_PRODUCT_ID`   | —           | the GTA 6 Pass product; empty turns the pass off |
  | `PASS_DAYS` / `PASS_MAX_DEVICES` / `PASS_MAX_REMOVALS` | `14` / `3` / `3` | pass length, browsers at a time, removals of other browsers per key per week |
  | `PASS_DAILY_TOKENS`    | `10000000`  | fair-use allowance per install per day with a pass (≈ 9,000 posts) |
  | `JEV_ENDPOINT`         | TypeSafe    | override for tests or a proxy |

  Per IP: 60 requests / 10 s through the `[[ratelimits]]` binding (`429 rate_limited`); a missing or failing limiter never blocks. Bodies over 1.5 MB, non-string post fields, a non-UUID install, too many or too long topics, or bad images are a `400` (`413` for size). Jev failures are a `502`.
- **Counters** are one Durable Object class, `DailyCounter`: one instance per install (`install:<uuid>`) and one `global`, each storing `{ day, used }`; a new UTC day starts from zero.
- **Reinstalls.** A reinstall gets a new install id, so the server counts new installs per IP per day (`newinstalls:<sha256(ip)>`, `NEW_INSTALLS_PER_IP`, default 10). Past that, a new install gets `NEW_INSTALL_FRACTION` (0.1) of the free allowance on its first day, the full allowance from the next. Installs from earlier days, and pass holders, are never affected; shared IPs (carriers, offices) only see fewer full first days. The install's first-seen day is stored on its counter; installs with usage from before this are registered without counting.
- **Privacy.** Post text, topics and images are never stored or logged. Logs hold status, latency and counts (topics, images, tokens).
- **Measured** (local `wrangler dev`, real Jev): a text post with one topic is ~980–1,000 input tokens (+~220 per extra topic); a 480×360 YouTube thumbnail adds ~670 (the image question included), a second image ~480. Eval results through the server match the direct path within Jev's run-to-run variance, with identical token counts; the local hop adds ~5–15 ms.

**At the daily limit** (no own key): posts already checked keep their verdicts; new posts stay blurred with their reveal icon; the toolbar shows a dot; the popup shows "Out of free posts for today" with the reset time, what the GTA 6 Pass gives (no daily limit for 14 days, up to 3 browsers, pay once), "Get the GTA 6 Pass" and "Turn off until then"; and the page shows one short note, once per day. Nothing is sent until the reset at 00:00 UTC, or until a pass unlocks it.

**GTA 6 Pass** (`server/src/pass.ts`, `passRoutes.ts`): $5 on Gumroad for 14 days without the free limit, on up to 3 browsers.
- *Usage in the popup*: the footer and the Free plan panel show the allowance in posts ("180/1,000 posts"), converted from tokens at about 1,100 per text post, so it is an estimate (images cost more). The panel and the limit card list the same three pass benefits; keep them in step with `PASS_DAYS` / `PASS_MAX_DEVICES`.
- *Buying*: the popup opens the Gumroad product with `?install=<uuid>&device=<label>&wanted=true`. Gumroad's ping (`POST /v1/gumroad/ping`, set in Gumroad → Settings → Advanced) carries those as `url_params`; the server checks the key with Gumroad's license API and links the install. The worker polls `POST /v1/pass/status` every 3 s while the checkout tab is open, so the browser unlocks seconds after paying; clearing the stored limit makes open pages re-check blurred posts.
- *Other browsers*: "Already have a pass?" takes the key from the receipt (`/v1/pass/activate`). When 3 browsers hold it, the popup lists them to remove one (`/v1/pass/remove` with the key; 3 a week). "Remove this browser", and the uninstall page (`/goodbye?i=<uuid>`), free a slot without limit.
- *Trust*: pings can be forged, so nothing in one is trusted; every key is checked with Gumroad (cached 6 h, re-checked on `/v1/pass/status` and on refund pings). Refunds, chargebacks and lost disputes revoke a key on every browser. If Gumroad is down, known keys keep working.
- *Paid usage* skips the free spend ceilings and isn't added to their counters. Install ids never leave the server: devices are shown by an opaque ref.
- *Storage*: `Licence` Durable Object per key (`licence:<sha256>`), and the link on the install's `DailyCounter`.
- *Local testing*: `--var GUMROAD_VERIFY_URL:<stub>` points the license check at a stand-in.

### Local development

```sh
cd server
npm install
cp .dev.vars.example .dev.vars    # paste TYPESAFE_API_KEY (git-ignored)
npm run dev                       # wrangler dev on http://localhost:8787
npm test                          # Vitest: validation, limits, UTC reset, spend ceiling, image fallback, errors
npm run typecheck
```

Try the limits locally with `npx wrangler dev --var INSTALL_DAILY_TOKENS:2000` (third post crosses it, fourth gets `429`) or `--var GLOBAL_DAILY_USD:0.001` (`503`). `npm run eval -- --server http://localhost:8787` (from the repo root) runs the eval sets through it.

### Deploy

Once, yourself (the key is pasted at the prompt, never into a file):

```sh
cd server
npx wrangler login
npx wrangler secret put TYPESAFE_API_KEY
```

Then:

```sh
npx wrangler deploy                                        # serves https://veil.dhaiwat.com (custom domain in wrangler.toml)
cd .. && NSA_SERVER_URL=https://veil.dhaiwat.com npm run build
```


## Website

[veil.dhaiwat.com](https://veil.dhaiwat.com/) is a one-page site served by the same Worker with Workers Static Assets (`assets` in `server/wrangler.toml`). Files in [`server/site/`](server/site/) are served as-is (images cached 30 days); everything else (`/v1/*`, `/privacy`, `/goodbye`, `/health`) reaches the Worker. Three routes belong to the site ([`server/src/site.ts`](server/src/site.ts)):

- `GET /` serves `site/index.html` with `STORE_URL` and `CONTACT_EMAIL` filled in (5-minute cache, a CSP that allows nothing but this origin).
- `GET /download` redirects old links to the Chrome Web Store listing (`STORE_URL`).
- `POST /v1/subscribe { email }` adds to the "notify me" list in the `SIGNUPS` KV namespace (key: lowercased email, value `{ at }`). Shape and length (≤ 254) checked, honeypot field, per-IP rate limit, `200 { ok: true }` for duplicates, `503` if the binding is missing. Emails are never logged.

The images are frame-only crops of the raw captures: `node store/design/render.mjs site` writes `server/site/img/*.webp` (needs `store/raw/`, which is local only).

```sh
cd server && npx wrangler dev       # http://localhost:8787 with local KV and assets
```

**Deploy.** Once, create the signup list and paste the id it prints into `server/wrangler.toml` (replacing `REPLACE_WITH_ID`):

```sh
cd server
npx wrangler kv namespace create SIGNUPS
```

Then, every time: `cd server && npx wrangler deploy`.

Veil is on the Chrome Web Store, so the page only offers "Add to Chrome" (`STORE_URL` in `server/wrangler.toml`). The website no longer hosts a zip.

**Store uploads:** `npm run pack` at the repo root builds the extension and zips `dist/` into `store/veil-<version>.zip` (git-ignored), the file to upload.

**Export signups:**

```sh
cd server
npx wrangler kv key list --binding SIGNUPS --remote               # the emails (as key names)
npx wrangler kv key get --binding SIGNUPS --remote "someone@example.com"   # { "at": "…" }
npx wrangler kv key delete --binding SIGNUPS --remote "someone@example.com" # deletion on request
```

## Live-site tests

`e2e/` runs the built extension in a real Chromium (Playwright's Chrome for Testing) against the live x.com and youtube.com, so a change or a site markup change that breaks blurring shows up before it ships.

```sh
npm run e2e:login    # once: sign in to X in the window that opens, then quit it (Cmd+Q)
npm run e2e          # builds, then runs every check headless; HEADED=1 to watch
npm run e2e:report   # the HTML report with screenshots of each step
```

- **Profile.** `e2e/.profile` (git-ignored) holds the X sign-in. `e2e:login` opens Chromium directly, not under Playwright, because X refuses logins from an automated browser. Both use the real macOS keychain: with Playwright's default mock keychain Chromium can't decrypt the saved cookies and deletes them. Only one browser can have the profile open at a time. A throwaway X account is fine.
- **Settings** are written into `chrome.storage.local` through the service worker, as the popup does; each test starts from the defaults (GTA 6 spoilers, both sites on).
- **Checks, per site** ([`e2e/suite.ts`](e2e/suite.ts)): posts get classified and spoilers are blurred; turning the site off clears the page, sends nothing while scrolling, stays off after a reload and comes back on without one; turning the other site off leaves it on; with every check delayed 40 s, every blurred post on screen still gets the eye within about 10 s; Pause clears everything. "Blurred" is read from computed styles, not just our attributes.
- **Signed out**, the X tests skip with a hint instead of failing. YouTube works signed out (outside the EU; there a consent page needs one `e2e:login`).
- They use the live server by default and so this install's free allowance (a run classifies well under 100 posts). Build with `NSA_SERVER_URL=http://localhost:8787` and run `server/` locally to keep them off it.
- Results, screenshots and failure traces go to `e2e/results/` (git-ignored). One retry is allowed; Playwright reports a pass on retry as **flaky**.

## Testing without the live sites

Two static fixtures reproduce the parts of each site's markup the extension relies on, with a mocked `chrome.runtime` / `chrome.storage` that returns scripted verdicts (including error and media-only cases) after 300–600 ms. They load the built bundles from `dist/`.

```sh
npm run build
python3 -m http.server 8000     # or: npx serve .
# open http://localhost:8000/fixtures/timeline.html   (X)
# open http://localhost:8000/fixtures/youtube.html    (YouTube)
```

- **X** (`timeline.html`): the panel switches light / dim / dark, toggles the extension, simulates an invalidated extension context, adds tweets, and re-renders the whole list (cached verdicts should reapply with no flash). If a click on a blurred tweet reaches the page, it says "X would open …".
- **Daily limit**: both fixtures have a **Daily limit** switch. On, the mock worker answers new posts with error `quota` (add a tweet or card to see it stay blurred, and the page note appear once); off is a reset, and failed posts are asked again.
- **Welcome** (`welcome.html`): the built welcome page in an iframe with mocked `chrome.storage` and `chrome.action`. The panel toggles **Pinned** (the arrow and pin hint go away), starts with an empty or a full muted list, and reloads. Its theme follows the system's.
- **Popup** (`popup.html`): the built popup in an iframe with a mocked `chrome.storage`, in the daily-limit, reset-soon and rejected-key states. Its theme follows the system's.
- **YouTube** (`youtube.html`): a home grid with both `ytd-rich-grid-media` and `yt-lockup-view-model` cards, a Shorts shelf, search results with snippets, a watch-page sidebar and a comment thread with a reply, in light and dark (`html[dark]`). The panel toggles dark mode, **recycles** a card in place (new hrefs and title on the same nodes; it must re-blur before the next paint), fakes an SPA **navigation** (`yt-navigate-finish`), logs whether **hover** events reach a listing (and simulates YouTube's inline preview), invalidates the context and adds cards. If a click reaches the page, it says "YouTube would open …".

## Project layout

```
manifest.json           MV3 manifest (copied into dist/)
build.mjs               esbuild build / watch
popup.html, options.html, welcome.html
src/
  types.ts              shared types: items (posts), verdicts, Jev wire format, messages, storage
  presets/gta6.ts       the GTA 6 spoiler preset: questions, criteria, thresholds
  presets/index.ts      free-text topic presets, and which preset settings select
  classifier.ts         pure: item → request, response → scores, scores → verdict
  jev.ts                fetch client with timeout, retries, typed errors
  server.ts             client for our server (no key): retries, quota errors
  config.ts             build-time server and upgrade URLs
  images.ts             optional image path (fetch, fit to 280–1568 px, base64)
  background.ts         service worker: messages, cache, concurrency, own key or server, quota, badge
  core/content.ts       site-neutral content script: observers, blur state, reveal button, click/hover guards
  core/note.ts          the daily-limit note (shadow root)
  core/eye.css          shared variables and the reveal button
  adapters/types.ts     SiteAdapter: what a site has to tell the core
  adapters/x.ts         every X selector and the extraction logic
  adapters/youtube.ts   every YouTube selector and the extraction logic
  sites/x.ts, x.css     X entry (dist/x.js) and its blur rules
  sites/youtube.ts, youtube.css  YouTube entry (dist/youtube.js) and its blur rules
  storage.ts            typed chrome.storage.local access and defaults
  popup.ts, options.ts, ui.css
  welcome.ts            first-run page: what to mute (the popup's switch list), then pin and try it
  core/icons.ts         the reveal button's eye icons (content script and welcome page)
eval/                   labelled tweets and video listings, and the runners
e2e/                    live-site tests (Playwright): harness, per-site checks, X sign-in helper
fixtures/               static X timeline, YouTube, popup and welcome pages for visual testing
server/                 Cloudflare Worker: /v1/classify, limits (Durable Objects), website routes, tests
server/site/            the website at veil.dhaiwat.com (static files; the zip is built, not committed)
scripts/icons.mjs       draws the icon PNGs
```

## Limitations

- **X's and YouTube's DOMs are not APIs.** Selectors (X's `data-testid` values; YouTube's renderer element names, `#video-title`, `/watch?v=` links) can change without notice. They live in `src/adapters/*.ts` and the matching `src/sites/*.css`. A selector that misses fails open: nothing is blurred, nothing breaks.
- **YouTube coverage.** Home grid, search results, the watch-page sidebar and comments are covered; the Shorts shelf is implemented but its markup has not been checked against the live site yet. Not covered: m.youtube.com, playlists, end screens, notifications. The video you are watching is never blurred.
- **YouTube hover previews** are blocked by swallowing hover events over blurred listings, with a CSS backstop that blurs the shared preview layer; if YouTube moves preview triggering elsewhere, a preview could start under a blurred card.
- **Image input is experimental** on TypeSafe's side and untested here. It is behind the "Scan images" setting; any non-auth failure falls back to a text-only request.
- **Video on X is judged by its poster frame and text only.** On-topic videos stay blurred. YouTube listings are judged by title, channel, snippet and (with Scan images) the thumbnail.
- **Latency.** A post that scrolls into view before its verdict arrives stays lightly blurred for a few hundred milliseconds.
- **Reveals and scores last for the browser session**, not across restarts. The daily count counts posts with a `spoiler` verdict.
- **Your key lives in `chrome.storage.local`.** Only the service worker and options page read it, and it is only ever sent to `api.typesafe.ai`. Chrome does deliver storage change events (including a new key value) to the content script's isolated world; it ignores them, and the sites' page scripts cannot see that world.
- **Without a key, post text goes to our server**, which forwards it to Jev and keeps nothing but token counts per install id and day.
- **The free limit is per install id**, a random UUID in `chrome.storage.local`. Reinstalling gets a new one; the per-IP rate limit and the global spend ceiling bound what that buys.
- Desktop Chrome only.
