import type { ProviderEvent } from '@amnesia/linker';
import type { FlowRecord } from '@amnesia/mixnet';
import { describe, expect, it } from 'vitest';

import { EventCollector, type ChainView, type CollectedEvent } from '../src/collect.js';
import { renderLinkage, scoreExperiment } from '../src/linkage.js';
import type { NetworkSetup, SessionResult } from '../src/session.js';

const hex = (n: number, width = 64): `0x${string}` => `0x${n.toString(16).padStart(width, '0')}`;
const address = (n: number): `0x${string}` => hex(n, 40);

/** One finished payment, as rehearse writes it. */
function session(n: number, setup: NetworkSetup, tags: [string, string], mixnet: boolean): SessionResult {
  const record = (kind: FlowRecord['kind'], durationMs: number): FlowRecord => ({
    id: 1,
    kind,
    route: mixnet ? 'mixnet' : 'clearnet',
    side: 'deposit',
    method: 'POST',
    origin: 'https://gateway.test',
    path: '/rpc',
    rpcMethods: [],
    startedAt: 0,
    durationMs,
    status: 200,
    ok: true,
    bytesOut: 0,
    bytesIn: 0,
  });
  return {
    setup,
    startedAt: n * 1_000_000,
    finishedAt: n * 1_000_000 + 200_000,
    deposit: { address: address(0xa00 + n), depositTx: hex(0xd00 + n), label: hex(0x1a00 + n), amount: '1200', echo: { tag: tags[0], viaMixnet: mixnet } },
    pay: { withdrawalTx: hex(0xe00 + n), recipient: address(0xf00 + n), amount: '300', relayFee: '0.084', echo: { tag: tags[1], viaMixnet: mixnet } },
    tunnelSetupMs: mixnet ? [4000, 6000] : [],
    attempts: { deposit: 1, pay: 1 },
    flows: [],
    records: [record('rpc.read', mixnet ? 800 : 100), record('relayer.quote', mixnet ? 1500 : 300)],
  };
}

/** What the services logged for one payment: the deposit end, then the paying end. */
function logged(s: SessionResult, namesDepositor: boolean, pollsReceipt: boolean): ProviderEvent[] {
  const t = s.startedAt;
  const [d, w] = [s.deposit.echo.tag, s.pay.echo.tag];
  return [
    { t: t + 1_000, provider: 'faucet', source: d, action: 'faucet-drip', address: s.deposit.address.toLowerCase() },
    { t: t + 2_000, provider: 'rpc', source: d, action: 'broadcast', sender: s.deposit.address.toLowerCase() },
    ...(namesDepositor ? [{ t: t + 100_000, provider: 'rpc' as const, source: w, action: 'read' as const, addresses: [s.deposit.address.toLowerCase()] }] : []),
    { t: t + 150_000, provider: 'relayer', source: w, action: 'relay-submit', recipient: s.pay.recipient.toLowerCase() },
    ...(pollsReceipt ? [{ t: t + 155_000, provider: 'rpc' as const, source: w, action: 'receipt-poll' as const, txHash: s.pay.withdrawalTx }] : []),
  ];
}

const chainOf = (sessions: SessionResult[]): ChainView => ({
  indexedThrough: '1',
  deposits: sessions.map((s) => ({
    txHash: s.deposit.depositTx,
    depositor: s.deposit.address.toLowerCase(),
    time: s.startedAt + 2_000,
    label: s.deposit.label,
  })),
  withdrawals: sessions.map((s) => ({ txHash: s.pay.withdrawalTx, recipient: s.pay.recipient.toLowerCase(), time: s.startedAt + 160_000 })),
});

