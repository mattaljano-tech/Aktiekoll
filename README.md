# Aktiekollen

Du söker på en aktie och får ett trafikljus enligt swing-reglerna från Aktieskolan. Appen visar också:

- riskbetyg 1–10
- stop loss och två mål
- hur många aktier du kan köpa
- ungefärlig hålltid och en säljplan

Appen har en bevakningslista och en handelsjournal. **Pushnotiser till mobilen** varnar när något händer i dina affärer.

Dessutom finns:
- **Idag:** världsbörserna, valutor och råvaror med en kort sammanfattning, listan *Kolla in dessa* från screenern, dagens största rörelser och nyheter.
- **Screener:** Workern skannar cirka 80 aktier på Stockholmsbörsen, 20 var 15:e minut under börsdagen. Den letar efter köplägen, nya 52-veckorshögsta, ovanligt hög volym och aktier som är starkare än börsen. Listan finns i `worker/universe.js`.
- **Backtest:** visar för varje aktie hur reglerna hade gått de senaste åren, med andel vinster, snitt-R och största nedgång.
- **Portföljrisk:** visar total risk om alla stop slår till, hur stor del av kassan som är investerad och hur många aktier du har per bransch. I analysen ser du hur risken ändras om du köper.
- **Bolagsnyheter** i analysen, från Google Nyheter.

Utan Worker körs appen i **demoläge** med påhittade aktier.

```
aktiekoll/
  wrangler.jsonc   inställningar för Workern (namn, schema, KV, appens filer)
  app/             PWA:n (statiska filer)
  worker/          worker.js (kursdata, synk, schemalagda kontroller, notiser) och universe.js (screenerns aktier)
```

## Installation

Allt körs i **en enda Cloudflare Worker** som heter `aktiekollen-data`. Den visar appen (mappen `app/`) och sköter kursdata, synk, schemalagda kontroller och notiser (`worker/worker.js`). Inställningarna finns i `wrangler.jsonc` i roten.

2. **KV:** skapa ett namespace under Storage & Databases → KV. Dess ID ska stå i `wrangler.jsonc`.
3. **Worker:** gå till Create application → From Git repository och välj Aktiekoll.
   - Namn: `aktiekollen-data`
   - Path: `/`
   - Deploy command: `npx wrangler deploy`
   - Slå på workers.dev-adressen under fliken Domains.
4. **Hemlighet:** lägg till `SYNC_KEY` (en lång slumpad nyckel) av typen Secret under Settings → Runtime variables and secrets.
5. **Testa:** öppna `https://aktiekollen-data.<namn>.workers.dev/search?q=volvo`. Du ska se en lista med Volvo-aktier.
6. **Appen:** öppna `https://aktiekollen-data.<namn>.workers.dev` i Chrome på mobilen och välj Lägg till på startskärmen. Öppna appen från startskärmen och gå till Inställningar → Notiser.
   - Fyll i SYNC_KEY och tryck på Spara och synka.
   - Tryck på Slå på pushnotiser och tillåt notiser.
   - Tryck på Skicka testnotis.

**Pushnotiserna** är vanliga webbpushnotiser till appen och kräver inget extra konto. Workern skapar själv sina nycklar (VAPID) och sparar dem i KV. Vill du hellre använda Telegram eller ntfy kan du lägga in `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID` eller `NTFY_TOPIC` + `NTFY_TOKEN`. De används då som reserv om pushnotisen inte kommer fram.

Workerns adress fylls i automatiskt i appen eftersom allt ligger på samma adress.

## Notiserna

