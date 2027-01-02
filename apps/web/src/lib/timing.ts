import type { Payee } from '@amnesia/wallet/payee';
import type { Hex } from 'viem';

import { gap } from './exposure';

/**
 * Seconds each action took on the deployed page in the recorded live run: the time between the run's marks
 * around that action in `results/browser/live-payment.json` (a test checks them against that file).
 */
export const RECORDED_SECONDS = {
  probe: 11,
  receive: 19,
  deposit: 53,
  findNotes: 43,
  review: 15,
  pay: 21,
} as const;

/** Something the wallet does that the person waits for. */
export type Action = keyof typeof RECORDED_SECONDS | 'unlock' | 'restore' | 'exit' | 'agent' | 'collect';

/**
 * How long a quote stays payable, in milliseconds. The relayer holds its price for two minutes, and proving and
 * sending a payment takes part of that, so an older quote is asked for again instead of being sent.
 */
export const QUOTE_FRESH_MS = 75_000;

/** Deposits a held payment waits for. */
export const HOLD_FOR = 3;

/** How often a held payment counts the pool's deposits again, in milliseconds. */
export const HOLD_EVERY_MS = 60_000;

/** A payment put off until other deposits have come in after the person's own. */
export interface Hold {
  payee: Payee;
  amount: Hex;
  gasTopUp: boolean;
  /** Deposits since the person's own when the wait began. */
  from: number;
  /** Deposits since the person's own at the last count. */
  since: number;
}

/** Deposits a held payment still waits for. */
export const holdLeft = ({ from, since }: Hold): number => Math.max(0, HOLD_FOR - (since - from));

/** `m:ss`, from whole seconds. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** A span of time in words, as the rest of the page writes it: `under a minute`, `4 min`, `2 h 05 min`. */
const span = (ms: number): string => (ms < 60_000 ? 'under a minute' : gap(ms));

/**
 * How long that takes where real money moves: measured on 0xbow's production pool on BNB Chain, in the routing
 * report's section 5 (a test checks this sentence against `results/mainnet`).
 */
export const REAL_WAIT = "On BNB Chain's production pool, three more in the same asset typically take about two days.";

/**
 * What the chain's timing alone says about paying now: anyone can bet that a payment comes from one of the
 * last deposits made before it, however well the network hid the two ends.
 *
 * @param since - Deposits the pool took after the person's own; null when that could not be read.
 * @param depositedAt - When the person deposited, milliseconds since the epoch.
 */
export function timingNote(since: number | null | undefined, depositedAt: number | undefined, now: number): string {
  const when = depositedAt === undefined ? '' : `, made ${span(now - depositedAt)} ago`;
  if (since === null || since === undefined) {
    return 'Timing: anyone can bet a payment comes from one of the last deposits before it. Waiting longer after your deposit makes yours harder to pick out.';
  }
  if (since === 0) {
    return `Timing: yours is still the last deposit in the pool${when}. Anyone can bet a payment now comes from it. Waiting until others deposit makes yours harder to pick out. ${REAL_WAIT}`;
  }
  const others = since === 1 ? '1 other deposit' : `${since} other deposits`;
  return `Timing: ${others} since yours${when}. Anyone can bet a payment comes from one of the last deposits before it, so paying now leaves yours among the last ${since + 1}. Waiting for more makes it harder to pick out.`;
}

/**
 * The timing half of the verdict on a payment already made.
 *
 * @param crowd - Deposits the pool took between the person's deposit and the payment; null when unknown.
 * @param gapMs - Time from the deposit to the payment.
 */
export function timingVerdict(crowd: number | null | undefined, gapMs: number): string {
  const apart = `${span(gapMs)} apart`;
  if (crowd === null || crowd === undefined) return `your deposit and this payment are ${apart} on the chain.`;
  if (crowd === 0) return `yours was the last deposit before this payment, ${apart}.`;
  return `yours was among the last ${crowd + 1} deposits before this payment, ${apart}.`;
}
