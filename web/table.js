// Fourseat page. Plain DOM, no framework. Every string from the chain goes in as text, never as markup.
const $ = id => document.getElementById(id)
const SVGNS = 'http://www.w3.org/2000/svg'
const EXPLORER = 'https://robinhoodchain.blockscout.com'
const SEAT_ORDER = ['scout', 'analyst', 'risk', 'trader']

let S = null
let bookShown = null
let limitsTab = 'pretend'

function h(tag, opts = {}, ...kids) {
  const e = document.createElement(tag)
  if (typeof opts === 'string') opts = { class: opts }
  for (const [k, v] of Object.entries(opts)) {
    if (v === undefined || v === null || v === false) continue
    if (k === 'class') e.className = v
    else if (k === 'text') e.textContent = v
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v)
    else e.setAttribute(k, v === true ? '' : v)
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false && kid !== '') e.append(kid)
  return e
}
function s(tag, attrs = {}, ...kids) {
  const e = document.createElementNS(SVGNS, tag)
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) e.setAttribute(k, v)
  for (const kid of kids.flat()) if (kid) e.append(kid)
  return e
}

// ── formatting ────────────────────────────────────────────────
const fix = (n, d = 4) => Number(n || 0).toFixed(d)
const eth = (n, d = 4) => `${fix(n, d)} ETH`
const signed = (n, d = 4) => `${n >= 0 ? '+' : '-'}${Math.abs(n).toFixed(d)}`
const usd = n => S?.ethUsd ? `$${(n * S.ethUsd).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : ''
const span = ms => {
  const m = Math.max(0, Math.round(ms / 60_000))
  if (m < 1) return `${Math.max(0, Math.round(ms / 1000))}s`
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`
}
const clock = t => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
const tone = n => n > 0.0000001 ? 'up' : n < -0.0000001 ? 'down' : ''

async function post(path, body = {}) {
  const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
  return data
}

// ── mascots ───────────────────────────────────────────────────
// The four mascots are fetched once and inlined, so their eyes can blink with CSS. Each copy gets its own rhythm.
const MASCOT = {}
async function loadMascots() {
  await Promise.all(SEAT_ORDER.map(async seat => {
    try {
      const text = await fetch(`/assets/mascots/${seat}.svg`).then(r => r.ok ? r.text() : '')
      const svg = new DOMParser().parseFromString(text.replace(/<style>[\s\S]*?<\/style>/, ''), 'image/svg+xml').documentElement
      if (svg?.nodeName === 'svg') MASCOT[seat] = svg
    } catch { /* the coloured dot stands in */ }
  }))
}
function mascot(seat, { mood = '', face = false } = {}) {
  const base = MASCOT[seat]
  if (!base) return h('span', `mascot-dot c-${seat}`)
  const m = document.importNode(base, true)
  m.removeAttribute('role'); m.removeAttribute('aria-label')
  m.setAttribute('aria-hidden', 'true'); m.setAttribute('focusable', 'false')
  if (mood) m.classList.add(mood)
  // As an avatar the mascot is framed a little closer, so the face reads at small sizes.
  if (face) m.setAttribute('viewBox', '14 6 92 92')
  m.style.setProperty('--blink-delay', `${(-Math.random() * 6).toFixed(2)}s`)
  m.style.setProperty('--bob-delay', `${(-Math.random() * 3).toFixed(2)}s`)
  return m
}
const seatName = seat => seat[0].toUpperCase() + seat.slice(1)
const clip = (t, n) => t.length > n ? `${t.slice(0, n - 1)}…` : t
const JOBS = { scout: 'Finds launches worth a look', analyst: 'Argues for and against', risk: 'Checks the token and can veto', trader: 'Acts only inside your limits' }

// ── the table: four mascots around the felt ───────────────────
function buildStage() {
  $('stage').replaceChildren(
    h('div', 'felt'), h('div', 'topic', h('b', { id: 'topic', text: 'Watching' }), h('small', { id: 'topic-sub' })),
    ...SEAT_ORDER.map(seat => h('button', { type: 'button', class: `seat c-${seat}`, 'data-seat': seat, tabindex: '-1', onclick: () => setFilter(seat) },
      h('span', 'think', h('i'), h('i'), h('i')), h('span', 'pad'), mascot(seat), h('span', { class: 'seat-name', text: seatName(seat) }))))
}
function setText(id, text) { const e = $(id); if (e && e.textContent !== text) e.textContent = text }
function drawStage() {
  const sp = S.speaking
  for (const b of $('stage').querySelectorAll('.seat')) {
    b.classList.toggle('on', sp?.seat === b.dataset.seat)
    b.classList.toggle('picked', filter === b.dataset.seat)
  }
  const open = [...S.cases].reverse().find(c => !c.stamp)
  if (sp) {
    const l = S.launches.find(x => x.symbol === sp.symbol)
    setText('topic', `$${clip(sp.symbol, 14)}`)
    setText('topic-sub', l ? `${l.holders} holders  ·  ${l.multiple.toFixed(2)}x  ·  ${span(Date.now() - l.launchedAt)} old` : `${seatName(sp.seat)} is reading`)
  } else if (S.paused) {
    setText('topic', 'Paused'); setText('topic-sub', 'No new buys. Exits still watched.')
  } else if (!S.radar.caughtUp) {
    setText('topic', 'Waking up'); setText('topic-sub', `Reading the last two hours of Pons  ·  ${Math.round(S.radar.progress * 100)}%`)
  } else {
    const ready = S.launches.filter(l => l.fresh && l.holders >= S.rules.minHolders).length
    setText('topic', open ? `$${clip(open.symbol, 14)}` : 'Watching')
    setText('topic-sub', `${S.launches.length} on the radar  ·  ${ready} with ${S.rules.minHolders}+ holders`)
  }
}

