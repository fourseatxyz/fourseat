/**
 * Live, read-only checks against Robinhood Chain mainnet. Nothing is signed or sent.
 * Skipped when FOURSEAT_OFFLINE=1. The week of launches is cached in the system temp folder,
 * so only the first run reads all of it (a few thousand small requests).
 */
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { zeroAddress } from 'viem'
import { Disk } from '../src/disk.ts'
import { runGates } from '../src/gates.ts'
import { LauncherIndex } from '../src/launchers.ts'
import { EVENTS, poolIdOf } from '../src/pons.ts'
import { multipleSinceOpen } from '../src/pricing.ts'
import { Radar } from '../src/radar.ts'
import { Rpc } from '../src/rpc.ts'
import { proveSwap } from '../src/simulate.ts'

const offline = process.env.FOURSEAT_OFFLINE === '1'
const rpc = new Rpc()
const cache = join(tmpdir(), 'fourseat-test-cache')
mkdirSync(cache, { recursive: true })
const index = new LauncherIndex(new Disk(cache))
const radar = new Radar(rpc, index)

test('mainnet: the RPC is Robinhood Chain and the Pons pool shape holds', { skip: offline, timeout: 120_000 }, async t => {
  await rpc.verifyChain()
  const head = await rpc.head()
  const launches = (await rpc.launchLogs(head - 18_000n, head)).filter(l => l.pairToken === zeroAddress)
  assert.ok(launches.length > 0, 'at least one ETH-priced launch in the last 30 minutes')
  const l = launches.at(-1)!
  const d = await rpc.describe(l.token)
  const regs = await rpc.client.getLogs({ address: d.hook, event: EVENTS.poolRegistered, fromBlock: l.block, toBlock: l.block, strict: true })
  const reg = regs.find(r => r.args.memecoin.toLowerCase() === l.token.toLowerCase())
  assert.ok(reg, 'the hook registered the pool in the launch block')
  assert.equal(reg.args.poolId, poolIdOf(l.token, d.hook), 'the computed pool id matches the one Pons registered')
  t.diagnostic(`${launches.length} ETH launches in the last 30 min; newest ${d.symbol} ${l.token}, hook fee ${d.hookFeeBps} bps, creator tax ${d.creatorTaxBps} bps`)
})

test('mainnet: the radar finds recent real launches and the seven gates run on them', { skip: offline, timeout: 600_000 }, async t => {
  const started = Date.now()
  while (!radar.caughtUp) await radar.sync()
  t.diagnostic(`read two hours of Pons in ${((Date.now() - started) / 1000).toFixed(1)} s: ${radar.launches.size} ETH launches`)

  const weekStart = Date.now()
  for (let more = true; more;) more = await index.step(rpc, radar.head)
  t.diagnostic(`launcher index covers ${(index.coverage(radar.head) * 100).toFixed(0)}% of the week (${((Date.now() - weekStart) / 1000).toFixed(1)} s)`)
  assert.ok(index.ready(radar.head))
  await radar.sync()

  const read = radar.list().filter(l => l.freshAt > 0 && l.holders > 0)
  assert.ok(read.length > 0, 'some launches have holders')
  let allPass = 0
  for (const l of read.sort((a, b) => b.holders - a.holders).slice(0, 12)) {
    const gates = runGates(l)
    assert.equal(gates.length, 7)
    assert.ok(l.creatorLaunches >= 1, 'a creator has at least this launch in the past week')
    const failed = gates.filter(g => !g.pass)
    if (!failed.length) allPass++
    t.diagnostic(`${l.symbol.padEnd(14)} ${String(Math.round((Date.now() - l.launchedAt) / 60_000)).padStart(3)} min  ${String(l.holders).padStart(3)} holders  ${multipleSinceOpen(l.tick, l.openTick).toFixed(2)}x  creator launches ${l.creatorLaunches}  ${failed.length ? `VETO: ${failed.map(g => g.id).join(', ')}` : 'passes all 7'}`)
  }
  t.diagnostic(`${read.length} launches with holders; ${allPass} of the top ${Math.min(12, read.length)} pass all seven gates`)
})

test('mainnet: a real buy and sell are proven with eth_call, estimateGas and state overrides, never sent', { skip: offline, timeout: 180_000 }, async t => {
  if (!radar.caughtUp) while (!radar.caughtUp) await radar.sync()
  const candidates = radar.list().filter(l => l.liquidity > 0 && multipleSinceOpen(l.tick, l.openTick) >= 1.5).sort((a, b) => b.holders - a.holders)
  assert.ok(candidates.length > 0, 'a recent launch that has run up, so its pool holds ETH')
  const l = candidates[0]
  const proof = await proveSwap(rpc, l.token, l.hook)
  t.diagnostic(`token ${l.symbol} ${l.token}`)
  t.diagnostic(`buy 0.003 ETH: call ${proof.buy.call}, gas ${proof.buy.gas}, quote ${(Number(proof.buy.quoteTokens) / 1e18).toFixed(0)} tokens, asking 2x the quote reverts: ${proof.buy.tightMinOutReverts}`)
  t.diagnostic(`sell ${(Number(proof.sell.amountTokens) / 1e18).toFixed(0)} tokens: call ${proof.sell.call}, gas ${proof.sell.gas}, quote ${(Number(proof.sell.quoteWei) / 1e18).toFixed(6)} ETH`)
  t.diagnostic(`round trip: ${JSON.stringify(proof.roundTrip)}`)
  assert.equal(proof.buy.call, 'ok')
  assert.equal(proof.sell.call, 'ok')
  assert.match(proof.buy.gas, /^\d+$/)
  assert.match(proof.sell.gas, /^\d+$/)
  assert.equal(proof.buy.tightMinOutReverts, true)
  if (typeof proof.roundTrip === 'object') {
    assert.equal(proof.roundTrip.allOk, true)
    assert.equal(proof.roundTrip.feeOnBuyWei, proof.roundTrip.expectedBuyFeeWei, 'the fee recipient got exactly 1% of the buy')
    assert.ok(BigInt(proof.roundTrip.feeOnSellWei) > 0n, 'and a fee on the sell')
    const sellFeeShare = Number(proof.roundTrip.feeOnSellWei) / (Number(proof.roundTrip.feeOnSellWei) + Number(proof.roundTrip.ethBack))
    assert.ok(Math.abs(sellFeeShare - 0.01) < 0.0001, `sell fee share ${sellFeeShare}`)
  } else t.diagnostic(`round trip not checked: ${proof.roundTrip}`)
})
