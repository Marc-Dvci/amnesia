import { keccak256, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';

import { Broadcaster, REPEAT_FOR_MS, answerRpc } from '../src/broadcast.js';
import { RpcRefusal } from '../src/upstream.js';

const RAW = '0x02f86161' as Hex;
const HASH = keccak256(RAW);

/** A public node: `take` decides what it says to each transaction, in order. */
class FakeNode {
  readonly received: Hex[] = [];
  mined = false;
  constructor(private readonly take: (nth: number) => string | undefined = () => undefined) {}
  call = <T>(method: string, params: unknown[]): Promise<T> => {
    if (method === 'eth_getTransactionReceipt') return Promise.resolve((this.mined ? { status: '0x1' } : null) as T);
    this.received.push(params[0] as Hex);
    const refusal = this.take(this.received.length);
    return refusal ? Promise.reject(new RpcRefusal(refusal, -32003)) : Promise.resolve(HASH as T);
  };
}
const full = (): string => 'txpool is full';

describe('Broadcaster', () => {
  it('gets a transaction through when one node has room and the others are full', async () => {
    const nodes = [new FakeNode(full), new FakeNode(full), new FakeNode()];
    await expect(new Broadcaster(nodes).send(RAW)).resolves.toBe(HASH);
    expect(nodes.map((node) => node.received)).toEqual([[RAW], [RAW], [RAW]]);
  });

  it('counts a node that already holds the transaction as one that took it', async () => {
    await expect(new Broadcaster([new FakeNode(() => 'already known')]).send(RAW)).resolves.toBe(HASH);
  });

  it("fails with the first node's reason when every node refuses, and does not send it again", async () => {
    const nodes = [new FakeNode(() => 'insufficient funds'), new FakeNode(full)];
    const broadcaster = new Broadcaster(nodes);
    await expect(broadcaster.send(RAW)).rejects.toThrow('insufficient funds');
    await broadcaster.repeat();
    expect(broadcaster.size).toBe(0);
    expect(nodes[0]!.received).toHaveLength(1);
  });

  it('sends a dropped transaction again until a block has it', async () => {
    const node = new FakeNode();
    const broadcaster = new Broadcaster([node]);
    await broadcaster.send(RAW);
    await broadcaster.repeat();
    await broadcaster.repeat();
    expect(node.received).toEqual([RAW, RAW, RAW]);
    node.mined = true;
    await broadcaster.repeat();
    expect(node.received).toHaveLength(3);
    expect(broadcaster.size).toBe(0);
  });

  it('gives up on a transaction nobody mines after two minutes', async () => {
    let now = 0;
    const node = new FakeNode();
    const broadcaster = new Broadcaster([node], () => now);
    await broadcaster.send(RAW);
    now = REPEAT_FOR_MS + 1;
    await broadcaster.repeat();
    expect(broadcaster.size).toBe(0);
    expect(node.received).toHaveLength(1);
  });
});

describe('answerRpc', () => {
  const forwarded: string[] = [];
  const upstream = {
    forward: (body: string) => {
      forwarded.push(body);
      return Promise.resolve({ status: 200, text: '{"forwarded":true}' });
    },
  };
  const call = (method: string, params: unknown[], id: unknown = 7): string => JSON.stringify({ jsonrpc: '2.0', id, method, params });

  it('sends a signed transaction to every node and answers with its hash', async () => {
    const nodes = [new FakeNode(full), new FakeNode()];
    const { text } = await answerRpc(call('eth_sendRawTransaction', [RAW]), upstream, new Broadcaster(nodes));
    expect(JSON.parse(text)).toEqual({ jsonrpc: '2.0', id: 7, result: HASH });
    expect(nodes.every((node) => node.received.length === 1)).toBe(true);
  });

  it("passes on the node's refusal, with its code", async () => {
    const { text } = await answerRpc(call('eth_sendRawTransaction', [RAW]), upstream, new Broadcaster([new FakeNode(() => 'nonce too low')]));
    expect(JSON.parse(text)).toEqual({ jsonrpc: '2.0', id: 7, error: { code: -32003, message: 'nonce too low' } });
  });

  it.each([
    ['a read', call('eth_chainId', [])],
    ['a batch', `[${call('eth_sendRawTransaction', [RAW])}]`],
    ['a transaction that is not hex', call('eth_sendRawTransaction', ['hello'])],
    ['a body that is not JSON', 'hello'],
  ])('leaves %s to the upstream as it came', async (_, body) => {
    forwarded.length = 0;
    const node = new FakeNode();
    await answerRpc(body, upstream, new Broadcaster([node]));
    expect(forwarded).toEqual([body]);
    expect(node.received).toEqual([]);
  });
});