// ── the crew: click an agent to read only its messages ────────
let filter = null
function setFilter(seat) {
  filter = filter === seat ? null : seat
  drawCrew(); drawStage(); drawChat(true)
}
function lastLineOf(seat) {
  for (let i = S.cases.length - 1; i >= 0; i--) {
    const c = S.cases[i]
    for (let j = c.lines.length - 1; j >= 0; j--) if (!seat || c.lines[j].seat === seat) return { line: c.lines[j], c }
  }
  return null
}
function buildCrew() {
  $('crew').replaceChildren(...[null, ...SEAT_ORDER].map(seat => h('button', { type: 'button', class: `crew-row${seat ? ` c-${seat}` : ' all'}`, 'data-who': seat || 'all', onclick: () => setFilter(seat) },
    seat ? h('span', `av c-${seat}`, mascot(seat, { face: true })) : h('span', 'av all', ...SEAT_ORDER.map(s => h('span', `mini c-${s}`, mascot(s, { face: true })))),
    h('span', 'who', h('b', { text: seat ? seatName(seat) : 'The table' }), h('time', {})),
    h('span', 'peek', h('span', 'peek-text'), h('span', 'dots', h('i'), h('i'), h('i'))))))
}
function drawCrew() {
  const sp = S.speaking
  for (const row of $('crew').children) {
    const seat = row.dataset.who === 'all' ? null : row.dataset.who
    row.setAttribute('aria-pressed', String(filter === seat))
    const last = lastLineOf(seat)
    const t = row.querySelector('time'), age = last ? span(Date.now() - last.line.at) : ''
    if (t.textContent !== age) t.textContent = age
    const typing = !!sp && (!seat || sp.seat === seat)
    row.classList.toggle('typing', typing)
    const text = typing ? `${seat ? 'Reading' : `${seatName(sp.seat)} is reading`} $${sp.symbol}`
      : last ? `${seat ? '' : `${seatName(last.line.seat)}: `}${last.line.text}` : seat ? JOBS[seat] : 'Nobody has spoken yet.'
    const p = row.querySelector('.peek-text')
    if (p.textContent !== text) p.textContent = text
  }
  $('crew-meta').textContent = filter ? `only ${seatName(filter)}` : ''
}

