import { describe, expect, it } from 'vitest';

import { readEchoes } from '../src/echo.js';

describe('readEchoes', () => {
  it('keeps what the echo service said and one round trip per read', async () => {
    let calls = 0;
    const fetch = (): Promise<Response> => {
      calls += 1;
      return Promise.resolve(Response.json({ ip: '203.0.113.9', viaMixnet: true, tag: 'src-1' }));
    };
    const run = await readEchoes({ route: 'mixnet', fetch }, 'https://gw.example/echo', 3);
    expect(calls).toBe(3);
    expect(run).toMatchObject({ route: 'mixnet', ip: '203.0.113.9', viaMixnet: true });
    expect(run.ms).toHaveLength(3);
  });

  it('stops at an error from the echo service', async () => {
    const fetch = (): Promise<Response> => Promise.resolve(new Response('busy', { status: 503 }));
    await expect(readEchoes({ route: 'clearnet', fetch }, 'https://gw.example/echo')).rejects.toThrow('HTTP 503');
  });
});
