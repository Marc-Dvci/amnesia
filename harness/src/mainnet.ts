/**
 * Runs the wallet's own client against Privacy Pools v2 in production on BNB Chain: 0xbow's pool, its ASP and its
 * relayer, over the plain network and then through a new Nym tunnel.
 *
 * It only reads. Two fresh accounts that hold nothing do what a wallet does around a payment: one looks up its
 * balance and its registration and fetches the ASP's key, the other scans the whole pool for notes, syncs the
 * association set and asks the relayer for its fee. Nothing is signed and nothing is sent to the chain.
 *
 * It also keeps when each deposit entered the pool, to measure how many others arrive after one while its owner
 * waits to pay.
 *
 * Usage: pnpm --filter @amnesia/harness mainnet <deployment.json> <services.json> [out.json]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { AddressSchema, RelayerInteractor } from '@0xbow/privacy-pools-v2-sdk';
import {
  FIRST_ANSWER_MS,
  FlowRecorder,
  MixnetHttpClient,
  clearnetTransport,
  createRoutedFetch,
  createRoutedPublicClient,
  openMixnetTunnel,
  within,
  type FetchFn,
  type FlowRecord,
  type Transport,
} from '@amnesia/mixnet';
import { NATIVE_ASSET, chainFor, createAccountKeys, createAmnesiaSession, parseDeployment, type PoolDeployment, type ServiceEndpoints } from '@amnesia/wallet';
import { parseAbi, parseEther, toHex, type Address, type Hex } from 'viem';

import { endpointsOf, silent } from './payment.js';

const KEYSTORE = parseAbi(['function nullifyingKeys(address) view returns (uint256)']);
/** What the fee quote asks to withdraw. The relayer prices it; nothing is withdrawn. */
const QUOTED = parseEther('0.02');

/** One pass over one route. */
export interface MainnetPass {
  route: Transport['route'];
  /** Whether the echo service saw a listed Nym exit. The address itself is not kept. */
  viaMixnet: boolean;
  tunnelSetupMs: number | null;
  /** The relayer's fee for {@link QUOTED}, in wei. */
  relayerFeeWei: string;
  records: FlowRecord[];
}

/** When a deposit entered the pool, and in which asset. */
export interface PoolDeposit {
  at: number;
  asset: string;
}

/** What one run saves. */
export interface MainnetRun {
  at: string;
  chainId: number;
  snapshotBlock: string;
  passes: MainnetPass[];
  deposits: PoolDeposit[];
}

/** How many deposits came in the time after a deposit, over every deposit old enough to tell. */
export interface Crowd {
  hours: number;
  /** Deposits whose whole wait has passed. */
  measured: number;
  /** Median number of later deposits, whatever the asset. */
  median: number;
  /** Median number of later deposits in the same asset. */
  medianSameAsset: number;
  /** Share of deposits that nobody followed in that time. */
  alone: number;
}

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length / 2) - 1] ?? 0;
};

/**
 * Counts, for each deposit, the others that entered the pool in the `hours` after it.
 *
 * @param now - Deposits younger than the wait are left out: their time has not passed yet.
 */
export function crowdAfter(deposits: readonly PoolDeposit[], hours: number, now: number): Crowd {
  const wait = hours * 3_600_000;
  const old = deposits.filter((d) => d.at + wait <= now);
  const followers = old.map((d) => deposits.filter((other) => other !== d && other.at > d.at && other.at <= d.at + wait));
  return {
    hours,
    measured: old.length,
    median: median(followers.map((f) => f.length)),
    medianSameAsset: median(followers.map((f, i) => f.filter((other) => other.asset === old[i]!.asset).length)),
    alone: old.length === 0 ? 0 : followers.filter((f) => f.length === 0).length / old.length,
  };
}

/**
 * How long it takes, at the median, for `count` more deposits in the same asset to follow a deposit. A payment
 * shows its asset on chain, so only those can hide it.
 *
 * @returns Hours. `Infinity` when fewer than half of the deposits were ever followed by that many.
 */
export function hoursUntilFollowed(deposits: readonly PoolDeposit[], count: number): number {
  const sorted = [...deposits].sort((a, b) => a.at - b.at);
  return median(
    sorted.map((d, i) => {
      const nth = sorted.slice(i + 1).filter((other) => other.asset === d.asset)[count - 1];
      return nth ? (nth.at - d.at) / 3_600_000 : Infinity;
    }),
  );
}

