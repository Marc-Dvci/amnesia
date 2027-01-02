import { describe, expect, it } from 'vitest';

import { renderWire, type RoutingInputs } from '../src/routing-report.js';
import { WIRE_FIELDS, compareWires, readWire, roleOf, sentOverUdp, serviceHosts, traceOf } from '../src/wire.js';

const OWN = '172.17.0.2';
const DNS = '1.1.1.1';
const PAGE = '172.66.44.1';
const ENTRY = '95.217.0.9';
const GATEWAY = '34.143.72.2';
const GATEWAY_HOST = 'gateway.run.test';

type Row = Partial<Record<(typeof WIRE_FIELDS)[number], string>>;
const line = (row: Row): string => WIRE_FIELDS.map((field) => row[field] ?? '').join('\t');
const out = (to: string, port: number, more: Row = {}): string =>
  line({ 'ip.src': OWN, 'ip.dst': to, 'tcp.srcport': '50000', 'tcp.dstport': `${port}`, 'frame.len': '100', ...more });
const back = (from: string, port: number, more: Row = {}): string =>
  line({ 'ip.src': from, 'ip.dst': OWN, 'tcp.srcport': `${port}`, 'tcp.dstport': '50000', 'frame.len': '1500', ...more });
const lookup = (name: string, ...addresses: string[]): string[] => [
  line({ 'ip.src': OWN, 'ip.dst': DNS, 'udp.srcport': '40000', 'udp.dstport': '53', 'frame.len': '80', 'dns.qry.name': name }),
  line({ 'ip.src': DNS, 'ip.dst': OWN, 'udp.srcport': '53', 'udp.dstport': '40000', 'frame.len': '120', 'dns.qry.name': name, 'dns.a': addresses.join(',') }),
];

const payment = [
  ...lookup('wallet.test', PAGE, '172.66.47.1'),
  out(PAGE, 443, { 'tls.handshake.extensions_server_name': 'wallet.test' }),
  back(PAGE, 443),
  back('172.66.47.1', 443),
  ...lookup('entry.test', ENTRY),
  out(ENTRY, 9001),
  back(ENTRY, 9001),
  line({ 'ip.src': '127.0.0.1', 'ip.dst': '127.0.0.1', 'tcp.srcport': '1', 'tcp.dstport': '2', 'frame.len': '60' }),
].join('\n');
const direct = [...lookup(GATEWAY_HOST, GATEWAY), out(GATEWAY, 443, { 'tls.handshake.extensions_server_name': GATEWAY_HOST }), back(GATEWAY, 443)].join('\n');

const run = {
  at: '2026-12-29T00:00:00.000Z',
  url: 'https://wallet.test',
  seconds: 170,
  probes: { verdict: '31 of 31 refused', rows: [] },
  contacts: [{ how: 'websocket' as const, host: 'entry.test:9001', count: 1 }],
};

describe('readWire', () => {
  it('counts every packet of the machine once, by host and port, and leaves its loopback out', () => {
    const wire = readWire(payment, OWN);
    expect(wire.packets).toBe(9);
    expect(wire.remotes.map((r) => [r.host, r.port, r.packetsOut, r.packetsIn])).toEqual([
      ['wallet.test', 443, 1, 2],
      ['entry.test', 9001, 1, 1],
      [DNS, 53, 2, 2],
    ]);
    expect(wire.remotes[0]!.addresses).toEqual([PAGE, '172.66.47.1']);
  });

  it('keeps an address nobody looked up under its own number', () => {
    expect(readWire(out('203.0.113.5', 443), OWN).remotes[0]).toMatchObject({ host: '203.0.113.5', packetsOut: 1 });
  });
});

describe('compareWires', () => {
  it('finds the services in the control and nowhere in the payment', () => {
    const result = compareWires(readWire(payment, OWN), readWire(direct, OWN), [GATEWAY_HOST], run);
    expect(result.services).toEqual([
      { host: GATEWAY_HOST, payment: { lookups: 0, handshakes: 0, packets: 0 }, control: { lookups: 1, handshakes: 1, packets: 1 } },
    ]);
    expect(result.remotes.map((r) => r.role)).toEqual(['the page and its circuit files', 'Nym entry gateway', 'name lookups']);
  });

  it('catches a request that went around the tunnel to an address of the services, even without a name', () => {
    const leak = readWire(`${payment}\n${out(GATEWAY, 443)}`, OWN);
    const result = compareWires(leak, readWire(direct, OWN), [GATEWAY_HOST], run);
    expect(result.services[0]!.payment).toEqual({ lookups: 0, handshakes: 0, packets: 1 });
    expect(result.remotes.find((r) => r.host === GATEWAY)?.role).toBe('unexpected');
  });

  it('catches a lookup alone', () => {
    const wire = readWire(`${payment}\n${lookup(GATEWAY_HOST, GATEWAY)[0]!}`, OWN);
    expect(traceOf(wire, GATEWAY_HOST, [GATEWAY]).lookups).toBe(1);
  });
});

it('takes an entry gateway for one only on the port the page reported', () => {
  expect(roleOf({ host: 'entry.test', port: 443 }, run)).toBe('unexpected');
});

it('reads the services from their record, whatever else it holds', () => {
  const services = {
    rpcUrl: 'https://a.test/rpc',
    aspUrl: 'https://a.test/asp',
    relayerUrl: 'https://b.test',
    relayerAddress: '0x00' as const,
    logsChunkBlocks: 5,
  };
  expect(serviceHosts(services)).toEqual(['a.test', 'b.test']);
});

describe('renderWire', () => {
  it('writes both captures, and says so when there is none', () => {
    const wire = compareWires(readWire(payment, OWN), readWire(direct, OWN), [GATEWAY_HOST], run);
    const text = renderWire({ wire } as unknown as RoutingInputs);
    expect(text).toContain('one payment in 170 s with the bypass check before it: 9 packets');
    expect(text).toContain('| entry.test | 9001 | 1 | 1 | 2 kB | Nym entry gateway |');
    expect(text).toContain(`| ${GATEWAY_HOST} | the payment | 0 | 0 | 0 |`);
    expect(text).toContain(`| ${GATEWAY_HOST} | the control | 1 | 1 | 1 |`);
    expect(renderWire({} as RoutingInputs)).toBe('No packet capture saved yet.');
  });
});

describe('sentOverUdp', () => {
  const packet = (from: string, to: string, udpTo: string) => [from, to, '', '', '', '', '5000', udpTo, '1292', '', '', ''].join('\t');

  it('names the page when the browser offers it HTTP/3, and leaves name lookups out', () => {
    const wire = readWire(payment, OWN);
    const tsv = [packet(OWN, PAGE, '443'), packet(OWN, '1.1.1.1', '53'), packet(PAGE, OWN, '443')].join('\n');
    expect(sentOverUdp(tsv, OWN, wire)).toEqual([{ host: 'wallet.test', port: 443, packets: 1 }]);
  });

  it('shows the bare address of a host the capture never named', () => {
    expect(sentOverUdp(packet(OWN, '203.0.113.9', '3478'), OWN, { remotes: [] })).toEqual([{ host: '203.0.113.9', port: 3478, packets: 1 }]);
  });
});
