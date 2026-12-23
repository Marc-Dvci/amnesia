import type { ChainDeposit, ChainWithdrawal } from '@amnesia/linker';
import { decodeEventLog, type Abi, type Address, type Hex } from 'viem';

import type { GatewayDeployment } from './config.js';
import { ASP_REGISTRY_EVENTS, ENTRYPOINT_EVENTS, KEYSTORE_EVENTS, POOL_VAULT_EVENTS, RELAY_EVENTS } from './events.js';
import type { RawLog, UpstreamRpc } from './upstream.js';

/** Position of a log in the chain. */
interface Position {
  blockNumber: bigint;
  txHash: Hex;
  logIndex: number;
}

interface DepositRow extends Position {
  outputCommitment: bigint;
  asset: Address;
  value: bigint;
  caller: Address;
}
interface EntrypointDeposit extends Position {
  asset: Address;
  depositor: Address;
  value: bigint;
  fee: bigint;
}
interface TransactRow extends Position {
  outputCommitments: bigint[];
  nullifierHashes: bigint[];
  asset: Address;
  withdrawnValue: bigint;
  caller: Address;
}
interface RagequitRow extends Position {
  ragequitter: Address;
  asset: Address;
  value: bigint;
  commitment: bigint;
  nullifierHash: bigint;
  label: bigint;
}
interface LeafRow extends Position {
  leaf: bigint;
  leafIndex: bigint;
  root: bigint;
  eventType: string;
}
interface NoteRow extends Position {
  hint: Hex;
  data: Hex;
}
interface RelayedRow extends Position {
  recipient: Address;
  recipientAmount: bigint;
  fee: bigint;
}
/** An encrypted deposit label as the ASP registry received it. */
export interface LabelRegistration extends Position {
  ciphertext: Hex;
}
interface RootUpdate extends Position {
  root: bigint;
}

const byPosition = (a: Position, b: Position): number => (a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1);

const lowerHex = (value: string): string => value.toLowerCase();

/** One block range as the upstream returned it, ready to be added to the index in a single step. */
interface Chunk {
  to: bigint;
  logs: RawLog[];
  times: ReadonlyMap<bigint, number>;
}

/** Block ranges read at the same time while catching up. */
const PARALLEL_CHUNKS = 8;
/** Attempts per block range before a sync gives up. */
const CHUNK_ATTEMPTS = 3;

/** An `eth_getLogs` filter as a client sends it. */
export interface LogFilter {
  address?: string | string[];
  topics?: (string | string[] | null)[];
  fromBlock?: string;
  toBlock?: string;
  blockHash?: string;
}

/** What the indexer saved: every raw log it ingested, the times of their blocks, and how far it got. */
export interface IndexerState {
  version: 1;
  chainId: number;
  poolAddress: string;
  indexedThrough: string;
  logs: RawLog[];
  /** Block number to milliseconds since the epoch, for every block holding a log. */
  blockTimes: Record<string, number>;
}

/**
 * Follows the pool's contracts on chain and keeps every event the ASP and the wallet need.
 *
 * The public BSC testnet RPC refuses log queries, so a wallet cannot rebuild pool history itself. The
 * gateway indexes it once and serves it as the ASP event snapshot the Privacy Pools SDK already reads:
 * a wallet then fetches all history in one request and scans only the last few blocks.
 */
export class ChainIndexer {
  private lastBlock: bigint;
  private readonly blockTimes = new Map<bigint, number>();
  readonly deposits: DepositRow[] = [];
  readonly entrypointDeposits: EntrypointDeposit[] = [];
  readonly transacts: TransactRow[] = [];
  readonly ragequits: RagequitRow[] = [];
  readonly leaves: LeafRow[] = [];
  readonly keystoreLeaves: LeafRow[] = [];
  readonly notes: NoteRow[] = [];
  readonly relayed: RelayedRow[] = [];
  readonly labelRegistrations: LabelRegistration[] = [];
  readonly rootUpdates: RootUpdate[] = [];
  private readonly rawLogs: RawLog[] = [];
  private syncing: Promise<bigint> | undefined;

