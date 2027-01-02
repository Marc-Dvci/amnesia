import {
  DEFAULT_CIRCUIT_MANIFEST,
  PoolSessionBuilder,
  PoseidonHashService,
  ViemRPCInteractor,
  type CircuitManifest,
  type ILogger,
  type PersistentStorageConfig,
  type PoolSession,
} from '@0xbow/privacy-pools-v2-sdk';
import {
  MixnetHttpClient,
  createRoutedPublicClient,
  createRoutedRpcInteractor,
  type FetchFn,
  type OwnKeyRecord,
  type StealthAnnouncement,
} from '@amnesia/mixnet';
import { createWalletClient, http, toHex, type Address, type Hex, type PublicClient, type WalletClient } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

import { chainFor, type PoolDeployment, type ServiceEndpoints } from './deployment.js';
import type { AccountKeys } from './keys.js';

/** Gas margin, in percent, added to every estimate for the wallet's own transactions. */
export const GAS_HEADROOM_PERCENT = 10;

/**
 * Adds {@link GAS_HEADROOM_PERCENT} to the answer of every `eth_estimateGas` sent through `fetchFn`.
 *
 * viem sends a transaction with the bare estimate as its gas limit. A deposit inserts a leaf in the pool's
 * tree, so a deposit mined just before it can make it cost slightly more than estimated, and the
 * transaction then runs out of gas.
 */
export function withGasHeadroom(fetchFn: FetchFn, percent = GAS_HEADROOM_PERCENT): FetchFn {
  return async (input, init) => {
    const response = await fetchFn(input, init);
    let method: unknown;
    try {
      method = typeof init?.body === 'string' ? (JSON.parse(init.body) as { method?: unknown }).method : undefined;
    } catch {
      method = undefined;
    }
    if (method !== 'eth_estimateGas' || !response.ok) return response;
    const answer = (await response.clone().json()) as { result?: unknown };
    if (typeof answer.result !== 'string' || !/^0x[0-9a-f]+$/i.test(answer.result)) return response;
    const padded = (BigInt(answer.result) * BigInt(100 + percent)) / 100n;
    return new Response(JSON.stringify({ ...answer, result: toHex(padded) }), { status: response.status, headers: response.headers });
  };
}

/** Where proofs read their circuit files from. Files from a gateway are checked against the SDK's pinned hashes. */
export type CircuitSource = { kind: 'directory'; path: string } | { kind: 'gateway'; urls: string[] };

/**
 * The SDK's pinned circuit files, with every SHA-256 in the `0x` form its session builder accepts.
 *
 * The published manifest writes the digests bare, and the builder's schema refuses them that way.
 */
export function pinnedCircuits(): CircuitManifest {
  return Object.fromEntries(
    Object.entries(DEFAULT_CIRCUIT_MANIFEST).map(([name, files]) => [
      name,
      Object.fromEntries(Object.entries(files).map(([key, value]) => [key, key.endsWith('Sha256') && !value.startsWith('0x') ? `0x${value}` : value])),
    ]),
  ) as CircuitManifest;
}

/** Options for {@link createAmnesiaSession}. */
export interface AmnesiaSessionOptions {
  deployment: PoolDeployment;
  services: ServiceEndpoints;
  keys: AccountKeys;
  /** The routed `fetch` every request of this session goes through. */
  fetch: FetchFn;
  circuits: CircuitSource;
  /** Gives the session a signer for deposits and keystore registration. Withdrawals need none. */
  withWallet?: boolean;
  /**
   * `private` (default) keeps the depositor and the withdrawal hash out of every RPC request. `stock` uses
   * the SDK's own RPC client, for measuring what those requests give away.
   */
  rpcClient?: 'private' | 'stock';
  persistentStorage?: PersistentStorageConfig;
  logger?: ILogger;
}

/** A Privacy Pools session whose traffic all runs through one routed `fetch`. */
export interface AmnesiaSession {
  session: PoolSession;
  publicClient: PublicClient;
  walletClient?: WalletClient;
  /** Relays a prepared withdrawal to a one-time address, with its announcement in the same transaction. */
  relayAnnounced: (option: Parameters<PoolSession['relayWithdraw']>[0], announcement: StealthAnnouncement) => ReturnType<PoolSession['relayWithdraw']>;
}

/**
 * The owner's entry in the pool's key registry, computed from the keys instead of read from chain.
 *
 * @param keystore - The registry contract.
 */
export async function ownKeyRecord(keystore: Address, keys: AccountKeys): Promise<OwnKeyRecord> {
  const poseidon = await PoseidonHashService.create();
  return {
    keystore,
    owner: keys.address,
    nullifyingKeyHash: poseidon.hash([keys.privateNullifyingKey]) as Hex,
    viewingKey: keys.viewingPublicKey,
  };
}

