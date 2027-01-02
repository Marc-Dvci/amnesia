/**
 * Registers a test agent in BNB Chain's ERC-8004 registry on BSC testnet, with a stealth meta-address in its record,
 * through a mixnet tunnel and from an account that holds no BNB: MegaFuel, BNB Chain's gas sponsor, pays. Then it does,
 * over the plain network and over Nym, what a wallet does to pay that agent and what the agent does to find the money,
 * and times every request. Last it looks an agent up in the registry of BNB Chain mainnet, over Nym. No money moves.
 *
 * Usage: pnpm --filter @amnesia/harness agent <deployment.json> <services.json> <out.json> [keys.json]
 *
 * With `keys.json` the agent's keys are kept there (created when missing); otherwise they are thrown away.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  FlowRecorder,
  clearnetTransport,
  createRoutedFetch,
  createRoutedPublicClient,
  openMixnetTunnel,
  type FlowRecord,
  type Transport,
} from '@amnesia/mixnet';
import {
  AGENT_REGISTRY,
  ANNOUNCEMENT,
  ERC5564_ANNOUNCER,
  chainFor,
  createAgentKeys,
  findPayments,
  metaAddressOf,
  parseDeployment,
  readAgent,
  registerAgent,
  registrationCall,
  registrationUri,
  type AgentKeys,
  type AgentRecord,
  type ServiceEndpoints,
} from '@amnesia/wallet';
import { toHex, type Hex } from 'viem';
import { bsc } from 'viem/chains';

import { endpointsOf } from './payment.js';

/** What the registry says about the test agent, in its own name. */
export const TEST_AGENT = { name: 'Test print shop', description: 'A test supplier for Amnesia, paid at one-time addresses.' } as const;

/** Times each request is made on each route. */
const ROUNDS = 5;
/** Blocks of announcements the agent looks through, as in the page. */
const ANNOUNCED_BLOCKS = 5_000n;

/** BNB Chain mainnet, where the same registry holds the agents that are in use. */
const MAINNET_RPC = 'https://bsc-rpc.publicnode.com';
const MAINNET_AGENT = '1';

/** One finished run, as the routing report reads it. */
export interface AgentRun {
  at: string;
  registry: Hex;
  agentId: string;
  txHash: Hex;
  /** The gas price of the registration: zero, because the sponsor paid. */
  gasPriceWei: string;
  gasUsed: string;
  record: AgentRecord;
  /** Whether the echo service saw the registration's tunnel come out at a listed Nym exit. */
  viaMixnet: boolean;
  passes: { route: 'clearnet' | 'mixnet'; records: FlowRecord[] }[];
  /** An agent of the mainnet registry, read over the same tunnel. */
  mainnet?: { registry: Hex; record: AgentRecord; records: FlowRecord[] };
}

