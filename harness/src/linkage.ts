/**
 * Scores a linkage experiment from its saved files: can the services' own logs tie each withdrawal back
 * to the deposit that funded it, setup by setup?
 *
 * Usage: pnpm --filter @amnesia/harness linkage <experiment-dir>
 *   Reads <dir>/events.jsonl, <dir>/chain.json and <dir>/sessions/*.json.
 *   Writes <dir>/linkage.json and <dir>/LINKAGE.md.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import {
  linkWithdrawals,
  meanOpenAfterStrikingTied,
  scoreLinks,
  scoreTiming,
  type LinkageScore,
  type Provider,
  type ProviderEvent,
  type TimingScore,
  type Vector,
  type WithdrawalLink,
} from '@amnesia/linker';
import type { FlowKind } from '@amnesia/mixnet';

import { readEvents, type ChainView } from './collect.js';
import { NETWORK_SETUPS, type NetworkSetup, type SessionResult } from './session.js';

/** How one setup fared. */
export interface SetupResult {
  setup: NetworkSetup;
  sessions: number;
  /** All four services' logs pooled. */
  pooled: LinkageScore;
  /** The RPC's log on its own. */
  rpcAlone: LinkageScore;
  /** The chain's clock alone: was the right deposit among the last ones before the payment? */
  timing: TimingScore;
  /** Mean deposits left open once those the pooled logs tie alone to another payment are struck out. */
  openAfterStrikingTied: number;
  /** Which facts tied the paying end to the right deposit, and in how many sessions. */
  vectors: Partial<Record<Vector, number>>;
  /** Sessions where the echo service saw one address at both ends. */
  sameSourceBothEnds: number;
  /** Sessions where the echo service saw a mixnet exit at both ends. */
  mixnetBothEnds: number;
  /** Median seconds for a whole payment, deposit to recipient paid. */
  medianSeconds: number;
  /** Median tunnel setup in milliseconds, over every tunnel opened. */
  medianTunnelMs: number | null;
}

/** Latency of one kind of request, per setup. */
export interface FlowLatency {
  kind: FlowKind;
  bySetup: Partial<Record<NetworkSetup, { n: number; medianMs: number; p90Ms: number; failures: number }>>;
}

/** The whole result. */
export interface LinkageReport {
  deposits: number;
  withdrawals: number;
  setups: SetupResult[];
  latency: FlowLatency[];
}

function quantile(values: readonly number[], q: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))] ?? 0;
}

const median = (values: readonly number[]): number => quantile(values, 0.5);

/**
 * Scores every setup against the truth the sessions recorded.
 *
 * @param events - The services' logs, pooled.
 * @param chain - Deposits and withdrawals on chain.
 * @param sessions - The payments made, with their transactions.
 * @throws {Error} When a session's deposit or withdrawal is not in `chain`: the chain view was saved before
 * the payment finished, and scoring it would count the payment as never made.
 */
export function scoreExperiment(events: readonly ProviderEvent[], chain: ChainView, sessions: readonly SessionResult[]): LinkageReport {
  const onChain = new Set([...chain.deposits.map((d) => d.txHash.toLowerCase()), ...chain.withdrawals.map((w) => w.txHash.toLowerCase())]);
  const missing = sessions.flatMap((s) => [s.deposit.depositTx, s.pay.withdrawalTx]).filter((tx) => !onChain.has(tx.toLowerCase()));
  if (missing.length > 0)
    throw new Error(`the chain view predates ${missing.length} transaction(s) of the sessions (first: ${missing[0]}); save chain.json again`);
  const pooledLinks = linkWithdrawals(events, chain.deposits, chain.withdrawals);
  const rpcLinks = linkWithdrawals(
    events.filter((e) => e.provider === ('rpc' satisfies Provider)),
    chain.deposits,
    chain.withdrawals,
  );
  const byWithdrawal = new Map<string, WithdrawalLink>(pooledLinks.map((l) => [l.withdrawalTx.toLowerCase(), l]));

  const setups = NETWORK_SETUPS.map((setup): SetupResult => {
    const mine = sessions.filter((s) => s.setup === setup);
    const truth = mine.map((s) => ({ depositTx: s.deposit.depositTx, withdrawalTx: s.pay.withdrawalTx }));
    const vectors: Partial<Record<Vector, number>> = {};
    for (const s of mine) {
      const link = byWithdrawal.get(s.pay.withdrawalTx.toLowerCase());
      const evidence = link?.depositEvidence[s.deposit.depositTx] ?? link?.depositEvidence[s.deposit.depositTx.toLowerCase()] ?? [];
      for (const vector of new Set(evidence.map((e) => e.vector))) vectors[vector] = (vectors[vector] ?? 0) + 1;
    }
    const tunnels = mine.flatMap((s) => s.tunnelSetupMs);
    return {
      setup,
      sessions: mine.length,
      pooled: scoreLinks(pooledLinks, truth),
      rpcAlone: scoreLinks(rpcLinks, truth),
      timing: scoreTiming(chain.deposits, chain.withdrawals, truth),
      openAfterStrikingTied: meanOpenAfterStrikingTied(pooledLinks, chain.deposits, chain.withdrawals, truth),
      vectors,
      sameSourceBothEnds: mine.filter((s) => s.deposit.echo.tag === s.pay.echo.tag).length,
      mixnetBothEnds: mine.filter((s) => s.deposit.echo.viaMixnet && s.pay.echo.viaMixnet).length,
      medianSeconds: Math.round(median(mine.map((s) => (s.finishedAt - s.startedAt) / 1000))),
      medianTunnelMs: tunnels.length > 0 ? median(tunnels) : null,
    };
  });

  const kinds = [...new Set(sessions.flatMap((s) => s.records.map((r) => r.kind)))].sort();
  const latency = kinds.map((kind): FlowLatency => {
    const bySetup: FlowLatency['bySetup'] = {};
    for (const setup of NETWORK_SETUPS) {
      const records = sessions.filter((s) => s.setup === setup).flatMap((s) => s.records.filter((r) => r.kind === kind));
      if (records.length === 0) continue;
      const ok = records.filter((r) => r.ok).map((r) => r.durationMs);
      bySetup[setup] = { n: records.length, medianMs: median(ok), p90Ms: quantile(ok, 0.9), failures: records.length - ok.length };
    }
    return { kind, bySetup };
  });

  return { deposits: chain.deposits.length, withdrawals: chain.withdrawals.length, setups, latency };
}

