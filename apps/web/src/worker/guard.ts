/// <reference lib="webworker" />
/**
 * The worker's network guard. The worker's entry imports this module before anything else, so the guard is
 * in place before the SDK, viem or any other dependency is evaluated.
 *
 * While a tunnel is being set up it lets through this origin and Nym's own hosts; at any other time, this
 * origin only (the circuit files). The worker's Content-Security-Policy is the second layer.
 */
import { installNetworkGuard } from '@amnesia/mixnet/guard';

const scope = self as unknown as DedicatedWorkerGlobalScope;

/** Nym's own hosts, reachable only while a tunnel is being set up: the same list as the worker's CSP. */
export const NYM_SETUP_HOSTS: ReadonlySet<string> = new Set([
  'validator.nymtech.net',
  'nym-frontdoor.vercel.app',
  'nym-frontdoor.global.ssl.fastly.net',
  'rpc.nymtech.net',
]);

let settingUp = false;

installNetworkGuard({
  allow: (url) =>
    url.origin === scope.location.origin ||
    url.protocol === 'data:' ||
    url.protocol === 'blob:' ||
    (settingUp && (url.protocol === 'wss:' || NYM_SETUP_HOSTS.has(url.hostname))),
  target: scope as unknown as typeof globalThis,
});

/** Opens (`true`) or closes (`false`) the window in which Nym's hosts are reachable. */
export function setTunnelSetup(on: boolean): void {
  settingUp = on;
}
