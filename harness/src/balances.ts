/**
 * Prints the tBNB held by the deployer, the operator and the relayer.
 *
 * Usage: pnpm --filter @amnesia/harness balances
 */
import { createPublicClient, formatEther, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { bscTestnet } from 'viem/chains';

import { readKeyFile, requireEnv } from './env.js';

const rpcUrl = process.env.BSC_TESTNET_RPC ?? 'https://bsc-testnet-dataseed.bnbchain.org';
const reader = createPublicClient({ chain: bscTestnet, transport: http(rpcUrl) });

for (const role of ['DEPLOYER', 'OPERATOR', 'RELAYER']) {
  const { address } = privateKeyToAccount(readKeyFile(requireEnv(`${role}_KEY_FILE`)));
  const balance = await reader.getBalance({ address });
  console.log(`${role.toLowerCase().padEnd(9)} ${address}  ${formatEther(balance)} tBNB`);
}
