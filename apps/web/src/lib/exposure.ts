import type { Address, Hex } from 'viem';

import { dollars, short } from './format';
import type { Saved } from './wallet';

/** One fact any reader of the chain has about the visitor's payment. */
export interface PublicFact {
  what: string;
  value: string;
}

const clock = (at: number): string => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/** `4 min`, `2 h 05 min`. */
export function gap(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`;
}

/**
 * What stays public once the last payment is made: the pool hides which deposit paid, and the chain
 * still shows the deposit, and the amount, recipient and time of a payment to an address. A transfer inside
 * the pool shows only its time.
 *
 * @returns The facts, or undefined before the first payment.
 */
export function publicFacts(saved: Pick<Saved, 'deposit' | 'payments'> & { keys: { address: Address } }): PublicFact[] | undefined {
  const last = saved.payments.at(-1);
  if (!saved.deposit || !last) return undefined;
  const received: Hex = last.received;
  return [
    { what: 'Your deposit', value: `${dollars(saved.deposit.amount)} tUSDT from ${short(saved.keys.address)} at ${clock(saved.deposit.at)}` },
    {
      what: 'Your payment',
      value:
        last.kind === 'pool'
          ? `a transfer inside the pool at ${clock(last.at)}; the amount and the recipient stay hidden`
          : `${dollars(received)} tUSDT to ${short(last.to)}${last.kind === 'one-time' ? ', an address never used before,' : ''} at ${clock(last.at)}`,
    },
    ...(last.kind === 'one-time' && last.agent
      ? [{ what: `Agent ${last.agent.agentId}`, value: 'its number and its public wallet, not that it was paid' }]
      : []),
    { what: 'Time between them', value: gap(last.at - saved.deposit.at) },
  ];
}
