#!/usr/bin/env python3
"""Fourseat site builder (stdlib only).

    python3 -I build.py            -> writes dist/

Pages live in src/pages (one HTML fragment each, starting with a comment that holds
the title and description). Everything in src/static is copied as is. The builder wraps
each page with the shared head, header and footer, expands the [[tags]] below, writes
clean URLs (features/agents.html -> features/agents/index.html), stamps ?v=<hash> on
css/js/config, and writes sitemap.xml + robots.txt. It fails on unknown tags and on
internal links that point nowhere.

Tags: [[fee]] [[most]] [[tiers]] [[feedata]] [[ca]] (home only) [[contract]] [[face scout]] [[faces]]
      [[rmlegend]] [[roadmap1]] [[roadmap2]] [[r1summary]] [[r2summary]] [[changes]] (from src/roadmap.json, src/changes.json)
      [[mascot scout]] [[shot name w h | alt]] [[code | ...]] [[next id]] [[verdict]] {{repo}} {{x}} {{tg}} {{port}}
The mascots come from src/static/assets/mascots/*.svg (made by art/mascots/make.py) and are inlined,
so their eyes can blink.
"""
import hashlib, html, json, os, re, shutil, sys

HERE = os.path.dirname(os.path.abspath(__file__))
SRC, STATIC, OUT = os.path.join(HERE, 'src', 'pages'), os.path.join(HERE, 'src', 'static'), os.path.join(HERE, 'dist')
SITE = 'https://fourseat.xyz'
PORT = '4663'
APP = f'http://localhost:{PORT}'
UPDATED = '25 December 2026'

# ---------------------------------------------------------------- config.js (single source of truth)
CONFIG_TXT = open(os.path.join(STATIC, 'config.js'), encoding='utf8').read()
def cfg(key):
    m = re.search(key + r"\s*:\s*'([^']*)'", CONFIG_TXT)
    return m.group(1) if m else ''
CA = cfg('contractAddress')
CA_OK = bool(re.fullmatch(r'0x[0-9a-fA-F]{40}', CA))
LINKS = {k: cfg(k) for k in ('x', 'telegram', 'github', 'pons')}
REPO = LINKS['github'] or 'https://github.com/fourseatxyz/fourseat'
BUY = f'https://ponsfamily.com/launchpad/{CA}' if CA_OK else ''

FEE_BPS = 100
TIERS = [{'hold': 1_000_000, 'off': 10}, {'hold': 5_000_000, 'off': 30}, {'hold': 10_000_000, 'off': 50}]

FEATURES = [
    ('agents', 'crew', 'The four agents', 'Who does what, and whose vote counts'),
    ('checks', 'risk', 'Safety checks', 'Seven tests that no model can overrule'),
    ('limits', 'trader', 'Trading limits', 'Size, losses and exits, held in code'),
    ('paper-trading', 'analyst', 'Pretend money', 'Live prices, nothing at stake'),
    ('real-trading', 'plain', 'Real trading', 'A separate wallet that you hold'),
    ('models', 'scout', 'Models and privacy', 'Public, private, local or none'),
    ('mcp', 'analyst', 'MCP tools', 'Ask about your agents from other AI apps'),
]
SEATS = ['scout', 'analyst', 'risk', 'trader']
PIECE = {'scout': 'knight', 'analyst': 'bishop', 'risk': 'rook', 'trader': 'queen'}
NAME = {'scout': 'Scout', 'analyst': 'Analyst', 'risk': 'Risk', 'trader': 'Trader'}

def esc(s): return html.escape(s, quote=True)

# ---------------------------------------------------------------- mascots (flat SVG, inlined so the eyes blink)
MASCOT_DIR = os.path.join(STATIC, 'assets', 'mascots')
_MASCOT = {}
def _mascot_src(seat):
    if seat not in _MASCOT:
        s = open(os.path.join(MASCOT_DIR, f'{seat}.svg'), encoding='utf8').read().strip()
        s = re.sub(r'<style>.*?</style>', '', s, flags=re.S).replace(' xmlns="http://www.w3.org/2000/svg"', '')
        _MASCOT[seat] = re.sub(r' role="img" aria-label="[^"]*"', ' aria-hidden="true" focusable="false"', s)
    return _MASCOT[seat]
