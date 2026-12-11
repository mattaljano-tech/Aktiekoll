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
     GET  /vapid                             -> publik nyckel för pushnotiser
     POST /push/subscribe   (header X-Key)   <- prenumeration från webbläsaren
     POST /run?mode=intraday|evening|screen|morning (X-Key) -> kör en kontroll direkt
     GET  /market                            -> världsbörserna + screenerns fynd
     GET  /news?q=Volvo                      -> nyheter (Google Nyheter), utan q: marknaden

   Hemligheter (Settings -> Variables and secrets, typ Secret):
     SYNC_KEY    lång slumpad nyckel som du även skriver in i appen
     NTFY_TOPIC  ditt hemliga ntfy-ämne, t.ex. aktiekoll-k39fj2m8x
     NTFY_TOKEN  åtkomsttoken från ditt ntfy.sh-konto (rekommenderas, annars blir det lätt fel 429)
     eller TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID för att få notiserna i Telegram i stället
     GEMINI_KEY  (valfri) API-nyckel från Google AI Studio. Ger sammanfattade pressmeddelanden, teman och heta teman.
   Bindning: KV-namespace med namnet DB (se wrangler.jsonc).
   Felsökning: GET /status visar börslistan, AI-modellen, heta teman och senaste felen.
*/
import '../app/analys.js';
import { UNIVERSE, MARKETS, NEWS_QUERIES } from './universe.js';
import { vapidKeys, sendPush } from './webpush.js';
import { classify, shortName, DIR_TXT } from './newsrules.js';
import { fetchListing, pickUniverse, buildMatcher, nameKey } from './listing.js';
import { digestReleases, mapThemes, hotThemes, THEMES } from './ai.js';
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
      status, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': cacheable ? `public, max-age=${cacheable === true ? CACHE_SECONDS : cacheable}` : 'no-store' }
    });

    try {
      if (url.pathname === '/vapid') {
        if (!env.DB) return json({ error: 'KV-bindningen DB saknas' }, 500);
        return json({ key: (await vapidKeys(env.DB)).pub });
      }
      /* ----- Privata endpoints, kräver nyckel ----- */
      if (['/sync', '/test', '/run', '/push/subscribe', '/push/unsubscribe', '/alerts'].includes(url.pathname)) {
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
            settings: { cash: +(body.settings && body.settings.cash) || 50000, riskPct: +(body.settings && body.settings.riskPct) || 1, mode: ['strikt', 'balans', 'aktiv'].includes(body.settings && body.settings.mode) ? body.settings.mode : 'strikt' },
            savedAt: new Date().toISOString()
          };
          await env.DB.put('state', JSON.stringify(state));
          return json({ ok: true, savedAt: state.savedAt });
        }
        if (url.pathname === '/push/subscribe' && request.method === 'POST') {
          const sub = await request.json();
          if (!sub || !sub.endpoint || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) return json({ error: 'Ogiltig prenumeration' }, 400);
          const subs = ((await env.DB.get('subs', 'json')) || []).filter(x => x.endpoint !== sub.endpoint);
          subs.push({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, added: new Date().toISOString() });
          await env.DB.put('subs', JSON.stringify(subs.slice(-10)));
          return json({ ok: true, devices: subs.length });
        }
        if (url.pathname === '/push/unsubscribe' && request.method === 'POST') {
          const { endpoint } = await request.json();
          const subs = ((await env.DB.get('subs', 'json')) || []).filter(x => x.endpoint !== endpoint);
          await env.DB.put('subs', JSON.stringify(subs));
          return json({ ok: true, devices: subs.length });
        }
        if (url.pathname === '/alerts') {
          return json((await env.DB.get('newsAlerts', 'json')) || []);
        }
        if (url.pathname === '/test' && request.method === 'POST') {
          const state = await env.DB.get('state', 'json');
          await notify(env, { title: 'Aktiekollen är kopplad', msg: 'Testnotis. Härifrån kommer larm om dina affärer och nya köplägen.', prio: 3, tags: ['white_check_mark'], click: state && state.appUrl });
          return json({ ok: true });
        }
        if (url.pathname === '/run' && request.method === 'POST') {
          const mode = ['evening', 'screen', 'morning', 'news', 'universe', 'themes', 'hot'].includes(url.searchParams.get('mode')) ? url.searchParams.get('mode') : 'intraday';
          const res = mode === 'universe' ? await refreshUniverse(env) : mode === 'themes' ? await fillThemes(env) : mode === 'hot' ? await updateHotThemes(env) : mode === 'news' ? await scanNews(env, null, true) : mode === 'evening' ? await evening(env, true) : mode === 'screen' ? await screenBatch(env, null, true, 36) : mode === 'morning' ? await morning(env, true) : await intraday(env, true);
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
          .map(x => ({ symbol: x.symbol, name: x.longname || x.shortname || x.symbol, exchange: x.exchDisp || x.exchange || '', type: x.quoteType, sector: x.sectorDisp || x.sector || '' }))
          .sort((a, b) => (b.symbol.endsWith('.ST') ? 1 : 0) - (a.symbol.endsWith('.ST') ? 1 : 0));
        res = json(quotes, 200, true);
      } else if (url.pathname === '/chart') {
        const symbol = (url.searchParams.get('symbol') || '').trim();
        if (!/^[\^A-Za-z0-9.\-=]{1,20}$/.test(symbol)) return json({ error: 'Ogiltig symbol' }, 400);
        const range = ['5d', '1mo', '3mo', '6mo', '1y', '2y', '3y', '5y'].includes(url.searchParams.get('range')) ? url.searchParams.get('range') : '3y';
        res = json(await chart(symbol, range), 200, true);
      } else if (url.pathname === '/market') {
        res = json(await market(env), 200, 120); // screenerns fynd ändras ofta, cacha bara 2 min
      } else if (url.pathname === '/events') {
        const symbol = (url.searchParams.get('symbol') || '').trim();
        if (!/^[\^A-Za-z0-9.\-=]{1,20}$/.test(symbol)) return json({ error: 'Ogiltig symbol' }, 400);
        const ev = await getEvents(env, symbol);
        res = json(ev, 200, ev.ok ? 43200 : 600);
      } else if (url.pathname === '/cats') {
        res = json((await env.DB.get('cats', 'json')) || {}, 200, 300);
      } else if (url.pathname === '/status') {
        const [meta, tmap, hot, model, U] = await Promise.all([getMeta(env), env.DB.get('tmap', 'json'), env.DB.get('hot', 'json'), env.DB.get('aiModel', 'json'), getUni(env)]);
        const { prSeen, bad, ...m } = meta;
        return json({ version: 'aiproxy-1', aiProxy: !!env.AIPROXY, ai: !!env.GEMINI_KEY, model: model && model.name, universe: U.syms.length, universeFromYahoo: !!U.fetchedAt, themesMapped: tmap ? Object.keys(tmap).length : 0, hot: hot && hot.items, releasesSeen: (prSeen || []).length, ...m, nasdaq: NEWS_LOG });
      } else if (url.pathname === '/universe') {
        { const U = await getUni(env); res = json({ count: U.syms.length, fromYahoo: !!U.fetchedAt, updated: U.fetchedAt || null, list: U.list }, 200, 600); }
      } else if (url.pathname === '/sector') {
        const symbol = (url.searchParams.get('symbol') || '').trim();
        if (!/^[\^A-Za-z0-9.\-=]{1,20}$/.test(symbol)) return json({ error: 'Ogiltig symbol' }, 400);
        const secMap = (await env.DB.get('sectors', 'json')) || {};
        let sec = secMap[symbol];
        if (sec === undefined) { sec = await getSector(env, symbol); if (sec !== null) { secMap[symbol] = sec; await env.DB.put('sectors', JSON.stringify(secMap)); } }
        const scr = (await env.DB.get('screen', 'json')) || { items: {} };
        const st = sec ? sectorStats(scr.items, secMap)[sec] : null;
        const members = sec ? Object.entries(scr.items).filter(([s]) => secMap[s] === sec).map(([s, x]) => ({ sym: s, name: x.name, aboveMa50: x.aboveMa50, ret20: x.ret20 })).sort((a, b) => b.ret20 - a.ret20) : [];
        res = json({ name: sec || null, n: st ? st.n : 0, breadth: st ? st.breadth : null, mom: st ? st.mom : null, members: members.slice(0, 12) }, 200, 1800);
      } else if (url.pathname === '/news') {
        const q = (url.searchParams.get('q') || '').trim().slice(0, 80);
        const list = q ? await news(q, 8) : await marketNews();
        if (url.searchParams.get('debug')) return json({ count: list.length, sources: NEWS_LOG, first: list.slice(0, 3) });
        res = json(list, 200, list.length > 0);
      } else {
        return json({ ok: true, endpoints: ['/search?q=', '/chart?symbol=', '/market', '/news?q=', '/sync', '/test', '/run'] });
      }
      ctx.waitUntil(cache.put(cacheKey, res.clone()));
      return res;
    } catch (e) {
      return json({ error: e.message }, e.status || 502);
    }
  },

  /* Schemalagda körningar (se triggers i wrangler.toml) */
  async scheduled(event, env, ctx) {
    if (!env.DB) return;
    if (event.cron === env.EVENING_CRON || event.cron.startsWith('40 ')) ctx.waitUntil(evening(env, false));
    else ctx.waitUntil(intraday(env, false));
  }
};

