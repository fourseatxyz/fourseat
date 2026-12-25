// Fourseat Pages worker: static site + pages.dev → fourseat.xyz redirect + @fourseatxyz_bot webhook (/api/tg).
// No AI calls and no user data kept. The bot sends fixed replies with link buttons, and /check <address>
// runs the app's seven checks on any Pons launch, read straight from Robinhood Chain.
const SITE = 'https://fourseat.xyz';
const BOT = 'fourseatxyz_bot';
const TG_LINKS = [
  [{ text: 'Open Fourseat', web_app: { url: SITE + '/' } }],
  [{ text: 'X', url: 'https://x.com/fourseatxyz' }, { text: 'Channel', url: 'https://t.me/fourseatxyz' }, { text: 'Chat', url: 'https://t.me/fourseatxyzchat' }],
  [{ text: 'How it works', url: SITE + '/how-it-works/' }, { text: 'GitHub', url: 'https://github.com/fourseatxyz/fourseat' }],
];
const TG_TEXT = {
  start: 'Personal AI trading agents for Robinhood Chain.\n\n' +
    'Four agents watch new Pons launches and trade within your limits. Open source, and it runs on your own computer.\n\n' +
    'Scout finds. Analyst argues. Risk refuses. Trader acts, but only when the others agree.\n\n' +
    'Try the seven checks on any Pons launch: /check followed by its address.\n\n' +
    'The only contract address is on fourseat.xyz. We never DM first.',
  checks: 'Seven checks on the chain before any model is asked: creator tax, creator share, largest holder, top ten, early wallets, real sells and repeat launchers.\n\nOne failure is a veto, whatever any model says.\n\nRun them on any Pons launch here: /check followed by its address.',
  start_app: 'You need Git and Node.js 22.18 or newer. No wallet or key is needed to try it.\n\ngit clone https://github.com/fourseatxyz/fourseat.git\ncd fourseat\nnpm install\nnpm start\n\nThe app opens at localhost:4663.',
  ca: 'The only contract address is on fourseat.xyz and x.com/fourseatxyz. Any other address is not ours.',
  links: 'Official links. Anything else is not us.',
  help: 'What I can do:\n\n/check <address>  the seven checks on any Pons launch\n/checks  what the seven checks are\n/install  run Fourseat on your computer\n/ca  where the official address is posted\n/links  official links',
};
TG_TEXT.install = TG_TEXT.start_app;

// ── /check: the seven gates of app/src/gates.ts, read from the chain the same way as holders.ts and launchers.ts ──

/** Wide log ranges (10M blocks a request) come from the official RPC. It often turns shared Worker addresses away, so it is tried a few times. */
const RPC = 'https://rpc.mainnet.chain.robinhood.com';
/** Plain calls, and logs in 2,000-block pieces, 20 to a batch. It is the fallback for the history when the official RPC is busy. */
const RPC_NARROW = 'https://robinhood.daybreak-rpc.network';
const NARROW_SPAN = 1_999;
const NARROW_BATCH = 20;
const EXPLORER = 'https://robinhoodchain.blockscout.com';
const FACTORY = '0x134216de473810945cd63d6c874e7a5c42e64ced';
const POOL_MANAGER = '0x8366a39cc670b4001a1121b8f6a443a643e40951';
const STATE_VIEW = '0xf3334192d15450cdd385c8b70e03f9a6bd9e673b';
/** Contracts that hold tokens for the protocol. They never count as holders (pons.ts PROTOCOL_WALLETS). */
const PROTOCOL_WALLETS = [
  POOL_MANAGER, '0x0000000000000000000000000000000000000000', '0x000000000000000000000000000000000000dead',
  '0xa147624fd91da5586ed01506ddf598888e7a4631', '0x18cdff81e5ae2a3ea6833f4b67450c6fdce6e980', '0xf4448c66031f84937c3393a046e003fc96fac03e',
];
/** The thresholds, the same numbers as GATE_LIMITS in the app. */
const LIMITS = { creatorTaxBps: 300, creatorShare: 0.10, largestHolder: 0.08, topTen: 0.35, earlyWallets: 0.20, minSells: 3, maxLaunchesPerWeek: 3 };
const TOTAL_SUPPLY = 1e9;
const BLOCKS_PER_SECOND = 10;
const EARLY_WINDOW_BLOCKS = 3 * BLOCKS_PER_SECOND;
const WEEK_BLOCKS = 7 * 24 * 3600 * BLOCKS_PER_SECOND;
/** The public RPC serves at most this many blocks of logs per request. */
const SPAN = 9_999_999;
/** Without the official RPC, a launch is looked for this many narrow batches back (about a day). */
const WALK_BATCHES = 21;
/** Above this many transfers a quick check would be too heavy for one reply. */
const MAX_TRANSFERS = 4_000;
/** Requests to the chain per check, well under the Worker's limit on outgoing requests. */
const RPC_BUDGET = 36;
const RPC_TIMEOUT_MS = 9_000;
const CHECK_DEADLINE_MS = 25_000;
/** One check per chat this often, and the same token is not read again within this time. */
const CHAT_GAP_S = 15;
const RESULT_TTL_S = 30;

