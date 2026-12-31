# Nodal

A DEX aggregator for BlockDAG (chain ID 1404). Nodal compares the liquidity sources registered with its router contract and sends each trade through whichever one returns the most, with any routing fee shown as its own line (currently 0%; capped at 1% in the contract).

**Status: beta.** The router is live on BlockDAG mainnet with **two liquidity sources**: Reef (since 30 Sep 2026, built by the same team as Nodal) and DAGX (since 27 Dec 2026, built by another team; its pools can be upgraded by that team after a 2-day wait). Trades are capped at 1,000,000 BDAG (going in, coming out or passing through the route) and 1,000,000 NOCAP each during the beta. The website's Swap tab trades live through NodalRouter; the Bridge tab is still a labelled preview.

- Website: https://nodaldex.fyi
- Chain: BlockDAG, chain ID `1404` (`0x57c`)
- Explorer: https://explorer.east.bdag-us.org (the verified source of all three Nodal contracts is on https://explorer.bdagexplorer.com, see below)

## Deployed contracts

| What | Address |
|---|---|
| NodalRouter (since 27 Dec 2026) | `0xA94718d1C312DC741f2D6eEb27eC037615439662` |
| NodalRouter v2 (retired and paused 27 Dec 2026) | `0x085f21378683Ca64425c39d751ce44DDe890137D` |
| NodalRouter v1 (retired 22 Dec 2026) | `0xA06f8a856896aA1836f04F758C1E5Ac5dbe24672` |
| Owner: 2-of-3 multisig (Trezor + 2 Ledgers) | `0x4E2401bFD24c66166fABF9Cc5cD5B6B2c5c860fc` |
| Treasury (fee recipient) | `0x8A8F4E1d70F889C5aA2579E8ff2826e4fE8B2127` |
| NodalReefAdapter (registered as source `reef`) | `0x4b60D344eDA7E3D859739B5AbC1176d756E22d56` |
| NodalDagxAdapter (registered as source `dagx`) | `0xf32dAfdDab9D3aaf59DBD92b32CcB1da564aeDf2` |

