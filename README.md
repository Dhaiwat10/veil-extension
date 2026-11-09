# No Spoilers Ahead

A Chrome extension (Manifest V3) that blurs GTA 6 spoilers on X before you read them. Every tweet near your viewport is classified in realtime by [TypeSafe](https://typesafe.ai)'s Jev model; spoilers stay blurred, everything else fades in.

It is built to stay out of the way. It never removes, collapses, reorders or resizes a tweet. The only things it adds to X are a blur and one small eye button, and you can reveal any tweet with one click.

## How it works

```
 x.com tab                                   service worker                       Jev
 ─────────                                   ──────────────                       ───
 content.css  blurs every tweet's text and
              media from document_start
              (hide first, no flash)
      │
 content.ts   MutationObserver finds tweets
              IntersectionObserver (±1 viewport)
              extracts text, quote, card,
              alt text, image URLs
      │  { type: "classify", tweet }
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

- **One request per tweet.** Jev answers all questions in parallel against the same state, so asking two or three nouls costs about the same as one.
- **Structured state.** The tweet goes in as JSON (`{ topic, tweet: { author, text, quoted, card, image_alt, images } }`), never as concatenated prose, so text inside a tweet cannot pose as part of the question.
- **Scores are cached, rules are not.** The worker caches raw noul scores per tweet id (memory and `chrome.storage.session`). Changing sensitivity re-runs the rules over cached scores with no new API calls.
- **Verdicts.**

  | verdict   | when                                                       | feed                         |
  | --------- | ---------------------------------------------------------- | ---------------------------- |
  | `spoiler` | `spoiler` or `image_spoiler` ≥ threshold                   | text and media blurred       |
  | `media`   | on topic (`about_topic` ≥ 0.5), has media, not a spoiler    | media blurred, text visible  |
  | `clear`   | everything else                                            | blur fades off (150 ms)      |
  | `error`   | timeout, network, rate limit                               | stays blurred, can reveal    |

  When images were scanned and judged safe, photos are shown; on-topic video stays blurred, because a poster frame says little about the rest of the clip.
- **Sensitivity** maps to the spoiler threshold: Relaxed 0.6, Balanced 0.3 (default), Strict 0.15.
- **The topic is data.** Questions, criteria and thresholds live in [`src/presets/gta6.ts`](src/presets/gta6.ts).
- **Mute anything.** The popup's **Muted content** list holds GTA 6 spoilers plus any topics you add ("AI", "crypto"), each with its own toggle. Every post about an enabled topic is blurred. All enabled items are asked about in one Jev request per tweet, and scores are cached per item, so toggling is instant. Built by [`src/presets/index.ts`](src/presets/index.ts).

## Setup

Requires Node 22+ and desktop Chrome 120+.

```sh
npm install
npm run build        # bundles into dist/
```

1. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and pick `dist/`.
2. The toolbar icon shows a dot until a key is set. Open the extension's settings (gear in the popup) and paste your TypeSafe API key. The dot next to the field turns green once a real test call succeeds, red if the key is rejected.
3. Open x.com.

Without a key the extension stays inactive and leaves the feed alone.

| script              | does                                                |
| ------------------- | --------------------------------------------------- |
| `npm run build`     | one-off build into `dist/`                          |
| `npm run dev`       | rebuild on change (reload the extension afterwards) |
| `npm run typecheck` | `tsc --noEmit`, strict                              |
| `npm run eval`      | accuracy and latency against the labelled set       |
| `npm run eval:topic -- AI` | which of a mixed set of tweets a muted topic hides |
| `npm run icons`     | regenerate `icons/*.png` (dependency-free)          |

## Eval

`eval/tweets.jsonl` holds 45 hand-labelled synthetic tweets, 15 each of `spoiler`, `on_topic_safe` and `unrelated`, including vague spoilers with no keywords, sarcasm, hype, sales news, bug complaints, spoilers for other games, and unrelated uses of "Vice City", "Jason" and "Lucia". The plot beats are invented.

```sh
cp .env.example .env    # then paste TYPESAFE_API_KEY
npm run eval            # optional: -- --concurrency 2
```

It sends every line through the same `classifier.ts` the extension uses and prints recall and precision of the hide decision for each sensitivity, topic accuracy, every miss and false alarm with its noul values, and p50/p95 latency. Add real tweets to the file as they turn up.

## Testing without X

`fixtures/timeline.html` reproduces the parts of X's markup the extension relies on, with a mocked `chrome.runtime` / `chrome.storage` that returns scripted verdicts (including an error and media-only cases) after 300–600 ms. It loads the built `dist/content.css` and `dist/content.js`.

```sh
npm run build
python3 -m http.server 8000     # or: npx serve .
# open http://localhost:8000/fixtures/timeline.html
```

The panel in the corner switches light / dim / dark, toggles the extension, simulates an invalidated extension context, adds tweets, and re-renders the whole list (cached verdicts should reapply with no flash). If a click on a blurred tweet ever reaches the page, the panel says "X would open …".

## Project layout

```
manifest.json           MV3 manifest (copied into dist/)
build.mjs               esbuild build / watch
popup.html, options.html
src/
  types.ts              shared types: tweets, verdicts, Jev wire format, messages, storage
  presets/gta6.ts       the GTA 6 spoiler preset: questions, criteria, thresholds
  presets/index.ts      free-text topic presets, and which preset settings select
  classifier.ts         pure: tweet → request, response → scores, scores → verdict
  jev.ts                fetch client with timeout, retries, typed errors
  images.ts             optional image path (fetch, fit to 280–1568 px, base64)
  background.ts         service worker: messages, cache, concurrency, key check, badge
  dom.ts                every X selector and the extraction logic
  content.ts            observers, blur state, reveal button
  content.css           all feed visuals
  storage.ts            typed chrome.storage.local access and defaults
  popup.ts, options.ts, ui.css
eval/                   labelled tweets and the runner
fixtures/               static X timeline for visual testing
scripts/icons.mjs       draws the icon PNGs
```

## Limitations

- **X's DOM is not an API.** Selectors (`data-testid` values, the quote-tweet wrapper, the timestamp permalink) can change without notice. They all live in `src/dom.ts`.
- **Image input is experimental** on TypeSafe's side and untested here. It is behind the "Scan images" setting; any non-auth failure falls back to a text-only request.
- **Video is judged by its poster frame and text only.** On-topic videos stay blurred.
- **Latency.** A tweet that scrolls into view before its verdict arrives stays lightly blurred for a few hundred milliseconds.
- **Reveals and scores last for the browser session**, not across restarts. The daily count counts tweets with a `spoiler` verdict.
- **Your key lives in `chrome.storage.local`.** Only the service worker and options page read it, and it is only ever sent to `api.typesafe.ai`. Chrome does deliver storage change events (including a new key value) to the content script's isolated world; it ignores them, and X's page scripts cannot see that world.
- Desktop Chrome only. No proxy, so each user needs their own key.
