/* Aktiekollen – analysmotor.
   Rena funktioner som räknar på daglig kurshistorik (OHLCV).
   Fungerar både i webbläsaren (window.Analys) och i Node (för tester). */
(function (root) {
  'use strict';

  const last = a => a[a.length - 1];
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
  const mean = a => a.reduce((s, x) => s + x, 0) / (a.length || 1);
  const std = a => { const m = mean(a); return Math.sqrt(mean(a.map(x => (x - m) ** 2))); };

  /* Rensa bort dagar där Yahoo saknar värden */
  function clean(d) {
    const out = { t: [], o: [], h: [], l: [], c: [], v: [] };
    for (let i = 0; i < d.c.length; i++) {
      if ([d.o[i], d.h[i], d.l[i], d.c[i]].some(x => x == null || !isFinite(x))) continue;
      out.t.push(d.t[i]); out.o.push(d.o[i]); out.h.push(d.h[i]); out.l.push(d.l[i]); out.c.push(d.c[i]); out.v.push(d.v[i] || 0);
    }
    return out;
  }

  function sma(a, n) {
    const out = new Array(a.length).fill(null); let s = 0;
    for (let i = 0; i < a.length; i++) { s += a[i]; if (i >= n) s -= a[i - n]; if (i >= n - 1) out[i] = s / n; }
    return out;
  }

  /* RSI enligt Wilder */
  function rsi(c, n = 14) {
    const out = new Array(c.length).fill(null); if (c.length <= n) return out;
    let g = 0, l = 0;
    for (let i = 1; i <= n; i++) { const d = c[i] - c[i - 1]; g += Math.max(d, 0); l += Math.max(-d, 0); }
    g /= n; l /= n; out[n] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
    for (let i = n + 1; i < c.length; i++) {
      const d = c[i] - c[i - 1];
      g = (g * (n - 1) + Math.max(d, 0)) / n; l = (l * (n - 1) + Math.max(-d, 0)) / n;
      out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
    }
    return out;
  }

  /* Average True Range enligt Wilder */
  function atr(h, l, c, n = 14) {
    const tr = h.map((_, i) => i === 0 ? h[0] - l[0] : Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1])));
    const out = new Array(c.length).fill(null); if (c.length <= n) return out;
    let a = mean(tr.slice(1, n + 1)); out[n] = a;
    for (let i = n + 1; i < c.length; i++) { a = (a * (n - 1) + tr[i]) / n; out[i] = a; }
    return out;
  }

  function maxDrawdown(c) {
    let peak = c[0], mdd = 0;
    for (const x of c) { peak = Math.max(peak, x); mdd = Math.max(mdd, (peak - x) / peak); }
    return mdd;
  }

  const logRet = c => c.slice(1).map((x, i) => Math.log(x / c[i]));

  /* Beta mot index, på dagar som finns i båda serierna (senaste året) */
  function beta(d, idx) {
    if (!idx || !idx.c || idx.c.length < 60) return null;
    const day = t => Math.floor(t / 86400);
    const im = new Map(); idx.t.forEach((t, i) => im.set(day(t), idx.c[i]));
    const pairs = [];
    for (let i = 1; i < d.c.length; i++) {
      const a = im.get(day(d.t[i])), b = im.get(day(d.t[i - 1]));
      if (a && b) pairs.push([Math.log(d.c[i] / d.c[i - 1]), Math.log(a / b)]);
    }
    const p = pairs.slice(-250); if (p.length < 60) return null;
    const mx = mean(p.map(x => x[0])), my = mean(p.map(x => x[1]));
    let cov = 0, vy = 0; p.forEach(([x, y]) => { cov += (x - mx) * (y - my); vy += (y - my) ** 2; });
    return vy ? cov / vy : null;
  }

  /* Svängbottnar och svängtoppar (pivot med k dagar på varje sida) */
  function pivots(h, l, k = 5) {
    const lows = [], highs = [];
    for (let i = k; i < l.length - k; i++) {
      let lo = true, hi = true;
      for (let j = i - k; j <= i + k; j++) { if (l[j] < l[i]) lo = false; if (h[j] > h[i]) hi = false; }
      if (lo) lows.push({ i, p: l[i] }); if (hi) highs.push({ i, p: h[i] });
    }
    return { lows, highs };
  }

  /* Riskbetyg 1–10 (10 = högst risk) */
  function riskScore(m) {
    const sVol = clamp((m.vol - 0.15) / 0.40 * 10, 0, 10);
    const sDd = clamp(m.mdd / 0.60 * 10, 0, 10);
    const sBeta = m.beta == null ? 5 : clamp((m.beta - 0.5) / 1.5 * 10, 0, 10);
    const sLiq = m.turnover > 0 ? clamp((Math.log10(50e6) - Math.log10(m.turnover)) / (Math.log10(50e6) - Math.log10(2e5)) * 10, 0, 10) : 10;
    const s = 0.35 * sVol + 0.25 * sDd + 0.20 * sBeta + 0.20 * sLiq;
    const score = clamp(Math.round(1 + s * 0.9), 1, 10);
    return { score, level: score <= 3 ? 'Låg' : score <= 6 ? 'Medel' : 'Hög', parts: { volatilitet: sVol, drawdown: sDd, beta: sBeta, likviditet: sLiq } };
  }

  /* Huvudfunktion: allt appen visar */
  function analyze(raw, idx, opts = {}) {
    const d = clean(raw);
    const n = d.c.length;
    if (n < 210) throw new Error('För kort historik: aktien behöver minst 210 handelsdagar för analysen.');
    const cash = opts.cash || 50000, riskPct = opts.riskPct || 1, fx = opts.fx || 1;
    const c = d.c, price = last(c);
    const m50 = sma(c, 50), m200 = sma(c, 200), r = rsi(c), a = atr(d.h, d.l, c);
    const ma50 = last(m50), ma200 = last(m200), ma200Prev = m200[n - 21], rsiNow = last(r), atrNow = last(a);
    const yr = c.slice(-252);
    const vol = std(logRet(yr)) * Math.sqrt(252);
    const mdd = maxDrawdown(c.slice(-756));
    const b = beta(d, idx ? clean(idx) : null);
    const turnover = mean(d.c.slice(-60).map((x, i) => x * d.v[n - 60 + i])) * fx;
    const hi52 = Math.max(...d.h.slice(-252)), lo52 = Math.min(...d.l.slice(-252));
    const chg1d = price / c[n - 2] - 1, chg1y = price / c[Math.max(0, n - 252)] - 1;

    const pv = pivots(d.h.slice(-130), d.l.slice(-130));
    const off = n - Math.min(130, n);
    const support = pv.lows.filter(x => x.p < price).sort((x, y) => y.p - x.p)[0];
    const resist = pv.highs.filter(x => x.p > price * 1.005).sort((x, y) => x.p - y.p)[0];

    /* Läge: strikt (alla villkor), balans (bransch och rekylstyrka blir varningar, RSI upp till 70)
       eller aktiv (som balans + utbrott som andra upplägg + nästan köpläge med halv risk) */
    const mode = ['strikt', 'balans', 'aktiv'].includes(opts.mode) ? opts.mode : 'strikt';
    const rsiHi = mode === 'strikt' ? 65 : 70;
    const hi40 = Math.max(...c.slice(n - 41, n - 1)), lo40 = Math.min(...c.slice(n - 41, n - 1));
    const volR = d.v[n - 1] / ((mean(d.v.slice(n - 21, n - 1)) || 1) * clamp(opts.dayFraction == null ? 1 : opts.dayFraction, 0.1, 1));
    const breakout = mode === 'aktiv' && price > hi40 && hi40 / lo40 - 1 < 0.15 && volR >= 1.5 && price > ma200 && ma200 > ma200Prev;

    /* Stop loss: under närmaste stöd om det ligger 1–3 ATR bort, annars 2 ATR */
    let stop = price - 2 * atrNow, stopWhy = '2 × ATR under kursen', supportFar = false;
    if (support) {
      const s = support.p - 0.25 * atrNow;
      if (price - s >= 1 * atrNow && price - s <= 3 * atrNow) { stop = s; stopWhy = 'strax under närmaste stöd'; }
      // Ligger närmaste stöd mer än 3,5 ATR bort är rekylen spretig
      supportFar = (price - support.p) / atrNow > 3.5;
    }
    if (breakout) { stop = price - 2 * atrNow; stopWhy = 'utbrott: 2 × ATR under kursen'; supportFar = false; }
    const R = price - stop;
    const target = price + 2 * R;
    const target2 = price + 3 * R;
    const resistance = resist ? resist.p : (hi52 > price * 1.005 ? hi52 : null);
    const rrToRes = resistance ? (resistance - price) / R : Infinity;

    /* Hålltid: en slumpmässig kurs behöver ungefär k² dagar för att röra sig k ATR */
    const k = (target - price) / atrNow;
    const days = k * k;
    const hold = { min: Math.max(3, Math.round(days * 0.6)), max: Math.round(days * 1.5), timeStop: Math.round(days * 1.5) };

    const risk = riskScore({ vol, mdd, beta: b, turnover });

    /* Marknaden: OMXS30 över sitt MA200? Och är aktien starkare än index? */
    /* Marknaden: index över stigande MA50, eller över stigande MA200 utan att vara i fritt fall.
       Relativ styrka: starkare än index senaste 3 mån, och har fallit mindre än index under rekylen. */
    let marketUp = null, rs3m = null, idxTxt = 'Ingen indexdata', pullRel = null, pullTxt = 'Ingen indexdata';
    if (idx) {
      const ic = clean(idx).c, m = ic.length;
      if (m >= 210) {
        const i50 = sma(ic, 50), i200 = sma(ic, 200), L = last(ic);
        const up50 = L > i50[m - 1] && i50[m - 1] > i50[m - 11];
        const up200 = L > i200[m - 1] && i200[m - 1] > i200[m - 21];
        const fall10 = L / ic[m - 11] - 1;
        marketUp = up50 || (up200 && fall10 > -0.04);
        idxTxt = `OMXS30 ${((L / i50[m - 1] - 1) * 100).toFixed(1).replace('.', ',')} % från MA50 (${i50[m - 1] > i50[m - 11] ? 'stigande' : 'fallande'}), ${((L / i200[m - 1] - 1) * 100).toFixed(1).replace('.', ',')} % från MA200`;
        if (n > 63) rs3m = (price / c[n - 64]) / (L / ic[m - 64]) - 1;
        // Rekylen: från högsta stängning senaste 20 dagarna till nu, aktien mot index
        const sDD = price / Math.max(...c.slice(-20)) - 1, iDD = L / Math.max(...ic.slice(-20)) - 1;
        pullRel = sDD - iDD;
        pullTxt = `Aktien ${(sDD * 100).toFixed(1).replace('.', ',')} %, index ${(iDD * 100).toFixed(1).replace('.', ',')} % från 20-dagarstoppen`;
      }
    }
    /* Händelser: rapport och X-dag (från Yahoo, om de finns) */
    const ev = opts.events || {}, nowMs = opts.now || Date.now();
    const daysTo = t => t ? Math.round((t - nowMs) / 86400e3) : null;
    const dRep = daysTo(ev.earnings), dDiv = daysTo(ev.exDiv);
    const reportSoon = dRep != null && dRep >= -1 && dRep <= 14;
    const divSoon = dDiv != null && dDiv >= 0 && dDiv <= 14;

    // Rörelsen måste vara värd att handla: mål minst 4 % bort, och kursen får inte stå still (t.ex. vid ett uppköpsbud)
    const rng20 = (Math.max(...c.slice(-20)) - Math.min(...c.slice(-20))) / price, tgtPct = target / price - 1;
    const pinned = rng20 < 0.03 && atrNow / price < 0.01;
    const checks = [
      { id: 'move', ok: tgtPct >= 0.04 && !pinned, must: true, text: 'Rörelsen är värd att handla: mål minst 4 % bort och kursen rör sig normalt', val: pinned ? `Kursen har bara rört sig ${(rng20 * 100).toFixed(1).replace('.', ',')} % på 20 dagar. Det ser ut som ett uppköpsbud eller en låst kurs.` : `Mål ${(tgtPct * 100).toFixed(1).replace('.', ',')} % bort` },
      { id: 'trend', ok: price > ma200 && ma200 > ma200Prev, must: true, text: 'Upptrend: kursen över ett stigande MA200', val: `MA200 ${ma200.toFixed(2)}, ${ma200 > ma200Prev ? 'stigande' : 'fallande'}` },
      { id: 'liq', ok: turnover >= 10e6, must: true, text: 'Tillräcklig likviditet: minst 10 Mkr per dag', val: fmtMkr(turnover) },
      { id: 'pull', ok: breakout || (price >= ma50 * 0.97 && price <= ma50 * 1.06), text: breakout ? 'Utbrott: nytt 40-dagarshögsta efter lugn period, på hög volym' : 'Nära MA50 (köpläge efter rekyl, inte utdragen)', val: breakout ? `Över ${hi40.toFixed(2)}, volym ${volR.toFixed(1)}× normalt` : `${((price / ma50 - 1) * 100).toFixed(1)} % från MA50` },
      { id: 'rsi', ok: breakout ? rsiNow <= 80 : rsiNow >= 35 && rsiNow <= rsiHi, text: breakout ? 'RSI högst 80 (inte extremt överköpt)' : `RSI mellan 35 och ${rsiHi} (inte överköpt)`, val: `RSI ${rsiNow.toFixed(0)}` },
      { id: 'turn', ok: breakout || price > c[n - 4], text: 'Har vänt upp de senaste dagarna', val: `${((price / c[n - 4] - 1) * 100).toFixed(1)} % på 3 dagar` },
      { id: 'rr', ok: rrToRes >= 2, text: 'Minst 2R upp till närmaste motstånd', val: resistance ? `${rrToRes.toFixed(1)} R till ${resistance.toFixed(2)}` : 'Inget motstånd i närheten' },
      { id: 'risk', ok: risk.score <= 7, text: 'Riskbetyg högst 7', val: `${risk.score} / 10` },
      { id: 'market', ok: marketUp !== false, text: 'Börsen i upptrend: index över stigande MA50, eller över stigande MA200 utan fritt fall', val: idxTxt },
      { id: 'rs', ok: rs3m == null || rs3m > 0, text: 'Starkare än börsen senaste 3 månaderna', val: rs3m == null ? 'Ingen indexdata' : `${rs3m >= 0 ? '+' : ''}${(rs3m * 100).toFixed(1).replace('.', ',')} % jämfört med OMXS30` },
      { id: 'rsPull', soft: mode !== 'strikt', ok: pullRel == null || pullRel >= -0.03, text: 'Har fallit mindre än börsen under rekylen', val: pullTxt },
      { id: 'sector', soft: mode !== 'strikt', ok: !opts.sector || opts.sector.n < 3 || opts.sector.breadth >= 0.5, text: 'Branschen går åt rätt håll: minst hälften av branschens aktier över MA50', val: !opts.sector || opts.sector.n < 3 ? 'Bransch okänd eller för få bolag' : `${opts.sector.name}: ${Math.round(opts.sector.breadth * opts.sector.n)} av ${opts.sector.n} över MA50, ${opts.sector.mom >= 0 ? '+' : ''}${(opts.sector.mom * 100).toFixed(1).replace('.', ',')} % senaste månaden` },
      { id: 'report', ok: !reportSoon, text: 'Ingen rapport de närmaste två veckorna', val: dRep == null ? 'Rapportdatum okänt, kontrollera hos Avanza' : dRep < 0 ? 'Rapport nyss' : `Rapport om ${dRep} dagar (${new Date(ev.earnings).toLocaleDateString('sv-SE')})` }
    ];
    const mustOk = checks.filter(x => x.must).every(x => x.ok);
    const hardFails = checks.filter(x => !x.soft && !x.ok), softFails = checks.filter(x => x.soft && !x.ok);
    const only = id => hardFails.length === 1 && hardFails[0].id === id;
    let verdict;
    const moveCk = checks.find(x => x.id === 'move'), trendCk = checks.find(x => x.id === 'trend'), liqCk = checks.find(x => x.id === 'liq');
    if (!moveCk.ok) verdict = { light: 'rod', title: 'Avstå: för liten rörelse', text: pinned ? 'Kursen står nästan still, vilket ofta betyder att någon har lagt ett bud på bolaget och kursen ligger fast nära budet. Då finns ingen swing att tjäna på, och courtaget äter upp vinsten.' : 'Målet ligger mindre än 4 % bort. Vinsten blir för liten jämfört med courtage och risk.' };
    else if (!mustOk || risk.score >= 9) verdict = { light: 'rod', title: 'Avstå enligt reglerna', text: !trendCk.ok ? 'Aktien är inte i en upptrend. Swing-upplägget handlar bara med trenden.' : !liqCk.ok ? 'För låg omsättning. Det kan bli svårt att sälja när du vill.' : 'Risken är mycket hög.' };
    else if (reportSoon && only('report')) verdict = { light: 'gul', title: 'Vänta på rapporten', text: `Allt annat stämmer, men bolaget rapporterar om ${dRep} dagar. Kursen kan hoppa 5–15 % över natten, förbi din stop loss. Vänta tills rapporten är ute.` };
    else if (marketUp === false && only('market')) verdict = { light: 'gul', title: 'Bevaka – börsen är svag', text: 'Aktien uppfyller allt, men hela börsen är i nedtrend. Då slår fler köp fel. Vänta, eller handla med halv risk.' };
    else if (!hardFails.length) verdict = { light: 'gron', title: breakout ? 'Köpläge: utbrott' : 'Köpläge enligt reglerna', text: breakout ? 'Aktien bryter upp till nytt högsta efter en lugn period, på hög volym. Kontrollera fundamentan innan du köper.' : 'Alla villkor i swing-upplägget är uppfyllda. Kontrollera fundamentan innan du köper.' };
    else if (mode === 'aktiv' && hardFails.length === 1 && ['rsi', 'turn', 'rs'].includes(hardFails[0].id)) verdict = { light: 'gron', half: true, title: 'Nästan köpläge – halv risk', text: `Ett mjukare villkor saknas (${hardFails[0].text.toLowerCase()}). Läget Aktiv tillåter köp med halv risk.` };
    else verdict = { light: 'gul', title: 'Bevaka', text: 'Trenden är rätt, men alla villkor är inte uppfyllda. Lägg aktien på bevakning och vänta på bättre läge.' };

    /* Positionsstorlek */
    const riskKr = cash * riskPct / 100 * (verdict.half ? 0.5 : 1);
    let shares = Math.floor(riskKr / (R * fx));
    const capShares = Math.floor(cash * 0.15 / (price * fx));
    const capped = shares > capShares; if (capped) shares = capShares;
    // Testläge för liten kassa (under 5 000 kr): procentreglerna ger 0 aktier,
    // så köp så många som ryms i kassan och lär dig processen.
    const test = cash < 5000;
    if (test) shares = Math.max(shares, Math.floor(cash / (price * fx)));
    // Courtage: köp och sälj, enligt vald courtageklass
    const ck = opts.courtage || { pct: 0.25, min: 1 };
    const fee = v => ck.fixed != null ? ck.fixed : Math.max(ck.min || 0, (ck.pct || 0) / 100 * v);
    const value0 = shares * price * fx, fees = shares ? fee(value0) + fee(shares * target * fx) : 0;
    const grossGain = shares * (target - price) * fx, netGain = grossGain - fees;
    const warnings = [];
    if (shares && fees > 0.3 * grossGain) warnings.push(`Courtaget (ca ${fees.toFixed(0)} kr för köp och sälj) äter ${Math.round(fees / Math.max(grossGain, 1) * 100)} % av vinsten vid mål. ${ck.pct > 0 || ck.fixed ? 'Med Avanzas courtageklass Start (0 kr för den som har under 50 000 kr hos Avanza) slipper du det.' : ''}`);
    if (shares && verdict.light === 'gron' && fees > 0.5 * grossGain) verdict = { light: 'gul', title: 'Courtaget äter vinsten', text: `Upplägget stämmer, men med ${shares} aktier blir vinsten vid mål ca ${grossGain.toFixed(0)} kr före och ${netGain.toFixed(0)} kr efter courtage. Byt courtageklass eller handla för ett större belopp.` };
    if (divSoon) warnings.push(`X-dag för utdelning om ${dDiv} dagar (${new Date(ev.exDiv).toLocaleDateString('sv-SE')}). Kursen faller då med ungefär utdelningen, vilket kan lösa ut din stop loss i onödan.`);
    softFails.forEach(x => warnings.push(`${x.text}: nej (${x.val}). I läget ${mode === 'balans' ? 'Balanserad' : 'Aktiv'} är det en varning, inget krav.`));
    if (supportFar) warnings.push('Närmaste stöd ligger mer än 3,5 ATR under kursen. Rekylen är spretig, och stop loss hamnar mitt i ingenmansland. Avstå hellre.');
    if (test && shares <= 2) warnings.push('Med så få aktier går det inte att sälja hälften vid mål 1. Sälj allt vid mål 1 (2R).');

    return {
      price, chg1d, chg1y, marketUp, rs3m, ma50, ma200, rsi: rsiNow, atr: atrNow, vol, mdd, beta: b, turnover, hi52, lo52,
      support: support ? support.p : null, resistance, stop, stopWhy, R, target, target2, rrToRes, hold, risk, checks, verdict, warnings, reportDays: dRep, exDivDays: dDiv, mode, setup: breakout ? 'utbrott' : 'rekyl',
      position: { shares, value: shares * price * fx, maxLoss: shares * R * fx + fees / 2, riskKr, capped, test, fees, grossGain, netGain },
      series: { t: d.t.slice(-252), c: c.slice(-252), m50: m50.slice(-252), m200: m200.slice(-252) },
      pivotOffset: off
    };
  }

  function fmtMkr(x) { return x >= 1e6 ? (x / 1e6).toFixed(1).replace('.', ',') + ' Mkr/dag' : Math.round(x / 1e3) + ' tkr/dag'; }

  /* Exempeldata för demoläget, så att appen går att prova utan Worker */
  function demoSeries(seed, drift = 0.0006) {
    let s = seed >>> 0 || 1; const rnd = () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 4294967296; };
    const g = () => { let u = 0, v = 0; while (!u) u = rnd(); while (!v) v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
    const d = { t: [], o: [], h: [], l: [], c: [], v: [] }; let p = 100, t = Date.UTC(2023, 11, 1) / 1000;
    for (let i = 0; i < 760; i++) {
      t += 86400; const wd = new Date(t * 1000).getUTCDay(); if (wd === 0 || wd === 6) { i--; continue; }
      const o = p; p = p * Math.exp(drift + 0.017 * g()); const hi = Math.max(o, p) * (1 + rnd() * 0.01), lo = Math.min(o, p) * (1 - rnd() * 0.01);
      d.t.push(t); d.o.push(o); d.h.push(hi); d.l.push(lo); d.c.push(p); d.v.push(Math.round(80000 + rnd() * 120000));
    }
    return d;
  }

  /* Journalstatistik */
  function journalStats(trades) {
    const closed = trades.filter(t => t.exit != null);
    const rs = closed.map(t => (t.exit - t.entry) / (t.entry - (t.stop0 ?? t.stop)));
    const wins = rs.filter(x => x > 0);
    return {
      count: closed.length, open: trades.length - closed.length,
      winRate: closed.length ? wins.length / closed.length : null,
      avgR: rs.length ? mean(rs) : null,
      totalKr: closed.reduce((s, t) => s + (t.exit - t.entry) * t.shares * (t.fx || 1), 0)
    };
  }

  /* ---------- Screener: hur intressant är aktien just nu? ----------
     opts.dayFraction: hur stor del av handelsdagen som gått (för volym under dagen). */
  function screen(raw, idx, opts = {}) {
    const a = analyze(raw, idx, opts);
    const d = clean(raw), n = d.c.length, v = d.v;
    const avgVol = mean(v.slice(n - 21, n - 1)) || 1;
    const frac = clamp(opts.dayFraction == null ? 1 : opts.dayFraction, 0.1, 1);
    const volRatio = v[n - 1] / (avgVol * frac);
    const prevHigh = Math.max(...d.h.slice(n - 252, n - 1));
    const ck = id => a.checks.find(x => x.id === id).ok;
    const reasons = []; let score = 0;
    const r = (pts, txt) => { score += pts; if (txt) reasons.push(txt); };
    if (a.verdict.light === 'gron' && a.verdict.half) r(4, 'Nästan köpläge, halv risk');
    else if (a.verdict.light === 'gron') r(5, a.setup === 'utbrott' ? 'Köpläge: utbrott på hög volym' : 'Köpläge enligt reglerna');
    else if (ck('trend') && ck('pull') && ck('turn')) r(3, 'Rekyl mot MA50 i upptrend som vänder upp');
    if (ck('trend') && a.price >= prevHigh) r(2, 'Nytt 52-veckorshögsta');
    if (volRatio >= 2) r(2, `Ovanligt hög volym (${volRatio.toFixed(1).replace('.', ',')}×)`);
    if (a.rs3m != null && a.rs3m > 0.05) r(1, `Starkare än börsen (+${(a.rs3m * 100).toFixed(0)} %)`);
    if (Math.abs(a.chg1d) >= 0.03) r(1, `Stor rörelse idag (${a.chg1d >= 0 ? '+' : ''}${(a.chg1d * 100).toFixed(1).replace('.', ',')} %)`);
    if (!ck('trend')) score -= 3;
    if (!ck('liq')) score -= 3;
    if (a.risk.score >= 8) score -= 2;
    const LBL = { sector: 'branschen i upptrend', rsPull: 'föll mindre än börsen i rekylen', report: 'ingen rapport inom två veckor', trend: 'upptrend (över stigande MA200)', liq: 'likviditet', pull: 'läge nära MA50', rsi: a.mode === 'strikt' ? 'RSI 35–65' : 'RSI 35–70', turn: 'vändning uppåt', rr: 'minst 2R till motstånd', risk: 'riskbetyg högst 7', market: 'börsen i upptrend', rs: 'starkare än börsen' };
    const missing = a.checks.filter(x => !x.ok && !x.soft).map(x => LBL[x.id] || x.text);
    const ret20 = d.c.length > 21 ? a.price / d.c[d.c.length - 22] - 1 : 0;
    return { score, reasons, missing, aboveMa50: a.price > a.ma50, ret20, light: a.verdict.light, half: !!a.verdict.half, setup: a.setup, price: a.price, chg1d: a.chg1d, volRatio, risk: a.risk.score, stop: a.stop, target: a.target, rs3m: a.rs3m };
  }

  /* ---------- Backtest: hur hade reglerna gått på den här aktien? ----------
     Simulerar en affär i taget. Köp på stängning signaldagen. Stop: stöd eller 2 ATR.
     Sälj hälften vid 2R, resten vid 3R eller släpande stop 2 ATR under högsta stängning.
     Tidsstopp om mål 1 inte nåtts. Variant 'alla' = alla villkor utom riskbetyget,
     variant 'grund' = upptrend + nära MA50 + vänt upp. */
  function backtest(raw, idx, variant = 'alla', opts = {}) {
    const d = clean(raw), n = d.c.length, c = d.c;
    if (n < 260) return null;
    const m50 = sma(c, 50), m200 = sma(c, 200), R = rsi(c), A_ = atr(d.h, d.l, c);
    let imap = null;
    if (idx) { const ic = clean(idx), im = sma(ic.c, 200), i50 = sma(ic.c, 50); imap = new Map(); ic.t.forEach((t, i) => imap.set(Math.floor(t / 86400), { c: ic.c[i], m: im[i], m50: i50, m200: im, i, arr: ic.c })); }
    const day = t => Math.floor(t / 86400);
    const trades = []; let i = 220;
    const vr = variant === 'alla' ? 'strikt' : variant;
    // Regellabbet: egna värden på reglerna
    const P = Object.assign({ rsiLo: 35, rsiHi: vr === 'strikt' ? 65 : 70, rrMin: 2, liqMin: 10, tgtR: 2, useMkt: true, useRs: true, useRsPull: vr === 'strikt', breakout: vr === 'aktiv', half: vr === 'aktiv' }, vr === 'labb' ? opts.params || {} : {});
    const rsiHi = P.rsiHi;
    while (i < n - 1) {
      const p = c[i], at = A_[i];
      const trend = p > m200[i] && m200[i] > m200[i - 20];
      const pull = p >= m50[i] * 0.97 && p <= m50[i] * 1.06;
      const turn = p > c[i - 3];
      let brk = false;
      if (P.breakout && trend) {
        const h40 = Math.max(...c.slice(i - 40, i)), l40 = Math.min(...c.slice(i - 40, i));
        brk = p > h40 && h40 / l40 - 1 < 0.15 && d.v[i] >= 1.5 * (mean(d.v.slice(i - 20, i)) || 1);
      }
      let ok = trend && ((pull && turn) || brk), w = 1;
      let stop = p - 2 * at;
      const lowWin = d.l.slice(i - 40, i + 1), hiWin = d.h.slice(i - 130, i);
      const sup = Math.min(...lowWin.slice(-15));
      if (!brk && p - (sup - 0.25 * at) >= at && p - (sup - 0.25 * at) <= 3 * at) stop = sup - 0.25 * at;
      const Rk = p - stop;
      const rg = (Math.max(...c.slice(i - 19, i + 1)) - Math.min(...c.slice(i - 19, i + 1))) / p;
      const moveOk = (p + 2 * Rk) / p - 1 >= 0.04 && !(rg < 0.03 && at / p < 0.01);
      if (vr !== 'grund' && trend && (pull || brk)) {
        const liq = mean(c.slice(i - 59, i + 1).map((x, k) => x * d.v[i - 59 + k])) * (opts.fx || 1) >= P.liqMin * 1e6;
        const rsiOk = brk ? R[i] <= 80 : R[i] >= P.rsiLo && R[i] <= rsiHi;
        const res = hiWin.filter(h => h > p * 1.005);
        const rr = brk || !res.length ? 9 : (Math.min(...res) - p) / Rk;
        let mkt = true, rs = true, rsPull = true;
        const ix = imap && imap.get(day(d.t[i]));
        if (ix && ix.m && ix.i >= 63) {
          const j0 = ix.i, a50 = ix.m50, a200 = ix.m200, A2 = ix.arr;
          const up50 = A2[j0] > a50[j0] && a50[j0] > a50[j0 - 10];
          const up200 = A2[j0] > a200[j0] && a200[j0] > a200[j0 - 20];
          mkt = up50 || (up200 && A2[j0] / A2[j0 - 10] - 1 > -0.04);
          rs = (p / c[i - 63]) / (A2[j0] / A2[j0 - 63]) > 1;
          const sDD = p / Math.max(...c.slice(i - 19, i + 1)) - 1, iDD = A2[j0] / Math.max(...A2.slice(j0 - 19, j0 + 1)) - 1;
          rsPull = sDD - iDD >= -0.03;
        }
        const t2 = brk || turn;
        const soft = [rsiOk, rs || !P.useRs, t2].filter(x => !x).length;
        const base = liq && rr >= P.rrMin && (mkt || !P.useMkt) && (rsPull || !P.useRsPull);
        if (base && soft === 0) ok = true;
        else if (P.half && base && soft === 1 && (pull || brk)) { ok = true; w = 0.5; }
        else ok = false;
      }
      if (!ok || !moveOk || !(Rk > 0)) { i++; continue; }
      const k = P.tgtR * Rk / at, tStop = Math.round(k * k * 1.5);
      const t1 = p + P.tgtR * Rk, t2 = p + (P.tgtR + 1) * Rk;
      let curStop = stop, half = false, hiClose = p, result = 0, j = i + 1, exitP = null, why = '';
      for (; j < n; j++) {
        const o = d.o[j], h = d.h[j], l = d.l[j], cl = c[j];
        if (l <= curStop) { exitP = Math.min(o, curStop); why = half ? 'Släpande stop' : (curStop >= p ? 'Stop på köppris' : 'Stop loss'); break; }
        if (!half && h >= t1) { half = true; result += 0.5 * P.tgtR; curStop = Math.max(curStop, p); }
        if (half && h >= t2) { exitP = t2; why = 'Mål 2'; break; }
        if (!half && h >= p + Rk) curStop = Math.max(curStop, p);
        hiClose = Math.max(hiClose, cl);
        if (half) curStop = Math.max(curStop, hiClose - 2 * A_[j]);
        if (!half && j - i >= tStop) { exitP = cl; why = 'Tidsstopp'; break; }
      }
      if (exitP == null) { exitP = c[n - 1]; why = 'Öppen'; j = n - 1; }
      const rest = half ? 0.5 : 1;
      result += rest * (exitP - p) / Rk;
      trades.push({ in: i, out: j, entry: p, exit: exitP, r: result * w, w, why, date: d.t[i], days: j - i });
      i = j + 1;
    }
    const closed = trades.filter(t => t.why !== 'Öppen');
    const rs = closed.map(t => t.r);
    let eq = 0, peak = 0, mdd = 0; const curve = [];
    for (const t of closed) { eq += t.r; peak = Math.max(peak, eq); mdd = Math.max(mdd, peak - eq); curve.push(eq); }
    return {
      variant, trades, count: closed.length,
      winRate: closed.length ? rs.filter(x => x > 0).length / closed.length : null,
      avgR: rs.length ? mean(rs) : null, totalR: rs.reduce((s, x) => s + x, 0), maxDdR: mdd,
      avgDays: closed.length ? mean(closed.map(t => t.days)) : null, curve,
      years: (d.t[n - 1] - d.t[220]) / 86400 / 365
    };
  }

  /* ---------- Portföljrisk för öppna affärer ---------- */
  function portfolio(trades, cash, extra) {
    const open = trades.filter(t => t.exit == null).concat(extra ? [extra] : []);
    const rows = open.map(t => {
      const fx = t.fx || 1, val = t.entry * t.shares * fx;
      const risk = Math.max(0, (t.entry - t.stop) * t.shares * fx);
      return { name: t.name, sector: t.sector || 'Okänd bransch', val, risk, pct: cash ? val / cash : 0, extra: t === extra };
    });
    const totalRisk = rows.reduce((s, r) => s + r.risk, 0), exposure = rows.reduce((s, r) => s + r.val, 0);
    const sectors = {}; rows.forEach(r => { sectors[r.sector] = (sectors[r.sector] || 0) + 1; });
    const warn = [];
    if (cash && totalRisk / cash > 0.06) warn.push(`Total risk ${(totalRisk / cash * 100).toFixed(1).replace('.', ',')} % av kassan. Håll den under 6 %.`);
    if (rows.length > 8) warn.push(`${rows.length} öppna positioner. Max 5–8 för att hinna följa dem.`);
    rows.filter(r => r.pct > 0.15).forEach(r => warn.push(`${r.name} är ${(r.pct * 100).toFixed(0)} % av kassan. Max 10–15 % per aktie.`));
    Object.entries(sectors).filter(([s, k]) => k > 3 && s !== 'Okänd bransch').forEach(([s, k]) => warn.push(`${k} aktier i ${s}. Max 2–3 per bransch.`));
    if (cash && exposure > cash) warn.push('Positionerna är värda mer än kassan. Kontrollera kassabeloppet i Inställningar.');
    return { rows, count: rows.length, totalRisk, riskPct: cash ? totalRisk / cash : 0, exposure, exposurePct: cash ? exposure / cash : 0, sectors, warn };
  }

  /* Larm för en öppen affär. trade: {entry, stop0, stop, target, target2, atr, date, timeStop}
     q: {price, highClose (högsta stängning sedan köpet), days (handelsdagar sedan köpet)}
     flags: vilka larm som redan skickats. Returnerar nya larm och uppdaterade flaggor. */
  function tradeAlerts(trade, q, flags = {}) {
    const f = Object.assign({}, flags), out = [];
    const R0 = trade.entry - (trade.stop0 ?? trade.stop);
    const fmt = x => Number(x).toFixed(2).replace('.', ',');
    const rNow = R0 > 0 ? (q.price - trade.entry) / R0 : 0;
    const add = (id, prio, title, msg) => { if (!f[id]) { f[id] = 1; out.push({ id, prio, title, msg }); } };
    if (q.price <= trade.stop) add('stop', 5, `Under stop loss: ${trade.name}`, `Kursen ${fmt(q.price)} är under din stop loss ${fmt(trade.stop)}. Kontrollera att säljordern har gått igenom hos Avanza.`);
    if (trade.target && q.price >= trade.target) f.r1 = 1; // mål 1 ersätter +1R-larmet
    if (R0 > 0 && q.price >= trade.entry + R0 && trade.stop < trade.entry) add('r1', 4, `+1R nått: ${trade.name}`, `Kursen ${fmt(q.price)} har nått +1R. Flytta stop loss till köppriset ${fmt(trade.entry)}, så kan affären inte längre gå med förlust.`);
    if (trade.target && R0 > 0 && !f.t1 && q.price < trade.target && q.price >= trade.target - 0.5 * R0) add('near', 3, `Nära mål 1: ${trade.name}`, `Kursen ${fmt(q.price)} är bara ${fmt(trade.target - q.price)} från mål 1 (${fmt(trade.target)}). Du behöver inte göra något än. Du får en ny notis när målet nås.`);
    if (trade.target && q.price >= trade.target) add('t1', 4, `Mål 1 nått: ${trade.name}`, `Kursen ${fmt(q.price)} har nått mål 1 (${fmt(trade.target)}, +2R). Sälj halva innehavet och ändra sedan din stop loss i Avanza så att den gäller bara de aktier du har kvar, på köpkursen ${fmt(trade.entry)} eller högre. Låt resten löpa mot ${fmt(trade.target2)} med släpande stop 2 × ATR under högsta stängning, just nu ${fmt(q.highClose - 2 * trade.atr)}.`);
    if (trade.target2 && q.price >= trade.target2) add('t2', 4, `Mål 2 nått: ${trade.name}`, `Kursen ${fmt(q.price)} har nått mål 2 (${fmt(trade.target2)}, +3R). Sälj resten, eller dra upp stop loss tätt under kursen.`);
    if (flags.t1 && trade.atr && q.price <= q.highClose - 2 * trade.atr) add('trail', 4, `Släpande stop nådd: ${trade.name}`, `Kursen ${fmt(q.price)} har fallit 2 × ATR från högsta stängningen ${fmt(q.highClose)}. Enligt planen säljer du resten nu.`);
    if (trade.timeStop && q.days >= trade.timeStop && !f.t1) add('time', 3, `Tidsstopp: ${trade.name}`, `Affären har legat i ${q.days} handelsdagar utan att nå mål 1 (står på ${rNow >= 0 ? '+' : ''}${rNow.toFixed(1).replace('.', ',')}R). Enligt planen säljer du och letar nästa läge.`);
    return { alerts: out, flags: f, rNow };
  }

  const api = { clean, sma, rsi, atr, maxDrawdown, beta, pivots, riskScore, analyze, demoSeries, journalStats, fmtMkr, tradeAlerts, screen, backtest, portfolio };
  root.Analys = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
