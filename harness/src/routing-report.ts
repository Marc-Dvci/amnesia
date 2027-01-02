/**
 * Writes the routing report from the saved runs, so every number in it traces back to a file.
 *
 * Usage: pnpm --filter @amnesia/harness routing-report <results-dir> <out.md>
 *   Reads <results>/linkage/linkage.json, <results>/linkage/sessions/*.json, <results>/linkage/events.jsonl (the
 *   gateway's own log), <results>/echo/*.json, <results>/browser/*.json, <results>/agent/*.json,
 *   <results>/wire/wire.json and <results>/mainnet/*.json.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { FLOW_EXPOSURE, FLOW_KINDS, type FlowKind, type Route } from '@amnesia/mixnet';

import type { AgentRun } from './agent.js';
import type { EchoRun } from './echo.js';
import type { LinkageReport } from './linkage.js';
import { crowdAfter, hoursUntilFollowed, type MainnetRun } from './mainnet.js';
import type { SessionResult } from './session.js';
import { loggedBy, type NamedRun } from './who-named.js';
import type { Firewall, WireRun } from './wire.js';

/** One echo comparison, as `echo` saves it. */
export interface EchoComparison {
  at: string;
  plain: EchoRun;
  mixnet: EchoRun;
  tunnelSetupMs: number;
}

/** One live run of the page, as `e2e:live` saves it. */
export interface BrowserRun {
  url: string;
  at: string;
  seconds: number;
  verdict: string;
  probes: { verdict: string; rows: string[][] };
  contacts: { how: 'http' | 'websocket'; host: string; count: number }[];
  blockedByPolicy: string[];
  /** `address`, `one-time`, `pool` or `exit`. */
  paid?: string;
  agentId?: string;
  payments?: string[];
  steps?: { step: string; seconds: number }[];
  /** What each end sent, by the wallet's own record. */
  sent?: SentRequests[];
}

/** Requests of one kind from one end, by the wallet's own record, as `e2e:live` adds them up. */
export interface SentRequests {
  end: 'deposit' | 'payment' | 'agent';
  kind: FlowKind;
  route: Route;
  requests: number;
  /** Calls inside them: an RPC request can carry several, and the services log each one. */
  calls: number;
  failed: number;
}

/** One request as the gateway logged it: the source is a keyed tag, with whether it was a listed Nym exit. */
export interface GatewayEvent {
  t: number;
  source: string;
  viaMixnet: boolean;
  address?: string;
  addresses?: string[];
  sender?: string;
  txHash?: string;
  recipient?: string;
}

/** Everything the report is built from. */
export interface RoutingInputs {
  linkage: LinkageReport;
  sessions: SessionResult[];
  echoes: EchoComparison[];
  browser?: BrowserRun;
  /** The gateway's own log over the experiment, independent of the client's recorder. */
  events?: GatewayEvent[];
  /** Read-only runs against 0xbow's production pool on BNB Chain. */
  mainnet?: MainnetRun[];
  /** A packet capture of the browser during a payment, taken outside it. */
  wire?: WireRun;
  /** The bypass attempts from a page without the guard and the policy. */
  control?: ControlRun;
  /** Which address named what in the services' log, after an agent was paid on the page. */
  named?: NamedRun;
  /** An agent registered and looked up, over both routes. */
  agents?: AgentRun[];
}

/** The bypass attempts without the wallet's guard and policy, as `control.live.ts` saves them. */
export interface ControlRun {
  at: string;
  total: number;
  refused: number;
  left: number;
  requests: Record<string, number>;
  rows?: { api: string; by: string }[];
}

/** Requests per flow kind and route, over the sessions of one setup. */
export function routeCounts(sessions: readonly SessionResult[], setup: SessionResult['setup']): Map<FlowKind, Record<string, number>> {
  const out = new Map<FlowKind, Record<string, number>>();
  for (const session of sessions.filter((s) => s.setup === setup)) {
    for (const record of session.records) {
      const row = out.get(record.kind) ?? {};
      row[record.route] = (row[record.route] ?? 0) + 1;
      out.set(record.kind, row);
    }
  }
  return out;
}

