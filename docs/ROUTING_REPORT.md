# Routing report

This report covers the four points the Nym track asks for: every outbound flow with its route, the
source address an echo service sees with and without the mixnet, the check that catches a routing
bypass, and latency for real flows with and without the mixnet. Sections 5 and 6 go further: what the
services can still link, and the same client reading the production pool on BNB Chain mainnet. Paying an AI agent by its
number in BNB Chain's registry adds three flows, listed and measured in section 1.

The tables between the `generated` markers are written by
`pnpm --filter @amnesia/harness routing-report results docs/ROUTING_REPORT.md` from the saved runs in
[`results/`](../results). Nothing in them is typed by hand.

| Source                                                                  | What it holds                                                                                   | How it was made                                                                                                      |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| [`results/linkage/sessions/`](../results/linkage/sessions)              | Every request of every experiment payment, with its route and latency                           | [Linkage experiment](../.github/workflows/linkage.yml) on GitHub runners, one runner per payment                     |
| [`results/linkage/linkage.json`](../results/linkage/linkage.json)       | Linkage scores and latency per setup                                                            | `pnpm --filter @amnesia/harness linkage results/linkage`                                                             |
| [`results/echo/`](../results/echo)                                      | Echo readings, plain network and Nym, from twelve runners                                       | [Echo comparison](../.github/workflows/echo.yml)                                                                     |
| [`results/mainnet/`](../results/mainnet)                                | Reads of the production pool on BNB Chain, both routes, from three runners                      | [Mainnet reads](../.github/workflows/mainnet.yml)                                                                    |
| [`results/browser/live-agent.json`](../results/browser/live-agent.json) | Bypass probes and every host the browser contacted, on the live page                            | `AGENT=1 LIVE_URL=https://amnesia-wallet.pages.dev pnpm --filter @amnesia/web e2e:live`, in the packet capture below |
| [`results/wire/wire.json`](../results/wire/wire.json)                   | Every packet of a browser during one payment, by host, with a control                           | [Packet capture](../.github/workflows/wire.yml) on a GitHub runner                                                   |
| [`results/wire/who-named.json`](../results/wire/who-named.json)         | The services' log of that payment: which address named the depositor, the agent and the payment | the same run                                                                                                         |
| [`results/browser/control.json`](../results/browser/control.json)       | The bypass attempts from a page without the wallet's guard and policy                           | the same run                                                                                                         |
| [`results/agent/`](../results/agent)                                    | Agents registered over Nym, and every request of paying one, on both routes                     | [Paying an agent](../.github/workflows/agent.yml) on three GitHub runners                                            |

## How Amnesia routes a payment

A payment has two ends. The deposit end funds the wallet, registers its keys and deposits into the
pool. The paying end finds the note, proves, and asks the relayer to pay the recipient. In the page,
each end runs in its own Web Worker with its own Nym tunnel (`@nymproject/mix-fetch` 3.1.2), so the two
ends leave through different exits and the services see two unrelated sources.

When the payment goes to an AI agent, a third tunnel carries everything that has to do with the agent: its record in BNB
Chain's ERC-8004 registry, and in the demo its registration and its search for the money. If the paying end looked the agent up itself
and then paid an address, the services would know whose address it is. So the paying end is handed an address made for
this one payment, and refuses any request that names the agent's public wallet.

Every request of an end goes through one routed `fetch`
([`packages/mixnet/src/routed-fetch.ts`](../packages/mixnet/src/routed-fetch.ts)). The Privacy Pools
SDK reaches it through its `withHttpClient` and `withRpcInteractor` hooks
([`packages/mixnet/src/sdk.ts`](../packages/mixnet/src/sdk.ts)), and viem through its `fetchFn`. The
routed `fetch` classifies each request into one of the flows below, records it, and sends it through
the tunnel.

## 1. Every outbound flow

<!-- generated:flows -->

Over 6 Amnesia payments, 668 of 668 service requests left by the mixnet (100 %). In the payment to agent 3645 on the public page, 109 of 109 did, by the wallet's own record of that visit. The last rows list what the browser itself sends around them.