_count = [0]
def mascot(seat, cls=''):
    """One inlined mascot. `cls` adds classes to the <svg> (e.g. 'happy', 'cross'). Plain tone uses Trader."""
    seat = {'plain': 'trader', 'crew': 'scout', 'idle': 'trader'}.get(seat, seat)
    _count[0] += 1
    delay = f'{(_count[0] * 1.37) % 5.2:.2f}'
    return _mascot_src(seat).replace('class="mascot ', f'style="--blink-delay:-{delay}s" class="mascot {cls + " " if cls else ""}', 1)

def face(seat, cls=''):
    return f'<span class="face {seat}">{mascot(seat, cls)}</span>'

def faces(cls='line'):
    return f'<span class="faces {cls}">' + ''.join(face(s) for s in SEATS) + '</span>'

def figure(seat):
    """A big mascot for page heads and blocks."""
    if seat == 'crew':
        return '<div class="hero-crew" aria-hidden="true">' + ''.join(face(s) for s in SEATS) + '</div>'
    return f'<div class="hero-mascot {seat}" aria-hidden="true">{mascot(seat)}</div>'

# ---------------------------------------------------------------- shared blocks
def pay(off): return f'{FEE_BPS * (100 - off) / 100 / 100:g}%'
def million(n): return f'{n // 1_000_000:,} million' if n >= 1_000_000 else f'{n:,}'

def tiers():
    rows = [('idle', 0, 0)] + [(tone, h['hold'], h['off']) for tone, h in zip(['scout', 'analyst', 'trader'], TIERS)]
    out = ['<ul class="tiers">']
    for tone, hold, off in rows:
        who = face('trader') if tone == 'idle' else face(tone)
        out.append(f'<li class="{tone}" style="--w:{100 - off}%">{who}<div><span class="big">{pay(off)}</span>'
                   f'<b>{f"{off}% off" if off else "Full fee"}</b><small>{f"{million(hold)} $FOURSEAT" if off else "Without $FOURSEAT"}</small></div>'
                   f'<i class="meter" aria-hidden="true"><i></i></i></li>')
    out.append('</ul>')
    return ''.join(out)

def ca_block():
    addr = CA if CA_OK else 'CA coming soon'
    return f'''<div class="token-block" id="ca">
  <div class="ca{' live' if CA_OK else ''}" data-ca>
    <span class="ca-label">CA</span>
    <code class="ca-addr" data-ca-addr>{addr}</code>
    <button type="button" class="ca-copy" data-ca-copy{'' if CA_OK else ' disabled'} aria-label="Copy the $FOURSEAT contract address">
      <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg><span>Copy</span></button>
  </div>
</div>'''

def contract():
    """Token page: no address here (it lives in the homepage hero only)."""
    xh = '@' + LINKS['x'].rstrip('/').rsplit('/', 1)[-1] if LINKS['x'] else 'X'
    return (f'<p class="note contract" data-contract><span data-when="soon"{" hidden" if CA_OK else ""}>The address will appear on the '
            f'<a href="/#ca">homepage</a> and on <a data-link="x" href="{LINKS["x"] or "#"}">{xh}</a>. Until then, treat any token using this name as fake.</span>'
            f'<span data-when="live"{"" if CA_OK else " hidden"}>$FOURSEAT on Robinhood Chain. The address is shown on the <a href="/#ca">homepage</a>.</span></p>')

def code(src, cls=''):
    lines = src.strip('\n').split('\n')
    body = ''.join(f'<span class="ln">{esc(l)}</span>\n' for l in lines)
    return (f'<div class="code {cls}"><div class="code-bar"><i class="dots" aria-hidden="true"><i></i><i></i><i></i></i>'
            f'<button type="button" class="copy">Copy</button></div><pre tabindex="0"><code>{body}</code></pre></div>')

def verdict():
    vm = ''.join(mascot(s) for s in SEATS)
    return (f'<div class="verdict idle" aria-live="polite"><div class="vm" aria-hidden="true">{vm}</div>'
            '<div><strong class="v-title"></strong><p class="v-text"></p></div></div>')

def shot(name, w, h, alt):
    lazy = '' if name == 'app' else ' loading="lazy"'
    return (f'<figure class="shot"><img src="/assets/shots/{name}.webp" width="{w}" height="{h}" alt="{esc(alt)}"'
            f'{lazy} decoding="async"></figure>')