/* ---------- Yahoo ---------- */
async function yahoo(u) {
  const r = await fetch(u, { headers: { 'User-Agent': UA, 'Accept': 'application/json' } });
  if (!r.ok) { const e = new Error('Yahoo svarade ' + r.status); e.status = r.status === 404 ? 404 : 502; throw e; }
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

/* ---------- Rapportdatum och X-dag från Yahoo (kräver cookie och crumb) ---------- */
async function yahooAuth(env, refresh) {
  if (!refresh && env.DB) { const c = await env.DB.get('yCrumb', 'json'); if (c && Date.now() - c.at < 12 * 3600e3) return c; }
  const r1 = await fetch('https://fc.yahoo.com', { headers: { 'User-Agent': UA }, redirect: 'manual' });
  const raw = (r1.headers.getSetCookie ? r1.headers.getSetCookie() : [r1.headers.get('set-cookie') || '']).join(',');
  const cookie = (raw.match(/A3=[^;]+/) || raw.match(/^[^;,]+/) || [''])[0];
  const r2 = await fetch('https://query1.finance.yahoo.com/v1/test/getcrumb', { headers: { 'User-Agent': UA, Cookie: cookie } });
  const crumb = r2.ok ? (await r2.text()).trim() : '';
  if (!crumb || crumb.length > 40 || crumb.includes('<')) throw new Error('Fick ingen crumb från Yahoo (' + r2.status + ')');
  const c = { crumb, cookie, at: Date.now() };
  if (env.DB) await env.DB.put('yCrumb', JSON.stringify(c));
  return c;
}
async function getEvents(env, symbol) {
  const key = 'ev:' + symbol;
  if (env.DB) { const hit = await env.DB.get(key, 'json'); if (hit && Date.now() - hit.at < 24 * 3600e3) return hit; }
  let out = { earnings: null, exDiv: null, at: Date.now() };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const a = await yahooAuth(env, attempt > 0);
      const r = await fetch(`https://query2.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=calendarEvents&crumb=${encodeURIComponent(a.crumb)}`, { headers: { 'User-Agent': UA, Cookie: a.cookie } });
      if (r.status === 401 || r.status === 403) continue;
      const j = await r.json();
      const ce = j.quoteSummary && j.quoteSummary.result && j.quoteSummary.result[0] && j.quoteSummary.result[0].calendarEvents;
      if (ce) {
        const ed = ce.earnings && ce.earnings.earningsDate && ce.earnings.earningsDate[0];
        out = { earnings: ed && ed.raw ? ed.raw * 1000 : null, exDiv: ce.exDividendDate && ce.exDividendDate.raw ? ce.exDividendDate.raw * 1000 : null, at: Date.now(), ok: true };
      }
      break;
    } catch (e) { out.error = e.message; }
  }
  if (env.DB) await env.DB.put(key, JSON.stringify(out), { expirationTtl: 3 * 86400 });
  return out;
}

/* ---------- Bransch (sektor) från Yahoo, sparas länge ---------- */
const SECTOR_SV = { 'Industrials': 'Industri', 'Financial Services': 'Finans', 'Technology': 'Teknik', 'Healthcare': 'Hälsovård', 'Consumer Cyclical': 'Sällanköpsvaror', 'Consumer Defensive': 'Dagligvaror', 'Real Estate': 'Fastigheter', 'Basic Materials': 'Råvaror', 'Communication Services': 'Telekom och media', 'Energy': 'Energi', 'Utilities': 'Kraft och energiförsörjning' };
async function getSector(env, symbol) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const a = await yahooAuth(env, attempt > 0);
      const r = await fetch(`https://query2.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=assetProfile&crumb=${encodeURIComponent(a.crumb)}`, { headers: { 'User-Agent': UA, Cookie: a.cookie } });
      if (r.status === 401 || r.status === 403) continue;
      const j = await r.json();
      const ap = j.quoteSummary && j.quoteSummary.result && j.quoteSummary.result[0] && j.quoteSummary.result[0].assetProfile;
      return ap && ap.sector ? (SECTOR_SV[ap.sector] || ap.sector) : '';
    } catch (e) { }
  }
  return null;
}
/* Branschens läge räknat på de skannade aktierna: andel över MA50 och snittavkastning senaste månaden */
function sectorStats(items, secMap) {
  const g = {};
  for (const [sym, x] of Object.entries(items || {})) {
    const sec = secMap[sym]; if (!sec || x.aboveMa50 == null) continue;
    (g[sec] = g[sec] || []).push(x);
  }
  const out = {};
  for (const [sec, arr] of Object.entries(g)) out[sec] = { name: sec, n: arr.length, breadth: arr.filter(x => x.aboveMa50).length / arr.length, mom: arr.reduce((s, x) => s + (x.ret20 || 0), 0) / arr.length };
  return out;
}

