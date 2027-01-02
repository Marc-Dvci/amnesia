import { renderToStaticMarkup } from 'react-dom/server';
import { toHex } from 'viem';
import { describe, expect, it } from 'vitest';

import type { Saved, Wallet } from '../src/lib/wallet';
import { Steps } from '../src/views/Steps';
import { Yours } from '../src/views/Yours';

const dollars = (n: number) => toHex(BigInt(n) * 10n ** 18n);
const keys = { address: '0x1111111111111111111111111111111111111111' as const };
const payee = { kind: 'address' as const, address: keys.address };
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
  it('starts with one click: it suggests a passphrase, and offers to choose another or to restore a backup', () => {
    const html = renderToStaticMarkup(<Steps wallet={wallet({ lock: 'new' })} />);
    expect(html).toMatch(/<button class="primary">Receive the payment<\/button>/);
    expect(html).toMatch(/Your passphrase is <code>[a-z]+(-[a-z]+){4}<\/code>/);
    expect(html).toContain('Choose my own');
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
      payee,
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
      payee,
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
    const hold = { payee, amount: dollars(300), gasTopUp: true, from: 0, since };
    const html = renderToStaticMarkup(<Steps wallet={wallet({ saved: { paid: true, deposit }, notes: { active: dollars(1200), pending: '0x0' }, hold })} />);
    expect(html).toContain(says);
    expect(html).toContain(button);
    expect(html).toContain('300 tUSDT to 0x1111…1111');
    expect(html).toContain('Stop waiting');
    expect(html).not.toContain('Take the deposit back');
  });
});

describe('Steps, paying an agent', () => {
  const ready = { saved: { paid: true, deposit }, notes: { active: dollars(1200), pending: '0x0' as const } };
  const agent = { agentId: '3632', name: 'Test print shop' };
  const base = { id: 'q', amount: dollars(300), fee: dollars(0), received: dollars(300), crowd: 2, gasTopUp: true, at: Date.now() };
  const byNumber = { kind: 'agent' as const, agentId: '3632' };
  const paid = {
    txHash: '0xab' as const,
    to: '0x2222222222222222222222222222222222222222' as const,
    kind: 'one-time' as const,
    agent,
    received: dollars(300),
    fee: '0x0' as const,
    at: Date.now(),
  };
  const mine = { ...agent, keys: {} as never, txHash: '0xcd' as const };

  it('offers a test agent of your own, and one that is already there', () => {
    const html = renderToStaticMarkup(<Steps wallet={wallet(ready)} />);
    expect(html).toContain('0x… or an agent&#x27;s number');
    expect(html).toContain('Make a test agent');
    expect(html).toContain('Pay agent 3632');
  });

  it('offers your own agent once it has its number', () => {
    const html = renderToStaticMarkup(<Steps wallet={wallet({ ...ready, saved: { ...ready.saved, agent: mine } })} />);
    expect(html).toContain('Pay your test agent, 3632');
    expect(html).not.toContain('Make a test agent');
  });

  it('says what the chain will show of a payment to a one-time address, and what it will not', () => {
    const html = renderToStaticMarkup(<Steps wallet={wallet({ ...ready, quote: { ...base, kind: 'one-time', to: paid.to, agent, payee: byNumber } })} />);
    expect(html).toContain('agent 3632</a> (Test print shop) at 0x2222…2222, an address made for this payment');
    expect(html).toContain('neither which deposit paid nor that this agent was paid');
  });

  it('says it when an agent can only be paid at its public wallet', () => {
    const html = renderToStaticMarkup(<Steps wallet={wallet({ ...ready, quote: { ...base, kind: 'address', to: paid.to, agent, payee: byNumber } })} />);
    expect(html).toContain('at its public wallet');
    expect(html).toContain('so that this agent was paid');
  });

  it('names a held payment by the number', () => {
    const hold = { payee: byNumber, amount: dollars(300), gasTopUp: true, from: 0, since: 1 };
    expect(renderToStaticMarkup(<Steps wallet={wallet({ ...ready, hold })} />)).toContain('300 tUSDT to agent 3632 waits for 2 more deposits');
  });

  it('shows what the agent found, or lets it look again', () => {
    const saved = { ...ready.saved, agent: mine };
    const found = renderToStaticMarkup(<Steps wallet={wallet({ ...ready, saved: { ...saved, payments: [{ ...paid, found: dollars(300) }] } })} />);
    expect(found).toContain('The agent found 300 tUSDT there with its own keys');
    expect(found).not.toContain('Let the agent look for it');
    const notYet = renderToStaticMarkup(<Steps wallet={wallet({ ...ready, saved: { ...saved, payments: [paid] } })} />);
    expect(notYet).toContain('Let the agent look for it');
  });

  it("has no keys to look with for somebody else's agent", () => {
    const html = renderToStaticMarkup(<Steps wallet={wallet({ ...ready, saved: { ...ready.saved, payments: [paid] } })} />);
    expect(html).toContain('300 tUSDT to ');
    expect(html).not.toContain('Let the agent look for it');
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