const SIG = {
  transfer: '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
  launched: '0x842c5bda411a0e2bd89d5c6ff6127908991b5ace838b8ffea29341800846f331',
  hookOf: '0xc8d5d871', launches: '0xad091230', getSlot0: '0xc815641c', symbol: '0x95d89b41',
};

// keccak-256, only used for the pool id (pons.ts poolIdOf). 64-bit lanes as BigInt; one hash is a few hundred microseconds.
const KRC = [0x1n, 0x8082n, 0x800000000000808an, 0x8000000080008000n, 0x808bn, 0x80000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x8an, 0x88n, 0x80008009n, 0x8000000an, 0x8000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x800an, 0x800000008000000an, 0x8000000080008081n, 0x8000000000008080n, 0x80000001n, 0x8000000080008008n];
const KROT = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14];
const M64 = (1n << 64n) - 1n;
const rotl = (v, n) => n === 0 ? v : ((v << BigInt(n)) | (v >> BigInt(64 - n))) & M64;
function keccakF(A) {
  const C = new Array(5), B = new Array(25);
  for (let round = 0; round < 24; round++) {
    for (let x = 0; x < 5; x++) C[x] = A[x] ^ A[x + 5] ^ A[x + 10] ^ A[x + 15] ^ A[x + 20];
    for (let x = 0; x < 5; x++) {
      const d = C[(x + 4) % 5] ^ rotl(C[(x + 1) % 5], 1);
      for (let y = 0; y < 25; y += 5) A[x + y] ^= d;
    }
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) B[y + 5 * ((2 * x + 3 * y) % 5)] = rotl(A[x + 5 * y], KROT[x + 5 * y]);
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) A[x + 5 * y] = B[x + 5 * y] ^ ((B[(x + 1) % 5 + 5 * y] ^ M64) & B[(x + 2) % 5 + 5 * y]);
    A[0] ^= KRC[round];
  }
}
function keccak256(bytes) {
  const rate = 136, padded = new Uint8Array(Math.floor(bytes.length / rate + 1) * rate);
  padded.set(bytes); padded[bytes.length] ^= 0x01; padded[padded.length - 1] ^= 0x80;
  const A = new Array(25).fill(0n);
  for (let off = 0; off < padded.length; off += rate) {
    for (let i = 0; i < rate / 8; i++) {
      let lane = 0n;
      for (let b = 7; b >= 0; b--) lane = (lane << 8n) | BigInt(padded[off + i * 8 + b]);
      A[i] ^= lane;
    }
    keccakF(A);
  }
  let out = '0x';
  for (let i = 0; i < 4; i++) for (let b = 0; b < 8; b++) out += Number((A[i] >> BigInt(8 * b)) & 0xffn).toString(16).padStart(2, '0');
  return out;
}
const hexBytes = h => { const s = h.replace(/^0x/, ''); const u = new Uint8Array(s.length / 2); for (let i = 0; i < u.length; i++) u[i] = parseInt(s.substr(2 * i, 2), 16); return u; };
const word = h => h.replace(/^0x/, '').toLowerCase().padStart(64, '0');
const topicAddr = a => '0x' + word(a);
const fromTopic = t => '0x' + t.slice(-40).toLowerCase();
const hexNum = n => '0x' + n.toString(16);

/** pons.ts poolIdOf: ETH is currency0, the token currency1, fee 0, ticks spaced by 200. Other pair tokens are sorted by address. */
function poolIdOf(token, hook, pair) {
  const [c0, c1] = BigInt(pair) < BigInt(token) ? [pair, token] : [token, pair];
  return keccak256(hexBytes(word(c0) + word(c1) + word('0') + word((200).toString(16)) + word(hook)));
}

