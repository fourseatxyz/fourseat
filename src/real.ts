import { encodeFunctionData, formatEther, keccak256, parseEther, parseEventLogs, type TransactionReceipt } from 'viem'
import type { Disk } from './disk.ts'
import { feeFor, feePart, HOUSE_FEE, type FeeSchedule } from './fees.ts'
import type { Keystore } from './keystore.ts'
import { ABI, ADDR, CHAIN_ID, EVENTS, poolIdOf, sameAddress } from './pons.ts'
import { exitReason } from './pretend.ts'
import { impactFromQuotes } from './pricing.ts'
import { encodeSwap, less } from './router.ts'
import { plain, type Rpc } from './rpc.ts'
import type { Book, Fill, Hex, Launch, Limits, Position } from './types.ts'

const FILE = 'real.json'
/** ETH always left in the wallet so there is gas to sell with. */
export const GAS_RESERVE_WEI = parseEther('0.0005')
/** Exits accept more slippage after each failure, but never more than this. */
export const MAX_EXIT_SLIPPAGE = 30
const DEADLINE_S = 90
const GRACE_MS = 60_000
const MIN_FEE_PER_GAS = 20_000_000n

export interface RealPosition extends Position {
  /** Exact token units, kept as a string because JSON has no big integers. */
  raw: string
  failures: number
  retryAt: number
}

/** A signed transaction, written to disk before it is broadcast, so a crash can never repeat or forget it. */
export interface Inflight {
  kind: 'buy' | 'sell' | 'approve'
  hash: Hex
  signed: Hex
  nonce: number
  deadline: number
  token: Hex
  symbol: string
  hook: Hex
  poolId: Hex
  openTick: number
  wei: string
  raw: string
  reason: string
  feeBps: number
}

interface RealState { on: boolean; positions: RealPosition[]; fills: Fill[]; inflight: Inflight | null }

export type RealEvent = { kind: 'bought' | 'sold'; fill: Fill } | { kind: 'note'; token?: Hex; symbol?: string; text: string }
export type RealChain = Pick<Rpc, 'client' | 'quote'>

const eth = (wei: bigint) => Number(formatEther(wei))

/** Slippage for an exit after `failures` failed tries: doubles each time, from the setting up to the ceiling. */
export function exitSlippage(basePct: number, failures: number) {
  return Math.min(MAX_EXIT_SLIPPAGE, Math.max(basePct, basePct * 2 ** failures))
}

/**
 * Real trades from the local trading wallet. One transaction at a time; each is simulated by
 * gas estimation first, so one that would fail is never sent, and each is booked from its receipt.
 * The only transactions it can make are swaps on the Universal Router and the token approvals
 * a sell needs. There is no code path that sends ETH or tokens to any other address.
 */
export class RealBook implements Book {
  state: RealState
  balanceWei = 0n
  /** Whole $FOURSEAT in the trading wallet, as last read. */
  fourseatHeld = 0
  readonly fees: FeeSchedule
  private chain: RealChain
  private keys: Keystore
  private disk: Disk
  private emit: (e: RealEvent) => void
  private queue: Promise<unknown> = Promise.resolve()

  constructor(chain: RealChain, keys: Keystore, disk: Disk, emit: (e: RealEvent) => void, fees: FeeSchedule = HOUSE_FEE) {
    this.chain = chain; this.keys = keys; this.disk = disk; this.emit = emit; this.fees = fees
    this.state = disk.load<RealState>(FILE) ?? { on: false, positions: [], fills: [], inflight: null }
  }

  private persist() { this.disk.save(FILE, this.state, true) }
  private serial<T>(job: () => Promise<T>): Promise<T> {
    const run = this.queue.then(job, job)
    this.queue = run.catch(() => undefined)
    return run
  }

  get on() { return this.state.on }
  setOn(on: boolean) { this.state.on = on; this.persist() }
  holding() { return new Set(this.state.positions.map(p => p.token)) }
  get rate() { return feeFor(this.fees, this.fourseatHeld) }

