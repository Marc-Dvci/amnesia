import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { parseTransaction, toHex, type Hex } from 'viem';
import { afterEach, describe, expect, it } from 'vitest';

import { Faucet } from '../src/faucet.js';
import { OPERATOR_TIP, OperatorQueue, REPLACEMENT_TIP, operatorClients, queueChain, type QueueChain } from '../src/operator.js';

const KEY = `0x${'07'.repeat(32)}` as Hex;
const VISITOR = '0x00000000000000000000000000000000000a11ce';

/** A chain that mines an account's transactions in order, and only those priced above zero. */
class FakeChain implements QueueChain {
  readonly replaced: number[] = [];
  private next = 0;
  constructor(private readonly tips: number[]) {
    this.mine();
  }
  private mine(): void {
    while (this.next < this.tips.length && this.tips[this.next]! > 0) this.next += 1;
  }
  mined = (): Promise<number> => Promise.resolve(this.next);
  sent = (): Promise<number> => Promise.resolve(this.tips.length);
  replace = (nonce: number): Promise<void> => {
    this.replaced.push(nonce);
    this.tips[nonce] = 1;
    this.mine();
    return Promise.resolve();
  };
}

/** Looks at the queue every five seconds for `seconds`. */
async function watch(queue: OperatorQueue, clock: { now: number }, seconds: number): Promise<void> {
  for (let s = 0; s <= seconds; s += 5) {
    await queue.look();
    clock.now += 5_000;
  }
}

describe('OperatorQueue', () => {
  it('frees everything held back by transactions nobody mines, and replaces only those', async () => {
    const chain = new FakeChain([1, 0, 1, 1, 0, 1]);
    const clock = { now: 0 };
    const queue = new OperatorQueue(chain, 30_000, () => clock.now);
    await queue.look();
    expect(queue.waiting).toBe(5);
    await watch(queue, clock, 90);
    expect(chain.replaced).toEqual([1, 4]);
    expect(queue.waiting).toBe(0);
  });

  it('leaves a transaction alone while it may still be mined', async () => {
    const chain = new FakeChain([1, 0]);
    const clock = { now: 0 };
    const queue = new OperatorQueue(chain, 30_000, () => clock.now);
    await watch(queue, clock, 25);
    expect(chain.replaced).toEqual([]);
    expect(queue.waiting).toBe(1);
  });

  it('starts the wait again each time the queue moves', async () => {
    const clock = { now: 0 };
    let mined = 0;
    const chain: QueueChain = { mined: () => Promise.resolve(mined), sent: () => Promise.resolve(10), replace: () => Promise.reject(new Error('not stuck')) };
    const queue = new OperatorQueue(chain, 30_000, () => clock.now);
    for (; mined < 5; mined += 1) await watch(queue, clock, 20);
    expect(queue.waiting).toBeGreaterThan(0);
  });
});

describe('the price of a transaction', () => {
  let server: Server | undefined;
  afterEach(() => server?.close());

  /** A node that suggests a tip of zero, the way a public one did, and keeps what it is sent. */
  async function node(): Promise<{ url: string; sent: ReturnType<typeof parseTransaction>[] }> {
    const sent: ReturnType<typeof parseTransaction>[] = [];
    const answers: Record<string, unknown> = {
      eth_chainId: toHex(97),
      eth_maxPriorityFeePerGas: '0x0',
      eth_gasPrice: '0x0',
      eth_estimateGas: toHex(60_000),
      eth_getBlockByNumber: { number: '0x1', baseFeePerGas: '0x0', timestamp: '0x1', transactions: [] },
    };
    server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk: Buffer) => (body += chunk.toString()));
      request.on('end', () => {
        const { id, method, params } = JSON.parse(body) as { id: number; method: string; params: Hex[] };
        if (method === 'eth_sendRawTransaction') sent.push(parseTransaction(params[0]!));
        const result =
          method === 'eth_getTransactionCount' ? toHex(sent.length) : method === 'eth_sendRawTransaction' ? `0x${'ab'.repeat(32)}` : answers[method];
        response.setHeader('content-type', 'application/json').end(JSON.stringify({ jsonrpc: '2.0', id, result }));
      });
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, sent };
  }

  it('is the fixed tip even when the node suggests zero', async () => {
    const { url, sent } = await node();
    const faucet = new Faucet({ key: KEY, rpcUrl: url, chainId: 97, dripWei: 5n, dollar: { address: VISITOR, amount: 7n }, dailyLimit: 1 });
    await faucet.drip(VISITOR);
    expect(sent.map((tx) => tx.maxPriorityFeePerGas)).toEqual([OPERATOR_TIP, OPERATOR_TIP]);
    expect(sent.every((tx) => tx.maxFeePerGas! >= OPERATOR_TIP)).toBe(true);
  });

  it('is higher for a replacement, which takes the nonce it is given and moves nothing', async () => {
    const { url, sent } = await node();
    await queueChain(operatorClients(KEY, url, 97)).replace(4);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ nonce: 4, maxPriorityFeePerGas: REPLACEMENT_TIP, gas: 21_000n });
    expect(sent[0]!.value ?? 0n).toBe(0n);
  });
});
