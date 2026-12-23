import { describe, expect, it } from 'vitest';

import { NEW_PRICE, PAID_UNREAD, PAY_DROPPED, SAME_EXIT, isRouteFailure } from '../src/lib/route';

describe('isRouteFailure', () => {
  it.each([
    'operation timed out',
    'request timed out after 120000 ms',
    'the new tunnel timed out after 15000 ms',
    'The route timed out: nothing came back for 18 s',
    'tunnel error: tunnel not ready: Failed { reason: ExitSilent }',
    'hyper error: connection closed before message completed',
    'Failed to fetch',
  ])('reads "%s" as a dropped route', (message) => {
    expect(isRouteFailure(new Error(message))).toBe(true);
  });

  it.each([SAME_EXIT, NEW_PRICE, PAY_DROPPED, PAID_UNREAD])("never takes the page's own words for a dropped route: %s", (message) => {
    expect(isRouteFailure(new Error(message))).toBe(false);
  });

  it('never tells someone to pay again when the first payment may have left', () => {
    expect(PAY_DROPPED).not.toMatch(/press|again: Amnesia/i);
    expect(PAY_DROPPED).toContain('shows whether it was sent');
  });

  it.each(['RelayerRejected: HTTP 400: Bad Request', 'no single deposit covers this amount', 'faucet refused: HTTP 429'])(
    'leaves a service answer alone: "%s"',
    (message) => {
      expect(isRouteFailure(new Error(message))).toBe(false);
    },
  );
});
