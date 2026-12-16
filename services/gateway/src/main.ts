import { spawn } from 'node:child_process';

import { serve } from '@hono/node-server';
import { privateKeyToAccount } from 'viem/accounts';

import { createApp } from './app.js';
import { AspService } from './asp.js';
import { loadConfig } from './config.js';
import { Faucet } from './faucet.js';
import { ChainIndexer } from './indexer.js';
import { NymExits } from './nym-exits.js';
import { ProviderLog } from './provider-log.js';
import { UpstreamRpc } from './upstream.js';

/**
 * Starts the gateway, and the relayer next to it when `RELAYER_COMMAND` names one.
 */
async function main(): Promise<void> {
  const config = loadConfig();

  const relayerCommand = process.env.RELAYER_COMMAND;
  if (relayerCommand) {
    const relayer = spawn(relayerCommand, { shell: true, stdio: 'inherit', env: { ...process.env, RELAYER_ALERTS_DISABLED: 'true' } });
    relayer.on('exit', (code) => {
      console.error(`relayer exited with ${code}`);
      process.exit(1);
    });
  }

  const upstream = new UpstreamRpc(config.upstreamRpc);
  const indexer = new ChainIndexer(upstream, config.deployment, config.logsChunk);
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
        dailyLimit: config.faucetDailyLimit,
      })
    : undefined;

  await asp.start();
  const relayerAddress = process.env.RELAYER_KEY ? privateKeyToAccount(process.env.RELAYER_KEY as `0x${string}`).address : process.env.RELAYER_ADDRESS;
  const app = createApp({ config, upstream, indexer, asp, log, exits, faucet, relayerAddress });

  setInterval(() => void asp.tick().catch((error: unknown) => console.error('asp tick failed', error)), 15_000).unref();

  serve({ fetch: app.fetch, port: config.port, hostname: '0.0.0.0' }, (info) => {
    console.log(JSON.stringify({ msg: 'gateway listening', port: info.port, indexedThrough: indexer.indexedThrough.toString(), asp: asp.stats(), nymExits: exits.size }));
  });
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