def next_link(fid):
    f = next((f for f in FEATURES if f[0] == fid), None)
    if not f: sys.exit(f'Unknown feature in [[next {fid}]]')
    _, tone, name, text = f
    deco = faces('row') if tone == 'crew' else face(tone)
    return (f'<a class="next {tone}" href="/features/{fid}/"><span><small>Next</small><b>{name}</b></span>'
            f'{deco}<i class="arrow" aria-hidden="true">&rarr;</i></a>')

# ---------------------------------------------------------------- roadmap and changes (src/roadmap.json, src/changes.json)
DATA = os.path.join(HERE, 'src')
def _data(name):
    p = os.path.join(DATA, name)
    return json.load(open(p, encoding='utf8')) if os.path.exists(p) else None
ROADMAP = _data('roadmap.json')
CHANGES = _data('changes.json')
WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve']
def words(n): return WORDS[n] if n < len(WORDS) else str(n)
COLUMNS = [('flying', 'Flying', 'Being built now', 'scout'), ('next', 'Next', 'Starts when Flying lands', 'analyst'), ('later', 'Later', 'After that', 'risk')]

def _a(label, href):
    ext = href.startswith('http') or href.startswith('{{repo}}')
    rel = ' rel="noopener"' if ext else ''
    return f'<a href="{esc(href)}"{rel}>{esc(label)}</a>'

def status_chip(st):
    if st not in ROADMAP['statuses']: sys.exit(f'roadmap: unknown status {st!r}')
    return f'<span class="st st-{st}">{esc(ROADMAP["statuses"][st][0])}</span>'

def rm_legend():
    used = {i['status'] for i in ROADMAP['r1'] + ROADMAP['r2']}
    rows = ''.join(f'<li>{status_chip(k)}<span>{esc(v[1])}</span></li>' for k, v in ROADMAP['statuses'].items() if k in used)
    return f'<ul class="rm-legend">{rows}</ul>'

def _tally(items):
    """'Five are live, one is built.' in the order of the legend."""
    parts = []
    for k in ROADMAP['statuses']:
        n = sum(1 for i in items if i['status'] == k)
        if n: parts.append(f'{words(n).lower()} {"is" if n == 1 else "are"} {ROADMAP["statuses"][k][0].lower()}')
    if not parts: return ''
    text = parts[0] if len(parts) == 1 else ', '.join(parts[:-1]) + ' and ' + parts[-1]
    return text[0].upper() + text[1:] + '.'

def r1_summary():
    items = ROADMAP['r1']
    return f'{words(len(items))} items. {_tally(items)}'

def r2_summary():
    items = ROADMAP['r2']
    return f'{words(len(items))} items, in order, with no dates. {_tally(items)}'

def _links(links, lead='Check it'):
    if not links: return ''
    return f'<p class="rm-links"><span>{lead}</span>' + ''.join(_a(l, h) for l, h in links) + '</p>'

def roadmap1():
    out = ['<ul class="rm-done" data-reveal-group>']
    for i in ROADMAP['r1']:
        out.append(f'<li class="rm-card {i["tone"]}" id="r1-{i["id"]}"><div class="rm-top">{face(i["tone"] if i["tone"] in SEATS else "trader")}{status_chip(i["status"])}</div>'
                   f'<h3>{esc(i["title"])}</h3><p>{esc(i["body"])}</p>{_links(i["links"])}</li>')
    out.append('</ul>')
    return ''.join(out)

def roadmap2():
    out, n = ['<div class="rm-cols">'], 0
    for key, name, sub, tone in COLUMNS:
        items = [i for i in ROADMAP['r2'] if i['column'] == key]
        lis = []
        for i in items:
            n += 1
            lis.append(f'<li class="rm-item st-is-{i["status"]}" id="r2-{i["id"]}"><div class="rm-top"><span class="rm-n">{n:02d}</span>{status_chip(i["status"])}</div>'
                       f'<h4>{esc(i["title"])}</h4><p>{esc(i["body"])}</p>{_links(i["links"], "See it")}</li>')
        out.append(f'<section class="rm-col {tone}" aria-label="{name}" data-reveal><header>{face(tone)}<div><h3>{name}</h3><small>{sub}</small></div></header>'
                   f'<ol>{"".join(lis)}</ol></section>')
    out.append('</div>')
    return ''.join(out)

