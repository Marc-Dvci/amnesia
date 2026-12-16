/**
 * Downloads the circuit files a payment proves with into the layout of the 0xbow circuits build, so the
 * harness runs on a machine without the monorepo. Every file is checked against the SHA-256 pinned in the
 * SDK's own manifest.
 *
 * Usage: pnpm --filter @amnesia/harness circuits [out-dir] [base-url]
 *   out-dir   defaults to .local/circuits; point CIRCUITS_DIR at it afterwards.
 *   base-url  serves files by content id; defaults to the public IPFS gateway.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { DEFAULT_CIRCUIT_MANIFEST } from '@0xbow/privacy-pools-v2-sdk';

import { LOCAL_DIR } from './env.js';

/** Deposit, pay an address with change, pay it all. */
export const PAYMENT_CIRCUITS = ['deposit', 'transact_1x1', 'transact_1x2'] as const;

/** One file of a circuit, where the build puts it, and the content id and digest that pin it. */
export interface CircuitFile {
  circuit: string;
  path: string;
  cid: string;
  sha256: string;
}

/** The files of {@link PAYMENT_CIRCUITS}, in build layout. */
export function circuitFiles(): CircuitFile[] {
  return PAYMENT_CIRCUITS.flatMap((circuit) => {
    const pins = DEFAULT_CIRCUIT_MANIFEST[circuit];
    if (!pins?.wasmSha256 || !pins.provingKeySha256 || !pins.verificationKeySha256) throw new Error(`the SDK manifest does not pin every ${circuit} file`);
    return [
      { circuit, path: `${circuit}/${circuit}_js/${circuit}.wasm`, cid: pins.wasm, sha256: pins.wasmSha256 },
      { circuit, path: `${circuit}/groth16_pkey.zkey`, cid: pins.provingKey, sha256: pins.provingKeySha256 },
      { circuit, path: `${circuit}/groth16_vkey.json`, cid: pins.verificationKey, sha256: pins.verificationKeySha256 },
    ];
  });
}

const digest = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const bare = (hex: string): string => hex.replace(/^0x/, '').toLowerCase();

/**
 * Makes sure every payment circuit file is in `outDir` and matches its pin.
 *
 * @returns The number of files downloaded (0 when all were already there).
 * @throws {Error} When a download fails or a file does not match its pinned SHA-256.
 */
export async function fetchCircuits(outDir: string, baseUrl: string, fetchFn: typeof fetch = fetch): Promise<number> {
  let downloaded = 0;
  for (const file of circuitFiles()) {
    const target = join(outDir, file.path);
    if (existsSync(target) && digest(readFileSync(target)) === bare(file.sha256)) continue;
    const response = await fetchFn(`${baseUrl.replace(/\/$/, '')}/${file.cid}`);
    if (!response.ok) throw new Error(`${file.path}: HTTP ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (digest(bytes) !== bare(file.sha256)) throw new Error(`${file.path} does not match the SHA-256 pinned by the SDK`);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
    downloaded += 1;
  }
  return downloaded;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const [out = join(LOCAL_DIR, 'circuits'), base = 'https://ipfs.io/ipfs'] = process.argv.slice(2).filter((a) => a !== '--');
  const outDir = resolve(process.env.INIT_CWD ?? process.cwd(), out);
  fetchCircuits(outDir, base)
    .then((n) => console.log(`${n} downloaded, ${circuitFiles().length} in ${outDir}`))
    .catch((error: unknown) => {
      console.error(error);
      process.exit(1);
    });
}
