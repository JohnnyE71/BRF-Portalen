# CLAUDE.md — BRF-Portalen

Version: 1.0

Projekt: BRF-Portalen / BRF Navigator

Projektrot: C:\Projekt\BRF-Portalen

**Dokumentationsstädning 2026-09-09:** Denna fil kondenserades från ~239k till målintervallet 50-80k tecken. Fullständig bakgrund till varje permanent regel flyttades ordagrant till `docs/VALIDATION_HISTORY.md` (inget innehåll togs bort). Se `## Referensdokument` längst ner.

---

## Kritiska regler (snabbreferens)

De viktigaste "gör aldrig"-reglerna. Fullständig kontext för varje punkt finns i respektive sektion nedan.

- **Rör aldrig `C:\Projekt\Stadsnatsportalen`** — inga filer, ingen databas, inga Docker-containrar/volymer, inga processer. Endast read-only-observation tillåten. Se §3.
- **Döda aldrig en process baserat enbart på processnamn/port/PID.** Ägarskap verifieras alltid via SAME_PROJECT/OTHER_PROJECT/UNKNOWN-klassificeringen (`scripts\lib\ProcessIdentity.psm1`) innan något stoppas. UNKNOWN och OTHER_PROJECT stoppas ALDRIG. Se "Dev-launcher och processidentitet".
- **Använd alltid `scripts\start.ps1`/`stop.ps1`/`restart.ps1`** istället för `npm run dev`/`npm run start:dev` direkt.
- **Bygg aldrig `backend/dist/` eller `frontend/.next` medan respektive watch-/dev-server lever.**
- **Inga destruktiva databasoperationer** (DROP DATABASE/TABLE, TRUNCATE, mass-DELETE, `prisma migrate reset` mot data med relevant innehåll) utan uttryckligt godkännande. Kontrollera alltid databasens innehåll innan destruktiv reset. Se §6.
- **Inga skrivande Git-operationer** (commit/push/pull/merge/rebase/reset/branch-radering/force) utan uttrycklig begäran. Se §7.
- **Historik skrivs aldrig över** — avtal, tjänsteperioder, priser, dokument, evidens och källor bevaras alltid; ny information läggs till, ersätter inte. Se §20.
- **Ingen polymorf `entityType`+`entityId`-provenance** — evidens/källkopplingar använder alltid riktiga foreign keys. Se §11/§13.
- **Secrets (Lantmäteriet-credentials, OAuth-tokens, API-nycklar) lämnar ALDRIG processminnet** — aldrig i logg, UI, testoutput, dokumentation eller versionshantering.
- **Stäng aldrig Chrome-processen eller -flikar som rutinmässig städning** mellan sprintar.
- **Storskalig crawling/extern datainsamling kräver uttryckligt godkännande** utanför aktuell sprint. Se §21.
- **DOKUMENTATION.md, `docs/PROJECT_STATUS.md` och `/development-history` uppdateras vid varje avslutad sprint** — en sprint är inte klar förrän dokumentationen är det. Se "Definition of Done".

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

**Historisk anmärkning (tillagd vid dokumentationsstädning 2026-09-09):** Nedanstående beskriver ALLRA FÖRSTA sprinten (BRF-001, projektgrunden) och är för länge sedan avslutad och godkänd — texten bevaras oförändrad nedan som historisk referens för vad grundsprinten omfattade. **Se `## Aktuell status` längre ner i denna fil för var projektet faktiskt står idag**, och `docs/PROJECT_STATUS.md` (SSOT, senaste sprint överst) för fullständig, kronologisk sprintstatus.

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
* `scripts\stop.ps1` — stoppar backend/frontend + Postgres-containern (stop, ej borttagning). Sedan BRF-INFRA-001 (2026-09-04): hittar och stänger SAMTLIGA SAME_PROJECT-processFAMILJER i en svep — både den/de som just nu äger port 3100/4100 OCH eventuella ORPHAN-familjer (samma sorts BRF-Portalen-process, men utan portägarskap just nu, t.ex. en kvarglömd `nest start --watch`-instans) — verifierar 0 kvar efteråt.
* `scripts\restart.ps1` — stop.ps1 följt av start.ps1, med hälsopollning mot `/health` och `/` istället för fasta väntetider. **Kanonisk väg för omstart** — föredra alltid detta framför separata `stop.ps1`+`start.ps1`-anrop.
* `scripts\status.ps1` — read-only. Visar en kompakt Backend/Frontend/Orphans-sammanfattning överst (byggd på SAMMA familjelogik skarpa skripten använder — BRF-072A-principen om delad urvalslogik), därefter Docker-status, portstatus med identitetsklassificering, hälsokontroll och aktuell runtime-state. Ändrar aldrig något.
* `scripts\lib\ProcessIdentity.psm1` — den rena, testbara beslutslogiken. Sedan BRF-INFRA-001: processer grupperas som en oriktad grafKOMPONENT (`Get-ProcessComponents`) istället för ett riktat träd nedåt från port-ägaren — nödvändigt eftersom port-ägaren i en `nest start --watch`-kedja (pwsh → npm-cli.js → cmd.exe → nest.js watch → cmd.exe → node) är ett LÖV, inte roten; "sök nedåt från port-ägaren" hittar därför aldrig den faktiska watch-roten. `Get-BrfPortalenProcessFamilies` slår samman komponent+portägarskap till en färdig familjelista (`Identity`/`PortRole`/`IsOrphan`); `Stop-ProcessFamily` är den ENDA funktion som anropar `Stop-Process` och vägrar (kastar undantag) för allt som inte är verifierat SAME_PROJECT INNAN något sådant anrop görs. `scripts\lib\ProcessIdentity.Tests.ps1` kör 41 deterministiska regressionstester mot fixture-data (inga riktiga processer krävs).

**Processidentitet (SAME_PROJECT / OTHER_PROJECT / UNKNOWN):**

En process klassificeras genom att söka efter "BRF-Portalen" resp. "Stadsnatsportalen"/"prisportal-stadsnat" i BÅDE processens egen kommandorad OCH hela dess förfaderkedja (parent, grandparent, ...). Detta är nödvändigt eftersom en kompilerad backend-process ofta har en kommandorad utan sökväg (t.ex. `node --enable-source-maps dist/src/main.js`) medan förfadern (bash/cmd/pwsh) som gjorde `cd C:\Projekt\BRF-Portalen\backend` bär den avgörande informationen. Träffar båda markörerna samtidigt (motsägelsefullt), eller ingen alls, blir resultatet alltid UNKNOWN — logiken gissar aldrig.

**Runtime-state:** `start.ps1` skriver `.runtime\dev-processes.json` (gitignorad) med PID, CommandLine och CreationDate för de processer den själv startade. `stop.ps1` litar aldrig blint på denna fil — varje post verifieras mot den levande processen (alla tre fält måste matcha) innan något stoppas, som skydd mot att Windows återanvänt samma PID till en annan process.

**Regler för Claude och andra samtidiga sessioner:**

* Använd alltid `scripts\start.ps1` / `scripts\stop.ps1` / `scripts\restart.ps1` istället för att köra `npm run dev` / `npm run start:dev` / `node dist\...` direkt — det håller identitets- och processträd-spårningen tillförlitlig för alla (inklusive andra samtidiga Claude-sessioner eller terminaler).
* Döda aldrig en process enbart baserat på processnamn, `node.exe`, portnummer eller PID. Ägarskap ska alltid verifieras via klassificeringslogiken ovan (eller motsvarande resonemang) innan en process stoppas.
* UNKNOWN- och OTHER_PROJECT-klassificerade processer får ALDRIG stoppas automatiskt, oavsett vilken port de lyssnar på.
* Inget globalt processrensningskommando (t.ex. `Get-Process node | Stop-Process`) får någonsin köras.
* Stadsnätsportalen (och alla andra projekt) får endast observeras read-only för isoleringsverifiering — aldrig stoppas, startas om, ändras eller få sina Docker-containrar manipulerade från en BRF-Portalen-session.
* Undvik att köra `stop.ps1`/`start.ps1`/`restart.ps1` samtidigt från flera sessioner/terminaler mot samma miljö. Verifierat i BRF-INFRA-001 (2026-09-04): två genuint överlappande anrop konvergerar ALLTID säkert till samma 1 backend + 1 frontend + 0 orphans-slutresultat (aldrig korruption/dubblering) — men INTE graciöst. Den "förlorande" instansen upptäcker inte den andra och avböjer, den blir istället klassificerad som en ORPHAN-familj (den hann ännu inte ta en port) och avlivas rent av den vinnande instansen, vilket kan visa sig som ett oväntat, brutalt avbrott ("Exit code 255"-liknande) för den sessionen. Om detta inträffar: kör `scripts\status.ps1` — miljön är med mycket hög sannolikhet ändå i korrekt 1+1+0-tillstånd.

## Process- och terminalstädning vid omstart

Bakgrund (BRF-INFRA-01, 2026-08-26): `scripts\start.ps1` startar varje frontend-/backend-instans via `Start-Process pwsh -ArgumentList "-NoExit", ...` — en helt NY, permanent synlig PowerShell-process/fönster VARJE gång, oavsett om ett tidigare, nu överflödigt fönster redan finns kvar från en föregående omstart. Ingenting i `start.ps1` självt stänger en gammal wrapper när en ny ersätter den på porten. Kombinerat med upprepade omstarter under en lång arbetssession (`start.ps1`/`restart.ps1` anropade upprepade gånger utan att `stop.ps1` alltid körts emellan) ackumulerades vid ett tillfälle 14 dubblerade, övergivna BRF-processträd (7 frontend + 7 backend) — bekräftat och säkert stängt i BRF-INFRA-01 via PID-baserad, ProcessIdentity-verifierad städning, ingen aktiv process eller annat projekt påverkades.

Permanent regel:

1. När frontend/backend eller annan bestående projektprocess startas om ska den gamla processen och dess terminal/wrapper INTE lämnas kvar efter att ersättaren verifierats.
2. Normal restart-sekvens: identifiera gammal PID → starta ersättare → verifiera ersättare → stäng gammal process/wrapper → kontrollera portägarskap. I praktiken: använd `scripts\restart.ps1` (stop→start i EN sekvens) istället för att köra `start.ps1` upprepade gånger utan mellanliggande `stop.ps1` — det är den konkreta, redan existerande vägen som undviker läckaget.
3. Efter en normal omstart ska det finnas EXAKT en avsedd frontend och en avsedd backend — verifiera med `scripts\status.ps1`.
4. Tomma PowerShell/pwsh-fönster som Claude själv skapat ska stängas när deras uppgift är avslutad.
5. Var särskilt uppmärksam på `-NoExit`, `Start-Process` och andra wrappermekanismer som kan lämna terminalfönster kvar även efter att den process de startade inte längre behövs.
6. Starta inte ett nytt permanent PowerShell-fönster för varje enkel kontroll (statuskontroller ska vara icke-interaktiva, korta anrop — inte en ny bestående terminal).
7. Tillfälliga shell-kommandon ska om möjligt köras utan att lämna bestående terminalfönster kvar.
8. Ingen generell processdödning får användas (`taskkill /IM node.exe` eller motsvarande, `Get-Process node | Stop-Process`, etc). Identifiera alltid PID, kommandorad, förälderprocess, portägarskap och projekttillhörighet (se Processidentitet ovan) innan en process stängs.
9. Processer från andra projekt får ALDRIG stängas som del av BRF-Portalen-städning.
10. Om projekttillhörigheten är oklar: lämna processen orörd. En process med en relativ sökväg i kommandoraden (t.ex. `node scripts\dev-launcher.mjs start` utan absolut projektsökväg) kan INTE säkert klassificeras enbart från kommandoraden om även förfaderkedjan saknar en absolut sökväg — lämna den orörd hellre än att gissa vilket projekt den tillhör.

Efter en sprint där bestående frontend-/backend-processer har startats om ska en lätt slutkontroll göras: inga uppenbart övergivna BRF-PowerShell-fönster, inga duplicerade BRF frontend-/backend-processer, rätt process äger frontend-/backendporten, backend/databas fungerar, Chrome lämnas öppet. Detta behöver inte redovisas utförligt i varje slutrapport när allt är normalt — rapportera dock alltid om duplicerade processer hittades, gamla terminaler behövde stängas, tvångsstängning krävdes, omstart misslyckades, processläckage upptäcktes, eller launcher-/startlogiken verkar vara rotorsaken.

