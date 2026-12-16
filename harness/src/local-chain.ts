/**
 * Starts a local chain with BNB Smart Chain Testnet's chain id (97), copies the canonical Poseidon
 * libraries and ERC-5564 announcer from the live BSC testnet into it, funds the deployer and relayer
 * keys, and deploys Privacy Pools v2 with 0xbow's own deploy script.
 *
 * Usage: pnpm --filter @amnesia/harness local-chain
 * Env:   PP_MONOREPO_DIR, DEPLOYER_KEY_FILE, RELAYER_KEY_FILE, OPERATOR_KEY_FILE, FOUNDRY_BIN_DIR (optional)
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Address, Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

import { finishDeployment } from './assets.js';
import { ERC5564_ANNOUNCER, POSEIDON_T3, POSEIDON_T4, deployPool } from './deploy.js';
import { LOCAL_DIR, foundryBin, readKeyFile, requireEnv } from './env.js';

const PORT = Number(process.env.LOCAL_CHAIN_PORT ?? 8547);
const RPC = `http://127.0.0.1:${PORT}`;
const BSC_TESTNET_RPC = process.env.BSC_TESTNET_RPC ?? 'https://bsc-testnet-dataseed.bnbchain.org';
const TEN_BNB = '0x8AC7230489E80000';

async function rpc<T>(url: string, method: string, params: unknown[]): Promise<T> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const body = (await response.json()) as { result?: T; error?: { message: string } };
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return body.result as T;
}

async function waitForChain(): Promise<void> {
  for (let i = 0; i < 60; i++) {
    try {
      await rpc(RPC, 'eth_chainId', []);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw new Error(`local chain did not start on ${RPC}`);
}

async function main(): Promise<void> {
  const deployerKey = readKeyFile(requireEnv('DEPLOYER_KEY_FILE'));
  const relayerKey = readKeyFile(requireEnv('RELAYER_KEY_FILE'));
  const operator = privateKeyToAccount(readKeyFile(requireEnv('OPERATOR_KEY_FILE'))).address;

  // Same fees as BSC testnet: no base fee, 0.1 gwei.
  const fees = ['--base-fee', '0', '--gas-price', '100000000'];
  const anvil = spawn(foundryBin('anvil'), ['--chain-id', '97', '--port', String(PORT), '--silent', ...fees], {
    detached: true,
    stdio: 'ignore',
  });
  anvil.unref();
  await waitForChain();

  for (const address of [POSEIDON_T3, POSEIDON_T4, ERC5564_ANNOUNCER]) {
    const code = await rpc<Hex>(BSC_TESTNET_RPC, 'eth_getCode', [address, 'latest']);
    if (code === '0x') throw new Error(`${address} has no code on BSC testnet`);
    await rpc(RPC, 'anvil_setCode', [address, code]);
  }
  const funded: Address[] = [privateKeyToAccount(deployerKey).address, privateKeyToAccount(relayerKey).address, operator];
  for (const address of funded) await rpc(RPC, 'anvil_setBalance', [address, TEN_BNB]);

  const pool = deployPool(RPC, deployerKey, 'local', 97);
  const { deployment } = await finishDeployment(RPC, deployerKey, operator, pool);
  mkdirSync(join(LOCAL_DIR, 'deployments'), { recursive: true });
  const path = join(LOCAL_DIR, 'deployments', 'local.json');
  writeFileSync(path, `${JSON.stringify({ ...deployment, rpcUrl: RPC }, null, 2)}\n`);
  console.log(JSON.stringify({ rpc: RPC, anvilPid: anvil.pid, deployment: path, ...deployment }, null, 2));
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
