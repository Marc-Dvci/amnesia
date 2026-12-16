import type { Probe } from './wallet';

/** The network APIs a probe tries, in the order the table lists them. */
export const PROBE_APIS = ['fetch', 'xhr', 'websocket', 'eventsource', 'beacon', 'image', 'webrtc'] as const;

/** How a set of bypass probes went. */
export interface ProbeSummary {
  total: number;
  refused: number;
  byGuard: number;
  byPolicy: number;
  /** Attempts that left the browser. */
  leaked: Probe[];
  /** Attempts that failed for another reason: nothing proves they stayed in the browser. */
  unknown: Probe[];
}

/** Counts the refusals and what made them. */
export function summarizeProbes(probes: readonly Probe[]): ProbeSummary {
  return {
    total: probes.length,
    refused: probes.filter((p) => p.refused).length,
    byGuard: probes.filter((p) => p.refused && p.by === 'guard').length,
    byPolicy: probes.filter((p) => p.refused && p.by === 'csp').length,
    leaked: probes.filter((p) => p.by === 'none'),
    unknown: probes.filter((p) => p.by === 'unknown'),
  };
}

/**
 * What stopped one API from one place, over every target it tried.
 *
 * @returns `guard`, `policy`, `both` when the targets were stopped by different layers, `left` when any
 * attempt left the browser, `unknown` when one failed for another reason, or undefined when that API was
 * not tried there.
 */
export function cellOf(probes: readonly Probe[], api: Probe['api'], from: Probe['from']): 'guard' | 'policy' | 'both' | 'left' | 'unknown' | undefined {
  const mine = probes.filter((p) => p.api === api && p.from === from);
  if (mine.length === 0) return undefined;
  if (mine.some((p) => p.by === 'none')) return 'left';
  if (mine.some((p) => p.by === 'unknown')) return 'unknown';
  const by = new Set(mine.map((p) => p.by));
  if (by.size > 1) return 'both';
  return by.has('guard') ? 'guard' : 'policy';
}
