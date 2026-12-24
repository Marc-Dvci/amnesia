import type { FlowRecord } from '@amnesia/mixnet';
import type { ProbeResult } from '@amnesia/mixnet/guard';
import type { AccountKeys, PoolDeployment, ServiceEndpoints } from '@amnesia/wallet';
import type { Address, Hex } from 'viem';

/** Which end of a payment a worker carries. */
export type End = 'deposit' | 'pay';

/** Everything a worker needs to carry one end. */
export interface OpenParams {
  end: End;
  deployment: PoolDeployment;
  services: ServiceEndpoints;
  keys: AccountKeys;
  /** `clearnet` exists only in local builds, where the services run on this machine. */
  route: 'mixnet' | 'clearnet';
}

/** What the echo service saw. */
export interface Echo {
  ip: string;
  tag: string;
  viaMixnet: boolean;
}

/** One request as the service that received it logged it. */
export interface ServiceEvent {
  t: number;
  provider: 'rpc' | 'asp' | 'relayer' | 'faucet';
  action: string;
  source: string;
  viaMixnet: boolean;
  path: string;
  methods?: string[];
  address?: string;
  sender?: string;
  recipient?: string;
  label?: string;
  txHash?: string;
}

/** A quoted payment, ready for the user to confirm. */
export interface Quote {
  id: string;
  kind: 'address' | 'pool';
  amount: Hex;
  fee: Hex;
  received: Hex;
}

/** Calls the page can make on an end. */
export interface EndApi {
  open(params: OpenParams): { setupMs: number; echo: Echo };
  receive(): { gasTx?: Hex; dollarTx?: Hex };
  balance(): { dollars: Hex; gas: Hex };
  deposit(params: { amount: Hex }): { txHash: Hex; label: Hex };
  notes(): { active: Hex; pending: Hex; count: number };
  quote(params: { to: Address; amount: Hex; gasTopUp: boolean }): Quote;
  confirm(params: { id: string }): { txHash: Hex };
  /** Deposits the pool took after the given one, and in all. `since` is null when the deposit is not found. */
  crowd(params: { depositTx: Hex }): { since: number | null; total: number };
  /** Takes an untouched deposit back to the account that made it (a ragequit). Deposit end only. */
  exit(): { txHash: Hex; value: Hex };
  seen(params: { since: number }): { events: ServiceEvent[] };
  probe(): { results: ProbeResult[] };
}

/** Page to worker. */
export type EndRequest = { [K in keyof EndApi]: { id: number; call: K; params: Parameters<EndApi[K]>[0] } }[keyof EndApi];

/** Worker to page. */
export type EndReply =
  | { type: 'result'; id: number; value: unknown }
  | { type: 'error'; id: number; message: string }
  | { type: 'flow'; record: FlowRecord }
  | { type: 'step'; text: string };
