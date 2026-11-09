// Client for our classification server (server/), used when no own TypeSafe key is set.
// No chrome.* here: shared by the service worker and the eval harness.

import { JevError } from './jev';
import type { FailureReason, Quota, ServerClassifyRequest, ServerClassifyResponse, ServerError } from './types';

/** Covers the server's own Jev call, its text-only retry and its backoff. */
export const SERVER_TIMEOUT_MS = 12_000;

/** Today's free allowance is used up. Not retryable: the caller waits for `quota.resetAt`. */
export class QuotaError extends JevError {
  override name = 'QuotaError';
  constructor(
    readonly quota: Quota,
    readonly upgradeUrl?: string,
  ) {
    super('quota', 'Daily free limit reached', 429);
  }
  override get retryable(): boolean {
    return false;
  }
}

export interface ServerCallOptions {
  timeoutMs?: number;
  /** Retries after the first attempt, for the per-IP burst limit only. */
  retries?: number;
  onThrottle?: () => void;
}

export interface ServerCallResult {
  response: ServerClassifyResponse;
  latencyMs: number;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isQuota = (q: unknown): q is Quota =>
  !!q && typeof q === 'object' && isNum((q as Quota).used) && isNum((q as Quota).limit) && isNum((q as Quota).resetAt);

/** The server's own Jev failures keep their reason, except `auth`: that is our key, not the user's. */
function upstreamReason(reason: unknown): FailureReason {
  return reason === 'timeout' || reason === 'rate_limit' || reason === 'bad_response' || reason === 'network' ? reason : 'unknown';
}

async function errorFor(res: Response): Promise<JevError> {
  let body: Partial<ServerError> & Record<string, unknown> = {};
  try {
    body = (await res.json()) as typeof body;
  } catch {
    // not JSON: fall through to the status
  }
  if (res.status === 429 && body.error === 'daily_limit' && isQuota(body.quota)) {
    return new QuotaError(body.quota, typeof body.upgradeUrl === 'string' ? body.upgradeUrl : undefined);
  }
  if (res.status === 429) return new JevError('rate_limit', 'Server rate limit', 429);
  if (res.status === 503) return new JevError('unknown', 'Server busy', 503);
  if (res.status === 400 || res.status === 413) return new JevError('bad_request', `Server rejected the request (${res.status})`, res.status);
  if (res.status === 502) return new JevError(upstreamReason(body.reason), 'Server could not reach Jev', 502);
  return new JevError('unknown', `Server HTTP ${res.status}`, res.status);
}

/** One attempt with a hard timeout. */
export async function callServer(serverUrl: string, body: ServerClassifyRequest, opts: ServerCallOptions = {}): Promise<ServerCallResult> {
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? SERVER_TIMEOUT_MS);
  const started = performance.now();
  let res: Response;
  try {
    res = await fetch(new URL('/v1/classify', serverUrl), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: timeout,
      credentials: 'omit',
    });
  } catch (err) {
    if (timeout.aborted) throw new JevError('timeout', 'Server request timed out');
    throw new JevError('network', `Network error${err instanceof Error ? `: ${err.message}` : ''}`);
  }
  if (!res.ok) throw await errorFor(res);

  let response: ServerClassifyResponse;
  try {
    response = (await res.json()) as ServerClassifyResponse;
  } catch {
    throw new JevError('bad_response', 'Server returned invalid JSON', res.status);
  }
  if (!response || typeof response.scores !== 'object' || response.scores === null || !isQuota(response.quota)) {
    throw new JevError('bad_response', 'Server response has no scores', res.status);
  }
  return { response, latencyMs: performance.now() - started };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** callServer with backoff on the per-IP burst limit (429 rate_limited). A daily limit is never retried. */
export async function callServerWithRetry(serverUrl: string, body: ServerClassifyRequest, opts: ServerCallOptions = {}): Promise<ServerCallResult> {
  const retries = opts.retries ?? 2;
  for (let attempt = 0; ; attempt++) {
    try {
      return await callServer(serverUrl, body, opts);
    } catch (err) {
      if (!(err instanceof JevError) || !err.retryable) throw err;
      opts.onThrottle?.();
      if (attempt >= retries) throw err;
      await sleep(400 * 2 ** attempt + Math.random() * 200);
    }
  }
}
