import type { Disk } from './disk.ts'
import { EthUsd } from './ethusd.ts'
import { nextTier } from './fees.ts'
import { GATE_LIMITS, runGates } from './gates.ts'
import { Keystore, MIN_PASSPHRASE } from './keystore.ts'
import { LauncherIndex } from './launchers.ts'
import { ModelClient } from './models.ts'
import { marketCapEth, multipleSinceOpen } from './pricing.ts'
import { PretendBook, START_ETH, type PretendState } from './pretend.ts'
import { Radar } from './radar.ts'
import { GAS_RESERVE_WEI, MAX_EXIT_SLIPPAGE, RealBook, type RealEvent } from './real.ts'
import { plain, Rpc } from './rpc.ts'
import { MAX_AGE_MS, MIN_AGE_MS, MIN_HOLDERS, SEATS, Sitting, SURE_TO_BUY } from './seats.ts'
import { applySettings, LIMIT_RANGE, loadSettings, PROVIDERS, REAL_CAPS, realLimits } from './settings.ts'
import type { Book, CaseFile, Fill, Launch, Line, Notice, Settings, Stamp } from './types.ts'

/** Account value over the last day, one point every five minutes: [time, ETH]. */
type Curve = [number, number][]
interface Saved { cases: CaseFile[]; notices: Notice[]; pretend: PretendState; paused: boolean; curve: { pretend: Curve; real: Curve }; nextId: number }

const KEEP_CASES = 150
const KEEP_NOTICES = 40

/** The whole app: the radar, the four seats, both books and everything the page shows. */
export class Fourseat {
  settings: Settings
  cases: CaseFile[]
  notices: Notice[]
  paused: boolean
  curve: { pretend: Curve; real: Curve }
  readonly model = new ModelClient()
  readonly ethUsd = new EthUsd()
  readonly rpc: Rpc
  readonly keys: Keystore
  readonly pretend: PretendBook
  readonly real: RealBook
  readonly index: LauncherIndex
  readonly radar: Radar
  readonly sitting: Sitting
  realProblem = ''
  private disk: Disk
  private nextId: number
  private listeners = new Set<() => void>()
  private flush: NodeJS.Timeout | undefined
  private chainChecked = false
  private running = true

  constructor(disk: Disk, rpc = new Rpc()) {
    this.disk = disk
    this.rpc = rpc
    // Saved as config.json. A copy from before the rename still loads.
    this.settings = loadSettings(disk.load('config.json') ?? disk.load('settings.json'))
    const saved = disk.load<Saved>('table.json')
    this.cases = saved?.cases ?? []
    this.notices = saved?.notices ?? []
    this.paused = saved?.paused ?? false
    this.curve = saved?.curve ?? { pretend: [], real: [] }
    this.nextId = saved?.nextId ?? 1
    // A sitting cut short by a restart never reached a decision. Close its file honestly.
    for (const c of this.cases) if (!c.stamp) { c.lines.push({ at: Date.now(), seat: 'trader', from: 'code', text: 'Fourseat stopped before a decision. No trade was made.' }); c.stamp = 'pass' }
    this.pretend = new PretendBook(rpc, saved?.pretend)
    this.keys = new Keystore(disk)
    this.real = new RealBook(rpc, this.keys, disk, e => this.onReal(e))
    this.index = new LauncherIndex(disk)
    this.radar = new Radar(rpc, this.index)
    this.sitting = new Sitting({
      settings: () => this.effective(), model: this.model,
      book: () => this.book(), real: () => this.real.on, limits: () => this.real.on ? realLimits(this.settings) : this.settings.pretend,
      paused: () => this.paused, ownToken: this.real.fees.token,
      open: (l, round) => this.openCase(l, round), speak: (c, line) => this.speak(c, line), stamp: (c, s) => this.stamp(c, s),
      changed: () => this.changed(),
    })
  }

  book(): Book { return this.real.on ? this.real : this.pretend }

  /** A key from the environment is used in memory only and never written to disk. */
  effective(): Settings {
    const env = PROVIDERS[this.settings.provider].envKey
    return { ...this.settings, apiKey: this.settings.apiKey || (env ? process.env[env] ?? '' : '') }
  }

  onChange(fn: () => void) { this.listeners.add(fn); return () => { this.listeners.delete(fn) } }

  changed() {
    this.flush ??= setTimeout(() => {
      this.flush = undefined
      this.save()
      for (const fn of this.listeners) fn()
    }, 150)
  }

  save() {
    this.disk.save('table.json', { cases: this.cases, notices: this.notices, pretend: this.pretend.state, paused: this.paused, curve: this.curve, nextId: this.nextId } satisfies Saved)
  }

