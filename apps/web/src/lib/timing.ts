import { gap } from './exposure';

/**
 * Seconds each action took on the deployed page in the recorded live run: the time between the run's marks
 * around that action in `results/browser/live-payment.json` (a test checks them against that file).
 */
export const RECORDED_SECONDS = {
  probe: 15,
  receive: 16,
  deposit: 65,
  findNotes: 35,
  review: 11,
  pay: 19,
} as const;

/** Something the wallet does that the person waits for. */
export type Action = keyof typeof RECORDED_SECONDS | 'unlock' | 'restore' | 'exit';

/** `m:ss`, from whole seconds. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** A span of time in words, as the rest of the page writes it: `under a minute`, `4 min`, `2 h 05 min`. */
const span = (ms: number): string => (ms < 60_000 ? 'under a minute' : gap(ms));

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
    return `Timing: yours is still the last deposit in the pool${when}. Anyone can bet a payment now comes from it. Waiting until others deposit makes yours harder to pick out.`;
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
