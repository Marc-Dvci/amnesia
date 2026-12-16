# Tests

Written by `node scripts/test-summary.mjs` after `pnpm test:ci`; CI prints the same tables on every run page.

| Package          | Tests passed |  Lines | Branches |
| ---------------- | -----------: | -----: | -------: |
| packages/linker  |     25 of 25 | 50.8 % |   98.4 % |
| packages/mixnet  |     67 of 67 | 88.3 % |   85.9 % |
| packages/wallet  |     15 of 15 | 60.2 % |   81.8 % |
| services/gateway |     64 of 64 | 57.8 % |   79.7 % |
| apps/web         |     75 of 75 | 24.3 % |   89.2 % |
| harness          |     28 of 28 | 31.8 % |   86.3 % |

274 tests, 0 failed, 0 skipped.

**Decision core, 16 modules: 93.6 % of lines, 88.6 % of branches** (floor 85 % of lines).

| Module                               |   Lines | Branches |
| ------------------------------------ | ------: | -------: |
| packages/linker/src/link.ts          | 100.0 % |  100.0 % |
| packages/mixnet/src/flows.ts         |  96.9 % |   91.2 % |
| packages/mixnet/src/guard.ts         |  95.2 % |   82.8 % |
| packages/mixnet/src/routed-fetch.ts  |  96.7 % |   82.6 % |
| packages/mixnet/src/recorder.ts      |  93.5 % |   86.4 % |
| packages/mixnet/src/sdk.ts           |  87.5 % |   85.5 % |
| packages/wallet/src/keys.ts          |  96.0 % |   84.6 % |
| services/gateway/src/asp.ts          |  92.1 % |   91.5 % |
| services/gateway/src/facts.ts        | 100.0 % |   74.0 % |
| services/gateway/src/provider-log.ts | 100.0 % |   87.5 % |
| services/gateway/src/events.ts       | 100.0 % |  100.0 % |
| apps/web/src/lib/verdict.ts          | 100.0 % |  100.0 % |
| apps/web/src/lib/probes.ts           | 100.0 % |  100.0 % |
| apps/web/src/lib/exposure.ts         | 100.0 % |  100.0 % |
| harness/src/linkage.ts               |  87.2 % |   96.3 % |
| harness/src/routing-report.ts        |  86.0 % |   84.1 % |

Browser tests (Playwright with axe-core, in CI): 6 in [`apps/web/e2e/page.e2e.ts`](../apps/web/e2e/page.e2e.ts).
