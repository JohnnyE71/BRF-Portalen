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

### Import/apply medvetet INTE byggt

`BrfCandidate.candidateStatus = APPROVED` betyder ENDAST "en människa har
bedömt detta som en legitim ny förening" — koden skapar aldrig en `Brf`-
rad, varken vid godkännande, dubblett-länkning eller någon annan
granskningsåtgärd (verifierat med ett eget test:
`brf.count()` oförändrat efter `markDuplicate()`). En separat,
kontrollerad apply-fas som faktiskt skapar `Brf`-rader från godkända
kandidater är ett explicit FRAMTIDA steg, inte en del av BRF-019B.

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
