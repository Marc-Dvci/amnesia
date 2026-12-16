// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {TestDollar} from '../src/TestDollar.sol';

interface Vm {
  function prank(address) external;
  function expectRevert(bytes4) external;
  function assume(bool) external;
}

contract TestDollarTest {
  Vm private constant vm = Vm(address(uint160(uint256(keccak256('hevm cheat code')))));
  address private constant FAUCET = address(0xFA);
  address private constant MAYA = address(0xA1);
  address private constant SHOP = address(0xB2);

  TestDollar private dollar;

  function setUp() public {
    dollar = new TestDollar(FAUCET);
  }

  function _mint(address to, uint256 value) private {
    vm.prank(FAUCET);
    dollar.mint(to, value);
  }

  function test_hasEighteenDecimalsLikeUsdtOnBnbChain() public view {
    assert(dollar.decimals() == 18);
    assert(dollar.getOwner() == FAUCET);
  }

  function test_theFaucetMintsUpToTheCap() public {
    _mint(MAYA, dollar.MINT_CAP());
    assert(dollar.balanceOf(MAYA) == 10_000e18);
    assert(dollar.totalSupply() == 10_000e18);
  }

  function test_aMintAboveTheCapReverts() public {
    uint256 cap = dollar.MINT_CAP();
    vm.prank(FAUCET);
    vm.expectRevert(TestDollar.AboveMintCap.selector);
    dollar.mint(MAYA, cap + 1);
  }

  function test_nobodyElseCanMint() public {
    vm.prank(MAYA);
    vm.expectRevert(TestDollar.NotMinter.selector);
    dollar.mint(MAYA, 1);
  }

  function test_transferBeyondTheBalanceReverts() public {
    _mint(MAYA, 5);
    vm.prank(MAYA);
    vm.expectRevert(TestDollar.InsufficientBalance.selector);
    dollar.transfer(SHOP, 6);
  }

  function test_transferFromSpendsTheAllowance() public {
    _mint(MAYA, 10);
    vm.prank(MAYA);
    dollar.approve(SHOP, 7);
    vm.prank(SHOP);
    dollar.transferFrom(MAYA, SHOP, 4);
    assert(dollar.allowance(MAYA, SHOP) == 3);
    vm.prank(SHOP);
    vm.expectRevert(TestDollar.InsufficientAllowance.selector);
    dollar.transferFrom(MAYA, SHOP, 4);
  }

  function test_anUnlimitedAllowanceStaysUnlimited() public {
    _mint(MAYA, 10);
    vm.prank(MAYA);
    dollar.approve(SHOP, type(uint256).max);
    vm.prank(SHOP);
    dollar.transferFrom(MAYA, SHOP, 4);
    assert(dollar.allowance(MAYA, SHOP) == type(uint256).max);
  }

  function testFuzz_transfersConserveSupply(uint256 minted, uint256 sent) public {
    minted = minted % (10_000e18 + 1);
    vm.assume(sent <= minted);
    _mint(MAYA, minted);
    vm.prank(MAYA);
    dollar.transfer(SHOP, sent);
    assert(dollar.balanceOf(MAYA) + dollar.balanceOf(SHOP) == dollar.totalSupply());
  }
}
