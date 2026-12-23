import { HTTPRequestFailed, HTTPResponseError } from '@0xbow/privacy-pools-v2-sdk';
import { describe, expect, it } from 'vitest';

import {
  FlowRecorder,
  MixnetHttpClient,
  createRoutedFetch,
  isRepeatable,
  within,
  SilentRouteError,
  type Endpoints,
  type FetchFn,
  type FlowRecord,
} from '../src/index.js';

const endpoints: Endpoints = {
  rpc: ['https://gw.example/rpc'],
  asp: ['https://gw.example/asp'],
  relayer: ['https://gw.example/relayer'],
  artifacts: [],
  faucet: [],
  echo: [],
};

function clock(): { now: () => number; advance: (ms: number) => void } {
  let t = 1_000;
  return { now: () => t, advance: (ms) => (t += ms) };
}

describe('createRoutedFetch', () => {
  it('records a successful request with its kind, route, side, sizes and duration', async () => {
    const c = clock();
    const recorder = new FlowRecorder(c.now);
    const transport = {
      route: 'mixnet' as const,
      fetch: (async () => {
        c.advance(900);
        return new Response('{"result":"0x61"}', { status: 200 });
      }) as FetchFn,
    };
    const routed = createRoutedFetch({ transport, recorder, endpoints, side: 'withdraw' });
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] });
    const response = await routed('https://gw.example/rpc', { method: 'POST', body });
    expect(await response.json()).toEqual({ result: '0x61' });
    expect(recorder.all()[0]).toMatchObject({
      kind: 'rpc.read',
      route: 'mixnet',
      side: 'withdraw',
      method: 'POST',
      path: '/rpc',
      rpcMethods: ['eth_chainId'],
      durationMs: 900,
      status: 200,
      ok: true,
      bytesOut: body.length,
      bytesIn: 17,
    });
  });

  it('records a failed request and rethrows the error', async () => {
    const recorder = new FlowRecorder(clock().now);
    const transport = { route: 'mixnet' as const, fetch: (() => Promise.reject(new Error('tunnel closed'))) as FetchFn };
    const routed = createRoutedFetch({ transport, recorder, endpoints, side: 'deposit' });
    await expect(routed('https://gw.example/asp/public-key')).rejects.toThrow('tunnel closed');
    expect(recorder.all()[0]).toMatchObject({ kind: 'asp.pubkey', ok: false, status: 0, error: 'tunnel closed' });
  });

  function flaky(failures: number): { transport: { route: 'mixnet'; fetch: FetchFn }; calls: () => number } {
    let calls = 0;
    const fetch: FetchFn = () => {
      calls += 1;
      return calls <= failures ? Promise.reject(new Error('operation timed out')) : Promise.resolve(new Response('{"result":"0x1"}'));
    };
    return { transport: { route: 'mixnet', fetch }, calls: () => calls };
  }

  it('sends a read again after a lost request and records every attempt', async () => {
    const recorder = new FlowRecorder(clock().now);
    const { transport, calls } = flaky(2);
    const routed = createRoutedFetch({ transport, recorder, endpoints, side: 'withdraw', retries: 2 });
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] });
    const response = await routed('https://gw.example/rpc', { method: 'POST', body });
    expect(response.ok).toBe(true);
    expect(calls()).toBe(3);
    expect(recorder.all().map((r) => [r.kind, r.ok, r.error])).toEqual([
      ['rpc.read', false, 'operation timed out'],
      ['rpc.read', false, 'operation timed out'],
      ['rpc.read', true, undefined],
    ]);
  });

  it('classifies a Request object by its own body, and never repeats it when it is a broadcast', async () => {
    const recorder = new FlowRecorder(clock().now);
    const { transport, calls } = flaky(1);
    const routed = createRoutedFetch({ transport, recorder, endpoints, side: 'withdraw', retries: 3 });
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_sendRawTransaction', params: ['0x00'] });
    await expect(routed(new Request('https://gw.example/rpc', { method: 'POST', body }))).rejects.toThrow('operation timed out');
    expect(calls()).toBe(1);
    expect(recorder.all()[0]).toMatchObject({ kind: 'rpc.broadcast', method: 'POST', bytesOut: body.length });
  });

  it('gives up once the retries are spent', async () => {
    const recorder = new FlowRecorder(clock().now);
    const { transport, calls } = flaky(5);
    const routed = createRoutedFetch({ transport, recorder, endpoints, side: 'deposit', retries: 1 });
    await expect(routed('https://gw.example/asp/association-set/root')).rejects.toThrow('operation timed out');
    expect(calls()).toBe(2);
  });

  it.each([
    ['a broadcast', 'https://gw.example/rpc', JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_sendRawTransaction', params: ['0x00'] })],
    ['a relay', 'https://gw.example/relayer/v1/relay/evm/97/withdrawal', '{}'],
  ])('never sends %s twice', async (_name, url, body) => {
    const recorder = new FlowRecorder(clock().now);
    const { transport, calls } = flaky(1);
    const routed = createRoutedFetch({ transport, recorder, endpoints, side: 'withdraw', retries: 3 });
    await expect(routed(url, { method: 'POST', body })).rejects.toThrow('operation timed out');
    expect(calls()).toBe(1);
  });
});

