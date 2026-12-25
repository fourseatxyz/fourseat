import { ADDR, BLOCKS_PER_SECOND, PROTOCOL_WALLETS, TOTAL_SUPPLY } from './pons.ts'
import type { TransferLog } from './rpc.ts'

/** Wallets that received tokens in the first three seconds after launch count as early. */
export const EARLY_WINDOW_BLOCKS = 3 * BLOCKS_PER_SECOND

export interface HolderStats {
  buys: number
  sells: number
  holders: number
  creatorShare: number
  topHolderShare: number
  topTenShare: number
  earlyShare: number
}

/**
 * Who holds a token, rebuilt from its Transfer events alone.
 * Protocol wallets and the token's hook are ignored, so the pool itself never counts as a holder.
 */
export class HolderBook {
  private balance = new Map<string, bigint>()
  private early = new Set<string>()
  private ignored: Set<string>
  private creator: string
  private launchBlock: bigint
  private buys = 0
  private sells = 0
  /** The next block this book still needs. Everything before it has been applied. */
  next: bigint

  constructor(creator: string, launchBlock: bigint, hook?: string) {
    this.creator = creator.toLowerCase()
    this.launchBlock = launchBlock
    this.next = launchBlock
    this.ignored = new Set(PROTOCOL_WALLETS.map(a => a.toLowerCase()))
    if (hook) this.ignore(hook)
  }

  /** Stops counting an address, for example a hook learned after the first transfers arrived. */
  ignore(address: string) {
    const a = address.toLowerCase()
    this.ignored.add(a)
    this.balance.delete(a)
    this.early.delete(a)
  }

  /** Applies transfers in chain order. Transfers before `next` were already counted and are skipped. */
  apply(transfers: TransferLog[], upTo?: bigint) {
    const pool = ADDR.poolManager.toLowerCase()
    for (const t of transfers) {
      if (t.block < this.next) continue
      const from = t.from.toLowerCase(), to = t.to.toLowerCase()
      const fromCounted = !this.ignored.has(from), toCounted = !this.ignored.has(to)
      if (fromCounted) this.balance.set(from, (this.balance.get(from) ?? 0n) - t.value)
      if (toCounted) {
        this.balance.set(to, (this.balance.get(to) ?? 0n) + t.value)
        if (t.block <= this.launchBlock + BigInt(EARLY_WINDOW_BLOCKS) && to !== this.creator) this.early.add(to)
      }
      // Tokens leaving the pool manager to a person are a buy; tokens going back to it are a sell.
      if (from === pool && toCounted) this.buys++
      if (to === pool && fromCounted) this.sells++
    }
    if (upTo !== undefined && upTo + 1n > this.next) this.next = upTo + 1n
  }

  stats(): HolderStats {
    const share = (raw: bigint) => Number(raw) / 1e18 / TOTAL_SUPPLY
    let holders = 0, earlyShare = 0
    const others: number[] = []
    for (const [who, raw] of this.balance) {
      const s = share(raw)
      if (s < 1e-9) continue // dust or negative
      holders++
      if (who !== this.creator) others.push(s)
      if (this.early.has(who)) earlyShare += s
    }
    others.sort((a, b) => b - a)
    let topTen = 0
    for (const s of others.slice(0, 10)) topTen += s
    return {
      buys: this.buys, sells: this.sells, holders,
      creatorShare: Math.max(0, share(this.balance.get(this.creator) ?? 0n)),
      topHolderShare: others[0] ?? 0,
      topTenShare: topTen,
      earlyShare,
    }
  }
}
