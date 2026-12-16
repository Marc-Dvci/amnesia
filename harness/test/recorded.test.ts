import type { WithdrawalLink } from '@amnesia/linker';
import type { FlowRecord } from '@amnesia/mixnet';
import { describe, expect, it } from 'vitest';

import { pickBatch, reduce } from '../src/recorded.js';
import type { SessionResult } from '../src/session.js';

const record = (kind: FlowRecord['kind'], side: FlowRecord['side'], status = 200): FlowRecord => ({
  id: 0,
  kind,
  route: 'mixnet',
  side,
  method: 'POST',
  origin: 'https://gw.test',
  path: '/',
  rpcMethods: [],
  startedAt: 0,
  durationMs: 1,
  status,
  ok: status === 200,
  bytesOut: 0,
  bytesIn: 0,
});

const session = (depositTag: string, payTag: string): SessionResult =>
  ({
    setup: 'two-tunnels',
    startedAt: 0,
    finishedAt: 190_400,
    deposit: { depositTx: '0xd1', echo: { tag: depositTag, viaMixnet: true } },
    pay: { withdrawalTx: '0xe1', echo: { tag: payTag, viaMixnet: true } },
    records: [
      record('rpc.read', 'deposit'),
      record('faucet', 'deposit'),
      record('rpc.read', 'withdraw'),
      record('rpc.read', 'withdraw', 0),
      record('asp.leaves', 'withdraw'),
      record('relayer.relay', 'withdraw'),
      record('echo', 'withdraw'),
    ],
  }) as unknown as SessionResult;

const link: WithdrawalLink = {
  withdrawalTx: '0xe1',
  candidates: ['0xd1'],
  onChainSet: 7,
  withdrawalEvidence: [],
  depositEvidence: {
    '0xd1': [
      { vector: 'depositor-read', provider: 'rpc', source: 'src-b', t: 1 },
      { vector: 'depositor-read', provider: 'rpc', source: 'src-b', t: 2 },
      { vector: 'faucet-drip', provider: 'faucet', source: 'src-a', t: 0 },
    ],
  },
};

describe('reduce', () => {
  it('counts the requests that reached each service, per end, leaving out unanswered ones and the echo', () => {
    const r = reduce(session('src-a', 'src-b'), link);
    expect(r.deposit).toEqual({ rpc: 1, faucet: 1 });
    expect(r.payment).toEqual({ rpc: 1, asp: 1, relayer: 1 });
    expect(r.seconds).toBe(190);
  });

  it('counts paying-end reads that named the depositor, and keeps the link', () => {
    const r = reduce(session('src-a', 'src-b'), link);
    expect(r.namesDepositor).toBe(2);
    expect(r.candidates).toEqual(['0xd1']);
    expect(r.depositsOpen).toBe(7);
  });

  it('counts no naming when both ends share one source: the address already links them', () => {
    expect(reduce(session('src-b', 'src-b'), link).namesDepositor).toBe(0);
  });

  it('leaves a payment with no link untied', () => {
    expect(reduce(session('src-a', 'src-b'), undefined)).toMatchObject({ candidates: [], depositsOpen: 0, namesDepositor: 0 });
  });
});

describe('pickBatch', () => {
  it('takes the latest batch that has all three setups', () => {
    const files = [
      'b2-session-1-direct.json',
      'b2-session-1-two-tunnels.json',
      'b2-session-3-amnesia.json',
      'b3-session-1-direct.json',
      'b3-session-2-amnesia.json',
      'b3-session-1-amnesia.json',
      'b3-session-2-two-tunnels.json',
      'b10-session-1-amnesia.json',
    ];
    expect(pickBatch(files)).toEqual({
      direct: 'b3-session-1-direct.json',
      'two-tunnels': 'b3-session-2-two-tunnels.json',
      amnesia: 'b3-session-1-amnesia.json',
    });
  });

  it('finds nothing when no batch is complete', () => {
    expect(pickBatch(['b1-session-1-direct.json', 'b1-session-1-amnesia.json', 'notes.json'])).toBeUndefined();
  });
});
