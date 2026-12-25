import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Disk } from './disk.ts'
import { runGates } from './gates.ts'
import { WEEK_BLOCKS } from './launchers.ts'
import { poolIdOf } from './pons.ts'
import type { Rpc } from './rpc.ts'
import { ageMin, ruleView } from './seats.ts'
import { DEFAULT_PORT, serve } from './server.ts'
import { Fourseat } from './table.ts'
import type { CaseFile, Fill, Hex, Launch, Line, Position, Seat } from './types.ts'

/**
 * A demo for screenshots and a first look: made-up tokens and pretend money, nothing else.
 *
 *   npm run demo
 *
 * It never reads the chain, never makes or opens a wallet and keeps its files in a temporary folder
 * that is deleted when it stops. The agents' lines come from the app's own built-in rules.
 */
const OFFLINE = { quote: async () => { throw new Error('The demo does not read the chain') }, client: {} } as unknown as Rpc
const ETH_USD = 3120
const OPEN_TICK = 202_000
const MIN = 60_000

const hex = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Hex
const HOOK = hex(0xd3a0)
const tickFor = (multiple: number) => Math.round(OPEN_TICK - Math.log(multiple) / Math.log(1.0001))

interface Made { symbol: string; name: string; ago: number; holders: number; buys: number; sells: number; x: number; over?: Partial<Launch> }
function made(i: number, m: Made, now: number): Launch {
  const token = hex(0xde00 + i)
  return {
    token, deployer: hex(0xc000 + i), hook: HOOK, poolId: poolIdOf(token, HOOK), name: m.name, symbol: m.symbol, block: 48_200_000 + i,
    launchedAt: now - m.ago * MIN, openTick: OPEN_TICK, tick: tickFor(m.x), liquidity: 4.11e22, hookFeeBps: 100, creatorTaxBps: 0,
    creatorLaunches: 1, buys: m.buys, sells: m.sells, holders: m.holders, creatorShare: 0.02, topHolderShare: 0.03, topTenShare: 0.18, earlyShare: 0.05,
    freshAt: now - 4_000, ...m.over,
  }
}

/** The same launch as it looked `ago` minutes back, so the built-in rules speak about that moment. */
const then = (l: Launch, ago: number, over: Partial<Launch> = {}): Launch => ({ ...l, launchedAt: l.launchedAt + ago * MIN, ...over })

