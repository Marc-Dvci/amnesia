import { describe, expect, it } from 'vitest';

import { FlowRecorder, NamedAccountError, PrivateRpcInteractor, createRoutedFetch, type Endpoints, type FetchFn } from '../src/index.js';

const KEYSTORE = '0x9370F4837ac8fc7847A358fc16FaaD827D4e2290';
const OWNER = '0xDD6eeD31FED3A59e4784591A04E1c53B7eCaa229';
const SHOP = '0x00000000000000000000000000000000000F4e51';
const VIEWING_KEY = `0x${'ab'.repeat(32)}` as const;

const abi = ['nullifyingKeys', 'viewingKeys'].map((name) => ({
  type: 'function',
  name,
  stateMutability: 'view',
  inputs: [{ name: 'account', type: 'address' }],
  outputs: [{ name: '', type: name === 'viewingKeys' ? 'bytes32' : 'uint256' }],
}));

function interactor() {
  const asked: unknown[] = [];
  const publicClient = {
    readContract: (call: { args: unknown[] }) => {
      asked.push(call.args[0]);
      return Promise.resolve(5n);
    },
  };
  const rpc = new PrivateRpcInteractor({ publicClient } as never, {
    watchAddresses: [],
    ownRecord: { keystore: KEYSTORE, owner: OWNER, nullifyingKeyHash: '0x2a', viewingKey: VIEWING_KEY },
  });
  const read = (functionName: string, account: string, address = KEYSTORE): Promise<unknown> =>
    rpc.readContract({ address, abi, functionName, args: [account] } as never);
  return { read, asked };
}

describe('the owner key record on the paying end', () => {
  it('is answered on the device, without asking the RPC', async () => {
    const { read, asked } = interactor();
    expect(await read('nullifyingKeys', OWNER)).toBe(42n);
    expect(await read('viewingKeys', OWNER.toLowerCase())).toBe(VIEWING_KEY);
    expect(asked).toEqual([]);
  });

  it('is read from the chain for anyone else', async () => {
    const { read, asked } = interactor();
    expect(await read('nullifyingKeys', SHOP)).toBe(5n);
    expect(asked).toEqual([SHOP]);
  });
});

describe('a routed fetch with accounts it must never name', () => {
  const endpoints: Endpoints = { rpc: ['https://gw.example/rpc'], asp: [], relayer: ['https://gw.example/relayer'], artifacts: [], faucet: [], echo: [] };
  const build = () => {
    const sent: string[] = [];
    const recorder = new FlowRecorder(() => 0);
    const transport = { route: 'mixnet' as const, fetch: ((url) => (sent.push(String(url)), Promise.resolve(new Response('{}')))) as FetchFn };
    return { sent, recorder, fetch: createRoutedFetch({ transport, recorder, endpoints, side: 'withdraw', neverName: [OWNER] }) };
  };
  it('reads the list at every request, so an account can join it while the end is open', async () => {
    const neverName: string[] = [OWNER];
    const transport = { route: 'mixnet' as const, fetch: (() => Promise.resolve(new Response('{}'))) as FetchFn };
    const fetch = createRoutedFetch({ transport, recorder: new FlowRecorder(() => 0), endpoints, side: 'withdraw', neverName });
    const aboutShop = { method: 'POST', body: JSON.stringify({ to: SHOP }) };
    await expect(fetch('https://gw.example/rpc', aboutShop)).resolves.toBeDefined();
    neverName.push(SHOP);
    await expect(fetch('https://gw.example/rpc', aboutShop)).rejects.toBeInstanceOf(NamedAccountError);
  });

  // The account as calldata carries it: lower case, padded to 32 bytes, no 0x.
  const calldata = `0x3d9ec3d5${OWNER.slice(2).toLowerCase().padStart(64, '0')}`;
  const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });

  it.each([
    ['inside calldata', 'https://gw.example/rpc', post({ method: 'eth_call', params: [{ to: KEYSTORE, data: calldata }] })],
    ['as a checksummed address', 'https://gw.example/relayer/v1/relay/evm/97/withdrawal', post({ recipient: OWNER })],
    ['in the URL', `https://gw.example/rpc?account=${OWNER}`, undefined],
  ])('refuses a request that names the depositor %s', async (_where, url, init) => {
    const { sent, recorder, fetch } = build();
    await expect(fetch(url, init)).rejects.toBeInstanceOf(NamedAccountError);
    expect(sent).toEqual([]);
    expect(recorder.all()[0]).toMatchObject({ route: 'blocked', ok: false });
  });

  it('refuses a Request object whose own body names the depositor', async () => {
    const { sent, fetch } = build();
    const request = new Request('https://gw.example/rpc', {
      method: 'POST',
      body: JSON.stringify({ method: 'eth_call', params: [{ to: KEYSTORE, data: calldata }] }),
    });
    await expect(fetch(request)).rejects.toBeInstanceOf(NamedAccountError);
    expect(sent).toEqual([]);
  });

  it.each([
    ['a Blob', () => new Blob([calldata])],
    ['FormData', () => new FormData()],
  ])('refuses a body it cannot read (%s), since it could carry the depositor unseen', async (_kind, body) => {
    const { sent, recorder, fetch } = build();
    await expect(fetch('https://gw.example/rpc', { method: 'POST', body: body() })).rejects.toThrow(/cannot be checked/);
    expect(sent).toEqual([]);
    expect(recorder.all()[0]).toMatchObject({ route: 'blocked' });
  });

  it('reads URL-encoded and typed-array bodies', async () => {
    const { sent, fetch } = build();
    await expect(fetch('https://gw.example/relayer/v1/quote', { method: 'POST', body: new URLSearchParams({ to: OWNER }) })).rejects.toBeInstanceOf(
      NamedAccountError,
    );
    const bytes = new TextEncoder().encode(JSON.stringify({ data: calldata }));
    await expect(fetch('https://gw.example/rpc', { method: 'POST', body: new DataView(bytes.buffer) })).rejects.toBeInstanceOf(NamedAccountError);
    expect(sent).toEqual([]);
  });

  it('lets an end with nothing to hide send any body', async () => {
    const sent: string[] = [];
    const transport = { route: 'mixnet' as const, fetch: ((url) => (sent.push(String(url)), Promise.resolve(new Response('{}')))) as FetchFn };
    const fetch = createRoutedFetch({ transport, recorder: new FlowRecorder(() => 0), endpoints, side: 'deposit' });
    await fetch('https://gw.example/rpc', { method: 'POST', body: new Blob(['{}']) });
    expect(sent).toHaveLength(1);
  });

  it('lets every other request through', async () => {
    const { sent, fetch } = build();
    await fetch('https://gw.example/rpc', post({ method: 'eth_call', params: [{ to: KEYSTORE, data: `0x${SHOP.slice(2)}` }] }));
    expect(sent).toHaveLength(1);
  });
});
