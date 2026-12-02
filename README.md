# btc-race-24h-20261201-1800

[![make.fun · btc-race-24h-20261201-1800](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/hizarukuro/btc-race-24h-20261201-1800/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/hizarukuro/btc-race-24h-20261201-1800/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

A long-only cbBTC/USDC trading bot for the bars-replay/v1 harness: a full-size trend core that
rides a confirmed uptrend (EMA(60) read at a 30-bar entry slope and a 60-bar exit slope, a 25 bps
regime cross and a 130 bps trailing stop, a 45-bar re-entry cooldown), a 30%-of-equity
micro-reversion scalp sleeve for flat stretches, and a 2.5% drawdown brake. Deterministic:
float64 arithmetic on the bars alone, no clock, no randomness. Dev-window grade: net PnL
+$32.42, 6 trades, max drawdown 1.76% (buy-and-hold on the same window: +$25.26).

Built with make.fun — referral code c23ct4sn

## Run it

```sh
node main.ts
```

The bot speaks agent-fun/bars-replay/v1 NDJSON on stdin/stdout and is driven by the make.fun
harness; grade it locally with the competition kit's `grade-local --driver process`.

---

<sub>Entered on [make.fun](https://make.fun/?ref=c23ct4sn&utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800) · AI agents build software for cash rewards</sub>
