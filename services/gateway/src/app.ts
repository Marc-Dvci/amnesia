import { linkWithdrawals, type ChainDeposit, type ChainWithdrawal, type Evidence } from '@amnesia/linker';
import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';

import type { AspService } from './asp.js';
import { answerRpc, type Broadcaster } from './broadcast.js';
import type { GatewayConfig } from './config.js';
import { RPC_ALLOWED, relayRecipient, rpcBodyFacts } from './facts.js';
import type { Faucet } from './faucet.js';
import type { ChainIndexer, LogFilter } from './indexer.js';
import type { NymExits } from './nym-exits.js';
import type { ProviderLog } from './provider-log.js';
import type { UpstreamRpc } from './upstream.js';

/** What the app is built from. */
export interface AppDeps {
  config: GatewayConfig;
  upstream: UpstreamRpc;
  /** Takes the signed transactions; without one they go to the upstream alone. */
  broadcaster?: Pick<Broadcaster, 'send'>;
  indexer: ChainIndexer;
  asp: AspService;
  log: ProviderLog;
  exits: NymExits;
  faucet?: Faucet;
  /** The operator's transactions still waiting to be mined. */
  waitingTransactions?: () => number;
  /** How many more visitors the faucet's balance can pay. */
  faucetPaymentsLeft?: () => number | undefined;
  relayerAddress?: string;
  /** Resolves once the relayer answers. The relayer routes wait for it; everything else is served before. */
  relayerReady?: Promise<void>;
  fetchFn?: typeof fetch;
  now?: () => number;
}

/**
 * The address a request came from, as the service sees it.
 *
 * Behind Cloud Run the front end appends the caller's address to `X-Forwarded-For`, so the last hop is the
 * one it saw itself. Earlier hops are whatever the caller wrote, and are ignored.
 */
export function sourceOf(c: Context): string {
  const hops = c.req.header('x-forwarded-for')?.split(',') ?? [];
  const last = hops.at(-1)?.trim();
  if (last) return last;
  const incoming = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming;
  return incoming?.socket?.remoteAddress ?? 'unknown';
}

/**
 * Builds the gateway: the RPC front, the ASP, the relayer front, the faucet, an IP echo, and the public
 * view of what each of them logged.
 */
