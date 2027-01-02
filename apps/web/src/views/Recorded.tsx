import { useState } from 'react';

import recorded from '../data/recorded.json';
import { colourOf } from '../lib/colours';
import { short, txUrl } from '../lib/format';
import { Squares, Trace } from './Trace';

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

type Run = (typeof recorded)[number];

const total = (counts: Record<string, number | undefined>): number => Object.values(counts).reduce<number>((sum, n) => sum + (n ?? 0), 0);

/** One payment as two fields of colour: every request of the deposit, then every request of the payment. */
function Field({ run }: { run: Run }) {
  const colour = colourOf([run.depositSource, run.paymentSource]);
  return (
    <span className="field-of-colour">
      <span className="end-name">Deposit</span>
      <Squares count={total(run.deposit)} colour={colour(run.depositSource)} />
      <span className="end-name">Payment</span>
      <Squares count={total(run.payment)} colour={colour(run.paymentSource)} marked={run.namesDepositor} mark={colour(run.depositSource)} />
    </span>
  );
}

/** Three payments made on BSC testnet, as the RPC, the ASP and the relayer logged them. */
export function Recorded() {
  const [setup, setSetup] = useState('amnesia');
  const run = recorded.find((r) => r.setup === setup)!;
  const { verdict, because } = SETUPS[setup]!;
  return (
    <section aria-labelledby="recorded-title">
      <h2 id="recorded-title">The same payment, three ways to send it</h2>
      <div className="three" role="group" aria-label="How the payment reached the network">
        {recorded.map((r) => (
          <button key={r.setup} aria-pressed={r.setup === setup} onClick={() => setSetup(r.setup)}>
            <span className="way">{SETUPS[r.setup]!.label}</span>
            <Field run={r} />
            <strong className="outcome">{SETUPS[r.setup]!.verdict}</strong>
          </button>
        ))}
      </div>
      <p className="verdict" aria-live="polite">
        <strong>
          {SETUPS[setup]!.label}: {verdict.toLowerCase()}
        </strong>{' '}
        {because(run.namesDepositor)}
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