| Flow                                                                            | Route                               | Requests in the Amnesia payments                         | One agent payment on the public page | What the receiving service learns                                                          |
| ------------------------------------------------------------------------------- | ----------------------------------- | -------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------ |
| RPC reads (balances, keys, gas, nonces)                                         | Mixnet                              | 254 of 254 by mixnet                                     | 54 of 54 by mixnet                   | The RPC learns which accounts and contracts the client reads.                              |
| Agent registry read (ERC-8004), by the agent's number                           | Mixnet                              | when an agent is paid: see the table below               | 3 of 3 by mixnet                     | The RPC learns which agent the client looks up.                                            |
| RPC event sync (pool logs)                                                      | Mixnet                              | 309 of 309 by mixnet                                     | 20 of 20 by mixnet                   | The RPC learns the block range the client scans.                                           |
| RPC transaction broadcast                                                       | Mixnet                              | 24 of 24 by mixnet                                       | 4 of 4 by mixnet                     | The RPC learns the signed transaction, so the sending address.                             |
| RPC receipt polling                                                             | Mixnet                              | none: confirmations come from the bulk event reads above | 2 of 2 by mixnet                     | The RPC learns which transaction the client waits for.                                     |
| ASP association-set root                                                        | Mixnet                              | not called in these payments                             | none                                 | The ASP learns that a client is about to prove.                                            |
| ASP association-set leaves                                                      | Mixnet                              | 23 of 23 by mixnet                                       | 5 of 5 by mixnet                     | The ASP learns that a client is syncing the association set.                               |
| ASP status of one deposit                                                       | Mixnet                              | not called in these payments                             | none                                 | The ASP learns which deposit the client owns.                                              |
| ASP encryption key                                                              | Mixnet                              | 6 of 6 by mixnet                                         | 1 of 1 by mixnet                     | The ASP learns that a client is about to deposit.                                          |
| ASP pool event snapshot                                                         | Mixnet                              | 11 of 11 by mixnet                                       | 4 of 4 by mixnet                     | The ASP learns that a client is syncing pool events.                                       |
| ASP note events                                                                 | Mixnet                              | 11 of 11 by mixnet                                       | 4 of 4 by mixnet                     | The ASP learns that a client is scanning for notes.                                        |
| Relayer details                                                                 | Mixnet                              | not called in these payments                             | none                                 | The relayer learns that a client is about to withdraw.                                     |
| Relayer fee quote                                                               | Mixnet                              | 6 of 6 by mixnet                                         | 1 of 1 by mixnet                     | The relayer learns the amount and the recipient of a withdrawal.                           |
| Relayer submission                                                              | Mixnet                              | 6 of 6 by mixnet                                         | 1 of 1 by mixnet                     | The relayer learns the proof, the recipient and the amount.                                |
| Gas sponsor (MegaFuel): would it pay?                                           | Mixnet                              | when a test agent registers: see the table below         | 1 of 1 by mixnet                     | The gas sponsor learns the registration it is asked to pay for, and the new agent account. |
| Gas sponsor (MegaFuel): the signed registration                                 | Mixnet                              | when a test agent registers                              | 1 of 1 by mixnet                     | The gas sponsor learns the signed registration, so the new agent account.                  |
| Test-money faucet                                                               | Mixnet                              | 6 of 6 by mixnet                                         | 1 of 1 by mixnet                     | The faucet learns the address it funds.                                                    |
| Echo service (measurement only)                                                 | Mixnet                              | 12 of 12 by mixnet                                       | 4 of 4 by mixnet                     | The echo service learns nothing beyond the source address it reports.                      |
| Read-back of the services' log, for the page's panel                            | Mixnet                              | page only: after each step, through that step's tunnel   | 3 of 3 by mixnet                     | The gateway learns that this source asks for its own requests since the end opened.        |
| Circuit files                                                                   | Clearnet, page origin (exception 2) | loaded once per browser                                  | before the payment                   | The host learns that the client uses Privacy Pools.                                        |
| Page shell: HTML, scripts, styles, fonts                                        | Clearnet, page origin (exception 1) | loaded once per visit                                    | when the page opens                  | The host learns that someone opened Amnesia.                                               |
| Nym directory, validator.nymtech.net                                            | Clearnet (exception 3)              | before each tunnel                                       | before each tunnel                   | Nym learns that this address starts a mixnet client.                                       |
| Name lookups (DNS) of the page's host, the Nym directory and the entry gateways | Clearnet (exception 4)              | before the first connection to each                      | 10 lookups, none of a service        | The resolver learns that this address opens Amnesia and starts a mixnet client.            |
| Nym entry gateway, WebSocket on port 9001                                       | The mixnet itself                   | one socket per tunnel                                    | one socket per tunnel                | The entry gateway sees the address and encrypted Sphinx packets, never the destination.    |

<!-- /generated:flows -->

### Paying an agent by its number

The wallet reads the agent's record from the registry, and an address of its own is made for the payment from the stealth
keys published there (ERC-5564). The relayer pays that address and announces it in one transaction. The agent goes through the recent
announcements with its keys: it asks for everybody's, never for its own. Only the registration of the test agent is followed by its hash,
through the agent's tunnel: those are the receipt reads in the table above. The gas sponsor is
MegaFuel, BNB Chain's paymaster, which takes part only when the page registers a test agent.

<!-- generated:agents -->

