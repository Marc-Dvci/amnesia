import { describe, expect, it } from 'vitest';

import type { ServiceEvent } from '../src/lib/protocol';
import { SEEN_SKEW_MS, judge, namesOf, seenSince, traceEnd } from '../src/lib/verdict';

const DEPOSITOR = '0xD6B8000000000000000000000000000000008725';

const event = (provider: ServiceEvent['provider'], extra: Partial<ServiceEvent> = {}): ServiceEvent => ({
  t: 1,
  provider,
  action: 'read',
  source: 'src-x',
  viaMixnet: true,
  path: '/rpc',
  ...extra,
});

const OWN = { address: DEPOSITOR, txHash: `0x${'D1'.repeat(32)}`, label: `0x00${'0a'.repeat(31)}` };

const naming = event('rpc', { addresses: [DEPOSITOR.toLowerCase()] } as Partial<ServiceEvent>);
const echo = (tag: string) => ({ ip: '', tag, viaMixnet: true });

describe('traceEnd', () => {
  it('counts requests per service and the ones that name the depositor, whatever the case', () => {
    const end = traceEnd('src-1', [event('rpc'), event('rpc', { address: DEPOSITOR }), event('asp'), event('relayer')], namesOf({ address: DEPOSITOR }));
    expect(end).toEqual({ source: 'src-1', counts: { rpc: 2, asp: 1, relayer: 1 }, namesDepositor: 1 });
  });
});

describe('judge', () => {
  it('waits until both ends have come back from the services', () => {
    expect(judge({ deposit: echo('src-1') }, { deposit: [event('rpc')], pay: [] }, OWN).verdict).toBe('waiting');
  });

  it('calls it linked when the services saw one address at both ends', () => {
    expect(judge({ deposit: echo('src-1'), pay: echo('src-1') }, { deposit: [event('rpc')], pay: [event('relayer')] }, OWN).verdict).toBe('same-address');
  });

  it('calls it linked when the paying end names the depositor, even from another address', () => {
    const { verdict, payment } = judge({ deposit: echo('src-1'), pay: echo('src-2') }, { deposit: [event('rpc')], pay: [naming, event('relayer')] }, OWN);
    expect(verdict).toBe('names-depositor');
    expect(payment.namesDepositor).toBe(1);
  });

  it.each([
    ["the deposit's transaction", event('rpc', { txHash: `0x${'d1'.repeat(32)}` })],
    ["the deposit's label, as the gateway logs it", event('asp', { label: `0xa${'0a'.repeat(30)}` })],
  ])('calls it linked when the paying end asks about %s', (_what, asked) => {
    expect(judge({ deposit: echo('src-1'), pay: echo('src-2') }, { deposit: [event('rpc')], pay: [asked] }, OWN).verdict).toBe('names-depositor');
  });

  it('finds nothing to join with two addresses and no request naming the depositor', () => {
    expect(judge({ deposit: echo('src-1'), pay: echo('src-2') }, { deposit: [naming], pay: [event('rpc'), event('relayer')] }, OWN).verdict).toBe(
      'nothing-to-join',
    );
  });

  it('never marks the deposit end for naming its own account', () => {
    const { deposit } = judge({ deposit: echo('src-1'), pay: echo('src-2') }, { deposit: [naming, naming], pay: [event('relayer')] }, OWN);
    expect(deposit.namesDepositor).toBe(0);
  });
});

describe('seenSince', () => {
  it('reads an end back from when it first opened, with a margin for clocks', () => {
    expect(seenSince(1_800_000_000_000, 1_800_000_500_000)).toBe(1_800_000_000_000 - SEEN_SKEW_MS);
  });

  it('reads from now when the end has no opening time yet', () => {
    expect(seenSince(undefined, 1_800_000_500_000)).toBe(1_800_000_500_000 - SEEN_SKEW_MS);
  });

  it('never asks for a time before zero', () => {
    expect(seenSince(1_000, 2_000)).toBe(0);
  });
});
