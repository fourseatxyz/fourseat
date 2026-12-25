/** The dollar price of ETH, for display only. Every trade and every limit is in ETH. */
const SOURCES: [string, (body: unknown) => unknown][] = [
  ['https://api.coinbase.com/v2/prices/ETH-USD/spot', b => (b as { data?: { amount?: string } })?.data?.amount],
  ['https://api.kraken.com/0/public/Ticker?pair=ETHUSD', b => Object.values((b as { result?: Record<string, { c?: string[] }> })?.result ?? {})[0]?.c?.[0]],
]
const STALE_MS = 10 * 60_000

export class EthUsd {
  private usd = 0
  private at = 0

  /** 0 when there is no recent price, so the page shows ETH only. */
  get value() { return Date.now() - this.at < STALE_MS ? this.usd : 0 }

  async refresh() {
    for (const [url, read] of SOURCES) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(8_000), redirect: 'error' })
        const n = Number(read(await res.json()))
        if (res.ok && Number.isFinite(n) && n > 0) { this.usd = n; this.at = Date.now(); return }
      } catch { /* next source */ }
    }
  }
}