**Historiskt fynd, sedan BRF-INFRA-001 (2026-09-04) ÅTGÄRDAT VID ROTEN:** BRF-094/BRF-095 (2026-09-04, samma dag) observerade att en enskild, kvarglömd `nest start --watch`-instans kunde förbli aktiv i timmar/dagar UTAN att äga port 4100, men ändå fortsätta bevaka `backend/src` och köra sin EGEN fulla ominstart-cykel vid varje filändring — en "aktiv men portlös" instans som förklarade observerad PID-avvikelse. Rotorsaken (fastställd i BRF-INFRA-001): den gamla `stop.ps1` sökte bara NEDÅT från port-ägaren, som i en watch-kedja är ett LÖV, inte roten — den faktiska watch-roten (wrapper-pwsh:en) dödades därför aldrig. **Detta är nu åtgärdat vid roten**, inte kringgått: `stop.ps1`/`start.ps1` bygger om processfamiljer som en oriktad grafkomponent (se `ProcessIdentity.psm1`-bullet ovan) och hittar/stänger en sådan "aktiv men portlös" familj automatiskt — `start.ps1` städar alla orphan-familjer FÖRST, innan varje normal start. Ett verkligt, 30+ timmar gammalt sådant zombie-processträd stängdes permanent under BRF-INFRA-001, och 5 upprepade + 2 samtidiga live-restart-cykler bekräftade 1 backend + 1 frontend + 0 orphans varje gång.

**Uppdaterad praktisk konsekvens (ersätter BRF-094/BRF-095s ursprungliga, mer försiktiga arbetssätt ovan):** kör `scripts\status.ps1` (dess nya Backend/Frontend/Orphans-sammanfattning) för att verifiera 1+1+0 INNAN produktarbete påbörjas — en oväntad orphan-rad där indikerar antingen ett verktygsmiljö-specifikt fall (se nästa stycke) eller ett genuint, nytt fynd värt att undersöka, inte längre ett förväntat normalläge. `restart.ps1` är den kanoniska, bekräftat repeterbara vägen för att komma tillbaka till ett rent 1+1+0-tillstånd. Den underliggande BRF-064-regeln (bygg aldrig `backend/dist/` medan en `nest start --watch`-instans lever, `nest-cli.json`s `deleteOutDir:true`) gäller OFÖRÄNDRAT — men eftersom `stop.ps1`/`restart.ps1` nu är bevisat säkra och deterministiska är en fullständig `stop.ps1` → `npm run build` → kör pilot-CLI:t → `restart.ps1`-sekvens nu ETT giltigt, tillförlitligt alternativ, INTE bara den tidigare rekommenderade, lättare isolerad-`--outDir`-tekniken (`backend/dist-<sprintnamn>/`, se BRF-095/BRF-096A) — den senare kvarstår som ett lättviktigt alternativ när man vill undvika att röra den delade dev-instansen alls, men är inte längre den enda säkra vägen.

**Kvarstående, genuint verktygsmiljö-specifikt fall (BRF-INFRA-001):** ett skript som klassificerar/dödar processer baserat på kommandoradsinnehåll MÅSTE alltid exkludera sitt EGET PID (`$PID`) från kandidatmängden — annars kan skriptets egen, just nu körande process (vars kommandorad per definition bär projektsökvägen den letar efter) klassificeras som en självorphan och döda sig själv mitt i körningen. Detta är fixat i samtliga tre skript, men är värt att komma ihåg om ett framtida, fjärde skript byggs enligt samma mönster.

# Chrome/browser-verifiering mellan sprintar

Chrome ska normalt INTE stängas efter browser-, UI- eller end-to-end-verifiering. Chrome får ligga kvar öppet mellan sprintar och verifieringskörningar. Stäng inte öppna Chrome-flikar/-fönster som en generell städåtgärd efter en avslutad sprint. Det är tillåtet att stänga enskilda testflikar Claude själv skapat om de inte längre behövs för det aktuella arbetet — inte som en rutinmässig cleanup-vana.

Hela Chrome-processen får endast stängas när det finns ett konkret tekniskt skäl eller användaren uttryckligen begär det. Om Chrome måste startas om av tekniska skäl ska den om möjligt startas igen och lämnas öppen när arbetet är klart. Döda aldrig `chrome.exe` som del av en generell processrensning (se regeln ovan, punkt 8/9) — samma PID-baserade, projektverifierade försiktighet gäller Chrome som alla andra processer.

# Känd miljöinstabilitet — Docker Desktop kan stanna oväntat (maskinnivå, inte BRF-Portalen-kod)

**Bakgrund (BRF-056A/BRF-057, 2026-08-27):** Docker Desktop på denna utvecklingsmaskin har vid upprepade tillfällen (minst 3 gånger under en och samma arbetssession) stannat helt utan föregående varning eller uppenbar orsak - `docker info`/`docker ps` misslyckas med "failed to connect to the docker API ... The system cannot find the file specified", och `brf-portalen-db`-containern (liksom `stadsnatsportalen`-containrarna) blir därmed otillgänglig tills Docker Desktop startats om. Detta är INTE ett fel i BRF-Portalens egen kod, kompose-konfiguration eller databashantering - det är en observerad, återkommande instabilitet i själva Docker Desktop-processen på denna maskin.

**Bekräftad, säker återställningsprocedur:** (1) `Start-Process "C:\Program Files\Docker\Docker\Docker Desktop.exe"` (PowerShell), (2) vänta tills `docker info` svarar utan fel (normalt några sekunder, sällan mer än 30), (3) kör `scripts\start.ps1` eller `scripts\restart.ps1` som vanligt. Den persistenta Docker-volymen (`brf_portalen_pgdata`) överlever omstarten oskadd i samtliga observerade fall - verifiera ändå alltid explicit efteråt (t.ex. ett känt radantal/totalsummor från precis innan avbrottet) innan arbetet återupptas, som en sedvanlig försiktighetsåtgärd, inte för att data faktiskt gått förlorad i något observerat fall. Samma instabilitet har även synts som en direkt Nest-backend-processomstart (utan att Docker Desktop var inblandad) - `BrfPopulationDiscoveryRun`/`BrfBulkApprovalRun`s redan befintliga orphan-recovery (BRF-053-mönstret) hanterar detta korrekt genom att markera en avbruten körning FAILED med ett tydligt, handlingsbart felmeddelande - se BRF-057 DEL 7 för ett verifierat exempel (en avbruten kombinerad discovery-körning återupptogs säkert och idempotent utan datakorruption).

**Praktisk konsekvens:** Om `docker ps`/`docker info`/en backend-hälsokontroll oväntat misslyckas mitt i en sprint: detta är sannolikt just denna kända, maskinnivå-instabilitet - inte ett kodfel att felsöka i projektet. Följ återställningsproceduren ovan, verifiera dataintegritet, och fortsätt.

**Utökning (BRF-057A, 2026-08-27) — diskutrymme som trolig rotorsak i minst ett fall:** Under BRF-057A hängde `docker ps`/`docker info`/`scripts\start.ps1` i över 5 minuter (tvingades avbrytas manuellt) samtidigt som `npm run build` misslyckades med `ENOSPC` och Chrome loggade `FILE_ERROR_NO_SPACE`. Rotorsaken visade sig vara att C:-enheten var HELT full (0 byte ledigt av 465 GB). Den redan körande `brf-portalen-db`-containern fortsatte dock svara på direkta databasanrop under hela incidenten - endast Docker-kontrollplanet (CLI/`docker info`) och nya processer (npm/dev-server-omstart) påverkades. **Praktisk konsekvens, utökad:** om `docker`/`npm`/dev-server-kommandon hänger okarakteristiskt länge (inte bara det redan kända "kan inte ansluta"-felet ovan, utan ett tyst hängande kommando) - kontrollera diskutrymme (`df -h /` i Git Bash) INNAN andra felsökningsvägar prövas. Försök ALDRIG egen diskstädning (radering av filer/cache systemomfattande) utan uttryckligt användarbeslut - vilka filer som är säkra att radera på användarens maskin ligger utanför projektets scope och kräver användarens egen bedömning. Rapportera diskutrymmesbrist tydligt till användaren och avbryt hängande kommandon (t.ex. via TaskStop) hellre än att vänta obegränsat.

**Ytterligare observerat mönster (BRF-145, 2026-09-17) — `scripts\start.ps1`/`restart.ps1` kan krascha tyst direkt efter `docker compose up -d`:** vid upprepade tillfällen under samma session avslutades skriptet med `exit 255` och INGET felmeddelande, omedelbart efter raden "Startar brf-portalen-db (Docker, port 5434)..." - även när Postgres-containern redan var healthy och `docker compose up -d` i sig borde vara en snabb no-op. Rotorsaken är INTE bekräftad (troligen, men ej verifierat: PowerShell 7:s `$PSNativeCommandUseErrorActionPreference` som under skriptets `$ErrorActionPreference = "Stop"` gör en ofarlig stderr-rad från Docker CLI:t till ett terminerande, tyst fel). **Praktisk konsekvens:** upprepade `start.ps1`/`restart.ps1`-körningar kan behövas för att nå ett fullt 1+1+0-tillstånd (varje körning städar minst sina egna orphans och gör framsteg, se de befintliga reglerna om städning ovan) - eller, om ett snabbare resultat behövs och Postgres redan är verifierat healthy (`scripts\status.ps1`), starta backend/frontend manuellt med EXAKT samma kommando skriptet självt använder (`Start-Process pwsh -ArgumentList "-NoExit","-Command","cd '<workdir>'; npm run <script>"`) istället för att gissa på en annan startmetod. Ändra ALDRIG `scripts\start.ps1`/`restart.ps1` för att "fixa" detta utan ett uttryckligt sprintuppdrag att göra det - roten är inte bekräftad och en förhastad ändring riskerar att göra skriptets redan bevisat säkra process-identitetslogik mindre tillförlitlig.

**Känt, förbefintligt migrationsverktygsproblem — `prisma migrate dev` fungerar inte (BRF-142/BRF-145):** migrationen `20260908090000_brf_059_enrichment_run` utelämnar medvetet sitt eget `CreateEnum`-statement (kommenterat i filen som "skulle ge already exists") - en shadow-databas som replayas från tomt bygger då ALDRIG upp den typen, vilket blockerar `prisma migrate dev` för ALLA framtida migrationer tills roten åtgärdas (ej gjort ännu, se `docs/PROJECT_STATUS.md`/BRF-145). **Etablerad, säker kringgång för en NY, rent additiv migration:** `npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script` (diffar mot den RIKTIGA dev-databasen, kringgår shadow-db helt) → granska SQL:en manuellt och plocka bort eventuella orelaterade drift-statement (jämförelse mot ett tidigare känt gott tillstånd, aldrig blint hela diffen) → spara som en vanlig, namngiven migrationsmapp → `npx prisma db execute --file <migration.sql>` → `npx prisma migrate resolve --applied <migrationsnamn>` → `npx prisma generate`. Använd ALDRIG `prisma migrate reset`/`db push` som en genväg runt detta (destruktivt respektive kringgår migrationshistoriken helt).

# Känd dev-begränsning — Next 16.3.2 / Turbopack

I development mode (`npm run dev`, port 3100) hydreras följande 13 routes INTE korrekt när de använder `useSearchParams()` under en page-level `<Suspense>`:

* `/board-contacts/review`
* `/brfs/candidates`
* `/brfs/discovery/annual-reports`
* `/brfs/discovery/scb`
* `/brfs/discovery/search`
* `/brfs`
* `/discovery/bulk`
* `/documents/candidates`
* `/documents`
* `/external-sources/review`
* `/tv-broadband/review`
* `/work-queue`
* `/brfs/deep-check` (tillagd 2026-09-06 efter BRF-104A - samma mönster: `useSearchParams()` under en page-level `<Suspense>`. Fastnade intermittent på "Laddar BRF-kontroll…" på BÅDA origins i dev; en produktionsbuild renderade och hydrerade korrekt på både `localhost` och `127.0.0.1`, vilket bekräftade dev-regressionen och uteslöt en applikationsbugg.)

**Symptom:** SSR-innehåll visas, `id="S:0"` (eller motsvarande streaming-segment) kvarstår i DOM:en, klient-JS hydreras aldrig (`__reactFiber$`/`__reactProps$` saknas), interaktivitet/state ser därför trasigt/fruset ut trots att inga konsolfel visas.