describe('isRepeatable', () => {
  it.each([
    ['rpc.read', true],
    ['rpc.logs', true],
    ['asp.label', true],
    ['relayer.quote', true],
    ['rpc.broadcast', false],
    ['relayer.relay', false],
    ['faucet', false],
    ['other', false],
  ] as const)('%s -> %s', (kind, expected) => {
    expect(isRepeatable(kind)).toBe(expected);
  });
});

describe('FlowRecorder', () => {
  it('summarises count, failures and latency per kind and route', () => {
    const recorder = new FlowRecorder(() => 0);
    const base: Omit<FlowRecord, 'id' | 'kind' | 'route' | 'durationMs' | 'ok'> = {
      side: 'shared',
      method: 'GET',
      origin: 'o',
      path: '/',
      rpcMethods: [],
      startedAt: 0,
      status: 200,
      bytesOut: 0,
      bytesIn: 0,
    };
    for (const ms of [100, 300, 200, 900]) recorder.add({ ...base, kind: 'asp.root', route: 'mixnet', durationMs: ms, ok: true });
    recorder.add({ ...base, kind: 'asp.root', route: 'mixnet', durationMs: 5, ok: false, status: 500 });
    recorder.add({ ...base, kind: 'asp.root', route: 'clearnet', durationMs: 50, ok: true });
    expect(recorder.summary()).toEqual([
      { kind: 'asp.root', route: 'clearnet', count: 1, failures: 0, medianMs: 50, p90Ms: 50 },
      { kind: 'asp.root', route: 'mixnet', count: 5, failures: 1, medianMs: 200, p90Ms: 900 },
    ]);
    expect(recorder.allOnMixnet()).toBe(false);
  });

  it('notifies subscribers until they unsubscribe', () => {
    const recorder = new FlowRecorder(() => 0);
    const seen: number[] = [];
    const stop = recorder.subscribe((r) => seen.push(r.id));
    const base: Omit<FlowRecord, 'id'> = {
      kind: 'echo',
      route: 'mixnet',
      side: 'shared',
      method: 'GET',
      origin: 'o',
      path: '/',
      rpcMethods: [],
      startedAt: 0,
      durationMs: 1,
      status: 200,
      ok: true,
      bytesOut: 0,
      bytesIn: 0,
    };
    recorder.add(base);
    stop();
    recorder.add(base);
    expect(seen).toEqual([1]);
  });
});

