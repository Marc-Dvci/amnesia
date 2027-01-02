import { decodeFunctionData, encodeEventTopics, parseAbi, parseTransaction, size, type Address, type Hex, type PublicClient } from 'viem';
import { privateKeyToAddress } from 'viem/accounts';
import { bscTestnet } from 'viem/chains';
import { describe, expect, it } from 'vitest';

import {
  AGENT_REGISTRY,
  ERC6538_REGISTRY,
  STEALTH_METADATA_KEY,
  UnknownAgentError,
  createAgentKeys,
  destinationOf,
  findPayments,
  metaAddressOf,
  nameInRecord,
  oneTimeAddress,
  parsePayee,
  readAgent,
  registerAgent,
  registrationCall,
  registrationUri,
  type AnnouncementLog,
} from '../src/index.js';

const REGISTRY = AGENT_REGISTRY[97]!;
const RELAY: Address = '0x33A55a8E365A6271302eA20F134d174786F219DF';
const TX: Hex = `0x${'ab'.repeat(32)}`;

describe('parsePayee', () => {
  it.each(['3632', ' #3632 ', 'agent 3632', 'Agent #3632', `eip155:97:${REGISTRY}:3632`])('reads %s as an agent', (text) => {
    expect(parsePayee(text, 97)).toEqual({ kind: 'agent', agentId: '3632' });
  });

  it('reads an address as an address, whatever its case', () => {
    expect(parsePayee(RELAY.toLowerCase(), 97)).toEqual({ kind: 'address', address: RELAY.toLowerCase() });
  });

  it.each(['', '0x12', 'print shop', '-3', '3.5', `eip155:56:${REGISTRY}:3632`, `eip155:97:${RELAY}:3632`])('refuses %j', (text) => {
    expect(parsePayee(text, 97)).toBeUndefined();
  });
});

describe('a one-time address', () => {
  const agent = createAgentKeys();
  const log = (made: ReturnType<typeof oneTimeAddress>, caller: Address = RELAY): AnnouncementLog => ({
    args: {
      schemeId: BigInt(made.announcement.schemeId),
      stealthAddress: made.address,
      caller,
      ephemeralPubKey: made.announcement.ephemeralPubKey,
      metadata: made.announcement.metadata,
    },
    transactionHash: TX,
  });

  it('is new every time, and is not the wallet the registry shows', () => {
    const made = [1, 2, 3].map(() => oneTimeAddress(metaAddressOf(agent)).address.toLowerCase());
    expect(new Set([...made, agent.address.toLowerCase()]).size).toBe(4);
  });

  it('is found by the agent, with the key that spends it', () => {
    const mine = oneTimeAddress(metaAddressOf(agent));
    const other = oneTimeAddress(metaAddressOf(createAgentKeys()));
    const found = findPayments([log(other), log(mine)], agent, RELAY);
    expect(found).toHaveLength(1);
    expect(found[0]!.address.toLowerCase()).toBe(mine.address.toLowerCase());
    expect(privateKeyToAddress(found[0]!.privateKey).toLowerCase()).toBe(mine.address.toLowerCase());
  });

  it('is found by nobody else', () => {
    expect(findPayments([log(oneTimeAddress(metaAddressOf(agent)))], createAgentKeys(), RELAY)).toEqual([]);
  });

  it('counts only when the relay announced it: anyone can announce a payment that never happened', () => {
    expect(findPayments([log(oneTimeAddress(metaAddressOf(agent)), agent.address as Address)], agent, RELAY)).toEqual([]);
  });

  it('skips announcements that make no sense', () => {
    const broken = log(oneTimeAddress(metaAddressOf(agent)));
    expect(
      findPayments(
        [
          { ...broken, args: { ...broken.args, ephemeralPubKey: '0x02' } },
          { ...broken, args: { ...broken.args, metadata: '0x' } },
        ],
        agent,
        RELAY,
      ),
    ).toEqual([]);
  });
});