**Bekräftat (2026-08-25):** En fristående produktionsbuild (`npm run build` + `npm start`) är fullt fungerande på samtliga 12 routes — hydrering, `__reactFiber$`, klick, query-params, back/forward allt verifierat OK. Felet är alltså begränsat till dev-servern (Turbopack) och kvarstår identiskt efter både en kontrollerad omstart (`scripts\restart.ps1`) och en fullständig radering av `.next`-cachen — det är alltså INTE ett cache-/HMR-problem, utan en genuin Next 16.3.2 Turbopack dev-mode-regression, separat från applikationskoden. Se DOKUMENTATION.md (2026-08-25, "Next 16.3.2 permanent i huvudgrenen") för fullständig matris och rotorsaksanalys.

**Regel:** Ändra ALDRIG applikationslogik (t.ex. ta bort en legitim Suspense-boundary, refaktorera `useSearchParams()`-hantering) enbart för att en av dessa 12 sidor ser frusen/trasig ut i Turbopack-dev. Verifiera alltid mot en produktionsbuild innan något beteende på dessa sidor klassificeras som en applikationsbugg. Ett undantag redan gjort: `/brfs/discovery` hade en genuint redundant Suspense-wrapper (ingen `useSearchParams()`, inget async-arbete) och fick den borttagen permanent — det är INTE samma situation som de 12 ovan.


# Permanenta regler — sammanfattning

Detta avsnitt sammanfattar samtliga permanenta regler/faktanoteringar från projektets sprinthistorik i kondenserad form. **Full bakgrund** (exakt vad som hände, uppmätta siffror, inblandad kod, hur felet reproducerades) finns bevarad ordagrant i **[`docs/VALIDATION_HISTORY.md`](docs/VALIDATION_HISTORY.md)** — sök på sprint-ID (t.ex. `BRF-091`) för fullständig kontext. Reglerna nedan är inte förhandlingsbara utan ett nytt, uttryckligt sprintbeslut.

## Claudes egen orkestrering — terminal job-status

- **En sprint/körning som redan nått ett terminalt tillstånd (COMPLETED/FAILED/STOPPED) ska ALDRIG göra nytt arbete bara för att en senare, fördröjd wakeup/notifiering kommer in.** BRF-122B och BRF-127 visade upprepade gånger att en `ScheduleWakeup`/Monitor-notifiering kan anlända EFTER att sprinten redan rapporterats klar (t.ex. en stale/duplicerad väckning). Innan något nytt görs vid en sådan väckning: kontrollera FÖRST om sprinten redan är terminal (senaste slutrapporten/verdict-blocket redan levererad) - om ja, gör ingenting nytt, bekräfta bara status kort. (BRF-128)
- **Egna, självskapade väntemekanismer (Monitor-bevakningar, `ScheduleWakeup`-loopar, grep/poll-hjälpprocesser) ska ha en tydlig sluttidpunkt** - när en sprint är terminal ska sådana INTE lämnas kvar aktiva "för säkerhets skull". De är session-lokala och skadar inget om de bara rinner ut, men en slutrapport bör inte påstå "0 kvarvarande monitorer" utan att faktiskt ha avslutat eller låtit dem tidsgränsas ut. (BRF-128)

## Drift, watch-mode och byggen

- **Redigera aldrig `backend/src` medan en riktig, lång bakgrundskörning pågår** (en `BrfEnrichmentRun`, `BulkDiscoveryRun` eller motsvarande fire-and-forget-jobb som tar mer än några minuter) — `nest start --watch` startar om HELA applikationen vid varje sparad ändring och dödar körningen mitt i. (BRF-061)
- **`nest start --watch` får inte användas för långa, CPU-tunga batch-körningar** (>30-40 min sammanhängande, t.ex. stor OCR-batch) — kör istället via `npm run build` + `node dist/src/main.js`. Orsaken till den exakta ~60-minutersgränsen i watch-läget är inte fullt fastställd på kodnivå, bara starkt korrelerad. (BRF-064) **Utökning (BRF-122B, 2026-09-09):** samma ~60-minutersgräns bekräftades ÄVEN för en icke-CPU-tung, sekventiell, I/O-bunden lång körning (BRF-122B:s fysiska identitetspopulation, ~5,5h sammanhängande DB-frågor + externa Lantmäteriet-anrop, ingen tung lokal CPU-belastning) — fem transienta backend-avbrott inträffade med ett tydligt ~63-67-minutersmönster (17:11, 18:16, 19:19, 20:22, 21:29 UTC), samtliga korta (15-30s) och självläkande via checkpointens resumeringslogik. Detta visar att begränsningen INTE är specifik för CPU-tung OCR — den gäller sannolikt VARJE sammanhängande körning genom en `nest start --watch`-instans som pågår längre än ~60 minuter, oavsett arbetslastens natur. Rekommendation skärpt: **varje** körning som förväntas ta >60 minuter sammanhängande bör köras via `npm run build` + `node dist/src/main.js` (icke-watch) FRÅN START, inte bara CPU-tunga batchjobb — att bara tolerera avbrotten via checkpointing (som BRF-122B gjorde, framgångsrikt men med extra recovery-arbete) är en giltig fallback, inte den föredragna vägen.
- **Bygg aldrig `backend/dist/` medan en `nest start --watch`-instans lever** — `deleteOutDir:true` river bort watch-instansens artefakter mitt i. (BRF-064)
- **`nest start --watch` kompilerar ALDRIG in ett nytt, orefererat `.pilot.cli.ts`-skript i `dist/`** (webpack tree-shakar från `main.ts`); kör istället: stoppa watch → starta bara Postgres → `npm run build` → `node dist/...` → starta om normalt. Kör aldrig ett sådant skript via `ts-node` (Prisma 7:s klient kraschar med CJS-overrides). (BRF-094)
- **En pilot-CLI-körnings egen mellanliggande JSON-fil i `dist/` överlever INTE en `npm run build` mitt i en flerfaskörning** — bygg klart en gång FÖRE första fasen, bygg inte om förrän hela flerfaskörningen (inkl. ev. rapportfas) är klar. (BRF-087B)
- **Kör ALDRIG `npm run build` i `frontend/` medan dev-servern (`npm run dev`) lever** — båda delar samma `.next`-katalog, och ett build river dev-serverns artefakter under fötterna på den (sidor fastnar på sin laddningstext trots HTTP 200 och gröna chunkar). Symptom: `.next/BUILD_ID` nyare än dev-serverns starttid → `scripts\stop.ps1` → `rm -rf frontend/.next` → `scripts\start.ps1`. Testa alltid frontend-ändringar i en RIKTIG webbläsare (headless `--dump-dom` duger) — serverside-kontroller (curl, CORS, backend-hälsa) kan alla vara gröna medan portalen är obrukbar. `localhost` och `127.0.0.1` är olika origins för både CORS-allowlist och Next dev:s `allowedDevOrigins`; testa alltid med rätt `Origin`-header. (2026-09-05)
- **Ren, testbar logik hamnar ALDRIG i samma fil som ett `.pilot.cli.ts`-entrypoint** — ett testimport av en exporterad funktion exekverar filens ovillkorliga `main()` som sidoeffekt (bekräftad, orsakade 199 oavsiktliga skarpa externa anrop). Extrahera logik till en separat `-logic.ts`-fil utan sidoeffekt-anrop. Gäller retroaktivt alla `.pilot.cli.ts`-filer i kodbasen. (BRF-084A)
- **`pdfjs-dist` kräver explicit `wasmUrl` till `getDocument()`** för JBIG2/OpenJPEG-avkodning i Node.js — annars blir sökvägen bokstavligen `"nulljbig2_nowasm_fallback.js"` och OCR ger tyst 0 sidor text. Åtgärdat (BRF-064); kontrollera detta FÖRST vid en framtida `pdfjs-dist`-uppgradering som ger samma symptom.

## Tester mot en delad, växande utvecklingsdatabas

- **Ett integrationstest får aldrig förutsätta sin egen rad inom en oscopad, rankad `LIMIT`-gräns** (t.ex. en fulltextsökning efter ett vanligt ord) — datamängden växer över sprintar och tränger ut testraden helt deterministiskt. Scope:a alltid frågan till testets eget ID, eller sök på en genuint unik markörsträng. (BRF-062A)
- **En `afterAll`-städning som samlar ID:n i en array för en `deleteMany({ in: [...] })` MÅSTE filtrera bort `undefined`/`null` FÖRST** — ett enda ogiltigt element (t.ex. från ett avsiktligt `BLOCKED`-utfall) får Prisma att avvisa HELA anropet, vilket lämnar ALL testdata permanent kvar i den delade databasen. (BRF-068)
- **En teststädnings `deleteMany` får ALDRIG avgränsas via ett "ser föräldralös/oanvänd ut"-villkor** (t.ex. `references: { none: {} } }`) utan typ- och tidsspärr — det beskriver ingen ägarskap och kan radera en HELT ANNAN, parallell sprints redan committade arbete. Vattentät ordning: (1) explicit ID-lista, eller (2) flera oberoende villkor samtidigt (typ OCH tid OCH gärna unik textmarkör). Svälj aldrig städningens fel tyst via `.catch(() => undefined)`. (BRF-091 — raderade 637 redan verifierade `Source`-rader i en helt orelaterad sprints test)
- **En delad fil-nivå testfixtur + `findMany()` UTAN `orderBy` + ett `[0]`-antagande är en tyst ordningsrisk** — lägg hellre en NY, dedikerad, självstädande fixtur för ett nytt test än att återanvända/utöka en delad fixtur som andra `it()`-block litar på i en viss ordning. (BRF-092)
- **Ta ALDRIG en "canonical total"-ögonblicksbild (t.ex. `Brf`-antal) medan en annan, orelaterad testkörning eller batch-process aktivt kan skriva mot samma delade utvecklingsdatabas.** BRF-135 (2026-09-13) spårade en observerad `Brf`-antalsavvikelse (2167 vid ett tillfälle, 2152 strax efteråt - felaktigt misstänkt som 15 raderade BRF i BRF-134s slutrapport) till att mätningen på 2167 gjordes MEDAN en fullständig, 328-sviters bakgrundstestkörning aktivt skapade/raderade hundratals testfixturer i SAMMA databas - inte till någon verklig dataförlust eller BRF-134-orsakad radering (bekräftat: 0 `brf.delete`/`brf.deleteMany`-anrop i BRF-134s produktionskod, kaskadriktningen i schemat går `Brf → PopulationRunTarget`, aldrig tvärtom). Tre oberoende mätvägar (rå SQL `COUNT(*)`, fristående Prisma-skript, den LIVE körande applikationens eget `/dashboard/summary`-endpoint) bekräftade samstämmigt 2152 som stabil, reproducerbar canonical total. **Permanent regel: en canonical räknesiffra som ska dokumenteras/jämföras över tid MÅSTE tas när ingen annan känd process (full testsvit, population-batch, bulk-import) aktivt kör mot samma delade databas** - annars riskerar en helt korrekt `COUNT(*)`-fråga att råka fånga transienta testfixturer och se ut som en verklig avvikelse. **Canonical BRF-total är permanent definierad som `prisma.brf.count()` (utan filter) = `SELECT COUNT(*) FROM "brf"`** - redan den konsekvent använda definitionen på 30+ ställen i kodbasen, inklusive `DashboardService`s egen `totalBrf`/`brf.total`. Discovery-kandidater och andra staging-entiteter (t.ex. `BrfCandidate`) får ALDRIG rapporteras som canonical BRF-total.

## Datamodell- och skrivmönster

