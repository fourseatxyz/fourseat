import assert from 'node:assert/strict'
import { test } from 'node:test'
import { zeroAddress } from 'viem'
import { LauncherIndex, WEEK_BLOCKS } from '../src/launchers.ts'
import { ADDR, poolIdOf } from '../src/pons.ts'
import { LOOKBACK_BLOCKS, Radar, tidy, type RadarChain } from '../src/radar.ts'
import type { LaunchLog, Rpc, TransferLog } from '../src/rpc.ts'
import type { Hex, Position } from '../src/types.ts'
import { addr } from './helpers.ts'

const HEAD = 10_000_000n
const unit = 10n ** 18n
const hook = addr(0x99)

/** A chain with one ETH launch, one launch priced in another token, and some trading. */
function chain(): RadarChain & { asked: [bigint, bigint][] } {
  const eth: LaunchLog = { token: addr(0x77), deployer: addr(0x78), pairToken: zeroAddress, block: HEAD - 3000n, startTick: 202_000 }
  const other: LaunchLog = { token: addr(0x55), deployer: addr(0x56), pairToken: addr(0x57), block: HEAD - 2000n, startTick: 202_000 }
  const pm = ADDR.poolManager as Hex
  const transfers: TransferLog[] = [
    { token: eth.token, from: hook, to: pm, value: 1_000_000_000n * unit, block: eth.block, index: 0 },
    ...Array.from({ length: 15 }, (_, i) => ({ token: eth.token, from: pm, to: addr(0x1000 + i), value: 5_000_000n * unit, block: eth.block + 100n + BigInt(i), index: 0 })),
    { token: eth.token, from: addr(0x1000), to: pm, value: 1_000_000n * unit, block: eth.block + 500n, index: 0 },
  ]
  const asked: [bigint, bigint][] = []
  const inRange = (b: bigint, from: bigint, to: bigint) => b >= from && b <= to
  return {
    asked,
    head: async () => HEAD,
    blockTime: async (b: bigint) => Date.now() - Number(HEAD - b) * 100,
    tape: async (tokens: Hex[], from: bigint, to: bigint) => {
      asked.push([from, to])
      const known = new Set(tokens.map(t => t.toLowerCase()))
      return {
        launches: [eth, other].filter(l => inRange(l.block, from, to)),
        transfers: transfers.filter(t => known.has(t.token.toLowerCase()) && inRange(t.block, from, to)),
      }
    },
    transfers: async (tokens: Hex[], from: bigint, to: bigint) => transfers.filter(t => tokens.some(x => x.toLowerCase() === t.token.toLowerCase()) && inRange(t.block, from, to)),
    describe: async (token: Hex) => ({ hook, poolId: poolIdOf(token, hook), name: 'Night <b>Owl</b>', symbol: 'OWL\u0000', creatorTaxBps: 100, hookFeeBps: 100 }),
    pools: async (ids: Hex[]) => new Map(ids.map(id => [id, { tick: 195_000, liquidity: 4e22 }])),
  } as unknown as RadarChain & { asked: [bigint, bigint][] }
}

test('the radar reads back two hours, keeps ETH launches only and rebuilds their holders', async () => {
  const c = chain()
  const radar = new Radar(c)
  while (!radar.caughtUp) await radar.sync()
  assert.equal(c.asked[0][0], HEAD - BigInt(LOOKBACK_BLOCKS))
  const list = radar.list()
  assert.equal(list.length, 1, 'the launch priced in another token is skipped')
  const l = list[0]
  assert.equal(l.symbol, 'OWL')
  assert.equal(l.name, 'Night bOwl/b')
  assert.equal(l.holders, 15)
  assert.equal(l.buys, 15)
  assert.equal(l.sells, 1)
  assert.ok(l.freshAt > 0)
  assert.equal(l.creatorLaunches, -1, 'no launcher index means the repeat gate stays closed')
})

test('creator counts are taken again once the week index is ready, without waiting for the next pass', async () => {
  const idx = new LauncherIndex()
  const radar = new Radar(chain(), idx)
  while (!radar.caughtUp) await radar.sync()
  const l = radar.list()[0]
  assert.equal(l.creatorLaunches, -1, 'index not ready yet')
  idx.low = HEAD - BigInt(WEEK_BLOCKS) - 10n; idx.high = HEAD
  radar.recount()
  assert.equal(l.creatorLaunches, 1, 'the launch itself counts')
  assert.ok(radar.caughtUp, 'caught up stays true between passes')
})

test('a position from an earlier run keeps getting prices even when it is older than the lookback', async () => {
  const radar = new Radar(chain())
  const token = addr(0x31)
  const held: Position = { token, symbol: 'OLD', hook, poolId: poolIdOf(token, hook), openTick: 202_000, tokens: 1, costEth: 0.01, valueEth: 0.01, openedAt: Date.now() - 5 * 3600_000 }
  await radar.sync([held])
  const l = radar.get(token)!
  assert.equal(l.tick, 195_000)
  assert.ok(l.freshAt > 0)
  await radar.sync([])
  assert.equal(radar.get(token), undefined, 'dropped once it is no longer held')
})

test('the launcher index counts a creator\'s launches over the past week, and only once it covers the week', () => {
  const idx = new LauncherIndex()
  const head = 50_000_000n
  idx.record([
    { token: addr(1), deployer: addr(0xa), pairToken: zeroAddress, block: head - 100n, startTick: 0 },
    { token: addr(2), deployer: addr(0xa), pairToken: zeroAddress, block: head - 200n, startTick: 0 },
    { token: addr(3), deployer: addr(0xa), pairToken: zeroAddress, block: head - BigInt(WEEK_BLOCKS) - 10n, startTick: 0 },
  ])
  assert.equal(idx.count(addr(0xa), head), -1)
  idx.low = head - BigInt(WEEK_BLOCKS) - 1000n; idx.high = head
  assert.equal(idx.count(addr(0xa), head), 2)
  assert.equal(idx.count(addr(0xa), head, Number(head - 5n)), 3, 'a launch not read yet is still counted')
  assert.equal(idx.count(addr(0xb), head), 0)
  assert.equal(idx.coverage(head), 1)
})

test('the launcher index fills forwards first, then backwards until the week is covered', async () => {
  const idx = new LauncherIndex()
  const head = 50_000_000n
  const calls: [bigint, bigint][] = []
  const rpc = { widestSpan: 2000, launchLogs: async (from: bigint, to: bigint) => { calls.push([from, to]); return [] } } as unknown as Rpc
  let steps = 0
  while (await idx.step(rpc, head)) steps++
  assert.ok(idx.ready(head))
  assert.ok(steps > 100 && steps < 200, `${steps} steps`)
  const narrow = { widestSpan: 100, launchLogs: async () => [] } as unknown as Rpc
  const fresh = new LauncherIndex()
  assert.equal(await fresh.step(narrow, head), false)
  assert.match(fresh.problem, /wide log ranges/)
})

test('names from strangers lose markup and control characters', () => {
  assert.equal(tidy('<script>x</script>{y}\u0007`z`', 40), 'scriptx/scriptyz')
  assert.equal(tidy('a'.repeat(100), 14).length, 14)
})
