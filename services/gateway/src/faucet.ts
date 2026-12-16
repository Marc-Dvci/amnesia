import { createWalletClient, defineChain, http, isAddress, type Address, type Hex, type WalletClient } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

/** Options for {@link Faucet}. */
export interface FaucetOptions {
  key: Hex;
  rpcUrl: string;
  chainId: number;
  dripWei: bigint;
  dailyLimit: number;
  now?: () => number;
}

/** Why a drip was refused. */
export type FaucetRefusal = 'bad-address' | 'already-funded' | 'daily-limit';

/**
 * Funds fresh testnet wallets with enough tBNB for one keystore registration and one deposit, so a
 * visitor can try a private payment without a faucet of their own. One drip per address.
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
    this.wallet = createWalletClient({ account: privateKeyToAccount(options.key), chain, transport: http(options.rpcUrl) });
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
   * @returns The transaction hash, or the refusal.
   */
  async drip(address: string): Promise<{ txHash: Hex } | { refused: FaucetRefusal }> {
    const refusal = this.check(address);
    if (refusal) return { refused: refusal };
    this.funded.add(address.toLowerCase());
    this.dripsToday += 1;
    const txHash = await this.wallet.sendTransaction({
      to: address as Address,
      value: this.options.dripWei,
      chain: this.wallet.chain,
      account: this.wallet.account!,
    });
    return { txHash };
  }
}
