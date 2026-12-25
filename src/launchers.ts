import type { Disk } from './disk.ts'
import { BLOCKS_PER_SECOND } from './pons.ts'
import type { LaunchLog, Rpc } from './rpc.ts'

export const WEEK_BLOCKS = 7 * 24 * 3600 * BLOCKS_PER_SECOND
/** The index may trail the chain head by this much and still count as current. */
const MAX_LAG = 2 * 60 * BLOCKS_PER_SECOND
/** Blocks read per step. Small steps keep each pass short and the machine responsive. */
const STEP = 48_000n
const FILE = 'launchers.json'

interface Saved { low: string; high: string; list: [string, number][] }

/**
 * Every Pons launch of the past week, by creator, so the repeat-launcher gate can count them.
 * It is filled backwards from the chain head on first start (a few thousand small requests),
 * saved to disk, and then only extended.
 */
export class LauncherIndex {
  /** Lowest and highest block read, inclusive. Empty while low > high. */
  low = 1n
  high = 0n
  private byCreator = new Map<string, Set<number>>()
  private disk?: Disk
  private savedAt = 0
  problem = ''

  constructor(disk?: Disk) {
    this.disk = disk
    const s = disk?.load<Saved>(FILE)
    if (s) {
      this.low = BigInt(s.low); this.high = BigInt(s.high)
      for (const [who, block] of s.list) this.add(who, block)
    }
  }

  private add(creator: string, block: number) {
    const key = creator.toLowerCase()
    let set = this.byCreator.get(key)
    if (!set) this.byCreator.set(key, set = new Set())
    set.add(block)
  }

  record(launches: LaunchLog[]) { for (const l of launches) this.add(l.deployer, Number(l.block)) }

  /** How much of the past week has been read, from 0 to 1. */
  coverage(head: bigint) {
    if (this.low > this.high) return 0
    const want = head - BigInt(WEEK_BLOCKS)
    const top = this.high < head ? this.high : head
    const bottom = this.low > want ? this.low : want
    return top <= bottom ? 0 : Math.min(1, Number(top - bottom) / WEEK_BLOCKS)
  }

  ready(head: bigint) {
    return this.low <= this.high && this.low <= head - BigInt(WEEK_BLOCKS) && this.high >= head - BigInt(MAX_LAG)
  }

  /** Launches by this creator in the week before `head`, counting `launchBlock` even if not read yet. -1 if not ready. */
  count(creator: string, head: bigint, launchBlock?: number) {
    if (!this.ready(head)) return -1
    const since = Number(head) - WEEK_BLOCKS
    const blocks = new Set(this.byCreator.get(creator.toLowerCase()) ?? [])
    if (launchBlock !== undefined) blocks.add(launchBlock)
    let n = 0
    for (const b of blocks) if (b >= since) n++
    return n
  }

  /**
   * One step of work: catch up to the head first, then read further back until the week is covered.
   * Returns true while there is more to do.
   */
  async step(rpc: Rpc, head: bigint): Promise<boolean> {
    if (rpc.widestSpan < 1000) {
      this.problem = 'Waiting for an RPC that serves wide log ranges to read the past week of launches'
      return false
    }
    this.problem = ''
    const floor = head - BigInt(WEEK_BLOCKS)
    // A long break leaves a gap too large to fill forwards. Start over from the head.
    if (this.low > this.high || this.high < floor) { this.low = head + 1n; this.high = head; this.byCreator.clear() }

    if (this.high < head) {
      const to = this.high + STEP < head ? this.high + STEP : head
      this.record(await rpc.launchLogs(this.high + 1n, to, 3))
      this.high = to
      this.persist(head)
      return true
    }
    if (this.low > floor) {
      const from = this.low - STEP > floor ? this.low - STEP : floor
      this.record(await rpc.launchLogs(from, this.low - 1n, 3))
      this.low = from
      this.persist(head)
      return this.low > floor
    }
    return false
  }

  private persist(head: bigint) {
    if (!this.disk || Date.now() - this.savedAt < (this.ready(head) ? 60_000 : 5_000)) return
    this.savedAt = Date.now()
    const since = Number(head) - WEEK_BLOCKS - 1000
    const list: [string, number][] = []
    for (const [who, blocks] of this.byCreator) for (const b of blocks) if (b >= since) list.push([who, b])
    this.disk.save(FILE, { low: this.low.toString(), high: this.high.toString(), list } satisfies Saved)
  }
}