describe('scoreExperiment', () => {
  const sessions = [
    session(1, 'direct', ['home-1', 'home-1'], false),
    session(2, 'direct', ['home-2', 'home-2'], false),
    session(3, 'two-tunnels', ['exit-a', 'exit-b'], true),
    session(4, 'amnesia', ['exit-c', 'exit-d'], true),
    session(5, 'amnesia', ['exit-e', 'exit-f'], true),
  ];
  const events = sessions.flatMap((s) => logged(s, s.setup === 'two-tunnels', s.setup === 'direct'));
  const report = scoreExperiment(events, chainOf(sessions), sessions);
  const of = (setup: NetworkSetup) => report.setups.find((s) => s.setup === setup)!;

  it('ties every plain-network payment to its deposit through the shared source', () => {
    expect(of('direct').pooled).toMatchObject({ withdrawals: 2, linkedUniquely: 2, unlinked: 0 });
    expect(of('direct').rpcAlone.linkedUniquely).toBe(2);
    expect(of('direct').vectors).toEqual({ 'faucet-drip': 2, 'broadcast-sender': 2 });
    expect(of('direct').sameSourceBothEnds).toBe(2);
  });

  it('ties a two-tunnel payment through the read that names the depositor, once the relayer log is pooled', () => {
    expect(of('two-tunnels').pooled.linkedUniquely).toBe(1);
    expect(of('two-tunnels').rpcAlone.linkedUniquely).toBe(0);
    expect(of('two-tunnels').vectors).toEqual({ 'depositor-read': 1 });
    expect(of('two-tunnels').sameSourceBothEnds).toBe(0);
  });

  it('leaves an Amnesia payment untied, with every earlier deposit still open', () => {
    expect(of('amnesia').pooled).toMatchObject({ withdrawals: 2, linkedUniquely: 0, narrowed: 0, unlinked: 2, meanAnonymitySet: 4.5 });
    expect(of('amnesia').vectors).toEqual({});
    expect(of('amnesia').mixnetBothEnds).toBe(2);
  });

  it('ties each payment to the last deposit before it by timing alone, whatever the network hid', () => {
    expect(of('amnesia').timing).toEqual({ withdrawals: 2, mostRecent: 2, amongLastThree: 2, medianRank: 1, medianGapSeconds: 158 });
    expect(of('direct').timing.mostRecent).toBe(2);
  });

  it('strikes out the deposits the logs already tied to other payments', () => {
    // Before payment 4: deposits 1 to 4, of which 1, 2 and 3 are tied elsewhere. Before payment 5: 1 to 5.
    expect(of('amnesia').openAfterStrikingTied).toBe(1.5);
    expect(of('direct').openAfterStrikingTied).toBe(1);
  });

  it('reports a setup with no payments as zero rather than dropping it', () => {
    expect(of('one-tunnel')).toMatchObject({ sessions: 0, medianTunnelMs: null, pooled: { withdrawals: 0 } });
  });

  it('gives latency per request kind for each setup', () => {
    const read = report.latency.find((l) => l.kind === 'rpc.read');
    expect(read?.bySetup.direct).toEqual({ n: 2, medianMs: 100, p90Ms: 100, failures: 0 });
    expect(read?.bySetup.amnesia).toMatchObject({ n: 2, medianMs: 800 });
  });

  it('refuses to score a payment the chain view does not hold yet', () => {
    const stale = { ...chainOf(sessions), withdrawals: chainOf(sessions).withdrawals.slice(0, -1) };
    expect(() => scoreExperiment(events, stale, sessions)).toThrow('predates 1 transaction');
  });

  it('renders one row per setup in each table', () => {
    const md = renderLinkage(report);
    expect(md).toContain('| Plain network | 2 | 2 | 0 | 0 | 2 |');
    expect(md).toContain('| Amnesia | 2 | 0 | 0 | 2 | 0 | 4.5 | none |');
    expect(md).toContain('| Amnesia | 2 | 158 | 2 | 2 | 1 | 1.5 |');
    expect(md.match(/^\| Amnesia /gm)).toHaveLength(3);
  });
});

describe('EventCollector', () => {
  const event = (t: number, path = '/rpc'): CollectedEvent => ({
    t,
    provider: 'rpc',
    source: 'src-1',
    action: 'read',
    path,
    status: 200,
    ms: 5,
    viaMixnet: true,
  });

  it('returns each event once across overlapping reads, and asks from before the last event it saw', async () => {
    const served: CollectedEvent[][] = [[event(1_000), event(2_000)], [event(2_000), event(3_000)], [event(3_000)]];
    const asked: string[] = [];
    const fakeFetch = ((url: string) => {
      asked.push(new URL(url).searchParams.get('since') ?? '');
      return Promise.resolve(Response.json({ events: served.shift() ?? [] }));
    }) as typeof fetch;
    const collector = new EventCollector('https://gateway.test', fakeFetch, 500);
    expect((await collector.poll()).map((e) => e.t)).toEqual([1_000, 2_000]);
    expect((await collector.poll()).map((e) => e.t)).toEqual([3_000]);
    expect(await collector.poll()).toEqual([]);
    expect(asked).toEqual(['0', '1500', '2500']);
  });

  it('skips events a previous run already saved', async () => {
    const fakeFetch = (() => Promise.resolve(Response.json({ events: [event(1_000), event(1_000, '/asp/x')] }))) as unknown as typeof fetch;
    const collector = new EventCollector('https://gateway.test', fakeFetch);
    collector.remember([event(1_000)]);
    expect((await collector.poll()).map((e) => e.path)).toEqual(['/asp/x']);
  });

  it('fails loudly when the gateway does not answer', async () => {
    const fakeFetch = (() => Promise.resolve(new Response('', { status: 503 }))) as unknown as typeof fetch;
    await expect(new EventCollector('https://gateway.test', fakeFetch).poll()).rejects.toThrow('HTTP 503');
  });
});
