import { parseAbi } from 'viem';

/** Events of the PoolVault: deposits, spends, exits, state-tree leaves and encrypted notes. */
export const POOL_VAULT_EVENTS = parseAbi([
  'event Deposited(uint256 outputCommitment, address indexed asset, uint256 depositedValue, address indexed caller)',
  'event Transacted(uint256[] outputCommitments, uint256[] nullifierHashes, address indexed asset, uint256 withdrawnValue, address indexed caller)',
  'event Ragequit(address indexed ragequitter, address indexed asset, uint256 value, uint256 commitment, uint256 nullifierHash, uint256 label)',
  'event LeafInserted(uint256 _newLeaf, uint256 _root, uint256 _leafIndex)',
  'event LeafUpdated(uint256 _newLeaf, uint256 _root, uint256 _leafIndex)',
  'event LeavesInserted(uint256[] _newLeaves, uint256 _root, uint256 _startIndex)',
  'event Note(bytes32 indexed hint, bytes data)',
]);

/** Events of the Keystore: account leaves. */
export const KEYSTORE_EVENTS = parseAbi([
  'event LeafInserted(uint256 _newLeaf, uint256 _root, uint256 _leafIndex)',
  'event LeafUpdated(uint256 _newLeaf, uint256 _root, uint256 _leafIndex)',
  'event LeavesInserted(uint256[] _newLeaves, uint256 _root, uint256 _startIndex)',
]);

/** The Entrypoint names the depositor and the vetting fee. */
export const ENTRYPOINT_EVENTS = parseAbi([
  'event Deposited(address indexed _asset, address indexed _depositor, uint256 _value, uint256 _fee)',
]);

/** The ASP registry: encrypted labels in, roots out. */
export const ASP_REGISTRY_EVENTS = parseAbi([
  'event LabelRegistered(bytes _ciphertext)',
  'event ASPRootUpdated(uint256 indexed _root, bytes _ipfsCID)',
]);

/** The relay names the withdrawal recipient. */
export const RELAY_EVENTS = parseAbi([
  'event Relayed(address indexed _asset, address indexed _recipient, uint256 _recipientAmount, address indexed _feeRecipient, uint256 _fee, uint256 _gasFunding)',
]);

/** ASP registry writes. */
export const ASP_REGISTRY_ABI = parseAbi([
  'function updateASPRoot(uint256 aspRoot, bytes ipfsCID)',
  'function latestASPRoot() view returns (uint256)',
]);

/** The test dollar the faucet mints. */
export const TEST_DOLLAR_ABI = parseAbi(['function mint(address to, uint256 value)']);
