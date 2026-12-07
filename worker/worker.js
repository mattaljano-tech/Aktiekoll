/* Aktiekollen – Cloudflare Worker
   1) Hämtar sökträffar och kurshistorik från Yahoo Finance åt appen (med CORS).
   2) Sparar din journal och bevakningslista (KV) så att notiser kan skickas.
   3) Schemalagt: kollar dina öppna affärer var 15:e minut under börsdagen och
      skannar bevakningslistan efter stängning. Notiser skickas via ntfy.

   Endpoints:
     GET  /search?q=volvo                    -> [{symbol, name, exchange, type}]
     GET  /chart?symbol=VOLV-B.ST&range=3y   -> {symbol, name, currency, t, o, h, l, c, v}
     GET  /sync      (header X-Key)          -> {trades, watch, scan, savedAt}
     PUT  /sync      (header X-Key)          <- {trades, watch, appUrl}
     POST /test      (header X-Key)          -> skickar en testnotis
     POST /run?mode=intraday|evening (X-Key) -> kör en kontroll direkt

   Hemligheter (Settings -> Variables and secrets, typ Secret):
     SYNC_KEY    lång slumpad nyckel som du även skriver in i appen
     NTFY_TOPIC  ditt hemliga ntfy-ämne, t.ex. aktiekoll-k39fj2m8x
   Bindning: KV-namespace med namnet DB (se wrangler.toml).
*/
import '../app/analys.js';
const A = globalThis.Analys;

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const CACHE_SECONDS = 900;
const INDEX = '^OMX';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGINS || '*').split(',').map(s => s.trim());
    const allowOrigin = allowed.includes('*') ? '*' : (allowed.includes(origin) ? origin : allowed[0]);
    const cors = {
      'Access-Control-Allow-Origin': allowOrigin,
      'Access-Control-Allow-Methods': 'GET, PUT, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Key',
      'Vary': 'Origin'
    };
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    const json = (data, status = 200, cacheable = false) => new Response(JSON.stringify(data), {
      status, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': cacheable ? `public, max-age=${CACHE_SECONDS}` : 'no-store' }
    });

    try {
      /* ----- Privata endpoints, kräver nyckel ----- */
      if (['/sync', '/test', '/run'].includes(url.pathname)) {
        if (!env.SYNC_KEY || request.headers.get('X-Key') !== env.SYNC_KEY) return json({ error: 'Fel eller saknad nyckel' }, 401);
        if (!env.DB) return json({ error: 'KV-bindningen DB saknas i Workern' }, 500);
        if (url.pathname === '/sync' && request.method === 'GET') {
          const [state, scan] = await Promise.all([env.DB.get('state', 'json'), env.DB.get('scan', 'json')]);
          return json({ ...(state || { trades: [], watch: [] }), scan: scan || {} });
        }
        if (url.pathname === '/sync' && request.method === 'PUT') {
          const body = await request.json();
          const state = {
            trades: Array.isArray(body.trades) ? body.trades.slice(0, 500) : [],
            watch: Array.isArray(body.watch) ? body.watch.slice(0, 60) : [],
            appUrl: typeof body.appUrl === 'string' ? body.appUrl.slice(0, 200) : '',
            settings: { cash: +(body.settings && body.settings.cash) || 50000, riskPct: +(body.settings && body.settings.riskPct) || 1 },
            savedAt: new Date().toISOString()
          };
          await env.DB.put('state', JSON.stringify(state));
          return json({ ok: true, savedAt: state.savedAt });
        }
        if (url.pathname === '/test' && request.method === 'POST') {
          const state = await env.DB.get('state', 'json');
          await notify(env, { title: 'Aktiekollen är kopplad', msg: 'Testnotis. Härifrån kommer larm om dina affärer och nya köplägen.', prio: 3, tags: ['white_check_mark'], click: state && state.appUrl });
          return json({ ok: true });
        }
        if (url.pathname === '/run' && request.method === 'POST') {
          const mode = url.searchParams.get('mode') === 'evening' ? 'evening' : 'intraday';
          const res = mode === 'evening' ? await evening(env, true) : await intraday(env, true);
          return json({ ok: true, mode, ...res });
        }
        return json({ error: 'Okänd metod' }, 405);
      }

      /* ----- Öppna endpoints för kursdata, cachas ----- */
      const cache = caches.default;
      const cacheKey = new Request(url.toString(), { method: 'GET' });
      const hit = await cache.match(cacheKey);
      if (hit) { const r = new Response(hit.body, hit); Object.entries(cors).forEach(([k, v]) => r.headers.set(k, v)); return r; }

      let res;
      if (url.pathname === '/search') {
        const q = (url.searchParams.get('q') || '').trim().slice(0, 60);
        if (!q) return json({ error: 'Ange q' }, 400);
        const y = await yahoo(`https://query2.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=10&newsCount=0&listsCount=0&lang=sv-SE&region=SE`);
        const quotes = (y.quotes || [])
          .filter(x => x.symbol && ['EQUITY', 'ETF', 'INDEX'].includes(x.quoteType))
          .map(x => ({ symbol: x.symbol, name: x.longname || x.shortname || x.symbol, exchange: x.exchDisp || x.exchange || '', type: x.quoteType }))
          .sort((a, b) => (b.symbol.endsWith('.ST') ? 1 : 0) - (a.symbol.endsWith('.ST') ? 1 : 0));
        res = json(quotes, 200, true);
      } else if (url.pathname === '/chart') {
        const symbol = (url.searchParams.get('symbol') || '').trim();
        if (!/^[\^A-Za-z0-9.\-=]{1,20}$/.test(symbol)) return json({ error: 'Ogiltig symbol' }, 400);
        const range = ['5d', '1mo', '3mo', '6mo', '1y', '2y', '3y', '5y'].includes(url.searchParams.get('range')) ? url.searchParams.get('range') : '3y';
        res = json(await chart(symbol, range), 200, true);
      } else {
        return json({ ok: true, endpoints: ['/search?q=', '/chart?symbol=', '/sync', '/test', '/run'] });
      }
      ctx.waitUntil(cache.put(cacheKey, res.clone()));
      return res;
    } catch (e) {
      return json({ error: e.message }, e.status || 502);
    }
  },

  /* Schemalagda körningar (se triggers i wrangler.toml) */
  async scheduled(event, env, ctx) {
    if (!env.DB || !env.NTFY_TOPIC) return;
    if (event.cron === env.EVENING_CRON || event.cron.startsWith('40 ')) ctx.waitUntil(evening(env, false));
    else ctx.waitUntil(intraday(env, false));
  }
};

