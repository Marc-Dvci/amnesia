import { english } from 'viem/accounts';

/** Words in a suggested passphrase: 55 bits, before the 600,000 rounds that stretch it. */
const WORDS = 5;

/**
 * Suggests a passphrase, so that nobody has to invent one to start: five words of the list wallets use for recovery
 * phrases, drawn with the browser's own secure randomness.
 */
export function suggestPassphrase(random: (n: number) => Uint16Array = (n) => crypto.getRandomValues(new Uint16Array(n))): string {
  // The list has 2,048 words and a draw has 65,536 values, a multiple of it: every word is equally likely.
  return Array.from(random(WORDS), (draw) => english[draw % english.length]!).join('-');
}
