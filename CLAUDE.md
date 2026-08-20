# CLAUDE.md — BRF-Portalen

Version: 1.0

Projekt: BRF-Portalen / BRF Navigator

Projektrot: C:\Projekt\BRF-Portalen

---

# 1. Projektets syfte

BRF-Portalen är ett internt informations-, analys- och prospekteringsverktyg för bostadsrättsföreningar.

Initialt fokus är större BRF:er i Göteborgsområdet.

Portalen ska samla och strukturera information om framför allt:

* bredbandsleverantörer
* TV-leverantörer
* gruppavtal
* bredbandshastigheter
* TV-paket
* priser
* pris per lägenhet/månad
* totala kostnader
* avtalsperioder
* avtalsförfall
* uppsägningstider
* leverantörshistorik
* årsredovisningar
* ekonomiska planer
* stadgar
* andra relevanta BRF-dokument

Systemet ska senare stödja automatiserad datainsamling, dokumentanalys, AI-extraktion, avtalsradar, prospekteringsanalys och leverantörsanalys.

---

# 2. Beslutad teknikstack

Frontend:

* Next.js
* App Router

Backend:

* NestJS

Databas:

* PostgreSQL 16

ORM:

* Prisma

Dokumentlagring:

* Separat från PostgreSQL
* Abstraheras bakom StorageProvider
* Lokal lagring i utvecklingsmiljö
* Förberett för framtida object storage

Sökning:

* PostgreSQL Full Text Search
* pg_trgm
* DocumentText lagras per sida

Ingen extern sökmotor ska införas utan konkret behov och godkännande.

---

# 3. Projektisolering — mycket viktigt

BRF-Portalen är ett helt separat projekt.

Projektrot:

C:\Projekt\BRF-Portalen

Stadsnätsportalen är ett annat projekt och får INTE ändras från BRF-Portalen.

Ändra aldrig filer, konfiguration, databas, Docker-volymer eller containers som tillhör:

C:\Projekt\Stadsnatsportalen

när du arbetar med BRF-Portalen.

Om information behöver hämtas från ett annat projekt för jämförelse ska detta normalt göras read-only.

---

# 4. Portar och Docker

BRF-Portalen ska kunna köras parallellt med Stadsnätsportalen.

Reserverade BRF-portar:

Frontend:
3100

Backend/API:
4100

PostgreSQL host:
5434

PostgreSQL container:
5432

Docker Compose project:
brf-portalen

PostgreSQL container:
brf-portalen-db

Databas:
brf_portalen

Persistent volume:
brf_portalen_pgdata

Ändra inte dessa portar utan konkret anledning.

Verifiera portkonflikt innan eventuell förändring.

---

# 5. Arbetsmandat inom godkänd sprint

När användaren uttryckligen har godkänt en sprint får du arbeta självständigt inom sprintens scope.

Du får utan ytterligare godkännande:

* läsa projektfiler
* lista kataloger
* söka i kodbasen
* skapa projektfiler
* ändra projektfiler
* refaktorera inom sprintens scope
* installera normala projektberoenden
* köra npm-kommandon
* köra Prisma generate
* köra Prisma validate
* skapa och köra normala lokala migrationer inom godkänd sprint
* köra lint
* köra typecheck
* köra unit tests
* köra integration/e2e-tester
* köra build
* starta utvecklingsservrar
* stoppa utvecklingsservrar
* starta/stoppa BRF-Portalens Docker Compose-miljö
* läsa loggar
* kontrollera processer och portar
* felsöka
* korrigera fel inom sprintens scope
* skapa tester
* uppdatera projektdokumentation

Ställ inte onödiga frågor om sådant du själv säkert kan verifiera genom projektfiler, kod, databasstruktur, loggar eller tester.

---

# 6. Operationer som alltid kräver särskild försiktighet

Gör inte destruktiva operationer mot värdefull data utan uttryckligt godkännande.

Det inkluderar:

* DROP DATABASE
* DROP TABLE med relevant data
* TRUNCATE med relevant data
* mass-DELETE
* prisma migrate reset på databas med relevant data
* radering av importerad BRF-data
* radering av årsredovisningar
* radering av originaldokument
* radering av Docker-volymer med relevant data
* återställning som skriver över relevant data

Använd inte destruktiva genvägar enbart för att få en migration eller ett test att fungera.

Under tidig utveckling innan riktig data importerats får normala lokala utvecklingsmigrationer hanteras pragmatiskt, men kontrollera alltid databasens innehåll innan destruktiv reset.

