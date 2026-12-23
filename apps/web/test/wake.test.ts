import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GATEWAY_HEALTH, onRequest, WAKE_EVERY_SECONDS } from '../../../deploy/pages/wake.js';

const PAGE = 'https://amnesia-wallet.pages.dev';

/** Opens a URL the way Cloudflare Pages does, and waits for the work left behind the answer. */
async function open(path: string, init: RequestInit = {}): Promise<Response> {
  const behind: Promise<unknown>[] = [];
  const response = await onRequest({
    request: new Request(`${PAGE}${path}`, init),
    next: () => Promise.resolve(new Response('the page')),
    waitUntil: (work: Promise<unknown>) => behind.push(work),
  });
  await Promise.all(behind);
  return response;
}

describe('waking the gateway when the page opens', () => {
  const stored = new Map<string, Response>();
  const calls: unknown[][] = [];
  let answer: () => Promise<Response>;

  beforeEach(() => {
    stored.clear();
    calls.length = 0;
    answer = () => Promise.resolve(new Response('{"ok":true}'));
    vi.stubGlobal('caches', {
      default: {
        match: (key: string) => Promise.resolve(stored.get(key)),
        put: (key: string, value: Response) => Promise.resolve(void stored.set(key, value)),
      },
    });
    vi.stubGlobal('fetch', (...args: unknown[]) => {
      calls.push(args);
      return answer();
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('calls the gateway once for everybody who opens the page within ten minutes', async () => {
    await open('/');
    await open('/index.html');
    expect(calls).toHaveLength(1);
    expect(stored.get(GATEWAY_HEALTH)?.headers.get('cache-control')).toBe(`max-age=${WAKE_EVERY_SECONDS}`);
  });

  it('sends nothing of the visit: the same bare address, no headers and no body', async () => {
    await open('/?from=somewhere', { headers: { 'user-agent': 'a browser', 'cf-connecting-ip': '203.0.113.7', cookie: 'a=b' } });
    expect(calls).toEqual([[GATEWAY_HEALTH]]);
  });

  it.each([
    ['/assets/index.js', {}],
    ['/workers/end.js', {}],
    ['/', { method: 'HEAD' }],
  ])('stays quiet for %s %o', async (path, init) => {
    await open(path, init);
    expect(calls).toHaveLength(0);
  });

  it('serves the page when the gateway does not answer', async () => {
    answer = () => Promise.reject(new Error('unreachable'));
    expect(await (await open('/')).text()).toBe('the page');
  });
});