  constructor(
    private readonly rpc: UpstreamRpc,
    private readonly deployment: GatewayDeployment,
    private readonly chunk: bigint = 9_000n,
    private readonly retryDelayMs = 400,
  ) {
    this.lastBlock = BigInt(deployment.deploymentBlock) - 1n;
  }

  /** Highest block fully indexed. */
  get indexedThrough(): bigint {
    return this.lastBlock;
  }

  /** Milliseconds since the epoch for an indexed block. */
  timeOf(block: bigint): number {
    return this.blockTimes.get(block) ?? 0;
  }

  /**
   * Indexes every block up to the current head. Concurrent callers share one run.
   *
   * @returns The block indexed through.
   */
  sync(): Promise<bigint> {
    this.syncing ??= this.run().finally(() => {
      this.syncing = undefined;
    });
    return this.syncing;
  }

  /**
   * Indexes until `block` is covered. A client can learn the chain's head from a node a few blocks ahead of the one
   * the index reads, so this asks again for a moment before giving up.
   *
   * @returns True once the index covers `block`.
   */
  async reach(block: bigint, attempts = 6, everyMs = 500): Promise<boolean> {
    for (let attempt = 1; ; attempt++) {
      if ((await this.sync()) >= block) return true;
      if (attempt >= attempts) return false;
      await new Promise((resolve) => setTimeout(resolve, everyMs));
    }
  }

  /**
   * Reads the missing block ranges several at a time and adds them in chain order. Each range is added in one
   * step with no wait inside it, so a state exported at any moment holds whole ranges only.
   */
  private async run(): Promise<bigint> {
    const head = await this.rpc.blockNumber();
    while (this.lastBlock < head) {
      const reads: Promise<Chunk>[] = [];
      for (let from = this.lastBlock + 1n; from <= head && reads.length < PARALLEL_CHUNKS; from += this.chunk) {
        const to = from + this.chunk - 1n;
        reads.push(this.read(from, to < head ? to : head));
      }
      for (const { to, logs, times } of await Promise.all(reads)) {
        for (const [block, time] of times) this.blockTimes.set(block, time);
        for (const log of logs) this.ingest(log);
        this.lastBlock = to;
      }
    }
    return this.lastBlock;
  }

  /** Reads one block range and the times of its blocks. A range that fails is asked for again. */
  private async read(from: bigint, to: bigint): Promise<Chunk> {
    for (let attempt = 1; ; attempt++) {
      try {
        const logs = await this.rpc.logs(this.contracts(), from, to);
        logs.sort((a, b) => byPosition(this.positionOf(a), this.positionOf(b)));
        return { to, logs, times: await this.missingTimes(logs) };
      } catch (error) {
        if (attempt >= CHUNK_ATTEMPTS) throw error;
        await new Promise((resolve) => setTimeout(resolve, attempt * this.retryDelayMs));
      }
    }
  }

  /** The times of the blocks holding these logs that the index does not know yet. */
  private async missingTimes(logs: readonly RawLog[]): Promise<Map<bigint, number>> {
    const blocks = [...new Set(logs.map((log) => BigInt(log.blockNumber)))].filter((block) => !this.blockTimes.has(block));
    return new Map(await Promise.all(blocks.map(async (block) => [block, await this.rpc.blockTime(block)] as const)));
  }

  /** True when every address a log filter names is one of the pool's contracts, so the index holds all its logs. */
  covers(addresses: readonly string[]): boolean {
    const own = new Set(this.contracts().map(lowerHex));
    return addresses.length > 0 && addresses.every((a) => own.has(lowerHex(a)));
  }