| När | Notis | Prioritet |
| --- | --- | --- |
| Under dagen | Kursen under stop loss: kontrollera att ordern gått igenom | Akut |
| Under dagen | +1R nått: flytta stop loss till köppriset | Hög |
| Under dagen | Mål 1 (2R) nått: sälj hälften, släpande stop för resten | Hög |
| Under dagen | Släpande stop nådd (2 × ATR under högsta stängning): sälj resten | Hög |
| Under dagen | Mål 2 (3R) nått | Hög |
| Under dagen | Tidsstopp: affären har inte nått mål 1 i tid | Normal |
| Efter stängning | Nytt grönt köpläge på bevakningslistan | Hög |
| Efter stängning | Trenden bruten: en öppen affär stängde under MA200 | Hög |
| Efter stängning | Dagens läge: alla öppna affärer med kurs, R och stop | Låg |
| Efter stängning | Att titta på inför imorgon: screenerns tre bästa | Låg |
| 08:15–09:00 | Morgonbrev: USA, Europa, Asien, dollarn, olja och guld, samt dagens kandidater | Normal |
| Under dagen | Kolla in: en aktie som sticker ut i screenern (högst 3 per dag) | Normal |

Varje larm skickas en gång per affär. Notiserna utgår från journalen. Lägg därför in köpet med **Jag köpte – spara i journal**, och använd **Ändra stop** när du flyttar stop loss hos Avanza. Om du trycker på en notis öppnas aktien i appen.

Kurserna är fördröjda (cirka 15 minuter) och kollas var 15:e minut. **Stop loss-ordern hos Avanza är det som skyddar dig i realtid.** Notiserna talar om vad du ska göra härnäst.

## Så räknar appen

| Del | Hur |
| --- | --- |
| Riskbetyg 1–10 | Volatilitet senaste året 35 %, största fall senaste 3 åren 25 %, beta mot OMXS30 20 %, omsättning per dag 20 % |
| Stop loss | Strax under närmaste stöd om det ligger 1–3 ATR bort, annars 2 × ATR under kursen |
| Mål | Mål 1 = köp + 2R (sälj hälften), mål 2 = köp + 3R. R = köppris − stop loss |
| Hålltid | En rörelse på k ATR tar ungefär k² handelsdagar. Tidsstopp vid 1,5 × den tiden |
| Antal aktier | Kassa × risk % / R, högst 15 % av kassan i en aktie |
| Grönt ljus | Alla tolv villkor: upptrend (över stigande MA200), likviditet minst 10 Mkr/dag, nära MA50, RSI 35–65, har vänt upp, minst 2R till motstånd, riskbetyg högst 7, index över stigande MA50 (eller stigande MA200 utan fritt fall), starkare än OMXS30 senaste 3 månaderna, föll mindre än index under rekylen, branschen i upptrend (minst hälften över MA50), ingen rapport inom två veckor |
| Varningar | X-dag för utdelning inom två veckor, stöd mer än 3,5 ATR bort, 1–2 aktier: sälj allt vid mål 1 |
| Gult ljus | Trend och likviditet är okej, men något annat villkor saknas: bevaka |
| Rött ljus | Ingen upptrend, för låg likviditet eller riskbetyg 9–10 |

Parametrarna finns i `app/analys.js`, som både appen och Workern använder.

## Gränser i Cloudflares gratisnivå
- Workern kollar högst 15 öppna affärer och 20 aktier i screenern per körning under dagen, och 30 aktier på bevakningslistan på kvällen. Det håller sig under gratisnivåns 50 anrop per körning.
- Lagringen (KV) klarar 1 000 skrivningar per dag, vilket räcker gott.

## Bra att veta
- **Avanza:** det finns inget öppet API, så appen ser inte dina riktiga innehav. Journalen är din källa.
- **Nyheter** kommer från Google Nyheters RSS-flöde och är bara rubriker med länkar.
- **Data:** Yahoo Finance har inget officiellt API, och det kan ändras utan förvarning. Använd appen bara privat.
- **Fundamenta:** appen ser bara kurser. Bocka av den fundamentala checklistan själv innan du köper.
- Appen räknar fram tumregler från historiska kurser och kan inte förutse framtiden. Det är inte finansiell rådgivning.
