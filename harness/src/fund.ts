/**
 * Sends tBNB from the deployer to another of the project's accounts.
 *
 * Usage: pnpm --filter @amnesia/harness fund <operator|relayer> <tBNB>
 */
import { createPublicClient, createWalletClient, formatEther, http, parseEther } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { bscTestnet } from 'viem/chains';

import { GAS_PRICE, readKeyFile, requireEnv } from './env.js';

const [role, amount] = process.argv.slice(2).filter((a) => a !== '--');
if ((role !== 'operator' && role !== 'relayer') || !amount) throw new Error('usage: fund <operator|relayer> <tBNB>');

const transport = http(process.env.BSC_TESTNET_RPC ?? 'https://bsc-testnet-dataseed.bnbchain.org');
const reader = createPublicClient({ chain: bscTestnet, transport });
const account = privateKeyToAccount(readKeyFile(requireEnv('DEPLOYER_KEY_FILE')));
const to = privateKeyToAccount(readKeyFile(requireEnv(`${role.toUpperCase()}_KEY_FILE`))).address;
const started = Date.now();
const hash = await createWalletClient({ account, chain: bscTestnet, transport }).sendTransaction({
  to,
  value: parseEther(amount),
  maxFeePerGas: GAS_PRICE,
  maxPriorityFeePerGas: GAS_PRICE,
});
const receipt = await reader.waitForTransactionReceipt({ hash, timeout: 60_000 });
console.log(`${role} +${amount} tBNB in ${hash}, ${receipt.status}, ${Date.now() - started} ms, now ${formatEther(await reader.getBalance({ address: to }))}`);
