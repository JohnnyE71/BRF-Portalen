# UX- och informationsarkitekturgranskning — BRF-Portalen (BRF-116, 2026-09-07)

Granskningen gjordes i riktig webbläsare mot en produktionsbuild (headless Chrome,
28 sidor i 1440 px, sex nyckelsidor även i 1920/1280/1024/390 px, tre sidor i
full längd) kompletterat med kodinventering av samtliga 33 routes,
navigationskonfigurationen och de 54 etikettkartorna i `frontend/src/lib/api.ts`.
Skärmbilderna ligger i sessionens scratchpad (`shots116/`); de konkreta exemplen
nedan är hämtade därifrån.

## 1. Principer (beslutade i BRF-116)

1. **BRF-detaljsidan är arbetsytan för EN förening.** Där ska användaren se: vad
   vet vi, vad saknas, vad har hittats men inte godkänts, vad gör jag nu.
2. **Arbetskö och granskningsvyer är arbetsytor över MÅNGA föreningar.** De
   samlar uppgifter av samma slag; varje uppgift länkar tillbaka till BRF-sidan.
3. **Dokument är arkivet, Dokumentfynd är kön, BRF-sidans "Externa dokumentfynd"
   är samma kö filtrerad på en förening.** Ingen av dem exponerar interna
   modellnamn (DocumentCandidate, ExtractedFinding) för användaren.
4. **Teknisk diagnostik göms bakom "Teknisk information"/"Visa diagnostik".**
   Produktvyn visar användarspråk; kommuninventarier, id:n, enum-koder,
   connector-internals finns kvar men är opt-in.
5. **En primär handling per sida/sektion.** Sekundära handlingar är länkar eller
   sekundärknappar.
6. **Konsekvent status- och begreppsspråk** (avsnitt 5 och 6).

## 2. Sidinventering (33 routes)

| Route | Syfte | Typ | Primär CTA | Överlapp / bedömning |
|---|---|---|---|---|
| `/` Översikt | Nationell/kommunal täckning, dokumentstatus, "behöver din granskning" | central | – (läsvy) | Överlappar Dashboard och Datatäckning (samma KPI:er tre gånger). Behåll som startsida men banta. |
| `/dashboard` | Operativ systemöversikt (KPI + moduler) | stödjande | – | Överlappar Översikt/Datatäckning/Statistik. Kandidat för sammanslagning med Översikt. |
| `/systemoversikt` | Schematiskt flöde, förklaring | teknisk | – | Bra onboarding; hör hemma under System. |
| `/statistics` | SCB-kommunstatistik + portalens siffror | stödjande | Uppdatera från SCB | Delvis samma som Översikt/BRF-täckning. |
| `/brfs` BRF-register | Lista, filter på Datakomplettering, köa åtgärder | central | Öppna BRF | Bra. Filterchips = samma regler som Datakomplettering. |
| `/brf/[id]` | Enförenings-arbetsyta | central | Kör full kontroll / Nästa steg | Se avsnitt 3. |
| `/brfs/deep-check` | BRF-kontroll i realtid + resultat | central | Kör full kontroll | Se avsnitt 4. |
| `/brfs/discovery` | Hitta nya BRF:er (SCB + SvenskBRF) | central | Bekräfta och starta | Två "avancerade" undersidor (SCB, SvenskBRF) på samma sida - kan kollapsas. |
| `/brfs/discovery/scb` | SCB-förhandsgranskning | teknisk | – | Nås bara via länk; korrekt. |
| `/brfs/candidates` | Kandidatgranskning (nya BRF) | central | Godkänn | Visar testfixturer i skarp data (se avsnitt 9). |
| `/promotion-review` | Godkännande för promotion | central | Promotera | Terminologin "Promotion" är intern; omdöpt i menyn. |
| `/brfs/population` | Täckning per kommun | stödjande | – | Överlappar Översikt/Datatäckning. |
| `/brfs/population/contacts` | SCB-kontaktimport | stödjande | Importera | Nås bäst från BRF-täckning; menynamnet förtydligat. |
| `/brfs/discovery/search` | Sökpipelinens tekniska vy | teknisk | Kör | Flyttad till System som "Sökpipeline (avancerat)". |
| `/brfs/discovery/annual-reports` | Pipeline-förhandsgranskning | teknisk | – | Endast länkad; ok. |
| `/documents` | Dokumentarkivet | central | Visa PDF | Bra. Textsökning bör vara sekundär. |
| `/documents/[id]` | Dokumentdetalj + styrelse ur ÅR | central | Visa PDF | Metadata-kortet visar kandidat-/audit-id:n i klartext (teknisk info). |
| `/documents/inbox` Dokumentfynd | Kö över alla BRF | central | Hämta och verifiera / Ladda upp PDF | Bra efter BRF-113B; nu med etiketter i stället för enum. |
| `/documents/candidates` | Omdirigering | – | – | Behåll som redirect. |
| `/data-coverage` | Kommunvis täckning med drill-down | stödjande | – | Överlappar BRF-täckning/Översikt. |
| `/external-sources/review` | Granska hittade webbplatser/sidor | central | Godkänn | Överlappar Webbplatsgranskning (två köer för webbplatser). |
| `/website-review` | Föreslagen officiell webbplats | central | Godkänn | Se ovan - kandidat för sammanslagning. |
| `/board-contacts/review` | Styrelse/kontakt-observationer | central | Godkänn | Bra. |
| `/tv-broadband/review` | TV/bredband-fynd | central | Granska | Listade ALLA fyndtyper (P0, åtgärdat). |
| `/bolagsverket-review` | Avvikelser mot Bolagsverket | central | Öppna BRF | Bra. |
| `/work-queue` | Maskinella åtgärder + granskningsposter | central | Starta / Öppna för granskning | Se avsnitt 6. |
| `/discovery/bulk` | Massdiscovery | teknisk | Starta | System. |
| `/enrichment-runs` | Berikningskörning | teknisk | Starta | System. |
| `/development-history` | Utvecklingshistorik | system | – | Bra. |
| `/settings` | Inställningar | system | Spara | Bra. |
| `/agreements/[id]` | Avtalsdetalj | stödjande | Lägg till pris | Endast via BRF-sidan; ok. |
| `/dashboard/inactive-brfs` | Inaktiva BRF | stödjande | – | Endast via Dashboard; ok. |

