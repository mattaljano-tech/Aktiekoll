/* Aktiekollen – gränssnittet */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const nf = (x, d = 2) => Number(x).toLocaleString('sv-SE', { minimumFractionDigits: d, maximumFractionDigits: d });
  const kr = x => Math.round(x).toLocaleString('sv-SE') + ' kr';
  const pct = (x, d = 1) => (x >= 0 ? '+' : '') + nf(x * 100, d) + ' %';
  const store = {
    get(k, d) { try { const v = localStorage.getItem('ak_' + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('ak_' + k, JSON.stringify(v)); } catch (e) { } }
  };
  const css = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

  let settings = Object.assign({ cash: 50000, riskPct: 1, worker: '', syncKey: '', mode: 'strikt' }, store.get('settings', {}));
  // Appen och Workern ligger på samma adress: använd den automatiskt
  if (store.get('settings', {}).worker === undefined && /^https?:$/.test(location.protocol) && !/^(localhost|127\.)/.test(location.hostname)) settings.worker = location.origin;
  const isDemo = () => !settings.worker;

  /* ---------- Data ---------- */
  const DEMO = [
    { symbol: 'DEMO-A', name: 'Demo Bygg AB (påhittad)', exchange: 'Demo', seed: 1, drift: 0.0008 },
    { symbol: 'DEMO-B', name: 'Demo Verkstad AB (påhittad)', exchange: 'Demo', seed: 5, drift: -0.0005 },
    { symbol: 'DEMO-C', name: 'Demo Tech AB (påhittad)', exchange: 'Demo', seed: 9, drift: 0.0012 },
    { symbol: 'DEMO-D', name: 'Demo Fastighet AB (påhittad)', exchange: 'Demo', seed: 21, drift: 0.0003 }
  ];
  const memo = new Map();
  async function api(path) {
    const base = settings.worker.replace(/\/+$/, '');
    const r = await fetch(base + path);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || ('Fel ' + r.status));
    return j;
  }
  async function search(q) {
    if (isDemo()) return DEMO.filter(d => (d.name + d.symbol).toLowerCase().includes(q.toLowerCase()) || q.length < 2);
    return api('/search?q=' + encodeURIComponent(q));
  }
  async function chart(symbol) {
    if (isDemo()) {
      const d = DEMO.find(x => x.symbol === symbol) || DEMO[0];
      return Object.assign(Analys.demoSeries(d.seed, d.drift), { symbol: d.symbol, name: d.name, currency: 'SEK' });
    }
    const key = symbol;
    const hit = memo.get(key);
    if (hit && Date.now() - hit.at < 10 * 60e3) return hit.data;
    const data = await api('/chart?symbol=' + encodeURIComponent(symbol) + '&range=3y');
    memo.set(key, { at: Date.now(), data });
    return data;
  }
  async function fxRate(cur) {
    if (!cur || cur === 'SEK' || isDemo()) return 1;
    try { const d = await chart(cur + 'SEK=X'); const c = d.c.filter(x => x != null); return c[c.length - 1] || 1; } catch (e) { return 1; }
  }
  const indexSeries = async () => isDemo() ? Analys.demoSeries(99, 0.0004) : chart('^OMX').catch(() => null);

  /* ---------- Navigering ---------- */
  function show(v) {
    document.querySelectorAll('.view').forEach(s => s.hidden = s.id !== 'v-' + v);
    document.querySelectorAll('.tabs button').forEach(b => { if (b.dataset.v === v) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
    if (v === 'idag') renderIdag();
    if (v === 'bevakning') renderWatch();
    if (v === 'journal') { renderJournal(); renderPortfolio(); }
    if (v === 'installningar') fillSettings();
    window.scrollTo(0, 0);
    try { history.replaceState(null, '', '#' + v + location.search.replace(/^.*/, '')); } catch (e) { }
  }
  document.querySelector('.tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) show(b.dataset.v); });
  document.querySelector('.gear').addEventListener('click', () => show('installningar'));

  /* ---------- Sök ---------- */
  let tmr, lastQ = '';
  $('q').addEventListener('input', () => {
    clearTimeout(tmr);
    const q = $('q').value.trim();
    if (q.length < 2 && !isDemo()) { $('results').innerHTML = ''; return; }
    tmr = setTimeout(async () => {
      lastQ = q;
      try {
        const res = await search(q);
        if (q !== lastQ) return;
        $('results').innerHTML = res.length ? res.slice(0, 8).map(r => `<li><button data-s="${esc(r.symbol)}" data-n="${esc(r.name)}" data-sec="${esc(r.sector || '')}"><span><b>${esc(r.name)}</b><span class="small mut">${esc(r.symbol)}</span></span><span class="ex">${esc(r.exchange)}</span></button></li>`).join('') : '<li><button disabled><span class="mut">Inga träffar</span></button></li>';
      } catch (e) { $('results').innerHTML = `<li><button disabled><span class="mut">Sökningen misslyckades: ${esc(e.message)}</span></button></li>`; }
    }, 280);
  });
  $('q').addEventListener('focus', () => { if (isDemo() && !$('q').value) $('q').dispatchEvent(new Event('input')); });
  $('results').addEventListener('click', e => {
    const b = e.target.closest('button[data-s]'); if (!b) return;
    $('results').innerHTML = ''; $('q').value = b.dataset.n; $('q').blur();
    analyse(b.dataset.s, b.dataset.n, b.dataset.sec);
  });

  /* ---------- Analys ---------- */
  let current = null;
  const sectors = store.get('sectors', {});
  async function analyse(symbol, name, sector) {
    if (sector) { sectors[symbol] = sector; store.set('sectors', sectors); }
    show('analys');
    $('out').innerHTML = `<div class="loading"><div class="spin"></div>Hämtar kurser och räknar på ${esc(name || symbol)} …</div>`;
    try {
      const [d, idx, events, sector] = await Promise.all([chart(symbol), indexSeries(), isDemo() ? Promise.resolve({}) : api('/events?symbol=' + encodeURIComponent(symbol)).catch(() => ({})), isDemo() ? Promise.resolve(null) : api('/sector?symbol=' + encodeURIComponent(symbol)).catch(() => null)]);
      const fx = await fxRate(d.currency);
      const a = Analys.analyze(d, idx, { cash: settings.cash, riskPct: settings.riskPct, fx, events, sector: sector && sector.name ? sector : null, mode: settings.mode });
      current = { symbol, name: d.name || name || symbol, currency: d.currency || 'SEK', fx, a, d, idx, sector: sectors[symbol] || '' };
      const w = store.get('watch', []); const wi = w.find(x => x.symbol === symbol);
      if (wi) { wi.light = a.verdict.light; wi.risk = a.risk.score; wi.at = today(); store.set('watch', w); }
      render();
    } catch (e) {
      $('out').innerHTML = `<div class="card err"><h3>Det gick inte att analysera ${esc(name || symbol)}</h3><p class="small" style="margin:0">${esc(e.message)}</p>${isDemo() ? '' : '<p class="small mut" style="margin:8px 0 0">Kontrollera Worker-adressen under Inställningar.</p>'}</div>`;
    }
  }

  const ICON_OK = '<svg viewBox="0 0 24 24" aria-label="Uppfyllt"><circle cx="12" cy="12" r="11" fill="var(--up)"/><path d="M7 12.5l3.2 3.2L17 9" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const ICON_NO = '<svg viewBox="0 0 24 24" aria-label="Inte uppfyllt"><circle cx="12" cy="12" r="11" fill="var(--dn)"/><path d="M8 8l8 8M16 8l-8 8" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/></svg>';
  const FUND = ['Jag kan förklara hur bolaget tjänar pengar', 'Vinsten följs av ett positivt kassaflöde', 'Skuldsättningen är rimlig (nettoskuld/EBITDA under ca 3)', 'Värderingen är rimlig mot branschen', 'Inga rapporter eller utdelningar inom de närmaste dagarna'];

  function render() {
    const { symbol, name, currency, a } = current;
    const cur = currency === 'SEK' ? 'kr' : currency;
    const p = x => nf(x) + ' ' + cur;
    const holdTxt = a.hold.max < 10 ? `${a.hold.min}–${a.hold.max} handelsdagar` : `ca ${Math.max(1, Math.round(a.hold.min / 5))}–${Math.round(a.hold.max / 5)} veckor`;
    const fundChecks = store.get('fund_' + symbol, []);
    const inWatch = store.get('watch', []).some(x => x.symbol === symbol);
    const segCol = i => i < 3 ? css('--up') : i < 6 ? css('--amb') : css('--dn');
    const partLab = { volatilitet: 'Volatilitet', drawdown: 'Största fall', beta: 'Beta', likviditet: 'Likviditet' };

    const PLAIN = { sector: 'Branschen går åt rätt håll', rsPull: 'Har fallit mindre än börsen under rekylen', report: 'Ingen rapport de närmaste två veckorna', trend: 'Går uppåt sedan länge', liq: 'Tillräckligt många handlar aktien', pull: 'Har tagit en paus, inte för dyr just nu', rsi: 'Inte överhettad', turn: 'Har vänt upp igen', rr: 'Har plats att stiga minst dubbelt så mycket som risken', risk: 'Inte för riskabel', market: 'Börsen i stort mår bra', rs: 'Starkare än börsen senaste 3 månaderna' };
    const okN = a.checks.filter(c => c.ok).length, missing = a.checks.filter(c => !c.ok).map(c => (PLAIN[c.id] || c.text).toLowerCase());
    const L = a.verdict.light, stampTxt = { gron: 'Köpläge', gul: 'Bevaka', rod: 'Avstå' }[L] || 'Bevaka';
    const gain = a.position.shares * (a.target - a.price) * (current.fx || 1);
    const say = L === 'gron'
      ? `${a.verdict.half ? esc(a.verdict.text) + ' ' : ''}Köp <b>${a.position.shares} st</b> för ${kr(a.position.value)}. Sälj om den faller till <b>${p(a.stop)}</b>, då förlorar du högst ${kr(a.position.maxLoss)}. ${a.position.shares <= 2 ? 'Sälj allt' : 'Ta hem vinst'} vid <b>${p(a.target)}</b>, ungefär +${kr(gain)}. Räkna med ${holdTxt}.`
      : L === 'gul'
        ? (a.verdict.title === 'Vänta på rapporten' ? esc(a.verdict.text) : `Vänta. Det här saknas: ${esc(missing.join(', '))}. Lägg aktien på bevakning, så säger appen till när allt stämmer.`)
        : `Låt bli just nu. ${esc(a.verdict.text)}`;
    const sum = (t, small, open, inner, id) => `<details class="more"${open ? ' open' : ''}${id ? ` id="${id}"` : ''}><summary>${t}${small ? `<small>${small}</small>` : ''}</summary><div class="in">${inner}</div></details>`;

    $('out').innerHTML = `
      <div class="qhead"><div><h2>${esc(name)}</h2><span class="small mut">${esc(symbol)}${isDemo() ? ' · påhittad exempeldata' : ''}</span></div>
        <div class="qprice"><b class="num">${p(a.price)}</b><span class="num small" style="color:${a.chg1d >= 0 ? 'var(--up)' : 'var(--dn)'}">${pct(a.chg1d, 2)} idag</span> <span class="small mut num">${pct(a.chg1y, 0)} på ett år</span></div></div>

      <div class="verdict ${L}">
        <div class="vt"><h2>${L === 'gron' ? (a.verdict.half ? 'Nästan köpläge' : a.setup === 'utbrott' ? 'Köpläge: utbrott' : 'Köpläge') : L === 'gul' ? 'Inte riktigt än' : 'Avstå'}</h2>${a.verdict.half ? '<span class="stamp gul">Halv risk</span>' : ''}<span class="stamp ${L}">${okN} av ${a.checks.length} villkor</span></div>
        <div class="say">${say}</div>
        <div id="newsWarn" class="say" hidden></div>
        ${(a.warnings || []).map(w => `<div class="say"><span class="lvl l2">Obs</span> ${esc(w)}</div>`).join('')}
        <div class="actions"><button id="watchBtn">${inWatch ? 'Sluta bevaka' : 'Bevaka'}</button><button class="pri" id="journalBtn">Jag har köpt</button></div>
      </div>

      <div class="card"><h3>Senaste året</h3><div class="fig"><svg id="pchart" role="img" aria-label="Kursgraf med glidande medelvärden och planens nivåer"></svg></div>
        <div class="legend"><span style="--c:var(--ink)">Kurs</span><span style="--c:var(--brandt)">Snitt 50 dagar</span><span style="--c:var(--amb)">Snitt 200 dagar</span><span style="--c:var(--up)">Mål</span><span style="--c:var(--dn)">Stop loss</span></div></div>

      ${sum('Kontrollistan', `${okN} av ${a.checks.length}`, L !== 'gron', `<ul class="checks">${a.checks.map(c => `<li>${c.ok ? ICON_OK : ICON_NO}<div>${PLAIN[c.id] || c.text}<small>${esc(c.text)}: ${esc(String(c.val).replace(/(\d)\.(\d)/g, '$1,$2'))}</small></div></li>`).join('')}</ul>`)}

      ${sum('Planen steg för steg', '', false, `
        <div class="plan">
          <div class="pl"><span>Köp runt</span><b class="num">${p(a.price)}</b><small>Lägg en limitorder</small></div>
          <div class="pl stop"><span>Stop loss</span><b class="num">${p(a.stop)}</b><small>${a.stopWhy}, ${pct(a.stop / a.price - 1)}</small></div>
          <div class="pl tgt"><span>Mål 1, sälj hälften</span><b class="num">${p(a.target)}</b><small>${pct(a.target / a.price - 1)}</small></div>
          <div class="pl tgt"><span>Mål 2, resten</span><b class="num">${p(a.target2)}</b><small>${pct(a.target2 / a.price - 1)}</small></div>
          <div class="pl"><span>Antal aktier${a.position.test ? ' (testläge)' : ''}</span><b class="num">${a.position.shares.toLocaleString('sv-SE')} st</b><small>${kr(a.position.value)}${a.position.test ? ', kassan under 5 000 kr' : a.position.capped ? ', max 15 % av kassan' : ''}</small></div>
          <div class="pl"><span>Hålltid</span><b>${holdTxt}</b><small>Sälj efter ${a.hold.timeStop} handelsdagar om målet inte nåtts</small></div>
        </div>
        <ol class="steps small">
          <li>Lägg stop loss på <b class="num">${p(a.stop)}</b> direkt när köpet gått igenom. Max förlust blir ${kr(a.position.maxLoss)}.</li>
          <li>När kursen når <b class="num">${p(a.price + a.R)}</b>: flytta stop loss till köppriset. Då kan du inte längre förlora på affären.</li>
          <li>Vid <b class="num">${p(a.target)}</b>: sälj hälften. Låt resten löpa mot ${p(a.target2)}.</li>
          <li>Flytta aldrig stop loss nedåt.</li>
        </ol>`)}

      ${sum('Riskbetyg', `${a.risk.score} av 10, ${a.risk.level.toLowerCase()}`, false, `
        <div class="gauge"><div class="sc num">${a.risk.score}<span class="small mut">/10</span></div><div style="flex:1"><div class="segs">${Array.from({ length: 10 }, (_, i) => `<i style="${i < a.risk.score ? 'background:' + segCol(i) : ''}"></i>`).join('')}</div><div class="small mut" style="margin-top:6px">${a.risk.level} risk</div></div></div>
        <div class="bars">${Object.entries(a.risk.parts).map(([k, v]) => `<div class="bar"><span>${partLab[k]}</span><div class="t"><i style="width:${v * 10}%;background:${v < 3.5 ? 'var(--up)' : v < 6.5 ? 'var(--amb)' : 'var(--dn)'}"></i></div><span class="num small">${nf(v, 0)}</span></div>`).join('')}</div>
        <div class="kv">
          <div><span>Svängningar (1 år)</span><b class="num">${nf(a.vol * 100, 0)} %</b></div>
          <div><span>Största fall (3 år)</span><b class="num">−${nf(a.mdd * 100, 0)} %</b></div>
          <div><span>Beta mot OMXS30</span><b class="num">${a.beta == null ? '–' : nf(a.beta, 2)}</b></div>
          <div><span>Omsättning</span><b class="num">${Analys.fmtMkr(a.turnover)}</b></div>
          <div><span>RSI (14)</span><b class="num">${nf(a.rsi, 0)}</b></div>
          <div><span>ATR (14)</span><b class="num">${nf(a.atr)} ${cur}</b></div>
          <div><span>52 v högsta</span><b class="num">${nf(a.hi52)}</b></div>
          <div><span>52 v lägsta</span><b class="num">${nf(a.lo52)}</b></div>
        </div>`)}

      ${sum('Backtest', 'Hur reglerna hade gått här', false, `<div class="btv" id="btv"><button aria-pressed="true" data-v="alla">Alla villkor</button><button aria-pressed="false" data-v="grund">Grundupplägget</button></div><div id="btOut"></div>`, 'btBox')}

      ${sum('Din portfölj om du köper', '', false, `<div id="pfImpact"></div>`)}

      ${sum('Nyheter om bolaget', '', false, `<ul class="news" id="coNews"><li class="mut">${isDemo() ? 'Nyheter visas när Workern är kopplad.' : 'Hämtar …'}</li></ul>`)}

      <details class="more fund"><summary>Din fundamentala koll<small id="fundSum"></small></summary><div class="in">
        <p class="small mut" style="margin:0 0 4px">Appen ser bara kurser. Kontrollera nyckeltalen hos din mäklare och bocka av. Sparas per aktie.</p>
        ${FUND.map((t, i) => `<label><input type="checkbox" data-f="${i}" ${fundChecks.includes(i) ? 'checked' : ''}><span>${t}</span></label>`).join('')}
        <p class="small" id="fundMsg" style="margin:6px 0 0"></p></div></details>`;

    drawChart();
    renderBacktest('alla');
    $('btBox').addEventListener('toggle', () => { const b = $('btv').querySelector('[aria-pressed=true]'); renderBacktest(b ? b.dataset.v : 'alla'); });
    $('btv').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; $('btv').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b)); renderBacktest(b.dataset.v); });
    $('pfImpact').innerHTML = portfolioHtml(Analys.portfolio(store.get('journal', []), settings.cash, { name: name + ' (nytt köp)', entry: a.price, stop: a.stop, shares: a.position.shares, fx: current.fx, sector: current.sector }), true);
    if (!isDemo()) {
      const q = name.replace(/\(publ\)|\b(AB|ASA|Oyj|plc|Ltd|Inc\.?|Corporation|Corp\.?|ser\. [A-C]|Series [A-C])\b/gi, '').replace(/\s+/g, ' ').trim();
      api('/news?q=' + encodeURIComponent(q + ' aktie')).then(list => {
        if (!current || current.symbol !== symbol) return;
        $('coNews').innerHTML = newsHtml(list, 'Inga nyheter senaste veckan.');
        const imp = list.filter(x => x.rule && x.rule !== 'nyhet' && (!x.time || Date.now() - x.time < 3 * 86400e3));
        const warn = imp.find(x => x.dir < 0) || imp.find(x => ['bud', 'rapport', 'vd'].includes(x.rule)) || imp.find(x => x.dir > 0);
        if (warn) {
          const w = $('newsWarn'); w.hidden = false;
          w.innerHTML = `<span class="lvl ${warn.dir < 0 ? 'l3' : warn.dir > 0 ? 'lpos' : 'l2'}">${warn.dir < 0 ? 'Obs, negativ nyhet' : warn.dir > 0 ? 'Positiv nyhet' : 'Obs, viktig nyhet'}</span> <a href="${esc(warn.link)}" target="_blank" rel="noopener" style="color:inherit;font-weight:700">${esc(warn.title)}</a><br><span class="small">${esc(warn.why)}${warn.dir < 0 ? ' Vänta med att köpa tills du har läst nyheten.' : ''}</span>`;
        }
      }).catch(() => { $('coNews').innerHTML = '<li class="mut">Kunde inte hämta nyheter.</li>'; });
    }
    const fundUpd = () => { const n = store.get('fund_' + symbol, []).length; $('fundSum').textContent = `${n} av ${FUND.length}`; $('fundMsg').innerHTML = n === FUND.length ? '<span style="color:var(--up)">Fundamentan är kontrollerad.</span>' : `<span style="color:var(--amb)">${FUND.length - n} punkter kvar att kontrollera innan köp.</span>`; };
    fundUpd();
    document.querySelector('.fund').addEventListener('change', e => {
      const i = +e.target.dataset.f; let f = store.get('fund_' + symbol, []);
      f = e.target.checked ? [...new Set([...f, i])] : f.filter(x => x !== i); store.set('fund_' + symbol, f); fundUpd();
    });
    $('watchBtn').addEventListener('click', () => {
      let w = store.get('watch', []);
      if (w.some(x => x.symbol === symbol)) w = w.filter(x => x.symbol !== symbol);
      else w.push({ symbol, name, light: a.verdict.light, risk: a.risk.score, at: today() });
      store.set('watch', w); sync(); render();
    });
    $('journalBtn').addEventListener('click', () => {
      const f = $('buyForm'); f.reset();
      f.entry.value = a.price.toFixed(2); f.shares.value = Math.max(1, a.position.shares); f.stop.value = a.stop.toFixed(2);
      $('buyInfo').textContent = `${name}: förslag ${a.position.shares} st för ${nf(a.price)}, stop loss ${nf(a.stop)}.`;
      $('buyDlg').showModal();
    });
  }

  function drawChart() {
    const s = $('pchart'); if (!s || !current) return;
    const W = s.clientWidth, H = s.clientHeight; if (!W) return;
    const a = current.a, S = a.series, n = S.c.length;
    const vals = [...S.c, a.stop, a.target, ...S.m200.filter(x => x != null), ...S.m50.filter(x => x != null)];
    const lo = Math.min(...vals) * 0.98, hi = Math.max(...vals) * 1.02;
    const pl = 4, pr = W < 420 ? 46 : 58, pt = 8, pb = 22;
    const X = i => pl + i / (n - 1) * (W - pl - pr), Y = v => pt + (hi - v) / (hi - lo) * (H - pt - pb);
    const path = arr => arr.map((v, i) => v == null ? '' : `${i && arr[i - 1] != null ? 'L' : 'M'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join('');
    const ink = css('--ink'), cob = css('--cobt'), amb = css('--amb'), up = css('--up'), dn = css('--dn'), mut = css('--mut'), ln = css('--line');
    let g = '';
    for (let k = 0; k <= 3; k++) { const v = lo + (hi - lo) * k / 3; g += `<line x1="${pl}" x2="${W - pr}" y1="${Y(v)}" y2="${Y(v)}" stroke="${ln}"/>`; }
    const x0 = X(n - 1) - Math.min(60, (W - pl - pr) * 0.15);
    g += `<rect x="${x0}" y="${Y(a.target)}" width="${W - pr - x0}" height="${Y(a.price) - Y(a.target)}" fill="${up}" opacity=".13"/><rect x="${x0}" y="${Y(a.price)}" width="${W - pr - x0}" height="${Y(a.stop) - Y(a.price)}" fill="${dn}" opacity=".13"/>`;
    g += `<path d="${path(S.m200)}" fill="none" stroke="${amb}" stroke-width="2"/><path d="${path(S.m50)}" fill="none" stroke="${cob}" stroke-width="2"/><path d="${path(S.c)}" fill="none" stroke="${ink}" stroke-width="1.6"/>`;
    [[a.target, up], [a.stop, dn]].forEach(([v, c]) => { g += `<line x1="${x0}" x2="${W - pr}" y1="${Y(v)}" y2="${Y(v)}" stroke="${c}" stroke-width="2" stroke-dasharray="5 3"/>`; });
    g += `<circle cx="${X(n - 1)}" cy="${Y(a.price)}" r="4.5" fill="${ink}"/>`;
    // Etiketter till höger, knuffade isär så de inte krockar
    const labs = [[a.target, up, 'Mål'], [a.price, ink, nf(a.price, a.price < 100 ? 2 : 0)], [a.stop, dn, 'Stop']].map(([v, c, t]) => ({ y: Y(v) + 4, c, t }));
    for (let i = 1; i < labs.length; i++) if (labs[i].y - labs[i - 1].y < 14) labs[i].y = labs[i - 1].y + 14;
    labs.forEach(l => g += `<text x="${W - pr + 5}" y="${l.y}" font-size="12" fill="${l.c}">${l.t}</text>`);
    const d0 = new Date(S.t[0] * 1000), d1 = new Date(S.t[n - 1] * 1000), mon = d => d.toLocaleDateString('sv-SE', { month: 'short', year: '2-digit' });
    g += `<text x="${pl}" y="${H - 5}" font-size="12" fill="${mut}">${mon(d0)}</text><text x="${W - pr}" y="${H - 5}" font-size="12" fill="${mut}" text-anchor="end">${mon(d1)}</text>`;
    s.innerHTML = g;
  }
  const ro = new ResizeObserver(() => drawChart()); ro.observe(document.body);

  /* ---------- Backtest ---------- */
  function renderBacktest(variant) {
    const out = $('btOut'); if (!out || !current) return;
    const b = Analys.backtest(current.d, current.idx, variant);
    if (!b) { out.innerHTML = '<p class="small mut">För kort historik för backtest.</p>'; return; }
    const yrs = nf(b.years, 1);
    if (!b.count) { out.innerHTML = `<p class="small" style="margin:0">Inga avslutade affärer på ${yrs} år med ${variant === 'alla' ? 'alla villkor. De är strikta, så det är vanligt. Prova Grundupplägget för fler signaler.' : 'grundupplägget.'}</p>`; return; }
    const good = b.avgR > 0.15 && b.count >= 5, bad = b.avgR <= 0;
    out.innerHTML = `<div class="bt">
        <div class="pl"><span>Affärer på ${yrs} år</span><b class="num">${b.count}</b><small>Snitt ${nf(b.avgDays, 0)} handelsdagar</small></div>
        <div class="pl"><span>Andel vinster</span><b class="num">${nf(b.winRate * 100, 0)} %</b></div>
        <div class="pl ${b.avgR > 0 ? 'tgt' : 'stop'}"><span>Snitt per affär</span><b class="num">${b.avgR >= 0 ? '+' : ''}${nf(b.avgR, 2)} R</b></div>
        <div class="pl ${b.totalR > 0 ? 'tgt' : 'stop'}"><span>Totalt</span><b class="num">${b.totalR >= 0 ? '+' : ''}${nf(b.totalR, 1)} R</b><small>Största nedgång ${nf(b.maxDdR, 1)} R</small></div>
      </div>
      <div class="fig" style="height:130px;margin-top:12px"><svg id="btSvg" role="img" aria-label="Resultatkurva i R"></svg></div>
      <p class="small" style="margin:8px 0 0">${good ? '<span class="up">Reglerna har fungerat bra på den här aktien.</span>' : bad ? '<span class="dn">Reglerna har inte tjänat pengar på den här aktien. Var försiktig.</span>' : '<span class="mut">Blandat resultat, eller för få affärer för att dra slutsatser.</span>'} Med 1 % risk per affär motsvarar 1R ungefär 1 % av kassan. Historiken garanterar inget om framtiden.</p>
      <details class="small" style="margin-top:8px"><summary>Visa affärerna</summary><ul class="list">${b.trades.slice().reverse().map(t => `<li><span>${new Date(t.date * 1000).toLocaleDateString('sv-SE')} · ${nf(t.entry)} → ${nf(t.exit)} · ${t.days} d · ${t.why}</span><b class="num ${t.r >= 0 ? 'up' : 'dn'}">${t.r >= 0 ? '+' : ''}${nf(t.r, 1)}R</b></li>`).join('')}</ul></details>`;
    const s = $('btSvg'), W = s.clientWidth, H = s.clientHeight; if (!W) return;
    const pts = [0, ...b.curve], lo = Math.min(0, ...pts), hi = Math.max(0.5, ...pts), X = i => 4 + i / Math.max(1, pts.length - 1) * (W - 52), Y = v => 6 + (hi - v) / (hi - lo) * (H - 12);
    s.innerHTML = `<line x1="4" x2="${W - 48}" y1="${Y(0)}" y2="${Y(0)}" stroke="${css('--mut')}" stroke-dasharray="3 3"/><path d="${pts.map((v, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join('')}" fill="none" stroke="${b.totalR >= 0 ? css('--up') : css('--dn')}" stroke-width="2.2"/><text x="${W - 44}" y="${Y(pts[pts.length - 1]) + 4}" font-size="12" fill="${css('--ink')}">${b.totalR >= 0 ? '+' : ''}${nf(b.totalR, 1)}R</text>`;
  }

  /* ---------- Portföljrisk ---------- */
  function portfolioHtml(p, isImpact) {
    const cash = settings.cash || 0;
    const lim = 0.06, w = Math.min(1, p.riskPct / 0.1);
    const col = p.riskPct > lim ? 'var(--dn)' : p.riskPct > lim * 0.7 ? 'var(--amb)' : 'var(--up)';
    if (!p.count) return '<p class="small mut" style="margin:0">Inga öppna affärer.</p>';
    return `<div class="bt">
        <div class="pl"><span>${isImpact ? 'Total risk efter köpet' : 'Total risk just nu'}</span><b class="num" style="color:${col}">${nf(p.riskPct * 100, 1)} %</b><small>${kr(p.totalRisk)} om alla stop slår till</small></div>
        <div class="pl"><span>Investerat</span><b class="num">${nf(p.exposurePct * 100, 0)} %</b><small>${kr(p.exposure)} av ${kr(cash)}</small></div>
      </div>
      <div class="riskbar" aria-hidden="true"><i style="width:${w * 100}%;background:${col}"></i><u style="left:${lim / 0.1 * 100}%"></u></div>
      <div class="small mut">Strecket = gränsen 6 % av kassan. ${p.count} ${p.count === 1 ? 'position' : 'positioner'}${isImpact ? ' inklusive det nya köpet' : ''}.</div>
      ${p.warn.length ? `<ul class="small" style="color:var(--amb);padding-left:18px;margin:10px 0 0">${p.warn.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '<p class="small up" style="margin:10px 0 0">Portföljen följer reglerna.</p>'}
      ${!isImpact ? `<ul class="list small" style="margin-top:8px">${p.rows.map(r => `<li><span>${esc(r.name)}<br><span class="mut">${esc(r.sector)}</span></span><span class="num" style="text-align:right">${kr(r.val)}<br><span class="mut">risk ${kr(r.risk)}</span></span></li>`).join('')}</ul>` : ''}`;
  }
  function renderPortfolio() { $('pf').innerHTML = portfolioHtml(Analys.portfolio(store.get('journal', []), settings.cash), false); }

  /* ---------- Idag ---------- */
  const ago = t => { const m = Math.round((Date.now() - t) / 60000); return m < 60 ? `${Math.max(1, m)} min sedan` : m < 1440 ? `${Math.round(m / 60)} tim sedan` : `${Math.round(m / 1440)} d sedan`; };
  function newsHtml(list, empty) {
    return (list && list.length) ? list.map(n => `<li>${n.rule && n.rule !== 'nyhet' ? `<span class="lvl ${n.dir < 0 ? 'l3' : n.dir > 0 ? 'lpos' : 'l2'}">${n.dir < 0 ? 'Negativ' : n.dir > 0 ? 'Positiv' : 'Viktig'}</span>` : ''}<a href="${esc(n.link)}" target="_blank" rel="noopener">${esc(n.title)}</a><small>${esc(n.source)}${n.time ? ' · ' + ago(n.time) : ''}</small>${n.why && n.rule !== 'nyhet' ? `<small style="color:var(--ink);margin-top:4px">${esc(n.why)}</small>` : ''}</li>`).join('') : `<li class="mut">${empty}</li>`;
  }
  function spark(arr, up) {
    if (!arr || arr.length < 2) return '';
    const lo = Math.min(...arr), hi = Math.max(...arr), X = i => i / (arr.length - 1) * 100, Y = v => 24 - (v - lo) / ((hi - lo) || 1) * 22;
    return `<svg viewBox="0 0 100 26" preserveAspectRatio="none" aria-hidden="true"><path d="${arr.map((v, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join('')}" fill="none" stroke="${up ? css('--up') : css('--dn')}" stroke-width="1.6" vector-effect="non-scaling-stroke"/></svg>`;
  }
  function demoMarket() {
    const names = [['^OMX', 'OMXS30'], ['^GSPC', 'S&P 500 (USA)'], ['^IXIC', 'Nasdaq (USA)'], ['^GDAXI', 'DAX (Tyskland)'], ['^N225', 'Nikkei (Japan)'], ['USDSEK=X', 'Dollar i kronor']];
    const indices = names.map(([symbol, name], i) => { const d = Analys.demoSeries(40 + i, 0.0004), c = d.c, n = c.length; return { symbol, name, price: c[n - 1], chg1d: c[n - 1] / c[n - 2] - 1, spark: c.slice(-30) }; });
    const cands = DEMO.map(x => ({ sym: x.symbol, name: x.name, ...Analys.screen(Analys.demoSeries(x.seed, x.drift), Analys.demoSeries(99, 0.0004), { dayFraction: 0.6, mode: settings.mode }) })).sort((a, b) => b.score - a.score).filter(c => c.score >= 2);
    return { buys: cands.filter(c => c.light === 'gron'), indices, summary: 'Demoläge: påhittade siffror. Koppla Workern under Inställningar för riktig marknadsdata och nyheter.', candidates: cands, up: [...cands].sort((a, b) => b.chg1d - a.chg1d).slice(0, 3), down: [...cands].sort((a, b) => a.chg1d - b.chg1d).slice(0, 3), screenedCount: cands.length };
  }
  let idagAt = 0, cFilter = 'alla', lastMarket = null;
  const maxPrice = () => settings.cash < 5000 ? settings.cash : settings.cash * 0.15;
  $('cFilter').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; cFilter = b.dataset.f; $('cFilter').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b)); if (lastMarket) { idagAt = Date.now(); renderIdagFrom(lastMarket); } });
  async function renderIdag(force) {
    if (!force && Date.now() - idagAt < 5 * 60e3 && $('mIx').innerHTML) return;
    idagAt = Date.now();
    let m;
    try { m = isDemo() ? demoMarket() : await api('/market' + (force ? '?t=' + Date.now() : '')); }
    catch (e) { $('mSum').innerHTML = `<span class="dn">Kunde inte hämta marknaden: ${esc(e.message)}</span>`; return; }
    renderIdagFrom(m);
    if (isDemo()) $('mNews').innerHTML = '<li class="mut">Nyheter visas när Workern är kopplad.</li>';
    else api('/news').then(l => $('mNews').innerHTML = newsHtml(l, 'Inga nyheter hittades.')).catch(() => $('mNews').innerHTML = '<li class="mut">Kunde inte hämta nyheter.</li>');
  }
  function renderIdagFrom(m) {
    const sents = (m.summary || '').split(/(?<=\.)\s+/).filter(Boolean);
    const tail = sents.length > 2 && /Minst en|Båda/.test(sents[sents.length - 2]) ? 2 : 1;
    $('mSum').textContent = sents.slice(-tail).join(' ');
    $('mSumFull').textContent = sents.slice(0, -tail).join(' ');
    $('mMore').hidden = sents.length <= tail;
    $('mIx').innerHTML = m.indices.filter(x => !x.error).map(x => `<div class="ix" title="${esc(x.name)}: ${nf(x.price, x.price < 50 ? 2 : 0)}"><span>${esc(x.name.replace(/ \(.*\)$/, ''))}</span><b class="num ${x.chg1d >= 0 ? 'up' : 'dn'}">${x.chg1d >= 0 ? '+' : ''}${nf(x.chg1d * 100, 1)} %</b>${spark(x.spark, (x.spark || [])[x.spark.length - 1] >= (x.spark || [])[0])}</div>`).join('');
    $('mUpd').textContent = isDemo() ? '' : `Kurser fördröjda cirka 15 min.`;
    $('cCount').textContent = isDemo() ? '' : `Skannat ${(m.all || []).length || m.screenedCount} av ${m.universeCount || '–'} aktier${m.screenUpdatedAt ? ', senast ' + ago(Date.parse(m.screenUpdatedAt)) : ''}. ${(m.buys || []).length} i köpläge just nu.`;
    lastMarket = m;
    const f = cFilter;
    let cands = f === 'kop' ? (m.buys || m.candidates.filter(c => c.light === 'gron')) : f === 'allt' ? (m.all || m.candidates || []) : (m.candidates || []);
    const maxP = maxPrice(), before = cands.length;
    cands = cands.filter(c => c.price <= maxP);
    $('cLimit').textContent = `Visar aktier som kostar högst ${kr(maxP)} styck, så att de ryms i din kassa på ${kr(settings.cash)}${settings.cash < 5000 ? '' : ' (15 % per aktie)'}.${before > cands.length ? ` ${before - cands.length} dyrare dolda.` : ''} Ändra kassan under Inställningar.`;
    const why = c => c.light === 'gron' ? 'Alla villkor uppfyllda' : c.missing && c.missing.length ? 'Saknas: ' + c.missing.slice(0, 2).join(', ') + (c.missing.length > 2 ? ` +${c.missing.length - 2}` : '') : (c.reasons[0] || '');
    $('mCand').innerHTML = cands.length ? cands.slice(0, f === 'allt' ? 300 : 20).map(c => `<li><button data-s="${esc(c.sym)}" data-n="${esc(c.name)}"><span class="nmr">${esc(c.name.replace(/ \(publ\)| AB$|Aktiebolaget /g, ''))}</span><span class="rt num"><b style="font-weight:700">${nf(c.price)}</b></span><span class="chips"><span class="badge ${c.light === 'gron' ? 'gron' : c.light === 'rod' ? 'rod' : 'gul'}">${c.light === 'gron' ? (c.half ? 'Halv risk' : c.setup === 'utbrott' ? 'Utbrott' : 'Köpläge') : c.light === 'rod' ? 'Avstå' : 'Bevaka'}</span><span class="chip">${esc(why(c))}</span></span>${c.news ? `<span class="small" style="grid-column:1/-1;display:flex;gap:6px;align-items:baseline"><span class="lvl ${c.news.dir < 0 ? 'l3' : c.news.dir > 0 ? 'lpos' : 'l2'}">${esc(c.news.label)}</span><span class="mut" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(c.news.title)}</span></span>` : ''}</button></li>`).join('')
      : `<li class="mut small">${f === 'kop' ? 'Inga aktier i din prisklass har grönt köpläge just nu. Det är normalt: reglerna är strikta, och då är det rätt att vänta.' : isDemo() ? '' : 'Inget sticker ut just nu, eller så har screenern inte hunnit skanna än. Den går igenom 20 aktier var 15:e minut under börsdagen.'}</li>`;
    const mv = arr => (arr || []).map(x => `<li><button data-s="${esc(x.sym)}" data-n="${esc(x.name)}">${esc(x.name)}</button><span class="num ${x.chg1d >= 0 ? 'up' : 'dn'}">${x.chg1d >= 0 ? '+' : ''}${nf(x.chg1d * 100, 1)} %</span></li>`).join('') || '<li class="mut">–</li>';
    $('mUp').innerHTML = mv(m.up); $('mDn').innerHTML = mv(m.down);
    renderHero(m); renderKpi();
  }

  /* ---------- Dagens chans ---------- */
  let heroSym = null;
  async function renderHero(m) {
    const maxP = maxPrice();
    const buys = (m.buys || []).filter(c => c.price <= maxP), cands = (m.candidates || []).filter(c => c.price <= maxP);
    const ok = c => !(c.news && c.news.dir < 0);
    const pick = buys.find(ok) || cands.find(ok) || buys[0] || cands[0];
    const el = $('hero');
    if (!pick) { el.innerHTML = `<div class="k">Dagens chans</div><div class="nm"><b>Inget läge just nu</b></div><p>Ingen aktie i din prisklass sticker ut. Det är helt normalt, och att vänta är också en del av planen. Screenern letar vidare under dagen.</p>`; return; }
    if (heroSym === pick.sym && el.dataset.ok) return;
    heroSym = pick.sym;
    try {
      const [d, idx, events, sector] = await Promise.all([chart(pick.sym), indexSeries(), isDemo() ? Promise.resolve({}) : api('/events?symbol=' + encodeURIComponent(pick.sym)).catch(() => ({})), isDemo() ? Promise.resolve(null) : api('/sector?symbol=' + encodeURIComponent(pick.sym)).catch(() => null)]);
      const fx = await fxRate(d.currency);
      const a = Analys.analyze(d, idx, { cash: settings.cash, riskPct: settings.riskPct, fx, events, sector: sector && sector.name ? sector : null, mode: settings.mode });
      const okN = a.checks.filter(c => c.ok).length, buy = a.verdict.light === 'gron';
      const c = d.c.filter(x => x != null).slice(-60), lo = Math.min(...c, a.stop), hi = Math.max(...c, a.target), Y = v => 64 - (v - lo) / ((hi - lo) || 1) * 60, X = i => i / (c.length - 1) * 300;
      el.innerHTML = `<div class="k">${buy ? 'Dagens chans' : 'Närmast ett köpläge'}</div>
        <div class="nm"><b>${esc(pick.name.replace(/ \(publ\)| AB$|Aktiebolaget /g, ''))}</b><span class="num">${nf(a.price)} kr</span></div>
        <svg viewBox="0 0 300 68" preserveAspectRatio="none" aria-hidden="true"><line x1="0" x2="300" y1="${Y(a.target)}" y2="${Y(a.target)}" stroke="#f5c542" stroke-dasharray="4 4" vector-effect="non-scaling-stroke"/><line x1="0" x2="300" y1="${Y(a.stop)}" y2="${Y(a.stop)}" stroke="#ff9e9e" stroke-dasharray="4 4" vector-effect="non-scaling-stroke"/><path d="${c.map((v, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join('')}" fill="none" stroke="#fff" stroke-width="2.5" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>
        <div class="ch">${buy ? `<span class="gold">${a.verdict.half ? 'Nästan köpläge' : a.setup === 'utbrott' ? 'Utbrott' : 'Köpläge'}</span>${a.verdict.half ? '<span>Halv risk</span>' : ''}` : '<span>Bevaka</span>'}<span>${okN} av ${a.checks.length} villkor</span><span>Max förlust ${kr(a.position.maxLoss)}</span></div>
        <button id="heroBtn">${buy ? 'Se planen' : 'Se vad som saknas'}</button>`;
      el.dataset.ok = 1;
      $('heroBtn').addEventListener('click', () => { $('q').value = pick.name; analyse(pick.sym, pick.name); });
    } catch (e) { el.innerHTML = `<div class="k">Dagens chans</div><div class="nm"><b>${esc(pick.name)}</b></div><p>Kunde inte hämta kursen just nu.</p>`; }
  }

  /* ---------- Utvecklingsrutan: följer du planen? ---------- */
  function kpiHtml() {
    const j = store.get('journal', []), closed = j.filter(t => t.exit != null), open = j.length - closed.length;
    const rs = closed.map(t => (t.exit - t.entry) / (t.entry - (t.stop0 ?? t.stop)));
    const followed = rs.filter(r => r >= -1.15).length;
    const pctF = closed.length ? followed / closed.length : 0;
    const avgR = rs.length ? rs.reduce((s, x) => s + x, 0) / rs.length : null;
    const C = 2 * Math.PI * 17;
    return `<div class="kpi"><svg viewBox="0 0 42 42" aria-hidden="true"><circle cx="21" cy="21" r="17" fill="none" stroke="var(--line)" stroke-width="4"/><circle cx="21" cy="21" r="17" fill="none" stroke="var(--brandt)" stroke-width="4" stroke-linecap="round" stroke-dasharray="${(pctF * C).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 21 21)"/><text x="21" y="24" text-anchor="middle" font-size="9" font-weight="800" fill="currentColor" font-family="Plus Jakarta Sans,system-ui">${closed.length ? Math.round(pctF * 100) + '%' : '–'}</text></svg>
      <div style="flex:1"><div class="small mut">Följt planen</div><div style="font-weight:700;font-size:16px">${closed.length ? `${followed} av ${closed.length} affärer` : 'Din första affär startar ringen'}</div>
      <div class="s"><div><b class="num">${open}</b><span>öppna affärer</span></div><div><b class="num ${avgR == null ? '' : avgR >= 0 ? 'up' : 'dn'}">${avgR == null ? '–' : (avgR >= 0 ? '+' : '') + nf(avgR, 1) + 'R'}</b><span>snitt per affär</span></div></div></div></div>`;
  }
  function renderKpi() { const h = kpiHtml(); if ($('kpiCard')) $('kpiCard').innerHTML = h; if ($('kpiCard2')) $('kpiCard2').innerHTML = h; }
  $('scanNow').addEventListener('click', async () => {
    if (!canSync()) { $('cCount').textContent = 'Spara synk-nyckeln under Inställningar först.'; return; }
    const b = $('scanNow'); b.disabled = true;
    const total = (lastMarket && lastMarket.universeCount) || 218, rounds = Math.ceil(total / 36);
    try {
      for (let i = 0; i < rounds; i++) { b.textContent = `Skannar ${Math.min(total, i * 36)} av ${total} …`; await priv('POST', '/run?mode=screen'); }
      b.textContent = 'Klart'; idagAt = 0; heroSym = null; $('hero').dataset.ok = ''; await renderIdag(true);
    } catch (e) { b.textContent = 'Misslyckades'; }
    setTimeout(() => { b.disabled = false; b.textContent = 'Skanna alla nu'; }, 2500);
  });
  ['mCand', 'mUp', 'mDn'].forEach(id => $(id).addEventListener('click', e => { const b = e.target.closest('button[data-s]'); if (b) { $('q').value = b.dataset.n; analyse(b.dataset.s, b.dataset.n); } }));

  /* ---------- Bevakning ---------- */
  function renderWatch() {
    const w = store.get('watch', []);
    $('watch').innerHTML = w.length ? w.map(x => `<li><button data-s="${esc(x.symbol)}" data-n="${esc(x.name)}" style="all:unset;cursor:pointer;flex:1;min-height:44px;display:flex;align-items:center"><span class="dot ${esc(x.light || 'none')}"></span><span><b>${esc(x.name)}</b><br><span class="small mut">${esc(x.symbol)} · risk ${esc(x.risk ?? '–')}/10 · ${esc(x.at || '')}</span></span></button><button data-del="${esc(x.symbol)}" aria-label="Ta bort ${esc(x.name)}">Ta bort</button></li>`).join('')
      : '<li class="mut">Inga aktier än. Analysera en aktie och tryck på Lägg till bevakning.</li>';
  }
  $('watch').addEventListener('click', e => {
    const d = e.target.closest('[data-del]'); if (d) { store.set('watch', store.get('watch', []).filter(x => x.symbol !== d.dataset.del)); sync(); renderWatch(); return; }
    const b = e.target.closest('[data-s]'); if (b) { $('q').value = b.dataset.n; analyse(b.dataset.s, b.dataset.n); }
  });
  $('refreshAll').addEventListener('click', async () => {
    const btn = $('refreshAll'), w = store.get('watch', []); btn.disabled = true;
    const idx = await indexSeries();
    for (let i = 0; i < w.length; i++) {
      btn.textContent = `Uppdaterar ${i + 1} av ${w.length} …`;
      try { const d = await chart(w[i].symbol), fx = await fxRate(d.currency), a = Analys.analyze(d, idx, { cash: settings.cash, riskPct: settings.riskPct, fx, mode: settings.mode }); Object.assign(w[i], { light: a.verdict.light, risk: a.risk.score, at: today() }); } catch (e) { w[i].light = 'none'; }
    }
    store.set('watch', w); sync(); btn.disabled = false; btn.textContent = 'Uppdatera alla'; renderWatch();
  });

  /* ---------- Journal ---------- */
  let closing = null;
  function renderJournal() {
    renderKpi();
    const j = store.get('journal', []), st = Analys.journalStats(j);
    $('jstats').innerHTML = `<div><b class="num">${st.count}</b><span>Stängda affärer (${st.open} öppna)</span></div><div><b class="num">${st.winRate == null ? '–' : nf(st.winRate * 100, 0) + ' %'}</b><span>Andel vinster</span></div><div><b class="num" style="color:${(st.avgR || 0) >= 0 ? 'var(--up)' : 'var(--dn)'}">${st.avgR == null ? '–' : (st.avgR >= 0 ? '+' : '') + nf(st.avgR, 2) + ' R'}</b><span>Snitt per affär</span></div><div><b class="num">${kr(st.totalKr)}</b><span>Resultat totalt</span></div>`;
    $('jlist').innerHTML = j.length ? j.map(t => {
      const r = t.exit != null ? (t.exit - t.entry) / (t.entry - (t.stop0 ?? t.stop)) : null;
      return `<li style="flex-wrap:wrap"><span><b>${esc(t.name)}</b><br><span class="small mut">${esc(t.date)} · ${esc(t.shares)} st · köp ${nf(t.entry)} · stop ${nf(t.stop)}${t.target ? ` · mål ${nf(t.target)}` : ''}${t.exit != null ? ` · sålt ${nf(t.exit)}` : ''}</span>${t.why ? `<br><span class="small mut">${esc(t.why)}</span>` : ''}</span>
        ${r != null ? `<b class="num" style="color:${r >= 0 ? 'var(--up)' : 'var(--dn)'}">${r >= 0 ? '+' : ''}${nf(r, 1)} R</b>` : `<span style="display:grid;gap:6px"><button data-close="${t.id}">Stäng</button><button data-stop="${t.id}">Ändra stop</button><button data-rm="${t.id}" aria-label="Radera">Radera</button></span>`}${t.exit == null && t.symbol ? `<div class="live" id="live-${t.id}" style="flex-basis:100%"><span class="mut">Hämtar kurs …</span></div>` : ''}</li>`;
    }).join('') : '<li class="mut">Inga affärer än.</li>';
    j.filter(t => t.exit == null && t.symbol).forEach(liveTrade);
  }
  /* Följ en öppen affär: aktuell kurs, resultat och vad du ska göra nu */
  async function liveTrade(t) {
    const el = () => $('live-' + t.id);
    try {
      const d = await chart(t.symbol);
      const start = Date.parse(t.date + 'T00:00:00Z') / 1000 + 86400;
      const since = d.c.map((c, i) => [d.t[i], c]).filter(([tt, c]) => c != null && tt >= start).map(x => x[1]);
      const all = d.c.filter(c => c != null), price = all[all.length - 1];
      const q = { price, highClose: Math.max(t.entry, price, ...since), days: since.length };
      const R0 = t.entry - (t.stop0 ?? t.stop), rNow = R0 > 0 ? (price - t.entry) / R0 : 0;
      const pnl = (price - t.entry) * t.shares * (t.fx || 1);
      const al = Analys.tradeAlerts(t, q, {}).alerts.map(x => x.id);
      const todo = al.includes('stop') ? ['dn', 'Kursen är under din stop loss. Kontrollera att säljordern gått igenom hos Avanza.']
        : al.includes('t2') ? ['up', 'Mål 2 nått. Sälj resten eller dra upp stop loss tätt under kursen.']
        : al.includes('t1') ? ['up', `Mål 1 nått. Sälj hälften och flytta stop till minst ${nf(t.entry)}.`]
        : al.includes('r1') ? ['up', `+1R nått. Flytta stop loss till köppriset ${nf(t.entry)} (Ändra stop här och hos Avanza).`]
        : al.includes('time') ? ['', `Tidsstopp: ${q.days} handelsdagar utan att nå målet. Enligt planen säljer du.`]
        : ['', `Håll. Låt planen jobba. Dag ${q.days} av högst ${t.timeStop || '–'}.`];
      const lo = t.stop0 ?? t.stop, hi = t.target2 || t.target || t.entry + 3 * R0, span = hi - lo || 1;
      const pos = v => Math.max(0, Math.min(100, (v - lo) / span * 100));
      if (!el()) return;
      el().innerHTML = `<div class="row"><span>Nu <b class="num">${nf(price)}</b></span><b class="num ${pnl >= 0 ? 'up' : 'dn'}">${pnl >= 0 ? '+' : ''}${kr(pnl)} (${rNow >= 0 ? '+' : ''}${nf(rNow, 1)}R)</b></div>
        <div class="lb" style="--s:${pos(t.entry)}%;--e:${pos(t.target || hi)}%"><i style="left:${pos(price)}%"></i></div>
        <div class="row small mut"><span>Stop ${nf(lo)}</span><span>Köp ${nf(t.entry)}</span><span>Mål ${nf(t.target || hi)}</span></div>
        <div class="${todo[0]}" style="margin-top:6px;font-weight:600">${todo[1]}</div>`;
    } catch (e) { if (el()) el().innerHTML = '<span class="mut">Kunde inte hämta kursen just nu.</span>'; }
  }
  $('jlist').addEventListener('click', e => {
    const c = e.target.closest('[data-close]'), rm = e.target.closest('[data-rm]'), sb = e.target.closest('[data-stop]');
    if (rm) { if (rm.dataset.sure) { store.set('journal', store.get('journal', []).filter(t => t.id !== +rm.dataset.rm)); sync(); renderJournal(); } else { rm.dataset.sure = 1; rm.textContent = 'Säker?'; } return; }
    if (sb) { editing = +sb.dataset.stop; const t = store.get('journal', []).find(x => x.id === editing); $('stopInfo').textContent = `${t.name}: köpt för ${nf(t.entry)}, stop loss nu ${nf(t.stop)}.`; $('stopForm').reset(); $('stopForm').stop.value = t.stop; $('stopDlg').showModal(); return; }
    if (!c) return;
    closing = +c.dataset.close; const t = store.get('journal', []).find(x => x.id === closing);
    $('closeInfo').textContent = `${t.name}: köpt för ${nf(t.entry)}, stop loss ${nf(t.stop)}.`; $('closeForm').reset(); $('closeDlg').showModal();
  });
  $('closeDlg').addEventListener('close', () => {
    if ($('closeDlg').returnValue !== 'ok' || closing == null) return;
    const v = parseFloat($('closeForm').exit.value); if (!isFinite(v)) return;
    const j = store.get('journal', []); const t = j.find(x => x.id === closing); if (t) { t.exit = v; t.closed = today(); }
    store.set('journal', j); closing = null; sync(); renderJournal();
  });
  $('buyDlg').addEventListener('close', () => {
    if ($('buyDlg').returnValue !== 'ok' || !current) return;
    const f = $('buyForm'), a = current.a, entry = +f.entry.value, stop = +f.stop.value, shares = Math.floor(+f.shares.value);
    if (!(entry > 0 && stop > 0 && stop < entry && shares > 0)) return;
    const R = entry - stop, k = 2 * R / a.atr;
    const j = store.get('journal', []);
    j.unshift({ id: Date.now(), name: current.name, symbol: current.symbol, sector: current.sector, currency: current.currency, entry, stop0: stop, stop, target: +(entry + 2 * R).toFixed(2), target2: +(entry + 3 * R).toFixed(2), atr: +a.atr.toFixed(3), timeStop: Math.max(5, Math.round(k * k * 1.5)), shares, fx: current.fx, date: today(), why: `Aktiekollen: ${a.verdict.title}, risk ${a.risk.score}/10` });
    store.set('journal', j); sync(); show('journal');
  });
  let editing = null;
  $('stopDlg').addEventListener('close', () => {
    if ($('stopDlg').returnValue !== 'ok' || editing == null) return;
    const v = parseFloat($('stopForm').stop.value); if (!isFinite(v)) return;
    const j = store.get('journal', []); const t = j.find(x => x.id === editing); if (t) { if (t.stop0 == null) t.stop0 = t.stop; t.stop = v; }
    store.set('journal', j); editing = null; sync(); renderJournal();
  });
  $('jform').date.value = today();
  $('jform').addEventListener('submit', e => {
    e.preventDefault(); const f = e.target;
    const entry = +f.entry.value, stop = +f.stop.value;
    if (!(stop < entry)) { f.stop.setCustomValidity('Stop loss måste vara lägre än köppriset'); f.stop.reportValidity(); f.stop.setCustomValidity(''); return; }
    const R = entry - stop;
    const j = store.get('journal', []); j.unshift({ id: Date.now(), name: f.name.value.trim(), symbol: f.symbol.value.trim().toUpperCase(), entry, stop0: stop, stop, target: +(entry + 2 * R).toFixed(2), target2: +(entry + 3 * R).toFixed(2), timeStop: 20, shares: +f.shares.value, date: f.date.value, why: f.why.value.trim(), fx: 1 });
    store.set('journal', j); f.reset(); f.date.value = today(); sync(); renderJournal();
  });

  /* ---------- Inställningar ---------- */
  function fillSettings() { pushStatus(); const f = $('sform'); const mr = f.querySelector(`input[name=mode][value=${settings.mode || 'strikt'}]`); if (mr) mr.checked = true; f.cash.value = settings.cash; f.riskPct.value = settings.riskPct; f.worker.value = settings.worker; $('sMsg').textContent = ''; $('nform').syncKey.value = settings.syncKey || ''; }

  /* ---------- Synk med Workern (för notiser) ---------- */
  const canSync = () => settings.worker && settings.syncKey;
  async function priv(method, path, body) {
    const r = await fetch(settings.worker.replace(/\/+$/, '') + path, { method, headers: { 'X-Key': settings.syncKey, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || ('Fel ' + r.status));
    return j;
  }
  let syncT;
  function sync() {
    if (!canSync()) return;
    clearTimeout(syncT);
    syncT = setTimeout(() => priv('PUT', '/sync', { trades: store.get('journal', []), watch: store.get('watch', []), settings: { cash: settings.cash, riskPct: settings.riskPct, mode: settings.mode }, appUrl: location.origin + location.pathname }).catch(() => { }), 800);
  }
  async function pull() {
    if (!canSync()) return;
    try {
      const s = await priv('GET', '/sync');
      if (!store.get('journal', []).length && (s.trades || []).length) store.set('journal', s.trades);
      let w = store.get('watch', []);
      if (!w.length && (s.watch || []).length) w = s.watch;
      w.forEach(x => { const sc = s.scan && s.scan[x.symbol]; if (sc && (!x.at || sc.at >= x.at)) Object.assign(x, { light: sc.light, risk: sc.risk ?? x.risk, at: sc.at }); });
      store.set('watch', w);
    } catch (e) { }
  }
  $('nform').addEventListener('submit', async e => {
    e.preventDefault(); settings.syncKey = e.target.syncKey.value.trim(); store.set('settings', settings);
    if (!canSync()) { $('nMsg').textContent = 'Fyll i både Worker-adress och synk-nyckel.'; return; }
    $('nMsg').textContent = 'Synkar …';
    try { await priv('PUT', '/sync', { trades: store.get('journal', []), watch: store.get('watch', []), settings: { cash: settings.cash, riskPct: settings.riskPct, mode: settings.mode }, appUrl: location.origin + location.pathname }); $('nMsg').innerHTML = '<span style="color:var(--up)">Sparat och synkat. Workern ser nu dina affärer och din bevakning.</span>'; }
    catch (err) { $('nMsg').innerHTML = `<span style="color:var(--dn)">Synken misslyckades: ${esc(err.message)}</span>`; }
  });
  /* ---------- Pushnotiser ---------- */
  const pushOk = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const keyBytes = k => { k = k.replace(/-/g, '+').replace(/_/g, '/'); while (k.length % 4) k += '='; return Uint8Array.from(atob(k), c => c.charCodeAt(0)); };
  async function pushStatus() {
    if (!pushOk()) { $('pushMsg').textContent = 'Den här webbläsaren stöder inte pushnotiser. Öppna appen i Chrome och lägg till den på startskärmen.'; $('pushBtn').disabled = true; return; }
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = reg && await reg.pushManager.getSubscription();
      if (sub && Notification.permission === 'granted') { $('pushMsg').innerHTML = '<span class="up">Pushnotiser är påslagna i den här enheten.</span>'; $('pushBtn').textContent = 'Koppla om pushnotiser'; }
      else if (Notification.permission === 'denied') $('pushMsg').innerHTML = '<span class="dn">Notiser är blockerade. Tillåt dem i Chromes webbplatsinställningar för den här sidan.</span>';
      else $('pushMsg').textContent = 'Inte påslaget i den här enheten.';
    } catch (e) { }
  }
  $('pushBtn').addEventListener('click', async () => {
    if (!canSync()) { $('pushMsg').textContent = 'Spara synk-nyckeln först.'; return; }
    if (!pushOk()) return pushStatus();
    $('pushMsg').textContent = 'Slår på …';
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') { $('pushMsg').innerHTML = '<span class="dn">Du behöver tillåta notiser för att det ska fungera.</span>'; return; }
      const reg = await navigator.serviceWorker.ready;
      const { key } = await api('/vapid');
      let sub = await reg.pushManager.getSubscription();
      if (sub) await sub.unsubscribe();
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
      await priv('POST', '/push/subscribe', sub.toJSON());
      $('pushMsg').innerHTML = '<span class="up">Klart! Tryck på Skicka testnotis för att prova.</span>'; $('pushBtn').textContent = 'Koppla om pushnotiser';
    } catch (e) { $('pushMsg').innerHTML = `<span class="dn">Det gick inte: ${esc(e.message)}</span>`; }
  });

  $('testNotis').addEventListener('click', async () => {
    if (!canSync()) { $('nMsg').textContent = 'Spara Worker-adress och synk-nyckel först.'; return; }
    $('nMsg').textContent = 'Skickar …';
    try { await priv('POST', '/test'); $('nMsg').innerHTML = '<span style="color:var(--up)">Skickad. Den ska dyka upp som en notis inom några sekunder.</span>'; } catch (err) { $('nMsg').innerHTML = `<span style="color:var(--dn)">${esc(err.message)}</span>`; }
  });
  $('runNow').addEventListener('click', async () => {
    if (!canSync()) { $('nMsg').textContent = 'Spara Worker-adress och synk-nyckel först.'; return; }
    $('nMsg').textContent = 'Kollar …';
    try { const r = await priv('POST', '/run?mode=intraday'); $('nMsg').innerHTML = `<span style="color:var(--up)">Kollade ${r.checked} öppna affärer och skickade ${r.sent} notiser.</span>`; } catch (err) { $('nMsg').innerHTML = `<span style="color:var(--dn)">${esc(err.message)}</span>`; }
  });
  $('sform').addEventListener('submit', async e => {
    e.preventDefault(); const f = e.target;
    const oldMode = settings.mode;
    settings = Object.assign({}, settings, { cash: Math.max(0, +f.cash.value || 0), riskPct: Math.min(5, Math.max(0.1, +f.riskPct.value || 1)), worker: f.worker.value.trim(), mode: (f.querySelector('input[name=mode]:checked') || {}).value || 'strikt' });
    store.set('settings', settings); memo.clear(); demoTag(); sync(); idagAt = 0; heroSym = null; $('hero').dataset.ok = '';
    if (oldMode !== settings.mode) setTimeout(() => { $('sMsg').innerHTML += ' Läget är bytt. Gå till Idag och tryck på <b>Skanna alla nu</b>, så räknas listan om med det nya läget.'; }, 50);
    if (settings.worker) {
      $('sMsg').textContent = 'Sparat. Testar Workern …';
      try { await api('/search?q=volvo'); $('sMsg').innerHTML = '<span style="color:var(--up)">Sparat. Workern svarar.</span>'; }
      catch (err) { $('sMsg').innerHTML = `<span style="color:var(--dn)">Sparat, men Workern svarar inte: ${esc(err.message)}</span>`; }
    } else $('sMsg').textContent = 'Sparat. Appen kör i demoläge.';
  });
  $('wipe').addEventListener('click', () => {
    if ($('wipe').dataset.sure) { try { Object.keys(localStorage).filter(k => k.startsWith('ak_')).forEach(k => localStorage.removeItem(k)); } catch (e) { } location.reload(); }
    else { $('wipe').dataset.sure = 1; $('wipe').textContent = 'Tryck igen för att radera allt'; }
  });

  /* ---------- Regeltest: hur ofta blir det köpläge? ---------- */
  async function runRuleTest() {
    const btn = $('rtRun'); btn.disabled = true;
    try {
      const list = isDemo() ? DEMO.map(x => x.symbol) : await api('/universe');
      const idx = await indexSeries();
      const res = { strikt: [], balans: [], aktiv: [], grund: [], days: 0, stocks: 0, from: null, to: null, v: 2 };
      let done = 0, i = 0;
      const worker = async () => {
        while (i < list.length) {
          const sym = list[i++];
          try {
            const d = await chart(sym);
            const c = Analys.clean(d); if (c.c.length < 260) continue;
            res.stocks++;
            const span = (c.t[c.t.length - 1] - c.t[220]) / 86400; res.days = Math.max(res.days, span);
            res.from = Math.min(res.from || Infinity, c.t[220] * 1000); res.to = Math.max(res.to || 0, c.t[c.t.length - 1] * 1000);
            for (const v of ['strikt', 'balans', 'aktiv', 'grund']) {
              const b = Analys.backtest(d, idx, v);
              if (b) b.trades.forEach(t => res[v].push({ sym, date: t.date * 1000, r: t.r, w: t.w, entry: t.entry, why: t.why, days: t.days }));
            }
          } catch (e) { }
          done++; btn.textContent = `Testar ${done} av ${list.length} aktier …`;
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
      res.at = Date.now();
      store.set('rt', res); renderRuleTest(res);
      btn.textContent = 'Kör testet igen';
    } catch (e) { $('rtOut').innerHTML = `<p class="small dn">Testet kunde inte köras: ${esc(e.message)}</p>`; btn.textContent = 'Försök igen'; }
    btn.disabled = false;
  }
  function renderRuleTest(res) {
    if (!res || !res.stocks) return;
    if (!res.v) { res.strikt = res.alla || []; res.balans = res.balans || []; res.aktiv = res.aktiv || []; }
    const MN = { strikt: 'Strikt', balans: 'Balanserad', aktiv: 'Aktiv' }, cur = settings.mode || 'strikt';
    const weeks = Math.max(1, res.days / 7), maxP = maxPrice();
    const stat = arr => { const cl = arr.filter(t => t.why !== 'Öppen'), rs = cl.map(t => t.r); return { n: arr.length, perW: arr.length / weeks, win: rs.length ? rs.filter(r => r > 0).length / rs.length : 0, avg: rs.length ? rs.reduce((s, x) => s + x, 0) / rs.length : 0, inCash: arr.filter(t => t.entry <= maxP).length / weeks }; };
    const S = { strikt: stat(res.strikt), balans: stat(res.balans), aktiv: stat(res.aktiv) }, A1 = S[cur], G = stat(res.grund);
    // Köplägen per månad
    const mon = {}; res[cur].forEach(t => { const d = new Date(t.date), k = d.getFullYear() * 12 + d.getMonth(); mon[k] = (mon[k] || 0) + 1; });
    const k0 = (() => { const d = new Date(res.from); return d.getFullYear() * 12 + d.getMonth(); })(), k1 = (() => { const d = new Date(res.to); return d.getFullYear() * 12 + d.getMonth(); })();
    const ks = []; for (let k = k0; k <= k1; k++) ks.push(k);
    const mx = Math.max(1, ...ks.map(k => mon[k] || 0)), zeroM = ks.filter(k => !mon[k]).length;
    const mName = k => new Date(Math.floor(k / 12), k % 12, 1).toLocaleDateString('sv-SE', { month: 'short', year: '2-digit' });
    const W = 100 / ks.length;
    $('rtSum').textContent = `ca ${nf(A1.perW, 1)} i veckan`;
    $('rtOut').innerHTML = `
      <div class="bt">
        <div class="pl"><span>Köplägen per vecka (${MN[cur]})</span><b class="num">${nf(A1.perW, 1)}</b><small>${nf(A1.inCash, 1)} i veckan som ryms i din kassa</small></div>
        <div class="pl"><span>Totalt på ${nf(res.days / 365, 1)} år</span><b class="num">${A1.n}</b><small>bland ${res.stocks} aktier</small></div>
        <div class="pl ${A1.avg > 0 ? "tgt" : A1.avg < 0 ? "stop" : ""}"><span>Snitt per affär</span><b class="num">${A1.avg >= 0 ? '+' : ''}${nf(A1.avg, 2)} R</b><small>${nf(A1.win * 100, 0)} % vinnande</small></div>
        <div class="pl"><span>Månader utan köpläge</span><b class="num">${zeroM} av ${ks.length}</b><small>oftast när börsen var svag</small></div>
      </div>
      <div class="small mut" style="margin:14px 0 6px">Köplägen per månad</div>
      <svg viewBox="0 0 100 40" preserveAspectRatio="none" style="width:100%;height:110px;display:block" role="img" aria-label="Antal köplägen per månad">${ks.map((k, j) => { const v = mon[k] || 0, h = v / mx * 36; return `<rect x="${(j * W + W * 0.15).toFixed(2)}" y="${(38 - h).toFixed(2)}" width="${(W * 0.7).toFixed(2)}" height="${Math.max(h, 0.6).toFixed(2)}" fill="${v ? css('--brandt') : css('--line')}" rx="0.4"><title>${mName(k)}: ${v}</title></rect>`; }).join('')}</svg>
      <div class="small mut" style="display:flex;justify-content:space-between"><span>${mName(k0)}</span><span>${mName(k1)}</span></div>
      <table class="small" style="width:100%;border-collapse:collapse;margin-top:14px"><tr class="mut"><td></td><td style="text-align:right">Per vecka</td><td style="text-align:right">Vinnande</td><td style="text-align:right">Snitt</td></tr>
        ${['strikt', 'balans', 'aktiv'].map(k => `<tr${k === cur ? ' style="font-weight:800"' : ''}><td>${MN[k]}${k === cur ? ' (ditt läge)' : ''}</td><td class="num" style="text-align:right">${nf(S[k].perW, 1)}</td><td class="num" style="text-align:right">${nf(S[k].win * 100, 0)} %</td><td class="num" style="text-align:right">${S[k].avg >= 0 ? '+' : ''}${nf(S[k].avg, 2)}R</td></tr>`).join('')}
        <tr><td colspan="4" class="mut" style="padding-top:6px">Totalt resultat på hela perioden: ${['strikt', 'balans', 'aktiv'].map(k => `${MN[k]} ${S[k].n ? (S[k].avg * S[k].n >= 0 ? '+' : '') + nf(S[k].avg * S[k].n, 0) + 'R' : '–'}`).join(', ')}</td></tr>
        <tr><td>Bara grundupplägget</td><td class="num" style="text-align:right">${nf(G.perW, 1)}</td><td class="num" style="text-align:right">${nf(G.win * 100, 0)} %</td><td class="num" style="text-align:right">${G.avg >= 0 ? '+' : ''}${nf(G.avg, 2)}R</td></tr></table>
      <p class="small mut" style="margin:12px 0 0">Testet räknar med de villkor som går att se i historiken: trend, rekyl, vändning, RSI, likviditet, 2R till motstånd, börsens läge och relativ styrka. Affärer med halv risk räknas som halva R. Rapportdatum, bransch och riskbetyg finns inte bakåt i tiden, så i verkligheten blir det ungefär 20–30 % färre köplägen. Högst en affär åt gången per aktie. Historiken garanterar inget om framtiden. Kört ${new Date(res.at).toLocaleDateString('sv-SE')}.</p>`;
  }
  $('rtRun').addEventListener('click', runRuleTest);
  renderRuleTest(store.get('rt', null));

  /* ---------- Viktiga nyheter ---------- */
  let alerts = [];
  async function loadAlerts() {
    if (!canSync()) return;
    try { alerts = await priv('GET', '/alerts'); } catch (e) { return; }
    renderAlerts();
  }
  function renderAlerts() {
    const seen = new Set(store.get('seenNews', [])), unseen = alerts.filter(a => !seen.has(a.id));
    $('tabBadge').hidden = !unseen.length; $('tabBadge').textContent = unseen.length > 9 ? '9+' : unseen.length;
    const show = unseen.length ? unseen : [];
    $('newsCard').hidden = !show.length;
    if (show.length) $('newsCard').innerHTML = `<h3>Viktigt just nu</h3>${show.slice(0, 5).map(a => `<div class="nitem"><div class="small mut"><span class="lvl l${a.level}">${esc(a.levelTxt)}</span>${esc(a.company || 'Börsen')} · ${esc(a.source || '')} · ${ago(a.time)}</div><a href="${esc(a.link)}" target="_blank" rel="noopener">${esc(a.title)}</a><div class="why"><b>Varför det spelar roll:</b> ${esc(a.why)}</div></div>`).join('')}<button id="newsRead" style="width:100%;margin-top:10px">Markera som läst</button>`;
    if (show.length) $('newsRead').addEventListener('click', () => { store.set('seenNews', [...new Set([...seen, ...alerts.map(a => a.id)])].slice(-300)); renderAlerts(); });
    // Mycket viktigt som du inte sett: poppa upp
    const popped = new Set(store.get('poppedNews', []));
    const big = unseen.find(a => a.level >= 3 && !popped.has(a.id));
    if (big && !$('newsDlg').open) {
      $('newsDlgIn').innerHTML = `<div class="small mut"><span class="lvl l3">${esc(big.levelTxt)}</span>${esc(big.company || 'Börsen')}</div><h3 style="margin:8px 0">${esc(big.title)}</h3><div class="why" style="font-size:15px;padding:10px 12px;border-radius:12px;background:var(--zone)"><b>Varför det spelar roll:</b> ${esc(big.why)}</div>`;
      $('newsDlgLink').href = big.link;
      store.set('poppedNews', [...popped, big.id].slice(-200));
      try { $('newsDlg').showModal(); } catch (e) { }
    }
  }
  $('newsDlgClose').addEventListener('click', () => $('newsDlg').close());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) loadAlerts(); });

  function demoTag() { $('demoTag').hidden = !isDemo(); }
  demoTag(); pull(); loadAlerts();

  /* Djuplänk: ?s=VOLV-B.ST */
  const qs = new URLSearchParams(location.search).get('s');
  if (qs) analyse(qs, qs);
  else { const h = location.hash.slice(1); show(['analys', 'bevakning', 'journal', 'installningar'].includes(h) ? h : 'idag'); }

  /* Offline-stöd */
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => { });
})();
