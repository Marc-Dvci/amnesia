import { useWallet } from './lib/wallet';
import { Probes } from './views/Probes';
import { Recorded } from './views/Recorded';
import { Steps } from './views/Steps';
import { Yours } from './views/Yours';

/** One screen: the wallet on the left, what the network saw on the right. */
export function App() {
  const wallet = useWallet();
  // The bypass check opens a tunnel too, but it is not a payment.
  const started = wallet.saved.paid || (Boolean(wallet.busy) && !wallet.probing);
  return (
    <>
      <header>
        <a className="name" href="/">
          Amnesia
        </a>
        <span className="where">BSC testnet, test money</span>
      </header>
      <main>
        <div className="intro">
          <h1>
            The chain forgets who paid. <span>The network remembers.</span>
          </h1>
          <p>
            Amnesia is a Privacy Pools wallet for BNB Chain. Each end of a payment leaves through its own Nym mixnet tunnel, and the paying end never names the
            account that deposited.
          </p>
        </div>
        <div className="wallet">
          <Steps wallet={wallet} />
          <p className="status" role="status">
            {wallet.busy ? <span className="working">{wallet.busy}</span> : null}
          </p>
          {wallet.error ? (
            <p className="problem" role="alert">
              {wallet.error}
            </p>
          ) : null}
          {wallet.saved.paid ? (
            <button className="link" disabled={Boolean(wallet.busy)} onClick={wallet.forget}>
              Forget this wallet
            </button>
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
