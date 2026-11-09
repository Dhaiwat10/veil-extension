// Durable Object behind every daily counter. One instance per install (`install:<uuid>`) and one
// `global` instance for the spend ceiling. Each stores a single { day, used } record; the first
// write on a new UTC day starts again from zero, so nothing needs cleaning up.
//
// Storage calls inside a Durable Object hold its input gate, so the read-modify-write in `add`
// is never interleaved with another request to the same instance.

import { DurableObject } from 'cloudflare:workers';
import { bump, usedOn, type Counter, type DayCount } from './counter';

const KEY = 'count';

export class DailyCounter extends DurableObject implements Counter {
  async used(day: string): Promise<number> {
    return usedOn(await this.ctx.storage.get<DayCount>(KEY), day);
  }

  async add(day: string, tokens: number): Promise<number> {
    const next = bump(await this.ctx.storage.get<DayCount>(KEY), day, tokens);
    await this.ctx.storage.put(KEY, next);
    return next.used;
  }
}
