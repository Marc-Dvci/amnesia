import { encodeFunctionData, isAddress, type Address, type Hex } from 'viem';

import { TEST_DOLLAR_ABI } from './events.js';
import type { Operator } from './operator.js';

/** Options for {@link Faucet}. */
export interface FaucetOptions {
  /** The account that pays. */
  operator: Pick<Operator, 'address' | 'send'>;
  /** tBNB per drip: gas for one registration, one approval and one deposit. */
  dripWei: bigint;
  /** Test dollar to mint with each drip, and how much. Omitted, the drip is gas only. */
  dollar?: { address: Address; amount: bigint };
  dailyLimit: number;
  now?: () => number;
}

/** What one drip sent. */
export interface Drip {
  gasTx: Hex;
  dollarTx?: Hex;
}

/** Why a drip was refused. */
export type FaucetRefusal = 'bad-address' | 'already-funded' | 'daily-limit';

/**
 * Funds fresh testnet wallets: gas for one private payment, and test dollars as if a client had just paid
 * an invoice, so a visitor needs no faucet of their own. One drip per address.
 */
export class Faucet {
  private readonly funded = new Set<string>();
  private day = '';
  private dripsToday = 0;
  private readonly now: () => number;

  constructor(private readonly options: FaucetOptions) {
    this.now = options.now ?? (() => Date.now());
  }

  /** The faucet's own address. */
  get address(): Address {
    return this.options.operator.address;
  }

  /**
   * Checks a request without sending anything.
   *
   * @returns The refusal, or undefined when the drip may go.
   */
  check(address: string): FaucetRefusal | undefined {
    if (!isAddress(address)) return 'bad-address';
    if (this.funded.has(address.toLowerCase())) return 'already-funded';
    const today = new Date(this.now()).toISOString().slice(0, 10);
    if (today !== this.day) {
      this.day = today;
      this.dripsToday = 0;
    }
    if (this.dripsToday >= this.options.dailyLimit) return 'daily-limit';
    return undefined;
  }

  /**
   * Sends one drip.
   *
   * @returns The transaction hashes, or the refusal.
   */
  async drip(address: string): Promise<Drip | { refused: FaucetRefusal }> {
    const refusal = this.check(address);
    if (refusal) return { refused: refusal };
    this.funded.add(address.toLowerCase());
    this.dripsToday += 1;
    const { operator, dollar, dripWei } = this.options;
    try {
      const gasTx = await operator.send({ to: address as Address, value: dripWei });
      if (!dollar) return { gasTx };
      const mint = encodeFunctionData({ abi: TEST_DOLLAR_ABI, functionName: 'mint', args: [address as Address, dollar.amount] });
      const dollarTx = await operator.send({ to: dollar.address, data: mint });
      return { gasTx, dollarTx };
    } catch (error) {
      this.funded.delete(address.toLowerCase());
      this.dripsToday -= 1;
      throw error;
    }
  }
}
