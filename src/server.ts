import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Disk } from './disk.ts'
import { plain } from './rpc.ts'
import { Fourseat } from './table.ts'

export const DEFAULT_PORT = 4663
const root = fileURLToPath(new URL('..', import.meta.url))

const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8',
  woff2: 'font/woff2', webp: 'image/webp', jpg: 'image/jpeg', png: 'image/png', svg: 'image/svg+xml',
}
/** The only files the page can load. Nothing else under the app folder is reachable. */
const STATIC = /^\/(table\.css|table\.js|fonts\/[a-z0-9-]+\.woff2|assets\/seats\/(scout|analyst|risk|trader)\.(webp|jpg|png)|assets\/mascots\/(scout|analyst|risk|trader)\.svg)$/

/** Only this computer, and for changes only this app's own page. */
export function allowedRequest(req: Pick<IncomingMessage, 'headers' | 'method'>, port: number) {
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`]
  if (!hosts.includes(req.headers.host ?? '')) return false
  if (req.method === 'GET') return true
  return hosts.some(h => req.headers.origin === `http://${h}`) && (req.headers['content-type'] ?? '').startsWith('application/json')
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let text = ''
  for await (const chunk of req) {
    text += chunk
    if (text.length > 20_000) throw new Error('Request too large')
  }
  const v = JSON.parse(text || '{}')
  return v && typeof v === 'object' ? v : {}
}

/** `demo` serves made-up data: anything that would make, open or use a wallet is refused. */
export function serve(app: Fourseat, port: number, opts: { demo?: boolean } = {}) {
  const send = (res: ServerResponse, code: number, value: unknown) => {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(value))
  }
  const server = createServer(async (req, res) => {
    try {
      const actual = (server.address() as { port: number }).port
      res.setHeader('x-content-type-options', 'nosniff')
      res.setHeader('referrer-policy', 'no-referrer')
      res.setHeader('x-frame-options', 'DENY')
      res.setHeader('content-security-policy', "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'")
      if (!allowedRequest(req, actual)) return send(res, 403, { error: 'Forbidden' })
      const url = new URL(req.url ?? '/', 'http://localhost')
      const path = url.pathname

      if (req.method === 'GET') {
        if (path === '/api/state') return send(res, 200, app.view())
        if (path === '/api/check') return send(res, 200, { found: app.check(url.searchParams.get('token') ?? '') })
        if (path === '/api/stream') {
          res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' })
          const push = () => { res.write(`data: ${JSON.stringify(app.view())}\n\n`) }
          push()
          const off = app.onChange(push)
          const beat = setInterval(push, 15_000)
          req.on('close', () => { off(); clearInterval(beat) })
          return
        }
        const file = path === '/' ? 'index.html' : STATIC.test(path) ? path.slice(1) : ''
        if (!file || !existsSync(`${root}web/${file}`)) return send(res, 404, { error: 'Not found' })
        res.writeHead(200, { 'content-type': TYPES[file.split('.').pop()!] ?? 'application/octet-stream', 'cache-control': file.endsWith('.woff2') ? 'max-age=604800' : 'no-cache' })
        return res.end(await readFile(`${root}web/${file}`))
      }

      if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' })
      const body = await readJson(req)
      const passphrase = body.passphrase ?? ''
      if (typeof passphrase !== 'string' || passphrase.length > 500) return send(res, 400, { error: 'Invalid passphrase' })
      if (opts.demo && (path.startsWith('/api/wallet/') || path === '/api/real')) return send(res, 400, { error: 'The demo has no wallet. Run npm start to trade.' })
      switch (path) {
        case '/api/pause': app.setPaused(body.paused !== false); break
        case '/api/sell-all': await app.sellAll(); break
        case '/api/reset-pretend': app.resetPretend(); break
        case '/api/settings': app.configure(body); break
        case '/api/forget-key': app.forgetKey(); break
        case '/api/wallet/create': await app.createWallet(passphrase); break
        case '/api/wallet/unlock': await app.unlockWallet(passphrase); break
        case '/api/wallet/lock': app.lockWallet(); break
        case '/api/wallet/export': return send(res, 200, { key: await app.exportKey(passphrase) })
        case '/api/real': await app.setReal(body.on === true, passphrase); break
        default: return send(res, 404, { error: 'Not found' })
      }
      send(res, 200, { ok: true })
    } catch (e) {
      if (!res.headersSent) send(res, 400, { error: e instanceof SyntaxError ? 'Invalid JSON' : plain(e) })
      else res.end()
    }
  })
  server.listen(port, '127.0.0.1')
  return server
}

if (import.meta.main) {
  const port = Number(process.env.PORT) || DEFAULT_PORT
  const app = new Fourseat(new Disk(process.env.FOURSEAT_DATA_DIR || `${root}data`))
  const server = serve(app, port)
  server.on('listening', () => {
    console.log(`\n  Fourseat is at the table: http://localhost:${port}`)
    console.log(`  ${app.real.on ? 'Real trading is on. Unlock the wallet in the app to continue.' : 'Pretend money.'} Press Ctrl+C to stop.\n`)
    app.start()
  })
  server.on('error', e => {
    console.error((e as NodeJS.ErrnoException).code === 'EADDRINUSE' ? `Port ${port} is in use. Try PORT=4700 npm start` : e)
    process.exit(1)
  })
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => { app.stop(); app.save(); process.exit(0) })
}
