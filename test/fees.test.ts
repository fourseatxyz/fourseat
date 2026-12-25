import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decodeAbiParameters, zeroAddress } from 'viem'
import { FEE_RECIPIENT, feeFor, feePart, FOURSEAT_TOKEN, HOUSE_FEE, nextTier, type FeeSchedule } from '../src/fees.ts'
import { ADDR } from '../src/pons.ts'
import { ACTION, COMMAND, encodeSwap, less } from '../src/router.ts'
import { FEE_TO, FOURSEAT, HOOK, readRouterCall, swapIn, TOKEN } from './helpers.ts'

const live: FeeSchedule = { ...HOUSE_FEE, recipient: FEE_TO, token: FOURSEAT }

test('the full fee is 1%, and $FOURSEAT holders get 10%, 30% or 50% off', () => {
  assert.equal(HOUSE_FEE.bps, 100)
  const held = [0, 999_999, 1_000_000, 4_999_999, 5_000_000, 9_999_999, 10_000_000, 80_000_000]
  assert.deepEqual(held.map(n => feeFor(live, n).bps), [100, 100, 90, 90, 70, 70, 50, 50])
  assert.deepEqual(held.map(n => feeFor(live, n).off), [0, 0, 10, 10, 30, 30, 50, 50])
})

test('the release charges the fee to the Fourseat dev wallet and reads $FOURSEAT for the discount', () => {
  assert.equal(FEE_RECIPIENT, '0x97728541D7877d803dD56C88461DfbB1a5C79b16')
  assert.equal(FOURSEAT_TOKEN, '0xB0EedCC29fe05461E82A5dC5B6e1bC692cb4Faaa')
  if (!process.env.FEE_RECIPIENT) assert.equal(HOUSE_FEE.recipient, FEE_RECIPIENT)
  assert.deepEqual(feeFor(HOUSE_FEE, 0), { bps: 100, off: 0 })
})

test('no token address means no discount, and no fee address means no fee', () => {
  assert.deepEqual(feeFor({ ...live, token: '' }, 50_000_000), { bps: 100, off: 0 })
  assert.equal(nextTier({ ...live, token: '' }, 0), undefined)
  assert.deepEqual(feeFor({ ...live, recipient: '' }, 50_000_000), { bps: 0, off: 0 })
  assert.deepEqual(nextTier(live, 2_000_000), { hold: 5_000_000, off: 30 })
})

test('fee math rounds down in wei', () => {
  assert.equal(feePart(3_000_000_000_000_000n, 100), 30_000_000_000_000n)
  assert.equal(feePart(999n, 100), 9n)
  assert.equal(less(1000n, 5), 950n)
})

test('a buy pays the fee in ETH up front, inside the same transaction, and swaps the rest', () => {
  const amount = 3_000_000_000_000_000n
  const tx = encodeSwap({ token: TOKEN, hook: HOOK, side: 'buy', amountIn: amount, minOut: 777n, deadline: 9n, fee: { bps: 70, recipient: FEE_TO } })
  assert.equal(tx.to, ADDR.universalRouter)
  assert.equal(tx.value, amount)
  const steps = readRouterCall(tx.data)
  assert.deepEqual(steps.map(s => s.command), [COMMAND.transfer, COMMAND.v4Swap])
  assert.deepEqual(steps[0].transfer, { currency: zeroAddress, to: FEE_TO, amount: feePart(amount, 70) })
  assert.equal(tx.feeWei, feePart(amount, 70))
  assert.deepEqual(steps[1].actions!.map(a => a.action), [ACTION.swapExactInSingle, ACTION.settleAll, ACTION.takeAll])
  const p = swapIn(tx.data)
  assert.equal(p.amountIn, amount - feePart(amount, 70))
  assert.equal(p.zeroForOne, true)
  assert.deepEqual(p.poolKey, { currency0: zeroAddress, currency1: TOKEN, fee: 0, tickSpacing: 200, hooks: HOOK })
  const [currency, min] = decodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], steps[1].actions![2].data)
  assert.equal(currency, TOKEN); assert.equal(min, 777n)
})

test('a sell takes the fee share of the ETH received, then sends the rest with a minimum', () => {
  const tx = encodeSwap({ token: TOKEN, hook: HOOK, side: 'sell', amountIn: 5000n, minOut: 123n, deadline: 9n, fee: { bps: 100, recipient: FEE_TO } })
  assert.equal(tx.value, 0n)
  const steps = readRouterCall(tx.data)
  assert.deepEqual(steps.map(s => s.command), [COMMAND.v4Swap])
  const actions = steps[0].actions!
  assert.deepEqual(actions.map(a => a.action), [ACTION.swapExactInSingle, ACTION.settleAll, ACTION.takePortion, ACTION.takeAll])
  assert.deepEqual(decodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'uint256' }], actions[2].data), [zeroAddress, FEE_TO, 100n])
  assert.deepEqual(decodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], actions[3].data), [zeroAddress, 123n])
  assert.equal(swapIn(tx.data).zeroForOne, false)
})

test('with no fee address the swap carries no fee step at all', () => {
  const buy = encodeSwap({ token: TOKEN, hook: HOOK, side: 'buy', amountIn: 1000n, minOut: 1n, deadline: 9n, fee: { bps: 100, recipient: '' } })
  assert.deepEqual(readRouterCall(buy.data).map(s => s.command), [COMMAND.v4Swap])
  assert.equal(swapIn(buy.data).amountIn, 1000n)
  const sell = encodeSwap({ token: TOKEN, hook: HOOK, side: 'sell', amountIn: 1000n, minOut: 1n, deadline: 9n, fee: { bps: 100, recipient: '' } })
  assert.ok(!readRouterCall(sell.data)[0].actions!.some(a => a.action === ACTION.takePortion))
})
