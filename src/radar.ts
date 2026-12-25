import { HolderBook } from './holders.ts'
import type { LauncherIndex } from './launchers.ts'
import { BLOCKS_PER_SECOND, sameAddress } from './pons.ts'
import type { LaunchLog, Rpc, TransferLog } from './rpc.ts'
import type { Hex, Launch, Position } from './types.ts'
import { zeroAddress } from 'viem'

/** On start, read back this far: two hours of blocks. */
export const LOOKBACK_BLOCKS = 2 * 3600 * BLOCKS_PER_SECOND
/** Launches stay on the radar for two hours, or for as long as one is held. */
export const TRACK_MS = 2 * 3600_000
const KEEP = 80
/** Each pass reads at most this many blocks, so the first catch-up happens in visible steps. */
const MAX_PASS_BLOCKS = 24_000n
const DESCRIBE_TRIES = 4

export type RadarChain = Pick<Rpc, 'head' | 'blockTime' | 'tape' | 'transfers' | 'describe' | 'pools'>

/** Names and symbols are written by strangers. Keep printable text only, without markup characters, and cap the length. */
export function tidy(text: string, max: number) {
  return text.normalize('NFKC').replace(/[^\p{L}\p{N}\p{P}\p{S} ]/gu, '').replace(/[<>{}`\\\u2014]/g, '').replace(/\s+/g, ' ').trim().slice(0, max)
}

/** Watches the Pons factory for ETH-priced launches and keeps their pool and holder numbers current. */
export class Radar {
  launches = new Map<string, Launch>()
  head = 0n
  lastSync = 0
  problem = ''
  /** First and next block of the read so far. Startup catch-up is done once `next > head`. */
  start = 0n
  next = 0n
  private books = new Map<string, HolderBook>()
  private undescribed = new Map<string, { log: LaunchLog; tries: number }>()
  private chain: RadarChain
  private index?: LauncherIndex

  constructor(chain: RadarChain, index?: LauncherIndex) {
    this.chain = chain
    this.index = index
  }

  /** True once the startup read has reached the chain head. It stays true while later passes run. */
  get caughtUp() { return this.reached }
  private reached = false
  get progress() {
    if (!this.head || this.head <= this.start) return 0
    return Math.min(1, Number(this.next - this.start) / Number(this.head - this.start))
  }

  list() { return [...this.launches.values()].sort((a, b) => b.launchedAt - a.launchedAt) }
  get(token: string) { return this.launches.get(token.toLowerCase()) }

  /** One pass. `held` are open positions, which keep getting prices even when they are old. */
  async sync(held: Position[] = []) {
    const head = await this.chain.head()
    this.head = head
    if (this.next === 0n) { this.next = head - BigInt(LOOKBACK_BLOCKS); this.start = this.next }

    if (this.next <= head) {
      const to = this.next + MAX_PASS_BLOCKS - 1n < head ? this.next + MAX_PASS_BLOCKS - 1n : head
      await this.read(this.next, to)
      this.next = to + 1n
    }
    if (this.next > head) this.reached = true

    // Launches that could not be described on the first try get another chance, read up to where we are.
    if (this.undescribed.size) await this.join(this.next - 1n)
    this.pin(held)
    await this.refresh(held)
    this.trim(held)
    this.lastSync = Date.now()
  }

  private async read(from: bigint, to: bigint) {
    const tracked = [...this.books.keys()] as Hex[]
    const { launches, transfers } = await this.chain.tape(tracked, from, to)
    this.index?.record(launches)
    this.applyAll(transfers, to, new Set(tracked.map(t => t.toLowerCase())))
    for (const l of launches) {
      const key = l.token.toLowerCase()
      if (sameAddress(l.pairToken, zeroAddress) && !this.books.has(key) && !this.undescribed.has(key)) this.undescribed.set(key, { log: l, tries: 0 })
    }
    await this.join(to)
  }

  /**
   * Brings waiting launches onto the radar. Each one is described first, so its hook is known
   * before any transfer is counted: the hook moving the launch supply into the pool is not a sell.
   * Then its own history is read from the launch block up to `upTo`.
   */
  private async join(upTo: bigint) {
    const queue = [...this.undescribed.values()]
    const joined: LaunchLog[] = []
    let i = 0
    await Promise.all(Array.from({ length: Math.min(3, queue.length) }, async () => {
      while (i < queue.length) {
        const w = queue[i++]
        const key = w.log.token.toLowerCase()
        try {
          const [d, launchedAt] = await Promise.all([
            this.chain.describe(w.log.token),
            this.chain.blockTime(w.log.block).catch(() => Date.now() - Number(this.head - w.log.block) * 1000 / BLOCKS_PER_SECOND),
          ])
          this.launches.set(key, {
            token: w.log.token, deployer: w.log.deployer, hook: d.hook, poolId: d.poolId,
            name: tidy(d.name, 40), symbol: tidy(d.symbol, 14) || 'UNNAMED',
            block: Number(w.log.block), launchedAt, openTick: w.log.startTick, tick: w.log.startTick, liquidity: 0,
            hookFeeBps: d.hookFeeBps, creatorTaxBps: d.creatorTaxBps, creatorLaunches: -1,
            buys: 0, sells: 0, holders: 0, creatorShare: 0, topHolderShare: 0, topTenShare: 0, earlyShare: 0, freshAt: 0,
          })
          this.books.set(key, new HolderBook(w.log.deployer, w.log.block, d.hook))
          this.undescribed.delete(key)
          joined.push(w.log)
        } catch {
          if (++w.tries >= DESCRIBE_TRIES) this.undescribed.delete(key)
        }
      }
    }))
    if (!joined.length) return
    const since = joined.reduce((a, l) => l.block < a ? l.block : a, upTo)
    try {
      const history = await this.chain.transfers(joined.map(l => l.token), since, upTo)
      this.applyAll(history, upTo, new Set(joined.map(l => l.token.toLowerCase())))
    } catch (e) {
      // Without its history a book would be wrong. Forget these and describe them again next pass.
      for (const l of joined) { this.books.delete(l.token.toLowerCase()); this.launches.delete(l.token.toLowerCase()); this.undescribed.set(l.token.toLowerCase(), { log: l, tries: 0 }) }
      throw e
    }
  }

  private applyAll(transfers: TransferLog[], upTo: bigint, only: Set<string>) {
    const byToken = new Map<string, TransferLog[]>()
    for (const t of transfers) {
      const k = t.token.toLowerCase()
      if (!only.has(k)) continue
      let list = byToken.get(k)
      if (!list) byToken.set(k, list = [])
      list.push(t)
    }
    for (const k of only) this.books.get(k)?.apply(byToken.get(k) ?? [], upTo)
  }

  /** Positions from an earlier run may be older than the lookback. Price them from what the position remembers. */
  private pin(held: Position[]) {
    for (const p of held) {
      const key = p.token.toLowerCase()
      if (this.launches.has(key)) continue
      this.launches.set(key, {
        token: p.token, deployer: zeroAddress, hook: p.hook, poolId: p.poolId, name: p.symbol, symbol: p.symbol,
        block: 0, launchedAt: p.openedAt, openTick: p.openTick, tick: p.openTick, liquidity: 0, hookFeeBps: 0, creatorTaxBps: 0,
        creatorLaunches: -1, buys: 0, sells: 0, holders: 0, creatorShare: 0, topHolderShare: 0, topTenShare: 0, earlyShare: 0, freshAt: 0,
      })
    }
  }

  private async refresh(held: Position[]) {
    const now = Date.now(), keep = new Set(held.map(p => p.token.toLowerCase()))
    const active = [...this.launches.entries()].filter(([k, l]) => keep.has(k) || now - l.launchedAt < TRACK_MS)
    if (!active.length) return
    const pools = await this.chain.pools(active.map(([, l]) => l.poolId))
    for (const [key, l] of active) {
      const pool = pools.get(l.poolId)
      if (!pool) continue
      l.tick = pool.tick
      l.liquidity = pool.liquidity
      const book = this.books.get(key)
      if (book) {
        Object.assign(l, book.stats())
        l.creatorLaunches = this.index ? this.index.count(l.deployer, this.head, l.block) : -1
      }
      // Holder numbers only count once the read has reached the head. Prices count right away.
      l.freshAt = book && !this.caughtUp ? 0 : now
    }
  }

  /** Counts creator launches again from the week index, so a decision never uses a count taken before the index was ready. */
  recount() {
    for (const l of this.launches.values()) l.creatorLaunches = this.index ? this.index.count(l.deployer, this.head, l.block) : -1
  }

  private trim(held: Position[]) {
    const keep = new Set(held.map(p => p.token.toLowerCase())), now = Date.now()
    const sorted = this.list()
    sorted.forEach((l, i) => {
      const key = l.token.toLowerCase()
      if (keep.has(key)) return
      if (i >= KEEP || now - l.launchedAt > TRACK_MS) { this.launches.delete(key); this.books.delete(key) }
    })
  }
}
