// Worker entry: wires Cloudflare bindings to the request handler (src/handler.ts).

import { configFromEnv, handle, type Env as Vars } from './handler';
import type { DailyCounter } from './limits';

export { DailyCounter } from './limits';

interface Env extends Vars {
  COUNTERS: DurableObjectNamespace<DailyCounter>;
  /** [[ratelimits]] binding; may be missing in some local setups. */
  IP_LIMITER?: RateLimit;
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const counter = (name: string) => env.COUNTERS.get(env.COUNTERS.idFromName(name));
    const limiter = env.IP_LIMITER;
    return handle(request, {
      config: configFromEnv(env),
      counters: { install: (id) => counter(`install:${id}`), global: () => counter('global') },
      ...(limiter ? { rateLimit: async (key: string) => (await limiter.limit({ key })).success } : {}),
      waitUntil: (p) => ctx.waitUntil(p),
    });
  },
} satisfies ExportedHandler<Env>;
