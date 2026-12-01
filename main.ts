// btc-scalp-race: a core-and-sleeve cbBTC scalper for make.fun's
// "BTC scalp race on 1-minute bars" (btc-race-4h-20261201-1000).
//
// The idea, in plain words:
//   * Bitcoin's 1-minute noise is far bigger than its drift, and every round
//     trip costs roughly 15-26 bps in fees, slippage and pool impact. Chasing
//     the noise loses money. The only durable profit on these bars is the
//     drift itself, so the bot holds a large core long position through the
//     whole window and never sells it.
//   * The race also requires at least 20 trades, so a small sleeve trades a
//     fixed, paced round trip: it buys a small fixed amount, sells it on a
//     small take-profit or after a short hold, and waits a fixed number of
//     bars before the next one. The sleeve is sized so its value always stays
//     above the $100 minimum sell, and the pace guarantees the trade count in
//     any 4-hour window, whatever the market does.
//   * Everything is deterministic: every decision comes from the bars the
//     harness sent. No clock, no randomness, no environment, no network.
//
// Money, all in integers:
//   * Cash and equity are micro-USDC (1 USDC = 1,000,000 units).
//   * CBBTC prices are at price_scale 5 (price / 100,000 = USDC per BTC) and
//     quantities at qty_scale 8. The shim's BarsState does the conversions.

import { runBars } from "./vendor/makefun-bars.ts";
import type { BarsState, OrderInput } from "./vendor/makefun-bars.ts";

const SYMBOL = "CBBTC";

// --- strategy parameters (chosen on the kit's dev window, see README) ---
const CORE_FRACTION_BPS = 8500n; // core long = 85% of equity, bought once
const SLEEVE_NOTIONAL = 125_000_000n; // $125 per sleeve buy, in micro-USDC
const SLEEVE_HOLD_BARS = 10; // sell the sleeve at most 10 bars after buying it
const SLEEVE_PACE_BARS = 22; // at most one sleeve round trip per 22 bars
const SLEEVE_TAKE_PROFIT_BPS = 50n; // sell the sleeve early at +0.5% over its fill
const MAX_SLIPPAGE_BPS = 100; // 1%: wide enough that a normal 1-minute move never rejects a fill
const MIN_NOTIONAL = 100_000_000n; // $100: the smallest buy the replay accepts
const MIN_SELL_VALUE = 100_000_000n; // $100: the smallest sell value, unless it empties the position

// --- run state (all derived from the bars and fills the harness sends) ---
let coreQty = 0n; // CBBTC qty (qty_scale 8) bought as the core long
let sleeveQty = 0n; // CBBTC qty bought as the current sleeve trade
let sleeveEntryPrice = 0n; // fill price of the current sleeve buy (price_scale 5)
let sleeveBar = -1; // tradeable-bar index when the current sleeve buy was decided
let nextSleeveBar = 1; // earliest tradeable-bar index for the next sleeve buy
let barCount = 0; // tradeable bars seen (warm-up bars do not count)
let sleeveSeq = 0; // counts sleeve buys, for unique client ids

function takeProfitReached(state: BarsState): boolean {
  const close = state.close(SYMBOL);
  if (close === null || sleeveEntryPrice === 0n) return false;
  // close / entry >= 1 + TAKE_PROFIT_BPS / 10000, in integers.
  return close * 10_000n >= sleeveEntryPrice * (10_000n + SLEEVE_TAKE_PROFIT_BPS);
}

await runBars({
  onBatch(state, batch): OrderInput[] {
    // Warm-up bars exist only to build history: orders decided on one are
    // rejected, so observe and do nothing.
    if (state.warmingUp) return [];

    // Reconcile the fills of the orders sent on the previous batch. A sleeve
    // buy that filled fixes its entry price and quantity; a core buy that
    // filled fixes the core quantity. A rejection leaves the quantity at 0,
    // so the order is simply tried again on a later bar.
    for (const fill of batch.fills) {
      if (fill.status !== "filled") continue;
      if (fill.symbol !== SYMBOL) continue;
      if (fill.client_id === "core") {
        coreQty += BigInt(fill.qty);
      } else if (fill.client_id.startsWith("sleeve-buy-")) {
        sleeveQty += BigInt(fill.qty);
        sleeveEntryPrice = BigInt(fill.price);
      } else if (fill.client_id.startsWith("sleeve-sell-")) {
        const sold = BigInt(fill.qty);
        sleeveQty = sleeveQty > sold ? sleeveQty - sold : 0n;
        if (sleeveQty === 0n) {
          sleeveEntryPrice = 0n;
          sleeveBar = -1;
        }
      }
    }

    const orders: OrderInput[] = [];

    // 1. Core long: buy 85% of equity once, at the first tradeable bar.
    //    It is never sold; the harness flattens it when the window ends.
    if (coreQty === 0n) {
      const target = (state.equity * CORE_FRACTION_BPS) / 10_000n;
      if (target >= MIN_NOTIONAL && state.cash >= target) {
        orders.push({
          side: "buy",
          symbol: SYMBOL,
          notional_quote_units: target,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
          client_id: "core",
        });
      }
    }

    // 2. Sleeve exit: take the profit, or give up after the hold.
    if (sleeveQty > 0n) {
      const heldTooLong = sleeveBar >= 0 && barCount - sleeveBar >= SLEEVE_HOLD_BARS;
      if (takeProfitReached(state) || heldTooLong) {
        const value = state.value(SYMBOL, sleeveQty);
        if (value >= MIN_SELL_VALUE || sleeveQty >= (state.positions.get(SYMBOL)?.qty ?? 0n)) {
          orders.push({
            side: "sell",
            symbol: SYMBOL,
            qty: sleeveQty,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
            client_id: `sleeve-sell-${sleeveSeq}`,
          });
          // The fill arrives next batch; the quantity is cleared there.
        }
      }
    }

    // 3. Sleeve entry: one fixed-size buy per pace window, from spare cash.
    //    The core holds 85%, so $150 of cash stays free; the $125 sleeve
    //    always fits, and its value stays far above the $100 sell minimum
    //    (a 20% crash inside 10 bars would be needed to trap it).
    if (sleeveQty === 0n && barCount >= nextSleeveBar && state.cash >= SLEEVE_NOTIONAL) {
      sleeveSeq += 1;
      orders.push({
        side: "buy",
        symbol: SYMBOL,
        notional_quote_units: SLEEVE_NOTIONAL,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
        client_id: `sleeve-buy-${sleeveSeq}`,
      });
      sleeveBar = barCount;
      nextSleeveBar = barCount + SLEEVE_PACE_BARS;
    }

    barCount += 1;
    return orders;
  },
});
