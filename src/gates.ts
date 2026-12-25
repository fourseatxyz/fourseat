import type { Launch } from './types.ts'

export type GateId = 'creator-tax' | 'creator-share' | 'largest-holder' | 'top-ten' | 'early-wallets' | 'real-sells' | 'repeat-launcher'

export interface Gate { id: GateId; pass: boolean; text: string }

/** The thresholds. They live here, in code, and no model can move them. */
export const GATE_LIMITS = {
  creatorTaxBps: 300,
  creatorShare: 0.10,
  largestHolder: 0.08,
  topTen: 0.35,
  earlyWallets: 0.20,
  minSells: 3,
  maxLaunchesPerWeek: 3,
} as const

const share = (n: number) => `${(n * 100).toFixed(1)}%`
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/**
 * Seven hard checks on chain data, run before any model is asked.
 * A single failure is a veto, whatever the seats think.
 */
export function runGates(l: Launch): Gate[] {
  const g = GATE_LIMITS
  return [
    { id: 'creator-tax', pass: l.creatorTaxBps <= g.creatorTaxBps, text: `Creator tax ${l.creatorTaxBps / 100}% (limit ${g.creatorTaxBps / 100}%)` },
    { id: 'creator-share', pass: l.creatorShare <= g.creatorShare, text: `Creator holds ${share(l.creatorShare)} (limit ${share(g.creatorShare)})` },
    { id: 'largest-holder', pass: l.topHolderShare <= g.largestHolder, text: `Largest other wallet holds ${share(l.topHolderShare)} (limit ${share(g.largestHolder)})` },
    { id: 'top-ten', pass: l.topTenShare <= g.topTen, text: `Top ten wallets hold ${share(l.topTenShare)} (limit ${share(g.topTen)})` },
    { id: 'early-wallets', pass: l.earlyShare <= g.earlyWallets, text: `Wallets from the first 3 seconds hold ${share(l.earlyShare)} (limit ${share(g.earlyWallets)})` },
    { id: 'real-sells', pass: l.sells >= g.minSells, text: `${plural(l.sells, 'completed sell', 'completed sells')} on chain (need ${g.minSells})` },
    l.creatorLaunches < 0
      ? { id: 'repeat-launcher', pass: false, text: 'Creator history for the past week is still loading' }
      : { id: 'repeat-launcher', pass: l.creatorLaunches <= g.maxLaunchesPerWeek, text: `Creator launched ${plural(l.creatorLaunches, 'token', 'tokens')} this week (limit ${g.maxLaunchesPerWeek})` },
  ]
}

export const failedGates = (l: Launch) => runGates(l).filter(g => !g.pass)
