import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decodeAbiParameters, decodeFunctionData, encodeAbiParameters, encodeEventTopics, keccak256, parseAbi, parseEther, parseTransaction, type Hex as VHex } from 'viem'
import { ABI, ADDR, poolIdOf } from '../src/pons.ts'
import type { RealChain } from '../src/real.ts'
import { ACTION, COMMAND } from '../src/router.ts'
import type { Hex, Launch } from '../src/types.ts'

export const addr = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Hex

export const TOKEN = addr(0x1001), HOOK = addr(0x1002), CREATOR = addr(0x1003)

/** A healthy launch: passes every gate, ten minutes old, 60 holders, 2.7x from open. */
export function launch(over: Partial<Launch> = {}): Launch {
  const token = over.token ?? TOKEN, hook = over.hook ?? HOOK
  return {
    token, deployer: CREATOR, hook, poolId: poolIdOf(token, hook), name: 'Test Token', symbol: 'TEST', block: 1,
    launchedAt: Date.now() - 10 * 60_000, openTick: 202_000, tick: 192_000, liquidity: 4.11e22, hookFeeBps: 100, creatorTaxBps: 0,
    creatorLaunches: 1, buys: 80, sells: 30, holders: 60, creatorShare: 0.02, topHolderShare: 0.03, topTenShare: 0.18, earlyShare: 0.05,
    freshAt: Date.now(), ...over,
  }
}

const dirs: string[] = []
export function tempDir() { const d = mkdtempSync(join(tmpdir(), 'fourseat-test-')); dirs.push(d); return d }
export function cleanDirs() { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) }

/** Reads a Universal Router call back into plain steps, so tests can see exactly what a transaction asks for. */
export function readRouterCall(data: VHex) {
  const { args } = decodeFunctionData({ abi: ABI.router, data })
  const [commands, inputs] = args as unknown as [VHex, VHex[]]
  const codes = [...Buffer.from(commands.slice(2), 'hex')]
  const steps: { command: number; transfer?: { currency: Hex; to: Hex; amount: bigint }; actions?: { action: number; data: VHex }[] }[] = []
  codes.forEach((command, i) => {
    if (command === COMMAND.transfer) {
      const [currency, to, amount] = decodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'uint256' }], inputs[i])
      steps.push({ command, transfer: { currency: currency as Hex, to: to as Hex, amount } })
    } else if (command === COMMAND.v4Swap) {
      const [actions, params] = decodeAbiParameters([{ type: 'bytes' }, { type: 'bytes[]' }], inputs[i])
      steps.push({ command, actions: [...Buffer.from(actions.slice(2), 'hex')].map((action, j) => ({ action, data: params[j] })) })
    } else steps.push({ command })
  })
  return steps
}

export function swapIn(data: VHex) {
  const v4 = readRouterCall(data).find(s => s.command === COMMAND.v4Swap)!
  const single = v4.actions!.find(a => a.action === ACTION.swapExactInSingle)!
  const [p] = decodeAbiParameters([{ type: 'tuple', components: [
    { name: 'poolKey', type: 'tuple', components: [{ name: 'currency0', type: 'address' }, { name: 'currency1', type: 'address' }, { name: 'fee', type: 'uint24' }, { name: 'tickSpacing', type: 'int24' }, { name: 'hooks', type: 'address' }] },
    { name: 'zeroForOne', type: 'bool' }, { name: 'amountIn', type: 'uint128' }, { name: 'amountOutMinimum', type: 'uint128' }, { name: 'hookData', type: 'bytes' },
  ] }], single.data)
  return p
}

const transferEvent = parseAbi(['event Transfer(address indexed from, address indexed to, uint256 value)'])
export const GAS_USED = 100_000n, GAS_PRICE = 20_000_000n, GAS_WEI = GAS_USED * GAS_PRICE

/**
 * A pretend chain for the real book. One ETH buys `rate` tokens. It reads the Fourseat fee straight
 * out of the router calldata, so the books are checked against what the transaction itself would pay.
 */
