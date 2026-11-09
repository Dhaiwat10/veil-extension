// Pure daily-counter logic, kept out of limits.ts so tests can import it without `cloudflare:workers`.

/** What one counter stores: tokens used on one UTC day. A new day starts again from zero. */
export interface DayCount {
  day: string;
  used: number;
}

/** A per-day token counter. Implemented by the DailyCounter Durable Object, and in memory in tests. */
export interface Counter {
  used(day: string): Promise<number>;
  add(day: string, tokens: number): Promise<number>;
}

export function usedOn(state: DayCount | undefined, day: string): number {
  return state && state.day === day ? state.used : 0;
}

export function bump(state: DayCount | undefined, day: string, tokens: number): DayCount {
  return { day, used: usedOn(state, day) + Math.max(0, Math.round(tokens)) };
}

/** `YYYY-MM-DD` in UTC. */
export function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** Epoch ms of the next 00:00 UTC. */
export function nextUtcMidnight(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

/** In-memory counter for tests and local experiments. */
export class MemoryCounter implements Counter {
  private state: DayCount | undefined;
  async used(day: string): Promise<number> {
    return usedOn(this.state, day);
  }
  async add(day: string, tokens: number): Promise<number> {
    this.state = bump(this.state, day, tokens);
    return this.state.used;
  }
}
