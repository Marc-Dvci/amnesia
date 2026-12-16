import { describe, expect, it } from 'vitest';

import { depositEvidence, linkWithdrawals, meanOpenAfterStrikingTied, recencyRank, scoreLinks, scoreTiming, withdrawalEvidence } from '../src/index.js';
import type { ChainDeposit, ChainWithdrawal, ProviderEvent } from '../src/index.js';

const ALICE = '0xA11cE00000000000000000000000000000000001';
const BOB = '0xB0b0000000000000000000000000000000000002';
const FRESH_A = '0xFeE5000000000000000000000000000000000003';
const FRESH_B = '0xFeE5000000000000000000000000000000000004';

const depA: ChainDeposit = { txHash: '0xd1', depositor: ALICE, time: 1_000, label: '0x1a' };
const depB: ChainDeposit = { txHash: '0xd2', depositor: BOB, time: 2_000, label: '0x2b' };
const wA: ChainWithdrawal = { txHash: '0xw1', recipient: FRESH_A, time: 10_000 };
const wB: ChainWithdrawal = { txHash: '0xw2', recipient: FRESH_B, time: 11_000 };

const broadcast = (source: string, sender: string, t = 1_000): ProviderEvent => ({
  t,
  provider: 'rpc',
  source,
  action: 'broadcast',
  sender,
});
const relay = (source: string, recipient: string, t = 9_500): ProviderEvent => ({
  t,
  provider: 'relayer',
  source,
  action: 'relay-submit',
  recipient,
});

describe('linkWithdrawals', () => {
  it('links a withdrawal to the one deposit broadcast from the same source', () => {
    const events = [broadcast('home-a', ALICE), broadcast('home-b', BOB, 2_000), relay('home-a', FRESH_A), relay('home-b', FRESH_B, 10_500)];
    const links = linkWithdrawals(events, [depA, depB], [wA, wB]);
    expect(links.map((l) => l.candidates)).toEqual([['0xd1'], ['0xd2']]);
  });

  it('finds no link when each end of the payment arrives from a different source', () => {
    const events = [broadcast('exit-1', ALICE), relay('exit-2', FRESH_A)];
    const [link] = linkWithdrawals(events, [depA, depB], [wA]);
    expect(link?.candidates).toEqual([]);
    expect(link?.onChainSet).toBe(2);
  });

  it('narrows to every deposit that shares the withdrawal source', () => {
    const events = [broadcast('shared-exit', ALICE), broadcast('shared-exit', BOB, 2_000), relay('shared-exit', FRESH_A)];
    const [link] = linkWithdrawals(events, [depA, depB], [wA]);
    expect(link?.candidates).toEqual(['0xd1', '0xd2']);
  });

  it('never offers a deposit made after the withdrawal', () => {
    const late: ChainDeposit = { txHash: '0xd9', depositor: ALICE, time: 20_000 };
    const events = [broadcast('home-a', ALICE, 20_000), relay('home-a', FRESH_A)];
    const [link] = linkWithdrawals(events, [late], [wA]);
    expect(link?.candidates).toEqual([]);
    expect(link?.onChainSet).toBe(0);
  });

  it('matches addresses whatever their case', () => {
    const events = [broadcast('home-a', ALICE.toLowerCase()), relay('home-a', FRESH_A.toUpperCase().replace('0X', '0x'))];
    const [link] = linkWithdrawals(events, [depA], [wA]);
    expect(link?.candidates).toEqual(['0xd1']);
  });

  it('ignores events outside the window', () => {
    const events = [broadcast('home-a', ALICE, 1_000), relay('home-a', FRESH_A, 9_500)];
    const [link] = linkWithdrawals(events, [depA], [wA], { windowMs: 5_000 });
    expect(link?.candidates).toEqual([]);
  });

  it('keeps the evidence that produced each candidate', () => {
    const events = [broadcast('home-a', ALICE), relay('home-a', FRESH_A)];
    const [link] = linkWithdrawals(events, [depA], [wA]);
    expect(link?.withdrawalEvidence.map((e) => e.vector)).toEqual(['relay-recipient']);
    expect(link?.depositEvidence['0xd1']?.map((e) => e.vector)).toEqual(['broadcast-sender']);
  });
});

