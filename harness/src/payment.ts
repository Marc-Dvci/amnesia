import { NoteStatus, type ILogger } from '@0xbow/privacy-pools-v2-sdk';
import { SILENT_AFTER_MS, createRoutedFetch, type Endpoints, type FetchFn, type FlowRecorder, type Transport } from '@amnesia/mixnet';
import { createAmnesiaSession, type AccountKeys, type CircuitSource, type PoolDeployment, type ServiceEndpoints } from '@amnesia/wallet';
import { formatEther, parseAbi, parseEther, toHex, type Address, type Hex } from 'viem';

/** What both ends of a payment need. */
export interface PaymentContext {
  deployment: PoolDeployment;
  services: ServiceEndpoints;
  circuits: CircuitSource;
  /** `private` is the Amnesia client, `stock` the SDK's own. */
  rpcClient: 'private' | 'stock';
  log?: (line: string) => void;
}

/** How one end of a payment reaches the network. */
export interface Connection {
  transport: Transport;
  recorder: FlowRecorder;
}

/** What the echo service says about a connection. */
export interface EchoReading {
  /** Keyed tag of the source address. The address itself is never kept. */
  tag: string;
  viaMixnet: boolean;
}

/** The deposit end, once the deposit is mined. */
export interface DepositOutcome {
  address: Address;
  depositTx: Hex;
  label: Hex;
  amount: string;
  echo: EchoReading;
}

/** The paying end, once the recipient has the money. */
export interface PayOutcome {
  withdrawalTx: Hex;
  recipient: Address;
  amount: string;
  relayFee: string;
  echo: EchoReading;
}

const ERC20 = parseAbi(['function balanceOf(address) view returns (uint256)']);

/** Drops the SDK's own log lines. */
export const silent: ILogger = {
  level: 'silent',
  child: () => silent,
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  fatal: () => undefined,
};
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Extra attempts for a read the mixnet dropped. */
const READ_RETRIES = 2;

/** The services of a deployment as the flow classifier knows them. */
export function endpointsOf(services: ServiceEndpoints): Endpoints {
  return {
    rpc: [services.rpcUrl],
    asp: [services.aspUrl],
    relayer: [services.relayerUrl],
    artifacts: services.artifactsUrl ? [services.artifactsUrl] : [],
    faucet: services.faucetUrl ? [services.faucetUrl] : [],
    echo: services.echoUrl ? [services.echoUrl] : [],
    paymaster: services.paymasterUrl ? [services.paymasterUrl] : [],
  };
}

async function readEcho(fetchFn: FetchFn, services: ServiceEndpoints): Promise<EchoReading> {
  if (!services.echoUrl) return { tag: 'none', viaMixnet: false };
  const { tag, viaMixnet } = (await (await fetchFn(services.echoUrl)).json()) as EchoReading;
  return { tag, viaMixnet };
}

async function until<T>(what: string, read: () => Promise<T | undefined>, everyMs: number, timeoutMs: number): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(everyMs);
  }
}

/**
 * The deposit end: the faucet pays the wallet, the wallet registers its keys and deposits.
 *
 * @param amount - Dollars to deposit.
 */