const FLOW_NAMES: Record<FlowKind, string> = {
  'rpc.read': 'RPC reads (balances, keys, gas, nonces)',
  'rpc.agent': "Agent registry read (ERC-8004), by the agent's number",
  'rpc.logs': 'RPC event sync (pool logs)',
  'rpc.broadcast': 'RPC transaction broadcast',
  'rpc.receipt': 'RPC receipt polling',
  'asp.root': 'ASP association-set root',
  'asp.leaves': 'ASP association-set leaves',
  'asp.label': 'ASP status of one deposit',
  'asp.pubkey': 'ASP encryption key',
  'asp.snapshot': 'ASP pool event snapshot',
  'asp.notes': 'ASP note events',
  'relayer.details': 'Relayer details',
  'relayer.quote': 'Relayer fee quote',
  'relayer.relay': 'Relayer submission',
  'paymaster.ask': 'Gas sponsor (MegaFuel): would it pay?',
  'paymaster.send': 'Gas sponsor (MegaFuel): the signed registration',
  artifact: 'Circuit files',
  faucet: 'Test-money faucet',
  echo: 'Echo service (measurement only)',
  'provider.log': "Read-back of the services' log, for the page's panel",
  other: 'Other',
};

/** Why a flow carried nothing in the Amnesia payments. */
const NOT_SENT: Partial<Record<FlowKind, string>> = {
  'rpc.agent': 'when an agent is paid: see the table below',
  'paymaster.ask': 'when a test agent registers: see the table below',
  'paymaster.send': 'when a test agent registers',
  'rpc.receipt': 'none: confirmations come from the bulk event reads above',
  'provider.log': "page only: after each step, through that step's tunnel",
};

const pct = (n: number, d: number): string => (d === 0 ? '' : `${Math.round((100 * n) / d)} %`);
const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length === 0 ? 0 : (sorted[Math.ceil(sorted.length / 2) - 1] ?? 0);
};

/** How many names the browser's machine looked up during the captured payment. */
const lookups = (wire: WireRun | undefined): string => {
  const asked = wire?.remotes.filter((r) => r.role === 'name lookups').reduce((n, r) => n + r.packetsOut, 0) ?? 0;
  return asked === 0 ? 'before the first connection to each' : `${asked} lookups, none of a service`;
};

/** Section 1: every flow the wallet sends, and how it left in the Amnesia sessions. */
export function renderFlowTable(inputs: RoutingInputs): string {
  const counts = routeCounts(inputs.sessions, 'amnesia');
  const payments = inputs.sessions.filter((s) => s.setup === 'amnesia').length;
  const sent = inputs.browser?.sent ?? [];
  const inBrowser = (kind: FlowKind | undefined): { all: number; nym: number } => {
    const lines = sent.filter((s) => s.kind === kind || (kind === undefined && s.kind !== 'artifact'));
    const sum = (list: readonly SentRequests[]): number => list.reduce((n, s) => n + s.requests, 0);
    return { all: sum(lines), nym: sum(lines.filter((s) => s.route === 'mixnet')) };
  };
  const rows = FLOW_KINDS.filter((k) => k !== 'other' && k !== 'artifact').map((kind) => {
    const c = counts.get(kind) ?? {};
    const mixnet = c.mixnet ?? 0;
    const clearnet = c.clearnet ?? 0;
    const blocked = c.blocked ?? 0;
    const total = mixnet + clearnet + blocked;
    const seen = total === 0 ? (NOT_SENT[kind] ?? 'not called in these payments') : `${mixnet} of ${total} by mixnet${blocked ? `, ${blocked} refused` : ''}`;
    const page = inBrowser(kind);
    const onPage = sent.length === 0 ? '' : ` ${page.all === 0 ? 'none' : `${page.nym} of ${page.all} by mixnet`} |`;
    return `| ${FLOW_NAMES[kind]} | Mixnet | ${seen} |${onPage} ${FLOW_EXPOSURE[kind]} |`;
  });
  const visit = inBrowser(undefined);
  const extra = (text: string): string => (sent.length === 0 ? '' : ` ${text} |`);
  const total = [...counts.values()].reduce((sum, c) => sum + (c.mixnet ?? 0) + (c.clearnet ?? 0) + (c.blocked ?? 0), 0);
  const mixnet = [...counts.values()].reduce((sum, c) => sum + (c.mixnet ?? 0), 0);
  return [
    `Over ${payments} Amnesia payments, ${mixnet} of ${total} service requests left by the mixnet (${pct(mixnet, total)}). ${sent.length === 0 ? '' : `In the payment to agent ${inputs.browser?.agentId} on the public page, ${visit.nym} of ${visit.all} did, by the wallet's own record of that visit. `}The last rows list what the browser itself sends around them.`,
    '',
    `| Flow | Route | Requests in the Amnesia payments |${extra('One agent payment on the public page')} What the receiving service learns |`,
    `|---|---|---|${sent.length === 0 ? '' : '---|'}---|`,
    ...rows,
    `| ${FLOW_NAMES.artifact} | Clearnet, page origin (exception 2) | loaded once per browser |${extra('before the payment')} ${FLOW_EXPOSURE.artifact} |`,
    `| Page shell: HTML, scripts, styles, fonts | Clearnet, page origin (exception 1) | loaded once per visit |${extra('when the page opens')} The host learns that someone opened Amnesia. |`,
    `| Nym directory, validator.nymtech.net | Clearnet (exception 3) | before each tunnel |${extra('before each tunnel')} Nym learns that this address starts a mixnet client. |`,
    `| Name lookups (DNS) of the page's host, the Nym directory and the entry gateways | Clearnet (exception 4) | before the first connection to each |${extra(lookups(inputs.wire))} The resolver learns that this address opens Amnesia and starts a mixnet client. |`,
    `| Nym entry gateway, WebSocket on port 9001 | The mixnet itself | one socket per tunnel |${extra('one socket per tunnel')} The entry gateway sees the address and encrypted Sphinx packets, never the destination. |`,
  ].join('\n');
}

