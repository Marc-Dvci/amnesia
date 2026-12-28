import { readFileSync } from 'node:fs';

import type { Address, Hex } from 'viem';

/** Contract addresses of the Privacy Pools v2 deployment the gateway serves. */
export interface GatewayDeployment {
  chainId: number;
  poolAddress: Address;
  entrypointAddress: Address;
  keystoreAddress: Address;
  aspRegistryAddress: Address;
  privacyPoolRelayAddress: Address;
  testDollarAddress?: Address;
  deploymentBlock: number;
}

/** Everything the gateway reads from its environment. */
export interface GatewayConfig {
  port: number;
  /** Upstream JSON-RPC the gateway forwards wallet requests and its own transactions to. */
  upstreamRpc: string;
  /** Every node a signed transaction is sent to, the upstream first. */
  broadcastRpcs: string[];
  /** Port, on this machine only, where the relayer finds the chain: its transactions go to every node too. */
  nodePort: number;
  /** JSON-RPC the indexer reads pool history from. Needs logs back to the deployment block. */
  indexRpc: string;
  /** Where the indexer saves its state between instances: `gs://bucket/object` or a file path. */
  indexCheckpoint?: string;
  deployment: GatewayDeployment;
  /** Holds POSTMAN_ROLE on the ASP registry; publishes association-set roots. */
  postmanKey: Hex;
  /** x25519 key deposits encrypt their label to. Stable across restarts so old deposits stay readable. */
  aspPrivateKey: Hex;
  /** Funds fresh wallets; omitted, the faucet is off. */
  faucetKey?: Hex;
  faucetDripWei: bigint;
  /** Test dollars minted with each drip, in base units. */
  faucetDollars: bigint;
  faucetDailyLimit: number;
  /** Seconds a deposit waits before the ASP approves it. */
  approvalDelaySec: number;
  /** Base URL of the relayer process. */
  relayerUpstream: string;
  /** Secret that turns source addresses into public tags. */
  logSecret: string;
  /** Append raw provider events to this JSONL file (measurement runs only). */
  rawLogPath?: string;
  /** How long the public provider view keeps events. */
  publicRetentionMs: number;
  /** Blocks per log query against the upstream. */
  logsChunk: bigint;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`missing ${name}`);
  return value;
}

function hexKey(env: NodeJS.ProcessEnv, name: string): Hex {
  const value = required(env, name);
  if (!/^0x[0-9a-fA-F]{64}$/.test(value)) throw new Error(`${name} must be a 32-byte hex key`);
  return value as Hex;
}

/**
 * Reads the configuration from the environment.
 *
 * `DEPLOYMENT_JSON` holds the deployment record inline; `DEPLOYMENT_FILE` points at one.
 *
 * @throws {Error} When a required variable is missing or malformed.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const deploymentText = env.DEPLOYMENT_JSON ?? (env.DEPLOYMENT_FILE ? readFileSync(env.DEPLOYMENT_FILE, 'utf8') : undefined);
  if (!deploymentText) throw new Error('missing DEPLOYMENT_JSON or DEPLOYMENT_FILE');
  const raw = JSON.parse(deploymentText) as GatewayDeployment;
  return {
    port: Number(env.PORT ?? 8080),
    upstreamRpc: required(env, 'UPSTREAM_RPC'),
    broadcastRpcs: [...new Set([required(env, 'UPSTREAM_RPC'), ...(env.BROADCAST_RPCS ?? '').split(',').map((url) => url.trim())])].filter(Boolean),
    nodePort: Number(env.NODE_PORT ?? 3100),
    indexRpc: env.INDEX_RPC || required(env, 'UPSTREAM_RPC'),
    indexCheckpoint: env.INDEX_CHECKPOINT || undefined,
    deployment: { ...raw, deploymentBlock: Number(raw.deploymentBlock) },
    postmanKey: hexKey(env, 'POSTMAN_KEY'),
    aspPrivateKey: hexKey(env, 'ASP_PRIVATE_KEY'),
    faucetKey: env.FAUCET_KEY ? hexKey(env, 'FAUCET_KEY') : undefined,
    faucetDripWei: BigInt(env.FAUCET_DRIP_WEI ?? '800000000000000'),
    faucetDollars: BigInt(env.FAUCET_DOLLARS ?? '1250') * 10n ** 18n,
    faucetDailyLimit: Number(env.FAUCET_DAILY_LIMIT ?? 200),
    approvalDelaySec: Number(env.APPROVAL_DELAY_SEC ?? 30),
    relayerUpstream: env.RELAYER_UPSTREAM ?? 'http://127.0.0.1:3000',
    logSecret: required(env, 'LOG_SECRET'),
    rawLogPath: env.RAW_LOG_PATH || undefined,
    publicRetentionMs: Number(env.PUBLIC_RETENTION_MS ?? 6 * 3600_000),
    logsChunk: BigInt(env.LOGS_CHUNK ?? 9_000),
  };
}