  equity() { return eth(this.balanceWei) + this.state.positions.reduce((a, p) => a + p.valueEth, 0) }
  /** Today's booked result plus how open positions stand now. */
  dayPnl(now = Date.now()) {
    const day = new Date(now).toISOString().slice(0, 10)
    const booked = this.state.fills.filter(f => new Date(f.at).toISOString().slice(0, 10) === day).reduce((a, f) => a + (f.pnlEth ?? 0), 0)
    return booked + this.state.positions.reduce((a, p) => a + p.valueEth - p.costEth, 0)
  }

  refuse(l: Launch, lim: Limits): string {
    if (!this.state.on) return 'Real trading is off'
    if (!this.keys.unlocked) return 'The trading wallet is locked'
    if (this.state.inflight) return 'Waiting for the last transaction to settle'
    if (this.fees.token && sameAddress(l.token, this.fees.token)) return 'Fourseat never trades its own token'
    if (this.dayPnl() <= -lim.dailyLossEth) return `The daily loss limit of ${lim.dailyLossEth} ETH is reached`
    if (this.holding().has(l.token)) return 'Already holding it'
    if (this.state.positions.length >= lim.maxPositions) return `Already at ${lim.maxPositions} open positions`
    if (this.balanceWei < parseEther(String(lim.tradeEth)) + GAS_RESERVE_WEI) return 'Not enough ETH in the trading wallet'
    if (poolIdOf(l.token, l.hook) !== l.poolId) return 'The pool does not have the expected Pons shape'
    return ''
  }

  /** Reads the balance, the $FOURSEAT discount and what each position would really sell for after all fees. */
  async mark() {
    const me = this.keys.address
    if (!me) return
    const c = this.chain.client
    const positions = [...this.state.positions]
    const [balance, held, values] = await Promise.all([
      c.getBalance({ address: me }),
      // A failed read keeps the last known discount, so it can never block an exit.
      this.fees.token ? c.readContract({ address: this.fees.token, abi: ABI.erc20, functionName: 'balanceOf', args: [me] }).then(eth, () => this.fourseatHeld) : Promise.resolve(0),
      Promise.all(positions.map(p => this.chain.quote(p.token, p.hook, false, BigInt(p.raw)).catch(e => { if (/revert/i.test(plain(e))) return 0n; throw e }))),
    ])
    this.balanceWei = balance
    this.fourseatHeld = held
    const { bps } = this.rate
    positions.forEach((p, i) => { p.valueEth = eth(values[i] - feePart(values[i], bps)) })
  }

  exits(lim: Limits, now = Date.now()) {
    return this.state.positions.flatMap(p => {
      if (now < p.retryAt) return []
      const reason = exitReason(p, lim, now)
      return reason ? [{ token: p.token, reason }] : []
    })
  }

  buy(l: Launch, lim: Limits, reason: string): Promise<Fill | null> {
    return this.serial(async () => {
      if (this.keys.account) this.balanceWei = await this.chain.client.getBalance({ address: this.keys.account.address })
      const why = this.refuse(l, lim)
      if (why) throw new Error(why)
      const amount = parseEther(String(lim.tradeEth))
      const bps = this.rate.bps
      const swapIn = amount - (this.fees.recipient ? feePart(amount, bps) : 0n)
      const [full, small] = await Promise.all([this.chain.quote(l.token, l.hook, true, swapIn), this.chain.quote(l.token, l.hook, true, swapIn / 1000n)])
      if (full <= 0n || small <= 0n) throw new Error('No price came back for this pool')
      const impact = impactFromQuotes(full, small)
      if (impact > lim.maxImpactPct) throw new Error(`Price impact ${impact.toFixed(1)}% is above the ${lim.maxImpactPct}% limit`)
      const deadline = Math.floor(Date.now() / 1000) + DEADLINE_S
      const tx = encodeSwap({ token: l.token, hook: l.hook, side: 'buy', amountIn: amount, minOut: less(full, lim.slippagePct), deadline: BigInt(deadline), fee: { bps, recipient: this.fees.recipient } })
      const fill = await this.send({ kind: 'buy', token: l.token, symbol: l.symbol, hook: l.hook, poolId: l.poolId, openTick: l.openTick, wei: amount.toString(), raw: '0', reason, deadline, feeBps: this.fees.recipient ? bps : 0 }, tx.to, tx.data, tx.value)
      // Approving now means an exit later needs one transaction, not three. The exit checks again anyway.
      const p = this.state.positions.find(x => x.token === l.token)
      if (p) await this.approve(p, BigInt(p.raw), lim).catch(e => console.error('Approval will be retried at exit:', plain(e)))
      return fill
    })
  }

