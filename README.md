# Aktiekollen

Du söker på en aktie och får ett trafikljus enligt swing-reglerna från Aktieskolan. Appen visar också riskbetyg (1–10), stop loss, två mål, hur många aktier du kan köpa, ungefärlig hålltid och en säljplan. Den har även en bevakningslista och en handelsjournal som räknar ut ditt snitt-R.

Appen fungerar direkt i **demoläge** med påhittade aktier. Om du vill ha riktiga kurser behöver du sätta upp Workern (del 1).

```
aktiekollen/
  app/      PWA:n (lägg upp på Cloudflare Pages)
  worker/   Cloudflare Worker som hämtar kurser från Yahoo Finance
```

## 1. Lägg upp Workern (cirka 5 minuter, i webbläsaren)

1. Logga in på dash.cloudflare.com och gå till **Workers & Pages**.
2. Välj **Create** och sedan **Create Worker**. Döp den till `aktiekollen-data` och tryck på **Deploy**.
3. Tryck på **Edit code**. Ta bort allt som står där och klistra in hela `worker/worker.js`. Tryck på **Deploy**.
4. Kopiera adressen, till exempel `https://aktiekollen-data.dittnamn.workers.dev`.
5. Testa genom att öppna `…workers.dev/search?q=volvo` i webbläsaren. Då ska du se en lista med Volvo-aktier.

Med Wrangler i stället: `cd worker` och sedan `npx wrangler deploy`.

## 2. Lägg upp appen på Cloudflare Pages

1. I **Workers & Pages** väljer du **Create**, sedan **Pages** och **Upload assets**.
2. Döp projektet till `aktiekollen` och dra in **innehållet i mappen `app`**, alltså index.html, app.js och de andra filerna.
3. Öppna `https://aktiekollen.pages.dev`. Gå till **Inställningar**, klistra in Worker-adressen och tryck på **Spara**. Appen testar då att Workern svarar.
4. Om du vill ha den i mobilen: öppna sidan i Chrome eller Safari och välj **Lägg till på hemskärmen**.

Du kan också lägga upp den i ett GitHub-repo, på samma sätt som dina andra appar. Det behövs inget byggsteg, och output-mappen är `app`.

**Lås Workern till din app:** ändra `ALLOWED_ORIGINS` i `wrangler.toml` (eller under Workerns Settings → Variables) till `https://aktiekollen.pages.dev`.

## Så räknar appen

| Del | Hur |
| --- | --- |
| Riskbetyg 1–10 | Volatilitet senaste året 35 %, största fall senaste 3 åren 25 %, beta mot OMXS30 20 %, omsättning per dag 20 % |
| Stop loss | Strax under närmaste stöd om det ligger 1–3 ATR bort, annars 2 × ATR under kursen |
| Mål | Mål 1 = köp + 2R (sälj hälften), mål 2 = köp + 3R. R = köppris − stop loss |
| Säljplan | Vid +1R flyttas stop loss till köppriset. Efter mål 1 följer en släpande stop loss 2 × ATR under högsta stängningskurs |
| Hålltid | En rörelse på k ATR tar ungefär k² handelsdagar. Tidsstopp vid 1,5 × den tiden |
| Antal aktier | Kassa × risk % / R, högst 15 % av kassan i en aktie |
| Grönt ljus | Alla sju villkor: upptrend (MA200), likviditet över 1 Mkr/dag, nära MA50, RSI 35–65, har vänt upp, minst 2R till motstånd, riskbetyg högst 7 |
| Gult ljus | Trend och likviditet är okej men något annat villkor saknas: bevaka |
| Rött ljus | Ingen upptrend, för låg likviditet eller riskbetyg 9–10 |

Parametrarna finns i `app/analys.js` och är lätta att ändra.

## Bra att veta

- **Avanza:** det finns inget öppet API för privatpersoner. De inofficiella lösningarna kräver din inloggning och tvåfaktorsnyckel, så den här appen kopplar inte mot ditt konto.
- **Data:** Yahoo Finance har inget officiellt gratis-API. Det kan ändras eller stängas utan förvarning. Kurserna är dagsdata och kan vara fördröjda.
- **Fundamenta:** appen ser bara kurser. Bocka av den fundamentala checklistan själv innan du köper.
- Appen räknar fram tumregler från historiska kurser och kan inte förutse framtiden. Det är inte finansiell rådgivning.
