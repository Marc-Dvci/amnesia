// Collects each package's test count and coverage into one Markdown table (the CI run page shows it).
// Usage: node scripts/test-summary.mjs   after: pnpm test:ci
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const PACKAGES = ['packages/linker', 'packages/mixnet', 'packages/wallet', 'services/gateway', 'apps/web', 'harness'];
const pct = (n) => `${n.toFixed(1)} %`;
const rows = [];
let tests = 0;
let failed = 0;
let skipped = 0;
for (const dir of PACKAGES) {
  const results = join(dir, 'coverage', 'test-results.json');
  const summary = join(dir, 'coverage', 'coverage-summary.json');
  if (!existsSync(results)) throw new Error(`${results} is missing: run pnpm test:ci first`);
  const r = JSON.parse(readFileSync(results, 'utf8'));
  const total = existsSync(summary) ? JSON.parse(readFileSync(summary, 'utf8')).total : undefined;
  tests += r.numTotalTests;
  failed += r.numFailedTests;
  skipped += r.numPendingTests + r.numTodoTests;
  rows.push(`| ${dir} | ${r.numPassedTests} of ${r.numTotalTests} | ${total ? pct(total.lines.pct) : ''} | ${total ? pct(total.branches.pct) : ''} |`);
}
console.log(
  ['| Package | Tests passed | Lines | Branches |', '|---|---:|---:|---:|', ...rows, '', `${tests} tests, ${failed} failed, ${skipped} skipped.`].join('\n'),
);
if (failed > 0 || skipped > 0) process.exit(1);