def changes_list():
    if not CHANGES: sys.exit('changes.json is missing')
    out = ['<ol class="log">']
    for c in CHANGES:
        proof = ''.join(_a(l, h) for l, h in c['proof'])
        if not proof: sys.exit(f'changes: {c["title"]!r} has no proof link')
        out.append(f'<li class="log-item {c.get("tone", "plain")}" id="{esc(c["id"])}"><time datetime="{esc(c["date"])}">{esc(day(c["date"]))}</time>'
                   f'<div class="log-body"><h3>{esc(c["title"])}</h3><p>{esc(c["body"])}</p><p class="rm-links"><span>Proof</span>{proof}</p></div></li>')
    out.append('</ol>')
    return ''.join(out)

def day(iso):
    y, m, d = (int(x) for x in iso.split('-'))
    return f'{d} {["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][m - 1]} {y}'

# ---------------------------------------------------------------- icons
ICON = {
    'github': 'M12 .3a12 12 0 0 0-3.8 23.4c.6.1.8-.3.8-.6v-2c-3.3.7-4-1.6-4-1.6-.6-1.4-1.4-1.8-1.4-1.8-1-.7.1-.7.1-.7 1.2.1 1.8 1.2 1.8 1.2 1 1.8 2.8 1.3 3.5 1 0-.8.4-1.3.7-1.6-2.7-.3-5.5-1.3-5.5-5.9 0-1.3.5-2.4 1.2-3.2 0-.3-.5-1.5.1-3.2 0 0 1-.3 3.3 1.2a11.5 11.5 0 0 1 6 0c2.3-1.5 3.3-1.2 3.3-1.2.6 1.7.2 2.9.1 3.2.8.8 1.2 1.9 1.2 3.2 0 4.6-2.8 5.6-5.5 5.9.5.4.9 1.1.9 2.2v3.3c0 .3.1.7.8.6A12 12 0 0 0 12 .3',
    'x': 'M14.2 10.2 23 0h-2.1l-7.6 8.8L7.3 0H.3l9.2 13.3L.3 24h2l8-9.3 6.4 9.3h7zm-2.8 3.3-1-1.3L3.1 1.6h3.2l6 8.5.9 1.3 7.8 11.1h-3.2z',
    'telegram': 'M11.9 0a12 12 0 1 0 0 24 12 12 0 0 0 0-24Zm5.6 8.2-1.9 9.1c-.1.6-.5.8-1.1.5l-3-2.2-1.4 1.4c-.2.2-.3.3-.6.3l.2-3.1 5.6-5c.2-.2 0-.3-.4-.1l-6.9 4.3-3-.9c-.6-.2-.7-.6.1-1l11.6-4.5c.5-.2 1 .1.8 1.2Z',
}
def icon(name): return f'<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="{ICON[name]}"/></svg>'
def social():
    return (f'<a class="round" data-link="github" href="{LINKS["github"] or "#"}" aria-label="Fourseat on GitHub" title="GitHub">{icon("github")}</a>'
            f'<a class="round" data-link="x" href="{LINKS["x"] or "#"}" aria-label="Fourseat on X" title="X">{icon("x")}</a>'
            f'<a class="round" data-link="telegram" href="{LINKS["telegram"] or "#"}" aria-label="Fourseat on Telegram" title="Telegram">{icon("telegram")}</a>')

LOGO = ('<svg class="logo" viewBox="0 0 32 32" aria-hidden="true"><circle class="t" cx="16" cy="16" r="7.2"/>'
        '<circle class="s s1" cx="7" cy="7" r="2.6"/><circle class="s s2" cx="25" cy="7" r="2.6"/>'
        '<circle class="s s3" cx="25" cy="25" r="2.6"/><circle class="s s4" cx="7" cy="25" r="2.6"/></svg>')

NAV = [('/how-it-works/', 'How it works'), ('/docs/', 'Docs'), ('/security/', 'Security'), ('/roadmap/', 'Roadmap'), ('/faq/', 'FAQ'), ('/token/', '$FOURSEAT')]

def feature_links():
    out = []
    for fid, tone, name, text in FEATURES:
        g = faces('mini') if tone == 'crew' else face(tone)
        out.append(f'<a href="/features/{fid}/" class="fl {tone}"><span class="fl-g">{g}</span><span><b>{name}</b><small>{text}</small></span></a>')
    return ''.join(out)

