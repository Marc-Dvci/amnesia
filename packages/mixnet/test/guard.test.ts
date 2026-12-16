import { describe, expect, it } from 'vitest';

import { BypassBlockedError, installNetworkGuard, runBypassProbes, type BlockedAttempt } from '../src/guard.js';

/** A minimal browser-like realm whose network APIs only record what reaches them. */
function fakeRealm() {
  const reached: string[] = [];
  class FakeXhr {
    open(_method: string, url: string): void {
      reached.push(`xhr ${url}`);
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
      ['beacon', true, 'guard'],
    ]);
  });

  it('reports a path the guard does not cover', async () => {
    const { realm } = fakeRealm();
    const results = await runBypassProbes(['https://gw.example/rpc'], realm);
    expect(results.every((r) => !r.refused)).toBe(true);
  });
});
