import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ModelClient, readView, type View } from '../src/models.ts'
import { PretendBook, type Quotes } from '../src/pretend.ts'
import { MIN_HOLDERS, ruleView, Sitting, type Host } from '../src/seats.ts'
import { freshSettings } from '../src/settings.ts'
import type { CaseFile, Seat } from '../src/types.ts'
import { addr, FOURSEAT, launch } from './helpers.ts'

const quotes: Quotes = { quote: async (_t, _h, buy, n) => buy ? n * 1_000_000n : n / 1_000_000n }

/** A table with a stand-in model that answers per seat. */
function table(answer: (seat: Seat) => View | Promise<View>, opts: { ownToken?: `0x${string}`; noModel?: boolean } = {}) {
  const cases: CaseFile[] = []
  const settings = opts.noModel ? freshSettings() : { ...freshSettings(), provider: 'local' as const, model: 'm', baseUrl: 'http://127.0.0.1:9' }
  const model = new ModelClient()
  let calls = 0
  model.ask = (async (_s: unknown, system: string) => {
    calls++
    const seat = (['scout', 'analyst', 'risk'] as const).find(x => system.includes(`You are ${x[0].toUpperCase()}${x.slice(1)},`))!
    return answer(seat)
  }) as never
  const book = new PretendBook(quotes)
  const host: Host = {
    settings: () => settings, model, book: () => book, real: () => false, limits: () => settings.pretend, paused: () => false,
    ownToken: opts.ownToken ?? '',
    open: (l, round) => { const c: CaseFile = { id: cases.length + 1, token: l.token, symbol: l.symbol, name: l.name, opened: Date.now(), round, lines: [], stamp: null, real: false }; cases.push(c); return c },
    speak: (c, line) => { c.lines.push({ ...line, at: Date.now() }) },
    stamp: (c, s) => { c.stamp = s },
    changed: () => undefined,
  }
  return { sitting: new Sitting(host), book, cases, calls: () => calls }
}

const sure = (lean: 'buy' | 'pass', n: number): View => ({ say: 'ok', lean, sure: n })

test('Trader buys only when Analyst and Risk both lean buy at 60% or more', async () => {
  const yes = table(() => sure('buy', 60))
  await yes.sitting.sit(launch())
  assert.equal(yes.book.state.positions.length, 1)
  assert.equal(yes.cases[0].stamp, 'buy')
  assert.deepEqual(yes.cases[0].lines.slice(0, 3).map(l => [l.seat, l.lean, l.sure]), [['scout', 'buy', 60], ['analyst', 'buy', 60], ['risk', 'buy', 60]])

  for (const [seat, view] of [['risk', sure('pass', 90)], ['analyst', sure('buy', 59)], ['risk', sure('buy', 59)]] as const) {
    const t = table(s => s === seat ? view : sure('buy', 95))
    await t.sitting.sit(launch())
    assert.equal(t.book.state.positions.length, 0, `${seat} ${view.lean} ${view.sure}`)
    assert.equal(t.cases[0].stamp, 'pass')
  }
})

test('a hard check veto spends no model call, whatever the models would say', async () => {
  const t = table(() => sure('buy', 100))
  await t.sitting.sit(launch({ creatorShare: 0.5 }))
  assert.equal(t.calls(), 0)
  assert.equal(t.book.state.positions.length, 0)
  assert.equal(t.cases[0].stamp, 'veto')
  assert.match(t.cases[0].lines.at(-1)!.text, /^Veto\. Creator holds 50\.0%/)
})

test('a model that fails or answers badly can never lead to a buy', async () => {
  const broken = table(() => { throw new Error('HTTP 500') })
  await broken.sitting.sit(launch())
  assert.equal(broken.book.state.positions.length, 0)
  assert.equal(broken.cases[0].stamp, 'pass')
  assert.equal(broken.sitting.modelProblem, 'HTTP 500')
  assert.throws(() => readView('sure, buy it'))
  assert.throws(() => readView('{"say":"x","lean":"BUY","sure":99}'))
  assert.throws(() => readView('{"lean":"buy","sure":99}'))
  assert.deepEqual(readView('<think>{"a":1}</think>```json\n{"say":"Thin \u2014 pass","lean":"pass","sure":400}\n```'), { say: 'Thin, pass', lean: 'pass', sure: 100 })
})

test('with no model the seats use the built-in rules', async () => {
  assert.equal(ruleView('analyst', launch({ holders: 12 })).lean, 'pass')
  assert.equal(ruleView('analyst', launch()).lean, 'buy')
  assert.equal(ruleView('risk', launch({ topTenShare: 0.3 })).lean, 'pass')
  const t = table(() => { throw new Error('no model should be asked') }, { noModel: true })
  await t.sitting.sit(launch())
  assert.equal(t.calls(), 0)
  assert.ok(t.cases[0].lines.slice(0, 3).every(l => l.from === 'rules'))
  assert.equal(t.cases[0].stamp, 'buy')
})

test('only launches 2 to 90 minutes old with at least 12 holders come to the table, and never our own token', () => {
  const t = table(() => sure('pass', 0), { ownToken: FOURSEAT })
  const now = Date.now()
  const pick = (over: object) => t.sitting.pick([launch(over)], now)
  assert.ok(pick({}))
  assert.equal(pick({ launchedAt: now - 60_000 }), undefined)
  assert.equal(pick({ launchedAt: now - 91 * 60_000 }), undefined)
  assert.equal(pick({ holders: MIN_HOLDERS - 1 }), undefined)
  assert.equal(pick({ freshAt: 0 }), undefined)
  assert.equal(pick({ token: FOURSEAT }), undefined)
  const busiest = t.sitting.pick([launch({ token: addr(1), holders: 20 }), launch({ token: addr(2), holders: 90 })], now)
  assert.equal(busiest!.token, addr(2))
})

test('a token comes back only after its holders double, and at most three times', async () => {
  const t = table(() => sure('pass', 10))
  const l = launch({ holders: 20 })
  await t.sitting.sit(l)
  assert.equal(t.sitting.pick([l]), undefined)
  l.holders = 40
  assert.ok(t.sitting.pick([l]))
  await t.sitting.sit(l)
  l.holders = 80; await t.sitting.sit(l)
  l.holders = 1000
  assert.equal(t.sitting.pick([l]), undefined)
  assert.deepEqual(t.cases.map(c => c.round), [1, 2, 3])
})