// ── the chat ──────────────────────────────────────────────────
const leanText = x => x.sure === undefined || !x.lean ? '' : `Would ${x.lean}, ${x.sure}% sure`
function author(x, mood = '', extra = null) {
  return [
    h('button', { type: 'button', class: `av c-${x.seat}`, title: `Only ${seatName(x.seat)}`, 'aria-label': `Show only ${seatName(x.seat)}`, onclick: () => setFilter(x.seat) }, mascot(x.seat, { mood, face: true })),
    h('div', 'msg-head', h('b', { text: seatName(x.seat) }), extra, h('time', { text: clock(x.at) }),
      x.tx ? h('a', { href: `${EXPLORER}/tx/${x.tx}`, target: '_blank', rel: 'noreferrer', text: 'transaction' }) : null),
  ]
}
const BUYING = /^Analyst (\d+)% and Risk (\d+)%\. Buying/
const isBought = x => x?.seat === 'trader' && x.from === 'code' && /^Bought /.test(x.text)
function message(x, c, prev) {
  const exit = /Out at \+(\d+(?:\.\d+)?)%, -(\d+(?:\.\d+)?)% or after (\d+) min/.exec(x.text)
  if (x.seat === 'risk' && /^Veto/.test(x.text)) {
    return h('div', 'event veto', h('span', 'av c-risk', mascot('risk', { mood: 'cross', face: true })),
      h('p', {}, h('b', { text: `Vetoed $${c.symbol}` }), h('span', { text: x.text.replace(/^Veto( after all)?\.\s*/, '') })), h('time', { text: clock(x.at) }))
  }
  if (x.seat === 'trader' && x.from === 'code' && /^Bought /.test(x.text)) {
    const m = /for ([\d.]+) (real|pretend) ETH/.exec(x.text), amount = m ? Number(m[1]) : 0
    const votes = prev && prev.seat === 'trader' ? BUYING.exec(prev.text) : null
    return h('div', 'msg c-trader', ...author(x, 'happy'),
      h('div', 'card buy',
        h('div', 'card-top', h('b', { text: `Bought $${c.symbol}` }), h('span', 'amt', h('span', { text: `${amount} ETH` }), S.ethUsd ? h('small', { text: usd(amount) }) : null)),
        h('p', { text: exit ? `Sells at +${exit[1]}%, -${exit[2]}% or ${exit[3]} min` : x.text }),
        votes ? h('div', 'card-votes', ...[['analyst', votes[1]], ['risk', votes[2]]].map(([seat, pct]) =>
          h('span', `chip c-${seat}`, h('span', `av c-${seat}`, mascot(seat, { mood: 'happy', face: true })), `${seatName(seat)} ${pct}%`))) : null,
        h('button', { type: 'button', class: 'card-foot', onclick: () => openToken(c.token), text: 'View details' })))
  }
  if (x.seat === 'trader' && x.from === 'code' && /^Sold /.test(x.text) && c.exit) {
    const up = c.exit.eth >= 0
    return h('div', 'msg c-trader', ...author(x, up ? 'happy' : ''),
      h('div', `card out ${up ? 'up' : 'down'}`,
        h('div', 'card-top', h('b', { text: `Sold $${c.symbol}` }), h('span', { class: `amt ${up ? 'up' : 'down'}`, text: `${up ? '+' : ''}${c.exit.pct.toFixed(1)}%` })),
        h('p', { text: `${c.exit.reason}. ${up ? '+' : '-'}${Math.abs(c.exit.eth).toFixed(4)} ETH${S.ethUsd ? ` (${up ? '+' : '-'}${usd(Math.abs(c.exit.eth))})` : ''}` })))
  }
  const vote = leanText(x)
  return h('div', `msg c-${x.seat}`, ...author(x), h('p', { class: 'bubble', text: x.text }),
    vote ? h('p', { class: `vote ${x.lean}`, text: vote }) : null)
}
function typingRow(sp) {
  return h('div', `msg typing c-${sp.seat}`, ...author({ seat: sp.seat, at: Date.now() }, '', h('span', { class: 'on', text: `on $${sp.symbol}` })),
    h('p', { class: 'bubble dots', 'aria-label': `${seatName(sp.seat)} is reading` }, h('i'), h('i'), h('i')))
}
function drawChat(force = false) {
  const sp = S.speaking
  const cases = S.cases.slice(-40)
  setText('chat-title', filter ? seatName(filter) : 'The table')
  setText('chat-sub', sp && (!filter || filter === sp.seat) ? `${seatName(sp.seat)} is reading $${sp.symbol}` : filter ? JOBS[filter] : S.paused ? 'Paused. Exits still work.' : 'Four agents, one table. Pause is always on screen.')
  $('show-all').hidden = !filter
  const faces = $('chat-faces'), want = filter || sp?.seat || 'all'
  if (faces.dataset.who !== want) {
    faces.dataset.who = want
    faces.replaceChildren(...(want === 'all' ? ['scout', 'trader'] : [want]).map(s => h('span', `av c-${s}`, mascot(s, { face: true }))))
  }
  const box = $('log'), chat = $('chat')
  const sig = JSON.stringify([filter, sp, cases.map(c => [c.id, c.lines.length, c.stamp, c.exit?.pct])])
  if (!force && box.dataset.sig === sig) return
  const first = !box.dataset.sig
  const nearBottom = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 120
  box.dataset.sig = sig
  const items = []
  for (const c of cases) {
    const lines = c.lines.filter(x => !filter || x.seat === filter)
    if (!lines.length) continue
    const note = `${c.round > 1 ? (c.round === 2 ? 'second look  ·  ' : 'third look  ·  ') : ''}${c.real ? 'real money  ·  ' : ''}${clock(c.opened)}`
    items.push(h('div', 'topic-row', h('button', { type: 'button', onclick: () => openToken(c.token) }, h('b', { text: `$${c.symbol}` }), h('span', { text: note }))))
    // The Trader's "Buying" line folds into the card that follows it, votes and all.
    lines.forEach((x, i) => { if (!(x.seat === 'trader' && BUYING.test(x.text) && isBought(lines[i + 1]))) items.push(message(x, c, lines[i - 1])) })
  }
  if (sp && (!filter || filter === sp.seat)) items.push(typingRow(sp))
  if (!items.length) {
    const why = S.paused ? 'Press Resume and the agents go back to watching Pons.'
      : !S.radar.launcherReady && S.radar.head ? `The agents sit down once a week of creator history is read. ${Math.round(S.radar.launcherCoverage * 100)}% so far.`
      : `A launch comes to the table once it is ${S.rules.minAgeMin} minutes old and has ${S.rules.minHolders} holders. Most never get there.`
    items.push(h('div', 'quiet', h('div', 'quiet-faces', ...SEAT_ORDER.map(s => mascot(s))),
      h('h3', { text: filter ? `${seatName(filter)} has not spoken yet` : S.paused ? 'The table is paused' : 'The table is quiet' }), h('p', { text: why })))
  }
  box.replaceChildren(...items)
  if (first || force || nearBottom) { chat.scrollTop = chat.scrollHeight; $('jump').hidden = true }
  else $('jump').hidden = false
}
$('chat').addEventListener('scroll', () => { const c = $('chat'); if (c.scrollHeight - c.scrollTop - c.clientHeight < 40) $('jump').hidden = true })
$('jump').addEventListener('click', () => { const c = $('chat'); c.scrollTo({ top: c.scrollHeight, behavior: 'smooth' }); $('jump').hidden = true })
$('show-all').addEventListener('click', () => setFilter(null))

