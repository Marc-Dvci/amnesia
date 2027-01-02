import { x25519 } from '@noble/curves/ed25519.js';
import { bytesToHex, hexToBytes, randomBytes } from '@noble/hashes/utils.js';
import type { Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

/** Privacy Pools protocol keys: nullifying, revocable and viewing keys. */
export interface ProtocolKeyMaterial {
  privateNullifyingKey: Hex;
  privateRevocableKey: Hex;
  viewingPrivateKey: Hex;
  viewingPublicKey: Hex;
}

/** A pool account: an EVM key that deposits and pays gas, plus its protocol keys. */
export interface AccountKeys extends ProtocolKeyMaterial {
  walletPrivateKey: Hex;
  address: Hex;
}

const hex32 = (bytes: Uint8Array): Hex => `0x${bytesToHex(bytes)}`;

/**
 * Derives the x25519 viewing public key from its private key.
 *
 * @param viewingPrivateKey - 32-byte hex key.
 */
export function viewingPublicKeyOf(viewingPrivateKey: Hex): Hex {
  return hex32(x25519.getPublicKey(hexToBytes(viewingPrivateKey.slice(2))));
}

/**
 * Creates fresh protocol keys from the platform's secure random source.
 *
 * @param random - Source of random bytes; injected in tests.
 */
export function createProtocolKeys(random: (n: number) => Uint8Array = randomBytes): ProtocolKeyMaterial {
  const viewingPrivateKey = hex32(random(32));
  return {
    privateNullifyingKey: hex32(random(32)),
    privateRevocableKey: hex32(random(32)),
    viewingPrivateKey,
    viewingPublicKey: viewingPublicKeyOf(viewingPrivateKey),
  };
}

/**
 * Creates a fresh account: an EVM key and protocol keys.
 *
 * @param random - Source of random bytes; injected in tests.
 */
export function createAccountKeys(random: (n: number) => Uint8Array = randomBytes): AccountKeys {
  const walletPrivateKey = hex32(random(32));
  return {
    walletPrivateKey,
    address: privateKeyToAccount(walletPrivateKey).address,
    ...createProtocolKeys(random),
  };
}

/**
 * Checks keys read back from storage.
 *
 * @throws {Error} When a key is malformed or the stored address or viewing key does not match.
 */
export function parseAccountKeys(raw: unknown): AccountKeys {
  if (raw === null || typeof raw !== 'object') throw new Error('account keys must be an object');
  const r = raw as Record<string, unknown>;
  const key = (name: string): Hex => {
    const v = r[name];
    if (typeof v !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(v)) throw new Error(`${name} must be a 32-byte hex key`);
    return v as Hex;
  };
  const walletPrivateKey = key('walletPrivateKey');
  const viewingPrivateKey = key('viewingPrivateKey');
  const keys: AccountKeys = {
    walletPrivateKey,
    address: privateKeyToAccount(walletPrivateKey).address,
    privateNullifyingKey: key('privateNullifyingKey'),
    privateRevocableKey: key('privateRevocableKey'),
    viewingPrivateKey,
    viewingPublicKey: viewingPublicKeyOf(viewingPrivateKey),
  };
  if (typeof r.address === 'string' && r.address.toLowerCase() !== keys.address.toLowerCase()) {
    throw new Error('stored address does not match the wallet key');
  }
  if (typeof r.viewingPublicKey === 'string' && r.viewingPublicKey.toLowerCase() !== keys.viewingPublicKey.toLowerCase()) {
    throw new Error('stored viewing public key does not match the viewing private key');
  }
  return keys;
}

/** An agent's own keys. */
export interface AgentKeys {
  walletPrivateKey: Hex;
  address: Hex;
  spendingPrivateKey: Hex;
  viewingPrivateKey: Hex;
}

/** Fresh agent keys: a wallet, and a pair for stealth payments. */
export function createAgentKeys(random: (n: number) => Uint8Array = randomBytes): AgentKeys {
  const walletPrivateKey = hex32(random(32));
  return {
    walletPrivateKey,
    address: privateKeyToAccount(walletPrivateKey).address,
    spendingPrivateKey: hex32(random(32)),
    viewingPrivateKey: hex32(random(32)),
  };
}