## 3. BRF-detaljsidan

> **Genomförd i BRF-116B (2026-09-07):** header, toppgrid (bild/karta/Datakomplettering), sektionsnavigation, översiktskort, ett styrelsekort, hopfällda tomma sektioner, registerfält/admin under Historik. Kvar: bild-/geodatakälla (kräver rättighetsklar källa).

**Styrkor:** Datakomplettering överst med "Nästa steg" som scrollar till rätt
sektion; primär CTA "Kör full kontroll"; Externa dokumentfynd (BRF-115) och
styrelsegranskning (BRF-114) ligger nu där arbetet sker.

**Problem (1440 px, Dalen nr 26):**
- 13 kort i en kolumn, ~5 200 px hög sida; sex av korten är tomma
  ("Förvaltning –", "Avtal 0", "Årsredovisningsdata: ingen …", "Kontakt –").
- "Dokumentupptäckt (automatisk sökning)" var ett eget kort för en rad
  information (åtgärdat: nu en rad i Dokument).
- "Officiella uppgifter" innehåller verksamhetsbeskrivningen i fulltext på
  första nivån.
- Två styrelsekort ("Aktuellast verifierade styrelse" och "Styrelse & kontakt")
  med delvis samma information.
- Statusetiketter i Datakomplettering ("Kräver granskning") saknar direkt CTA
  på själva chipen.

**Rekommenderad layout (målbild):**

```
BOSTADSRÄTTSFÖRENINGEN DALEN NR 26              [Kör full kontroll] [Jämför med Bolagsverket]
7696211437 · Mölndal

DATAKOMPLETTERING 1/6                        Nästa steg: [Granska årsredovisning →]
Grunduppgifter Klar · Webbplats Saknas · Årsredovisning Kräver granskning ·
Styrelse Saknas · Kontakt Saknas · TV & bredband Saknas

▸ Grunduppgifter & Bolagsverket        (ihopslaget, verksamhetsbeskrivning bakom "Visa mer")
▸ Webbplats & externa källor           (ExternalSourcesCard; tom → en rad + CTA)
▾ Årsredovisningar                     (Dokumentlista + Externa dokumentfynd + sök)
    2025  Hittad hos Lundin · Kan inte hämtas automatiskt   [Öppna original] [Ladda upp PDF]
▾ Styrelse & kontakt                   (ETT kort: verifierad styrelse, observationer, kontakter)
    Ingen verifierad styrelse ännu     [Extrahera från ÅR 2025]
▸ TV & bredband                        (tom → en rad + CTA)
▸ Avtal                                (tom → dold, visas via "Visa alla sektioner")
▸ Historik & källor                    (Årsredovisningsdata, Admin/underhåll)
```

