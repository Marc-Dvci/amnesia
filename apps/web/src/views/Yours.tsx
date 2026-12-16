import type { ServiceEvent } from '../lib/protocol';
import type { Wallet } from '../lib/wallet';
import { Trace, type Service, type TraceEnd } from './Trace';

function endOf(source: string | undefined, events: ServiceEvent[], depositor: string): TraceEnd {
  const counts: Partial<Record<Service, number>> = {};
  let namesDepositor = 0;
  for (const event of events) {
    counts[event.provider] = (counts[event.provider] ?? 0) + 1;
    if (JSON.stringify(event).toLowerCase().includes(depositor)) namesDepositor += 1;
  }
  return { source, counts, namesDepositor };
}

/** The visitor's own payment, from the services' logs. */
export function Yours({ wallet }: { wallet: Wallet }) {
  const { sources, seen, keys } = wallet.saved;
  const depositor = keys.address.toLowerCase().slice(2);
  const deposit = { ...endOf(sources.deposit?.tag, seen.deposit, depositor), namesDepositor: 0 };
  const payment = endOf(sources.pay?.tag, seen.pay, depositor);
  const both = seen.deposit.length > 0 && seen.pay.length > 0;
  const same = sources.deposit?.tag === sources.pay?.tag;
  return (
    <section aria-labelledby="yours-title">
      <h2 id="yours-title">What the services know about your payment</h2>
      <p className="verdict" aria-live="polite">
        {!both ? (
          <>This is their own log, read back through your tunnels. It fills in as you go.</>
        ) : same || payment.namesDepositor ? (
          <>
            <strong>Linked.</strong> The two ends share {same ? 'an address' : 'an account name'}.
          </>
        ) : (
          <>
            <strong>Nothing to join.</strong> Two sources, and no request from the second names the first.
          </>
        )}
      </p>
      <Trace deposit={deposit} payment={payment} />
    </section>
  );
}