3 runs, each on a fresh GitHub runner. Each one registered an agent over Nym from an account without any BNB, at a gas price of zero: agents [3639](https://testnet.bscscan.com/tx/0x65872a6fa6b472d33f125071df6b947fc7ea13f89dc95f8ea839f8c195654e56), [3638](https://testnet.bscscan.com/tx/0x21fed0307b8b23268dd9e24a052f3d54e8135c7dcf5365ec0698a6dc912542e8), [3641](https://testnet.bscscan.com/tx/0x3fd1955930682d950b7f737e9ae1dd9ca9a8e2a2178cdd25afce1f4a3d59e9aa). Then it made the requests below over the plain network and over Nym.

| Request                                        | Plain median ms |   n | Through Nym median ms |   n | What the receiving service learns                                                          |
| ---------------------------------------------- | --------------: | --: | --------------------: | --: | ------------------------------------------------------------------------------------------ |
| The wallet reads the agent's record            |             208 |  45 |                   947 |  45 | The RPC learns which agent the client looks up.                                            |
| The agent reads the payments announced lately  |             210 |  15 |                   959 |  15 | The RPC learns the block range the client scans.                                           |
| The sponsor is asked to pay for a registration |             158 |  15 |                  2148 |  15 | The gas sponsor learns the registration it is asked to pay for, and the new agent account. |

The same lookup works on BNB Chain mainnet: agent 1 (ClawNews) of the registry at 0x8004A169FB4a3325136EB29fA0ceB6D2e539a432, read over Nym in 3 of 3 runs, 2452 ms per read at the median.

<!-- /generated:agents -->

### Checked from the services' side

Most of the requests counted above name no payment: pool logs, block numbers, gas prices, the association set. This table follows the ones that do.

<!-- generated:gateway -->

The table above counts what the client's own recorder saw. This one comes from the other end: the gateway's log, which checks every source address against the exit nodes in the Nym directory. For each experiment payment it takes every request that names something only that payment has (its wallet account, its two transactions, its recipient), whatever route it took. A request carrying any of these that went around the tunnel would show up here from a source that is not a Nym exit, as every plain-network request does.

| Setup                        | Payments | Requests the gateway logged that name the payment | From a listed Nym exit |
| ---------------------------- | -------: | ------------------------------------------------: | ---------------------: |
| Plain network                |        7 |                                               218 |         0 of 218 (0 %) |
| One Nym tunnel for both ends |        4 |                                               108 |     108 of 108 (100 %) |
| Two Nym tunnels, stock SDK   |        7 |                                               207 |     207 of 207 (100 %) |
| Amnesia                      |        6 |                                               123 |     123 of 123 (100 %) |

The same log also answers the plainer question: did everything the client says it sent arrive, and did anything else? For each Amnesia payment, the requests in the client's record stand beside all those the services logged from the two exits that payment used. The client sent 656 and the services logged 656, every one from a listed Nym exit. The 12 echo requests are left out, because the gateway answers them without logging them.

| Payment                                                                                                           | Deposit end: sent | logged | Paying end: sent | logged |
| ----------------------------------------------------------------------------------------------------------------- | ----------------: | -----: | ---------------: | -----: |
| [`0x7d0ccbe8`](https://testnet.bscscan.com/tx/0x7d0ccbe8340a1c00df7ae182417de18cfe9563634a8c754ba9abc228ec4f21b2) |                60 |     60 |               40 |     40 |
| [`0xadf1c29e`](https://testnet.bscscan.com/tx/0xadf1c29eba98b585a39e2e26e71ea2efd0cf4bca7c450735e4a67d9330c3fe22) |                67 |     67 |               40 |     40 |
| [`0x57e2081f`](https://testnet.bscscan.com/tx/0x57e2081fd222e99deabf9a6db2adfe6b06c59e277000eb3cbd94d0390f0ae10e) |                62 |     62 |               43 |     43 |
| [`0xc4f7c416`](https://testnet.bscscan.com/tx/0xc4f7c416c5257318cf65039af2eccace88d3731689df4dab257862571ee77357) |                68 |     68 |               36 |     36 |
| [`0xff0fe21a`](https://testnet.bscscan.com/tx/0xff0fe21a65e1afefc5d5c4ff45eefb35b046c3c72bbeb89c07a92c58d9a869a8) |                70 |     70 |               44 |     44 |
| [`0xacc1828d`](https://testnet.bscscan.com/tx/0xacc1828dfbb3dfa29ad50199e289d746074ced54f6a245ac207eb07833b836fd) |                82 |     82 |               44 |     44 |

<!-- /generated:gateway -->

### Clearnet exceptions

1. **The page shell** (HTML, scripts, styles and fonts) comes from the page's own origin on Cloudflare
   Pages. A browser has to load the wallet before the wallet can open a tunnel. Every visitor loads the
   same files, so the host learns that someone opened Amnesia and nothing about an account.
2. **The circuit files** (56 MB of proving keys and WebAssembly) come from the same origin. They are
   identical for every user, the worker fetches all of them before the first payment in a fixed order,
   and the SDK checks each one against the SHA-256 it pins. The host never learns which circuit a
   payment uses, or when, nor who takes a deposit back. Sending 56 MB through the mixnet would add minutes to the first payment and
   hide nothing more.
3. **Nym's own hosts, while a tunnel is set up.** The mixnet client first asks the Nym directory
   (`validator.nymtech.net`) which nodes exist, then opens a WebSocket to an entry gateway picked from
   that list. The worker's Content-Security-Policy also lets it reach Nym's fallback hosts
   (`nym-frontdoor.vercel.app`, `nym-frontdoor.global.ssl.fastly.net`, `rpc.nymtech.net`), and WebSockets
   on port 9001, where Nym's entry gateways take browsers (the directory decides which gateway, so its host is not listed). The
   services answer on 443, so neither layer lets one through even while a tunnel is set up. The guard narrows this further, to
   the setup itself: it allows these hosts only until the tunnel is open, then nothing but the worker's
   own origin. Nym learns that this address starts a mixnet client; the entry gateway sees the address and
   encrypted Sphinx packets, never the destination. In the recorded run below, the browser contacted the
   directory and the entry gateways of its tunnels, and none of the fallback hosts.
4. **Name lookups.** The browser's machine asks its DNS resolver for the page's host, the Nym directory and its entry
   gateways, as it must before it can connect to any of them. The names of the RPC, the ASP, the relayer and the gas sponsor
   are only ever used inside the tunnel: the capture in section 3 holds no lookup of them.

### What the mixnet itself sees

`mix-fetch` 3.1.2 runs smolmix-wasm, a network stack inside the worker, so the browser itself holds its TLS
session with the gateway, and only encrypted IP packets cross the mixnet, with Loopix cover traffic and Poisson-timed
sending left on. The entry gateway sees the client's address and Sphinx packets, never the destination. The
three mix layers see neither end. The exit, an IP Packet Router, sees the destination address, the server name
in the TLS handshake (the gateway's Cloud Run host), and the size and timing of encrypted traffic, never its
content or the client's address. Each end of a payment has its own Nym identity, so the two ends never share
a gateway session, and the page refuses to pay through the exit the deposit used. Both clients do start on one
device, so the Nym directory, and the operators of the two entry gateways together, can tell that an address
started two of them. None of them learns which services were reached or what was asked.

On testnet I run both the page and the services, so one operator could see a visitor's own address at
page load and the Nym exits at payment time. Anyone can serve the page from their own machine
([Run it](../README.md#run-it)) to keep the two apart.

The RPC, the ASP, the relayer, the faucet and the echo service are never reached on the clearnet by the
client.

### Behind the services

All five services run in one gateway on Cloud Run and write one provider log, so the linkage experiment
scores them as one adversary that sees every service at once: the worst case, colluding services. The
gateway in turn reaches BNB Chain and the relayer's chain calls on the clearnet, from Cloud Run's own
address: the RPC front forwards reads to `bsc-testnet-rpc.publicnode.com` (pool history comes from its own
index, built from `bsc-prebsc-dataseed.bnbchain.org`), and the 0xbow relayer, in the same container, submits the
proved withdrawals. Every signed transaction goes to that node and to three of BNB Chain's own at once (`bsc-testnet-dataseed`, `data-seed-prebsc-1-s1` and `data-seed-prebsc-2-s1`, all under `bnbchain.org`), and again every five seconds, for up to two minutes, until a block has it ([`broadcast.ts`](../services/gateway/src/broadcast.ts)). Those requests carry what the client sent through the mixnet, never the client's
address: the gateway only ever saw a Nym exit. On testnet its log is open on purpose, with addresses replaced by keyed
tags: `/provider/events`, `/provider/chain` and `/provider/links` show what the services saw and what they can join.

The gas sponsor is the one service here that somebody else runs. The agent's tunnel reaches it directly, at
`bsc-megafuel-testnet.nodereal.io`, and it sees a Nym exit too.

The gateway stops when nobody uses it, so the page's host wakes it when somebody opens the page
([`deploy/pages/wake.js`](../deploy/pages/wake.js)). That call goes from Cloudflare to the gateway, is the same for
everybody, carries nothing of the visit, and is made at most once every ten minutes. The browser never makes it.

## 2. Source address, plain network against the mixnet

<!-- generated:echo -->

Each row is a fresh GitHub runner. It asks the echo service for its own address over the plain network, then through a new Nym tunnel. The echo service checks the address against the exit nodes in the Nym directory.

| Run | Plain network: address seen | Nym exit? | Median ms | Through Nym: address seen | Nym exit? | Median ms |
| --: | --------------------------- | --------- | --------: | ------------------------- | --------- | --------: |
|   1 | 20.64.183.36                | no        |       199 | 185.100.84.191            | yes       |       559 |
|   2 | 52.224.247.69               | no        |       112 | 51.159.103.135            | yes       |       819 |
|   3 | 135.119.237.89              | no        |       127 | 85.17.180.17              | yes       |       690 |
|   4 | 172.172.205.221             | no        |       103 | 185.243.217.200           | yes       |      1798 |
|   5 | 20.55.95.136                | no        |       103 | 172.232.238.161           | yes       |      1082 |
|   6 | 172.172.152.69              | no        |       106 | 54.37.231.74              | yes       |       683 |
|   7 | 20.55.86.56                 | no        |       110 | 185.100.84.184            | yes       |       749 |
|   8 | 3.42.157.125                | no        |       189 | 217.156.93.141            | yes       |      1101 |
|   9 | 20.169.62.135               | no        |       164 | 13.140.146.241            | yes       |       914 |
|  10 | 68.220.172.164              | no        |       123 | 80.97.27.98               | yes       |       556 |
|  11 | 20.59.237.145               | no        |       123 | 57.131.34.216             | yes       |      1075 |
|  12 | 3.42.157.135                | no        |       179 | 128.127.180.121           | yes       |       941 |

The same check runs at both ends of every payment in the linkage experiment. The echo service keeps a keyed tag of each address, never the address.

| Setup                        | Payments | One address at both ends | Nym exit at both ends |
| ---------------------------- | -------: | -----------------------: | --------------------: |
| Plain network                |        7 |                   7 of 7 |                0 of 7 |
| One Nym tunnel for both ends |        4 |                   4 of 4 |                4 of 4 |
| Two Nym tunnels, stock SDK   |        7 |                   0 of 7 |                7 of 7 |
| Amnesia                      |        6 |                   0 of 6 |                6 of 6 |

<!-- /generated:echo -->

## 3. Bypass detection and prevention

Six layers stop a request from leaving outside the tunnel, or from linking the two ends inside it.

| Layer                                                                                                                         | Where                                                                                                                                                                                                                                                                                                                                                                                  | What it stops                                                                                                                                              | Checked by                                                                                                                               |
| ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Page Content-Security-Policy, `connect-src 'self'`, `img-src 'self' data:`                                                    | [`apps/web/public/_headers`](../apps/web/public/_headers)                                                                                                                                                                                                                                                                                                                              | Any request from the page to another origin: scripts' requests by `connect-src`, images by `img-src`                                                       | [`apps/web/test/headers.test.ts`](../apps/web/test/headers.test.ts), [`apps/web/e2e/page.e2e.ts`](../apps/web/e2e/page.e2e.ts)           |
| Worker Content-Security-Policy                                                                                                | same file, `/workers/*`                                                                                                                                                                                                                                                                                                                                                                | Any request from a worker except its own origin, four Nym hosts and WebSockets on port 9001, where Nym's entry gateways take browsers                      | same                                                                                                                                     |
| Network guard on `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource` and `sendBeacon`, and no WebRTC peer connection at all | [`packages/mixnet/src/guard.ts`](../packages/mixnet/src/guard.ts), installed in the page at load and in each worker before any other module loads ([`worker/guard.ts`](../apps/web/src/worker/guard.ts); the worker's rule is tested in [`worker-allow.test.ts`](../apps/web/test/worker-allow.test.ts)): Nym's hosts only while a tunnel is set up, then the worker's own origin only | A script, a dependency or the SDK reaching a service directly; a peer connection revealing the device's address                                            | [`packages/mixnet/test/guard.test.ts`](../packages/mixnet/test/guard.test.ts), [`apps/web/e2e/page.e2e.ts`](../apps/web/e2e/page.e2e.ts) |
| Requests that name the depositor are refused                                                                                  | [`packages/mixnet/src/routed-fetch.ts`](../packages/mixnet/src/routed-fetch.ts) (`neverName`)                                                                                                                                                                                                                                                                                          | The paying end naming the deposit account, whatever the route; after an agent is given a one-time address, its public wallet as well                       | [`packages/mixnet/test/depositor.test.ts`](../packages/mixnet/test/depositor.test.ts)                                                    |
| Key reads answered on the device                                                                                              | [`packages/mixnet/src/sdk.ts`](../packages/mixnet/src/sdk.ts) (`PrivateRpcInteractor`)                                                                                                                                                                                                                                                                                                 | The SDK reading `nullifyingKeys(owner)` and `viewingKeys(owner)` from the RPC before each proof                                                            | [`packages/mixnet/test/depositor.test.ts`](../packages/mixnet/test/depositor.test.ts)                                                    |
| Two ends, two exits, and a third for an agent                                                                                 | [`apps/web/src/lib/exits.ts`](../apps/web/src/lib/exits.ts)                                                                                                                                                                                                                                                                                                                            | Two tunnels leaving through one exit, whichever two they are: the page opens a new tunnel, and after four tunnels through a used exit it stops and says so | [`apps/web/test/exits.test.ts`](../apps/web/test/exits.test.ts), and the echo tags in every session                                      |

The page also runs the check on demand: **Can anything go around the tunnel?** tries `fetch`,
`XMLHttpRequest`, `WebSocket`, `EventSource`, `sendBeacon`, an image load and a WebRTC peer connection
against the RPC, the ASP and the relayer, from the page and from inside the worker that holds the paying
end's tunnel. The deposit end and the agent's tunnel run the same worker file, with the same guard and the same policy. A refusal counts only when it is proven: the guard threw its own error (a beacon only answers
`false`, so for a beacon the guard's own record of the refusal), or the browser reported a
Content-Security-Policy violation. Any other failure is shown as "failed for another reason", never as a
refusal. `XMLHttpRequest` is refused at `open()`, so no request can be sent from it. CI runs the page half on every push, in headless Chromium with axe-core.

<!-- generated:bypass -->

Live page, 2027-01-02: "31 of 31 refused before leaving the browser: 28 by the wallet's guard, 3 by the page's security policy."

| API                    | From the page                  | From the tunnel worker |
| ---------------------- | ------------------------------ | ---------------------- |
| fetch                  | refused by the guard           | refused by the guard   |
| XMLHttpRequest         | refused by the guard           | refused by the guard   |
| WebSocket              | refused by the guard           | refused by the guard   |
| EventSource            | refused by the guard           | refused by the guard   |
| sendBeacon             | refused by the guard           | not available here     |
| image load             | refused by the security policy | not available here     |
| WebRTC peer connection | refused by the guard           | not available here     |

The control, 2027-01-02: the same attempts, by the same code in the same browser, from a page without the guard and the policy. 31 of 31 went through and 0 were refused: the browser's own network record counts 30 requests to the services, and the WebRTC peer connection, which needs no request, opened.

Every host in the browser's own network record of that visit, refused attempts included. The visit also made one full payment (301 s, "The network joins nothing. Two sources, and no request from the second names the first. Timing still can: yours was the last deposit before this payment, 3 min apart.").

| Kind      | Host                                    | Requests | Role                                   |
| --------- | --------------------------------------- | -------: | -------------------------------------- |
| http      | amnesia-gateway-jviijqrfdq-ew.a.run.app |        3 | refused by the page policy, never sent |
| http      | amnesia-wallet.pages.dev                |       35 | the page and its circuit files         |
| http      | validator.nymtech.net                   |       42 | Nym directory                          |
| websocket | es1.oceanus-nym-vpn-exit.ch:9001        |        2 | Nym entry gateway                      |
| websocket | gateway2.petroff-staking.space:9001     |        2 | Nym entry gateway                      |
| websocket | nym-exit.ch-12.spectredao.net:9001      |        2 | Nym entry gateway                      |
| websocket | nym-exit.node6.vinlexnodes.xyz:9001     |        2 | Nym entry gateway                      |
| websocket | spain.nymgateway.com:9001               |        2 | Nym entry gateway                      |
| websocket | stake-06.turquoiselab.io:9001           |        2 | Nym entry gateway                      |

<!-- /generated:bypass -->

The three gateway requests in that list are the image probes. Chromium reports them as requests, then
fails each one with `csp` before anything is sent.

### Every packet, recorded outside the browser

The checks above run inside the page. This one runs outside it, on a GitHub runner, where the browser has a container and a
network of its own ([workflow](../.github/workflows/wire.yml)). A [firewall](../scripts/nym-only.sh) outside that container lets out only what the wallet says it
needs: the page's host, the Nym directory and the entry port of the nodes in that directory. Behind it the browser runs the bypass check and pays an agent
on the public page, while `tcpdump` records every packet ([reader](../harness/src/wire.ts)). If the wallet needed anything else, the payment would
fail; if it tried anything else, the firewall would count it, and the capture would hold a name lookup, a TLS handshake or a packet to the services' addresses.

<!-- generated:wire -->

Live page, 2027-01-02, one payment to agent 3645 by its number in 301 s with the bypass check before it: 130,686 packets, and where they went.

| Host                           | Port | Packets out | Packets in |    Data | Role                           |
| ------------------------------ | ---: | ----------: | ---------: | ------: | ------------------------------ |
| amnesia-wallet.pages.dev       |  443 |       1,556 |      6,017 | 64.6 MB | the page and its circuit files |
| gateway2.petroff-staking.space | 9001 |      14,595 |     19,814 | 36.7 MB | Nym entry gateway              |
| nym-exit.ch-12.spectredao.net  | 9001 |      15,277 |     24,213 | 36.0 MB | Nym entry gateway              |
| nym-exit.node6.vinlexnodes.xyz | 9001 |       9,388 |     13,705 | 22.1 MB | Nym entry gateway              |
| spain.nymgateway.com           | 9001 |       5,143 |      7,538 | 12.1 MB | Nym entry gateway              |
| validator.nymtech.net          |  443 |       1,639 |      2,328 |  7.5 MB | Nym directory                  |
| es1.oceanus-nym-vpn-exit.ch    | 9001 |       2,012 |      2,882 |  4.6 MB | Nym entry gateway              |
| stake-06.turquoiselab.io       | 9001 |       1,833 |      2,726 |  4.2 MB | Nym entry gateway              |
| 1.1.1.1                        |   53 |          10 |         10 |    2 kB | name lookups                   |

The same capture, searched for the host that serves the RPC, the ASP and the relayer, next to a control in which the same machine asks that host directly:

| Host of the services                    | Capture     | Name lookups | TLS handshakes naming it | Packets to its addresses |
| --------------------------------------- | ----------- | -----------: | -----------------------: | -----------------------: |
| amnesia-gateway-jviijqrfdq-ew.a.run.app | the payment |            0 |                        0 |                        0 |
| amnesia-gateway-jviijqrfdq-ew.a.run.app | the control |            1 |                        1 |                       18 |
| bsc-megafuel-testnet.nodereal.io        | the payment |            0 |                        0 |                        0 |
| bsc-megafuel-testnet.nodereal.io        | the control |            1 |                        1 |                       12 |

The payment ran behind a firewall outside the browser's container, which lets out only the page's host, the Nym directory and the entry port of the 873 node addresses in that directory. It turned back 1 packet during the payment, the browser's offer to speak HTTP/3, which runs over UDP, with the page's own host. Asked directly from the same container:

| Service                 | Host                                    | Firewall up | Firewall down |
| ----------------------- | --------------------------------------- | ----------- | ------------- |
| RPC                     | amnesia-gateway-jviijqrfdq-ew.a.run.app | no answer   | answered      |
| ASP                     | amnesia-gateway-jviijqrfdq-ew.a.run.app | no answer   | answered      |
| Relayer                 | amnesia-gateway-jviijqrfdq-ew.a.run.app | no answer   | answered      |
| Gas sponsor             | bsc-megafuel-testnet.nodereal.io        | no answer   | answered      |
| BNB Chain's public node | bsc-testnet-dataseed.bnbchain.org       | no answer   | answered      |

<!-- /generated:wire -->

This was the third capture of a payment on the public page, and the services' addresses are in none of them: 168,409 packets on
[28 December](https://github.com/Marc-Dvci/amnesia/actions/runs/52405810577) without the firewall, then 121,317 ([run](https://github.com/Marc-Dvci/amnesia/actions/runs/53284800589)) and
130,686 ([run](https://github.com/Marc-Dvci/amnesia/actions/runs/53293189638)) behind it on 2 January.

### Which address named what

Hiding the address is half of it. The other half is what the requests say, so this table reads the services' own log of the
payment above, beside the wallet's own record of what it sent, and counts, for each address, the requests that name the account that deposited, the agent (by its number or its public wallet) and the
payment (by its transaction or the address it paid). An address that named two of them would let the services join them, and
[the script](../harness/src/who-named.ts) fails when one does.

<!-- generated:named -->

The services' log of the payment to agent 3645 on 2027-01-02, by the address each request came from:

| Tunnel                        | Address, as a tag | Sent, by the wallet's record | Logged, from a listed Nym exit | Naming the depositor | Naming the agent | Naming the payment |
| ----------------------------- | ----------------- | ---------------------------: | -----------------------------: | -------------------: | ---------------: | -----------------: |
| Deposit end                   | 8a1fa8e3          |                           43 |                       43 of 43 |                   19 |                0 |                  0 |
| Paying end                    | 89e491a5          |                           47 |                       33 of 33 |                    0 |                0 |                  2 |
| Paying end, an earlier tunnel | dc4e2a93          |                counted above |                       14 of 14 |                    0 |                0 |                  0 |
| The agent's tunnel            | bfa2aafe          |                           10 |                       10 of 10 |                    0 |                5 |                  0 |

The wallet's own record holds 100 requests to these services, and the services logged 100 from its tunnels, every one from a listed Nym exit. One Nym exit stopped answering during the run, and the page replaced that tunnel: the address it used is the one whose requests are, service by service, exactly those missing from that end's last tunnel.

<!-- /generated:named -->

## 4. Latency, plain network against the mixnet

Medians and 90th percentiles over every request of every experiment payment, plain network against
Amnesia (two Nym tunnels per payment), for every flow measured in both. Failed attempts count in `n` and
are left out of the times. The echo is the first request through each new tunnel, so its time includes
the tunnel's first round trip: in the echo comparison above, the first of three readings through Nym took 3.8 to 11.6 s and the next two 0.42 to 1.80 s.

<!-- generated:latency -->

| Flow                                    | Plain median ms | Plain p90 ms |   n | Amnesia median ms | Amnesia p90 ms |   n | Amnesia / plain |
| --------------------------------------- | --------------: | -----------: | --: | ----------------: | -------------: | --: | --------------: |
| RPC reads (balances, keys, gas, nonces) |             198 |          279 | 822 |               869 |           2328 | 254 |            4.4x |
| RPC event sync (pool logs)              |             578 |          653 | 192 |              1371 |           3624 | 309 |            2.4x |
| RPC transaction broadcast               |             200 |          260 |  28 |               962 |           2762 |  24 |            4.8x |
| ASP association-set leaves              |             140 |          175 |  55 |               880 |           2125 |  23 |            6.3x |
| ASP encryption key                      |             136 |          158 |   7 |               620 |            768 |   6 |            4.6x |
| ASP pool event snapshot                 |             633 |          751 |  41 |              2407 |           5783 |  11 |            3.8x |
| ASP note events                         |             835 |         1526 |  41 |              3375 |           5306 |  11 |            4.0x |
| Relayer fee quote                       |             228 |          485 |   7 |               798 |           1804 |   6 |            3.5x |
| Relayer submission                      |            1667 |         2962 |   7 |              2446 |           6913 |   6 |            1.5x |
| Test-money faucet                       |             644 |         1346 |   7 |              1529 |           8466 |   6 |            2.4x |
| Echo service (measurement only)         |             153 |          227 |  14 |              6809 |           9497 |  12 |           44.5x |

A whole payment, from the faucet to the recipient paid, includes the 30-second approval delay of the ASP and the proofs:

| Setup                        | Payments | Median seconds | Tunnel setup, median ms |
| ---------------------------- | -------: | -------------: | ----------------------: |
| Plain network                |        7 |            112 |               no tunnel |
| One Nym tunnel for both ends |        4 |            178 |                    6948 |
| Two Nym tunnels, stock SDK   |        7 |            191 |                    6847 |
| Amnesia                      |        6 |            194 |                    5992 |

<!-- /generated:latency -->

## 5. What the services can still link

The mixnet hides the source address. The [linkage experiment](../results/linkage/LINKAGE.md) measures
what the services' own logs still tie together, setup by setup. Timing between a deposit and its
withdrawal, the amounts, and the size of the pool stay visible to anyone reading the chain, and timing is
measured too: in the experiment the right deposit was among the last three before its payment in 24 of 24
payments, Amnesia's 6 included, because each paid a minute or two after depositing
([timing table](../results/linkage/LINKAGE.md#can-timing-on-the-chain-alone-tie-each-payment-to-its-deposit)).
The mixnet cannot hide that. Only other people's deposits can.

How long does that take where real money moves? The production pool on BNB Chain answers it, because its history is
public (the script downloads it once over the plain network, apart from the client's own runs in section 6):

<!-- generated:crowd -->

Every deposit in 0xbow's production pool on BNB Chain, 244 from 2026-09-02 to 2026-12-23, read from its public history (block 141101330). For each one, how many others came in after it before its owner could have paid:

| Wait before paying | Other deposits since, median | In the same asset, median | Deposits nobody followed | Deposits measured |
| ------------------ | ---------------------------: | ------------------------: | -----------------------: | ----------------: |
| An hour            |                            0 |                         0 |                     55 % |               244 |
| Six hours          |                            1 |                         1 |                     37 % |               242 |
| A day              |                            3 |                         1 |                     10 % |               240 |
| Two days           |                            6 |                         3 |                      5 % |               234 |
| A week             |                           17 |                         7 |                under 1 % |               217 |

A payment shows its asset on chain, so only deposits in the same asset can hide it: three more of them take 43 hours to come in, at the median.

<!-- /generated:crowd -->

So the wallet does two things about it. The quote counts the deposits since the user's own, with the same log read
every visitor sends, and offers to hold the payment until three more have come in
([`apps/web/src/lib/timing.ts`](../apps/web/src/lib/timing.ts)). After the payment, the verdict says where the
deposit stood.

## 6. The same client on BNB Chain mainnet

The payments above run on my own deployment on BSC testnet. This section points the same client at Privacy Pools v2
in production on BNB Chain: 0xbow's pool, its ASP and its relayer
([addresses](../deploy/deployments/bsc-mainnet.json)). It makes every read a wallet makes around a payment: a
balance and a registration, the ASP's key, a scan of the whole pool for notes with the tree's root checked on chain,
the association set, and a fee quote from the relayer. The accounts are new and hold nothing, so nothing is signed
or sent to the chain. Run it with
`pnpm --filter @amnesia/harness mainnet deploy/deployments/bsc-mainnet.json deploy/deployments/bsc-mainnet.services.json`.

<!-- generated:mainnet -->

3 runs, each on a fresh GitHub runner, chain 56: 57 requests through Nym, 3 of 3 tunnels leaving by a listed Nym exit.

| Flow                                    | Service                                       | Plain median ms |              n | Through Nym median ms |              n |
| --------------------------------------- | --------------------------------------------- | --------------: | -------------: | --------------------: | -------------: |
| RPC reads (balances, keys, gas, nonces) | bsc-rpc.publicnode.com                        |              81 |             15 |                  1075 |             15 |
| RPC event sync (pool logs)              | bsc-rpc.publicnode.com                        |              77 | 9 (18 refused) |                   851 | 3 (18 refused) |
| ASP association-set leaves              | api-v2.0xbow.io                               |             138 |              3 |                  8517 |              3 |
| ASP encryption key                      | api-v2.0xbow.io                               |             217 |              3 |                  6407 |              3 |
| ASP pool event snapshot                 | api-v2.0xbow.io                               |             386 |              3 |                 57364 |              3 |
| ASP note events                         | api-v2.0xbow.io                               |             235 |              3 |                 16657 |              3 |
| Relayer details                         | relayer-v2-prod-149184580131.us-east1.run.app |             106 |              3 |                  6526 |              3 |
| Relayer fee quote                       | relayer-v2-prod-149184580131.us-east1.run.app |             297 |              3 |                  1129 |              3 |
| Echo service (measurement only)         | amnesia-gateway-jviijqrfdq-ew.a.run.app       |             217 |              3 |                  5207 |              3 |

<!-- /generated:mainnet -->

The refused log queries are part of the scan. The public RPC keeps no logs from September and answers 403, and the SDK
then reads that history from the ASP. The pool snapshot is 1.1 MB, by far the largest answer, which is why it takes
the longest through the mixnet.
