import { CryptoService, HttpASPDataProvider, MerkleService, PoseidonHashService, type IHTTPClient } from '@0xbow/privacy-pools-v2-sdk';
import { toHex, type Hex } from 'viem';
import { beforeAll, describe, expect, it } from 'vitest';

import { AspService } from '../src/asp.js';
import { ChainIndexer } from '../src/indexer.js';
import { ABIS, DEPLOYMENT, FakeUpstream, NATIVE, rawLog } from './fixtures.js';

const ASP_KEY = `0x${'42'.repeat(32)}` as Hex;
const POSTMAN = `0x${'07'.repeat(32)}` as Hex;
const crypto = new CryptoService();
let hash: PoseidonHashService;

beforeAll(async () => {
  hash = await PoseidonHashService.create();
});

interface Deposit {
  noteAddressHash: Hex;
  tokenId: Hex;
  value: Hex;
  depositSecret: Hex;
  metadata: Hex;
}

const depositPayload = (n: number): Deposit => ({
  noteAddressHash: toHex(1000n + BigInt(n), { size: 32 }),
  tokenId: NATIVE,
  value: toHex(10n ** 16n),
  depositSecret: toHex(2000n + BigInt(n), { size: 32 }),
  metadata: '0x00',
});

/** Encrypts a deposit payload to the ASP exactly as the SDK's deposit flow does (`encodeASPCipherText`). */
function encryptToAsp(payload: Deposit, aspPublicKey: Hex): Hex {
  const ephemeral = crypto.generateEphemeralKeyPair();
  const shared = crypto.ecdh(ephemeral.privateKey, aspPublicKey);
  const encrypted = crypto.encrypt(new TextEncoder().encode(JSON.stringify(payload)), shared);
  return `0x${ephemeral.publicKey.slice(2)}${encrypted.slice(2)}` as Hex;
}

/** The label the SDK derives for a deposit: Poseidon(Poseidon(noteAddressHash, tokenId, value, metadata), depositSecret). */
function sdkLabel(p: Deposit): Hex {
  const pre = hash.hash([p.noteAddressHash, p.tokenId, p.value, p.metadata]);
  return hash.hash([pre, p.depositSecret]) as Hex;
}

function setup(count: number, opts: { publishedRoot?: bigint; now?: number; foreign?: boolean } = {}) {
  const probe = new AspService({
    indexer: {} as ChainIndexer,
    deployment: DEPLOYMENT,
    rpcUrl: 'http://unused',
    aspPrivateKey: ASP_KEY,
    postmanKey: POSTMAN,
    approvalDelaySec: 30,
  });
  const logs = Array.from({ length: count }, (_, i) =>
    rawLog(
      ABIS.registry,
      'LabelRegistered',
      { _ciphertext: encryptToAsp(depositPayload(i), opts.foreign && i === 0 ? (`0x${'99'.repeat(32)}` as Hex) : probe.publicKey) },
      { address: DEPLOYMENT.aspRegistryAddress, block: 101 + i, tx: toHex(BigInt(i + 1), { size: 32 }), index: 0 },
    ),
  );
  if (opts.publishedRoot !== undefined) {
    logs.push(
      rawLog(
        ABIS.registry,
        'ASPRootUpdated',
        { _root: opts.publishedRoot, _ipfsCID: '0x01' },
        { address: DEPLOYMENT.aspRegistryAddress, block: 150, tx: `0x${'f0'.repeat(32)}`, index: 0 },
      ),
    );
  }
  const upstream = new FakeUpstream(160n, logs);
  const indexer = new ChainIndexer(upstream.asUpstream(), DEPLOYMENT);
  const published: bigint[] = [];
  const asp = new AspService({
    indexer,
    deployment: DEPLOYMENT,
    rpcUrl: 'http://unused',
    aspPrivateKey: ASP_KEY,
    postmanKey: POSTMAN,
    approvalDelaySec: 30,
    now: () => opts.now ?? 10_000_000,
    publishRoot: (root) => {
      published.push(root);
      return Promise.resolve();
    },
  });
  return { asp, indexer, published };
}

async function rootOf(labels: Hex[]): Promise<bigint> {
  const merkle = new MerkleService({ hashService: hash });
  return BigInt(await merkle.computeRoot(labels.map((l) => hash.hash([l]) as Hex)));
}

