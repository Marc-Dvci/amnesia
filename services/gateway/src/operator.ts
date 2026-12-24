import { createPublicClient, createWalletClient, defineChain, http, parseGwei, type Hex, type PublicClient, type WalletClient } from 'viem';
import { nonceManager, privateKeyToAccount } from 'viem/accounts';

/**
 * Tip of every transaction the services send. BSC testnet has no base fee, so the tip is the whole price. Public nodes
 * sometimes suggest a tip of zero, and no validator mines that, so the price is never asked for.
 */
export const OPERATOR_TIP = parseGwei('0.12');

/** Tip of a transaction that takes the place of one nobody mines: well above whatever a node suggested for it. */
export const REPLACEMENT_TIP = parseGwei('0.5');

/** How long the account's oldest transaction may wait without being mined, in milliseconds. A block takes under a second. */
export const PATIENCE_MS = 30_000;

/** The operator's account on one chain, at a fixed price. */
export function operatorClients(key: Hex, rpcUrl: string, chainId: number): { wallet: WalletClient; reader: PublicClient } {
  const chain = defineChain({
    id: chainId,
    name: `bnb-${chainId}`,
    nativeCurrency: { name: 'BNB', symbol: 'tBNB', decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
    fees: { maxPriorityFeePerGas: OPERATOR_TIP },
  });
  return {
    wallet: createWalletClient({ account: privateKeyToAccount(key, { nonceManager }), chain, transport: http(rpcUrl) }),
    reader: createPublicClient({ chain, transport: http(rpcUrl) }) as PublicClient,
  };
}

/** What {@link OperatorQueue} needs from the chain. */
export interface QueueChain {
  /** Transactions of the account already in a block. */
  mined(): Promise<number>;
  /** The same, with those still waiting. */
  sent(): Promise<number>;
  /** Puts an empty transaction in the place of the one waiting at `nonce`. */
  replace(nonce: number): Promise<void>;
}

/** The queue of one account, read from and written to its chain. */
export function queueChain({ wallet, reader }: ReturnType<typeof operatorClients>): QueueChain {
  const { address } = wallet.account!;
  return {
    mined: () => reader.getTransactionCount({ address, blockTag: 'latest' }),
    sent: () => reader.getTransactionCount({ address, blockTag: 'pending' }),
    replace: async (nonce) => {
      await wallet.sendTransaction({
        chain: wallet.chain,
        account: wallet.account!,
        to: address,
        value: 0n,
        gas: 21_000n,
        nonce,
        maxPriorityFeePerGas: REPLACEMENT_TIP,
        maxFeePerGas: REPLACEMENT_TIP,
      });
    },
  };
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
