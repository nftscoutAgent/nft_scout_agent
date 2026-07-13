// Fast watchlist: score straight from OpenSea's precomputed stats (floor, owners, volume) in
// one call per collection — no walking Blockscout/Alchemy, so the list loads in ~1-3s like
// OpenSea itself. The deep on-chain engine (score.ts) stays for the single-collection Scan.
import type { ChainId } from "./chains";
import { CHAINS } from "./chains";
import type { CollectionScore, Signal } from "./score";
import * as alchemy from "./alchemy";

const OS_CHAIN: Partial<Record<ChainId, string>> = {
  "eth-mainnet": "ethereum",
  "polygon-mainnet": "polygon",
  "base-mainnet": "base",
  "robinhood-mainnet": "robinhood",
};
const OS_ORDER: Record<string, string> = {
  trending: "seven_day_volume",
  top: "market_cap",
  new: "created_date",
};

function osHeaders() {
  return { "X-API-KEY": process.env.OPENSEA_API_KEY || "", accept: "application/json" };
}

// Cap every upstream call so one slow/hanging collection can't stall the whole Promise.all
// batch (a single stuck request was dragging the watchlist to ~11s).
const FETCH_TIMEOUT_MS = 2500;
async function osJson<T>(url: string): Promise<T | null> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const r = await fetch(url, { headers: osHeaders(), signal: ctrl.signal });
    return r.ok ? ((await r.json()) as T) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

// Race any promise against a timeout, resolving to null instead of blocking the batch.
function withTimeout<T>(p: Promise<T>, ms = FETCH_TIMEOUT_MS): Promise<T | null> {
  return Promise.race([
    p.catch(() => null),
    new Promise<null>((res) => setTimeout(() => res(null), ms)),
  ]);
}

interface ListResp {
  collections?: Array<{
    collection?: string;
    name?: string;
    image_url?: string;
    contracts?: Array<{ address?: string; chain?: string }>;
  }>;
}
interface StatsResp {
  total?: { floor_price?: number; floor_price_symbol?: string; num_owners?: number };
  intervals?: Array<{ interval?: string; volume?: number }>;
}
interface Item { address: string; slug: string; name: string | null; image: string | null }

const isAddr = (a: unknown): a is string => typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a);

async function list(chain: ChainId, limit: number, sort: string): Promise<Item[]> {
  const osChain = OS_CHAIN[chain];
  if (!process.env.OPENSEA_API_KEY || !osChain) return [];
  const order = OS_ORDER[sort] ?? OS_ORDER.trending;
  const d = await osJson<ListResp>(
    `https://api.opensea.io/api/v2/collections?chain=${osChain}&order_by=${order}&limit=${Math.min(limit, 100)}`,
  );
  const out: Item[] = [];
  for (const c of d?.collections ?? []) {
    const match = (c.contracts ?? []).find((ct) => ct.chain?.toLowerCase() === osChain && isAddr(ct.address));
    const addr = match?.address ?? (c.contracts ?? []).find((ct) => isAddr(ct.address))?.address;
    if (isAddr(addr) && c.collection) {
      out.push({ address: addr, slug: c.collection, name: c.name ?? null, image: c.image_url ?? null });
    }
  }
  return out;
}

const clamp = (n: number, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, n));

