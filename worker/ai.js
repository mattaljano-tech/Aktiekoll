/* Aktiekollen – AI via Gemini (Google AI Studio)
   Används till tre saker:
   1) Sammanfatta pressmeddelanden på enkel svenska och bedöma hur viktiga de är.
   2) Koppla bolag till teman (AI, försvar, elnät …), både direkt och indirekt.
   3) Hitta vilka teman som är heta i nyheterna just nu.
   AI:n väljer aldrig köp eller sälj. Det gör reglerna i analys.js.

   Hemlighet: GEMINI_KEY (Cloudflare -> Settings -> Variables and secrets, typ Secret).
   Valfritt: GEMINI_MODEL för att låsa en viss modell. Annars väljs den nyaste Flash-modellen. */

export const THEMES = [
  'AI', 'Halvledare', 'Datacenter', 'Elnät och elektrifiering', 'Försvar', 'Kärnkraft', 'Förnybar energi',
  'Batterier och elbilar', 'Vätgas', 'Olja och gas', 'Gruvor och metaller', 'Skog och papper',
  'Läkemedel och bioteknik', 'Medicinteknik', 'Hälsa och vård', 'Gaming', 'Mjukvara och SaaS', 'Cybersäkerhet',
  'Telekom och 5G', 'Rymd', 'Robotik och automation', 'Säkerhet och övervakning', 'Betalningar och fintech',
  'Bank och finans', 'Fastigheter', 'Bygg och infrastruktur', 'Transport och logistik', 'Konsument och handel', 'Livsmedel'
];