/** What paying an agent adds to a payment, over both routes. */
export function renderAgents(inputs: RoutingInputs): string {
  const runs = inputs.agents ?? [];
  if (runs.length === 0) return 'No agent run saved yet.';
  const over = (route: 'clearnet' | 'mixnet', kind: FlowKind): number[] =>
    runs.flatMap((run) =>
      run.passes.filter((p) => p.route === route).flatMap((p) => p.records.filter((r) => r.kind === kind && r.ok).map((r) => r.durationMs)),
    );
  const abroad = runs.flatMap((run) => (run.mainnet ? [run.mainnet] : []));
  const who: [FlowKind, string][] = [
    ['rpc.agent', "The wallet reads the agent's record"],
    ['rpc.logs', 'The agent reads the payments announced lately'],
    ['paymaster.ask', 'The sponsor is asked to pay for a registration'],
  ];
  const rows = who.map(([kind, what]) => {
    const plain = over('clearnet', kind);
    const nym = over('mixnet', kind);
    return `| ${what} | ${median(plain)} | ${plain.length} | ${median(nym)} | ${nym.length} | ${FLOW_EXPOSURE[kind]} |`;
  });
  const list = runs.map(
    (run) =>
      `[${run.agentId}](https://testnet.bscscan.com/tx/${run.txHash})${run.gasPriceWei === '0' ? '' : ` at a gas price of ${run.gasPriceWei} wei`}${run.viaMixnet ? '' : ' (not from a listed Nym exit)'}`,
  );
  return [
    `${runs.length} runs, each on a fresh GitHub runner. Each one registered an agent over Nym from an account without any BNB, at a gas price of zero: agents ${list.join(', ')}. Then it made the requests below over the plain network and over Nym.`,
    '',
    '| Request | Plain median ms | n | Through Nym median ms | n | What the receiving service learns |',
    '|---|---:|---:|---:|---:|---|',
    ...rows,
    ...(abroad.length > 0
      ? [
          '',
          `The same lookup works on BNB Chain mainnet: agent ${abroad[0]!.record.agentId}${abroad[0]!.record.name ? ` (${abroad[0]!.record.name})` : ''} of the registry at ${abroad[0]!.registry}, read over Nym in ${abroad.length} of ${runs.length} runs, ${median(abroad.flatMap((m) => m.records.filter((r) => r.kind === 'rpc.agent' && r.ok).map((r) => r.durationMs)))} ms per read at the median.`,
        ]
      : []),
  ].join('\n');
}

/**
 * Whether a logged request names something only this payment has: its wallet account, its two transactions or
 * its recipient.
 */
export function namesSession(event: GatewayEvent, session: SessionResult): boolean {
  const lc = (value: string | undefined): string => (value ?? '').toLowerCase();
  const account = lc(session.deposit.address);
  const txs = [lc(session.deposit.depositTx), lc(session.pay.withdrawalTx)];
  const recipient = lc(session.pay.recipient);
  return (
    (account !== '' && (lc(event.address) === account || lc(event.sender) === account || (event.addresses ?? []).some((a) => lc(a) === account))) ||
    (event.txHash !== undefined && txs.includes(lc(event.txHash))) ||
    (recipient !== '' && lc(event.recipient) === recipient)
  );
}