/* ---------- Notiser: pushnotiser i appen, annars Telegram eller ntfy ---------- */
async function notify(env, opts) {
  const subs = env.DB ? ((await env.DB.get('subs', 'json')) || []) : [];
  if (subs.length) {
    const keys = await vapidKeys(env.DB);
    let ok = 0; const keep = [];
    for (const sub of subs) {
      try {
        const st = await sendPush(sub, { title: opts.title, body: opts.msg, url: opts.click || '/', prio: opts.prio || 3, tag: (opts.tags || [])[0] || 'aktiekollen' }, keys, env.VAPID_SUBJECT || 'mailto:aktiekollen@example.com', (opts.prio || 3) >= 4);
        if (st >= 200 && st < 300) { ok++; keep.push(sub); } else if (st !== 404 && st !== 410) keep.push(sub);
      } catch (e) { keep.push(sub); }
    }
    if (keep.length !== subs.length) await env.DB.put('subs', JSON.stringify(keep));
    if (ok) return;
    if (!env.TELEGRAM_BOT_TOKEN && !env.NTFY_TOPIC) throw new Error('Pushnotisen kom inte fram. Slå på pushnotiser igen i appen.');
  }
  if (!subs.length && !env.TELEGRAM_BOT_TOKEN && !env.NTFY_TOPIC) throw new Error('Inga pushnotiser påslagna. Tryck på Slå på pushnotiser i appen.');
  return notifyExternal(env, opts);
}
async function notifyExternal(env, { title, msg, prio = 3, tags = [], click }) {
  // Telegram om det är inställt (mycket pålitligt från Cloudflare)
  if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
    const icon = prio >= 5 ? '🚨 ' : prio >= 4 ? '🔔 ' : '';
    const text = `${icon}<b>${escHtml(title)}</b>\n${escHtml(msg)}${click ? `\n<a href="${escHtml(click)}">Öppna i Aktiekollen</a>` : ''}`;
    const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text, parse_mode: 'HTML', disable_web_page_preview: true, disable_notification: prio <= 2 })
    });
    if (!r.ok) throw new Error('Telegram svarade ' + r.status + ': ' + (await r.text()).slice(0, 120));
    return;
  }
  if (!env.NTFY_TOPIC) throw new Error('NTFY_TOPIC saknas');
  const server = env.NTFY_SERVER || 'https://ntfy.sh';
  const headers = { 'Content-Type': 'application/json' };
  // Med en ntfy-token räknas gränserna per konto i stället för per IP-adress.
  // Cloudflares IP-adresser delas av många, så utan token blir det lätt fel 429.
  if (env.NTFY_TOKEN) headers.Authorization = 'Bearer ' + env.NTFY_TOKEN;
  const body = JSON.stringify({ topic: env.NTFY_TOPIC, title, message: msg, priority: prio, tags, ...(click ? { click } : {}) });
  let r;
  for (let i = 0; i < 3; i++) {
    r = await fetch(server, { method: 'POST', headers, body });
    if (r.status !== 429) break;
    await new Promise(res => setTimeout(res, 1500 * (i + 1)));
  }
  if (!r.ok) throw new Error(r.status === 429 ? 'ntfy svarade 429 (för många förfrågningar från Cloudflares delade IP). Lägg in NTFY_TOKEN, se README.' : 'ntfy svarade ' + r.status);
}
const escHtml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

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
  const now = stockholmNow();
  if (!force && !now.open) {
    // Morgonbrevet går ut mellan 08:15 och 09:00 på vardagar
    if (!['Sat', 'Sun'].includes(now.weekday) && now.mins >= 8 * 60 + 15 && now.mins < 9 * 60 && !(await getDaily(env)).morning) return morning(env, false);
    // Natt (22–07): ingenting händer, kurserna står still ändå.
    // Cloudflares gratisnivå tillåter 50 externa anrop per körning, så varje körning gör högst en tung sak.
    const weekend = ['Sat', 'Sun'].includes(now.weekday);
    if (now.mins >= 22 * 60 || now.mins < 7 * 60) return { skipped: 'Natt' };
    const meta = await getMeta(env), after = now.mins >= 17 * 60 + 40, day = today(), U = await getUni(env);
    const sweepLeft = !weekend && after && (meta.sweepDay !== day || (meta.sweepN || 0) < U.syms.length);
    // Nyheter var 30:e minut (en gång i timmen under kvällens skanning)
    if (Date.now() - (meta.newsAt || 0) > (sweepLeft ? 60 : 30) * 60e3) {
      const nw = await scanNews(env, null, false);
      if (sweepLeft) { const sc = await screenBatch(env, null, false, 16, { sweep: true }); return { news: nw.found, ...sc }; }
      return { news: nw.found };
    }
    if (weekend) return { skipped: 'Helg' };
    // Heta teman (AI): på morgonen och efter stängning
    if (env.GEMINI_KEY && (now.mins < 9 * 60 || after) && Date.now() - (meta.hotAt || 0) > 8 * 3600e3) {
      try { return await updateHotThemes(env); } catch (e) { await patchMeta(env, { hotAt: e.loc ? Date.now() - 7.5 * 3600e3 : Date.now(), hotErr: e.message }); return { hotErr: e.message }; }
    }
    // Börslistan uppdateras en gång i veckan, före kvällens skanning
    if (after && Date.now() - (U.fetchedAt || 0) > 6 * 86400e3 && Date.now() - (meta.univTry || 0) > 20 * 3600e3) {
      await patchMeta(env, { univTry: Date.now() });
      try { return await refreshUniverse(env); } catch (e) { await patchMeta(env, { univErr: e.message }); return { univErr: e.message }; }
    }
    // En hel skanning av alla aktier efter stängning, en gång per vardag
    if (sweepLeft) return screenBatch(env, null, false, 34, { sweep: true });
    // Teman per bolag (AI), 60 bolag per körning tills alla är klara
    if (env.GEMINI_KEY && after) { const r = await fillThemes(env).catch(e => ({ themeErr: e.message })); if (r && (r.mapped || r.themeErr)) return r; }
    // Fyll på branscher för aktier som saknar det (40 per körning). Aktier utan bransch markeras så de inte provas om
    const secMap = (await env.DB.get('sectors', 'json')) || {};
    const missing = after ? U.syms.filter(s => secMap[s] === undefined).slice(0, 40) : [];
    if (missing.length) {
      for (const sym of missing) { const sec = await getSector(env, sym); secMap[sym] = sec; }
      await env.DB.put('sectors', JSON.stringify(secMap));
      return { sectorsFilled: missing.length };
    }
    return { skipped: 'Börsen är stängd och skanningen är klar' };
  }
  const state = await env.DB.get('state', 'json');
  const trades = openTrades(state);
  const flags = (await env.DB.get('flags', 'json')) || {}, flags0 = JSON.stringify(flags);
  let sent = 0;
  for (const t of trades.slice(0, 15)) {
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
  if (trades.length && JSON.stringify(flags) !== flags0) await env.DB.put('flags', JSON.stringify(flags));
  const nw = await scanNews(env, state, false).catch(() => ({ sent: 0 }));
  const sc = await screenBatch(env, state, false, Math.max(8, 20 - Math.min(trades.length, 15) * 2));
  return { checked: trades.length, sent: sent + (sc.sent || 0) + (nw.sent || 0), screened: sc.screened, news: nw.found };
}

