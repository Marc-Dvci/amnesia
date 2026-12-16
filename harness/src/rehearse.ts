/**
 * One private payment end to end: keystore registration, deposit, approval, note discovery and a relayed
 * withdrawal to a fresh address, with every request recorded by flow.
 *
 * Usage: pnpm --filter @amnesia/harness rehearse -- <deployment.json> <services.json> [clearnet|mixnet]
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { NoteStatus } from '@0xbow/privacy-pools-v2-sdk';
import {
  FlowRecorder,
  clearnetTransport,
  createRoutedFetch,
  openMixnetTunnel,
  type Endpoints,
  type Transport,
} from '@amnesia/mixnet';
import {
  NATIVE_ASSET,
  createAccountKeys,
  createAmnesiaSession,
  parseDeployment,
  type ServiceEndpoints,
} from '@amnesia/wallet';
import { createPublicClient, formatEther, http, parseEther, toHex, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

import { monorepoDir } from './env.js';

interface ServicesFile extends ServiceEndpoints {
  /** Local chains only: approve labels through the mock ASP's admin API. */
  aspAdminUrl?: string;
  /** Local chains only: fund the depositor with anvil_setBalance on this node. */
  anvilRpcUrl?: string;
  /** Checks the result outside the measured services (the recipient balance). */
  verifyRpcUrl?: string;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function endpointsOf(services: ServiceEndpoints): Endpoints {
  return {
    rpc: [services.rpcUrl],
    asp: [services.aspUrl],
    relayer: [services.relayerUrl],
    artifacts: services.artifactsUrl ? [services.artifactsUrl] : [],
    faucet: services.faucetUrl ? [services.faucetUrl] : [],
    echo: services.echoUrl ? [services.echoUrl] : [],
  };
}

async function main(): Promise<void> {
  const [deploymentPath, servicesPath, mode = 'clearnet'] = process.argv.slice(2);
  if (!deploymentPath || !servicesPath) throw new Error('usage: rehearse <deployment.json> <services.json> [clearnet|mixnet]');
  const deployment = parseDeployment(JSON.parse(readFileSync(deploymentPath, 'utf8')));
  const services = JSON.parse(readFileSync(servicesPath, 'utf8')) as ServicesFile;

  const recorder = new FlowRecorder();
  let transport: Transport = clearnetTransport;
  if (mode === 'mixnet') {
    const tunnel = await openMixnetTunnel({ clientId: `rehearse-${Date.now()}` });
    console.log(`mixnet tunnel ready in ${tunnel.setupMs} ms`);
    transport = tunnel.transport;
  }
  const endpoints = endpointsOf(services);
  const depositFetch = createRoutedFetch({ transport, recorder, endpoints, side: 'deposit' });
  const withdrawFetch = createRoutedFetch({ transport, recorder, endpoints, side: 'withdraw' });

  const keys = createAccountKeys();
  const circuits = { kind: 'directory' as const, path: join(monorepoDir(), 'packages', 'circuits', 'build') };
  const t0 = Date.now();
  const depositSide = await createAmnesiaSession({ deployment, services, keys, fetch: depositFetch, circuits, withWallet: true });

  if (services.anvilRpcUrl) {
    await fetch(services.anvilRpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'anvil_setBalance', params: [keys.address, toHex(parseEther('1'))] }),
    });
  } else if (services.faucetUrl) {
    console.log('asking the faucet for gas...');
    const drip = await depositFetch(services.faucetUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ address: keys.address }),
    });
    console.log(`  faucet: HTTP ${drip.status} ${await drip.text()}`);
    for (let i = 0; i < 60; i++) {
      if ((await depositSide.publicClient.getBalance({ address: keys.address })) > 0n) break;
      await sleep(2_000);
    }
  }

  console.log('registering keystore...');
  const registration = await depositSide.session.registerKeystore();
  console.log(`  ${registration.length} tx: ${registration.map((r) => r.txHash).join(', ')}`);

  const depositBnb = process.env.DEPOSIT_BNB ?? '0.002';
  console.log(`depositing ${depositBnb} BNB...`);
  const prepared = await depositSide.session.prepareDeposit({ tokenId: NATIVE_ASSET, value: toHex(parseEther(depositBnb)) });
  const depositReceipt = await depositSide.session.executeDeposit(prepared);
  const label = prepared.pendingNote.label as Hex;
  console.log(`  deposit tx ${depositReceipt.txHash}, label ${label}`);

  if (services.aspAdminUrl) {
    const response = await fetch(`${services.aspAdminUrl}/admin/approve-label`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label }),
    });
    console.log(`  ASP approval: HTTP ${response.status}`);
  }

  // The withdrawal side is a separate session: it rebuilds its notes from the chain on its own.
  const withdrawSide = await createAmnesiaSession({ deployment, services, keys, fetch: withdrawFetch, circuits });
  let active = undefined as undefined | { commitment: Hex; value: Hex };
  for (let attempt = 0; attempt < 40 && !active; attempt++) {
    await withdrawSide.session.discoverNotes({ fromBlock: toHex(BigInt(deployment.deploymentBlock)) } as never);
    const account = await withdrawSide.session.exportAccount();
    const note = account.notes.find((n) => n.status === NoteStatus.ACTIVE);
    if (note) active = { commitment: note.commitment as Hex, value: note.value as Hex };
    else await sleep(3_000);
  }
  if (!active) throw new Error('note never became active');
  console.log(`  note active: ${formatEther(BigInt(active.value))} BNB`);

  const recipient: Address = privateKeyToAccount(generatePrivateKey()).address;
  const amount = BigInt(active.value) / 2n;
  console.log(`withdrawing ${formatEther(amount)} BNB to fresh address ${recipient} through the relayer...`);
  const withdraw = await withdrawSide.session.prepareWithdraw({
    inputCommitments: [active.commitment],
    amount: toHex(amount),
    tokenId: NATIVE_ASSET,
    recipientAddress: recipient,
  });
  const option = withdraw.relayerOptions[0];
  if (!option) throw new Error('relayer returned no quote');
  const withdrawReceipt = await withdrawSide.session.relayWithdraw(option);
  const verifier = createPublicClient({ transport: http(services.verifyRpcUrl ?? services.rpcUrl) });
  const balance = await verifier.getBalance({ address: recipient });
  console.log(`  withdrawal tx ${withdrawReceipt.txHash}; recipient balance ${formatEther(balance)} BNB`);
  console.log(`total ${(Date.now() - t0) / 1000} s`);

  console.log('\nflows:');
  for (const row of recorder.summary()) {
    console.log(`  ${row.kind.padEnd(16)} ${row.route.padEnd(9)} n=${String(row.count).padStart(3)} fail=${row.failures} median=${row.medianMs} ms`);
  }
  process.exit(0);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
