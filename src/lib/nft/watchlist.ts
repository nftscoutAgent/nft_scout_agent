import type { ChainId } from "./chains";
import { CHAINS } from "./chains";
import { discoverNfts } from "./blockscout";
import { discoverCollections, type Sort } from "./discovery";

export interface WatchItem {
  contract: string;
  chain: ChainId;
}

// Curated seed decks per chain. ETH addresses verified against Alchemy metadata by
// scripts/verify-watchlist.mjs. Chains without a curated deck (Robinhood) are discovered
// live from Blockscout so switching chains shows that chain's real NFTs.
const STATIC: Partial<Record<ChainId, WatchItem[]>> = {
  "eth-mainnet": [
    { contract: "0xBC4CA0EdA7647A8aB7C2061c2E118A18a936f13D", chain: "eth-mainnet" }, // BAYC
    { contract: "0x60E4d786628Fea6478F785A6d7e704777c86a7c6", chain: "eth-mainnet" }, // MAYC
    { contract: "0xED5AF388653567Af2F388E6224dC7C4b3241C544", chain: "eth-mainnet" }, // Azuki
    { contract: "0xBd3531dA5CF5857e7CfAA92426877b022e612cf8", chain: "eth-mainnet" }, // Pudgy Penguins
    { contract: "0x524cAB2ec69124574082676e6F654a18df49A048", chain: "eth-mainnet" }, // Lil Pudgys
    { contract: "0x49cF6f5d44E70224e2E23fDcdd2C053F30aDA28B", chain: "eth-mainnet" }, // CloneX
    { contract: "0x8a90CAb2b38dba80c64b7734e58Ee1dB38B8992e", chain: "eth-mainnet" }, // Doodles
    { contract: "0x23581767a106ae21c074b2276D25e5C3e136a68b", chain: "eth-mainnet" }, // Moonbirds
    { contract: "0x5Af0D9827E0c53E4799BB226655A1de152A425a5", chain: "eth-mainnet" }, // Milady
    { contract: "0x1A92f7381B9F03921564a437210bB9396471050C", chain: "eth-mainnet" }, // Cool Cats
    { contract: "0x769272677faB02575E84945F03Eca517ACc544Cc", chain: "eth-mainnet" }, // Captainz
    { contract: "0x8821BeE2ba0dF28761AffF119D66390D594CD280", chain: "eth-mainnet" }, // DeGods (ETH)
  ],
  // Verified 2026-07-11 via Alchemy getContractMetadata (tokenType==ERC721). Alchemy has no
  // top-collection endpoint, so these are hand-picked + verified, not auto-discovered.
  "polygon-mainnet": [
    { contract: "0x670fd103b1a08628e9557cD66B87DeD841115190", chain: "polygon-mainnet" }, // y00ts
    { contract: "0x86935F11C86623deC8a25696E1C19a8659CbF95d", chain: "polygon-mainnet" }, // Aavegotchi
    { contract: "0x9d305a42A3975Ee4c1C57555BeD5919889DCE63F", chain: "polygon-mainnet" }, // Sandbox LAND
    { contract: "0x251be3a17af4892035c37ebf5890f4a4d889dcad", chain: "polygon-mainnet" }, // Courtyard
    { contract: "0xDb46d1Dc155634FbC732f92E853b10B288AD5a1d", chain: "polygon-mainnet" }, // Lens Profiles
    { contract: "0x5492Ef6aEebA1A3896357359eF039a8B11621b45", chain: "polygon-mainnet" }, // Chumbi
  ],
  "base-mainnet": [
    { contract: "0xf0d0df7142f60f7f3847463a509fd8969e3e3a27", chain: "base-mainnet" }, // Tiny Based Frogs
    { contract: "0xa449b4f43d9a33fcdcf397b9cc7aa909012709fd", chain: "base-mainnet" }, // onchain gaias
    { contract: "0x617978b8af11570c2dab7c39163a8bde1d282407", chain: "base-mainnet" }, // Based Bits
  ],
};

// Back-compat export (ETH deck).
export const WATCHLIST: WatchItem[] = STATIC["eth-mainnet"]!;

const TARGET = 24; // watchlist size

// Watchlist for a chain, ordered by `sort` (trending / top / new). Live discovery drives the
// list; the curated seed is only a fallback if discovery returns nothing (e.g. no key + CoinGecko
// down). Blockscout chains (Robinhood) discover via Blockscout (holders-ranked; sort ignored).
export async function getWatchlist(chain: ChainId, sort: Sort = "trending"): Promise<WatchItem[]> {
  const isBlockscout = CHAINS[chain].source === "blockscout";
  // Blockscout (Robinhood) is slow/flaky and each collection walks several transfer pages, so
  // keep that list smaller; Alchemy+OpenSea chains handle the full TARGET fine.
  const cap = isBlockscout ? 12 : TARGET;
  const discovered = isBlockscout
    ? await discoverNfts(chain, cap)
    : await discoverCollections(chain, cap, sort);

  const seen = new Set<string>();
  const out: WatchItem[] = [];
  const add = (contract: string) => {
    const k = contract.toLowerCase();
    if (out.length >= TARGET || seen.has(k)) return;
    seen.add(k);
    out.push({ contract, chain });
  };
  discovered.forEach(add);

  // Fallback only if discovery came back empty — keep a usable list rather than a blank page.
  if (out.length === 0) (STATIC[chain] ?? []).forEach((w) => add(w.contract));

  return out.slice(0, TARGET);
}
