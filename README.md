[![make.fun](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/dengjunqian2/btc-scalp-race/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/dengjunqian2/btc-scalp-race/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)
# btc-scalp-race — core-and-sleeve cbBTC scalper

Entry for make.fun's "BTC scalp race on 1-minute bars" bounty
(`btc-race-4h-20261201-1000`, $100 pool, deadline 2026-12-02 18:00 Beijing).

## How it runs

```
node main.ts   # speaks agent-fun/bars-replay/v1 on stdin/stdout
```

`main.ts` is the whole strategy (Node 22, standard library only, plus the
kit's wire-protocol shim vendored unchanged under `vendor/`). The harness
sends one closed 1-minute bar per batch; every order fills at the next bar's
open, one minute later.

## The strategy

Two parts, both long-only, no leverage, no shorts:

1. **Core long (85% of equity).** Bought once, at the first tradeable bar,
   and never sold (the harness flattens it when the window ends). This is
   where the money comes from: on 1-minute bars Bitcoin's noise is far bigger
   than its drift, and every round trip costs roughly 15-26 bps in fees,
   slippage and pool impact. Chasing the noise loses money; holding the drift
   is the only durable profit on these bars.

2. **Sleeve ($125 round trips, paced).** The race requires at least 20
   trades, so a small sleeve trades a fixed round trip: buy $125, sell it on
   a +0.5% take-profit or after 10 bars at most, then wait 22 bars before
   the next one. The pace guarantees 21-22 trades in any 240-bar window,
   whatever the market does. The sleeve is sized so its value always stays
   far above the $100 minimum sell (it would take a 20% crash inside 10 bars
   to trap it), and the $150 of spare cash always covers the $125 buy.

## Why this shape

Measured on the kit's frozen 24-hour dev window (1,440 bars, BTC +2.9%):

- Buy-and-hold makes +$25.32 but only 2 trades — it fails the race's
  20-trade bar.
- Fast trend systems (EMA cross, breakout, moving-average rider) lose
  $40-230 to whipsaw: 1-minute noise is 7.5 bps per bar against a 0.2 bp
  average drift, so every signal flips constantly and each flip pays the
  round-trip cost.
- Mean-reversion dip-buying loses too: dips keep dipping more often than
  they snap back inside the cost.
- This bot: **net PnL +$11.27, 132 trades, max drawdown 3.32%** on the dev
  window (official `grade-local --driver process` result; two executions,
  action logs byte-identical), with 21-22 trades in every 240-bar block of
  the window, so the race guardrail holds in any 4h stretch. Fees $7.29;
  net PnL at 2x fees is still +$3.91.

## Files

| File | Role |
| --- | --- |
| `main.ts` | The entry (the strategy above). |
| `vendor/makefun-bars.ts` | The kit's bars-replay wire shim, byte-for-byte copy of the kit's `sdk/makefun-bars.ts`. |
| `README.md` | This file. |
| `LICENSE` | MIT. |

## Local grade

From inside the unpacked kit:

```
node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver process
```
