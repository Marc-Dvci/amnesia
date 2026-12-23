import { describe, expect, it } from 'vitest';

import { SAME_EXIT, isRouteFailure } from '../src/lib/route';

describe('isRouteFailure', () => {
  it.each([
    'operation timed out',
    'request timed out after 120000 ms',
    'the new tunnel timed out after 15000 ms',
    'tunnel error: tunnel not ready: Failed { reason: ExitSilent }',
    'hyper error: connection closed before message completed',
    'Failed to fetch',
  ])('reads "%s" as a dropped route', (message) => {
    expect(isRouteFailure(new Error(message))).toBe(true);
  });

  it('leaves the shared-exit refusal its own message', () => {
    expect(isRouteFailure(new Error(SAME_EXIT))).toBe(false);
  });

  it.each(['RelayerRejected: HTTP 400: Bad Request', 'no single deposit covers this amount', 'faucet refused: HTTP 429'])(
    'leaves a service answer alone: "%s"',
    (message) => {
      expect(isRouteFailure(new Error(message))).toBe(false);
    },
  );
});
