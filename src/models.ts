import type { Lean, Settings } from './types.ts'

export interface View { say: string; lean: Lean; sure: number }

/**
 * Reads a seat's answer out of a model reply. Anything that is not exactly the expected
 * JSON shape is refused, and a refused answer can never lead to a buy.
 */
export function readView(reply: string): View {
  const body = reply.replace(/<think>[\s\S]*?<\/think>/gi, '')
  const open = body.indexOf('{'), close = body.lastIndexOf('}')
  if (open < 0 || close <= open) throw new Error('The model did not answer in JSON')
  let o: Record<string, unknown>
  try { o = JSON.parse(body.slice(open, close + 1)) } catch { throw new Error('The model answered with broken JSON') }
  if (typeof o.say !== 'string' || !o.say.trim()) throw new Error('The model said nothing')
  if (o.lean !== 'buy' && o.lean !== 'pass') throw new Error('The model gave no buy or pass')
  const sure = Number(o.sure)
  return {
    say: o.say.replace(/\s*[\u2014\u2013]\s*/g, ', ').replace(/\s+/g, ' ').trim().slice(0, 500),
    lean: o.lean,
    sure: Number.isFinite(sure) ? Math.round(Math.min(100, Math.max(0, sure))) : 0,
  }
}

/** Talks to any OpenAI-compatible chat endpoint, with a daily cap on calls. */
export class ModelClient {
  callsToday = 0
  tokensToday = 0
  private day = ''

  usable(s: Settings) {
    return s.provider !== 'none' && !!s.model && !!s.baseUrl && (s.provider === 'local' || !!s.apiKey)
  }

  private rollDay() {
    const today = new Date().toISOString().slice(0, 10)
    if (today !== this.day) { this.day = today; this.callsToday = 0; this.tokensToday = 0 }
  }

  left(s: Settings) { this.rollDay(); return Math.max(0, s.callsPerDay - this.callsToday) }

  async ask(s: Settings, system: string, user: string, signal?: AbortSignal): Promise<View> {
    if (!this.left(s)) throw new Error('The daily model call limit is used up')
    this.callsToday++
    const timeout = AbortSignal.timeout(60_000)
    const res = await fetch(`${s.baseUrl}/chat/completions`, {
      method: 'POST',
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { 'content-type': 'application/json', ...(s.apiKey ? { authorization: `Bearer ${s.apiKey}` } : {}) },
      body: JSON.stringify({
        model: s.model, temperature: 0.3, max_tokens: 1500,
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      }),
    })
    if (!res.ok) throw new Error(`The model endpoint answered HTTP ${res.status}`)
    const data = await res.json() as { choices?: { message?: { content?: string } }[]; usage?: { total_tokens?: number } }
    this.tokensToday += data.usage?.total_tokens ?? 0
    return readView(data.choices?.[0]?.message?.content ?? '')
  }
}
