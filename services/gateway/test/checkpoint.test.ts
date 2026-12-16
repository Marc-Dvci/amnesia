import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Hex } from 'viem';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { Checkpointer, fileCheckpoint, gcsCheckpoint, type CheckpointStore } from '../src/checkpoint.js';
import { ChainIndexer, type IndexerState } from '../src/indexer.js';
import type { RawLog, UpstreamRpc } from '../src/upstream.js';
import { ABIS, DEPLOYMENT, FakeUpstream, NATIVE, rawLog } from './fixtures.js';

const ALICE = '0x00000000000000000000000000000000000a11ce';
const FRESH = '0x0000000000000000000000000000000000f4e511';
const TX_DEPOSIT = `0x${'d1'.repeat(32)}` as const;
const TX_WITHDRAW = `0x${'e2'.repeat(32)}` as const;

const depositLogs = (): RawLog[] => [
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
    ABIS.pool,
    'LeavesInserted',
    { _newLeaves: [777n], _root: 999n, _startIndex: 0n },
    { address: DEPLOYMENT.poolAddress, block: 102, tx: TX_DEPOSIT, index: 3 },
  ),
];
const withdrawalLogs = (): RawLog[] => [
  rawLog(
    ABIS.pool,
    'Transacted',
    { outputCommitments: [5n], nullifierHashes: [6n], asset: NATIVE, withdrawnValue: 4n * 10n ** 15n, caller: DEPLOYMENT.privacyPoolRelayAddress },
    { address: DEPLOYMENT.poolAddress, block: 140, tx: TX_WITHDRAW, index: 0 },
  ),
  rawLog(
    ABIS.relay,
    'Relayed',
    { _asset: NATIVE, _recipient: FRESH, _recipientAmount: 4n * 10n ** 15n, _feeRecipient: ALICE, _fee: 10n ** 13n, _gasFunding: 0n },
    { address: DEPLOYMENT.privacyPoolRelayAddress, block: 140, tx: TX_WITHDRAW, index: 1 },
  ),
];

/** An upstream that records the lowest block any history query asked for. */
function tracked(chain: FakeUpstream): { upstream: UpstreamRpc; lowestFrom: () => bigint | undefined; blockTimeCalls: () => number } {
  const inner = chain.asUpstream();
  let lowest: bigint | undefined;
  let times = 0;
  const upstream = {
    ...inner,
    blockNumber: () => inner.blockNumber(),
    blockTime: (block: bigint) => {
      times += 1;
      return inner.blockTime(block);
    },
    logs: (addresses: readonly Hex[], from: bigint, to: bigint) => {
      lowest = lowest === undefined || from < lowest ? from : lowest;
      return inner.logs(addresses, from, to);
    },
  } as unknown as UpstreamRpc;
  return { upstream, lowestFrom: () => lowest, blockTimeCalls: () => times };
}

const memoryStore = (): CheckpointStore & { saved: IndexerState[] } => {
  const saved: IndexerState[] = [];
  return {
    saved,
    load: () => Promise.resolve(saved.at(-1)),
    save: (state) => {
      saved.push(structuredClone(state));
      return Promise.resolve();
    },
  };
};

describe('indexer state', () => {
  it('replays a saved state into the same deposits, withdrawals and snapshot', async () => {
    const first = new ChainIndexer(new FakeUpstream(130n, [...depositLogs(), ...withdrawalLogs()]).asUpstream(), DEPLOYMENT);
    await first.sync();
    const resumed = new ChainIndexer(new FakeUpstream(130n, []).asUpstream(), DEPLOYMENT);
    await resumed.importState(JSON.parse(JSON.stringify(first.exportState())) as IndexerState);
    expect(resumed.indexedThrough).toBe(130n);
    expect(resumed.chainDeposits()).toEqual(first.chainDeposits());
    expect(resumed.chainWithdrawals()).toEqual(first.chainWithdrawals());
    const { generatedAt: _a, ...before } = first.snapshot();
    const { generatedAt: _b, ...after } = resumed.snapshot();
    expect(after).toEqual(before);
  });

  it('resumes after the saved block and never reads history it already holds', async () => {
    const saved = new ChainIndexer(new FakeUpstream(120n, depositLogs()).asUpstream(), DEPLOYMENT);
    await saved.sync();
    const chain = tracked(new FakeUpstream(150n, [...depositLogs(), ...withdrawalLogs()]));
    const resumed = new ChainIndexer(chain.upstream, DEPLOYMENT);
    await resumed.importState(saved.exportState());
    expect(chain.blockTimeCalls()).toBe(0);
    await resumed.sync();
    expect(chain.lowestFrom()).toBe(121n);
    expect(resumed.chainDeposits()).toHaveLength(1);
    expect(resumed.chainWithdrawals()).toEqual([{ txHash: TX_WITHDRAW, recipient: FRESH, time: 140_000 }]);
  });

  it('refuses a state saved for another pool', async () => {
    const indexer = new ChainIndexer(new FakeUpstream(130n, depositLogs()).asUpstream(), DEPLOYMENT);
    await indexer.sync();
    const other = { ...indexer.exportState(), poolAddress: '0x000000000000000000000000000000000000dead' };
    const fresh = new ChainIndexer(new FakeUpstream(130n, []).asUpstream(), DEPLOYMENT);
    await expect(fresh.importState(other)).rejects.toThrow('another deployment');
    expect(fresh.logCount).toBe(0);
  });

  it('refuses to replay a state over logs it already holds', async () => {
    const indexer = new ChainIndexer(new FakeUpstream(130n, depositLogs()).asUpstream(), DEPLOYMENT);
    await indexer.sync();
    await expect(indexer.importState(indexer.exportState())).rejects.toThrow('already holds logs');
  });
});