  /**
   * Answers an `eth_getLogs` filter from the index, in chain order.
   *
   * @returns The matching logs, or undefined when the index cannot answer it in full (a block hash, an
   * address outside the pool's contracts, or a range past the indexed block).
   */
  logsFor(filter: LogFilter): RawLog[] | undefined {
    if (filter.blockHash !== undefined || filter.address === undefined) return undefined;
    const addresses = (Array.isArray(filter.address) ? filter.address : [filter.address]).map(lowerHex);
    if (!this.covers(addresses)) return undefined;
    const block = (tag: string | undefined): bigint | undefined => {
      if (tag === undefined || ['latest', 'safe', 'finalized'].includes(tag)) return this.lastBlock;
      if (tag === 'earliest') return 0n;
      return /^0x[0-9a-fA-F]+$/.test(tag) ? BigInt(tag) : undefined;
    };
    const from = block(filter.fromBlock);
    const to = block(filter.toBlock);
    if (from === undefined || to === undefined || to > this.lastBlock) return undefined;
    const wanted = new Set(addresses);
    const topics = filter.topics ?? [];
    return this.rawLogs.filter((log) => {
      const n = BigInt(log.blockNumber);
      if (n < from || n > to || !wanted.has(lowerHex(log.address))) return false;
      return topics.every((want, i) => {
        if (want === null || want === undefined) return true;
        const have = log.topics[i];
        if (have === undefined) return false;
        return (Array.isArray(want) ? want : [want]).some((t) => lowerHex(t) === lowerHex(have));
      });
    });
  }

  private contracts(): Hex[] {
    return [
      this.deployment.poolAddress,
      this.deployment.keystoreAddress,
      this.deployment.entrypointAddress,
      this.deployment.aspRegistryAddress,
      this.deployment.privacyPoolRelayAddress,
    ] as Hex[];
  }

  /** Number of raw logs ingested so far. */
  get logCount(): number {
    return this.rawLogs.length;
  }

  /** Everything needed to resume without reading the chain's history again. */
  exportState(): IndexerState {
    const blockTimes: Record<string, number> = {};
    for (const [block, time] of this.blockTimes) blockTimes[block.toString()] = time;
    return {
      version: 1,
      chainId: this.deployment.chainId,
      poolAddress: lowerHex(this.deployment.poolAddress),
      indexedThrough: this.lastBlock.toString(),
      logs: [...this.rawLogs],
      blockTimes,
    };
  }

  /**
   * Resumes from a saved state: replays its logs, then continues from the block it reached.
   *
   * @throws {Error} When the state belongs to another deployment or this indexer already holds logs.
   */
  async importState(state: IndexerState): Promise<void> {
    if (state.version !== 1 || state.chainId !== this.deployment.chainId || state.poolAddress !== lowerHex(this.deployment.poolAddress)) {
      throw new Error('the saved index belongs to another deployment');
    }
    if (this.rawLogs.length > 0) throw new Error('the indexer already holds logs');
    for (const [block, time] of Object.entries(state.blockTimes)) this.blockTimes.set(BigInt(block), time);
    for (const [block, time] of await this.missingTimes(state.logs)) this.blockTimes.set(block, time);
    for (const log of state.logs) this.ingest(log);
    const through = BigInt(state.indexedThrough);
    if (through > this.lastBlock) this.lastBlock = through;
  }

  private positionOf(log: RawLog): Position {
    return { blockNumber: BigInt(log.blockNumber), txHash: log.transactionHash, logIndex: Number(BigInt(log.logIndex)) };
  }

