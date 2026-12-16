/** Child process for one end of a two-tunnel payment: its own JavaScript realm, so its own mixnet tunnel. */
import { serveEnd } from './session.js';

process.once('message', (request) => {
  void serveEnd(request as Parameters<typeof serveEnd>[0], (message) => process.send?.(message));
});
