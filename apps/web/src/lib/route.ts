/** What the page says when four new tunnels in a row came out of the other end's exit. */
export const SAME_EXIT = 'This tunnel came out of the same Nym exit as your other end, four times in a row. Press the button again in a minute.';

/** What the page says when a mixnet route stops answering. */
export const ROUTE_DROPPED = 'The mixnet route stopped answering. Press the button again: Amnesia opens a new tunnel for this step.';

/** What the page says when the route stops answering while a payment is on its way: it may have left already. */
export const PAY_DROPPED =
  'The mixnet route stopped answering while your payment was on its way. Open the paying end again: what is left in the pool shows whether it was sent.';

/** What the page says when the payment went through and the route stopped answering right after. */
export const PAID_UNREAD = "Your payment went through. The mixnet route stopped answering before the services' own log came back.";

/** What the page says when a quote was left standing too long and has just been asked for again. */
export const NEW_PRICE = 'The relayer holds a price for two minutes, so this is a new one. Press Pay to send it.';

/**
 * Whether an error comes from the tunnel rather than from a service: a Nym exit that went silent, a
 * request that never came back, a connection closed halfway.
 */
export function isRouteFailure(cause: unknown): boolean {
  const message = cause instanceof Error ? cause.message : String(cause);
  if (message === SAME_EXIT) return false;
  return /timed out|tunnel|ExitSilent|connection closed|hyper error|Failed to fetch|NetworkError/i.test(message);
}
