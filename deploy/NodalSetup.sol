// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import "../NodalRouter.sol";
import "../adapters/dagx/NodalDagxAdapter.sol";

interface IHasWBDAG { function WBDAG() external view returns (address); }
interface IMultisig { function required() external view returns (uint256); }

/**
 * NodalSetup
 * =============================================================================
 * Puts the new NodalRouter live in ONE transaction: deploys the DAGX adapter and
 * the router, registers Reef and DAGX, sets the beta limits, and hands the router
 * to the 2-of-3 multisig. There is no moment where a single wallet owns it, and
 * if any check below fails nothing is deployed at all.
 *
 * After its constructor this contract does nothing: it has no functions besides
 * the two addresses, owns nothing and can receive nothing.
 */
contract NodalSetup {
    NodalRouter public immutable router;
    NodalDagxAdapter public immutable dagxAdapter;

    struct Config {
        address reefAdapter; // the one in use since 30 Sep 2026
        address dagxRouter;
        address wbdag;
        address treasury;
        address multisig;
        address cappedToken;
        uint256 bdagCap;
        uint256 tokenCap;
        address reefToken; // a token with a Reef pool, to check that Reef quotes
        address dagxToken; // a token with a DAGX pool, to check that DAGX quotes
    }

    constructor(Config memory c) {
        // Both DEXes must use the same wrapped BDAG, or one path couldn't be quoted on both.
        require(IHasWBDAG(c.reefAdapter).WBDAG() == c.wbdag, "Reef: other WBDAG");
        require(IHasWBDAG(c.dagxRouter).WBDAG() == c.wbdag, "DAGX: other WBDAG");
        require(IMultisig(c.multisig).required() >= 2, "owner is not a multisig");

        NodalDagxAdapter a = new NodalDagxAdapter(c.dagxRouter);
        NodalRouter r = new NodalRouter(c.treasury);
        r.registerSource("reef", c.reefAdapter, "Reef");
        r.registerSource("dagx", address(a), "DAGX");
        r.setWrappedNative(c.wbdag, true);
        r.setMaxAmountIn(address(0), c.bdagCap);
        r.setMaxAmountIn(c.cappedToken, c.tokenCap);

        // Each source answers for a token it has a pool for.
        address[] memory path = new address[](2);
        path[0] = c.wbdag;
        path[1] = c.reefToken;
        (, , , uint256[] memory out) = r.quoteAll(1 ether, path);
        require(out[0] > 0, "Reef doesn't quote");
        path[1] = c.dagxToken;
        (, , , out) = r.quoteAll(1 ether, path);
        require(out[1] > 0, "DAGX doesn't quote");

        r.transferOwnership(c.multisig);
        require(r.owner() == c.multisig && r.feeBps() == 0, "not handed over");
        router = r;
        dagxAdapter = a;
    }
}

/// @notice NodalSetup with the addresses for BlockDAG chain 1404 filled in: this is the one to deploy.
contract NodalSetup1404 is NodalSetup {
    constructor() NodalSetup(Config({
        reefAdapter: 0x4b60D344eDA7E3D859739B5AbC1176d756E22d56,
        dagxRouter:  0xA7E992ebaF6505d568F641089129af633d7C684D,
        wbdag:       0x62ba5c4F067989a7f6644488C875bEa69Bfa1FBA,
        treasury:    0x8A8F4E1d70F889C5aA2579E8ff2826e4fE8B2127,
        multisig:    0x4E2401bFD24c66166fABF9Cc5cD5B6B2c5c860fc,
        cappedToken: 0x17AEE3EEDA0d12E3A6a9A6078d028B88F9C91752, // NOCAP
        bdagCap:     1_000_000 ether,
        tokenCap:    1_000_000 ether,
        reefToken:   0xb7a1e198767bf0fd4C1C3805b9757369e1c3F416, // REEF
        dagxToken:   0xa1585D03bBa91EF44f20C3D67474f7eC79650D2a  // DAGX
    })) {
        require(block.chainid == 1404, "wrong chain");
    }
}
