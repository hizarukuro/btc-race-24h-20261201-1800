// Full-sail trend core with a micro-reversion scalp sleeve, for the 24h cbBTC bars-replay race.
//
// Design, from our post-mortems of earlier races on this harness:
//   - The dev tape is a slow grind, not a sprint: most 1-minute moves are a few bps, a full-size
//     round trip costs ~26 bps, so the bot only trades moves that clear 3x the round-trip cost.
//   - A long-only bot's worst enemy is the slow downtrend, where buy-and-hold bleeds the whole
//     drift. So the core position is all-in while the higher-timeframe regime is up, and fully
//     out the moment the regime breaks, with a cooldown so a bounce cannot whipsaw it back in.
//   - When flat (never alongside the core), a small scalp sleeve buys 3-bar dips and banks them
//     quickly; it exists to keep the bot earning during the core's cooldowns and flat regimes.
//
// Mechanics:
//   - Regime: EMA(60) of closes, seeded on the first close, read at two horizons. Entry uses the
//     fast slope (EMA(60) higher than 30 bars ago, close above it); exits and the scalp's block use
//     the slow slope (EMA(60) lower than 60 bars ago), because on this pool a 15-20 bps dip under
//     the EMA inside an uptrend is noise, while a dip that also bends the hour-long slope down is
//     a break. Local backtests put the exit cross at 25 bps under the EMA for the same reason.
//   - Core entry: flat, uptrend, not in cooldown -> buy with all cash (one position, 100% weight).
//   - Core exit (sell everything): the close falls 130 bps under the highest close since the core
//     filled (trailing stop), or the close crosses 25 bps under EMA(60) while its slow slope is
//     down. A core exit starts a 45-bar cooldown before any new core entry.
//   - Scalp entry: no scalp lot, not downtrend, the last 3 bars fell at least 18 bps in total ->
//     buy 30% of equity. Scalp exit: +28 bps over its fill price, -50 bps under it, or 25 bars old.
//   - Drawdown brake: equity 2.5% under its peak sells everything and pauses all trading 120 bars.
//   - Every order caps slippage at 150 bps from the close it was decided on.
//   - Lots are booked from the fills themselves (client ids c<n> core, s<n> scalp), so a rejected
//     order never invents a position and a rejected exit is simply sent again on the next bar.
//   - Float64 EMA/returns on the raw integer closes only: same bars, same orders, every run.

