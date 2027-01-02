/** Where a reader goes next. Plain links: the page itself contacts none of them. */
export const LINKS: readonly { label: string; href: string }[] = [
  { label: 'Routing report', href: 'https://github.com/Marc-Dvci/amnesia/blob/main/docs/ROUTING_REPORT.md' },
  { label: 'Code', href: 'https://github.com/Marc-Dvci/amnesia' },
];

/** An agent's record in BNB Chain's registry, on BscScan. */
export const agentUrl = (registry: string, agentId: string): string => `https://testnet.bscscan.com/token/${registry}?a=${agentId}`;
