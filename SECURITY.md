# Security

Amnesia holds its keys in the browser, sealed under a passphrase, and its services answer on a public address. To
report a problem in either, use GitHub's private form: **Security → Report a vulnerability** on this repository.

Useful in a report: the page or route, the steps, and what a service or another person could learn or do. The parts
that matter most:

| Part                                           | Where                                                                                                |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| What may leave the browser, and by which route | [`packages/mixnet/src`](packages/mixnet/src), [`apps/web/public/_headers`](apps/web/public/_headers) |
| Keys at rest                                   | [`apps/web/src/lib/vault.ts`](apps/web/src/lib/vault.ts)                                             |
| What the services log, and what they show back | [`services/gateway/src/provider-log.ts`](services/gateway/src/provider-log.ts)                       |

The deployment runs on BSC testnet with test money.
