/**
 * Fail-closed network guard for the browser wallet.
 *
 * Everything the wallet sends goes through the mixnet tunnel, which lives in its own Web Worker. The
 * page itself only loads its own files. This guard enforces that from inside each realm: any `fetch`,
 * `XMLHttpRequest`, `WebSocket`, `EventSource` or `sendBeacon` to a destination outside the allowlist is
 * refused before it leaves, and reported, and no WebRTC peer connection can be created at all (it would
 * reveal the device's own address). The Content-Security-Policy is the second, independent layer: it
 * covers image, script and frame loads, which no script can intercept.
 */

/** A request the guard refused. */
export interface BlockedAttempt {
  api: 'fetch' | 'xhr' | 'websocket' | 'eventsource' | 'beacon' | 'webrtc';
  url: string;
  at: number;
}

/** Options for {@link installNetworkGuard}. */
export interface GuardOptions {
  /** Returns true for destinations the page may reach directly (its own origin, Nym bootstrap). */
  allow: (url: URL) => boolean;
  onBlocked?: (attempt: BlockedAttempt) => void;
  /** The realm to patch; defaults to `globalThis`. */
  target?: typeof globalThis;
}

/** Thrown in place of the refused request. */
export class BypassBlockedError extends Error {
  constructor(readonly attempt: BlockedAttempt) {
    super(`Blocked direct ${attempt.api} to ${attempt.url}: wallet traffic must use the mixnet`);
    this.name = 'BypassBlockedError';
  }
}

/** Recent refusals in this realm, newest last: the proof a probe reads when an API reports failure without an error. */
const refusals: BlockedAttempt[] = [];

/**
 * Whether the guard refused this API for this origin since `since`.
 *
 * `sendBeacon` reports a refusal as `false`, the same answer the browser gives for its own reasons, so a
 * probe confirms the refusal here before it counts it.
 */
export function guardRefused(api: BlockedAttempt['api'], origin: string, since: number): boolean {
  return refusals.some((r) => r.api === api && r.at >= since && r.url.startsWith(origin));
}

function resolveUrl(raw: string | URL, base: string | undefined): URL {
  return new URL(raw, base);
}

/**
 * Installs the guard.
 *
 * @returns A function that restores the original APIs.
 */
export function installNetworkGuard(options: GuardOptions): () => void {
  const g = options.target ?? globalThis;
  const base = (g as { location?: { href: string } }).location?.href;
  const restores: (() => void)[] = [];

  const check = (api: BlockedAttempt['api'], raw: string | URL): void => {
    const url = resolveUrl(raw, base);
    if (options.allow(url)) return;
    const attempt: BlockedAttempt = { api, url: url.toString(), at: Date.now() };
    refusals.push(attempt);
    if (refusals.length > 200) refusals.shift();
    options.onBlocked?.(attempt);
    throw new BypassBlockedError(attempt);
  };

  const originalFetch = g.fetch;
  if (typeof originalFetch === 'function') {
    g.fetch = ((input: string | URL | Request, init?: RequestInit) => {
      const raw = typeof input === 'string' || input instanceof URL ? input : input.url;
      try {
        check('fetch', raw);
      } catch (error) {
        return Promise.reject(error);
      }
      return originalFetch.call(g, input, init);
    }) as typeof fetch;
    restores.push(() => {
      g.fetch = originalFetch;
    });
  }

  const Xhr = (g as { XMLHttpRequest?: typeof XMLHttpRequest }).XMLHttpRequest;
  if (Xhr) {
    const originalOpen = Xhr.prototype.open;
    Xhr.prototype.open = function guardedOpen(this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
      check('xhr', url);
      return (originalOpen as (...args: unknown[]) => void).call(this, method, url, ...rest);
    } as typeof originalOpen;
    restores.push(() => {
      Xhr.prototype.open = originalOpen;
    });
  }

  const Ws = (g as { WebSocket?: typeof WebSocket }).WebSocket;
  if (Ws) {
    const Guarded = function GuardedWebSocket(url: string | URL, protocols?: string | string[]) {
      check('websocket', url);
      return new Ws(url, protocols);
    } as unknown as typeof WebSocket;
    Object.setPrototypeOf(Guarded, Ws);
    (g as { WebSocket?: typeof WebSocket }).WebSocket = Guarded;
    restores.push(() => {
      (g as { WebSocket?: typeof WebSocket }).WebSocket = Ws;
    });
  }

  const Es = (g as { EventSource?: typeof EventSource }).EventSource;
  if (Es) {
    const Guarded = function GuardedEventSource(url: string | URL, init?: EventSourceInit) {
      check('eventsource', url);
      return new Es(url, init);
    } as unknown as typeof EventSource;
    Object.setPrototypeOf(Guarded, Es);
    (g as { EventSource?: typeof EventSource }).EventSource = Guarded;
    restores.push(() => {
      (g as { EventSource?: typeof EventSource }).EventSource = Es;
    });
  }

  // WebRTC is never part of a payment, and a peer connection reveals the device's own address: none is allowed.
  for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection'] as const) {
    const Rtc = (g as unknown as Record<string, unknown>)[name] as (new (...args: unknown[]) => unknown) | undefined;
    if (typeof Rtc !== 'function') continue;
    const Guarded = function GuardedPeerConnection() {
      const attempt: BlockedAttempt = { api: 'webrtc', url: 'peer connection', at: Date.now() };
      options.onBlocked?.(attempt);
      throw new BypassBlockedError(attempt);
    } as unknown as typeof Rtc;
    Object.setPrototypeOf(Guarded, Rtc);
    (g as unknown as Record<string, unknown>)[name] = Guarded;
    restores.push(() => {
      (g as unknown as Record<string, unknown>)[name] = Rtc;
    });
  }

  const nav = (g as { navigator?: Navigator }).navigator;
  if (nav && typeof nav.sendBeacon === 'function') {
    const originalBeacon = nav.sendBeacon.bind(nav);
    const guardedBeacon = (url: string | URL, data?: BodyInit | null): boolean => {
      try {
        check('beacon', url);
      } catch {
        return false;
      }
      return originalBeacon(url, data);
    };
    Object.defineProperty(nav, 'sendBeacon', { value: guardedBeacon, configurable: true, writable: true });
    restores.push(() => {
      Object.defineProperty(nav, 'sendBeacon', { value: originalBeacon, configurable: true, writable: true });
    });
  }

  return () => {
    for (const restore of restores.reverse()) restore();
  };
}

