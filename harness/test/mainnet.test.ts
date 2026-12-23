import { describe, expect, it } from 'vitest';

import { crowdAfter, hoursUntilFollowed, readDeposits, type PoolDeposit } from '../src/mainnet.js';

const HOUR = 3_600_000;
const START = Date.parse('2026-12-01T00:00:00Z');
const at = (hours: number, asset = 'bnb'): PoolDeposit => ({ at: START + hours * HOUR, asset });

describe('crowdAfter', () => {
  const pool = [at(0), at(0.5, 'usd'), at(2), at(3, 'usd'), at(50)];

  it('counts the deposits that came in the wait after each one, in any asset and in the same one', () => {
    // Within three hours: 3 follow the first (the one at exactly three hours included), 2 the second, 1, 0 and 0.
    expect(crowdAfter(pool, 3, START + 100 * HOUR)).toEqual({ hours: 3, measured: 5, median: 1, medianSameAsset: 0, alone: 0.4 });
  });

  it('leaves out deposits whose wait has not passed yet', () => {
    expect(crowdAfter(pool, 3, START + 52 * HOUR).measured).toBe(4);
    expect(crowdAfter(pool, 3, START + 53 * HOUR).measured).toBe(5);
  });

  it('measures nothing on an empty pool', () => {
    expect(crowdAfter([], 24, START)).toEqual({ hours: 24, measured: 0, median: 0, medianSameAsset: 0, alone: 0 });
  });
});

describe('hoursUntilFollowed', () => {
  it('times the nth later deposit in the same asset, at the median', () => {
    // First followers in bnb: 2 h, 48 h, never. In usd: 2.5 h, never. The median of the five is 48 h.
    expect(hoursUntilFollowed([at(50), at(0), at(0.5, 'usd'), at(2), at(3, 'usd')], 1)).toBe(48);
  });

  it('is endless when most deposits were never followed by that many', () => {
    expect(hoursUntilFollowed([at(0), at(1), at(2)], 2)).toBe(Infinity);
  });
});

describe('readDeposits', () => {
  it('keeps the time and the asset of each deposit, oldest first, and no address', async () => {
    const asked: string[] = [];
    const answer = {
      snapshotBlockNumber: '42',
      deposits: [
        { blockTimestamp: '2026-12-02T00:00:00.000Z', asset: '0xAB', depositAddress: '0xsomebody' },
        { blockTimestamp: '2026-12-01T00:00:00.000Z', asset: '0xCD', depositAddress: '0xsomebody' },
      ],
    };
    const fetchFn = (url: string | URL | Request): Promise<Response> => {
      asked.push(String(url));
      return Promise.resolve(Response.json(answer));
    };
    const deployment = { chainId: 56, entrypointAddress: '0xentry' } as never;
    const read = await readDeposits(deployment, { aspUrl: 'https://asp.test' } as never, fetchFn);
    expect(asked).toEqual(['https://asp.test/56/public/event-snapshot/payload?entrypoint=0xentry']);
    expect(read).toEqual({
      snapshotBlock: '42',
      deposits: [
        { at: START, asset: '0xcd' },
        { at: START + 24 * HOUR, asset: '0xab' },
      ],
    });
  });
});