/* ---------- Screener: skannar universumet i omgångar om 20 aktier ---------- */
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Stockholm' });
async function screenBatch(env, state, force, size = 40, opt = {}) {
  state = state || await env.DB.get('state', 'json');
  const now = stockholmNow();
  const dayFraction = now.open ? Math.min(1, Math.max(0.1, (now.mins - 9 * 60) / 510)) : 1;
  const meta = await getMeta(env), U = await getUni(env), cursor = (meta.screenCursor || 0) % U.syms.length;
  const scr = (await env.DB.get('screen', 'json')) || { items: {} };
  const daily = await getDaily(env), daily0 = JSON.stringify(daily);
  const maxP = maxPrice(state);
  const mode = (state && state.settings && state.settings.mode) || 'strikt';
  let idx = null; try { idx = await chart(INDEX, '3y'); } catch (e) { }
  const bad = meta.bad || {};
  // Aktier du redan äger ger inga köptips. När du har sålt säger appen till om det blir läge igen
  const owned = new Set(openTrades(state).map(t => t.symbol));
  const closed = new Map(((state && state.trades) || []).filter(t => t.exit != null && t.closed && Date.now() - Date.parse(t.closed) < 30 * 86400e3 && !owned.has(t.symbol)).map(t => [t.symbol, t]));
  const rebuy = { ...(meta.rebuy || {}) }, rebuy0 = JSON.stringify(rebuy);
  for (const k of Object.keys(rebuy)) if (Date.now() - rebuy[k] > 40 * 86400e3) delete rebuy[k];
  // Heta aktier först: de som är i köpläge eller nära (Bevaka med minst 3 poäng) kollas varje körning
  const hot = force || opt.sweep ? [] : Object.entries(scr.items || {})
    .filter(([sym, x]) => U.set.has(sym) && (x.light === 'gron' || (x.light === 'gul' && x.score >= 3)) && Date.now() - Date.parse(x.at) < 2 * 86400e3)
    .sort((a, b) => b[1].score - a[1].score).slice(0, Math.floor(size / 2)).map(([sym]) => sym);
  const batch = [...hot]; let k = 0, step = 0;
  // Resten i tur och ordning. Hoppa över symboler som saknades hos Yahoo senaste veckan
  while (batch.length < size && step < U.syms.length) {
    const sym = U.syms[(cursor + step) % U.syms.length]; step++;
    if ((bad[sym] && Date.now() - bad[sym] < 7 * 86400e3) || batch.includes(sym)) continue;
    batch.push(sym);
  }
  // Cloudflares gratisnivå tillåter 50 externa anrop per körning: håll budgeten
  let sent = 0, evCount = 0, secCount = 0, secAdded = false;
  const secMax = size >= 30 ? 6 : 2;
  const secMap = (await env.DB.get('sectors', 'json')) || {};
  const secStats = sectorStats(scr.items, secMap);
  for (const sym of batch) {
    try {
      const d = await chart(sym, '3y');
      if (secMap[sym] === undefined && secCount < secMax) { secCount++; const sec = await getSector(env, sym); if (sec !== null) { secMap[sym] = sec; secAdded = true; } }
      const sector = secMap[sym] ? secStats[secMap[sym]] : null;
      let r = A.screen(d, idx, { dayFraction, cash: 50000, riskPct: 1, sector, mode });
      // Köpläge? Kontrollera rapportdatum och X-dag innan det räknas som grönt
      if (r.light === 'gron' && evCount < 3) { evCount++; const ev = await getEvents(env, sym).catch(() => null); if (ev && (ev.earnings || ev.exDiv)) r = A.screen(d, idx, { dayFraction, cash: 50000, riskPct: 1, events: ev, sector, mode }); }
      const wasBuy = (scr.items[sym] || {}).light === 'gron';
      scr.items[sym] = { ...r, name: d.name || sym, sector: secMap[sym] || null, at: new Date().toISOString() };
      const newBuy = r.light === 'gron' && !wasBuy;
      const ct = closed.get(sym), rk = ct ? sym + ':' + ct.closed : null;
      if (owned.has(sym)) { /* du äger den redan */ }
      else if (ct && r.light === 'gron' && r.price <= maxP && !rebuy[rk] && state && state.appUrl !== undefined) {
        rebuy[rk] = Date.now(); daily.alerted.push(sym);
        const res = ct.exit > ct.entry ? `Förra gången sålde du med vinst på ${f2(ct.exit)}.` : `Förra gången sålde du på ${f2(ct.exit)}.`;
        await notify(env, { title: `Läge igen: ${d.name || sym}`, msg: `Aktien du sålde ${ct.closed} är i köpläge igen. ${res} Kurs nu ${f2(r.price)}, stop loss ${f2(r.stop)}, mål ${f2(r.target)}. Öppna analysen innan du köper.`, prio: 4, tags: ['repeat'], click: clickUrl(state, sym) });
        sent++;
      }
      else if (newBuy && r.price <= maxP && !daily.alerted.includes(sym) && (state && state.appUrl !== undefined || force)) {
        daily.alerted.push(sym);
        await notify(env, { title: `Nytt köpläge: ${d.name || sym}`, msg: `Alla villkor är nu uppfyllda. Kurs ${f2(r.price)} (${pct(r.chg1d)} idag), stop loss ${f2(r.stop)}, mål ${f2(r.target)}. Öppna analysen och kontrollera fundamentan innan du köper.`, prio: 4, tags: ['green_circle'], click: clickUrl(state, sym) });
        sent++;
      } else if (!owned.has(sym) && r.score >= 6 && r.price <= maxP && !daily.alerted.includes(sym) && daily.alerted.length < 3 && (state && state.appUrl !== undefined || force)) {
        daily.alerted.push(sym);
        await notify(env, { title: `Kolla in: ${d.name || sym}`, msg: `${r.reasons.join('. ')}. Kurs ${f2(r.price)} (${pct(r.chg1d)} idag), riskbetyg ${r.risk}/10. Öppna analysen innan du gör något.`, prio: 3, tags: ['mag'], click: clickUrl(state, sym) });
        sent++;
      }
    } catch (e) { if (e.status === 404) bad[sym] = Date.now(); }
  }
  if (secAdded) await env.DB.put('sectors', JSON.stringify(secMap));
  scr.updatedAt = new Date().toISOString();
  await env.DB.put('screen', JSON.stringify(scr));
  // Markör, helskanning och saknade symboler i en enda skrivning (gratisnivån tillåter 1 000 skrivningar per dygn)
  const sw = opt.sweep ? { sweepDay: today(), sweepN: (meta.sweepDay === today() ? meta.sweepN || 0 : 0) + step } : {};
  await patchMeta(env, { bad, ...(JSON.stringify(rebuy) !== rebuy0 ? { rebuy } : {}), screenCursor: (cursor + step) % U.syms.length, ...sw });
  if (JSON.stringify(daily) !== daily0) await env.DB.put('daily', JSON.stringify(daily));
  return { screened: batch.length, hot: hot.length, sent };
}
/* ---------- Aktieuniversum: hela börslistan om den finns, annars den handskrivna listan ---------- */
let UNI = null;
async function getUni(env) {
  if (UNI && Date.now() - UNI.at < 10 * 60e3) return UNI;
  const u = env.DB ? await env.DB.get('univ', 'json') : null;
  const list = u && u.list && u.list.length > 100 ? u.list : UNIVERSE.map(s => ({ s, n: s }));
  UNI = { at: Date.now(), list, syms: list.map(x => x.s), set: new Set(list.map(x => x.s)), fetchedAt: u && u.at };
  return UNI;
}
async function refreshUniverse(env) {
  let all = [];
  for (let attempt = 0; attempt < 2 && !all.length; attempt++) { try { all = await fetchListing(await yahooAuth(env, attempt > 0)); } catch (e) { if (attempt) throw e; } }
  const list = pickUniverse(all);
  if (list.length < 100) throw new Error('För få aktier från Yahoo (' + list.length + ')');
  await env.DB.put('univ', JSON.stringify({ at: Date.now(), total: all.length, list }));
  UNI = null;
  return { total: all.length, kept: list.length, newListings: list.filter(x => x.first && Date.now() - x.first < 365 * 86400e3).length };
}

