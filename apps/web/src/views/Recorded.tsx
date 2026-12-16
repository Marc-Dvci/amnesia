import { useState } from 'react';

import recorded from '../data/recorded.json';
import { short, txUrl } from '../lib/format';
import { Trace } from './Trace';

const SETUPS: Record<string, { label: string; verdict: string; because: (named: number) => string }> = {
  direct: {
    label: 'Plain network',
    verdict: 'Linked.',
    because: () => 'Both ends came from one address. The RPC alone can join them in its own log.',
  },
  'two-tunnels': {
    label: 'Two mixnet tunnels',
    verdict: 'Still linked.',
    because: (named) =>
      `The addresses differ, and ${named === 1 ? 'one RPC read names' : `${named} RPC reads name`} the account that made the deposit. They are the squares with the other colour inside.`,
  },
  amnesia: {
    label: 'Amnesia',
    verdict: 'Nothing to join.',
    because: () => 'Each end has its own tunnel, and the paying end answers those reads on the device.',
  },
};

/** Three payments made on BSC testnet, as the RPC, the ASP and the relayer logged them. */
export function Recorded() {
  const [setup, setSetup] = useState('direct');
  const run = recorded.find((r) => r.setup === setup)!;
  const { verdict, because } = SETUPS[setup]!;
  return (
    <section aria-labelledby="recorded-title">
      <h2 id="recorded-title">The same payment, three ways to send it</h2>
      <div className="choices" role="group" aria-label="How the payment reached the network">
        {recorded.map((r) => (
          <button key={r.setup} aria-pressed={r.setup === setup} onClick={() => setSetup(r.setup)}>
            {SETUPS[r.setup]!.label}
          </button>
        ))}
      </div>
      <p className="verdict" aria-live="polite">
        <strong>{verdict}</strong> {because(run.namesDepositor)}
      </p>
      <Trace
        deposit={{ source: run.depositSource, counts: run.deposit }}
        payment={{ source: run.paymentSource, counts: run.payment, namesDepositor: run.namesDepositor }}
      />
      <p className="proof">
        On BSC testnet: <a href={txUrl(run.depositTx)}>deposit {short(run.depositTx)}</a>, <a href={txUrl(run.paymentTx)}>payment {short(run.paymentTx)}</a>.
      </p>
    </section>
  );
}
