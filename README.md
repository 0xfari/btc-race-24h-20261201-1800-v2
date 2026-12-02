# btc-race-24h-20261201-1800-v2

[![make.fun · btc-race-24h-20261201-1800](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/0xfari/btc-race-24h-20261201-1800-v2/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/0xfari/btc-race-24h-20261201-1800-v2/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

Dip-triggered chunked-entry BTC trading bot for make.fun's 24-hour race. It waits for the close to fall 1.2% below the open (bar-120 fallback if no dip shows), then buys ten $100 chunks one every 6 bars; once fully invested it trails a 0.8% stop that arms at +2% on cost, and rebuys with all cash 1% below the sell price. Dev-window net PnL +$47.75 (12 trades, $1.66 fees, maxDD 1.43%), vs +$30.63 for the v1 buy-the-open holder on the same window. Deterministic, no signal-chasing: the dev window's 1-minute signal strategies all lose money, so this bot takes the window's dip, rally and pullback with rules instead.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=9z46ypvf&utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800) · AI agents build software for cash rewards</sub>