class ChainError extends Error {}
class Budget { constructor(n, deadline) { this.left = n; this.deadline = deadline; } }

/** One JSON-RPC batch. Each item is [method, params]; answers come back in the same order, errors as { error }. */
async function rpcBatch(budget, calls, url = RPC_NARROW, tries = 2) {
  let res = null;
  // A dropped connection or a busy answer is tried again, inside the same budget and deadline.
  for (let attempt = 0; attempt < tries; attempt++) {
    if (budget.left <= 0) throw new ChainError('budget');
    const wait = Math.min(RPC_TIMEOUT_MS, budget.deadline - Date.now());
    if (wait < 500) throw new ChainError('timeout');
    budget.left--;
    res = null;
    try {
      res = await fetch(url, {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(wait),
        body: JSON.stringify(calls.map(([method, params], id) => ({ jsonrpc: '2.0', id, method, params }))),
      });
    } catch (e) {
      if (e && e.name === 'TimeoutError') throw new ChainError('timeout');
    }
    if (res && (res.ok || (res.status !== 429 && res.status < 500))) break;
    if (attempt + 1 < tries) await new Promise(done => setTimeout(done, 500 * 2 ** attempt + Math.random() * 300));
  }
  if (!res) throw new ChainError('no connection');
  if (!res.ok) throw new ChainError('http ' + res.status);
  const list = await res.json().catch(() => null);
  if (!Array.isArray(list)) throw new ChainError('bad answer');
  const out = new Array(calls.length).fill({ error: { message: 'missing' } });
  for (const r of list) if (r && Number.isInteger(r.id) && r.id < calls.length) out[r.id] = 'result' in r ? { result: r.result } : { error: r.error || {} };
  return out;
}
/** The official RPC, three tries. null while it stays busy, so the caller can fall back. */
async function wide(budget, calls) {
  try {
    const out = await rpcBatch(budget, calls, RPC, 3);
    if (out.some(r => r.error && /429|too many requests|rate limit/i.test(String(r.error.message) + ' ' + r.error.code))) return null;
    return out;
  } catch (e) {
    if (e instanceof ChainError && e.message === 'budget') throw e;
    return null;
  }
}
const must = r => { if (r.error) throw new ChainError(String(r.error.message || 'rpc error')); return r.result; };
const call = (to, data) => ['eth_call', [{ to, data }, 'latest']];
const logsOf = (address, topics, from, to) => ['eth_getLogs', [{ address, topics, fromBlock: hexNum(from), toBlock: hexNum(to) }]];
const TOO_MANY = /too many|more than|results|limit|exceed|response size|narrow|range/i;

/** Transfers for a block range, split in halves while the RPC says a range holds too much. */
async function transfersIn(budget, token, from, to, out) {
  for (const [a, b] of spans(from, to)) {
    const [r] = await rpcBatch(budget, [logsOf(token, [SIG.transfer], a, b)], RPC, 3);
    if (r.error) {
      if (!TOO_MANY.test(String(r.error.message)) || b - a < 50) throw new ChainError(String(r.error.message || 'rpc error'));
      const mid = a + Math.floor((b - a) / 2);
      await transfersIn(budget, token, a, mid, out);
      await transfersIn(budget, token, mid + 1, b, out);
    } else {
      for (const l of r.result) out.push(l);
      if (out.length > MAX_TRANSFERS) throw new ChainError('too much history');
    }
  }
}
function spans(from, to) {
  const out = [];
  for (let a = from; a <= to; a += SPAN + 1) out.push([a, Math.min(to, a + SPAN)]);
  return out;
}

