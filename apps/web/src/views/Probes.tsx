import { PROBE_APIS, cellOf, summarizeProbes } from '../lib/probes';
import type { Wallet } from '../lib/wallet';

const API_NAMES: Record<(typeof PROBE_APIS)[number], string> = {
  fetch: 'fetch',
  xhr: 'XMLHttpRequest',
  websocket: 'WebSocket',
  eventsource: 'EventSource',
  beacon: 'sendBeacon',
  image: 'image load',
  webrtc: 'WebRTC peer connection',
};

const CELL: Record<'guard' | 'policy' | 'both' | 'left' | 'unknown', string> = {
  guard: 'refused by the guard',
  policy: 'refused by the security policy',
  both: 'refused by both',
  left: 'left the browser',
  unknown: 'failed for another reason',
};

/** Tries to reach the services around the tunnel, and shows what stopped each attempt. */
export function Probes({ wallet }: { wallet: Wallet }) {
  const { probes, busy } = wallet;
  const summary = probes ? summarizeProbes(probes) : undefined;
  return (
    <section className="probes" aria-labelledby="probes-title">
      <h2 id="probes-title">Can anything go around the tunnel?</h2>
      <p>
        This tab tries to reach the RPC, the ASP and the relayer directly, from the page and from the worker that holds the paying end&apos;s tunnel, with seven
        browser APIs. A refusal counts only when the guard threw it or the browser reported a policy violation.
      </p>
      <button disabled={Boolean(busy)} onClick={() => void wallet.probe()}>
        Try to go around the tunnel
      </button>
      {summary ? (
        <>
          <p className="verdict" aria-live="polite">
            {summary.leaked.length === 0 && summary.unknown.length === 0 ? (
              <>
                <strong>
                  {summary.refused} of {summary.total} refused
                </strong>{' '}
                before leaving the browser: {summary.byGuard} by the wallet&apos;s guard, {summary.byPolicy} by the page&apos;s security policy.
              </>
            ) : (
              <>
                <strong>
                  {summary.leaked.length} left the browser, {summary.unknown.length} failed for another reason
                </strong>{' '}
                ({summary.refused} of {summary.total} refused).
              </>
            )}
          </p>
          <table className="probe-table">
            <thead>
              <tr>
                <th scope="col">API</th>
                <th scope="col">From the page</th>
                <th scope="col">From the tunnel worker</th>
              </tr>
            </thead>
            <tbody>
              {PROBE_APIS.map((api) => {
                const cells = (['page', 'tunnel worker'] as const).map((from) => cellOf(probes!, api, from));
                if (cells.every((c) => c === undefined)) return null;
                return (
                  <tr key={api}>
                    <th scope="row">{API_NAMES[api]}</th>
                    {cells.map((cell, i) => (
                      <td key={i} className={cell === 'left' || cell === 'unknown' ? 'left' : undefined}>
                        {cell ? CELL[cell] : 'not available here'}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </>
      ) : null}
    </section>
  );
}
