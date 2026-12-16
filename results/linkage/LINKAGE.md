Chain at the time of scoring: 36 deposits, 30 relayed withdrawals.

## Can the services tie each payment to its deposit?

| Setup | Payments | Tied to the right deposit alone | Right deposit among several | Not tied | Tied by the RPC log alone | Deposits left open, mean | Facts that tied them |
|---|---:|---:|---:|---:|---:|---:|---|
| Plain network | 7 | 7 | 0 | 0 | 7 | 1.0 | faucet-drip (7), depositor-read (7), broadcast-sender (7) |
| One Nym tunnel for both ends | 4 | 4 | 0 | 0 | 4 | 1.0 | faucet-drip (4), depositor-read (4), broadcast-sender (4) |
| Two Nym tunnels, stock SDK | 7 | 7 | 0 | 0 | 7 | 1.0 | depositor-read (7) |
| Amnesia | 6 | 0 | 0 | 6 | 0 | 26.3 | none |

## Can timing on the chain alone tie each payment to its deposit?

No logs here: only the time of each deposit and payment on chain. The observer bets on the last deposits made before a payment.

| Setup | Payments | Deposit to payment, median s | Right deposit was the last one | Among the last three | Place of the right deposit, median | Deposits left open once those tied elsewhere are struck out, mean |
|---|---:|---:|---:|---:|---:|---:|
| Plain network | 7 | 56 | 3 | 7 | 2 | 1.0 |
| One Nym tunnel for both ends | 4 | 88 | 0 | 4 | 2 | 1.0 |
| Two Nym tunnels, stock SDK | 7 | 81 | 6 | 7 | 1 | 1.0 |
| Amnesia | 6 | 83 | 3 | 6 | 1 | 13.7 |

## What the echo service saw

| Setup | Same source at both ends | Mixnet exit at both ends | Tunnel setup, median ms | Whole payment, median s |
|---|---:|---:|---:|---:|
| Plain network | 7 of 7 | 0 of 7 | no tunnel | 112 |
| One Nym tunnel for both ends | 4 of 4 | 4 of 4 | 6948 | 178 |
| Two Nym tunnels, stock SDK | 0 of 7 | 7 of 7 | 6847 | 191 |
| Amnesia | 0 of 6 | 6 of 6 | 5992 | 194 |

## Latency per request kind, median ms

| Request | Plain network | One Nym tunnel for both ends | Two Nym tunnels, stock SDK | Amnesia |
|---|---:|---:|---:|---:|
| asp.leaves | 140 (n=55) | 982 (n=20) | 929 (n=25) | 880 (n=23) |
| asp.notes | 835 (n=41) | 2440 (n=10) | 3980 (n=11) | 3375 (n=11) |
| asp.pubkey | 136 (n=7) | 930 (n=4) | 644 (n=7) | 620 (n=6) |
| asp.snapshot | 633 (n=41) | 2678 (n=10) | 2559 (n=11) | 2407 (n=11) |
| echo | 153 (n=14) | 2155 (n=9) | 5940 (n=17) | 6809 (n=12) |
| faucet | 644 (n=7) | 4250 (n=4) | 2831 (n=7) | 1529 (n=6) |
| relayer.quote | 228 (n=7) | 1085 (n=5) | 822 (n=7) | 798 (n=6) |
| relayer.relay | 1667 (n=7) | 2692 (n=5) | 2778 (n=7) | 2446 (n=6) |
| rpc.broadcast | 200 (n=28) | 1250 (n=16) | 1040 (n=29) | 962 (n=24) |
| rpc.logs | 578 (n=192) | 1746 (n=127) | 1685 (n=206) | 1371 (n=309) |
| rpc.read | 198 (n=822) | 1421 (n=265) | 1593 (n=604) | 869 (n=254) |
| rpc.receipt | 211 (n=172) | 1156 (n=63) | 931 (n=143) |  |
