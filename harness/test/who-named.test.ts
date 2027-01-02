import { describe, expect, it } from 'vitest';

import { loggedBy, numberAsWord, replacedTunnels, whoNamed } from '../src/who-named.js';

const names = { depositor: ['0xDE'.padEnd(42, '1')], agent: ['0xA6'.padEnd(42, '2')], payment: ['0xFA'.padEnd(42, '3')] };
const sources = { deposit: 'aa', payment: 'bb' };
const ask = (source: string, about?: string) => ({ source: `src-${source}`, viaMixnet: true, provider: 'rpc', addresses: about ? [about.toLowerCase()] : [] });

describe('whoNamed', () => {
  it('gives each address the things it named, and leaves strangers out', () => {
    const rows = whoNamed(
      [ask('aa', names.depositor[0]), ask('aa'), ask('bb', names.payment[0]), ask('bb'), ask('cc', names.agent[0]), ask('cc'), ask('dd')],
      sources,
      names,
    );
    expect(rows.map(({ source, tunnel, requests, depositor, agent, payment }) => [source, tunnel, requests, depositor, agent, payment])).toEqual([
      ['cc', "agent's own", 2, 0, 1, 0],
      ['aa', 'deposit', 2, 1, 0, 0],
      ['bb', 'payment', 2, 0, 0, 1],
    ]);
  });

  it('shows a paying end that named the agent', () => {
    const [row] = whoNamed([ask('bb', names.payment[0]), ask('bb', names.agent[0])], sources, names);
    expect(row).toMatchObject({ tunnel: 'payment', agent: 1, payment: 1 });
  });

  it("knows the agent's number in a registry read as well as its wallet", () => {
    expect(numberAsWord('3640')).toBe('0x0000000000000000000000000000000000000e38');
  });

  it('does not take the tag of an address for something it named', () => {
    const [row] = whoNamed([ask(names.agent[0]!.slice(2).toLowerCase(), names.depositor[0])], sources, names);
    expect(row).toMatchObject({ agent: 0, depositor: 1 });
  });
});

describe('replacedTunnels', () => {
  const from = (source: string, ...services: string[]) => services.map((provider) => ({ source: `src-${source}`, viaMixnet: true, provider }));
  const rows = [
    { source: 'aa', tunnel: 'deposit' },
    { source: 'bb', tunnel: 'payment' },
  ] as const;
  const sent = [
    { end: 'deposit', kind: 'rpc.read', calls: 2 },
    { end: 'payment', kind: 'rpc.logs', calls: 3 },
    { end: 'payment', kind: 'asp.leaves', calls: 2 },
    { end: 'payment', kind: 'echo', calls: 2 },
  ] as const;
  const last = [...from('aa', 'rpc', 'rpc'), ...from('bb', 'rpc', 'asp')];

  it('finds the address that holds exactly what an end is missing', () => {
    expect([...replacedTunnels(sent, [...last, ...from('cc', 'rpc', 'rpc', 'asp')], rows)]).toEqual([['cc', 'payment']]);
  });

  it('does not take another visitor for one of its own', () => {
    expect(replacedTunnels(sent, [...last, ...from('cc', 'rpc', 'asp', 'asp')], rows).size).toBe(0);
    expect(replacedTunnels(sent, [...last, ...from('cc', 'rpc', 'rpc', 'asp', 'rpc')], rows).size).toBe(0);
  });

  it('looks for nothing when the last tunnels account for everything', () => {
    const whole = [...from('aa', 'rpc', 'rpc'), ...from('bb', 'rpc', 'rpc', 'rpc', 'asp', 'asp'), ...from('cc', 'rpc')];
    expect(replacedTunnels(sent, whole, rows).size).toBe(0);
  });

  it('knows which requests the services log', () => {
    expect((['rpc.agent', 'asp.leaves', 'relayer.quote', 'faucet', 'echo', 'provider.log', 'paymaster.ask'] as const).map(loggedBy)).toEqual([
      'rpc',
      'asp',
      'relayer',
      'faucet',
      undefined,
      undefined,
      undefined,
    ]);
  });
});