- **Spreada ALDRIG en DTO-instans direkt in i en Prisma `create`/`update`** som också sätter defaults — `class-transformer` ger explicita `undefined`-properties för utelämnade fält, och `{...defaults, ...input}` skriver `undefined` ovanpå ett korrekt default. Filtrera bort `undefined` FÖRST. (BRF-102)
- **En override av ett nullable fält måste skilja "explicit satt till `null`" (rensa fältet) från "fältet utelämnat" (rör inte fältet, använd tidigare/extraherat värde) — `??` kan ALDRIG göra denna åtskillnad** (den behandlar `null` och avsaknad likadant). Använd i stället `'fält' in overrideObjekt ? overrideObjekt.fält : fallbackVärde`. Samma fälla gäller `class-validator`s `@IsOptional()`, som medvetet hoppar över efterföljande validatorer (t.ex. `@Matches()`) för BÅDE `null` och `undefined` — bara ett faktiskt satt, ogiltigt värde avvisas. Mönstret återkommer i varje gransknings-/apply-flöde där en operatör ska kunna korrigera ELLER rensa ett enskilt extraherat fält utan att röra övriga. (BRF-139A, `board-observation.service.ts`s `apply()`)
- **Upsert/matchning mot en modell med BÅDE historiska (dokument-sourcade) och aktuella (webb-/manuellt sourcade) rader** måste inkludera `documentId: null` (eller motsvarande) som ett uttryckligt matchningsvillkor — annars kan en aktuell uppdatering tyst skriva över en historisk rads proveniens. Gäller även LÄSANDE listor/köer/konfliktdetektion, inte bara skrivningar (default: filtrera på `documentId: null`, ett eget flaggnamn för den som vill se historik). (BRF-048/051)
- **Ett fält som återanvänds för TVÅ konceptuellt olika kontroller** (t.ex. identitet OCH aktivitet) gör det omöjligt att skilja "aldrig kontrollerad" från ett tidigare tekniskt fel — mappa ALLTID båda till samma konservativa/blockerande utfall, aldrig till ett positivt. (BRF-081)
- **Tre skilda beslutslager får aldrig sammanblandas:** (1) beräknad KLASSIFICERING (aldrig persisterad, härleds alltid på nytt), (2) mänskligt GRANSKNINGSBESLUT, (3) den skarpa SKRIVNINGEN/APPLY (kräver 2, omvärderar 1 på nytt vid skrivögonblicket). En klassificering är aldrig en approval; en approval är aldrig en promotion. (BRF-082, generaliserar BRF-049/069/081)
- **En Postgres-transaktion med ETT misslyckat statement är "aborted"** — inga fler kommandon (inte ens read-only) kan köras i SAMMA `$transaction`-callback. Ett förväntat race mot en unik-constraint löses EFTER rollback, i ett separat anrop utanför transaktionen. Testa alltid med riktiga samtidiga anrop (`Promise.all()`), aldrig bara ett resonemang. (BRF-082)
- **Ett lagrat `reviewVersion`/stale-skydds-token (BRF-114/129/133/145-mönstret, `hash(fingerprint, status)`) MÅSTE räknas om och PERSISTERAS vid VARJE statusövergång en klient kan se, inte bara vid den SISTA.** En granskningskö med en flerfasig statmaskin (t.ex. `OPEN` → `PENDING_APPLY` → `RESOLVED`, en separat decide/apply-uppdelning) som bara uppdaterar `reviewVersion` vid den terminala övergången ger klienten ett `reviewVersion` beräknat mot en ÄLDRE status - nästa anrops live-omräkning (baserad på den NYA statusen) matchar då ALDRIG, och varje legitimt försök avvisas felaktigt som `VERSION_MISMATCH`. Upptäckt och fixat av ett integrationstest, aldrig i produktion (BRF-145, `BoardPersonIdentityReviewService`) - skriv alltid ett test som faktiskt går igenom en flerfasig övergång och återanvänder det returnerade `reviewVersion` för nästa anrop, inte bara ett test per enskilt steg isolerat.
- **Additiva skrivningar (`{ increment: N }`) krävs på varje fält på en delad statusrad** som kan uppdateras av MER ÄN ETT oberoende pass/jobb — ett absolutvärde beräknat lokalt kan tyst radera ett annat pass redan sparade resultat. (BRF-052)
- **Varje run-modell som kombinerar fire-and-forget-bakgrundsarbete med en concurrency-spärr på kvarvarande PENDING/RUNNING-rader MÅSTE ha `onModuleInit()`-orphan-recovery** implementerad SAMTIDIGT, aldrig som ett senare steg — annars blockerar en enda kvarlämnad rad (efter t.ex. en backend-omstart) sig själv för alltid. **Varje batch-loop som kedjar upprepade I/O-anrop MÅSTE ha en egen, orkestreringsnivå-timeout per item** (`Promise.race`) — den underliggande tjänstens EGNA timeout skyddar bara ETT anrop, aldrig en kedja av dem. Gäller retroaktivt även äldre run-modeller (`DiscoveryRun` saknade detta i flera sprintar, BRF-075). Ett klient-timeout på den underliggande tjänsten räcker heller INTE (anslutningspooler kan hänga ändå) — bygg vakten alltid ändå. (BRF-053, bekräftat igen BRF-072/UI-DATA-FIX)
- **Ett `--batch=N`-liknande offset-argument är osäkert mot en LIVE-omhärledd, krympande kö** — kompounderar och hoppar tyst över ett växande antal poster. Ta ALLTID `[0, pageSize)` av den färskt omhärledda listan, eller frys en ID-lista en gång och pagina över den frusna listan. (BRF-083)
- **En negations-boolean (`x !== FÖRVÄNTAT_VÄRDE`) antar tyst att alla andra värden betyder samma sak** — enumerera alltid samtliga möjliga värden explicit och fråga om något av dem är lika DEFINITIVT fast i motsatt riktning (det värdet får då en egen, tidigt prioriterad gren). (BRF-084)
- **Två värden av principiellt olika typ (t.ex. en registrerad/postal adress och en fysisk byggnadsadress) ska ALDRIG kunna jämföras av misstag** — bygg inte en generisk jämförelsefunktion som tar emot BÅDA typerna och sedan internt vet vilka par den ska hoppa över (en runtime-guard som kan glömmas bort eller kringgås av en framtida ändring). Skriv i stället anropet så att den ojämförbara källan aldrig finns i funktionsanropets scope över huvud taget — en felaktig jämförelse ska vara ARKITEKTONISKT OMÖJLIG, inte bara bevakad. (BRF-141, `BrfRegisterDataService`s `correspondenceAddress`-jämförelse — Lantmäteriets fysiska adress skickas aldrig in i samma funktion som Bolagsverkets postadress)
- **Ett fält skrivet av TVÅ oberoende externa integrationer med MOTSATT konvention** är oanvändbart som oberoende evidens utan en ursprungsmarkör — grepa alltid EFTER samtliga skrivvägar innan ett fält med ett källspecifikt-låtande namn ("sourceStatus") återanvänds. Vid osäkerhet: föredra alltid den säkraste tolkningsriktningen (en missvisande blockering är alltid att föredra framför en missvisande godkänning). (BRF-085)
- **Ett fält som heter `url` garanterar INTE en riktig, navigerbar webbadress** — kontrollera ALLTID `protocol` (http/https-allowlist) explicit innan det renderas som en klickbar länk, särskilt för ett fält som delas av flera oberoende skrivvägar (`Source.url` bär även SCB:s interna `scb://`-cachenyckel). (BRF-093)
- **En identitetsscopad kolumn (t.ex. `BoardMember.personKey`) som sätts av VISSA skrivvägar till en tabell men inte ALLA läcker garanterat tillbaka in i exakt samma gap en engångsbackfill just löste.** Innan en sådan kolumn läggs till (eller en engångsbackfill av den planeras): grepa EFTER samtliga `.create()`/`.upsert()`-anrop mot tabellen, inte bara den skrivväg som råkade motivera kolumnen från början. BRF-144 fann att `BoardMember.personKey` (införd av BRF-142 för webbcrawl-/manuella skrivvägar) ALDRIG sattes av de två dokumentbaserade skrivvägarna (`board-extraction.service.ts`s äldre flöde och `board-observation.service.ts`s `apply()`, det aktiva BRF-114/139A-flödet) — en engångsbackfill av de 818 redan existerande raderna hade räddat historiken men INTE hindrat varje framtida ny årsredovisningsimport från att återskapa samma gap. Fixat genom att sätta kolumnen vid `create()` i båda de missade skrivvägarna, som en del av samma sprint (sprintuppdragets STEG 18 tillät explicit denna fix eftersom backfillen avslöjade den). (BRF-144)
- **En READ-ONLY-funktion byggd på befintliga tjänster måste MÄTA sin skrivfrihet (kör två gånger, jämför radräkning), aldrig anta den** — en anropad tjänst kan logga proveniens/cache/kostnad för sina EGNA anrop helt osynligt från metodnamnet. **En run-tabell ägs i praktiken av den tjänst som reapar den** — kontrollera innan en befintlig run-modell återanvänds för ett nytt jobb om reap-logiken (global orphan-recovery i `onModuleInit()`) skulle råka markera ett ANNAT jobbs pågående körningar som FAILED. (BRF-100)
- **En 1:1-till-1:N-modelluppgradering görs ALLTID additivt i minst två separata migrationer:** (1) ny tabell/kolumn, gamla fält märkta "ÖVERGÅNGSFÄLT" men kvar, (2) ren data-migration med `WHERE NOT EXISTS`-idempotens. En TREDJE migration som droppar de gamla kolumnerna kommer ALDRIG i samma sprint — dokumentera den uttryckligen som ett kvarstående, medvetet steg. (BRF-120B, som redan följt implicit sedan BRF-091)
- **En kort, generisk textmarkör (sektionsslut/rubrik/nyckelord) matchas ALDRIG med `String.indexOf()`** — ett sådant ord kan alltid vara ett prefix av ett annat legitimt ord (t.ex. "noter" i "Notering"). Använd en ordgränsmedveten regex (`\bmarkör\b`). (BRF-120C)
- **En "ersätt alltid helt"-skrivfunktion (BRF-117D DEL 8) får ALDRIG återanvändas rakt av för att LÄGGA TILL en post till en redan existerande samling** — bygg i stället en HELT SEPARAT, additiv skrivväg (egen transaktion, aldrig `deleteMany`) som delar guards men ALDRIG själva skrivningen. Beslutet om VILKEN skrivväg som ska användas görs ALLTID mot en FÄRSK statusläsning vid skrivtillfället, aldrig mot en tidigare inläst, potentiellt föråldrad ögonblicksbild (en tidigare kandidat i SAMMA batch kan ha ändrat statusen sekunder innan). En klassificeringstids-idempotenskontroll (t.ex. sourcad från en egen provenance-logg) och en skrivtids-idempotenskontroll (jämförelse mot den FAKTISKT persisterade sanningen) är AVSIKTLIGT två oberoende lager, inte en dubblering — den förra kan vara blind för poster som uppstod via en ANNAN, äldre skrivväg; den senare är alltid fullständig. (BRF-127, `addPropertyFromRegisterenhet()` — verifierat empiriskt: 17 av 33 idempotens-träffar i en population fångades av skrivtidskontrollen, inte klassificeringens)
- **"Frånvaro av återupptäckt är inte negativ evidens" — en reverification/omkontroll-jämförelse mot en resolver med begränsat scope får ALDRIG tolka en känd, tidigare verifierad post som borttagen bara för att just DEN körningens resolver-väg inte råkar kunna återupptäcka den.** En resolver byggd för EN ingångspunkt (t.ex. en enda primäradress) är strukturellt aldrig authoritative för en HELA, senare additivt utökad mängd (t.ex. multi-property tillagt via en separat väg) - att jämföra dess resultat mot den fulla, persisterade mängden med en exakt mängdjämförelse (`sameSet()`) skapar garanterat falska "borttagen"-fynd. Fixen hör hemma som en explicit reconciliation-funktion VID INLÄSNING av resolver-resultatet (i den specifika, begränsade anroparens kodväg), ALDRIG i en delad klassificeringskärna som även används av en annan, redan authoritative resolver-väg. Reconciliation-gaten (när får en "saknad" post läggas tillbaka) ska vara IDENTISK med den underliggande klassificeringens egen disjunkt-kontroll — annars riskerar fixen att tyst degradera en avsiktligt strängare CONFLICT-signal till en mildare STRUCTURAL_CHANGE-signal för en HELT disjunkt/felaktig träff. En eventuell FRÄMMANDE (aldrig tidigare känd) post i resolver-resultatet får ALDRIG tyst merge:as in som bekräftad — endast KÄNDA, icke-återupptäckta poster läggs tillbaka oförändrade. (BRF-142, `reconcilePartialScopePropertySet()` — 16 av 16 kända falska `PROPERTY_REMOVED`-fall bekräftat lösta, 0 påverkan på den redan authoritative registerenhetsbaserade syskonvägen eller på genuina IDENTITY_CONFLICT-fall)

## Steg/orkestrering — resultatredovisning (Deep Check-familjen)

