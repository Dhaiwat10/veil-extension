// Eval harness: runs every labelled post through the same classifier the extension uses and
// reports recall / precision of the hide decision per sensitivity, the mistakes, and latency.
//
//   npm run eval                                   # eval/tweets.jsonl, 4 in parallel
//   npm run eval -- --file eval/youtube.jsonl      # YouTube video listings
//   npm run eval -- --concurrency 2
//   npm run eval -- --generic "GTA 6"              # the spoiler preset the extension uses for any typed title
//                                                  # (without --generic: the original hand-tuned GTA preset, as a baseline)
//   npm run eval -- --file eval/spoilers-film.jsonl --generic "Dune: Part Three"
//   npm run eval -- --server http://localhost:8787    # through our server (server/, `npm run dev` there)
//                                                  # instead of calling Jev directly; implies --generic
//
// A line with `title` is a YouTube video listing ({ title, channel?, text? }); otherwise a tweet ({ text }).

import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { buildRequest, isHidden, parseResponse } from '../src/classifier';
import { JevError, callJevWithRetry } from '../src/jev';
import { gta6 } from '../src/presets/gta6';
import { genericSpoilerPreset, presetForLabel } from '../src/presets';
import { callServerWithRetry } from '../src/server';
import { SENSITIVITIES, type ClassifierInput, type Scores, type Sensitivity } from '../src/types';

const serverAt = process.argv.indexOf('--server');
const serverUrl = serverAt >= 0 ? process.argv[serverAt + 1] : undefined;
const genericAt = process.argv.indexOf('--generic');
const title = genericAt >= 0 ? (process.argv[genericAt + 1] ?? 'GTA 6') : 'GTA 6';
// The server only knows presets it can build from a label, so --server always uses the generic preset.
const preset = genericAt >= 0 || serverUrl ? genericSpoilerPreset(title) : gta6;
/** What a user would type for this preset; the server rebuilds the preset from it. */
const label = `${title} spoilers`;
/** One install per run, so the server's daily allowance starts fresh. */
const evalInstall = randomUUID();

