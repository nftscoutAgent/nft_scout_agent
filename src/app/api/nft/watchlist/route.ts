import { NextResponse } from "next/server";
import { getWatchlist } from "@/lib/nft/watchlist";
import { scoreCollection, type CollectionScore } from "@/lib/nft/score";
import { buildOpenseaWatchlist } from "@/lib/nft/oswatch";
import { CHAINS, isChainId, type ChainId } from "@/lib/nft/chains";
import type { Sort } from "@/lib/nft/discovery";

const TARGET = 48;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// simple in-memory cache per (chain, sort) so repeated loads don't hammer the data sources
const cache = new Map<string, { at: number; data: CollectionScore[] }>();
const TTL_MS = 5 * 60_000;
const SORTS: Sort[] = ["trending", "top", "new"];

// GET /api/nft/watchlist?chain=…&sort=trending|top|new → scored, ranked by signal score desc
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const raw = params.get("chain") ?? "eth-mainnet";
  const chain: ChainId = isChainId(raw) ? raw : "eth-mainnet";
  const rawSort = params.get("sort") ?? "trending";
  const sort: Sort = SORTS.includes(rawSort as Sort) ? (rawSort as Sort) : "trending";

  // Alchemy-sourced chains need the key; Blockscout chains (Robinhood) don't.
  if (CHAINS[chain].source === "alchemy" && !process.env.ALCHEMY_NFT_KEY) {
    return NextResponse.json({ error: "server missing ALCHEMY_NFT_KEY" }, { status: 503 });
  }

  const cacheKey = `${chain}:${sort}`;
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < TTL_MS) {
    return NextResponse.json({ cached: true, chain, sort, items: hit.data });
  }

  // Fast path: score straight from OpenSea's precomputed stats (~1-3s). Falls back to the deep
  // on-chain engine only if OpenSea can't serve this chain (no key / no coverage).
  let items = await buildOpenseaWatchlist(chain, sort, TARGET);
  if (items == null) {
    const list = await getWatchlist(chain, sort);
    const settled = await Promise.allSettled(list.map((w) => scoreCollection(w.chain, w.contract)));
    items = settled
      .map((s) => (s.status === "fulfilled" ? s.value : null))
      .filter((x): x is CollectionScore => x != null)
      .sort((a, b) => b.score - a.score);
  }

  cache.set(cacheKey, { at: Date.now(), data: items });
  return NextResponse.json({ cached: false, chain, sort, items });
}
