import { encodeAbiParameters, keccak256, parseAbi, parseAbiItem, zeroAddress } from 'viem'
import type { Hex } from './types.ts'

/**
 * Protocol facts for Robinhood Chain (id 4663): the Pons v3 launchpad and the Uniswap v4 contracts it trades on.
 * Sources: docs.ponsfamily.com/v3/contracts and the Uniswap v4 deployment on this chain.
 */
export const CHAIN_ID = 4663

export const ADDR = {
  ponsFactory: '0x134216dE473810945cD63d6c874e7a5c42E64ced',
  poolManager: '0x8366a39CC670B4001A1121B8F6A443A643e40951',
  stateView: '0xF3334192D15450CdD385c8B70e03f9A6bD9E673b',
  universalRouter: '0x8876789976dEcBfCbBbe364623C63652db8C0904',
  v4Quoter: '0xe202BB8dd524eE9C5E679e5B5809f7A373a982Ef',
  permit2: '0x000000000022D473030F116dDEE9F6B43aC78BA3',
  multicall3: '0xcA11bde05977b3631167028862bE2a173976CA11',
} as const satisfies Record<string, Hex>

/** Contracts that hold tokens for the protocol. They never count as holders. */
export const PROTOCOL_WALLETS: Hex[] = [
  ADDR.poolManager,
  zeroAddress,
  '0x000000000000000000000000000000000000dEaD',
  '0xa147624fD91Da5586ED01506ddF598888e7a4631', // Pons launch locker
  '0x18CDfF81E5Ae2a3ea6833F4B67450C6fDCe6E980', // Pons buyback vault
  '0xF4448C66031F84937C3393a046e003fC96fAC03e', // Pons graduation executor
]

/** Every Pons token has a fixed supply of one billion, with 18 decimals. */
export const TOTAL_SUPPLY = 1_000_000_000
/** Robinhood Chain makes about ten blocks a second. */
export const BLOCKS_PER_SECOND = 10

export const EVENTS = {
  launched: parseAbiItem('event TokenLaunchedInstant(address indexed token, address indexed deployer, address indexed pairToken, uint256 launchConfigId, uint256 positionId, int24 startTick)'),
  transfer: parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 value)'),
  poolRegistered: parseAbiItem('event PoolRegistered(bytes32 indexed poolId, address memecoin, address quoteToken, address creator)'),
}

export const ABI = {
  factory: parseAbi(['function hookOf(address token) view returns (address)']),
  /** Field 6 is the creator tax and field 9 the hook fee, both in basis points. */
  hook: parseAbi(['function launches(bytes32 poolId) view returns (bool, bool, address, address, address, address, uint16, uint16, uint16, uint16, uint16, bool, uint64)']),
  stateView: parseAbi([
    'function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)',
    'function getLiquidity(bytes32 poolId) view returns (uint128)',
  ]),
  erc20: parseAbi([
    'function name() view returns (string)',
    'function symbol() view returns (string)',
    'function balanceOf(address owner) view returns (uint256)',
    'function allowance(address owner, address spender) view returns (uint256)',
    'function approve(address spender, uint256 amount) returns (bool)',
  ]),
  permit2: parseAbi([
    'function allowance(address owner, address token, address spender) view returns (uint160 amount, uint48 expiration, uint48 nonce)',
    'function approve(address token, address spender, uint160 amount, uint48 expiration)',
  ]),
  quoter: parseAbi([
    'struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }',
    'struct QuoteExactSingleParams { PoolKey poolKey; bool zeroForOne; uint128 exactAmount; bytes hookData; }',
    'function quoteExactInputSingle(QuoteExactSingleParams params) returns (uint256 amountOut, uint256 gasEstimate)',
  ]),
  router: parseAbi(['function execute(bytes commands, bytes[] inputs, uint256 deadline) payable']),
  multicall: parseAbi(['function getEthBalance(address addr) view returns (uint256 balance)']),
}

export const POOL_KEY_TYPE = {
  type: 'tuple',
  components: [
    { name: 'currency0', type: 'address' },
    { name: 'currency1', type: 'address' },
    { name: 'fee', type: 'uint24' },
    { name: 'tickSpacing', type: 'int24' },
    { name: 'hooks', type: 'address' },
  ],
} as const

/**
 * Pons v3 pools paired with ETH all share one shape: native ETH is currency0,
 * the token is currency1, the LP fee is zero and ticks are spaced by 200.
 */
export function poolKey(token: Hex, hook: Hex) {
  return { currency0: zeroAddress as Hex, currency1: token, fee: 0, tickSpacing: 200, hooks: hook }
}

export function poolIdOf(token: Hex, hook: Hex): Hex {
  return keccak256(encodeAbiParameters([POOL_KEY_TYPE], [poolKey(token, hook)]))
}

export const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
