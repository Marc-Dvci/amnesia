# Amnesia

[![CI](https://github.com/Marc-Dvci/amnesia/actions/workflows/ci.yml/badge.svg)](https://github.com/Marc-Dvci/amnesia/actions/workflows/ci.yml)
[![Live check](https://github.com/Marc-Dvci/amnesia/actions/workflows/smoke.yml/badge.svg)](https://github.com/Marc-Dvci/amnesia/actions/workflows/smoke.yml)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-0057b8)](LICENSE)
[![Live on BSC testnet](https://img.shields.io/badge/live-amnesia--wallet.pages.dev-ffb81c)](https://amnesia-wallet.pages.dev)

<p align="center">
  <a href="https://amnesia-wallet.pages.dev"><img src="docs/screen-recorded.png" width="860" alt="Amnesia's first screen: the same private payment sent three ways, one square per request. On the plain network the deposit and the payment are all red, one address: linked. Through two mixnet tunnels they are red and blue, but two blue squares carry red inside, because they name the depositor: still linked. Through Amnesia, red and blue: nothing to join."></a>
</p>

**Amnesia is a Privacy Pools v2 wallet for BNB Chain that sends every request to the RPC, the ASP and the
relayer through the Nym mixnet, and whose paying end never names the depositor, so these services' logs no longer tie a payment to
the deposit that funded it.**

It pays people at an address, and AI agents by their number in BNB Chain's registry.

In the payment-system audits I worked on, the metadata around a payment said more than the amount. A Privacy
Pools withdrawal looks unlinked on BscScan, while the RPC, the ASP and the relayer each logged the same home
address at the deposit and at the payment. Amnesia closes that gap and measures it.

|             |                                                                                                                                                                                                      |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Live wallet | [amnesia-wallet.pages.dev](https://amnesia-wallet.pages.dev), BSC testnet, test money from a built-in faucet, no sign-in. Services: [health](https://amnesia-gateway-jviijqrfdq-ew.a.run.app/health) |
| Tracks      | Nym: Network Privacy for Wallets, Apps and Agents · Privacy Pools v2: Private Payments, Swaps, and Yield                                                                                             |
| Built with  | Privacy Pools v2 SDK 1.1.0 · `@nymproject/mix-fetch` 3.1.2 · BSC testnet (chain 97) · viem · React · Cloud Run · Cloudflare Pages                                                                    |
| Headline    | The services' logs tied 18 of 18 payments to their deposit without Amnesia, and 0 of 6 through it                                                                                                    |
| Agents      | It pays an AI agent by its number in BNB Chain's ERC-8004 registry, at an address made for that one payment, so the chain does not show that the agent was paid                                      |
| Mainnet     | The same client reads 0xbow's production pool, ASP and relayer on BNB Chain through Nym, in three recorded runs ([§6](docs/ROUTING_REPORT.md#6-the-same-client-on-bnb-chain-mainnet))                |

[For judges](#for-judges) · [See it work](#see-it-work) · [How it works](#how-it-works) · [Evidence](#evidence) · [Run it](#run-it) · [Routing report](docs/ROUTING_REPORT.md)

## For judges

| Criterion                                       | Where it is answered                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Nym**: network-flow coverage (30 %)           | [Routing report §1](docs/ROUTING_REPORT.md#1-every-outbound-flow): every flow with its route, every clearnet exception explained. Checked from the services' side too: over six payments the client sent the RPC, the ASP, the relayer and the faucet 656 requests and they logged 656, all from listed Nym exits ([§1](docs/ROUTING_REPORT.md#checked-from-the-services-side)), and in a payment on the public page 100 and 100 ([§3](docs/ROUTING_REPORT.md#which-address-named-what)). Checked from outside the browser: an agent was paid from a container whose [firewall](scripts/nym-only.sh) lets out only the page's host and Nym ([§3](docs/ROUTING_REPORT.md#every-packet-recorded-outside-the-browser)). Classifier: [`packages/mixnet/src/flows.ts`](packages/mixnet/src/flows.ts#L213-L262). One routed `fetch` for the SDK and viem: [`routed-fetch.ts`](packages/mixnet/src/routed-fetch.ts#L125-L232), [`sdk.ts`](packages/mixnet/src/sdk.ts#L214-L276) |
| **Nym**: routing report (25 %)                  | [`docs/ROUTING_REPORT.md`](docs/ROUTING_REPORT.md): echo address with and without Nym from twelve runners; six bypass layers, with a [control](results/browser/control.json) in which the same 31 attempts all go through without them; a [packet capture of a whole payment](docs/ROUTING_REPORT.md#every-packet-recorded-outside-the-browser) behind that firewall; latency for ten wallet flows, the echo probe and the three requests of paying an agent on testnet, and for eight flows on BNB Chain mainnet. Generated from [`results/`](results) by [`harness/src/routing-report.ts`](harness/src/routing-report.ts)                                                                                                                                                                                                                                                                                                                                              |
| **Nym**: end to end on BNB Chain (25 %)         | The [live wallet](https://amnesia-wallet.pages.dev). Recorded runs on the public page: [an agent paid by its number](results/browser/live-agent.json), [a payment to a new address](results/browser/live-payment.json), [one to another pool account](results/browser/live-transfer.json), [a deposit taken back](results/browser/live-exit.json) with a ragequit, and [a payment held](results/browser/live-hold.json) until three deposits from other accounts had come in. The same client against the production pool on mainnet: [`results/mainnet/`](results/mainnet). 24 experiment payments with their BSC testnet transactions: [`results/linkage/sessions/`](results/linkage/sessions)                                                                                                                                                                                                                                                                         |
| **Nym**: use of the BNB stack (20 %)            | BNB Chain's agent registry, ERC-8004, [looked up by number](packages/wallet/src/agents.ts#L176-L180) over Nym, with the keys for one-time addresses in the agent's own record. MegaFuel, BNB Chain's paymaster, [pays for a test agent's registration](packages/wallet/src/register.ts#L56-L87) from an account with no BNB. Privacy Pools v2 [deployed on BSC testnet](#deployed-on-bsc-testnet), all 39 contracts [verified on Sourcify](docs/CONTRACTS.md), with a BEP-20 test dollar. Every signed transaction goes to three of BNB Chain's own nodes and a fourth at once ([`broadcast.ts`](services/gateway/src/broadcast.ts)). The production pool on BNB Chain mainnet, read through Nym ([`harness/src/mainnet.ts`](harness/src/mainnet.ts#L119-L183))                                                                                                                                                                                                          |
| **Privacy Pools**: real-world usefulness (30 %) | [Who it is for](#who-it-is-for)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **Privacy Pools**: use of v2 features (25 %)    | [How the SDK is used](#how-the-sponsors-are-used): Keystore registration, deposit, relayed withdrawal with change, a stealth payout announced in the same transaction, private transfer inside the pool, ragequit (taking an untouched deposit back), note approval from the ASP's association set, the SDK's transport hooks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **Privacy Pools**: user experience (20 %)       | One click starts it, with no wallet to connect. Three steps on one screen, with what each service saw beside them, a timer on each step, keys sealed under a passphrase with an encrypted backup file: [`apps/web/src/views/`](apps/web/src/views)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **Privacy Pools**: privacy design (15 %)        | [What stays private and what does not](#what-stays-private), the [linkage experiment](results/linkage/LINKAGE.md), and [what timing alone shows](#what-timing-alone-shows): measured, told to the user before each payment, and answered by a payment that waits for other deposits                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **Privacy Pools**: technical execution (10 %)   | 507 tests, decision core coverage 94.8 % of lines, 91.7 % of branches, seven browser tests with axe-core, CI on every push: [Evidence](#evidence)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

## See it work

<p align="center">
  <img src="docs/screen-yours.png" width="860" alt="After 300 test dollars went to agent 3640 by its number: the deposit end reached the services from one Nym exit, drawn in red, the paying end from another, drawn in blue, and no paying-end request names the depositor. The agent found the money at a one-time address with its own keys. Below, what stays public on the chain: both amounts, both times, and the agent's number and wallet, but not that it was paid.">
</p>

That payment, which the film follows too, is [on BSC testnet](https://testnet.bscscan.com/tx/0xf3b98c9f432f59012713d023ec4c81666bba020b690ee13a195dfcaf591a388d): a transfer to an address nobody
had used before, and an announcement that means something to agent 3640 only.

1. Open [amnesia-wallet.pages.dev](https://amnesia-wallet.pages.dev). The first screen shows three real payments
   from the experiment: the same payment over the plain network, over two Nym tunnels with the SDK as shipped, and
   through Amnesia. Each square is one request a service logged; its colour is the address the service saw.
2. **Receive the payment.** One click. The keys are saved in the browser sealed under a passphrase, which the page suggests. A first tunnel
   opens, and the faucet pays 1,250 test dollars and a little test BNB to a fresh account created in the browser.
3. **Deposit.** The deposit is proved on the device and sent through the tunnel. The ASP approves it about 30
   seconds later.
4. **Open the paying end.** A second tunnel opens with its own Nym identity. It finds the money from the keys alone,
   by scanning the pool from its first block.
5. **Pay.** Press **Make a test agent**: a new account with no BNB gets a number in BNB Chain's registry, and the payment goes to that number.
   Or use a new address. Then review: the quote gives the relayer's fee and the timing, how many deposits reached
   the pool since yours. Pay, or **wait for 3 more deposits**: the page holds the payment and counts them for you.
   The agent then finds its money with its own keys, on a tunnel of its own.
   The right side then reads the services' own logs back through your tunnels and says
   whether they can join the two ends, and what timing alone still shows.
   Or, before paying, **take the deposit back**: a ragequit through the deposit's own tunnel returns it to the
   account that made it, the way out if the ASP never approves a deposit.
6. **Can anything go around the tunnel?** One button tries seven browser APIs against the RPC, the ASP and the
   relayer, from the page and from the worker that holds the tunnel. A refusal counts only when it is proven.

On the public page, a payment to a new address takes about three minutes (171 seconds in the [recorded run](results/browser/live-payment.json)), and one to an agent the page has just registered four to five, depending on the Nym exits. Each step shows its time against that run. In the experiment the same payment took 112 s on the plain network (the ASP's 30-second approval, the proofs and the blocks) and 194 s through Amnesia: the mixnet adds about 80 s. The demo pays a minute after the deposit to keep the run short, and then timing alone points at the deposit: the quote says so before you pay, and the verdict after ([what timing shows](#what-timing-alone-shows)).

## Who it is for

A freelancer paid in USDT on BNB Chain. Her clients know her address, so they can read her balance and every
other client's payments. She deposits into Privacy Pools at 09:12 and pays her supplier from the pool at 18:40.
On chain the two ends are unlinked. In the RPC's log, the ASP's log and the relayer's log, both came from the
same home address. Amnesia is the wallet that leaves those logs nothing to join.

[BNB Chain's privacy documentation](https://docs.bnbchain.org/newl1/core-concepts/privacy/) names the gap: "Transaction submission can expose network metadata
independently of what the proof hides." Amnesia is a working answer on BSC today.

The supplier may also be an AI agent. Agents on BNB Chain have a number in a public registry (ERC-8004), and behind it a wallet
anyone can look up. That is handy for being found and bad for being paid: whoever pays that wallet adds a line to a list
of the agent's customers and prices that any competitor can read. Type the number into Amnesia, and when the agent publishes keys for it, the money goes to an address made for that one
payment, which only the agent can recognise as its own.

The network side of this is moving. On 31 December 2026 0xbow [switched its own wallet to its own Tor client](https://github.com/0xbow-io/privacy-pools-website-v2/pull/224),
and [announced](https://0xbow.io/blog/pqai-update-for-privacy-pools) a second check for Privacy Pools v2, for which the wallet will send the private details of each transaction, encrypted,
to one more service. A new network address is the first half of the answer. The second is what the requests say, and with the SDK as
shipped they [name the depositor](#can-the-services-tie-a-payment-to-its-deposit) through any tunnel.

## How it works

<p align="center">
  <img src="docs/architecture.png" width="760" alt="Architecture. In the browser, the deposit end and the paying end each run in a Web Worker with the Privacy Pools v2 SDK, and a third worker looks agents up. Each leaves through its own Nym tunnel with its own exit. The gateway on Cloud Run hosts the RPC front, the ASP, the 0xbow relayer, a faucet and an echo service, and logs every request's source tag. MegaFuel, BNB Chain's gas sponsor, registers test agents. The pool and the agent registry are on BSC testnet. Only the page, its circuit files and Nym's node directory travel on the clearnet.">
</p>

- **Two ends, two tunnels, and a third for an agent.** The deposit end and the paying end run in separate Web Workers, each with its own
  `mix-fetch` tunnel and Nym identity. The page checks the exit each end reports and opens a new tunnel when both
  ends would leave through the same one; it never pays through a shared exit.
- **Every request through one routed `fetch`.** The SDK's `withHttpClient` and `withRpcInteractor` hooks and viem's
  `fetchFn` all lead to [`createRoutedFetch`](packages/mixnet/src/routed-fetch.ts#L125-L232), which classifies each request
  into one of 21 kinds of flow (19 kinds of service request, the circuit files, and "other" for anything unknown),
  records it and sends it through the tunnel. Besides the page itself and Nym's own hosts, only the circuit files, from the page's own origin, take another path ([exception 2](docs/ROUTING_REPORT.md#clearnet-exceptions)).
- **The paying end never names the depositor.** Before each proof the SDK reads `nullifyingKeys(owner)` and
  `viewingKeys(owner)` from the Keystore, so the paying end tells the RPC which account deposited. Amnesia answers
  those two reads on the device ([`PrivateRpcInteractor`](packages/mixnet/src/sdk.ts#L214-L276)) and refuses any request
  whose text names the depositing account.
- **An agent is paid at an address nobody can look up.** The registry record of an agent can hold a stealth
  meta-address (ERC-5564), and the wallet makes a one-time address from it
  ([`agents.ts`](packages/wallet/src/agents.ts#L176-L180)). The relayer pays it and announces it in the same transaction. The SDK's session has no call
  for that, so the wallet's HTTP client [adds the announcement](packages/mixnet/src/sdk.ts#L87-L94) to the withdrawal the SDK has proved.
- **The paying end never says who the agent is.** A wallet that looked up agent 3632 and then paid a fresh address would
  tell the services whose address it is. The lookup therefore leaves through a third tunnel, and the paying end refuses any request
  that names the agent's public wallet.
- **No request points back at the deposit.** Note scans start at the pool's deployment block, and a relayed
  payment is confirmed from the pool's events over the last 40 blocks, the read any client following the chain
  makes, never by asking for its hash. The paying end's requests carry what a payment needs: the recipient and
  the amount.
- **Keys sealed at rest.** The keys, the deposit and the payments are saved in the browser encrypted under the
  person's passphrase: PBKDF2-SHA-256 with 600,000 rounds stretches it into an AES-256-GCM key, with the browser's
  own Web Crypto ([`apps/web/src/lib/vault.ts`](apps/web/src/lib/vault.ts#L68-L79)). Nothing is saved before a passphrase is
  chosen. The backup file is the same sealed record and opens with the passphrase alone.
- **A payment can wait for company.** The chain shows when a deposit and a payment happen, and only other people's
  deposits can hide yours in between. The quote counts them, with the same request every visitor sends, and can hold
  the payment until three more have come in ([`timing.ts`](apps/web/src/lib/timing.ts#L70-L80)). After a payment, the verdict
  says where your deposit stands among the last ones before it.
- **A silent exit does not freeze the wallet.** Nym exits sometimes stop answering. Over the experiment's 2,276 answers,
  a healthy tunnel was never quiet for more than 15 seconds, so after 18 the wallet drops the tunnel, and a step that
  only reads starts again on a new one by itself ([`routed-fetch.ts`](packages/mixnet/src/routed-fetch.ts#L125-L232)). The wallet
  never sends a relay twice, because the first copy may have arrived. A signed transaction can be repeated, and the gateway does it, to the
  chain's nodes, for up to two minutes, until a block has it ([`broadcast.ts`](services/gateway/src/broadcast.ts)): the chain takes the same one only once.
- **The tunnel is the only way to a service.** A Content-Security-Policy and a guard on `fetch`, XHR, WebSocket, EventSource
  and beacons keep the page on its own origin, and no WebRTC peer connection can be opened. In each worker the guard
  is installed before any other module loads; the worker reaches Nym's hosts and its entry gateway only while its
  tunnel is set up, then its own origin only.

### What I built for this hackathon

| Reused                                                                   | Built                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Privacy Pools v2 contracts, SDK 1.1.0 and relayer, from 0xbow's monorepo | A BSC testnet deployment of Privacy Pools v2 and its one-command deploy ([`harness/src/deploy-testnet.ts`](harness/src/deploy-testnet.ts)); 0xbow runs v2 on BNB Chain mainnet ([deployments](https://docs.privacypools.com/deployments/bnb)) |
| `@nymproject/mix-fetch` 3.1.2                                            | The mixnet transport for the SDK, per-end tunnels, the guard and the depositor refusal ([`packages/mixnet`](packages/mixnet))                                                                                                                 |
|                                                                          | The wallet page ([`apps/web`](apps/web)), the gateway with its index, its ASP (approves each deposit after 30 seconds and publishes the association-set root) and provider log ([`services/gateway`](services/gateway))                       |
|                                                                          | The linker, the linkage experiment and the routing report ([`packages/linker`](packages/linker), [`harness`](harness))                                                                                                                        |

## How the sponsors are used

| Product                                  | Where                                                                                                                                            | What for                                                                                                                                                                 |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Nym `mix-fetch`                          | [`packages/mixnet/src/tunnel.ts`](packages/mixnet/src/tunnel.ts)                                                                                 | One tunnel per end of a payment, in the browser's workers and in Node for the experiment                                                                                 |
| Nym node directory                       | [`services/gateway/src/nym-exits.ts`](services/gateway/src/nym-exits.ts)                                                                         | The echo service says whether a source address is a Nym exit                                                                                                             |
| Privacy Pools v2 SDK: Keystore           | [`harness/src/payment.ts`](harness/src/payment.ts), [`apps/web/src/worker/carry.ts`](apps/web/src/worker/carry.ts)                               | `registerKeystore`, `isKeystoreRegistered`                                                                                                                               |
| Privacy Pools v2 SDK: deposit            | same                                                                                                                                             | `prepareDeposit` (with its BEP-20 approval), `executeDeposit`                                                                                                            |
| Privacy Pools v2 SDK: discovery          | same                                                                                                                                             | `discoverNotes` from the deployment block, `exportAccount`, note approval from the ASP's association set                                                                 |
| Privacy Pools v2 SDK: relayed withdrawal | same                                                                                                                                             | `prepareWithdraw` with a partial amount (the change stays in the pool), `relayWithdraw`, optional BNB top-up for the recipient                                           |
| Privacy Pools v2 SDK: stealth payout     | [`packages/wallet/src/agents.ts`](packages/wallet/src/agents.ts#L176-L180), [`packages/mixnet/src/sdk.ts`](packages/mixnet/src/sdk.ts#L214-L276) | `deriveStealthAddress`, `scanAnnouncement` and the relayer's `relay-and-announce`: an agent is paid at a one-time address, and finds it with its own keys                |
| Privacy Pools v2 SDK: private transfer   | [`apps/web/src/worker/carry.ts`](apps/web/src/worker/carry.ts)                                                                                   | `prepareTransfer` and `relayTransfer` when the recipient has a pool account                                                                                              |
| Privacy Pools v2 SDK: ragequit           | same                                                                                                                                             | `prepareRageQuit` and `executeRageQuit`: an untouched deposit goes back to the account that made it, through its own tunnel ([live run](results/browser/live-exit.json)) |
| Privacy Pools v2 SDK: transport hooks    | [`packages/wallet/src/session.ts`](packages/wallet/src/session.ts#L124-L206)                                                                     | `withHttpClient` and `withRpcInteractor` carry every request over the mixnet without forking the SDK                                                                     |
| Privacy Pools v2 contracts               | [`deploy/deployments/bsc-testnet.json`](deploy/deployments/bsc-testnet.json)                                                                     | Entrypoint, pool, Keystore, ASP registry and relay on chain 97                                                                                                           |
| BNB Chain agent registry (ERC-8004)      | [`packages/wallet/src/agents.ts`](packages/wallet/src/agents.ts#L176-L180)                                                                       | An agent's wallet, name and stealth keys, read by its number. An agent without such keys there can publish them in ERC-6538                                              |
| MegaFuel, BNB Chain's paymaster          | [`packages/wallet/src/register.ts`](packages/wallet/src/register.ts#L56-L87)                                                                     | Pays the gas of a test agent's registration, sent over Nym by an account that holds no BNB                                                                               |
| BNB Chain                                | [`services/gateway`](services/gateway), [`contracts`](contracts)                                                                                 | BSC testnet, a BEP-20 test dollar, history from `bsc-prebsc-dataseed.bnbchain.org`                                                                                       |

### Deployed on BSC testnet

| Contract             | Address                                                                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Entrypoint           | [`0x7dec99C1d29AbE07ED79d8678C56471C2564ccF2`](https://testnet.bscscan.com/address/0x7dec99C1d29AbE07ED79d8678C56471C2564ccF2) |
| Pool                 | [`0x2829ad1C830Ab490B18eED9AaB7F46d8519B0ABe`](https://testnet.bscscan.com/address/0x2829ad1C830Ab490B18eED9AaB7F46d8519B0ABe) |
| Keystore             | [`0x9370F4837ac8fc7847A358fc16FaaD827D4e2290`](https://testnet.bscscan.com/address/0x9370F4837ac8fc7847A358fc16FaaD827D4e2290) |
| ASP registry         | [`0x228a05f1DEec5d23cf753F74e797615DecBdFaEa`](https://testnet.bscscan.com/address/0x228a05f1DEec5d23cf753F74e797615DecBdFaEa) |
| Relay                | [`0x33A55a8E365A6271302eA20F134d174786F219DF`](https://testnet.bscscan.com/address/0x33A55a8E365A6271302eA20F134d174786F219DF) |
| Access router        | [`0xd59943fc96eE7a16Bf9C24292eAB111ce8D4a8A5`](https://testnet.bscscan.com/address/0xd59943fc96eE7a16Bf9C24292eAB111ce8D4a8A5) |
| Test dollar (BEP-20) | [`0x1F61D90c71234a5735717c782EF5e6Fd9AE9fa17`](https://testnet.bscscan.com/address/0x1F61D90c71234a5735717c782EF5e6Fd9AE9fa17) |

The source of all 39 contracts, the proxies, the code behind them and the proof verifiers, is published on Sourcify, each an exact
match with what runs on chain: [`docs/CONTRACTS.md`](docs/CONTRACTS.md).

## What stays private

| Item                                                    | Who can see it                                          | What Amnesia does                                                                                                                                                      |
| ------------------------------------------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Deposit address, amount and time                        | Everyone, on chain                                      | Shown to the user after each payment, under "Still public on the chain"                                                                                                |
| Recipient, amount and time of a payment to an address   | Everyone, on chain                                      | Same. A payment to another pool account stays inside the pool, though the RPC (one key read) and the relayer see that account                                          |
| Which deposit paid                                      | Nobody, on chain                                        | The pool's zero-knowledge proof                                                                                                                                        |
| Which agent was paid                                    | Nobody, on chain, when the agent publishes stealth keys | A one-time address, which only the agent's keys recognise. An agent without keys is paid at its public wallet, and the quote says so first                             |
| Which agent was paid, from the requests                 | The RPC, the relayer                                    | The registry lookup leaves through a third tunnel, and the paying end refuses to name the agent's public wallet. The lookup and the payment are still seconds apart    |
| Which deposit paid, from the source address             | The RPC, the ASP, the relayer                           | Two Nym tunnels, two exits, checked                                                                                                                                    |
| Which deposit paid, from the request content            | The RPC                                                 | Key reads answered on the device; requests naming the depositor refused                                                                                                |
| Which deposit paid, from scan ranges or receipt polling | The RPC                                                 | Note scans start at the deployment block; confirmations from the pool's recent events, never by hash                                                                   |
| Which deposit paid, from timing and amount              | Anyone reading the chain                                | The quote counts the deposits since yours and can hold the payment for three more; the verdict after it says where yours stands ([measured](#what-timing-alone-shows)) |
| Your keys and payments, saved in the browser            | Anyone who can read its storage                         | Sealed under your passphrase                                                                                                                                           |
| Your own address, when you open the page                | The page host, Nym's directory and its entry gateways   | The same files for every visitor. On testnet I run both the page and the services: serve the page yourself ([Run it](#run-it)) to keep them apart                      |

## Evidence

### Can the services tie a payment to its deposit?

Each payment ran on its own GitHub runner, so on its own network address (the seven plain-network payments came
from seven different source tags), through the
[linkage experiment](.github/workflows/linkage.yml). The gateway logged every request. The
[linker](packages/linker/src/link.ts#L75-L107) then tried to tie each payment to its deposit from those logs alone.

| How the payment reached the services | Payments | Tied to the right deposit by the logs alone | Not tied | Deposits still possible, mean | What tied them                                                    |
| ------------------------------------ | -------: | ------------------------------------------: | -------: | ----------------------------: | ----------------------------------------------------------------- |
| Plain network                        |        7 |                                           7 |        0 |                             1 | the faucet drip, the paying end's key reads, the broadcast sender |
| One Nym tunnel for both ends         |        4 |                                           4 |        0 |                             1 | the same three, all from one exit                                 |
| Two Nym tunnels, the SDK as shipped  |        7 |                                           7 |        0 |                             1 | the paying end's key reads, which name the depositor              |
| **Amnesia**                          |    **6** |                                       **0** |    **6** |                      **26.3** | nothing                                                           |

Two tunnels hide the address and still link every payment: before each proof the SDK reads the depositing
account's keys from the RPC, so the paying end names the depositor. Amnesia answers those reads on the device.
"Deposits still possible" counts the deposits made before the payment that the logs do not rule out; timing,
public on chain, narrows them further (below). Payments that failed before
the recipient was paid are not scored, and a fourth batch ran only Amnesia and two-tunnel payments, so the setups
have unequal counts.

### What timing alone shows

The chain shows when each deposit and each payment happened, and the experiment paid a minute or two after each
deposit. With no logs at all, betting on the last deposits before a payment finds the right one:

| How the payment reached the services | Payments | Deposit to payment, median | The right deposit was the last one | Among the last three |
| ------------------------------------ | -------: | -------------------------: | ---------------------------------: | -------------------: |
| Plain network                        |        7 |                       56 s |                                  3 |                    7 |
| One Nym tunnel for both ends         |        4 |                       88 s |                                  0 |                    4 |
| Two Nym tunnels, the SDK as shipped  |        7 |                       81 s |                                  6 |                    7 |
| **Amnesia**                          |    **6** |                   **83 s** |                              **3** |                **6** |

Amnesia takes the network out of the join; it cannot make a payment one minute after a lone deposit look like
anything else. Striking out the deposits the logs already tied to other payments leaves 13.7 open on average, not
26.3 (an observer's bet: in v2 a deposit that paid once can pay again from its change). Other people's deposits in
between are what hide a payment in time. Computed by [`scoreTiming`](packages/linker/src/link.ts#L168-L189) from the same chain
view.

How long should someone wait, then? 0xbow's production pool on BNB Chain has a public history, so I measured it there:
244 deposits from September to December 2026.

| Wait before paying | Later deposits in the same asset, median | Deposits nobody followed, in any asset |
| ------------------ | ---------------------------------------: | -------------------------------------: |
| An hour            |                                        0 |                                   55 % |
| A day              |                                        1 |                                   10 % |
| Two days           |                                        3 |                                    5 % |
| A week             |                                        7 |                              under 1 % |

An hour feels careful, and on the real pool it usually hides nothing. Three more deposits in the same asset take 43
hours to come in, at the median. So the habit that protects someone is to deposit on the day they are paid, and pay from the pool later. For a payment
that cannot wait that long the quote says what it gives away, and for one that can, the wallet waits for deposits
instead of minutes: press
**Wait for 3 more deposits**, and the page counts them and tells you when to pay.
([§5](docs/ROUTING_REPORT.md#5-what-the-services-can-still-link), from [`results/mainnet/`](results/mainnet))

Full scores, the facts that tied each payment and latency per flow: [`results/linkage/LINKAGE.md`](results/linkage/LINKAGE.md).
Reproduce the scoring from the committed logs: `pnpm --filter @amnesia/harness linkage results/linkage`.

### Routing

The echo service's view from twelve fresh GitHub runners, each asking over the plain network and then through a new
Nym tunnel: twelve runner addresses on the plain network, and through Nym twelve different addresses, every one a listed exit
([§2](docs/ROUTING_REPORT.md#2-source-address-plain-network-against-the-mixnet)). The first three:

| Runner | Plain network: address seen | Listed Nym exit? | Through Nym: address seen | Listed Nym exit? |
| -----: | --------------------------- | ---------------- | ------------------------- | ---------------- |
|      1 | 20.64.183.36                | no               | 185.100.84.191            | yes              |
|      2 | 52.224.247.69               | no               | 51.159.103.135            | yes              |
|      3 | 135.119.237.89              | no               | 85.17.180.17              | yes              |

- **Bypass.** On the public page, 31 of 31 attempts to reach the RPC, the ASP or the relayer around the tunnel were
  refused before leaving the browser, each refusal proven by the guard's own error or a policy-violation report. In the
  [control](results/browser/control.json), the same attempts from a page without the guard and the policy went through, 31 of 31
  ([§3](docs/ROUTING_REPORT.md#3-bypass-detection-and-prevention)). CI repeats the page half on every push.
- **Firewall and packets.** An agent was paid on the public page from a container behind a [firewall](scripts/nym-only.sh) that lets out only the
  page's host, the Nym directory and the nodes it lists. `tcpdump`, outside the browser, recorded all 130,686 packets: none went to the services, and the
  browser never looked up their names ([§3](docs/ROUTING_REPORT.md#every-packet-recorded-outside-the-browser)).
- **Both ends of the wire.** In that payment the wallet sent the RPC, the ASP, the relayer and the faucet 100 requests, and they logged 100, every one
  from a listed Nym exit. Over the six payments of the experiment it was 656 and 656 ([§1](docs/ROUTING_REPORT.md#checked-from-the-services-side)). In their log, the deposit's address named the depositor and nothing else, the paying address named the
  payment and nothing else, and the agent was named from a third ([§3](docs/ROUTING_REPORT.md#which-address-named-what)).
- **Latency.** Through Amnesia an RPC read takes 869 ms at the median against 198 ms on the plain network, a relayer
  submission 2.4 s against 1.7 s, and a whole payment 194 s against 112 s
  ([§4](docs/ROUTING_REPORT.md#4-latency-plain-network-against-the-mixnet)).
- **Mainnet.** The same client also reads the production pool on BNB Chain through Nym: a scan of the whole pool, the
  association set and a fee quote from 0xbow's relayer, over 57 requests in three runs. The accounts are new and
  empty, so it only reads ([§6](docs/ROUTING_REPORT.md#6-the-same-client-on-bnb-chain-mainnet)).

### Tests

507 unit and integration tests, in random order, and 7 browser tests, all run in CI with 0 skipped. Decision core
coverage: 94.8 % of lines, 91.7 % of branches over 21 modules (CI fails under 85 % of lines). Every package and module: [`docs/TESTS.md`](docs/TESTS.md), and the summary of each CI run.

```bash
pnpm install && pnpm build && pnpm test:ci && node scripts/test-summary.mjs
pnpm --filter @amnesia/web build && pnpm --filter @amnesia/web exec playwright install chromium && pnpm --filter @amnesia/web e2e
```

| Claim                                                                                                               | Code                                                                                                                 | Test                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Every request to a service is classified into a flow                                                                | [`flows.ts`](packages/mixnet/src/flows.ts#L213-L262)                                                                 | [`flows.test.ts`](packages/mixnet/test/flows.test.ts)                                                                        |
| A read the mixnet dropped is sent again; a relay never is                                                           | [`routed-fetch.ts`](packages/mixnet/src/routed-fetch.ts#L125-L232), [`sdk.ts`](packages/mixnet/src/sdk.ts#L214-L276) | [`transport.test.ts`](packages/mixnet/test/transport.test.ts)                                                                |
| The paying end answers the owner key reads on the device                                                            | [`sdk.ts`](packages/mixnet/src/sdk.ts#L214-L276)                                                                     | [`depositor.test.ts`](packages/mixnet/test/depositor.test.ts)                                                                |
| A request that names the depositor is refused                                                                       | [`routed-fetch.ts`](packages/mixnet/src/routed-fetch.ts#L125-L232)                                                   | [`depositor.test.ts`](packages/mixnet/test/depositor.test.ts)                                                                |
| Relayed payments are confirmed without naming their hash                                                            | [`sdk.ts`](packages/mixnet/src/sdk.ts#L214-L276)                                                                     | [`receipt.test.ts`](packages/mixnet/test/receipt.test.ts)                                                                    |
| The guard refuses fetch, XHR, WebSocket, EventSource and beacons to other origins, and every WebRTC peer connection | [`guard.ts`](packages/mixnet/src/guard.ts#L58-L163)                                                                  | [`guard.test.ts`](packages/mixnet/test/guard.test.ts), [`page.e2e.ts`](apps/web/e2e/page.e2e.ts)                             |
| The page loads from its own origin only, and axe-core finds no WCAG 2.1 A or AA violation                           | [`_headers`](apps/web/public/_headers)                                                                               | [`page.e2e.ts`](apps/web/e2e/page.e2e.ts)                                                                                    |
| The linker ties a payment to its deposit when the logs share a source                                               | [`link.ts`](packages/linker/src/link.ts#L75-L107)                                                                    | [`packages/linker/test`](packages/linker/test)                                                                               |
| The page's verdict follows the services' logs                                                                       | [`verdict.ts`](apps/web/src/lib/verdict.ts#L60-L74)                                                                  | [`verdict.test.ts`](apps/web/test/verdict.test.ts)                                                                           |
| Wallet transactions carry a gas margin                                                                              | [`session.ts`](packages/wallet/src/session.ts#L124-L206)                                                             | [`wallet.test.ts`](packages/wallet/test/wallet.test.ts)                                                                      |
| A route silent for 18 seconds fails every waiting read at once, and never cuts a relay or a broadcast short         | [`routed-fetch.ts`](packages/mixnet/src/routed-fetch.ts#L125-L232)                                                   | [`transport.test.ts`](packages/mixnet/test/transport.test.ts)                                                                |
| A held payment is ready only once three other deposits have come in after the wait began                            | [`timing.ts`](apps/web/src/lib/timing.ts#L70-L80)                                                                    | [`timing.test.ts`](apps/web/test/timing.test.ts), [`steps.test.tsx`](apps/web/test/steps.test.tsx)                           |
| "About two days" is what the production pool's history shows                                                        | [`results/mainnet/`](results/mainnet)                                                                                | [`timing.test.ts`](apps/web/test/timing.test.ts), [`mainnet.test.ts`](harness/test/mainnet.test.ts)                          |
| The page's host wakes the gateway with a request that carries nothing of the visit                                  | [`wake.js`](deploy/pages/wake.js)                                                                                    | [`wake.test.ts`](apps/web/test/wake.test.ts)                                                                                 |
| A gateway that stops while it reads the chain resumes without repeating or losing an event                          | [`indexer.ts`](services/gateway/src/indexer.ts#L173-L188)                                                            | [`indexer.test.ts`](services/gateway/test/indexer.test.ts)                                                                   |
| The faucet and the approvals keep going when one of their transactions is never mined                               | [`operator.ts`](services/gateway/src/operator.ts)                                                                    | [`operator.test.ts`](services/gateway/test/operator.test.ts)                                                                 |
| A transaction gets through when a public node is full or drops it, and leaves nothing waiting behind it             | [`broadcast.ts`](services/gateway/src/broadcast.ts), [`operator.ts`](services/gateway/src/operator.ts)               | [`broadcast.test.ts`](services/gateway/test/broadcast.test.ts), [`operator.test.ts`](services/gateway/test/operator.test.ts) |
| No two tunnels of a payment leave through one exit, the agent's included                                            | [`exits.ts`](apps/web/src/lib/exits.ts)                                                                              | [`exits.test.ts`](apps/web/test/exits.test.ts)                                                                               |
| An agent is paid at a new address each time, which its own keys find and no others do                               | [`agents.ts`](packages/wallet/src/agents.ts#L176-L180)                                                               | [`agents.test.ts`](packages/wallet/test/agents.test.ts)                                                                      |
| The announcement goes out with the withdrawal it belongs to, and with no other                                      | [`sdk.ts`](packages/mixnet/src/sdk.ts#L214-L276)                                                                     | [`announce.test.ts`](packages/mixnet/test/announce.test.ts)                                                                  |
| A test agent's registration is signed at a gas price of zero, and only when the sponsor has agreed to pay           | [`register.ts`](packages/wallet/src/register.ts#L56-L87)                                                             | [`agents.test.ts`](packages/wallet/test/agents.test.ts)                                                                      |
| No address in the services' log names two of the depositor, the agent and the payment                               | [`who-named.ts`](harness/src/who-named.ts)                                                                           | [`who-named.test.ts`](harness/test/who-named.test.ts)                                                                        |
| The packet capture would show a request that went around the tunnel                                                 | [`wire.ts`](harness/src/wire.ts)                                                                                     | [`wire.test.ts`](harness/test/wire.test.ts)                                                                                  |
| The routing report's tables come from the saved runs                                                                | [`routing-report.ts`](harness/src/routing-report.ts)                                                                 | [`routing-report.test.ts`](harness/test/routing-report.test.ts)                                                              |

> [!IMPORTANT]
> Payments run on BSC testnet with test dollars and test BNB: the pool, the relayer and the ASP are the ones listed
> above, and the ASP approves every deposit after 30 seconds. The mainnet runs read the production pool.

## Run it

Node 22 or later and pnpm 10. No keys are needed for anything below.

```bash
git clone https://github.com/Marc-Dvci/amnesia && cd amnesia
corepack enable && pnpm install && pnpm build
pnpm test                                              # unit and integration tests, no network
```

**The wallet page on your machine, against the live testnet gateway:**

```bash
pnpm --filter @amnesia/web circuits                    # 56 MB of circuit files, checked against the SDK's SHA-256
pnpm --filter @amnesia/web build && pnpm --filter @amnesia/web preview   # http://127.0.0.1:4173
```

**One private payment from the command line,** in any of the four setups (`direct`, `one-tunnel`, `two-tunnels`,
`amnesia`):

```bash
pnpm --filter @amnesia/harness circuits .circuits https://amnesia-wallet.pages.dev/circuits
CIRCUITS_DIR=$PWD/.circuits pnpm --filter @amnesia/harness rehearse \
  deploy/deployments/bsc-testnet.json deploy/deployments/bsc-testnet.services.json amnesia
```

**The linkage experiment:** start the [workflow](.github/workflows/linkage.yml), copy the gateway's log out while it
runs, put its session files in `<dir>/sessions/`, then score:

```bash
gh workflow run linkage.yml -f rounds=2 -f batch=b5
pnpm --filter @amnesia/harness collect deploy/deployments/bsc-testnet.services.json <dir> 60
pnpm --filter @amnesia/harness linkage <dir>
```

**An agent registered and looked up over both routes** (MegaFuel pays, nothing to fund):

```bash
pnpm --filter @amnesia/harness agent deploy/deployments/bsc-testnet.json deploy/deployments/bsc-testnet.services.json agent.json
```

**The echo comparison:** `pnpm --filter @amnesia/harness echo deploy/deployments/bsc-testnet.services.json`.

**The production pool on BNB Chain, read over both routes** (about two minutes, no money involved):

```bash
pnpm --filter @amnesia/harness mainnet deploy/deployments/bsc-mainnet.json deploy/deployments/bsc-mainnet.services.json
```

**The gateway image** (RPC front, ASP, relayer, faucet, echo): `docker build -f deploy/Dockerfile -t amnesia-gateway .`,
then see [`deploy/cloudrun.sh`](deploy/cloudrun.sh) for its settings.

## Layout

| Folder                                 | What it holds                                                                                                       |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| [`apps/web`](apps/web)                 | The wallet page: React, one Web Worker per end of a payment                                                         |
| [`packages/mixnet`](packages/mixnet)   | Mixnet transport, flow classifier, recorder, guard, SDK hooks                                                       |
| [`packages/wallet`](packages/wallet)   | Keys, deployment record, the Privacy Pools session over a routed `fetch`                                            |
| [`packages/linker`](packages/linker)   | Ties withdrawals to deposits from provider logs                                                                     |
| [`services/gateway`](services/gateway) | RPC front with a pool index, ASP, relayer front, faucet, echo, provider log                                         |
| [`harness`](harness)                   | Testnet deploy, payments from the command line, the experiment, the routing report                                  |
| [`contracts`](contracts)               | The BEP-20 test dollar                                                                                              |
| [`results`](results)                   | The experiment's sessions and logs, echo readings, live browser runs, the packet capture, agent runs, mainnet reads |
| [`docs`](docs)                         | Routing report, figures                                                                                             |

## Licence

MIT, see [LICENSE](LICENSE). The Privacy Pools v2 contracts, SDK and relayer are 0xbow's, used as published under
their own licences. The gateway image builds the relayer from 0xbow's repository at a pinned commit, with one small
patch for chain 97 ([`deploy/relayer-chain97.patch`](deploy/relayer-chain97.patch)).
