import type { ChainDeposit, ChainWithdrawal, Evidence, LinkageScore, ProviderEvent, TimingScore, TruthPair, WithdrawalLink } from './types.js';

const lower = (value: string | undefined): string | undefined => value?.toLowerCase();

/** True when a read or log scan names `account`, directly or inside its calldata or topics. */
const names = (e: ProviderEvent, account: string | undefined): boolean =>
  account !== undefined && (lower(e.address) === account || (e.addresses ?? []).some((a) => a.toLowerCase() === account));

/** Options for {@link linkWithdrawals}. */
export interface LinkOptions {
  /**
   * Only events this close (milliseconds) before the withdrawal count on the withdrawal side, and only
   * events this close before the withdrawal count on the deposit side. Omitted, the whole log counts.
   */
  windowMs?: number;
}

/**
 * Evidence that a source was present at a deposit.
 *
 * A source is tied to a deposit when it broadcast the deposit transaction, read the depositor's
 * account, received the faucet drip that funded it, or asked the ASP about its label.
 */
export function depositEvidence(deposit: ChainDeposit, events: readonly ProviderEvent[]): Evidence[] {
  const depositor = lower(deposit.depositor);
  const label = lower(deposit.label);
  const out: Evidence[] = [];
  for (const e of events) {
    if (e.action === 'broadcast' && lower(e.sender) === depositor) {
      out.push({ vector: 'broadcast-sender', provider: e.provider, source: e.source, t: e.t });
    } else if ((e.action === 'read' || e.action === 'logs') && names(e, depositor)) {
      out.push({ vector: 'depositor-read', provider: e.provider, source: e.source, t: e.t });
    } else if (e.action === 'faucet-drip' && lower(e.address) === depositor) {
      out.push({ vector: 'faucet-drip', provider: e.provider, source: e.source, t: e.t });
    } else if (e.action === 'label-status' && label !== undefined && lower(e.label) === label) {
      out.push({ vector: 'label-status', provider: e.provider, source: e.source, t: e.t });
    }
  }
  return out;
}

/**
 * Evidence that a source was present at a withdrawal.
 *
 * A source is tied to a withdrawal when it asked the relayer to quote or relay it to the recipient,
 * read the recipient's account, or polled the RPC for the withdrawal transaction.
 */
export function withdrawalEvidence(withdrawal: ChainWithdrawal, events: readonly ProviderEvent[]): Evidence[] {
  const recipient = lower(withdrawal.recipient);
  const tx = lower(withdrawal.txHash);
  const out: Evidence[] = [];
  for (const e of events) {
    if ((e.action === 'relay-submit' || e.action === 'relay-quote') && lower(e.recipient) === recipient) {
      out.push({ vector: 'relay-recipient', provider: e.provider, source: e.source, t: e.t });
    } else if ((e.action === 'read' || e.action === 'logs') && names(e, recipient)) {
      out.push({ vector: 'recipient-read', provider: e.provider, source: e.source, t: e.t });
    } else if (e.action === 'receipt-poll' && lower(e.txHash) === tx) {
      out.push({ vector: 'receipt-poll', provider: e.provider, source: e.source, t: e.t });
    }
  }
  return out;
}

/**
 * Ties each withdrawal to the deposits whose evidence shares a source address with it.
 *
 * This is the join an operator of the RPC, the ASP or the relayer can run on its own logs, or that
 * several operators can run on logs they pool. The chain itself leaves every earlier deposit open; the
 * logs can narrow that set down to one.
 *
 * @param events - Provider logs (one service, or several pooled).
 * @param deposits - Deposits from the chain.
 * @param withdrawals - Withdrawals from the chain.
 */
export function linkWithdrawals(
  events: readonly ProviderEvent[],
  deposits: readonly ChainDeposit[],
  withdrawals: readonly ChainWithdrawal[],
  options: LinkOptions = {},
): WithdrawalLink[] {
  const sortedDeposits = [...deposits].sort((a, b) => a.time - b.time);
  return withdrawals.map((withdrawal) => {
    const inWindow = (t: number): boolean => options.windowMs === undefined || (t <= withdrawal.time + 60_000 && t >= withdrawal.time - options.windowMs);
    const scoped = events.filter((e) => inWindow(e.t));
    const wEvidence = withdrawalEvidence(withdrawal, scoped);
    const wSources = new Set(wEvidence.map((e) => e.source));
    const earlier = sortedDeposits.filter((d) => d.time <= withdrawal.time);
    const candidates: string[] = [];
    const dEvidence: Record<string, Evidence[]> = {};
    if (wSources.size > 0) {
      for (const deposit of earlier) {
        const ev = depositEvidence(deposit, scoped).filter((e) => wSources.has(e.source));
        if (ev.length > 0) {
          candidates.push(deposit.txHash);
          dEvidence[deposit.txHash] = ev;
        }
      }
    }
    return {
      withdrawalTx: withdrawal.txHash,
      candidates,
      onChainSet: earlier.length,
      withdrawalEvidence: wEvidence,
      depositEvidence: dEvidence,
    };
  });
}