export async function runDepositEnd(ctx: PaymentContext, keys: AccountKeys, connection: Connection, amount: string): Promise<DepositOutcome> {
  const { deployment, services } = ctx;
  const log = ctx.log ?? (() => undefined);
  const dollar = deployment.testDollarAddress;
  if (!dollar) throw new Error('the deployment has no test dollar');
  const fetchFn = createRoutedFetch({
    ...connection,
    endpoints: endpointsOf(services),
    side: 'deposit',
    retries: READ_RETRIES,
    silentAfterMs: SILENT_AFTER_MS,
  });
  const echo = await readEcho(fetchFn, services);
  const { session, publicClient } = await createAmnesiaSession({
    deployment,
    services,
    keys,
    fetch: fetchFn,
    circuits: ctx.circuits,
    withWallet: true,
    rpcClient: ctx.rpcClient,
    logger: silent,
  });

  if (!services.faucetUrl) throw new Error('services have no faucet');
  const value = parseEther(amount);
  const held = (): Promise<bigint> => publicClient.readContract({ address: dollar, abi: ERC20, functionName: 'balanceOf', args: [keys.address] });
  // A second attempt at this end finds the drip already paid.
  if ((await held()) < value) {
    const drip = await fetchFn(services.faucetUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ address: keys.address }),
    });
    if (!drip.ok) throw new Error(`faucet refused: HTTP ${drip.status} ${await drip.text()}`);
  }
  await until(
    'the faucet payment',
    async () => {
      const balance = await held();
      return balance >= value ? balance : undefined;
    },
    2_000,
    180_000,
  );
  log(`paid ${keys.address} by the faucet`);

  // Registration reads the Keystore first, so a second call after a revert sends only what is missing.
  try {
    await session.registerKeystore();
  } catch (error) {
    log(`key registration failed once (${error instanceof Error ? error.message : String(error)}), sending it again`);
    await sleep(5_000);
    await session.registerKeystore();
  }
  const prepared = await session.prepareDeposit({ tokenId: dollar, value: toHex(value) });
  const receipt = await session.executeDeposit(prepared);
  // The SDK returns a reverted deposit without throwing; the dollars are still in the wallet.
  if (!receipt.status) throw new Error(`deposit ${receipt.txHash} reverted on chain`);
  log(`deposit ${receipt.txHash}`);
  return { address: keys.address, depositTx: receipt.txHash as Hex, label: prepared.pendingNote.label as Hex, amount, echo };
}

/**
 * The paying end: a session that knows only the keys finds the note on chain, then pays a fresh address
 * through the relayer. The change stays in the pool.
 *
 * @param amount - Dollars the recipient receives; the relayer's fee comes on top, from the same note.
 */
export async function runPayEnd(ctx: PaymentContext, keys: AccountKeys, connection: Connection, recipient: Address, amount: string): Promise<PayOutcome> {
  const { deployment, services } = ctx;
  const log = ctx.log ?? (() => undefined);
  const dollar = deployment.testDollarAddress;
  if (!dollar) throw new Error('the deployment has no test dollar');
  const fetchFn = createRoutedFetch({
    ...connection,
    endpoints: endpointsOf(services),
    side: 'withdraw',
    neverName: ctx.rpcClient === 'private' ? [keys.address] : [],
    retries: READ_RETRIES,
    silentAfterMs: SILENT_AFTER_MS,
  });
  const echo = await readEcho(fetchFn, services);
  const { session } = await createAmnesiaSession({
    deployment,
    services,
    keys,
    fetch: fetchFn,
    circuits: ctx.circuits,
    rpcClient: ctx.rpcClient,
    logger: silent,
  });

  const value = parseEther(amount);
  const note = await until(
    'the deposit to be approved',
    async () => {
      await session.discoverNotes({ fromBlock: toHex(BigInt(deployment.deploymentBlock)) } as never);
      const account = await session.exportAccount();
      return account.notes.find((n) => n.status === NoteStatus.ACTIVE && BigInt(n.value) >= value);
    },
    5_000,
    300_000,
  );
  log(`note found: ${formatEther(BigInt(note.value))} tUSDT`);

  const prepared = await session.prepareWithdraw({
    inputCommitments: [note.commitment],
    amount: toHex(value),
    tokenId: dollar,
    recipientAddress: recipient,
  });
  const option = prepared.relayerOptions[0];
  if (!option) throw new Error('the relayer returned no quote');
  const receipt = await session.relayWithdraw(option);
  // Like the deposit, a reverted relay comes back without an error.
  if ('status' in receipt && receipt.status === false) throw new Error(`withdrawal ${receipt.txHash} reverted on chain`);
  const { amountSent, amountReceived } = option.selectedQuote.quote;
  const fee = BigInt(amountSent) - BigInt(amountReceived);
  log(`withdrawal ${receipt.txHash}`);
  return { withdrawalTx: receipt.txHash as Hex, recipient, amount, relayFee: formatEther(fee), echo };
}