describe('depositEvidence', () => {
  it.each([
    ['broadcast-sender', { action: 'broadcast', sender: ALICE }],
    ['depositor-read', { action: 'read', address: ALICE }],
    ['faucet-drip', { action: 'faucet-drip', address: ALICE, provider: 'faucet' }],
    ['label-status', { action: 'label-status', label: '0x1A', provider: 'asp' }],
    ['depositor-read', { action: 'read', addresses: [ALICE.toLowerCase()] }],
    ['depositor-read', { action: 'logs', addresses: [ALICE] }],
  ] as const)('ties a source to the deposit through %s', (vector, fields) => {
    const event = { t: 1, provider: 'rpc', source: 's', ...fields } as ProviderEvent;
    expect(depositEvidence(depA, [event]).map((e) => e.vector)).toEqual([vector]);
  });

  it.each([
    ['a broadcast by someone else', { action: 'broadcast', sender: BOB }],
    ['a read of another account', { action: 'read', address: BOB }],
    ['a label query for another deposit', { action: 'label-status', label: '0x2b' }],
    ['a bulk log scan', { action: 'logs' }],
  ] as const)('gives nothing for %s', (_name, fields) => {
    const event = { t: 1, provider: 'rpc', source: 's', ...fields } as ProviderEvent;
    expect(depositEvidence(depA, [event])).toEqual([]);
  });
});

describe('withdrawalEvidence', () => {
  it.each([
    ['relay-recipient', { action: 'relay-submit', recipient: FRESH_A, provider: 'relayer' }],
    ['relay-recipient', { action: 'relay-quote', recipient: FRESH_A, provider: 'relayer' }],
    ['recipient-read', { action: 'read', address: FRESH_A }],
    ['receipt-poll', { action: 'receipt-poll', txHash: '0xW1' }],
  ] as const)('ties a source to the withdrawal through %s', (vector, fields) => {
    const event = { t: 1, provider: 'rpc', source: 's', ...fields } as ProviderEvent;
    expect(withdrawalEvidence(wA, [event]).map((e) => e.vector)).toEqual([vector]);
  });

  it('gives nothing for a relay to another recipient', () => {
    expect(withdrawalEvidence(wA, [relay('s', FRESH_B)])).toEqual([]);
  });
});

describe('scoreLinks', () => {
  it('counts unique links, narrowed sets and misses against the truth', () => {
    const links = [
      { withdrawalTx: '0xw1', candidates: ['0xd1'], onChainSet: 5, withdrawalEvidence: [], depositEvidence: {} },
      { withdrawalTx: '0xw2', candidates: ['0xd2', '0xd3'], onChainSet: 5, withdrawalEvidence: [], depositEvidence: {} },
      { withdrawalTx: '0xw3', candidates: [], onChainSet: 5, withdrawalEvidence: [], depositEvidence: {} },
    ];
    const truth = [
      { depositTx: '0xd1', withdrawalTx: '0xw1' },
      { depositTx: '0xd2', withdrawalTx: '0xw2' },
      { depositTx: '0xd4', withdrawalTx: '0xw3' },
    ];
    expect(scoreLinks(links, truth)).toEqual({
      withdrawals: 3,
      linkedUniquely: 1,
      narrowed: 1,
      unlinked: 1,
      meanAnonymitySet: (1 + 2 + 5) / 3,
    });
  });

  it('counts a wrong unique candidate as unlinked and falls back to the chain set', () => {
    const links = [{ withdrawalTx: '0xw1', candidates: ['0xd9'], onChainSet: 4, withdrawalEvidence: [], depositEvidence: {} }];
    expect(scoreLinks(links, [{ depositTx: '0xd1', withdrawalTx: '0xw1' }])).toMatchObject({
      linkedUniquely: 0,
      unlinked: 1,
      meanAnonymitySet: 4,
    });
  });

  it('skips withdrawals without a known truth', () => {
    const links = [{ withdrawalTx: '0xw7', candidates: [], onChainSet: 1, withdrawalEvidence: [], depositEvidence: {} }];
    expect(scoreLinks(links, []).withdrawals).toBe(0);
  });
});

