/**
 * Reads the services' own log after an agent was paid on the page, and says which network address named what: the
 * account that deposited, the agent, and the payment. Each should come from an address of its own, because an address
 * that names two of them lets the services join them.
 *
 * Usage: pnpm --filter @amnesia/harness who-named <live-agent.json> <deployment.json> <services.json> <out.json>
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type { FlowKind } from '@amnesia/mixnet';
import { AGENT_REGISTRY, chainFor, parseDeployment, readAgent, type ServiceEndpoints } from '@amnesia/wallet';
import { createPublicClient, http, type Hex } from 'viem';

import type { SentRequests } from './routing-report.js';

/** What the run has to say about itself. */
interface AgentPayment {
  at: string;
  seconds: number;
  agentId: string;
  paymentTx: Hex;
  sources: { deposit: string; payment: string };
  /** What each end sent, by the wallet's own record. */
  sent?: Pick<SentRequests, 'end' | 'kind' | 'calls'>[];
}

/** One line of the services' public log. */
export type LoggedRequest = { source: string; viaMixnet: boolean } & Record<string, unknown>;

/** Requests from one address that named one of the three things. */
export interface Naming {
  source: string;
  /** What the page calls this address: an end of the payment, or the agent's own tunnel. */
  tunnel: 'deposit' | 'payment' | "agent's own";
  requests: number;
  viaMixnet: number;
  depositor: number;
  agent: number;
  payment: number;
  /** An earlier tunnel of this end, which stopped answering and was replaced during the run. */
  replaced?: true;
}

/** The services' log of one agent payment, as `who-named` saves it. */
export interface NamedRun {
  at: string;
  agentId: string;
  agentWallet: string;
  paidTo: string[];
  rows: Naming[];
}

/** The service that logs a kind of request. The echo and the log's own read-back are not logged, and the gas sponsor is somebody else's. */
export function loggedBy(kind: FlowKind): 'rpc' | 'asp' | 'relayer' | 'faucet' | undefined {
  const service = kind.split('.')[0];
  return service === 'rpc' || service === 'asp' || service === 'relayer' || service === 'faucet' ? service : undefined;
}

const TUNNEL_OF = { deposit: 'deposit', payment: 'payment', agent: "agent's own" } as const;

/**
 * Finds the tunnels an end had before the one it finished on. A Nym exit can stop answering halfway, and the page then
 * opens another tunnel, so what the end sent before sits in the log under another address.
 *
 * @param sent - The wallet's own record: how many calls of each kind every end sent.
 * @param log - The services' log of the run's minutes.
 * @param rows - The addresses already told apart.
 * @returns For each address found, the tunnel it belongs to: its requests have to be, service by service, exactly the ones
 * that are missing from that end.
 */
export function replacedTunnels(
  sent: readonly Pick<SentRequests, 'end' | 'kind' | 'calls'>[],
  log: readonly LoggedRequest[],
  rows: readonly Pick<Naming, 'source' | 'tunnel'>[],
): Map<string, Naming['tunnel']> {
  const clean = (source: string): string => source.replace(/^src-/, '');
  const counts = (list: readonly (string | undefined)[]): string =>
    ['rpc', 'asp', 'relayer', 'faucet'].map((service) => list.filter((s) => s === service).length).join(' ');
  const loggedFrom = (sources: readonly string[]): string[] => log.filter((e) => sources.includes(clean(e.source))).map((e) => String(e.provider));
  const known = rows.map((r) => r.source);
  const others = [...new Set(log.map((e) => clean(e.source)))].filter((source) => !known.includes(source));
  const found = new Map<string, Naming['tunnel']>();
  for (const end of ['deposit', 'payment', 'agent'] as const) {
    const tunnel = TUNNEL_OF[end];
    const all = counts(sent.filter((s) => s.end === end).flatMap((s) => Array<string | undefined>(s.calls).fill(loggedBy(s.kind))));
    const own = rows.filter((r) => r.tunnel === tunnel).map((r) => r.source);
    if (own.length === 0 || counts(loggedFrom(own)) === all) continue;
    const match = others.find((other) => !found.has(other) && counts(loggedFrom([...own, other])) === all);
    if (match) found.set(match, tunnel);
  }
  return found;
}

const PUBLIC_NODE = 'https://bsc-testnet-dataseed.bnbchain.org';

/** An agent's number as the gateway logs it: a word of calldata that could be an address. */
export const numberAsWord = (agentId: string): string => `0x${BigInt(agentId).toString(16).padStart(40, '0')}`;

const bare = (hex: string): string => hex.toLowerCase().replace(/^0x/, '');

/**
 * Counts, per source address, the requests that name the depositor, the agent and the payment.
 *
 * @param names - What names each of them, as it can appear in a request.
 * @returns One row per address that named at least one of them, and one for each end either way.
 */