describe('destinationOf', () => {
  const agent = createAgentKeys();
  const record = { agentId: '3632', wallet: agent.address as Address };

  it('pays an agent that publishes stealth keys at a new address, and forbids the paying end its public wallet', () => {
    const paid = destinationOf({ ...record, stealthMetaAddress: metaAddressOf(agent) });
    expect(paid.to.toLowerCase()).not.toBe(agent.address.toLowerCase());
    expect(paid.announcement?.stealthAddress.toLowerCase()).toBe(paid.to.toLowerCase());
    expect(paid.neverName).toEqual([agent.address]);
  });

  it('pays any other agent at its public wallet, with nothing to announce or to hide', () => {
    expect(destinationOf(record)).toEqual({ to: agent.address });
  });
});

describe('the registration', () => {
  it('carries the name, and the stealth keys in one piece of metadata', () => {
    const agent = createAgentKeys();
    const abi = parseAbi(['struct M { string metadataKey; bytes metadataValue; }', 'function register(string agentURI, M[] metadata) returns (uint256)']);
    const { args } = decodeFunctionData({ abi, data: registrationCall(registrationUri('Café Ülm', 'a shop'), metaAddressOf(agent)) });
    expect(nameInRecord(args[0])).toBe('Café Ülm');
    expect(args[1]).toEqual([{ metadataKey: STEALTH_METADATA_KEY, metadataValue: metaAddressOf(agent) }]);
    expect(size(metaAddressOf(agent))).toBe(66);
  });

  it('reads no name from a file on a web server, nor from broken records', () => {
    expect(nameInRecord('https://shop.test/agent.json')).toBeUndefined();
    expect(nameInRecord('data:application/json;base64,%%%')).toBeUndefined();
    expect(nameInRecord('data:application/json,{"name":"  "}')).toBeUndefined();
  });

  it('cuts a long name short, on one line', () => {
    const uri = `data:application/json,${encodeURIComponent(JSON.stringify({ name: `a\nb${'c'.repeat(200)}` }))}`;
    expect(nameInRecord(uri)).toMatch(/^a bc{57}$/);
  });
});

describe('readAgent', () => {
  const agent = createAgentKeys();
  const meta = metaAddressOf(agent);
  const client = (answers: Partial<Record<string, unknown>>) => {
    const asked: string[] = [];
    const readContract = async ({ address, functionName }: { address: Address; functionName: string }): Promise<unknown> => {
      asked.push(`${functionName} ${address}`);
      const answer = answers[functionName];
      if (answer instanceof Error) throw answer;
      return answer;
    };
    return { asked, client: { readContract } as unknown as PublicClient };
  };
  const base = { tokenURI: registrationUri('Print shop', ''), getAgentWallet: agent.address, getMetadata: '0x', stealthMetaAddressOf: '0x' };

  it("takes the stealth keys from the agent's own record", async () => {
    const { client: c, asked } = client({ ...base, getMetadata: meta });
    expect(await readAgent(c, REGISTRY, '3632')).toEqual({ agentId: '3632', wallet: agent.address, name: 'Print shop', stealthMetaAddress: meta });
    expect(asked.some((a) => a.includes(ERC6538_REGISTRY))).toBe(false);
  });

  it('or from the ones its wallet published in ERC-6538', async () => {
    const { client: c } = client({ ...base, stealthMetaAddressOf: meta });
    expect((await readAgent(c, REGISTRY, '3632')).stealthMetaAddress).toBe(meta);
  });

  it.each([
    ['of the wrong length', '0x0203'],
    ['that are not points on the curve', `0x${`02${'ff'.repeat(32)}`.repeat(2)}`],
  ])('ignores keys %s', async (_, bad) => {
    const { client: c } = client({ ...base, getMetadata: bad });
    expect(await readAgent(c, REGISTRY, '3632')).toEqual({ agentId: '3632', wallet: agent.address, name: 'Print shop' });
  });

  it('pays at the public wallet on a chain without ERC-6538', async () => {
    const { client: c } = client({ ...base, stealthMetaAddressOf: new Error('returned no data ("0x")') });
    expect((await readAgent(c, REGISTRY, '3632')).stealthMetaAddress).toBeUndefined();
  });

  it('says so when nobody holds the number, or it has no wallet', async () => {
    await expect(readAgent(client({ ...base, tokenURI: new Error('execution reverted') }).client, REGISTRY, '9')).rejects.toThrow(UnknownAgentError);
    await expect(readAgent(client({ ...base, getAgentWallet: `0x${'00'.repeat(20)}` }).client, REGISTRY, '9')).rejects.toThrow('has no payment wallet');
  });

  it('does not take a broken route for a missing agent', async () => {
    await expect(readAgent(client({ ...base, tokenURI: new Error('request timed out') }).client, REGISTRY, '9')).rejects.toThrow('timed out');
    await expect(readAgent(client({ ...base, stealthMetaAddressOf: new Error('request timed out') }).client, REGISTRY, '9')).rejects.toThrow('timed out');
  });
});

