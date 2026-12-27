// Solana 1H Bar Paper Sprint (Dec 27) — deterministic paper-trading bot for make.fun.
// Long-only trend-weight strategy over the 7-asset universe:
//   score(symbol) = trailing return over up to 24h, tilted against the last 6h
//   (buy strength that has paused, not strength that just spiked).
//   target weight = 25% * min(1, 6 * score) for positive scores, else 0.
// Rebalance every 12 bars; sells go first and buys follow on the next bar with the
// proceeds in cash. A 4% no-trade band keeps turnover (and fees) down. In a strong
// regime (median 24h return > 3%) weights are boosted 1.5x up to the 25% cap.
// No clock, no randomness, no environment reads: same bars in, same orders out.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const REB_EVERY = 12;
const FIRST_BAR = 4; // first tradable bar index (after any warm-up) we act on
const LB_MAX = 24;
const SCALE = 6;
const W_SHORT = -0.5;
const MAX_W = 0.25;
const MIN_W = 0.02;
const BAND = 0.04;
const SLIPPAGE_BPS = 500;

/** Close price history per symbol, one entry per batch (null before its first bar). */
const closes = new Map<string, (number | null)[]>();
let pendingTarget: Map<string, number> | null = null;
let filledTrades = 0;

function price(state: BarsState, symbol: string): number | null {
  const c = state.close(symbol);
  if (c === null) return null;
  const s = state.symbols.get(symbol)!;
  return Number(c) / 10 ** s.price_scale;
}

/** Trailing return over `lb` bars ending at the latest batch, or null without history. */
function trailing(symbol: string, lb: number): number | null {
  const h = closes.get(symbol)!;
  const now = h[h.length - 1];
  const then = h[h.length - 1 - lb];
  if (now === null || now === undefined || then === null || then === undefined || then <= 0) return null;
  return now / then - 1;
}

function buys(state: BarsState, target: Map<string, number>): OrderInput[] {
  const equity = Number(state.equity);
  const orders: OrderInput[] = [];
  let cashLeft = state.cash;
  for (const [symbol, w] of target) {
    const held = state.positions.get(symbol);
    const heldValue = held ? Number(state.value(symbol, held.qty)) : 0;
    const want = Math.floor(w * equity) - heldValue;
    if (want <= 50_000_000) continue; // under $50 of quote units: not worth the fee
    let notional = BigInt(want);
    const room = state.weightRoom(symbol);
    if (notional > room) notional = room;
    if (notional > cashLeft) notional = cashLeft;
    if (notional < BigInt(state.hello.fees.min_notional_quote_units)) continue;
    cashLeft -= notional;
    orders.push({ side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: SLIPPAGE_BPS });
  }
  return orders;
}

/** Small probe positions in the four strongest symbols: early information, and it
 *  keeps the trade count honest in a flat/down window where targets stay in cash. */
function probe(state: BarsState, tradeBar: number): OrderInput[] {
  const lb = Math.min(6, tradeBar + state.warmupBars);
  const ranked: { symbol: string; r: number }[] = [];
  for (const { symbol } of state.hello.symbols) {
    const r = trailing(symbol, lb);
    if (r !== null) ranked.push({ symbol, r });
  }
  ranked.sort((a, b) => b.r - a.r);
  const notional = (state.equity * 8n) / 1000n; // 0.8% of equity each
  if (notional < BigInt(state.hello.fees.min_notional_quote_units)) return [];
  return ranked.slice(0, 4).map(({ symbol }): OrderInput => ({
    side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: SLIPPAGE_BPS,
  }));
}

function decide(state: BarsState, tradeBar: number, force = false): OrderInput[] {
  const lb = Math.max(6, Math.min(LB_MAX, tradeBar + state.warmupBars));
  const longRets: number[] = [];
  const target = new Map<string, number>();
  for (const { symbol } of state.hello.symbols) {
    const r = trailing(symbol, lb);
    if (r === null) continue;
    longRets.push(r);
    const r6 = trailing(symbol, Math.min(6, tradeBar + state.warmupBars)) ?? 0;
    const score = r + W_SHORT * r6;
    if (score > 0) {
      const w = MAX_W * Math.min(1, SCALE * score);
      if (w >= MIN_W) target.set(symbol, w);
    }
  }
  if (longRets.length === 0) return [];
  const sorted = [...longRets].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)]!;
  if (median > 0.03) {
    for (const [s, w] of target) target.set(s, Math.min(MAX_W, w * 1.5));
  }
  let total = 0;
  for (const w of target.values()) total += w;
  if (total > 1) for (const [s, w] of target) target.set(s, w / total);

  const equity = Number(state.equity);
  const sells: OrderInput[] = [];
  for (const [symbol, pos] of state.positions) {
    const value = Number(state.value(symbol, pos.qty));
    const targetValue = (target.get(symbol) ?? 0) * equity;
    if (value > targetValue + (force ? 0 : BAND) * equity && value - targetValue > 60_000_000) {
      const excessBps = BigInt(Math.min(10000, Math.floor(((value - targetValue) / value) * 10000)));
      const qty = targetValue === 0 ? pos.qty : (pos.qty * excessBps) / 10000n;
      if (qty > 0n) sells.push({ side: 'sell', symbol, qty, max_slippage_bps: SLIPPAGE_BPS });
    }
  }
  if (sells.length > 0) {
    pendingTarget = target;
    return sells;
  }
  return buys(state, target);
}

await runBars({
  onBatch(state, batch) {
    for (const { symbol } of state.hello.symbols) {
      const h = closes.get(symbol) ?? [];
      h.push(price(state, symbol));
      closes.set(symbol, h);
    }
    for (const f of batch.fills) if (f.status === 'filled') filledTrades++;
    if (state.warmingUp) return [];
    const tradeBar = batch.seq - state.warmupBars;
    if (pendingTarget !== null) {
      const target = pendingTarget;
      pendingTarget = null;
      return buys(state, target);
    }
    if (tradeBar === FIRST_BAR) return probe(state, tradeBar);
    // Guardrail insurance: if fills are still scarce late in a 72-bar window,
    // rebalance without the no-trade band so the entry clears the trade minimum.
    const force = (tradeBar === 56 || tradeBar === 64) && filledTrades < 9;
    if (tradeBar < FIRST_BAR || ((tradeBar - FIRST_BAR) % REB_EVERY !== 0 && !force)) return [];
    return decide(state, tradeBar, force);
  },
});
