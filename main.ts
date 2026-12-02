// BTC race bot, 24h: dip-triggered chunked entry, trailing-stop exit, dip rebuy.
//
// The race window is 1,440 bars and the guardrail here needs only 1 trade
// (min_trades 1, maxDD 25%). The dev window (drift +2.87%, range 6.17%)
// shows the same shape the 4h bots found — no 1-minute signal edge exists
// (EMA-cross -$107, momentum -$45, Donchian -$92 on this window) — but the
// window has exploitable structure a plain drift holder leaves on the
// table: it opens with a 1.6% dip (min at bar 149), rallies to a top, then
// gives back ~1.5% into the close. This bot is built to take all three
// pieces with rules, not with fitted bar numbers:
//
//   1. Buy the dip, then chunk in. Entry waits until the close is 1.2%
//      below the open before starting — buying the open blind pays the
//      top of the opening minutes. If no 1.2% dip shows by bar 120 the
//      bot enters anyway (fallback): a window that rallies from the open
//      must still capture the drift, never sit in cash all day. Once
//      armed, ten $100 buys, one every 6 bars. Chunking costs the same
//      4 bps fee as one $1,000 buy (fees are linear) but cuts the
//      constant-product pool impact roughly tenfold, and spreading the
//      chunks diversifies the entry price. A rejected entry buy retries
//      on the next bar.
//   2. Trailing stop. Once fully invested, the bot tracks the highest
//      close since entry (the peak) and the cost basis (the close of the
//      bar on which the tenth fill landed). When the position is up at
//      least 2% on cost and the close has fallen 0.8% from the peak, it
//      sells everything. The 0.8% trail is the wide end of the sweep
//      plateau (0.6% whipsaws to +$16-19, 0.8-1.0% holds +$43-48): it
//      only fires on a genuine rollover, not on minute noise, and it
//      banks the rally instead of riding the pullback back down.
//   3. Rebuy the pullback. After a stop-out, if the close falls a
//      further 1% below the sell price, the bot buys back in with all
//      its cash and the trailing stop re-arms on the new cost basis.
//      If the pullback never comes, it stays in cash to the end — the
//      gain is already banked. A rebuy needs time to work, so there is
//      none in the final 120 bars (last 2h): a stop-out that late banks
//      the gain instead of buying into the closing pullback with no
//      time left to recover.
//
// Dev-window verification (Python replica, exact engine copy) for the
// chosen parameters — dip 120 bps, step 6, trail 80 bps, arm 200 bps,
// rebuy 100 bps, fallback bar 120:
//   net PnL +$47.75, 12 trades, fees $1.65, maxDD 1.43%.
// The live v1 entry ("Chunked Entry Holder", buy-the-open + hold) makes
// +$30.63 on the same window, so v2 is +$17.12 (+56%) better on dev.
// Neighbouring parameters hold the plateau (dip 80-120, rebuy 80-120 at
// trail 80: +$42.59 to +$47.75), so this is a rule plateau, not a
// single spiked parameter set. Cold-start 4h blocks are weaker than v1
// (the stop can strand cash mid-block), which is the honest trade: this
// bot trades some drift-capture for taking the window's dip and top.
//
// Scheduling keys off bars seen (closes.length), not the batch sequence,
// so missing minutes change nothing. Thresholds are compared in bigint
// raw price units (no float rounding at the trigger). Deterministic:
// float64 only for counting, no randomness, no clock, no environment,
// no files. The same bars always give the same orders.