function sdkClientOver(asp: AspService): HttpASPDataProvider {
  const http: IHTTPClient = {
    get: <T>(url: string) => {
      const path = new URL(url).pathname;
      if (path.endsWith('/association-set/root')) return Promise.resolve(asp.rootResponse() as T);
      if (path.endsWith('/association-set/leaves')) return Promise.resolve(asp.leavesResponse() as T);
      if (path.endsWith('/public-key')) return Promise.resolve(asp.publicKeyResponse() as T);
      const label = /\/labels\/(\d+)\/status$/.exec(path);
      if (label?.[1]) return Promise.resolve(asp.statusOf(label[1]) as T);
      return Promise.reject(new Error(`unexpected ${url}`));
    },
    post: () => Promise.reject(new Error('unexpected post')),
    getBinary: () => Promise.reject(new Error('unexpected binary')),
  };
  return new HttpASPDataProvider({ aspUrl: 'https://gateway.test/asp', chainId: 97, entrypointAddress: DEPLOYMENT.entrypointAddress, httpClient: http });
}

describe('AspService', () => {
  it('recovers the same label the SDK derives from an encrypted deposit', async () => {
    const { asp } = setup(1);
    await asp.start();
    await asp.tick();
    expect(asp.leavesResponse().leaves).toEqual([BigInt(hash.hash([sdkLabel(depositPayload(0))])).toString()]);
  });

  it('publishes one root for every deposit older than the delay, in chain order', async () => {
    const { asp, published } = setup(3);
    await asp.start();
    await asp.tick();
    expect(published).toEqual([await rootOf([0, 1, 2].map((i) => sdkLabel(depositPayload(i))))]);
    expect(asp.stats()).toMatchObject({ labels: 3, approved: 3 });
  });

  it('waits for the delay before approving a deposit', async () => {
    const { asp, published } = setup(2, { now: 101_000 + 10_000 });
    await asp.start();
    await asp.tick();
    expect(published).toEqual([]);
    expect(asp.statusOf(BigInt(sdkLabel(depositPayload(0))).toString())).toEqual({ status: 'pending' });
  });

  it('after a restart, keeps the deposits the published root already covers', async () => {
    const covered = await rootOf([0, 1].map((i) => sdkLabel(depositPayload(i))));
    const { asp, published } = setup(3, { publishedRoot: covered, now: 0 });
    await asp.start();
    expect(asp.stats()).toMatchObject({ approved: 2, publishedRoot: covered.toString() });
    await asp.tick();
    expect(published).toEqual([]);
  });

  it('skips a deposit encrypted to another ASP key', async () => {
    const { asp } = setup(2, { foreign: true });
    await asp.start();
    await asp.tick();
    expect(asp.stats()).toMatchObject({ labels: 1, undecryptable: 1 });
  });

  it('answers status by label or by leaf, and unknown for anything else', async () => {
    const { asp } = setup(1);
    await asp.start();
    await asp.tick();
    const label = sdkLabel(depositPayload(0));
    expect(asp.statusOf(BigInt(label).toString())).toEqual({ status: 'approved' });
    expect(asp.statusOf(BigInt(hash.hash([label])).toString())).toEqual({ status: 'approved' });
    expect(asp.statusOf('12345')).toEqual({ status: 'unknown' });
  });

  it('serves root, leaves, key and status the SDK reads, with leaves that hash to the root', async () => {
    const { asp } = setup(2);
    await asp.start();
    await asp.tick();
    const client = sdkClientOver(asp);
    const [root, leaves, key] = await Promise.all([client.getRoot(), client.getLeaves(), client.getASPPublicKey()]);
    expect(BigInt(root)).toBe(await rootOf([0, 1].map((i) => sdkLabel(depositPayload(i)))));
    expect(leaves).toHaveLength(2);
    expect(key.toLowerCase()).toBe(asp.publicKey.toLowerCase());
    expect((await client.getLabelStatus(sdkLabel(depositPayload(1)))).status).toBe('approved');
  });

  it('maps a deposit transaction to its label for the linker', async () => {
    const { asp } = setup(1);
    await asp.start();
    expect(asp.labelOfDeposit(toHex(1n, { size: 32 }))).toBe(sdkLabel(depositPayload(0)));
    expect(asp.labelOfDeposit(toHex(9n, { size: 32 }))).toBeUndefined();
  });
});