/* Små driftvärden samlade i en nyckel för att spara KV-skrivningar */
async function getMeta(env) { return (await env.DB.get('meta', 'json')) || {}; }
async function patchMeta(env, patch) { const m = await getMeta(env); await env.DB.put('meta', JSON.stringify(Object.assign(m, patch))); }
async function getDaily(env) {
  const d = (await env.DB.get('daily', 'json')) || {};
  return d.date === today() ? d : { date: today(), alerted: [], morning: false };
}
/* Högsta aktiekurs som ryms i kassan: hela kassan om den är under 5 000 kr, annars 15 % */
function maxPrice(state) {
  const cash = (state && state.settings && +state.settings.cash) || 50000;
  return cash < 5000 ? cash : cash * 0.15;
}
function topCandidates(scr, n = 5, maxP = Infinity, items = null) {
  return (items || Object.entries((scr && scr.items) || {}).map(([sym, x]) => ({ sym, ...x })))
    .filter(x => x.price <= maxP && x.score >= 3 && x.light !== 'rod' && Date.now() - Date.parse(x.at) < 4 * 86400e3)
    .sort((a, b) => b.score - a.score || (b.rs3m || 0) - (a.rs3m || 0)).slice(0, n);
}
const f2 = x => Number(x).toLocaleString('sv-SE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pct = x => (x >= 0 ? '+' : '−') + Math.abs(x * 100).toFixed(1).replace('.', ',') + ' %';

/* ---------- Världsmarknaden ---------- */
async function market(env) {
  const indices = await Promise.all(MARKETS.map(async m => {
    try {
      const d = await chart(m.symbol, '1y');
      const c = d.c.filter(x => x != null), n = c.length, price = d.price || c[n - 1];
      const ma200 = n >= 200 ? c.slice(-200).reduce((s, x) => s + x, 0) / 200 : null;
      return { ...m, price, chg1d: price / c[n - 2] - 1, chg5d: price / c[Math.max(0, n - 6)] - 1, chg1m: price / c[Math.max(0, n - 22)] - 1, trendUp: ma200 ? price > ma200 : null, spark: c.slice(-30) };
    } catch (e) { return { ...m, error: true }; }
  }));
  const scr = env.DB ? await env.DB.get('screen', 'json') : null;
  const U = await getUni(env);
  const bySym = env.DB ? ((await env.DB.get('newsBySym', 'json')) || {}) : {};
  const items = Object.entries((scr && scr.items) || {}).map(([sym, x]) => {
    const nw = (bySym[sym] || [])[0];
    if (!nw) return { sym, ...x };
    // Nyheter påverkar ordningen: positiva lyfts, negativa sänks och markeras
    return { sym, ...x, news: { title: nw.title, link: nw.link, dir: nw.dir, rule: nw.rule, why: nw.why, label: DIR_TXT[String(nw.dir)] }, score: x.score + (nw.dir > 0 ? 1 : nw.dir < 0 ? -3 : 0) };
  }).filter(x => Date.now() - Date.parse(x.at) < 4 * 86400e3);
  const movers = [...items].sort((a, b) => b.chg1d - a.chg1d);
  return {
    indices, summary: summarize(indices),
    candidates: topCandidates(scr, 20, Infinity, items),
    all: items.filter(x => U.set.has(x.sym)).sort((a, b) => (b.light === 'gron') - (a.light === 'gron') || b.score - a.score).map(x => ({ sym: x.sym, name: x.name, price: x.price, chg1d: x.chg1d, light: x.light, score: x.score, risk: x.risk, reasons: x.reasons, missing: x.missing, news: x.news })),
    universeCount: U.syms.length, themes: await themesForApp(env, items), newListings: U.list.filter(x => x.first && Date.now() - x.first < 365 * 86400e3).sort((a, b) => b.first - a.first).slice(0, 15).map(x => ({ sym: x.s, name: x.n, first: x.first, turnover: x.to, price: (scr && scr.items && scr.items[x.s] || {}).price || null })), up: movers.slice(0, 5), down: movers.slice(-5).reverse(),
    buys: items.filter(x => x.light === 'gron').sort((a, b) => ((a.news && a.news.dir < 0) - (b.news && b.news.dir < 0)) || b.score - a.score),
    screenedCount: items.length, screenUpdatedAt: scr && scr.updatedAt
  };
}
function summarize(ix) {
  const g = s => ix.find(x => x.symbol === s && !x.error);
  const p = (s, label) => { const x = g(s); return x ? `${label} ${pct(x.chg1d)}` : null; };
  const omx = g('^OMX'), spx = g('^GSPC');
  const parts = [];
  if (omx) parts.push(`Stockholmsbörsen (OMXS30) ${pct(omx.chg1d)} senast och ${pct(omx.chg1m)} på en månad, ${omx.trendUp ? 'i upptrend över MA200' : 'under MA200, alltså svag trend'}.`);
  const us = [p('^GSPC', 'S&P 500'), p('^IXIC', 'Nasdaq')].filter(Boolean); if (us.length) parts.push(`USA: ${us.join(', ')}.`);
  const eu = [p('^GDAXI', 'DAX'), p('^STOXX50E', 'Euro Stoxx 50')].filter(Boolean); if (eu.length) parts.push(`Europa: ${eu.join(', ')}.`);
  const as = [p('^N225', 'Nikkei'), p('^HSI', 'Hang Seng')].filter(Boolean); if (as.length) parts.push(`Asien: ${as.join(', ')}.`);
  const usd = g('USDSEK=X'); if (usd) parts.push(`Dollarn kostar ${f2(usd.price)} kr (${pct(usd.chg1d)}).`);
  const oil = g('BZ=F'), gold = g('GC=F'); if (oil || gold) parts.push([oil && `Olja ${pct(oil.chg1d)}`, gold && `guld ${pct(gold.chg1d)}`].filter(Boolean).join(', ') + '.');
  if (omx && spx) parts.push(omx.trendUp && spx.trendUp ? 'Båda börserna är i upptrend, ett bra läge för swingköp.' : 'Minst en av de stora börserna är i nedtrend. Var extra selektiv och överväg halv risk.');
  return parts.join(' ');
}

/* ---------- Nyheter: Google Nyheter, Dagens industri och Yahoo Finance ----------
   Google blockerar ibland anrop från Cloudflare, så flera källor används och slås ihop. */
const NEWS_LOG = {};
function parseRss(xml, n, fallbackSource) {
  const dec = s => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#x27;/g, "'").trim();
  const tag = (it, t) => { const m = it.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`)); return m ? dec(m[1]) : ''; };
  return [...xml.matchAll(/<item[\s>]([\s\S]*?)<\/item>/g)].slice(0, n).map(m => {
    const it = m[1], source = tag(it, 'source') || fallbackSource; let title = tag(it, 'title');
    if (source && title.endsWith(' - ' + source)) title = title.slice(0, -(source.length + 3));
    return { title, link: tag(it, 'link') || (it.match(/<link[^>]*href="([^"]+)"/) || [])[1] || '', source, time: Date.parse(tag(it, 'pubDate')) || null };
  }).filter(x => x.title && x.link);
}
async function getText(url, label) {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept': 'application/rss+xml, application/xml, text/xml, */*', 'Accept-Language': 'sv-SE,sv;q=0.9', 'Cookie': 'CONSENT=YES+cb' }, redirect: 'follow' });
    NEWS_LOG[label] = r.status;
    return r.ok ? await r.text() : '';
  } catch (e) { NEWS_LOG[label] = 'fel: ' + e.message; return ''; }
}
async function googleNews(q, n) {
  const xml = await getText(`https://news.google.com/rss/search?q=${encodeURIComponent(q)}+when:7d&hl=sv&gl=SE&ceid=SE:sv`, 'google:' + q);
  return parseRss(xml, n, 'Google Nyheter');
}
async function yahooNews(q, n) {
  try {
    const y = await yahoo(`https://query2.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=0&newsCount=${n}&lang=sv-SE&region=SE`);
    NEWS_LOG['yahoo:' + q] = 200;
    return (y.news || []).map(x => ({ title: x.title, link: x.link, source: x.publisher || 'Yahoo Finance', time: x.providerPublishTime ? x.providerPublishTime * 1000 : null }));
  } catch (e) { NEWS_LOG['yahoo:' + q] = 'fel: ' + e.message; return []; }
}
async function rssFeed(url, label, n) { return parseRss(await getText(url, label), n, label); }
function mergeNews(lists, n) {
  const seen = new Set(), out = [];
  lists.flat().filter(x => x && x.title).sort((a, b) => (b.time || 0) - (a.time || 0)).forEach(x => { const k = x.title.toLowerCase().slice(0, 60); if (!seen.has(k)) { seen.add(k); out.push(x); } });
  return out.slice(0, n);
}
async function news(q, n = 8) {
  const base = q.replace(/ aktie$/, '');
  const [g, y, di] = await Promise.all([googleNews(q, n), yahooNews(base, n), rssFeed('https://www.di.se/rss', 'Dagens industri', 40)]);
  const key = shortName(base);
  const diHits = di.filter(x => key && x.title.toLowerCase().includes(key));
  const comps = [{ key, name: base, symbol: '', kind: 'sök' }];
  return mergeNews([diHits, g, y], n).map(x => {
    const c = classify(x, comps) || (key && x.title.toLowerCase().includes(key) ? null : null);
    return c ? { ...x, level: c.level, rule: c.rule, dir: c.dir, why: c.why } : x;
  });
}
async function marketNews() {
  const lists = await Promise.all([
    ...NEWS_QUERIES.map(q => googleNews(q, 8)),
    rssFeed('https://www.di.se/rss', 'Dagens industri', 12),
    yahooNews('OMX Stockholm', 8), yahooNews('stock market', 6)
  ]);
  return mergeNews(lists, 15);
}

/* ---------- Viktiga nyheter för dina affärer och din bevakning ---------- */
const LEVEL_TXT = { 3: 'Mycket viktigt', 2: 'Viktigt', 1: 'Bra att veta' };
const hashId = s => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0; return 'n' + (h >>> 0).toString(36); };
async function scanNews(env, state, force) {
  state = state || (await env.DB.get('state', 'json')) || { trades: [], watch: [] };
  const comps = [
    ...openTrades(state).map(t => ({ key: shortName(t.name), name: t.name, symbol: t.symbol, kind: 'affär' })),
    ...(state.watch || []).map(w => ({ key: shortName(w.name), name: w.name, symbol: w.symbol, kind: 'bevakning' }))
  ].filter((c, i, a) => c.key && a.findIndex(x => x.symbol === c.symbol) === i);
  const meta = await getMeta(env);
  // Rubriker från DI och Yahoo (för börsläget), och bolagens egna pressmeddelanden från Nasdaq (hela texten, gratis)
  const [lists, pr] = await Promise.all([
    Promise.all([rssFeed('https://www.di.se/rss', 'Dagens industri', 30), yahooNews('OMX Stockholm', 8)]),
    pressNews(env, comps, meta).catch(e => ({ items: [], seen: meta.prSeen || [], err: e.message }))
  ]);
  const old = (await env.DB.get('newsAlerts', 'json')) || [];
  const known = new Set(old.map(x => x.id));
  const fresh = pr.items.filter(x => !known.has(x.id) && (x.level >= 2 || x.kind === 'affär' || x.kind === 'bevakning'));
  fresh.forEach(x => known.add(x.id));
  for (const it of lists.flat()) {
    if (!it || !it.title || (it.time && Date.now() - it.time > 3 * 86400e3)) continue;
    const id = hashId(it.link || it.title);
    if (known.has(id)) continue;
    const c = classify(it, comps);
    if (!c || (c.level < 2 && !c.company)) continue;
    known.add(id);
    fresh.push({ id, title: it.title, link: it.link, source: it.source, time: it.time || Date.now(), level: c.level, levelTxt: LEVEL_TXT[c.level], rule: c.rule, why: c.why, company: c.company ? c.company.name : null, symbol: c.company ? c.company.symbol : null, kind: c.company ? c.company.kind : 'marknad' });
  }
  // Nyheter om aktierna i screenern (matchas mot rubrikerna, ingen extra hämtning)
  const scr = (await env.DB.get('screen', 'json')) || { items: {} };
  const uni = Object.entries(scr.items || {}).map(([sym, x]) => ({ key: shortName(x.name), name: x.name, symbol: sym, kind: 'screener' })).filter(c => c.key && c.key.length >= 4);
  const bySym = (await env.DB.get('newsBySym', 'json')) || {}, bySym0 = JSON.stringify(bySym);
  for (const it of lists.flat()) {
    if (!it || !it.title || (it.time && Date.now() - it.time > 3 * 86400e3)) continue;
    const c = classify(it, uni);
    if (!c || !c.company || c.rule === 'nyhet') continue;
    const arr = bySym[c.company.symbol] = bySym[c.company.symbol] || [];
    if (!arr.some(x => x.title === it.title)) arr.unshift({ title: it.title, link: it.link, source: it.source, time: it.time || Date.now(), rule: c.rule, dir: c.dir, level: c.level, why: c.why });
  }
  for (const x of pr.items) {
    if (!x.symbol || x.level < 2 || !x.dir) continue;
    const arr = bySym[x.symbol] = bySym[x.symbol] || [];
    if (!arr.some(y => y.title === x.title)) arr.unshift({ title: x.title, link: x.link, source: x.source, time: x.time, rule: 'pressmeddelande', dir: x.dir, level: x.level, why: x.summary || x.why });
  }
  for (const k of Object.keys(bySym)) { bySym[k] = bySym[k].filter(x => Date.now() - x.time < 3 * 86400e3).slice(0, 3); if (!bySym[k].length) delete bySym[k]; }
  if (JSON.stringify(bySym) !== bySym0) await env.DB.put('newsBySym', JSON.stringify(bySym));
  const all = [...fresh, ...old].filter(x => Date.now() - x.time < 5 * 86400e3).sort((a, b) => b.level - a.level || b.time - a.time).slice(0, 40);
  if (JSON.stringify(all) !== JSON.stringify(old)) await env.DB.put('newsAlerts', JSON.stringify(all));
  await patchMeta(env, { newsAt: Date.now(), prSeen: pr.seen.slice(-400), prErr: pr.err || null, aiErr: meta.aiErr || null });
  // Pushnotis för det viktigaste, högst 4 om dagen
  const daily = await getDaily(env); daily.newsPushed = daily.newsPushed || 0;
  let sent = 0;
  for (const n of fresh.filter(x => x.level >= 3 || (x.level >= 2 && x.kind === 'affär')).slice(0, 2)) {
    if (daily.newsPushed >= 4) break;
    try { await notify(env, { title: `${n.levelTxt}: ${n.company || 'Börsen'}`, msg: n.summary ? `${n.title}\n\n${n.summary}${n.why ? '\n\n' + n.why : ''}` : `${n.title}\n\nVarför det spelar roll: ${n.why}`, prio: n.level >= 3 ? 5 : 4, tags: ['newspaper'], click: state.appUrl ? state.appUrl + '#idag' : undefined }); daily.newsPushed++; sent++; } catch (e) { }
  }
  if (sent) await env.DB.put('daily', JSON.stringify(daily));
  return { found: fresh.length, sent };
}

/* ---------- Pressmeddelanden från Nasdaq Stockholm och First North ---------- */
const PR_MARKETS = ['Main Market, Stockholm', 'First North Sweden'];
const ROUTINE = /kallelse|årsstämma|bolagsstämma|valberedning|kommuniké från|antal aktier och röster|antalet aktier|återköp av egna|insynshandel|finansiell kalender|notice of|general meeting|nomination committee|buy-?back|repurchase of own|number of shares|voting rights|managers'? transactions|financial calendar|holding\(s\) in/i;
async function fetchReleases(n = 40) {
  const lists = await Promise.all(PR_MARKETS.map(m => fetch(`https://api.news.eu.nasdaq.com/news/query.action?type=json&showAttachments=false&showCnsSpecific=true&showCompany=true&countResults=false&market=${encodeURIComponent(m)}&globalName=NordicAllMarkets&displayLanguage=sv&timeZone=CET&limit=${n}&start=0&dir=DESC`, { headers: { 'User-Agent': UA, Accept: 'application/json' } })
    .then(r => { NEWS_LOG['nasdaq:' + m] = r.status; return r.ok ? r.json() : null; }).then(j => (j && j.results && j.results.item) || []).catch(e => { NEWS_LOG['nasdaq:' + m] = 'fel: ' + e.message; return []; })));
  const seenD = new Set();
  return lists.flat().filter(x => x && x.disclosureId && x.headline && !seenD.has(x.disclosureId) && seenD.add(x.disclosureId)).map(x => ({
    did: x.disclosureId, id: 'pr' + x.disclosureId, title: x.headline, company: x.company || '',
    time: Date.parse(String(x.published || x.releaseTime || '').replace(' +0000', 'Z').replace(' ', 'T')) || Date.now(),
    link: (x.languages || []).includes('sv') ? String(x.messageUrl).replace(/lang=\w+/, 'lang=sv') : x.messageUrl
  }));
}
function finwireBody(t, title) { const i = t.indexOf(title.slice(0, 30)); return (i >= 0 ? t.slice(i, i + 2200) : t.slice(0, 2200)); }
async function releaseText(url) {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'sv-SE,sv;q=0.9,en;q=0.8' } });
    if (!r.ok) return '';
    const html = await r.text();
    return html.replace(/<(script|style|noscript|head)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/p>|<\/div>|<\/li>/gi, '\n').replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&[a-z]+;/g, ' ')
      .replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim().slice(0, 3000);
  } catch (e) { return ''; }
}
/* Finwires telegram (analytiker, riktkurser, insynsköp, order) via Börskollens öppna nyhetslista */
async function fetchTelegrams() {
  try {
    const r = await fetch('https://www.borskollen.se/nyheter/28', { headers: { 'User-Agent': UA, 'Accept-Language': 'sv-SE,sv;q=0.9' } });
    NEWS_LOG.borskollen = r.status; if (!r.ok) return [];
    const html = await r.text(), best = new Map();
    for (const m of html.matchAll(/href="(?:https?:\/\/www\.borskollen\.se)?(\/nyheter\/28\/[a-z0-9-]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
      const txt = m[2].replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/&#39;|&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
      if (txt.length > (best.get(m[1]) || '').length) best.set(m[1], txt);
    }
    const out = [...best.entries()].filter(([, t]) => t.length >= 15).slice(0, 40).map(([path, title]) => ({ did: 'bk:' + path.split('/').pop(), id: 'bk' + path.split('/').pop().slice(0, 60), title: title.slice(0, 200), time: Date.now(), link: 'https://www.borskollen.se' + path, source: 'Finwire' }));
    NEWS_LOG.borskollenItems = out.length;
    return out;
  } catch (e) { NEWS_LOG.borskollen = 'fel: ' + e.message; return []; }
}
const COMMON = new Set(['svenska', 'sverige', 'nordic', 'nordiska', 'international', 'global', 'tyska', 'amerikanska', 'new', 'first', 'north', 'sweden', 'swedish', 'scandinavian', 'europe', 'media', 'energy', 'capital', 'invest', 'tech', 'bio', 'medical', 'health', 'fastigheter', 'bank', 'group', 'industri', 'industrier', 'systems', 'solutions', 'nordisk', 'svensk', 'boliga', 'bygg']);
function headlineMatcher(list) {
  const map = new Map();
  for (const x of [...list].sort((a, b) => (a.to || 0) - (b.to || 0))) { const k = nameKey(x.n).split(' ')[0]; if (k && k.length >= 4 && !COMMON.has(k)) map.set(k, x); }
  return title => {
    for (const w of String(title).toLowerCase().replace(/[^a-z0-9åäöéü&\s-]/g, ' ').split(/\s+/)) {
      if (map.has(w)) return map.get(w);
      if (w.endsWith('s') && map.has(w.slice(0, -1))) return map.get(w.slice(0, -1));
    }
    return null;
  };
}
const TELEGRAM_KEY = /riktkurs|rekommend|positiv|negativ|inleder|bevakning|resultat|rapport|köp|sälj|övervikt|undervikt|höjer|sänker|vinstvarn|order|förvärv|bud |budet|uppköp|nyemission|insyn|vd |lämnar|utdelning/i;

async function pressNews(env, comps, meta) {
  const seen = new Set(meta.prSeen || []), U = await getUni(env), match = buildMatcher(U.list);
  const own = new Map(comps.map(c => [c.symbol, c.kind]));
  const [relAll, tele] = await Promise.all([fetchReleases(), fetchTelegrams()]);
  const rel = relAll.filter(x => !seen.has(x.did) && Date.now() - x.time < 2 * 86400e3);
  const queue = [], hm = headlineMatcher(U.list);
  for (const t of tele) {
    if (seen.has(t.did)) continue;
    const m = hm(t.title);
    t.symbol = m ? m.s : null; t.company = m ? m.n : ''; t.kind = t.symbol ? (own.get(t.symbol) || 'screener') : null;
    if (!t.symbol || (t.kind === 'screener' && !TELEGRAM_KEY.test(t.title))) { seen.add(t.did); continue; }
    queue.push(t);
  }
  for (const r of rel) {
    const m = match(r.company);
    r.symbol = m ? m.s : null; r.kind = r.symbol ? (own.get(r.symbol) || 'screener') : null;
    if (!r.symbol || (r.kind === 'screener' && ROUTINE.test(r.title))) { seen.add(r.did); continue; }
    queue.push(r);
  }
  const pri = { 'affär': 0, 'bevakning': 1, 'screener': 2 };
  queue.sort((a, b) => pri[a.kind] - pri[b.kind] || b.time - a.time);
  const items = [], cats = [];
  const toItem = (r, d) => ({ id: r.id, title: r.title, link: r.link, source: r.source || 'Pressmeddelande', time: r.time, company: r.company, symbol: r.symbol, kind: r.kind,
    level: d.level, levelTxt: LEVEL_TXT[d.level], rule: 'pressmeddelande', dir: d.dir || 0, why: d.why || '', summary: d.sum || '', themes: d.themes || [] });
  const fallback = r => { const c = classify({ title: r.title }, [{ key: shortName(r.company), name: r.company, symbol: r.symbol, kind: r.kind }]); return { level: c ? Math.max(1, c.level) : 1, dir: c ? c.dir : 0, why: c ? c.why : '' }; };
  if (env.GEMINI_KEY) {
    const take = queue.slice(0, 7);
    if (take.length) {
      const texts = await Promise.all(take.map(r => releaseText(r.link).then(t => r.source === 'Finwire' ? finwireBody(t, r.title) : t)));
      let dig = {}; meta.aiErr = null;
      try { dig = await digestReleases(env, take.map((r, i) => ({ id: r.id, company: r.company, title: r.title, text: texts[i] || r.title }))); } catch (e) { dig = null; meta.aiErr = e.message; if (e.loc) return { items, seen: [...seen] }; } // platsfel: försök igen nästa körning
      for (const r of take) {
        const d = dig && dig[r.id];
        if (d && d.cat && d.cat.what) cats.push({ sym: r.symbol, company: r.company, what: String(d.cat.what).slice(0, 200), when: d.cat.when ? String(d.cat.when).slice(0, 10) : null, ifYes: String(d.cat.ifYes || '').slice(0, 250), ifNo: String(d.cat.ifNo || '').slice(0, 250), link: r.link, title: r.title, at: r.time });
        if (d) items.push(toItem(r, { level: Math.max(1, Math.min(3, +d.level || 1)), dir: Math.sign(+d.dir || 0), why: String(d.why || '').slice(0, 300), sum: String(d.sum || '').slice(0, 600), themes: (d.themes || []).filter(t => THEMES.includes(t)) }));
        else items.push(toItem(r, fallback(r)));
        seen.add(r.did);
      }
    }
  } else {
    for (const r of queue) { items.push(toItem(r, fallback(r))); seen.add(r.did); }
  }
  if (cats.length) await saveCats(env, cats);
  return { items, seen: [...seen] };
}

/* ---------- Kommande händelser (katalysatorer) som AI:n hittat i pressmeddelanden ---------- */
function catDate(w) {
  if (!w) return null;
  let m = w.match(/^(\d{4})-(\d{2})-(\d{2})$/); if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3]);
  m = w.match(/^(\d{4})-Q([1-4])$/i); if (m) return Date.UTC(+m[1], +m[2] * 3, 0);
  m = w.match(/^(\d{4})-(\d{2})$/); if (m) return Date.UTC(+m[1], +m[2], 0);
  m = w.match(/^(\d{4})$/); if (m) return Date.UTC(+m[1], 11, 31);
  return null;
}
async function saveCats(env, add) {
  const all = (await env.DB.get('cats', 'json')) || {};
  for (const c of add) {
    const arr = all[c.sym] = (all[c.sym] || []).filter(x => x.what.toLowerCase() !== c.what.toLowerCase());
    arr.unshift(c);
  }
  for (const k of Object.keys(all)) {
    all[k] = all[k].filter(x => { const d = catDate(x.when); return d ? d > Date.now() - 7 * 86400e3 : Date.now() - x.at < 120 * 86400e3; }).slice(0, 4);
    if (!all[k].length) delete all[k];
  }
  await env.DB.put('cats', JSON.stringify(all));
}