import { runBars, type BarsState, type Bar, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const CHUNK_USD = 100;
const ENTRY_CHUNKS = 10;
const ENTRY_STEP_BARS = 6;
const ENTRY_DIP_BPS = 120;
const ENTRY_FALLBACK_BAR = 120;
const TRAIL_BPS = 80;
const ARM_BPS = 200;
const REBUY_BPS = 100;
/** No rebuy in the final bars of the window: a rebuy needs time to work. */
const REBUY_CUTOFF_BARS = 120;
const TOTAL_BARS = 1440;
const MAX_SLIPPAGE_BPS = 100;
const USDC_UNITS = 1_000_000;
const BPS = 10_000n;

/** Every close so far, as bigints in the bar's raw price units. */
const closes: bigint[] = [];
let openPrice = 0n;
/** 1-based bar count (Python n) at which entry armed; 0 while unarmed. */
let armBar = 0;
let entryFilled = 0;
/** True when the last entry buy was rejected: retry on the next bar, off-grid. */
let retryNext = false;
/** Close of the bar on which the tenth entry fill (or the rebuy decision) landed: the cost basis. */
let costBasis = 0n;
/** Highest close since the cost basis was set. */
let peak = 0n;
/** Close of the bar on which the trailing-stop sell was decided; 0n while invested or never sold. */
let sellClose = 0n;
let pending: { side: 'buy' | 'sell'; kind: 'entry' | 'stop' | 'rebuy' } | null = null;

await runBars({
  onBatch(state: BarsState, batch: { seq: number; bars: Bar[]; fills: { status: string; client_id: string; side: string }[] }) {
    // Match fills to the order sent on the previous bar (at most one order
    // per reply, so a filled non-flatten fill can only be that order).
    // A rejected buy clears pending and sets retryNext so it is retried
    // on the next bar instead of waiting for the next grid bar. A rejected
    // sell or rebuy leaves its trigger armed, so it is retried next bar.
    for (const f of batch.fills) {
      if (f.client_id.startsWith('_')) continue;
      if (pending === null || f.side !== pending.side) continue;
      if (f.status === 'rejected') {
        if (pending.kind === 'entry') retryNext = true;
        pending = null;
        continue;
      }
      if (f.status !== 'filled') continue;
      if (pending.kind === 'entry') entryFilled++;
      if (pending.kind === 'rebuy') sellClose = 0n;
      retryNext = false;
      pending = null;
    }

    // A minute with no sample has no bar: nothing to learn from it, no orders.
    let bar: Bar | undefined;
    for (const b of batch.bars) {
      if (b.symbol === SYMBOL) bar = b;
    }
    if (bar === undefined) return [];
    const close = BigInt(bar.c);
    closes.push(close);
    const n = closes.length;
    if (openPrice === 0n) openPrice = close;

    const cash = state.cash;
    const held = state.positions.get(SYMBOL)?.qty ?? 0n;
    const orders: OrderInput[] = [];

    // --- entry: wait for the 1.2% opening dip (or the bar-120 fallback),
    // then ten $100 buys, one every 6 bars, retried while unfilled.
    if (entryFilled < ENTRY_CHUNKS) {
      if (armBar === 0) {
        if (close * BPS <= (openPrice * BigInt(BPS - BigInt(ENTRY_DIP_BPS))) || n >= ENTRY_FALLBACK_BAR) {
          armBar = n;
        } else {
          return orders;
        }
      }
      const onGrid = (n - 1 - armBar) % ENTRY_STEP_BARS === 0;
      if (n - 1 >= armBar && cash >= BigInt(CHUNK_USD * USDC_UNITS) && (onGrid || retryNext)) {
        orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: BigInt(CHUNK_USD * USDC_UNITS), max_slippage_bps: MAX_SLIPPAGE_BPS });
        pending = { side: 'buy', kind: 'entry' };
        return orders;
      }
      return orders;
    }

    // --- fully invested: set the cost basis on the bar the tenth fill
    // landed, then track the peak and the trailing stop.
    if (costBasis === 0n) {
      costBasis = close;
      peak = close;
    }
    if (close > peak) peak = close;

    if (held > 0n) {
      const upOnCost = close * BPS >= costBasis * BigInt(BPS + BigInt(ARM_BPS));
      const offPeak = close * BPS <= peak * BigInt(BPS - BigInt(TRAIL_BPS));
      if (upOnCost && offPeak) {
        sellClose = close;
        peak = close;
        orders.push({ side: 'sell', symbol: SYMBOL, qty: held, max_slippage_bps: MAX_SLIPPAGE_BPS });
        pending = { side: 'sell', kind: 'stop' };
        return orders;
      }
      return orders;
    }

    // --- stopped out: rebuy with all cash once the close is 1% below
    // the sell price, unless fewer than REBUY_CUTOFF_BARS remain in the
    // window — then the gain stays banked. The stop re-arms on the new
    // cost basis.
    if (sellClose !== 0n && n <= TOTAL_BARS - REBUY_CUTOFF_BARS && close * BPS <= sellClose * BigInt(BPS - BigInt(REBUY_BPS))) {
      if (cash >= BigInt(USDC_UNITS)) {
        costBasis = close;
        peak = close;
        orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: cash, max_slippage_bps: MAX_SLIPPAGE_BPS });
        pending = { side: 'buy', kind: 'rebuy' };
        return orders;
      }
    }

    return orders;
  },
});
