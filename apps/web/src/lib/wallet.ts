import { runBypassProbes, type ProbeResult } from '@amnesia/mixnet/guard';
import { createAccountKeys, createAgentKeys, parseAccountKeys, type AccountKeys, type AgentKeys } from '@amnesia/wallet/keys';
import type { Payee } from '@amnesia/wallet/payee';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Address, Hex } from 'viem';

import { EndClient } from './end';
import { DEPLOYMENT, SERVICES } from './network';
import { NEW_PRICE, PAID_UNREAD, PAY_DROPPED, ROUTE_DROPPED, SAME_EXIT, isRouteFailure } from './route';
import { seenSince } from './verdict';
import { HOLD_EVERY_MS, QUOTE_FRESH_MS, holdLeft, type Action, type Hold } from './timing';
import { newVaultKey, parseSealed, seal, unseal, type VaultKey } from './vault';
import type { AgentName, Echo, End, Quote, Role, ServiceEvent } from './protocol';

/** The sealed wallet: see {@link ./vault}. */
const STORE = 'amnesia.wallet.v2';
/** Where earlier versions of the page kept the wallet unsealed. Read once, to seal it, then removed. */
const PLAIN_STORE = 'amnesia.wallet.v1';

/** A payment that left the pool. */
export interface Payment {
  txHash: Hex;
  to: Address;
  kind: Quote['kind'];
  agent?: AgentName;
  /** What the test agent found at the address with its own keys. */
  found?: Hex;
  received: Hex;
  fee: Hex;
  at: number;
  /** Deposits the pool took between the person's deposit and this payment; null when unknown. */
  crowd?: number | null;
}

/** What the browser keeps, sealed under the person's passphrase. The keys never leave it. */
export interface Saved {
  keys: AccountKeys;
  paid: boolean;
  deposit?: { txHash: Hex; amount: Hex; at: number; label?: Hex };
  /** The deposit taken back to the account that made it. */
  exit?: { txHash: Hex; value: Hex; at: number };
  payments: Payment[];
  /** The test agent this browser registered, with its own keys. */
  agent?: { keys: AgentKeys; agentId: string; name: string; txHash: Hex };
  sources: Partial<Record<End, Echo>>;
  /** When each end first opened: the services' logs are read back from then on. */
  openedAt?: Partial<Record<End, number>>;
  seen: Record<End, ServiceEvent[]>;
}

const fresh = (): Saved => ({ keys: createAccountKeys(), paid: false, payments: [], sources: {}, seen: { deposit: [], pay: [] } });

const revive = (raw: Saved): Saved => ({ ...fresh(), ...raw, keys: parseAccountKeys(raw.keys) });

/**
 * Where the wallet stands when the page opens.
 *
 * - `new`: nothing saved yet; the keys exist in memory only until the person chooses a passphrase.
 * - `locked`: a sealed wallet is saved; the passphrase opens it.
 * - `plain`: an earlier version of the page saved a wallet unsealed; a passphrase seals it.
 * - `open`: unlocked, and every change is sealed before it is saved.
 */
export type Lock = 'new' | 'locked' | 'plain' | 'open';

function boot(): { saved: Saved; lock: Lock } {
  if (localStorage.getItem(STORE)) return { saved: fresh(), lock: 'locked' };
  try {
    return { saved: revive(JSON.parse(localStorage.getItem(PLAIN_STORE) ?? '') as Saved), lock: 'plain' };
  } catch {
    return { saved: fresh(), lock: 'new' };
  }
}

/** One attempt to reach a service without the tunnel, and where it was tried from. */
export type Probe = ProbeResult & { from: 'page' | 'tunnel worker' };

/** Requests per service since the page opened an end, before the service's own log comes back. */
export type LiveCounts = Record<End, number>;

/** What the person is waiting for, and since when. */
export interface Activity {
  action: Action;
  at: number;
}

