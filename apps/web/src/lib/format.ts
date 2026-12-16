import { formatUnits, parseUnits, toHex, type Hex } from 'viem';

/** Base units to a short dollar figure: `1,200`, `0.08`. */
export function dollars(value: Hex | bigint): string {
  return Number(formatUnits(BigInt(value), 18)).toLocaleString('en-US', { maximumFractionDigits: 2 });
}

/**
 * A typed amount to base units.
 *
 * @returns The amount, or undefined when the text is not a positive number of dollars.
 */
export function parseDollars(text: string): Hex | undefined {
  const clean = text.replace(/[,\s]/g, '');
  if (!/^\d+(\.\d{1,18})?$/.test(clean)) return undefined;
  const value = parseUnits(clean, 18);
  return value > 0n ? toHex(value) : undefined;
}

/** `0x1234…abcd` */
export const short = (hash: string): string => `${hash.slice(0, 6)}…${hash.slice(-4)}`;

/** The transaction on BscScan. */
export const txUrl = (hash: string): string => `https://testnet.bscscan.com/tx/${hash}`;
