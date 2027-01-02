import { describe, expect, it } from 'vitest';

import { numberAsWord, whoNamed } from '../src/who-named.js';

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
