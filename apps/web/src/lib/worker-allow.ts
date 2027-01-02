/**
 * What a payment worker may reach without the tunnel.
 *
 * Its own origin (the circuit files), `data:` and `blob:` URLs, which stay in the browser, and, only while its
 * tunnel is being set up, Nym's own hosts and a WebSocket to an entry gateway.
 */

/** Nym's own hosts, reachable only while a tunnel is being set up: the same list as the worker's CSP. */
export const NYM_SETUP_HOSTS: ReadonlySet<string> = new Set([
  'validator.nymtech.net',
  'nym-frontdoor.vercel.app',
  'nym-frontdoor.global.ssl.fastly.net',
  'rpc.nymtech.net',
]);

/**
 * The port on which every Nym entry gateway takes browsers. The directory decides which gateway a tunnel uses, so its
 * host cannot be listed here. The services all answer on 443: even while a tunnel is set up, none can be reached.
 */
export const NYM_GATEWAY_PORT = '9001';

/**
 * Whether the worker's guard lets this destination through.
 *
 * @param url - The destination.
 * @param origin - The worker's own origin.
 * @param settingUp - True only while the worker's tunnel is being set up.
 */
export function workerAllows(url: URL, origin: string, settingUp: boolean): boolean {
  if (url.origin === origin || url.protocol === 'data:' || url.protocol === 'blob:') return true;
  return settingUp && ((url.protocol === 'wss:' && url.port === NYM_GATEWAY_PORT) || NYM_SETUP_HOSTS.has(url.hostname));
}
