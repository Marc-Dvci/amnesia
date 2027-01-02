import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { FlowRecord } from '@amnesia/mixnet';
import { expect, test, type Locator, type Page } from '@playwright/test';

/** Pays this account inside the pool when set (a private transfer); otherwise a fresh address outside it. */
const PAY_TO = process.env.PAY_TO;

/** When set, the run registers a test agent and pays it by its number, at a one-time address. */
const AGENT = process.env.AGENT === '1';

/** When set, the run takes the deposit back to the account that made it (a ragequit) instead of paying. */
const EXIT = process.env.EXIT === '1';

/** Seals the run's keys in the browser. The run's wallet holds test money only. */
const PASSPHRASE = 'amnesia live run';

/** When set, a 2x screenshot of the page every second goes here, named by milliseconds since the start. */
const SHOTS_DIR = process.env.SHOTS_DIR;

/** Where the run is saved: the routing report reads it. */
const OUT = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'results',
  'browser',
  EXIT ? 'live-exit.json' : AGENT ? 'live-agent.json' : PAY_TO ? 'live-transfer.json' : 'live-payment.json',
);

interface Contact {
  how: 'http' | 'websocket';
  host: string;
  count: number;
}

/** What one end of the payment sent, by the wallet's own record: one line per kind of request and route. */
interface Sent {
  end: 'deposit' | 'payment' | 'agent';
  kind: FlowRecord['kind'];
  route: FlowRecord['route'];
  requests: number;
  /** Calls inside them: an RPC request can carry several, and the services log each one. */
  calls: number;
  failed: number;
}

const END_OF = { deposit: 'deposit', withdraw: 'payment', shared: 'agent' } as const;

/** Adds the wallet's records up. */
function addUp(records: readonly FlowRecord[]): Sent[] {
  const out = new Map<string, Sent>();
  for (const { side, kind, route, ok, rpcMethods } of records) {
    const end = END_OF[side];
    const key = `${end} ${kind} ${route}`;
    const line = out.get(key) ?? { end, kind, route, requests: 0, calls: 0, failed: 0 };
    line.requests += 1;
    line.calls += Math.max(1, rpcMethods.length);
    line.failed += ok ? 0 : 1;
    out.set(key, line);
  }
  return [...out.values()].sort((a, b) => a.end.localeCompare(b.end) || a.kind.localeCompare(b.kind));
}

/** Waits until `ready` holds, failing early when the page shows an error. */
async function until(page: Page, ready: () => Promise<boolean>, minutes: number): Promise<void> {
  const deadline = Date.now() + minutes * 60_000;
  while (Date.now() < deadline) {
    const alert = page.getByRole('alert');
    if (await alert.count()) throw new Error(`the page reported: ${await alert.innerText()}`);
    if (await ready()) return;
    await page.waitForTimeout(500);
  }
  throw new Error(`still waiting after ${minutes} min`);
}

const enabled = async (button: Locator): Promise<boolean> => (await button.count()) > 0 && (await button.isEnabled());

