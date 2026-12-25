import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { parseEther, parseTransaction } from 'viem'
import { Disk } from '../src/disk.ts'
import { feePart, HOUSE_FEE, type FeeSchedule } from '../src/fees.ts'
import { Keystore } from '../src/keystore.ts'
import { ADDR } from '../src/pons.ts'
import { RealBook, type RealEvent } from '../src/real.ts'
import { REAL_LIMITS } from '../src/settings.ts'
import type { Hex } from '../src/types.ts'
import { cleanDirs, FEE_TO, FOURSEAT, fakeChain, GAS_WEI, launch, tempDir, TOKEN } from './helpers.ts'

const PASS = 'a long test passphrase'
const lim = REAL_LIMITS
after(cleanDirs)

// One wallet for every test here: scrypt is slow on purpose.
const home = tempDir()
const first = new Keystore(new Disk(home))
await first.create(PASS)
const sealed = readFileSync(join(home, 'wallet.json'), 'utf8')
const noFee: FeeSchedule = { ...HOUSE_FEE, recipient: '', token: '' }

async function setup(fees: FeeSchedule = noFee) {
  const dir = tempDir(), disk = new Disk(dir)
  disk.save('wallet.json', JSON.parse(sealed))
  const keys = new Keystore(disk)
  keys.account = first.account
  const f = fakeChain(first.account!.address)
  const events: RealEvent[] = []
  const book = new RealBook(f.chain, keys, disk, e => events.push(e), fees)
  book.setOn(true)
  await book.mark()
  return { ...f, dir, disk, keys, book, events }
}

test('the wallet file never holds the key or passphrase in the clear, and only the passphrase opens it', async () => {
  const key = await first.exportKey(PASS)
  assert.ok(!sealed.includes(key.slice(2)) && !sealed.includes(PASS))
  const w = JSON.parse(sealed)
  assert.equal(w.kdf.name, 'scrypt'); assert.equal(w.cipher.name, 'aes-256-gcm')
  assert.equal(statSync(join(home, 'wallet.json')).mode & 0o777, 0o600)
  const again = new Keystore(new Disk(home))
  await assert.rejects(again.unlock('not the passphrase'), /does not open/)
  assert.equal(again.unlocked, false)
  await again.unlock(PASS)
  assert.equal(again.account!.address, first.account!.address)
  await assert.rejects(again.create(PASS), /already exists/)
  await assert.rejects(new Keystore(new Disk(tempDir())).create('too short'), /at least 12/)
})

test('a tampered wallet file is refused', async () => {
  const disk = new Disk(tempDir())
  const w = JSON.parse(sealed)
  w.address = '0x000000000000000000000000000000000000bEEF'
  disk.save('wallet.json', w)
  await assert.rejects(new Keystore(disk).unlock(PASS))
})

test('a real buy and sell are booked from the receipts, gas included', async () => {
  const { book, s, events } = await setup()
  const start = s.eth
  await book.buy(launch(), lim, 'agreed')
  assert.equal(book.state.positions.length, 1)
  assert.equal(book.state.positions[0].raw, (parseEther('0.003') * 1000n).toString())
  s.rate = 500n // the price doubled
  await book.mark()
  assert.match(book.exits(lim)[0].reason, /Take profit/)
  const sold = await book.sell(TOKEN, 'Take profit', lim)
  assert.equal(book.state.positions.length, 0)
  assert.equal(book.state.inflight, null)
  assert.ok(Math.abs(sold!.pnlEth! - Number(s.eth - start) / 1e18) < 1e-12, 'booked result equals the real change in the wallet')
  assert.deepEqual(events.map(e => e.kind), ['bought', 'sold'])
})

