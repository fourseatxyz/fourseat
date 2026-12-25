export type Hex = `0x${string}`

/** The four seats at the table. */
export type Seat = 'scout' | 'analyst' | 'risk' | 'trader'

/** What a seat would do with a token. */
export type Lean = 'buy' | 'pass'

/** The stamp on a case file once the table is done with it. */
export type Stamp = 'veto' | 'buy' | 'pass' | 'out'

/** One spoken line inside a case file. */
export interface Line {
  at: number
  seat: Seat
  text: string
  lean?: Lean
  /** How sure the seat is, 0 to 100. */
  sure?: number
  /** Where the words came from: a model, the built-in rules, or plain code. */
  from: 'model' | 'rules' | 'code'
  tx?: string
}

/** Everything the table said about one token in one sitting. */
export interface CaseFile {
  id: number
  token: Hex
  symbol: string
  name: string
  opened: number
  /** 1 for the first look, 2 or 3 for a second or third look after holders doubled. */
  round: number
  lines: Line[]
  stamp: Stamp | null
  /** Set once a bought position is closed. */
  exit?: { at: number; pct: number; eth: number; reason: string; real: boolean }
  real: boolean
}

/** A message for the whole table, not about one token. */
export interface Notice { at: number; text: string }

/** A Pons v3 launch priced in ETH, with what we learned from its pool and its transfers. */
export interface Launch {
  token: Hex
  deployer: Hex
  hook: Hex
  poolId: Hex
  name: string
  symbol: string
  block: number
  launchedAt: number
  openTick: number
  tick: number
  liquidity: number
  hookFeeBps: number
  creatorTaxBps: number
  /** Launches by the same creator in the past week, including this one. -1 while that history is still loading. */
  creatorLaunches: number
  buys: number
  sells: number
  holders: number
  creatorShare: number
  topHolderShare: number
  topTenShare: number
  earlyShare: number
  /** When pool and holder numbers were last read. 0 means never. */
  freshAt: number
}

export interface Position {
  token: Hex
  symbol: string
  hook: Hex
  poolId: Hex
  openTick: number
  /** Whole tokens held. */
  tokens: number
  /** ETH paid, fees and gas included. */
  costEth: number
  /** What the position would sell for now, after every fee. */
  valueEth: number
  openedAt: number
}

export interface Fill {
  at: number
  side: 'buy' | 'sell'
  token: Hex
  symbol: string
  tokens: number
  eth: number
  /** Profit or loss on a sell, or the gas lost on a failed transaction. */
  pnlEth?: number
  /** The Fourseat fee inside the amounts above. */
  feeEth?: number
  tx?: string
  reason: string
}

export interface Limits {
  tradeEth: number
  maxPositions: number
  dailyLossEth: number
  takeProfitPct: number
  stopLossPct: number
  timeExitMin: number
  maxImpactPct: number
  slippagePct: number
}

/** Either book the table trades from. Both enforce limits in code. */
export interface Book {
  holding(): Set<string>
  /** The reason a buy cannot happen now, or ''. */
  refuse(l: Launch, lim: Limits): string
  buy(l: Launch, lim: Limits, reason: string): Promise<Fill | null>
}

export type ProviderId = 'none' | 'openrouter' | 'phala' | 'local'

export interface Settings {
  provider: ProviderId
  model: string
  baseUrl: string
  apiKey: string
  callsPerDay: number
  pretend: Limits
  real: Limits
}
