/* Fourseat site script. No dependencies; the 3D table loads on its own, only on the homepage. */
const $ = (s, el = document) => el.querySelector(s)
const $$ = (s, el = document) => [...el.querySelectorAll(s)]
const calm = document.documentElement.classList.contains('calm')
const wait = ms => new Promise(r => setTimeout(r, ms))
const SEATS = ['scout', 'analyst', 'risk', 'trader']

/* ------------------------------------------------------------ menus */
const menus = $$('.drop, .burger')
addEventListener('click', e => { for (const m of menus) if (m.open && !m.contains(e.target)) m.open = false })
addEventListener('keydown', e => { if (e.key === 'Escape') for (const m of menus) if (m.open) { m.open = false; $('summary', m).focus() } })
const burger = $('.burger')
burger?.addEventListener('toggle', () => { document.documentElement.style.overflow = burger.open ? 'hidden' : '' })
matchMedia('(min-width: 1080px)').addEventListener('change', () => { if (burger) burger.open = false })

/* header turns solid once you leave the top of the homepage */
const bar = $('[data-bar]')
if (bar && document.body.classList.contains('home')) {
  const set = () => bar.classList.toggle('top', scrollY < 24)
  set(); addEventListener('scroll', set, { passive: true })
}

/* ------------------------------------------------------------ reveal on scroll */
const seen = new IntersectionObserver(list => {
  for (const e of list) if (e.isIntersecting) { e.target.classList.add('in'); seen.unobserve(e.target) }
}, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 })
$$('[data-reveal], [data-reveal-group], .tiers').forEach(el => calm ? el.classList.add('in') : seen.observe(el))

/* ------------------------------------------------------------ copy buttons */
async function copyText(text, btn, label = 'Copy') {
  const span = $('span', btn) || btn
  try { await navigator.clipboard.writeText(text); span.textContent = 'Copied' }
  catch {
    const r = document.createRange(); const code = btn.closest('.code, .ca')?.querySelector('code')
    if (code) { r.selectNodeContents(code); getSelection().removeAllRanges(); getSelection().addRange(r) }
    span.textContent = 'Select + copy'
  }
  await wait(1600); span.textContent = label
}
for (const b of $$('.code .copy')) b.addEventListener('click', () => {
  const lines = $$('.ln', b.closest('.code')).map(l => l.textContent)
  copyText(lines.join('\n'), b)
})

/* ------------------------------------------------------------ mascots: every pair of eyes closes on its own clock */
const jiggle = m => {
  m.style.setProperty('--blink', `${(3.4 + Math.random() * 3.2).toFixed(2)}s`)
  m.style.setProperty('--blink-delay', `-${(Math.random() * 6).toFixed(2)}s`)
  m.style.setProperty('--bob', `${(2.8 + Math.random() * 1.6).toFixed(2)}s`)
}
$$('svg.mascot').forEach(jiggle)

/* ------------------------------------------------------------ config.js: CA, buy links, official links */
const CA_RE = /^0x[0-9a-fA-F]{40}$/
let cfg = normal(window.FOURSEAT || {})
function normal(c) {
  const l = c.links || {}
  return { ca: (c.contractAddress || '').trim(), x: l.x || '', telegram: l.telegram || '', github: l.github || '', pons: l.pons || '' }
}
function parse(txt) {
  const get = k => (txt.match(new RegExp(k + "\\s*:\\s*'([^']*)'")) || [])[1] || ''
  return { ca: get('contractAddress').trim(), x: get('x'), telegram: get('telegram'), github: get('github'), pons: get('pons') }
}
function apply() {
  const ok = CA_RE.test(cfg.ca)
  const box = $('[data-ca]')
  if (box) {
    box.classList.toggle('live', ok)
    $('[data-ca-addr]', box).textContent = ok ? cfg.ca : 'CA coming soon'
    $('[data-ca-copy]', box).disabled = !ok
  }
  for (const s of $$('[data-contract] [data-when]')) s.hidden = (s.dataset.when === 'live') !== ok
  // the footer Pons link opens the $FOURSEAT launchpad page once the address is live
  for (const a of $$('[data-pons]')) a.href = ok ? `https://ponsfamily.com/launchpad/${cfg.ca}` : (cfg.pons || 'https://ponsfamily.com')
  for (const a of $$('[data-link]')) {
    if (a.dataset.href === undefined) a.dataset.href = a.getAttribute('href') || '#'
    const base = cfg[a.dataset.link], built = a.dataset.href
    const url = !base ? '' : (built !== '#' && /^https?:/.test(built) ? built : base)
    a.href = url || '#'; a.toggleAttribute('data-soon', !url)
    if (url) { a.target = '_blank'; a.rel = 'noopener' }
  }
}
async function refresh() {
  try {
    const r = await fetch(`/config.js?t=${Date.now()}`, { cache: 'no-store' })
    if (r.ok) { const next = parse(await r.text()); if (JSON.stringify(next) !== JSON.stringify(cfg)) { cfg = next; apply() } }
  } catch {}
}
apply(); refresh()
setInterval(() => { if (!document.hidden) refresh() }, 15000)
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh() })
$('[data-ca-copy]')?.addEventListener('click', e => { if (CA_RE.test(cfg.ca)) copyText(cfg.ca, e.currentTarget) })

