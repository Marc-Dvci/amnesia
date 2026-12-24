/// <reference lib="webworker" />
/**
 * Carries one end of a payment: its own mixnet tunnel, its own Privacy Pools session, its own proofs.
 *
 * The page reaches only its own files. Every request to a service leaves from here, through the tunnel, and
 * is recorded on the way out. The network guard ([`./guard`](./guard.ts)) is installed by the worker's entry
 * before this module loads: while a tunnel is being set up it lets through only this origin and Nym's own
 * hosts, and once the tunnel is open only this origin (the circuit files). The worker's
 * Content-Security-Policy is the second layer.
 */
import { DEFAULT_CIRCUIT_MANIFEST, NoteStatus, type ILogger } from '@0xbow/privacy-pools-v2-sdk';
import {
  FIRST_ANSWER_MS,
  SILENT_AFTER_MS,
  FlowRecorder,
  clearnetTransport,
  createRoutedFetch,
  openMixnetTunnel,
  within,
  type Endpoints,
  type FetchFn,
  type Transport,
} from '@amnesia/mixnet';
import { runBypassProbes } from '@amnesia/mixnet/guard';
import { createAmnesiaSession, type AmnesiaSession } from '@amnesia/wallet';
import { parseAbi, parseAbiItem, toHex, zeroHash, type Address, type Hex } from 'viem';

import type { Echo, EndApi, EndReply, EndRequest, OpenParams, Quote, ServiceEvent } from '../lib/protocol';
import { prefetchCircuits, readCircuit } from './circuits';
import { setTunnelSetup } from './guard';

const scope = self as unknown as DedicatedWorkerGlobalScope;
/** Deposit, pay with change, pay it all, and take a deposit back. Every end loads all four, whatever it does. */
const CIRCUITS = ['deposit', 'transact_1x1', 'transact_1x2', 'ragequit'] as const;
const CIRCUIT_BASE = `${scope.location.origin}/circuits`;
const DOLLAR = parseAbi(['function balanceOf(address) view returns (uint256)']);
const KEYSTORE = parseAbi(['function viewingKeys(address) view returns (bytes32)']);
const DEPOSITED = parseAbiItem('event Deposited(uint256 outputCommitment, address indexed asset, uint256 depositedValue, address indexed caller)');

/** The plain `fetch`, kept for the local test stack only (VITE_LOCAL), where there is no mixnet. */
const plainFetch: FetchFn = scope.fetch.bind(scope);

/** This origin's own files: the circuit files. Anything else is refused here, before the guard sees it. */
const hostFetch: FetchFn = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input.toString(), scope.location.href);
  return url.origin === scope.location.origin ? scope.fetch(input, init) : Promise.reject(new Error(`only ${scope.location.origin} is reachable here`));
};
const send = (reply: EndReply): void => scope.postMessage(reply);
const step = (text: string): void => send({ type: 'step', text });

const silent: ILogger = {
  level: 'silent',
  child: () => silent,
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  fatal: () => undefined,
};

/** The state of an opened end. */
interface Opened {
  params: OpenParams;
  dollar: Address;
  routed: FetchFn;
  session: AmnesiaSession;
  echo: Echo;
}

let opened: Opened | undefined;
const quotes = new Map<string, () => Promise<Hex>>();

function current(): Opened {
  if (!opened) throw new Error('open the tunnel first');
  return opened;
}

function endpointsOf({ services }: OpenParams): Endpoints {
  return {
    rpc: [services.rpcUrl],
    asp: [services.aspUrl],
    relayer: [services.relayerUrl],
    artifacts: [],
    faucet: services.faucetUrl ? [services.faucetUrl] : [],
    echo: services.echoUrl ? [services.echoUrl] : [],
    // The read-back of the services' log (`seen` below) lives next to the echo service.
    providerLog: services.echoUrl ? [new URL('./provider/events', services.echoUrl).toString()] : [],
  };
}

async function readJson<T>(fetchFn: FetchFn, url: string): Promise<T> {
  const response = await fetchFn(url);
  if (!response.ok) throw new Error(`${new URL(url).pathname} answered HTTP ${response.status}`);
  return (await response.json()) as T;
}