/**
 * Scores links against the truth.
 *
 * @param links - Output of {@link linkWithdrawals}.
 * @param truth - Which deposit funded which withdrawal.
 */
export function scoreLinks(links: readonly WithdrawalLink[], truth: readonly TruthPair[]): LinkageScore {
  const truthByWithdrawal = new Map(truth.map((p) => [p.withdrawalTx.toLowerCase(), p.depositTx.toLowerCase()]));
  let linkedUniquely = 0;
  let narrowed = 0;
  let unlinked = 0;
  let setSum = 0;
  let counted = 0;
  for (const link of links) {
    const right = truthByWithdrawal.get(link.withdrawalTx.toLowerCase());
    if (right === undefined) continue;
    counted += 1;
    const candidates = link.candidates.map((c) => c.toLowerCase());
    const hit = candidates.includes(right);
    if (hit && candidates.length === 1) linkedUniquely += 1;
    else if (hit) narrowed += 1;
    else unlinked += 1;
    setSum += hit ? candidates.length : link.onChainSet;
  }
  return {
    withdrawals: counted,
    linkedUniquely,
    narrowed,
    unlinked,
    meanAnonymitySet: counted === 0 ? 0 : setSum / counted,
  };
}

const middle = (values: readonly number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length / 2) - 1] ?? 0;
};

/**
 * Where a deposit stands among the deposits made before a withdrawal, last first: 1 when it is the last
 * deposit before the withdrawal. Needs nothing but the chain.
 *
 * @returns The place, or undefined when the deposit is not among the earlier deposits.
 */
export function recencyRank(withdrawal: ChainWithdrawal, deposits: readonly ChainDeposit[], depositTx: string): number | undefined {
  const target = deposits.find((d) => d.txHash.toLowerCase() === depositTx.toLowerCase());
  if (!target || target.time > withdrawal.time) return undefined;
  return deposits.filter((d) => d.time <= withdrawal.time && d.time >= target.time).length;
}

/**
 * Scores the timing attack: for each withdrawal with known truth, the place of the right deposit among the
 * deposits made before it, last first. A wallet that pays soon after depositing leaves its deposit near the
 * top of that list, whatever the network hides.
 *
 * Deposits in the same block share a time, and count as made before the right one: the rank is the most
 * cautious place the observer can give it.
 */
export function scoreTiming(deposits: readonly ChainDeposit[], withdrawals: readonly ChainWithdrawal[], truth: readonly TruthPair[]): TimingScore {
  const byTx = new Map(withdrawals.map((w) => [w.txHash.toLowerCase(), w]));
  const depositTime = new Map(deposits.map((d) => [d.txHash.toLowerCase(), d.time]));
  const ranks: number[] = [];
  const gaps: number[] = [];
  for (const pair of truth) {
    const withdrawal = byTx.get(pair.withdrawalTx.toLowerCase());
    const time = depositTime.get(pair.depositTx.toLowerCase());
    if (!withdrawal || time === undefined) continue;
    const rank = recencyRank(withdrawal, deposits, pair.depositTx);
    if (rank === undefined) continue;
    ranks.push(rank);
    gaps.push((withdrawal.time - time) / 1000);
  }
  return {
    withdrawals: ranks.length,
    mostRecent: ranks.filter((r) => r === 1).length,
    amongLastThree: ranks.filter((r) => r <= 3).length,
    medianRank: middle(ranks),
    medianGapSeconds: Math.round(middle(gaps)),
  };
}

/**
 * Mean deposits left open per withdrawal once the observer strikes out every deposit its logs already tie,
 * alone, to some other withdrawal. Withdrawals the logs tie to their own deposit count as their candidates.
 *
 * Striking them out is the observer's bet, not a fact: in Privacy Pools v2 a deposit that paid once can pay
 * again from its change.
 */
export function meanOpenAfterStrikingTied(
  links: readonly WithdrawalLink[],
  deposits: readonly ChainDeposit[],
  withdrawals: readonly ChainWithdrawal[],
  truth: readonly TruthPair[],
): number {
  const tiedTo = new Map<string, string>();
  for (const link of links) if (link.candidates.length === 1) tiedTo.set(link.candidates[0]!.toLowerCase(), link.withdrawalTx.toLowerCase());
  const byTx = new Map(withdrawals.map((w) => [w.txHash.toLowerCase(), w]));
  const linkOf = new Map(links.map((l) => [l.withdrawalTx.toLowerCase(), l]));
  const sets: number[] = [];
  for (const pair of truth) {
    const tx = pair.withdrawalTx.toLowerCase();
    const withdrawal = byTx.get(tx);
    const link = linkOf.get(tx);
    if (!withdrawal || !link) continue;
    if (link.candidates.some((c) => c.toLowerCase() === pair.depositTx.toLowerCase())) {
      sets.push(link.candidates.length);
      continue;
    }
    const open = deposits.filter((d) => d.time <= withdrawal.time && (tiedTo.get(d.txHash.toLowerCase()) ?? tx) === tx);
    sets.push(open.length);
  }
  return sets.length === 0 ? 0 : sets.reduce((a, b) => a + b, 0) / sets.length;
}