/** Section 1, checked from the services' side: how the requests that name each payment reached the gateway. */
export function renderGateway(inputs: RoutingInputs): string {
  const events = inputs.events ?? [];
  if (events.length === 0) return 'No gateway log saved yet.';
  const rows = (Object.keys(SETUP_NAMES) as SessionResult['setup'][]).flatMap((setup) => {
    const sessions = inputs.sessions.filter((s) => s.setup === setup);
    if (sessions.length === 0) return [];
    let logged = 0;
    let viaNym = 0;
    for (const session of sessions) {
      for (const event of events) {
        if (!namesSession(event, session)) continue;
        logged += 1;
        if (event.viaMixnet) viaNym += 1;
      }
    }
    return [`| ${SETUP_NAMES[setup]} | ${sessions.length} | ${logged} | ${viaNym} of ${logged} (${pct(viaNym, logged)}) |`];
  });
  return [
    "The table above counts what the client's own recorder saw. This one comes from the other end: the gateway's log, which checks every source address against the exit nodes in the Nym directory. For each experiment payment it takes every request that names something only that payment has (its wallet account, its two transactions, its recipient), whatever route it took. A request carrying any of these that went around the tunnel would show up here from a source that is not a Nym exit, as every plain-network request does.",
    '',
    '| Setup | Payments | Requests the gateway logged that name the payment | From a listed Nym exit |',
    '|---|---:|---:|---:|',
    ...rows,
    ...renderBothEnds(inputs.sessions, events),
  ].join('\n');
}

/** What each Amnesia payment sent, by the client's record, beside everything the services logged from its two exits. */
function renderBothEnds(all: readonly SessionResult[], events: readonly GatewayEvent[]): string[] {
  const sessions = all.filter((s) => s.setup === 'amnesia' && s.deposit.echo?.tag && s.pay.echo?.tag);
  if (sessions.length === 0) return [];
  const total = { sent: 0, logged: 0, nym: 0 };
  const end = (session: SessionResult, side: 'deposit' | 'withdraw', tag: string): string => {
    const sent = session.records.filter((r) => r.side === side && loggedBy(r.kind)).reduce((n, r) => n + Math.max(1, r.rpcMethods.length), 0);
    const logged = events.filter((e) => e.source === tag && e.t >= session.startedAt && e.t <= session.finishedAt);
    total.sent += sent;
    total.logged += logged.length;
    total.nym += logged.filter((e) => e.viaMixnet).length;
    return `${sent} | ${logged.length}`;
  };
  const rows = sessions.map(
    (s) =>
      `| [\`${s.pay.withdrawalTx.slice(0, 10)}\`](https://testnet.bscscan.com/tx/${s.pay.withdrawalTx}) | ${end(s, 'deposit', s.deposit.echo.tag)} | ${end(s, 'withdraw', s.pay.echo.tag)} |`,
  );
  const echoes = sessions.reduce((n, s) => n + s.records.filter((r) => r.kind === 'echo').length, 0);
  return [
    '',
    `The same log also answers the plainer question: did everything the client says it sent arrive, and did anything else? For each Amnesia payment, the requests in the client's record stand beside all those the services logged from the two exits that payment used. The client sent ${total.sent} and the services logged ${total.logged}, ${total.nym === total.logged ? 'every one' : `${total.nym} of them`} from a listed Nym exit. The ${echoes} echo requests are left out, because the gateway answers them without logging them.`,
    '',
    '| Payment | Deposit end: sent | logged | Paying end: sent | logged |',
    '|---|---:|---:|---:|---:|',
    ...rows,
  ];
}

/** Section 2: the source address the echo service saw. */
export function renderEcho(inputs: RoutingInputs): string {
  const rows = inputs.echoes.map(
    (e, i) =>
      `| ${i + 1} | ${e.plain.ip} | ${e.plain.viaMixnet ? 'yes' : 'no'} | ${median(e.plain.ms)} | ${e.mixnet.ip} | ${e.mixnet.viaMixnet ? 'yes' : 'no'} | ${median(e.mixnet.ms)} |`,
  );
  const setups = inputs.linkage.setups.map(
    (s) => `| ${SETUP_NAMES[s.setup]} | ${s.sessions} | ${s.sameSourceBothEnds} of ${s.sessions} | ${s.mixnetBothEnds} of ${s.sessions} |`,
  );
  return [
    'Each row is a fresh GitHub runner. It asks the echo service for its own address over the plain network, then through a new Nym tunnel. The echo service checks the address against the exit nodes in the Nym directory.',
    '',
    '| Run | Plain network: address seen | Nym exit? | Median ms | Through Nym: address seen | Nym exit? | Median ms |',
    '|---:|---|---|---:|---|---|---:|',
    ...rows,
    '',
    'The same check runs at both ends of every payment in the linkage experiment. The echo service keeps a keyed tag of each address, never the address.',
    '',
    '| Setup | Payments | One address at both ends | Nym exit at both ends |',
    '|---|---:|---:|---:|',
    ...setups,
  ].join('\n');
}

