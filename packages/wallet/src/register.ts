import { createRoutedPublicClient, type FetchFn } from '@amnesia/mixnet';
import { parseAbiItem, parseEventLogs, toHex, type Address, type Chain, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

import { metaAddressOf, registrationCall, registrationUri } from './agents.js';
import type { AgentKeys } from './keys.js';

const MINTED = parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)');

/** Gas margin on the estimate. The sponsor pays for what is used, not for the limit. */
const GAS_MARGIN_PERCENT = 20n;

/** Options for {@link registerAgent}. */
export interface RegistrationOptions {
  keys: AgentKeys;
  name: string;
  description: string;
  registry: Address;
  chain: Chain;
  rpcUrl: string;
  paymasterUrl: string;
  /** The routed `fetch` every request goes through. */
  fetch: FetchFn;
  /** Time to wait for the registration to be mined. */
  timeoutMs?: number;
  pollMs?: number;
}

/** An agent that has just got its number. */
export interface RegisteredAgent {
  agentId: string;
  txHash: Hex;
}

/** One JSON-RPC call to the gas sponsor. */
async function ask<T>(options: Pick<RegistrationOptions, 'fetch' | 'paymasterUrl'>, method: string, params: unknown[]): Promise<T> {
  const response = await options.fetch(options.paymasterUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const body = (await response.json().catch(() => ({}))) as { result?: T; error?: { message?: string } };
  if (body.error || body.result === undefined) throw new Error(`The gas sponsor did not answer: ${body.error?.message ?? `HTTP ${response.status}`}`);
  return body.result;
}

/**
 * Registers an agent in BNB Chain's ERC-8004 registry from an account that holds no BNB.
 *
 * MegaFuel, BNB Chain's paymaster, pays the gas: the transaction is signed at a gas price of zero, which no validator
 * takes on its own, and handed to the sponsor. A sponsor can stop at any time, so it is asked before anything is
 * signed.
 *
 * @throws {Error} When the sponsor declines, or the registration is not mined in time.
 */
export async function registerAgent(options: RegistrationOptions): Promise<RegisteredAgent> {
  const { keys, registry, chain } = options;
  const account = privateKeyToAccount(keys.walletPrivateKey);
  const client = createRoutedPublicClient({ rpcUrl: options.rpcUrl, chain, fetch: options.fetch, deploymentBlock: 0n });
  const data = registrationCall(registrationUri(options.name, options.description), metaAddressOf(keys));
  const [estimate, nonce] = await Promise.all([
    client.estimateGas({ account: account.address, to: registry, data, gasPrice: 0n }),
    client.getTransactionCount({ address: account.address }),
  ]);
  const gas = (estimate * (100n + GAS_MARGIN_PERCENT)) / 100n;

  const answer = await ask<{ sponsorable?: boolean }>(options, 'pm_isSponsorable', [
    { from: account.address, to: registry, value: '0x0', data, gas: toHex(gas) },
  ]);
  if (answer.sponsorable !== true) throw new Error('The gas sponsor does not pay for registrations at the moment.');

  const raw = await account.signTransaction({ type: 'legacy', chainId: chain.id, nonce, to: registry, data, gas, gasPrice: 0n, value: 0n });
  const txHash = await ask<Hex>(options, 'eth_sendRawTransaction', [raw]);

  const deadline = Date.now() + (options.timeoutMs ?? 90_000);
  for (;;) {
    const receipt = await client.getTransactionReceipt({ hash: txHash }).catch(() => undefined);
    if (receipt) {
      if (receipt.status !== 'success') throw new Error(`The registration ${txHash} failed on chain.`);
      const [minted] = parseEventLogs({ abi: [MINTED], logs: receipt.logs }).filter((log) => log.address.toLowerCase() === registry.toLowerCase());
      if (!minted) throw new Error(`The registration ${txHash} gave no number.`);
      return { agentId: minted.args.tokenId.toString(), txHash };
    }
    if (Date.now() > deadline) throw new Error(`The registration ${txHash} is not on the chain yet. Try again in a minute.`);
    await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? 2_000));
  }
}
