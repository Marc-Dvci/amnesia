import { renderToStaticMarkup } from 'react-dom/server';
import { toHex } from 'viem';
import { describe, expect, it } from 'vitest';

import type { Saved, Wallet } from '../src/lib/wallet';
import { Steps } from '../src/views/Steps';
import { Yours } from '../src/views/Yours';

const dollars = (n: number) => toHex(BigInt(n) * 10n ** 18n);
const keys = { address: '0x1111111111111111111111111111111111111111' as const };
const deposit = { txHash: '0xd0' as const, amount: dollars(1200), at: Date.now() - 120_000 };

const wallet = (over: Partial<Omit<Wallet, 'saved'>> & { saved?: Partial<Saved> }): Wallet =>
  ({
    lock: 'open',
    busy: undefined,
    notes: undefined,
    quote: undefined,
    ...over,
    saved: { keys, paid: false, payments: [], sources: {}, seen: { deposit: [], pay: [] }, ...over.saved },
  }) as unknown as Wallet;

describe('Steps, before the wallet is open', () => {
  it('asks for a passphrase before the first payment comes in, and offers a backup instead', () => {
    const html = renderToStaticMarkup(<Steps wallet={wallet({ lock: 'new' })} />);
    expect(html).toContain('Choose a passphrase');
    expect(html).toContain('type="password"');
    expect(html).toContain('autoComplete="new-password"');
    expect(html).toMatch(/<button class="primary" disabled="">Receive the payment<\/button>/);
    expect(html).toContain('Restore from a backup');
  });

  it('asks a locked wallet for its passphrase, and shows none of the steps', () => {
    const html = renderToStaticMarkup(<Steps wallet={wallet({ lock: 'locked' })} />);
    expect(html).toContain('Unlock your wallet');
    expect(html).toContain('autoComplete="current-password"');
    expect(html).not.toContain('Receive the payment');
    expect(html).toContain('Forget it and start a new wallet');
  });

  it('asks a wallet saved unencrypted by an earlier version to be locked first', () => {
    const html = renderToStaticMarkup(<Steps wallet={wallet({ lock: 'plain', saved: { paid: true, deposit } })} />);
    expect(html).toContain('Lock your wallet');
    expect(html).not.toContain('Pay from the pool');
  });
});

describe('Steps, open', () => {
  it('offers to take an untouched deposit back, and says that this is public', () => {
    const html = renderToStaticMarkup(<Steps wallet={wallet({ saved: { paid: true, deposit } })} />);
    expect(html).toContain('Take the deposit back');
    expect(html).toContain('the chain shows this account taking its deposit back');
  });

  it('no longer offers it once the deposit has paid', () => {
    const payment = { txHash: '0xab' as const, to: keys.address, kind: 'address' as const, received: dollars(300), fee: '0x0' as const, at: Date.now() };
    const html = renderToStaticMarkup(<Steps wallet={wallet({ saved: { paid: true, deposit, payments: [payment] } })} />);
    expect(html).not.toContain('Take the deposit back');
  });

  it('shows the exit, with its transaction, once the deposit went back', () => {
    const html = renderToStaticMarkup(
      <Steps wallet={wallet({ saved: { paid: true, deposit, exit: { txHash: '0xe0', value: dollars(1200), at: Date.now() } } })} />,
    );
    expect(html).toContain('You took 1,200 tUSDT back to 0x1111…1111');
    expect(html).toContain('https://testnet.bscscan.com/tx/0xe0');
    expect(html).not.toContain('Take the deposit back');
    expect(html).not.toContain('Open the paying end');
  });

  it('puts the timing of a payment made now next to its quote', () => {
    const quote = {
      id: 'q',
      kind: 'address' as const,
      amount: dollars(300),
      fee: dollars(0),
      received: dollars(300),
      to: keys.address,
      crowd: 2,
      gasTopUp: true,
      at: Date.now(),
    };
    const html = renderToStaticMarkup(<Steps wallet={wallet({ saved: { paid: true, deposit }, notes: { active: dollars(1200), pending: '0x0' }, quote })} />);
    expect(html).toContain('Timing: 2 other deposits since yours, made 2 min ago.');
    expect(html).toContain('paying now leaves yours among the last 3');
    expect(html).toContain('Wait for 3 more deposits');
  });

  it('does not offer to wait when the deposits could not be counted', () => {
    const quote = {
      id: 'q',
      kind: 'address' as const,
      amount: dollars(300),
      fee: dollars(0),
      received: dollars(300),
      to: keys.address,
      crowd: null,
      gasTopUp: true,
      at: 0,
    };
    const html = renderToStaticMarkup(<Steps wallet={wallet({ saved: { paid: true, deposit }, notes: { active: dollars(1200), pending: '0x0' }, quote })} />);
    expect(html).not.toContain('more deposits');
  });

  it.each([
    [1, 'waits for 2 more deposits in the pool', 'Review it now'],
    [2, 'waits for 1 more deposit in the pool', 'Review it now'],
    [3, '3 others have deposited since you began to wait', 'Review<'],
  ])('shows a held payment after %i deposits', (since, says, button) => {
    const hold = { to: keys.address, amount: dollars(300), gasTopUp: true, from: 0, since };
    const html = renderToStaticMarkup(<Steps wallet={wallet({ saved: { paid: true, deposit }, notes: { active: dollars(1200), pending: '0x0' }, hold })} />);
    expect(html).toContain(says);
    expect(html).toContain(button);
    expect(html).toContain('300 tUSDT to 0x1111…1111');
    expect(html).toContain('Stop waiting');
    expect(html).not.toContain('Take the deposit back');
  });
});

describe('Yours, after a payment', () => {
  it('says the network joins nothing, and what timing still can', () => {
    const payment = {
      txHash: '0xab' as const,
      to: '0x2222222222222222222222222222222222222222' as const,
      kind: 'address' as const,
      received: dollars(300),
      fee: '0x0' as const,
      at: deposit.at + 90_000,
      crowd: 0,
    };
    const ev = (provider: 'rpc' | 'relayer') => ({ t: 1, provider, action: 'read', source: 'x', viaMixnet: true, path: '/rpc' });
    const html = renderToStaticMarkup(
      <Yours
        wallet={wallet({
          saved: {
            paid: true,
            deposit,
            payments: [payment],
            sources: { deposit: { ip: '', tag: 'src-aa', viaMixnet: true }, pay: { ip: '', tag: 'src-bb', viaMixnet: true } },
            seen: { deposit: [ev('rpc')], pay: [ev('relayer')] },
          },
        })}
      />,
    );
    expect(html).toContain('<strong>The network joins nothing.</strong>');
    expect(html).toContain('<strong>Timing still can:</strong> yours was the last deposit before this payment, 2 min apart.');
  });
});
