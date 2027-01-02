/**
 * Reads a packet capture of the browser during a payment and says where every packet went. The capture is taken outside
 * the browser, so it does not depend on the wallet's own recorder or guard.
 *
 * Usage: pnpm --filter @amnesia/harness wire <payment.tsv> <control.tsv> <own ip> <live run.json> <services.json> <out.json> [firewall.json]
 *   The two .tsv files are written by `tshark` with the fields of {@link WIRE_FIELDS} (.github/workflows/wire.yml).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type { ServiceEndpoints } from '@amnesia/wallet';

import type { BrowserRun } from './routing-report.js';

/** The columns `tshark -T fields` writes, in this order, separated by tabs. */
export const WIRE_FIELDS = [
  'ip.src',
  'ip.dst',
  'ipv6.src',
  'ipv6.dst',
  'tcp.srcport',
  'tcp.dstport',
  'udp.srcport',
  'udp.dstport',
  'frame.len',
  'tls.handshake.extensions_server_name',
  'dns.qry.name',
  'dns.a',
] as const;

/** Everything one machine exchanged with one host on one port. */
export interface WireRemote {
  host: string;
  port: number;
  addresses: string[];
  packetsOut: number;
  packetsIn: number;
  bytesOut: number;
  bytesIn: number;
}

/** What a capture shows about one name. */
export interface WireTraceOf {
  lookups: number;
  handshakes: number;
  packets: number;
}

/** A capture, read. */
export interface Wire {
  packets: number;
  remotes: WireRemote[];
  /** Addresses each looked-up name was given. */
  answers: Record<string, string[]>;
  lookups: Record<string, number>;
  handshakes: Record<string, number>;
}

/** One of the wallet's services, asked directly. */
export interface Reach {
  name: string;
  host: string;
  reached: boolean;
}

/** The firewall around the browser during the payment (scripts/nym-only.sh). */
export interface Firewall {
  /** Nym nodes whose entry port it lets through. */
  nymNodes: number;
  /** Packets it turned back during the payment. */
  refused: number;
  /** What those were, from the capture: everything the browser sent over UDP except name lookups, by host. */
  overUdp?: { host: string; port: number; packets: number }[];
  /** The services asked directly from the same container, with the firewall up and after it was taken down. */
  up: Reach[];
  down: Reach[];
}

/** One capture of the page and its control, as `wire` saves them. */
export interface WireRun {
  at: string;
  url: string;
  seconds: number;
  probes: string;
  /** What the payment was: `one-time` for an agent paid by its number. */
  paid?: string;
  agentId?: string;
  firewall?: Firewall;
  packets: number;
  remotes: (WireRemote & { role: string })[];
  services: { host: string; payment: WireTraceOf; control: WireTraceOf }[];
}

const LOOPBACK = /^(127\.|::1$)/;
const list = (cell: string | undefined): string[] => (cell ?? '').split(',').filter(Boolean);
const add = (counts: Record<string, number>, key: string): void => {
  counts[key] = (counts[key] ?? 0) + 1;
};

/**
 * Reads the packets of the machine at `own`.
 *
 * @param tsv - One line per packet, columns as in {@link WIRE_FIELDS}.
 */
export function readWire(tsv: string, own: string): Wire {
  const answers: Record<string, string[]> = {};
  const lookups: Record<string, number> = {};
  const handshakes: Record<string, number> = {};
  const nameOf = new Map<string, string>();
  const byEnd = new Map<string, WireRemote>();
  let packets = 0;
  for (const line of tsv.split('\n')) {
    if (!line.trim()) continue;
    const [src4, dst4, src6, dst6, tcpFrom, tcpTo, udpFrom, udpTo, length, sni, question, given] = line.split('\t');
    const src = src4 || src6 || '';
    const dst = dst4 || dst6 || '';
    if (!src || LOOPBACK.test(src)) continue;
    const out = src === own;
    if (!out && dst !== own) continue;
    packets += 1;
    const address = out ? dst : src;
    const port = Number((out ? tcpTo || udpTo : tcpFrom || udpFrom) || 0);
    if (question && out) add(lookups, question);
    if (question && given) {
      answers[question] = [...new Set([...(answers[question] ?? []), ...list(given)])];
      for (const ip of list(given)) if (!nameOf.has(ip)) nameOf.set(ip, question);
    }
    if (sni && out) {
      add(handshakes, sni);
      nameOf.set(address, sni);
    }
    const end = `${address} ${port}`;
    const remote = byEnd.get(end) ?? { host: address, port, addresses: [address], packetsOut: 0, packetsIn: 0, bytesOut: 0, bytesIn: 0 };
    if (out) {
      remote.packetsOut += 1;
      remote.bytesOut += Number(length);
    } else {
      remote.packetsIn += 1;
      remote.bytesIn += Number(length);
    }
    byEnd.set(end, remote);
  }
  // One row per name and port: a host behind several addresses is one place.
  const byHost = new Map<string, WireRemote>();
  for (const remote of byEnd.values()) {
    const host = nameOf.get(remote.host) ?? remote.host;
    const row = byHost.get(`${host} ${remote.port}`);
    if (!row) {
      byHost.set(`${host} ${remote.port}`, { ...remote, host });
      continue;
    }
    row.addresses.push(...remote.addresses);
    row.packetsOut += remote.packetsOut;
    row.packetsIn += remote.packetsIn;
    row.bytesOut += remote.bytesOut;
    row.bytesIn += remote.bytesIn;
  }
  return { packets, remotes: [...byHost.values()].sort((a, b) => b.bytesIn + b.bytesOut - a.bytesIn - a.bytesOut), answers, lookups, handshakes };
}

