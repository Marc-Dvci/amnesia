import { encodeFunctionData, keccak256, parseAbi, toHex, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { describe, expect, it } from 'vitest';

import { RPC_ALLOWED, addressesInCalldata, relayRecipient, rpcBodyFacts, rpcCallFacts } from '../src/facts.js';

const account = privateKeyToAccount(`0x${'11'.repeat(32)}`);
const OTHER = '0x00000000000000000000000000000000000b0b00';

describe('rpcCallFacts', () => {
  it('recovers the sender and hash of a broadcast transaction', async () => {
    const raw = await account.signTransaction({ chainId: 97, to: OTHER, value: 1n, nonce: 0, gas: 21_000n, gasPrice: 100_000_000n });
    const facts = await rpcCallFacts({ method: 'eth_sendRawTransaction', params: [raw] });
    expect(facts).toEqual({ method: 'eth_sendRawTransaction', action: 'broadcast', sender: account.address.toLowerCase(), txHash: keccak256(raw) });
  });

  it('keeps the hash of a broadcast it cannot decode', async () => {
    const facts = await rpcCallFacts({ method: 'eth_sendRawTransaction', params: ['0xdeadbeef'] });
    expect(facts).toMatchObject({ action: 'broadcast', txHash: keccak256('0xdeadbeef') });
    expect(facts.sender).toBeUndefined();
  });

  it.each([
    ['eth_getTransactionReceipt', 'receipt-poll'],
    ['eth_getTransactionByHash', 'receipt-poll'],
  ])('reads %s as a receipt poll naming the hash', async (method, action) => {
    const facts = await rpcCallFacts({ method, params: ['0xABCD'] });
    expect(facts).toMatchObject({ action, txHash: '0xabcd' });
  });

  it.each(['eth_getBalance', 'eth_getTransactionCount', 'eth_getCode'])('reads %s as a read naming the account', async (method) => {
    const facts = await rpcCallFacts({ method, params: [OTHER.toUpperCase().replace('0X', '0x'), 'latest'] });
    expect(facts).toMatchObject({ action: 'read', address: OTHER });
  });

  it('lists the accounts an eth_call names in its calldata and sender', async () => {
    const data = encodeFunctionData({ abi: parseAbi(['function viewingKeyOf(address)']), args: [OTHER] });
    const facts = await rpcCallFacts({ method: 'eth_call', params: [{ to: account.address, data, from: account.address }, 'latest'] });
    expect(facts.addresses).toEqual([OTHER, account.address.toLowerCase()]);
  });

  it('lists accounts named in log filter topics', async () => {
    const topic = toHex(BigInt(OTHER), { size: 32 });
    const facts = await rpcCallFacts({ method: 'eth_getLogs', params: [{ topics: [null, [topic]] }] });
    expect(facts).toMatchObject({ action: 'logs', addresses: [OTHER] });
  });
});

describe('rpcBodyFacts', () => {
  it('reads every call of a batch', async () => {
    const body = JSON.stringify([
      { jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] },
      { jsonrpc: '2.0', id: 2, method: 'eth_getBalance', params: [OTHER, 'latest'] },
    ]);
    expect((await rpcBodyFacts(body)).map((f) => f.method)).toEqual(['eth_blockNumber', 'eth_getBalance']);
  });

  it('returns nothing for a body that is not JSON', async () => {
    expect(await rpcBodyFacts('not json')).toEqual([]);
  });
});

describe('addressesInCalldata', () => {
  it('ignores the selector, zero words and words that are not addresses', () => {
    const word = (hex: string): string => hex.padStart(64, '0');
    const data = `0x12345678${word('0')}${word(OTHER.slice(2))}${'f'.repeat(64)}` as Hex;
    expect(addressesInCalldata(data)).toEqual([OTHER]);
  });
});

describe('relayRecipient', () => {
  it('finds a recipient nested anywhere in a relayer request', () => {
    expect(relayRecipient({ quote: { feeCommitment: { withdrawalData: { recipient: OTHER.toUpperCase().replace('0X', '0x') } } } })).toBe(OTHER);
  });

  it('ignores addresses under keys that do not name a recipient', () => {
    expect(relayRecipient({ processor: OTHER, feeRecipientX: 'nope' })).toBeUndefined();
  });
});

describe('RPC_ALLOWED', () => {
  it.each(['debug_traceTransaction', 'admin_peers', 'eth_sign', 'personal_unlockAccount'])('refuses %s', (method) => {
    expect(RPC_ALLOWED.has(method)).toBe(false);
  });
});
