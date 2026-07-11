# NFT Scout 🔭

**An AI upside-signal agent for NFT collections — it reads the chain, researches the
narrative, and hands you a ranked read. It never touches your wallet.**

NFT Scout looks at any NFT collection on Ethereum, Polygon, Base, or Robinhood Chain, pulls
**fresh on-chain signals**, layers on **live web research** through your choice of LLM, and
returns one score, the signals behind it, and a plain-English take — so you decide with more
than a floor price and a vibe.

It is **advisory by design**. NFT Scout recommends and explains; it does **not** buy, bid,
or move funds. Ever.

```
scout "0xBC4C…f13d" on ethereum   →   {
                                        "score": 62,          // 0–100 signal score
                                        "confidence": "high",
                                        "signals": ["Activity heating",
                                                    "Well distributed"],
                                        "narrative": {
                                          "sentiment": "neutral",
                                          "catalysts": [ … from live web search … ],
                                          "risks":     [ … ]
                                        }
                                      }
```

---

## Why it exists

Most "NFT alpha" is either a stale floor price or a screenshot of someone's conviction.
Neither tells you whether a collection is *heating up* or *cooling off* right now, and
neither separates a healthy, well-distributed collection from a thin, whale-controlled one.

NFT Scout turns that judgment into **signals you can inspect** — every score comes with the
evidence, a confidence level, and an explicit "these are signals, not certainty" stance.

---

## What it scores

### 1. On-chain signals (fresh, quantitative)

Pulled live per request — not a stale cached feed:

| Signal | What it tells you |
|---|---|
| **Floor price** | The live floor, shown in the collection's own trading currency (ETH, WETH, USDC…) — never a guessed unit |
| **Activity / momentum** | Is trading *accelerating* or *cooling* right now |
| **Turnover** | How much of the supply is actually changing hands |
| **Holder distribution** | Well-spread vs. concentrated (whale risk) |

These roll up into a **0–100 signal score** with a `high / medium / low` confidence flag
based on how much data was actually available.

### The watchlist — browse, don't just query

Open any chain and get a **ranked, live watchlist** you can flip between three lenses:

- **Trending** — collections heating up on recent volume
- **Top** — the largest by market cap
- **New** — freshly launched collections

It loads in a second or two, every card carries its score, its signals, and its floor in the
right currency — so you can scan the whole board at a glance, then dig into any one.

### 2. Narrative research (multi-model, web-grounded)

On-chain data can't see a partnership, an upcoming mint, or a community meltdown. So NFT
Scout asks an LLM to **search the live web** for recent catalysts and risks, then return a
structured read: sentiment, catalysts, risks, and a short summary.

You choose the model:

- **Claude** (Anthropic) — with live web search
- **Gemini** (Google) — with Google Search grounding
- **ChatGPT** (OpenAI) — with web search

The prompt is hard-wired to **flag what it can't verify instead of inventing it** — no
fabricated partnerships, dates, or prices.

---

## The stance: signals, not certainty

- **It never auto-buys.** There is no transaction path in the product. It reads and reports.
- **Scores are signals, not predictions.** A high score means the on-chain and narrative
  signals lean positive right now — not that a number will go up.
- **The narrative is AI-generated.** Every narrative ships with a disclaimer and, where the
  model actually reached the web, a `web ✓` badge so you know it isn't guessing from memory.

Treat every output as a starting point for your own diligence, not a green light.

---

## How it's built — public shell, private core

Like a credit bureau or a spam filter, NFT Scout earns trust through **measurable output**,
not by exposing the method:

- **Public** (the product): the dashboard, the signal vocabulary, this introduction —
  everything needed to *understand and use* the agent.
- **Private** (hosted): the exact data sources, weights, thresholds, and prompts that make
  the scores good.

Multi-chain from day one: **Ethereum · Polygon · Base · Robinhood Chain**. Where a chain
has no marketplace aggregator (Robinhood), NFT Scout drops floor price and reads distribution
and activity instead — and tells you so, rather than pretending it has a number it doesn't.

---

## Roadmap

- [x] Fresh on-chain signal scoring (floor · momentum · distribution) across ETH / Polygon / Base
- [x] Ranked watchlist — **Trending · Top · New**, per chain, loads in seconds
- [x] Floor shown in each collection's native trading currency (ETH · WETH · USDC · …)
- [x] Multi-provider LLM narrative (Claude · Gemini · ChatGPT)
- [x] Live web-grounded catalyst/risk research
- [x] Robinhood Chain support
- [ ] More chains and marketplaces
- [ ] Wallet-gated tiers for higher research quotas
- [ ] Alert channel for watched collections

---

## Disclaimer

NFT Scout is an information tool, not financial advice. NFTs are volatile and illiquid.
Signals can be wrong. The agent never custodies funds and never executes trades — every
decision, and every consequence, is yours.

## License

MIT — see [LICENSE](LICENSE).