/* ---------- Teman: vilka bolag hör till vilket tema, och vilka teman är heta ---------- */
async function fillThemes(env) {
  const tmap = (await env.DB.get('tmap', 'json')) || {}, U = await getUni(env), secMap = (await env.DB.get('sectors', 'json')) || {};
  const missing = U.list.filter(x => tmap[x.s] === undefined).slice(0, 60);
  if (!missing.length) return { mapped: 0 };
  const res = await mapThemes(env, missing.map(x => ({ s: x.s, n: x.n, sec: secMap[x.s] || '' })));
  Object.assign(tmap, res);
  await env.DB.put('tmap', JSON.stringify(tmap));
  return { mapped: missing.length, left: U.list.filter(x => tmap[x.s] === undefined).length };
}
async function updateHotThemes(env) {
  const [di, y1, y2, rel] = await Promise.all([rssFeed('https://www.di.se/rss', 'Dagens industri', 40), yahooNews('OMX Stockholm', 10), yahooNews('stock market', 10), fetchReleases(40)]);
  const heads = [...di, ...y1, ...y2].filter(x => !x.time || Date.now() - x.time < 36 * 3600e3).map(x => x.title)
    .concat(rel.filter(x => Date.now() - x.time < 36 * 3600e3 && !ROUTINE.test(x.title)).map(x => `${x.company}: ${x.title}`));
  const items = await hotThemes(env, heads);
  const prev = (await env.DB.get('hot', 'json')) || { items: [] };
  await env.DB.put('hot', JSON.stringify({ at: Date.now(), items }));
  await patchMeta(env, { hotAt: Date.now(), hotErr: null });
  // Pushnotis när ett tema blir hett, högst en om dagen
  const fresh = items.filter(x => x.heat >= 2 && !prev.items.some(p => p.t === x.t));
  const daily = await getDaily(env);
  if (fresh.length && !daily.themePushed) {
    const t = fresh[0], state = await env.DB.get('state', 'json');
    const scr = (await env.DB.get('screen', 'json')) || { items: {} };
    const list = await themeStocks(env, t.t, Object.entries(scr.items || {}).map(([sym, x]) => ({ sym, ...x })), maxPrice(state));
    const good = list.filter(x => x.light === 'gron' || x.score >= 4).slice(0, 3);
    try {
      await notify(env, { title: `Hett tema: ${t.t}`, msg: `${t.why}${good.length ? `\n\nI bra läge med koppling till temat: ${good.map(x => `${x.name}${x.direct ? '' : ' (indirekt)'}`).join(', ')}.` : `\n\n${list.length} aktier har koppling till temat. Ingen är i köpläge just nu.`}`, prio: 3, tags: ['fire'], click: state && state.appUrl });
      daily.themePushed = t.t; await env.DB.put('daily', JSON.stringify(daily));
    } catch (e) { }
  }
  return { hot: items.map(x => x.t), headlines: heads.length };
}
let TMAP = null;
async function themeStocks(env, theme, items, maxP = Infinity) {
  if (!TMAP || Date.now() - TMAP.at > 10 * 60e3) TMAP = { at: Date.now(), map: (await env.DB.get('tmap', 'json')) || {} };
  const by = new Map(items.map(x => [x.sym, x]));
  return Object.entries(TMAP.map).map(([sym, arr]) => { const hit = (arr || []).find(a => a[0] === theme); const x = by.get(sym); return hit && x ? { sym, name: x.name, direct: !!hit[1], light: x.light, score: x.score, price: x.price, chg1d: x.chg1d, affordable: x.price <= maxP } : null; })
    .filter(Boolean).sort((a, b) => (b.light === 'gron') - (a.light === 'gron') || b.score - a.score || b.direct - a.direct);
}
async function themesForApp(env, items) {
  const hot = env.DB ? await env.DB.get('hot', 'json') : null;
  if (!hot || !hot.items || !hot.items.length) return { at: null, items: [] };
  const out = [];
  for (const t of hot.items) { const list = await themeStocks(env, t.t, items); out.push({ ...t, count: list.length, stocks: list.slice(0, 12) }); }
  return { at: hot.at, items: out };
}

