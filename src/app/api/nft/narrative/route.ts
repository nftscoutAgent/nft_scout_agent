import { NextResponse } from "next/server";
import { isChainId } from "@/lib/nft/chains";
import { scoreCollection } from "@/lib/nft/score";
import { scoreOne } from "@/lib/nft/oswatch";
import { researchNarrative, type Narrative } from "@/lib/nft/narrative";
import { NoKeyError, pickEngine, providerEnvVar } from "@/lib/nft/llm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const ADDR = /^0x[0-9a-fA-F]{40}$/;

// LLM output is non-deterministic (sampling + live web) → the same NFT would otherwise score
// differently each scan. Cache the deep read per collection so re-scans are stable. `?refresh=1`
// forces a fresh run when the user actually wants to re-evaluate.
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6h
const cache = new Map<string, { at: number; data: Narrative }>();

// GET /api/nft/narrative?contract=0x..&chain=eth-mainnet[&refresh=1]
// Engine is auto-picked: first API provider with a key, else the local Claude CLI (Max plan).
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const contract = (searchParams.get("contract") ?? "").trim();
  const chain = (searchParams.get("chain") ?? "eth-mainnet").trim();
  const refresh = searchParams.get("refresh") === "1";
  const provider = pickEngine();

  if (!ADDR.test(contract)) {
    return NextResponse.json({ error: "invalid contract address" }, { status: 400 });
  }
  if (!isChainId(chain)) {
    return NextResponse.json({ error: "unsupported chain" }, { status: 400 });
  }

  const key = `${chain}:${contract.toLowerCase()}`;
  const hit = cache.get(key);
  if (!refresh && hit && Date.now() - hit.at < CACHE_TTL_MS) {
    return NextResponse.json({ ...hit.data, cached: true });
  }

  // Use the SAME scoring path as Step 1 (OpenSea volume engine first, deep engine fallback) so
  // anything that scored in Step 1 also feeds Step 2 — otherwise OpenSea-only collections
  // (e.g. some Robinhood contracts) would 404 here.
  const score = (await scoreOne(chain, contract)) ?? (await scoreCollection(chain, contract));
  if (!score) {
    return NextResponse.json({ error: "not an NFT contract on this chain" }, { status: 404 });
  }

  try {
    const narrative = await researchNarrative(provider, score);
    cache.set(key, { at: Date.now(), data: narrative });
    return NextResponse.json(narrative);
  } catch (e) {
    if (e instanceof NoKeyError) {
      return NextResponse.json(
        { error: `add ${providerEnvVar(e.provider)} to .env.local to enable ${e.provider}` },
        { status: 503 },
      );
    }
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "narrative failed" },
      { status: 502 },
    );
  }
}
