import { keccak256, parseTransaction, toHex, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';

import { Faucet } from '../src/faucet.js';
import { OPERATOR_TIP, Operator, OperatorQueue, REPLACEMENT_TIP, type QueueChain } from '../src/operator.js';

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

describe('Operator', () => {
  const START = 194;

  /**
   * A chain with one public node in front of it. The node takes, refuses or drops each transaction as `node` says, and
   * mines the account's transactions in order.
   */
  class Chain {
    readonly txs = new Map<number, ReturnType<typeof parseTransaction>>();
    next = START;
    private n = 0;
    constructor(private readonly node: (nth: number) => 'takes' | 'refuses' | 'drops' = () => 'takes') {}
    call = <T>(method: string): Promise<T> =>
      Promise.resolve((method === 'eth_getTransactionCount' ? toHex(this.next) : method === 'eth_estimateGas' ? toHex(60_000) : '0x0') as T);
    send = (raw: Hex): Promise<Hex> => {
      const does = this.node(++this.n);
      if (does === 'refuses') return Promise.reject(new Error('txpool is full'));
      const tx = parseTransaction(raw);
      if (does === 'takes') this.txs.set(tx.nonce ?? 0, tx);
      while (this.txs.has(this.next)) this.next += 1;
      return Promise.resolve(keccak256(raw));
    };
  }
  const operator = (chain: Chain): Operator => new Operator(KEY, 97, chain, chain);

  it('leaves no gap after a refused transaction: the next one takes its nonce', async () => {
    const chain = new Chain((nth) => (nth === 1 ? 'refuses' : 'takes'));
    const sender = operator(chain);
    await expect(sender.send({ to: VISITOR, value: 1n })).rejects.toThrow('txpool is full');
    await sender.send({ to: VISITOR, value: 2n });
    expect([...chain.txs.keys()]).toEqual([START]);
    expect(chain.txs.get(START)!.value).toBe(2n);
  });

  it('numbers transactions asked for at the same time one after another', async () => {
    const chain = new Chain();
    const sender = operator(chain);
    await Promise.all([1n, 2n, 3n].map((value) => sender.send({ to: VISITOR, value })));
    expect([...chain.txs].map(([nonce, tx]) => [nonce, tx.value])).toEqual([
      [START, 1n],
      [START + 1, 2n],
      [START + 2, 3n],
    ]);
  });

  it('reports the transactions behind a dropped one as waiting, and the queue frees them', async () => {
    const chain = new Chain((nth) => (nth === 1 ? 'drops' : 'takes'));
    const sender = operator(chain);
    for (const value of [1n, 2n, 3n]) await sender.send({ to: VISITOR, value });
    const clock = { now: 0 };
    const queue = new OperatorQueue(sender, 30_000, () => clock.now);
    await queue.look();
    expect(queue.waiting).toBe(3);
    await watch(queue, clock, 35);
    expect(queue.waiting).toBe(0);
    expect(chain.txs.get(START)).toMatchObject({ maxPriorityFeePerGas: REPLACEMENT_TIP, gas: 21_000n });
    expect(chain.txs.get(START)!.value ?? 0n).toBe(0n);
  });

  it('pays the fixed tip, for the faucet too, whatever a node suggests', async () => {
    const chain = new Chain();
    const faucet = new Faucet({ operator: operator(chain), dripWei: 5n, dollar: { address: VISITOR, amount: 7n }, dailyLimit: 1 });
    await faucet.drip(VISITOR);
    const sent = [...chain.txs.values()];
    expect(sent.map((tx) => tx.maxPriorityFeePerGas)).toEqual([OPERATOR_TIP, OPERATOR_TIP]);
    expect(sent.map((tx) => tx.value ?? 0n)).toEqual([5n, 0n]);
  });

  it('lets a visitor ask again after a refused payment', async () => {
    const chain = new Chain((nth) => (nth === 1 ? 'refuses' : 'takes'));
    const faucet = new Faucet({ operator: operator(chain), dripWei: 5n, dailyLimit: 1 });
    await expect(faucet.drip(VISITOR)).rejects.toThrow('txpool is full');
    await expect(faucet.drip(VISITOR)).resolves.toMatchObject({ gasTx: expect.stringMatching(/^0x/) as string });
  });
});
