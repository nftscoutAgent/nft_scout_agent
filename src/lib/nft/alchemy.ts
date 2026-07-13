// Server-side Alchemy NFT API client. Key stays in process.env.ALCHEMY_NFT_KEY and is
// NEVER exposed to the browser. All calls degrade gracefully (return null / empty) so a
// single failing endpoint doesn't kill a whole collection score.
import type { ChainId } from "./chains";

const KEY = process.env.ALCHEMY_NFT_KEY ?? "";

function nftUrl(chain: ChainId, path: string) {
  return `https://${chain}.g.alchemy.com/nft/v3/${KEY}/${path}`;
}
function rpcUrl(chain: ChainId) {
  return `https://${chain}.g.alchemy.com/v2/${KEY}`;
}

async function getJson<T>(url: string): Promise<T | null> {
  try {
    const r = await fetch(url, { headers: { accept: "application/json" } });
    if (!r.ok) return null;
    return (await r.json()) as T;
  } catch {
    return null;
  }
}

// ── Floor price (best across marketplaces, in the chain's native token) ──
interface FloorResp {
  openSea?: { floorPrice?: number; priceCurrency?: string; error?: string | null };
  looksRare?: { floorPrice?: number; priceCurrency?: string; error?: string | null };
}
export async function getFloor(chain: ChainId, contract: string) {
  const d = await getJson<FloorResp>(
    nftUrl(chain, `getFloorPrice?contractAddress=${contract}`),
  );
  const os = d?.openSea?.floorPrice;
  const lr = d?.looksRare?.floorPrice;
  const prices = [os, lr].filter((x): x is number => typeof x === "number" && x > 0);
  return {
    floor: prices.length ? Math.min(...prices) : null,
    openSea: typeof os === "number" ? os : null,
    looksRare: typeof lr === "number" ? lr : null,
  };
}

// ── Contract metadata (name, supply, tokenType) ──
interface MetaResp {
  name?: string;
  symbol?: string;
  totalSupply?: string;
  tokenType?: string;
  openSeaMetadata?: { imageUrl?: string; description?: string; twitterUsername?: string; collectionSlug?: string };
}
export async function getMeta(chain: ChainId, contract: string) {
  const d = await getJson<MetaResp>(
    nftUrl(chain, `getContractMetadata?contractAddress=${contract}`),
  );
  if (!d) return null;
  const supply = d.totalSupply ? Number(d.totalSupply) : null;
  return {
    name: d.name ?? null,
    symbol: d.symbol ?? null,
    totalSupply: Number.isFinite(supply) ? supply : null,
    tokenType: d.tokenType ?? null,
    image: d.openSeaMetadata?.imageUrl ?? null,
    twitter: d.openSeaMetadata?.twitterUsername ?? null,
    openSeaSlug: d.openSeaMetadata?.collectionSlug ?? null,
  };
}

// ── Unique holders (first page count; flagged if paginated/truncated) ──
interface OwnersResp {
  owners?: string[];
  pageKey?: string;
}
export async function getHolders(chain: ChainId, contract: string) {
  const d = await getJson<OwnersResp>(
    nftUrl(chain, `getOwnersForContract?contractAddress=${contract}&withTokenBalances=false`),
  );
  if (!d?.owners) return { holders: null as number | null, truncated: false };
  return { holders: d.owners.length, truncated: Boolean(d.pageKey) };
}

// ── Current block number (for windowing recent sales) ──
export async function getBlockNumber(chain: ChainId): Promise<number | null> {
  try {
    const r = await fetch(rpcUrl(chain), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] }),
    });
    const d = await r.json();
    return d?.result ? parseInt(d.result, 16) : null;
  } catch {
    return null;
  }
}

// ── Recent activity via alchemy_getAssetTransfers (FRESH — the NFT-sales feed is stale
// ~2yr, but the transfers RPC is live). We count ERC-721 transfers in a block window and
// split it in half to measure whether activity is accelerating (momentum of activity).
// This is movement/velocity, NOT ETH price volume (fresh prices aren't available cheaply).
interface TransfersResp {
  result?: { transfers?: Array<{ blockNum?: string }> };
}
export interface Activity {
  count: number; // transfers in the window
  momentum: number | null; // recent-half count / older-half count - 1
  windowBlocks: number;
  head: number | null;
}
export async function getActivity(
  chain: ChainId,
  contract: string,
  windowBlocks: number,
): Promise<Activity> {
  const head = await getBlockNumber(chain);
  const fromBlock = head ? Math.max(0, head - windowBlocks) : 0;
  try {
    const r = await fetch(rpcUrl(chain), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "alchemy_getAssetTransfers",
        params: [
          {
            fromBlock: "0x" + fromBlock.toString(16),
            toBlock: "latest",
            contractAddresses: [contract],
            category: ["erc721"],
            order: "desc",
            maxCount: "0x3e8",
          },
        ],
      }),
    });
    const d = (await r.json()) as TransfersResp;
    const transfers = d.result?.transfers ?? [];
    const blocks = transfers
      .map((t) => (t.blockNum ? parseInt(t.blockNum, 16) : 0))
      .filter((b) => b > 0);
    let momentum: number | null = null;
    if (head && blocks.length >= 8) {
      const mid = fromBlock + windowBlocks / 2; // midpoint block of the window
      const recent = blocks.filter((b) => b >= mid).length;
      const older = blocks.filter((b) => b < mid).length;
      if (older > 0) momentum = recent / older - 1;
      else if (recent > 0) momentum = 1; // all activity in the recent half
    }
    return { count: blocks.length, momentum, windowBlocks, head };
  } catch {
    return { count: 0, momentum: null, windowBlocks, head };
  }
}
