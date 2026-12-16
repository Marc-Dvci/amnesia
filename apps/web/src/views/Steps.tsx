import { useState, type ReactNode } from 'react';
import { isAddress, type Address } from 'viem';
import { generatePrivateKey, privateKeyToAddress } from 'viem/accounts';

import { dollars, parseDollars, short, txUrl } from '../lib/format';
import type { Wallet } from '../lib/wallet';

function Step({ n, title, state, children }: { n: number; title: string; state: 'done' | 'now' | 'later'; children?: ReactNode }) {
  return (
    <li className={`step ${state}`} aria-current={state === 'now' ? 'step' : undefined}>
      <h3>
        <span className="n">{n}</span> {title}
      </h3>
      {state === 'later' ? null : children}
    </li>
  );
}

function Amount({ id, label, value, onChange }: { id: string; label: string; value: string; onChange: (value: string) => void }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <span className="amount">
        <input id={id} inputMode="decimal" autoComplete="off" value={value} onChange={(e) => onChange(e.target.value)} />
        <span>tUSDT</span>
      </span>
    </div>
  );
}

/** The wallet: get paid, put it in the pool, pay from the pool. */
export function Steps({ wallet }: { wallet: Wallet }) {
  const { saved, busy, notes, quote } = wallet;
  const [putIn, setPutIn] = useState('1,200');
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('300');
  const [gas, setGas] = useState(true);

  const now = !saved.paid ? 1 : !saved.deposit ? 2 : 3;
  const stateOf = (n: number): 'done' | 'now' | 'later' => (n < now ? 'done' : n === now ? 'now' : 'later');
  const depositAmount = parseDollars(putIn);
  const payAmount = parseDollars(amount);
  const ownAddress = to.toLowerCase() === saved.keys.address.toLowerCase();
  const ready = notes !== undefined && BigInt(notes.active) > 0n;

  return (
    <ol className="steps">
      <Step n={1} title="Get paid" state={stateOf(1)}>
        {saved.paid ? (
          <p>A client paid 1,250 tUSDT to your public address {short(saved.keys.address)}. Anyone can see that balance.</p>
        ) : (
          <>
            <p>A client settles your invoice of 1,250 tUSDT, to an address this browser has just created.</p>
            <button className="primary" disabled={Boolean(busy)} onClick={() => void wallet.receive()}>
              Receive the payment
            </button>
          </>
        )}
      </Step>

      <Step n={2} title="Put it in the pool" state={stateOf(2)}>
        {saved.deposit ? (
          <p>
            {dollars(saved.deposit.amount)} tUSDT went in. <a href={txUrl(saved.deposit.txHash)}>See the deposit</a>
          </p>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (depositAmount) void wallet.deposit(depositAmount);
            }}
          >
            <Amount id="deposit" label="Amount" value={putIn} onChange={setPutIn} />
            <button className="primary" disabled={Boolean(busy) || !depositAmount || BigInt(depositAmount) > 1250n * 10n ** 18n}>
              Deposit
            </button>
          </form>
        )}
      </Step>

      <Step n={3} title="Pay from the pool" state={stateOf(3)}>
        {!ready ? (
          <>
            <p>Opens a second tunnel. It finds your money with your keys alone, starting from nothing.</p>
            <button className="primary" disabled={Boolean(busy)} onClick={() => void wallet.findNotes()}>
              Open the paying end
            </button>
          </>
        ) : quote ? (
          <div className="quote">
            <p className="figure">
              {dollars(quote.received)} <small>tUSDT</small>
            </p>
            <p>
              reaches {short(quote.to)}. The relayer charges {dollars(quote.fee)} tUSDT on top.{' '}
              {quote.kind === 'pool'
                ? 'It stays inside the pool: the chain shows neither the amount nor who received it.'
                : 'The chain shows the amount, the time and this address. It does not show which deposit paid.'}
            </p>
            <button className="primary" disabled={Boolean(busy)} onClick={() => void wallet.pay()}>
              Pay
            </button>{' '}
            <button disabled={Boolean(busy)} onClick={wallet.dropQuote}>
              Change
            </button>
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (isAddress(to) && payAmount && !ownAddress) void wallet.review(to as Address, payAmount, gas);
            }}
          >
            <p>{dollars(notes.active)} tUSDT ready in the pool.</p>
            <div className="field">
              <label htmlFor="to">To</label>
              <input
                id="to"
                className="address"
                spellCheck={false}
                autoComplete="off"
                placeholder="0x…"
                value={to}
                onChange={(e) => setTo(e.target.value.trim())}
              />
              <button type="button" className="link" onClick={() => setTo(privateKeyToAddress(generatePrivateKey()))}>
                Use a new address
              </button>
            </div>
            {ownAddress ? <p className="problem">This is the address you deposited from. Paying it would join the two ends for everyone.</p> : null}
            <Amount id="pay" label="Amount they receive" value={amount} onChange={setAmount} />
            <label className="check">
              <input type="checkbox" checked={gas} onChange={(e) => setGas(e.target.checked)} /> Add a little BNB so they can spend it
            </label>
            <button className="primary" disabled={Boolean(busy) || !isAddress(to) || !payAmount || ownAddress}>
              Review
            </button>
          </form>
        )}
        {saved.payments.length > 0 ? (
          <ul className="payments">
            {saved.payments.map((p) => (
              <li key={p.txHash}>
                {dollars(p.received)} tUSDT to {short(p.to)}
                {p.kind === 'pool' ? ', inside the pool' : ''}. <a href={txUrl(p.txHash)}>See the payment</a>
              </li>
            ))}
          </ul>
        ) : null}
      </Step>
    </ol>
  );
}
