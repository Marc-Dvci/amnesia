// Renders each docs/figures/<name>.html to docs/<name>.png at 2x, cropped to its #figure element.
// Usage: node apps/web/scripts/figures.mjs [name ...]
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { chromium } from '@playwright/test';

const docs = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'docs');
const names = process.argv.slice(2).length
  ? process.argv.slice(2)
  : readdirSync(join(docs, 'figures'))
      .filter((f) => f.endsWith('.html'))
      .map((f) => f.slice(0, -5));

const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 2, viewport: { width: 1000, height: 800 } });
for (const name of names) {
  await page.goto(pathToFileURL(join(docs, 'figures', `${name}.html`)).href);
  await page.evaluate(() => document.fonts.ready);
  await page.locator('#figure').screenshot({ path: join(docs, `${name}.png`) });
  console.log(`docs/${name}.png`);
}
await browser.close();