test('the fee is paid in ETH on the buy and on the sell, at the discounted rate, and the books match', async () => {
  const fees: FeeSchedule = { ...HOUSE_FEE, recipient: FEE_TO, token: FOURSEAT }
  const { book, s } = await setup(fees)
  s.fourseat = parseEther('5000000') // 5M $FOURSEAT: 30% off
  await book.mark()
  assert.equal(book.rate.bps, 70)
  const start = s.eth, spend = parseEther('0.003')
  const buy = await book.buy(launch(), lim, 'x')
  assert.equal(buy!.feeEth, Number(feePart(spend, 70)) / 1e18)
  assert.equal(book.state.positions[0].raw, ((spend - feePart(spend, 70)) * 1000n).toString())
  await book.mark()
  assert.ok(Math.abs(book.state.positions[0].valueEth - 0.003 * 0.993 * 0.993) < 1e-12, 'value shown is after the exit fee')
  const sell = await book.sell(TOKEN, 'x', lim)
  assert.ok(Math.abs(sell!.pnlEth! - Number(s.eth - start) / 1e18) < 1e-12)
  assert.ok(Math.abs(buy!.feeEth! + sell!.feeEth! - Number(s.feePaid) / 1e18) < 1e-12, 'fees booked equal fees the transactions paid')
})

test('a failed $FOURSEAT balance read keeps the last discount and never blocks an exit', async () => {
  const { book, s } = await setup({ ...HOUSE_FEE, recipient: FEE_TO, token: FOURSEAT })
  s.fourseat = parseEther('10000000'); await book.mark(); await book.buy(launch(), lim, 'x')
  s.fourseatDown = true; await book.mark()
  assert.equal(book.rate.bps, 50)
  await book.sell(TOKEN, 'x', lim)
  assert.equal(book.state.positions.length, 0)
})

test('every transaction is on disk before it is broadcast', async () => {
  const { book, s, dir } = await setup()
  let seen: { inflight: { kind: string } | null } | undefined
  s.onSend = () => { seen ??= JSON.parse(readFileSync(join(dir, 'real.json'), 'utf8')) }
  await book.buy(launch(), lim, 'x')
  assert.equal(seen?.inflight?.kind, 'buy')
})

test('after a crash the same signed transaction is settled once and never repeated', async () => {
  const { book, s, include, chain, keys, disk } = await setup()
  s.mine = false
  let crash!: () => void
  const crashed = new Promise<void>(r => { crash = r })
  s.onSend = crash
  void book.buy(launch(), lim, 'x').catch(() => undefined)
  await crashed
  const restarted = new RealBook(chain, keys, disk, () => undefined, noFee)
  assert.match(restarted.refuse(launch(), lim), /last transaction/)
  s.onSend = () => undefined
  await restarted.recover()
  assert.equal(restarted.state.positions.length, 0)
  include(s.sent[0])
  await restarted.recover(); await restarted.recover()
  assert.equal(restarted.state.positions.length, 1)
  assert.equal(restarted.state.fills.length, 1)
  assert.equal(new Set(s.sent).size, 1, 'only one signed transaction ever existed')
})

test('a buy that would revert is never sent, one that reverts on chain books only gas, an expired one is dropped', async () => {
  const a = await setup()
  a.s.revert = true
  await assert.rejects(a.book.buy(launch(), lim, 'x'), /reverted/)
  assert.equal(a.book.state.positions.length, 0)
  assert.equal(a.s.sent.length, 0, 'gas estimation caught it, nothing was sent')
  const c = await setup()
  c.s.revertOnChain = true
  await assert.rejects(c.book.buy(launch(), lim, 'x'), /reverted on chain/)
  assert.equal(c.book.state.positions.length, 0)
  assert.ok(Math.abs(c.book.dayPnl() + Number(GAS_WEI) / 1e18) < 1e-12)
  const b = await setup()
  b.book.state.inflight = { kind: 'buy', hash: '0xaa', signed: '0xbb', nonce: 0, deadline: 1, token: TOKEN, symbol: 'TEST', hook: TOKEN, poolId: '0x01', openTick: 0, wei: '1', raw: '0', reason: '', feeBps: 0 }
  await b.book.recover()
  assert.equal(b.book.state.inflight, null)
  assert.equal(b.s.sent.length, 0)
})