// Score: DISPLAY comes from OpenSea (floor, owners, volume), the ANALYSIS is on-chain —
// holder distribution (owners / on-chain supply from Alchemy), the rug signal OpenSea can't
// give. Momentum/activity use OpenSea's precomputed volume. `supply` is null on chains Alchemy
// doesn't cover (Robinhood) — there we fall back to a raw owner-count signal.
function score(chain: ChainId, it: Item, s: StatsResp, supply: number | null): CollectionScore {
  const t = s.total ?? {};
  const vol: Record<string, number> = {};
  for (const iv of s.intervals ?? []) if (iv.interval) vol[iv.interval] = iv.volume ?? 0;
  const v7 = vol.seven_day ?? 0;
  const v30 = vol.thirty_day ?? 0;
  const owners = typeof t.num_owners === "number" ? t.num_owners : null;
  const floor = typeof t.floor_price === "number" && t.floor_price > 0 ? t.floor_price : null;

  const signals: Signal[] = [];
  let sc = 40;

  // momentum: weekly pace vs monthly weekly-average
  let momentum: number | null = null;
  if (v30 > 0) {
    const monthlyWeekPace = (v30 * 7) / 30;
    momentum = monthlyWeekPace > 0 ? v7 / monthlyWeekPace - 1 : v7 > 0 ? 1 : 0;
    const pct = momentum * 100;
    if (pct > 25) { sc += 22; signals.push({ label: "Volume heating", tone: "positive", detail: `7d volume +${pct.toFixed(0)}% vs 30d pace.` }); }
    else if (pct < -25) { sc -= 18; signals.push({ label: "Volume cooling", tone: "negative", detail: `7d volume ${pct.toFixed(0)}% vs 30d pace.` }); }
    else signals.push({ label: "Steady volume", tone: "neutral", detail: "7d volume near its 30d pace." });
  }

  if (v7 > 0) { sc += 12; signals.push({ label: "Active market", tone: "positive", detail: `${v7.toFixed(2)} volume in 7d.` }); }
  else { sc -= 10; signals.push({ label: "Quiet 7d", tone: "negative", detail: "No trading volume in the last 7d." }); }

  if (floor != null) signals.push({ label: "Live floor", tone: "neutral", detail: `Floor ${floor} ${t.floor_price_symbol || "ETH"}.` });
  else signals.push({ label: "Floor n/a", tone: "neutral", detail: "No active OpenSea listing." });

  // Distribution — on-chain analysis: owners / total supply. This is the Alchemy contribution
  // (OpenSea gives owners but not supply). Falls back to a raw owner-count signal without supply.
  let distScored = false;
  if (owners != null && supply && supply > 0) {
    distScored = true;
    const ratio = owners / supply;
    if (ratio > 0.55) { sc += 10; signals.push({ label: "Well distributed", tone: "positive", detail: `${owners} owners / ${supply} (${(ratio * 100).toFixed(0)}%).` }); }
    else if (ratio < 0.25) { sc -= 10; signals.push({ label: "Concentrated", tone: "negative", detail: `${owners} owners for ${supply} — whale risk.` }); }
    else signals.push({ label: "Moderate spread", tone: "neutral", detail: `${owners} owners / ${supply}.` });
  } else if (owners != null && owners >= 2000) { sc += 8; signals.push({ label: "Broad ownership", tone: "positive", detail: `${owners} owners.` }); }
  else if (owners != null && owners < 200) { sc -= 8; signals.push({ label: "Few owners", tone: "negative", detail: `Only ${owners} owners.` }); }

  const dp = (v30 > 0 ? 1 : 0) + (v7 > 0 ? 1 : 0) + (floor != null ? 1 : 0) + (distScored ? 1 : owners != null ? 1 : 0);
  const c = CHAINS[chain];
  return {
    contract: it.address,
    chain,
    name: it.name,
    image: it.image,
    native: c.native,
    floor,
    floorCurrency: floor != null ? (t.floor_price_symbol || "ETH") : null,
    volume7d: v7 || null,
    holders: owners,
    supply,
    transfers7d: 0,
    momentum,
    score: Math.round(clamp(sc)),
    confidence: dp >= 3 ? "high" : dp === 2 ? "medium" : "low",
    signals,
    links: { explorer: c.explorer(it.address), opensea: `https://opensea.io/collection/${it.slug}` },
    scored_at: new Date().toISOString(),
  };
}

