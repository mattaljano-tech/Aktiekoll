# Aktiekollen

Du söker på en aktie och får ett trafikljus enligt swing-reglerna från Aktieskolan. Appen visar också:

- riskbetyg 1–10
- stop loss och två mål
- hur många aktier du kan köpa
- ungefärlig hålltid och en säljplan

Appen har en bevakningslista och en handelsjournal. **Notiser till mobilen** (via ntfy) varnar när något händer i dina affärer.

Dessutom finns:
- **Idag:** världsbörserna, valutor och råvaror med en kort sammanfattning, listan *Kolla in dessa* från screenern, dagens största rörelser och nyheter.
- **Screener:** Workern skannar cirka 80 aktier på Stockholmsbörsen, 20 var 15:e minut under börsdagen. Den letar efter köplägen, nya 52-veckorshögsta, ovanligt hög volym och aktier som är starkare än börsen. Listan finns i `worker/universe.js`.
- **Backtest:** visar för varje aktie hur reglerna hade gått de senaste åren, med andel vinster, snitt-R och största nedgång.
- **Portföljrisk:** visar total risk om alla stop slår till, hur stor del av kassan som är investerad och hur många aktier du har per bransch. I analysen ser du hur risken ändras om du köper.
- **Bolagsnyheter** i analysen, från Google Nyheter.

Utan Worker körs appen i **demoläge** med påhittade aktier.

```
aktiekoll/
  app/             PWA:n (statiska filer)
  wrangler.jsonc   publicerar app/ på Cloudflare
  worker/          Worker: kursdata från Yahoo, synk, schemalagda kontroller och notiser
```

## Installation (cirka 20 minuter)

### 1. ntfy i telefonen
1. Installera **ntfy** från Google Play.
2. Hitta på ett hemligt ämne, till exempel `aktiekoll-` följt av 12 slumpade tecken. Alla som känner till ämnet kan läsa dina notiser, så gör det svårgissat.
3. Tryck på **+** i ntfy och prenumerera på ämnet.
4. Under appens inställningar i Android, se till att ntfy får visa notiser och att batterioptimering är avstängd för ntfy.

### 2. Lagring (KV) i Cloudflare
1. Gå till **Storage & Databases → KV → Create**. Döp namespacet till `aktiekoll`.
2. Kopiera dess **ID**. Öppna `worker/wrangler.toml` på GitHub, klicka på pennan och ersätt `KLISTRA_IN_KV_ID_HAR` med ID:t. Tryck på **Commit changes**.

### 3. Workern (kursdata och notiser)
1. Klicka på **Create application → From Git repository** och välj **Aktiekoll**.
2. Döp projektet till `aktiekollen-data`. Det måste vara samma namn som i `worker/wrangler.toml`.
3. Sätt **Root directory / Path** till `worker` och **Deploy command** till `npx wrangler deploy`. Lämna byggkommandot tomt.
4. När projektet är skapat, gå till **Settings → Variables and secrets** och lägg till två värden av typen **Secret**:
   - `SYNC_KEY`: en lång slumpad nyckel, minst 30 tecken
   - `NTFY_TOPIC`: ämnet från steg 1
5. Kopiera Workerns adress, till exempel `https://aktiekollen-data.<namn>.workers.dev`. Testa genom att öppna `…/search?q=volvo`.

Schemat finns i `wrangler.toml`. Var 15:e minut under börsdagen kollas dina öppna affärer, och kl. 17:40 (18:40 sommartid) skannas bevakningslistan.

### 4. Appen
1. Klicka på **Create application → From Git repository** och välj **Aktiekoll** igen.
2. Döp projektet till `aktiekoll`. Låt Root directory vara tom, sätt **Deploy command** till `npx wrangler deploy` och lämna byggkommandot tomt.
3. Öppna appen i Chrome och välj **Lägg till på startskärmen**.
4. Under **Inställningar**:
   - Under **Dina regler**: ange kassa, risk per affär och Worker-adressen. Tryck på **Spara**.
   - Under **Notiser**: ange `SYNC_KEY` och tryck på **Spara och synka**. Tryck sedan på **Skicka testnotis**.

Om du vill låsa Workern till appen: sätt `ALLOWED_ORIGINS` i `worker/wrangler.toml` till appens adress.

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
| Grönt ljus | Alla nio villkor: upptrend (över stigande MA200), likviditet över 1 Mkr/dag, nära MA50, RSI 35–65, har vänt upp, minst 2R till motstånd, riskbetyg högst 7, OMXS30 över MA200, starkare än OMXS30 senaste 3 månaderna |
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
