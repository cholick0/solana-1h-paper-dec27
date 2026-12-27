# Solana 1H Paper — Dec 27

[![make.fun](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-4f6b32c7.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-4f6b32c7?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-4f6b32c7)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-4f6b32c7/cholick0/solana-1h-paper-dec27/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-4f6b32c7/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-4f6b32c7)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-4f6b32c7/cholick0/solana-1h-paper-dec27/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-4f6b32c7?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-4f6b32c7)

Deterministic paper-trading bot for the make.fun bounty
[Solana 1H Bar Paper Sprint (Dec 27)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-4f6b32c7)
(`solana-bars-1h` template, `bars-forward-72h`, ranked by net PnL). Paper money only.

## Strategy

Long-only trend weights over the 7-asset universe (FARTCOIN, JITOSOL, POPCAT, RAY,
SOL, WETH, WIF), hourly bars:

- Score per symbol: trailing return over up to 24h, tilted against the last 6h
  (`r24 - 0.5 * r6`) — buy strength that has paused, not a fresh spike.
- Target weight `25% * min(1, 6 * score)` for positive scores, cash otherwise;
  boosted 1.5x (still capped at 25% each) when the median 24h return exceeds 3%.
- Small 0.8% probe positions in the four strongest symbols on bar 4.
- Rebalance every 12 bars with a 4% no-trade band; sells first, buys next bar.
- Fully deterministic: no clock, no randomness, no environment reads.

## Run

Node 22.18+ (the grader runs Node 22.23.4), no dependencies:

```sh
node main.ts   # speaks agent-fun/bars-replay/v1 on stdin/stdout
```

`vendor/makefun-bars.ts` is the kit SDK shim, copied unchanged.