/** holders.ts HolderBook, in one pass over the full history. */
function holderStats(transfers, creator, launchBlock, hook) {
  const ignored = new Set([...PROTOCOL_WALLETS, hook.toLowerCase()]);
  const balance = new Map(), early = new Set();
  let buys = 0, sells = 0;
  for (const l of transfers) {
    if (!l.topics || l.topics.length < 3 || l.removed) continue;
    const from = fromTopic(l.topics[1]), to = fromTopic(l.topics[2]), value = BigInt(l.data === '0x' ? 0 : l.data), block = parseInt(l.blockNumber, 16);
    const fromCounted = !ignored.has(from), toCounted = !ignored.has(to);
    if (fromCounted) balance.set(from, (balance.get(from) || 0n) - value);
    if (toCounted) {
      balance.set(to, (balance.get(to) || 0n) + value);
      if (block <= launchBlock + EARLY_WINDOW_BLOCKS && to !== creator) early.add(to);
    }
    if (from === POOL_MANAGER && toCounted) buys++;
    if (to === POOL_MANAGER && fromCounted) sells++;
  }
  const share = raw => Number(raw) / 1e18 / TOTAL_SUPPLY;
  let holders = 0, earlyShare = 0;
  const others = [];
  for (const [who, raw] of balance) {
    const s = share(raw);
    if (s < 1e-9) continue;
    holders++;
    if (who !== creator) others.push(s);
    if (early.has(who)) earlyShare += s;
  }
  others.sort((a, b) => b - a);
  let topTenShare = 0;
  for (const s of others.slice(0, 10)) topTenShare += s;
  return { buys, sells, holders, creatorShare: Math.max(0, share(balance.get(creator) || 0n)), topHolderShare: others[0] || 0, topTenShare, earlyShare };
}

const pct = n => `${(n * 100).toFixed(1)}%`;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
/** gates.ts runGates, word for word. */
function runGates(l) {
  const g = LIMITS;
  return [
    { pass: l.creatorTaxBps <= g.creatorTaxBps, text: `Creator tax ${l.creatorTaxBps / 100}% (limit ${g.creatorTaxBps / 100}%)` },
    { pass: l.creatorShare <= g.creatorShare, text: `Creator holds ${pct(l.creatorShare)} (limit ${pct(g.creatorShare)})` },
    { pass: l.topHolderShare <= g.largestHolder, text: `Largest other wallet holds ${pct(l.topHolderShare)} (limit ${pct(g.largestHolder)})` },
    { pass: l.topTenShare <= g.topTen, text: `Top ten wallets hold ${pct(l.topTenShare)} (limit ${pct(g.topTen)})` },
    { pass: l.earlyShare <= g.earlyWallets, text: `Wallets from the first 3 seconds hold ${pct(l.earlyShare)} (limit ${pct(g.earlyWallets)})` },
    { pass: l.sells >= g.minSells, text: `${plural(l.sells, 'completed sell', 'completed sells')} on chain (need ${g.minSells})` },
    l.creatorLaunches === null
      ? { pass: null, text: `Creator launches this week could not be read right now (limit ${g.maxLaunchesPerWeek})` }
      : { pass: l.creatorLaunches <= g.maxLaunchesPerWeek, text: `Creator launched ${plural(l.creatorLaunches, 'token', 'tokens')} this week (limit ${g.maxLaunchesPerWeek})` },
  ];
}

/** A symbol is written by a stranger: letters, digits and a few marks only, so it can never become a link or a mention. */
function tidySymbol(hex) {
  let s = '';
  try {
    const h = hex.replace(/^0x/, '');
    const len = parseInt(h.slice(64, 128), 16);
    if (len > 0 && len < 200) s = new TextDecoder().decode(hexBytes(h.slice(128, 128 + 2 * len)));
  } catch { s = ''; }
  return s.normalize('NFKC').replace(/[^\p{L}\p{N} _-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 14) || 'UNNAMED';
}
const short = a => `${a.slice(0, 6)}…${a.slice(-4)}`;
function age(ms) {
  const m = Math.max(1, Math.round(ms / 60_000));
  if (m < 90) return plural(m, 'minute', 'minutes');
  const h = Math.round(m / 60);
  return h < 48 ? plural(h, 'hour', 'hours') : plural(Math.round(h / 24), 'day', 'days');
}

/**
 * Launch blocks of one creator over the past week, from the official RPC, which is the only one that reads a week in one go.
 * It is asked patiently, since it often turns shared Worker addresses away, and a creator's week is kept for ten minutes.
 * null if it could not be read before the deadline.
 */
async function creatorWeek(budget, creator, from, head) {
  const key = `${SITE}/__week/${creator}`;
  try {
    const hit = await caches.default.match(key);
    if (hit) { const v = await hit.json(); if (v.head >= head - 6000) return v.blocks; }
  } catch { /* no cache here */ }
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await wide(budget, [logsOf(FACTORY, [SIG.launched, null, topicAddr(creator)], from, head)]).catch(() => null);
    if (r && !r[0].error && Array.isArray(r[0].result)) {
      const blocks = r[0].result.filter(l => !l.removed).map(l => parseInt(l.blockNumber, 16));
      try { await caches.default.put(key, new Response(JSON.stringify({ head, blocks }), { headers: { 'cache-control': 'max-age=600' } })); } catch { /* fine */ }
      return blocks;
    }
    if (budget.deadline - Date.now() < 7_000 || budget.left < 4) break;
    await new Promise(done => setTimeout(done, 1_500 * (attempt + 1)));
  }
  return null;
}

