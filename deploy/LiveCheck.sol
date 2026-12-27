// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;
import "./NodalSetup.sol";
/// A dry run on the real chain: sent with eth_call, so nothing is deployed and nothing is spent. It runs NodalSetup1404, then
/// buys and sells REEF, DAGX, COOKED and NOCAP through both sources, and returns what each trade was quoted and paid.
/// For each token and source: quote, received, quote back, received back. Then owner, fee, leftovers and the BDAG limit.
contract LiveCheck {
    constructor() payable {
        NodalSetup1404 s = new NodalSetup1404(); NodalRouter r = s.router();
        address W = 0x62ba5c4F067989a7f6644488C875bEa69Bfa1FBA; address[4] memory T = [0xb7a1e198767bf0fd4C1C3805b9757369e1c3F416, 0xa1585D03bBa91EF44f20C3D67474f7eC79650D2a, 0xd95C548B144682f4EF49728944505D8506861B1B, 0x17AEE3EEDA0d12E3A6a9A6078d028B88F9C91752];
        uint256[] memory o = new uint256[](4 * 2 * 4 + 6); uint256 k; uint256 amt = msg.value / 20;
        for (uint256 t; t < 4; t++) for (uint256 i; i < 2; i++) {
            address[] memory p = new address[](2); p[0] = W; p[1] = T[t]; bytes32 id = i == 0 ? bytes32("reef") : bytes32("dagx"); uint256 a = t == 2 && i == 1 ? amt / 100 : amt;
            (, , , uint256[] memory n) = r.quoteAll(a, p); o[k] = n[i];
            if (n[i] > 0) {
                o[k + 1] = r.swapExactBDAGForTokens{value: a}(id, n[i], p, block.timestamp);
                (p[0], p[1]) = (p[1], p[0]); IERC20(T[t]).approve(address(r), o[k + 1]);
                (, , , n) = r.quoteAll(o[k + 1], p); o[k + 2] = n[i]; o[k + 3] = r.swapExactTokensForBDAG(id, o[k + 1], n[i], p, block.timestamp);
            }
            k += 4;
        }
        o[k++] = uint256(uint160(r.owner())); o[k++] = r.feeBps(); o[k++] = address(r).balance; o[k++] = IERC20(W).balanceOf(address(r)); o[k++] = r.maxAmountIn(address(0)); o[k++] = address(s.dagxAdapter()).balance;
        bytes memory out = abi.encode(o); assembly { return(add(out, 32), mload(out)) }
    }
    receive() external payable {}
}