export function whoNamed(
  log: readonly LoggedRequest[],
  sources: { deposit: string; payment: string },
  names: { depositor: readonly string[]; agent: readonly string[]; payment: readonly string[] },
): Naming[] {
  const rows = new Map<string, Naming>();
  const clean = (source: string): string => source.replace(/^src-/, '');
  for (const event of log) {
    const source = clean(event.source);
    const text = JSON.stringify({ ...event, source: undefined }).toLowerCase();
    const says = (list: readonly string[]): number => (list.some((name) => text.includes(bare(name))) ? 1 : 0);
    const named = { depositor: says(names.depositor), agent: says(names.agent), payment: says(names.payment) };
    const tunnel = source === clean(sources.deposit) ? 'deposit' : source === clean(sources.payment) ? 'payment' : "agent's own";
    if (tunnel === "agent's own" && named.depositor + named.agent + named.payment === 0 && !rows.has(source)) continue;
    const row = rows.get(source) ?? { source, tunnel, requests: 0, viaMixnet: 0, depositor: 0, agent: 0, payment: 0 };
    row.requests += 1;
    row.viaMixnet += event.viaMixnet ? 1 : 0;
    row.depositor += named.depositor;
    row.agent += named.agent;
    row.payment += named.payment;
    rows.set(source, row);
  }
  return [...rows.values()].sort((a, b) => a.tunnel.localeCompare(b.tunnel));
}

async function main(): Promise<void> {
  const [runPath, deploymentPath, servicesPath, out] = process.argv.slice(2).filter((a) => a !== '--');
  if (!runPath || !deploymentPath || !servicesPath || !out) {
    throw new Error('usage: who-named <live-agent.json> <deployment.json> <services.json> <out.json>');
  }
  const at = (path: string): string => resolve(process.env.INIT_CWD ?? process.cwd(), path);
  const read = (path: string): unknown => JSON.parse(readFileSync(at(path), 'utf8'));
  const run = read(runPath) as AgentPayment;
  const deployment = parseDeployment(read(deploymentPath));
  const services = read(servicesPath) as ServiceEndpoints;
  // Read from a public node: asking the gateway would add this script to the log it is about to read.
  const client = createPublicClient({ chain: chainFor(deployment, PUBLIC_NODE), transport: http(PUBLIC_NODE) });

  const agent = await readAgent(client as never, AGENT_REGISTRY[deployment.chainId]!, run.agentId);
  const receipt = await client.getTransactionReceipt({ hash: run.paymentTx });
  // The relay pays the recipient in the payment's own logs: the last account its transfers of the test dollar name.
  const transfers = receipt.logs.filter((l) => l.address.toLowerCase() === deployment.testDollarAddress?.toLowerCase());
  const paidTo = transfers
    .map((l) => `0x${l.topics[2]!.slice(26)}`)
    .filter((a) => ![deployment.privacyPoolRelayAddress, services.relayerAddress].some((known) => known.toLowerCase() === a));
  // The run's own minutes: whoever looks the agent or the payment up afterwards is not part of it.
  const since = Date.parse(run.at);
  const until = since + (run.seconds + 5) * 1_000;
  const logged: LoggedRequest[] = [];
  const ends = ['deposit', 'payment'] as const;
  const fetchLog = async (query: string): Promise<LoggedRequest[]> =>
    (
      (await (await fetch(new URL(`./provider/events?since=${since}${query}`, services.echoUrl))).json()) as { events: (LoggedRequest & { t: number })[] }
    ).events.filter((e) => e.t <= until);
  for (const end of ends) logged.push(...(await fetchLog(`&source=src-${run.sources[end]}`)));
  const own = new Set(ends.map((end) => `src-${run.sources[end]}`));
  logged.push(...(await fetchLog('')).filter((event) => !own.has(event.source)));

  const depositor = logged.find((e) => e.source === `src-${run.sources.deposit}` && typeof e.sender === 'string')?.sender as string;
  const names = { depositor: [depositor], agent: [agent.wallet, numberAsWord(run.agentId)], payment: [run.paymentTx, ...paidTo] };
  const rows = whoNamed(logged, run.sources, names);
  for (const [source, tunnel] of replacedTunnels(run.sent ?? [], logged, rows)) {
    const [row] = whoNamed(
      logged.filter((e) => e.source === `src-${source}`),
      { deposit: source, payment: '' },
      names,
    ).filter((r) => r.source === source);
    if (row) rows.push({ ...row, tunnel, replaced: true });
  }
  const result: NamedRun = {
    at: run.at,
    agentId: run.agentId,
    agentWallet: agent.wallet,
    paidTo,
    rows,
  };
  writeFileSync(at(out), `${JSON.stringify(result, null, 2)}\n`);
  console.table(result.rows);
  if (result.rows.some((row) => [row.depositor, row.agent, row.payment].filter((n) => n > 0).length > 1)) {
    throw new Error('one address named two of them');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
