import { renderToStaticMarkup } from 'react-dom/server';
import { toHex } from 'viem';
import { describe, expect, it } from 'vitest';

import { gap, publicFacts } from '../src/lib/exposure';
import type { Saved, Wallet } from '../src/lib/wallet';
import { Yours } from '../src/views/Yours';

const dollars = (n: number) => toHex(BigInt(n) * 10n ** 18n);
const at = (h: number, m: number) => new Date(2026, 11, 16, h, m).getTime();
const keys = { address: '0x1111111111111111111111111111111111111111' as const };
const payment = {
  txHash: '0xab' as const,
  to: '0x2222222222222222222222222222222222222222' as const,
  kind: 'address' as const,
  received: dollars(300),
  fee: '0x0' as const,
};

describe('gap', () => {
  it.each([
    [0, '0 min'],
    [4 * 60_000 + 20_000, '4 min'],
    [59 * 60_000, '59 min'],
    [125 * 60_000, '2 h 05 min'],
    [-5_000, '0 min'],
  ])('%i ms reads %s', (ms, text) => {
    expect(gap(ms)).toBe(text);
  });
});

describe('publicFacts', () => {
  it('lists both amounts, both times and the gap after a payment', () => {
    const facts = publicFacts({ keys, deposit: { txHash: '0x01', amount: dollars(1200), at: at(9, 12) }, payments: [{ ...payment, at: at(18, 40) }] });
    expect(facts).toEqual([
      { what: 'Your deposit', value: '1,200 tUSDT from 0x1111…1111 at 09:12' },
      { what: 'Your payment', value: '300 tUSDT to 0x2222…2222 at 18:40' },
      { what: 'Time between them', value: '9 h 28 min' },
    ]);
  });

  it('keeps the amount and the recipient of a transfer inside the pool out of the list', () => {
    const facts = publicFacts({
      keys,
      deposit: { txHash: '0x01', amount: dollars(1200), at: at(9, 12) },
      payments: [{ ...payment, kind: 'pool', at: at(9, 40) }],
    });
    expect(facts?.[1]).toEqual({ what: 'Your payment', value: 'a transfer inside the pool at 09:40; the amount and the recipient stay hidden' });
  });

  it('shows the address an agent was paid at, and that nothing there names the agent', () => {
    const facts = publicFacts({
      keys,
      deposit: { txHash: '0x01', amount: dollars(1200), at: at(9, 12) },
      payments: [{ ...payment, kind: 'one-time', agent: { agentId: '3632' }, at: at(9, 40) }],
    });
    expect(facts?.slice(1, 3)).toEqual([
      { what: 'Your payment', value: '300 tUSDT to 0x2222…2222, an address never used before, at 09:40' },
      { what: 'Agent 3632', value: 'its number and its public wallet, not that it was paid' },
    ]);
  });

  it('says nothing before the first payment', () => {
    expect(publicFacts({ keys, deposit: { txHash: '0x01', amount: dollars(1200), at: at(9, 12) }, payments: [] })).toBeUndefined();
  });
});

describe('Yours', () => {
  const wallet = (saved: Partial<Saved>): Wallet =>
    ({ saved: { keys, paid: true, payments: [], sources: {}, seen: { deposit: [], pay: [] }, ...saved } }) as unknown as Wallet;

  it('shows what stays public once a payment is made', () => {
    const html = renderToStaticMarkup(
      <Yours wallet={wallet({ deposit: { txHash: '0x01', amount: dollars(1200), at: at(9, 12) }, payments: [{ ...payment, at: at(9, 20) }] })} />,
    );
    expect(html).toContain('Still public on the chain');
    expect(html).toContain('<dd>8 min</dd>');
  });

  it('keeps the section out before a payment', () => {
    expect(renderToStaticMarkup(<Yours wallet={wallet({})} />)).not.toContain('Still public on the chain');
  });
});
