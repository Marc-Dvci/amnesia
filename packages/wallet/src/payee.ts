import { isAddress, type Address } from 'viem';

/** BNB Chain's ERC-8004 identity registries, by chain: every agent has a number here. */
export const AGENT_REGISTRY: Readonly<Record<number, Address>> = {
  56: '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432',
  97: '0x8004A818BFB912233c491871b3d84c89A494BD9e',
};

/** Who a payment goes to, as a person typed it. */
export type Payee = { kind: 'address'; address: Address } | { kind: 'agent'; agentId: string };

/**
 * Reads an address or an agent's number: `0x…`, `3632`, `#3632`, `agent 3632`, or the registry's full form
 * `eip155:97:0x8004…BD9e:3632`.
 *
 * @param text - What the person typed.
 * @param chainId - The chain the payment is on. A full form that names another chain or registry is refused.
 * @returns The payee, or undefined when the text is neither.
 */
export function parsePayee(text: string, chainId: number): Payee | undefined {
  const clean = text.trim();
  if (isAddress(clean, { strict: false })) return { kind: 'address', address: clean };
  const full = /^eip155:(\d+):(0x[0-9a-fA-F]{40}):(\d+)$/.exec(clean);
  if (full) {
    const [, chain, registry, id] = full;
    if (Number(chain) !== chainId || registry!.toLowerCase() !== AGENT_REGISTRY[chainId]?.toLowerCase()) return undefined;
    return { kind: 'agent', agentId: BigInt(id!).toString() };
  }
  const number = /^(?:agent\s*)?#?\s*(\d{1,20})$/i.exec(clean);
  return number ? { kind: 'agent', agentId: BigInt(number[1]!).toString() } : undefined;
}
