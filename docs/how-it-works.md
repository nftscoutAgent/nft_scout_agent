# How NFT Scout works

A two-step read on any NFT collection. Nothing here exposes the exact scoring model or
research prompts — those are hosted — but this is the full signal vocabulary and the shape.

## Pipeline

```
  contract + chain (auto-detected)
        │
        ▼
  ┌───────────────────┐     fresh, per-request
  │  On-chain signals │  ─  floor · volume momentum · turnover · holder distribution
  └───────────────────┘
        │  → health score 0–100 + confidence + official/social links
        ▼
  ┌───────────────────┐     on demand · live web research
  │   AI Deep Scan    │  ─  verdict · catalysts · serious risks · X read · sources
  └───────────────────┘
        │
        ▼
  ranked read  (advisory — never buys)
```

## Step 1 — On-chain signals

Read live at request time, so momentum reflects recent activity rather than a stale snapshot:

- **Floor** — the live floor, reported in the collection's own trading currency (ETH, WETH,
  USDC, …) rather than assumed from the chain, so the number is never mislabelled.
- **Volume momentum** — recent trading pace vs. its own longer-run pace.
  Accelerating = "heating"; decelerating = "cooling".
- **Turnover** — recent activity as a share of total supply.
- **Distribution** — unique holders vs. supply. Well-spread scores higher; concentrated
  flags whale risk.

Each signal contributes to a **0–100 health score** and is surfaced as a labelled chip
(e.g. *Volume heating*, *Concentrated*, *Live floor*) so the score is never a black box.
`confidence` reflects how much data was actually available. The card also links the
collection's marketplace, block explorer, and — where they exist — official website, X,
Discord and Telegram.

## The watchlist

Beyond scanning a single contract, every chain has a **ranked, live, paginated watchlist**
with three lenses you switch between instantly:

- **Trending** — heating up on recent trading volume
- **Top** — the largest, most established names
- **New** — the most recently launched collections

Each card carries its score, its signals, its floor in the right currency, and a **Deep Scan**
button.

## Step 2 — AI Deep Scan

On-chain numbers can't see catalysts, a doxxed team, or a community meltdown. On demand, the
Deep Scan runs a web-grounded AI research pass on top of the on-chain read and returns a tight,
structured report:

- `verdict`: accumulate / watch / avoid / unknown, with an upside score
- `catalysts`: recent, verifiable positives
- `risks`: **only** genuinely dangerous, collection-specific red flags
- `x_read`: a one-line read of the collection's official X account
- `sources`: the pages the research actually used, linked

It uses leading AI models with live web search, and is prompted to **flag what it can't verify
instead of inventing it** — no fabricated partnerships, dates, or prices. Every scan is saved to
your history to re-open later.

## Chains

Ethereum, Polygon, and Base. The signal set is chain-agnostic; adding a chain
is a configuration change. Where a collection doesn't expose a value like a floor price, it is
reported as *not available* rather than faked, and the score leans on distribution and activity.

## Today's stance, and what's next

- Advisory by default: it reads and reports, and never moves your funds without you.
- No price prediction. Scores are signals; the future is yours to judge.
- On the roadmap: **opt-in automated trading** — let the agent buy and sell on your behalf,
  within limits you set and always under your control.