  sell(token: string, reason: string, lim: Limits): Promise<Fill | null> {
    return this.serial(async () => {
      const p = this.state.positions.find(x => x.token === token)
      if (!p) return null
      const account = this.keys.account
      if (!account) throw new Error('Unlock the trading wallet to sell')
      if (this.state.inflight) throw new Error('Waiting for the last transaction to settle')
      try {
        const have = await this.chain.client.readContract({ address: p.token, abi: ABI.erc20, functionName: 'balanceOf', args: [account.address] })
        const amount = have < BigInt(p.raw) ? have : BigInt(p.raw)
        if (amount === 0n) {
          this.state.positions = this.state.positions.filter(x => x !== p)
          this.persist()
          this.emit({ kind: 'note', token: p.token, symbol: p.symbol, text: `${p.symbol} is no longer in the trading wallet, so I stopped tracking it.` })
          return null
        }
        await this.approve(p, amount, lim)
        const gross = await this.chain.quote(p.token, p.hook, false, amount)
        const bps = this.rate.bps
        const net = gross - (this.fees.recipient ? feePart(gross, bps) : 0n)
        const slip = exitSlippage(lim.slippagePct, p.failures)
        const deadline = Math.floor(Date.now() / 1000) + DEADLINE_S
        const tx = encodeSwap({ token: p.token, hook: p.hook, side: 'sell', amountIn: amount, minOut: less(net, slip), deadline: BigInt(deadline), fee: { bps, recipient: this.fees.recipient } })
        return await this.send({ kind: 'sell', token: p.token, symbol: p.symbol, hook: p.hook, poolId: p.poolId, openTick: p.openTick, wei: '0', raw: amount.toString(), reason, deadline, feeBps: this.fees.recipient ? bps : 0 }, tx.to, tx.data, tx.value)
      } catch (e) {
        if (!this.state.inflight) this.exitFailed(p, plain(e), lim)
        throw e
      }
    })
  }

  private exitFailed(p: RealPosition, why: string, lim: Limits) {
    p.failures++
    p.retryAt = Date.now() + Math.min(300_000, 5_000 * 2 ** p.failures)
    this.persist()
    if (p.failures === 1 || p.failures % 5 === 0) {
      this.emit({ kind: 'note', token: p.token, symbol: p.symbol, text: `Could not sell ${p.symbol} yet: ${why}. Next try accepts up to ${exitSlippage(lim.slippagePct, p.failures)}% slippage.` })
    }
  }

  /** Lets the router move exactly this position's tokens through Permit2, and nothing more. */
  private async approve(p: RealPosition, amount: bigint, lim: Limits) {
    const owner = this.keys.account!.address, c = this.chain.client
    const now = Math.floor(Date.now() / 1000)
    const [toPermit2, viaPermit2] = await Promise.all([
      c.readContract({ address: p.token, abi: ABI.erc20, functionName: 'allowance', args: [owner, ADDR.permit2] }),
      c.readContract({ address: ADDR.permit2, abi: ABI.permit2, functionName: 'allowance', args: [owner, p.token, ADDR.universalRouter] }),
    ])
    const base = { kind: 'approve' as const, token: p.token, symbol: p.symbol, hook: p.hook, poolId: p.poolId, openTick: p.openTick, wei: '0', raw: '0', reason: '', deadline: now + DEADLINE_S, feeBps: 0 }
    if (toPermit2 < amount) {
      await this.send(base, p.token, encodeFunctionData({ abi: ABI.erc20, functionName: 'approve', args: [ADDR.permit2, amount] }), 0n)
    }
    if (viaPermit2[0] < amount || viaPermit2[1] < now + DEADLINE_S * 2) {
      const until = now + lim.timeExitMin * 60 + 86_400
      await this.send(base, ADDR.permit2, encodeFunctionData({ abi: ABI.permit2, functionName: 'approve', args: [p.token, ADDR.universalRouter, amount, until] }), 0n)
    }
  }

