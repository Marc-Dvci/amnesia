/**
 * Deploys Privacy Pools v2 and the test dollar to BNB Smart Chain Testnet (chain 97) and writes the
 * record every other part of the repository reads: deploy/deployments/bsc-testnet.json.
 *
 * Resumable: with a record already present it only runs the steps that are missing.
 *
 * Usage: pnpm --filter @amnesia/harness deploy:testnet
 * Env:   PP_MONOREPO_DIR, DEPLOYER_KEY_FILE, OPERATOR_KEY_FILE, BSC_TESTNET_RPC, FOUNDRY_BIN_DIR (optional)
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseDeployment, type PoolDeployment } from '@amnesia/wallet';
import { createPublicClient, formatEther, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { bscTestnet } from 'viem/chains';

import { finishDeployment } from './assets.js';
import { ERC5564_ANNOUNCER, POSEIDON_T3, POSEIDON_T4, deployPool } from './deploy.js';
import { DEPLOYMENTS_DIR, GAS_PRICE, readKeyFile, requireEnv } from './env.js';

/** Deploying the pool costs about 32 million gas. Forge also reserves headroom, so half as much again. */
const MIN_BALANCE = 48_000_000n * GAS_PRICE;

async function main(): Promise<void> {
  const rpcUrl = process.env.BSC_TESTNET_RPC ?? 'https://bsc-testnet-dataseed.bnbchain.org';
  const deployerKey = readKeyFile(requireEnv('DEPLOYER_KEY_FILE'));
  const operator = privateKeyToAccount(readKeyFile(requireEnv('OPERATOR_KEY_FILE'))).address;
  const deployer = privateKeyToAccount(deployerKey).address;
  const reader = createPublicClient({ chain: bscTestnet, transport: http(rpcUrl) });

  if ((await reader.getChainId()) !== 97) throw new Error(`${rpcUrl} is not BNB Smart Chain Testnet`);
  for (const address of [POSEIDON_T3, POSEIDON_T4, ERC5564_ANNOUNCER]) {
    if (!(await reader.getCode({ address }))) throw new Error(`${address} has no code on BSC testnet`);
  }

  const path = join(DEPLOYMENTS_DIR, 'bsc-testnet.json');
  const save = (d: PoolDeployment, extra: object = {}): void => {
    mkdirSync(DEPLOYMENTS_DIR, { recursive: true });
    writeFileSync(path, `${JSON.stringify({ ...d, deployer, operator, ...extra }, null, 2)}\n`);
  };

  let pool: PoolDeployment;
  if (existsSync(path)) {
    pool = parseDeployment(JSON.parse(readFileSync(path, 'utf8')));
    console.log(`pool already deployed at ${pool.poolAddress}`);
  } else {
    const balance = await reader.getBalance({ address: deployer });
    if (balance < MIN_BALANCE) throw new Error(`deployer holds ${formatEther(balance)} tBNB, needs ${formatEther(MIN_BALANCE)}`);
    pool = deployPool(rpcUrl, deployerKey, 'bsc-testnet', 97);
    save(pool);
    console.log(`pool deployed at ${pool.poolAddress}, block ${pool.deploymentBlock}`);
  }

  const { deployment, txs } = await finishDeployment(rpcUrl, deployerKey, operator, pool);
  save(deployment);
  for (const tx of txs) console.log(`  ${tx.step}: ${tx.hash}`);
  console.log(JSON.stringify(deployment, null, 2));
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