## 4. BRF-kontroll (Deep Check)

**Styrkor:** stegindikator, realtidslogg, källkedja, tydlig budget "14/50".

**Problem:** resultatkorten visade råa nycklar (`brfId: …`, `access:
DOCUMENT_FOUND_BUT_BLOCKED`, `method: STATED_NAME_ONLY`); "Öppna föreningens
detaljsida" fanns bara längst ned efter ~4 000 px; kommuninventariets
statistik och mål-BRF:ens fynd blandades (åtgärdat i BRF-115A); enum-koder i
stegnamn (COMPARISON, ANNUAL_REPORTS) och i källkedjans statusar.

**Åtgärdat i BRF-116:** "Öppna BRF-sidan" i headern; begripliga fält (Kommun,
Org.nr, Identitet: Medel, Åtkomst: kan inte hämtas automatiskt) på första nivån
och resten bakom "Teknisk information"; dokumentfynd i användarspråk även för
stadgar/energideklaration.

**Åtgärdat i BRF-116C (2026-09-08):** slutsammanfattning överst efter avslutad
kontroll (rubrik · fakta · Nästa steg med riktig "Ladda upp PDF" · HITTAT /
KRÄVER ÅTGÄRD / SAKNAS) byggd på Datakomplettering + inkorg + target-scopade
fynd; svenska stegnamn; källpanel med Kontrollerad / Fynd / Inga fynd / Inte
använd / Pausad / Fel; aktivitetslogg i användarspråk (teknisk typ bakom
knapp), hopfälld efter avslut; "Vad händer nu?" under körning; all teknik
bakom "Visa diagnostik". Verifierat i produktionsbuild på Dalen, Kerstins,
Guldmyntet och en PARTIAL-körning (Balladen), 1920–390 px.

**Kvar:** harmoniserad leverantörsetikett (`providerLabel` vs `brokerName`).

## 5. Statusmodell (målbild)

| UI-etikett | Betyder | Används i dag som |
|---|---|---|
| Klar / Klar (ÅR) | verifierad, kanonisk data finns | Datakomplettering, arbetskö |
| Saknas | inget hittat, inget väntar | Datakomplettering |
| Hittad – kräver granskning | observation/kandidat finns, inget godkänt | Datakomplettering "Kräver granskning", inkorg "Väntar granskning", externa källor "Väntar på granskning", kandidater "Väntar på granskning" |
| Kan inte hämtas automatiskt | referens finns, robots/åtkomst hindrar | tidigare "Blockerad (robots.txt)", "Hämtning blockerad" (åtgärdat), Deep Check "DOCUMENT_FOUND_BUT_BLOCKED" (åtgärdat i resultatkort) |
| Kräver manuell uppladdning | som ovan med säker identitet | inkorg/BRF-sida |
| Pågår | körning pågår | arbetskö, dokument OCR |
| Misslyckad | tekniskt fel | arbetskö "Misslyckades", kandidater "Import misslyckades" |
| Endast historisk | data finns men äldre än policyn | Datakomplettering |
| Avvisad | människa har avvisat | alla granskningsköer |

Regel: samma tillstånd har samma etikett överallt; enum-koder visas aldrig
som text i produktvyn (tekniska koder får finnas bakom "Teknisk information").

## 6. Terminologi (målbild)