/** The wallet: what is saved, what is running, and the actions a person can take. */
export function useWallet() {
  const start = useRef<ReturnType<typeof boot>>(undefined);
  start.current ??= boot();
  const [saved, setSaved] = useState<Saved>(start.current.saved);
  const [lock, setLock] = useState<Lock>(start.current.lock);
  const [busy, setBusy] = useState<string>();
  const [activity, setActivity] = useState<Activity>();
  const [error, setError] = useState<string>();
  const [notes, setNotes] = useState<{ active: Hex; pending: Hex }>();
  const [quote, setQuote] = useState<Quote & { payee: Payee; crowd: number | null; gasTopUp: boolean; at: number }>();
  const [hold, setHold] = useState<Hold>();
  const [sent, setSent] = useState<LiveCounts>({ deposit: 0, pay: 0 });
  const [probes, setProbes] = useState<Probe[]>();
  const [probing, setProbing] = useState(false);
  const ends = useRef<Partial<Record<Role, EndClient>>>({});
  /** Where the test agent's tunnel came out. Kept in memory only: it says nothing about the payment. */
  const agentEcho = useRef<Echo>(undefined);
  const state = useRef(saved);
  const vault = useRef<VaultKey>(undefined);
  /** Saves run one after another, so an older state never lands after a newer one. */
  const writes = useRef<Promise<void>>(Promise.resolve());

  /** Seals the current state and saves it. Nothing is saved before the person has chosen a passphrase. */
  const persist = useCallback(() => {
    const key = vault.current;
    if (!key) return;
    const snapshot = state.current;
    writes.current = writes.current
      .then(async () => localStorage.setItem(STORE, JSON.stringify(await seal(snapshot, key))))
      .catch((cause: unknown) => setError(`The wallet could not be saved in this browser: ${cause instanceof Error ? cause.message : String(cause)}`));
  }, []);

  const update = useCallback(
    (change: Partial<Saved> | ((s: Saved) => Partial<Saved>)) => {
      state.current = { ...state.current, ...(typeof change === 'function' ? change(state.current) : change) };
      persist();
      setSaved(state.current);
    },
    [persist],
  );

  useEffect(() => () => Object.values(ends.current).forEach((end) => end?.close()), []);

  /** Opens a worker with a tunnel of its own, or returns the open one. No two of them may come out at one address. */
  const open = useCallback(
    async (end: Role): Promise<EndClient> => {
      const running = ends.current[end];
      if (running) return running;
      for (let attempt = 1; ; attempt++) {
        const client = new EndClient({
          onStep: setBusy,
          onFlow: () => {
            if (end !== 'agent') setSent((s) => ({ ...s, [end]: s[end] + 1 }));
          },
        });
        try {
          const route = import.meta.env.VITE_LOCAL === 'true' ? 'clearnet' : 'mixnet';
          const { echo } = await client.call('open', { end, deployment: DEPLOYMENT, services: SERVICES, keys: state.current.keys, route });
          const { deposit, pay } = state.current.sources;
          const others = [end !== 'deposit' && deposit, end !== 'pay' && pay, end !== 'agent' && agentEcho.current];
          // Two of them through one exit would give the services one address to join: never accepted.
          if (route === 'mixnet' && others.some((other) => other && other.tag === echo.tag)) throw new Error(SAME_EXIT);
          if (end === 'agent') agentEcho.current = echo;
          else update((s) => ({ sources: { ...s.sources, [end]: echo }, openedAt: { ...s.openedAt, [end]: s.openedAt?.[end] ?? Date.now() } }));
          ends.current[end] = client;
          return client;
        } catch (cause) {
          client.close();
          if (attempt >= 4) throw cause;
          setBusy('Trying another way into the mixnet');
        }
      }
    },
    [update],
  );

  const close = useCallback((end: Role) => {
    ends.current[end]?.close();
    delete ends.current[end];
    if (end === 'agent') agentEcho.current = undefined;
  }, []);

  /** Asks the services, through the end itself, what they logged about it. */
  const look = useCallback(
    async (end: End) => {
      const client = await open(end);
      const { events } = await client.call('seen', { since: seenSince(state.current.openedAt?.[end], Date.now()) });
      update((s) => ({ seen: { ...s.seen, [end]: events } }));
    },
    [open, update],
  );

  /**
   * Runs one step. When the tunnel of `end` stops answering, that end is closed, so the next attempt opens a
   * new tunnel; a step that only reads (`again`) is repeated once on its own.
   */
  const run = useCallback(
    async (action: Action, work: () => Promise<void>, route?: { end: Role; again?: boolean }) => {
      setError(undefined);
      setActivity({ action, at: Date.now() });
      try {
        try {
          await work();
        } catch (cause) {
          if (!route || !isRouteFailure(cause)) throw cause;
          close(route.end);
          if (route.end === 'pay') setQuote(undefined);
          if (action === 'pay') {
            // The payment may have left before the route went silent: the pool says so, on a new tunnel.
            setNotes(undefined);
            throw new Error(PAY_DROPPED);
          }
          if (!route.again) throw new Error(ROUTE_DROPPED);
          setBusy('Opening a new tunnel');
          await work();
        }
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setBusy(undefined);
        setActivity(undefined);
      }
    },
    [close],
  );

  /** Closes every tunnel: an end holds the keys it was opened with. */
  const closeAll = useCallback(() => {
    close('deposit');
    close('pay');
    close('agent');
  }, [close]);

  /** Starts sealing the wallet in memory under a new passphrase, and saves it. */
  const protect = useCallback(async (passphrase: string) => {
    setBusy('Locking your keys with your passphrase');
    const key = await newVaultKey(passphrase);
    localStorage.setItem(STORE, JSON.stringify(await seal(state.current, key)));
    localStorage.removeItem(PLAIN_STORE);
    vault.current = key;
    setLock('open');
  }, []);

  /** Opens a sealed record and makes it the wallet. */
  const adopt = useCallback(
    async (text: string, passphrase: string) => {
      const sealed = parseSealed(text);
      const { value, vault: key } = await unseal<Saved>(sealed, passphrase);
      const next = revive(value);
      closeAll();
      localStorage.setItem(STORE, JSON.stringify(sealed));
      localStorage.removeItem(PLAIN_STORE);
      vault.current = key;
      state.current = next;
      setSaved(next);
      setNotes(undefined);
      setQuote(undefined);
      setHold(undefined);
      setProbes(undefined);
      setSent({ deposit: 0, pay: 0 });
      setLock('open');
    },
    [closeAll],
  );

  /** Seals a wallet an earlier version of the page left unsealed. */
  const sealPlain = useCallback((passphrase: string) => run('unlock', () => protect(passphrase)), [protect, run]);

  const unlock = useCallback(
    (passphrase: string) =>
      run('unlock', async () => {
        setBusy('Unlocking');
        await adopt(localStorage.getItem(STORE) ?? '', passphrase);
      }),
    [adopt, run],
  );

  /** Replaces the wallet with one from a backup file. */
  const restore = useCallback(
    (text: string, passphrase: string) =>
      run('restore', async () => {
        setBusy('Opening the backup');
        await adopt(text, passphrase);
      }),
    [adopt, run],
  );

  /** The sealed wallet, as saved: the backup file. It opens with the passphrase alone. */
  const backup = useCallback(async (): Promise<string | undefined> => {
    await writes.current;
    return localStorage.getItem(STORE) ?? undefined;
  }, []);

  const receive = useCallback(
    (passphrase?: string) =>
      run(
        'receive',
        async () => {
          if (!vault.current) {
            if (passphrase === undefined) throw new Error('Choose a passphrase first.');
            await protect(passphrase);
          }
          setBusy('Opening the first tunnel');
          const end = await open('deposit');
          setBusy('Your client is paying the invoice');
          await end.call('receive');
          // Both have to be there: the dollars to deposit, and the BNB that pays for sending them.
          const arrived = async (): Promise<boolean> => {
            const { dollars, gas } = await end.call('balance');
            return BigInt(dollars) > 0n && BigInt(gas) > 0n;
          };
          for (let i = 0; !(await arrived()); i++) {
            if (i === 45) throw new Error('The payment is taking longer than usual to reach the chain. Press Receive the payment again in a minute.');
            await new Promise((resolve) => setTimeout(resolve, 2_000));
          }
          update({ paid: true });
          await look('deposit');
        },
        { end: 'deposit' },
      ),
    [look, open, protect, run, update],
  );

  const deposit = useCallback(
    (amount: Hex) =>
      run(
        'deposit',
        async () => {
          const end = await open('deposit');
          const { txHash, label } = await end.call('deposit', { amount });
          update({ deposit: { txHash, amount, at: Date.now(), label } });
          await look('deposit');
          close('deposit');
        },
        { end: 'deposit' },
      ),
    [close, look, open, run, update],
  );

  const findNotes = useCallback(
    () =>
      run(
        'findNotes',
        async () => {
          setBusy('Opening the second tunnel');
          const end = await open('pay');
          setBusy('Waiting for the pool to approve your deposit');
          for (let i = 0; i < 60; i++) {
            const found = await end.call('notes');
            setNotes(found);
            if (BigInt(found.active) > 0n) break;
            await new Promise((resolve) => setTimeout(resolve, 4_000));
          }
        },
        { end: 'pay', again: true },
      ),
    [open, run],
  );

  /** Deposits the pool took after the person's own; null when that could not be read. */
  const countSince = useCallback(async (end: EndClient): Promise<number | null> => {
    const depositTx = state.current.deposit?.txHash;
    if (!depositTx) return null;
    return end.call('crowd', { depositTx }).then(
      (c) => c.since,
      () => null,
    );
  }, []);

  /** Looks an agent up on the third tunnel. When that tunnel has gone silent, the next attempt opens another. */
  const ask = useCallback(
    async (agentId: string) => {
      try {
        return await (await open('agent')).call('lookup', { agentId });
      } catch (cause) {
        if (isRouteFailure(cause)) close('agent');
        throw cause;
      }
    },
    [close, open],
  );

  /** Asks the relayer for its price, and the pool for the timing a payment made now would show. */
  const price = useCallback(
    async (payee: Payee, amount: Hex, gasTopUp: boolean) => {
      // The agent is looked up on a tunnel of its own: the paying end learns an address, and never whose it is.
      const found = payee.kind === 'agent' ? await ask(payee.agentId) : undefined;
      const end = await open('pay');
      const quoted = await end.call('quote', { ...(found?.payTo ?? { to: (payee as { address: Address }).address }), amount, gasTopUp });
      const at = Date.now();
      setQuote({ ...quoted, agent: found?.agent, payee, crowd: await countSince(end), gasTopUp, at });
      setHold(undefined);
    },
    [ask, countSince, open],
  );

  const review = useCallback(
    (payee: Payee, amount: Hex, gasTopUp: boolean) => run('review', () => price(payee, amount, gasTopUp), { end: 'pay', again: true }),
    [price, run],
  );

  /** Puts the reviewed payment off until other deposits have come in after the person's own. */
  const waitForOthers = useCallback(() => {
    if (!quote || quote.crowd === null) return;
    setHold({ payee: quote.payee, amount: quote.amount, gasTopUp: quote.gasTopUp, from: quote.crowd, since: quote.crowd });
    setQuote(undefined);
  }, [quote]);

  // While a payment is held, the paying end counts the pool's deposits once a minute, with the same request
  // every visitor's wallet sends. A count that fails is taken again on a new tunnel a minute later.
  useEffect(() => {
    if (!hold || busy || holdLeft(hold) === 0) return;
    const timer = setTimeout(() => {
      void open('pay')
        .then(countSince)
        .catch(() => null)
        .then((since) => {
          if (since === null) close('pay');
          setBusy(undefined);
          setHold((held) => (held === hold ? { ...held, since: since ?? held.since } : held));
        });
    }, HOLD_EVERY_MS);
    return () => clearTimeout(timer);
  }, [busy, close, countSince, hold, open]);

  /** Has the test agent go through the announced payments with its own keys, on its own tunnel. */
  const collect = useCallback(async () => {
    const { agent } = state.current;
    if (!agent) return;
    setBusy(`Agent ${agent.agentId} is looking for its payment`);
    const end = await open('agent');
    const { payments: found } = await end.call('collect', { keys: agent.keys });
    update((s) => ({ payments: s.payments.map((p) => ({ ...p, found: found.find((f) => f.txHash === p.txHash)?.amount ?? p.found })) }));
  }, [open, update]);

  /** Registers a test agent of the visitor's own, over a third tunnel. The gas sponsor pays. */
  const makeAgent = useCallback(async (): Promise<string | undefined> => {
    await run(
      'agent',
      async () => {
        setBusy("Opening the agent's own tunnel");
        const end = await open('agent');
        const keys = createAgentKeys();
        const registered = await end.call('register', { keys });
        update({ agent: { keys, ...registered } });
      },
      { end: 'agent' },
    );
    return state.current.agent?.agentId;
  }, [open, run, update]);

  const pay = useCallback(
    () =>
      run(
        'pay',
        async () => {
          if (!quote) return;
          if (Date.now() - quote.at > QUOTE_FRESH_MS) {
            setBusy('Asking the relayer for a new price');
            await price(quote.payee, quote.amount, quote.gasTopUp);
            throw new Error(NEW_PRICE);
          }
          const end = await open('pay');
          const { txHash } = await end.call('confirm', { id: quote.id });
          const payment: Payment = {
            txHash,
            to: quote.to,
            kind: quote.kind,
            agent: quote.agent,
            received: quote.received,
            fee: quote.fee,
            at: Date.now(),
            crowd: quote.crowd,
          };
          update((s) => ({ payments: [...s.payments, payment] }));
          setQuote(undefined);
          try {
            setNotes(await end.call('notes'));
            await look('pay');
          } catch (cause) {
            if (!isRouteFailure(cause)) throw cause;
            close('pay');
            throw new Error(PAID_UNREAD);
          }
          // The payment is made. An agent that cannot look right now can look again from its row.
          if (payment.agent && payment.agent.agentId === state.current.agent?.agentId) await collect().catch(() => close('agent'));
        },
        { end: 'pay' },
      ),
    [close, collect, look, open, price, quote, run, update],
  );

  /**
   * Takes the untouched deposit back to the account that made it, through the deposit's own tunnel: the way
   * out when the pool never approves a deposit. Public by nature, so it goes from the end that is already
   * that account.
   */
  const exit = useCallback(
    () =>
      run(
        'exit',
        async () => {
          if (!state.current.deposit || state.current.payments.length > 0) return;
          close('pay');
          setQuote(undefined);
          setHold(undefined);
          const end = await open('deposit');
          const { txHash, value } = await end.call('exit');
          update({ exit: { txHash, value, at: Date.now() } });
          setNotes(undefined);
          await look('deposit');
          close('deposit');
        },
        { end: 'deposit' },
      ),
    [close, look, open, run, update],
  );

  /**
   * Tries to reach the RPC, the ASP and the relayer directly, through every network API, from the page and
   * from inside the worker that holds the paying end's tunnel. Every attempt should be refused before it
   * leaves the browser.
   */
  const probe = useCallback(
    () =>
      run(
        'probe',
        async () => {
          setProbes(undefined);
          setProbing(true);
          try {
            setBusy('Trying to reach the services around the tunnel');
            const targets = [SERVICES.rpcUrl, SERVICES.aspUrl, SERVICES.relayerUrl];
            const page = (await runBypassProbes(targets)).map((r): Probe => ({ ...r, from: 'page' }));
            const end = await open('pay');
            const worker = (await end.call('probe')).results.map((r): Probe => ({ ...r, from: 'tunnel worker' }));
            setProbes([...page, ...worker]);
          } finally {
            setProbing(false);
          }
        },
        { end: 'pay', again: true },
      ),
    [open, run],
  );

  /** Forgets everything: the keys, the payments and what the services saw. */
  const forget = useCallback(() => {
    closeAll();
    localStorage.removeItem(STORE);
    localStorage.removeItem(PLAIN_STORE);
    vault.current = undefined;
    setLock('new');
    state.current = fresh();
    setSaved(state.current);
    setNotes(undefined);
    setQuote(undefined);
    setHold(undefined);
    setSent({ deposit: 0, pay: 0 });
    setProbes(undefined);
  }, [closeAll]);

  return {
    saved,
    lock,
    busy,
    activity,
    error,
    notes,
    quote,
    hold,
    sent,
    probes,
    probing,
    receive,
    deposit,
    findNotes,
    review,
    waitForOthers,
    stopWaiting: () => setHold(undefined),
    pay,
    makeAgent,
    collect: () => run('collect', collect, { end: 'agent', again: true }),
    exit,
    probe,
    unlock,
    sealPlain,
    restore,
    backup,
    dropQuote: () => setQuote(undefined),
    forget,
  };
}

/** What {@link useWallet} returns. */
export type Wallet = ReturnType<typeof useWallet>;