describe('MixnetHttpClient', () => {
  it('parses JSON on GET and sends JSON on POST', async () => {
    const seen: RequestInit[] = [];
    const client = new MixnetHttpClient({
      fetch: (async (_url, init) => {
        seen.push(init ?? {});
        return new Response('{"a":1}', { status: 200 });
      }) as FetchFn,
    });
    expect(await client.get('https://x/y')).toEqual({ a: 1 });
    await client.post('https://x/y', { b: 2 });
    expect(seen[1]).toMatchObject({ method: 'POST', body: '{"b":2}' });
  });

  it('throws the SDK HTTPResponseError on an error status, without retrying', async () => {
    let calls = 0;
    const client = new MixnetHttpClient({
      retryDelayMs: 0,
      fetch: (async () => {
        calls += 1;
        return new Response('nope', { status: 404, statusText: 'Not Found' });
      }) as FetchFn,
    });
    await expect(client.get('https://x/y')).rejects.toBeInstanceOf(HTTPResponseError);
    expect(calls).toBe(1);
  });

  it('retries transport failures, then throws the SDK HTTPRequestFailed', async () => {
    let calls = 0;
    const client = new MixnetHttpClient({
      retryAttempts: 2,
      retryDelayMs: 0,
      fetch: (() => {
        calls += 1;
        return Promise.reject(new Error('gateway unreachable'));
      }) as FetchFn,
    });
    await expect(client.get('https://x/y')).rejects.toBeInstanceOf(HTTPRequestFailed);
    expect(calls).toBe(3);
  });

  it('never sends a POST twice: a relay that timed out may have arrived', async () => {
    let calls = 0;
    const client = new MixnetHttpClient({
      retryAttempts: 2,
      retryDelayMs: 0,
      fetch: (() => {
        calls += 1;
        return Promise.reject(new Error('operation timed out'));
      }) as FetchFn,
    });
    await expect(client.post('https://x/relayer/v1/relay/evm/97/withdrawal', {})).rejects.toBeInstanceOf(HTTPRequestFailed);
    expect(calls).toBe(1);
  });

  it('returns bytes for binary downloads', async () => {
    const client = new MixnetHttpClient({ fetch: (async () => new Response(new Uint8Array([1, 2, 3]))) as FetchFn });
    expect(Array.from(await client.getBinary('https://x/z'))).toEqual([1, 2, 3]);
  });

  it('gives up on a request that exceeds its timeout, and aborts it', async () => {
    let signal: AbortSignal | undefined;
    const client = new MixnetHttpClient({
      retryAttempts: 0,
      fetch: ((_url, init) => {
        signal = init?.signal ?? undefined;
        return new Promise<Response>(() => undefined);
      }) as FetchFn,
    });
    await expect(client.get('https://x/y', { timeout: 20 })).rejects.toThrow('timed out');
    expect(signal?.aborted).toBe(true);
  });
});

describe('within', () => {
  it('passes an answer or an error on as it came', async () => {
    await expect(within(Promise.resolve('seen'), 1_000, 'the new tunnel')).resolves.toBe('seen');
    await expect(within(Promise.reject(new Error('ExitSilent')), 1_000, 'the new tunnel')).rejects.toThrow('ExitSilent');
  });

  it('gives up on a tunnel that never answers, in words the page reads as a dropped route', async () => {
    await expect(within(new Promise(() => undefined), 5, 'the new tunnel')).rejects.toThrow('the new tunnel timed out after 5 ms');
  });
});

describe('a route that goes silent', () => {
  const rpc = (method: string): RequestInit => ({ method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: [] }) });
  const RPC = 'https://gw.example/rpc';
  const never = (): Promise<Response> => new Promise(() => undefined);
  const after = (ms: number): Promise<Response> => new Promise((resolve) => setTimeout(() => resolve(new Response('{}')), ms));
  /** A routed fetch over answers given one by one, on the real clock with short limits. */
  function over(...answers: (() => Promise<Response>)[]) {
    let calls = 0;
    const fetch: FetchFn = () => answers[calls++]!();
    const recorder = new FlowRecorder();
    const routed = createRoutedFetch({ transport: { route: 'mixnet', fetch }, recorder, endpoints, side: 'withdraw', retries: 2, silentAfterMs: 40 });
    return { routed, recorder, calls: () => calls };
  }

  it('fails the waiting read, then every later request at once, without sending it', async () => {
    const { routed, recorder, calls } = over(never);
    await expect(routed(RPC, rpc('eth_call'))).rejects.toThrow(SilentRouteError);
    const started = Date.now();
    await expect(routed(RPC, rpc('eth_getLogs'))).rejects.toThrow('The route timed out');
    await expect(routed(RPC, rpc('eth_sendRawTransaction'))).rejects.toThrow(SilentRouteError);
    expect(Date.now() - started).toBeLessThan(30);
    expect(calls()).toBe(1);
    expect(recorder.all()).toMatchObject([{ kind: 'rpc.read', ok: false, status: 0 }]);
  });

  it('keeps waiting for a slow read while other answers come back', async () => {
    const { routed } = over(
      () => after(100),
      () => after(25),
      () => after(25),
      () => after(25),
    );
    const slow = routed(RPC, rpc('eth_getLogs'));
    for (let i = 0; i < 3; i++) await routed(RPC, rpc('eth_call'));
    expect((await slow).ok).toBe(true);
  });

  it('never cuts a relay or a broadcast short: the first copy may have arrived', async () => {
    const { routed } = over(
      () => after(90),
      () => after(90),
    );
    expect((await routed(RPC, rpc('eth_sendRawTransaction'))).ok).toBe(true);
    expect((await routed('https://gw.example/relayer/v1/relay/evm/97/withdrawal', { method: 'POST', body: '{}' })).ok).toBe(true);
  });
});
