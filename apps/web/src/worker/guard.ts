/// <reference lib="webworker" />
/**
 * The worker's network guard. The worker's entry imports this module before anything else, so the guard is
 * in place before the SDK, viem or any other dependency is evaluated.
 *
 * The rule is {@link workerAllows}: while a tunnel is being set up, this origin and Nym's own hosts; at any other
 * time, this origin only (the circuit files). The worker's Content-Security-Policy is the second layer.
 */
import { installNetworkGuard } from '@amnesia/mixnet/guard';

import { workerAllows } from '../lib/worker-allow';

const scope = self as unknown as DedicatedWorkerGlobalScope;
let settingUp = false;

installNetworkGuard({
  allow: (url) => workerAllows(url, scope.location.origin, settingUp),
  target: scope as unknown as typeof globalThis,
});

/** Opens (`true`) or closes (`false`) the window in which Nym's hosts are reachable. */
export function setTunnelSetup(on: boolean): void {
  settingUp = on;
}
