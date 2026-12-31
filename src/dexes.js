// The DEXes Nodal knows, and where they and Nodal's router live. No libraries here, so the price feed and the swap box can
// use the same list as the site.
const env = (typeof import.meta !== "undefined" && import.meta.env) || {};
export const ROUTER = env.VITE_NODAL_ROUTER || "0xA94718d1C312DC741f2D6eEb27eC037615439662"; // NodalRouter, since 27 Dec 2026
export const WBDAG = env.VITE_WBDAG || "0x62ba5c4F067989a7f6644488C875bEa69Bfa1FBA";
// Each DEX's factory is where its pools, and so its tokens, are found. hide: pool numbers that aren't shown (Reef's is the
// BDAG/CTEST test pool; it still routes by address). lockers: contracts that hold locked LP.
export const DEXES = [
  { key: "reef", name: "Reef", factory: env.VITE_REEF_FACTORY || "0x9603042044b6B1A1637c508F731ba01219142239", hide: new Set([1]) },
  { key: "dagx", name: "DAGX", factory: env.VITE_DAGX_FACTORY || "0xb354FAC22A95D67B345F2Dd74b4acA23339434D6", hide: new Set(), lockers: ["0x5Fd8f82a1Fc1fA061471F31c7Afeb2e111Fd0a98"] },
];
