import { defineChain, parseGwei, type Address, type Chain } from 'viem';
import { bsc, bscTestnet } from 'viem/chains';

/** A Privacy Pools v2 deployment Amnesia can talk to. */
export interface PoolDeployment {
  /**
   * `bsc-testnet` for the public deployment, `bsc-mainnet` for 0xbow's production pool on BNB Chain, `local` for a
   * local chain with the testnet's chain id.
   */
  network: 'bsc-testnet' | 'bsc-mainnet' | 'local';
  chainId: number;
  accessRouterAddress: Address;
  keystoreAddress: Address;
  aspRegistryAddress: Address;
  poolAddress: Address;
  entrypointAddress: Address;
  privacyPoolRelayAddress: Address;
  /** BEP-20 test dollar enabled in the pool. */
  testDollarAddress?: Address;
  /** Block the contracts were deployed at. Every log scan starts here. */
  deploymentBlock: number;
}

/** The services a wallet session talks to. */
export interface ServiceEndpoints {
  rpcUrl: string;
  aspUrl: string;
  relayerUrl: string;
  /** Address the relayer signs with; the SDK checks quotes against it. */
  relayerAddress: Address;
  faucetUrl?: string;
  echoUrl?: string;
  /** BNB Chain's gas sponsor (MegaFuel), which pays for an agent's registration. */
  paymasterUrl?: string;
  /** Base URL serving circuit artifacts by content id (browser sessions). */
  artifactsUrl?: string;
  /**
   * Blocks per `eth_getLogs` query. The SDK reads the pool's history one query after another from its first block,
   * so with an RPC that answers pool logs from an index this should be larger than the chain: every scan is then one
   * query, however old the pool is. Omitted, the SDK's usual 5,000, which public nodes accept.
   */
  logsChunkBlocks?: number;
}

/** The pool's native-asset placeholder. */
export const NATIVE_ASSET: Address = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';

/**
 * Tip every Amnesia wallet pays on BSC testnet, which has no base fee. A fixed value saves asking the RPC
 * for one and gives every wallet's transactions the same fee. BNB Chain's own testnet nodes take nothing under
 * 0.1 gwei; some public nodes do, and a cheaper transaction would depend on those alone.
 */
export const BSC_TESTNET_TIP = parseGwei('0.1');

/**
 * The viem chain for a deployment.
 *
 * @param deployment - The deployment.
 * @param rpcUrl - The RPC the session uses (a local chain has no public RPC).
 */
export function chainFor(deployment: PoolDeployment, rpcUrl: string): Chain {
  if (deployment.network === 'bsc-testnet') {
    return { ...bscTestnet, rpcUrls: { default: { http: [rpcUrl] } }, fees: { maxPriorityFeePerGas: BSC_TESTNET_TIP } };
  }
  if (deployment.network === 'bsc-mainnet') return { ...bsc, rpcUrls: { default: { http: [rpcUrl] } } };
  return defineChain({
    id: deployment.chainId,
    name: 'BNB Smart Chain Testnet (local)',
    nativeCurrency: { name: 'BNB', symbol: 'tBNB', decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
}

/**
 * Checks a deployment record read from disk or the network.
 *
 * @throws {Error} When a field is missing or malformed.
 */
export function parseDeployment(raw: unknown): PoolDeployment {
  if (raw === null || typeof raw !== 'object') throw new Error('deployment must be an object');
  const r = raw as Record<string, unknown>;
  const address = (key: string): Address => {
    const v = r[key];
    if (typeof v !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(v)) throw new Error(`deployment.${key} must be an address`);
    return v as Address;
  };
  const network = r.network;
  if (network !== 'bsc-testnet' && network !== 'bsc-mainnet' && network !== 'local') {
    throw new Error('deployment.network must be bsc-testnet, bsc-mainnet or local');
  }
  const chainId = Number(r.chainId);
  const deploymentBlock = Number(r.deploymentBlock);
  if (!Number.isInteger(chainId) || chainId <= 0) throw new Error('deployment.chainId must be a positive integer');
  if (!Number.isInteger(deploymentBlock) || deploymentBlock < 0) throw new Error('deployment.deploymentBlock must be a block number');
  return {
    network,
    chainId,
    accessRouterAddress: address('accessRouterAddress'),
    keystoreAddress: address('keystoreAddress'),
    aspRegistryAddress: address('aspRegistryAddress'),
    poolAddress: address('poolAddress'),
    entrypointAddress: address('entrypointAddress'),
    privacyPoolRelayAddress: address('privacyPoolRelayAddress'),
    ...(r.testDollarAddress === undefined ? {} : { testDollarAddress: address('testDollarAddress') }),
    deploymentBlock,
  };
}
