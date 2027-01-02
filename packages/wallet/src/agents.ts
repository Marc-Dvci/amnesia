/**
 * Paying an AI agent by its number.
 *
 * BNB Chain's agents are listed in the ERC-8004 identity registry: a number, an owner and the wallet the agent is
 * paid at, all public. Paying that wallet from the pool hides who paid, and still shows the whole chain who was
 * paid, each time. An agent that publishes a stealth meta-address (ERC-5564) is paid at an address made for that one
 * payment instead: the announcement beside it lets the agent find the money, and tells nobody else whose it is.
 */
import {
  SCHEME_CANONICAL,
  deriveStealthAddress,
  deriveStealthPrivateKey,
  generateEphemeralKeyPair,
  resolveRecipient,
  scanAnnouncement,
  toStealthAnnouncementFields,
  type Announcement,
  type CompressedPubKey,
  type Hex as StealthHex,
  type Scalar32,
} from '@0xbow/privacy-pools-v2-sdk/stealth';
import type { StealthAnnouncement } from '@amnesia/mixnet';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { concat, encodeFunctionData, parseAbi, parseAbiItem, size, slice, zeroAddress, type Address, type Hex, type PublicClient } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

import type { AgentKeys } from './keys.js';

/** ERC-6538: a registry where any account can publish its stealth meta-address. The same address on every chain. */
export const ERC6538_REGISTRY: Address = '0x6538E6bf4B0eBd30A8Ea093027Ac2422ce5d6538';
/** ERC-5564: where stealth payments are announced. The same address on every chain. */
export const ERC5564_ANNOUNCER: Address = '0x55649E01B5Df198D18D95b5cc5051630cfD45564';
/** The registry's metadata key an agent publishes its meta-address under: spending key, then viewing key. */
export const STEALTH_METADATA_KEY = 'stealthMetaAddress';

/** ERC-5564 scheme 1, secp256k1 with view tags, as the two registries number it. */
const SCHEME = 1n;
/** Two compressed secp256k1 keys. */
const META_ADDRESS_BYTES = 66;

const IDENTITY = parseAbi([
  'struct MetadataEntry { string metadataKey; bytes metadataValue; }',
  'function register(string agentURI, MetadataEntry[] metadata) returns (uint256 agentId)',
  'function getAgentWallet(uint256 agentId) view returns (address)',
  'function getMetadata(uint256 agentId, string metadataKey) view returns (bytes)',
  'function tokenURI(uint256 agentId) view returns (string)',
]);
const META_REGISTRY = parseAbi(['function stealthMetaAddressOf(address registrant, uint256 schemeId) view returns (bytes)']);

/** ERC-5564's announcement event. */
export const ANNOUNCEMENT = parseAbiItem(
  'event Announcement(uint256 indexed schemeId, address indexed stealthAddress, address indexed caller, bytes ephemeralPubKey, bytes metadata)',
);

/** An agent as the registry describes it. */
export interface AgentRecord {
  agentId: string;
  /** Where the agent is paid, in public. */
  wallet: Address;
  /** The agent's name, when its record is written on the chain itself. */
  name?: string;
  /** Spending and viewing keys, when the agent takes stealth payments. */
  stealthMetaAddress?: Hex;
}

/** One payment an agent found with its own keys. */
export interface FoundPayment {
  address: Address;
  txHash: Hex;
  /** The key that spends it, which only the agent can compute. */
  privateKey: Hex;
}

/** Thrown when the registry has no agent with this number, or the agent has nowhere to be paid. */
export class UnknownAgentError extends Error {
  constructor(agentId: string, reason: string) {
    super(`Agent ${agentId} ${reason}`);
    this.name = 'UnknownAgentError';
  }
}

const publicKeyOf = (privateKey: Hex): Hex => `0x${bytesToHex(secp256k1.getPublicKey(hexToBytes(privateKey.slice(2)), true))}`;

