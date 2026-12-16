/**
 * The wallet at rest: keys, deposit and payments sealed under a passphrase the person chooses. The same
 * sealed record is the backup file, so a backup opens with the passphrase alone, in any browser.
 *
 * PBKDF2-SHA-256 stretches the passphrase into an AES-256-GCM key, with the browser's own Web Crypto. The
 * key is derived once per unlock and cannot be exported; every save uses a fresh 96-bit nonce.
 */

/** OWASP's 2023 floor for PBKDF2-HMAC-SHA-256. */
export const ITERATIONS = 600_000;

/** The shortest passphrase the page accepts. */
export const MIN_PASSPHRASE = 8;

const VERSION = 1;
/** Bound into every seal, so a record of another format or app cannot be opened as this one. */
const AAD = new TextEncoder().encode(`amnesia.wallet.sealed.v${VERSION}`);

/** A sealed wallet, as stored in this browser and as the backup file. */
export interface Sealed {
  v: typeof VERSION;
  kdf: { name: 'PBKDF2'; hash: 'SHA-256'; iterations: number; salt: string };
  cipher: 'AES-GCM';
  iv: string;
  data: string;
}

/** A passphrase-derived key, held in memory while the wallet is open. */
export interface VaultKey {
  key: CryptoKey;
  salt: string;
  iterations: number;
}

/** Thrown when a passphrase does not open a sealed wallet, or the record was changed. */
export class WrongPassphrase extends Error {
  constructor() {
    super('This passphrase does not open the wallet.');
    this.name = 'WrongPassphrase';
  }
}

function toBase64(bytes: Uint8Array): string {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

const fromBase64 = (text: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

async function deriveKey(passphrase: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/**
 * Derives a new key from a passphrase, with a fresh random salt.
 *
 * @throws {Error} When the passphrase is shorter than {@link MIN_PASSPHRASE}.
 */
export async function newVaultKey(passphrase: string, iterations = ITERATIONS): Promise<VaultKey> {
  if (passphrase.length < MIN_PASSPHRASE) throw new Error(`Choose a passphrase of at least ${MIN_PASSPHRASE} characters.`);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { key: await deriveKey(passphrase, salt, iterations), salt: toBase64(salt), iterations };
}

/** Seals a JSON value under an open key. */
export async function seal(value: unknown, vault: VaultKey): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(value));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: AAD }, vault.key, plain));
  return {
    v: VERSION,
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: vault.iterations, salt: vault.salt },
    cipher: 'AES-GCM',
    iv: toBase64(iv),
    data: toBase64(data),
  };
}

/**
 * Checks the shape of a sealed record read from storage or from a backup file.
 *
 * @throws {Error} When the text is not a sealed Amnesia wallet.
 */
export function parseSealed(text: string): Sealed {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    raw = undefined;
  }
  const r = raw as Partial<Sealed> | undefined;
  const ok =
    r?.v === VERSION &&
    r.cipher === 'AES-GCM' &&
    r.kdf?.name === 'PBKDF2' &&
    r.kdf.hash === 'SHA-256' &&
    Number.isInteger(r.kdf.iterations) &&
    r.kdf.iterations >= 1 &&
    typeof r.kdf.salt === 'string' &&
    typeof r.iv === 'string' &&
    typeof r.data === 'string';
  if (!ok) throw new Error('This is not an Amnesia wallet backup.');
  return r as Sealed;
}

/**
 * Opens a sealed record with a passphrase, and returns the value with the key, so later saves reuse it.
 *
 * @throws {WrongPassphrase} When the passphrase is wrong or the record was changed.
 */
export async function unseal<T>(sealed: Sealed, passphrase: string): Promise<{ value: T; vault: VaultKey }> {
  const key = await deriveKey(passphrase, fromBase64(sealed.kdf.salt), sealed.kdf.iterations);
  let plain: ArrayBuffer;
  try {
    plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(sealed.iv), additionalData: AAD }, key, fromBase64(sealed.data));
  } catch {
    throw new WrongPassphrase();
  }
  return {
    value: JSON.parse(new TextDecoder().decode(plain)) as T,
    vault: { key, salt: sealed.kdf.salt, iterations: sealed.kdf.iterations },
  };
}