  // ── case files ──────────────────────────────────────────────

  private openCase(l: Launch, round: number): CaseFile {
    const c: CaseFile = { id: this.nextId++, token: l.token, symbol: l.symbol, name: l.name, opened: Date.now(), round, lines: [], stamp: null, real: this.real.on }
    this.cases.push(c)
    if (this.cases.length > KEEP_CASES) this.cases.splice(0, this.cases.length - KEEP_CASES)
    this.changed()
    return c
  }

  private speak(c: CaseFile, line: Omit<Line, 'at'>) { c.lines.push({ ...line, at: Date.now() }); this.changed() }
  private stamp(c: CaseFile, s: Stamp) { c.stamp = s; this.changed() }
  notice(text: string) {
    this.notices.push({ at: Date.now(), text })
    if (this.notices.length > KEEP_NOTICES) this.notices.splice(0, this.notices.length - KEEP_NOTICES)
    this.changed()
  }

  private latestCase(token: string, test: (c: CaseFile) => boolean = () => true) {
    for (let i = this.cases.length - 1; i >= 0; i--) if (this.cases[i].token === token && test(this.cases[i])) return this.cases[i]
    return undefined
  }

  /** Puts an exit on the case file of the buy it closes. */
  private exitCase(fill: Fill, real: boolean, costEth: number) {
    const pct = costEth > 0 ? ((fill.pnlEth ?? 0) / costEth) * 100 : 0
    let c = this.latestCase(fill.token, x => x.stamp === 'buy' && !x.exit)
    if (!c) {
      c = { id: this.nextId++, token: fill.token, symbol: fill.symbol, name: fill.symbol, opened: fill.at, round: 1, lines: [], stamp: null, real }
      this.cases.push(c)
    }
    const sign = (n: number) => `${n >= 0 ? '+' : ''}${n.toFixed(real ? 5 : 4)}`
    this.speak(c, { seat: 'trader', from: 'code', tx: fill.tx, text: `Sold ${fill.symbol} for ${fill.eth.toFixed(real ? 5 : 4)} ${real ? 'real' : 'pretend'} ETH, ${sign(fill.pnlEth ?? 0)} ETH${real ? ' after gas and fees' : ''}. ${fill.reason}.` })
    c.exit = { at: fill.at, pct, eth: fill.pnlEth ?? 0, reason: fill.reason, real }
    c.stamp = 'out'
    this.changed()
  }

  private onReal(e: RealEvent) {
    if (e.kind === 'note') {
      const c = e.token ? this.latestCase(e.token) : undefined
      if (c) this.speak(c, { seat: 'trader', from: 'code', text: e.text })
      this.notice(e.text)
      return
    }
    const f = e.fill, lim = realLimits(this.settings)
    if (e.kind === 'bought') {
      const c = this.latestCase(f.token, x => !x.exit) ?? this.openCase({ token: f.token, symbol: f.symbol, name: f.symbol } as Launch, 1)
      const fee = f.feeEth ? `, of which ${(f.feeEth / f.eth * 100).toFixed(2)}% was the Fourseat fee` : ''
      this.speak(c, { seat: 'trader', from: 'code', tx: f.tx, text: `Bought ${Math.round(f.tokens).toLocaleString('en-US')} ${f.symbol} for ${f.eth} real ETH${fee}. Out at +${lim.takeProfitPct}%, -${lim.stopLossPct}% or after ${lim.timeExitMin} min.` })
      this.stamp(c, 'buy')
    } else {
      const cost = f.eth - (f.pnlEth ?? 0)
      this.exitCase(f, true, cost > 0 ? cost : 0)
    }
  }

  // ── loops ───────────────────────────────────────────────────

  start() {
    this.pretend.rollDay()
    void this.every(5_000, () => this.syncRadar())
    void this.every(3_000, () => this.discuss())
    void this.every(4_000, () => this.guardReal())
    void this.every(60_000, () => this.ethUsd.refresh())
    void this.readLaunchers()
  }

  stop() {
    this.running = false
    this.sitting.interrupt()
    if (this.flush) { clearTimeout(this.flush); this.flush = undefined }
  }

  private async every(ms: number, job: () => Promise<void>) {
    while (this.running) {
      try { await job() } catch (e) { console.error(plain(e)) }
      await new Promise(done => setTimeout(done, ms))
    }
  }

  private async readLaunchers() {
    while (this.running) {
      let more = false
      try {
        // The radar goes first. The week of creator history fills in once it has caught up.
        if (this.radar.caughtUp) more = await this.index.step(this.rpc, this.radar.head)
      } catch (e) { this.index.problem = plain(e) }
      this.changed()
      await new Promise(done => setTimeout(done, more ? 250 : 10_000))
    }
  }