export function createApp(deps: AppDeps): Hono {
  const { config, upstream, indexer, asp, log, exits } = deps;
  const fetchFn = deps.fetchFn ?? fetch;
  const now = deps.now ?? (() => Date.now());
  const app = new Hono();
  app.use('*', cors());

  const record = (
    c: Context,
    started: number,
    status: number,
    fields: Omit<Parameters<ProviderLog['add']>[0], 't' | 'source' | 'path' | 'status' | 'ms'>,
  ): void => {
    log.add({ t: started, source: sourceOf(c), path: new URL(c.req.url).pathname, status, ms: now() - started, ...fields });
  };

  app.get('/health', (c) =>
    c.json({
      ok: true,
      chainId: config.deployment.chainId,
      indexedThrough: indexer.indexedThrough.toString(),
      asp: asp.stats(),
      nymExits: exits.size,
      faucet: deps.faucet ? deps.faucet.address : null,
      waitingTransactions: deps.waitingTransactions?.() ?? 0,
      faucetPaymentsLeft: deps.faucetPaymentsLeft?.() ?? null,
    }),
  );

  app.get('/deployment', (c) => c.json({ ...config.deployment, relayerAddress: deps.relayerAddress ?? null, aspPublicKey: asp.publicKey }));

  /**
   * Answers a single `eth_getLogs` call on the pool's contracts from the index. Public nodes prune old logs
   * and cap ranges, and a wallet reads the pool's history from its deployment block.
   */
  const logsFromIndex = async (body: string): Promise<{ status: number; text: string } | undefined> => {
    let call: { id?: unknown; method?: string; params?: unknown[] };
    try {
      call = JSON.parse(body) as typeof call;
    } catch {
      return undefined;
    }
    if (Array.isArray(call) || call.method !== 'eth_getLogs') return undefined;
    const filter = call.params?.[0] as LogFilter | undefined;
    if (!filter?.address || !indexer.covers(Array.isArray(filter.address) ? filter.address : [filter.address])) return undefined;
    const upTo = /^0x[0-9a-fA-F]+$/.test(filter.toBlock ?? '') ? BigInt(filter.toBlock!) : 0n;
    await indexer.reach(upTo);
    const logs = indexer.logsFor(filter);
    if (!logs) return undefined;
    return { status: 200, text: JSON.stringify({ jsonrpc: '2.0', id: call.id ?? null, result: logs }) };
  };

  app.post('/rpc', async (c) => {
    const started = now();
    const body = await c.req.text();
    const facts = await rpcBodyFacts(body);
    const refused = facts.find((f) => !RPC_ALLOWED.has(f.method));
    if (facts.length === 0 || refused) {
      record(c, started, 200, { provider: 'rpc', action: 'other', methods: facts.map((f) => f.method) });
      let id: unknown = null;
      try {
        id = (JSON.parse(body) as { id?: unknown }).id ?? null;
      } catch {
        id = null;
      }
      return c.json({ jsonrpc: '2.0', id, error: { code: -32601, message: `method not served: ${refused?.method ?? 'invalid request'}` } });
    }
    const result = (await logsFromIndex(body)) ?? (await answerRpc(body, upstream, deps.broadcaster));
    for (const f of facts) {
      record(c, started, result.status, {
        provider: 'rpc',
        action: f.action,
        sender: f.sender,
        txHash: f.txHash,
        address: f.address,
        addresses: f.addresses,
        methods: [f.method],
      });
    }
    return c.body(result.text, result.status as 200, { 'content-type': 'application/json' });
  });

  const aspRoute = (handler: (c: Context) => Promise<Response> | Response) => async (c: Context) => {
    const started = now();
    void asp.tick().catch(() => undefined);
    const response = await handler(c);
    const path = new URL(c.req.url).pathname;
    const label = /\/labels\/(\d+)\/status$/.exec(path)?.[1];
    record(c, started, response.status, {
      provider: 'asp',
      action: label ? 'label-status' : 'asp-sync',
      label: label ? `0x${BigInt(label).toString(16)}` : undefined,
    });
    return response;
  };

  app.get('/asp/health', (c) => c.json({ status: 'ok' }));
  app.get(
    '/asp/association-set/root',
    aspRoute((c) => c.json(asp.rootResponse())),
  );
  app.get(
    '/asp/association-set/leaves',
    aspRoute((c) => c.json(asp.leavesResponse())),
  );
  app.get(
    '/asp/labels/:n/status',
    aspRoute((c) => c.json(asp.statusOf(c.req.param('n')))),
  );
  app.get(
    '/asp/public-key',
    aspRoute((c) => c.json(asp.publicKeyResponse())),
  );
  app.get(
    '/asp/:chainId/public/note-events',
    aspRoute(async (c) => {
      if (c.req.param('chainId') !== String(config.deployment.chainId)) return c.json({ error: 'wrong_chain' }, 404);
      await indexer.sync();
      const since = c.req.query('since');
      const until = c.req.query('until');
      return c.json(indexer.noteEvents(since ? BigInt(since) : undefined, until ? BigInt(until) : undefined));
    }),
  );
  app.get(
    '/asp/:chainId/public/event-snapshot/payload',
    aspRoute(async (c) => {
      if (c.req.param('chainId') !== String(config.deployment.chainId)) return c.json({ error: 'wrong_chain' }, 404);
      await indexer.sync();
      return c.json(indexer.snapshot());
    }),
  );
  app.all('/asp/admin/*', (c) => c.json({ error: 'not_found' }, 404));

  app.all('/relayer/*', async (c) => {
    const started = now();
    const path = new URL(c.req.url).pathname.replace(/^\/relayer/, '');
    const query = new URL(c.req.url).search;
    const method = c.req.method;
    const bodyText = method === 'GET' || method === 'HEAD' ? undefined : await c.req.text();
    let recipient: string | undefined;
    if (bodyText) {
      try {
        recipient = relayRecipient(JSON.parse(bodyText));
      } catch {
        recipient = undefined;
      }
    }
    await deps.relayerReady?.catch(() => undefined);
    const response = await fetchFn(`${config.relayerUpstream}${path}${query}`, {
      method,
      headers: { 'content-type': c.req.header('content-type') ?? 'application/json' },
      body: bodyText,
    }).catch(() => undefined);
    if (!response) {
      record(c, started, 502, { provider: 'relayer', action: 'other', recipient });
      return c.json({ error: 'relayer_unreachable' }, 502);
    }
    const text = await response.text();
    const action = path.includes('/relay/') ? 'relay-submit' : path.includes('/quote/') ? 'relay-quote' : 'other';
    record(c, started, response.status, { provider: 'relayer', action, recipient });
    return c.body(text, response.status as 200, { 'content-type': response.headers.get('content-type') ?? 'application/json' });
  });

  app.post('/faucet', async (c) => {
    const started = now();
    if (!deps.faucet) return c.json({ error: 'faucet_off' }, 503);
    const { address } = (await c.req.json().catch(() => ({}))) as { address?: string };
    const result = await deps.faucet.drip(address ?? '').catch((error: unknown) => {
      console.error('faucet payment not sent', error);
      return undefined;
    });
    if (!result) {
      record(c, started, 503, { provider: 'faucet', action: 'faucet-drip', address: address?.toLowerCase() });
      return c.json({ refused: 'BSC testnet did not take the test money just now. Try again in a moment.' }, 503);
    }
    const status = 'refused' in result ? 429 : 200;
    record(c, started, status, { provider: 'faucet', action: 'faucet-drip', address: address?.toLowerCase() });
    return c.json(result, status);
  });

  app.get('/echo', (c) => {
    const ip = sourceOf(c);
    return c.json({ ip, viaMixnet: exits.has(ip), tag: log.tag(ip) });
  });

  app.get('/provider/events', (c) => {
    const since = Number(c.req.query('since') ?? 0);
    return c.json({ events: log.publicView(since, 500, c.req.query('source')) });
  });

  /** Deposits with the label the ASP decrypted for each, and relayed withdrawals: the chain as the linker reads it. */
  const chainView = async (): Promise<{ deposits: ChainDeposit[]; withdrawals: ChainWithdrawal[] }> => {
    await indexer.sync();
    return {
      deposits: indexer.chainDeposits().map((d) => ({ ...d, label: asp.labelOfDeposit(d.txHash) })),
      withdrawals: indexer.chainWithdrawals(),
    };
  };

  app.get('/provider/chain', async (c) => {
    const { deposits, withdrawals } = await chainView();
    return c.json({ indexedThrough: indexer.indexedThrough.toString(), deposits, withdrawals });
  });

  app.get('/provider/links', async (c) => {
    const { deposits, withdrawals } = await chainView();
    const links = linkWithdrawals(log.raw(), deposits, withdrawals);
    const tagged = (list: Evidence[]): Evidence[] => list.map((e) => ({ ...e, source: log.tag(e.source) }));
    return c.json({
      deposits: deposits.length,
      withdrawals: withdrawals.length,
      links: links.map((l) => ({
        ...l,
        withdrawalEvidence: tagged(l.withdrawalEvidence),
        depositEvidence: Object.fromEntries(Object.entries(l.depositEvidence).map(([k, v]) => [k, tagged(v)])),
      })),
    });
  });

  app.post('/tick', async (c) => {
    await asp.tick();
    return c.json(asp.stats());
  });

  return app;
}