---

# 7. Git

Gör inga skrivande Git-operationer om användaren inte uttryckligen ber om det.

Det inkluderar:

* commit
* push
* pull
* merge
* rebase
* reset
* branch-radering
* force-operationer

Read-only Git-status/logg får användas när relevant.

Git hanteras separat tills annat beslutas.

---

# 8. Grundläggande datamodell

Följande semantik är beslutad.

## Brf

Brf representerar bostadsrättsföreningen.

OrganisationNumber används som viktig identifierare/dubblettskydd där möjligt.

Historisk information ska inte förstöras när ny information tillkommer.

## ManagingAgent

Förvaltare ska normaliseras till egen entitet där relevant.

Exempel:

* SBC
* HSB
* Riksbyggen

Undvik onödig fritext för information som bör kunna analyseras strukturerat.

## Supplier

Leverantörer är separata entiteter.

Exempel:

* Tele2
* Telia
* Telenor
* Sappa
* Bahnhof
* Bredband2

SupplierAlias används för alternativa namn och framtida automatisk matchning.

Exempel:

Tele2 Sverige AB → Tele2

---

# 9. Agreement-semantik

Agreement representerar det kommersiella/juridiska avtalshöljet.

Agreement äger INTE Supplier direkt.

Exempel:

Agreement:
"Gruppavtal TV + bredband 2025–2030"

Agreement kan innehålla flera AgreementService.

Agreement hanterar bland annat:

* startDate
* endDate
* noticePeriodMonths
* contractLengthMonths
* status

Gamla avtal får inte skrivas över när ett nytt avtal tecknas.

---

# 10. AgreementService-semantik

AgreementService representerar:

tjänst + leverantör + giltighetsperiod.

AgreementService innehåller bland annat:

* serviceType
* supplierId
* validFrom
* validTo
* speedDown
* speedUp
* tvPackageName
* groupAgreement

Leverantörshistorik utläses via AgreementService.

Exempel:

Agreement 2022–2029

BROADBAND:
Tele2
2022–2024

BROADBAND:
Telenor
2025–

TV:
Tele2
2022–

En faktisk förändring över tid ska normalt skapa en ny AgreementService-rad.

En korrigering av vår kunskap om samma historiska tjänst ska normalt hanteras via evidence, inte genom att skapa falsk historik.

---

# 11. Evidence och provenance

Spårbarhet är ett kärnkrav.

Använd relationsbaserad evidence med riktiga foreign keys.

Ingen generell entityType + entityId polymorf provenance-modell ska användas.

Beslutade modeller inkluderar:

AgreementFieldEvidence

och

AgreementServiceFieldEvidence.

Evidence är append-only.

Gamla evidensrader ska normalt inte raderas.

Felaktig evidens kan markeras som retraherad med retractedAt.

Flera källor ska kunna stödja samma datapunkt.

---

# 12. Datakvalitet

Minst följande nivåer används:

VERIFIED
Direkt verifierad mot trovärdig källa.

CALCULATED
Matematiskt beräknad från andra kända datapunkter.

INFERRED
Maskinellt/AI-tolkad men ännu inte verifierad.

UNKNOWN
Kvalitet eller källa är okänd.

VIKTIGT:

Senaste evidence-raden är inte automatiskt sanningen.

En ny INFERRED-källa får exempelvis inte automatiskt ersätta eller nedgradera en tidigare VERIFIED-uppgift.

Huvudfältet på Agreement/AgreementService är det godkända operativa värdet.

Evidence beskriver varför vi tror på värdet och vilka källor som stöder eller historiskt har stött det.

Om resolver-logik senare införs måste kvalitet, review-status och relevans vägas in — inte bara createdAt.

---

# 13. Source och SourceReference

Source beskriver ursprungskällan.

Exempel:

* DOCUMENT
* WEBSITE
* EMAIL
* MANUAL_ENTRY
* EXCEL_IMPORT
* AI_INFERENCE
* OTHER

SourceReference pekar på den konkreta delen av källan.

Exempel:

Årsredovisning 2025
sida 17
relevant textutdrag

Faktabärande tabeller använder riktiga FK-relationer till SourceReference.

Ingen polymorf entityType/entityId-lösning.

---

# 14. PriceRecord

Prishistorik ska vara append-only.

Pris får kopplas till:

* hela Agreement
  ELLER
* en specifik AgreementService

men inte båda samtidigt.