/** Does once, over one transport, every read a wallet makes around a payment. */
export async function readProduction(
  deployment: PoolDeployment,
  services: ServiceEndpoints,
  transport: Transport,
  circuits: string,
): Promise<Omit<MainnetPass, 'tunnelSetupMs'>> {
  const recorder = new FlowRecorder();
  recorder.subscribe((r) => {
    if (!r.ok) console.error(`${r.route} ${r.kind} ${r.path} failed after ${r.durationMs} ms: ${r.error ?? `HTTP ${r.status}`}`);
  });
  const endpoints = endpointsOf(services);
  const depositor = createAccountKeys();
  const payer = createAccountKeys();
  const recipient = createAccountKeys().address as Address;

  const near = createRoutedFetch({ transport, recorder, endpoints, side: 'deposit', retries: 2 });
  const far = createRoutedFetch({ transport, recorder, endpoints, side: 'withdraw', neverName: [payer.address], retries: 2 });
  const echo = far(services.echoUrl!).then((response) => response.json() as Promise<{ viaMixnet: boolean }>);
  const { viaMixnet } = await within(echo, FIRST_ANSWER_MS, 'the echo service');

  const reader = createRoutedPublicClient({
    rpcUrl: services.rpcUrl,
    chain: chainFor(deployment, services.rpcUrl),
    fetch: near,
    deploymentBlock: BigInt(deployment.deploymentBlock),
  });
  await reader.getBalance({ address: depositor.address });
  await reader.readContract({ address: deployment.keystoreAddress, abi: KEYSTORE, functionName: 'nullifyingKeys', args: [depositor.address] });
  await new MixnetHttpClient({ fetch: near }).get(`${services.aspUrl}/public-key`);

  const { session } = await createAmnesiaSession({
    deployment,
    services,
    keys: payer,
    fetch: far,
    circuits: { kind: 'directory', path: circuits },
    logger: silent,
  });
  // Scans the pool from its first block: note events and pool history from the ASP, the newest blocks and the
  // tree's root from the RPC. The public RPC keeps no logs from September, refuses those first, and the SDK
  // then reads them from the ASP.
  await session.discoverNotes({ fromBlock: toHex(BigInt(deployment.deploymentBlock)) });

  const relayer = {
    name: '0xbow relayer',
    url: services.relayerUrl,
    address: services.relayerAddress,
    processorAddress: deployment.privacyPoolRelayAddress,
    chainId: deployment.chainId,
    chainType: 'evm' as const,
    status: 'active' as const,
  };
  const relayers = new RelayerInteractor({ relayers: [relayer], httpClient: new MixnetHttpClient({ fetch: far }), addressSchema: AddressSchema });
  await relayers.getChainDetails(relayer);
  const quote = await relayers.getWithdrawalQuote(relayer, {
    asset: NATIVE_ASSET as Hex,
    commit: true,
    recipient,
    extraGas: false,
    amount: QUOTED.toString(),
    inputs: 1,
    outputs: 1,
  });
  return { route: transport.route, viaMixnet, relayerFeeWei: String(BigInt(quote.feeAmount)), records: recorder.all() };
}

/** The pool's public history from 0xbow's ASP, reduced to when each deposit came and in which asset. */
export async function readDeposits(
  deployment: PoolDeployment,
  services: ServiceEndpoints,
  fetchFn: FetchFn,
): Promise<Pick<MainnetRun, 'snapshotBlock' | 'deposits'>> {
  const url = `${services.aspUrl}/${deployment.chainId}/public/event-snapshot/payload?entrypoint=${deployment.entrypointAddress}`;
  const snapshot = await new MixnetHttpClient({ fetch: fetchFn }).get<{
    snapshotBlockNumber: string;
    deposits: { blockTimestamp: string; asset: string }[];
  }>(url);
  const deposits = snapshot.deposits.map((d) => ({ at: Date.parse(d.blockTimestamp), asset: d.asset.toLowerCase() })).sort((a, b) => a.at - b.at);
  return { snapshotBlock: snapshot.snapshotBlockNumber, deposits };
}

async function main(): Promise<void> {
  const [deploymentPath, servicesPath, out] = process.argv.slice(2).filter((a) => a !== '--');
  if (!deploymentPath || !servicesPath) throw new Error('usage: mainnet <deployment.json> <services.json> [out.json]');
  const cwd = process.env.INIT_CWD ?? process.cwd();
  const deployment = parseDeployment(JSON.parse(readFileSync(resolve(cwd, deploymentPath), 'utf8')));
  const services = JSON.parse(readFileSync(resolve(cwd, servicesPath), 'utf8')) as ServiceEndpoints;
  if (!services.echoUrl) throw new Error('services have no echo URL');

  const plain = await readProduction(deployment, services, clearnetTransport, cwd);
  const tunnel = await openMixnetTunnel({ clientId: `amnesia-mainnet-${process.pid}-${Date.now()}` });
  const mixnet = await readProduction(deployment, services, tunnel.transport, cwd);
  const run: MainnetRun = {
    at: new Date().toISOString(),
    chainId: deployment.chainId,
    ...(await readDeposits(deployment, services, clearnetTransport.fetch)),
    passes: [
      { ...plain, tunnelSetupMs: null },
      { ...mixnet, tunnelSetupMs: tunnel.setupMs },
    ],
  };
  for (const pass of run.passes) {
    const total = pass.records.reduce((sum, r) => sum + r.durationMs, 0);
    console.log(
      `${pass.route}: ${pass.records.length} requests, ${pass.records.filter((r) => !r.ok).length} failed, ${(total / 1000).toFixed(1)} s, Nym exit: ${pass.viaMixnet}`,
    );
  }
  const now = Date.parse(run.at);
  for (const hours of [1, 24, 168]) console.log(JSON.stringify(crowdAfter(run.deposits, hours, now)));
  if (out) writeFileSync(resolve(cwd, out), `${JSON.stringify(run)}\n`);
  process.exit(0);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
