import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

import services from '../../../deploy/deployments/bsc-testnet.services.json' with { type: 'json' };

/** The services a payment uses. The page must never reach them itself. */
const SERVICES = [services.rpcUrl, services.aspUrl, services.relayerUrl];

test('the first screen loads only from its own origin', async ({ page, baseURL }) => {
  const origins = new Set<string>();
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.protocol === 'http:' || url.protocol === 'https:') origins.add(url.origin);
  });
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  expect([...origins]).toEqual([new URL(baseURL!).origin]);
});

test('the first screen shows three recorded payments and the bypass check', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('The chain forgets who paid');
  for (const verdict of ['Linked.', 'Still linked.', 'Nothing to join.']) await expect(page.getByText(verdict, { exact: true })).toBeVisible();
  // One click starts: the page has suggested a passphrase.
  await expect(page.getByRole('button', { name: 'Receive the payment' })).toBeEnabled();
  // The keys are sealed under a passphrase before anything is saved: no passphrase, no start.
  await page.getByRole('button', { name: 'Choose my own' }).click();
  await expect(page.getByRole('button', { name: 'Receive the payment' })).toBeDisabled();
  await page.getByLabel('Choose a passphrase').fill('a passphrase for the test');
  await expect(page.getByRole('button', { name: 'Receive the payment' })).toBeEnabled();
  await expect(page.getByRole('link', { name: 'Routing report' })).toBeVisible();
  await expect(page.getByText('Restore from a backup')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Can anything go around the tunnel?' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Try to go around the tunnel' })).toBeEnabled();
});

test('the first screen has no WCAG 2.1 A or AA violations', async ({ page }) => {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
});

test('scripts on the page cannot reach the RPC, the ASP or the relayer', async ({ page }) => {
  const failed: string[] = [];
  page.on('requestfailed', (request) => failed.push(`${new URL(request.url()).origin} ${request.failure()?.errorText ?? ''}`));
  const sent: string[] = [];
  page.on('response', (response) => sent.push(response.url()));
  await page.goto('/');
  const results = await page.evaluate(async (targets) => {
    const out: Record<string, string>[] = [];
    for (const target of targets) {
      const row: Record<string, string> = { target };
      row.fetch = await fetch(target, { method: 'POST', body: '{}' }).then(
        () => 'sent',
        (error: Error) => error.name,
      );
      try {
        new XMLHttpRequest().open('POST', target);
        row.xhr = 'opened';
      } catch (error) {
        row.xhr = (error as Error).name;
      }
      try {
        new WebSocket(target.replace(/^http/, 'ws')).close();
        row.websocket = 'opened';
      } catch (error) {
        row.websocket = (error as Error).name;
      }
      try {
        new EventSource(target).close();
        row.eventsource = 'opened';
      } catch (error) {
        row.eventsource = (error as Error).name;
      }
      row.beacon = navigator.sendBeacon(target, '{}') ? 'queued' : 'refused';
      row.image = await new Promise<string>((resolve) => {
        const onViolation = (event: SecurityPolicyViolationEvent): void => {
          if (event.blockedURI.startsWith(new URL(target).origin)) resolve(`csp ${event.effectiveDirective}`);
        };
        document.addEventListener('securitypolicyviolation', onViolation, { once: true });
        const img = document.createElement('img');
        img.src = `${target}?probe=1`;
        setTimeout(() => resolve('no violation'), 2_000);
      });
      out.push(row);
    }
    return out;
  }, SERVICES);
  for (const row of results) {
    expect(row).toEqual({
      target: row.target,
      fetch: 'BypassBlockedError',
      xhr: 'BypassBlockedError',
      websocket: 'BypassBlockedError',
      eventsource: 'BypassBlockedError',
      beacon: 'refused',
      image: 'csp img-src',
    });
  }
  expect(sent.filter((url) => SERVICES.some((s) => url.startsWith(new URL(s).origin)))).toEqual([]);
});

test('scripts on the page cannot open a WebRTC peer connection', async ({ page }) => {
  await page.goto('/');
  const outcome = await page.evaluate(() => {
    try {
      new RTCPeerConnection().close();
      return 'created';
    } catch (error) {
      return (error as Error).name;
    }
  });
  expect(outcome).toBe('BypassBlockedError');
});

test('every response carries the security headers', async ({ page }) => {
  const response = await page.goto('/');
  const headers = response!.headers();
  expect(headers['content-security-policy']).toContain("connect-src 'self'");
  expect(headers['referrer-policy']).toBe('no-referrer');
  expect(headers['x-robots-tag']).toContain('noindex');
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('the page still says what the wallet does and what was measured', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('The chain forgets who paid');
    await expect(page.getByRole('heading', { name: 'What it does' })).toBeVisible();
    await expect(page.locator('.about')).toContainText('0 of 6 through it');
    await expect(page.getByRole('link', { name: 'Routing report' })).toBeVisible();
  });
});
