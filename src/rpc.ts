import { createPublicClient, defineChain, fallback, http, type AbiEvent, type Log } from 'viem'
import { ABI, ADDR, CHAIN_ID, poolIdOf, poolKey } from './pons.ts'
import type { Hex } from './types.ts'

/**
 * Plain reads (balances, calls, receipts) go to these in order.
 * The official endpoint is last: it is blocked by some internet providers.
 */
export const READ_ENDPOINTS = [
  'https://robinhood-rpc.publicnode.com',
  'https://robinhood.drpc.org',
  'https://rpc.mainnet.chain.robinhood.com',
]

/**
 * Event logs need an endpoint that accepts block ranges. Free public endpoints cap them hard:
 * publicnode only serves logs from the last few seconds, drpc 100 blocks per request.
 * `span` is the widest range we ask each one for; `recent` means it only knows the newest blocks.
 */
export const LOG_ENDPOINTS: { url: string; span: number; recent?: number; inFlight?: number }[] = [
  { url: 'https://robinhood.daybreak-rpc.network', span: 2000, inFlight: 4 },
  { url: 'https://rpc.mainnet.chain.robinhood.com', span: 2000, inFlight: 4 },
  { url: 'https://robinhood.drpc.org', span: 100, inFlight: 2 },
  { url: 'https://robinhood-rpc.publicnode.com', span: 60, recent: 90, inFlight: 2 },
]

export const robinhood = defineChain({
  id: CHAIN_ID,
  name: 'Robinhood Chain',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: READ_ENDPOINTS } },
  contracts: { multicall3: { address: ADDR.multicall3 } },
})

/** Your own endpoints from FOURSEAT_RPC_URL (comma separated) are tried before the public ones. */
function own(): string[] {
  return (process.env.FOURSEAT_RPC_URL ?? '').split(',').map(s => s.trim()).filter(s => URL.canParse(s))
}

const TOO_WIDE = /block range|ranges? over|range (is )?too|exceeds? (the )?max|too many (blocks|results|logs)|results? limit|response size/i
const TOO_OLD = /archive|personal token|historical state|pruned|missing trie/i
const BUSY = /429|too many (concurrent )?requests|rate limit|timed? ?out|timeout|fetch failed|ECONNRESET|socket|503|502|busy/i
const pause = (ms: number) => new Promise(done => setTimeout(done, ms))
const message = (e: unknown) => {
  const x = e as { details?: string; shortMessage?: string; message?: string }
  return String(x?.details ?? x?.shortMessage ?? x?.message ?? e)
}

interface Source { url: string; span: number; recent?: number; inFlight: number; busy: number; waiting: (() => void)[]; restUntil: number; client: ReturnType<typeof makeClient> }
const makeClient = (url: string) => createPublicClient({ chain: robinhood, transport: http(url, { timeout: 20_000, retryCount: 0 }) })

export interface LogQuery { address: Hex[]; events: AbiEvent[] }

export type LaunchLog = { token: Hex; deployer: Hex; pairToken: Hex; block: bigint; startTick: number }
export type TransferLog = { token: Hex; from: Hex; to: Hex; value: bigint; block: bigint; index: number }

export class Rpc {
  readonly client
  private sources: Source[]
  private lastHead = 0n

  constructor(readUrls = [...own(), ...READ_ENDPOINTS], logEndpoints: typeof LOG_ENDPOINTS = [...own().map(url => ({ url, span: 2000 })), ...LOG_ENDPOINTS]) {
    const transport = (url: string) => http(url, { timeout: 15_000, retryCount: 1, batch: { batchSize: 8, wait: 8 } })
    this.client = createPublicClient({ chain: robinhood, transport: fallback(readUrls.map(transport), { rank: false, retryCount: 1 }) })
    this.sources = logEndpoints.map(e => ({ ...e, inFlight: e.inFlight ?? 3, busy: 0, waiting: [], restUntil: 0, client: makeClient(e.url) }))
  }

  async verifyChain() {
    const id = await this.client.getChainId()
    if (id !== CHAIN_ID) throw new Error(`The RPC answers for chain ${id}, not Robinhood Chain (${CHAIN_ID})`)
  }

  async head() {
    const n = await this.client.getBlockNumber({ cacheTime: 0 })
    if (n > this.lastHead) this.lastHead = n
    return n
  }

  async blockTime(block: bigint) {
    return Number((await this.client.getBlock({ blockNumber: block })).timestamp) * 1000
  }

  /** The widest block range one request can cover with the endpoints that are up. */
  get widestSpan() {
    const now = Date.now()
    return this.sources.filter(s => s.restUntil <= now && !s.recent).reduce((a, s) => Math.max(a, s.span), 0)
  }