let MODEL = null;
/* Alla anrop till Google går via AiProxy i Västeuropa (se worker.js), om den finns */
async function gfetch(env, url, init) {
  if (!env.AIPROXY) return fetch(url, init);
  const stub = env.AIPROXY.get(env.AIPROXY.idFromName('eu-1'), { locationHint: 'weur' });
  return stub.fetch('https://aiproxy/', { method: 'POST', body: JSON.stringify({ url, init }) });
}
async function pickModel(env) {
  if (env.GEMINI_MODEL) return env.GEMINI_MODEL;
  if (MODEL) return MODEL;
  const meta = (await env.DB.get('aiModel', 'json')) || {};
  if (meta.name && Date.now() - meta.at < 7 * 86400e3) return (MODEL = meta.name);
  let name = 'gemini-2.5-flash';
  try {
    const r = await gfetch(env, 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': env.GEMINI_KEY } });
    const j = await r.json();
    const ver = n => { const m = n.match(/gemini-(\d+(?:\.\d+)?)/); return m ? +m[1] : 0; };
    const ok = (j.models || []).map(m => ({ n: m.name.replace(/^models\//, ''), g: m.supportedGenerationMethods || [] }))
      .filter(m => m.g.includes('generateContent') && /^gemini-[\d.]+-flash(-\d{3})?$|^gemini-[\d.]+-flash-latest$/.test(m.n))
      .sort((a, b) => ver(b.n) - ver(a.n));
    if (ok.length) name = ok[0].n;
  } catch (e) { }
  await env.DB.put('aiModel', JSON.stringify({ name, at: Date.now() }));
  return (MODEL = name);
}

/* Skickar en fråga och tolkar svaret som JSON */
export async function gemini(env, prompt, maxTokens = 4096) {
  if (!env.GEMINI_KEY) throw new Error('GEMINI_KEY saknas');
  const model = await pickModel(env);
  const r = await gfetch(env, `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_KEY },
    body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { temperature: 0.2, maxOutputTokens: maxTokens, responseMimeType: 'application/json' } })
  });
  if (!r.ok && r.status === 400) { const t = await r.clone().text(); if (/location is not supported/i.test(t)) { const e = new Error('Google svarade inte från den här platsen (försöker igen nästa körning)'); e.loc = true; throw e; } }
  if (!r.ok) { if (r.status === 404) await env.DB.put('aiModel', JSON.stringify({ name: '', at: 0 })); throw new Error('Gemini svarade ' + r.status + ': ' + (await r.text()).slice(0, 160)); }
  const j = await r.json();
  const txt = ((((j.candidates || [])[0] || {}).content || {}).parts || []).map(p => p.text || '').join('');
  const clean = txt.replace(/^```(?:json)?\s*|\s*```$/g, '').trim();
  const fin = ((j.candidates || [])[0] || {}).finishReason;
  try { return JSON.parse(clean); } catch (e) { throw new Error(`Ofullständigt svar från ${model} (${fin || 'okänt'}): ${e.message}`); }
}

const ROLE = 'Du hjälper en svensk nybörjare som swingtradar aktier (håller i några veckor). Skriv enkel, konkret svenska utan facktermer. Ge aldrig köp- eller säljråd.';

/* 1) Pressmeddelanden: [{id, company, title, text}] -> {id: {sum, dir, level, why, themes}} */
export async function digestReleases(env, items) {
  const body = items.map((x, i) => `### ${i + 1} (id ${x.id})\nBolag: ${x.company}\nRubrik: ${x.title}\nText: ${x.text.slice(0, 1600)}`).join('\n\n');
  const prompt = `${ROLE}

Här är ${items.length} pressmeddelanden och nyhetstelegram (t.ex. analytikers riktkurser) om bolag på Stockholmsbörsen. För varje:
- "sum": 1–3 meningar om vad som faktiskt hände, med de viktigaste siffrorna (t.ex. orderns storlek, vinstökning i procent).
- "dir": hur det troligen påverkar aktien de närmaste veckorna: 1 positivt, -1 negativt, 0 neutralt eller oklart.
- "level": 3 om det kan flytta kursen kraftigt (vinstvarning, bud på bolaget, stor order i förhållande till bolagets storlek, rapport långt över eller under väntat, nyemission med rabatt), 2 om det är viktigt men mindre (vanlig rapport, ny vd, mindre order), 1 för rutin (kallelse, stämma, valberedning, återköp, insynshandel, antal aktier).
- "why": en mening om varför det spelar roll för en aktieägare.
- "themes": 0–3 teman som nyheten berör, bara från listan: ${THEMES.join(', ')}.
- "cat": om texten nämner en KOMMANDE händelse som kan flytta kursen (myndighetsbeslut eller godkännande, studieresultat, upphandling, leveransstart, produktlansering, avslut av affär, fastställd utdelning), ange {"what": "kort beskrivning", "when": "YYYY-MM-DD" om exakt datum står, annars "YYYY-Qn", "YYYY-MM" eller null, "ifYes": "vad som troligen händer med aktien om det går som bolaget hoppas, en mening", "ifNo": "vad som troligen händer om det går dåligt eller blir försenat, en mening"}. Annars null. Använd bara det som står i texten, gissa aldrig datum.

För analytikers riktkurser: nämn banken, ny och gammal riktkurs och rekommendationen. Det är oftast level 2, och level 1 om det bara är en upprepning.

Svara med JSON: {"<id>": {"sum": "...", "dir": 0, "level": 1, "why": "...", "themes": [], "cat": null}, ...}

${body}`;
  return gemini(env, prompt, 16384);
}

/* 2) Teman per bolag: [{s, n, sec}] -> {sym: [[tema, 1=direkt|0=indirekt], ...]} */
export async function mapThemes(env, list) {
  const prompt = `${ROLE}

Koppla varje bolag nedan (noterade i Stockholm) till teman från den här listan, och inga andra: ${THEMES.join(', ')}.
- "d" = direkt: temat är bolagets kärnverksamhet eller en stor del av intäkterna i dag.
- "i" = indirekt: bolaget gynnas tydligt när temat växer, t.ex. som leverantör. Exempel: ett bolag som bygger elnät eller kylsystem gynnas indirekt av AI eftersom datacenter behöver mycket el och kyla.
Högst 4 teman per bolag, de tydligaste först. Om du inte känner till bolaget eller är osäker: ge en tom lista. Hellre färre och rätt än många och fel.

Svara med JSON: {"<symbol>": [{"t": "AI", "k": "d"}, ...], ...}

${list.map(x => `${x.s} | ${x.n}${x.sec ? ' | ' + x.sec : ''}`).join('\n')}`;
  const res = await gemini(env, prompt, 16384);
  const out = {};
  for (const x of list) {
    const arr = Array.isArray(res[x.s]) ? res[x.s] : [];
    out[x.s] = arr.filter(t => t && THEMES.includes(t.t)).slice(0, 4).map(t => [t.t, t.k === 'd' ? 1 : 0]);
  }
  return out;
}

/* 3) Heta teman: rubriker -> [{t, heat 1–3, dir, why}] */
export async function hotThemes(env, headlines) {
  const prompt = `${ROLE}

Här är rubriker från de senaste 24 timmarna (svenska och internationella börsnyheter samt pressmeddelanden). Vilka teman från listan är heta just nu, alltså får mycket uppmärksamhet eller har en tydlig nyhet som kan påverka aktier inom temat? Listan: ${THEMES.join(', ')}.

Välj 1–4 teman. För varje:
- "t": temat exakt som i listan
- "heat": 3 = stor nyhet eller mycket uppmärksamhet, 2 = tydlig rörelse, 1 = lite
- "dir": 1 om nyheterna är positiva för temat, -1 om negativa, 0 blandat
- "why": 1–2 meningar om vad som hänt, konkret (vem, vad, siffror om de finns)
Hitta inte på något som inte står i rubrikerna.

Svara med JSON: {"themes": [{"t": "...", "heat": 2, "dir": 1, "why": "..."}]}

${headlines.slice(0, 120).map(h => '- ' + h).join('\n')}`;
  const res = await gemini(env, prompt, 8192);
  return (res.themes || []).filter(x => THEMES.includes(x.t)).slice(0, 4).map(x => ({ t: x.t, heat: Math.max(1, Math.min(3, +x.heat || 1)), dir: Math.sign(+x.dir || 0), why: String(x.why || '').slice(0, 300) }));
}