def header(path):
    cur = ' aria-current="page"'
    nav = ''.join(f'<a href="{h}"{cur if path == h else ""}>{n}</a>' for h, n in NAV)
    here = ' class="here"' if path.startswith('/features') else ''
    return f'''<a class="skip" href="#main">Skip to content</a>
<header class="bar" data-bar>
  <div class="bar-in">
    <a class="brand" href="/" aria-label="Fourseat home">{LOGO}<span>Fourseat</span></a>
    <nav class="nav" aria-label="Main">
      <details class="drop"><summary{here}>Features</summary><div class="menu">{feature_links()}<a class="all" href="/features/">See all features</a></div></details>
      {nav}
    </nav>
    <div class="act"><span class="social">{social()}</span><a class="btn btn-brass btn-sm" href="/docs/">Get started</a></div>
    <details class="burger"><summary aria-label="Menu"><i></i><i></i></summary>
      <div class="sheet"><div class="sheet-in">
        <div class="sheet-f">{feature_links()}</div>
        <div class="sheet-n">{nav}</div>
        <div class="sheet-foot"><span class="social">{social()}</span></div>
      </div></div>
    </details>
  </div>
</header>'''

def col(title, items):
    dlk = lambda dl: ' data-pons' if dl == 'pons' else (f' data-link="{dl}"' if dl else '')
    lis = ''.join(f'<li><a href="{h}"{dlk(dl)}>{n}</a></li>' for h, n, dl in items)
    return f'<div><h2>{title}</h2><ul>{lis}</ul></div>'

def footer():
    feats = [(f'/features/{f[0]}/', f[2], '') for f in FEATURES]
    learn = [('/how-it-works/', 'How it works', ''), ('/docs/', 'Docs', ''), ('/docs/#troubleshooting', 'Troubleshooting', ''), ('/faq/', 'FAQ', '')]
    proj = [('/token/', '$FOURSEAT', ''), ('/roadmap/', 'Roadmap', ''), (REPO, 'Source code', 'github'), (f'{REPO}/issues', 'Report a problem', 'github'),
            (f'{REPO}/commits/main', 'Latest changes', 'github'), (f'{REPO}/blob/main/LICENSE', 'MIT license', 'github')]
    trust = [('/security/', 'Security', ''), ('/risk/', 'Risk notice', ''), ('/privacy/', 'Privacy', ''), ('/terms/', 'Terms', '')]
    official = [(SITE + '/', 'fourseat.xyz', ''), (LINKS['x'] or '#', 'X', 'x'), (LINKS['telegram'] or '#', 'Telegram', 'telegram'),
                (BUY or LINKS['pons'] or 'https://ponsfamily.com', 'Pons', 'pons')]
    return f'''<footer class="foot">
  <div class="foot-in">
    <div class="sign"><a class="brand" href="/">{LOGO}<span>Fourseat</span></a>
      <p>Personal AI trading agents for Robinhood Chain. Open source. Runs on your own computer.</p>
      <div class="social">{social()}</div></div>
    <nav aria-label="Footer">{col("Features", feats)}{col("Learn", learn)}{col("Project", proj)}{col("Trust", trust)}{col("Official", official)}</nav>
  </div>
  <div class="peek" aria-hidden="true">{''.join(face(s) for s in SEATS)}</div>
  <div class="foot-fine"><p>New tokens are extremely risky and most lose nearly all of their value. Fourseat is experimental software. It is independent and not affiliated with Robinhood or Pons.</p></div>
</footer>'''

