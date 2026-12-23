/**
 * Makes deposits from fresh accounts over the plain network, one after another: other people using the pool, for
 * the live test of a payment that waits for them.
 *
 * Usage: CIRCUITS_DIR=<dir> pnpm --filter @amnesia/harness deposits <deployment.json> <services.json> <count>
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { FlowRecorder, clearnetTransport } from '@amnesia/mixnet';
import { createAccountKeys, parseDeployment, type ServiceEndpoints } from '@amnesia/wallet';

import { runDepositEnd } from './payment.js';

const [deploymentPath, servicesPath, count] = process.argv.slice(2).filter((a) => a !== '--');
const circuits = process.env.CIRCUITS_DIR;
if (!deploymentPath || !servicesPath || !count || !circuits) throw new Error('usage: CIRCUITS_DIR=<dir> deposits <deployment.json> <services.json> <count>');
const cwd = process.env.INIT_CWD ?? process.cwd();
const deployment = parseDeployment(JSON.parse(readFileSync(resolve(cwd, deploymentPath), 'utf8')));
const services = JSON.parse(readFileSync(resolve(cwd, servicesPath), 'utf8')) as ServiceEndpoints;
for (let i = 1; i <= Number(count); i++) {
  const started = Date.now();
  const { depositTx } = await runDepositEnd(
    { deployment, services, circuits: { kind: 'directory', path: resolve(cwd, circuits) }, rpcClient: 'private' },
    createAccountKeys(),
    { transport: clearnetTransport, recorder: new FlowRecorder() },
    '100',
  );
  console.log(`deposit ${i} of ${count}: ${depositTx} in ${Math.round((Date.now() - started) / 1000)} s`);
}
process.exit(0);
