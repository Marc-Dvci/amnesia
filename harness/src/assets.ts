import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { PoolDeployment } from '@amnesia/wallet';
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  keccak256,
  maxUint256,
  parseAbi,
  toBytes,
  type Abi,
  type Address,
  type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

import { REPO_ROOT, foundryBin } from './env.js';

const ENTRYPOINT_ABI = parseAbi([
  'struct AssetConfig { bool enabled; uint256 minAmount; uint256 vettingFeeBPS; uint256 maxRelayFee; }',
  'function setAssetConfiguration(address asset, AssetConfig config)',
]);
const ACCESS_ABI = parseAbi([
  'function grantRole(bytes32 role, address account)',
  'function hasRole(bytes32 role, address account) view returns (bool)',
]);

/** Role that publishes association-set roots. */
export const POSTMAN_ROLE = keccak256(toBytes('POSTMAN_ROLE'));

/**
 * Compiles `contracts/src/TestDollar.sol` and returns its ABI and creation code.
 *
 * @returns The artifact Foundry wrote.
 */
export function buildTestDollar(): { abi: Abi; bytecode: Hex } {
  const cwd = join(REPO_ROOT, 'contracts');
  execFileSync(foundryBin('forge'), ['build', 'src'], { cwd, stdio: 'pipe' });
  const artifact = JSON.parse(readFileSync(join(cwd, 'out', 'TestDollar.sol', 'TestDollar.json'), 'utf8')) as {
    abi: Abi;
    bytecode: { object: Hex };
  };
  return { abi: artifact.abi, bytecode: artifact.bytecode.object };
}

/** What {@link finishDeployment} did. */
export interface FinishedDeployment {
  deployment: PoolDeployment;
  txs: { step: string; hash: Hex }[];
}

/**
 * Completes a fresh pool: deploys the test dollar, enables it on the Entrypoint with the configuration
 * BNB has, and gives the operator key the one role it needs (publishing association-set roots).
 *
 * The deployer key holds every admin role and stays offline; the operator key is the only one that runs
 * on the gateway.
 *
 * @param rpcUrl - Chain the pool is on.
 * @param deployerKey - Holds the admin roles.
 * @param operator - Account of the gateway: faucet, minter and postman.
 */
export async function finishDeployment(
  rpcUrl: string,
  deployerKey: Hex,
  operator: Address,
  deployment: PoolDeployment,
): Promise<FinishedDeployment> {
  const chain = defineChain({
    id: deployment.chainId,
    name: 'BNB Smart Chain Testnet',
    nativeCurrency: { name: 'BNB', symbol: 'tBNB', decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
  const account = privateKeyToAccount(deployerKey);
  const wallet = createWalletClient({ account, chain, transport: http(rpcUrl) });
  const reader = createPublicClient({ chain, transport: http(rpcUrl) });
  const txs: FinishedDeployment['txs'] = [];
  const mined = async (step: string, hash: Hex): Promise<Address | undefined> => {
    const receipt = await reader.waitForTransactionReceipt({ hash, confirmations: deployment.network === 'local' ? 1 : 2 });
    if (receipt.status !== 'success') throw new Error(`${step} reverted in ${hash}`);
    txs.push({ step, hash });
    return receipt.contractAddress ?? undefined;
  };

  let testDollarAddress = deployment.testDollarAddress;
  if (!testDollarAddress) {
    const { abi, bytecode } = buildTestDollar();
    testDollarAddress = await mined('deploy TestDollar', await wallet.deployContract({ abi, bytecode, args: [operator] }));
    if (!testDollarAddress) throw new Error('TestDollar deployment has no contract address');
  }

  await mined(
    'enable TestDollar on the Entrypoint',
    await wallet.writeContract({
      address: deployment.entrypointAddress,
      abi: ENTRYPOINT_ABI,
      functionName: 'setAssetConfiguration',
      args: [testDollarAddress, { enabled: true, minAmount: 1n, vettingFeeBPS: 0n, maxRelayFee: maxUint256 }],
    }),
  );

  const isPostman = await reader.readContract({
    address: deployment.accessRouterAddress,
    abi: ACCESS_ABI,
    functionName: 'hasRole',
    args: [POSTMAN_ROLE, operator],
  });
  if (!isPostman) {
    await mined(
      'grant POSTMAN_ROLE to the operator',
      await wallet.writeContract({
        address: deployment.accessRouterAddress,
        abi: ACCESS_ABI,
        functionName: 'grantRole',
        args: [POSTMAN_ROLE, operator],
      }),
    );
  }
  return { deployment: { ...deployment, testDollarAddress }, txs };
}
