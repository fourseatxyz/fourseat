import { isAddress } from 'viem'
import type { Hex } from './types.ts'

/**
 * ─── PLACEHOLDERS: set both before a public release ───────────────────────────
 * FEE_RECIPIENT  where the Fourseat fee on real trades is sent.
 * FOURSEAT_TOKEN the $FOURSEAT token whose balance in the trading wallet earns a discount.
 *
 * Either can also come from an environment variable of the same name.
 * While FEE_RECIPIENT is empty, real trades carry no Fourseat fee at all.
 * While FOURSEAT_TOKEN is empty, there is no discount and the balance is never read.
 * ──────────────────────────────────────────────────────────────────────────────
 */
export const FEE_RECIPIENT = ''
export const FOURSEAT_TOKEN = '0xB0EedCC29fe05461E82A5dC5B6e1bC692cb4Faaa'

export interface FeeSchedule {
  /** Full fee on every real buy and every real sell, in basis points (100 = 1%). */
  bps: number
  recipient: Hex | ''
  token: Hex | ''
  /** Whole $FOURSEAT held in the trading wallet, and the share of the fee taken off. Lowest first. */
  tiers: { hold: number; off: number }[]
}

function pick(name: string, fallback: string): Hex | '' {
  const v = (process.env[name] ?? fallback).trim()
  if (!v) return ''
  if (!isAddress(v, { strict: false })) {
    console.warn(`${name} is not a valid address, so it is ignored.`)
    return ''
  }
  return v as Hex
}

export const HOUSE_FEE: FeeSchedule = {
  bps: 100,
  recipient: pick('FEE_RECIPIENT', FEE_RECIPIENT),
  token: pick('FOURSEAT_TOKEN', FOURSEAT_TOKEN),
  tiers: [
    { hold: 1_000_000, off: 10 },
    { hold: 5_000_000, off: 30 },
    { hold: 10_000_000, off: 50 },
  ],
}

/** The fee a wallet holding `held` whole $FOURSEAT pays, and the discount it earned. */
export function feeFor(s: FeeSchedule, held: number): { bps: number; off: number } {
  if (!s.recipient) return { bps: 0, off: 0 }
  let off = 0
  if (s.token) for (const t of s.tiers) if (held >= t.hold && t.off > off) off = t.off
  return { bps: Math.round(s.bps * (100 - off) / 100), off }
}

/** The next tier this wallet could reach, if any. */
export function nextTier(s: FeeSchedule, held: number) {
  return s.token ? s.tiers.find(t => t.hold > held) : undefined
}

/** The fee part of an amount in wei, rounded down. */
export const feePart = (wei: bigint, bps: number) => wei * BigInt(bps) / 10_000n

/** Practice fills always pay the full fee, the most a real trade could pay. */
export const PRETEND_FEE_BPS = HOUSE_FEE.bps
