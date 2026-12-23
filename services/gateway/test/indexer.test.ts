import { HttpASPDataProvider, type IHTTPClient } from '@0xbow/privacy-pools-v2-sdk';
import { describe, expect, it } from 'vitest';

import { ChainIndexer, type IndexerState } from '../src/indexer.js';
import type { RawLog, UpstreamRpc } from '../src/upstream.js';
import { ABIS, DEPLOYMENT, FakeUpstream, NATIVE, rawLog } from './fixtures.js';

const ALICE = '0x00000000000000000000000000000000000a11ce';
const FRESH = '0x0000000000000000000000000000000000f4e511';
const TX_DEPOSIT = `0x${'d1'.repeat(32)}` as const;
const TX_WITHDRAW = `0x${'e2'.repeat(32)}` as const;
const TX_KEYSTORE = `0x${'c3'.repeat(32)}` as const;

function chain(): FakeUpstream {
  return new FakeUpstream(130n, [
    rawLog(
      ABIS.keystore,
      'LeafInserted',
      { _newLeaf: 11n, _root: 12n, _leafIndex: 0n },
      { address: DEPLOYMENT.keystoreAddress, block: 101, tx: TX_KEYSTORE, index: 0 },
    ),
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
      { _newLeaves: [777n, 778n], _root: 999n, _startIndex: 4n },
      { address: DEPLOYMENT.poolAddress, block: 102, tx: TX_DEPOSIT, index: 3 },
    ),
    rawLog(
      ABIS.pool,
      'Note',
      { hint: `0x${'ab'.repeat(32)}`, data: `0x${'11'.repeat(32)}${'22'.repeat(40)}` },
      { address: DEPLOYMENT.poolAddress, block: 102, tx: TX_DEPOSIT, index: 4 },
    ),
    rawLog(ABIS.registry, 'LabelRegistered', { _ciphertext: '0x1234' }, { address: DEPLOYMENT.aspRegistryAddress, block: 102, tx: TX_DEPOSIT, index: 5 }),
    rawLog(
      ABIS.pool,
      'Transacted',
      { outputCommitments: [5n], nullifierHashes: [6n], asset: NATIVE, withdrawnValue: 4n * 10n ** 15n, caller: DEPLOYMENT.privacyPoolRelayAddress },
      { address: DEPLOYMENT.poolAddress, block: 120, tx: TX_WITHDRAW, index: 0 },
    ),
    rawLog(
      ABIS.relay,
      'Relayed',
      { _asset: NATIVE, _recipient: FRESH, _recipientAmount: 4n * 10n ** 15n, _feeRecipient: ALICE, _fee: 10n ** 13n, _gasFunding: 0n },
      { address: DEPLOYMENT.privacyPoolRelayAddress, block: 120, tx: TX_WITHDRAW, index: 1 },
    ),
    rawLog(
      ABIS.registry,
      'ASPRootUpdated',
      { _root: 4242n, _ipfsCID: '0x01' },
      { address: DEPLOYMENT.aspRegistryAddress, block: 125, tx: `0x${'f5'.repeat(32)}`, index: 0 },
    ),
  ]);
}

/** The SDK's own ASP client, reading the gateway's responses instead of the network. */
function sdkClientOver(indexer: ChainIndexer): HttpASPDataProvider {
  const http: IHTTPClient = {
    get: <T>(url: string) => {
      const u = new URL(url);
      if (u.pathname.endsWith('/public/event-snapshot/payload')) return Promise.resolve(indexer.snapshot() as T);
      if (u.pathname.endsWith('/public/note-events')) {
        const since = u.searchParams.get('since');
        return Promise.resolve(indexer.noteEvents(since ? BigInt(since) : undefined) as T);
      }
      return Promise.reject(new Error(`unexpected ${url}`));
    },
    post: () => Promise.reject(new Error('unexpected post')),
    getBinary: () => Promise.reject(new Error('unexpected binary')),
  };
  return new HttpASPDataProvider({ aspUrl: 'https://gateway.test/asp', chainId: 97, entrypointAddress: DEPLOYMENT.entrypointAddress, httpClient: http });
}