/**
 * Packets sent over UDP, other than name lookups, by host and port. The firewall lets no UDP out, and a browser offers
 * HTTP/3 over UDP to any host that advertises it.
 */
export function sentOverUdp(tsv: string, own: string, wire: Pick<Wire, 'remotes'>): { host: string; port: number; packets: number }[] {
  const counts = new Map<string, { host: string; port: number; packets: number }>();
  for (const line of tsv.split('\n')) {
    const [src, dst, , , , , , udpTo] = line.split('\t');
    if (src !== own || !udpTo || udpTo === '53') continue;
    const host = wire.remotes.find((r) => r.addresses.includes(dst!))?.host ?? dst!;
    const row = counts.get(`${host} ${udpTo}`) ?? { host, port: Number(udpTo), packets: 0 };
    row.packets += 1;
    counts.set(`${host} ${udpTo}`, row);
  }
  return [...counts.values()];
}

/** What `wire` shows of one name, by lookup, by TLS handshake, and by packets to any of its known addresses. */
export function traceOf(wire: Wire, host: string, addresses: readonly string[]): WireTraceOf {
  const known = new Set([...addresses, ...(wire.answers[host] ?? [])]);
  const packets = wire.remotes.filter((r) => r.host === host || r.addresses.some((a) => known.has(a))).reduce((n, r) => n + r.packetsOut, 0);
  return { lookups: wire.lookups[host] ?? 0, handshakes: wire.handshakes[host] ?? 0, packets };
}

/** What a host is to the wallet, by what the page itself reported contacting. */
export function roleOf({ host, port }: Pick<WireRemote, 'host' | 'port'>, run: Pick<BrowserRun, 'url' | 'contacts'>): string {
  if (port === 53) return 'name lookups';
  if (host === new URL(run.url).host) return 'the page and its circuit files';
  if (host === 'validator.nymtech.net') return 'Nym directory';
  if (run.contacts.some((c) => c.how === 'websocket' && c.host === `${host}:${port}`)) return 'Nym entry gateway';
  return 'unexpected';
}

/** Puts a payment's capture next to its control, in which the same browser machine asks the services directly. */
export function compareWires(
  payment: Wire,
  control: Wire,
  serviceHosts: readonly string[],
  run: Pick<BrowserRun, 'at' | 'url' | 'seconds' | 'probes' | 'contacts' | 'paid' | 'agentId'>,
  firewall?: Firewall,
): WireRun {
  return {
    at: run.at,
    url: run.url,
    seconds: run.seconds,
    probes: run.probes.verdict,
    ...(run.paid ? { paid: run.paid } : {}),
    ...(run.agentId ? { agentId: run.agentId } : {}),
    ...(firewall ? { firewall } : {}),
    packets: payment.packets,
    remotes: payment.remotes.map((remote) => ({ ...remote, role: roleOf(remote, run) })),
    services: serviceHosts.map((host) => {
      const addresses = control.answers[host] ?? [];
      return { host, payment: traceOf(payment, host, addresses), control: traceOf(control, host, addresses) };
    }),
  };
}

/** The hosts the wallet's services answer on. */
export function serviceHosts(services: ServiceEndpoints): string[] {
  const urls = Object.values(services).filter((value): value is string => typeof value === 'string' && /^https?:/.test(value));
  return [...new Set(urls.map((url) => new URL(url).host))];
}

function main(): void {
  const [paymentTsv, controlTsv, own, livePath, servicesPath, outPath, firewallPath] = process.argv.slice(2).filter((a) => a !== '--');
  if (!paymentTsv || !controlTsv || !own || !livePath || !servicesPath || !outPath) {
    throw new Error('usage: wire <payment.tsv> <control.tsv> <own ip> <live run.json> <services.json> <out.json> [firewall.json]');
  }
  const at = (path: string): string => resolve(process.env.INIT_CWD ?? process.cwd(), path);
  const read = (path: string): string => readFileSync(at(path), 'utf8');
  const hosts = serviceHosts(JSON.parse(read(servicesPath)) as ServiceEndpoints);
  const firewall = firewallPath ? (JSON.parse(read(firewallPath)) as Firewall) : undefined;
  const run = JSON.parse(read(livePath)) as BrowserRun;
  const payment = readWire(read(paymentTsv), own);
  if (firewall) firewall.overUdp = sentOverUdp(read(paymentTsv), own, payment);
  const result = compareWires(payment, readWire(read(controlTsv), own), hosts, run, firewall);
  writeFileSync(at(outPath), `${JSON.stringify(result, null, 2)}\n`);
  console.log(JSON.stringify(result, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) main();
