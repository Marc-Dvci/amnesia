/**
 * One private payment end to end, printed step by step, with every request it sent grouped by flow.
 *
 * Usage: pnpm --filter @amnesia/harness rehearse <deployment.json> <services.json> [direct|one-tunnel|two-tunnels] [out.json]
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { NETWORK_SETUPS, runSession, type NetworkSetup } from './session.js';

async function main(): Promise<void> {
  const [deploymentPath, servicesPath, setup = 'direct', out] = process.argv.slice(2).filter((a) => a !== '--');
  if (!deploymentPath || !servicesPath || !NETWORK_SETUPS.includes(setup as NetworkSetup)) {
    throw new Error(`usage: rehearse <deployment.json> <services.json> [${NETWORK_SETUPS.join('|')}] [out.json]`);
  }
  const cwd = process.env.INIT_CWD ?? process.cwd();
  const result = await runSession({
    deploymentPath: resolve(cwd, deploymentPath),
    servicesPath: resolve(cwd, servicesPath),
    setup: setup as NetworkSetup,
    depositDollars: process.env.DEPOSIT_DOLLARS ?? '1200',
    payDollars: process.env.PAY_DOLLARS ?? '300',
    log: (line) => console.log(`  ${line}`),
  });
  const seconds = ((result.finishedAt - result.startedAt) / 1000).toFixed(1);
  const tunnels = result.tunnelSetupMs.join(' + ') || 'none';
  console.log(`\n${setup}: ${seconds} s, tunnels ${tunnels} ms, attempts ${result.attempts.deposit} + ${result.attempts.pay}`);
  console.log(
    `  deposit    ${result.deposit.amount} tUSDT  ${result.deposit.depositTx}  source ${result.deposit.echo.tag} mixnet=${result.deposit.echo.viaMixnet}`,
  );
  console.log(
    `  withdrawal ${result.pay.amount} tUSDT  ${result.pay.withdrawalTx}  source ${result.pay.echo.tag} mixnet=${result.pay.echo.viaMixnet}, relay fee ${result.pay.relayFee}`,
  );
  console.log('\nflows:');
  for (const row of result.flows) {
    console.log(`  ${row.kind.padEnd(16)} ${row.route.padEnd(9)} n=${String(row.count).padStart(3)} fail=${row.failures} median=${row.medianMs} ms`);
  }
  if (out) writeFileSync(resolve(cwd, out), `${JSON.stringify(result, null, 2)}\n`);
  process.exit(0);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
