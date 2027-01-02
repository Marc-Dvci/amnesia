# Tests

Written by `node scripts/test-summary.mjs` after `pnpm test:ci`; CI prints the same tables on every run page.

| Package          | Tests passed |   Lines | Branches |
| ---------------- | -----------: | ------: | -------: |
| packages/linker  |     33 of 33 | 100.0 % |   95.8 % |
| packages/mixnet  |     89 of 89 |  92.2 % |   89.6 % |
| packages/wallet  |     53 of 53 |  78.0 % |   91.3 % |
| services/gateway |     92 of 92 |  73.3 % |   82.7 % |
| apps/web         |   167 of 167 |  44.9 % |   92.4 % |
| harness          |     73 of 73 |  46.1 % |   90.7 % |

507 tests, 0 failed, 0 skipped.

**Decision core, 21 modules: 94.8 % of lines, 91.7 % of branches** (floor 85 % of lines).

| Module                               |   Lines | Branches |
| ------------------------------------ | ------: | -------: |
| packages/linker/src/link.ts          | 100.0 % |   95.7 % |
| packages/mixnet/src/flows.ts         |  97.5 % |   95.8 % |
| packages/mixnet/src/guard.ts         |  95.8 % |   85.7 % |
| packages/mixnet/src/routed-fetch.ts  | 100.0 % |   89.9 % |
| packages/mixnet/src/recorder.ts      |  93.5 % |   87.0 % |
| packages/mixnet/src/sdk.ts           |  88.6 % |   86.7 % |
| packages/wallet/src/keys.ts          |  96.6 % |   85.7 % |
| packages/wallet/src/payee.ts         | 100.0 % |  100.0 % |
| packages/wallet/src/agents.ts        | 100.0 % |  100.0 % |
| packages/wallet/src/register.ts      |  93.3 % |   83.3 % |
| services/gateway/src/asp.ts          | 100.0 % |   95.5 % |
| services/gateway/src/facts.ts        | 100.0 % |   74.5 % |
| services/gateway/src/provider-log.ts | 100.0 % |   87.5 % |
| services/gateway/src/events.ts       | 100.0 % |  100.0 % |
| apps/web/src/lib/verdict.ts          | 100.0 % |  100.0 % |
| apps/web/src/lib/probes.ts           | 100.0 % |  100.0 % |
| apps/web/src/lib/exposure.ts         | 100.0 % |  100.0 % |
| apps/web/src/lib/timing.ts           | 100.0 % |  100.0 % |
| apps/web/src/lib/vault.ts            | 100.0 % |  100.0 % |
| harness/src/linkage.ts               |  88.5 % |   96.4 % |
| harness/src/routing-report.ts        |  87.5 % |   90.6 % |
