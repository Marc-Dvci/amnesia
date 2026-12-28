import { parseGwei, toHex, type Address, type Hex } from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';

import type { Broadcaster } from './broadcast.js';
import type { UpstreamRpc } from './upstream.js';

/**
 * Tip of every transaction the services send. BSC testnet has no base fee, so the tip is the whole price. Public nodes
 * sometimes suggest a tip of zero, and no validator mines that, so the price is never asked for.
 */
export const OPERATOR_TIP = parseGwei('0.12');

/** Tip of a transaction that takes the place of one nobody mines: well above whatever a node suggested for it. */
export const REPLACEMENT_TIP = parseGwei('0.5');

/** How long the account's oldest transaction may wait without being mined, in milliseconds. A block takes under a second. */
export const PATIENCE_MS = 30_000;

/** What {@link OperatorQueue} needs from the chain. */
export interface QueueChain {
  /** Transactions of the account already in a block. */
  mined(): Promise<number>;
  /** The same, with every one sent since, whether or not a node still holds it. */
  sent(): Promise<number>;
  /** Puts an empty transaction in the place of the one waiting at `nonce`. */
  replace(nonce: number): Promise<void>;
}

/** What a transaction of the operator does. */
export interface OperatorCall {
  to: Address;
  value?: bigint;
  data?: Hex;
}

/**
 * The account that pays the faucet's visitors and publishes the ASP's roots. It sends one transaction at a time, at a
 * fixed price, and a nonce counts as used only once a node has taken the transaction: a refused one leaves no gap
 * behind for the next ones to wait on.
 */
export class Operator implements QueueChain {
  private readonly account: PrivateKeyAccount;
  private last = -1;
  private turn: Promise<unknown> = Promise.resolve();

  constructor(
    key: Hex,
    private readonly chainId: number,
    private readonly node: Pick<UpstreamRpc, 'call'>,
    private readonly broadcaster: Pick<Broadcaster, 'send'>,
  ) {
    this.account = privateKeyToAccount(key);
  }

  get address(): Address {
    return this.account.address;
  }

  /**
   * Sends one transaction, after those asked for before it.
   *
   * @returns Its hash, once a node has taken it.
   */
  send(call: OperatorCall): Promise<Hex> {
    const mine = this.turn.then(async () => {
      const nonce = await this.sent();
      const { to, value = 0n, data = '0x' } = call;
      const gas = BigInt(await this.node.call<Hex>('eth_estimateGas', [{ from: this.address, to, value: toHex(value), data }]));
      const hash = await this.sign({ to, value, data, nonce, gas, tip: OPERATOR_TIP });
      this.last = nonce;
      return hash;
    });
    this.turn = mine.catch(() => undefined);
    return mine;
  }

  mined = (): Promise<number> => this.count('latest');

  sent = async (): Promise<number> => Math.max(await this.count('pending'), this.last + 1);

  replace = async (nonce: number): Promise<void> => {
    await this.sign({ to: this.address, value: 0n, data: '0x', nonce, gas: 21_000n, tip: REPLACEMENT_TIP });
  };

  /** The account's balance, in wei. */
  balance = async (): Promise<bigint> => BigInt(await this.node.call<Hex>('eth_getBalance', [this.address, 'latest']));

  private async count(block: 'latest' | 'pending'): Promise<number> {
    return Number(await this.node.call<Hex>('eth_getTransactionCount', [this.address, block]));
  }

  private async sign(tx: Required<OperatorCall> & { nonce: number; gas: bigint; tip: bigint }): Promise<Hex> {
    const { tip, ...rest } = tx;
    return this.broadcaster.send(
      await this.account.signTransaction({ ...rest, type: 'eip1559', chainId: this.chainId, maxFeePerGas: tip, maxPriorityFeePerGas: tip }),
    );
  }
}

/**
 * Watches the operator's transactions. A chain mines an account's transactions in order, so a single one that nobody
 * mines holds back every faucet payment and every approval sent after it. The queue replaces that one, and those
 * behind it go through as they were sent.
 */
export class OperatorQueue {
  /** Transactions waiting to be mined at the last look. */
  waiting = 0;
  private oldest = -1;
  private since = 0;

  constructor(
    private readonly chain: QueueChain,
    private readonly patienceMs = PATIENCE_MS,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /**
   * Looks at the queue once, and replaces its oldest transaction when that one has waited too long.
   *
   * @returns The nonce it replaced, if any.
   */
  async look(): Promise<number | undefined> {
    const [mined, sent] = await Promise.all([this.chain.mined(), this.chain.sent()]);
    this.waiting = Math.max(0, sent - mined);
    if (this.waiting === 0) {
      this.oldest = -1;
      return undefined;
    }
    if (mined !== this.oldest) {
      this.oldest = mined;
      this.since = this.now();
      return undefined;
    }
    if (this.now() - this.since < this.patienceMs) return undefined;
    await this.chain.replace(mined);
    this.since = this.now();
    return mined;
  }
}