- **Ett steg som inte kunde utföra sin kontroll får ALDRIG rapportera SUCCESS.** Skilj `NO_DIFFERENCES` (kördes, inget avvek) från `NO_DATA_TO_COMPARE` (kunde inte köras); `NO_MATCH` (sökte, hittade inget) från `NOT_ATTEMPTED`. En pausad/avstängd källa är SKIPPED, aldrig SUCCESS. Ingen källa får stå kvar i ett "väntar"-tillstånd efter en avslutad körning — mappa alltid till ett sluttillstånd. (BRF-105)
- **Reserverad budget och faktiskt utfört anrop är TVÅ skilda mått** — reservera FÖRE anropet (håller taket), registrera det faktiskt utförda separat (det som visas för användaren). Cache-återanvändning är aldrig ett externt anrop — egen händelsetyp (`SOURCE_REUSED`). (BRF-105)
- **Utebliven årsredovisning hos en källa är `NOT_FOUND_AT_SOURCE`, ALDRIG en försummelse** — mindre BRF:er saknade före räkenskapsår 2025 generell inlämningsplikt; ett uteblivet fynd säger inget om föreningen. (BRF-105)
- **En upptäckt uppgift RÄKNAS som upptäckt även när den inte appliceras** — DISCOVERED och APPLIED bärs som separata flaggor. En sammanfattningstext ("0 avvikande") får aldrig dölja att något annat (t.ex. NYA fält) samtidigt hittades — räkna upp varje kategori explicit. NEW/UPDATED/CONFIRMED/NO_LONGER_OBSERVED har fast semantik: ett fält som bara finns hos oss ger INGEN post (`NO_LONGER_OBSERVED` får aldrig härledas ur `LOCAL_ONLY` — ett register som tiger har inte dementerat). (BRF-106)
- **En delegerad tjänst som kan göra FLERA externa anrop måste få sin gräns reserverad i förväg** (hela kvarvarande utrymmet, inte en enhet) och stämmas av EFTERÅT (`reconcileReservation()`) — annars skyddar taket ingenting. Håll OPERATION, BUDGET och FAKTISKT ANROP isär. (BRF-106)
- **En budget som begränsar KOSTNAD räknas ned av FAKTISKT utförda kostnadsbärande operationer, aldrig planerade** — en cache-träff kostar noll och får aldrig förbruka en annan enhets (år/förening/mål) andel. En ren planerarfunktion får förbli cache-omedveten; anropsstället stämmer av mot verkligt utfall. (BRF-108)
- **Ett användarsynligt meddelande om vad som kontrollerats byggs ALLTID av telemetri över faktiskt utförda operationer**, aldrig av den planerade arbetsmängden — "N år saknas" (innan) är OK, men räkna aldrig upp enskilda enheter som avklarade förrän de faktiskt kontrollerats. (BRF-108)
- **En källa som inte kunde köras SKA synas i kedjan med noll anrop, aldrig uteslutas** (egen status: `NOT_CONFIGURED`/`NOT_IMPLEMENTED`/`NOT_APPLICABLE`/`BUDGET_EXHAUSTED`). **En operation som täcker flera mål kostar ETT anrop, bokfört på FÖRSTA målet** — aldrig ett anrop per mål. Per-källa-telemetrin ska alltid gå att stämma av mot den auktoritativa räknaren (`externalRequestCount`). (BRF-109)
- **Deep Check är en åtgärdsorienterad kontrollrapport, inte en rå körningslogg.** Sammanfattningen härleds ALLTID från BRF:ens egen Datakomplettering/dokumentinkorg — bygg aldrig en egen, konkurrerande "nästa steg"-logik. Hittat ≠ godkänt/importerat. Samma dokument från flera annonser = ETT fynd. Ett misslyckat steg ger "klar med varning" + läsbar källnotis, aldrig ett generellt "kontrollen misslyckades". Inga råa koder i förstanivå-UI — alltid bakom "Visa diagnostik". (BRF-116C)

## Externa datakällor — Bolagsverket

- **`verksamOrganisation=NEJ` betyder INTE "ingen riktig/existerande förening"** — sannolikt SCB:s egen aktiv-rapporteringsstatus, inte föreningens faktiska existens. Rena faktanoteringar, INGEN eligibility-regel bygger på detta. (BRF-055)
- **Bolagsverkets "ej avregistrerad" och SCB:s `Företagsstatus`/`Registreringsstatus` är TVÅ OLIKA, ICKE UTBYTBARA aktivitetsdefinitioner** — en Bolagsverket-aktiv population kan ha en mycket låg andel som ÄVEN uppfyller SCB:s striktare krav (uppmätt: 0 % i ett fall). Håll isär i all jämförande UI/rapportering. `promotion-policy.ts` behandlar SCB-medlemskap som EN av flera signaler, aldrig ett absolut tak. (BRF-078/080/081)
- **Geografisk korrekthet + bekräftat aktiv status + 0 interna dubblettsignaler räcker EMPIRISKT INTE** för att garantera en rimlig (≤100 %) täckning mot SCB:s populationssiffra — verifiera alltid mot källan (SCB) själv innan bulk-promotion i större volym, eller fatta och dokumentera ett explicit policybeslut om att acceptera divergensen. (BRF-077/079/080)
- **SCB:s kommunklassificering följer sannolikt Bolagsverkets REGISTRERADE adress, inte fastighetens fysiska läge** — en förenings fysiska fastighet kan ligga i en annan kommun än SCB klassificerar den till. Ingen kodregel bygger på detta ännu. (BRF-055B)
- **Ett WSO2-baserat API-kontrakt hämtas via devportalens publika REST-API** (`/apis`, `/apis/{id}/swagger`) **innan det förklaras oåtkomligt** — fungerar anonymt för publicerade API:er. Behörighet till en dataresurs bevisas ALLTID av dataresursens EGET svar (HTTP 200), aldrig av ett giltigt OAuth-token (som bara bevisar giltiga credentials). (BRF-110)
- **Bolagsverket tar (2026-09-06) ännu inte emot digitala årsredovisningar från föreningar** — endast aktiebolag. Ett `NOT_FOUND` för en BRF är strukturellt FÖRVÄNTAT, aldrig brist hos föreningen. Slå inte på `BOLAGSVERKET_DOCUMENT_DISCOVERY_ENABLED` förrän Bolagsverkets egen sida ändrat formuleringen om föreningar (ren läsuppgift, ingen sprint). Ett positivt kontrollfall etableras ALDRIG med den tjänst som testas — sök alltid ett oberoende bevis FÖRST. (BRF-111)

## Externa datakällor — SCB

- **En kö-räknare och en kö-lista som beskriver SAMMA mängd MÅSTE dela EXAKT samma urvalslogik** (en delad klassificeringsfunktion, eller ett eget regressionstest med en icke-uppenbar fältkombination) — två separata uttryck av samma begrepp divergerar garanterat förr eller senare. (BRF-072A)
- **Undanta ett VERIFIERAT enskilt fall från en bred denylist ALDRIG genom att ändra denylisten** — bygg en separat, smal allowlist matchad på flera nycklar (host+path+organisationsnummer, aldrig bara host), som kräver en faktiskt dokumenterad granskning per post. (BRF-072B)
- **`ScbCoverageService.getAnalyzedCoverage()` (f.d. `getGlobalCoverage()`, ANALYZED-only) får ALDRIG återanvändas som "nationellt BRF-antal enligt SCB"** — använd `MunicipalityDiscoverySummaryService.computeNationalPopulationTotal()` för en fullständig, alla-kommuner-summa. Läs alltid en aggregeringsmetods filtreringsvillkor innan den återanvänds i ett nytt sammanhang. (BRF-072C/074/075)
- **En rad som ALDRIG raderas vid en tillståndsövergång** (t.ex. `BrfCandidate.linkedBrfId` vid promotion) **får inte naivt adderas till en målmodells räkning** utan en verifierad, samma dedup-nyckel som avgör övergången (org.nr-matchning) — annars dubbelräknas. Beräkna hellre "saknas = population - registrerat", aldrig "... - (registrerat + kandidater)". (BRF-074/075)
- **SCB→BRF-identitetsmatchning ska i första hand baseras på normaliserat organisationsnummer. Namn är ALDRIG en canonical identity key** — varken direkt eller som fallback när org.nr saknas. En SCB-post ("BOSTADSRÄTTSFÖRENINGEN GRANHÄCKEN") och en canonical `Brf` ("Brf Granhäcken") matchar på org.nr, oavsett hur olika namnen ser ut; omvänt får en namnlikhet ALDRIG kringgå ett avvikande org.nr. (SCB-BRF-146)
- **Kommun-scope och organisationsidentitet är två SEPARATA säkerhetsgrindar — en exakt org.nr-match får ALDRIG användas för att kringgå en geografisk konflikt i en kommunscopad import, och en korrekt kommunscopning får ALDRIG anses räcka som bevis på rätt organisation.** "Rätt organisation i fel kommun" och "fel organisation i rätt kommun" ska båda blockeras explicit, av två oberoende kontroller — aldrig av samma. Ett org.nr som matchar en canonical `Brf` i en ANNAN kommun än den efterfrågade är en `MUNICIPALITY_CONFLICT`, aldrig en tyst godkänd match; en SCB-post vars EGEN kommunkod avviker från den efterfrågade hör inte till populationen alls, oavsett varför källan returnerade den. (SCB-BRF-146, `scb-contact-preview.service.ts`/`scb-contact-import.service.ts` — se `docs/ARCHITECTURE.md`/`## SCB-BRF-146` för fullständig motivering. En misstänkt "fel kommun visas"-observation visade sig vid granskning av den faktiskt persisterade datan vara en frontend-stale-state-race i `openRun()`, inte ett fel i SCB-anropets eget kommunfilter — verifiera alltid en misstänkt bakgrundsbugg mot LIVE data innan en fix byggs för ett antaget, men obekräftat, problem.)

## Externa datakällor — SvenskBRF, HSB/Riksbyggen, SBC, mäklare

- **HSB/Riksbyggen "Kompletterande källor" är PAUSAD** (0/9 träffar, se `hsbRiksbyggenEnabled`-toggeln i `/settings`) — kör inte om utan ett uttryckligt beslut att antingen utreda HSB/Riksbyggens webbstruktur riktat, eller formellt avskriva funktionen. (BRF-026B)
- **hsb.se:s robots.txt blockerar `/contentassets/`-nedladdningar strukturellt** — BRF:er med hsb.se som enda webbplats kan INTE få dokument via `BrfWebsiteProvider`, oavsett antal körningar. Ingen robots.txt-bypass. (BRF-071)
- **`EnrichmentJobService` extraherar INTE styrelse** — det är en separat, redan byggd väg (`EXTRACT_BOARD` i arbetskön, `BoardObservationService`). En enrichment-run ger inte automatiskt ny styrelsedata. (BRF-071)
- **SvenskBRF är strukturellt uttömt för AKTUELLA årsredovisningar** (0/119 dokument 2022-2025 i en 60-BRF-livekontroll) — värdefull för HISTORISK täckning, prioritera inte för "aktuellt år"-målet utan ny evidens. (BRF-072)
- **SBC:s kundportal ger rik METADATA men inga nedladdningsbara dokument** (`hemma.sbc.se` har `Disallow: /*`) — `managing_agent_id='SBC'` är opålitligt som filter, kör providern universellt. Ett SBC-fynd är en signal för mänsklig uppföljning, aldrig en klar-att-importera-kandidat. (BRF-072)
- **Robots.txt-tillåtelse och teknisk LÄSBARHET är två oberoende egenskaper** — sökmotorer renderar JS, en enkel hämtning gör det inte. Rekommendera ALDRIG en källa (BUILD_CONNECTOR/hög prioritet) utan att minst en riktig innehållssida (inte startsida/sökindex) hämtats och verifierats. Testa BÅDE aktiva och avslutade/sålda annonser explicit — läsbarheten kan skilja radikalt mellan statusklasser. (BRF-099A)
- **En crawl med liten sidbudget måste välja NÄSTA sida efter RELEVANS (HIGH/MEDIUM/LOW-nyckelord i länktext/sökväg/title), aldrig efter DOM-upptäcktsordning** — annars fylls budgeten av menylänkar innan "Årsredovisningar" ens hittas. Avsluta när varje aktivt år (centrala year-policyn) har en kandidat. Mät verkan med EXAKT anropsräkning (`runWithRequestAccounting()`) i ett scope, aldrig antaget. Inga hårdkodade domäner/sökvägar i providers. (BRF-112)
- **En mäklarconnector persisterar/klassificerar ALLTID via de delade `persistBrokerDocumentReferences()`/`classifyBrokerDocument()`** — aldrig egen upsert/års-/robots-logik. Endast annonser matchade mot MÅL-BRF:en (`primaryMatch.brf.id === targetBrfId`) får bli fynd eller påverka target-scopade räknare — ett kommuninventarium är discovery-KONTEXT, aldrig BRF-evidens. (BRF-115/115A)
- **Bruka alltid en extern parts EGEN publicerade URL-katalog (sitemap i robots.txt) framför ett självhärlett URL-mönster** — auktoritativt, kostar normalt ett anrop. En resurs som inte går att belägga i partens egen katalog klassas UNAVAILABLE, prövas aldrig "för säkerhets skull". (BRF-102)

