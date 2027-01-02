/**
 * Flow vocabulary shared by the wallet, the gateway and the routing report.
 *
 * A flow is one kind of outbound request a Privacy Pools client makes. Each one tells the service that
 * receives it something different, so each one is classified, routed and measured on its own.
 */

/** Every kind of request the wallet can send. */
export const FLOW_KINDS = [
  'rpc.read',
  'rpc.agent',
  'rpc.logs',
  'rpc.broadcast',
  'rpc.receipt',
  'asp.root',
  'asp.leaves',
  'asp.label',
  'asp.pubkey',
  'asp.snapshot',
  'asp.notes',
  'relayer.details',
  'relayer.quote',
  'relayer.relay',
  'paymaster.ask',
  'paymaster.send',
  'artifact',
  'faucet',
  'echo',
  'provider.log',
  'other',
] as const;

export type FlowKind = (typeof FLOW_KINDS)[number];

/** How a request left the client. `blocked` means the guard refused it before it left. */
export type Route = 'mixnet' | 'clearnet' | 'blocked';

/** Which end of a private payment a request belongs to. */
export type Side = 'deposit' | 'withdraw' | 'shared';

/** What each flow reveals to the service that receives it, in one sentence. */
export const FLOW_EXPOSURE: Record<FlowKind, string> = {
  'rpc.read': 'The RPC learns which accounts and contracts the client reads.',
  'rpc.agent': 'The RPC learns which agent the client looks up.',
  'rpc.logs': 'The RPC learns the block range the client scans.',
  'rpc.broadcast': 'The RPC learns the signed transaction, so the sending address.',
  'rpc.receipt': 'The RPC learns which transaction the client waits for.',
  'asp.root': 'The ASP learns that a client is about to prove.',
  'asp.leaves': 'The ASP learns that a client is syncing the association set.',
  'asp.label': 'The ASP learns which deposit the client owns.',
  'asp.pubkey': 'The ASP learns that a client is about to deposit.',
  'asp.snapshot': 'The ASP learns that a client is syncing pool events.',
  'asp.notes': 'The ASP learns that a client is scanning for notes.',
  'relayer.details': 'The relayer learns that a client is about to withdraw.',
  'relayer.quote': 'The relayer learns the amount and the recipient of a withdrawal.',
  'relayer.relay': 'The relayer learns the proof, the recipient and the amount.',
  'paymaster.ask': 'The gas sponsor learns the registration it is asked to pay for, and the new agent account.',
  'paymaster.send': 'The gas sponsor learns the signed registration, so the new agent account.',
  artifact: 'The host learns that the client uses Privacy Pools.',
  faucet: 'The faucet learns the address it funds.',
  echo: 'The echo service learns nothing beyond the source address it reports.',
  'provider.log': 'The gateway learns that this source asks for its own requests since the end opened.',
  other: 'Unclassified request.',
};

/** One recorded request. */
export interface FlowRecord {
  /** Monotonic id within one recorder. */
  id: number;
  kind: FlowKind;
  route: Route;
  side: Side;
  method: string;
  /** Scheme, host and port. */
  origin: string;
  path: string;
  /** JSON-RPC method names when the request is a JSON-RPC call. */
  rpcMethods: string[];
  startedAt: number;
  durationMs: number;
  /** HTTP status, or 0 when no response came back. */
  status: number;
  ok: boolean;
  bytesOut: number;
  bytesIn: number;
  error?: string;
}

/** Where each service lives. Path prefixes let one origin host several services. */
export interface Endpoints {
  rpc: string[];
  asp: string[];
  relayer: string[];
  artifacts: string[];
  faucet: string[];
  echo: string[];
  /** The services' own request log, which the page reads back through each end's tunnel. */
  providerLog?: string[];
  /** BNB Chain's gas sponsor, which pays for an agent's registration. */
  paymaster?: string[];
  /** Contracts, not URLs: the registries an agent is looked up in. A read of one is a flow of its own. */
  agentRegistries?: string[];
}

const RPC_BROADCAST = new Set(['eth_sendRawTransaction', 'eth_sendTransaction']);
const RPC_RECEIPT = new Set(['eth_getTransactionReceipt', 'eth_getTransactionByHash']);
const RPC_LOGS = new Set(['eth_getLogs', 'eth_newFilter', 'eth_getFilterLogs', 'eth_getFilterChanges']);

/**
 * Reads the JSON-RPC method names from a request body.
 *
 * @param body - A request body as passed to `fetch`.
 * @returns The method names, in order, or an empty list when the body is not JSON-RPC.
 */
export function rpcMethodsOf(body: unknown): string[] {
  let text: string | undefined;
  if (typeof body === 'string') text = body;
  else if (body instanceof Uint8Array) text = new TextDecoder().decode(body);
  else if (body instanceof ArrayBuffer) text = new TextDecoder().decode(new Uint8Array(body));
  if (text === undefined) return [];
  try {
    const parsed: unknown = JSON.parse(text);
    const calls = Array.isArray(parsed) ? parsed : [parsed];
    return calls
      .map((call) => (call !== null && typeof call === 'object' && 'method' in call ? String((call as { method: unknown }).method) : ''))
      .filter((method) => method.length > 0);
  } catch {
    return [];
  }
}

/**
 * Picks the most revealing flow kind among the JSON-RPC methods of one request.
 *
 * @param methods - JSON-RPC method names of one request (a batch can carry several).
 * @returns The flow kind: broadcast, then receipt, then logs, then read.
 */