/* ---------- Yahoo ---------- */
async function yahoo(u) {
  const r = await fetch(u, { headers: { 'User-Agent': UA, 'Accept': 'application/json' } });
  if (!r.ok) { const e = new Error('Yahoo svarade ' + r.status); e.status = 502; throw e; }
  return r.json();
}
async function chart(symbol, range = '3y') {
  const y = await yahoo(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=1d&includePrePost=false&events=div%2Csplit`);
  const r = y.chart && y.chart.result && y.chart.result[0];
  if (!r) { const e = new Error((y.chart && y.chart.error && y.chart.error.description) || 'Ingen data för ' + symbol); e.status = 404; throw e; }
  const q = r.indicators.quote[0];
  const adj = r.indicators.adjclose && r.indicators.adjclose[0] && r.indicators.adjclose[0].adjclose;
  const f = adj ? q.close.map((c, i) => (c && adj[i]) ? adj[i] / c : 1) : null;
  const sc = a => f ? a.map((x, i) => x == null ? null : x * f[i]) : a;
  return {
    symbol: r.meta.symbol, name: r.meta.longName || r.meta.shortName || r.meta.symbol, currency: r.meta.currency, exchange: r.meta.exchangeName,
    price: r.meta.regularMarketPrice,
    t: r.timestamp || [], o: sc(q.open), h: sc(q.high), l: sc(q.low), c: sc(q.close), v: q.volume
  };
}

/* ---------- Notiser via ntfy ---------- */
async function notify(env, { title, msg, prio = 3, tags = [], click }) {
  if (!env.NTFY_TOPIC) throw new Error('NTFY_TOPIC saknas');
  const server = env.NTFY_SERVER || 'https://ntfy.sh';
  const r = await fetch(server, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ topic: env.NTFY_TOPIC, title, message: msg, priority: prio, tags, ...(click ? { click } : {}) })
  });
  if (!r.ok) throw new Error('ntfy svarade ' + r.status);
}

/* Stockholmstid: är börsen öppen (vardag 09:00–17:35)? */
function stockholmNow() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Stockholm', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date()).map(x => [x.type, x.value]));
  const mins = (+p.hour % 24) * 60 + (+p.minute);
  return { weekday: p.weekday, mins, open: !['Sat', 'Sun'].includes(p.weekday) && mins >= 9 * 60 && mins <= 17 * 60 + 35 };
}

const clickUrl = (state, symbol) => state && state.appUrl ? `${state.appUrl}?s=${encodeURIComponent(symbol)}` : undefined;
const openTrades = state => (state && state.trades || []).filter(t => t.exit == null && t.symbol && !String(t.symbol).startsWith('DEMO'));

/* Senaste kurs, högsta stängning och antal handelsdagar sedan köpet */
function quoteForTrade(d, trade) {
  const start = Date.parse(trade.date + 'T00:00:00Z') / 1000 + 86400;
  const closes = d.c.map((c, i) => [d.t[i], c]).filter(([t, c]) => c != null && t >= start);
  const all = d.c.filter(c => c != null);
  const price = d.price || all[all.length - 1];
  const highClose = Math.max(trade.entry, price, ...closes.map(x => x[1]));
  return { price, highClose, days: closes.length };
}

/* ---------- Under börsdagen: kolla öppna affärer ---------- */
async function intraday(env, force) {
  if (!force && !stockholmNow().open) return { skipped: 'Börsen är stängd' };
  const state = await env.DB.get('state', 'json');
  const trades = openTrades(state);
  if (!trades.length) return { checked: 0, sent: 0 };
  const flags = (await env.DB.get('flags', 'json')) || {};
  let sent = 0;
  for (const t of trades.slice(0, 30)) {
    try {
      const d = await chart(t.symbol, '3mo');
      const q = quoteForTrade(d, t);
      const res = A.tradeAlerts(t, q, flags[t.id] || {});
      flags[t.id] = res.flags;
      for (const a of res.alerts) {
        await notify(env, { title: a.title, msg: a.msg, prio: a.prio, tags: [a.id === 'stop' ? 'rotating_light' : a.id === 'time' ? 'hourglass' : 'chart_with_upwards_trend'], click: clickUrl(state, t.symbol) });
        sent++;
      }
    } catch (e) { /* hoppa över en aktie som inte gick att hämta */ }
  }
  await env.DB.put('flags', JSON.stringify(flags));
  return { checked: trades.length, sent };
}

/* ---------- Efter stängning: skanna bevakning + daglig sammanfattning ---------- */
async function evening(env, force) {
  const now = stockholmNow();
  if (!force && ['Sat', 'Sun'].includes(now.weekday)) return { skipped: 'Helg' };
  const state = (await env.DB.get('state', 'json')) || { trades: [], watch: [] };
  const prev = (await env.DB.get('scan', 'json')) || {};
  const settings = { cash: 50000, riskPct: 1, ...(state.settings || {}) };
  let idx = null; try { idx = await chart(INDEX, '3y'); } catch (e) { }
  const scan = {}, greens = [], warnings = [];

  const symbols = [...new Set([...(state.watch || []).map(w => w.symbol), ...openTrades(state).map(t => t.symbol)])].filter(s => s && !s.startsWith('DEMO')).slice(0, 30);
  for (const sym of symbols) {
    try {
      const d = await chart(sym, '3y');
      const a = A.analyze(d, idx, settings);
      scan[sym] = { light: a.verdict.light, title: a.verdict.title, risk: a.risk.score, price: a.price, at: new Date().toISOString().slice(0, 10) };
      const name = ((state.watch || []).find(w => w.symbol === sym) || {}).name || d.name || sym;
      if (a.verdict.light === 'gron' && (prev[sym] || {}).light !== 'gron') greens.push({ sym, name, a });
      const open = openTrades(state).find(t => t.symbol === sym);
      if (open && a.price < a.ma200 && (prev[sym] || {}).belowMa200 !== true) warnings.push({ sym, name, a });
      scan[sym].belowMa200 = a.price < a.ma200;
    } catch (e) { scan[sym] = { light: 'none', error: e.message, at: new Date().toISOString().slice(0, 10) }; }
  }
  await env.DB.put('scan', JSON.stringify(scan));

  const f2 = x => Number(x).toFixed(2).replace('.', ',');
  let sent = 0;
  for (const g of greens) {
    await notify(env, { title: `Köpläge: ${g.name}`, msg: `Alla villkor uppfyllda vid stängning ${f2(g.a.price)}. Stop loss ${f2(g.a.stop)}, mål 1 ${f2(g.a.target)}, ${g.a.position.shares} aktier. Riskbetyg ${g.a.risk.score}/10. Kontrollera fundamentan innan du köper.`, prio: 4, tags: ['green_circle'], click: clickUrl(state, g.sym) });
    sent++;
  }
  for (const w of warnings) {
    await notify(env, { title: `Trenden bruten: ${w.name}`, msg: `Stängde på ${f2(w.a.price)}, under MA200 (${f2(w.a.ma200)}). Upptrenden som affären byggde på finns inte längre. Överväg att sälja eller dra upp stop loss.`, prio: 4, tags: ['warning'], click: clickUrl(state, w.sym) });
    sent++;
  }

  /* Daglig sammanfattning av öppna affärer */
  const open = openTrades(state);
  if (open.length) {
    const lines = [];
    for (const t of open) {
      const s = scan[t.symbol]; if (!s || s.price == null) continue;
      const R0 = t.entry - (t.stop0 ?? t.stop);
      const r = R0 > 0 ? (s.price - t.entry) / R0 : 0;
      lines.push(`${t.name}: ${f2(s.price)} (${r >= 0 ? '+' : ''}${r.toFixed(1).replace('.', ',')}R), stop ${f2(t.stop)}`);
    }
    if (lines.length) { await notify(env, { title: `Dagens läge: ${open.length} öppna affärer`, msg: lines.join('\n'), prio: 2, tags: ['clipboard'], click: state.appUrl }); sent++; }
  }
  return { scanned: symbols.length, greens: greens.length, warnings: warnings.length, sent };
}
