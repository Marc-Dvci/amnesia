/** A service the wallet talks to. Each keeps its own request log. */
export type Provider = 'rpc' | 'asp' | 'relayer' | 'faucet';

/** What a logged request was. */
export type Action = 'broadcast' | 'receipt-poll' | 'read' | 'logs' | 'asp-sync' | 'label-status' | 'relay-quote' | 'relay-submit' | 'faucet-drip' | 'other';

/**
 * One request as the service that received it sees it: when, from which source address, and the
 * identifying facts the request itself carries.
 */
export interface ProviderEvent {
  /** Arrival time, milliseconds since the epoch. */
  t: number;
  provider: Provider;
  /** Source address as the service sees it (an IP, or a stable tag of one). */
  source: string;
  action: Action;
  /** Sender of a broadcast transaction. */
  sender?: string;
  /** Hash of a broadcast transaction, or of the transaction a receipt poll asks for. */
  txHash?: string;
  /** Account a read names (balance, nonce, code). */
  address?: string;
  /** Accounts named inside a call's calldata or a log filter's topics. */
  addresses?: string[];
  /** Recipient a relayer quote or relay request names. */
  recipient?: string;
  /** Deposit label a label-status request names. */
  label?: string;
}

/** A deposit as everyone sees it on chain. */
export interface ChainDeposit {
  txHash: string;
  depositor: string;
  /** Block time, milliseconds since the epoch. */
  time: number;
  /** The deposit's label, known to the ASP that decrypts it. */
  label?: string;
}

/** A withdrawal as everyone sees it on chain. */
export interface ChainWithdrawal {
  txHash: string;
  recipient: string;
  time: number;
}

/** Which network fact tied a source to one end of a payment. */
export type Vector = 'broadcast-sender' | 'depositor-read' | 'faucet-drip' | 'label-status' | 'relay-recipient' | 'recipient-read' | 'receipt-poll';

/** One piece of evidence: a source seen at one end of the payment through one vector. */
export interface Evidence {
  vector: Vector;
  provider: Provider;
  source: string;
  t: number;
}

/** What an operator can say about one withdrawal from its logs. */
export interface WithdrawalLink {
  withdrawalTx: string;
  /**
   * Deposits the logs tie to this withdrawal through a shared source. Empty when the logs tie it to
   * none, in which case only the on-chain anonymity set remains.
   */
  candidates: string[];
  /** Deposits made before the withdrawal: the set the chain alone leaves open. */
  onChainSet: number;
  withdrawalEvidence: Evidence[];
  /** Evidence on the deposit side, per candidate deposit. */
  depositEvidence: Record<string, Evidence[]>;
}

/** Ground truth for scoring: which deposit funded which withdrawal. */
export interface TruthPair {
  depositTx: string;
  withdrawalTx: string;
}

/**
 * What the chain's clock alone tells an observer: no logs, only the time of each deposit and withdrawal.
 * The observer guesses that a withdrawal was funded by one of the last deposits made before it.
 */
export interface TimingScore {
  withdrawals: number;
  /** The right deposit was the last one made before the withdrawal. */
  mostRecent: number;
  /** The right deposit was among the last three made before the withdrawal. */
  amongLastThree: number;
  /** Median place of the right deposit among the earlier deposits, last first (1 = the last one). */
  medianRank: number;
  /** Median seconds from the right deposit to the withdrawal. */
  medianGapSeconds: number;
}

/** Linkage over a set of withdrawals with known truth. */
export interface LinkageScore {
  withdrawals: number;
  /** The logs name exactly one deposit, and it is the right one. */
  linkedUniquely: number;
  /** The logs name several deposits, the right one among them. */
  narrowed: number;
  /** The logs name no deposit, or only wrong ones. */
  unlinked: number;
  /** Mean number of deposits left open per withdrawal (network candidates, else the on-chain set). */
  meanAnonymitySet: number;
}