/** The agent's stealth meta-address, as ERC-6538 stores it for scheme 1: spending key, then viewing key. */
export function metaAddressOf(keys: Pick<AgentKeys, 'spendingPrivateKey' | 'viewingPrivateKey'>): Hex {
  return concat([publicKeyOf(keys.spendingPrivateKey), publicKeyOf(keys.viewingPrivateKey)]);
}

/** The name in a registration file written on the chain as a `data:` URI. Any other URI is left alone. */
export function nameInRecord(uri: string): string | undefined {
  const match = /^data:application\/json(?:;charset=[\w-]+)?(;base64)?,(.*)$/is.exec(uri);
  if (!match) return undefined;
  try {
    const text = match[1] ? new TextDecoder().decode(Uint8Array.from(atob(match[2]!), (c) => c.charCodeAt(0))) : decodeURIComponent(match[2]!);
    const { name } = JSON.parse(text) as { name?: unknown };
    // A stranger wrote this name: one short line of it is all the wallet shows.
    return typeof name === 'string' && name.trim() ? name.replace(/\s+/g, ' ').trim().slice(0, 60) : undefined;
  } catch {
    return undefined;
  }
}

/** Whether these bytes are a usable scheme 1 meta-address: two points on the curve. */
function isMetaAddress(value: Hex): boolean {
  if (size(value) !== META_ADDRESS_BYTES) return false;
  try {
    resolveRecipient(recipientOf(value));
    return true;
  } catch {
    return false;
  }
}

const recipientOf = (meta: Hex) => ({
  kind: 'canonical' as const,
  spendingPubKey: slice(meta, 0, 33).toLowerCase() as unknown as StealthHex,
  viewingPubKey: slice(meta, 33, 66).toLowerCase() as unknown as StealthHex,
});

/**
 * Reads an agent's record: its payment wallet, its name, and its stealth meta-address, from the agent's own metadata
 * or from the one its wallet published in ERC-6538.
 *
 * The registration file is read only when it is written on the chain. A file on a web server is never fetched: that
 * server would learn that somebody is about to pay this agent.
 *
 * @param client - A client on the paying end's tunnel.
 * @throws {UnknownAgentError} When there is no such agent, or it has no payment wallet.
 */
export async function readAgent(client: PublicClient, registry: Address, agentId: string): Promise<AgentRecord> {
  const id = BigInt(agentId);
  const read = { address: registry, abi: IDENTITY } as const;
  const uri = await client.readContract({ ...read, functionName: 'tokenURI', args: [id] }).catch((error: unknown) => {
    // The registry reverts for a number nobody holds. Anything else is the network's failure, not the agent's.
    if (/revert/i.test(String(error))) throw new UnknownAgentError(agentId, 'is not in the registry.');
    throw error;
  });
  const [wallet, published] = await Promise.all([
    client.readContract({ ...read, functionName: 'getAgentWallet', args: [id] }),
    client.readContract({ ...read, functionName: 'getMetadata', args: [id, STEALTH_METADATA_KEY] }),
  ]);
  if (wallet === zeroAddress) throw new UnknownAgentError(agentId, 'has no payment wallet in the registry.');
  const meta = isMetaAddress(published)
    ? published
    : await client
        .readContract({ address: ERC6538_REGISTRY, abi: META_REGISTRY, functionName: 'stealthMetaAddressOf', args: [wallet, SCHEME] })
        // A chain without the ERC-6538 registry answers with no data: the agent is then paid at its wallet.
        .catch((error: unknown) => {
          if (/returned no data|revert/i.test(String(error))) return '0x' as Hex;
          throw error;
        });
  return { agentId, wallet, name: nameInRecord(uri), ...(isMetaAddress(meta) ? { stealthMetaAddress: meta } : {}) };
}

/**
 * Makes a one-time address for an agent, with the announcement only that agent can recognise.
 *
 * Every call gives another address, from fresh randomness.
 */
