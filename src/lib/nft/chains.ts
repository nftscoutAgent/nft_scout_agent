// Chains covered by the current Alchemy NFT API key (verified: ETH, Polygon, Base = 200).
// Arbitrum/Optimism return 403 until enabled in the Alchemy app; BSC is unsupported by
// the NFT API. Add a chain here only after confirming the key returns 200 for it.
export type ChainId =
  | "eth-mainnet"
  | "polygon-mainnet"
  | "base-mainnet"
  | "robinhood-mainnet";

export interface ChainMeta {
  id: ChainId;
  label: string;
  native: string; // floor price currency
  source: "alchemy" | "blockscout"; // on-chain data provider for this chain
  hasFloor: boolean; // is floor coverage comprehensive enough that a MISSING floor is a real
  // negative signal? true = ETH/Base (OpenSea via Alchemy). false = Polygon (Alchemy floor not
  // enabled) and Robinhood (only Assetra on-chain listings readable; Seaport orders aren't) —
  // there, a null floor is a coverage gap, not a dead market, so don't penalize it.
  explorer: (addr: string) => string;
  opensea: (addr: string) => string; // marketplace / token page link
}

export const CHAINS: Record<ChainId, ChainMeta> = {
  "eth-mainnet": {
    id: "eth-mainnet",
    label: "Ethereum",
    native: "ETH",
    source: "alchemy",
    hasFloor: true,
    explorer: (a) => `https://etherscan.io/address/${a}`,
    opensea: (a) => `https://opensea.io/assets/ethereum/${a}`,
  },
  "polygon-mainnet": {
    id: "polygon-mainnet",
    label: "Polygon",
    native: "MATIC",
    source: "alchemy",
    hasFloor: false,
    explorer: (a) => `https://polygonscan.com/address/${a}`,
    opensea: (a) => `https://opensea.io/assets/matic/${a}`,
  },
  "base-mainnet": {
    id: "base-mainnet",
    label: "Base",
    native: "ETH",
    source: "alchemy",
    hasFloor: true,
    explorer: (a) => `https://basescan.org/address/${a}`,
    opensea: (a) => `https://opensea.io/assets/base/${a}`,
  },
  // Robinhood Chain — no Alchemy NFT coverage and no marketplace aggregator, so signals
  // come from Blockscout and there is no floor price (distribution + activity only).
  "robinhood-mainnet": {
    id: "robinhood-mainnet",
    label: "Robinhood",
    native: "ETH",
    source: "blockscout",
    hasFloor: false, // only Assetra on-chain floor readable; Seaport-traded collections aren't
    explorer: (a) => `https://robinhoodchain.blockscout.com/token/${a}`,
    opensea: (a) => `https://robinhoodchain.blockscout.com/token/${a}`,
  },
};

export const CHAIN_IDS = Object.keys(CHAINS) as ChainId[];

export function isChainId(v: string): v is ChainId {
  return v in CHAINS;
}
