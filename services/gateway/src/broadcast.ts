import { keccak256, type Hex } from 'viem';

import { RpcRefusal, type UpstreamRpc } from './upstream.js';

/** How long a transaction that nobody has mined keeps being sent, in milliseconds. A block takes under a second. */
export const REPEAT_FOR_MS = 120_000;

/** How long one node may take to answer before the others decide, in milliseconds. */
const ANSWER_MS = 10_000;

type Node = Pick<UpstreamRpc, 'call'>;

/** A node that already holds the transaction refuses it in these words. */
const HELD = /already known|known transaction/i;

/**
 * Sends signed transactions to several public nodes at once, and again until they are mined. One node is not enough:
 * when its pool is full it refuses a transaction, or takes it and drops it a moment later, and the account that signed
 * it is then blocked, because a chain mines an account's transactions in order.
 */
export class Broadcaster {
  private readonly unmined = new Map<Hex, { raw: Hex; until: number }>();

  /** @param nodes - Where every transaction goes. Receipts are read from the first one that has them. */
  constructor(
    private readonly nodes: readonly Node[],
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** Transactions sent and not seen in a block yet. */
  get size(): number {
    return this.unmined.size;
  }

  /**
   * Sends one signed transaction.
   *
   * @returns Its hash, as soon as one node has taken it.
   * @throws {RpcRefusal} With the first node's reason, when every node refused it.
   */
  async send(raw: Hex): Promise<Hex> {
    const hash = keccak256(raw);
    try {
      await Promise.any(this.nodes.map((node) => this.offer(node, raw)));
    } catch (error) {
      throw (error as AggregateError).errors[0];
    }
    this.unmined.set(hash, { raw, until: this.now() + REPEAT_FOR_MS });
    return hash;
  }

  /** Looks for each unmined transaction in the chain, and sends it to every node again when it is not there. */
  async repeat(): Promise<void> {
    await Promise.all(
      [...this.unmined].map(async ([hash, { raw, until }]) => {
        if (this.now() > until || (await this.mined(hash))) {
          this.unmined.delete(hash);
          return;
        }
        await Promise.allSettled(this.nodes.map((node) => this.offer(node, raw)));
      }),
    );
  }

  private async mined(hash: Hex): Promise<boolean> {
    const receipts = await Promise.allSettled(this.nodes.map((node) => within(node.call<unknown>('eth_getTransactionReceipt', [hash]))));
    return receipts.some((receipt) => receipt.status === 'fulfilled' && receipt.value !== null);
  }

  private async offer(node: Node, raw: Hex): Promise<void> {
    try {
      await within(node.call<Hex>('eth_sendRawTransaction', [raw]));
    } catch (error) {
      if (!HELD.test((error as Error).message)) throw error;
    }
  }
}

/** Rejects when `answer` takes longer than a node may. */
async function within<T>(answer: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new RpcRefusal('the node did not answer', -32000)), ANSWER_MS);
  });
  return Promise.race([answer, late]).finally(() => clearTimeout(timer));
}

/**
 * Answers a client's JSON-RPC body: one signed transaction goes to every node, anything else to the upstream as it is.
 *
 * @returns The status and the body text to send back.
 */
export async function answerRpc(
  body: string,
  upstream: Pick<UpstreamRpc, 'forward'>,
  broadcaster: Pick<Broadcaster, 'send'> | undefined,
): Promise<{ status: number; text: string }> {
  const raw = broadcaster ? signedTransaction(body) : undefined;
  if (!raw) return upstream.forward(body);
  try {
    return { status: 200, text: JSON.stringify({ jsonrpc: '2.0', id: raw.id, result: await broadcaster!.send(raw.raw) }) };
  } catch (error) {
    const { message, code } = error as RpcRefusal;
    return { status: 200, text: JSON.stringify({ jsonrpc: '2.0', id: raw.id, error: { code: code ?? -32000, message } }) };
  }
}

function signedTransaction(body: string): { id: unknown; raw: Hex } | undefined {
  try {
    const call = JSON.parse(body) as { id?: unknown; method?: string; params?: unknown[] };
    const raw = call.params?.[0];
    if (call.method !== 'eth_sendRawTransaction' || typeof raw !== 'string' || !/^0x([0-9a-f]{2})+$/i.test(raw)) return undefined;
    return { id: call.id ?? null, raw: raw as Hex };
  } catch {
    return undefined;
  }
}
