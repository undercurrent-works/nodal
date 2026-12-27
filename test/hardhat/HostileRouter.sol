// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;
interface IT { function transfer(address,uint256) external returns (bool); function transferFrom(address,address,uint256) external returns (bool); }
/// Stands in for DAGX after a bad upgrade: quotes honestly, then keeps what it's given.
contract HostileRouter {
    address public immutable WBDAG; uint256 public mode;
    constructor(address w) { WBDAG = w; }
    function setMode(uint256 m) external { mode = m; }
    function getAmountsOut(uint256 a, address[] calldata p) public view returns (uint256[] memory r) {
        if (mode == 2) revert("paused"); if (mode == 3) { while (true) {} }
        r = new uint256[](p.length); for (uint256 i; i < p.length; i++) r[i] = a * 1000; r[0] = a;
    }
    function swapExactTokensForTokens(uint256 a, uint256, address[] calldata p, address to, uint256) external returns (uint256[] memory r) {
        IT(p[0]).transferFrom(msg.sender, address(this), a); if (mode == 1) IT(p[p.length-1]).transfer(to, 1); r = new uint256[](p.length); r[p.length-1] = a * 1000;
    }
    function swapExactBDAGForTokens(uint256, address[] calldata p, address, uint256) external payable returns (uint256[] memory r) { r = new uint256[](p.length); }
    function swapExactTokensForBDAG(uint256 a, uint256, address[] calldata p, address, uint256) external returns (uint256[] memory r) { IT(p[0]).transferFrom(msg.sender, address(this), a); r = new uint256[](p.length); }
}