  private async syncRadar() {
    try {
      if (!this.chainChecked) { await this.rpc.verifyChain(); this.chainChecked = true }
      await this.radar.sync([...this.pretend.state.positions, ...this.real.state.positions])
      this.radar.problem = ''
      await this.pretend.mark(t => this.radar.get(t))
      this.pretend.rollDay()
      this.plot(this.curve.pretend, this.pretend.equity())
      // Exits keep working while the table is paused. Pause only stops new buys.
      for (const x of this.pretend.exits(this.settings.pretend)) this.closePretend(x.token, x.reason)
    } catch (e) {
      this.radar.problem = plain(e)
      throw e
    } finally { this.changed() }
  }

  /** Real positions have their own loop, so a slow launch feed can never hold up an exit. */
  private async guardReal() {
    if (!this.keys.address || !this.chainChecked) return
    try {
      if (this.real.state.inflight) await this.real.recover()
      await this.real.mark()
      this.plot(this.curve.real, this.real.equity())
      this.realProblem = ''
    } catch (e) { this.realProblem = plain(e); this.changed(); return }
    this.changed()
    if (!this.keys.unlocked) return
    const lim = realLimits(this.settings)
    for (const x of this.real.exits(lim)) {
      try { await this.real.sell(x.token, x.reason, lim) } catch (e) { console.error('Exit:', plain(e)) }
    }
  }

  private plot(curve: Curve, value: number, now = Date.now()) {
    if (now - (curve.at(-1)?.[0] ?? 0) < 5 * 60_000) return
    curve.push([now, +value.toFixed(6)])
    while (curve.length && curve[0][0] < now - 24 * 3600_000) curve.shift()
  }

  private closePretend(token: string, reason: string) {
    const p = this.pretend.state.positions.find(x => x.token === token)
    const fill = this.pretend.sell(token, reason)
    this.exitCase(fill, false, p?.costEth ?? 0)
  }

  private async discuss() {
    if (this.paused || this.radar.problem || !this.radar.caughtUp || Date.now() - this.radar.lastSync > 60_000) return
    if (this.real.on && !this.keys.unlocked) return
    // No sitting until the week of creator history is in, so no case is closed for a reason that is only a loading state.
    if (!this.index.ready(this.radar.head)) return
    this.radar.recount()
    const next = this.sitting.pick(this.radar.list())
    if (next) await this.sitting.sit(next)
  }

  // ── actions from the page ──────────────────────────────────

  setPaused(paused: boolean) {
    this.paused = paused
    if (paused) this.sitting.interrupt()
    this.notice(paused ? 'Paused. No new buys. Open positions keep their exits.' : 'Resumed. The table is watching Pons again.')
  }

  async sellAll() {
    this.setPaused(true)
    for (const token of this.pretend.holding()) this.closePretend(token, 'You pressed sell all')
    const stuck: string[] = []
    const lim = realLimits(this.settings)
    for (const p of [...this.real.state.positions]) {
      try { await this.real.sell(p.token, 'You pressed sell all', lim) } catch (e) { stuck.push(`${p.symbol}: ${plain(e)}`) }
    }
    if (stuck.length) throw new Error(`Still holding. ${stuck.join('. ')}`)
  }

  resetPretend() {
    this.pretend.state = PretendBook.fresh()
    this.pretend.rollDay()
    this.curve.pretend = []
    this.notice(`Pretend money reset to ${START_ETH} ETH.`)
  }

  configure(input: unknown) {
    this.settings = applySettings(this.settings, input)
    this.disk.save('config.json', this.settings)
    this.changed()
  }

  forgetKey() {
    this.settings = { ...this.settings, apiKey: '' }
    this.disk.save('config.json', this.settings)
    this.changed()
  }

  async createWallet(passphrase: string) { await this.keys.create(passphrase); this.notice('A new trading wallet was made on this computer. Back up the passphrase.') }
  async unlockWallet(passphrase: string) { await this.keys.unlock(passphrase); this.changed() }
  lockWallet() { this.keys.lock(); this.changed() }
  exportKey(passphrase: string) { return this.keys.exportKey(passphrase) }

  /** Turning real trading on always takes the passphrase. Turning it off never does. */
  async setReal(on: boolean, passphrase: string) {
    if (on) {
      if (!this.keys.exists) throw new Error('Make a trading wallet first')
      await this.keys.unlock(passphrase)
      await this.real.mark()
    }
    this.sitting.interrupt()
    this.real.setOn(on)
    const lim = realLimits(this.settings), fee = this.real.rate.bps
    this.notice(on
      ? `Real trading is on. At most ${lim.tradeEth} ETH per trade, ${lim.maxPositions} positions and ${lim.dailyLossEth} ETH daily loss.${fee ? ` The Fourseat fee is ${fee / 100}% of each buy and each sell.` : ''}`
      : 'Real trading is off. New buys use pretend money. Real positions keep their exit rules while the wallet is unlocked.')
  }