// ── trades ────────────────────────────────────────────────────
let tradesBook = 'pretend'
function showTrades(on) {
  $('room').hidden = on; $('trades-page').hidden = !on
  $('open-trades').setAttribute('aria-pressed', String(on))
  if (on) { $('trades-card').dataset.sig = ''; drawTrades(); scrollTo(0, 0) }
}
function drawTrades() {
  if ($('trades-page').hidden) return
  const hasReal = S.real.exists
  if (!hasReal) tradesBook = 'pretend'
  $('trades-split').hidden = !hasReal
  for (const b of document.querySelectorAll('[data-trades]')) b.setAttribute('aria-pressed', String(b.dataset.trades === tradesBook))
  const real = tradesBook === 'real', b = real ? S.real : S.pretend, d = real ? 5 : 4
  const closed = b.fills.filter(f => f.side === 'sell' && f.pnlEth !== undefined)
  const result = closed.reduce((a, f) => a + f.pnlEth, 0), won = closed.filter(f => f.pnlEth > 0).length
  const sig = JSON.stringify([tradesBook, b.fills.length, S.ethUsd])
  if ($('trades-card').dataset.sig === sig) return
  $('trades-card').dataset.sig = sig
  const money = n => `${n < 0 ? '-' : '+'}${usd(Math.abs(n))}`
  $('trades-stats').replaceChildren(
    h('div', 'stat', h('dd', { class: tone(result), text: `${signed(result, d)} ETH` }), h('dt', { text: S.ethUsd ? `Result  ·  ${money(result)}` : 'Result' })),
    h('div', 'stat', h('dd', { text: String(closed.length) }), h('dt', { text: 'Closed' })),
    h('div', 'stat', h('dd', { text: String(won) }), h('dt', { text: 'Won' })),
    h('div', 'book-name', h('span', { class: `badge${real ? ' real' : ''}`, text: real ? 'Real money' : 'Pretend money' })))
  const day = t => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  const head = h('div', 'tr head', ...['Token', 'Amount', 'Result', 'Reason', 'Time'].map(t => h('span', { text: t })))
  const rows = [...b.fills].reverse().map(f => h('div', 'tr',
    h('span', 'tok', h('button', { type: 'button', class: 'linkish', onclick: () => openToken(f.token), text: `$${f.symbol}` }), h('small', { text: f.side === 'buy' ? 'Buy' : 'Sell' })),
    h('span', 'num', h('span', { text: `${fix(f.eth, d)} ETH` }), S.ethUsd ? h('small', { text: usd(f.eth) }) : null),
    h('span', `num ${f.pnlEth === undefined ? '' : tone(f.pnlEth)}`, f.pnlEth === undefined ? null : h('span', { text: `${signed(f.pnlEth, d)} ETH` }), f.pnlEth !== undefined && S.ethUsd ? h('small', { text: money(f.pnlEth) }) : null),
    h('span', { class: 'why', text: f.reason }),
    h('span', 'when', h('span', { text: clock(f.at) }), h('small', { text: day(f.at) }))))
  $('trades-table').replaceChildren(head, ...(rows.length ? rows : [h('p', { class: 'calm', text: 'No trades yet. Each buy and sell will appear here with its reason and result.' })]))
}
$('open-trades').addEventListener('click', () => showTrades($('trades-page').hidden))
$('close-trades').addEventListener('click', () => showTrades(false))
for (const b of document.querySelectorAll('[data-trades]')) b.addEventListener('click', () => { tradesBook = b.dataset.trades; $('trades-card').dataset.sig = ''; drawTrades() })

// ── top bar, banner ───────────────────────────────────────────
function drawTop() {
  const r = S.radar
  const parts = []
  if (r.head) parts.push(h('span', {}, 'Block ', h('b', { class: 'mono', text: r.head.toLocaleString('en-US') })))
  if (r.lastSync) parts.push(h('span', { text: `  ·  read ${span(Date.now() - r.lastSync)} ago` }))
  parts.push(h('span', { text: `  ·  ${S.model.ready ? S.model.label : 'Built-in rules'}` }))
  if (!r.launcherReady && r.head) parts.push(h('span', { text: `  ·  creator history ${Math.round(r.launcherCoverage * 100)}% of the week` }))
  $('pulse').replaceChildren(...parts)

  const real = S.real.on
  $('money-badge').textContent = real ? 'Real money' : 'Pretend money'
  $('money-badge').classList.toggle('real', real)
  const p = $('pause')
  p.classList.toggle('is-paused', S.paused)
  p.querySelector('span').textContent = S.paused ? 'Resume' : 'Pause'
  p.querySelector('use').setAttribute('href', S.paused ? '#i-play' : '#i-pause')
  $('open-real').querySelector('span').textContent = S.real.exists ? 'Wallet' : 'Trade with real money'

  const issues = []
  if (r.problem) issues.push(`Chain connection: ${r.problem}. Retrying.`)
  if (S.real.problem) issues.push(`Trading wallet: ${S.real.problem}.`)
  if (S.real.on && !S.real.unlocked) issues.push('Real trading is on but the wallet is locked. Unlock it, or nothing real can be bought or sold.')
  if (S.real.inflight) issues.push(`Waiting for the chain to confirm a ${S.real.inflight.kind} of ${S.real.inflight.symbol}.`)
  if (S.modelProblem) issues.push(`Model: ${S.modelProblem}. An agent passes when its model does not answer.`)
  if (r.launcherProblem) issues.push(r.launcherProblem)
  const b = $('banner')
  b.hidden = !issues.length && !S.paused
  b.classList.toggle('calm', !issues.length)
  b.textContent = issues.length ? issues.join('  ') : 'Paused. No new buys. Tokens you hold still exit on their rules.'
}

// ── radar ─────────────────────────────────────────────────────
function launchState(l, held) {
  if (held.has(l.token)) return { cls: 'held', why: 'Held' }
  if (!l.fresh) return { cls: 'quiet', why: 'Reading' }
  const age = Date.now() - l.launchedAt
  if (l.failed.length && l.holders >= S.rules.minHolders) return { cls: 'vetoed', why: l.failed[0] }
  if (l.holders < S.rules.minHolders) return { cls: l.holders ? '' : 'quiet', why: `${l.holders} of ${S.rules.minHolders} holders` }
  if (age < S.rules.minAgeMin * 60_000) return { cls: '', why: 'Too young yet' }
  if (age > S.rules.maxAgeMin * 60_000) return { cls: 'quiet', why: 'Past 90 minutes' }
  return { cls: 'ready', why: `${l.passed} of 7 checks pass` }
}
function drawRadar() {
  const held = new Set([...S.pretend.positions, ...S.real.positions].map(p => p.token))
  const r = S.radar
  $('radar-meta').textContent = `${S.launches.length} tracked`
  const note = $('radar-note')
  if (!r.caughtUp) {
    const pct = Math.round(r.progress * 100)
    note.replaceChildren(`Reading the last two hours of Pons launches priced in ETH. ${pct}%`, h('span', 'bar', (() => { const i = h('i'); i.style.width = `${pct}%`; return i })()))
  } else note.textContent = `New Pons v3 launches priced in ETH. Discussed from ${S.rules.minAgeMin} min old and ${S.rules.minHolders} holders.`
  const items = S.launches.map(l => {
    const st = launchState(l, held)
    const b = h('button', { type: 'button', class: `blip ${st.cls}`, onclick: () => openToken(l.token) },
      h('span', 'dot'), h('span', { class: 'sym', text: `$${l.symbol}` }), h('span', { class: `x ${l.multiple >= 1.0005 ? 'up' : ''}`, text: `${l.multiple.toFixed(2)}x` }),
      h('span', 'line2', h('span', { text: `${span(Date.now() - l.launchedAt)} old  ·  ${l.buys} ${l.buys === 1 ? 'buy' : 'buys'}` }), h('span', { class: st.cls === 'vetoed' ? 'why' : '', text: st.why })))
    return h('li', {}, b)
  })
  $('radar-list').replaceChildren(...(items.length ? items : [h('li', { class: 'calm', text: r.lastSync ? 'No launches in the last two hours.' : 'Connecting to Robinhood Chain.' })]))
}

