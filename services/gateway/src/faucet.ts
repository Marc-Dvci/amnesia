import { createWalletClient, defineChain, http, isAddress, type Address, type Hex, type WalletClient } from 'viem';
import { nonceManager, privateKeyToAccount } from 'viem/accounts';

import { TEST_DOLLAR_ABI } from './events.js';

/** Options for {@link Faucet}. */
export interface FaucetOptions {
  key: Hex;
  rpcUrl: string;
  chainId: number;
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
  private readonly wallet: WalletClient;
  private readonly funded = new Set<string>();
  private day = '';
  private dripsToday = 0;
  private readonly now: () => number;

  constructor(private readonly options: FaucetOptions) {
    const chain = defineChain({
      id: options.chainId,
      name: `bnb-${options.chainId}`,
      nativeCurrency: { name: 'BNB', symbol: 'tBNB', decimals: 18 },
      rpcUrls: { default: { http: [options.rpcUrl] } },
    });
    this.wallet = createWalletClient({ account: privateKeyToAccount(options.key, { nonceManager }), chain, transport: http(options.rpcUrl) });
    this.now = options.now ?? (() => Date.now());
  }

  /** The faucet's own address. */
  get address(): Address {
    return this.wallet.account!.address;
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
    const base = { chain: this.wallet.chain, account: this.wallet.account! };
    try {
      const gasTx = await this.wallet.sendTransaction({ ...base, to: address as Address, value: this.options.dripWei });
      const { dollar } = this.options;
      if (!dollar) return { gasTx };
      const dollarTx = await this.wallet.writeContract({
        ...base,
        address: dollar.address,
        abi: TEST_DOLLAR_ABI,
        functionName: 'mint',
        args: [address as Address, dollar.amount],
      });
      return { gasTx, dollarTx };
    } catch (error) {
      this.funded.delete(address.toLowerCase());
      this.dripsToday -= 1;
      throw error;
    }
  }
}