export function seedDemo(app: Fourseat, now = Date.now()) {
  const L = [
    { symbol: 'SLOWLOTTO', name: 'Slow Lotto', ago: 15, holders: 31, buys: 52, sells: 23, x: 1.31 },
    { symbol: 'NAPCAT', name: 'Nap Cat', ago: 14, holders: 112, buys: 208, sells: 77, x: 3.62 },
    { symbol: 'ZED', name: 'Zed', ago: 13, holders: 21, buys: 30, sells: 6, x: 1.42, over: { earlyShare: 0.34 } },
    { symbol: 'GORP', name: 'Gorp', ago: 52, holders: 47, buys: 81, sells: 40, x: 1.74, over: { topTenShare: 0.29, creatorShare: 0.04 } },
    { symbol: 'WOBBLE', name: 'Wobble', ago: 49, holders: 58, buys: 96, sells: 61, x: 1.12 },
    { symbol: 'ADOG', name: 'A Dog', ago: 23, holders: 7, buys: 9, sells: 2, x: 1.04 },
    { symbol: 'NETRONA', name: 'Netrona', ago: 32, holders: 3, buys: 4, sells: 1, x: 1.08 },
    { symbol: 'AGENT', name: 'Agent', ago: 3, holders: 1, buys: 1, sells: 0, x: 1.0 },
  ].map((m, i) => made(i, m, now))
  const [slowlotto, napcat, zed, gorp, wobble] = L
  const brick = made(20, { symbol: 'BRICK', name: 'Brick', ago: 260, holders: 64, buys: 120, sells: 88, x: 0.9 }, now)
  const moth = made(21, { symbol: 'MOTH', name: 'Moth', ago: 230, holders: 88, buys: 150, sells: 70, x: 2.4 }, now)

  // The radar: caught up, a week of creator history read, numbers a few seconds old.
  const r = app.radar as unknown as { launches: Map<string, Launch>; head: bigint; lastSync: number; start: bigint; next: bigint; reached: boolean }
  r.head = 48_212_907n; r.start = r.head - 72_000n; r.next = r.head + 1n; r.reached = true; r.lastSync = now - 3_000
  for (const l of L) r.launches.set(l.token.toLowerCase(), l)
  const ix = app.index as unknown as { low: bigint; high: bigint }
  ix.low = r.head - BigInt(WEEK_BLOCKS) - 500n; ix.high = r.head
  const usd = app.ethUsd as unknown as { usd: number; at: number }
  usd.usd = ETH_USD; usd.at = now

  // The case files, oldest first. Every agent line is what the built-in rules say about that launch at that moment.
  let id = 1
  const cases: CaseFile[] = []
  function sitting(l: Launch, at: number, opts: { lines?: Line[]; stamp: CaseFile['stamp'] }) {
    const c: CaseFile = { id: id++, token: l.token, symbol: l.symbol, name: l.name, opened: at, round: 1, lines: opts.lines ?? [], stamp: opts.stamp, real: false }
    cases.push(c)
    return c
  }
  const say = (seat: Seat, at: number, text: string, extra: Partial<Line> = {}): Line => ({ at, seat, text, from: 'code', ...extra })
  function talk(l: Launch, at: number, ageThen: number, seats: ('scout' | 'analyst' | 'risk')[]) {
    const view = { ...l, launchedAt: Date.now() - ageThen * MIN }
    return seats.map((seat, i) => { const v = ruleView(seat, view); return say(seat, at + i * 40_000, v.say, { from: 'rules', lean: v.lean, sure: v.sure }) })
  }
  const lim = app.settings.pretend
  const bought = (l: Launch, at: number, tokens: number) => [
    say('trader', at, `Analyst 68% and Risk 65%. Buying ${lim.tradeEth} pretend ETH of ${l.symbol}.`, { lean: 'buy' }),
    say('trader', at + 4_000, `Bought ${tokens.toLocaleString('en-US')} ${l.symbol} for ${lim.tradeEth} pretend ETH. Out at +${lim.takeProfitPct}%, -${lim.stopLossPct}% or after ${lim.timeExitMin} min.`),
  ]

  const tMoth = now - 222 * MIN, tBrick = now - 252 * MIN
  const cBrick = sitting(brick, tBrick, { stamp: 'out' })
  cBrick.lines.push(...talk(then(brick, 252, { tick: tickFor(1.8) }), tBrick, 8, ['scout', 'analyst', 'risk']), ...bought(brick, tBrick + 130_000, 5_118_204))
  const cMoth = sitting(moth, tMoth, { stamp: 'out' })
  cMoth.lines.push(...talk(moth, tMoth, 8, ['scout', 'analyst', 'risk']), ...bought(moth, tMoth + 130_000, 3_904_611))
  cBrick.lines.push(say('trader', tBrick + 18 * MIN, 'Sold BRICK for 0.0149 pretend ETH, -0.0051 ETH. Stop loss at -25%.'))
  cBrick.exit = { at: tBrick + 18 * MIN, pct: -25.5, eth: -0.0051, reason: 'Stop loss at -25%', real: false }
  cMoth.lines.push(say('trader', tMoth + 62 * MIN, 'Sold MOTH for 0.0262 pretend ETH, +0.0062 ETH. Time exit after 60 min.'))
  cMoth.exit = { at: tMoth + 62 * MIN, pct: 31, eth: 0.0062, reason: 'Time exit after 60 min', real: false }

  const tWobble = now - 41 * MIN
  sitting(wobble, tWobble, { stamp: 'buy' }).lines.push(...talk(then(wobble, 41, { holders: 41, buys: 70, sells: 31, tick: tickFor(1.46) }), tWobble, 8, ['scout', 'analyst', 'risk']), ...bought(wobble, tWobble + 130_000, 4_380_552))

  const tGorp = now - 46 * MIN
  sitting(gorp, tGorp, { stamp: 'pass' }).lines.push(...talk(then(gorp, 46), tGorp, 6, ['scout', 'analyst', 'risk']),
    say('trader', tGorp + 125_000, 'Pass on GORP. I need Analyst and Risk both leaning buy at 60% or more.', { lean: 'pass' }))

  const tNap = now - 9 * MIN
  sitting(napcat, tNap, { stamp: 'buy' }).lines.push(...talk(then(napcat, 9, { holders: 64, buys: 88, sells: 31, tick: tickFor(2.7) }), tNap, 5, ['scout', 'analyst', 'risk']), ...bought(napcat, tNap + 130_000, 4_102_220))

  const tZed = now - 6 * MIN
  const z = then(zed, 6)
  sitting(zed, tZed, { stamp: 'veto' }).lines.push(
    say('scout', tZed, `New on the radar: ZED, ${z.holders} holders after ${ageMin({ ...z, launchedAt: tZed - 7 * MIN }, tZed)} min, 1.42x since open.`),
    say('risk', tZed + 2_000, `Veto. ${runGates(z).filter(g => !g.pass).map(g => g.text).join('. ')}.`))

  // SLOWLOTTO has just come to the table and Scout is still reading it.
  sitting(slowlotto, now - 20_000, { stamp: null })
  app.cases = cases
  app.sitting.speaking = { seat: 'scout', symbol: 'SLOWLOTTO' }

  // Pretend money: two closed trades (one won, one lost) and two open positions.
  const pos = (l: Launch, at: number, tokens: number, value: number): Position => ({ token: l.token, symbol: l.symbol, hook: l.hook, poolId: l.poolId, openTick: l.openTick, tokens, costEth: 0.02, valueEth: value, openedAt: at })
  const fill = (l: Launch, at: number, side: 'buy' | 'sell', tokens: number, eth: number, reason: string, pnlEth?: number): Fill =>
    ({ at, side, token: l.token, symbol: l.symbol, tokens, eth, feeEth: eth * 0.01, reason, ...(pnlEth === undefined ? {} : { pnlEth }) })
  const fills = [
    fill(brick, tBrick + 134_000, 'buy', 5_118_204, 0.02, 'Analyst and Risk agreed'),
    fill(moth, tMoth + 134_000, 'buy', 3_904_611, 0.02, 'Analyst and Risk agreed'),
    fill(brick, tBrick + 18 * MIN, 'sell', 5_118_204, 0.0149, 'Stop loss at -25%', -0.0051),
    fill(moth, tMoth + 62 * MIN, 'sell', 3_904_611, 0.0262, 'Time exit after 60 min', 0.0062),
    fill(wobble, tWobble + 134_000, 'buy', 4_380_552, 0.02, 'Analyst and Risk agreed'),
    fill(napcat, tNap + 134_000, 'buy', 4_102_220, 0.02, 'Analyst and Risk agreed'),
  ].sort((a, b) => a.at - b.at)
  const positions = [pos(wobble, tWobble + 134_000, 4_380_552, 0.0171), pos(napcat, tNap + 134_000, 4_102_220, 0.0268)]
  const cash = 1 - 0.02 * 4 + 0.0149 + 0.0262
  app.pretend.state = { cash, positions, fills, day: new Date(now).toISOString().slice(0, 10), dayStart: 1 }

  // The account line: one point every five minutes for the last five hours, ending where the account is now.
  const end = cash + 0.0171 + 0.0268, pts: [number, number][] = []
  for (let k = 60; k >= 1; k--) {
    const t = now - k * 5 * MIN, f = 1 - k / 60
    const wiggle = Math.sin(k * 1.7) * 0.0012 + Math.sin(k * 0.45) * 0.0016
    pts.push([t, +(1 + (end - 1) * f + wiggle * (t > tBrick + 18 * MIN ? 1 : 0.4) - (t > tBrick + 18 * MIN && t < tMoth + 62 * MIN ? 0.0035 : 0)).toFixed(6)])
  }
  app.curve = { pretend: pts, real: [] }
  app.notices = [{ at: now - 300 * MIN, text: 'Resumed. The table is watching Pons again.' }]
}

