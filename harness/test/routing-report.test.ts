import type { FlowRecord } from '@amnesia/mixnet';
import { describe, expect, it } from 'vitest';

import type { LinkageReport } from '../src/linkage.js';
import { fillMarkers, renderBypass, renderEcho, renderFlowTable, renderLatency, routeCounts, type RoutingInputs } from '../src/routing-report.js';
import type { SessionResult } from '../src/session.js';

const record = (kind: FlowRecord['kind'], route: FlowRecord['route']): FlowRecord => ({
  id: 0,
  kind,
  route,
  side: 'withdraw',
  method: 'POST',
  origin: 'https://gw.test',
  path: '/rpc',
  rpcMethods: [],
  startedAt: 0,
  durationMs: 10,
  status: 200,
  ok: true,
  bytesOut: 0,
  bytesIn: 0,
});

const session = (setup: SessionResult['setup'], records: FlowRecord[]): SessionResult =>
  ({
    setup,
    records,
    deposit: {},
    pay: {},
    tunnelSetupMs: [],
    attempts: { deposit: 1, pay: 1 },
    flows: [],
    startedAt: 0,
    finishedAt: 0,
  }) as unknown as SessionResult;

const linkage: LinkageReport = {
  deposits: 12,
  withdrawals: 11,
  setups: [
    {
      setup: 'direct',
      sessions: 2,
      pooled: {} as never,
      rpcAlone: {} as never,
      vectors: {},
      sameSourceBothEnds: 2,
      mixnetBothEnds: 0,
      medianSeconds: 100,
      medianTunnelMs: null,
    },
    {
      setup: 'amnesia',
      sessions: 2,
      pooled: {} as never,
      rpcAlone: {} as never,
      vectors: {},
      sameSourceBothEnds: 0,
      mixnetBothEnds: 2,
      medianSeconds: 210,
      medianTunnelMs: 4800,
    },
  ],
  latency: [
    {
      kind: 'rpc.read',
      bySetup: { direct: { n: 100, medianMs: 150, p90Ms: 300, failures: 0 }, amnesia: { n: 80, medianMs: 900, p90Ms: 1800, failures: 1 } },
    },
    { kind: 'asp.root', bySetup: { direct: { n: 3, medianMs: 100, p90Ms: 120, failures: 0 } } },
  ],
};

const inputs: RoutingInputs = {
  linkage,
  sessions: [
    session('amnesia', [record('rpc.read', 'mixnet'), record('rpc.read', 'mixnet'), record('relayer.relay', 'mixnet')]),
    session('amnesia', [record('rpc.read', 'blocked'), record('rpc.logs', 'mixnet')]),
    session('direct', [record('rpc.read', 'clearnet')]),
  ],
  echoes: [
    {
      at: '2026-12-16T17:00:00Z',
      plain: { route: 'clearnet', ip: '198.51.100.7', viaMixnet: false, ms: [90, 100, 110] },
      mixnet: { route: 'mixnet', ip: '203.0.113.20', viaMixnet: true, ms: [900, 1000, 1200] },
      tunnelSetupMs: 4000,
    },
  ],
  browser: {
    url: 'https://amnesia.example/',
    at: '2026-12-16T17:10:00Z',
    seconds: 190,
    verdict: 'Nothing to join.',
    probes: { verdict: '24 of 24 refused', rows: [['fetch', 'refused by the guard', 'refused by the guard']] },
    contacts: [
      { how: 'http', host: 'amnesia.example', count: 40 },
      { how: 'http', host: 'validator.nymtech.net', count: 7 },
      { how: 'http', host: 'gw.test', count: 3 },
      { how: 'websocket', host: 'gateway.nym.example:9001', count: 2 },
    ],
    blockedByPolicy: ['gw.test'],
  },
};

describe('routeCounts', () => {
  it('counts each flow by route over one setup only', () => {
    const counts = routeCounts(inputs.sessions, 'amnesia');
    expect(counts.get('rpc.read')).toEqual({ mixnet: 2, blocked: 1 });
    expect(counts.get('rpc.logs')).toEqual({ mixnet: 1 });
    expect(counts.has('rpc.receipt')).toBe(false);
  });
});

describe('renderFlowTable', () => {
  const table = renderFlowTable(inputs);

  it('states the share of requests that left by the mixnet', () => {
    expect(table).toContain('Over 2 Amnesia payments, 4 of 5 service requests left by the mixnet (80 %)');
  });

  it('lists refusals, and says why a flow carried nothing', () => {
    expect(table).toContain('| RPC reads (balances, keys, gas, nonces) | Mixnet | 2 of 3 by mixnet, 1 refused |');
    expect(table).toContain('| RPC receipt polling | Mixnet | none: confirmations come from the bulk event reads above |');
    expect(table).toContain('| Relayer details | Mixnet | not called in these payments |');
  });

  it('lists the three clearnet exceptions', () => {
    expect(table).toContain('(exception 1)');
    expect(table).toContain('(exception 2)');
    expect(table).toContain('(exception 3)');
  });
});

describe('renderEcho', () => {
  it('shows both addresses with their medians, and the per-setup counts', () => {
    const text = renderEcho(inputs);
    expect(text).toContain('| 1 | 198.51.100.7 | no | 100 | 203.0.113.20 | yes | 1000 |');
    expect(text).toContain('| Amnesia | 2 | 0 of 2 | 2 of 2 |');
  });
});

describe('renderBypass', () => {
  it('names the role of every host the browser contacted', () => {
    const text = renderBypass(inputs);
    expect(text).toContain('| http | amnesia.example | 40 | the page and its circuit files |');
    expect(text).toContain('| http | gw.test | 3 | refused by the page policy, never sent |');
    expect(text).toContain('| websocket | gateway.nym.example:9001 | 2 | Nym entry gateway |');
  });

  it('says when no live run is saved', () => {
    expect(renderBypass({ ...inputs, browser: undefined })).toBe('No live browser run saved yet.');
  });
});

describe('renderLatency', () => {
  it('compares every flow measured in both setups and skips the others', () => {
    const text = renderLatency(inputs);
    expect(text).toContain('| RPC reads (balances, keys, gas, nonces) | 150 | 300 | 100 | 900 | 1800 | 80 | 6.0x |');
    expect(text).not.toContain('association-set root');
    expect(text).toContain('| Amnesia | 2 | 210 | 4800 |');
  });
});

describe('fillMarkers', () => {
  it('replaces the text between markers and keeps the rest', () => {
    const doc = 'intro\n<!-- generated:flows -->\nold\n<!-- /generated:flows -->\noutro';
    expect(fillMarkers(doc, { flows: 'new' })).toBe('intro\n<!-- generated:flows -->\nnew\n<!-- /generated:flows -->\noutro');
  });

  it('refuses a document that lost a marker', () => {
    expect(() => fillMarkers('no markers', { flows: 'x' })).toThrow('marker flows missing');
  });
});
