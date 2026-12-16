/**
 * Asks the echo service which address it sees: first over the plain network, then through a fresh Nym
 * mixnet tunnel. The echo service answers with the source address and whether it belongs to a Nym exit
 * listed in the Nym directory.
 *
 * Usage: pnpm --filter @amnesia/harness echo <services.json> [out.json]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { clearnetTransport, openMixnetTunnel, type Transport } from '@amnesia/mixnet';
import type { ServiceEndpoints } from '@amnesia/wallet';

/** What the echo service said, three times over one route. */
export interface EchoRun {
  route: 'clearnet' | 'mixnet';
  ip: string;
  viaMixnet: boolean;
  /** Round trips, in milliseconds. */
  ms: number[];
}

/** Reads the echo service `times` times over one transport. */
export async function readEchoes(transport: Transport, echoUrl: string, times = 3): Promise<EchoRun> {
  const ms: number[] = [];
  let last: { ip: string; viaMixnet: boolean } | undefined;
  for (let i = 0; i < times; i++) {
    const started = performance.now();
    const response = await transport.fetch(echoUrl, { headers: { 'cache-control': 'no-store' } });
    if (!response.ok) throw new Error(`echo answered HTTP ${response.status}`);
    last = (await response.json()) as { ip: string; viaMixnet: boolean };
    ms.push(Math.round(performance.now() - started));
  }
  return { route: transport.route, ip: last!.ip, viaMixnet: last!.viaMixnet, ms };
}

async function main(): Promise<void> {
  const [servicesPath, out] = process.argv.slice(2).filter((a) => a !== '--');
  if (!servicesPath) throw new Error('usage: echo <services.json> [out.json]');
  const cwd = process.env.INIT_CWD ?? process.cwd();
  const services = JSON.parse(readFileSync(resolve(cwd, servicesPath), 'utf8')) as ServiceEndpoints;
  if (!services.echoUrl) throw new Error('services have no echo URL');
  const plain = await readEchoes(clearnetTransport, services.echoUrl);
  const tunnel = await openMixnetTunnel({ clientId: `amnesia-echo-${process.pid}-${Date.now()}` });
  const mixnet = await readEchoes(tunnel.transport, services.echoUrl);
  const result = { at: new Date().toISOString(), plain, mixnet, tunnelSetupMs: tunnel.setupMs };
  console.log(JSON.stringify(result, null, 2));
  if (out) writeFileSync(resolve(cwd, out), `${JSON.stringify(result, null, 2)}\n`);
  process.exit(0);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
