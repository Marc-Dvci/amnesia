// Asks each of the wallet's services directly and prints which ones answered. Plain Node, no wallet code.
// Usage: node scripts/reach.mjs <services.json>
import { readFileSync } from 'node:fs';

const services = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const targets = [
  ['RPC', services.rpcUrl],
  ['ASP', `${services.aspUrl}/association-set/root`],
  ['Relayer', `${services.relayerUrl}/v1/details`],
  ['Gas sponsor', services.paymasterUrl],
  ["BNB Chain's public node", 'https://bsc-testnet-dataseed.bnbchain.org'],
];
const ask = { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' };
const results = await Promise.all(
  targets.map(async ([name, url]) => {
    const get = name === 'ASP' || name === 'Relayer';
    const reached = await fetch(url, { ...(get ? {} : ask), signal: AbortSignal.timeout(30_000) }).then(
      () => true,
      () => false,
    );
    return { name, host: new URL(url).host, reached };
  }),
);
console.log(JSON.stringify(results));