/* ---------- Morgonbrev ---------- */
async function morning(env, force) {
  const daily = await getDaily(env);
  if (daily.morning && !force) return { skipped: 'Redan skickat idag' };
  const state = await env.DB.get('state', 'json');
  const m = await market(env);
  const maxP = maxPrice(state);
  const ownedM = new Set(openTrades(state).map(t => t.symbol));
  const top = m.candidates.filter(x => x.price <= maxP && !ownedM.has(x.sym)).slice(0, 3);
  const lines = [m.summary];
  if (top.length) lines.push('', 'Kolla in idag:', ...top.map(x => `• ${x.name}: ${x.reasons.join(', ')}`));
  const open = openTrades(state);
  if (open.length) lines.push('', ...(await morningTrades(env, open)));
  await notify(env, { title: 'God morgon – börsen idag', msg: lines.join('\n'), prio: 3, tags: ['sunrise'], click: state && state.appUrl ? state.appUrl + '#idag' : undefined });
  daily.morning = true; await env.DB.put('daily', JSON.stringify(daily));
  return { sent: 1 };
}

/* Genomgång av öppna affärer före öppning: kurs mot stop, rapport, X-dag och nattens nyheter */
async function morningTrades(env, open) {
  const out = ['Dina affärer före öppning:'];
  const alerts = (await env.DB.get('newsAlerts', 'json')) || [], bySym = (await env.DB.get('newsBySym', 'json')) || {};
  const day = 86400e3, now = Date.now(), dname = ms => { const d = Math.round((new Date(new Date(ms).toDateString()) - new Date(new Date(now).toDateString())) / day); return d === 0 ? 'idag' : d === 1 ? 'imorgon' : new Date(ms).toLocaleDateString('sv-SE', { weekday: 'long', timeZone: 'Europe/Stockholm' }); };
  for (const t of open.slice(0, 6)) {
    const bits = [];
    try {
      const d = await chart(t.symbol, '1mo'), closes = d.c.filter(c => c != null), last = d.price || closes[closes.length - 1];
      const room = (last - t.stop) / last;
      bits.push(room <= 0 ? `stängde UNDER din stop (${fmt(last)} mot ${fmt(t.stop)}). Stop loss säljer troligen vid öppning` : room < 0.02 ? `bara ${(room * 100).toFixed(1).replace('.', ',')} % över stop, kan säljas tidigt idag` : `${(room * 100).toFixed(0)} % över stop`);
    } catch (e) { bits.push('kursen gick inte att hämta'); }
    try {
      const ev = await getEvents(env, t.symbol);
      if (ev.earnings && ev.earnings - now > -day && ev.earnings - now < 3 * day) bits.push(`rapport ${dname(ev.earnings)}, kursen kan hoppa kraftigt åt båda hållen`);
      if (ev.exDiv && ev.exDiv - now > -day && ev.exDiv - now < 3 * day) bits.push(`X-dag ${dname(ev.exDiv)}: kursen sjunker med utdelningen och kan nå din stop utan att något är fel`);
    } catch (e) { }
    const news = [...alerts.filter(x => x.symbol === t.symbol), ...(bySym[t.symbol] || [])].filter(x => now - x.time < 20 * 3600e3).sort((a, b) => b.time - a.time);
    if (news.length) { const n = news[0]; bits.push(`ny nyhet${n.dir < 0 ? ' (negativ)' : n.dir > 0 ? ' (positiv)' : ''}: "${String(n.title).slice(0, 90)}"`); }
    out.push(`• ${t.name || t.symbol}: ${bits.map((b, i) => i ? b[0].toUpperCase() + b.slice(1) : b).join('. ')}.`);
  }
  if (open.length > 6) out.push(`… och ${open.length - 6} till. Larm kommer under dagen.`);
  return out;
}
const fmt = v => Number(v).toLocaleString('sv-SE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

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
      const a = A.analyze(d, idx, { ...settings, mode: settings.mode || 'strikt' });
      scan[sym] = { light: a.verdict.light, title: a.verdict.title, risk: a.risk.score, price: a.price, at: new Date().toISOString().slice(0, 10) };
      const name = ((state.watch || []).find(w => w.symbol === sym) || {}).name || d.name || sym;
      const open = openTrades(state).find(t => t.symbol === sym);
      if (!open && a.verdict.light === 'gron' && (prev[sym] || {}).light !== 'gron') greens.push({ sym, name, a });
      const cl = d.c.filter(x => x != null); scan[sym].chg1d = cl.length > 1 ? cl[cl.length - 1] / cl[cl.length - 2] - 1 : 0;
      if (open && a.price < a.ma200 && (prev[sym] || {}).belowMa200 !== true) warnings.push({ sym, name, a });
      scan[sym].belowMa200 = a.price < a.ma200;
    } catch (e) { scan[sym] = { light: 'none', error: e.message, at: new Date().toISOString().slice(0, 10) }; }
  }
  await env.DB.put('scan', JSON.stringify(scan));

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
    const lines = [], alertsAll = (await env.DB.get('newsAlerts', 'json')) || [];
    let totToday = 0, totAll = 0;
    const kr = v => `${v >= 0 ? '+' : '−'}${Math.abs(Math.round(v))} kr`;
    for (const t of open) {
      const s = scan[t.symbol]; if (!s || s.price == null) continue;
      const fx = t.fx || 1, R0 = t.entry - (t.stop0 ?? t.stop), r = R0 > 0 ? (s.price - t.entry) / R0 : 0;
      const today = t.shares * s.price * (s.chg1d / (1 + s.chg1d)) * fx, all = t.shares * (s.price - t.entry) * fx;
      totToday += today; totAll += all;
      const oneR = t.entry + R0;
      const next = s.price <= t.stop * 1.02 ? `Nära stop loss (${f2(t.stop)}). Kontrollera att den ligger inne.`
        : t.target && s.price >= t.target ? `Mål 1 är nått. Sälj enligt planen.`
        : t.stop < t.entry && s.price < oneR ? `Nästa steg vid ${f2(oneR)}: flytta stop till köpkursen (${((oneR / s.price - 1) * 100).toFixed(1).replace('.', ',')} % kvar).`
        : t.target ? `Stop ligger på ${f2(t.stop)}. Mål 1 ${f2(t.target)} (${((t.target / s.price - 1) * 100).toFixed(1).replace('.', ',')} % kvar).` : '';
      const n = alertsAll.find(x => x.symbol === t.symbol && Date.now() - x.time < 20 * 3600e3);
      lines.push(`• ${t.name.replace(/ \(publ\)| AB$/g, '')}: ${f2(s.price)}, ${pct(s.chg1d)} idag (${kr(today)}). Totalt ${kr(all)}, ${r >= 0 ? '+' : ''}${r.toFixed(1).replace('.', ',')}R. ${next}${n ? ` Nyhet idag: ${n.title}` : ''}`);
    }
    if (lines.length) {
      const head = `Idag ${kr(totToday)}, totalt ${kr(totAll)} på ${open.length} ${open.length === 1 ? 'affär' : 'affärer'}.`;
      await notify(env, { title: `Dina affärer idag: ${kr(totToday)}`, msg: [head, '', ...lines].join('\n'), prio: 2, tags: ['clipboard'], click: state.appUrl }); sent++;
    }
  }
  const ownedE = new Set(openTrades(state).map(t => t.symbol));
  const top = topCandidates(await env.DB.get('screen', 'json'), 8, maxPrice(state)).filter(x => !ownedE.has(x.sym)).slice(0, 3);
  if (top.length) { await notify(env, { title: 'Att titta på inför imorgon', msg: top.map(x => `• ${x.name} (${f2(x.price)}): ${x.reasons.join(', ')}`).join('\n'), prio: 2, tags: ['mag'], click: state.appUrl ? state.appUrl + '#idag' : undefined }); sent++; }
  return { scanned: symbols.length, greens: greens.length, warnings: warnings.length, sent };
}


/* ---------- AiProxy: vidarebefordrar anrop till Google från Västeuropa ---------- */
export class AiProxy {
  constructor(state, env) { this.state = state; this.env = env; }
  async fetch(request) {
    const { url, init } = await request.json();
    if (!/^https:\/\/generativelanguage\.googleapis\.com\//.test(url)) return new Response('Bara Google AI', { status: 403 });
    const r = await fetch(url, init);
    return new Response(await r.text(), { status: r.status, headers: { 'Content-Type': r.headers.get('Content-Type') || 'application/json' } });
  }
}