export function oneTimeAddress(stealthMetaAddress: Hex): { address: Address; announcement: StealthAnnouncement } {
  const derivation = deriveStealthAddress(resolveRecipient(recipientOf(stealthMetaAddress)), generateEphemeralKeyPair(SCHEME_CANONICAL), SCHEME_CANONICAL);
  return { address: derivation.stealthAddress as unknown as Address, announcement: toStealthAnnouncementFields(derivation) as StealthAnnouncement };
}

/** Where a payment to an agent goes, and what the end that pays must not say. */
export interface Destination {
  to: Address;
  /** Set for a one-time address: what the relayer publishes beside the payment. */
  announcement?: StealthAnnouncement;
  /** The agent's public wallet, when the payment goes elsewhere: naming it would undo the one-time address. */
  neverName?: Address[];
}

/** An address of its own for this payment when the agent publishes keys for it, and its public wallet otherwise. */
export function destinationOf(record: AgentRecord): Destination {
  if (!record.stealthMetaAddress) return { to: record.wallet };
  const { address, announcement } = oneTimeAddress(record.stealthMetaAddress);
  return { to: address, announcement, neverName: [record.wallet] };
}

/** One `Announcement` log. */
export interface AnnouncementLog {
  args: { schemeId?: bigint; stealthAddress?: Address; caller?: Address; ephemeralPubKey?: Hex; metadata?: Hex };
  transactionHash: Hex | null;
}

/**
 * Finds an agent's payments among everybody's announcements, with the agent's own keys.
 *
 * @param announcer - The only contract believed: the pool's relay. Anybody can announce a payment that never
 * happened; the relay announces an address only in the transaction that pays it.
 */
export function findPayments(logs: readonly AnnouncementLog[], keys: AgentKeys, announcer: Address): FoundPayment[] {
  const spendingPublicKey = publicKeyOf(keys.spendingPrivateKey) as unknown as CompressedPubKey;
  const viewingPrivateKey = keys.viewingPrivateKey as unknown as Scalar32;
  return logs.flatMap((log) => {
    const { schemeId, stealthAddress, caller, ephemeralPubKey, metadata } = log.args;
    if (schemeId !== SCHEME || !stealthAddress || !ephemeralPubKey || !metadata || size(metadata) < 1 || !log.transactionHash) return [];
    if (caller?.toLowerCase() !== announcer.toLowerCase()) return [];
    const announcement = {
      schemeId: SCHEME_CANONICAL,
      stealthAddress: stealthAddress.toLowerCase(),
      ephemeralPubKey: ephemeralPubKey.toLowerCase(),
      viewTag: Number.parseInt(slice(metadata, 0, 1).slice(2), 16),
    } as unknown as Announcement;
    if (!scanAnnouncement(announcement, { scheme: SCHEME_CANONICAL, viewingPrivateKey, spendingPublicKey })) return [];
    const privateKey = deriveStealthPrivateKey(announcement as Parameters<typeof deriveStealthPrivateKey>[0], {
      scheme: SCHEME_CANONICAL,
      viewingPrivateKey,
      spendingPrivateKey: keys.spendingPrivateKey as unknown as Scalar32,
    }) as unknown as Hex;
    return [{ address: privateKeyToAccount(privateKey).address, txHash: log.transactionHash, privateKey }];
  });
}

/** The registration file, written on the chain with the agent itself, so that nobody has to host it. */
export function registrationUri(name: string, description: string): string {
  const file = {
    type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
    name,
    description,
    image: '',
    services: [],
    x402Support: false,
    active: true,
  };
  return `data:application/json;base64,${btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(file))))}`;
}

/** The call that registers an agent together with its stealth meta-address, in one transaction. */
export function registrationCall(uri: string, stealthMetaAddress: Hex): Hex {
  return encodeFunctionData({
    abi: IDENTITY,
    functionName: 'register',
    args: [uri, [{ metadataKey: STEALTH_METADATA_KEY, metadataValue: stealthMetaAddress }]],
  });
}
