import { fork } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { FlowRecorder, clearnetTransport, openMixnetTunnel, type FlowRecord, type FlowSummary } from '@amnesia/mixnet';
import { createAccountKeys, parseDeployment, type AccountKeys, type ServiceEndpoints } from '@amnesia/wallet';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

import { monorepoDir } from './env.js';
import { runDepositEnd, runPayEnd, type Connection, type DepositOutcome, type PayOutcome, type PaymentContext } from './payment.js';

/**
 * How a session reaches the network.
 *
 * - `direct`: both ends on the plain network, as a wallet works today.
 * - `one-tunnel`: both ends through one mixnet tunnel, so through one exit.
 * - `two-tunnels`: each end in its own process with its own mixnet tunnel.
 * - `amnesia`: two tunnels, and a paying end that never names the depositor.
 *
 * The first three use the SDK's RPC client as shipped, so each step shows what one layer adds.
 */
export type NetworkSetup = 'direct' | 'one-tunnel' | 'two-tunnels' | 'amnesia';

/** The four setups, in the order reports list them. */
export const NETWORK_SETUPS: readonly NetworkSetup[] = ['direct', 'one-tunnel', 'two-tunnels', 'amnesia'];

/** One finished payment, with no address of the machine that made it. */
export interface SessionResult {
  setup: NetworkSetup;
  startedAt: number;
  finishedAt: number;
  deposit: DepositOutcome;
  pay: PayOutcome;
  /** Tunnel setup times, one per tunnel opened. */
  tunnelSetupMs: number[];
  flows: FlowSummary[];
  records: FlowRecord[];
}

/** Options for {@link runSession}. */
export interface SessionOptions {
  deploymentPath: string;
  servicesPath: string;
  setup: NetworkSetup;
  depositDollars: string;
  payDollars: string;
  /** Wait between the two ends, in milliseconds. */
  gapMs?: number;
  log?: (line: string) => void;
}

type End = 'deposit' | 'pay';
interface EndRequest {
  deploymentPath: string;
  servicesPath: string;
  end: End;
  keys: AccountKeys;
  amount: string;
  recipient: `0x${string}`;
  rpcClient: 'private' | 'stock';
}
interface EndReply {
  outcome?: DepositOutcome | PayOutcome;
  records?: FlowRecord[];
  setupMs?: number;
  error?: string;
  line?: string;
}

function contextOf(deploymentPath: string, servicesPath: string, rpcClient: 'private' | 'stock', log?: (line: string) => void): PaymentContext {
  return {
    deployment: parseDeployment(JSON.parse(readFileSync(deploymentPath, 'utf8'))),
    services: JSON.parse(readFileSync(servicesPath, 'utf8')) as ServiceEndpoints,
    circuits: { kind: 'directory', path: process.env.CIRCUITS_DIR ?? join(monorepoDir(), 'packages', 'circuits', 'build') },
    rpcClient,
    log,
  };
}

/** Runs one end in a child process that opens its own mixnet tunnel. */
function runEndInOwnTunnel(request: EndRequest, log?: (line: string) => void): Promise<Required<Pick<EndReply, 'outcome' | 'records' | 'setupMs'>>> {
  return new Promise((resolve, reject) => {
    const child = fork(fileURLToPath(new URL('./end-process.ts', import.meta.url)), [], { execArgv: process.execArgv });
    let settled = false;
    child.on('message', (message: EndReply) => {
      if (message.line) {
        log?.(message.line);
        return;
      }
      settled = true;
      child.kill();
      if (message.error || !message.outcome) reject(new Error(message.error ?? 'no outcome'));
      else resolve({ outcome: message.outcome, records: message.records ?? [], setupMs: message.setupMs ?? 0 });
    });
    child.on('exit', (code) => {
      if (!settled) reject(new Error(`${request.end} process exited with ${code}`));
    });
    child.send(request);
  });
}

/** Child-process side of {@link runEndInOwnTunnel}. */
export async function serveEnd(request: EndRequest, reply: (message: EndReply) => void): Promise<void> {
  try {
    const recorder = new FlowRecorder();
    const tunnel = await openMixnetTunnel({ clientId: `amnesia-${request.end}-${process.pid}-${Date.now()}` });
    const connection: Connection = { transport: tunnel.transport, recorder };
    const ctx = contextOf(request.deploymentPath, request.servicesPath, request.rpcClient, (line) => reply({ line }));
    const outcome =
      request.end === 'deposit'
        ? await runDepositEnd(ctx, request.keys, connection, request.amount)
        : await runPayEnd(ctx, request.keys, connection, request.recipient, request.amount);
    reply({ outcome, records: recorder.all(), setupMs: tunnel.setupMs });
  } catch (error) {
    reply({ error: error instanceof Error ? (error.stack ?? error.message) : String(error) });
  }
}

/**
 * Runs one private payment end to end: paid by the faucet, deposited, approved, then paid out to a fresh
 * address.
 *
 * @returns The two transactions, what the echo service saw at each end, and every request sent.
 */
export async function runSession(options: SessionOptions): Promise<SessionResult> {
  const { deploymentPath, servicesPath, setup, log } = options;
  const startedAt = Date.now();
  const keys = createAccountKeys();
  const recipient = privateKeyToAccount(generatePrivateKey()).address;
  const gap = (): Promise<void> => new Promise((r) => setTimeout(r, options.gapMs ?? 0));
  const tunnelSetupMs: number[] = [];
  let deposit: DepositOutcome;
  let pay: PayOutcome;
  const recorder = new FlowRecorder();

  if (setup === 'two-tunnels' || setup === 'amnesia') {
    const base = { deploymentPath, servicesPath, keys, recipient, rpcClient: setup === 'amnesia' ? ('private' as const) : ('stock' as const) };
    const first = await runEndInOwnTunnel({ ...base, end: 'deposit', amount: options.depositDollars }, log);
    await gap();
    const second = await runEndInOwnTunnel({ ...base, end: 'pay', amount: options.payDollars }, log);
    deposit = first.outcome as DepositOutcome;
    pay = second.outcome as PayOutcome;
    tunnelSetupMs.push(first.setupMs, second.setupMs);
    for (const record of [...first.records, ...second.records]) recorder.add(record);
  } else {
    const ctx = contextOf(deploymentPath, servicesPath, 'stock', log);
    let connection: Connection = { transport: clearnetTransport, recorder };
    if (setup === 'one-tunnel') {
      const tunnel = await openMixnetTunnel({ clientId: `amnesia-one-${process.pid}-${startedAt}` });
      tunnelSetupMs.push(tunnel.setupMs);
      connection = { transport: tunnel.transport, recorder };
    }
    deposit = await runDepositEnd(ctx, keys, connection, options.depositDollars);
    await gap();
    pay = await runPayEnd(ctx, keys, connection, recipient, options.payDollars);
  }
  return { setup, startedAt, finishedAt: Date.now(), deposit, pay, tunnelSetupMs, flows: recorder.summary(), records: recorder.all() };
}
