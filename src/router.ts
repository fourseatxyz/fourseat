import { encodeAbiParameters, encodeFunctionData, toHex, zeroAddress } from 'viem'
import { feePart } from './fees.ts'
import { ABI, ADDR, POOL_KEY_TYPE, poolKey } from './pons.ts'
import type { Hex } from './types.ts'

/** Universal Router command bytes. */
export const COMMAND = { transfer: 0x05, v4Swap: 0x10 } as const
/** Uniswap v4 router action bytes, used inside a v4Swap command. */
export const ACTION = { swapExactInSingle: 0x06, settleAll: 0x0c, takeAll: 0x0f, takePortion: 0x10 } as const

export interface SwapOrder {
  token: Hex
  hook: Hex
  side: 'buy' | 'sell'
  /** Buy: ETH in wei, fee included. Sell: raw token units. */
  amountIn: bigint
  /** The least the trader accepts, after the Fourseat fee. Below it the whole transaction reverts. */
  minOut: bigint
  /** Unix seconds. */
  deadline: bigint
  fee: { bps: number; recipient: Hex | '' }
}

const SINGLE_SWAP = {
  type: 'tuple',
  components: [
    { ...POOL_KEY_TYPE, name: 'poolKey' },
    { name: 'zeroForOne', type: 'bool' },
    { name: 'amountIn', type: 'uint128' },
    { name: 'amountOutMinimum', type: 'uint128' },
    { name: 'hookData', type: 'bytes' },
  ],
} as const

const byteString = (codes: number[]) => toHex(Uint8Array.from(codes))
const currencyAmount = (currency: Hex, amount: bigint) => encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [currency, amount])
const currencyTo = (currency: Hex, to: Hex, n: bigint) => encodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'uint256' }], [currency, to, n])

/**
 * One exact-input swap through the Universal Router, in a single transaction.
 *
 * The Fourseat fee is always paid in ETH inside that same transaction:
 *  - buy:  a TRANSFER command pays the fee out of the ETH sent, and the rest is swapped;
 *  - sell: after the swap, TAKE_PORTION sends the fee share of the ETH received, and TAKE_ALL
 *          sends the remainder to the trader, reverting if it is below `minOut`.
 * If the transaction fails, no fee is paid.
 */
export function encodeSwap(o: SwapOrder): { to: Hex; data: Hex; value: bigint; feeWei: bigint } {
  const charging = !!o.fee.recipient && o.fee.bps > 0
  const recipient = (o.fee.recipient || zeroAddress) as Hex
  const buy = o.side === 'buy'
  const feeWei = buy && charging ? feePart(o.amountIn, o.fee.bps) : 0n
  const swapIn = o.amountIn - feeWei
  const [payIn, getOut]: [Hex, Hex] = buy ? [zeroAddress, o.token] : [o.token, zeroAddress]

  const actions: [number, Hex][] = [
    [ACTION.swapExactInSingle, encodeAbiParameters([SINGLE_SWAP], [{
      poolKey: poolKey(o.token, o.hook), zeroForOne: buy, amountIn: swapIn, amountOutMinimum: o.minOut, hookData: '0x',
    }])],
    [ACTION.settleAll, currencyAmount(payIn, swapIn)],
  ]
  if (!buy && charging) actions.push([ACTION.takePortion, currencyTo(zeroAddress, recipient, BigInt(o.fee.bps))])
  actions.push([ACTION.takeAll, currencyAmount(getOut, o.minOut)])

  const v4 = encodeAbiParameters([{ type: 'bytes' }, { type: 'bytes[]' }], [byteString(actions.map(a => a[0])), actions.map(a => a[1])])
  const commands: [number, Hex][] = []
  if (feeWei > 0n) commands.push([COMMAND.transfer, currencyTo(zeroAddress, recipient, feeWei)])
  commands.push([COMMAND.v4Swap, v4])

  const data = encodeFunctionData({ abi: ABI.router, functionName: 'execute', args: [byteString(commands.map(c => c[0])), commands.map(c => c[1]), o.deadline] })
  return { to: ADDR.universalRouter, data, value: buy ? o.amountIn : 0n, feeWei }
}

/** An amount less a percentage, in basis-point precision. */
export const less = (amount: bigint, pct: number) => amount * BigInt(Math.round((100 - pct) * 100)) / 10_000n
