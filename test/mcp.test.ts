import assert from 'node:assert/strict'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { after, test } from 'node:test'
import { Disk } from '../src/disk.ts'
import { handle, localApi, TOOLS, type Local } from '../src/mcp.ts'
import { allowedRequest, serve } from '../src/server.ts'
import type { Rpc } from '../src/rpc.ts'
import { Fourseat } from '../src/table.ts'
import { addr, cleanDirs, launch, tempDir } from './helpers.ts'

// No network in this test: quotes fail at once, so pretend fills use the curve.
const offline = { quote: async () => { throw new Error('offline') }, client: {} } as unknown as Rpc
const app = new Fourseat(new Disk(tempDir()), offline)
const server = serve(app, 0)
await once(server, 'listening')
const port = (server.address() as AddressInfo).port
const api = localApi(port)
after(() => { server.close(); server.closeAllConnections(); app.stop(); cleanDirs() })

for (const l of [
  launch({ token: addr(1) }),
  launch({ token: addr(4), symbol: 'BAD', creatorTaxBps: 900, sells: 0 }),
  launch({ token: addr(5), symbol: 'TWIN' }),
  launch({ token: addr(6), symbol: 'TWIN' }),
  launch({ token: addr(7), symbol: 'NEW', freshAt: 0 }),
]) app.radar.launches.set(l.token.toLowerCase(), l)

const rpc = (method: string, params?: object, via: Local = api) => handle({ jsonrpc: '2.0', id: 1, method, params }, via)
async function use(name: string, args: object = {}, via?: Local) {
  const { result } = (await rpc('tools/call', { name, arguments: args }, via))!
  return result.isError ? { error: result.content[0].text } : JSON.parse(result.content[0].text)
}

test('the MCP handshake answers requests and stays quiet on notifications', async () => {
  assert.equal((await rpc('initialize', { protocolVersion: '2025-06-18' }))!.result.protocolVersion, '2025-06-18')
  assert.equal((await rpc('initialize', { protocolVersion: '1999-01-01' }))!.result.protocolVersion, '2025-11-25')
  assert.equal(await handle({ jsonrpc: '2.0', method: 'notifications/initialized' }, api), undefined)
  assert.equal((await rpc('nope'))!.error.code, -32601)
  assert.equal((await rpc('tools/call', { name: 'buy' }))!.error.code, -32602)
  assert.equal((await rpc('ping'))!.result && true, true)
})

test('other AI apps can look and pause, and nothing else', async () => {
  const { tools } = (await rpc('tools/list'))!.result
  assert.deepEqual(tools.map((t: { name: string }) => t.name), ['latest_launches', 'check_token', 'read_debate', 'portfolio', 'pause_buying'])
  assert.deepEqual(TOOLS.filter(t => !t.annotations.readOnlyHint).map(t => t.name), ['pause_buying'])
  const asked: string[] = []
  const spy: Local = (path, body) => { asked.push(`${body ? 'POST' : 'GET'} ${path.split('?')[0]}${body ? ` ${JSON.stringify(body)}` : ''}`); return api(path, body) }
  // Extra arguments that try to unpause or turn on real money are simply not used.
  for (const t of tools) await use(t.name, t.name === 'check_token' ? { token: 'TEST' } : { paused: false, on: true }, spy)
  assert.deepEqual([...new Set(asked)].sort(), ['GET /api/check', 'GET /api/state', 'POST /api/pause {"paused":true}'])
  assert.equal(app.paused, true)
  assert.equal(app.real.on, false)
})

test('a token can be checked by address or symbol, and copies are never guessed', async () => {
  assert.equal((await use('check_token', { token: addr(1).toUpperCase().replace('0X', '0x') })).result, 'passed all 7 checks')
  assert.equal((await use('check_token', { token: '$bad' })).result, 'failed 2 of 7 checks')
  assert.equal((await use('check_token', { token: 'twin' })).tokens.length, 2)
  assert.equal((await use('check_token', { token: 'NEW' })).result, 'not checked yet')
  assert.equal((await use('check_token', { token: addr(99) })).result, 'unknown')
  assert.match((await use('check_token')).error, /address or a symbol/)
})

