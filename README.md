# No Spoilers Ahead

A Chrome extension (Manifest V3) that blurs GTA 6 spoilers (and any topic you mute) on X and YouTube before you see them. Every tweet, video listing and comment near your viewport is classified in realtime by [TypeSafe](https://typesafe.ai)'s Jev model; spoilers stay blurred, everything else fades in.

It is built to stay out of the way. It never removes, collapses, reorders or resizes a post. The only things it adds to a page are a blur and one small eye button per post, and you can reveal any post with one click.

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
  | `error`   | timeout, network, rate limit                               | stays blurred, can reveal    |

  When images were scanned and judged safe, photos and YouTube thumbnails are shown; on-topic video on X stays blurred, because a poster frame says little about the rest of the clip. A video title that promises story ("ending explained", "every death ranked") counts as a spoiler and is hidden, not just thumbnail-blurred.
- **Sensitivity** maps to the spoiler threshold: Relaxed 0.6, Balanced 0.3 (default), Strict 0.15.
- **The topic is data.** Questions, criteria and thresholds live in [`src/presets/gta6.ts`](src/presets/gta6.ts).
- **Mute anything.** The popup's **Muted content** list takes plain text. "AI" or "crypto" hides every post about it; "Dune spoilers", "spoilers for Severance" or "World Cup final spoilers" hides only spoilers (story, deaths, endings, results) and leaves hype, trailers and reviews visible. GTA 6 spoilers is just the default entry, not a special case: every title gets the same spoiler preset, generalised from the original hand-tuned GTA one, which it matches or beats on both GTA eval sets (`npm run eval -- --generic "GTA 6"`). All enabled items are asked about in one Jev request per post. Built by [`src/presets/index.ts`](src/presets/index.ts).

## Setup

Requires Node 22+ and desktop Chrome 120+.

```sh
npm install
npm run build        # bundles into dist/
```

1. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and pick `dist/`.
2. The toolbar icon shows a dot until a key is set. Open the extension's settings (gear in the popup) and paste your TypeSafe API key. The dot next to the field turns green once a real test call succeeds, red if the key is rejected.
3. Open x.com or youtube.com.

Without a key the extension stays inactive and leaves the page alone.

| script              | does                                                |
| ------------------- | --------------------------------------------------- |
| `npm run build`     | one-off build into `dist/`                          |
| `npm run dev`       | rebuild on change (reload the extension afterwards) |
| `npm run typecheck` | `tsc --noEmit`, strict                              |
| `npm run eval`      | accuracy and latency against the labelled tweets    |
| `npm run eval -- --file eval/youtube.jsonl` | the same for labelled YouTube video listings |
| `npm run eval:topic -- AI` | which of a mixed set of tweets and video titles a muted topic hides |
| `npm run icons`     | regenerate `icons/*.png` (dependency-free)          |

## Eval

`eval/tweets.jsonl` holds 45 hand-labelled synthetic tweets, 15 each of `spoiler`, `on_topic_safe` and `unrelated`, including vague spoilers with no keywords, sarcasm, hype, sales news, bug complaints, spoilers for other games, and unrelated uses of "Vice City", "Jason" and "Lucia". The plot beats are invented.

```sh
cp .env.example .env    # then paste TYPESAFE_API_KEY
npm run eval            # optional: -- --concurrency 2
```

It sends every line through the same `classifier.ts` the extension uses and prints recall and precision of the hide decision for each sensitivity, topic accuracy, every miss and false alarm with its noul values, and p50/p95 latency. Add real tweets to the file as they turn up.

`eval/youtube.jsonl` holds 42 labelled video listings (`{ "title", "channel", "text"?, "label" }`), 14 per label: story-promise titles that name nothing ("GTA 6 ENDING EXPLAINED"), no-spoiler reviews, benchmarks, GTA V and Vice City guides, Miami travel vlogs and an unrelated Jason and Lucia. Run it with `npm run eval -- --file eval/youtube.jsonl`. A line with `title` is sent as `kind: "video"`.

## Testing without the live sites

Two static fixtures reproduce the parts of each site's markup the extension relies on, with a mocked `chrome.runtime` / `chrome.storage` that returns scripted verdicts (including error and media-only cases) after 300–600 ms. They load the built bundles from `dist/`.

```sh
npm run build
python3 -m http.server 8000     # or: npx serve .
# open http://localhost:8000/fixtures/timeline.html   (X)
# open http://localhost:8000/fixtures/youtube.html    (YouTube)
```

- **X** (`timeline.html`): the panel switches light / dim / dark, toggles the extension, simulates an invalidated extension context, adds tweets, and re-renders the whole list (cached verdicts should reapply with no flash). If a click on a blurred tweet reaches the page, it says "X would open …".
- **YouTube** (`youtube.html`): a home grid with both `ytd-rich-grid-media` and `yt-lockup-view-model` cards, a Shorts shelf, search results with snippets, a watch-page sidebar and a comment thread with a reply, in light and dark (`html[dark]`). The panel toggles dark mode, **recycles** a card in place (new hrefs and title on the same nodes; it must re-blur before the next paint), fakes an SPA **navigation** (`yt-navigate-finish`), logs whether **hover** events reach a listing (and simulates YouTube's inline preview), invalidates the context and adds cards. If a click reaches the page, it says "YouTube would open …".

## Project layout

```
manifest.json           MV3 manifest (copied into dist/)
build.mjs               esbuild build / watch
popup.html, options.html
src/
  types.ts              shared types: items (posts), verdicts, Jev wire format, messages, storage
  presets/gta6.ts       the GTA 6 spoiler preset: questions, criteria, thresholds
  presets/index.ts      free-text topic presets, and which preset settings select
  classifier.ts         pure: item → request, response → scores, scores → verdict
  jev.ts                fetch client with timeout, retries, typed errors
  images.ts             optional image path (fetch, fit to 280–1568 px, base64)
  background.ts         service worker: messages, cache, concurrency, key check, badge
  core/content.ts       site-neutral content script: observers, blur state, reveal button, click/hover guards
  core/eye.css          shared variables and the reveal button
  adapters/types.ts     SiteAdapter: what a site has to tell the core
  adapters/x.ts         every X selector and the extraction logic
  adapters/youtube.ts   every YouTube selector and the extraction logic
  sites/x.ts, x.css     X entry (dist/x.js) and its blur rules
  sites/youtube.ts, youtube.css  YouTube entry (dist/youtube.js) and its blur rules
  storage.ts            typed chrome.storage.local access and defaults
  popup.ts, options.ts, ui.css
eval/                   labelled tweets and video listings, and the runners
fixtures/               static X timeline and YouTube pages for visual testing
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
- Desktop Chrome only. No proxy, so each user needs their own key.
