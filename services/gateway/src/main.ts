import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { createPublicClient, encodeFunctionData, fallback, http, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

import { createApp } from './app.js';
import { AspService } from './asp.js';
import { Broadcaster, answerRpc } from './broadcast.js';
import { Checkpointer, checkpointStore } from './checkpoint.js';
import { loadConfig } from './config.js';
import { ASP_REGISTRY_ABI } from './events.js';
import { Faucet } from './faucet.js';
import { ChainIndexer } from './indexer.js';
import { NymExits } from './nym-exits.js';
import { OPERATOR_TIP, Operator, OperatorQueue } from './operator.js';
import { ProviderLog } from './provider-log.js';
import { UpstreamRpc } from './upstream.js';

/**
 * Writes the 0xbow relayer's configuration for this deployment: one EVM chain, BNB and the test dollar,
 * the relayer key from the environment.
 *
 * @returns The file path.
 */
function writeRelayerConfig(config: ReturnType<typeof loadConfig>, relayerKey: `0x${string}`): string {
  const relayerAddress = privateKeyToAccount(relayerKey).address;
  const d = config.deployment;
  const file = {
    chains: {
      evm: [
        {
          id: d.chainId,
          name: 'bsc-testnet',
          rpc_url: `http://127.0.0.1:${config.nodePort}`,
          entrypoint_contract: d.entrypointAddress,
          relay_contract: d.privacyPoolRelayAddress,
          pool_vault_contract: d.poolAddress,
          fee_receiver_address: relayerAddress,
          signer_private_key: relayerKey,
          flat_fee_amount: '0',
          quote_expiration_ms: 120000,
          native_currency: { name: 'BNB', symbol: 'BNB', decimals: 18 },
          supported_assets: [
            { address: '0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', ticker: 'BNB', quoter: 'Native', fee_bps: '0', decimals: 18 },
            ...(d.testDollarAddress ? [{ address: d.testDollarAddress, ticker: 'USDT', quoter: 'Mock', fee_bps: '0', decimals: 18 }] : []),
          ],
        },
      ],
    },
  };
  const path = join(tmpdir(), 'relayer.config.json');
  writeFileSync(path, JSON.stringify(file), { mode: 0o600 });
  return path;
}

/**
 * Waits until the relayer answers, so the gateway never accepts a payment it cannot pass on.
 *
 * @throws {Error} When the relayer stays unreachable for `timeoutMs`.
 */
async function relayerReady(url: string, timeoutMs = 90_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const answered = await fetch(`${url}/v1/details`).then(
      (response) => response.ok,
      () => false,
    );
    if (answered) return;
    if (Date.now() > deadline) throw new Error(`relayer did not answer on ${url} within ${timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

/**
 * Starts the 0xbow relayer next to the gateway, with its own configuration file and none of the gateway's keys.
 * The gateway stops if the relayer does.
 *
 * @returns A promise that resolves once the relayer answers.
 */
function startRelayer(command: string, config: ReturnType<typeof loadConfig>): Promise<void> {
  const relayerKey = process.env.RELAYER_KEY as `0x${string}` | undefined;
  const relayer = spawn(command, {
    shell: true,
    stdio: 'inherit',
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      NODE_ENV: 'production',
      CONFIG_PATH: relayerKey ? writeRelayerConfig(config, relayerKey) : process.env.CONFIG_PATH,
      PORT: new URL(config.relayerUpstream).port || '3000',
      RELAYER_ALERTS_DISABLED: 'true',
      ALLOW_MOCK_RATE_PROVIDER: 'true',
      // The relayer takes a node's suggested tip only when it is above this one.
      MIN_PRIORITY_FEE_WEI: OPERATOR_TIP.toString(),
    },
  });
  relayer.on('exit', (code) => {
    console.error(`relayer exited with ${code}`);
    process.exit(1);
  });
  return relayerReady(config.relayerUpstream);
}

/** The chain as the relayer sees it: the upstream, with every signed transaction sent to all the nodes. */
function serveNode(port: number, upstream: UpstreamRpc, broadcaster: Broadcaster): void {
  const node = new Hono();
  node.post('/', async (c) => {
    const { status, text } = await answerRpc(await c.req.text(), upstream, broadcaster);
    return c.body(text, status as 200, { 'content-type': 'application/json' });
  });
  serve({ fetch: node.fetch, port, hostname: '127.0.0.1' });
}

/** One line per start-up step, with the time since the process started. */
const step = (msg: string, fields: Record<string, unknown> = {}): void =>
  console.log(JSON.stringify({ msg, afterMs: Math.round(process.uptime() * 1000), ...fields }));

/**
 * Starts the gateway. It listens as soon as the pool's index and the Nym exit list are ready, and the relayer,
 * which takes longest to boot, starts after that: a wallet needs it only once its deposit is approved.
 */
async function main(): Promise<void> {
  const config = loadConfig();
  const upstream = new UpstreamRpc(config.upstreamRpc);
  const broadcaster = new Broadcaster(config.broadcastRpcs.map((url) => new UpstreamRpc(url)));
  const { chainId, aspRegistryAddress } = config.deployment;
  const postman = new Operator(config.postmanKey, chainId, upstream, broadcaster);
  // One account does both jobs on testnet, and its transactions have to be numbered in one place.
  const payer = !config.faucetKey || config.faucetKey === config.postmanKey ? postman : new Operator(config.faucetKey, chainId, upstream, broadcaster);
  const reader = createPublicClient({ transport: fallback(config.broadcastRpcs.map((url) => http(url))) });
  const publishRoot = async (root: bigint): Promise<void> => {
    const hash: Hex = await postman.send({
      to: aspRegistryAddress,
      data: encodeFunctionData({ abi: ASP_REGISTRY_ABI, functionName: 'updateASPRoot', args: [root, '0x01'] }),
    });
    const receipt = await reader.waitForTransactionReceipt({ hash, timeout: 60_000 });
    if (receipt.status !== 'success') throw new Error(`updateASPRoot reverted in ${hash}`);
  };
  const indexer = new ChainIndexer(new UpstreamRpc(config.indexRpc), config.deployment, config.logsChunk);
  const exits = new NymExits();
  const exitsLoaded = exits.refresh();
  const checkpointer = config.indexCheckpoint ? new Checkpointer(indexer, checkpointStore(config.indexCheckpoint)) : undefined;
  const save = (force = false): Promise<unknown> =>
    (checkpointer?.save(force) ?? Promise.resolve()).catch((error: unknown) => console.error('checkpoint not saved', error));
  if (checkpointer) {
    const restored = await checkpointer.restore().catch((error: unknown) => {
      console.error('checkpoint not restored, indexing from the deployment block', error);
      return false;
    });
    step('index checkpoint', { restored, indexedThrough: indexer.indexedThrough.toString(), logs: indexer.logCount });
  }
  // A long catch-up saves as it goes, so an instance stopped halfway leaves its progress to the next one.
  const saving = setInterval(() => void save(), 5_000);
  const asp = new AspService({
    indexer,
    aspPrivateKey: config.aspPrivateKey,
    approvalDelaySec: config.approvalDelaySec,
    publishRoot,
  });
  const log = new ProviderLog({
    secret: config.logSecret,
    retentionMs: config.publicRetentionMs,
    rawLogPath: config.rawLogPath,
    isMixnetExit: (ip) => exits.has(ip),
  });
  const faucet = config.faucetKey
    ? new Faucet({
        operator: payer,
        dripWei: config.faucetDripWei,
        dollar: config.deployment.testDollarAddress ? { address: config.deployment.testDollarAddress, amount: config.faucetDollars } : undefined,
        dailyLimit: config.faucetDailyLimit,
      })
    : undefined;

  await Promise.all([asp.start(), exitsLoaded]);
  clearInterval(saving);
  step('index ready', { indexedThrough: indexer.indexedThrough.toString(), asp: asp.stats(), nymExits: exits.size });

  let relayerUp!: () => void;
  const relayerAnswers = new Promise<void>((resolve) => (relayerUp = resolve));
  const relayerAddress = process.env.RELAYER_KEY ? privateKeyToAccount(process.env.RELAYER_KEY as `0x${string}`).address : process.env.RELAYER_ADDRESS;
  const queues = [...new Set([postman, payer])].map((operator) => new OperatorQueue(operator));
  let paymentsLeft: number | undefined;
  const watchQueue = async (): Promise<void> => {
    await broadcaster.repeat();
    for (const queue of queues) {
      const replaced = await queue.look();
      if (replaced !== undefined) step('replaced a transaction nobody mined', { nonce: replaced, waiting: queue.waiting });
    }
  };
  // A payment costs the faucet its drip and about a fifth more in gas.
  const readBalance = async (): Promise<void> => {
    paymentsLeft = Number((await payer.balance()) / ((config.faucetDripWei * 6n) / 5n));
  };
  const app = createApp({
    config,
    upstream,
    broadcaster,
    indexer,
    asp,
    log,
    exits,
    faucet,
    relayerAddress,
    relayerReady: relayerAnswers,
    waitingTransactions: () => queues.reduce((n, queue) => n + queue.waiting, 0),
    faucetPaymentsLeft: () => (faucet ? paymentsLeft : undefined),
  });

  const tick = async (): Promise<void> => {
    await asp.tick();
    await save();
  };
  setInterval(() => void tick().catch((error: unknown) => console.error('asp tick failed', error)), 15_000).unref();
  let watching = false;
  const watch = (): void => {
    if (watching) return;
    watching = true;
    void watchQueue()
      .catch((error: unknown) => console.error('operator queue not read', error))
      .finally(() => (watching = false));
  };
  watch();
  setInterval(watch, 5_000).unref();
  void readBalance().catch(() => undefined);
  setInterval(() => void readBalance().catch(() => undefined), 60_000).unref();
  // Cloud Run sends SIGTERM ten seconds before it stops an idle instance.
  process.once('SIGTERM', () => void save(true).finally(() => process.exit(0)));

  await new Promise<void>((resolve) => {
    serve({ fetch: app.fetch, port: config.port, hostname: '0.0.0.0' }, (info) => {
      step('gateway listening', { port: info.port });
      resolve();
    });
  });
  serveNode(config.nodePort, upstream, broadcaster);
  if (process.env.RELAYER_COMMAND) await startRelayer(process.env.RELAYER_COMMAND, config);
  relayerUp();
  step('relayer ready');
  await save();
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
