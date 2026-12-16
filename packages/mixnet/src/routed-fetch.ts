import { classify, type Endpoints, type Route, type Side } from './flows.js';
import type { FlowRecorder } from './recorder.js';

/** A `fetch`-shaped function. */
export type FetchFn = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** A way out of the client: the mixnet, or the plain network for baseline measurements. */
export interface Transport {
  route: Exclude<Route, 'blocked'>;
  fetch: FetchFn;
}

/** Options for {@link createRoutedFetch}. */
export interface RoutedFetchOptions {
  transport: Transport;
  recorder: FlowRecorder;
  endpoints: Endpoints;
  /** Which end of the payment the requests belong to. */
  side: Side;
}

function urlOf(input: string | URL | Request): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function byteLength(body: unknown): number {
  if (body === undefined || body === null) return 0;
  if (typeof body === 'string') return new TextEncoder().encode(body).length;
  if (body instanceof Uint8Array) return body.byteLength;
  if (body instanceof ArrayBuffer) return body.byteLength;
  return 0;
}

/**
 * Wraps a transport so that every request is classified and recorded before its result is returned.
 *
 * The returned function is a drop-in `fetch`: viem's `http` transport takes it as `fetchFn`, and the
 * Privacy Pools SDK reaches it through {@link MixnetHttpClient}.
 *
 * @returns A `fetch` that sends through `options.transport` and writes one record per request.
 */
export function createRoutedFetch(options: RoutedFetchOptions): FetchFn {
  const { transport, recorder, endpoints, side } = options;
  return async (input, init) => {
    const url = urlOf(input);
    const parsed = new URL(url);
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const { kind, rpcMethods } = classify(url, init?.body, endpoints);
    const startedAt = recorder.time();
    try {
      const response = await transport.fetch(url, init);
      const bytesIn = (await response.clone().arrayBuffer()).byteLength;
      recorder.add({
        kind,
        route: transport.route,
        side,
        method,
        origin: parsed.origin,
        path: parsed.pathname,
        rpcMethods,
        startedAt,
        durationMs: recorder.time() - startedAt,
        status: response.status,
        ok: response.ok,
        bytesOut: byteLength(init?.body),
        bytesIn,
      });
      return response;
    } catch (error) {
      recorder.add({
        kind,
        route: transport.route,
        side,
        method,
        origin: parsed.origin,
        path: parsed.pathname,
        rpcMethods,
        startedAt,
        durationMs: recorder.time() - startedAt,
        status: 0,
        ok: false,
        bytesOut: byteLength(init?.body),
        bytesIn: 0,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  };
}