describe('Checkpointer', () => {
  it('saves when new logs arrive and stays quiet when nothing changed', async () => {
    const chain = new FakeUpstream(120n, depositLogs());
    const indexer = new ChainIndexer(chain.asUpstream(), DEPLOYMENT);
    const store = memoryStore();
    const checkpointer = new Checkpointer(indexer, store, { everyBlocks: 1_000n });
    await indexer.sync();
    expect(await checkpointer.save()).toBe(true);
    expect(await checkpointer.save()).toBe(false);
    chain.head = 150n;
    chain.logsList = [...depositLogs(), ...withdrawalLogs()];
    await indexer.sync();
    expect(await checkpointer.save()).toBe(true);
    expect(store.saved.map((s) => [s.indexedThrough, s.logs.length])).toEqual([
      ['120', 3],
      ['150', 5],
    ]);
  });

  it('saves after the index moves the set number of blocks with no new logs', async () => {
    const chain = new FakeUpstream(120n, depositLogs());
    const indexer = new ChainIndexer(chain.asUpstream(), DEPLOYMENT);
    const checkpointer = new Checkpointer(indexer, memoryStore(), { everyBlocks: 50n });
    await indexer.sync();
    await checkpointer.save();
    chain.head = 169n;
    await indexer.sync();
    expect(checkpointer.due()).toBe(false);
    chain.head = 170n;
    await indexer.sync();
    expect(checkpointer.due()).toBe(true);
    expect(await checkpointer.save(true)).toBe(true);
  });

  it('restores nothing from an empty store and everything from a saved one', async () => {
    const store = memoryStore();
    const empty = new Checkpointer(new ChainIndexer(new FakeUpstream(0n, []).asUpstream(), DEPLOYMENT), store);
    expect(await empty.restore()).toBe(false);
    const source = new ChainIndexer(new FakeUpstream(130n, depositLogs()).asUpstream(), DEPLOYMENT);
    await source.sync();
    await new Checkpointer(source, store).save(true);
    const target = new ChainIndexer(new FakeUpstream(130n, []).asUpstream(), DEPLOYMENT);
    const checkpointer = new Checkpointer(target, store);
    expect(await checkpointer.restore()).toBe(true);
    expect(target.chainDeposits()).toEqual(source.chainDeposits());
    expect(checkpointer.due()).toBe(false);
  });
});

describe('checkpoint stores', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'amnesia-checkpoint-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('a file store returns what it saved, and nothing before the first save', async () => {
    const store = fileCheckpoint(join(dir, 'index.json'));
    expect(await store.load()).toBeUndefined();
    const indexer = new ChainIndexer(new FakeUpstream(130n, depositLogs()).asUpstream(), DEPLOYMENT);
    await indexer.sync();
    await store.save(indexer.exportState());
    expect(await store.load()).toEqual(indexer.exportState());
  });

  it('a Cloud Storage store reads and writes one object with the instance token', async () => {
    const requests: { url: string; method: string; auth: string | null }[] = [];
    const objects = new Map<string, string>();
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = input.toString();
      const headers = new Headers(init?.headers);
      requests.push({ url, method: init?.method ?? 'GET', auth: headers.get('authorization') });
      if (url.startsWith('http://metadata.google.internal/')) {
        expect(headers.get('Metadata-Flavor')).toBe('Google');
        return Response.json({ access_token: 'token-1' });
      }
      if (init?.method === 'POST') {
        objects.set(new URL(url).searchParams.get('name') ?? '', String(init.body));
        return Response.json({});
      }
      const name = decodeURIComponent(new URL(url).pathname.split('/o/')[1] ?? '');
      const body = objects.get(name);
      return body === undefined ? new Response('', { status: 404 }) : new Response(body);
    }) as typeof fetch;
    const store = gcsCheckpoint('gs://amnesia-index/gateway/index.json', fakeFetch);
    expect(await store.load()).toBeUndefined();
    const indexer = new ChainIndexer(new FakeUpstream(130n, depositLogs()).asUpstream(), DEPLOYMENT);
    await indexer.sync();
    await store.save(indexer.exportState());
    expect(await store.load()).toEqual(indexer.exportState());
    const storage = requests.filter((r) => r.url.startsWith('https://storage.googleapis.com/'));
    expect(storage.map((r) => r.method)).toEqual(['GET', 'POST', 'GET']);
    expect(storage.every((r) => r.auth === 'Bearer token-1')).toBe(true);
    expect(storage[1]?.url).toBe('https://storage.googleapis.com/upload/storage/v1/b/amnesia-index/o?uploadType=media&name=gateway%2Findex.json');
  });

  it('refuses a location that is not a gs:// object', () => {
    expect(() => gcsCheckpoint('https://storage.googleapis.com/amnesia-index')).toThrow('gs://');
  });
});