export function fakeChain(owner: Hex) {
  const s = {
    eth: parseEther('0.1'), tokens: 0n, nonce: 0, block: 100n, rate: 1000n, impactPct: 0n,
    sent: [] as VHex[], receipts: new Map<VHex, unknown>(), history: new Map<bigint, bigint>(),
    mine: true, revert: false, revertOnChain: false, onSend: () => {}, feePaid: 0n, fourseat: 0n, fourseatDown: false, allowance: 2n ** 150n,
    targets: [] as string[],
  }
  const log = (from: Hex, to: Hex, value: bigint) => ({
    address: TOKEN, data: encodeAbiParameters([{ type: 'uint256' }], [value]),
    topics: encodeEventTopics({ abi: transferEvent, eventName: 'Transfer', args: { from, to } }), logIndex: 0, blockNumber: s.block,
  })
  const include = (signed: VHex) => {
    const hash = keccak256(signed)
    if (s.receipts.has(hash)) return
    const tx = parseTransaction(signed)
    s.history.set(s.block, s.eth)
    s.block++; s.nonce++; s.eth -= GAS_WEI
    const logs: unknown[] = []
    const failed = s.revert || s.revertOnChain
    if (!failed && tx.to?.toLowerCase() === ADDR.universalRouter.toLowerCase()) {
      const steps = readRouterCall(tx.data!)
      const paidUpFront = steps.find(x => x.transfer)?.transfer?.amount ?? 0n
      const portion = steps.flatMap(x => x.actions ?? []).find(a => a.action === ACTION.takePortion)
      const bps = portion ? decodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'uint256' }], portion.data)[2] : 0n
      if (tx.value) {
        const out = (tx.value - paidUpFront) * s.rate
        s.eth -= tx.value; s.feePaid += paidUpFront; s.tokens += out
        logs.push(log(ADDR.poolManager, owner, out))
      } else {
        const sold = s.tokens, gross = sold / s.rate, cut = gross * bps / 10_000n
        s.tokens = 0n; s.eth += gross - cut; s.feePaid += cut
        logs.push(log(owner, ADDR.poolManager, sold))
      }
    }
    s.history.set(s.block, s.eth)
    s.receipts.set(hash, { status: failed ? 'reverted' : 'success', logs, gasUsed: GAS_USED, effectiveGasPrice: GAS_PRICE, blockNumber: s.block })
  }
  const client = {
    getBalance: async (o: { blockNumber?: bigint }) => o.blockNumber === undefined ? s.eth : s.history.get(o.blockNumber)!,
    getChainId: async () => 4663,
    getBlock: async () => ({ baseFeePerGas: GAS_PRICE }),
    estimateGas: async (o: { to: string }) => { s.targets.push(o.to); if (s.revert) throw new Error('execution reverted'); return GAS_USED },
    getTransactionCount: async () => s.nonce,
    readContract: async (o: { address: string; functionName: string; args: unknown[] }) => {
      if (o.address === FOURSEAT) { if (s.fourseatDown) throw new Error('down'); return s.fourseat }
      if (o.functionName === 'balanceOf') return s.tokens
      if (o.address.toLowerCase() === ADDR.permit2.toLowerCase()) return [s.allowance, 2 ** 40, 0]
      return s.allowance
    },
    sendRawTransaction: async ({ serializedTransaction }: { serializedTransaction: VHex }) => {
      s.sent.push(serializedTransaction); s.onSend()
      if (s.mine) include(serializedTransaction)
    },
    getTransactionReceipt: async ({ hash }: { hash: VHex }) => { const r = s.receipts.get(hash); if (!r) throw new Error('not found'); return r },
  }
  const quote = async (_t: Hex, _h: Hex, buy: boolean, amount: bigint) => buy
    ? amount * s.rate * (amount > parseEther('0.001') ? 100n - s.impactPct : 100n) / 100n
    : amount / s.rate
  return { s, include, chain: { client, quote } as unknown as RealChain }
}

export const FOURSEAT = addr(0x4444), FEE_TO = addr(0x5555)