let soon
addEventListener('click', async e => {
  const a = e.target.closest('a[data-link]')
  if (!a || a.getAttribute('href') !== '#') return
  e.preventDefault(); await refresh()
  if (a.getAttribute('href') !== '#') { open(a.href, '_blank', 'noopener'); return }
  if (!soon) {
    soon = document.createElement('dialog'); soon.className = 'soon'
    soon.innerHTML = '<h2>Coming soon</h2><p>This link is not live yet. It will switch on here by itself.</p><form method="dialog"><button class="btn btn-brass">Close</button></form>'
    document.body.append(soon)
  }
  soon.showModal()
})

/* ------------------------------------------------------------ the table (homepage hero): the crew talks through two made-up tokens */
const stage = $('.stage')
if (stage) {
  const script = [
    ['scout', 'NAPCAT has 64 holders after 5 minutes. Worth a look.'],
    ['analyst', '88 buys, 31 sells. People can get out. I would buy.'],
    ['risk', 'Top ten hold 18%. Small size, and I agree.'],
    ['trader', '<b>Bought NAPCAT.</b> Out at +80%, -25% or 60 minutes.'],
    ['scout', 'New one: ZED. 21 holders already.'],
    ['risk', '<b>Veto.</b> Wallets from the first 3 seconds hold 34%.'],
  ]
  const MOOD = { 3: 'happy', 5: 'cross' }
  const log = $('.chat-log', stage)
  const avatars = Object.fromEntries(SEATS.map(s => [s, $(`template[data-mascot="${s}"]`)?.innerHTML || '']))
  const tags = Object.fromEntries($$('.tag', stage).map(t => [t.dataset.seat, t]))
  let table = null, i = 0
  const keep = () => matchMedia('(max-width: 979px)').matches ? 2 : 3
  const bubble = (id, html, mood = '') => {
    const li = document.createElement('li')
    li.className = `msg ${id}`
    li.innerHTML = `<span class="av">${avatars[id]}</span><p class="bubble">${html}</p>`
    const svg = $('svg', li)
    if (svg) { if (mood) svg.classList.add(mood); jiggle(svg) }
    return li
  }
  const trim = () => { const items = $$('.msg', log); for (const m of items.slice(0, Math.max(0, items.length - keep()))) m.remove() }
  const speak = id => { stage.dataset.speaking = id; for (const s of SEATS) tags[s]?.classList.toggle('on', s === id); table?.speak(id) }
  if (calm) {
    for (const n of [0, 1]) log.append(bubble(script[n][0], script[n][1], MOOD[n]))
  } else {
    let visible = true
    new IntersectionObserver(([e]) => { visible = e.isIntersecting }).observe(stage)
    void (async () => {
      await wait(500)
      for (;;) {
        while (!visible || document.hidden) await wait(400)
        const [id, text] = script[i]
        speak(id)
        const typing = bubble(id, '<span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>')
        typing.classList.add('typing'); log.append(typing); trim()
        await wait(1100 + Math.min(900, text.length * 14))
        const said = bubble(id, text, MOOD[i]); said.classList.add('pop')
        typing.replaceWith(said); trim()
        i = (i + 1) % script.length
        await wait(i === 0 ? 5200 : 2600)
        if (i === 0) { for (const m of $$('.msg', log)) m.classList.add('out'); await wait(600); log.replaceChildren() }
      }
    })()
  }
  speak(script[0][0])

  // 3D: ?q=high|low|off. No WebGL, or q=off: the poster image stays.
  const q = new URLSearchParams(location.search).get('q')
  const gl = (() => { try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')) } catch { return false } })()
  if (q !== 'off' && gl) {
    const start = () => import('/assets/js/table.js?v=__TABLE_V__').then(m => {
      table = m.mount({ host: stage, canvas: $('canvas', stage), tags, quality: q || 'auto', calm, seat: stage.dataset.speaking,
        onReady: () => stage.classList.add('live') })
    }).catch(err => { console.warn('table', err) })
    if ('requestIdleCallback' in window) requestIdleCallback(start, { timeout: 900 }); else setTimeout(start, 300)
  }
}

/* ------------------------------------------------------------ demos (same rules as the app) */
/** Shows an outcome: colour, headline, text and whether the eyes are shut. */
function outcome(box, tone, title, text, shut = false) {
  const t = $('.v-title', box), changed = t.textContent !== title
  box.className = `verdict ${tone}${shut ? ' shut' : ''}`
  t.textContent = title; $('.v-text', box).textContent = text
  if (changed && !calm) { const m = $('.vm', box); m.classList.remove('hop', 'shake'); void m.offsetWidth; m.classList.add(shut ? 'shake' : 'hop') }
}
const val = (f, n) => Number(f.elements[n].value)
function fill(input) {
  const min = +input.min || 0, max = +input.max || 100
  input.style.setProperty('--p', `${((input.value - min) / (max - min)) * 100}%`)
}
function out(f, name, text, bad = false) {
  const el = f.elements[name], row = el.closest('.slide')
  $('output', row).textContent = text; el.setAttribute('aria-valuetext', text); row.classList.toggle('bad', bad); fill(el)
}
function demo(sel, run) {
  const f = $(sel); if (!f) return
  const box = $('.verdict', f.closest('.demo'))
  const go = () => run(f, box)
  f.addEventListener('input', go); go()
}

// The same limits as src/gates.ts. Change both together.
demo('#checks', (f, box) => {
  const pct = n => `${n}%`, v = n => val(f, n)
  const rows = [
    ['tax', v('tax') <= 3, pct(v('tax')), `Creator tax is ${pct(v('tax'))}.`],
    ['creator', v('creator') <= 10, pct(v('creator')), `Creator holds ${pct(v('creator'))} of supply.`],
    ['whale', v('whale') <= 8, pct(v('whale')), `Largest other holder has ${pct(v('whale'))}.`],
    ['topten', v('topten') <= 35, pct(v('topten')), `Top ten hold ${pct(v('topten'))}.`],
    ['early', v('early') <= 20, pct(v('early')), `Wallets from the first 3 seconds hold ${pct(v('early'))}.`],
    ['sells', v('sells') >= 3, String(v('sells')), v('sells') === 1 ? '1 sell has gone through.' : `${v('sells')} sells have gone through.`],
    ['launches', v('launches') <= 3, String(v('launches')), `Creator launched ${v('launches')} token${v('launches') === 1 ? '' : 's'} in the past week.`],
  ]
  for (const [name, ok, text] of rows) out(f, name, text, !ok)
  const bad = rows.filter(r => !r[1])
  if (bad.length) outcome(box, 'risk', 'Veto.', bad.length > 2 ? `${bad[0][3]} ${bad[1][3]} And ${bad.length - 2} more.` : bad.map(r => r[3]).join(' '), true)
  else outcome(box, 'trader', 'All seven pass.', 'Now the agents may discuss it. Passing here is not a buy.')
})

// Analyst and Risk both have to say yes, at 60 or higher.
demo('#vote', (f, box) => {
  const a = val(f, 'analyst'), r = val(f, 'risk'), ay = f.elements.analystYes.checked, ry = f.elements.riskYes.checked
  out(f, 'analyst', `${a}% sure`); out(f, 'risk', `${r}% sure`)
  if (ay && ry && a >= 60 && r >= 60) outcome(box, 'trader', 'Trader may buy.', 'Both said yes at 60% or higher. The limits still get checked before any money moves.')
  else outcome(box, 'idle', 'Trader passes.', !ay || !ry ? `${!ay && !ry ? 'Analyst and Risk' : !ay ? 'Analyst' : 'Risk'} would not buy. One no is enough.` : `${a < 60 && r < 60 ? 'Neither is' : a < 60 ? 'Analyst is not' : 'Risk is not'} sure enough.`, true)
})

// The same exit order as the app: profit, then loss, then time.
demo('#exits', (f, box) => {
  const p = val(f, 'price'), m = val(f, 'time')
  out(f, 'price', `${p > 0 ? '+' : ''}${p}%`); out(f, 'time', `${m} min`)
  if (p >= 80) outcome(box, 'trader', 'Sell.', 'Take profit at +80%.')
  else if (p <= -25) outcome(box, 'risk', 'Sell.', 'Stop loss at -25%. In a fast fall the real sale can land lower.', true)
  else if (m >= 60) outcome(box, 'analyst', 'Sell.', 'Held for 60 minutes. Time is up, whatever the price.')
  else outcome(box, 'idle', 'Keep holding.', 'No exit rule has been reached yet.')
})

// Fees both ways: Pons 1% plus creator tax, and 1% for the full Fourseat fee. Price impact is left out.
demo('#costs', (f, box) => {
  const tax = val(f, 'tax'), keep = (1 - (1 + tax) / 100) * .99
  out(f, 'tax', `${tax}%`)
  outcome(box, 'analyst', `+${((1 / keep ** 2 - 1) * 100).toFixed(1)}% to break even`, 'How far the price must rise before a pretend trade stops losing money, before price impact.')
})

// The fee for a $FOURSEAT holder. The numbers come from the build, the same as src/fees.ts.
demo('#holder', (f, box) => {
  const { bps, tiers } = JSON.parse(f.dataset.fee), held = val(f, 'held'), size = val(f, 'size')
  const off = tiers.reduce((best, t) => held >= t.hold ? t.off : best, 0), next = tiers.find(t => held < t.hold), pay = bps * (100 - off) / 100
  const eth = n => `${+n.toFixed(6)} ETH`
  out(f, 'held', held.toLocaleString('en-US')); out(f, 'size', `${size} ETH`)
  outcome(box, ['idle', 'scout', 'analyst', 'trader'][tiers.filter(t => held >= t.hold).length], `${pay / 100}% fee.`,
    `${eth(size * pay / 10_000)} on this trade${off ? ` instead of ${eth(size * bps / 10_000)}` : ''}. ${next ? `${(next.hold - held).toLocaleString('en-US')} more $FOURSEAT for ${next.off}% off.` : 'This is the lowest fee.'}`)
})

/** A row of buttons where each one shows its own outcome. The first is chosen at the start. */
function choices(sel, text) {
  const host = $(sel); if (!host) return
  const box = $('.verdict', host), buttons = $$('.pick button', host)
  const choose = b => { for (const x of buttons) x.setAttribute('aria-pressed', x === b); outcome(box, ...text[b.value]) }
  for (const b of buttons) b.addEventListener('click', () => choose(b))
  choose(buttons[0])
}

// Models: where the thinking happens.
choices('#model-demo', {
  none: ['trader', 'No model is used.', 'Built-in rules write every opinion. They are free, simple and need no key.'],
  openrouter: ['scout', 'OpenRouter sees the token facts.', 'Pick from many models and pay with your own key. OpenRouter and the model provider process each request.'],
  phala: ['analyst', 'Phala runs it on secure hardware.', 'Private inference with your own key. Fourseat does not verify the hardware receipts, so you are trusting Phala.'],
  local: ['trader', 'The thinking stays on your computer.', 'Use Ollama, LM Studio or any OpenAI-compatible server. The default address is 127.0.0.1:11434.'],
})

// MCP: what another AI app can find out, and the one thing it cannot do.
choices('#ask-demo', {
  new: ['scout', 'Three new launches.', 'NAPCAT leads with 64 holders after 9 minutes. ZED and ADOG each failed a safety check.'],
  check: ['analyst', 'ZED fails 1 of 7.', 'Wallets from the first 3 seconds hold 34% of supply. The limit is 20%.'],
  why: ['risk', 'Early wallets hold too much.', 'Risk vetoed ZED because wallets from the first 3 seconds hold 34%. No model was asked.'],
  day: ['trader', 'Up 0.017 pretend ETH.', 'They bought NAPCAT and WOBBLE. NAPCAT is up 34% and WOBBLE is down 14%.'],
  pause: ['idle', 'Buying is paused.', 'Tokens you already hold keep their exit rules. Press Resume in the Fourseat app to start again.'],
  buy: ['risk', 'It cannot do that.', 'There is no tool for buying. Only your own agents can buy, inside the limits you set.', true],
})