// ── balance, positions, watch list ────────────────────────────
function drawBook() {
  const hasReal = S.real.exists
  if (!hasReal) bookShown = 'pretend'
  else if (!bookShown) bookShown = S.real.on ? 'real' : 'pretend'
  $('book-split').hidden = !hasReal
  for (const b of document.querySelectorAll('[data-book]')) b.setAttribute('aria-pressed', String(b.dataset.book === bookShown))
  const real = bookShown === 'real', b = real ? S.real : S.pretend
  $('book-badge').textContent = real ? 'Real money' : 'Pretend money'
  $('book-badge').classList.toggle('real', real)
  $('balance').replaceChildren(fix(b.equity, real ? 5 : 4), h('small', { text: 'ETH' }))
  const day = b.dayPnl, base = real ? b.equity - b.dayPnl : S.pretend.start
  const first = [h('span', { class: tone(day), text: `${signed(day, real ? 5 : 4)} today` })]
  if (S.ethUsd) first.push(`  ·  ${usd(b.equity)}`)
  const second = `cash ${fix(b.cash, real ? 5 : 4)}${real ? '' : `  ·  started at ${S.pretend.start} ETH`}`
  $('balance-sub').replaceChildren(h('span', 'l1', ...first), h('span', { class: 'l2', text: second }))
  drawSpark([...b.curve, [Date.now(), b.equity]], base)
}
function drawSpark(points, base) {
  const svg = $('spark')
  if (points.length < 2) { svg.replaceChildren(); $('spark-note').textContent = 'The line starts after five minutes.'; return }
  const t0 = points[0][0], t1 = points.at(-1)[0], vs = points.map(p => p[1])
  const top = Math.max(...vs, base), low = Math.min(...vs, base), pad = Math.max((top - low) * 0.15, Math.abs(top) * 0.002, 1e-6)
  const X = t => ((t - t0) / Math.max(1, t1 - t0)) * 300, Y = v => 60 - ((v - (low - pad)) / ((top + pad) - (low - pad))) * 56
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join('')
  const up = points.at(-1)[1] >= base
  svg.replaceChildren(
    s('defs', {}, s('linearGradient', { id: 'spark-fill', x1: 0, y1: 0, x2: 0, y2: 1 }, s('stop', { offset: 0, 'stop-color': up ? '#C6F432' : '#FF5A36', 'stop-opacity': '.18' }), s('stop', { offset: 1, 'stop-color': '#0B0A08', 'stop-opacity': '0' }))),
    s('line', { class: 'base', x1: 0, x2: 300, y1: Y(base), y2: Y(base) }),
    s('path', { class: 'area', d: `${d}L300,64L0,64Z` }),
    s('path', { class: 'stroke', d, stroke: up ? '#C6F432' : '#FF5A36' }),
  )
  $('spark-note').textContent = `Account value, last ${span(t1 - t0)}`
}
function drawPositions() {
  const rows = [...S.real.positions.map(p => ({ ...p, real: true, lim: S.real.limits })), ...S.pretend.positions.map(p => ({ ...p, real: false, lim: S.pretend.limits }))]
  const both = S.real.positions.length && S.pretend.positions.length
  $('sell-all').hidden = !rows.length
  $('positions').replaceChildren(...(rows.length ? rows.map(p => {
    const change = (p.valueEth / p.costEth - 1) * 100, left = p.lim.timeExitMin * 60_000 - (Date.now() - p.openedAt)
    const at = change <= 0 ? 50 * (1 + Math.max(change, -p.lim.stopLossPct) / p.lim.stopLossPct) : 50 + 50 * Math.min(change, p.lim.takeProfitPct) / p.lim.takeProfitPct
    const dot = h('i'); dot.style.left = `${at}%`
    return h('button', { type: 'button', class: 'pos', onclick: () => openToken(p.token) },
      h('b', { text: `$${p.symbol}` }), h('span', { class: `v ${tone(change)}`, text: `${change >= 0 ? '+' : ''}${change.toFixed(1)}%` }),
      h('span', { class: 'meta2', text: `${eth(p.valueEth, p.real ? 5 : 4)}${both ? (p.real ? '  ·  real' : '  ·  pretend') : ''}` }),
      h('span', { class: 'meta2', text: left > 0 ? `${span(left)} left` : 'exiting' }),
      h('span', { class: 'track', title: `Stop loss -${p.lim.stopLossPct}% on the left, take profit +${p.lim.takeProfitPct}% on the right` }, dot))
  }) : [h('p', { class: 'calm', text: 'Nothing open.' })]))
}
function drawWatch() {
  const held = new Set([...S.pretend.positions, ...S.real.positions].map(p => p.token))
  const young = l => Date.now() - l.launchedAt < S.rules.maxAgeMin * 60_000
  const list = S.launches.filter(l => l.fresh && l.holders > 0 && young(l) && !held.has(l.token)).sort((a, b) => b.holders - a.holders).slice(0, 7)
  $('watch-meta').textContent = list.length ? `top ${list.length} by holders` : ''
  $('watch').replaceChildren(...(list.length ? list.map(l => {
    const reviewed = S.cases.some(c => c.token === l.token)
    const why = l.holders < S.rules.minHolders ? `${l.holders} of ${S.rules.minHolders} holders` : l.failed.length ? l.failed[0] : reviewed ? 'Already at the table' : 'Next up for the table'
    return h('button', { type: 'button', class: 'watched', onclick: () => openToken(l.token) },
      h('b', { text: `$${l.symbol}` }), h('span', { class: 'meta2', text: `${l.multiple.toFixed(2)}x` }),
      h('span', { class: l.failed.length && l.holders >= S.rules.minHolders ? 'why' : 'meta2', text: why }), h('span', { class: 'meta2', text: span(Date.now() - l.launchedAt) }))
  }) : [h('p', { class: 'calm', text: S.radar.caughtUp ? 'No young launch has holders right now.' : 'Reading the chain.' })]))
}