/** Section 3: what the live page reported when it tried to go around its own tunnel. */
export function renderBypass(inputs: RoutingInputs): string {
  const { browser } = inputs;
  if (!browser) return 'No live browser run saved yet.';
  const table = browser.probes.rows.map((cells) => `| ${cells.join(' | ')} |`);
  const pageHost = new URL(browser.url).host;
  const hosts = browser.contacts.map((c) => {
    const role =
      c.host === pageHost
        ? 'the page and its circuit files'
        : c.host === 'validator.nymtech.net'
          ? 'Nym directory'
          : c.how === 'websocket'
            ? 'Nym entry gateway'
            : browser.blockedByPolicy.includes(c.host)
              ? 'refused by the page policy, never sent'
              : 'unexpected';
    return `| ${c.how} | ${c.host} | ${c.count} | ${role} |`;
  });
  return [
    `Live page, ${browser.at.slice(0, 10)}: "${browser.probes.verdict}"`,
    '',
    '| API | From the page | From the tunnel worker |',
    '|---|---|---|',
    ...table,
    '',
    ...(inputs.control
      ? [
          `The control, ${inputs.control.at.slice(0, 10)}: the same attempts, by the same code in the same browser, from a page without the guard and the policy. ${inputs.control.left} of ${inputs.control.total} went through and ${inputs.control.refused} were refused: the browser's own network record counts ${Object.values(inputs.control.requests).reduce((a, b) => a + b, 0)} requests to the services${(inputs.control.rows ?? []).some((r) => r.api === 'webrtc' && r.by === 'none') ? ', and the WebRTC peer connection, which needs no request, opened' : ''}.`,
          '',
        ]
      : []),
    `Every host in the browser's own network record of that visit, refused attempts included. The visit also made one full payment (${browser.seconds} s, "${browser.verdict}").`,
    '',
    '| Kind | Host | Requests | Role |',
    '|---|---|---:|---|',
    ...hosts,
  ].join('\n');
}

