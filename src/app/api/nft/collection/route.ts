import { NextResponse } from "next/server";
import { isChainId, type ChainId } from "@/lib/nft/chains";
import { scoreCollection } from "@/lib/nft/score";
import { scoreOne } from "@/lib/nft/oswatch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ADDR = /^0x[0-9a-fA-F]{40}$/;
// Auto-detect order: same address rarely lives on >1 chain; prefer the biggest markets first.
const CHAIN_PRIORITY: ChainId[] = ["eth-mainnet", "base-mainnet", "polygon-mainnet", "robinhood-mainnet"];

// Score one collection on a known chain: OpenSea volume engine (same as the watchlist), with
// the deep on-chain engine as a fallback when OpenSea doesn't cover the contract.
async function scoreOn(chain: ChainId, contract: string) {
  return (await scoreOne(chain, contract).catch(() => null)) ?? (await scoreCollection(chain, contract).catch(() => null));
}

// GET /api/nft/collection?contract=0x..&chain=auto  (or an explicit chain id)
// chain=auto (default): the server detects which chain the NFT lives on.
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const contract = (searchParams.get("contract") ?? "").trim();
  const chain = (searchParams.get("chain") ?? "auto").trim();

  if (!ADDR.test(contract)) {
    return NextResponse.json({ error: "invalid contract address" }, { status: 400 });
  }
  if (chain !== "auto" && !isChainId(chain)) {
    return NextResponse.json({ error: "unsupported chain" }, { status: 400 });
  }
  if (!process.env.ALCHEMY_NFT_KEY) {
    return NextResponse.json({ error: "server missing ALCHEMY_NFT_KEY" }, { status: 503 });
  }

  let result = null;
  if (chain === "auto") {
    // Probe all supported chains in parallel, keep the first hit by priority order.
    const found = await Promise.all(CHAIN_PRIORITY.map((ch) => scoreOn(ch, contract)));
    result = found.find((r) => r != null) ?? null;
  } else {
    result = await scoreOn(chain, contract);
  }

  if (!result) {
    return NextResponse.json(
      { error: "NFT not found on any supported chain (ETH · Base · Polygon · Robinhood)" },
      { status: 404 },
    );
  }
  return NextResponse.json(result);
}
