import { describe, expect, it } from 'vitest';

import { dollars, parseDollars, short, txUrl } from '../src/lib/format';

describe('dollars', () => {
  it.each([
    [10n ** 18n * 1200n, '1,200'],
    [84n * 10n ** 15n, '0.08'],
    [0n, '0'],
  ])('shows %s base units as %s', (value, text) => {
    expect(dollars(value)).toBe(text);
  });

  it('reads a hex amount the same as a bigint', () => {
    expect(dollars(`0x${(300n * 10n ** 18n).toString(16)}`)).toBe('300');
  });
});

describe('parseDollars', () => {
  it.each([
    ['300', 300n * 10n ** 18n],
    ['1,200', 1200n * 10n ** 18n],
    [' 0.5 ', 5n * 10n ** 17n],
  ])('turns "%s" into base units', (text, value) => {
    expect(BigInt(parseDollars(text)!)).toBe(value);
  });

  it.each(['', '0', '0.000', '-5', '1e3', 'abc', '1.2.3', `1.${'1'.repeat(19)}`])('refuses "%s"', (text) => {
    expect(parseDollars(text)).toBeUndefined();
  });
});

describe('short and txUrl', () => {
  it('keeps the start and the end of a hash', () => {
    expect(short('0xdb6752330750f2e62d76d22dc3ccd647c3b9c10766d274a0c214c569e394266b')).toBe('0xdb67…266b');
  });

  it('points at BscScan on testnet', () => {
    expect(txUrl('0xabc')).toBe('https://testnet.bscscan.com/tx/0xabc');
  });
});
