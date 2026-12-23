import type { FetchFn, Transport } from './routed-fetch.js';

/** Options for {@link openMixnetTunnel}. */
export interface TunnelOptions {
  /** Stable identity for the Nym client's keys. A new id gives a new mixnet identity. */
  clientId?: string;
  /** Pins the exit (IP Packet Router). Omitted, the client picks one from the live directory. */
  preferredIpr?: string;
  /** Loopix cover traffic and Poisson-timed sending. On by default, and on in every run the routing report uses. */
  coverTraffic?: boolean;
  /**
   * Setup attempts in this realm. Defaults to 1: a setup that hangs can leave the realm's tunnel unusable,
   * so callers that need retries open a fresh realm instead.
   */
  attempts?: number;
  /** Setup timeout per attempt, in milliseconds. */
  timeoutMs?: number;
}

/** An open tunnel. */
export interface MixnetTunnel {
  transport: Transport;
  /** Time to a ready tunnel, in milliseconds. */
  setupMs: number;
  attempts: number;
}

interface MixFetchModule {
  setupMixTunnel(opts?: Record<string, unknown>): Promise<void>;
  mixFetch: FetchFn;
  getTunnelState(): Promise<{ state: string }>;
}

let opened: Promise<MixnetTunnel> | undefined;

/**
 * How long a new tunnel gets to bring back its first answer, in milliseconds. In the linkage experiment every
 * first answer that came at all came within 15 seconds; a silent exit otherwise holds the request for 24.
 */
export const FIRST_ANSWER_MS = 15_000;

/**
 * Waits for `promise`, but no longer than `ms`.
 *
 * @throws {Error} `<what> timed out after <ms> ms`.
 */
export function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms} ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

/**
 * Opens the Nym mixnet tunnel once per process (Node) or per page (browser).
 *
 * `@nymproject/mix-fetch` runs one tunnel per JavaScript realm, and a closed tunnel cannot reopen in the
 * same realm. Amnesia therefore opens a fresh realm (a child process, or a fresh page) for each side of
 * a payment, which gives each side its own mixnet identity and usually its own exit.
 *
 * @returns The tunnel, shared by every later call in the same realm.
 * @throws {Error} When every attempt fails.
 */
export function openMixnetTunnel(options: TunnelOptions = {}): Promise<MixnetTunnel> {
  opened ??= (async () => {
    const mod = (await import('@nymproject/mix-fetch')) as unknown as MixFetchModule;
    const attempts = options.attempts ?? 1;
    const timeoutMs = options.timeoutMs ?? 90_000;
    const setupOpts: Record<string, unknown> = {
      clientId: options.clientId,
      preferredIpr: options.preferredIpr,
      disableCoverTraffic: options.coverTraffic === false,
      disablePoissonTraffic: options.coverTraffic === false,
    };
    let lastError: Error | undefined;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const started = Date.now();
      try {
        await within(mod.setupMixTunnel(setupOpts), timeoutMs, 'mixnet tunnel setup');
        return {
          transport: { route: 'mixnet', fetch: mod.mixFetch },
          setupMs: Date.now() - started,
          attempts: attempt,
        };
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
      }
    }
    opened = undefined;
    throw lastError ?? new Error('mixnet tunnel setup failed');
  })();
  return opened;
}

/** The plain network, used only to measure the baseline a routing report compares against. */
export const clearnetTransport: Transport = {
  route: 'clearnet',
  fetch: (input, init) => globalThis.fetch(input, init),
};
