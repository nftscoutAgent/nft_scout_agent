// V1 scoring — FRESH ON-CHAIN signals only: floor (level), holder distribution, and
// transfer activity/velocity (via alchemy_getAssetTransfers, which is live — the NFT-sales
// feed is ~2yr stale so it is NOT used). This surfaces "heating up / healthy" signals for a
// human to judge; it does NOT predict price. Narrative/catalyst scoring (LLM) is V2.
// Output is "signals, not certainty".
import type { ChainId } from "./chains";
import { CHAINS } from "./chains";
import * as alchemy from "./alchemy";
import * as blockscout from "./blockscout";
import { openseaFloor } from "./discovery";

// Pick the on-chain data source for a chain (Alchemy NFT API, or Blockscout for chains it
// doesn't cover like Robinhood).
function source(chain: ChainId) {
  return CHAINS[chain].source === "blockscout" ? blockscout : alchemy;
}

// ~blocks per 7 days per chain (windows the Alchemy activity lookup; Blockscout ignores it)
const WEEK_BLOCKS: Record<ChainId, number> = {
  "eth-mainnet": 50_400, // ~12s
  "polygon-mainnet": 302_400, // ~2s
  "base-mainnet": 302_400, // ~2s
  "robinhood-mainnet": 0, // Blockscout windows by timestamp
};

export type Tone = "positive" | "negative" | "neutral";
export interface Signal {
  label: string;
  tone: Tone;
  detail: string;
}
export interface CollectionScore {
  contract: string;
  chain: ChainId;
  name: string | null;
  image: string | null;
  native: string;
  floor: number | null;
  floorCurrency: string | null; // real unit of `floor` (ETH/WETH/POL…), not the chain native
  volume7d: number | null;      // OpenSea 7d volume (fast watchlist path); null for deep scans
  holders: number | null;
  supply: number | null;
  transfers7d: number;
  momentum: number | null; // activity acceleration (recent half vs older half)
  score: number; // 0-100
  confidence: "high" | "medium" | "low";
  signals: Signal[];
  links: {
    explorer: string;
    opensea: string;
    website?: string | null; // official channels from OpenSea (scan path only)
    twitter?: string | null;
    discord?: string | null;
    telegram?: string | null;
  };
  scored_at: string;
}

const clamp = (n: number, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, n));

export async function scoreCollection(
  chain: ChainId,
  contract: string,
): Promise<CollectionScore | null> {
  const src = source(chain);
  const [meta, holdersRes, act] = await Promise.all([
    src.getMeta(chain, contract),
    src.getHolders(chain, contract),
    src.getActivity(chain, contract, WEEK_BLOCKS[chain]),
  ]);

  if (!meta || (meta.totalSupply == null && meta.name == null)) return null;

  // Floor: Robinhood reads the on-chain Assetra listing; other chains use the OpenSea floor
  // (same source as the list) via the collection slug, carrying its real currency symbol.
  // Needs the slug from meta, so it can't run in the parallel batch above.
  let floorVal: number | null = null;
  let floorCurrency: string | null = null;
  if (CHAINS[chain].source === "blockscout") {
    const f = await blockscout.getFloor(chain, contract);
    if (f.floor != null) { floorVal = f.floor; floorCurrency = CHAINS[chain].native; }
  } else if (meta.openSeaSlug) {
    const f = await openseaFloor(meta.openSeaSlug);
    if (f) { floorVal = f.floor; floorCurrency = f.currency; }
  }

  const holders = holdersRes.holders;
  const supply = meta.totalSupply;
  const signals: Signal[] = [];
  let score = 40; // neutral baseline
  let dataPoints = 0;

  // 1) Activity momentum (transfers accelerating) — fresh proxy for "heating up"
  if (act.momentum != null && act.count >= 8) {
    dataPoints++;
    const pct = act.momentum * 100;
    if (pct > 25) {
      score += 22;
      signals.push({ label: "Activity heating", tone: "positive", detail: `Transfers +${pct.toFixed(0)}% in the recent half of 7d.` });
    } else if (pct < -25) {
      score -= 18;
      signals.push({ label: "Cooling off", tone: "negative", detail: `Transfers ${pct.toFixed(0)}% vs earlier in 7d.` });
    } else {
      signals.push({ label: "Steady activity", tone: "neutral", detail: "Transfer pace roughly stable over 7d." });
    }
  }

  // 2) Turnover (transfers vs supply over the week)
  if (act.count > 0 && supply) {
    dataPoints++;
    const turnover = act.count / supply;
    if (turnover > 0.05) {
      score += 14;
      signals.push({ label: "High turnover", tone: "positive", detail: `${act.count} transfers / 7d (${(turnover * 100).toFixed(1)}% of supply).` });
    } else if (turnover < 0.005) {
      score -= 8;
      signals.push({ label: "Low turnover", tone: "negative", detail: `Only ${act.count} transfers / 7d.` });
    } else {
      signals.push({ label: "Moderate turnover", tone: "neutral", detail: `${act.count} transfers / 7d.` });
    }
  } else if (act.count === 0) {
    score -= 10;
    signals.push({ label: "No activity", tone: "negative", detail: "No ERC-721 transfers in the last ~7d." });
  }

  // 3) Distribution (holders / supply)
  if (holders != null && supply && !holdersRes.truncated) {
    dataPoints++;
    const ratio = holders / supply;
    if (ratio > 0.55) {
      score += 10;
      signals.push({ label: "Well distributed", tone: "positive", detail: `${holders} holders / ${supply} (${(ratio * 100).toFixed(0)}%).` });
    } else if (ratio < 0.25) {
      score -= 10;
      signals.push({ label: "Concentrated", tone: "negative", detail: `Only ${holders} holders for ${supply} — whale risk.` });
    } else {
      signals.push({ label: "Moderate spread", tone: "neutral", detail: `${holders} holders / ${supply}.` });
    }
  } else if (holdersRes.truncated) {
    signals.push({ label: "Holders capped", tone: "neutral", detail: "Holder count truncated by API." });
  }

  // 4) Floor present = has a live market. Only penalize a missing floor on chains that
  //    actually have a floor source (hasFloor) — otherwise (Polygon: Alchemy floor not
  //    enabled) a null floor is a coverage gap, not a signal, so don't dock points.
  if (floorVal != null) {
    signals.push({ label: "Live floor", tone: "neutral", detail: `Floor ${floorVal} ${floorCurrency}.` });
  } else if (!CHAINS[chain].hasFloor) {
    signals.push({ label: "Floor n/a", tone: "neutral", detail: "No floor-price source for this chain — activity/holders only." });
  } else {
    score -= 6;
    signals.push({ label: "No floor", tone: "negative", detail: "No active floor listing found." });
  }

  const confidence = dataPoints >= 3 ? "high" : dataPoints === 2 ? "medium" : "low";
  const c = CHAINS[chain];

  return {
    contract,
    chain,
    name: meta.name,
    image: meta.image,
    native: c.native,
    floor: floorVal,
    floorCurrency,
    volume7d: null,
    holders,
    supply,
    transfers7d: act.count,
    momentum: act.momentum,
    score: Math.round(clamp(score)),
    confidence,
    signals,
    // Prefer the real OpenSea collection page (slug) — the /assets/{chain}/{addr} form needs a
    // tokenId and shows nothing for a bare contract. Fall back to the per-chain link if no slug.
    links: {
      explorer: c.explorer(contract),
      opensea: meta.openSeaSlug
        ? `https://opensea.io/collection/${meta.openSeaSlug}`
        : c.opensea(contract),
    },
    scored_at: new Date().toISOString(),
  };
}
