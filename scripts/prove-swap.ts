/**
 * Proves the real-trading swaps on Robinhood Chain mainnet without sending a transaction.
 *   node scripts/prove-swap.ts            picks a recent, active Pons launch
 *   node scripts/prove-swap.ts 0xToken    uses that token
 * A random address gets ETH (and for the sell, tokens and approvals) through state overrides only.
 */
import { zeroAddress } from 'viem'
import { ABI, ADDR } from '../src/pons.ts'
import { Rpc } from '../src/rpc.ts'
import { multipleSinceOpen } from '../src/pricing.ts'
import { proveSwap } from '../src/simulate.ts'
import type { Hex } from '../src/types.ts'

const rpc = new Rpc()
await rpc.verifyChain()

async function recentActiveToken(): Promise<Hex> {
  const head = await rpc.head()
  const launches = (await rpc.launchLogs(head - 36_000n, head)).filter(l => l.pairToken === zeroAddress).reverse()
  // A token that has run up has ETH in its pool, so both a buy and a sell of our size can be quoted.
  for (const l of launches.slice(0, 40)) {
    const d = await rpc.describe(l.token).catch(() => null)
    if (!d) continue
    const p = (await rpc.pools([d.poolId])).get(d.poolId)
    if (p && p.liquidity > 0 && multipleSinceOpen(p.tick, l.startTick) >= 1.5) return l.token
  }
  throw new Error('No active ETH-priced launch found in the last hour')
}

const token = (process.argv[2] as Hex | undefined) ?? await recentActiveToken()
const hook = await rpc.client.readContract({ address: ADDR.ponsFactory, abi: ABI.factory, functionName: 'hookOf', args: [token] })
const symbol = await rpc.client.readContract({ address: token, abi: ABI.erc20, functionName: 'symbol' }).catch(() => '?')
console.log(`Token ${symbol} ${token}, hook ${hook}`)
console.log(JSON.stringify(await proveSwap(rpc, token, hook), null, 2))
