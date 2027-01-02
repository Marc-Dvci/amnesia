import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { DEFAULT_CIRCUIT_MANIFEST, PoseidonHashService } from '@0xbow/privacy-pools-v2-sdk';
import { x25519 } from '@noble/curves/ed25519.js';
import { parseGwei } from 'viem';
import { describe, expect, it } from 'vitest';

import {
  BSC_TESTNET_TIP,
  chainFor,
  createAccountKeys,
  ownKeyRecord,
  parseAccountKeys,
  parseDeployment,
  pinnedCircuits,
  viewingPublicKeyOf,
  withGasHeadroom,
  type ServiceEndpoints,
} from '../src/index.js';

const seeded = (): ((n: number) => Uint8Array) => {
  let i = 1;
  return (n) => Uint8Array.from({ length: n }, () => (i++ * 37) % 251);
};

const deployment = {
  network: 'bsc-testnet',
  chainId: 97,
  accessRouterAddress: '0x568752fA8a8f55F81130a44f9A9c50636c4322Dd',
  keystoreAddress: '0xd59943fc96eE7a16Bf9C24292eAB111ce8D4a8A5',
  aspRegistryAddress: '0x9370F4837ac8fc7847A358fc16FaaD827D4e2290',
  poolAddress: '0x9710c976e29F1A1b31Fd3029519Ce4804842B4d9',
  entrypointAddress: '0x2829ad1C830Ab490B18eED9AaB7F46d8519B0ABe',
  privacyPoolRelayAddress: '0xFcAF2D5562398d4C1a27CD57De608342dDd1a011',
  deploymentBlock: 148800000,
};

describe('account keys', () => {
  it('derives a viewing public key that matches x25519', () => {
    const keys = createAccountKeys(seeded());
    const expected = `0x${Buffer.from(x25519.getPublicKey(Buffer.from(keys.viewingPrivateKey.slice(2), 'hex'))).toString('hex')}`;
    expect(keys.viewingPublicKey).toBe(expected);
    expect(viewingPublicKeyOf(keys.viewingPrivateKey)).toBe(expected);
  });

  it('gives every key its own random bytes', () => {
    const keys = createAccountKeys(seeded());
    const secrets = [keys.walletPrivateKey, keys.privateNullifyingKey, keys.privateRevocableKey, keys.viewingPrivateKey];
    expect(new Set(secrets).size).toBe(4);
  });

  it('round-trips through storage', () => {
    const keys = createAccountKeys(seeded());
    expect(parseAccountKeys(JSON.parse(JSON.stringify(keys)))).toEqual(keys);
  });

  it('refuses stored keys whose address does not match the wallet key', () => {
    const keys = createAccountKeys(seeded());
    expect(() => parseAccountKeys({ ...keys, address: '0x0000000000000000000000000000000000000001' })).toThrow('does not match');
  });

  it('refuses a malformed key', () => {
    const keys = createAccountKeys(seeded());
    expect(() => parseAccountKeys({ ...keys, privateNullifyingKey: '0x1234' })).toThrow('32-byte');
  });
});

