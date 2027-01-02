import type { Role } from './protocol';

/**
 * Whether a new tunnel came out at an address another one already uses.
 *
 * Two tunnels through one exit would give the services a single address to join them by, so the page closes the new
 * one and opens another.
 *
 * @param tunnel - The tunnel just opened. Its own earlier exit does not count: it may come out there again.
 * @param tag - The services' tag for the address it came out at.
 * @param known - The tag each tunnel of this payment came out at, as far as it is known.
 * @returns The tunnel already using that exit, or undefined when the exit is free.
 */
export function sharesExitWith(tunnel: Role, tag: string, known: Partial<Record<Role, string>>): Role | undefined {
  return (Object.keys(known) as Role[]).find((other) => other !== tunnel && known[other] === tag);
}
