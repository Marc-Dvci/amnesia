import { describe, expect, it } from 'vitest';

import { sharesExitWith } from '../src/lib/exits';
import type { Role } from '../src/lib/protocol';

const roles: Role[] = ['deposit', 'pay', 'agent'];
const pairs = roles.flatMap((a) => roles.filter((b) => b !== a).map((b): [Role, Role] => [a, b]));

describe('sharesExitWith', () => {
  it.each(pairs)('refuses the exit for the %s tunnel when the %s tunnel uses it', (opened, other) => {
    expect(sharesExitWith(opened, 'src-1', { [other]: 'src-1' })).toBe(other);
  });

  it('accepts three different exits', () => {
    expect(sharesExitWith('agent', 'src-3', { deposit: 'src-1', pay: 'src-2' })).toBeUndefined();
  });

  it('lets a tunnel come out where it did before', () => {
    expect(sharesExitWith('pay', 'src-2', { deposit: 'src-1', pay: 'src-2' })).toBeUndefined();
  });

  it('accepts the first tunnel, when no exit is known', () => {
    expect(sharesExitWith('deposit', 'src-1', { pay: undefined })).toBeUndefined();
  });
});