/** Section 3: every packet of the browser's machine during a payment, recorded outside the browser. */
export function renderWire(inputs: RoutingInputs): string {
  const { wire } = inputs;
  if (!wire) return 'No packet capture saved yet.';
  const count = (n: number): string => n.toLocaleString('en-US');
  const size = (bytes: number): string => (bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} kB`);
  return [
    `Live page, ${wire.at.slice(0, 10)}, ${wire.agentId ? `one payment to agent ${wire.agentId} by its number` : 'one payment'} in ${wire.seconds} s with the bypass check before it: ${count(wire.packets)} packets, and where they went.`,
    '',
    '| Host | Port | Packets out | Packets in | Data | Role |',
    '|---|---:|---:|---:|---:|---|',
    ...wire.remotes.map((r) => `| ${r.host} | ${r.port} | ${count(r.packetsOut)} | ${count(r.packetsIn)} | ${size(r.bytesOut + r.bytesIn)} | ${r.role} |`),
    '',
    'The same capture, searched for the host that serves the RPC, the ASP and the relayer, next to a control in which the same machine asks that host directly:',
    '',
    '| Host of the services | Capture | Name lookups | TLS handshakes naming it | Packets to its addresses |',
    '|---|---|---:|---:|---:|',
    ...wire.services.flatMap(({ host, payment, control }) => [
      `| ${host} | the payment | ${payment.lookups} | ${payment.handshakes} | ${payment.packets} |`,
      `| ${host} | the control | ${control.lookups} | ${control.handshakes} | ${control.packets} |`,
    ]),
    ...(wire.firewall ? ['', ...renderFirewall(wire.firewall, new URL(wire.url).host)] : []),
  ].join('\n');
}

/** Section 3: the services' own log of an agent payment, by the address each request came from. */
export function renderNamed(inputs: RoutingInputs): string {
  const { named } = inputs;
  if (!named) return 'No agent payment saved yet.';
  const tunnels = { deposit: 'Deposit end', payment: 'Paying end', "agent's own": "The agent's tunnel" } as const;
  const order = Object.keys(tunnels);
  // The wallet's own record of the same visit, without what the gateway keeps out of its log (the echo, the read-back of
  // the log itself) and what goes to somebody else's service (the gas sponsor).
  const browser = inputs.browser?.at === named.at ? inputs.browser : undefined;
  const ends = { deposit: 'deposit', payment: 'payment', "agent's own": 'agent' } as const;
  const sentBy = (tunnel: keyof typeof ends): number =>
    (browser?.sent ?? []).filter((s) => s.end === ends[tunnel] && s.route === 'mixnet' && loggedBy(s.kind)).reduce((n, s) => n + s.calls, 0);
  const both = (browser?.sent ?? []).length > 0;
  const rows = [...named.rows]
    .sort((a, b) => order.indexOf(a.tunnel) - order.indexOf(b.tunnel) || Number(a.replaced ?? false) - Number(b.replaced ?? false))
    .map(
      (r) =>
        `| ${tunnels[r.tunnel]}${r.replaced ? ', an earlier tunnel' : ''} | ${r.source} |${both ? ` ${r.replaced ? 'counted above' : sentBy(r.tunnel)} |` : ''} ${r.viaMixnet} of ${r.requests} | ${r.depositor} | ${r.agent} | ${r.payment} |`,
    );
  const sum = (list: readonly number[]): number => list.reduce((a, b) => a + b, 0);
  const agreement = (): string => {
    const sent = sum((Object.keys(ends) as (keyof typeof ends)[]).map(sentBy));
    const logged = sum(named.rows.map((r) => r.requests));
    const nym = sum(named.rows.map((r) => r.viaMixnet));
    const replaced = named.rows.some((r) => r.replaced)
      ? " One Nym exit stopped answering during the run, and the page replaced that tunnel: the address it used is the one whose requests are, service by service, exactly those missing from that end's last tunnel."
      : '';
    return `The wallet's own record holds ${sent} requests to these services, and the services logged ${logged} from its tunnels, ${nym === logged ? 'every one' : `${nym} of them`} from a listed Nym exit.${replaced}`;
  };
  return [
    `The services' log of the payment to agent ${named.agentId} on ${named.at.slice(0, 10)}, by the address each request came from:`,
    '',
    `| Tunnel | Address, as a tag |${both ? " Sent, by the wallet's record |" : ''} ${both ? 'Logged, from a listed Nym exit' : 'Requests from a listed Nym exit'} | Naming the depositor | Naming the agent | Naming the payment |`,
    `|---|---|${both ? '---:|' : ''}---:|---:|---:|---:|`,
    ...rows,
    ...(both ? ['', agreement()] : []),
  ].join('\n');
}

/** The firewall the payment ran behind, and what the services answered with it up and down. */
function renderFirewall({ nymNodes, refused, overUdp = [], up, down }: Firewall, pageHost: string): string[] {
  const udp = overUdp.reduce((n, row) => n + row.packets, 0);
  // Named only when it accounts for every packet turned back.
  const http3 = refused > 0 && udp === refused && overUdp.every((row) => row.host === pageHost && row.port === 443);
  const turnedBack = http3
    ? `It turned back ${refused.toLocaleString('en-US')} ${refused === 1 ? 'packet' : 'packets'} during the payment, the browser's offer to speak HTTP/3, which runs over UDP, with the page's own host.`
    : `It turned back ${refused.toLocaleString('en-US')} ${refused === 1 ? 'packet' : 'packets'} during the payment.`;
  return [
    `The payment ran behind a firewall outside the browser's container, which lets out only the page's host, the Nym directory and the entry port of the ${nymNodes.toLocaleString('en-US')} node addresses in that directory. ${turnedBack} Asked directly from the same container:`,
    '',
    '| Service | Host | Firewall up | Firewall down |',
    '|---|---|---|---|',
    ...up.map(
      (service, i) => `| ${service.name} | ${service.host} | ${service.reached ? 'answered' : 'no answer'} | ${down[i]?.reached ? 'answered' : 'no answer'} |`,
    ),
  ];
}

const SETUP_NAMES: Record<SessionResult['setup'], string> = {
  direct: 'Plain network',
  'one-tunnel': 'One Nym tunnel for both ends',
  'two-tunnels': 'Two Nym tunnels, stock SDK',
  amnesia: 'Amnesia',
};

/** Section 4 lists every flow measured in both setups, in this order. */
const LATENCY_FLOWS: FlowKind[] = FLOW_KINDS.filter((k) => k !== 'other');