  /** The only addresses a transaction may go to. Anything else is refused before signing. */
  private allowedTarget(what: Omit<Inflight, 'hash' | 'signed' | 'nonce'>, to: Hex, value: bigint) {
    if (sameAddress(to, ADDR.universalRouter)) return what.kind !== 'approve' && (what.kind === 'buy' || value === 0n)
    if (value !== 0n || what.kind !== 'approve') return false
    return sameAddress(to, ADDR.permit2) || sameAddress(to, what.token)
  }

  private async send(what: Omit<Inflight, 'hash' | 'signed' | 'nonce'>, to: Hex, data: Hex, value: bigint): Promise<Fill | null> {
    if (this.state.inflight) throw new Error('Waiting for the last transaction to settle')
    if (!this.allowedTarget(what, to, value)) throw new Error('Refused: that transaction is not a swap or a swap approval')
    const account = this.keys.account
    if (!account) throw new Error('The trading wallet is locked')
    const c = this.chain.client
    // Gas estimation runs the exact transaction first. One that would revert stops here and costs nothing.
    const [gas, block, nonce, chainId] = await Promise.all([
      c.estimateGas({ account: account.address, to, data, value }),
      c.getBlock(),
      c.getTransactionCount({ address: account.address, blockTag: 'pending' }),
      c.getChainId(),
    ])
    if (chainId !== CHAIN_ID) throw new Error('The RPC is on the wrong chain')
    if (this.keys.account !== account) throw new Error('The trading wallet was locked')
    const base = block.baseFeePerGas ?? 0n
    const maxFeePerGas = base * 3n > MIN_FEE_PER_GAS ? base * 3n : MIN_FEE_PER_GAS
    const signed = await account.signTransaction({ type: 'eip1559', chainId: CHAIN_ID, to, data, value, nonce, gas: gas * 13n / 10n, maxFeePerGas, maxPriorityFeePerGas: 0n })
    const inflight: Inflight = { ...what, signed, nonce, hash: keccak256(signed) }
    this.state.inflight = inflight
    this.persist()
    try { await c.sendRawTransaction({ serializedTransaction: signed }) } catch (e) {
      // It may have reached the chain anyway. It stays in flight and recover() finds out.
      console.error('Broadcast unclear:', plain(e))
    }
    for (let i = 0; i < 45; i++) {
      const r = await this.receipt(inflight.hash)
      if (r) return this.settle(inflight, r)
      await new Promise(done => setTimeout(done, i < 10 ? 250 : 1000))
    }
    throw new Error('Sent, still waiting for the chain to confirm')
  }

  private async receipt(hash: Hex): Promise<TransactionReceipt | null> {
    try { return await this.chain.client.getTransactionReceipt({ hash }) } catch { return null }
  }

  /** Finishes a transaction left in flight by a slow network or a restart. Never signs a new one. */
  recover(): Promise<void> {
    return this.serial(async () => {
      const f = this.state.inflight
      if (!f) return
      const r = await this.receipt(f.hash)
      if (r) { await this.settle(f, r); return }
      const used = await this.chain.client.getTransactionCount({ address: this.keys.address as Hex, blockTag: 'latest' })
      const expired = Date.now() > f.deadline * 1000 + GRACE_MS
      if (used > f.nonce) {
        // The nonce was spent. Look for the receipt once more before letting it go.
        const late = await this.receipt(f.hash)
        if (late) { await this.settle(f, late); return }
        if (expired) this.drop(f, 'was replaced by another transaction')
        return
      }
      if (expired) { this.drop(f, 'expired without going through'); return }
      await this.chain.client.sendRawTransaction({ serializedTransaction: f.signed }).catch(() => undefined)
    })
  }

