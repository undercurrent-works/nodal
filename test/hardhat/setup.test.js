// Runs in a Hardhat project with Reef's contracts, NodalRouter.sol (imports without "@5.0.2"), both adapters, deploy/NodalSetup.sol and HostileRouter.sol.
const { expect } = require("chai"); const { ethers } = require("hardhat"); const E = (n) => ethers.parseEther(String(n));
const REEF = ethers.encodeBytes32String("reef"), DAGX = ethers.encodeBytes32String("dagx");
describe("NodalSetup: the whole deployment in one transaction", function () {
  let me, k2, k3, user, treasury, w, rf, rr, df, dr, reefAdapter, ms, tok, dtok, cfg, D;
  const dex = async () => { const f = await (await ethers.getContractFactory("ReefFactory")).deploy(me.address); return [f, await (await ethers.getContractFactory("ReefRouter")).deploy(f.target, w.target)]; };
  beforeEach(async () => {
    [me, k2, k3, user, treasury] = await ethers.getSigners();
    w = await (await ethers.getContractFactory("contracts/reef/WBDAG.sol:WBDAG")).deploy(); [rf, rr] = await dex(); [df, dr] = await dex();
    const M = await ethers.getContractFactory("MockERC20"); tok = await M.deploy("Both", "BOTH", E(1e9)); dtok = await M.deploy("Dagx only", "DO", E(1e9));
    D = (await ethers.provider.getBlock("latest")).timestamp + 36000;
    for (const [r, t, n, b] of [[rr, tok, 1e6, 1000], [dr, tok, 1.2e6, 1000], [dr, dtok, 1e6, 500]]) { await t.approve(r.target, ethers.MaxUint256); await r.addLiquidityBDAG(t.target, E(n), 0, 0, me.address, D, { value: E(b) }); }
    reefAdapter = await (await ethers.getContractFactory("NodalReefAdapter")).deploy(rr.target);
    const MS = await ethers.getContractFactory("contracts/reef/ReefAdminMultisig.sol:ReefAdminMultisig"); ms = await MS.deploy([me.address, k2.address, k3.address], 2);
    cfg = { reefAdapter: reefAdapter.target, dagxRouter: dr.target, wbdag: w.target, treasury: treasury.address, multisig: ms.target, cappedToken: tok.target, bdagCap: E(1e6), tokenCap: E(1e6), reefToken: tok.target, dagxToken: dtok.target };
  });
  const go = async (over = {}) => { const s = await (await ethers.getContractFactory("NodalSetup")).deploy({ ...cfg, ...over }); return [await ethers.getContractAt("NodalRouter", await s.router()), await ethers.getContractAt("NodalDagxAdapter", await s.dagxAdapter()), s]; };
  const viaMs = async (to, data) => { await ms.submitTransaction(to, 0, data); const id = (await ms.transactionCount()) - 1n; await ms.connect(k2).confirmTransaction(id); await ms.executeTransaction(id); return (await ms.transactions(id)).executed; };

  it("ends up exactly as planned: owner, fee, limits, both sources", async () => {
    const [n, a, s] = await go();
    expect(await n.owner()).to.equal(ms.target); expect(await n.feeBps()).to.equal(0n); expect(await n.treasury()).to.equal(treasury.address); expect(await n.paused()).to.equal(false);
    expect(await n.maxAmountIn(ethers.ZeroAddress)).to.equal(E(1e6)); expect(await n.maxAmountIn(tok.target)).to.equal(E(1e6)); expect(await n.wrappedNative(w.target)).to.equal(true);
    expect([...(await n.allSourceIds())]).to.deep.equal([REEF, DAGX]); expect([...(await n.sources(REEF))]).to.deep.equal([reefAdapter.target, "Reef", true]); expect([...(await n.sources(DAGX))]).to.deep.equal([a.target, "DAGX", true]);
    expect(await a.dagx()).to.equal(dr.target); await expect(n.setFeeBps(1)).to.be.reverted; await expect(me.sendTransaction({ to: s.target, value: 1 })).to.be.reverted;
    expect(await viaMs(n.target, n.interface.encodeFunctionData("setSourceActive", [DAGX, false]))).to.equal(true); expect((await n.sources(DAGX)).active).to.equal(false);
  });
  it("refuses to deploy when something is off", async () => {
    const w2 = await (await ethers.getContractFactory("contracts/reef/WBDAG.sol:WBDAG")).deploy();
    const f = await (await ethers.getContractFactory("ReefFactory")).deploy(me.address), other = await (await ethers.getContractFactory("ReefRouter")).deploy(f.target, w2.target);
    await expect(go({ dagxRouter: other.target })).to.be.revertedWith("DAGX: other WBDAG"); await expect(go({ dagxToken: w2.target })).to.be.revertedWith("DAGX doesn't quote");
    await expect(go({ reefToken: dtok.target })).to.be.revertedWith("Reef doesn't quote"); await expect(go({ multisig: me.address })).to.be.reverted;
    await expect((await ethers.getContractFactory("NodalSetup1404")).deploy()).to.be.reverted;
  });
  it("quotes both, and a trade through either pays exactly the quote, in every direction", async () => {
    const [n] = await go(); const empty = async () => { for (const t of [tok, dtok, w]) expect(await t.balanceOf(n.target)).to.equal(0n); expect(await ethers.provider.getBalance(n.target)).to.equal(0n); };
    const buy = [w.target, tok.target], q = await n.quoteAll(E(10), buy); expect(q.netOuts[1]).to.be.gt(q.netOuts[0]);
    for (const [id, i] of [[REEF, 0], [DAGX, 1]]) { const q1 = (await n.quoteAll(E(10), buy)).netOuts[i], b0 = await tok.balanceOf(user.address); await n.connect(user).swapExactBDAGForTokens(id, q1, buy, D, { value: E(10) }); expect((await tok.balanceOf(user.address)) - b0).to.equal(q1); await empty(); }
    await tok.connect(user).approve(n.target, ethers.MaxUint256); const sell = [tok.target, w.target];
    for (const [id, i] of [[REEF, 0], [DAGX, 1]]) { const q1 = (await n.quoteAll(E(500), sell)).netOuts[i]; const e0 = await ethers.provider.getBalance(user.address), tx = await n.connect(user).swapExactTokensForBDAG(id, E(500), q1, sell, D), rc = await tx.wait(); expect((await ethers.provider.getBalance(user.address)) - e0 + rc.gasUsed * tx.gasPrice).to.equal(q1); await empty(); }
    const two = [tok.target, w.target, dtok.target], q2 = await n.quoteAll(E(500), two); expect(q2.netOuts[0]).to.equal(0n); const b1 = await dtok.balanceOf(user.address);
    await n.connect(user).swapExactTokensForTokens(DAGX, E(500), q2.netOuts[1], two, D); expect((await dtok.balanceOf(user.address)) - b1).to.equal(q2.netOuts[1]); await empty();
    await expect(n.connect(user).swapExactTokensForTokens(REEF, E(500), 0, two, D)).to.be.reverted;
    await expect(n.connect(user).swapExactBDAGForTokens(DAGX, q.netOuts[1] * 2n, buy, D, { value: E(10) })).to.be.revertedWith("slippage"); await empty();
  });
  it("the BDAG limit holds on the second source too, also in the middle of a route", async () => {
    const [n] = await go({ bdagCap: E(5) }); await expect(n.connect(user).swapExactBDAGForTokens(DAGX, 0, [w.target, tok.target], D, { value: E(6) })).to.be.revertedWith("exceeds per-tx cap");
    await tok.transfer(user.address, E(100000)); await tok.connect(user).approve(n.target, ethers.MaxUint256); await expect(n.connect(user).swapExactTokensForTokens(DAGX, E(50000), 0, [tok.target, w.target, dtok.target], D)).to.be.revertedWith("exceeds per-tx cap");
  });
  it("if DAGX turned hostile: nobody loses their money through Nodal, Reef keeps working, and the multisig can switch it off", async () => {
    const h = await (await ethers.getContractFactory("HostileRouter")).deploy(w.target); const [n] = await go({ dagxRouter: h.target });
    await tok.transfer(user.address, E(1000)); await tok.connect(user).approve(n.target, ethers.MaxUint256); const b0 = await tok.balanceOf(user.address);
    await expect(n.connect(user).swapExactBDAGForTokens(DAGX, 1, [w.target, tok.target], D, { value: E(1) })).to.be.revertedWith("slippage");
    await expect(n.connect(user).swapExactTokensForBDAG(DAGX, E(10), 1, [tok.target, w.target], D)).to.be.revertedWith("slippage"); expect(await tok.balanceOf(user.address)).to.equal(b0);
    const reefOk = async () => { const q = (await n.quoteAll(E(1), [w.target, tok.target])).netOuts[0]; await n.connect(user).swapExactBDAGForTokens(REEF, q, [w.target, tok.target], D, { value: E(1) }); };
    await reefOk(); await h.setMode(2); expect((await n.quoteAll(E(1), [w.target, tok.target])).netOuts[1]).to.equal(0n); await reefOk();
    await h.setMode(3); const q = (await n.quote(REEF, E(1), [w.target, tok.target])).netOut; await n.connect(user).swapExactBDAGForTokens(REEF, q, [w.target, tok.target], D, { value: E(1) }); // even if it hangs, Reef can be asked on its own
    await viaMs(n.target, n.interface.encodeFunctionData("setSourceActive", [DAGX, false])); await reefOk(); await expect(n.connect(user).swapExactBDAGForTokens(DAGX, 0, [w.target, tok.target], D, { value: E(1) })).to.be.revertedWith("source unavailable");
  });
  it("gas for the deployment", async () => { const [, , s] = await go(); const r = await s.deploymentTransaction().wait(); console.log("      gas used", r.gasUsed); });
});