## Enrichment Job Engine — bekräftade fakta

- **Kostnads-idempotens är löst** via `SearchExecutionCache` (24h-fönster, fingerprint `provider:brfId:intent:query`) mellan orkestreraren och `SearchProvider.search()` — en omkörning kostar 0 kr för redan besvarade frågor. MEDVETET inte inkopplad i den pausade HSB/Riksbyggen-vägen. (BRF-060)
- **`SvenskBrfDocumentProvider` importerar ALLA år den hittar** (upp till 12/BRF), inte bara prioriterade år — skilj alltid ut "aktuell täckning" (2022-2025) från äldre historik i rapporter. (BRF-060)
- **TV/bredbandsextraktionen kan falskt trigga på "Internet Explorer" i en BankID-signeringsfot** (~12 % av fynd i en pilot) — samtliga korrekt `UNVERIFIED`, men en mätt precisionsbrist, ej fixad. (BRF-060)
- `HsbProvider`/`RiksbyggenProvider`/`BolagsverketDocumentListProvider`/den generiska `SearchProvider`-stubben är MEDVETNA stubbar som alltid returnerar `[]` — SvenskBRF är sedan BRF-059 en riktig, aktiv källa.

## Dokument & OCR

- **`Document.sourceId` var 0 % populerad, backfillad till 93,4 % (BRF-091)** — den faktiska proveniensen fanns hela tiden i `DocumentCandidate`. Ny kanonisk resolver: `resolveDocumentProvenance()` (CANONICAL→LEGACY_FALLBACK→UNKNOWN) — all framtida kod som behöver "varifrån kom dokumentet" ska använda DEN, aldrig egen fallback-logik. `Source.discoveryPageUrl` separerar nu permanent direkt-URL från discovery-sida.
- **OCR körs på HELA dokumentet, inte per sida** — `DocumentText.extractionMethod` kan strukturellt ALDRIG visa "MIXED" för ett genuint blandat (digitalt+skannat) dokument. Detta är en känd, dokumenterad gräns, inte en klassificerarbugg. (BRF-090)
- **Årsredovisningar har ett rullande sexårsimportfönster** (`MIN_IMPORT_FISCAL_YEAR = CURRENT_YEAR - 6`, alltid dynamiskt beräknat, aldrig hårdkodat). **`UNKNOWN_YEAR` är ALDRIG detsamma som `TOO_OLD`** — ett dokument utan säkert fastställt år klassas alltid `UNKNOWN_YEAR` (aldrig gissa i den blockerande riktningen). Enforcement sker centralt i `DocumentsService.createDocumentFromBuffer()` — täcker automatiskt alla anropare. Gäller ENDAST `ANNUAL_REPORT`; befintliga 682 dokument är permanent grandfathered. (BRF-097)
- **`pdfjs-dist` kan extrahera INBÄDDADE rasterbilder (skilt från `pdf-rasterizer.ts`s helsidesrastrering för OCR) via `page.getOperatorList()` + leta `OPS.paintImageXObject`/`paintImageXObjectRepeat` i `fnArray` + `page.objs.get(name, callback)`** — CALLBACK-stil, inte ett returvärde eller en promise (bilden är sällan klar synkront; wrappa i en `Promise` och sätt en timeout så en trasig referens aldrig hänger hela extraktionen). Resultatet är redan avkodad rå pixeldata (`kind` 1/2/3 = GRAYSCALE_1BPP/RGB_24BPP/RGBA_32BPP) — ingen JPEG/JBIG2-avkodning krävs. Bekräftat fungerande mot riktiga produktions-PDF:er (BRF-140). Helsidesrastrering ger ALLTID identiska dimensioner oavsett sidinnehåll — storleks-/aspect-ratio-baserad deterministisk filtrering (t.ex. för att sortera bort logotyper/ikoner) kräver därför embedded-extraktion, inte helsidesrastrering. **Ett dokument som ALDRIG genomgått OCR/textextraktion har `Document.pageCount = null`** — ett sidantal som ska rapporteras i telemetri/resultat MÅSTE tas från PDF:ens EGEN, redan kända sidräkning (`pdf.numPages`, tillgänglig direkt vid extraktionstillfället), ALDRIG från denna DB-kolumn (BRF-140, upptäckt via ett genuint 44-sidigt, helt skannat pilotdokument som annars visade `pageCount: 0` trots 44 korrekt bearbetade sidor).
- **Pixelstatistik (ljusstyrka, variation, andel nästan-vita pixlar) kan bevisa att en bild ÄR ett fotografi men ALDRIG vad fotografiet föreställer** — en bild av en byggnadsfasad och en bild av en person kan ha statistiskt identisk färgvariation. En deterministisk klassificerare utan AI/vision får därför ALDRIG ge en hög-konfidens-klassificering ("detta är definitivt X") baserat enbart på sådan statistik — den kan bara UTESLUTA (litet/enfärgat/extremt avlångt/nästan-vitt-med-låg-variation = definitivt INTE innehållsrikt) och, med en svagare sekundärsignal (t.ex. redan extraherad sidtext), höja konfidensen något. En "vet inte, men är ett riktigt foto"-kategori (t.ex. `POSSIBLE_BUILDING`) är den ärliga, korrekta klassificeringen när ingen stark signal finns — aldrig en gissning uppåt. (BRF-140, `building-image-classifier.ts`)

## Dokumentinkorgen och import — BRF-113-familjen

- **Referens ≠ dokument, upptäckt ≠ hämtning, preview ≠ commit.** `DocumentCandidate` (referens) kan finnas utan lokal PDF/OCR. `fetchStatus` (ALLOWED/BLOCKED_BY_ROBOTS/LINK_UNAVAILABLE/FETCH_FAILED) är skilt från om referensen hittades — en robots-blockerad PDF är ett FUNNET fynd, ALDRIG tolkad som NOT_FOUND, ALDRIG hämtad ändå. "Öppna original" är bara webbläsarnavigation (`<a target="_blank">`), aldrig en server-proxy (SSRF-risk). Import = lokal uppladdning + serververifiering, aldrig en URL från klienten. Preview skapar inget `Document`; commit går alltid genom `createDocumentFromBuffer()`. Ingen automatisk import bara för att en PDF hittats — det är alltid ett mänskligt steg. (BRF-113)
- **Import är kandidat-scopad från preview till commit; filnamn är ALDRIG identitet.** Preview låser BRF/typ/år/hash server-side (`PreviewStore`, TTL, förbrukas exakt en gång) — commit tar bara `previewId`. Server-hämtning sker ENDAST av en redan persisterad `fetchStatus=ALLOWED`-URL, ALDRIG en `BLOCKED_BY_ROBOTS`-URL (bevisat med 0-anropstest, inte antaget). Motstridigt org.nr eller fel räkenskapsår STOPPAR importen. Varje preview-/importförsök loggas till `DocumentImportAttempt` FÖRE verifiering (auditerbart efter processomstart, aldrig binärdata/hemligheter). (BRF-113A)
- **`/documents/inbox` är den ENDA kanoniska mänskliga gransknings-/importvyn.** Legacy-vyer (`/documents/candidates`) är rena omdirigeringar; deras skrivande endpoints svarar 410. Åtgärden i UI härleds ALLTID ur persisterad `fetchStatus`, aldrig generiskt. En blockerad URL server-hämtas ALDRIG, oavsett etikett ("manuell", "användarassisterad" osv). Alla inmatningsvägar konvergerar i samma pipeline (`verifyAndPreview()` → audit → `commit()`). (BRF-113B)
- **Datakomplettering är en HÄRLEDD sammanfattning av kanonisk produktdata** — får ALDRIG ha en egen, svagare definition av om data "finns" än detaljsektionen som visar samma data. En skrivning som ändrar produktdata måste trigga omhämtning av sidans härledda sammanfattningar (`onChanged`-callback), aldrig kräva en manuell omladdning. (BRF-113B Datacompletion Status Sync)
- **Styrelseextraktion ur årsredovisning är dokumentEVIDENS, inte bevis för dagens styrelse.** Central årspolicy: `primaryYear` först, `primaryYear-1` ENDAST som fallback. Extraktion skriver ALDRIG `BoardMember` direkt — endast `ExtractedFinding`-observationer; explicit, server-låst "Godkänn styrelse" krävs. Revisor/valberedning/förvaltare/firmatecknare är ALDRIG styrelse även när de nämns nära styrelseavsnittet. Personuppgiftsgräns: bara namn+roll+dokumentevidens, aldrig personnummer/adress/familj. Apply kräver en `reviewVersion` (hash av dokument+extraktorversion+observationsmängd) — avvikelse ger `BOARD_REVIEW_STALE`, noll skrivningar. Ett dokument utan textlager ger `OCR_REQUIRED`, aldrig ett tomt "inga observationer". (BRF-114, härdad andra passet)

## UX-/IA-principer (gäller all framtida UI-utveckling)

- **BRF-detaljsidan är arbetsytan för EN förening; Arbetskö/Dokumentfynd/granskningsvyer är arbetsytor över MÅNGA** — bygg aldrig en tredje plats för samma uppgift. Interna modellnamn (DocumentCandidate, ExtractedFinding, run-id) syns ALDRIG i produktvyn — teknisk diagnostik är alltid opt-in bakom "Visa diagnostik". Enum-koder renderas ALDRIG som rå text — alltid via en etikettkarta i `frontend/src/lib/api.ts`. En primär handling per sida (fylld knapp); övriga sekundära. En UX-ändring ändrar ALDRIG en business-regel. (BRF-116)
- **BRF-detaljsidans FÖRSTA viewport är låst i ordning:** header (identitet, EN primär knapp) → toppgrid (bild·karta·Datakomplettering med "Nästa steg") → sektionsnavigation. Översikten SAMMANFATTAR (återanvänder sektionernas åtgärdskomponenter, ingen egen completeness-/apply-logik); sektionerna ARBETAR. Ett kort per begrepp. Bild/karta visar aldrig påhittat innehåll utan verifierad proveniens. (BRF-116B)
- **BRF-detaljsidan är sedan BRF-142 (2026-09-16) en riktig flikbaserad arbetsyta, inte längre en lång scrollbar sida.** Endast vald fliks fullständiga innehåll visas (`frontend/src/lib/brf-detail-tabs.ts` - central, ren flikmodell; `?tab=`-query-parametern är den ENDA sanningen för aktiv flik, aldrig en separat lokal state som kan bli osynkad). Översikt är default och förblir en sammanfattning. **Count-regel, permanent:** en flik visar `"Label (N)"` ENDAST när `N > 0` och motsvarar EXAKT det canonical dataset fliken faktiskt renderar - `N = 0` visas aldrig, och en flik utan naturlig "poster"-semantik (t.ex. Förvaltare/Nyckeltal/Historik) visar ALDRIG en count. En flik vars data hämtas lazy (endast när fliken faktiskt är monterad - medvetet, för att INTE införa en data-fetching-omdesign) kan visa sin count först efter att användaren besökt den minst en gång under sessionen - detta är en accepterad avvägning, inte en bugg. **Viktigt fynd som ledde till sprinten:** "Fysisk identitet" (BRF-129/133s granskningsflöden) var strukturellt HELT OÅTKOMLIG före BRF-142 - fanns i koden men saknades i både sektionsnavigationen och Datakompletteringens stegmappning, och de underliggande panelerna renderade blankt (`null`) när tomma. Lärdom för framtida sektioner: en ny sektion på BRF-sidan MÅSTE läggas till i den centrala flikmodellen (aldrig bara i sidans JSX) och MÅSTE ha ett explicit tomläge - annars blir den osynlig/oåtkomlig utan att någon testkörning fångar det (ingen befintlig testsvit kontrollerade "är varje sektion nåbar från navigationen").

## Lantmäteriet, Google Street View och fysisk identitet