/** Section 4: latency, plain network against Amnesia. */
export function renderLatency(inputs: RoutingInputs): string {
  const rows = LATENCY_FLOWS.flatMap((kind) => {
    const flow = inputs.linkage.latency.find((l) => l.kind === kind);
    const plain = flow?.bySetup.direct;
    const amnesia = flow?.bySetup.amnesia;
    if (!plain || !amnesia) return [];
    const ratio = plain.medianMs > 0 ? `${(amnesia.medianMs / plain.medianMs).toFixed(1)}x` : '';
    return [`| ${FLOW_NAMES[kind]} | ${plain.medianMs} | ${plain.p90Ms} | ${plain.n} | ${amnesia.medianMs} | ${amnesia.p90Ms} | ${amnesia.n} | ${ratio} |`];
  });
  const whole = inputs.linkage.setups.map(
    (s) => `| ${SETUP_NAMES[s.setup]} | ${s.sessions} | ${s.medianSeconds} | ${s.medianTunnelMs === null ? 'no tunnel' : s.medianTunnelMs} |`,
  );
  return [
    '| Flow | Plain median ms | Plain p90 ms | n | Amnesia median ms | Amnesia p90 ms | n | Amnesia / plain |',
    '|---|---:|---:|---:|---:|---:|---:|---:|',
    ...rows,
    '',
    'A whole payment, from the faucet to the recipient paid, includes the 30-second approval delay of the ASP and the proofs:',
    '',
    '| Setup | Payments | Median seconds | Tunnel setup, median ms |',
    '|---|---:|---:|---:|',
    ...whole,
  ].join('\n');
}

/** Section 6: the same client reading 0xbow's production pool on BNB Chain, over both routes. */
export function renderMainnet(inputs: RoutingInputs): string {
  const runs = inputs.mainnet ?? [];
  if (runs.length === 0) return 'No mainnet run saved yet.';
  const over = (route: 'clearnet' | 'mixnet'): MainnetRun['passes'][number]['records'] =>
    runs.flatMap((run) => run.passes.filter((p) => p.route === route).flatMap((p) => p.records));
  const plain = over('clearnet');
  const nym = over('mixnet');
  const tunnelled = runs.flatMap((run) => run.passes.filter((p) => p.route === 'mixnet'));
  const cell = (records: typeof plain): string => {
    const ok = records.filter((r) => r.ok).map((r) => r.durationMs);
    const refused = records.filter((r) => r.status >= 400).length;
    return `${ok.length === 0 ? '' : median(ok)} | ${ok.length}${refused ? ` (${refused} refused)` : ''}`;
  };
  const rows = FLOW_KINDS.flatMap((kind) => {
    const a = plain.filter((r) => r.kind === kind);
    const b = nym.filter((r) => r.kind === kind);
    if (a.length === 0 || b.length === 0) return [];
    return [`| ${FLOW_NAMES[kind]} | ${new URL(b[0]!.origin).host} | ${cell(a)} | ${cell(b)} |`];
  });
  return [
    `${runs.length} runs, each on a fresh GitHub runner, chain ${runs[0]!.chainId}: ${nym.length} requests through Nym, ${tunnelled.filter((p) => p.viaMixnet).length} of ${runs.length} tunnels leaving by a listed Nym exit.`,
    '',
    '| Flow | Service | Plain median ms | n | Through Nym median ms | n |',
    '|---|---|---:|---:|---:|---:|',
    ...rows,
  ].join('\n');
}

/** The waits the report measures, in hours, with the words it uses for them. */
const WAITS: readonly [number, string][] = [
  [1, 'An hour'],
  [6, 'Six hours'],
  [24, 'A day'],
  [48, 'Two days'],
  [168, 'A week'],
];

/** How many deposits hide one on the production pool, by how long its owner waits before paying. */
export function renderCrowd(inputs: RoutingInputs): string {
  const last = [...(inputs.mainnet ?? [])].sort((a, b) => a.at.localeCompare(b.at)).at(-1);
  if (!last) return 'No mainnet run saved yet.';
  const now = Date.parse(last.at);
  const first = last.deposits[0]?.at ?? now;
  const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
  const rows = WAITS.map(([hours, name]) => {
    const c = crowdAfter(last.deposits, hours, now);
    const alone = c.alone > 0 && c.alone < 0.01 ? 'under 1 %' : `${Math.round(100 * c.alone)} %`;
    return `| ${name} | ${c.median} | ${c.medianSameAsset} | ${alone} | ${c.measured} |`;
  });
  return [
    `Every deposit in 0xbow's production pool on BNB Chain, ${last.deposits.length} from ${day(first)} to ${day(now)}, read from its public history (block ${last.snapshotBlock}). For each one, how many others came in after it before its owner could have paid:`,
    '',
    '| Wait before paying | Other deposits since, median | In the same asset, median | Deposits nobody followed | Deposits measured |',
    '|---|---:|---:|---:|---:|',
    ...rows,
    '',
    `A payment shows its asset on chain, so only deposits in the same asset can hide it: three more of them take ${Math.round(hoursUntilFollowed(last.deposits, 3))} hours to come in, at the median.`,
  ].join('\n');
}

