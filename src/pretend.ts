import { PRETEND_FEE_BPS } from './fees.ts'
import { estimateBuy, estimateSell, impactFromQuotes, type Curve } from './pricing.ts'
import type { Book, Fill, Hex, Launch, Limits, Position } from './types.ts'

export const START_ETH = 1
const WEI = 1e18
/** A practice exit needs a price no older than this. */
const FRESH_MS = 30_000

/** Anything that can quote an exact-input swap in raw units. In the app this is the on-chain quoter. */
export interface Quotes { quote(token: Hex, hook: Hex, buy: boolean, amountIn: bigint): Promise<bigint> }

export interface PretendState {
  cash: number
  positions: Position[]
  fills: Fill[]
  day: string
  dayStart: number
}

export const curveOf = (l: Launch): Curve => ({ tick: l.tick, openTick: l.openTick, liquidity: l.liquidity, feeBps: l.hookFeeBps + l.creatorTaxBps })
const toRaw = (whole: number) => BigInt(Math.floor(whole * 1e6)) * 10n ** 12n
const keep = PRETEND_FEE_BPS / 10_000

export function exitReason(p: Position, lim: Limits, now: number): string {
  const change = (p.valueEth / p.costEth - 1) * 100
  if (change >= lim.takeProfitPct) return `Take profit at +${lim.takeProfitPct}%`
  if (change <= -lim.stopLossPct) return `Stop loss at -${lim.stopLossPct}%`
  if (now - p.openedAt >= lim.timeExitMin * 60_000) return `Time exit after ${lim.timeExitMin} min`
  return ''
}

/**
 * Pretend money at live prices. Fills come from the same on-chain quoter real trades use,
 * so the pool's hook fee and creator tax are real, and the full Fourseat fee is taken on top, both ways.
 * A pretend trade cannot move the price for anyone, so real results will be somewhat worse.
 */
export class PretendBook implements Book {
  state: PretendState
  private quotes: Quotes | null
  private markedAt = new Map<string, number>()

  constructor(quotes: Quotes | null, state?: PretendState) {
    this.quotes = quotes
    this.state = state ?? PretendBook.fresh()
  }

  static fresh(): PretendState { return { cash: START_ETH, positions: [], fills: [], day: '', dayStart: START_ETH } }

  equity() { return this.state.cash + this.state.positions.reduce((a, p) => a + p.valueEth, 0) }
  holding() { return new Set(this.state.positions.map(p => p.token)) }

  rollDay(now = Date.now()) {
    const day = new Date(now).toISOString().slice(0, 10)
    if (day !== this.state.day) { this.state.day = day; this.state.dayStart = this.equity() }
  }
  dayPnl() { return this.equity() - this.state.dayStart }

  refuse(l: Launch, lim: Limits): string {
    this.rollDay()
    if (this.dayPnl() <= -lim.dailyLossEth) return `The daily loss limit of ${lim.dailyLossEth} ETH is reached`
    if (this.holding().has(l.token)) return 'Already holding it'
    if (this.state.positions.length >= lim.maxPositions) return `Already at ${lim.maxPositions} open positions`
    if (this.state.cash < lim.tradeEth) return 'Not enough pretend ETH left'
    return ''
  }

  /** Tokens out for ETH in, from the quoter, or from the curve if no quote comes back. */
  private async buyQuote(l: Launch, ethIn: number): Promise<{ out: number; impactPct: number }> {
    if (this.quotes) {
      try {
        const wei = BigInt(Math.round(ethIn * WEI))
        const [full, small] = await Promise.all([this.quotes.quote(l.token, l.hook, true, wei), this.quotes.quote(l.token, l.hook, true, wei / 1000n)])
        if (full > 0n) return { out: Number(full) / WEI, impactPct: impactFromQuotes(full, small) }
      } catch { /* use the curve */ }
    }
    return estimateBuy(curveOf(l), ethIn)
  }

  private async sellValue(p: Position, l?: Launch): Promise<number | null> {
    if (this.quotes) {
      try { return Number(await this.quotes.quote(p.token, p.hook, false, toRaw(p.tokens))) / WEI * (1 - keep) } catch { /* use the curve */ }
    }
    return l && l.liquidity > 0 ? estimateSell(curveOf(l), p.tokens).out * (1 - keep) : null
  }

  async buy(l: Launch, lim: Limits, reason: string): Promise<Fill> {
    const why = this.refuse(l, lim)
    if (why) throw new Error(why)
    const eth = lim.tradeEth
    const q = await this.buyQuote(l, eth * (1 - keep))
    if (!(q.out > 0)) throw new Error('No price came back for this pool')
    if (q.impactPct > lim.maxImpactPct) throw new Error(`Price impact ${q.impactPct.toFixed(1)}% is above the ${lim.maxImpactPct}% limit`)
    if (this.refuse(l, lim)) throw new Error(this.refuse(l, lim))
    const now = Date.now()
    const p: Position = { token: l.token, symbol: l.symbol, hook: l.hook, poolId: l.poolId, openTick: l.openTick, tokens: q.out, costEth: eth, valueEth: eth * (1 - keep) ** 2, openedAt: now }
    this.state.cash -= eth
    this.state.positions.push(p)
    const v = await this.sellValue(p, l)
    if (v !== null) { p.valueEth = v; this.markedAt.set(p.token, now) }
    return this.log({ at: now, side: 'buy', token: l.token, symbol: l.symbol, tokens: q.out, eth, feeEth: eth * keep, reason })
  }

  /** Revalues every position at what it would sell for now, after every fee. */
  async mark(launches: (token: string) => Launch | undefined) {
    await Promise.all(this.state.positions.map(async p => {
      const v = await this.sellValue(p, launches(p.token))
      if (v !== null) { p.valueEth = v; this.markedAt.set(p.token, Date.now()) }
    }))
  }

  /** Positions that hit an exit rule and have a fresh price to exit at. */
  exits(lim: Limits, now = Date.now()) {
    return this.state.positions.flatMap(p => {
      if (now - (this.markedAt.get(p.token) ?? 0) > FRESH_MS) return []
      const reason = exitReason(p, lim, now)
      return reason ? [{ token: p.token, reason }] : []
    })
  }

  sell(token: string, reason: string): Fill {
    const i = this.state.positions.findIndex(p => p.token === token)
    if (i < 0) throw new Error('No such position')
    const [p] = this.state.positions.splice(i, 1)
    this.markedAt.delete(p.token)
    this.state.cash += p.valueEth
    const gross = p.valueEth / (1 - keep)
    return this.log({ at: Date.now(), side: 'sell', token: p.token, symbol: p.symbol, tokens: p.tokens, eth: p.valueEth, pnlEth: p.valueEth - p.costEth, feeEth: gross - p.valueEth, reason })
  }

  private log(f: Fill) {
    this.state.fills.push(f)
    if (this.state.fills.length > 500) this.state.fills.splice(0, this.state.fills.length - 500)
    return f
  }
}
