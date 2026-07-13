// Collection discovery for Alchemy-covered chains (Alchemy has no top-collection endpoint).
// Two sources: CoinGecko (free, no key — the working default) and OpenSea v2 (needs an API
// key; used as the primary ranking source when OPENSEA_API_KEY is set). Both return a list of
// contract addresses; watchlist.ts scores them with the engine and ranks by our signal.
import type { ChainId } from "./chains";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function getJson<T>(url: string, init?: RequestInit, retries = 2): Promise<T | null> {
  for (let i = 0; i <= retries; i++) {
    try {
      const r = await fetch(url, init);
      if (r.ok) return (await r.json()) as T;
      if (r.status >= 500 && i < retries) { await sleep(400 * (i + 1)); continue; }
      return null;
    } catch {
      if (i < retries) { await sleep(400 * (i + 1)); continue; }
      return null;
    }
  }
  return null;
}

const isAddr = (a: unknown): a is string => typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a);

// How to rank the discovered list. "trending" = hottest by recent volume (the scout default),
// "top" = biggest by market cap, "new" = most recently created.
export type Sort = "trending" | "top" | "new";
const OS_ORDER: Record<Sort, string> = {
  trending: "seven_day_volume",
  top: "market_cap",
  new: "created_date",
};

// ── CoinGecko (free) ──────────────────────────────────────────────────────────
// /nfts/list is alphabetical (volume ranking is Pro-only), so this is a real universe of
// collections we then rank with our own engine — not CoinGecko's ranking.
const CG_PLATFORM: Partial<Record<ChainId, string>> = {
  "eth-mainnet": "ethereum",
  "polygon-mainnet": "polygon-pos",
  "base-mainnet": "base",
};
interface CgListItem { contract_address?: string }

export async function coingeckoCollections(chain: ChainId, limit = 40): Promise<string[]> {
  const platform = CG_PLATFORM[chain];
  if (!platform) return [];
  const d = await getJson<CgListItem[]>(
    `https://api.coingecko.com/api/v3/nfts/list?asset_platform_id=${platform}&per_page=250&page=1`,
  );
  if (!Array.isArray(d)) return [];
  return d.map((x) => x.contract_address).filter(isAddr).slice(0, limit);
}

// ── OpenSea v2 (needs OPENSEA_API_KEY) ────────────────────────────────────────
// ⚠️ UNTESTED until a real key is added — the response shape and order_by enum couldn't be
// verified from docs without a key. Parsed defensively; ANY failure returns [] so the caller
// falls back to CoinGecko. When a key exists, verify the shape and the order_by value.
const OS_CHAIN: Partial<Record<ChainId, string>> = {
  "eth-mainnet": "ethereum",
  "polygon-mainnet": "polygon",
  "base-mainnet": "base",
};
interface OsCollectionsResp {
  collections?: Array<{
    collection?: string;
    name?: string;
    contracts?: Array<{ address?: string; chain?: string }>;
  }>;
}

export async function openseaCollections(chain: ChainId, limit = 40, sort: Sort = "trending"): Promise<string[]> {
  const key = process.env.OPENSEA_API_KEY;
  const osChain = OS_CHAIN[chain];
  if (!key || !osChain) return [];
  const d = await getJson<OsCollectionsResp>(
    `https://api.opensea.io/api/v2/collections?chain=${osChain}&order_by=${OS_ORDER[sort]}&limit=${Math.min(limit, 200)}`,
    { headers: { "X-API-KEY": key, accept: "application/json" } },
  );
  if (!d?.collections) {
    console.warn("openseaCollections: no/invalid response (check key + order_by) — falling back");
    return [];
  }
  const addrs: string[] = [];
  for (const c of d.collections) {
    const match = (c.contracts ?? []).find((ct) => ct.chain?.toLowerCase() === osChain && isAddr(ct.address));
    const a = match?.address ?? (c.contracts ?? []).find((ct) => isAddr(ct.address))?.address;
    if (isAddr(a)) addrs.push(a);
  }
  return addrs.slice(0, limit);
}

// Floor from OpenSea collection stats — the same source as the list, and it carries the real
// currency symbol (ETH/WETH/POL…) so we never mislabel the unit. Returns null when there's no
// key, no slug, or floor is 0 (no active OpenSea listing).
interface OsStatsResp { total?: { floor_price?: number; floor_price_symbol?: string } }
export async function openseaFloor(slug: string): Promise<{ floor: number; currency: string } | null> {
  const key = process.env.OPENSEA_API_KEY;
  if (!key || !slug) return null;
  const d = await getJson<OsStatsResp>(
    `https://api.opensea.io/api/v2/collections/${encodeURIComponent(slug)}/stats`,
    { headers: { "X-API-KEY": key, accept: "application/json" } },
  );
  const fp = d?.total?.floor_price;
  if (typeof fp !== "number" || fp <= 0) return null;
  return { floor: fp, currency: d?.total?.floor_price_symbol || "ETH" };
}

// Primary discovery for an Alchemy chain: OpenSea when keyed (real ranking + sort), else
// CoinGecko (which has no volume ranking on the free tier, so sort is ignored there).
export async function discoverCollections(chain: ChainId, limit = 40, sort: Sort = "trending"): Promise<string[]> {
  const os = await openseaCollections(chain, limit, sort);
  if (os.length) return os;
  return coingeckoCollections(chain, limit);
}