async function main(): Promise<void> {
  const [deploymentPath, servicesPath, out, keysPath] = process.argv.slice(2).filter((a) => a !== '--');
  if (!deploymentPath || !servicesPath || !out) throw new Error('usage: agent <deployment.json> <services.json> <out.json> [keys.json]');
  const cwd = process.env.INIT_CWD ?? process.cwd();
  const read = (path: string): unknown => JSON.parse(readFileSync(resolve(cwd, path), 'utf8'));
  const deployment = parseDeployment(read(deploymentPath));
  const services = read(servicesPath) as ServiceEndpoints;
  const registry = AGENT_REGISTRY[deployment.chainId];
  const { paymasterUrl } = services;
  if (!registry || !paymasterUrl) throw new Error('this deployment has no agent registry or gas sponsor');

  const keysFile = keysPath && resolve(cwd, keysPath);
  const keys: AgentKeys = keysFile && existsSync(keysFile) ? (read(keysFile) as AgentKeys) : createAgentKeys();
  if (keysFile) writeFileSync(keysFile, `${JSON.stringify(keys, null, 2)}\n`, { mode: 0o600 });

  const startedAt = Date.now();
  const chain = chainFor(deployment, services.rpcUrl);
  const endpoints = { ...endpointsOf(services), agentRegistries: [registry] };
  const over = (transport: Transport, recorder: FlowRecorder) => {
    const fetch = createRoutedFetch({ transport, recorder, endpoints, side: 'shared', retries: 2 });
    return { fetch, client: createRoutedPublicClient({ rpcUrl: services.rpcUrl, chain, fetch, deploymentBlock: 0n }) };
  };

  const tunnel = await openMixnetTunnel({ clientId: `amnesia-agent-${process.pid}-${startedAt}` });
  const registering = new FlowRecorder();
  const nym = over(tunnel.transport, registering);
  const echo = (await (await nym.fetch(services.echoUrl!)).json()) as { viaMixnet: boolean };
  const { agentId, txHash } = await registerAgent({ keys, ...TEST_AGENT, registry, chain, rpcUrl: services.rpcUrl, paymasterUrl, fetch: nym.fetch });
  console.log(`agent ${agentId} registered in ${txHash}`);
  const receipt = await nym.client.getTransactionReceipt({ hash: txHash });
  const record = await readAgent(nym.client, registry, agentId);

  const data = registrationCall(registrationUri(TEST_AGENT.name, TEST_AGENT.description), metaAddressOf(keys));
  const question = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'pm_isSponsorable',
    params: [{ from: createAgentKeys().address, to: registry, value: '0x0', data, gas: toHex(400_000) }],
  });
  const passes: AgentRun['passes'] = [];
  for (const transport of [clearnetTransport, tunnel.transport]) {
    const recorder = new FlowRecorder();
    const { fetch, client } = over(transport, recorder);
    for (let round = 0; round < ROUNDS; round++) {
      // The wallet looks the agent up; the sponsor is asked about a registration; the agent looks for its payments.
      await readAgent(client, registry, agentId);
      await fetch(paymasterUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: question });
      const head = await client.getBlockNumber();
      const logs = await client.getLogs({
        address: ERC5564_ANNOUNCER,
        event: ANNOUNCEMENT,
        args: { caller: deployment.privacyPoolRelayAddress },
        fromBlock: head - ANNOUNCED_BLOCKS,
        toBlock: 'latest',
      });
      findPayments(logs, keys, deployment.privacyPoolRelayAddress);
    }
    passes.push({ route: transport.route, records: recorder.all() });
  }
  const abroad = new FlowRecorder();
  const mainnetRegistry = AGENT_REGISTRY[bsc.id]!;
  const mainnetFetch = createRoutedFetch({
    transport: tunnel.transport,
    recorder: abroad,
    endpoints: { ...endpoints, rpc: [MAINNET_RPC], agentRegistries: [mainnetRegistry] },
    side: 'shared',
    retries: 2,
  });
  const mainnetClient = createRoutedPublicClient({ rpcUrl: MAINNET_RPC, chain: bsc, fetch: mainnetFetch, deploymentBlock: 0n });
  const mainnet = { registry: mainnetRegistry, record: await readAgent(mainnetClient, mainnetRegistry, MAINNET_AGENT), records: abroad.all() };

  const result: AgentRun = {
    at: new Date(startedAt).toISOString(),
    registry,
    agentId,
    txHash,
    gasPriceWei: receipt.effectiveGasPrice.toString(),
    gasUsed: receipt.gasUsed.toString(),
    record,
    viaMixnet: echo.viaMixnet,
    passes,
    mainnet,
  };
  writeFileSync(resolve(cwd, out), `${JSON.stringify(result, null, 2)}\n`);
  for (const pass of passes) {
    const failed = pass.records.filter((r) => !r.ok).length;
    console.log(`${pass.route}: ${pass.records.length} requests, ${failed} failed`);
  }
  process.exit(0);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
