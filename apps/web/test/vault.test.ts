import { describe, expect, it } from 'vitest';

import { MIN_PASSPHRASE, WrongPassphrase, newVaultKey, parseSealed, seal, unseal } from '../src/lib/vault';

// Fewer rounds than the page's 600,000, so the tests run fast; the format is the same.
const ROUNDS = 1_000;
const wallet = { keys: { walletPrivateKey: `0x${'11'.repeat(32)}` }, paid: true, payments: [{ txHash: '0xab' }] };

describe('vault', () => {
  it('opens what it sealed with the same passphrase, and keeps the key for the next save', async () => {
    const key = await newVaultKey('correct horse', ROUNDS);
    const sealed = await seal(wallet, key);
    const { value, vault } = await unseal<typeof wallet>(sealed, 'correct horse');
    expect(value).toEqual(wallet);
    expect(vault).toMatchObject({ salt: key.salt, iterations: ROUNDS });
    expect(await unseal(await seal({ more: 1 }, vault), 'correct horse')).toMatchObject({ value: { more: 1 } });
  });

  it('keeps no key, address or payment in the clear', async () => {
    const text = JSON.stringify(await seal(wallet, await newVaultKey('correct horse', ROUNDS)));
    expect(text).not.toContain('1111');
    expect(text).not.toContain('paid');
    expect(text).not.toContain('0xab');
  });

  it('uses a fresh nonce for every save', async () => {
    const key = await newVaultKey('correct horse', ROUNDS);
    const [a, b] = await Promise.all([seal(wallet, key), seal(wallet, key)]);
    expect(a.iv).not.toBe(b.iv);
    expect(a.data).not.toBe(b.data);
  });

  it('refuses a wrong passphrase', async () => {
    const sealed = await seal(wallet, await newVaultKey('correct horse', ROUNDS));
    await expect(unseal(sealed, 'wrong horse')).rejects.toBeInstanceOf(WrongPassphrase);
  });

  it('refuses a record changed after sealing', async () => {
    const sealed = await seal(wallet, await newVaultKey('correct horse', ROUNDS));
    const bytes = Uint8Array.from(atob(sealed.data), (c) => c.charCodeAt(0));
    bytes[0] = bytes[0]! ^ 1;
    const changed = { ...sealed, data: btoa(String.fromCharCode(...bytes)) };
    await expect(unseal(changed, 'correct horse')).rejects.toBeInstanceOf(WrongPassphrase);
  });

  it(`refuses a passphrase shorter than ${MIN_PASSPHRASE} characters`, async () => {
    await expect(newVaultKey('short', ROUNDS)).rejects.toThrow(`at least ${MIN_PASSPHRASE} characters`);
  });

  it('reads a sealed record back from its text, and refuses anything else', async () => {
    const sealed = await seal(wallet, await newVaultKey('correct horse', ROUNDS));
    expect(parseSealed(JSON.stringify(sealed))).toEqual(sealed);
    for (const text of ['', 'null', '{"v":1}', JSON.stringify({ ...sealed, v: 2 }), JSON.stringify({ ...sealed, kdf: { ...sealed.kdf, iterations: 0 } })]) {
      expect(() => parseSealed(text)).toThrow('not an Amnesia wallet backup');
    }
  });

  it('seals a large wallet', async () => {
    const big = { seen: Array.from({ length: 5_000 }, (_, i) => ({ t: i, path: '/rpc', source: 'src-abcdef' })) };
    const key = await newVaultKey('correct horse', ROUNDS);
    expect((await unseal(await seal(big, key), 'correct horse')).value).toEqual(big);
  });
});
