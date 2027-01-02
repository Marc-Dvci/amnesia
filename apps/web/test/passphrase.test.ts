import { english } from 'viem/accounts';
import { describe, expect, it } from 'vitest';

import { suggestPassphrase } from '../src/lib/passphrase';
import { MIN_PASSPHRASE } from '../src/lib/vault';

describe('suggestPassphrase', () => {
  it('draws five words of the list', () => {
    const words = suggestPassphrase().split('-');
    expect(words).toHaveLength(5);
    expect(words.every((w) => english.includes(w))).toBe(true);
  });

  it('gives every word the same chance: the draws are a whole number of lists', () => {
    expect(65_536 % english.length).toBe(0);
    expect(suggestPassphrase(() => Uint16Array.of(0, 2_047, 2_048, 65_535, 1))).toBe([0, 2_047, 0, 2_047, 1].map((i) => english[i]).join('-'));
  });

  it('is always long enough to be accepted', () => {
    const shortest = Math.min(...english.map((w) => w.length));
    expect(shortest * 5 + 4).toBeGreaterThanOrEqual(MIN_PASSPHRASE);
  });

  it('is another one each time', () => {
    expect(new Set(Array.from({ length: 50 }, () => suggestPassphrase())).size).toBe(50);
  });
});