Se dedikerad sektion **`## Fysisk identitet`** nedan för de bindande produktreglerna. Källspecifika, tekniska fakta:

- **Lantmäteriet-credentials och OAuth-tokens lämnar ALDRIG processminnet.** Ett token-felsvar citeras aldrig (kan eka requestens `client_id`); en dataresurs' `Fault`-objekt FÅR citeras (beskriver resursen, inte requesten). `redactSecrets()` är ett skyddsnät, inte den primära strategin. Vid rapportering: endast `<configured>`, aldrig prefix/längd/hash. (BRF-103A)
- **Ett giltigt OAuth-token bevisar ALDRIG produktåtkomst** — API Manager beviljar scopet `default` även utan produktprenumeration. Varje ny Lantmäteriet-produkt kräver sin EGEN verifiering med ett faktiskt dataanrop. Gissa aldrig scope-namn mot token-endpointen. (BRF-103A)
- **Olika Lantmäteriet-produkter kan ha OLIKA default-CRS och parameternamn** — anta ALDRIG att två "syskonprodukter" delar koordinatsystem/query-parametrar/svarsform. En AI-sammanfattad devportal-swagger är ett bra FÖRSTA steg, aldrig det sista — verifiera alltid mot ett riktigt svar. (Byggnad Direkt = SWEREF99TM/EPSG:3006, Fastighetsindelning Direkts OGC-features = CRS84/WGS84 som default.) (BRF-117B)
- **Två parallella frontend-anrop som var för sig utlöser SAMMA live-sökning dubblerar kostnad/risk** (`/physical-address` + `/physical-identity` gjorde detta, trolig orsak till observerad flakighet) — se `# Fysisk identitet` för VERIFIED-degraderingsskyddet. (BRF-117C)
- **Byggnad Direkt och Fastighetsindelning Direkt taggar en fastighet med TVÅ SKILDA objektidentiteter** trots liknande fältnamn — verifiera ALLTID explicit mot riktig data innan en hård FK-koppling byggs på ett antagande om delad identifierare mellan två fält. En pilot-omkörning inför en persistensändring MÅSTE jämföra mot SIFFEREXAKTA kända referensvärden, aldrig bara mot att statusen "ser rimlig ut". (BRF-117D)
- **Google Street View: valfri, on-demand extern bildkälla** — feature flag default OFF, nyckel ENDAST i webbläsaren (aldrig backend/logg/databas). Kräver validerad FYSISK gatuadress FÖRE varje anrop (box/c/o/förvaltarkod ger noll anrop). Aldrig bulk-prefetch, aldrig lagrad lokalt. Får aldrig ersätta en godkänd egen bild. I EEA: aldrig visad SAMTIDIGT som en karta (flikar, inte sida-vid-sida). Endast på `/brf/[id]` — aldrig listor/dashboards/prefetch. (BRF-116F) **Sedan BRF-140 (Building Image Discovery, 2026-09-16) finns en riktig väg till "godkänd egen bild":** bildkandidater upptäcks i redan importerade dokument (`BuildingImageCandidate`, `PENDING/APPROVED/REJECTED/DEFERRED/REPLACED`) och kräver ett explicit operatörsgodkännande innan de blir canonical — `BrfBuildingImageCard`s redan befintliga prioritet (egen bild > Street View > tomläge) styrs nu av riktig data (`GET /brfs/:brfId/building-image`) istället för en hårdkodad tom array. En redan `APPROVED` bild skrivs ALDRIG över utan ett uttryckligt `replaceExisting: true` (HTTP 409 `ALREADY_APPROVED` annars, den gamla raden blir `REPLACED`, aldrig raderad).
- **Single-BRF reset/delete:** exakt `brfId`-scope (aldrig kommun/namn/org.nr-mönster), preview delar urvalslogik med den skarpa körningen, server-verifierad bekräftelsetext, en transaktion (allt eller inget), filradering ALLTID EFTER commit (aldrig före/under — filer kan inte rullas tillbaka), shared/global data (Supplier/ManagingAgent/Municipality/cache) raderas ALDRIG, endast fält återställs som går att återupptäcka vid ny import, aktiv process BLOCKERAR men dödas aldrig, reset gör ALDRIG ett externt anrop och startar ALDRIG automatiskt en ny kontroll. (BRF-104)

---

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
2. Uppdatera `DOKUMENTATION.md` — ny funktionalitet, ändrat beteende, kända begränsningar och viktiga verifieringsresultat.
3. Uppdatera `docs/PROJECT_STATUS.md` — aktuell status, sprinten markerad som genomförd, nästa steg/kvarstående begränsningar.
4. Uppdatera `/development-history` (frontend-sidan) — lägg till sprintnummer, kort rubrik och en kort, ANVÄNDARORIENTERAD sammanfattning av vad som faktiskt genomfördes (resultatet, inte hela den tekniska arbetsloggen). Mätbara förbättringar (t.ex. täckningsgrad, antal importerade dokument, nya datakällor, ny funktionalitet, förbättrad precision) får gärna anges. Tekniska internfixar sammanfattas kort och begripligt. Sidan ska spegla den verkliga kronologiska utvecklingen — om den har halkat efter från tidigare sprintar ska den FÖRST backfillas från `DOKUMENTATION.md`/`PROJECT_STATUS.md` (redan verifierat underlag), aldrig konstrueras eller gissas.
5. Bedöma `docs/ARCHITECTURE.md` — uppdateras ENDAST om sprinten faktiskt innebar en arkitekturell förändring, aldrig slentrianmässigt.
6. Bedöma `CLAUDE.md` — uppdateras ENDAST när arbetet resulterar i en ny bestående projektregel, utvecklingsprincip eller viktig känd begränsning. Sprintspecifik information hör normalt inte hemma här.
7. Kontrollera att dokumentationen motsvarar den implementation som faktiskt finns och det som faktiskt verifierats.
8. Därefter lämna sprintens slutrapport.

Checklista att gå igenom innan slutrapport:

- [ ] Relevant dokumentation uppdaterad
- [ ] `PROJECT_STATUS.md` uppdaterad
- [ ] `/development-history` uppdaterad (eller bekräftat redan à jour)
- [ ] `ARCHITECTURE.md` bedömd: ändring behövs / behövs inte
- [ ] `CLAUDE.md` bedömd: ny bestående regel finns / finns inte
- [ ] Dokumentationen överensstämmer med faktiskt verifierat resultat

Slutrapporten ska innehålla:

`Dokumentation: DOKUMENTATION.md, PROJECT_STATUS.md och /development-history uppdaterade.`

En sprint betraktas inte som färdig innan dessa dokumentationssteg är genomförda.

---

# Mindre ändringar mellan sprintar

Även större ändringar som görs utanför en namngiven sprint ska dokumenteras.

Använd då format:

### YYYY-MM-DD — ÄNDRING — Kort beskrivning

Små kosmetiska ändringar, rena typo-fixar eller trivial kodformatering behöver inte skapa en separat post.

Flera små relaterade ändringar under samma arbetsmoment får sammanfattas i en gemensam post.

Claude ska använda omdöme och undvika dokumentationsbrus.


# Datakällor och externa integrationer

