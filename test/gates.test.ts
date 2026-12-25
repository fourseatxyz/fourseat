import assert from 'node:assert/strict'
import { test } from 'node:test'
import { failedGates, GATE_LIMITS, runGates } from '../src/gates.ts'
import { launch } from './helpers.ts'

test('a healthy launch passes all seven gates', () => {
  const gates = runGates(launch())
  assert.equal(gates.length, 7)
  assert.ok(gates.every(g => g.pass), JSON.stringify(gates.filter(g => !g.pass)))
  assert.deepEqual(gates.map(g => g.id), ['creator-tax', 'creator-share', 'largest-holder', 'top-ten', 'early-wallets', 'real-sells', 'repeat-launcher'])
})

test('each gate on its own is enough to veto', () => {
  const bad = {
    'creator-tax': { creatorTaxBps: 500 },
    'creator-share': { creatorShare: 0.2 },
    'largest-holder': { topHolderShare: 0.15 },
    'top-ten': { topTenShare: 0.5 },
    'early-wallets': { earlyShare: 0.4 },
    'real-sells': { sells: 0 },
    'repeat-launcher': { creatorLaunches: 9 },
  }
  for (const [id, over] of Object.entries(bad)) {
    const failed = failedGates(launch(over))
    assert.deepEqual(failed.map(g => g.id), [id], id)
  }
})

test('limits are inclusive at the edge and fail just past it', () => {
  const g = GATE_LIMITS
  assert.equal(failedGates(launch({ creatorTaxBps: g.creatorTaxBps, creatorShare: g.creatorShare, topHolderShare: g.largestHolder, topTenShare: g.topTen, earlyShare: g.earlyWallets, sells: g.minSells, creatorLaunches: g.maxLaunchesPerWeek })).length, 0)
  assert.equal(failedGates(launch({ creatorTaxBps: g.creatorTaxBps + 1 })).length, 1)
  assert.equal(failedGates(launch({ sells: g.minSells - 1 })).length, 1)
  assert.equal(failedGates(launch({ creatorLaunches: g.maxLaunchesPerWeek + 1 })).length, 1)
})

test('while the week of creator history is still loading, the repeat-launcher gate fails closed', () => {
  const [g] = failedGates(launch({ creatorLaunches: -1 }))
  assert.equal(g.id, 'repeat-launcher')
  assert.match(g.text, /still loading/)
})

test('several failures are all reported', () => {
  assert.equal(failedGates(launch({ creatorTaxBps: 1000, sells: 0, earlyShare: 0.9 })).length, 3)
})
