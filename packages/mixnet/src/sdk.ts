import { HTTPRequestFailed, HTTPResponseError, ViemRPCInteractor, type HTTPRequestOptions, type IHTTPClient } from '@0xbow/privacy-pools-v2-sdk';
import { createPublicClient, http, toHex, type Address, type Chain, type Hex, type PublicClient } from 'viem';

import type { FetchFn } from './routed-fetch.js';

/** Options for {@link MixnetHttpClient}. */
export interface MixnetHttpClientOptions {
  /** The routed `fetch` every request goes through. */
  fetch: FetchFn;
  /** Default timeout per request. Mixnet round trips take about a second, so the default is generous. */
  timeoutMs?: number;
  /**
   * Retries of a GET after a transport failure. A POST is not sent again here, because the first copy may have
   * arrived: a relay never goes twice, and a lost quote, which changes nothing, is asked for again by the routed
   * `fetch` when it has retries. HTTP error statuses are not retried.
   */
  retryAttempts?: number;
  retryDelayMs?: number;
}

/** An ERC-5564 announcement, in the fields the relayer publishes beside a stealth payment. */
export interface StealthAnnouncement {
  schemeId: Hex;
  stealthAddress: Address;
  ephemeralPubKey: Hex;
  metadata: Hex;
}

/** The SDK's route for a relayed withdrawal, and the relayer's for one that announces itself. */
const WITHDRAWAL = /\/v1\/relay\/[^/]+\/\d+\/withdrawal$/;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function withTimeout<T>(promise: Promise<T>, ms: number, controller?: AbortController): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      controller?.abort();
      reject(new Error(`request timed out after ${ms} ms`));
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

/**
 * The Privacy Pools SDK's HTTP client contract, carried over a routed `fetch`.
 *
 * Plugged in with `PoolSessionBuilder.withHttpClient`, it carries every ASP, relayer and proof-artifact
 * request. It keeps the SDK's own semantics: JSON in and out, `HTTPResponseError` for an error status,
 * `HTTPRequestFailed` after the last failed attempt. A request that times out is aborted.
 */
export class MixnetHttpClient implements IHTTPClient {
  private readonly fetchFn: FetchFn;
  private readonly timeoutMs: number;
  private readonly retryAttempts: number;
  private readonly retryDelayMs: number;
  private announcement?: StealthAnnouncement;

  constructor(options: MixnetHttpClientOptions) {
    this.fetchFn = options.fetch;
    this.timeoutMs = options.timeoutMs ?? 120_000;
    this.retryAttempts = options.retryAttempts ?? 2;
    this.retryDelayMs = options.retryDelayMs ?? 1_000;
  }

  /** @inheritdoc */
  get<T>(url: string, options?: HTTPRequestOptions): Promise<T> {
    return this.request<T>(url, { method: 'GET' }, options, 'json');
  }

  /**
   * Runs `relay` with the withdrawal it submits sent as a payment to a one-time address, announced in the same
   * transaction.
   *
   * The session has no call of its own for this. Everything else about the withdrawal stays the SDK's: the quote
   * checks, the proof and the note bookkeeping. The relay contract refuses an announcement that names any address but
   * the one the proof pays.
   */
  async announcing<T>(announcement: StealthAnnouncement, relay: () => Promise<T>): Promise<T> {
    this.announcement = announcement;
    try {
      return await relay();
    } finally {
      this.announcement = undefined;
    }
  }

  /** @inheritdoc */
  post<T>(url: string, body: unknown, options?: HTTPRequestOptions): Promise<T> {
    if (this.announcement && WITHDRAWAL.test(url)) {
      const announced = { ...(body as object), announcement: this.announcement };
      return this.request<T>(url.replace(/withdrawal$/, 'relay-and-announce'), { method: 'POST', body: JSON.stringify(announced) }, options, 'json');
    }
    return this.request<T>(url, { method: 'POST', body: JSON.stringify(body) }, options, 'json');
  }

  /** @inheritdoc */
  getBinary(url: string, options?: HTTPRequestOptions): Promise<Uint8Array> {
    return this.request<Uint8Array>(url, { method: 'GET' }, options, 'binary');
  }

  private async request<T>(url: string, init: RequestInit, options: HTTPRequestOptions | undefined, parseAs: 'json' | 'binary'): Promise<T> {
    const timeoutMs = options?.timeout ?? this.timeoutMs;
    const headers = { 'Content-Type': 'application/json', ...options?.headers };
    let lastError: Error | undefined;
    const retries = init.method === 'GET' ? this.retryAttempts : 0;
    for (let attempt = 0; attempt <= retries; attempt++) {
      const controller = new AbortController();
      try {
        const response = await withTimeout(this.fetchFn(url, { ...init, headers, signal: controller.signal }), timeoutMs, controller);
        if (!response.ok) {
          const errorBody = await response.text().catch(() => undefined);
          throw new HTTPResponseError(response.status, response.statusText, errorBody);
        }
        if (parseAs === 'binary') return new Uint8Array(await response.arrayBuffer()) as T;
        return (await response.json()) as T;
      } catch (error) {
        if (error instanceof HTTPResponseError) throw error;
        lastError = error instanceof Error ? error : new Error(String(error));
        if (attempt < retries) await sleep(this.retryDelayMs);
      }
    }
    throw new HTTPRequestFailed(lastError?.message ?? 'request failed');
  }
}

/** Options for {@link createRoutedRpcInteractor}. */
export interface RoutedRpcOptions {
  rpcUrl: string;
  chain: Chain;
  fetch: FetchFn;
  /** Every log scan starts here. The same floor for every session, so a scan says nothing about the user. */
  deploymentBlock: bigint;
  /** Block range per `eth_getLogs` call. */
  logsChunkBlocks?: bigint;
  timeoutMs?: number;
}