  private drop(f: Inflight, why: string) {
    this.state.inflight = null
    this.persist()
    if (f.kind !== 'approve') this.emit({ kind: 'note', token: f.token, symbol: f.symbol, text: `The ${f.kind} of ${f.symbol} ${why}. Check the wallet if a number looks wrong.` })
  }

  /** Books what the chain says happened, not what was expected. */
  private async settle(f: Inflight, r: TransactionReceipt): Promise<Fill | null> {
    const me = (this.keys.address || '').toLowerCase()
    const gasWei = r.gasUsed * r.effectiveGasPrice
    const position = this.state.positions.find(x => x.token === f.token)
    const head = { at: Date.now(), token: f.token, symbol: f.symbol, tx: f.hash, reason: f.reason }

    if (f.kind === 'approve' || r.status !== 'success') {
      if (position) position.costEth += eth(gasWei)
      else if (f.kind !== 'approve') this.log({ ...head, side: f.kind, tokens: 0, eth: 0, pnlEth: -eth(gasWei), reason: 'Transaction reverted' })
      this.state.inflight = null
      this.persist()
      if (r.status !== 'success') throw new Error(`The ${f.kind} reverted on chain. Only gas was spent`)
      return null
    }

    const moved = parseEventLogs({ abi: [EVENTS.transfer], logs: r.logs }).filter(l => sameAddress(l.address, f.token))
    const total = (side: 'from' | 'to') => moved.filter(l => l.args[side].toLowerCase() === me).reduce((a, l) => a + l.args.value, 0n)
    let fill: Fill
    if (f.kind === 'buy') {
      const raw = total('to') - total('from')
      const paid = BigInt(f.wei)
      this.state.positions.push({
        token: f.token, symbol: f.symbol, hook: f.hook, poolId: f.poolId, openTick: f.openTick,
        raw: raw.toString(), tokens: eth(raw), costEth: eth(paid + gasWei), valueEth: eth(paid), openedAt: Date.now(), failures: 0, retryAt: 0,
      })
      fill = { ...head, side: 'buy', tokens: eth(raw), eth: eth(paid), feeEth: eth(feePart(paid, f.feeBps)) }
    } else {
      // ETH received = balance change across the block, plus the gas the transaction paid.
      let got: bigint
      try {
        const at = (blockNumber: bigint) => this.chain.client.getBalance({ address: this.keys.address as Hex, blockNumber })
        const [after, before] = await Promise.all([at(r.blockNumber), at(r.blockNumber - 1n)])
        got = after - before + gasWei
      } catch (e) {
        // Some endpoints forget old balances. After a while, book the last known value rather than wait forever.
        if (Date.now() < f.deadline * 1000 + 5 * GRACE_MS) throw e
        got = parseEther((position?.valueEth ?? 0).toFixed(18))
      }
      const sold = total('from')
      const before = position ? BigInt(position.raw) : 0n
      const part = before > 0n ? Math.min(1, Number(sold) / Number(before)) : 1
      const cost = (position?.costEth ?? 0) * part
      if (position && before - sold > 0n) {
        position.raw = (before - sold).toString(); position.tokens = eth(before - sold); position.costEth -= cost
      } else this.state.positions = this.state.positions.filter(x => x !== position)
      fill = { ...head, side: 'sell', tokens: eth(sold), eth: eth(got), pnlEth: eth(got - gasWei) - cost, feeEth: eth(got) * f.feeBps / (10_000 - f.feeBps) }
    }
    this.log(fill)
    this.state.inflight = null
    this.persist()
    this.emit({ kind: f.kind === 'buy' ? 'bought' : 'sold', fill })
    return fill
  }

  private log(f: Fill) {
    this.state.fills.push(f)
    if (this.state.fills.length > 500) this.state.fills.splice(0, this.state.fills.length - 500)
  }
}
