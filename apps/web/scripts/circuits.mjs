// Copies the circuit files the wallet proves with into public/circuits, named by content id.
// Source: PP_MONOREPO_DIR when set (packages/circuits/build), else the SDK's public IPFS gateway.
// Every file is checked against the SHA-256 pinned in the SDK's own manifest before it is written.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { DEFAULT_CIRCUIT_MANIFEST } from '@0xbow/privacy-pools-v2-sdk';

/** Deposit, pay an address with change, pay it all, pay another pool account. */
export const CIRCUITS = ['deposit', 'transact_1x1', 'transact_1x2'];

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'circuits');
const monorepo = process.env.PP_MONOREPO_DIR;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function read(circuit, file, cid) {
  if (monorepo) return readFileSync(join(monorepo, 'packages', 'circuits', 'build', circuit, file));
  const response = await fetch(`https://ipfs.io/ipfs/${cid}`);
  if (!response.ok) throw new Error(`${cid}: HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

mkdirSync(out, { recursive: true });
for (const circuit of CIRCUITS) {
  const pins = DEFAULT_CIRCUIT_MANIFEST[circuit];
  const files = [
    [`${circuit}_js/${circuit}.wasm`, pins.wasm, pins.wasmSha256],
    ['groth16_pkey.zkey', pins.provingKey, pins.provingKeySha256],
    ['groth16_vkey.json', pins.verificationKey, pins.verificationKeySha256],
  ];
  for (const [file, cid, pin] of files) {
    const path = join(out, cid);
    if (existsSync(path) && sha256(readFileSync(path)) === pin) continue;
    const bytes = await read(circuit, file, cid);
    if (sha256(bytes) !== pin) throw new Error(`${circuit}/${file} does not match the pinned SHA-256`);
    writeFileSync(path, bytes);
    console.log(`${circuit}/${file} ${(bytes.length / 1e6).toFixed(1)} MB`);
  }
}
