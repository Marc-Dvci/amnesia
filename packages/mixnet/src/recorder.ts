import type { FlowKind, FlowRecord, Route, Side } from './flows.js';

/** Receives every record as it is written. */
export type FlowListener = (record: FlowRecord) => void;

/** Per-kind summary used by the routing report. */
export interface FlowSummary {
  kind: FlowKind;
  route: Route;
  count: number;
  failures: number;
  medianMs: number;
  p90Ms: number;
}

function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return sorted[index] ?? 0;
}

/**
 * Keeps the record of every request a client sends, in order.
 *
 * The wallet's "what the network saw" panel and the routing report both read from one recorder, so the
 * two always describe the same requests.
 */
export class FlowRecorder {
  private readonly records: FlowRecord[] = [];
  private readonly listeners = new Set<FlowListener>();
  private nextId = 1;

  /** @param now - Clock in milliseconds; injected so tests are repeatable. */
  constructor(private readonly now: () => number = () => Date.now()) {}

  /** Current time on the recorder's clock. */
  time(): number {
    return this.now();
  }

  /**
   * Appends a record and notifies listeners.
   *
   * @param record - Everything but the id.
   * @returns The stored record.
   */
  add(record: Omit<FlowRecord, 'id'>): FlowRecord {
    const stored: FlowRecord = { ...record, id: this.nextId++ };
    this.records.push(stored);
    for (const listener of this.listeners) listener(stored);
    return stored;
  }

  /** @returns A copy of every record, oldest first. */
  all(): FlowRecord[] {
    return [...this.records];
  }

  /** @returns Records for one side of the payment. */
  bySide(side: Side): FlowRecord[] {
    return this.records.filter((r) => r.side === side);
  }

  /**
   * Subscribes to new records.
   *
   * @returns A function that removes the listener.
   */
  subscribe(listener: FlowListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** @returns True when no request left the client outside the mixnet. */
  allOnMixnet(): boolean {
    return this.records.every((r) => r.route !== 'clearnet');
  }

  /** @returns Count, failures and latency per flow kind and route, sorted by kind. */
  summary(): FlowSummary[] {
    const groups = new Map<string, FlowRecord[]>();
    for (const r of this.records) {
      const key = `${r.kind}|${r.route}`;
      const list = groups.get(key) ?? [];
      list.push(r);
      groups.set(key, list);
    }
    return [...groups.entries()]
      .map(([key, list]) => {
        const [kind, route] = key.split('|') as [FlowKind, Route];
        const durations = list
          .filter((r) => r.ok)
          .map((r) => r.durationMs)
          .sort((a, b) => a - b);
        return {
          kind,
          route,
          count: list.length,
          failures: list.filter((r) => !r.ok).length,
          medianMs: quantile(durations, 0.5),
          p90Ms: quantile(durations, 0.9),
        };
      })
      .sort((a, b) => (a.kind === b.kind ? a.route.localeCompare(b.route) : a.kind.localeCompare(b.kind)));
  }

  /** Removes every record. */
  clear(): void {
    this.records.length = 0;
  }
}
