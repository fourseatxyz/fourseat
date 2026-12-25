import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PretendBook, START_ETH, type Quotes } from '../src/pretend.ts'
import { exitSlippage, MAX_EXIT_SLIPPAGE } from '../src/real.ts'
import { applySettings, freshSettings, loadSettings, PRETEND_LIMITS, REAL_CAPS, REAL_LIMITS, realLimits } from '../src/settings.ts'
import { addr, launch } from './helpers.ts'

/** A quoter at a fixed rate: one ETH buys a million tokens, and a sell gives back `back` of that. */
const fixed = (back = 1): Quotes => ({ quote: async (_t, _h, buy, n) => buy ? n * 1_000_000n : BigInt(Math.floor(Number(n) / 1_000_000 * back)) })

test('the starting limits are the ones the product promises', () => {
  assert.deepEqual(
    [PRETEND_LIMITS.takeProfitPct, PRETEND_LIMITS.stopLossPct, PRETEND_LIMITS.timeExitMin],
    [80, 25, 60])
  assert.deepEqual([REAL_LIMITS.tradeEth, REAL_LIMITS.maxPositions, REAL_LIMITS.dailyLossEth], [0.003, 2, 0.005])
  assert.deepEqual(REAL_CAPS, { tradeEth: 0.05, maxPositions: 5, dailyLossEth: 0.1 })
  assert.equal(START_ETH, 1)
})

test('real money settings can never pass the hard caps, even from an edited file', () => {
  const s = applySettings(freshSettings(), { real: { tradeEth: 9, maxPositions: 99, dailyLossEth: 9 }, pretend: { tradeEth: 9 } })
  assert.deepEqual([s.real.tradeEth, s.real.maxPositions, s.real.dailyLossEth], [0.05, 5, 0.1])
  assert.equal(s.pretend.tradeEth, 0.5, 'pretend money has its own, wider range')
  const edited = loadSettings({ real: { tradeEth: 3 } })
  assert.equal(edited.real.tradeEth, 0.05)
  assert.equal(realLimits({ ...freshSettings(), real: { ...REAL_LIMITS, tradeEth: 7, maxPositions: 50, dailyLossEth: 7 } }).tradeEth, 0.05)
})

test('bad values are ignored and switching model service forgets the key', () => {
  const a = applySettings(freshSettings(), { provider: 'openrouter', apiKey: 'test-key-1' })
  assert.equal(a.apiKey, 'test-key-1')
  const b = applySettings(a, { provider: 'phala', pretend: { stopLossPct: 'x', takeProfitPct: -5 } })
  assert.equal(b.apiKey, '')
  assert.equal(b.pretend.stopLossPct, 25)
  assert.equal(b.pretend.takeProfitPct, 5, 'clamped to the lowest allowed')
  const c = applySettings(a, { baseUrl: 'https://elsewhere.example' })
  assert.equal(c.baseUrl, 'https://openrouter.ai/api/v1', 'the public API address cannot be redirected')
  const e = applySettings(applySettings(freshSettings(), { provider: 'phala' }), { baseUrl: 'https://elsewhere.example' })
  assert.equal(e.baseUrl, 'https://inference.phala.com/v1', 'the Phala address cannot be redirected')
  const old = loadSettings({ provider: 'private', apiKey: 'kept-key', baseUrl: 'https://inference.phala.com/v1' })
  assert.deepEqual([old.provider, old.apiKey], ['phala', 'kept-key'], 'a saved private endpoint becomes Phala')
  const d = applySettings(applySettings(freshSettings(), { provider: 'local' }), { baseUrl: 'http://127.0.0.1:1234/v1/' })
  assert.equal(d.baseUrl, 'http://127.0.0.1:1234/v1')
})

test('pretend buys are refused when already held, at the position limit, out of cash or past the daily loss', async () => {
  const lim = PRETEND_LIMITS
  const book = new PretendBook(fixed())
  await book.buy(launch(), lim, 'x')
  assert.match(book.refuse(launch(), lim), /Already holding/)
  await book.buy(launch({ token: addr(2) }), lim, 'x')
  await book.buy(launch({ token: addr(3) }), lim, 'x')
  assert.match(book.refuse(launch({ token: addr(4) }), lim), /open positions/)

  const poor = new PretendBook(fixed())
  poor.rollDay(); poor.state.cash = 0.01; poor.state.dayStart = 0.01
  assert.match(poor.refuse(launch(), lim), /Not enough/)

  const loser = new PretendBook(fixed())
  loser.rollDay(); loser.state.cash = START_ETH - lim.dailyLossEth
  assert.match(loser.refuse(launch(), lim), /daily loss/)
})

test('price impact above the limit stops a pretend buy', async () => {
  const thin: Quotes = { quote: async (_t, _h, buy, n) => buy ? (n > 10n ** 15n ? n * 900_000n : n * 1_000_000n) : n / 1_000_000n }
  await assert.rejects(new PretendBook(thin).buy(launch(), PRETEND_LIMITS, 'x'), /impact/)
})

test('take profit, stop loss and time exit each fire, and only with a fresh price', async () => {
  const lim = PRETEND_LIMITS
  for (const [change, want] of [[{ valueEth: 0.04 }, /Take profit/], [{ valueEth: 0.01 }, /Stop loss/], [{ openedAt: 0 }, /Time exit/]] as const) {
    const book = new PretendBook(fixed())
    await book.buy(launch(), lim, 'x')
    Object.assign(book.state.positions[0], change)
    assert.match(book.exits(lim)[0].reason, want)
    assert.equal(book.exits(lim, Date.now() + 60_000).length, 0, 'a stale price never triggers an exit')
  }
  const calm = new PretendBook(fixed())
  await calm.buy(launch(), lim, 'x')
  assert.equal(calm.exits(lim).length, 0)
})

test('a failed exit asks for more slippage each time, up to 30%', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 9].map(n => exitSlippage(5, n)), [5, 10, 20, 30, 30, 30])
  assert.equal(MAX_EXIT_SLIPPAGE, 30)
  assert.equal(exitSlippage(20, 0), 20)
})
