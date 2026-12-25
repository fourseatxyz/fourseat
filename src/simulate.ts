import { encodeFunctionData, keccak256, maxUint160, numberToHex, pad, parseEther, toHex, type StateOverride } from 'viem'
import { feePart } from './fees.ts'
import { ABI, ADDR } from './pons.ts'
import { encodeSwap, less } from './router.ts'
import { plain, type Rpc } from './rpc.ts'
import type { Hex } from './types.ts'

/**
 * Proves the real-trading transactions against mainnet without sending anything.
 * Every check is an eth_call, eth_estimateGas or eth_simulateV1 from a random address that is
 * given ETH (and, for the sell, tokens and approvals) through a state override. No key signs anything.
 */
export interface SwapProof {
  token: Hex
  trader: Hex
  feeRecipient: Hex
  buy: { amountWei: string; quoteTokens: string; minOut: string; call: 'ok' | string; gas: string; tightMinOutReverts: boolean }
  sell: { amountTokens: string; quoteWei: string; minOut: string; balanceSlot: Hex; call: 'ok' | string; gas: string }
  roundTrip?: { feeOnBuyWei: string; feeOnSellWei: string; expectedBuyFeeWei: string; tokensReceived: string; ethBack: string; allOk: boolean } | string
}

const ONE_ETH = parseEther('1')

/** The storage slot a token reads for `call`, found with eth_createAccessList. */
async function slotRead(rpc: Rpc, contract: Hex, data: Hex, from?: Hex): Promise<Hex[]> {
  const r = await rpc.client.request({ method: 'eth_createAccessList', params: [{ to: contract, data, ...(from ? { from } : {}) }, 'latest'] }) as { accessList: { address: string; storageKeys: Hex[] }[] }
  return r.accessList.find(e => e.address.toLowerCase() === contract.toLowerCase())?.storageKeys ?? []
}

/** Finds which slot holds `who`'s balance by overriding candidates until balanceOf answers with the planted value. */
async function balanceSlot(rpc: Rpc, token: Hex, who: Hex): Promise<Hex> {
  const data = encodeFunctionData({ abi: ABI.erc20, functionName: 'balanceOf', args: [who] })
  const candidates = await slotRead(rpc, token, data)
  const marker = 123_456_789n * 10n ** 18n
  for (const slot of candidates) {
    const out = await rpc.client.call({ to: token, data, stateOverride: [{ address: token, stateDiff: [{ slot, value: pad(toHex(marker)) }] }] })
    if (out.data && BigInt(out.data) === marker) return slot
  }
  throw new Error('Could not find the balance slot of this token')
}

async function allowanceSlot(rpc: Rpc, token: Hex, owner: Hex, spender: Hex): Promise<Hex> {
  const data = encodeFunctionData({ abi: ABI.erc20, functionName: 'allowance', args: [owner, spender] })
  const candidates = await slotRead(rpc, token, data)
  const marker = 987_654_321n
  for (const slot of candidates) {
    const out = await rpc.client.call({ to: token, data, stateOverride: [{ address: token, stateDiff: [{ slot, value: pad(toHex(marker)) }] }] })
    if (out.data && BigInt(out.data) === marker) return slot
  }
  throw new Error('Could not find the allowance slot of this token')
}

/** Permit2 keeps allowance[owner][token][spender] at storage slot 1, packed as amount | expiration << 160 | nonce << 208. */
function permit2Slot(owner: Hex, token: Hex, spender: Hex): Hex {
  const word = (a: Hex) => pad(a, { size: 32 })
  const level1 = keccak256(`0x${word(owner).slice(2)}${pad(numberToHex(1), { size: 32 }).slice(2)}` as Hex)
  const level2 = keccak256(`0x${word(token).slice(2)}${level1.slice(2)}` as Hex)
  return keccak256(`0x${word(spender).slice(2)}${level2.slice(2)}` as Hex)
}

const why = (e: unknown) => plain(e)

