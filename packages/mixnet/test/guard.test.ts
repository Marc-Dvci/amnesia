import { describe, expect, it } from 'vitest';

import { BypassBlockedError, installNetworkGuard, runBypassProbes, type BlockedAttempt } from '../src/guard.js';

/** A minimal browser-like realm whose network APIs only record what reaches them. */
function fakeRealm() {
  const reached: string[] = [];
  class FakeXhr {
    open(_method: string, url: string): void {
      reached.push(`xhr ${url}`);
    }
    send(): void {
      reached.push('xhr sent');
    }
  }
  class FakeWebSocket {
    constructor(url: string) {
      reached.push(`ws ${url}`);
    }
    close(): void {}
  }
  class FakeEventSource {
    constructor(url: string) {
      reached.push(`es ${url}`);
    }
    close(): void {}
  }
  const realm = {
    location: { href: 'https://app.example/index.html' },
    fetch: (input: string) => {
      reached.push(`fetch ${input}`);
      return Promise.resolve(new Response('ok'));
    },
    XMLHttpRequest: FakeXhr,
    WebSocket: FakeWebSocket,
    EventSource: FakeEventSource,
    navigator: {
      sendBeacon: (url: string) => {
        reached.push(`beacon ${url}`);
        return true;
      },
    },
  };
  return { realm: realm as unknown as typeof globalThis, reached };
}

const allow = (url: URL): boolean => url.origin === 'https://app.example' || url.hostname === 'validator.nymtech.net';

describe('installNetworkGuard', () => {
  it('lets the page load its own files and reach the Nym bootstrap', async () => {
    const { realm, reached } = fakeRealm();
    installNetworkGuard({ allow, target: realm });
    await realm.fetch('/assets/app.js');
    await realm.fetch('https://validator.nymtech.net/api/v1/nym-nodes');
    expect(reached).toEqual(['fetch /assets/app.js', 'fetch https://validator.nymtech.net/api/v1/nym-nodes']);
  });

  it.each([
    ['fetch', (r: typeof globalThis) => r.fetch('https://bsc-testnet-rpc.publicnode.com')],
    ['xhr', (r: typeof globalThis) => new r.XMLHttpRequest().open('POST', 'https://gw.example/rpc')],
    ['websocket', (r: typeof globalThis) => new r.WebSocket('wss://gw.example/ws')],
    ['eventsource', (r: typeof globalThis) => new r.EventSource('https://gw.example/events')],
  ])('refuses a direct %s to any other destination and reports it', async (api, attempt) => {
    const { realm, reached } = fakeRealm();
    const blocked: BlockedAttempt[] = [];
    installNetworkGuard({ allow, target: realm, onBlocked: (b) => blocked.push(b) });
    await expect(Promise.resolve().then(() => attempt(realm))).rejects.toBeInstanceOf(BypassBlockedError);
    expect(reached).toEqual([]);
    expect(blocked.map((b) => b.api)).toEqual([api]);
  });

  it('refuses a beacon by returning false', () => {
    const { realm, reached } = fakeRealm();
    installNetworkGuard({ allow, target: realm });
    expect(realm.navigator.sendBeacon('https://gw.example/collect', 'x')).toBe(false);
    expect(reached).toEqual([]);
  });

  it('restores the original APIs when removed', async () => {
    const { realm, reached } = fakeRealm();
    const remove = installNetworkGuard({ allow, target: realm });
    remove();
    await realm.fetch('https://gw.example/rpc');
    expect(reached).toEqual(['fetch https://gw.example/rpc']);
  });
});

describe('runBypassProbes', () => {
  it('reports every direct path to a target as refused by the guard', async () => {
    const { realm } = fakeRealm();
    installNetworkGuard({ allow, target: realm });
    const results = await runBypassProbes(['https://gw.example/rpc'], realm);
    expect(results.map((r) => [r.api, r.refused, r.by])).toEqual([
      ['fetch', true, 'guard'],
      ['xhr', true, 'guard'],
      ['websocket', true, 'guard'],
      ['eventsource', true, 'guard'],
      ['beacon', true, 'guard'],
    ]);
  });

  it('reports a path the guard does not cover as one that left, and really sends the request', async () => {
    const { realm, reached } = fakeRealm();
    const results = await runBypassProbes(['https://gw.example/rpc'], realm);
    expect(results.every((r) => !r.refused && r.by === 'none')).toBe(true);
    expect(reached).toContain('xhr sent');
  });

  it('gives a connection the time to open or to fail before it closes it', async () => {
    const { realm } = fakeRealm();
    const order: string[] = [];
    class SlowSocket extends EventTarget {
      constructor() {
        super();
        setTimeout(() => {
          order.push('failed');
          this.dispatchEvent(new Event('error'));
        }, 20);
      }
      close(): void {
        order.push('closed');
      }
    }
    Object.assign(realm, { WebSocket: SlowSocket, EventSource: undefined });
    const results = await runBypassProbes(['https://gw.example/rpc'], realm);
    expect(order).toEqual(['failed', 'closed']);
    expect(results.find((r) => r.api === 'websocket')).toMatchObject({ refused: false, by: 'none' });
  });

  it('counts a beacon that comes back false as a refusal only when the guard refused it', async () => {
    const { realm } = fakeRealm();
    // No guard in this realm: the browser itself declines the beacon.
    (realm.navigator as { sendBeacon: unknown }).sendBeacon = () => false;
    const results = await runBypassProbes(['https://declined.example/rpc'], realm);
    expect(results.find((r) => r.api === 'beacon')).toMatchObject({ refused: false, by: 'unknown' });
  });

  it('never counts a failure for another reason as a refusal', async () => {
    const { realm } = fakeRealm();
    (realm as { fetch: unknown }).fetch = () => Promise.reject(new TypeError('Failed to fetch'));
    const [fetched] = await runBypassProbes(['https://gw.example/rpc'], realm);
    expect(fetched).toMatchObject({ api: 'fetch', refused: false, by: 'unknown' });
  });

  it('counts a refusal by the security policy only when the browser reports a violation', async () => {
    const { realm } = fakeRealm();
    const events = new EventTarget();
    Object.assign(realm, {
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events),
      fetch: () => {
        const violation = Object.assign(new Event('securitypolicyviolation'), { blockedURI: 'https://gw.example/rpc' });
        events.dispatchEvent(violation);
        return Promise.reject(new TypeError('Failed to fetch'));
      },
    });
    const [fetched] = await runBypassProbes(['https://gw.example/rpc'], realm);
    expect(fetched).toMatchObject({ api: 'fetch', refused: true, by: 'csp' });
  });

  it('refuses every WebRTC peer connection, which would reveal the device address', async () => {
    const { realm } = fakeRealm();
    const created: string[] = [];
    class FakePeerConnection {
      constructor() {
        created.push('peer');
      }
      close(): void {}
    }
    Object.assign(realm, { RTCPeerConnection: FakePeerConnection });
    const blocked: BlockedAttempt[] = [];
    installNetworkGuard({ allow, target: realm, onBlocked: (b) => blocked.push(b) });
    const results = await runBypassProbes([], realm);
    expect(results).toEqual([expect.objectContaining({ api: 'webrtc', refused: true, by: 'guard' })]);
    expect(created).toEqual([]);
    expect(blocked.map((b) => b.api)).toEqual(['webrtc']);
  });
});
