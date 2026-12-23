import type { Service, TraceEnd } from '../views/Trace';
import type { Echo, End, ServiceEvent } from './protocol';

/** Clock margin between the browser and the services, in milliseconds. */
export const SEEN_SKEW_MS = 120_000;

/**
 * Where to start reading an end's requests back from the services' logs: when the end first opened. A Nym
 * exit carries many people's traffic, so older requests from the same exit belong to someone else.
 */
export function seenSince(openedAt: number | undefined, now: number): number {
  return Math.max(0, (openedAt ?? now) - SEEN_SKEW_MS);
}

/** What the services can say about the visitor's payment. */
export type Verdict =
  /** One end has not reached the services yet. */
  | 'waiting'
  /** The services saw one source address at both ends. */
  | 'same-address'
  /** A request from the paying end named the account that deposited, its deposit or the deposit's label. */
  | 'names-depositor'
  /** Two sources, and nothing in the second names the first. */
  | 'nothing-to-join';

/**
 * Counts one end's requests per service, and those whose text names the deposit in any of the given ways.
 *
 * @param names - What names the deposit, lower case, without `0x`: see {@link namesOf}.
 */
export function traceEnd(source: string | undefined, events: readonly ServiceEvent[], names: readonly string[]): TraceEnd {
  const counts: Partial<Record<Service, number>> = {};
  let namesDepositor = 0;
  for (const event of events) {
    counts[event.provider] = (counts[event.provider] ?? 0) + 1;
    const text = JSON.stringify(event).toLowerCase();
    if (names.some((name) => text.includes(name))) namesDepositor += 1;
  }
  return { source, counts, namesDepositor };
}

/** The person's deposit, by everything a request could name it with. */
export interface OwnDeposit {
  address: string;
  txHash?: string;
  /** The label the ASP knows the deposit by. */
  label?: string;
}

/**
 * Every string that names the deposit in a service's log: the account that made it, its transaction and its label.
 * These are the facts the linker ties a payment with, besides the source address.
 */
export function namesOf({ address, txHash, label }: OwnDeposit): string[] {
  // The gateway logs a label as a number in hex, so without leading zeros.
  return [address, txHash, label && `0x${BigInt(label).toString(16)}`].flatMap((name) => (name ? [name.toLowerCase().replace(/^0x/, '')] : []));
}

/** Both ends of the visitor's payment as the services logged them, and what that lets them join. */
export function judge(
  sources: Partial<Record<End, Echo>>,
  seen: Record<End, readonly ServiceEvent[]>,
  own: OwnDeposit,
): { deposit: TraceEnd; payment: TraceEnd; verdict: Verdict } {
  const names = namesOf(own);
  // The deposit end is the depositor: its own requests naming it say nothing new.
  const deposit = { ...traceEnd(sources.deposit?.tag, seen.deposit, names), namesDepositor: 0 };
  const payment = traceEnd(sources.pay?.tag, seen.pay, names);
  let verdict: Verdict = 'nothing-to-join';
  if (seen.deposit.length === 0 || seen.pay.length === 0) verdict = 'waiting';
  else if (sources.deposit?.tag === sources.pay?.tag) verdict = 'same-address';
  else if (payment.namesDepositor) verdict = 'names-depositor';
  return { deposit, payment, verdict };
}