// ── token sheet ───────────────────────────────────────────────
async function openToken(address) {
  const l = S.launches.find(x => x.token === address)
  const body = $('sheet-body')
  $('sheet-title').textContent = l ? `$${l.symbol}` : 'Token'
  body.replaceChildren(h('p', { class: 'dim', text: 'Reading the checks.' }))
  $('token-sheet').showModal()
  try {
    const res = await fetch(`/api/check?token=${encodeURIComponent(address)}`).then(r => r.json())
    const t = res.found?.[0]
    const facts = l ? [['Launched', `${span(Date.now() - l.launchedAt)} ago`], ['Holders', String(l.holders)], ['Buys and sells', `${l.buys} / ${l.sells}`], ['Price since open', `${l.multiple.toFixed(2)}x`], ['Market cap', eth(l.mcapEth, 3)], ['Creator tax', `${l.creatorTaxBps / 100}%`]] : []
    body.replaceChildren(
      h('p', { class: 'dim small', text: l?.name ?? '' }),
      h('dl', 'facts', ...facts.flatMap(([k, v]) => [h('dt', { text: k }), h('dd', { text: v })])),
      t && t.gates.length ? h('ul', 'gates', ...t.gates.map(g => h('li', {}, h('span', { class: g.pass ? 'ok' : 'no', text: g.pass ? 'Pass' : 'Fail' }), h('span', { text: g.text })))) : h('p', { class: 'dim small', text: 'Its holders have not been read yet.' }),
      h('p', { class: 'small dim', text: 'Passing every check does not make a token safe. One failed check is a veto.' }),
      h('div', 'row', h('a', { class: 'ghost', href: `${EXPLORER}/token/${address}`, target: '_blank', rel: 'noreferrer', text: 'Open in explorer' })))
  } catch { body.replaceChildren(h('p', { class: 'error', text: 'Could not read the checks.' })) }
}