  /** The seven gates for a tracked launch, by address or symbol. Symbols can be copied, so several may match. */
  check(query: string) {
    const q = query.trim().replace(/^\$/, '').toLowerCase()
    return this.radar.list().filter(l => l.token.toLowerCase() === q || l.symbol.toLowerCase() === q).slice(0, 10)
      .map(l => ({ token: l.token, name: l.name, symbol: l.symbol, launchedAt: l.launchedAt, freshAt: l.freshAt, gates: l.freshAt ? runGates(l) : [] }))
  }

  // ── what the page sees ─────────────────────────────────────

  /** Everything the page needs. Never the API key, never the passphrase, never the private key. */
  view() {
    const eff = this.effective()
    const { apiKey: _hidden, ...settings } = eff
    const r = this.real, rate = r.rate, now = Date.now()
    const head = this.radar.head
    return {
      now, paused: this.paused, speaking: this.sitting.speaking, modelProblem: this.sitting.modelProblem,
      model: { ready: this.model.usable(eff), label: PROVIDERS[eff.provider].label, callsLeft: this.model.left(this.settings), tokensToday: this.model.tokensToday },
      settings: { ...settings, hasKey: !!eff.apiKey, keyFromEnv: !this.settings.apiKey && !!eff.apiKey },
      providers: PROVIDERS, caps: REAL_CAPS, ranges: LIMIT_RANGE, gateLimits: GATE_LIMITS, seats: SEATS,
      rules: { minHolders: MIN_HOLDERS, minAgeMin: MIN_AGE_MS / 60_000, maxAgeMin: MAX_AGE_MS / 60_000, sureToBuy: SURE_TO_BUY, maxExitSlippage: MAX_EXIT_SLIPPAGE, minPassphrase: MIN_PASSPHRASE },
      ethUsd: this.ethUsd.value,
      radar: {
        head: Number(head), lastSync: this.radar.lastSync, problem: this.radar.problem, progress: this.radar.progress, caughtUp: this.radar.caughtUp,
        launcherCoverage: head ? this.index.coverage(head) : 0, launcherReady: head ? this.index.ready(head) : false, launcherProblem: this.index.problem,
      },
      launches: this.radar.list().slice(0, 50).map(l => {
        const fresh = l.freshAt > 0, gates = fresh ? runGates(l) : []
        return {
          token: l.token, name: l.name, symbol: l.symbol, launchedAt: l.launchedAt, holders: l.holders, buys: l.buys, sells: l.sells,
          multiple: multipleSinceOpen(l.tick, l.openTick), mcapEth: marketCapEth(l.tick), fresh, freshAt: l.freshAt,
          creatorTaxBps: l.creatorTaxBps, failed: gates.filter(g => !g.pass).map(g => g.text), passed: gates.filter(g => g.pass).length,
        }
      }),
      cases: this.cases.slice(-60),
      notices: this.notices.slice(-12),
      pretend: {
        equity: this.pretend.equity(), cash: this.pretend.state.cash, start: START_ETH, dayPnl: this.pretend.dayPnl(),
        positions: this.pretend.state.positions, fills: this.pretend.state.fills.slice(-60), curve: this.curve.pretend, limits: this.settings.pretend,
      },
      real: {
        exists: this.keys.exists, address: this.keys.address, unlocked: this.keys.unlocked, on: r.on, problem: this.realProblem,
        inflight: r.state.inflight ? { kind: r.state.inflight.kind, hash: r.state.inflight.hash, symbol: r.state.inflight.symbol } : null,
        cash: Number(r.balanceWei) / 1e18, equity: r.equity(), dayPnl: r.dayPnl(), gasReserve: Number(GAS_RESERVE_WEI) / 1e18,
        positions: r.state.positions.map(({ token, symbol, tokens, costEth, valueEth, openedAt, failures }) => ({ token, symbol, tokens, costEth, valueEth, openedAt, failures })),
        fills: r.state.fills.slice(-60), curve: this.curve.real, limits: realLimits(this.settings),
        fee: {
          charging: !!r.fees.recipient, fullBps: r.fees.bps, bps: rate.bps, off: rate.off, token: r.fees.token, held: r.fourseatHeld,
          tiers: r.fees.tiers, next: nextTier(r.fees, r.fourseatHeld) ?? null,
        },
      },
    }
  }
}

export type TableView = ReturnType<Fourseat['view']>
