import {
  HTTPRequestFailed,
  HTTPResponseError,
  ViemRPCInteractor,
  type HTTPRequestOptions,
  type IHTTPClient,
} from '@0xbow/privacy-pools-v2-sdk';
import { createPublicClient, http, type Chain, type PublicClient } from 'viem';

import type { FetchFn } from './routed-fetch.js';

/** Options for {@link MixnetHttpClient}. */
export interface MixnetHttpClientOptions {
  /** The routed `fetch` every request goes through. */
  fetch: FetchFn;
  /** Default timeout per request. Mixnet round trips take about a second, so the default is generous. */
  timeoutMs?: number;
  /** Retries after a transport failure. HTTP error statuses are not retried. */
  retryAttempts?: number;
  retryDelayMs?: number;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`request timed out after ${ms} ms`)), ms);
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
 * `HTTPRequestFailed` after the last failed attempt.
 */
export class MixnetHttpClient implements IHTTPClient {
  private readonly fetchFn: FetchFn;
  private readonly timeoutMs: number;
  private readonly retryAttempts: number;
  private readonly retryDelayMs: number;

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

  /** @inheritdoc */
  post<T>(url: string, body: unknown, options?: HTTPRequestOptions): Promise<T> {
    return this.request<T>(url, { method: 'POST', body: JSON.stringify(body) }, options, 'json');
  }

  /** @inheritdoc */
  getBinary(url: string, options?: HTTPRequestOptions): Promise<Uint8Array> {
    return this.request<Uint8Array>(url, { method: 'GET' }, options, 'binary');
  }

  private async request<T>(
    url: string,
    init: RequestInit,
    options: HTTPRequestOptions | undefined,
    parseAs: 'json' | 'binary',
  ): Promise<T> {
    const timeoutMs = options?.timeout ?? this.timeoutMs;
    const headers = { 'Content-Type': 'application/json', ...options?.headers };
    let lastError: Error | undefined;
    for (let attempt = 0; attempt <= this.retryAttempts; attempt++) {
      try {
        const response = await withTimeout(this.fetchFn(url, { ...init, headers }), timeoutMs);
        if (!response.ok) {
          const errorBody = await response.text().catch(() => undefined);
          throw new HTTPResponseError(response.status, response.statusText, errorBody);
        }
        if (parseAs === 'binary') return new Uint8Array(await response.arrayBuffer()) as T;
        return (await response.json()) as T;
      } catch (error) {
        if (error instanceof HTTPResponseError) throw error;
        lastError = error instanceof Error ? error : new Error(String(error));
        if (attempt < this.retryAttempts) await sleep(this.retryDelayMs);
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

/**
 * The Privacy Pools SDK's RPC interactor on a routed `fetch`, for `PoolSessionBuilder.withRpcInteractor`.
 *
 * @returns The interactor, with log scans floored at the deployment block.
 */
export function createRoutedRpcInteractor(options: RoutedRpcOptions): ViemRPCInteractor {
  return new ViemRPCInteractor({
    publicClient: createRoutedPublicClient(options),
    minFromBlock: options.deploymentBlock,
    chunkSize: options.logsChunkBlocks ?? 5_000n,
  });
}
