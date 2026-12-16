import type { Action } from '@amnesia/linker';
import { keccak256, parseTransaction, recoverTransactionAddress, type Hex } from 'viem';

/** What one JSON-RPC call tells the RPC operator. */
export interface RpcFacts {
  method: string;
  action: Action;
  sender?: string;
  txHash?: string;
  address?: string;
  addresses?: string[];
}

interface JsonRpcCall {
  method?: unknown;
  params?: unknown;
}

const ADDRESS_WORD = /^0{24}([0-9a-f]{40})$/i;

/**
 * Accounts named inside calldata: 32-byte words whose top 12 bytes are zero.
 *
 * @param data - Calldata hex.
 */
export function addressesInCalldata(data: string): string[] {
  const hex = data.startsWith('0x') ? data.slice(2) : data;
  const body = hex.length >= 8 ? hex.slice(8) : '';
  const out = new Set<string>();
  for (let i = 0; i + 64 <= body.length; i += 64) {
    const match = ADDRESS_WORD.exec(body.slice(i, i + 64));
    if (match?.[1] && /[1-9a-f]/i.test(match[1])) out.add(`0x${match[1].toLowerCase()}`);
  }
  return [...out];
}

/** Accounts named in a log filter's topics. */
function addressesInTopics(topics: unknown): string[] {
  const out = new Set<string>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(visit);
    else if (typeof value === 'string') {
      const match = ADDRESS_WORD.exec(value.replace(/^0x/, ''));
      if (match?.[1]) out.add(`0x${match[1].toLowerCase()}`);
    }
  };
  visit(topics);
  return [...out];
}

/**
 * Reads what one JSON-RPC call reveals: the sender of a broadcast, the transaction a receipt poll asks
 * for, the account a read names.
 */
export async function rpcCallFacts(call: JsonRpcCall): Promise<RpcFacts> {
  const method = typeof call.method === 'string' ? call.method : '';
  const params = Array.isArray(call.params) ? call.params : [];
  switch (method) {
    case 'eth_sendRawTransaction': {
      const raw = params[0];
      if (typeof raw !== 'string') return { method, action: 'broadcast' };
      try {
        const serializedTransaction = raw as Parameters<typeof recoverTransactionAddress>[0]['serializedTransaction'];
        parseTransaction(serializedTransaction);
        const sender = await recoverTransactionAddress({ serializedTransaction });
        return { method, action: 'broadcast', sender: sender.toLowerCase(), txHash: keccak256(raw as Hex) };
      } catch {
        return { method, action: 'broadcast', txHash: keccak256(raw as Hex) };
      }
    }
    case 'eth_getTransactionReceipt':
    case 'eth_getTransactionByHash':
      return { method, action: 'receipt-poll', txHash: typeof params[0] === 'string' ? params[0].toLowerCase() : undefined };
    case 'eth_getBalance':
    case 'eth_getTransactionCount':
    case 'eth_getCode':
      return { method, action: 'read', address: typeof params[0] === 'string' ? params[0].toLowerCase() : undefined };
    case 'eth_call':
    case 'eth_estimateGas': {
      const tx = (params[0] ?? {}) as { from?: unknown; to?: unknown; data?: unknown; input?: unknown };
      const data = typeof tx.data === 'string' ? tx.data : typeof tx.input === 'string' ? tx.input : '';
      const addresses = addressesInCalldata(data);
      if (typeof tx.from === 'string') addresses.push(tx.from.toLowerCase());
      return { method, action: 'read', address: typeof tx.to === 'string' ? tx.to.toLowerCase() : undefined, addresses };
    }
    case 'eth_getLogs': {
      const filter = (params[0] ?? {}) as { topics?: unknown };
      return { method, action: 'logs', addresses: addressesInTopics(filter.topics) };
    }
    default:
      return { method, action: 'read' };
  }
}

/**
 * Facts for a whole JSON-RPC request body, one per call (batches carry several).
 *
 * @param body - Request body text.
 */
export async function rpcBodyFacts(body: string): Promise<RpcFacts[]> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return [];
  }
  const calls = (Array.isArray(parsed) ? parsed : [parsed]) as JsonRpcCall[];
  return Promise.all(calls.map((call) => rpcCallFacts(call)));
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/**
 * The recipient a relayer request names: any address-valued field whose key mentions a recipient.
 *
 * @param body - Parsed JSON request body.
 */
export function relayRecipient(body: unknown): string | undefined {
  let found: string | undefined;
  const visit = (value: unknown, key: string): void => {
    if (found) return;
    if (typeof value === 'string' && ADDRESS.test(value) && /recipient|payout|^to$/i.test(key)) {
      found = value.toLowerCase();
    } else if (Array.isArray(value)) value.forEach((v) => visit(v, key));
    else if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) visit(v, k);
    }
  };
  visit(body, '');
  return found;
}

/** Calls a client may send through the RPC front. Everything else is refused. */
export const RPC_ALLOWED = new Set([
  'eth_chainId',
  'net_version',
  'eth_blockNumber',
  'eth_getBlockByNumber',
  'eth_getBlockByHash',
  'eth_getBalance',
  'eth_getTransactionCount',
  'eth_getCode',
  'eth_getStorageAt',
  'eth_call',
  'eth_estimateGas',
  'eth_gasPrice',
  'eth_maxPriorityFeePerGas',
  'eth_feeHistory',
  'eth_sendRawTransaction',
  'eth_getTransactionReceipt',
  'eth_getTransactionByHash',
  'eth_getLogs',
]);
