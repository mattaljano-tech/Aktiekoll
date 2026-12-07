/* Regler för viktiga nyheter. Varje regel har ord att leta efter (svenska och engelska),
   hur viktig den är (3 = mycket, 2 = viktig, 1 = bra att veta) och en förklaring
   till varför den spelar roll för dig som swingtradar. */
export const RULES = [
  { id: 'vinstvarning', dir: -1, w: 3, words: ['vinstvarning', 'profit warning', 'sänker prognos', 'sänker sin prognos', 'cuts outlook', 'cuts forecast', 'lowers guidance'],
    why: 'Bolaget säger att det går sämre än väntat. Kursen brukar falla kraftigt, ofta direkt vid öppning och förbi din stop loss.' },
  { id: 'bud', dir: 0, w: 3, words: ['offentligt uppköpserbjudande', 'budpremie', 'lägger bud', 'bud på', 'takeover', 'buyout', 'acquire all shares', 'tender offer'],
    why: 'Någon vill köpa hela bolaget. Kursen hoppar oftast upp till budnivån och står sedan still. Uppsidan är då i stort sett borta.' },
  { id: 'emission', dir: -1, w: 3, words: ['nyemission', 'riktad emission', 'företrädesemission', 'share issue', 'rights issue', 'placement'],
    why: 'Bolaget tar in nya pengar genom att ge ut fler aktier. Det späder ut dina aktier och pressar ofta kursen.' },
  { id: 'rekonstruktion', dir: -1, w: 3, words: ['rekonstruktion', 'konkurs', 'bankruptcy', 'insolvency', 'chapter 11', 'likviditetsproblem'],
    why: 'Bolaget har allvarliga ekonomiska problem. Risken att förlora mycket är stor.' },
  { id: 'rapport', dir: 0, w: 2, words: ['delårsrapport', 'kvartalsrapport', 'bokslutskommuniké', 'rapporterade', 'quarterly results', 'earnings', 'q1', 'q2', 'q3', 'q4'],
    why: 'Bolaget har kommit med siffror. Rapporter flyttar kursen mest av allt. Jämför med vad marknaden väntade sig innan du gör något.' },
  { id: 'prognos_upp', dir: 1, w: 2, words: ['höjer prognos', 'höjer sin prognos', 'raises outlook', 'raises guidance', 'beats expectations', 'över förväntan'],
    why: 'Det går bättre än väntat. Det brukar ge medvind i kursen, men en del av uppgången kan redan vara inräknad.' },
  { id: 'vd', dir: 0, w: 2, words: ['vd lämnar', 'vd avgår', 'ny vd', 'byter vd', 'ceo steps down', 'ceo resigns', 'new ceo'],
    why: 'Byte av ledning skapar osäkerhet. Kursen kan röra sig mer än vanligt de närmaste dagarna.' },
  { id: 'order', dir: 1, w: 1, words: ['tecknar avtal', 'stor order', 'erhåller order', 'vinner order', 'wins contract', 'major order'],
    why: 'En ny stor affär kan lyfta förväntningarna på bolaget, särskilt om den är stor i förhållande till omsättningen.' },
  { id: 'utdelning', dir: 0, w: 1, words: ['utdelning', 'dividend', 'återköp', 'buyback'],
    why: 'Förändrad utdelning eller återköp påverkar hur attraktiv aktien är. På avstämningsdagen sjunker kursen med utdelningen.' },
  { id: 'insider', dir: 0, w: 1, words: ['insynshandel', 'köper aktier i', 'säljer aktier i', 'insider'],
    why: 'Personer i ledningen handlar i egna aktien. Köp kan vara ett tecken på tro på bolaget, stora försäljningar tvärtom.' }
];
/* Nyheter om hela marknaden */
export const MARKET_RULES = [
  { id: 'ranta', dir: 0, w: 2, words: ['riksbanken', 'styrräntan', 'räntebesked', 'federal reserve', 'fed raises', 'fed cuts', 'rate decision', 'ecb'],
    why: 'Räntebesked påverkar hela börsen. Höjd ränta brukar pressa aktier, sänkt ränta ger ofta medvind, särskilt för fastighets- och tillväxtbolag.' },
  { id: 'inflation', dir: 0, w: 1, words: ['inflation', 'kpi', 'kpif', 'cpi'],
    why: 'Inflationssiffror styr förväntningarna på räntan, och därmed hela börsen.' },
  { id: 'krasch', dir: -1, w: 3, words: ['börsras', 'kraftigt fall', 'sell-off', 'market crash', 'rasar på börsen'],
    why: 'Stora fall på bred front. Var extra noga med stop loss och vänta med nya köp tills marknaden lugnat sig.' }
];
const has = (t, words) => words.some(w => t.includes(w));
/* Kortnamn för att känna igen bolaget i en rubrik */
export function shortName(name) {
  const skip = new Set(['ab', 'publ', 'aktiebolaget', 'telefonaktiebolaget', 'lm', 'svenska', 'group', 'holding', 'ser', 'the', 'inc', 'ltd', 'plc', 'asa', 'oyj', 'a', 'b', 'class']);
  const words = String(name || '').replace(/[().,]/g, ' ').split(/\s+/).filter(w => w && !skip.has(w.toLowerCase()));
  return (words.find(w => w.length >= 3) || words[0] || '').toLowerCase();
}
/* Bedöm en nyhet. companies: [{key, name, symbol, kind: 'affär'|'bevakning'}] */
export function classify(item, companies) {
  const t = (item.title || '').toLowerCase();
  const co = companies.find(c => c.key && new RegExp(`(^|[^a-zåäö])${c.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i').test(t));
  if (co) {
    const rule = RULES.find(r => has(t, r.words));
    const w = rule ? rule.w : 1;
    return { level: Math.min(3, w + (co.kind === 'affär' ? 1 : 0)), rule: rule ? rule.id : 'nyhet', dir: rule ? rule.dir : 0, company: co,
      why: (rule ? rule.why : 'Nyhet om ett bolag du följer. Läs den och se om den ändrar din plan.') + (co.kind === 'affär' ? ' Du äger aktien just nu.' : '') };
  }
  const m = MARKET_RULES.find(r => has(t, r.words));
  if (m) return { level: m.w, rule: m.id, dir: m.dir, company: null, why: m.why };
  return null;
}

/* Kort etikett för en nyhets betydelse för köpläget */
export const DIR_TXT = { '-1': 'Negativ nyhet', '0': 'Viktig nyhet', '1': 'Positiv nyhet' };