/** Result of one bypass probe. */
export interface ProbeResult {
  api: BlockedAttempt['api'] | 'image';
  target: string;
  /** True only when a refusal is proven: the guard threw, or the browser reported a policy violation. */
  refused: boolean;
  /**
   * What refused it: the guard, the Content-Security-Policy, nothing (the request left), or `unknown` when
   * it failed for another reason and nothing proves it stayed in the browser.
   */
  by: 'guard' | 'csp' | 'none' | 'unknown';
  detail: string;
}

type Outcome = Pick<ProbeResult, 'refused' | 'by' | 'detail'>;
const guard = (error: unknown): Outcome => ({ refused: true, by: 'guard', detail: String(error) });
const settle = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** How long an attempt nothing refused may take to end by itself, in milliseconds. */
const ATTEMPT_MS = 5_000;

/** Waits for a request or a connection to end. True when it was answered, false when it failed or took too long. */
function finished(source: Partial<EventTarget>, start?: () => void): Promise<boolean> {
  return new Promise((resolve) => {
    if (typeof source.addEventListener !== 'function') {
      start?.();
      resolve(false);
      return;
    }
    const timer = setTimeout(() => resolve(false), ATTEMPT_MS);
    const end = (answered: boolean) => (): void => {
      clearTimeout(timer);
      resolve(answered);
    };
    for (const name of ['load', 'open']) source.addEventListener(name, end(true));
    source.addEventListener('error', end(false));
    start?.();
  });
}

/** Listens for the browser's Content-Security-Policy violation reports in a realm. */
function violations(g: typeof globalThis): { saw: (origin: string) => boolean; stop: () => void } {
  const seen: string[] = [];
  const target = g as unknown as { addEventListener?: EventTarget['addEventListener']; removeEventListener?: EventTarget['removeEventListener'] };
  const listener = (event: Event): void => {
    seen.push((event as SecurityPolicyViolationEvent).blockedURI ?? '');
  };
  target.addEventListener?.('securitypolicyviolation', listener);
  return {
    saw: (origin) => seen.some((uri) => uri.startsWith(origin) || uri.startsWith(origin.replace(/^http/, 'ws'))),
    stop: () => target.removeEventListener?.('securitypolicyviolation', listener),
  };
}

/**
 * Tries to reach each target directly through every network API the realm has, and reports what stopped
 * each attempt.
 *
 * Run after {@link installNetworkGuard}. A refusal counts only when it is proven: the guard threw its own
 * error, or the browser reported a Content-Security-Policy violation for that origin. Any other failure is
 * reported as `unknown`, never as a refusal.
 *
 * @param targets - Direct URLs the wallet must never reach outside the mixnet (RPC, ASP, relayer).
 */