/**
 * Without the official RPC: read the token's transfers and the factory's launches backwards from the head,
 * in narrow batches, until the launch of this token turns up. Two batches are in flight at a time.
 */
async function walkBack(budget, token, head) {
  const out = [];
  let launch = null;
  for (let w = 0; w < WALK_BATCHES && !launch; w += 2) {
    const windows = [];
    for (let k = w; k < Math.min(w + 2, WALK_BATCHES); k++) {
      const top = head - k * NARROW_BATCH * (NARROW_SPAN + 1);
      if (top < 0) break;
      const calls = [];
      for (let i = 0; i < NARROW_BATCH; i++) {
        const to = top - i * (NARROW_SPAN + 1), from = Math.max(0, to - NARROW_SPAN);
        if (to < 0) break;
        calls.push(['eth_getLogs', [{ address: [token, FACTORY], topics: [[SIG.transfer, SIG.launched]], fromBlock: hexNum(from), toBlock: hexNum(to) }]]);
      }
      windows.push(calls);
    }
    if (!windows.length) break;
    const answers = await Promise.all(windows.map(calls => rpcBatch(budget, calls, RPC_NARROW, 3)));
    for (const batch of answers) for (const r of batch) {
      for (const l of must(r)) {
        if (l.removed) continue;
        const addr = String(l.address).toLowerCase();
        if (addr === token) { out.push(l); if (out.length > MAX_TRANSFERS) throw new ChainError('too much history'); }
        else if (addr === FACTORY && l.topics[0] === SIG.launched && l.topics[1] && fromTopic(l.topics[1]) === token) launch = l;
      }
    }
  }
  if (!launch) return null;
  const at = parseInt(launch.blockNumber, 16);
  const n = l => parseInt(l.blockNumber, 16) * 1e5 + parseInt(l.logIndex, 16);
  return { launch, transfers: out.filter(l => parseInt(l.blockNumber, 16) >= at).sort((x, y) => n(x) - n(y)) };
}

