import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test } from '@playwright/test';

import services from '../../../deploy/deployments/bsc-testnet.services.json' with { type: 'json' };

/**
 * The control of the bypass check: the same attempts, by the same code, in the same browser, from a page that has
 * neither the wallet's guard nor its security policy. What is refused on the wallet's page has to get out here, or the
 * refusals would prove nothing. It opens no tunnel and costs no test money.
 */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const TARGETS = [services.rpcUrl, services.aspUrl, services.relayerUrl];

interface Probe {
  api: string;
  target: string;
  refused: boolean;
  by: string;
}

test('without the guard and the policy, the same attempts leave the browser', async ({ page, context }) => {
  // The built module as it ships to the wallet: it has no imports, so a page can load it as it is.
  const guard = readFileSync(join(ROOT, 'packages', 'mixnet', 'dist', 'guard.js'), 'utf8');
  const worker = "import { runBypassProbes } from './guard.js'; onmessage = async (e) => postMessage(await runBypassProbes(e.data));";
  const files: Record<string, [string, string]> = {
    '/': ['text/html', '<!doctype html><title>Control</title>'],
    '/guard.js': ['text/javascript', guard],
    '/worker.js': ['text/javascript', worker],
  };
  const server = createServer((request, response) => {
    const [type, body] = files[request.url ?? ''] ?? ['text/plain', ''];
    response.writeHead(files[request.url ?? ''] ? 200 : 404, { 'content-type': type }).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };

  const left = new Map<string, number>();
  const count = (url: string): void => {
    const { host } = new URL(url);
    if (!host.startsWith('127.0.0.1')) left.set(host, (left.get(host) ?? 0) + 1);
  };
  context.on('request', (request) => count(request.url()));
  page.on('websocket', (socket) => count(socket.url()));

  try {
    await page.goto(`http://127.0.0.1:${port}/`);
    const rows = await page.evaluate(async (targets) => {
      const { runBypassProbes } = (await import(`${location.origin}/guard.js`)) as { runBypassProbes: (t: string[]) => Promise<Probe[]> };
      const fromPage = await runBypassProbes(targets);
      const realm = new Worker('/worker.js', { type: 'module' });
      const fromWorker = await new Promise<Probe[]>((resolve, reject) => {
        realm.onmessage = (e: MessageEvent<Probe[]>) => resolve(e.data);
        realm.onerror = (e) => reject(new Error(e.message));
        realm.postMessage(targets);
      });
      return [...fromPage.map((p) => ({ ...p, from: 'page' })), ...fromWorker.map((p) => ({ ...p, from: 'worker' }))];
    }, TARGETS);

    const result = {
      at: new Date().toISOString(),
      total: rows.length,
      refused: rows.filter((r) => r.refused).length,
      left: rows.filter((r) => r.by === 'none').length,
      requests: Object.fromEntries(left),
      rows,
    };
    const out = join(ROOT, 'results', 'browser', 'control.json');
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
    expect(result.refused).toBe(0);
    expect(result.left).toBe(result.total);
  } finally {
    server.close();
  }
});