  /** Every endpoint has a cap on requests in flight. Public endpoints answer 429 above it. */
  private async slot(s: Source) {
    while (s.busy >= s.inFlight) await new Promise<void>(done => s.waiting.push(done))
    s.busy++
  }
  private release(s: Source) { s.busy--; s.waiting.shift()?.() }

  /**
   * Logs for an inclusive block range, in chain order. The range is cut into pieces as wide as the
   * widest endpoint allows. A busy endpoint is waited for and asked again; a narrow one only takes
   * small pieces, so a wide read never turns into hundreds of tiny requests.
   */
  async logs(q: LogQuery, from: bigint, to: bigint, parallel = 4): Promise<Log[]> {
    if (to < from || !q.address.length) return []
    const step = BigInt(Math.max(1, this.sources.filter(s => !s.recent).reduce((a, s) => Math.max(a, s.span), 0) || 100))
    const pieces: [bigint, bigint][] = []
    for (let a = from; a <= to; a += step) pieces.push([a, a + step - 1n < to ? a + step - 1n : to])
    const out: Log[][] = new Array(pieces.length)
    let next = 0
    await Promise.all(Array.from({ length: Math.min(parallel, pieces.length) }, async () => {
      while (next < pieces.length) {
        const i = next++
        out[i] = await this.piece(q, pieces[i][0], pieces[i][1])
      }
    }))
    return out.flat().sort((a, b) => Number((a.blockNumber ?? 0n) - (b.blockNumber ?? 0n)) || (a.logIndex ?? 0) - (b.logIndex ?? 0))
  }

  private async piece(q: LogQuery, from: bigint, to: bigint): Promise<Log[]> {
    const width = Number(to - from) + 1
    const problems: string[] = []
    for (const s of this.sources) {
      if (s.restUntil > Date.now()) continue
      if (s.recent && this.lastHead && from < this.lastHead - BigInt(s.recent)) continue
      if (width > s.span * 4) continue
      for (let attempt = 0; attempt < 4; attempt++) {
        let retryIn = 0
        await this.slot(s)
        try {
          const parts: Log[] = []
          for (let a = from; a <= to; a += BigInt(s.span)) {
            const b = a + BigInt(s.span) - 1n < to ? a + BigInt(s.span) - 1n : to
            parts.push(...await s.client.getLogs({ address: q.address, events: q.events, fromBlock: a, toBlock: b, strict: true }) as Log[])
          }
          return parts
        } catch (e) {
          const why = message(e)
          if (TOO_OLD.test(why)) problems.push(`${new URL(s.url).host}: no old blocks`)
          else if (TOO_WIDE.test(why) && s.span > 10) { s.span = Math.max(10, Math.floor(s.span / 2)); problems.push(`${new URL(s.url).host}: narrower`) }
          else if (BUSY.test(why) && attempt < 3) retryIn = 400 * 2 ** attempt + Math.random() * 300
          else {
            problems.push(`${new URL(s.url).host}: ${why.slice(0, 90)}`)
            // Unreachable or failing for other reasons: give it a short rest.
            s.restUntil = Date.now() + (BUSY.test(why) ? 15_000 : 60_000)
          }
        } finally { this.release(s) }
        if (!retryIn) break
        await pause(retryIn)
      }
    }
    throw new Error(`No endpoint could read logs for blocks ${from}-${to}. ${problems.join(' | ') || 'The endpoints that can read this range are resting. Retrying shortly'}`)
  }

  /** Pons launches in a block range, any pair token. */
  async launchLogs(from: bigint, to: bigint, parallel = 4): Promise<LaunchLog[]> {
    const logs = await this.logs({ address: [ADDR.ponsFactory], events: [EVENTS_LAUNCHED] }, from, to, parallel)
    return logs.map(readLaunch).filter(x => x !== null)
  }

  /** Factory launches and token transfers for a set of tokens, in one pass. */
  async tape(tokens: Hex[], from: bigint, to: bigint) {
    const logs = await this.logs({ address: [ADDR.ponsFactory, ...tokens], events: [EVENTS_LAUNCHED, EVENTS_TRANSFER] }, from, to)
    const launches: LaunchLog[] = [], transfers: TransferLog[] = []
    const factory = ADDR.ponsFactory.toLowerCase()
    for (const log of logs) {
      if (log.address.toLowerCase() === factory) { const l = readLaunch(log); if (l) launches.push(l) } else {
        const t = readTransfer(log); if (t) transfers.push(t)
      }
    }
    return { launches, transfers }
  }