Använd XOR-princip med riktiga foreign keys och constraint.

Exempel:

Bredband:
89 kr/lgh/mån
→ AgreementService

TV:
49 kr/lgh/mån
→ AgreementService

Kombinerat gruppavtal:
129 kr/lgh/mån
→ Agreement

Agreement-pris och AgreementService-priser för samma faktureringsperiod är alternativa faktureringsgranulariteter och får inte automatiskt dubbelräknas.

---

# 15. CALCULATED-priser

PriceCalculationBasis används för spårbarhet av beräknade priser.

Exempel:

Årsredovisning:
360 000 kr/år

Antal lägenheter:
200

Beräkning:
150 kr/lägenhet/månad

PriceCalculationBasis ska lagra de numeriska ögonblicksbilder som faktiskt användes.

Detta är viktigt eftersom exempelvis Brf.apartmentCount senare kan korrigeras utan att en historisk beräkning ändrar innebörd.

Ett CALCULATED PriceRecord ska ha tillräcklig CalculationBasis för att beräkningen ska kunna förstås och verifieras.

Ingen generell formelmotor ska byggas utan konkret behov.

---

# 16. Dokumentarkitektur

Originaldokument är värdefulla källdokument.

Systemet ska skilja mellan:

1. Originaldokument
2. Extraherad text
3. ExtractedFinding
4. Verifierad strukturerad data

Original-PDF ska inte lagras som binärdata i PostgreSQL.

Databasen lagrar metadata och logisk storage key/path.

Original-PDF får inte modifieras av OCR, textutvinning eller AI-processer.

Metadata bör bland annat innehålla:

* BRF
* dokumenttyp
* dokumentår
* originalfilnamn
* storagePath/storageKey
* source URL
* source
* hämtningstid
* SHA-256-hash
* MIME-type
* filstorlek

---

# 17. DocumentText

Dokumenttext ska lagras per sida.

Exempel:

documentId
pageNumber
rawText

Det möjliggör:

Tele2
→ Årsredovisning 2025
→ sida 17

Fulltextsökning ska primärt använda PostgreSQL.

Förbered:

* tsvector
* GIN-index
* pg_trgm

Ingen Elasticsearch/Meilisearch ska införas utan konkret behov.

---

# 18. ExtractedFinding

Crawler/AI-fynd ska först landa som kandidater.

De ska inte automatiskt bli verifierade avtal.

ExtractedFinding ska kunna innehålla:

* originaltext
* SourceReference
* identifierad Supplier
* identifierad avtalstid
* AI confidence
* verification status
* eventuell länk till godkänt Agreement

Mänsklig verifiering ska kunna ske innan ett fynd påverkar godkända operativa avtalsdata.

---

# 19. AgreementService-overlap

Oavsiktliga överlappningar för samma tjänst ska kunna upptäckas.

Lägg inte en alltför strikt databasconstraint på endast:

(agreementId, serviceType)

innan verklig data visat att detta alltid är korrekt.

Legitima parallella tjänster kan förekomma.

Börja med tydlig service-layer-validering.

En hård PostgreSQL EXCLUDE-constraint får införas senare när rätt affärsnyckel är bekräftad.

---

# 20. Dokument- och datahistorik

Historik ska bevaras.

Skriv inte över gamla:

* avtal
* tjänsteperioder
* priser
* dokument
* evidence
* källor

bara för att nyare information hittas.

Systemet ska senare kunna visa exempelvis:

Tele2 → Telenor → Sappa

och:

129 kr → 139 kr → 149 kr

samt flera års årsredovisningar för samma BRF.

---

# 21. Crawler och extern datainsamling

Storskalig crawling får inte köras utan uttryckligt godkännande.

När crawler senare implementeras ska den:

* använda rimlig request rate
* undvika onödig belastning
* logga källa
* logga hämtningstid
* bevara provenance
* undvika dubbletter
* kunna återuppta avbrutna jobb
* separera fynd från verifierad data

Små uttryckligen godkända testkörningar får göras inom aktuell sprint.

---

# 22. Tester och verifiering

Efter implementation ska relevanta kontroller köras.

Exempel:

* Prisma validate
* Prisma generate
* lint
* typecheck
* unit tests
* integration/e2e när relevant
* frontend build
* backend build

Om test eller build misslyckas på grund av implementationen:

felsök och korrigera självständigt inom sprintens scope.

Rapportera inte bara första felet om det rimligen kan lösas.

