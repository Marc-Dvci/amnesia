import { describe, expect, it } from 'vitest';

import { FLOW_EXPOSURE, FLOW_KINDS, classify, rpcFlowKind, rpcMethodsOf, type Endpoints } from '../src/index.js';

const GW = 'https://gw.example';
const endpoints: Endpoints = {
  rpc: [`${GW}/rpc`],
  asp: [`${GW}/asp`],
  relayer: [`${GW}/relayer`],
  artifacts: ['https://app.example/circuits'],
  faucet: [`${GW}/faucet`],
  echo: [`${GW}/echo`],
  providerLog: [`${GW}/provider/events`],
};
const call = (method: string): string => JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: [] });

describe('classify', () => {
  it.each([
    [`${GW}/rpc`, call('eth_blockNumber'), 'rpc.read'],
    [`${GW}/rpc`, call('eth_getLogs'), 'rpc.logs'],
    [`${GW}/rpc`, call('eth_sendRawTransaction'), 'rpc.broadcast'],
    [`${GW}/rpc`, call('eth_getTransactionReceipt'), 'rpc.receipt'],
    [`${GW}/rpc`, call('eth_getTransactionCount'), 'rpc.read'],
    [`${GW}/asp/association-set/root`, undefined, 'asp.root'],
    [`${GW}/asp/association-set/leaves`, undefined, 'asp.leaves'],
    [`${GW}/asp/labels/123/status`, undefined, 'asp.label'],
    [`${GW}/asp/public-key`, undefined, 'asp.pubkey'],
    [`${GW}/asp/97/public/event-snapshot/payload?entrypoint=0x1`, undefined, 'asp.snapshot'],
    [`${GW}/asp/97/public/note-events?since=1`, undefined, 'asp.notes'],
    [`${GW}/relayer/v1/details`, undefined, 'relayer.details'],
    [`${GW}/relayer/v1/quote/evm/97/receive`, undefined, 'relayer.quote'],
    [`${GW}/relayer/v1/relay/evm/97/withdrawal`, undefined, 'relayer.relay'],
    ['https://app.example/circuits/transact_2x2/groth16_pkey.zkey', undefined, 'artifact'],
    [`${GW}/faucet`, undefined, 'faucet'],
    [`${GW}/echo`, undefined, 'echo'],
    [`${GW}/provider/events?since=1&source=src-1`, undefined, 'provider.log'],
    ['https://elsewhere.example/', undefined, 'other'],
  ])('%s → %s', (url, body, kind) => {
    expect(classify(url, body, endpoints).kind).toBe(kind);
  });

  it('prefers the longest matching base when services share an origin', () => {
    const shared: Endpoints = { ...endpoints, rpc: [GW], asp: [`${GW}/asp`] };
    expect(classify(`${GW}/asp/public-key`, undefined, shared).kind).toBe('asp.pubkey');
  });
});

describe('rpcFlowKind', () => {
  it('names a batch by its most revealing call', () => {
    expect(rpcFlowKind(['eth_blockNumber', 'eth_getLogs', 'eth_sendRawTransaction'])).toBe('rpc.broadcast');
    expect(rpcFlowKind(['eth_getLogs', 'eth_getTransactionReceipt'])).toBe('rpc.receipt');
  });
});

describe('rpcMethodsOf', () => {
  it('reads strings, bytes and batches, and nothing from other bodies', () => {
    expect(rpcMethodsOf(call('eth_chainId'))).toEqual(['eth_chainId']);
    expect(rpcMethodsOf(new TextEncoder().encode(call('eth_chainId')))).toEqual(['eth_chainId']);
    expect(rpcMethodsOf(`[${call('a')},${call('b')}]`)).toEqual(['a', 'b']);
    expect(rpcMethodsOf('not json')).toEqual([]);
    expect(rpcMethodsOf(undefined)).toEqual([]);
  });
});

describe('FLOW_EXPOSURE', () => {
  it('says what every flow kind reveals', () => {
    for (const kind of FLOW_KINDS) expect(FLOW_EXPOSURE[kind].length).toBeGreaterThan(10);
  });
});
