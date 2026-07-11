# How NFT Scout works

A two-layer read on any NFT collection. Nothing here exposes the exact weights or thresholds
— those are hosted — but this is the full signal vocabulary and the pipeline shape.

## Pipeline

```
  contract + chain
        │
        ▼
  ┌───────────────────┐     fresh, per-request
  │  On-chain signals │  ─  floor · transfer momentum · turnover · holder distribution
  └───────────────────┘
        │  → signal score 0–100 + confidence
        ▼
  ┌───────────────────┐     your chosen model, live web search
  │ Narrative research│  ─  sentiment · catalysts · risks · summary
  └───────────────────┘
        │
        ▼
  ranked read  (advisory — never buys)
```

## On-chain signals

Read live at request time, so momentum reflects the last ~7 days rather than a stale
snapshot:

- **Floor** — the live floor, reported in the collection's own trading currency (ETH, WETH,
  USDC, …) rather than assumed from the chain, so the number is never mislabelled.
- **Activity momentum** — recent trading pace vs. its own longer-run pace.
  Accelerating = "heating"; decelerating = "cooling".
- **Turnover** — recent activity as a share of total supply.
- **Distribution** — unique holders vs. supply. Well-spread scores higher; concentrated
  flags whale risk.

Each signal contributes to a 0–100 score and is surfaced as a labelled chip
(e.g. *Activity heating*, *Concentrated*, *Live floor*) so the score is never a black box.
`confidence` reflects how many signals had usable data.

## The watchlist

Beyond scanning a single contract, every chain has a **ranked, live watchlist** with three
lenses you can switch between instantly:

- **Trending** — ranked by recent trading volume (what's heating up now)
- **Top** — ranked by market cap (the established names)
- **New** — the most recently launched collections

Each card shows its score, its signals, and its floor in the right currency, and the board
loads in a second or two — so the common case (browse what's moving on a chain, then dig in)
is fast, and the per-contract deep read is there when you want it.

## Narrative research

On-chain numbers can't see catalysts. The narrative layer sends the collection and its
on-chain signals to an LLM **with a live web-search tool** and asks for a structured read:

- `sentiment`: bullish / neutral / bearish / unknown
- `catalysts`: recent, verifiable positives
- `risks`: recent, verifiable negatives
- `summary`: 2–3 sentences

Provider is your choice — **Claude**, **Gemini**, or **ChatGPT** — each using its native web
search. A `web ✓` badge marks results where the model actually reached the web; otherwise it
falls back to model knowledge and says so. The prompt forbids inventing unverifiable
specifics.

## Chains

Ethereum, Polygon, Base, and Robinhood Chain. The signal set is chain-agnostic; adding a
chain is a configuration change. Data source varies by chain: marketplace-backed chains use
an NFT aggregator (floor, momentum, distribution); chains without an aggregator (Robinhood)
read metadata, holders, and timestamped transfers directly from a block explorer — so floor
is reported as *not available* rather than faked, and the score leans on distribution and
activity.

## What it does not do

- No transactions. No custody. No auto-buy. It reads and reports.
- No price prediction. Scores are signals; the future is yours to judge.