/**
 * Builds the viem public client every RPC call goes through.
 *
 * @returns A viem client on the routed `fetch`.
 */
export function createRoutedPublicClient(options: RoutedRpcOptions): PublicClient {
  return createPublicClient({
    chain: options.chain,
    transport: http(options.rpcUrl, {
      fetchFn: options.fetch as typeof fetch,
      timeout: options.timeoutMs ?? 120_000,
      retryCount: 2,
    }),
  }) as PublicClient;
}

/** The receipt shape the Privacy Pools SDK reads. */
export interface SdkTxReceipt {
  txHash: Hex;
  status: boolean;
  blockNumber: Hex;
  logs: {
    address: Hex;
    topics: Hex[];
    data: Hex;
    blockNumber: Hex;
    transactionHash: Hex;
    logIndex: number;
  }[];
}

/** The session owner's own entry in the pool's key registry. */
export interface OwnKeyRecord {
  keystore: Address;
  owner: Address;
  nullifyingKeyHash: Hex;
  viewingKey: Hex;
}

/** Options for {@link PrivateRpcInteractor}. */
export interface PrivateRpcOptions {
  /** Contracts whose logs make up a pool transaction's receipt. */
  watchAddresses: readonly Address[];
  /** Blocks before the current head the scan starts from. */
  lookbackBlocks?: bigint;
  pollMs?: number;
  timeoutMs?: number;
  /**
   * Set on the paying end. Reads of this record are answered here, because asking the RPC for it would name
   * the account that made the deposit.
   */
  ownRecord?: OwnKeyRecord;
}

/**
 * An RPC interactor that names neither the withdrawal nor the depositor to the RPC.
 *
 * Before every proof the SDK reads the owner's entry in the pool's key registry with `eth_call`, which
 * carries the depositor's address. Its two values derive from keys the wallet holds, so with `ownRecord`
 * set they are answered on the device.
 *
 * The SDK waits for a relayed withdrawal with `eth_getTransactionReceipt(hash)` unless a relayed-tx
 * confirmer is wired in, and the session builder offers no hook for one. That call tells the RPC which
 * withdrawal this client cares about. This interactor waits instead by scanning the pool contracts' logs
 * over the recent blocks, the same bulk read every syncing client makes, and finds the hash locally.
 * When the transaction does not appear, the wait fails; it never falls back to asking for the hash.
 */
export class PrivateRpcInteractor extends ViemRPCInteractor {
  private readonly client: PublicClient;
  private readonly watch: Address[];
  private readonly lookback: bigint;
  private readonly pollMs: number;
  private readonly timeoutMs: number;
  private readonly ownRecord?: OwnKeyRecord;

  constructor(config: ConstructorParameters<typeof ViemRPCInteractor>[0], receipt: PrivateRpcOptions) {
    super(config);
    this.client = config.publicClient as PublicClient;
    this.watch = [...receipt.watchAddresses];
    this.lookback = receipt.lookbackBlocks ?? 40n;
    this.pollMs = receipt.pollMs ?? 2_000;
    this.timeoutMs = receipt.timeoutMs ?? 180_000;
    this.ownRecord = receipt.ownRecord;
  }

  override async readContract(params: Parameters<ViemRPCInteractor['readContract']>[0]): Promise<unknown> {
    const own = this.ownRecord;
    const [account] = (params.args ?? []) as unknown[];
    if (
      own &&
      params.address.toLowerCase() === own.keystore.toLowerCase() &&
      typeof account === 'string' &&
      account.toLowerCase() === own.owner.toLowerCase()
    ) {
      if (params.functionName === 'nullifyingKeys') return BigInt(own.nullifyingKeyHash);
      if (params.functionName === 'viewingKeys') return own.viewingKey;
    }
    return super.readContract(params);
  }

  override async waitForTransactionReceipt(hash: Hex): Promise<SdkTxReceipt> {
    const target = hash.toLowerCase();
    const head = await this.client.getBlockNumber();
    const from = head > this.lookback ? head - this.lookback : 0n;
    const deadline = Date.now() + this.timeoutMs;
    while (Date.now() < deadline) {
      const logs = await this.client.getLogs({ address: this.watch, fromBlock: from, toBlock: 'latest' });
      const own = logs.filter((log) => log.transactionHash?.toLowerCase() === target);
      if (own.length > 0) {
        // A reverted transaction leaves no logs, so finding this hash among the pool's logs means it succeeded.
        const first = own[0]!;
        return {
          txHash: hash,
          status: true,
          blockNumber: toHex(first.blockNumber ?? 0n),
          logs: own.map((log) => ({
            address: log.address,
            topics: [...log.topics] as Hex[],
            data: log.data,
            blockNumber: toHex(log.blockNumber ?? 0n),
            transactionHash: log.transactionHash as Hex,
            logIndex: log.logIndex ?? 0,
          })),
        };
      }
      await sleep(this.pollMs);
    }
    throw new Error(`transaction ${hash} not seen in pool logs within ${this.timeoutMs} ms`);
  }
}

/**
 * The Privacy Pools SDK's RPC interactor on a routed `fetch`, for `PoolSessionBuilder.withRpcInteractor`.
 *
 * @param receipt - Watched contracts for the private receipt wait.
 * @returns The interactor, with log scans floored at the deployment block and receipt waits that never
 * name a hash.
 */
export function createRoutedRpcInteractor(options: RoutedRpcOptions, receipt: PrivateRpcOptions): ViemRPCInteractor {
  return new PrivateRpcInteractor(
    {
      publicClient: createRoutedPublicClient(options),
      minFromBlock: options.deploymentBlock,
      chunkSize: options.logsChunkBlocks ?? 5_000n,
    },
    receipt,
  );
}