# ---------------------------------------------------------------- tag expansion
def tags(body, file):
    if '[[ca]]' in body and file != 'index.html':
        sys.exit(f'{file}: the CA block is only allowed on the homepage')
    body = (body.replace('[[fee]]', pay(0)).replace('[[most]]', f'{TIERS[-1]["off"]}%')
            .replace('[[tiers]]', tiers()).replace('[[ca]]', ca_block()).replace('[[contract]]', contract()).replace('[[verdict]]', verdict())
            .replace('[[feedata]]', esc(json.dumps({'bps': FEE_BPS, 'tiers': TIERS}))).replace('[[faces]]', faces()))
    if '[[roadmap' in body or '[[rm' in body or '[[r1' in body or '[[r2' in body:
        body = (body.replace('[[rmlegend]]', rm_legend()).replace('[[roadmap1]]', roadmap1()).replace('[[roadmap2]]', roadmap2())
                .replace('[[r1summary]]', r1_summary()).replace('[[r2summary]]', r2_summary()))
    if '[[changes]]' in body: body = body.replace('[[changes]]', changes_list())
    body = re.sub(r'\[\[face (\w+)(?: (\w+))?\]\]', lambda m: face(m.group(1), m.group(2) or ''), body)
    body = re.sub(r'\[\[mascot (\w+)\]\]', lambda m: figure(m.group(1)), body)
    body = re.sub(r'\[\[svg (\w+)\]\]', lambda m: mascot(m.group(1)), body)
    body = re.sub(r'\[\[shot ([\w-]+) (\d+) (\d+) \| ([^\]]+)\]\]', lambda m: shot(m.group(1), m.group(2), m.group(3), m.group(4).strip()), body)
    body = re.sub(r'\[\[code(\.[\w.]+)? \|\s([\s\S]+?)\]\]', lambda m: code(m.group(2), (m.group(1) or '').replace('.', ' ').strip()), body)
    body = re.sub(r'\[\[next ([\w-]+)\]\]', lambda m: next_link(m.group(1)), body)
    body = (body.replace('{{repo}}', REPO).replace('{{x}}', LINKS['x'] or '#').replace('{{tg}}', LINKS['telegram'] or '#')
            .replace('{{port}}', PORT).replace('{{updated}}', UPDATED))
    if '[[' in body or '{{' in body:
        sys.exit(f'{file}: unknown tag near {body[body.find("[[") if "[[" in body else body.find("{{"):][:60]!r}')
    return body

# ---------------------------------------------------------------- build
def vhash(path):
    return hashlib.sha256(open(path, 'rb').read()).hexdigest()[:10]

