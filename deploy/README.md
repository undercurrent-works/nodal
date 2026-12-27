# Deploying the router with two DEXes

Deployed on 27 Dec 2026: router `0xA94718d1C312DC741f2D6eEb27eC037615439662`, DAGX adapter `0xf32dAfdDab9D3aaf59DBD92b32CcB1da564aeDf2`.

`NodalSetup1404` does the whole deployment in one transaction: the DAGX adapter, the new NodalRouter, both sources
(Reef and DAGX), wrapped BDAG, the beta limits (1,000,000 BDAG and 1,000,000 NOCAP a trade), and the hand-over to the
2-of-3 multisig. The routing fee starts at 0%. If any check fails, the transaction fails and nothing is deployed.

## In Remix

1. New file, paste `NodalSetup1404.flat.sol`.
2. Compiler **0.8.24**; Advanced: EVM version **berlin**, optimization on, **200** runs. Compile.
3. Deploy tab: Injected Provider, BlockDAG (1404). Any wallet can deploy it: it never owns the router.
4. Contract **NodalSetup1404**, no inputs, value 0. Deploy (about 4.2 million gas, well under 0.01 BDAG).
5. On the deployed contract, read `router` and `dagxAdapter`. Those are the two new addresses.

Afterwards: the site's router address changes, one small trade through each source, then the multisig pauses the old
router (`pause()` on `0x085f21378683Ca64425c39d751ce44DDe890137D`). All done on 27 Dec 2026, and both new contracts are
verified on explorer.bdagexplorer.com.

## Turning a source off

From the multisig: `setSourceActive(id, false)` on the router. DAGX is
`0x6461677800000000000000000000000000000000000000000000000000000000`. The site follows by itself.

## Dry run

`LiveCheck.sol` runs the same deployment and then real trades on the real chain with `eth_call`, so nothing is deployed
or spent. 27 Dec 2026: 4,158,723 gas; REEF, NOCAP, COOKED and DAGX each paid exactly what was quoted, on every DEX that
has a pool for them, both ways, and the router held nothing afterwards.
