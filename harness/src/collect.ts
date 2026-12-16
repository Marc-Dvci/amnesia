/**
 * Saves what the gateway's services logged while an experiment runs: every request with its tagged source,
 * and the chain as the linker reads it. The gateway keeps its log in memory, so the collector copies it out
 * as it grows.
 *
 * Usage: pnpm --filter @amnesia/harness collect <services.json> <out-dir> [minutes]
 *   Writes <out-dir>/events.jsonl (appended) and <out-dir>/chain.json (rewritten), until `minutes` have
 *   passed (default 240) or the process is stopped.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import type { ChainDeposit, ChainWithdrawal, ProviderEvent } from '@amnesia/linker';
import type { ServiceEndpoints } from '@amnesia/wallet';

/** The chain as the gateway's linker reads it. */
export interface ChainView {
  indexedThrough: string;
  deposits: ChainDeposit[];
  withdrawals: ChainWithdrawal[];
}

/** A logged request as the gateway's public view serves it. */
export type CollectedEvent = ProviderEvent & { path: string; status: number; ms: number; viaMixnet: boolean };

/** A stable identity for an event, so overlapping reads keep one copy. */
export const eventKey = (e: CollectedEvent): string => JSON.stringify(e);

/**
 * Copies new events out of the gateway's public log.
 *
 * Each read overlaps the previous one by `overlapMs`, and events already seen are dropped, so a request
 * logged late (its time is when it arrived, not when it finished) is still caught.
 */
export class EventCollector {
  private since = 0;
  private readonly seen = new Map<string, number>();

  constructor(
    private readonly gateway: string,
    private readonly fetchFn: typeof fetch = fetch,
    private readonly overlapMs = 90_000,
  ) {}

  /** Marks events already saved, so a restarted collector does not write them twice. */
  remember(events: readonly CollectedEvent[]): void {
    for (const e of events) {
      this.seen.set(eventKey(e), e.t);
      this.since = Math.max(this.since, e.t - this.overlapMs);
    }
  }

  /** @returns Events not returned before, oldest first. */
  async poll(): Promise<CollectedEvent[]> {
    const response = await this.fetchFn(`${this.gateway}/provider/events?since=${this.since}`);
    if (!response.ok) throw new Error(`/provider/events answered HTTP ${response.status}`);
    const { events } = (await response.json()) as { events: CollectedEvent[] };
    const fresh = events.filter((e) => !this.seen.has(eventKey(e)));
    this.remember(fresh);
    for (const [key, t] of this.seen) if (t < this.since - this.overlapMs) this.seen.delete(key);
    return fresh.sort((a, b) => a.t - b.t);
  }

  /** @returns The chain as the gateway's linker reads it now. */
  async chain(): Promise<ChainView> {
    const response = await this.fetchFn(`${this.gateway}/provider/chain`);
    if (!response.ok) throw new Error(`/provider/chain answered HTTP ${response.status}`);
    return (await response.json()) as ChainView;
  }
}

/** Reads a JSONL file of collected events. */
export function readEvents(path: string): CollectedEvent[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as CollectedEvent);
}

async function main(): Promise<void> {
  const [servicesPath, outArg, minutes = '240'] = process.argv.slice(2).filter((a) => a !== '--');
  if (!servicesPath || !outArg) throw new Error('usage: collect <services.json> <out-dir> [minutes]');
  const cwd = process.env.INIT_CWD ?? process.cwd();
  const services = JSON.parse(readFileSync(resolve(cwd, servicesPath), 'utf8')) as ServiceEndpoints;
  if (!services.echoUrl) throw new Error('the services file has no echo URL to find the gateway by');
  const gateway = new URL(services.echoUrl).origin;
  const out = resolve(cwd, outArg);
  mkdirSync(out, { recursive: true });
  const eventsPath = join(out, 'events.jsonl');
  const collector = new EventCollector(gateway);
  collector.remember(readEvents(eventsPath));
  const stopAt = Date.now() + Number(minutes) * 60_000;
  let rounds = 0;
  while (Date.now() < stopAt) {
    try {
      const fresh = await collector.poll();
      if (fresh.length > 0) appendFileSync(eventsPath, fresh.map((e) => `${JSON.stringify(e)}\n`).join(''));
      if (rounds % 12 === 0) writeFileSync(join(out, 'chain.json'), `${JSON.stringify(await collector.chain(), null, 2)}\n`);
      console.log(`${new Date().toISOString()} +${fresh.length} events`);
    } catch (error) {
      console.error(`${new Date().toISOString()} ${error instanceof Error ? error.message : String(error)}`);
    }
    rounds += 1;
    await new Promise((r) => setTimeout(r, 10_000));
  }
  writeFileSync(join(out, 'chain.json'), `${JSON.stringify(await collector.chain(), null, 2)}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