| I dag | Föreslaget | Kommentar |
|---|---|---|
| BRF-kontroll / Deep Check | **BRF-kontroll** | "Deep Check" endast i kod/dokumentation |
| Dokumentfynd / Dokumentkandidat / Externa dokumentfynd | **Dokumentfynd** (kö) och **Externa dokumentfynd** (på BRF-sidan) | "kandidat" försvinner ur UI |
| Hitta webb & dokument | **Sökpipeline (avancerat)** | teknisk sida |
| Webbplatsgranskning / Externa källor | **Webbplatser – granskning** / **Externa källor – granskning** | två köer i dag; bör bli en (P1/M) |
| Promotion / Promotion-granskning | **Nya BRF – godkännande** | |
| BRF-kandidater | **Nya BRF – kandidater** | |
| Granska fynd | **TV & bredband – granskning** | |
| Kontaktuppgifter | **SCB-kontaktuppgifter** | skiljer från föreningens kontakt |
| Bulkkörning – dokument & källor | **Massdiscovery** | sidans egen rubrik |
| Enrichment-körning | **Berikningskörning** | |
| Källor & fynd / Avtal / Leverantörer / Rapporter (Snart) | borttagna ur menyn | återinförs när sidan finns |

## 7. Navigation (genomförd)

```
START     Översikt · Dashboard
BRF       BRF-register · BRF-kontroll · Hitta nya BRF:er · Nya BRF – kandidater ·
          Nya BRF – godkännande · BRF-täckning
ARBETE    Arbetskö · Dokumentfynd · Webbplatser – granskning · Externa källor – granskning ·
          Styrelse & kontakt – granskning · TV & bredband – granskning · Bolagsverket – avvikelser
DATA      Dokument · Datatäckning · SCB-kontaktuppgifter · Statistik
SYSTEM    Systemöversikt · Sökpipeline (avancerat) · Massdiscovery · Berikningskörning ·
          Inställningar · Utvecklingshistorik
```

Routerna är oförändrade. Nästa steg (P1/M): slå ihop Översikt/Dashboard och
Webbplatser/Externa källor, samt en hopfällbar sidomeny under 1024 px.

## 8. Arbetskö (målbild)

Arbetskön är redan den centrala cross-BRF-ytan för maskinella åtgärder och
har "Öppna för granskning" för manuella. Målbild: varje rad visar BRF, vad
(åtgärd), varför (anledning), källa (senaste körning/fynd), status/prioritet,
och två knappar: **Öppna BRF** (alltid) och **Öppna granskning** (när det finns
en granskningsvy). Granskningslänkar för årsredovisning går nu till BRF-sidans
sektion i stället för till den globala kön.

## 9. Fynd utanför UX (dokumenteras separat, ingen ändring i denna sprint)

- **Testfixturer i skarp data:** BRF-kandidater visar "Brf Independent",
  "Brf Concurrency" och kommunen "Testkommun-Preview-…" (kandidatrader från
  integrationstester), och Arjeplog/Askersund-poster från tidigare testkörningar
  syns i Översikt/Statistik/Arbetskö. Kräver en riktad, id-scopad städning i en
  egen sprint.
- **TV & bredband-kön listade alla fyndtyper** (3 022 → 1 426 efter typfilter i
  BRF-116; åtgärdat i backend med regressionstest eftersom det är
  scoping, inte semantik).
- **Dokumentdetaljens "Källa"-fält** visar kandidat- och audit-id:n i klartext.

## 10. Prioriterad åtgärdslista