// ── real money ────────────────────────────────────────────────
function realStep() {
  const r = S.real
  if (!r.exists) return 'make'
  if (!r.unlocked) return 'unlock'
  if (r.on) return 'on'
  return r.cash < r.limits.tradeEth + r.gasReserve ? 'fund' : 'enable'
}
function drawReal() {
  const r = S.real, step = realStep(), need = r.limits.tradeEth + r.gasReserve
  $('real-title').textContent = r.exists ? 'Wallet' : 'Trade with real money'
  const flow = ['Wallet', 'Fund', 'Turn on', 'Trading']
  const at = { make: 0, unlock: 0, fund: 1, enable: 2, on: 3 }[step]
  $('real-steps').replaceChildren(...flow.map((name, i) => h('li', { class: i < at ? 'done' : i === at ? 'now' : '', text: name })))
  const words = {
    make: ['Make a trading wallet', 'A new wallet made on this computer, only for Fourseat, separate from your main wallet. Your passphrase seals the key in data/wallet.json. Nobody can recover a lost passphrase.', 'Make wallet', 'I wrote the passphrase down. Nobody can recover it for me.'],
    unlock: ['Unlock the wallet', r.positions.length ? 'You hold real tokens. Their exits only work while the wallet is unlocked.' : 'Unlock to fund it, turn it on or see the balance.', 'Unlock', ''],
    fund: [`${fix(r.cash, 5)} ETH in the wallet`, `Send ETH on Robinhood Chain to this address. One trade at your limit needs at least ${need} ETH, gas reserve included${S.ethUsd ? ` (about ${usd(need)})` : ''}. Only send what you can afford to lose. This page notices when it arrives.`, '', ''],
    enable: [`${fix(r.cash, 5)} ETH ready`, `Real trading is off. Turned on, the table can spend up to ${r.limits.tradeEth} ETH per trade, ${r.limits.maxPositions} positions at a time, until ${r.limits.dailyLossEth} ETH is lost in a day, without asking you each time.${r.fee.charging ? ` Fourseat takes ${r.fee.bps / 100}% of each buy and each sell.` : ''}`, 'Turn on real trading', 'I understand I could lose all of it.'],
    on: [`${fix(r.cash, 5)} ETH, trading`, r.cash < need ? 'That is too little for another buy. Add ETH on Robinhood Chain or lower the trade size in Settings.' : `The table may spend up to ${r.limits.tradeEth} ETH per token. Keep Fourseat running and the wallet unlocked, or nothing can be sold.`, '', ''],
  }[step]
  $('real-step-title').textContent = words[0]
  $('real-step-text').textContent = words[1]
  $('real-go').textContent = words[2]
  $('real-go').hidden = !words[2]
  $('f-pass').hidden = !words[2]
  $('f-pass2').hidden = step !== 'make'
  $('f-agree').hidden = !words[3]
  $('agree-text').textContent = words[3]
  $('real-address').hidden = step === 'make' || step === 'unlock'
  $('real-address').querySelector('code').textContent = r.address
  $('real-off').hidden = !r.on
  $('real-lock').hidden = !r.unlocked
  $('backup-fold').hidden = !r.exists
  drawFee()
}
function drawFee() {
  const f = S.real.fee
  $('fee-fold').hidden = !S.real.exists
  if (!S.real.exists) return
  $('fee-summary').textContent = f.charging ? `Fourseat fee: ${f.bps / 100}% of each real buy and sell` : 'Fourseat fee: none set in this copy'
  const rows = [['Full fee', `${f.fullBps / 100}%`], ['Your fee now', f.charging ? `${f.bps / 100}%` : 'none']]
  if (f.token) {
    rows.push(['$FOURSEAT in this wallet', Math.floor(f.held).toLocaleString('en-US')])
    if (f.off) rows.push(['Holder discount', `${f.off}% off`])
    if (f.next) rows.push([`For ${f.next.off}% off, hold`, f.next.hold.toLocaleString('en-US')])
  }
  for (const t of f.tiers) rows.push([`Hold ${t.hold.toLocaleString('en-US')}`, `${t.off}% off`])
  $('fee-facts').replaceChildren(...rows.flatMap(([k, v]) => [h('dt', { text: k }), h('dd', { text: v })]))
  $('fee-note').textContent = `Paid in ETH inside the same transaction as the trade. A trade that fails pays no fee, only gas.${f.token ? ' Only $FOURSEAT held in this trading wallet counts.' : ' No $FOURSEAT token address is set, so there is no discount.'} Pons charges its own pool fee and any creator tax on top.`
}
function clearSecrets() {
  for (const id of ['pass', 'pass2', 'export-pass']) $(id).value = ''
  $('agree').checked = false
  $('export-key').textContent = ''; $('export-key').hidden = true; $('export-copy').hidden = true
  $('real-error').textContent = ''; $('export-error').textContent = ''
}
async function busy(button, errorBox, work) {
  button.disabled = true
  errorBox.textContent = ''
  try { await work() } catch (e) { errorBox.textContent = e.message } finally { button.disabled = false }
}
$('real-form').addEventListener('submit', e => {
  e.preventDefault()
  const step = realStep(), pass = $('pass').value
  busy($('real-go'), $('real-error'), async () => {
    if (step === 'make') {
      if (pass.length < S.rules.minPassphrase) throw new Error(`Use at least ${S.rules.minPassphrase} characters.`)
      if (pass !== $('pass2').value) throw new Error('The two passphrases do not match.')
      if (!$('agree').checked) throw new Error('Tick the box once the passphrase is written down.')
      await post('/api/wallet/create', { passphrase: pass })
    } else if (step === 'unlock') await post('/api/wallet/unlock', { passphrase: pass })
    else if (step === 'enable') {
      if (!$('agree').checked) throw new Error('Tick the box to confirm.')
      await post('/api/real', { on: true, passphrase: pass })
      bookShown = 'real'
    }
    clearSecrets()
  })
})
$('real-off').addEventListener('click', () => busy($('real-off'), $('real-error'), () => post('/api/real', { on: false })))
$('real-lock').addEventListener('click', () => busy($('real-lock'), $('real-error'), () => post('/api/wallet/lock')))
$('copy-address').addEventListener('click', () => navigator.clipboard?.writeText(S.real.address))
$('export-go').addEventListener('click', () => busy($('export-go'), $('export-error'), async () => {
  const { key } = await post('/api/wallet/export', { passphrase: $('export-pass').value })
  $('export-pass').value = ''
  $('export-key').textContent = key; $('export-key').hidden = false; $('export-copy').hidden = false
}))
$('export-copy').addEventListener('click', () => navigator.clipboard?.writeText($('export-key').textContent))
$('open-real').addEventListener('click', () => { clearSecrets(); drawReal(); $('real').showModal() })
$('real').addEventListener('close', clearSecrets)

