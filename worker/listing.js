/* Aktiekollen – hela börslistan (Nasdaq Stockholm + First North) från Yahoos screener.
   Hämtas en gång i veckan. Aktier som omsätter under ca 1 Mkr om dagen sållas bort direkt:
   de går ändå inte att handla bra, och reglerna kräver mer. Nya noteringar behålls ändå. */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36';
const SKIP = /-(BTA|BTU|TR|TO\d*|UR|IR|PREF|PREF[A-Z]?|D)\.ST$|\bBTA\b/i;

export async function fetchListing(auth) {
  const out = []; let total = Infinity;
  for (let offset = 0; offset < Math.min(total, 1250); offset += 250) {
    const r = await fetch(`https://query2.finance.yahoo.com/v1/finance/screener?crumb=${encodeURIComponent(auth.crumb)}&lang=en-US&region=SE&formatted=false&corsDomain=finance.yahoo.com`, {
      method: 'POST',
      headers: { 'User-Agent': UA, 'Content-Type': 'application/json', Cookie: auth.cookie },
      body: JSON.stringify({ size: 250, offset, sortField: 'intradaymarketcap', sortType: 'DESC', quoteType: 'EQUITY', query: { operator: 'AND', operands: [{ operator: 'eq', operands: ['exchange', 'STO'] }] }, userId: '', userIdType: 'guid' })
    });
    if (!r.ok) throw new Error('Yahoo screener svarade ' + r.status);
    const j = await r.json();
    const res = j.finance && j.finance.result && j.finance.result[0];
    if (!res) break;
    total = res.total || 0;
    for (const q of res.quotes || []) {
      if (!q.symbol || !q.symbol.endsWith('.ST') || SKIP.test(q.symbol)) continue;
      const vol = q.averageDailyVolume3Month || q.averageDailyVolume10Day || 0, price = q.regularMarketPrice || 0;
      out.push({ s: q.symbol, n: q.longName || q.shortName || q.symbol, to: Math.round(vol * price), first: q.firstTradeDateMilliseconds || null, cap: q.marketCap || null });
    }
    if (!(res.quotes || []).length) break;
  }
  return out;
}

/* Behåll likvida aktier och nya noteringar */
export function pickUniverse(all) {
  const yearAgo = Date.now() - 365 * 86400e3;
  return all.filter(x => x.to >= 1e6 || (x.first && x.first > yearAgo && x.to >= 2e5))
    .sort((a, b) => b.to - a.to).slice(0, 700);
}

/* Bolagsnamn -> nyckel för att matcha pressmeddelanden mot aktier */
const STOP = new Set(['ab', 'publ', 'aktiebolag', 'aktiebolaget', 'asa', 'as', 'oyj', 'abp', 'plc', 'ltd', 'limited', 'inc', 'corp', 'corporation', 'sa', 'se', 'nv', 'holding', 'holdings', 'group', 'gruppen', 'the', 'ser', 'series', 'class', 'a', 'b', 'c', 'sdb', 'co', 'company', 'international', 'intl']);
export function nameKey(name) {
  return String(name || '').toLowerCase().replace(/\(publ\)/g, ' ').replace(/[^a-z0-9åäöéü&]+/g, ' ').split(' ').filter(w => w && !STOP.has(w)).join(' ').trim();
}
export function buildMatcher(list) {
  const byKey = new Map();
  for (const x of [...list].sort((a, b) => (a.to || 0) - (b.to || 0))) byKey.set(nameKey(x.n), x); // mest omsatta aktieslaget vinner
  const keys = [...byKey.keys()].filter(k => k.length >= 3);
  return company => {
    const k = nameKey(company); if (!k) return null;
    if (byKey.has(k)) return byKey.get(k);
    const first2 = k.split(' ').slice(0, 2).join(' ');
    let best = null;
    for (const key of keys) {
      if ((key.length >= 5 && (k.startsWith(key + ' ') || key.startsWith(k + ' '))) || (first2.length >= 6 && key.split(' ').slice(0, 2).join(' ') === first2)) { if (!best || key.length > best.length) best = key; }
    }
    return best ? byKey.get(best) : null;
  };
}