const NAMES: Record<NetworkSetup, string> = {
  direct: 'Plain network',
  'one-tunnel': 'One Nym tunnel for both ends',
  'two-tunnels': 'Two Nym tunnels, stock SDK',
  amnesia: 'Amnesia',
};

/** The report as Markdown tables. */
export function renderLinkage(report: LinkageReport): string {
  const rows = report.setups.map((s) => {
    const p = s.pooled;
    const vectors = Object.entries(s.vectors)
      .map(([v, n]) => `${v} (${n})`)
      .join(', ');
    return `| ${NAMES[s.setup]} | ${s.sessions} | ${p.linkedUniquely} | ${p.narrowed} | ${p.unlinked} | ${s.rpcAlone.linkedUniquely + s.rpcAlone.narrowed} | ${p.meanAnonymitySet.toFixed(1)} | ${vectors || 'none'} |`;
  });
  const echo = report.setups.map(
    (s) =>
      `| ${NAMES[s.setup]} | ${s.sameSourceBothEnds} of ${s.sessions} | ${s.mixnetBothEnds} of ${s.sessions} | ${s.medianTunnelMs ?? 'no tunnel'} | ${s.medianSeconds} |`,
  );
  const timing = report.setups.map(
    (s) =>
      `| ${NAMES[s.setup]} | ${s.timing.withdrawals} | ${s.timing.medianGapSeconds} | ${s.timing.mostRecent} | ${s.timing.amongLastThree} | ${s.timing.medianRank} | ${s.openAfterStrikingTied.toFixed(1)} |`,
  );
  const ms = (cell?: { n: number; medianMs: number }): string => (cell ? `${cell.medianMs} (n=${cell.n})` : '');
  const latency = report.latency.map((f) => `| ${f.kind} | ${NETWORK_SETUPS.map((s) => ms(f.bySetup[s])).join(' | ')} |`);
  return [
    `Chain at the time of scoring: ${report.deposits} deposits, ${report.withdrawals} relayed withdrawals.`,
    '',
    '## Can the services tie each payment to its deposit?',
    '',
    '| Setup | Payments | Tied to the right deposit alone | Right deposit among several | Not tied | Tied by the RPC log alone | Deposits left open, mean | Facts that tied them |',
    '|---|---:|---:|---:|---:|---:|---:|---|',
    ...rows,
    '',
    '## Can timing on the chain alone tie each payment to its deposit?',
    '',
    'No logs here: only the time of each deposit and payment on chain. The observer bets on the last deposits made before a payment.',
    '',
    '| Setup | Payments | Deposit to payment, median s | Right deposit was the last one | Among the last three | Place of the right deposit, median | Deposits left open once those tied elsewhere are struck out, mean |',
    '|---|---:|---:|---:|---:|---:|---:|',
    ...timing,
    '',
    '## What the echo service saw',
    '',
    '| Setup | Same source at both ends | Mixnet exit at both ends | Tunnel setup, median ms | Whole payment, median s |',
    '|---|---:|---:|---:|---:|',
    ...echo,
    '',
    '## Latency per request kind, median ms',
    '',
    `| Request | ${NETWORK_SETUPS.map((s) => NAMES[s]).join(' | ')} |`,
    `|---|${NETWORK_SETUPS.map(() => '---:').join('|')}|`,
    ...latency,
    '',
  ].join('\n');
}

function main(): void {
  const [dirArg] = process.argv.slice(2).filter((a) => a !== '--');
  if (!dirArg) throw new Error('usage: linkage <experiment-dir>');
  const dir = resolve(process.env.INIT_CWD ?? process.cwd(), dirArg);
  const sessionsDir = join(dir, 'sessions');
  const sessions = readdirSync(sessionsDir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => JSON.parse(readFileSync(join(sessionsDir, f), 'utf8')) as SessionResult);
  const chain = JSON.parse(readFileSync(join(dir, 'chain.json'), 'utf8')) as ChainView;
  const report = scoreExperiment(readEvents(join(dir, 'events.jsonl')), chain, sessions);
  writeFileSync(join(dir, 'linkage.json'), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(join(dir, 'LINKAGE.md'), renderLinkage(report));
  console.log(renderLinkage(report));
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) main();