def main():
    if os.path.isdir(OUT): shutil.rmtree(OUT)
    shutil.copytree(STATIC, OUT, ignore=shutil.ignore_patterns('.DS_Store'))
    # scene module hash goes into site.js, then everything gets its own hash
    tv = vhash(os.path.join(OUT, 'assets/js/table.js'))
    sj = os.path.join(OUT, 'assets/js/site.js')
    js = open(sj, encoding='utf8').read()
    if '__TABLE_V__' not in js: sys.exit('site.js lost its __TABLE_V__ marker')
    open(sj, 'w', encoding='utf8').write(js.replace('__TABLE_V__', tv))
    V = {k: vhash(os.path.join(OUT, p)) for k, p in
         {'css': 'assets/css/site.css', 'site': 'assets/js/site.js', 'boot': 'assets/js/boot.js', 'cfg': 'config.js'}.items()}

    pages, urls = [], []
    for root, _, files in os.walk(SRC):
        for f in sorted(files):
            if f.endswith('.html'): pages.append(os.path.relpath(os.path.join(root, f), SRC))
    for rel in sorted(pages):
        src = open(os.path.join(SRC, rel), encoding='utf8').read()
        m = re.match(r'<!--\s*\ntitle: (.+)\ndescription: (.+)\n(?:class: (.+)\n)?-->\n', src)
        if not m: sys.exit(f'{rel} needs a title and description')
        title, desc, bodycls = m.group(1), m.group(2), (m.group(3) or '')
        stem = rel[:-5]
        if stem == 'index': path, out = '/', 'index.html'
        elif stem == '404': path, out = '/404', '404.html'
        elif stem.endswith('/index'): path, out = '/' + stem[:-5], stem + '.html'
        else: path, out = f'/{stem}/', f'{stem}/index.html'
        missing = path == '/404'
        if not missing: urls.append(SITE + path)
        body = tags(src[m.end():], rel)
        h1 = re.search(r'<h1[^>]*>(.+?)</h1>', body, re.S)
        alt = 'Fourseat: ' + re.sub(r'<[^>]+>', '', h1.group(1)).strip() if h1 else 'Fourseat'
        ld = ''
        if path == '/':
            about = {'@context': 'https://schema.org', '@graph': [
                {'@type': 'Organization', '@id': f'{SITE}/#org', 'name': 'Fourseat', 'url': f'{SITE}/', 'logo': f'{SITE}/icon-512.png',
                 'sameAs': [u for u in (REPO, LINKS['x'], LINKS['telegram']) if u]},
                {'@type': 'SoftwareApplication', 'name': 'Fourseat', 'url': f'{SITE}/', 'applicationCategory': 'FinanceApplication',
                 'operatingSystem': 'Any system with Node.js 22.18 or newer', 'license': f'{REPO}/blob/main/LICENSE',
                 'description': 'Personal AI trading agents for Robinhood Chain. Open source. Runs on your own computer.',
                 'offers': {'@type': 'Offer', 'price': '0', 'priceCurrency': 'USD'}, 'publisher': {'@id': f'{SITE}/#org'}}]}
            ld = f'\n<script type="application/ld+json">{json.dumps(about)}</script>'
        canon = '<meta name="robots" content="noindex">' if missing else f'<link rel="canonical" href="{SITE}{path}">\n<meta property="og:url" content="{SITE}{path}">'
        doc = f'''<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark">
<title>{esc(title)}</title>
<meta name="description" content="{esc(desc)}">
{canon}
<meta property="og:title" content="{esc(title)}">
<meta property="og:description" content="{esc(desc)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Fourseat">
<meta property="og:image" content="{SITE}/og-crew.jpg">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="{esc(alt)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:site" content="@fourseatxyz">
<meta name="twitter:title" content="{esc(title)}">
<meta name="twitter:description" content="{esc(desc)}">
<meta name="twitter:image" content="{SITE}/og-crew.jpg">
<meta name="theme-color" content="#0B0A08">
<link rel="icon" href="/favicon.ico" sizes="32x32">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/site.webmanifest">
<link rel="preload" href="/assets/fonts/inter-tight-var.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/assets/fonts/instrument-serif.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/assets/css/site.css?v={V['css']}">
<script src="/assets/js/boot.js?v={V['boot']}"></script>
<script src="/config.js?v={V['cfg']}"></script>
<script type="module" src="/assets/js/site.js?v={V['site']}"></script>{ld}
</head>
<body class="{esc(bodycls)}">
{header(path)}
<main id="main">
{body}
</main>
{footer()}
</body>
</html>
'''
        dest = os.path.join(OUT, out)
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        open(dest, 'w', encoding='utf8').write(doc)

    open(os.path.join(OUT, 'sitemap.xml'), 'w').write(
        '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        + '\n'.join(f'<url><loc>{u}</loc></url>' for u in sorted(urls)) + '\n</urlset>\n')
    open(os.path.join(OUT, 'robots.txt'), 'w').write(f'User-agent: *\nAllow: /\nSitemap: {SITE}/sitemap.xml\n')

    # every internal link must land on a file
    bad = []
    for root, _, files in os.walk(OUT):
        for f in files:
            if not f.endswith('.html'): continue
            txt = open(os.path.join(root, f), encoding='utf8').read()
            for href in re.findall(r'(?:href|src)="(/[^"#?]*)', txt):
                p = os.path.join(OUT, href.lstrip('/'))
                if href.endswith('/'): p = os.path.join(p, 'index.html')
                if not os.path.exists(p): bad.append(f'{os.path.relpath(os.path.join(root, f), OUT)} -> {href}')
            for sset in re.findall(r'srcset="([^"]+)"', txt):
                for part in sset.split(','):
                    u = part.strip().split(' ')[0]
                    if u.startswith('/') and not os.path.exists(os.path.join(OUT, u.lstrip('/'))): bad.append(f'{f} -> {u}')
            for hid in re.findall(r'href="(/[^"#]*)#([\w-]+)"', txt):
                p = os.path.join(OUT, hid[0].lstrip('/'), 'index.html') if hid[0] != '/' else os.path.join(OUT, 'index.html')
                if os.path.exists(p) and f'id="{hid[1]}"' not in open(p, encoding='utf8').read(): bad.append(f'{f} -> {hid[0]}#{hid[1]} (no anchor)')
    if bad: sys.exit('Broken internal links:\n  ' + '\n  '.join(sorted(set(bad))))
    print(f'Built {len(pages)} pages -> {OUT}  (CA {"set" if CA_OK else "coming soon"})')

if __name__ == '__main__':
    main()