Kort statusöversikt. Fullständiga permanenta regler per källa finns ovan under **"Externa datakällor"** i `## Permanenta regler — sammanfattning`; teknisk arkitektur (klienter, providers, pipelines) finns i [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

| Källa | Status |
|---|---|
| **Bolagsverket** (identitet, aktivitet, VärdefullaDatamängder) | Aktiv för identitet/aktivitetsverifiering. Dokumentkälla strukturellt `NOT_FOUND` för föreningar tills Bolagsverket öppnar digital inlämning för föreningar (BRF-111) — läs deras webbsida innan ny sprint startas här. |
| **SCB Företagsregister** | Aktiv, kanonisk nationell population via `computeNationalPopulationTotal()`. Striktare aktivitetsdefinition än Bolagsverket — de är INTE utbytbara. |
| **SvenskBRF** | Aktiv dokumentkälla, men strukturellt uttömd för AKTUELLA årsredovisningar (endast historik 2009-2021 i senaste kontroll). |
| **HSB/Riksbyggen "Kompletterande källor"** | PAUSAD (0/9 träffar). hsb.se blockerar dessutom dokumentnedladdning via robots.txt strukturellt. |
| **SBC** | Rik metadata, inga nedladdningsbara dokument (robots.txt `Disallow: /*`). Signal för manuell uppföljning. |
| **Mäklare (Bjurfors, Lundin m.fl.)** | Aktiva connectors, målskopade (endast matchad BRF räknas som fynd). Länsförsäkringar Fastighetsförmedling: JS-rendererad SPA, `TECHNICALLY_UNREADABLE`. |
| **Lantmäteriet** (Belägenhetsadress/Byggnad/Fastighetsindelning Direkt) | Aktiv för fysisk identitet (se `## Fysisk identitet`). Produktionsscope/CRS/objektidentitet verifieras alltid per produkt — gissa aldrig. |
| **Google Street View** | Feature flag default OFF, on-demand, endast BRF-detaljsidan. |

# Fysisk identitet

Permanenta produktregler för fysisk fastighets-/adressidentitet (Lantmäteriet-kedjan `BrfPhysicalAddress`/`BrfProperty`/`BrfPropertyAddress`/`BrfBuilding`). Fullständig bakgrund och sprinthistorik: `docs/VALIDATION_HISTORY.md`, `docs/PROJECT_STATUS.md` och `docs/ARCHITECTURE.md` (sök på sprint-ID, t.ex. BRF-117 till BRF-145).

- **Fysisk adress får INTE härledas från en postbox.** Box/postbox/fack/Kundnr-/FE-/faktureringskoder är aldrig en fysisk kandidat, oavsett ortsnamn.
- **c/o kan ligga i separata fält** (`correspondence_care_of` skilt från `correspondence_street`), inte bara inbäddat i gatufältets text — `classifyAddressShape()` kontrollerar redan båda. Använd ALLTID det riktiga `GET /brfs/:id/physical-address`-svaret för att avgöra adresstyp, ALDRIG en egen ad-hoc SQL-regex (BRF-143: en sådan missade 42 av 134 fall). Personlig/administrativ c/o är aldrig fysisk adress, i något fält.
- **`CONFLICT` löses ALDRIG automatiskt** — kräver mänsklig granskning, `primary=null`. Den delade kärnan `decidePhysicalIdentityPersistence()` skyddar i praktiken ENDAST redan `VERIFIED`-rader, inte CONFLICT/CANDIDATE — **varje ny skrivväg mot fysisk identitet måste själv göra en explicit `existingStatus === 'CONFLICT'`-kortslutning** innan ett nytt Lantmäteriet-uppslag görs (bekräftat nödvändigt två gånger, BRF-125 och BRF-129).
- **`VERIFIED` skyddas mot degradering.** En tillfällig extern störning (t.ex. transient `AUTH_FAILED`) får ALDRIG skriva över en redan verifierad rads status/geometri — bara en NY, lyckad verifiering uppdaterar. `firstVerifiedAt` skrivs aldrig över.
- **Multi-building, multi-address och multi-property stöds fullt ut strukturellt** (BRF-120B/BRF-127): en BRF kan ha 0..N fastighetsbeteckningar → 0..N Lantmäteriet-registerenheter → 0..N `BrfProperty`/`BrfBuilding`/`BrfPropertyAddress`. **Anta ALDRIG "BRF → exakt 1 fastighet".** Den additiva skrivvägen `PhysicalIdentityPersistenceService.addPropertyFromRegisterenhet()` lägger till EN fastighet i taget till en redan VERIFIED BRF utan att röra befintliga; CONFLICT/property-collision-skyddet gäller identiskt i alla skrivvägar. De fem äldre, inbäddade adressfälten på `BrfPhysicalAddress` är medvetna ÖVERGÅNGSFÄLT, droppas i en separat framtida migration.
- **Extraktion av fastighetsbeteckningar ur årsredovisningar** (`property-facts-extractor.ts`) har byggts ut med flera verifierade mallmönster över flera sprintar (BRF-127/128) — se `docs/ARCHITECTURE.md` för aktuell mönsterlista. Dedup-nyckeln för en sidas huvudfynd är sid-scopad, inte textscopad — en förbättrad extraktion av samma sida ersätter aldrig en befintlig rad, bara nya, tidigare osedda beteckningar skapas additivt.
- **Lantmäteriet ska inte anropas i onödan** — två parallella frontend-anrop mot samma entitet får ALDRIG trigga två oberoende externa sökningar. Normal read (lagrat resultat) och explicit verify/refresh (ny sökning) hålls alltid isär.
- **Verifiera alltid CRS, objektidentitet och parameternamn per Lantmäteriet-produkt mot ett riktigt svar** — anta aldrig att två produkter delar dessa (BRF-117B/117D).
- **En delad administrativ adress är en RISKSIGNAL, ALDRIG ensam bevisning på en förvaltaradress** (BRF-122/122A). Två oberoende, generella skydd i `backend/src/physical-address/`: `shared-address-risk.ts`s `assessSharedAddressRisk()` (PRE-resolution, blockerar vid 3+ delande BRF eller samma förvaltare eller avvikande kommun) och `property-collision.ts`s `checkPropertyCollision()` (POST-resolution, nedgraderar alltid till CONFLICT om fastigheten redan är VERIFIED för en annan BRF). En adress delad av 1-2 BRF utan förstärkande evidens blockeras ALDRIG i förväg — två legitima föreningar FÅR dela en riktig adress.
- **Fastighetsbeteckning → registerenhet stöds via Fastighetsindelning Direkts `registerenhetsomradesytor`** (BRF-124), attributfilter `kommunnamn`+`trakt`+`block`+`enhet` — VERSALA hos Lantmäteriet, samtliga kända komponenter måste skickas tillsammans (en utelämnad komponent gav 10 falska träffar i test). Ingen fuzzy matchning.
- **Två skilda, ömsesidigt inkompatibla verifieringsvägar finns permanent** (BRF-125/131/132): ADRESS-baserad (`PhysicalIdentityService.resolve()`) och REGISTERENHET-baserad (`verifyAndPersistFromRegisterenhet()`). `resolve()` stödjer ENDAST den adressbaserade vägen — ett omförsök mot en registerenhet-verifierad identitet ger vilseledande `UNRESOLVED`. **Varje framtida kod som anropar `resolve()`/`verifyAndPersist()` generiskt mot en redan VERIFIED identitet MÅSTE först kontrollera väg via den delade `getPhysicalIdentityVerificationMode()`** (`physical-identity-verification-mode.ts`) och hantera registerenhet-verifierade identiteter separat.
- **STRUCTURAL_CHANGE/IDENTITY_CONFLICT från reverification materialiseras alltid som granskningsobjekt** (`PhysicalIdentityReviewService`, BRF-133) — aldrig bara en CLI-rapportrad. En operatör får ALDRIG applicera ett förslag mot en potentiellt inaktuell canonical identitet — varje beslut jämför aktuell live-fingerprint mot objektets lagrade `currentFingerprint`; avviker de blir objektet `STALE`, ingen skrivning görs.
- **Operatörsstyrd populationsmotor** (`PopulationRun`/`PopulationRunTarget`, BRF-134) orkestrerar båda reverification-vägarna i repeterbara batchar. `MAX_BATCH_SIZE = 25` är en HÅRD gräns i koden. Mål fryses vid `prepare()` (skydd mot krympande kö, BRF-083-mönstret). `evaluatePopulationSafety()` blockerar apply vid för hög CONFLICT/ERROR/SOURCE_UNAVAILABLE-andel i dry-run. Resume-säkert (en BRF i taget, persisteras omedelbart). Population är review-aware sedan BRF-136 — en kandidat med fortfarande aktuellt OPEN-granskningsobjekt (samma verifieringsläge) exkluderas före frysning.
- **Känd, medvetet olöst begränsning:** en BRF vars förslag en operatör avvisat (KEEP_CURRENT) blir omedelbart population-eligible igen — ingen canonical suppression av en identisk, redan avvisad proposal fanns förrän BRF-139 (se nedan), som löste den EXAKTA (samma fingerprint+väg+klassificering)-varianten men inte en förändrad proposal.
- **Granskningsflöde för identitetsundantag** (`PhysicalIdentityExceptionReview`, BRF-129) hanterar AMBIGUOUS/NO_MATCH/CONFLICT som pipelinen inte kan avgöra säkert. **Känt, ej fixat fynd:** `lantmateriet-property-lookup.ts`s `resolveChainCore()` skapar en `BrfProperty` PER Fastighetsindelning-yta, inte per registerenhet — skulle dubblera data för en registerenhet med flera ytor. Undvik `APPROVE_EXACT_MATCH` för sådana fall tills fixat.
- **Byggnadsattribut** (`isMainBuilding`/`constructionYear`, BRF-130) fångas vid ny/omverifiering, `null` = okänt, ALDRIG gissat. Kartans koordinatprioritet: byggnad → adress → fastighetscentroid → BRF-117C-fallback.
- **`reconcilePartialScopePropertySet()`** (BRF-142) skyddar den adressbaserade reverification-vägen mot falska "fastighet borttagen"-fynd för multi-property-BRF:er — se den generaliserade regeln "Frånvaro av återupptäckt är inte negativ evidens" i `## Permanenta regler — sammanfattning`. Gäller ENDAST adressvägen; registerenhetsvägen saknar fortfarande motsvarande skydd (känt, ej åtgärdat, BRF-141).
- **Postnummer diskriminerar ALDRIG fysisk platsidentitet** (BRF-145) — identisk gata+husnummer+suffix men olika postnummer/ort kollapsas till EN representant innan CONFLICT-kontroll; husnummer/suffix jämförs fortfarande exakt. Ett separat granskningsflöde (`AddressSourceConflictReview`) hanterar ÄKTA adresskällkonflikter (olika gata/husnummer, BRF-post vs Bolagsverket) — `getEffectivePhysicalAddress()` är den ENDA metoden som får härleda en adress ur ett sådant beslut.
- **REJECTED är ett beslut om ett EXAKT tillstånd, ALDRIG ett permanent förbud mot framtida verifiering** (BRF-139) — `recordBlockedChange()` suppresserar tyst endast när samtliga fem fält (current/proposed fingerprint, verifieringsväg, klassificering) matchar ett tidigare `KEEP_CURRENT`-beslut. Samma mönster gäller för alla granskningsköer med denna reject-loop-risk.
- **Review-godkännande är genuint atomärt sedan BRF-140** — `PhysicalIdentityReviewService.approve()` kör apply+läs-tillbaka+fingerprint-jämförelse+status i EN transaktion; ett missmatch rullar tillbaka helt (tidigare skrev `applyPreResolved()` i en egen intern transaktion INNAN jämförelsen, vilket kunde lämna en oåterkallelig felaktig skrivning — root-orsakat och fixat). Multi-property-byggnadsmatchning har en andra, deterministisk nyckel (`registerenhetId`, Tier 2) utöver exakt-ID/en-fastighet-fallback. **Permanent säkerhetsregel: ett förslag där föreslaget fastighetsantal är LÄGRE än nuvarande lagrat antal får ALDRIG klassificeras som säkert att auto-godkänna**, oavsett hur entydig byggnadsmatchningen är (`PROPERTY_COUNT_DECREASED`-kategori, `physical-identity-review-apply-readiness.ts`).
- **En fingerprint som medvetet exkluderar ett fält (t.ex. `registerenhetId`, för stabilitet) kan tysta en genuin förbättring lika effektivt som brus** (BRF-141) — en bred reverification-körning mot legacy-granskningsobjekt vars enda förväntade förbättring är ett fingerprint-exkluderat fält ska ALDRIG antas hjälpa i bulk; verifiera alltid först mot ett litet stickprov. Den registerenhetsbaserade reverification-vägen saknar fortfarande `reconcilePartialScopePropertySet()`-motsvarande skydd — känt, ej åtgärdat.

# Aktuell status

*(Ögonblicksbild uppdaterad 2026-09-17 efter BRF-145 (Board Person Identity Review). SSOT: [`docs/PROJECT_STATUS.md`](docs/PROJECT_STATUS.md), senaste sprint alltid överst — läs den filen för exakt nuläge och full sprinthistorik; uppdatera INTE denna sammanfattning manuellt utan att synka mot den. Full kronologisk historik: `DOKUMENTATION.md`.)*

- **Senaste sprint: BRF-145 (Board Person Identity Review, 2026-09-17) — KLAR** (namnkollision: en TIDIGARE, orelaterad BRF-145 om Address Source Conflict Review, 2026-09-15, nämns nedan). Nytt granskningsflöde för `BoardMember.personKey`-dubbletter (`BoardPersonIdentityReview`, samma OPEN→PENDING_APPLY→apply-mönster som andra review-köer). 21 grupper klassificerade (3 COMPATIBLE_ROLE_COMBINATION, 18 POSSIBLE_DUPLICATE_EXTRACTION, 0 TRUE_ROLE_CONFLICT); 3 applicerade (9 `personKey` skrivna), 18 medvetet lämnade OPEN. Bugg fixad: `reviewVersion` uppdaterades inte vid statusövergång (se den permanenta regeln under `## Permanenta regler — sammanfattning`/"Datamodell- och skrivmönster"). Verifiering: 309/309 backend-sviter PASS (0 regression), frontend 116/116 PASS. Browserverifiering kunde inte genomföras (Chrome-tillägget ej anslutet) — verifierat via HTTP-anrop istället.
- **Fysisk identitet:** arkitekturen är stabil (VERIFIED/CANDIDATE/CONFLICT/UNRESOLVED) och skyddad enligt reglerna i `# Fysisk identitet` ovan (delad-adress-kollisioner, tyst CONFLICT-auto-resolve, multi-property, partiell/felaktig review-apply). Automatiskt hanterbar population är uttömd under nuvarande policy sedan BRF-138 — kvarvarande arbete kräver mänsklig granskning eller riktad reverification, inte fler generella batchar. Granskningskö `/physical-identity-review`: ~61 OPEN STRUCTURAL_CHANGE/IDENTITY_CONFLICT (BRF-133/134/136/140) plus en tredje flik för adresskällkonflikter (58 nya OPEN sedan BRF-145, 2026-09-15). Multi-property fullt stött i produktion (BRF-127, 36+ BRF med 2+ fastigheter).
- **Övrigt produktionsklart:** Dokumentinkorg/import (BRF-113-familjen) och styrelsegranskning (BRF-114) är produktionsklara, kandidat-scopade från preview till commit.
- **Kända begränsningar (sammanfattat — fullständig, siffersatt lista i `docs/PROJECT_STATUS.md`):** ~818-BRF-gapet mellan canonical BRF-antal och VERIFIED fysisk identitet är till största delen förklarat (494 box/c-o-adresser strukturellt korrekt uteslutna; av 134 till synes användbara gatuadresser var samtliga policy-blockerade källkonflikter — 26 lösta av BRF-145s postnummerregel, 58 i det nya adresskällkonflikt-granskningsflödet, resten genuina CONFLICT/CANDIDATE). En känd, delvis löst reject-loop-risk kvarstår för population (BRF-139/140, se `# Fysisk identitet`). De fem ÖVERGÅNGSFÄLT-kolumnerna på `BrfPhysicalAddress` väntar på en separat framtida drop-migration. `ExtractedFinding` saknar spårbart extraktorversionsfält. HSB/Riksbyggen "Kompletterande källor" fortsatt pausad. Bolagsverket-dokumentkälla fortsatt strukturellt `NOT_FOUND` för föreningar.
- **Nästa rekommenderade steg:** se "Rekommenderat nästa steg" i senaste sprintposten i `docs/PROJECT_STATUS.md` respektive `DOKUMENTATION.md`.

# Referensdokument

| Dokument | Innehåll |
|---|---|
| [`DOKUMENTATION.md`](DOKUMENTATION.md) | Kanonisk, kronologisk sprint-/utvecklingshistorik — vad som hände över tid. |
| [`docs/PROJECT_STATUS.md`](docs/PROJECT_STATUS.md) | Kanonisk AKTUELL status — var projektet står nu (senaste sprint överst). |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Kanonisk teknisk arkitektur — hur systemet är uppbyggt, per-sprint tekniska beslut. |
| [`docs/VALIDATION_HISTORY.md`](docs/VALIDATION_HISTORY.md) | Fullständig, ordagrann bakgrund till varje permanent regel sammanfattad ovan (sök på sprint-ID). |
| [`docs/UX_AUDIT.md`](docs/UX_AUDIT.md) | Fullständig UX-/IA-audit bakom BRF-116-familjens principer. |
| `frontend/src/app/development-history` | Användarorienterad, publik sprinthistorik i produkten (`/development-history`). |
