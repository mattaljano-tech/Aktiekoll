const now=Date.now(), T=[...Array(300)].map((_,i)=>Math.floor(now/1000)-86400*(300-i));
let sub=0, calls={};
globalThis.fetch=async(u,o={})=>{u=String(u);sub++;const k=u.split('?')[0].slice(0,60);calls[k]=(calls[k]||0)+1;
 if(u.includes('/v1/finance/screener')){const off=JSON.parse(o.body).offset;const q=off>0?[]:[...Array(240)].map((_,i)=>({symbol:i==0?'SCA-B.ST':i==1?'INWIDO.ST':'S'+i+'.ST',longName:i==0?'Svenska Cellulosa Aktiebolaget SCA (publ)':i==1?'Inwido AB (publ)':'Bolag '+i+' AB',averageDailyVolume3Month:1e5,regularMarketPrice:50,firstTradeDateMilliseconds:i==5?now-30*86400e3:now-3000*86400e3}));return new Response(JSON.stringify({finance:{result:[{total:240,quotes:q}]}}))}
 if(u.includes('fc.yahoo'))return new Response('',{headers:{'set-cookie':'A3=x'}});
 if(u.includes('getcrumb'))return new Response('abc');
 if(u.includes('/v8/finance/chart/'))return new Response(JSON.stringify({chart:{result:[{meta:{symbol:'X',regularMarketPrice:100,currency:'SEK'},timestamp:T,indicators:{quote:[{close:T.map((_,i)=>100+i*.1),high:T.map((_,i)=>101+i*.1),low:T.map((_,i)=>99+i*.1),open:T.map((_,i)=>100+i*.1),volume:T.map(()=>1e6)}]}}]}}));
 if(u.includes('api.news.eu.nasdaq.com'))return new Response(JSON.stringify({results:{item:u.includes('First')?[]:[{disclosureId:1,headline:'SCA och Hector Rail förlänger samarbete',company:'Svenska Cellulosa AB SCA',published:'2026-12-09 07:00:00 +0000',messageUrl:'https://view.news.eu.nasdaq.com/view?id=a&lang=en',languages:['en','sv']},{disclosureId:2,headline:'Kallelse till extra bolagsstämma',company:'Inwido AB',published:'2026-12-09 07:00:00 +0000',messageUrl:'https://v/x'},{disclosureId:3,headline:'Inwido vinstvarnar',company:'Inwido AB',published:'2026-12-09 07:00:00 +0000',messageUrl:'https://v/y'},{disclosureId:4,headline:'Okänt bolag',company:'Pyttebolag AB',published:'2026-12-09 07:00:00 +0000',messageUrl:'https://v/z'}]}}))
 if(u.includes('view.news'))return new Response('<html><head><title>x</title></head><body><p>SCA har tecknat avtal värt 300 Mkr.</p><script>x</script></body></html>');
 if(u.includes('/v1beta/models?'))return new Response(JSON.stringify({models:[{name:'models/gemini-3.5-flash',supportedGenerationMethods:['generateContent']},{name:'models/gemini-3.5-flash-lite',supportedGenerationMethods:['generateContent']},{name:'models/gemini-2.5-flash',supportedGenerationMethods:['generateContent']}]}));
 if(u.includes(':generateContent')){const p=JSON.parse(o.body).contents[0].parts[0].text;calls.model=u.split('/models/')[1].split(':')[0];let out;
   if(p.includes('pressmeddelanden från bolag')) out={pr1:{sum:'SCA förlänger avtal värt 300 Mkr.',dir:1,level:2,why:'Stabil intäkt.',themes:['Skog och papper','Transport och logistik']},pr3:{sum:'Inwido sänker prognosen.',dir:-1,level:3,why:'Kursen kan falla.',themes:[]}};
   else if(p.includes('Koppla varje bolag')) {out={};for(const m of p.matchAll(/^(\S+\.ST) \|/gm)) out[m[1]]=m[1]==='S7.ST'?[{t:'AI',k:'d'}]:m[1]==='S8.ST'?[{t:'AI',k:'i'},{t:'Påhittat',k:'d'}]:[];}
   else out={themes:[{t:'AI',heat:3,dir:1,why:'Nvidia rapporterade rekord.'},{t:'Fel',heat:2}]};
   return new Response(JSON.stringify({candidates:[{content:{parts:[{text:JSON.stringify(out)}]}}]}))}
 if(u.includes('di.se/rss'))return new Response('<rss><item><title>AI-yra på börsen</title><link>https://di.se/a</link><pubDate>'+new Date().toUTCString()+'</pubDate></item></rss>');
 if(u.includes('search?q='))return new Response(JSON.stringify({news:[]}));
 return new Response('{}')};
const kv={}; let puts=[];
const env={GEMINI_KEY:'k',DB:{get:async(k,t)=>kv[k]?(t==='json'?JSON.parse(kv[k]):kv[k]):null,put:async(k,v)=>{puts.push(k);kv[k]=v}}};
const fs=await import('fs');fs.writeFileSync('./_t.mjs',fs.readFileSync('./worker.js','utf8')+'\nexport {refreshUniverse,scanNews,fillThemes,updateHotThemes,market,screenBatch};');
const m=await import('./_t.mjs');
const step=async(n,f)=>{sub=0;puts=[];calls={};const r=await f();console.log(n,JSON.stringify(r).slice(0,300),'| sub',sub,'| puts',puts.join(','));};
await step('univ',()=>m.refreshUniverse(env));
kv.state=JSON.stringify({trades:[{symbol:'INWIDO.ST',name:'Inwido AB',entry:100,stop:95,shares:1}],watch:[],settings:{cash:500}});
await step('news',()=>m.scanNews(env,null,false));
console.log('alerts',JSON.parse(kv.newsAlerts||'[]').map(x=>[x.title,x.level,x.symbol,x.summary].join(' / ')));
console.log('bySym',kv.newsBySym);
await step('news again',()=>m.scanNews(env,null,false));
await step('screen',()=>m.screenBatch(env,null,false,20,{sweep:true}));
await step('themes',()=>m.fillThemes(env));
console.log('tmap S7,S8',JSON.parse(kv.tmap)['S7.ST'],JSON.parse(kv.tmap)['S8.ST']);
await step('hot',()=>m.updateHotThemes(env));
await step('market',async()=>{const r=await m.market(env);return {u:r.universeCount,themes:r.themes,nl:r.newListings}});
