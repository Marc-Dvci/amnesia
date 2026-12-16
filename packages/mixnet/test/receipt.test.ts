import { createPublicClient, custom, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';

import { PrivateReceiptRpcInteractor } from '../src/index.js';

const POOL = '0x9710c976e29F1A1b31Fd3029519Ce4804842B4d9';
const TARGET = `0x${'ab'.repeat(32)}` as Hex;
const OTHER = `0x${'cd'.repeat(32)}` as Hex;

/** A node that records every call and serves the pool's logs after a few polls. */
function node(appearAfterPolls: number) {
  const methods: string[] = [];
  let polls = 0;
  const log = (tx: Hex, index: number) => ({
    address: POOL.toLowerCase(),
    topics: [`0x${'11'.repeat(32)}`],
    data: '0x',
    blockNumber: '0x64',
    transactionHash: tx,
    logIndex: `0x${index.toString(16)}`,
    blockHash: `0x${'00'.repeat(32)}`,
    transactionIndex: '0x0',
    removed: false,
  });
  const client = createPublicClient({
    transport: custom({
      request: ({ method, params }: { method: string; params?: unknown }) => {
        methods.push(method);
        if (method === 'eth_blockNumber') return Promise.resolve('0x64');
        if (method === 'eth_getLogs') {
          polls += 1;
          const filter = (params as { address: string[] }[])[0]!;
          if (!filter.address.map((a) => a.toLowerCase()).includes(POOL.toLowerCase())) return Promise.resolve([]);
          return Promise.resolve(polls >= appearAfterPolls ? [log(OTHER, 0), log(TARGET, 1), log(TARGET, 2)] : [log(OTHER, 0)]);
        }
        return Promise.reject(new Error(`unexpected ${method}`));
      },
    }),
  });
  return { client, methods };
}

describe('PrivateReceiptRpcInteractor', () => {
  it('finds a transaction in the pool logs and returns only its own logs', async () => {
    const { client, methods } = node(2);
    const rpc = new PrivateReceiptRpcInteractor({ publicClient: client } as never, { watchAddresses: [POOL], pollMs: 1 });
    const receipt = await rpc.waitForTransactionReceipt(TARGET);
    expect(receipt).toMatchObject({ txHash: TARGET, status: true, blockNumber: '0x64' });
    expect(receipt.logs.map((l) => l.logIndex)).toEqual([1, 2]);
    expect(methods.filter((m) => m === 'eth_getLogs')).toHaveLength(2);
  });

  it('never asks the node for the transaction by its hash', async () => {
    const { client, methods } = node(1);
    const rpc = new PrivateReceiptRpcInteractor({ publicClient: client } as never, { watchAddresses: [POOL], pollMs: 1 });
    await rpc.waitForTransactionReceipt(TARGET);
    expect(methods).not.toContain('eth_getTransactionReceipt');
    expect(methods).not.toContain('eth_getTransactionByHash');
  });

  it('fails instead of falling back to a hash lookup when the transaction never appears', async () => {
    const { client, methods } = node(Number.POSITIVE_INFINITY);
    const rpc = new PrivateReceiptRpcInteractor({ publicClient: client } as never, { watchAddresses: [POOL], pollMs: 1, timeoutMs: 30 });
    await expect(rpc.waitForTransactionReceipt(TARGET)).rejects.toThrow('not seen in pool logs');
    expect(methods).not.toContain('eth_getTransactionReceipt');
  });
});
