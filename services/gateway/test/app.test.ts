import { describe, expect, it } from 'vitest';

import { createApp, type AppDeps } from '../src/app.js';
import type { AspService } from '../src/asp.js';
import type { GatewayConfig } from '../src/config.js';
import { ChainIndexer } from '../src/indexer.js';
import type { Faucet } from '../src/faucet.js';
import type { NymExits } from '../src/nym-exits.js';
import { ProviderLog } from '../src/provider-log.js';
import type { RawLog } from '../src/upstream.js';
import { ABIS, DEPLOYMENT, FakeUpstream, NATIVE, rawLog } from './fixtures.js';

const ALICE = '0x00000000000000000000000000000000000a11ce';
const FRESH = '0x0000000000000000000000000000000000f4e511';
const TX_DEPOSIT = `0x${'d1'.repeat(32)}` as const;
const TX_WITHDRAW = `0x${'e2'.repeat(32)}` as const;

const config: GatewayConfig = {
  port: 0,
  upstreamRpc: 'fake://upstream',
  broadcastRpcs: ['fake://upstream'],
  nodePort: 0,
  indexRpc: 'fake://upstream',
  deployment: DEPLOYMENT,
  postmanKey: `0x${'01'.repeat(32)}`,
  aspPrivateKey: `0x${'02'.repeat(32)}`,
  faucetDripWei: 1n,
  faucetDollars: 1n,
  faucetDailyLimit: 1,
  approvalDelaySec: 1,
  relayerUpstream: 'http://relayer.test',
  logSecret: 'secret',
  publicRetentionMs: 3_600_000,
  logsChunk: 1000n,
};

const EXIT_IP = '193.70.87.192';
const HOME_IP = '203.0.113.7';

function build(logs: RawLog[] = [], relayer?: typeof fetch, relayerReady?: Promise<void>, more: Partial<AppDeps> = {}) {
  const upstream = new FakeUpstream(120n, logs);
  const indexer = new ChainIndexer(upstream.asUpstream(), DEPLOYMENT);
  const asp = {
    tick: () => Promise.resolve(),
    stats: () => ({ labels: 0, approved: 0, publishedRoot: '0', undecryptable: 0 }),
    rootResponse: () => ({ root: '0' }),
    leavesResponse: () => ({ leaves: [] }),
    statusOf: () => ({ status: 'unknown' }),
    publicKeyResponse: () => ({ publicKey: '0x00' }),
    labelOfDeposit: () => undefined,
    publicKey: '0x00',
  } as unknown as AspService;
  const exits = { has: (ip: string) => ip === EXIT_IP, size: 1 } as unknown as NymExits;
  const log = new ProviderLog({ secret: 'secret', retentionMs: 3_600_000, isMixnetExit: (ip) => exits.has(ip) });
  const relayed: { url: string; body?: string }[] = [];
  const answering = ((url: string, init?: RequestInit) => {
    relayed.push({ url, body: init?.body as string | undefined });
    return Promise.resolve(new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } }));
  }) as typeof fetch;
  const app = createApp({
    config,
    upstream: upstream.asUpstream(),
    indexer,
    asp,
    log,
    exits,
    fetchFn: relayer ?? answering,
    relayerReady,
    waitingTransactions: () => 3,
    ...more,
  });
  return { app, log, upstream, relayed };
}

const rpc = (body: unknown, ip = HOME_IP): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
  body: JSON.stringify(body),
});

