# Tests

Written by `node scripts/test-summary.mjs` after `pnpm test:ci`; CI prints the same tables on every run page.

| Package          | Tests passed |   Lines | Branches |
| ---------------- | -----------: | ------: | -------: |
| packages/linker  |     33 of 33 | 100.0 % |   95.8 % |
| packages/mixnet  |     78 of 78 |  91.8 % |   88.4 % |
| packages/wallet  |     17 of 17 |  60.5 % |   82.6 % |
| services/gateway |     70 of 70 |  67.6 % |   81.7 % |
| apps/web         |   138 of 138 |  43.0 % |   94.2 % |
| harness          |     42 of 42 |  39.7 % |   91.6 % |

378 tests, 0 failed, 0 skipped.

**Decision core, 18 modules: 94.2 % of lines, 90.5 % of branches** (floor 85 % of lines).

| Module                               |   Lines | Branches |
| ------------------------------------ | ------: | -------: |
| packages/linker/src/link.ts          | 100.0 % |   95.7 % |
| packages/mixnet/src/flows.ts         |  98.5 % |   94.4 % |
| packages/mixnet/src/guard.ts         |  95.4 % |   84.2 % |
| packages/mixnet/src/routed-fetch.ts  | 100.0 % |   89.9 % |
| packages/mixnet/src/recorder.ts      |  93.5 % |   87.0 % |
| packages/mixnet/src/sdk.ts           |  87.5 % |   85.5 % |
| packages/wallet/src/keys.ts          |  96.0 % |   84.6 % |
| services/gateway/src/asp.ts          |  92.1 % |   91.5 % |
| services/gateway/src/facts.ts        | 100.0 % |   74.0 % |
| services/gateway/src/provider-log.ts | 100.0 % |   87.5 % |
| services/gateway/src/events.ts       | 100.0 % |  100.0 % |
| apps/web/src/lib/verdict.ts          | 100.0 % |  100.0 % |
| apps/web/src/lib/probes.ts           | 100.0 % |  100.0 % |
| apps/web/src/lib/exposure.ts         | 100.0 % |  100.0 % |
| apps/web/src/lib/timing.ts           | 100.0 % |  100.0 % |
| apps/web/src/lib/vault.ts            | 100.0 % |  100.0 % |
| harness/src/linkage.ts               |  88.5 % |   96.4 % |
| harness/src/routing-report.ts        |  85.5 % |   88.8 % |
