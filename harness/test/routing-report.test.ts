import type { FlowRecord } from '@amnesia/mixnet';
import { describe, expect, it } from 'vitest';

import type { LinkageReport } from '../src/linkage.js';
import type { AgentRun } from '../src/agent.js';
import {
  fillMarkers,
  namesSession,
  renderAgents,
  renderBypass,
  renderCrowd,
  renderEcho,
  renderFlowTable,
  renderGateway,
  renderLatency,
  renderMainnet,
  renderNamed,
  renderWire,
  routeCounts,
  type GatewayEvent,
  type RoutingInputs,
} from '../src/routing-report.js';
import type { MainnetRun } from '../src/mainnet.js';
import type { SessionResult } from '../src/session.js';
import type { Naming } from '../src/who-named.js';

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
      timing: {} as never,
      openAfterStrikingTied: 0,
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
      timing: {} as never,
      openAfterStrikingTied: 0,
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

describe('renderGateway', () => {
  const paid = (setup: SessionResult['setup'], account: string): SessionResult =>
    ({
      ...session(setup, []),
      deposit: { address: account, depositTx: `0xd${account.slice(3)}` },
      pay: { withdrawalTx: `0xe${account.slice(3)}`, recipient: `0xf${account.slice(3)}` },
    }) as unknown as SessionResult;
  const mine = paid('amnesia', '0xaaa1');
  const plain = paid('direct', '0xbbb2');
  const events: GatewayEvent[] = [
    { t: 1, source: 'src-exit1', viaMixnet: true, address: '0xAAA1' },
    { t: 2, source: 'src-exit1', viaMixnet: true, addresses: ['0xaaa1'] },
    { t: 3, source: 'src-exit2', viaMixnet: true, txHash: '0xeaa1' },
    { t: 4, source: 'src-exit2', viaMixnet: true, recipient: '0xfaa1' },
    { t: 5, source: 'src-home', viaMixnet: false, sender: '0xbbb2' },
    { t: 6, source: 'src-other', viaMixnet: false, address: '0xccc3' },
  ];

  it('ties a logged request to the payment whose account, transactions or recipient it names', () => {
    expect(events.filter((e) => namesSession(e, mine)).map((e) => e.t)).toEqual([1, 2, 3, 4]);
    expect(events.filter((e) => namesSession(e, plain)).map((e) => e.t)).toEqual([5]);
  });

  it('counts, per setup, the requests naming a payment that came from a listed Nym exit', () => {
    const table = renderGateway({ ...inputs, sessions: [mine, plain], events });
    expect(table).toContain('| Amnesia | 1 | 4 | 4 of 4 (100 %) |');
    expect(table).toContain('| Plain network | 1 | 1 | 0 of 1 (0 %) |');
  });

  it('puts what each end sent beside everything logged from its exit, during the payment and no other time', () => {
    const at = (side: FlowRecord['side'], kind: FlowRecord['kind'], rpcMethods: string[] = []): FlowRecord => ({ ...record(kind, 'mixnet'), side, rpcMethods });
    const both = {
      ...mine,
      startedAt: 1,
      finishedAt: 9,
      records: [at('deposit', 'rpc.read', ['a', 'b']), at('deposit', 'echo'), at('withdraw', 'asp.notes'), at('withdraw', 'relayer.relay')],
      deposit: { ...mine.deposit, echo: { tag: 'src-exit1' } },
      pay: { ...mine.pay, withdrawalTx: '0xe123456789', echo: { tag: 'src-exit2' } },
    } as unknown as SessionResult;
    const later: GatewayEvent = { t: 10, source: 'src-exit1', viaMixnet: true };
    const text = renderGateway({ ...inputs, sessions: [both], events: [...events, later] });
    expect(text).toContain('| [`0xe1234567`](https://testnet.bscscan.com/tx/0xe123456789) | 2 | 2 | 2 | 2 |');
    expect(text).toContain('The client sent 4 and the services logged 4, every one from a listed Nym exit. The 1 echo requests are left out');
  });

  it('says when no gateway log is saved', () => {
    expect(renderGateway({ ...inputs, events: [] })).toBe('No gateway log saved yet.');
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

describe('the production pool on BNB Chain', () => {
  const read = (kind: FlowRecord['kind'], route: FlowRecord['route'], durationMs: number, status = 200): FlowRecord => ({
    ...record(kind, route),
    origin: 'https://asp.test',
    durationMs,
    status,
    ok: status === 200,
  });
  const hour = 3_600_000;
  const run = (at: string, plainMs: number): MainnetRun => ({
    at,
    chainId: 56,
    snapshotBlock: '141000000',
    passes: [
      {
        route: 'clearnet',
        viaMixnet: false,
        tunnelSetupMs: null,
        relayerFeeWei: '1',
        records: [read('asp.notes', 'clearnet', plainMs), read('rpc.logs', 'clearnet', 5, 403)],
      },
      {
        route: 'mixnet',
        viaMixnet: true,
        tunnelSetupMs: 4000,
        relayerFeeWei: '1',
        records: [read('asp.notes', 'mixnet', 9000), read('rpc.logs', 'mixnet', 700, 403)],
      },
    ],
    deposits: [0, 1, 30].map((h) => ({ at: Date.parse('2026-12-01T00:00:00Z') + h * hour, asset: 'bnb' })),
  });
  const mainnet = [run('2026-12-20T00:00:00Z', 800), run('2026-12-21T00:00:00Z', 1000), run('2026-12-22T00:00:00Z', 1200)];

  it('puts both routes side by side per flow, and counts refusals apart from the times', () => {
    const table = renderMainnet({ ...inputs, mainnet });
    expect(table).toContain('3 runs, each on a fresh GitHub runner, chain 56: 6 requests through Nym, 3 of 3 tunnels leaving by a listed Nym exit.');
    expect(table).toContain('| ASP note events | asp.test | 1000 | 3 | 9000 | 3 |');
    expect(table).toContain('| RPC event sync (pool logs) | asp.test |  | 0 (3 refused) |  | 0 (3 refused) |');
  });

  it('measures the waits on the latest history only', () => {
    const table = renderCrowd({ ...inputs, mainnet: [...mainnet].reverse() });
    expect(table).toContain('3 from 2026-12-01 to 2026-12-22');
    expect(table).toContain('| An hour | 0 | 0 | 67 % | 3 |');
    expect(table).toContain('| A week | 1 | 1 | 33 % | 3 |');
    expect(renderCrowd({ ...inputs, mainnet: [{ ...mainnet[0]!, deposits: [0, 1, 2, 7, 8, 9].map((h) => ({ at: h * hour, asset: 'bnb' })) }] })).toContain(
      'three more of them take 7 hours to come in, at the median',
    );
  });

  it('says so when no run is saved', () => {
    expect(renderMainnet(inputs)).toBe('No mainnet run saved yet.');
    expect(renderCrowd(inputs)).toBe('No mainnet run saved yet.');
  });
});

describe('paying an agent', () => {
  const inputs = (over: Partial<RoutingInputs>): RoutingInputs => ({ linkage, sessions: [], echoes: [], ...over });
  const run = (agentId: string, over: Partial<AgentRun> = {}): AgentRun => ({
    at: '2027-01-02T10:00:00.000Z',
    registry: '0x8004',
    agentId,
    txHash: '0xab',
    gasPriceWei: '0',
    gasUsed: '1',
    record: { agentId, wallet: '0x01' },
    viaMixnet: true,
    passes: [
      { route: 'clearnet', records: [{ ...record('rpc.agent', 'clearnet'), durationMs: 50 }] },
      {
        route: 'mixnet',
        records: [
          { ...record('rpc.agent', 'mixnet'), durationMs: 900 },
          { ...record('rpc.agent', 'mixnet'), ok: false, durationMs: 9 },
        ],
      },
    ],
    ...over,
  });

  it('puts both routes side by side, and leaves failed requests out of the medians', () => {
    const text = renderAgents(inputs({ agents: [run('3632'), run('3633')] }));
    expect(text).toContain("The wallet reads the agent's record | 50 | 2 | 900 | 2 |");
    expect(text).toContain('[3632](https://testnet.bscscan.com/tx/0xab), [3633]');
  });

  it('does not hide a registration that was paid for, or that came out elsewhere', () => {
    const text = renderAgents(inputs({ agents: [run('7', { gasPriceWei: '5', viaMixnet: false })] }));
    expect(text).toContain('at a gas price of 5 wei (not from a listed Nym exit)');
  });
});

describe('the controls', () => {
  const browser = {
    url: 'https://app.test',
    at: '2027-01-02T10:00:00.000Z',
    seconds: 200,
    verdict: 'v',
    probes: { verdict: '31 of 31 refused', rows: [] },
    contacts: [],
    blockedByPolicy: [],
  };

  it('says what the bypass attempts do without the guard and the policy', () => {
    const control = { at: '2027-01-02T10:00:00.000Z', total: 31, refused: 0, left: 31, requests: { 'gw.test': 30 } };
    const text = renderBypass({ linkage, sessions: [], echoes: [], browser, control });
    expect(text).toContain('31 of 31 went through and 0 were refused');
    expect(text).toContain('counts 30 requests to the services.');
    const rows = [
      { api: 'fetch', by: 'none' },
      { api: 'webrtc', by: 'none' },
    ];
    expect(renderBypass({ linkage, sessions: [], echoes: [], browser, control: { ...control, rows } })).toContain(
      'the WebRTC peer connection, which needs no request, opened',
    );
  });

  const sent = [
    { end: 'agent', kind: 'rpc.agent', route: 'mixnet', requests: 3, calls: 3, failed: 0 },
    { end: 'agent', kind: 'paymaster.ask', route: 'mixnet', requests: 1, calls: 1, failed: 0 },
    { end: 'payment', kind: 'rpc.read', route: 'mixnet', requests: 4, calls: 6, failed: 1 },
    { end: 'payment', kind: 'echo', route: 'mixnet', requests: 1, calls: 1, failed: 0 },
  ] as const;

  it("lists what the browser sent beside the experiment's payments, and what its machine looked up", () => {
    const remotes = [{ host: '1.1.1.1', port: 53, packetsOut: 7, packetsIn: 7, bytesOut: 1, bytesIn: 1, role: 'name lookups' }];
    const wire = { at: browser.at, url: browser.url, seconds: 200, probes: '', packets: 9, remotes, services: [] } as never;
    const text = renderFlowTable({ linkage, sessions: [], echoes: [], wire, browser: { ...browser, agentId: '3632', sent: [...sent] } });
    expect(text).toContain("In the payment to agent 3632 on the public page, 9 of 9 did, by the wallet's own record");
    expect(text).toMatch(/Agent registry read .* \| 3 of 3 by mixnet \| The RPC learns which agent/);
    expect(text).toMatch(/Name lookups \(DNS\).* \| 7 lookups, none of a service \|/);
    const width = (line: string): number => line.split('|').length;
    const table = text.split('\n').filter((line) => line.startsWith('|'));
    expect(new Set(table.map(width)).size).toBe(1);
  });

  it('puts what the wallet says it sent beside what the services logged, for the same visit only', () => {
    const rows: Naming[] = [{ source: 'ab', tunnel: 'payment', requests: 6, viaMixnet: 6, depositor: 0, agent: 0, payment: 2 }];
    const named = { at: browser.at, agentId: '3632', agentWallet: '', paidTo: [], rows: [...rows] };
    const of = (at: string): string => renderNamed({ linkage, sessions: [], echoes: [], named, browser: { ...browser, at, sent: [...sent] } });
    // Six calls in four requests; the echo is not in the services' log.
    expect(of(browser.at)).toContain('| Paying end | ab | 6 | 6 of 6 | 0 | 0 | 2 |');
    expect(of(browser.at)).toContain("The wallet's own record holds 9 requests to these services, and the services logged 6");
    named.rows.push({ ...rows[0]!, source: 'cd', requests: 3, viaMixnet: 3, payment: 0, replaced: true });
    expect(of(browser.at)).toContain('| Paying end, an earlier tunnel | cd | counted above | 3 of 3 | 0 | 0 | 0 |');
    expect(of(browser.at)).toContain('logged 9 from its tunnels, every one from a listed Nym exit. One Nym exit stopped answering');
    expect(of('2027-01-01T00:00:00.000Z')).toContain('| Paying end | ab | 6 of 6 | 0 | 0 | 2 |');
  });

  it('shows each service with the firewall up and down, and what the firewall turned back', () => {
    const up = [{ name: 'RPC', host: 'gw.test', reached: false }];
    const wire = { at: browser.at, url: browser.url, seconds: 200, probes: '', agentId: '3632', packets: 9, remotes: [], services: [] };
    const firewall = { nymNodes: 812, refused: 0, up, down: [{ ...up[0]!, reached: true }] };
    const text = renderWire({ linkage, sessions: [], echoes: [], wire: { ...wire, firewall } });
    expect(text).toContain('one payment to agent 3632 by its number');
    expect(text).toContain('812 node addresses');
    expect(text).toContain('turned back 0 packets');
    expect(text).toContain('| RPC | gw.test | no answer | answered |');
  });

  it('explains a packet turned back only when the capture accounts for it', () => {
    const wire = { at: browser.at, url: browser.url, seconds: 200, probes: '', packets: 9, remotes: [], services: [] };
    const of = (refused: number, host: string) =>
      renderWire({
        linkage,
        sessions: [],
        echoes: [],
        wire: { ...wire, firewall: { nymNodes: 812, refused, overUdp: [{ host, port: 443, packets: 1 }], up: [], down: [] } },
      });
    expect(of(1, 'app.test')).toContain("turned back 1 packet during the payment, the browser's offer to speak HTTP/3");
    expect(of(2, 'app.test')).not.toContain('HTTP/3');
    expect(of(1, 'gw.test')).not.toContain('HTTP/3');
  });
});