describe('gateway routes', () => {
  it('says in its health check how many of its own transactions are waiting', async () => {
    const response = await build().app.request('/health');
    expect(await response.json()).toMatchObject({ ok: true, waitingTransactions: 3 });
  });

  it('answers in words when no node takes the faucet payment, so the page can show them', async () => {
    const faucet = { address: '0x00', drip: () => Promise.reject(new Error('txpool is full')) } as unknown as Faucet;
    const { app } = build([], undefined, undefined, { faucet });
    const response = await app.request('/faucet', { method: 'POST', body: '{"address":"0x01"}' });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ refused: expect.stringContaining('Try again') as string });
  });

  it('gives a signed transaction to the broadcaster, not to the upstream alone', async () => {
    const taken: string[] = [];
    const send = (raw: string) => {
      taken.push(raw);
      return Promise.resolve(TX_DEPOSIT);
    };
    const { app, upstream } = build([], undefined, undefined, { broadcaster: { send } });
    const response = await app.request('/rpc', rpc({ jsonrpc: '2.0', id: 9, method: 'eth_sendRawTransaction', params: ['0x02f86161'] }));
    expect(await response.json()).toEqual({ jsonrpc: '2.0', id: 9, result: TX_DEPOSIT });
    expect(taken).toEqual(['0x02f86161']);
    expect(upstream.calls).toHaveLength(0);
  });

  it('forwards an allowed JSON-RPC call and logs who sent it', async () => {
    const { app, log, upstream } = build();
    const response = await app.request('/rpc', rpc({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }));
    expect(response.status).toBe(200);
    expect(upstream.calls).toHaveLength(1);
    expect(log.raw()[0]).toMatchObject({ provider: 'rpc', source: HOME_IP, methods: ['eth_chainId'] });
  });

  it('refuses a method it does not serve with a JSON-RPC error, without contacting the upstream', async () => {
    const { app, upstream } = build();
    const response = await app.request('/rpc', rpc({ jsonrpc: '2.0', id: 7, method: 'debug_traceTransaction', params: [] }));
    const body = (await response.json()) as { id: number; error: { code: number } };
    expect(response.status).toBe(200);
    expect(body).toMatchObject({ id: 7, error: { code: -32601 } });
    expect(upstream.calls).toHaveLength(0);
  });

  it('hides the ASP admin API', async () => {
    const { app } = build();
    expect((await app.request('/asp/admin/approve-label', { method: 'POST' })).status).toBe(404);
  });

  it('logs the label a status request names', async () => {
    const { app, log } = build();
    await app.request('/asp/labels/255/status', { headers: { 'x-forwarded-for': HOME_IP } });
    expect(log.raw()[0]).toMatchObject({ provider: 'asp', action: 'label-status', label: '0xff' });
  });

  it('proxies the relayer and logs the recipient of a relay request', async () => {
    const { app, log, relayed } = build();
    const recipient = '0x00000000000000000000000000000000000f4e51';
    await app.request('/relayer/v1/relay/evm/97/withdrawal', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': EXIT_IP },
      body: JSON.stringify({ withdrawal: { recipient } }),
    });
    expect(relayed[0]?.url).toBe('http://relayer.test/v1/relay/evm/97/withdrawal');
    expect(log.raw()[0]).toMatchObject({ provider: 'relayer', action: 'relay-submit', recipient, source: EXIT_IP });
  });

  it('answers a scan of the whole history in one query, waiting for its index to reach a head it has not seen yet', async () => {
    const { app, upstream } = build();
    const filter = { address: DEPLOYMENT.poolAddress, fromBlock: `0x${DEPLOYMENT.deploymentBlock.toString(16)}`, toBlock: '0x7d' };
    setTimeout(() => (upstream.head = 126n), 50);
    const response = await app.request('/rpc', rpc({ jsonrpc: '2.0', id: 7, method: 'eth_getLogs', params: [filter] }));
    expect(await response.json()).toEqual({ jsonrpc: '2.0', id: 7, result: [] });
    expect(upstream.calls).toHaveLength(0);
  });

  it('serves every other route before the relayer is up, and holds a relayer request until it is', async () => {
    let up!: () => void;
    const { app, relayed } = build([], undefined, new Promise<void>((resolve) => (up = resolve)));
    const held = app.request('/relayer/v1/details');
    expect((await app.request('/health')).status).toBe(200);
    expect((await app.request('/echo')).status).toBe(200);
    expect(relayed).toHaveLength(0);
    up();
    expect((await held).status).toBe(200);
    expect(relayed).toHaveLength(1);
  });

  it('answers 502 when the relayer is unreachable', async () => {
    const { app } = build([], () => Promise.reject(new TypeError('fetch failed')));
    const response = await app.request('/relayer/v1/details');
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: 'relayer_unreachable' });
  });

  it('echoes the source address and whether it is a Nym exit', async () => {
    const { app } = build();
    const viaExit = (await (await app.request('/echo', { headers: { 'x-forwarded-for': EXIT_IP } })).json()) as { ip: string; viaMixnet: boolean };
    const direct = (await (await app.request('/echo', { headers: { 'x-forwarded-for': HOME_IP } })).json()) as { ip: string; viaMixnet: boolean };
    expect(viaExit).toMatchObject({ ip: EXIT_IP, viaMixnet: true });
    expect(direct).toMatchObject({ ip: HOME_IP, viaMixnet: false });
  });

  it('ignores the addresses a caller writes into X-Forwarded-For', async () => {
    const { app } = build();
    const forged = { headers: { 'x-forwarded-for': `${EXIT_IP}, ${HOME_IP}` } };
    expect(await (await app.request('/echo', forged)).json()).toMatchObject({ ip: HOME_IP, viaMixnet: false });
  });

  it("shows one source its own events and nobody else's", async () => {
    const { app } = build();
    const call = { jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] };
    await app.request('/rpc', rpc(call, HOME_IP));
    await app.request('/rpc', rpc(call, EXIT_IP));
    const { tag } = (await (await app.request('/echo', { headers: { 'x-forwarded-for': EXIT_IP } })).json()) as { tag: string };
    const { events } = (await (await app.request(`/provider/events?source=${tag}`)).json()) as { events: { source: string }[] };
    expect(events.map((e) => e.source)).toEqual([tag]);
  });

  it('serves the chain as the linker reads it: deposits with their depositor, relayed withdrawals with their recipient', async () => {
    const { app } = build([
      rawLog(
        ABIS.entrypoint,
        'Deposited',
        { _asset: NATIVE, _depositor: ALICE, _value: 10n ** 16n, _fee: 0n },
        { address: DEPLOYMENT.entrypointAddress, block: 102, tx: TX_DEPOSIT, index: 1 },
      ),
      rawLog(
        ABIS.pool,
        'Deposited',
        { outputCommitment: 777n, asset: NATIVE, depositedValue: 10n ** 16n, caller: DEPLOYMENT.entrypointAddress },
        { address: DEPLOYMENT.poolAddress, block: 102, tx: TX_DEPOSIT, index: 2 },
      ),
      rawLog(
        ABIS.relay,
        'Relayed',
        { _asset: NATIVE, _recipient: FRESH, _recipientAmount: 1n, _feeRecipient: ALICE, _fee: 1n, _gasFunding: 0n },
        { address: DEPLOYMENT.privacyPoolRelayAddress, block: 110, tx: TX_WITHDRAW, index: 0 },
      ),
    ]);
    const body = (await (await app.request('/provider/chain')).json()) as { indexedThrough: string; deposits: unknown[]; withdrawals: unknown[] };
    expect(body.indexedThrough).toBe('120');
    expect(body.deposits).toEqual([{ txHash: TX_DEPOSIT, depositor: ALICE, time: 102_000 }]);
    expect(body.withdrawals).toEqual([{ txHash: TX_WITHDRAW, recipient: FRESH, time: 110_000 }]);
  });

  it('answers a log query on the pool from its index, without the upstream, and logs what the query named', async () => {
    const deposit = rawLog(
      ABIS.entrypoint,
      'Deposited',
      { _asset: NATIVE, _depositor: ALICE, _value: 1n, _fee: 0n },
      { address: DEPLOYMENT.entrypointAddress, block: 102, tx: TX_DEPOSIT, index: 1 },
    );
    const { app, upstream, log } = build([deposit]);
    const call = {
      jsonrpc: '2.0',
      id: 9,
      method: 'eth_getLogs',
      params: [{ address: DEPLOYMENT.entrypointAddress, fromBlock: '0x1', toBlock: 'latest', topics: [null, null, `0x${ALICE.slice(2).padStart(64, '0')}`] }],
    };
    const body = (await (await app.request('/rpc', rpc(call))).json()) as { id: number; result: { transactionHash: string }[] };
    expect(body).toMatchObject({ id: 9, result: [{ transactionHash: TX_DEPOSIT }] });
    expect(upstream.calls).toHaveLength(0);
    expect(log.raw()[0]).toMatchObject({ action: 'logs', source: HOME_IP, addresses: [ALICE] });
  });

  it('forwards a log query on any other contract to the upstream', async () => {
    const { app, upstream } = build();
    await app.request('/rpc', rpc({ jsonrpc: '2.0', id: 1, method: 'eth_getLogs', params: [{ address: ALICE, fromBlock: '0x1', toBlock: 'latest' }] }));
    expect(upstream.calls).toHaveLength(1);
  });

  it('shows provider events with tagged sources, never the address', async () => {
    const { app } = build();
    await app.request('/rpc', rpc({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }));
    const body = await (await app.request('/provider/events')).text();
    expect(body).not.toContain(HOME_IP);
    expect(body).toMatch(/src-[0-9a-f]{8}/);
  });
});

describe('ProviderLog', () => {
  it('gives one source one tag, and two sources two tags', () => {
    const log = new ProviderLog({ secret: 's', retentionMs: 1000, isMixnetExit: () => false });
    expect(log.tag('a')).toBe(log.tag('a'));
    expect(log.tag('a')).not.toBe(log.tag('b'));
  });

  it('changes every tag when the secret changes', () => {
    const one = new ProviderLog({ secret: 's1', retentionMs: 1000, isMixnetExit: () => false });
    const two = new ProviderLog({ secret: 's2', retentionMs: 1000, isMixnetExit: () => false });
    expect(one.tag('a')).not.toBe(two.tag('a'));
  });

  it('drops events older than the retention window', () => {
    let now = 0;
    const log = new ProviderLog({ secret: 's', retentionMs: 1000, isMixnetExit: () => false, now: () => now });
    log.add({ t: 0, provider: 'rpc', source: 'a', action: 'read', path: '/rpc', status: 200, ms: 1 });
    now = 5_000;
    log.add({ t: 5_000, provider: 'rpc', source: 'b', action: 'read', path: '/rpc', status: 200, ms: 1 });
    expect(log.raw().map((e) => e.source)).toEqual(['b']);
  });
});
