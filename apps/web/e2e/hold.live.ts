import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { expect, test, type Page } from '@playwright/test';

/** Makes three deposits from three other accounts, the way other people's wallets would. */
const OTHERS = process.env.OTHERS;
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/** Waits until `ready` holds, failing early when the page shows an error. */
async function until(page: Page, what: string, ready: () => Promise<boolean>, minutes: number): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < minutes * 60_000) {
    const alert = page.getByRole('alert');
    if (await alert.count()) throw new Error(`the page reported: ${await alert.innerText()}`);
    if (await ready()) {
      console.log(`${what}: ${Math.round((Date.now() - started) / 1000)} s`);
      return;
    }
    await page.waitForTimeout(500);
  }
  throw new Error(`still waiting for ${what} after ${minutes} min`);
}

test('a quote left standing is priced again, and a held payment goes once three others have deposited', async ({ page }) => {
  test.skip(!OTHERS, 'needs OTHERS, the command that makes three other deposits');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const enabled = async (name: string): Promise<boolean> => (await button(name).count()) > 0 && (await button(name).isEnabled());

  await page.goto('/');
  await page.getByLabel('Choose a passphrase').fill('amnesia live run');
  await button('Receive the payment').click();
  await until(page, 'paid by the client', () => enabled('Deposit'), 5);
  await button('Deposit').click();
  await until(page, 'deposited', () => enabled('Open the paying end'), 6);
  await button('Open the paying end').click();
  await until(page, 'note found', async () => (await page.getByLabel('To', { exact: true }).count()) > 0, 8);
  await button('Use a new address').click();
  await button('Review').click();
  await until(page, 'quote', () => enabled('Pay'), 4);

  // Older than the relayer's price: Pay asks for a new one and sends nothing.
  await page.waitForTimeout(76_000);
  await button('Pay').click();
  await expect(page.getByRole('alert')).toContainText('this is a new one', { timeout: 120_000 });
  expect(await page.locator('.payments li').count()).toBe(0);

  await button('Wait for 3 more deposits').click();
  await expect(page.locator('.quote')).toContainText('0 of 3 deposits');
  const others = spawn(OTHERS!, { shell: true, cwd: ROOT, stdio: 'inherit' });
  others.on('exit', (code) => console.log(`the other deposits ended with ${code}`));
  await expect(page).toHaveTitle('Ready to pay: Amnesia', { timeout: 8 * 60_000 });
  await expect(page.locator('.quote')).toContainText('3 others have deposited since you began to wait');

  await button('Review').click();
  await until(page, 'second quote', () => enabled('Pay'), 4);
  await expect(page.locator('.timing')).toContainText('3 other deposits since yours');
  await button('Pay').click();
  await until(page, 'recipient paid', async () => (await page.locator('.payments li').count()) > 0 && !(await page.locator('.status').innerText()).trim(), 5);
  await expect(page.locator('.network .verdict').first()).toContainText('yours was among the last 4 deposits before this payment');
});