RPC endpoints are not hard-coded any more. `functions/api/rpcs.js` (a Cloudflare Pages Function, served at
https://nodaldex.fyi/api/rpcs; the logic lives in `api/_rpcList.js`) reads the community node board at https://bdag.community/chain#nodes and returns the
endpoints it lists, marking which are healthy (on chain 1404, near the head, matching block hashes). Nodes the board
flags as the fork or retired are never used. The site's quotes and RPC status panel use that list, so a node that
shuts down drops off and a new one appears without a site update. If the list can't be loaded, the site falls back to
the built-in list in `src/rpcRegistry.js`. Handshake and Reef use the same endpoint.

## What's in the repo

| Path | Purpose |
|---|---|
| `NodalRouter.sol` | The aggregator contract: Ownable, ReentrancyGuard, Pausable, per-token deposit caps, fee hard-capped at 1% (currently 0%) |
| `NodalMocks.sol` | **Testing only.** Mock ERC20 and mock DEX router for exercising the router without real liquidity |
| `REMIX-TESTING-GUIDE.md` | Step-by-step guide for the testing team (deploy, mint, quote, approve, swap in Remix) |
| `SEPOLIA-VALIDATION-GUIDE.md` | Validating the router against a real Uniswap V2 deployment on Sepolia |
| `testing/nodal-remix-frontend.html` | Standalone wallet-connected page for driving a deployed router during testing (open it in a browser; paste in the contract address) |
| `src/`, `index.html`, `public/` | The marketing/app website (React + Vite), deployed to Cloudflare Pages |
| `functions/api/rpcs.js`, `api/_rpcList.js` | The shared `/api/rpcs` list (Pages Function). `api/rpcs.js` + `vercel.json` are the old Vercel version: the domain moved to Cloudflare on 16 Dec 2026, so they can go once the Vercel project is deleted |
| `src/feed.js`, `functions/api/v1/` | The free price feed (`/api/v1/quote`, `/tokens`, `/dexes`): the same questions the Swap page asks NodalRouter, without a wallet or any library. Read-only |
| `embed/swap/`, `src/box.js` | The swap box other sites can add in an iframe. It has no wallet connection: it shows the price and opens Nodal to sign. Only `/embed/*` can be framed (`public/_headers`) |
| `public/developers.html`, `public/add-your-dex.html` | How to use the box, the links and the feed, and how a DEX gets added |
| `adapters/reef/` | `NodalReefAdapter.sol` lets Nodal route through Reef (Reef renames the V2 BDAG swap functions), plus its tests and `REEF-ACTIVATION-GUIDE.md` |
| `adapters/dagx/` | `NodalDagxAdapter.sol`, the same for DAGX |
| `deploy/` | The one-transaction deployment, its dry run and the steps |
| `docs/diagrams/` | Routing-architecture and fee-breakdown diagrams (SVG + PNG; the fee diagram shows the original 0.15% fee) |

## Compiler settings (important)

- Solidity **0.8.24** (pinned, not floating)
- OpenZeppelin **5.0.2** (Remix-style versioned imports)
- EVM version **Berlin**. BlockDAG's EVM targets Berlin. Paris or Shanghai will compile fine but then fail on every call.

## Running the website locally

```bash
npm install
npm run dev      # local dev server
npm run build    # production build into dist/
npm test         # the /api/rpcs function, with the node board stood in for
```

Hosting: Cloudflare Pages (free plan), connected to this repo. Build command `npm run build`, output folder
`dist`; the `functions/` folder is picked up automatically. Pushes to `main` redeploy the site.

## Admin actions (via the multisig)

Since 30 Sep 2026 (block 22931119) NodalRouter is owned by `0x4E2401bF…60fc`, a multisig (2-of-3 since 9 Oct 2026, previously 2-of-2) whose owners are
`0x306208Aa25A5BBAB22Bd9208c4178b9f2Dd929FD` (Trezor), `0x33D599DD7C9e1C11b6DC4a48AE209D0f066CF91A` (Ledger) and
`0xA874Ff1255379E01F6596cDB0EE631891Fe27767` (second Ledger, added by multisig transaction 0, block 23977207).
The pause/unpause path was drilled through the multisig on 9 Oct 2026 (transactions 1 and 2, blocks 23980687 and 23981053).
It's the same `ReefAdminMultisig` contract that holds Reef's `feeToSetter`. Fees still go to the treasury wallet above.

Every owner-only call takes three steps: **submit** (first signature), **confirm** (second signature), **execute** (anyone).

### In Remix (works with both hardware wallets through MetaMask)

1. Load NodalRouter at `0xA947…9662`. Fill in the inputs of the function you want, e.g. `pause`, then click its
   **Calldata** copy button. **Don't** click Transact; your wallet isn't the owner any more, so it would just fail.
2. Load the multisig at `0x4E2401bFD24c66166fABF9Cc5cD5B6B2c5c860fc` using this interface:

   ```solidity
   // SPDX-License-Identifier: MIT
   pragma solidity 0.8.24;
   interface NodalMultisig {
       function submitTransaction(address to, uint256 value, bytes calldata data) external returns (uint256);
       function confirmTransaction(uint256 txId) external;
       function executeTransaction(uint256 txId) external;
       function transactionCount() external view returns (uint256);
       function confirmationCount(uint256 txId) external view returns (uint256);
       function transactions(uint256 txId) external view returns (address to, uint256 value, bytes memory data, bool executed);
       function getOwners() external view returns (address[] memory);
       function required() external view returns (uint256);
   }
   ```
3. MetaMask on the **Trezor** account: `submitTransaction(0xA94718d1C312DC741f2D6eEb27eC037615439662, 0, <pasted calldata>)`.
   The new `txId` is `transactionCount() - 1`.
4. MetaMask on the **Ledger** account: `confirmTransaction(txId)`.
5. Any account: `executeTransaction(txId)`, then check `transactions(txId)` shows `executed: true`.

### With the reef-dex script (alternative)

Run `scripts/propose-multisig-tx.js` from the `reef-dex` project, with `MS_TARGET` pointed at NodalRouter. Use the
submit step from a network whose signer is one of the two owners (`blockdagLedger` for the Ledger).

```bash
MS_CMD=submit  MS_TARGET=0xA94718d1C312DC741f2D6eEb27eC037615439662 MS_SIG="pause()" \
  npx hardhat run scripts/propose-multisig-tx.js --network blockdagLedger
MS_CMD=confirm MS_TXID=<txId> npx hardhat run scripts/propose-multisig-tx.js --network <other owner>
MS_CMD=execute MS_TXID=<txId> npx hardhat run scripts/propose-multisig-tx.js --network blockdag
MS_CMD=status  MS_TXID=<txId> npx hardhat run scripts/propose-multisig-tx.js --network blockdag
```

The multisig does not revert if the inner call fails. It emits `ExecutionFailed` and leaves the proposal retryable,
so always check `executed: true` afterwards.

Common `MS_SIG` / `MS_ARGS` values:

| Action | `MS_SIG` | `MS_ARGS` |
|---|---|---|
| Emergency stop | `pause()` | none |
| Resume | `unpause()` | none |
| Switch a source off/on | `setSourceActive(bytes32,bool)` | `0x7265656600000000000000000000000000000000000000000000000000000000,false` |
| Add a new DEX (also add it to `src/dexes.js`) | `registerSource(bytes32,address,string)` | `<id>,<router or adapter>,<Name>` |
| Mark a wrapped-BDAG token (counts towards the BDAG cap) | `setWrappedNative(address,bool)` | `<token>,true` |
| Change a trade cap | `setMaxAmountIn(address,uint256)` | `<token, or 0x000…000 for BDAG>,<amount in wei>` |
| Change the fee (max 100 = 1%) | `setFeeBps(uint16)` | `15` |
| Change fee recipient | `setTreasury(address)` | `<address>` |

**Never** submit `renounceOwnership()`. It would lock these controls forever.

## Source verification

- **NodalRouter** (`0xA94718d1C312DC741f2D6eEb27eC037615439662`) and **NodalDagxAdapter** (`0xf32dAfdDab9D3aaf59DBD92b32CcB1da564aeDf2`): the code on chain is identical to what
  `deploy/NodalSetup1404.flat.sol` compiles to (OpenZeppelin 5.0.2 inlined; Solidity 0.8.24, optimizer on / 200 runs, EVM `berlin`), apart from
  the metadata fingerprint and the DAGX router address stored in the adapter. Checked on 27 Dec 2026.
  Both are verified on explorer.bdagexplorer.com since the same day.
- **NodalReefAdapter** (`0x4b60D344eDA7E3D859739B5AbC1176d756E22d56`) is verified there too. The published source is
  `verify/NodalReefAdapter.sol` with a few extra comment lines at the top. The Reef router address it was deployed with,
  `0xbd6fbA41Ab84292163A599510a12d6Bf8B7CCc76`, can be read with the adapter's public `reef()` function.

The explorer says "partial match" for these contracts. It normally means that the code matches and only the metadata
fingerprint at the end of the bytecode differs.

To verify a contract there: single file, Solidity 0.8.24, EVM `berlin`, optimizer on / 200 runs, viaIR off, MIT. If it says
"no cached deployed bytecode", open the contract's page on the explorer once and try again.

## Reporting a vulnerability

Please report security issues privately to **security@nodaldex.fyi**, not in public issues, so they can be fixed
(or the router paused) first.

## Disclaimer

Experimental software on an early-stage chain. The source is published and has been checked with Slither and fuzz/invariant tests (results and how to re-run them: [`security/`](security/README.md)), but it has not had an independent third-party audit. Contract ownership is held by a 2-of-3 hardware-wallet multisig.