Ändra inte korrekta tester bara för att få grönt resultat.

---

# 23. Scope-disciplin

Implementera aktuell sprint.

Bygg inte större framtida funktioner bara för att de verkar användbara.

Om en framtida förbättring upptäcks:

* dokumentera den
* lägg den som rekommenderat nästa steg
* implementera den inte utanför sprintens scope

---

# 24. Nuvarande sprint

SPRINT BRF-001 är godkänd för implementation.

BRF-001 omfattar:

* projektstruktur
* Next.js frontend
* NestJS backend
* PostgreSQL
* Prisma
* beslutad datamodell
* migrationsgrund
* constraints/index
* pg_trgm
* DocumentText/fulltext-förberedelse
* lokal utvecklingskonfiguration
* arkitekturdokumentation
* relevanta builds/tester/verifieringar

BRF-001 omfattar INTE:

* Excel-import
* skarp BRF-dataimport
* crawler
* extern datainsamling
* AI-extraktion
* prospekteringspoäng
* avtalsradar
* avancerad UI-funktionalitet

---

# 25. Slutrapport för sprint

När en sprint är klar ska rapporten minst innehålla:

* vad som implementerades
* vilka centrala filer som skapades/ändrades
* databas/schema/migrationer
* viktiga tekniska beslut
* tester och verifieringsresultat
* körande portar och tjänster
* eventuella kvarstående problem
* rekommenderat nästa steg

Arbeta självständigt inom sprintens godkända scope och undvik onödiga kontrollfrågor.

# Mandat för självständigt utvecklingsarbete

## Mandat för självständigt utvecklingsarbete

Claude har mandat att självständigt utföra normala och icke-destruktiva utvecklingsåtgärder inom:

`C:\Projekt\BRF-Portalen`

utan att fråga användaren om godkännande för varje enskilt steg.

Detta omfattar bland annat:

* läsa, skapa och ändra filer inom BRF-Portalen
* skapa temporära testfiler inom projektet
* köra Node-, npm-, npx-, NestJS-, Prisma- och TypeScript-kommandon
* installera normala projektberoenden via npm
* köra build, lint, typecheck och tester
* köra Jest
* köra lokala scripts
* använda Python för analys och verifiering
* läsa och analysera Excel-, JSON-, PDF- och textfiler inom projektet
* köra lokala smoke tests
* skapa och ta bort egna temporära testfiler
* köra Prisma generate/validate/format
* skapa och applicera godkända migrationsändringar inom aktuell sprint
* läsa och skriva mot BRF-Portalens lokala utvecklingsdatabas
* starta BRF-Portalens frontend på port 3100
* starta BRF-Portalens backend på port 4100
* använda BRF-Portalens PostgreSQL på port 5434
* göra HTTP-anrop mot localhost:3100 och localhost:4100
* navigera och testa BRF-Portalen i webbläsaren
* använda scratchpad för temporära analyser och tester
* felsöka och korrigera fel inom den godkända sprintens scope

Claude ska i första hand själv verifiera resultat genom tester, typecheck, lint, build och relevanta smoke tests istället för att fråga användaren om varje normalt utvecklingssteg.

### Åtgärder som fortfarande kräver försiktighet

Claude ska inte utan uttryckligt mandat:

* ändra eller stoppa Stadsnätsportalen
* stoppa processer som inte verifierats tillhöra BRF-Portalen
* använda generella destruktiva processkommandon
* radera BRF-data eller dokument permanent
* radera databaser eller Docker-volymer
* köra destruktiva databasoperationer utanför uttryckligen godkänd migration/sprint
* använda `npm audit fix --force` eller motsvarande tvingande uppgraderingar
* göra Git-operationer
* skriva utanför `C:\Projekt\BRF-Portalen` annat än Claudes egen temporära scratchpad
* göra systemomfattande installationer eller konfigurationsändringar

### Parallell utveckling

BRF-Portalen och Stadsnätsportalen ska alltid kunna köras parallellt.

BRF-Portalen:

* Frontend: 3100
* Backend: 4100
* PostgreSQL: 5434

Stadsnätsportalen:

* Frontend: 3000
* Backend: 4000

Innan en process stoppas ska Claude verifiera att processen faktiskt tillhör `C:\Projekt\BRF-Portalen`.

Processer som tillhör Stadsnätsportalen eller andra projekt ska alltid lämnas orörda.

Denna verifiering görs i praktiken av `scripts\stop.ps1` (se nästa sektion) — se den sektionen för hur ägarskap avgörs.

