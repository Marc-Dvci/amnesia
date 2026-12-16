import { CryptoService, MerkleService, PoseidonHashService } from '@0xbow/privacy-pools-v2-sdk';
import { x25519 } from '@noble/curves/ed25519.js';
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  type Hex,
  type PublicClient,
  type WalletClient,
} from 'viem';
import { nonceManager, privateKeyToAccount } from 'viem/accounts';

import type { GatewayDeployment } from './config.js';
import { ASP_REGISTRY_ABI } from './events.js';
import type { ChainIndexer, LabelRegistration } from './indexer.js';

/** The payload a depositor encrypts to the ASP. */
interface DepositPayload {
  noteAddressHash: Hex;
  tokenId: Hex;
  value: Hex;
  depositSecret: Hex;
  metadata: Hex;
}

/** A decrypted deposit label. */
export interface KnownLabel {
  label: Hex;
  /** Association-set leaf: Poseidon(label). */
  leaf: Hex;
  commitment: Hex;
  txHash: Hex;
  time: number;
}

/** Options for {@link AspService}. */
export interface AspOptions {
  indexer: ChainIndexer;
  deployment: GatewayDeployment;
  rpcUrl: string;
  aspPrivateKey: Hex;
  postmanKey: Hex;
  approvalDelaySec: number;
  now?: () => number;
  /** Publishes a root on chain and resolves once it is mined. Defaults to `updateASPRoot` from the postman key. */
  publishRoot?: (root: bigint) => Promise<void>;
}

const hexToBytes = (hex: Hex): Uint8Array => Uint8Array.from(Buffer.from(hex.slice(2), 'hex'));
const bytesToHex = (bytes: Uint8Array): Hex => `0x${Buffer.from(bytes).toString('hex')}`;

/**
 * An association set provider for the testnet pool: every deposit is approved once it is a few seconds
 * old, in chain order, and the new root is published on chain.
 *
 * It keeps no state of its own. On start it rebuilds its approved set from the chain: the labels it can
 * decrypt, in deposit order, and the longest prefix of them whose root is the root last published.
 */
export class AspService {
  readonly publicKey: Hex;
  private readonly crypto = new CryptoService();
  private hash!: PoseidonHashService;
  private merkle!: MerkleService;
  private readonly labels: KnownLabel[] = [];
  private readonly decoded = new Set<string>();
  private approvedCount = 0;
  private publishedRoot = 0n;
  private readonly wallet: WalletClient;
  private readonly reader: PublicClient;
  private readonly now: () => number;
  private ticking: Promise<void> | undefined;
  private failedCiphertexts = 0;

  constructor(private readonly options: AspOptions) {
    this.publicKey = bytesToHex(x25519.getPublicKey(hexToBytes(options.aspPrivateKey)));
    const chain = defineChain({
      id: options.deployment.chainId,
      name: `bnb-${options.deployment.chainId}`,
      nativeCurrency: { name: 'BNB', symbol: 'BNB', decimals: 18 },
      rpcUrls: { default: { http: [options.rpcUrl] } },
    });
    this.wallet = createWalletClient({ account: privateKeyToAccount(options.postmanKey, { nonceManager }), chain, transport: http(options.rpcUrl) });
    this.reader = createPublicClient({ chain, transport: http(options.rpcUrl) }) as PublicClient;
    this.now = options.now ?? (() => Date.now());
  }

  /** Loads the hash services, indexes the chain and rebuilds the approved set. */
  async start(): Promise<void> {
    this.hash = await PoseidonHashService.create();
    this.merkle = new MerkleService({ hashService: this.hash });
    await this.options.indexer.sync();
    this.decodeNew();
    this.publishedRoot = this.options.indexer.latestRoot();
    this.approvedCount = await this.prefixMatching(this.publishedRoot);
  }