describe('ChainIndexer', () => {
  it('indexes from the deployment block to the head in chunks', async () => {
    const indexer = new ChainIndexer(chain().asUpstream(), DEPLOYMENT, 7n);
    await indexer.sync();
    expect(indexer.indexedThrough).toBe(130n);
    expect(indexer.deposits).toHaveLength(1);
    expect(indexer.transacts).toHaveLength(1);
  });

  it('serves a snapshot the Privacy Pools SDK parses without dropping a row', async () => {
    const indexer = new ChainIndexer(chain().asUpstream(), DEPLOYMENT);
    await indexer.sync();
    const snapshot = await sdkClientOver(indexer).getEventSnapshot();
    expect(snapshot.deposits).toHaveLength(1);
    expect(snapshot.transacts).toHaveLength(1);
    expect(snapshot.leaves).toHaveLength(2);
    expect(snapshot.keystoreLeaves).toHaveLength(1);
    expect((snapshot as { drops?: unknown }).drops).toBeUndefined();
    expect(BigInt(snapshot.snapshotBlockNumber)).toBe(130n);
  });

  it('names the depositor from the Entrypoint, not the PoolVault caller', async () => {
    const indexer = new ChainIndexer(chain().asUpstream(), DEPLOYMENT);
    await indexer.sync();
    const [row] = indexer.snapshot().deposits as { depositAddress: string }[];
    expect(row?.depositAddress).toBe(ALICE);
    expect(indexer.chainDeposits()).toEqual([{ txHash: TX_DEPOSIT, depositor: ALICE, time: 102_000 }]);
  });

  it('expands a batch of leaves into one row per leaf index', async () => {
    const indexer = new ChainIndexer(chain().asUpstream(), DEPLOYMENT);
    await indexer.sync();
    expect(indexer.leaves.map((l) => [l.leafIndex, l.leaf])).toEqual([
      [4n, 777n],
      [5n, 778n],
    ]);
  });

  it('serves note events the SDK parses, split into key and payload', async () => {
    const indexer = new ChainIndexer(chain().asUpstream(), DEPLOYMENT);
    await indexer.sync();
    const page = await sdkClientOver(indexer).getNoteEvents('0x0' as never, undefined);
    const events = (page as { events: { ephemeralPubKey: string; encryptedPayload: string }[] }).events;
    expect(events).toHaveLength(1);
    expect(events[0]?.ephemeralPubKey).toBe(`0x${'11'.repeat(32)}`);
    expect(events[0]?.encryptedPayload).toBe(`0x${'22'.repeat(40)}`);
  });

  it('reads withdrawal recipients from the relay and the latest published root', async () => {
    const indexer = new ChainIndexer(chain().asUpstream(), DEPLOYMENT);
    await indexer.sync();
    expect(indexer.chainWithdrawals()).toEqual([{ txHash: TX_WITHDRAW, recipient: FRESH, time: 120_000 }]);
    expect(indexer.latestRoot()).toBe(4242n);
    expect(indexer.labelRegistrations.map((r) => r.ciphertext)).toEqual(['0x1234']);
  });

  it('picks up new blocks on the next sync without duplicating old events', async () => {
    const upstream = chain();
    const indexer = new ChainIndexer(upstream.asUpstream(), DEPLOYMENT);
    await indexer.sync();
    upstream.head = 140n;
    upstream.logsList.push(
      rawLog(
        ABIS.pool,
        'Deposited',
        { outputCommitment: 888n, asset: NATIVE, depositedValue: 1n, caller: DEPLOYMENT.entrypointAddress },
        { address: DEPLOYMENT.poolAddress, block: 135, tx: `0x${'a9'.repeat(32)}`, index: 0 },
      ),
    );
    await indexer.sync();
    expect(indexer.deposits.map((d) => d.outputCommitment)).toEqual([777n, 888n]);
  });

  it('waits for a block it has not reached, and says when it never gets there', async () => {
    const upstream = chain();
    const indexer = new ChainIndexer(upstream.asUpstream(), DEPLOYMENT);
    setTimeout(() => (upstream.head = 133n), 5);
    expect(await indexer.reach(132n, 20, 2)).toBe(true);
    expect(indexer.indexedThrough).toBe(133n);
    expect(await indexer.reach(500n, 3, 1)).toBe(false);
  });

  it('ignores logs from addresses it does not follow', async () => {
    const upstream = new FakeUpstream(110n, [
      rawLog(
        ABIS.pool,
        'Deposited',
        { outputCommitment: 1n, asset: NATIVE, depositedValue: 1n, caller: ALICE },
        { address: '0x000000000000000000000000000000000000dEaD', block: 105, tx: TX_DEPOSIT, index: 0 },
      ),
    ]);
    const indexer = new ChainIndexer(upstream.asUpstream(), DEPLOYMENT);
    await indexer.sync();
    expect(indexer.deposits).toEqual([]);
  });

  describe('catches up on a long gap', () => {
    const deposit = (block: number): RawLog =>
      rawLog(
        ABIS.pool,
        'Deposited',
        { outputCommitment: BigInt(block), asset: NATIVE, depositedValue: 1n, caller: ALICE },
        { address: DEPLOYMENT.poolAddress, block, tx: `0x${block.toString(16).padStart(64, '0')}`, index: 0 },
      );
    const blocks = [101, 109, 110, 133, 150, 151, 178, 199];

    /** The fake chain, answering later ranges first, with every call counted. */
    function slowChain(failures = new Map<bigint, number>()): { upstream: UpstreamRpc; busiest: () => number; asked: bigint[] } {
      const inner = new FakeUpstream(199n, blocks.map(deposit)).asUpstream();
      const asked: bigint[] = [];
      let open = 0;
      let busiest = 0;
      const upstream = {
        ...inner,
        blockTime: async (block: bigint) => {
          await new Promise((resolve) => setTimeout(resolve, 4));
          return inner.blockTime(block);
        },
        logs: async (addresses: readonly `0x${string}`[], from: bigint, to: bigint) => {
          asked.push(from);
          busiest = Math.max(busiest, ++open);
          await new Promise((resolve) => setTimeout(resolve, 12 - Number(from % 10n)));
          open -= 1;
          const left = failures.get(from) ?? 0;
          if (left > 0) {
            failures.set(from, left - 1);
            throw new Error('eth_getLogs: too many requests');
          }
          return inner.logs(addresses, from, to);
        },
      } as unknown as UpstreamRpc;
      return { upstream, busiest: () => busiest, asked };
    }

    it('reads eight ranges at a time and keeps chain order whatever answers first', async () => {
      const chain = slowChain();
      const indexer = new ChainIndexer(chain.upstream, DEPLOYMENT, 7n, 0);
      await indexer.sync();
      expect(chain.busiest()).toBe(8);
      expect(indexer.deposits.map((d) => Number(d.blockNumber))).toEqual(blocks);
      expect(indexer.indexedThrough).toBe(199n);
      expect(new Set(chain.asked).size).toBe(chain.asked.length);
    });

    it('exports whole ranges only while it reads, so resuming never repeats or drops an event', async () => {
      const indexer = new ChainIndexer(slowChain().upstream, DEPLOYMENT, 5n, 0);
      const states: IndexerState[] = [];
      const timer = setInterval(() => states.push(structuredClone(indexer.exportState())), 1);
      await indexer.sync();
      clearInterval(timer);
      const partial = states.filter((state) => state.logs.length > 0 && state.logs.length < blocks.length);
      expect(partial.length).toBeGreaterThan(0);
      for (const state of partial) {
        const resumed = new ChainIndexer(slowChain().upstream, DEPLOYMENT, 50n, 0);
        await resumed.importState(state);
        await resumed.sync();
        expect(resumed.deposits.map((d) => Number(d.blockNumber))).toEqual(blocks);
      }
    });

    it('asks again for a range the node refused, and gives up after three refusals', async () => {
      const recovering = new ChainIndexer(slowChain(new Map([[120n, 2]])).upstream, DEPLOYMENT, 20n, 0);
      await recovering.sync();
      expect(recovering.deposits).toHaveLength(blocks.length);
      const refused = new ChainIndexer(slowChain(new Map([[120n, 3]])).upstream, DEPLOYMENT, 20n, 0);
      await expect(refused.sync()).rejects.toThrow('too many requests');
      expect(refused.indexedThrough).toBe(99n);
    });
  });

  describe('answers eth_getLogs from the index', () => {
    const topic = (name: string): string => {
      const log = chain().logsList.find(
        (l) => l.address.toLowerCase() === DEPLOYMENT.poolAddress.toLowerCase() && l.transactionHash === (name === 'deposit' ? TX_DEPOSIT : TX_WITHDRAW),
      );
      return log?.topics[0] ?? '';
    };

    it('returns every log of a pool contract over the whole history, in chain order', async () => {
      const indexer = new ChainIndexer(chain().asUpstream(), DEPLOYMENT);
      await indexer.sync();
      const logs = indexer.logsFor({ address: DEPLOYMENT.poolAddress, fromBlock: `0x${DEPLOYMENT.deploymentBlock.toString(16)}`, toBlock: 'latest' });
      expect(logs?.map((l) => [Number(BigInt(l.blockNumber)), Number(BigInt(l.logIndex))])).toEqual([
        [102, 2],
        [102, 3],
        [102, 4],
        [120, 0],
      ]);
    });

    it('filters by topic position, with null as any and a list as one of, from the latest block unless told otherwise', async () => {
      const indexer = new ChainIndexer(chain().asUpstream(), DEPLOYMENT);
      await indexer.sync();
      const deposited = topic('deposit');
      expect(indexer.logsFor({ address: [DEPLOYMENT.poolAddress], fromBlock: 'earliest', topics: [deposited] })?.map((l) => l.transactionHash)).toEqual([
        TX_DEPOSIT,
      ]);
      expect(indexer.logsFor({ address: DEPLOYMENT.poolAddress, fromBlock: 'earliest', topics: [[deposited, topic('withdraw')]] })).toHaveLength(2);
      expect(indexer.logsFor({ address: DEPLOYMENT.poolAddress, fromBlock: 'earliest', topics: [null, `0x${'00'.repeat(32)}`] })).toEqual([]);
      expect(indexer.logsFor({ address: DEPLOYMENT.poolAddress, topics: [deposited] })).toEqual([]);
    });

    it('limits the answer to the block range asked for', async () => {
      const indexer = new ChainIndexer(chain().asUpstream(), DEPLOYMENT);
      await indexer.sync();
      expect(indexer.logsFor({ address: DEPLOYMENT.poolAddress, fromBlock: '0x67', toBlock: '0x78' })?.map((l) => l.transactionHash)).toEqual([TX_WITHDRAW]);
      expect(indexer.logsFor({ address: DEPLOYMENT.poolAddress, fromBlock: '0x79', toBlock: 'latest' })).toEqual([]);
    });

    it('declines what it cannot answer in full: other contracts, block hashes, blocks past the index', async () => {
      const indexer = new ChainIndexer(chain().asUpstream(), DEPLOYMENT);
      await indexer.sync();
      expect(indexer.logsFor({ address: [DEPLOYMENT.poolAddress, ALICE] })).toBeUndefined();
      expect(indexer.logsFor({ address: DEPLOYMENT.poolAddress, blockHash: `0x${'aa'.repeat(32)}` })).toBeUndefined();
      expect(indexer.logsFor({ address: DEPLOYMENT.poolAddress, toBlock: '0x83' })).toBeUndefined();
      expect(indexer.logsFor({ topics: [] })).toBeUndefined();
    });
  });
});