  async transfers(tokens: Hex[], from: bigint, to: bigint): Promise<TransferLog[]> {
    const logs = await this.logs({ address: tokens, events: [EVENTS_TRANSFER] }, from, to)
    return logs.map(readTransfer).filter(x => x !== null)
  }

  /** The hook, pool and fees of one launch, plus its name. Throws if the pool does not have the expected shape. */
  async describe(token: Hex) {
    const c = this.client
    const hook = await c.readContract({ address: ADDR.ponsFactory, abi: ABI.factory, functionName: 'hookOf', args: [token] })
    const poolId = poolIdOf(token, hook)
    const [record, name, symbol, slot0] = await Promise.all([
      c.readContract({ address: hook, abi: ABI.hook, functionName: 'launches', args: [poolId] }),
      c.readContract({ address: token, abi: ABI.erc20, functionName: 'name' }).catch(() => ''),
      c.readContract({ address: token, abi: ABI.erc20, functionName: 'symbol' }).catch(() => ''),
      c.readContract({ address: ADDR.stateView, abi: ABI.stateView, functionName: 'getSlot0', args: [poolId] }),
    ])
    if (slot0[0] === 0n) throw new Error('No pool with the expected Pons shape')
    return { hook, poolId, name, symbol, creatorTaxBps: Number(record[6]), hookFeeBps: Number(record[9]) }
  }

  /** Current tick and liquidity for many pools in one call. Pools that fail are left out. */
  async pools(ids: Hex[]) {
    const out = new Map<string, { tick: number; liquidity: number }>()
    if (!ids.length) return out
    const res = await this.client.multicall({
      allowFailure: true, batchSize: 0,
      contracts: ids.flatMap(id => [
        { address: ADDR.stateView, abi: ABI.stateView, functionName: 'getSlot0', args: [id] } as const,
        { address: ADDR.stateView, abi: ABI.stateView, functionName: 'getLiquidity', args: [id] } as const,
      ]),
    })
    ids.forEach((id, i) => {
      const slot = res[2 * i], liq = res[2 * i + 1]
      if (slot.status === 'success' && liq.status === 'success') {
        const s = slot.result as readonly [bigint, number, number, number]
        if (s[0] > 0n) out.set(id, { tick: s[1], liquidity: Number(liq.result) })
      }
    })
    return out
  }

  /** What the pool would give for an exact input, after the hook fee and creator tax. Runs the real swap code in a call. */
  async quote(token: Hex, hook: Hex, buy: boolean, amountIn: bigint): Promise<bigint> {
    const { result } = await this.client.simulateContract({
      address: ADDR.v4Quoter, abi: ABI.quoter, functionName: 'quoteExactInputSingle',
      args: [{ poolKey: poolKey(token, hook), zeroForOne: buy, exactAmount: amountIn, hookData: '0x' }],
    })
    return result[0]
  }
}

const EVENTS_LAUNCHED = {
  type: 'event', name: 'TokenLaunchedInstant', inputs: [
    { name: 'token', type: 'address', indexed: true }, { name: 'deployer', type: 'address', indexed: true },
    { name: 'pairToken', type: 'address', indexed: true }, { name: 'launchConfigId', type: 'uint256', indexed: false },
    { name: 'positionId', type: 'uint256', indexed: false }, { name: 'startTick', type: 'int24', indexed: false },
  ],
} as const satisfies AbiEvent
const EVENTS_TRANSFER = {
  type: 'event', name: 'Transfer', inputs: [
    { name: 'from', type: 'address', indexed: true }, { name: 'to', type: 'address', indexed: true }, { name: 'value', type: 'uint256', indexed: false },
  ],
} as const satisfies AbiEvent

type Decoded = Log & { eventName?: string; args?: Record<string, unknown> }
function readLaunch(log: Log): LaunchLog | null {
  const l = log as Decoded
  if (l.eventName !== 'TokenLaunchedInstant' || !l.args) return null
  const a = l.args as { token: Hex; deployer: Hex; pairToken: Hex; startTick: number }
  return { token: a.token, deployer: a.deployer, pairToken: a.pairToken, block: l.blockNumber ?? 0n, startTick: Number(a.startTick) }
}
function readTransfer(log: Log): TransferLog | null {
  const l = log as Decoded
  if (l.eventName !== 'Transfer' || !l.args) return null
  const a = l.args as { from: Hex; to: Hex; value: bigint }
  return { token: l.address as Hex, from: a.from, to: a.to, value: a.value, block: l.blockNumber ?? 0n, index: l.logIndex ?? 0 }
}

/** A short, readable reason for any error, with RPC addresses removed. */
export function plain(e: unknown) {
  return message(e).split('\n')[0].replace(/https?:\/\/\S+/g, 'the RPC').replace(/\.$/, '').slice(0, 160)
}
