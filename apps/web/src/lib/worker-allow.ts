/**
 * What a payment worker may reach without the tunnel.
 *
 * Its own origin (the circuit files), `data:` and `blob:` URLs, which stay in the browser, and, only while its
 * tunnel is being set up, Nym's own hosts and a WebSocket to the entry gateway the Nym directory names.
 */

/** Nym's own hosts, reachable only while a tunnel is being set up: the same list as the worker's CSP. */
export const NYM_SETUP_HOSTS: ReadonlySet<string> = new Set([
  'validator.nymtech.net',
  'nym-frontdoor.vercel.app',
  'nym-frontdoor.global.ssl.fastly.net',
  'rpc.nymtech.net',
]);

/**
 * Whether the worker's guard lets this destination through.
 *
 * @param url - The destination.
 * @param origin - The worker's own origin.
 * @param settingUp - True only while the worker's tunnel is being set up.
 */
export function workerAllows(url: URL, origin: string, settingUp: boolean): boolean {
  if (url.origin === origin || url.protocol === 'data:' || url.protocol === 'blob:') return true;
  return settingUp && (url.protocol === 'wss:' || NYM_SETUP_HOSTS.has(url.hostname));
}