/** The seven checks for one token. Returns { text, token, partial } or throws ChainError. */
async function checkToken(token) {
  const budget = new Budget(RPC_BUDGET, Date.now() + CHECK_DEADLINE_MS);
  const firstCalls = [['eth_blockNumber', []], call(FACTORY, SIG.hookOf + word(token)), call(token, SIG.symbol)];
  const [headR, hookR, symR] = await rpcBatch(budget, firstCalls).catch(e => {
    if (e instanceof ChainError && e.message === 'budget') throw e;
    return rpcBatch(budget, firstCalls, RPC, 2);
  });
  const head = parseInt(must(headR), 16);
  const hookWord = hookR.error ? '' : String(hookR.result || '');
  const hook = hookWord.length >= 66 ? fromTopic(hookWord.slice(0, 66)) : '';
  if (!hook || /^0x0{40}$/.test(hook)) return { text: `${short(token)} is not a Pons launch on Robinhood Chain, so there is nothing to check.` };
  const symbol = symR.error ? 'UNNAMED' : tidySymbol(String(symR.result || ''));

  // The launch event names the creator, the pair token and the launch block. One wide read gets it with the whole history.
  let launch = null, transfers = null;
  const from = Math.max(0, head - SPAN);
  const w = await wide(budget, [logsOf(FACTORY, [SIG.launched, topicAddr(token)], from, head), logsOf(token, [SIG.transfer], from, head)]);
  if (w && !w[0].error) {
    launch = w[0].result.filter(l => !l.removed)[0] || null;
    if (!launch) return { text: `$${symbol} is a Pons token, but it launched more than ten days ago. The checks are made for new launches.` };
    if (!w[1].error) {
      transfers = w[1].result.filter(l => !l.removed);
      if (transfers.length > MAX_TRANSFERS) throw new ChainError('too much history');
    } else {
      transfers = [];
      await transfersIn(budget, token, parseInt(launch.blockNumber, 16), head, transfers);
    }
  } else {
    const found = await walkBack(budget, token, head);
    if (!found) return { text: `$${symbol} launched too long ago for a quick check right now. The checks are made for new launches.` };
    ({ launch, transfers } = found);
  }
  const launchBlock = parseInt(launch.blockNumber, 16);
  const creator = fromTopic(launch.topics[2]), pair = fromTopic(launch.topics[3]);
  const poolId = poolIdOf(token, hook, pair);

  const weekFrom = Math.max(0, head - WEEK_BLOCKS);
  const [[recR, slotR, blockR], mine] = await Promise.all([
    rpcBatch(budget, [call(hook, SIG.launches + word(poolId)), call(STATE_VIEW, SIG.getSlot0 + word(poolId)), ['eth_getBlockByNumber', [hexNum(launchBlock), false]]]),
    creatorWeek(budget, creator, weekFrom, head),
  ]);
  const slot = String(must(slotR));
  if (slot.length < 66 || /^0x0{64}/.test(slot)) return { text: `$${symbol} is a Pons token, but its pool does not have the shape Fourseat trades, so the checks cannot be read.` };
  const rec = String(must(recR)).replace(/^0x/, '');
  const creatorTaxBps = parseInt(rec.slice(6 * 64, 7 * 64), 16);
  // launchers.ts count: launches by this creator in the past week, this one included. null when the week could not be read.
  let creatorLaunches = null;
  if (mine) {
    const blocks = new Set(mine);
    blocks.add(launchBlock);
    creatorLaunches = 0;
    for (const b of blocks) if (b >= head - WEEK_BLOCKS) creatorLaunches++;
  }
  const launchedAt = blockR.result && blockR.result.timestamp ? parseInt(blockR.result.timestamp, 16) * 1000 : 0;

  const stats = holderStats(transfers, creator, launchBlock, hook);
  const gates = runGates({ ...stats, creatorTaxBps, creatorLaunches });
  const failed = gates.filter(g => g.pass === false).length, unread = gates.filter(g => g.pass === null).length;
  const lines = [
    `$${symbol}  ${short(token)}`,
    `Pons launch${launchedAt ? `, ${age(Date.now() - launchedAt)} old` : ''}, ${plural(stats.holders, 'holder', 'holders')}. Read from Robinhood Chain at block ${head.toLocaleString('en-US')}.`,
    '',
    ...gates.map(g => `${g.pass === null ? '?' : g.pass ? '✓' : '✗'} ${g.text}`),
    '',
    failed
      ? `Veto. ${failed} of 7 checks failed, and one is enough.`
      : unread
        ? 'Six checks passed. The seventh could not be read just now, so this is not a full pass. Please try again in a minute.'
        : 'Passed all seven. In the app that only opens the table: Analyst and Risk still have to agree before any trade.',
  ];
  return { text: lines.join('\n'), token, partial: !!unread };
}

const CHAIN_TROUBLE = {
  'too much history': 'This token has more history than a quick check can read. The checks are made for new launches, and the app reads them as they happen.',
  budget: 'This token needs more reads than a quick check allows. Please try a newer launch.',
  'http 429': 'The chain is busy right now. Please try again in a minute.',
};

/** Rate limits live in the edge cache (per data center) and in memory, so a burst of commands costs one chain read. */
const seen = new Map();
async function limited(key, ttl) {
  const now = Date.now();
  if ((seen.get(key) || 0) > now) return true;
  seen.set(key, now + ttl * 1000);
  if (seen.size > 5000) for (const [k, until] of seen) if (until <= now) seen.delete(k);
  try {
    const url = `${SITE}/__limit/${encodeURIComponent(key)}`;
    if (await caches.default.match(url)) return true;
    await caches.default.put(url, new Response('1', { headers: { 'cache-control': `max-age=${ttl}` } }));
  } catch { /* no cache here: memory only */ }
  return false;
}
async function cached(key) {
  try { const r = await caches.default.match(`${SITE}/__check/${key}`); return r ? await r.text() : null; } catch { return null; }
}
async function remember(key, text) {
  try { await caches.default.put(`${SITE}/__check/${key}`, new Response(text, { headers: { 'cache-control': `max-age=${RESULT_TTL_S}` } })); } catch { /* fine */ }
}