// ── settings ──────────────────────────────────────────────────
// Set in ETH, shown in dollars once the ETH price is known.
const LIMIT_FIELDS = [
  ['tradeEth', 'Most to spend on one token', 0.001, 'ETH'], ['maxPositions', 'Most tokens held at once', 1, ''],
  ['dailyLossEth', 'Stop buying after losing, per day', 0.001, 'ETH'], ['takeProfitPct', 'Take profit at', 1, '%'],
  ['stopLossPct', 'Stop loss at', 1, '%'], ['timeExitMin', 'Sell after', 1, 'min'],
  ['maxImpactPct', 'Skip buys that move the price over', 0.5, '%'], ['slippagePct', 'Most slippage on a trade', 0.5, '%'],
]
const num = v => String(v).trim() === '' ? NaN : Number(String(v).trim().replace(',', '.'))
let draft = null
function openSettings() {
  draft = { provider: S.settings.provider, model: S.settings.model, baseUrl: S.settings.baseUrl, callsPerDay: S.settings.callsPerDay, pretend: { ...S.settings.pretend }, real: { ...S.settings.real } }
  $('api-key').value = ''
  $('settings-error').textContent = ''
  limitsTab = 'pretend'
  drawSettings()
  $('settings').showModal()
}
function drawSettings() {
  const P = S.providers
  $('providers').replaceChildren(...Object.entries(P).map(([id, p]) => {
    const input = h('input', { type: 'radio', name: 'provider', value: id })
    input.checked = draft.provider === id
    input.addEventListener('change', () => {
      readLimits()
      draft.provider = id
      draft.model = id === S.settings.provider ? S.settings.model : p.model
      draft.baseUrl = id === S.settings.provider ? S.settings.baseUrl : p.baseUrl
      drawSettings()
    })
    return h('label', 'provider', input, h('span', 'radio'), h('span', 'ptext', h('b', { text: p.label }), h('span', { text: p.blurb })))
  }))
  const p = P[draft.provider]
  for (const el of document.querySelectorAll('[data-show]')) {
    const what = el.dataset.show
    el.hidden = what === 'key' ? !p.needsKey : what === 'url' ? !p.editableUrl : draft.provider === 'none'
  }
  const same = draft.provider === S.settings.provider
  $('api-key').placeholder = same && S.settings.hasKey ? (S.settings.keyFromEnv ? 'Using the key from the environment' : 'Saved. Type to replace it') : 'Paste your key'
  $('forget-key').hidden = !(same && S.settings.hasKey && !S.settings.keyFromEnv)
  $('base-url').value = draft.baseUrl
  $('model').value = draft.model
  $('calls').value = draft.callsPerDay
  for (const b of document.querySelectorAll('[data-limits]')) b.setAttribute('aria-pressed', String(b.dataset.limits === limitsTab))
  const lim = draft[limitsTab], caps = limitsTab === 'real' ? S.caps : {}
  const dollars = (key, v) => S.ethUsd && key.endsWith('Eth') && Number.isFinite(v) && v > 0 ? usd(v) : ''
  $('limits').replaceChildren(...LIMIT_FIELDS.map(([key, label, step, unit]) => {
    const [lo, hi] = S.ranges[key], max = caps[key] ?? hi
    // Text, not number: amounts always read with a dot, whatever the browser's language.
    const input = h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', spellcheck: 'false', 'data-key': key, 'aria-label': `${label}, ${lo} to ${max}${unit ? ` ${unit}` : ''}` })
    input.value = lim[key]
    const money = h('span', { class: 'usd', text: dollars(key, lim[key]) })
    input.addEventListener('input', () => { money.textContent = dollars(key, num(input.value)) })
    return h('label', 'limit', h('span', { class: 'lname', text: label, title: caps[key] ? `At most ${caps[key]}${unit ? ` ${unit}` : ''} with real money` : undefined }),
      money, input, h('span', { class: 'unit', text: unit }))
  }))
  $('limits-note').textContent = limitsTab === 'real'
    ? `Real money starts at ${0.003} ETH a trade, 2 positions and 0.005 ETH daily loss, and can never go above ${S.caps.tradeEth} ETH, ${S.caps.maxPositions} positions and ${S.caps.dailyLossEth} ETH, whatever is typed here. Failed exits retry with more slippage, up to ${S.rules.maxExitSlippage}%.`
    : 'Pretend money uses live prices and real pool fees plus the full Fourseat fee each way. It cannot move the price for anyone, so real results will be worse.'
}
function readLimits() {
  if (!draft) return
  for (const input of $('limits').querySelectorAll('input[data-key]')) {
    const v = num(input.value)
    if (Number.isFinite(v)) draft[limitsTab][input.dataset.key] = v
  }
  draft.model = $('model').value.trim() || draft.model
  draft.baseUrl = $('base-url').value.trim() || draft.baseUrl
  draft.callsPerDay = Number($('calls').value)
}
for (const b of document.querySelectorAll('[data-limits]')) b.addEventListener('click', () => { readLimits(); limitsTab = b.dataset.limits; drawSettings() })
$('settings-form').addEventListener('submit', e => {
  e.preventDefault()
  readLimits()
  const body = { ...draft }
  const key = $('api-key').value.trim()
  if (key) body.apiKey = key
  busy(e.submitter ?? $('settings-form').querySelector('.solid'), $('settings-error'), async () => {
    await post('/api/settings', body)
    $('api-key').value = ''
    $('settings').close()
  })
})
$('forget-key').addEventListener('click', () => busy($('forget-key'), $('settings-error'), async () => { await post('/api/forget-key'); await refresh(); drawSettings() }))
$('reset-pretend').addEventListener('click', () => {
  if (confirm('Close every pretend position and start over with 1 pretend ETH?')) busy($('reset-pretend'), $('settings-error'), () => post('/api/reset-pretend'))
})
$('open-settings').addEventListener('click', openSettings)

// ── page wiring ───────────────────────────────────────────────
for (const b of document.querySelectorAll('[data-close]')) b.addEventListener('click', () => b.closest('dialog').close())
for (const b of document.querySelectorAll('[data-book]')) b.addEventListener('click', () => { bookShown = b.dataset.book; drawBook() })
$('pause').addEventListener('click', () => post('/api/pause', { paused: !S.paused }).catch(e => alert(e.message)))
$('sell-all').addEventListener('click', () => {
  if (confirm('Pause the table and sell every open position now?')) post('/api/sell-all').catch(e => alert(e.message))
})
function draw() {
  if (!S) return
  drawTop(); drawStage(); drawCrew(); drawChat(); drawRadar(); drawBook(); drawPositions(); drawWatch(); drawTrades()
  if ($('real').open) drawReal()
}
async function refresh() { S = await fetch('/api/state').then(r => r.json()); draw() }

function connect() {
  const es = new EventSource('/api/stream')
  es.onmessage = e => { S = JSON.parse(e.data); draw() }
  es.onerror = () => { es.close(); $('pulse').textContent = 'Lost the connection to Fourseat. Retrying.'; setTimeout(connect, 3000) }
}
await loadMascots()
buildStage(); buildCrew()
$('trades-title').prepend(h('span', 'av c-trader', mascot('trader', { mood: 'happy', face: true })))
connect()
// Ages and time left move on their own between updates.
setInterval(() => { if (S) { drawTop(); drawCrew(); drawRadar(); drawPositions(); drawWatch() } }, 5000)
