/** Public directory of Nym nodes. */
export const NYM_DIRECTORY = 'https://validator.nymtech.net/api/v1/nym-nodes/described';

interface DescribedNode {
  description?: {
    host_information?: { ip_address?: string[] };
    declared_role?: { exit_ipr?: boolean; exit_nr?: boolean };
  };
}

/**
 * Extracts the IP addresses of nodes that act as mixnet exits.
 *
 * @param body - Response of the Nym directory.
 */
export function exitAddresses(body: unknown): Set<string> {
  const nodes = (body as { data?: DescribedNode[] }).data ?? [];
  const out = new Set<string>();
  for (const node of nodes) {
    const role = node.description?.declared_role;
    if (!role?.exit_ipr && !role?.exit_nr) continue;
    for (const ip of node.description?.host_information?.ip_address ?? []) out.add(ip);
  }
  return out;
}

/**
 * Keeps the set of Nym exit addresses fresh, so the gateway can say whether a request came out of the
 * mixnet. Refreshes at most every `ttlMs`.
 */
export class NymExits {
  private addresses = new Set<string>();
  private fetchedAt = 0;
  private refreshing: Promise<void> | undefined;

  constructor(
    private readonly fetchFn: typeof fetch = fetch,
    private readonly ttlMs = 30 * 60_000,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** Number of known exit addresses. */
  get size(): number {
    return this.addresses.size;
  }

  /** True when `ip` belongs to a Nym exit node. */
  has(ip: string): boolean {
    if (this.now() - this.fetchedAt > this.ttlMs) void this.refresh();
    return this.addresses.has(ip);
  }

  /** Reloads the directory; a failed reload keeps the previous set. */
  refresh(): Promise<void> {
    this.refreshing ??= (async () => {
      try {
        const response = await this.fetchFn(NYM_DIRECTORY);
        if (response.ok) {
          const next = exitAddresses(await response.json());
          if (next.size > 0) this.addresses = next;
        }
      } catch {
        // keep the previous set
      } finally {
        this.fetchedAt = this.now();
        this.refreshing = undefined;
      }
    })();
    return this.refreshing;
  }
}
