# BRF-Portalen — Historisk projektdokumentation

> Detta dokument skapades 2026-08-18 som en engångsinsats (se "UPPDRAG — Skapa
> historisk projektdokumentation för BRF-Portalen") för att rekonstruera och
> dokumentera projektets utveckling från projektstart fram till och med
> SPRINT BRF-016. Källor: `CLAUDE.md`, `docs/PROJECT_STATUS.md`,
> `docs/ARCHITECTURE.md`, Prisma-migrationshistorik (filnamn, tidsstämplar och
> SQL-kommentarer), kodkommentarer i `backend/src/` och `frontend/src/`, samt
> `package.json`. Där underlaget är starkt (formella sprintrapporter i
> `PROJECT_STATUS.md`/`ARCHITECTURE.md`) återges det i sammanfattad, omskriven
> form. Där underlaget är svagare (rekonstruerat enbart ur migrationer och
> kodkommentarer) anges detta EXPLICIT i respektive avsnitt — se särskilt
> "Kända historiska luckor" i slutet av dokumentet och de markerade
> osäkerheterna under sprintarna BRF-004D-B, BRF-005B–E och BRF-015.
>
> Efter detta datum uppdateras dokumentet löpande enligt den permanenta
> processen i `CLAUDE.md` ("Obligatorisk projektdokumentation") — en ny
> sektion läggs till för varje avslutad sprint eller större ändring, utan att
> äldre historik skrivs om.

---

## Innehållsförteckning

1. [Viktiga projektområden](#viktiga-projektområden)
   - [BRF-register](#brf-register)
   - [Bolagsverket](#bolagsverket)
   - [Dokumentarkiv](#dokumentarkiv)
   - [Document Discovery](#document-discovery)
   - [External Source Discovery](#external-source-discovery)
   - [Source Connectors](#source-connectors)
   - [Styrelse & kontakt](#styrelse--kontakt)
   - [TV, bredband & avtal](#tv-bredband--avtal)
   - [Dashboard](#dashboard)
   - [Provenance & Evidence](#provenance--evidence)
   - [Säkerhetsprinciper](#säkerhetsprinciper)
2. [Arkitekturöversikt](#arkitekturöversikt)
3. [Kronologisk sprinthistorik](#kronologisk-sprinthistorik)
4. [Aktuell status](#aktuell-status)
5. [Kända begränsningar och framtida arbete](#kända-begränsningar-och-framtida-arbete)

---

## Viktiga projektområden

### BRF-register

Grundregistret (`Brf`-modellen) skapades i **BRF-001** (schema) och fylldes med
riktig data i **BRF-002** via en idempotent Excel-importpipeline
(`backend/src/brf-import/`): 199/199 rader importerade utan fel eller
dubbletter, deduplicering på organisationsnummer (Luhn-validerat), ingen
fuzzy-namnmatchning. `ManagingAgent` normaliserades ur co-adress-fält (HSB 98,
Riksbyggen 45, SBC 1, plus fem övriga bolag). Registret exponeras via
`GET /brfs` (sök/filter/paginering) och `GET /brfs/:id`; frontend-vyn flyttades
i **BRF-005** från `/` till `/brfs` när `/` blev dashboard.

`correspondence*`-fälten representerar uttryckligen BRF:ens
**korrespondensadress** (ofta en förvaltares adress), inte fastighetens
geografiska adress — en medveten distinktion sedan BRF-002. Fältnivå-provenance
för registerdata från externa källor (i första hand Bolagsverket) hanteras av
`BrfFieldEvidence` (BRF-004D-B), skilt från grundimportens egen
`Brf.sourceReferenceId`.

### Bolagsverket

Integrationen byggdes i flera steg:

1. **BRF-004D** (2026-08-11) — förberedande arkitektur utan riktiga
   credentials: OAuth2-klient, hastighetsbegränsad HTTP-transport, defensiv
   mappning, en ren diff-funktion, en 10-BRF READ-ONLY-pilot (CLI). Ingen
   liveverifiering mot Bolagsverkets API.
2. **BRF-004D-B** (~2026-08-12) — liveverifiering mot Bolagsverkets riktiga
   testmiljö ("accept2"): bekräftade sökväg (`POST /organisationer`),
   fältschema och en tidigare `new URL(path, base)`-bugg. Se sprintavsnittet
   för detaljerad osäkerhetsmarkering.
3. **Grundfunktion för masskontroll** (2026-08-14, sprintetikett ej
   verifierad) — `BolagsverketCheckResult`/`BolagsverketBulkCheckRun`
   introducerades: en engångsjämförelse per BRF mot Bolagsverkets data.
4. **BRF-005B** (2026-08-16) — fältnivåmedvetna utfall
   (`BolagsverketCheckOutcome`: NO_DIFFERENCES/REMOTE_ONLY_ONLY/HAS_DIFFERENT/
   IDENTITY_CONFLICT/CHECK_ERROR, ersätter en grövre ursprunglig indelning).
5. **BRF-005C** (2026-08-17) — arkitekturskifte: **import** (hämta och
   spara en `BolagsverketOrganisation`-ögonblicksbild), **kontroll**
   (ren, nätverksfri diff mot den senast importerade snapshoten) och
   **apply** (explicit, fältvis, mänskligt godkänd kopiering till `Brf` +
   `BrfFieldEvidence`) blev tre helt separata begrepp. Masskontroll gör
   sedan dess **inga nätverksanrop alls**.
6. **BRF-005D** (2026-08-17) — granskningskön blev fältspecifik: en ensam
   namn- eller c/o-skillnad räknas inte längre som granskningsbehov (namn
   skiljer sig för i princip alla 199 BRF:er, vilket gjorde det ursprungliga,
   grövre utfallet meningslöst som prioriteringssignal); endast genuina
   adressavvikelser (gata/postnummer/postort) prioriteras.
7. **BRF-005E** (samma period som BRF-005D) — en ren, härledd förklaring
   (`addressDifferenceExplanation`) till VARFÖR en adress skiljer sig,
   beräknad vid läsning.

Endpoints (samlade, `backend/src/bolagsverket/`): `GET/POST /bolagsverket/*`
för bulk-import/bulk-check/status/review-queue, samt
`GET /brfs/:brfId/bolagsverket/compare`, `POST .../refresh`,
`POST .../apply`. Frontend: `/bolagsverket-review` (granskningskö) samt en
"Jämför med Bolagsverket"-knapp på BRF-detaljsidan.

**Grundprincip genomgående:** `BolagsverketOrganisation` är en extern,
separat ögonblicksbild — ALDRIG samma sak som `Brf`. Ingen automatisk synk
skriver någonsin till `Brf`; `apply` är den enda, explicita, fält-i-taget-vägen.

### Dokumentarkiv

Byggt i **BRF-003**. `StorageProvider`-abstraktion (interface +
`LocalFilesystemStorageProvider`, filer under
`backend/storage/brfs/<brfId>/documents/<documentId>/original.pdf`,
självgenererade lagringsnycklar). Uppladdning (`POST /brfs/:brfId/documents`)
med MIME/magic-bytes-validering, 50 MB-gräns, SHA-256-dubblettskydd.
Textextraktion sida-för-sida via `pdfjs-dist`, idempotent, `OCR_REQUIRED` för
textlösa PDF:er (aldrig en falsk "lyckad" extraktion). Fulltextsökning
(`GET /documents/search-text`) mot en genererad `tsvector`-kolumn
(`document_text.search_vector`, svensk konfiguration) + GIN-index, med
säkra `ts_headline`-utdrag. PDF strömmas via `GET /documents/:id/file`
(`StreamableFile`, inga absoluta filvägar exponerade).

### Document Discovery

Automatisk upptäckt av dokument på BRF:ers egna webbplatser, byggt i
**BRF-004**/**BRF-004B**. SSRF-säker hämtning (`SafeHttpClient`:
DNS-pinning, per-hopp-omvalidering av omdirigeringar, blockering av
privata/loopback/reserverade IP-intervall). Deterministisk, additiv
poängsättning (`candidate-scoring.ts`) — ingen AI/fuzzy-matchning ensam
avgör. `BrfWebsiteProvider` är den enda providern som faktiskt fungerar;
`HsbProvider`/`RiksbyggenProvider`/`SearchProvider` är medvetna stubbar (ingen
stabil, publik, autentiseringsfri metod hittades — se BRF-004B/BRF-004C-A).

Identitetsbedömning (BRF-004B): `computeIdentityConfidence()` ger
VERY_HIGH/HIGH/MEDIUM/LOW/CONFLICT deterministiskt utifrån strukturerad
evidens (`DocumentCandidateEvidence`) — org.nr i dokumentet ger starkast
signal; en organisationsnummerkonflikt ger alltid CONFLICT oavsett övriga
positiva signaler. `PdfIdentityInspector` läser de tre första sidorna av en
kandidat-PDF (skapar ALDRIG ett `Document`, sparar ALDRIG filen) för
maskinell identitetsverifiering innan mänsklig granskning.

Fynd landar som `DocumentCandidate` (staging, aldrig automatiskt ett
`Document`) i en central granskningskö `/documents/candidates`. Godkänd
import återanvänder BRF-003:s befintliga pipeline
(`DocumentsService.createDocumentFromBuffer()`), ingen dubblerad importväg.

**Pilotresultat, ärligt rapporterade:** BRF-004 nådde 3/10, BRF-004B 4/10
(mål var 7/10). En separat utvärderingssprint (BRF-004C-A) undersökte om en
betald sökmotor-API (Brave/Google/Bing/SerpApi) skulle höja träffsäkerheten —
svaret var villkorat GO men begränsat: kärnproblemet för de missade fallen är
inloggningsskyddade förvaltarportaler (HSB/Riksbyggen), inte sökbarhet, och
ingen sökmotor kan lösa det. `SearchProvider` byggdes ALDRIG i produktion —
förblev en rekommendation som väntar på ett budget-/leverantörsbeslut.

### External Source Discovery

Byggt i **BRF-015 DEL A/B** (2026-08-17) som en generalisering av samma
grundprincip som Document Discovery, men för ALLMÄNNA webbsidor (BRF:ens
egen webbplats, förvaltarsida, mäklarsida) istället för PDF-länkar.
`ExternalSourceCandidate` (motsvarar `DocumentCandidate`) → mänsklig
granskning → `ExternalSourceFinding` (STAGING-lager för extraherade fält,
skrivs om vid varje omcrawl — till skillnad från append-only evidence).

En delad HTML-parsningsprimitiv, `page-content-parser.ts`
(`parsePageContent()`), producerar både en flödestext (`pageText`, inkl.
nav/header/footer eftersom kontaktinfo ofta sitter i en footer — men INTE
`<script>`/`<style>`/`<noscript>`, se BRF-016) och strukturerade textblock
(`ContentBlock[]`, med nav/header/footer/skript borttaget) som återanvänds av
BÅDE den generiska extraktorn och källspecifika connectors. En generisk
fältextraktor (`generic-field-extractor.ts`) hittar e-post/telefon/
lägenhetsantal/byggår/renoveringsinfo/parkering/förvaltare/bredband-/TV-fält
med regelbaserade mönster, medvetet rensade från navigations-/cookie-brus
(BRF-015 DEL A, regressionstestat mot verkliga brusmönster piloten hittade).

### Source Connectors

Arkitektur introducerad i **BRF-015 DEL B**: en connector byter ENDAST ut
**HUR** en enskild källas sida tolkas (identitet + fältextraktion +
ev. dokumentlänkar) — resten av pipelinen (SafeFetch, robots.txt, mänsklig
granskning, provenance) är oförändrad och delad. Registreras i
`connector-registry.ts`; en matchande connector (baserat på domän) ersätter
den generiska extraktorn för den URL:en.

**Enda befintliga connector:** `allabrf-connector.ts` (allabrf.se) — hittar
strukturerad organisationsnummer-/lägenhetsantal-data i en känd
`<table>`-struktur, ger VERY_HIGH-identitet vid exakt org.nr-träff,
extraherar INTE förvaltare från sajtens egen "byt förvaltare"-reklamtext,
och länkar medvetet inga dokument (verifierat att sidorna inte hostar sådana).

**Benchmarkad men avvisad (NO-GO), BRF-016:** svenskbrf.se — strukturerat
org.nr-fält men ingen faktisk styrelsedata, opålitligt lägenhetsantal, inga
dokumentlänkar, och ett konkret falsk-positiv-fynd (en WordPress-
spårningsskripts Unix-tidsstämpel misstolkad som organisationsnummer av en
naiv textskanning — ledde till en fix i den DELADE parsern, se
[Säkerhetsprinciper](#säkerhetsprinciper)). Ingen connector byggd.
"Precision går före täckning."

### Styrelse & kontakt

Byggt i **BRF-015 DEL C**, väsentligt förbättrat i **BRF-016**.
`BoardMember` (namn, roll, e-post, telefon, verksamhetsår) och `BrfContact`
(BRF-gemensam kontaktinfo, INGEN specifik person) är AGGREGERADE,
granskningsbara vyer — skilt från `ExternalSourceFinding` (som är en
per-crawl ögonblicksbild). Samma (BRF, namn, roll) återobserverad uppdaterar
bara `lastObservedAt`; en NY person på samma roll skapar en NY rad, den gamla
skrivs aldrig över.

**Namnsplittring** (`board-contact-extractor.ts`): deterministisk,
regelbaserad (2–3 kapitaliserade "riktiga" ord + kända namnpartiklar
von/af/de/la/...), ingen AI. Flera personer i samma textblock kräver en
EXPLICIT avgränsare (komma/`och`/`&`/semikolon/radbrytning); utan avgränsare
förkastas hellre HELA fyndet än att gissa fel (fixar en konkret BRF-015-bugg
där t.ex. "Mona Skafsgaard, Jennie Andersson" slogs ihop till en person).

**Konfliktmodell** (`board-conflict.ts`, BRF-016): ett 30-dagars
recency-fönster avgör om 2+ samtidiga rader på samma (BRF, roll) är en
"aktiv konflikt" eller ett historiskt rollbyte. Gäller ENDAST enpersonsroller
(Ordförande/Vice ordförande/Kassör/Sekreterare) — Ledamot/Suppleant/
Revisor/Valberedning/Övrig är per definition flerpersonsroller.

**Granskningsflöde:** `/board-contacts/review` (sidoöverskridande, alla
BRF:er), verifiera/avvisa (6 fördefinierade anledningar,
`rejectionReason` skrivs aldrig över av senare crawl)/markera inaktuell.
BRF-detaljsidan visar "Aktuell styrelse" (senast observerad per
enpersonsroll, alla samtidiga för flerpersonsroller) och en kollapsad
historik.

### TV, bredband & avtal

Byggt i **BRF-006**. `Agreement` (kommersiellt/juridiskt hölje, äger INTE
`Supplier`) → `AgreementService` (tjänst + leverantör + egen giltighetsperiod
— leverantörshistorik utläses härifrån, inte från `Agreement`) → `PriceRecord`
(append-only, XOR-kopplad till antingen `Agreement` eller `AgreementService`).
Avtalsstatus (ACTIVE/UPCOMING/EXPIRED) beräknas deterministiskt från datum
vid VARJE läsning (`computeAgreementStatus()`) — lagras aldrig redundant;
`Agreement.status` används bara för den manuella overriden `TERMINATED`.
Prisberäkning (`computeDerivedPrices()`) är samma princip: en SOURCE-prisrad
(t.ex. `129 kr/lgh/mån`) räknas om till andra representationer vid läsning,
taggad `dataQuality: CALCULATED`, utan att skapa en egen lagrad rad.
`groupAgreement` är tri-state (null/true/false) — "okänt" är INTE samma sak
som "nej".

### Dashboard

Byggt i **BRF-005** (2026-08-11) som en ny startsida (`/`, registret flyttat
till `/brfs`). En enda `GET /dashboard/summary`-endpoint aggregerar allt
(inga N+1-frågor, `COUNT`/`groupBy` körda parallellt): datatäckning,
dokumentstatus, discovery-täckning, datakvalitet, kommun-/förvaltar-
fördelning, "Behöver din granskning" och senaste aktivitet — allt läst från
befintlig data. Utökad i **BRF-006** (`contractsExpiring`,
3/6/12/24-månadersfönster) och **BRF-016** (styrelse-/kontakt-KPI:er:
verifierad styrelse, verifierad kontakt-e-post, väntande granskning,
styrelsekonflikter).

### Provenance & Evidence

Ett genomgående, konsekvent mönster sedan BRF-001, förfinat sprint för
sprint:

| Begrepp | Modell(er) | Betydelse |
|---|---|---|
| **Källa** | `Source` + `SourceReference` | Var informationen kom ifrån (dokument/webbplats/manuell/Excel/AI/extern API), riktiga FK:er — ingen polymorf `entityType`/`entityId`-lösning. |
| **Kandidat** | `DocumentCandidate`, `ExternalSourceCandidate` | Ett OGRANSKAT förslag — aldrig automatiskt sanning. |
| **Fynd/observation** | `ExtractedFinding`, `ExternalSourceFinding`, `BoardMember`/`BrfContact` (innan granskning) | Extraherad data som väntar på eller nyligen fått mänsklig bedömning. |
| **Verifierad/godkänd data** | Huvudfälten på `Brf`/`Agreement`/`AgreementService` m.fl. | Det operativa, godkända värdet — ändras ALDRIG automatiskt av en ny, lägre kvalitetsklassad källa. |
| **Beräknad data** | `PriceCalculationBasis`, `computeDerivedPrices()`, `addressDifferenceExplanation()` | Härledd vid läsning (eller med explicit spårat sifferunderlag) — inte gissad. |
| **Mänskligt godkännande** | `reviewedAt`/`reviewedById`, `verificationStatus`, `rejectionReason` | Den enda vägen från kandidat/fynd till godkänd data (utom grundimport/manuell registrering). |

`DataQuality` (VERIFIED/CALCULATED/INFERRED/UNKNOWN) och `VerificationStatus`
(UNVERIFIED/VERIFIED/REJECTED/OUTDATED, BRF-015) är de två återkommande
kvalitetsdimensionerna. Fältnivå-evidens (`AgreementFieldEvidence`,
`AgreementServiceFieldEvidence`, `BrfFieldEvidence`) är append-only —
gamla rader skrivs aldrig över, kan markeras `retractedAt`.

### Säkerhetsprinciper

- **SSRF-skydd** (`SafeHttpClient`, BRF-004): DNS-pinning, per-hopp-
  omvalidering av omdirigeringar, blockering av privata/loopback/
  link-local/reserverade IP-intervall (IPv4+IPv6), schema-/storleks-/
  tids-/omdirigeringsgränser.
- **Ingen automatisk skrivning till operativ data**: crawlade/externa fynd
  (Document Discovery, External Source Discovery, Bolagsverket) skriver
  ALDRIG automatiskt till `Brf`/`Agreement`/`AgreementService`. Den enda
  vägen är en explicit, mänskligt utlöst `apply`-åtgärd (Bolagsverket,
  BRF-005C) eller manuell registrering.
- **Read-only discovery**: alla discovery-/crawl-flöden (dokument, externa
  källor, Bolagsverket-pilot) är läsoperationer mot externa system — ingen
  skriver till eller autentiserar mot en extern tjänst utöver att hämta data.
- **Mänskligt godkännande** som slutgiltig instans genomgående — se
  Provenance & Evidence ovan.
- **Ingen AI/fuzzy-matchning för identitet eller namnsplittring**:
  identitetsbedömning (BRF-004B) och namnsplittring (BRF-016) är
  deterministiska, regelbaserade funktioner. Ett osäkert/tvetydigt fall
  resulterar hellre i inget fynd än ett gissat.
- **Credentials**: Bolagsverket-integrationen (BRF-004D) vägrar köra utan
  fyra obligatoriska miljövariabler, utan att röra nätverket. Inga
  hemligheter i kod eller i denna dokumentation.
- **Delad parser-hygien** (BRF-016): den generiska HTML-textextraktionen
  (`pageText`) exkluderar `<script>`/`<style>`/`<noscript>`-innehåll sedan
  ett konkret falsk-positiv-fynd (ett spårningsskripts Unix-tidsstämpel
  misstolkad som ett organisationsnummer) — gäller alla källor via den
  generiska crawler-fallbacken, inte en enskild connector.

---

## Arkitekturöversikt

### Grundstack

```
Frontend (Next.js 16, App Router, TypeScript, Tailwind, port 3100)
        │  REST/JSON
        ▼
Backend (NestJS 11, port 4100)
        │  Services / moduler per domän
        ▼
PostgreSQL 16 via Prisma 7 (driver adapter @prisma/adapter-pg)
        │
        └─ pg_trgm (fuzzy-index) + tsvector/GIN (fulltextsökning)
```

Fristående Docker Compose-miljö (`brf-portalen`), helt portisolerad från
Stadsnätsportalen (3000/4000/5433) — se `docs/ARCHITECTURE.md` för fullständig
katalogstruktur och portlista.

### Pipeline: dokumentupptäckt (implementerad)

```
BRF.website
   │  BrfWebsiteProvider (SafeHttpClient, SSRF-skydd)
   ▼
DocumentCandidate (staging)
   │  candidate-scoring.ts (deterministisk poäng) +
   │  PdfIdentityInspector (org.nr/namn/typ/år i PDF:en)
   ▼
DocumentCandidateEvidence (identity-signaler)
   │  MÄNSKLIG GRANSKNING (/documents/candidates)
   ▼
Document → DocumentText (per sida) → ExtractedFinding (staging, kräver
                                       egen granskning innan Agreement-koppling)
```

### Pipeline: externa källor & styrelse/kontakt (implementerad)

```
BRF-webbplats / förvaltarsida / mäklarsida
   │  ExternalSourceDiscoveryRun (SafeHttpClient)
   ▼
ExternalSourceCandidate (staging)
   │  identity-evidens + MÄNSKLIG GRANSKNING
   ▼
APPROVED/CRAWLED
   │  page-content-parser.ts → generic-field-extractor.ts
   │  ELLER en registrerad SourceConnector (t.ex. allabrf-connector)
   ▼
ExternalSourceFinding (allmänna fält, skrivs om vid omcrawl)
BoardMember / BrfContact (styrelse/kontakt, BoardContactSearchRun,
                            AGGREGERAD historik, egen granskningsstatus)
   │  MÄNSKLIG GRANSKNING (/board-contacts/review)
   ▼
"Aktuell styrelse" / "Verifierad kontakt" på BRF-detaljsidan
   (INGEN automatisk skrivning till Brf.email/apartmentCount/managingAgentId)
```

### Pipeline: Bolagsverket (implementerad, delvis fortfarande i pilotläge)

```
Bolagsverkets "värdefulla datamängder"-API (OAuth2 client credentials)
   │  BolagsverketClientService (rate-limited, defensiv mappning)
   ▼
BolagsverketOrganisation (senaste importerade ögonblicksbild, EN per BRF)
   │  ren, nätverksfri diff mot Brf
   ▼
BolagsverketCheckResult (fältspecifikt utfall: NO_DIFFERENCES/
                          REMOTE_ONLY_ONLY/HAS_DIFFERENT/IDENTITY_CONFLICT/
                          CHECK_ERROR + adress-/namn-/c-o-klassificering)
   │  MÄNSKLIG GRANSKNING (/bolagsverket-review)
   ▼
Explicit apply (fält för fält) → Brf + BrfFieldEvidence
```

**Status:** arkitekturen är fullt byggd och testad mot en syntetisk/mockad
representation av Bolagsverkets svar; själva den LIVE anropskedjan mot
produktions-API:et väntar fortfarande på verifiering med riktiga
produktionscredentials utöver den engångs-testmiljöverifiering
(`BRF-004D-B`, "accept2") som redan gjorts. Se
[Kända begränsningar](#kända-begränsningar-och-framtida-arbete).

### Planerat, INTE implementerat

- **Avtalsradar** (proaktiv bevakning av avtal som löper ut, utöver
  dashboardens `contractsExpiring`-räknare) — nämnt i `CLAUDE.md` som en
  framtida funktion, ingen egen sprint hittills.
- **Prospekteringsanalys/-poäng** — nämnt i `CLAUDE.md §1` som ett
  långsiktigt syfte, ingen implementation.
- **AI-extraktion från dokumenttext** (t.ex. automatisk styrelseextraktion
  från årsredovisningar) — `BoardMember.documentId`/`BrfContact.documentId`
  är FÖRBEREDDA men ingen OCR/extraktionslogik är byggd (BRF-015-
  schemakommentar bekräftar detta explicit).
- **OCR-pipeline** för skannade dokument — `DocumentStatus.OCR_REQUIRED`
  finns och sätts korrekt, men ingen faktisk OCR körs.
- **`SearchProvider`** (betald sökmotor-API för dokumentupptäckt) —
  utvärderad (BRF-004C-A, villkorad GO) men aldrig byggd; väntar på ett
  budget-/leverantörsbeslut.
- **`HsbProvider`/`RiksbyggenProvider`** — medvetna stubbar, kräver antingen
  en inloggningsbaserad integration eller ett annat produktbeslut.
- **`BolagsverketDocumentListProvider`** — medveten stub (returnerar alltid
  `[]`); ekonomiska föreningar kan ännu inte lämna årsredovisningar digitalt
  till Bolagsverket (bekräftat i BRF-004D mot officiella källor).
- **Autentisering/inloggning** — `User`-modellen är en minimal
  referenstabell för `createdBy`/`reviewedBy`-fält; inget riktigt
  inloggningssystem är byggt i någon sprint.
- **Andra connectors än allabrf.se** — svenskbrf.se benchmarkad och avvisad
  (BRF-016); inga andra kandidatkällor benchmarkade ännu.

---

## Kronologisk sprinthistorik

> **Viktig läsanvisning:** sprintarna nedan listas i FAKTISK kronologisk
> ordning (efter datum), INTE efter sprintnummer. Detta spelar roll för ett
> avsnitt av historiken: BRF-005B–BRF-005E (Bolagsverket-masskontroll,
> förfinad) genomfördes 2026-08-14–17, dvs. EFTER BRF-006 (2026-08-11) och
> BRF-004D-B (~2026-08-12), trots sina lägre/tidigare-liknande
> sprintbeteckningar. Sprintnumreringen i detta projekt är alltså inte en
> pålitlig kronologisk indikator för hela projektets historia — den
> återspeglar snarare vilken "arbetstråd" (t.ex. "004-familjen" =
> dokumentupptäckt/Bolagsverket-förberedelse, "005-familjen" = dashboard +
> senare Bolagsverket-masskontroll) en sprint hör till.

### SPRINT BRF-001 — Grundarkitektur

**Datum:** 2026-08-08.

**Syfte:** etablera projektstruktur, grundläggande frontend/backend/databas
och det fullständiga Prisma-schemat för hela den ursprungligt beslutade
datamodellen (inte bara det som skulle användas omedelbart).

**Genomfört:** Next.js 16-frontend (port 3100) med en placeholder-sida och
en live health-check mot backend. NestJS 11-backend (port 4100), CORS öppet
mot frontend, `PrismaModule` (global) + `GET /health` som verifierar en
riktig databaskoppling (`SELECT 1`). Fristående Postgres 16-container
(`brf-portalen-db`, port 5434). Samtliga 17 ursprungliga tabeller + 13 enums
migrerade, inklusive handskrivna tillägg (XOR-CHECK på `price_record`,
`pg_trgm`, genererad `tsvector`-kolumn + GIN-index på `document_text`).
Utvecklingsscript (`scripts/start.ps1` m.fl.) med säkerhetskontroll som
verifierar en process kommandorad innan den stoppas.

**Backend:** `PrismaModule`, `HealthController`. Ingen affärslogik än.

**Frontend:** minimal placeholder-sida, `health-status.tsx` (klientkomponent
som pollar `/health`).

**Databas/schema:** grundschemat — `Brf`, `ManagingAgent`, `Supplier`,
`SupplierAlias`, `Agreement`, `AgreementFieldEvidence`, `AgreementService`,
`AgreementServiceFieldEvidence`, `PriceRecord`, `PriceCalculationBasis`,
`Document`, `DocumentText`, `ExtractedFinding`, `Source`, `SourceReference`,
`User`. Migration `20260808151735_init`.

**API:** endast `GET /health`.

**Arkitekturbeslut:** Prisma 7 kräver en driver adapter
(`@prisma/adapter-pg` + `pg`) — `datasource.url` stöds inte längre.
Prisma-generatorn kör `moduleFormat = "cjs"` för kompatibilitet med NestJS
CLI:s CommonJS-tsconfig. `prisma migrate dev` hängde sig i den
icke-interaktiva miljön — löst med `migrate dev --create-only` +
`migrate deploy`, ett mönster som återanvänds i alla senare sprintar.

**Säkerhet:** ingen extern datainsamling än. Utvecklingsscriptens
säkerhetskontroll (verifiera processens kommandorad innan stopp) är den
första instansen av "verifiera innan en potentiellt destruktiv åtgärd"-
principen som återkommer genom hela projektet.

**Tester och verifiering:** `prisma validate`/`format`/`generate` OK.
Migration verifierad direkt mot databasen (`\dt`, `\d`, `\dx`, `\di`).
`npm run build`/`lint`/`tsc --noEmit` rena på backend och frontend. 1
backend-test (grönt). Health-check verifierad manuellt i browser.

**Buggar och lärdomar:** en övergiven databasanslutning blockerade en
advisory lock under migrationen — terminerad manuellt (`pg_terminate_backend`,
ofarligt, tom utvecklingsdatabas). `prisma init` installerade oombedd
AI-agent-skill-scaffolding i `backend/` — borttaget.

**Kända begränsningar:** ingen data, ingen CRUD utöver `/health`, ingen
autentisering, ingen `StorageProvider`-implementation (endast schema).

**Resultat:** en fungerande, tom grundarkitektur redo för verklig data.

---

### SPRINT BRF-002 — BRF-register + Excel-import

**Datum:** 2026-08-09.

**Syfte:** importera det verkliga BRF-grundregistret och exponera det som ett
sökbart register i UI:t.

**Genomfört:** idempotent Excel-importpipeline (rena, testade
parserfunktioner: org.nr-normalisering + Luhn-validering, webbplats,
byggår/renoveringsår, `ManagingAgent`-normalisering från co-adress), en
orkestrerande service med dry-run/apply samt en CLI
(`npm run import:brf:dry-run`/`import:brf:apply`). Skarp körning: 199/199
rader CREATED, 0 fel, 0 dubbletter. BRF-register (`GET /brfs` med
sök/filter/paginering, `GET /brfs/:id`, `GET /brfs/municipalities`,
`GET /managing-agents`) och en första version av BRF-detaljsidan
(`/brf/[id]`).

**Backend:** `backend/src/brf-import/` (parsers + service + CLI),
`backend/src/brf/` (register-API).

**Frontend:** sidomeny, BRF-registervy med sök/filter/paginering,
BRF-detaljsida med sektionerna Grunduppgifter/Kontakt/Förvaltning/
TV & bredband (tomt läge)/Dokument (tomt läge).

**Databas/schema:** `Brf.registeredAt` tillagd; adressfält omdöpta till
`correspondence*`-prefix (tydliggör att det är korrespondensadress, inte
fastighetsadress); `Brf.sourceReferenceId` tillagd. Migration
`20260808204042_brf_register_adjustments` (handredigerad för att inte
droppa BRF-001:s sökindex).

**API:** `GET /brfs`, `GET /brfs/:id`, `GET /brfs/municipalities`,
`GET /managing-agents`.

**Arkitekturbeslut:** ingen fuzzy-namnmatchning vid import — dedup sker
strikt på organisationsnummer. Provenance: en `Source` (EXCEL_IMPORT) per
importkörning + en `SourceReference` per skapad BRF.

**Säkerhet:** importrapport (JSON-loggfil, gitignorad) + konsolsammanfattning
för spårbarhet av vad som importerades och varför rader flaggades.

**Tester och verifiering:** 38 Jest-tester (parsers, `ManagingAgent`-
normalisering, idempotens- och no-Supplier-integrationstester mot dev-DB).
Idempotens verifierad både manuellt (CLI kört två gånger — andra gången 0
CREATED, 199 MATCHED_EXISTING) och automatiserat.

**Buggar och lärdomar:** inga specifikt dokumenterade buggar denna sprint.

**Kända begränsningar:** 16 rader flaggade för granskning (bl.a. en
lägenhetsantal-outlier, flera fleråriga byggår, ~11 TYP=Övriga-rader utan
kopplad förvaltare). 43 BRF:er saknade fortfarande `ManagingAgent` efter
importen. Ingen riktig TV/bredbandsdata (inget i Excel-filen dög som källa).

**Resultat:** ett fullständigt, sökbart register med 199 verkliga BRF:er,
grunden för alla efterföljande sprintar.

---

### SPRINT BRF-003 — Dokumentarkiv och årsredovisningar

**Datum:** 2026-08-10.

**Syfte:** aktivera dokumentuppladdning, -lagring, textextraktion och
fulltextsökning — BRF-detaljsidans "Dokument"-sektion var fram tills nu
en tom platshållare.

**Genomfört:** `StorageProvider`-abstraktion (interface +
`LocalFilesystemStorageProvider`). Uppladdning med MIME/magic-bytes-
validering, 50 MB-gräns, SHA-256-dubblettskydd (blockerande per BRF,
icke-blockerande flaggning tvärs BRF:er). Sida-för-sida-textextraktion via
`pdfjs-dist` (idempotent, `OCR_REQUIRED` för textlösa PDF:er,
`EXTRACTION_FAILED` vid fel). Fulltextsökning mot redan förberedd
`search_vector`. PDF-streaming utan att exponera absoluta filvägar.
Central `/documents`-sida och `/documents/[id]`-detaljsida.

**Backend:** `backend/src/storage/`, `backend/src/documents/`
(`DocumentsService.createDocumentFromBuffer()` — återanvänd av senare
Document Discovery-sprintar).

**Frontend:** BRF-detaljsidans Dokument-sektion (riktig lista,
uppladdningsdialog), central `/documents`, `/documents/[id]`.

**Databas/schema:** `Document.sourceId` (egen namngiven relation
`DocumentProvenance`, skild från `Source.documentId`), `Document.pageCount`,
`DocumentStatus` utökad med `OCR_REQUIRED`/`EXTRACTION_FAILED`. Migration
`20260809114543_document_archive` (handredigerad).

**API:** `POST /brfs/:brfId/documents`, `GET/PATCH /documents/:id`,
`GET /documents`, `GET /documents/:id/file`, `GET /documents/search-text`,
`POST /documents/:id/reextract`.

**Arkitekturbeslut:** `pdfjs-dist` valdes över `pdf-parse` (mer aktivt
underhållet) och laddas via dynamisk `import()` (ren ESM-modul i en
CJS-backend). `Document.sourceId`/`Source.documentId` namngavs som två
separata, motsatt riktade relationer (varifrån filen kom vs. vilket
dokument en källa citerar) — ett mönster som håller genom hela projektet.

**Säkerhet:** ingen absolut filsökväg exponeras via API:et; PDF streamas via
`StreamableFile`.

**Tester och verifiering:** 27 nya backend-tester (13 unit, 6 integration,
13 e2e via supertest) — totalt 80 gröna backend-tester. Fullständig
browserverifiering: uppladdning → "Text extraherad"-status → PDF-visning →
sökträff med markerad text → omextrahering → dubblettblockering.

**Buggar och lärdomar:** `pdfjs-dist`s standard-font-URL kräver forward
slashes (Windows-specifikt testfel). `LocalFilesystemStorageProvider` hade
en Nest DI-bugg (optional konstruktorparameter utan `@Optional()`) som
kraschade hela DI-bootstrap — upptäckt av det nya e2e-testet.

**Kända begränsningar:** ingen OCR-pipeline (status förberedd, inte byggd).
Textextraktion körs synkront i uppladdningsrequesten — inget bakgrundsjobb.

**Resultat:** ett fungerande dokumentarkiv med sökbar text, grunden för
Document Discovery-sprintarna.

---

### SPRINT BRF-004 — Automatisk dokumentupptäckt (pilot)

**Datum:** 2026-08-10.

**Syfte:** automatiskt hitta årsredovisningar/andra dokument på BRF:ers
webbplatser, istället för att kräva manuell uppladdning för alla 199 BRF:er.

**Genomfört:** SSRF-säker hämtningsinfrastruktur
(`document-discovery/safe-fetch/`), deterministisk poängsättning
(`candidate-scoring.ts`), `BrfWebsiteProvider` (enda fungerande providern),
medvetna stubbar för `HsbProvider`/`RiksbyggenProvider`/`SearchProvider`.
Idempotent `DocumentDiscoveryService` (upsert per `(brfId, url)`), central
granskningskö `/documents/candidates`.

**Backend:** `backend/src/document-discovery/` (service, controller,
providers, safe-fetch).

**Frontend:** BRF-sidans "Sök dokument"-knapp, central
`/documents/candidates` (kondenserad, sorterbar, inline avvisnings-formulär
istället för `window.prompt()`).

**Databas/schema:** `DocumentCandidate`, `DiscoveryRun`, enums
`DocumentCandidateStatus`/`DiscoveryMethod`/`DiscoveryRunStatus`. Migration
`20260810071720_document_discovery`.

**API:** `POST /brfs/:brfId/document-discovery/runs`,
`GET .../runs/latest`, `GET .../candidates`, `GET /document-candidates`,
`POST /document-candidates/:id/approve`, `POST .../reject`.

**Arkitekturbeslut:** `SafeHttpClient` med DNS-pinning, per-hopp-
omvalidering, IP-range-blockering (privata/loopback/link-local/reserverade,
IPv4+IPv6) — se `docs/ARCHITECTURE.md` för fullständig hotmodell.
`approveAndImport()` återanvänder BRF-003:s `createDocumentFromBuffer()`,
duplicerar inte importpipelinen.

**Säkerhet:** `allowLoopbackForTests`-flaggan designades som ett SNÄVT
undantag (endast loopback-kategorin) snarare än en bred SSRF-avstängning.

**Tester och verifiering:** 76 nya backend-tester (ip-guard/url-guard: 48,
candidate-scoring: 8, safe-http-client: 12, integration: 8) — totalt 143
unit/integration + 13 e2e. **Pilot mot 10 riktiga BRF:er:** 10/10 utan fel,
4/10 med kandidater, 3/10 med korrekt identifierad årsredovisning, 1/10 med
säkert identifierad 2025-årsredovisning. 59 kandidater totalt, **0 med
organisationsnummer bekräftat på källsidan** (identitetsförtroendet vilade
då enbart på domän-tillit + BRF-namn i länktext).

**Buggar och lärdomar:** `MAX_LINKS_CONSIDERED_PER_PAGE` (60) klippte av
innan en relevant länk på en 103-länkars sida — höjt till 300 (0→22
kandidater för den BRF:en). `window.prompt()` blockerade automatiserad
browserverifiering — bytt till inline-formulär. Interna länkar jämfördes
mot fel värdnamn vid www-omdirigeringar. Parallella Jest-integrationstester
race:ade mot en delad dev-databas — löst med `--runInBand`.

**Kända begränsningar:** `HsbProvider`/`RiksbyggenProvider`/`SearchProvider`
medvetna stubbar. Ingen identitetsverifiering (kom i BRF-004B).

**Resultat:** en fungerande men begränsad (3/10) automatisk dokument-
upptäckt — grunden för BRF-004B:s precisionsförbättringar.

---

### SPRINT BRF-004B — Förbättrad discovery och identitetsverifiering

**Datum:** 2026-08-10 (samma dag som BRF-004).

**Syfte:** höja träffsäkerheten från BRF-004:s 3/10 utan att sänka
precisionen, med explicit instruktion att rapportera ärligt om målet
(helst 7/10) inte nås.

**Genomfört:** read-only-utredning av HSB/Riksbyggen (ingen stabil publik
metod hittad — förblir stubbar) och sökmotoralternativ (stopp enligt
sprintuppdrag, väntar på leverantörsbeslut). Utökad mönsterigenkänning för
årsredovisningstermer. `org-number-match.ts` (Luhn-validerad org.nr-sökning
i fri text). `PdfIdentityInspector` (läser de tre första PDF-sidorna,
skapar/sparar aldrig något). `computeIdentityConfidence()` (deterministiska
regler, en organisationsnummerkonflikt ger alltid CONFLICT). Ny sorterbar
"Identitet"-kolumn med expanderbar evidenslista i frontend; CONFLICT kräver
extra bekräftelse innan import.

**Backend:** `providers/identity.ts`, `providers/pdf-identity-inspector.ts`,
`providers/org-number-match.ts`.

**Frontend:** "Identitet"-kolumn + evidenslista i `/documents/candidates`.

**Databas/schema:** `IdentityEvidenceType`/`IdentityConfidence`-enums,
`DocumentCandidateEvidence`, `DocumentCandidate.identityConfidence`/
`.pdfInspectedAt`. Migration `20260810171513_identity_evidence`.

**API:** inga nya endpoints — befintliga kandidat-endpoints returnerar nu
identitetsdata.

**Arkitekturbeslut:** identitetsbedömning är helt deterministisk (ingen
AI/LLM) — ett mönster som återanvänds för namnsplittring i BRF-016.

**Säkerhet:** CONFLICT-spärren är en UI-bekräftelse, inte en hård
backend-spärr — mänskligt godkännande förblir den slutgiltiga instansen.

**Tester och verifiering:** 50 nya backend-tester — totalt 193
unit/integration + 13 e2e. **Pilot mot samma 10 BRF:er:** 4/10 korrekt
identifierade (upp från 3/10), 2/10 med 2025-årsredovisning (upp från
1/10), 74 kandidater (upp från 59), 12 med org.nr verifierat i dokumentet
(0 tidigare), **0 identitetskonflikter**. Mål (7/10) nåddes INTE —
rapporterat ärligt.

**Buggar och lärdomar:** en årtalsregex matchade en substräng i
datumintervall-filnamn (tolkade "220101" som år 2010) — fixad med
gränskontroll. Prisma `undefined` vs `null` i `update()` gjorde att ett
tidigare felaktigt gissat årtal aldrig kunde rättas. Samma `notes`-fält
delades mellan providerns poängmotivering och mänsklig avvisningsanledning
— en människas anledning kunde skrivas över vid nästa discovery-körning
(fixad: `notes` rörs inte efter att en kandidat lämnat `PENDING` — samma
grundprincip som BRF-016:s `rejectionReason` senare formaliserar för
styrelsedata). Postgres enum-sorteringsordning gav fel standardriktning i
frontend, upptäckt under browserverifiering.

**Kända begränsningar:** målet 7/10 nåddes inte — strukturellt (inloggnings-
skyddade förvaltarportaler), inte en brist i mönstermatchningen.
HSB/Riksbyggen kräver ett produktbeslut. `SearchProvider` väntar på
kostnads-/leverantörsbeslut.

**Resultat:** precisionen höjdes (0→12 verifierade org.nr, 0
identitetskonflikter) utan att sänka täckningen — en ärligt rapporterad,
delvis framgång.

---

### SPRINT BRF-004C-A — Utvärdering av extern dokumentsökning

**Datum:** 2026-08-10 (samma dag). **Utrednings-/benchmarksprint — ingen
kod i produktion.**

**Syfte:** avgöra om en betald sökmotor-API (Brave/Google/Bing/SerpApi/
Common Crawl) skulle höja BRF-004B:s träffsäkerhet tillräckligt för att
motivera att bygga en `SearchProvider`.

**Genomfört:** prisverifiering mot officiell dokumentation (2026-08-10),
kostnadsmodellering för flera skalningsscenarier, och en read-only
sökbenchmark mot de 6 BRF:er BRF-004B missade — verifierad mot den RIKTIGA
`PdfIdentityInspector`, utan att skapa någon kandidat/dokument.

**Resultat av benchmarken:** 1 ny korrekt rapport hittad (Antennen,
VERY_HIGH), 1 sannolikt rätt men omaskinverifierbar (skannad bild-PDF), 4
fortsatt inte funna. **Den viktigaste upptäckten:** 4 av 6 missade BRF:er är
inloggningsskyddade hos sin förvaltare (HSB/Riksbyggen-portaler) — ingen
sökmotor, oavsett kostnad, kan indexera sådant innehåll. Mäklarsajter
(bjurfors.se, svenskfast.se, bovision.se, fastighetsbyran.com) var det
starkaste generella mönstret, inte sökmotorer.

**Arkitekturbeslut:** ingen ändring behövs i säkerhetsmodellen om en
`SearchProvider` byggs — den skulle bara returnera en kandidat-URL via
samma `DiscoveryCandidateInput`-gränssnitt som `BrfWebsiteProvider` redan
använder.

**Säkerhet:** ingen betaltjänst testades utan konto/nyckel (uttryckligen
förbjudet i sprintuppdraget). Ingen ny kod i produktionsarkitekturen.

**Tester och verifiering:** benchmark-fynden kontrollerades mot den
faktiska produktionsmotorn (`PdfIdentityInspector`), inte bara mot
sökresultatens rubriker.

**Buggar och lärdomar:** inga kodbuggar (ingen produktionskod skrevs).

**Kända begränsningar:** Google Custom Search stängd för nya kunder;
Bing/Azure dyrast och mest komplext. Målet 7/10 nås INTE ens med extern
sökning enligt denna pilot.

**Resultat:** **Villkorad GO, snävt scope** för en framtida Brave-baserad
`SearchProvider` (förväntad förbättring ~5–6/10, inte 7–9/10) — men
`SearchProvider` byggdes ALDRIG i produktion under de sprintar som
dokumenterats hittills.

---

### SPRINT BRF-004D — Bolagsverket Provider, förberedande integration

**Datum:** 2026-08-11. **Förberedelsesprint — inga riktiga credentials,
ingen liveimport.**

**Syfte:** förbereda en Bolagsverket-integration så långt möjligt utan
riktiga API-credentials (kundanmälan inskickad men ej godkänd).

**Genomfört:** isolerad modul (`backend/src/bolagsverket/`) med tydlig
lagerseparation: konfiguration → OAuth2-autentisering (token-cache,
single-flight) → hastighetsbegränsad HTTP-transport → defensiv mappning
(kraschar aldrig på oväntat svar) → högnivå-klient → ren diff-funktion →
provenance-helper → en 10-BRF READ-ONLY pilot-CLI.

**Backend:** `backend/src/bolagsverket/{config,auth,http,mapping,
provenance,pilot}/`.

**Databas/schema:** `SourceType.EXTERNAL_API`, `DiscoveryMethod.BOLAGSVERKET`
tillagda. Migration `20260811072921_bolagsverket_prep`.

**API:** inga nya publika endpoints (endast en CLI-pilot).

**Arkitekturbeslut:** OAuth2 "client credentials"-flödet (RFC 6749 §4.4)
mot en WSO2-baserad portal, bekräftat via flera oberoende källor.
`BolagsverketDocumentListProvider` är en MEDVETEN STUB (returnerar alltid
`[]`) — ekonomiska föreningar kan ännu inte lämna årsredovisningar digitalt
till Bolagsverket (bekräftat mot officiella nyhetskällor).

**Säkerhet:** diff-funktionen är helt ren (inga sidoeffekter); pilot-CLI:t
anropar aldrig `update`/`create`/`delete` på `Brf` (verifierat både via
typkontrakt och genom faktisk körning).

**Tester och verifiering:** `tsc`/`eslint`/`npm test` (259/259 gröna, 58
nya) och `npm run build` rena. Pilot-CLI:t vägrade köra utan credentials
(exit-kod 1, noll nätverksanrop) — verifierat konkret. DB oförändrad efter
migrationen (199 BRF, 1 Document, 74 DocumentCandidate, 8 Source).

**Buggar och lärdomar:** bolagsverket.se blockerar automatiserad hämtning
med captcha; utvecklarportalen är JS-renderad och gick inte att läsa utan
inloggning — flera detaljer (exakt token-URL, scope, sökväg, JSON-schema,
rate limit) kunde alltså INTE bekräftas mot primärkällan i denna sprint.

**Kända begränsningar:** exakt sökväg (antagen
`/organisationer/{organisationNumber}`), scope-namn, JSON-fältnamn och rate
limit ej bekräftade mot Bolagsverkets riktiga API — se BRF-004D-B.

**Resultat:** en komplett, säker integrationsarkitektur redo att
verifieras mot en riktig testmiljö så snart credentials finns.

---

### SPRINT BRF-005 — Dashboard & datatäckning

**Datum:** 2026-08-11 (samma dag som BRF-004D, före BRF-006).

**Syfte:** ge portalen en riktig startsida — `/` var upptagen av
BRF-registret, inte en tom platshållare som ursprungligen antagits.

**Genomfört:** efter avstämning flyttades registret till `/brfs`; `/` blev
en ny aggregerad dashboard. En enda `GET /dashboard/summary`-endpoint
(`Promise.all` av parallella `COUNT`/`groupBy`-frågor, ingen N+1) täcker
KPI:er, datatäckning, dokument-/discovery-status, datakvalitet, kommun-/
förvaltarfördelning, en åtgärdslista ("Behöver din granskning") och senaste
aktivitet.

**Backend:** `backend/src/dashboard/` (module/controller/service).

**Frontend:** BRF-registret flyttat oförändrat (`page.tsx`→`brfs/page.tsx`,
endast funktionsnamn ändrat). Ny dashboard på `/`: KPI-kort, Tailwind-
baserade progressbars (inget nytt diagrambibliotek), "Behöver din
granskning", "Senaste dokument"/"Senaste aktivitet".

**Databas/schema:** inga schemaändringar — ren aggregering av befintlig
data.

**API:** `GET /dashboard/summary`. `ListDocumentsDto` fick ett nytt
`status`-filter för djuplänkning från dashboardens kort.

**Arkitekturbeslut:** ingen ny `AuditLog`-modell byggdes — befintliga
tidsstämplar (`uploadedAt`, `discoveredAt`, `reviewedAt`, `completedAt`)
räckte för "Senaste aktivitet". TV-/bredbands-/pris-/leverantörs-/
avtalsslut-KPI:er kopplades mot `Agreement`/`AgreementService`-relationerna
I FÖRVÄG, trots att ingen kod ännu skrev till dem (aktiverades passivt av
BRF-006, ingen egen ändring behövdes).

**Säkerhet:** ingen ny extern datainsamling denna sprint.

**Tester och verifiering:** dashboard-integrationstester mot dev-DB.
Browserverifiering av samtliga dashboardsektioner.

**Buggar och lärdomar:** inga specifikt dokumenterade buggar denna sprint
(se dock BRF-006 nedan för en relaterad dev-miljö-bugg som ytade när
dashboarden utökades).

**Kända begränsningar:** ingen ny `AuditLog` — "senaste aktivitet" är
begränsad till de händelsetyper som redan har en tidsstämpel.

**Resultat:** en informationstät, korrekt aggregerad startsida — grunden
alla senare KPI-tillägg (BRF-006, BRF-016) byggde vidare på.

---

### SPRINT BRF-006 — TV, bredband & avtal

**Datum:** 2026-08-11 (samma dag, efter BRF-005).

**Syfte:** aktivera de tidigare schema-bara modellerna `Agreement`/
`AgreementService`/`Supplier`/`PriceRecord`/`PriceCalculationBasis` — 0
rader kod använde dem innan denna sprint.

**Genomfört:** tre nya backend-moduler (`supplier`, `agreement`).
Deterministisk avtalsstatus (`computeAgreementStatus()`, beräknad vid
läsning). Deterministisk prisberäkning (`computeDerivedPrices()`, beräknad
vid läsning, ingen extra lagring). BRF-detaljsidans "TV & bredband"- och
"Avtal"-sektioner, ny `/agreements/[id]`-route.

**Backend:** `backend/src/supplier/`, `backend/src/agreement/`
(`AgreementsService` — namngiven med -s för att undvika kollision med
Prisma-modellen `AgreementService`).

**Frontend:** "TV & bredband"-kort, "Avtal"-tabell, `CreateAgreementDialog`
(medvetet UTAN leverantörsfält — se arkitekturbeslut), `AddServiceDialog`,
`/agreements/[id]`.

**Databas/schema:** `ServiceType.TELEPHONY`, `AgreementStatus.UNKNOWN`,
`Agreement.autoRenew`/`.renewalPeriodMonths`/`.comment`,
`AgreementFieldName.AUTO_RENEW`/`.RENEWAL_PERIOD_MONTHS`,
`AgreementFieldEvidence.valueBool`, `AgreementServiceFieldName.TV_BOX_COUNT`,
`AgreementService.tvBoxCount`. `AgreementService.groupAgreement` ändrad
till tri-state (`Boolean?`, ingen default). Migrationer
`20260811110226_agreement_tv_broadband` +
`20260811112546_agreement_service_group_agreement_tristate`.

**API:** `GET/POST /brfs/:brfId/agreements`, `GET/PATCH /agreements/:id`,
`POST /agreements/:id/terminate`, `POST /agreements/:id/services`,
`POST /agreements/:id/prices`, `PATCH /agreement-services/:id`,
`POST /agreement-services/:id/prices`.

**Arkitekturbeslut:** `Agreement` fick INGEN `supplierId` (CLAUDE.md §9:
Agreement äger inte Supplier) — `CreateAgreementDialog` öppnar istället
direkt `AddServiceDialog` efter skapande (en tvåstegs-wizard som upplevs
som ett enda flöde). Ingen DELETE-endpoint — `terminate` är den
icke-destruktiva vägen att avsluta ett avtal i förtid.

**Säkerhet:** samma provenance-mönster som övriga fält (Source +
SourceReference + fältnivå-evidens per ändrat fält).

**Tester och verifiering:** 38 nya tester (13 avtalsstatus, 7
prisberäkning, 4 Supplier, 13 Agreement-integration, 1 dashboard) — 297/297
gröna (upp från 259). 9 nya e2e-tester — 22/22 gröna. Fullständig
browserverifiering mot Brf Antennen (131 lgh) med tydligt märkt testdata,
efteråt raderad.

**Buggar och lärdomar:** den körande dev-backend-processen serverade en
GAMMAL byggd version efter flera snabba schemaändringar (`/` kraschade) —
löst genom att döda och starta om processen rent. Lärdom dokumenterad
explicit: om build/tsc/tester är gröna men browsern ändå visar gammalt
beteende, misstänk en fastnad watch-process innan koden (samma lärdom
tillämpades igen i BRF-016).

**Kända begränsningar:** avtalstabellens "PRIS"-kolumn visar avtalets EGET
pris, inte en aggregering av dess tjänster. Inga filter på `/brfs` för
avtalsrelaterade fält. Ingen DELETE-endpoint.

**Resultat:** TV-/bredbands-/avtalsfunktionalitet fullt implementerad och
kopplad till dashboardens redan förberedda KPI:er.

---

### SPRINT BRF-004D-B — Bolagsverket, liveverifiering mot testmiljö

**Datum:** ej explicit dokumenterat i prosaform; migrationen
`20260812134001_brf_bolagsverket_fields` (2026-08-12) lägger till de fält
denna sprint verifierar, vilket ger en stark indikation på tidpunkten.

> **Osäkerhetsmarkering:** denna sprint saknar en egen sektion i
> `PROJECT_STATUS.md`/`ARCHITECTURE.md`. Innehållet nedan är rekonstruerat
> uteslutande ur kodkommentarer (7+ filer refererar uttryckligen till
> "BRF-004D-B") och migrationens tidsstämpel. Exakt startdatum, testantal
> och fullständig buggista kunde INTE verifieras från befintligt underlag.

**Syfte (rekonstruerat):** verifiera BRF-004D:s förberedda
Bolagsverket-klient mot Bolagsverkets RIKTIGA testmiljö ("accept2") och
lösa de öppna frågorna BRF-004D lämnade (exakt sökväg, scope, JSON-schema,
rate limit).

**Genomfört (bekräftat via kodkommentarer):**
- Sökväg/metod bekräftad: `POST /organisationer`.
- JSON-svarsschema bekräftat mot ett verkligt, live-hämtat svar
  (`organisation-mapper.spec.ts` innehåller ett verkligt testfixtur-svar).
- En bugg hittades och fixades: `new URL(path, base)` tolkade sökvägen på
  ett sätt som INTE stämde mot Bolagsverkets faktiska bas-URL-struktur
  (exakt natur ej vidare specificerad i tillgängliga kommentarer).

**Databas/schema:** `Brf.organisationForm`/`.status`/`.businessDescription`
tillagda, `BrfFieldName`-enum + `BrfFieldEvidence`-modell (fältnivå-
provenance för Brf, analogt med `AgreementFieldName`). Migration
`20260812134001_brf_bolagsverket_fields`.

**Arkitekturbeslut:** `BrfFieldEvidence` begränsas medvetet till de fält en
extern registerkälla rimligen kan bekräfta (INTE t.ex. `apartmentCount`/
`buildYear`, som saknar Bolagsverket-motsvarighet).

**Tester och verifiering:** kunde inte verifieras exakt (inget dokumenterat
testantal för denna specifika sprint hittades).

**Buggar och lärdomar:** `new URL(path, base)`-buggen (se ovan) är den enda
specifikt dokumenterade lärdomen.

**Kända begränsningar:** exakt scope-namn och produktionsrate-limit
fortsatt obekräftade enligt tillgängliga källor vid denna sprints slut.

**Resultat:** Bolagsverket-klienten gick från "byggd men overifierad" till
"bekräftat fungerande mot en riktig testmiljö" — grunden för de följande
masskontroll-sprintarna (BRF-005B–E).

---

### Bolagsverket-masskontroll — grundfunktion (sprintetikett ej verifierad)

**Datum:** 2026-08-14 (migration `20260814135207_bolagsverket_bulk_check`).

> **Osäkerhetsmarkering:** denna migration/funktion har INGEN
> sprintbeteckning i sina kodkommentarer eller SQL-kommentarer (endast
> standardkommentaren om Prisma diff-motorns förslag att droppa sökindex).
> BRF-005B:s egna kommentarer beskriver sig själv som en "ren
> omdöpning/förfining" av utfallet DENNA migration introducerar, vilket
> bekräftar att detta steg måste ha kommit FÖRE BRF-005B — men exakt vilket
> sprintnamn (om något) detta steg själv bar kunde INTE verifieras.

**Syfte (rekonstruerat ur schemat):** göra det möjligt att kontrollera ALLA
199 BRF:er mot Bolagsverket i en enda körning, istället för en i taget.

**Genomfört (bekräftat via schema):** `BolagsverketCheckResult` (en rad per
BRF, skrivs om vid varje kontroll — en beräknad ögonblicksbild, inte en
historisk logg) och `BolagsverketBulkCheckRun` (en rad per klick på
"Kontrollera alla"). Ursprunglig utfalls-enum (senare omdöpt av BRF-005B):
`NO_DIFFERENCE`, `HAS_DIFFERENT`, `HAS_REMOTE_ONLY`, `HAS_LOCAL_ONLY_ONLY`,
`IDENTITY_CONFLICT`, `CHECK_FAILED`.

**Databas/schema:** `BolagsverketCheckOutcome`-enum (ursprunglig version),
`BolagsverketCheckResult`, `BolagsverketBulkCheckStatus`-enum,
`BolagsverketBulkCheckRun`. Migration `20260814135207_bolagsverket_bulk_check`.

**Tester och verifiering:** kunde inte verifieras (ingen prosarapport
hittad).

**Kända begränsningar:** ingen fältnivåuppdelning ännu (kom i BRF-005B).

**Resultat:** grundfunktionen för masskontroll infördes, med en efterhand
för grov klassificering som BRF-005B omedelbart förfinade.

---

### SPRINT BRF-005B — Bolagsverket masskontroll, fältnivåmedvetna utfall

**Datum:** 2026-08-16 (migration `20260816061535_bolagsverket_check_field_breakdown`).

> **Osäkerhetsmarkering:** ingen egen prosarapport hittad i
> `PROJECT_STATUS.md`/`ARCHITECTURE.md`. Innehållet nedan är rekonstruerat
> ur migrationens SQL-kommentar, schema.prisma-kommentarer och
> kodkommentarer i `bolagsverket/check/` och `bolagsverket/bulk-check/`
> (21 träffar i backend, 2 i frontend).

**Syfte (rekonstruerat):** ersätta den grova
NO_DIFFERENCE/HAS_DIFFERENT/HAS_REMOTE_ONLY/HAS_LOCAL_ONLY_ONLY-
klassificeringen med en fältnivåmedveten modell, som grund för en mer
användbar granskningskö.

**Genomfört (bekräftat via kod):** `derive-check-outcome.ts`
(`deriveCheckOutcome()`) — en ren funktion, aldrig `CHECK_ERROR` härifrån.
`BolagsverketCheckOutcome` döptes om (RENT en omdöpning/förfining, ingen
betydelseändring för befintliga värden): `NO_DIFFERENCE`+
`HAS_LOCAL_ONLY_ONLY` → `NO_DIFFERENCES`; `HAS_REMOTE_ONLY` →
`REMOTE_ONLY_ONLY`; `HAS_DIFFERENT`/`IDENTITY_CONFLICT` oförändrade;
`CHECK_FAILED` → `CHECK_ERROR`. Fem nya räknare på
`BolagsverketBulkCheckRun` (`noDifferencesCount`/`remoteOnlyOnlyCount`/
`hasDifferentCount`/`identityConflictCount`/`checkErrorCount`) och fem nya
räknare på `BolagsverketCheckResult`
(`sameCount`/`differentCount`/`remoteOnlyCount`/`localOnlyCount`/
`bothEmptyCount` + `differingFieldCount`).

**Backend:** `bolagsverket/check/derive-check-outcome.ts`,
`bolagsverket/bulk-check/bolagsverket-review-queue.service.ts` (första
versionen).

**Frontend:** `bolagsverket-review/page.tsx` fick fältspecifik
klassificering istället för det grova ursprungliga utfallet.

**Databas/schema:** `BolagsverketCheckOutcome`-värden omdöpta,
`BolagsverketCheckResult`/`BolagsverketBulkCheckRun` fick nya räknarfält.
Migration `20260816061535_bolagsverket_check_field_breakdown`.

**Arkitekturbeslut:** rader skapade FÖRE denna sprint har de nya
räknarfälten som 0 tills BRF:en kontrolleras på nytt — en medveten,
dokumenterad eftersläpning snarare än en bakåtgående migrering av gamla
rader.

**Tester och verifiering:** `derive-check-outcome.spec.ts` finns
(testfilens existens bekräftad; exakt testantal vid tidpunkten kunde inte
verifieras).

**Kända begränsningar:** granskningskön var vid denna tidpunkt fortfarande
grov (namn-skillnader, som existerar för i princip alla 199 BRF:er,
räknades in) — löst av BRF-005D.

**Resultat:** en fältnivåmedveten grund för Bolagsverket-jämförelser,
förutsättningen för BRF-005D:s smalare, mer användbara granskningskö.

---

### SPRINT BRF-005C — Bolagsverket: import, kontroll och apply som separata begrepp

**Datum:** 2026-08-17, tidig morgon (migration
`20260817042325_bolagsverket_organisation_snapshot`, 04:23).

> **Osäkerhetsmarkering:** ingen egen prosarapport hittad. Rekonstruerad ur
> 21 kodkommentarer (flest av alla "BRF-005X"-etiketter) samt migrationens
> SQL-kommentar. `apply`-funktionalitetens EXAKTA införandedatum är oklart
> — kommentarerna beskriver BRF-005C som den sprint där apply ändrades till
> att läsa från en snapshot istället för att göra ett live-anrop, vilket
> antyder att en TIDIGARE version av apply kan ha funnits före denna
> migration, men det kunde inte bekräftas.

**Syfte (rekonstruerat):** en genomgripande arkitekturomstrukturering —
tydliggöra att "hämta Bolagsverkets data" (import), "jämföra mot Brf"
(kontroll) och "skriva ett fält till Brf" (apply) är TRE äkta, separata
begrepp, inte varianter av samma operation.

**Genomfört (bekräftat via kod):** `BolagsverketOrganisation` (ny modell —
den senast importerade externa ögonblicksbilden, EN per BRF, skild från
`Brf`). `BolagsverketBulkImportRun` (masshämtning, separat från
masskontroll). Masskontroll (`compare()`) gör sedan denna sprint **INGA
nätverksanrop längre** — det är en ren, lokal diff mot den redan
importerade snapshoten. `apply` läser numera värdet från samma redan
importerade snapshot (inget eget live-anrop). `bolagsverket-client.token.ts`
bröts ut i en EGEN fil, medvetet, eftersom `BrfBolagsverketCompareService`
och import-tjänsten inte längre ska dela en och samma klienttjänst-instans
på samma sätt som tidigare.

**Backend:** `bolagsverket/snapshot/` (ny mapp:
`bolagsverket-organisation-import.service.ts`,
`bolagsverket-organisation-snapshot.mapper.ts`, `shared-address.ts`,
`snapshot-freshness.ts`), `bolagsverket/bulk-import/` (ny mapp, skild från
`bulk-check/`), omarbetad `bolagsverket/compare/`.

**Databas/schema:** `BolagsverketOrganisation`,
`BolagsverketBulkImportStatus`-enum, `BolagsverketBulkImportRun`. Migration
`20260817042325_bolagsverket_organisation_snapshot`.

**API:** `POST /bolagsverket/bulk-import`, `GET /bolagsverket/bulk-import/latest`
(nya, separata från `bulk-check`).

**Arkitekturbeslut:** tre distinkta tidsbegrepp dokumenterade explicit i
schemat: `BolagsverketOrganisation.fetchedAt` (senast HÄMTAD),
`BolagsverketCheckResult.lastSucceededAt` (senast LYCKADE JÄMFÖRELSE, nu
nätverksfri) och `BrfFieldEvidence.createdAt` (senaste EXPLICITA
KOPIERING). `BolagsverketOrganisation` är medvetet INTE append-only (en
rad per BRF, skrivs om vid ny import) — historik/spårbarhet bevaras ändå
via `Source`/`SourceReference` (append-only, oförändrat), som pekar på den
SENASTE hämtningens källpost.

**Säkerhet:** genom att göra `compare()` nätverksfri minskar antalet
faktiska externa anrop till Bolagsverkets API drastiskt — masskontroll av
199 BRF:er kräver inte längre 199 liveanrop.

**Tester och verifiering:** `bolagsverket-bulk-check.integration.spec.ts`
har en explicit kommentar om "TESTISOLERING (BRF-005C)" och att
`compare()` INTE gör nätverksanrop längre, verifierat i testet. Exakt
totalt testantal vid tidpunkten kunde inte verifieras.

**Kända begränsningar:** ingen uttryckligen dokumenterad för denna
specifika sprint.

**Resultat:** en betydligt billigare, snabbare och tydligare
Bolagsverket-arkitektur — masskontroll blev en gratis, lokal operation.

---

### SPRINT BRF-005D — Bolagsverket: fältspecifik granskningskö

**Datum:** 2026-08-17, senare samma dag (migration
`20260817065837_bolagsverket_semantic_review_categories`, 06:58).

> **Osäkerhetsmarkering:** ingen egen prosarapport hittad. Rekonstruerad ur
> 20 kodkommentarer samt migrationens SQL-kommentar.

**Syfte (rekonstruerat):** namn skiljer sig mellan `Brf` och Bolagsverkets
data för I PRINCIP ALLA 199 BRF:er (informella namn vs. juridiska namn) —
att låta detta driva "behöver granskning"-status gjorde granskningskön
värdelös som prioriteringsverktyg. Målet var en granskningskö som visar
GENUINT relevanta avvikelser.

**Genomfört (bekräftat via kod):** granskningskön (`needsReview`) betyder
numera INTE längre "har någon skillnad alls" — bara genuina
ADRESSAVVIKELSER (gata/postnummer/postort DIFFERENT) prioriteras högt.
Namn-ONLY-skillnader och rena REMOTE_ONLY-fält räknas INTE längre som ett
granskningsbehov. Sorteringsprioritet i kön uppdaterad därefter.

**Backend:** `bolagsverket-review-queue.service.ts` (omarbetad),
`derive-check-outcome.ts` (utökad).

**Databas/schema:** `BolagsverketCheckResult.nameDifferent`/
`.careOfDifferent`/`.addressDifferentCount`. `careOfDifferent` avser
ENDAST status DIFFERENT (båda sidor ifyllda) — REMOTE_ONLY/LOCAL_ONLY på
c/o räknas inte hit. Migration
`20260817065837_bolagsverket_semantic_review_categories`.

**Arkitekturbeslut:** en explicit, dokumenterad distinktion mellan "en
skillnad finns" (statistiskt sant för nästan alla BRF:er, ointressant) och
"en skillnad KRÄVER mänsklig uppmärksamhet" (adressavvikelser specifikt) —
samma typ av precisionsfokuserat beslut som återkommer i BRF-016:s
konfliktmodell (enpersons- vs. flerpersonsroller).

**Tester och verifiering:** `bolagsverket-bulk-check.integration.spec.ts`
innehåller ett test uttryckligen namngivet efter denna sprint
("granskningskön (BRF-005D) innehåller ENDAST adressavvikelsen...").
Exakt totalt testantal vid tidpunkten kunde inte verifieras.

**Kända begränsningar:** ingen uttryckligen dokumenterad för denna
specifika sprint.

**Resultat:** en granskningskö som faktiskt pekar ut relevanta avvikelser,
istället för att dränkas i namn-brus.

---

### SPRINT BRF-005E — Adressavvikelseförklaring

**Datum:** samma period som BRF-005D (2026-08-17) — inget eget,
identifierbart schematillägg hittades, så exakt inbördes ordning mot
BRF-005D/BRF-015 kunde INTE fastställas med säkerhet.

> **Osäkerhetsmarkering:** ingen egen prosarapport hittad. Rekonstruerad ur
> 9 kodkommentarer.

**Syfte (rekonstruerat):** en ADRESSAVVIKELSE (BRF-005D) säger ATT en
adress skiljer sig — denna sprint la till en läsbar förklaring till VARFÖR.

**Genomfört (bekräftat via kod):** `address-difference-explanation.ts`
(`addressDifferenceExplanation()`) — en REN, härledd funktion (ingen
lagring), beräknad VID LÄSNING i granskningskön. Normaliseringen är
medvetet SKILD från annan adressnormalisering i kodbasen (exakt varför
inte vidare specificerat i tillgängliga kommentarer).

**Backend:** `bolagsverket/diff/address-difference-explanation.ts`.

**Databas/schema:** inga nya fält — resultatet beräknas vid läsning, lagras
aldrig.

**API:** `GET /bolagsverket/review-queue`-svaret fick ett nytt
`addressDifferenceExplanation`-fält per rad (null om inga adress-
skillnader).

**Arkitekturbeslut:** ren, härledd presentation vid läsning — samma princip
som `computeAgreementStatus()` (BRF-006) och `hasConflict` (BRF-016).

**Tester och verifiering:** `address-difference-explanation.spec.ts`
finns; ett dedikerat testblock i
`brf-bolagsverket-compare.service.integration.spec.ts`
(`describe('addressDifferenceExplanation (BRF-005E)', ...)`). Exakt
testantal vid tidpunkten kunde inte verifieras.

**Kända begränsningar:** ingen uttryckligen dokumenterad.

**Resultat:** granskningskön blev inte bara "vad" utan även "varför" för
adressavvikelser.

---

### SPRINT BRF-015 — Externa källor: generisk extraktion, connectors, styrelse & kontakt

**Datum:** 2026-08-17 (migrationer `20260817091900_external_sources_discovery_crawl`
kl. 09:19 och `20260817165831_board_members_and_contacts` kl. 16:58 — samma
dag som BRF-005C/D/E, men senare).

> **Osäkerhetsmarkering:** ingen egen prosarapport hittad i
> `PROJECT_STATUS.md`/`ARCHITECTURE.md`, trots att detta är den enskilt
> mest kodkommenterade odokumenterade sprinten (20 träffar i backend, 1 i
> frontend, uppdelad i tre tydligt namngivna delar: DEL A/B/C). Innehållet
> nedan är rekonstruerat ur kodkommentarer, testfilnamn och schemat, samt
> (för sammanhanget kring den konkreta namnsplittringsbuggen) ur BRF-016:s
> egen sprintrapport som uttryckligen refererar tillbaka till "den
> ursprungliga BRF-015-buggen".

**Syfte (rekonstruerat):** generalisera Document Discoverys principer
(kandidat → identitetsevidens → mänsklig granskning) till ALLMÄNNA externa
webbsidor, och extrahera styrelse-/kontaktinformation som en ny, egen
datatyp.

**Genomfört, DEL A — delad, förbättrad generisk parsning (bekräftat via
kod):** `page-content-parser.ts` (`parsePageContent()`) — en delad HTML →
text/block-primitiv, återanvänd av både den generiska extraktorn och
kommande connectors. Tre extraktioner (RENOVATION_INFO/PARKING/
MANAGING_AGENT i `generic-field-extractor.ts`) fångade tidigare
navigations-/menytext ("Primär meny", cookie-banners) som brus —
regressionstestat mot de VERKLIGA brusmönster en pilot hittade.

**Genomfört, DEL B — connector-arkitektur (bekräftat via kod):**
`source-connector.interface.ts` — en connector byter ENDAST ut HUR en
enskild källas sida tolkas, resten av pipelinen är delad och oförändrad.
`connector-registry.ts`. Första och hittills enda connector:
`allabrf-connector.ts` (en `<table>`-struktur med
["Förening", namn]/["Organisationsnr", värde]/["Antal lägenheter", värde],
verifierad mot 5 riktiga allabrf.se-sidor). En allabrf.se-URL routas genom
den dedikerade connectorn istället för den generiska extraktorn.

**Genomfört, DEL C — styrelse & kontakt (bekräftat via kod och schema):**
`BoardMember`/`BrfContact`/`BoardContactSearchRun`-modellerna. "Sök
styrelse & kontakt" är en EGEN, separat sökåtgärd från "Sök efter nya
källor" — söker bara i redan APPROVED/CRAWLED
`ExternalSourceCandidate`-rader, gör ingen egen nyupptäckt av kandidat-URL:er.
En känd, kvarstående bugg vid denna sprints slut (fixad i BRF-016): flera
personer i samma textblock utan tydlig struktur kunde slås ihop till EN
person (exempel: Brf Jaktens valberedning, "Mona Skafsgaard, Jennie
Andersson" → en sammanslagen sträng).

**Backend:** `backend/src/external-sources/` (hela modulen:
`page-content-parser.ts`, `generic-field-extractor.ts`,
`board-contact-extractor.ts` (ursprunglig version),
`board-contact.service.ts`, `external-sources.service.ts`,
`connectors/allabrf-connector.ts`, `connectors/connector-registry.ts`,
`provenance/external-source-source.ts`).

**Frontend:** BRF-detaljsidans "Styrelse & kontakt"-sektion (ursprunglig
version, väsentligt utökad i BRF-016), "Sök styrelse & kontakt"-knapp.

**Databas/schema:** `ExternalSourceKind`/`ExternalSourceCandidateStatus`/
`ExternalSourceFieldName`-enums, `ExternalSourceCandidate`,
`ExternalSourceCandidateEvidence`, `ExternalSourceDiscoveryRun`,
`ExternalSourceFinding` (migration
`20260817091900_external_sources_discovery_crawl`); `BoardRole`-enum,
`BoardMember`, `BrfContact`, `BoardContactSearchRun` (migration
`20260817165831_board_members_and_contacts`).

**API (rekonstruerat via controllernamn):**
`POST/GET /brfs/:brfId/external-sources/*`,
`GET/POST/POST /external-source-candidates/:id/*`,
`POST /brfs/:brfId/board-contact/search`,
`GET /brfs/:brfId/board-contact/runs/latest`,
`GET /brfs/:brfId/board-contact`,
`POST /brfs/:brfId/board-contact/board-members`,
`POST /brfs/:brfId/board-contact/contacts`.

**Arkitekturbeslut:** `ExternalSourceFinding` är medvetet INTE append-only
(till skillnad från `BrfFieldEvidence`) — en omcrawl ERSÄTTER dess fynd,
eftersom det representerar "vad källan säger just nu", inte en historisk
sakuppgift; `Source`/`SourceReference` ger ändå full spårbarhet till exakt
vilken hämtning varje fynd kom från. `BoardMember`/`BrfContact` är däremot
en AGGREGERAD, historikbevarande vy (samma person+roll uppdaterar bara
`lastObservedAt`; en ny person skapar en ny rad) — en medveten, dokumenterad
skillnad mellan de två modelltyperna.

**Säkerhet:** samma grundprincip som Bolagsverket-integrationen: extern
information lagras som källa/kandidat/fynd och skriver ALDRIG automatiskt
till `Brf`.

**Tester och verifiering:** omfattande testfiler finns för samtliga tre
delar (`page-content-parser.spec.ts`, `generic-field-extractor.spec.ts`,
`board-contact-extractor.spec.ts`, `allabrf-connector.spec.ts`,
`external-sources.integration.spec.ts`, `external-source-identity.spec.ts`).
Exakt testantal och pilotresultat VID DENNA SPRINTS SLUT kunde INTE
verifieras från befintligt underlag — BRF-016:s rapport nämner "497/497
gröna" som utgångsläge för sin egen sprint, vilket indikerar det totala
antalet EFTER BRF-015, men inget separat, dokumenterat tal för BRF-015
specifikt hittades.

**Buggar och lärdomar:** namnsplittringsbuggen (se DEL C ovan) upptäcktes
men fixades INTE i denna sprint — den är den uttryckliga anledningen till
att BRF-016 beställdes.

**Kända begränsningar (vid sprintens slut, innan BRF-016):** namnsplittring
kunde slå ihop flera personer felaktigt. Ingen granskningskö fanns ännu för
styrelse-/kontaktfynd (BRF-016). Endast en connector (allabrf.se) fanns.

**Resultat:** en fungerande men känt buggig grund för extern källhantering
och styrelse-/kontaktdata — direkt förutsättningen för BRF-016.

---

### SPRINT BRF-016 — Styrelseprecision & granskningsflöde

**Datum:** 2026-08-18 (migration
`20260818044025_board_member_role_text_and_rejection_reason`).

**Syfte:** fixa BRF-015:s kända namnsplittringsbugg konservativt (ingen
AI/fuzzy-splittring) och bygga ett fullständigt granskningsflöde för
styrelse-/kontaktfynd, inklusive en deterministisk konfliktmodell.

**Genomfört:** en regelbaserad namnsplittringsalgoritm (2–3 "riktiga"
kapitaliserade ord + kända namnpartiklar, all-or-nothing-delning vid
explicit avgränsare). Rollnormalisering med bevarad originaltext
(`roleSourceText`). En deterministisk konfliktmodell
(`computeBoardMemberConflicts()`, 30-dagars recency-fönster +
enpersons-/flerpersonsrolldistinktion). En sidoöverskridande granskningskö
(`/board-contacts/review`) med verifiera/avvisa (6 fördefinierade
anledningar)/markera-inaktuell. Uppdaterad BRF-detaljsida ("Aktuell
styrelse"/kollapsad historik/separat kontaktinfo). Nya dashboard-KPI:er.
Ett fullständigt, read-only connector-benchmark av svenskbrf.se (NO-GO).
Regressionstest av allabrf.se-connectorn (oförändrat grön). En pilot mot
fyra riktiga BRF:er som avslöjade och ledde till fix av **tre verkliga,
tidigare okända buggar** (se nedan) utöver den ursprungligen planerade
namnsplittringsfixen.

**Backend:** `board-contact-extractor.ts` (omskriven), `board-conflict.ts`
(ny), `board-contact.service.ts` (utökad med granskningskö-logik och
avvisningsmotivering), `board-contact-review.controller.ts` (ny),
`page-content-parser.ts` (`ContentBlock.lines`/`.linkTexts` tillagda,
`pageText` exkluderar nu skript/stil), `dashboard.service.ts` (nya
KPI-frågor).

**Frontend:** `/board-contacts/review` (ny sida), `BoardContactCard.tsx`
(omskriven, inkl. en fix för att flerpersonsroller visar ALLA samtidiga
medlemmar som "aktuella", inte bara den senaste), `page.tsx`
(dashboard-KPI:er wired upp).

**Databas/schema:** `BoardMember.roleSourceText`, `BoardMember.rejectionReason`,
`BrfContact.rejectionReason`. Migration
`20260818044025_board_member_role_text_and_rejection_reason`.

**API:** `GET /board-contact-review` (ny, sidoöverskridande granskningskö).
`POST /board-members/:id/reject`/`POST /brf-contacts/:id/reject` fick ett
nytt `reason`-fält i request body.

**Arkitekturbeslut:** `SINGLE_OCCUPANCY_ROLES` (Ordförande/Vice ordförande/
Kassör/Sekreterare) som den enda rollgruppen konfliktmodellen jämför —
Ledamot/Suppleant/Revisor/Valberedning/Övrig är per definition
flerpersonsroller. Listan är medvetet dubblerad i backend
(`board-conflict.ts`) och frontend (`BoardContactCard.tsx`), med
kommentarer som pekar på varandra, eftersom frontend inte kan importera
backend-TypeScript direkt.

**Säkerhet:** den delade `pageText`-parsern (används av ALLA källors
generiska crawler-fallback, inte bara den benchmarkade kandidaten)
exkluderar nu `<script>`/`<style>`/`<noscript>`-innehåll, efter ett
konkret falsk-positiv-fynd under benchmarken (en spårningsskripts
Unix-tidsstämpel misstolkad som ett organisationsnummer).

**Tester och verifiering:** backend 541/541 gröna (upp från 497 vid
sprintstart) — 30+ nya/uppdaterade tester i namnsplittring, 13 i
konfliktmodellen, 4 nya integrationstester, 1 ny dashboard-integration.
`tsc`/lint/build rena på backend och frontend. 17-punkters
browserverifiering mot en körande dev-instans och riktig pilotdata.

**Buggar och lärdomar (upptäckta under piloten mot Breitenfeld/Jakten/
Linnégatan 41-45/Antennen, samtliga fixade och testtäckta samma sprint):**
1. namnsplittringen kraschade fortfarande på ett verkligt `<br>`+
   efterföljande-fält-mönster (t.ex. "Valberedning:<br>Namn<br>Namn<br>
   E-post: ...") — den giriga regexen svalde in nästa fälts etikett,
   vilket via all-or-nothing-regeln kasserade BÅDA giltiga namnen.
2. en kontaktformulär-modals rubrik ("Kontakta BRF Antennen") gav en falsk
   styrelseträff — löst med en hård spärr mot ordet "BRF" i namnkandidater.
3. "Aktuell styrelse" dolde legitima samtidiga Ledamöter/Suppleanter — en
   direkt bieffekt av att konfliktmodellen korrekt slutade flagga dem,
   vilket avslöjade att frontend förlitade sig på just den (nu korrigerade)
   flaggan för att avgöra om flera personer skulle visas.

Dessutom hittades en separat UX-bugg under browserverifiering (ej del av
piloten): granskningsköns fritextsökfält kunde tappa tecken vid snabb
inmatning (URL-driven controlled input utan lokalt state) — fixat med
lokalt bufferstate + debounce.

**Kända begränsningar:** Antennen saknar publikt tillgänglig styrelsedata i
de granskade källorna — ärligt rapporterat, inte gömt. Ingen ny connector
byggd (NO-GO för svenskbrf.se). `SINGLE_OCCUPANCY_ROLES`-listan är
dubblerad mellan backend/frontend.

**Resultat:** namnsplittringsbuggen fixad och regressionstestad mot
verklig data; ett fullständigt granskningsflöde byggt; tre ytterligare,
tidigare okända precisionsbuggar hittade och fixade genom en verklig
pilot — inte bara de buggar sprinten ursprungligen beställdes för att
fixa.

---

### 2026-08-18 — SPRINT BRF-017 — Massdiscovery

**Datum:** 2026-08-18 (migration `20260818103312_bulk_discovery_run`).

**Syfte:** en generisk massköringsfunktion för Document Discovery och
External Source Discovery (inkl. styrelse-/kontaktsökning) över flera
BRF:er samtidigt, styrd och övervakad från UI:t, som ersättning för att
manuellt trigga 199 enskilda körningar. Föreslogs som kandidat A (högst
rankad) i BRF-017-gapanalysen.

**Genomfört:** en ny bakgrundsorkestrator (`BulkDiscoveryService`) som
återanvänder de tre befintliga discovery-tjänsterna (`DocumentDiscoveryService`,
`ExternalSourcesService`, `BoardContactService`) helt oförändrade — ingen
ny discovery-logik uppfanns. Fire-and-forget-mönstret från
`BolagsverketBulkCheckService` (BRF-005C) återanvänt: `start()` skapar en
körningsrad synkront och returnerar direkt, medan `runInBackground()`
(aldrig `await`ad) gör själva arbetet. Fyra urvalslägen (Alla/Valda/Ej
tidigare kontrollerade/Äldre än X dagar), en förhandsgranskning med
verkliga databastal, kontrollerad global concurrency (default 3,
konfigurerbar) via en enkel N-arbetare-pool, samt EN dedikerad
per-värd-artighetsmekanism (`HostThrottle`) som reserverar en BRF-post
hostnamn (från `Brf.website` + redan godkända/crawlade externa
källdomäner) för hela BRF:ns bearbetningstid med konfigurerbart
minimiavstånd mellan påföljande innehavare av samma värd — ett medvetet
grovkornigt (BRF-item-nivå, inte per-HTTP-anrop) val för att undvika att
riva upp de tre oförändrade discovery-tjänsternas interna fetch-anrop.
Begränsad retry (max 3 försök) med 429/`Retry-After`-hantering (ny,
bakåtkompatibel `SafeFetchError.retryAfterMs`), fel isolerade per BRF-post
(ett misslyckande stoppar aldrig hela körningen), avbrytbar körning
(`cancelRequestedAt`, inga nya poster startar efter avbrott), samt
återupptagbarhet efter både manuellt avbrott och serveromstart (varje
`RUNNING`-post vid `OnModuleInit` betraktas per definition som föräldralös
och återställs till `PENDING`, körningen märks `PARTIAL` med en hänvisning
till `/resume` — INTE auto-återupptagen). `type: EXTERNAL_SOURCES`/`BOTH`
kedjar alltid vidare till `boardContact.runSearch()` för samma BRF, eftersom
styrelse-/kontaktsökning bara kan hitta data i redan godkända/crawlade
externa källor.

**Backend:** `backend/src/bulk-discovery/` (ny modul) —
`bulk-discovery.service.ts` (orkestrator), `bulk-discovery.controller.ts`,
`bulk-discovery.module.ts`, samt fyra fristående, fullt enhetstestade
rena funktioner/klasser utan NestJS-DI: `concurrency-pool.ts`
(`runWithConcurrency`), `host-throttle.ts` (`HostThrottle`,
`relevantHostnames`), `retry-policy.ts` (`decideRetry`/`withRetry`),
`error-classifier.ts` (`classifyItemError` — mappar tekniska fel till
säkra, svenska, icke-stacktrace-texter för UI:t). `safe-http-client.ts`
utökad med `SafeFetchError.retryAfterMs` och en ny exporterad
`parseRetryAfterMs()`. `dashboard.service.ts` utökad med en
`bulkDiscovery.latestRun`-sektion.

**Frontend:** ny sida `/discovery/bulk` (`BulkDiscoveryPageInner` +
`RunDetailView`, wrappad i `<Suspense>`) — startformulär (typ/omfattning/
concurrency/BRF-väljare med sök-och-chip för `SELECTED`-läget),
förhandsgranskningsruta med exakta databastal, körningshistorik (klickbar,
öppnar en tidigare körning igen), samt en detaljvy med statusmärke,
avbryt-/återuppta-knappar, CSS-baserad progressbar (ingen chartbibliotek),
sex statistikkort, en kondenserad per-BRF-tabell (BRF/Dokument/Källor/
Styrelse-kontakt/Status/Tid/Fel) i samma kompakta, hover-/trunkerings-/
tooltip-mönster som övriga granskningsköer, och deep-länkar till
dokumentkandidater/externa källor/styrelse-kontaktgranskning. Sidan
pollar körningsstatus var 2–3:e sekund och slutar polla när körningen är
klar. `Sidebar.tsx` fick en ny länk "Massdiscovery". `page.tsx`
(dashboard) fick en kompakt statusrad för senaste massdiscovery-körning.

**Databas/schema:** fyra nya enums (`BulkDiscoveryType`,
`BulkDiscoverySelectionMode`, `BulkDiscoveryRunStatus`,
`BulkDiscoveryItemStatus`) och två nya modeller (`BulkDiscoveryRun`,
`BulkDiscoveryRunItem`, med `@@unique([runId, brfId])` och atomiska
increment/decrement-räknare för race-säker parallell uppdatering).
Migration `20260818103312_bulk_discovery_run`.

**API:** `POST /discovery/bulk/preview`, `POST /discovery/bulk`,
`GET /discovery/bulk`, `GET /discovery/bulk/:id`,
`POST /discovery/bulk/:id/resume`, `POST /discovery/bulk/:id/cancel`.

**Arkitekturbeslut:** ingen mass-godkännande byggd — massdiscovery är
mass-INSAMLING, inte mass-GODKÄNNANDE; alla nya fynd landar i samma,
oförändrade granskningsköer som tidigare (§20 i sprintuppdraget).
Per-värd-artighet implementerad på BRF-post-nivå snarare än per-HTTP-
anrop, ett medvetet, dokumenterat avsteg från maximal precision till
förmån för att inte röra vid tre redan produktionstestade tjänster.
Serveromstart hanteras med en enkel databas-heuristik (ingen
distribuerad låsning, inget jobbkösystem) enligt sprintuppdragets
uttryckliga "behöver inte vara en distribuerad jobbkö"-riktlinje.

**Säkerhet:** `SafeFetch`/SSRF-skyddet återanvänt helt oförändrat (inget
kringgicks). Global concurrency-gräns (default 3, max 10 via DTO-
validering). Per-värd-spärr verifierad i piloten mot en verkligt delad
domän (`www.allabrf.se`, 2 av 18 BRF:er) utan problem. Begränsad retry
(max 3, ingen oändlig retry) med respekt för `Retry-After`.

**Pilot:** 18 noggrant utvalda, verkliga BRF:er (kriterier: egen
webbplats, HSB, Riksbyggen, ingen webbplats, tidigare körd, aldrig körd,
delad extern domän), typ=BOTH, urval=Valda, concurrency=3, körning
`cmsylj0r10000h4oh2kq3dqgd` startad 2026-08-18 11:45:24 (UTC). Resultat:
18/18 behandlade, 16 Klara, 0 Misslyckade, 2 Hoppade över (`Ingen
webbplats registrerad` — Sybågen i Lunden, Antennen), total körtid 89
sekunder (concurrency 3), snittid per BRF ca 13,1 s (summa 210 s
processortid / 16). Körningens egna räknare visade 118
"dokumentkandidater funna" och 16 "externa källor funna" — dessa är
FYND-tal (inkluderar redan kända, tidigare upptäckta kandidater som
bekräftades igen), inte nya databasrader. En efterföljande, exakt
before/after-kontroll mot databasen visade att endast **5 nya**
DocumentCandidate-rader (samtliga för "Riksbyggen Brf Göteborghus 20",
den enda av de 18 BRF:erna utan tidigare `DiscoveryRun`) och **13 nya**
ExternalSourceCandidate-rader faktiskt skapades — resten var redan
existerande PENDING-kandidater som korrekt INTE dubblerades. Detta
bekräftar idempotensprincipen (CLAUDE.md §15) empiriskt, inte bara via
enhetstest. 0 nya BoardMember-rader skapades; samtliga 16
`BoardContactSearchRun` slutförda och befintliga styrelsemedlemmars
`lastObservedAt` uppdaterades korrekt (t.ex. Brf Jaktens styrelse) — ett
tecken på fungerande re-observation, inte en bugg. Inga HTTP-fel, inga
429-svar, inga SafeFetch-blockeringar och ingen värd mottog fler än 2
samtidiga BRF-relaterade förfrågningar under piloten.

**Granskningsvolym skapad av piloten:** 18 BRF → 5 nya
dokumentkandidater → 13 nya externa källkandidater → 0 nya styrelse-/
kontaktfynd (samtliga fynd var re-bekräftelser av redan kända
styrelsemedlemmar). Ett litet, hanterbart tillskott till de befintliga
granskningsköerna; ingen UX-skalningsproblematik observerades vid denna
volym.

**Datapåverkan:** inga kanoniska BRF-fält ändrades. Verifierat: 0
`brf`-rader hade `updated_at` inom körfönstret, 0 nya rader i
`brf_field_evidence`, `managing_agent`-tabellen opåverkad, totalt
BRF-antal oförändrat (199 före och efter, inga nya BRF:er skapade).

**Tester och verifiering:** 11 nya integrationstester för
`BulkDiscoveryService` (mot den riktiga dev-databasen, med
`FakeSafeHttpClient`/`FakeDiscoveryProvider`-dubletter, aldrig riktig
nätverkstrafik) — täcker ingen-webbplats-skip, kandidatfynd, idempotens
(en manuellt avvisad kandidat bevaras), `NEVER_RUN`, avbrytning,
återupptagning, serveromstartsåterhämtning och felisolering. 5 nya
tester i `concurrency-pool.spec.ts`, 11 i `host-throttle.spec.ts`, 10 i
`retry-policy.spec.ts`, 12 i `error-classifier.spec.ts`, 3+7 nya i
`safe-http-client.spec.ts` (429/`Retry-After`-parsning), 1 ny
dashboard-integrationstest. Backend-regression: **601/601 gröna** (upp
från BRF-016:s baslinje på 541/541). `tsc --noEmit`/lint/build rena
på backend och frontend. Browserverifiering: sidnavigering, typval,
omfattningsval, förhandsgranskning, pilotstart, live-progress (polling
1/18→18/18), item-status, fel-/skip-visning (icke-stacktrace-text),
resultatlänkar (verifierade fungera och leda till korrekt förfiltrerad
`/documents/candidates?status=PENDING`), körningshistorik (visar och kan
återöppna piloten), inga konsolfel. Avbryt-/återuppta-knapparna kunde
inte klick-verifieras live i webbläsaren eftersom piloten hann bli
`COMPLETED` innan detta testades manuellt — täcks i stället av
integrationstesterna ovan; detta rapporteras ärligt som en gräns för
browserverifieringen, inte som en dold brist.

**Kända begränsningar:** per-värd-artighet är grovkornig
(BRF-post-nivå), inte per-HTTP-anrop — dokumenterat medvetet avsteg.
Ingen generell bulk-godkänn-funktion byggd (uttryckligen utanför scope).
Avbryt-/återuppta-knapparna saknar en live browserverifiering denna
sprint (se ovan). Full körning över samtliga 199 BRF:er har INTE körts —
kräver separat, uttryckligt godkännande (se slutrapport).

**Resultat:** en fungerande, testad och pilotverifierad
massdiscovery-funktion. GO/NO-GO för en fullständig 199-BRF-körning
rapporteras separat till användaren — sprinten startade INTE den
fullständiga körningen.

---

### 2026-08-18 — ÄNDRING — Full massdiscovery-körning över samtliga 199 BRF

Efter GO-rekommendationen i BRF-017:s slutrapport gav användaren uttryckligt
godkännande att köra massdiscovery över samtliga 199 BRF:er, med samma
konservativa inställningar som piloten (typ=BOTH, urval=Alla, concurrency=3).

**Körning:** `cmsyohaw900j9h4ohp4py26r0`, startad 2026-08-18 13:08:03 UTC.
**199/199 behandlade — 74 Klara, 0 Misslyckade, 125 Hoppade över** ("Ingen
webbplats registrerad"). 0 HTTP-fel av något slag (inga 403/429/timeout/
DNS/SafeFetch-blockeringar) på någon av de 74 behandlade BRF:erna.

**Avbrott och återhämtning (validerar §16-17 i skarpt läge):** kort efter
start (efter 35 behandlade poster) blev backend-processen oåtkomlig i
cirka 94 minuter. Windows händelseloggar visade inga krasch- eller
OOM-händelser och minnet var oansträngt — den mest sannolika förklaringen
är ett miljöavbrott (t.ex. att värddatorn gick till vila) snarare än ett
fel i BRF-017:s kod, vilket också stöds av att 0 poster misslyckades i
någondera fasen och att återupptagningen gick helt utan nya problem.
Vid omstart triggade `OnModuleInit` korrekt: körningen märktes `PARTIAL`,
övergivna poster återställdes till `PENDING`, och den återupptogs
kontrollerat via `POST /discovery/bulk/:id/resume` — exakt enligt design.
Faktisk aktiv bearbetningstid var cirka 220 sekunder (~3,7 minuter;
27,5 s före avbrottet + 193 s efter återupptagning), vilket särskiljs
tydligt från det totala tidsspannet (98,3 minuter) som domineras av
den orelaterade driftstoppstiden.

**Fynd vs. faktiskt nya rader (idempotens bekräftad igen, i större
skala):** körningens egna räknare rapporterade 448 "dokumentkandidater
funna" och 74 "externa källor funna" (inkluderar re-bekräftelser av
redan kända kandidater). En exakt before/after-databaskontroll visade
**330 faktiskt nya** DocumentCandidate-rader (23 av 74 behandlade BRF:er
fick minst en ny rad) och **57 faktiskt nya** ExternalSourceCandidate-
rader (57 av 74 BRF:er). **0 nya** BoardMember- och BrfContact-rader —
förväntat, eftersom styrelse-/kontaktsökning bara kan använda redan
GODKÄNDA externa källor, och de flesta nyupptäckta källorna denna
körning väntar fortfarande på granskning.

**Datatäckning (ny, verifierad kunskap):** endast **74 av 199 BRF:er
(37 %)** har en registrerad webbplats i `Brf.website` — resten (125,
63 %) hoppades korrekt och säkert över. Detta är en verklig,
databaskontrollerad täckningssiffra, inte en uppskattning.

**Per-värd-artighet i skala:** `www.hsb.se` delades av 12 BRF:er (samtliga
har `Brf.website` satt till en undersida på hsb.se) — samtliga
bearbetades utan ett enda fel, med synligt förskjutna/köade
bearbetningsfönster som bekräftar att `HostThrottle` fungerar korrekt
även vid betydligt större domändelning än piloten (som bara hade 2
BRF:er på en delad domän).

**Dataintegritet:** identisk MD5-hash av samtliga BRF:ers
`email`/`apartmentCount`/`managingAgentId` före och efter körningen —
**inga kanoniska fält ändrades**. BRF-antalet oförändrat (199).
`document`-tabellen oförändrad (3, ingen auto-import).
`managing_agent`-tabellen oförändrad (8).

**Granskningsgap upptäckt (dokumenteras som input till BRF-018, INTE
fixat denna körning):** det finns ingen sidoöverskridande granskningskö
för `ExternalSourceCandidate` — endast en per-BRF-vy
(`ExternalSourcesCard.tsx` på BRF-detaljsidan). Med 57 nya kandidater
spridda över 57 olika BRF:er måste en granskare öppna upp till 57
enskilda BRF-sidor för att hantera dem, till skillnad från dokument-
och styrelse-/kontaktkandidater som redan har sidoöverskridande köer.
Dokumentkandidatkön (`/documents/candidates`) hanterade själva volymen
(444 rader, upp från 118) utan tekniska problem tack vare befintlig
paginering (18 sidor), men 18 sidor "Godkänn/Avvisa en i taget" är en
reell, nu bekräftad (inte bara hypotetisk) operativ flaskhals.

**Granskningsköernas storlek:**

| Kö | Före | Efter | Nya |
|---|---|---|---|
| Dokumentkandidater (PENDING) | 114 | 444 | +330 |
| Externa källkandidater (PENDING) | 14 | 71 | +57 |
| Styrelsemedlemmar (UNVERIFIED) | 15 | 15 | 0 |
| BRF-kontakter (UNVERIFIED) | 6 | 6 | 0 |

**Ingen ny funktionalitet implementerades under denna körning** — inga
blockerande buggar i BRF-017-koden upptäcktes. Det enda avbrottet var
miljörelaterat och hanterades helt av redan befintlig, testad
återhämtningslogik.

**Resultat:** en verklig, framgångsrik full körning över samtliga 199
BRF:er, med bekräftad dataintegritet, bekräftad idempotens i skala,
bekräftad per-värd-artighet i skala, och en tydligt identifierad
(men medvetet ej byggd) lucka i granskningsverktygen för externa källor.

---

### 2026-08-19 — SPRINT BRF-018 — Central granskningskö för ExternalSourceCandidate

**Syfte:** lösa det konkreta granskningsgap som den fulla
massdiscovery-körningen avslöjade — `ExternalSourceCandidate` kunde bara
granskas per BRF (`ExternalSourcesCard.tsx`), vilket med 57+ nya
kandidater krävde att öppna lika många enskilda BRF-sidor.

**Utgångsläge (verifierat mot databasen innan implementation):** 71
PENDING-kandidater, 7 CRAWLED, 0 APPROVED/REJECTED.

**Genomfört:** en ny central, sidoöverskridande granskningssida
(`/external-sources/review`), som exakt speglar de redan etablerade
mönstren från `/documents/candidates` (databas-paginering/filter/sortering)
och `/board-contacts/review` (fullt URL-driven state via
`useSearchParams`/`router.push`, deep-linkbar, korrekt browser-historik).
**Ingen ny beslutsmodell byggdes** — godkänn/avvisa återanvänder exakt de
befintliga, oförändrade endpointerna
(`POST /external-source-candidates/:id/approve|reject`), samma
`approveAndCrawl()`/`reject()`-logik som `ExternalSourcesCard.tsx` redan
använde. Ett CONFLICT-godkännande kräver nu en extra bekräftelse (samma
princip som `DocumentCandidate`) — detta fanns INTE tidigare i
`ExternalSourcesCard.tsx`, så samma skydd lades till där också för
konsekvens.

**Backend:** `backend/src/external-sources/external-source-candidates-review.controller.ts`
(ny, `@Controller('external-sources/candidates')`), `ExternalSourcesService`
utökad med `listCandidatesGlobal()` (databasfiltrering/-paginering/-sortering,
inget N+1) och `getCandidatesSummary()` (statusräknare + verkligt
förekommande domäner/discovery-metoder för filterdropdowns). Ny DTO
`list-external-source-candidates.dto.ts`. `dashboard.service.ts` utökad med
`needsReview.externalSourceCandidatesPending`.

**API:** `GET /external-sources/candidates` (status/identityConfidence/
domain/discoveryMethod/brfId/brfSearch/page/pageSize/sortBy/sortOrder),
`GET /external-sources/candidates/summary`. Inga ändringar av
befintliga endpoints.

**Frontend:** `/external-sources/review` — statuschips som dubblerar som
filter (med räknare), filterrad (identitet/domän/discovery-metod/
BRF-sök), kompakt tabell (BRF/Källa/Identitet/Evidens/Status/Upptäckt/
Åtgärder), expanderbar förhandsgranskning per rad (BRF, full URL,
evidens, extraherade fynd), CONFLICT-bekräftelsedialog, samt ett
nästa-kandidat-flöde: efter Godkänn/Avvisa flyttas fokus automatiskt
till nästa PENDING-kandidat i den redan laddade listan (rent
bekvämlighetsflöde — inget beslut sker automatiskt, ett mänskligt klick
krävs per kandidat). Valfria tangentbordsgenvägar (J/K/piltangenter för
att flytta markering, Enter för att öppna/stänga förhandsgranskning) —
kan ALDRIG godkänna/avvisa. Ingen bulk-godkänn-funktion.
`Sidebar.tsx` fick en ny länk "Externa källor". Dashboardens
"Behöver din granskning"-panel och massdiscovery-resultatlänken pekar nu
till den centrala kön (`?status=PENDING`) istället för ingenstans
(massdiscovery hade tidigare ingen länk alls för externa källor).

**Bugg hittad och fixad under implementationen:** varje mappad tabellrad
använde `<>...</>` (JSX shorthand fragment) för att gruppera huvudraden
och den villkorliga förhandsgranskningsraden, med `key` felaktigt satt på
den INRE `<tr>` istället för på fragmentet — React shorthand-fragment kan
inte bära en `key`-prop, vilket gav en riktig "each child in a list
should have a unique key prop"-konsolvarning (upptäckt under
browserverifieringen, inte i automatiska tester eftersom Jest/RTL inte
körs här). Fixat genom att byta till explicit `<Fragment key={c.id}>`.
Regressionstestad genom en ny, ren konsolkontroll efter fixen.

**Bugg hittad och fixad under browserverifieringen (miljö, inte kod):**
backend-processen hade körts oförändrad sedan innan `dashboard.service.ts`
utökades (ingen `--watch`-flagga), så dashboardens nya
`externalSourceCandidatesPending`-fält saknades i API-svaret trots att
koden var korrekt. Upptäckt genom att "Externa källor att granska" visade
"—" istället för ett tal i webbläsaren. Löst genom en ren omstart av
backend-processen — ingen kodändring krävdes.

**Dataintegritet:** identisk MD5-hash av `email`/`website`/
`apartmentCount`/`managingAgentId` för samtliga 199 BRF:er före/efter
verifieringen. BRF-antal oförändrat (199). Enda databasändringen: en
(1) genuint godkänd kandidat (Brf Gamlestadstorget, mycket stark
evidens: org.nr + namn + officiell domän + namn/kommun) gick
PENDING → CRAWLED under browserverifieringen — exakt den enda avsedda
skrivningen.

**Tester och verifiering:** 17 nya integrationstester för
`listCandidatesGlobal`/`getCandidatesSummary` (global listning, förvalt
sorteringsläge, paginering, status-/identitets-/domän-/BRF-namn-/
org.nr-filter, explicit sortering, kombinerade filter, DTO-validering av
ogiltigt statusvärde, att godkänn/avvisa via de befintliga endpointerna
syns direkt i den centrala listan, samt att en CONFLICT-kandidat
fortfarande kan godkännas). 1 ny dashboard-integrationstest
(delta-baserad, samma mönster som BRF-017). Backend-regression:
**617/617 gröna** (upp från BRF-017:s baslinje 601/601). `tsc --noEmit`/
lint/build rena på både backend och frontend. Browserverifiering:
statusfilter, identitetsfilter, domänfilter (inkl. www.hsb.se, 12
träffar), kombinerade filter+sortering, URL-state, back-navigering,
förhandsgranskning (full evidens + korrekt "inga fynd ännu"), ett
genuint godkännande med verifierat nästa-kandidat-flöde, BRF-detaljsidan
visar samma status direkt efteråt, dashboard-räknare, massdiscovery-
resultatlänk, inga konsolfel (efter fragment-fixen). Ingen kandidat
avvisades under verifieringen (ingen av de granskade var uppenbart
felaktig) — avvisningsflödet täcks istället av integrationstestet.
Ingen verklig CONFLICT-kandidat fanns bland de 71 PENDING, så det flödet
verifierades via automatiskt test istället för i webbläsaren, enligt
uppdragets egen instruktion för det fallet.

**Kända begränsningar:** ingen bulk-godkänn-funktion (uttryckligen
utanför scope). Tangentbordsgenvägarna är minimala (fokusnavigering +
öppna/stäng förhandsgranskning) och inte fullt browserverifierade rad
för rad, men bygger på samma säkra mönster (aldrig ett beslut) som
redan är kodgranskat.

**Resultat:** granskningsgapet som BRF-017 identifierade är löst.
Kvarstående 70 PENDING-kandidater (efter det enda godkännandet under
verifieringen) kan nu arbetas igenom effektivt från en enda,
sidoöverskridande sida.

---

### 2026-08-19 — SPRINT BRF-019A — Discovery Source Benchmark för nya BRF:er och webbplatser

**Syfte:** en READ-ONLY förstudie/benchmarksprint (ingen kod, ingen
migration, ingen produktionsdataändring) för att besvara: hur kan
BRF-Portalen säkrast och mest kostnadseffektivt (1) hitta webbplatser för
befintliga BRF:er utan registrerad sådan, och (2) upptäcka helt nya
BRF:er som saknas i registret? Population discovery och website discovery
analyserades som två SEPARATA problem, enligt uppdraget.

**Metod:** egen read-only SQL-analys av de 199 BRF:erna, säker
konfigurationskontroll av Bolagsverket-integrationen (miljönamn/bas-URL,
aldrig credentials), samt fyra parallella research-agenter för extern
webbresearch (officiella/öppna datakällor, strukturerade BRF-sajter +
HSB/Riksbyggen, mäklarsajter + SearchProvider, samt en pilot mot 20
verkliga BRF:er utan webbplats + ett populationstest i Partille kommun).
Inget konto tecknades, inget köptes, ingen CAPTCHA kringgicks.

#### DEL A — Nuläget för de 199 BRF:erna (verifierat mot databasen)

199 BRF: Göteborg 161, Mölndal 27, Partille 11. **Samtliga 199 har
organisationsnummer** och en Bolagsverket-snapshot. 74/199 (37 %) har
registrerad webbplats, 125/199 (63 %) saknar. Förvaltare: HSB 98,
Riksbyggen 45, ingen/okänd 43, övriga (PRIMÄR/JM/Peab/SBC/Fastum/
NordicLife) tillsammans 13.

Mönster bland de 125 utan webbplats: **endast 1 av 125 har någon
`ExternalSourceCandidate`, och 0 av 125 har något dokument** — dessa
BRF:er är i praktiken digitalt osynliga i systemet idag, inte bara utan
webbplats-fält. Ingen stark enskild kommun- eller förvaltarkorrelation
(HSB/Riksbyggen saknar webbplats i ungefär samma proportion, ~62 %, som
BRF:er utan förvaltare, ~56 %) — den tydligaste korrelationen är svag och
delvis brusig registreringsår-koppling (BRF:er registrerade 1980–1999 har
lägst andel utan webbplats, 44 %, mot 63–73 % för övriga perioder).

#### DEL B — Bolagsverket: verklig kapacitet (verifierat mot egen kod + officiell dokumentation)

**Miljö:** `production` (verifierat säkert via `.env`, endast
miljönamn/bas-URL lästes — inga credentials visades eller loggades).
Bas-URL: `gw.api.bolagsverket.se/vardefulla-datamangder/v1`.

**Population-kapacitet:** Den implementerade och (enligt kodkommentar
från BRF-004D-B) mot testmiljön verifierade endpointen är
`POST /organisationer` med `{ identitetsbeteckning: <10-siffrigt org.nr> }`
— **uppslag av EN känd organisation, INGEN sökning/filtrering/lista/
paginering**. Detta bekräftades av flera oberoende källor (egen
kodkommentar, en tredjepartsguide som uttryckligen anger att
namnsökning kommer från SCB, inte Bolagsverket). bolagsverket.se var
genomgående CAPTCHA-skyddat mot automatiserad hämtning under denna
undersökning (bekräftat på sex separata undersidor) — dokumenterat som en
begränsning, undersökningen fortsatte med andra källor/WebSearch-
sammanfattningar istället för att stoppas.

**BRF-identifikation (verifierat mot VÅR EGEN, riktiga Bolagsverket-
snapshotdata för samtliga 199 BRF:er):** `organisationForm` = exakt
`"Bostadsrättsförening"` för **199 av 199 (100 %)** — ett deterministiskt
fält. `status` är stödjande, inte deterministiskt: tomt för normal
verksamhet, men innehåller ibland `"Konkurs"` eller `"Ingen verksamhet de
senaste tio åren"` (bör användas för att exkludera avregistrerade/inaktiva
föreningar). `businessDescription` är återkommande juridisk
standardtext, inte en pålitlig urskiljande signal.

**Population via bulkfil, inte live-API:** en gratis, kontinuerligt
uppdaterad bulkfil (`scb_bulkfil.zip`, SCB/Bolagsverket gemensamt, del av
"Värdefulla datamängder" sedan 2025-02-03) verkar innehålla ALLA svenska
organisationer inkl. juridisk form/organisationsform, kommun- och länskod,
namn och adress. Detta är den sannolika VÄGEN till population discovery
— inte live-API:et. **Exakt filstruktur kunde INTE verifieras** (CAPTCHA
blockerade direkthämtning) och kräver en manuell verifiering (nedladdning
i webbläsare) innan den läggs till grund för ett arkitekturbeslut.

#### DEL C — Officiella/öppna datakällor utöver Bolagsverket

- **SCB Företagsregistret / Värdefulla datamängder:** se ovan — mest
  lovande PopulationProvider-kandidat, men overifierad i detalj.
- **Lantmäteriet:** Lägenhetsregistret och Fastighetsregistret är
  fastighets-/lägenhetscentrerade, inte organisationscentrerade —
  **enrichment-källa endast**, inte populationskälla. Ett nytt
  **Bostadsrättsregister** är under uppbyggnad men blir tidigast
  operativt **våren 2027** — irrelevant för nuvarande sprint, noteras
  som framtida möjlighet.
- **Kolada, Skatteverkets öppna data, Sveriges Dataportal:** bedömda som
  ej relevanta (aggregerad statistik respektive katalogmetadata, ingen
  organisationsnivålista).

#### DEL D — Strukturerade BRF-källor (benchmarkat)

- **svenskbrf.se — starkast för population discovery:** en öppen,
  paginerad, geografiskt bläddringsbar katalog (`/forening/{ort}/`,
  verifierat 13 sidor för Göteborg), ingen inloggning, crawler-vänlig
  robots.txt + riktig sitemap. Innehåller org.nr, namn, adress,
  postnummer, lägenhetsantal, byggår per förening. Länkar INTE till
  föreningens egen domän (svenskbrf.se säljer själv föreningshemsidor).
- **allabrf.se:** rik identitetsdata på REDAN kända sidor, men ingen
  fungerande egen ingång (sitemap innehåller bara 47
  marknadsföringssidor, `/sok` gav 404) — **enrichment-källa endast**,
  redan integrerad som connector (BRF-015).
- **HSB (regionala siter, t.ex. hsb.se/goteborg):** en genuint sökbar
  katalog med regionfilter, fritextsök och paginering (**286 träffar**
  för Göteborgsregionen), rik identitetsdata (org.nr, adress,
  lägenhetsfördelning) per förening. Avgränsad till HSB-anslutna
  föreningar. Stabil URL-struktur (`hsb.se/{region}/brf/{slug}/`) kan
  fungera som en **proxy-webbplats** för föreningar utan egen domän.
  JS-beroende för paginering/filter ej säkert uteslutet — bör
  verifieras med riktig browser-rendering innan skarp connector byggs.
- **Riksbyggen:** inget publikt föreningsregister eller kommun-/
  regionlista kunde hittas (`/hitta-brf/` gav 404; motsvarande sida
  beskriver bara regionala intresseföreningar, inte enskilda BRF:er).
  Nedprioriterad för population discovery denna sprint.

#### DEL E — Mäklarsajter (benchmarkat: Bjurfors, Svensk Fastighetsförmedling, Bovision, Hemnet)

Samtliga fyra är **bra enrichment-källor men dåliga populationskällor**:
ingen erbjuder en bläddringsbar BRF-katalog — man hittar en förening
bara indirekt via ett specifikt, aktuellt bostadsobjekt. Org.nr exponeras
svagt (indirekt via URL hos Hemnet, saknas helt hos övriga tre på
objektsnivå). Ingen länkar till föreningens egen webbplats. PDF-mappar
(stadgar/årsredovisningar) är explicit blockerade i robots.txt hos
Bjurfors/Svensk Fastighetsförmedling. **Hemnets användarvillkor
förbjuder uttryckligen automatiserad skrapning** — en juridisk, inte
bara teknisk, spärr som gäller oavsett vald metod.

#### DEL F — SearchProvider (Brave Search API) i rätt roll

Hypotesen "SearchProvider är bättre för Website Discovery än för
komplett Population Discovery" **bekräftades** (inte bara antogs).
Verifierad prissättning (officiell dokumentation, 2026-08): 5 USD/1000
requests (Search API), 5 USD gratiskredit/månad. En sekundärkälleuppgift
om "2000 queries/månad gratis" kunde INTE bekräftas på den officiella
prissidan och markeras uttryckligen som overifierad. Sökoperatorer
(`site:`, exakt fras m.fl.) är dokumenterade men märkta "experimental"
av Brave själva. Inget konto tecknades (i linje med sprintuppdraget).
Detta reviderar/skärper BRF-004C-A:s tidigare "villkorad GO" (som gällde
dokumentupptäckt) till specifikt: bra som **website-discovery-fallback
för redan kända BRF:er**, olämplig som PopulationProvider.

#### DEL H — Pilot: 20 BRF:er utan webbplats

20 representativa BRF:er (Göteborg/Mölndal/Partille, HSB/Riksbyggen/
övriga/ingen förvaltare, olika namnformat) testades med gratis
webbsökning. Resultat: **11/20 VERIFIED_OFFICIAL** (egen domän,
innehållsverifierad mot oberoende källa), 4/20 PROBABLE (sökträff
påstod egen domän men kunde inte hämtas/verifieras — DNS-fel), 4/20
MANAGER_PAGE (endast hsb.se-sida), 1/20 DIRECTORY_ONLY, 0/20 NO_RESULT.

**Viktigt fynd — en verklig CONFLICT-fälla:** den mest uppenbara
sökträffen för "Brf Panorama" (brfpanorama.se) tillhör en **HELT ANNAN**
förening i Nacka (org.nr 769629-6091) — inte vår Brf Panorama i Mölndal
(769629-0043, korrekt URL: brfpanoramamdl.se). Detta upptäcktes bara
genom att aktivt läsa sidans adressuppgifter, inte genom namnet ensamt.
Detta är konkret, empiriskt stöd för sprintuppdragets princip att
organisationsnummer/adress-evidens MÅSTE verifieras — namnmatchning
ensam är otillräcklig och farlig.

Ingen URL skrevs till `Brf.website` — detta var read-only research.

#### DEL I — Populationstest: Partille kommun

Vårt register: 11 kända BRF:er i Partille. Extern sökning (primärt
svenskbrf.se:s postort-katalog för "Partille") hittade samtliga 11 på
NAMNNIVÅ, men krävde flera kompletterande sökningar eftersom 3 av 11 låg
under postorten "Sävedalen" (geografiskt i Partille kommun men
kataloglogiskt separerad) — en konkret varning för att en enskild
postort-baserad källa INTE är uttömmande. Endast 3 av 11 fick
organisationsnummer bekräftat i de hämtade textutdragen.

**~20+ BRF:er hittades i Partille som INTE finns i vårt register**
(t.ex. Björnen i Partille, org.nr 769624-1632 bekräftat, samt ett
tjugotal till namngivna men ej org.nr-verifierade). En sekundärkälla
(brfregistret.se, ej djupgranskad) anger att Partille kommun har ca 77
BRF:er totalt — vårt register (11) täcker alltså sannolikt bara en
delmängd. Detta bekräftar konkret att en riktig population-gap existerar,
inte bara teoretiskt.

**Dubblettanalys:** organisationsnummer fungerade väl som exakt join-key
där det gick att bekräfta, men var svårt att få fram konsekvent från
extern webbsökning (namn var lättare att hitta än org.nr). Detta betyder
att en framtida BrfCandidate-pipeline sannolikt ofta landar med endast
namn+kommun bekräftat, org.nr obekräftat, vilket kräver ett extra
verifieringssteg (t.ex. mot Bolagsverkets live-uppslag EFTER att ett
kandidatnamn hittats) snarare än att anta att population-källan alltid
levererar org.nr direkt.

#### DEL M — Benchmarktabell (1–5, "–" = ej tillämpligt/ej meningsfullt att poängsätta)

| Källa | Population Discovery | Org.nr | Website Discovery | Geografisk täckning | Stabilitet | Automatiserbarhet | Kostnad | Åtkomstbegränsningar | Rekommendation |
|---|---|---|---|---|---|---|---|---|---|
| Bolagsverket live-API | 1 | 5 | 1 | – | 5 | 5 (redan byggt) | Gratis | Credentials (redan finns) | Behåll som identitets-ENRICHMENT, ej population |
| Bolagsverket/SCB-bulkfil | 5* | 5 | 1 | 5 | 4 | 3 | Gratis | Struktur overifierad (CAPTCHA) | **Primär PopulationProvider-kandidat, kräver manuell verifiering** |
| svenskbrf.se | 4 | 4 | 2 | 4 | 3 | 4 | Gratis | Robots.txt öppen | Sekundär populationskälla + enrichment |
| allabrf.se | 1 | 4 | 1 | 1 | 3 | 2 | Gratis (bas) | Ingen index-ingång | Enrichment endast (redan integrerad) |
| HSB regionalt | 4** | 4 | 3 | 4** | 3 | 3 | Gratis | JS ej uteslutet | Stark för HSB-delmängd, population + proxy-website |
| Riksbyggen | 1 | – | – | – | – | 1 | – | Inget relevant hittat | Nedprioritera denna sprint |
| Mäklarsajter (3 st) | 1 | 1–2 | 1 | 3 | 3 | 2 | Gratis (browsing) | PDF-mappar robots-blockerade | Enrichment endast (redan använt för dokument) |
| Hemnet | 1 | 2 | 1 | 3 | 3 | 1 | Gratis (browsing) | **ToS förbjuder skrapning** | Undvik automatisering |
| Brave Search API | 1 | – | 4 | – | 4 | 4 (efter avtal) | 5 USD/1000 req | Kräver betalkonto (ej tecknat) | Website-fallback för KÄNDA BRF:er, ej population |
| Lantmäteriet | 1 | 3 | 1 | 3 | 4 | 2 | Delvis gratis | Fastighetscentrerat, ej org-centrerat | Enrichment endast |

\* Population Discovery-poängen för bulkfilen förutsätter att den
manuella strukturverifieringen bekräftar det som WebSearch-
sammanfattningar indikerar — se kända begränsningar.
\*\* Avgränsad till HSB-anslutna föreningar (ca hälften av registret).

#### DEL K — Föreslagen BrfCandidate-modell (DESIGN PÅ PAPPER — ingen migration)

```
model BrfCandidate {
  id                  String   @id @default(cuid())
  organisationNumber  String?  // ofta obekräftad direkt från populationskälla, se DEL I
  name                String
  municipality        String?
  address             String?
  postalCode          String?
  city                String?
  websiteCandidate    String?  // rå kandidat-URL, se DEL K/WebsiteCandidate-bedömning nedan
  discoveryMethod      DiscoveryMethod  // ev. utökad med POPULATION_BULKFILE/POPULATION_DIRECTORY
  identityConfidence   IdentityConfidence  // återanvänder BEFINTLIG enum
  evidence             BrfCandidateEvidence[]  // relationsbaserad, som ExternalSourceCandidateEvidence
  status               BrfCandidateStatus  // PENDING/APPROVED/REJECTED/DUPLICATE/IMPORTED/IDENTITY_CONFLICT
  discoveredAt         DateTime
  reviewedAt           DateTime?
  reviewedById         String?
  rejectionReason      String?
  linkedBrfId          String?  // sätts vid DUPLICATE (pekar på befintlig Brf) eller IMPORTED (pekar på den nyskapade Brf:en)
  createdAt/updatedAt
}
```

Provenance via samma Source/SourceReference-modell som resten av
systemet (CLAUDE.md §13) — ingen ny provenance-arkitektur. Status
`IMPORTED` är den ENDA övergången som får skapa en riktig `Brf`-rad, och
det sker via ett mänskligt godkännande, aldrig automatiskt (§20 nedan).

#### DEL K — WebsiteCandidate: bedömning (INGEN ny modell rekommenderas)

`ExternalSourceCandidate` kan redan bära website-discovery-semantiken
rent för en REDAN KÄND `Brf` (url/domain/kind/discoveryMethod/status/
identityConfidence/evidence — allt finns). Att bygga en parallell
`WebsiteCandidate`-modell för detta hade varit duplicerad arkitektur.
**Rekommendation:** ingen ny modell. För en BrfCandidate som ännu INTE
är en riktig Brf räcker ett enkelt `websiteCandidate`-strängfält direkt
på `BrfCandidate` (fångar bara den råa kandidat-URL:en vid
upptäcktstillfället) — när en BrfCandidate godkänns och blir en riktig
`Brf`, kan den redan BEFINTLIGA External Source Discovery-pipelinen
köras normalt för den nya BRF:en och producera en riktig
`ExternalSourceCandidate` genom samma granskningsflöde som redan finns.
En framtida (ej byggd i denna sprint) apply-funktion skulle då kunna
uppdatera `Brf.website` efter mänskligt godkännande av en
`ExternalSourceCandidate` med `kind=BRF_WEBSITE` — samma säkra mönster
som redan finns för alla andra fält i systemet.

#### DEL J — Föreslagen framtida arkitektur (DESIGN, ej implementerad)

```
PopulationProvider (ny abstraktion)
  - BulkFilePopulationProvider (Bolagsverket/SCB scb_bulkfil.zip — primär)
  - DirectoryPopulationProvider (svenskbrf.se — sekundär/cross-check)
  - HsbRegionalPopulationProvider (HSB-delmängd)
        ↓
ExistingBrfMatcher (ren funktion: org.nr = primär exakt match,
                     namn+kommun = ENDAST granskningssignal, aldrig auto-import)
        ↓
   MATCH ──────────────────────────► (befintlig Brf; kan trigga befintlig
   │                                  External Source/Document Discovery
   │                                  oförändrat)
   NEW
        ↓
   BrfCandidate (PENDING) → Evidence → Human Review → Brf (status IMPORTED)

WebsiteDiscoveryProvider (SEPARAT från PopulationProvider, återanvänds för
                           både befintlig Brf och en nyligen godkänd BrfCandidate→Brf)
  - Befintlig BRF-website-baserad discovery (OFÖRÄNDRAD)
  - HsbRegionalWebsiteProvider (ny — proxy-URL när ingen egen domän finns)
  - SvenskBrfDirectoryProvider (ny — identitetsbekräftelse + ev. proxy)
  - SearchFallbackProvider (Brave Search — SISTA utväg, endast för redan
    känt namn+org.nr+kommun, ALDRIG för population)
        ↓
ExternalSourceCandidate (BEFINTLIG modell, oförändrad) → Identity → Human Review → (framtida apply) → Brf.website
```

#### DEL L — Säkerhetsprincip (bekräftad, ej ändrad)

`Discovery → Candidate → Evidence → Human Review → Brf` — ALDRIG
`Discovery → Brf` direkt. Organisationsnummer är primär identitet när
det finns; fuzzy namn-/adressmatchning används ENDAST som
gransknings-/dubblettsignal, aldrig som ensam grund för automatisk
import. Pilotens CONFLICT-fynd (DEL H) är konkret, empiriskt stöd för
varför denna princip måste hållas hård.

#### DEL O — Kostnadsmodell

Population discovery via den gratis bulkfilen/svenskbrf.se: **~0 kr**
extern kostnad oavsett skala (lokal filbehandling/crawl av gratis sidor,
ingen betald API-nyckel krävs). Website discovery: baserat på pilotens
55 % gratis-lösningsgrad (11/20) föreslås ett scenario där Brave Search
endast används som SISTA fallback för den återstående, svåraste
resten (uppskattat ~25 % av de utan webbplats, ~2,5 queries/BRF):

| Skala | BRF utan webbplats (antagande 63 %) | Uppskattade Brave-queries (25 % × 2,5/BRF) | Uppskattad kostnad |
|---|---|---|---|
| 199 | 125 | ~78 | < 1 USD |
| 500 | 315 | ~197 | ~1 USD |
| 1 000 | 630 | ~394 | ~2 USD |
| 5 000 | 3 150 | ~1 969 | ~10 USD |

Antaganden redovisade explicit; Brave-priset (5 USD/1000 requests) är
officiellt verifierat, men den påstådda gratisnivån (2000 queries/månad)
kunde INTE bekräftas och räknas INTE in här (konservativt: allt
prissatt). Återkommande kontroll (t.ex. månatlig omkörning av
population-diff mot bulkfilen): ~0 kr marginalkostnad.

#### DEL P — Skalningsbedömning

Population-inhämtning via bulkfil är en LOKAL batch-operation (parsa en
fil en gång, filtrera klientsidan) — skalar trivialt med BRF-antal,
till skillnad från per-BRF-nätverksanrop. Website discovery-crawling
(svenskbrf.se/hsb.se) återanvänder BRF-017:s redan byggda och
produktionsprövade mönster (global concurrency, per-host-artighet,
begränsad retry) rakt av. **Verklig risk vid skala:** ett fullständigt
population-diff över ett större område kan ge tusentals
`BrfCandidate`-rader på en gång — samma typ av granskningskö-
skalningsproblem som BRF-017/BRF-018 redan löste för
`ExternalSourceCandidate`, och bör lösas med samma mönster (central,
paginerad, sidoöverskridande granskningskö) snarare än att uppfinnas på
nytt.

#### DEL Q — Relation till befintliga pipelines (beskrivning, ej byggd)

En godkänd `BrfCandidate` (status IMPORTED) skulle skapa en ny `Brf`-rad
som sedan kan gå in i EXAKT samma, redan befintliga
pipelines helt oförändrat: Bolagsverket-uppslag (identitetsbekräftelse),
External Source Discovery, Document Discovery, Massdiscovery,
Board & Contact-sökning, samma Source/SourceReference/Evidence-modeller,
samma granskningsköer, samma dashboard-KPI:er. Ingen automatisk
enrichment-kedja byggs i BRF-019A — detta är en beskrivning av en möjlig
FRAMTIDA koppling, inte en implementation.

#### Kända begränsningar / osäkerheter

- Bolagsverket/SCB-bulkfilens EXAKTA fältstruktur kunde inte verifieras
  (CAPTCHA blockerade direkthämtning av officiell dokumentation genom
  hela undersökningen) — kräver en manuell webbläsarverifiering innan
  arkitekturbeslut.
- HSB:s regionala katalogsidors JS-beroende är inte säkert uteslutet.
- Riksbyggen gav inget användbart resultat — kan bero på att en djupare
  sida inte hittades, inte nödvändigtvis att ingen finns.
- Brave Search API:s påstådda gratisnivå kunde inte bekräftas officiellt.
- 4 av 20 pilot-BRF:er klassades PROBABLE (kunde inte slutgiltigt
  verifieras, bl.a. pga DNS-fel vid hämtning).
- brfregistret.se:s uppgift om "~77 BRF i Partille" är en sekundärkälla,
  inte djupgranskad eller bekräftad mot en primärkälla.

**Datapåverkan:** Ingen applikationskod ändrad. Ingen produktionsdata
ändrad. Inga nya BRF:er skapade. Ingen migration. Inga Git-operationer.

**Resultat:** **GO för SPRINT BRF-019B**, med rekommenderat scope:
PopulationProvider mot Bolagsverket/SCB-bulkfilen (efter en fristående
manuell struktur­verifiering) + svenskbrf.se som sekundär/cross-check,
`ExistingBrfMatcher` med organisationsnummer som primär, hård
identitetsregel, ny `BrfCandidate`-modell (ingen ny `WebsiteCandidate`-
modell), samt en central granskningskö enligt samma mönster som
BRF-017/BRF-018. BRF-019B startas INTE automatiskt — väntar på
uttryckligt godkännande.

---

### 2026-08-19 — SPRINT BRF-019B — Population Discovery + BrfCandidate (Partille-pilot)

**Syfte:** bygga en första, kontrollerad pipeline för att upptäcka HELT
NYA bostadsrättsföreningar (inte bara webbplatser för redan kända
BRF:er) genom en officiell populationskälla, matcha dem mot
BRF-Portalens befintliga register via organisationsnummer, och landa
osäkra/nya träffar som granskningsbara `BrfCandidate`-rader — aldrig som
automatiskt skapade `Brf`-rader. Byggd på BRF-019A:s förstudie och
GO-rekommendation. Första och enda tillåtna produktionskörning i denna
sprint: kommun Partille.

**Genomfört:**

- **Källverifiering (obligatorisk gate, DEL B):** `bolagsverket.se` är
  genomgående bot-skyddat (Imperva/Incapsula "TSPD"-utmaning), bekräftat
  både via `WebFetch` och en rå `curl`-hämtning mot flera olika URL:er,
  inklusive en direkt PDF-länk. Den bakomliggande bulkfilens exakta
  nedladdningsmekanism kunde därför INTE verifieras i denna sprint. Som
  ersättning hämtades SCB:s officiella 28-sidiga PDF "Variabelbeskrivning
  API — SCB:s Allmänna Företagsregister"
  (`scb.se/contentassets/8a8eb5c3d45f461ea93482f8e8d4de4f/variabelbeskrivning-api.pdf`,
  INTE bot-skyddad) och bekräftade därigenom autentiskt och strukturerat:
  **Juridisk form kod 53 = "Bostadsrättsföreningar"** (deterministisk
  BRF-klassificering), **Kommun** som 4-siffrig kod, **PeOrgNr** som
  12-siffrigt (JE-prefix "16" + 10-siffrigt org.nr), samt
  PostAdress/PostNr/PostOrt/Registreringsdatum/Företagsstatus-fält.
  SCB:s eget sökverktyg (`foretagsregistretsok.scb.se`) kräver
  kundregistrering/inlogg och användes INTE (förbjuden väg enligt
  uppdraget). **Beslut:** eftersom en konkret, redan verifierad
  alternativ källa fanns (svenskbrf.se, verifierad i BRF-019A/B) valdes
  en dokumenterad "partial GO" istället för ett blankt NO-GO:
  `BrfPopulationSource.BULK_FILE` behålls som ett reserverat värde för
  en framtida, riktig Bolagsverket/SCB-bulkfilsprovider, medan den
  faktiska pilotkörningen i denna sprint använder
  `BrfPopulationSource.SVENSKBRF_DIRECTORY`.
- **`PopulationProvider`-abstraktion** (`population-provider.interface.ts`)
  med en konkret implementation, `SvenskBrfPopulationProvider`, mot
  svenskbrf.se:s öppna, paginerade kommunkatalog. Hämtar katalogsidan
  (WordPress-struktur, `<div class="uncont"><a href="…">Namn</a></div>`,
  paginering via `a.next.page-numbers`/`a[rel="next"]`), följer därefter
  varje enskild föreningslänk för organisationsnummer/adress/postort/
  registreringsår (regex mot `cheerio`s `.text()`, bundet till
  textraden med `[^\n\r]+` — se buggnotering nedan). robots.txt
  respekteras, konservativ concurrency (3 parallella + 400 ms global
  spacing, samma `runWithConcurrency`-pool som BRF-017), en enskild
  sidas fel stoppar aldrig hela körningen.
- **`ExistingBrfMatcher`** (`existing-brf-matcher.ts`), en ren funktion
  utan databasåtkomst: organisationsnummer (normaliserat, bindestreck
  oberoende) är det ENDA fältet som avgör `EXACT_MATCH`/`NEW`. Samma
  org.nr men avvikande, känd kommun ger `IDENTITY_CONFLICT` — aldrig
  fuzzy namn-/adressmatchning ensam. 10 enhetstester, inkl. ett
  explicit test som bekräftar att namnvariation utan org.nr-träff
  ALDRIG ger en match.
- **`BrfCandidate`-modell + `BrfCandidateService`**
  (`brf-candidate.service.ts`): idempotent `upsertFromMatch()` som vid
  återobservation ENDAST uppdaterar källfält + `lastObservedAt`, och
  ALDRIG rör `candidateStatus`/`reviewedAt`/`reviewedById`/
  `rejectionReason`/`linkedBrfId` — verifierat med egna tester
  (REJECTED och APPROVED överlever återobservation). Deterministisk
  `computeIdentityConfidence()`: inget org.nr → LOW; org.nr + källans
  egen strukturerade BRF-form → VERY_HIGH; org.nr men källa utan egen
  formkod (svenskbrf.se:s fall) → HIGH; IDENTITY_CONFLICT tvingar alltid
  CONFLICT. Evidensrader genereras per kandidat med 5 nya
  `IdentityEvidenceType`-värden (`STRUCTURED_ORGANISATION_NUMBER` m.fl.),
  medvetet skilda från de äldre, skrapningsbaserade värdena.
- **`BrfPopulationDiscoveryService`** (run-orkestrering):
  `preview()` är helt read-only (anropar provider+matcher i minnet,
  skriver ingenting). `start()` validerar en hårdkodad produktions-
  allowlist (`PRODUCTION_ALLOWED_MUNICIPALITIES = ['Partille']`) och
  kastar annars ett tydligt fel som namnger Partille. Körningen är
  MEDVETET synkron (inte fire-and-forget som BRF-017:s bulk-discovery)
  — ett dokumenterat, skalanpassat beslut för Partilles ringa storlek
  (~33 poster, 5–8 sekunder); ska göras asynkron om fler/större kommuner
  någonsin läggs till. Skapar en `Source` per körning + en
  `SourceReference` per kandidatpost, återanvänder befintlig
  Source/SourceReference/Evidence-arkitektur (§13) — ingen ny,
  parallell provenance-modell.
- **Backend-API:** `POST /brf-discovery/preview`,
  `POST /brf-discovery/runs`, `GET /brf-discovery/runs`,
  `GET /brf-discovery/runs/:id`, `GET /brf-candidates`,
  `GET /brf-candidates/summary`, `GET /brf-candidates/:id`,
  `POST /brf-candidates/:id/approve`, `POST /brf-candidates/:id/reject`,
  `POST /brf-candidates/:id/duplicate`.
- **Frontend:** `/brfs/discovery` (kommun-/providerval, förhandsgranskning
  med 4 nyckeltal innan körning, produktionsspärr i UI som speglar
  backend-allowlisten, körningshistorik) och `/brfs/candidates` (central,
  URL-drivet filtrerad granskningskö — status/kommun/identitetsnivå/
  fritext, statuschips med liveräknare, radexpansion med full evidens,
  inline dubblett-länkning mot befintlig BRF via debounce-sökning).
  Nya länkar i sidomenyn ("Population Discovery", "BRF-kandidater").

**Databas/schema:** migration `20260819052835_brf_019b_population_discovery`.
Nya enums: `BrfPopulationSource` (BULK_FILE/SVENSKBRF_DIRECTORY/MANUAL),
`BrfPopulationScopeType` (MUNICIPALITY), `BrfPopulationRunStatus`
(PENDING/RUNNING/COMPLETED/FAILED), `BrfCandidateStatus`
(PENDING/APPROVED/REJECTED/DUPLICATE/IMPORTED/IDENTITY_CONFLICT).
Nya modeller: `BrfPopulationDiscoveryRun`, `BrfCandidate`,
`BrfCandidateEvidence`. `IdentityEvidenceType` utökad med 5 nya,
strukturerade värden. Nya relationer på `Brf`
(`linkedBrfCandidates`), `SourceReference` (`brfCandidates`) och `User`
(`brfCandidatesReviewed`).

**API:** se ovan under Genomfört.

**Frontend/UI:** se ovan under Genomfört.

**Arkitektur:** `PopulationProvider`/`ExistingBrfMatcher`/
`BrfCandidate`-pipelinen är en genuint ny arkitekturkomponent (första
gången BRF-Portalen kan upptäcka HELT NYA föreningar, inte bara nya
uppgifter om kända) och dokumenteras därför separat i
`docs/ARCHITECTURE.md`. Medvetna avgränsningar: ingen import/apply från
`BrfCandidate` till `Brf` (kommande, separat kontrollerad fas), ingen
allmän formelmotor, ingen ny polymorf provenance-modell, synkron
(inte kö-baserad) körning tills vidare.

**Datapåverkan:** Population Discovery-piloten kördes två gånger mot
den riktiga svenskbrf.se-katalogen för Partille (första körningen hade
en parsningsbugg och dess data raderades som felaktig; se
Buggar-avsnittet). Den andra, korrigerade körningen
(`cmszolyet00002cohyh2slp4p`, 2026-08-19) skapade 24
`BrfCandidate`-rader (PENDING) + 1 (IDENTITY_CONFLICT), samt tillhörande
`Source`/`SourceReference`/`BrfCandidateEvidence`-rader. Under den
manuella granskningen i webbläsaren godkändes 1 kandidat (Brf Ångaren
India → APPROVED) och 1 konfliktkandidat länkades som dubblett till en
befintlig BRF (Brf Ängön i Göteborg → DUPLICATE, länkad till befintlig
`Brf`-rad). **Ingen ny `Brf`-rad skapades vid något tillfälle** — varken
av körningen, förhandsgranskningen eller granskningsåtgärderna.
Bekräftat: `Brf`-antal = 199 (oförändrat), Partille-`Brf`-antal = 11
(oförändrat), kanonisk fälthash för samtliga `Brf`-rader
(`e2eb94756c30846fc4e15f8663db9db0`) identisk före och efter hela
sprinten.

**Partille-resultat:** 34 katalogposter hittade, 33 med tillräcklig data
för att bli populationsposter (1 detaljsida gick inte att hämta —
isolerad, stoppade inte körningen). Av dessa: 8 `EXACT_MATCH` mot
befintliga BRF:er, 24 `NEW` (→ `BrfCandidate`), 1 `IDENTITY_CONFLICT`,
0 tekniska fel. **Recall mot de 11 kända Partille-BRF:erna: 8/11
(73 %).** Orsak utredd (inte gissad): 3 kända BRF:er (Brf Kvarnfallet i
Sävedalen, HSB Brf Bockemossen i Partille, HSB Brf Hultet i Partille)
katalogiseras av svenskbrf.se under postorten "Sävedalen" istället för
"Partille" — en källsidans egen kategoriseringsavvikelse (redan
observerad i BRF-019A), inte ett fel i denna implementation. Konflikten
(Brf Ängön i Göteborg, org.nr 769617-8693) är likaså en bekräftad
källdatakvalitetsbrist (en Göteborgs-BRF felaktigt listad under
Partille-katalogsidan) — matchern fångade den korrekt.

**Manuell granskning (stickprov):** ~18 av 24 nya kandidater granskade
manuellt (organisationsnummer, adress, postnummer/ort, rimligt
registreringsår). Samtliga kontrollerade organisationsnummer klarade en
oberoende Luhn-checksiffrekontroll (giltiga, riktiga svenska
organisationsnummer). Ett observerat mönster kräver extra mänsklig
uppmärksamhet vid framtida granskning: tre kandidater ("Brf
Fjällandskapet Sälen", "Brf Fjällnära Sälen", "Brf Fjällvärlden Sälen")
delar exakt samma adress (Smedbodalsvägen 6, Partille) och
registreringsår (2006) men har tre distinkta, Luhn-giltiga
organisationsnummer — flaggas i UI:t som tre separata PENDING-kandidater
och lämnas AVSIKTLIGT ogranskade i denna sprint (inget beslut fattat om
huruvida detta är tre legitima, samlokaliserade föreningar eller ett
källfel) snarare än att gissa.

**Tester och verifiering:** 28 nya tester (2 provider, 10 matcher, 16
integration/service, varav en nästlad grupp täcker
`BrfCandidateService.list()`s filter/paginering/sortering/summary).
Full backend-regression: **645/645 tester gröna** (upp från 617/617
före sprinten), `tsc --noEmit` rent, `eslint` rent, `nest build` rent.
Frontend: `tsc --noEmit` rent, `eslint` rent, `next build` rent
(inklusive de två nya rutterna `/brfs/discovery` och `/brfs/candidates`).
Fullständig webbläsarverifiering genomförd: förhandsgranskning (matchar
körningens facit exakt, skriver ingenting), körningshistorik,
statuschips med liveräknare, kommun-/identitets-/fritextfilter (alla
URL-drivna), radexpansion med evidens, dubblett-länkning (sökning →
val → bekräftelse → databasverifierad), ett genuint, manuellt verifierat
godkännande (databasverifierat: ingen ny `Brf` skapad), responsivitet
vid 900 px bredd (tabellen scrollar i sidled inom sin egen container,
sidan gör det inte), inga konsolfel. Ingen kandidat avvisades i
webbläsaren — ingen av de granskade var genuint felaktig, och
avvisningsflödet skulle annars fabricerats i strid med uppdragets egen
instruktion; det täcks istället av integrationstestet (REJECTED
överlever återobservation).

**Buggar upptäckta:**

1. **Adress/ort-parsningsbugg (produktionsbugg, självupptäckt via
   manuell datainspektion av den FÖRSTA pilotkörningens riktiga
   resultat, inte via automatiska tester):** regexen för `Postort:`
   använde en obegränsad `\s`-teckenklass i fångstgruppen, vilket lät
   matchningen "läcka" förbi radslutet och in i efterföljande HTML-
   rubriker (observerat: `city = "PARTILLE\nInformationOrganisationsnummer"`).
   `address` visade sig dessutom aldrig ha implementerats
   (hårdkodat `null`). **Fixad** genom att binda båda fälten till
   `[^\n\r]+` samt lägga till en egen `Adress:`-regex. Regressionstest
   tillagt (`svenskbrf-population.provider.spec.ts`). Den första,
   buggiga körningens `BrfCandidate`/`Source`/`SourceReference`-rader
   raderades som felaktig data; en andra, ren körning gjordes efteråt
   med identiska klassificeringssiffror (8/24/1/0) — bekräftar att
   bugg­fixen endast påverkade fältkvalitet, inte matchningslogik.
2. **Testdata-läcka (självorsakad, upptäckt vid egen granskning):**
   integrationstestets `afterAll` deklarerade en oanvänd
   `createdSourceIds`-array och städade därför aldrig bort `Source`/
   `SourceReference`-rader skapade via `execute()`. 36 läckta rader
   bekräftade och rensade manuellt; städlogik tillagd
   (`description: {contains: 'Testkommun-'}`), verifierad 0 läckta
   rader efter en ny testkörning.

**Kända begränsningar:**

- Den faktiska Bolagsverket/SCB-bulkfilens nedladdnings-/parsnings-
  mekanism är INTE verifierad eller implementerad — `BULK_FILE` är ett
  reserverat enum-värde för framtida arbete, inte en fungerande källa.
- svenskbrf.se har en känd, källsidans egen
  kommun-/postort-kategoriseringsavvikelse (3 av 11 kända Partille-BRF:er
  kategoriserade under "Sävedalen") som sänker recall för Partille till
  8/11 (73 %) — detta är en begränsning i källan, inte i matchnings-
  eller identitetslogiken.
- 23 av 24 nya kandidater kvarstår PENDING (avsiktligt — §47 kräver
  inget massgranskningsarbete i denna pilot).
- "Sälen"-trion (se ovan) kräver ett medvetet mänskligt beslut som inte
  fattades i denna sprint.
- Import/apply från `BrfCandidate` till `Brf` är explicit INTE byggt
  (kommande, separat kontrollerad fas per uppdraget).

**Nästa rekommenderade steg:** se separat GO/NO-GO-rekommendation för
Göteborg+Mölndal i slutrapporten till användaren. Denna körning har
INTE startats i denna sprint (uttryckligt stopp-krav, §48).

---

### 2026-08-19 — SPRINT BRF-019C — Skalningssäker Population Discovery (paginering + asynkron körning)

**Syfte:** göra den i BRF-019B byggda Population Discovery-pipelinen
säker att köra mot betydligt större kommuner än Partille, UTAN att
ändra kandidat-/matchningsprinciperna (org.nr som enda avgörande
identitet, aldrig automatisk `Brf`-skapelse, idempotens, mänsklig
kandidatstatus överlever återobservation). Fortsatt STOPP mot en skarp
Göteborg/Mölndal-körning — detta är förberedelsearbete, inte ett
tillstånd att köra dem.

**Genomfört:**

- **Läsning-only-verifiering av svenskbrf.se:s pagineringsbeteende**
  (inga kodändringar i detta steg): paginering sker via ett extra
  URL-path-segment (`/forening/{kommun}/{sida}`), INTE en
  query-parameter. `/forening/{kommun}/` och `/forening/{kommun}/1` ger
  identiskt innehåll. En sida bortom den sista svarar HTTP 200 men helt
  UTAN riktiga föreningsposter — verifierat både för en paginerad kommun
  (Göteborg, sida 14 av 13) och en enkelsidig kommun (Mölndal, sida 2 av
  1). Detta valdes som den generella stoppsignalen i stället för att
  tolka sajtens "Sida: 1 2 3 …"-widget (som dessutom saknas helt på
  enkelsidiga kommunsidor). Göteborgs 13 sidor gav 1851 unika poster —
  exakt summan av per-sida-antalen, alltså noll dubbletter mellan sidor.
- **Kritiskt strukturfynd:** Mölndal (och sannolikt fler kommuner)
  använder en NÄSTLAD katalogstruktur med ett extra "stadsdel"-segment
  (`/forening/molndal/{stadsdel}/{brf-slug}`, t.ex.
  `fassberg/abborren-2-i-molndal`) — till skillnad från Partilles och
  Göteborgs platta struktur (`/forening/{kommun}/{brf-slug}`). Den
  gamla, hårdkodade "exakt 3 path-segment"-regeln hade missat ~97 % av
  Mölndals poster. Löst generellt och kommun-agnostiskt: en länk
  utesluts som en "hub"-/mellansidelänk om dess segmentväg är ett
  STRIKT prefix av en annan länks segmentväg på samma sida
  (`excludeHubLinks()`) — kräver ingen hårdkodning av "stadsdel" eller
  något specifikt kommunnamn, och fungerar oförändrat för båda
  strukturerna.
- **`SvenskBrfPopulationProvider.fetchCatalogEntries()` skriven om**:
  itererar sidor `1..N` (skyddsvärde `MAX_CATALOG_PAGES = 50`), stoppar
  när en sida ger noll riktiga poster efter hub-/pagineringslänk-
  filtrering. Ny `dedupeByOrgNumber()`-deduplicering av slutresultatet
  (säkerhetsnät, även om läsning-only-verifieringen inte hittade några
  verkliga dubbletter).
- **`BrfPopulationDiscoveryService.start()` gjord ASYNKRON**: samma
  etablerade fire-and-forget-mönster som `BulkDiscoveryService`
  (BRF-017)/`BolagsverketBulkCheckService` (BRF-005C) — skapar
  körningsraden (status default `PENDING`) och returnerar omedelbart;
  själva hämtningen sker i bakgrunden (`void this.runInBackground(...)`).
  Ersätter BRF-019B:s ursprungliga, medvetet dokumenterade synkrona
  avsteg (motiverat då av Partilles ringa skala). Ny konflikt-spärr:
  `start()` blockerar (409) en ny körning för SAMMA kommun om en
  `PENDING`/`RUNNING` körning för den redan pågår. Ny
  `onModuleInit()`-orphanåterhämtning (samma princip som
  `BulkDiscoveryService`): en `RUNNING`-rad som en process dog mitt i
  markeras `FAILED` vid nästa uppstart, med en tydlig
  återstart-instruktion — ingen automatisk återstart, i linje med
  projektets princip om kontrollerad återhämtning.
- **Frontend (`/brfs/discovery`)**: `handleStart()` skriven om till att
  POLLA körningsstatus (`GET /brf-discovery/runs/:id` var 1,5 sekund,
  upp till ~6 minuter) i stället för att anta att körningen redan var
  klar när `start()`-anropet returnerade.

**Databas/schema:** Inga schemaändringar. `BrfPopulationDiscoveryRun`
skapas nu med default `status=PENDING` i stället för explicit `RUNNING`
vid `start()` — ingen migrationsändring krävdes (fältet hade redan
`@default(PENDING)`).

**API:** `POST /brf-discovery/runs` svarar nu omedelbart med `{runId}`
(körningen fortsätter i bakgrunden) i stället för att vänta in hela
körningen; svarar `409 Conflict` om en körning för samma kommun redan
pågår. Övriga endpoints oförändrade.

**Frontend/UI:** `/brfs/discovery` pollar nu körningsstatus efter start
i stället för att visa resultatet direkt.

**Arkitektur:** ingen ny arkitekturkomponent — detta härdar/skalar den
befintliga BRF-019B-pipelinen (`docs/ARCHITECTURE.md`s BRF-019B-avsnitt
är fortsatt korrekt i sak; paginerings-/asynkroniseringsdetaljerna är
tillräckligt väl förklarade i kodkommentarer för att inte kräva ett eget
nytt avsnitt).

**Datapåverkan:** Ingen. Partille-regressionen (se nedan) och
Mölndal-previewn var båda READ-ONLY. `Brf`=199 (oförändrat),
kanonisk fälthash identisk (`e2eb94756c30846fc4e15f8663db9db0`) före och
efter hela sprinten. 0 nya `BrfCandidate`/`BrfPopulationDiscoveryRun`-
rader skapade för Mölndal.

**Partille-regression (efter omskrivningen):** en förnyad READ-ONLY
`preview()` mot Partille gav EXAKT samma siffror som BRF-019B:s
ursprungliga pilot: 33 populationsposter, 8 exakta träffar, 24 nya
kandidater, 1 identitetskonflikt — väntat, eftersom Partille är en
platt, enkelsidig katalog och därmed opåverkad av paginerings-/hub-
filtreringsändringarna. De mänskliga granskningsbesluten från BRF-019B
(1 `APPROVED`, 1 `DUPLICATE`) kvarstod orörda, som avsett.

**Mölndal — READ-ONLY preview (ENDAST preview, ingen skarp körning):**

| Mått | Värde |
|---|---|
| Katalogträffar (efter hub-/pagineringsfiltrering) | 143 |
| Användbara populationsposter | 143 |
| Antal sidor | 1 (ingen "Sida:"-widget renderad — bekräftat via `page 2` som gav noll riktiga poster) |
| Exakta org.nr-träffar mot befintliga BRF:er | 22 |
| Potentiellt nya kandidater | 120 |
| Identitetskonflikter | 1 |
| Tekniska fel | 0 |
| **Recall mot 27 kända Mölndal-BRF:er** | **22/27 (81,5 %)** |

Recall-gapet undersöktes best-effort via namnjämförelse (preview()
persisterar per design ingenting, så en exakt per-post-facit fanns inte
i efterhand) — trolig förklaring till några av de saknade posterna:
"HSBs Brf Ängen i Mölndal", "Brf Panorama", "Brf Skomakargården i
Mölndal", "HSB Brf Gastorp i Mölndal", "HSB Brf Livered i Mölndal" och
"HSB Brf Valåsdalen i Lindome" verkar saknas i källans katalog under
Mölndal (Lindome är en ort som administrativt delas mellan Mölndal och
en grannkommun — en möjlig, men inte bekräftad, delförklaring).
Namnjämförelse är en approximation (den riktiga matchningen sker på
org.nr, inte namn), så exakt vilka 5 av dessa ~6 kandidater som
verkligen saknas kunde inte fastställas med säkerhet i efterhand.

**Observerad källkvalitetsrisk (viktig för framtida granskning):** den
strukturella läsning-only-undersökningen av Mölndals katalogsida
upptäckte flera poster med namn som uttryckligen innehåller "i
Göteborg" (t.ex. "Amundö i Göteborg", "Cinnober i Göteborg") trots att
de listas under Mölndals kommunkatalog — samma typ av
kommun-kategoriseringsfel som redan sågs i Partille-piloten (§39/DEL M),
men i en STÖRRE, otestad skala. Detta bekräftar att BRF-019B:s
`IDENTITY_CONFLICT`-hantering (org.nr-baserad, aldrig fuzzy) fortsatt är
kritisk för Mölndal/Göteborg, och att en betydande andel av de 120 nya
kandidaterna sannolikt kräver samma typ av manuell evidensgranskning som
sågs i Partille-piloten.

**Tester och verifiering:** 8 nya tester (4 provider: en-sida/flera-
sidor-med-tom-slutsida/dedup-mellan-sidor/nästlad hub-länks-uteslutning;
3 asynkron-orkestrering: start() returnerar omedelbart och kan följas
till FAILED, konflikt-spärr för samtidig körning av samma kommun,
onModuleInit-orphanåterhämtning; 1 DUPLICATE-status överlever
återobservation). Full backend-regression: **653/653 tester gröna**
(upp från 645), `tsc`/`eslint`/`nest build` rent. Frontend:
`tsc`/`eslint`/`next build` rent. Partille READ-ONLY-regression
verifierad mot produktions-API:et (exakt facit, se ovan). Mölndal
READ-ONLY-preview verifierad mot produktions-API:et (ingen data
skapad, se ovan).

**Buggar upptäckta:** Inga nya kodbuggar. Ett verkligt
kodkorrekthetsproblem FÖREBYGGDES genom läsning-only-verifiering INNAN
implementation (Mölndals nästlade stadsdelsstruktur skulle annars ha
gjort att providern missade ~97 % av kommunens poster) — se
"Genomfört" ovan.

**Kända begränsningar:**

- Mölndal-previewn tog ~2 minuter 23 sekunder (143 poster, ~1 sekund/post
  i praktiken inkl. nätverkslatens) — `preview()` förblev MEDVETET
  synkron denna sprint (uppdraget bad bara om att `start()`/skarpa
  körningar skulle bli asynkrona); en `preview()` mot en kommun i
  Göteborgs storlek (1851 poster) skulle sannolikt time:a ut som en
  vanlig HTTP-request och kräver ett eget beslut om den någonsin ska
  köras skarpt.
- Den globala 400 ms-spacern i providern är delad mellan ALLA
  `DETAIL_PAGE_CONCURRENCY`-arbetare (inte per arbetare) — en latent,
  inte denna sprint åtgärdad ineffektivitet som gör att högre
  concurrency inte ger proportionerligt snabbare körningar. Inte en
  korrekthetsbrist, bara en prestandabegränsning värd att känna till
  inför en eventuell framtida Göteborg-körning.
- Recall-gapsutredningen för Mölndal är namnbaserad och därmed
  approximativ (se ovan) — en fullständig, per-post-loggad utredning
  skulle kräva att en skarp körning faktiskt utfördes, vilket
  uppdraget uttryckligen förbjöd i detta steg.
- Ingen skarp Mölndal- eller Göteborg-körning har utförts. `BrfCandidate`
  för Mölndal = 0.

**Nästa rekommenderade steg:** se nytt GO/NO-GO-underlag i
slutrapporten till användaren. Ingen skarp körning har startats i denna
sprint.

---

### 2026-08-19 — SPRINT BRF-019D — Bolagsverket-verifierad Population Preview (experiment)

**Syfte:** en READ-ONLY-undersökning av om Bolagsverkets redan
produktionsverifierade organisationsuppslag (`BolagsverketClientService`,
byggd i BRF-004D-B och sedan dess i skarp drift) kan användas som ett
verifieringslager MELLAN Population Discovery (BRF-019B/C) och mänsklig
kandidatgranskning — dvs. bekräfta organisationsform (BRF/inte-BRF) och
identitet för en svenskbrf.se-kandidat INNAN den ens landar som
`BrfCandidate`. Ingen kandidat skapades eller ändrades.

**Genomfört:** ett fristående CLI-skript
(`brf-discovery/bolagsverket-verification/molndal-bolagsverket-verification.cli.ts`)
som återanvänder BEFINTLIG kod utan någon parallell HTTP/OAuth-
implementation: `SvenskBrfPopulationProvider.fetchMunicipality()` +
`matchAgainstExistingBrf()` (samma read-only-kod som
`BrfPopulationDiscoveryService.preview()` använder internt, men behåller
per-post-resultatet i stället för att bara räkna det) för att hämta
Mölndals 120 potentiellt nya kandidater, och därefter
`BolagsverketClientService.getOrganisation()` (befintlig klient,
befintlig `RateLimiter`, befintlig mapper) för varje kandidat med
organisationsnummer. Klassificerar deterministiskt: `VERIFIED_BRF` (org
hittad, identitet bekräftad, `organisationsform.kod === 'BRF'` — läst
direkt ur Bolagsverkets råa svar, produktionsverifierat att koden är den
bokstavliga strängen "BRF"), `NOT_BRF` (org hittad, annan
organisationsform), `NOT_FOUND`, `IDENTITY_CONFLICT`
(`rawOrganisationNumber` i svaret avviker från det uppslagna numret —
ENDAST när fältet faktiskt finns, aldrig en gissning), `LOOKUP_ERROR`.
Informativ (ej identitetsavgörande) namn-/adressjämförelse för
`VERIFIED_BRF`. `SOURCE_LOCATION_MISMATCH` flaggas namnbaserat (från
SvenskBRF:s EGET namn, ALDRIG från Bolagsverkets postadress — API:et
returnerar bekräftat ingen kommun-uppgift, se `organisation-mapper.ts`).
En säkerhetsbrytare (avbryt om de FÖRSTA 5 uppslagen alla blir
`LOOKUP_ERROR`) fanns inbyggd men utlöstes aldrig.

**Resultat (118 Bolagsverket-anrop av 120 potentiella kandidater — 2
saknade organisationsnummer och kunde inte verifieras):**

| Klassificering | Antal |
|---|---|
| VERIFIED_BRF | 116 |
| NOT_BRF | 2 |
| NOT_FOUND | 0 |
| IDENTITY_CONFLICT | 0 |
| LOOKUP_ERROR | 0 |
| SOURCE_LOCATION_MISMATCH (namnbaserad) | 2 |

Total körtid: 389,7 sekunder (svenskbrf.se-hämtningen 154,3 s +
Bolagsverket-uppslagen 235,4 s, väl inom `RateLimiter`s 30 anrop/minut).
**96,7 % av de 120 potentiellt nya kandidaterna kunde bekräftas som en
verklig, aktuellt registrerad Bostadsrättsförening hos Bolagsverket.**

De två `NOT_BRF`-fallen var båda substantiella, verkliga fynd: "Brf
Domprosten nr 4" (Mölndal, enligt svenskbrf.se) har enligt Bolagsverket
org.nr som tillhör "Solkatten i Lerum ekonomiska förening" (helt annat
namn, helt annan ort, organisationsform "Ekonomisk förening") — troligen
ett rent käll-datafel hos svenskbrf.se. "Brf Lyckovägen 11" tillhör
enligt Bolagsverket "Byggnadsföreningen Lyckovägen 11 u.p.a."
(organisationsform "Bostadsförening", en äldre, näraliggande men SKILD
juridisk form — adressen stämmer dock nästan exakt, sannolikt samma
fysiska fastighet men fel/föråldrad juridisk kategorisering hos källan).

Det UPPTÄCKTES ÄVEN, utanför den namnbaserade
`SOURCE_LOCATION_MISMATCH`-heuristikens (för snäva) ortslista, ett
tydligt exempel på en verkligt avvikande post: "Brf Cityhuset i
Norrköping" (Mölndal enligt svenskbrf.se, Norrköping ligger ~400 km bort)
motsvarar enligt Bolagsverket "Bostadsrättsföreningen Carlstenshus",
registrerad på Östra Hamngatan i centrala Göteborg — ett namn som inte
liknar vare sig SvenskBRF:s Mölndal-listning eller Bolagsverkets egen
beteckning. De två automatiskt flaggade `SOURCE_LOCATION_MISMATCH`-
fallen ("Amundö i Göteborg", "Cinnober i Göteborg") visade sig däremot
vara BEKRÄFTADE `VERIFIED_BRF` med en trolig, ofarlig förklaring
(HSB-central postbox i Göteborg, medan gatuadressen pekar mot Mölndal) —
i linje med uppdragets uttryckliga instruktion att INTE dra en
kommun-slutsats enbart av Bolagsverkets postadress.

Namnjämförelsen visade att 115/116 `VERIFIED_BRF` klassades `DIFFERENT`
och endast 1 `BRF_PREFIX_VARIATION` — men en manuell genomgång av
stickprovet visade att detta OFTA är en artefakt av en för enkel
normaliseringsfunktion (skiljer inte ut "HSB "-prefix eller
"Bostadsrättsföreningen" med bestämd form), INTE verkliga
identitetsproblem. Adressjämförelsen var mer träffsäker: 21/116 `MATCH`,
95/116 `DIFFERENT` (till stor del förklarat av att många BRF:er
administreras via en förvaltares centrala postadress, inte fastighetens
gatuadress).

**Databas/schema:** Inga schemaändringar.

**API:** Inga nya endpoints — ett fristående CLI-skript, inte en del av
det körande API:et.

**Frontend/UI:** Inga ändringar.

**Datapåverkan:** Ingen. 0 `BrfCandidate`/`Brf`/
`BrfPopulationDiscoveryRun`-rader skapade eller ändrade. Verifierat
efteråt: `Brf`=199, Mölndal-`BrfCandidate`=0, Mölndal-`discoveryRun`=0,
Partille-`BrfCandidate`=25 (oförändrat), kanonisk fälthash identisk
(`e2eb94756c30846fc4e15f8663db9db0`).

**Tester och verifiering:** Inga nya automatiska tester (ett
undersökande CLI-experiment, inte produktionskod som byggs in i
pipelinen). Backend `tsc`/`eslint`/`build` rent för det nya skriptet.
Full rapport (per-post-JSON) sparad i
`backend/bolagsverket-pilot-logs/brf-019d-molndal-bolagsverket-verification-*.json`.

**Buggar upptäckta:** Inga kodbuggar i produktionspipelinen. En
brist i EXPERIMENTETS EGEN namnjämförelse-normalisering noterades (se
"Resultat" ovan) — påverkar bara rapportens informativa siffror, ingen
klassificering eller datapåverkan.

**Kända begränsningar:**

- `SOURCE_LOCATION_MISMATCH`-heuristiken är en enkel, hårdkodad
  namnlista (Göteborg/Kungsbacka/Partille/Härryda) — missade "Norrköping"
  och "Ellös" som förekom i verkliga kandidatnamn. En mer komplett lösning
  bör inte hårdkoda ortnamn.
- Namnjämförelsens normalisering är för enkel för att ge en tillförlitlig
  EXACT/BRF_PREFIX_VARIATION-fördelning (se ovan) — påverkar endast
  rapportens informativa kategorisering, inte klassificeringen av
  VERIFIED_BRF/NOT_BRF.
- Endast Mölndal undersökt. Ingen Göteborg-verifiering gjord (skulle
  innebära ~1700+ Bolagsverket-anrop och kräver ett eget beslut om
  omfattning/kostnad i tid).
- Experimentet testar ENDAST de potentiellt NYA kandidaterna (§5) — de 22
  redan matchande BRF:erna verifierades inte på nytt (avsiktligt,
  Bolagsverket-data för dem finns redan i BRF-Portalens egen snapshot).

**Nästa rekommenderade steg:** se rekommendation (A/B/C/D) i
slutrapporten till användaren. INTE implementerad i denna sprint.

---

### 2026-08-19 — SPRINT BRF-019E — Bolagsverket Verification Gate

**Syfte:** produktionssätta PRINCIPEN som BRF-019D endast experimenterade
med — ett Bolagsverket-verifieringslager MELLAN Population Discovery
(BRF-019B/C) och mänsklig kandidatgranskning, byggt in i den riktiga
asynkrona `/brf-discovery/runs`-körningen istället för ett fristående
engångsskript. Fortsatt STOPP mot skarp körning för Mölndal/Göteborg —
denna sprint är arkitektur + en förnyad READ-ONLY-pilot, inget
produktionsdataintag.

**Genomfört:**

- **Verifieringsresultat, explicit och separat från `IdentityConfidence`
  (§1):** ny enum `BrfCandidateVerificationOutcome` (`VERIFIED_BRF`/
  `NOT_BRF`/`NOT_FOUND`/`IDENTITY_CONFLICT`/`LOOKUP_ERROR`/
  `NOT_VERIFIABLE`), lagrad i egna kolumner på `BrfCandidate`
  (`verificationOutcome`, `verifiedAt`, `bolagsverketName`,
  `bolagsverketOrganisationForm(Kod)`, `bolagsverketRawOrganisationNumber`,
  `nameConflict`, `verificationErrorMessage`,
  `verificationSourceReferenceId`) — INTE pressat in i det befintliga
  `IdentityConfidence`-fältet, som uppdraget uttryckligen varnade för.
- **`classifyOrganisation()`** (`verification/classify-bolagsverket-verification.ts`),
  en ren funktion utan nätverksåtkomst: org.nr-mismatch i svaret (endast
  när fältet faktiskt finns) → `IDENTITY_CONFLICT`; annars
  `organisationsform.kod === "BRF"` (den bokstavliga Bolagsverket-koden,
  produktionsverifierad sedan BRF-004D-B/BRF-019D) → `VERIFIED_BRF`,
  annars `NOT_BRF`. 11 enhetstester.
- **`BolagsverketCandidateVerificationService`**
  (`verification/bolagsverket-candidate-verification.service.ts`):
  injicerar SAMMA `BOLAGSVERKET_CLIENT`/`BOLAGSVERKET_CONFIG`-DI-tokens
  som resten av Bolagsverket-modulen (nu exporterade från
  `BolagsverketModule` — tidigare endast internt använda) — INGEN
  parallell HTTP-/OAuth-/rate limiter-implementation. Saknat/otolkbart
  org.nr → `NOT_VERIFIABLE` UTAN nätverksanrop (§5, ingen fuzzy-gissning).
  `BolagsverketApiError.reason === 'NOT_FOUND'` → `NOT_FOUND`; alla andra
  Bolagsverket-fel (rate limit/timeout/auth/server/oväntat svar,
  inklusive "ej konfigurerat") → `LOOKUP_ERROR` (tekniskt, retrybart,
  ALDRIG tolkat som ett avvisande). 13 enhetstester.
- **`compareCandidateNames()`** (`verification/name-comparison.ts`), §6:
  konservativ normalisering (case/whitespace/interpunktion, BRF ↔
  Bostadsrättsförening/Bostadsrättsföreningen, ett deterministiskt
  ledande HSB/HSB:s/Riksbyggen-prefix) + delad betydelsebärande ordmängd
  avgör `MATCH`/`BRF_PREFIX_VARIATION`/`NAME_CONFLICT`. Körs ENDAST för
  redan `VERIFIED_BRF`-kandidater, skriver ENDAST en evidensrad +
  `nameConflict = true` — ändrar ALDRIG `candidateStatus`/
  `identityConfidence` (fuzzy matchning fattar inga identitetsbeslut).
  10 enhetstester, inklusive det explicit efterfrågade
  Cityhuset/Carlstenshus-fallet.
- **`NOT_BRF` som nytt `BrfCandidateStatus`-värde** (§3): en
  Bolagsverket-avvisad observation blir ALDRIG en normal `PENDING`-rad i
  granskningskön, men raden (namn, org.nr, Bolagsverkets svar, evidens,
  Source/SourceReference, verifieringstidpunkt) bevaras — samma
  `BrfCandidate`-modell, ingen ny parallell modell. `NOT_FOUND`/
  `LOOKUP_ERROR`/`NOT_VERIFIABLE` gör INTE detta (§4/§5) — kandidaten
  förblir `PENDING` för mänsklig/teknisk uppföljning, eftersom
  Bolagsverket där varken bekräftat eller avvisat organisationen.
- **`BrfPopulationDiscoveryService.execute()`** utökad: för varje
  `NEW`-matchning slås `BrfCandidateService.findExistingForRecord()` upp
  INNAN ett ev. Bolagsverket-anrop görs (pre-fetchad en gång, återanvänd
  för både verifieringsbeslutet och upsertet). En redan verifierad
  kandidat verifieras ALDRIG igen (idempotens, sparar rate limit) — MED
  ETT UNDANTAG: `LOOKUP_ERROR` är det enda utfallet som retryas
  automatiskt vid en ny körning (§4). En statusändring från en retry
  appliceras ENDAST om kandidaten fortfarande är `PENDING` — en
  människas beslut (`APPROVED`/`REJECTED`/`DUPLICATE`/`IMPORTED`) rörs
  ALDRIG, även om en sen retry ger ett annat utfall.
- **Live progress** (§7): åtta nya räknare på `BrfPopulationDiscoveryRun`
  (`verificationPending`, `verifiedBrf`, `notBrf`, `notFound`,
  `notVerifiable`, `lookupErrors`, `nameConflicts`, `candidatesCreated`),
  uppdaterade per post under körningen (samma mönster som
  `BolagsverketBulkCheckService`, BRF-005C).
- **Provenance** (§8): återanvänder OFÖRÄNDRAD `createBolagsverketSource()`
  (samma funktion som Bolagsverket-snapshotimporten redan använder) — en
  `Source`(`EXTERNAL_API`)/`SourceReference` PER Bolagsverket-anrop, kort
  icke-känslig excerpt (utfall + namn + form + namnjämförelse), ALDRIG
  hela råsvaret duplicerat, ALDRIG token/credentials. Ingen Source skapas
  för `NOT_VERIFIABLE` (inget anrop gjordes).
- **`preview()` oförändrad** (medvetet arkitekturbeslut): gör INGA
  Bolagsverket-anrop — en fullständig verifiering av en Mölndal-stor
  kommun tar minuter (rate limiter 30/min) och hade riskerat att time:a
  ut ett HTTP request/response-anrop. Den läsning-only-pilot §10 kräver
  körs istället via ett CLI-skript.
- **`molndal-bolagsverket-verification.cli.ts` skrivet om** till en tunn
  harness runt PRODUKTIONSTJÄNSTEN (`BolagsverketCandidateVerificationService`)
  — BRF-019D:s egen, parallella klassificerings-/namnjämförelselogik är
  BORTTAGEN, så att det bara finns EN sanning.

**Databas/schema:** migration `20260819074159_brf_019e_bolagsverket_verification_gate`.
Ny enum `BrfCandidateVerificationOutcome`. `BrfCandidateStatus` utökad med
`NOT_BRF`. `IdentityEvidenceType` utökad med
`BOLAGSVERKET_VERIFICATION_CONFIRMED`/`_REJECTED`/`_INCONCLUSIVE`/
`BOLAGSVERKET_NAME_CONFLICT`. Nya fält på `BrfCandidate` (se ovan) + ny
relation till `SourceReference` (`verificationSourceReference`, egen
FK skild från den befintliga `sourceReference`). Åtta nya progress-fält
på `BrfPopulationDiscoveryRun`. **Handredigering av migrationsfilen**
krävdes: Prismas diff föreslog (samma kända falska positiv som
BRF-002/BRF-004, se kodkommentar i migrationen) att droppa
`document_text_search_vector_idx`/`supplier_name_trgm_idx`/
`supplier_alias_alias_trgm_idx` samt köra `ALTER COLUMN
document_text.search_vector DROP DEFAULT` (en GENERATED-kolumn Prisma
inte fullt representerar) — borttaget ur migrationsfilen, ingen ändring
gjord mot dessa objekt. Migrationen applicerades i två steg (första
försöket misslyckades delvis på grund av detta och krävde en manuell
`prisma migrate resolve`-återhämtning av de sista två DDL-satserna,
verifierat rad-för-rad mot databasens faktiska schema innan
`--applied` sattes) — ingen data påverkades, endast schemaobjekt.

**API:** Inga nya endpoints. `POST /brf-discovery/runs`
(`BrfPopulationDiscoveryService.start()`) gör nu Bolagsverket-anrop internt
för nya kandidater. `GET /brf-discovery/runs/:id` returnerar nu åtta nya
progress-fält. `GET /brf-candidates`/`GET /brf-candidates/:id` returnerar
nu verifieringsfälten. `GET /brf-candidates/summary` inkluderar `NOT_BRF`
i `byStatus`.

**Frontend/UI:** Minimal, nödvändig uppdatering för att inte visa en tom
statusetikett för den nya statusen: `NOT_BRF` tillagd i
`BrfCandidateStatus`-unionen, statusetikett ("Ej bostadsrättsförening
(Bolagsverket)") och en egen (neutral, ej röd) chip-färg på
`/brfs/candidates`. Nya verifieringsfält tillagda i `BrfCandidate`-
TypeScript-interfacet och nya progress-fält i
`BrfPopulationDiscoveryRun`-interfacet. INGEN ny UI-yta byggd för att visa
verifieringsdetaljer/namnkonflikt-flaggan specifikt — utanför denna
sprints scope (uppdraget efterfrågade arkitektur/backend, inte UI).

**Arkitektur:** Ett genuint nytt lager (`backend/src/brf-discovery/verification/`),
dokumenterat i ett eget avsnitt i `docs/ARCHITECTURE.md` ("BRF-019E —
Bolagsverket Verification Gate"), samma mönster som BRF-019B fick ett
eget avsnitt. Nyckelbeslut: verifieringsutfall och IdentityConfidence
hålls strikt isär; ingen parallell Bolagsverket-klient; `NOT_BRF`
återanvänder `BrfCandidate` istället för en ny modell; endast
`LOOKUP_ERROR` retryas automatiskt, och en retry rör aldrig en redan
mänskligt beslutad rad; namnjämförelsen är en review-flagga, aldrig en
identitetsavgörare; `preview()` förblir Bolagsverket-fri av
prestandaskäl.

**Datapåverkan:** Ingen. Partille-regressionen och Mölndal-piloten var
båda antingen idempotenta (Partille, se nedan) eller uttryckligen
read-only (Mölndal-CLI:t). Verifierat efteråt: `Brf` = 199 (oförändrat),
`BrfCandidate` för Mölndal = 0, `BrfPopulationDiscoveryRun` för Mölndal =
0.

**Partille-regression (skarp körning via det riktiga API:et,
`POST /brf-discovery/runs`):** exakt samma facit som BRF-019B/C: 33
populationsposter, 8 exakta träffar, 24 nya kandidater, 1
identitetskonflikt. **`candidatesCreated: 0`** och samtliga
verifieringsräknare (`verifiedBrf`/`notBrf`/`notFound`/`lookupErrors`/
`notVerifiable`/`nameConflicts`) = 0 — bekräftar att INGET nytt
Bolagsverket-anrop gjordes för de 25 redan kända Partille-kandidaterna
(idempotens fungerar exakt som designat: en rad utan tidigare
`verificationOutcome` behandlas som "redan avgjord", inte "behöver
verifieras", eftersom BRF-019B/C:s kandidater föregår denna sprint). Den
tidigare `APPROVED`-kandidaten ("Brf Ångaren India", `reviewedAt`
oförändrad sedan 2026-08-19T06:09) och den tidigare `DUPLICATE`-kandidaten
("Brf Ängön i Göteborg", `linkedBrf` fortsatt korrekt länkad) överlevde
körningen orört, verifierat direkt mot API-svaret. `lastObservedAt`
uppdaterades på båda (re-observation fungerade). 23 kandidater fortsatt
`PENDING`. **`Brf`-antal = 199, oförändrat.**

**Mölndal — READ-ONLY-pilot via det nya produktions-verifieringslagret
(CLI, ingen databasskrivning):**

| Mått | BRF-019D (facit) | BRF-019E (denna körning) |
|---|---|---|
| Potentiellt nya kandidater | 120 | 120 |
| Verifieringsbara (med org.nr) | 118 | 118 |
| VERIFIED_BRF | 116 | 116 |
| NOT_BRF | 2 | 2 |
| NOT_FOUND | 0 | 0 |
| IDENTITY_CONFLICT | 0 | 0 |
| LOOKUP_ERROR | 0 | 0 |
| NOT_VERIFIABLE (saknar org.nr) | 2 (då benämnt annorlunda) | 2 |
| NAME_CONFLICT (§6, ny signal) | — (endast manuellt upptäckt) | **1** |

**Exakt facitmatchning mot BRF-019D**, med produktionskoden istället för
experimentskriptet. Total körtid 324,9 sekunder (svenskbrf.se-hämtningen
88,6 s — snabbare än BRF-019D:s 154,3 s, normal variation i nätverk/
källserver — + 118 Bolagsverket-anrop, väl inom `RateLimiter`s
30/minut). De två `NOT_BRF`-fallen är identiska med BRF-019D:s fynd
("Brf Domprosten nr 4" → i själva verket "Solkatten i Lerum ekonomiska
förening"; "Brf Lyckovägen 11" → "Byggnadsföreningen Lyckovägen 11
u.p.a.", en äldre juridisk form). **Den nya, automatiska
`NAME_CONFLICT`-flaggan (§6) fångade AUTOMATISKT exakt det fall BRF-019D
bara hittade via manuell genomläsning:** "Brf Cityhuset i Norrköping" →
Bolagsverkets svar gäller "Bostadsrättsföreningen Carlstenshus" — ett
konkret, verkligt bevis på att den konservativa namnjämförelsen fungerar
som avsett i produktion, inte bara i enhetstester. Databasverifierat
efteråt: 0 `BrfCandidate`/`Source`/`SourceReference`-rader skapade för
Mölndal.

**Tester och verifiering:** 40 nya tester (11 `classifyOrganisation`, 13
`BolagsverketCandidateVerificationService`, 10 `compareCandidateNames`,
6 nya BRF-019E-integrationstester i `brf-discovery.integration.spec.ts`
— VERIFIED_BRF/NOT_BRF/NOT_FOUND/NOT_VERIFIABLE/IDENTITY_CONFLICT/
LOOKUP_ERROR-retry/mänsklig-status-överlever-retry/idempotens/orphan-
recovery/Bolagsverket-postort-påverkar-aldrig-kommun, flera scenarier
per test där rimligt). Full backend-regression: **693/693 tester gröna**
(upp från 653 före sprinten). `tsc --noEmit`/`eslint --fix`/`nest build`
rent. Frontend: `tsc --noEmit`/`eslint`/`next build` rent. Ingen
webbläsarverifiering gjord denna sprint (rent backend-/arkitektur-fokus,
inga nya UI-flöden att klicka igenom — `NOT_BRF`-statusen har ännu ingen
riktig rad att visa upp, eftersom ingen skarp Mölndal-körning gjorts).

**Buggar upptäckta:**

1. **Migrationsverktygets kända falska positiv** (ej en kodbugg, se
   Databas/schema ovan) krävde handredigering innan migrationen kunde
   appliceras rent.
2. Inga nya kodbuggar i produktionspipelinen.

**Kända begränsningar:**

- `NAME_CONFLICT`-heuristiken är fortfarande en förenklad
  token-överlappsalgoritm, inte en fullständig lingvistisk jämförelse —
  konservativ (flaggar hellre för lite än för mycket, se §6:s krav) men
  kan missa mer subtila avvikelser än Cityhuset/Carlstenshus-typen.
- `LOOKUP_ERROR`-retry sker endast när Population Discovery körs om för
  SAMMA kommun (`execute()`s existing-kontroll) — det finns ännu ingen
  fristående "retry alla LOOKUP_ERROR"-endpoint eller schemalagd
  bakgrundsjobb.
- Ingen ny UI-yta för att se verifieringsdetaljer (Bolagsverkets namn/
  form, namnkonflikt-flaggan) per kandidat i `/brfs/candidates` —
  fälten finns i API-svaret men renderas inte separat i frontend ännu.
- `preview()`-endpointen (`POST /brf-discovery/preview`) inkluderar
  fortfarande INTE Bolagsverket-verifiering (medvetet, prestandaskäl) —
  en person som vill se verifieringsutfall innan en skarp körning måste
  använda CLI-pilotskriptet eller vänta på en riktig `/runs`-körning.
- Ingen skarp Mölndal- eller Göteborg-körning har utförts. `BrfCandidate`
  för Mölndal = 0.

**Nästa rekommenderade steg:** se GO/NO-GO-underlag i slutrapporten till
användaren. Ingen skarp körning har startats i denna sprint.

---

### 2026-08-19 — SPRINT BRF-019F — Skarp Population Discovery för Mölndal

**Syfte:** Efter uttryckligt GO i uppdraget: köra EN skarp Population
Discovery-körning för Mölndal genom den riktiga asynkrona
`/brf-discovery/runs`-pipelinen (SvenskBRF → `ExistingBrfMatcher` →
Bolagsverket Verification Gate → `BrfCandidate`). Kandidatinsamling, INTE
import till `Brf`. Ingen Göteborg-körning.

**Genomfört:**

- **Kodändring (nödvändig, explicit auktoriserad av uppdraget):**
  `PRODUCTION_ALLOWED_MUNICIPALITIES` i `BrfPopulationDiscoveryService`
  utökad från `['Partille']` till `['Partille', 'Mölndal']` — Göteborg
  KVARSTÅR blockerat (inget godkännande givet). Full regression (693/693
  tester, typecheck/lint/build) kördes efter ändringen innan backend
  startades om med den nya koden.
- **Före-körning-kontroller:** backend `/health` OK, Bolagsverket-miljö
  bekräftad `production` (env-fil, oberoende bekräftat av
  `describeBolagsverketConfigStatus()`s tidigare loggade utdata), ingen
  Mölndal-körning PENDING/RUNNING (körningslistan innehöll endast två
  Partille-körningar), inga credentials/tokens exponerade i något
  kommando.
- **Före-snapshot:** `Brf`-antal 199, `Brf` med `municipality=Mölndal`
  27, `BrfCandidate` för Mölndal 0, en egen kanonisk sha256-fälthash över
  samtliga `Brf`-rader (kärnfält, exkl. `createdAt`/`updatedAt`) beräknad
  för denna sprints före/efter-jämförelse.
- **Körning:** `POST /brf-discovery/runs` (`{"municipality":"Mölndal"}`)
  → `runId` returnerat omedelbart (fire-and-forget, BRF-019C-mönstret).
  Följdes via `GET /brf-discovery/runs/:id` till `COMPLETED`. EN körning,
  ingen andra startad.
- **Efter-verifiering:** kandidatstatusar, verifieringsutfall och
  `nameConflict` kontrollerade både via run-radens räknare OCH en
  oberoende räkning direkt från kandidatlistan (två oberoende vägar, för
  att inte lita på en enda källa) — identiska resultat. Provenance
  stickprovsverifierad direkt mot databasen för fyra representativa fall.
  Efter-snapshot av `Brf`-antal/Mölndal-antal/kanonisk hash jämförd mot
  före.
- **Browserverifiering:** `/brfs/candidates?municipality=Mölndal`
  öppnad, statuschipsen ("Väntar på granskning", "Identitetskonflikt",
  "Ej bostadsrättsförening (Bolagsverket)") verifierade mot de faktiska
  siffrorna, filtrering per status testad (URL uppdateras korrekt),
  radexpansion testad för en VERIFIED_BRF+NAME_CONFLICT-kandidat, en
  NOT_BRF-kandidat och IDENTITY_CONFLICT-kandidaten. **Inga
  kandidatbeslut fattade** (inget Godkänn/Avvisa/Dubblett-klick).

**Databas/schema:** Inga schemaändringar.

**API:** Inga nya endpoints. `PRODUCTION_ALLOWED_MUNICIPALITIES` (internt,
ej ett API-kontrakt) utökad med Mölndal.

**Frontend/UI:** Inga kodändringar. Befintlig `/brfs/candidates`-vy
(BRF-019B, statuschips utökade med `NOT_BRF` i BRF-019E) verifierad mot
riktig Mölndal-data i webbläsaren.

**Arkitektur:** Ingen ny arkitektur — detta är den första skarpa
produktionskörningen av BRF-019E:s redan byggda verifieringslager, mot en
kommun bortom Partille.

**Datapåverkan:** `BrfPopulationDiscoveryRun` (1 ny rad, Mölndal),
`BrfCandidate` (121 nya rader), `BrfCandidateEvidence`,
`Source`/`SourceReference` (population-körning + en rad per faktiskt
Bolagsverket-anrop) skapades — DETTA ÄR SYFTET med sprinten.
**`Brf`-tabellen orörd**: 199 rader, oförändrad kanonisk hash, Mölndals
befintliga `Brf`-antal (27) oförändrat. **Ingen kandidat godkändes,
avvisades, länkades eller importerades.**

**Run-resultat (`GET /brf-discovery/runs/:id`):**

| Fält | Värde |
|---|---|
| status | COMPLETED |
| startedAt → completedAt | 2026-08-19T09:38:44Z → 09:44:03Z (5 min 19 s) |
| totalSourceRecords / totalBrfRecords | 143 |
| exactMatches | 22 |
| newCandidates | 120 |
| conflicts (ExistingBrfMatcher-nivå) | 1 |
| errors | 0 |
| verifiedBrf | 116 |
| notBrf | 2 |
| notFound | 0 |
| notVerifiable | 2 |
| lookupErrors | 0 |
| nameConflicts | 1 |
| candidatesCreated | 120 |

**Exakt facitmatchning mot det förväntade underlaget** (BRF-019D/E:s
READ-ONLY-pilot): 143/22/120/1, 118 verifierbara (116+2), 116
VERIFIED_BRF, 2 NOT_BRF, 2 NOT_VERIFIABLE, 0 NOT_FOUND, 0 LOOKUP_ERROR, 0
Bolagsverket-nivå-IDENTITY_CONFLICT, 1 NAME_CONFLICT. **Ingen avvikelse
att utreda.**

**Kandidatstatusar (121 totalt för Mölndal, dubbelkontrollerat via
`/brf-candidates?municipality=Mölndal&status=…`):**

| Status | Antal |
|---|---|
| PENDING | 118 (116 VERIFIED_BRF + 2 NOT_VERIFIABLE) |
| NOT_BRF | 2 |
| IDENTITY_CONFLICT | 1 (ExistingBrfMatcher-nivå, se nedan) |
| APPROVED/REJECTED/DUPLICATE/IMPORTED | 0 |

**IDENTITY_CONFLICT-kandidaten:** "Brf Göteborgshus nr 7" (org.nr
7572017593, adress Kråketorpsgatan 10A, Mölndal) — samma organisationsnummer
redan registrerat i `Brf`-registret som "Riksbyggens Brf Göteborgshus nr
7" under kommunen "Göteborg". Detta är ett `ExistingBrfMatcher`-nivå-
fynd (samma kategori som BRF-019B/C:s tidigare observerade
källkategoriseringsavvikelser hos svenskbrf.se) — gick ALDRIG genom
Bolagsverket-verifieringen (`verificationOutcome: null`, per design: bara
`match.kind === 'NEW'` verifieras). `linkedBrfId` pekar korrekt på den
befintliga `Brf`-raden; ingen ny `Brf` skapad.

**NOT_BRF-kandidaterna (identiska med BRF-019D/E:s tidigare fynd):**

1. "Brf Lyckovägen 11" (7520000881) → Bolagsverket: "Byggnadsföreningen
   Lyckovägen 11 u.p.a.", organisationsform "Bostadsförening" (kod `BF`).
2. "Brf Domprosten nr 4" (7164087145) → Bolagsverket: "Solkatten i Lerum
   ekonomiska förening", organisationsform "Ekonomisk förening" (kod
   `EK`).

**NAME_CONFLICT (exakt 1, verifierat att ingen ytterligare finns):** "Brf
Cityhuset i Norrköping" (7696239024) — Bolagsverket bekräftar
organisationsform BRF, men under namnet "Bostadsrättsföreningen
Carlstenshus". Kandidaten är fortsatt `VERIFIED_BRF`/`PENDING` (§6: en
namnkonflikt blockerar aldrig statusen) men flaggad med
`nameConflict=true` + en egen evidensrad för extra granskning. Samma fall
som BRF-019D/E:s pilotresultat — nu automatiskt fångat i en SKARP,
databaslagrad körning istället för ett engångsskript.

**NOT_VERIFIABLE (2, observerad avvikelse — rapporterad, INTE
korrigerad):** de två posterna utan organisationsnummer
("Bostadsrättsföreningar, Mölndal, Stensjön" och
"Bostadsrättsföreningar, Mölndal, Fässberg") har namn som ser ut som
käll-sidans egna STADSDELS-/kategorisidor snarare än enskilda
föreningsposter (jämför "Bostadsrättsföreningar, Mölndal, X" mot
mönstret "Brf X"). Antalet (2) matchar exakt det förväntade facit, och
klassificeringen (`NOT_VERIFIABLE`, `identityConfidence=LOW`, `PENDING`)
är korrekt hanterad av befintlig logik — men det är möjligt att dessa två
poster egentligen är kvarvarande hub-/mellansidelänkar som
`excludeHubLinks()` (BRF-019C) av någon anledning inte filtrerade bort
för just denna kommun. **Utredning, ingen kodändring gjord i denna
sprint** (uppdraget bad uttryckligen att avvikelser rapporteras, inte
korrigeras).

**Provenance-stickprov (4 fall, verifierat direkt mot `source`/
`source_reference` i databasen):**

| Kandidat | Population-`SourceReference` | Bolagsverket-`SourceReference` |
|---|---|---|
| Brf Bosgården (VERIFIED_BRF) | ✓ (svenskbrf.se-detaljsida) | ✓ (EXTERNAL_API, verifieringsutfall+namn+form i excerpt) |
| Brf Domprosten nr 4 (NOT_BRF) | ✓ | ✓ |
| "…Stensjön" (NOT_VERIFIABLE) | ✓ | Saknas (förväntat — inget nätverksanrop gjordes) |
| Brf Cityhuset i Norrköping (NAME_CONFLICT) | ✓ | ✓ (excerpt innehåller "Namnjämförelse: NAME_CONFLICT") |

Samtliga `url`-fält pekar på den riktiga, offentliga
`https://gw.api.bolagsverket.se/…/organisationer`-endpointen — INGEN
Authorization-header, token eller annan credential förekommer i någon
lagrad rad.

**Dataintegritet (bekräftad):**

| Mått | Före | Efter |
|---|---|---|
| `Brf`-antal | 199 | 199 |
| `Brf` med `municipality=Mölndal` | 27 | 27 |
| Kanonisk `Brf`-fälthash (sha256) | `168dcaf2a023c304cbaf26819c1d3a3e41da3047cfb6fc73eba00637662af8d0` | identisk |

**Browserverifiering:** `/brfs/candidates?municipality=Mölndal` — samtliga
statuschips (inkl. BRF-019E:s "Ej bostadsrättsförening (Bolagsverket)
(2)") visade korrekta liverakningar, URL-driven statusfiltrering
verifierad för `NOT_BRF`/`IDENTITY_CONFLICT`, radexpansion verifierad.
**Observation (rapporteras som nästa rekommenderade förbättring, byggs
INTE i denna sprint):** varken `nameConflict` eller `verificationOutcome`
har en egen visuell indikator i tabellvyn eller statuskolumnen — en
VERIFIED_BRF-kandidat med `nameConflict=true` ("Cityhuset i Norrköping")
ser IDENTISK ut som en normal `PENDING`-kandidat tills raden expanderas
manuellt och evidenstexten läses. Informationen finns (generisk
evidensrad: "Källans namn … avviker väsentligt från Bolagsverkets namn …
- kräver manuell granskning (§6)."), men är lätt att missa vid snabb
genomgång av en lång kö.

**Tester och verifiering:** Ingen ny testkod denna sprint (operativ
körningssprint, ingen ny produktionslogik). Full backend-regression körd
EFTER allowlist-ändringen, innan skarp körning: **693/693 tester gröna**,
`tsc --noEmit`/`eslint --fix`/`nest build` rent.

**Buggar upptäckta:** Inga kodbuggar. En känd, redan dokumenterad
verktygsbegränsning återupptäcktes: `curl -d` i Git Bash på Windows kan
mangla UTF-8-tecken (ö) i en inline JSON-sträng — löst genom att skriva
JSON-kroppen till en fil (`--data-binary @fil`) istället, ingen
produktionskodpåverkan.

**Kända begränsningar:**

- De två `NOT_VERIFIABLE`-posternas käll-datakvalitet (se ovan) bör
  utredas närmare innan en eventuell framtida Göteborg-körning, där
  samma mönster kan förekomma i större skala.
- `nameConflict`/`verificationOutcome` saknar fortsatt en dedikerad
  visuell indikator i `/brfs/candidates` (samma begränsning som noterades
  i BRF-019E, nu bekräftad mot riktig produktionsdata).
- 121 nya Mölndal-kandidater väntar nu på mänsklig granskning — AVSETT
  löpande arbete, inget massgranskningsarbete gjort eller avsett i denna
  sprint.

**Nästa rekommenderade steg:**

1. Mänsklig granskning av Mölndals 118 PENDING-kandidater kan påbörjas
   direkt i `/brfs/candidates?municipality=Mölndal` — prioritera de två
   `NOT_VERIFIABLE`-posterna (källdatakvalitet) och NAME_CONFLICT-fallet
   (Cityhuset/Carlstenshus) tidigt, eftersom de redan är flaggade som
   avvikande.
2. En liten UI-förbättring (egen badge/ikon för `nameConflict` och/eller
   `verificationOutcome` i tabellvyn) skulle göra granskningskön
   betydligt snabbare att beta av — rekommenderas som en egen, liten
   sprint.
3. Ett nytt, separat GO/NO-GO-beslut krävs innan Göteborg (~1700+
   Bolagsverket-anrop, en helt annan skala) — INTE en del av denna
   sprint eller automatiskt beviljat av Mölndal-resultatet.

---

### 2026-08-19 — SPRINT BRF-019G — Candidate Review UX

**Syfte:** göra `/brfs/candidates` effektiv och säker att granska inför
den kommande mänskliga bedömningen av Mölndals 121 kandidater (BRF-019F)
— utan att röra discovery-/verifieringslogiken. Rent UI/read-only vad
gäller kandidatbeslut; ingen kandidat fick godkännas/avvisas/länkas.

**Genomfört:**

- **Verifieringsutfall synligt utan expansion (§1):** ny kolumn
  "Verifiering" i tabellen, `VerificationOutcomeBadge`
  (`frontend/src/components/VerificationOutcomeBadge.tsx`) med svenska
  etiketter ("Verifierad BRF"/"Ej BRF"/"Ej hittad"/"Identitetskonflikt"/
  "Verifieringsfel"/"Kan inte verifieras", samt "Ej verifierad" för
  `null`). Medvetet EGEN kolumn/komponent, aldrig sammanslagen med
  `StatusBadge` (`candidateStatus`) eller `IdentityConfidenceBadge`.
- **Namnkonflikt synlig i tabellen (§2):** en egen `NameConflictBadge`
  ("⚠ Namnkonflikt") visas bredvid verifieringsbadgen när
  `nameConflict === true`. I expanderad vy: en dedikerad, rödmarkerad
  ruta som ställer "Källans namn" mot "Bolagsverkets namn" sida vid
  sida. Inget automatiskt beslut kopplat till flaggan.
- **Bolagsverket-information i expanderad vy (§3):** en ny sektion
  "Bolagsverket-verifiering" separat från källans egen "Plats
  (enligt källan)"-sektion — visar organisationsnummer, officiellt namn,
  organisationsform, verifieringstidpunkt, källa ("Bolagsverket") samt
  ev. tekniskt felmeddelande. **Ingen Bolagsverket-postadress visas eller
  kan visas** — `BrfCandidate` lagrar inget sådant fält (Bolagsverkets
  API returnerar bekräftat ingen kommun/adress, se
  `organisation-mapper.ts`, BRF-019E). En uttrycklig textrad förtydligar
  ändå att platsuppgifterna ovan uteslutande kommer från källan, inte
  Bolagsverket.
- **Nya filter (§4):** `verificationOutcome` och `nameConflict`
  (tre-läges: alla/med/utan) tillagda som egna, URL-drivna filter,
  fritt kombinerbara med befintliga `municipality`/`status`/
  `identityConfidence`/fritextsök. Verifierat i webbläsaren: "Mölndal +
  PENDING + VERIFIED_BRF + nameConflict=false" (115 träffar) och
  "Mölndal + nameConflict=true" (1 träff) fungerar separat och
  tillsammans.
- **Prioriteringssignal utan automatik (§5):** en `getPriorityTier()`-
  funktion (ren, ingen sidoeffekt) klassificerar varje rad som
  "attention" (IDENTITY_CONFLICT/nameConflict/NOT_VERIFIABLE/NOT_FOUND/
  LOOKUP_ERROR — amber vänsterkant), "excluded" (NOT_BRF — neutral
  vänsterkant) eller "normal" (VERIFIED_BRF utan konflikt — ingen
  färgmarkering). Endast en visuell ledtråd (`border-l-4` + `title`-
  tooltip) — INGEN ny approve-/reject-logik.
- **Evidens/provenance oförändrad (§6):** ingen ändring av
  evidensmodellen. Den nya Bolagsverket-sektionen kompletterar (ersätter
  inte) den befintliga generiska evidenslistan, som redan visar
  discovery-källa, SvenskBRF-observationen och Bolagsverkets
  verifieringsutfall som textrader.
- **Backend:** `ListBrfCandidatesDto` och `BrfCandidateService.list()`
  utökade med `verificationOutcome`/`nameConflict` som egna
  where-villkor (`dto/population-discovery.dto.ts`,
  `brf-candidate.service.ts`) — ingen ändring av
  `BrfPopulationDiscoveryService`/verifieringstjänsten.

**Databas/schema:** Inga schemaändringar.

**API:** `GET /brf-candidates` accepterar nu `verificationOutcome`
(enum) och `nameConflict` (`"true"`/`"false"`) som query-parametrar,
fritt kombinerbara med befintliga filter. Inga andra endpoint-ändringar.

**Frontend/UI:** `/brfs/candidates` — ny "Verifiering"-kolumn, ny
`VerificationOutcomeBadge`/`NameConflictBadge`-komponent
(`components/VerificationOutcomeBadge.tsx`), två nya filter-dropdowns,
prioritets-vänsterkant per rad, utökad radexpansion (Bolagsverket-
sektion + namnjämförelse). `colSpan` uppdaterad 8→9 för tom-lista/
expanderad rad.

**Arkitektur:** Ingen ny arkitektur — ren presentationslogik ovanpå
redan existerande BRF-019E-fält. Verifieringsutfall och namnkonflikt
förblir strikt separerade från `candidateStatus`/`identityConfidence`,
även i UI:t (samma begreppsseparation som BRF-019E §1, nu synlig för
användaren också).

**Datapåverkan:** Ingen. `Brf` = 199 (oförändrat), Mölndal
`BrfCandidate` = 121 (oförändrat), global kandidatstatus-summering
identisk före/efter (141 PENDING, 1 APPROVED, 1 DUPLICATE, 1
IDENTITY_CONFLICT, 2 NOT_BRF). **Inget godkännande, ingen avvisning,
ingen dubblett-länkning, ingen ny discovery-run, ingen Göteborg-
preview/run.**

**Verifiering av de fem Mölndal-specialfallen (§7, i webbläsaren):**

| Fall | Presentation |
|---|---|
| A. Normal VERIFIED_BRF (t.ex. "Brf Älgen 9 i Mölndal") | Grön "Verifierad BRF"-badge, ingen vänsterkant (normal prioritet), inga extra flaggor. |
| B. Cityhuset/Carlstenshus (nameConflict=true) | Grön "Verifierad BRF" + röd "⚠ Namnkonflikt" i SAMMA rad, amber vänsterkant. Expanderad vy: explicit "Källans namn" vs "Bolagsverkets namn" i en rödmarkerad ruta. |
| C. NOT_BRF (t.ex. "Brf Domprosten nr 4") | Neutral "Ej BRF"-badge, `status`-filtret "Ej bostadsrättsförening (Bolagsverket)" visar exakt 2 träffar, inga Godkänn-/Avvisa-/Dubblett-knappar (ej en normal kandidat). |
| D. Båda NOT_VERIFIABLE ("…Stensjön"/"…Fässberg") | Amber "Kan inte verifieras"-badge + amber vänsterkant på båda raderna direkt i standardvyn, utan filtrering. |
| E. ExistingBrfMatcher-konflikten ("Brf Göteborgshus nr 7") | Röd "⚠ Konflikt"-identitet + röd "Identitetskonflikt"-status + "Ej verifierad" i Verifiering-kolumnen (korrekt — gick aldrig genom Bolagsverket-uppslaget, se BRF-019E/§2 i uppdraget), länk till den befintliga BRF:en synlig, amber vänsterkant. |

Samtliga fem fall går att särskilja OMEDELBART i tabellvyn, utan att
expandera en enda rad.

**Tester och verifiering:** 5 nya backend-integrationstester
(`verificationOutcome`-filter, `NOT_VERIFIABLE`-filter, `nameConflict`-
filter x2, kombinerat filter status+verificationOutcome+nameConflict) +
2 befintliga tester (paginering, sortering) uppdaterade för de utökade
fixturerna. Full backend-regression: **698/698 tester gröna** (upp från
693). `tsc --noEmit`/`eslint --fix`/`nest build` rent (backend +
frontend). Fullständig browserverifiering: samtliga fem specialfall
(se tabell ovan), filterkombinationer testade direkt mot produktions-
API:et (115/1/2-träffar bekräftade), radexpansion verifierad. **Inga
kandidatbeslut fattade under verifieringen.**

**Buggar upptäckta:** Inga.

**Kända begränsningar:**

- Ingen komponenttestsvit för React-komponenterna
  (`VerificationOutcomeBadge`/tabellrendering) — verifierat manuellt i
  webbläsaren mot riktig data istället, i linje med projektets
  nuvarande (frånvarande) frontend-testinfrastruktur.
- Prioritetssignalen är EN heuristik (`getPriorityTier()`), inte en
  konfigurerbar regelmotor — tillräcklig för nuvarande sex
  verifieringsutfall, men skulle behöva utökas om fler dimensioner
  (t.ex. adressavvikelse) senare ska påverka prioritering.

**Nästa rekommenderade steg:** den mänskliga granskningen av Mölndals
121 kandidater kan nu påbörjas effektivt i `/brfs/candidates` — INTE
påbörjad i denna sprint (uppdraget bad uttryckligen att inte starta
granskningen).

---

### 2026-08-19 — SPRINT BRF-020A — Official Website & Document Discovery

**Syfte:** undersöka om BRF-Portalen kan hitta och identitetsverifiera en
BRF:s egen webbplats och därefter upptäcka dokument därifrån - via
`Brf → Website discovery → ExternalSourceCandidate → identity verification
→ verifierad webbkälla → crawl → dokumentlänkar → DocumentCandidate` - UTAN
automatisk import. Positivt kontrollfall: BRF Galeasen Linnéstaden
(`http://www.brfgaleasen.se`, känd innehålla flera dokument inkl.
årsredovisning). Krav: bygg inte en parallell crawlerpipeline om befintlig
arkitektur räcker.

**DEL 1 — Arkitekturinventering:** en anmärkningsvärt komplett arkitektur
fanns redan och återanvändes OFÖRÄNDRAD: `SafeHttpClient`/`url-guard.ts`/
`ip-guard.ts` (SSRF-säker hämtning, redirect-följning, robots.txt),
`BrfWebsiteProvider` (samma-origin-crawl, PDF-länkdetektion,
`candidate-scoring.ts`), `external-source-identity.ts`
(sidnivå-identitetsbedömning: VERY_HIGH/HIGH/MEDIUM/LOW/CONFLICT, exakt
org.nr/namn/adress, konflikt slår alltid igenom), `ExternalSourcesService`
(identitetskontroll + idempotent `ExternalSourceCandidate`-upsert,
mänsklig granskningskö), `DocumentDiscoveryService` (idempotent
`DocumentCandidate`-upsert, `@@unique([brfId,url])`), `PdfIdentityInspector`/
`extractPdfText` (read-only PDF-textlagerkontroll, sparar aldrig filen),
`connector-registry.ts`/`allabrf-connector.ts` (redan taggar tredjeparts-
kataloger `BROKER_SITE`, aldrig `BRF_WEBSITE`). **Frontend krävde NOLL
ändringar** - `ExternalSourcesCard` och "Dokumentupptäckt"-kortet på
`/brf/[id]` visar redan upptäckta webbplatser/dokument, verifieringsstatus
och källa, med redan säkra godkänn-/avvisa-/hämta om-flöden.

**Den faktiska luckan:** ingen GATE kopplade ihop de två redan befintliga
pipelinerna - `DocumentDiscoveryService` crawlade `Brf.website` OVILLKORLIGT
(det fältet är redan manuellt betrott), men inget kontrollerade en
NYUPPTÄCKT `ExternalSourceCandidate`s `identityConfidence` innan
dokumentcrawl. Denna gate (`website-discovery-gate.ts`) är den enda
genuint NYA orkestreringslogiken i sprinten.

**Genomfört (utöver gaten):**

- **URL-normalisering** (`normalize-url.ts`), inkopplad i
  `brf-website.provider.ts`: fragment/kända spårningsparametrar
  (`utm_*`/`fbclid`/`gclid`/...)/avslutande snedstreck normaliseras bort
  innan sid-/dokumentdeduplicering - två länkar till samma resurs räknas
  nu som EN. Skyddet mot en genuint oändlig sida (t.ex. ett kalenderarkiv
  med meningsfulla query-parametrar) förblir det redan befintliga hårda
  taket `MAX_PAGES_TOTAL`.
- **Best-effort finkategorisering** (`detectFineDocumentCategory()` i
  `candidate-scoring.ts`): Energideklaration/Stämmoprotokoll/
  Informationsblad/Underhållsplan - kategorier `DocumentType`-enumen
  saknar plats för. Lagras ENDAST i `notes` (fri text), ALDRIG i
  `suggestedDocumentType` - ingen migration gjord eller behövd, i linje
  med uppdragets STOPP-regel.
- **Ny testfil** `brf-website.provider.spec.ts` (8 tester) - fanns INGEN
  dedikerad crawler-testtäckning tidigare: intern länk följs, extern länk
  ignoreras (aldrig ens hämtad), URL-/fragment-/spårningsparameter-dedup,
  hårt sidtak respekteras, dokumentlänk klassificeras, redan besökt sida
  besöks aldrig två gånger.
- **Kontrollerad pilot** (`website-document-discovery.pilot.cli.ts`):
  orkestrerar `ExternalSourcesService.runDiscovery()` →
  `shouldProceedToDocumentCrawl()` → `DocumentDiscoveryService.runDiscovery()`
  för tre verkliga BRF:er, ingen domän hårdkodad i produktionskoden (bara
  pilotens eget urval av VILKA BRF:er som körs).

**Resultat (se DEL 2-8 i slutrapporten till användaren för fullständiga
siffror):**

1. **Brf Galeasen Linnéstaden (positivt kontrollfall):** `Brf.website`
   redan känt. Identitetskontrollen gav ENDAST `OFFICIAL_BRF_DOMAIN`
   (`identityConfidence=MEDIUM`) - varken organisationsnummer eller
   BRF-namnet kunde bekräftas på sidan. **Root cause utredd (inte
   gissad):** `http://www.brfgaleasen.se` omdirigerar (301) till
   `https://hemsida.sbc.se/brf-galeasen-linnestaden`, en klientrenderad
   Angular-SPA vars server-levererade HTML (8,7 kB) INTE innehåller några
   innehållslänkar alls - bara JS-chunk-referenser. En statisk
   HTML-crawler (utan JS-körning) kan strukturellt inte se sidans
   innehåll, oavsett domän. `robots.txt`/`sitemap.xml` gav ingen
   alternativ, icke-gissande väg runt detta. Gaten stoppade korrekt
   dokumentcrawl (`MEDIUM < HIGH`) - **ingen specialkod skrevs för att
   tvinga fram ett resultat.**
2. **Brf Antennen (negativt kontrollfall):** `Brf.website` är `null`.
   `SearchProvider` är en redan dokumenterad, obudgeterad STUB - ingen
   URL gissades. Ett fristående, tidigare MANUELLT tillagt
   `ExternalSourceCandidate` (`www.brfantennen.se`, kind=BRF_WEBSITE,
   `identityConfidence=MEDIUM`) existerar redan i databasen men
   promoveras ALDRIG automatiskt till `Brf.website` - ett starkare
   negativt kontrollfall än ursprungligen planerat: systemet vägrar
   korrekt att behandla en oconfirmed kandidat som en betrodd
   crawl-startpunkt.
3. **Brf Gamlestadstorget (fungerande referens, tillagd för att bevisa
   att flödet fungerar generellt):** `identityConfidence=VERY_HIGH`
   (organisationsnummer bekräftat på sidan) → gate släpper igenom → 25
   `DocumentCandidate`, 15 klassificerade `ANNUAL_REPORT` (år 2009-2025,
   sammanhängande), 2 Energideklaration (finkategoriserade, ej i
   `suggestedDocumentType`), 1 `ECONOMIC_PLAN`, 1 `BYLAWS`. PDF-
   metadatakontroll (read-only) av 2009 års årsredovisning: HTTP 200,
   `application/pdf`, 32 045 byte, giltig PDF, maskinläsbar text
   bekräftad.

**Databas/schema:** Inga schemaändringar. `DocumentType`-enumen utökades
INTE (se finkategorisering ovan - STOPPA-regeln följdes).

**API:** Inga nya endpoints. Piloten är ett fristående CLI-skript, inte
en del av det körande API:et (samma mönster som BRF-019D/E).

**Frontend/UI:** Inga kodändringar. Befintlig `ExternalSourcesCard` +
"Dokumentupptäckt"-kortet på `/brf/[id]` browserverifierade mot både
Galeasen och Antennen - visar korrekt identitetskonfidens, evidens,
källa och status utan någon ny kod.

**Arkitektur:** Ett genuint nytt, litet orkestreringslager
(`website-discovery-gate.ts`) som kopplar ihop två redan befintliga
pipeliner - inga nya modeller, ingen parallell crawler.

**Datapåverkan:** `ExternalSourceCandidate`/`ExternalSourceCandidateEvidence`/
`ExternalSourceDiscoveryRun`/`DocumentCandidate`/`DocumentCandidateEvidence`/
`DiscoveryRun`/`Source`/`SourceReference`-rader skapades/uppdaterades för
de tre pilot-BRF:erna (avsett). **`Brf` (199), `Document` (3), `Agreement`
(0), `AgreementService` (0) bekräftat OFÖRÄNDRADE** (räknat före/efter i
piloten). Ingen kandidat godkändes/avvisades/importerades. Ingen ny
`Document`-rad. Idempotens verifierad: piloten kördes två gånger för
samtliga tre mål, `ExternalSourceCandidate`/`DocumentCandidate`-antal
identiska efter båda körningarna.

**Tester och verifiering:** 8 nya crawler-tester
(`brf-website.provider.spec.ts`), 5 nya identity-gate-tester
(`website-discovery-gate.spec.ts`), 7 nya URL-normaliseringstester
(`normalize-url.spec.ts`), 6 nya finkategoriseringstester
(utökning av `candidate-scoring.spec.ts`). Full backend-regression:
**724/724 tester gröna** (upp från 698). `tsc --noEmit`/`eslint --fix`/
`nest build` rent. Frontend INTE ändrad, ingen ny frontend-verifiering
behövdes utöver browserverifieringen ovan (som bara bekräftar BEFINTLIG
UI mot ny data).

**Buggar upptäckta:** Inga kodbuggar. En redan existerande, ospecifik
begränsning bekräftades konkret: statisk HTML-crawling kan strukturellt
inte se innehåll på en klientrenderad JS-SPA (Galeasen/SBC:s
"hemsida.sbc.se"-plattform) - detta är INTE unikt för Galeasen och
påverkar sannolikt fler BRF:er hos samma/liknande plattformar.

**Kända begränsningar:**

- Ingen JS-rendering (headless browser) byggd eller planerad i denna
  sprint - skulle vara en betydande ny beroende-/arkitekturinvestering,
  utanför sprintens mandat.
- `SearchProvider` förblir en obudgeterad STUB - en BRF utan känt
  `Brf.website` kan fortsatt inte få en webbplats automatiskt upptäckt.
- Finkategoriseringen (Energideklaration/Stämmoprotokoll/
  Informationsblad/Underhållsplan) lagras bara i fri text (`notes`), inte
  i ett strukturerat, filtrerbart fält - kräver en `DocumentType`-migration
  för att bli en riktig funktion, medvetet inte gjord.
- Piloten testade endast tre BRF:er - se rekommendation i slutrapporten
  för nästa steg innan en ev. bredare körning.

**Nästa rekommenderade steg:** se rekommendation (A/B/C/D) i slutrapporten
till användaren. INGEN skalning till fler BRF:er, ingen ny funktionalitet
byggd automatiskt i denna sprint.

---

### 2026-08-19 — SPRINT BRF-020A2 — Website Rendering Coverage Pilot

**Syfte:** en READ-ONLY mätsprint (INGEN headless browser, INGEN ny
persistent datamodell) för att svara på: hur stor del av de 74 BRF:er som
redan har ett `Brf.website`-värde kan den nuvarande HTTP-baserade
lösningen (SafeHttpClient, ingen JS-körning) faktiskt läsa, och hur stor
del kräver JavaScript-rendering? Direkt uppföljning av BRF-020A:s fynd om
Galeasens webbplats.

**Genomfört:**

- **DEL 1 (population):** 199 `Brf`, **74 med `Brf.website`** (bekräftat
  räknat från databasen, inte antaget), 73 http/1 https, 62 unika
  normaliserade hosts. Två uppenbara dubbletter identifierade (samma
  URL `johanneberg.com` för två olika BRF:er; `hsb.se` delas av 12
  BRF:er). Ingen data ändrad eller skriven tillbaka.
- **Ny, testbar klassificeringsmodul**
  (`website-discovery-classification.ts`): sju primärkategorier
  (STATIC_OR_SSR/JS_RENDERED/REDIRECTED_HOSTED/UNREACHABLE/BLOCKED/
  NON_HTML/UNKNOWN) + `hostingType`/`renderingType` som separata
  dimensioner (§DEL 3 OBS - en omdirigerad OCH JS-renderad sida får
  `primaryCategory=REDIRECTED_HOSTED` men `renderingType=JS_RENDERED`,
  ingen dubbelräkning). Konservativ JS-detektion
  (`detectJsRendering()`): kräver BÅDE tunt textinnehåll (<200 tecken,
  <3 länkar) OCH en igenkänd ramverksmarkör (Angular/React/Next.js/
  Nuxt.js) - ett enda `<script>`-tag på en innehållsrik sida ger ALDRIG
  JS_RENDERED (verifierat med ett eget test). Tunt innehåll UTAN
  ramverksmarkör ger `UNKNOWN`, aldrig en gissning på `STATIC_OR_SSR`.
- **Minimal, additiv utökning av `SafeHttpClient`** (`redirectCount` på
  `SafeFetchResult`, `httpStatus` på `SafeFetchError`) - krävdes för att
  kunna skilja en uttrycklig blockering (401/403/429 → BLOCKED) från ett
  tekniskt fel (5xx/DNS/timeout → UNREACHABLE) utan att duplicera
  HTTP-klienten.
- **Kontrollerad pilot** (`website-rendering-coverage.pilot.cli.ts`):
  återanvänder OFÖRÄNDRAD `external-source-identity.ts` (identitet),
  `website-discovery-gate.ts` (BRF-020A) och `page-content-parser.ts` -
  ingen parallell identitetsalgoritm. Låg concurrency (3) + 250 ms paus
  per arbetare (artighet, delade värdar som hsb.se). Skriver INGEN
  `ExternalSourceCandidate`/`DocumentCandidate`/`Document`/ny
  `DiscoveryRun` - endast en temporär JSON-rapport lokalt.
- **Driftsäkerhetsfynd under körningen (självupptäckt, inte en
  kodbugg i egentlig mening men löst):** en ~10 minuters crawl-fas gör
  INGA databasanrop alls (ren HTTP + i-minnet) - Postgres-anslutningen
  stod därför helt inaktiv och stängdes av en idle-timeout innan
  efter-snapshoten hann köras i den FÖRSTA körningen ("Connection
  terminated unexpectedly"). Löst genom att (1) skriva rå-resultaten
  till disk OMEDELBART efter crawl-fasen, INNAN ytterligare
  databasanrop görs, och (2) tvinga en färsk anslutning
  (`$disconnect()`+`$connect()`) innan efter-snapshoten. Andra
  körningen (efter fixen) slutfördes utan fel på 67,5 sekunder.

**Resultat (74 BRF:er, se fullständig JSON-rapport i
`website-coverage-pilot-logs/`):**

| Teknisk kategori | Antal |
|---|---|
| STATIC_OR_SSR | 52 |
| UNREACHABLE | 14 |
| REDIRECTED_HOSTED | 5 |
| UNKNOWN | 2 |
| NON_HTML | 1 |

**Identitet:** LOW 19, MEDIUM 34, HIGH 15, VERY_HIGH 6. **21 av 74 (28,4 %)
skulle passera website-discovery-gaten** (HIGH/VERY_HIGH) redan idag med
enbart HTTP-hämtning. Ingen konflikt (CONFLICT) hittad.

**Viktigaste enskilda fyndet:** av de 5 `REDIRECTED_HOSTED`-fallen går
**2 till `hemsida.sbc.se`** (samma plattform som Galeasen i BRF-020A) och
1 ytterligare in på `hsb.se`s egen plattform - dvs. delade
förvaltarplattformar är den dominerande, återkommande orsaken till
omdirigering, inte slumpmässiga enskilda domänbyten. **Noll BRF:er hade
JS_RENDERED som PRIMÄR kategori på sin EGEN domän** - all upptäckt
JS-rendering i detta urval hörde till en delad, omdirigerad plattform
(`hemsida.sbc.se`).

**DEL 8 — strukturerat alternativ hittat (dokumenterat, INTE byggt):**
en READ-ONLY-undersökning av `hemsida.sbc.se`s JS-bundlar (läsning av
redan publika `.js`-resurser, ingen inloggning/kringgående) avslöjade
ett fullständigt PUBLIKT, oautentiserat JSON-API:
`GET /api/public/website/configs/{hostNameSlug}` (ingen auth) returnerar
`clientId` + fullständig BRF-metadata (namn, org.nr, adress,
lägenhetsantal, byggår). `GET /api/public/website/documents-with-folders/
{clientId}` (ingen auth) returnerade för Galeasen **exakt de dokument
DEL 6 (BRF-020A) letade efter** - Stadgar, Stämmoprotokoll, samt en
mapp "Årsredovisningar" med `Årsredovisning 2023/2024/2025.pdf` och
riktiga nedladdnings-URL:er. (Den separata `annual-reports`-endpointen
var tom för Galeasen specifikt - plattformens egen
`showAnnualReports: 0`-flagga - men samma dokument fanns ändå i
`documents-with-folders`, vilket bekräftar att BRF-020A:s positiva
kontrollfall FAKTISKT har de kända dokumenten, bara inte nåbara via
sidans HTML.) Ett enskilt nedladdnings-URL-anrop gav HTTP 500
(oklart om genuint fel eller en skyddsmekanism) - utreddes INTE vidare,
i linje med uppdragets förbud mot att kringgå åtkomstkontroll.
**Ingen provider byggd** - endast dokumenterat.

**Databas/schema:** Inga schemaändringar.

**API:** Inga nya endpoints. Fristående CLI-pilot, som BRF-019D/E/BRF-020A.

**Frontend/UI:** Inga ändringar (krävdes inte, sprinten är ren mätning).

**Arkitektur:** Ett nytt, litet, återanvändbart klassificeringslager
(`website-discovery-classification.ts`) - i övrigt ingen ny arkitektur.
Ingen ny provider, ingen headless browser.

**Datapåverkan:** Ingen. Bekräftat identiskt före/efter: `Brf`=199,
`ExternalSourceCandidate`=78, `DocumentCandidate`=448, `Document`=3,
`Agreement`=0, `AgreementService`=0, kanonisk `Brf`-fälthash IDENTISK
(`91f8aa8c393135d8…`). Endast lokala JSON-rapporter skrevs till disk,
ingen databasrad skapades/ändrades.

**Tester och verifiering:** 15 nya tester
(`website-discovery-classification.spec.ts`) - statisk HTML, JS-shell,
omdirigering till hosted plattform (även samtidigt JS-renderad, med
korrekt separerade dimensioner), unreachable (DNS/timeout/5xx), blocked
(403/429/robots.txt), NON_HTML, UNKNOWN, samt det uttryckligen
efterfrågade testet att ett enda `<script>`-tag på en innehållsrik sida
ALDRIG ger JS_RENDERED. Full backend-regression: **739/739 tester
gröna** (upp från 724). `tsc --noEmit`/`eslint --fix`/`nest build` rent.
Frontend ej ändrad.

**Buggar upptäckta:** Se driftsäkerhetsfyndet ovan (idle
databasanslutning under en lång, DB-fri crawl-fas) - löst i piloten
själv. Ingen bugg i produktionskod.

**Kända begränsningar:**

- Endast de 74 redan kända webbplatserna undersöktes - säger inget om
  de 125 BRF:er utan känt `Brf.website`.
- `UNREACHABLE` (14 st) blandar flera olika underliggande orsaker
  (DNS-fel/timeout/5xx) i en och samma kategori - en finare uppdelning
  gjordes inte (utanför sprintens mätbehov).
- SBC-API:ts faktiska filnedladdning kunde inte bekräftas fungera
  (HTTP 500) - ett eventuellt providerbygge måste utreda detta INNAN
  implementation, inte anta att det fungerar.
- Endast EN plattform (SBC) undersöktes på API-nivå (DEL 8) - `hsb.se`s
  egen plattform (som också tog emot en omdirigering i detta urval)
  undersöktes INTE alls i denna sprint.

**Nästa rekommenderade steg:** se rekommendation (A/B/C/D) i
slutrapporten till användaren. INGEN provider byggd, INGEN headless
browser byggd, INGEN skalning.

---

### 2026-08-19 — SPRINT BRF-020A3 — SBC Website & Document Provider Pilot

**Syfte:** avgöra om det HTTP 500-fel som BRF-020A2 lämnade outrett (vid
försök att hämta en dokumentfil via SBC:s publika `documents-with-folders`-
API) kan lösas read-only, utan att kringgå åtkomstkontroll - och om så,
bygga en liten, isolerad `SbcWebsiteProvider` enligt den beslutade
arkitekturen (B: plattformsprovider). Galeasen huvudpilot,
Skintebodalens Brf kontrollfall (det enda andra SBC-hostade fallet i
BRF-020A2:s 74-BRF-underlag).

**Genomfört:**

- **DEL 1 (integrationspunkt):** `DiscoveryProvider`-mönstret (samma som
  `BrfWebsiteProvider`) valt framför `SourceConnector` - den senare tar
  redan hämtad HTML för EN sida och är synkron, medan SBC kräver flera
  sekventiella egna API-anrop (config → clientId → dokumentlista) som
  bara `DiscoveryProvider.discover()` (async, äger sina egna
  `SafeHttpClient`-anrop) stödjer.
- **DEL 2:** bekräftat ur BRF-020A2:s rådata - exakt två SBC-hostade
  BRF:er bland de 74 kända webbplatserna: **Brf Galeasen Linnéstaden**
  och **Skintebodalens Brf** (`http://www.skintebodalen.se` →
  `hemsida.sbc.se/skintebodalens-bostadsrattsforening`).
- **DEL 3/6 (kontraktet, live-verifierat):** `GET /api/public/website/
  configs/{slug}` (öppen robots.txt) returnerar `clientId`, `clientName`,
  `loginUrl` samt `summary.clientInfo` (org.nr/adress/zip/ort).
  **Rotorsaken till HTTP 500 hittad:** SBC:s egen Angular-frontend
  (`main-*.js`, redan publik statisk resurs) slår ihop den relativa
  `downloadUrl`:n från `documents-with-folders`-API:et med
  `downloadBaseUrl = "//" + config.loginUrl` - INTE med värden man
  hämtade config/dokumentlistan från. För Galeasen/Skintebodalen är
  `loginUrl = "hemma.sbc.se"`, en HELT ANNAN värd än `hemsida.sbc.se`.
  Test mot rätt värd gav **HTTP 200** för båda BRF:erna, utan cookie/
  session. **DEL 6-status: LÖST.**
- **Viktigt kompletterande fynd:** `hemma.sbc.se/robots.txt` har
  `Disallow: /*` med bara tre `Allow`-undantag (`/kundportal/offert`,
  `/kundportal/login`, `/avisering`) - nedladdningssökvägen ingår INTE.
  Mekanismen FUNGERAR tekniskt, men värden har uttryckligen bett
  automatiserade agenter avstå från just den sökvägen. `SbcWebsiteProvider`
  pratar därför ENDAST med `hemsida.sbc.se` (öppen robots.txt) - den
  hämtar/lagrar bara nedladdnings-URL:en som METADATA, precis som
  `BrfWebsiteProvider` aldrig laddar ner PDF:en vid upptäckt. En separat
  bugg noterades: den delade `robots-txt.ts`-tolkaren förstår inte
  `Disallow: /*` som wildcard (behandlar det som en bokstavlig prefix som
  aldrig matchar en riktig sökväg) - INTE fixad i denna sprint (utanför
  scope), flaggad som känd begränsning.
- **DEL 4/5/7 (identitet + filverifiering, Galeasen):** SBC:s
  `identifier` (`7696055214`) matchar lokal `Brf.organisationNumber`
  (`769605-5214`) exakt efter normalisering; adress ("Fjärde
  Långgatan 19") och ort ("Göteborg") matchar också exakt. En riktig
  årsredovisning (2023) hämtades read-only: giltig PDF (`%PDF-1.3`,
  4,2 MB), maskinläsbar text, innehåller själva org.numret
  "769605-5214" i dokumentet. 3 årsredovisningar hittade (2023/2024/2025),
  14 filer i 4 mappar + 3 fristående filer (17 totalt).
- **DEL 8 (kontrollfall Skintebodalens Brf):** samma mönster generellt
  bekräftat - `identifier`/adress/ort matchar lokal `Brf` exakt, en
  Stadgar-PDF hämtades read-only (giltig `%PDF-1.7`, maskinläsbar text,
  innehåller föreningens namn). Inga årsredovisningar publicerade för
  detta fall (bara Stadgar/Fullmakt/Ansökningsmall/Trivselregler) - en
  legitim skillnad i vad föreningen valt att publicera, inte ett fel.
- **DEL 9-11 (providern byggd):** `SbcWebsiteProvider`
  (`document-discovery/providers/sbc-website.provider.ts`), registrerad i
  `providers.module.ts`. Rent, testbart kontraktslager
  (`sbc-contract.ts`: URL-igenkänning/slug-extraktion/defensiv
  JSON-parsing/URL-sammanslagning - inget nätverk) och ett rent
  identitetslager (`sbc-identity.ts`, samma konservativa
  exakt-matchning-princip som `external-source-identity.ts`). Ny
  `DiscoveryMethod.SBC` (additivt enum-värde, egen migration). Dokument
  klassificeras med BEFINTLIG logik (`detectDocumentType`/
  `detectFineDocumentCategory`, nu exporterade för återanvändning) mot
  mapp-/filnamn - inga nya `DocumentType`-medlemmar.
- **`identity.ts` utökad additivt:** `STRUCTURED_ORGANISATION_NUMBER`/
  `STRUCTURED_NAME_MATCH` (redan definierade i schema.prisma för BRF-019B
  men aldrig konsumerade av `computeIdentityConfidence()`) räknas nu på
  samma tillitsnivå som `..._IN_DOCUMENT`-varianterna, eftersom SBC:s
  config-API är en strukturerad, enskild-tenant-källa (inte fritext som
  kan nämna flera BRF:er). Rent additivt - alla befintliga tester
  oförändrade, 4 nya tester tillagda.
- **DEL 12/13/14/17 (persistenspilot, ENDAST Galeasen):** körde den
  RIKTIGA, oförändrade `DocumentDiscoveryService.runDiscovery()` två
  gånger mot Galeasen. **17 `DocumentCandidate` skapade** (3
  `VERY_HIGH`-konfidens årsredovisningar, resten `HIGH`). Idempotent:
  identiska rad-id:n/URL:er båda körningarna. `PdfIdentityInspector`
  (befintlig, oförändrad kod som annars hämtar PDF-bytes utan egen
  robots-kontroll) blockerades pilot-lokalt mot `hemma.sbc.se` (se
  robots.txt-fyndet ovan) - identiteten byggs ändå upp till `VERY_HIGH`
  helt från SBC:s strukturerade config-data. Skintebodalens Brf kördes
  ALDRIG genom `runDiscovery()` i denna pilot (kontrollfallet verifierades
  enbart read-only i DEL 8).

**Databas/schema:** en migration
(`20260819153931_add_sbc_discovery_method`): `ALTER TYPE "DiscoveryMethod"
ADD VALUE 'SBC'`. Rent additivt. (Obs: `prisma migrate dev` upptäckte
FÖREXISTERANDE, orelaterad indexdrift på `document_text`/`supplier`/
`supplier_alias` (saknade GIN/trigram-index för fulltextsökning) och
föreslog `migrate reset` - detta avvisades och migrationen applicerades
istället manuellt via `prisma db execute` + `migrate resolve --applied`,
utan att röra den befintliga driften. Den förexisterande driften kvarstår
olöst - se Kända begränsningar.)

**API:** Inga nya HTTP-endpoints. `SbcWebsiteProvider` körs som en av flera
`DiscoveryProvider`:s inom befintlig `DocumentDiscoveryService.runDiscovery()`.

**Frontend/UI:** Inga ändringar (krävdes inte).

**Arkitektur:** Ny provider (`SbcWebsiteProvider`) + två nya rena moduler
(`sbc-contract.ts`, `sbc-identity.ts`) i `document-discovery/providers/`.
`identity.ts` utökad additivt (se ovan). `candidate-scoring.ts`s
`detectDocumentType` exporterad (var tidigare modulintern). Ny
`DiscoveryMethod.SBC`. Ingen ny provider-arkitektur i övrigt, ingen
headless browser.

**Datapåverkan:** DocumentCandidate +17 (samtliga Galeasen, `status:
PENDING`, väntar på mänsklig granskning). Bekräftat OFÖRÄNDRAT:
`Brf`=199, `Document`=3, `ExternalSourceCandidate`=78, `Agreement`=0,
`AgreementService`=0, kanonisk `Brf`-fälthash IDENTISK
(`91f8aa8c393135d8…`). Inga andra BRF:er (särskilt inte Skintebodalens
Brf) fick nya kandidater av denna pilot.

**Tester och verifiering:** 39 nya tester (`sbc-contract.spec.ts`,
`sbc-identity.spec.ts`, `sbc-website.provider.spec.ts`, samt 4 nya i
`identity.spec.ts` för de utökade STRUCTURED_*-nivåerna) - fiktiva
testdomäner/organisationsnummer genomgående, INGA Galeasen-specialfall.
Full backend-regression: **778/778 tester gröna** (upp från 739).
`prisma validate`/`tsc --noEmit`/`eslint --fix`/`nest build` rena.
Frontend ej ändrad.

**Buggar upptäckta:** (1) HTTP 500 vid SBC-dokumenthämtning - löst, se
ovan (fel bas-URL, inte ett serverfel). (2) `robots-txt.ts` tolkar inte
`Disallow: /*`-wildcarden korrekt (behandlas som en bokstavlig prefix som
aldrig matchar) - identifierad men INTE fixad (utanför scope, ingen
produktionskod förlitar sig på den för SBC eftersom
`SbcWebsiteProvider` aldrig anropar `hemma.sbc.se`). (3) Förexisterande
databasdrift (saknade index på `document_text.search_vector`/
`supplier.name`/`supplier_alias.alias`) upptäckt vid migrationsförsök -
INTE orsakad av denna sprint, INTE åtgärdad (utanför scope, kräver ett
eget beslut om hur/när dessa index ska återskapas).

**Kända begränsningar:**

- Faktisk filnedladdning (produktionsflödet `approveAndImport()`) är INTE
  kopplad till SBC - den skulle idag misslyckas dubbelt: dels
  content-type-mismatch (`application/octet-stream` vs krävt
  `application/pdf`), dels robots.txt-frågan ovan. En framtida sprint som
  vill importera SBC-dokument på riktigt måste lösa båda.
- `robots-txt.ts`s wildcard-tolkningsbugg (se ovan) kvarstår i den delade
  modulen - påverkar potentiellt ANDRA befintliga/framtida providers som
  litar på `isAllowed()` mot en värd med `Disallow: /*`-stil-regler.
- Förexisterande GIN/trigram-indexdrift på tre tabeller kvarstår olöst.
- Endast två SBC-hostade BRF:er fanns i BRF-020A2:s 74-BRF-underlag -
  providern är byggd generellt (ingen hårdkodning), men verklig
  populationsbredd är obekräftad utanför dessa två.

**Nästa rekommenderade steg:** se rekommendation i slutrapporten till
användaren. INGEN skarp granskning/import av de 17 kandidaterna gjord i
denna sprint - de väntar i `/documents/candidates`.

---

### 2026-08-19 — SPRINT BRF-020A4 — SBC Import Safety & Public Data Boundary

**Syfte:** avsluta SBC-spåret med ett säkert, generellt beslut om vad som
får hämtas automatiskt från SBC:s publika API kontra vad som blockeras av
källans egen robots-policy - och fixa de två generella (icke-SBC-
specifika) buggar som BRF-020A3 identifierade men inte åtgärdade
(robots.txt-wildcard-tolkning, `application/octet-stream`-PDF-hantering).

**Genomfört:**

- **DEL 1/2 (public data boundary, live-verifierat):** utöver de två
  redan kända endpointsen (`configs/{slug}`, `documents-with-folders/
  {clientId}`) hittades OCH live-verifierades (läsning av SBC:s publika
  Angular-bundle + faktiska anrop) fyra ytterligare publika, oautentiserade
  endpoints: `hero/{clientId}` (marknadsföringstext+bild),
  `images/{clientId}` (fastighetsbilder), `news/{clientId}` (medlems-
  nyheter), `annual-reports/{clientId}` (en SEPARAT årsredovisningslista).
  **Viktigt fynd:** Skintebodalens Brf har `showAnnualReports: 1` och
  FAKTISKT 3 årsredovisningar (2023-2025, signerade) via just denna
  separata endpoint - `SbcWebsiteProvider` (BRF-020A3) frågar bara
  `documents-with-folders` och missade dem helt. Dokumenterat som en
  känd täckningslucka (se nedan), INTE åtgärdat i denna sprint (§DEL 1:
  "implementera inte automatiskt allt"). `images`/`hero` använder en
  ANNAN bas-URL-mekanism (`configService.portalUrl`, från en separat,
  oidentifierad delad konfigurationskälla) - medvetet INTE gissad/utredd
  vidare.
- **DEL 2 (hemsida vs hemma):** `hemsida.sbc.se` = den publika Angular-
  SPA:n + samtliga metadata-API:er (robots.txt helt öppen). `hemma.sbc.se`
  = den faktiska filvärden (`config.loginUrl`) samt en inloggad
  medlemsportal (`/kundportal/*`) - robots.txt disallowar allt utom tre
  specifika `/kundportal/*`- och `/avisering`-sökvägar; dokument-
  nedladdningssökvägen ingår INTE i undantagen.
- **DEL 3 (robots.txt-buggen, LÖST):** `RobotsTxtRules` skrevs om för att
  korrekt hantera `*`-wildcard, `$`-slutankare och Allow/Disallow-
  prioritering efter LÄNGSTA matchande mönster (Google/de-facto-standard,
  Allow vinner vid oavgjort) - istället för att bara behandla `Disallow`
  som en bokstavlig prefix och ignorera `Allow` helt. Ny hjälpfunktion
  `isUrlAllowedByRobots()` för engångskontroll av en specifik URL.
  12 nya tester (`robots-txt.spec.ts`, fiktiva mönster). Live-verifierat
  mot både `hemma.sbc.se` (blockerad) och `hemsida.sbc.se` (tillåten).
- **DEL 4 (PDF-detektion, LÖST):** `pdf-validation.ts` skiljer nu på
  `application/pdf` (specifik, betrodd typ) och `application/octet-
  stream` (generisk "ingen typ deklarerad"-signal, godkänns OM magic
  bytes bekräftar `%PDF-`) kontra en KONKRET annan mimetype (t.ex.
  `image/png`, alltid avvisad oavsett innehåll). Ny delad konstant
  `PDF_FETCH_ALLOWED_CONTENT_TYPE_PREFIXES` används av BÅDE
  `approveAndImport()` och `PdfIdentityInspector` (tidigare hårdkodat
  `['application/pdf']` på båda ställena, vilket hade blockerat en
  SBC-PDF redan vid själva HTTP-hämtningen).
- **DEL 5 (importpolicy, implementerad):** `approveAndImport()` och
  `PdfIdentityInspector.inspect()` kontrollerar nu `isUrlAllowedByRobots()`
  INNAN någon fil hämtas - generellt för ALLA `discoveryMethod`, inte bara
  SBC. Ett blockerat importförsök ger ett tydligt `ROBOTS_DISALLOWED`-fel,
  sätter kandidaten till `FAILED` med en läsbar `notes`-rad - INGEN ny
  databaskolumn/migration (status härleds live vid importförsöket, exakt
  som uppdraget efterfrågade).
- **DEL 6 (minimal UX):** `/documents/candidates` visar nu en liten,
  informativ varningstext ("⚠ Ej garanterad auto-hämtning") för
  kandidater med `discoveryMethod=SBC` som ännu inte importerats - utan
  att göra något nytt nätverksanrop i UI:t. Reaktivt fel (redan befintlig
  mekanism) visar backendens exakta `ROBOTS_DISALLOWED`-meddelande om ett
  godkännande ändå misslyckas. `DiscoveryMethod`-typen i frontend fick
  de saknade värdena `BOLAGSVERKET`/`SBC` tillagda (annars renderades
  SBC-kandidaternas källetikett som `undefined`).
- **DEL 7/8 (live-verifiering mot RIKTIGA BRF:er, inte bara mockar):**
  ett verkligt `approveAndImport()`-anrop mot en existerande Galeasen-
  kandidat (Årsredovisning 2023, från BRF-020A3) blockerades korrekt
  (`ROBOTS_DISALLOWED`, status→`FAILED`, **0 nya Document-rader**,
  `Document`-radantal identiskt 3→3 verifierat). `isUrlAllowedByRobots()`
  verifierad live mot BÅDE Galeasens och Skintebodalens riktiga
  `hemma.sbc.se`-nedladdningslänkar (båda blockerade) samt Galeasens
  `hemsida.sbc.se`-metadata-endpoints (båda tillåtna) - samma policy,
  ingen Galeasen-specialkod.
- **DEL 9 (klassificering av ytterligare SBC-data, endast rapporterat):**
  se slutrapporten till användaren för fullständig A/B/C/D-klassificering
  av samtliga observerade fält (org.nr/namn/adress → IDENTITY;
  fastighetsbeteckning, lägenhetsyta, byggår, "om föreningen"/styrelse-
  sidor, bilder, nyheter → ENRICHMENT; documents-with-folders/annual-
  reports → DOCUMENT METADATA; interna SBC-id:n/UI-flaggor → IGNORE).
  Ingen automatisk `Brf`-uppdatering gjord eller föreslagen som kod.

**Databas/schema:** Inga schemaändringar (ingen migration - `DEL 5`
löstes uttryckligen UTAN en ny kolumn, per uppdragets instruktion).

**API:** Inga nya HTTP-endpoints. `approveAndImport()`s felbeteende
ändrat (nytt, tydligare `ROBOTS_DISALLOWED`-fel för en delmängd fall som
tidigare antingen skulle ha misslyckats med ett annat fel eller - för
`application/octet-stream`-PDF:er - felaktigt avvisats som "fel mimetype"
även när hämtningen väl lyckats).

**Frontend/UI:** `/documents/candidates`: ny varningstext för SBC-
kandidater (se DEL 6). `DiscoveryMethod`-typ/etiketter kompletterade.

**Arkitektur:** `robots-txt.ts` omskriven med korrekt wildcard-semantik
(generellt, används av alla providers som respekterar robots.txt).
`pdf-validation.ts` fick en ny, generell "PDF-kompatibel mimetype"-
kategori. Ny delad `isUrlAllowedByRobots()`-hjälpfunktion konsumeras av
`approveAndImport()` OCH `PdfIdentityInspector` - samma policy på båda de
ställen där en upptäckt fil faktiskt hämtas.

**Datapåverkan:** `Brf`=199 (hash **bekräftat identisk**,
`91f8aa8c393135d8…`, mot BRF-020A3:s baseline), `Document`=3,
`DocumentCandidate`=465 (radantal OFÖRÄNDRAT - men **en (1) Galeasen-
kandidatrad** ändrade avsiktligt status `PENDING`→`FAILED` som en direkt,
förväntad effekt av DEL 7:s LIVE-importverifiering mot en riktig
kandidat - ingen ny/raderad rad, notes uppdaterad med en tydlig
förklaring), `ExternalSourceCandidate`=78, `Agreement`/
`AgreementService`=0. Ingen ny discovery-körning gjord i denna sprint.
(OBS: en första hash-jämförelse via en rå `pg`-klient gav felaktigt ett
AVVIKANDE värde - visade sig vara ett verktygsartefakt i typserialisering,
inte en verklig ändring; bekräftat genom att räkna om via samma
Prisma-baserade metod som BRF-020A3 använde, vilket gav exakt samma hash.)

**Tester och verifiering:** 22 nya/ändrade tester
(`robots-txt.spec.ts`: 12 nya · `pdf-validation.spec.ts`: 5 nya/omskrivna
· `document-discovery.integration.spec.ts`: 3 nya · `sbc-website.
provider.spec.ts`: 1 ny). Full backend-regression: **802/802 tester
gröna** (upp från 790). `prisma validate`/`tsc --noEmit`/`eslint --fix`/
`nest build` rena (backend+frontend). Frontend: `tsc --noEmit`/`eslint`/
`next build` rena.

**Buggar upptäckta:** robots.txt-wildcardbuggen (identifierad i BRF-020A3,
LÖST här) och `application/octet-stream`-PDF-avvisningen (samma ursprung,
LÖST här). Inga nya buggar upptäcktes utöver dessa två redan kända.

**Kända begränsningar:**

- `SbcWebsiteProvider` frågar fortfarande bara `documents-with-folders` -
  BRF:er med `showAnnualReports: 1` (som Skintebodalens Brf) får INTE sina
  årsredovisningar upptäckta via den separata `annual-reports`-endpointen.
  Medveten lucka, ej åtgärdad (utanför denna sprints scope).
- `images`/`hero`-endpointernas bas-URL-mekanism (`configService.
  portalUrl`) är oidentifierad/overifierad - ingen kod förlitar sig på
  den, men den är heller inte dokumenterad fullt ut.
- Automatisk filhämtning för SBC-dokument är och förblir blockerad
  (robots.txt) - detta är nu en MEDVETEN, verifierad policy, inte en
  bugg. En människa kan fortfarande öppna dokumentlänken manuellt i sin
  egen webbläsare (robots.txt gäller automatiserade agenter, inte en
  enskild mänsklig klick).

**Nästa rekommenderade steg:** se rekommendation i slutrapporten till
användaren.

---

### 2026-08-19 — SPRINT BRF-020B — SCB/Bolagsverket Statistical Data Discovery

**Syfte:** ren, READ-ONLY datadiscovery-sprint (INGEN kod-/UI-leverans till
produkten) för att live-verifiera vilka officiella data (SCB, Bolagsverket)
som faktiskt kan hämtas maskinellt, som underlag för en framtida
STATISTIK-sida (BRF-020C). Ingen STATISTIK-sida byggd i denna sprint.

**Genomfört (sammanfattning - fullständiga siffror i slutrapporten till
användaren):**

- **SCB PxWebApi v2** (lanserad okt 2025) live-inventerat via dess
  officiella OpenAPI-spec (`statistikdatabasen.scb.se/api/v2/swagger/v2/
  swagger.json`), inte gissat från gamla blogginlägg. Bas-URL, samtliga
  endpoints (`/tables`, `/tables/{id}/metadata`, `/tables/{id}/data`,
  `/codelists/{id}`, `/config` m.fl.), och LIVE-verifierade gränser via
  `/config`: max 150 000 celler/anrop, max 30 anrop/10 sek, CC0-licens,
  json-stat2 standardformat.
- **Kommunkoder live-verifierade** via en riktig tabells metadata:
  Göteborg=1480, Mölndal=1481, Partille=1402.
- **Live datapilot** mot tre riktiga SCB-tabeller för samtliga tre
  kommuner: bostadsbestånd per upplåtelseform (TAB824, år 1990-2025),
  byggnadsperiod (TAB822, år 2013-2025), folkmängd (TAB6646/TAB6030, år
  2025 senast). Verkliga siffror hämtade och verifierade (se
  slutrapporten).
- **Officiell BRF-population (DEL 3/12, den viktigaste frågan):**
  **DELVIS.** Ingen SCB Statistikdatabasen-tabell ger "antal BRF per
  kommun" direkt. `Juridisk form 53 = Bostadsrättsföreningar` bekräftat
  i SCB:s Företagsregister-variabelbeskrivning (kommunnivå finns där) -
  men API:t kräver en certifikatbaserad kundregistrering (gratis sedan
  2025-06-26, men INTE en öppen, direkt-anropbar tjänst) - INTE
  verifierat live i denna sprint. Taxeringsenheter ägda av
  "bostadsrättsförening" (SCB TAB402/TAB403) finns men ENDAST på
  LÄN-nivå och mäter FASTIGHETER, inte FÖRENINGAR - fel populationstyp
  och fel geografisk upplösning för denna fråga.
- **Bolagsverkets API (DEL 11): LIVE-verifierat, NEJ.** `GET /organisationer`
  mot produktions-API:et gav **HTTP 405 Method Not Allowed** (2
  read-only-sonderingar, ingen POST). Bekräftar att API-kontraktet
  ENDAST stödjer uppslag av ETT känt organisationsnummer via `POST
  /organisationer` - ingen listning/filtrering/bulkpopulation/total
  counts.
- **Bostadsmarknad/priser (DEL 9):** SCB har INGEN andrahandsmarknads-
  prisstatistik för bostadsrätter (fastighetsprisstatistik finns bara
  för småhus/lagfartsbaserad äganderätt). SCB har en smal, annan
  statistik: pris/lägenhet för NYPRODUCERADE bostadsrätter (TAB1634/
  TAB1661) - ska inte förväxlas med allmän prisutveckling.
- **Bolagsverkets nedladdningsbara bulkfiler:** bot-blockerade (CAPTCHA)
  för dokumentationsläsning - konsekvent med tidigare sprintars fynd
  (BRF-019B).

**Databas/schema:** Inga schemaändringar, ingen migration.

**API:** Inga nya HTTP-endpoints i BRF-Portalen. Två nya, fristående
read-only pilotskript (`bolagsverket/pilot/bolagsverket-population-
search-probe.pilot.cli.ts`, `document-discovery/pilot/brf-hash-check.
pilot.cli.ts`) - inga produktionsvägar ändrade.

**Frontend/UI:** Inga ändringar.

**Arkitektur:** Inget byggt - se DEL 18 i slutrapporten för en REKOMMENDATION
(ej implementerad) om hur en framtida STATISTIK-sida bör hämta/cacha data.

**Datapåverkan:** Ingen. Bekräftat identiskt före/efter: `Brf`=199 (hash
identisk, `91f8aa8c393135d8…`), `BrfCandidate`=146, `Document`=3,
`DocumentCandidate`=465, `Agreement`/`AgreementService`=0.

**Tester och verifiering:** Ingen ny produktionskod att testa (endast
research + två fristående, manuellt körda pilotskript). `tsc --noEmit`/
`eslint --fix`/`nest build` rena för de två nya skripten.

**Buggar upptäckta:** Inga.

**Kända begränsningar:** se DEL 12/DEL 9 ovan - ingen fulltäckande
officiell BRF-populationskälla identifierad; SCB Företagsregister-API:et
(troligen bästa kandidaten) kräver en certifikatansökan som inte
genomfördes i denna sprint.

**Nästa rekommenderade steg:** se rekommendation i slutrapporten till
användaren. INGEN STATISTIK-sida byggd.

---

### 2026-08-19 — SPRINT BRF-020B2 — SCB Företagsregister: Officiell BRF-population per kommun

**Syfte:** besvara EN fråga - kan SCB Företagsregister ge ett officiellt,
maskinläsbart antal bostadsrättsföreningar (juridisk form 53) per kommun?
Ren dokumentationsanalys - INGEN kod skriven, INGET nätverksanrop mot
Företagsregistret (åtkomst saknas, se nedan).

**Genomfört:**

- **DEL 2 (befintlig åtkomst):** sökte igenom `.env`/`.env.example`/
  källkoden - **inga** SCB Företagsregister-credentials eller certifikat
  hittades. `Configuration usable: NO`. Nätverksdelen mot detta API
  stoppades därför helt, per uppdraget.
- **DEL 1 (officiell dokumentation):** hämtade och läste SCB:s egen
  "Variabelbeskrivning API - SCB:s allmänna företagsregister" (PDF,
  scb.se/contentassets/.../variabelbeskrivning-api.pdf) - en
  auktoritativ datamodellsbeskrivning, INTE en teknisk REST-integrations-
  guide (den senare ges först efter registrering hos scbforetag@scb.se).
  Bekräftat: gratis sedan 2025-06-26, certifikatbaserad autentisering,
  max 2000 rader/anrop, 10 anrop/10 sek.
- **DEL 4 (juridisk form 53):** bekräftat exakt i SCB:s egen kodlista:
  "53 Bostadsrättsföreningar" (variabeln finns på företagsnivå,
  uppdateras veckovis av Skatteverket).
- **DEL 5 (VIKTIGASTE FYNDET - geografibegreppet):** SCB Företagsregister
  har TVÅ SEPARATA kommunbegrepp, uttryckligen korsrefererade i
  källdokumentet ("Se även Säteskommun"):
  1. **Säteskommun** (företagsnivå) - den juridiska enhetens registrerade
     säte. Samma risk som Bolagsverkets postadress (kan vara en
     förvaltares/c/o-adress).
  2. **Kommun** (arbetsställenivå) - "den kommun där arbetsstället är
     beläget", en FYSISK plats-uppgift, inte adressbaserad i samma
     bemärkelse. "Alla företag har minst ett arbetsställe" - men om detta
     defaultarbetsställe för en anställningslös BRF verkligen får en
     korrekt fastighetsadress kunde INTE verifieras utan åtkomst.
- **DEL 12 (aktiv/inaktiv, andra viktiga fyndet):** SCB:s `Företagsstatus`
  (verksam/ej verksam) definieras via momsregistrering, F-skatt eller
  arbetsgivarregistrering - en HELT NORMAL, fungerande BRF (inga
  anställda, ingen momspliktig verksamhet) skulle sannolikt klassas som
  `Företagsstatus=0/9` ("aldrig/ej verksam") TROTS att den är en riktig,
  aktiv förening. Ett separat fält `Status hos Bolagsverket` (0=
  Normalläge, plus konkurs-/likvidationskoder) är den juridiskt
  relevanta statusindikatorn - ska INTE blandas ihop med `Företagsstatus`.
- **DEL 3 (ACCESS_REQUIRED):** konkret ansökningschecklista sammanställd
  (kontakt scbforetag@scb.se, vilka uppgifter som krävs, vilken
  auth-form) - se slutrapporten till användaren.

**Databas/schema:** Inga ändringar. **API:** Inga nya endpoints. **Frontend/UI:**
Inga ändringar. **Arkitektur:** Ingen kod skriven denna sprint (ren
dokumentationsanalys).

**Datapåverkan:** Ingen. Bekräftat identiskt: `Brf`=199 (hash identisk),
`BrfCandidate`=146, `Document`=3, `DocumentCandidate`=465, `Agreement`/
`AgreementService`=0.

**Tester och verifiering:** Ej tillämpligt - noll kodrader ändrade.

**Buggar upptäckta:** Inga.

**Kända begränsningar:** Resultatklassificering `ACCESS_REQUIRED` (C) -
även efter en beviljad certifikatansökan kvarstår en overifierad fråga:
om `Kommun`(arbetsställenivå) faktiskt speglar BRF:ens riktiga
fastighetsadress eller bara ett registreringsdefault - kräver ett
stickprov mot riktiga data.

**Nästa rekommenderade steg:** se rekommendation i slutrapporten till
användaren.

---

### 2026-08-19 — SPRINT BRF-020C — STATISTIK v1: SCB Snapshots & ny Statistik-sida

**Syfte:** bygga en ny "STATISTIK"-huvudsektion som kombinerar redan
live-verifierad officiell SCB-statistik (server-side snapshots, ALDRIG
live-frågad från frontend) med BRF-Portalens egna siffror, för Göteborg,
Mölndal och Partille - utan att invänta SCB Företagsregister-åtkomst
(BRF-020B2: `ACCESS_REQUIRED`) och utan att visa någon officiell
BRF-population per kommun eller någon täcknings-%.

**Genomfört:**

- Ny generisk (ej SCB-specifik) modell `OfficialStatisticSnapshot` med en
  äkta idempotent unik nyckel (`source, sourceTable, metric, geographyCode,
  period, breakdown`) - `breakdown` medvetet `String @default("")`, ALDRIG
  nullable, eftersom Postgres NULL≠NULL annars tyst skulle bryta
  idempotensen för mått utan underkategori.
- Isolerad `ScbStatisticsClient` (`backend/src/statistics/scb/`) mot
  SCB PxWebApi v2, med samma retry/backoff/rate-limit-mönster som
  `BolagsverketHttpClient` (återanvänder `RateLimiter`/`Clock` direkt).
- Fyra mått importerade och verifierade: `POPULATION` (TAB628),
  `DWELLINGS_TOTAL` och `DWELLINGS_TENURE_BRF` (TAB824),
  `DWELLINGS_BY_BUILDING_PERIOD` (TAB822, med lokal summering över
  `Hustyp` eftersom SCB:s server-side dimensionsaggregering visade sig
  inkonsekvent mellan tabellerna - dokumenterat i kod). Ett femte,
  DERIVED mått `TENURE_BRF_SHARE` (andel bostadsrätt) beräknas lokalt av
  `computeTenureBrfShare()` från två redan hämtade snapshots, uttryckligen
  märkt `isDerived: true` med en förklarande `definition`, och returnerar
  `null` (aldrig en gissning) om perioderna skiljer sig eller nämnaren
  är noll.
- `ScbRefreshService`: manuell refresh (ingen schemaläggning i v1),
  transaktion PER metric så att ett misslyckande i en SCB-tabell aldrig
  påverkar de andra och ALDRIG raderar/nollställer en tidigare giltig
  rad (stale-fallback verifierat i test). SCB:s "Cell Key Method"-
  metodbrottsnotering (kontrollerat brus från 2025, sekretesskydd) bevaras
  som metadata i `dimensions.scbNote`.
- Read-only API (`StatisticsController`): `POST /statistics/refresh/scb`,
  `GET /statistics/overview`, `GET /statistics/municipalities`,
  `GET /statistics/municipalities/:code` (404 för okänd kod),
  `GET /statistics/timeseries`. Frontend känner aldrig till SCB:s
  tabell-id:n eller json-stat2-formatet.
- Portalens EGNA siffror (`Brf`/`BrfCandidate`/`Document`/
  `DocumentCandidate`, filtrerat på kommun) visas i ett separat
  `portal`-block, ALDRIG blandat med `scb`-blocket och ALDRIG presenterat
  som täckningsgrad mot en extern population.
- Ny frontend-sida `/statistics`: kommunväljare (Alla/Göteborg/Mölndal/
  Partille), jämförelsekort, två beroendefria SVG-linjediagram
  (`LineChart.tsx`: bostadsbeståndets utveckling; andel bostadsrätt över
  tid) och ett SVG-stapeldiagram (`BarChart.tsx`: bostäder efter
  byggnadsperiod, med en förklarande fotnot om den kända, förväntade
  mindre avvikelsen mot `DWELLINGS_TOTAL` eftersom TAB822 saknar
  kategorin `SPEC` som TAB824 har) - medvetet INGEN ny
  diagram-biblioteksberoende (projektet hade sedan tidigare inga
  chart-paket alls). Källmärkning (`Källa: SCB (TAB…) · hämtad …`) på
  varje kort/diagram.
- Testsvit: rena enhetstester för json-stat2-hjälpfunktionerna och
  `computeTenureBrfShare`, plus integrationstester för
  `ScbRefreshService`/`StatisticsService` mot en FIXTUR-konfiguration med
  påhittade tabell-id:n OCH en påhittad kommunkod - `ScbRefreshService`
  fick därför injicerbara (`@Optional()`) `metricTables`/`municipalities`-
  parametrar specifikt för att förhindra att en testkörning någonsin kunde
  skriva över de riktiga, live-verifierade snapshotraderna (en verklig
  risk som upptäcktes och åtgärdades under sprinten, innan den hann
  orsaka skada). Inget nytt frontend-testramverk introducerades (projektet
  hade inget sedan tidigare) - verifierat istället genom grundlig
  manuell webbläsarverifiering.

**Databas/schema:** migration
`20260819195158_brf_020c_official_statistic_snapshot` - ny modell
`OfficialStatisticSnapshot`, nya enums `OfficialStatisticGeographyType`
och `OfficialStatisticMetric`.

**API:** `POST /statistics/refresh/scb`, `GET /statistics/overview`,
`GET /statistics/municipalities`, `GET /statistics/municipalities/:code`,
`GET /statistics/timeseries` (samtliga nya, se ovan).

**Frontend/UI:** ny sida `/statistics` samt ny navigationslänk "Statistik"
i sidomenyn (Dashboard/`/` orörd).

**Arkitektur:** `StatisticsModule` speglar det befintliga enkla
controller+service-mönstret (som `DashboardModule`); `ScbStatisticsClient`
speglar `BolagsverketHttpClient`s isolerade klient-mönster. Inga nya
externa beroenden.

**Datapåverkan:** 789 NYA rader skapades i den nya tabellen
`official_statistic_snapshot` (105 POPULATION + 108 DWELLINGS_TOTAL +
108 DWELLINGS_TENURE_BRF + 468 DWELLINGS_BY_BUILDING_PERIOD) via en skarp
SCB-refresh. Verifierat OFÖRÄNDRAT: `Brf`=199, `BrfCandidate`=146,
`Document`=3, `DocumentCandidate`=465, `Agreement`/`AgreementService`=0 -
ingen befintlig BRF-data skapades, ändrades eller raderades.

**Tester och verifiering:** hela backend-testsviten (79 test suites,
823 tester) passerar; `tsc --noEmit`, `eslint` (backend och frontend) och
`next build`/`nest build` rena. Skarp SCB-refresh körd två gånger - andra
körningen idempotent (0 nya, 0 uppdaterade, 789 oförändrade). Samtliga
siffror för Göteborg/Mölndal/Partille jämförda mot BRF-020B:s tidigare
live-verifierade facit och matchar exakt (t.ex. Göteborg: 613 278
invånare, 312 429 bostäder, 95 139 bostadsrätter, 30,5 % andel).
Webbläsarverifierat: `/statistics` renderar korrekt med jämförelsekort,
diagram och källmärkning för alla tre kommuner.

**Buggar upptäckta:** en verklig datakorruptionsrisk i testsviten
upptäcktes och åtgärdades INNAN den kunde köras mot skarp data -
`ScbRefreshService` hårdkodade ursprungligen de riktiga kommunkoderna
även när en fiktiv tabellkonfiguration injicerades i testet, vilket
skulle ha kunnat skriva över de riktiga snapshotraderna. Åtgärdat genom
att göra även `municipalities` injicerbar, med en helt fiktiv kommunkod
i testsviten.

**Kända begränsningar:** responsivitet på mobil verifierades via
kod-/CSS-granskning (samma responsiva mönster som Dashboard) - ett
verktygsbegränsning i webbläsarautomatiseringen förhindrade en riktig
mobil-viewport-skärmdump under denna sprint. Inget frontend-
testramverk introducerat (medvetet scope-beslut, se ovan). Ingen
officiell BRF-population per kommun visas ännu (kvarstår
`ACCESS_REQUIRED`, se BRF-020B2).

**Nästa rekommenderade steg:** ansöka om SCB Företagsregister-åtkomst
(BRF-020B2:s checklista) för att senare kunna lägga till en verkligt
officiell BRF-population per kommun; överväga schemalagd (ej bara
manuell) refresh när v1 har använts en tid; utöka STATISTIK-sidan med
Mölndal/Partille-specifika byggnadsperiod-diagram (idag bara Göteborg).

---

### 2026-08-20 — SPRINT BRF-020C2 — Statistik UX & kommunanalys

**Syfte:** förädla `/statistics` från tekniskt fungerande v1 (BRF-020C) till
en tydlig, komplett analysvy för Göteborg, Mölndal och Partille - ingen ny
extern datakälla, ingen ny statistikmodell, ingen falsk BRF-coverage.

**Genomfört:**

- **Före-analys (DEL 1):** dokumenterade nuvarande läge live innan någon
  ändring gjordes. Viktigaste fyndet: byggnadsperiod-diagrammet var
  redan tekniskt dynamiskt per kommun, men styrdes av en EGEN,
  fullständigt frikopplad combobox - valde man en kommun i chip-väljaren
  överst påverkade det inte diagrammen. En verklig UX-brist, inte en
  datalucka.
- **DEL 2/4 (kommunprofil):** löste roten till UX-bristen - när en
  specifik kommun är vald i chip-väljaren styr den nu ALLA diagram
  (`chartMunicipality` härleds från `selected`); en separat väljare visas
  bara i jämförelseläget ("Alla"), tydligt omärkt "Visa utveckling för".
  Sidan strukturerades i tydliga sektioner (h2): Kommunjämförelse/
  Översikt, Utveckling, Bostadsbestånd, BRF-Portalen, Källor - inga nya
  undersidor.
- **DEL 3 (kommunjämförelse):** nytt kompakt jämförelsediagram för andel
  bostadsrätt (Göteborg 30,5 %/Mölndal 31,2 %/Partille 24,5 %), alla
  värden från backend.
- **DEL 5 (historisk analys):** ny, rent deterministisk
  förändringsinformation ("Bostäder totalt sedan 1990: +85 446 (+37,6 %)"
  för Göteborg, motsvarande för bostadsrätter och andel i
  procentenheter) - matematiskt härlett direkt ur redan hämtade
  snapshots, ingen AI-analys.
- **DEL 6 (SCB vs BRF-Portalen):** `MunicipalityCard` delades i två
  fysiskt avgränsade block med EGEN rubrik och källtext ("OFFICIELL
  STATISTIK · KÄLLA: SCB" resp. "BRF-PORTALEN · KÄLLA: LOKAL DATABAS"),
  olika bakgrundstoning - kan inte längre förväxlas.
- **DEL 7 (kandidatstatistik):** ny, tydlig uppdelning i BRF-Portalen-
  sektionen - `Kandidatstatus (granskningskö)` visar ALLA sju kända
  `BrfCandidateStatus`-värden (även 0, inga gissade namn) och ett nytt
  separat `Bolagsverket-verifiering`-block (`verifiedBrfCandidateCount`/
  `notBrfCandidateCount`/`identityConflictCandidateCount`, två nya
  `count()`-anrop i `statistics.service.ts` - MEDVETET en separat
  dimension från candidateStatus, se §BRF-019E).
- **DEL 8 (dokumentstatistik):** oförändrad - redan robust FK-baserad
  (`Document`/`DocumentCandidate` kopplat via `Brf.municipality`), ingen
  ny datamodell behövdes.
- **DEL 9/10 (källor/färskhet):** ny Källor-sektion per kommun (SCB-
  tabell/senaste period/hämtad för samtliga tre tabeller, plus
  BRF-Portalens egen tidsstämpel). `TimeSeriesResult` utökades med
  `fetchedAt`/`sourceUpdatedAt` (max bland ingående rader) - annars
  saknades hämtningstid för TAB822 (byggnadsperiod), som inte har en
  egen "senaste punkt" via `getLatestMetricPoint`. Diskret
  färskhetssignal ("äldre period") visas när en periods årtal ligger
  mer än 1 år bakom innevarande år (SCB:s normala publiceringseftersläpning)
  - ingen live-fråga mot SCB, ingen automatisk refresh.
- **DEL 11 (mobil, nytt försök):** `resize_window` misslyckades igen med
  samma miljöbegränsning ("Bounds must be at least 50% within visible
  screen space") - löstes denna gång med en alternativ metod: en 390px
  bred `<iframe>` injicerad i sidan (egen CSS-viewport, riktiga
  media queries) gav en genuin, verifierad mobilrendering. Sidans EGET
  innehåll (kort, kommunväljare, diagram, källor, kandidatstatus) är
  fullt responsivt utan horisontell overflow. En verklig, förbefintlig
  begränsning upptäcktes samtidigt: `Sidebar.tsx` (`w-64 shrink-0`) har
  INGEN mobilkollaps alls, i hela appen - inte något denna sprint
  introducerade eller kan åtgärda inom sitt scope (Statistik-sidans UX,
  inte det globala appskalet - en Dashboard/skal-redesign är uttryckligen
  utanför scope).
- **DEL 12 (accessibility):** `aria-label` + en `sr-only`-textsammanfattning
  (siffror, inte bara en titel) lades till i BÅDA diagramkomponenterna;
  `aria-pressed` på kommunväljarens chip-knappar; verifierat att
  rubrikhierarkin är ren (h1 → h2 → h3, inga hopp); verifierat att
  chip-knappar är tangentbordsfokuserbara (native `<button>`); bytte
  `text-slate-400` → `text-slate-500` på faktisk databärande text för
  bättre kontrast (beräknat ~4,76:1, klarar WCAG AA för normal text).

**Databas/schema:** Inga migrationer. **API:** `MunicipalityPortalBlock`
utökad med `notBrfCandidateCount`/`identityConflictCandidateCount`;
`TimeSeriesResult` utökad med `fetchedAt`/`sourceUpdatedAt` - additiva
fält på befintliga endpoints, inga nya endpoints eller brytande ändringar.

**Frontend/UI:** `/statistics` omstrukturerad enligt ovan.
`LineChart.tsx`/`BarChart.tsx` fick en ny `ariaLabel`-prop.

**Arkitektur:** Ingen ny SCB-arkitektur - `OfficialStatisticSnapshot`/
`ScbStatisticsClient`/`ScbRefreshService`/statistics-API återanvändes
oförändrat, precis som §DEL 13 krävde.

**Datapåverkan:** Ingen. Bekräftat identiskt före/efter: `Brf`=199,
`BrfCandidate`=146, `Document`=3, `DocumentCandidate`=465, `Agreement`/
`AgreementService`=0, `OfficialStatisticSnapshot`=789 (oförändrat -
ingen SCB-refresh behövdes eftersom befintliga snapshots redan
innehöll all data som visas).

**Tester och verifiering:** `tsc --noEmit`, `eslint` och `next build`/
`nest build` rena (backend och frontend). Fullständig backend-testsvit
(79 test suites, 823 tester) grön - en enskild flakig, ORELATERAD
testisolering (`external-sources.integration.spec.ts`, ej rört denna
sprint) misslyckades en gång men passerade konsekvent vid omkörning.
Inget nytt frontend-testramverk introducerat (samma medvetna scope-
beslut som BRF-020C). Webbläsarverifierat live: jämförelseläge,
kommunprofil (Göteborg och Mölndal), samtliga nya sektioner, samt
genuin mobilrendering vid 390px (se DEL 11).

**Buggar upptäckta:** den frikopplade kommunväljaren för diagrammen
(dokumenterad i före-analysen) var den huvudsakliga, verkliga UX-bristen
denna sprint åtgärdade. Inga nya kodbuggar introducerades.

**Kända begränsningar:** `Sidebar.tsx` saknar mobilkollaps i HELA appen
(förbefintligt, utanför denna sprints scope - se DEL 11). Ingen
officiell BRF-population per kommun (kvarstår `ACCESS_REQUIRED`, se
BRF-020B2). Källor-sektionens färskhetssignal jämför mot innevarande
kalenderår, inte SCB:s faktiska senaste publicerade period (skulle kräva
ett live-anrop mot SCB, utanför scope) - dokumenterat i kodkommentar.

**Nästa rekommenderade steg:** åtgärda `Sidebar.tsx`s mobilkollaps som
ett eget, litet, appbrett scope (påverkar alla sidor, inte bara
Statistik); ansöka om SCB Företagsregister-åtkomst (BRF-020B2); utöka
Källor-sektionen till jämförelseläget om användare efterfrågar det.

---

### 2026-08-20 — SPRINT BRF-019H — Sök & starta BRF Discovery per kommun

**Syfte:** göra `/brfs/discovery` till den naturliga arbetsytan för att
hitta nya BRF-kandidater i VALFRI svensk kommun, och lösa en misstänkt
inkonsekvens mellan UI och backend kring produktionsallowlistan.

**Genomfört:**

- **DEL 1 (verifiering FÖRST, som uppdraget krävde):** bekräftade i kod
  att `PRODUCTION_ALLOWED_MUNICIPALITIES` faktiskt är `['Partille',
  'Mölndal']` (satt i BRF-019F) i
  `brf-population-discovery.service.ts`, men att frontend
  (`frontend/src/app/brfs/discovery/page.tsx`) fortfarande hårdkodade
  `["Partille"]` och visade en föråldrad text - en verklig, bekräftad
  bugg: "Starta discovery" var onödigt inaktiverad för Mölndal trots att
  backend redan tillät det.
- **Ny `GET /brf-discovery/config`** (`{previewEnabled,
  productionAllowedMunicipalities}`) - frontend hårdkodar aldrig mer
  produktionsspärren själv; backend är alltid source of truth.
- **Kommunnormalisering (DEL 2):** ny, ren funktion
  `normalizeMunicipalityName()` (trim + mellanslagskomprimering +
  Titel Case per ord/bindestreckssegment, å/ä/ö ALDRIG ändrade, INGEN
  fuzzy-stavningskorrigering) - tillämpad via `@Transform` i
  `population-discovery.dto.ts`, dvs. vid HTTP-gränsen. Detta löser en
  verklig risk som fanns innan: "mölndal"/"Mölndal "/"MÖLNDAL" hade
  kunnat lagras/jämföras som olika värden och tappa bort varandra i
  filter eller kringgå/missa produktionsspärren. Tillämpas MEDVETET
  bara vid DTO-gränsen (inte inne i servicen) så att befintliga
  service-nivå-tester (som anropar `service.preview()`/`start()` direkt
  med kända testkommunnamn) förblir opåverkade.
- **Read-only detaljlista i preview (DEL 4):** `preview()` returnerar nu
  även en kapad lista (`PREVIEW_DETAIL_LIMIT = 50`) över de potentiellt
  nya föreningarna (namn/org.nr/källa/matchningsresultat) - ingen ny
  datamodell, ingenting persisteras, `newCandidateCount` förblir det
  FULLSTÄNDIGA, okapade antalet.
- **Kommunfilter på körningshistorik (DEL 11):** `listRuns()`/`GET
  /brf-discovery/runs` accepterar nu ett valfritt `municipality`-filter
  (mot befintliga `scopeValue`) - ingen ny historikmodell.
- **Frontend-omskrivning:** fritextfält för kommun (redan sedan innan,
  ingen 3-kommuns dropdown fanns eller infördes); produktionsstatus
  visas INNAN användaren klickar (`✓ Skarp discovery tillåten` /
  `Förhandsgranskning är tillåten... Skarp discovery är inte aktiverad`)
  hämtat live från `/brf-discovery/config`; explicit
  bekräftelsesteg innan en skarp körning startas ("Du är på väg att
  skapa upp till N nya kandidater för X. Befintliga BRF-rader ändras
  inte." + Bekräfta/Avbryt); körningen visas nu LÖPANDE (alla
  befintliga run-fält, inte bara slutresultatet); direktlänk
  `/brfs/candidates?municipality=X` efter COMPLETED; körningshistorik
  filtrerad per den aktuella kommunen (med en "visa alla kommuner"-
  växel); föråldrad "endast Partille"-text ersatt med dynamisk text
  baserad på backend-config.

**Databas/schema:** Inga migrationer/schemaändringar.

**API:** Ny `GET /brf-discovery/config`. `POST /brf-discovery/preview`
returnerar nu även `newCandidates`/`newCandidatesTruncated`. `GET
/brf-discovery/runs` accepterar nu `?municipality=`. Alla ändringar
additiva - inga brytande ändringar för befintliga anrop.

**Frontend/UI:** `/brfs/discovery` omskriven enligt ovan.

**Arkitektur:** se `docs/ARCHITECTURE.md` (ny sektion) för det
generella mönstret denna sprint etablerade: frontend hårdkodar ALDRIG
en backend-säkerhetsspärr - hämtar den alltid från ett litet, read-only
config-endpoint; fritextindata som når flera olika jämförelsepunkter
(allowlist, lagring, filter) normaliseras EN gång, vid HTTP-gränsen.

**Datapåverkan:** Ingen befintlig data ändrades. Bekräftat identiskt
före/efter: `Brf`=199, `BrfCandidate`=146, `Document`=3,
`DocumentCandidate`=465. En testartefakt (en enda `FAILED`
`BrfPopulationDiscoveryRun`-rad för "Mölndal", skapad av ett tidigt,
sedan korrigerat testförsök under utvecklingen av denna sprint innan
cleanup-listan fångade den) upptäcktes och städades bort efter en
explicit signaturkontroll (rätt kommun, rätt status, rätt
felmeddelande, 0 kopplade kandidater) - inga riktiga BRF-data berördes.

**Tester och verifiering:** hela backend-testsviten (81 test suites,
839 tester) grön; `tsc --noEmit`/`eslint`/`nest build`/`next build`
rena. Nya tester: `municipality-normalize.spec.ts` (8 fall),
`population-discovery.dto.spec.ts` (5 fall, verifierar normalisering
vid DTO-gränsen via `plainToInstance`), plus 3 nya fall i
`brf-discovery.integration.spec.ts` (`getConfig()` speglar den
faktiska listan, `start('Mölndal')` blockeras INTE, `listRuns()`
kommunfilter) samt en utökning av det befintliga preview-testet med
den nya detaljlistan. Webbläsarverifierat live mot RIKTIGA
svenskbrf.se-data: Partille (`partille`, gemener) - preview 33/8/24/1,
detaljlista med alla 24, bekräftelsedialog visad och avbruten (ingen
körning startad); Mölndal (`MÖLNDAL`, versaler) - preview 142/22/119/1,
detaljlista kapad vid 50 av 119; Göteborg (`göteborg`) - blockerad
produktionsstatus bekräftad OMEDELBART (innan förhandsgranskning ens
klickades), förhandsgranskning tillåten och startad (lämnades att
slutföras ofarligt i bakgrunden - läsning-only, ~1800 poster tar lång
tid mot den riktiga sajten, ingen anledning att invänta hela crawlen
för verifieringssyfte).

**Buggar upptäckta:** den bekräftade UI/backend-inkonsekvensen (§DEL 1)
var huvudfyndet och huvudsyftet denna sprint löste. En mindre
testartefakt (se Datapåverkan ovan) upptäcktes och städades.

**Kända begränsningar:** Göteborgs fullständiga preview (~1800 poster)
lämnades köra klart i bakgrunden efter verifieringen istället för att
invänta den - ingen ny skarp run startades, endast en redan pågående,
read-only förhandsgranskning. Ingen ny kommun lades till i
produktionsallowlistan (uttryckligen förbjudet av STOPPREGLER).

**Nästa rekommenderade steg:** se rekommendation i slutrapporten till
användaren.

---

### 2026-08-20 — SPRINT BRF-019I — Administrerbar Discovery + kommun/ort-separation

**Syfte:** göra `/brfs/discovery` till en administrerbar discovery-konsol
utan hårdkodad produktionsallowlist, och rätta en verklig modellbrist:
"municipality" användes även där värdet i praktiken kunde vara en ORT
(t.ex. Mölnlycke), inte en kommun.

**Genomfört:**

- **DEL 1 (utredning FÖRST):** hämtade `/forening/{slug}/1` direkt från
  svenskbrf.se för Partille, Mölndal, Mölnlycke OCH Göteborg och läste
  sidans egen `<title>`/meta-beskrivning. Samtliga fyra säger uttryckligen
  "bostadsrättsföreningar i **postort** X" - svenskbrf.se katalogiserar
  genomgående efter POSTORT, aldrig kommun. Partille/Mölndal råkar bara ha
  postort-namn identiska med sina kommunnamn. Mölnlycke↔Härryda (SCB-kod
  1401) verifierat mot Härryda kommuns egen webbplats och SCB:s
  kommunkodlista (Wikipedia + scb.se, se källor i slutrapporten) - INTE
  gissat. Live-data korroborerade detta ytterligare: flera Mölnlycke-
  poster hade slugs som `.../rada-forsamling/...` och `.../i-harryda`
  (Råda var den historiska socken Mölnlycke var huvudort i, innan Härryda
  kommun bildades 1971).
- **Ny modell `DiscoveryScopeAuthorization`** (additiv migration, två
  separata steg pga. Postgres enum-begränsning: `ALTER TYPE ... ADD
  VALUE` måste committas innan värdet kan användas som DEFAULT i samma
  session) - ersätter den hårdkodade `PRODUCTION_ALLOWED_MUNICIPALITIES`.
  `BrfPopulationScopeType` utökad icke-destruktivt: `MUNICIPALITY` (redan
  fanns) + `LOCALITY`/`UNKNOWN` (nya). Rör INTE
  `BrfPopulationDiscoveryRun.scopeValue`/`BrfCandidate.municipality` (§DEL
  2 - ingen stor rename/migration bara för terminologins skull).
- **`scope-classification.ts`** (ren funktion, backend): klassificerar
  ETT sökområde mot två MYCKET små, explicit människo-verifierade listor
  - de tre SCB-verifierade kommunerna (återanvänder `SCB_MUNICIPALITIES`
    från BRF-020C/statistics) + EN ort (Mölnlycke→Härryda). Allt annat
  blir ärligt `UNKNOWN`/"Kommun ej fastställd" - ALDRIG en fuzzy-gissning.
  Ingen egen geografidatabas byggd.
- **Backfill** (`backfill-discovery-scope-authorizations.cli.ts`, samma
  `.cli.ts`-mönster som `import-excel.cli.ts`): migrerade Partille och
  Mölndal (redan explicit godkända sedan BRF-019B/F) till
  `productionEnabled=true`. Ingen annan kommun/ort aktiverades.
- **Backend enforcement (§DEL 7):** `start()` kontrollerar nu
  `DiscoveryScopeAuthorizationService.isProductionEnabled()` istället för
  den hårdkodade listan - gäller även ett direkt API-anrop som kringgår
  frontend. `getConfig()` läser nu från databasen.
- **Nya endpoints:** `GET/POST /brf-discovery/authorizations`, `PATCH
  /brf-discovery/authorizations/:id` (av/på, ingen DELETE - historik
  bevaras). `POST /brf-discovery/preview` returnerar nu även ett
  `scope`-block (klassificering + aktiveringsstatus) - beräknas ALLTID,
  kräver aldrig en authorization (§DEL 12).
- **Säkerhet (§DEL 17):** normalisering (samma `normalizeMunicipalityName`
  som BRF-019H) sker konsekvent innan authorization-matchning - ingen
  dubblettrisk via case/mellanslag. `provider` ingår i den sammansatta
  unika nyckeln (`provider_normalizedScopeValue`) - en authorization för
  SVENSKBRF_DIRECTORY ger aldrig automatiskt behörighet för en annan
  framtida provider. Aktivering skapar ALDRIG en run; run-start kräver
  ALLTID en separat, explicit bekräftelse.
- **Frontend:** `/brfs/discovery` omskriven till en admin-konsol. Fältet
  heter nu "Sökområde" (§DEL 14), inte ovillkorligen "Kommun". Efter
  preview visas klassificering + status (t.ex. "Mölnlycke / Ort · Härryda
  kommun" eller "Partille / Kommun"). Aktivering har en EGEN
  bekräftelsedialog (§DEL 9), helt skild från start-bekräftelsen (§DEL
  10). Ny "Aktiverade sökområden"-tabell (admin-översikt, av/på-växling
  utan att skriva in området igen).

**Databas/schema:** migrationerna `20260820070000_brf_019i_scope_type_
enum_values` (enum-utökning) och `20260820070001_brf_019i_discovery_
scope_authorization` (ny tabell `discovery_scope_authorization`).

**API:** `GET/POST /brf-discovery/authorizations`, `PATCH
/brf-discovery/authorizations/:id` (nya). `POST /brf-discovery/preview`
utökad med `scope`-block. `GET /brf-discovery/config` läser nu databasen
istället för en konstant. Allt additivt, inga brytande ändringar.

**Frontend/UI:** `/brfs/discovery` omstrukturerad enligt ovan.

**Arkitektur:** se `docs/ARCHITECTURE.md` (ny sektion) - en genuin
arkitekturförändring: säkerhetsbeslut flyttas från kod-konstant till en
persistent, administrerbar modell; ett nytt, generellt "klassificera mot
en liten verifierad lista, aldrig gissa"-mönster etableras.

**Datapåverkan:** 1 ny tabell (`discovery_scope_authorization`, 2 rader
efter backfill). Bekräftat identiskt före/efter körning av hela sviten
(tester + fyra live-previews mot svenskbrf.se): `Brf`=199,
`BrfCandidate`=146, `Document`=3, `DocumentCandidate`=465,
`BrfPopulationDiscoveryRun`=3 (oförändrat - ingen ny run). Ingen Brf/
BrfCandidate skapad, ingen kandidat godkänd/avvisad.

**Tester och verifiering:** hela backend-testsviten (83 test suites, 854
tester) grön; `tsc --noEmit`/`eslint`/`nest build`/`next build` rena.
Nya tester: `scope-classification.spec.ts` (5 fall),
`discovery-scope-authorization.service.spec.ts` (11 fall - migrerad
Partille/Mölndal, Mölnlycke/Göteborg blockerade från början, activate/
deactivate, case-normalisering, provider-isolering, describe() skriver
aldrig). Webbläsarverifierat live mot RIKTIGA svenskbrf.se-data:
Partille (aktiverad, preview 33/8/24/1, startknapp fanns, INGEN run
startad); Mölndal (aktiverad, preview 143/22/120/1, kapad vid 50, INGEN
run startad); Mölnlycke (ej aktiverad, preview 23/0/23/0, korrekt
klassificerad "Ort · Härryda kommun", aktiveringsdialogen visad exakt
enligt spec och AVBRUTEN - ingen authorization skapad); Göteborg (ej
aktiverad status bekräftad, ingen ny preview körd - BRF-019H:s tidigare
observationer stod kvar som tillräcklig grund).

**Buggar upptäckta:** inga nya kodbuggar. En datakvalitetsobservation
(ej en bugg att åtgärda denna sprint): Mölnlyckes previewlista innehöll
två poster utan organisationsnummer med namn som "Bostadsrättsföreningar,
Mölnlycke, Råda" - sannolikt en kvarvarande katalog-/hubsida
`excludeHubLinks()` inte fångade i denna djupare nästlade struktur.
Utanför denna sprints scope (modell-/behörighetsarbete, inte
crawler-precision).

**Kända begränsningar:** `scope-classification.ts`s kommunlista är
begränsad till de tre SCB-verifierade kommunerna (Göteborg/Mölndal/
Partille, från BRF-020C) plus en ort (Mölnlycke) - t.ex. "Kungsbacka"
(nämnt som exempel i BRF-019H:s UI-platshållartext) klassificeras
`UNKNOWN` trots att det uppenbart är en kommun, eftersom ingen bredare,
redan integrerad officiell kommunlista finns i projektet. Ärligt
begränsat, inte fel - i linje med "ingen fuzzy-gissning, ingen egen
geografidatabas".

**Nästa rekommenderade steg:** se rekommendation i slutrapporten till
användaren.

---

### 2026-08-20 — SPRINT BRF-019I2 — Svenskt kommunregister & discovery-dropdown

**Syfte:** ersätta BRF-019I:s kvarstående begränsning - en mycket liten,
manuellt kuraterad kommunlista i `scope-classification.ts` (bara 3
kommuner + Mölnlycke) - med ett officiellt, komplett svenskt
kommunregister (290 kommuner), och ge `/brfs/discovery` ett sökbart
kommunval.

**Genomfört:**

- **DEL 1 (officiell källa, live-verifierad):** SCB PxWebApi v2:s egna
  kodlistor - `GET /codeLists/vs_RegionKommun07EjAggr` (290 rader,
  "Kommuner") och `GET /codeLists/vs_RegionLän99EjAggr` (21 rader,
  "Län") - samma API som `ScbStatisticsClient` redan använder (BRF-020C).
  Verifierat att en kommunkods FÖRSTA TVÅ SIFFROR alltid exakt matchar en
  av de 21 länskoderna (kontrollerat för samtliga 290, inga undantag) -
  den officiella, dokumenterade strukturen, inte en gissning.
- **Ny modell `Municipality`** (additiv): `code` (SCB:s kommunkod, unik),
  `name`, `normalizedName` (unik), `countyCode`/`countyName`, `active`
  (ALDRIG DELETE - se nedan), `source`, `fetchedAt`.
- **Import:** `MunicipalityRegistryService.refresh()` - idempotent
  (upsert på `code`), manuell (`POST /municipalities/refresh`, §DEL 13,
  ingen schemaläggning). Live-körd: 290 inserted, andra körningen 0
  inserted/0 updated/290 unchanged.
- **`scope-classification.ts` skriven om helt:** slår nu mot
  `Municipality`-registret istället för en hårdkodad lista - INGEN
  kommun hårdkodad i produktionskoden längre (§DEL 3). Den enda
  kvarvarande manuella datan är EN källbelagd ort→kommunNAMN-relation
  (Mölnlycke→"Härryda") - kommunKODEN slås alltid upp live i registret,
  aldrig hårdkodad. Kungsbacka (som BRF-019I:s begränsning nämnde
  explicit) klassificeras nu korrekt som MUNICIPALITY - verifierat i
  test och live i webbläsaren.
- **Frontend:** ny sökbar "Kommun"-dropdown på `/brfs/discovery` (native
  `<datalist>`, 290 kommuner, tangentbord/sökning/svenska tecken utan
  eget JS). Fyller i ett REDIGERBART startförslag i det befintliga
  "Sökområde / postort"-fältet (fortfarande separat, §DEL 7) - INTE en
  geografisk gissning i klassificeringsmeningen, bara en
  inmatningsbekvämlighet användaren fritt kan skriva över (t.ex. kommun
  Härryda, sökområde Mölnlycke).
- **DEL 9/10 (design, verifierat i test, ingen kodändring behövd):**
  `DiscoveryScopeAuthorization` har fortsatt INGEN FK mot `Municipality`
  - flera framtida scopes per kommun blockeras inte av modellen. Import
  av kommunregistret skapar/aktiverar ALDRIG en authorization (verifierat:
  Kungsbacka finns i registret men har `productionEnabled=false`).

**KRITISKT FYND OCH ÅTGÄRD UNDER SPRINTEN:** ett tidigt testförsök av
`refresh()`s "vad försvann"-logik (utan källisolering) INAKTIVERADE av
misstag alla 290 riktiga, redan importerade kommuner - eftersom
jämförelsen ursprungligen skannade ALLA befintliga rader oavsett källa,
och testets fiktiva 250-radskälla inte innehöll några av de riktiga
koderna. Upptäcktes OMEDELBART via loggutskriften (som av misstag
listade riktiga svenska kommunnamn, inte testdata) - INGEN oupptäckt
skada. Åtgärdat genom att göra `source` till en injicerbar
konstruktorparameter (`@Optional()`, samma mönster som
`ScbRefreshService`, BRF-020C) som skopar BÅDE jämförelsen och
skrivningarna till EN källtagg - ett test med `source: 'TEST'` kan nu
fysiskt inte röra `'SCB'`-taggade rader, oavsett kodkollision. Riktig
data återställd (`POST /municipalities/refresh` mot verklig SCB) och
verifierad identisk med före incidenten (290 aktiva). Se
`municipality-registry.service.spec.ts` för de nu isolerade testerna.

**Databas/schema:** migration `20260820080000_brf_019i2_municipality` -
ny tabell `municipality`, helt additiv.

**API:** `GET /municipalities` (lista, endast aktiva), `POST
/municipalities/refresh` (manuell import/synk). `ScbStatisticsClient`
utökad med `getCodeList()`; `StatisticsModule` exporterar nu
`ScbStatisticsClient` så `MunicipalityModule` kan återanvända den
(§DEL 12 - "återanvänd befintlig statistics-arkitektur").

**Frontend/UI:** `/brfs/discovery` fick ett nytt "Kommun"-fält (utöver
det befintliga "Sökområde / postort"-fältet från BRF-019I).

**Arkitektur:** se `docs/ARCHITECTURE.md` (ny sektion) - en genuin
arkitekturförändring: geografisk kommunklassificering går nu via ett
officiellt, refresh-bart register istället för kodkonstanter, och en
ny "källskopad refresh"-säkerhetsprincip etablerades (utlöst av det
upptäckta fyndet ovan).

**Datapåverkan:** 1 ny tabell (`municipality`, 290 rader efter import).
Bekräftat identiskt före/efter (inkl. efter hela testsviten): `Brf`=199,
`BrfCandidate`=146, `Document`=3, `DocumentCandidate`=465,
`BrfPopulationDiscoveryRun`=3, `DiscoveryScopeAuthorization`=2 (alla
oförändrade). Ingen ny discovery-run, ingen auto-authorization, inga
kandidatbeslut.

**Tester och verifiering:** hela backend-testsviten (84 test suites, 866
tester) grön; `tsc --noEmit`/`eslint`/`nest build`/`next build` rena.
Nya tester: `municipality-registry.service.spec.ts` (11 fall - 290
unika/kända kommunkoder inkl. Kungsbacka=1384/Härryda=1401, Municipality
påverkar inte authorization, idempotent refresh, "orimligt liten
källa"-spärr, stale-inaktivering utan radering - samtliga
källisolerade), `scope-classification.spec.ts` skriven om (nu
integrationstest mot det riktiga registret, inkl. det konkreta
Kungsbacka-fyndet). Webbläsarverifierat live: A) dropdown med 290
kommuner (Kiruna till Malmö bekräftat) B) Kungsbacka → kommunkod 1384,
Hallands län C) Härryda → kommunkod 1401 D) Härryda vald + Sökområde
manuellt ändrat till Mölnlycke → "Mölnlycke / Ort · Härryda kommun",
fullständig preview (38/0/38/0) E) Partille F) Mölndal - samtliga
korrekta, ingen skarp run startad.

**Buggar upptäckta:** se det kritiska fyndet ovan (upptäckt och åtgärdat
under sprinten, ingen kvarstående skada).

**Kända begränsningar:** ingen officiell kommun→postort-databas byggd
(§DEL 8, som instruerat) - bara Mölnlycke→Härryda är källbelagd; andra
orter kräver att en människa lägger till en ny, källbelagd rad.
`statistics/scb/scb-tables.ts`s egen `SCB_MUNICIPALITIES` (3 kommuner,
BRF-020C) konsoliderades MEDVETET INTE in i det nya registret denna
sprint - Statistik-sidans v1-scope är avsiktligt begränsat till exakt
dessa tre kommuner, och en sådan konsolidering vore en oberoende
scope-utökning av en annan funktion, inte del av detta uppdrag.
Kommunregistret återanvänds ännu inte som filter/dropdown i /brfs,
/brfs/candidates eller /statistics (§DEL 11 - dokumenterat möjligt, inte
implementerat denna sprint).

**Nästa rekommenderade steg:** se rekommendation i slutrapporten till
användaren.

---

### 2026-08-20 — SPRINT Dev Environment Hardening — Processisolering & härdad launcher

**Syfte:** Ett systersystem (Stadsnätshubben, `C:\Projekt\Stadsnatsportalen\prisportal-stadsnat`)
hade just fått motsvarande härdning efter återkommande Windows-problem:
flera samtidiga process-träd, `child.kill()` som inte dödar hela trädet,
IPv4/IPv6-dubblettrisk för portägarskap, samt ad-hoc `npm run dev`-processer
startade vid sidan av projektets egen launcher. Sprinten skulle ge
BRF-Portalen motsvarande skydd, men explicit anpassat efter dess EGEN
arkitektur snarare än en blind kopiering.

**Genomfört:** En fullständig read-only inventering (processträd, portägarskap,
Docker/WSL-infrastruktur) genomfördes först. Den avslöjade att BRF-Portalen
redan hade en egen launcher (`scripts\start.ps1`/`stop.ps1`/`restart.ps1`/
`status.ps1`, ej tidigare kartlagd i denna dokumentation) med en konkret,
levande bugg: `stop.ps1` identifierade ägarskap enbart via strängen
"BRF-Portalen" i processens EGEN kommandorad, vilket missar en kompilerad
backend-process som `node --enable-source-maps dist/src/main.js` (relativ
sökväg, ingen projektsträng) — precis ett sådant fall observerades live
under inventeringen. Detta åtgärdades genom att bryta ut en ren, testbar
beslutsmodul (`scripts\lib\ProcessIdentity.psm1`) som klassificerar en
process som SAME_PROJECT/OTHER_PROJECT/UNKNOWN baserat på BÅDE dess egen
kommandorad OCH hela dess förfaderkedja (parent/grandparent via
`Win32_Process`). Alla fyra launcher-script skrevs om för att använda
modulen: `start.ps1` gör nu preflight (idempotent - startar ingen dubblett,
avbryter om porten ägs av UNKNOWN/OTHER_PROJECT) och skriver en verifierbar
runtime-state-fil; `stop.ps1` verifierar varje runtime-state-post mot den
LEVANDE processen (PID+CommandLine+CreationDate måste alla matcha, som skydd
mot PID-återanvändning) och dödar därefter HELA processträdet (alla
efterkommande, inte bara den port-lyssnande processen); `restart.ps1` väntar
nu på faktisk hälsorespons istället för en fast sleep-tid; `status.ps1`
visar identitetsklassificering per port samt en read-only isoleringskoll av
Stadsnätsportalens portar (3000/4000/5433), utan att någonsin röra dem.

**Databas/schema:** Inga schemaändringar.

**API:** Inga API-förändringar.

**Frontend/UI:** Ingen frontend-/UI-förändring.

**Arkitektur:** Processidentitet avgörs via kombinerade signaler (egen
kommandorad + förfaderkedja + verifierad runtime-state), aldrig enbart PID
eller portnummer, i linje med kravet att aldrig gissa ägarskap. Docker
Desktops delade infrastrukturprocesser (`com.docker.backend.exe`,
`wslrelay.exe`) proxar portar för BÅDA projekten på Windows-processnivå
(förväntat och ofarligt) — verklig databasisolering verifierades istället
på Docker Compose-nivå (`brf-portalen` vs `prisportal-stadsnat`, separata
volymer `brf_portalen_pgdata`/`prisportal-stadsnat_db-data` och separata
nätverk). `status.ps1` klassificerar därför medvetet dessa Docker-processer
som UNKNOWN på port 5434 (ärligt, inte en bugg) - `stop.ps1` agerar aldrig
på port 5434 processbaserat, den använder `docker compose stop`.
`.runtime\dev-processes.json` lagras lokalt och är gitignorad.

**Datapåverkan:** Ingen befintlig produktions-/BRF-data ändrades. Endast
BRF-Portalens egna dev-processer (backend/frontend) stoppades och
startades om upprepade gånger under live-verifiering; Postgres-containerns
volym (`brf_portalen_pgdata`) rördes aldrig destruktivt (endast
`docker compose stop`/`up -d`).

**Tester och verifiering:** 19 nya deterministiska tester i
`scripts\lib\ProcessIdentity.Tests.ps1` (körs utan riktiga processer, ren
fixture-data), samtliga gröna - inkluderar ett explicit regressionstest för
det verkliga DEL A-fyndet (bakad backend-process, relativ sökväg). Fullständig
live-verifiering genomförd mot de faktiska, körande BRF-Portalen-processerna:
`stop.ps1` → bekräftat att portar 3100/4100 blev helt lediga och att INGA
process-ID:n (varken wrapper- eller djupare barn-processer) fanns kvar;
`start.ps1` → bekräftat idempotent preflight och korrekt skriven
runtime-state; andra `stop.ps1`-körning → bekräftat att state-verifieringen
hittade wrapper-PID:t, korrekt identifierade samtliga 6 efterkommande per
tjänst (inkl. den faktiska port-ägande processen djupare i trädet) och
dödade hela trädet utan kvarblivna processer; `restart.ps1` → bekräftat
fullständig cykel med hälsopollning (backend/frontend svarade inom
sekunder). Genom hela verifieringen kontrollerades Stadsnätsportalens
process-ID:n (frontend 42328, backend 50796) och bekräftades identiska
före och efter - aldrig rörda.

**Buggar upptäckta:** Den beskrivna identitetsbuggen i den befintliga
`stop.ps1` (kommandoradssökning utan förfaderkedja missar bakade/kompilerade
processer utan projektsträng i egen kommandorad) - åtgärdad genom
`ProcessIdentity.psm1`. Ingen data eller funktionalitet påverkad av buggen
innan fixen (den hade lett till en varning och en lämnad-orörd-process, inte
en felaktig radering).

**Kända begränsningar:** Launcher-scripten är Windows/PowerShell-specifika
(PowerShell 7, `pwsh`) - ingen cross-platform-variant byggd, vilket är
rimligt då projektet utvecklas på Windows. Ingen dual-stack-specifik kod
lades till för IPv4/IPv6-hantering eftersom `Get-NetTCPConnection -LocalPort`
redan visade sig fånga båda adressfamiljerna korrekt i den befintliga
implementationen (verifierat, inte antaget) - att bygga extra maskineri för
ett redan icke-existerande problem undveks medvetet. Ingen CI/automatiserad
körning av `ProcessIdentity.Tests.ps1` är uppsatt - testerna körs manuellt.

**Nästa rekommenderade steg:** Överväg att lägga till
`ProcessIdentity.Tests.ps1` som en del av en eventuell framtida CI-pipeline
om/när sådan införs för projektet. Ingen ytterligare åtgärd krävs för att
sprinten ska anses klar.

---

## Aktuell status

Sammanfattning av vad BRF-Portalen kan göra i sin nuvarande, verifierade
form (efter BRF-019A, 2026-08-19):

| Område | Status |
|---|---|
| **BRF-register** | 199 verkliga BRF:er, sök/filter/paginering, detaljsida. |
| **Bolagsverket** | Full arkitektur (import/kontroll/apply som separata begrepp), fältspecifik granskningskö. **Körs mot PRODUKTIONSMILJÖ** (verifierat säkert i BRF-019A, endast miljönamn/bas-URL — se korrigering i begränsningslistan nedan). Population-uppslag är begränsat till ett känt organisationsnummer i taget — ingen sök-/listfunktion (verifierat i BRF-019A). |
| **Dashboard** | En aggregerad startsida (`/`) med KPI:er för samtliga områden nedan, inkl. styrelse-/kontaktdata, senaste massdiscovery-körning och väntande externa källkandidater. |
| **Dokument** | Uppladdning, lagring, textextraktion, PDF-visning, fulltextsökning — fullt fungerande. |
| **PDF-text/fulltextsökning** | `tsvector`/GIN, `pg_trgm` — fungerande. |
| **Document discovery** | Fungerande men begränsad täckning (~4/10 i pilotgrupp) — strukturellt begränsad av inloggningsskyddade förvaltarportaler, inte en kodbrist. `SbcWebsiteProvider` (BRF-020A3, 2026-08-19) täcker plattformen `hemsida.sbc.se` via dess publika API. **`approveAndImport()` respekterar nu källans robots.txt** (BRF-020A4, 2026-08-19) — automatisk hämtning blockeras med ett tydligt fel när källan (t.ex. SBC:s `hemma.sbc.se`) inte tillåter det; metadata-discovery påverkas inte. |
| **External source discovery** | Fungerande generisk extraktion + en connector (allabrf.se), samt en central, sidoöverskridande granskningskö (`/external-sources/review`, BRF-018). **Website→document-gate (BRF-020A):** en identitetsverifierad webbkälla (`identityConfidence` HIGH/VERY_HIGH) kan nu utlösa dokumentcrawl av samma origin via en kontrollerad pilot - LOW/MEDIUM/CONFLICT stoppar korrekt. Pilotad mot 3 BRF:er (1 positivt facit blockerat av en JS-SPA-webbplats, utrett; 1 negativt facit korrekt avvisat; 1 fungerande referens: 25 dokument hittade). Ingen skalning gjord. |
| **Massdiscovery** | Bulk-körning av document/external source-discovery över flera BRF:er samtidigt, med förhandsgranskning, live-progress, per-värd-artighet, avbrott/återupptagning. Fullständigt körd över samtliga 199 BRF:er (2026-08-18): 74 Klara, 0 Misslyckade, 125 Hoppade över (ingen webbplats). Endast 37 % av BRF:erna har en registrerad webbplats. |
| **Connectors** | 1 aktiv (allabrf.se). 1 benchmarkad och avvisad (svenskbrf.se, NO-GO). |
| **Styrelse/kontakt** | Extraktion, historik, konfliktdetektion, sidoöverskridande granskningskö — fungerande, verifierad mot fyra riktiga BRF:er (samt ytterligare re-observation via massdiscovery-piloten). |
| **TV/bredband/avtal** | Fullt CRUD, deterministisk statusberäkning, prisberäkning. |
| **Population Discovery** | Upptäcker HELT NYA BRF:er (inte bara nya uppgifter om kända) via `PopulationProvider` (svenskbrf.se, generell paginering + nästlad kommunstruktur, BRF-019C) + `ExistingBrfMatcher` (org.nr-baserad) → **Bolagsverket Verification Gate (BRF-019E)** → `BrfCandidate`, med egen granskningskö (`/brfs/candidates`). Skarp körning körs ASYNKRONT (BRF-019C) och verifierar varje ny kandidat mot Bolagsverket innan den landar i kön (BRF-019E) — bekräftar organisationsform, aldrig auto-godkännande. Produktion godkänd för Partille (BRF-019B, senast omkörd som regression i BRF-019F 2026-08-19: 33/8/24/1, mänskliga beslut oförändrade) OCH Mölndal (BRF-019F, skarpt körd 2026-08-19: 143 populationsposter, 22 exakta träffar, **121 nya `BrfCandidate`-rader** — 116 VERIFIED_BRF, 2 NOT_BRF, 2 NOT_VERIFIABLE, 1 identitetskonflikt (ExistingBrfMatcher-nivå), 1 NAME_CONFLICT (Cityhuset/Carlstenshus, automatiskt fångad) — samtliga 118 PENDING/NOT_BRF-kandidater väntar på mänsklig granskning, ingen godkänd/avvisad). Göteborg FORTSATT blockerat (inget godkännande). Ingen automatisk `Brf`-skapelse — import/apply är en separat, ännu obyggd fas. |
| **Provenance/evidence** | Konsekvent genom hela systemet — se [Provenance & Evidence](#provenance--evidence). |
| **Granskningsflöden** | Fyra separata, mönstrade granskningsköer: dokumentkandidater, Bolagsverket-avvikelser, styrelse/kontakt, BRF-kandidater (Population Discovery). |
| **Statistik** | Ny sida (`/statistics`, BRF-020C, 2026-08-19): officiell SCB-statistik (folkmängd, bostadsbestånd, andel bostadsrätt, byggnadsperiod) som server-side snapshots för Göteborg/Mölndal/Partille, kombinerat med — men aldrig blandat med — portalens egna siffror. Manuell refresh, ingen schemaläggning. Ingen officiell BRF-population/täcknings-% visas (kvarstår `ACCESS_REQUIRED`, BRF-020B2). |
| **Autentisering** | INTE implementerad — `User` är en minimal referenstabell. |

---

## Kända begränsningar och framtida arbete

### Implementerat

- Fullständigt BRF-register med Excel-importhistorik.
- Dokumentarkiv med textextraktion och fulltextsökning.
- Automatisk dokumentupptäckt med deterministisk identitetsverifiering
  (begränsad täckning, ärligt dokumenterad).
- `SbcWebsiteProvider` (BRF-020A3, 2026-08-19): dokumentupptäckt via SBC:s
  publika, oautentiserade webbplats-API för föreningar vars egen
  webbplats omdirigerar till `hemsida.sbc.se`. Identitet byggs från
  strukturerad config-data (org.nr/namn), aldrig från fritext. Pilotad
  produktionskörning för Galeasen (17 kandidater, väntar på granskning).
  BRF-020A4 (2026-08-19) gjorde importpolicyn explicit och generell:
  `approveAndImport()`/`PdfIdentityInspector` respekterar nu källans
  robots.txt (fixad wildcard-tolkning + `application/octet-stream`-PDF-
  stöd) för ALLA discoveryMethod, inte bara SBC - automatisk hämtning
  från SBC:s dokumentväg (`hemma.sbc.se`) förblir MEDVETET blockerad
  (verifierat, inte en bugg).
- Bolagsverket-integration: förberedd, liveverifierad mot testmiljö, med
  fullständig import/kontroll/apply-arkitektur och en fältspecifik
  granskningskö.
- TV-/bredbands-/avtalshantering med deterministisk status-/prisberäkning.
- En aggregerad dashboard över samtliga områden.
- Extern källhantering (generisk + en connector) och styrelse-/
  kontaktdata med historik, konfliktdetektion och ett fullständigt
  granskningsflöde.
- Genomgående provenance/evidence-modell (källa → kandidat/fynd →
  verifierad/beräknad data → mänskligt godkännande).
- Population Discovery för HELT NYA BRF:er (BRF-019B, 2026-08-19):
  `PopulationProvider`/`ExistingBrfMatcher`/`BrfCandidate` + egen
  granskningskö. Produktionsverifierad ENDAST för kommunen Partille.
- Bolagsverket Verification Gate (BRF-019E, 2026-08-19): varje ny
  Population Discovery-kandidat verifieras mot Bolagsverket
  (organisationsform/identitet) innan den landar i granskningskön —
  `VERIFIED_BRF`/`NOT_BRF`/`NOT_FOUND`/`IDENTITY_CONFLICT`/
  `LOOKUP_ERROR`/`NOT_VERIFIABLE`, aldrig auto-godkännande. `NOT_BRF`
  bevaras men visas aldrig som en normal PENDING-kandidat. Endast
  `LOOKUP_ERROR` retryas automatiskt; mänskliga beslut rörs aldrig.
- Skarp Population Discovery utökad till Mölndal (BRF-019F, 2026-08-19):
  första produktionskörningen genom det fulla verifieringslagret bortom
  Partille. 121 nya `BrfCandidate`-rader (116 VERIFIED_BRF, 2 NOT_BRF, 2
  NOT_VERIFIABLE, 1 identitetskonflikt), exakt facitmatchning mot
  BRF-019D/E:s pilotresultat, full dataintegritet bekräftad. Göteborg
  fortsatt blockerat.

### Planerat / ej implementerat

- **Avtalsradar** och **prospekteringsanalys** — nämnda som långsiktiga
  syften i `CLAUDE.md`, ingen sprint hittills.
- **AI-extraktion från dokumenttext** (t.ex. styrelseextraktion från
  årsredovisningar) — `BoardMember.documentId`/`BrfContact.documentId` är
  förberedda, ingen extraktionslogik byggd.
- **OCR-pipeline** för skannade dokument — status förberedd, ej
  implementerad.
- **`SearchProvider`** för dokumentupptäckt — utvärderad (villkorad GO),
  väntar på ett budget-/leverantörsbeslut.
- **`HsbProvider`/`RiksbyggenProvider`** — medvetna stubbar, blockerade av
  att relevant innehåll sitter bakom inloggning hos förvaltaren; kräver ett
  produktbeslut (t.ex. formellt samarbete) snarare än mer kodarbete.
- **`BolagsverketDocumentListProvider`** — medveten stub; ekonomiska
  föreningar kan ännu inte lämna årsredovisningar digitalt till
  Bolagsverket.
- **Fler externa käll-connectors** än allabrf.se — endast en kandidat
  (svenskbrf.se) benchmarkad hittills, avvisad.
- **Autentisering/inloggning** — inte byggt i någon sprint hittills.
- **Population Discovery utanför Partille+Mölndal** — arkitekturen
  (BRF-019B, 2026-08-19; skalningssäkrad i BRF-019C, 2026-08-19: generell
  paginering + nästlad kommunstruktur + asynkron körning; Bolagsverket-
  verifieringslager i BRF-019E, 2026-08-19) är kommun-agnostisk.
  Produktionskörning är GODKÄND (i kod) för Partille OCH Mölndal
  (BRF-019F, skarpt körd 2026-08-19). Göteborg KVARSTÅR HÅRT blockerat —
  inget godkännande givet i någon sprint hittills (~1700+
  Bolagsverket-anrop, en helt annan skala som kräver ett eget, separat
  GO/NO-GO-beslut).
- **Import/apply från `BrfCandidate` till `Brf`** — medvetet INTE byggt
  i BRF-019B. Godkännande av en kandidat ändrar endast dess egen status;
  en separat, kontrollerad apply-fas krävs innan en godkänd kandidat kan
  bli en riktig `Brf`-rad.
- **Bolagsverket/SCB:s officiella bulkfil som Population-källa** —
  `BrfPopulationSource.BULK_FILE` är ett reserverat enum-värde utan
  fungerande implementation; `bolagsverket.se` är genomgående bot-skyddat
  och blockerade all verifiering i BRF-019B. Nuvarande produktionskälla
  är svenskbrf.se (`SVENSKBRF_DIRECTORY`).
- **Website discovery för redan kända BRF:er utan webbplats** — explicit
  utanför BRF-019B:s scope (inget Brave Search/SerpApi/Google Search,
  ingen ny `WebsiteCandidate`-modell). Kvarstår som planerat arbete,
  villkorat av samma `SearchProvider`-leverantörsbeslut som nämns ovan.

### Korrigering av tidigare dokumentation

- **Bolagsverket-miljö:** tidigare poster i detta dokument har angett att
  Bolagsverket-integrationen är "liveverifierad mot en TESTMILJÖ" och att
  en produktionskörning "inte är bekräftat genomförd". BRF-019A
  verifierade säkert (endast miljönamn/bas-URL, aldrig credentials) att
  `BOLAGSVERKET_ENVIRONMENT=production` faktiskt är aktivt, och att
  samtliga 199 BRF:er har en riktig Bolagsverket-snapshot importerad
  (`lastFullImportAt: 2026-08-17`) — dvs. produktionsanrop HAR skett.
  Exakt när miljön växlades från test till produktion kunde inte
  fastställas retroaktivt ur denna dokumentation och lämnas som en
  okänd historisk lucka snarare än att gissas.

### Väntar på mänsklig granskning / beslut

- 16 rader från grundimporten (BRF-002) flaggade för granskning
  (lägenhetsantal-outlier, fleråriga byggår, förvaltarlösa TYP=Övriga-rader).
- Bolagsverkets granskningskö (adressavvikelser) och styrelse-/
  kontaktgranskningskön (`/board-contacts/review`) innehåller löpande fynd
  som väntar på mänsklig verifiering/avvisning — detta är AVSETT löpande
  arbete, inte en brist.
- Efter den fulla massdiscovery-körningen (2026-08-18) och BRF-018
  (2026-08-19): 444 dokumentkandidater och 70 externa källkandidater
  väntar på granskning — båda köerna har nu en sidoöverskridande,
  paginerad granskningssida (`/documents/candidates` respektive
  `/external-sources/review`). Detta är AVSETT löpande arbete.
- Ett beslut om `SearchProvider`-leverantör (Brave rekommenderat om
  grönljusat).
- Ett beslut om hur HSB/Riksbyggen-täckningen ska lösas (inloggnings-
  integration eller accepterad manuell komplettering).
- Efter BRF-019B (2026-08-19): 23 av Partilles 24 nya `BrfCandidate`-rader
  väntar fortfarande på granskning på `/brfs/candidates` (AVSETT löpande
  arbete, ej massgranskat i pilotsprinten). Ett särskilt beslut kvarstår
  för tre kandidater med identisk adress ("Sälen"-trion, se BRF-019B-
  posten ovan) — legitima samlokaliserade föreningar eller källfel.
- Ett explicit GO/NO-GO-beslut från användaren om Population Discovery
  ska köras för Göteborg (senaste rekommendation lämnad i BRF-019F:s
  slutrapport 2026-08-19, körningen är INTE startad — Mölndal godkändes
  och kördes i BRF-019F).
- Efter BRF-019F (2026-08-19): **121 nya Mölndal-`BrfCandidate`-rader**
  väntar på mänsklig granskning på `/brfs/candidates?municipality=Mölndal`
  (118 PENDING/NOT_BRF att bedöma, 1 IDENTITY_CONFLICT att bekräfta/
  avvisa som dubblett) — AVSETT löpande arbete, ingen massgranskning
  gjord i sprinten. Rekommenderad prioritering: de två
  `NOT_VERIFIABLE`-posterna (möjligt källdatafel, se BRF-019F-posten) och
  NAME_CONFLICT-fallet ("Cityhuset i Norrköping") bör granskas tidigt.
- `nameConflict`/`verificationOutcome` saknar fortfarande en dedikerad
  visuell indikator i `/brfs/candidates` (noterat i BRF-019E, bekräftat
  igen mot riktig data i BRF-019F) — rekommenderad, liten, egen sprint.

### Kända historiska luckor i denna dokumentation

Följande kunde INTE verifieras med säkerhet från befintligt underlag och
bör läsas med detta i åtanke:

1. **Exakt sprintbeteckning** för migrationen `20260814135207_bolagsverket_bulk_check`
   (grundfunktionen för Bolagsverket-masskontroll) — ingen kodkommentar
   namnger denna sprint.
2. **Exakt inbördes ordning** mellan BRF-005E och BRF-015 (båda 2026-08-17,
   men BRF-005E har inget eget identifierbart schematillägg att fästa en
   tidsstämpel vid).
3. **Exakta testantal och fullständiga buggistor** för BRF-004D-B,
   BRF-005B, BRF-005C, BRF-005D, BRF-005E och BRF-015 — dessa sprintar
   saknar egna prosarapporter; endast det som kunde bekräftas via
   kodkommentarer, testfilers existens och schemaändringar återges här.
4. **Om ytterligare, helt onämnda sprintar** kan ha ägt rum utan att lämna
   några spår i kod, schema eller migrationer — detta dokument kan endast
   rekonstruera det som lämnat ett verifierbart avtryck.