test('the debate can be filtered by token, oldest first, and limits are validated', async () => {
  const l = launch({ token: addr(4), symbol: 'BAD' })
  for (let i = 0; i < 3; i++) {
    const c = (app as unknown as { openCase: (l: object, r: number) => { lines: object[]; stamp: string } }).openCase(l, i + 1)
    c.lines.push({ at: Date.now() + i, seat: 'risk', from: 'code', text: `Veto ${i}` }); c.stamp = 'veto'
  }
  const out = await use('read_debate', { token: 'bad', limit: 2 })
  assert.deepEqual(out.messages.map((m: { text: string }) => m.text), ['Veto 1', 'Veto 2'])
  assert.equal(out.messages[0].agent, 'risk')
  assert.equal((await use('latest_launches', { limit: 2 })).launches.length, 2)
  for (const limit of [0, 1.5, 101, '5']) assert.match((await use('read_debate', { limit })).error, /whole number/)
  assert.match((await use('latest_launches', { limit: 41 })).error, /whole number from 1 to 40/)
})

test('keys, passphrases and the wallet address never reach the other AI', async () => {
  await app.createWallet('correct horse battery staple')
  app.configure({ provider: 'openrouter', apiKey: 'sk-test-secret-value' })
  await app.pretend.buy(launch({ token: addr(1) }), app.settings.pretend, 'Analyst and Risk agreed')
  let all = ''
  for (const t of TOOLS) if (t.name !== 'pause_buying') all += JSON.stringify(await use(t.name, t.name === 'check_token' ? { token: 'TEST' } : {}))
  assert.ok(all.includes('Analyst and Risk agreed'))
  assert.ok(!all.includes('sk-test-secret-value'))
  assert.ok(!all.toLowerCase().includes(app.keys.address.toLowerCase().slice(2)))
  const page = JSON.stringify(app.view())
  assert.ok(!page.includes('sk-test-secret-value'), 'the page never sees the API key either')
})

test('a stopped app gives a clear message, not a crash', async () => {
  assert.match((await use('portfolio', {}, localApi(1))).error, /not running on port 1/)
})

test('only this computer and this page can talk to the server', async () => {
  const ok = { host: 'localhost:4663', origin: 'http://localhost:4663', 'content-type': 'application/json' }
  assert.ok(allowedRequest({ method: 'POST', headers: ok }, 4663))
  assert.ok(!allowedRequest({ method: 'POST', headers: { ...ok, origin: 'https://elsewhere.example' } }, 4663))
  assert.ok(!allowedRequest({ method: 'POST', headers: { ...ok, origin: undefined } }, 4663))
  assert.ok(!allowedRequest({ method: 'POST', headers: { ...ok, 'content-type': 'text/plain' } }, 4663))
  assert.ok(!allowedRequest({ method: 'GET', headers: { host: 'elsewhere.example' } }, 4663))
  const base = `http://127.0.0.1:${port}`
  assert.equal((await fetch(`${base}/api/pause`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })).status, 403)
  for (const path of ['/../package.json', '/src/server.ts', '/data/wallet.json', '/fonts/../../data/wallet.json', '/assets/seats/x.webp', '/assets/mascots/x.svg', '/assets/mascots/../../src/server.ts']) {
    assert.notEqual((await fetch(base + path)).status, 200, path)
  }
  assert.equal((await fetch(`${base}/assets/mascots/risk.svg`)).headers.get('content-type'), 'image/svg+xml')
  const page = await fetch(`${base}/`)
  assert.equal(page.status, 200)
  assert.match(page.headers.get('content-security-policy') ?? '', /default-src 'none'/)
})
