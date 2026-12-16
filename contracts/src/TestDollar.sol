// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title TestDollar
/// @notice A BEP-20 dollar for BSC testnet, with 18 decimals like the USDT most people hold on BNB Chain.
/// The faucet mints it to a fresh wallet as if a client had just paid an invoice. It has no value.
contract TestDollar {
  string public constant name = 'Test USDT';
  string public constant symbol = 'tUSDT';
  uint8 public constant decimals = 18;

  /// @notice Most one call to {mint} may create: 10,000 dollars.
  uint256 public constant MINT_CAP = 10_000e18;

  /// @notice The only account that may mint (the faucet).
  address public immutable minter;

  uint256 public totalSupply;
  mapping(address => uint256) public balanceOf;
  mapping(address => mapping(address => uint256)) public allowance;

  event Transfer(address indexed from, address indexed to, uint256 value);
  event Approval(address indexed owner, address indexed spender, uint256 value);

  error NotMinter();
  error AboveMintCap();
  error ZeroAddress();
  error InsufficientBalance();
  error InsufficientAllowance();

  constructor(address _minter) {
    if (_minter == address(0)) revert ZeroAddress();
    minter = _minter;
  }

  /// @notice BEP-20 asks for an owner accessor; the minter is the only privileged account.
  function getOwner() external view returns (address) {
    return minter;
  }

  function mint(address to, uint256 value) external {
    if (msg.sender != minter) revert NotMinter();
    if (value > MINT_CAP) revert AboveMintCap();
    if (to == address(0)) revert ZeroAddress();
    totalSupply += value;
    unchecked {
      balanceOf[to] += value;
    }
    emit Transfer(address(0), to, value);
  }

  function approve(address spender, uint256 value) external returns (bool) {
    allowance[msg.sender][spender] = value;
    emit Approval(msg.sender, spender, value);
    return true;
  }

  function transfer(address to, uint256 value) external returns (bool) {
    _transfer(msg.sender, to, value);
    return true;
  }

  function transferFrom(address from, address to, uint256 value) external returns (bool) {
    uint256 allowed = allowance[from][msg.sender];
    if (allowed != type(uint256).max) {
      if (allowed < value) revert InsufficientAllowance();
      unchecked {
        allowance[from][msg.sender] = allowed - value;
      }
    }
    _transfer(from, to, value);
    return true;
  }

  function _transfer(address from, address to, uint256 value) private {
    if (to == address(0)) revert ZeroAddress();
    uint256 balance = balanceOf[from];
    if (balance < value) revert InsufficientBalance();
    unchecked {
      balanceOf[from] = balance - value;
      balanceOf[to] += value;
    }
    emit Transfer(from, to, value);
  }
}