export async function proveSwap(rpc: Rpc, token: Hex, hook: Hex, opts: { tradeEth?: number; feeBps?: number; slippagePct?: number; feeRecipient?: Hex } = {}): Promise<SwapProof> {
  const random = () => `0x${Buffer.from(crypto.getRandomValues(new Uint8Array(20))).toString('hex')}` as Hex
  const trader = random(), feeRecipient = opts.feeRecipient ?? random()
  const bps = opts.feeBps ?? 100, slip = opts.slippagePct ?? 5
  const fee = { bps, recipient: feeRecipient }
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 600)
  const c = rpc.client
  const funded: StateOverride = [{ address: trader, balance: ONE_ETH }]

  // ── buy ──
  const amount = parseEther(String(opts.tradeEth ?? 0.003))
  const swapIn = amount - feePart(amount, bps)
  const quoteTokens = await rpc.quote(token, hook, true, swapIn)
  const buyMin = less(quoteTokens, slip)
  const buy = encodeSwap({ token, hook, side: 'buy', amountIn: amount, minOut: buyMin, deadline, fee })
  let buyCall = 'ok', buyGas = ''
  try { await c.call({ account: trader, to: buy.to, data: buy.data, value: buy.value, stateOverride: funded }) } catch (e) { buyCall = why(e) }
  try { buyGas = (await c.estimateGas({ account: trader, to: buy.to, data: buy.data, value: buy.value, stateOverride: funded })).toString() } catch (e) { buyGas = `failed: ${why(e)}` }
  // The same buy asking for twice the quoted tokens must revert: the minimum is enforced on chain.
  const greedy = encodeSwap({ token, hook, side: 'buy', amountIn: amount, minOut: quoteTokens * 2n, deadline, fee })
  const tightMinOutReverts = await c.call({ account: trader, to: greedy.to, data: greedy.data, value: greedy.value, stateOverride: funded }).then(() => false, () => true)

  // ── sell, from planted tokens and approvals ──
  const sellTokens = buyMin
  const [bSlot, aSlot] = await Promise.all([balanceSlot(rpc, token, trader), allowanceSlot(rpc, token, trader, ADDR.permit2)])
  const packed = maxUint160 | (BigInt(Math.floor(Date.now() / 1000) + 86_400) << 160n)
  const holding: StateOverride = [
    { address: trader, balance: ONE_ETH },
    { address: token, stateDiff: [{ slot: bSlot, value: pad(toHex(sellTokens)) }, { slot: aSlot, value: pad(toHex(sellTokens)) }] },
    { address: ADDR.permit2, stateDiff: [{ slot: permit2Slot(trader, token, ADDR.universalRouter), value: pad(toHex(packed)) }] },
  ]
  const grossWei = await rpc.quote(token, hook, false, sellTokens).catch(e => { throw new Error(`The sell could not be quoted: ${why(e)}`) })
  const sellMin = less(grossWei - feePart(grossWei, bps), slip)
  const sell = encodeSwap({ token, hook, side: 'sell', amountIn: sellTokens, minOut: sellMin, deadline, fee })
  let sellCall = 'ok', sellGas = ''
  try { await c.call({ account: trader, to: sell.to, data: sell.data, value: 0n, stateOverride: holding }) } catch (e) { sellCall = why(e) }
  try { sellGas = (await c.estimateGas({ account: trader, to: sell.to, data: sell.data, value: 0n, stateOverride: holding })).toString() } catch (e) { sellGas = `failed: ${why(e)}` }

  // ── the full round trip in one simulated block: buy, approve, sell, and read where the ETH went ──
  let roundTrip: SwapProof['roundTrip']
  try {
    const ethOf = (who: Hex) => ({ to: ADDR.multicall3, data: encodeFunctionData({ abi: ABI.multicall, functionName: 'getEthBalance', args: [who] }) })
    const tokensOf = { to: token, data: encodeFunctionData({ abi: ABI.erc20, functionName: 'balanceOf', args: [trader] }) }
    const approveToken = { to: token, data: encodeFunctionData({ abi: ABI.erc20, functionName: 'approve', args: [ADDR.permit2, sellTokens] }) }
    const approveRouter = { to: ADDR.permit2, data: encodeFunctionData({ abi: ABI.permit2, functionName: 'approve', args: [token, ADDR.universalRouter, sellTokens, Number(deadline) + 3600] }) }
    const calls = [ethOf(feeRecipient), { to: buy.to, data: buy.data, value: buy.value }, ethOf(feeRecipient), tokensOf, approveToken, approveRouter, ethOf(trader), { to: sell.to, data: sell.data }, ethOf(feeRecipient), ethOf(trader)]
    const res = await rpc.client.request({ method: 'eth_simulateV1', params: [{
      blockStateCalls: [{
        stateOverrides: { [trader]: { balance: toHex(ONE_ETH) } },
        calls: calls.map(x => ({ from: trader, to: x.to, data: x.data, ...('value' in x && x.value ? { value: toHex(x.value) } : {}) })),
      }],
      validation: false,
    }, 'latest'] as never }) as { calls: { status: string; returnData: Hex; error?: { message?: string } }[] }[]
    const out = res[0].calls
    const n = (i: number) => BigInt(out[i].returnData === '0x' ? 0 : out[i].returnData)
    const allOk = out.every(x => x.status === '0x1')
    const feeOnBuy = n(2) - n(0), feeOnSell = n(8) - n(2)
    roundTrip = {
      feeOnBuyWei: feeOnBuy.toString(), feeOnSellWei: feeOnSell.toString(), expectedBuyFeeWei: feePart(amount, bps).toString(),
      tokensReceived: n(3).toString(), ethBack: (n(9) - n(6)).toString(), allOk,
    }
    if (!allOk) roundTrip = `A step failed: ${out.map((x, i) => `${i}:${x.status}${x.error?.message ? ` ${x.error.message}` : ''}`).join(', ')}`
  } catch (e) { roundTrip = `eth_simulateV1 not available: ${why(e)}` }

  return {
    token, trader, feeRecipient,
    buy: { amountWei: amount.toString(), quoteTokens: quoteTokens.toString(), minOut: buyMin.toString(), call: buyCall, gas: buyGas, tightMinOutReverts },
    sell: { amountTokens: sellTokens.toString(), quoteWei: grossWei.toString(), minOut: sellMin.toString(), balanceSlot: bSlot, call: sellCall, gas: sellGas },
    roundTrip,
  }
}
