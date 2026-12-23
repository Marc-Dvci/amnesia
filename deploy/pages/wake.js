/**
 * Wakes the gateway when someone opens the page, so its services are up before the first tunnel asks for them.
 *
 * The gateway stops when nobody uses it, and takes some seconds to start. The page itself may not call it: that
 * would show the services the visitor's own address, which the wallet exists to hide. So the page's host calls
 * it, from its own servers, with a request that is the same for everybody and carries nothing of the visit, at
 * most once every ten minutes however many people open the page.
 */
export const GATEWAY_HEALTH = 'https://amnesia-gateway-jviijqrfdq-ew.a.run.app/health';
export const WAKE_EVERY_SECONDS = 600;

/** True for the page itself, not for a script, a style or an image. */
export const opensThePage = (request) => request.method === 'GET' && ['/', '/index.html'].includes(new URL(request.url).pathname);

async function wake(cache) {
  // The gateway's address is the cache key: one shared answer, whoever asks.
  if (await cache.match(GATEWAY_HEALTH)) return;
  await cache.put(GATEWAY_HEALTH, new Response('woken', { headers: { 'cache-control': `max-age=${WAKE_EVERY_SECONDS}` } }));
  await fetch(GATEWAY_HEALTH);
}

/** Cloudflare Pages middleware: serves the page at once and wakes the gateway behind it. */
export const onRequest = ({ request, next, waitUntil }) => {
  if (opensThePage(request)) waitUntil(wake(caches.default).catch(() => undefined));
  return next();
};
