/**
 * Picks three experiment payments made in one batch (plain network, two tunnels with the stock SDK, Amnesia)
 * and reduces each to what the page's first screen draws.
 *
 * Usage: pnpm --filter @amnesia/harness recorded <experiment-dir> <out.json>
 *   Reads <dir>/events.jsonl, <dir>/chain.json and <dir>/sessions/<batch>-session-<n>-<setup>.json.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { linkWithdrawals, type WithdrawalLink } from '@amnesia/linker';
import type { FlowKind } from '@amnesia/mixnet';

import { readEvents, type ChainView } from './collect.js';
import type { NetworkSetup, SessionResult } from './session.js';

/** The setups the first screen compares, in its order. */
export const SHOWN: readonly NetworkSetup[] = ['direct', 'two-tunnels', 'amnesia'];

type Service = 'rpc' | 'asp' | 'relayer' | 'faucet';

/** One payment as the first screen draws it. */
export interface RecordedPayment {
  setup: NetworkSetup;
  depositTx: string;
  paymentTx: string;
  depositSource: string;
  paymentSource: string;
  viaMixnet: boolean;
  /** Requests that reached each service, per end. */
  deposit: Partial<Record<Service, number>>;
  payment: Partial<Record<Service, number>>;
  /** Paying-end requests that named the account that deposited. */
  namesDepositor: number;
  /** Deposits the services' logs tie to this payment. */
  candidates: string[];
  /** Deposits made before the payment: what the chain alone leaves open. */
  depositsOpen: number;
  seconds: number;
}

function serviceOf(kind: FlowKind): Service | undefined {
  if (kind.startsWith('rpc.')) return 'rpc';
  if (kind.startsWith('asp.')) return 'asp';
  if (kind.startsWith('relayer.')) return 'relayer';
  return kind === 'faucet' ? 'faucet' : undefined;
}

/** Reduces one session and its link to the first screen's shape. */
export function reduce(session: SessionResult, link: WithdrawalLink | undefined): RecordedPayment {
  const count = (side: 'deposit' | 'withdraw'): Partial<Record<Service, number>> => {
    const out: Partial<Record<Service, number>> = {};
    for (const record of session.records) {
      const service = serviceOf(record.kind);
      // A request that got no answer may never have reached the service.
      if (record.side !== side || !service || record.status === 0) continue;
      out[service] = (out[service] ?? 0) + 1;
    }
    return out;
  };
  const twoSources = session.deposit.echo.tag !== session.pay.echo.tag;
  const evidence = link ? Object.values(link.depositEvidence).flat() : [];
  return {
    setup: session.setup,
    depositTx: session.deposit.depositTx,
    paymentTx: session.pay.withdrawalTx,
    depositSource: session.deposit.echo.tag,
    paymentSource: session.pay.echo.tag,
    viaMixnet: session.pay.echo.viaMixnet,
    deposit: count('deposit'),
    payment: count('withdraw'),
    namesDepositor: twoSources ? evidence.filter((e) => e.vector === 'depositor-read' && e.source === session.pay.echo.tag).length : 0,
    candidates: link?.candidates ?? [],
    depositsOpen: link?.onChainSet ?? 0,
    seconds: Math.round((session.finishedAt - session.startedAt) / 1000),
  };
}

/**
 * The latest batch that holds a finished payment for every setup in {@link SHOWN}.
 *
 * @param files - Session file names, `<batch>-session-<n>-<setup>.json`.
 * @returns One file per shown setup, or undefined when no batch has all three.
 */
export function pickBatch(files: readonly string[]): Record<string, string> | undefined {
  const byBatch = new Map<string, Record<string, string>>();
  for (const file of [...files].sort()) {
    const match = /^(b\d+)-session-\d+-(.+)\.json$/.exec(file);
    if (!match) continue;
    const [, batch, setup] = match as unknown as [string, string, string];
    const row = byBatch.get(batch) ?? {};
    row[setup] ??= file;
    byBatch.set(batch, row);
  }
  const batches = [...byBatch.keys()].sort((a, b) => Number(b.slice(1)) - Number(a.slice(1)));
  for (const batch of batches) {
    const row = byBatch.get(batch)!;
    if (SHOWN.every((s) => row[s])) return Object.fromEntries(SHOWN.map((s) => [s, row[s]!]));
  }
  return undefined;
}

function main(): void {
  const [dirArg, outArg] = process.argv.slice(2).filter((a) => a !== '--');
  if (!dirArg || !outArg) throw new Error('usage: recorded <experiment-dir> <out.json>');
  const cwd = process.env.INIT_CWD ?? process.cwd();
  const dir = resolve(cwd, dirArg);
  const picked = pickBatch(readdirSync(join(dir, 'sessions')));
  if (!picked) throw new Error('no batch has a payment for every shown setup');
  const chain = JSON.parse(readFileSync(join(dir, 'chain.json'), 'utf8')) as ChainView;
  const links = linkWithdrawals(readEvents(join(dir, 'events.jsonl')), chain.deposits, chain.withdrawals);
  const out = SHOWN.map((setup) => {
    const session = JSON.parse(readFileSync(join(dir, 'sessions', picked[setup]!), 'utf8')) as SessionResult;
    return reduce(
      session,
      links.find((l) => l.withdrawalTx.toLowerCase() === session.pay.withdrawalTx.toLowerCase()),
    );
  });
  writeFileSync(resolve(cwd, outArg), `${JSON.stringify(out, null, 2)}\n`);
  for (const r of out)
    console.log(`${r.setup}: ${picked[r.setup]} tied to ${r.candidates.length} of ${r.depositsOpen}, names the depositor ${r.namesDepositor}x`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) main();
