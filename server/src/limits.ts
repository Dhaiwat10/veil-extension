// Durable Objects.
//
// DailyCounter: every daily counter. One instance per install (`install:<uuid>`), plus `global`
// and `total` for the spend ceilings. Each stores a single { day, used } record; the first write on
// a new UTC day starts again from zero, so nothing needs cleaning up. Install instances also hold
// a link to their GTA 6 Pass licence, if any.
//
// Licence: one instance per GTA 6 Pass key (`licence:<sha256(key)>`): the purchase and its devices.
//
// Storage calls inside a Durable Object hold its input gate, so each read-modify-write below is
// never interleaved with another request to the same instance.

import { DurableObject } from 'cloudflare:workers';
import { bump, usedOn, type DayCount, type FirstSeen, type InstallCounter, type InstallStatus } from './counter';
import { addDevice, removeDevice, withFacts, type LicenceRecord, type LicenceStore, type PassLink } from './pass';

const KEY = 'count';
const PASS = 'pass';
const FIRST = 'first';

export class DailyCounter extends DurableObject implements InstallCounter {
  async used(day: string): Promise<number> {
    return usedOn(await this.ctx.storage.get<DayCount>(KEY), day);
  }

  async add(day: string, tokens: number): Promise<number> {
    const next = bump(await this.ctx.storage.get<DayCount>(KEY), day, tokens);
    await this.ctx.storage.put(KEY, next);
    return next.used;
  }

  async status(day: string): Promise<InstallStatus> {
    const got = await this.ctx.storage.get<DayCount | PassLink | FirstSeen>([KEY, PASS, FIRST]);
    const count = got.get(KEY) as DayCount | undefined;
    const pass = (got.get(PASS) as PassLink | undefined) ?? null;
    return { used: usedOn(count, day), pass, first: (got.get(FIRST) as FirstSeen | undefined) ?? null, known: !!count || !!pass };
  }

  async register(first: FirstSeen): Promise<FirstSeen> {
    const current = await this.ctx.storage.get<FirstSeen>(FIRST);
    if (current) return current;
    await this.ctx.storage.put(FIRST, first);
    return first;
  }

  async setPass(link: PassLink | null): Promise<void> {
    if (link) await this.ctx.storage.put(PASS, link);
    else await this.ctx.storage.delete(PASS);
  }
}

const RECORD = 'licence';

export class Licence extends DurableObject implements LicenceStore {
  async get(): Promise<LicenceRecord | null> {
    return (await this.ctx.storage.get<LicenceRecord>(RECORD)) ?? null;
  }

  async save(facts: Omit<LicenceRecord, 'devices' | 'removals'>): Promise<LicenceRecord> {
    const next = withFacts(await this.get(), facts);
    await this.ctx.storage.put(RECORD, next);
    return next;
  }

  async addDevice(install: string, label: string, now: number, max: number) {
    const r = addDevice(await this.get(), install, label, now, max);
    if (r.ok) await this.ctx.storage.put(RECORD, r.record);
    return r;
  }

  async removeDevice(install: string, now: number, limited: boolean, maxPerWeek: number) {
    const r = removeDevice(await this.get(), install, now, limited, maxPerWeek);
    if (r.ok) await this.ctx.storage.put(RECORD, r.record);
    return r;
  }
}
