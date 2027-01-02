import type { FlowRecord } from '@amnesia/mixnet';
import type { ProbeResult } from '@amnesia/mixnet/guard';
import type { AccountKeys, AgentKeys, Destination, PoolDeployment, ServiceEndpoints } from '@amnesia/wallet';
import type { Address, Hex } from 'viem';

/** Which end of a payment a worker carries. */
export type End = 'deposit' | 'pay';

/**
 * What a worker carries: an end of the payment, or everything that has to do with an agent, on a third tunnel: its
 * record in the registry, its registration, and its search for the money. An end that looked an agent up and then paid an
 * address would tell the services that the address is the agent's.
 */
export type Role = End | 'agent';

/** Everything a worker needs to carry one end. */
export interface OpenParams {
  end: Role;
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

/** The agent a payment goes to, as its record in the registry names it. */
export interface AgentName {
  agentId: string;
  name?: string;
}

/** An agent looked up in the registry, and where this payment to it should go. */
export interface FoundAgent {
  agent: AgentName;
  payTo: Destination;
}

/** A quoted payment, ready for the user to confirm. */
export interface Quote {
  id: string;
  /**
   * - `address`: to an address anyone can look up.
   * - `one-time`: to an address made for this payment, which only the agent can recognise.
   * - `pool`: to an account inside the pool.
   */
  kind: 'address' | 'one-time' | 'pool';
  /** Where the money goes. */
  to: Address;
  agent?: AgentName;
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
  quote(params: Destination & { amount: Hex; gasTopUp: boolean }): Omit<Quote, 'agent'>;
  confirm(params: { id: string }): { txHash: Hex };
  /** Deposits the pool took after the given one, and in all. `since` is null when the deposit is not found. */
  crowd(params: { depositTx: Hex }): { since: number | null; total: number };
  /** Takes an untouched deposit back to the account that made it (a ragequit). Deposit end only. */
  exit(): { txHash: Hex; value: Hex };
  /** Looks an agent up by its number, and makes the address this payment to it goes to. The third tunnel only. */
  lookup(params: { agentId: string }): FoundAgent;
  /** Gives a test agent a number in the registry, paid for by the gas sponsor. The third tunnel only. */
  register(params: { keys: AgentKeys }): { agentId: string; name: string; txHash: Hex };
  /** What the agent finds with its own keys among the announced payments. The third tunnel only. */
  collect(params: { keys: AgentKeys }): { payments: { address: Address; txHash: Hex; amount: Hex }[] };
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
