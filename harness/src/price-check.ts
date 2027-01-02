/**
 * Asks every node a visitor's transaction goes to whether it takes the wallet's gas price, without spending anything.
 *
 * It offers each one a transaction signed by an account that holds no BNB. A node that accepts the price answers that
 * the money is missing; a node that does not says so, and then a visitor's transaction depends on the others.
 *
 * Usage: pnpm --filter @amnesia/harness price-check
 */
import { resolve } from 'node:path';

import { BSC_TESTNET_TIP } from '@amnesia/wallet';
import { parseGwei, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

/** What a node makes of the offered transaction. */
export type PriceAnswer = 'takes it' | 'price refused' | 'busy' | 'no answer';

/** Reads a node's refusal. Only a complaint about the price says anything about the price. */
export function readRefusal(message: string | undefined): PriceAnswer {
  if (message === undefined) return 'no answer';
  if (/below minimum|underpriced|gas price too low|tip cap/i.test(message)) return 'price refused';
  if (/insufficient funds/i.test(message)) return 'takes it';
  return 'busy';
}

/** The nodes in deploy/cloudrun.sh: the gateway's own, then the ones every transaction also goes to. */
const NODES = [
  'https://bsc-testnet-rpc.publicnode.com',
  'https://bsc-testnet-dataseed.bnbchain.org',
  'https://data-seed-prebsc-1-s1.bnbchain.org:8545',
  'https://data-seed-prebsc-2-s1.bnbchain.org:8545',
];

async function offer(node: string, raw: Hex): Promise<string | undefined> {
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_sendRawTransaction', params: [raw] });
  const answer = await fetch(node, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(15_000) })
    .then((response) => response.json() as Promise<{ error?: { message?: string } }>)
    .catch(() => undefined);
  return answer?.error?.message;
}

async function main(): Promise<void> {
  const price = process.argv[2] ? parseGwei(process.argv[2]) : BSC_TESTNET_TIP;
  const account = privateKeyToAccount(generatePrivateKey());
  const raw = await account.signTransaction({
    type: 'eip1559',
    chainId: 97,
    nonce: 0,
    to: account.address,
    gas: 21_000n,
    maxFeePerGas: price,
    maxPriorityFeePerGas: price,
  });
  const answers = await Promise.all(NODES.map(async (node) => ({ node: new URL(node).host, answer: readRefusal(await offer(node, raw)) })));
  console.table(answers);
  const taking = answers.filter((a) => a.answer === 'takes it').length;
  if (answers.some((a) => a.answer === 'price refused') || taking < 2) {
    console.error(`Only ${taking} of ${NODES.length} nodes take the wallet's gas price of ${Number(price) / 1e9} gwei.`);
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) void main();