test('real buys are refused when off, locked, short of ETH, at the loss limit, oddly shaped, too costly or our own token', async () => {
  const { book, keys, s } = await setup({ ...HOUSE_FEE, recipient: FEE_TO, token: FOURSEAT })
  const l = launch()
  assert.equal(book.refuse(l, lim), '')
  assert.match(book.refuse(launch({ poolId: '0x01' }), lim), /expected Pons shape/)
  assert.match(book.refuse(launch({ token: FOURSEAT }), lim), /never trades its own token/)
  book.state.fills.push({ at: Date.now(), side: 'sell', token: '0x01', symbol: 'X', tokens: 1, eth: 0, pnlEth: -1, reason: '' })
  assert.match(book.refuse(l, lim), /daily loss/)
  book.state.fills = []
  s.impactPct = 50n
  await assert.rejects(book.buy(l, lim, 'x'), /impact/)
  s.impactPct = 0n
  s.eth = parseEther('0.003')
  await assert.rejects(book.buy(l, lim, 'x'), /Not enough ETH/)
  s.eth = parseEther('0.1'); await book.mark()
  const account = keys.account
  keys.lock()
  await assert.rejects(book.buy(l, lim, 'x'), /locked/)
  keys.account = account
  book.setOn(false)
  await assert.rejects(book.buy(l, lim, 'x'), /off/)
  assert.equal(s.sent.length, 0)
})

test('a failed exit keeps the position, backs off and succeeds later', async () => {
  const { book, s, events } = await setup()
  await book.buy(launch(), lim, 'x')
  s.revert = true; s.rate = 2000n
  await book.mark()
  assert.match(book.exits(lim)[0].reason, /Stop loss/)
  await assert.rejects(book.sell(TOKEN, 'x', lim))
  assert.equal(book.state.positions.length, 1)
  assert.equal(book.state.positions[0].failures, 1)
  assert.equal(book.exits(lim).length, 0, 'waits before trying again')
  assert.ok(events.some(e => e.kind === 'note' && /up to 10% slippage/.test(e.text)))
  s.revert = false
  await book.sell(TOKEN, 'x', lim)
  assert.equal(book.state.positions.length, 0)
})

test('the agents have no way to withdraw: every transaction goes to the router, Permit2 or the token being sold', async () => {
  const { book, s } = await setup({ ...HOUSE_FEE, recipient: FEE_TO, token: '' })
  s.allowance = 0n // force both approvals on the way out
  await book.buy(launch(), lim, 'x')
  await book.sell(TOKEN, 'x', lim)
  const targets = s.sent.map(t => parseTransaction(t).to!.toLowerCase())
  const allowed = new Set([ADDR.universalRouter, ADDR.permit2, TOKEN].map(a => a.toLowerCase()))
  assert.ok(targets.length >= 3)
  assert.ok(targets.every(t => allowed.has(t)), targets.join(','))
  for (const t of s.sent) {
    const tx = parseTransaction(t)
    if (tx.value) assert.equal(tx.to!.toLowerCase(), ADDR.universalRouter.toLowerCase(), 'ETH only ever goes into a swap')
  }
  const send = (book as unknown as { send: (w: object, to: Hex, data: Hex, value: bigint) => Promise<unknown> }).send.bind(book)
  await assert.rejects(send({ kind: 'approve', token: TOKEN }, FEE_TO, '0x', 1n), /not a swap/)
  await assert.rejects(send({ kind: 'sell', token: TOKEN }, ADDR.universalRouter, '0x', 1n), /not a swap/)
})

test('gas is part of what a position cost', async () => {
  const { book } = await setup()
  await book.buy(launch(), lim, 'x')
  assert.ok(Math.abs(book.state.positions[0].costEth - (0.003 + Number(GAS_WEI) / 1e18)) < 1e-12)
})
