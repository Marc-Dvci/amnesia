/** What the page says when a mixnet route stops answering. */
export const ROUTE_DROPPED = 'The mixnet route stopped answering. Press the button again: Amnesia opens a new tunnel for this step.';

/**
 * Whether an error comes from the tunnel rather than from a service: a Nym exit that went silent, a
 * request that never came back, a connection closed halfway.
 */
export function isRouteFailure(cause: unknown): boolean {
  const message = cause instanceof Error ? cause.message : String(cause);
  return /timed out|tunnel|ExitSilent|connection closed|hyper error|Failed to fetch|NetworkError/i.test(message);
}