function readJsonDir<T>(dir: string): T[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as T);
}

/** Loads the saved runs. */
export function readInputs(results: string): RoutingInputs {
  // The latest run on the public page that made the bypass check: a payment to an agent.
  const browserPath = join(results, 'browser', 'live-agent.json');
  const eventsPath = join(results, 'linkage', 'events.jsonl');
  const wirePath = join(results, 'wire', 'wire.json');
  const controlPath = join(results, 'browser', 'control.json');
  const namedPath = join(results, 'wire', 'who-named.json');
  const events = existsSync(eventsPath)
    ? readFileSync(eventsPath, 'utf8')
        .split('\n')
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line) as GatewayEvent)
    : undefined;
  return {
    linkage: JSON.parse(readFileSync(join(results, 'linkage', 'linkage.json'), 'utf8')) as LinkageReport,
    sessions: readJsonDir<SessionResult>(join(results, 'linkage', 'sessions')),
    echoes: readJsonDir<EchoComparison>(join(results, 'echo')),
    browser: existsSync(browserPath) ? (JSON.parse(readFileSync(browserPath, 'utf8')) as BrowserRun) : undefined,
    events,
    mainnet: readJsonDir<MainnetRun>(join(results, 'mainnet')),
    wire: existsSync(wirePath) ? (JSON.parse(readFileSync(wirePath, 'utf8')) as WireRun) : undefined,
    control: existsSync(controlPath) ? (JSON.parse(readFileSync(controlPath, 'utf8')) as ControlRun) : undefined,
    named: existsSync(namedPath) ? (JSON.parse(readFileSync(namedPath, 'utf8')) as NamedRun) : undefined,
    agents: readJsonDir<AgentRun>(join(results, 'agent')),
  };
}

/** The four sections the Nym track asks for, the gateway's side of section 1 and the mainnet runs, keyed by marker name. */
export function renderSections(
  inputs: RoutingInputs,
): Record<'flows' | 'agents' | 'named' | 'gateway' | 'echo' | 'bypass' | 'wire' | 'latency' | 'mainnet' | 'crowd', string> {
  return {
    flows: renderFlowTable(inputs),
    agents: renderAgents(inputs),
    named: renderNamed(inputs),
    gateway: renderGateway(inputs),
    echo: renderEcho(inputs),
    bypass: renderBypass(inputs),
    latency: renderLatency(inputs),
    wire: renderWire(inputs),
    mainnet: renderMainnet(inputs),
    crowd: renderCrowd(inputs),
  };
}

/**
 * Replaces the text between `<!-- generated:name -->` and `<!-- /generated:name -->` in a document.
 *
 * @throws {Error} When a marker is missing, so a renamed heading cannot drop a table unnoticed.
 */
export function fillMarkers(doc: string, sections: Record<string, string>): string {
  let out = doc;
  for (const [name, body] of Object.entries(sections)) {
    const open = `<!-- generated:${name} -->`;
    const close = `<!-- /generated:${name} -->`;
    const start = out.indexOf(open);
    const end = out.indexOf(close);
    if (start < 0 || end < start) throw new Error(`marker ${name} missing`);
    out = `${out.slice(0, start + open.length)}\n${body}\n${out.slice(end)}`;
  }
  return out;
}

function main(): void {
  const [resultsArg, docArg] = process.argv.slice(2).filter((a) => a !== '--');
  if (!resultsArg || !docArg) throw new Error('usage: routing-report <results-dir> <doc.md>');
  const cwd = process.env.INIT_CWD ?? process.cwd();
  const doc = resolve(cwd, docArg);
  const filled = fillMarkers(readFileSync(doc, 'utf8'), renderSections(readInputs(resolve(cwd, resultsArg))));
  writeFileSync(doc, filled);
  console.log(`wrote ${doc}`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) main();