| # | Problem | Exempel | Konsekvens | Förslag | Prio | Insats | Status |
|---|---|---|---|---|---|---|---|
| 1 | TV & bredband-kön visar alla fyndtyper | "Valdemar Lindekrantz Suppleant" som TV-fynd, 3 022 rader | Kön oanvändbar, förtroende | typfilter i backend | P0 | S | Klar |
| 2 | Kommuninventariets annonser som fynd för mål-BRF | Dalen visade 7 andra adresser | Fel data för fel förening | target-scoping | P0 | M | Klar (BRF-115A) |
| 3 | Menyn blandar nivåer, tekniska sidor och platshållare | "Källor & fynd (Snart)", "Enrichment-körning" mellan köer | Svårt att hitta arbetsytorna | ny gruppering START/BRF/ARBETE/DATA/SYSTEM | P1 | S | Klar |
| 4 | Enum-koder i produktvyn | `FIND_ANNUAL_REPORT/RUN_OCR…` i arbetsköns rubrik, `BJURFORS · BROKER`, `MEDIUM`, `BLOCKED_BY_ROBOTS` | Tekniskt intryck, otydligt | etiketter | P1 | XS–S | Klar (arbetskö, inkorg, BRF-kort, Deep Check-resultat) |
| 5 | Deep Check: ingen väg till BRF-sidan från toppen; råa metadata | "brfId: cmt…", "method: STATED_NAME_ONLY" | Kontextförlust, brus | header-länk + "Teknisk information" | P1 | S | Klar |
| 6 | BRF-sidan: separat kort för automatisk dokumentsökning | "Dokumentupptäckt (automatisk sökning)" | Dubbelinformation | rad i Dokument-kortet | P1 | XS | Klar |
| 7 | Granskningslänk för årsredovisning leder bort från BRF-sidan | Arbetskö → /documents/inbox | Onödigt sidbyte | länk till BRF-sidans sektion | P1 | XS | Klar |
| 8 | Översikt/Dashboard/Datatäckning/BRF-täckning visar samma KPI:er | "2 152 BRF", "334 med årsredovisning" fyra gånger | Otydligt var man ska titta | slå ihop Översikt+Dashboard; Datatäckning under BRF-täckning | P1 | M | Kommande sprint |
| 9 | Två webbplatsköer | Webbplatsgranskning vs Externa källor | Samma uppgift två ställen | en kö med flik | P1 | M | Kommande sprint |
| 10 | BRF-sidan: tomma kort och 5 200 px | Förvaltning –, Avtal 0, Årsredovisningsdata tom | Scroll, brus | kollapsa tomma sektioner, slå ihop styrelsekorten | P1 | M | Klar (BRF-116B) |
| 11 | Deep Check saknar slutsammanfattning för användaren | "Vad är nytt: 6 nya uppgifter" utan länkar | Vet inte nästa steg | sammanfattningskort överst efter COMPLETED | P1 | M | Klar (BRF-116C) |
| 12 | Sidomeny 256 px även på 390 px | mobil: innehållet 130 px brett | Oanvändbart på smal skärm | auto-ikonläge < 1024 px + hamburgare | P1 | M | Kommande sprint |
| 13 | Testfixturer synliga i skarp data | "Brf Independent", "Testkommun-Preview" | Förvirring, felaktig statistik | id-scopad städning + teststädningsregel | P1 | S | Separat beslut |
| 14 | Stegnamn/koder i Deep Check (COMPARISON, ANNUAL_REPORTS) | steglistan längst ned | Tekniskt | svenska etiketter | P2 | XS | Kommande |
| 15 | Dokumentdetalj visar kandidat-/audit-id | "kandidat cmtq854…" | Brus | bakom "Teknisk information" | P2 | XS | Kommande |
| 16 | Lika viktiga knappar bredvid varandra | inkorgsrad: Öppna original / Källsida / Hämta / Ladda upp / Avvisa / Importhistorik | Oklar primär handling | primär + sekundära | P2 | S | Kommande |
| 17 | Tabeller utan horisontell scroll-container på 1024 px | arbetskön klipper "Åtgärd"-kolumnen | Dolda knappar | `overflow-x-auto` per tabell | P2 | S | Kommande |
| 18 | Systemöversikt/utvecklingshistorik som onboarding | – | – | länk från Översikt "Så fungerar det" | P3 | XS | Idé |

## 11. Responsiv granskning (1920/1440/1280/1024/390)

- 1920/1440: bra; korten skalar, tabellerna ryms.
- 1280: bra; arbetsköns Åtgärd-kolumn börjar klippas.
- 1024: sidomenyn tar 256 px; arbetskö och inkorg klipper sista kolumnen
  (knappar delvis dolda); BRF-sidan fungerar (kort i två kolumner).
- 390: inte användbart - sidomenyn upptar 65 % av bredden och fälls inte ihop.
  Ingen mobil redesign krävs, men auto-ikonläge under 1024 px är P1.

## 12. Rekommenderade kommande sprintar

1. **BRF-116B – BRF-sidan som arbetsyta:** kollapsa tomma sektioner, slå ihop
   Grunduppgifter/Bolagsverket och de två styrelsekorten, CTA på
   Datakompletteringens chips, "Visa alla sektioner".
2. ~~**BRF-116C – Deep Check-sammanfattning**~~ – genomförd 2026-09-08 (se §4).
3. **BRF-116D – En webbplatskö + Översikt/Dashboard-sammanslagning.**
4. **BRF-116E – Responsiv sidomeny och tabell-scroll.**
5. **Datastädning (separat beslut):** testfixturer i BrfCandidate/Brf/Municipality.