  /** Adds one log. Its block time is already known. */
  private ingest(log: RawLog): void {
    this.rawLogs.push(log);
    const at = this.positionOf(log);
    const address = lowerHex(log.address);
    const decode = (abi: Abi): { eventName: string; args: Record<string, unknown> } | undefined => {
      try {
        return decodeEventLog({ abi, data: log.data, topics: log.topics as [Hex, ...Hex[]] }) as unknown as {
          eventName: string;
          args: Record<string, unknown>;
        };
      } catch {
        return undefined;
      }
    };

    if (address === lowerHex(this.deployment.poolAddress)) {
      const event = decode(POOL_VAULT_EVENTS);
      if (!event) return;
      const a = event.args;
      switch (event.eventName) {
        case 'Deposited':
          this.deposits.push({
            ...at,
            outputCommitment: a.outputCommitment as bigint,
            asset: a.asset as Address,
            value: a.depositedValue as bigint,
            caller: a.caller as Address,
          });
          break;
        case 'Transacted':
          this.transacts.push({
            ...at,
            outputCommitments: [...(a.outputCommitments as bigint[])],
            nullifierHashes: [...(a.nullifierHashes as bigint[])],
            asset: a.asset as Address,
            withdrawnValue: a.withdrawnValue as bigint,
            caller: a.caller as Address,
          });
          break;
        case 'Ragequit':
          this.ragequits.push({
            ...at,
            ragequitter: a.ragequitter as Address,
            asset: a.asset as Address,
            value: a.value as bigint,
            commitment: a.commitment as bigint,
            nullifierHash: a.nullifierHash as bigint,
            label: a.label as bigint,
          });
          break;
        case 'LeafInserted':
        case 'LeafUpdated':
          this.leaves.push({
            ...at,
            leaf: a._newLeaf as bigint,
            leafIndex: a._leafIndex as bigint,
            root: a._root as bigint,
            eventType: event.eventName === 'LeafInserted' ? 'inserted' : 'updated',
          });
          break;
        case 'LeavesInserted':
          (a._newLeaves as bigint[]).forEach((leaf, i) => {
            this.leaves.push({ ...at, leaf, leafIndex: (a._startIndex as bigint) + BigInt(i), root: a._root as bigint, eventType: 'inserted' });
          });
          break;
        case 'Note':
          this.notes.push({ ...at, hint: a.hint as Hex, data: a.data as Hex });
          break;
        default:
          break;
      }
    } else if (address === lowerHex(this.deployment.keystoreAddress)) {
      const event = decode(KEYSTORE_EVENTS);
      if (!event) return;
      const a = event.args;
      if (event.eventName === 'LeavesInserted') {
        (a._newLeaves as bigint[]).forEach((leaf, i) => {
          this.keystoreLeaves.push({ ...at, leaf, leafIndex: (a._startIndex as bigint) + BigInt(i), root: a._root as bigint, eventType: 'leaf_inserted' });
        });
      } else {
        this.keystoreLeaves.push({
          ...at,
          leaf: a._newLeaf as bigint,
          leafIndex: a._leafIndex as bigint,
          root: a._root as bigint,
          eventType: event.eventName === 'LeafInserted' ? 'leaf_inserted' : 'leaf_updated',
        });
      }
    } else if (address === lowerHex(this.deployment.entrypointAddress)) {
      const event = decode(ENTRYPOINT_EVENTS);
      if (!event) return;
      const a = event.args;
      this.entrypointDeposits.push({ ...at, asset: a._asset as Address, depositor: a._depositor as Address, value: a._value as bigint, fee: a._fee as bigint });
    } else if (address === lowerHex(this.deployment.aspRegistryAddress)) {
      const event = decode(ASP_REGISTRY_EVENTS);
      if (!event) return;
      if (event.eventName === 'LabelRegistered') this.labelRegistrations.push({ ...at, ciphertext: event.args._ciphertext as Hex });
      else this.rootUpdates.push({ ...at, root: event.args._root as bigint });
    } else if (address === lowerHex(this.deployment.privacyPoolRelayAddress)) {
      const event = decode(RELAY_EVENTS);
      if (!event) return;
      const a = event.args;
      this.relayed.push({ ...at, recipient: a._recipient as Address, recipientAmount: a._recipientAmount as bigint, fee: a._fee as bigint });
    }
  }

  /** The depositor and fee the Entrypoint logged in the same transaction as a PoolVault deposit. */
  private entrypointFor(deposit: DepositRow): EntrypointDeposit | undefined {
    return this.entrypointDeposits.find((e) => e.txHash === deposit.txHash);
  }

  /** The latest association-set root published on chain, or 0. */
  latestRoot(): bigint {
    return this.rootUpdates.at(-1)?.root ?? 0n;
  }

