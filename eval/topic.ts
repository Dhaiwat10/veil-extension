// Quick check for free-text topic muting: `npm run eval:topic -- AI` (or crypto, etc.).
// Classifies a small mixed set of tweets and YouTube video titles and prints which ones would be
// hidden at each sensitivity.

import { readFileSync } from 'node:fs';
import { buildRequest, isHidden, parseResponse } from '../src/classifier';
import { callJevWithRetry } from '../src/jev';
import { topicPreset } from '../src/presets';
import { SENSITIVITIES, type ClassifierInput } from '../src/types';

function apiKey(): string {
  if (process.env.TYPESAFE_API_KEY) return process.env.TYPESAFE_API_KEY.trim();
  try {
    const m = /^TYPESAFE_API_KEY=(.*)$/m.exec(readFileSync(new URL('../.env', import.meta.url), 'utf8'));
    return m?.[1]?.trim().replace(/^["']|["']$/g, '') ?? '';
  } catch {
    return '';
  }
}

const TWEETS = [
  'Claude just refactored my whole codebase in 10 minutes. We are so back',
  'hot take: most "agents" are just a for loop around an LLM',
  'OpenAI is reportedly raising again at a ridiculous valuation',
  'GPU prices are insane right now, every lab is buying H200s',
  'my prompt engineering skills peaked at "please, it\'s for my grandma"',
  'Bitcoin just broke its all-time high again, my timeline is unbearable',
  'gm. wagmi. ETH to 10k',
  'Lost my seed phrase. 4 ETH gone. never touching a hardware wallet again',
  'Solana memecoin season is back and I am not okay',
  'Just ran my first half marathon! 1:52, legs are destroyed',
  'Made sourdough for the first time, it actually rose',
  'The new Dune trailer gave me chills',
  'Anyone have good restaurant recs in Lisbon?',
  'Arsenal really bottled it again, unreal',
  'My cat knocked my coffee onto my keyboard at 7am',
];

/** YouTube video listings: [title, channel]. */
const VIDEOS: Array<[string, string]> = [
  ['I let Claude build my whole app in a weekend', 'Fireship Fan'],
  ['This changes everything (again)', 'Two Minute Papers'],
  ['Miami in 48 hours: beaches, Cuban coffee and Little Havana', 'Wander Weekly'],
];

const base = { quoted: '', cardTitle: '', imageAlts: [] };
const INPUTS: Array<{ label: string; input: ClassifierInput }> = [
  ...TWEETS.map((text) => ({ label: text, input: { ...base, kind: 'tweet' as const, author: '@eval', title: '', text } })),
  ...VIDEOS.map(([title, channel]) => ({ label: `▶ ${title}`, input: { ...base, kind: 'video' as const, author: channel, title, text: '' } })),
];

const topic = process.argv.slice(2).join(' ').trim() || 'AI';
const key = apiKey();
if (!key) {
  console.error('Missing TYPESAFE_API_KEY (set it in .env).');
  process.exit(2);
}

const preset = topicPreset(topic);
console.log(`Muting "${preset.label}" · ${TWEETS.length} tweets, ${VIDEOS.length} videos\n`);
console.log('hide R B S   score   post');

const rows = await Promise.all(
  INPUTS.map(async ({ label, input }) => {
    const body = buildRequest(preset, input);
    const started = performance.now();
    const { response } = await callJevWithRetry(body, { apiKey: key });
    return { text: label, scores: parseResponse(response, preset, false), ms: performance.now() - started };
  }),
);

for (const { text, scores } of rows) {
  const marks = SENSITIVITIES.map((s) => (isHidden(scores, s, preset) ? '●' : '·')).join(' ');
  console.log(`     ${marks}   ${scores.spoiler.toFixed(2)}    ${text.slice(0, 70)}`);
}
const ms = rows.map((r) => r.ms).sort((a, b) => a - b);
console.log(`\nlatency p50 ${Math.round(ms[Math.floor(ms.length / 2)]!)} ms · max ${Math.round(ms.at(-1)!)} ms`);