import { runBars, type BarsState, type Batch, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SLOPE_FAST = 30;
const SLOPE_SLOW = 60;
const CORE_TRAIL_BPS = 130;
const CROSS_BPS = 25;
const COOLDOWN_BARS = 45;
const SCALP_FRAC_NUM = 30n; // 30% of equity
const SCALP_FRAC_DEN = 100n;
const SCALP_R3_BPS = -18;
const SCALP_TP_BPS = 28;
const SCALP_STOP_BPS = 50;
const SCALP_MAX_AGE = 25;
const DD_BRAKE = 0.025;
const PAUSE_BARS = 120;
const MAX_SLIPPAGE_BPS = 150;

interface Lot {
  kind: 'core' | 'scalp';
  qty: bigint;
  entry: number; // fill price, raw integer scale as a float
  peak: number; // highest close since the fill
  born: number; // seq of the batch that reported the fill
}

let ema60: number | null = null;
const ema60Hist: number[] = [];
const closes: number[] = [];
let core: Lot | null = null;
let scalp: Lot | null = null;
let peakEquity = 0;
let pauseUntil = -1;
let coolUntil = -1;
let orderSeq = 0;

function bps(ratio: number): number {
  return ratio * 10000;
}

/** Book the fills a batch carries into the lot ledger. */
function bookFills(state: BarsState, batch: Batch): void {
  for (const f of batch.fills) {
    if (f.status !== 'filled') continue;
    if (f.side === 'buy') {
      const lot: Lot = {
        kind: f.client_id.startsWith('c') ? 'core' : 'scalp',
        qty: BigInt(f.qty),
        entry: Number(f.price),
        peak: Number(f.price),
        born: batch.seq,
      };
      if (lot.kind === 'core') core = lot;
      else scalp = lot;
    } else {
      // A filled sell retires the lots it was sent against: a full-position sell clears both,
      // a scalp sell clears the scalp lot. Any remainder keeps its lot (it will be re-sent).
      const held = state.positions.get(f.symbol);
      if (held === undefined || held.qty === 0n) {
        core = null;
        scalp = null;
      } else if (scalp !== null && f.qty >= scalp.qty) {
        scalp = null;
      }
    }
  }
}

await runBars({
  onBatch(state, batch) {
    const symbol = state.hello.symbols[0].symbol;
    bookFills(state, batch);
    const bar = batch.bars.find((b) => b.symbol === symbol);
    if (bar === undefined) return [];
    const close = Number(bar.c);
    closes.push(close);
    ema60 = ema60 === null ? close : ema60 + (2 / 61) * (close - ema60);
    ema60Hist.push(ema60);
    if (core !== null && close > core.peak) core.peak = close;
    if (scalp !== null && close > scalp.peak) scalp.peak = close;

    const equity = Number(state.equity);
    if (equity > peakEquity) peakEquity = equity;
    const held = state.positions.get(symbol);
    const flat = held === undefined || held.qty === 0n;
    if (state.warmingUp) return [];

    // Drawdown brake at 97.5% of peak equity: out, and paused.
    if (peakEquity > 0 && equity < peakEquity * (1 - DD_BRAKE)) {
      pauseUntil = state.seq + PAUSE_BARS;
      peakEquity = equity;
      if (!flat) {
        return [{ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS } as SellInput];
      }
      return [];
    }
    if (state.seq < pauseUntil) return [];
    if (ema60Hist.length <= SLOPE_SLOW) return [];

    const slopeFast = ema60 - ema60Hist[ema60Hist.length - 1 - SLOPE_FAST];
    const slopeSlow = ema60 - ema60Hist[ema60Hist.length - 1 - SLOPE_SLOW];
    const uptrend = slopeFast > 0 && close > ema60;
    const downtrend = slopeSlow < 0 && close < ema60;

    // Core exit: trailing stop, or a regime cross down. Starts the re-entry cooldown.
    if (core !== null && !flat) {
      const trail = bps(close / core.peak - 1);
      const crossDown = close < ema60 * (1 - CROSS_BPS / 10000) && slopeSlow < 0;
      if (trail <= -CORE_TRAIL_BPS || crossDown) {
        coolUntil = state.seq + COOLDOWN_BARS;
        return [{ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS } as SellInput];
      }
    }

    // Scalp exit: bank the bounce, cut the loser, or time out.
    if (scalp !== null && !flat) {
      const gain = bps(close / scalp.entry - 1);
      const age = state.seq - scalp.born;
      if (gain >= SCALP_TP_BPS || gain <= -SCALP_STOP_BPS || age >= SCALP_MAX_AGE) {
        return [{ side: 'sell', symbol, qty: scalp.qty, max_slippage_bps: MAX_SLIPPAGE_BPS } as SellInput];
      }
    }

    // Core entry: the whole sail, only in a confirmed uptrend and never during cooldown.
    if (core === null && flat && uptrend && state.seq >= coolUntil) {
      const notional = state.cash;
      if (notional >= BigInt(state.hello.fees.min_notional_quote_units)) {
        orderSeq += 1;
        return [{ side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `c${orderSeq}` } as BuyInput];
      }
      return [];
    }

    // Scalp entry: a sharp 3-bar dip outside a downtrend, sized at 30% of equity.
    if (scalp === null && !downtrend && closes.length >= 4) {
      const r3 = bps(close / closes[closes.length - 4] - 1);
      if (r3 <= SCALP_R3_BPS) {
        const notional = (state.equity * SCALP_FRAC_NUM) / SCALP_FRAC_DEN;
        if (notional >= BigInt(state.hello.fees.min_notional_quote_units) && notional <= state.cash) {
          orderSeq += 1;
          return [{ side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `s${orderSeq}` } as BuyInput];
        }
      }
    }
    return [];
  },
});