describe('registerAgent', () => {
  const keys = createAgentKeys();
  const RPC = 'https://g.test/rpc';
  const SPONSOR = 'https://sponsor.test/';
  const minted = (id: bigint, from: Address = REGISTRY) => ({
    address: from,
    topics: encodeEventTopics({
      abi: parseAbi(['event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)']),
      args: { from: `0x${'00'.repeat(20)}`, to: keys.address as Address, tokenId: id },
    }),
    data: '0x',
    blockNumber: '0x1',
    transactionHash: TX,
    transactionIndex: '0x0',
    blockHash: TX,
    logIndex: '0x0',
    removed: false,
  });

  function network(options: { sponsorable?: boolean; status?: Hex; logs?: unknown[] } = {}) {
    const sent: { url: string; method: string; params: unknown[] }[] = [];
    const answer = (method: string): unknown => {
      switch (method) {
        case 'eth_estimateGas':
          return '0x45000';
        case 'eth_getTransactionCount':
          return '0x4';
        case 'pm_isSponsorable':
          return { sponsorable: options.sponsorable ?? true };
        case 'eth_sendRawTransaction':
          return TX;
        case 'eth_getTransactionReceipt':
          return {
            status: options.status ?? '0x1',
            logs: options.logs ?? [minted(7n, RELAY), minted(3632n)],
            transactionHash: TX,
            blockNumber: '0x1',
            gasUsed: '0x1',
            cumulativeGasUsed: '0x1',
            effectiveGasPrice: '0x0',
          };
        default:
          return '0x61';
      }
    };
    const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const { id, method, params } = JSON.parse(String(init?.body)) as { id: number; method: string; params: unknown[] };
      sent.push({ url: new URL(String(input)).toString(), method, params });
      return Response.json({ jsonrpc: '2.0', id, result: answer(method) });
    };
    const run = () =>
      registerAgent({ keys, name: 'Print shop', description: '', registry: REGISTRY, chain: bscTestnet, rpcUrl: RPC, paymasterUrl: SPONSOR, fetch, pollMs: 1 });
    return { sent, run };
  }

  it('hands the sponsor a transaction at a gas price of zero, and reads the number the registry gave', async () => {
    const { sent, run } = network();
    expect(await run()).toEqual({ agentId: '3632', txHash: TX });
    const broadcast = sent.filter((s) => s.method === 'eth_sendRawTransaction');
    expect(broadcast.map((s) => s.url)).toEqual([SPONSOR]);
    const tx = parseTransaction(broadcast[0]!.params[0] as Hex);
    expect(tx).toMatchObject({ type: 'legacy', chainId: 97, to: REGISTRY.toLowerCase(), gas: (0x45000n * 120n) / 100n });
    expect(tx.gasPrice ?? 0n).toBe(0n);
  });

  it('signs with the next number of an account that has sent transactions before', async () => {
    const { sent, run } = network();
    await run();
    const broadcast = sent.find((s) => s.method === 'eth_sendRawTransaction')!;
    expect(parseTransaction(broadcast.params[0] as Hex).nonce).toBe(4);
  });

  it('signs nothing when the sponsor declines', async () => {
    const { sent, run } = network({ sponsorable: false });
    await expect(run()).rejects.toThrow('does not pay');
    expect(sent.some((s) => s.method === 'eth_sendRawTransaction')).toBe(false);
  });

  it('reports a registration that failed on chain, or gave no number', async () => {
    await expect(network({ status: '0x0' }).run()).rejects.toThrow('failed on chain');
    await expect(network({ logs: [minted(7n, RELAY)] }).run()).rejects.toThrow('gave no number');
  });
});
