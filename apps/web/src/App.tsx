import { useEffect, useState } from 'react';

import { LINKS } from './lib/links';
import { RECORDED_SECONDS, clock, holdLeft } from './lib/timing';
import { useWallet, type Activity, type Wallet } from './lib/wallet';
import { Probes } from './views/Probes';
import { Recorded } from './views/Recorded';
import { Steps } from './views/Steps';
import { Yours } from './views/Yours';

/** Time spent on the current action, against what it took in the recorded live run. */
function Clock({ activity }: { activity: Activity }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  const elapsed = (now - activity.at) / 1000;
  const recorded = activity.action in RECORDED_SECONDS ? RECORDED_SECONDS[activity.action as keyof typeof RECORDED_SECONDS] : undefined;
  return (
    <span className="clock" role="timer">
      {clock(elapsed)}
      {recorded === undefined ? null : elapsed <= recorded ? ` of about ${clock(recorded)}` : `, the recorded run took ${clock(recorded)}`}
    </span>
  );
}

/** Saves the sealed wallet as a file. It opens with the passphrase alone. */
async function download(wallet: Wallet): Promise<void> {
  const text = await wallet.backup();
  if (!text) return;
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'amnesia-wallet-backup.json';
  link.click();
  URL.revokeObjectURL(url);
}

/** One screen: the wallet on the left, what the network saw on the right. */
export function App() {
  const wallet = useWallet();
  // The bypass check opens a tunnel too, but it is not a payment.
  const started = wallet.saved.paid || (Boolean(wallet.busy) && !wallet.probing);
  // A held payment can wait for hours in a background tab: the tab says when it is ready.
  const ready = wallet.hold !== undefined && holdLeft(wallet.hold) === 0;
  useEffect(() => {
    document.title = ready ? 'Ready to pay: Amnesia' : 'Amnesia: private payments on BNB Chain';
  }, [ready]);
  return (
    <>
      <header>
        <a className="name" href="/">
          Amnesia
        </a>
        <nav aria-label="More about Amnesia">
          {LINKS.map(({ label, href }) => (
            <a key={label} href={href}>
              {label}
            </a>
          ))}
        </nav>
        <span className="where">BSC testnet, test money</span>
      </header>
      <main>
        <div className="intro">
          <h1>
            The chain forgets who paid. <span>The network remembers.</span>
          </h1>
          <p>
            Amnesia is a Privacy Pools wallet for BNB Chain. Each end of a payment leaves through its own Nym mixnet tunnel, and the paying end never names the
            account that deposited. It pays people, and it pays AI agents by their number in BNB Chain&apos;s registry.
          </p>
        </div>
        <div className="wallet">
          <Steps wallet={wallet} />
          <p className="status">
            <span role="status">{wallet.busy ? <span className="working">{wallet.busy}</span> : null}</span>
            {wallet.busy && wallet.activity ? <Clock key={wallet.activity.at} activity={wallet.activity} /> : null}
          </p>
          {wallet.error ? (
            <p className="problem" role="alert">
              {wallet.error}
            </p>
          ) : null}
          {wallet.saved.paid && wallet.lock === 'open' ? (
            <p className="keep">
              <button className="link" disabled={Boolean(wallet.busy)} onClick={() => void download(wallet)}>
                Download an encrypted backup
              </button>
              <button className="link" disabled={Boolean(wallet.busy)} onClick={wallet.forget}>
                Forget this wallet
              </button>
            </p>
          ) : null}
        </div>
        <div className="network">
          <p className="key">
            One square is one request. <strong>Its colour is the address the service saw.</strong>
          </p>
          {started ? <Yours wallet={wallet} /> : <Recorded />}
          <Probes wallet={wallet} />
        </div>
      </main>
    </>
  );
}
