# BRF-Portalen — Arkitektur

Detta dokument beskriver den faktiskt implementerade arkitekturen efter SPRINT BRF-001–BRF-003.
Den styrande semantiken (vad som är beslutat och varför) finns i [`CLAUDE.md`](../CLAUDE.md) —
det här dokumentet är den tekniska referensen: hur det faktiskt är byggt, med konkreta
kommandon, filstruktur och en fullständig relationsöversikt. Se längst ner för BRF-003:s
dokumentarkiv (StorageProvider, textextraktion, fulltextsökning).

## Teknikstack (faktisk)

| Del | Val | Version (installerad) |
|---|---|---|
| Frontend | Next.js, App Router, TypeScript, Tailwind | Next.js 16.3, React 19.2 |
| Backend | NestJS | Nest 11 |
| Databas | PostgreSQL (Docker) | postgres:16-alpine |
| ORM | Prisma | 7.9.1 |
| DB-driver | `pg` + `@prisma/adapter-pg` | — |
| Sökning | PostgreSQL FTS (`tsvector`/GIN) + `pg_trgm` | inbyggt i Postgres |
| Dokumentlagring | Ej implementerad denna sprint (endast schema) | — |

### Prisma 7 — viktig avvikelse från äldre Prisma-projekt

Prisma 7 introducerar två brytande förändringar jämfört med tidigare Prisma-versioner
(t.ex. det som används i `prisportal-stadsnat`):

1. **`datasource db { url = env(...) }` stöds inte längre i schema.prisma.** Anslutnings-URL:en
   för CLI/migrate hämtas istället av `prisma.config.ts` (som läser `DATABASE_URL` via `dotenv`).
   `PrismaClient` i applikationskoden kräver nu en explicit **driver adapter**:

   ```ts
   // backend/src/prisma/prisma.service.ts
   new PrismaClient({
     adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
   })
   ```

2. **Ny klient-generator (`prisma-client` istället för `prisma-client-js`)** genererar TypeScript-
   källfiler (inte färdigbyggd JS) till `backend/generated/prisma/`. Standardläget är ESM
   (`import.meta.url`), vilket krockar med NestJS CLI:s CommonJS-baserade `tsconfig.json`
   (`module: nodenext` utan `"type": "module"` i `package.json`). Detta löses genom
   `moduleFormat = "cjs"` i generator-blocket:

   ```prisma
   generator client {
     provider     = "prisma-client"
     output       = "../generated/prisma"
     moduleFormat = "cjs"
   }
   ```

   `backend/generated/prisma/` är gitignorad och skapas om av `npx prisma generate`.

3. **`prisma migrate dev` hängde sig i denna miljö** (troligen på en interaktiv prompt/
   shadow-databas-fas som inte fungerar bra utan TTY). Lösningen var att skapa migrationen med
   `--create-only` och applicera den med `prisma migrate deploy` (icke-interaktiv, avsedd för
   CI/skriptad användning). Använd `migrate deploy` för normal daglig applicering av redan
   skapade migrationer i denna miljö; `migrate dev` kan behöva köras från en riktig terminal
   (inte via automatiserade icke-TTY-verktyg) om en ny migration ska genereras interaktivt.

## Katalogstruktur

```
BRF-Portalen/
  .env, .env.example          # Docker Postgres-credentials (root)
  docker-compose.yml          # Fristående Postgres-container för BRF-Portalen
  .gitignore
  CLAUDE.md                   # Styrande projektinstruktion (semantik, portar, mandat)
  frontend/                   # Next.js App Router, TypeScript, Tailwind
    src/app/
      layout.tsx
      page.tsx
      health-status.tsx       # Klientkomponent som pollar backend /health
    .env.local / .env.local.example
    package.json              # dev/start körs på port 3100
  backend/                    # NestJS
    prisma/
      schema.prisma
      migrations/
        20260808151735_init/migration.sql
    generated/prisma/         # Genererad Prisma Client (gitignorad)
    src/
      prisma/
        prisma.module.ts      # @Global() modul, exporterar PrismaService
        prisma.service.ts     # PrismaClient + PrismaPg-adapter, connect/disconnect-hooks
      health/
        health.controller.ts  # GET /health — verifierar faktisk DB-koppling
        health.module.ts
      app.module.ts
      main.ts                 # lyssnar på port 4100, CORS mot http://localhost:3100
    .env                      # DATABASE_URL mot localhost:5434
    prisma.config.ts
  docs/
    ARCHITECTURE.md           # detta dokument
    PROJECT_STATUS.md
  scripts/
    dev-*.* / status.*        # start/stop/restart/status för hela BRF-Portalen
```

## Portar och isolering från Stadsnätsportalen

| Tjänst | BRF-Portalen | Stadsnätsportalen (oförändrad) |
|---|---|---|
| Frontend | **3100** | 3000 |
| Backend/API | **4100** | 4000 |
| PostgreSQL (host) | **5434** | 5433 (`prisportal-stadsnat-db-1`) |
| PostgreSQL (container) | 5432 (internt) | 5432 (internt) |
| Docker Compose-projekt | `brf-portalen` | `prisportal-stadsnat` |
| DB-container | `brf-portalen-db` | `prisportal-stadsnat-db-1` |
| Docker-volume | `brf_portalen_pgdata` | (egen, orörd) |

`docker-compose.yml` sätter explicit `name: brf-portalen` som Compose-projektnamn, vilket
namnrymdsseparerar containrar/nätverk/volymer helt från andra projekt på samma maskin.
Verifierat under sprinten: `prisportal-stadsnat-db-1` och Stadsnätsportalens dev-processer på
3000/4000 var opåverkade genom hela implementationen (kontrollerat via `docker ps` och
processernas faktiska kommandorad).

**Processägarskap (Dev Environment Hardening-sprinten, 2026-08-20):** Windows-nivåns
delade infrastruktur (`com.docker.backend.exe`, `wslrelay.exe`) proxar bådas Docker-portar
identiskt, och en process kan lyssna på rätt port utan att bära projektnamnet i sin egen
kommandorad (t.ex. en kompilerad backend startad som `node dist/src/main.js`). Portnummer
och PID är därför INTE tillräckligt för att avgöra ägarskap. `scripts/lib/ProcessIdentity.psm1`
klassificerar istället varje process som SAME_PROJECT/OTHER_PROJECT/UNKNOWN genom att söka
efter projektmarkörer i BÅDE processens egen kommandorad OCH hela dess förfaderkedja
(parent/grandparent via `Win32_Process`) — se nästa sektion.

## Datamodell — relationsöversikt

```
Brf ──1:N── Agreement ──1:N── AgreementFieldEvidence ──N:1── SourceReference
 │              │
 │              ├──1:N── AgreementService ──N:1── Supplier
 │              │             │        └──1:N── AgreementServiceFieldEvidence ──N:1── SourceReference
 │              │             └──0:N── PriceRecord (via agreement_service_id)
 │              │
 │              └──0:N── PriceRecord (via agreement_id)   [XOR: exakt en av agreement_id/agreement_service_id]
 │                            │
 │                            └──1:N── PriceCalculationBasis ──N:1── SourceReference
 │
 ├──1:N── Document ──1:N── DocumentText ──1:N── ExtractedFinding ──N:1── SourceReference
 │                              │(search_vector: generated tsvector,       │        └─0:1─ Supplier (identified_supplier_id)
 │                              │ GIN-index, svensk konfiguration)         └───────0:1── Agreement (linked_agreement_id)
 │
 └──N:1── ManagingAgent

Source ──1:N── SourceReference
Source ──0:1── Document (när type = DOCUMENT)
Supplier ──1:N── SupplierAlias
```

### Centrala designbeslut (se CLAUDE.md §8–19 för fullständig motivering)

- **Agreement** äger inte Supplier — det är det kommersiella/juridiska höljet
  (`start_date`, `end_date`, `notice_period_months`, `contract_length_months`, `status`).
- **AgreementService** bär tjänst + leverantör + egen `valid_from`/`valid_to`. Leverantörshistorik
  utläses genom att fråga `agreement_service` (via `agreement.brf_id` + `service_type`), inte via
  `Agreement`. En faktisk leverantörsväxling skapar en ny rad; en korrigering av kunskapen om
  samma period hanteras via `AgreementServiceFieldEvidence`.
- **AgreementFieldEvidence` / `AgreementServiceFieldEvidence`** — relationsbaserad
  fältnivå-provenance. Append-only (ingen UPDATE/DELETE i normal drift), enum-begränsat
  `field_name`, typade `value_*`-kolumner, riktig FK till `SourceReference`. Huvudfältet på
  `Agreement`/`AgreementService` förblir det godkända operativa värdet — senaste evidensraden är
  **inte** automatiskt sanningen (se CLAUDE.md §12).
- **PriceRecord** — append-only, XOR-koppling till antingen `Agreement` eller `AgreementService`
  via två nullable FK:er + `CHECK (num_nonnulls(agreement_id, agreement_service_id) = 1)`
  (handskriven i migrationen, kan inte uttryckas i Prisma schema-språket).
- **PriceCalculationBasis** — spårar CALCULATED-priser till de numeriska ögonblicksbilder
  (`numeric_value`) och källor som faktiskt användes, oberoende av om t.ex. `Brf.apartment_count`
  senare korrigeras.
- **Source / SourceReference** — riktiga FK:er från varje konsument (`AgreementFieldEvidence`,
  `AgreementServiceFieldEvidence`, `PriceRecord`, `PriceCalculationBasis`, `ExtractedFinding`),
  ingen polymorf `entityType`/`entityId`-lösning. Avvägning: en omvänd fråga ("visa allt som
  pekar på källa X") kräver en UNION över dessa tabeller istället för en enda JOIN.
- **AgreementService-overlap**: ingen hård `EXCLUDE`-constraint på `(agreement_id, service_type)`
  i denna sprint (endast index) — se CLAUDE.md §19. Overlap-kontroll är en framtida
  service-lager-uppgift när verklig data bekräftat rätt affärsnyckel.
- **DocumentText.search_vector** — genererad kolumn (`GENERATED ALWAYS AS ... STORED`) från
  `to_tsvector('swedish', raw_text)` + GIN-index. Representeras i `schema.prisma` som
  `Unsupported("tsvector")` så Prisma känner till kolumnen utan att äga den (undviker drift).
- **pg_trgm** aktiverat, trigram-index på `supplier.name` och `supplier_alias.alias` för framtida
  fuzzy-matchning ("Tele2 Sverige AB" → "Tele2").
- **User** är en minimal referenstabell (id, email, displayName) för `createdBy`/`uploadedBy`/
  `verifiedBy` — ingen inloggning/auth är byggd denna sprint.

## Lokal utveckling

```powershell
# Från projektroten (C:\Projekt\BRF-Portalen)
docker compose up -d          # startar brf-portalen-db på port 5434

cd backend
npm run start:dev             # NestJS på port 4100 (watch mode)

cd ../frontend
npm run dev                   # Next.js på port 3100
```

Rekommenderat sätt att starta/stoppa hela miljön är `scripts\start.ps1` / `stop.ps1` /
`restart.ps1` / `status.ps1` (PowerShell) istället för `npm run dev`/`start:dev` direkt — de
gör idempotent preflight (startar ingen dubblett), skriver en verifierbar runtime-state-fil
(`.runtime\dev-processes.json`, gitignorad) och dödar hela processträdet vid stopp (inte bara
den port-lyssnande processen), vilket undviker kvarblivna wrapper-processer. Beslutslogiken
för processägarskap ligger i `scripts\lib\ProcessIdentity.psm1` och har egna deterministiska
tester i `scripts\lib\ProcessIdentity.Tests.ps1` (fixture-baserade, inga riktiga processer
krävs) — se CLAUDE.md, sektionen "Dev-launcher och processidentitet" för fullständiga regler.

### Migrationer

```powershell
cd backend
npx prisma migrate deploy     # applicera befintliga migrationer (icke-interaktivt, säkert i denna miljö)
npx prisma generate           # regenerera Prisma Client efter schemaändringar
npx prisma validate           # validera schema.prisma
```

Om en ny migration ska skapas: redigera `schema.prisma`, kör
`npx prisma migrate dev --create-only --name <namn>` i en riktig interaktiv terminal, lägg till
eventuella handskrivna SQL-tillägg (CHECK-constraints, generated columns, extensions) i den
genererade `migration.sql`, och applicera sedan med `migrate deploy`.

## Uttryckligen INTE byggt (t.o.m. BRF-003)

Ingen crawler, ingen extern datainsamling, ingen AI-extraktion, ingen OCR, inga
Supplier/Agreement/AgreementService (varken från Excel eller dokumenttext), ingen
autentisering, ingen permanent delete av dokument.

## Rekommenderade nästa steg

1. Bygg grundläggande CRUD-endpoints för `Agreement`/`AgreementService` med
   audit-loggning (mönster från Stadsnätsportalen: varje muterande anrop skriver en revisionsrad).
2. Överväg autentisering/auth-strategi innan fler användare/skarp data introduceras.
3. När verklig `AgreementService`-data finns: utvärdera om en `EXCLUDE`-constraint på
   `(agreement_id, service_type)` är lämplig, och med vilken exakt nyckel.
4. OCR-pipeline för skannade dokument (`OCR_REQUIRED`-status finns redan förberedd i schemat).
5. Bakgrundsjobb/kö för textextraktion om dokumentstorlekarna växer (idag körs extraktion
   synkront i uppladdningsrequesten).

---

## BRF-003 — Dokumentarkiv

### StorageProvider

`backend/src/storage/` — abstraktion (`StorageProvider`-interface, DI-token `STORAGE_PROVIDER`)
med en `LocalFilesystemStorageProvider` för utvecklingsmiljön. Anroparen skickar ALDRIG en
färdig sökväg — bara `{ brfId, documentId, fileName }` — och providern bygger och validerar
själv den slutliga storage key:en (`brfs/<brfId>/documents/<documentId>/original.pdf`) under
`backend/storage/` (gitignorad). Skydd mot path traversal: varje segment valideras mot
`/^[a-zA-Z0-9_-]+$/`, `fileName` mot en vitlista (`original.pdf`), och den slutligt upplösta
sökvägen verifieras ligga innanför lagringsroten innan någon fil-I/O sker.
`originalFileName` (användarens filnamn) används ALDRIG i den fysiska sökvägen, bara som
metadata i databasen. Utbytbart mot S3/Azure Blob/MinIO senare genom att byta binding i
`storage.module.ts`.

### Dokumentuppladdning och dubblettskydd

`POST /brfs/:brfId/documents` (multipart, `FileInterceptor` + `memoryStorage`, 50 MB-gräns via
`MulterExceptionFilter` → 413). Validering i två steg: klientens `mimetype` MÅSTE vara
`application/pdf`, OCH filens faktiska bytes måste inledas med `%PDF-` (magic bytes) — en
spoofad mimetype med fel innehåll avvisas med 400. SHA-256 beräknas över hela filen.
Samma `(brfId, fileHash)` → 409 Conflict (blockerande). Samma hash på en ANNAN BRF →
tillåts, men listas i svaret (`duplicateAcrossOtherBrfs`) så användaren informeras utan att
blockeras.

### Källspårning för dokument

`Document.sourceId` (nullable FK → `Source`) skiljs medvetet från den redan existerande
`Source.documentId` (som pekar åt andra hållet: en Source som CITERAR ett dokument, t.ex. en
framtida `ExtractedFinding`). Vid manuell uppladdning skapas en `Source` med
`type=MANUAL_ENTRY`, `url`=den valfria källURL:en, `description`=det valfria källnamnet.
Detta lämnar utrymme för framtida `Source.type` som WEBSITE/AI_INFERENCE (crawler) utan
schemaändring.

### Textextraktion

`backend/src/documents/pdf/pdf-text-extractor.ts` använder **pdfjs-dist 6.x** (Mozilla,
aktivt underhållet — vald efter jämförelse med `pdf-parse`). pdfjs-dist v6 är rent ESM (ingen
CJS-build kvar), så biblioteket laddas via dynamisk `import()` från vår CommonJS-backend
(fungerar problemfritt i Node). Text extraheras sida för sida via `getTextContent()`.

`TextExtractionService.extractAndStore()`:
- Om **ingen sida** har extraherbar text → `Document.status = OCR_REQUIRED`, inga
  `DocumentText`-rader skapas (ingen falsk "lyckad" extraktion av tom text).
- Annars → `Document.status = TEXT_EXTRACTED`, en `DocumentText`-rad per sida MED text
  (tomma sidor hoppas över, skapar inga rader).
- Fel under extraktion (t.ex. korrupt PDF) → `Document.status = EXTRACTION_FAILED`, kastar
  inte vidare (uppladdningen lyckas ändå, statusen syns i UI).
- **Idempotent**: `DocumentText.upsert()` per `(documentId, pageNumber)` + `deleteMany` av
  sidor som inte längre har text. Att köra om extraktionen (`POST /documents/:id/reextract`)
  skapar aldrig dubbletter.

### PDF-streaming

`GET /documents/:id/file` returnerar en `StreamableFile` (`Content-Type: application/pdf`,
`Content-Disposition: inline`). Absoluta filsystemsökvägar exponeras aldrig — endast databasens
logiska `storagePath` används internt av `StorageProvider.createReadStream()`.

### Fulltextsökning

`GET /documents/search-text?q=...` använder en handskriven `$queryRaw`-fråga mot
`document_text.search_vector` (redan förberett i BRF-001) med `plainto_tsquery('swedish', …)`
och `ts_headline(...)` för utdrag. `ts_headline` konfigureras med osynliga kontrolltecken
(`\x01`/`\x02`) som Start-/StopSel istället för HTML-taggar, så frontend kan markera träffar
utan `dangerouslySetInnerHTML` (dokumentinnehåll är i praktiken användaruppladdat och
hanteras därför som otillförlitligt för rå HTML-injektion).

### Nya endpoints (BRF-003)

| Metod | Path | Syfte |
|---|---|---|
| POST | `/brfs/:brfId/documents` | Ladda upp dokument |
| GET | `/brfs/:brfId/documents` | Dokument för en BRF |
| GET | `/documents` | Centralt register, filter+sortering+paginering |
| GET | `/documents/search-text` | Fulltextsökning i dokumentinnehåll |
| GET | `/documents/:id` | Dokumentmetadata |
| PATCH | `/documents/:id` | Redigera metadata (rör aldrig originalfilen) |
| POST | `/documents/:id/reextract` | Kör om textextraktion (idempotent) |
| GET | `/documents/:id/file` | Streama original-PDF |

### Frontend (BRF-003)

- `components/UploadDocumentDialog.tsx`, `components/DocumentStatusBadge.tsx`
- BRF-detaljsidans Dokument-sektion: riktig lista (årsredovisningar senast år först),
  "Lägg till dokument", "Visa PDF"
- `/documents` — centralt register: innehålls-fulltextsökning (snippet-resultat) +
  metadataregister med sorterbara, kondenserade kolumner (samma mönster som BRF-listan)
- `/documents/[id]` — detaljsida med metadata, "Visa PDF", "Kör om textextraktion"; visar
  sidkontext när den öppnas från ett sökresultat (`?page=N`)

### Kända begränsningar

- Ingen OCR — skannade/bildbaserade PDF:er markeras `OCR_REQUIRED` men får ingen text.
- Textextraktion körs synkront i uppladdnings-requesten (inget kö-system) — kan bli långsamt
  för mycket stora PDF:er.
- `pg_trgm` är aktiverat men fulltextsökningen använder idag bara Postgres FTS
  (`tsvector`/`plainto_tsquery`), inte trigram-fallback — tillräckligt för ordbaserad sökning
  i denna skala.

---

## BRF-004 — Automatisk dokumentupptäckt (pilot)

Ett fristående domänmodul, `backend/src/document-discovery/`, skilt från `documents/`
(BRF-003). Principen: **discovery hittar och FÖRESLÅR — den importerar aldrig på egen hand.**
Ett fynd blir en `DocumentCandidate`-rad (status `PENDING`), aldrig direkt ett `Document`.
Först när en människa klickar "Godkänn och importera" i granskningskön återanvänds
BRF-003:s hela dokumentpipeline (StorageProvider, SHA-256-dedup, textextraktion) för att
faktiskt skapa dokumentet. Detta uppfyller sprintens kärnprincip: *BRF → sökning →
dokumentkandidat → granskning → godkännande → befintlig Document-pipeline.*

### Modulstruktur

```
backend/src/document-discovery/
  safe-fetch/
    ip-guard.ts              # isForbiddenIp() - ren funktion, klassificerar en IP
    url-guard.ts             # assertAllowedUrlShape()/parseAllowedUrl() - schema/host-validering
    safe-http-client.ts      # SafeHttpClient - DNS-pinning, per-hopp-omvalidering, gränser
    safe-fetch.module.ts
  providers/
    discovery-provider.interface.ts
    candidate-scoring.ts      # scoreCandidate() - deterministisk poängsättning, ingen AI
    robots-txt.ts             # minimal robots.txt-tolkning (User-agent:* Disallow-prefix)
    brf-website.provider.ts   # ENDA fungerande providern denna pilot
    hsb.provider.ts           # STUB - returnerar alltid []
    riksbyggen.provider.ts    # STUB - returnerar alltid []
    search.provider.ts        # STUB - returnerar alltid [] (medveten STOPP-punkt, se nedan)
    providers.module.ts       # DISCOVERY_PROVIDERS-token, samlar alla providers till en array
  document-discovery.service.ts
  document-discovery.controller.ts        # /document-candidates (centralt)
  brf-document-candidates.controller.ts   # /brfs/:brfId/document-discovery/*
  document-discovery.module.ts
  dto/
```

### SSRF-säker hämtning (`safe-fetch/`)

Alla externa HTTP-anrop (sidcrawling OCH PDF-hämtning vid godkännande) går genom
`SafeHttpClient`, som skyddar mot minst:

- **Icke-http(s)-scheman** (`file://`, `ftp://`, `javascript:` m.fl.) — blockeras redan innan
  någon nätverksanslutning görs.
- **localhost/loopback, privata IPv4-intervall (RFC1918), link-local, CGNAT, multicast,
  reserverade intervall, samt motsvarande IPv6-kategorier** (`::1`, `fe80::/10`, `fc00::/7`,
  IPv4-mappade `::ffff:x.x.x.x` bedöms utifrån den inbäddade IPv4-adressen) — se
  `ip-guard.ts`. Ej tolkbara värden klassas **fail closed** (blockerade).
- **DNS-rebinding**: värdnamnet slås upp EN gång, samtliga returnerade adresser valideras
  (inte bara den första), och själva TCP-anslutningen pinnas till den redan validerade IP:n
  (`hostname` i `http(s).request()`-anropet), medan `Host`-headern och TLS-`servername`
  ändå sätts till det ursprungliga värdnamnet.
- **Omdirigeringar omvalideras vid VARJE hopp** (inte bara första URL:en) — en 302 mot
  `file://` eller en privat adress stoppas mitt i kedjan. `maxRedirects` (default 5).
- **Svarsstorlek** (`maxBytes`, streaming-avbrott vid överskridande), **timeout**
  (`timeoutMs`, per hopp), **Content-Type-kontroll** (indikativ — den auktoritativa
  PDF-kontrollen är fortfarande magic-bytes-valideringen i `documents/pdf/pdf-validation.ts`,
  körs efter hämtning), samt **HTTP 4xx/5xx** ger tydliga, typade felkoder
  (`SafeFetchError.reason`: `FORBIDDEN_URL`/`DNS_RESOLUTION_FAILED`/`TOO_MANY_REDIRECTS`/
  `TIMEOUT`/`TOO_LARGE`/`WRONG_CONTENT_TYPE`/`HTTP_ERROR`).

**`allowLoopbackForTests`** är ett medvetet SNÄVT undantag (inte en generell "stäng av
SSRF-skyddet"-flagga): det undantar bara loopback-kategorin (för att integrationstester ska
kunna köra en lokal `http.createServer()`), och har dessutom ingen effekt alls om
`NODE_ENV !== 'test'`. Andra förbjudna kategorier (privata intervall, link-local, …) förblir
blockerade även med flaggan satt — verifierat explicit i testsviten, inklusive ett test som
bekräftar att en omdirigering till en privat adress blockeras trots flaggan.

**`nonTextBodyPeekBytes` (BRF-067) — ansvarsfördelning för kroppsläsning:** `BrfWebsiteProvider`
följer en länk vars text matchar ett dokumentnyckelord även när URL:en inte slutar på `.pdf`
(t.ex. en CMS-nedladdningsslutpunkt). Svaret kan då visa sig vara en riktig, stor PDF istället
för HTML. Ett eget, opt-in `SafeFetchOptions`-fält gör att `SafeHttpClient`, när Content-Type
INTE är text/*, avbryter strömmen efter ett litet, begränsat utdrag (headers + Content-Disposition
+ magic bytes räcker) istället för att buffra hela filen upp till `maxBytes` — annars hade en
legitimt stor PDF (>`maxBytes`) gett `TOO_LARGE` i onödan, exakt vid den punkt där discovery
ändå aldrig behöver filens fulla innehåll. Detta är en ansvarsfördelning, inte en ny pipeline:

- **Discovery, HTML/text-svar:** normal, begränsad body-läsning (oförändrat).
- **Discovery, icke-text-svar** (en kandidat-PDF hittad via Content-Type/Content-Disposition/
  magic bytes): headers + ett litet, begränsat utdrag — filen laddas INTE ner i sin helhet här.
- **Import** (`PdfIdentityInspector`/`DocumentDiscoveryService.approveAndImport()`): oförändrad,
  full nedladdning av dokumentet, precis som tidigare.

### Deterministisk poängsättning (`candidate-scoring.ts`)

Ingen AI/LLM. Additiva regelbaserade signaler per kandidat-URL:

| Signal | Poäng |
|---|---|
| Organisationsnummer hittat i länktext/filnamn/sidtext | +40 |
| BRF-namnet förekommer (exakt substräng, ALDRIG fuzzy-matchning ensamt) | +20 |
| Källan är BRF:ens egen kända webbplats (`Brf.website`) | +25 |
| Länken pekar mot en årsredovisning | +15 (annan igenkänd typ: +8) |
| Innehåller det prioriterade årtalet 2025 | +15 (annat rimligt årtal: +10) |
| Generiskt filnamn (`dokument1.pdf` m.fl.) utan annan identifierande signal | −15 |
| Varken organisationsnummer eller BRF-namn kunde bekräftas | −10 |

Fuzzy namnlikhet (t.ex. "Riksbyggens Brf Göteborgshus nr 37" mot "... nr 38") ger **aldrig**
ensamt poäng för namnmatchning — se `candidate-scoring.spec.ts`.

### `BrfWebsiteProvider` — enda fungerande providern

Besöker `Brf.website` (redan ett betrott, av föreningen/förvaltaren angivet fält — ingen
gissning), följer upp till 5 ytterligare interna sidor vars länktext/URL matchar nyckelord
(`årsredovisning`, `dokument`, `ekonomi`, `dokumentarkiv`, `styrelse`, `stadga`,
`ekonomisk plan`, m.fl.), och samlar in alla `<a href>` som pekar mot en `.pdf`. Kontrollerade
gränser (INTE en generell crawler): max 6 sidor totalt, max 25 kandidater, 12 s timeout och
5 MB maxstorlek per sida, respekt för `robots.txt` (`providers/robots-txt.ts`), tydlig
`User-Agent: BRF-Portalen-DocumentDiscovery/1.0`. Laddar **aldrig ner själva PDF:en** under
sökningen — det sker först vid godkännande.

**Buggar hittade och fixade under pilotkörningen (se pilotrapporten nedan för fullständig
kontext):**
1. Interna länkar jämfördes mot värdnamnet FÖRE en ev. omdirigering (t.ex. `www.` → utan
   `www.`), vilket gjorde att ingen enda länk kändes igen som "intern" på webbplatser som
   redirectar till ett kanoniskt värdnamn — ingen sida följdes alls. Fixat genom att låsa
   `siteHostname` till värdnamnet EFTER startsidans redirect.
2. `MAX_LINKS_CONSIDERED_PER_PAGE` var satt till 60, vilket i praktiken klippte av innan en
   verklig PDF-länk (nyhetsbrev) hanns nås på en länkrik WordPress-startsida (länk nr 85 av
   103). Höjt till 300 — detta är en ren minnesgräns för redan nedladdad HTML, ingen extra
   nätverkstrafik, så höjningen påverkar inte artighet mot externa servrar.

### `SbcWebsiteProvider` — plattformsprovider för SBC:s delade webbplats (BRF-020A3)

Föreningar vars `Brf.website` omdirigerar till den delade, klientrenderade
plattformen `hemsida.sbc.se` (en Angular-SPA vars server-HTML `BrfWebsiteProvider`
inte kan tolka — se BRF-020A) hanteras istället via SBC:s publika, oautentiserade
JSON-API, inte en headless browser. Flödet (`document-discovery/providers/`):

1. `discover(brf)` hämtar `brf.website` som vanligt och läser var det slutligen
   landar. Landar det INTE på `hemsida.sbc.se` (exakt värdnamnsmatch,
   `sbc-contract.ts`) returneras `[]` omedelbart — deterministisk
   plattformsdetektion, ingen gissning.
2. Slug extraheras generellt ur sökvägen (aldrig hårdkodad), `GET
   /api/public/website/configs/{slug}` hämtas (robots.txt-öppen) och ger
   `clientId` + strukturerad identitetsdata (`clientName`, org.nr, adress, ort,
   `loginUrl`).
3. **Identitet byggs från denna strukturerade data** (`sbc-identity.ts`) —
   exakt org.nr-/namnmatchning efter normalisering, samma konservativa princip
   som `external-source-identity.ts` (ett avvikande org.nr blockerar alltid,
   oavsett andra signaler). Evidensen går genom samma
   `computeIdentityConfidence()`/`shouldProceedToDocumentCrawl()`-gate som
   resten av systemet — `identity.ts` fick två additiva regler
   (`STRUCTURED_ORGANISATION_NUMBER`/`STRUCTURED_NAME_MATCH` räknas som
   likvärdiga med `..._IN_DOCUMENT`, eftersom en enskild-tenant-API-post inte
   har samma "kan nämna flera BRF:er"-svaghet som fri sidtext).
4. Vid godkänd identitet hämtas `GET /api/public/website/documents-with-folders/
   {clientId}` och varje fil klassificeras med BEFINTLIG logik
   (`detectDocumentType`/`detectFineDocumentCategory` — nu exporterade från
   `candidate-scoring.ts` för återanvändning).

**Nedladdnings-URL:en (rotorsaksfyndet i BRF-020A3):** `documents-with-folders`
returnerar RELATIVA sökvägar som SBC:s egen frontend slår ihop med
`config.loginUrl` (t.ex. `hemma.sbc.se`) — INTE med `hemsida.sbc.se`, vilket var
orsaken till ett tidigare observerat HTTP 500 (BRF-020A2). Bekräftat genom att
läsa SBC:s publika Angular-bundle. **Providern anropar dock ALDRIG denna andra
värd** — `hemma.sbc.se/robots.txt` disallowar nedladdningssökvägen
(`Disallow: /*`), så providern lagrar bara den sammanslagna URL:en som
`DiscoveryCandidateInput.url`-METADATA, exakt som `BrfWebsiteProvider` aldrig
laddar ner PDF:en vid upptäckt.

Ny `DiscoveryMethod.SBC` (additivt enum-värde). Registrerad i
`DiscoveryProvidersModule` på samma sätt som övriga providers.

### Generell robots.txt-respekt och importpolicy vid godkännande (BRF-020A4)

`providers/robots-txt.ts` tolkar numera robots.txt enligt Google/de-facto-
standarden: `*`-wildcard, `$`-slutankare, och Allow/Disallow-prioritering
efter LÄNGSTA matchande mönster (Allow vinner vid oavgjort). Den tidigare
implementationen behandlade `Disallow`-värden som bokstavliga PREFIX och
ignorerade `Allow` helt, vilket gjorde att en regel som `Disallow: /*`
(bekräftat verklig regel hos SBC:s dokumentvärd `hemma.sbc.se`) aldrig
matchade någon riktig sökväg - dvs. en uttryckligt blockerad sökväg
klassificerades felaktigt som tillåten.

Ny hjälpfunktion `isUrlAllowedByRobots(safeHttp, url)` kontrollerar EN
specifik URL mot dess egen värds robots.txt vid en enskild åtgärd (inte
bara vid sidcrawl). Både `DocumentDiscoveryService.approveAndImport()`
och `PdfIdentityInspector.inspect()` anropar denna INNAN någon fil
hämtas - generellt för ALLA `discoveryMethod`, inte bara SBC. Ett
blockerat försök ger ett tydligt `ROBOTS_DISALLOWED`-fel och sätter
kandidaten till `FAILED` (samma mönster som alla andra importfel) - INGEN
ny databaskolumn krävdes, statusen härleds live vid importförsöket.

`documents/pdf/pdf-validation.ts` fick en ny, generell mimetype-kategori:
`isPdfCompatibleMimeType()` godkänner `application/pdf` ELLER den
generiska `application/octet-stream` (magic bytes avgör då faktisk
giltighet), men avvisar fortfarande en KONKRET, annan mimetype (t.ex.
`image/png`) oavsett filinnehåll. Löser den tidigare content-type-
mismatchen (SBC:s dokumentnedladdning svarar med `application/octet-
stream` även för riktiga PDF:er) generellt, inte som ett SBC-specialfall.
Ny delad konstant `PDF_FETCH_ALLOWED_CONTENT_TYPE_PREFIXES` används av
både `approveAndImport()` och `PdfIdentityInspector` för själva
HTTP-hämtningens content-type-filter (tidigare hårdkodat
`['application/pdf']` på båda ställena separat).

Nettoeffekt för SBC: metadata-discovery (`SbcWebsiteProvider`) fungerar
och skapar `DocumentCandidate`-rader som förut, men ett godkännande-
/importförsök av en sådan kandidat BLOCKERAS medvetet (robots.txt hos
`hemma.sbc.se` tillåter inte sökvägen) - detta är nu en verifierad,
avsiktlig policy, inte en bugg eller en kvarstående lucka.

### Stub-providers och medveten STOPP-punkt

`HsbProvider`/`RiksbyggenProvider`/`SearchProvider` returnerar alltid `[]`. Att slå upp en
enskild förenings sida på hsb.se/riksbyggen.se på ett tillförlitligt sätt kräver antingen en
sökfunktion eller att gissa en URL-struktur — exakt den typen av namnbaserad gissning som
sprintspecen varnar för (Riksbyggens namnfälla: "... Göteborgshus nr 37" vs "... nr 38" är
olika föreningar). En allmän webbsökning (`SearchProvider`) skulle kräva antingen en betald
sök-API eller en instabil scraping-lösning mot en sökmotor — **explicit STOPP enligt
sprintuppdraget**, inte implementerad. Se pilotrapporten för rekommendation.

### Idempotens och mänsklig granskning äger statusen

`DocumentDiscoveryService.upsertCandidate()` gör en `upsert` på `(brfId, url)`. Vid en
UPPDATERING (samma URL hittas igen) ändras ENDAST discovery-ägda fält (`discoveredAt`,
`relevanceScore`, `notes`, föreslagen typ/år m.m.) — `status`/`reviewedAt`/`reviewedById`/
`importedDocumentId` rörs aldrig. En ny sökning kan alltså aldrig tysta återställa en
kandidat som en människa redan avvisat eller godkänt.

### Godkänn-och-importera — återanvänder BRF-003, duplicerar inte

`DocumentDiscoveryService.approveAndImport()`: hämtar filen via `SafeHttpClient`
(`allowedContentTypePrefixes: ['application/pdf']`), validerar magic bytes via samma
`validatePdfUpload()` som den manuella uppladdningen, och anropar sedan
**`DocumentsService.createDocumentFromBuffer()`** — en ny, delad metod extraherad ur
`DocumentsService.uploadDocument()` (BRF-003) under denna sprint, så BÅDA
uppladdningsvägarna (manuell och discovery) går genom exakt samma dedup/lagrings-/
extraktionslogik. Om en identisk fil (samma SHA-256) redan finns för BRF:en länkas
kandidaten till det BEFINTLIGA dokumentet istället för att misslyckas. En ogiltig "PDF" (fel
magic bytes) sätter kandidaten till `FAILED` med en förklarande notering, utan att skapa
något `Document`.

### Nya endpoints (BRF-004)

| Metod | Path | Syfte |
|---|---|---|
| POST | `/brfs/:brfId/document-discovery/runs` | Trigga en sökning (manuell, ingen schemaläggning) |
| GET | `/brfs/:brfId/document-discovery/runs/latest` | Senaste körningens status/tidpunkt |
| GET | `/brfs/:brfId/document-discovery/candidates` | Kandidater för en BRF |
| GET | `/document-candidates` | Central granskningskö, filter+sortering+paginering |
| GET | `/document-candidates/:id` | En kandidat |
| POST | `/document-candidates/:id/approve` | Godkänn och importera (se ovan) |
| POST | `/document-candidates/:id/reject` | Avvisa, valfri anledning |

### Frontend (BRF-004)

- BRF-detaljsidan: kort "Dokumentupptäckt" med "Sök dokument"-knapp (tillstånd
  Söker…/"N kandidater hittades"/"Ingen kandidat hittades"/"Fel vid sökning:
  ..."), "Senast kontrollerad"-datum och en länk till granskningskön filtrerad på BRF:en.
- `/documents/candidates` — central, kondenserad, sorterbar granskningskö (samma
  UI-mönster som `/documents`): BRF, Bedömning (poäng, `title`-attribut visar
  motiveringen), Status, Hittad, Dokumenttyp/år, Titel/filnamn, Källa, Åtgärder
  (Förhandsgranska/Öppna källa/Godkänn och importera/Avvisa).
- Avvisning sker via ett **inbyggt inline-formulär** i tabellraden (fritextfält + Bekräfta/
  Avbryt), INTE `window.prompt()` — en tidigare version använde `window.prompt()`, vilket
  visade sig blockera hela sidan/renderaren tills dialogen manuellt stängs (upptäcktes under
  automatiserad browserverifiering) och dessutom är dålig UX/otillgängligt. Bytt innan
  pilotkörningen.

### Kända begränsningar (BRF-004)

- **HSB:s centrala föreningssidor (hsb.se) och Riksbyggens föreningssidor** gav 0 kandidater
  i piloten trots att webbplatserna var nåbara — dokumentarkiven verkar inte vara direkt
  länkade från de sidor/den länkdjup crawlern täcker (troligen bakom ytterligare
  navigation eller ett separat medlemsportalsystem). Se pilotrapporten.
  `HsbProvider`/`RiksbyggenProvider` är fortsatt stubbar — se STOPP-punkten ovan.
- ~~Filnamnsmönster som `arsber2025WEBB.pdf` matchas inte~~ — **åtgärdat i BRF-004B**, se nedan.
- Ingen schemalagd crawling (manuell trigger per BRF, enligt sprintspec).
- Ingen extern sökmotor-integration (`SearchProvider` är en stub, se STOPP-punkten ovan).

---

## BRF-004B — Förbättrad discovery och identitetsverifiering

Uppföljningssprint till BRF-004. Målet var att höja andelen BRF:er med en KORREKT
identifierad årsredovisning utan att sänka precisionen — se pilotrapporten i
`docs/PROJECT_STATUS.md` för fullständigt före/efter-resultat.

### Read-only-utredning (innan någon kod skrevs)

- **HSB** (`hsb.se/<region>/brf/<slug>/`): server-renderat, ingen JS-SPA. Inget
  organisationsnummer publicerat på de undersökta sidorna. Undersidor som "Förening"
  innehöll inga PDF-länkar för den testade föreningen — innehållet är per-förening
  redigerbart via en inloggningsskyddad CMS (`redaktor.hsb.se`), så täckning kan inte
  antas. Ingen stabil, publik, autentiseringsfri metod hittad.
- **Riksbyggen**: en av de tre undersökta föreningssajterna länkade uttryckligen till
  `mitt.riksbyggen.se` (central, inloggningsskyddad medlemsportal) för medlemsinnehåll.
  En annan hade en dedikerad "Stadgar/årsredovisning"-sida utan några faktiska
  dokumentlänkar (troligen distribuerat via en privat föreningsapp istället). En tredje
  visade sig vara en **parkerad/nedlagd domän** (datakvalitetsfynd om grundregistret).
  Samma slutsats som HSB: ingen stabil publik metod.
- **Beslut**: `HsbProvider`/`RiksbyggenProvider` förblir medvetna stubbar (oförändrat
  sedan BRF-004) — att bygga dem korrekt kräver antingen en bekräftad
  katalog/API-integration eller inloggning, vilket är utanför denna sprints scope.
- **SearchProvider**: jämförelse av alternativ (Google Programmable Search, Brave Search
  API, tredjeparts-SERP-proxies, Common Crawl) visar att inget genuint gratis/nyckelfritt
  alternativ ger tillräcklig kvalitet för svensk webbsökning i produktionsskala — se
  pilotrapporten för detaljerad jämförelse. **STOPP enligt sprintuppdrag**: inte
  implementerad, inväntar ett uttryckligt beslut om budget/leverantör.

### Förbättrad `BrfWebsiteProvider`

- `candidate-scoring.ts`: `containsAnnualReportKeyword()` känner nu igen kortformerna
  "årsber"/"arsber", "årsberättelse"/"arsberattelse", "årsred"/"arsred",
  "verksamhetsberättelse" (ASCII- och svensk stavning), utöver "årsredovisning".
- `FOLLOW_KEYWORDS` i `brf-website.provider.ts` utökad med fler verkliga nav-etiketter
  ("För medlemmar", "Om föreningen", "Föreningsinformation", "stadga",
  "verksamhetsberättelse"-familjen).
- **Bugg hittad och fixad**: `extractFiscalYear()`/`extractPlausibleYears()` matchade
  tidigare `/20\d{2}/` var som helst i en textsträng, vilket felaktigt tolkade
  datumintervall-filnamn som `Arsredovisning-220101-221231.pdf` som årtalet **2010**
  (en substräng mitt i "220101"). Fixat med `(?<!\d)(20\d{2})(?!\d)` - kräver att
  årtalet inte är omgivet av fler siffror.

### Identitetsevidens (`providers/identity.ts`, `providers/org-number-match.ts`, `providers/pdf-identity-inspector.ts`)

- **`DocumentCandidateEvidence`** — ny modell, en rad per strukturerat evidensfynd
  (`IdentityEvidenceType`-enum + valfritt `detail`-fält). Skrivs om (delete+recreate)
  vid varje ny discovery-körning för samma kandidat, men rör ALDRIG
  status/reviewedAt/reviewedById/importedDocumentId.
- **`DocumentCandidate.identityConfidence`** (`IdentityConfidence`-enum: `VERY_HIGH` >
  `HIGH` > `MEDIUM` > `LOW` > `CONFLICT`, i den ordningen i schemat — OBS: Postgres
  enum-sortering följer DEKLARATIONSORDNINGEN, så `ORDER BY identity_confidence ASC` ger
  "bäst först", inte `DESC` som man annars kunde tro för en "högre är bättre"-kolumn;
  se frontend-kommentaren i `documents/candidates/page.tsx`).
- **`computeIdentityConfidence()`** — helt deterministiska regler (ingen AI/LLM):
  `VERY_HIGH` kräver org.nr bekräftat I DOKUMENTET + dokumenttyp + årtal. En
  `ORGANISATION_NUMBER_CONFLICT` (ett ANNAT giltigt org.nr hittat i dokumentet) ger
  alltid `CONFLICT`, oavsett hur många positiva signaler som också finns.
- **`org-number-match.ts`**: hittar org.nr-liknande sekvenser i fri text och filtrerar
  bort allt som inte klarar Luhn-kontrollen (återanvänder `luhnCheck` från
  `brf-import/parsers.ts`) — en slumpmässig 10-siffrig sekvens (telefonnummer,
  fakturanummer) klarar Luhn i ~1 fall av 10, så detta är ett meningsfullt filter.
- **`PdfIdentityInspector`**: hämtar en PDF-kandidat via `SafeHttpClient`, extraherar
  text från de FÖRSTA 3 sidorna (`extractPdfText`, samma pdfjs-dist-baserade funktion
  som BRF-003 redan använder), söker efter org.nr/BRF-namn/dokumenttyp/årtal. Skapar
  **aldrig** ett `Document` och sparar **aldrig** filen via `StorageProvider` — bufferten
  hålls bara i minnet under anropet. Körs automatiskt för upp till 20 kandidater per
  discovery-körning (bara de med en redan igenkänd `suggestedDocumentType`, för att inte
  slösa nätverksanrop på uppenbart irrelevanta filer).
- **Bugg hittad och fixad**: Prisma tolkar `undefined` i `update()`-data som "rör inte
  fältet" (till skillnad från `null`). `upsertCandidate()` skickade tidigare
  `input.suggestedFiscalYear` rakt av, vilket gjorde att ett tidigare FELAKTIGT gissat
  årtal aldrig kunde rättas av en ny discovery-körning så fort den nya (korrekta) inputen
  blev `undefined`. Fixat med `?? null` på alla discovery-ägda fält.
- **Bugg hittad och fixad**: samma `notes`-fält används både av providerns
  poängmotivering OCH av mänsklig avvisnings-/godkännandemotivering
  (`appendNote()`). Eftersom en riktig providers `notes` i praktiken ALDRIG är
  `undefined` skrevs en människas avvisningsmotivering tyst över vid nästa
  discovery-körning. Fixat genom att sluta uppdatera `notes` helt så fort en kandidat
  lämnat `PENDING`.

### Frontend: identitet i granskningskön

- Ny sorterbar kolumn "Identitet" (`IdentityConfidenceBadge`) i
  `/documents/candidates`. Klick på badgen expanderar en evidenslista inline i
  tabellraden (✓/⚠-prefix, `formatIdentityEvidence()`).
- **CONFLICT-kandidater kräver en extra bekräftelse** innan "Godkänn och importera":
  knappen blir orange/varnande och öppnar ett rött bekräftelsesteg ("Godkänn ändå" /
  "Avbryt") istället för att importera direkt. Detta är en UI-spärr, inte en
  backend-spärr — `approveAndImport()` tillåter fortfarande godkännande av en
  CONFLICT-kandidat (den mänskliga granskaren är den slutgiltiga instansen, enligt
  sprintuppdraget "behåll mänskligt godkännande").

### Kända begränsningar (BRF-004B)

- PDF-identitetskontrollen hämtar hela filen (ingen Range-request/delvis hämtning),
  vilket innebär att en senare godkänd-och-importera-åtgärd laddar ner SAMMA fil en
  gång till. Acceptabelt i denna pilotskala (dussintals kandidater), men värt att
  cacha/återanvända om detta skalas upp kraftigt.
- Identitetsresultat kan variera något mellan körningar mot SAMMA verkliga externa
  webbplats om den svarar olika (t.ex. vid hög belastning eller informell
  hastighetsbegränsning hos värden) — sett under piloten mot en stor (14 MB, 36 sidor)
  verklig PDF. Detta är en egenskap hos att bero på tredjepartswebbplatser, inte ett
  fel i koden (verifierat via isolerad ombekräftelse och enhetstester).
- 6 av 10 pilot-BRF:er gav fortfarande 0 kandidater — inte pga otillräcklig
  mönstermatchning, utan strukturellt: dokument publiceras inte på de undersökta
  offentliga sidorna alls (HSB/Riksbyggens centraliserade medlemsportaler), ingen
  webbplats är registrerad, eller den registrerade domänen är nedlagd. Ingen förbättring
  av `BrfWebsiteProvider` kan lösa detta - kräver `HsbProvider`/`RiksbyggenProvider`
  eller `SearchProvider`, se STOPP-punkterna ovan.

## BRF-004D — Bolagsverket-integration (förberedande)

**Status:** förberedelsesprint utan riktiga credentials. Ingen liveimport,
ingen automatisk uppdatering av `Brf`, ingen Brave Search-implementation.
Se `docs/PROJECT_STATUS.md` för öppna frågor och exakt hur BRF-004D-B
(live-piloten) ska köras när Bolagsverkets API-uppgifter anländer.

### Ny isolerad modul: `backend/src/bolagsverket/`

```
bolagsverket/
  config/bolagsverket-config.ts        # ENDAST env vars, null om ofullständig
  auth/token-cache.ts                  # ren funktion: expiry/säkerhetsmarginal
  auth/bolagsverket-auth.service.ts    # OAuth2 client-credentials, cache, single-flight
  http/rate-limiter.ts                 # min-intervall härlett från maxRequestsPerMinute
  http/bolagsverket-http-client.ts     # Bearer-header, timeout, retry/backoff (429/5xx)
  http/bolagsverket-api.errors.ts      # BolagsverketApiError (reason-baserad)
  dto/bolagsverket-organisation.dto.ts # RAW = Record<string, unknown> (schema ej bekräftat)
  mapping/organisation-mapper.ts       # defensiv pick() - kraschar aldrig på oväntat svar
  bolagsverket-client.service.ts       # högnivå-API: getOrganisation(orgnr)
  diff/brf-comparison.service.ts       # ren diff-funktion, SKRIVER INGET
  provenance/bolagsverket-source.ts    # Source(type=EXTERNAL_API)+SourceReference-helper
  documents/bolagsverket-document-list.provider.ts  # medveten STUB (returnerar alltid [])
  pilot/                               # 10-BRF-piloten (CLI, READ-ONLY)
```

Följer samma lager-separation som `document-discovery/` (auth/HTTP/DTO/mapping/
service isär, provider-mönster återanvänds för dokumentdelen) - se krav #3 i
sprintuppdraget. `BolagsverketClientService`/pilot-CLI:t instansieras direkt
(samma mönster som `brf-import/import-excel.cli.ts`), inte via NestJS DI -
`bolagsverket.module.ts` finns förberedd men är INTE importerad i
`app.module.ts` eftersom ingen controller/adminvy konsumerar den ännu (krav #17:
bygg inte adminvy innan vi vet vilken data Bolagsverket faktiskt returnerar).

### Schemaändringar (migration `20260811072921_bolagsverket_prep`)

- `SourceType.EXTERNAL_API` - en auktoritativ extern myndighets-/registerkälla
  nådd via API, återanvänder befintlig Source/SourceReference-modell (krav #9,
  CLAUDE.md §13) istället för ett parallellt provenance-system.
- `DiscoveryMethod.BOLAGSVERKET` - reserverad för `BolagsverketDocumentListProvider`,
  registrerad i `DiscoveryProvidersModule` på samma säkra sätt som
  `HsbProvider`/`RiksbyggenProvider`/`SearchProvider` (returnerar alltid `[]`,
  ingen nätverkstrafik, riskfri att ha inkopplad).

### Varför dokumentlista-providern är en medveten stub

Bolagsverkets fria API ("värdefulla datamängder") innehåller enligt egen
produktbeskrivning digitalt inlämnade årsredovisningar (iXBRL) - men detta
gäller aktiebolag. Enligt Bolagsverkets/FAR:s egna nyhetsartiklar finns ÄNNU
INGEN fullt utvecklad digital tjänst för ekonomiska föreningar (vilket en
bostadsrättsförening juridiskt är): sådana föreningar lämnar idag in sin
årsredovisning i PAPPERSFORM, och kan inte lämna in i iXBRL-format. Att bygga
en riktig dokument-provider nu vore att gissa på ett API-kontrakt som
troligen inte existerar för BRF:er - motsäger sprintens uttryckliga krav #2
och #11. Se `bolagsverket-document-list.provider.ts` för den fullständiga
motiveringen och `docs/PROJECT_STATUS.md` för källorna.

### Säkerhetsgaranti: pilot-CLI:t vägrar köra utan credentials

`bolagsverket-pilot.cli.ts` anropar `loadBolagsverketConfig()` FÖRST och gör
ETT enda nätverksanrop bara om alla obligatoriska env-variabler finns - annars
skrivs ett tydligt meddelande och processen avslutas (`exit 1`) UTAN att röra
databasen eller nätverket. Verifierat genom att faktiskt köra kommandot i
denna miljö (utan `.env`-credentials): se PROJECT_STATUS.md.

### Kända begränsningar / öppna frågor (BRF-004D)

- Exakt JSON-schema för organisationsuppslaget (fältnamn/nästling) kunde INTE
  verifieras mot primärkällan - bolagsverket.se blockerar automatiserad
  hämtning med en captcha, och `portal.api.bolagsverket.se/devportal` är en
  JS-driven WSO2-portal som inte går att läsa utan att köra JS. Mapping-lagret
  (`organisation-mapper.ts`) är därför byggt defensivt (`pick()` med flera
  kandidatnycklar, kraschar aldrig) och tydligt kommenterat som en ISOLERAD,
  lätt-justerbar plats att uppdatera så fort ett riktigt svar setts.
- Token-URL, bas-URL, scope-namn och sökväg för organisationsuppslag
  (`/organisationer/{orgnr}`) är antaganden baserade på WSO2-standardbeteende
  och tredjehandskällor, INTE bekräftade mot Bolagsverkets primärkälla. Alla
  är env-konfigurerbara (ingen är hårdkodad som en presumtiv sanning).
- Exakt rate limit för Bolagsverkets riktiga API är inte bekräftad (en
  tredjepartskälla nämnde siffror som visade sig gälla en ANNAN tjänst, inte
  Bolagsverket självt - medvetet INTE återanvänd). Klienten defaultar därför
  till en försiktig, konfigurerbar gräns (`BOLAGSVERKET_MAX_REQUESTS_PER_MINUTE=30`).

## BRF-006 — TV, bredband & avtal

Aktiverar de tidigare schema-bara modellerna `Agreement`/`AgreementService`/
`Supplier`/`PriceRecord`/`PriceCalculationBasis`/evidens - noll rader
applikationskod använde dem innan denna sprint.

### Nya backend-moduler

```
backend/src/supplier/
  supplier.module.ts / .controller.ts / .service.ts
backend/src/agreement/
  agreement.module.ts
  brf-agreements.controller.ts     # /brfs/:brfId/agreements
  agreement.controller.ts          # /agreements/:id, .../terminate, .../services, .../prices
  agreement-service.controller.ts  # /agreement-services/:id, .../prices
  agreement.service.ts             # AgreementsService (se namnbeslut nedan)
  agreement-status.ts              # computeAgreementStatus(), isExpiringWithinMonths()
  price-calculation.ts             # computeDerivedPrices()
  agreement-response.mapper.ts     # Prisma-rader -> API-svar (inkl. status/derivedPrices)
  dto/
```

**Namnbeslut:** den injicerbara servicen heter `AgreementsService` (med -s),
INTE `AgreementService` - Prisma-modellen `AgreementService` upptar redan det
namnet, och att låta en NestJS-`@Injectable()`-klass och en Prisma-modell dela
exakt namn hade gjort varje framtida import i den här mappen tvetydig.

### Avtal äger inte Supplier - konsekvens för UI-flödet

CLAUDE.md §9 ("Agreement äger INTE Supplier direkt") höll även i BRF-006:
`Agreement` fick INGEN `supplierId`-kolumn, trots att sprintuppdraget explicit
listade "Supplier" som ett fält i skapa-avtal-formuläret. Leverantör hör till
`AgreementService` (ett avtal kan i teorin bunta flera tjänster med olika
leverantörer). `CreateAgreementDialog` har därför inget leverantörsfält alls;
`onCreated` öppnar istället omedelbart `AddServiceDialog` (som HAR
leverantörsval) - en tvåstegs-wizard som i praktiken upplevs som ett enda
flöde utan att bryta datamodellens semantik.

### Avtalsstatus: beräknad, inte lagrad-som-sanning

`agreement-status.ts`:

```ts
computeAgreementStatus({ startDate, endDate, storedStatus }, now = new Date())
```

`ACTIVE`/`UPCOMING`/`EXPIRED`/`UNKNOWN` räknas FÄRSKT ur datumen vid varje
läsning - `Agreement.status`-kolumnen (som fortfarande finns i schemat)
vinner ENDAST när den är `TERMINATED`. Detta var ett medvetet val: sprint-
uppdraget bad uttryckligen "lagra inte duplicerad status om den riskerar att
bli inkonsekvent med avtalsdatumen" - och `TERMINATED` är den enda statusen
som genuint INTE kan härledas ur start-/slutdatum (ett avtal kan sägas upp i
förtid oavsett vad slutdatumet säger). `POST /agreements/:id/terminate` är
den enda skrivvägen till detta fält - det vanliga uppdaterings-DTO:t
(`UpdateAgreementDto`) saknar helt ett `status`-fält, så en vanlig
redigering kan aldrig råka sätta eller nollställa den.

### Prisberäkning: presentationslogik, inte extra lagring

`price-calculation.ts`s `computeDerivedPrices()` är en REN funktion (inget
nätverk, ingen databas) som körs vid VARJE läsning av en `PriceRecord` i
`agreement-response.mapper.ts`. Given en SOURCE-prisrad (t.ex.
`129 kr/lgh/mån`, `dataQuality=VERIFIED`) och föreningens `apartmentCount`
returneras de andra representationerna (`kr/mån`/`kr/år`) inline i API-svaret,
alltid taggade `dataQuality: 'CALCULATED'` med `basis` (käll-belopp/enhet/
lägenhetsantal) synligt. Detta skapar AVSIKTLIGT ingen egen
`PriceRecord`/`PriceCalculationBasis`-rad för den beräknade sidan - att göra
det hade varit precis den "lagra samma ekonomiska värde på flera ställen"-
dubblering sprintuppdraget varnade för. `PriceCalculationBasis` finns kvar i
schemat, oanvänd av BRF-006, reserverad för en framtida AI-extraktion
(BRF-007) där en verkligt NY härledd `PriceRecord` (t.ex. härledd ur en
årsredovisnings totalsumma) behöver ett bestående sifferunderlag.

Saknas `apartmentCount` returneras inga totalpriser alls (aldrig gissat) - se
`price-calculation.spec.ts`.

### Provenance: samma Source/SourceReference, inget nytt system

Varje `create`/`update`-anrop som bifogar en `source` (valfritt `documentId`+
`pageNumber`+`excerpt`+`dataQuality`) skapar EN delad `Source`
(`type=DOCUMENT` om `documentId` angavs, annars `MANUAL_ENTRY`) +
`SourceReference`, återanvänd av alla fältevidens-rader som skapas i samma
anrop. `update()` jämför nytt mot befintligt värde per fält och skriver
evidens ENDAST för fält som FAKTISKT ändrats - ingen källa angiven betyder
att huvudfältet ändå uppdateras, bara utan ny evidensrad (gammal evidens
raderas eller skrivs aldrig över, i linje med CLAUDE.md §11).

### groupAgreement är tri-state (schemaändring, BRF-006)

`AgreementService.groupAgreement` ändrades från `Boolean @default(false)`
till `Boolean?` (migration
`20260811112546_agreement_service_group_agreement_tristate`). Krav #7 bad
uttryckligen om "gruppavtal ja/nej/okänt" - med en `false`-default hade
"okänt" varit omöjligt att skilja från ett bekräftat "nej". Säker ändring:
noll rader existerade för fältet innan denna sprint.

### Ingen fysisk radering

Varken `Agreement` eller `AgreementService` har en DELETE-endpoint. Sprint-
uppdraget bad uttryckligen om försiktighet ("implementera inte aggressiv
permanent radering utan att först analysera relationerna") utan att själv
besluta om soft-delete. `POST /agreements/:id/terminate` (sätter
`status=TERMINATED`) är den implementerade, icke-destruktiva vägen att göra
ett avtal inaktivt utan att förlora evidence/prishistorik. Riktig radering
kräver ett separat, framtida arkitekturbeslut.

### Dashboard: `contractsExpiring`

`dashboard.service.ts` hämtar alla `Agreement`-rader med känt `endDate`,
filtrerar till dem vars BERÄKNADE status (samma `computeAgreementStatus()`
som ovan) är `ACTIVE`/`UPCOMING`, och räknar DISTINKTA `brfId` inom
3/6/12/24-månadersfönster (`isExpiringWithinMonths()`). Ett redan `EXPIRED`
eller manuellt `TERMINATED` avtal räknas alltså inte som "löper ut".

## BRF-016 — Styrelseprecision & granskningsflöde

Bygger vidare på den `BoardMember`/`BrfContact`/`BoardContactSearchRun`-modell
och den `SourceConnector`-arkitektur en tidigare, odokumenterad sprint (se
dokumentationsluckan noterad i `PROJECT_STATUS.md`) redan hade etablerat.
BRF-016 fixar en konkret extraktionsbugg (flerpersonsnamn slogs ihop),
inför en deterministisk konfliktmodell, och bygger ett sidoöverskridande
granskningsflöde ovanpå den befintliga datan.

### Namnsplittring: regelbaserad, ingen AI/fuzzy-matchning

`board-contact-extractor.ts`s `looksLikeName()`/`splitPersonNames()` är rena
funktioner utan sidoeffekter, testade isolerat från DOM-parsningen. Designbeslut:

- **Ordräkning, inte ordlista:** ett namn valideras genom att räkna "riktiga"
  (icke-partikel) kapitaliserade ord — 2 eller 3 är giltigt, 1 eller 4+ är det
  inte. Detta undviker en ohanterlig lista av "kända förnamn/efternamn" (som
  aldrig kan vara komplett för svenska/internationella namn) till förmån för en
  strukturell regel som håller för både vanliga tvåordsnamn OCH legitima
  treordsnamn ("Anna Maria Andersson") utan att kräva någon namndatabas.
- **Namnpartiklar räknas inte mot ordgränsen:** en fast, liten mängd
  (`NAME_PARTICLES`: von/af/de/la/van/der/den/zu/du/le/da/do/del) — ett känt,
  ändligt lingvistiskt fenomen (adelspartiklar/patronymikon-prefix), inte en
  gissning. "Carl af Ugglas" och "Maria de la Cruz" validerar därför korrekt
  trots att de har 3 respektive 4 ord totalt.
- **All-or-nothing vid delning:** när en explicit avgränsare hittas (komma/
  `och`/`&`/semikolon/snedstreck/radbrytning) delas segmentet, och OM NÅGON del
  inte validerar som namn kasseras HELA fyndet — aldrig en delvis gissning.
  Konsekvensen upptäcktes under piloten (se `PROJECT_STATUS.md`): ett
  efterföljande, orelaterat fält i SAMMA textblock (t.ex. "E-post:" på egen
  rad efter en namnlista) kunde annars få hela namnlistan kasserad om regexen
  som fångade namnkandidaten sträckte sig för långt. Löst strukturellt (en
  negativ lookahead som stoppar namnsegmentet innan en ny "ord:"-rad), inte
  genom att luckra upp all-or-nothing-principen.
- **`ContentBlock.lines` är additivt, inte en ersättning:** `page-content-
  parser.ts`s befintliga `ContentBlock.text` (all whitespace, inkl.
  radbrytningar och `<br>`, kollapsad till mellanslag) används av tre äldre
  extraktioner (RENOVATION_INFO/PARKING/MANAGING_AGENT) som beror på just det
  beteendet. Ett nytt fält, `lines: string[]`, beräknas parallellt (kloning av
  DOM-noden + `<br>` → `\n` + split) och används UTESLUTANDE av
  namnsplittringen, som är den enda extraktionen där skillnaden mellan en
  radbrytning och ett vanligt mellanslag är semantiskt avgörande ("Namn<br>
  Namn" = två personer, "Namn Namn" = ett sammansatt namn eller fel).
- **`NON_NAME_WORDS` — en hård, domän-grundad spärr:** ordet "BRF" kan
  strukturellt aldrig vara en del av ett svenskt personnamn. Skiljer sig
  principiellt från `NAME_PARTICLES` (som TILLÅTER ord) genom att FÖRBJUDA ett
  specifikt ord oavsett position — en liten, avsiktligt smal mängd (endast
  "brf") för att inte glida mot en växande, ostrukturerad blocklista av
  "vanliga UI-ord" (vilket vore precis den typ av "osäker heuristik" CLAUDE.md/
  sprintuppdraget varnar för).

### Rollnormalisering: bevara originaltext, gissa aldrig

`BoardRole`-enumet (ORDFORANDE/VICE_ORDFORANDE/KASSOR/SEKRETERARE/LEDAMOT/
SUPPLEANT/REVISOR/VALBEREDNING/OVRIG) är oförändrat. Nytt är `roleSourceText`
på både `BoardMember` och (indirekt, via samma extraktor) rollmatchningen —
källans egna ord (t.ex. "Styrelseordförande") sparas ORÖRT bredvid det
normaliserade värdet. En regex-teckenklass utan mellanslag
(`ROLE_TOKEN_SOURCE`) säkerställer att ett hopskrivet prefix ("styrelse-" i
"styrelseordförande") fångas som en del av rolltexten, medan ett SEPARAT
föregående ord ("styrelsens ordförande") inte gör det — bara "ordförande"
matchas då, vilket är korrekt eftersom "styrelsens" är genitiv-bestämning, inte
en del av själva rollbeteckningen.

### Konfliktmodell: ett enda deterministiskt recency-fönster + rollklassificering

`board-conflict.ts`s `computeBoardMemberConflicts()` är en ren funktion (ingen
DI, ingen databas) — samma "pure function + tunn DI-wrapper"-mönster som resten
av crawler-lagret. Två oberoende, kombinerade regler:

1. **Recency-fönster (30 dagar, `CONFLICT_RECENCY_WINDOW_DAYS`):** ersätter en
   naiv "finns det >1 rad per roll"-regel, som hade flaggat VARJE historiskt
   rollbyte som konflikt. Endast rader vars `lastObservedAt` ligger inom
   fönstret från gruppens SENASTE observation räknas som "aktuella" och kan
   därmed konflikta med varandra — en gammal rad som aldrig manuellt märkts
   `OUTDATED` faller ändå ur jämförelsen av sig själv med tiden.
2. **`SINGLE_OCCUPANCY_ROLES`:** endast Ordförande/Vice ordförande/Kassör/
   Sekreterare jämförs för konflikt. Grundfaktum: en svensk BRF-styrelse har
   EN innehavare av var och en av dessa roller åt gången, men NORMALT flera
   samtidiga Ledamöter/Suppleanter/Valberedningsledamöter — att jämföra de
   senare hade genererat falska konflikter för varje förening med en fullt
   normal, flerpersonig styrelse (bekräftat konkret av piloten mot brf
   breitenfeld.se: 3 Ledamöter + 2 Suppleanter flaggades initialt, felaktigt,
   som 5 separata konflikter).

Samma `SINGLE_OCCUPANCY_ROLES`-lista är MEDVETET dubblerad i frontend
(`BoardContactCard.tsx`, för att avgöra vilka rader som visas i "Aktuell
styrelse") eftersom frontend-koden inte kan importera backend-TypeScript
direkt över Next.js/NestJS-gränsen. Båda ställena har en kodkommentar som
pekar på det andra — en känd, avsiktlig avvägning, inte en glömd duplicering.

`hasConflict` lagras ALDRIG på `BoardMember`-raden — beräknas färskt vid
`listForBrf`/`listAllForReview` (samma "beräkna vid läsning, lagra inte
härledd status"-princip som `computeAgreementStatus()` i BRF-006). Konflikter
för granskningskön beräknas dessutom alltid över det FULLA, ofiltrerade
datasetet (per brf/roll) innan ett status- eller konfliktfilter tillämpas —
annars hade t.ex. ett `status=VERIFIED`-filter kunnat dölja den ena parten i
en verklig konflikt och lämna en missvisande `hasConflict: true` på den kvarvarande raden.

### Delad parser-fix: `pageText` exkluderar nu skript/stil

`page-content-parser.ts`s `pageText` (all `<body>`-text, MEDVETET inklusive
nav/header/footer eftersom kontaktinfo ofta sitter i en footer) inkluderade
tidigare även rått `<script>`/`<style>`-innehåll, eftersom exkluderingen av
`EXCLUDED_SELECTOR` skedde EFTER att `pageText` redan beräknats. Ett konkret
fynd under en connector-benchmark (en WordPress-spårningsskripts
Unix-tidsstämpel matchade av misstag ett organisationsnummer-mönster)
avslöjade detta som en verklig identitetsverifieringsrisk för HELA den
generiska crawler-fallbacken (används av vilken källa som helst utan egen
connector), inte bara den benchmarkade kandidaten. Fixat genom att ta bort
`script`/`style`/`noscript` INNAN `pageText` beräknas — en smalare, riktad
delmängd av `EXCLUDED_SELECTOR` som lämnar nav/header/footer orörda i
`pageText` (de tas fortsatt bort separat för `blocks`, som tidigare).

### Granskningsflöde: sidoöverskridande läsmodell ovanpå befintliga tabeller

`BoardContactReviewController`/`BoardContactService.listAllForReview()`
introducerar INGEN ny tabell — det är en läs-side som slår ihop `BoardMember`
och `BrfContact` (via en gemensam `BoardContactReviewItem`-form) över ALLA
BRF:er, med serverside-filtrering/sortering. `ListBoardContactReviewDto`s
`conflictOnly`-fält hålls medvetet som en validerad STRÄNG (`@IsIn(['true',
'false'])`) snarare än `@Type(() => Boolean)` — class-transformers naiva
booleska cast tolkar VILKEN icke-tom query-sträng som helst (inklusive den
bokstavliga texten `"false"`) som `true`, vilket hade gjort filtret trasigt
för just det fall det är till för att stänga av.

## BRF-017 — Massdiscovery: bulk- och statuskörning

### Ny orkestreringsnivå ovanpå tre oförändrade tjänster

`BulkDiscoveryService` (`backend/src/bulk-discovery/`) uppfinner INGEN ny
discovery-logik. Den anropar `DocumentDiscoveryService.runDiscovery()`,
`ExternalSourcesService.runDiscovery()` och `BoardContactService.runSearch()`
precis som de redan anropades från sina respektive enskilda endpoints —
skillnaden är att en enda bakgrundsloop (`runInBackground()`) itererar
över många BRF:er med kontrollerad concurrency i stället för att UI:t
skickar en HTTP-förfrågan per BRF. `type: EXTERNAL_SOURCES`/`BOTH` kedjar
alltid vidare till `boardContact.runSearch()` för samma BRF direkt efter
`externalSources.runDiscovery()`, eftersom styrelse-/kontaktsökning bara
kan hitta data i redan godkända/crawlade `ExternalSourceCandidate`-rader
— detta tillgodoser sprintuppdragets tre-pipeline-ramverk
(Dokument/Externa källor/Styrelse-kontakt) inom den beslutade,
tre-värdiga `BulkDiscoveryType`-enumen.

### Fire-and-forget, återanvänt från Bolagsverket-masskontrollen

`start()` skapar en `BulkDiscoveryRun`-rad synkront och returnerar direkt;
`void this.runInBackground(runId)` (aldrig `await`ad) gör det faktiska
arbetet. Samma mönster som `BolagsverketBulkCheckService` (BRF-005C) —
motiverat av samma skäl: en körning kan ta betydligt längre än en
enskild request/response-cykel, och NestJS har ingen inbyggd jobbkö i
detta projekt.

### Item-nivå-rader — en medveten skillnad mot Bolagsverkets aggregat-only bulk-körningar

Till skillnad från `BolagsverketBulkCheckRun` (som bara lagrar
aggregerade räknare) skapar `BulkDiscoveryRun` en `BulkDiscoveryRunItem`-
rad per BRF (`@@unique([runId, brfId])`). Detta krävs för att kunna
visa en per-BRF-tabell i UI:t (§21–28 i sprintuppdraget) och för att
kunna återuppta EN specifik BRF:s post efter avbrott/kraschat utan att
röra vid redan färdiga poster.

### Deliberat grovkornig per-värd-artighet (item-nivå, inte per-HTTP-anrop)

`HostThrottle` (`host-throttle.ts`) reserverar en BRF-posts samtliga
"relevanta hostnamn" (härledda från `Brf.website` + befintliga
godkända/crawlade `ExternalSourceCandidate.domain`-värden via
`relevantHostnames()`) för HELA BRF-postens bearbetningstid, med ett
konfigurerbart minimiavstånd mellan på varandra följande innehavare av
samma värdnamn. Detta är ett medvetet, dokumenterat avsteg från en
"riktig" per-HTTP-anrops-rate-limiter: sprintuppdraget bad uttryckligen
att de tre befintliga discovery-tjänsternas interna fetch-anrop INTE
skulle skrivas om. En BRF-post-nivå-reservation är grövre (en BRF med
många interna sidor håller sin värd reserverad längre än nödvändigt)
men tillräcklig för att förhindra att flera BRF:er som delar en domän
(t.ex. `allabrf.se`) bombarderar den samtidigt — vilket bekräftades
fungera i piloten (`www.allabrf.se`, delad av 2 av 18 pilot-BRF:er, utan
någon HTTP-fel eller 429).

### Retry-omfång: hela per-BRF-anropet, inte enskilda HTTP-förfrågningar

`withRetry()`/`decideRetry()` (`retry-policy.ts`) omsluter HELA anropet
in i den oförändrade tjänsten (t.ex. hela `documentDiscovery.runDiscovery()`),
inte enskilda interna HTTP-anrop däri — de tre tjänsterna har redan sin
egen interna per-provider/per-kandidat-felisolering och ändrades inte av
denna sprint. Retry sker endast för ett upptäckt 429-svar (via en ny,
bakåtkompatibel `SafeFetchError.retryAfterMs`, satt endast för `HTTP_ERROR`
med statuskod exakt 429 och en parsbar `Retry-After`-header), max 3
försök, ingen oändlig retry.

### Serveromstart: en enkel databas-heuristik, ingen distribuerad låsning

`BulkDiscoveryService implements OnModuleInit`. Vid varje process-/
serverstart betraktas VARJE `BulkDiscoveryRun`-rad som fortfarande visar
`RUNNING` som per definition föräldralös (ingen legitim
bakgrundsloop-i-minnet kan fortfarande vara vid liv för den, eftersom
processen precis startade). Dess `RUNNING`-poster återställs till
`PENDING` (`startedAt: null`) och körningen själv märks `PARTIAL` med ett
felmeddelande som pekar mot `/resume`-endpointen — MEDVETET INTE
auto-återupptagen, för att hålla återhämtningen "kontrollerad" enligt
sprintuppdragets ordalydelse, vilket kräver en uttrycklig mänsklig/
framtida schemaläggar-trigger.

### Atomiska räknare för race-säker parallell uppdatering

Alla `BulkDiscoveryRun`-räknare (`completedCount`, `failedCount`,
`skippedCount`, `documentCandidatesFound`, m.fl.) uppdateras med Prismas
atomiska `{ increment: n }`/`{ decrement: 1 }` i stället för
läs-ändra-skriv i applikationskod, vilket gör samtidiga
`completeItem()`-anrop från flera parallellt bearbetade BRF-poster
race-säkra på databasnivå utan ett applikationsnivå-lås.

### Ingen mass-godkännande

Massdiscovery är mass-INSAMLING, inte mass-GODKÄNNANDE (CLAUDE.md §20).
Systemet skriver aldrig automatiskt till `Brf`, godkänner aldrig en
`DocumentCandidate`/`ExternalSourceCandidate` eller verifierar en
`BoardMember` — alla nya fynd landar i exakt samma, oförändrade
granskningsköer som redan fanns.

---

## BRF-019B — Population Discovery + BrfCandidate

Första gången BRF-Portalen kan upptäcka HELT NYA bostadsrättsföreningar
(inte bara nya uppgifter om redan kända) — en genuint ny pipeline,
`backend/src/brf-discovery/`, byggd ovanpå oförändrade principer
(Source/SourceReference/Evidence, IdentityConfidence, granskningskö-
mönstret från BRF-016/017/018).

### Varför svenskbrf.se och inte Bolagsverket/SCB:s bulkfil (ännu)

`bolagsverket.se` är genomgående bot-skyddat (Imperva/Incapsula), bekräftat
oberoende via både `WebFetch` och en rå `curl`. Den faktiska
bulkfilshämtningen kunde därför inte verifieras. Snarare än att antingen
gissa en filstruktur eller stoppa hela sprinten valdes en dokumenterad
"partial GO": `BrfPopulationSource.BULK_FILE` finns som ett reserverat
enum-värde för en framtida, riktig implementation, medan produktions-
piloten byggdes mot en REDAN konkret verifierad källa (svenskbrf.se,
BRF-019A). `PopulationProvider`-gränssnittet är medvetet källoberoende
just för att en framtida bulkfilsprovider ska kunna bytas in utan att
röra `ExistingBrfMatcher` eller `BrfCandidateService`.

### `ExistingBrfMatcher` som en ren funktion utan databasåtkomst

`matchAgainstExistingBrf(record, existingByOrgNumber, scopeMunicipality)`
tar en färdig `Map` och returnerar ett diskriminerat union-resultat
(`EXACT_MATCH`/`NEW`/`IDENTITY_CONFLICT`) utan att någonsin röra Prisma.
Samma mönster som `existing-brf-matcher.spec.ts`s 10 tester visar: ett
organisationsnummer är det ENDA fält som får avgöra en match.
Kommunjämförelse används ENDAST för att upptäcka en `IDENTITY_CONFLICT`
(samma org.nr, avvikande KÄND kommun) — aldrig för att i sig skapa eller
avfärda en match, och namn-/adresslikhet får ALDRIG ensamt avgöra
`EXACT_MATCH` (explicit testad). Detta är en medveten, hårdare regel än
BRF-016/017/018:s identitetskontroller, eftersom en felaktig
`EXACT_MATCH` här skulle kunna dölja en genuint ny förening, och en
felaktig `NEW` skulle kunna duplicera en befintlig.

### Idempotent `BrfCandidate`-upsert — samma härledda-vs-mänskligt-ägt-mönster som DocumentCandidate/ExternalSourceCandidate

`BrfCandidateService.upsertFromMatch()` delar varje kandidatrad i två
fältgrupper: käll-härledda fält (namn/adress/postort/`lastObservedAt` —
uppdateras vid varje ny observation) och mänskligt ägda fält
(`candidateStatus`/`reviewedAt`/`reviewedById`/`rejectionReason`/
`linkedBrfId` — rörs ALDRIG av en ny körning). En REJECTED- eller
APPROVED-kandidat som upptäcks igen i en senare körning ändrar alltså
aldrig status. Verifierat med egna integrationstester, inte bara antaget.

### Synkron körning — ett medvetet, dokumenterat avsteg från BRF-017:s fire-and-forget-mönster

`BrfPopulationDiscoveryService.start()` `await`ar hela `execute()` inom
samma HTTP-request, till skillnad från `BulkDiscoveryService`
(BRF-017), som medvetet ALDRIG `await`ar sin bakgrundsloop. Motivet är
skala: Partille tar ~5–8 sekunder (33 poster). Detta är INTE en generell
lösning — om Population Discovery någonsin utökas till större kommuner
(Göteborg/Mölndal) måste körningen göras asynkron enligt samma mönster
som BRF-017, annars riskerar en HTTP-request att timeouta.

### Produktionsspärr hårdkodad i tjänstelagret, inte bara i UI

`PRODUCTION_ALLOWED_MUNICIPALITIES = ['Partille']` kontrolleras i
`BrfPopulationDiscoveryService.start()` (kastar `BadRequestException`)
— INTE bara som ett frontend-UX-villkor. `preview()` har ingen
motsvarande spärr eftersom den är helt read-only och skriver ingenting.
Detta är en medveten säkerhetsgräns: uppdraget krävde att ENDAST
Partille fick köras i produktion under denna sprint, och en ren
frontend-spärr hade varit trivial att kringgå via ett direkt API-anrop.

### Provenance: en Source per körning, en SourceReference per kandidatpost

`createPopulationRunSource()`/`createPopulationRecordReference()`
(`provenance/population-source.ts`) återanvänder exakt samma
Source/SourceReference-modell som redan finns (CLAUDE.md §13) — ingen
ny, parallell provenance-arkitektur. En `Source`-rad representerar HELA
körningen (källa + tidpunkt), en `SourceReference`-rad per post pekar
tillbaka till den specifika katalogsidan som gav upphov till kandidaten.

### Import/apply — byggt i BRF-021A, medvetet INTE i BRF-019B

`BrfCandidate.candidateStatus = APPROVED` betyder ENDAST "en människa har
bedömt detta som en legitim ny förening" — `approve()` skapar (oförändrat
sedan BRF-019B) aldrig en `Brf`-rad, varken vid godkännande, dubblett-
länkning eller någon annan granskningsåtgärd. Den separata, kontrollerade
apply-fasen som faktiskt skapar/länkar `Brf`-rader från godkända
kandidater byggdes senare som `BrfCandidateService.promote()` — se
"BRF-021A — Candidate → BRF Promotion" nedan.

## BRF-019E — Bolagsverket Verification Gate

Ett nytt, genuint arkitekturlager mellan BRF-019B/C:s `ExistingBrfMatcher`
och `BrfCandidate`-skapande (`backend/src/brf-discovery/verification/`):
för varje potentiellt NY kandidat (matchresultat `NEW`) slås
organisationsnumret upp mot Bolagsverket INNAN kandidaten landar i
granskningskön, så att en människa redan ser en juridiskt bekräftad (eller
avvisad) identitet istället för en overifierad källobservation. Byggd på
BRF-019D:s experiment (samma klassificeringsprincip), men nu produktions-
kod i den asynkrona `/brf-discovery/runs`-körningen — inte längre ett
fristående engångsskript.

### Verifieringsutfall och IdentityConfidence är MEDVETET separata begrepp

`BrfCandidateVerificationOutcome` (`VERIFIED_BRF`/`NOT_BRF`/`NOT_FOUND`/
`IDENTITY_CONFLICT`/`LOOKUP_ERROR`/`NOT_VERIFIABLE`) lagras i egna kolumner
på `BrfCandidate`, helt separat från `IdentityConfidence`. De svarar på
olika frågor: `IdentityConfidence` = "hur säkra är vi på att posten pekar
ut EN unik förening" (beräknas ur källans egna strukturerade fält, se
BRF-019B), `verificationOutcome` = "vad sa Bolagsverket". Ett `NOT_FOUND`
eller `LOOKUP_ERROR` sänker ALDRIG `identityConfidence` — det vore att
pressa två olika begrepp in i samma fält. Enda undantaget: ett
Bolagsverket-nivå `IDENTITY_CONFLICT` (svarets organisationsnummer avviker
från det uppslagna) sätter `identityConfidence = CONFLICT`, av samma skäl
som ett `ExistingBrfMatcher`-nivå-`IDENTITY_CONFLICT` redan gjorde i
BRF-019B — det är en genuin identitetsosäkerhet, inte bara ett
verifieringsutfall.

### `classifyOrganisation()` — ren funktion, samma test-mot-produktion-princip som `ExistingBrfMatcher`

`verification/classify-bolagsverket-verification.ts` tar redan hämtad
Bolagsverket-data (ingen nätverksåtkomst) och avgör `VERIFIED_BRF`/
`NOT_BRF`/`IDENTITY_CONFLICT` enligt exakt två regler: (1) svarets
organisationsnummer, om det finns, måste matcha det uppslagna — annars
konflikt; (2) `organisationsform.kod === "BRF"` (den bokstavliga
Bolagsverket-koden, produktionsverifierad i BRF-004D-B/BRF-019D) avgör
BRF/inte-BRF. `BolagsverketCandidateVerificationService` (injicerbar,
`verification/bolagsverket-candidate-verification.service.ts`) lägger bara
nätverksanropet och felklassificeringen (NOT_FOUND vs. LOOKUP_ERROR,
baserat på `BolagsverketApiError.reason`) runt denna rena kärna.

### Ingen parallell HTTP-/OAuth-/rate limiter-implementation

`BolagsverketCandidateVerificationService` injicerar SAMMA
`BOLAGSVERKET_CLIENT`/`BOLAGSVERKET_CONFIG`-DI-tokens som resten av
Bolagsverket-modulen (`BolagsverketModule` exporterar dem nu, tidigare
endast internt använda). Rate limiter/OAuth-token-cache
(`bolagsverket-http-client.ts`) är därmed delad mellan ALLA
Bolagsverket-konsumenter, inte duplicerad. `client`/`config` kan vara
`null` (Bolagsverket ej konfigurerat) — `verify()` degraderar då varje
uppslag till `LOOKUP_ERROR` istället för att krascha.

### `NOT_BRF` som en egen `BrfCandidateStatus`, inte en ny modell

En Bolagsverket-avvisad observation ("detta är inte en bostadsrättsförening")
ska bevaras (namn, org.nr, Bolagsverkets svar, provenance) men ALDRIG visas
som en normal granskningsbar `PENDING`-kandidat. Lösningen återanvänder
`BrfCandidate` med ett nytt statusvärde (`NOT_BRF`) istället för att införa
en parallell modell — samma rad, samma evidenskedja, bara en status som
utesluter den ur den normala granskningsvyns standardfilter. `NOT_FOUND`/
`LOOKUP_ERROR`/`NOT_VERIFIABLE` gör INTE detta — de lämnar kandidaten
`PENDING` (mänsklig/teknisk uppföljning), eftersom Bolagsverket där varken
bekräftat eller avvisat organisationen.

### `LOOKUP_ERROR` är det ENDA verifieringsutfallet som retryas automatiskt

`BrfPopulationDiscoveryService.execute()` avgör INNAN ett Bolagsverket-
anrop görs om kandidaten redan finns (`BrfCandidateService.findExistingForRecord()`,
pre-fetchad en gång, återanvänd för både beslutet och själva upsertet).
En redan verifierad kandidat (`VERIFIED_BRF`/`NOT_BRF`/`NOT_FOUND`/
`IDENTITY_CONFLICT`/`NOT_VERIFIABLE`) verifieras ALDRIG igen — bevarar
både Bolagsverkets rate limit och kandidatens historik. Ett `LOOKUP_ERROR`
(tekniskt, per definition oavgjort) är undantaget: en ny körning för samma
kommun försöker igen. En statusändring från en retry appliceras ENDAST om
kandidaten fortfarande är `PENDING` — en människa som redan fattat ett
beslut (`APPROVED`/`REJECTED`/`DUPLICATE`/`IMPORTED`) rörs aldrig, även om
en sen retry skulle ge ett annat utfall (t.ex. `NOT_BRF`). Detta är samma
härledda-vs-mänskligt-ägt-princip som BRF-019B, applicerad på ett nytt
fält.

### Namnjämförelsen är en review-flagga, aldrig en identitetsavgörare

`verification/name-comparison.ts` normaliserar (case/whitespace/
interpunktion, BRF ↔ Bostadsrättsförening(en), ett deterministiskt
ledande HSB/Riksbyggen-prefix) och klassificerar `MATCH`/
`BRF_PREFIX_VARIATION`/`NAME_CONFLICT` via delad betydelsebärande
ordmängd. Körs ENDAST för redan `VERIFIED_BRF`-kandidater och skriver
ENDAST `BrfCandidate.nameConflict = true` + en evidensrad — påverkar
ALDRIG `candidateStatus`/`identityConfidence`. Detta är en medveten
avgränsning: ett namn som inte alls liknar Bolagsverkets är ett starkt
skäl för extra mänsklig granskning, men inte i sig ett bevis på att
organisationsnumret pekar fel (organisationsnumret är och förblir den
enda identitetsavgörande signalen, se `ExistingBrfMatcher`).

### `preview()` gör MEDVETET inga Bolagsverket-anrop

En full Bolagsverket-verifiering av en kommun i Mölndals storlek tar
minuter (rate limiter, 30 anrop/minut) — för långt för ett synkront
HTTP request/response-anrop. `preview()` förblir därför oförändrad
(population + `ExistingBrfMatcher` i minnet, inga nätverksanrop till
Bolagsverket, skriver ingenting). Den läsning-only-pilot uppdraget kräver
(§10) körs istället via ett fristående CLI-skript
(`bolagsverket-verification/molndal-bolagsverket-verification.cli.ts`)
som återanvänder EXAKT samma produktionstjänst
(`BolagsverketCandidateVerificationService`) som `execute()` — ingen
parallell klassificeringslogik, bara en annan anropskontext (CLI istället
för HTTP-request respektive bakgrundsjobb).

## BRF-020A — Website & Document Discovery-gaten

Ett litet, genuint nytt orkestreringslager
(`external-sources/website-discovery-gate.ts`) som kopplar ihop två redan
befintliga, i övrigt oförändrade pipeliner: `ExternalSourcesService`
(identitetsverifiering av en webbkälla, BRF-015/018) och
`DocumentDiscoveryService`/`BrfWebsiteProvider` (dokumentcrawl, BRF-004).
Ingen ny modell, ingen parallell crawler.

### Varför gaten behövdes

`DocumentDiscoveryService` crawlar `Brf.website` OVILLKORLIGT — rimligt,
eftersom det fältet redan är manuellt inlagt/betrott. Men det fanns ingen
motsvarande spärr för en NYUPPTÄCKT `ExternalSourceCandidate` vars
identitet ännu inte är säkerställd. `shouldProceedToDocumentCrawl()` är
den rena funktion (ingen databas-/nätverksåtkomst) som stänger den luckan:
`VERY_HIGH`/`HIGH` `identityConfidence` släpper igenom, `CONFLICT` blockerar
alltid (samma princip som `computeExternalSourceIdentityConfidence`),
`MEDIUM`/`LOW` är för svagt för att automatiskt lita på som crawl-
startpunkt.

### URL-normalisering för crawler-dedup

`document-discovery/providers/normalize-url.ts` (ny, inkopplad i
`BrfWebsiteProvider`) tar bort fragment/kända spårningsparametrar/
avslutande snedstreck INNAN sid-/dokument-URL:er jämförs för dedup. Detta
är MEDVETET skilt från skyddet mot en genuint oändlig sida (t.ex. ett
kalenderarkiv vars sidor skiljer sig på ett MENINGSFULLT
query-parameter-värde) — det skyddet är och förblir det redan befintliga
hårda taket `MAX_PAGES_TOTAL`, inte normaliseringsfunktionen.

### Finkategorisering utan schemaändring

`detectFineDocumentCategory()` (`candidate-scoring.ts`) klassificerar
Energideklaration/Stämmoprotokoll/Informationsblad/Underhållsplan — fyra
kategorier `DocumentType`-enumen saknar plats för. Sparas ENDAST i
`DocumentCandidate.notes` (fri text), ALDRIG i `suggestedDocumentType` —
en `DocumentType`-migration hade krävts för ett strukturerat fält, vilket
sprinten medvetet INTE gjorde (uppdragets egen STOPP-regel: "Om
schema/migration krävs: STOPPA innan migration").

### En strukturell, inte kodad, begränsning bekräftad

Pilotens positiva kontrollfall (en BRF vars webbplats omdirigerar till en
klientrenderad JavaScript-SPA) visade att statisk HTML-crawling
strukturellt inte kan se sidans innehåll — servern levererar bara en tom
SPA-shell (JS-chunk-referenser, inga riktiga länkar). Detta är INTE en
Galeasen-specifik bugg och ingen specialkod skrevs för att kringgå det;
gaten stoppade korrekt på svag identitetsevidens
(`identityConfidence=MEDIUM`). En headless-browser-baserad JS-rendering
skulle kunna lösa detta men är en betydande ny beroende-/
arkitekturinvestering, utanför denna sprints mandat.

## BRF-020A2 — Website Rendering Coverage-klassificering

En liten, fristående, ren klassificeringsmodul
(`external-sources/website-discovery-classification.ts`) som avgör den
TEKNISKA kategorin för en redan hämtad webbsida - `STATIC_OR_SSR`/
`JS_RENDERED`/`REDIRECTED_HOSTED`/`UNREACHABLE`/`BLOCKED`/`NON_HTML`/
`UNKNOWN` - byggd för en READ-ONLY mätsprint, men generellt återanvändbar
av framtida kod som behöver samma bedömning (t.ex. en framtida
platform-provider-gate). Två MEDVETNA designval värda att känna till:

- **`hostingType`/`renderingType` är separata dimensioner från den
  primära kategorin.** En omdirigerad OCH JS-renderad sida (t.ex.
  Galeasen → `hemsida.sbc.se`) får `primaryCategory=REDIRECTED_HOSTED`
  men `renderingType=JS_RENDERED` registrerat separat - annars hade
  samma BRF kunnat dubbelräknas i en sammanfattning som summerar flera
  dimensioner samtidigt.
- **JS-rendering kräver BÅDE tunt textinnehåll OCH en igenkänd
  ramverksmarkör** (`detectJsRendering()`) - ett ensamt `<script>`-tag
  räcker ALDRIG. Tunt innehåll UTAN ramverksmarkör klassificeras
  `UNKNOWN`, aldrig en gissning på `STATIC_OR_SSR` - samma
  "hellre inget svar än ett gissat"-princip som identitetslogiken i
  `external-source-identity.ts` redan följer.

En pilotkörning mot detta lager (`website-rendering-coverage.pilot.cli.ts`)
gjorde en betydelsefull, oplanerad upptäckt: en read-only-läsning av
`hemsida.sbc.se`s publika JS-bundlar (`.js`-filer som ändå levereras till
varje besökare) avslöjade ett fullständigt publikt, oautentiserat
JSON-API (`/api/public/website/configs/{slug}` →
`/api/public/website/documents-with-folders/{clientId}`) som returnerar
precis den dokumentinformation en headless browser annars hade behövts
för att komma åt. Se DOKUMENTATION.md (2026-08-19, BRF-020A2) för
fullständiga fynd - INGEN provider byggd ännu, bara dokumenterat.

## BRF-020C — STATISTIK v1: officiell statistik som en egen huvudsektion

Ny toppnivå-modul `backend/src/statistics/` och ny frontend-sida
`/statistics`, byggd som ett eget, isolerat lager snarare än att bakas in
i Dashboard eller BRF-registret:

```
statistics/
  scb/
    scb-statistics-client.ts       # isolerad PxWebApi v2-klient (speglar BolagsverketHttpClient)
    scb-json-stat2.ts              # rena, testbara json-stat2-hjälpfunktioner (inget nätverk)
    scb-tables.ts                  # deklarativt kontrakt: mått -> SCB-tabell/dimensioner
    scb-refresh.service.ts         # orkestrering, transaktion PER metric
    scb-statistics.errors.ts       # ScbApiError (reason-baserad, som BolagsverketApiError)
  statistics.service.ts            # read-API, kombinerar scb-block + portal-block
  statistics.controller.ts
  statistics.module.ts
```

**Generisk snapshot-modell, inte SCB-specifik.** `OfficialStatisticSnapshot`
namnges och modelleras medvetet källoberoende (`source: "SCB"` är ett
fältvärde, inte en typ) så en framtida ytterligare officiell källa kan
återanvända samma tabell. Den idempotenta unika nyckeln
(`source, sourceTable, metric, geographyCode, period, breakdown`) kräver
att `breakdown` ALDRIG är nullable (`String @default("")`) - Postgres
NULL≠NULL i unika index hade annars tyst tillåtit dubbletter för mått utan
underkategori.

**SCB:s dimensionsaggregering är tabellspecifik, inte ett universellt
kontrakt.** Live-verifierat (BRF-020B/C): att utelämna en dimension helt
ur `valuecodes` får PxWebApi v2 att summera server-side över den
dimensionen - MEN detta upphör så fort NÅGON annan dimension i samma
anrop använder `*` (wildcard), och exakt vilka tabeller/dimensioner detta
gäller för visade sig inkonsekvent mellan TAB824 och TAB822. Klienten
gissar därför aldrig ett universellt mönster - `scb-tables.ts`s
`sumOverDimension`-konfiguration låter varje tabell deklarera exakt vilket
beteende som är empiriskt bekräftat, med lokal summering
(`sumJsonStat2OverDimension`) som fallback när servern inte kan lita på.

**Refresh är transaktion PER metric, inte en enda allt-eller-inget-
transaktion.** Ett avbrott i EN SCB-tabell (nätverksfel, 5xx) rapporteras
med ett fel men hindrar aldrig de andra måtten, och lämnar alltid tidigare
giltig data OFÖRÄNDRAD för den drabbade metricen (ingen radering/
nollställning vid fel) - verifierat med ett dedikerat
stale-fallback-test.

**Portaldata och officiell statistik hålls i strikt separata block**
(`scb`/`portal` i `MunicipalityStatistics`), aldrig summerade eller
presenterade som en täcknings-%, eftersom BRF-Portalen ännu saknar en
officiell BRF-population att jämföra mot (BRF-020B2: `ACCESS_REQUIRED`).
Ett lokalt DERIVED mått (andel bostadsrätt) är det enda beräknade värdet,
och är uttryckligen märkt `isDerived: true` med en `definition`-sträng -
aldrig framställt som en egen SCB-tabell.

**Frontend fick två beroendefria SVG-diagramkomponenter**
(`LineChart.tsx`/`BarChart.tsx`) istället för ett nytt chart-bibliotek -
projektet hade inget sedan tidigare (`frontend/package.json` innehöll bara
`next`/`react`/`react-dom`) och sprintens omfattning motiverade inte ett
nytt beroende. Se DOKUMENTATION.md (2026-08-19, BRF-020C) för fullständiga
detaljer, testverifiering och facit-jämförelse.

## BRF-019H — Backend-config som source of truth, kommunnormalisering vid HTTP-gränsen

Denna sprint bekräftade en verklig, konkret risk med att duplicera ett
säkerhetsbeslut på två ställen: `BrfPopulationDiscoveryService`s
produktionsallowlista (`PRODUCTION_ALLOWED_MUNICIPALITIES`) utökades i
BRF-019F till `['Partille', 'Mölndal']`, men frontend hade en egen,
oberoende kopia av samma lista (`["Partille"]`) som aldrig uppdaterades -
"Starta discovery" var därför onödigt blockerad för Mölndal i flera
sprintar, trots att backend redan tillät det.

**Etablerat mönster: frontend hårdkodar ALDRIG en backend-
säkerhets-/konfigurationsspärr.** Ett litet, read-only endpoint
(`GET /brf-discovery/config`) exponerar nu den redan icke-hemliga listan;
frontend hämtar den vid sidladdning och visar status därefter - backend
förblir den enda platsen sanningen lagras. Detta är ett generellt mönster
värt att återanvända för framtida liknande spärrar (istället för att
duplicera en lista/konstant i två kodbaser som oundvikligen glider isär).

**Etablerat mönster: fritextindata som används på FLERA ställen
normaliseras EN gång, vid HTTP-gränsen (DTO:erna).** Ett kommunnamn
(`municipality`) skrivs in fritt av en människa och används sedan för tre
olika syften - en produktionsspärrs strikta listjämförelse, lagring
(`BrfCandidate.municipality`/`BrfPopulationDiscoveryRun.scopeValue`) och
filtrering. Utan en gemensam normalisering hade "mölndal"/"Mölndal "/
"MÖLNDAL" kunnat bli tre olika lagrade värden som aldrig hittar varandra.
`normalizeMunicipalityName()` (trim + Titel Case per ord/
bindestreckssegment, å/ä/ö ALDRIG ändrade - ingen fuzzy-
stavningskorrigering som kan peka på fel kommun) tillämpas via
`@Transform` i DTO:erna (`population-discovery.dto.ts`), INTE inne i
servicen - det håller normaliseringen på EN plats (HTTP-gränsen, där
riktig användarindata faktiskt kommer in) utan att påverka
service-nivå-testernas redan kända, exakta testkommunnamn.

## BRF-019I — Persistent discovery-behörighet + kommun/ort-separation

Denna sprint upptäckte att BRF-019H:s städning inte var tillräcklig: en
produktionsspärr som lever som en hårdkodad konstant i EN fil (BRF-019B/
F/H:s `PRODUCTION_ALLOWED_MUNICIPALITIES`) kräver alltid en kodändring +
driftsättning för att utökas - även om frontend gjorts korrekt
dynamisk. Samtidigt avslöjade en manuell test ("Mölnlycke") en djupare
modellbrist: `municipality` användes genomgående som namn på fältet,
trots att värdet i praktiken kunde vara en ORT (tätort) inom en kommun,
inte kommunen själv.

**Etablerat mönster: en produktionsspärr som kräver administrerbarhet
ska vara en persistent databasmodell, inte en kodkonstant.** Ny
`DiscoveryScopeAuthorization` (`provider, scopeValue,
normalizedScopeValue, scopeType, municipalityCode, municipalityName,
productionEnabled`) med `@@unique([provider, normalizedScopeValue])`
som den äkta identiteten. `productionEnabled=false` istället för DELETE
- historik (vem godkändes när) är värdefull och bevaras. Detta mönster
bör återanvändas för framtida liknande av/på-beslut som idag är
kodkonstanter.

**Live-verifierat (inte antaget): svenskbrf.se katalogiserar genomgående
efter POSTORT, aldrig kommun.** Att läsa källans egen `<title>`/meta-
beskrivning för fyra olika sökområden (Partille, Mölndal, Mölnlycke,
Göteborg) visade att ALLA fyra sidor säger "bostadsrättsföreningar i
postort X" - `BrfPopulationScopeType.MUNICIPALITY` var alltså aldrig en
egenskap hos KÄLLAN, bara en (oftast korrekt, men inte alltid) slutsats
om vad ett givet sökområde FAKTISKT är geografiskt. Detta höll isär två
begrepp som tidigare var sammanblandade: providerns egen organisering
(postort, en implementationsdetalj i `SvenskBrfPopulationProvider`) och
vår KLASSIFICERING av sökområdet (kommun/ort/okänt, en egenskap hos
`scopeValue` självt).

**Etablerat mönster: geografisk klassificering sker ALDRIG algoritmiskt/
fuzzy - bara mot små, explicit människo-verifierade listor, med ett
ärligt UNKNOWN-fallback.** `scope-classification.ts` har medvetet inga
regler baserade på ortnamnets utseende (t.ex. inga suffix-heuristiker) -
bara exakta uppslag mot (1) den redan SCB-verifierade kommunlistan
(`SCB_MUNICIPALITIES`, återanvänd från `statistics`-modulen, BRF-020C)
och (2) en enda, källbelagd ort→kommun-relation (Mölnlycke→Härryda,
verifierat mot Härryda kommuns egen webbplats och SCB:s kommunkodlista).
Detta är MEDVETET inte en fullständig svensk geografidatabas - en
utökning kräver att en människa lägger till en ny, källbelagd rad, inte
att koden gissar mer. `BrfPopulationScopeType` utökades icke-destruktivt
(`MUNICIPALITY` fanns redan, `LOCALITY`/`UNKNOWN` nya) - en Postgres-
begränsning (en nytillagd enum-etikett kan inte användas i SAMMA
transaktion den skapades i) krävde att detta gjordes som två separata
migrationer/transaktioner, inte en.

## BRF-019I2 — Officiellt kommunregister + "källskopad refresh"-säkerhetsmönster

Denna sprint ersatte BRF-019I:s kvarstående begränsning - en liten,
manuellt kuraterad kommunlista i `scope-classification.ts` - med ett
komplett, officiellt register (`Municipality`, 290 kommuner) importerat
från SCB PxWebApi v2:s egna kodlistor (`vs_RegionKommun07EjAggr`/
`vs_RegionLän99EjAggr` - samma API `ScbStatisticsClient` redan
integrerade, BRF-020C).

**Etablerat mönster: en `active`-flagga + `source`-tagg istället för
DELETE när en extern källa "glömmer" en tidigare känd post.**
`MunicipalityRegistryService.refresh()` markerar aldrig raderar en
kommun som försvinner ur SCB:s facit - bara `active=false`, och bara om
källan gav ett rimligt fullständigt facit (en sanity-tröskel, INTE en
gissning om exakt antal). Samma princip som `DiscoveryScopeAuthorization`
(BRF-019I: `productionEnabled=false` istället för DELETE).

**Etablerat säkerhetsmönster: en refresh-tjänsts "vad försvann ur
källan"-jämförelse MÅSTE skopas till en explicit källtagg, inte skanna
ALLA befintliga rader.** Detta upptäcktes den hårda vägen under sprinten:
ett tidigt integrationstest av `refresh()` (med en fiktiv, disjunkt
testkälla) inaktiverade av misstag samtliga 290 riktiga kommuner, eftersom
jämförelsen ursprungligen läste ALLA befintliga rader oavsett var de kom
ifrån. Fixen gjorde `source` till en injicerbar konstruktorparameter
(`@Optional()`, samma testbarhetsmönster som `ScbRefreshService`s
`metricTables`/`municipalities`, BRF-020C) som skopar BÅDE jämförelsen
och skrivningarna - ett test som anger en egen källtagg (`'TEST'`) kan
därför INTE fysiskt röra produktionsdata (`'SCB'`), oavsett om
testets fiktiva koder råkar likna riktiga. **Detta mönster bör
återanvändas för varje framtida "synka-och-inaktivera-det-som-
försvann"-tjänst** - en ren `MIN_PLAUSIBLE_COUNT`-tröskel är INTE
tillräcklig i sig (den skyddar bara mot en för LITEN källa, inte mot en
källa som råkar vara stor men fel/disjunkt, t.ex. testdata).

**Kommun och sökområde (postort) är fortsatt två strikt separata
dimensioner i UI:t** (BRF-019I:s princip, nu med en riktig kommun-
dropdown) - att välja en kommun fyller ENDAST i ett redigerbart
startförslag i sökområdesfältet, aldrig en påstådd/verifierad relation
(den kommer alltid från `preview.scope`, backend). `Municipality` har
medvetet INGEN foreign key mot `DiscoveryScopeAuthorization` - importen
av registret kan därför aldrig automatiskt skapa eller aktivera en
discovery-behörighet, och en kommun kan senare knytas till flera
sökområden (t.ex. Härryda → Mölnlycke, Landvetter, Hindås) utan någon
modelländring.

## BRF-019J — Persistent & asynkron Population Preview

En Göteborg-preview visade att `preview()` (BRF-019H, oförändrad sedan
BRF-019B) inte skalade: den kördes SYNKRONT inom HTTP-requesten, tog
>17 minuter, och skrev ABSOLUT INGENTING - när klientfliken stängdes
fortsatte backend crawla, men resultatet gick förlorat. Denna sprint gör
preview till ett riktigt, persistent jobb utan att kompromissa dess
read-only-natur.

### Samma run-tabell, inte en parallell jobbmodell - entydigt skiljd via `mode`

`BrfPopulationDiscoveryRun` fick ett nytt fält, `mode`
(`DISCOVERY`/`PREVIEW`, default `DISCOVERY` - alla befintliga rader
förblir oförändrade). Motivet är detsamma som BRF-019I:s beslut att INTE
bygga en parallell authorization-modell: preview och discovery delar
exakt samma provider-anrop, samma statusmaskin (`PENDING`/`RUNNING`/
`COMPLETED`/`FAILED`, plus `CANCELLED` som ENDAST preview använder), och
samma orphan recovery (`onModuleInit()`, BRF-019C) - att duplicera detta
i en egen modell hade varit rent merarbete utan semantisk vinst. De är
ändå OBEROENDE jobbköer: `startPreview()`/`start()` filtrerar sina
egna "pågår redan"-kontroller på `mode` + `scopeValue`, så en pågående
preview för Partille aldrig blockerar en skarp Partille-körning eller
tvärtom (verifierat med test).

### Read-only är verkställt på databasnivå, inte bara i applikationskoden

`executePreview()` anropar ALDRIG `BrfCandidateService.upsertFromMatch()`
eller `BolagsverketCandidateVerificationService.verify()` - men eftersom
en framtida kodändring i teorin skulle kunna införa den bugen av misstag,
lades en databastrigger till
(`trg_brf_019j_prevent_preview_run_candidates`,
migrationen `20260820090000_brf_019j_preview_run`): varje `INSERT`/
`UPDATE` på `brf_candidate` som sätter `discovered_in_run_id` till en
`mode='PREVIEW'`-körning kastar ett fel. Detta är samma "lita inte bara
på applikationslagret för en hård invariant"-princip som redan finns i
XOR-constrainten för `PriceRecord` (CLAUDE.md §14) - fast här som en
trigger istället för en `CHECK`, eftersom regeln kräver en subquery mot
en annan tabell.

### Källkvalitet mäts deterministiskt i providern, aldrig gissas i tjänstelagret

`SvenskBrfPopulationProvider.fetchMunicipality()` returnerar nu en
`PopulationFetchQuality` - tolv räknare, samtliga härledda från konkreta
händelser under crawlen (en lyckad/misslyckad sidhämtning, en
`SafeFetchError.reason`, en `dedupeByOrgNumber()`-träff, en
`excludeHubLinks()`-uteslutning). Felkategorisering
(`classifySafeFetchError()`) är en uttömmande, ren mappning från
`SafeFetchError.reason`/`httpStatus` - EN kategori (`OTHER_HTTP_ERROR`)
fångar medvetet allt som inte har en egen dedikerad bucket
(`FORBIDDEN_URL`/`DNS_RESOLUTION_FAILED`/`TOO_LARGE`/
`WRONG_CONTENT_TYPE`/robots.txt-block), snarare än att uppfinna fler
kategorier än sprintuppdraget efterfrågade. `PopulationFetchResult`
delas av BÅDA `executePreview()` och det oförändrade `execute()`
(DISCOVERY) - men ENDAST preview persisterar räknarna på sin run-rad i
denna sprint (§DEL 22: rör inte discovery-semantiken bortom vad som
krävs).

### Kooperativ avbrytning och löpande progress via samma callback-mönster som `BulkDiscoveryRun.cancelRequestedAt`

`PopulationFetchOptions.isCancelled`/`onProgress` injiceras av
`executePreview()` och pollas av providern på naturliga brytpunkter
(mellan katalogsidor, före varje detaljsidehämtning) - samma
"kolla ett DB-fält, avbryt kooperativt"-princip som
`BulkDiscoveryService` redan etablerade (BRF-017), fast nu generaliserad
till providerns eget kontrakt istället för att vara inbakad i en enda
tjänst. `onProgress` flushar EFTER katalogfasen (en gång) och sedan var
25:e slutförda detaljsida - en medveten avvägning mellan läsbar
löpande status och att inte göra ett databasskrivning per post (en stor
kommun kan ha tusentals).

### Sample-listan är en NY, egen modell - inte en utökning av `BrfCandidate`

`BrfPopulationRunSample` (`kind: MATCH | ERROR`) persisterar det
begränsade urval `PREVIEW_DETAIL_LIMIT` (50 nya kandidater) + upp till
10 felprov/kategori som UI:t faktiskt visar - en direkt fortsättning av
BRF-019H:s `PopulationPreviewCandidate[]`, men nu persisterad istället
för efemär. Modellen kopplas ALDRIG till `BrfCandidate` eller `Brf` -
den är rent beskrivande för preview-jobbets EGET resultat, med
`onDelete: Cascade` mot sin run (en radering av en preview-run tar
automatiskt bort dess samples, ingen egen städlogik behövs).

### Live-fynd: providerns pagineringsstopp litar på att källan ger en genuint tom sida

Live-piloten mot "Mölndal" (§DEL 21) avslöjade, via de nya räknarna, att
`fetchCatalogEntries()`s stoppvillkor (`realEntries.length === 0`) inte
triggas för detta scope inom `MAX_CATALOG_PAGES` (50, BRF-019C:s
säkerhetsgräns) - katalogfasen körde alltså hela vägen till taket istället
för att självmant stanna. Detta ÄR precis den typ av dolt källproblem
BRF-019J:s källkvalitetsräknare designades för att synliggöra, men en
fix av själva pagineringslogiken ligger utanför denna sprints scope
(instrumentering, inte en omskrivning av crawl-korrekthet) - flaggat som
rekommenderat nästa steg i DOKUMENTATION.md.

## BRF-021A — Candidate → BRF Promotion

Den apply-fas BRF-019B:s "Import/apply medvetet INTE byggt" (ovan)
flaggade som ett framtida steg. `BrfCandidateService.promote()`
(`backend/src/brf-discovery/brf-candidate.service.ts`) är den enda koden
i systemet som får skapa eller länka en `Brf` från en `BrfCandidate` -
ett eget, explicit steg EFTER `approve()`, inte en konsekvens av det.

### `approve()` och `promote()` är medvetet två oberoende beslut

Ett `APPROVED`-`BrfCandidate` betyder fortfarande bara "en människa
bedömer detta som en legitim ny förening" - exakt samma betydelse som
sedan BRF-019B. `promote()` är ett separat, senare, valfritt steg som en
människa utlöser explicit (egen knapp + bekräftelsedialog i UI, egen
`POST /brf-candidates/:id/promote`-endpoint) - ingen automatisk kedja
mellan de två. Detta håller "detta ÄR en riktig förening"-bedömningen
och "skapa en riktig registerpost NU"-handlingen som två oberoende
tidpunkter, vilket speglar hur granskning i praktiken görs (många
kandidater godkänns i en granskningsomgång, promoveras i en annan).

### Preconditions omkontrolleras INUTI transaktionen, inte bara innan

`promote()` kontrollerar preconditions (status/verifieringsutfall/
org.nr/namnkonflikt) en första gång innan transaktionen öppnas (för ett
snabbt, tydligt fel utan att hålla en transaktion öppen i onödan), men
läser sedan om kandidaten och kontrollerar dubblettskyddet EN GÅNG TILL
inuti `prisma.$transaction()` - ett skydd mot att kandidaten hunnit
promoveras av ett samtidigt anrop mellan de två kontrollerna. Det finns
ingen explicit lås-mekanism utöver detta (samma, medvetet låga,
samtidighetsantagande som resten av granskningskön - en låg-frekvent,
mänskligt utlöst admin-åtgärd).

### Dubblettskydd via org.nr, inte en separat "redan finns"-flagga

Precis som `ExistingBrfMatcher` (BRF-019B) är organisationsnumret den
enda identitetsavgörande signalen: om en `Brf` med samma org.nr redan
finns länkas kandidaten till DEN (`promotionOutcome:
"ALREADY_EXISTS_LINKED"`) istället för att en ny rad skapas.
`Brf.organisationNumber @unique` är den sista DB-nivå-spärren om två
promotions ändå skulle race:a. Samma dubblettskydd gör `promote()`
idempotent: ett upprepat anrop på en redan promoverad kandidat
(`linkedBrfId` redan satt) returnerar samma resultat igen istället för
att kasta.

### Fältkälla: Bolagsverket för identitet, SvenskBRF för plats

Den nya `Brf`-radens organisationsnummer/namn/organisationsform hämtas
UTESLUTANDE från candidatens redan gjorda Bolagsverket-verifiering
(BRF-019E:s `bolagsverketName`/`bolagsverketOrganisationForm`) - aldrig
från källans egen, overifierade text. `status`/`businessDescription`
lämnas medvetet `null` (Bolagsverket-verifieringen hämtar aldrig dessa
fält). Adress/kommun/registreringsdatum kommer däremot FRÅN candidatens
SvenskBRF-observation - Bolagsverket anger ingen postadress för
organisationen (se BRF-019G:s motsvarande UI-anteckning), så den enda
tillgängliga adressuppgiften är källans egen. `BrfFieldEvidence`-rader
(NAME, ORGANISATION_FORM) kopplas till candidatens redan existerande
`verificationSourceReferenceId` - ingen ny Source/SourceReference skapas,
samma Bolagsverket-bevis återanvänds.

## BRF-021B — Styrelseextraktion från årsredovisning

Ett rent LÄSANDE tillägg (`backend/src/board-extraction/`) ovanpå tre
redan befintliga arkitekturlager - BRF-003 (Document/DocumentText/
StorageProvider), BRF-004 (DocumentCandidate/`approveAndImport()`) och
BRF-016 (`BoardMember`/`extractBoardMembers()`) - som kopplar ihop dem för
första gången: en redan importerad, textextraherad årsredovisning kan nu
generera riktiga `BoardMember`-rader, precis som schemakommentaren på
`BoardMember.documentId` (BRF-015) redan förutspådde. Ingen ny
dokumentpipeline, ingen ny extraktionsmotor.

### `DocumentText.rawText` saknar radbrytningar - varför webbcrawl-extraktorn inte kunde återanvändas oförändrad

`extractPdfText()` (`documents/pdf/pdf-text-extractor.ts`, BRF-003)
normaliserar MEDVETET bort alla radbrytningar (`\s+` → ett mellanslag) i
varje sidas text, eftersom samma text driver fulltextsökningen (`tsvector`),
där radbrytningar är irrelevanta. `board-contact-extractor.ts`s
`extractBoardMembers()` (BRF-016) förlitar sig däremot på `ContentBlock.
lines` (bevarade `<br>`/källans egna radbrytningar) för att skilja
"Namn<br>Namn" (två personer) från "Namn Namn" (troligen en gissning) -
denna signal är permanent otillgänglig för dokumenttext. Lösningen var
INTE att bygga en ny extraktor, utan att bygga en bättre TEXT-TILL-BLOCK-
ANPASSNING: `annual-report-board-extractor.ts`s `splitIntoNameRoleSegments()`
delar den platta sektionstexten vid tydliga listavgränsare (komma/
semikolon/"samt") och, om ett enskilt segment ändå innehåller flera
rollord (en sammanhängande rad utan skiljetecken), vid varje ny rollords
början - varje segment blir ett eget `ContentBlock` som matas in i den
HELT OFÖRÄNDRADE `extractBoardMembers()`. Namnsplittrings-/rollreglerna
(BRF-016 §2-4) återanvänds alltså exakt, bara indata-formen skiljer sig.

### Sektionslokalisering i två prioritetsnivåer - en specifik fras slår alltid en generisk rubrik

`locateBoardSection()` söker FÖRST efter specifika, flerordsfraser
("styrelsen har bestått av", "styrelsens sammansättning" m.fl.) över
SAMTLIGA sidor, och faller bara tillbaka till generiska enordsrubriker
("styrelsen", "förvaltningsberättelse") om ingen specifik fras hittas
alls. Detta är inte en godtycklig optimering: en generisk rubrik som
"Förvaltningsberättelse" står ofta EN eller FLERA stycken FÖRE den
faktiska styrelselistan (utrymme för resultatöversikt, väsentliga
händelser etc.), och ett textfönster som börjar där riskerar att sluta
INNAN listan ens nås. En specifik fras som "styrelsen har bestått av"
står nästan alltid OMEDELBART före namnen. Sektionstexten börjar dessutom
alltid EFTER den matchade markörfrasen (inte vid den) - annars skulle
markörens egen prosa ("Styrelsen har bestått av") hamna ihopklumpad med
det FÖRSTA namnet i samma segment och göra att `extractBoardMembers()`
inte kan hitta det (en verklig bugg som testerna fångade under utveckling).

### `reportingYear` - en ny, strikt nyckel medvetet skild från `termYear`

`BoardMember.termYear` (BRF-015, fritext, t.ex. "2024/2025") beskriver
webbkällors EGEN lösa notation av verksamhetsår och kan inte användas för
tillförlitlig deduplicering. `reportingYear` (`Int?`, BRF-021B) är istället
en strikt, filterbar årsnyckel satt ENDAST för dokumentbaserade fynd
(`documentId != null`) - hämtad från `Document.fiscalYear` (redan känt vid
import) med `extractPlausibleYears()` (candidate-scoring.ts, återanvänd)
som fallback om fiscalYear saknas. Detta extra fält är den avgörande
skillnaden mot webbcrawl-fallets dedupnyckel: `BoardExtractionService`
dedupar på `(brfId, documentId, role, namn, reportingYear)` medan
`BoardContactService.upsertBoardMember()` dedupar på `(brfId, role, namn)`
- webbcrawl beskriver bara "styrelsen just nu" (en observation uppdaterar
en befintlig rad), medan flera årsredovisningar för SAMMA person/roll
måste kunna existera som separata, historiska rader samtidigt.

### UI: dokumentbaserade fynd delas HELT från "Aktuell styrelse"

`BoardContactCard`s befintliga "Aktuell styrelse"/"Historik"-uppdelning
(BRF-016 §15) bygger på `lastObservedAt`-recency + enpersonsroll-logik -
en modell som är korrekt för webbcrawl (en förening HAR en aktuell
styrelse just nu) men FEL för ett dokument (en BRF vars enda importerade
källa är 2024 års rapport har inte nödvändigtvis en känd "aktuell"
styrelse - bara en känd styrelse FÖR 2024). Frontend delar därför
`boardMembers` i två helt oberoende grupper (`documentId` satt eller ej)
INNAN någon av de befintliga recency-beräkningarna körs - dokumentbaserade
fynd renderas i en egen, per-`reportingYear`-grupperad sektion
("Styrelse enligt årsredovisning ÅR") som aldrig blandas med eller
påverkar webbcrawl-sidans "Aktuell styrelse"-etikett.

### En pre-existing bugg i `getJson()` som UI-verifieringen avslöjade

`frontend/src/lib/api.ts`s `getJson()`/`getJsonWithApiError()` anropade
`res.json()` villkorslöst för alla lyckade (200) svar. Flera "senaste
körning"-endpoints (t.ex. `GET .../board-contact/runs/latest`) svarar med
en HELT TOM body (`Content-Length: 0`) när ingen rad finns än - detta är
Nests generella beteende för en `null`-returnerande handler, inte något
BRF-021B-specifikt. `res.json()` på en tom body kastar ett `SyntaxError`,
vilket i `BoardContactCard`s `Promise.all`-baserade laddningseffekt
osynliggjorde ALL redan hämtad `boardMembers`-data (fångades av en
omgivande catch-allt-till-tomt). Detta hade sannolikt påverkat andra
"senaste körning"-vyer (t.ex. dokumentupptäckt för en helt ny BRF) lika
länge, men gick obemärkt förbi eftersom den synliga konsekvensen (en tom
lista) var omöjlig att skilja från en genuint tom lista - fram tills denna
sprints golden-path-verifiering gav en påtaglig, felaktig "data försvinner
efter lyckad åtgärd"-symptombild. Fixat generellt i båda hjälpfunktionerna
(tom body tolkas nu som `null`) - en strikt förbättring för alla
anropare, ingen tidigare fungerande sökväg kan gå sönder av ändringen.

## BRF-021B2 — OCR-pipeline & lagringssökvägsfix

### OCR som ett rent kontraktsbevarande fallback-steg, inte en ny pipeline

`backend/src/ocr/` (`OcrService`) är MEDVETET designat för att producera
exakt samma utdata-kontrakt som den redan befintliga native
textextraktionen (`TextExtractionService`, BRF-003): samma `DocumentText`-
modell, samma terminal-status (`TEXT_EXTRACTED`) vid framgång, samma
idempotenta per-sida-upsert/städ-mönster. Skillnaden syns ENDAST i
`DocumentText.extractionMethod` (`OCR` vs `PDF_TEXT_LAYER`) och den nya
`ocrEngine`-proveniensen. Detta är en avsiktlig arkitekturprincip
(sprintuppdragets DEL 2): `board-extraction` (BRF-021B), fulltextsökningen
och varje framtida extraktionsmodul (DEL 22 - lägenhetsantal, byggår,
förvaltare, avtalsuppgifter m.fl., INTE byggda ännu) kan alla förbli
HELT ovetande om huruvida en given sidas text kom från PDF:ens eget
textlager eller från OCR - `DocumentText` är kontraktet, källan är bara
metadata. `OcrService.runOcr()` triggas ALDRIG automatiskt (DEL 14) -
bara via en explicit `POST /documents/:id/ocr` per dokument.

### Motorval: tesseract.js i-process, inte ett externt CLI-program

`tesseract.js` (WASM-portering av Tesseract) kördes helt inom Node-
processen - `OcrEngine.recognizePage()` tar emot en PNG-`Buffer` direkt
och returnerar text, utan att någonsin skriva en temporär fil till disk
eller starta en extern process. Detta var ett medvetet arkitekturval
(efter att ha kartlagt alternativ som OCRmyPDF/native Tesseract-CLI):
det gör HELA sprintuppdragets DEL 11 (säker process-exekvering, argument-
array, temp-katalogshantering, cleanup) ICKE-TILLÄMPLIG - det finns
ingen shell, inget CLI-anrop, inga temporära filer att skydda eller
städa. PDF-sidor rastreras till PNG i minnet via `pdf-rasterizer.ts`
(`pdfjs-dist`, redan en projektberoende, + `@napi-rs/canvas`) och matas
direkt in i motorn. Den svenska språkmodellen (`swe.traineddata`, en
generisk, allmän Tesseract-resurs - INTE dokumentinnehåll) hämtas
engångsvis från tesseract.js egen CDN och cachas i `.ocr-lang-cache/`
(gitignorad) - `OcrEngine.init()` skapar uttryckligen katalogen först
(`fs.mkdir(..., {recursive:true})`), eftersom tesseract.js annars tyst
misslyckas med att skriva cachefilen och laddar ner på nytt VARJE körning.

### `DocumentStatus.OCR_RUNNING` som ett enkelt DB-baserat lås

`OcrService.runOcr()` sätter `status=OCR_RUNNING` INNAN något dyrt arbete
(rastrering/OCR) startar, och ett anrop mot ett redan `OCR_RUNNING`-
dokument kastar `ConflictException` omedelbart. Detta är samma
lättviktiga "ett fält i databasen som ett lås"-mönster som redan används
för andra långkörande, fire-and-forget-processer i kodbasen (t.ex.
`BrfPopulationDiscoveryRun.status`) - ingen ny låsinfrastruktur (Redis/
distribuerat lås) infördes, eftersom OCR (liksom övrig discovery) är en
låg-frekvent, mänskligt utlöst admin-åtgärd, inte en högfrekvent
parallell arbetslast.

### Varför `DocumentStatus` bara fick EN ny status, inte fyra

Sprintuppdraget skissade `OCR_REQUIRED`/`OCR_RUNNING`/`OCR_COMPLETED`/
`OCR_FAILED` som exempel - men eftersom `DocumentStatus` redan hade
`OCR_REQUIRED` (väntande) och `EXTRACTION_FAILED` (ett extraktionsförsök
kraschade, oavsett metod), och eftersom en LYCKAD OCR medvetet ska landa
i SAMMA `TEXT_EXTRACTED` som native extraktion (se ovan - kontraktet får
inte läcka källan), var `OCR_RUNNING` det ENDA genuint nya tillståndet
som behövdes. Ett OCR-försök som inte gav NÅGON läsbar text på NÅGON sida
lämnas medvetet kvar i `OCR_REQUIRED` (omkörningsbart) snarare än att gå
till `EXTRACTION_FAILED` - det är inte ett fel, bara ett (hittills)
resultatlöst försök.

### Ett allvarligt fynd: lagringssökvägen pekade in i byggkatalogen

`LocalFilesystemStorageProvider`s ursprungliga default (`path.resolve(
__dirname, '../../storage')`, sedan BRF-003) var en tyst, allvarlig
dataförlustbugg: `__dirname` pekar på VARIFRÅN den körande koden faktiskt
laddades - för en kompilerad/watch-kompilerad NestJS-process (`nest
start`/`node dist/main`) är det `dist/src/storage/...`, vilket löser ut
till `dist/storage`. `nest-cli.json` har `deleteOutDir: true`, så VARJE
`nest build` (inklusive ett rent, sanktionerat verifieringsbygge) raderar
`dist/` - och därmed, med det gamla defaultvärdet, ALLA sparade original-
PDF:er, helt tyst (databasens `Document`-rader förblir oförändrade och
"ser korrekta ut", men pekar på en fil som inte längre finns). Detta
drabbade samtliga fyra dokument som fanns i projektet vid tidpunkten för
upptäckten. Fixat genom att låta defaultvärdet baseras på `process.cwd()`
istället - stabilt oavsett om processen kördes via ts-node direkt mot
`src/`, via `nest start --watch`, eller via `node dist/main` i
produktionsläge, eftersom npm/Nest alltid startar processen med cwd =
projektroten (`backend/`). En regressionstest verifierar explicit att
default-sökvägen aldrig innehåller ett `dist`-segment. **Lärdom för
framtida StorageProvider-implementationer** (t.ex. en kommande S3/Azure
Blob-variant, redan skissad i `StorageProvider`-abstraktionen): en lokal
default ska ALDRIG beräknas relativt `__dirname` när koden kan köras från
flera olika kompilerade/okompilerade lägen.

## BRF-021B3 — Robust styrelseextraktion från verkliga årsredovisningar

Ett rent LÄSANDE/UTÖKANDE tillägg ovanpå `annual-report-board-extractor.ts`
(BRF-021B) - ingen ny modell, ingen ny endpoint, ingen ny extraktor.
Sprintens kärnfråga var inte "kan vi hitta fler namn" utan "hur mycket
kan en deterministisk, aldrig-gissande extraktor SÄKERT hitta i verklig
svensk årsredovisningsprosa" - och därmed lika mycket ett arbete med att
FORMALISERA en gräns som att flytta den.

### Rollbevisprincipen: fyra nivåer, bara två implementerade som automatik

En central arkitekturell princip infördes för att göra extraktorns
"hellre 0 än fel"-hållning (BRF-021B) konsekvent och granskningsbar,
snarare än en samling ad hoc-regex-beslut:

1. **NIVÅ 1 - Explicit individuell roll** ("Anna Andersson, ordförande") -
   redan stödd sedan BRF-021B/BRF-016, oförändrad.
2. **NIVÅ 2 - Explicit grupproll** ("Anna och Peter som suppleanter") -
   NY i denna sprint, se `extractGroupRoleClauses()` nedan.
3. **NIVÅ 3 - Säkert styrelsemedlemskap utan funktion** ("Styrelsen består
   av Anna, Peter och Eva") - medvetet INTE implementerad som en
   automatisk regel. Anledningen är strukturell, inte bara försiktighet:
   en bar sammansättningslista utan rollord kan lika gärna innehålla en
   ordförande som tre likvärdiga ledamöter, och det finns ingen generell
   textsignal som skiljer fallen åt - Väderkvarnens egen, kraftigt
   OCR-brusiga signatursida antyder att EN av de tre otaggade huvudnamnen
   i sammansättningsmeningen faktiskt är ordförande, vilket bevisar att
   ett "default till LEDAMOT" hade kunnat ge en KONFIDENT FEL roll för en
   verklig person i en verklig, redan importerad handling. Denna nivå
   finns kvar i modellen som en dokumenterad, medveten gräns - inte som
   en TODO.
4. **NIVÅ 4 - Inferens** (t.ex. signatur eller listposition antyder roll)
   - FÖRBJUDEN, aldrig implementerad, aldrig avsedd att implementeras.

### `extractGroupRoleClauses()` - ett nytt lager FÖRE den befintliga per-segment-motorn

Den befintliga `splitIntoNameRoleSegments()` (BRF-021B) är byggd kring
antagandet "ett namn + en roll per segment" - den kan inte uttrycka
"flera namn delar en roll i en enda sats" utan att antingen missa
personerna eller felaktigt ge dem VARSIN kopia av hela satsen som
"evidens". `extractGroupRoleClauses()` körs därför som ett separat steg
FÖRE segmenteringen, mot fyra prioriterade, förankrade regexmönster (i
prioritetsordning: "med NAMN som ROLL" → "ROLL: NAMN" →
"NAMN (ROLL)" → "NAMN som ROLL" utan "med", gränsad av mening/kolon/
radbrytning). Varje kandidat-namnlista körs genom den REDAN BEFINTLIGA
`splitPersonNames()` (samma allt-eller-inget-validering BRF-016 redan
använder för webbcrawl) - ett mönster som matchar text men inte ger en
giltig namnlista producerar inget fynd, det finns ingen "gissa ett namn
till"-reträttväg.

Matchad text konsumeras via ett `occupied: Array<[number, number]>`
intervallregister (blankas ut med bevarad textlängd, inte klipps bort) -
detta är den mekanism som gör prioritetsordningen verklig: om "med
Britt-Marie Petersén och Ove Rosén som suppleanter" redan bundits av
mönster 1, kan det svagare, generella mönster 4 ("NAMN som ROLL" utan
"med") ALDRIG omtolka samma text eller ett överlappande spann - annars
hade två olika mönster kunnat producera motstridiga eller dubblerade
fynd för samma personer. Resterande, okonsumerad text matas oförändrat
in i den befintliga `splitIntoNameRoleSegments()`/`extractBoardMembers()`
för NIVÅ 1-fynd, precis som innan denna sprint.

`NAME_LIST_CHUNK` (`[A-ZÅÄÖ][^.;]{0,150}?`) tillåter MEDVETET
radbrytningar inom en namnlista (OCR-text bevarar radbrytningar, se
BRF-021B2) men behåller punkt och semikolon som hårda stopp - den
150-teckensgränsen plus `splitPersonNames()`s strikta validering är det
kvarvarande skyddet mot en alltför glupsk fångst, inte teckenklassen
själv.

### `locateBoardSections()` (plural) - global, inte per-sida, prioritering

BRF-021B2 visade att relevant information kan stå på flera ställen i
samma dokument (förvaltningsberättelsens sammansättningsmening OCH en
separat signatursida). `locateBoardSections()` skannar därför ALLA sidor
och samlar samtliga sektionsträffar, till skillnad från BRF-021B:s
`locateBoardSection()` (singular, kvar som en `@deprecated`
bakåtkompatibel wrapper som returnerar den första träffen). Den
specifik-fras-vs-generisk-rubrik-prioritering BRF-021B redan hade måste
dock göras GLOBAL över hela dokumentet, inte per sida: om sida 1 bara har
en generisk rubrik ("Förvaltningsberättelse") och sida 3 har en specifik
fras ("styrelsens sammansättning") intill den faktiska listan, ska ENDAST
sida 3 användas - annars hade den svagare träffen på sida 1 kunnat
"vinna" enbart genom att komma tidigare i sidordningen. Detta fångades
som en verklig regression av en förbefintlig test under refaktoreringen.

### Revisor-filtret flyttat till ett ovillkorligt, sista steg

DEL 7 (revisor är aldrig styrelse) implementerades tidigare implicit
(genom att inget mönster råkade matcha revisorstext). Med ett nytt,
mer generellt grupprollsmönster som explicit kan matcha "Revisorer: X, Y"
blev detta en otillräcklig garanti - filtret flyttades därför till ett
ovillkorligt sista steg (`collected.filter(m => m.role !== REVISOR)`)
som körs EFTER all extraktion, oavsett vilket mönster eller vilken
sektion som producerade träffen. En framtida, femte grupprollsmönster kan
alltså aldrig av misstag återinföra en REVISOR-läcka.

### Delad teckenklass utökad additivt, inte en Väderkvarnen-specialregel

`board-contact-extractor.ts`s `isCapitalizedWord()`/`RAW_NAME_SEGMENT_SOURCE`
(BRF-016, delad med webbcrawl-styrelsesökning) utökades från
`[a-zåäöA-ZÅÄÖ-]` till att även acceptera `éèáàü` och deras versaler -
ett verkligt namn i Väderkvarnens dokument ("Petersén") föll annars helt
utanför teckenklassen. Ändringen är strikt additiv (bredare, aldrig
snävare) och verifierades regressionsfri mot BRF-016s egna 59 tester
innan den godkändes - ett medvetet val att fixa den delade roten en gång
istället för att duplicera en Väderkvarnen-specifik namnregex i
`annual-report-board-extractor.ts`.

## BRF-021C — Offentliga kontaktvägar & aktuell styrelse

Ett HELT additivt tillägg ovanpå den redan omfattande BRF-015/016/018-
infrastrukturen (`ExternalSourceCandidate`, `BoardContactService`,
`BoardMember`/`BrfContact`). Sprintens svåraste fråga var inte teknisk
utan modellmässig: hur representerar man tre-fyra olika sorters
"kontaktuppgift" (förening/roll/person/förvaltare) utan att antingen
bygga tre parallella tabeller eller korrumpera en befintlig modells
semantik. Lösningen landade på en kategori-diskriminator, inte nya
modeller.

### `BrfContact.category` - en diskriminator istället för parallella modeller

Innan denna sprint representerade `BrfContact` implicit BARA en
förenings allmänna kontaktkanal. Sprinten krävde två till: en
ROLLBASERAD brevlåda (`ordforande@brf.se` - ingen specifik person) och
en FÖRVALTARKONTAKT (organisation + ev. kontaktperson + förvaltningstyp).
Ett övervägt alternativ var två nya modeller (`RoleContact`/
`ManagingAgentContact`) - avvisat eftersom alla tre delar EXAKT samma
grundform (e-post/telefon/URL + samma proveniens-/gransknings-/
dedupliceringsmönster som `BrfContact` redan har). Istället fick
`BrfContact` en `category`-enum (`BRF_GENERAL`/`BOARD_ROLE`/
`MANAGING_AGENT`, default `BRF_GENERAL` - alla ~6 befintliga produktions-
rader förblir giltiga utan migrering av data) plus fyra nullbara fält som
bara är relevanta för en av de tre kategorierna (`role` för BOARD_ROLE;
`managingAgentId`/`agentType`/`contactPersonName` för MANAGING_AGENT).
`managingAgentId` är en riktig FK mot den redan befintliga, normaliserade
`ManagingAgent`-modellen (HSB/SBC/Riksbyggen m.fl.) - en genuin
återanvändning, inte en gissning, eftersom en BRF:s förvaltarorganisation
redan är känd data (`Brf.managingAgentId`) när den finns.

En medveten avgränsning: `role`/`managingAgentId` är INTE ömsesidigt
uteslutande på databasnivå (ingen CHECK-constraint, samma pragmatiska
linje som övriga nullable proveniens-FK:er i schemat) - service-lagret
(`upsertContact()`/`addManualContact()`) ansvarar för att bara sätta det
fält som hör till den angivna kategorin.

### Personbunden kontakt: samlokalisering, inte närhet

DEL 8:s krav - en e-post/telefon får ENDAST kopplas till en namngiven
person "om källan själv gör kopplingen tydlig" - implementerades som en
strikt STRUKTURELL regel i den redan befintliga, delade
`board-contact-extractor.ts`: `extractCoLocatedContact()` söker
kontaktmönster i EXAKT samma `ContentBlock`-text som producerade ett
namn+roll-fynd, och ENDAST när det blocket beskriver EN person
(`names.length === 1`). En lista med flera namn i samma block (t.ex.
"Anna och Peter, styrelsen@brf.se") får ALDRIG en personkopplad kontakt -
adressen hamnar istället i den generella/rollbaserade klassificeringen.
Detta är en BLOCK-gräns, inte ett teckenavstånd eller en "samma mening"-
heuristik - samma principiella gräns som resten av extraktorn redan
använder (BRF-016 §2).

En viktig bieffekt: eftersom `annual-report-board-extractor.ts`
(BRF-021B3) redan återanvänder `extractBoardMembers()` oförändrat, fick
den denna förbättring HELT GRATIS - en årsredovisningsmening som
"Anna Andersson, ordförande, anna@brf.se" kan nu ge en personbunden
e-post även för ett dokumentbaserat fynd, utan att någon kod i
`annual-report-board-extractor.ts` behövde ändras.

### Klassificering: regelbaserad, aldrig ett tredje "gissa person"-läge

`contact-classification.ts`s `classifyEmailAddress()`/
`classifyPhoneByNearbyText()` har medvetet BARA två positiva utfall
(GENERAL, ROLE) plus UNCLASSIFIED - det finns inget PERSON-utfall i
klassificeraren. Person-koppling görs UTESLUTANDE via samlokalisering
(föregående avsnitt); en adress som "ser personlig ut" (t.ex.
`anna.andersson@brf.se`) utan att stå bredvid ett namn i samma block
klassificeras som UNCLASSIFIED och hamnar i BRF_GENERAL-bucketen - aldrig
som en gissad personkontakt. Detta höll klassificeraren och
samlokaliseringsregeln principiellt åtskilda: den ena avgör VILKEN
HINK en adress utan personkoppling hamnar i, den andra avgör OM en
personkoppling alls får göras.

### `MANAGER_PAGE` som en ovillkorlig kategorispärr, inte en gissning

DEL 12/28 krävde att en förvaltares kontaktuppgift ALDRIG presenteras som
styrelsens. Istället för att försöka DETEKTERA om en sida handlar om en
förvaltare (innehållsanalys, riskabelt) återanvänds `ExternalSourceCandidate
.kind` - redan satt av en människa vid `addManualCandidate()` (BRF-015).
När `kind=MANAGER_PAGE`: `searchCandidate()` hoppar HELT över
`extractBoardMembers()` (anropas inte ens), och varje kontaktfynd på
sidan taggas ovillkorligt `category=MANAGING_AGENT` - oavsett vad
lokaldelen/närliggande text annars skulle klassificerats som (en
"styrelsen@"-adress på en förvaltarsida blir alltså MANAGING_AGENT, inte
BOARD_ROLE). Detta är en administrativ, mänskligt satt spärr, inte en
heuristik - konsekvent med hur `kind=BRF_WEBSITE` redan styr
`reliability` (HIGH vs MEDIUM) i den befintliga koden.

### Stale-markering: en riktig bugg fångad innan produktion

DEL 16 krävde att ett fynd som inte längre återfinns vid en omcrawl
markeras `OUTDATED` (aldrig raderas). Den första implementationen
markerade en kandidat som "sökt" så snart `searchCandidate()` returnerade
utan att KASTA - men `fetchPage()` fångar redan sina egna nätverksfel och
returnerar `null` istället för att kasta (ett medvetet, äldre
designval - en enskild sidas fel ska inte stoppa hela körningen). Det
innebar att ETT tillfälligt nätverksfel (sidan nere, robots.txt-fel)
hade räknats som en LYCKAD, tom sökning och stale-markerat all tidigare
känd data för den kandidaten - en genuin dataförlustrisk, fångad av ett
eget testscenario (DEL 25 punkt 15) innan den nådde produktion. Fixat
genom att `searchCandidate()` nu returnerar en explicit
`seedFetchFailed`-flagga; `runSearch()` lägger bara kandidaten till
`successfullySearchedCandidateIds` (den mängd `markStaleRecords()`
faktiskt agerar på) när hämtningen verkligen lyckades.

### Jämförelsen mot årsredovisning är beräknad, aldrig persisterad

`compareToAnnualReport()` (DEL 18) skriver ALDRIG till databasen - den
läser `BoardMember`-raderna (historiska: `documentId != null` för ett
givet `reportingYear`; aktuella: `documentId == null`, ej `REJECTED`) och
returnerar en beräknad rapport. Namnmatchning är en exakt (trim+
lowercase) jämförelse - INGEN fuzzy-matchning infördes, i linje med hela
kodbasens "hellre inget än en gissning"-princip. Tre möjliga utfall
(SAME_PERSON_FOUND_CURRENT/NOT_FOUND_CURRENT/AMBIGUOUS) representerar
medvetet INTE en binär "kvar/har lämnat"-slutsats - `NOT_FOUND_CURRENT`
betyder uttryckligen bara "inte bland de KÄNDA aktuella källorna", vilket
UI:t (`BoardContactCard.tsx`) visar ordagrant ("vet inte om personen
lämnat") för att förhindra att en läsare drar en starkare slutsats än
datan faktiskt stödjer.

## BRF-021D — Statusmotor för BRF-arbetsflöde

Ett rent LÄSANDE tillägg - ingen ny datainsamlingspipeline, ingen
skrivning till produktionsdata. Kärnfrågan var hur man ger en
administratör EN sammanhållen bild av sex redan separata pipelines
(grunduppgifter/Bolagsverket, webbkälla, årsredovisning, styrelse,
kontakt, TV/bredband) utan att bygga en ny, dubblerad datamodell för
"status".

### En ren funktion som enda källa till sanning (DEL 17)

`backend/src/brf/brf-completeness.ts` innehåller SEX rena funktioner
(en per steg) plus en `deriveNextAction()` - ingen databasåtkomst, ingen
sido-effekt, bara `BrfCompletenessInput → BrfCompleteness`. Detta är
MEDVETET separerat från datahämtningen (`BrfCompletenessService`) av två
skäl: (1) reglerna kan enhetstestas fullständigt utan Prisma/databas (se
`brf-completeness.spec.ts`, 15 tester, < 1 sekund körtid), och (2) exakt
SAMMA regler används garanterat av `/brfs`, BRF-detaljsidan OCH Dashboard
- det finns bara EN plats where "vad räknas som klart" kan definieras
fel, inte tre.

### Sex statusvärden - `SOKT_INGA_FYND` som en generell, inte
### kontakt-specifik, distinktion

Ett tillägg till sprintuppdraget (mottaget separat, INNAN
huvuduppdraget) krävde att kontaktsteget skiljer "aldrig sökt" från
"sökt men inga fynd" - annars hade Väderkvarnen (vars kontaktsökning i
BRF-021C faktiskt kördes men gav 0 fynd, eftersom föreningen saknar
registrerad webbplats) sett identisk ut med en BRF som ALDRIG undersökts
alls. Lösningen var INTE en kontakt-specifik boolean, utan ett sjätte,
GENERELLT statusvärde (`SOKT_INGA_FYND`) tillämpat på VARJE steg som har
en verklig, loggad sökåtgärd att referera till - webbkälla
(`ExternalSourceDiscoveryRun.status=COMPLETED`) och kontakt
(`BoardContactSearchRun.status=COMPLETED`). Grunduppgifter/årsredovisning/
styrelse/TV-bredband saknar ett motsvarande "sökningsförsök"-koncept i
dagens modell och använder därför bara `SAKNAS` - ingen konstgjord
"sökt"-signal uppfanns för dem.

En andra, lika viktig regel: en `UNVERIFIED`-post vinner ALLTID över en
samtidig `VERIFIED`-post inom samma steg (`KRAVER_GRANSKNING` väljs före
`KLAR` så fort minst en ogranskad post finns) - annars hade en BRF med
t.ex. en verifierad och en ogranskad styrelsemedlem kunnat visas som
"klar" trots reellt kvarstående granskningsarbete, i strid med
sprintuppdragets DEL 3 ("använd inte KLAR om datan bara delvis finns").

### `nextAction`: en fast kedjeordning, medvetet inte en "smart" prioritering

`deriveNextAction()` väljer helt enkelt det FÖRSTA steget (i
GRUNDUPPGIFTER→WEBBKALLA→ARSREDOVISNING→STYRELSE→KONTAKT→TV_BREDBAND-
ordning) som inte är `KLAR`. Ett mer "smart" alternativ övervägdes - att
hoppa över webbkälla om årsredovisning/styrelse redan gjort verkligt
framsteg (precis vad som faktiskt hänt för Väderkvarnen, vars
årsredovisning hittades manuellt utan känd webbplats) - men avvisades:
en sådan regel hade blivit svårare att förklara, svårare att testa
uttömmande, och hade riskerat att uppfattas som en gissning om
prioritet snarare än en ren, granskningsbar regel. Den enkla,
linjära regeln accepterar den kända begränsningen (Väderkvarnen
rekommenderas "Leta efter webbplats" trots framsteg på senare steg) som
ett medvetet, dokumenterat pris för förutsägbarhet.

### Filtrering i databasen, inte i minnet (DEL 16)

`brf-completeness-filters.ts` exporterar sju Prisma `where`-objekt
(relationsvillkor - Prisma kompilerar dessa till `EXISTS`/`NOT EXISTS`-
SQL) som används IDENTISKT på två ställen: `BrfService.list()` filtrerar
`/brfs`-resultatet i databasen (skalbart oavsett hur många BRF:er
tabellen växer till), och `DashboardService` räknar samma villkor med
`prisma.brf.count({ where })` för Dashboard-panelen. Detta garanterar att
en BRF som Dashboard räknar som "saknar styrelse" alltid ÄR en av de
BRF:er `/brfs?missingBoard=true` faktiskt listar - ingen risk att de två
vyerna kommer ur synk, eftersom de bokstavligen delar samma
konstant-objekt.

Den PER-RAD statusen (de sex färgade prickarna i `/brfs`-tabellen och
det fullständiga kortet på BRF-detaljsidan) beräknas däremot av
`BrfCompletenessService.computeForBrfIds()` - men ENDAST för raderna som
faktiskt returneras (sidans `pageSize`, default 25, eller en enskild
BRF), aldrig för hela tabellen. Åtta batchade frågor (en per datakälla,
`WHERE brfId IN (...)`) oavsett om anropet gäller 1 eller 25 BRF:er -
grupperas i minnet med `Map`/`Set` (samma mönster som `board-conflict.ts`
och `dashboard.service.ts` redan använder för liknande batch-till-minne-
beräkningar). Denna tvådelade design (SQL-filter för URVAL, batchad
minnesberäkning för VISNING av det redan begränsade urvalet) är det som
gör att funktionen skalar långt förbi dagens 202 BRF:er utan att någon
kod behöver ändras.

## BRF-022A — Rekommenderad åtgärd & arbetskö

Bygger direkt ovanpå BRF-021D:s completeness-motor och löser dess
uttryckligt dokumenterade kända begränsning (se föregående sektion,
"`nextAction`: en fast kedjeordning") - men UTAN att röra completeness-
motorns egna sex statusfunktioner. Kedjan är nu:
**Completeness (BRF-021D) → RecommendedAction (BRF-022A) →
BrfWorkItem (BRF-022A) → framtida Executor (BRF-022B, ej byggd)**.
022A avslutas medvetet FÖRE sista ledet - `BrfWorkItem` kan skapas och
avbrytas, men ingenting läser en PENDING-post och faktiskt kör den.

### Egen modul, inte en utbyggnad av completeness-motorn

`brf-recommended-action.ts` är en EGEN fil, skild från
`brf-completeness.ts`, trots att den konsumerar dess `StepStatus[]`-
utdata. Skälet är samma separation-of-concerns-princip som redan gäller
mellan completeness-motorn och `BrfCompletenessService`: completeness
svarar på "vilket tillstånd är steget i", prioriteringsmotorn svarar på
en helt annan fråga - "givet ALLA sex tillstånd samtidigt, vilken EN
åtgärd är mest brådskande, och är den överhuvudtaget körbar just nu".
Att blanda ihop dem hade gjort completeness-motorns redan vältestade 15
enhetstester svårare att resonera om varje gång prioriteringsregler
ändras. En typ-only import (`import type {...} from './brf-completeness'`)
används i prioriteringsmodulen specifikt för att undvika en cirkulär
runtime-import, eftersom completeness-motorn i sin tur anropar
prioriteringsmotorns RIKTIGA funktion (`deriveRecommendedAction()`) för
att härleda sitt (nu bakåtkompatibla) `nextAction`-fält.

### Explicit prioritetsordning, inte poängsättning

`STATUS_PRIORITY` är en enkel, ordnad lista
(`KRAVER_GRANSKNING → BLOCKERAD → PAGAR → SAKNAS → SOKT_INGA_FYND → KLAR`)
som `deriveAllCandidateActions()` itererar över samtliga sex steg med,
och `deriveRecommendedAction()` väljer den första kandidaten vars status
matchar det högst rankade elementet i listan som faktiskt förekommer.
Ett scoringsystem (numeriska vikter per steg × status) övervägdes och
avvisades av samma skäl som BRF-021D avvisade ett "smart hopp" i sin
egen kedjeordning: en explicit, läsbar ordningslista är trivial att
läsa, testa uttömmande och förklara för en människa, medan ett
viktsystem introducerar dolda avvägningar som är svåra att förutsäga
för en ny statuskombination.

### `isActionStillApplicable()` — en funktion, två användningstillfällen, en framtida tredje

Samma pure-funktion valideras på TVÅ ställen i denna sprint: (1)
`WorkQueueService.resolveAction()` anropar den INNAN en `BrfWorkItem`
skapas (avvisar t.ex. `RUN_OCR` när inget dokument faktiskt har status
`OCR_REQUIRED`), och (2) `WorkQueueService.list()` anropar den vid
LÄSNING för att beräkna `isStale` på redan skapade PENDING-poster (en
post kan bli inaktuell om någon manuellt löser problemet medan posten
väntar i kön). Funktionen är MEDVETET designad för att vara
BRF-oberoende av var den anropas ifrån - den tar bara `(input, steps,
actionType)` och svarar `boolean`, ingen sido-effekt, ingen
databasåtkomst. Detta gör den redo för en TREDJE, ännu obyggd
användning: en framtida BRF-022B-exekverare MÅSTE omvalidera en
arbetspost omedelbart innan den faktiskt körs (för att undvika att köra
en åtgärd som blivit inaktuell under kötiden) - samma funktion, inget
nytt att bygga.

### Varför `isStale` inte persisteras

`BrfWorkItem` har inget `isStale`-kolumn. Att persistera den hade krävt
antingen en bakgrundsjobb som periodiskt omvaliderar alla PENDING-poster
(ny komplexitet, ny felkälla, "hur ofta?") eller en synkron omvalidering
vid VARJE skrivning till BRF:ens underliggande data (spritt över
dussintals olika services, hög risk att missa ett ställe). Att istället
beräkna `isStale` vid läsning - och ENDAST för de PENDING-poster som
faktiskt visas på den aktuella sidan av `/work-queue` (batchat via
`computeInputsForBrfIds()`, aldrig en fråga per rad) - ger samma
användarnytta (en administratör ser omedelbart om en kö-post inte
längre behövs) utan någon av dessa kostnader. Priset är att en stale
post inte visas som stale någon annanstans (t.ex. BRF-detaljsidans "I
arbetskö"-länk) förrän `/work-queue` faktiskt besöks - en medveten,
dokumenterad avvägning (se DOKUMENTATION.md, "Kända begränsningar").

### Deduplicering service-sidan, inte en databaskonstraint

Regeln "samma BRF+actionType kan inte köas två gånger medan en aktiv
PENDING/RUNNING-post finns" implementeras som en `Set`-kontroll i
`WorkQueueService.createBatch()` (en batchad fråga hämtar alla
existerande `{brfId, actionType}`-par med aktiv status, kontrolleras
mot en `Set`, som även fylls på med nyligen beslutade poster INOM
samma batch-anrop för att förhindra dubbletter inom en och samma
begäran) snarare än en `UNIQUE`/partial index-databaskonstraint. Skälet
är detsamma som BRF-020's motivering för att INTE lägga en hård
`EXCLUDE`-constraint på `AgreementService` innan verklig data bekräftat
rätt affärsnyckel (se CLAUDE.md §19): en `COMPLETED`/`FAILED`/
`CANCELLED`-post ska INTE räknas som en aktiv dubblett, vilket gör
regeln villkorad på `status` snarare än en ren kolumnkombination - något
en enkel unik-constraint inte uttrycker naturligt utan en partial index
som i sin tur låser fast en specifik statusuppsättning innan systemet
har körts skarpt.

### Inga `QUEUED`/`READY`-lägen

Sprintuppdraget bad uttryckligen om en motivering om dessa lägen ansågs
nödvändiga. De lades INTE till: `PENDING` täcker redan "väntar på att
köras" fullt ut för denna sprints scope (ingen exekvering finns), och
en distinktion mellan "väntar i kö" och "redo att köras" är endast
meningsfull när en faktisk exekverare med kapacitetsbegränsningar
existerar (t.ex. rate-limiting mot en extern källa) - vilket är exakt
BRF-022B:s problem att lösa, inte 022A:s. Att lägga till lägena nu hade
inneburit att gissa på en framtida exekverares behov istället för att
låta den sprinten själv definiera dem.

## BRF-022B — Executor för arbetskön

Löser exakt det problem föregående sektion pekade ut: `PENDING`
representerade "väntar på att köras", men INGET kunde köra det. Kedjan
är nu fullständig: **Completeness (BRF-021D) → RecommendedAction
(BRF-022A) → BrfWorkItem (BRF-022A) → Executor (BRF-022B) → befintlig
domänservice**. Executorn är MEDVETET tunn - den orkestrerar, den
innehåller ALDRIG egen domänlogik (ingen egen tolkning av vad som är en
giltig styrelsemedlem, vad som räknas som en identitetskonflikt, etc. -
allt det äger de befintliga tjänsterna fortfarande själva, oförändrat).

### En vitlista, inte ett generellt "kör vad som helst"

`EXECUTABLE_ACTION_TYPES` (`FIND_ANNUAL_REPORT`/`RUN_OCR`/
`EXTRACT_BOARD`) är en explicit, exporterad konstant - INTE en
egenskap härledd från `BrfActionType`-enumens övriga metadata. Detta är
en medveten designprincip: att lägga till en fjärde exekverbar
action-typ i en framtida sprint (BRF-022C) ska kräva en RIKTIG,
granskningsbar kodändring på en enda, uppenbar plats - inte en
konfigurationsflagga eller ett heuristiskt villkor (t.ex. "alla actions
utan `requiresHumanApproval`") som tyst skulle kunna börja omfatta fler
typer än avsett. `assertExecutable()` skiljer dessutom medvetet på TVÅ
sorters "nej": de tre granskningstyperna (`REVIEW_BOARD`/
`REVIEW_CONTACTS`/`MANUAL_REVIEW`) får ett eget, mer hjälpsamt
felmeddelande ("kräver manuell granskning" + en länk i UI till rätt
granskningsvy) eftersom de ALDRIG kommer bli maskinellt körbara (de
representerar per definition ett mänskligt beslut) - till skillnad från
de tre återstående (`FIND_WEBSITE`/`FIND_CONTACTS`/
`COMPLETE_BROADBAND`), som bara ännu inte har en adapter.

### `isActionStillApplicable()` — nu genuint återanvänd en tredje gång

BRF-022A byggde denna funktion med en uttalad tredje användning i
åtanke (DEL 23 i det sprintuppdraget): en framtida exekverare måste
omvalidera EN GÅNG TILL, precis innan den faktiskt utför en åtgärd, för
att undvika att köra ett jobb som blivit obsolet under kötiden. BRF-022B
inför INGEN egen, parallell valideringslogik - `execute()` anropar
exakt samma funktion, med färskt indata, som redan användes vid
skapande (BRF-022A) och vid `isStale`-beräkning i `/work-queue` (också
BRF-022A). Tre användningar, en definition.

### Atomisk claim: en villkorad UPDATE, inte ett applikationslås

`prisma.brfWorkItem.updateMany({ where: { id, status: 'PENDING' }, data:
{ status: 'RUNNING' } })` är HELA låsmekanismen. Postgres garanterar
under `READ COMMITTED` (standardnivån) att en `UPDATE ... WHERE` tar ett
radlås vid första matchande raden; en andra, konkurrerande transaktion
som försöker samma UPDATE blockeras tills den första committar, och när
den sedan omprövar sitt eget `WHERE status = 'PENDING'`-villkor är
statusen redan `RUNNING` - noll rader påverkas. Detta valdes istället
för ett applikationsnivå-lås (t.ex. Redis/advisory lock) eftersom det
(a) redan är precis så starkt som behövs för en enda-process, låg-volym
arbetskö, (b) kräver noll ny infrastruktur, och (c) är trivialt att
enhetstesta direkt mot en riktig databas (två parallella `updateMany`-
anrop, se `work-queue-executor.integration.spec.ts`) utan att mocka
någon låsmekanism.

### `executionChain` — sekventiell exekvering utan extern jobbkö

Max concurrency 1 (sprintuppdragets DEL 12) upprätthålls av en enda,
privat `Promise`-kedja i `WorkQueueExecutorService`: varje `start()`
lägger till `execute(id)` som ett `.then()` på kedjan istället för att
köra den direkt. Detta garanterar sekventiell körning INOM denna
process utan en extern kö (BullMQ/Redis etc.) - en medveten, uttalat
minimal lösning eftersom sprintuppdraget explicit varnade för att bygga
en "generell kör-vad-som-helst-motor" eller en avancerad schemaläggare.
Priset är att kedjan är in-memory och därmed INTE överlever en
processomstart - men det är exakt vad orphan recovery (nästa avsnitt)
finns för: en RUNNING-post från en död process kan aldrig bli
"upplåst" av en ny kedja i en ny process, så den måste istället
explicit markeras FAILED och ges en ny, medveten omstart via "Försök
igen".

### Varför orphan recovery sätter FAILED, inte PENDING

Till skillnad från `BulkDiscoveryRunItem` (BRF-017), vars övergivna
`RUNNING`-poster återställs till `PENDING` vid uppstart (säkert, eftersom
den underliggande discovery-logiken är idempotent per BRF och avsedd
att köras om automatiskt av en `/resume`), sätter `BrfWorkItem` en
övergiven `RUNNING`-post till `FAILED` med en tydlig systemorsak. Skälet
är att BRF-022A redan explicit beslutat att `FAILED` ALDRIG ska bli
`PENDING` igen (DEL 17, "Försök igen" skapar alltid en NY post) - att
göra ett undantag specifikt för orphan-fallet hade introducerat en
andra, inkonsekvent regel för exakt samma statusövergång. En admin ser
tydligt VARFÖR posten misslyckades ("Backend startades om medan jobbet
kördes.") och kan medvetet trycka "Försök igen", som då omvaliderar
åtgärden mot BRF:ens FÄRSKA data - precis det skydd DEL 4 finns för.

### Genuin progress kontra fabricerad progress

`OcrService.runOcr()` fick en enda additiv parameter (`onPageComplete`,
default no-op) - INGEN ny OCR-motor, INGEN ändring av dess befintliga
kontrakt eller anropare (`OcrController` från BRF-021B2 är oberörd).
Executorn använder callbacken för att skriva `resultData.pagesProcessed`
löpande till databasen UNDER körningen (best-effort - ett misslyckat
progress-skriv får aldrig avbryta själva OCR:en). `DocumentDiscoveryService.
runDiscovery()` och `BoardExtractionService.runForDocument()` fick
INGEN motsvarande instrumentering, eftersom sprintuppdraget själv
villkorade progress-visning till "om servicen kan rapportera detta" -
document discovery har ingen naturlig, meningsfull delfas att rapportera
(en enda `Promise.all`-liknande loop över providers), och
board-extraction är i praktiken alltid en snabb, enstaka operation.
Bägge visar istället en enkel, indeterminate "Pågår"-status - ingen
procentsats eller stegräknare hittades på för att simulera framsteg som
inte finns.

## BRF-022C — Discovery → Candidate → Human approval, RecommendedAction efter jobb

Utökar BRF-022B:s executor-vitlista med två åtgärder till (fem av nio
totalt) och fyller en lucka BRF-022B lämnade öppen: en avslutad
arbetspost sa vad som HÄNDE, men inte vad som borde hända HÄRNÄST. Den
fullständiga kedjan är nu:

**Discovery (FIND_WEBSITE/FIND_CONTACTS) → Candidate
(ExternalSourceCandidate/ExternalSourceFinding) → Human approval
(befintliga granskningsvyer) → completeness/RecommendedAction
omberäknas → användaren väljer AKTIVT nästa steg.**

Ingen automatisk kedjning mellan stegen finns eller kommer att finnas
förrän en framtida, explicit godkänd sprint bygger det.

### `runDiscovery()` VERIFIERAR, den SÖKER inte

Den viktigaste kartläggningsinsikten (DEL 1): `ExternalSourcesService.
runDiscovery()` gör INTE en webbsökning efter en BRF:s webbplats - den
kontrollerar identiteten hos en URL som REDAN finns i `Brf.website`.
Detta är en medveten, tidigare dokumenterad gräns (CLAUDE.md §2 - ingen
sökmotorintegration utan ett separat godkännande) som BRF-022C ÄRVER
snarare än löser. Konsekvensen: `FIND_WEBSITE` för en BRF utan känd
webbadress ger DETERMINISTISKT 0 fynd, varje gång. Detta är INTE ett
kantfall att särbehandla - DEL 2:s egen instruktion ("0 fynd = SUCCESS")
förutsatte exakt detta. Att bygga en riktig sökmotorintegration hade
varit ett betydligt större, separat beslut (kräver en extern leverantör,
kostnad, och ett eget godkännande) - helt utanför denna sprints scope.

### En ny precondition-gate, inte en ny valideringsmodell

`FIND_CONTACTS` fick en `blocked`-gate i `brf-recommended-action.ts`s
redan befintliga `candidateForStep()`-switch (samma mekanism som redan
användes för `EXTRACT_BOARD`s "inget extraherbart underlag ännu") -
INGEN ny, parallell valideringsmodell. Gaten läser `websiteCandidates`
(redan en del av `BrfCompletenessInput` sedan BRF-021D) och kräver minst
en `APPROVED`/`CRAWLED` post. Detta återanvänder samma tre platser
DEL 15/23 (BRF-022A) redan garanterade: skapande-tidsvalidering
(`WorkQueueService.create()`), read-time staleness (`isStale`) OCH nu
även executorns egen revalidering precis före claim (BRF-022B) - alla
tre läser exakt samma regel, ingen kan komma ur synk.

### Kategoriseparation utan att ändra `BoardContactService`

`FIND_CONTACTS`-adaptern behövde rapportera fyra separata kategorier
(styrelseperson/BRF_GENERAL/BOARD_ROLE/MANAGING_AGENT) utan att lägga
till en returstruktur i `BoardContactService.runSearch()` (som redan
returnerar aggregerade totaler, inte per-kategori). Lösningen: fånga
`new Date()` precis FÖRE anropet, och efteråt fråga `lastObservedAt >=
den tidsstämpeln` grupperat på `category` - `BoardContactService`
sätter redan `lastObservedAt` på VARJE rad den rör (ny ELLER
ombekräftad), så detta ger en exakt, korrekt "vad hände under DENNA
körning"-vy utan att röra den befintliga tjänstens kontrakt. Samma
"observera en bieffekt istället för att lägga till en returstruktur"-
princip som BRF-022B:s OCR-progress-callback, fast åt andra hållet
(läsning istället för en callback).

### Varför `nextRecommendedAction` beräknas vid LÄSNING, inte vid avslut

`WorkQueueExecutorService.execute()` skulle KUNNAT beräkna och lagra
"nästa steg" i `resultData` när posten blir `COMPLETED` - övervägt och
avvisat. En sådan ögonblicksbild hade blivit INAKTUELL så fort BRF:ens
data ändrades igen (t.ex. en människa granskar styrelsen manuellt en
timme senare) - precis det problem `isStale` (BRF-022A/B) redan löser
för PENDING-poster genom att beräkna vid läsning istället för att
lagra. `WorkQueueService.list()` återanvänder därför samma redan
batchade `computeInputsForBrfIds()`-anrop den redan gör för `isStale`,
och lägger bara till COMPLETED-posternas brfId i samma batch - en extra
kolumn ur en redan nödvändig fråga, inte en ny fråga.

### Granskningslänkar via ett litet, delat uppslag - inget nytt UI-system

DEL 12 bad uttryckligen om att KONTROLLERA om en granskningsvy redan
finns innan något nytt UI byggs. Samtliga tre relevanta vyer
(`/external-sources/review`, `/documents/candidates`,
`/board-contacts/review`) visade sig redan stödja `?brfId=`-filtrering
(byggda i BRF-004/016/018). `reviewLinkForStep()`
(`frontend/src/lib/api.ts`) är därför bara en liten, ren
uppslagsfunktion `CompletenessStep → URL` - inget nytt granskningsflöde,
ingen ny backend-endpoint. `MANUAL_REVIEW` utelämnas MEDVETET ur denna
mappning (den förekommer på flera olika steg med olika betydelse -
Bolagsverket-jämförelse, webbkälla-granskning, dokumentkandidat-
granskning - en enda länk hade blivit fel för minst två av dem) och
faller tillbaka till BRF-detaljsidan, som täcker samtliga dessa fall
adekvat.

## BRF-023A — SCB Företagsregister: en tredje, isolerad myndighetsklient

BRF-Portalen har nu TRE separata externa myndighets-/SCB-integrationer,
och de får ALDRIG blandas ihop arkitekturellt trots att två av dem
kommer från samma avsändarorganisation (SCB):

| Integration | Fil | Autentisering | Användning |
|---|---|---|---|
| `ScbStatisticsClient` | `statistics/scb/` | Ingen (öppet API, CC0) | Officiell statistik, Municipality-kodlista, statistik-snapshots (BRF-020) |
| `ScbBusinessRegistryClient` | `scb-business-registry/` | mTLS-klientcertifikat | Företags-/BRF-population (BRF-023A, inventering) |
| `BolagsverketHttpClient` | `bolagsverket/` | OAuth2 client credentials | Organisationsdata, styrelseregister (BRF-005/019E) |

Tre helt olika autentiseringsmekanismer, tre helt olika datamodeller,
tre helt olika användningsområden - att dela kod mellan dem utöver
genuint generiska byggstenar (se nästa avsnitt) hade skapat falsk
koppling mellan tjänster som kan förändras helt oberoende av varandra
(SCB kan byta Företagsregister-API utan att PxWebApi påverkas, och
tvärtom).

### Varför mTLS motiverar en helt egen klient, inte en variant av en befintlig

`ScbBusinessRegistryClient` delar EXAKT en byggsten med de andra två:
`RateLimiter` (bolagsverket/http/rate-limiter.ts), som är genuint
generisk (ett minimiintervall mellan anrop, ingen SCB-/Bolagsverket-
specifik logik). Allt annat är medvetet nyskrivet:

- **Transport**: `node:https` med en `https.Agent({pfx, passphrase})`
  - varken `ScbStatisticsClient` (ren `fetch()`, inget certifikat) eller
  `BolagsverketHttpClient` (OAuth2 Bearer-token) har någon motsvarande
  kod att återanvända. mTLS är en fundamentalt annan förtroendemodell
  (klienten bevisar sin identitet via ett certifikat, inte ett
  hemligt token som kan förnyas via ett separat anrop).
- **Felmodell**: en egen `ScbBusinessRegistryError`/
  `ScbBusinessRegistryErrorReason` med certifikat-specifika värden
  (`CERT_READ_ERROR`, `TLS_ERROR`) som varken `ScbApiError` eller
  `BolagsverketApiError` har någon anledning att känna till.
- **Konfiguration**: en egen `loadScbBusinessRegistryConfig()`, samma
  fail-safe `null`-mönster som `loadBolagsverketConfig()` (kopierat
  MEDVETET, inte delat via en gemensam abstraktion) - `null` betyder
  "certifikat/lösenord saknas" här, "OAuth-credentials saknas" där;
  att slå ihop dem hade krävt en minsta-gemensamma-nämnare-typ som
  gör ingendera tydlig.

### Certifikatet lever ALDRIG utanför klienten

`ScbBusinessRegistryConfig.certPath`/`certPassword` konsumeras
UTESLUTANDE inuti `ScbBusinessRegistryClient.getAgent()`, som läser
filen en gång till en `Buffer` och bygger en `https.Agent` - varken
sökvägen, lösenordet eller certifikatets rådata exponeras via någon
publik metod, något felmeddelande eller någon logg-rad
(`describeScbBusinessRegistryConfigStatus()` skriver uttryckligen bara
en boolesk "konfigurerat"-status). Detta är samma princip som
Bolagsverkets `client_secret` redan följer - hemligheter är
"skriv-bara" ur applikationens synvinkel efter att konfigurationen
laddats.

### `rawGet()` - en medveten liten lucka i abstraktionen, för inventeringens skull

Klienten exponerar en `rawGet(path)` som returnerar OTOLKAD text
istället för JSON-parsat innehåll - till skillnad från alla andra
metoder. Detta är INTE avsett för produktionsanrop (SCB:s riktiga
data-endpoints returnerar alltid JSON), utan uteslutande för att läsa
SCB:s egna HTML-hjälp-/exempelsidor (`/help/exampleJe`) under BRF-023A:s
inventering - `POST`-endpointernas exakta request-body-form (t.ex.
`{"Kategorier":[{"Kategori":"SätesKommun","Kod":["1882"]}]}`) fanns
INTE dokumenterad som exempel-JSON i den mottagna PDF-dokumentationen,
bara som en länk till en hjälpsida. Att kunna hämta och läsa den sidan
genom SAMMA mTLS-anslutna klient (istället för att gissa formen eller
kräva en manuell webbläsarsession) var det som gjorde DEL 9:s
count-test möjligt att genomföra verifierat, inte gissat.

### Ingen NestJS-modul ännu - medvetet

Till skillnad från `BolagsverketModule`/`statistics`-modulen är
`ScbBusinessRegistryClient` INTE registrerad i något NestJS-modul eller
i `app.module.ts`. Anledningen är enkel: ingen controller eller annan
tjänst konsumerar klienten via dependency injection ännu - BRF-023A:s
enda konsument är en fristående CLI (`cli/scb-business-registry-
inventory.cli.ts`) som instansierar klienten direkt, exakt som
`bolagsverket-pilot.cli.ts` redan gör för sin pilot. Att bygga en
modul nu, utan en verklig konsument, hade varit att gissa på hur en
framtida BRF-023B vill koppla in den - det beslutet lämnas till den
sprinten.

## BRF-023B — SCB Population Discovery: en parallell, provider-separerad pipeline

BRF-023B byggde vidare på BRF-023A:s isolerade klient med en
fullständig, live-pilotad population-discovery-pipeline för SCB
Företagsregister - `ScbBusinessRegistryModule` (nu registrerad,
nullable-config-mönster som `BolagsverketModule`), `ScbBusinessRegistryPopulationProvider`,
och en helt ny orkestreringstjänst `ScbPopulationDiscoveryService`.

### Varför en PARALLELL tjänst, inte en generalisering av `BrfPopulationDiscoveryService`

Den befintliga `BrfPopulationDiscoveryService` (BRF-019B/C/E/I/J) är
INTE provider-generisk - den hårdkodar `SvenskBrfPopulationProvider` som
konkret DI-beroende och `BrfPopulationSource.SVENSKBRF_DIRECTORY` direkt
i sin `execute()`, trots att den delade `PopulationProvider`-interfacet i
teorin tillåter fler källor. Att generalisera den befintliga, redan
liveverifierade och regressionstestade tjänsten (33+ körningar mot
Partille/Mölndal, se BRF-019F) hade varit en risk-ökande refaktorering
utan ett tydligt behov - sprintuppdragets egen stoppregel ("ingen ändring
av SvenskBRF-provider om inte gemensamt kontrakt kräver additiv
anpassning") tolkades på det striktaste sättet: **noll ändringar** av
`SvenskBrfPopulationProvider`/`BrfPopulationDiscoveryService` någonstans.

Istället skapades `ScbPopulationDiscoveryService` som en helt egen fil
som ENDAST återanvänder de redan providerneutrala, lägre lagren:

- `matchAgainstExistingBrf` (matcher) - oförändrad, källoberoende redan.
- `BrfCandidateService.findExistingForRecord`/`upsertFromMatch` -
  oförändrad; dess idempotenta upsert-logik (uppdaterar en redan
  befintlig kandidat istället för att skapa en dubblett) är EXAKT det
  som gör cross-source-dedup (SCB vs SvenskBRF, samma org.nr) säker utan
  någon ny kod - live-bekräftat i Askersund-piloten (7 SvenskBRF-
  kandidater re-observerades korrekt av en SCB-körning, noll dubbletter).
- `BolagsverketCandidateVerificationService` - oförändrad, redan
  source-agnostisk (tar ett `PopulationRecordInput`, bryr sig aldrig om
  varifrån det kom).
- `DiscoveryScopeAuthorizationService` - redan HELT provider-generisk
  sedan BRF-019I (`@@unique([provider, normalizedScopeValue])`) - noll
  ändringar krävdes för att stödja en andra provider.
- `classifyScope`/`createPopulationRecordReference` - källoberoende.

Samma `BrfPopulationDiscoveryRun`/`BrfPopulationRunSample`-tabell delas
(`source`-fältet skiljer raderna åt) - tre nya, additiva räknarfält
(`existingCandidates`, `invalidOrgNumbers`, `blockedTooLarge`) lades till
för SCB-specifika behov (alltid 0/false för SvenskBRF-rader).

### SCB-specifika avvikelser från SvenskBRF-flödet

- **Count-före-fetch är obligatoriskt** (`countMunicipality()` MÅSTE
  anropas och godkännas innan `fetchMunicipality()`) - SvenskBRF:s
  crawl-baserade provider har inget motsvarande steg, eftersom en
  webbsida inte kan svara med "hur många rader skulle detta bli" i
  förväg. SCB:s dokumenterade 2000-rader/anrop-gräns gör detta
  nödvändigt: `tooLarge` stoppar en körning INNAN något fetch-anrop görs.
- **`INVALID_ORG_NUMBER` är en egen kategori som ALDRIG skapar en
  kandidat** - striktare än SvenskBRF-flödet (som skapar en
  LOW-confidence kandidat även utan org.nr). Ett medvetet policyval för
  just SCB: en post utan ett Luhn-giltigt organisationsnummer kan varken
  Bolagsverket-verifieras eller identitetsmatchas säkert, och SCB:s
  strukturerade natur gör att avsaknad av ett giltigt org.nr är ett
  genuint kvalitetstecken värt att flagga separat snarare än att tysta
  omvandla till en lågkonfidens-rad.
- **Count/fetch-mismatch blockerar** (`COUNT_FETCH_MISMATCH`) - en
  säkerhetskontroll utan motsvarighet i SvenskBRF-flödet, eftersom
  SvenskBRF inte har ett separat count-steg att jämföra mot.
- **`SourceType.EXTERNAL_API`** (via en ny `createScbBusinessRegistrySource()`,
  samma mönster som Bolagsverkets `createBolagsverketSource`) istället
  för `SourceType.WEBSITE` (som `createPopulationRunSource()` hårdkodar
  för svenskbrf.se, oförändrad) - SCB är ett äkta, mTLS-autentiserat API,
  inte en webbsida.

### Egen frontend-sida, inte en gemensam med källväxling

`/brfs/discovery/scb` är en helt egen fil (inte en variant av
`/brfs/discovery`) - SCB:s interaktionsmodell är genuint enklare (endast
en kommun-`<select>`, inget fritext-sökområde eftersom SCB:s API kräver
en äkta kommunkod och saknar SvenskBRF:s postort-begrepp helt) och
skiljer sig i vad som visas (klassificeringsbadges istället för
crawl-kvalitetsräknare, eftersom SCB gör ett enda API-anrop utan
paginering). En liten källväljar-länk i huvudet på båda sidorna knyter
ihop dem för användaren utan att koppla koden.

### Live-verifierad DI-lärdom: unions-typade nullable providers kräver `@Inject()`

`ScbPopulationDiscoveryService`s konstruktor tar
`provider: ScbBusinessRegistryPopulationProvider | null` (samma
nullable-om-certifikat-saknas-mönster som `BolagsverketCandidateVerificationService`
redan använder för sina två beroenden). TypeScripts emitterade
`design:paramtypes`-reflektionsmetadata kan INTE representera en
unions-typ - den kollapsar till `Object`, vilket får Nest att kasta
`UnknownDependenciesException` vid en riktig `nest start` (`jest`
missar detta helt, eftersom testerna instansierar tjänsten direkt och
kringgår DI-containern). Lösningen är samma redan etablerade mönster:
ett explicit `@Inject(TokenEllerKlass)` på just den parametern. **Detta
är nu den andra bekräftade instansen av samma fallgrop i kodbasen** -
varje ny tjänst med en nullable, klass-typad DI-parameter bör
förvänta sig samma behov.

## BRF-023C — Täckningsöversikt som en ren läsmodell, aldrig en ny SCB-integration

BRF-023C lade till en administrativ populationsöversikt (`/brfs/population`,
`ScbCoverageService`/`ScbCoverageController`) ovanpå BRF-023B:s redan
verifierade SCB-pipeline. Den centrala arkitekturprincipen: **detta är en
läsmodell, inte en ny datakälla eller ett nytt SCB-integrationslager.**

### SCB officiell population ≠ antal `Brf` med `municipality`=X

Den viktigaste, genomgående regeln i denna funktion. Ett naivt
`SELECT count(*) FROM brf WHERE municipality = X` hade gett en synbart
rimlig men FAKTISKT FEL täljare - Askersund-utredningen (se
DOKUMENTATION.md, BRF-023C DEL 2) visade konkret varför: Portalen har 3
`Brf`-rader med `municipality`="Askersund", men bara 2 av deras
organisationsnummer förekommer i SCB:s faktiska, filtrerade
17-post-population för kommunkod 1882. Den tredje (Bostadsrättsföreningen
Timmerbyn 1, org.nr 7696220735) är enligt SCB en verksam, registrerad
bostadsrättsförening (Juridisk form 53) - men med säteskommun **Malung**
(kod 2023), inte Askersund. `Brf.municipality` är alltså inte
nödvändigtvis samma sak som SCB:s `SätesKommun` - de kan i sällsynta
fall (fritidsanknutna föreningar registrerade på en förvaltares/
byggherres säteskommun) genuint avvika. Täljaren i varje täckningsberäkning
bygger därför ALLTID på en organisationsnummer-intersection mot den
FAKTISKT hämtade SCB-populationen, aldrig på ett fritextfält.

### Ren läsmodell - `ScbCoverageService` gör aldrig ett SCB-anrop

Till skillnad från `ScbPopulationDiscoveryService` (som äger ALL
SCB-kommunikation) importerar `ScbCoverageService` varken
`ScbBusinessRegistryClient` eller `ScbBusinessRegistryPopulationProvider`.
Den läser UTESLUTANDE redan persisterade `BrfPopulationDiscoveryRun`/
`BrfPopulationRunSample`-rader (skrivna av `ScbPopulationDiscoveryService`s
`classifyAndPersistSamples()`) plus en enkel omvänd jämförelse mot
`Brf`/`BrfCandidate`. Detta är en medveten spegling av samma princip som
redan styr `DiscoveryScopeAuthorizationService` (läser/skriver egen
tabell, rör aldrig en extern källa direkt) - täckningssidan kan aldrig av
misstag trigga en SCB-hämtning, oavsett hur den används.

### Härledd status utan schemaändring

`COUNT_ONLY`/`ANALYZED`/`STALE`/`ERROR` lagras INGENSTANS som ett eget
fält - samtliga härleds i `ScbCoverageService.deriveStatus()` från
fält som redan fanns:

- **`COUNT_ONLY`**: `totalSourceRecords > 0 && totalBrfRecords === 0`.
  Detta är entydigt eftersom en genuint analyserad `COMPLETED`-körning
  GARANTERAT har `totalBrfRecords === totalSourceRecords` (BRF-023B:s
  count/fetch-mismatch-gate släpper aldrig igenom en `COMPLETED`-rad där
  de skiljer sig åt - en sådan körning blir `FAILED` istället).
- **`ERROR`**: den senaste körningen för scopet (oavsett status) är
  `FAILED` och nyare än den senaste `COMPLETED`-körningen - visar då
  ändå den gamla, kända datan (bättre än att dölja allt), men flaggar
  tydligt att den senaste analysen misslyckades.
- **`STALE`**: `completedAt` äldre än `SCB_COVERAGE_STALE_THRESHOLD_MS`
  (30 dagar, en dokumenterad kod-konstant - se filens egen kommentar för
  motiveringen: SCB uppdaterar Företagsregistret nattligen, en 30 dagar
  gammal analys kan ha missat verkliga förändringar).
- **`ANALYZED`**: allt annat.

`recordScbCountOnlySnapshot()` (i `ScbPopulationDiscoveryService`, INTE i
`ScbCoverageService` - den metoden gör fortfarande ett riktigt,
om än minimalt, SCB-anrop och hör därför hemma i orkestreringstjänsten)
skapar en `COMPLETED`-körning med `totalBrfRecords: 0` - exakt den signal
`deriveStatus()` läser. Exponeras INTE via någon controller (BRF-023C
DEL 24: ingen automatisk discovery nåbar från coverage-sidan) - avsett
för en engångs, motiverad, manuell körning (se Göteborg/Mölndal/Partille
i DOKUMENTATION.md).

### Global täckning: SUM/SUM, aldrig medelvärdet av procenttal

`getGlobalCoverage()` beräknar `SUM(knownTotal för ANALYZED)` /
`SUM(populationTotal för ANALYZED)` - INTE `AVG(knownCoveragePercent)`.
Skillnaden är inte kosmetisk: en liten kommun med låg täckning ska inte
väga lika tungt som en stor kommun med hög täckning. Detta är explicit
testat med ett konstruerat exempel (en 100-kommun med 90 % täckning + en
10-kommun med 10 % täckning ger `91/110 ≈ 82,7 %` med SUM/SUM, men
`50 %` med ett naivt medelvärde - testet verifierar uttryckligen att
resultatet INTE är 50).

### `getGlobalCoverage()` är INTE en fullständig nationell summa - en fälla som redan bitit två gånger (ÅTGÄRDAT i BRF-075)

**Status (BRF-075, 2026-09-02): namngivningsfällan är strukturellt stängd.**
`getGlobalCoverage()` heter numera `ScbCoverageService.getAnalyzedCoverage()`
(route `GET /scb-discovery/coverage/analyzed`, frontend-typen
`ScbAnalyzedCoverage`) - samma BETEENDE, men ett namn som inte längre kan
misstas för "Sveriges hela BRF-population". Den kanoniska nationella
summan har dessutom fått en EGEN, delad, enhetstestad funktion -
`MunicipalityDiscoverySummaryService.computeNationalPopulationTotal()` -
som nu används av BÅDA de tidigare oberoende, dupliceradeuttrycken
(`DashboardService.getSummary()` och `getOverview()`). Analysen nedan
kvarstår som bakgrund/motivering.

`getGlobalCoverage()` (SUM/SUM-principen ovan) filtrerar MEDVETET till
`status === 'ANALYZED'` - korrekt för dess eget syfte (en täcknings-%
bland kommuner som faktiskt genomgått en full analys), men FEL om
återanvänd naivt som "det nationella antalet BRF enligt SCB": endast ett
fåtal kommuner är någonsin fullt `ANALYZED`, medan `COUNT_ONLY`-kommuner
(en billig, redan hämtad räkning utan full radanalys) utgör merparten av
de 290 kommunerna. Denna distinktion har konkret orsakat en KRAFTIGT
undervärderad "nationell population"-siffra två separata gånger i två
oberoende konsumenter: BRF-072C (`/`, Översikt) och BRF-074
(`/dashboard`). Båda löste det på samma sätt - genom att i stället
summera `MunicipalityDiscoverySummaryService.list()` (samma
`populationTotal`-källa oavsett analysdjup, redan använd av
`/brfs/discovery`) snarare än `getGlobalCoverage()`.

**Regel för framtida konsumenter:** en ny sida/rapport/export som vill
visa "det totala antalet BRF i Sverige enligt SCB" (eller motsvarande
nationell/fullständig summa) ska ALDRIG anropa `getGlobalCoverage()` för
det syftet - använd `MunicipalityDiscoverySummaryService.list()` och
summera `populationTotal` själv. `getGlobalCoverage()` förblir korrekt
och oförändrad för sitt EGNA, smalare syfte (täckningsgrad bland redan
fullt analyserade kommuner) - ingen av metoderna ska tas bort eller slås
ihop utan ett eget, uttryckligt sprintbeslut.

### Naiv kandidat+BRF-summering kan ge >100 % täckning - `BrfCandidate` raderas aldrig vid promotion (ÅTGÄRDAT i BRF-075)

**Status (BRF-075, 2026-09-02): löst med en riktig, org.nr-baserad dedup
istället för att undvika problemet.** `BrfCandidateService.
getCandidateMetrics()` normaliserar BÅDA sidor (`normalizeOrgNumberDigits()`)
och matchar mot LIVE `Brf.organisationNumber` (INTE bara `linkedBrfId`) -
en kandidat räknas som `promotedOrAlreadyRegistered` om ANTINGEN
`linkedBrfId` är satt ELLER ett normaliserat org.nr matchar en live `Brf`.
Kandidater utan org.nr rapporteras separat (`candidatesWithoutSafeIdentity`),
aldrig fuzzy-matchade. Kanonisk `registeredCoveragePercent` (`Dashboard
Service.getOverview()`) inkluderar numera ALDRIG kandidater alls - endast
`registeredBrf/officialPopulation`, ALDRIG capad vid 100 (ett genuint
>100 %-utfall, t.ex. Mölndal, visas nu som en ärlig källavvikelse). Analysen
nedan kvarstår som bakgrund/motivering för varför den ENKLA (`linkedBrfId
IS NULL`) dedupen inte räckte.

`BrfCandidate.linkedBrfId` sätts när en kandidat promoveras till en
riktig `Brf` - raden själv raderas ALDRIG (historik bevaras, se §20 i
CLAUDE.md). En "känd täckning"-beräkning som naivt adderar
`Brf.count()` + `BrfCandidate.count()` (även filtrerat till
`linkedBrfId: null`) kan därför överskrida 100 % av en känd
`officialPopulation`, eftersom SCB-analysens egna dedup (org.nr-baserad)
är mer sofistikerad än ett enkelt `linkedBrfId IS NULL`-filter - vissa
"olänkade" kandidater representerar ändå en redan registrerad BRF,
identifierad via en annan matchningsväg. Upptäckt konkret i BRF-074
(`/dashboard`, kommun-skopad vy för Göteborg gav 155 % `knownCoverage`).

**Löst genom att undvika problemet, inte lösa det exakt:** `missing`
beräknas ALDRIG genom att subtrahera kandidater (`officialPopulation -
registeredBrf` bygger endast på LIVE, verifierade `Brf`-rader), och
`knownCoveragePercent` (den mjukare, kandidat-inkluderande siffran) capas
alltid vid `Math.min(100, ...)`. En framtida, exakt (icke-capad)
kandidat-medveten täckningssiffra hade krävt att replikera SCB-analysens
egna org.nr-matchningslogik mot kandidater - inte gjort, ingen känd
konsument behöver det ännu.

### Candidate promotion write-path (BRF-082) - den skarpa Candidate→Brf-skrivvägen, en verklig samtidighetsbugg, och SOURCE_CONFIRMATION_REQUIRED-fixen

BRF-081 byggde policyn och granskningslagret men MEDVETET INTE den
faktiska skrivvägen (STOPPREGEL). BRF-082 byggde och körde den skarpt.

**`candidate-promotion.service.ts` (`CandidatePromotionService`)** är
den ENDA kod som får skapa en `Brf` via Policy C-granskningslagret -
HELT SEPARAT från `PromotionReviewService.review()` (som ALDRIG skriver
`Brf`) och medvetet EN EGEN klass, INTE ihopblandad med den redan
existerande `BrfCandidateService.promote()` (BRF-021A, som gatear på det
ÄLDRE `candidateStatus===APPROVED` - ett annat, DISCOVERY-lagerbeslut,
se CLAUDE.md DEL 14). Fältallowlistan och idempotens-/dublettmönstret
återanvänds dock MEDVETET från `promote()` (samma redan genomtänkta
§8/§13-resonemang) - ingen ny, parallell proveniensmodell uppfanns.
`evaluate()` körs IDENTISKT mot antingen en read-only Prisma-klient
(`dryRun()`, 0 writes) eller en `$transaction`-klient (den skarpa
`promote()`) - via EXAKT samma delade `derivePromotionPolicyInput()`/
`classifyPromotionPolicy()` som granskningskön, så ett dry-run-resultat
ALDRIG kan divergera från vad en skarp körning faktiskt gör.

**En verklig, reproducerad samtidighetsbugg (P2002 → 25P02):** ett
första försök lät `tx.brf.create()`s DB-nivå unika-constraint-fel
propagera som ett rått, ohanterat fel när två samtidiga `promote()`-
anrop för SAMMA kandidat båda passerade `evaluate()`s existingBrf-
kontroll (klassisk TOCTOU under READ COMMITTED) innan någon hunnit
committa. Kritisk Postgres-detalj: när en transaktion väl fått ETT
misslyckat statement (P2002) blir HELA transaktionen "aborted" -
Postgres vägrar köra ÄNNU ett kommando på samma transaktion (25P02),
även i ett `catch`-block INUTI samma `tx`-callback. Lösningen krävde
därför att flytta återhämtningen till EFTER att transaktionen redan
rullats tillbaka - ett separat, nytt anrop (utanför `$transaction`) som
länkar förloraren till vinnarens `Brf`, samma `ALREADY_REGISTERED`-
utfall som en redan känd dublett. Verifierat med tre RIKTIGA samtidiga
`Promise.all()`-anrop mot samma kandidat: exakt 1 `CREATED`, 2
`ALREADY_REGISTERED`, 1 `Brf` totalt i databasen. Detta är ett konkret,
nytt exempel på samma princip som redan gäller för Postgres-transaktioner
generellt i detta projekt - se motsvarande, tidigare koncentrations-
lärdomar om atomiska claims (`SearchExecutionCacheService`,
`DocumentImportBatchRun`).

**`SOURCE_CONFIRMATION_REQUIRED`-fixen (DEL 31):** BRF-081 antog att
detta var samma FETCH_ERROR-tvetydighet som ovan (delat `verifiedAt`-
VÄRDE). En riktad inventering i BRF-082 visade att detta var FEL:
`verificationOutcome` (Bolagsverkets IDENTITETSutfall, BRF-019E) och
`verifiedAt`/`sourceStatus` (aktivitetskontrollen, BRF-078) är FAKTISKT
separata, redan lagrade fält - problemet var ENBART att
`classifyPromotionPolicy()`s prioritetsordning kontrollerade
`activityStatus` (som ALLTID blir `NOT_YET_CHECKED` för en aldrig
identitetsverifierad kandidat, eftersom `verifiedAt` aldrig sattes) FÖRE
identitetsbekräftelsen någonsin konsulterades. Fixen flyttade
`sourceConfirmationRequired`-kontrollen till direkt efter
identitetskonflikt-kontrollen (en kandidat vars identitet aldrig
bekräftats är ett MER GRUNDLÄGGANDE problem än "vi vet inte om den är
aktiv") - 0 externa anrop, 0 datamodelländring, ett rent
kodordningsbyte. `SOURCE_CONFIRMATION_REQUIRED` gick från 0 (dolt bakom
`INSUFFICIENT_EVIDENCE`) till en egen, synlig bucket: **53 kandidater**.
Metodologisk lärdom: en "detta verkar vara samma kända begränsning som
X"-slutsats från en tidigare sprint SKA verifieras konkret (en riktig
databasfråga) innan den accepteras oförändrad in i en ny sprint - de två
fenomenen LIKNADE varandra ytligt (båda gav "0/dolda träffar för en
förväntad kategori") men hade helt olika rotorsaker.

**Den skarpa piloten (20 kandidater, verklig skrivning):** kördes i två
gaterade faser (5, sedan resterande 15) med full DB-verifiering och en
idempotenskontroll MELLAN faserna - se DOKUMENTATION.md för de exakta
siffrorna. Resultat: 20/20 `CREATED`, 0 fel, 0 dubbletter, Göteborgs
täckning mot SCB-referens steg till 101,1 % (den FÖRSTA riktiga,
icke-simulerade bekräftelsen av BRF-080/081s slutsats att en
"täckning > 100 %" är ett korrekt, avsett resultat av Policy C - inte
ett tak att undvika).

### Promotion-policy (BRF-081) - Policy C (Hybrid): SCB-medlemskap är EN signal, aldrig ett absolut promotion-tak

BRF-080 bevisade definitivt att SCB:s och Bolagsverkets populationer mäter
olika saker. BRF-081 kodifierar den nödvändiga konsekvensen: en
`BrfCandidate`s promotion-lämplighet får ALDRIG reduceras till "finns
den hos SCB, ja/nej" - det är en av flera signaler, vägd tillsammans med
redan etablerade, starkare gates (identitet, geografi, aktivitet).

**`promotion-policy.ts` (`classifyPromotionPolicy()`)** är EN kanonisk,
ren klassificeringsfunktion - `AUTO_READY`/`MANUAL_REVIEW`/`BLOCKED`,
strikt prioritetsordnad (samma "varje kandidat exakt en gång"-princip som
`classifyDivergenceBucket()`/`classifyScbMembership()`). Ordningen är
MEDVETET vald: redan avgörande, starka negativa signaler (redan
registrerad, ogiltigt org.nr, identitetskonflikt, Bolagsverket INACTIVE/
fel juridisk form/annan kommun) blockerar FÖRE SCB-signalen någonsin
konsulteras - SCB avgör ENDAST bland kandidater som redan klarat alla
andra, starkare kontroller. `MANUAL_REVIEW` delas i sin tur in i
`HIGH_CONFIDENCE_MANUAL` (SCB har en EXPLICIT exkluderingsorsak,
Företagsstatus/Registreringsstatus) och `STANDARD_MANUAL` (SCB saknar
data helt - en svagare, men INTE diskvalificerande, signal).

**`promotion-policy-signals.ts` (`derivePromotionPolicyInput()`)** är den
ENDA platsen som mappar rå `BrfCandidate`/`ScbPopulationDiscrepancyCheck`-
data till policy-indata - återanvänd av BÅDE `PromotionReviewService`
(backend-kön) och `promotion-policy-report.pilot.cli.ts` (rapporten), så
de aldrig kan tysta driva isär (BRF-072A-principen). Denna modul
dokumenterar en verklig, nu bekräftad datamodellsbegränsning:
`BrfCandidate.verifiedAt`/`sourceStatus` används BÅDE för Bolagsverkets
identitetsverifiering (BRF-019E) OCH aktivitetskontrollen (BRF-078) -
samma fält, två olika ursprungliga syften. Konsekvens: ett tidigare
`FETCH_ERROR` (som medvetet inte skriver något) är INTE urskiljbart från
"aldrig kontrollerad" utan en ny Bolagsverket-kontroll. Båda mappas
konservativt till `NOT_YET_CHECKED` → `INSUFFICIENT_EVIDENCE` (BLOCKED)
- ALDRIG implicit ACTIVE. **Status (BRF-082, 2026-09-03): en NÄRLIGGANDE
men FAKTISKT SEPARAT problem - `SOURCE_CONFIRMATION_REQUIRED` gav
ursprungligen 0 träffar, men detta VISADE SIG vara en ren
prioritetsordnings-bugg, inte samma FETCH_ERROR-tvetydighet som ovan. Se
BRF-082-sektionen nedan för lösningen.**

**Granskningslagret är EXPLICIT SEPARAT från discovery-granskning**
(CLAUDE.md DEL 14, samma mönster som BoardMember/ExternalSourceCandidate
`appliedAt`, BRF-049/069): `BrfCandidate` fick fyra NYA fält
(`promotionReviewDecision`/`-ReviewedAt`/`-ReviewedById`/`-ReviewReason`)
- medvetet ALDRIG samma fält som den redan existerande
`reviewedAt`/`reviewedById`/`rejectionReason` (discovery-godkännande,
BRF-019B). En kandidat med `candidateStatus=APPROVED` är INTE automatiskt
"godkänd för promotion" - de förblir två oberoende booleska tillstånd.
`promotionPolicyResult` PERSISTERAS ALDRIG (samma "spara rått, härled i
kod"-princip som `activity-classification.ts`, BRF-078) - beräknas alltid
på nytt vid varje läsning, så en framtida ändring av policyn aldrig kan
lämna en stale, missvisande klassificering liggande i databasen.

**Status (BRF-084, 2026-09-03): NOT_BRF är nu en egen, explicit, TERMINAL
signal - aldrig längre en indirekt konsekvens av en negations-boolean.**
`sourceConfirmationRequired`s ursprungliga härledning (`verificationOutcome
!== 'VERIFIED_BRF'`) var en NEGATIONS-boolean som implicit antog att "allt
som inte är det förväntade positiva utfallet betyder samma sak" - felaktigt,
eftersom `NOT_BRF` (ett REDAN, DEFINITIVT avgjort NEGATIVT Bolagsverket-svar)
semantiskt är raka motsatsen till "kräver ytterligare bekräftelse". Fixen
införde en egen, explicit `verifiedNotBrf`-signal (kontrollerad FÖRE
`sourceConfirmationRequired`, med en ny, dedikerad blockerad orsak `NOT_BRF`
- medvetet INTE återanvänd `WRONG_LEGAL_FORM`, trots att `legalForm`-fältet
OFTA råkar peka åt samma håll för dessa kandidater: den korrelationen är
INCIDENTELL (`bolagsverketOrganisationForm` råkar vara ifyllt när
`verificationOutcome` är satt via den etablerade skrivvägen) - INTE en
garanterad, robust regel, och en klassificerare ska aldrig luta sig mot en
sådan indirekt, oförsäkrad korrelation när den underliggande, AUTENTISKA
signalen (`verificationOutcome` självt) är direkt tillgänglig. Ny, härledd
(inget nytt DB-fält) TERMINAL/ACTIONABLE-semantik infördes samtidigt:
`TERMINAL_BLOCKED_REASONS` (redan definitivt avgjort, ny verifiering hjälper
inte) vs `ACTIONABLE_BLOCKED_REASONS` (kan potentiellt lösas med mer/ny
verifiering) - en generell distinktion framtida UI/rapporter kan återanvända
istället för att uppfinna en egen, parallell klassificering.

### Legacy-BRF officiell datauppdatering (BRF-084A) - provenance-baserad populationsidentifiering + pilot-före-full-apply på `Brf`-nivå

Samma "dry-run → pilot → full apply"-disciplin som candidate-promotion-piloterna (BRF-082/083), men på REDAN BEFINTLIGA `Brf`-rader istället för nya. Legacy-populationen (199 BRF:er) identifieras UTESLUTANDE via proveniens (`Brf.sourceReferenceId -> SourceReference -> Source.type='EXCEL_IMPORT'`) - aldrig en `createdAt`-approximation, som hade riskerat att träffa BRF:er skapade av andra skäl vid samma tidpunkt. Fältuppdateringen återanvänder `BrfFieldEvidence` (redan etablerad modell) - `Brf.sourceReferenceId` självt (den ursprungliga import-proveniensen) rörs ALDRIG, endast de enskilda fältvärdena och en NY, separat evidensrad per ändrat fält. En namnkonflikt-kontroll (återanvänder `compareCandidateNames()`, samma funktion som BRF-019E/BRF-083 SPÅR B) routar en kandidat vars lagrade namn INTE matchar Bolagsverkets till mänsklig granskning istället för en blind auto-uppdatering - detta fångade konkret 4 av 199 legacy-BRF:er ("Riksbyggen Brf Göteborgshus N"-interna nummer som visade sig inte alls motsvara Bolagsverkets registrerade namn).

**Strukturell lärdom (se CLAUDE.md för den permanenta regeln):** `.pilot.cli.ts`-filer i denna kodbas har ALLA ett ovillkorligt `main().catch(...)`-anrop sist i filen. Att exportera testbar logik direkt från en sådan fil är farligt - ett testfil-import av de exporterade funktionerna triggar HELA filens körning (inklusive riktiga externa API-anrop) som en sidoeffekt av modulladdning. `legacy-official-data-refresh-logic.ts` (ren logik, inget entrypoint) + `pilot/legacy-official-data-refresh.pilot.cli.ts` (tunn wrapper) är det korrigerade mönstret - gäller framåt för varje ny pilot-CLI som vill exponera testbar logik.

### Kanonisk Brf-aktivitetsklassificering (BRF-085) - `classifyBrfActivity()`, och varför `BrfCandidate.sourceStatus` MEDVETET uteslöts som källa

En kanonisk, ren klassificerare (`brf/brf-activity-classification.ts`) - `VERIFIED_ACTIVE`/`VERIFIED_INACTIVE`/`UNKNOWN` för en REDAN LAGRAD `Brf`-rad. Skiljer sig medvetet från `promotion-policy-signals.ts`s `deriveActivityStatus()` (som opererar på en `BrfCandidate` FÖRE promotion) genom att ENDAST använda `BolagsverketOrganisation`-snapshoten (BRF-005-eran, en explicit per-Brf-hämtning, 200 av 2120 Brf) som evidenskälla.

**Kritiskt fynd som formade designen:** ett första försök återanvände SAMMA `sourceStatus`/`verifiedAt`-konvention som redan användes av Policy C:s promotion-gate (`null`=aktiv, satt sträng=avregistreringstext). Detta gav en uppenbart orimlig siffra (694 av 2120 Brf, 32,7 %, klassade INACTIVE). Root cause: `BrfCandidate.sourceStatus` skrivs av TVÅ OBEROENDE processer med MOTSATT konvention - `applyActivityVerification()` (BRF-078, Bolagsverket: `null`=aktiv) OCH `scb-business-registry-population.provider.ts` (SCB-katalogupptäckt: skriver SCB:s `Företagsstatus`-fält VERBATIM, där en AKTIV förenings status literalt är strängen **"Är verksam"** - en POSITIV markör, felaktigt tolkad som en avregistreringsorsak av Bolagsverket-konventionen). 693 av de 694 var exakt detta fall. INGET fält registrerar vilken av de två processerna som senast skrev `sourceStatus`, så en `Brf` länkad till en SCB-sourcad, aldrig aktivitetsverifierad kandidat kan INTE tillförlitligt särskiljas från en genuint Bolagsverket-bekräftad aktiv/inaktiv kandidat utan att inspektera `source`-fältet (SVENSKBRF-sourcade kandidater rör aldrig SCB-skrivvägen och är därför opåverkade, se BRF-085 SPÅR B).

**Konsekvens - varför detta INTE var en felaktig-promotion-bugg:** Policy C:s befintliga tolkning (satt sträng → INACTIVE → BLOCKED) är den SÄKRA felriktningen - en missvisande "Är verksam"-sträng kan ha orsakat att fullt legitima kandidater FELAKTIGT BLOCKERATS (falskt negativ), ALDRIG att en verkligt inaktiv förening felaktigt PROMOVERATS (falskt positiv). Ingen retroaktiv granskning av redan BLOCKED-kandidater gjordes denna sprint - flaggat som ett eget, framtida sprintuppslag. Se DOKUMENTATION.md/BRF-085 för den fullständiga siffranalysen.

### Document-provenance-audit (BRF-090) och dess härdning (BRF-091) - `Document.sourceId` gick från 0 % till 93,4 % populerad, och `Source.discoveryPageUrl` löste den enda genuina MODEL_GAP:en

En fullständig, read-only audit av samtliga 682 `Document` (`provenance-audit-report.pilot.cli.ts`, BRF-090) fann att `Document.sourceId` (den i schemat designade vägen till `Source.url`/`type`/`capturedAt`) var 0 % populerad, trots att den enda existerande skrivkoden korrekt sätter den. Se CLAUDE.md ("Permanent faktanotering — `Document.sourceId` är 0 % populerad...") för den fulla utredningen och varför rotorsaken klassificerades UNKNOWN (inte gissad) snarare än en bekräftad LEGACY_DATA_GAP.

**Canonical-modellen (BRF-090 DEL D4 rekommenderad, BRF-091 GENOMFÖRD):** `Document.sourceId`→`Source`/`SourceReference` återanvändes helt oförändrat, inget nytt parallellt system.
1. `Document.sourceId` backfillades för 637/682 befintliga dokument (93,4 %) från redan lagrad `DocumentCandidate`-data (`url`/`discoveryMethod`/`discoveredAt`) - deterministiskt, 0 externa anrop, via en delad, EXAKT-match-ENDA klassificeringsfunktion (`document-provenance-resolver.ts`s `classifyProvenanceField()` - EXACT_MATCH kräver att SAMTLIGA kandidatrader för dokumentet är exakt överens, annars AMBIGUOUS, aldrig en gissning). 45 dokument (6,6 %) har genuint oense källkandidat-URL:er (samma BRF-064-mönster: en crawler har hittat samma dokument två gånger med olika URL-text) och kvarstår medvetet `sourceId=NULL`.
2. EN ny, liten, nullable kolumn `Source.discoveryPageUrl` lades till (migration `20260915090000_brf_091_source_discovery_page_url`) - separerar nu permanent "vilken sida upptäcktes dokumentet på" från "vilken URL ÄR dokumentet" (`Source.url`), placerad på `Source` (inte en ny entitet, inte direkt på `Document`) eftersom varje `Source`-rad redan skapas 1:1 per importhändelse i befintlig kod. 576 av de 637 backfillade dokumenten (84,5 % av totalen) fick även denna satt.
3. Importkoden (`DocumentsService.createDocumentFromBuffer()`, `DocumentDiscoveryService.approveAndImport()`) skriver nu `discoveryPageUrl` direkt vid skapande - alla framtida dokument får canonical proveniens utan att någonsin behöva backfillas.
4. Ny, delad resolver `resolveDocumentProvenance()` (CANONICAL → LEGACY_FALLBACK → UNKNOWN, samma EXACT_MATCH-regel som backfillen för fallback-grenen) - byggd och testad (8 enhetstester) men ÄNNU INTE kopplad till någon controller/DTO (kräver BRF-092).

BoardMember/BrfContact-provenance var och förblir i det närmaste komplett (100 %/99,3 % med en exakt resolvbar källa - antingen en webb-URL eller ett exakt dokument+sida via `documentId`+`sourceReference.pageNumber`) - oförändrat av BRF-091, bekräftat via regressionskontroll.

### BRF-091 — En helt otidsavgränsad `source.deleteMany` i ETT integrationstest kunde radera en godtycklig, parallell sprints arbete i den delade dev-databasen

BRF-091s egen backfill (637 nya `Source`-rader) föll offer för en redan existerande, av BRF-091 oavsiktligt EXPONERAD (inte orsakad) dataintegritetsbugg i ett helt orelaterat integrationstest - ett konkret, empiriskt exempel på varför CLAUDE.md:s redan etablerade regel om tidsavgränsad, ID-/typscopad teststädning (BRF-062A/BRF-068) måste tillämpas EXHAUSTIVT, inte bara på de mest uppenbara call sites.

**Mekanismen:** `brf-bolagsverket-compare.service.integration.spec.ts`s `afterAll` körde `prisma.source.deleteMany({ where: { references: { none: {} } } } })` - "radera varje `Source`-rad utan en kopplad `SourceReference`" - HELT UTAN typ- eller tidsavgränsning, till skillnad från tre andra, liknande men delvis skyddade filer (`agreement`/`tv-broadband-extraction`/`brf-bolagsverket-apply`, samtliga med minst en `createdAt: { gte: testRunStartedAt }`-spärr). Eftersom BRF-091s backfill-design MEDVETET aldrig skapar en `SourceReference` för sina nya `type='WEBSITE'`-rader (de länkas via `Document.sourceId`, inte via en evidenskedja), matchade samtliga 637 nya rader denna beskrivning perfekt - och raderades vid nästa fulla testkörning, oavsett hur gamla de var eller vilken sprint som skapat dem. Anropet var dessutom insvept i `.catch(() => undefined)` ("best-effort städning") - vilket INTE bara tystade fel, utan garanterade att en FRAMGÅNGSRIK, katastrofal massradering aldrig skulle synas som ett testfel.

**Varför den var osynlig för statisk granskning i två separata försök:** koden var formaterad som `prisma.source\n  .deleteMany({ where: { references: { none: {} } } } })` - `.deleteMany` på en EGEN rad efter en radbrytning (troligen från en tidigare `eslint --fix`-körning som lade till `.catch()`-kedjan). Ett enradigt `grep 'source\.deleteMany'` missar detta mönster helt. Roten hittades istället genom systematisk, EMPIRISK bisektion: en syntetisk, föräldralös `Source`-rad planterades, samtliga 207 testfiler kördes, och filmängden halverades upprepade gånger (207→106→51→26→13→7→1) tills en enda, isolerad fil reproducerade raderingen - fem iterationer, inte en kodläsningsgissning. Detta är samma princip som BRF-064s "isolerad reproduktion innan en fix deklareras klar", nu tillämpad på att HITTA en bugg, inte bara verifiera en fix.

**Fixen:** `type`-avgränsning lades till på samtliga fyra filers `source.deleteMany` (matchande vad respektive test FAKTISKT skapar, samma typ deras egen `SourceReference`-städning redan filtrerade på) - INTE en ändring av `references`/`createdAt`-logiken i övrigt. Verifierad EMPIRISKT (inte bara genom kodgranskning): en syntetisk `type='WEBSITE'`-rad överlevde en verklig, full 207-svit-körning efter fixen, medan en syntetisk `type='EXTERNAL_API'`-rad (den typ testet FAKTISKT ska städa) korrekt fortsatte raderas.

**Generaliserbar lärdom:** en `deleteMany`-städning som uttrycker sin avgränsning via ETT relationsvillkor (`references: { none: {} } }`, "orphaned") och ETT tidsvillkor (`createdAt: { gte: X }`) är INTE tillräckligt skyddad om endera villkoret saknas eller är svagare än vad som krävs för att unikt identifiera "rader DETTA test skapade" - ett "orphaned"-villkor ensamt beskriver en EGENSKAP hos raden, inte ÄGARSKAP. Den enda vattentäta avgränsningen är antingen en explicit ID-lista (`id: { in: createdIds } }`, det säkraste, redan dominerande mönstret i denna kodbas) eller, när en ID-lista inte är praktisk, en KOMBINATION av flera oberoende, specifika villkor (typ + tid + en unik textmarkör) - aldrig ett enda, brett "ser föräldralös ut"-villkor för sig. Se ny permanent regel i CLAUDE.md.

### BRF-092 — proveniens-täckning via HELA resolvern är INTE samma tal som canonical-täckning, och varför en delad testfixtur-BRF över flera `it()`-block är en dold risk även UTAN en `deleteMany`-bugg

**Täckningsdistinktionen:** när `resolveDocumentProvenance()` (BRF-091) för första gången kopplades in i en LIVE, aggregerad metrik (`DashboardService.getOverview()`s nya `documentProvenance`-sektion) visade produktionsdata `directUrlCoveragePercent`/`discoveryUrlCoveragePercent` på 93,4 %/84,5 % - LÄGRE än BRF-090s ursprungliga, read-only-auditade "100 % direkt URL, 91,1 % discovery-URL". Detta är INTE en regression. BRF-090s siffror mätte en LÖSARE fråga ("finns MINST EN `DocumentCandidate` med ett url-värde för detta dokument?"). BRF-091s resolver (och därmed BRF-092s dashboard-metrik, som medvetet ÅTERANVÄNDER samma resolver, aldrig en egen beräkning) svarar på en STRIKTARE, ambiguity-säker fråga ("är SAMTLIGA kandidater för detta dokument exakt överens om url-värdet?") - för de 45 dokument där kandidaterna genuint är oense (samma BRF-064-mönster: en crawler har hittat samma rapport två gånger med olika länktext) ger den strikta frågan `UNKNOWN`/inget värde, där den lösa frågan skulle ha sagt "ja, något finns". De två siffrorna mäter alltså med avsikt olika saker - se `canonicalSourceCoveragePercent` (ett TREDJE, ännu smalare mått: endast BRF-091s nya `Document.sourceId`-väg, utan LEGACY_FALLBACK alls) för hur dessa tre nu hålls medvetet åtskilda i samma UI-sektion istället för att slås ihop till en enda, missvisande siffra. Generell lärdom: när en tidigare, GROVARE mätning (en existens-kontroll, en "syns det NÅGONSTANS"-fråga) ersätts av en senare, STRIKTARE (en resolver med en uttrycklig, dokumenterad prioritetsordning), FÖRVÄNTA en lägre siffra som en KORREKT konsekvens av högre kvalitetskrav - undersök inte det som en bugg utan att först jämföra de två frågornas exakta definitioner.

**Den dolda risken med en delad testfixtur-BRF (upptäckt under samma sprint, oberoende av ovanstående):** `documents.integration.spec.ts` har en fil-nivå `testBrfId`-fixtur som FLERA `it()`-block historiskt delat. Ett nytt BRF-092-test som lade till ETT extra dokument i denna delade BRF fick, helt utan någon `deleteMany`/städningsbugg inblandad, ett HELT ANNAT, sedan tidigare grönt test ("är idempotent vid omkörning av textextraktion") att plötsligt misslyckas - det testet läste `documents[0]` från en `prisma.document.findMany({ where: { brfId: testBrfId } })` UTAN `orderBy`, och antog implicit (aldrig uttryckt i en kommentar innan detta hittades) att den alltid är just DET testets egna, ursprungliga fixturdokument. Prismas/Postgres retur-ordning utan explicit `orderBy` är inte en kodkontraktsgaranti - den kan skifta så fort fler rader läggs till i samma tabell/nyckel, vilket den här gången hände inom SAMMA testfil. Fixat genom att isolera de nya testerna i sina EGNA, dedikerade BRF-fixturer (samma `scopedBrf`-mönster ett angränsande test i samma fil redan använde för ett annat syfte). **Generell regel: en `findMany()` vars resultatordning en efterföljande rad i koden litar på (`[0]`, `.slice(0, N)`, "det första") MÅSTE antingen ha en explicit `orderBy` som uttrycker det avsedda kontraktet, ELLER filtrera till en identifierare som garanterat pekar på EN specifik, känd rad (t.ex. `document.id`, inte `brfId`) - att dela en fixtur mellan flera oberoende `it()`-block är annars en tyst, ordningsberoende risk även när ingen av dem själva gör något fel.**

### BRF-093 — en pseudo-URL som `Source.url` kräver en explicit protokollkontroll innan den visas som en klickbar länk

**Fyndet:** `Source.url` är ETT fält, men fylls i praktiken av FLERA, oberoende skrivvägar med olika semantik. En webbcrawl (`createWebCrawlSource()`) skriver alltid en riktig `https://...`-adress dit. En SCB-kontaktimport (`ScbContactImportService`, BRF-023D) skriver dit en INTERN cache-nyckel formaterad som en URI, `scb://je/hamtaforetag?OrgNr=1234567890` - giltig syntax för `new URL(...)`, men INGET en webbläsare kan navigera till. Innan BRF-093 fanns ingen central, delad kontroll av detta - `BoardContactCard.tsx`s äldre kod länkade `source.url` i vissa grenar direkt, och undgick att faktiskt trigga buggen för SCB-fallet av en ren tillfällighet (en annan, orelaterad textmatchning råkade filtrera bort just den kombinationen innan url-länken nåddes) - inte av en medveten, generell säkerhetskontroll.

**Lösningen:** `isBrowsableUrl()` (`board-contact-provenance.ts`) - kräver att `new URL(value).protocol` är `http:` eller `https:` innan ett `Source.url`-värde någonsin returneras som `sourceUrl` från API:t. Detta är INTE samma sak som "är det en syntaktiskt giltig URL" (vilket `scb://...` redan klarar) - det är en explicit ALLOWLIST över protokoll en webbläsare faktiskt kan öppna säkert. Tillämpas konsekvent på ALLA url-liknande fält som lämnar resolvern (`sourceUrl`, samt `directDocumentUrl`/`discoveryPageUrl` som redan fick motsvarande skydd i BRF-092 via samma princip, fast där aldrig konkret utlöst av en verklig pseudo-URL i produktionsdata).

**Generell regel:** ett fält som HETER `url` (eller liknande) och som kan skrivas av FLERA oberoende integrationer garanterar INTE att varje värde är en riktig, navigerbar webbadress - särskilt inte när en av skrivarna (som SCB-importen) medvetet återanvänder fältet som en intern identifierare/cache-nyckel för att undvika en egen, parallell kolumn. Innan ETT sådant fält någonsin renderas som en klickbar `<a href>` i UI eller returneras som "detta är en klickbar länk" från ett API, MÅSTE en explicit protokoll-/schemakontroll ske vid den punkt där värdet LÄMNAR den betrodda backend-koden - aldrig antas vara säker bara för att fältet innehåller en syntaktiskt giltig URL. Se CLAUDE.md för motsvarande permanenta regel.

### BRF-093 — dokumentbaserad `BoardMember`/`BrfContact`-proveniens är ALLTID `EXACT_SOURCE`, oavsett om den underliggande dokumentfilens EGEN url råkar vara klickbar just nu

En första designiteration lät `EXACT_SOURCE`/`SOURCE_ONLY` för ett dokumentbaserat fynd bero på om det LÄNKADE dokumentets egen `resolveDocumentProvenance()`-täckning råkade ge en klickbar `directDocumentUrl` (BRF-091s redan kända, 45-dokuments AMBIGUOUS-lucka). Vid närmare läsning av sprintuppdragets DEL 4-definition ("Vi vet exakt webbsida ELLER DOKUMENT som uppgiften hämtades från") omprövades detta: ett dokumentbaserat fynd har ALLTID `documentId` som en exakt, entydig FK till EN specifik, existerande `Document`-rad, PLUS `SourceReference.pageNumber`/`excerpt` som pekar ut EXAKT var i det dokumentet uppgiften observerades - detta ÄR redan "exakt", oavsett om dokumentfilen SEPARAT också råkar ha en klickbar extern url. Den externa länken (`sourceUrl`) är alltså en BONUS-egenskap hos en redan `EXACT_SOURCE`-klassificerad post, inte en förutsättning för klassificeringen. Detta höll koden konsekvent med hur UI:t redan (sedan innan denna sprint) visar "Källa: Årsredovisning ÅR · sida X" oavsett länk-tillgänglighet - designen ändrades för att MATCHA den etablerade UI-avsikten, inte tvärtom.

### BRF-094 — ett rent, återanvändbart READ-ONLY audit-skript som mönster (pure logic + tunn CLI)

Tidigare `.pilot.cli.ts`-diagnostikskript i denna kodbas (t.ex. `digital-original-analysis.pilot.cli.ts`, BRF-090) har normalt varit engångskörningar - skriv, kör, läs konsolutskriften, arkivera resultatet i DOKUMENTATION.md, glöm skriptet. BRF-094 är den FÖRSTA sprinten som medvetet bygger ett STÖRRE (30 analysdelar), permanent, ÅTERANVÄNDBART audit-verktyg för en fråga (årsredovisningstäckning/acquisition-strategi) som förväntas ställas igen i framtida sprintar - `annual-report-coverage-analysis.ts` (ren logik, 0 I/O, 41 enhetstester som täcker varje klassificerings-/aggregeringsregel) + `pilot/annual-report-coverage-audit.pilot.cli.ts` (I/O-wrappern: Prisma-frågor, mappning, konsolutskrift). Separationen följer BRF-084A:s redan etablerade regel strikt (en `.pilot.cli.ts`-fil exporterar ALDRIG testbar logik) - men till skillnad från BRF-084A:s ursprungliga motivering (undvika ett oavsiktligt sido-effekt-anrop vid testimport) är motivationen HÄR lika mycket TESTBARHET: 41 enhetstester hade varit svåra/orimliga att skriva mot en fil som samtidigt gör 15+ Prisma-anrop.

**En konkret, återanvänd designprincip värd att lyfta fram (delad med BRF-072A):** sprintuppdragets DEL 4 ("senaste årtal per BRF") och DEL 7 ("gap-mönster per BRF") beskriver, vid närmare analys, EXAKT samma underliggande partition av en BRF:s årsredovisningar - bara med två olika etikettuppsättningar för två olika läsare (en operativ "vad är läget"-vy respektive en actionable "vad saknas"-vy). Modulen implementerar detta som EN funktion (`classifyReportRecency()`) och TVÅ statiska etikett-lookup-tabeller (`LATEST_GROUP_LABEL`/`GAP_GROUP_LABEL`), aldrig två separata klassificeringsvägar - verifierat i produktion: DEL 4:s och DEL 7:s siffror summerar till exakt samma 2152 och matchar varandra post för post i den faktiska körningen.

**Operativ lärdom (kostade reell tid denna sprint, värd att dokumentera för nästa liknande skript):** `nest start --watch` (webpack-baserad, tree-shakad från `main.ts`-entrypointen) inkluderar INTE ett nytt, orefererat `.pilot.cli.ts`-skript i sin egen `dist/`-kompilering - bara filer som faktiskt importeras (direkt eller transitivt) av den körande applikationen. Ett `npm run build` (`nest build`, tsc-baserad, kompilerar HELA `src/`-trädet oavsett referenser) krävs för att en NY, fristående CLI-fil första gången ska existera i `dist/` överhuvudtaget - och detta MÅSTE göras medan `nest start --watch`-instansen är helt stoppad (BRF-064s redan etablerade `deleteOutDir`-konflikt), inte bara "innan nästa gång watch-instansen råkar kompilera om". Se motsvarande permanenta regel i CLAUDE.md.

### BRF-095 — `runDiscoveryScoped()`: en behållen, testad extraktion istället för en parallell discovery-väg

En riktig acquisition-pilot (BRF-095) behövde begränsa discovery till EXAKT en provider (`BrfWebsiteProvider`) - aldrig SvenskBRF/HSB/Riksbyggen/Search - för en explicit avgränsad, verifierad delmängd BRF:er. `DocumentDiscoveryService.runDiscovery(brfId)` körde redan HELA `this.providers`-listan, injicerad vid konstruktion, med ingen väg att begränsa den per anrop. Lösningen var INTE en ny, parallell "website-only discovery"-tjänst (vilket hade dubblerat upsert-/evidens-/PDF-inspektions-/`DiscoveryRun`-logiken - exakt den typ av "special path" CLAUDE.md:s §23 varnar för), utan en mekanisk extraktion: `runDiscovery()`s hela kropp flyttades oförändrad till en ny, publik `runDiscoveryScoped(brfId, providers, websiteUrlOverride?)`, och `runDiscovery()` blev en enda rad (`return this.runDiscoveryScoped(brfId, this.providers)`). Ett tillkommet, valfritt tredje argument (`websiteUrlOverride`) täcker det andra reella pilot-behovet: crawla en verifierad `ExternalSourceCandidate`-URL istället för `Brf.website` - samma mönster `previewAnnualReportDiscovery()` redan använde internt, nu tillgängligt för en extern anropare.

**Varför detta är säkert att lita på:** en dedikerad regressionstest (`document-discovery.integration.spec.ts`, "BRF-095: runDiscoveryScoped()...") bevisar båda riktningarna explicit - (1) ett anrop med EN provider anropar ENDAST den providerns `.discover()`, en injicerad andra provider (simulerad SEARCH) förblir helt oanropad, och (2) det oskopade `runDiscovery()` anropar FORTFARANDE samtliga registrerade providers precis som förut. Detta är den allmänna principen för hur en framtida, liknande "kör befintlig orkestrering mot en begränsad delmängd"-situation i denna kodbas bör lösas: extrahera den befintliga kroppen till en parametriserad, publik variant med bevisad bakåtkompatibilitet - aldrig en ny, från grunden skriven kopia.

### BRF-095 — `NestFactory.createApplicationContext(AppModule)` som mönster för ett pilot-CLI som behöver en RIKTIG, sammansatt tjänstegraf

Tidigare `.pilot.cli.ts`-skript i denna kodbas har genomgående konstruerat sina beroenden för hand (`new PrismaService()`, ibland `new LocalFilesystemStorageProvider()`) - hanterbart när skriptet bara behöver 1-2 fristående tjänster. BRF-095 var den FÖRSTA pilot som behövde en verkligt sammansatt, injicerad tjänstegraf (`DocumentDiscoveryService` → `DocumentsService` → `TextExtractionService`/`StorageProvider`, samt hela `DISCOVERY_PROVIDERS`-listan) - att bygga denna för hand hade krävt att manuellt spegla `AppModule`s hela wiring, med en påtaglig risk att pilotens instansgraf tyst driver isär från produktionens (exakt den typ av dold, parallell väg CLAUDE.md varnar för). Lösningen: `NestFactory.createApplicationContext(AppModule, { logger: ['warn','error'] })` - NestJS:s egna, förstklassiga sätt att bootstrapa HELA applikationens DI-container utan att starta en HTTP-lyssnare. Detta garanterar att piloten använder EXAKT samma tjänsteinstanser/-konfiguration som produktionsbackend, inklusive samtliga `onModuleInit()`-hakar (t.ex. `DocumentDiscoveryService`s egen orphan-recovery, som körs precis som vid en normal backend-uppstart - ofarligt, förväntat). Rekommenderat mönster för varje framtida pilot som behöver mer än en handfull, fristående tjänster.

**En liten men medveten teknik i samma sprint:** för att räkna faktiska HTTP-anrop per fas (sidcrawl/PDF-validering vs. dokumentnedladdning) utan att ändra `SafeHttpClient` själv, patchade piloten instansens `fetch`-metod EFTER att ha hämtat den ur DI-containern (`app.get(SafeHttpClient)`) - en lokal, engångsanvänd räknar-wrapper runt den redan existerande implementationen, aldrig en ny HTTP-klient. Detta höll instrumenteringen helt utanför produktionskoden.

### BRF-096A — Fem populationsbegrepp för "hur många BRF finns" - varför de aldrig får blandas ihop

BRF-096A spårade, kod-för-kod, exakt varifrån startsidans nationella "BRF enligt SCB"-tal (~24 911) kommer och varför det skiljer sig från BRF-Portalens egen, verifierat aktiva population per kommun (t.ex. Göteborg: 1877 mot en SCB-referens på 1574 - 119,3 %). Slutsatsen var INTE ett fel i någon av siffrorna, utan att de mäter olika, lika legitima populationsbegrepp. Detta kodifierar nu formellt FEM begrepp denna kodbas använder (utökar BRF-080s redan etablerade tvåbegrepps-distinktion):

1. **SCB_REFERENCE_POPULATION** - `computeNationalPopulationTotal()`s summa, i sin tur byggd på SCB Företagsregistrets `hamtaforetag`-API filtrerat på `Företagsstatus=1` (verksam **hos Skatteverket**) + `Registreringsstatus=1` (registrerad **hos Skatteverket**) + `Juridisk form=53`. En STATISTISK, skatterättsligt grundad aktivitetsdefinition - se `scb-business-registry-population.provider.ts` `buildActiveBrfFilterBody()`.
2. **LEGAL_ACTIVE_BRF_POPULATION** (Bolagsverket-baserad) - `classifyBrfActivity()`s `VERIFIED_ACTIVE` (en `BolagsverketOrganisation`-snapshot utan avregistreringstext). En JURIDISK "inte avregistrerad hos Bolagsverket"-definition - se BRF-078/085.
3. **BRF_PORTAL_REGISTERED_POPULATION** - `Brf.count()`, portalens egen, faktiskt importerade/promoverade population (kan innehålla föreningar SCB:s striktare filter exkluderar, se nedan).
4. **BOLAGSVERKET_REGISTERED_BRF** vs **BOLAGSVERKET_ACTIVE_BRF** - en sekundär, extern (ej primärkälleverifierad denna sprint) distinktion mellan "någonsin registrerad" (~40 000) och "aktiv" (~29 000) hos Bolagsverket.

**Den avgörande, empiriskt bekräftade regeln (315 individuellt SCB-kontrollerade Göteborgs-BRF, 100 % förklaringsgrad, 0 nya SCB-anrop denna sprint - återanvände BRF-079/080s redan lagrade `ScbPopulationDiscrepancyCheck`):** en `LEGAL_ACTIVE_BRF_POPULATION`-medlem (Bolagsverket-aktiv) behöver INTE vara medlem av `SCB_REFERENCE_POPULATION` - SCB:s Skatteverket-baserade status är en STRIKTARE, separat grind. Motsatsen (SCB-medlem men inte Bolagsverket-aktiv) förväntas vara sällsynt men är INTE uteslutet av denna analys. **Permanent regel:** ny kod/UI/rapport som jämför två av dessa fyra populationer MÅSTE explicit namnge VILKA två (aldrig bara "täckning" utan kvalificering) - se CLAUDE.md för motsvarande UI-textregel. En kvot >100 % mellan `LEGAL_ACTIVE_BRF_POPULATION`/`BRF_PORTAL_REGISTERED_POPULATION` och `SCB_REFERENCE_POPULATION` är EN FÖRVÄNTAD, korrekt möjlig utkomst - inte en signal om ett datafel i endera källan.

### BRF-098 — En källaudit klassificerar signaler, den parsar dem inte: varför "gissa aldrig" tvingade fram en annan modul-design än BRF-094/097s rena analysmoduler

BRF-098s `broker-source-audit-logic.ts` skiljer sig medvetet från de tidigare rena analysmodulerna (BRF-094s `annual-report-coverage-analysis.ts`, BRF-097s `annual-report-import-policy.ts`) i EN viktig aspekt: de tidigare modulerna tar redan strukturerad, lagrad data (ett `fiscalYear`-heltal, en `DocumentType`-enum) som indata. BRF-098s indata är i grunden OSTRUKTURERAD - fri marknadsföringstext skriven av en mäklare ("Föreningen har tecknat gruppavtal för bredband via fiber med Bahnhof"). Sprintuppdragets egen, upprepade regel ("gissa aldrig leverantör från teknik", "gissa aldrig hastighet från leverantör") satte en hård arkitekturgräns: modulen FÅR INTE innehålla en NLP-fritextparser som själv letar upp leverantörsnamn i godtycklig text (det hade varit en produktionsconnector, uttryckligen utanför denna sprints scope, DEL 55). Lösningen blev att modulens funktioner tar REDAN IDENTIFIERADE signaler som strukturerad indata (`{statedIncludedInFee: boolean, statedIndividualContract: boolean}`, ett redan lokaliserat `"100/100"`-textfragment) och klassificerar DEM - själva lokaliseringen (att hitta och läsa ut det relevanta textfragmentet ur en hel sida) gjordes manuellt/av Claude under sprintens egen granskning, inte av modulen. Detta är en medveten, permanent skiljelinje för framtida källor av samma typ: en AUDIT-fas som klassificerar redan lokaliserade signaler kan vara ren och testbar utan att bli en fritextparser; en riktig PRODUKTIONSCONNECTOR (som skulle behöva hitta signalerna själv, i godtycklig HTML) är ett väsentligt större och separat beslut.

**Datamodellen var redan förberedd, en ny sprint behövde bara upptäcka det:** `AgreementService.speedDown`/`speedUp`/`groupAgreement`/`validFrom`/`validTo` (definierade långt före BRF-098, se §9-10 i CLAUDE.md) visade sig vid en systematisk genomgång redan täcka nästan exakt de fält en mäklarsidas telekomtext ger (hastighet, kollektiv/individuell status, en tidsperiod för en leverantörsrelation). Detta bekräftar att den ursprungliga datamodellen (§9-15) designades med rätt framtida användningsfall i åtanke, INTE bara det smalare TV/bredband-CRUD som redan fanns byggt - en nyttig bekräftelse snarare än en överraskning. Det enda konkreta, verifierade gapet (access-teknik: fiber/coax/DSL som eget fält) är litet och medvetet lämnat oimplementerat tills en skarp connector faktiskt behöver skriva det fältet.

**Booli som fallstudie i "discovery source vs evidence source" (DEL 6/45):** Boolis egen sidtext ("Information baserad på föreningens årsredovisning för...") är ett konkret, självdeklarerat bevis på att en aggregator kan vara NEDSTRÖMS om den ursprungliga källan (årsredovisningen), inte en primär evidenskälla i sig. Detta är en generaliserbar lärdom för framtida källbedömningar i detta projekt: en akt­ör som SAMMANSTÄLLER information från en annan, identifierbar ursprungskälla ska klassificeras och användas som en discovery/indexkälla (hitta ATT en BRF existerar, en grov identitetsbekräftelse) - inte antas ha samma trovärdighet som ursprungskällan för detaljerad, tidskänslig data (som en ekonomisk siffra eller ett exakt räkenskapsår).

### BRF-097 — Ett rullande importfönster som ETT gate i den redan existerande, enda skrivvägen, inte en ny parallell kontroll per anropare

BRF-097 behövde svara på en strukturell fråga innan policyn kunde skrivas: var i kodbasen skapas faktiskt ett `Document`? En riktad `grep` efter samtliga `prisma.document.create()`-anrop i `backend/src` (inte en gissning) hittade EXAKT ETT produktionsställe: `DocumentsService.createDocumentFromBuffer()` (`documents.service.ts`). Allt annat som matchade var testfixturer i `.spec.ts`-filer. Denna funktion har i sin tur exakt två anropare: `uploadDocument()` (manuell uppladdning) och `DocumentDiscoveryService.approveAndImport()` (kandidatgodkännande - som i sin tur används av enskild-godkännande, batch-import OCH `EnrichmentJobService`s helautomatiska importsteg OCH varje pilot-CLI, utan undantag).

**Designbeslutet:** lägg policykontrollen INUTI `createDocumentFromBuffer()` (efter dubblettkontrollen, före all permanent skrivning) snarare än att duplicera en kontroll i VARJE anropare för sig. Detta är samma princip som redan etablerad flera gånger i denna kodbas (en delad klassificeringsfunktion som EN sanning, BRF-072A) - men tillämpad på ett SKRIVGATE istället för en läs-klassificering: eftersom `createDocumentFromBuffer()` bevisat är den ENDA vägen in, är ett gate där per definition omöjligt att kringgå, oavsett hur många nya importvägar som byggs i framtiden (en ny provider, ett nytt CLI, en ny endpoint) - de MÅSTE gå via samma funktion för att någonsin skapa en riktig `Document`-rad.

**Tvånivå-enforcement, inte ett enda kontrollställe:** `approveAndImport()` fick DÄRUTÖVER en egen, tidig kontroll INNAN robots.txt-kontroll/PDF-hämtning (när `candidate.suggestedFiscalYear` redan är känt) - en ren resurs-/artighetsoptimering (sparar en hel nätverksrunda för ett redan avgjort fall), INTE den faktiska säkerhetsgarantin. Den riktiga garantin är ALLTID den universella bakstoppen i `createDocumentFromBuffer()`, som körs OAVSETT om den tidiga kontrollen triggade eller ej. Detta mönster (en billig, valfri tidig avvisning + en obligatorisk, universell sen bakstopp på samma logik) är återanvändbart för varje framtida policy av samma form: "avvisa tidigt när möjligt, men lita ALDRIG på den tidiga kontrollen som den enda garantin."

**MODEL_PARTIAL som ett medvetet, dokumenterat vägval - inte en gissning:** `DocumentCandidateStatus` (PENDING/APPROVED/REJECTED/IMPORTED/FAILED) saknar ett dedikerat TOO_OLD-värde. Istället för att antingen (a) gissa och gömma TOO_OLD bakom en icke-greppbar generisk `FAILED`, eller (b) göra en migration STOPPREGEln uttryckligen förbjuder för själva enforcement, återanvändes den EXISTERANDE strängprefix-konventionen som redan finns i samma funktion (`ROBOTS_DISALLOWED:` i `notes`) - `ANNUAL_REPORT_TOO_OLD:` blir ett nytt, konsekvent exempel på samma mönster. Detta är EN, dokumenterad avvägning (`DEFERRED_MODEL_CHANGE`), inte en permanent lösning - en framtida sprint som vill ha en riktig, typad status har redan en tydlig, avgränsad startpunkt.

### BRF-INFRA-001 — Processfamiljer som en oriktad grafkomponent, inte "nedåt från port-ägaren": varför den gamla stop.ps1 aldrig kunde döda en `nest start --watch`-kedja korrekt

Den ursprungliga `scripts\stop.ps1` (sedan projektets start) behandlade port-ägarens PID som TRÄDETS ROT och sökte enbart NEDÅT (`Get-DescendantProcessIds`). Detta stämmer för en enkel process, men är strukturellt fel för en `nest start --watch`-kedja: `pwsh` (wrapper) → `node npm-cli.js` → `cmd.exe /c "nest start --watch"` → `node .../nest.js` (webpack-watcher) → `cmd.exe /c "node dist\src\main"` → `node dist\src\main` (den FAKTISKA appen, port-ägaren). Port-ägaren är här ett LÖV, inte roten - "sök nedåt från port-ägaren" hittar ingenting alls, och den riktiga watch-roten (wrapper-pwsh:en) överlever varje `stop.ps1`-anrop för att sedan tyst fortsätta reagera på filändringar. Ett verkligt, 30+ timmar gammalt sådant zombie-processträd motiverade sprinten.

**Lösningen (`ProcessIdentity.psm1`):** istället för ett riktat träd med en antagen rot, bygg en ORIKTAD GRAF över hela den relevanta process-snapshotten (`Get-ProcessComponents` - kant mellan varje process och dess `ParentProcessId` om båda finns i snapshotten) och hitta sammanhängande KOMPONENTER. En hel komponent representerar en hel logisk "familj" oavsett var i kedjan port-ägaren råkar sitta. `Get-ComponentRootProcessIds` hittar roten/rötterna INOM en redan avgränsad komponent (den/de medlem(mar) vars förälder INTE själv är med i komponenten) - en ren, oberoende delfråga från själva grafbygget. `Resolve-ComponentIdentity` klassificerar HELA komponenten genom att kontrollera SAMTLIGA medlemmars kommandorader, inte bara rotens - detta är avgörande eftersom "genomgångs"-processer som `npm-cli.js`/`cmd.exe /c "nest start --watch"` inte själva bär projektsökvägen i sin kommandorad, bara djupare/grundare medlemmar i samma familj gör det. `Get-BrfPortalenProcessFamilies` slår samman detta med portägarskap till en enda, färdig lista (`Identity`/`RootProcessIds`/`PortRole`/`IsOrphan` per familj) - SAMMA lista `stop.ps1` (döda alla SAME_PROJECT, inklusive orphans), `start.ps1` (städa orphans FÖRST) och `status.ps1` (visa samma sanning som skripten agerar på, BRF-072A-principen) nu delar. `Stop-ProcessFamily` är den ENDA funktion som faktiskt anropar `Stop-Process` - den vägrar (kastar undantag) för en icke-SAME_PROJECT-familj INNAN något sådant anrop görs, verifierat med ett dedikerat test som aldrig rör en riktig process.

**Två verkliga, subtila buggar som endast sprintens EGEN, ovanligt grundliga live-testning avslöjade (ingen av dem hade upptäckts av enbart kodläsning):**
1. **PowerShells tysta array-till-skalär-uppackning:** `return $array` för en array med EXAKT ETT `[PSCustomObject]`-element packas tyst upp till bara elementet självt av PowerShell-pipelinen, vilket bröt `.Count` för både `Get-ProcessComponents` och `Get-BrfPortalenProcessFamilies` i exakt-en-träff-scenariot. Detta gäller INTE en array av rena skalärer (`[int]`), som redan får PowerShells inbyggda syntetiska `.Count=1`. Fixat med unary-komma vid retur (`return ,$result`), med ett dedikerat regressionstest.
2. **Ett självmordsscenario upptäckt via ett genuint verktygsmiljö-specifikt fynd:** när skripten kördes via ett verktygsanrop av formen `pwsh -Command "& '<ABSOLUT SÖKVÄG>\scripts\stop.ps1'"` innehöll den KÖRANDE scriptprocessens EGEN `CommandLine` (`Win32_Process`-egenskapen som klassificeringen läser) bokstavligen `C:\Projekt\BRF-Portalen` - eftersom det ÄR vad som exekveras. Utan ett explicit undantag klassificerade `Resolve-ComponentIdentity` denna process som SAME_PROJECT, `IsOrphan=true` (den äger ju ingen port), och skriptet dödade sig självt mitt i sin egen körning (observerat som "Exit code 255", avbruten körning). Fixat genom att exkludera `$PID` (den egna processens ID) redan i processsnapshot-funktionen i samtliga tre skript - en generell försiktighetsprincip: ett skript som klassificerar och dödar processer baserat på kommandoradsinnehåll MÅSTE alltid utesluta sitt eget PID från kandidatmängden, eftersom dess egen körning per definition bär exakt den markör det letar efter.

**Genuint samtidiga anrop är säkra men inte graciösa (empiriskt verifierat, 2 oberoende körningar med olika tidsglapp):** två riktiga, överlappande `restart.ps1`-processer konvergerar ALLTID till samma säkra slutresultat (1 backend + 1 frontend + 0 orphans) - men mekanismen är att den ena instansen (vars egen wrapper-process ÄNNU inte hunnit ta en port) blir korrekt klassificerad som en ORPHAN-familj av den andra och avlivas rent, INTE genom att någon av instanserna upptäcker den andra och avböjer graciöst. Detta är en medveten, dokumenterad begränsning (se DOKUMENTATION.md) snarare än en brist som åtgärdades i sprinten - en framtida, enkel lås-/mutex-fil skulle kunna ge ett tydligare "en annan instans kör redan"-beteende, men var utanför denna sprints uttryckliga scope (ren processidentitetsmodell, inga nya samtidighetsmekanismer).

### Frusen target som en JSON-fil, inte en TS-array-literal (BRF-087B) - samma "frusen lista, aldrig live-omhärledd" princip, skalad för tusentals rader

BRF-082/086/087As mönster för en frusen kandidat-/promotion-population var hittills ALLTID en hårdkodad TS-array-literal direkt i pilot-CLI-filen (20-32 rader, fullt läsbart). BRF-087B:s target (samtliga `UNKNOWN_ACTIVITY`-`Brf`, 1952 rader efter BRF-087A) är en storleksordning för stor för att rimligen leva som en array-literal i källkoden. Lösningen (`activity-verification-target.pilot.cli.ts` skriver, `activity-verification-run.pilot.cli.ts` läser) behåller EXAKT samma säkerhetsprincip som BRF-083s permanenta regel (aldrig ett stigande offset mot en live-omhärledd, krympande lista) - bara flyttad till en genererad, gitignorad JSON-fil (`backend/src/brf/pilot/data/brf-087b-target.json`) istället för en array-literal. `--start`/`--limit` skär index-baserat ur DENNA fil, aldrig en ny databasfråga mellan chunkar. Ett stratifierat urval (kommunkvoter) lyfts deterministiskt till frontens 50 poster för att garantera en pilotfas' representationskrav utan att bryta den i övrigt id-sorterade, stabila ordningen. **Viktig driftsdetalj:** filen skrivs till `dist/` (inte `src/`, eftersom `__dirname` i den kompilerade CLI:n pekar dit) - `npm run build` FÅR DÄRFÖR INTE köras mellan target-frysningen och sista Fas C-chunken (`nest-cli.json`s `deleteOutDir: true`, samma BRF-064-risk som redan gäller `nest start --watch`, fast här gäller det pilot-CLI-körningens EGEN mellanliggande fil, inte en samtidig watch-instans). Detta mönster återanvänds för varje framtida sprint vars frusna target-population är för stor för en läsbar array-literal (tusentals, inte tiotals, rader).

### Härdning av `sourceStatus`s dubbla ursprung (BRF-086) - `isKnownScbOriginStatusText()`, en smal allowlist enligt BRF-072B-mönstret

BRF-085 kartlade risken (se ovan) men fixade den avsiktligt inte - SPÅR A/BRF-086 gjorde det, efter en fullständig inventering av samtliga skrivare/läsare av `BrfCandidate.sourceStatus` och en fullständig, empirisk genomgång av HELA den lagrade populationen. Resultatet var entydigt: exakt FYRA distinkta icke-null värden förekommer i hela databasen - **"Är verksam"** (694 förekomster, uteslutande SCB-ursprung) samt tre värden som EXAKT matchar Bolagsverkets redan etablerade avregistreringsvokabulär (`activity-classification.ts`s `bucketDeregistrationReason()`): "Ingen verksamhet de senaste tio åren" (342), "Konkurs" (25), "Likvidation" (13). Inga andra, ännu oobserverade värden fanns.

**Historisk promotion-audit (STOPPREGEL-villkoret, avgörande INNAN SPÅR B fick starta):** en korsreferens mot `linked_brf_id`/`candidateStatus` bevisade att 693 av de 694 "Är verksam"-kandidaterna promoverades via den ÄLDRE, aktivitetsagnostiska `BrfCandidateService.promote()`-vägen (BRF-021A, gatear ENDAST på `candidateStatus===APPROVED`) - INTE via den nyare Policy C (`CandidatePromotionService.promote()`, BRF-082/083), som hade tolkat "Är verksam" som INACTIVE och blockerat dem. 0 genuint Bolagsverket-inaktiva kandidater hade någonsin promoverats. Detta bevisade definitivt att INGEN historisk felpromotion skett och att SPÅR B (den riktade SCB-verifieringen) kunde fortsätta utan stopp.

**Lösningen (`bolagsverket/scb-origin-status-guard.ts`):** en smal, EXPLICIT, EMPIRISKT GRUNDAD allowlist (`KNOWN_SCB_ORIGIN_STATUS_TEXT = {'Är verksam'}`) - samma "narrow, verified allowlist, never a guess"-princip som BRF-072B (`verified-hosted-websites.ts`). `promotion-policy-signals.ts`s `deriveActivityStatus()` fick EN ny rad: ett känt SCB-ursprungsvärde mappas till `NOT_YET_CHECKED` (samma konservativa bucket som "aldrig kontrollerad"), ALDRIG till `INACTIVE` (den ursprungliga risken) och ALDRIG till `ACTIVE` (SCB:s status säger fortfarande ingenting om Bolagsverkets uppfattning). Ett värde som INTE finns i allowlistan behandlas fortsatt som genuin Bolagsverket-text - guarden gissar aldrig ett nytt, oobserverat värde är SCB-ursprung.

**Verifierad nollpåverkan:** en full BLOCKED-populationsreklassificering (`promotion-policy-report.pilot.cli.ts`) före/efter hårdningen gav IDENTISKT resultat (BLOCKED=610, samma per-orsak-fördelning) - fixen ändrar alltså 0 av den redan levande BLOCKED/MANUAL_REVIEW-populationens klassificering, exakt som väntat eftersom de 693 "Är verksam"-kandidaterna redan var länkade (`linkedBrfId!==null`, aldrig i BLOCKED-kön) och den enda kvarvarande, olänkade posten var redan känd testdebt (samma `scb-combined-discovery.integration.spec.ts`-läcka som är dokumenterad på flera andra ställen i denna fil).

### SCB-medlemskapsverifiering (BRF-080) - Göteborg-divergensen SLUTGILTIGT förklarad: SCB och Bolagsverket mäter olika saker

BRF-079 uttömde vad som kunde avgöras med redan lagrad data (fyra av fem
hypoteser avfärdade, se sektionen nedan) men kunde inte avfärda den
femte: SCB:s egen populationsdefinition. BRF-080 var den första sprinten
i denna serie med TILLÅTNA riktiga SCB-anrop (org.nr-nivå) - och löste
frågan fullständigt.

**`scb-membership-verification.ts` (`classifyScbMembership()`)** bygger
MEDVETET OVANPÅ, aldrig vid sidan av, den redan produktionsverifierade
`classifyPopulationDiscrepancy()` (BRF-023C2) - exakt samma fyra
filterkriterier (Företagsstatus=1, Registreringsstatus=1, Juridisk
form=53, SätesKommun=vald kommun), exakt samma prioritetsordning. Den
lägger bara till EN sak den äldre funktionen inte själv uttrycker: en
explicit `SCB_GOTEBORG_INCLUDED`-bucket för fallet att en riktad
uppslagning FAKTISKT matchar alla fyra kriterier (ett fall
`classifyPopulationDiscrepancy()` annars missvisande klassificerar som
`SOURCE_DATA_CONFLICT`, eftersom den ursprungligen byggdes för att
förklara FRÅNVARO ur en separat kommun-hämtning, inte utvärdera en
riktad, fristående uppslagning). Sex buckets totalt (A-F), en ren
policysimulator (`simulatePromotionPolicies()`) för tre promotion-
policyalternativ (Strict SCB Membership / Official Active BRF / Hybrid).

**Delad-logik-refaktorering (samma princip som BRF-072A):**
`population-divergence-analysis.ts` fick två nya exporterade funktioner
- `buildActiveTierAWhere()` (den tidigare CLI-lokala where-klausulen)
och `classifyCandidateDivergence()` (hela BRF-079:s per-kandidat-
beräkning: dublettkontroll + divergensbucket + safe-flagga) - så BRF-080
(och varje framtida sprint) ALDRIG behöver kopiera den logiken en gång
till. Modulen förblir formellt "databasoberoende" (ingen faktisk I/O) -
bara typade, rena funktioner.

**DEFINITIVT RESULTAT (281/281 kandidater kontrollerade mot riktig SCB,
100 % explanation rate efter uppföljning av 8 transienta nätverksfel):**
- **SCB_GOTEBORG_INCLUDED: 0 (0,0 %).** INGEN av de 281 internt fullt
  verifierade SAFE_ACTIVE_NEW_BRF-kandidaterna finns i SCB:s Göteborg-
  population enligt SCB:s EGNA fyra kriterier.
- **SCB_STATUS_POPULATION_EXCLUDED: 275 (97,9 %) - huvudorsaken.**
  SCB:s `Företagsstatus`/`Registreringsstatus`-filter (aktuell
  Skatteverket-registrering/ekonomisk aktivitet) är en ANNAN, STRIKTARE
  aktivitetsdefinition än Bolagsverkets "ej avregistrerad" (BRF-078). En
  förening kan vara fullt legalt registrerad hos Bolagsverket men sakna
  aktuell SCB/Skatteverket-aktivitetsstatus.
- **SCB_OTHER_MUNICIPALITY: 5 (1,8 %)** - konkreta, verifierade exempel
  (Kungälv x3, Åre x1, ytterligare 1 vid omförsök) - en DIREKT, konkret
  bekräftelse av BRF-055B-mekanismen i praktiken, inte längre bara en
  hypotes.
- **SCB_NOT_PRESENT: 1 (0,4 %).**

**Slutsats - detta är INTE en datakvalitetsbrist eller kodbugg:**
portalens ACTIVE-klassificering (Bolagsverket: "ej avregistrerad") och
SCB:s populationsdefinition (Företagsstatus=1 + Registreringsstatus=1 +
SätesKommun + Juridisk form=53) mäter GENUINT OLIKA saker. Ingen mängd
ytterligare intern kontroll kan förändra detta - det är en skillnad i
KÄLLDEFINITION, inte ett fel att fixa. Rekommenderad väg framåt:
**GO POLICY IMPLEMENTATION** (BRF-081), inte fler kontroller - se
CLAUDE.md för den nya permanenta regeln.

**Metodologisk lärdom - transienta externa fel ska undersökas innan de
rapporteras som "oförklarade":** huvudkörningen fick 8/281 (2,8 %)
`LOOKUP_ERROR` p.g.a. transienta nätverksblips över en ~5 minuter lång,
hastighetsbegränsad sekvens av anrop. En separat, riktad diagnostik-CLI
(`scb-lookup-error-diagnostic.pilot.cli.ts`) identifierade de 8 exakta
org.nr:na (via en tids-/org.nr-diff mot redan skrivna
`ScbPopulationDiscrepancyCheck`-rader) och slog om dem individuellt -
samtliga 8 lyckades omedelbart vid omförsök, vilket höjde explanation
rate från 97,2 % till 100 % och bekräftade att felen var transienta, INTE
en systematisk SCB-blockering. En framtida sprint med en liknande lång,
sekventiell extern anropsserie bör göra samma sak - skilj alltid en
GENUINT oförklarad kategori (t.ex. `SCB_UNKNOWN`) från en transient
FELKATEGORI (`LOOKUP_ERROR`) innan endera rapporteras som en del av en
slutgiltig, oförklarad rest.

### Populationsdivergensanalys (BRF-079) - fem interna hypoteser avfärdade, den kvarstående ~18 %-divergensen SLUTGILTIGT FÖRKLARAD i BRF-080 (SCB och Bolagsverket mäter olika saker)

`population-divergence-analysis.ts` byggdes för att systematiskt testa
BRF-078:s öppna hypoteser (se listan nedan, nu uppdaterad med resultat)
mot Göteborgs 314 aktiva, geografiskt bekräftade kandidater - HELT
READ-ONLY, inga nya externa anrop. Modulen introducerar fyra oberoende
klassificerare (`classifyNameMatch()`, `classifyAddressMatch()`,
`classifyLegalForm()`, `classifyCurrentExistence()`) som kombineras i
STRIKT PRECEDENS-ORDNING (A→B→C→D→E→F→G, `classifyDivergenceBucket()`)
till en enda, ALDRIG dubbeltilldelad bucket per kandidat - samma
"varje kandidat exakt en gång"-princip som `classifyEvidenceTier()`
(BRF-076) och `classifyStoredGeographicEvidence()` (BRF-077) redan
etablerat.

**Namn-/adressnormalisering är MEDVETET konservativ:**
`normalizeCandidateOrgName()` stripper ENDAST det generiska
"Brf"/"Bostadsrättsförening"-prefixet plus interpunktion/skiftläge/
whitespace - ALDRIG andra, potentiellt särskiljande ord. Motivering:
en aggressivare normalisering (t.ex. att även strippa geografiska namn)
riskerar att slå ihop två genuint olika föreningar till en falsk
"dubblett"-träff, vilket vore en allvarligare typ av fel än att missa
en verklig dubblett. Samma konservativa princip gäller adressmatchning
(`normalizeStreetAddress()` delar upp gatunamn/husnummer separat -
"samma gata, annat husnummer" klassificeras uttryckligen ANNORLUNDA
än en exakt adressträff, aldrig som samma sak).

**Resultat - fyra av BRF-078:s fem öppna hypoteser nu AVFÄRDADE av
egen, lagrad data (inga nya externa anrop krävdes):**
- Dold dubblett/successor mot en redan registrerad Göteborg-`Brf`:
  **0 av 314** (`isPossibleOrgNrReplacement()`, kräver STRONG namnmatch
  OCH exakt adressmatch samtidigt - ingen kandidat uppfyllde båda).
- Fel organisationsform: **0 av 314** - samtliga bekräftat
  "Bostadsrättsförening" i redan lagrad Bolagsverket-data (ingen ny
  hämtning behövdes, se BRF-019E).
- Nyligen registrerad (för ny för att synas i SCB:s senaste snapshot):
  **0 av 314** yngre än 13 år (äldst 1920, yngst 2013).
- Kommunklassificeringskonflikt i vår EGEN bearbetning: **strukturellt
  omöjligt** för denna population - Bolagsverkets postort är per
  konstruktion redan "GÖTEBORG" för varje kandidat som klarat
  BRF-077:s geografiska verifieringssteg.

**Status (BRF-080, 2026-09-03): den femte hypotesen (SCB:s egen
populationsdefinition/klassificeringsmekanism) är nu BEKRÄFTAD som
förklaringen - se sektionen ovan.** 89,5 % (281/314) av
kandidaterna klarar VARJE tillgänglig intern kontroll
(`isSafeActiveNewBrf()` - bucket F, bekräftad juridisk form, giltigt
org.nr, ingen dublettträff, geografiskt verifierad, ingen identitets-
konflikt). Ändå ger även denna maximalt konservativa "safe"-delmängd
en simulerad täckning på **117,7 %** (1853/1574) - näst intill
ingen förbättring jämfört med BRF-078:s ofiltrerade 119,8 %. Denna
sprint (BRF-079) kunde INTE avfärda eller bekräfta den femte hypotesen,
eftersom den krävde en ny, extern SCB-kontroll (utanför DENNA sprints
read-only-mandat) - se BRF-080-sektionen ovan för den slutgiltiga
bekräftelsen.

**Slutsats, avgörande för framtida sprintar:** en godkänd geografisk
verifiering (BRF-077) + en bekräftat AKTIV status (BRF-078) + 0
interna dubbletter/fel-form/nyregistrering-signaler (BRF-079) är
TILLSAMMANS FORTFARANDE INTE tillräckligt för att förklara en
kommunnivå-populationsdivergens av denna storleksordning. Detta är en
generalisering av den redan etablerade Mölndal/BRF-055B-lärdomen
("SCB:s kommunklassificering är inte pålitlig mot fastighetens fysiska
läge") - men BRF-079 visar att avvikelsen kan kvarstå i stor skala
(281 kandidater, inte en handfull) även efter att ha uttömt VARJE
internt tillgänglig kontroll. En framtida sprint som vill gå vidare
mot bulk-promotion i Göteborg MÅSTE antingen (a) genomföra en riktad,
extern SCB-valideringskontroll, eller (b) fatta ett explicit,
dokumenterat policybeslut att acceptera en kvarstående, oförklarad
källdivergens av denna storlek - aldrig anta att "alla interna
kontroller är gröna" i sig räcker som promotion-grund.

**Upptäckt metodfel under sprinten (dokumenterat som permanent
lärdom):** en första version av DEL 29:s Mölndal/Partille-
bekräftelsekontroll använde en LÖSARE Prisma-filtrering (saknade
`identityConfidence`/`nameConflict`/`svenskBrfObservedAt`/
`geographicVerificationStatus`) än DEL 1:s exakta målpopulations-
definition, och gav därför "Mölndal ACTIVE: 19" - i direkt motsägelse
mot BRF-078:s redan bekräftade "samtliga 7 Mölndal-kandidater
INACTIVE". Upptäckt genom att aktivt jämföra mot ett känt referensvärde
(inte genom att bara lita på det egna resultatet), rättat genom att
extrahera en delad `tierACriteria()`-hjälpfunktion som replikerar DEL
1:s WHERE-villkor exakt. Ny, generell lärdom: när en analyssprint
återanvänder eller bekräftar en tidigare sprints redan etablerade
siffra, MÅSTE frågan som producerar den nya siffran bevisligen
använda EXAKT samma urvalslogik som originalet - inte en "liknande"
eller "förenklad" variant, hur rimlig den än verkar för sig själv (se
även BRF-072A:s snarlika, redan etablerade regel om delad
klassificeringslogik mellan en räknare och en lista).

### Aktivitetsklassificering (BRF-078) - Bolagsverkets API har INGEN positiv "aktiv"-signal, och en kvarstående, oförklarad ~20 %-divergens

`bolagsverket/activity-classification.ts` (`classifyActivityFromLookup()`)
är den FÖRSTA generella, återanvändbara klassificeraren för "är denna
förening fortfarande aktiv?" - byggd ORDAGRANT på `organisation-mapper.ts`s
redan produktionsverifierade kunskap (BRF-004D-B): Bolagsverkets
"VärdefullaDatamängder"-API exponerar INGEN positiv aktiv-bekräftelse.
`verksamOrganisation` är SCB:s ekonomiska aktivitetsindikator (ett annat
begrepp, redan bevisat missvisande - en riktig, fungerande BRF observerades
med `verksamOrganisation=NEJ`, se BRF-004D-B). Den ENDA tillförlitliga
signalen är NEGATIV: `avregistreradOrganisation`/`status`. Klassificeraren
följer detta strikt: `ACTIVE` betyder alltid "ingen avregistrering
HITTAD" - ALDRIG en oberoende, positiv bekräftelse av verklig aktivitet.

**Datamodell (DEL 22, motiverat beslut - ingen migration):** ENDAST
redan befintliga `BrfCandidate`-fält återanvänds - `sourceStatus`
(Bolagsverkets råa avregistreringstext, redan avsedd för exakt detta
syfte sedan tidigare, bara aldrig fylld för SvenskBRF-sourcade kandidater
förrän nu), `verifiedAt` (redan etablerad "senast Bolagsverket-
kontrollerad", BRF-019E), samt `verificationOutcome`/
`bolagsverketRawOrganisationNumber` ENDAST vid en genuint ny
identitetsupptäckt. Normaliserad ACTIVE/INACTIVE/UNCERTAIN-status
persisteras MEDVETET INTE som ett eget fält - härleds alltid på nytt från
`sourceStatus` i kod, samma "spara rått, härled klassificering separat"-
princip som `organisation-mapper.ts` själv redan etablerar (undviker en
klassisk klass av bugg: en persisterad, härledd status som tyst hamnar i
otakt med sin egen råkälla om klassificeringsregeln någonsin ändras).

**Tier A ⊄ ACTIVE_PROMOTION_READY - två medvetet separata mått:**
`classifyEvidenceTier()` (BRF-076) fick INGEN activity-gate inbyggd denna
sprint. "691 Tier A" (geografisk+identitetskorrekthet) och "313
ACTIVE_PROMOTION_READY" (samma, PLUS bekräftat ej avregistrerad) är två
PARALLELLA mått tills en framtida sprint fattar ett explicit beslut om
att göra ACTIVE till ett permanent Tier A-krav (se CLAUDE.md).

**Kvarstående vid sprintens slut - en ~20 procentenheters divergens
(UPPDATERAD status, se BRF-079 ovan för den faktiska uppföljningen):**
även efter att filtrera bort samtliga bekräftat avregistrerade
kandidater kvarstod Göteborgs simulerade täckning på 119,8 % (ned från
143,3 %, men fortfarande över 100 %). De hypoteser som listades här vid
BRF-078:s slut har nu (BRF-079) undersökts konkret mot redan lagrad
data: dubbletter mot redan registrerade `Brf` (0 träffar), fel
organisationsform (0 träffar) och nyregistrering (0 träffar) kunde
ALLA avfärdas. Kvar står ENDAST hypotesen att SCB:s egen population
i sig är en undertäckning/annan avgränsning för Göteborg specifikt
(kräver en extern SCB-kontroll för att bekräftas - ej gjord, se
BRF-079s slutsats ovan). "Aktiv enligt Bolagsverket men praktiskt
vilande" kvarstår som en teoretiskt möjlig men overifierbar delförklaring.

### Lagrad geografisk verifiering (BRF-077) - konservativ exakt-matchning, och en avgörande lärdom om populationskällors jämförbarhet

`geographic-verification.ts` verifierar en `BrfCandidate`s kommuntillhörighet
mot REDAN LAGRAD Bolagsverket-postort (`bolagsverketPostalCity`) - INGEN ny
extern hämtning. Återanvänder ORDAGRANT `classifyScope()` (BRF-019I/019I2):
en postort klassas ENDAST som en viss kommun om den EXAKT (versal-/
mellanslagsnormaliserat) matchar `Municipality.name` ELLER den enda
källbelagda ort-undantagsrelationen (`Mölnlycke → Härryda`). Ingen fuzzy-
matchning, ingen ny postnummer-till-kommun-tabell - en postort som "ser
rätt ut" (t.ex. "Västra Frölunda" för Göteborg) men saknar en riktig,
källbelagd relation klassas hellre `INSUFFICIENT_STORED_EVIDENCE` än
gissas VERIFIED. Ett andra, oberoende lagrat signal (kandidatens egen
`city`-uppgift, från SvenskBRF-observationen) korskontrolleras mot
Bolagsverkets postort - en genuin motsägelse mellan de två blir CONFLICT,
ALDRIG auto-löst (viktigt: BRF-055B visade redan att Bolagsverkets
registrerade postort ofta är FÖRVALTARENS adress, inte föreningens egen -
en motsägelse mellan kandidatens egen ort-uppgift och en nationell
förvaltaradress är därför en FÖRVÄNTAD, korrekt identifierad avvikelse,
inte ett fel i metodiken).

`BrfCandidate.geographicVerificationStatus` fanns redan sedan BRF-056, men
saknade en generell, återanvändbar skrivväg fram till BRF-077 -
`BrfCandidateService.applyStoredGeographicVerification()` är den FÖRSTA.
Skriver ALDRIG över en redan satt CONFIRMED/SOURCE_DATA_ERROR-status
(villkoret omprövas ATOMISKT i själva `updateMany()`-anropet, samma
"omvärdera i skrivtransaktionen"-princip som BRF-069:s apply-endpoints).

**Den centrala lärdomen - SOURCE_POPULATION_DIVERGENCE:** en 100 %
metodologiskt korrekt geografisk verifiering (0 WRONG i ett 30-radigt
manuellt stickprov) av 691 kandidater gav ändå en READ-ONLY-simulerad
Göteborgstäckning på **143,3 %** om samtliga skulle promotas - ett bevis
på att SvenskBRF:s katalogpopulation och SCB:s aktiva-BRF-population INTE
är direkt jämförbara storheter (SvenskBRF innehåller sannolikt betydande
mängder historiska/inaktiva/avregistrerade föreningar SCB inte räknar).
**Detta är INTE ett tecken på ett fel i verifieringsmetodiken - en korrekt
geografisk match säger bara "detta ÄR i rätt kommun", aldrig "detta är en
AKTIV förening idag".** `sourceStatus` (kandidatens aktiv/inaktiv-signal)
var tomt för 918 av 919 kandidater i den granskade populationen - det
finns idag INGEN redan lagrad data som kan skilja aktiva från historiska
SvenskBRF-poster. **Permanent lärdom för framtida promotion-beslut:**
geografisk korrekthet och identitets-/org.nr-korrekthet (Tier A:s
befintliga krav) är NÖDVÄNDIGA men INTE TILLRÄCKLIGA villkor för att en
kandidat verkligen representerar en förening som bör läggas till - en
"är föreningen fortfarande aktiv?"-signal saknas helt i dagens
Tier A-definition och måste lösas (troligen via en riktad Bolagsverket-
kontroll) innan en stor volym geografiskt verifierade kandidater
promotas i bulk.

### Evidence-tier-klassificering (Tier A-E) för olösta BrfCandidate - byggd OVANPÅ, aldrig vid sidan av, den befintliga apply-gaten (BRF-076)

`backend/src/brf-discovery/unresolved-candidate-tier.ts` klassificerar
read-only varje "unresolved" `BrfCandidate` (BRF-075:s
`getCandidateMetrics().unresolvedUniqueCandidates`) i fem tiers (A =
PROMOTION_READY genom E = INSUFFICIENT_IDENTITY). Den centrala
designprincipen: **Tier A är INTE en ny, egen tolkning av "säker nog" - den
är BOKSTAVLIGEN `computeBulkApprovalEligibility().eligible === true`**
(samma, redan testade BRF-054/055/056-gate som styr den skarpa bulk-
godkännande-vägen). Tier B-E härleds i sin tur från samma funktions
redan strukturerade `blockReason`-värden - modulen uppfinner ALDRIG en
egen, parallell regel för vad som räknas som tillräckligt bevisat. En
gemensam, delad `BrfCandidateService.getLiveBrfOrgNumbers()`-hjälpmetod
extraherades samtidigt så att `getCandidateMetrics()` (räknare) och den
nya `getUnresolvedCandidateIds()` (lista) omöjligt kan komma i otakt -
samma "en räknare och en lista måste dela urvalslogik"-princip som
BRF-072A etablerade för `/website-review`.

**Konkret resultat av den första körningen (2026-09-02, 919 kandidater):**
0 Tier A, 869 Tier B (94,6 %) - samtliga blockerade av EXAKT en
procedurell lucka (844 saknar oberoende geografisk verifiering, 25 saknar
en lyckad Bolagsverket-kontroll), aldrig en genuin identitetstvekan. Detta
är ett konkret bevis på att gate-återanvändningsprincipen fungerar som
avsett: klassificeraren kunde exakt peka ut VARFÖR varje kandidat inte är
promotion-ready, utan att själv behöva uppfinna en enda ny regel.

**Metodologisk lärdom - stride- kontra id-sorterad sampling:** Ett första
"ta de FÖRSTA 20 raderna efter id-sortering"-stickprov för DEL 24:s
stickprovskontroll visade sig kraftigt klustra kring EN enskild
upptäcktsbatch (samtliga 20 Partille-kandidater, skapade i en och samma
körning med närliggande CUID-liknande ID:n) - ett skenbart representativt
stickprov som i praktiken bara visade en enda källas mönster. Fixat till
ett jämnt utspritt STRIDE-stickprov (`sorted.filter((_, i) => i % stride
=== 0)`) över hela tierns fulla, id-sorterade lista. **Regel för framtida
audit-/stickprovskod i denna kodbas:** ett "deterministiskt stickprov" av
data som kan ha skapats i batchar (en discovery-körning, en bulk-import)
ska ALDRIG vara "de N första/sista efter en enkel sortering" - id-närhet
korrelerar ofta med skapandebatch, inte med datans faktiska mångfald.
Sprid stickprovet jämnt över hela den sorterade mängden istället.

### Minsta additiva ändring i den delade sample-persistensen

`ScbPopulationDiscoveryService.classifyAndPersistSamples()` uteslöt
tidigare `EXISTING_BRF`-poster ur sample-listan (samma "en redan känd
träff behöver inget eget UI-sample"-princip som SvenskBRF-flödets
`exactMatches`) och kapade vid 50 poster (`PREVIEW_DETAIL_LIMIT`).
BRF-023C höjde denna gräns till `SCB_MAX_FETCH_ROWS` (2000 - SCB:s egen
per-anrop-gräns, alltså redan en naturlig övre gräns) och slutade
utesluta `EXISTING_BRF`. Detta var den MINSTA möjliga ändringen som
gjorde `getDetail()`s per-org.nr-klassificering möjlig - alternativet
(en helt ny, parallell persistenstabell) hade dubblerat data som redan
fanns i minnet vid klassificeringstillfället. Bygger INTE "en fullständig
kopia av SCB Företagsregister lokalt" - bara HELA resultatet av EN redan
auktoriserad, kommun-scopad hämtning (aldrig fler kommuner, aldrig ett
extra SCB-anrop för detta ändamål).

### Avvikelseförklaringar - historik

BRF-023C:s ursprungliga lösning var en liten, manuellt kuraterad
undantagstabell (`KNOWN_PORTAL_ONLY_REASONS`, en `Record<organisationsnummer,
förklaring>`), samma mönster som `scope-classification.ts`s
`KNOWN_LOCALITY_MUNICIPALITY_NAME`. **BRF-023C2 ersatte den helt** med en
generell klassificerare + en riktig persistensmodell - se nästa sektion.
Motiveringen då (aldrig ett automatiskt SCB-anrop per post vid
sidvisning) gäller fortfarande och uppfylls av den nya lösningen också.

## BRF-023C2 — Generell avvikelseklassificering, aldrig BRF-specifik specialkod

BRF-023C2 bytte ut den hårdkodade undantagstabellen mot en genuint
generell mekanism, utlöst av samma insikt som Askersund-utredningarna
visade: fler organisationer än bara Timmerbyn 1 kommer att hamna i
PORTAL_ONLY/CANDIDATE_ONLY av OLIKA anledningar (Garvaren 6 visade sig
vara `INACTIVE`, en helt annan orsakskategori än Timmerbyn 1:s
`DIFFERENT_MUNICIPALITY`) - en hårdkodad tabell med en post per
organisationsnummer skalar inte och uppmuntrar aldrig till att förstå
den UNDERLIGGANDE orsakstaxonomin.

### `Brf.municipality` vs `BrfCandidate.municipality` vs SCB `SätesKommun` - tre olika fält, inte automatiskt samma sak

Detta är den centrala lärdomen från både BRF-023C och BRF-023C2, värd
att upprepa explicit:

- **`Brf.municipality`/`BrfCandidate.municipality`** är portalens EGEN,
  fritextliknande uppfattning om vilken kommun en förening hör till -
  satt av en källa (SvenskBRF-crawl, manuell inmatning, SCB-import) vid
  ETT tillfälle, aldrig automatiskt omprövad.
- **SCB `SätesKommun`** är Bolagsverkets/SCB:s OFFICIELLA, aktuella
  registrerade säteskommun för organisationen - kan skilja sig från var
  föreningens fastighet faktiskt ligger (en förvaltare/byggherre kan
  registrera sätet på sin egen ort) och kan ändras över tid utan att
  portalens `municipality`-fält uppdateras.
- Att anta att dessa alltid är samma sak var EXAKT vad som gjorde
  Askersund-avvikelsen (3 `Brf`-rader vs SCB:s 2 `EXISTING_BRF`) förvirrande
  tills den utreddes konkret (BRF-023C DEL 2) - Timmerbyn 1 är en
  fritidsanknuten förening i skidorten Sälen, SCB-registrerad i Malung,
  men portalens `Brf.municipality` säger fortfarande "Askersund" (satt
  vid en tidigare import, aldrig omprövad).
- **Konsekvens för all framtida kod:** en täljare/nämnare i
  täckningsberäkningar (eller vilken annan kommun-scopad analys som
  helst) MÅSTE alltid gå via en verifierad SCB-uppslagning (`SätesKommun`)
  när frågan är "vad säger SCB om denna kommun", ALDRIG via en
  `municipality`-textjämförelse ensam.

### `classifyPopulationDiscrepancy()` - en ren funktion, en fast prioritetsordning

`brf-discovery/population-discrepancy.ts` tar EN samling redan
verifierade SCB-attribut (eller `null` om organisationen inte hittades
alls) och returnerar EXAKT en av åtta orsakskoder, i en fast,
dokumenterad prioritetsordning (uppslagsintegritet → juridisk form →
säteskommun → registreringsstatus → företagsstatus → övrigt). Funktionen
tar ALDRIG emot ett namn eller organisationsnummer att särbehandla - den
enda skillnaden mellan att klassificera Timmerbyn 1 och Garvaren 6 är
VILKA SCB-fält som skickas in, inte någon gren i koden. Detta är samma
"data avgör utfallet, aldrig identiteten"-princip som resten av
BRF-Portalens matchnings-/verifieringslager redan följer (jämför
`matchAgainstExistingBrf`/`classifyOrganisation`).

### `ScbPopulationDiscrepancyCheck` - motiverad, minimal, append-only

En ny tabell övervägdes MOT tre alternativ (Source/SourceReference utan
en egen tabell, `BrfPopulationRunSample`, ingen persistens alls) och
valdes eftersom täckningssidan (DEL 6 i BRF-023C, oförändrat i BRF-023C2)
måste förbli read-only vid vanlig sidvisning - något måste alltså minnas
resultatet av en tidigare targeted kontroll UTAN att göra ett nytt
SCB-anrop varje gång en kommundetalj visas. Modellen är medvetet smal
(organisationsnummer + kommunkod + klassificering + en
Source/SourceReference-provenance-länk + tidsstämpel) - ingen kopia av
SCB:s råa svarsfält lagras permanent (de finns kvar i
`SourceReference.excerpt` som en JSON-sträng, för felsökning, men är
INTE modellens primära struktur). Append-only (ny rad per kontroll,
aldrig en UPDATE) följer samma evidensprincip som resten av systemet
(CLAUDE.md §11) - läsningen tar alltid den senaste raden per
(organisationsnummer, kommunkod).

### Rate limiter återanvänd utan ny kod

`ScbDiscrepancyService.checkOrganisation()` anropar
`ScbBusinessRegistryClient.fetchCompanies()` - exakt samma metod som
`ScbBusinessRegistryPopulationProvider` redan använder för kommun-scopade
hämtningar. Eftersom rate limitern (60/min, se BRF-023C:s korrigering av
ett tidigare dokumentationsfel) sitter INUTI klientens delade
`request()`-metod (inte i respektive anropare), ärver den nya, targeted
org.nr-kontrollen samma skydd helt utan ny kod - ett konkret exempel på
varför BRF-023A:s beslut att lägga rate limitern i klientlagret, inte i
varje enskild anropare, betalade sig i en helt oförutsedd framtida
användning.

## BRF-023D — SCB företagskontakt: server-sidig omvalidering istället för klienttillit

### Principen: SCB Telefon/E-post är en företagskontakt, inte en verifierad personkontakt

`BrfContact.category` har tre värden (BRF_GENERAL/BOARD_ROLE/
MANAGING_AGENT, BRF-021C). SCB Företagsregistrets Telefon/E-post säger
ingenting om VEM som svarar i den brevlådan - det kan vara en förvaltares
växel, en enskild styrelseledamots privata mobil, eller en helt allmän
föreningsadress. Att automatiskt anta någon av de mer specifika
kategorierna hade varit en gissning bortom vad källan faktiskt styrker.
Denna sprint låser därför `category=BRF_GENERAL` som den ENDA möjliga
klassificeringen för SCB-importerad kontakt - `BOARD_ROLE`/
`MANAGING_AGENT`/`BoardMember.email`/`BoardMember.phone` kan ALDRIG skapas
av denna kodväg (kontrollerat på tre nivåer: `ScbContactImportService`
hårdkodar `category: 'BRF_GENERAL'` i sitt enda `brfContact.create()`-
anrop; ingen kod i denna sprint rör `BoardMember` överhuvudtaget;
integrationstesterna asserterar explicit `boardMemberCount===0` och
`managingAgentId===null`/`role===null` efter en import).

### Server-sidig omvalidering: frontend väljer, servern hämtar

`ScbContactImportService.importSelected()` tar emot EN lista av
`{organisationNumber, field}` - aldrig ett värde. Detta är samma mönster
som redan fanns etablerat i `ApplyBolagsverketFieldsDto`
(`bolagsverket/apply/`, kommentar: "frontend skickar ENDAST fältnamn,
ALDRIG värden - backend hämtar alltid fräscha värden direkt från
Bolagsverket vid apply"). Anledningen är densamma i båda fallen: en
förhandsgranskning kan bli inaktuell mellan att den visas och att en
admin klickar "importera" (SCB kan ha uppdaterat sin data, eller en
annan session kan redan ha importerat samma värde) - att lita på ett
klientskickat värde hade öppnat för att importera data som INTE längre
stämmer med källan. Servern gör därför en EGEN, riktad
`fetchCompanies()`-uppslagning (samma `variabler`/`OrgNr (10 siffror)`-
mönster som `ScbDiscrepancyService.checkOrganisation()`, BRF-023C2) per
unikt organisationsnummer i importbegäran - grupperad så att telefon+
e-post för SAMMA organisation delar EN SCB-hämtning, inte två.

### Aldrig skriva över - en avvikande uppgift blir en additiv rad

`BrfContact` saknar en unik nyckel per (brfId, category, fält) - flera
samtidiga BRF_GENERAL-kontakter är explicit legitimt (BRF-021C). Denna
sprint utnyttjar det medvetet: om SCB visar ett värde som skiljer sig
från en redan lagrad BRF_GENERAL-kontakt skapas en NY rad med egen
`Source`/`SourceReference`-proveniens, den gamla raden rörs inte.
Idempotens hanteras separat (om det normaliserade värdet redan finns
identiskt lagrat uppdateras bara `lastObservedAt` på den befintliga
raden - ingen ny rad, ingen förlust av tidigare `verificationStatus`).
Detta följer samma "evidence är append-only, huvudfältet ändras aldrig
tyst" -princip som CLAUDE.md §12 etablerar för Agreement/AgreementService
- bara applicerad på en modell (BrfContact) som saknar ett eget
huvudfält-vs-evidens-isär, och löser det istället genom att låta flera
rader samexistera.

### `ScbBusinessContactObservation` - varför inget nytt Prisma-schema

Kontraktet mellan "rå SCB-rad" och "något en tjänst kan resonera om"
behövde inte bli en databastabell: det lever bara under exekveringen av
EN preview- eller import-request, skrivs aldrig till disk i sin helhet
(bara de fält som faktiskt godkänns för import blir en `BrfContact`-rad).
Detta skiljer det medvetet från BRF-023C2:s
`ScbPopulationDiscrepancyCheck`, som BEHÖVDE en tabell eftersom
täckningssidan måste kunna visa en tidigare kontrolls resultat UTAN ett
nytt SCB-anrop (en genuint read-only-krav). Kontaktförhandsgranskningen
har inget motsvarande "visa gammalt resultat utan nytt anrop"-krav - varje
sidvisning av `/brfs/population/contacts` börjar om från ett explicit,
medvetet klick.

### Återanvänt filter garanterar konsekvent exkludering utan specialkod

`ScbContactPreviewService` importerar `buildActiveBrfFilterBody()` -
samma funktion (nyligen gjord fristående exporterad, tidigare en privat
metod på `ScbBusinessRegistryPopulationProvider`) som BRF-023B:s
population-provider redan använder för `countMunicipality()`/
`fetchMunicipality()`. Konsekvensen: en organisation som är INACTIVE
(Garvaren 6) eller registrerad i fel säteskommun (Timmerbyn 1) kan aldrig
dyka upp i en kontaktförhandsgranskning för Askersund - inte för att
någon kod känner till just dessa två organisationer, utan för att de helt
enkelt aldrig finns i den rådataström som `fetchCompanies()` returnerar
för det filtret. Samma "generellt filter, aldrig namngiven specialkod"-
princip som BRF-023C2 etablerade för avvikelseklassificering.

## BRF-023E — Skalning av en redan verifierad pipeline: asynkron livscykel, databasnivå-race-säkerhet, staleness som ett wrapper-begrepp

### Varför en EGEN run/item-modell, inte en återanvänd `BrfPopulationDiscoveryRun`

BRF-023E övervägde uttryckligen att återanvända
`BrfPopulationDiscoveryRun`/`BrfPopulationRunSample` (samma livscykel-
enum, redan asynkron, redan testad mot klientdisconnect sedan BRF-019J).
Den modellen är dock byggd kring en helt annan uppsättning begrepp -
crawl-kvalitetsräknare (`catalogPagesFetched`, `timeouts`, `http404` m.m.)
och Bolagsverket-verifieringsräknare (`verifiedBrf`, `notBrf`,
`candidatesCreated` m.m.) - som en kontaktpreview inte har NÅGON
motsvarighet till. Att bolta ~15 nya, för alla andra radtyper irrelevanta
kolumner på en redan stor modell hade gjort BÅDA svårare att förstå -
exakt samma avvägning som redan motiverade BRF-023C2:s egna
`ScbPopulationDiscrepancyCheck` istället för att återanvända
`BrfPopulationRunSample`. Lösningen: en HELT EGEN, minimal modell
(`ScbContactPreviewRun`/`ScbContactPreviewItem`), men som ÅTERANVÄNDER
`BrfPopulationRunStatus`-enumet oförändrat - livscykeln
(PENDING/RUNNING/COMPLETED/FAILED/CANCELLED) är identisk, bara
domändatan runt den skiljer sig.

### Databasnivå-race-säkerhet: ett partiellt unikt index, inte bara en applikationskontroll

BRF-019B/023B:s befintliga "en aktiv körning per scope"-kontroll är ett
rent applikationslager-mönster: `findFirst()` följt av `create()`, med
ett teoretiskt race-fönster mellan de två anropen. BRF-023E:s
uttryckliga krav ("race-säkert på databasnivå/transaktionsnivå, inte
bara frontend-disable") krävde något starkare. Lösningen: ett PARTIELLT
unikt Postgres-index -

```sql
CREATE UNIQUE INDEX scb_contact_preview_run_active_municipality_idx
  ON scb_contact_preview_run(municipality_code)
  WHERE status IN ('PENDING', 'RUNNING');
```

- garanterar att Postgres SJÄLV avvisar en andra samtidig aktiv körning
för samma kommun, oavsett hur många parallella requests som kapplöper
förbi `findFirst()`-kontrollen. `ScbContactPreviewService.startPreview()`
behåller ändå `findFirst()`-kontrollen FÖRST (ett bättre, tydligare
felmeddelande i normalfallet) men fångar även Prismas `P2002`
(unique-violation) från `create()` som en likvärdig, garanterat
korrekt fallback. Verifierat med ett riktigt `Promise.allSettled()`-
dubbelanrop direkt mot `prisma.scbContactPreviewRun.create()` i
testsviten (kringgår medvetet service-lagrets egen kontroll) - exakt en
lyckas, en kastar.

### Staleness som ett wrapper-begrepp, inte en ändring av den redan verifierade importtjänsten

BRF-023D:s `ScbContactImportService.importSelected()` gör ALLTID en
egen, färsk SCB-uppslagning per organisationsnummer innan skrivning -
den littar redan aldrig på ett cachat/skickat värde. Detta betyder att
importresultatets KORREKTHET är oberoende av hur gammal förhandsgranskningen
är. BRF-023E:s staleness-krav (DEL 23) handlar istället om något annat:
att förhindra att en administratör agerar på en förhandsgranskningens
SIFFROR (matchning, antal, klassificering) när de kan ha blivit
inaktuella, även om den faktiska importen tekniskt sett fortfarande
skulle vara säker. Lösningen respekterar därför uttryckligen "återanvänd
BRF-023D:s importtjänst OFÖRÄNDRAD" (DEL 2): staleness beräknas och
kontrolleras HELT i `ScbContactPreviewService`/kontrollerlagret
(`isRunStale()`, samma 30-dagars `SCB_COVERAGE_STALE_THRESHOLD_MS` som
BRF-023C redan etablerat och motiverat) - `ScbContactImportService` vet
ingenting om preview-körningar eller staleness, och dess egen
`ScbContactImportOutcome`-typ ändras inte. Den nya `SKIPPED_STALE`-
outcome-varianten existerar ENDAST i kontrollerlagrets bredare
svarstyp, som en ren tillläggning ovanpå den återanvända tjänstens
resultat.

### `getScbContactAvailabilityForBrfIds()` - ett additivt read-model, inte en ny primary action

DEL 26 ställde en explicit vägvalsfråga: en ny `BrfActionType` (t.ex.
`IMPORT_SCB_CONTACT`) eller en sekundär tillgänglighetsindikator ovanpå
den redan etablerade `computeRecommendedAction()`-logiken (BRF-022A)?
En ny `BrfActionType` hade krävt ändringar i den redan väl beprövade,
rent-funktions-baserade prioriteringsordningen (KRAVER_GRANSKNING >
BLOCKERAD > PAGAR > SAKNAS > SOKT_INGA_FYND) - och SCB-kontakttillgänglighet
är konceptuellt annorlunda: det är inte "ett steg i datakompletteringen
som saknas", utan "en känd, väntande möjlighet som inte behöver blockera
något annat". Lösningen (alternativ A) lägger `getScbContactAvailabilityForBrfIds()`
som en helt separat, batchad frågemetod på `BrfCompletenessService` -
returnerar `Map<brfId, true>` ENDAST för BRF:er med en färsk (icke-STALE),
COMPLETED, importerbar (VALID + NEW/DIFFERENT_EXISTING_VALUE) preview-post.
`computeRecommendedAction()` självt är HELT oförändrat. `/brfs`/BRF-
detaljsidan kombinerar båda signalerna i UI:t (en badge/informationsruta
bredvid, aldrig i stället för, den befintliga rekommendationen) utan att
någon backend-prioriteringslogik behövde röras.

## BRF-024A — Selektiv kandidatgenerering som ett tunt lager ovanpå en redan delad kärna

BRF-024A gav SCB Företagsregister en tydligare, uttryckligt beslutad roll
(officiell populationskälla för "vilka BRF:er saknas i portalen?") utan
att bygga någon ny pipeline. Den centrala arkitekturfrågan var: hur skapar
man kandidater för ett ADMINISTRATÖRSVALT DELURVAL av en redan
klassificerad förhandsgranskning, utan att duplicera BRF-023B:s
helpopulations-matchnings-/verifierings-/skrivlogik?

### Extrahera delad logik FÖRE ny kod, inte en parallell kopia

`executeScbDiscovery()` (BRF-023B) hade en ~110-raders inline-loop som
gjorde `matchAgainstExistingBrf()` → `BrfCandidateService.findExistingForRecord()`
→ Bolagsverket-verifiering → `upsertFromMatch()` per post, med 13 lokala
räknar-variabler. Att skriva en ny metod för det selektiva flödet hade
oundvikligen dupplicerat den logiken (eller, värre, driftat isär över
tid). Lösningen: extrahera loopen till en delad privat metod
`processCandidateRecords(runId, records, municipality,
matchMunicipality, existingByOrgNumber, sourceId, counters)` + ett
`CandidateGenerationCounters`-värdeobjekt, verifierat beteendebevarande
(hela testsviten grön, oförändrad, direkt efter refaktorn - INNAN den
nya `createCandidatesFromMissing()` överhuvudtaget skrevs). Både
`executeScbDiscovery()` (helpopulation) och `createCandidatesFromMissing()`
(urval) anropar nu samma metod - matchning, cross-provider-dedupe
(`findExistingForRecord()` är redan global/källoberoende, så DEL 16 kräver
INGEN ny kod alls) och Bolagsverket-gaten kan aldrig ge olika facit
beroende på vilken väg som användes för att komma dit.

### Sample-anrikning istället för en andra SCB-hämtning

Ett urvalsbaserat kandidatskapande sker (per definition) EFTER en redan
kört preview - poängen är att slippa hämta om samma data. Lösningen var
additiv: `BrfPopulationRunSample` fick 9 nya nullbara kolumner (adress,
postort, registreringsdatum, källstatus, SätesKommun m.fl.) som
`classifyAndPersistSamples()` redan skriver vid PREVIEW-tillfället. En ny
funktion, `sampleToPopulationRecordInput()`, återskapar en fullständig
`PopulationRecordInput` från en persisterad sample-rad - `createCandidatesFromMissing()`
gör därför ALDRIG ett eget `fetchMunicipality()`-anrop (verifierat
explicit i testsviten: `provider.fetchCalls`/`countCalls` oförändrade
före/efter). Detta krävde en andra, uppföljande migration när det visade
sig att `upsertFromMatch()`s `descriptiveData` även behöver `address`/
`county`/`organisationForm` - fält den första migrationen missat.

### DiscoveryScopeAuthorization måste gälla VARJE skarp kandidatskrivande väg, inte bara den första

Ett genuint säkerhetsfynd under sprinten: den nya
`createCandidatesFromMissing()` skrevs initialt UTAN samma
`DiscoveryScopeAuthorization`-kontroll som `startScbDiscovery()` redan
har (BRF-023B). Eftersom BÅDA metoderna i slutänden skriver riktiga
`BrfCandidate`-rader är gaten en egenskap hos "skarp kandidatgenerering
för en kommun", inte hos en specifik entry point - att lägga
kontrollen bara på den ursprungliga metoden hade låtit den nya,
urvalsbaserade vägen kringgå ett administrativt godkännande helt och
hållet. Upptäckt live (Partille syntes inte i "Aktiverade sökområden"
innan piloten kördes) och fixad INNAN någon kandidat skapades för en
oaktiverad kommun. Lärdomen generaliserar: när en delad skrivoperation
får en ny anropsväg måste varje säkerhetskontroll som gäller operationen
följa med till den nya vägen - en refaktorering som delar LOGIK men
glömmer en av flera GATES bredvid den är en tyst regression.

### Täckningen är en ögonblicksbild, inte en levande vy - samma princip som BRF-023E

`ScbCoverageService.getDetail()` läser samples från den SENASTE PREVIEW-
körningen (mode=PREVIEW) för en kommun - `matchResult` per sample skrivs
EN gång, vid klassificeringstillfället, och uppdateras aldrig i
efterhand. En kandidat skapad via `createCandidatesFromMissing()`
(mode=DISCOVERY, en annan runrad) syns därför INTE i coverage förrän en
NY preview körs. Detta är en medveten konsekvens av samma designval som
BRF-023E redan dokumenterat för kontaktpreviews ("en preview är en
ögonblicksbild, inte en levande vy") - att i stället göra coverage läsa
"senaste kända candidateId per org.nr live" hade krävt att den
schemafria COUNT_ONLY/ANALYZED/STALE-härledningen (BRF-023C) fick en
helt annan datakälla än samples, och riskerat att två kommuner med olika
körhistorik fick olika svarstyp av samma fråga. Live-verifierat i
Partille-piloten: en uppföljande, read-only preview (ingen ny kandidat)
höjde `knownCoveragePercent` korrekt från 32,3 % till 47,7 % medan
`registeredCoveragePercent` förblev exakt 15,4 %.

## BRF-024B — Granskning och promotion som tunna, kontrollerade lager ovanpå oförändrad kärnlogik

BRF-024B gjorde gransknings-/promotionssteget batchbart och gav
kandidatlistan proveniens/riskvarningar - men den centrala arkitektur-
principen var att INTE bygga en andra approve-/promotionsimplementation,
och att lösa BRF-024A:s egen, redan dokumenterade snapshot-begränsning
istället för att bygga runt den.

### Två olika eligibility-gränser för samma handling, medvetet

`BrfCandidateService.approve()` (BRF-019B) har ALDRIG haft en
`candidateStatus`-precondition - en människa kan godkänna en PENDING-
kandidat oavsett Bolagsverket-utfall (testat explicit: en kandidat med
`verificationOutcome=LOOKUP_ERROR` kan godkännas, eftersom en människa kan
ha extern kunskap som väger tyngre än ett inkonklusivt maskinellt
uppslag). Det är en medveten, redan etablerad design - BRF-024B ändrade
den INTE.

Ett batch-godkännande är dock en annan risksituation: ett brett
kryssruteurval kan lätt av misstag inkludera en kandidat som redan är
REJECTED/DUPLICATE/IMPORTED/NOT_BRF/IDENTITY_CONFLICT - och att tyst
skriva om en sådan tillbaka till APPROVED vore en överraskande,
svårupptäckt sidoeffekt (särskilt för IMPORTED, vars `linkedBrfId` redan
pekar på en riktig `Brf` - en godkännande-omstart där hade varit
meningslös och förvirrande). Lösningen: en NY, striktare
eligibility-gräns (`candidateStatus === PENDING`) lever ENDAST i
`batchApprove()`, som en förkontroll FÖRE den oförändrade `approve()`
anropas. Den enskilda "Godkänn"-knappen på `/brfs/candidates` fortsätter
anropa exakt samma `approve()` som förut, med exakt samma (avsiktligt
permissiva) beteende. Två eligibility-regler för samma underliggande
mutation är inte en inkonsekvens här - de svarar på olika frågor
("kan en människa fatta detta beslut nu?" kontra "är detta ett SÄKERT
massurval att fatta beslutet över?").

### Batch-wrappern äger ALDRIG transaktionen - `promote()` gör redan det rätta

`promote()` (BRF-021A) har redan sin egen `$transaction` PER kandidat
(omkontroll av `linkedBrfId`/befintlig `Brf` med samma org.nr, under
låset). `batchPromote()` är därför medvetet bara en enkel `for`-loop som
anropar `promote()` en gång per kandidat-id och fångar dess exceptions -
ALDRIG en egen, större transaktion som omsluter hela batchen. Detta är
inte bara enklare, det är den ENDA korrekta lösningen givet DEL 13:s krav
("ett fel på kandidat 5 får inte rulla tillbaka lyckade kandidat 1-4") -
en gemensam transaktion hade gjort exakt motsatsen. `promote()`s egna,
redan etablerade fel (`UnprocessableEntityException` för ouppfyllda
preconditions, `NotFoundException` för en okänd kandidat) mappas i
wrapper-lagret till SKIPPED respektive FAILED - ingen ny
valideringslogik, bara felkategorisering av samma, redan korrekta fel.

### Proveniens som en läsning av samples, inte ett nytt fält på kandidaten

`BrfCandidate`s egna beskrivande fält (`name`/`address`/...) skrivs över
av VARJE ny observation (`upsertFromMatch`s existing-gren, BRF-019B/
024A) - det är en medveten, redan etablerad idempotens-princip ("senaste
observationen vinner på huvudfältet"). Det betyder att en tidigare
källas EXAKTA värden inte överlever på kandidatraden när en annan källa
senare re-observerar samma organisationsnummer. DEL 2:s krav ("visa BÅDA
källorna om båda observerat") kunde alltså INTE lösas genom att läsa
kandidatraden - lösningen (`getSourceObservations()`) läser istället
`BrfPopulationRunSample` direkt: en batch-fråga (`kind=MATCH`,
`organisationNumber IN (...)`) grupperad per (org.nr, källa), där den
SENASTE samplen per par vinner. Detta kräver noll nytt schema (samma
mönster som BRF-024A:s egen sample-anrikning) och är strukturellt
garanterat att aldrig missa en källa, eftersom varje population-körning
(preview ELLER skarp) redan skriver en sample-rad oavsett om kandidaten
redan fanns.

### En läsmodell som upptäckte en verklig lucka: äldre kandidater utan eget kommun-kod

`getDiscrepancyChecks()` behövde koppla varje kandidat till dess senaste
`ScbPopulationDiscrepancyCheck` (scopad till `(organisationNumber,
municipalityCode)`). Ett första utkast litade på `BrfCandidate.
municipalityCode` rakt av - men äldre SvenskBRF-kandidater (skapade före
BRF-023B) har ALDRIG haft det fältet ifyllt, bara den lösa
kommun-TEXTEN (`municipality`). Utan en fallback hade dessa kandidaters
avvikelsekontroller (t.ex. Partilles "Sälen"-poster) tyst aldrig visats i
granskningsvyn, trots att kontrollerna faktiskt fanns persisterade.
Lösningen slår upp koden via det officiella kommunregistret
(`normalizeMunicipalityName()` - samma normalisering HTTP-gränsen redan
använder för att undvika "Mölndal"/"mölndal "-varianter) ENDAST för de
kandidater som saknar en egen kod, batchat (en `IN`-fråga för samtliga
unika kommunnamn i den aktuella sidan/kandidaten), inte en fråga per
kandidat.

### Coverage-refresh triggas från VARJE plats som kan ändra vad coverage mäter

BRF-024A dokumenterade själv att täckningen är en ögonblicksbild av
senaste PREVIEW-körningen och rekommenderade explicit att UI:t borde köra
om en färsk preview automatiskt. BRF-024B gjorde det - men på TVÅ olika
sidor, eftersom två olika handlingar kan förändra vad en färsk preview
skulle visa: `/brfs/population`s `handleCreateCandidates()` (en ny
kandidat kan bli KNOWN_CANDIDATE istället för MISSING) och
`/brfs/candidates`s `handleBatchPromote()` (en befordrad kandidat kan bli
REGISTERED_BRF istället för KNOWN_CANDIDATE). Båda återanvänder EXAKT
samma `startScbPreview()`/`fetchScbPreviewRun()`-par - ingen ny
refresh-endpoint. Refreshen körs alltid EFTER att huvudhandlingens eget
resultat redan är satt (candidateCreationRun/batchPromoteResults), i ett
eget `try/catch` som aldrig kan påverka det redan beslutade utfallet -
en refresh-miss visar bara en mjuk textrad, aldrig ett fel som ser ut som
att kandidatgenereringen/promotionen misslyckades.

## BRF-024D — SearchProvider: en leverantörsoberoende observationskälla, inte en sanningskälla

BRF-024C bevisade i kod OCH i en live förhandsgranskning att gapet mellan
"vi vet att en BRF finns" och "vi vet var dess webbplats/årsredovisning
finns" beror på att ingen riktig sökmotorintegration någonsin byggts -
`ExternalSourcesService.runDiscovery()` kan bara VERIFIERA ett redan känt
`Brf.website`, den kan aldrig HITTA ett nytt. BRF-024D bygger den
arkitekturen, men den centrala designprincipen genomsyrar allt: en
`SearchProvider` är en OBSERVATIONSKÄLLA (precis som SvenskBRF eller en
crawlad webbsida), aldrig en sanningskälla - exakt samma förtroendemodell
som redan gäller för Bolagsverket-jämförelsen och SCB-populationen.

### Den fullständiga discovery-kedjan

```
SCB (officiell populationskälla)
  → BrfCandidate (granskning)
    → Bolagsverket (verifieringskälla - identitet/organisationsform)
      → Brf (endast efter mänsklig promotion)
        → SearchProvider (discovery/OBSERVATION - BRF-024D, ALDRIG sanning)
          → SearchResult (kandidat-URL, ALDRIG en godkänd källa)
            → SafeFetch + identitetskontroll (samma SSRF-/robots.txt-skydd som all annan crawling)
              → ExternalSourceCandidate / DocumentCandidate (PENDING)
                → mänsklig granskning
                  → godkänd källa / importerat Document
```

SvenskBRF sitter vid sidan av denna kedja som en KOMPLETTERANDE katalog-/
dokumentkälla (samma roll den redan haft sedan BRF-019B/024A) - den
konkurrerar inte med SCB om att vara den officiella populationskällan,
och den konkurrerar inte med en framtida `SearchProvider` om att vara
sökvägen till en okänd webbplats; den är en egen, alternativ observations-
källa som redan har sin egen `PopulationProvider`/connector-integration.

### Varför `SearchProvider` INTE fick bli en generell "extern data"-abstraktion

Ett frestande men fel alternativ hade varit att bygga `SearchProvider` som
en bred, generell "hämta extern data om en BRF"-abstraktion som även
SvenskBRF/Bolagsverket kunde implementera. Det hade brutit mot ett redan
etablerat mönster: varje extern källa i denna kodbas (SCB Företagsregister,
SCB PxWebApi, Bolagsverket, SvenskBRF, allabrf.se) har sin EGEN, smala
klient med sin egen autentisering/rate limit/felmodell, eftersom de är
genuint olika API:er med olika förtroendekaraktär (en myndighets
registerdata är inte samma sak som en sökmotors indexerade sidor).
`SearchProvider`s kontrakt (`SearchQuery`/`SearchResultItem`/
`SearchResponse`) är därför MEDVETET smalt och specifikt för "sök text,
få tillbaka rankade URL-träffar" - exakt det en sökmotor-API faktiskt gör,
inget mer.

### Nullable-config-registryt är inte bara en NestJS-bekvämlighet

`SearchDiscoveryModule`s `SEARCH_PROVIDER`-token faller tillbaka till
`DisabledSearchProvider` när `loadSearchProviderConfig()` returnerar
`null` - EXAKT samma mönster som `ScbBusinessRegistryModule`/
`BolagsverketModule`. Detta är inte bara kodåteranvändning: det är den
mekanism som gör att CLAUDE.md §2:s stoppregel ("ingen extern sökmotor
utan konkret behov och godkännande") kan vara en KÖRTIDSSTATUS
(`PROVIDER_NOT_CONFIGURED`) istället för en kompileringstidsspärr. Hela
resten av systemet (query-byggare, klassificering, identitetskontroll,
preview-API, UI) fungerar och är fullt testbart UTAN att en enda rad kod
behöver skrivas om den dag ett leverantörsbeslut fattas - bara en ny gren
i modulens `useFactory` krävs.

### Varför förhandsgranskningen inte fick ett eget observationsschema

Sprintuppdraget krävde ett uttryckligt "reuse-first"-beslut innan någon ny
tabell fick övervägas (DEL 11). `ExternalSourceCandidate`/
`DocumentCandidate` hade redan `discoveryMethod` (med ett existerande
`SEARCH`-värde i `DiscoveryMethod`-enumen, satt men aldrig använt sedan
BRF-004D) och ett eget evidenslager - den enda saknade biten var ETT fält
för att spara läsbar frågeproveniens ("vilken sökfråga/rank hittade
detta") på en FAKTISKT SKAPAD kandidat, vilket löstes med en enda ny
nullable `notes`-kolumn på `ExternalSourceCandidate` (`DocumentCandidate`
hade redan exakt ett sådant fält - modellerna beskrivs redan i
schemakommentaren som strukturellt likvärdiga). Själva
FÖRHANDSGRANSKNINGEN (innan något sparas) behöver INGET schema alls - den
är, precis som BRF-024C:s `previewAnnualReportDiscovery()`, en ren
in-memory-beräkning som returneras direkt som ett API-svar och aldrig
rör databasen. Detta höll schemaförändringen till exakt en additiv,
icke-brytande kolumn istället för ett helt nytt observationslager.

### Kandidatgenerering återanvänder `addManualCandidate()`, blir aldrig en tredje skrivväg

`SearchDiscoveryService` skapar ALDRIG en `ExternalSourceCandidate`/
`DocumentCandidate` direkt. Den anropar
`ExternalSourcesService.addManualCandidate()`/
`DocumentDiscoveryService.addManualCandidate()` - samma metoder en
människa redan använder för att manuellt registrera en käll-URL - nu
utökade med en valfri `discoveryMethod`/`notes`-parameter (default
oförändrat `MANUAL`-beteende). Konsekvensen: identitetskontroll,
idempotens (`brfId_url`-unikhet), och den mänskliga PENDING-granskningsgaten
är per definition EXAKT samma kod oavsett om kandidaten kom från en
manuell registrering eller ett sökfynd - det finns ingen tredje, parallell
skrivväg att av misstag glömma hålla i synk.

### BRF-024E0 — kostnads-/usage-lagret är en observatör av discovery-kedjan, aldrig en del av den

BRF-024E0 lade en administrativ säkerhets-/kostnadsmodell OVANPÅ denna
kedja utan att röra den: `SearchProviderUsage` skrivs som en sidoeffekt av
`SearchDiscoveryService.previewSearchDiscovery()` (EN rad per batch-
körning, härledd från redan returnerade `queriesExecuted`/
`technicalErrors` - ingen ny räknare i själva query-loopen). `SearchMethod`
(BRAVE_API/GOOGLE_MANUAL/KNOWN_SOURCES_ONLY) är medvetet INGET
Prisma-enum - det är ett rent request-/UI-val som avgör vilken kod som
körs vid ETT tillfälle, inte ett attribut en rad någonsin behöver minnas
i efterhand. Kostnadsberäkningen (`search-cost-estimate.ts`) är en helt
fristående, ren funktion som varken känner till `SearchProvider`-
kontraktet eller query-buildern - den tar bara `targetBrfCount ×
queriesPerBrf × pris`. "Målgruppen" (DEL 5) återanvänder EXAKT samma
"redan klar"-villkor som `brf-completeness.ts`s `computeWebbkalla()`
(känd webbplats ELLER godkänd/crawlad kandidat) - en gemensam definition
i stället för att kostnadsgaten och completeness-motorn av misstag kunde
komma i otakt om samma regel underhölls på två ställen. Se
DOKUMENTATION.md (2026-08-24, SPRINT BRF-024E0) för fullständig
motivering, inklusive varför DEL 9 (early-stop i själva query-loopen)
medvetet INTE implementerades denna sprint.

### BRF-024E1 — källprioriterad pipeline som ett separat orkestreringslager, och identitet ≠ källtyp

BRF-024E1 ändrade INTE `SearchProvider`-kontraktet, query-klassificeringens
grundprinciper eller `SearchDiscoveryService` (BRF-024D/E/E0, som fortsatt
finns kvar oförändrad för "sök båda intents samtidigt"-vägen). Istället
byggdes en HELT NY, separat tjänst (`SearchDiscoveryPipelineService`) som
komponerar redan befintliga byggstenar - `buildWebsiteOnlyQuery()`,
`SearchIdentityChecker`, `ExternalSourcesService.addManualCandidate()`,
`DISCOVERY_PROVIDERS` (samma providers `DocumentDiscoveryService` redan
kör), `DocumentDiscoveryService.addManualCandidate()` - i en ny,
billigare ORDNING. Detta var ett medvetet arkitekturval: att retrofit:a
den nya, striktare "1 query + interfolierad identitetskontroll"-logiken
in i `SearchDiscoveryService.previewOneBrf()` (som redan kör en hel
querybudget som batch innan identitetskontroll ens börjar, och har ett
stort antal befintliga tester låsta mot det beteendet) hade inneburit
betydligt högre regressionsrisk än att skriva ny, fristående
orkestreringskod ovanpå oförändrade primitiver.

**Ett empiriskt bekräftat designprincip-fynd:** en riktig livepilot
(2026-08-24, 5 Partille-BRF:er, se DOKUMENTATION.md) visade att Brave
Steg 2-frågor för samtliga BRF:er utan känd webbplats gav en
VERY_HIGH-identitetsträff på tredjepartskataloger (allabrf.se,
bolagsfakta.se) - alltså sidor som legitimt nämner föreningens rätta
namn/org.nr utan att vara föreningens EGEN domän. Detta bekräftar
konkret varför `KNOWN_DIRECTORY_HOSTNAMES` (BRF-024D/E) måste finnas som
en SEPARAT spärr FÖRE identitetskontrollen, inte ersättas av den:

```
IDENTITET   = "är detta RÄTT FÖRENING?" (org.nr/namn på sidan)
KÄLLTYP     = "är detta föreningens EGEN officiella webbplats?"
```

En hög identitetskonfidens svarar bara på den FÖRSTA frågan. Listan
utökades med de två nya, empiriskt bekräftade domänerna - MEN spärren
gäller uteslutande `OFFICIAL_WEBSITE`-klassificeringen
(`classifySearchResult()`s `ANNUAL_REPORT`-gren kontrollerar aldrig
katalog-hostnamnet alls) - en katalogsida är fortsatt en fullt giltig
ANNUAL_REPORT-källa (allabrf.se visade sig i samma pilot vara ett äkta
PDF-arkiv med riktiga årsredovisningar) och en fullt giltig plats att
lokalt crawla för dokument. "Blockera domänen" och "blockera domänen som
OFFICIAL_WEBSITE-kandidat" är alltså MEDVETET olika saker i denna
kodbas.

**WorkQueue-gränsen (DEL 22/23):** `WorkQueueExecutorService` har inget
konstruktorberoende alls till `SearchDiscoveryService`/
`SearchDiscoveryPipelineService`/`SEARCH_PROVIDER` - detta är inte en
tillfällighet utan en medveten arkitekturgräns, säkrad med en egen
källkodsvakt (`work-queue-executor.search-budget-guard.spec.ts`). Ett
enda "Starta"-klick i Arbetskön (som saknar en egen kostnadsgate-dialog)
ska ALDRIG kunna utlösa ett betalt externt sökanrop.

### BRF-068 — omvärdering av en BEFINTLIG kandidat är read-only-komposition, ingen ny identitetsmotor

BRF-068 (website verification & reconciliation) behövde svara på en annan
fråga än de tidigare sprintarna ovan: inte "hitta en ny kandidat", utan
"är en KANDIDAT SOM REDAN FINNS i databasen fortfarande korrekt bedömd med
DAGENS regler?" (t.ex. en kandidat skapad före en denylist-utökning eller
innan identitetsscoringen förbättrades). Den nya `WebsiteCandidateRescoringService`
är medvetet INGEN parallell identitetsmotor - den komponerar exakt samma
byggstenar som resten av kapitlet ovan (`isKnownDirectoryHost()` FÖRST,
utan nätverksanrop; annars `SearchIdentityChecker.checkWebsiteIdentity()`,
samma `computeExternalSourceIdentityConfidence()`-regler). Skillnaden mot
`SearchDiscoveryPipelineService` är att den tar en redan existerande
`ExternalSourceCandidate`-rads URL som indata istället för att generera en
ny sökfråga - och den gör ALDRIG en skrivning (ingen status-/apply-ändring),
bara ett rapportobjekt (rekommendation + evidens + vilken specifik signal
som saknas för ett godkännande).

En kompletterande, REN funktion (`deriveWebsiteSignalsFromDocumentCandidates()`)
löser en annan, angränsande fråga: en BRF utan känd webbplats kan ändå ha
redan hittade dokumentkandidater vars URL:er avslöjar en trolig egen domän
(DEL 12) - "föreningens dokument råkar ligga på just DEN här domänen" är en
gratis, redan tillgänglig signal, till skillnad från en ny betald sökning.
Samma `isKnownDirectoryHost()`-spärr filtrerar bort delade PDF-hoster/CDN:er
(svenskbrf.se, en generisk molnlagringsdomän) - en dokumentfil som råkar
ligga på en delad host är INTE bevis för att den hosten är föreningens egen
webbplats, exakt samma princip som "IDENTITET ≠ KÄLLTYP" ovan.

### BRF-069 — apply är en atomisk claim-transaktion, directory-blocket är absolut och historieoberoende

`WebsiteReviewService.applyCandidate()` är den ENDA kodvägen som skriver
till `Brf.website` från en granskad kandidat. Två arkitekturella beslut är
värda att permanentas:

**1. Directory-kollen körs FÖRST, mot den AKTUELLA denylistan, oavsett vad
candidate-raden historiskt säger.** En kandidat kan ha blivit `APPROVED`
med `VERY_HIGH`-konfidens INNAN en domän lades till
`KNOWN_DIRECTORY_HOSTNAMES` (se BRF-066/068 för konkreta, redan inträffade
exempel) - `applyCandidate()` litar därför ALDRIG på lagrad status/
confidence för detta specifika villkor, utan kör `isKnownDirectoryHost()`
om, varje gång, direkt i transaktionen. Samma princip som redan gäller för
`computeBulkApprovalEligibility()` (BRF-054): en skarp skrivning omvärderar
ALLTID de hårda spärrarna på nytt, en förhandsgranskning är aldrig en
garanti.

**2. Konkurrenssäkerhet via en atomisk `updateMany`-claim, inte en högre
transaktionsisoleringsnivå.** `tx.externalSourceCandidate.updateMany({
where: { id, appliedAt: null }, data: {...} })` - Postgres radlåsning
under `UPDATE` gör att en andra, samtidig transaktion som försöker samma
sak måste vänta tills den första committat, och därefter omvärderar sitt
eget `WHERE appliedAt: null`-villkor mot det nu committade (icke-null)
värdet, vilket ger `count: 0`. Detta är samma "atomisk claim"-idiom som
redan användes av `SearchExecutionCacheService` (BRF-060) och
`DocumentImportBatchRun` (BRF-053) - ingen ny mekanism, bara en tredje
tillämpning av ett redan etablerat mönster. Verifierat LIVE med ett
riktigt `Promise.all()`-samtidighetstest mot dev-databasen (inte bara
resonerat fram) - exakt en `APPLIED` + en `ALREADY_APPLIED`, aldrig två
skrivningar till `Brf.website`.

**Relaterat, redan existerande mönster (BRF-049) utökat till en TREDJE
modell:** `appliedAt`/`appliedById` skilt från `reviewedAt`/`reviewedById`
fanns redan på `BoardMember`/`BrfContact` - "en granskning är inte samma
sak som en apply" gäller nu även `ExternalSourceCandidate`. Se CLAUDE.md
för den generella regeln.

## BRF-024E2 — en sökträff är inte ett dokument: verifieringsgaten mellan discovery och kandidat

BRF-024E1:s FAS C-livekörning (2026-08-24, 3 riktiga Partille-BRF:er)
avslöjade en principiellt viktig lucka: samtliga 3 "fynd" (booli.se,
krafman.se, bolagsfakta.se) blev `DocumentCandidate`-rader trots att
INGEN av URL:erna faktiskt var en PDF (`identityConfidence=LOW`,
`pdfInspectedAt=null` för alla tre). Orsaken var inte en bugg i
klassificeringen (`looksLikeAnnualReport()`, BRF-024D, oförändrad) - den
gör exakt vad den är till för: en RÅ, billig discovery-signal baserad på
titel/snippet/URL-mönster. Bristen låg i att FAS C:s dåvarande
implementation BEHANDLADE den råa signalen som om den redan vore en
bekräftelse, och skapade en kandidat av "bästa tillgängliga observation"
även när en faktisk verifiering aldrig lyckades.

### Fyra distinkta begrepp, tidigare sammanblandade till två

```
SÖKTRÄFF            "En sökmotor returnerade denna URL för denna fråga."
MÖJLIG DOKUMENTPLATS "Titel/URL/snippet SER UT som ett dokument."   (klassificering, billig, RÅ)
VERIFIERAD RESURS    "Vi har FAKTISKT hämtat URL:en och bekräftat att den ÄR en PDF." (verifiering, dyrare, SÄKER)
DocumentCandidate    En rad en människa kan granska.
```

Innan BRF-024E2 kunde steg 2 hoppa direkt till steg 4 utan att någonsin
passera steg 3. `document-resource-verification.ts`s
`verifyDocumentResource()` är nu den enda vägen mellan steg 2 och steg 4
i Steg 4-flödet (search-discovery-pipeline.service.ts) - en
`DocumentCandidate` kan ENDAST skapas efter en lyckad verifiering.

### Identitet ≠ källtyp ≠ dokumentstatus - tre oberoende axlar

BRF-024E1 dokumenterade redan att en hög IDENTITETSkonfidens (rätt
förening) inte bevisar KÄLLTYP (föreningens egen domän). BRF-024E2 lägger
till den tredje, oberoende axeln: varken identitet eller källtyp bevisar
DOKUMENTSTATUS (är detta faktiskt en hämtningsbar PDF?). En katalogsida
kan ha VERY_HIGH identitet (den nämner ju rätt förening) och ändå aldrig
vara ett dokument. Samma katalogsida kan dessutom LÄNKA till ett äkta
dokument (allabrf.se visade sig vara ett riktigt PDF-arkiv) - då är det
LÄNKEN, inte katalogsidan, som ska verifieras och bli kandidaten (DEL 5).
Ingen av de tre axlarna får någonsin ersätta någon av de andra två.

### Återanvänder `PdfIdentityInspector` oförändrad - upptäcker bara en redan befintlig, exakt signal

Den nya gaten introducerar INGEN ny PDF-hämtnings-/valideringslogik.
`PdfIdentityInspector.inspect()` (BRF-004B, oförändrad sedan dess) gav
REDAN `failureReason: 'WRONG_CONTENT_TYPE'` för en HTML-sida (eftersom
`PDF_FETCH_ALLOWED_CONTENT_TYPE_PREFIXES` bara tillåter application/pdf/
application/octet-stream) - denna signal fanns hela tiden, den lästes
bara aldrig av FAS C:s gamla fallback-logik. Detta är ett exempel på ett
mönster värt att komma ihåg: när en bugg upptäcks, undersök FÖRST om en
redan befintlig byggsten redan bär den signal som saknades, innan en ny
kontroll skrivs.

## BRF-025A — TV & Bredband: leverantörsroller som relationer, verifiering utan en parallell status

BRF-025A byggde TV & Bredband-sektionen ovanpå en modell som visade sig
redan vara nästan komplett (BRF-006). De två designbesluten som ÄNDÅ
krävdes är värda att dokumentera, eftersom de lätt hade kunnat lösas fel
- med en ny tabell respektive en ny, parallell verifieringsmekanism.

### En leverantörsroll är en relation, inte en ny tabell

`AgreementService` behövde kunna uttrycka TRE olika roller mot samma
sorts företag: leverantör (redan `supplier`), nätägare och
kommunikationsoperatör. Ett naturligt men FEL alternativ hade varit en
generell `Party`/`Company`-tabell med en `role`-kolumn, eller att
återanvända `supplier`-fältet för alla tre roller (vilket hade gjort det
omöjligt att veta VILKEN roll en given rad representerade). Lösningen:
`networkOwnerId`/`communicationsOperatorId` är två YTTERLIGARE, explicit
namngivna FK-relationer till samma `Supplier`-tabell
(`@relation("AgreementServiceNetworkOwner")` respektive
`@relation("AgreementServiceCommunicationsOperator")`, skilda från den
ursprungliga, nu också namngivna `@relation("AgreementServiceSupplier")`).
Samma företagsregister (och samma `SupplierService.findOrCreate()`-
dedupe), tre otvetydiga roller - ingen ny tabell, ingen tvetydig
delad kolumn.

### `DataQuality` är redan verifieringsmekanismen - `VerificationStatus` är för ett ANNAT mönster

Projektet har TVÅ etablerade "hur säkra är vi på detta?"-vokabulär:
`DataQuality` (VERIFIED/CALCULATED/INFERRED/UNKNOWN, på append-only
fältevidens - `AgreementFieldEvidence`/`AgreementServiceFieldEvidence`/
`PriceRecord`) och `VerificationStatus` (UNVERIFIED/VERIFIED/REJECTED/
OUTDATED, på kandidatliknande STAGING-rader som `BoardMember`/
`BrfContact`/`ExternalSourceFinding`). Sprintuppdraget bad uttryckligen
att välja "den modell som bäst följer befintliga projektprinciper" - och
`SourceInputDto` visade sig redan ha svaret: en manuell registrering
default:ar till `dataQuality=VERIFIED` ("en människa som skriver in
värdet direkt intygar det"), medan en framtida automatisk observation
(BRF-025B) ska sätta `INFERRED`. `DataQuality` är alltså REDAN
Agreement-familjens verifieringsmekanism - att lägga till en parallell
`verificationStatus`-kolumn på samma rader hade skapat två konkurrerande
sanningskällor för exakt samma fråga. `computeTvBredband()` (BRF-021D,
skärpt i BRF-025A) läser därför `dataQuality=VERIFIED` på
fältevidensraden för att avgöra completeness-status
(SAKNAS/KRÄVER_GRANSKNING/KLAR), inte ett nytt fält.

### Completeness-regeln blev striktare - en medveten, dokumenterad konsekvens

Innan BRF-025A räckte det att ETT `Agreement` existerade (oavsett om det
hade några tjänster alls) för att TV_BREDBAND-steget skulle räknas KLAR.
Det var en rimlig approximation när modellen saknade riktig data (BRF-
021D), men blev missvisande så fort en riktig completeness-skillnad
mellan "någon har börjat registrera" och "någon har bekräftat en riktig
uppgift" behövdes. Den nya regeln (ingen `AgreementService` → SAKNAS;
minst en men ingen VERIFIED → KRÄVER_GRANSKNING; minst en VERIFIED →
KLAR) bröt en befintlig testfixtur i work-queue-modulen (ett tomt
Agreement-skal som tidigare räknades som "klart") - fixturen
uppdaterades till att spegla en genuint komplett tjänst istället för att
mjuka upp regeln, eftersom den nya regeln är den korrekta.

## BRF-024E3 — träffkvalitet är ett separat problem från säkerhet, och löses med ranking, inte en ny gate

BRF-024E2:s A/B-livepilot (samma dag) bekräftade att verifieringsgaten
fungerar (0 falska `DocumentCandidate` mot tidigare 3) men avslöjade
samtidigt kvarvarande brus: booli.se/krafman.se/bolagsfakta.se dök upp
igen som `POSSIBLE_DOCUMENT_REFERENCE` - korrekt avvisade, men fortfarande
Brave-anrop som spenderades på lågvärdiga träffar. BRF-024E3 gjorde
INGEN ändring av `verifyDocumentResource()` eller dess femvägsutfall -
det är fortfarande den enda vägen till en `DocumentCandidate`. Istället
angreps ett annat, tidigare odiagnosticerat problem: den GAMLA
`buildAnnualReportQueries()`-ordningen (namn+"årsredovisning" följt av
namn+"årsredovisning" pdf) konsumerade HELA standardbudgeten (2
queries/BRF) på rent namnbaserade frågor - org.nr-frågorna byggdes, men
nåddes aldrig av `.slice(0, queriesPerBrf)`. En riktig livepilot mot
samma 3 BRF:er bekräftade fyndet direkt (`queriesExecuted` innehöll
uteslutande namnbaserade frågor).

### Query-ordning som en direkt spegling av vad som faktiskt konsumerar budgeten

Den nya ordningen (`search-query-builder.ts`) parar ihop ett namn ELLER
org.nr med "pdf" i VARJE query, och lägger org.nr-varianten som query
nummer TVÅ (inte fyra) - så att en 2-query-standardbudget garanterat
provar BÅDA identitetssignalerna, inte bara namnet. Detta är inte en ny
budgetmekanism (samma `SEARCH_BUDGET`/`clampQueriesPerBrf` som förut) -
bara en ändrad PRIORITETSORDNING inom en oförändrad budget. Steg 4:s
egen standard sänktes dessutom separat till 2 (inte den delade,
generella defaulten på 3 som fortsatt gäller för BRF-024D/E0:s äldre
`SearchDiscoveryService`) - en egen konstant
(`EXTERNAL_DOCUMENT_SEARCH_DEFAULT_QUERIES_PER_BRF`) istället för att
ändra ett delat värde flera anropsplatser litar på.

### En ny, additiv rankingmodul - aldrig en blocklista

`annual-report-source-classification.ts` är medvetet en HELT SEPARAT
modul från `result-classification.ts`s `KNOWN_DIRECTORY_HOSTNAMES` (som
uteslutande styr OFFICIAL_WEBSITE-gaten, BRF-024E1). Den nya modulen gör
två saker, ingen av dem en gate:

1. **`rankAnnualReportCandidate()`** avgör i vilken ORDNING kandidat-URL:er
   skickas genom `verifyDocumentResource()` (direkt PDF-signal > okänd/
   trolig egen domän > förvaltardomän (hsb.se/riksbyggen.se/sbc.se,
   DEL 9 - ALDRIG automatiskt korrekt, bara ranking) > dokumentarkiv
   (allabrf.se-typ) > annons-/kontaktkatalog). En bättre ordning ger fler
   legitima early-stop-tillfällen (den oförändrade BRF-024E2-regeln:
   ENDAST efter en VERIFIED_DOCUMENT) - och i praktiken innebär det ofta
   att en lågt rankad katalogsida ALDRIG hämtas alls, eftersom loopen
   redan brutit vid en högre rankad, verifierad träff.
2. **`explainAnnualReportObservation()`** producerar en läsmodell-
   klassificering (`DIRECT_PDF`/`DOCUMENT_LANDING_PAGE`/
   `PROPERTY_LISTING`/`COMPANY_DIRECTORY`/`DIRECTORY_REFERENCE`/
   `OTHER_HTML`/…) plus en kort, icke-teknisk svensk förklaringstext -
   additiva fält på `PipelineStageFourObservation`, aldrig en ersättning
   av `DocumentVerificationStatus`.

### Livepilotresultatet visade att träffkvalitet var den verkliga flaskhalsen

En 10-BRF-pilot (deterministiskt urval: verkliga `Brf`-rader utan känd
årsredovisning, sorterade alfabetiskt, spridda över fyra kommuner) gav
5/10 `VERIFIED_DOCUMENT_FOUND` - mot 0/3 i både FAS C (den gamla
implementationen) och BRF-024E2:s A/B-pilot (samma 3 BRF:er, den nya
gaten men den gamla query-ordningen). Ett genuint, oplanerat fynd i
samma pilot: Brf Axet gav två `IDENTITY_CONFLICT`-utfall (en annan,
orelaterad "Axet"-förening någon annanstans i landet delade sökordet)
som gaten korrekt blockerade INNAN en tredje källa (en svenskbrf.se-
landningssida) löstes fram till en verifierad PDF för RÄTT förening -
ett konkret bevis på att identitet/källtyp/dokumentstatus-särskiljningen
(BRF-024E2) håller även i skarpt läge, inte bara i fixtures.

## BRF-024F — aktualitet är en fjärde, oberoende axel; och en svensk lärdom om `RegExp \b`

BRF-024E2/E3 etablerade tre oberoende axlar (identitet/källtyp/
dokumentstatus). BRF-024F lägger till en FJÄRDE, lika oberoende axel:
AKTUALITET. Ett dokument kan ha VERY_HIGH identitet, vara en DIRECT_PDF,
och vara framgångsrikt textextraherat - och ändå vara ett OTILLRÄCKLIGT
underlag om det är från 2014. Ingen av de fyra axlarna ersätter någon av
de andra tre.

### En regel, inte en tröskel per anropsplats

`annual-report-currency.ts`s `classifyAnnualReportCurrency()` är
MEDVETET en fast produktregel (2025/2024-2023/äldre), inte en härledd
`new Date().getFullYear()`-beräkning - en BRF:s räkenskapsår publiceras
normalt en bit in på NÄSTA kalenderår, så en rullande regel hade flyttat
"viktigast" innan verkligt nya dokument ens hunnit bli tillgängliga
(samma resonemang gäller framtida uppdateringar av regeln - de görs
explicit, aldrig automatiskt via systemklockan). Ett genuint fynd under
kartläggningen (DEL 1): `DashboardService.getSummary()` hade REDAN en
egen, tyst avvikande tröskel (`fiscalYear >= new Date().getFullYear() -
1`) för i praktiken samma fråga - två koexisterande, olika svar på "är
detta aktuellt?" utan att någon markerat dem som relaterade. Lärdomen:
när en ny, delad regel införs, sök EXPLICIT efter redan existerande
ad hoc-varianter av samma fråga innan den nya regeln anses klar - de
gömmer sig lätt bakom andra namn (`brfWithCurrentAnnualReport`, inte
"aktuell årsredovisning").

### Textkvalitetsgaten - en bättre regel, inte ett nytt lager

Den tidigare gaten (`extractPdfText()`s `hasExtractableText`) var
`pages.some(p => p.text.length > 0)` - en enda tecken på en enda sida av
ett flersidigt dokument räckte för att hela dokumentet skulle undslippa
OCR. `pdf-text-quality.ts`s `classifyTextLayerQuality()` ersätter detta
med tre kombinerade, medvetet lågt kalibrerade signaler (total
textmängd, andel meningsfulla sidor, "gles över minst 5 sidor") istället
för en enda hårdkodad gräns. Kalibreringen valdes EXPLICIT lågt (30
tecken totalt, 10 tecken/sida) för att inte riskera att underkänna redan
fungerande, riktiga dokument i produktion - en strängare gräns hade
krävt en fullständig regressionskörning mot verklig data för att
kalibreras säkert, vilket låg utanför denna sprints scope. Detta höll
alla ~1400 befintliga tester gröna utan en enda fixturändring för
kvalitetsgaten specifikt.

### `RegExp \b` är inte svensk-medveten - ett fynd från skarp pilotdata, inte en fixture

`tv-broadband-keyword-scan.ts`s första version använde standard
`\bKEYWORD\b`. JavaScripts `RegExp`s `\b` definierar ordtecken som ASCII
`\w` ([A-Za-z0-9_]) - å/ä/ö räknas INTE som ordtecken. Konsekvensen:
`\btv\b` matchade felaktigt inuti "tv**ä**ttstuga"/"tv**ä**ttmaskiner",
eftersom övergången "v→ä" SER UT som en ordgräns för regexmotorn (ett
"ordtecken" följt av ett "icke-ordtecken", enligt dess ASCII-snäva
definition). Detta upptäcktes INTE i något unit-test (som använde
handskrivna, redan "säkra" exempelmeningar) utan i den FAKTISKA
livepilotens riktiga årsredovisningstext, där "tvättstuga" är ett
mycket vanligt ord. Fixat med en egen ordgräns
(`(?<![a-zA-ZåäöÅÄÖ0-9_])`/`(?!...)`, `s`/`u`-flaggor krävs inte).
Lärdomen generaliserar: VARJE ny textmatchning mot svensk fritext i
denna kodbas (framtida nyckelordssökningar, klassificerare, etc.) bör
antingen undvika `\b` helt till förmån för en explicit, å/ä/ö-medveten
gräns, eller testas mot verklig svensk text - inte bara mot konstruerade
exempel - innan den litas på.

## BRF-025B — Textfynd som förslag, inte fakta: en delad kandidatmodell, ankarcentrerad fönstring, och varför ett klick aldrig blir VERIFIED

BRF-025B byggde den första RIKTIGA skrivaren mot `ExtractedFinding` (en
modell som fanns i schemat sedan tidigare men aldrig användes på riktigt)
och den första automatiska källan till `Agreement`/`AgreementService`-
data. Tre designbeslut är värda att vara sökbara för framtida
extraktionssprintar (styrelse-/kontaktextraktion från fler dokumenttyper,
en framtida AI-baserad variant) - de generaliserar bortom just TV/bredband.

### Ett JSON-fält, inte tolv kolumner - och varför det INTE är en genväg

`proposeStructuredFields()` kan producera upp till tolv olika
fältkandidater (serviceType, leverantörsnamn, hastighet×2, gruppavtal,
ingår-i-avgiften, fiber, öppet nät, nätägare, kommunikationsoperatör,
TV-paket, kostnad, avtalsperiod - varje ett OBEROENDE ja/nej/okänt).
Alternativet - tolv nya nullable kolumner på `ExtractedFinding` - hade
krävt en migration per framtida fälttyp och gjort modellen svårläst för
fält som sällan används samtidigt. `proposedFields Json?` är MEDVETET
skrivet EN gång, av EN källa (extraktionspipelinen), och LÄST av EN
konsument (granskningsvyn/`approveFinding()`) - det är alltså inte en
generell "spara vad som helst"-genväg av samma sort projektet annars
undviker (CLAUDE.md §11 förbjuder polymorf provenance av exakt denna
anledning), utan en form-fri kandidat-payload som ALDRIG är den
auktoritativa sanningskällan. Den auktoritativa skrivningen sker
uteslutande via `AgreementService`s redan typade, strukturerade kolumner
- `proposedFields` överlever inte godkännandet oförändrat, bara de
explicit bekräftade delarna av det gör.

### "Textfynd ≠ avtal" som en strukturell, inte bara dokumenterad, regel

Det hade varit enklare att låta `persistFindingsForBrf()` skriva direkt
till `AgreementService` med `dataQuality=INFERRED` och hoppa över
`ExtractedFinding` helt. Det valde sprinten uttryckligen bort: en
observation och en tjänst är begreppsligt olika saker (en observation
kan vara fel, dubbel, eller sakna kontext en människa omedelbart ser),
och att blanda ihop dem hade gjort `AgreementService`-listan (redan
använd av completeness/dashboard/BRF-sidan) förorenad med ogranskade
gissningar. Genom att tvinga ETT extra, explicit steg
(`ExtractedFinding.verificationStatus: UNVERIFIED → VERIFIED/REJECTED`)
mellan "hittat i text" och "skrivet till avtal" blir "textfynd ≠ avtal"
en egenskap hos DATAFLÖDET, inte bara en kommentar i koden - samma
mönster som `DocumentCandidate`/`BrfCandidate` redan etablerat för andra
typer av maskinellt hittad, mänskligt godkänd data.

### BRF-034/036 — samma `ExtractedFinding`-mönster återanvänt för årsredovisningsfakta, men EN EGEN, liten controller

BRF-034 utökade `FindingType` additivt med `PROPERTY_FACTS_MENTION`/
`KEY_METRICS_MENTION`/`LOAN_DEBT_MENTION` - samma `proposedFields Json?`-
mönster som ovan, inget nytt schema. BRF-036 byggde den första
granskningsvyn för dessa fyndtyper och stod inför samma val BRF-025B
redan löst en gång: utöka den befintliga, generiska
`TvBroadbandExtractionService.listFindings()`/`toFindingResponse()`
(tekniskt findingType-agnostisk) för att även svara på dessa nya typer,
eller bygga en egen, parallell tjänst? Valet blev en EGEN, liten
`AnnualReportFindingsService`/-`Controller` (`annual-report-findings`)
som SPEGLAR samma svarsform (`{id, brf, findingType, proposedFields,
document, pageNumber, excerpt, createdAt}`) men INTE ärver/anropar
TV/bredbands service - eftersom TV/bredbands egna extrafält
(`identifiedSupplier`, `matchState`, `structuringDegree`,
godkänn-till-`AgreementService`-flödet) är semantiskt meningslösa för
fastighets-/ekonomi-/lånefakta, som inte kopplar mot någon egen typad
modell på samma sätt. Att tvinga in dem i samma controller hade antingen
krävt en massa "gäller bara TV/bredband"-specialfall i EN service, eller
en falsk `null`-fasad av fält som aldrig används - båda sämre än två
små, var sin tydligt avgränsade tjänster som råkar dela svarsform.
Samma avvägning gäller sannolikt nästa extraktionsdomän också
(styrelse-/kontaktfynd har redan sin egen, separata modell - se
BRF-021B/021B3 ovan): dela FORMEN när den passar, men skriv en ny,
liten tjänst hellre än att göra en befintlig, redan specialiserad
tjänst mer generisk än den behöver vara.

### BRF-038 — flera `ExtractedFinding`-rader av SAMMA typ på SAMMA sida kräver INGEN schemaändring, bara en disciplinerad dedup-nyckel

En förening kan äga flera fastigheter (BRF-038: 27/61 importerade
årsredovisningar, 18 unika BRF:er - upp till 9 fastigheter för en enda
BRF). Frågan "kan `ExtractedFinding` bära det här?" avgjordes INNAN någon
kod skrevs (CLAUDE.md §9:s "STOPPA innan schema ändras"-princip): svaret
är JA, utan ändring - `ExtractedFinding` har ingen databas-unik-constraint
som hindrar flera `PROPERTY_FACTS_MENTION`-rader per
(`documentTextId`, `findingType`). Begränsningen satt HELT i
`AnnualReportExtractionService`s egen applikationsnivå-dedupnyckel
(`${findingType}::${pageNumber}::${kind}`, ett rent service-designval,
inte ett schemakrav). Lösningen var alltså att bredda `kind`, INTE att
bygga en ny relationell fastighetsmodell.

Detta är samma mönster BRF-035 redan etablerade för DERIVED-fynd
(`derived: true` som ett explicit, i `proposedFields` inbäddat märke,
läst tillbaka av samma dedup-logik) - BRF-038 återanvänder det rakt av
för en andra "extra observation"-kategori (`additionalDesignation: true`
för en förenings 2:a, 3:e... fastighet). En genuin idempotensbugg
uppstod UNDER utvecklingen just här: en huvud-finding vars sida råkade
sakna alla ANDRA fält (`proposedFields` = ENDAST `{propertyDesignation}`)
blev omöjlig att skilja från en avsiktlig extra-fastighetsfinding vid
nyckelåterskapning på en andra körning, eftersom båda har IDENTISK
JSON-form. Löst genom att flytta reglerna för denna särskiljning till EN
delad `computeDedupKind()`-funktion, anropad från BÅDA vägarna (skapande
OCH återskapande) - lärdomen generaliserar: när "vilken sorts finding är
detta" avgörs genom att TOLKA lagrad JSON-form (snarare än en egen lagrad
kolumn), måste den tolkningen vara EN delad funktion, aldrig duplicerad
logik på två ställen som kan glida isär.

Review-UI:t (BRF-036) fick en motsvarande, liten precisering: dess
konfliktdetektion (flera SKILDA värden för samma fältnamn = "Motstridiga
uppgifter") hade annars felaktigt flaggat en förenings legitima
flerfastighetslista som en datakonflikt. Löst med en TREDJE
observationsbucket (`additionalObservations`, samma princip som redan
etablerade `derivedObservations`) - flera legitima fastigheter är inte
en tvist om sanningen, och ska därför aldrig jämföras mot varandra för
konfliktflaggning.

### BRF-039 — granskning ovanpå en redan befintlig statuskolumn: en denormaliserad "nuvarande status" + en separat, append-only audit-tabell

`ExtractedFinding` hade sedan BRF-025B redan `verificationStatus`/
`verifiedAt`/`verifiedById` (den delade `VerificationStatus`-enumen,
gemensam med `ExternalSourceFinding`/`BoardMember`/`BrfContact`).
BRF-039:s uppdrag var att göra PROPERTY_FACTS/KEY_METRICS/LOAN_DEBT-fynd
granskningsbara - frågan var återigen (samma CLAUDE.md §9-princip som
BRF-038) om detta krävde en ny modell. Svaret var delvis: statusfältet
räckte, men TVÅ saker saknades och las till additivt:

1. Ett nytt enum-värde, `CORRECTED` - eftersom uppdragets fjärde
   granskningsutfall ("källan stödjer ett värde, men INTE det extraherade")
   inte kan uttryckas av VERIFIED/REJECTED ensamma. Att lägga till ett
   enum-värde i en enum som delas av FYRA modeller har en verklig
   ringeffekt: `brf-completeness.ts`s egen, medvetet smalare
   `VerificationStatusInput`-uniontyp (en handkopierad typ, inte en import
   av Prisma-enumet - se den filens egen konvention) slutade kompilera tills
   `'CORRECTED'` lades till där också, TROTS att BoardMember/BrfContact
   aldrig faktiskt sätter det värdet i praktiken. Lärdomen generaliserar:
   en additiv enumutökning är inte alltid riskfri bara för att den är
   additiv - varje konsument som handkopierat en snävare typ måste
   uppdateras i samma steg, annars stannar bygget.
2. En plats att lagra VAD en korrigering faktiskt ändrade till, UTAN att
   någonsin skriva över det ursprungliga, maskinellt extraherade värdet
   (`proposedFields`, oförändrat sedan BRF-025B). Lösningen är samma
   "denormaliserad nuvarande-status + separat, append-only historik"-mönster
   som redan etablerats för Evidence-tabellerna
   (`BrfCandidateEvidence`/`DocumentCandidateEvidence`): `ExtractedFinding`
   fick två nya, nullable kolumner (`correctedFields`, `reviewComment`) som
   ALLTID speglar den SENASTE granskningsåtgärden (bekvämlighet - review-UI:t
   slipper en extra join för det vanliga fallet), medan en ny tabell
   `ExtractedFindingReview` håller den FULLSTÄNDIGA, oföränderliga historiken
   - en rad per godkänn/avvisa/korrigera-åtgärd, med status FÖRE och EFTER
   bevarat. Detta är INTE en generell versions-/eventsourcing-modell (det
   uttryckliga stoppvillkoret i uppdraget) - bara en liten, riktad audit-logg
   ovanpå ett fält som redan fanns.

En korrigering är därför strukturellt en ANNAN sorts skrivning än en
extraktion: extraktion skriver `proposedFields` (maskinellt, kan
regenereras/skrivas över av en ny extraktorkörning), granskning skriver
`correctedFields`/`verificationStatus` (mänskligt, en separat,
skyddad kanal). `reviewFinding()` skriver ALDRIG till `proposedFields` -
en efterföljande omkörning av `AnnualReportExtractionService` kan alltså
aldrig av misstag radera en människas korrigering, eftersom de två
fälten aldrig delar samma skrivväg. Samma disciplin som redan gäller
för `Brf`/`Agreement`: en ny, INFERRED källa får aldrig automatiskt
skriva över en tidigare, mänskligt bekräftad uppgift.

Slutligen: `reviewFinding()` skriver EXPLICIT bara till
`ExtractedFinding`/`ExtractedFindingReview` - aldrig till
`Brf`/`Supplier`/`Agreement`/`AgreementService`/`PriceRecord`. Detta
skiljer den medvetet från TV/bredbands befintliga, mer komplexa
`approveFinding()` (som SKRIVER till Agreement/AgreementService) - en
granskad/korrigerad årsredovisningsuppgift är fortfarande "vad en
människa bedömt om detta ENSKILDA fynd", inte en skarp, operativ
uppdatering av föreningens masterdata. Om/när ett sådant apply-steg
byggs bör det (i linje med TV/bredbands mönster) vara ett eget,
explicit, granskningsbart steg - inte en bieffekt av att sätta
`verificationStatus=VERIFIED`.

### BRF-040 — Extraction → Review → Apply: en inventering som visade att bara ETT fält hade en riktig target, och varför det är ett korrekt, inte ofullständigt, resultat

BRF-039 byggde granskning (approve/reject/correct); BRF-040:s uppdrag var
att bygga det sista, tredje lagret - ett kontrollerat steg som skriver ett
redan granskat fynd till `Brf`-masterdata. Uppdragets egen, uttryckliga
princip var att ALDRIG bygga en ny masterdatakolumn bara för att få apply
att fungera - om ingen befintlig target finns ska det rapporteras som
sådant, inte kringgås. En systematisk genomgång av `Brf`-modellen mot de
sju föreslagna kandidatfälten (fastighetsbeteckning/antal lägenheter
[differentierat och totalt]/antal lokaler/bostadsyta/lokalyta/totalyta)
visade att SEX av sju INTE har någon Brf-kolumn alls - inte "en kolumn med
fel semantik", utan `frånvaro`. Det enda fältet med en riktig, befintlig
motsvarighet är `Brf.apartmentCount` (ett generellt "Lgh"-fält från den
ursprungliga Excel-grundimporten), som semantiskt matchar
`apartmentCountTotal` ("totalt antal lägenheter, ej differentierat")
bättre än `apartmentCountResidential` (som specifikt utesluter
hyresrätter - en SNÄVARE betydelse än vad en enda odifferentierad
"Lgh"-kolumn rimligen representerar).

Detta gör BRF-040:s faktiska apply-scope till precis ETT fält - en direkt,
förutsägbar konsekvens av att ta uppdragets egen "inventera först, bygg
sen" -princip på fullt allvar, inte en ofullständig implementation. Samma
logik löser dessutom, HELT UTAN särskild spärrkod, BRF-038:s
flerfastighetsproblem (DEL 8): `propertyDesignation` kan aldrig bli
apply-eligible eftersom target-registret helt enkelt saknar en post för
det - det mer grundläggande problemet ("ingen kolumn finns") gör den mer
sofistikerade frågan ("men kan en kolumn hålla FLERA fastigheter?") moot.

**Arkitekturen (mirrorar en redan befintlig förlaga, `bolagsverket/apply/`,
rakt av):** en explicit `APPLY_TARGET_REGISTRY`
(`(findingType, fältnamn) → {brfColumn, brfFieldName, parseValue}`) spelar
exakt samma roll som Bolagsverket-applyns `APPLICABLE_FIELDS` - frontend
skickar ENDAST ett fältnamn, aldrig ett värde; servern läser och tolkar
värdet självständigt från den redan granskade `ExtractedFinding`-raden.
Proveniens återanvänds helt via den befintliga `BrfFieldEvidence` (samma
`sourceReferenceId` som fyndet självt, INGEN ny Source/SourceReference) -
`BrfFieldName`-enumet, som tidigare var explicit scopat till Bolagsverket
("fält en extern registerkälla rimligen kan bekräfta"), utökades med
`APARTMENT_COUNT` och dess doc-kommentar omformulerades till att
uttryckligen omfatta BÅDA provenienskällorna. En ny, egen, append-only
tabell `ExtractedFindingApply` loggar SJÄLVA apply-händelsen (vilket fynd,
vilket mål, gammalt/nytt värde, när) - INTE en parallell provenance-modell
(värdet provenensas fortfarande av `BrfFieldEvidence`), utan en tunn
audit-logg i samma familj som `ExtractedFindingReview`. En
databasnivå-unikhetsspärr (`@@unique([findingId, targetField])`) ger
idempotens ett andra skyddslager utöver applikationslagrets egen kontroll
- försvar i lager, samma princip som redan används för
BrfCandidate/DocumentCandidate-dubblettskydden.

**Precedence-regeln (bekräftad live, inte bara i test):** eftersom
`Brf.apartmentCount` INTE har någon egen `DataQuality`/evidens-historik
före denna sprint (grundimporten skrev direkt, utan spårbarhet), går det
inte att algoritmiskt avgöra om ett befintligt värde är "bättre
verifierat" än ett nytt annat värde från en granskad årsredovisning. Den
säkraste, mest defensiva regeln valdes: ett befintligt, icke-null värde
blockerar ALLTID applyn (kräver `confirmOverwrite: true`) OM DET SKILJER
SIG från det nya värdet - ett identiskt värde blockerar aldrig, eftersom
inget faktiskt skrivs över då. Detta visade sig INTE vara ett teoretiskt
scenario: ett live-test mot en riktig BRF (Blåvalen 1) blockerades
korrekt eftersom föreningens `apartmentCount` redan var satt (257) till
ett annat värde än årsredovisningens (262) - en organisk bekräftelse,
inte ett konstruerat testfall, att regeln fångar exakt den situation den
designades för.

**`dataQuality` beror på granskningsutfallet, inte bara på att applyn
lyckades:** samma princip som redan etablerad i "Varför INFERRED, aldrig
VERIFIED..." nedan tillämpas här konsekvent på apply-lagret också - ett
GODKÄNT (VERIFIED-status) fynd skriver `BrfFieldEvidence.dataQuality
=INFERRED` (en människa bekräftade bara en maskinell tolkning), medan ett
KORRIGERAT (CORRECTED-status) fynd skriver `dataQuality=VERIFIED` (en
människa läste faktiskt källan och skrev in värdet själv) - vilket
matchar CLAUDE.md §12:s egen definition av VERIFIED ordagrant, inte bara
en approximation av den.

**Två formella STOPPVILLKOR-beslut, inga nya modeller byggda:** årsberoende
ekonomiska nyckeltal (resultAfterFinancialItemsKr m.fl.) och lån
(`LOAN_DEBT_MENTION`) saknar BÅDA en befintlig, årsbunden/lånespecifik
masterdatamodell (endast `OfficialStatisticSnapshot`, en helt orelaterad
SCB-kommunnivåmodell, existerar) - uppdragets STOPPVILLKOR utlöstes
explicit för båda, ingen sådan modell designades eller byggdes denna
sprint. Ett dedikerat test bevisar att detta beslut faktiskt HÅLLER i
kod: BRF-039:s Skonaren-fynd (CORRECTED, källverifierat, `verificationStatus`
i bästa möjliga tillstånd) kan ANDÅ inte appliceras någonstans, eftersom
`KEY_METRICS_MENTION` helt saknar en registerpost - ett konkret bevis på
att review och apply är två genuint separata lager, inte två namn på
samma sak.

### BRF-040A — "aggregerat först, drill-down på begäran" som ett generellt UI-/API-mönster, och varför ett nollresultat över hela linjen inte är en bugg

`/documents/coverage` ("Datatäckning") fick en andra, oberoende
täckningskategori (styrelse-/kontaktuppgifter) OVANPÅ samma sida - frågan
var hur man lägger till en helt ny domän utan att bygga en parallell
"täckningsarkitektur". Lösningen etablerar ett mönster som generaliserar
till framtida kategorier: en `MunicipalitySummary`-frågevägen returnerar
ALLTID aggregerade counts (billigt, hämtas alltid, oavsett hur många
kommuner - se `BoardCoverageService`s "2 frågor totalt"-princip, samma
familj som `DocumentCoverageService`/`MunicipalityDiscoverySummaryService`
sedan tidigare), medan en SEPARAT `.../brfs?municipality=X&filter=Y`-väg
levererar den faktiska BRF-listan, uttryckligen bara när en människa
efterfrågar den för EN specifik kommun. Frontend cachar drill-down-resultat
per (kategori, kommun, filter) och nollställer cachen så fort filtret
byter - annars riskerar en redan hämtad lista att tyst visas under ett
NYTT filters etikett.

`/data-coverage/documents` demonstrerar samtidigt hur en ny, samlande
controller kan exponera en BEFINTLIG tjänst rakt av (`DocumentCoverageService`,
oförändrad, injicerad via `SearchDiscoveryModule`) sida vid sida med en
helt ny tjänst (`BoardCoverageService`) - "återanvänd summary-endpoints"
betydde konkret att `DataCoverageController.getDocumentSummaries()` är en
enrads-delegering, inte en omskrivning.

Det mest lärorika enskilda fyndet var dock ett RESULTAT, inte ett
designval: en direkt databasinventering (inte ett antagande) visade att
`BoardMember.email`/`phone` ALDRIG haft ett värde i denna kodbas (0 av 29
rader, historiska som aktuella) - all faktisk kontaktdata som finns
(`BrfContact`, 12/17 med e-post) är uteslutande `category=BRF_GENERAL`
(SCB:s allmänna föreningsbrevlåda), en annan sak än en styrelseperson.
Den korrekta reaktionen var INTE att bredda definitionen av "styrelsens
kontaktuppgift" för att få siffror att visa något - det hade gett en
siffra som ser meningsfull ut men mäter fel sak. Istället höll modulen
fast vid den snäva, korrekta definitionen och lät resultatet bli 0 över
hela linjen, dokumenterat som ett verkligt datainsamlingsgap - samma
princip som redan etablerad i BRF-026C+D ("en pilot med 0 träffar är
fortfarande ett giltigt, informativt resultat"), nu bekräftad en gång
till i en helt annan del av kodbasen.

### BRF-041A — en omatchad radbrytning kan svälja ett helt dokument: varför "fånga till slutet av raden" kräver att raden faktiskt slutar

`management-company-extractor.ts`s TABLE_ROW-mönster skulle fånga
leverantörsnamnet direkt efter en känd etikett ("Ekonomisk förvaltning
SBC") - kalibrerat och verifierat mot ETT verkligt dokument (Brf
Antennen) där PDF-textlagret råkat bevara en radbrytning mellan
tabellraderna. Fångstuttrycket `[^\n]+` ("allt utom en radbrytning")
antog implicit att en sådan radbrytning ALLTID finns nära - men en
körning mot den bredare, riktiga korpusen visade att Antennen var
UNDANTAGET, inte regeln: `pdf-text-extractor.ts` (BRF-024F) slår normalt
ihop en hel sidas rader till en enda, radbrytningsfri sträng. I
dokument utan en bevarad radbrytning hade `[^\n]+` inget att stoppa vid
förrän filens absoluta slut - fångsten svalde i flera fall TUSENTALS
tecken efterföljande löptext (hela "Väsentliga händelser under
räkenskapsåret"-avsnittet, ibland ännu mer) som om det vore ett
leverantörsnamn.

Detta upptäcktes INTE av enhetstesterna (som, per konstruktion, bara
testar handplockade, redan kända exempel) utan genom att faktiskt KÖRA
extraktionen mot hela den riktiga dokumentkorpusen och läsa igenom
resultatet - samma disciplin som redan gett flera genuina fynd tidigare
i detta projekt (BRF-037/038:s regressionskörningar, BRF-039/040:s
live-verifiering). Lärdomen generaliserar bortom detta enskilda mönster:
ett fångstuttryck som litar på "fram till nästa förekomst av X" MÅSTE
antingen (a) bevisa att X statistiskt sett alltid finns nära i den
faktiska datan, eller (b) explicit KRÄVA X som en obligatorisk del av
matchningen (så att avsaknad av X gör att mönstret inte matchar alls,
istället för att matcha för mycket). Fixen valde (b): `\n` gjordes till
ett obligatoriskt, bundet (60 tecken) höger-ankare i själva
regexet - saknas en radbrytning nära, matchar TABLE_ROW helt enkelt
inte där, istället för att producera en korrupt fångst. Samma
"hellre NOT_FOUND än en gissning"-princip som redan genomsyrar all
annan extraktion i denna kodbas, tillämpad på gränsvillkoret för en
fångstgrupp snarare än på själva sakinnehållet.

### BRF-041B — en dry-run mot hela korpusen innan aktivering hittade två fallgropar ett löst regex-utkast INTE skulle ha undvikit, och varför managingAgentId-applyn medvetet INTE generaliserar BRF-040s registerarkitektur

**Dry run före aktivering, inte bara enhetstester efter:** BRF-041A:s lärdom
("kör mot den riktiga korpusen, läs igenom resultatet") tillämpades här
INNAN någon kod skrevs, inte bara som en efterhandskontroll. Ett första
utkast av TABLE_ROW_INLINE (samma etikett som TABLE_ROW, men utan krav på
radbrytning - tillät istället upp till 50 tecken fritext innan en känd
kortform) kördes read-only mot samtliga 62 dokument i ett fristående
diagnostikskript. Detta avslöjade två konkreta, olika typer av fara som
ingen handplockad enhetstest hade fångat:

1. Ett **falskt positivt över en meningsgräns** - en generisk
   marknadsföringsmening ("Riksbyggen erbjuder ekonomisk förvaltning,
   teknisk förvaltning, fastighetsservice och fastighetsutveckling.
   Riksbyggen genomför också...") matchade eftersom "Riksbyggen" råkade stå
   ~47 tecken efter etiketten, över en punkt och ett meningsskifte -
   texten beskriver Riksbyggen som ORGANISATION i allmänhet, inte denna
   förenings faktiska förvaltare.
2. En **felattribuering genom att hoppa förbi ett okänt namn** - "Teknisk
   förvaltning Bredablick Trappstädning HSB": ett löst mönster som tillät
   ett gap skulle ha hoppat förbi "Bredablick" (inte en av de fyra kända
   kortformerna) och felaktigt fångat "HSB" från en HELT ANNAN tabellrad
   ("Trappstädning HSB"). Det korrekta värdet för "Teknisk förvaltning"
   här är Bredablick.

Fixen var densamma typ av lösning som BRF-041A:s TABLE_ROW-bugg - inte en
mer sofistikerad heuristik, utan en STRIKTARE ankring: kräv att en av de
fyra kända kortformerna följer OMEDELBART (endast mellanslag/komma, inget
fritextgap alls). Detta utesluter båda fallgroparna helt (ingen text kan
"hoppas över"), till priset av lägre recall på några kända, men medvetet
accepterade, kvarvarande fall (t.ex. "Ekonomisk förvaltning inkl.
lägenhetsförteckning SBC", där etikettens egen textutökning bryter den
omedelbara ankringen). Samma "hellre NOT_FOUND än en gissning"-avvägning
som redan etablerad i BRF-041A, tillämpad på en ANNAN typ av gränsvillkor
(textmässigt avstånd snarare än radbrytningens närvaro).

Ett tredje, separat undersökt kandidatmönster - det "omvända" tabellformatet
("Leverantör Avtal": bolagsnamnet FÖRE tjänsteetiketten, t.ex. "Riksbyggen
Ekonomisk förvaltning") - avfärdades helt, INTE på grund av en
implementationssvårighet utan på grund av ett bevisat evidensproblem: en
riktad sökning efter den bokstavliga tabellrubriken "Leverantör Avtal"
över hela korpusen visade att SAMMA BRF:s (Matrosen) egna årsredovisningar
använder OLIKA kolumnordning olika år (2022: etikett-först, "Ekonomisk
förvaltning Riksbyggen"; 2024/2025: namn-först, "Riksbyggen Ekonomisk
förvaltning"). Detta är precis det scenario uppdraget varnade för
("stödj bara om kolumnsemantiken bevisligen är otvetydig") - en
positionsbaserad regel hade oundvikligen fått fel semantik i minst ett av
de två observerade fallen.

**Varför managingAgentId-applyn INTE lades till i `apply-target-registry.ts`:**
BRF-040s register (`ApplyTargetDef`) är byggt kring ETT specifikt, enkelt
kontrakt - ett skalärt värde LÄST DIREKT ur `proposedFields`/`correctedFields`,
tolkat via `parseValue(raw): number | undefined`, skrivet rakt av till EN
Brf-kolumn. `managingAgentId` bryter detta kontrakt på tre sätt samtidigt,
inte bara ett: (1) värdet som ska skrivas är INTE ett fält i
`proposedFields` - det är den redan vid extraktionstillfället upplösta FK:n
`ExtractedFinding.identifiedManagingAgentId`, en helt annan kolumn; (2)
eligibilitet beror på ETT extra villkor registret saknar begrepp för -
`managementType` måste vara typrelevant (ECONOMIC/BOTH/UNKNOWN, aldrig
TECHNICAL), en filtrering apply-target-registryts platta
"(findingType, fältnamn) → target"-modell inte kan uttrycka; (3) en
sibling-konflikt mellan två godkända fynd med SAMMA fälttyp är för
`apartmentCountTotal` alltid ett olöst datafel (två påstådda sanningar om
samma tal) - men för `managingAgentId` kan två sibling-fynd med olika
värden vara BÅDA korrekta samtidigt (en ekonomisk och en teknisk förvaltare
är inte samma sak), vilket kräver en typmedveten
konfliktdetektion (`MULTIPLE_MANAGING_AGENTS`) istället för BRF-040s
generella "alla avvikande värden blockerar". Att tvinga in detta i det
befintliga registret hade antingen krävt att bredda `ApplyTargetDef` till
en mer generell, svårare-att-verifiera form för ETT enda specialfall, eller
att låta typkontrakt ljuga (`brfColumn: 'apartmentCount'` som en literal
typ, redan smalt av en anledning). Den valda lösningen - en egen, parallell
modul (`apply/managing-agent-apply.ts`) med en enda, ren, delad
regelfunktion (`evaluateManagingAgentApplyState`) som BÅDE review-UI:t och
apply-endpointen anropar - håller de två flödena (skalär-apply vs.
FK-relations-apply) begreppsligt åtskilda samtidigt som de återanvänder
SAMMA underliggande infrastruktur (`ExtractedFindingApply`/
`BrfFieldEvidence`, samma `dataQuality`-princip, samma dispatch-endpoint).
Om ett tredje, framtida apply-mål visar sig dela managingAgentIds
FK-relations-form (snarare än apartmentCounts skalärform) är det då, och
bara då, läge att generalisera - inte i förväg, på spekulation om ett
mönster av N=1.

### Varför `INFERRED`, aldrig `VERIFIED`, även efter ett mänskligt klick

BRF-025A fastslog att `DataQuality` är verifieringsmekanismen
(VERIFIED=en människa skrev in värdet direkt). BRF-025B:s godkännande är
ett ANNAT sorts mänskligt handlande - en människa bekräftar att en
MASKINELLT FÖRESLAGEN tolkning av en text stämmer, inte att hon själv
läste källan och skrev in värdet oberoende. Skillnaden är verklig: en
maskinell tolkning kan vara systematiskt fel på ett sätt en människa som
bara "godkänner ett förslag" lätt missar (bekräftelsebias), medan en
människa som skriver in ett värde från grunden måste faktiskt förstå
källan. `approveFinding()` sätter därför ALLTID `INFERRED`, oavsett
mänskligt godkännande - `VERIFIED` förblir reserverat för en människa som
självständigt verifierar (t.ex. via `/agreement-services/:id`s manuella
redigeringsformulär, BRF-025A, som fortsatt default:ar till VERIFIED).

### Ankarcentrerad fönstring - en riktad lösning på ett upptäckt, inte antaget, problem

`pdf-text-extractor.ts` (BRF-024F) slår ihop en hel sidas rader till en
enda, radbrytningsfri sträng - rimligt för löpande text, men en
finansiell not/tabell saknar ofta meningsskiljande skiljetecken helt och
blev därför EN meningslöst lång "mening" i `splitIntoSentences()`.
Alternativet - bygga en generell tabellparser som återskapar rad-/
kolumnstruktur ur den redan flattenade texten - hade varit en mycket
större, mer generell (och mer riskabel) förändring av en redan
etablerad, väl testad extraktionsmodul, för ett problem som bara uppstår
för EN specifik konsument (fältförslagsmotorn). Lösningen är därför
lokal till `tv-broadband-observation-finder.ts`: ett för långt segment
(>240 tecken) bryts till SMALA fönster (±100 tecken) centrerade kring
varje faktiskt TV-/bredbandsankarord, istället för att antingen (a)
behandla hela blocket som en mening (den ursprungliga buggen) eller (b)
bygga om hela PDF-extraktionslagret. Mönstret generaliserar: när en
nedströms konsument har ett striktare textstrukturbehov än en
uppströms-modul kan/bör garantera, lös det med en riktad, lokal
transformation nära konsumenten - inte genom att göra den delade,
redan pålitliga uppströms-modulen mer komplex för allas skull.

## BRF-UI-DISCOVERY-SOURCE — En täckningssnapshot är inte detsamma som "hur många finns registrerade just nu"

`ScbCoverageSummary` (BRF-023C) byggdes för ETT syfte: sammanfatta EN
specifik SCB-förhandsgranskningskörnings resultat (`registeredBrfCount`
= hur många av DEN körningens klassificerade poster som redan var
`Brf`-rader). Den här sprinten ville återanvända samma fält för ett
ANNAT syfte - "hur många BRF:er har portalen registrerade för denna
kommun just nu?" - och det visade sig vara fel fråga att ställa till
den modellen. En kommun med status COUNT_ONLY (SCB:s populationstal är
känt, men ingen full klassificering har körts än) har `registeredBrfCount
= 0` per definition, oavsett hur många riktiga `Brf`-rader kommunen
faktiskt har (Göteborg: 161, Mölndal: 27 vid verifieringen) - fältet
mäter "vad senaste körningen såg", inte "vad som är sant nu".

Lösningen är MEDVETET en separat, ny läsning
(`MunicipalityDiscoverySummaryService`, `Brf.groupBy(['municipality'])`/
`BrfCandidate.groupBy(['municipality'])`) istället för att antingen (a)
byta betydelse på `ScbCoverageSummary.registeredBrfCount` (skulle bryta
`/brfs/population`s redan etablerade, korrekta användning av samma
fält för sitt EGET syfte) eller (b) försöka härleda "live" ur en
snapshot som strukturellt inte kan uttrycka det. Två fält med samma
namn men olika betydelse i olika moduler hade varit värre än två
tydligt separata, korrekt namngivna fält - `ScbCoverageSummary.
registeredBrfCount` beskriver fortfarande EXAKT vad den alltid gjort.
Lärdomen generaliserar: ett fälts namn beskriver inte alltid dess
faktiska semantik lika exakt som dess ursprungliga användningskontext
gjorde - innan ett befintligt aggregat återanvänds för en ny fråga, slå
fast VAD det faktiskt mäter (en snapshot? en löpande sanning?), inte
bara vad det heter.

## BRF-025C — Matcha mot befintligt utan att gissa: matchstyrka, fältstatus och varför "granskat" ≠ "verifierat"

BRF-025B (och tidigare BRF-025A) hade bara EN väg in för ett godkänt
fynd: skapa en ny `AgreementService`. Det höll så länge varje BRF hade
högst ett godkänt fynd. Så fort en BRF kan få flera årsredovisningar
extraherade över tid (det uttalade långsiktiga målet) blir det
strukturellt fel - varje ny granskningsomgång skulle skapa ytterligare
en tjänst för samma verkliga bredbandsabonnemang, tyst dubblera
leverantörshistoriken CLAUDE.md §10/§20 kräver bevaras korrekt. BRF-025C
löser detta med två separata, komponerbara mekanismer värda att
återanvända för framtida "matcha ett nytt fynd mot något som redan finns"-
problem (styrelseextraktion från flera års rapporter är ett troligt
framtida exempel).

### Matchstyrka är en förklaring, inte en gissning

`matchCandidate()` producerar aldrig ett enda "är detta samma tjänst?"-
ja/nej. Den producerar `EXACT`/`LIKELY`/`WEAK`/`NONE` TILLSAMMANS med en
lista mänskligt läsbara `reasons` ("Samma tjänstetyp", "Samma
leverantör", "Räkenskapsåret ligger inom tjänstens giltighetsperiod").
Ingen av nivåerna leder till en automatisk koppling någonstans i
systemet - matchningsmodulen är rådgivande input till granskningsvyn,
aldrig en skrivväg. Detta är en medveten spegling av CLAUDE.md §19
("lägg inte en alltför strikt databasconstraint... innan verklig data
visat att detta alltid är korrekt") tillämpat på applikationslogik
istället för en databas-constraint: matchningen får gärna vara fel
ibland (en `LIKELY` som egentligen är två olika tjänster), eftersom en
människa alltid ser både styrkan och motiveringen innan något skrivs.

### Fältstatus separerar "vad hände" från "vad ska hända"

`compareField()` klassificerar varje enskilt föreslaget fält mot en
vald befintlig tjänst i fem lägen
(`NYTT_FALT`/`SAMMA_VARDE`/`KONFLIKT`/`SVAGARE_EVIDENS`/
`STARKARE_NYARE_EVIDENS`), och den regeln som faktiskt skyddar
datakvaliteten sitter i EN jämförelse: om det befintliga fältets
`DataQuality` är `VERIFIED` och det nya värdet avviker blir statusen
alltid `SVAGARE_EVIDENS`, oavsett hur nytt eller hur säkert det nya
fyndet ser ut. Ett fält i det läget får ALDRIG skriva huvudkolumnen
utan en explicit, per-fält bekräftelse (`confirmedConflictFields`) -
`approveFinding()` kontrollerar detta löpande, inte bara vid
formulärvisning, så samma skydd gäller oavsett vilken klient som anropar
API:et. `SAMMA_VARDE` skriver en korroborerande evidensrad (fler källor
som stödjer samma datapunkt, CLAUDE.md §11) UTAN att röra huvudkolumnen
- att skriva om ett redan korrekt värde vore en no-op med bara nedsida
(en ny `updatedAt`, ingen ny information).

### "Granskat" är en händelse, "verifierat" är en datakvalitetsnivå - och de får inte blandas ihop

Ett mänskligt godkännande av ett AI-extraherat fynd sätter
`ExtractedFinding.verificationStatus = VERIFIED` (fyndet är granskat och
har lämnat kön), men skriver ALLTID evidens med `DataQuality.INFERRED`
(se `docs/ARCHITECTURE.md`s tidigare princip, återbekräftad i BRF-025B:
en mänsklig bekräftelse av en AI-tolkning är inte detsamma som
oberoende verifiering mot en primärkälla). De två statusfälten mäter
alltså olika saker och kan legitimt divergera - ett fynd kan vara
`VERIFIED` (granskat) samtidigt som dess evidens förblir `INFERRED`
(ej oberoende verifierad) på obestämd tid. `GRANSKAT_EJ_VERIFIERAT`
(ny `CompletenessStatus`-nivå) namnger explicit detta mellanläge, så att
`recommendedAction` kan sluta rekommendera granskning så fort inget mer
finns att granska, utan att för den skull felaktigt hävda `KLAR`.
Samma tvetydighet fanns redan, dolt, i en pre-existing BRF-sidas UI-
etikett ("(ej granskad)" användes som en informell synonym för "inte
`VERIFIED`-kvalitet") - ofarlig innan denna sprint eftersom det då
aldrig fanns ett läge där ett fynd VAR granskat men ändå `INFERRED`.
Sprinten gjorde den etiketten aktivt felaktig och den byttes ut mot
den redan existerande `DataQualityBadge`-komponenten. Lärdomen: när en
ny, mer finkornig status införs (här: en tredje nivå mellan "inget
gjort" och "klart"), leta upp gammal UI-text som informellt approximerat
samma begrepp med grövre upplösning - den blir ofta fel först i och med
den nya statusens existens, inte av den ursprungliga koden.

## BRF-025D — "Senaste kända årtal" och "senaste årtal inom ett fast fönster" är två olika frågor, och en golden-pilots storlek är inte samma sak som en batchs storlek

BRF-025D skulle skala TV-/bredbandsextraktionen från en golden-pilot (3
handplockade dokument) till en kontrollerad batch. Två lärdomar är värda
att vara sökbara för nästa gång ett liknande "skala upp"-uppdrag dyker
upp.

### Två urvalsfrågor som ser lika ut men inte är det

`annual-report-currency.ts` hade redan en fungerande funktion,
`pickLatestAnnualReportYear()`, som svarar på frågan "vad är BRF:ens
senast KÄNDA årtal, oavsett hur gammalt det är?" - använd av BRF-sidans
"senaste årsredovisning"-läsmodell, där svaret ALLTID ska vara
meningsfullt (en BRF med bara en 2014-rapport ska fortfarande visa
2014). BRF-025D:s batch-urval ser vid första anblick ut att vara samma
fråga, men är det INTE: sprintuppdraget krävde explicit att en BRF UTAN
en årsredovisning i fönstret {2025,2024,2023} ska exkluderas HELT från
huvudbatchen, aldrig falla tillbaka till t.ex. 2014. Att återanvända
`pickLatestAnnualReportYear()` rakt av för batch-urvalet hade tyst gjort
fel sak - den hade gett 2014 istället för "exkludera". Lösningen är en
egen, liten, ren funktion (`selectAnnualReportForMainBatch()`) som
återanvänder `classifyAnnualReportCurrency()` för klassificeringen men
har sin EGEN, snävare urvalsregel ovanpå den. Lärdomen generaliserar
`docs/ARCHITECTURE.md`s tidigare princip om `ScbCoverageSummary.
registeredBrfCount` (BRF-UI-DISCOVERY-SOURCE): två frågor som råkar dela
underliggande data är inte automatiskt samma fråga - kontrollera vad en
befintlig funktion FAKTISKT garanterar (här: "ett svar, alltid") innan
den återanvänds för ett krav som är strängare ("rätt svar, annars
inget").

### En representativ batchstorlek är en egenskap hos datat, inte hos koden

Sprintuppdraget satte ett riktmärke (20-30 BRF) för pilotstorleken.
Utvecklingsmiljöns verkliga dokumentkorpus visade sig innehålla exakt 7
importerade årsredovisningar totalt (ett resultat av att BRF-024F/025B
själva var medvetet begränsade pilotsprintar) - varav bara 3 föll inom
2023-2025-fönstret, och 2 av dem redan var analyserade sedan BRF-025B.
Den körbara batchen blev därför genuint liten (1 nytt dokument). Det
fanns två sätt att hantera gapet mellan riktmärke och verklighet:
fabricera fler testdokument för att nå riktmärket, eller köra den
verkliga, mindre batchen och rapportera ärligt att den statistiska
tillförlitligheten är begränsad. Stoppreglerna (`STOPPA DÄREFTER`-listan,
"Ingen ny document discovery") utesluter uttryckligen det förra - och
det hade även varit vilseledande i sak: en "batch" mot fabricerad text
mäter extraktorns beteende mot fabricerad text, inte mot verkliga
årsredovisningar, vilket är precis det sprinten skulle mäta. Lärdomen:
när ett sprintuppdrags riktmärke för datamängd inte kan uppnås med
verklig, redan godkänt importerad data, är rätt svar att köra det
verkliga, mindre urvalet och redovisa begränsningen EXPLICIT (märkt som
en "kalibreringssignal" snarare än ett representativt resultat) - inte
att tysta gapet genom att generera data som ser ut som verklig data men
inte är det.

## BRF-026A — Ett täcknings-läsmodell separerat från pipelinen, och två budgetar som ser lika ut men inte är det

BRF-024E1-E3s Steg 4 kände bara till EN implicit dokumenttyp (årsredovisning)
och inget begrepp om räkenskapsår - "har vi redan sökt tillräckligt för
denna BRF?" avgjordes av en enkel `hasKnownAnnualReport()`-boolean. Att
generalisera till flera dokumenttyper (årsredovisning +
förvaltningsberättelse) × flera administrerbara prioritetsår kunde inte
lösas genom att bara utöka den befintliga boolean-frågan - "täckning" är
nu i sig en flerdimensionell fråga (typ × år × status) som besvaras på
flera olika ställen (Steg 4:s egen beslutslogik, BRF-detaljsidans
UI-sektion, discovery-förhandsvisningen, framtida rapportering).

### Ett rent läsmodell-lager, inte en pipelinemetod

`document-coverage.ts` exporterar rena funktioner
(`computeCoverageMatrix`, `selectMissingTargets`,
`selectActiveSearchTargets`) som tar redan hämtad `Document`/
`DocumentCandidate`-data som indata och producerar en täckningsmatris -
inga databasanrop, inga sidoeffekter, inget beroende av
`SearchDiscoveryPipelineService`. `DocumentCoverageService` är den enda
platsen som kopplar ihop läsmodellen med Prisma och settings. Detta gjorde
det möjligt att återanvända EXAKT samma täckningsbegrepp på fyra olika
ställen (Steg 4:s målval, `GET /document-coverage/:brfId`, BRF-sidans
`DocumentCoverageWidget`, discovery-sidans förhandsvisning) utan att
någon av dem duplicerar eller driver isär tolkningen av vad "täckt"
betyder. Alternativet - låta varje konsument fråga databasen själv och
tolka status - hade oundvikligen lett till att UI:t och pipelinens
faktiska early-stop-beslut med tiden kunde komma att disagreera om
exakt samma BRF.

Regeln som gör matrisen icke-trivial: `selectActiveSearchTargets()`
skannar år i prioritetsordning per typ men **stannar vid det första
REDAN TÄCKTA året** - en BRF med ett PENDING-kandidat för 2025 ska inte
generera en aktiv sökning för 2024, även om 2024 formellt är MISSING,
eftersom 2025 (mer prioriterat) redan har ett spår att följa upp. Detta
skiljer sig medvetet från `selectMissingTargets()` (som listar VARJE
formellt saknad cell, oavsett position - för visning/rapportering, där
"vad saknas totalt" är en annan fråga än "vad ska vi aktivt söka näst").

### PENDING/APPROVED/IMPORTED räknas som täckning, REJECTED/FAILED gör det inte

En kandidat räknas bara som täckning om dess status är PENDING, APPROVED
eller IMPORTED. En REJECTED eller FAILED kandidat blockerar INTE framtida
sökning för samma cell - en människa avvisade en specifik URL, inte målet
i sig, så nästa sökning ska tillåtas hitta en annan, bättre källa för
samma typ/år.

### Okänt år blockerar inte ett specifikt prioriterat år - en avsiktlig beteendeförändring

Ett verifierat dokumentfynd utan säkert räkenskapsår (`suggestedFiscalYear:
null`, DEL 12: gissas ALDRIG från sökfrågan) fyller ingen specifik
årscell i matrisen - det räknas separat
(`unknownYearPendingByType`) och blockerar därmed INTE aktiv sökning för
ett namngivet prioriterat år. Detta är en genuin, medveten
beteendeförändring från den tidigare pipelinen (som behandlade VILKET
KÄNT fynd som helst, oavsett år, som att BRF:en var "klar"). Bekräftat mot
riktig data i DEL 19-preflighten: HSB Brf Korndahl hade 10 kandidater med
okänt år som korrekt INTE hindrade en ny, specifik 2025-sökning.

### Två querybudget-klampningar som ser ut som samma gräns men löser olika problem

`resolveExternalDocumentQueriesPerBrf()` grenar explicit på om
`queriesPerBrfInput` är satt: ett EXPLICIT värde (den äldre, manuella
1-3-väljaren i discovery-UI:t) behåller sitt gamla, snävare tak
(`clampQueriesPerBrf`, max 3) - oförändrat beteende för den vägen.
`undefined` (ingen explicit budget) betyder istället "använd
administratörens sparade standardbudget" (`DocumentDiscoverySettings.
queriesPerBrf`), klampad till det TEKNISKA hårda taket
(`clampQueriesPerBrfForSettings`, `SEARCH_BUDGET.MAX_QUERIES_PER_BRF=6`).
En första implementation klampade båda vägarna med samma, snävare
funktion - vilket i praktiken tystade ner en administratörsvald budget på
6 till 3, ett genuint fel som fångades av att multiår-testerna aldrig
nådde det tredje prioritetsåret. De två gränserna finns av olika skäl
(en snabb, manuell engångskörning kontra en administrerad
standardpolicy) och ska INTE slås ihop till en gemensam konstant - att
göra det skulle återinföra samma bugg under ett annat namn.

## BRF-026B — En reserverad STUBB är inte en integrationspunkt förrän dess kostnadskontrakt bekräftats

`HsbProvider`/`RiksbyggenProvider` (`document-discovery/providers/`) har
sedan BRF-004 varit medvetna STUBB:ar som alltid returnerar `[]`, med
`DiscoveryMethod.HSB`/`RIKSBYGGEN` redan reserverade i schemat. De ser
vid en första anblick ut som den självklara platsen att implementera
BRF-026B:s HSB/Riksbyggen-sökning - de har rätt namn, rätt enum-värde,
och är redan injicerade i `DISCOVERY_PROVIDERS` (samma lista
`SearchDiscoveryPipelineService` redan konsumerar).

De är dock kopplade in på ETT specifikt ställe: Steg 3:s
`crawlOwnWebsiteForAnnualReport()`, vars egen filkommentar och tester
uttryckligen definierar den som "**0 Brave-anrop**" - en lokal crawl av
en REDAN känd webbplats-URL, ingen ny extern sökning. Att fylla i
stubbarnas `discover()`-metod med riktiga `SearchProvider`-anrop hade
inneburit att VARJE anrop till Steg 3, för VARJE BRF som passerar den
kostnadsfria lokala crawlen, tyst blivit ett betalt Brave-anrop - en
regression av en redan etablerad, testad kostnadsgaranti, upptäckt bara
av den som råkar läsa Steg 3:s "0 anrop"-kommentar tillräckligt noga.

### Beslutet: ett nytt, eget steg - inte en ifylld stubb

Efter att detta bekräftats (och stämts av med användaren) byggdes
"Kompletterande källor" som ett SJÄTTE, fristående pipelinesteg
(`estimateSupplementarySourceCost()`/`runSupplementarySourceSearch()`,
`search-discovery-pipeline.service.ts`) - med SAMMA kostnadsgate-/
budget-/identitetsverifieringsmönster som Steg 2/4 (egen
`SearchCostEstimate`, egen `queriesPerBrf`-beräkning från
administrerade togglar, samma `SearchIdentityChecker.
checkWebsiteIdentity()` som Steg 2 redan använder), men en HELT EGEN,
liten, fast budget. `HsbProvider`/`RiksbyggenProvider` lämnades
OFÖRÄNDRADE (fortfarande `[]`-stubbar i Steg 3) - `DiscoveryMethod.HSB`/
`RIKSBYGGEN` återanvänds istället som PROVENANCE-tagg på kandidater det
NYA steget skapar (härledd från vilken domän träffen faktiskt låg på),
inte som en anropad providerimplementation.

### Lärdomen: ett enum-värde/en injicerad beroendekedja bevisar ingen kostnadsfrihet

`DISCOVERY_PROVIDERS`-listan används idag på TVÅ ställen med olika
kostnadskaraktär: `DocumentDiscoveryService`s äldre, direkta flöde och
`SearchDiscoveryPipelineService`s Steg 3 - BÅDA kostnadsfria per
kontrakt (`DiscoveryProvider.discover()` gör per definition inga
externa sök-API-anrop, bara crawlar en redan känd URL). Ett nytt behov
som RÅKAR passa en befintlig enum/typsignatur (`DiscoveryMethod.HSB`)
är inte samma sak som att det får återanvända den kod-VÄG som råkar
konsumera den typen idag - varje integrationspunkts egna, redan
etablerade kostnadskontrakt (här: "Steg 3 = 0 Brave-anrop", dokumenterat
och testat sedan BRF-024E1) måste kontrolleras EXPLICIT innan en stubb
fylls i, inte antas för att typerna råkar stämma.

### Varför inga nya enum-värden för själva källklassificeringen

Till skillnad från `DiscoveryMethod` krävde INTE `ExternalSourceKind`
någon utökning - `MANAGER_PAGE`/`BROKER_SITE` fanns redan i enumet
(`MANAGER_PAGE` redan aktivt konsumerad av `board-contact.service.ts`
för att skilja en förvaltarsida från en styrelsekälla), bara utan en
automatisk discovery-väg som skapade dem. Detta är samma princip som
BRF-026A:s `MANAGEMENT_REPORT`-tillägg fast i motsatt riktning: BRF-026A
behövde ett genuint NYTT enum-värde (ingen tidigare kod uttryckte
begreppet "förvaltningsberättelse som egen resurs"), medan BRF-026B
återanvänder ett värde som redan fanns men aldrig hade en skrivande väg
- att kontrollera BÅDA riktningarna (saknas begreppet helt? finns
begreppet men är det bara oanvänt?) innan en ny migration skrivs är vad
som höll BRF-026B:s enda schemaändring nere till två booleska togglar.

### En redan flaggad legal begränsning från en TIDIGARE sprint är fortsatt bindande, inte en gammal notering att glömma

`development-history.ts`s källöversikt (DATA_SOURCES) hade sedan
BRF-004C-A/BRF-019A explicit noterat: "Hemnets användarvillkor
förbjuder uttryckligen automatiserad skrapning - explicit undviket."
Denna typ av tidigare, dokumenterad utvärdering är LIKA bindande som
kod - att en ny sprint uttryckligen ber om en Hemnet-integration
upphäver inte automatiskt en tidigare identifierad legal/ToS-risk, och
att bygga funktionen först och fråga om den EFTERÅT hade varit fel
ordning. Den faktiska implementationen (en `site:hemnet.se`-sökning via
Brave, följt av EN robots.txt-respekterande sidhämtning för
identitetskontroll - samma mekanism som redan gäller alla webbplatser i
systemet) är tekniskt sett en mindre invasiv åtgärd än den ospecificerade
"skrapning" den ursprungliga varningen syftade på, men tillräckligt nära
gränsen för att inte tyst antas vara okej. Lösningen: bygg och testa
funktionen (tekniken i sig är sund och återanvänder redan granskade
mönster), men låt den vara AVSTÄNGD som standard
(`DocumentDiscoverySettings.brokerSiteEnabled`, default `false` sedan
migration `20260902093000_brf_026b_broker_site_default_off`) med en
synlig varningstext i `/settings` - flytta det legala/affärsmässiga
beslutet till en administratör med full information, istället för att
Claude ensidigt avgör frågan åt dem i endera riktningen.

## BRF-026C+D — En pilot med 0 träffar är fortfarande ett giltigt, informativt resultat

BRF-026C:s skarpa 5-BRF-pilot gav 0/5 träffar för HSB/Riksbyggen, men
**0 tekniska fel**. Den kombinationen är en viktig, ofta förbisedd
skillnad: en pipeline som konsekvent misslyckas TEKNISKT (fel,
timeouts, blockerade fetchar) säger inget om SÖKSTRATEGIN - bara att
något är trasigt. En pipeline som lyckas tekniskt men ändå ger 0 träffar
isolerar problemet till EXAKT ett lager: frågekonstruktionen eller
källans faktiska innehåll. Det är precis den isoleringen som gjorde det
möjligt att gå direkt till en riktad, billig (0 kr - egen fristående
websökning, inte BRF-Portalens SearchProvider-budget) undersökning av
ROTORSAKEN istället för att gissa i kod.

### Primär/fallback-mönstret återanvänder den BEFINTLIGA early-stop-loopen - ingen ny kontrollstruktur

`buildManagerPageQueries()` bygger nu upp till fyra queries i en FAST
prioritetsordning: [hsb-primär (normaliserat namn+kommun),
riksbyggen-primär (samma mönster), hsb-fallback (org.nr),
riksbyggen-fallback (org.nr)]. Den anropande loopen
(`searchOneSupplementarySource`) itererar redan queries i ordning och
stannar vid FÖRSTA träffen - detta är EXAKT samma mekanism som redan
fanns för BRF-026B:s ursprungliga två-query-lista. Att lägga till
"primär → fallback bara om primär missar"-semantik krävde alltså INGEN
ny kontrollstruktur (ingen villkorlig gren, inget nytt tillstånd) - bara
en annan ORDNING på en redan existerande, redan testad lista. Detta är
samma lärdom som `annual-report-source-classification.ts`s
rankningsmönster (BRF-024E3): rätt PRIORITETSORDNING på en redan
befintlig loop löser ofta ett "smartare urval"-krav utan att loopens
egen logik behöver bli smartare.

### En strukturell skillnad mellan två källor kräver olika lösningar - inte samma optimering på båda

Undersökningen visade att HSB och Riksbyggen har FUNDAMENTALT olika
webbnärvaromönster: HSB har en konsekvent `hsb.se/<region>/brf/<kort-
namn>/`-struktur per förening (ett NAMNGIVNINGSPROBLEM, löst av
`normalizeManagerPageSearchName()`), medan många Riksbyggen-förvaltade
föreningar HELT SAKNAR en riksbyggen.se-sida (ett TÄCKNINGSPROBLEM -
sidan finns inte där, oavsett hur frågan formuleras). Att fortsätta
justera query-TEXTEN mot riksbyggen.se hade inte löst det andra
problemet - en bredare källdomän (t.ex. bostadsratterna.se) vore en
annan sorts lösning, medvetet lämnad UTANFÖR denna sprints scope (kräver
ett eget produktbeslut om en ny målkälla, inte bara en kodändring).

## BRF-049 — En apply-grind som skriver till RADEN SJÄLV, inte till ett delat målfält: varför samma "finding → apply"-mönster som ManagingAgent löses annorlunda för BoardMember/BrfContact

BRF-040/041B byggde redan ett etablerat apply-mönster:
`MANAGEMENT_COMPANY_MENTION` (ett `ExtractedFinding`) skrivs till `Brf.
managingAgentId` (ett SEPARAT, delat skalärfält) via
`evaluateManagingAgentApplyState()` + en dedikerad
`ExtractedFindingApply`-loggtabell (previousValue/newValue/appliedAt/
appliedById) - nödvändig eftersom FLERA findings kan konkurrera om SAMMA
fält, och fältets tidigare värde måste journalföras för att kunna
resonera om konflikter.

BoardMember/BrfContact har INGET sådant delat målfält att skriva till -
raden SJÄLV (webbcrawl-fyndet, `documentId=null`) ÄR redan den
operativa datastrukturen som `/data-coverage` och BRF-sidans "Aktuell
styrelse" läser direkt (etablerat sedan BRF-015/016, före BRF-049).
Att kopiera ManagingAgent-mönstret rakt av (en parallell apply-logg som
skriver ETT ANNAT ställe) hade därför introducerat en logisk dubblering
utan motsvarande nytta. BRF-049 löser istället samma underliggande
problem ("en ograskad, potentiellt föråldrad rad ska inte automatiskt
räknas som sanning") genom att lägga `appliedAt`/`appliedById` DIREKT på
`BoardMember`/`BrfContact` - samma fält-par-mönster som `reviewedAt`/
`reviewedById` redan etablerade, men ett separat, senare steg i samma
rads livscykel. Spårbarheten (källa → fynd → granskning → apply) är
redan fullständig via radens egna FK-kedja (`sourceReferenceId` →
`SourceReference` → `Source`) eftersom raden ALDRIG raderas (append-only
sedan §20/BRF-016) - ingen extra loggtabell behövs för att kunna svara
"varför tror vi detta, och vem bekräftade det".

### RecencyLevel persisteras vid OBSERVATIONSTILLFÄLLET - inte vid apply-tillfället

BRF-046/047/048s `findRecencySignal`/`classifyRecencyLevel` fanns redan
som ren funktion, men anropades ENDAST i BRF-047/048:s
apply-preflight-RAPPORT via en SEPARAT, färsk ombhämtning av BRF:ens
startsida - en dokumenterad svaghet (sidan som klassificerades var inte
nödvändigtvis samma sida som det faktiska fyndet kom från). BRF-049
flyttar anropet till `BoardContactService.searchCandidate()` - EN gång
per hämtad sida, på EXAKT samma `content.pageText` som
`extractBoardMembers()`/kontaktextraktionen redan använder - och
persisterar resultatet på varje rad `upsertBoardMember`/`upsertContact`
skapar eller uppdaterar. Detta är samma princip som redan styr
`lastObservedAt` (alltid uppdaterad vid ny observation, oavsett rewiew-
status) - en frusen ögonblicksbild av "vad den SENASTE crawlen faktiskt
såg", aldrig omberäknad i efterhand från en annan källa.

### Konfliktkontrollen i apply-grinden är MEDVETET en egen implementation, inte ett rakt återbruk av preflight-rapportens kategorisering

`board-apply-preflight.ts` (BRF-047/048) klassificerar "en annan
namngiven person har redan denna roll" som en konflikt OAVSETT roll -
korrekt för en RAPPORT som bara mäter mönsterfrekvens, men skulle ha
gjort en RIKTIG apply-grind praktiskt oanvändbar för flerpersonsroller
(en BRF med tre ledamöter kunde bara fått EN av dem applicerad).
`board-apply-eligibility.ts` bygger därför en egen, rollmedveten
variant som återanvänder `SINGLE_OCCUPANCY_ROLES` (exporterad från
`board-conflict.ts`, samma domängrundade regel som redan styr UI:ts
"⚠ Konflikt"-flagga) - samma bakomliggande princip, men den STRIKTARE
konfliktregeln gäller uttryckligen bara ORDFORANDE/VICE_ORDFORANDE/
KASSOR/SEKRETERARE.

## BRF-052 — Två pass, en run-rad: källprovenance som två nullable tidsstämplar, progress som en steghistorik-JSON, och varför räknar-additionen måste vara `increment`

### Ett SourceRole-behov löst utan en SourceRole-modell

Med SCB som primär populationskälla och SvenskBRF som en automatisk,
kompletterande andra pass i SAMMA körning uppstod ett behov som ser ut
som ett klassiskt "vilken källa observerade denna rad"-problem - det
naturliga instinkt-svaret är en generell `SourceRole`/polymorf
evidens-koppling. Sprinten avvisade det explicit: `BrfCandidate` fick
istället två smala, konkreta nullable `DateTime`-fält,
`scbObservedAt`/`svenskBrfObservedAt`, som skrivs additivt (aldrig
overwrite - ett fält per källa, aldrig radering av det andra källans
stämpel). Samma beslut avvisade även att återanvända
`BrfCandidateEvidence`/`IdentityEvidenceType` - den modellen beskriver
en helt annan sak (IDENTITETS-evidens: "varför tror vi att detta är en
riktig juridisk person") än käll-korroborering ("vilka källor har sett
denna kandidat"). Att tvinga in det senare i det förra hade gjort
`IdentityEvidenceType`-enumen till en blandning av två oberoende
begrepp - exakt det mönster CLAUDE.md §11 redan avvisar för generell
`entityType`/`entityId`-provenance. Precedensen fanns redan i samma
tabell (`verificationSourceReferenceId` bredvid den primära
`sourceReferenceId` för Bolagsverket-verifiering) - de två nya fälten
är alltså en fortsättning på ett etablerat mönster, inte ett nytt.

### Cross-provider-dedup krävde noll ny kod - men bara för att den redan var korrekt generell

`BrfCandidateService.findExistingForRecord()` slår upp befintliga
kandidater GLOBALT på organisationsnummer, oavsett vilken körning eller
källa som en gång skapade raden (etablerat redan i BRF-024A). Det
kombinerade SCB+SvenskBrf-flödet kunde därför återanvända
`processCandidateRecords()` rakt av för båda passen, med bara en ny
`observedVia`-parameter för att styra VILKET tidsstämpelfält som
uppdateras - ingen ny dedup-logik, ingen risk för dubbelskapade
kandidater när SvenskBrf-passet ser en förening SCB redan skapat. Detta
är ett konkret exempel på varför en tidig, disciplinerad
organisationsnummer-baserad identitetsnyckel (istället för en
namnbaserad eller källspecifik) betalar av sig när en helt ny
källkombination läggs till år senare.

### Progress som en JSON-steghistorik på den befintliga run-tabellen, inte en ny loggtabell

Sprintuppdraget bad om en generell jobbstatusmodell, men den faktiska
lösningen stannade medvetet vid fyra nya kolumner på
`BrfPopulationDiscoveryRun` (`currentStep`/`totalSteps`/`stepName`/
`stepHistory` som en enkel JSON-array) snarare än en ny, normaliserad
"jobsteg"-tabell. Motivet är detsamma som redan etablerat mönster i
detta dokument för `ExtractedFinding` (ett JSON-fält, inte tolv
kolumner): antalet steg är litet, fast och läses alltid som en helhet
tillsammans med sin run - det finns inget behov att fråga eller
indexera på enskilda steg oberoende av sin run. Procent beräknas i
UI:t UTESLUTANDE från `currentStep/totalSteps` - aldrig en tidsbaserad
uppskattning - vilket är den konkreta konsekvensen av sprintuppdragets
"ingen fejkad procent"-krav: hellre en grov men ärlig 2/5 än en slät
men påhittad 43 %.

### Två pass som skriver till SAMMA run-rad måste addera, aldrig ersätta

Den mest lärorika buggen denna sprint var inte en testfailure utan ett
fynd under en LIVE-körning mot riktig Mölndal-data: de mellanliggande
Bolagsverket-verifieringsräknarna skrevs som absoluta värden från
respektive pass egna, lokala counter-objekt. Så länge bara ETT pass
någonsin skrev till en run-rad (den ursprungliga, rena SCB-varianten)
var detta ofarligt - båda skrivningarna kom från samma räknare. Så
fort ett ANDRA, oberoende pass (SvenskBrf) också kan behöva skriva
till SAMMA rad blir en absolut skrivning en tyst regression: det sist
körda passets (ofta mindre) tal skriver över det först körda passets
redan korrekta totaler, utan att någon konsistenskontroll flaggar det
- run-rader är inte versionerade och har ingen "väntade du dig detta
värde"-kontroll. Lösningen är generell, inte punktvis: varje fält på
en delad statusrad som kan uppdateras av MER ÄN EN oberoende
körningsfas ska skrivas med Prisma `{ increment: N }`, aldrig ett
beräknat absolutvärde - en regel värd att komma ihåg för varje framtida
flerpass-jobb som byggs ovanpå samma `BrfPopulationDiscoveryRun`- eller
progress-mönster.

## BRF-053 — En run utan items-tabell är ett medvetet val, inte en förenkling: samma progress-vokabulär, en annan strukturell lösning

### `DocumentImportBatchRun` återanvänder BRF-052:s stegvokabulär men INTE `BulkDiscoveryRun`s tvånivåstruktur

Två redan etablerade run-mönster fanns att välja mellan: BRF-052:s
encelliga `BrfPopulationDiscoveryRun` (`currentStep`/`totalSteps`/
`stepHistory` på EN rad) och BRF-017:s tvånivå-`BulkDiscoveryRun`/
`BulkDiscoveryRunItem` (ett run-aggregat PLUS en egen rad per oberoende
arbetsenhet med sin egen status/`errorReason`). En dokumentbatch verkar
vid första anblicken passa `BulkDiscoveryRunItem`s mönster bättre - N
oberoende dokument som var och en kan lyckas/misslyckas för sig. Valet
föll ändå på det FÖRRA mönstret, av ett skäl som inte är uppenbart förrän
man frågar "var skulle en items-rad få sin information ifrån?": för
`BulkDiscoveryRun` finns inget annat ställe som redan äger
per-BRF-utfallet, så en egen `BulkDiscoveryRunItem`-rad är den ENDA
platsen den informationen kan bo. För en dokumentbatch äger
`DocumentCandidate.status`/`.notes` REDAN exakt den informationen (satt
av `approveAndImport()`, samma väg oavsett om anropet kom via en batch
eller ett enskilt klick) - en parallell `DocumentImportBatchRunItem`-rad
hade dupplicerat en sanning som redan finns någon annanstans, med de två
källorna oundvikligen glidande isär över tid (exakt det mönster CLAUDE.md
redan varnar för generellt vad gäller parallella felsystem). Lösningen:
`DocumentImportBatchRun` minns bara VILKA kandidat-ID:n som ingick
(`candidateIds`, en JSON-array, en frusen ögonblicksbild i linje med
samma princip som `BulkDiscoveryRun`s egna konfigurationsfält) och slår
upp deras AKTUELLA status via en vanlig `WHERE id IN (...)`-fråga vid
läsning - aldrig en skriven kopia.

### En hängande extern I/O-anrop i en batch-loop är en klass av bugg, inte ett engångsfynd

`approveAndImport()` fanns redan, väl testad, innan denna sprint - men
alltid anropad EN gång per HTTP-request (ett användarklick), aldrig i en
tight loop över flera kandidater i följd utan mänsklig paus emellan. Den
skillnaden var tillräcklig för att avslöja ett beteende ingen tidigare
sprint såg: en verklig extern URL kunde hänga långt bortom
`SafeHttpClient`s egen, redan existerande tidsgräns (upptäckt LIVE, inte
i ett fake-provider-test - se DOKUMENTATION.md). Den strukturella
lärdomen: `SafeHttpClient`s tidsgräns skyddar ETT anrop, men skyddar
INTE en loop som kedjar flera sådana anrop - en batch-orkestrerare som
litar blint på att en beroende-tjänst "redan har en timeout" ärver bara
den tjänstens EGEN skyddsnivå, inte en garanti om att HELA batchen
någonsin blir klar. `withItemTimeout()` (`Promise.race` runt varje
item-anrop) är därför medvetet lagd på ORKESTRERINGSNIVÅN, inte inne i
`approveAndImport()` eller `SafeHttpClient` - varje framtida batch-loop
som upprepar samma tjänst många gånger i följd (t.ex. en framtida
OCR-batch, eller BRF-054:s planerade bulk-godkännande av `BrfCandidate`)
bör anta samma sak: ett enskilt anrops egen timeout är inte samma sak
som en hel batchs.

### Ett fire-and-forget-jobb som bara lever i processminnet MÅSTE ha orphan recovery - annars blockerar dess egen concurrency-spärr sig självt för alltid

Detta hittades genom en genuin olycka under sprintens egen felsökning,
inte genom att aktivt leta efter det: en kodändring triggade en normal
dev-watch-omstart MEDAN en batch fortfarande kördes. Bakgrundsarbetet
(`void this.runBatchImportInBackground(...)`, samma fire-and-forget-
mönster som BRF-052/BRF-017 redan etablerat) dog tyst med processen,
men dess run-rad stod kvar som RUNNING i databasen för alltid - och
eftersom `startBatchImport()`s concurrency-spärr uttryckligen letar
efter PENDING/RUNNING-rader (DEL 11, med rätta), hade denna EN
kvarlämnade rad blockerat VARJE framtida batch-import permanent, utan
något naturligt sätt att upptäcka varför. De tre andra
run-modellerna i kodbasen (`BrfPopulationDiscoveryRun`,
`BulkDiscoveryRun`, `BrfWorkItem`) har alla redan en
`onModuleInit()`-orphan-recovery av precis detta skäl - vid tidpunkten
för BRF-053:s design föreföll det som ett för-säkerhets-skull-mönster
snarare än ett strikt nödvändigt; den verkliga incidenten bevisade att
det INTE är valfritt för någon modell som kombinerar "fire-and-forget
bakgrundsarbete" med "en concurrency-spärr baserad på kvarvarande
PENDING/RUNNING-rader". Regeln generaliserar: varje ny run-modell byggd
enligt detta mönster (se även CLAUDE.md) måste ha orphan recovery
implementerad SAMTIDIGT som concurrency-spärren, aldrig som ett separat,
senare steg.

## BRF-054 — En "ny funktion" som till hälften redan fanns: varför en parallell, inte en ombyggd, väg var rätt beslut

Sprintuppdraget beskrev bulk-godkännande som om det inte fanns alls.
DEL 0:s inventering visade att `batchApprove()`/`batchPromote()`
(BRF-024B) redan gjorde det mesta av det tunga arbetet - server-
revalidering per kandidat, återanvändning av oförändrade `approve()`/
`promote()`, partiella per-kandidat-resultat. Den faktiska, smalare
luckan var: ingen serverberäknad "är detta uppenbart säkert"-
klassificering fanns, och den befintliga vägen är SYNKRON (kapad vid 50
kandidater av just det skälet - en rimlig gräns för ett HELT manuellt
urval, men fel gräns för "hundratals kandidater vid en första
kommuninläsning").

Den uppenbara, men FELAKTIGA, lösningen hade varit att bygga om
`batchApprove`/`batchPromote` till att bli asynkrona och höja taket.
Det hade brutit två redan etablerade kontrakt samtidigt: (1) den
befintliga frontend-UI:n för manuellt urval förväntar sig ett
synkront svar den kan visa direkt (`BatchApproveResultsPanel`), och
(2) en högre gräns på en fortfarande helt manuellt sammansatt lista är
inte samma säkerhetsnivå som en serverberäknad, eligibility-filtrerad
lista - att bara höja taket hade tyst gjort det möjligt att av misstag
skicka in 200 OGRANSKADE kandidater i en enda synkron begäran.

Lösningen blev därför en HELT PARALLELL väg (`BrfBulkApprovalRun` +
`computeBulkApprovalEligibility()`) som återanvänder samma
underliggande primitiv (`approve()`/`promote()`, oförändrade) men har
sin EGEN, striktare ingång: bara serverklassificerat "säkra" kandidat-
ID:n kan skickas till den (frontend skickar visserligen fortfarande
bara ID:n, som alltid, men UI:t erbjuder aldrig en väg att mata in
ett obegränsat manuellt urval i den asynkrona vägen). De två vägarna
löser genuint olika problem - ett litet, redan handplockat urval
(synkront, direkt svar önskvärt) kontra en hel kommuns första
inläsning (asynkront, kräver progress) - och existerar därför avsiktligt
sida vid sida, inte som en miglater-utfasad övergångslösning. Samma
lärdom som redan finns i detta dokument om `BulkDiscoveryRun`/
`BrfPopulationDiscoveryRun` (två strukturellt olika run-modeller för
två strukturellt olika problem, inte en generaliserad "jobbmodell för
allt"): en gemensam STEG-vokabular (BRF-052/053-mönstret) är rätt att
återanvända rakt av, men det tvingar INTE alla batchoperationer in i
samma endpoint eller samma frontend-urvalsmekanism.

## BRF-056 — Ett verifierat beslut behöver inte en egen evidensmodell: en tunn status+tidsstämpel+notis räcker när det finns EN sammanvägd slutsats, inte flera separata bevis

BRF-055B producerade en riktad, ofta flersignals-analys per kandidat
(SvenskBRF-detaljsidans postnummer, en riktad SCB-kontroll mot en
namngiven alternativ kommun, Bolagsverkets registrerade adress) för att
komma fram till EN sammanvägd slutsats: hör den här kandidaten
geografiskt hemma i den sökta kommunen eller inte? Den självklara,
etablerade vägen i detta projekt hade varit att modellera detta som
ytterligare evidensrader (jämför `BrfCandidateEvidence`,
`AgreementFieldEvidence`/`AgreementServiceFieldEvidence`, §11) - men de
modellerna finns för att flera OBEROENDE källor ska kunna stödja
(eller motsäga) SAMMA datapunkt, var och en spårbar till sin egen
`SourceReference`. BRF-055B:s slutsats är inte flera källor som pekar
mot samma fält - det är redan EN människas (eller i detta fall: en hel
sprints) sammanvägning av flera signaler till ETT beslut. Att tvinga in
det i evidensmodellen hade krävt en ny `SourceReference` som beskriver
"en sammansatt analys över flera tidigare körningar", vilket inte är
vad den modellen är byggd för.

Lösningen blev därför medvetet MINIMAL: tre nya, nullable fält direkt
på `BrfCandidate` - `geographicVerificationStatus` (enum),
`geographicVerifiedAt` (tidsstämpel), `geographicVerificationNote`
(fritext för den mänskliga/sprint-sammanvägningen). Samma princip som
`bolagsverketStreet` m.fl. (BRF-055B DEL 7): en tunn, denormaliserad
ögonblicksbild av ett REDAN GJORT beslut, inte en ny generell
"varför tror vi detta"-arkitektur. Den bakomliggande, detaljerade
analysen (vilken SCB-kommun som faktiskt matchade, vilken SvenskBRF-
sida som hämtades) lever kvar där den hörde hemma hela tiden -
DOKUMENTATION.md/DEL-rapporterna - `geographicVerificationStatus`
lagrar bara den ENDA bit som en efterföljande, automatiserad
eligibility-kontroll faktiskt behöver kunna läsa utan att tolka fri
text.

Samma försiktighetsprincip som BRF-054:s parallella väg gäller den nya
grenen i `computeBulkApprovalEligibility()`: den nya
`CONFIRMED_TARGET_MUNICIPALITY`-vägen lades till som ETT nytt `case` i
en `switch` som ENDAST körs när kandidaten redan är SvenskBRF-only
(`!scbObservedAt && svenskBrfObservedAt`) - den rör inte, och kan inte
av misstag försvaga, den ursprungliga SCB-vägens villkor, eftersom den
aldrig ens utvärderas för en SCB-observerad kandidat. En regressions-
test (`BRF-056 A`) bevisar detta explicit: en SCB-kandidat med en
`CONFIRMED_OTHER_MUNICIPALITY`-status (som skulle blockera VIA
SvenskBRF-grenen) förblir ändå fullt eligible, eftersom den grenen
aldrig nås.

## BRF-059 — En jobmotor är steg-major, inte BRF-major: varför "det smalnade urvalet" nästan blev en tyst dataförlustbugg

`EnrichmentJobService` (`BrfEnrichmentRun`) orkestrerar sju steg
(webbplats-/dokumentdiscovery, import, textextraktion, TV/bredbandsfynd,
förvaltarextraktion) över ett fruset urval BRF:er. Den mest naturliga
modelleringen hade varit BRF-major: för varje BRF, kör steg 1-7 i tur och
ordning. Den faktiska koden är istället STEG-major: kör steg 1 över HELA
urvalet, sedan steg 2 över hela urvalet, osv - av ett konkret, redan
etablerat skäl: de underliggande tjänsterna (`SearchDiscoveryPipelineService.
runWebsiteAndLocalCrawlStage(brfIds)`/`runExternalDocumentSearchStage(brfIds,
queriesPerBrf)`) är REDAN batch-orienterade (tar en hel lista BRF-id:n åt
gången, precis så BRF-058:s pilot kördes för hand) - att linda in dem i en
BRF-major-loop hade krävt att antingen bryta upp dem i en-BRF-i-taget-anrop
(förlorar deras egen interna batching/early-stop) eller bygga en parallell
batch-orkestrering runt en BRF-major-loop, vilket är exakt den "parallella
pipeline" sprintuppdraget (DEL 1/13) uttryckligen förbjuder.

Steg-major-designen introducerar dock ett eget, verkligt problem: en
avsmalning av urvalet MELLAN steg (DEL 15 - "skicka bara de BRF:er som
fortfarande saknar en årsredovisning vidare till nästa, dyrare steg") får
INTE av misstag bli permanent för resten av körningen. Den första
implementationen använde EN gemensam `activeBrfIds`-variabel för både
avsmalningslogiken (steg 1-3) OCH de senare stegen (import/textextraktion/
fynd/förvaltare) - vilket innebar att en BRF som redan hade en färdig
kandidat FÖRE discovery-stegen (t.ex. från en tidigare körning, som
Murbräckan 15 och Kroklyckan i BRF-059:s egen 10-BRF-testbatch, DEL 20)
filtrerades bort av avsmalningen och därför ALDRIG nådde import-/fynd-
/förvaltarstegen i den körningen - en tyst, verklig dataförlust som bara
syntes genom att `DOCUMENT_IMPORT`/`FINDING_EXTRACTION`s `totalItems` i
`stepHistory` var mindre än urvalets faktiska storlek. Fixen var att
separera de två begreppen tydligt: `discoveryBrfIds` (smalnar av, används
ENDAST av de tre discovery-stegen) och `brfIds` (det ursprungliga, frusna
urvalet - används OFÖRÄNDRAT av import/textextraktion/fynd/förvaltare,
eftersom VILKEN BRF som helst i urvalet kan ha en importerbar kandidat,
oavsett om den kom dit via detta eller ett tidigare pass). Ett dedikerat
enhetstest (`enrichment-job.service.spec.ts`) bevisar detta explicit med
mockade beroenden - se DOKUMENTATION.md för hur den riktiga testbatchen
(mot verklig databas) först avslöjade buggen.

En andra, medveten designavvägning: `BrfEnrichmentStep`-enumen har ETT
värde (`SVENSKBRF_DOCUMENT_DISCOVERY`) som ALDRIG används som ett eget
körningssteg. SvenskBRF (BRF-059 DEL 14, `SvenskBrfDocumentProvider`) är
registrerad som en av flera `DiscoveryProvider`-implementationer i
`providers.module.ts` - `DocumentDiscoveryService.runDiscovery()` kör
ALLA registrerade providers (webbplatscrawl, SBC, SvenskBRF, m.fl.) i EN
gemensam körning per BRF, med delad identitets-/dedupe-hantering. Att ge
SvenskBRF ett eget, separat körningssteg hade krävt en parallell kopia av
den identitets-/dedupe-pipelinen (exakt vad DEL 13 varnar för) - det
kvarvarande, oanvända enum-värdet är alltså en medveten framtida
platshållare, inte en bugg eller en halvfärdig implementation.

## BRF-060 — Kostnads-idempotens som en fingerprint-cache PÅ ANROPSSTÄLLET, inte en decorator på providerkontraktet

`SearchProvider`-kontraktet (`search-provider.interface.ts`) är medvetet
leverantörs- OCH anropar-agnostiskt - `SearchQuery` bär ingen `brfId`, bara
en färdigbyggd frågesträng/avsikt. Den naturliga, "arkitektoniskt renaste"
platsen att lägga en kostnads-cache hade därför varit en decorator runt
`SEARCH_PROVIDER`-token (samma mönster som `DisabledSearchProvider`) - men
det hade krävt att antingen bryta kontraktets BRF-agnosticism (lägga till
`brfId?` på `SearchQuery`, ett välmenat men ändå ett every-caller-berört
kontraktstillägg) eller gissa fram `brfId` ur frågesträngen (skört, aldrig
gjort). Lösningen blev istället att lägga cachningen VID de exakt två
ställen i `SearchDiscoveryPipelineService` som faktiskt äger `brfId` i sitt
lokala scope när de anropar `SearchProvider.search()` (`searchWebsiteViaBrave`
Steg 2, `runOneTargetSearch` Steg 4) - `SearchExecutionCacheService.execute()`
tar `fingerprint`/`provider`/`brfId`/`intent` explicit och en `executor`-
callback, snarare än att implementera `SearchProvider`-gränssnittet själv.
Detta höll kontraktet oförändrat (0 ändringar i `search-provider.interface.ts`,
`brave-search.provider.ts`, `disabled-search.provider.ts`) och gjorde det
möjligt att MEDVETET UTELÄMNA det tredje anropsstället
(`searchOneSupplementarySource`, BRF-026B, pausad) utan att röra en
gemensam decorator som annars hade påverkat alla tre.

En andra, viktig lärdom (upptäckt under pilotens EGNA, riktiga körning, inte
förutsedd i planeringen): att göra en återanvänd fråga "gratis" (den
förbrukar inte `remainingBudget`/`queriesPerBrf`) är INTE bara en
kostnadsbesparing vid en identisk omkörning - det låter samma nominella
budget utforska FLER distinkta mål (t.ex. fler årtal) över flera
körningar, eftersom redan besvarade frågor inte längre konkurrerar om
platserna i `queries.slice(0, remainingBudget)`. BRF-060:s tredje
körning visade detta konkret: `requestsReused` växte (30→60) medan
`requestsExecuted`/den faktiska kostnaden förblev EXAKT densamma (30
anrop/1,5 kr) mellan körning två och tre - budgeten "återinvesterades"
i nya mål istället för att bara sparas.

En tredje lärdom, den mest praktiska: BRF-053s princip ("en batch-loop
som anropar samma I/O-beroende tjänst upprepade gånger MÅSTE ha en egen
orkestreringsnivå-timeout") gäller lika mycket för en HELT NY
orkesteringsmotor (`EnrichmentJobService`, byggd i BRF-059) som för den
ursprungliga `DocumentDiscoveryService` den härstammar ifrån - och
glömdes bort vid det första bygget. Den konkreta kostnaden av att glömma
den var inte teoretisk: en riktig 50-BRF-pilot fastnade på ETT item i
över tre minuter innan bristen upptäcktes och fixades (samma
`withItemTimeout()`-mönster, 120s, tillagt på samtliga fyra per-BRF-lopp
i `EnrichmentJobService`). Varje ny orkesteringsmotor byggd efter detta
mönster bör ha detta skydd FRÅN BÖRJAN, inte upptäckt genom en verklig
hängning.

## BRF-061 — Concurrency-benchmark och den ofullständiga rotorsaksdiagnosen från BRF-060

**Concurrency valdes genom mätning, inte gissning - och den lägsta värdet
som gav en tydlig vinst valdes, inte det snabbaste.** Ett fristående
benchmark (`tmp-verify/svenskbrf-concurrency-benchmark.ts`, raderat efter
mätningen - se DOKUMENTATION.md för de fullständiga siffrorna) körde
SAMMA 12 kända BRF:er mot RIKTIGA svenskbrf.se-anrop vid concurrency
1/2/3. Mönstret var tydligt avtagande avkastning: 1→2 sparade ~4s
(-26,5 %), 2→3 sparade bara ytterligare ~1,7s (-15,9 % till, dvs. en
mindre marginalvinst). Eftersom uppdraget uttryckligen bad om "lägsta
concurrency som ger en TYDLIG tidsvinst utan ökad felrisk" - inte
"snabbast möjligt" - valdes 2, inte 3, trots att 3 var någon marginal
snabbare och lika felfri. Detta är en medveten avvikelse från att bara
maximera en enskild mätvärde: en konservativ, väl underbyggd
concurrency-nivå är mer värd än en marginellt snabbare men mindre
konservativ.

En förutsättning för att concurrency>1 ens är säkert: `SvenskBrfDocumentProvider`s
delade `lastRequestAt`-spärr (BRF-060) måste boka nästa lediga tidslucka
SYNKRONT, utan någon `await` mellan beräkning och bokning - annars kan två
parallella `discover()`-anrop läsa samma gamla värde och båda smita ut
nästan samtidigt. Detta var inte en teoretisk oro: koden hade exakt detta
mönster (beräkna `wait` → `await sleep(wait)` → sätt `lastRequestAt = now()`,
med bokningen EFTER väntan) innan BRF-061 upptäckte och fixade det (bokning
FÖRE väntan, `lastRequestAt = now() + wait`). Ett regressionstest
(två parallella `discover()`-anrop, verifierar att alla fyra riktiga
sidhämtningar ändå hålls ≥380ms isär) skyddar denna egenskap framåt.

**Den viktigaste lärdomen är dock att BRF-060:s egen rotorsaksdiagnos av
sin "hängning" var korrekt men OFULLSTÄNDIG.** BRF-060 identifierade och
fixade `SvenskBrfDocumentProvider`s saknade artighet mot svenskbrf.se (en
verklig, bekräftad orsak). Men när BRF-061 körde en 100-BRF-pilot med
denna fix redan på plats, återkom EXAKT samma symptom (samma BRF,
"Brf Göteborgshus nr 11", tog 274,8s) - trots att ett isolerat benchmark
av just den providern visade 0 timeouts på 12 andra BRF:er. Diagnostiken
(se DOKUMENTATION.md, "Buggar upptäckta") spårade detta till en HELT
ANNAN, separat mekanism: `DocumentDiscoveryService.runDiscovery()` gör en
EFTERFÖLJANDE, obegränsad PDF-identitetskontroll för VARJE kandidat en
provider hittat (upp till `MAX_PDF_INSPECTIONS_PER_RUN=20`), HELT UTANFÖR
både SvenskBRF-providerns egen 30s-cap OCH dess artighets-/spacing-logik
(en separat `SafeHttpClient`-väg). 20 × upp till 12s (`PAGE_FETCH_TIMEOUT_MS`)
matchar den observerade tiden nära nog exakt.

**Lärdomen att generalisera:** när ett symptom (en långsam/hängande item)
åtgärdas genom att fixa DEN FÖRSTA troliga orsaken som hittas, betyder
inte att symptomet upphör att det var den ENDA orsaken - flera oberoende
mekanismer i samma anropskedja kan var för sig producera samma yttre
symptom. En riktig verifiering (ett isolerat benchmark av den specifika
fixade komponenten) är nödvändig för att skilja "detta är löst" från
"detta specifika, redan identifierade problem är löst, men samma symptom
kan ha fler orsaker". BRF-061 löste INTE PDF-inspektionsloopens egen
brist på en tidsbudget (utanför sprintens scope - en delad kodväg som
används av flera andra discovery-vägar, inte bara SvenskBRF/concurrency)
- den lämnades som en dokumenterad, kvantifierad känd begränsning för en
framtida sprint, snarare än att antingen (a) felaktigt hävda att BRF-060s
fix var otillräcklig/fel, eller (b) tyst utöka denna sprints scope för
att också fixa en helt annan komponent.

En riktad diagnostik (isolerad körning av samtliga 16 kvarvarande
OCR-kö-dokument, en och en, via den redan befintliga
`POST /documents/:id/ocr`-endpointen) bekräftade detta ytterligare: INGET
enskilt dokument - inklusive de två största, mest misstänkta - kraschade
processen när det kördes isolerat. Kraschen krävde alltså den FULLA
orkestreringens ackumulerade tillstånd (flera tidigare steg i samma
Node-process) för att uppstå, inte en enskild dokumentegenskap. Detta är
ett konkret exempel på varför "isolera och reproducera" är ett starkare
diagnostiskt verktyg än att bara studera vilket item som råkade vara
`currentItemLabel` vid kraschtillfället - det senare pekar bara ut VAR i
loopen kraschen inträffade, inte VARFÖR.

## BRF-062 — TEXT_EXTRACTION-minnesdiagnostik: streaming rastrering, och varför "saknad GC" var fel hypotes

**Den naturliga första hypotesen visade sig vara fel, och det gick att
bevisa det innan en kodändring gjordes.** Efter BRF-061:s ofullständiga
rotorsaksdiagnos (PDF-inspektionsloopens saknade tidsbudget) låg det nära
till hands att anta att "produktionsprocessen saknar `--expose-gc`, så
minne hinner inte städas mellan dokument" var den slutgiltiga
förklaringen. BRF-062 testade detta DIREKT: samma 99-dokumentkorpus kördes
isolerat, dels MED `--expose-gc` + manuellt `global.gc()`-anrop mellan
varje dokument, dels UTAN. Båda visade EXAKT samma mönster - RSS pendlade
mellan en baslinje (~340 MB) och dokumentspecifika toppar (800 MB-2 GB),
och återgick konsekvent till baslinjen efter varje dokument, oavsett om
`gc()` anropades manuellt eller ej. Detta är korrekt, väntat V8-beteende
(den automatiska garbage collectorn kör oavsett flaggan - `--expose-gc`
exponerar bara en manuell TRIGGER för en fullständig, synkron insamling
på begäran, den stänger inte av den automatiska, bakgrundskörande
insamlingen). Slutsatsen: "saknad manuell GC" var INTE den
differentierande faktorn mellan en isolerad körning och en riktig krasch
- något annat måste förklara varför EXAKT SAMMA dokumentsekvens fungerar
isolerat men kraschade i den fulla, sjusteg-orkestrerade körningen.

**Rotorsaken satt i en helt annan del av koden än där symptomet visade
sig.** `pdf-rasterizer.ts` (använd av BÅDE `OcrService.runOcr()` och den
separata `PdfIdentityInspector.runOcrFallback()`) rastrerade tidigare
HELA dokumentet till en array av PNG-buffertar INNAN funktionen ens
returnerade till anroparen - för ett 34-sidigt dokument höll detta
800 MB-2 GB nativt minne (canvas-buffertar, INTE JS-heap, vilket är
varför `heapUsed` aldrig visade motsvarande tillväxt i diagnostiken) i
minnet SAMTIDIGT, helt i onödan eftersom OCR:en ändå bara bearbetar en
sida i taget. Detta var en verklig, kvantifierad risk (bekräftad i
isolering) men INTE ensamt tillräckligt för att krascha processen
isolerat - det förklarar bara VARFÖR en enskild, stor sida bidrar mycket
till toppen, inte varför just den fulla orkestreringen (till skillnad
från en isolerad körning av samma dokumentsekvens) faktiskt kraschade.

**Fixen (streaming rastrering via en async generator,
`openPdfForRasterization()` som returnerar `{ totalPages, pages }` istället
för `Promise<RasterizedPage[]>`) minskar ändå det STÖRSTA möjliga
samtidiga minnesavtrycket till en enda sidas buffert, oavsett
dokumentets totala sidantal** - en genuin, generellt korrekt förbättring
oavsett om den ensam förklarar hela krascharmönstret. Den avgörande,
direkta bekräftelsen kom inte från den isolerade diagnostiken (som aldrig
kraschade, med eller utan fixen) utan från en RIKTIG, kontrollerad
mini-körning (15 BRF) genom den FULLA `EnrichmentJobService`-
orkestreringen MED fixen på plats - COMPLETED på första försöket, 4 min
18 s, ingen omstart. Detta är den enda typ av test som kan skilja "fixen
löser det faktiska produktionsproblemet" från "fixen är en teoretiskt
rimlig förbättring som händelsevis inte motbevisades av ett isolerat
test som aldrig reproducerade det verkliga felet till att börja med".

**Metodologisk lärdom att generalisera:** när ett isolerat
reproduktionsförsök konsekvent MISSLYCKAS med att återskapa ett verkligt
produktionsfel (trots upprepade, noggranna försök), är slutsatsen inte
nödvändigtvis "felet är löst" eller "det går inte att reproducera" - det
kan betyda att den isolerade testmiljön saknar en förutsättning som bara
finns i den fulla, verkliga kontexten (här: flera föregående
orkestreringssteg som redan förbrukat en del av processens tillgängliga
minnesutrymme innan OCR:en ens börjar). Den mest tillförlitliga
verifieringen av en fix för ett sådant fel är därför alltid ett
kontrollerat test i den FAKTISKA produktionskontexten (här: en liten,
riktig `BrfEnrichmentRun`), inte bara en allt mer sofistikerad isolerad
reproduktion.

## BRF-064 (DEL 1) — Watch-mode är en utvecklingsbekvämlighet, inte en produktionskörningsmiljö; och varför "fixad kod" och "fixad process" är två olika bevisbördor

**BRF-062 löste det interna minnesmönstret i `pdf-rasterizer.ts` - men en efterföljande, större körning (BRF-064:s 300-BRF-batch) kraschade ändå, tre gånger i rad, med en helt annan signatur än BRF-061/062:s.** Där BRF-061/062:s krascher var korrelerade med SPECIFIKA dokument/minnestoppar, var BRF-064:s tre krascher korrelerade med ett rent TIDSINTERVALL (~60-61 minuters sammanhängande belastning) och delade INGET gemensamt dokument, ingen gemensam kodändring, och ingen mätbar resurstrend. Detta är en viktig generaliserbar signal: när ett kraschmönster INTE korrelerar med någon applikationsnivå-variabel (dokumentstorlek, minnesanvändning, specifik kod) utan istället med ren processlivstid under belastning, är hypotesrymden som bör undersökas KÖRNINGSMILJÖN (processtyp, supervisor, runtime-inpackning), inte applikationskoden - även om applikationskoden råkar vara det som var lättast att misstänka eftersom den redan hade en historik av liknande problem (BRF-061/062).

**Den avgörande experimentella designen var en kontrollerad, minimal A/B-jämförelse, inte ytterligare instrumentering av samma miljö.** Efter att ha uteslutit flera hypoteser genom passiv observation (Windows Aktivitetshanterarens schemalagda uppgifter, händelseloggar, GDI/handle-räkning - samtliga gav "inget avvikande") krävdes ett AKTIVT experiment som isolerade EN variabel: exakt samma OCR-arbetslast kördes samtidigt via två olika processtyper (`nest start --watch` på port 4100, `node dist/src/main.js` på en separat port 4101) under övervakning. Detta är samma "isolera en variabel i taget"-princip som BRF-062:s `--expose-gc`-test, men tillämpad en nivå högre upp i stacken (processtyp, inte GC-beteende). Resultatet var entydigt: watch-instansen kraschade vid ~60 min, den icke-watch-instansen körde 79+ minuter utan avbrott under IDENTISK belastning.

**En viktig distinktion för framtida liknande utredningar: "roten är hittad och experimentellt bekräftad" är INTE detsamma som "den interna mekanismen är fullt förstådd".** BRF-064 kan med hög tillförlitlighet peka på `nest start --watch`s webpack/HMR-baserade exekveringskedja som den ansvariga skiktet (reproducerat två gånger, motbevisat en gång - se CLAUDE.md för den fulla bevistabellen) - men VARFÖR just den kedjan bryter ihop efter ~60 minuter under tung native-belastning (webpack-modulregister? HMR-bevakningens egen minnestillväxt? en tredjepartsberoendes interaktion med ts-loader/webpack i denna specifika Node/Windows-kombination?) är INTE undersökt på kodnivå i denna sprint. Den praktiska konsekvensen (en ny permanent regel: kör långa batchar icke-watch) är oberoende av om den djupare mekanismen någonsin fastställs - precis som BRF-062:s streaming-fix var en giltig, oberoende förbättring även innan den fulla orkestreringsbekräftelsen kom in. Skillnaden att komma ihåg: en "varför"-fråga som inte kan besvaras billigt behöver inte blockera en fungerande, verifierad "vad göra åt det"-regel.

**En ny, liten komponent tillkom av ett separat, men relaterat skäl: `BraveCircuitBreaker` (run-scoped, ren in-memory-räknare, se `search-discovery/brave-circuit-breaker.ts`).** Den löser ett annat problem än cachen (BRF-060): `SearchExecutionCache` cachar aldrig `FAILED`-resultat, MEDVETET, så att en verkligt transient leverantörsstörning alltid kan försöka igen. Men detta betyder att en ICKE-transient, kontonivå-störning (Brave Search API:s HTTP 402 under stora delar av BRF-064:s felsökningsperiod) annars skulle generera obegränsat många, garanterat misslyckade, kostnadsbärande försök inom SAMMA körning - cachens design är korrekt för sitt syfte, men löser inte detta andra syfte. Brytaren är medvetet run-scoped (en ny instans per `EnrichmentJobService.execute()`-anrop, aldrig persisterad) snarare än en permanent, databaspersisterad flagga - en framtida körning ska alltid få en ny chans så snart kontoproblemet är åtgärdat, utan att någon manuell återställning krävs. Detta är samma designprincip som cachens egna TTL/claim-mönster: tillståndet som skyddar mot ett upprepat misslyckande ska aldrig kunna bli en permanent, för alltid låst spärr utan en tydlig, tidsbunden eller sessionbunden livslängd.

## BRF-072A — En delad klassificeringsfunktion som EN sanning: varför en kö-räknare och en kö-lista tyst kom att uttrycka "pending" på två olika sätt

**Problemet var strukturellt, inte ett enskilt räknefel.** `WebsiteReviewService.listQueue()` uttryckte "Väntar på granskning" som ett databasfilter (`status: {in: ['PENDING']}`) FÖRE någon klassificering skedde, medan `getQueueCounts()` (byggd samtidigt, i samma sprint, av samma person) uttryckte exakt samma begrepp som en klassificeringsberäkning (`classifyCandidate()` körd över ALLA rader oavsett literal status, därefter en mängdtillhörighetskontroll). Båda uttrycken var för sig internt konsekventa och väl testade - men de var TVÅ OLIKA DEFINITIONER av samma affärsbegrepp, och ingen av dem var fel isolerat. Bara genom att jämföra deras faktiska output mot varandra (räknaren sa "16", listan visade 0 rader) blev divergensen synlig - och den jämförelsen skedde först vid DEL 26:s obligatoriska, faktiska browserverifiering, inte vid någon isolerad enhets-/integrationstest av endera funktionen för sig.

### Varför ingetdera testet ensamt kunde ha hittat bugen

`getQueueCounts()`s integrationstest skapade en kandidat, klassificerade den, och verifierade att räknaren steg med rätt antal - helt korrekt, och det gjorde den. `listQueue()`s existerande tester skapade kandidater med literal `status: 'PENDING'` och verifierade att de dök upp - också helt korrekt för de fall som testades. Ingen av testsviterna någonsin konstruerade en kandidat med literal status APPROVED/CRAWLED/CRAWL_FAILED OCH en klassificering som ändå borde räknas som "väntande" - eftersom ingen av utvecklarna (i detta fall: samma AI-agent, samma sprint) tänkte på den kombinationen som ett eget testfall förrän den faktiska produktionsdatan (16 HSB-kandidater, historiskt satta till APPROVED av ett tidigare, orelaterat flöde, men aldrig applicerade) exponerade den. Lärdomen generaliserar: två funktioner som påstås beskriva samma mängd (en räknare och en lista, en summering och en export, en badge och ett filter) måste antingen (a) dela EXAKT samma urvalslogik som en enda, testad funktion, eller (b) ha ett eget, uttryckligt test som jämför DERAS TVÅ UTDATA mot varandra - att var för sig testa att vardera är "internt korrekt" räcker inte.

### Fixen: klassificering som primärt urvalskriterium, inte ett eftersuccessivt filter ovanpå ett redan begränsat databasresultat

Den korrekta lösningen var inte att lägga till fler statusvärden i databasfiltret (vilket bara hade flyttat samma bugklass till nästa okända statuskombination), utan att inse att `classifyCandidate()` - inte den literala `status`-kolumnen - är den enda giltiga definitionen av vad som räknas som "väntande granskning". Ett nytt filter (`pendingReviewOnly`) hämtar därför medvetet ALLA statusar (fortsatt begränsat av redan existerande, ortogonala filter som kommun/confidence) och låter klassificeringen - samma funktion som räknaren redan använde - vara det enda urvalskriteriet. Databasfiltret (`status: {in: [...]}`) finns kvar som ett separat, alternativt filterläge för andra flikar (t.ex. "Avvisade", "Katalog/aggregator") där den literala statusen FAKTISKT är rätt begrepp - skillnaden är att "Väntar på granskning" aldrig var ett sådant fall, trots att det initialt såg ut som ett.

## BRF-072B — En smal, dubbelnyckel-verifierad allowlist för att undanta VERIFIERADE enskilda fall från en bred säkerhetsregel, utan att försvaga regeln själv

**Problemet:** BRF-072A lämnade 16 (senare korrigerat till 12) LEGACY_CONFLICT-kandidater olösta - samtliga på hsb.se, en domän som medvetet klassificeras som "känd katalog/aggregator" eftersom den blandar helt generella HSB-sidor med enskilda föreningars egna sidor. Den självklara, men FELAKTIGA, lösningen hade varit att ta bort hsb.se ur `isKnownDirectoryHost()`s denylist, eller att lägga till ett undantag direkt i `classifyCandidate()`. Båda hade brutit den ursprungliga säkerhetsavsikten: en helt NY, aldrig granskad hsb.se-kandidat måste fortsätta kräva mänsklig granskning, eftersom "detta är en sida på hsb.se" i sig inte säger något om huruvida sidan tillhör en specifik förening eller är generellt HSB-innehåll.

**Lösningen:** en helt SEPARAT modul (`verified-hosted-websites.ts`) som varken `isKnownDirectoryHost()` eller `classifyCandidate()` någonsin importerar eller anropar - dessa två kärnfunktioner förblir bit-för-bit identiska med sitt BRF-072A-tillstånd (bekräftat med ett regressionstest: en helt ny, ej verifierad hsb.se-kandidat klassificeras fortsatt DIRECTORY/LEGACY_CONFLICT exakt som förut). Den nya modulen är i stället en tunn, EXPLICIT lista - varje post kräver en mänsklig (eller agent-utförd, under en egen, avgränsad sprint) granskning av den faktiska sidan innan den läggs till - matchad på HOST+PATH+ORGANISATIONSNUMMER tillsammans (aldrig enbart host, aldrig enbart URL). En ny, egen reconciliation-metod (`reconcileVerifiedHostedWebsites()`) konsumerar listan och sätter samma `SAME_AS_CURRENT`-status som BRF-072A:s ordinarie same-as-current-reconciliation - inget nytt statusvärde krävdes.

**Varför detta generaliserar:** mönstret - en bred, konservativ denylist/klassificeringsregel som ska förbli oförändrad, kombinerat med en smal, dubbelnyckel-verifierad allowlist för enskilda, faktiskt granskade undantag - är återanvändbart varje gång ett liknande behov uppstår för en annan delad plattform (Riksbyggen, SBC, Bostadsrätterna, se DEL 11:s read-only-inventering i BRF-072B:s sprintrapport). Den avgörande arkitekturella regeln: en allowlist som undantar från en säkerhetsregel FÅR ALDRIG implementeras som en ändring av själva säkerhetsregeln (t.ex. en bredare hostname-matchning) - det gör undantaget osynligt/omöjligt att granska i efterhand och riskerar att tyst vidga sig. En separat, egen, med tydlig proveniens per post (vem/när/varför verifierad) är alltid rätt form för detta, oavsett hur liten populationen är idag.

## BRF-099A — Identitets-NIVÅ och identitets-METOD är två skilda dimensioner: varför ett enda HIGH-tal döljer den avgörande implementationskostnaden

BRF-098 införde `IdentityConfidenceAudit` (HIGH/MEDIUM/LOW/CONFLICT) för mäklarkälleaudit. Måttet är korrekt men mäter bara HUR SÄKER en identifiering är - aldrig HUR den blev säker. BRF-099A visade att den andra frågan är den som faktiskt avgör om en connector går att bygga.

Två av pilotens fynd illustrerar skillnaden. På Bjurfors AKTIVA annonser finns ett strukturerat föreningsfält ("Namn: BRF Masthugget", "Namn: HSB Brf Blåsippan") - identiteten är då fastställd av EN hämtning av EN sida, utan någon extern uppslagning alls. På Bjurfors SÅLDA annonser är samma fält borta; identiteten för t.ex. Bergskroken 8 kunde endast fastställas genom att slå upp adressen hos Booli, som oberoende attesterar att adressen tillhör BRF Bomullsbalen. Båda fallen är legitimt `IDENTITY_HIGH`. Men det första kostar 1 anrop och noll beroenden, det andra kostar 2 anrop och inför ett permanent beroende till en tredjepartskälla vars enda funktion är adress→förening-mappning.

Ett enda aggregerat "8 fynd med HIGH-identitet" hade dolt detta helt. Därför modellerar `broker-telecom-audit-logic.ts` metoden som en EGEN, parallell dimension (`IdentityMethod`: `NAME_ON_LISTING_PAGE` / `ADDRESS_VIA_EXTERNAL_INDEX` / `AREA_ONLY` / `NONE`) som alltid returneras tillsammans med nivån, och rapporteras separat i `identity-results.json`. Utfallet 6 respektive 2 är den siffra ett byggbeslut faktiskt behöver.

Samma resonemang motiverar varför enbart kommunmatchning aldrig får ge mer än LOW: när en sökning redan är kommunavgränsad ligger varje träff per definition i rätt kommun, så signalen bär noll information. Piloten bekräftade det konkret - namnbaserade sökningar gav genomgående objekt i rätt stadsdel men fel förening ("Brf Skokloster Sjutton" gav Brf Skokloster 5; "Brf Göteborgshus 34" gav Göteborgshus 21; "Brf Kroken" i Göteborg gav Brf Kroken 4 i Stockholm). Hade sökmotorns egen textsammanfattning fått räknas som evidens hade samtliga blivit falska positiva. Att identiteten uteslutande fastställs på den FAKTISKT HÄMTADE sidan är därför inte en försiktighetsåtgärd utan den enda anledningen till att sprinten kunde rapportera noll identitetsnedgraderingar och noll falska positiva.

### Skillnaden mellan extraktionsprecision och källtillförlitlighet

`computePrecision()` skiljer medvetet på fyndnivå och fältnivå, och räknar bort `UNVERIFIABLE` helt ur nämnaren. Piloten gav 100 % identitets-, teknik- och hastighetsprecision och NOLL `WRONG_*`-utfall, men bara 72,2 % på fyndnivå. Hela avdraget kommer från att KÄLLTEXTEN motsäger sig själv: en sida angav tre olika bredbandsleverantörer (Telenor, Bredbandsbolaget och ComHem-nät) samtidigt som den både sa att bredband ingår i ett obligatoriskt tillägg och att det "tecknas och betalas separat"; en annan angav både 140 kr/mån och 240 kr/mån för samma tjänstepaket. Extraktionen var korrekt i båda fallen - underlaget var det inte.

Detta är varför `detectCopyForwardRisk()` skiljer `INTERNALLY_CONTRADICTORY` från `POSSIBLE_COPY_FORWARD`. Det förra är starkare: texten kan inte vara korrekt i sin helhet oavsett förklaring, och fyndet får därför aldrig bli evidens hur perfekt identiteten än är. Det senare är en misstanke som kräver en faktisk signal (identisk text över olika år) och aldrig får sättas spekulativt. En connectorrekommendation som bara tittat på extraktionsprecision hade landat på "bygg" - vilket hade varit fel beslut.

## BRF-100 — Deep Check: varför en orkestrerare behöver en EGEN run-modell, och varför "vi anropar bara läsande metoder" inte är ett bevis för att inget skrivs

Deep Check kör tolv steg för EN förening genom att anropa tjänster som redan finns. Två arkitekturbeslut i den konstruktionen är värda att bevara.

### Steg-major kontra BRF-major är inte samma körningsmodell

`BrfEnrichmentRun` (BRF-059/060) såg vid första anblicken återanvändbar ut: den har status, steg, stegräknare, steghistorik, heartbeat och orphan recovery. Den är dock STEG-MAJOR över MÅNGA BRF — den kör ett steg för hela urvalet innan nästa steg börjar — medan Deep Check är BRF-MAJOR över ETT objekt och kör samtliga steg för en förening i följd. Att pressa in det senare i den förras `brfIds`-array och stegenum hade gjort båda modellernas semantik otydlig.

Det som avgjorde var dock inte semantiken utan ett konkret driftsförhållande: `EnrichmentJobService.onModuleInit()` gör en GLOBAL `updateMany()` över alla PENDING/RUNNING-rader i sin tabell som orphan recovery. Delade de två körningstyperna tabell skulle varje processomstart låta den ena tjänsten markera den andras pågående körningar som FAILED. Två oberoende körningsmotorer som delar en run-tabell måste alltså antingen dela reap-logiken också, eller ha varsin tabell. Det senare är enklare och därför valt.

**Generell regel:** innan en befintlig run-modell återanvänds, kontrollera inte bara om FÄLTEN passar utan också vilken tjänst som äger radernas LIVSCYKEL. En global `updateMany()` i någons `onModuleInit()` gör tabellen exklusiv i praktiken, oavsett vad schemat tillåter.

### En läsande orkestrering kan ändå skriva — mät det, anta det inte

Deep Check är designad som DISCOVER → COMPARE → PRESENT och anropar bara metoder som ur anroparens perspektiv "hämtar" något. Ändå skrev den första fungerande versionen en `Source`- och en `SourceReference`-rad vid varje körning.

Orsaken var att `ScbDiscrepancyService.checkOrganisation()` per anrop lagrar proveniens för det externa uppslag den gör (BRF-023C2) — fullständigt korrekt för dess eget syfte, och osynligt från anropsstället. Konsekvensen var att en funktion vars hela poäng är att kunna köras om, obegränsat och spårlöst, i stället ackumulerade en permanent rad per körning.

Fixen var inte att sluta använda tjänsten utan att först läsa dess redan lagrade resultat (`getLatestCheck()`) och bara slå upp på nytt när det är genuint inaktuellt. Den lösningen bevarar både funktionen och idempotensen.

**Generell regel:** när en READ-ONLY-funktion byggs ovanpå befintliga tjänster räcker det inte att resonera om att anropen "bara läser". Skrivfriheten måste MÄTAS — kör funktionen två gånger och jämför en radräkning före och efter. En tjänst som loggar proveniens, cache-poster, kontrollhistorik eller användningsstatistik för sina egna externa anrop skriver per definition vid varje anrop, och det syns inte i dess metodnamn.

## BRF-101 — Varför pipelinens gruppering bor i backend, och varför en händelselogg måste vara strukturerad

Deep Checks demo-vy visar nio pipeline-noder för tolv tekniska steg. Två designval bakom den vyn är värda att bevara.

### Grupperingen är backend-ägd, inte en frontend-detalj

Frestelsen är att låta frontend bestämma vilka steg som hör ihop visuellt — det är trots allt en presentationsfråga. Men så fort grupperingen bor i UI:t kan den glida isär från körningen: ett nytt steg läggs till i orkestreringen, ingen uppdaterar tabellen i frontend, och en nod visar tyst fel status utan att något test fångar det.

Därför exponeras `PIPELINE_NODES` via `GET /deep-check/steps`, och ett test verifierar att mappningen täcker samtliga tolv steg exakt en gång. En nod som samlar flera steg får den strängaste statusen bland dem — med RUNNING som enda undantag, eftersom en nod vars ena delsteg fortfarande arbetar rimligen är igång. Ordningen (RUNNING → FAILED → PARTIAL → SKIPPED → PENDING → SUCCESS) är vald så att **ett misslyckat delsteg aldrig kan gömmas bakom ett lyckat**.

### En händelselogg får inte vara fri text

`stepHistory` (BRF-100) beskriver stegens SLUTSTATUS. Aktivitetsloggen behöver något annat: förloppet inuti och mellan stegen. Frestelsen är att låta backend formulera färdiga meningar och låta frontend skriva ut dem.

Händelserna bär i stället struktur — `type`, `step`, `source`, `status`, `metadata` — och `message` finns bara som kort fallback. Det ger tre saker som fri text inte kan: UI:t kan gruppera och filtrera på typ (`STEP_STARTED` döljs som egen rad men driver nodens RUNNING-status), texten kan ändras eller översättas utan att backend rörs, och `metadata` kan renderas som separata etiketter i arbetsytan i stället för att gömmas inne i en mening.

Varje händelse bär sin EGEN tidsstämpel från när den faktiskt inträffade — aldrig en tid som sätts när loggen läses. Sorteringen är stabil inom samma millisekund, annars kunde ett `STEP_FINISHED` hamna före sitt eget `STEP_STARTED` för ett snabbt cachat steg.

### Lärdomen från de 29 fabricerade fynden

Sprintens allvarligaste bugg låg inte i visualiseringen utan i vad den visualiserade: dokumentsteget klassade föreningens hela befintliga kandidatlista som nya fynd vid varje körning, eftersom det jämförde mot ett fält som alltid var `null`. Vyn gjorde exakt sitt jobb — den visade troget vad backend rapporterade.

**Generell regel:** en vy som utger sig för att visa "vad som är nytt" är bara så sann som sin jämförelsebas. Verifiera alltid en förändringsdetektering genom att köra samma sak TVÅ gånger utan yttre förändring och kräva noll nya fynd — ett enda pass kan inte skilja "nytt" från "allt vi redan visste".


## BRF-102 — Kommunbaserad mäklardiscovery: index en gång, återanvänt av många

Fram till BRF-102 fanns mäklardiscovery bara som pilotlogik. BRF-099B hade mätt
att en kommunbaserad ansats är 5,4 gånger effektivare än en sökning per
förening, men slutsatsen låg kvar i ett audit-skript.

**Den bärande arkitekturen är riktningen på frågan.** Systemet frågar aldrig
"vad finns om den här föreningen?" utan "vad finns i den här kommunen?".
Skillnaden är inte bara antal anrop utan vad resultatet KAN återanvändas till:
ett kommunindex tjänar varje Deep Check i kommunen under sin livstid, medan en
per-förening-sökning per definition bara kan besvara sin egen fråga. Mölndals
509 annonser indexerades på två externa anrop.

Flödet i en Deep Check blir därför: identifiera kommun → hämta eller återanvänd
kommunindex → matcha indexet mot DENNA förening → hämta bara de annonser som
kan höra till den. En riktad kontroll av Brf Kerstins Gård kostade tre anrop.

### URL-upplösning utan gissningar

Samtliga URL:er kommer från Bjurfors egen sitemap, som deras robots.txt
uttryckligen pekar ut. Annons-URL:er har den deterministiska formen
`/sv/tillsalu/{region}/{kommun}/{område}/{adress}/`, och det är DJUPET - inte
ordvalen - som avgör om posten är ett kommunindex, ett områdesindex eller en
annons.

Detta stänger permanent den väg som gav 404 i BRF-099B (en gissad
områdesslug). En kommun vars slug inte faktiskt förekommer i sitemapen
klassificeras som UNAVAILABLE i stället för att prövas mot nätverket. Principen
generaliserar: när en extern part publicerar sin egen URL-katalog är den alltid
att föredra framför ett mönster vi själva härlett, hur regelbundet mönstret än
ser ut.

### Två cacher med olika nyckel - varför en ny tabell behövdes

`SearchExecutionCache` (BRF-060) cachar en SÖKNING för en FÖRENING; dess
fingerprint är `provider:brfId:intent:query` och kräver alltså ett `brfId`.
Ett kommunindex har ingen förening. `ExternalSourceCandidate` är likaså
brf-scopad. Ingen befintlig modell kan uttrycka "det här är vad mäklaren
publicerade i den här kommunen vid den här tidpunkten", och indexet måste
dessutom överleva en processomstart och delas mellan Deep Checks.

`BrokerMunicipalityInventory` är därför en egen tabell, men strikt
DISCOVERY-CACHE: ingenting där beskriver en förenings egenskaper. Fynden landar
som förut i `ExternalSourceCandidate` med `kind=BROKER_SITE`, idempotent på
`(brfId, url)` - ingen parallell kandidatmodell infördes.

Färskheten är sex timmar, vald ur data och inte ur magkänsla: Partilles
annonser har `lastmod` på fyra skilda datum inom en vecka, så ett dygn gammalt
index kan sakna en annons som lades ut samma morgon. Sex timmar gör samtidigt
att tio kontroller i samma kommun under en förmiddag betalar indexeringen en
gång.

### Motsägelse kräver två oberoende källor

BRF-099B:s Parkvägen-fynd - en annons som anger ett föreningsnamn men ligger på
en annan gata - är nu en produktionsregel. Den första implementationen var dock
för trubbig: den jämförde annonsadressen med registrets korrespondensadress och
flaggade varje avvikelse. Live-körningen mot Partille visade varför det inte
räcker. Fyra av sex "konflikter" var samma gata med ett annat portnummer
(Helgas väg 15 mot 17), vilket är helt normalt - en förening äger flera portar.
En femte jämfördes mot HSB:s kontorsadress, alltså en förvaltaradress som ser ut
precis som en fastighetsadress (samma fälla som BRF-055B beskriver).

Regeln kräver därför nu TVÅ oberoende källor som pekar ut samma gata:
registrets adress OCH föreningens eget namn. En förening som heter
"Göteborgsvägen 43" och är registrerad på Göteborgsvägen 43 hör bevisligen till
den gatan, och en annons på Parkvägen kan då inte vara dess objekt. I alla andra
fall hävdas ingen motsägelse; utfallet blir MEDIUM, som ändå aldrig kan bli
SAFE_TELECOM. Säkerheten är oförändrad medan risken att felaktigt påstå
"adressen matchar inte" försvinner - det är rätt avvägning när båda utfallen
blockerar lika hårt men bara det ena gör ett påstående om verkligheten.

Adresstödet ligger på GATUNIVÅ av samma skäl, med en nödvändig spärr: när
föreningens namn innehåller ett husnummer måste det stämma. Sävedalen har både
"Göteborgsvägen 43" och "Göteborgsvägen 45" som skilda föreningar på samma gata.

### Registret i kod, valen i databasen

Mäklarkällornas katalog (`broker-source-registry.ts`) ligger i KOD, inte i
databasen. Implementationsstatus är en egenskap hos koden: finns ingen
connector, finns ingen förmåga. Ligger den uppgiften i en databasrad kan de två
glida isär, och gränssnittet skulle kunna påstå att något fungerar när det inte
gör det.

Databasen (`BrokerSourceSetting`) lagrar bara administratörens val, och
registret vinner alltid vid upplösningen. Ett "påslaget" värde som skrivs direkt
i databasen för en obyggd källa får därför ingen effekt - verifierat med ett
test som medvetet planterar ett sådant motsägelsefullt tillstånd.

Deep Check har med avsikt INGEN egen mäklarswitch; två sanningar om samma sak
är alltid en för mycket.

## BRF-108 — Budgeten som kostnadstak, inte som frågekvot

Dokumentdiscoveryn fördelade tidigare sin sökbudget efter principen "först till
kvarn": varje mål fick hela den kvarvarande budgeten. BRF-107 mätte följden
konkret — 2025 fick ett försök hos alla 20 föreningar, 2023 och 2022 hos ingen.
Prioritetsordningen var rätt, men prioritet betydde i praktiken "får förbruka
allt".

Ersättningen är ett tvåpass i `document-year-coverage.ts`: ett täckningspass
där varje saknat år får exakt en fråga, följt av ett djuppass som fördelar
resten varv för varv i samma prioritetsordning. Varje mål körs sedan EN gång
med sin totala budget — att köra samma mål flera gånger skulle bara upprepa
samma sökfråga, eftersom frågelistan byggs om från början vid varje anrop.

Det avgörande fyndet kom först i pilotkörningen. Planeraren är ren och känner
inte till `SearchExecutionCache`, så den drog budget även för frågor som
besvarades ur cachen — frågor som varken kostar pengar eller externa anrop.
Resultatet var att 2022 aldrig nåddes trots att bara ett av tre planerade anrop
var verkligt. Pipelinen kör därför planen adaptivt: den räknar faktiskt
förbrukade anrop, och när tidigare mål visat sig cachade går den vidare till de
mål planeraren hade lagt i `unreachedTargets`. Kostnadstaket är oförändrat; det
som frigörs är budget som aldrig kostade något.

Den generella principen: **en budget som ska begränsa kostnad måste räkna
kostnadsbärande händelser, inte planerade avsikter.** En ren planerare kan inte
veta vilka frågor som kommer besvaras gratis — den bristen måste tas igen av
anropsstället, som är det enda som vet vad som faktiskt hände.

### Domänfiltret sitter efter sökningen, inte i den

`document-source-domain-policy.ts` klassificerar en träff före hämtning, men
sökanropet som producerade träfflistan är redan förbrukat när policyn körs.
Filtret kan därför **aldrig spara ett sökanrop** — bara de efterföljande
resurshämtningarna via `verifyDocumentResource()`/`PdfIdentityInspector`. Det
är en viktig distinktion när besparingen redovisas: BRF-108 eliminerade 26
hämtningar mot rena katalogdomäner, medan sökkostnaden sjönk av en annan orsak
(early-stop per år i stället för per dokumenttyp).

Ordningen i klassificeraren är avsiktlig och skyddar mot för bred filtrering:
en direkt dokumentresurs vinner alltid, även på en katalogdomän, och
förvaltar-, mäklar- och föreningsdomäner prövas före katalogregeln. Endast
`LOW_VALUE_DIRECTORY` avvisas — policyn gör pipelinen snålare, aldrig snävare.

## BRF-109 — En central källstrategi för årsredovisningar

Före denna sprint bestämde varje steg i Deep Check sin egen ordning. Ett
webbplatssteg letade efter adressen, ett mäklarsteg efter annonser, och
dokumentsteget gick rakt på bred websökning. Ingen av dem visste vad de andra
hade hittat, vilket betydde att budget kunde läggas på ett år som redan var
löst — och att den dyraste källan användes först.

`annual-report-source-strategy.ts` innehåller nu ordningen EN gång:

```
EXISTING → BOLAGSVERKET → WEBSITE → BROKER → MANAGER → SVENSKBRF → BRAVE
```

Modulen är **ren**: den gör inga anrop och känner inga konnektorer. Den svarar
bara på "vilken källa står näst på tur för vilket år, och är vi klara med det
året?". Orkestreringen ligger kvar i `DeepCheckService`, som rapporterar
tillbaka varje utfall. Det är den uppdelningen som gör att strategin kan
beskriva källor som ännu inte är byggda utan att låtsas att de fungerar.

### Ett tillstånd per år, inte per dokumenttyp

Varje aktivt räkenskapsår har ett eget tillstånd. Ett verifierat dokument för
2024 kan aldrig markera 2025 som klart, och det år som styr är alltid årtalet
i **dokumentet** — aldrig året som söktes. En sökning efter 2025 som råkar
hitta 2024 löser 2024. Ett dokument utanför det aktiva fönstret registreras
som historiskt enligt BRF-097, men utvidgar aldrig fönstret.

### Statusar bär information, "Klar" gör det inte

Varje källa rapporterar ett strukturerat utfall per år: `ALREADY_PRESENT`,
`REUSED`, `NOT_FOUND`, `FOUND`, `NOT_CONFIGURED`, `NOT_IMPLEMENTED`,
`NOT_APPLICABLE`, `SKIPPED_SATISFIED`, `BLOCKED`, `BUDGET_EXHAUSTED`, `ERROR`.
`ZERO_REQUEST_STATUSES` säger vilka av dem som aldrig får kosta ett anrop, och
`findRequestAccountingViolations()` gör den regeln kontrollerbar i stället för
att bara vara dokumenterad — ett `NOT_IMPLEMENTED` som ändå bokfört ett anrop
betyder att något gjorde ett anrop det inte fick göra.

### Det aktiva fönstret ankras i konfiguration, inte i väggklockan

Deep Check härledde tidigare sina fyra år ur `new Date().getFullYear()` direkt
i stegkoden. Det var fel på två sätt: kalenderåret säger ingenting om vilket
räkenskapsår som faktiskt är avslutat och inlämnat, och regeln gick förbi den
administratörsstyrda inställningen. `active-report-years.ts` ankrar i stället
i `DocumentDiscoverySettings.primaryYear`, med det senast *avslutade*
kalenderåret som dokumenterad fallback. Fönstret är tre år och rullar när
ankaret flyttas — utan kodändring.

### Bolagsverket: kapabilitet är inte samma sak som kontrakt

Bolagsverket ligger först i den externa kedjan därför att en digitalt inlämnad
årsredovisning där vore både billigare och starkare än varje websökning. Den
officiella produktbeskrivningen för API-produkten vi redan prenumererar på
("Värdefulla datamängder" v1) bekräftar att den innehåller både en
dokumentlistning per organisation (operationen `Dokumentlista`) och
dokumenthämtning per dokument-id. Det **motsäger** antagandet i den äldre
stubben, som utgick från att någon dokumentfunktion inte fanns för oss alls.

Vad som saknas är kontraktet, inte funktionen: den exakta sökvägen ligger i
Bolagsverkets WSO2-devportal bakom inloggning, och bolagsverket.se svarar med
CAPTCHA på automatiserad hämtning. Dessutom är det obekräftat om
bostadsrättsföreningar omfattas. Källan rapporterar därför `NOT_CONFIGURED`
med en explicit lista över vad som återstår — ingen gissad endpoint, ingen
scraping, ingen fejkad SUCCESS.

### Varje riktad källa har en egen tidsgräns

Pilotkörningen fastnade konkret i en webbplatscrawl som aldrig återvände och
blockerade hela kontrollen. Det bekräftade den redan etablerade regeln
(BRF-053/060/072) ännu en gång: en orkestrering som anropar en I/O-beroende
tjänst måste ha en egen tidsgräns per anrop, oavsett hur välbyggd den
underliggande klienten är. Varje källa i kedjan körs nu under
`withTimeout()`, och en källa som inte svarar blir ett ärligt `ERROR` för sina
år — aldrig ett tyst `NOT_FOUND` — varpå kedjan fortsätter till nästa källa.

## BRF-110 — Bolagsverkets dokumentoperationer: kontrakt utan gissning

### Hur kontraktet erhölls

BRF-109 stannade vid att bolagsverket.se svarar med CAPTCHA på automatiserad
hämtning och att devportalen är JS-driven. Det som inte prövats var att WSO2
API Manager — plattformen bakom `portal.api.bolagsverket.se` — publicerar ett
eget, dokumenterat REST-API för devportalen, och att det för PUBLICERADE API:er
svarar anonymt. Två anrop räckte:

```
GET /api/am/devportal/v3/apis                       -> 7 API:er, bl.a.
      VärdefullaDatamängder v1  id ff8f9a91-1fdd-4705-8836-c1906581162f
      Dokument v1               id d88314fc-83e3-476b-9cd7-6e568518b84f
GET /api/am/devportal/v3/apis/ff8f9a91-.../swagger  -> OpenAPI 3.0.3
```

Ingen inloggning, ingen CAPTCHA, ingen gissad datasökväg. Råfilen är sparad
som `backend/src/bolagsverket/contracts/vardefulla-datamangder-v1.openapi.json`
och ett kontraktstest läser den — tolkningen kan inte driva ifrån källan utan
att ett test faller.

### Kontraktet

Produkten vi redan prenumererar på (`vardefulla-datamangder:read`) har fyra
operationer; två av dem är dokumentoperationer:

| Operation | Begäran | Svar |
|---|---|---|
| `POST /dokumentlista` | `{ identitetsbeteckning: string }` | `{ dokument: [{ dokumentId, filformat, rapporteringsperiodTom (date), registreringstidpunkt (date) }] }` |
| `GET /dokument/{dokumentId}` | path-parameter | `application/zip` (binär); fel som `application/json` `ApiError` |

Bas-URL i specen är exakt vår produktions-URL. Operationens summary lyder
"Retrieve a list of available annual reports" — listan ÄR per definition
årsredovisningar, därför finns inget `dokumenttyp`-fält. Det som inte heller
finns: titel, periodens start, mimeType, språk, status, en inlämningstidpunkt
skild från registreringstidpunkten. Revisionsberättelsens relation till filen
går inte att avgöra från metadata — bara från zip-innehållet.

### Räkenskapsår från strukturerad metadata

`rapporteringsperiodTom` är periodens sista dag. Räkenskapsåret är årtalet i
det datumet — den etablerade konventionen även för brutna räkenskapsår
(2024-07-01–2025-06-30 kallas "2025"). Det uppfyller BRF-109:s permanenta
regel att året aldrig härleds ur filnamn, sökår, nedladdningsår eller
inlämningsår: `registreringstidpunkt` (typiskt året efter) bärs separat som
`registrationYear` och blandas aldrig ihop med `fiscalYear`.

### Multi-year i ett anrop

Ett `POST /dokumentlista` returnerar samtliga tillgängliga dokument för
organisationen. Källkedjan gör därför EN listning per förening och fyller
alla aktiva år den täcker; kostnaden bokförs en gång (BRF-109-regeln om att
en operation som täcker flera mål kostar ett anrop). År utanför det aktiva
fönstret registreras som historiska enligt BRF-097.

### Adaptern och dess gränser

`BolagsverketDocumentSourceService` (`bolagsverket/documents/`) bygger på den
befintliga klienten — samma auth, rate limiter, timeout och retry. Två
tillägg gjordes i klienten: `getBinary()` (delar all statushantering med
JSON-vägen via `requestRaw()`) och en explicit `AUTH_FAILED`-mappning för
401/403, så att nekad behörighet är ett eget utfall (`UNAUTHORIZED`) och inte
ett generiskt serverfel. Dokument-id används enbart som ett path-segment efter
en konservativ teckenkontroll — aldrig en fri URL.

Hämtningen verifierar zip-signatur, storleksgränser och PDF-signatur i
uppackat innehåll (`bolagsverket-zip.ts`, en minimal central-directory-läsare
enligt PKWARE APPNOTE — inget nytt beroende). Metadata litas aldrig på ensamt.

Funktionen ligger bakom `BOLAGSVERKET_DOCUMENT_DISCOVERY_ENABLED` (globalt
OFF). En scoped probe kan slå på den lokalt via override; det ändrar aldrig
flaggan.

## BRF-112 — Webbplatscrawl som prioriterad navigation, inte som DOM-ordning

### Problemet baslinjen visade

`BrfWebsiteProvider` har sedan BRF-004 en budget på sex sidor per förening
(startsidan plus fem uppföljda interna länkar). Baslinjemätningen i BRF-112
visade att budgeten *användes* men sällan *nådde fram*: kön var FIFO i
DOM-ordning, och en typisk BRF-meny börjar med "Om föreningen", "Styrelse",
"För medlemmar" — alla nyckelordsträffar — så de fem platserna var fyllda
innan "Årsredovisningar" längst ned i menyn ens köades. Flera föreningar
förbrukade sex–sju requests utan att hitta en enda PDF.

### Tre ändringar, oförändrad budget

1. **Prioriterad kö.** `classifyFollowPriority()` delar interna länkar i
   HIGH (uttryckliga årsredovisnings-/arkivsignaler), MEDIUM (dokument,
   ekonomi, medlemssidor), LOW (allmän föreningsinformation) och NONE.
   Kön får hålla upp till 60 kända länkar; nästa sida att besöka väljs efter
   prioritet, vid lika prioritet efter upptäcktsordning. Sidbudgeten är
   fortfarande sex. `FOLLOW_KEYWORDS`/`matchesFollowKeyword()` finns kvar
   som superset eftersom `website-deep-rescore.ts` beror på dem.

2. **Early-stop per aktivt år.** Anroparen kan skicka `activeFiscalYears`
   (från den centrala year-policyn, aldrig hårdkodat). När varje aktivt år
   har minst en årsredovisningskandidat avslutas crawlen — typiskt efter
   startsida + arkivsida. Detta är kandidatnivå; verifieringen sker i samma
   pipeline som förut (`PdfIdentityInspector` → `computeIdentityConfidence`).

3. **Sidtelemetri.** `WebsiteCrawlTelemetry` beskriver vilka sidor som
   besöktes, med vilken prioritet, vad varje sida gav (årsredovisningslänkar
   och årtal), vilka som var arkivsidor respektive multi-year-arkiv, och om
   early-stop utlöstes. Deep Check visar detta i aktivitetsloggen.

Ingen ny crawler, ingen gissad sökväg, ingen förändring av robots-, SSRF-,
redirect- eller innehållskontroller. `DiscoverOptions` är ett valfritt andra
argument till `DiscoveryProvider.discover()` — alla andra providers ignorerar
det.

### Exakt anropsräkning via AsyncLocalStorage

BRF-109 bokförde en hel webbplatscrawl som "1 anrop" eftersom ingenting
räknade vad `SafeHttpClient` faktiskt sände. `request-accounting.ts` löser
det utan att röra en enda signatur: ett `AsyncLocalStorage`-scope runt
orkestreringen, och `SafeHttpClient.fetch()` räknar `attempted` omedelbart
före varje `performRequest` (så ett timeout efter påbörjad förfrågan räknas),
`completed` efter svar och `redirects` per följt hopp. Cache-träffar, dedup
och avvisning före hämtning passerar aldrig `fetch()` och kostar därför per
konstruktion noll. Parallella scopes stör inte varandra. Deep Checks
WEBSITE-källa bokför nu den verkliga summan.

### Mätningen är dry-run per design

`website-discovery-measurement.ts` kör exakt produktionens komponenter men
utan Prisma: ingen `DocumentCandidate`, ingen `DiscoveryRun`, inget
`Document`. "Verifierad årsredovisning" definieras identiskt med källkedjans
krav (ANNUAL_REPORT, HIGH/VERY_HIGH efter PDF-inspektion, år inom fönstret),
och räkenskapsåret tas ur PDF-textens period/rubrik före filnamnets år.
Samma frysta population kördes före och efter; pilot-CLI:t följer
BRF-084A (bara `main()`, ingen export).

## BRF-113 — Dokumentinkorgen: referens ≠ dokument, upptäckt ≠ hämtning, preview ≠ commit

### Varför `DocumentCandidate` och inte en ny "Inbox"-modell

En inkorgsrad betyder "portalen har observerat en möjlig eller verifierad
årsredovisningsreferens som ännu inte är permanent importerad". Det är exakt
vad `DocumentCandidate` redan är: BRF, dokument-URL, källsida
(`sourcePageUrl`), discovery-metod, föreslagen typ/år, identitetsevidens,
granskningsfält och `importedDocumentId`. En parallell modell hade gett två
livscykler för samma sak. BRF-113 utökade i stället kandidaten additivt:

| Fält | Betydelse |
|---|---|
| `fetchStatus` | UNKNOWN / ALLOWED / BLOCKED_BY_ROBOTS / LINK_UNAVAILABLE / FETCH_FAILED — **skild från om referensen hittades** |
| `fetchStatusCheckedAt`, `lastSeenAt` | `discoveredAt` är första observationen och skrivs aldrig över längre; `lastSeenAt` uppdateras |
| `provider` | stabil kod (BJURFORS, HSB …), skild från `sourceDomain` |
| `fiscalYearBasis` | LINK_OR_FILENAME / LISTING / PDF_TEXT — årets evidensgrad |
| `reviewOutcome`, `reviewNote` | varför en rad avvisades; raden raderas aldrig |
| `DiscoveryMethod.BROKER` | mäklarannons; annonssidan är discovery-proveniens, dokumentet är källan |

`Document` betyder fortsatt ett faktiskt permanent dokument. En referens får
finnas utan lokal PDF, `DocumentText`, OCR eller `ExtractedFinding`.

### Källslag härleds, döps inte om

`classifyDocumentSource()` avgör vad källan *är* ur discovery-metod + värdnamn:
WEBSITE, MANAGER_HOSTED (hsb.se/riksbyggen.se/sbc/bostadsratterna.se även när
crawlen gick via `Brf.website`), BROKER, SVENSKBRF, SEARCH. Ingen källa flyttas
för att förbättra en siffra. I den första mätningen visade sig 76 av 312
"webbplats"-uppgifter i själva verket vara förvaltarhostade.

### Gruppering i läsvägen, proveniens rad för rad

Samma årsredovisning kan observeras från webbplatsen, två mäklare och
SvenskBRF. Inkorgen visar EN granskningsuppgift per BRF + dokumenttyp + år
(`taskKey`) med N observationer under sig. Grupperingen sker i läsvägen —
inga rader slås ihop, ingen proveniens kastas. `ALREADY_EXISTS` härleds ur
ett befintligt `Document` för samma BRF/år; uppgiftens tillstånd och ordning
(`deriveTaskState`/`compareTasks`) följer den centrala year-policyn, aldrig
ett hårdkodat år.

### Tre handlingar, tre anrop

1. **Öppna original** — en vanlig `<a target="_blank" rel="noopener noreferrer">`
   i användarens webbläsare, renderad ENBART när backend klassat URL:en som
   navigerbar (`isBrowsableUrl`, http/https). Det finns ingen endpoint som tar
   en URL och hämtar den; en robots-blockerad länk följs aldrig server-side.
2. **Importera PDF** — `POST /document-inbox/:id/preview` tar en LOKAL FIL
   (multipart). Servern kör samma verifiering som `PdfIdentityInspector` fast
   utan nätverk: MIME + magic bytes + storlek + tolkbarhet, org.nr/namn
   (`buildPdfTextEvidence` → `computeIdentityConfidence`; motstridigt org.nr =
   CONFLICT), dokumenttyp (stadgar/budget/protokoll blockeras), räkenskapsår
   ur period/rubrik i texten (innehållet vinner över inkorgens gissning),
   BRF-097-ålder, dubblett per `brfId+fileHash`. Inget `Document` skapas.
3. **Godkänn import** — `POST /document-inbox/:id/commit { previewId }`.
   Previewen ligger i ett server-side lager (`PreviewStore`, TTL 15 min,
   förbrukas exakt en gång) med brfId/typ/år/hash/buffert låsta. Klienten kan
   inte byta något av dem. Först här går filen genom den kanoniska
   `createDocumentFromBuffer()` — med `deferTextExtraction: true`, så att
   dokumentet lämnas i `UPLOADED` och ingen extraktion/OCR startar automatiskt
   (sprintgräns §17). Proveniens: `Source(type=WEBSITE, url=dokument-URL,
   discoveryPageUrl=källsida, description=källslag · provider · metod)`.

Felsemantik (BRF-104-lärdomen): den kanoniska pipelinen sparar filen före
DB-raden — ett DB-fel kan lämna en oreferad fil, aldrig en rad utan fil.
Kandidatuppdateringen (`IMPORTED`) sker efter dokumentet; misslyckas den syns
dokumentet ändå korrekt som `ALREADY_EXISTS` per BRF+år, och
`brfId+fileHash`-unikheten omöjliggör dubbelimport.

### Referenser persisteras tidigt

Mäklarannonser är tidskänsliga. `BjurforsMunicipalityDiscoveryService` skriver
nu annonsens dokumentlänkar som `DocumentCandidate(BROKER)` direkt när
identiteten är HIGH (eller MEDIUM för Deep Checks målförening), med
`fetchStatus` från annonsens robots-bedömning. Tidigare levde dessa fynd bara i
körningens händelselogg. BRF-112:s webbplatscrawl skriver på samma sätt
`BLOCKED_BY_ROBOTS`/`ALLOWED`/`FETCH_FAILED` per kandidat ur
PDF-inspektionens utfall — en robots-blockerad PDF är en FUNNEN referens.

### Testfixturer och `Source`

`Source` har ingen BRF-FK och överlever cascaden när ett test raderar sin
fixtur-BRF; det var BRF-112:s +171. `testing/test-source-cleanup.ts` samlar
Source-id:n via riktiga ägarskapsrelationer (Document-proveniens,
Source-ursprungsdokument, SourceReference → BoardMember/BrfContact/
ExtractedFinding/BrfFieldEvidence/BolagsverketOrganisation/
ExternalSourceFinding/Brf/BrfCandidate) INNAN BRF:en raderas och tar bort
exakt dem EFTER — aldrig ett "ser föräldralös ut"-villkor.


## BRF-113A — Preview-audit, kandidatlås och server-hämtning som alternativ inmatningsväg

`DocumentImportAttempt` är den persistenta spegeln av ett i övrigt flyktigt
arbetsmoment. `PreviewStore` behåller bufferten (TTL 15 min, processminne)
men varje post bär `attemptId`, och lagret rapporterar TTL-utgång tillbaka
till auditen; en minutvis svep gör samma sak databasbaserat så att en
omstart aldrig lämnar READY-rader kvar. Kedjan preview → commit är därmed
diagnostiserbar utan att bufferten någonsin persisteras.

Verifieringen är EN funktion (`verifyAndPreview`) med två inmatningsvägar:
manuell fil (`uploadPreview`) och server-hämtning (`fetchPreview`). Den
senare är medvetet ingen genväg — den lägger till en hård grind
(`canServerFetch`: persisterad ALLOWED + http/https), en ny robots-kontroll
vid hämtningen, `SafeHttpClient` och PDF-magic FÖRE samma verifiering.
Ingen URL kommer från klienten; kandidatraden är den enda källan.

Stoppreglerna är asymmetriska med avsikt: fel BRF och fel år blockerar, ett
saknat textlager varnar bara (EXPECTED_FALLBACK). Ett år som inte går att
läsa är okunskap; ett år som läses och avviker är ett bevis på att raden är
fel — och då är rätt åtgärd att gå till rätt rad, inte att omtolka denna.


## BRF-113B — En kanonisk importväg; åtgärd ur persisterad status; webbläsarens gräns

Efter BRF-113B finns exakt en mänsklig gransknings- och importväg för
dokument: `DocumentInboxService` bakom `/documents/inbox`. Legacy-vyn
`/documents/candidates` är en omdirigering och legacy-endpointsen
`approve`/`batch-import` svarar 410. `approveAndImport()` lever kvar som
maskinell väg (enrichment-pipelinen) - medvetet skild från det mänskliga
flödet, med samma robots-policy som förut men utan preview/audit, eftersom
den aldrig var tänkt som en användarhandling.

Åtgärden i UI är en ren funktion av uppgiftens tillstånd och kandidatens
persisterade `fetchStatus`. Det är därför `check-fetch-status` finns: en
robots-only-kontroll som gör statusen känd INNAN någon knapp erbjuds, så att
`ROBOTS_DISALLOWED` aldrig blir ett fel efter "Godkänn". Server-hämtning
(`fetchPreview`) kräver fortfarande persisterad ALLOWED och kontrollerar
robots på nytt vid själva hämtningen.

PDF-förhandsvisning före commit återanvänder det som redan finns: den lokala
filen som `blob:`-URL, eller preview-bufferten via en endpoint som bara
serverar giltiga, ej förbrukade previews. Ingen ny hämtning, ingen lagring.

**Capability audit — browser-assisted import (§8/§9, beslut: B).** Målet var att
PDF-bytes från ett original som användaren öppnat i SIN webbläsare skulle nå
portalen utan lokal mellanlagring, utan server-hämtning och utan tillägg.
Bedömning per mekanism (Chrome/Edge 120+, Firefox 120+; portalen körs på
`localhost:3100`, dvs. secure context):

| Mekanism | Ger PDF-bytes från ett original öppnat på annan origin? | Chrome/Edge | Firefox | Kräver |
|---|---|---|---|---|
| `fetch()` från vår sida mot källans URL | **Nej** – blockeras av CORS (källorna sätter inte `Access-Control-Allow-Origin`), och vore dessutom en hämtning på källans robots-blockerade sökväg initierad av vår kod | – | – | – |
| Läsa ett annat fönsters/annan fliks PDF-innehåll (`window.open`, `postMessage`) | **Nej** – cross-origin-isolering; PDF-visaren exponerar inga bytes | – | – | – |
| Service worker som fångar navigationen | **Nej** – en SW kan bara fånga requests inom sin egen origin/scope | – | – | – |
| Dra PDF från den öppna PDF-fliken till vår sida | **Nej** – Chrome/Firefox ger `text/uri-list` (länken), inte filen | – | – | – |
| Web Share / Share Target (PWA) | **Nej på desktop** – desktop-Chrome delar sidans URL, inte filen; kräver installerad PWA + HTTPS; på Android/iOS kan en PDF delas som fil men det är inte målmiljön | delvis (mobil) | nej | PWA + HTTPS |
| Browser extension / native messaging | Ja, men **utesluts** av sprintens villkor (separat installation) och vore i praktiken en robots-bypass i portalens tjänst | – | – | – |
| Headless/proxy "på användarens uppdrag" | **Förbjudet** (robots-bypass) | – | – | – |
| **Drag-and-drop av nedladdad fil** (Chromes nedladdningsbubbla/-lista, Utforskaren, Finder) | Ja – `DataTransfer.files` ger `File` | ja (drag ut ur nedladdningsbubblan fungerar) | ja (från OS-filhanterare) | ingen |
| **Klistra in fil** (`paste` med `clipboardData.files`) | Ja – filen måste vara kopierad i OS | ja | ja | ingen |
| **File System Access API** `showOpenFilePicker({startIn:'downloads'})` | Ja – öppnar filväljaren direkt i Hämtade filer, ett klick | ja (secure context: localhost/HTTPS) | nej (fallback till `<input type=file>`) | localhost/HTTPS |
| `<input type=file>` | Ja – standardväg | ja | ja | ingen |

**Slutsats:** ingen standardbaserad mekanism ger åtkomst till bytes från en PDF som
enbart är öppnad på en annan origin. Webbläsarens sandlåda kräver att filen
först passerar användarens filsystem (nedladdning) – vilket är korrekt design
och samma gräns som skyddar användaren mot att godtyckliga sidor läser vad hon
har öppet. **Ingen "fake direct import" byggdes.** I stället förbättrades den
manuella vägen så långt webbläsaren tillåter: kontexten ligger kvar när
originalet öppnas, filen kan dras/klistras in direkt på uppgiften, och i
Chrome/Edge öppnas filväljaren direkt i Hämtade filer. Tre steg (öppna →
spara → släpp) i stället för fem, och aldrig utanför robots-gränsen.


## BRF-114 — Styrelse ur årsredovisning: observation → granskning → server-låst apply

Tre lager, medvetet åtskilda (samma trelagersprincip som BRF-082):
(1) `board-observation-extractor.ts` är en ren funktion som bygger på den
befintliga regelmotorn och lägger till rubriklistor, exkluderingar med
orsak, confidence och ordagrann evidens; (2) `BoardObservationService.
runForDocument()` verifierar evidensen mot `DocumentText` och persisterar
`ExtractedFinding` (aldrig BoardMember); (3) `getReviewForBrf()` väljer
källdokument via `board-year-policy.ts` (primaryYear → primaryYear-1,
CONFLICT vid olika styrelser samma år) och jämför via `board-comparison.ts`;
`apply()` omräknar granskningen vid skrivtillfället och accepterar bara det
policyvalda dokumentets egna observationer.

Varför inte återanvända `BoardExtractionService.runForDocument()`: den
skriver BoardMember(UNVERIFIED) direkt ur texten - fel lager för ett
mänskligt granskningsflöde. Den lever kvar som maskinell väg (arbetskön)
men HTTP-endpointen `board-extraction/run` pekar nu på observationsvägen,
så UI:t har en enda väg (BRF-113B-principen).

Confidence är en egenskap av MÖNSTRET och av dokumentet självt (namnet
återkommer på signatursidan), aldrig av en modell: explicita mönster HIGH,
rubriklistor MEDIUM (tvåordsdelning är strukturellt tvetydig), bump vid
återkomst, LOW för granskningskrav, CONFLICT vid motstridiga roller.


## BRF-113B (datacompletion sync) — Datakomplettering som härledd vy, en regel per steg

`brf-completeness.ts` är fortsatt den rena statusmotorn, men STYRELSE-
regeln är nu en projektion av samma semantik som `board-year-policy.ts`
och `BoardObservationService.getReviewForBrf()`: dokumentrader värderas
efter årspolicyn, aktuella rader efter verifiering, väntande observationer
som granskningsbehov. Policyn kommer alltid från `resolveCompletenessPolicy()`
(central `primaryYear`), och `buildCompletenessFilters(policy)` uttrycker
samma regler som Prisma-where för `/brfs` och Dashboard — konsistensen
bevisas av `brf-completeness-board.integration.spec.ts`, som kör varje fixtur
genom BÅDE motorn och filtren.

Frontend: en detaljsektion som skriver produktdata (styrelsekortet) rapporterar
`onChanged` uppåt; BRF-sidan hämtar om sin sammanfattning och monterar om
beroende listor. Sammanfattningen äger ingen egen sanning.

## BRF-114 (härdning) — granskningsversion, OCR_REQUIRED, årsjämförelse, meningskontext

**Granskningsversion som ren funktion.** `computeReviewVersion()` hashar brfId, documentId, `Document.fileHash`, `BOARD_EXTRACTOR_VERSION` och de sorterade finding-id:n som granskningen visade. Servern räknar om den vid apply och jämför; klienten kan inte välja något annat än exakt det den såg. Granskningsstatus ingår medvetet inte (idempotens ≠ stale). Alternativet — en persisterad "review"-rad — valdes bort: den skulle bli ännu en modell att hålla i synk med observationerna, medan hashen per konstruktion alltid speglar dem.

**Tillstånd i granskningen:** NO_DOCUMENT → OCR_REQUIRED / NEEDS_TEXT_EXTRACTION → NEEDS_EXTRACTION → PENDING_REVIEW → APPLIED (eller CONFLICT). OCR_REQUIRED härleds ur `Document.status` när policyvalet saknar text; UI länkar till dokumentsidan (befintligt OCR-flöde) och startar aldrig OCR själv.

**Årsjämförelse.** `previousYearComparison()` hämtar närmast föregående års godkända dokumentrader (`appliedAt` satt, `reportingYear < fiscalYear`) och kör samma `compareBoardObservations()` som jämförelsen mot aktuella rader. Resultatet är en vy — inga rader ändras, och "NO_LONGER_OBSERVED" är ett jämförelseutfall, inget avgångsbesked.

**Meningskontext på sidan.** Motorns evidens är ofta ett fragment. `sentencePrefixOnPage()` lokaliserar evidensen i den normaliserade sidtexten och tar texten från föregående meningsslut fram till namnet; innehåller den en exkluderingskontext utan styrelseord blir personen exkluderad med härledd orsak. `isPlausiblePersonName()` (stopword på första ordet, kapitalisering på övriga, namnpartiklar tillåtna) filtrerar tabellhuvud och fragment i alla tre vägarna (motor, rubriklista, exkluderingskörning).

**Arbetskön.** `runExtractBoard()` anropar `BoardObservationService.runForDocument()`; adaptern rapporterar observationer/nya rader/exkluderade och att granskning krävs. `BoardExtractionService` kvarstår som kod utan anropare i kön.

## BRF-115 — Mäklarfynd på BRF-sidan: en connector till, en persistens för alla

**Två mäklare, ett kontrakt.** `LundinMunicipalityDiscoveryService.discover()` returnerar samma `MunicipalityDiscoveryResult` som Bjurfors, så `DeepCheckService.stepBroker()` itererar en lista av connectors från `BrokerSourceSettingsService.list()` i stället för att känna till en mäklare. Bjurfors förblir sektionens primära fält (UI-kontraktet oförändrat); övriga hamnar i `additionalBrokers`. Ett fel hos en mäklare stoppar aldrig de andra.

**Delad klassificering och persistens.** `classifyBrokerDocument()` (typ, år, BRF-097-ålder, robots) och `persistBrokerDocumentReferences()` (upsert brfId+url, identitetsgrind HIGH eller målskopad MEDIUM, `lastSeenAt`) brutna ut ur Bjurfors. Bjurfors delegerar; Lundin anropar direkt. Regeln "referensen är värdefull även när PDF:en är blockerad" bor därmed på ETT ställe.

**Lundin-specifikt som följer av källan.** Sitemapen har bara områdessidor → inventariet byggs av områdessidans annonslänkar (adress-slug, inget föreningsnamn). Identiteten avgörs på annonssidan, där namnet står i tre former; `matchWithNameVariants()` prövar alla och `normalizeBrfName()` ignorerar "nr". Inventariet berikas med `statedBrfName`/`matchedBrfId` efter analys så att en senare målskopad körning väljer rätt annons först.

**BRF-sidan återanvänder inkorgen.** `BrfDocumentFindingsCard` hämtar `GET /document-inbox?brfId=&onlyNotImported=false` (samma uppgifter/observationer/derived state) och monterar `ObservationActions` - komponenten flyttades oförändrad från Dokumentfynd till `components/InboxObservationActions.tsx`. Ingen ny endpoint, ingen ny skrivväg.

## BRF-115A — Inventering är kontext, fynd är matchning

`scopeBrokerResultToTarget(analyzed, targetBrfId, knownBrokerUrls)` är den enda platsen som avgör vad som är ett fynd för mål-BRF:en i mäklarsteget. Den är ren och testad med ett fast fixtur (A→BRF A 3 dokument, B→BRF B 5, C→BRF C 2). Deep Check-sektionen bär två lager: `analyzed`/`summary`/`inventorySummary` (discovery-kontext, statistik) och `targetMatches`/`documents`/`targetSummary` (produktresultat). Connectors emitterar DOCUMENT_FOUND bara för matchade annonser, så händelseloggen speglar samma gräns. Panelen renderar fynd ur `targetMatches` och lägger den analyserade listan bakom en expander. Ingen ny persistent modell - separationen är en view-model-fråga.

## UX/IA-principer (BRF-116)

Portalen har två arbetsytetyper: **enförenings-ytan** (`/brf/[id]`: Datakomplettering → Nästa steg → sektioner med egen CTA; BRF-115:s Externa dokumentfynd och BRF-114:s styrelsegranskning bor här) och **flerförenings-ytorna** (Arbetskö, Dokumentfynd, granskningsvyer; varje rad länkar till BRF-sidan). Dokument är arkivet. Navigationen (`components/nav-config.ts`) är grupperad efter vad användaren gör: START / BRF / ARBETE / DATA / SYSTEM; routes är oförändrade sedan tidigare sprintar.

Statusspråk och terminologi definieras i `docs/UX_AUDIT.md` §5–6 och implementeras uteslutande via etikettkartorna i `frontend/src/lib/api.ts`. Teknisk diagnostik (kommuninventarier, id:n, enum-koder) är opt-in bakom "Teknisk information"/"Visa diagnostik" (Deep Check-resultat, aktivitetslogg, mäklarpanel). Kvarvarande målbilder (BRF-sidans sektionering, Deep Check-sammanfattning, en webbplatskö, responsiv meny) är dokumenterade i auditens §3–4 och §12 och genomförs som egna sprintar - inte som sidoeffekter av funktionsarbete.

## BRF-116B — BRF-detaljsidan som arbetsyta

Sidan (`frontend/src/app/brf/[id]/page.tsx`) består av fyra lager: **header** (identitet/status/primär handling), **toppgrid** (`BrfBuildingImageCard`, `BrfMapCard`, kompakt `CompletenessCard`), **`BrfSectionNav`** (ankare, sticky) och **innehåll** i två nivåer - översiktskort (`BrfOverviewCards`: härledda ur redan hämtad data) och sektioner (`CollapsibleSection` för sekundära; befintliga kort för Dokument, Styrelse, Kontakt, Källor, Nyckeltal). Datakällorna hämtas en gång på sidnivå (BRF, dokument, inkorg, senaste kontroll, avtal, discovery) och delas nedåt; styrelsegranskningen lyfts upp via `onReview` från kortet som ändå laddar den. Bild-/kartkomponenterna är kontrakt för framtida källor (proveniensfält finns), inte integrationer. Ingen business-logik bor i sidan: completeness kommer från backend, import från BRF-113A, styrelse från BRF-114, fynd från BRF-115/115A.

## BRF-116C — Deep Check som härledd kontrollrapport

**Problem.** Deep Check-sidan var en trogen men rå spegling av körningen: enum-koder i stegrad och källkedja, "Vad är nytt: 6 nya uppgifter" utan länkar, kommuninventeringens statistik i blickfånget, och "Öppna föreningens detaljsida" ~4 000 px ned. Användaren kunde inte se vad som faktiskt hittades för föreningen eller vad som skulle göras härnäst.

**Beslut: en ren härledningsmodul, tre kanoniska källor, ingen ny status.** `frontend/src/lib/deep-check-summary.ts` är en modul utan runtime-imports (testbar med Node:s testkörare) som tar (a) körningen (status, target-scopade `FINDING`-händelser, `summary`, `stepHistory`, `errors`), (b) BRF:ens Datakomplettering (`completeness` från `GET /brfs/:id`, BRF-113B) och (c) dokumentinkorgens uppgifter (`GET /document-inbox?brfId=`, BRF-113) och ger en `DeepCheckSummary`: rubrik/ton, fakta, HITTAT / KRÄVER ÅTGÄRD / SAKNAS och `nextStep`. Ansvarsfördelningen är strikt: **körningen** äger "vad hittades i denna körning" (dedupat per typ · år · källa), **Datakompletteringen** äger "vad finns redan / saknas / kräver granskning" och **vilket steg** som är nästa (`recommendedAction`), **inkorgen** äger hämtningsstatus och därmed verbet ("Ladda upp" vs "Granska") samt den riktiga åtgärdsknappen (`ObservationActions`, samma komponent som BRF-sidan och Dokumentfynd). Sidan innehåller därför ingen logik som kan divergera från BRF-sidan (BRF-072A-principen om delad urvalslogik, här tillämpad på presentation).

**Avstämning mellan källorna.** Ett dokument som både hittades i körningen och finns i inkorgen ska bli EN rad: importerat → "redan importerad" (EXISTING, och Datakompletteringens "Årsredovisning ÅÅÅÅ importerad" undertrycks); äldre år när primäråret är importerat → HISTORICAL; öppen uppgift → körningens fynd i HITTAT + inkorgens åtgärd i KRÄVER ÅTGÄRD (två olika frågor: vad hittades, vad ska göras). Datakompletteringens ARSREDOVISNING-steg dubbleras aldrig när en inkorgsuppgift redan bär åtgärden.

**Källstatus ur händelser OCH fel.** `deriveSourceStatuses()` läser händelseströmmen (request/result/reused/unavailable/not-used/finding) och dessutom `run.errors` för mönstret "Dokumentkälla X:" - i den verkliga PARTIAL-körningen (SvenskBRF-timeout) fanns felet bara där, ingen egen händelse. Register som jämförs (Bolagsverket, SCB) blir "Kontrollerad"; källor som söker blir "Fynd"/"Inga fynd".

**Progressiv exponering.** `DeepCheckDiagnostics` samlar allt tekniskt (körnings-id, rå status, utförda vs reserverade anrop per kategori, mäklarinventering, stegtabell med koder, råa varningar/fel, händelsetyper, råa händelser) bakom en `aria-expanded`-knapp, hopfälld som standard; `describeEvent()` ger varje loggrad en `technical`-sträng bakom "Visa teknisk information". Loggen fälls ihop av sig själv vid avslut (användarens val gäller tills körläget ändras - härlett tillstånd, ingen setState i en effekt).

**Testinfrastruktur.** Frontend saknade testkörare. Vitest 5 kräver `@types/node` ≥ 22 (projektet pinnar ^20), så `npm test` använder `node --test` med nativ TypeScript-strippning (Node 24) och `allowImportingTsExtensions` i `tsconfig.json`. Det binder regeln att ny, testbar frontend-logik läggs i rena moduler utan React/Next-imports.

## BRF-116F — Street View som webbläsarhämtad, adressgrindad extern bild

**Val A (webbläsaren anropar Google), inte B (backend-resolver).** Street View Static API är byggt för direkta webbläsaranrop med en referrer-begränsad nyckel. En backend-proxy av själva bilden hade inneburit att portalen hämtar, och därmed potentiellt cachar/lagrar, Googles innehåll (förbjudet) och tagit över attributionsansvaret; en backend-resolver för metadata hade krävt en andra, IP-begränsad nyckel utan att minska exponeringen av bildnyckeln, som ändå måste ligga i `<img src>`. Därför: `readStreetViewConfig()` läser `NEXT_PUBLIC_*` (inlinade vid build) i den enda importören `BrfBuildingImageCard`; backend har ingen kod, ingen nyckel och inga endpoints för Street View.

**Två grindar före nätverket.** (1) Flagga + nyckel; (2) `resolveStreetViewAddress()` som klassificerar den kanoniska postadressens VÄRDE (Bolagsverket-snapshot före lokalt fält). Bara PHYSICAL_ADDRESS släpps vidare; box/c/o/förvaltarkoder/ofullständig/utan husnummer stoppas med en läsbar orsak. Inventeringen över 2 152 föreningar (1 527 fysiska, 461 box, 142 c/o, 11 förvaltarkod, 11 okända) visade att regeln måste tolerera svansar ("LGH 1001", "BV", "Gavel/kv") men avvisa femsiffriga "husnummer" (förvaltarkoder) - därav `STREET_HEAD_PATTERN` med `(?!\d)`.

**Metadata först, bild på pano_id.** Ett metadata-anrop (`radius=50`, `source=outdoor`) avgör om panorama finns; bilden byggs sedan på `pano_id`, inte på adressen, så att kort och lightbox garanterat visar samma panorama och delar en URL (webbläsarcache → ett bildanrop).

**EEA-separation utan omuppslag.** Sidan byter layout via `onStreetViewActiveChange`, men bildkortet ligger på samma plats i React-trädet i båda lägena (fliklisten är alltid renderad, bara `hidden`), annars hade layoutbytet remountat kortet och gjort om metadata-anropet. Kartan renderas först när fliken väljs.

**Testbarhet.** All logik är en ren modul med injicerad `fetchJson`; komponenten renderar bara. Ett filsystemsbaserat test låser att ingen listvy importerar modulen och att modulen inte innehåller org.nr, BRF-id eller adresser. Browserverifiering sker mot en lokal mock (`NEXT_PUBLIC_GOOGLE_STREETVIEW_BASE_URL`, default Google) - en testseam, aldrig satt i riktiga miljöer.

## BRF-117A — Fysisk adress som separat, härledd identitet med provenance

**Semantisk separation.** Portalen har bara haft administrativa adresser (`Brf.correspondence*`, Bolagsverket-snapshot). BRF-117A inför ett separat begrepp - PHYSICAL PROPERTY ADDRESS - utan att röra de befintliga fälten. `PhysicalPropertyResolver` (`backend/src/physical-address/physical-address-resolver.ts`) är en ren funktion: (kandidatinputs med källa och källpekare) + (Lantmäteriet-port) → `PhysicalAddressResolution` med status, provenance, konflikter, noter och listor för kandidater/byggnader/fastigheter. Ingen persistens i piloten; endpointen `GET /brfs/:id/physical-address` beräknar vid varje anrop.

**Värdesform ≠ källverifiering.** `address-shape.ts` klassificerar bara HUR ett värde ser ut. Ordningen box → förvaltarkod → c/o → gatuhuvud (`\p{L}+ \d{1,4}(?!\d)[A-Za-z]?`) → komplett postnummer/ort avgör PHYSICAL_ADDRESS; allt annat är aldrig kandidat. Inventeringen över 2 152 föreningar: 1 527 PHYSICAL, 546 BOX, 56 CARE_OF, 12 MANAGER, 11 UNKNOWN - och 701 föreningar där Excel-adressen och Bolagsverkets postadress genuint skiljer sig, vilket i sig bevisar att ingen av dem kan antas vara fastigheten.

**Porten mot Lantmäteriet.** `LantmaterietAddressLookup` har två implementationer: Noop (bunden i dag) och `BelagenhetsadressLantmaterietLookup` (över BRF-103A:s klient, exakt ett `GET /referens/fritext` per kandidat, alla fel → `UNAVAILABLE` utan kast, secrets redigerade). Bindningen styrs av `LANTMATERIET_PHYSICAL_ADDRESS_LOOKUP_ENABLED`. VERIFIED kräver exakt husnummer + suffix i Lantmäteriets etikett; övriga träffar ger CONFLICT, aldrig ett tyst val.

**Varför inte synka snapshot → Brf.** Dalen nr 26 visade lokal tom gata men snapshot "Växthusgatan 20 B". Det är BRF-106:s DISCOVERED ≠ APPLIED: Deep Check upptäcker, människan applicerar fältvis. Resolvern läser båda och redovisar dem som två kandidater med varsin provenance i stället för att välja.

**Åtkomstutredningens metod.** Tre publika, officiella källor räckte för att verifiera endpoints utan gissning: Lantmäteriets namnrymdskatalog med JSON-scheman (Belägenhetsadress 4.2.2, Byggnad 3.0.3; ingen `fastighetsindelning`-namnrymd finns), WSO2-devportalens publika `/api/am/devportal/v3/apis` + `/swagger` (OGC-Features-kontraktet med `ogc-features:fastighetsindelning.read`), och OGC API Features egna landing/conformance/collections/schema (publika utan token: storageCrs EPSG:3006, CRS84, fält `objektidentitet`/`registerenhetsreferens`/`trakt`/`block`/`enhet`/`etikett`/`geometri`). WSO2:s felmeddelanden skiljer sedan scope-brist från prenumerationsbrist per produkt.

**Multi-building-krav.** Modellen får aldrig låsa BRF = en byggnad. Resultatet bär listor redan nu; BRF-117B:s föreslagna `BrfPhysicalAddress` är 1..N per BRF med `lantmaterietObjektidentitet`, `registerenhetObjektidentitet`, koordinat + CRS (original EPSG:3006 lagras med provenance; WGS84 härleds, aldrig tvärtom).

## BRF-117D — Permanent persistens med centralt degraderingsskydd, single-flight, och en READ/VERIFY-uppdelning

**Från beräknad till lagrad identitet.** BRF-117A/B/C:s `PhysicalIdentity` beräknades om från grunden vid VARJE `GET`. BRF-117D lägger en persistenslager UNDER samma resultat-typ: `BrfPhysicalAddress` (1:1 mot `Brf`) → `BrfProperty` (1..N) → `BrfBuilding` (1..N), samtliga `onDelete: Cascade`. Den rena resolver-kedjan (BRF-117A/B, `physical-address-resolver.ts`/`physical-identity-resolver.ts`) är OFÖRÄNDRAD - persistensen är ett separat lager OVANPÅ, inte en ombyggnad av den.

**Tre strikt åtskilda lager.** (1) En REN beslutsfunktion (`physical-identity-persistence.ts`, `decidePhysicalIdentityPersistence()`) - inga Prisma-/Nest-beroenden, avgör ENDAST vad som FÅR skrivas givet (befintlig rad, nytt resultat, ev. tekniskt fel). (2) En orkestrerande TJÄNST (`PhysicalIdentityPersistenceService`) - kör den rena funktionen, skriver i en `$transaction`, är den ENDA skrivvägen i hela `physical-address/`-katalogen (strukturellt testat: inget skrivverb får förekomma i någon annan fil i katalogen). (3) En tunn CONTROLLER - `GET .../physical-identity` (ren DB-läsning, 0 externa anrop, garanterat) och `POST .../physical-identity/verify` (explicit, degraderingsskyddad omkontroll) är två SEPARATA endpoints, aldrig en enda som "läser eller verifierar beroende på ålder".

**Degraderingsskydd som en policy-tabell, inte ad hoc-villkor.** Regeln (redan förutspådd i BRF-117C) är: en lagrad VERIFIED-rad kan ALDRIG automatiskt försämras. Konkret: `existing.status !== 'VERIFIED'` → ingen skyddad baslinje, en ny upplösning (oavsett utfall) skriver rakt av. `existing.status === 'VERIFIED'` → `fresh.status !== 'VERIFIED'` bokförs BARA i `lastCheckOutcome`/`lastCheckError`, aldrig i `status`; `fresh.status === 'VERIFIED'` men en ANNAN adress (jämfört via Lantmäteriet-objektid, med en textbaserad fallback om id saknas) ger `lastCheckOutcome=CONFLICT` + en note, aldrig en skrivning; endast en bekräftande omkontroll av SAMMA adress uppdaterar `lastVerifiedAt`. Ett tekniskt fel (kastat undantag/timeout) har INGET giltigt `PhysicalIdentityStatus`-utfall och lämnar därför `lastCheckOutcome` OFÖRÄNDRAT (`null` i beslutet betyder "rör inte", inte "sätt till null").

**Single-flight ≠ cache.** `PhysicalAddressService.resolve()` håller en in-memory `Map<brfId, Promise>` över PÅGÅENDE upplösningar. En andra, samtidig förfrågan för samma `brfId` återanvänder samma `Promise`; posten tas alltid bort ur kartan när upplösningen är klar (lyckad eller inte), så en HELT NY förfrågan efter att den förra avslutats startar alltid en riktig, ny upplösning. Detta är den konkreta lösningen på BRF-117C:s observerade dubbla, samtidiga Lantmäteriet-sökning per sidladdning - och den enda platsen fixen behövdes, eftersom både det direkta `/physical-address`-anropet och `PhysicalIdentityService`s interna anrop går genom SAMMA `resolve()`.

**Identifierarmismatch mellan Lantmäteriet-produkter (den konkreta bugg pilotomkörningen hittade).** Byggnad Direkts `referens/beror` returnerar byggnader kopplade till REGISTERENHETENS objektidentitet; Fastighetsindelning Direkts `registerenhetsomradesytor`-feature har sin EGEN, separata `objektidentitet`. En första implementation som matchade byggnad→fastighet på exakt id gav 0 träffar för samtliga verkliga VERIFIED-fall. Löst i persistenstjänsten (inte i den rena resolvern): matcha exakt där möjligt, annars (bekräftat: alltid exakt en fastighet i observerad data) koppla alla byggnader till den enda fastigheten; vid flera fastigheter utan matchning - lämna byggnaderna omatchade med en note, aldrig en gissning.

## BRF-120B — En fastighet har 1..N belägenhetsadresser, inte en inbäddad adress

**Varför BRF-117D:s modell var för smal.** BRF-117D:s `BrfPhysicalAddress` bar EN inbäddad adress (fem fält: `street`/`postalCode`/`city`/`latitude`/`longitude`/`lantmaterietObjectId`), 1:1 mot `Brf`. Resolverkedjan sökte EN administrativ ingångsadress, matchade den mot Lantmäteriets fritextsökning (som per design bara returnerar den sökta adressen), och tog dess `registerenhetsreferens` vidare till Fastighetsindelning/Byggnad - men anropade aldrig Belägenhetsadress Direkts egen `GET /registerenhet/{id}`, som listar SAMTLIGA adresser för samma registerenhet. En fastighet som Dalen nr 26 (Växthusgatan 20 A + 20 B, samma registerenhet, samma byggnad) kunde därför bara någonsin visa den EN adress som råkade vara ingångspunkten - inte en bugg i matchningen, utan en endpoint som aldrig efterfrågades (medvetet oimplementerad sedan BRF-103A).

**Ny endpoint, samma klient.** `BelagenhetsadressClient.getByRegisterenhet()` lades till i den REDAN existerande klienten (samma auth/http/felhantering som `getById()`, ingen parallell klient) - `GET /registerenhet/{id}?srid=3006&includeData=total`, samma svarsform (`BelagenhetsadressFullResponse`) som redan användes.

**Dedup på objektidentitet, aldrig på text.** `physical-identity-resolver.ts`s nya, rena `buildAddressList()` deduplicerar STRIKT på Lantmäteriets egen `objektidentitet` - "Växthusgatan 20B" (Lantmäteriets registerenhet-svar) och "Växthusgatan 20 B, 431 60 Mölndal" (BRF-117A:s fritext-formaterade `display`) är SAMMA adress om de delar objektidentitet, oavsett textformat; en textbaserad jämförelse hade varit både onödig och en potentiell felkälla (samma princip som redan etablerad för registerenhet- kontra fastighets-objektidentitet i BRF-117D - två Lantmäteriet-identifierare får aldrig antas vara samma sak, eller olika saker, utan att verifieras). `primaryAddress` väljs deterministiskt: regel 1 (den redan verifierade ingångsadressen, om den finns i registerenhet-svaret), regel 2 (fallback: alfabetisk sortering) - ALDRIG en `.find()`/`[0]`-gissning. Saknar registerenhet-svaret av någon anledning den kända ingångsadressen läggs den ändå till explicit, flaggad primär - en redan känd, verifierad adress får ALDRIG tystas bort av ett ofullständigt efterföljande svar (samma "en tillfällig extern störning får aldrig försämra en känd VERIFIED-identitet"-princip som BRF-117D:s degraderingsskydd, nu även tillämpad på adresslistans FULLSTÄNDIGHET, inte bara dess status).

**Ny, normaliserad tabell - inte en JSON-lista.** `BrfPropertyAddress` (1..N per `BrfProperty`, `onDelete: Cascade`, unik på `[propertyId, lantmaterietObjectId]`, `isPrimary`-flagga) - en riktig relation med FK/unik-constraint, konsekvent med projektets §11-princip om riktiga relationer för faktabärande data snarare än en JSON-blob. BRF-117D:s fem gamla, inbäddade adressfält på `BrfPhysicalAddress` är medvetet KVAR i schemat (märkta ÖVERGÅNGSFÄLT) men skrivs inte längre - en tvåfas migration (additiv tabell, sedan en idempotent, `WHERE NOT EXISTS`-skyddad databackfyllning av samtliga dåvarande VERIFIED-rader) undvek en samtidig skriv-/läs-brytning. En tredje, framtida migration som droppar kolumnerna är MEDVETET uppskjuten till efter en tids stabil drift.

**Adress↔byggnad: ingen relation gissas fram.** Lantmäteriets data uttrycker INGEN koppling mellan en specifik belägenhetsadress och en specifik byggnad på samma fastighet - bara att båda hör till samma registerenhet. `PhysicalIdentityProperty.addresses` bär därför HELA fastighetens adresslista, oavsett hur många byggnader fastigheten har; en 29-BRF-mätning bekräftade tre olika, verkliga mönster (flera adresser delar en byggnad, flera adresser sprids över flera byggnader utan känd fördelning, en adress täcker flera byggnader) - ingen av dem modelleras som en adress-till-byggnad-FK, eftersom källan inte ger underlag för det.

**Kontraktsutökning, inte ombyggnad.** `PhysicalIdentity.primaryAddress` kvarstår OFÖRÄNDRAT (Street View-adaptern och varje annan konsument som bara vill ha EN adress/position berörs inte) - `addresses[]` (toppnivå och per `PhysicalIdentityProperty`) och `isPrimary` är rena tillägg. Samma mönster som BRF-117D:s egen kontraktsutökningsprincip: en befintlig konsument som inte känner till ett nytt fält ska aldrig gå sönder.

## BRF-125 — En andra ingång till fysisk identitet: registerenhet i stället för adress

**Delad kärna, två publika ingångar.** `PhysicalIdentityPersistenceService` hade tidigare EN skrivväg (`verifyAndPersist()`, alltid adress-först). BRF-125 lägger till `verifyAndPersistFromRegisterenhet(brfId, registerenhetId, designation)` - startad direkt från en REDAN KÄND registerenhet (en fastighetsbeteckning-träff i Fastighetsindelning Direkt), utan någon Belägenhetsadress-sökning alls. Båda metoderna delar en extraherad, privat `applyResolved()`-kärna (property-collision-guard + `decidePhysicalIdentityPersistence()` + den transaktionella skrivningen) - degraderingsskyddet är därmed IDENTISKT oavsett vilken väg som producerade `fresh`. Samma mönster upprepas ett steg längre ner: `LantmaterietPropertyChainLookup.resolveChain()` (adress-först) och den nya `resolveChainFromRegisterenhet()` delar en privat `resolveChainCore()` - endast steget "hämta registerenhet FRÅN en adress" hoppas över i den nya vägen, resten av kedjan (Fastighetsindelning/Byggnad/registerenhetens adresser) är exakt samma kod.

**En registerenhet-först-identitet kan aldrig "falla tillbaka" på en adress.** Adressvägens `buildPhysicalIdentity()` har alltid en redan verifierad ingångsadress att falla tillbaka på om resten av kedjan misslyckas (VERIFIED kvarstår, bara utan fastighet/byggnad). Den nya, parallella `buildPhysicalIdentityFromRegisterenhet()` har INGEN sådan fallback - om Fastighetsindelning inte returnerar minst en fastighetsyta för registerenheten blir resultatet `UNRESOLVED`, aldrig ett påtvingat VERIFIED. När flera belägenhetsadresser finns men ingen redan känd ingångsadress att förankra mot väljs den alfabetiskt först sorterade som primär - en deterministisk, redan etablerad tie-break-regel (samma som BRF-120B:s sekundäradress-sortering), inte en gissning om vilken adress som är "rätt".

**Ny append-only provenance-modell, medvetet separat från `notes`.** Tidigare kunde en fastighetsbeteckningskandidats spårbarhet bara bäras som fri text i `BrfPhysicalAddress.notes` (BRF-123:s `DOCUMENT_EVIDENCE`-mekanism). `PropertyDesignationLookup` är en egen, strukturerad, sökbar tabell - EN rad per klassificeringsförsök (oavsett utfall: EXACT_MATCH/NO_MATCH/AMBIGUOUS/MUNICIPALITY_MISMATCH/PARSE_FAILED/SOURCE_INVALID/ALREADY_VERIFIED/CONFLICT/ERROR), skild från själva identitetsskrivningen. En skarp population skriver ALLTID en sådan rad, ÄVEN när klassificeringen stannar vid CONFLICT/NO_MATCH och `BrfPhysicalAddress` aldrig rörs - provenance-loggen och den faktiska identitetstabellen är alltså två avsiktligt frikopplade skrivningar (inte samma transaktion), vilket är säkert eftersom provenance-raden är rent tilläggande revisionsdata, aldrig en källa till sanning för identitetsstatus.

**Varför den nya DB-vändande koden INTE ligger i `physical-address/` eller `lantmateriet/`.** Två redan existerande, oberoende strukturella tester lade nya, ofrånkomliga begränsningar på var Prisma-medveten kod för denna kapacitet fick placeras: (1) `physical-address.service.spec.ts` har ett icke-rekursivt test som kräver att VARJE fil direkt i `physical-address/`, utom den uttryckligen undantagna `physical-identity-persistence.service.ts`, är skrivfri; (2) `lantmateriet-capability-probe.spec.ts` (BRF-103A) har ett REKURSIVT test som kräver att INGEN fil under HELA `lantmateriet/`-trädet någonsin importerar Prisma. Lösningen: en ny undermapp `physical-address/designation-recovery/` (utanför båda testens räckvidd, eftersom det förra är icke-rekursivt och det senare är scopat till en annan katalog) för `DesignationRecoveryService`/`-Module`/`-Cli`, medan den HELT rena klassificeringslogiken (`designation-recovery.ts`, noll Prisma-import) fick ligga kvar i `lantmateriet/fastighetsindelning/` eftersom den aldrig bryter det andra testet. Ett konkret exempel på hur redan existerande, oberoende strukturella tester i praktiken formar var ny kod FÅR läggas - inte bara vad den får göra.

**Deduplicering per BRF är en förutsättning för säkerheten, inte en optimering.** `DesignationRecoveryService.loadCandidates()` grupperar `ExtractedFinding`-fynd per `brfId` och väljer EXAKT en kandidat (majoritetens normaliserade beteckningstext, senaste vid oavgjort) per förening INNAN klassificeringen ens börjar. Utan detta hade en förening nämnd i flera årsredovisningar (bekräftat vanligt: 417 fynd bland bara 176 unika föreningar) kunnat ge FLERA klassificeringsförsök för SAMMA BRF inom EN körning - och eftersom `existingStatus` läses EN gång i förväg (inte omvärderas mellan varje kandidat inom samma körning) hade en andra, senare kandidat för samma BRF inte känt till att den FÖRSTA redan hunnit skriva en VERIFIED-identitet, vilket (BRF-117D:s "ersätts alltid helt"-regel för fastigheter/byggnader) tyst hade kunnat radera/ersätta den nyss korrekt skrivna identiteten med en annan.

**Ett generellt degraderingsskydds-gap, upptäckt empiriskt.** `decidePhysicalIdentityPersistence()` skyddar sin design enligt (se BRF-117D ovan) ENDAST en redan `VERIFIED` rad - `existing.status !== 'VERIFIED'` (vilket inkluderar `CONFLICT`) behandlas som "ingen skyddad baslinje". Detta är korrekt för CANDIDATE/UNRESOLVED (en legitim uppgraderingsväg), men FEL för CONFLICT, som enligt en redan existerande, absolut produktregel (`## Fysisk identitet`: "CONFLICT får ALDRIG auto-resolvas") ALDRIG får skrivas över utan mänsklig granskning - oavsett hur säker en ny, oberoende uppslagsväg ser ut. BRF-125 upptäckte detta empiriskt under sin kvalitetsgranskning (STEG 10) och löste det LOKALT (en egen `existingStatus==='CONFLICT'`-kortslutning i `classifyDesignationCandidate()`, INNAN något nytt Lantmäteriet-anrop görs) snarare än att ändra den delade kärnan - ett medvetet, konservativt val för att inte riskera att ändra beteendet för den redan produktionssatta adressvägen utan en egen, riktad verifiering av den effekten. En framtida sprint bör överväga att flytta skyddet in i `decidePhysicalIdentityPersistence()` permanent.

## BRF-126 — Orkestrering via HTTP mot redan körande dev-backend, som ett THIRD tillskott till skript-mönstren

**Ett nytt, tredje mönster för fristående skript** utöver de två redan etablerade (BRF-119: bash+curl mot en redan körande backend; BRF-094/BRF-124/BRF-125: kompilerad TypeScript-CLI med direkt Prisma-åtkomst, kräver `npm run build` + stoppad dev-watch). BRF-126:s `brf126-map-recovery-orchestrator.mjs` är ett RENT Node/ESM-skript (ingen TypeScript-kompilering, inga Prisma-/Nest-beroenden alls) som ENDAST anropar redan befintliga, redan testade HTTP-endpoints (`fetch()` mot `localhost:4100`) - Deep Check, dokumentinkorgen, årsredovisningsextraktion. Valt eftersom uppgiften (kedja MÅNGA sekventiella, pollande HTTP-anrop med JSON-svar över flera minuter per mål) passar Node/JavaScript bättre än bash+curl (BRF-119:s mönster, som är utmärkt för enkla, enstaka POST-anrop men blir svårhanterligt för polling+villkorlig förgrening), samtidigt som det INTE behöver BRF-094:s bygg-/omstartsprocedur eftersom det aldrig importerar produktionskoden direkt - bara dess REDAN EXPONERADE, stabila HTTP-kontrakt. Konsekvens: detta skript kan köras och itereras FRITT medan dev-servern (`nest start --watch`) lever, utan att någonsin röra `backend/dist/`.

**Checkpoint/resume via en enda JSON-fil, inte en ny databasmodell.** Precis som BRF-119:s `.jsonl`-resultatfiler skriver orkesteringsskriptet HELA resultatlistan till en output-fil efter VARJE bearbetat mål. En omkörning läser samma fil, filtrerar bort poster som redan lyckades (`error: null`) och bearbetar bara resten - `error`-poster (t.ex. ett transient `fetch failed` vid ett backend-avbrott) räknas MEDVETET INTE som klara, så en omkörning automatiskt försöker om dem. Ingen ny run-/checkpoint-tabell i databasen behövdes (STEG 27: "skapa inte en ny komplicerad processmanager").

**Självläkande backend-avbrott under lång sekventiell körning bekräftades ÄNNU en gång.** Under en ~100-målskörning (Batch 100) inträffade samma ~60-70-minuters `nest start --watch`-avbrottsmönster som redan dokumenterat i BRF-064/BRF-122B - denna gång via HTTP-anrop som helt enkelt fick `fetch failed` när backend-processen dog och startade om. Checkpoint-mekanismen (ovan) gjorde återhämtningen trivial: en enda omkörning av SAMMA kommando återupptog exakt där avbrottet skedde.

## BRF-127 — Två samexisterande skrivvägssemantik för fysisk identitet: "ersätt allt" kontra "lägg till en"

**Varför en NY, additiv skrivväg behövdes i stället för att bara ändra `applyResolved()`.** BRF-117D DEL 8:s "fastigheter ersätts alltid helt" (`tx.brfProperty.deleteMany({where:{physicalAddressId}})` följt av att fullständigt återskapa från `fresh.properties`) är fortfarande KORREKT för sitt ursprungliga syfte: en idempotent OMverifiering av SAMMA identitet (samma adress/registerenhet slås upp på nytt, ska ge exakt samma slutresultat, aldrig ackumulerade dubbletter). Problemet är att en ANDRA, OLIKA fastighet för SAMMA BRF aldrig var ett avsett användningsfall för den funktionen - att bara ta bort `deleteMany`-raden hade krävt att `fresh` (byggd av `buildPhysicalIdentityFromRegisterenhet()` för EN registerenhet) på något sätt kände till och inkluderade ALLA redan befintliga fastigheter också, vilket hade brutit funktionens rena "bygg om från grunden"-modell och riskerat att blanda in stale data. Lösningen (`PhysicalIdentityPersistenceService.addPropertyFromRegisterenhet()`) är i stället en HELT SEPARAT metod med en egen, additiv transaktion (`tx.brfProperty.create()`, ALDRIG `deleteMany`) - de två skrivvägarna delar ALDRIG kod för själva skrivningen, men delar däremot property-collision-guarden (kopierad, inte extraherad till en gemensam funktion, eftersom `applyResolved()`s variant nedgraderar HELA identiteten till CONFLICT vid en kollision medan den additiva variantens kollision bara avvisar TILLÄGGET - två genuint olika, avsedda utfall som inte bör tvingas dela en signatur).

**Beslutet mellan de två skrivvägarna görs ALDRIG i förväg, alltid vid skrivtillfället.** `DesignationRecoveryService.loadCandidates()` läser varje BRF:s status EN gång, i förväg, för att bygga kandidatlistan (STEG 4-relaterad idempotens - se nedan). Men `runPopulation()`s faktiska val av `verifyAndPersistFromRegisterenhet()` (första skrivningen) kontra `addPropertyFromRegisterenhet()` (tillägg) görs mot en HELT FÄRSK `brfPhysicalAddress.findUnique()`-läsning, gjord precis innan skrivförsöket - eftersom en TIDIGARE kandidat FÖR SAMMA BRF, senare i SAMMA loop-körning, kan ha gjort BRF:en VERIFIED för första gången bara sekunder tidigare. Ett beslut baserat på `loadCandidates()`s stillastående ögonblicksbild hade i så fall varit fel för den andra, tredje... kandidaten i samma batch.

**Klassificeringens idempotenssignal och skrivvägens idempotenskontroll är AVSIKTLIGT två oberoende lager, inte en optimering av samma sak.** `classifyDesignationCandidate()`s nya `alreadyResolvedNormalizedDesignations`-kontroll (source: append-only `PropertyDesignationLookup`, korsverifierad mot persisterade `BrfProperty`) är en KLASSIFICERINGSTIDS-optimering - dess enda syfte är att undvika ett onödigt externt Lantmäteriet-anrop för en beteckning som redan bevisligen är löst via DENNA (designation-baserade) väg. Den kan INTE känna till fastigheter som ursprungligen verifierades via den ÄLDRE, adress-baserade vägen (`verifyAndPersist()`), eftersom den vägen aldrig skriver till `PropertyDesignationLookup`. `addPropertyFromRegisterenhet()`s egen `alreadyPresent`-kontroll (jämförelse mot `existingRow.properties` - den FAKTISKT persisterade sanningen, oavsett hur den uppstod) är däremot en SKRIVTIDS-, ground-truth-säkerhetsspärr som fångar ALLA redan-existerande fall, oavsett ursprung. Detta upptäcktes INTE i förväg utan empiriskt under BRF-127:s egen population (17 av 33 `ALREADY_VERIFIED`-utfall visade sig komma från skrivvägens kontroll, inte klassificeringens) - ett konkret exempel på varför ett system med två oberoende säkerhetslager är mer robust än ett enda, "smartare" lager hade varit. **Bekräftat en andra gång i BRF-128** (2026-09-11): en fullbestånds-omkörning av extraktorn hittade samma redan verifierade fastighet på nytt i en äldre, tidigare oanalyserad årsredovisning - men med en ANNAN bokstavsform ("Guldheden" gement, mot det redan persisterade "GULDHEDEN" versalt). Klassificeringens textbaserade idempotenskontroll är alltså ÄVEN case-känslig och missade matchningen, men skrivvägens `lantmaterietObjectId`-baserade ground-truth-kontroll fångade den korrekt ändå - ingen dubblett skapades. En eventuell framtida förbättring (uppercasing i `alreadyResolvedNormalizedDesignations`-jämförelsen) skulle vara en ren EFFEKTIVITETSvinst (färre onödiga externa Lantmäteriet-anrop), aldrig en korrekthetsfix - skrivvägens skydd är redan fullständigt.

**Ny, generell semantisk princip permanent i CLAUDE.md:** "BRF → exakt 1 fastighetsbeteckning" ersätts av "BRF → 0..N PROPERTY_FACTS → 0..N unika fastighetsbeteckningar → 0..N Lantmäteriet-registerenheter → 0..N `BrfProperty` → 0..N `BrfBuilding` → 0..N `BrfPropertyAddress`". Ingen ny databasmodell behövdes - `BrfProperty`/`BrfBuilding`/`BrfPropertyAddress` stödde redan strukturellt 1..N sedan BRF-117D/120B; hela BRF-127-fixen är uteslutande en ändring av SKRIVVÄGSLOGIKEN, inte datamodellen.

## BRF-129 — Ett granskningslager OVANPÅ pipelinen, inte en ändring av den; och ett dolt gap i `resolveChainCore()` upptäckt genom att faktiskt exercera det

**Tre skilda beslutslager, en fjärde modell för att hålla dem isär.** BRF-129 introducerar INTE en fjärde skrivväg mot fysisk identitet - `PhysicalIdentityExceptionService.submitDecision()` väljer alltid mellan de REDAN befintliga `verifyAndPersistFromRegisterenhet()`/`addPropertyFromRegisterenhet()` (exakt samma val, mot samma färska statusläsning, som `DesignationRecoveryService.runPopulation()` redan gjorde sedan BRF-127). Det nya är ETT extra lager OVANPÅ: en `PhysicalIdentityExceptionReview`-rad som separerar (1) lookup-utfallet (`PropertyDesignationOutcome`, oförändrat sedan BRF-125), (2) en förslagen, aldrig bindande granskningsorsak (`PhysicalIdentityExceptionReason`, ren funktion, känner bara till text/Levenshtein - ALDRIG till Lantmäteriet-data), och (3) ett mänskligt beslut (`PhysicalIdentityExceptionDecision`). Detta är samma generella princip som redan är permanent i CLAUDE.md ("Tre skilda beslutslager får aldrig sammanblandas": KLASSIFICERING/GRANSKNINGSBESLUT/SKARP SKRIVNING, BRF-082) - BRF-129 är den principens första konkreta tillämpning på fysisk identitet specifikt.

**`reviewVersion`-hashen inkluderar medvetet MER än bara lookup-raden.** Till skillnad från BRF-114:s `computeReviewVersion()` (hashar dokument+extraktorversion+observationsmängd) hashar `computeExceptionReviewVersion()` ÄVEN den AKTUELLA fysiska identitetsstatusen och antalet redan existerande fastigheter för BRF:en - inte bara lookup-radens egna fält. Detta är nödvändigt eftersom en godkänd `APPROVE_EXACT_MATCH`-skrivning för EN exception kan ändra förutsättningarna för en HELT ANNAN exception på SAMMA BRF (t.ex. BRF:en blir VERIFIED för första gången, vilket ändrar om nästa beslut ska gå via `verifyAndPersistFromRegisterenhet()` eller `addPropertyFromRegisterenhet()`) - verifierat empiriskt under sprinten (ett andra beslut på samma BRF avvisades korrekt som stale efter att ett första beslut skrivit en ny fastighet).

**"Listan" och "sanningen" hämtas medvetet med olika filtreringslogik.** `listExceptions()` kan INTE bara filtrera `PropertyDesignationLookup` på exception-utfall (AMBIGUOUS/NO_MATCH/CONFLICT/...) - om en SENARE rad för samma (brfId, normalizedDesignation) råkar ha ett annat utfall (t.ex. en ny EXACT_MATCH, skapad antingen av en framtida automatisk omklassificering ELLER av `submitDecision()`s egen append-only provenance-skrivning vid ett APPROVE_EXACT_MATCH-beslut), måste paret försvinna ur kön även om den ÄLDRE raden fortfarande matchar filtret. Lösningen: hämta ALLA rader för de brfId:n som NÅGONSIN haft ett exception-utfall, avgör "senaste raden" över HELA historiken (alla utfall), och filtrera FÖRST DÄREFTER på om den verkligt senaste radens utfall fortfarande är en exception. Att filtrera i fel ordning (exception-utfall FÖRE "senaste") var en bugg som fångades under sprintens egen browserverifiering, inte i förväg.

**Ett dolt gap i `resolveChainCore()` (BRF-125, `lantmateriet-property-lookup.ts`) upptäcktes genom att faktiskt exercera en kodväg som ALDRIG körts i produktion förut.** `resolveChainCore()` itererar `getParcelByRegisterenhet(id)`s samtliga `features` och skapar EN `RawProperty` per feature - korrekt så länge en registerenhet alltid representeras av EXAKT EN Fastighetsindelning-yta, vilket har varit sant för VARJE tidigare EXACT_MATCH-fall (klassificeraren i `designation-recovery.ts` ger AMBIGUOUS så fort `features.length > 1` - se dess kommentar "väljer aldrig automatiskt en vinnare"). BRF-129:s manuella utredning av två AMBIGUOUS-fall visade att en registerenhet FAKTISKT kan bestå av flera skilda ytor (samma `registerenhetsreferens`, olika `objektidentitet`/etikett `X:Y>1`, `>2`, `>3` - sannolikt en samfällighets-/flerskiftesfastighet) - ett scenario `classifyDesignationCandidate()`s AMBIGUOUS-gren fångar korrekt (den räknar FEATURES, inte distinkta registerenheter), men som `resolveChainCore()` ALDRIG designades för att hantera eftersom den bara anropas EFTER klassificeringen redan bestämt att en registerenhet är otvetydig. `PhysicalIdentityExceptionService`s nya `APPROVE_EXACT_MATCH`-väg kringgår denna klassificeringsgren helt (den startar direkt från en av en människa manuellt bekräftad `registerenhetsreferens`) - och blev därmed den FÖRSTA kodvägen som någonsin anropade `resolveChainCore()` med en flerfeatures-registerenhet, vilket omedelbart producerade 3 dubblerade `BrfProperty`-rader i stället för 1. **Lärdom, generaliserbar:** en guard som förhindrar ett scenario på ETT ställe (klassificeringen) garanterar INTE att koden som körs EFTER guarden (den delade kedjeupplösningen) någonsin faktiskt testats mot det förhindrade scenariot - ett nytt, alternativt ingångsspår till samma delade kod kan tyst kringgå den ursprungliga guardens skyddande effekt utan att själva guarden någonsin ändras eller kringgås direkt. Fixen (deduplicera flera ytor med samma `registerenhetsreferens` till EN `RawProperty`, förslagsvis genom att slå ihop deras geometrier till en MultiPolygon eller välja en representativ yta + notera övriga) är MEDVETET inte gjord i BRF-129 - det är en ändring i delad, redan validerad kod som används av HELA den fysiska identitetskedjan (adress-vägen, designation-vägen OCH den nya exception-review-vägen) och förtjänar en egen, dedikerad sprint med fullständig regressionstestning av samtliga tre vägar, inte en punktfix mitt i en granskningssprint.

## BRF-130 — "Exakt en kandidat är säker, flera är tvetydigt" som en generell princip för BÅDE byggnadsval och koordinatval; STOPPREGELN i praktiken

**STOPPREGELN tillämpad på riktigt, inte bara nämnd.** BRF-130s sprintuppdrag krävde explicit en STOPP-kontroll: om huvuddelen av "BRF → adress → fastighet → byggnad → koordinat → karta" redan fanns, skulle arbetet begränsas till verkliga luckor i stället för en parallell lösning. Ett grundligt STEG 0 (läsning av `physical-identity-types.ts`, `BrfMapCard.tsx`, `LeafletParcelMap.tsx`, `street-view-input.ts`, `AboutCard`) visade att `PhysicalIdentity` redan VAR den efterfrågade canonical modellen, att kartan redan renderade ALLA fastigheters/byggnaders GEOMETRIER som polygoner (inte bara en enda markörpunkt - se `LeafletParcelMap`s `for (const p of properties)`/`for (const b of buildings)`-loopar), och att `selectStreetViewAddressInput()` (BRF-117A §22) redan prioriterade en VERIFIED fysisk adress. Ingen av dessa byggdes om. De fyra sakerna som FAKTISKT saknades hittades genom att läsa Lantmäteriets RÅA API-kontraktstyp (`byggnad.dto.ts`s `ByggnadsattributResponse`) och jämföra fält-för-fält mot vad `resolveChainCore()` faktiskt extraherade därifrån - en konkret metod värd att upprepa: när ett sprintuppdrag ber om "attribut som redan finns i Lantmäteriets svar", läs det FAKTISKA kontraktet innan man antar att capabiliteten saknas.

**Samma "exakt en kandidat"-princip generaliserad från byggnadsval till koordinatval.** `selectPrimaryBuilding()` (för DISPLAY: byggår, "denna byggnad är X") och `selectBuildingCoordinate()`/`selectPropertyCoordinate()` (för kartans markörposition) delar en identisk form av beslutsregel: en ensam kandidat kräver ingen disambiguering alls (den är per definition otvetydig), men 2+ kandidater kräver ett EXPLICIT, externt facit (Lantmäteriets `huvudbyggnad`-flagga) för att välja en - annars `null`/nästa prioritetsnivå, ALDRIG en positionsbaserad gissning ("första i listan"). Detta är samma familj av regel som redan är permanent i CLAUDE.md för andra domäner (BRF-084: "en negations-boolean antar tyst att alla andra värden betyder samma sak - enumerera alltid explicit"; BRF-127: "arkitekturellt tvålagers idempotens") - BRF-130 är ytterligare en tillämpning, nu på fysisk byggnads-/koordinatidentitet.

**Ett fynd som PILOTVERIFIERING (STEG 8) var specifikt designad för att fånga, och fångade.** Den ursprungliga `selectPrimaryBuilding()`-regeln ("kräver `isMainBuilding === true` för exakt en byggnad, oavsett totalt antal") såg korrekt ut mot enhetstester med syntetiska fixtures, men gav fel resultat mot ETT enda riktigt Lantmäteriet-svar: Dalen nr 26 har exakt en byggnad, och Lantmäteriet satte `huvudbyggnad: false` för den (inte `true` - fältet är uppenbarligen inte garanterat sant bara för att en byggnad råkar vara den enda på en fastighet). Regeln missade därmed det TRIVIALA fallet (en byggnad, ingen tvetydighet möjlig) genom att sätta samma villkor för "en byggnad" som för "flera byggnader". Detta är ett konkret argument för varför STEG 8:s explicita krav på minst två NAMNGIVNA, riktiga pilot-BRF:er (inte bara syntetiska testfall) är värdefullt - ett enhetstest kan bara pröva de scenarier författaren tänkte på, medan ett livesystem har fakta författaren inte förutsåg. Regeln korrigerades samma sprint (`buildings.length === 1` kortsluter till "den byggnaden", oavsett `isMainBuilding`-värde) och en ny testcase dokumenterar exakt detta.

**Databasmigrationen är medvetet additiv och overksam för redan skriven data.** `BrfProperty.centroidLat/Lng` och `BrfBuilding.isMainBuilding/constructionYear` är samtliga nullable, oinitialiserade för alla rader skrivna FÖRE migrationen (tusentals redan VERIFIED BRF:er). Ingen bakfyllningskörning gjordes - en sådan skulle vara en bred, live Lantmäteriet-omverifiering av hela beståndet, uttryckligen förbjuden av sprintens egen STEG 10 ("starta inte population för samtliga BRF"). De nya fälten är alltså `null` = "okänt/inte omverifierat sedan BRF-130", inte "Lantmäteriet sa nej" - samma etablerade `null`-betyder-"okänt"-konvention som `isMainBuilding` redan bär inom en enskild rad.

## BRF-131 — Omverifiering återanvänder den befintliga resolvern som en ren klassificeringsindata; en `resolve()`-metod med en dold, adressbunden förutsättning

**`applyPreResolved()` löser ett dubbelanrops-problem, inte ett behörighetsproblem.** BRF-131 behövde både (a) klassificera vad en NY live-upplösning skulle ändra, och (b) i förekommande fall faktiskt SKRIVA den upplösningen - men `verifyAndPersist()` (den enda tidigare skrivvägen) gör BÅDA i ett svep: den anropar Lantmäteriet OCH skriver, internt, utan att exponera det mellanliggande resultatet. Att anropa `verifyAndPersist()` för att klassificera och sedan (om `ATTRIBUTE_ENRICHMENT`) anropa den IGEN för att skriva hade dubblat varje Lantmäteriet-anrop - direkt i strid mot den redan permanenta regeln "Lantmäteriet ska inte anropas i onödan" (se `## Fysisk identitet` i CLAUDE.md, ursprungligen myntad för `/physical-address` + `/physical-identity`-dubbelanropet). Lösningen är en ren refaktorering, inte en ny regel: `verifyAndPersist()`s existerande body delades i en publik `applyResolved(brfId, existingRow, existingSummary, fresh, sourceRegisterenhet)` (all degraderings-/kollisions-/transaktionslogik, oförändrad) och en tunn `applyPreResolved(brfId, fresh)` som bara läser den redan lagrade raden och vidarebefordrar en REDAN inhämtad `fresh`-identitet till samma guardkärna. `verifyAndPersist()` självt anropar nu `applyResolved()` efter sin egen live-upplösning - noll beteendeförändring för den befintliga vägen, verifierat av dess oförändrade testsvit.

**Ett dolt, aldrig tidigare exercerat antagande i `PhysicalIdentityService.resolve()`: den är inte en generell "verifiera denna identitet på nytt"-funktion, den är specifikt en ADRESS-först upplösning.** Detta var aldrig ett problem tidigare eftersom `resolve()` bara någonsin anropades av `verifyAndPersist()`, som i sin tur bara någonsin anropades från adress-first-flöden (den ursprungliga `POST .../physical-identity/verify`). BRF-125/127/129 introducerade en HELT SEPARAT skrivväg (`verifyAndPersistFromRegisterenhet()`/`addPropertyFromRegisterenhet()`) som aldrig går via `resolve()` alls - den har sin egen, registerenhet-baserade upplösning. BRF-131 är den FÖRSTA koden som försöker återanvända `resolve()` GENERISKT, mot HELA populationen av VERIFIED identiteter, oavsett vilken av de två vägarna som ursprungligen skapade dem - och exponerade därmed för första gången att `resolve()`s implicita antagande ("det finns en fysisk adress att slå upp") är falskt för de identiteter som kom via den andra vägen. Samma mönstret som BRF-129s `resolveChainCore()`-fynd (se ovan): en kodväg som aldrig tidigare anropats med en viss indataform avslöjar sitt dolda antagande först när den faktiskt exerceras mot den formen - i BRF-131s fall genom att Pilot A:s dry-run, som sprintuppdraget självt krävde mot NAMNGIVNA, riktiga BRF:er, faktiskt körde `resolve()` mot tre registerenhet-verifierade identiteter för första gången någonsin. Fixen (`isAddressBasedVerification()`, en ren funktion som läser `provenance.addressSource`) löser INTE det underliggande kapacitetsgapet - att göra det kräver en egen, registerenhet-medveten reverification-väg (kräver troligen en ny `resolveFromRegisterenhet()`-motsvarighet till `resolve()`) - den gör bara gapet SYNLIGT och SÄKERT (ärlig `SKIPPED` i stället för missvisande `IDENTITY_CONFLICT`), en medveten avgränsning i stället för en löst kapacitet.

**Shrinking-target-safety genom att ALDRIG omhärleda "nästa N" mot en levande, muterande tabell.** `findEligibleCandidates(limit)` gör EN Prisma-fråga som returnerar HELA det aktuella eligible-setet (ingen `skip`/offset), och slicear `[0, limit)` i JavaScript efter att resultatet redan är i minnet. Detta är strukturellt omöjligt att få fel på det sätt BRF-083 dokumenterar (ett `--batch=N`-offset som kompounderar mot en krympande kö) eftersom det aldrig finns ett offset-argument att skicka fel - varje anrop till `findEligibleCandidates()` är oberoende och fullständigt. Den skarpa körningens `run(brfIds, {apply})` tar sedan ALDRIG emot ett `limit`, bara en redan konkret `string[]` - vilket tvingar anroparen (CLI:t, eller en operatör som kedjar `--list --output=` → `--brf-ids=`) att explicit FRYSA vilken uppsättning som ska bearbetas INNAN bearbetningen börjar, i stället för att låta `run()` själv definiera "vilka 25" vid varje anrop.

## BRF-132 — Den saknade registerenhet-vägen fanns redan halvt byggd på adapternivå; canonical mode-klassificering som en gemensam gate, inte en ny modell

**Adress-/registerenhet-separationen existerade redan där den behövde finnas - på adapternivå, inte på orkestreringsnivå.** BRF-131s STEG 8-fynd (ovan) drog slutsatsen "kräver troligen en ny `resolveFromRegisterenhet()`-motsvarighet till `resolve()`" - men vid faktisk inventering (BRF-132 STEG 0) visade sig `LantmaterietPropertyChainLookup` REDAN exponera exakt detta sedan BRF-125: `resolveChain(addressObjektidentitet)` och `resolveChainFromRegisterenhet(registerenhetId, designation)` är två SKILDA publika metoder som delar en privat `resolveChainCore()`, utan någon cross-mode-fallback mellan dem. Likaså fanns `buildPhysicalIdentityFromRegisterenhet()` (syskonfunktion till `buildPhysicalIdentity()`) redan i `physical-identity-resolver.ts`, använd av `verifyAndPersistFromRegisterenhet()`/`addPropertyFromRegisterenhet()` sedan BRF-125/127. Det som FAKTISKT saknades var bara EN sak: en reverification-orkestrering (klassificera en färsk upplösning mot en lagrad identitet) för registerenhetsvägen, analog med `PhysicalIdentityService.resolve()` för adressvägen - inte en ny canonical modell, inte en ny adapter. Lärdomen: när ett sprintuppdrag antar att en capability "troligen kräver" ny kod, är en grundlig adapterinventering (inte bara en orkestreringsnivå-inventering) värd att göra INNAN implementationen påbörjas - annars riskerar man att bygga en parallell, redundant kedja.

**En delad `getPhysicalIdentityVerificationMode()`-gate i stället för två oberoende `addressSource`-jämförelser.** BRF-131s `isAddressBasedVerification()` och BRF-132s behov av motsvarande `REGISTER_UNIT_BASED`-kontroll är LOGISKA SPEGELBILDER av samma underliggande fråga ("vilken av de två kända källsträngarna har denna identitet?") - att låta dem vara två oberoende `identity.provenance.addressSource === '...'`-jämförelser i två olika filer hade skapat en tyst risk: om en tredje källsträng någonsin introduceras (eller en av de två ändras) måste BÅDA ställena uppdateras i lås, annars kan en identitet tolkas som "adressbaserad" på ett ställe och "varken adress- eller registerenhetsbaserad" på ett annat. Lösningen: en gemensam, delad `getPhysicalIdentityVerificationMode()` (`physical-identity-verification-mode.ts`) som BÅDA runnrarna refererar - `isAddressBasedVerification()` delegerar dit i stället för att duplicera jämförelsen. En tredje/okänd källsträng mappar ALLTID till `UNKNOWN`, aldrig till en gissning åt någotdera hållet - `UNKNOWN` körs av INGEN runner.

**Merge-semantik för multi-registerenhet-BRF: konservativ "allt eller inget" i stället för bästa-möjliga-delresultat.** En registerenhet-baserad BRF kan (till skillnad från adressvägen, som alltid har EN ingångsadress) ha 0..N registerenheter (samma permanenta multi-property-semantik som BRF-127 etablerade). `resolveRegisterUnitBased()` slår upp VARJE registerenhet separat och sammanfogar - men om NÅGON av dem kastar ett tekniskt fel avbryts HELA sammanfogningen (`checkError` sätts för HELA målet, `fresh=null`), i stället för att sammanfoga de N-1 som lyckades. Motivering: en delvis sammanfogning där en av tre fastigheter saknas på grund av en TRANSIENT nätverksmiss skulle av `classifyReverification()` (oförändrad, generisk) tolkas som att just den fastigheten "försvunnit" - antingen `STRUCTURAL_CHANGE` (om andra fastigheter finns kvar) eller `IDENTITY_CONFLICT` (om det var den enda) - en missvisande slutsats om en genuint transient miss. Verifierat LIVE mot Bostadsrättsföreningen Doktor Lindh (4 registerenheter, samtliga lyckades slås upp) och mot flera Pilot C-mål med upp till 7 registerenheter per BRF - ingen krasch, ingen felklassificering, korrekt `STRUCTURAL_CHANGE`/`ATTRIBUTE_ENRICHMENT` beroende på faktisk skillnad.

## BRF-133 — En granskningskö kräver en fryst snapshot, inte en referens; två oberoende stale-kontroller löser två olika problem

**Varför `proposedSnapshot`/`currentSnapshot` lagras som JSON i stället för en referens till canonical data.** BRF-133s STEG 1 kräver uttryckligen att "review item skall representera beslutstillfället" och att "senare canonical data får inte tyst ändra historiken". Detta utesluter en ren referens-design (t.ex. bara lagra `brfId` och läsa `PhysicalIdentityPersistenceService.getStored()` live varje gång objektet visas) av två skilda skäl: (1) `proposedSnapshot` - resultatet av en reverification-körning som ALDRIG applicerades - har INGEN annan canonical lagringsplats över huvud taget; en referens till "ingenting" är inte möjlig. (2) `currentSnapshot` MÅSTE vara frusen vid skapandetillfället: om en operatör öppnar ett granskningsobjekt en vecka efter att det skapades, och canonical data hunnit ändras genom en helt annan väg under tiden, ska operatören se EXAKT vad som gällde när fyndet klassificerades - inte en tyst uppdaterad bild som skulle kunna dölja att den ursprungliga jämförelsen inte längre är giltig. En review-modell med en snapshot-per-post är alltså inte en kompromiss här, det är den ENDA korrekta lösningen givet kravet.

**Två oberoende stale-kontroller i `loadAndRevalidate()`, avsiktligt inte sammanslagna till en.** Vid varje beslutsförsök körs (1) en jämförelse mellan en FÄRSKT uträknad fingerprint av LIVE canonical data och objektets lagrade `currentFingerprint`, och (2) en separat jämförelse mellan en färskt omräknad `reviewVersion` (av objektets EGNA, oförändrade lagrade fält) och den `reviewVersion` klienten skickade in. Dessa fångar principiellt OLIKA saker: (1) fångar att verkligheten (BRF:ens faktiska fysiska identitet) har förändrats sedan granskningsobjektet skapades - oavsett VAD klienten trodde den skickade. (2) fångar att KLIENTENS uppfattning om objektet är inaktuell (en gammal flik, ett dubbelklick, eller ett konkurrerande beslut som redan hunnit ändra objektets status) - även om canonical data råkar vara oförändrad. Att bara ha (2) hade missat scenariot "en operatör med en färsk sida råkar godkänna ett förslag som byggde på en identitet som en helt annan process redan hunnit ändra". Att bara ha (1) hade missat "två operatörer öppnar samma objekt samtidigt, den ena beslutar, den andras knapp bär nu ett inaktuellt reviewVersion-värde trots att canonical data för BRF:en aldrig rördes". Samma tvålagersprincip som redan är permanent i CLAUDE.md för write-time-idempotens (BRF-127) - men tillämpad på LÄSSIDAN av ett beslut, inte skrivsidan.

**Granskningsobjekt skapas OAVSETT dry-run/skarpt läge - en medveten omtolkning av vad "dry-run skriver ingenting" faktiskt skyddar.** BRF-131/132s existerande, redan gröna tester bevisar via en hash av `BrfPhysicalAddress`/`BrfProperty`/`BrfBuilding` att ett dry-run-anrop inte rör CANONICAL FYSISK IDENTITET. Att låta SAMMA dry-run-anrop skapa ett `PhysicalIdentityReviewItem` bryter inte detta löfte, eftersom garantin alltid varit scopad till just de tre fysisk-identitet-tabellerna - en granskningskö-rad är en helt annan sorts data (en observation om vad som HITTADES, inte en ändring av vad som GÄLLER). Denna distinktion gjorde det möjligt att koppla in `recordBlockedChange()` direkt i `processOne()` utan att behöva införa ett nytt, tredje `apply`-liknande flöde bara för granskningsobjekt - och innebär i praktiken att en operatör som bara vill UTFORSKA (aldrig skriva) en framtida batch via `--dry-run` ändå automatiskt fyller på granskningskön med det den hittar, vilket är önskat beteende (raden BRF-133 STEG 14 utnyttjade rakt av för att backfilla de 18 redan kända fallen utan någon separat "materialize"-kommando).

## BRF-134 — En orkestrerare ovanpå två oförändrade resolvrar; per-mål-enkelanrop som den enda vägen till genuin resumability

**Orkestrering, inte en tredje resolver - `PopulationRunService` anropar BRF-131/132s redan publika metoder rakt av.** Sprintuppdragets STOPPREGEL ("om en generell run/orkestrationsmotor redan finns, återanvänd den - bygg inte en tredje fristående reverification-resolver") visade sig vid inventering redan vara triviallt uppfylld: `PhysicalIdentityReverificationService.findEligibleCandidates(limit?)`/`run(brfIds, {apply})` och `RegisterUnitReverificationService`s motsvarande metoder var REDAN precis de byggstenar en batch-orkestrerare behöver - ingen av dem behövde en ny publik yta. `PopulationRunService` injicerar bägge tjänsterna oförändrade och väljer bara VILKEN som anropas baserat på `PopulationRunMode`. Detta är samma mönster som BRF-132s eget fynd ("adapter-lagret hade redan det som behövdes, bara orkestreringslagret saknades") - applicerat en nivå högre upp i stacken.

**Per-mål-enkelanrop (`run([enskiltBrfId], {apply})` i en loop) i stället för ett enda `run(alla25BrfIds, {apply})`-anrop - den arkitekturella förutsättningen för genuin resumability.** BRF-131/132s egna `run()`-metoder accepterar redan en array av flera `brfId` i ett anrop (deras egna CLI:er använder detta för en hel batch på en gång). Att göra samma sak i `PopulationRunService` hade varit enklare kod, men hade gjort STEG 8:s resume-krav ouppfyllbart: om processen kraschar mitt i ett enda `run([25 brfIds], {apply})`-anrop finns INGEN DELVIS-persisterad information om vilka av de 25 som hann bearbetas innan kraschen - hela anropet är, ur orkestrerarens perspektiv, en atomär svart låda som antingen returnerar allt eller inget. Genom att i stället anropa `run([brfId], {apply})` EN gång per frusen target, och skriva just DEN targetens `PopulationRunTarget`-rad till databasen omedelbart efter att just det anropet returnerat, blir varje enskilt måls resultat en egen, oberoende persisterad checkpoint - en krasch mellan mål 12 och mål 13 lämnar exakt 12 färdiga rader och 13 `PENDING`-rader, vilket är EXAKT den information en efterföljande `runDryRun()`/`runApply()`-invokation behöver för att bara bearbeta det som återstår. Detta är en direkt tillämpning av BRF-083s "frys en ID-lista en gång, pagineras över den frusna listan"-princip, men utökad en nivå: inte bara målmängden fryses en gång, varje ENSKILT måls bearbetningsresultat persisteras separat, aldrig som en batch-atomär enhet.

**Att testa "processkrasch mitt i en batch" kräver en helt annan teknik än att köa en exception - ett fynd som gjordes INNAN någon felaktig test skrevs, inte efter.** Den uppenbara, naiva testmetoden ("koa ett `Error`-objekt i den fejkade runnerns svarskö för ett specifikt mål, förvänta att resten av batchen aldrig körs") visade sig vid närmare eftertanke testa FEL sak: orkestrerarens loop omsluter VARJE enskilt `run()`-anrop i sitt eget try/catch (i enlighet med BRF-131/132s egen, redan etablerade princip "ett fel på ett mål får aldrig stoppa resten av batchen") - ett kastat fel fångas, målet markeras `ERROR` och loopen FORTSÄTTER till nästa mål i SAMMA invokation. En köad exception simulerar alltså inte en extern processkrasch, den exercerar bara denna redan avsiktliga, redan korrekta felisoleringsfunktion. Den korrekta tekniken för att simulera en genuin krasch är att direkt SEEDA en delvis `PopulationRunTarget`-databasstate via Prisma (några rader redan `DRY_RUN_DONE`/`APPLY_DONE`, resten fortfarande `PENDING`) INNAN `runDryRun()`/`runApply()` anropas - eftersom det är EXAKT det tillstånd en riktig, extern processdöd skulle lämna efter sig (varje målrad skrivs atomärt direkt efter sitt eget `run()`-anrop, oberoende av alla andra mål). Detta är arkitekturellt intressant eftersom det visar att en orkestrerares AVSIKTLIGA per-mål-felisolering (en funktion) och en riktig extern krasch (ett fel utanför orkestrerarens kontroll) måste testas med TVÅ HELT OLIKA tekniker trots att de kan se ytligt lika ut ("några mål bearbetades, resten inte") - att blanda ihop dem ger ett test som ser rimligt ut men som i verkligheten aldrig exercerar den kod-väg det påstår sig testa.

**Safety-trösklarna är en tillämpning av "läs faktisk projekthistorik innan en tröskel väljs", inte en godtycklig konstant.** `DEFAULT_POPULATION_SAFETY_THRESHOLDS` (20 % IDENTITY_CONFLICT, 20 % ERROR, 50 % SOURCE_UNAVAILABLE) valdes genom att direkt läsa BRF-131/132s redan körda, redan dokumenterade Pilot C-resultat (IDENTITY_CONFLICT låg historiskt på 0-4 % av en 25-batch, ERROR/SOURCE_UNAVAILABLE på 0 % i samtliga hittills körda kontrollerade batchar) och sätta varje tröskel en bra bit ÖVER det observerade normalintervallet - en tröskel som triggas ska signalera ett genuint systematiskt problem (t.ex. ett Lantmäteriet-avbrott som ger falska UNRESOLVED-svar för hela batchen), inte enstaka, redan förväntade individuella konflikter. Sprintens sex faktiska batchar (0-4 % konflikt, 0 % fel/otillgänglig i samtliga) bekräftade i efterhand att det historiska mönstret höll även i en helt ny körningsomgång - inget BLOCK triggades, men mekanismen förblir fullständigt testad (9 enhetstester i `population-safety.spec.ts`) och redo för framtida, mindre välartade batchar.

**En blockerad BRF förblir permanent eligible tills en operatör löser den - ett medvetet designval med en mätbar bieffekt.** Eftersom `findEligibleCandidates()` (BRF-131/132s OFÖRÄNDRADE logik) definierar eligibility som "saknar minst ett BRF-130-attribut", och en STRUCTURAL_CHANGE/IDENTITY_CONFLICT-klassificering ALDRIG skriver dessa attribut, förblir en blockerad BRF eligible för alltid tills dess granskningsobjekt löses. Detta är korrekt och avsett (samma princip som "en klassificering är aldrig en approval" - BRF-082/permanenta regler), men ger en mätbar bieffekt: sprintens sex batchar (150 mål totalt) innehöll 74 strukturella/konflikt-fynd, men bara 9 av dem var GENUINT NYA granskningsobjekt - resten (65) var samma, redan kända, olösta fall som återupptäcktes eftersom de aldrig lämnar den eligible poolen. BRF-133s dedup-logik (fingerprint-baserad) hanterar detta helt korrekt (0 dubbletter skapades, verifierat genom att direkt inspektera varje objekts `created_at`), men en framtida sprint skulle kunna öka den EFFEKTIVA nya täckningen per batch genom att låta eligibility-frågan (eller en CLI-nivå-filtrering) exkludera BRF med ett redan OPEN granskningsobjekt - en optimering, inte en korrekthetsbugg.

## BRF-136 — Exklusion hör hemma i orkestreringslagret, inte i resolverns egen eligibility; fingerprint-jämförelse är den enda säkra formen av "har redan ett öppet ärende"

**Filtret lades i `PopulationRunService.prepare()`, ALDRIG i `findEligibleCandidates()`.** BRF-134s egen ARCHITECTURE-sektion (ovan) identifierade redan att den permanenta eligible-poolen kunde optimeras genom att "exkludera BRF med ett redan OPEN granskningsobjekt" - men VAR den exklusionen hör hemma är en genuin arkitekturfråga. `findEligibleCandidates()` i BÅDA BRF-131/132 är en redan uttömmande testad, terminal-PASS-förklarad funktion vars kontrakt är "saknar minst ett BRF-130-attribut" - att lägga till en granskningskö-medveten regel DÄR hade krävt att ändra en resolver som sprintens egen STOPPREGEL explicit förbjöd att röra. Lösningen: en ny, fristående filtreringsfunktion i orkestreringslagret (`PopulationRunService.filterReviewPending()`) som tar emot runnerns OFÖRÄNDRADE, råa resultat och filtrerar EFTER att det redan beräknats, före frysning. Detta bevarar en viktig egenskap: `findEligibleCandidates()` kan fortfarande anropas fristående (av BRF-131/132s egna CLI:er, eller framtida kod) och ger samma svar som alltid - review-medvetenheten är en egenskap hos POPULATIONEN, inte hos den underliggande eligibiliteten.

**En "har redan ett öppet ärende"-kontroll som bara tittar på status är farlig utan en fingerprint-jämförelse - den skulle kunna dölja en genuint förändrad verklighet.** Ett naivt filter ("BRF X har ett OPEN-objekt ⇒ hoppa alltid över") hade varit enklare men felaktigt: om canonical data för BRF X ändras (t.ex. via en helt annan skrivväg, som BRF-129s undantagsflöde eller en direkt databasrättning) EFTER att granskningsobjektet skapades, representerar objektets `proposedSnapshot` inte längre en giltig jämförelse mot verkligheten - att fortsätta blockera population för X på grund av ett inaktuellt objekt skulle kunna dölja att en NY, annorlunda avvikelse nu finns. Lösningen (`classifyPopulationEligibility()`) återanvänder EXAKT samma referenspunkt BRF-133s egen `loadAndRevalidate()` redan använder för sin stale-kontroll (`persistence.getStored()` + `computeIdentityFingerprint()`) - en OPEN-post med en INAKTUELL fingerprint behandlas som "inte en pålitlig aktuell blockerare" och blockerar inte. Detta är inte en ny stale-regel, det är samma regel återanvänd på LÄSSIDAN av en helt annan operation (eligibility) än den den ursprungligen byggdes för (operatörsbeslut) - ett tredje exempel (efter BRF-127/BRF-133) på att en väldesignad idempotens-/staleness-kontroll generaliserar naturligt till nya konsumenter utan att behöva dupliceras.

## BRF-142 — En resolver med ett strukturellt begränsat scope kan inte vara "sanningen" om en mängd den aldrig kunde se hela; reconciliation hör hemma vid inläsning av `fresh`, inte i den delade klassificeringskärnan

**Rotorsaken var varken en bugg i `classifyReverification()` eller i `getStored()` - båda gjorde exakt vad de alltid gjort korrekt.** BRF-141s utredning (STEG 1/2) visade att `old = persistence.getStored(brfId)` alltid laddar BRF:ens FULLA, persisterade fastighetsmängd (bekräftat: 2-9 fastigheter för samtliga 16 kända fall), och att `classifyReverification()`s mängdjämförelse (`sameSet()`/`disjoint()`) är en korrekt, redan väl testad ren funktion som gör precis vad den ska med de `PhysicalIdentity`-objekt den får. Det verkliga problemet satt i ETT enda, tidigare aldrig ifrågasatt antagande: att `fresh = await resolver.resolve(brfId)` (den ADRESSBASERADE vägen, BRF-117A/B) representerar en FULLSTÄNDIG, authoritative omkontroll av BRF:ens HELA fysiska identitet. Det gör den inte, och har ALDRIG gjort det - `resolve()` kan strukturellt bara någonsin återupptäcka fastigheten/fastigheterna som är nåbara från BRF:ens EN primäradress, eftersom den byggdes (BRF-117A/B) för en tid då "en BRF har en fastighet" var det enda kända fallet. Multi-property (BRF-126/127) och den additiva `addPropertyFromRegisterenhet()`-skrivvägen tillkom SENARE, utan att någonsin uppdatera `resolve()`s eget scope eller något ställe som konsumerar dess resultat att räkna med att `fresh` bara är en PARTIELL bild. Samma mönster som BRF-131s eget STEG 8-fynd (`resolve()` har ett dolt, adressbundet antagande som exponerades först när koden faktiskt exercerades mot en ny indataform) - men denna gång exponerat av multi-property-populationen i stället för registerenhet-populationen.

**Fixen placerades som en explicit reconciliation-funktion i den ADRESSBASERADE reverification-SERVICEN, inte i den delade `classifyReverification()`-kärnan.** Ett alternativ hade varit att lägga till ett `resolverScope: 'FULL' | 'PARTIAL'`-argument direkt i `classifyReverification()` och låta den själv veta hur den ska tolka en saknad fastighet - men det hade krävt att ändra kontraktet för en funktion som ÄVEN anropas av `RegisterUnitReverificationService` (som ALDRIG ska genomgå denna reconciliation, eftersom den redan är authoritative för sin egen fulla, kända registerenhetsmängd) och vars befintliga 19 tester då hade behövt uppdateras med ett nytt, obligatoriskt parametervärde för att fortsätta kompilera. I stället infördes `reconcilePartialScopePropertySet(old, fresh)` som en ny, fristående, ren funktion i SAMMA fil (`physical-identity-reverification.ts`) och anropas EXPLICIT bara av `PhysicalIdentityReverificationService.processOne()`, omedelbart efter `resolver.resolve()` men FÖRE `classifyReverification()` - `classifyReverification()` självt förblir bit-för-bit oförändrat, ser bara en redan "reparerad" `fresh` och behöver aldrig veta att en reconciliation någonsin ägde rum. Detta höll blast radius till EXAKT den enda kodväg som bevisligen hade problemet.

**Gaten för NÄR reconciliation får ske är medvetet identisk med `classifyReverification()`s egen `disjoint()`-kontroll, inte en ny, självständig regel.** Den uppenbara, naiva regeln ("om `fresh` har färre fastigheter än `old`, lägg tillbaka mellanskillnaden") hade varit farlig i ett scenario sprintuppdragets STEG 9 explicit krävde skydd mot: en HELT disjunkt `fresh` (en resolver-träff som inte delar EN ENDA fastighet med `old`, t.ex. en felmatchning mot en helt annan BRF:s adress) skulle då tyst ha fått `old`s hela mängd bakåtlagd, vilket hade FÖRVANDLAT en avsiktligt strängare `IDENTITY_CONFLICT`-signal (BRF-141: "fysisk adress motsäger tidigare verifierad identitet") till en mildare `STRUCTURAL_CHANGE` - en regression STOP-KRITERIERNA explicit förbjöd ("fixen bryter IDENTITY_CONFLICT-semantik"). Lösningen: reconciliation kräver `!disjoint(oldIds, freshIds)` - EXAKT samma boolean `classifyReverification()` redan beräknar internt för sitt eget första IDENTITY_CONFLICT-villkor. En helt disjunkt träff rör reconciliation-funktionen aldrig (den returnerar `fresh` som en bokstavligen oförändrad referens, verifierat i test), så den befintliga, striktare klassificeringen för det fallet fortsätter helt oberörd. En BLANDNING av en känd OCH en främmande fastighet (STEG 7:s scenario) klarar däremot disjoint-gaten (det finns överlappning) och reconcilieras - men den främmande fastigheten läggs ALDRIG till/tas bort av funktionen, den följer bara med `fresh` oförändrad, så `classifyReverification()`s befintliga "en ny fastighet tillkommer ⇒ STRUCTURAL_CHANGE"-gren fortsätter att fånga och granska den normalt.

**Ingen ny datamodell krävdes för att uttrycka "authoritative vs. partial scope" - skillnaden är redan implicit kodad i VILKEN SERVICE som anropar reconciliation-funktionen, aldrig i data.** STEG 4 övervägde en explicit `COMPLETE_SET`/`PARTIAL_SET`-markering på `PhysicalIdentity` eller `PhysicalIdentityProvenance` - men det hade varit en ny, permanent modellutökning för ett behov som redan löstes strukturellt: `reconcilePartialScopePropertySet()` anropas ENDAST från `PhysicalIdentityReverificationService` (den adressbaserade vägen, som ÄR partiell per konstruktion), aldrig från `RegisterUnitReverificationService` (som ÄR authoritative för sin fulla kända mängd per konstruktion, se BRF-132). Detta är samma princip som redan gäller för `isAddressBasedVerification()`/`getPhysicalIdentityVerificationMode()`: vilken KÄLLA en identitet kom från avgör hur den ska behandlas, och den informationen finns redan (i vilken service som körs), utan att behöva persisteras separat.

**Ingen authoritative väg för att bevisa en GENUIN borttagning av en additivt tillagd fastighet finns idag för den adressbaserade vägen - ett dokumenterat, medvetet kvarstående gap, inte en lucka som stängdes i denna sprint.** STOP-KRITERIERNA förbjöd explicit att uppfinna en ny sådan väg ("lösningen kräver att alla persisted properties alltid unionsslås utan säkerhetsgräns" är exakt det scenario disjoint-gaten förhindrar). Om en additivt tillagd fastighet någon gång verkligen skulle behöva avregistreras (en riktig fastighetssammanslagning/-delning i Lantmäteriets register) finns i dagsläget INGEN kod-väg som kan bevisa det för en adressbaserad BRF - endast en manuell, mänsklig utredning (eller en framtida, ny "verifiera hela den kända registerenhetsmängden på nytt"-förmåga, analog med `resolveRegisterUnitBased()` men för adressbaserade identiteter) skulle kunna göra det säkert. Detta är en medveten avvägning: hellre att ALDRIG kunna upptäcka en extremt sällsynt, genuin borttagning automatiskt än att riskera att FORTSÄTTA generera 16+ falska positiva vid varje framtida omverifiering av samma BRF:er, om och om igen.

**Terminal-status-listan (APPROVED/REJECTED/STALE/SUPERSEDED) behöver ingen egen kod för att sluta blockera - det är en emergent egenskap av frågan `status: 'OPEN'`.** Ett naivt första-utkast hade kunnat tänkas behöva explicit hantera "vad händer efter varje möjlig status" - men eftersom exklusionsfrågan ALDRIG frågar efter något annat än `status: 'OPEN'`, och BRF-133s modell redan garanterar att en post lämnar `OPEN` PERMANENT (aldrig återöppnas) vid varje beslut, följer "en BRF blir population-eligible igen efter ett beslut" gratis ur den redan existerande statusmaskinen. Den enda återstående luckan (dokumenterad, inte kodad): en REJECTED post som representerar en {\`current\`, \`proposed\`}-kombination som FORTFARANDE gäller vid nästa population-batch kommer att generera en NY OPEN-post för SAMMA proposal (eftersom `recordBlockedChange()`s dedup-nyckel bara letar bland `status: 'OPEN'`-poster) - en genuin, ännu olöst avvägning mellan "undvik att tjata om samma redan avvisade fråga" och "dölj aldrig en ihållande, kanske viktig avvikelse för en operatör". Att lösa detta kräver ett produktbeslut om vilken sida av den avvägningen som är rätt, inte ytterligare kod.

## BRF-145 — Postnummer-tolerans hör hemma som en kollapsningsnivå FÖRE konfliktkontrollen, inte som en ändring av jämförelsenyckeln; ett nytt begrepp (adresskälla-par) kräver en ny tabell, inte en ombyggd gammal

**Postnummer-toleransen implementerades som ett nytt `effectiveDistinct`-lager, inte genom att ta bort postnummer ur den befintliga `NormalizedStreetAddress.comparisonKey`.** Ett uppenbart, naivt alternativ hade varit att helt enkelt utesluta postnummer ur den nyckel `resolvePhysicalAddress()`s `distinct`-Map redan grupperar på - men `comparisonKey` används på FLERA ställen i resolvern (bland annat för att avgöra BYTE-IDENTISK dubblettdeduplicering, ett begrepp som fortfarande SKA vara postnummerkänsligt - två kandidater med olika postnummer är inte "samma rad" i den bemärkelsen, bara "samma fysiska plats"). Att ändra `comparisonKey` självt hade alltså tyst ändrat semantiken för ett annat, redan korrekt beteende. Lösningen: en ny, fristående jämförelsefunktion (`areSamePhysicalStreetAddress()`, byggd på en egen `physicalStreetIdentityKey()` som medvetet ALDRIG inkluderar postnummer/ort) tillämpas i ett SEPARAT, andra steg - `effectiveDistinct` byggs genom att gruppera `distinct`s redan beräknade poster på denna nya, grövre nyckel - och ENDAST `effectiveDistinct.size > 1` (inte `distinct.size > 1`) avgör CONFLICT. `distinct` självt lämnas helt orört, så all annan kod som litar på dess exakta semantik (t.ex. den efterföljande `candidates.length > 1 && !postalToleranceApplied`-grenen som avgör om ett enda-kandidat-Lantmäteriet-försök ska göras) fortsätter fungera oförändrat.

**Representantvalet vid en postnummer-kollaps återanvänder en redan existerande konvention (först-i-array-ordning), aldrig ett nytt omdöme om källkvalitet.** `buildAddressInputs()` bygger redan ALLTID kandidatarrayen i en fast ordning (`[BRF_RECORD, BOLAGSVERKET, ...documentEvidence]`), och den befintliga `distinct`-Mapen har redan i flera sprintar (sedan innan BRF-145) löst BYTE-IDENTISKA dubbletter genom att behålla den FÖRSTA träffen i den ordningen. `effectiveDistinct` gör exakt samma sak för sina grövre grupper - den plockar `[...group][0]`, samma mönster, ingen ny "vilken källa brukar vara mest tillförlitlig"-logik infördes. Detta var en explicit STOP-KRITERIE i sprintuppdraget (ingen global källpreferensregel) och löstes genom att medvetet INTE uppfinna något nytt, bara generalisera ett mönster som redan fanns.

**En ny, från grunden byggd `AddressSourceConflictReview`-modell valdes i stället för att utöka `PhysicalIdentityExceptionReview` (BRF-129) eller `PhysicalIdentityReviewItem` (BRF-133), eftersom nyckelbegreppet skiljer sig på ett sätt som inte går att lappa över med nullable kolumner.** BRF-129s modell är byggd kring en `normalizedDesignation` (en fastighetsbeteckning) som primärnyckel för granskningen - de 58 kvarvarande adresskällkonflikterna har per definition INGEN fastighetsbeteckning (de blockeras redan FÖRE det steget i pipelinen). BRF-133s modell representerar en förändring mellan en redan känd, persisterad `PhysicalIdentity` och ett nytt reverification-fynd - adresskällkonflikterna har ALDRIG haft en persisterad identitet att jämföra mot (0 rader någonsin, BRF-144 STEG 0). Att tvinga in dem i någon av de befintliga tabellerna hade krävt antingen en fejkad fastighetsbeteckning (semantiskt fel, hade förorenat `PropertyDesignationLookup`s redan etablerade append-only-provenance) eller ett fejkat "föregående tillstånd" (semantiskt fel av samma anledning). Den nya modellen delar ändå MEDVETET samma tre strukturella mönster som båda de äldre (append-only audit trail, `reviewVersion`-baserat stale-skydd, ett en-BRF-i-taget-beslutsflöde i UI) - det är MÖNSTRET som återanvändes, aldrig tabellen, exakt den rekommendation BRF-144 STEG 12-13 landade i.

**`getEffectivePhysicalAddress()` är den enda tillåtna vägen ut ur denna kö, och den returnerar medvetet `null` för allt utom `RESOLVED`+`USE_*`.** Detta är ett avsiktligt, smalt kontrakt som gatekeeper en framtida BRF-146: varken `OPEN`, `KEEP_UNRESOLVED`, `STALE` eller `SUPERSEDED` kan någonsin producera en adress att mata in i `verifyAndPersist()`. Ingen kod i BRF-145 anropar `verifyAndPersist()` eller någon annan skrivväg mot fysisk identitet med resultatet av denna metod - metoden byggdes uttryckligen som en förberedelse för en SEPARAT, framtida sprint, inte som en del av denna sprints egen skrivyta (som är begränsad till `AddressSourceConflictReview`/`AddressSourceConflictAuditEvent`, aldrig `BrfPhysicalAddress`/`BrfProperty`/`BrfBuilding`).

## SCB-BRF-146 — Två oberoende säkerhetsgrindar (kommun och organisationsidentitet) får aldrig kombineras till en; en misstänkt bakgrundsbugg måste bevisas mot LIVE data innan den "fixas"

**Den faktiskt persisterade Ale-körningen motbevisade sprintuppdragets egen premiss, och det upptäcktes FÖRE någon kodändring gjordes.** I stället för att anta att en beskriven observation ("SCB-poster som verkar tillhöra Sundsvall") pekade ut en aktiv bugg i SCB-anropets kommunfilter, inspekterades den REDAN EXISTERANDE, samma dags Ale-körningen direkt i databasen - samtliga 62 SCB-namn var genuint Ale-lokaliserade orter. Detta är samma disciplin som redan etablerats i BRF-135/BRF-144 (verifiera en misstänkt avvikelse mot hård data innan en "fix" byggs för ett problem som kanske inte finns) - att bygga en kommunfilter-omskrivning för ett obekräftat fenomen hade varit exakt den typ av spekulativ komplexitet CLAUDE.md:s scope-disciplin varnar för.

**Kommun-scope och organisationsidentitet är två ARKITEKTONISKT SEPARATA grindar, och ska förbli det - en spärr får aldrig ersätta den andra.** Innan denna sprint fanns redan en korrekt, uteslutande org.nr-baserad matchning (`normalizeOrgNumberDigits()`, aldrig namn) och ett redan korrekt kommunscopat SCB-anrop (`buildActiveBrfFilterBody()`). Det som SAKNADES var inte en ny matchningsalgoritm, utan en explicit KORSKONTROLL mellan de två: ett org.nr som råkar matcha en Brf i FEL kommun ska inte tyst godkännas bara för att organisationsidentiteten är entydig, och en SCB-post med en avvikande egen kommunkod ska inte tyst inkluderas bara för att den kom tillbaka i ett kommunscopat svar. Lösningen (`matchStatus`/`foreignMunicipalityCount`) lägger till KORSKONTROLLEN som ett eget, litet steg OVANPÅ båda de redan korrekta grindarna - ingen av de två ursprungliga kontrollerna ändrades eller ersattes.

**En UI-stale-state-bugg befanns vara den enda BEVISADE förklaringen till symptombilden, upptäckt genom att läsa koden för VARJE plats där `items`-state kunde bli inaktuellt, inte genom att gissa.** `openRun()`s villkorade `setItems([])` (bara för icke-COMPLETED mål) är ett klassiskt exempel på en guard som var korrekt för EN kodväg (en pågående körning ska förstås inte visa gamla resultat) men fel för en annan (en redan avslutad körning kan mycket väl ha ANDRA, äldre resultat kvar i state tills en separat effekt hunnit köra). Fixen (ta bort villkoret helt) är enklare än originalkoden, inte mer komplex - ett tecken på att den ursprungliga villkorslogiken löste fel problem.

**En förebyggande skyddsgrind byggd för ETT observerat-men-ej-reproducerat fall (0 aktiva träffar i produktionsdata) skiljs medvetet från en fix för ett BEVISAT fall.** `MUNICIPALITY_CONFLICT`/`DUPLICATE_ORG_NUMBER`/`foreignMunicipalityCount` adresserar inget observerat verkligt fel (STEG 35s historiska revision bekräftade 0 träffar av båda) - de är explicit efterfrågade, evidensbaserade säkerhetsmarginaler mot en kategori av fel som ANNARS skulle kunna uppstå tyst. Rapporteringen skiljer konsekvent mellan "bevisad bugg, fixad" (`openRun()`) och "förebyggande härdning, ingen aktiv träff" (de nya matchStatus-grenarna) - att sudda ut den skillnaden hade riskerat att överdriva sprintens faktiska fyndbild.

## BRF-139 — En dedupe-kontroll som bara frågar efter EN status är strukturellt blind för alla andra; en "post-write-verifiering" som inte själv skriver transaktionellt är observation, inte ett skydd

**Reject-loopen var inte en logikbugg i jämförelsen - den var en fråga som aldrig ställdes.** `recordBlockedChange()`s ursprungliga dedupe (`findFirst({ status: 'OPEN' })`) gjorde exakt vad den var skriven för att göra: hitta en redan pågående, obesvarad fråga om samma sak. Den frågade aldrig "har någon redan svarat på EXAKT detta?" - inte för att den svarade fel, utan för att den frågan inte fanns i dess vokabulär. Fixen lägger till en ANDRA, separat fråga (mot `status: 'REJECTED'` med identiska fem fält) EFTER att den första (OPEN-dedupe) redan svarat nej - två sekventiella, oberoende kontroller mot samma tabell, ingen av dem ändrad för att också göra den andras jobb. Detta är samma mönster som BRF-136s eligibility-exkludering (en egen, separat kontroll LAGD TILL en resolver, aldrig invävd i resolverns egen logik) - en dedupe-mekanism och en "har detta redan avgjorts permanent"-mekanism är begreppsligt olika frågor även när de läser samma rader.

**Suppressionens skrivning återanvänder ett BEFINTLIGT fritextfält (`applyResult`) i stället för att utöka en enum - en medveten avvägning mellan typsäkerhet och ett minimalt fotavtryck.** `PhysicalIdentityReviewAuditEvent.decision` är en STRIKT tre-värdes-enum (`APPROVE_PROPOSED`/`KEEP_CURRENT`/`DEFER`, aldrig utökad) eftersom den representerar VILKET AV DE TRE TILLÅTNA MÄNSKLIGA BESLUTEN händelsen härstammar från - suppression är inget nytt fjärde beslut, det är en SYSTEMHÄNDELSE som bekräftar ett REDAN FATTAT `KEEP_CURRENT`. Att uttrycka den som `decision: 'KEEP_CURRENT'` (återanvänd, korrekt semantiskt) + ett nytt `applyResult`-strängvärde (`SUPPRESSED_EXACT_REJECTED_PROPOSAL`, i ett fält som REDAN är fritext och redan bär flera olika betydelser: `APPLIED`/`REJECTED_NO_WRITE`/`STALE_BLOCKED`/`APPLY_FAILED`/`DEFERRED`) krävde noll schemaändringar och är typmässigt konsekvent med hur fältet redan används - ett alternativ (en ny enum-post, t.ex. `AUTO_SUPPRESSED`) hade krävt en migration för ett koncept som i grunden inte är ett nytt mänskligt beslut.

**Det viktigaste, oplanerade fyndet denna sprint visar att en fingerprint-jämförelse EFTER ett anrop bara är övervakning om anropet självt inte är en del av SAMMA transaktion som jämförelsen.** `PhysicalIdentityReviewService.approve()` var designat med en explicit "post-write fingerprint verifieras"-avsikt (BRF-133 STEG 4 steg 7, upprepad i BRF-139s eget STEG 8 krav #6) - men `persistence.applyPreResolved()` COMMIT:ar sin skrivning (en egen `$transaction`-block INUTI persistenstjänsten) INNAN `approve()` någonsin får tillbaka kontrollen för att jämföra fingeravtryck. När jämförelsen sedan misslyckas finns ingen omslutande transaktion kvar att rulla tillbaka - `approve()` kan bara logga och rapportera fel, ALDRIG ångra en skrivning som en annan tjänst redan avslutat i sin egen transaktion. Detta är inte en bugg i JÄMFÖRELSEN (den upptäcker korrekt att resultatet avviker) utan en arkitektonisk konsekvens av att låta en anropande tjänst göra en "verifiera efteråt, ångra vid behov"-kontroll över en transaktionsgräns den inte äger. En riktig fix kräver antingen att `applyPreResolved()` själv tar emot det FÖRVÄNTADE fingeravtrycket och verifierar/rullar tillbaka INUTI sin egen transaktion, eller att hela skriv+verifiera-sekvensen delar en gemensam, yttre transaktion - båda är förändringar av den DELADE persistenstjänsten (används av BRF-117D/122A/125/127/131/132), uttryckligen utanför BRF-139s mandat att röra.

**En separat, konkret rotorsak till VARFÖR fingeravtrycket ofta missmatchar för flerfastighets-BRF:er hittades i samma kodgranskning: en "exakt-ID-eller-exakt-en-fastighet"-fallback som tyst antar det vanligaste fallet är det enda fallet.** `applyResolved()`s byggnad-till-fastighet-koppling (kommenterad i koden sedan BRF-117D DEL 5 som en KÄND begränsning: "Vid FLERA fastigheter UTAN exakt id-matchning finns ingen tillförlitlig koppling - byggnaderna lämnas då omatchade") fungerar korrekt för en-fastighet-BRF:er (fallbacken "tilldela alla byggnader till den enda fastigheten" täcker dem) men lämnar TYST 0 byggnader kopplade för alla multi-fastighet-BRF:er utan en slumpmässig exakt ID-träff - vilket BRF-139 empiriskt visade är den DOKUMENTERADE NORMEN (0/5 verkliga testfall hade en exakt träff), inte undantaget. Eftersom `computeIdentityFingerprint()` hashar byggnadslistan, upptäcker post-write-verifieringen alltid denna tysta datatapp - men (se ovan) kan aldrig förhindra att den redan skett. Kvantifierat mot HELA den kvarvarande OPEN-kön: 46 av 61 (75 %) STRUCTURAL_CHANGE-fall har 2+ fastigheter utan exakt byggnads-ID-träff och skulle alla drabbas identiskt.

## BRF-140 — En delad skriv-kärna görs transaktionellt återanvändbar genom att parameterisera KLIENTEN, inte genom att duplicera logiken; en "tekniskt entydig" matchning kan ändå vara sakligt fel om förslaget självt är en känd regression

**`PrismaClientLike` (`PrismaService | Prisma.TransactionClient`) löser BRF-139s rollback-brist genom att göra transaktionsägarskapet till en INJICERAD parameter i stället för ett hårdkodat antagande.** Den gamla `applyResolved()` öppnade OVILLKORLIGT sin egen `$transaction()` - vilket var korrekt för varje befintlig anropare (var och en VILL committa oberoende), men gjorde det STRUKTURELLT omöjligt för `approve()` att låta apply-skrivningen och dess egen fingerprint-jämförelse dela en commit-boundary, eftersom skrivningen redan hade committats innan `approve()` fick tillbaka kontrollen (BRF-139s huvudfynd). Lösningen är inte en ny, parallell skrivväg - det är att extrahera den existerande skriv-kärnan (`applyResolvedCore()`) till en funktion som tar EMOT sin Prisma-klient som parameter, och låta två tunna wrappers (`applyResolved()`, som öppnar sin egen `tx` - alla BEFINTLIGA anropare, noll beteendeförändring; `applyPreResolvedInTransaction()`, som tar emot anroparens `tx`) välja transaktionsägarskap. Samma mönster som `readStoredRow(brfId, client = this.prisma)` redan etablerade för LÄSNINGAR (en läsning inuti en pågående transaktion måste se sina egna, ej committade skrivningar) - BRF-140 generaliserar det till SKRIVNINGAR.

**Två typade fel som kastas INUTI en transaktion är inte bara "bättre felmeddelanden" - de är den mekanism som gör en pre-write-validering meningsfull i en delad kärna.** `PhysicalIdentityMappingConflictError`/`PhysicalIdentityFingerprintMismatchError`/`PhysicalIdentityPreWriteValidationError` existerar eftersom Prisma bara har ETT sätt att signalera "rulla tillbaka hela transaktionen": låta callbacken kasta. En generisk `throw new Error(...)` hade fungerat lika bra för ROLLBACK-effekten, men hade tvingat `approve()`s catch-block att antingen parsa felmeddelande-strängar (skört, ändras med varje omformulering) eller behandla ALLA fel identiskt (förlorar den audit-diagnostik STEG 11 kräver - en operatör som ser "MAPPING_CONFLICT" vet exakt vad som hände, till skillnad från ett generiskt "APPLY_FAILED"). `classifyApproveFailure()`s `instanceof`-kedja är den delen av arkitekturen som gör typade fel till en investering, inte en stilfråga.

**STALE-detektionen ligger AVSIKTLIGT UTANFÖR den nya apply-transaktionen, trots att den känns som "samma sorts skydd".** Ett naivt försök att göra ALLT transaktionellt hade flyttat `loadAndRevalidate()`s STALE-markering in i samma `$transaction()` som apply-skrivningen - men detta hade FÖRSTÖRT ett redan existerande, testat BRF-133-kontrakt: "canonical identitet ändrad EFTER granskningsobjektet skapades ⇒ 409 OCH objektet markeras STALE" måste bestå OAVSETT om den efterföljande apply-transaktionen senare lyckas eller misslyckas - om STALE-markeringen låg INUTI apply-transaktionen och den transaktionen sedan rullades tillbaka (t.ex. pga en ORELATERAD mapping-konflikt), skulle STALE-markeringen försvinna med den, och ett objekt som BORDE visa "canonical har ändrats, granska på nytt" skulle tyst återgå till att se ut som en vanlig OPEN-post. Två skyddsmekanismer som råkar dela ett fingerprint-koncept är inte automatiskt samma transaktionsgräns.

**Fingerprint-normaliseringens säkerhet mot de 67 befintliga review-raderna bevisades genom kodläsning av `toPhysicalIdentity()`, inte genom att köra om och hoppas.** Den uppenbara risken - att ändra en delad hash-funktion kan tyst invalidera all redan lagrad, jämförbar data - hanterades inte genom att undvika ändringen (vilket hade lämnat Test D:s spuriösa mismatch olöst) och inte genom att blint lita på att "det är nog okej" - utan genom att spåra EXAKT var `propertyObjectId` sätts för en LAGRAD identitet (rad 106: alltid `p.lantmaterietObjectId`, dvs. den ägande fastighetens egen canonical-id) och inse att detta GARANTERAR en Tier 1-exaktträff för varje sådan byggnad, oavsett vad normaliseringsfunktionen gör. Normaliseringen är alltså bevisligen en no-op för `currentFingerprint` (alltid beräknad på en lagrad identitet) och en genuin förändring ENDAST för `proposedFingerprint` (beräknad på ett aldrig-persisterat resolver-resultat) - en distinktion som inte syns förrän man frågar "VILKEN kod producerade detta värde", inte bara "vilket värde är det".

**En preflight-klassificering som bara kollar TEKNISK matchbarhet kan vara farligare än ingen klassificering alls, eftersom den ger falsk trygghet.** `classifyApplyReadiness()`s första version klassificerade samtliga 15 fastighetsreducerande förslag som `SAFE_TO_APPLY`, eftersom `matchBuildingsToProperties()` helt korrekt rapporterade en entydig matchning (Tier 3 slår trivialt in när bara EN fastighet finns kvar i förslaget) - men "matchningen är entydig" och "förslaget är sakligt korrekt" är två olika påståenden, och verktyget hade bara byggts för att svara på det förra. Detta är samma typ av misstag som BRF-142 redan en gång dokumenterat på persistensnivå (en resolver med begränsat scope kan inte vara "sanningen" om en mängd den aldrig såg hela) - här återkommer samma princip på PREFLIGHT-nivå: ett verktyg som mäter en nödvändig men inte tillräcklig förutsättning måste sägas göra precis det, eller så måste den tillräckliga kontrollen läggas till innan verktygets utdata får styra en skarp handling. Fixen (`PROPERTY_COUNT_DECREASED`, kollar `proposed.properties.length < liveCurrent.properties.length` OBEROENDE av om matchningen är entydig) är inte en bättre matchningsalgoritm - det är en explicit, andra fråga, ställd EFTER att den första redan svarat ja, med samma tvåstegs-disciplin som BRF-139s reject-loop-fix.

**0 sharp approve är ett fullständigt, korrekt sprintresultat när 0 kandidater uppfyller alla säkerhetskriterier - att pressa fram ett godtyckligt antal "för att nå taket" hade varit precis den typ av mål-ersätter-medel-risk sprintens egna stoppregler (`max 3`, aldrig `exakt 3`) skrevs för att förhindra.** De 44 AMBIGUOUS_MAPPING-fallen är inte en brist i Tier 2-matchningen (bevisad korrekt av Test D) - de är en konsekvens av att deras `proposedSnapshot` fastnade i databasen FÖRE `registerenhetId`-threading fanns, och kan bara lösas av en ny reverification, inte av mer matchningslogik. De 15 PROPERTY_COUNT_DECREASED-fallen är inte matchningsproblem alls - de är BRF-139/BRF-142s redan kända, korrekt identifierade "detta ska avvisas"-fall, nu med ett kodifierat skydd i stället för bara en observation i en rapport. Att en sprint med en explicit "max 3 sharp pilots"-möjlighet landar på 0, med en fullständig, dokumenterad förklaring till varje enskilt uteslutet fall, är en starkare leverans än 3 forcerade godkännanden hade varit.

---

## BRF-140 (Building Image Discovery) — En bildkälla utan objektdetektion kan bara skilja "definitivt inte ett foto" från "ett foto", aldrig "ett foto AV VAD"; ärlighet om den gränsen är en bättre design än en falsk LIKELY-klassificering

*(Namnkollision: ett annat, tidigare BRF-140 samma dag beskrivs i sektionen direkt ovan - "Transactional Physical Identity Review Apply & Multi-Property Persistence Fix". Denna sektion gäller Building Image Discovery & Street View Fallback.)*

**En helsidesrastrering (redan byggd, redan beprövad för OCR) hade varit den "säkra" vägen - men den gör deterministisk klassificering strukturellt omöjlig, eftersom varje kandidat då har IDENTISK storlek oavsett innehåll.** `pdf-rasterizer.ts` (BRF-021B2) rastrerar redan hela sidor till PNG för Tesseract, och hade kunnat återanvändas rakt av för BRF-140 med minimal ny kod. Den vägen valdes bort AVSIKTLIGT: STEG 6/7:s föreslagna filtersignaler (dimension, aspect ratio) förutsätter att en bilds STORLEK säger något om dess INNEHÅLL - en logotyp är liten, ett foto är stort. En helsidesrastrering av en A4-sida är alltid ~samma pixelmått oavsett om sidan innehåller ett fotografi, en tabell eller ren text - all den signalen hade varit förlorad. Embedded-bildextraktion (`page.getOperatorList()` + `OPS.paintImageXObject` + `page.objs.get()`, bekräftat fungerande mot en riktig produktions-PDF INNAN någon produktionskod skrevs) ger istället en kandidat PER FAKTISKT INBÄDDAT OBJEKT, med dess egna, meningsfulla dimensioner - en dyrare teknik att bygga (ny operatorlist-parsning, en tidigare oanvänd del av `pdfjs-dist`s API), men den enda som gör STEG 6/7:s hela premiss (storlek/variation som signal) verklig.

**Pixelstatistik (ljusstyrka, variation, andel nästan-vita pixlar) kan bevisa att något ÄR ett fotografi, men kan aldrig bevisa VAD fotografiet föreställer - detta är en matematisk gräns, inte en implementationslucka som kan täppas till med bättre trösklar.** En bild av en byggnadsfasad och en bild av en människas ansikte kan ha statistiskt identisk färgvariation, ljusstyrdefördelning och andel icke-vita pixlar - båda är "riktiga fotografier" i exakt den mening pixelstatistik kan mäta. Att ändå klassificera BÅDA som `LIKELY_BUILDING` hade varit en dold, ogrundad gissning maskerad som säkerhet. Den ärliga arkitekturen: fem deterministiska NEGATIVA filter (litet/extremt avlångt/nästan-vitt-med-låg-variation/enfärgat) som med hög säkerhet kan UTESLUTA att något är ett foto av innehåll överhuvudtaget, följt av en POSITIV men medvetet svag sekundärsignal (sidans egen redan extraherade text - `DocumentText.rawText`, noll ny OCR) som ENDAST kan höja konfidensen till `LIKELY_BUILDING` när texten på samma sida explicit nämner byggnadsrelaterade ord, och som ANNARS landar på `POSSIBLE_BUILDING` - en klassificering som ordagrant betyder "ett fotografi, motiv okänt". Detta är samma princip som BRF-140 (physical identity, sektionen ovan) redan etablerat för `PROPERTY_COUNT_DECREASED`: ett verktyg som bara kan svara på en SVAGARE fråga än den som avgör säkerheten måste sägas göra precis det, aldrig extrapolera till den starkare frågan.

**En pilotkörning mot ett genuint skannat, aldrig-OCR-kört 44-sidigt dokument avslöjade en telemetribugg (fel `pageCount`) som ingen syntetisk fixture eller enhetstest rimligen hade hittat.** `extractEmbeddedImages()` returnerade ursprungligen bara en array av bilder - anropande kod läste sidantalet från `Document.pageCount` (en DB-kolumn som är `null` för ett dokument som aldrig genomgått OCR/textextraktion, eftersom just det steget normalt sätter den). Ett dokument utan ett enda `DocumentText`-rad (aldrig OCR-kört) gav alltså `pageCount: 0` i telemetrin trots att samtliga 44 sidor korrekt itererades och gav en bild var. Fixen (`extractEmbeddedImages()` returnerar nu `{ pageCount: pdf.numPages, images }` - PDF:ens EGEN, redan kända sidräkning, aldrig en DB-kolumn som kan vara frånvarande av skäl som inte har med extraktionen att göra) är ett konkret exempel på varför STEG 22-24:s krav på en RIKTIG pilotkörning (inte bara enhetstester av isolerad logik) existerar - en syntetisk 2-sidig testfixture hade aldrig råkat ut för kombinationen "aldrig OCR-kört + stort + helt skannat" som avslöjade buggen.

**Ett enklare gransknings-tillståndsschema (`PENDING/APPROVED/REJECTED/DEFERRED/REPLACED`, utan fingerprint/reviewVersion) är rätt val här, INTE en förenkling som tummar på de etablerade principerna.** De tre befintliga review-mönstren (`PhysicalIdentityExceptionReview`/`PhysicalIdentityReviewItem`/`AddressSourceConflictReview`) bär alla en `reviewVersion`-hash eftersom deras underliggande "nuvarande canonical-tillstånd" KAN ändras mellan att ett granskningsobjekt skapas och att en operatör beslutar (en ny Lantmäteriet-verifiering, en ny SCB-matchning) - stale-skyddet finns för att förhindra ett beslut mot inaktuella data. En `BuildingImageCandidate` har inget sådant rörligt mål: kandidatens EGEN pixeldata och klassificering ändras aldrig efter att den skapats (den är en fryst extraktion av en specifik sida i ett specifikt, oföränderligt dokument). Det enda tillståndet som kan ändras är "vilken ANNAN kandidat är just nu godkänd för samma BRF" - och det skyddas redan fullständigt av en enkel, explicit kontroll vid `approve()`-tillfället (`existingApproved`-uppslaget + `replaceExisting`-kravet), utan att behöva bära en hel fingerprint-infrastruktur för ett problem som inte finns här.

**API-kontrakt (fullständigt):**

| Endpoint | Syfte | Svar/felkoder |
|---|---|---|
| `POST /documents/:documentId/building-image-candidates/run` | Kör embedded-bildextraktion + klassificering för ett dokument. Skriver ALDRIG en canonical bild. | `{ documentId, brfId, pageCount, imagesDiscovered, imagesSkippedDuplicate, imagesUnusable, candidatesCreated, classificationCounts, durationMs, warnings }` |
| `GET /documents/:documentId/building-image-candidates` | Kandidater för ett specifikt dokument. | `BuildingImageCandidate[]` |
| `GET /brfs/:brfId/building-image-review` | Granskningskö för en förening. | `{ approved, pending, deferred, decided, all }` (varje post inkl. `document: { title, fiscalYear }`) |
| `POST /building-image-candidates/:id/approve` | Godkänn som canonical byggnadsbild. Body: `{ replaceExisting?, reviewNote?, reviewedById? }`. | 200 uppdaterad rad. 409 `{ code: 'ALREADY_APPROVED', existingCandidateId }` om en annan kandidat redan är godkänd och `replaceExisting` saknas. 409 `{ code: 'ALREADY_DECIDED', status }` om kandidaten redan är terminal. |
| `POST /building-image-candidates/:id/reject` | Avvisa. Body: `{ reviewNote?, reviewedById? }`. | 200, eller 409 `ALREADY_DECIDED`. |
| `POST /building-image-candidates/:id/defer` | Skjut upp (endast från `PENDING`). Body: `{ reviewNote?, reviewedById? }`. | 200, eller 409 `NOT_PENDING`. |
| `GET /brfs/:brfId/building-image` | Canonical godkänd bild (metadata). | `{ image: { candidateId, documentId, pageNumber, width, height, fiscalYear, sourceLabel } \| null }` - `null` är ett giltigt normalläge. |
| `GET /building-image-candidates/:id/file` | Binär PNG-ström. | `image/png`, 404 om kandidaten saknas. |

---

## BRF-141 — En jämförelsefunktion som ALDRIG tar emot ett principiellt ojämförbart värde som argument är ett starkare skydd än en runtime-guard som kollar och avstår

**Tre av fyra "läs redan lagrad källdata"-uppgifter var inte nybygge - de var återanvändning av redan existerande, redan färdiga läsvägar, vilket är den korrekta arkitekturen för en ren aggregeringssprint.** Bolagsverket-data följde redan med `GET /brfs/:id`s `include`. Lantmäteriet-trädet hade redan ett dedikerat, komplett `GET /brfs/:id/physical-identity`-endpoint (`PhysicalIdentityPersistenceService.getStored()`, BRF-117D). Att bygga en NY, parallell resolver för endera hade varit precis den typen av onödig duplicering CLAUDE.md §23 varnar för - `BrfRegisterDataService` anropar istället `getStored()` rakt av och läser bara EN extra kolumn (`firstVerifiedAt`) som den befintliga publika typen inte råkar exponera. Endast SCB krävde genuint ny läslogik, eftersom `ScbContactPreviewItem.brfId` medvetet saknar en FK (SCB-BRF-146) - och även där byggdes bara en enda, minimal `findFirst`, ingen ny matchningsmotor.

**Att göra en felaktig jämförelse ARKITEKTONISKT OMÖJLIG (aldrig skicka in värdet) är ett starkare skydd än att göra den TILLÅTEN men BEVAKAD (skicka in värdet, kolla ett `if` och hoppa över).** Sprintens absolut viktigaste regel - en registrerad/postal adress (Bolagsverket) får aldrig flaggas som en konflikt mot en fysisk byggnadsadress (Lantmäteriet), eftersom de är principiellt olika typer av uppgifter - hade kunnat implementeras som en runtime-guard inuti en generisk `compareAddresses(a, b, c)`-funktion som tar alla tre källors adresser och internt vet vilka par den ska hoppa över. Den vägen valdes bort: `compareValues()` för `correspondenceAddress` anropas med ENDAST två argument - `Brf`s egen korrespondensadress och Bolagsverkets - Lantmäteriets `primaryAddress` finns inte ens i anropets scope. En framtida ändring som av misstag lägger till ett tredje argument till just DETTA anrop måste explicit skriva in det - det finns ingen delad, generisk funktion där någon annan konsument redan har tillgång till alla tre värden och skulle kunna råka skicka in fel kombination. Detta är samma princip som BRF-140 (Building Image Discovery, se ovan) redan etablerat för `POSSIBLE_BUILDING` (en funktion som inte KAN svara på en fråga ska inte ges indata som antyder att den kan) - här tillämpad på datatillgång snarare än klassificeringslogik.

**En transient watch-mode-krasch mitt i en sprint diagnostiserades genom att bevisa att koden var korrekt INNAN den föreslagna fixen (en omstart) genomfördes - inte genom att anta att omstarten skulle lösa problemet och sedan hoppas.** När den övervakade `nest start --watch`-instansen slutade svara efter en ny modulimport (`BrfModule` → `PhysicalAddressModule`), var den uppenbara, snabba slutsatsen "modulwiringen är trasig, DI-grafen har en cykel". Istället för att anta detta (eller anta motsatsen) kördes en fristående, ren `npx nest start` i förgrunden - om DI-grafen verkligen var trasig hade DEN körningen kraschat med exakt samma fel, oavsett om den kördes i watch-läge eller inte. Den lyckades fullständigt, med samtliga routes (inklusive den nya) korrekt mappade. Detta bevisade definitivt att felet INTE satt i den nya koden, utan var en instans av den redan dokumenterade, kända klassen av `nest start --watch`-instabilitet (se `## Permanenta regler`/"Drift, watch-mode och byggen") - vilket gjorde `scripts\restart.ps1` till en bevisat rätt åtgärd, inte en gissning.

**API-kontrakt:**

| Endpoint | Syfte | Svar |
|---|---|---|
| `GET /brfs/:id/register-data` | Samlad, källorienterad läsvy - Bolagsverket + SCB + Lantmäteriet + en säker källjämförelse. 0 externa nätverksanrop, 0 mutationer. | `BrfRegisterDataResponse` (`canonical`, `bolagsverket`, `scb`, `lantmateriet`, `comparison`) - se `backend/src/brf/brf-register-data.service.ts` för fullständig typ. |

## BRF-142 (Board Member Contact Enrichment) — En kontaktuppgifts egen proveniens hör hemma som ett litet, additivt fältset på den befintliga raden när review-/apply-grinden redan finns; en ny observationsmodell är bara motiverad när formen genuint skiljer sig (1-till-många, egen livscykel)

**Inventering avslöjade att den "saknade" review-före-canonical-mekaniken för automatisk kontaktdiscovery redan fanns.** Sprintuppdraget beskrev ett behov av "Contact observations" som ett eget arkitekturlager mellan `Board membership` och `Verified/current contact` (review innan en automatiskt hittad kontaktuppgift blir canonical). En första, naiv läsning av detta hade motiverat en helt ny tabell med sin egen `reviewStatus`/`confidence`/apply-mekanik - en påtaglig duplicering av `BoardMember`s redan befintliga `verificationStatus`/`dataQuality`/`appliedAt`-grind (BRF-049), som REDAN garanterar review-före-canonical för HELA raden (namn+roll+telefon+e-post tillsammans), eftersom `upsertBoardMember()` (webbcrawl) redan skapar/uppdaterar rader som `UNVERIFIED`/`INFERRED`. Den faktiska, smalare luckan var en annan: en kontaktuppgift som läggs till på en REDAN EXISTERANDE, redan applicerad rad (t.ex. flera veckor efter att raden ursprungligen skapades) hade ingen egen provenance - den skulle ärva radens ursprungliga `sourceReference`, vilket blir sakligt FEL om kontaktuppgiftens verkliga källa skiljer sig från radens (STEG 12: en manuell extern personsökning görs ofta lång tid efter att personen/rollen först upptäcktes).

**Lösningen: sex nya, nullbara `contact*`-fält direkt på `BoardMember`, satta ENDAST när kontaktkällan faktiskt skiljer sig från radens egen.** `contactMethod`/`contactSourceLabel`/`contactSourceUrl`/`contactComment`/`contactRegisteredAt`/`contactRegisteredById` - null i det vanliga fallet (kontakten delar radens ordinarie proveniens, UI:t visar då bara den befintliga `ProvenanceInfo`), satta av `setBoardMemberManualContact()` (STEG 12) eller (mer begränsat, ingen källa/URL att spara) av en vanlig `updateBoardMember()`-redigering. Detta undviker HELA den nya, parallella review-/apply-maskinerin en ny tabell hade krävt, samtidigt som det ger exakt den saknade granulariteten - en kontaktuppgifts EGEN "varför tror vi detta" oberoende av radens ursprungliga skapelse.

**Personidentitet inom en BRF (`personKey`) är en ren, deterministisk textnormalisering - inte en ny "Person"-tabell.** Sprintuppdragets målmodell nämnde `Person / Board identity` som ett eget lager. Eftersom scope uttryckligen är BARA inom en enskild BRF (ingen global persondatabas), och webbcrawl-upsert redan dedupar på `(brfId, role, name)`, räckte det att formalisera den redan implicita identitetsnyckeln som en explicit, testbar funktion (`computePersonKey()` - NFD-normalisering, diakritik-strippning, whitespace-kollaps) lagrad som ett fält på `BoardMember`, istället för att bygga en ny tabell som en historisk `BoardMember`-rad (per år/dokument) sedan måste peka på.

**Två parallella, oberoende verifierade externa sök-URL-mönster kan kräva helt olika hanteringsstrategier - anta aldrig att "en söktjänst" betyder "en länkbar GET-URL".** STEG 9:s källinventering (gjord LIVE, före kod) visade att Hitta.se har en stabil, dokumenterad `GET /sök?vad=`-söklänk, medan Mrkoll.se:s sökformulär är `METHOD="POST"` mot `/requestSearch/` - en form som en `<a href>`-länk strukturellt inte kan uttrycka (en länk gör alltid GET). Detta upptäcktes genom att faktiskt skicka en sökning och läsa av den resulterande URL:en (Hitta.se) respektive inspektera det riktiga formulärets DOM-attribut (Mrkoll.se) - INTE genom att anta att båda tjänsterna fungerar likadant. Slutsatsen (Mrkoll.se-länken pekar alltid till startsidan, aldrig en gissad query-URL) är samma princip som redan etablerats för externa dokumentkällor (BRF-102: "partens EGEN publicerade URL-katalog framför ett självhärlett URL-mönster") tillämpad på personsöktjänster.

**BRF-141s "arkitektoniskt omöjlig felaktig jämförelse"-princip återanvändes rakt av för ett sökunderlag, inte bara en jämförelse.** `BoardMemberSearchHintService` (STEG 10/11) har samma struktur som BRF-141s `correspondenceAddress`-jämförelse: en postal-/korrespondensadress (`Brf.correspondence*`) finns aldrig i funktionens `select`/scope över huvud taget - endast `PhysicalIdentityPersistenceService.getStored()`s VERIFIED fysiska adress eller `Brf.municipality` kan någonsin nå fram till sökunderlaget. Detta visar att principen generaliserar bortom just "jämför A mot B" till "bygg X av A, aldrig av B" - samma arkitektoniska garanti, ett bredare tillämpningsområde.

**API-kontrakt:**

| Endpoint | Syfte | Svar |
|---|---|---|
| `POST /board-members/:id/manual-contact` | Registrerar en kontaktuppgift med egen proveniens (STEG 12) - sätter `contactMethod=MANUAL_EXTERNAL_LOOKUP`, `verificationStatus=VERIFIED`. | Uppdaterad `BoardMember`. |
| `GET /brfs/:brfId/board-contact/search-hint` | Read-only sökunderlag (VERIFIED fysisk adress, annars kommun) - 0 externa anrop. | `{ street: string \| null, city: string \| null }`. |

## BRF-143 (Board Contact Quality) — En enda, sammansatt funktion som härleder både status och primärval ur exakt samma gruppering gör en motsägelse mellan de två strukturellt omöjlig

**Problemet en naiv implementation hade riskerat:** om "vilken kontaktstatus visar vi?" (VERIFIED/UNVERIFIED/CONFLICT/NO_CONTACT) och "vilket värde är primärt?" beräknas av TVÅ separata funktioner - även om båda är korrekta var för sig - finns ingen garanti att de alltid är konsekventa med varandra efter framtida ändringar av endera. Ett tänkbart, tyst fel: status visar `VERIFIED` men `primary` är `null` (en bugfix i statuslogiken glömde uppdatera primärvalslogiken, eller tvärtom). Detta hade varit särskilt farligt eftersom UI:t (STEG 8) litar på båda samtidigt - en statusbadge OCH ett primärvärde som visas bredvid varandra.

**Lösningen: `analyzeContactCandidates()` (`backend/src/external-sources/board-member-person-contact.ts`) beräknar status och primärval i EN funktion, ur EXAKT samma mellansteg** - gruppering av kandidater per normaliserat värde, en gemensam "bästa rank"-beräkning (VERIFIED-grupp > UNVERIFIED-grupp), och en gemensam "flera ledande grupper = oenighet"-kontroll. Statusen härleds direkt av utfallet av just den kontrollen (`leadingGroups.length > 1` ⇒ CONFLICT eller UNVERIFIED beroende på rank; annars VERIFIED/UNVERIFIED av den enda vinnande gruppen), och primärvalet väljs ENDAST när exakt en grupp vann - `primary` kan alltså aldrig vara satt samtidigt som status är `CONFLICT`, och kan aldrig vara `null` när status är `VERIFIED`. Detta är samma generella designprincip som BRF-082s "tre beslutslager får aldrig sammanblandas" (klassificering/granskning/skrivning) tillämpad på ett smalare problem: två DERIVERADE vyer av samma underliggande data måste komma från en enda källa för att garanterat aldrig divergera.

**"Aktuell rad"-valet (`selectCurrentBoardMemberRow()`) är en explicit numerisk tiering, inte en sorterad jämförelsekedja av ad hoc-villkor.** Varje rad får en tier (0-5) av `rowRecencyTier()` där VERIFIED+aktiv mandatperiod = 0 (bäst) och OUTDATED+ingen aktiv mandatperiod = 5 (sämst) - verifieringsstatus × mandatperiod-aktivitet avgör tier FÖRE något datum jämförs. Endast vid tier-lika jämförs rått datum, och endast vid även det lika används radens `id` som sista, deterministiska tie-break. Detta garanterar att sorteringen alltid är total (aldrig odefinierat beteende för två identiska rader) och att ett gammalt men VERIFIED+aktivt mandat aldrig kan slås ut av en nyare men UNVERIFIED rad - direkt motsvarande sprintuppdragets explicita krav "ett årtal får inte ensamt göra en gammal eller osäker post aktuell".

**Härledd vy utan ny persistent state, i linje med redan etablerat mönster.** `buildPersonBoardViews()` anropas inuti `BoardContactService.listForBrf()` på redan hämtade `BoardMember`-rader - ingen ny databasfråga, ingen ny tabell, ingen migration. Detta är samma val som BRF-141/BRF-142 (fysisk identitet) gjorde för sina egna deriverade sammanfattningar: en vy som alltid kan räknas om från sanningen är säkrare än en vy som cachas och riskerar att bli inaktuell.

**Ingen dual-implementation (delad ren funktion mellan backend och frontend) användes, till skillnad från enklare, redan etablerade mönster (`SINGLE_OCCUPANCY_ROLES`, `buildManualPersonSearchLinks`).** Ranking-/konfliktlogiken i `analyzeContactCandidates()`/`selectCurrentBoardMemberRow()` är för sammansatt för att motivera en andra, parallell implementation i TypeScript på frontend - risken för att de två kopiorna tyst divergerar över tid väger tyngre än fördelen med en delad, körbar frontend-logik. Frontend definierar i stället endast rena datatyper (`PersonBoardView` m.fl. i `frontend/src/lib/api.ts`) som speglar backend-formen exakt, och renderar alltid backends redan färdigberäknade resultat.

**API-kontrakt (utökning, inga nya endpoints):**

| Endpoint | Ändring | Nytt fält |
|---|---|---|
| `GET /brfs/:brfId/board-contact` | Svarsformen utökad, `boardMembers`/`contacts` oförändrade. | `personContacts: PersonBoardView[]` - en post per unik `personKey`/namn inom BRF:en, med `phoneStatus`/`emailStatus`/`primaryPhone`/`primaryEmail`/`phoneCandidates`/`emailCandidates`/`currentBoardMemberId`/`boardMemberIds`. |

## BRF-145 (Board Person Identity Review) — En generisk "fingerprint mot senaste terminala rad"-suppression löser tre skilda review-krav (STEG 13/14/21) utan särskiljande kod; en flerfasig statmaskin kräver att stale-tokenet räknas om vid VARJE fas, inte bara den sista

**(Namnkollision: en TIDIGARE, helt orelaterad `## BRF-145` finns längre upp i denna fil - Address Source Conflict Review, fysisk identitet, 2026-09-15. Denna sektion gäller BRF-145 Board Person Identity Review, 2026-09-17, som bygger vidare på BRF-144 Board Person Identity Audit samma dag.)**

**Problemet:** BRF-144:s planner klassificerar en `BoardMember`-grupp `REVIEW_REQUIRED` när minsta osäkerhetssignal finns (samma år+olika roll, eller en literal duplicerad rad). En mänsklig granskningskö för dessa grupper måste kunna fatta FYRA olika beslut (SAME_PERSON/DIFFERENT_PERSONS/KEEP_SEPARATE_UNRESOLVED/REJECT_REVIEW), och tre av dem ("detta är INTE samma person"/"kan inte avgöras"/"förslaget är fel") delar ett gemensamt, icke-uppenbart krav: en OFÖRÄNDRAD grupp får INTE återuppstå som en ny, obeslutad rad vid nästa köpopulering - annars måste en operatör fatta samma beslut om och om igen för varje körning. En naiv implementation hade byggt tre separata specialfall (en flagga per beslutstyp som "detta ska inte återöppnas").

**Lösningen: EN generisk mekanism, `reconcileCandidate()`, byggd på fingerprint-jämförelse mot den SENASTE `RESOLVED`-raden för samma (`brfId`, `candidatePersonKey`)** - oavsett VILKET beslut den bar. Om en färskt genererad kandidats fingerprint är identiskt med den senaste `RESOLVED`-radens: tyst suppression (no-op, ingen ny rad). Om fingerprinten skiljer sig (evidensen har genuint förändrats - t.ex. ett nytt `BoardMember` tillkommit i gruppen): en HELT NY `OPEN`-rad skapas, oavsett vad det GAMLA beslutet var. Detta realiserar STEG 13 (DIFFERENT_PERSONS ska inte återkomma oförändrat), STEG 14 (KEEP_SEPARATE_UNRESOLVED detsamma, men blir reviewbar igen vid ny evidens) och STEG 21 (idempotens) med EN kodväg - ingen av de tre besluten behöver sin egen suppression-logik. Detta generaliserar principen BRF-139 etablerade för en enda, smalare situation (en REJECTED-rads exakt-match-suppression) till HELA uppsättningen terminala beslut i en review-kö.

**En tvåfasig statmaskin (SAME_PERSON: `OPEN` → `PENDING_APPLY` → separat, guardad `apply()`) kräver att `reviewVersion` (BRF-114/129/133/145-mönstret, `hash(fingerprint, status)`) räknas om och PERSISTERAS vid VARJE fas klienten kan se - en genuin bugg hittades här under implementationen.** Den första versionen uppdaterade bara `reviewVersion` vid den SISTA (terminala) statusövergången. Konsekvensen: efter `decide()` (status → `PENDING_APPLY`) fick klienten tillbaka den ÄLDRE, `OPEN`-baserade `reviewVersion` (kolumnen var oförändrad i databasen) - nästa `apply()`-anrops live-omräkning (som korrekt använder den NYA statusen `PENDING_APPLY`) matchade då ALDRIG detta gamla värde, och varje legitimt SAME_PERSON-flöde avvisades med ett falskt `VERSION_MISMATCH`. Fixen: `reviewVersion` räknas om och skrivs till databasen vid VARJE statusförändrande skrivning (`decide()` OCH `apply()`), inte bara den terminala. Generaliserad regel, se `CLAUDE.md`/"Datamodell- och skrivmönster" - gäller varje FRAMTIDA granskningskö med mer än en synlig fas.

**`apply()` gör en FULLSTÄNDIG, live-omkörning av generatorn för den specifika gruppen vid varje anrop, snarare än att punktkontrollera enskilda fält.** `loadAndRevalidate()`/`apply()` anropar `buildBoardPersonIdentityReviewCandidates()` på nytt, scopat till EXAKT (`brfId`, `candidatePersonKey`), och jämför HELA det nya resultatets fingerprint mot den lagrade. Detta är medvetet dyrare än att kontrollera "har personKey ändrats?"/"finns raden kvar?" var för sig, men garanterar att VARJE STEG 15-scenario (nytt `BoardMember` tillkommet, ett namn redigerat, ett dokument bytt) upptäcks automatiskt genom samma mekanism - inga separata, lätt-att-glömma punktkontroller krävs för varje ny typ av förändring som kan tänkas uppstå i framtiden.

**Server-side apply-guards är medvetet redundanta med fingerprint-kontrollen (belt-and-suspenders, inte duplicerad logik):** `apply()` kontrollerar EXPLICIT att samtliga berörda rader existerar, tillhör samma `brfId`, saknar en motstridig `personKey`, och att `computePersonKey(name)` för varje rads AKTUELLA namn fortfarande matchar `candidatePersonKey` - samtliga dessa skulle REDAN fångats indirekt av en fingerprint-avvikelse (eftersom alla dessa fält ingår i `evidenceSnapshot`), men kontrolleras ändå explicit som en andra, oberoende säkerhetsnivå eftersom sprintuppdraget uttryckligen krävde dem namngivna. Klienten kan ALDRIG skicka en egen `personKey` - inte bara konventionellt (DTO:n saknar fältet), utan strukturellt garanterat av den redan globalt konfigurerade `ValidationPipe({whitelist:true})` (`main.ts`), verifierat LIVE genom att skicka ett injicerat `personKey`-fält i en riktig request och bekräfta att det tystas bort innan det når service-lagret.

**Modellen återanvänder EXAKT samma arkitektur som den (namnkolliderande) TIDIGARE BRF-145:s `AddressSourceConflictReview`/`-AuditEvent`** (fingerprint/reviewVersion-stale-skydd, `supersededById`-självrelation, append-only audit-child, `decide()`-metoder namngivna per beslutstyp) - inget nytt, parallellt granskningsramverk byggdes. Skillnaden är uteslutande att SAME_PERSON här kräver en explicit, separat andra fas (`apply()`) eftersom den faktiska skrivningen (`BoardMember.personKey`) är mer känslig än en `AddressSourceConflictReview`-radens rent deklarativa beslut.
