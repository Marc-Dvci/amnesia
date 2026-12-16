import { runBypassProbes, type ProbeResult } from '@amnesia/mixnet/guard';
import { createAccountKeys, parseAccountKeys, type AccountKeys } from '@amnesia/wallet/keys';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Address, Hex } from 'viem';

import { EndClient } from './end';
import { DEPLOYMENT, SERVICES } from './network';
import { ROUTE_DROPPED, SAME_EXIT, isRouteFailure } from './route';
import { seenSince } from './verdict';
import type { Echo, End, Quote, ServiceEvent } from './protocol';

const STORE = 'amnesia.wallet.v1';

/** A payment that left the pool. */
export interface Payment {
  txHash: Hex;
  to: Address;
  kind: Quote['kind'];
  received: Hex;
  fee: Hex;
  at: number;
}

/** What the browser keeps. The keys never leave it. */
export interface Saved {
  keys: AccountKeys;
  paid: boolean;
  deposit?: { txHash: Hex; amount: Hex; at: number };
  payments: Payment[];
  sources: Partial<Record<End, Echo>>;
  /** When each end first opened: the services' logs are read back from then on. */
  openedAt?: Partial<Record<End, number>>;
  seen: Record<End, ServiceEvent[]>;
}

const fresh = (): Saved => ({ keys: createAccountKeys(), paid: false, payments: [], sources: {}, seen: { deposit: [], pay: [] } });

function load(): Saved {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE) ?? '') as Saved;
    return { ...fresh(), ...raw, keys: parseAccountKeys(raw.keys) };
  } catch {
    return fresh();
  }
}

/** One attempt to reach a service without the tunnel, and where it was tried from. */
export type Probe = ProbeResult & { from: 'page' | 'tunnel worker' };

/** Requests per service since the page opened an end, before the service's own log comes back. */
export type LiveCounts = Record<End, number>;

/** The wallet: what is saved, what is running, and the actions a person can take. */
export function useWallet() {
  const [saved, setSaved] = useState<Saved>(load);
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const [notes, setNotes] = useState<{ active: Hex; pending: Hex }>();
  const [quote, setQuote] = useState<Quote & { to: Address }>();
  const [sent, setSent] = useState<LiveCounts>({ deposit: 0, pay: 0 });
  const [probes, setProbes] = useState<Probe[]>();
  const [probing, setProbing] = useState(false);
  const ends = useRef<Partial<Record<End, EndClient>>>({});
  const state = useRef(saved);

  const update = useCallback((change: Partial<Saved> | ((s: Saved) => Partial<Saved>)) => {
    state.current = { ...state.current, ...(typeof change === 'function' ? change(state.current) : change) };
    localStorage.setItem(STORE, JSON.stringify(state.current));
    setSaved(state.current);
  }, []);

  useEffect(() => () => Object.values(ends.current).forEach((end) => end?.close()), []);

  /** Opens an end, or returns the open one. The paying end refuses to come out where the deposit did. */
  const open = useCallback(
    async (end: End): Promise<EndClient> => {
      const running = ends.current[end];
      if (running) return running;
      for (let attempt = 1; ; attempt++) {
        const client = new EndClient({
          onStep: setBusy,
          onFlow: () => setSent((s) => ({ ...s, [end]: s[end] + 1 })),
        });
        try {
          const route = import.meta.env.VITE_LOCAL === 'true' ? 'clearnet' : 'mixnet';
          const { echo } = await client.call('open', { end, deployment: DEPLOYMENT, services: SERVICES, keys: state.current.keys, route });
          const other = state.current.sources[end === 'pay' ? 'deposit' : 'pay'];
          // Both ends through one exit would give the services one address to join: never accepted.
          if (route === 'mixnet' && other?.tag === echo.tag) throw new Error(SAME_EXIT);
          update((s) => ({ sources: { ...s.sources, [end]: echo }, openedAt: { ...s.openedAt, [end]: s.openedAt?.[end] ?? Date.now() } }));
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

  const close = useCallback((end: End) => {
    ends.current[end]?.close();
    delete ends.current[end];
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
    async (work: () => Promise<void>, route?: { end: End; again?: boolean }) => {
      setError(undefined);
      try {
        try {
          await work();
        } catch (cause) {
          if (!route || !isRouteFailure(cause)) throw cause;
          close(route.end);
          if (route.end === 'pay') setQuote(undefined);
          if (!route.again) throw new Error(ROUTE_DROPPED);
          setBusy('Opening a new tunnel');
          await work();
        }
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setBusy(undefined);
      }
    },
    [close],
  );

  const receive = useCallback(
    () =>
      run(
        async () => {
          setBusy('Opening the first tunnel');
          const end = await open('deposit');
          setBusy('Your client is paying the invoice');
          await end.call('receive');
          for (let i = 0; i < 40; i++) {
            if (BigInt((await end.call('balance')).dollars) > 0n) break;
            await new Promise((resolve) => setTimeout(resolve, 2_000));
          }
          update({ paid: true });
          await look('deposit');
        },
        { end: 'deposit' },
      ),
    [look, open, run, update],
  );

  const deposit = useCallback(
    (amount: Hex) =>
      run(
        async () => {
          const end = await open('deposit');
          const { txHash } = await end.call('deposit', { amount });
          update({ deposit: { txHash, amount, at: Date.now() } });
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

  const review = useCallback(
    (to: Address, amount: Hex, gasTopUp: boolean) =>
      run(
        async () => {
          const end = await open('pay');
          setQuote({ ...(await end.call('quote', { to, amount, gasTopUp })), to });
        },
        { end: 'pay', again: true },
      ),
    [open, run],
  );

  const pay = useCallback(
    () =>
      run(
        async () => {
          if (!quote) return;
          const end = await open('pay');
          const { txHash } = await end.call('confirm', { id: quote.id });
          const payment: Payment = { txHash, to: quote.to, kind: quote.kind, received: quote.received, fee: quote.fee, at: Date.now() };
          update((s) => ({ payments: [...s.payments, payment] }));
          setQuote(undefined);
          setNotes(await end.call('notes'));
          await look('pay');
        },
        { end: 'pay' },
      ),
    [look, open, quote, run, update],
  );

  /**
   * Tries to reach the RPC, the ASP and the relayer directly, through every network API, from the page and
   * from inside the worker that holds the paying end's tunnel. Every attempt should be refused before it
   * leaves the browser.
   */
  const probe = useCallback(
    () =>
      run(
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
    close('deposit');
    close('pay');
    localStorage.removeItem(STORE);
    state.current = fresh();
    setSaved(state.current);
    setNotes(undefined);
    setQuote(undefined);
    setSent({ deposit: 0, pay: 0 });
    setProbes(undefined);
  }, [close]);

  return {
    saved,
    busy,
    error,
    notes,
    quote,
    sent,
    probes,
    probing,
    receive,
    deposit,
    findNotes,
    review,
    pay,
    probe,
    dropQuote: () => setQuote(undefined),
    forget,
  };
}

/** What {@link useWallet} returns. */
export type Wallet = ReturnType<typeof useWallet>;