# Dev-launcher och processidentitet

BRF-Portalen har en egen dev-launcher i `scripts\`:

* `scripts\start.ps1` — startar Postgres (Docker), backend (4100) och frontend (3100). Idempotent: om en port redan har en verifierad SAME_PROJECT-process lyssnande startas ingen dubblett. Om porten ägs av en OTHER_PROJECT- eller UNKNOWN-process avbryts starten med fel istället för att starta bredvid en oklassificerad granne.
* `scripts\stop.ps1` — stoppar backend/frontend + Postgres-containern (stop, ej borttagning). Dödar hela processträdet (alla efterkommande, inte bara den port-lyssnande processen) för att undvika kvarblivna wrapper-fönster.
* `scripts\restart.ps1` — stop.ps1 följt av start.ps1, med hälsopollning mot `/health` och `/` istället för fasta väntetider.
* `scripts\status.ps1` — read-only. Visar Docker-status, portstatus med identitetsklassificering, hälsokontroll och aktuell runtime-state. Ändrar aldrig något.
* `scripts\lib\ProcessIdentity.psm1` — den rena, testbara beslutslogiken (klassificering + processträd-hantering). `scripts\lib\ProcessIdentity.Tests.ps1` kör deterministiska regressionstester mot fixture-data (inga riktiga processer krävs).

**Processidentitet (SAME_PROJECT / OTHER_PROJECT / UNKNOWN):**

En process klassificeras genom att söka efter "BRF-Portalen" resp. "Stadsnatsportalen"/"prisportal-stadsnat" i BÅDE processens egen kommandorad OCH hela dess förfaderkedja (parent, grandparent, ...). Detta är nödvändigt eftersom en kompilerad backend-process ofta har en kommandorad utan sökväg (t.ex. `node --enable-source-maps dist/src/main.js`) medan förfadern (bash/cmd/pwsh) som gjorde `cd C:\Projekt\BRF-Portalen\backend` bär den avgörande informationen. Träffar båda markörerna samtidigt (motsägelsefullt), eller ingen alls, blir resultatet alltid UNKNOWN — logiken gissar aldrig.

**Runtime-state:** `start.ps1` skriver `.runtime\dev-processes.json` (gitignorad) med PID, CommandLine och CreationDate för de processer den själv startade. `stop.ps1` litar aldrig blint på denna fil — varje post verifieras mot den levande processen (alla tre fält måste matcha) innan något stoppas, som skydd mot att Windows återanvänt samma PID till en annan process.

**Regler för Claude och andra samtidiga sessioner:**

* Använd alltid `scripts\start.ps1` / `scripts\stop.ps1` / `scripts\restart.ps1` istället för att köra `npm run dev` / `npm run start:dev` / `node dist\...` direkt — det håller identitets- och processträd-spårningen tillförlitlig för alla (inklusive andra samtidiga Claude-sessioner eller terminaler).
* Döda aldrig en process enbart baserat på processnamn, `node.exe`, portnummer eller PID. Ägarskap ska alltid verifieras via klassificeringslogiken ovan (eller motsvarande resonemang) innan en process stoppas.
* UNKNOWN- och OTHER_PROJECT-klassificerade processer får ALDRIG stoppas automatiskt, oavsett vilken port de lyssnar på.
* Inget globalt processrensningskommando (t.ex. `Get-Process node | Stop-Process`) får någonsin köras.
* Stadsnätsportalen (och alla andra projekt) får endast observeras read-only för isoleringsverifiering — aldrig stoppas, startas om, ändras eller få sina Docker-containrar manipulerade från en BRF-Portalen-session.

# Obligatorisk projektdokumentation

## DOKUMENTATION.md

Projektet ska ha en fil i projektroten:

`DOKUMENTATION.md`

Denna fil är projektets permanenta, kronologiska utvecklingslogg.

Claude ska uppdatera `DOKUMENTATION.md` i samband med **varje avslutad sprint och varje större funktionell förändring**.

Detta är en obligatorisk del av Definition of Done.

En sprint eller större ändring får inte rapporteras som `Klar` innan dokumentationen har uppdaterats.

## Vad som ska dokumenteras

För varje sprint eller större förändring ska en ny sektion läggas till.

Format:

### YYYY-MM-DD — SPRINT BRF-XXX — Namn

**Syfte**

Kort beskrivning av varför ändringen gjordes.

**Genomfört**

Beskriv de viktigaste förändringarna i funktionalitet, backend, frontend och datamodell.

**Databas/schema**

Lista migrationer, nya modeller, enums, relationer eller andra schemaändringar.

Om inga schemaändringar gjordes:

`Inga schemaändringar.`

**API**

Dokumentera nya eller förändrade endpoints och deras huvudsakliga syfte.

Om inga API-förändringar gjordes:

`Inga API-förändringar.`

**Frontend/UI**

Beskriv nya eller förändrade sidor, routes, tabeller, formulär, filter och andra användargränssnitt.

**Arkitektur**

Beskriv viktiga tekniska eller arkitekturella beslut och varför de fattades.

Dokumentera även medvetet valda begränsningar.

**Datapåverkan**

Dokumentera om verklig data:

* skapades
* ändrades
* raderades
* importerades
* migrerades

Om ingen verklig data ändrades ska detta uttryckligen stå:

`Ingen befintlig produktions-/BRF-data ändrades.`

**Tester och verifiering**

Dokumentera:

* antal tester
* nya tester
* typecheck
* lint
* build
* e2e
* browserverifiering
* eventuell pilot mot riktiga källor

**Buggar upptäckta**

Lista relevanta buggar som upptäcktes och hur de löstes.

Om inga:

`Inga nya buggar upptäcktes.`

**Kända begränsningar**

Dokumentera sådant som fortfarande inte fungerar eller medvetet lämnats till senare.

Dölj aldrig en känd begränsning för att få sprinten att framstå som färdig.

**Nästa rekommenderade steg**

Beskriv kort vad som naturligt bör göras härnäst.

---

## Dokumentationsprinciper

`DOKUMENTATION.md` ska vara kronologisk.

Äldre historik får normalt inte skrivas om eller raderas.

Nya sprintar läggs till som nya poster.

Dokumentationen ska beskriva vad som **faktiskt implementerades**, inte bara vad sprintuppdraget ursprungligen bad om.

Om implementationen avviker från sprintplanen ska avvikelsen dokumenteras.

Skriv konkreta namn på:

* modeller
* endpoints
* routes
* viktiga filer/moduler
* migrationsnamn
* externa integrationer

när det hjälper framtida felsökning och förståelse.

Undvik däremot att göra `DOKUMENTATION.md` till en dump av varje ändrad kodrad.

Fokus är:

**Vad ändrades? Varför? Hur fungerar det? Hur verifierades det? Vad återstår?**

---

## Förhållande till annan dokumentation

Använd dokumentationsfilerna enligt följande:

### `CLAUDE.md`

Permanenta instruktioner för hur Claude ska arbeta med projektet.

### `DOKUMENTATION.md`

Kronologisk historik över projektets utveckling och genomförda sprintar.

### `docs/PROJECT_STATUS.md`

Aktuell status över vad som finns implementerat och vad som återstår.

### `docs/ARCHITECTURE.md`

Nuvarande tekniska arkitektur och viktiga arkitekturbeslut.

Undvik onödig duplicering mellan filerna.

`DOKUMENTATION.md` berättar **vad som hände över tid**.

`PROJECT_STATUS.md` berättar **var projektet står nu**.

`ARCHITECTURE.md` berättar **hur systemet är uppbyggt**.

---

# Definition of Done

För varje sprint ska Claude innan slutrapport:

1. Köra relevanta tester och verifieringar.
2. Uppdatera `DOKUMENTATION.md`.
3. Uppdatera `docs/PROJECT_STATUS.md`.
4. Uppdatera `docs/ARCHITECTURE.md` endast om arkitekturen faktiskt förändrats.
5. Kontrollera att dokumentationen motsvarar den implementation som faktiskt finns.
6. Därefter lämna sprintens slutrapport.

Slutrapporten ska innehålla:

`Dokumentation: DOKUMENTATION.md och PROJECT_STATUS.md uppdaterade.`

En sprint betraktas inte som färdig innan dessa dokumentationssteg är genomförda.

---

# Mindre ändringar mellan sprintar

Även större ändringar som görs utanför en namngiven sprint ska dokumenteras.

Använd då format:

### YYYY-MM-DD — ÄNDRING — Kort beskrivning

Små kosmetiska ändringar, rena typo-fixar eller trivial kodformatering behöver inte skapa en separat post.

Flera små relaterade ändringar under samma arbetsmoment får sammanfattas i en gemensam post.

Claude ska använda omdöme och undvika dokumentationsbrus.