/** The made-up chain never goes stale: the last read stays a few seconds old and the dollar price stays fresh. */
function keepFresh(app: Fourseat) {
  const r = app.radar as unknown as { lastSync: number }
  const usd = app.ethUsd as unknown as { at: number }
  return setInterval(() => { r.lastSync = Date.now() - 3_000; usd.at = Date.now() }, 2_000)
}

/** Keeps the demo alive: the agent at the table changes now and then, so the typing dots move between seats. */
function breathe(app: Fourseat) {
  const order: Seat[] = ['scout', 'analyst', 'risk']
  let i = 0
  return setInterval(() => { app.sitting.speaking = { seat: order[++i % order.length], symbol: 'SLOWLOTTO' }; app.changed() }, 9_000)
}

if (import.meta.main) {
  const dir = mkdtempSync(join(tmpdir(), 'fourseat-demo-'))
  const app = new Fourseat(new Disk(dir), OFFLINE)
  seedDemo(app)
  const port = Number(process.env.PORT) || DEFAULT_PORT
  const server = serve(app, port, { demo: true })
  const fresh = keepFresh(app)
  const timer = process.env.FOURSEAT_DEMO_STILL ? undefined : breathe(app)
  server.on('listening', () => console.log(`\n  Fourseat demo: http://localhost:${port}\n  Made-up tokens and pretend money. Nothing touches the chain or a wallet. Press Ctrl+C to stop.\n`))
  server.on('error', e => { console.error((e as NodeJS.ErrnoException).code === 'EADDRINUSE' ? `Port ${port} is in use. Try PORT=4700 npm run demo` : e); process.exit(1) })
  const quit = () => { clearInterval(timer); clearInterval(fresh); app.stop(); server.close(); rmSync(dir, { recursive: true, force: true }); process.exit(0) }
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, quit)
}
