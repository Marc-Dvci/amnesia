import { describe, expect, it } from 'vitest';

import { readRefusal } from '../src/price-check.js';

describe('readRefusal', () => {
  it.each([
    ['transaction gas price below minimum: gas tip cap 50000000, minimum needed 100000000', 'price refused'],
    ['transaction underpriced', 'price refused'],
    ['insufficient funds for gas * price + value: balance 0, tx cost 2100000000000', 'takes it'],
    ['txpool is full', 'busy'],
    [undefined, 'no answer'],
  ])('reads %s', (message, answer) => {
    expect(readRefusal(message)).toBe(answer);
  });
});
