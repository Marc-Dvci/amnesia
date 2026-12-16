import { encodeAbiParameters, encodeEventTopics, getAbiItem, toHex, type Abi, type Address, type Hex } from 'viem';

import type { GatewayDeployment } from '../src/config.js';
import { ASP_REGISTRY_EVENTS, ENTRYPOINT_EVENTS, KEYSTORE_EVENTS, POOL_VAULT_EVENTS, RELAY_EVENTS } from '../src/events.js';
import type { RawLog, UpstreamRpc } from '../src/upstream.js';

export const DEPLOYMENT: GatewayDeployment = {
  chainId: 97,
  poolAddress: '0x9710c976e29F1A1b31Fd3029519Ce4804842B4d9',
  entrypointAddress: '0x2829ad1C830Ab490B18eED9AaB7F46d8519B0ABe',
  keystoreAddress: '0xd59943fc96eE7a16Bf9C24292eAB111ce8D4a8A5',
  aspRegistryAddress: '0x9370F4837ac8fc7847A358fc16FaaD827D4e2290',
  privacyPoolRelayAddress: '0xFcAF2D5562398d4C1a27CD57De608342dDd1a011',
  deploymentBlock: 100,
};

export const NATIVE: Address = '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';

/**
 * Encodes one event into the raw log an RPC would return.
 *
 * @param abi - The contract's event ABI.
 * @param name - Event name.
 * @param args - Event arguments by name.
 */
export function rawLog(
  abi: Abi,
  name: string,
  args: Record<string, unknown>,
  at: { address: Address; block: number; tx: Hex; index: number },
): RawLog {
  const item = getAbiItem({ abi, name }) as unknown as { inputs: { name: string; type: string; indexed?: boolean }[] };
  const topics = encodeEventTopics({ abi, eventName: name, args } as never) as Hex[];
  const dataInputs = item.inputs.filter((i) => !i.indexed);
  const data = encodeAbiParameters(
    dataInputs as never,
    dataInputs.map((i) => args[i.name]) as never,
  );
  return {
    address: at.address,
    topics,
    data,
    blockNumber: toHex(at.block),
    transactionHash: at.tx,
    logIndex: toHex(at.index),
  };
}

export const ABIS = {
  pool: POOL_VAULT_EVENTS as Abi,
  keystore: KEYSTORE_EVENTS as Abi,
  entrypoint: ENTRYPOINT_EVENTS as Abi,
  registry: ASP_REGISTRY_EVENTS as Abi,
  relay: RELAY_EVENTS as Abi,
};

/** An upstream that serves a fixed chain: a head block and a list of logs. */
export class FakeUpstream {
  readonly calls: string[] = [];
  constructor(
    public head: bigint,
    public logsList: RawLog[],
    private readonly blockTimeMs = (block: bigint): number => Number(block) * 1000,
  ) {}

  asUpstream(): UpstreamRpc {
    return {
      url: 'fake://upstream',
      call: () => Promise.reject(new Error('not used')),
      forward: (body: string) => {
        this.calls.push(body);
        return Promise.resolve({ status: 200, text: JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x61' }) });
      },
      blockNumber: () => Promise.resolve(this.head),
      blockTime: (block: bigint) => Promise.resolve(this.blockTimeMs(block)),
      logs: (_addresses: readonly Hex[], from: bigint, to: bigint) =>
        Promise.resolve(this.logsList.filter((l) => BigInt(l.blockNumber) >= from && BigInt(l.blockNumber) <= to)),
    } as unknown as UpstreamRpc;
  }
}
