import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseGwei, type Hex } from 'viem';

/** Repository root. */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Folder for local state that never enters the repository (keys, raw logs, local deployments). */
export const LOCAL_DIR = process.env.AMNESIA_LOCAL_DIR ?? join(REPO_ROOT, '.local');

/** Gas price for the project's own transactions. BSC testnet has no base fee, and BNB Chain's own nodes take nothing under 0.1 gwei. */
export const GAS_PRICE = parseGwei(process.env.GAS_PRICE_GWEI ?? '0.1');

/** Checked-in deployment records. */
export const DEPLOYMENTS_DIR = join(REPO_ROOT, 'deploy', 'deployments');

/**
 * Reads a required environment variable.
 *
 * @throws {Error} When it is missing.
 */
export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name} (see .env.example)`);
  return value;
}

/**
 * Reads a private key from a Foundry `cast wallet new --json` file or a bare hex file.
 *
 * @param path - File path.
 */
export function readKeyFile(path: string): Hex {
  if (!existsSync(path)) throw new Error(`Key file not found: ${path}`);
  const text = readFileSync(path, 'utf8').trim();
  if (/^0x[0-9a-fA-F]{64}$/.test(text)) return text as Hex;
  const parsed = JSON.parse(text) as { private_key?: string } | { private_key?: string }[];
  const entry = Array.isArray(parsed) ? parsed[0] : parsed;
  const key = entry?.private_key;
  if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error(`No private key in ${path}`);
  return key as Hex;
}

/** The 0xbow Privacy Pools v2 monorepo checkout used to deploy contracts and run the relayer. */
export function monorepoDir(): string {
  return requireEnv('PP_MONOREPO_DIR');
}

/** Path to Foundry's `forge` and `anvil`. */
export function foundryBin(tool: 'forge' | 'anvil' | 'cast'): string {
  const dir = process.env.FOUNDRY_BIN_DIR;
  if (!dir) return tool;
  const exe = process.platform === 'win32' ? `${tool}.exe` : tool;
  return join(dir, exe);
}