export function rpcFlowKind(methods: readonly string[]): FlowKind {
  if (methods.some((m) => RPC_BROADCAST.has(m))) return 'rpc.broadcast';
  if (methods.some((m) => RPC_RECEIPT.has(m))) return 'rpc.receipt';
  if (methods.some((m) => RPC_LOGS.has(m))) return 'rpc.logs';
  return 'rpc.read';
}

/**
 * Whether a JSON-RPC request reads one of these contracts.
 *
 * @param body - A request body as passed to `fetch`.
 * @param contracts - Contract addresses.
 */
function readsOneOf(body: unknown, contracts: readonly string[]): boolean {
  if (contracts.length === 0 || typeof body !== 'string') return false;
  try {
    const parsed: unknown = JSON.parse(body);
    const wanted = new Set(contracts.map((c) => c.toLowerCase()));
    return (Array.isArray(parsed) ? parsed : [parsed]).some((call: { method?: unknown; params?: unknown }) => {
      const to = call.method === 'eth_call' && Array.isArray(call.params) ? (call.params[0] as { to?: unknown } | undefined)?.to : undefined;
      return typeof to === 'string' && wanted.has(to.toLowerCase());
    });
  } catch {
    return false;
  }
}

/**
 * Names the ASP flow from the request path (the ASP wire contract the Privacy Pools SDK consumes).
 *
 * @param path - URL path, relative to the ASP base.
 */
export function aspFlowKind(path: string): FlowKind {
  if (path.endsWith('/association-set/root')) return 'asp.root';
  if (path.endsWith('/association-set/leaves')) return 'asp.leaves';
  if (/\/labels\/\d+\/status$/.test(path)) return 'asp.label';
  if (path.endsWith('/public-key')) return 'asp.pubkey';
  if (path.includes('/public/event-snapshot')) return 'asp.snapshot';
  if (path.includes('/public/note-events')) return 'asp.notes';
  return 'other';
}

/**
 * Names the relayer flow from the request path (the relayer's `/v1/...` routes).
 *
 * @param path - URL path, relative to the relayer base.
 */
export function relayerFlowKind(path: string): FlowKind {
  if (path.includes('/relay/')) return 'relayer.relay';
  if (path.includes('/quote/')) return 'relayer.quote';
  if (path.includes('/details') || path.endsWith('/ping')) return 'relayer.details';
  return 'other';
}

function matchPrefix(url: URL, bases: readonly string[]): string | undefined {
  let best: string | undefined;
  for (const base of bases) {
    const b = new URL(base);
    const basePath = b.pathname.replace(/\/+$/, '');
    if (b.origin !== url.origin) continue;
    if (url.pathname === basePath || url.pathname.startsWith(`${basePath}/`) || basePath === '') {
      if (best === undefined || basePath.length > new URL(best).pathname.replace(/\/+$/, '').length) best = base;
    }
  }
  return best;
}

/**
 * Classifies one outbound request.
 *
 * @param input - The request URL.
 * @param body - The request body, used to read JSON-RPC methods.
 * @param endpoints - Where each service lives.
 * @returns The flow kind and the JSON-RPC methods it carries.
 */
export function classify(input: string | URL, body: unknown, endpoints: Endpoints): { kind: FlowKind; rpcMethods: string[] } {
  const url = new URL(input);
  const roles: [Exclude<keyof Endpoints, 'agentRegistries'>, readonly string[]][] = [
    ['rpc', endpoints.rpc],
    ['asp', endpoints.asp],
    ['relayer', endpoints.relayer],
    ['artifacts', endpoints.artifacts],
    ['faucet', endpoints.faucet],
    ['echo', endpoints.echo],
    ['providerLog', endpoints.providerLog ?? []],
    ['paymaster', endpoints.paymaster ?? []],
  ];
  let role: (typeof roles)[number][0] | undefined;
  let baseLength = -1;
  for (const [name, bases] of roles) {
    const hit = matchPrefix(url, bases);
    if (hit === undefined) continue;
    const length = new URL(hit).pathname.replace(/\/+$/, '').length;
    if (length > baseLength) {
      role = name;
      baseLength = length;
    }
  }
  const rest = baseLength > 0 ? url.pathname.slice(baseLength) : url.pathname;
  switch (role) {
    case 'rpc': {
      const rpcMethods = rpcMethodsOf(body);
      const kind = rpcFlowKind(rpcMethods);
      return { kind: kind === 'rpc.read' && readsOneOf(body, endpoints.agentRegistries ?? []) ? 'rpc.agent' : kind, rpcMethods };
    }
    case 'asp':
      return { kind: aspFlowKind(rest), rpcMethods: [] };
    case 'relayer':
      return { kind: relayerFlowKind(rest), rpcMethods: [] };
    case 'artifacts':
      return { kind: 'artifact', rpcMethods: [] };
    case 'faucet':
      return { kind: 'faucet', rpcMethods: [] };
    case 'echo':
      return { kind: 'echo', rpcMethods: [] };
    case 'providerLog':
      return { kind: 'provider.log', rpcMethods: [] };
    case 'paymaster': {
      const rpcMethods = rpcMethodsOf(body);
      return { kind: rpcFlowKind(rpcMethods) === 'rpc.broadcast' ? 'paymaster.send' : 'paymaster.ask', rpcMethods };
    }
    default:
      return { kind: 'other', rpcMethods: [] };
  }
}