describe('recencyRank', () => {
  const deposits: ChainDeposit[] = [
    { txHash: '0xd1', depositor: ALICE, time: 1_000 },
    { txHash: '0xd2', depositor: BOB, time: 5_000 },
    { txHash: '0xd3', depositor: BOB, time: 9_000 },
    { txHash: '0xd4', depositor: BOB, time: 20_000 },
  ];

  it('gives 1 to the last deposit before the withdrawal', () => {
    expect(recencyRank(wA, deposits, '0xd3')).toBe(1);
    expect(recencyRank(wA, deposits, '0xD1')).toBe(3);
  });

  it('gives nothing for a deposit made after the withdrawal, or unknown', () => {
    expect(recencyRank(wA, deposits, '0xd4')).toBeUndefined();
    expect(recencyRank(wA, deposits, '0xd9')).toBeUndefined();
  });

  it('counts a deposit in the same block as made before the right one', () => {
    const same = [...deposits, { txHash: '0xd5', depositor: ALICE, time: 9_000 }];
    expect(recencyRank(wA, same, '0xd3')).toBe(2);
  });
});

describe('scoreTiming', () => {
  it('counts how often the right deposit is the last one, or among the last three, before its withdrawal', () => {
    const deposits: ChainDeposit[] = [1, 2, 3, 4, 5].map((n) => ({ txHash: `0xd${n}`, depositor: ALICE, time: n * 1_000 }));
    const withdrawals: ChainWithdrawal[] = [
      { txHash: '0xw1', recipient: FRESH_A, time: 5_500 },
      { txHash: '0xw2', recipient: FRESH_B, time: 6_000 },
      { txHash: '0xw3', recipient: FRESH_B, time: 7_000 },
    ];
    const truth = [
      { depositTx: '0xd5', withdrawalTx: '0xw1' },
      { depositTx: '0xd3', withdrawalTx: '0xw2' },
      { depositTx: '0xd1', withdrawalTx: '0xw3' },
    ];
    expect(scoreTiming(deposits, withdrawals, truth)).toEqual({
      withdrawals: 3,
      mostRecent: 1,
      amongLastThree: 2,
      medianRank: 3,
      medianGapSeconds: 3,
    });
  });

  it('skips pairs it cannot place', () => {
    expect(scoreTiming([depA], [wA], [{ depositTx: '0xd9', withdrawalTx: '0xw1' }]).withdrawals).toBe(0);
  });
});

describe('meanOpenAfterStrikingTied', () => {
  const deposits: ChainDeposit[] = [1, 2, 3, 4].map((n) => ({ txHash: `0xd${n}`, depositor: ALICE, time: n * 1_000 }));
  const withdrawals: ChainWithdrawal[] = [
    { txHash: '0xw1', recipient: FRESH_A, time: 5_000 },
    { txHash: '0xw2', recipient: FRESH_B, time: 6_000 },
  ];
  const link = (withdrawalTx: string, candidates: string[]) => ({ withdrawalTx, candidates, onChainSet: 4, withdrawalEvidence: [], depositEvidence: {} });

  it('strikes out deposits the logs tie alone to another withdrawal', () => {
    const links = [link('0xw1', ['0xd1']), link('0xw2', [])];
    expect(meanOpenAfterStrikingTied(links, deposits, withdrawals, [{ depositTx: '0xd4', withdrawalTx: '0xw2' }])).toBe(3);
  });

  it('keeps deposits tied to several withdrawals, since none is certain', () => {
    const links = [link('0xw1', ['0xd1', '0xd2']), link('0xw2', [])];
    expect(meanOpenAfterStrikingTied(links, deposits, withdrawals, [{ depositTx: '0xd4', withdrawalTx: '0xw2' }])).toBe(4);
  });

  it('uses the candidates when the logs tie the withdrawal to its own deposit', () => {
    const links = [link('0xw1', ['0xd1', '0xd3'])];
    expect(meanOpenAfterStrikingTied(links, deposits, withdrawals, [{ depositTx: '0xd3', withdrawalTx: '0xw1' }])).toBe(2);
  });
});
