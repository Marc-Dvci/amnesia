import { useState, type ReactNode } from 'react';
import { isAddress, type Address } from 'viem';
import { generatePrivateKey, privateKeyToAddress } from 'viem/accounts';

import { dollars, parseDollars, short, txUrl } from '../lib/format';
import { HOLD_FOR, REAL_WAIT, holdLeft, timingNote, type Hold } from '../lib/timing';
import { MIN_PASSPHRASE } from '../lib/vault';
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

function Passphrase({ id, label, value, onChange, fresh }: { id: string; label: string; value: string; onChange: (value: string) => void; fresh: boolean }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="password"
        autoComplete={fresh ? 'new-password' : 'current-password'}
        minLength={MIN_PASSPHRASE}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

/** Opens a backup file with its passphrase, in place of the wallet this browser holds. */
function Restore({ wallet }: { wallet: Wallet }) {
  const [file, setFile] = useState<string>();
  const [pass, setPass] = useState('');
  return (
    <details className="restore">
      <summary>Restore from a backup</summary>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (file) void wallet.restore(file, pass);
        }}
      >
        <div className="field">
          <label htmlFor="backup-file">Backup file</label>
          <input id="backup-file" type="file" accept=".json,application/json" onChange={(e) => void e.target.files?.[0]?.text().then(setFile)} />
        </div>
        <Passphrase id="backup-passphrase" label="Its passphrase" value={pass} onChange={setPass} fresh={false} />
        <button disabled={Boolean(wallet.busy) || !file || !pass}>Restore</button>
      </form>
    </details>
  );
}

/** A wallet saved here, sealed: the passphrase opens it. */
function Unlock({ wallet }: { wallet: Wallet }) {
  const [pass, setPass] = useState('');
  return (
    <div className="lock">
      <h3>Unlock your wallet</h3>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (pass) void wallet.unlock(pass);
        }}
      >
        <p>This browser holds a wallet locked with a passphrase.</p>
        <Passphrase id="unlock-passphrase" label="Passphrase" value={pass} onChange={setPass} fresh={false} />
        <button className="primary" disabled={Boolean(wallet.busy) || !pass}>
          Unlock
        </button>
      </form>
      <Restore wallet={wallet} />
      <p>
        <button className="link" disabled={Boolean(wallet.busy)} onClick={wallet.forget}>
          Forget it and start a new wallet
        </button>{' '}
        The test money in it is lost, unless you kept a backup.
      </p>
    </div>
  );
}

/** A wallet an earlier version of this page saved without a passphrase. */
function SealPlain({ wallet }: { wallet: Wallet }) {
  const [pass, setPass] = useState('');
  return (
    <div className="lock">
      <h3>Lock your wallet</h3>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (pass.length >= MIN_PASSPHRASE) void wallet.sealPlain(pass);
        }}
      >
        <p>An earlier version of this page saved your keys in this browser without encrypting them. Choose a passphrase to lock them.</p>
        <Passphrase id="seal-passphrase" label="Passphrase" value={pass} onChange={setPass} fresh />
        <button className="primary" disabled={Boolean(wallet.busy) || pass.length < MIN_PASSPHRASE}>
          Lock it
        </button>
      </form>
    </div>
  );
}

/** A payment waiting for other people's deposits, which are what hides one in time. */
function Held({ wallet, hold }: { wallet: Wallet; hold: Hold }) {
  const left = holdLeft(hold);
  const busy = Boolean(wallet.busy);
  return (
    <div className="quote">
      <p className="figure">
        {HOLD_FOR - left} <small>of {HOLD_FOR} deposits</small>
      </p>
      {left > 0 ? (
        <p role="status">
          Your payment of {dollars(hold.amount)} tUSDT to {short(hold.to)} waits for {left === 1 ? '1 more deposit' : `${left} more deposits`} in the pool. This
          page counts them every minute while it stays open. {REAL_WAIT}
        </p>
      ) : (
        <p role="status">
          {HOLD_FOR} others have deposited since you began to wait. Your payment of {dollars(hold.amount)} tUSDT to {short(hold.to)} is ready to review.
        </p>
      )}
      <button className="primary" disabled={busy} onClick={() => void wallet.review(hold.to, hold.amount, hold.gasTopUp)}>
        {left > 0 ? 'Review it now' : 'Review'}
      </button>{' '}
      <button disabled={busy} onClick={wallet.stopWaiting}>
        Stop waiting
      </button>
    </div>
  );
}

/** The wallet: get paid, put it in the pool, pay from the pool. */
export function Steps({ wallet }: { wallet: Wallet }) {
  if (wallet.lock === 'locked') return <Unlock wallet={wallet} />;
  if (wallet.lock === 'plain') return <SealPlain wallet={wallet} />;
  return <Open wallet={wallet} />;
}

function Open({ wallet }: { wallet: Wallet }) {
  const { saved, busy, notes, quote, hold } = wallet;
  const [pass, setPass] = useState('');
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
        ) : wallet.lock === 'open' ? (
          <>
            <p>A client settles your invoice of 1,250 tUSDT, to an address this browser has just created.</p>
            <button className="primary" disabled={Boolean(busy)} onClick={() => void wallet.receive()}>
              Receive the payment
            </button>
          </>
        ) : (
          <>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (pass.length >= MIN_PASSPHRASE) void wallet.receive(pass);
              }}
            >
              <p>A client settles your invoice of 1,250 tUSDT, to an address this browser has just created.</p>
              <Passphrase id="passphrase" label="Choose a passphrase" value={pass} onChange={setPass} fresh />
              <p className="hint">Your keys are saved in this browser encrypted with it. You need it to come back to this wallet.</p>
              <button className="primary" disabled={Boolean(busy) || pass.length < MIN_PASSPHRASE}>
                Receive the payment
              </button>
            </form>
            <Restore wallet={wallet} />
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
        {saved.exit ? (
          <p>
            You took {dollars(saved.exit.value)} tUSDT back to {short(saved.keys.address)}. The chain shows this account taking its deposit back.{' '}
            <a href={txUrl(saved.exit.txHash)}>See the exit</a>
          </p>
        ) : !ready ? (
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
            <p className="timing">{timingNote(quote.crowd, saved.deposit?.at, Date.now())}</p>
            <button className="primary" disabled={Boolean(busy)} onClick={() => void wallet.pay()}>
              Pay
            </button>{' '}
            <button disabled={Boolean(busy)} onClick={wallet.dropQuote}>
              Change
            </button>
            {quote.crowd === null ? null : (
              <button disabled={Boolean(busy)} onClick={wallet.waitForOthers}>
                Wait for {HOLD_FOR} more deposits
              </button>
            )}
          </div>
        ) : hold ? (
          <Held wallet={wallet} hold={hold} />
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
        {saved.deposit && !saved.exit && saved.payments.length === 0 && !quote && !hold ? (
          <div className="exit">
            <p>
              If the pool never approves your deposit, you can take it back to {short(saved.keys.address)}. That is public: the chain shows this account taking
              its deposit back.
            </p>
            <button disabled={Boolean(busy)} onClick={() => void wallet.exit()}>
              Take the deposit back
            </button>
          </div>
        ) : null}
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
