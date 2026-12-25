import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HolderBook } from '../src/holders.ts'
import { ADDR } from '../src/pons.ts'
import { curveOf, PretendBook, START_ETH, type Quotes } from '../src/pretend.ts'
import { estimateBuy, estimateSell, impactFromQuotes, multipleSinceOpen, tokenPriceEth } from '../src/pricing.ts'
import { PRETEND_LIMITS } from '../src/settings.ts'
import type { Hex } from '../src/types.ts'
import { addr, launch } from './helpers.ts'

test('curve math matches the Pons v3 docs table for a fresh pool', () => {
  const open = { tick: 202_000, openTick: 202_000, liquidity: 4.11e22, feeBps: 0 }
  assert.ok(Math.abs(estimateBuy(open, 0.7).out / 292.9e6 - 1) < 0.005)
  assert.ok(Math.abs(estimateBuy(open, 3.653).out / 683.8e6 - 1) < 0.005)
})

test('ticks fall as people buy, and the multiple is measured from the open', () => {
  assert.ok(tokenPriceEth(192_000) > tokenPriceEth(202_000))
  assert.ok(Math.abs(multipleSinceOpen(195_068, 202_000) - 2) < 0.01)
  assert.equal(multipleSinceOpen(202_000, 202_000), 1)
})

test('a round trip only loses money to fees, and nothing sells below the open', () => {
  const c = { tick: 195_000, openTick: 202_000, liquidity: 4.11e22, feeBps: 100 }
  const back = estimateSell(c, estimateBuy(c, 0.02).out).out
  assert.ok(back < 0.02 && back > 0.019)
  assert.equal(estimateSell({ ...c, tick: 202_000 }, 1e6).out, 0)
})

test('impact is read from a full quote against one a thousand times smaller', () => {
  assert.equal(impactFromQuotes(1000n * 1000n, 1000n), 0)
  assert.ok(Math.abs(impactFromQuotes(950n * 1000n, 1000n) - 5) < 1e-9)
  assert.equal(impactFromQuotes(1n, 0n), 100)
})

test('pretend fills use the quoter, and the full 1% fee is taken both ways', async () => {
  const asked: { buy: boolean; n: bigint }[] = []
  const q: Quotes = { quote: async (_t, _h, buy, n) => { asked.push({ buy, n }); return buy ? n * 1_000_000n : n / 1_000_000n } }
  const book = new PretendBook(q)
  const fill = await book.buy(launch(), PRETEND_LIMITS, 'test')
  const eth = PRETEND_LIMITS.tradeEth
  assert.equal(fill.eth, eth)
  assert.ok(Math.abs(fill.feeEth! - eth * 0.01) < 1e-12)
  assert.equal(asked[0].n, BigInt(Math.round(eth * 0.99 * 1e18)), 'only the ETH after the fee is swapped')
  assert.ok(Math.abs(fill.tokens - eth * 0.99 * 1_000_000) < 1e-6)
  assert.ok(Math.abs(book.state.cash - (START_ETH - eth)) < 1e-12)
  const p = book.state.positions[0]
  assert.ok(Math.abs(p.valueEth - eth * 0.99 * 0.99) < 1e-9, 'shown value is after the exit fee too')
  const sold = book.sell(p.token, 'done')
  assert.ok(Math.abs(sold.pnlEth! - (eth * 0.99 * 0.99 - eth)) < 1e-9)
  assert.equal(book.state.positions.length, 0)
  assert.ok(Math.abs(book.equity() - (START_ETH - eth + eth * 0.9801)) < 1e-9)
})

test('when the quoter is down, pretend fills fall back to the curve', async () => {
  const down: Quotes = { quote: async () => { throw new Error('rpc down') } }
  const l = launch()
  const book = new PretendBook(down)
  const fill = await book.buy(l, PRETEND_LIMITS, 'x')
  const expected = estimateBuy(curveOf(l), PRETEND_LIMITS.tradeEth * 0.99).out
  assert.ok(Math.abs(fill.tokens / expected - 1) < 1e-9)
})

test('the holder book rebuilds holders, shares, early wallets, buys and sells from transfers', () => {
  const hook = addr(9), creator = addr(5), pm = ADDR.poolManager as Hex, unit = 10n ** 18n
  const tx = (from: Hex, to: Hex, whole: bigint, block: bigint, index = 0) => ({ token: addr(1), from, to, value: whole * unit, block, index })
  const book = new HolderBook(creator, 100n, hook)
  book.apply([
    tx(hook, pm, 1_000_000_000n, 100n),
    tx(pm, creator, 50_000_000n, 100n, 1),
    tx(pm, addr(6), 100_000_000n, 110n), // inside the 3 second window: early
    tx(pm, addr(7), 10_000_000n, 900n),
    tx(addr(7), pm, 10_000_000n, 950n),
    tx(pm, addr(8), 20_000_000n, 990n),
  ], 1000n)
  const s = book.stats()
  assert.deepEqual([s.buys, s.sells, s.holders], [4, 1, 3])
  assert.ok(Math.abs(s.creatorShare - 0.05) < 1e-9)
  assert.ok(Math.abs(s.topHolderShare - 0.1) < 1e-9)
  assert.ok(Math.abs(s.topTenShare - 0.12) < 1e-9)
  assert.ok(Math.abs(s.earlyShare - 0.1) < 1e-9)
  book.apply([tx(pm, addr(10), 1n, 999n)], 1000n)
  assert.equal(book.stats().holders, 3, 'blocks already applied are never counted twice')
})