test(`${EXIT ? 'one deposit taken back' : 'one private payment'} on the live page, and every host the browser contacted`, async ({
  page,
  context,
  baseURL,
}) => {
  const contacts = new Map<string, Contact>();
  const seen = (how: Contact['how'], url: string): void => {
    const parsed = new URL(url);
    if (!parsed.host) return;
    const key = `${how} ${parsed.host}`;
    const contact = contacts.get(key) ?? { how, host: parsed.host, count: 0 };
    contact.count += 1;
    contacts.set(key, contact);
  };
  const blocked: string[] = [];
  context.on('request', (request) => seen('http', request.url()));
  context.on('requestfailed', (request) => {
    if (request.failure()?.errorText.includes('csp')) blocked.push(new URL(request.url()).host);
  });
  page.on('websocket', (socket) => seen('websocket', socket.url()));

  // The workers report every request they record to the page. This listens beside it and changes nothing.
  await page.addInitScript(() => {
    const records: unknown[] = [];
    Object.assign(window, { amnesiaRecords: records });
    const Native = window.Worker;
    window.Worker = class extends Native {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        this.addEventListener('message', ({ data }: MessageEvent<{ type?: string; record?: unknown }>) => {
          if (data?.type === 'flow') records.push(data.record);
        });
      }
    };
  });

  const startedAt = Date.now();
  let shooting = Boolean(SHOTS_DIR);
  const shots = (async () => {
    if (!SHOTS_DIR) return;
    mkdirSync(SHOTS_DIR, { recursive: true });
    while (shooting) {
      const at = Date.now() - startedAt;
      await page.screenshot({ path: join(SHOTS_DIR, `${String(at).padStart(7, '0')}.png`) }).catch(() => undefined);
      await page.waitForTimeout(Math.max(0, 1_000 - (Date.now() - startedAt - at))).catch(() => undefined);
    }
  })();
  const steps: { step: string; seconds: number }[] = [];
  const mark = (step: string): void => {
    steps.push({ step, seconds: Math.round((Date.now() - startedAt) / 1000) });
  };

  await page.goto('/');
  await page.waitForLoadState('networkidle');
  mark('page loaded');

  await page.getByRole('button', { name: 'Try to go around the tunnel' }).click();
  await until(page, async () => (await page.locator('.probe-table').count()) > 0, 5);
  const probeVerdict = (await page.locator('.probes .verdict').innerText()).trim();
  const probeRows = await page
    .locator('.probe-table tbody tr')
    .evaluateAll((rows) => rows.map((row) => Array.from(row.querySelectorAll('th, td')).map((cell) => cell.textContent?.trim() ?? '')));
  mark('bypass check done');

  await page.getByRole('button', { name: 'Choose my own' }).click();
  await page.getByLabel('Choose a passphrase').fill(PASSPHRASE);
  await page.getByRole('button', { name: 'Receive the payment' }).click();
  await until(page, () => enabled(page.getByRole('button', { name: 'Deposit' })), 5);
  mark('paid by the client');
  await page.getByRole('button', { name: 'Deposit' }).click();
  await until(page, () => enabled(page.getByRole('button', { name: 'Open the paying end' })), 6);
  mark('deposited and approved');
  let agentId: string | undefined;
  let quote: string | undefined;
  let gasTopUp: boolean | undefined;
  let exit: { text: string; tx: string | null } | undefined;
  if (EXIT) {
    await page.getByRole('button', { name: 'Take the deposit back' }).click();
    await until(page, async () => (await page.getByRole('link', { name: 'See the exit' }).count()) > 0, 8);
    mark('deposit taken back');
    const link = page.getByRole('link', { name: 'See the exit' });
    exit = { text: (await link.locator('xpath=..').innerText()).replace(/\s+/g, ' ').trim(), tx: await link.getAttribute('href') };
  } else {
    await page.getByRole('button', { name: 'Open the paying end' }).click();
    await until(page, async () => (await page.getByLabel('To', { exact: true }).count()) > 0, 8);
    mark('paying end open, note found');
    if (AGENT) {
      await page.getByRole('button', { name: 'Make a test agent' }).click();
      await until(page, () => enabled(page.getByRole('button', { name: /^Pay your test agent, \d+$/ })), 4);
      mark('agent registered');
      agentId = await page.getByLabel('To', { exact: true }).inputValue();
    } else if (PAY_TO) await page.getByLabel('To', { exact: true }).fill(PAY_TO);
    else await page.getByRole('button', { name: 'Use a new address' }).click();
    gasTopUp = await page.getByLabel('Add a little BNB so they can spend it').isChecked();
    await page.getByRole('button', { name: 'Review' }).click();
    await until(page, () => enabled(page.getByRole('button', { name: 'Pay', exact: true })), 4);
    mark('quote received');
    if (PAY_TO) await expect(page.locator('.quote')).toContainText('stays inside the pool');
    if (AGENT) await expect(page.locator('.quote')).toContainText('an address made for this payment');
    quote = (await page.locator('.quote').innerText()).replace(/\s+/g, ' ').trim();
    await page.getByRole('button', { name: 'Pay', exact: true }).click();
    await until(page, async () => (await page.locator('.payments li').count()) > 0 && !(await page.locator('.status').innerText()).trim(), 5);
    mark('recipient paid');
    if (AGENT) await expect(page.locator('.payments li')).toContainText('The agent found 300 tUSDT there');
  }

  const quoteKind = EXIT ? 'exit' : AGENT ? 'one-time' : PAY_TO ? 'pool' : 'address';
  await page.waitForTimeout(SHOTS_DIR ? 4_000 : 0);
  shooting = false;
  await shots;
  if (SHOTS_DIR) {
    await page.screenshot({ path: join(SHOTS_DIR, 'final-full.png'), fullPage: true });
    writeFileSync(join(SHOTS_DIR, 'marks.json'), `${JSON.stringify(steps, null, 2)}\n`);
  }
  const verdict = (await page.locator('.network .verdict').first().innerText()).trim();
  const payments = await page.locator('.payments li').allInnerTexts();
  const paymentTx = (
    await page
      .getByRole('link', { name: 'See the payment' })
      .last()
      .getAttribute('href')
      .catch(() => null)
  )
    ?.split('/')
    .at(-1);
  // The tags the services gave the addresses they saw, as the page shows them: deposit, then payment.
  const sources = (await page.locator('.end-source').allInnerTexts()).map((text) => /came from ([0-9a-f]+)/.exec(text)?.[1]);
  const records = await page.evaluate(() => (window as unknown as { amnesiaRecords: FlowRecord[] }).amnesiaRecords);
  const result = {
    url: baseURL,
    at: new Date(startedAt).toISOString(),
    seconds: Math.round((Date.now() - startedAt) / 1000),
    paid: quoteKind,
    agentId,
    gasTopUp,
    quote,
    exit,
    steps,
    verdict,
    payments,
    paymentTx,
    sources: { deposit: sources[0], payment: sources[1] },
    sent: addUp(records),
    probes: { verdict: probeVerdict, rows: probeRows },
    contacts: [...contacts.values()].sort((a, b) => a.how.localeCompare(b.how) || a.host.localeCompare(b.host)),
    blockedByPolicy: [...new Set(blocked)],
  };
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, `${JSON.stringify(result, null, 2)}\n`);

  expect(records.length).toBeGreaterThan(0);
  expect(records.filter((r) => r.route === 'clearnet')).toEqual([]);
  expect(probeVerdict).toMatch(/^(\d+) of \1 refused/);
  const pageHost = new URL(baseURL!).host;
  const httpHosts = result.contacts.filter((c) => c.how === 'http').map((c) => c.host);
  expect(httpHosts.filter((h) => h !== pageHost && h !== 'validator.nymtech.net' && !blocked.includes(h))).toEqual([]);
});