/** The SDK requires a RelaySwaps address. Amnesia makes no swaps, so the SDK never calls this one. */
const NO_SWAPS: Address = '0x0000000000000000000000000000000000000001';

/**
 * Builds a Privacy Pools v2 session whose RPC, ASP, relayer and artifact traffic all go through
 * `options.fetch`.
 *
 * The SDK's own transports are replaced through its builder hooks: `withRpcInteractor` for every RPC
 * read and log scan, `withHttpClient` for the ASP, the relayer and circuit downloads, and a viem wallet
 * client on the same `fetch` for broadcasts. Log scans start at the deployment block, so a scan's range
 * is the same for every user and carries no session cursor.
 */
export async function createAmnesiaSession(options: AmnesiaSessionOptions): Promise<AmnesiaSession> {
  const { deployment, services, keys } = options;
  const chain = chainFor(deployment, services.rpcUrl);
  const deploymentBlock = BigInt(deployment.deploymentBlock);
  const logsChunkBlocks = BigInt(services.logsChunkBlocks ?? 5_000);
  const rpcOptions = { rpcUrl: services.rpcUrl, chain, fetch: options.fetch, deploymentBlock, logsChunkBlocks };

  const walletClient = options.withWallet
    ? createWalletClient({
        account: privateKeyToAccount(keys.walletPrivateKey),
        chain,
        transport: http(services.rpcUrl, { fetchFn: withGasHeadroom(options.fetch) as typeof fetch, timeout: 120_000, retryCount: 2 }),
      })
    : undefined;

  const rpcInteractor =
    options.rpcClient === 'stock'
      ? new ViemRPCInteractor({ publicClient: createRoutedPublicClient(rpcOptions), minFromBlock: deploymentBlock, chunkSize: logsChunkBlocks })
      : createRoutedRpcInteractor(rpcOptions, {
          watchAddresses: [
            deployment.poolAddress,
            deployment.entrypointAddress,
            deployment.keystoreAddress,
            deployment.aspRegistryAddress,
            deployment.privacyPoolRelayAddress,
            ...(deployment.testDollarAddress ? [deployment.testDollarAddress] : []),
          ],
          ownRecord: options.withWallet ? undefined : await ownKeyRecord(deployment.keystoreAddress, keys),
        });

  const circuitConfig =
    options.circuits.kind === 'directory'
      ? { circuitArtifactsDir: options.circuits.path }
      : { circuitGatewayUrls: options.circuits.urls, circuitManifest: pinnedCircuits() };

  const httpClient = new MixnetHttpClient({ fetch: options.fetch });
  const builder = PoolSessionBuilder.fromConfig({
    chainId: deployment.chainId,
    rpcUrl: services.rpcUrl,
    ownerAddress: keys.address,
    protocolKeys: {
      privateNullifyingKey: keys.privateNullifyingKey,
      privateRevocableKey: keys.privateRevocableKey,
      revocableKeyIndex: '0x0',
      viewingPrivateKey: keys.viewingPrivateKey,
      viewingPublicKey: keys.viewingPublicKey,
    },
    deployment: {
      poolAddress: deployment.poolAddress,
      entrypointAddress: deployment.entrypointAddress,
      keystoreAddress: deployment.keystoreAddress,
      aspRegistryAddress: deployment.aspRegistryAddress,
      relaySwapsAddress: NO_SWAPS,
    },
    deploymentBlock: toHex(deploymentBlock),
    aspUrl: services.aspUrl,
    relayers: [
      {
        name: deployment.network === 'bsc-mainnet' ? '0xbow relayer' : 'Amnesia testnet relayer',
        url: services.relayerUrl,
        address: services.relayerAddress,
        processorAddress: deployment.privacyPoolRelayAddress,
        chainId: deployment.chainId,
        chainType: 'evm',
        status: 'active',
      },
    ],
    ...circuitConfig,
    logger: options.logger,
    persistentStorage: options.persistentStorage,
    walletInteractor: walletClient ? { type: 'viem', walletClient } : undefined,
  } as Parameters<typeof PoolSessionBuilder.fromConfig>[0])
    .withRpcInteractor(rpcInteractor)
    .withHttpClient(httpClient);

  const session = (await builder.create()) as PoolSession;
  return {
    session,
    publicClient: createRoutedPublicClient(rpcOptions),
    walletClient,
    relayAnnounced: (option, announcement) => httpClient.announcing(announcement, () => session.relayWithdraw(option)),
  };
}