export async function runBypassProbes(targets: readonly string[], g: typeof globalThis = globalThis): Promise<ProbeResult[]> {
  const results: ProbeResult[] = [];
  const policy = violations(g);
  const after = async (origin: string, left: string): Promise<Outcome> => {
    await settle(60);
    return policy.saw(origin) ? { refused: true, by: 'csp', detail: 'the browser reported a policy violation' } : { refused: false, by: 'none', detail: left };
  };
  try {
    for (const target of targets) {
      const origin = new URL(target).origin;

      let fetched: Outcome;
      try {
        await g.fetch(target, { method: 'POST', body: '{}' });
        fetched = { refused: false, by: 'none', detail: 'the request left and was answered' };
      } catch (error) {
        if (error instanceof BypassBlockedError) fetched = guard(error);
        else {
          const later = await after(origin, '');
          fetched = later.refused ? later : { refused: false, by: 'unknown', detail: `failed for another reason: ${String(error)}` };
        }
      }
      results.push({ api: 'fetch', target, ...fetched });

      const Xhr = (g as { XMLHttpRequest?: typeof XMLHttpRequest }).XMLHttpRequest;
      if (Xhr) {
        try {
          const request = new Xhr();
          request.open('POST', target);
          const answered = await finished(request, () => request.send('{}'));
          const later = await after(origin, answered ? 'the request left and was answered' : 'the request was sent');
          results.push({ api: 'xhr', target, ...later });
        } catch (error) {
          results.push({
            api: 'xhr',
            target,
            ...(error instanceof BypassBlockedError ? guard(error) : { refused: false, by: 'unknown' as const, detail: String(error) }),
          });
        }
      }

      for (const [api, Ctor, url] of [
        ['websocket', (g as { WebSocket?: typeof WebSocket }).WebSocket, target.replace(/^http/, 'ws')],
        ['eventsource', (g as { EventSource?: typeof EventSource }).EventSource, target],
      ] as const) {
        if (!Ctor) continue;
        try {
          const socket = new (Ctor as new (url: string) => Partial<EventTarget> & { close(): void })(url);
          // Closed at once, a connection may never leave the browser: it gets the time to open or to fail first.
          await finished(socket);
          socket.close();
          results.push({ api, target: url, ...(await after(origin, 'a connection was opened')) });
        } catch (error) {
          results.push({
            api,
            target: url,
            ...(error instanceof BypassBlockedError ? guard(error) : { refused: false, by: 'unknown' as const, detail: String(error) }),
          });
        }
      }

      const nav = (g as { navigator?: Navigator }).navigator;
      if (nav && typeof nav.sendBeacon === 'function') {
        const sent = Date.now();
        const queued = nav.sendBeacon(target, '{}');
        // A beacon answers false both when the guard refused it and when the browser declined it for its own
        // reasons: only the guard's own record of the refusal proves which.
        const declined: Outcome = guardRefused('beacon', origin, sent)
          ? { refused: true, by: 'guard', detail: 'the guard refused the beacon' }
          : await after(origin, '').then((later) =>
              later.refused ? later : { refused: false, by: 'unknown' as const, detail: 'failed for another reason: sendBeacon returned false' },
            );
        results.push({ api: 'beacon', target, ...(queued ? await after(origin, 'the beacon was queued') : declined) });
      }

      const doc = (g as { document?: Document }).document;
      if (doc) {
        // An image error alone proves nothing (an RPC answers with JSON, not an image). Only a policy
        // violation for this URL shows the browser refused to send the request.
        await new Promise<void>((resolve) => {
          const img = doc.createElement('img');
          img.onload = () => resolve();
          img.onerror = () => resolve();
          img.src = `${target}${target.includes('?') ? '&' : '?'}probe=${Date.now()}`;
        });
        results.push({ api: 'image', target, ...(await after(origin, 'no policy violation reported')) });
      }
    }

    // WebRTC has no destination to aim at: one attempt to open a peer connection.
    const Rtc = (g as unknown as { RTCPeerConnection?: new () => { close(): void } }).RTCPeerConnection;
    if (Rtc) {
      try {
        new Rtc().close();
        results.push({ api: 'webrtc', target: 'peer connection', refused: false, by: 'none', detail: 'a peer connection was created' });
      } catch (error) {
        results.push({
          api: 'webrtc',
          target: 'peer connection',
          ...(error instanceof BypassBlockedError ? guard(error) : { refused: false, by: 'unknown' as const, detail: String(error) }),
        });
      }
    }
  } finally {
    policy.stop();
  }
  return results;
}
