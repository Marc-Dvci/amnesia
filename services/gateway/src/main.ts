import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { serve } from '@hono/node-server';
import { privateKeyToAccount } from 'viem/accounts';

import { createApp } from './app.js';
import { AspService } from './asp.js';
import { Checkpointer, checkpointStore } from './checkpoint.js';
import { loadConfig } from './config.js';
import { Faucet } from './faucet.js';
import { ChainIndexer } from './indexer.js';
import { NymExits } from './nym-exits.js';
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
          rpc_url: config.upstreamRpc,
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
            ...(d.testDollarAddress
              ? [{ address: d.testDollarAddress, ticker: 'USDT', quoter: 'Mock', fee_bps: '0', decimals: 18 }]
              : []),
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
 * Starts the gateway, and the relayer next to it when `RELAYER_COMMAND` names one. The relayer gets its
 * own configuration file and none of the gateway's keys.
 */
async function main(): Promise<void> {
  const config = loadConfig();

  const relayerCommand = process.env.RELAYER_COMMAND;
  if (relayerCommand) {
    const relayerKey = process.env.RELAYER_KEY as `0x${string}` | undefined;
    const configPath = relayerKey ? writeRelayerConfig(config, relayerKey) : process.env.CONFIG_PATH;
    const relayer = spawn(relayerCommand, {
      shell: true,
      stdio: 'inherit',
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        NODE_ENV: 'production',
        CONFIG_PATH: configPath,
        PORT: new URL(config.relayerUpstream).port || '3000',
        RELAYER_ALERTS_DISABLED: 'true',
        ALLOW_MOCK_RATE_PROVIDER: 'true',
      },
    });
    relayer.on('exit', (code) => {
      console.error(`relayer exited with ${code}`);
      process.exit(1);
    });
  }

  const upstream = new UpstreamRpc(config.upstreamRpc);
  const indexer = new ChainIndexer(new UpstreamRpc(config.indexRpc), config.deployment, config.logsChunk);
  const checkpointer = config.indexCheckpoint ? new Checkpointer(indexer, checkpointStore(config.indexCheckpoint)) : undefined;
  if (checkpointer) {
    const restored = await checkpointer.restore().catch((error: unknown) => {
      console.error('checkpoint not restored, indexing from the deployment block', error);
      return false;
    });
    console.log(JSON.stringify({ msg: 'index checkpoint', restored, indexedThrough: indexer.indexedThrough.toString(), logs: indexer.logCount }));
  }
  const asp = new AspService({
    indexer,
    deployment: config.deployment,
    rpcUrl: config.upstreamRpc,
    aspPrivateKey: config.aspPrivateKey,
    postmanKey: config.postmanKey,
    approvalDelaySec: config.approvalDelaySec,
  });
  const exits = new NymExits();
  await exits.refresh();
  const log = new ProviderLog({
    secret: config.logSecret,
    retentionMs: config.publicRetentionMs,
    rawLogPath: config.rawLogPath,
    isMixnetExit: (ip) => exits.has(ip),
  });
  const faucet = config.faucetKey
    ? new Faucet({
        key: config.faucetKey,
        rpcUrl: config.upstreamRpc,
        chainId: config.deployment.chainId,
        dripWei: config.faucetDripWei,
        dollar: config.deployment.testDollarAddress
          ? { address: config.deployment.testDollarAddress, amount: config.faucetDollars }
          : undefined,
        dailyLimit: config.faucetDailyLimit,
      })
    : undefined;

  await Promise.all([asp.start(), relayerCommand ? relayerReady(config.relayerUpstream) : undefined]);
  const relayerAddress = process.env.RELAYER_KEY ? privateKeyToAccount(process.env.RELAYER_KEY as `0x${string}`).address : process.env.RELAYER_ADDRESS;
  const app = createApp({ config, upstream, indexer, asp, log, exits, faucet, relayerAddress });

  const tick = async (): Promise<void> => {
    await asp.tick();
    await checkpointer?.save();
  };
  setInterval(() => void tick().catch((error: unknown) => console.error('asp tick failed', error)), 15_000).unref();
  await checkpointer?.save().catch((error: unknown) => console.error('checkpoint not saved', error));
  // Cloud Run sends SIGTERM ten seconds before it stops an idle instance.
  process.once('SIGTERM', () => {
    void (checkpointer?.save(true) ?? Promise.resolve(false))
      .catch((error: unknown) => console.error('checkpoint not saved', error))
      .finally(() => process.exit(0));
  });

  serve({ fetch: app.fetch, port: config.port, hostname: '0.0.0.0' }, (info) => {
    console.log(JSON.stringify({ msg: 'gateway listening', port: info.port, indexedThrough: indexer.indexedThrough.toString(), asp: asp.stats(), nymExits: exits.size }));
  });
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
