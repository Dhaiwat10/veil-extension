// Minimal Jev HTTP client on plain fetch. Shared by the service worker, the server and the eval harness.
// Never logs or embeds the API key in errors.

import type { FailureReason, JevRequest, JevResponse } from './types';

export const JEV_ENDPOINT = 'https://api.typesafe.ai/v1/systemone';
export const DEFAULT_TIMEOUT_MS = 4000;

export class JevError extends Error {
  override name = 'JevError';
  constructor(
    readonly reason: FailureReason,
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
  /** 429 (rate limit) and 529 (overloaded) are worth retrying with backoff. */
  get retryable(): boolean {
    return this.status === 429 || this.status === 529;
  }
}

export interface CallOptions {
  apiKey: string;
  /** Defaults to JEV_ENDPOINT; the server overrides it in tests. */
  endpoint?: string;
  timeoutMs?: number;
  /** Sends `TypeSafe-Danger-Zone-Images: true` (experimental image input). */
  images?: boolean;
  signal?: AbortSignal;
}

export interface CallResult {
  response: JevResponse;
  latencyMs: number;
}

function reasonFor(status: number): FailureReason {
  if (status === 401 || status === 403) return 'auth';
  if (status === 429 || status === 529) return 'rate_limit';
  if (status === 400 || status === 422) return 'bad_request';
  return 'unknown';
}

async function errorDetail(res: Response): Promise<string> {
  try {
    const body = (await res.text()).slice(0, 300);
    return body ? `: ${body}` : '';
  } catch {
    return '';
  }
}

/** One HTTP attempt with a hard timeout. */
export async function callJev(body: JevRequest, opts: CallOptions): Promise<CallResult> {
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${opts.apiKey}`,
    'Content-Type': 'application/json',
  };
  if (opts.images) headers['TypeSafe-Danger-Zone-Images'] = 'true';

  const started = performance.now();
  let res: Response;
  try {
    res = await fetch(opts.endpoint ?? JEV_ENDPOINT, { method: 'POST', headers, body: JSON.stringify(body), signal });
  } catch (err) {
    if (timeout.aborted) throw new JevError('timeout', 'Jev request timed out');
    throw new JevError('network', `Network error${err instanceof Error ? `: ${err.message}` : ''}`);
  }

  if (!res.ok) {
    throw new JevError(reasonFor(res.status), `Jev HTTP ${res.status}${await errorDetail(res)}`, res.status);
  }

  let response: JevResponse;
  try {
    response = (await res.json()) as JevResponse;
  } catch {
    throw new JevError('bad_response', 'Jev returned invalid JSON', res.status);
  }
  if (!response || typeof response !== 'object' || typeof response.answers !== 'object' || response.answers === null) {
    throw new JevError('bad_response', 'Jev response has no answers', res.status);
  }
  return { response, latencyMs: performance.now() - started };
}

export interface RetryOptions extends CallOptions {
  /** Retries after the first attempt, for 429/529 only. */
  retries?: number;
  /** Called on every 429/529 so the caller can lower its concurrency. */
  onThrottle?: () => void;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** callJev with exponential backoff (plus jitter) on 429 / 529. */
export async function callJevWithRetry(body: JevRequest, opts: RetryOptions): Promise<CallResult> {
  const retries = opts.retries ?? 2;
  for (let attempt = 0; ; attempt++) {
    try {
      return await callJev(body, opts);
    } catch (err) {
      if (!(err instanceof JevError) || !err.retryable) throw err;
      opts.onThrottle?.();
      if (attempt >= retries) throw err;
      await sleep(300 * 2 ** attempt + Math.random() * 200);
    }
  }
}