describe('deployment', () => {
  it('accepts a complete record', () => {
    expect(parseDeployment(deployment)).toEqual(deployment);
  });

  it.each([
    ['a bad address', { poolAddress: '0x12' }],
    ['an unknown network', { network: 'mainnet' }],
    ['a negative block', { deploymentBlock: -1 }],
  ])('refuses %s', (_name, patch) => {
    expect(() => parseDeployment({ ...deployment, ...patch })).toThrow();
  });

  it('uses BSC testnet chain metadata with the session RPC', () => {
    const chain = chainFor(parseDeployment(deployment), 'https://gw.example/rpc');
    expect(chain.id).toBe(97);
    expect(chain.rpcUrls.default.http).toEqual(['https://gw.example/rpc']);
  });

  it("offers the price BNB Chain's own testnet nodes ask for, so that no transaction depends on one public node", () => {
    const chain = chainFor(parseDeployment(deployment), 'https://gw.example/rpc');
    expect(chain.fees?.maxPriorityFeePerGas).toBeGreaterThanOrEqual(parseGwei('0.1'));
  });

  it('gives a visitor enough BNB to register, deposit and take the deposit back at that price', () => {
    const script = readFileSync(fileURLToPath(new URL('../../../deploy/cloudrun.sh', import.meta.url)), 'utf8');
    const drip = BigInt(/FAUCET_DRIP_WEI: "(\d+)"/.exec(script)![1]!);
    // Gas of the four transactions of a deposit, the most any of the saved runs used, then of a ragequit with its margin.
    const gas = 882_000n + (515_448n * 11n) / 10n;
    expect(drip).toBeGreaterThan(gas * BSC_TESTNET_TIP);
  });

  it("uses BNB Chain's own metadata for the production pool, without the testnet's fixed tip", () => {
    const chain = chainFor(parseDeployment({ ...deployment, network: 'bsc-mainnet', chainId: 56 }), 'https://rpc.example');
    expect(chain.id).toBe(56);
    expect(chain.rpcUrls.default.http).toEqual(['https://rpc.example']);
    expect(chain.fees).toBeUndefined();
  });
});

describe('the published testnet services', () => {
  it('scan the pool in one query for as long as the chain lives, not in more of them every day', () => {
    const path = fileURLToPath(new URL('../../../deploy/deployments/bsc-testnet.services.json', import.meta.url));
    const services = JSON.parse(readFileSync(path, 'utf8')) as ServiceEndpoints;
    const blocksInTenYears = (10 * 365 * 86_400) / 0.45;
    expect(services.logsChunkBlocks).toBeGreaterThan(blocksInTenYears);
  });
});

describe('pinnedCircuits', () => {
  it('keeps every published digest and writes it the way the session builder accepts', () => {
    const { transact_1x2: pinned } = pinnedCircuits();
    const published = DEFAULT_CIRCUIT_MANIFEST.transact_1x2!;
    expect(pinned!.provingKey).toBe(published.provingKey);
    expect(pinned!.provingKeySha256).toBe(`0x${published.provingKeySha256}`);
    expect(Object.keys(pinnedCircuits())).toEqual(Object.keys(DEFAULT_CIRCUIT_MANIFEST));
  });
});

describe('ownKeyRecord', () => {
  it('derives the registry entry from the keys: Poseidon of the nullifying key, and the viewing key', async () => {
    const keys = createAccountKeys(seeded());
    const poseidon = await PoseidonHashService.create();
    const record = await ownKeyRecord(deployment.keystoreAddress as `0x${string}`, keys);
    expect(record).toEqual({
      keystore: deployment.keystoreAddress,
      owner: keys.address,
      nullifyingKeyHash: poseidon.hash([keys.privateNullifyingKey]),
      viewingKey: keys.viewingPublicKey,
    });
  });
});

describe('withGasHeadroom', () => {
  const rpc =
    (result: unknown, status = 200) =>
    () =>
      Promise.resolve(Response.json({ jsonrpc: '2.0', id: 1, result }, { status }));
  const call = (method: string) => ({ method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: [] }) });

  it('adds ten percent to a gas estimate', async () => {
    const response = await withGasHeadroom(rpc('0x8a5a0'))('https://rpc.test', call('eth_estimateGas'));
    expect(await response.json()).toEqual({ jsonrpc: '2.0', id: 1, result: '0x982fc' });
    expect(BigInt('0x982fc')).toBe((566_688n * 110n) / 100n);
  });

  it('leaves every other answer as it came', async () => {
    const response = await withGasHeadroom(rpc('0x61'))('https://rpc.test', call('eth_chainId'));
    expect(await response.json()).toMatchObject({ result: '0x61' });
  });

  it('leaves errors and odd answers alone', async () => {
    expect((await withGasHeadroom(rpc('0x10', 500))('https://rpc.test', call('eth_estimateGas'))).status).toBe(500);
    expect(await (await withGasHeadroom(rpc(null))('https://rpc.test', call('eth_estimateGas'))).json()).toMatchObject({ result: null });
  });
});
