import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test, type Locator, type Page } from '@playwright/test';

/** Pays this account inside the pool when set (a private transfer); otherwise a fresh address outside it. */
const PAY_TO = process.env.PAY_TO;

/** Where the run is saved: the routing report reads it. */
const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'results', 'browser', PAY_TO ? 'live-transfer.json' : 'live-payment.json');

interface Contact {
  how: 'http' | 'websocket';
  host: string;
  count: number;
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

test('one private payment on the live page, and every host the browser contacted', async ({ page, context, baseURL }) => {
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

  const startedAt = Date.now();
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

  await page.getByRole('button', { name: 'Receive the payment' }).click();
  await until(page, () => enabled(page.getByRole('button', { name: 'Deposit' })), 5);
  mark('paid by the client');
  await page.getByRole('button', { name: 'Deposit' }).click();
  await until(page, () => enabled(page.getByRole('button', { name: 'Open the paying end' })), 6);
  mark('deposited and approved');
  await page.getByRole('button', { name: 'Open the paying end' }).click();
  await until(page, async () => (await page.getByLabel('To', { exact: true }).count()) > 0, 8);
  mark('paying end open, note found');
  if (PAY_TO) await page.getByLabel('To', { exact: true }).fill(PAY_TO);
  else await page.getByRole('button', { name: 'Use a new address' }).click();
  await page.getByRole('button', { name: 'Review' }).click();
  await until(page, () => enabled(page.getByRole('button', { name: 'Pay', exact: true })), 4);
  mark('quote received');
  if (PAY_TO) await expect(page.locator('.quote')).toContainText('stays inside the pool');
  await page.getByRole('button', { name: 'Pay', exact: true }).click();
  await until(page, async () => (await page.locator('.payments li').count()) > 0 && !(await page.locator('.status').innerText()).trim(), 5);
  mark('recipient paid');

  const quoteKind = PAY_TO ? 'pool' : 'address';
  const verdict = (await page.locator('.network .verdict').first().innerText()).trim();
  const payments = await page.locator('.payments li').allInnerTexts();
  const result = {
    url: baseURL,
    at: new Date(startedAt).toISOString(),
    seconds: Math.round((Date.now() - startedAt) / 1000),
    paid: quoteKind,
    steps,
    verdict,
    payments,
    probes: { verdict: probeVerdict, rows: probeRows },
    contacts: [...contacts.values()].sort((a, b) => a.how.localeCompare(b.how) || a.host.localeCompare(b.host)),
    blockedByPolicy: [...new Set(blocked)],
  };
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, `${JSON.stringify(result, null, 2)}\n`);

  expect(probeVerdict).toMatch(/^(\d+) of \1 refused/);
  const pageHost = new URL(baseURL!).host;
  const httpHosts = result.contacts.filter((c) => c.how === 'http').map((c) => c.host);
  expect(httpHosts.filter((h) => h !== pageHost && h !== 'validator.nymtech.net' && !blocked.includes(h))).toEqual([]);
});