  /** Decrypts one registration. Undecryptable ciphertexts (another ASP key) are skipped. */
  decrypt(registration: LabelRegistration): KnownLabel | undefined {
    try {
      const hex = registration.ciphertext.slice(2);
      const sender = `0x${hex.slice(0, 64)}` as Hex;
      const encrypted = `0x${hex.slice(64)}` as Hex;
      const shared = this.crypto.ecdh(this.options.aspPrivateKey as never, sender as never);
      const plain = this.crypto.decrypt(encrypted as never, shared as never) as Uint8Array;
      const payload = JSON.parse(new TextDecoder().decode(plain)) as DepositPayload;
      const precommitment = this.hash.hash([payload.noteAddressHash, payload.tokenId, payload.value, payload.metadata]) as Hex;
      const label = this.hash.hash([precommitment, payload.depositSecret]) as Hex;
      return {
        label,
        leaf: this.hash.hash([label]) as Hex,
        commitment: this.hash.hash([precommitment, label]) as Hex,
        txHash: registration.txHash,
        time: this.options.indexer.timeOf(registration.blockNumber),
      };
    } catch {
      this.failedCiphertexts += 1;
      return undefined;
    }
  }

  private decodeNew(): void {
    for (const registration of this.options.indexer.labelRegistrations) {
      const key = `${registration.txHash}:${registration.logIndex}`;
      if (this.decoded.has(key)) continue;
      this.decoded.add(key);
      const known = this.decrypt(registration);
      if (known) this.labels.push(known);
    }
  }

  private async rootOf(leaves: readonly Hex[]): Promise<bigint> {
    if (leaves.length === 0) return 0n;
    return BigInt(await this.merkle.computeRoot([...leaves]));
  }

  private async prefixMatching(root: bigint): Promise<number> {
    if (root === 0n) return 0;
    for (let k = this.labels.length; k > 0; k--) {
      if ((await this.rootOf(this.labels.slice(0, k).map((l) => l.leaf))) === root) return k;
    }
    return 0;
  }

  /**
   * Indexes new blocks and approves every deposit older than the delay, publishing one root for the batch.
   * Concurrent callers share one run.
   */
  tick(): Promise<void> {
    this.ticking ??= this.runTick().finally(() => {
      this.ticking = undefined;
    });
    return this.ticking;
  }

  private async runTick(): Promise<void> {
    await this.options.indexer.sync();
    this.decodeNew();
    const due = this.labels
      .slice(this.approvedCount)
      .filter((l) => l.time + this.options.approvalDelaySec * 1000 <= this.now());
    if (due.length === 0) return;
    const count = this.approvedCount + due.length;
    const root = await this.rootOf(this.labels.slice(0, count).map((l) => l.leaf));
    await (this.options.publishRoot ?? ((r: bigint) => this.publishOnChain(r)))(root);
    this.approvedCount = count;
    this.publishedRoot = root;
  }

  private async publishOnChain(root: bigint): Promise<void> {
    const hash = await this.wallet.writeContract({
      address: this.options.deployment.aspRegistryAddress,
      abi: ASP_REGISTRY_ABI,
      functionName: 'updateASPRoot',
      args: [root, '0x01'],
      chain: this.wallet.chain,
      account: this.wallet.account!,
    });
    const receipt = await this.reader.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error(`updateASPRoot reverted in ${hash}`);
  }

  /** `/association-set/root` */
  rootResponse(): { root: string } {
    return { root: this.publishedRoot.toString() };
  }

  /** `/association-set/leaves`: the leaves of the published root. */
  leavesResponse(): { leaves: string[] } {
    return { leaves: this.labels.slice(0, this.approvedCount).map((l) => BigInt(l.leaf).toString()) };
  }

  /** `/labels/{n}/status`, where n is a label or its leaf, in decimal. */
  statusOf(decimal: string): { status: 'approved' | 'pending' | 'unknown' } {
    const value = BigInt(decimal);
    const index = this.labels.findIndex((l) => BigInt(l.label) === value || BigInt(l.leaf) === value);
    if (index === -1) return { status: 'unknown' };
    return { status: index < this.approvedCount ? 'approved' : 'pending' };
  }

  /** `/public-key` */
  publicKeyResponse(): { publicKey: Hex } {
    return { publicKey: this.publicKey };
  }

  /** The label of the deposit made in `txHash`, for the linker. */
  labelOfDeposit(txHash: string): Hex | undefined {
    return this.labels.find((l) => l.txHash.toLowerCase() === txHash.toLowerCase())?.label;
  }

  /** Counts for the health endpoint. */
  stats(): { labels: number; approved: number; publishedRoot: string; undecryptable: number } {
    return {
      labels: this.labels.length,
      approved: this.approvedCount,
      publishedRoot: this.publishedRoot.toString(),
      undecryptable: this.failedCiphertexts,
    };
  }
}
