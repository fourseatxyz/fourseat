import { TOTAL_SUPPLY } from './pons.ts'

/**
 * Price math for a Pons v3 pool, where ETH is currency0 and the token is currency1.
 * The Uniswap price is token per ETH, 1.0001^tick, so a token's ETH price is 1.0001^-tick
 * and the tick falls as people buy. Both sides use 18 decimals, so whole units work directly.
 *
 * The on-chain quoter is the source of truth for trades. These formulas assume one liquidity
 * range and are used for display, tests and as a fallback when a quote is not available.
 */
export const tokenPriceEth = (tick: number) => Math.pow(1.0001, -tick)
export const marketCapEth = (tick: number) => tokenPriceEth(tick) * TOTAL_SUPPLY
/** How far the price has moved since the pool opened: 2 means it doubled. */
export const multipleSinceOpen = (tick: number, openTick: number) => Math.pow(1.0001, openTick - tick)

export interface Curve {
  tick: number
  openTick: number
  /** Raw Uniswap liquidity. */
  liquidity: number
  /** Everything the pool takes from the input: hook fee plus creator tax. */
  feeBps: number
}

export interface Estimate { out: number; impactPct: number }

const root = (tick: number) => Math.pow(1.0001, tick / 2)

/** ETH in, tokens out. */
export function estimateBuy(c: Curve, ethIn: number): Estimate {
  if (!(ethIn > 0) || !(c.liquidity > 0)) return { out: 0, impactPct: 0 }
  const L = c.liquidity / 1e18
  const before = root(c.tick)
  const netIn = ethIn * (1 - c.feeBps / 10_000)
  // Paying ETH (currency0) moves 1/sqrtP up by amount / L.
  const after = 1 / (1 / before + netIn / L)
  const out = L * (before - after)
  return { out, impactPct: (Math.pow(before / after, 2) - 1) * 100 }
}

/** Tokens in, ETH out. The price can never rise past where the pool opened: there is no ETH above it. */
export function estimateSell(c: Curve, tokensIn: number): Estimate {
  if (!(tokensIn > 0) || !(c.liquidity > 0)) return { out: 0, impactPct: 0 }
  const L = c.liquidity / 1e18
  const before = root(c.tick)
  const ceiling = Math.max(before, root(c.openTick))
  const after = Math.min(before + tokensIn / L, ceiling)
  const gross = L * (1 / before - 1 / after)
  return { out: gross * (1 - c.feeBps / 10_000), impactPct: (1 - Math.pow(before / after, 2)) * 100 }
}

/**
 * Price impact from two quotes: the trade itself and one a thousand times smaller,
 * which pays the same fees but barely moves the price.
 */
export function impactFromQuotes(full: bigint, small: bigint, ratio = 1000n): number {
  if (small <= 0n) return 100
  const fair = Number(small * ratio)
  return Math.max(0, (1 - Number(full) / fair) * 100)
}