const api: { [K in keyof EndApi]: (params: Parameters<EndApi[K]>[0]) => Promise<ReturnType<EndApi[K]>> } = {
  async open(params) {
    const dollar = params.deployment.testDollarAddress;
    if (!dollar || !params.services.echoUrl) throw new Error('this deployment has no test dollar or echo service');

    const recorder = new FlowRecorder();
    recorder.subscribe((record) => send({ type: 'flow', record }));

    step('Loading the proof files');
    const files = CIRCUITS.flatMap((name) => {
      const { wasm, provingKey, verificationKey } = DEFAULT_CIRCUIT_MANIFEST[name]!;
      return [wasm, provingKey, verificationKey].map((cid) => `${CIRCUIT_BASE}/${cid}`);
    });
    await prefetchCircuits(files, hostFetch);

    let transport: Transport;
    let setupMs = 0;
    if (import.meta.env.VITE_LOCAL === 'true' && params.route === 'clearnet') {
      transport = { ...clearnetTransport, fetch: plainFetch };
    } else {
      step('Opening a mixnet tunnel');
      setTunnelSetup(true);
      try {
        const tunnel = await openMixnetTunnel({ clientId: `amnesia-${params.end}-${crypto.randomUUID()}` });
        transport = tunnel.transport;
        setupMs = tunnel.setupMs;
      } finally {
        // From here on, this realm reaches its own origin only; everything else goes through the tunnel.
        setTunnelSetup(false);
      }
    }

    const routed = createRoutedFetch({
      transport,
      recorder,
      endpoints: endpointsOf(params),
      side: params.end === 'deposit' ? 'deposit' : 'withdraw',
      neverName: params.end === 'pay' ? [params.keys.address] : [],
      // A Nym exit can go silent halfway: the page then opens a new tunnel for the step instead of waiting.
      silentAfterMs: SILENT_AFTER_MS,
    });
    const withCircuits: FetchFn = (input, init) => {
      const url = input instanceof Request ? input.url : input.toString();
      return url.startsWith(`${CIRCUIT_BASE}/`) ? readCircuit(url, hostFetch) : routed(input, init);
    };
    // Some exits accept a tunnel and then answer nothing: the page opens another one instead of waiting.
    step('Checking the address the services see');
    const echo = await within(readJson<Echo>(routed, params.services.echoUrl), FIRST_ANSWER_MS, 'the new tunnel');
    const session = await createAmnesiaSession({
      deployment: params.deployment,
      services: params.services,
      keys: params.keys,
      fetch: withCircuits,
      circuits: { kind: 'gateway', urls: [CIRCUIT_BASE] },
      withWallet: params.end === 'deposit',
      logger: silent,
    });
    opened = { params, dollar, routed, session, echo };
    return { setupMs, echo };
  },

  async receive() {
    const { params, routed } = current();
    if (!params.services.faucetUrl) throw new Error('no faucet on this network');
    const response = await routed(params.services.faucetUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ address: params.keys.address }),
    });
    const body = (await response.json()) as { gasTx?: Hex; dollarTx?: Hex; refused?: string };
    // Paid before, and perhaps still on its way: the page waits for it rather than for a second payment.
    if (!body.gasTx && body.refused !== 'already-funded') throw new Error(body.refused ?? `the faucet answered HTTP ${response.status}`);
    return { gasTx: body.gasTx, dollarTx: body.dollarTx };
  },

  async balance() {
    const { params, dollar, session } = current();
    const { address } = params.keys;
    const [dollars, gas] = await Promise.all([
      session.publicClient.readContract({ address: dollar, abi: DOLLAR, functionName: 'balanceOf', args: [address] }),
      session.publicClient.getBalance({ address }),
    ]);
    return { dollars: toHex(dollars), gas: toHex(gas) };
  },

  async deposit({ amount }) {
    const { dollar, session } = current();
    if (!(await session.session.isKeystoreRegistered())) {
      step('Registering your pool keys');
      await session.session.registerKeystore();
    }
    step('Proving the deposit on this device');
    const prepared = await session.session.prepareDeposit({ tokenId: dollar, value: amount });
    step('Sending the deposit');
    const receipt = await session.session.executeDeposit(prepared);
    if (!receipt.status) throw new Error('The deposit did not go through on chain. Your test dollars are still in your wallet: deposit again.');
    return { txHash: receipt.txHash as Hex, label: prepared.pendingNote.label as Hex };
  },

  async notes() {
    const { params, dollar, session } = current();
    // Every scan starts at the deployment block, so its range says nothing about this user.
    await session.session.discoverNotes({ fromBlock: toHex(params.deployment.deploymentBlock) });
    const { notes } = await session.session.exportAccount();
    const own = notes.filter((n) => n.tokenId.toLowerCase() === dollar.toLowerCase());
    const sum = (status: NoteStatus): Hex => toHex(own.filter((n) => n.status === status).reduce((t, n) => t + BigInt(n.value), 0n));
    return {
      active: sum(NoteStatus.ACTIVE),
      pending: sum(NoteStatus.PENDING),
      count: own.filter((n) => n.status === NoteStatus.ACTIVE).length,
    };
  },

  async quote({ to, amount, gasTopUp }) {
    const { params, dollar, session } = current();
    const { notes } = await session.session.exportAccount();
    const note = notes
      .filter((n) => n.status === NoteStatus.ACTIVE && n.tokenId.toLowerCase() === dollar.toLowerCase() && BigInt(n.value) >= BigInt(amount))
      .sort((a, b) => (BigInt(a.value) < BigInt(b.value) ? -1 : 1))[0];
    if (!note) throw new Error('no single deposit covers this amount');

    const viewingKey = await session.publicClient.readContract({
      address: params.deployment.keystoreAddress,
      abi: KEYSTORE,
      functionName: 'viewingKeys',
      args: [to],
    });
    const id = crypto.randomUUID();
    const base = { inputCommitments: [note.commitment], amount, tokenId: dollar };

    if (viewingKey !== zeroHash) {
      step('Proving a transfer inside the pool on this device');
      const { relayOptions } = await session.session.prepareTransfer({ ...base, recipientDiscoveryData: { evmAddress: to } });
      const option = relayOptions[0];
      if (!option) throw new Error('the relayer returned no quote');
      quotes.set(id, async () => (await session.session.relayTransfer(option)).txReceipt.txHash as Hex);
      return { id, kind: 'pool', amount, fee: toHex(BigInt(option.selectedQuote.quote.feeAmount)), received: amount } satisfies Quote;
    }

    step('Asking the relayer for its fee');
    const prepared = await session.session.prepareWithdraw({ ...base, recipientAddress: to, extraGas: gasTopUp });
    const option = prepared.relayerOptions[0];
    if (!option) throw new Error('the relayer returned no quote');
    const { amountSent, amountReceived } = option.selectedQuote.quote;
    quotes.set(id, async () => (await session.session.relayWithdraw(option)).txHash as Hex);
    return { id, kind: 'address', amount, fee: toHex(BigInt(amountSent) - BigInt(amountReceived)), received: toHex(BigInt(amountReceived)) } satisfies Quote;
  },

  async confirm({ id }) {
    const run = quotes.get(id);
    if (!run) throw new Error('this quote is gone, ask for a new one');
    quotes.delete(id);
    step('Proving and sending through the relayer');
    return { txHash: await run() };
  },

  async crowd({ depositTx }) {
    const { params, dollar, session } = current();
    // Every deposit the pool ever took, from the deployment block: the same request for everyone. The
    // deposit is found in the answer, here, and never named in the request.
    const all = await session.publicClient.getLogs({
      address: params.deployment.poolAddress,
      event: DEPOSITED,
      fromBlock: BigInt(params.deployment.deploymentBlock),
      toBlock: 'latest',
    });
    // A payment shows its asset on chain, so only deposits in the same one can hide it.
    const logs = all.filter((log) => log.args.asset?.toLowerCase() === dollar.toLowerCase());
    const at = logs.findIndex((log) => log.transactionHash?.toLowerCase() === depositTx.toLowerCase());
    return { since: at < 0 ? null : logs.length - 1 - at, total: logs.length };
  },

  async exit() {
    const { params, dollar, session } = current();
    // Taking money back is public: the chain shows the depositing account receiving it. Only the deposit
    // end, which is that account already, may do it.
    if (params.end !== 'deposit') throw new Error('only the deposit end can take a deposit back');
    step('Finding your deposit in the pool');
    await session.session.discoverNotes({ fromBlock: toHex(params.deployment.deploymentBlock) });
    const own = (await session.session.exportAccount()).notes.filter((n) => n.tokenId.toLowerCase() === dollar.toLowerCase());
    // Change left by a payment would tie that payment to this account on chain: once anything was spent,
    // nothing goes back this way.
    if (own.some((n) => n.status === NoteStatus.SPENT)) throw new Error('Only an untouched deposit can be taken back, and this one has paid since.');
    const note = own.find((n) => n.status === NoteStatus.ACTIVE || n.status === NoteStatus.PENDING);
    if (!note) throw new Error('There is no deposit of yours left in the pool.');
    step('Proving the exit on this device');
    const prepared = await session.session.prepareRageQuit({ commitment: note.commitment });
    step('Sending the exit');
    const receipt = await session.session.executeRageQuit(prepared);
    if (!receipt.status) throw new Error('The exit did not go through on chain. Your deposit is still in the pool.');
    return { txHash: receipt.txHash as Hex, value: toHex(BigInt(prepared.value)) };
  },

  async seen({ since }) {
    const { params, routed, echo } = current();
    // Asks only about this end's own source. Naming the other end here would link the two.
    const url = new URL('./provider/events', params.services.echoUrl);
    url.searchParams.set('since', String(since));
    url.searchParams.set('source', echo.tag);
    return readJson<{ events: ServiceEvent[] }>(routed, url.toString());
  },

  async probe() {
    const { services } = current().params;
    return { results: await runBypassProbes([services.rpcUrl, services.aspUrl, services.relayerUrl], scope as unknown as typeof globalThis) };
  },
};

/** Runs one call from the page and posts its result. */
export async function handle({ id, call, params }: EndRequest): Promise<void> {
  try {
    const value = await (api[call] as (p: unknown) => Promise<unknown>)(params);
    send({ type: 'result', id, value });
  } catch (error) {
    send({ type: 'error', id, message: error instanceof Error ? error.message : String(error) });
  }
}