// Resolve an OpenSea collection slug for a single contract (Scan uses this so a scanned
// collection gets the SAME volume-based score as the watchlist). Alchemy carries the slug on
// covered chains; otherwise ask OpenSea's contract endpoint directly.
interface ContractResp { collection?: string; name?: string; image_url?: string }
async function resolveItem(chain: ChainId, contract: string): Promise<{ it: Item; supply: number | null } | null> {
  const osChain = OS_CHAIN[chain];
  if (!process.env.OPENSEA_API_KEY || !osChain) return null;

  // OpenSea's contract endpoint slug is AUTHORITATIVE — Alchemy's openSeaSlug is sometimes
  // wrong/typo'd (e.g. "...lucii"), which would 404 the stats and force the deep-engine fallback
  // (wrong score + broken image). Fetch both and prefer OpenSea's slug.
  const [meta, cinfo] = await Promise.all([
    CHAINS[chain].source === "alchemy" ? alchemy.getMeta(chain, contract).catch(() => null) : Promise.resolve(null),
    osJson<ContractResp>(`https://api.opensea.io/api/v2/chain/${osChain}/contract/${contract}`),
  ]);
  const slug = cinfo?.collection ?? meta?.openSeaSlug ?? null;
  if (!slug) return null;
  const name = meta?.name ?? cinfo?.name ?? null;
  const image = meta?.image ?? cinfo?.image_url ?? null;
  return { it: { address: contract, slug, name, image }, supply: meta?.totalSupply ?? null };
}

// OpenSea's official channel links + canonical image live on the collection-detail endpoint.
interface DetailResp {
  image_url?: string;
  project_url?: string;
  discord_url?: string;
  telegram_url?: string;
  twitter_username?: string;
}

// Score ONE scanned contract from OpenSea stats — same engine as the watchlist so the same
// collection reads the same score in both places. Also pulls the collection's OFFICIAL links
// (website / X / Discord / Telegram) straight from OpenSea. Returns null when OpenSea can't
// cover it (caller falls back to the deep on-chain engine).
export async function scoreOne(chain: ChainId, contract: string): Promise<CollectionScore | null> {
  const resolved = await resolveItem(chain, contract);
  if (!resolved) return null;
  const slug = encodeURIComponent(resolved.it.slug);
  const [s, detail] = await Promise.all([
    osJson<StatsResp>(`https://api.opensea.io/api/v2/collections/${slug}/stats`),
    osJson<DetailResp>(`https://api.opensea.io/api/v2/collections/${slug}`),
  ]);
  if (!s) return null;
  const sc = score(chain, resolved.it, s, resolved.supply);
  if (detail) {
    if (detail.image_url) sc.image = detail.image_url; // OpenSea image (Alchemy's can be broken)
    sc.links = {
      ...sc.links,
      website: detail.project_url || null,
      twitter: detail.twitter_username ? `https://x.com/${detail.twitter_username}` : null,
      discord: detail.discord_url || null,
      telegram: detail.telegram_url || null,
    };
  }
  return sc;
}

// Build a chain's watchlist entirely from OpenSea (list + parallel stats). Returns null when
// OpenSea can't serve it (no key / no coverage) so the caller can fall back to the engine.
export async function buildOpenseaWatchlist(
  chain: ChainId,
  sort: string,
  limit: number,
): Promise<CollectionScore[] | null> {
  const items = await list(chain, limit, sort);
  if (!items.length) return null;
  const useAlchemy = CHAINS[chain].source === "alchemy"; // supply for the distribution signal
  const scored = await Promise.all(
    items.map(async (it) => {
      const slug = encodeURIComponent(it.slug);
      const [s, meta, detail] = await Promise.all([
        osJson<StatsResp>(`https://api.opensea.io/api/v2/collections/${slug}/stats`),
        useAlchemy ? withTimeout(alchemy.getMeta(chain, it.address)) : Promise.resolve(null),
        osJson<DetailResp>(`https://api.opensea.io/api/v2/collections/${slug}`), // official links
      ]);
      if (!s) return null;
      const sc = score(chain, it, s, meta?.totalSupply ?? null);
      if (detail) {
        sc.links = {
          ...sc.links,
          website: detail.project_url || null,
          twitter: detail.twitter_username ? `https://x.com/${detail.twitter_username}` : null,
          discord: detail.discord_url || null,
          telegram: detail.telegram_url || null,
        };
      }
      return sc;
    }),
  );
  return scored.filter((x): x is CollectionScore => x != null).sort((a, b) => b.score - a.score);
}
