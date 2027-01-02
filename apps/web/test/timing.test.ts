import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { HOLD_FOR, REAL_WAIT, RECORDED_SECONDS, clock, holdLeft, timingNote, timingVerdict } from '../src/lib/timing';

const LIVE = fileURLToPath(new URL('../../../results/browser/live-payment.json', import.meta.url));

describe('RECORDED_SECONDS', () => {
  it('matches the marks of the recorded live run, action by action', () => {
    const { steps } = JSON.parse(readFileSync(LIVE, 'utf8')) as { steps: { step: string; seconds: number }[] };
    const at = (step: string): number => {
      const mark = steps.find((s) => s.step === step);
      if (!mark) throw new Error(`the live run has no mark "${step}"`);
      return mark.seconds;
    };
    expect(RECORDED_SECONDS).toEqual({
      probe: at('bypass check done') - at('page loaded'),
      receive: at('paid by the client') - at('bypass check done'),
      deposit: at('deposited and approved') - at('paid by the client'),
      findNotes: at('paying end open, note found') - at('deposited and approved'),
      review: at('quote received') - at('paying end open, note found'),
      pay: at('recipient paid') - at('quote received'),
    });
  });
});

describe('clock', () => {
  it.each([
    [0, '0:00'],
    [9.7, '0:09'],
    [65, '1:05'],
    [600, '10:00'],
    [-3, '0:00'],
  ])('%s s reads %s', (seconds, text) => {
    expect(clock(seconds)).toBe(text);
  });
});

describe('timingNote', () => {
  const now = Date.UTC(2026, 11, 16, 18, 0);
  const minutesAgo = (m: number) => now - m * 60_000;

  it('says the deposit is still the last one, and how long ago it was made', () => {
    expect(timingNote(0, minutesAgo(2), now)).toBe(
      'Timing: yours is still the last deposit in the pool, made 2 min ago. Anyone can bet a payment now comes from it. Waiting until others deposit makes yours harder to pick out. ' +
        REAL_WAIT,
    );
  });

  it('counts the deposits since, and the set a payment now would leave', () => {
    expect(timingNote(3, minutesAgo(75), now)).toBe(
      'Timing: 3 other deposits since yours, made 1 h 15 min ago. Anyone can bet a payment comes from one of the last deposits before it, so paying now leaves yours among the last 4. Waiting for more makes it harder to pick out.',
    );
    expect(timingNote(1, now - 20_000, now)).toContain('1 other deposit since yours, made under a minute ago');
  });

  it('still warns when the count could not be read', () => {
    expect(timingNote(null, minutesAgo(2), now)).toMatch(/^Timing: anyone can bet/);
    expect(timingNote(undefined, undefined, now)).toMatch(/^Timing: anyone can bet/);
  });
});

describe('timingVerdict', () => {
  it('names the place of the deposit among the last ones before the payment', () => {
    expect(timingVerdict(0, 90_000)).toBe('yours was the last deposit before this payment, 2 min apart.');
    expect(timingVerdict(4, 3 * 3_600_000)).toBe('yours was among the last 5 deposits before this payment, 3 h 00 min apart.');
  });

  it('gives the time alone when the count is unknown', () => {
    expect(timingVerdict(null, 30_000)).toBe('your deposit and this payment are under a minute apart on the chain.');
  });
});

describe('holdLeft', () => {
  const held = (from: number, since: number) => ({ payee: { kind: 'agent' as const, agentId: '1' }, amount: '0x0' as const, gasTopUp: false, from, since });

  it('counts only the deposits that came in after the wait began', () => {
    expect(holdLeft(held(4, 4))).toBe(HOLD_FOR);
    expect(holdLeft(held(4, 4 + HOLD_FOR - 1))).toBe(1);
  });

  it('is over at the last deposit it waited for, and stays over', () => {
    expect(holdLeft(held(0, HOLD_FOR))).toBe(0);
    expect(holdLeft(held(0, HOLD_FOR + 5))).toBe(0);
  });
});

describe('REAL_WAIT', () => {
  it("says what the production pool's saved history shows: three more deposits in the same asset, about two days", () => {
    const path = fileURLToPath(new URL('../../../results/mainnet/mainnet-3.json', import.meta.url));
    const { deposits } = JSON.parse(readFileSync(path, 'utf8')) as { deposits: { at: number; asset: string }[] };
    const waits = deposits
      .map((d, i) => (deposits.slice(i + 1).filter((other) => other.asset === d.asset)[HOLD_FOR - 1]?.at ?? Infinity) - d.at)
      .sort((a, b) => a - b);
    const days = waits[Math.ceil(waits.length / 2) - 1]! / 86_400_000;
    expect(Math.round(days)).toBe(2);
    expect(REAL_WAIT).toContain('three more in the same asset typically take about two days');
  });
});
