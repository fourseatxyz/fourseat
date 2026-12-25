import type { Limits, ProviderId, Settings } from './types.ts'

export interface Provider { label: string; blurb: string; baseUrl: string; model: string; needsKey: boolean; editableUrl: boolean; envKey?: string }

export const PROVIDERS: Record<ProviderId, Provider> = {
  none: { label: 'Built-in rules', blurb: 'Free. Simple, and nothing leaves your computer.', baseUrl: '', model: '', needsKey: false, editableUrl: false },
  openrouter: { label: 'OpenRouter', blurb: 'Many models, paid with your own key.', baseUrl: 'https://openrouter.ai/api/v1', model: 'deepseek/deepseek-v4.1-flash', needsKey: true, editableUrl: false, envKey: 'OPENROUTER_API_KEY' },
  phala: { label: 'Phala', blurb: 'Private models on secure hardware. Receipts are not verified.', baseUrl: 'https://inference.phala.com/v1', model: 'deepseek/deepseek-flash-latest', needsKey: true, editableUrl: false, envKey: 'PHALA_AI_API_KEY' },
  local: { label: 'On your computer', blurb: 'Ollama, LM Studio or anything compatible.', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen3:8b', needsKey: false, editableUrl: true },
}

/** Pretend money. */
export const PRETEND_LIMITS: Limits = {
  tradeEth: 0.02, maxPositions: 3, dailyLossEth: 0.05,
  takeProfitPct: 80, stopLossPct: 25, timeExitMin: 60, maxImpactPct: 5, slippagePct: 5,
}

/** Real money starts small. */
export const REAL_LIMITS: Limits = { ...PRETEND_LIMITS, tradeEth: 0.003, maxPositions: 2, dailyLossEth: 0.005 }

/** Real money can never go above these, whatever is saved in settings. */
export const REAL_CAPS = { tradeEth: 0.05, maxPositions: 5, dailyLossEth: 0.1 } as const

/** The allowed range of every limit. */
export const LIMIT_RANGE: Record<keyof Limits, [number, number]> = {
  tradeEth: [0.001, 0.5], maxPositions: [1, 10], dailyLossEth: [0.001, 1],
  takeProfitPct: [5, 1000], stopLossPct: [5, 90], timeExitMin: [1, 1440], maxImpactPct: [0.5, 20], slippagePct: [1, 20],
}

export const freshSettings = (): Settings => ({
  provider: 'none', model: '', baseUrl: '', apiKey: '', callsPerDay: 300,
  pretend: { ...PRETEND_LIMITS }, real: { ...REAL_LIMITS },
})

/** Applies untrusted input over current settings. Anything unknown or out of range is dropped or clamped. */
export function applySettings(current: Settings, input: unknown): Settings {
  const next: Settings = { ...current, pretend: { ...current.pretend }, real: { ...current.real } }
  if (!input || typeof input !== 'object') return next
  const i = input as Record<string, unknown>

  if (typeof i.provider === 'string' && Object.hasOwn(PROVIDERS, i.provider) && i.provider !== current.provider) {
    // A key belongs to the service it was made for. Switching services always forgets it.
    const p = PROVIDERS[i.provider as ProviderId]
    Object.assign(next, { provider: i.provider, apiKey: '', model: p.model, baseUrl: p.baseUrl })
  }
  const p = PROVIDERS[next.provider]
  if (typeof i.model === 'string' && i.model.trim()) next.model = i.model.trim().slice(0, 120)
  if (typeof i.apiKey === 'string' && i.apiKey.trim() && next.provider !== 'none') next.apiKey = i.apiKey.trim().slice(0, 400)
  if (p.editableUrl && typeof i.baseUrl === 'string' && URL.canParse(i.baseUrl)) {
    const u = new URL(i.baseUrl)
    if ((u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password) next.baseUrl = u.href.replace(/\/+$/, '')
  }
  if (typeof i.callsPerDay === 'number' && Number.isFinite(i.callsPerDay)) next.callsPerDay = Math.round(Math.min(5000, Math.max(0, i.callsPerDay)))
  clampInto(next.pretend, i.pretend, {})
  clampInto(next.real, i.real, REAL_CAPS)
  return next
}

/** Loads saved settings, so an old or edited file can never lift a cap. An older 'private' choice becomes Phala. */
export function loadSettings(saved: unknown) {
  const s = saved && typeof saved === 'object' ? { ...(saved as Record<string, unknown>) } : saved
  if (s && typeof s === 'object' && (s as Record<string, unknown>).provider === 'private') Object.assign(s, { provider: 'phala', baseUrl: PROVIDERS.phala.baseUrl })
  return applySettings(freshSettings(), s)
}

function clampInto(into: Limits, from: unknown, caps: Partial<Limits>) {
  if (!from || typeof from !== 'object') return
  for (const key of Object.keys(LIMIT_RANGE) as (keyof Limits)[]) {
    const v = (from as Record<string, unknown>)[key]
    if (typeof v !== 'number' || !Number.isFinite(v)) continue
    const [lo, hi] = LIMIT_RANGE[key]
    const n = Math.min(caps[key] ?? hi, Math.max(lo, v))
    into[key] = key === 'maxPositions' || key === 'timeExitMin' ? Math.round(n) : n
  }
}

/** Real limits, with the caps applied once more at the moment of use. */
export function realLimits(s: Settings): Limits {
  return {
    ...s.real,
    tradeEth: Math.min(s.real.tradeEth, REAL_CAPS.tradeEth),
    maxPositions: Math.min(s.real.maxPositions, REAL_CAPS.maxPositions),
    dailyLossEth: Math.min(s.real.dailyLossEth, REAL_CAPS.dailyLossEth),
  }
}
