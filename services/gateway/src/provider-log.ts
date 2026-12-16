import { createHmac } from 'node:crypto';
import { appendFileSync } from 'node:fs';

import type { ProviderEvent } from '@amnesia/linker';

/** One logged request, with the facts the linker reads and the request's outcome. */
export interface LoggedEvent extends ProviderEvent {
  path: string;
  status: number;
  ms: number;
  methods?: string[];
}

/** A logged request as the public provider view shows it: the source is a tag, never the address. */
export interface PublicEvent extends Omit<LoggedEvent, 'source'> {
  source: string;
  /** The source is a known Nym mixnet exit. */
  viaMixnet: boolean;
}

/** Options for {@link ProviderLog}. */
export interface ProviderLogOptions {
  secret: string;
  retentionMs: number;
  /** Measurement runs only: also append raw events to this JSONL file. */
  rawLogPath?: string;
  isMixnetExit: (ip: string) => boolean;
  now?: () => number;
}

/**
 * What each service saw: every request with its arrival time, its source address and the identifying
 * facts it carried.
 *
 * Raw addresses stay in memory for the linker and expire with the retention window. Anything served
 * publicly replaces the address with a keyed tag, so two requests from one source share a tag and
 * nobody can read the address back.
 */
export class ProviderLog {
  private events: LoggedEvent[] = [];
  private readonly now: () => number;

  constructor(private readonly options: ProviderLogOptions) {
    this.now = options.now ?? (() => Date.now());
  }

  /** Records one request. */
  add(event: LoggedEvent): void {
    this.events.push(event);
    if (this.options.rawLogPath) appendFileSync(this.options.rawLogPath, `${JSON.stringify(event)}\n`);
    this.expire();
  }

  private expire(): void {
    const cutoff = this.now() - this.options.retentionMs;
    if (this.events.length > 0 && (this.events[0]?.t ?? 0) < cutoff) this.events = this.events.filter((e) => e.t >= cutoff);
  }

  /** Raw events in the retention window, for the linker. */
  raw(): readonly LoggedEvent[] {
    this.expire();
    return this.events;
  }

  /**
   * Stable public tag for a source address.
   *
   * @returns `src-` and 8 hex digits of an HMAC of the address.
   */
  tag(source: string): string {
    return `src-${createHmac('sha256', this.options.secret).update(source).digest('hex').slice(0, 8)}`;
  }

  /**
   * Events since `since`, with tagged sources.
   *
   * @param since - Milliseconds since the epoch.
   * @param limit - Most recent events to return.
   * @param source - Only events from the source with this tag.
   */
  publicView(since = 0, limit = 500, source?: string): PublicEvent[] {
    return this.raw()
      .filter((e) => e.t >= since)
      .map((e) => ({ ...e, source: this.tag(e.source), viaMixnet: this.options.isMixnetExit(e.source) }))
      .filter((e) => source === undefined || e.source === source)
      .slice(-limit);
  }
}