type Label = 'spoiler' | 'on_topic_safe' | 'unrelated';
interface Line {
  text?: string;
  title?: string;
  channel?: string;
  label: Label;
  note?: string;
}
interface Result {
  line: Line;
  scores?: Scores;
  latencyMs?: number;
  /** Jev input tokens (direct) or the install's running total after this post (server). */
  tokens?: number;
  error?: string;
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

/** Minimal .env reader: KEY=VALUE lines, optional quotes, # comments. Does not override real env vars. */
function loadEnv(file: string): void {
  if (!existsSync(file)) return;
  for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(raw);
    if (!m || raw.trimStart().startsWith('#')) continue;
    const [, key, value = ''] = m;
    if (key && process.env[key] === undefined) process.env[key] = value.replace(/^(['"])(.*)\1$/, '$2');
  }
}

function loadLines(file: string): Line[] {
  const name = path.relative(root, file);
  return readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map((l, i) => [l.trim(), i + 1] as const)
    .filter(([l]) => l && !l.startsWith('//'))
    .map(([l, n]) => {
      const parsed = JSON.parse(l) as Line;
      const hasContent = typeof parsed.title === 'string' || typeof parsed.text === 'string';
      if (!hasContent || !['spoiler', 'on_topic_safe', 'unrelated'].includes(parsed.label)) {
        throw new Error(`${name} line ${n}: needs "text" or "title", and a valid "label"`);
      }
      return parsed;
    });
}

function stringArg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return (i >= 0 ? process.argv[i + 1] : undefined) ?? fallback;
}

function arg(name: string, fallback: number): number {
  const i = process.argv.indexOf(`--${name}`);
  const v = i >= 0 ? Number(process.argv[i + 1]) : NaN;
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

function inputFor(line: Line): ClassifierInput {
  const base = { quoted: '', cardTitle: '', imageAlts: [] };
  if (line.title !== undefined) {
    return { ...base, kind: 'video', author: line.channel ?? '', title: line.title, text: line.text ?? '' };
  }
  return { ...base, kind: 'tweet', author: '@eval', title: '', text: line.text ?? '' };
}

/** What the report prints for a line. */
const display = (line: Line) => (line.title !== undefined ? `▶ ${line.title}` : (line.text ?? ''));

async function classifyLine(line: Line, apiKey: string): Promise<Result> {
  try {
    if (serverUrl) {
      const { response, latencyMs } = await callServerWithRetry(serverUrl, { install: evalInstall, post: inputFor(line), topics: [label] });
      const scores = response.scores[preset.id];
      if (!scores) throw new Error(`server returned no scores for ${preset.id}`);
      return { line, scores, latencyMs, tokens: response.quota.used };
    }
    const body = buildRequest(preset, inputFor(line));
    const { response, latencyMs } = await callJevWithRetry(body, { apiKey });
    const result: Result = { line, scores: parseResponse(response, preset, false), latencyMs };
    if (response.usage) result.tokens = response.usage.input_tokens;
    return result;
  } catch (err) {
    if (err instanceof JevError && err.reason === 'auth') throw err;
    return { line, error: err instanceof Error ? err.message : String(err) };
  }
}

async function runAll(lines: Line[], apiKey: string, concurrency: number): Promise<Result[]> {
  const results: Result[] = new Array(lines.length);
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < lines.length) {
      const i = next++;
      results[i] = await classifyLine(lines[i]!, apiKey);
      process.stderr.write(`\r  ${++done}/${lines.length}`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, lines.length) }, worker));
  process.stderr.write('\r\x1b[K');
  return results;
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

const pct = (n: number, d: number) => (d === 0 ? '   n/a' : `${((100 * n) / d).toFixed(1).padStart(5)}%`);
const f2 = (n: number | undefined) => (n === undefined ? '  -  ' : n.toFixed(2));

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return NaN;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

function report(results: Result[], file: string): void {
  const ok = results.filter((r): r is Result & { scores: Scores; latencyMs: number } => !!r.scores);
  const failed = results.filter((r) => r.error);
  const short = (s: string, n = 72) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

  const via = serverUrl ? `via server ${serverUrl}` : 'direct to Jev';
  console.log(`\nNo Spoilers Ahead eval · ${file} · preset ${preset.id}@${preset.version} · ${via} · ${ok.length}/${results.length} classified\n`);

  // Hide decision per sensitivity. Positive = labelled spoiler.
  console.log('sensitivity  threshold  recall   precision  hidden  misses  false alarms');
  for (const s of SENSITIVITIES) {
    let tp = 0, fp = 0, fn = 0;
    for (const r of ok) {
      const hidden = isHidden(r.scores, s, preset);
      const positive = r.line.label === 'spoiler';
      if (hidden && positive) tp++;
      else if (hidden) fp++;
      else if (positive) fn++;
    }
    console.log(
      `${s.padEnd(11)}  ${preset.thresholds.spoiler[s].toFixed(2).padStart(9)}  ${pct(tp, tp + fn)}  ${pct(tp, tp + fp).padStart(9)}  ${String(tp + fp).padStart(6)}  ${String(fn).padStart(6)}  ${String(fp).padStart(12)}`,
    );
  }

  // Topic detection, as a sanity check for the media rule.
  const topicHits = ok.filter((r) => (r.scores.aboutTopic >= preset.thresholds.topic) === (r.line.label !== 'unrelated')).length;
  console.log(`\nabout_topic accuracy (≥ ${preset.thresholds.topic}): ${pct(topicHits, ok.length).trim()}`);

  // Mistakes, marked with the sensitivities that get them wrong: R B S.
  const marks = (r: (typeof ok)[number]) =>
    SENSITIVITIES.map((s: Sensitivity) => {
      const wrong = isHidden(r.scores, s, preset) !== (r.line.label === 'spoiler');
      return wrong ? s[0]!.toUpperCase() : '·';
    }).join('');
  const mistakes = ok.filter((r) => marks(r) !== '···');
  const misses = mistakes.filter((r) => r.line.label === 'spoiler');
  const alarms = mistakes.filter((r) => r.line.label !== 'spoiler');

  const row = (r: (typeof ok)[number]) =>
    `  ${marks(r)}  spoiler ${f2(r.scores.spoiler)}  topic ${f2(r.scores.aboutTopic)}  ${short(display(r.line))}${r.line.note ? `  [${r.line.note}]` : ''}`;

  console.log(`\nMisses (spoilers shown) · wrong at R/B/S`);
  console.log(misses.length ? misses.map(row).join('\n') : '  none');
  console.log(`\nFalse alarms (safe posts hidden) · wrong at R/B/S`);
  console.log(alarms.length ? alarms.map((r) => `${row(r)}  (${r.line.label})`).join('\n') : '  none');

  const lat = ok.map((r) => r.latencyMs).sort((a, b) => a - b);
  console.log(
    `\nLatency over ${lat.length} requests: p50 ${percentile(lat, 50).toFixed(0)} ms · p95 ${percentile(lat, 95).toFixed(0)} ms · max ${(lat.at(-1) ?? NaN).toFixed(0)} ms`,
  );
  const tokens = ok.flatMap((r) => (r.tokens === undefined ? [] : [r.tokens]));
  if (tokens.length) {
    const total = serverUrl ? Math.max(...tokens) : tokens.reduce((a, b) => a + b, 0);
    console.log(`Jev input tokens: ${total} total · ${(total / ok.length).toFixed(0)} per post${serverUrl ? ' (from the server quota)' : ''}`);
  }
  if (process.argv.includes('--scores')) {
    console.log('\nScores (spoiler / about_topic) per line:');
    for (const r of ok) console.log(`  ${f2(r.scores.spoiler)} ${f2(r.scores.aboutTopic)}  ${short(display(r.line), 60)}`);
  }

  if (failed.length) {
    console.log(`\nFailed (${failed.length}):`);
    for (const r of failed) console.log(`  ${short(display(r.line), 50)}  ->  ${r.error}`);
  }
  console.log('');
}

// ---------------------------------------------------------------------------

async function main(): Promise<number> {
  loadEnv(path.join(root, '.env'));
  if (serverUrl && presetForLabel(label).id !== preset.id) {
    console.error(`"${label}" does not select ${preset.id}`);
    return 2;
  }
  const apiKey = serverUrl ? '' : process.env.TYPESAFE_API_KEY?.trim();
  if (!serverUrl && !apiKey) {
    console.error('TYPESAFE_API_KEY is not set. Copy .env.example to .env and paste your TypeSafe key.');
    return 2;
  }

  const file = path.resolve(root, stringArg('file', 'eval/tweets.jsonl'));
  const lines = loadLines(file);
  const concurrency = arg('concurrency', 4);
  console.error(`Classifying ${lines.length} posts from ${path.relative(root, file)} (concurrency ${concurrency})…`);

  let results: Result[];
  try {
    results = await runAll(lines, apiKey ?? '', concurrency);
  } catch (err) {
    if (err instanceof JevError && err.reason === 'auth') {
      console.error('\nThe API rejected the key (401). Check TYPESAFE_API_KEY in .env.');
      return 2;
    }
    throw err;
  }

  report(results, path.relative(root, file));
  return results.some((r) => r.scores) ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
