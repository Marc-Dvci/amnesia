import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

import type { PoolDeployment } from '@amnesia/wallet';
import type { Address, Hex } from 'viem';

import { GAS_PRICE, foundryBin, monorepoDir } from './env.js';

/** Canonical CREATE2 addresses of the Poseidon libraries the pool contracts link against. */
export const POSEIDON_T3: Address = '0x3333333C0A88F9BE4fd23ed0536F9B6c427e3B93';
export const POSEIDON_T4: Address = '0x4443338EF595F44e0121df4C21102677B142ECF0';
/** Canonical ERC-5564 announcer singleton. */
export const ERC5564_ANNOUNCER: Address = '0x55649E01B5Df198D18D95b5cc5051630cfD45564';

const LABELS: Record<string, keyof PoolDeployment> = {
  ACCESSROUTER: 'accessRouterAddress',
  KEYSTORE: 'keystoreAddress',
  ASPREGISTRY: 'aspRegistryAddress',
  POOLVAULT: 'poolAddress',
  ENTRYPOINT: 'entrypointAddress',
  PRIVACYPOOLRELAY: 'privacyPoolRelayAddress',
};

/**
 * Reads the addresses and the deploy block the deploy script prints.
 *
 * @param output - Standard output of `forge script DeployE2ELocal`.
 * @throws {Error} When a line is missing.
 */
export function parseDeployOutput(
  output: string,
  network: PoolDeployment['network'],
  chainId: number,
): PoolDeployment {
  const found: Partial<Record<keyof PoolDeployment, string>> = {};
  for (const [label, key] of Object.entries(LABELS)) {
    const match = new RegExp(`\\b${label}\\s+(0x[0-9a-fA-F]{40})\\b`).exec(output);
    if (!match?.[1]) throw new Error(`deploy output has no ${label} line`);
    found[key] = match[1];
  }
  const block = /\bDEPLOYBLOCK\s+(\d+)/.exec(output);
  if (!block?.[1]) throw new Error('deploy output has no DEPLOYBLOCK line');
  return {
    network,
    chainId,
    accessRouterAddress: found.accessRouterAddress as Address,
    keystoreAddress: found.keystoreAddress as Address,
    aspRegistryAddress: found.aspRegistryAddress as Address,
    poolAddress: found.poolAddress as Address,
    entrypointAddress: found.entrypointAddress as Address,
    privacyPoolRelayAddress: found.privacyPoolRelayAddress as Address,
    deploymentBlock: Number(block[1]),
  };
}

/**
 * Deploys the Privacy Pools v2 core stack with 0xbow's own `DeployE2ELocal` script, then enables the
 * native asset. The deployer key holds every role, including postman (the ASP root publisher).
 *
 * @param rpcUrl - Chain to deploy to.
 * @param deployerKey - Funded key; becomes every role holder.
 */
export function deployPool(rpcUrl: string, deployerKey: Hex, network: PoolDeployment['network'], chainId: number): PoolDeployment {
  const output = execFileSync(
    foundryBin('forge'),
    [
      'script',
      'script/DeployE2ELocal.s.sol',
      '--sig',
      'runLocal()',
      '--rpc-url',
      rpcUrl,
      '--broadcast',
      '--slow',
      ...(network === 'bsc-testnet' ? ['--with-gas-price', String(GAS_PRICE), '--priority-gas-price', String(GAS_PRICE)] : []),
      '--libraries',
      `poseidon-solidity/PoseidonT3.sol:PoseidonT3:${POSEIDON_T3}`,
      '--libraries',
      `poseidon-solidity/PoseidonT4.sol:PoseidonT4:${POSEIDON_T4}`,
    ],
    {
      cwd: join(monorepoDir(), 'packages', 'contracts'),
      encoding: 'utf8',
      env: { ...process.env, PRIVATE_KEY: deployerKey },
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  return parseDeployOutput(output, network, chainId);
}
