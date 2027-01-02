import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { headersFor, parseHeaders } from '../scripts/headers.mjs';
import { NYM_SETUP_HOSTS, workerAllows } from '../src/lib/worker-allow';

const ORIGIN = 'https://amnesia-wallet.pages.dev';
const allows = (url: string, settingUp: boolean): boolean => workerAllows(new URL(url), ORIGIN, settingUp);

describe('workerAllows', () => {
  it.each([
    [`${ORIGIN}/circuits/deposit.wasm`, true],
    ['data:application/wasm;base64,AA==', true],
    ['blob:https://amnesia-wallet.pages.dev/1234', true],
    ['https://validator.nymtech.net/api/v1/nym-nodes', true],
    ['wss://gateway.nym.example:9001', true],
    ['wss://amnesia-gateway-jviijqrfdq-ew.a.run.app/rpc', false],
    ['wss://gateway.nym.example', false],
    ['https://amnesia-gateway-jviijqrfdq-ew.a.run.app/rpc', false],
    ['https://bsc-testnet-rpc.publicnode.com', false],
  ])('while the tunnel is set up: %s -> %s', (url, expected) => {
    expect(allows(url, true)).toBe(expected);
  });

  it.each([
    'https://validator.nymtech.net/api/v1/nym-nodes',
    'https://rpc.nymtech.net',
    'wss://gateway.nym.example:9001',
    'wss://amnesia-gateway-jviijqrfdq-ew.a.run.app/rpc',
    'https://amnesia-gateway-jviijqrfdq-ew.a.run.app/rpc',
  ])('once the tunnel is open, refuses %s', (url) => {
    expect(allows(url, false)).toBe(false);
  });

  it('keeps the worker its own origin once the tunnel is open', () => {
    expect(allows(`${ORIGIN}/circuits/transact_1x2.zkey`, false)).toBe(true);
  });

  it("names the same Nym hosts as the worker's Content-Security-Policy", () => {
    const rules = parseHeaders(readFileSync(join(import.meta.dirname, '..', 'public', '_headers'), 'utf8'));
    const csp = headersFor(rules, '/workers/end.worker-abc.js').get('content-security-policy') ?? '';
    const connect = csp
      .split(';')
      .map((d) => d.trim().split(/\s+/))
      .find(([name]) => name === 'connect-src')
      ?.slice(1);
    const hosts = (connect ?? []).filter((s) => s.startsWith('https://')).map((s) => new URL(s).hostname);
    expect(new Set(hosts)).toEqual(new Set(NYM_SETUP_HOSTS));
  });
});
