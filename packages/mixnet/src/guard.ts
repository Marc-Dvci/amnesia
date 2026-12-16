/**
 * Fail-closed network guard for the browser wallet.
 *
 * Everything the wallet sends goes through the mixnet tunnel, which lives in its own Web Worker. The
 * page itself only loads its own files. This guard enforces that from inside the page: any `fetch`,
 * `XMLHttpRequest`, `WebSocket`, `EventSource` or `sendBeacon` to a destination outside the allowlist is
 * refused before it leaves, and reported. The page's Content-Security-Policy is the second, independent
 * layer: it covers image, script and frame loads, which no script can intercept.
 */

/** A request the guard refused. */
export interface BlockedAttempt {
  api: 'fetch' | 'xhr' | 'websocket' | 'eventsource' | 'beacon';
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
  refused: boolean;
  /** What refused it: the guard, the page's CSP, or nothing. */
  by: 'guard' | 'csp' | 'none';
  detail: string;
}

/**
 * Tries to reach each target directly through every browser network API and reports what happened.
 *
 * Run after {@link installNetworkGuard}. Every probe should come back refused.
 *
 * @param targets - Direct URLs the wallet must never reach outside the mixnet (RPC, ASP, relayer).
 */
export async function runBypassProbes(targets: readonly string[], g: typeof globalThis = globalThis): Promise<ProbeResult[]> {
  const results: ProbeResult[] = [];
  for (const target of targets) {
    try {
      await g.fetch(target, { method: 'POST', body: '{}' });
      results.push({ api: 'fetch', target, refused: false, by: 'none', detail: 'request left the page' });
    } catch (error) {
      const byGuard = error instanceof BypassBlockedError;
      results.push({ api: 'fetch', target, refused: true, by: byGuard ? 'guard' : 'csp', detail: String(error) });
    }

    const Xhr = (g as { XMLHttpRequest?: typeof XMLHttpRequest }).XMLHttpRequest;
    if (Xhr) {
      try {
        const xhr = new Xhr();
        xhr.open('POST', target);
        results.push({ api: 'xhr', target, refused: false, by: 'none', detail: 'open() accepted the URL' });
      } catch (error) {
        results.push({ api: 'xhr', target, refused: true, by: error instanceof BypassBlockedError ? 'guard' : 'csp', detail: String(error) });
      }
    }

    const Ws = (g as { WebSocket?: typeof WebSocket }).WebSocket;
    if (Ws) {
      const wsUrl = target.replace(/^http/, 'ws');
      try {
        const ws = new Ws(wsUrl);
        ws.close();
        results.push({ api: 'websocket', target: wsUrl, refused: false, by: 'none', detail: 'socket constructed' });
      } catch (error) {
        results.push({ api: 'websocket', target: wsUrl, refused: true, by: error instanceof BypassBlockedError ? 'guard' : 'csp', detail: String(error) });
      }
    }

    const nav = (g as { navigator?: Navigator }).navigator;
    if (nav && typeof nav.sendBeacon === 'function') {
      const sent = nav.sendBeacon(target, '{}');
      results.push({ api: 'beacon', target, refused: !sent, by: sent ? 'none' : 'guard', detail: sent ? 'beacon queued' : 'beacon refused' });
    }

    const doc = (g as { document?: Document }).document;
    if (doc) {
      // An image error alone proves nothing (an RPC answers with JSON, not an image). Only a CSP
      // violation event for this URL shows the browser refused to send the request.
      const origin = new URL(target).origin;
      let violated = false;
      const onViolation = (event: Event): void => {
        const blocked = (event as SecurityPolicyViolationEvent).blockedURI ?? '';
        if (blocked.startsWith(origin)) violated = true;
      };
      doc.addEventListener('securitypolicyviolation', onViolation);
      await new Promise<void>((resolve) => {
        const img = doc.createElement('img');
        img.onload = () => resolve();
        img.onerror = () => resolve();
        img.src = `${target}${target.includes('?') ? '&' : '?'}probe=${Date.now()}`;
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      doc.removeEventListener('securitypolicyviolation', onViolation);
      results.push({
        api: 'image',
        target,
        refused: violated,
        by: violated ? 'csp' : 'none',
        detail: violated ? 'image load refused by the page CSP' : 'no CSP violation reported',
      });
    }
  }
  return results;
}
