// Worker entry: wires Cloudflare bindings to the request handler (src/handler.ts).

import { configFromEnv, handle, type Env as Vars } from './handler';
import type { DailyCounter, Licence } from './limits';

export { DailyCounter, Licence } from './limits';

interface Env extends Vars {
  COUNTERS: DurableObjectNamespace<DailyCounter>;
  /** GTA 6 Pass licences, one instance per key (`licence:<sha256>`). */
  LICENCES: DurableObjectNamespace<Licence>;
  /** [[ratelimits]] binding; may be missing in some local setups. */
  IP_LIMITER?: RateLimit;
  /** Workers Static Assets (../site). */
  ASSETS?: Fetcher;
  /** "Notify me" list; missing until the namespace is created (see wrangler.toml). */
  SIGNUPS?: KVNamespace;
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const counter = (name: string) => env.COUNTERS.get(env.COUNTERS.idFromName(name));
    const limiter = env.IP_LIMITER;
    return handle(request, {
      config: configFromEnv(env),
      counters: {
        install: (id) => counter(`install:${id}`),
        global: () => counter('global'),
        total: () => counter('total'),
        newInstalls: (ipHash) => counter(`newinstalls:${ipHash}`),
      },
      licences: (hash) => env.LICENCES.get(env.LICENCES.idFromName(`licence:${hash}`)),
      ...(env.ASSETS ? { assets: env.ASSETS } : {}),
      ...(env.SIGNUPS ? { signups: env.SIGNUPS } : {}),
      ...(limiter ? { rateLimit: async (key: string) => (await limiter.limit({ key })).success } : {}),
      waitUntil: (p) => ctx.waitUntil(p),
    });
  },
} satisfies ExportedHandler<Env>;