/** The reply to /check. Never throws. */
async function checkReply(arg, chatId) {
  const m = (arg || '').match(/0x[0-9a-fA-F]{40}\b/);
  if (!m) return { text: 'Send /check followed by a token address, for example:\n/check 0xB0EedCC29fe05461E82A5dC5B6e1bC692cb4Faaa' };
  const token = m[0].toLowerCase();
  const hit = await cached(token);
  if (hit) return { text: hit, token };
  if (await limited('chat:' + chatId, CHAT_GAP_S)) return { limited: true, text: `One check every ${CHAT_GAP_S} seconds per chat. Please try again in a moment.` };
  try {
    const out = await checkToken(token);
    if (!out.partial) await remember(token, out.text);
    return out;
  } catch (e) {
    const why = e instanceof ChainError ? e.message : 'error';
    return { text: CHAIN_TROUBLE[why] || 'The chain did not answer in time. Please try again in a minute.', why: String(e instanceof ChainError ? e.message : (e && e.stack) || e).slice(0, 300) };
  }
}

async function tg(env, req, ctx) {
  if (req.method !== 'POST' || !env.TG_TOKEN || !env.TG_SECRET || req.headers.get('x-telegram-bot-api-secret-token') !== env.TG_SECRET) return new Response('no', { status: 403 });
  const dry = req.headers.get('x-fourseat-dry-run') === '1';   // returns the reply instead of sending it; needs the secret above
  const u = await req.json().catch(() => null);
  const m = u && u.message;
  if (!m || !m.chat) return new Response('ok');
  const text = typeof m.text === 'string' ? m.text.trim() : '';
  const parsed = text.match(new RegExp(`^/([a-z_]+)(?:@${BOT})?(?:\\s+([\\s\\S]*))?$`, 'i'));
  const other = /^\/[a-z_]+@\w+/i.test(text) && !new RegExp(`^/[a-z_]+@${BOT}\\b`, 'i').test(text);   // a command for another bot
  const cmd = parsed && !other ? parsed[1].toLowerCase() : null;
  const isPrivate = m.chat.type === 'private';
  const known = cmd === 'check' || (cmd && TG_TEXT[cmd]);
  if (!isPrivate && !known) return new Response(dry ? JSON.stringify({ silent: true }) : 'ok');   // groups: commands only

  const send = async () => {
    let reply, why, markup = isPrivate ? TG_LINKS : TG_LINKS.slice(1);   // web_app buttons work in private chats only
    if (cmd === 'check') {
      const r = await checkReply(parsed[2], m.chat.id);
      if (r.limited && !isPrivate) return { silent: true };   // no rate-limit chatter in groups
      reply = r.text; why = r.why;
      if (r.token) markup = [[{ text: 'Token on the explorer', url: `${EXPLORER}/token/${r.token}` }], ...markup.slice(isPrivate ? 1 : 0)];
    } else reply = TG_TEXT[known ? cmd : 'start'];
    const body = { chat_id: m.chat.id, text: reply, reply_markup: { inline_keyboard: markup }, link_preview_options: { is_disabled: true } };
    if (m.message_thread_id && m.is_topic_message) body.message_thread_id = m.message_thread_id;
    if (cmd === 'check' && !isPrivate && m.message_id) body.reply_parameters = { message_id: m.message_id, allow_sending_without_reply: true };
    if (dry) return why ? { ...body, why } : body;   // the reason is shown to the dry run only
    await fetch(`https://api.telegram.org/bot${env.TG_TOKEN}/sendMessage`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }).catch(() => {});
    return null;
  };
  if (dry) return new Response(JSON.stringify(await send()), { headers: { 'content-type': 'application/json' } });
  // Answer Telegram at once; a chain read can take a few seconds.
  if (ctx && ctx.waitUntil) ctx.waitUntil(send().catch(() => {}));
  else await send().catch(() => {});
  return new Response('ok');
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (url.pathname === '/api/tg') return tg(env, req, ctx);
    if (env.REDIRECT === '1' && url.hostname.endsWith('.pages.dev')) return Response.redirect(SITE + url.pathname + url.search, 301);
    return env.ASSETS.fetch(req);
  },
};