  /**
   * The event snapshot in the ASP wire format the Privacy Pools SDK validates.
   *
   * @returns Every deposit, spend, exit and leaf through the indexed block.
   */
  snapshot(): Record<string, unknown> {
    const iso = (block: bigint): string => new Date(this.timeOf(block)).toISOString();
    const dec = (v: bigint): string => v.toString();
    return {
      chainId: String(this.deployment.chainId),
      snapshotBlockNumber: this.lastBlock < 0n ? '0' : dec(this.lastBlock),
      generatedAt: new Date().toISOString(),
      deposits: this.deposits.map((d) => {
        const entry = this.entrypointFor(d);
        return {
          txHash: d.txHash,
          logIndex: d.logIndex,
          depositAddress: (entry?.depositor ?? d.caller).toLowerCase(),
          outputCommitment: dec(d.outputCommitment),
          depositedValue: dec(d.value),
          fee: dec(entry?.fee ?? 0n),
          blockNumber: dec(d.blockNumber),
          blockTimestamp: iso(d.blockNumber),
          asset: d.asset.toLowerCase(),
        };
      }),
      transacts: this.transacts.map((t) => {
        const relay = this.relayed.find((r) => r.txHash === t.txHash);
        return {
          txHash: t.txHash,
          logIndex: t.logIndex,
          outputCommitments: t.outputCommitments.map(dec),
          nullifierHashes: t.nullifierHashes.map(dec),
          caller: t.caller.toLowerCase(),
          withdrawnValue: dec(t.withdrawnValue),
          relayFee: dec(relay?.fee ?? 0n),
          recipient: relay?.recipient ?? null,
          encryptedPayload: null,
          blockNumber: dec(t.blockNumber),
          blockTimestamp: iso(t.blockNumber),
          asset: t.asset.toLowerCase(),
        };
      }),
      ragequits: this.ragequits.map((r) => ({
        txHash: r.txHash,
        logIndex: r.logIndex,
        ragequitter: r.ragequitter.toLowerCase(),
        withdrawnValue: dec(r.value),
        commitment: dec(r.commitment),
        nullifierHash: dec(r.nullifierHash),
        label: dec(r.label),
        blockNumber: dec(r.blockNumber),
        blockTimestamp: iso(r.blockNumber),
        asset: r.asset.toLowerCase(),
      })),
      leaves: this.leaves.map((l) => this.leafRow(l, iso)),
      keystoreLeaves: this.keystoreLeaves.map((l) => this.leafRow(l, iso)),
    };
  }

  private leafRow(l: LeafRow, iso: (block: bigint) => string): Record<string, unknown> {
    return {
      leaf: l.leaf.toString(),
      leafIndex: l.leafIndex.toString(),
      root: l.root.toString(),
      blockNumber: l.blockNumber.toString(),
      blockTimestamp: iso(l.blockNumber),
      eventType: l.eventType,
    };
  }

  /**
   * Note events in a block range, in the ASP `note-events` wire format.
   *
   * @param since - First block, inclusive.
   * @param until - Last block, inclusive.
   */
  noteEvents(since?: bigint, until?: bigint): Record<string, unknown> {
    const events = this.notes
      .filter((n) => (since === undefined || n.blockNumber >= since) && (until === undefined || n.blockNumber <= until))
      .map((n) => {
        const hex = n.data.slice(2);
        return {
          blockNumber: `0x${n.blockNumber.toString(16)}`,
          txHash: n.txHash,
          logIndex: n.logIndex,
          blockTimestamp: new Date(this.timeOf(n.blockNumber)).toISOString(),
          hint: n.hint,
          ephemeralPubKey: `0x${hex.slice(0, 64)}`,
          encryptedPayload: `0x${hex.slice(64)}`,
        };
      });
    return { events, lastSyncedBlock: `0x${(this.lastBlock < 0n ? 0n : this.lastBlock).toString(16)}` };
  }

  /** Deposits as the linker sees them: depositor and time. Labels are added by the ASP. */
  chainDeposits(): ChainDeposit[] {
    return this.deposits.map((d) => ({
      txHash: d.txHash,
      depositor: (this.entrypointFor(d)?.depositor ?? d.caller).toLowerCase(),
      time: this.timeOf(d.blockNumber),
    }));
  }

  /** Relayed withdrawals as the linker sees them: recipient and time. */
  chainWithdrawals(): ChainWithdrawal[] {
    return this.relayed.map((r) => ({ txHash: r.txHash, recipient: r.recipient.toLowerCase(), time: this.timeOf(r.blockNumber) }));
  }
}
