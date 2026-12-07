/* Aktiekollen – Cloudflare Worker
   Hämtar sökträffar och kurshistorik från Yahoo Finance och lägger på CORS,
   så att PWA:n kan läsa datan. Svaren cachas i 15 minuter.

   Endpoints:
     GET /search?q=volvo                    -> [{symbol, name, exchange, type}]
     GET /chart?symbol=VOLV-B.ST&range=3y   -> {symbol, name, currency, t, o, h, l, c, v}
*/

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const CACHE_SECONDS = 900;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGINS || '*').split(',').map(s => s.trim());
    const allowOrigin = allowed.includes('*') ? '*' : (allowed.includes(origin) ? origin : allowed[0]);
    const cors = {
      'Access-Control-Allow-Origin': allowOrigin,
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Vary': 'Origin'
    };
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });

    const json = (data, status = 200) => new Response(JSON.stringify(data), {
      status, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': `public, max-age=${CACHE_SECONDS}` }
    });

    // Cache på Cloudflares kant, så Yahoo inte anropas i onödan
    const cache = caches.default;
    const cacheKey = new Request(url.toString(), { method: 'GET' });
    const hit = await cache.match(cacheKey);
    if (hit) { const r = new Response(hit.body, hit); Object.entries(cors).forEach(([k, v]) => r.headers.set(k, v)); return r; }

    try {
      let res;
      if (url.pathname === '/search') {
        const q = (url.searchParams.get('q') || '').trim().slice(0, 60);
        if (!q) return json({ error: 'Ange q' }, 400);
        const y = await yahoo(`https://query2.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=10&newsCount=0&listsCount=0&lang=sv-SE&region=SE`);
        const quotes = (y.quotes || [])
          .filter(x => x.symbol && ['EQUITY', 'ETF', 'INDEX'].includes(x.quoteType))
          .map(x => ({ symbol: x.symbol, name: x.longname || x.shortname || x.symbol, exchange: x.exchDisp || x.exchange || '', type: x.quoteType }))
          // Stockholmsbörsen först
          .sort((a, b) => (b.symbol.endsWith('.ST') ? 1 : 0) - (a.symbol.endsWith('.ST') ? 1 : 0));
        res = json(quotes);
      } else if (url.pathname === '/chart') {
        const symbol = (url.searchParams.get('symbol') || '').trim();
        if (!/^[\^A-Za-z0-9.\-=]{1,20}$/.test(symbol)) return json({ error: 'Ogiltig symbol' }, 400);
        const range = ['5d', '1mo', '6mo', '1y', '2y', '3y', '5y'].includes(url.searchParams.get('range')) ? url.searchParams.get('range') : '3y';
        const y = await yahoo(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=1d&includePrePost=false&events=div%2Csplit`);
        const r = y.chart && y.chart.result && y.chart.result[0];
        if (!r) return json({ error: (y.chart && y.chart.error && y.chart.error.description) || 'Ingen data' }, 404);
        const q = r.indicators.quote[0];
        // Justera för splittar med adjclose om det finns
        const adj = r.indicators.adjclose && r.indicators.adjclose[0] && r.indicators.adjclose[0].adjclose;
        const f = adj ? q.close.map((c, i) => (c && adj[i]) ? adj[i] / c : 1) : null;
        const sc = (a) => f ? a.map((x, i) => x == null ? null : x * f[i]) : a;
        res = json({
          symbol: r.meta.symbol, name: r.meta.longName || r.meta.shortName || r.meta.symbol, currency: r.meta.currency, exchange: r.meta.exchangeName,
          t: r.timestamp, o: sc(q.open), h: sc(q.high), l: sc(q.low), c: sc(q.close), v: q.volume
        });
      } else {
        return json({ ok: true, endpoints: ['/search?q=', '/chart?symbol='] });
      }
      ctx.waitUntil(cache.put(cacheKey, res.clone()));
      return res;
    } catch (e) {
      return json({ error: 'Kunde inte hämta data: ' + e.message }, 502);
    }
  }
};

async function yahoo(u) {
  const r = await fetch(u, { headers: { 'User-Agent': UA, 'Accept': 'application/json' } });
  if (!r.ok) throw new Error('Yahoo svarade ' + r.status);
  return r.json();
}
