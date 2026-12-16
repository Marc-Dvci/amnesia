import type { FetchFn } from '@amnesia/mixnet';

const CACHE = 'amnesia-circuits-v1';

/**
 * Serves circuit files from the browser's cache, filled from the app's own host.
 *
 * Proof files are the same for everyone and weigh 56 MB, so they ship with the app. Every one is fetched
 * before the first payment starts: the host never sees which circuit a payment uses, or when.
 */
export async function readCircuit(url: string, hostFetch: FetchFn): Promise<Response> {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(url);
  if (hit) return hit;
  const response = await hostFetch(url);
  if (response.ok) await cache.put(url, response.clone());
  return response;
}

/** Fetches every circuit file into the cache, in a fixed order. */
export async function prefetchCircuits(urls: readonly string[], hostFetch: FetchFn): Promise<void> {
  for (const url of urls) await readCircuit(url, hostFetch);
}
