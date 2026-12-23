import { publicFacts } from '../lib/exposure';
import { timingVerdict } from '../lib/timing';
import { judge } from '../lib/verdict';
import type { Wallet } from '../lib/wallet';
import { Trace } from './Trace';

/** The visitor's own payment, from the services' logs. */
export function Yours({ wallet }: { wallet: Wallet }) {
  const { sources, seen, keys, deposit: own } = wallet.saved;
  const { deposit, payment, verdict } = judge(sources, seen, { address: keys.address, txHash: own?.txHash, label: own?.label });
  const facts = publicFacts(wallet.saved);
  const last = wallet.saved.payments.at(-1);
  const depositedAt = wallet.saved.deposit?.at;
  return (
    <section aria-labelledby="yours-title">
      <h2 id="yours-title">What the services know about your payment</h2>
      <p className="verdict" aria-live="polite">
        {verdict === 'waiting' ? (
          <>This is their own log, read back through your tunnels. It fills in as you go.</>
        ) : verdict === 'nothing-to-join' ? (
          <>
            <strong>The network joins nothing.</strong> Two sources, and no request from the second names the first.
            {last && depositedAt !== undefined ? (
              <>
                {' '}
                <strong>Timing still can:</strong> {timingVerdict(last.crowd, last.at - depositedAt)}
              </>
            ) : null}
          </>
        ) : (
          <>
            <strong>Linked.</strong> {verdict === 'same-address' ? 'The two ends share an address.' : 'The paying end named your deposit in a request.'}
          </>
        )}
      </p>
      <Trace deposit={deposit} payment={payment} />
      {facts ? (
        <div className="public">
          <h3>Still public on the chain</h3>
          <dl>
            {facts.map((f) => (
              <div key={f.what}>
                <dt>{f.what}</dt>
                <dd>{f.value}</dd>
              </div>
            ))}
          </dl>
          <p>
            The pool hides which deposit paid. Anyone can still pair a deposit and a payment that sit close in time and amount, so a longer wait and a common
            amount make your payment harder to pick out.
          </p>
        </div>
      ) : null}
    </section>
  );
}
