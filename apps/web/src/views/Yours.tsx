import { publicFacts } from '../lib/exposure';
import { judge } from '../lib/verdict';
import type { Wallet } from '../lib/wallet';
import { Trace } from './Trace';

/** The visitor's own payment, from the services' logs. */
export function Yours({ wallet }: { wallet: Wallet }) {
  const { sources, seen, keys } = wallet.saved;
  const { deposit, payment, verdict } = judge(sources, seen, keys.address);
  const facts = publicFacts(wallet.saved);
  return (
    <section aria-labelledby="yours-title">
      <h2 id="yours-title">What the services know about your payment</h2>
      <p className="verdict" aria-live="polite">
        {verdict === 'waiting' ? (
          <>This is their own log, read back through your tunnels. It fills in as you go.</>
        ) : verdict === 'nothing-to-join' ? (
          <>
            <strong>Nothing to join.</strong> Two sources, and no request from the second names the first.
          </>
        ) : (
          <>
            <strong>Linked.</strong> The two ends share {verdict === 'same-address' ? 'an address' : 'an account name'}.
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
