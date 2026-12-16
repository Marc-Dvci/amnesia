import { classify, type Endpoints, type FlowKind, type Route, type Side } from './flows.js';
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
  /**
   * Accounts this end must never mention, whatever the route. The paying end lists the account that made
   * the deposit: a new source address hides nothing if the request itself names the old one.
   */
  neverName?: readonly string[];
  /**
   * Extra attempts after a transport error (no HTTP response), for requests that are safe to send again.
   * A mixnet route drops a request now and then; a read can simply go again. Defaults to 0.
   */
  retries?: number;
}

/** Flows that change nothing on the service, so a lost request can go again. */
const REPEATABLE: ReadonlySet<FlowKind> = new Set<FlowKind>([
  'rpc.read',
  'rpc.logs',
  'rpc.receipt',
  'asp.root',
  'asp.leaves',
  'asp.label',
  'asp.pubkey',
  'asp.snapshot',
  'asp.notes',
  'relayer.details',
  'relayer.quote',
  'artifact',
  'echo',
  'provider.log',
]);

/**
 * Whether a request of this kind may be sent again after a transport error.
 *
 * Broadcasts, relays and faucet drips are excluded: the first copy may have arrived.
 */
export function isRepeatable(kind: FlowKind): boolean {
  return REPEATABLE.has(kind);
}

/** Thrown in place of a request that would have named an account in {@link RoutedFetchOptions.neverName}. */
export class NamedAccountError extends Error {
  constructor(
    readonly kind: FlowKind,
    reason = 'it names the account that made the deposit',
  ) {
    super(`Refused a ${kind} request: ${reason}`);
    this.name = 'NamedAccountError';
  }
}

/** A body's text, or `undefined` for a body that cannot be read without consuming it (Blob, FormData, stream). */
function textOf(body: unknown): string | undefined {
  if (body === undefined || body === null) return '';
  if (typeof body === 'string') return body;
  if (body instanceof URLSearchParams) return body.toString();
  if (body instanceof ArrayBuffer) return new TextDecoder().decode(body);
  if (ArrayBuffer.isView(body)) return new TextDecoder().decode(new Uint8Array(body.buffer, body.byteOffset, body.byteLength));
  return undefined;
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
  const neverName = (options.neverName ?? []).map((account) => account.toLowerCase().replace(/^0x/, ''));
  return async (input, given) => {
    // A Request carries its own method, headers and body: read them, so classification and the refusal below
    // see the same body the service would.
    let init = given;
    if (typeof Request !== 'undefined' && input instanceof Request && given?.body === undefined) {
      const body = input.method === 'GET' || input.method === 'HEAD' ? undefined : await input.clone().text();
      init = { method: input.method, headers: input.headers, body, ...given };
    }
    const url = urlOf(input);
    const parsed = new URL(url);
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const { kind, rpcMethods } = classify(url, init?.body, endpoints);
    const startedAt = recorder.time();
    // On an end that must never name an account, a body that cannot be read here is refused too: the check
    // would otherwise pass it unseen. The SDK and viem send text bodies, so nothing they send is refused this way.
    const text = textOf(init?.body);
    const carried = `${url}\n${text ?? ''}`.toLowerCase();
    const unreadable = neverName.length > 0 && text === undefined;
    if (unreadable || neverName.some((account) => carried.includes(account))) {
      const error = unreadable ? new NamedAccountError(kind, 'its body cannot be checked for the account that made the deposit') : new NamedAccountError(kind);
      recorder.add({
        kind,
        route: 'blocked',
        side,
        method,
        origin: parsed.origin,
        path: parsed.pathname,
        rpcMethods,
        startedAt,
        durationMs: 0,
        status: 0,
        ok: false,
        bytesOut: 0,
        bytesIn: 0,
        error: error.message,
      });
      throw error;
    }
    const attempts = 1 + (isRepeatable(kind) ? Math.max(0, options.retries ?? 0) : 0);
    for (let attempt = 1; ; attempt++) {
      const attemptStartedAt = attempt === 1 ? startedAt : recorder.time();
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
          startedAt: attemptStartedAt,
          durationMs: recorder.time() - attemptStartedAt,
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
          startedAt: attemptStartedAt,
          durationMs: recorder.time() - attemptStartedAt,
          status: 0,
          ok: false,
          bytesOut: byteLength(init?.body),
          bytesIn: 0,
          error: error instanceof Error ? error.message : String(error),
        });
        if (attempt >= attempts) throw error;
      }
    }
  };
}
