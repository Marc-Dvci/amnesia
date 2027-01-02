import { describe, expect, it } from 'vitest';

import { MixnetHttpClient, classify, type Endpoints, type FetchFn, type StealthAnnouncement } from '../src/index.js';

const RELAY = 'https://relayer.test/v1/relay/evm/97/withdrawal';
const announcement: StealthAnnouncement = {
  schemeId: '0x1',
  stealthAddress: '0x1111111111111111111111111111111111111111',
  ephemeralPubKey: `0x02${'ab'.repeat(32)}`,
  metadata: '0x7f',
};

function recording(answer: () => Response = () => Response.json({ txHash: '0xfeed' })) {
  const sent: { url: string; body: Record<string, unknown> }[] = [];
  const fetch: FetchFn = async (input, init) => {
    sent.push({ url: String(input), body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
    return answer();
  };
  return { sent, client: new MixnetHttpClient({ fetch }) };
}

describe('MixnetHttpClient.announcing', () => {
  it('sends the withdrawal to the relayer with its announcement, and leaves its own fields alone', async () => {
    const { sent, client } = recording();
    await client.announcing(announcement, () => client.post(RELAY, { proof: 'p', noteData: [] }));
    expect(sent).toEqual([{ url: 'https://relayer.test/v1/relay/evm/97/relay-and-announce', body: { proof: 'p', noteData: [], announcement } }]);
  });

  it('touches no other request made meanwhile', async () => {
    const { sent, client } = recording();
    await client.announcing(announcement, async () => {
      await client.post('https://relayer.test/v1/quote/evm/97/send', { amount: '1' });
      await client.post('https://relayer.test/v1/relay/evm/97/transfer', { proof: 'p' });
    });
    expect(sent.map((s) => s.url)).toEqual(['https://relayer.test/v1/quote/evm/97/send', 'https://relayer.test/v1/relay/evm/97/transfer']);
    expect(sent.some((s) => 'announcement' in s.body)).toBe(false);
  });

  it('forgets the announcement afterwards, also when the relay failed: the next withdrawal is a plain one', async () => {
    let fail = true;
    const { sent, client } = recording(() => (fail ? new Response('no', { status: 400 }) : Response.json({ txHash: '0xfeed' })));
    await expect(client.announcing(announcement, () => client.post(RELAY, {}))).rejects.toThrow();
    fail = false;
    await client.post(RELAY, { proof: 'next' });
    expect(sent.at(-1)).toEqual({ url: RELAY, body: { proof: 'next' } });
  });
});

describe('classify, for agents', () => {
  const registry = '0x8004A818BFB912233c491871b3d84c89A494BD9e';
  const endpoints: Endpoints = {
    rpc: ['https://g.test/rpc'],
    asp: [],
    relayer: [],
    artifacts: [],
    faucet: [],
    echo: [],
    paymaster: ['https://sponsor.test'],
    agentRegistries: [registry],
  };
  const call = (method: string, params: unknown[] = []) => JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });

  it.each([
    ['a registry read', 'https://g.test/rpc', call('eth_call', [{ to: registry.toLowerCase(), data: '0x' }, 'latest']), 'rpc.agent'],
    ['a registry read inside a batch', 'https://g.test/rpc', `[${call('eth_chainId')},${call('eth_call', [{ to: registry }])}]`, 'rpc.agent'],
    ['a read of another contract', 'https://g.test/rpc', call('eth_call', [{ to: `0x${'22'.repeat(20)}` }]), 'rpc.read'],
    ['a log scan of the registry', 'https://g.test/rpc', call('eth_getLogs', [{ address: registry }]), 'rpc.logs'],
    ['the question to the sponsor', 'https://sponsor.test/', call('pm_isSponsorable', [{}]), 'paymaster.ask'],
    ['the sponsored transaction', 'https://sponsor.test/', call('eth_sendRawTransaction', ['0x']), 'paymaster.send'],
  ])('names %s', (_, url, body, kind) => {
    expect(classify(url, body, endpoints).kind).toBe(kind);
  });
});
