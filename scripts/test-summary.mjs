// Collects each package's test count and coverage into one Markdown table (the CI run page shows it).
// Usage: node scripts/test-summary.mjs   after: pnpm test:ci
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const PACKAGES = ['packages/linker', 'packages/mixnet', 'packages/wallet', 'services/gateway', 'apps/web', 'harness'];

/**
 * The decision core: the code that decides what leaves the device, what a service can join, and what the
 * page tells the user. CI fails when its line coverage drops under CORE_FLOOR.
 */
const CORE = {
  'packages/linker': ['link.ts'],
  'packages/mixnet': ['flows.ts', 'guard.ts', 'routed-fetch.ts', 'recorder.ts', 'sdk.ts'],
  'packages/wallet': ['keys.ts', 'payee.ts', 'agents.ts', 'register.ts'],
  'services/gateway': ['asp.ts', 'facts.ts', 'provider-log.ts', 'events.ts'],
  'apps/web': ['lib/verdict.ts', 'lib/probes.ts', 'lib/exposure.ts', 'lib/timing.ts', 'lib/vault.ts'],
  harness: ['linkage.ts', 'routing-report.ts'],
};
const CORE_FLOOR = 85;
const pct = (n) => `${n.toFixed(1)} %`;
const rows = [];
let tests = 0;
let failed = 0;
let skipped = 0;
const core = [];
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
  if (existsSync(summary)) {
    const files = JSON.parse(readFileSync(summary, 'utf8'));
    for (const name of CORE[dir] ?? []) {
      const key = Object.keys(files).find((f) => f.replaceAll('\\', '/').endsWith(`/src/${name}`));
      if (!key) throw new Error(`${dir}/src/${name} has no coverage entry`);
      core.push({ file: `${dir}/src/${name}`, ...files[key] });
    }
  }
}
const sum = (kind, field) => core.reduce((t, f) => t + f[kind][field], 0);
const coreLines = (100 * sum('lines', 'covered')) / sum('lines', 'total');
const coreBranches = (100 * sum('branches', 'covered')) / sum('branches', 'total');
const coreRows = core.map((f) => `| ${f.file} | ${pct(f.lines.pct)} | ${pct(f.branches.pct)} |`);
console.log(
  [
    '| Package | Tests passed | Lines | Branches |',
    '|---|---:|---:|---:|',
    ...rows,
    '',
    `${tests} tests, ${failed} failed, ${skipped} skipped.`,
    '',
    `**Decision core, ${core.length} modules: ${pct(coreLines)} of lines, ${pct(coreBranches)} of branches** (floor ${CORE_FLOOR} % of lines).`,
    '',
    '| Module | Lines | Branches |',
    '|---|---:|---:|',
    ...coreRows,
  ].join('\n'),
);
if (failed > 0 || skipped > 0 || coreLines < CORE_FLOOR) process.exit(1);
