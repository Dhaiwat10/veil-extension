// Pure daily-counter logic, kept out of limits.ts so tests can import it without `cloudflare:workers`.

import type { PassLink } from './pass';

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

/** When the server first saw an install, and whether it arrived past its IP's new-install quota. */
export interface FirstSeen {
  day: string;
  reduced: boolean;
}

export interface InstallStatus {
  used: number;
  pass: PassLink | null;
  /** Null until the install is registered (src/handler.ts, on its first classify). */
  first: FirstSeen | null;
  /** The install has usage or a pass from before first-seen tracking existed. */
  known: boolean;
}

/** A per-install counter, which also holds the install's link to a GTA 6 Pass and when it was first seen. */
export interface InstallCounter extends Counter {
  /** Today's usage, the pass link and first-seen in one read. */
  status(day: string): Promise<InstallStatus>;
  setPass(link: PassLink | null): Promise<void>;
  /** Records first-seen once; later calls return what was stored. */
  register(first: FirstSeen): Promise<FirstSeen>;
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
export class MemoryCounter implements InstallCounter {
  private state: DayCount | undefined;
  pass: PassLink | null = null;
  first: FirstSeen | null = null;
  async status(day: string): Promise<InstallStatus> {
    return { used: usedOn(this.state, day), pass: this.pass, first: this.first, known: !!this.state || !!this.pass };
  }
  async register(first: FirstSeen) {
    this.first ??= first;
    return this.first;
  }
  async setPass(link: PassLink | null) {
    this.pass = link;
  }
  async used(day: string): Promise<number> {
    return usedOn(this.state, day);
  }
  async add(day: string, tokens: number): Promise<number> {
    this.state = bump(this.state, day, tokens);
    return this.state.used;
  }
}
