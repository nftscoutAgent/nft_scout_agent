// Blockscout adapter for chains Alchemy's NFT API doesn't cover (Robinhood Chain). Exposes
// the same getMeta / getFloor / getHolders / getActivity surface as alchemy.ts so score.ts
// can dispatch by chain. Floor is read directly from the on-chain Assetra Marketplace (no
// off-chain aggregator on this chain) — see getFloor.
import { createPublicClient, http, formatEther, getAddress } from "viem";
import type { ChainId } from "./chains";
import type { Activity } from "./alchemy";

const BASE: Partial<Record<ChainId, string>> = {
  "robinhood-mainnet": "https://robinhoodchain.blockscout.com/api/v2",
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Robinhood's Blockscout intermittently 500s; one quick retry on 5xx / network error. Kept
// short (1 retry, 200ms) because the watchlist scores many collections in parallel and long
// backoffs stack up into a slow cold load.
async function getJson<T>(url: string, retries = 1): Promise<T | null> {
  for (let i = 0; i <= retries; i++) {
    try {
      const r = await fetch(url, { headers: { accept: "application/json" } });
      if (r.ok) return (await r.json()) as T;
      if (r.status >= 500 && i < retries) { await sleep(200); continue; }
      return null;
    } catch {
      if (i < retries) { await sleep(200); continue; }
      return null;
    }
  }
  return null;
}

// Discover top ERC-721 collections on a Blockscout chain, ranked by holders, with obvious
// non-collections filtered out: free airdrops (Robinhood Gift), spam/scam drops (🚨 ALERT),
// and LP-position NFTs (Uniswap V3 Positions). Used to seed the watchlist for chains Alchemy
// doesn't cover — so switching to Robinhood shows real Robinhood NFTs, not a static ETH deck.
interface TokensListResp {
  items?: Array<{
    address_hash?: string;
    address?: string | { hash?: string };
    name?: string;
    symbol?: string;
    holders_count?: string;
    total_supply?: string;
  }>;
}
const SPAM_RE = /gift|airdrop|alert|reward|claim|voucher|winner|position|🚨/i;

export async function discoverNfts(chain: ChainId, limit = 8): Promise<string[]> {
  const base = BASE[chain];
  if (!base) return [];
  const d = await getJson<TokensListResp>(`${base}/tokens?type=ERC-721`);
  const items = d?.items ?? [];
  const rows = items
    .map((it) => {
      const addr =
        it.address_hash ??
        (typeof it.address === "string" ? it.address : it.address?.hash) ??
        "";
      return {
        addr,
        name: it.name ?? "",
        holders: Number(it.holders_count ?? 0),
        supply: Number(it.total_supply ?? 0),
      };
    })
    .filter((r) => /^0x[0-9a-fA-F]{40}$/.test(r.addr))
    .filter((r) => r.holders > 0 && !SPAM_RE.test(r.name))
    .filter((r) => r.supply >= 500 && r.supply <= 100_000) // real PFP-range; drops LP/airdrop
    .sort((a, b) => b.holders - a.holders);
  return rows.slice(0, limit).map((r) => r.addr);
}

interface TokenResp {
  name?: string;
  symbol?: string;
  total_supply?: string;
  holders_count?: string;
  icon_url?: string | null;
  type?: string;
}

// getMeta and getHolders both hit /tokens/{addr}; memoize briefly so scoring one collection
// fetches it once instead of twice (halves the calls to the slow/flaky Blockscout).
const tokenCache = new Map<string, { at: number; data: TokenResp | null }>();
const TOKEN_TTL = 30_000;
async function getToken(base: string, contract: string): Promise<TokenResp | null> {
  const k = `${base}/${contract.toLowerCase()}`;
  const hit = tokenCache.get(k);
  if (hit && Date.now() - hit.at < TOKEN_TTL) return hit.data;
  const d = await getJson<TokenResp>(`${base}/tokens/${contract}`);
  tokenCache.set(k, { at: Date.now(), data: d });
  return d;
}

export async function getMeta(chain: ChainId, contract: string) {
  const base = BASE[chain];
  if (!base) return null;
  const d = await getToken(base, contract);
  if (!d || !d.type) return null; // not a token on this chain
  const supply = d.total_supply ? Number(d.total_supply) : null;
  return {
    name: d.name ?? null,
    symbol: d.symbol ?? null,
    totalSupply: Number.isFinite(supply) ? supply : null,
    tokenType: d.type ?? null,
    image: d.icon_url ?? null,
    twitter: null as string | null,
    openSeaSlug: null as string | null,
  };
}

// On-chain floor from the Assetra Marketplace (verified contract). floor = lowest active
// fixed-price listing for the collection. Verified 2026-07-11 from source + a real buyItem tx:
//   struct Listing(seller, collection, tokenId, price, active); buyItem requires
//   msg.value == listing.price -> `price` is native ETH wei (a real 0.00028 ETH buy matched
//   the 0.00028 ETH listing exactly). getActiveListings returns the compacted active set, so
//   paging offset/limit covers every active listing. Seaport off-chain orders are NOT covered
//   (no on-chain orderbook) -> this is the Assetra floor, a valid lower bound of the true ask.
const MARKETPLACE: Partial<Record<ChainId, string>> = {
  "robinhood-mainnet": "0x4e5bc8c14d7a0aa8a09d4bc457805990cef6342c",
};
const RPC: Partial<Record<ChainId, string>> = {
  "robinhood-mainnet": process.env.ROBINHOOD_RPC || "https://rpc.mainnet.chain.robinhood.com",
};
const MARKETPLACE_ABI = [
  {
    type: "function",
    name: "getActiveListings",
    stateMutability: "view",
    inputs: [
      { name: "offset", type: "uint256" },
      { name: "limit", type: "uint256" },
    ],
    outputs: [
      {
        type: "tuple[]",
        components: [
          { name: "seller", type: "address" },
          { name: "collection", type: "address" },
          { name: "tokenId", type: "uint256" },
          { name: "price", type: "uint256" },
          { name: "active", type: "bool" },
        ],
      },
    ],
  },
] as const;

type Listing = { seller: string; collection: string; tokenId: bigint; price: bigint; active: boolean };
const PAGE = 200n;
const MAX_LISTING_PAGES = 25; // covers up to 5,000 active listings; logs if it hits the cap

export async function getFloor(chain: ChainId, contract: string) {
  const none = { floor: null as number | null, openSea: null as number | null, looksRare: null as number | null };
  const mkt = MARKETPLACE[chain];
  const rpc = RPC[chain];
  if (!mkt || !rpc) return none;
  try {
    const client = createPublicClient({ transport: http(rpc) });
    const target = getAddress(contract);
    let best: bigint | null = null;
    for (let page = 0; page < MAX_LISTING_PAGES; page++) {
      const rows = (await client.readContract({
        address: getAddress(mkt),
        abi: MARKETPLACE_ABI,
        functionName: "getActiveListings",
        args: [BigInt(page) * PAGE, PAGE],
      })) as readonly Listing[];
      for (const r of rows) {
        if (!r.active) continue;
        if (getAddress(r.collection) !== target) continue;
        if (best === null || r.price < best) best = r.price;
      }
      if (rows.length < Number(PAGE)) break; // last (partial) page reached
      if (page === MAX_LISTING_PAGES - 1) {
        console.warn(`getFloor: hit ${MAX_LISTING_PAGES}-page cap on ${chain}; floor may miss deeper listings`);
      }
    }
    if (best === null) return none;
    return { floor: Number(formatEther(best)), openSea: null, looksRare: null };
  } catch {
    return none;
  }
}

export async function getHolders(chain: ChainId, contract: string) {
  const base = BASE[chain];
  if (!base) return { holders: null as number | null, truncated: false };
  const d = await getToken(base, contract);
  const h = d?.holders_count ? Number(d.holders_count) : null;
  return { holders: Number.isFinite(h) ? h : null, truncated: false };
}

// Recent activity from timestamped transfers. Blockscout returns newest-first pages; we
// walk a few pages, keep transfers inside a 7-day window, and split by time to get momentum.
interface TransfersResp {
  items?: Array<{ timestamp?: string }>;
  next_page_params?: Record<string, string | number> | null;
}
const WEEK_MS = 7 * 86_400_000;
const MAX_PAGES = 2; // transfers/page ~50; 2 pages is enough for a momentum signal (lower bound)

export async function getActivity(
  chain: ChainId,
  contract: string,
  windowBlocks: number, // unused (Blockscout windows by time)
): Promise<Activity> {
  void windowBlocks;
  const base = BASE[chain];
  if (!base) return { count: 0, momentum: null, windowBlocks: 0, head: null };

  const now = Date.now();
  const cutoff = now - WEEK_MS;
  const times: number[] = [];
  let url = `${base}/tokens/${contract}/transfers`;
  let hitOld = false;

  for (let page = 0; page < MAX_PAGES && !hitOld; page++) {
    const d: TransfersResp | null = await getJson(url);
    const items = d?.items ?? [];
    if (!items.length) break;
    for (const it of items) {
      const t = it.timestamp ? Date.parse(it.timestamp) : NaN;
      if (Number.isNaN(t)) continue;
      if (t < cutoff) { hitOld = true; break; }
      times.push(t);
    }
    const np = d?.next_page_params;
    if (!np || hitOld) break;
    const qs = new URLSearchParams(
      Object.entries(np).map(([k, v]) => [k, String(v)]),
    ).toString();
    url = `${base}/tokens/${contract}/transfers?${qs}`;
  }

  let momentum: number | null = null;
  if (times.length >= 8) {
    const mid = now - WEEK_MS / 2;
    const recent = times.filter((t) => t >= mid).length;
    const older = times.filter((t) => t < mid).length;
    if (older > 0) momentum = recent / older - 1;
    else if (recent > 0) momentum = 1;
  }
  // count is a lower bound if the 7d window ran past MAX_PAGES; still a valid signal
  return { count: times.length, momentum, windowBlocks: 0, head: null };
}
