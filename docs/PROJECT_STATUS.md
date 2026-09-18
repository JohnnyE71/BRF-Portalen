# BRF-Portalen — Projektstatus

> SSOT för sprintstatus. Uppdatera efter varje sprint. Se [`CLAUDE.md`](../CLAUDE.md) för styrande
> semantik/mandat och [`ARCHITECTURE.md`](ARCHITECTURE.md) för den tekniska referensen.

## SPRINT BRF-147 (Annual Report Coverage Recovery) — baseline, gap-audit, quick-win-revision, riktad discovery-pilot (2026-09-18)

**Status: KLAR (analys/pilot).** "BRF-146" undveks medvetet - redan reserverat för en framtida, orelaterad Lantmäteriet-population (se `## Fysisk identitet` i CLAUDE.md). Mätte faktisk årsredovisningstäckning (prioritetsår 2025→2024→2023) och genomförde två kontrollerade discovery-pilots via den redan befintliga Enrichment Job Engine - INGEN ny discovery-/import-arkitektur byggdes.

**Baseline:** TOTAL_BRF=2609, ACTIVE_BRF=2607, TOTAL_DOCUMENTS=691 (alla ANNUAL_REPORT), UNIQUE_BRF_WITH_ANNUAL_REPORT=337. Prioritetsårstäckning: 2025=28 BRF (1,1 %), 2024=26 (1,0 %), 2023=36 (1,4 %) av aktiv population.

**Huvudfynd: 87 % av aktiv population (2270/2607) har INGEN årsredovisning av NÅGOT år.** 63 % (1634/2607) har ALDRIG haft en enda discovery-körning. **Kritiskt: endast 3,3 % (87/2607) av aktiv population har en känd `Brf.website` - och 86 av dessa 87 har REDAN körts genom discovery.** Flaskhalsen är alltså identitets-/webbadressupptäckt, inte otillräckliga discovery-försök mot redan kända källor. SvenskBRF (dominerande historisk källa) gav 0 kandidater för 2025/2024/2023 - bekräftar redan dokumenterad "uttömd för aktuella år"-status.

**Quick-win-revision:** 15 redan kända PENDING/ALLOWED-kandidater för 2025-2023 kördes genom den befintliga `fetch-preview`-dryrunen (`POST /document-inbox/:id/fetch-preview`, 0 skrivningar). 0/15 uppfyllde kraven för okontrollerad import - 6 korrekt BLOCKED (en kandidat visade sig peka på en Kronofogden-auktionshandling), 9 READY men kräver mänsklig visuell kontroll (skannad PDF, varav en - Furan 12 - visade sig vara ett extrastämmoprotokoll, inte en årsredovisning). **GO/NO-GO: NO-GO för auto-import** - samtliga 15 kvarstår PENDING i `/documents/inbox`.

**Discovery-pilot (2 körningar, 25 BRF, ~3,5 kr faktisk kostnad via `POST /enrichment-runs`):** Pilot A (15 BRF, diversifierat urval) + Pilot B (10 BRF, genuint aldrig körda). Resultat: 3 nya `Document`-rader (samtliga år 2020, SVENSKBRF), **0 nya dokument för 2025/2024/2023**. Extern sökning (Brave) gjorde 50 faktiska anrop över båda piloterna, fann 0 användbara kandidater för prioritetsår. **GO/NO-GO för större population: NO-GO** - pilotdata visar tydligt att gapet inte löses av fler discovery-försök mot samma källtyper utan känd webbadress.

**Integritet:** TOTAL_BRF oförändrat (2609) genom hela sprinten. 0 `(brfId, fileHash)`-dubbletter. Samtliga nya `Document` har spårbar `DocumentCandidate`-provenance. 0 destruktiva operationer.

**Databas/schema/API/Frontend:** Inga ändringar - uteslutande redan befintliga endpoints/tjänster användes.

**Tester:** Ingen kod ändrad - ingen ny testfil, ingen regressionsrisk.

**Browserverifiering:** Chrome-tillägget var inte anslutet - dokumenterat NOT_RUN, verifierat istället via riktiga API-anrop (`GET /brfs/:id`s `completeness`-svar bekräftat korrekt för ett nyimporterat men för gammalt dokument).

**Rekommenderat nästa steg:** En dedikerad, framtida sprint för webbadress-/identitetsupptäckt (t.ex. strukturerad `SEARCH`/`ExternalSourceCandidate`-baserad webbplatsupptäckt) är förutsättningen för att en framtida Annual Report-discoverypilot ska ge meningsfull yield. Operatör bör manuellt granska de 15 quick-win-kandidaterna i `/documents/inbox`. Utred varför `broker_site_enabled=false`.

Fullständig analys: `DOKUMENTATION.md` (2026-09-18, BRF-147).

---

## SPRINT BRF-145 (Board Person Identity Review) — Board Person Identity Review & Safe Resolution (2026-09-17)

**(Namnkollision: en TIDIGARE, helt orelaterad "BRF-145" om Address Source Conflict Review, fysisk identitet, 2026-09-15 - se den postens egen sektion längre ner.)**

**Status: KLAR.** Bygger granskningsflödet BRF-144 (samma dag) rekommenderade: ett spårbart, mänskligt beslut per REVIEW_REQUIRED-grupp (`SAME_PERSON`/`DIFFERENT_PERSONS`/`KEEP_SEPARATE_UNRESOLVED`/`REJECT_REVIEW`), en SEPARAT guardad apply-fas för SAME_PERSON, fullständigt fingerprint-baserat stale-skydd. Ingen försvagning av `computePersonKey`/identitetspolicyn.

**Ny modell:** `BoardPersonIdentityReview`/`BoardPersonIdentityReviewAuditEvent` (migration `20260928100000_brf145_board_person_identity_review`, rent additiv) - EXAKT samma mönster som den (namnkolliderande) TIDIGARE BRF-145:s `AddressSourceConflictReview`. `board-person-identity-review-generator.ts` återanvänder BRF-144:s `buildPersonKeyBackfillPlan()` OFÖRÄNDRAD för grupperingen. `board-person-identity-role-analysis.ts` klassificerar rollpar (ordförande/vice ordförande/kassör/sekreterare är formellt även ledamot - branschkonvention, ren analyskategori, ALDRIG en automatisk merge-regel).

**Fynd (verifierat mot samtliga 21 riktiga grupper):** reason-fördelningen var strukturellt binär - 3 grupper `SAME_YEAR_ROLE_CONFLICT` (samtliga `COMPATIBLE_ROLE_COMBINATION`), 18 grupper `DUPLICATE_SAME_YEAR_ROLE` (`POSSIBLE_DUPLICATE_EXTRACTION`, bekräftat via `fileHash`-jämförelse: INGA byte-identiska dubbletter, men överlappande räkenskapsårsspann över flera legitima dokumentuppladdningar) - **0 `TRUE_ROLE_CONFLICT`, 0 kontaktkonflikter** i den verkliga populationen.

**Statmaskin:** `OPEN` → (SAME_PERSON) → `PENDING_APPLY` → (separat, guardad `apply()`) → `RESOLVED`; övriga tre beslut går `OPEN`→`RESOLVED` direkt (redan sin egen resolution). EN gemensam suppression-mekanism (fingerprint mot senaste `RESOLVED`) realiserar STEG 13/14/21 utan särskiljande specialfall. `apply()` skriver UTESLUTANDE `BoardMember.personKey` - verifierat LIVE att en injicerad `personKey:"HACKED_VALUE"` i requesten helt ignoreras (`ValidationPipe({whitelist:true})`).

**Bugg upptäckt och fixad:** `reviewVersion` uppdaterades inte i databasen vid en statusövergång - gav ett falskt `VERSION_MISMATCH` för varje legitimt SAME_PERSON-flöde. Fixad (räknas om och persisteras vid varje statusövergång).

**Pilot + full reviewkö (LIVE):** samtliga 21 grupper synkade till kön (18 `OPEN` + 3 `RESOLVED`). Tre representativa grupper beslutade och applicerade (Granit Haxhijaj - multi-år, Lennart Jagemar - dokumentdublett, Lars Magnusson) - **9 `BoardMember.personKey` skrivna (750→759), 818→818 oförändrat.** 18 grupper lämnade MEDVETET `OPEN` för genuin mänsklig granskning (ingen bulk-approve, ingen auto-resolve).

**API:** `GET/POST /board-person-identity-reviews...` (lista, detalj, brf-scopad, fyra beslut, separat apply). **Frontend:** ny sida `/board-person-identity-review` ("Arbete"-navigationen), ny informativ banner på `/brf/[id]`s Styrelse-flik.

**Tester:** 45 nya backend-tester (4 nya sviter, rena + integration mot dev-DB). Hela backend-sviten: **309/309 sviter, 4118/4118 tester PASS** (0 regression mot BRF-144-baseline på 305/4073). `tsc`/`eslint` rena. Frontend: 116/116 PASS (oförändrat). Backend+frontend `npm run build` PASS (34 frontend-routes).

**Kända begränsningar:** **Browserverifiering kunde INTE genomföras** - Chrome-tillägget var inte anslutet i sessionen; verifierat istället via riktiga HTTP-anrop mot API:et (end-to-end, mot LIVE data) - INTE likvärdigt med en visuell DOM-verifiering. Ett förbefintligt, orelaterat `scripts\start.ps1`-miljöproblem observerades (konsekvent `exit 255` direkt efter `docker compose up -d`, troligen PowerShell 7:s `$PSNativeCommandUseErrorActionPreference`) - kringgått manuellt, skriptet självt rördes ALDRIG (utanför scope). Ett förbefintligt, orelaterat migrationsverktygsproblem (BRF-059:s utelämnade `CreateEnum` blockerar `prisma migrate dev`s shadow-db) kringgicks via `migrate diff --from-config-datasource` + manuell SQL + `migrate resolve --applied` - roten ej fixad (utanför scope).

**Rekommenderat nästa steg:** se `DOKUMENTATION.md` (2026-09-17, BRF-145 Board Person Identity Review) för fullständig analys, inklusive fyra konkreta uppföljningsförslag (browserverifiering, mänsklig granskning av de 18 kvarvarande, BRF-059-migrationsfix, `start.ps1`-krasch-utredning).

---

## SPRINT BRF-144 (Board Person Identity Audit) — Board Person Identity Audit & Safe personKey Backfill (2026-09-17)

**Status: KLAR.** Säker, plan→dry-run→GO/NO-GO→sharp-backfill av `BoardMember.personKey` för de 818 rader som fanns FÖRE BRF-142s migration (0/818 hade `personKey` vid sprintstart - dokumenterad, förväntad, ej en bugg). Ingen fuzzy matchning, ingen global persondatabas, `personKey` strikt BRF-scopad (se `CLAUDE.md`).

**Pre-flight:** C: hade 35,85 GB ledigt (över 25 GB-gränsen). Docker Desktop hade slutat svara (känd maskininstabilitet, BRF-056A/057-mönstret) - löst med den redan dokumenterade återställningsproceduren. Miljön konvergerade (efter två `restart.ps1`-övergångar med tillfälliga orphans, samma redan dokumenterade "inte graciöst men säkert"-beteende) till verifierat 1+1+0 innan kodarbetet startade.

**Ny, ren planner:** `backend/src/external-sources/board-person-key-backfill-planner.ts` (`buildPersonKeyBackfillPlan()`) grupperar per (`brfId`, `computePersonKey(name)`, redan befintlig funktion från BRF-142) och klassificerar i sex kategorier (SAFE_AUTO_BACKFILL/REVIEW_REQUIRED/AMBIGUOUS/INSUFFICIENT_IDENTITY/ALREADY_LINKED/EXCLUDED). Blockerare: samma år+olika roll, en literal duplicerad rad (samma år+roll, olika id), motstridig telefon/e-post, eller en redan satt men motstridig `personKey`. En hel grupp blockeras vid minsta signal - aldrig en partiell delmängd. SHA-256-fingerprint över den exakta SAFE-populationen ger stale-plan-skydd.

**Resultat (live, full population):** SAFE_AUTO_BACKFILL 750, REVIEW_REQUIRED 66 (21 grupper - 3 genuina samma-år-roll-konflikter, 18 sannolika dokumentdubbletter/samma räkenskapsår), EXCLUDED 2 (REJECTED-rader), 0 AMBIGUOUS, 0 INSUFFICIENT_IDENTITY. Dry-run reproducerbar (identiskt fingerprint vid omkörning). GO fattat - samtliga kriterier uppfyllda. Sharp run: **750 `personKey` skrivna i en transaktion**, `BoardMember`-totalen oförändrad (818→818). Idempotens BEVISAD (en riktig andra sharp-körning uppdaterade 0 rader). Stale-plan-skydd BEVISAT (ett försök med den ursprungliga plan-filen efter sharp run gav korrekt NO-GO, exit 1, 0 skrivningar).

**Bugg upptäckt och fixad (STEG 18):** de två dokumentbaserade skrivvägarna (`board-extraction.service.ts` äldre BRF-044-flöde, och `board-observation.service.ts`s `apply()` - det aktiva BRF-114/139A-flödet) satte ALDRIG `personKey` vid skapande - varje framtida ny årsredovisningsimport hade återskapat exakt samma gap. Fixad (samma konvention som `BoardContactService`) - se ny permanent regel i `CLAUDE.md`.

**Tester:** 24 nya enhetstester (planner, samtliga sprintuppdragets scenarier) + 2 nya assertions i befintliga integrationstester (bevisar write-path-fixen). Hela backend-sviten: **305/305 sviter, 4073/4073 tester PASS** (0 regression mot BRF-143-baseline på 304/4049). `tsc`/`eslint` rena på alla nya/ändrade filer. Frontend: 116/116 PASS (oförändrat, ingen frontend-kod ändrad). Live-verifiering mot Dalen nr 26 (`GET .../board-contact`): `boardMembers`/`personContacts` oförändrat 12/12, samtliga `personKey` nu populerade.

**Kända begränsningar:** 66 rader (7 unika BRF) förblir `personKey IS NULL`, klassade REVIEW_REQUIRED - inget nytt gransknings-UI byggt (dokumenterade som en explicit kvarstående population). De 18 "duplicate same year role"-grupperna pekar mot en trolig, separat dokumentdedupliceringsfråga (två `Document`-rader med samma `reportingYear`) - utanför scope, flaggad för framtiden.

**Rekommenderat nästa steg:** se `DOKUMENTATION.md` (2026-09-17, BRF-144 Board Person Identity Audit) för fullständig analys, inklusive de tre konkreta uppföljningsförslagen.

---

## SPRINT BRF-143 (Board Contact Quality) — Board Contact Quality, Deduplication & Primary Contact (2026-09-16)

**(Namnkollision: en tidigare, orelaterad "BRF-143" om Never-Attempted Street Address Population, 2026-09-14, fysisk identitet - se den postens egen sektion nedan.)**

**Status: KLAR.** Bygger direkt på BRF-142 (Board Member Contact Enrichment) utan att bygga om den: samma person grupperas nu över flera styrelseår via `personKey`, motstridig/duplicerad telefon/e-post upptäcks, en deterministisk "aktuell rad" väljs per person, och en enda, sammansatt funktion härleder BÅDE statusetiketten (VERIFIED/UNVERIFIED/CONFLICT/NO_CONTACT) och den primära kontaktuppgiften ur exakt samma logik - de kan strukturellt aldrig säga emot varandra. Ingen global persondatabas - `personKey`-matchning är strikt scopad till en enskild BRF.

**Ny modul, ingen ny migration:** `backend/src/external-sources/board-member-person-contact.ts` (`effectivePersonKey()`, `groupBoardMembersByPerson()`, `selectCurrentBoardMemberRow()`, `collectContactCandidates()`, `analyzeContactCandidates()`, `buildPersonBoardViews()`) - allt härlett, i minnet, av redan hämtade `BoardMember`-rader inuti `BoardContactService.listForBrf()`. Noll nya databasfrågor, noll ny persistent state.

**"Aktuell rad"-val (kärnregel):** en explicit, numerisk tiering där verifieringsstatus × aktiv mandatperiod-förekomst ALLTID dominerar över rått datum/år - ett år får aldrig ensamt göra en gammal eller osäker post "aktuell".

**API:** `GET /brfs/:brfId/board-contact` fick ett nytt responsfält `personContacts: PersonBoardView[]`. Inga nya endpoints, inga brytande ändringar. Den befintliga `POST /board-members/:id/manual-contact` (BRF-142) verifierad oförändrad - dess effekt propagerar korrekt till nästa `listForBrf()`-anrops `personContacts`.

**Frontend:** ny "Personer"-sektion i Kontakt-flikens `BoardContactCard` - ett kort per person med statusbadge, primärt värde (när entydigt), samtliga motstridiga värden explicit listade vid CONFLICT (aldrig bara ordet "CONFLICT"), och historiska rader åtkomliga via en "Visa historik"-växel.

**Tester:** 27 nya backend-tester (25 enhet + 2 integration mot riktig dev-databas). Hela backend-sviten: **304/304 sviter, 4049/4049 tester PASS** (0 regression mot BRF-142-baseline på 302/4022). `tsc`/`eslint` rena. Frontend: 116/116 PASS (oförändrat). Live-verifiering mot Dalen nr 26 via riktiga HTTP-anrop + renderad browserkontroll (testpersonens kort synligt i "Personer"-sektionen, 0 konsolfel) - testdata raderad efteråt (`Styrelse (12)`/`Kontakt (4)` bekräftat oförändrat).

**Kända begränsningar:** samma `personKey`-bakfyllningsbegränsning som BRF-142. Person-/kontaktvyn beräknas på nytt vid varje anrop (ingen cache) - ingen prestandaeffekt observerad i dagens datavolym. Inga sälj-/prospekterings-/CRM-funktioner byggda (uttryckligen utanför scope).

**Rekommenderat nästa steg:** inget kvarstående. Se `DOKUMENTATION.md` (2026-09-16, BRF-143 Board Contact Quality) för fullständig analys.

---

## SPRINT BRF-142 (Board Member Contact Enrichment) — Board Member Contact Enrichment & Manual Person Search (2026-09-16)

**(Namnkollision: en tidigare, orelaterad "BRF-142" om BRF Detail Tabbed Workspace samma dag - se den postens egen sektion nedan.)**

**Status: KLAR.** Säker, spårbar modell för styrelsepersoners telefon/e-post: en stabil personidentitet inom en BRF (`personKey`), en kontaktuppgifts EGEN proveniens när den skiljer sig från radens ursprungliga källa, och manuella (aldrig automatiserade) genvägar till Hitta.se/Mrkoll.se.

**Inventering (STEG 0-1) visade en redan mycket komplett grund:** `BoardMember` hade sedan tidigare (BRF-015/016/021C/044-051/093/114/139A) namn/roll/telefon/e-post/mandatperiod/full proveniens/gransknings-/apply-grind, och `BoardContactService.runSearch()` en redan fungerande automatisk webbdiscovery (review-före-canonical redan strukturellt garanterad). Ingen parallell gransknings-/observationsmodell byggdes - de genuina luckorna var smalare: personidentitet, kontaktprovenance vid manuell tillägg, och manuella söklänkar.

**Datamodell:** additiv migration `20260928090000_board_member_contact_provenance` - `BoardMember.personKey` (normaliserad namnnyckel, `computePersonKey()`) + sex `contact*`-fält (ny enum `ContactAcquisitionMethod`: AUTOMATIC_PUBLIC_ROLE_SOURCE/MANUAL_EXTERNAL_LOOKUP/MANUAL_ENTRY). `prisma migrate dev`s shadow-databas var redan trasig (känt, orelaterat - `BrfEnrichmentRunStatus`); migrationen applicerades via `db execute` + `migrate resolve --applied`, `migrate status` bekräftar schema up to date.

**STEG 9-11 källinventering (live, före kod):** Hitta.se har en stabil GET-söklänk (`/sök?vad=`). Mrkoll.se:s formulär är POST-only (`/requestSearch/`) - ingen stabil GET-URL finns, länken går därför till startsidan (aldrig en gissad URL). Sökunderlaget (STEG 10/11) läser UTESLUTANDE VERIFIED fysisk Lantmäteriet-adress eller kommun - `Brf.correspondence*` är arkitektoniskt frånvarande ur den funktionens scope (samma princip som BRF-141).

**Genuin regression hittad och fixad:** samma dags "BRF Detail Tabbed Workspace"-sprint hade av misstag gjort styrelserostern (namn/roll/telefon/e-post) helt oåtkomlig i den nya flikstrukturen. Fixad via en ny, symmetrisk `hideContacts`-prop på `BoardContactCard` - Styrelse-fliken visar nu rostern, Kontakt-fliken är oförändrad.

**Tester:** 28 nya backend-tester. Hela backend-sviten: **302/302 sviter, 4022/4022 tester PASS** (0 regression mot BRF-141-baseline). `tsc`/`eslint` rena. Frontend: 116/116 PASS. Fullständig, interaktiv browserverifiering mot Dalen nr 26 (STEG 20): `Styrelse (12)` oförändrat, Från/Till korrekt för alla 12 årsredovisningsrader, en levande manuell testperson bekräftade hela flödet (sökgenvägar med rätt adress, "Lägg till kontakt" med korrekt Metod/Källa-visning) - raderad efteråt, 0 konsolfel.

**Kända begränsningar:** `personKey` backfylls inte för äldre rader (beräknas framåt, ingen bakåtfyllningsskript). Manuell kontakt targetar alltid en redan synlig, specifik rad - ingen fri personKey-baserad matchning.

**Rekommenderat nästa steg:** inget kvarstående. Se `DOKUMENTATION.md` (2026-09-16, BRF-142 Board Member Contact Enrichment) för fullständig analys.

---

## SPRINT BRF-141 — External Register Data Workspace (2026-09-16)

**Status: KLAR.** Ny, ren läsvy - fliken "Registerdata" på BRF-detaljsidan - visar redan lagrad källdata från Bolagsverket/SCB/Lantmäteriet, skild från Översiktens bearbetade canonical-vy. Ingen ny extern datainsamling, ingen mutation, ingen ny resolver.

**Återanvändning framför nybygge:** Bolagsverket-data fanns redan i `GET /brfs/:id`s svar. Lantmäteriet/fysisk identitet återanvänder `PhysicalIdentityPersistenceService.getStored()` rakt av (redan komplett, redan read-only). Endast SCB krävde en ny, minimal query (`ScbContactPreviewItem.findFirst({ where: { brfId } })`, eftersom relationen medvetet saknar en FK sedan SCB-BRF-146).

**Nytt endpoint:** `GET /brfs/:id/register-data` - en samlad, källorienterad DTO, 0 externa nätverksanrop.

**Kärnprincip, strukturellt bevisad:** en registrerad/postal adress (Bolagsverket) och en fysisk byggnadsadress (Lantmäteriet) jämförs ALDRIG mot varandra - `comparison.correspondenceAddress` jämför uteslutande `Brf` mot Bolagsverket; Lantmäteriets adress skickas aldrig in i jämförelsefunktionen, vilket gör en felaktig jämförelse arkitektoniskt omöjlig. Verifierat med ett dedikerat test (identisk boxadress hos Bolagsverket + en riktig, annorlunda fysisk Lantmäteriet-adress ⇒ `OVERENSSTAMMER`, ingen falsk konflikt).

**Processincident, löst under sprinten:** den övervakade backend-watch-processen slutade svara efter implementationen. Diagnostiserad INNAN återställning: en ren `nest start`-körning i förgrunden lyckades utan fel, vilket bevisade att den nya modulwiringen var korrekt och kraschen var en transient drift-instabilitet (redan känd klass av problem), inte ett kodfel. Återställd via `scripts\restart.ps1` - 1+1+0 verifierat efteråt.

**Tester:** 9 nya integrationstester PASS, `src/brf` 53/53/681/681 PASS. Hela backend-sviten omkörd efter restart: 298/298 sviter, 3997/3997 tester PASS (0 fel). `tsc`/`eslint` rena (omkört efter restart). Frontend 116/116 PASS. Fullständig browserverifiering mot Dalen nr 26.

**Kända begränsningar:** SCB-sektionen visar data endast för BRF vars kommun redan haft en SCB-kontaktkörning. "Visa på karta"-länken i Lantmäteriet-sektionen ej inkopplad (kräver en callback-prop, litet uppföljningsarbete).

**Rekommenderat nästa steg:** koppla in "Visa på karta"-länken. Se `DOKUMENTATION.md` (2026-09-16, BRF-141) och `docs/ARCHITECTURE.md` (`## BRF-141`) för fullständig analys.

---

## SPRINT BRF-140 (Building Image Discovery) — Building Image Discovery & Street View Fallback (2026-09-16)

**Status: KLAR.** (Namnkollision: en tidigare, orelaterad "BRF-140" om Physical Identity samma dag - se den postens egen sektion nedan.)

**Bakgrund:** `BrfBuildingImageCard` hade sedan BRF-116F redan en fungerande OWN/STREET_VIEW/NONE-prioritetslogik, men `images`-propen var hårdkodad `[]` - ingen väg fanns för att faktiskt hitta en godkänd bild i redan importerade dokument.

**Kärnteknik (bekräftad empiriskt FÖRE kodskrivning):** `pdfjs-dist` kan extrahera INBÄDDADE rasterbilder (till skillnad från den redan befintliga helsidesrastreringen för OCR) via `page.getOperatorList()` + `OPS.paintImageXObject` + `page.objs.get()` - redan avkodad pixeldata, ingen ny JPEG-avkodning. Detta valdes uttryckligen framför helsidesrastrering eftersom en hel sida alltid har samma dimensioner oavsett innehåll, vilket gör storleksbaserad deterministisk filtrering (STEG 6/7) meningslös.

**Deterministisk klassificering (`building-image-classifier.ts`, INGEN AI):** fem regler i strikt ordning (TINY_IMAGE/EXTREME_ASPECT_RATIO/MOSTLY_WHITE_LOW_VARIANCE/LOW_COLOR_VARIANCE/textbaserad LIKELY vs POSSIBLE). Ärlig, dokumenterad gräns: pixelstatistik kan bevisa att något ÄR ett fotografi men aldrig VAD det föreställer - `POSSIBLE_BUILDING` betyder "riktigt foto, okänt motiv", aldrig en gissning.

**Nytt granskningsflöde:** `BuildingImageCandidate` (`PENDING/APPROVED/REJECTED/DEFERRED/REPLACED`) - enklare än physical identity-mönstren (ingen fingerprint/reviewVersion behövs, kandidatens data är fryst vid skapande). `approve()` har explicit ersättningsskydd (HTTP 409 `ALREADY_APPROVED` om en annan kandidat redan är godkänd, kräver `replaceExisting: true`).

**Fynd under pilotkörning, fixat:** en telemetribugg där `pageCount` visade en potentiellt `null` DB-kolumn istället för PDF:ens faktiska sidantal - upptäckt via ett genuint 44-sidigt, aldrig OCR-kört, helt skannat pilotdokument.

**Skarpt resultat:** en riktig `APPROVED`-rad för Bostadsrättsföreningen Dalen nr 26 (årsredovisningens omslagsfoto), godkänd live under sprintens egen browserverifiering. Pilotkörning mot 8 riktiga dokument, 149 bilder upptäckta totalt, dedupe bekräftat fungerande.

**Tester:** 19 nya enhetstester (klassificerare) + 8 regressionstester (StorageProvider) PASS. Hela backend-sviten: 297/297 sviter, 3988/3988 tester PASS (+1 svit/+19 tester mot baseline, 0 regression). `tsc`/`eslint` rena. Frontend 116/116 PASS (oförändrat). Fullständig interaktiv browserverifiering av godkänn/avvisa/skjut upp/ersättningsbekräftelse mot Dalen.

**Kända begränsningar:** ingen objektdetektion - klassificeraren kan inte skilja ett foto av en byggnad från ett foto av en person. Ingen syntetisk PDF-fixture för embedded-extraktion (kompenserat med live pilotkörning).

**Rekommenderat nästa steg:** inget kvarstående kodarbete. Se `DOKUMENTATION.md` (2026-09-16, BRF-140 Building Image Discovery) och `docs/ARCHITECTURE.md` (`## BRF-140 (Building Image Discovery)`) för fullständig analys och API-kontrakt.

---

## SPRINT BRF-139A — Board Member Term Dates (2026-09-16)

**Status: KLAR.** Styrelseextraktion för Bostadsrättsföreningen Dalen nr 26 visade att årsredovisningens Från/Till/Notering-tabell aldrig nådde review-UI eller `BoardMember`, trots att modell och extraktionslogik (BRF-120D) redan fanns.

**Rotorsak:** `board-observation.service.ts` (persistenssteget mellan `ExtractedFinding` och `BoardMember`) uteslöt `startDate`/`endDate`/`note` helt - data extraherades korrekt men kastades tyst bort. Ingen ny modell, ingen migration - trådade endast igenom befintliga fält (`BoardMember.startDate/endDate/note`, `BoardObservation.startDate/endDate/periodNote`) genom `apply()`, API-DTO:t (`BoardOverrideDto`) och frontend (`DocumentBoardReviewCard.tsx`/`api.ts`).

**Nyckelmönster:** en `in`-baserad (inte `??`) effective-value-beräkning i `apply()` för att skilja "override satt till `null`" (rensa fältet) från "override utelämnat" (rör inte fältet).

**Dalen nr 26 - skarpt acceptanstest:** 13 pre-fix `ExtractedFinding`-rader (0 `BoardMember`/`ExtractedFindingReview` kopplade) raderades och extraktionen kördes om. 12 medlemmar + 1 exkluderad (Daniel Krans, Lekmannarevisor) återskapades. **11 av 12 personers Från/Till/Notering matchade facit exakt.** Ett avvikande fall (Johnny Eskilsson: extraherat 2012-05-30 vs. facit 2011-05-30) verifierades mot källtexten (PDF-textlager, ingen OCR-osäkerhet) - dokumentet säger otvetydigt 2012-05-30. Medvetet EJ korrigerat i kod (STOPPREGEL: extrahera aldrig mot en förväntan) - synligt i canonical data för mänsklig granskning via befintlig override-funktion. Skarp apply genomförd: 12 nya `BoardMember`-rader, verifierade fält-för-fält mot databasen och visuellt i Styrelse-fliken.

**Tester:** `src/board-extraction` 20/20 sviter, 366/366 PASS (+5 nya). Hela backend-sviten: 296/296 sviter, 3969/3969 tester PASS (0 fel). Frontend: 116/116 node-tester PASS (oförändrat). `tsc`/`eslint` rena.

**Kända begränsningar:** "endast Till"/"notering saknas" testas inte som separata wiring-lagertester (redan uttömmande täckta på extraktornivå, fälten är oberoende i wiring-fixen). Johnny Eskilssons datum väntar på ett eventuellt mänskligt override-beslut.

**Rekommenderat nästa steg:** inget kvarstående kodarbete. Se `DOKUMENTATION.md` (2026-09-16, BRF-139A) för fullständig analys.

---

## SPRINT BRF-142 — BRF Detail Tabbed Workspace (2026-09-16)

**Status: KLAR.** BRF-detaljsidan (`/brf/[id]`) byggdes om från en lång scrollbar sida med ankarnavigation (BRF-116B) till en riktig flikbaserad arbetsyta - endast vald fliks innehåll visas, Översikt är en kompakt sammanfattning (default), 10 flikar totalt.

**Viktigt fynd under inventeringen:** "Fysisk identitet"-sektionen (BRF-129/133s granskningsflöden) var strukturellt HELT OÅTKOMLIG - fanns i koden men saknades i navigationen, och renderade blankt när tom. Nu en egen, alltid öppningsbar flik med ett explicit tomläge.

**Genomfört:** ny, central flikmodell (`brf-detail-tabs.ts`, ren + 11 nya tester), ny tillgänglig flikbar (`BrfDetailTabs.tsx`, ersätter `BrfSectionNav.tsx`). Counts i fliknamn (`"Dokument (3)"`) härledda ur REDAN BEFINTLIG frontend-data - inga nya backend-endpoints (fyra komponenter fick en minimal, additiv count-callback för sin redan hämtade data). `?tab=`-query-parameter är den enda sanningen för aktiv flik (`useSearchParams`/`useRouter`); gammal `#sektion-X`-länk konverteras automatiskt; ogiltig `tab` faller säkert tillbaka till Översikt; varje flikbyte är ett eget steg i webbläsarhistoriken (push, inte replace).

**Verifiering (browser, både dev och produktion):** eftersom sprinten introducerade en NY `useSearchParams()`-användning testades den, enligt den permanenta Next 16.3.2/Turbopack-försiktighetsregeln, BÅDE i Turbopack-dev OCH i en fristående produktionsbuild (`npm run build` gav ingen Suspense-varning). Verifierat mot en datarik BRF (Masthugget) och en datafattig BRF (Bonum Bostadsrättsförening Guldmyntet) - counts, tomlägen, deep-linking, legacy-hash-kompatibilitet, browser-historik och samtliga befintliga actions/provenance (inkl. en riktig BRF-141-granskning med bevarad audit-historik) bekräftat fungerande. 0 konsolfel/hydreringsproblem.

**Tester:** frontend node-tester 116/116 PASS (+11 nya). `tsc` rent. `eslint` oförändrad baseline (5 problem, redan kända, orelaterade).

**Kända begränsningar:** en flikcount för Kontakt/Webbplats & källor/Fysisk identitet blir känd först efter att fliken besökts minst en gång under sessionen (lazy-laddning, medvetet - ingen data-fetching-omdesign). Fyra sektioner behåller en mindre, redundant hopfällningsbar rubrik-chrome inuti sin flik (delad, oförändrad komponent).

**Rekommenderat nästa steg:** inget kvarstående. Se `DOKUMENTATION.md` (2026-09-16, BRF-142) för fullständig analys.

---

## SPRINT BRF-141 — Physical Identity Review Reverification & Safe Resolution (2026-09-16)

**Status: KLAR** (3 sharp KEEP_CURRENT utförda, 0 sharp APPROVE_PROPOSED - av dokumenterade, tekniska skäl. Namnkollision med en tidigare, orelaterad "BRF-141" från 2026-09-14 - se DOKUMENTATION.md för disambiguering).

**Mål:** riktad reverification av BRF-140s 44 AMBIGUOUS_MAPPING-fall (Spår A), KEEP_CURRENT-beslut för entydiga PROPERTY_COUNT_DECREASED-fall (Spår B, max 3), och hantering av de 2 STALE-fallen (Spår C).

**KRITISKT, OPLANERAT FYND (STEG 4, 5 representativa reverification-tester):** (1) `recordBlockedChange()`s fingerprint-dedupe döljer tyst en `registerenhetId`-förbättring, eftersom fältet medvetet exkluderats ur fingerprint-hashen (BRF-140) - 2 av 3 testade ADDRESS_BASED-mål fick INGEN uppdaterad review trots en fräsch, korrekt resolve(). (2) Den registerenhetsbaserade reverification-vägen saknar BRF-142s reconciliation-skydd - ett test (Doktor Lindh) fick perfekt Tier 2-matchning men en genuin fastighetsminskning, korrekt STOPPAD av BRF-140s `PROPERTY_COUNT_DECREASED`-skydd (bevisar att skyddet fungerar generellt, även för en helt ny kodväg). **Beslut: bred reverification av samtliga 44 STOPPADES** per sprintuppdragets egen STEG 4-regel - en bred körning hade till stor del varit verkningslös och förbrukat verklig Lantmäteriet-kvot utan motsvarande nytta.

**Spår B genomfört:** samtliga 15 PROPERTY_COUNT_DECREASED-fall visade IDENTISKT rotmönster (`ADDRESS_RESOLUTION_ONLY_ONE_PROPERTY`, BRF-142s redan kända, framåt-fixade fynd). 3 sharp KEEP_CURRENT-beslut (Masthugget, Delsjövägen, Seglaren) via riktiga HTTP-anrop - fullständigt verifierat: 0 canonical-skrivningar (identiska `updatedAt`/radantal).

**Spår C genomfört:** de 2 STALE-fallen (Valåsdalen, Vita Fläcken - troligen orsakade av BRF-139s dokumenterade oavsiktliga skrivningar) reverifierade korrekt till fräscha `STRUCTURAL_CHANGE`-reviews, förblir dock `AMBIGUOUS_MAPPING`.

**SAFE_TO_APPLY-pilot: 0 utförda** - inget reverifierat mål kvalificerade sig. BRF-140s transaktionella apply kvarstår overifierad mot en riktig BRF.

**Verifiering:** `src/physical-address` 33/33/393/393 PASS (körd efter all live reverification). `tsc` rent. Ingen ny produktionskod skrevs - ren orkestrering via befintliga CLI:er/API. TOTAL_BRF (2609) och samtliga fysisk identitet-räknare verifierat bit-för-bit oförändrade.

**Rekommenderat nästa steg:** en dedikerad framtida sprint bör besluta ETT av: (A) en ny, explicit "tvinga fram fräscht förslag"-åtgärd per objekt som kringgår dedupe för just detta syfte, eller (B) utvidga BRF-142s reconciliation till registerenhetsvägen. Se `DOKUMENTATION.md` (2026-09-16, BRF-141) för fullständig analys.

---

## SPRINT BRF-140 — Transactional Physical Identity Review Apply & Multi-Property Persistence Fix (2026-09-16)

**Status: KLAR** (0 sharp approve, av dokumenterade säkerhetsskäl - se nedan; båda de fixade buggarna bevisat korrekta via syntetiska tester).

**Bakgrund:** BRF-139 slutade PARTIAL efter att ha upptäckt (Problem A) att `approve()`s post-write-fingerprintkontroll är en DETEKTERING, inte en TRANSAKTIONSSPÄRR - en missmatch rapporterades men skrivningen skedde ändå (4 av 5 verkliga försök), och (Problem B) att byggnad-till-fastighet-matchningen tappar ALLA byggnader tyst för en BRF med 2+ fastigheter utan exakt Lantmäteriet-objektid-träff (46 av 61, 75 %, av kön).

**Problem A löst:** `PhysicalIdentityPersistenceService` refaktorerad kring en `PrismaClientLike`-typ (`PrismaService | Prisma.TransactionClient`) - den delade skriv-kärnan tar nu klienten som parameter, vilket låter en ny `applyPreResolvedInTransaction()` delta i `approve()`s EGEN `$transaction()`. Apply → läs tillbaka (samma `tx`) → fingerprint-jämförelse → status→APPROVED sker nu i EN commit-boundary. Två typade fel (`PhysicalIdentityMappingConflictError`/`PhysicalIdentityFingerprintMismatchError`) kastas INUTI transaktionen - Prisma rullar tillbaka HELT. Live-bevisat via ett rollback-test: en simulerad mismatch ger `updatedAt` byte-för-byte oförändrad och review-status kvar OPEN.

**Problem B löst:** ny, ren `matchBuildingsToProperties()` (`building-property-matching.ts`, 10 tester) - Tier 1 (exakt objectId), Tier 3 (exakt en fastighet totalt, den redan beprövade fallbacken), Tier 2 (NY: en `registerenhetId`, redan tillgänglig men tidigare bortkastad i `lantmateriet-property-lookup.ts`, nu trädd igenom hela kedjan och EXPLICIT exkluderad från fingerprint-hashen) - använd ENDAST när exakt en fastighet i förslaget bär den. Gissar aldrig; returnerar alltid en fullständig `unresolvedBuildingIds`-lista. Strikt läge (`applyPreResolvedInTransaction()`, ENDAST review-approve) kastar `MAPPING_CONFLICT` FÖRE första skrivning vid minsta tvetydighet; tolerant läge (alla BEFINTLIGA anropare) oförändrat.

**Eget fynd under implementationen (fixat innan det kunde påverka riktig data):** `computeIdentityFingerprint()` hashade `building.propertyObjectId` verbatim - en lagrad identitet rapporterar den FK-baserade fastighetskopplingen, ett nyss föreslaget (aldrig persisterat) resultat rapporterar Lantmäteriets RÅA relation - två saklikt identiska identiteter fick olika fingeravtryck vid Tier 2-matchning. Fixat genom normalisering före hashning. Explicit bevisat att detta är en no-op för samtliga redan lagrade `currentFingerprint`-värden (STALE-skyddet för de 67 befintliga review-raderna är opåverkat).

**Nytt, kompletterande pre-write-skydd (STEG 7):** `validatePreWrite()` (`physical-identity-pre-write-validation.ts`) - ENDAST i strikt läge - avvisar dubblerade fastighets-id, 2+ huvudbyggnader på samma fastighet, och saknad `addressSource`-proveniens, FÖRE första skrivning.

**Matris (STEG 13) A-J samtliga täckta:** attributändring, byggnadstillägg, multi-property (exakt ID och Tier 2), tvetydig delad registerenhetId (⇒ `MAPPING_CONFLICT`), ny fastighet tillagd, byggnad flyttad mellan fastigheter. Idempotens och proveniensbevarande explicit testade.

**KRITISKT SÄKERHETSFYND (STEG 18/19, upptäckt INNAN någon sharp approve gjordes):** en ny, read-only preflight (`classifyApplyReadiness()` + CLI) klassificerade samtliga 61 OPEN STRUCTURAL_CHANGE mot LIVE data: initialt 15 "SAFE_TO_APPLY". Manuell inspektion visade att SAMTLIGA 15 föreslog att MINSKA fastighetsantalet (t.ex. Bostadsrättsföreningen Masthugget 9→1) - exakt BRF-142s redan dokumenterade "16 falska PROPERTY_REMOVED"-mönster och BRF-139s egen observation om "15 fastighetsreducerings-fall". Preflighten utökades OMEDELBART med en ny `PROPERTY_COUNT_DECREASED`-kategori (aldrig SAFE_TO_APPLY) innan något godkändes. **Slutresultat: 0 SAFE_TO_APPLY, 15 PROPERTY_COUNT_DECREASED (kräver `keepCurrent()`), 44 AMBIGUOUS_MAPPING (saknar `registerenhetId` i äldre, pre-BRF-140 proposedSnapshots - kräver en ny reverification-omkörning), 2 STALE.**

**Sharp pilot: 0 av 61 kandidater uppfyllde alla säkerhetskriterier ⇒ 0 sharp approve gjorda.** Ett giltigt, avsiktligt säkert utfall (max 3 är ett tak, inget krav).

**Verifiering:** `src/physical-address` 33/33 sviter, 392/392 tester PASS. Hela backend-sviten: 294 sviter/3949 tester, 1 flaky/orelaterat fel (`scb-combined-discovery`, bekräftat 14/14 PASS isolerat). `tsc` rent. TOTAL_BRF (2609), VERIFIED/CANDIDATE/CONFLICT/UNRESOLVED (1334/45/88/54) och review-kön (64 OPEN/1 REJECTED/1 STALE/1 SUPERSEDED) verifierat bit-för-bit oförändrade - 0 canonical-skrivningar denna sprint.

**Rekommenderat nästa steg:** en riktad reverification-omkörning av BRF-132s register-unit-baserade runner (redan Tier 2-kompatibel) mot de 44 AMBIGUOUS_MAPPING-fallens BRF:er, för att generera färska förslag och möjliggöra en första, verklig sharp-pilot-verifiering. Parallellt: formella `keepCurrent()`-beslut för de 15 PROPERTY_COUNT_DECREASED-fallen. Se `DOKUMENTATION.md` (2026-09-16, BRF-140) och `docs/ARCHITECTURE.md` (`## BRF-140`) för fullständig analys.

---

## SPRINT BRF-139 — Physical Identity Review Resolution Policy & Queue Processing (2026-09-16)

**Status: PARTIAL.** Huvudmålet (reject-loop-policy) är fullt löst och verifierat. Pilotfasen avslöjade dock en allvarlig, pre-existerande bugg i den befintliga `approve()`-vägen som gör merparten av kön icke-godkännbar idag - se nedan.

**Terminal status/baseline:** BRF-131-138 verifierade KLAR. Live-bekräftat via `getEligibilitySummary()`: ADDRESS_BASED 50 raw/0 effective, REGISTER_UNIT_BASED 15 raw/0 effective - identiskt med BRF-138s slutläge. **TOTAL_BRF hade ökat 2153→2609** sedan förra sprinten (456 nya, legitima Brf via två `BrfBulkApprovalRun`-körningar kl. 04:27 samma morgon - bl.a. de 61 Ale-kandidater SCB-BRF-146 identifierade dagen innan - helt orelaterat till fysisk identitet). Review-baseline (dynamiskt mätt): 66 OPEN (48 STRUCTURAL_CHANGE + 3 IDENTITY_CONFLICT ADDRESS, 15 STRUCTURAL_CHANGE REGISTER_UNIT), 1 SUPERSEDED, 0 STALE/REJECTED/APPROVED.

**Reject-loop bevisad och fixad:** ett reproducerande test visade att `recordBlockedChange()`s OPEN-only dedupe-sökning skapade ett NYTT, identiskt granskningsobjekt efter ett `KEEP_CURRENT`→REJECTED-beslut. Fix: kontrollera nu (när inget OPEN finns) om exakt (brfId, verificationMode, classification, currentFingerprint, proposedFingerprint) redan REJECTED - om ja, suppressa tyst (ingen ny OPEN, ingen skrivning, en append-only audit-händelse på det befintliga objektet). Mode-/classification-/fingerprint-isolering verifierad separat (8 nya tester). Ingen schemaändring - återanvänder `AuditEvent.applyResult`s fria textfält.

**IDENTITY_CONFLICT-policy:** samtliga 3 verkliga fall inventerade - alla är "ny upplösning gav CANDIDATE/UNRESOLVED, degraderingsskyddet skulle ändå blockera" - ingen kräver arbitrary merge, ingen ny status behövdes.

**Verklig pilot:** 1 KEEP_CURRENT (Björcksgatan 1937 - förslaget innehöll bara 1 av 4 kända fastigheter, det historiska BRF-142-mönstret). 4 APPROVE_PROPOSED-försök på rena byggnadstillägg - samtliga misslyckades (1 STALE, 3 APPLY_REJECTED).

**KRITISKT FYND:** `approve()`s post-write-fingerprintkontroll förhindrar INTE en redan skedd skrivning vid missmatch - samtliga 4 misslyckade försök skrev ändå till canonical `BrfPhysicalAddress`/`BrfProperty`/`BrfBuilding` (bekräftat via `updated_at`), trots att svaret sa "objektet förblir OPEN". Rotorsak till själva missmatchen (för flerfastighets-fall) identifierad: byggnad-till-fastighet-matchningen i `applyResolved()` kräver antingen exakt objekt-ID-träff (sällsynt, olika Lantmäteriet-namnrymder) eller EXAKT EN fastighet - för 2+ fastigheter utan exakt träff (dokumenterad NORMAL, inte undantag) tappas ALLA föreslagna byggnader tyst. **Kvantifierat: 46 av 61 (75 %) kvarvarande OPEN STRUCTURAL_CHANGE har detta problem.** Databasintegritet ändå intakt: alla 5 berörda BRF fortsatt VERIFIED, 0 fastigheter förlorade, byggnadsantal aldrig under utgångsläget.

**Verifiering:** backend 293/293/3935/3935 PASS (+8 nya), frontend 105/105 node-test PASS (+3 nya). `tsc`/`eslint` rena. TOTAL_BRF och samtliga statusräknare oförändrade utöver de avsedda/beskrivna review- och attributförändringarna.

**Rekommenderat nästa steg:** HÖGSTA PRIORITET - en dedikerad sprint som fixar `approve()`/`applyPreResolved()`s rollback-brist och byggnadsmatchningsluckan (blockerar 75 % av kön). Fram till dess: undvik `APPROVE_PROPOSED` för flerfastighets-STRUCTURAL_CHANGE. Se `DOKUMENTATION.md` (2026-09-16, BRF-139) för fullständig analys.

---

## SPRINT SCB-BRF-146 — Municipality Scope & Canonical BRF Matching Fix (2026-09-15)

**Status: KLAR.** Utredde en misstänkt bugg på `/brfs/population/contacts` (kommunen Ale visade ~50 poster, de flesta "Ingen BRF", några verkade tillhöra fel kommun) - bevisade exakt rotorsak innan något ändrades.

**Central korrigering av sprintuppdragets egen premiss:** en RIKTIG, samma dags Ale-körning (62 poster, 1 matchad, 61 "Ingen BRF") kunde inspekteras direkt i databasen. **0 fel-kommun-poster fanns i den faktiskt persisterade datan** - samtliga 62 namn är genuint Ale-lokaliserade orter (Nol, Surte, Bohus, Älvängen). **Matchningen var REDAN strikt organisationsnummer-baserad** (aldrig namn) - de 61 "Ingen BRF"-fallen har verifierat 0/61 en canonical BRF-post alls (en genuin täckningslucka, inte en matchningsbugg).

**Verklig, bevisad defekt (frontend):** `openRun()` i `contacts/page.tsx` rensade ENDAST `items` om målet inte var COMPLETED - att öppna en redan avslutad historisk körning kunde lämna en TIDIGARE körnings rader synliga under den nya rubriken tills en separat effekt hann ersätta dem. Fixat: rensar nu alltid omedelbart. En andra brist: kommunbyte i dropdownen rensade aldrig `run`/`items`/`selected` - fixat med ny `handleMunicipalityChange()`.

**Förebyggande härdningar (0 aktiva fall idag, men explicit efterfrågade skyddsgrindar):** nytt fält `matchStatus` (`MATCHED`/`NO_BRF`/`MUNICIPALITY_CONFLICT`/`DUPLICATE_ORG_NUMBER`) på `ScbContactPreviewItem` - ett org.nr som matchar en Brf i FEL kommun blockeras nu explicit från import (0/169 historiska fall hade detta), och en org.nr-dubblett i canonical `Brf` väljs aldrig tyst (0 dubbletter finns idag). Nytt fält `foreignMunicipalityCount` på `ScbContactPreviewRun` - en SCB-post vars EGEN kommunkod avviker från den efterfrågade exkluderas helt (defense-in-depth, 0 observerade fall). Import-vägen var redan vattentät mot en manipulerad klient-request (verifierat live: ett item-id från fel run gav `{"items":[]}`).

**Historisk impact:** samtliga 300 existerande preview-poster kontrollerade - 0/169 matchningar hade en kommun-konflikt, 0 dubbletter av org.nr i canonical `Brf` (2153/2153 unika, giltiga). Ingen tidigare felaktig import hittades, ingen cleanup krävs.

**Verifiering:** backend 293/293 sviter, 3927/3927 tester PASS (+6 nya). `tsc`/`eslint` rena (0 nya problem). Manuell browserverifiering: Ale (61 NO_BRF/1 MATCHED), kommunbyte rensar omedelbart, Mölndal (156/156 MATCHED), singular/plural-text korrekt, manipulerad import-request avvisad. TOTAL_BRF (2153), fysisk identitet-räknare och `brf_contact`-antal (289) oförändrade.

**Rekommenderat nästa steg:** ingen uppföljning för matchningslogiken (redan korrekt). En eventuell täckningslucka (61 Ale-BRF:er saknas i portalen) kräver en separat, framtida discovery-/importsprint. Se `DOKUMENTATION.md` (2026-09-15, SCB-BRF-146) för fullständig analys.

---

## SPRINT BRF-145 — Postal-Code-Tolerant Address Resolution & Address Source Review (2026-09-15)

**Status: KLAR.** Implementerade BRF-144s tvådelade rekommendation: DEL A - en smal, deterministisk regel som slutar behandla identisk gata+husnummer+suffix med olika postnummer/ort som en fysisk konflikt; DEL B - en ny, BRF-129-inspirerad men strukturellt separat granskningsmodell för de återstående källkonfliktfallen.

**DEL A:** ny `physicalStreetIdentityKey()`/`areSamePhysicalStreetAddress()` (`address-shape.ts`, gata+husnummer+suffix, ALDRIG postnummer/ort, ALDRIG fuzzy). `physical-address-resolver.ts` kollapsar postnummer-/ort-skilda men fysiskt identiska kandidater till EN representant (samma "först i array-ordning vinner"-konvention som redan fanns, inte en ny källpreferensregel) INNAN CONFLICT-kontrollen. Verifierat mot LIVE data: samtliga 26 HIGH_CONFIDENCE-fall från BRF-144 blir `NO_LONGER_CONFLICT`, samtliga 58 övriga förblir `STILL_CONFLICT`, 0 Lantmäteriet-anrop.

**DEL B:** nya modeller `AddressSourceConflictReview`/`AddressSourceConflictAuditEvent` (migration `20260915134923_brf_145_address_source_conflict_review`) - strukturellt analoga med men INTE en återanvändning av BRF-129/133s tabeller (nyckelbegreppet, ett adresskälla-par utan fastighetsbeteckning, passar ingen av dem). Ny modul `backend/src/physical-address/address-source-conflict-review/` (fingerprint/reviewVersion, taxonomi, service med idempotent discover/supersede, controller, CLI). Fyra beslut: `USE_BRF_SOURCE_ADDRESS`/`USE_BOLAGSVERKET_ADDRESS`/`KEEP_UNRESOLVED` + `getEffectivePhysicalAddress()` som den enda metoden som härleder en användbar adress ur ett beslut, gatekeepande en framtida BRF-146. UI: tredje flik "Adresskällkonflikter" på `/physical-identity-review` (BRF-116-principen).

**Live-körning:** `--discover` skapade 58 nya OPEN-granskningsobjekt (BRF-144s 31 MEDIUM + 27 HUMAN_REVIEW_REQUIRED - de 26 HIGH-fallen är inte längre CONFLICT efter DEL A). En andra körning bekräftade idempotens (0 nya, 0 superseded, 58 oförändrade).

**Självidentifierade och självåtgärdade avvikelser:** (1) ett `window.prompt()`-utkast i UI:t ersattes med en inline formulärrad innan det testades, efter att ha identifierats som en policyöverträdelse. (2) en avsiktlig UI-smoke-test skrev av misstag ett fabricerat beslut till en riktig rad (BRF Gatenhjelm) - upptäckt och fullständigt reverterat (status/decision/reviewVersion/audit-event) innan sprinten avslutades. Slutläge: exakt 58 OPEN, 0 RESOLVED, 0 dubbletter.

**Verifiering:** `src/physical-address` 30/30 suiter, 356/356 tester PASS (+3 sviter/+39 tester mot BRF-144). Hela backend-sviten: **293/293 sviter, 3921/3921 tester PASS**. `tsc`/`eslint` rena (backend: 0 nya problem i BRF-145s filer, 142 pre-existing i orelaterade filer oförändrat; frontend: oförändrad 1 fel/4 varningar-baseline). Manuell, interaktiv browserverifiering av hela DEL B-flödet. Databasintegritet: TOTAL_BRF 2152, VERIFIED 1334, global CONFLICT 88 (0 överlapp med de nya 58), CANDIDATE 45, UNRESOLVED 54, PopulationRun 55 - samtliga identiska med baseline. 0 Lantmäteriet-anrop.

**Rekommenderad BRF-146 (medvetet EJ startad här):** en riktad population som kör de 26 postnummer-tolerant-lösta BRF:erna genom oförändrad `verifyAndPersist()`, och som för varje `RESOLVED`-beslut i den nya kön matar in den valda adressen via `getEffectivePhysicalAddress()` (samma mönster som `DOCUMENT_EVIDENCE`, BRF-123). Se `DOKUMENTATION.md` (2026-09-15, BRF-145) och `docs/ARCHITECTURE.md` (`## BRF-145`) för fullständig analys.

---

## SPRINT BRF-144 — Address Source Conflict Review & Resolution Planning (2026-09-14)

**Status: KLAR — ren analys, 0 statusändringar.** Inventerade och klassificerade samtliga 84 CONFLICT-fall från BRF-143 (BRF-postens adress vs Bolagsverkets adress, opersisterat, blockerat FÖRE Lantmäteriet).

**Viktig korrigering av sprintuppdragets egen premiss:** de 84 (BRF-143, opersisterade, pre-Lantmäteriet) och de 88 "globala CONFLICT" (persisterade rader, redan Lantmäteriet-verifierade, den äldre BRF-122A/122B-populationen) är **helt disjunkta mängder (0 överlapp)**, inte en delmängdsrelation med "fyra övriga att hitta".

**Central upptäckt:** samtliga 84 har BÅDA källor klassificerade som `PHYSICAL_ADDRESS` (168/168) - hypotesen att konflikten beror på en c/o-/korrespondensadress är REFUTERAD.

**Taxonomi (84/84):** 26 SAME_ADDRESS_DIFFERENT_POSTAL (identisk gata+nummer, bara postnummer/ort skiljer), 33 SAME_STREET_DIFFERENT_NUMBER (24 av dessa endast suffixskillnad, t.ex. "16A" vs "16"), 25 DIFFERENT_STREET (7 sannolika stavnings-/formateringsvarianter av samma gata, t.ex. "Glsötorpsvägen" vs "Glöstorpsvägen").

**Confidence:** HIGH_CONFIDENCE_SOURCE_RESOLUTION 26 (deterministiskt - postnummer diskriminerar aldrig fysisk plats), MEDIUM 31 (suffix-/stavningsvarianter, plausibla men ej deterministiskt bevisade), HUMAN_REVIEW_REQUIRED 27, SOURCE_IDENTITY_PROBLEM 0 (organisationsnummer verifierat matchande för samtliga 84).

**Övriga fynd:** 0/84 delad-adress-risk (inte ett förvaltaradress-fenomen), endast 6/84 har befintlig dokumentevidens, BRF-129s `PhysicalIdentityExceptionReview` passar INTE rakt av (fel nyckelbegrepp - designation, inte adresskälla-par) men dess MÖNSTER rekommenderas återanvänt. Göteborgs dominans (79/84) är en befolkningsstorleksartefakt, inte en egen orsak (samma ~67% konfliktandel som Mölndal).

**Coverage-scenarier (övre gräns, ej garanti):** Scenario A (HIGH löst) 1360/2152 (63,2%), B (HIGH+MEDIUM) 1391/2152 (64,6%), C (alla 84) 1418/2152 (65,9%).

**Rekommenderad BRF-145:** (a) en smal, deterministisk postnummer-tolerant jämförelsefix (26 fall, kräver eget produktbeslut om `classifyAddressShape()`-ändring), (b) en ny, BRF-129-inspirerad men strukturellt separat granskningsmodell för resterande 58 fall.

**Verifiering:** 0 Lantmäteriet-anrop, 0 skrivningar, `src/physical-address` 27/27/317/317 PASS oförändrat, databasintegritet identisk med baseline. Se `DOKUMENTATION.md` (2026-09-14, BRF-144) för fullständig analys.

---

## SPRINT BRF-143 — Never-Attempted Street Address Population (2026-09-14)

**Status: KLAR — 0 apply, korrekt.** Fröst BRF-141s 134 aldrig-försökta, gatuadressbärande BRF:er (MD5 `090e2f82761a559f44c991aa010c0da6`) och körde ett verkligt, read-only dry-run (`GET /brfs/:id/physical-address`) mot samtliga.

**Fullständig förklaring (134/134, 0 Lantmäteriet-anrop någonsin):** 84 CONFLICT (62,7 % - BRF-postens och Bolagsverket-snapshotens adresser skiljer sig åt, 25 helt olika gatunamn/33 olika husnummer/25 övrigt; den redan befintliga, konservativa multi-källe-konfliktdetektorn slår till FÖRE Lantmäteriet), 25 CANDIDATE (18,7 % - `assessSharedAddressRisk()` HIGH, delad förvaltaradress, redan befintlig BRF-122A-mekanism), 25 UNRESOLVED (18,7 % - båda källorna är c/o/box/utan gatunummer; BRF-141s SQL-baserade bucketing missade 42 c/o-fall som låg i det separata `correspondence_care_of`-fältet, inte en bugg, bara en mer träffsäker klassificerare).

**Resultat: 0 av 134 var eligible under nuvarande policy ⇒ `requiredRuns = ceil(0/25) = 0` ⇒ 0 apply-körningar, 0 skrivningar, 0 nya `PopulationRun`.** Detta är korrekt sprintutfall, inte ett misslyckande - att göra någon eligible hade krävt att sänka en av tre redan etablerade säkerhetsmekanismer, uttryckligen förbjudet. VERIFIED oförändrat 1334/2152 (62,0 %). Göteborg (117 mål): 79 CONFLICT/15 CANDIDATE/23 UNRESOLVED. Mölndal (6): 4/0/2. Övriga (11): 1/10/0.

**Verifiering:** box/c-o-gruppen oförändrad (494 före/efter). `src/physical-address`: 27/27 suiter, 317/317 tester PASS (0 kodändring denna sprint). Databasintegritet identisk med baseline (TOTAL_BRF 2152, samtliga statusräknare oförändrade).

**Rekommenderat nästa steg:** ett framtida, dedikerat granskningsflöde för källkonflikter (BRF-post vs Bolagsverket) skulle kunna göra merparten av de 84 CONFLICT-fallen mänskligt lösbara - ny funktionalitet, inte en policygenväg. Se `DOKUMENTATION.md` (2026-09-14, BRF-143) för fullständig analys.

---

## SPRINT BRF-142 — Multi-Property Reverification Safety Fix (2026-09-14)

**Status: KLAR.** Rättade grundorsaken bakom BRF-141s 16 falska `PROPERTY_REMOVED`-granskningsfall.

**Rotorsak:** BRF-131s adressbaserade reverification-runner jämför den fullt persisterade fastighetsmängden (`old`, korrekt) mot en färsk `PhysicalIdentityService.resolve()`-upplösning (`fresh`) som STRUKTURELLT bara kan återupptäcka fastigheten nåbar från BRF:ens EN primäradress - aldrig sekundära fastigheter tillagda via BRF-127s separata, additiva väg. `classifyReverification()`s exakta mängdjämförelse tolkade därför en icke-återupptäckt, giltig fastighet som borttagen.

**Fix:** ny, ren funktion `reconcilePartialScopePropertySet(old, fresh)` i `physical-identity-reverification.ts`, anropad ENDAST från den adressbaserade reverification-servicen (aldrig från registerenhetsvägen, som redan är authoritative för sin fulla mängd). Regel: "frånvaro av återupptäckt är inte negativ evidens" - en icke-återupptäckt fastighet läggs tillbaka oförändrad, MEN endast när `old`/`fresh` delar minst en fastighet (identiskt gate som `classifyReverification()`s egen `IDENTITY_CONFLICT`-kontroll) - en helt disjunkt eller blandad (känd+främmande) träff granskas fortsatt normalt, ingen verklig avvikelse göms.

**Verifiering:** 8 nya regressionstester (multi-property subset, additiv+främmande, disjunkt/dokumenterad-gräns, kosmetisk designation, no-op, BUILDING_ADDED oförändrat, IDENTITY_CONFLICT oförändrat) - samtliga PASS. Read-only omvärdering av de 16 verkliga historiska fallen mot den nya logiken: **16/16 blev NO_LONGER_STRUCTURAL_CHANGE** (samtliga ATTRIBUTE_ENRICHMENT), 0 STILL_STRUCTURAL_CHANGE, 0 OTHER. `src/physical-address`: 27/27 suiter, 317/317 tester PASS. `tsc`/`eslint` rena. Live-integritet oförändrad (TOTAL_BRF 2152, VERIFIED 1334, review_open 66 - identiskt med baseline, 0 databasskrivningar).

**Medvetet INTE gjort:** de 16 historiska review-posterna lämnades OPEN (ingen state machine-mekanism för "stale pga. fixad resolver" finns, ingen sådan uppfanns heller); ingen authoritative removal-väg för additiva fastigheter byggdes (dokumenterat gap). Se `DOKUMENTATION.md` (2026-09-14, BRF-142) och `docs/ARCHITECTURE.md` (`## BRF-142`) för fullständig analys.

---

## SPRINT BRF-141 — Physical Identity Review Inventory & Resolution Planning (2026-09-14)

**Status: KLAR.** Ren READ/ANALYZE/CLASSIFY/PLAN-sprint - inventerade och klassificerade samtliga kvarvarande physical-identity-review-fall efter BRF-138. Ingen resolver, ingen population, ingen ändring av physical identity.

**Korrigerat dokumentationsfel:** live-mätning visar **66 OPEN review-items** (48 STRUCTURAL_CHANGE + 3 IDENTITY_CONFLICT ADDRESS_BASED, 15 STRUCTURAL_CHANGE REGISTER_UNIT_BASED), inte 81/63 som BRF-138s rapport och efterföljande CLAUDE.md-uppdatering felaktigt angav (dubbelräkning, nu korrigerat överallt).

**Klassificering av de 63 STRUCTURAL_CHANGE-fallen (98,4 % förklarade av två rena mönster):**
- **PROPERTY_REMOVED (16 fall) → HIGH_CONFIDENCE_RESOLVABLE (KEEP_CURRENT för samtliga).** Deterministiskt bevisat: BRF-131s adressbaserade reverification-runner (`resolve()`) kan strukturellt aldrig återupptäcka sekundära fastigheter som lades till via den separata BRF-127-designation-recovery-vägen - samtliga 16 fall har en BRF-127-notering och en proposed-mängd som är en äkta delmängd av current. Ett arkitekturgap i reverification-scope, inte en verklig förändring.
- **BUILDING_ADDED (46 fall) → MEDIUM_CONFIDENCE.** Fastighetsmängd oförändrad, byggnadsmängd enbart växande - sannolikt legitim berikning (byggnadsattributionsgap för multi-property-BRF:er läkt), men ingen absolut, per-byggnad-verifierad bevisning ännu.
- **3 IDENTITY_CONFLICT-fall → HUMAN_REVIEW_REQUIRED** (individuellt analyserade, ingen auto-resolve).
- 1 kvarstående fall (Bockemossen, ~3 m centroid-drift) → sannolikt kosmetiskt, ej bevisat.

**Viktigaste funnel-fyndet:** review-kön (66 poster) är en delmängd av redan-VERIFIED BRF:er - den förklarar INTE gapet 2152→1334. Det verkliga gapet (818 BRF) = 631 aldrig försökta (494 box/c-o-adress, strukturellt korrekt uteslutna; **134 har en gatuadress men har ALDRIG populerats - 117 i Göteborg**, den enskilt största konkreta framtida coverage-möjligheten) + 45 CANDIDATE + 88 CONFLICT + 54 UNRESOLVED.

**Täckning per kommun:** Göteborg 1205/1879 (64,1 %), Mölndal 93/179 (52,0 %), Partille 24/56 (42,9 %), Övriga 12/38 (31,6 %).

**Tester:** `src/physical-address` 27/27 suiter, 309/309 tester PASS (oförändrat). 0 databasskrivningar, 0 Lantmäteriet-anrop, 0 review-beslut.

**Rekommenderad nästa åtgärd:** (1) en riktad bugfix-sprint för multi-property-reverification-gapet (löser 16 fall deterministiskt), (2) en riktad populations-/utredningssprint för de 134 aldrig-försökta Göteborgs-tunga BRF:erna, (3) manuell granskning av de 3 IDENTITY_CONFLICT-fallen. Se `DOKUMENTATION.md` (2026-09-14, BRF-141) för fullständig analys.

---

## SPRINT BRF-138 — Address Population Completion (2026-09-14)

**Status: KLAR — MÅLBILD UPPNÅDD.** Ren exekveringssprint - fortsatte BRF-137s arbete med den befintliga populationsmotorn tills ADDRESS_BASED effektiv eligible nådde **0**.

**Skarpa produktionsbatchar (21/21 kördes LIVE i fem checkpoints, backlog uttömd exakt):**

| Checkpoint | Runs | Mål | Enriched | Strukturell | Konflikt | Backlog | Safety |
|---|---|---|---|---|---|---|---|
| A | 1-5 | 125 | 120 | 5 | 0 | 512→387 | 5/5 PASS |
| B | 6-10 | 125 | 117 | 8 | 0 | 387→262 | 5/5 PASS |
| C | 11-15 | 125 | 125 | 0 | 0 | 262→137 | 5/5 PASS |
| D | 16-20 | 125 | 125 | 0 | 0 | 137→12 | 5/5 PASS |
| E | 21 | 12 | 12 | 0 | 0 | 12→**0** | 1/1 PASS |
| **Totalt** | **21** | **512** | **499** | **13** | **0** | **512→0** | **21/21 PASS** |

0 ERROR, 0 SOURCE_UNAVAILABLE, 0 skrivningar utanför frusna målmängder, 0 dry-run/apply-drift genom samtliga 21 körningar.

**MÅLBILD UPPNÅDD:** ADDRESS_BASED effektiv eligible **0** (raw 50, samtliga review-pending). REGISTER_UNIT_BASED oförändrat **0**. **"Physical Identity automatic reverification population exhausted under current eligibility/review policy."** Detta betyder INTE att alla review-fall är lösta - 63 OPEN STRUCTURAL_CHANGE + 3 OPEN IDENTITY_CONFLICT (ADDRESS) + 15 (REGISTER_UNIT) väntar på mänsklig granskning.

**Effektivitet:** NEW_WORK_RATE **100 %** (fjärde sprinten i rad efter BRF-136/137 som håller 100 %). ENRICHMENT_RATE **97 %**. Kumulativ effekt av HELA populationsfasen (BRF-134+136+137+138): **1340 targets, 1224 nya attributberikningar, 47 genuint nya granskningsobjekt, 0 fel, 0 skrivningar utanför mål i någon av de 55 körningarna.**

**Coverage före→efter:** Property-centroidtäckning 769→**1268** (+499). Byggnads-byggårstäckning 1350→**1999** (+649). Byggnads-huvudbyggnadstäckning 2870→**3957** (+1087). Brf-total/VERIFIED-antal oförändrade.

**Review-kö:** OPEN STRUCTURAL_CHANGE 50→**63** (+13, samtliga nya). OPEN IDENTITY_CONFLICT 3→**3** (+0).

**Databas/schema:** Inga ändringar. **API:** Inga ändringar. **Frontend/UI:** Ingen ändring. **Arkitektur:** Ingen ändring.

**Tester:** Ingen produktionskod ändrades. `src/physical-address`: **27/27, 309/309, 0 fel.** `tsc` ren. Lint 141 baseline oförändrad.

**Kvarstående:** Ingen ytterligare automatisk ADDRESS_BASED- eller REGISTER_UNIT_BASED-population är möjlig förrän en operatör löser befintliga granskningsfall. Reject-loop-risken kvarstår medvetet olöst, ännu ej praktiskt observerbar. En mindre (1 post) oförklarad review/raw-eligible-avvikelse noterad, ej vidare utredd.

**Nästa rekommenderade steg:** (1) Mänsklig granskning av väntande review-fall (`/physical-identity-review`) är nu den enda vägen till fortsatt täckningsökning - inte mer kod eller fler körningar. (2) En framtida "Review Resolution Policy"-sprint för reject-loop-scenariot om det observeras. (3) Utred den mindre review/raw-eligible-avvikelsen separat om önskat.

**ABSOLUTA STOPPREGLER EFTERLEVDA:** Ingen implicit `--all`. Ingen batch över 25. Max 24 runs - endast 21 användes (stoppade vid backlog=0, körde inte fler i onödan). Max 600 targets - endast 512 användes. Ingen parallell population. Ingen target refill. Ingen auto-approve. Ingen cross-mode-fallback. 0 skrivningar utanför målmängd. Ingen threshold-relaxering. Ingen baseline under fixtureaktivitet. Inga tester parallellt med live population. Reject-loop-policyn ej löst (avsiktligt). Samtliga 21 safety-utvärderingar PASS. BRF-131-137 gjordes inte om. Ingen Git-operation.

## SPRINT BRF-137 — Address Population Continuation & Coverage Completion (2026-09-14)

**Status: KLAR.** Ren exekveringssprint - använde BRF-134/136s färdiga, review-aware populationsmotor OFÖRÄNDRAD för att göra storskalig progress genom ADDRESS_BASED-backloggen. Ingen ny kod, ingen ny arkitektur.

**Skarpa produktionsbatchar (20/20 kördes LIVE i fyra checkpoints, sprintens absoluta tak nått exakt):**

| Checkpoint | Runs | Mål | Enriched | Strukturell | Konflikt | Backlog-minskning | Safety |
|---|---|---|---|---|---|---|---|
| A | 1-5 | 125 | 120 | 5 | 0 | 1012→887 | 5/5 PASS |
| B | 6-10 | 125 | 123 | 2 | 0 | 887→762 | 5/5 PASS |
| C | 11-15 | 125 | 121 | 4 | 0 | 762→637 | 5/5 PASS |
| D | 16-20 | 125 | 121 | 4 | 0 | 637→512 | 5/5 PASS |
| **Totalt** | **20** | **500** | **485** | **15** | **0** | **1012→512 (-500)** | **20/20 PASS** |

0 ERROR, 0 SOURCE_UNAVAILABLE, 0 skrivningar utanför frusna målmängder. Backlog-minskningen (500) matchar EXAKT targets processade - perfekt 1:1-kvot, 0 bortkastade mål.

**Effektivitet (jämförbar med BRF-134/136):** NEW_WORK_RATE **100 %** (BRF-134: 54 %, BRF-136: 100 %). ENRICHMENT_RATE **97 %**. USEFUL_RESULT_RATE **100 %**. Review-aware eligibility höll formen genom en 3x större skala än BRF-136.

**Dry-run/apply-drift:** **0 fall** i samtliga 20 körningar (bit-för-bit identisk klassificering) - stabilare Lantmäteriet-session än BRF-136 (2 driftfall).

**Reject-loop-mätning:** 0 observationer möjliga (0 REJECTED-objekt existerar ännu i systemet) - policy oförändrad, som avsett.

**Register-unit:** Verifierat oförändrat uttömt (effektiv eligible = 0) - inga register-unit-körningar utfördes.

**Coverage före→efter:** Property-centroidtäckning 284→**769** (+485). Byggnads-byggårstäckning 610→**1350** (+740). Byggnads-huvudbyggnadstäckning 1575→**2870** (+1295). Brf-total/VERIFIED-antal oförändrade (canonical integritet bekräftad).

**Review-kö:** OPEN STRUCTURAL_CHANGE 35→**50** (+15, samtliga nya, 0 deduplicerade). OPEN IDENTITY_CONFLICT 3→**3** (+0).

**Databas/schema:** Inga ändringar. **API:** Inga ändringar. **Frontend/UI:** Ingen ändring. **Arkitektur:** Ingen ändring - `docs/ARCHITECTURE.md` lämnas oförändrad.

**Tester:** Ingen produktionskod ändrades. `src/physical-address`: **27/27, 309/309, 0 fel** (körd före och efter population, aldrig samtidigt). `tsc` ren. Lint 141 baseline oförändrad.

**Kvarstående:** ~512 ADDRESS_BASED effektivt eligible BRF återstår. REGISTER_UNIT_BASED kräver operatörsgranskning av 15 väntande fall för nytt arbete. Reject-loop-risken (BRF-136) kvarstår medvetet olöst, ännu ej praktiskt observerbar.

**Nästa rekommenderade steg:** (1) Fortsatta ≤25-batchar mot kvarvarande ~512 ADDRESS_BASED i en framtida sprint med nytt sprinttak. (2) REGISTER_UNIT_BASED kräver mänsklig granskning, inte mer kod. (3) En framtida "Review Resolution Policy"-sprint när reject-loop-scenariot faktiskt observeras.

**ABSOLUTA STOPPREGLER EFTERLEVDA:** Ingen implicit `--all`. Ingen batch över 25. Max 20 runs - exakt 20. Max 500 targets - exakt 500. Ingen parallell population. Ingen target refill. Ingen auto-approve. Ingen cross-mode-fallback. 0 skrivningar utanför målmängd. Ingen threshold-relaxering. Ingen baseline under fixtureaktivitet. Inga tester parallellt med live population. Reject-loop-policyn ej löst (avsiktligt). Samtliga 20 safety-utvärderingar PASS. BRF-131-136 gjordes inte om. Ingen Git-operation.

## SPRINT BRF-136 — Physical Identity Population Scale-Up & Eligibility Optimization (2026-09-13)

**Status: KLAR.** BRF-134 upptäckte att 65 av 150 targets (43 %) i sina 6 batchar var återupptäckningar av redan kända, olösta BRF-133-granskningsfall. BRF-136 gjorde populationen review-aware (exkludera en kandidat FÖRE frysning om den redan har ett fortfarande AKTUELLT OPEN granskningsobjekt för samma verifieringsläge) och genomförde därefter ett kontrollerat scale-up.

**Review-aware eligibility:** Ny, ren modul `population-eligibility.ts` - `classifyPopulationEligibility()`: inget OPEN-objekt ⇒ ELIGIBLE; OPEN-objekt med fingerprint som MATCHAR aktuell canonical identitet ⇒ REVIEW_PENDING (exkluderad); OPEN-objekt med INAKTUELL fingerprint ⇒ ELIGIBLE (blockerar inte blint). Återanvänder BRF-133s OFÖRÄNDRADE `computeIdentityFingerprint()`. Mode-scopat (verifierat båda riktningarna) - ADDRESS_BASED och REGISTER_UNIT_BASED review-objekt blockerar aldrig varandras population. APPROVED/REJECTED/STALE/SUPERSEDED är per definition aldrig "OPEN" - det är hela mekanismen bakom att en BRF blir eligible igen efter ett operatörsbeslut, utan särskild återöppningslogik.

**Query-effektivitet:** EXAKT en batchad `findMany` för att upptäcka OPEN-objekt bland kandidaterna (aldrig en fråga per BRF) - verifierat med ett spionerande test.

**Ny CLI-flagga:** `--eligibility-summary` (read-only, 0 writes) visar Raw/Excluded (review pending)/Effective eligible. `--prepare` visar samma sammanfattning innan målen listas.

**Dynamisk mätning (efter implementation, quiescent DB):** ADDRESS_BASED raw eligible 1200, excluded 13, effective 1187. REGISTER_UNIT_BASED raw eligible 17, **excluded 14 (82 %!)**, effective **3**.

**Skarpa produktionsbatchar (samtliga 8 kördes LIVE, sprintens absoluta tak nått exakt):**

| Batch | Läge | Mål | Enriched | Strukturell | Konflikt | Safety |
|---|---|---|---|---|---|---|
| 1 | ADDRESS_BASED | 25 | 24 | 0 | 1 | PASS |
| 2 | REGISTER_UNIT_BASED | 3 | 2 | 1 | 0 | PASS |
| 3 | ADDRESS_BASED | 25 | 25 | 0 | 0 | PASS |
| 4 | ADDRESS_BASED | 25 | 22 | 3 | 0 | PASS |
| 5 | ADDRESS_BASED | 25 | 24 | 1 | 0 | PASS |
| 6 | ADDRESS_BASED | 25 | 24 | 1 | 0 | PASS |
| 7 | ADDRESS_BASED | 25 | 23 | 2 | 0 | PASS |
| 8 | ADDRESS_BASED | 25 | 24 | 1 | 0 | PASS |
| **Totalt** | 7 adress + 1 registerenhet | **178** | **168** | **9** | **1** | **8/8 PASS** |

Register-unit-läget är nu **helt uttömt** (effective eligible 0 efter batch 2). 0 ERROR, 0 SOURCE_UNAVAILABLE, 0 skrivningar utanför frusna målmängder.

**Effektivitetsjämförelse (STEG 20):** NEW_WORK (enrichment + genuint nya granskningsobjekt) / targets: **BRF-134: 81/150 (54 %). BRF-136: 178/178 (100 %).** BRF-134 hade 69 av 78 blockerade fynd (88 %) deduplicerade mot redan kända fall; BRF-136 hade **0 av 10** - samtliga bekräftat nya. Minst 27 externa Lantmäteriet-anropscykler undveks genom exklusion (uppmätt vid sprintstart).

**Review-kö-påverkan:** OPEN STRUCTURAL_CHANGE 26→**35** (+9, samtliga nya). OPEN IDENTITY_CONFLICT 1→**3** (netto +2, plus 1 SUPERSEDED - förklaras av en dry-run/apply-klassificeringsavvikelse i batch 5, redan känd, korrekt hanterad systemegenskap).

**Databasdiff:** Property-centroidtäckning 116→**284** (+168, exakt antalet enrichment-skrivningar). Byggnadsattributtäckning 973→**1575** (+602). VERIFIED-antal/fastighets-/byggnadstotaler oförändrade.

**Databas/schema:** Inga schemaändringar (en additiv modulimport, `PhysicalAddressModule` i `PopulationRunModule`). **API:** Ingen ny endpoint (CLI-utökning). **Frontend/UI:** Ingen ändring.

**Tester:** 19 nya (`population-eligibility.spec.ts` 6, `population-run.service.integration.spec.ts` +13). `src/physical-address`: **27/27 testsviter, 309/309 tester, 0 fel.** Full backend-svit körd i katalogbatchar (0 fel). `tsc` ren. Lint 141 baseline oförändrad. Ett självupptäckt testdata-läckage (2 tester skapade avsiktligt 0-mål-runs som `cleanup()`s relationsfilter inte kunde hitta) upptäcktes och fixades under utveckling - 6 läckta rader städade, 0 riktiga produktionskörningar påverkade.

**Kvarstående:** Den potentiella "population→review→reject→population→samma fynd igen"-loopen (STEG 15) är medvetet olöst - dokumenterat öppet nästa steg, ingen överkomplicerad policy byggd. ~1187 ADDRESS_BASED effektivt eligible BRF återstår. REGISTER_UNIT_BASED genererar inget nytt arbete förrän en operatör löser befintliga granskningsfall.

**Nästa rekommenderade steg:** (1) Fortsatta ≤25-batchar mot kvarvarande ~1187 ADDRESS_BASED via samma CLI. (2) REGISTER_UNIT_BASED kräver mänsklig granskning av väntande fall för nytt arbete, inte mer kod. (3) Ett produktbeslut om reject-loop-scenariot om det blir praktiskt relevant.

**ABSOLUTA STOPPREGLER EFTERLEVDA:** BRF-131/132/133/134 gjordes inte om. Ingen parallell eligibility-motor. Batch size aldrig över 25, aldrig adaptivt höjd. Max 8 runs - exakt 8. Max 200 targets - exakt 178. Full dry-run före varje apply. Ingen bulk-approve. Ingen cross-mode-fallback. 0 skrivningar utanför målmängd. Samtliga 8 safety-utvärderingar PASS. Inga live-körningar före gröna tester. Ingen Git-operation.

## SPRINT BRF-135 — BRF Registry Baseline Verification & Count Audit (2026-09-13)

**Status: KLAR (read-only revision).** BRF-134s slutrapport noterade en oförklarad `Brf`-antalsavvikelse (2167→2152, -15) som en känd begränsning. BRF-135 fastställde, strikt read-only, att detta INTE var en verklig dataförlust.

**Rotorsak fastställd med bevis:** en fullprojekt-sökning visade att "2167" ENDAST förekommer i BRF-134s egen dokumentation, ingen oberoende tidigare källa. Genom att rekonstruera BRF-134-sessionens verktygsanropssekvens fastställdes att 2167-mätningen (`SELECT COUNT(*) FROM brf`) kördes DIREKT EFTER att en fullständig, 328-sviters bakgrundstestkörning startats - och samplades alltså MEDAN den aktivt skapade/raderade hundratals egna testfixturer i samma delade databas. En teknisk korrekt `COUNT(*)`-fråga, men en icke-jämförbar, instabil ögonblicksbild - inte en stabil baseline.

**Canonical total tredubbelt verifierad:** rå SQL `COUNT(*)` = **2152**. Fristående Prisma-skript `prisma.brf.count()` = **2152**. LIVE `/dashboard/summary`-endpoint (`DashboardService`s egen, redan befintliga `totalBrf`) = **2152**. Samtliga samstämmiga. Status-fördelning (2150 NULL/ACTIVE, 2 INACTIVE, 0 UNKNOWN) identisk med tidigare etablerad historisk baseline.

**BRF-134 friat med kod-/schemabevis:** hela `population`-modulen granskad - **CREATE Brf: NO. UPDATE Brf: NO. DELETE Brf: NO. CASCADE TO Brf: NO.** Samtliga `brf.create`/`delete`-anrop finns uteslutande i testfilernas egna, ID-scopade `cleanup()`. Schemats kaskadriktning går `Brf → PopulationRunTarget`, aldrig tvärtom.

**Integritetskontroller:** 0 föräldralösa `population_run_target`/`physical_identity_review_item`-rader, 0 dubblerade organisationsnummer, 0 null/tomma organisationsnummer. `population_run_target` (150) och `physical_identity_review_item` (27) stämmer exakt mot BRF-134s faktiska körningar.

**Wrong-database-hypotesen:** avfärdad - exakt en BRF-Portalen-databas/volym existerar lokalt (`brf-portalen-db`/`brf_portalen_pgdata`). Den enda andra Postgres-containern tillhör det separata, aldrig berörda Stadsnätsportalen-projektet.

**Canonical count-definition fastställd permanent:** `prisma.brf.count()` (ofiltrerad) = `SELECT COUNT(*) FROM "brf"` - redan konsekvent använd på 30+ ställen, bekräftat identisk med `DashboardService`s `totalBrf`. Ingen ny kod/tjänst/dashboard byggdes - endast en dokumentationsguardrail i CLAUDE.md.

**Databas/schema:** Inga schemaändringar. **API:** Inga API-förändringar. **Frontend/UI:** Ingen ändring.

**Datapåverkan:** Ingen BRF-data ändrades - strikt read-only (SQL SELECT, Prisma-läsningar, ett LIVE GET-anrop, tre tillfälliga självstädande läs-only-skript). Ingen population kördes. Inget review-item godkändes.

**Tester:** Ingen produktionskod ändrades - ingen ny testsvit krävdes. Processmiljön verifierad frisk (1+1+0, Postgres healthy) efter en normal `restart.ps1` (en känd ~60-minuters `nest start --watch`-instabilitet hade fällt backend sedan BRF-134s slut - åtgärdad normalt, ingen ny anomali).

**Kvarstående:** Det exakta transienta fixture-radantalet vid 2167-mätningstillfället kan inte rekonstrueras i efterhand (ovidkommande för slutsatsen - frågan om jämförbarhet är redan definitivt besvarad NEJ).

**Nästa rekommenderade steg:** (1) BRF-134s kvarvarande ≤25-batchar (adress + registerenhet) kan fortsätta helt oförändrat - ingen blockering kvarstår. (2) Framtida canonical count-mätningar bör alltid ske mot en känd, quiescent databas, aldrig parallellt med en bakgrundskörd testsvit/batch.

**ABSOLUTA STOPPREGLER EFTERLEVDA:** Inget antagande om 15 saknade BRF - motsatsen bevisades. Ingen datareparation, cleanup, population, review-approve eller Git-operation. Ingen ny stor audit-arkitektur. Diffjakten avslutades så snart 2167 visade sig icke-jämförbar. Ingen verklig dataförlust - inget recovery-sprint-behov.

## SPRINT BRF-134 — Controlled Physical Identity Population (2026-09-13)

**Status: KLAR.** Byggde en operatörsstyrd populationsmotor OVANPÅ BRF-131 (adress) och BRF-132 (registerenhet) - ingen tredje resolver byggdes. Gav en repeterbar, säker väg att arbeta igenom backloggen (1249 adress + 40 registerenhet vid sprintstart) i kontrollerade batchar utan en ny sprint per batch, med frusen målmängd, obligatorisk dry-run, safety-grind och en absolut sprintintern gräns (max 25/batch, max 6 batchar totalt).

**Ny datamodell:** `PopulationRun` (status `PREPARED→DRY_RUN_COMPLETED→(SAFETY_BLOCKED|COMPLETED)|FAILED`) + `PopulationRunTarget` (status `PENDING→DRY_RUN_DONE→APPLY_DONE`). `prepare()` fryser exakt `findEligibleCandidates(batchSize)`s resultat - permanent skydd mot BRF-083s krympande-kö-problem.

**Ny CLI** `population-run.cli.ts`: `--mode=address|register-unit --batch-size=N --prepare`, `--run-id=<id> --dry-run`, `--run-id=<id> --apply`, `--show`, `--list-runs`. Ingen implicit `--all`, ingen automatisk prepare+dry-run+apply.

**Safety-grind:** ny, ren `population-safety.ts` - `evaluatePopulationSafety()` blockerar apply om IDENTITY_CONFLICT/ERROR/SOURCE_UNAVAILABLE-andelen överstiger 20 %/20 %/50 % (trösklar satta genom att undersöka BRF-131/132s faktiska historiska Pilot C-resultat, inte godtyckliga). Ett BLOCK sätter runet `SAFETY_BLOCKED` (terminalt) utan skrivning.

**Genuin resume-säkerhet:** orkestreraren anropar `runner.run([enskiltBrfId], {apply})` EN BRF I TAGET och persisterar varje måls resultat omedelbart - en extern processkrasch mitt i en batch är därför säkert återupptagbar (endast fortfarande-`PENDING`/ej-`APPLY_DONE`-mål bearbetas om).

**Review-integration "på köpet":** eftersom orkestreraren anropar BRF-131/132s OFÖRÄNDRADE `run()` (som redan sedan BRF-133 ovillkorligt anropar `recordBlockedChange()`) uppfylldes review-kö-kravet utan ny kod i orkestreraren.

**Skarpa produktionsbatchar (samtliga 6 kördes LIVE, sprintens absoluta tak nått exakt):**

| Batch | Läge | Mål | Enriched | Strukturell | Konflikt | Safety |
|---|---|---|---|---|---|---|
| 1 | ADDRESS_BASED | 25 | 13 | 11 | 1 | PASS |
| 2 | REGISTER_UNIT_BASED | 25 | 12 | 13 | 0 | PASS |
| 3 | REGISTER_UNIT_BASED | 25 | 11 | 14 | 0 | PASS |
| 4 | ADDRESS_BASED | 25 | 12 | 12 | 1 | PASS |
| 5 | ADDRESS_BASED | 25 | 12 | 12 | 1 | PASS |
| 6 | ADDRESS_BASED | 25 | 12 | 12 | 1 | PASS |
| **Totalt** | 4 adress + 2 registerenhet | **150** | **72** | **74** | **4** | **6/6 PASS** |

0 ERROR, 0 SOURCE_UNAVAILABLE, 0 skrivningar utanför respektive frusen målmängd i samtliga 6 batchar.

**Dynamisk mätning:** Eligible ADDRESS_BASED 1249→**1200** (-49). Eligible REGISTER_UNIT_BASED 40→**17** (-23). VERIFIED-antal oförändrat (1334) - berikning skriver bara attribut på redan verifierade identiteter. Property-centroidtäckning 44→**116** (+72). Byggnadsattributtäckning 550→**973** (+423).

**Review-kö-påverkan:** OPEN STRUCTURAL_CHANGE 17→**26** (+9 nya, 65 korrekt deduplicerade mot redan öppna objekt). OPEN IDENTITY_CONFLICT 1→**1** (+0 nya - samtliga 4 konfliktfynd deduplicerades mot samma redan kända, olösta fall). 0 dubbletter, 0 auto-godkännanden.

**Databas/schema:** migration `20260926090000_brf_134_population_run` - nya enums `PopulationRunMode`/`PopulationRunStatus`/`PopulationRunTargetStatus` + `PopulationRun`/`PopulationRunTarget`. **API:** Ingen ny endpoint (CLI-styrt per sprintuppdrag). **Frontend/UI:** Ingen ändring.

**Tester:** 23 nya (`population-safety.spec.ts` 9, `population-run.service.integration.spec.ts` 12, `population-run.real-integration.spec.ts` 2). Full backend-svit (körd i 29 katalogbatchar pga en maskinnivå-minnesbegränsning - se "Kända begränsningar" nedan): **328/328 testsviter, 4370/4370 tester, 0 fel.** `tsc` ren. Lint 141 baseline oförändrad (en `require-await`-regression på två fejkade async-metoder upptäcktes och fixades under utveckling).

**Buggar upptäckta:** (1) Självupptäckt designfel i egna resume-tester (queued exception testade bara avsedd per-mål-felisolering, inte genuin krasch) - fixat genom att direkt seeda partiell `PopulationRunTarget`-state. (2) `require-await`-lintregression, fixad. (3) **Genuint testdata-läckage** (självupptäckt): `cleanup()` i båda integrationstestfilerna raderade bara `Brf`-rader, vilket lämnade föräldralösa `PopulationRun`-rader (ingen direkt FK mot Brf) - 39 läckta rader från utvecklingsarbetet städades bort, och `cleanup()` fixades i båda filerna för framtiden.

**Kända begränsningar:** En maskinnivå-minnesbegränsning tvingade en uppdelning av den fulla testkörningen i 29 mindre batchar (identisk täckning, inget kodfel). En oförklarad `Brf`-totalantalsavvikelse (2167→2152, -15) observerades under sprinten men bekräftades INTE orsakad av BRF-134s kod (verifierat: `population`-modulen har inga `brf.delete`-anrop utanför testfilernas egna, ID-scopade cleanup) - rekommenderas som en separat, fristående revision om önskat. En del av varje batchs kapacitet återupptäcker redan kända, olösta blockerade fall (avsett, ingen dubblett skapas, men minskar effektiv ny täckning något). 1200 ADDRESS_BASED + 17 REGISTER_UNIT_BASED eligible BRF återstår.

**Nästa rekommenderade steg:** (1) Fortsatta ≤25-batchar mot de kvarvarande 1200+17, samma CLI, ingen ny sprint per batch. (2) Överväg att exkludera redan-OPEN-granskade BRF från eligibility i en framtida sprint. (3) En fristående revision av Brf-antalsavvikelsen. (4) En enkel operatörs-UI-vy för `PopulationRun`-historik när behovet blir tydligt.

**ABSOLUTA STOPPREGLER EFTERLEVDA:** Ingen implicit `--all`. Ingen batch över 25. Max 6 batchar - exakt 6 kördes. Full dry-run före varje apply mot samma frusna målmängd. Ingen bulk-approve. Ingen cross-mode-fallback. 0 skrivningar utanför målmängden. BRF-131/132/133 gjordes inte om. Ingen Git-operation.

## SPRINT BRF-133 — Physical Identity Review Queue & Operator Resolution (2026-09-13)

**Status: KLAR.** Byggde den gemensamma granskningskön för blockerade reverification-fynd (STRUCTURAL_CHANGE/IDENTITY_CONFLICT) från BÅDA BRF-131 (adressbaserad) och BRF-132 (registerenhetsbaserad) - dessa hade dittills ingen annan plats än en CLI-rapports JSON. INGEN breddpopulering gjordes - sprintens mål var enbart review/resolution-flödet.

**Inventering (STOPPREGEL delvis tillämpad):** `BrfWorkItem` (`/work-queue`) är fel arkitektonisk form för detta (byggd för exekverbara åtgärder, inte ett beslut mellan två fulla identitetssnapshots). `PhysicalIdentityExceptionReview` (BRF-129) delar rätt MÖNSTER (reviewVersion-hash, embedded BRF-panel, fristående listvy) men fel DATAMODELL - mönstret återanvändes, en ny modell byggdes.

**Ny datamodell:** `PhysicalIdentityReviewItem` (current/proposed `PhysicalIdentity` som frusen JSON-snapshot - `proposed` har ingen annan lagringsplats, `current` måste representera beslutstillfället, inte en live-referens) + append-only `PhysicalIdentityReviewAuditEvent`. Status: OPEN/APPROVED/REJECTED/STALE/SUPERSEDED - inga terminala tillstånd öppnas implicit igen.

**Wiring i BRF-131/132:** `PhysicalIdentityReviewService.recordBlockedChange()` anropas direkt i båda runnrarnas `processOne()` efter klassificering, oavsett dry-run/skarpt läge (skapar aldrig fysisk identitet - bryter inte dry-run-garantin, verifierat: BRF-131/132s befintliga hash-tester förblir gröna). Idempotent (fingerprint-baserad dedupe), duplicate-safe (ett ändrat fynd SUPERSEDER det gamla OPEN-objektet).

**Server-side revalidation (obligatorisk vid varje beslut):** aktuell canonical identitet läses LIVE och jämförs mot objektets lagrade fingerprint - skiljer de sig markeras objektet STALE, ingen skrivning görs. `APPROVE_PROPOSED` återanvänder OFÖRÄNDRAT `PhysicalIdentityPersistenceService.applyPreResolved()` (samma guards som BRF-131/132). `KEEP_CURRENT`/`DEFER` skriver aldrig fysisk identitet.

**API + UI:** REST `physical-identity-reviews` (list/detail/approve/reject/defer). UI integrerat i BEFINTLIG `/physical-identity-review`-sida som en ny flik ("Blockerade omverifieringar") - ingen ny toppnivånavigation. Ny `PhysicalIdentityReviewPanel` inbäddad på BRF-detaljsidan bredvid BRF-129s panel - visar nuvarande/föreslagen identitet i vanlig svenska, en diff-only "Vad ändras?"-sektion, provenance, och kräver aktiv bekräftelse innan godkännande.

**Backfill (STEG 14):** De 18 redan kända blockerade fallen (9 BRF-131 + 9 BRF-132, aldrig tidigare skrivna) identifierades DYNAMISKT via namnmatchning mot en färsk `--list`-körning (aldrig hårdkodade ID:n). En exakt-scopad read-only dry-run mot dessa 18 gav bit-för-bit samma klassificering som originalen och materialiserade 18 riktiga granskningsobjekt. 0 skrivningar mot fysisk identitet.

**Databas/schema:** migration `20260925090000_brf_133_physical_identity_review` - nya enums + `PhysicalIdentityReviewItem`/`PhysicalIdentityReviewAuditEvent`.

**Tester:** Backend **282→286 testsviter, 3785→3806 tester (+21)**. Frontend **91→102 tester (+11)**. `tsc` ren. Lint: backend 141 oförändrat, frontend 5 förbefintliga orelaterade problem oförändrat (0 nya). Browserverifiering LIVE: fullständig cykel (kölista → BRF-panel → motivering → Avvakta → databas+UI-verifierad).

**Datapåverkan:** Ingen befintlig fysisk identitetsdata ändrad. 18 nya granskningsobjekt (backfill). 1 audit-event (ett testat DEFER, ingen canonical-skrivning).

**Kvarstående:** Framtida BRF-131/132-batchar materialiserar nya granskningsobjekt automatiskt (wiring permanent) - de 40+1249 redan kända, ännu ej körda eligible-BRF har inga objekt förrän de faktiskt omverifieras (avsett, inte en brist). Ingen NEEDS_MORE_DATA-status (DEFER räcker). Mobilbredds-verifiering via CSS-granskning (samma `resize_window`-opålitlighet som redan dokumenterad i BRF-130).

**Nästa rekommenderade steg:** (1) Framtida batchar fyller kön automatiskt. (2) Koppla på riktig `decidedById` om/när ett inloggningssystem finns. (3) Ett UI-filter för kommun om kövolymen växer (redan stött av API:t).

**ABSOLUTA STOPPREGLER EFTERLEVDA:** Ingen bred population. Ingen andra batch från BRF-131/132 (endast en riktad 18-BRF-backfill av redan kända fall, uttryckligen tillåten). Ingen bulk-approve. Ingen auto-resolution av STRUCTURAL_CHANGE/IDENTITY_CONFLICT. Ingen gissad historisk snapshot. BRF-129/130/131/132 gjordes inte om. Ingen Git-operation.

## SPRINT BRF-132 — Register Unit Reverification & Resolver Chain (2026-09-12)

**Status: KLAR.** Byggde den registerenhet-baserade motsvarigheten till BRF-131s adressbaserade reverification-runner - de ~62 (dynamiskt bekräftat: exakt 62) REGISTER_UNIT_BASED VERIFIED identiteterna som BRF-131 medvetet hoppade över. Adress-/registerenhet-separationen fanns redan på adapternivå (`resolveChain()`/`resolveChainFromRegisterenhet()` delar en privat `resolveChainCore()`, BRF-117B/125) - det som saknades var en reverification-orkestrering för registerenhetsvägen.

**Ny, delad canonical funktion** `getPhysicalIdentityVerificationMode()` (`physical-address/physical-identity-verification-mode.ts`, ADDRESS_BASED/REGISTER_UNIT_BASED/UNKNOWN). BRF-131s `isAddressBasedVerification()` refaktorerad att delegera hit - noll beteendeförändring, BRF-131s 38 tester gröna oförändrat.

**Ny modul** `physical-address/register-unit-reverification/`: `resolveRegisterUnitBased()` (ren, slår upp EN ELLER FLERA registerenheter - multi-property-stöd - och sammanfogar till EN `PhysicalIdentity`; om NÅGON registerenhet kastar avbryts HELA sammanfogningen, aldrig en missvisande delvis sammanslagning). Register-unit-indata härleds ALLTID ur `PropertyDesignationLookup`s append-only provenance (`outcome='EXACT_MATCH'`) - dynamiskt uppmätt 100/100 täckning, ingen gissning. Återanvänder BRF-131s `classifyReverification()`/`shouldApply()`/`hasMissingBrf130Attributes()`/`applyPreResolved()` OFÖRÄNDRADE - ingen ny klassificerings- eller persistenslogik.

**Separat CLI** (`register-unit-reverification.cli.ts`) i stället för en `--mode`-flagga på BRF-131s redan pilotverifierade fil - en konservativ tolkning som garanterar noll regressionsrisk för BRF-131. Samma `--list`/`--brf-ids`/`--dry-run`/`--apply`-mönster, `MAX_BATCH_SIZE=25`.

**Dynamisk mätning:** 1334 VERIFIED totalt (1272 ADDRESS_BASED + 62 REGISTER_UNIT_BASED). Eligible: 61/62 (Faxefjäll permanent exkluderad - känt, dokumenterat öppet BRF-129-tomträttsundantag).

**Pilotverifiering:**
- **Pilot A (dry-run, 5 BRF inkl. multi-property Doktor Lindh/4 registerenheter):** 4 ATTRIBUTE_ENRICHMENT, 1 STRUCTURAL_CHANGE (multi-registerenhet-sammanfogningen verifierad korrekt LIVE). 0 skrivningar.
- **Pilot B (skarp, 5 BRF):** samtliga ATTRIBUTE_ENRICHMENT, samtliga skrivna, `first_verified_at` bevarat, 0 utanför scope.
- **Pilot C (frusen batch, 25 BRF, dry-run+sharp mot identisk lista):** bit-för-bit identisk klassificering - 16 ATTRIBUTE_ENRICHMENT (skrivna), 9 STRUCTURAL_CHANGE (korrekt blockerade, inkl. ett 7-registerenhets-fall), 0 CONFLICT, 0 ERROR, 0 utanför scope.

**Databasdiff:** `BrfProperty` med centroid: 28→44 (+16). `BrfBuilding` med minst ett BRF-130-attribut: 207→550 (+343). `VERIFIED` oförändrat: 1334.

**Databas/schema:** Inga schemaändringar (en additiv modul-export, `LANTMATERIET_PROPERTY_LOOKUP` från `PhysicalAddressModule`). **API:** Inga API-förändringar. **Frontend/UI:** Ingen ändring.

**Tester:** **282/282 backend-testsviter, 3785/3785 tester (+34 nya)** - canonical mode-klassificering, ren merge-logik, 29 integrationstester (eligibility/dry-run/samtliga klassificeringsutfall/cross-mode-isolering åt båda hållen/enabled=false/saknad provenance/isolerade fel/idempotens/scope-isolering/provenance-bevarande/batchgräns). `tsc` ren. ESLint 141 oförändrat. BRF-131s egen svit bekräftat oförändrad/grön efter refaktoreringen.

**Kvarstående:** 40 register-unit-BRF återstår oreverifierade (61 eligible - 21 skrivna). De 9 STRUCTURAL_CHANGE-fallen har ingen egen granskningsvy (samma begränsning som BRF-131). Faxefjäll kvarstår exkluderad tills dess öppna undantag löses.

**Nästa rekommenderade steg:** (1) Ytterligare ≤25-batchar mot de kvarvarande 40, en batch i taget. (2) Fortsätta BRF-131s egna kvarvarande 1249 adressbaserade batchar (oberoende spår). (3) Överväg en gemensam granskningsvy för STRUCTURAL_CHANGE/IDENTITY_CONFLICT från båda runnrarna.

**ABSOLUT STOPPREGEL EFTERLEVD:** Exakt EN register-unit-batch på 25 BRF kördes. Ingen bred population av de återstående 40. BRF-129/130/131 gjordes inte om. BRF-131s adressbaserade runner rördes inte (endast en bakåtkompatibel, regressionsfri refaktorering av en delad hjälpfunktion). Ingen Git-operation utfördes.

## SPRINT BRF-131 — Controlled Physical Identity Reverification (2026-09-12)

**Status: KLAR.** Byggde en säker, observerbar, återupptagbar process för att omverifiera redan VERIFIED fysiska identiteter mot Lantmäteriet på nytt, så BRF-130s nya attribut (`isMainBuilding`/`constructionYear`/fastighetscentroid) kan fyllas i från kanonisk data. Sprinten förbjöd EXPLICIT bred, automatisk population av hela registret - endast kontrollerade pilotkörningar, avslutade med exakt EN batch på max 25 BRF.

**Ny modul** `backend/src/physical-address/reverification/`: tre-lagers beslutsseparation (eligibility → change classification → safe persistence), samma princip som redan krävs av CLAUDE.md för BRF-129s undantagsflöde. Återanvänder `PhysicalIdentityService.resolve()` (redan read-only) för klassificering; ny publik metod `PhysicalIdentityPersistenceService.applyPreResolved()` applicerar en redan utförd upplösning genom samma degraderings-/kollisionsskydd som `verifyAndPersist()`, utan ett andra Lantmäteriet-anrop. `classifyReverification()` skiljer `NO_CHANGE`/`ATTRIBUTE_ENRICHMENT` (null→känt värde, enda auto-applicerbara klassen)/`STRUCTURAL_CHANGE` (ett känt värde ändras, eller fastigheter/byggnader tillkommer/försvinner - alltid konservativt)/`IDENTITY_CONFLICT`/`SOURCE_UNAVAILABLE`/`ERROR`. Ny CLI `physical-identity-reverification.cli.ts` (samma manuella DI-mönster som `designation-recovery.cli.ts`): `--list`/`--brf-ids=`/`--dry-run` (default)/`--apply` (kräver `MAX_BATCH_SIZE=25`, ingen implicit `--all`). Shrinking-target-safety (BRF-083-regeln) satisfierad genom konstruktion: `findEligibleCandidates()` beräknar hela det aktuella eligible-setet och slicear i JS, `run()` opererar alltid på en explicit, externt frusen `brfIds`-array.

**Kritiskt pilotfynd (STEG 10, upptäckt genom att faktiskt köra dry-run mot verkliga, namngivna BRF):** `PhysicalIdentityService.resolve()` gör alltid en ADRESS-först upplösning. En identitet ursprungligen verifierad via den registerenhet-baserade vägen (BRF-125/127/129s fastighetsbeteckning-recovery, 62 av 1334 VERIFIED BRF) fick vilseledande `UNRESOLVED`→`IDENTITY_CONFLICT` vid ett adressbaserat omförsök (bekräftat mot Jakten, Matrosen, Norra Liden 5-23). Åtgärdat med en ny `isAddressBasedVerification()`-gate, tillämpad i BÅDE eligibility-frågan och per-mål-bearbetningen (försvarsdjup, kontrollerad FÖRE något Lantmäteriet-anrop) - dessa 62 BRF skippas nu med en ärlig anledning i stället för att felklassificeras. En registerenhetsbaserad reverification-väg är medvetet UTANFÖR denna sprints scope.

**Pilotverifiering (tre steg):**
- **Pilot A (dry-run, 5 namngivna BRF):** Dalen nr 26/Kerstins Gård → `NO_CHANGE` (korrekt, redan omverifierade i BRF-130); Jakten/Matrosen/Norra Liden 5-23 → `SKIPPED` (korrekt, efter fixen ovan). DB-hash identisk före/efter - 0 skrivningar bekräftat.
- **Pilot B (skarp, 5 verkliga BRF: Axet, Beryllen, Furan 12, Gamlestadstorget, Grimberget):** samtliga `ATTRIBUTE_ENRICHMENT`, samtliga skrivna. Verifierad exakt diff (fastighetscentroid ifylld, byggnadsattribut ifyllda där Lantmäteriet hade data). `first_verified_at` oförändrat på samtliga fem, `last_verified_at` uppdaterat - degraderingsskyddet fungerade exakt som avsett. 0 rader utanför målsetet påverkade.
- **Pilot C (frusen batch, exakt 25 BRF, dry-run och sedan sharp mot IDENTISK lista):** klassificeringen var bit-för-bit identisk mellan dry-run och sharp (target-set-identitet bekräftad) - 16 `ATTRIBUTE_ENRICHMENT` (skrivna), 8 `STRUCTURAL_CHANGE` (fastigheter/byggnader ändrade hos flerfastighets-BRF, korrekt blockerade), 1 `IDENTITY_CONFLICT` (HSB Järnbrott degraderades till `UNRESOLVED` vid ny upplösning - degraderingsskyddet blockerade skrivningen helt, status/`first_verified_at` helt orörda). 0 rader utanför de 25 påverkade.

**Databas/schema:** Inga schemaändringar. **API:** Inga API-förändringar (ny CLI, inget nytt endpoint). **Frontend/UI:** Ingen ändring - inget genuint behov identifierat.

**Datapåverkan:** 21 BRF fick BRF-130-attribut ifyllda (5 Pilot B + 16 Pilot C). `BrfProperty` med centroid: 7 → 23. `BrfBuilding` med minst ett BRF-130-attribut: 29 → 195. `VERIFIED`-antalet oförändrat på 1334 (ingen ny/degraderad identitet). 0 BRF utanför de 30 explicit angivna pilotmålen påverkade. **Återstår efter denna sprint: 1249 adressbaserade VERIFIED BRF med minst ett saknat BRF-130-attribut, plus ~62 registerenhetsbaserade BRF permanent utanför denna runners scope.**

**Tester:** 279/279 backend-testsviter (**3751 tester, +38 nya**: 19 rena enhetstester + 19 integrationstester mot riktig dev-DB med en `FakeResolver`-stub). `tsc` ren. ESLint 141 förbefintliga problem oförändrat (en `require-await`-regression upptäcktes och fixades under utveckling, innan baslinjen någonsin lämnade 141). Byggd via `npm run build` (watch-mode stoppad enligt BRF-094-proceduren), kört som kompilerad CLI. `scripts\restart.ps1` kört efteråt, `scripts\status.ps1` bekräftar 1 backend + 1 frontend + 0 orphans.

**Kvarstående:** Registerenhet-baserad reverification (62 BRF) stöds inte - kräver en egen sprint. 1249 adressbaserade VERIFIED BRF återstår oreverifierade. `STRUCTURAL_CHANGE`/`IDENTITY_CONFLICT`-fall har ingen egen granskningsvy (syns bara i CLI-rapportens JSON).

**Nästa rekommenderade steg:** (1) En dedikerad sprint för registerenhetsbaserad reverification. (2) Ytterligare kontrollerade ≤25-batchar mot den kvarvarande 1249-listan, en batch i taget enligt exakt samma mönster - ALDRIG en bredare, automatisk population. (3) Överväg en granskningsvy för `STRUCTURAL_CHANGE`/`IDENTITY_CONFLICT` om batchvolymen gör CLI-JSON otillräcklig.

**ABSOLUT STOPPREGEL EFTERLEVD:** Exakt EN kontrollerad batch på 25 BRF kördes (Pilot C). Ingen andra batch. Ingen bred population av de återstående 1249 påbörjades, trots att alla tester var gröna och tusentals mål återstår. BRF-130 gjordes inte om. BRF-129s `resolveChainCore()`-fynd lämnades orört. Ingen Git-operation utfördes.

## SPRINT BRF-130 — Physical Building & Map Integration (2026-09-12)

**Status: KLAR.** BRF-129 var terminalt avslutad och gjordes INTE om. STEG 0-inventeringen visade att huvuddelen av den efterfrågade "BRF → adress → fastighet → byggnad → koordinat → karta → bild"-kedjan REDAN fanns (BRF-117A/B/D, BRF-120B, BRF-121, BRF-116F): `PhysicalIdentity` var redan den canonical modellen (STOPPREGELN tillämpad - ingen parallell DTO byggdes), `BrfMapCard`/`LeafletParcelMap` renderade redan multi-property/multi-building-geometri, och `selectStreetViewAddressInput()` prioriterade redan en VERIFIED fysisk adress. Sprinten begränsades därför till de VERKLIGA kvarstående luckorna, funna genom noggrann inventering.

**Verkliga luckor identifierade och åtgärdade:**
1. **Lantmäteriets EGNA `huvudbyggnad`/`nybyggnadsar`-fält (Byggnad Direkt v3s `byggnadsattribut`) lästes aldrig ut** - fanns i den råa API-kontraktstypen (`byggnad.dto.ts`) men kastades bort i `resolveChainCore()`. Nu extraherat, trätt igenom hela kedjan (`RawBuilding` → `PhysicalIdentityBuilding` → `BrfBuilding.isMainBuilding`/`constructionYear`, ny migration) och använt som en ÄKTA, aldrig gissad primary-building-regel (`selectPrimaryBuilding()` i frontend `map-view.ts`): exakt en byggnad totalt ⇒ alltid otvetydig; 2+ byggnader kräver att Lantmäteriet självt pekar ut EXAKT EN som huvudbyggnad, annars `null`.
2. **`BrfProperty` saknade en beräknad centroid** - samma `wgsGeometryCentroid()` som redan användes för byggnader användes aldrig för fastighetsgeometrin. Nu beräknad och persisterad (`centroidLat`/`centroidLng`, ny migration).
3. **Kartans koordinatprioritet var bakvänd** jämfört med sprintuppdraget (adress FÖRE byggnad) och saknade en tredje, fastighetscentroid-baserad fallback-nivå helt. Omordnad i `deriveMapView()`: byggnad (om otvetydig) → adress → fastighetscentroid (om otvetydig) → en sista, medvetet bevarad BRF-117C-fallback (en enda byggnad med centroid bland flera utan känd huvudbyggnad). Ny `coordinateSource`-etikett ("Byggnadens centrum"/"Adressens koordinat"/"Fastighetens centrum") visas i kartkortets "Visa källa"-panel.
4. **"Fastighet"/"Byggnader" i plain svenska saknades i "Om föreningen"-översikten** - fanns bara inuti kartkortets tekniska "Visa källa"-panel. Ny `PhysicalPropertyAndBuildingRows` i `AboutCard`, källa: samma redan hämtade `PhysicalIdentity` (inget nytt anrop) - visas ENDAST när identiteten är VERIFIED (undviker en dubblerad, förvirrande "Saknas" bredvid "Fysisk adress"-radens egen statusförklaring för CONFLICT/UNRESOLVED/box-adress).

**Pilotverifiering (STEG 8, live Lantmäteriet-anrop mot exakt 2 namngivna BRF, ingen bred population):** Dalen nr 26 (1 byggnad) - Lantmäteriet angav `huvudbyggnad: false` för den, ändå korrekt vald som primär (byggår 1939 visas) tack vare `selectPrimaryBuilding()`s "exakt en byggnad totalt är alltid otvetydig"-regel - **ett verkligt, oplanerat fynd korrigerat under pilotverifieringen själv** (den ursprungliga regeln hade felaktigt gett `null` här). Kerstins Gård (6 byggnader, samtliga `huvudbyggnad: false`) - korrekt `null` (genuint tvetydigt), kartan visar alla 6 byggnadspolygoner, koordinat föll korrekt tillbaka till adressen. Ytterligare 3 browserstickprov: en CONFLICT-BRF (Hällskriften - "Behöver granskas", inga Fastighet/Byggnader-rader), en box-adress-BRF (Godhemsplatsen - "Inte verifierad", box korrekt aldrig behandlad som fysisk plats). 0 konsolfel i samtliga.

**Databas/schema:** migration `20260924090000_brf_130_physical_building_attributes` - `BrfProperty.centroidLat/centroidLng` (nya, nullable), `BrfBuilding.isMainBuilding/constructionYear` (nya, nullable). Bakåtkompatibelt - befintliga rader (skrivna före migrationen) har `null` i de nya kolumnerna tills en framtida omverifiering fyller i dem.

**Tester:** 277/277 backend-testsviter (**3713 tester, +3 nya**: `huvudbyggnad`/`nybyggnadsar`-extraktion, fastighetscentroid/byggnadsattribut-roundtrip via DB). 91/91 frontend (+12 nya: `selectPrimaryBuilding()`, koordinatprioritetsordning, `coordinateSource`). `tsc` ren (backend+frontend). ESLint 141 förbefintliga problem oförändrat, 0 nya.

**Kvarstående:** Byggnadstyp/ändamål (`byggnadsandamal`) undersöktes inte - fanns ingen indikation i det redan lästa `byggnadsattribut`-kontraktet att det är tillgängligt utan en separat verifiering, och "gissa aldrig byggnadsdata" utesluter att lägga till ett fält utan bekräftad källa. Mobilbredds-verifiering gjordes via CSS-granskning (samma redan etablerade, responsiva `flex`/`grid`-mönster som existerande, godkända kort) snarare än en faktisk viewport-ändring - webbläsarverktygets `resize_window` gav inkonsekventa resultat i denna miljö. De 1000-tals redan VERIFIED BRF:erna har `isMainBuilding`/`constructionYear`/fastighetscentroid = `null` tills en framtida omverifiering (ingen bred omverifiering gjord denna sprint - utanför scope, ingen skriv-genombrott behövdes för detta).

**Nästa rekommenderade steg:** Om `isMainBuilding`/`constructionYear`/fastighetscentroid ska fyllas i brett för redan VERIFIED BRF:er krävs en egen, dedikerad omverifieringssprint (påverkar tusentals rader, kräver en kontrollerad, chunkad körning enligt etablerat mönster). Undersök om Byggnad Direkt v3 även exponerar `byggnadsandamal` (byggnadstyp) i en riktig verifiering. Fortsätt lösa BRF-129s kvarstående öppna undantag (Blåvalen/Nordosten väntar fortfarande på `resolveChainCore()`s multi-polygon-fix).

**STOPPREGEL:** Ingen parallell canonical-modell byggdes (STOPPREGELN tillämpad efter inventering). Ingen bred population av nya attribut. Ingen ny Street View-integration (BRF-116F återanvänd oförändrad). EEA-separationen mellan Street View och karta är oförändrad och overifierad-oregresserad (samma 3 redan existerande, gröna tester).

## SPRINT BRF-129 — Physical Identity Exception Review & Resolution (2026-09-11)

**Status: KLAR.** Byggde ett säkert, återanvändbart granskningsflöde för de fysiska identitetsundantag (AMBIGUOUS/NO_MATCH/CONFLICT) som den automatiska pipeline-kedjan inte kan avgöra säkert. Sprinten skulle INTE maximera antalet VERIFIED BRF - målet var att göra undantagen begripliga, granskningsbara och säkert lösbara utan specialskript eller direkta DB-ingrepp.

**STEG 2/3 (ny datamodell + tjänst, DB-only):** Ny modell `PhysicalIdentityExceptionReview` + tre enums (`PhysicalIdentityExceptionReason` - lookup outcome/review reason/review decision hålls strikt isär; `PhysicalIdentityFindingClassification`; `PhysicalIdentityExceptionDecision`), migration `20260923090000_brf_129_physical_identity_exception_review` (skapad manuellt - `prisma migrate dev`s shadow-DB replayade inte den historiska BRF-059-migrationen i denna miljö, se ARCHITECTURE.md). Ny `PhysicalIdentityExceptionService` (`backend/src/physical-address/physical-identity-exception/`, samma undermappsprincip som `designation-recovery/`): `listExceptions()`/`getExceptionDetail()` är rena DB-läsningar (0 Lantmäteriet-anrop, verifierat med ett test som INTE köar något i den fejkade Lantmäteriet-klienten). En ren `classifyExceptionReason()` föreslår en trolig orsak (aldrig bindande) - Levenshtein-baserad variant-detektion (typo/OCR, kräver identiskt block:enhet).

**STEG 6/7 (gransknings-/beslutsflöde + skarp skrivväg):** `POST /physical-identity-exceptions/:brfId/:designation/decision` - fem tillåtna beslut (APPROVE_EXACT_MATCH/MARK_CANONICAL_EQUIVALENT/KEEP_UNRESOLVED/REJECT_FINDING/MARK_CONFLICT), en `reviewVersion`-hash (samma mönster som BRF-114:s `computeReviewVersion()`) skyddar mot samtidiga/inaktuella beslut. APPROVE_EXACT_MATCH återanvänder EXAKT samma canonical skrivväg som BRF-127/128 (`verifyAndPersistFromRegisterenhet`/`addPropertyFromRegisterenhet`, valt mot en FÄRSK statusläsning). **Ny, egen guard krävdes:** CLAUDE.md dokumenterar sedan BRF-125 att `decidePhysicalIdentityPersistence()` bara skyddar en redan VERIFIED rad - varje ny skrivväg måste själv blockera CONFLICT. Denna tjänst gör det explicit (testat) - CONFLICT löses aldrig av detta flöde, bara av den separata STEG 9-revisionen.

**Frontend (STEG 6 UI):** Ny lista `/physical-identity-review` (samma mönster som `/bolagsverket-review` - READ-ONLY, länkar ut). BRF-116-principen efterlevd: det faktiska beslutet fattas i en ny `PhysicalIdentityExceptionPanel`-komponent på `/brf/[id]` (renderas bara när BRF:en faktiskt har minst ett undantag - stör aldrig övriga ~2150 BRF-sidor, verifierat: 0 tecken HTML för en kontroll-BRF utan undantag).

**STEG 4 (manuell utredning Blåvalen/Nordosten) - VIKTIGT FYND:** Ett live, read-only Lantmäteriet-anrop (ny pilot `lantmateriet/fastighetsindelning/pilot/brf129-ambiguous-investigation.pilot.cli.ts`, ingen Prisma-import, körd via ts-node utan att röra `backend/dist/`) visade att BÅDA "AMBIGUOUS"-fallen i verkligheten är EN otvetydig registerenhet vardera, bara uppdelad i 3 separata ytpolygoner (etikett `X:Y>1/>2/>3`, sannolikt kopplat till samfällighets-delägarskap) - klassificerade RESOLVABLE_EXACT. Ett försök att godkänna dem via den nya APPROVE_EXACT_MATCH-vägen avslöjade dock en GENUIN, ALDRIG TIDIGARE EXERCERAD brist i den delade kedjeupplösningen (`lantmateriet-property-lookup.ts`s `resolveChainCore()`): den skapar EN `BrfProperty` PER Fastighetsindelning-YTA, inte per registerenhet - eftersom varje tidigare EXACT_MATCH-fall alltid haft exakt 1 yta (annars hade klassificeraren redan gett AMBIGUOUS) har detta kodpath aldrig körts förut. Resultatet blev 3 dubblerade `BrfProperty`-rader per BRF. **Åtgärd:** båda skrivningarna återkallades OMEDELBART (scopad radering av de två nyskapade `brf_physical_address`-raderna + deras respektive 3 `brf_property`-rader, verifierat 0 kvarvarande rader), fysisk identitet återställd till UNRESOLVED, och ett nytt KEEP_UNRESOLVED-beslut dokumenterar fyndet fullständigt. Bristen i `resolveChainCore()` är medvetet INTE fixad i denna sprint (utanför scope - en ändring i delad, redan validerad kedjelogik kräver en egen, dedikerad granskning) - dokumenterad som rekommenderat nästa steg.

**STEG 5 (Höjdena/Norra Liden "stuck main finding"):** Höjdenas genuint aldrig lösta "Vallgraven 37:11" (saknar "Inom"-prefixet, BRF-128-fyndet) visade sig vid ett live-uppslag vara EN ny, egen, tredje registerenhet (skild från de redan VERIFIED "Inom Vallgraven 37:12"/"41:7") - godkänd via APPROVE_EXACT_MATCH, EXAKT 1 property skapad (inget dubbleringsproblem här - en enda yta). De två KVARVARANDE truncated-fynden ("Vallgraven 37:12"/"41:7") markerades MARK_CANONICAL_EQUIVALENT mot sina redan lösta motsvarigheter - ingen ny skrivning, bara en klassificering för framtida completeness-beräkning. Samma "Inom X"-mönster hittades och löstes för Norra Liden 5-23s "Vallgraven 62:13" → "Inom Vallgraven 62:13" (1 ny, ren VERIFIED-fastighet). Ytterligare två genuina stavnings-/OCR-varianter (Nyckelns "Källtorp"→"Kålltorp", Jaktmarkens "Rambergstaden"→"Rambergsstaden") markerades MARK_CANONICAL_EQUIVALENT.

**STEG 9 (READ-ONLY konfliktrevision, INGEN bulk-resolution):** Av 88 totala CONFLICT-rader i `brf_physical_address` är bara 2 BRF (3 `PropertyDesignationLookup`-rader) faktiska designation-baserade fynd i denna sprints system - de återstående ~86 är den redan djupgranskade BRF-122A/122B-adresskonfliktpopulationen (0 oförklarade kollisioner strukturellt verifierat i den sprinten, ej omgranskad här). Djupdykning: **Göteborgshus nr 11** hävdar "Bagaregården 36:13" i sin egen årsredovisning - samma registerenhet är redan VERIFIED för en namnlik systerförening, "Göteborgshus nr 1" (troligen Riksbyggen-systerföreningar) - maskinellt olösbart, kräver mänsklig/registerkontroll. **Nordostpassagens** två CONFLICT-rader visade sig bero på en REDAN BEFINTLIG, äldre ADRESS-nivå-konflikt (BRF-122A-eran: "Källorna anger olika fysiska adresser"), inte en ny beteckningskollision - varje ny beteckningskandidat för en redan-CONFLICT-BRF kortsluts korrekt av den befintliga `existingStatus==='CONFLICT'`-spärren. Båda dokumenterade med KEEP_UNRESOLVED, ingen skrivning.

**Resultat (av 14 exceptions i STEG 1-baslinjen):** 6 lösta via det nya, guardade flödet (Höjdena ×3, Norra Liden 5-23, Nyckeln, Jaktmarken), 8 kvarstår genuint öppna och fullständigt dokumenterade (2 AMBIGUOUS väntar på en framtida `resolveChainCore()`-fix, 3 CONFLICT kräver mänsklig/registeruppföljning, 3 NO_MATCH genuint olösta - varav Faxefjälls "Bagaregården 741:10" avslöjades vara en TOMTRÄTT för delade parkeringsplatser, inte föreningens ägda fastighet, ett produktbeslut utanför scope).

**Tester:** 277/277 backend-testsviter (**3710 tester, +26 nya**: 18 rena enhetstester för `classifyExceptionReason()`/`findLikelyVariant()`/`computeExceptionReviewVersion()`, 8 integrationstester för `PhysicalIdentityExceptionService` - täcker STEG 12:s krav: stale-write, CONFLICT-blockering, ogiltig canonical-koppling, append-only-evidens, idempotens, 0-Lantmäteriet-anrop på GET). 79/79 frontend. `tsc` ren (backend+frontend). ESLint 141 förbefintliga problem oförändrat, 0 nya i samtliga nya filer. Browserverifiering: `/physical-identity-review` + `/brf/[id]`-panelen testade end-to-end (inkl. ett fullständigt UI-drivet beslut via riktig tangentbordsinmatning), Blåvalen/Nordosten/Höjdena/Nyckeln/en CONFLICT-BRF/en normal kontroll-BRF, 0 konsolfel.

**Buggar/fynd upptäckta under sprinten:** (1) Den beskrivna `resolveChainCore()`-multi-polygon-bristen (se STEG 4 ovan) - dokumenterad, EJ fixad. (2) Tre granskningsanteckningar fick trasig UTF-8 (mojibake, `curl -d` utan explicit UTF-8-hantering) - upptäckt vid browserverifiering, korrigerat med en riktad `UPDATE` mot exakt dessa tre rader (samma innehåll, ren teckenkodningsfix - ingen sakinnehållsändring).

**Kvarstående:** `resolveChainCore()`s multi-polygon-per-registerenhet-brist (se ovan) blockerar Blåvalen/Nordosten. 3 CONFLICT-fall (Göteborgshus nr 1/11, Nordostpassagen) kräver mänsklig/extern uppföljning. Faxefjälls tomträtt-fastighet väntar på ett produktbeslut om huruvida en tomträtt ska räknas som en egen `BrfProperty`. Havtornet/Näktergalen 8 genuint olösta utan ny evidens. STEG 8 (fullständig completeness-om-beräkning givet CANONICAL_EQUIVALENT-klassificeringarna) gjordes inte som en separat, fristående rapport - klassificeringarna finns persisterade och redo för en framtida completeness-tjänst att konsumera.

**Nästa rekommenderade steg:** Fixa `resolveChainCore()` för att deduplicera flera Fastighetsindelning-ytor med SAMMA registerenhetsreferens till EN `BrfProperty` (en egen, dedikerad sprint - rör delad, redan validerad kedjelogik). Använd granskningsflödet för att sedan lösa Blåvalen/Nordosten. Mänsklig/extern uppföljning av de 3 CONFLICT-fallen. Ett produktbeslut om tomträtter i fysisk identitet-modellen.

**STOPPREGEL EFTERLEVD:** Ingen bred recovery startad. BRF-130 startas inte automatiskt. Ingen generell auto-resolution av AMBIGUOUS/CONFLICT - samtliga 6 lösningar var enskilda, evidensbaserade, mänskligt granskade beslut genom det nya guardade flödet.

## SPRINT BRF-128 — Full Property Evidence Re-extraction & Completeness Audit (2026-09-11)

**Status: KLAR.** LOCAL-FIRST (0 nya webbdiscovery-anrop). Utredde samtliga 15 kvarvarande PARTIAL/NONE-fall manuellt, körde den BRF-127-förbättrade extraktorn över HELA det importerade beståndet (686 dokument, inte bara en riktad delmängd), hittade och fixade ETT nytt, verifierat mönster ("Inom X"-traktprefix), och förde nya fynd genom den oförändrade multi-property-recoveryn.

**STEG 2-5 (utredning av samtliga 15 PARTIAL/NONE):** 7 redan korrekt blockerade (5 CONFLICT - absolut-spärren fungerar; 2 genuina Lantmäteriet NO_MATCH-dödlägen). 4 helt nya, aldrig tidigare försökta kandidater (ingen `PropertyDesignationLookup`-rad alls). 2 completeness-nämnar-inflationer pga stavnings-/OCR-varianter av REDAN verifierade fastigheter (Rambergsstaden/Rambergstaden, Kålltorp/Källtorp) - korrigerade i rapporteringen, ingen fuzzy matching i koden. **Huvudfynd:** Bostadsrättsföreningen Höjdena hade tre NO_MATCH-beteckningar vars källtext i verkligheten säger "**Inom** Vallgraven X" - ett äkta, tvåordigt versalt traktnamn som extraktorn trunkerade.

**STEG 9 (READ-ONLY-omkörning av HELA beståndet, 0 skrivningar):** 686/686 dokument hade användbar text. 19 nya råa fynd, **18 nya STARKA fynd hos 5 BRF** - samtliga manuellt granskade (STEG 12): 0 falska positiva, 2 genuint nya (Höjdenas Inom-fix), 16 re-upptäckter av redan kända beteckningar i TIDIGARE ALDRIG ANALYSERADE äldre årsredovisningar för samma förening (en "bakvänd täckningslucka" bara en full-bestånd-omkörning hittar).

**STEG 11 (minimal parserfix):** `(?:Inom\s+)?` i `property-facts-extractor.ts`s `DESIGNATION`-konstant - ett specifikt, literalt prefixord (4 BRF, 6 verifierade förekomster i korpusen, samtliga "Inom Vallgraven"). 4 nya tester.

**STEG 16 (persist via canonical väg):** 19 nya `PROPERTY_FACTS_MENTION`-rader (18 starka + 1 svag).

**STEG 19/22-23 (recovery dry-run → kvalitetsgrind → skarp population på 10 BRF):** 18 kandidater: 6 EXACT_MATCH, 5 NO_MATCH, 2 AMBIGUOUS, 5 ALREADY_VERIFIED, 0 CONFLICT. Kvalitetsgrind godkänd. Population: **1 ny persisterad fastighet** (Höjdenas "Inom Vallgraven 37:12"). De övriga 5 EXACT_MATCH fångades korrekt av den ADDITIVA skrivvägens EGEN write-time-idempotens (case-variant "Guldheden"/"GULDHEDEN" som klassificeringslagret missade, men skrivlagrets ground-truth-kontroll fångade) - en andra, konkret bekräftelse av BRF-127:s tvålagers-säkerhetsarkitektur.

**STEG 26-28 (idempotens + kollisionsaudit + geografisk sanity):** 0 nya skrivningar vid omkörning (11 ALREADY_VERIFIED). 0 strukturella kollisioner. Ny fastighet: Kungshöjdsgatan 6, Göteborg - korrekt.

**Karttäckning:** FÖRE: 1333/2152. EFTER: **1333/2152 (61,9 %, oförändrad BRF-räkning - additiv fastighet till en redan VERIFIED BRF, ingen ny identitet).** NEW_VERIFIED_BRF: 0. NEW_PROPERTIES_ON_ALREADY_VERIFIED_BRF: 1.

**Property completeness:** FÖRE och EFTER: 177 COMPLETE, 4 PARTIAL, 11 NONE (oförändrat på bucket-nivå - den nya fastigheten gick till en BRF som förblir PARTIAL, om än förbättrad internt).

**Tester:** 274/274 backend-testsviter (3684 tester, +4 nya). 79/79 frontend. `tsc` ren. ESLint 141 förbefintliga problem oförändrat. Browserstickprov (Höjdena, Masthugget, Nyckeln/PARTIAL, Nordosten/AMBIGUOUS): samtliga korrekta, 0 konsolfel, ingen frontend-kodändring.

**Kvarstående:** `ExtractedFinding` saknar ett extraktorversionsfält (permanent begränsning, fallback = "kör hela beståndet" i framtida liknande sprintar). Höjdenas ursprungliga trunkerade "Vallgraven 37:11"-fynd kan inte korrigeras automatiskt (append-only/per-sida-dedup upptar redan sidans enda EXPLICIT-plats) - kräver ett framtida manuellt granskningsflöde. 2 AMBIGUOUS (Blåvalen, Nordosten) väntar på mänsklig granskning. De 6 kända CONFLICT-fallen oförändrade.

**Nästa rekommenderade steg:** Mänsklig granskning av de 2 nya AMBIGUOUS-fallen. Överväg ett generellt "korrigera en enskild felaktig finding"-granskningsflöde för Höjdena-liknande fall. Fortsatt mänsklig granskning av de 6 kända CONFLICT-fallen.

## SPRINT BRF-127 — Multi-property recovery + PROPERTY_FACT-extraktionsgap (2026-09-11)

**Status: KLAR.** Två delar. DEL 1 fixade BRF-125/126:s kända multi-property-dedup-gap (en BRF kan nu få 0..N fastigheter, inte bara 1). DEL 2 analyserade och täppte till fyra genuina extraktionsluckor i `property-facts-extractor.ts` med enbart redan lokal data (ingen ny extern datainsamling).

**DEL 1 (STEG 0-17):** Regressionstest skrevs och bekräftades GRÖNT mot den OFIXADE koden FÖRST (bevisade: en BRF med 3 distinkta beteckningar gav bara 1 lookup-kandidat). Rotorsak: (a) `loadCandidates()` valde EN vinnare PER BRF (majoritetsröst), inte en per unik beteckning; (b) `applyResolved()`s "ersätt alltid helt"-semantik hade raderat en redan skriven fastighet vid en andra skrivning. Fix: ny per-designation-idempotens (`alreadyResolvedNormalizedDesignations`, källa: `PropertyDesignationLookup` korsverifierad mot persisterade `BrfProperty`) ersatte den blanka per-BRF-VERIFIED-kortslutningen (CONFLICT-blocket HELT oförändrat); ny dedup-nyckel (brfId, normaliserad beteckning); ny additiv skrivväg `addPropertyFromRegisterenhet()` (lägger till EN fastighet utan att röra befintliga, property-collision-guarden oförändrad, degraderar aldrig vid avvisning); skrivbeslutet (`verifyAndPersistFromRegisterenhet` kontra `addPropertyFromRegisterenhet`) görs mot en FÄRSK statusläsning vid varje skrivtillfälle.

**Read-only-audit (STEG 11):** av 177 BRF med minst en beteckning hade 36 (20 %) 2+ unika beteckningar, max 9 (Bostadsrättsföreningen Masthugget). INTE ett sällsynt randfall.

**Population (STEG 14-17):** Dry-run 36 BRF (122 kandidater): 98 EXACT_MATCH, 16 ALREADY_VERIFIED, 6 NO_MATCH, 2 CONFLICT (en BRF med redan CONFLICT - båda dess kandidater korrekt blockerade). Kvalitetsgranskning av SAMTLIGA 98 EXACT_MATCH: 0 dubbletter, 0 kors-BRF-kollisioner. Skarp population: **81 nya VERIFIED fastigheter (100 % skrivframgång), 0 fel, 0 strukturella kollisioner.**

**DEL 2 (STEG 18-29):** Live-omräkning (regel: "live DB är facit") gav **140** BRF med årsredovisning men utan PROPERTY_FACT - inte det tidigare citerade "76" (som var snävare scopat). 40 av dessa hade ALDRIG körts genom extraktionen alls (ren processrestans). Manuell granskning av 25 av de 100 genuint "körda men 0 träff"-fallen fann FYRA nya, verifierade mallmönster (gemen "fastighetsbeteckning", "äger och förvaltar fastigheten X", "har beteckningen X", "förvärvade fastigheten/erna X") + ett PDF-artefaktfel (mellanslag efter kolon, "39: 15"). Minimal, källbelagd fix i `property-facts-extractor.ts`. Omkörning (0 externa anrop, ren lokal regexanalys på redan textextraherade dokument) gav **28 nya PROPERTY_FACTS hos 16 BRF**, varav **5 ledde till en helt NY VERIFIED fysisk identitet.**

**Karttäckning:** FÖRE: 1328/2152. EFTER: **1333/2152 (61,9 %, +5 BRF med helt ny identitet).**

**PROPERTY COMPLETENESS-KPI (ny, rapportbaserad):** 177 COMPLETE, 4 PARTIAL, 11 NONE (bland samtliga BRF med minst en beteckning - de flesta PARTIAL/NONE ligger utanför denna sprints riktade 36+16-batcher).

**Tester:** 274/274 backend-testsviter (3680 tester, +20 nya: 2 ren logik, 3 designation-recovery-integration, 9 additiv-skrivväg-integration, 6 extraktor). 79/79 frontend. `tsc` ren. Browserstickprov: 9-fastigheter/2-fastigheter/CONFLICT - samtliga korrekta, 0 konsolfel, INGEN frontend-kodändring behövdes (BRF-121:s härdning bar).

**Buggar/fynd:** Huvudbuggen (se DEL 1). Ett genuint arkitekturellt fynd: 17/33 ALREADY_VERIFIED-utfall i populationen fångades INTE av klassificeringens per-designation-idempotens (som inte kände till äldre, adress-baserat verifierade fastigheter) utan av den ADDITIVA skrivvägens EGEN, oberoende ground-truth-kontroll - bekräftar ett avsett tvålagers säkerhetsdesign, inget kodfel. En egen regex-bugg ("fastigheten"+"rna" ≠ "fastigheterna" - böjningsändelserna "en"/"erna" läggs båda direkt på stammen) hittad och fixad under utvecklingen.

**Kvarstående:** Elliptisk beteckningsuppräkning ("X 1:28, 1:30, 29:1") hanteras inte (bedömt för riskabelt för en minimal fix). 4 PARTIAL + de flesta av 11 NONE-completeness-BRF ligger utanför denna sprints scope. Ingen ny extern datainsamling gjord - BRF utan årsredovisning helt opåverkade. De 6 kända CONFLICT-fallen och 22 BLOCKED_SHARED_ADDRESS oförändrade.

**Nästa rekommenderade steg:** Elliptisk uppräkning i extraktorn (kräver försiktig design). Undersök övriga ~84 outforskade "0 träff"-BRF. Riktad undersökning av de 4 PARTIAL-completeness-BRF:erna. Mänsklig granskning av de 6 CONFLICT-fallen.

## SPRINT BRF-126 — Årsredovisningsinhämtning för kartrecovery (2026-09-11)

**Status: KLAR — Pilot 25 + Batch 100 körda, medvetet STOPP efter mätning (mycket låg yield).** Byggde EN NY orkestrering (`brf126-map-recovery-orchestrator.mjs`, ren HTTP-klient mot redan befintliga endpoints - Deep Check, dokumentinkorgen, årsredovisningsextraktion) för att hitta/importera nya årsredovisningar för BRF:er utan karta, och köra dem genom BRF-125:s oförändrade designation-recovery.

**STEG 1-3 (baseline + targetpopulation, live DB):** 2152 BRF, 1326 VERIFIED (61,6 %). WITHOUT_TRUSTED_MAP 826: grupp A (ingen årsredovisning) 739, grupp B (årsredovisning, ingen property fact) 76, grupp C (property fact, redan uttömd) 11. Grupp A per blockeringsorsak: BOX 471, NO_LANTMATERIET_MATCH 160, SOURCE_CONFLICT 50, PROPERTY_COLLISION 28, MANAGER_ADDRESS 11, SHARED_ADDRESS_RISK 11, CARE_OF 8.

**STEG 4-5 (arkitektur, ingen ny crawler):** Bekräftade att EXISTING→BOLAGSVERKET→WEBSITE→BROKER→MANAGER→SVENSKBRF→BRAVE redan är `DeepCheckService` (BRF-109/BRF-100). MANAGER fortsatt PAUSAD, BOLAGSVERKET fortsatt stub. Dedup sker redan internt per räkenskapsår.

**STEG 18-21 (Pilot 25 + Batch 100):** Pilot 25 (CARE_OF/MANAGER_ADDRESS/BOX-tyngd): 1 ny årsredovisning, ingen användbar beteckning. Batch 100 (samtliga BOX): 1 BRF med 3 nya årsredovisningar och en **genuin, nu bekräftad multi-property-BRF** (Rambergsstaden 74:8/74:9/74:10 - tre distinkta fastigheter). Ett självläkande ~60-70-minuters backend-avbrott (samma mönster som BRF-064/BRF-122B) inträffade under Batch 100 - checkpoint/resume-mekanismen hanterade det korrekt utan datakorruption.

**Buggar (i det NYA orkesteringsskriptet, ej produktionskod), båda fixade under sprinten:** (1) fel fältnamn vid tolkning av `commit()`s svar. (2) saknat `check-fetch-status`-anrop före `fetch-preview` för en nyss upptäckt kandidat (fetchStatus=UNKNOWN) - orsakade att multi-property-fyndets tre kandidater initialt felaktigt avvisades, korrigerat.

**Viktigt fynd (STEG 12-13):** BRF-125:s per-BRF-dedup valde bara EN ("74:9") av de tre genuina fastigheterna - de andra två klassificerades aldrig (BRF:en blev `ALREADY_VERIFIED` efter första skrivningen). Bekräftar CLAUDE.md:s tidigare varning att multi-property var obevisat - nu MÄTT, med ett konkret exempel. Ingen fix byggd (utanför scope), dokumenterat som kvarstående begränsning.

**Karttäckning:** FÖRE: 1326/2152 (61,6 %). EFTER: **1327/2152 (61,7 %, +1 BRF).** Årsredovisningar: 687→**691** (+4), unika BRF med årsredovisning: 335→**337** (+2).

**Yield (125 mål bearbetade):** import rate 1,6 % (2/125), property-fact rate 0,8 % (1/125), ny-karta-rate 0,8 % (1/125). **Beslut: STOPP efter Batch 100** (STEG 24s egen princip - mycket låg yield, ingen bred population av resterande ~614 grupp A-mål kördes).

**Tester:** 274/274 backend-testsviter (3664 tester, +8 nya - en tidigare transient testkollision reproducerades inte denna gång), 79/79 frontend. `tsc`/ESLint rena. 0 strukturella kollisioner, idempotens bekräftad, geografisk sanity 8/8, browserstickprov 0 konsolfel.

**Kvarstående:** Grupp B (76 BRF med årsredovisning men ingen extraherad beteckning) och grupp C:s 11 redan uttömda kandidater orörda. BRF-125:s multi-property-dedup-gap kvarstår. 0 manual-upload-backlog från denna sprints mål.

**Nästa rekommenderade steg:** Bedöm om bred discovery mot resten av grupp A är kostnadseffektiv givet den mycket låga yielden, eller om en bättre källa behövs. Överväg multi-property-stöd i BRF-125:s dedup. Undersök grupp B:s extraktionslucka.

## SPRINT BRF-125 — Fastighetsbeteckning → skyddad Lantmäteriet-population (2026-09-10)

**Status: KLAR — 54 nya VERIFIED via skyddad, kvalitetsgranskad population.** BRF-124 bevisade capabiliteten (READ-ONLY). BRF-125 byggde den fullständiga produktionslogiken (klassificering, provenance, skrivväg) och genomförde en kontrollerad skarp körning.

**STEG 1-9 (bygge):** Ny ren klassificeringsmodul `designation-recovery.ts` (9 utfall: EXACT_MATCH/NO_MATCH/AMBIGUOUS/MUNICIPALITY_MISMATCH/PARSE_FAILED/SOURCE_INVALID/ALREADY_VERIFIED/CONFLICT/ERROR), återanvänder `parsePropertyDesignation()` och property-collision-guarden oförändrade. `lantmateriet-property-lookup.ts` refaktorerad (delad `resolveChainCore()` för adress- resp. registerenhet-startade kedjor). Ny `verifyAndPersistFromRegisterenhet()` på `PhysicalIdentityPersistenceService` delar 100 % av degraderings-/kollisionsskyddet med den befintliga `verifyAndPersist()`. Ny append-only Prisma-modell `PropertyDesignationLookup` (migration `20260922090000_brf_125_property_designation_lookup`) - en rad PER klassificeringsförsök, oavsett utfall. Ny `DesignationRecoveryService` deduplicerar kandidater PER BRF (417 fynd → 176 unika BRF:er - kritiskt för att undvika motstridiga skrivningar inom samma körning). Ny produktions-CLI `designation-recovery.cli.ts` (`--dry-run`/`--populate`/`--brf-ids=`).

**Arkitekturbeslut:** Den nya DB-vändande koden placerades i `backend/src/physical-address/designation-recovery/` (egen undermapp) - INTE direkt i `physical-address/` (icke-rekursivt strukturellt skrivfrihetstest där) och INTE i `lantmateriet/` (rekursivt BRF-103A-test som kräver 0 Prisma-import där). Den rena logiken (`designation-recovery.ts`) fick ligga kvar i `lantmateriet/fastighetsindelning/`.

**STEG 10 (kvalitetsgranskning, verkligt fynd):** Dry-run mot 176 kandidater: 60 EXACT_MATCH, 3 NO_MATCH, 2 AMBIGUOUS, 111 ALREADY_VERIFIED, 0 CONFLICT. Manuell granskning avslöjade att en av de 60 redan hade en OLÖST `CONFLICT`-status i databasen - klassificeringen skulle ha auto-löst den (`decidePhysicalIdentityPersistence()` skyddar bara VERIFIED, inte CONFLICT). **Åtgärdat innan population:** ny, tidig CONFLICT-kortslutning i klassificeringen. Omkörning bekräftade: 5 (inte 0) kandidater korrekt flyttade till CONFLICT, EXACT_MATCH 60→**55**.

**STEG 11-12 (skarp population + idempotens):** 55 kvalitetsgranskade kandidater kördes. **54 → VERIFIED, 1 → CONFLICT** (Göteborgshus nr 11 delar fastighet med redan VERIFIED Göteborgshus nr 1 - genuin, live-upptäckt kollision, korrekt avvisad). 0 fel. En omedelbar idempotens-omkörning gav 54 ALREADY_VERIFIED + 1 oförändrad CONFLICT + **0 nya EXACT_MATCH** - bekräftat restart-safe.

**STEG 13 (kedjefullständighet):** 53/54 (98 %) fick minst en adress och byggnad.

**Karttäckning:** FÖRE: 1272/2152 VERIFIED. EFTER: **1326/2152 VERIFIED** (CANDIDATE 47→46, CONFLICT 88→88 oförändrat eftersom den nya kollisionen aldrig skrevs till `brf_physical_address`, UNRESOLVED 80→61).

**Tester:** 273/273 backend-testsviter (55 nya tester: 38 ren logik, 6 resolver, 4 persistence-integration, 7 service-integration). En enstaka, bekräftat transient, orelaterad testkollision i en delad testfixtur (reproducerades inte isolerat). `tsc`/ESLint rena. Browserstickprov (1 nypopulerad förening): karta+adresser korrekta, 0 konsolfel. Geografisk sanity: 931/931 nya koordinater inom Sverige.

**Kvarstående:** 3 NO_MATCH + 2 AMBIGUOUS olösta (inget aggressivt löst, som avsett). 6 kända CONFLICT-fall (5 tidigare + 1 nytt, Göteborgshus 1/11) väntar på mänsklig granskning. Den underliggande `decidePhysicalIdentityPersistence()`s generella CONFLICT-skydd (endast VERIFIED skyddas centralt idag) är fortfarande en delad, anropsspecifik ansvarsfördelning - se `CLAUDE.md`/DOKUMENTATION.md för fullständig analys.

**Nästa rekommenderade steg:** Flytta CONFLICT-skyddet in i den delade `decidePhysicalIdentityPersistence()`-kärnan permanent. Mänsklig granskning av de 6 kända CONFLICT-fallen. Fortsatt import av fler årsredovisningar för BRF:er utan känd fastighetsbeteckning.

## SPRINT BRF-124 — Fastighetsbeteckning → Lantmäteriet capability probe (2026-09-10)

**Status: KLAR — CAPABILITY BEVISAD (READ-ONLY, ingen population).** BRF-123 fann att Belägenhetsadress Direkt saknar dokumenterad fastighetsbeteckning→registerenhet-sökning. BRF-124 undersökte de ÖVRIGA integrerade Lantmäteriet-produkterna via officiella kontrakt (aldrig gissning) och en liten, kontrollerad live-prob i VER-miljön.

**STEG 1 (kontraktsinventering, BRF-110-metoden):** Ingen lokal dokumentation fanns för Fastighetsindelning Direkt - hämtade dess officiella OpenAPI-kontrakt via Lantmäteriets egen WSO2-devportal-katalog (samma metod som redan etablerad för Bolagsverket). Sparat till `docs/api/lantmateriet/Lantmateriet-OGC-Features-Fastighetsindelning-v1-swagger.json`.

**STEG 2-5 (endpoint-granskning):** Fastighetsindelning Direkts `registerenhetsomradesytor`-collection har DOKUMENTERADE, exakta attributfilter: `kommunnamn`, `trakt`, `block`, `enhet`, `etikett` (utöver den redan kända `registerenhetsreferens`). Belägenhetsadress Direkt bekräftat sakna detta (samtliga 9 endpoints kontrollerade på nytt). Byggnad Direkt erbjuder inget ytterligare stöd.

**STEG 8-11 (live VER-probe, facit + negativa kontroller):** Fem kända VERIFIED-BRF:er (Dalen nr 26 + fyra andra) användes som facit. Ett första försök gav HTTP 403 (probens eget token-anrop saknade det `scope`-värde produktionen alltid skickar - inte en behörighetslucka, fixat). Med rätt scope: HTTP 200 men 0 träffar - en uppslagning mot ett känt `objektidentitet` avslöjade den FAKTISKA fältsemantiken (kolon-fri beteckning → `block=null, enhet=N`; kolon-beteckning → `block=N1, enhet=N2`; `etikett` är ALDRIG hela beteckningen, bara block/enhet-delen). Med korrekt mappning: **5/5 EXACT_MATCH.** Negativ kontroll bevisade att `trakt`+`enhet` UTAN `kommunnamn` gav 10 träffar - samtliga komponenter krävs tillsammans, ingen fuzzy matching.

**STEG 9/15-16 (adapter + READ-ONLY-körning av de 83 kandidaterna):** Ny, ren modul `property-designation.ts` + ny metod `FastighetsindelningClient.getParcelByDesignation()` + pilot-CLI (BRF-084A/BRF-094-mönstret). En egen bugg (pilotens indata bar kvar ordet "fastigheten"/"fastigheterna" från BRF-123:s regex-fullträff) hittades och fixades under sprinten. Slutresultat: **69/83 (83 %) EXACT_MATCH, 10 NO_MATCH, 4 AMBIGUOUS, 0 ERROR.** **INGEN PhysicalIdentity-rad skrevs** (piloten har ingen databasanslutning alls).

**Capability classification: B. FILTERED_LOOKUP_SUPPORTED.**

**Värdebedömning (STEG 18):** Med capability bevisad blir slutsatsen att importera fler årsredovisningar (739 saknas helt) STARKARE motiverad än BRF-123 trodde - 58 % av redan importerade rapporter gav en extraherbar beteckning, och 83 % av dessa gav exakt Lantmäteriet-träff.

**Tester:** 269→271 backend-testsviter, 3588→3608 tester (+20 nya) gröna. 79 frontend-tester opåverkade. `tsc`/ESLint rena. Ingen produktionsdata ändrad.

**Kvarstående:** Ingen faktisk population gjord (avsiktligt - detta var en capability-prob). En framtida sprint kan populera de 69 bevisat matchande kandidaterna via `getParcelByDesignation()` med samtliga BRF-122A-guards. Genitivform-normalisering ("Mölndals"/"Göteborgs") saknas (2 av 10 NO_MATCH). Ingen strukturerad provenance-kedja (document/sida/evidens→beteckning) finns än.

**Nästa rekommenderade steg:** En separat sprint för att skyddat populera de 69 matchande kandidaterna, samt fortsatt import av fler årsredovisningar för de 739 som saknas.

## SPRINT BRF-123 — Karttäckning för återstående BRF:er utan verifierad karta (2026-09-10)

**Status: KLAR (mindre skala än planerat - transparent, evidensbaserad slutsats, inte en genväg).** Målet var att klassificera exakt varför de 881 BRF som saknade karta efter BRF-122B gjorde det, och återvinna kartor ENDAST med genuint ny, redan tillgänglig evidens - "bättre evidens → fler kartor, inte lägre verifieringskrav → fler kartor". Ingen ny population/omkörning av BRF-122B gjordes.

**STEG 1-3 (baseline + exakt klassificering):** Live-baseline 2152 BRF, 1271 VERIFIED (59,1 %), 881 utan karta, 0 kollisioner. De 881 klassificerades till EXAKT EN primär orsak (summerar exakt): BOX 548, SOURCE_CONFLICT 155, CARE_OF 58, SHARED_ADDRESS_RISK 35, NO_LANTMATERIET_MATCH 35, PROPERTY_COLLISION 34, MANAGER_ADDRESS 12, OTHER 4.

**STEG 4-8 (befintlig data, ingen ny websökning):** 142/881 (16,1 %) har en importerad årsredovisning; 0 broker-fynd; 68/881 har en känd men okrawlad webbplats.

**STEG 5-6 (adress ur årsredovisning):** Regexextraktion + manuell granskning (två regexbuggar hittade och fixade i den EGNA analyskoden, aldrig produktionskod) gav 83 BRF med trolig fastighetsbeteckning, men bara **2 genuint rena, verifierbara byggnadsadress-kandidater** efter att falska positiva (bl.a. en "medlemsexpedition"-adress som INTE är föreningens egen fastighet) uteslutits.

**STEG 9-10 (ny, generell evidensutökning):** Byggde INGET parallellt system - en minimal, bakåtkompatibel `DOCUMENT_EVIDENCE`-källtyp trådades genom den redan existerande, guardade `resolvePhysicalAddress()`-pipelinen (`buildAddressInputs()` → `PhysicalAddressService` → `PhysicalIdentityService` → `PhysicalIdentityPersistenceService.verifyAndPersist()`), plus en ny, frivillig `documentEvidence`-body på `POST .../physical-identity/verify`. Samtliga BRF-122A-guards (delad-adress-risk, property-kollision, degraderingsskydd) gäller helt oförändrat - svag evidens kan aldrig ensam skapa VERIFIED.

**STEG 11 (capability-kontroll, INGEN gissning):** Verifierat mot samtliga 9 dokumenterade endpoints i Belägenhetsadress Direkt-kontraktet: **fastighetsbeteckning som sökparameter stöds INTE av något integrerat Lantmäteriet-kontrakt.** De 83 fastighetsbeteckningskandidaterna kunde därför inte göras skarpa denna sprint - en bekräftad, dokumenterad kapacitetslucka, inte en implementationsbrist.

**STEG 13-16 (RECOVERY_ELIGIBLE + pilot + kvalitetsgrind):** RECOVERY_ELIGIBLE=2 (inte 25 - uppdraget tillät uttryckligen färre "endast där det faktiskt finns stark ny evidens"). Båda kördes: **HSB Brf Järnbrott i Göteborg → VERIFIED** (Flöjtgatan 5-15, GÖTEBORG JÄRNBROTT 102:1, 6 adresser, matchar exakt årsredovisningens "udda nummer"-beskrivning); **Brf Skanstorget i Göteborg → CONFLICT** (ny evidens "4A" mot BRF-postens registrerade "4C" - en ärlig, aldrig tidigare synlig avvikelse för mänsklig granskning, ingen regression). Kvalitetsgrind: 0 falska VERIFIED, 0 oförklarade kollisioner, degraderingsskydd + idempotens bekräftat. **GODKÄND.**

**STEG 20-22 (slutverifiering):** 0 oförklarade kollisioner (1272 VERIFIED totalt). Geografisk sanity OK. Browserverifierat: korrekt karta för Järnbrott, korrekt "behöver granskas" utan karta för Skanstorget, 0 konsolfel. `GET .../physical-identity` fortsatt 0 externa LM-anrop.

**Karttäckning:** FÖRE: 1271/2152 (59,1 %). EFTER: **1272/2152 (59,15 %, +1 BRF).** Kvarstår utan karta: 880.

**Tester:** 269/269 backend-testsviter, 3588/3588 tester (+8 nya) gröna. 79 frontend-tester opåverkade. `tsc`/ESLint rena (ett litet, pre-existerande typfel i `shared-address-risk.ts` hittat och fixat vid baseline).

**Kvarstående:** 739/881 (83,9 %) saknar HELT en importerad årsredovisning. 83 fastighetsbeteckningskandidater väntar på en framtida Lantmäteriet-produkt som stöder sökning från beteckning (obekräftat om en sådan finns). Skanstorget-konflikten (4A vs 4C) kräver mänsklig granskning. De redan kända begränsningarna från BRF-122A/B (4 kollisionspar, 22 BLOCKED_SHARED_ADDRESS) oförändrade.

**Nästa rekommenderade steg:** Importera fler årsredovisningar för de 739 som helt saknar en (den enda källa som gav ett nytt VERIFIED-resultat denna sprint). Kör Deep Check systematiskt mot restpopulationen (0 broker-fynd hittills, sannolikt för att den aldrig körts mot de flesta). En riktad capability-probe mot en eventuell designation-sökbar Lantmäteriet-produkt.

## SPRINT BRF-122B — Full säker kartpopulation (2026-09-09)

**Status: KLAR.** Genomförde den fulla, skyddade populationen BRF-122A medvetet lämnade som checkpoint. Samtliga 1222 eligible mål (dry-run-klassificerade med BRF-122A:s fulla `assessSharedAddressRisk()`-logik) kördes mot den befintliga `POST /brfs/:id/physical-identity/verify`-endpointen, CONCURRENCY=1, ingen kod ändrad i `backend/src` under hela sprinten.

**STEG 0-1 (baslinje):** 0 orphans, 1+1 process, 0 strukturella kollisioner vid start. Full testsvit kördes till en helt ren baslinje: **269/269 suiter, 3580/3580 tester.**

**STEG 2-3 (dry run):** Ny scratchpad-klassificerare kombinerade adressform + BRF-122A:s fulla riskbedömning (inkl. `managingAgentId`/officiell-kommun-jämförelse). Hittade och fixade en klassificeringslucka i det TILLFÄLLIGA dry-run-skriptet (engelsk "Mailbox"-notation missades av box-mönstret) - påverkade aldrig produktionskod. Resultat: **1222 WOULD_ATTEMPT**, 22 BLOCKED_SHARED_ADDRESS (samtliga korrekta 3+-delare, 0 falska positiva för legitima 2-/3-vägsdelningar som Karlatornet), 605 uteslutna (box/c-o/förvaltare/interna konflikter), 265 redan i pipeline.

**STEG 4-13 (körning + löpande revision):** Samtliga 1222 mål bearbetade (~3h45min huvudkörning). **Fem transienta backend-avbrott** upptäcktes och dokumenterades under den ~5,5h sammanhängande processen, med ett tydligt **~63-67-minutersmönster** (17:11, 18:16, 19:19, 20:22, 21:29 UTC) - matchar starkt det redan dokumenterade BRF-064-fyndet ("nest start --watch kraschar efter ~60 min sammanhängande belastning"), nu bekräftat även för en icke-OCR, I/O-bunden sekventiell körning. INTE orsakat av någon kodändring - `backend/src` rördes aldrig under sprinten. Checkpointens resumeringslogik hanterade samtliga avbrott säkert (0 dataförlust, Prisma-transaktioner rullas rent tillbaka). Åtta periodiska strukturella kollisionsrevisioner under körningen: **0 träffar, samtliga.**

**STEG 5-11 (recovery):** Två recovery-rundor (366 → 73 → 0 kvarvarande fel) gav samtliga 1222 mål ett giltigt, definitivt slutstatus: **1119 VERIFIED, 27 CANDIDATE, 76 CONFLICT.**

**STEG 14-19 (slutverifiering):** Nionde kollisionskontroll: 0 träffar. Idempotens: 6/6 identiska omkörningar. Geografisk sanity: 1332/1332 (100 %) fastighetskoordinater inom Sverige. Browserstickprov (4 kategorier - VERIFIED/CANDIDATE/CONFLICT/BLOCKED_SHARED_ADDRESS): samtliga korrekt UI, 0 konsolfel.

**Karttäckning:** FÖRE: 152/2158 (7,0 %). EFTER: **1271/2152 (59,1 %)** - total-BRF-antalet sjönk marginellt (2158→2152) pga samtidig extern skrivaktivitet i den delade dev-databasen, inte denna sprints åtgärder. Total DB-status: 1271 VERIFIED / 48 CANDIDATE / 87 CONFLICT / 81 UNRESOLVED.

**Tester:** 269/269 suiter, 3580/3580 tester gröna EFTER hela populationen. Ingen produktionskod ändrad.

**Kvarstående (oförändrat sedan BRF-122A + nytt):** 4 BRF:er (2 kollisionspar) kvar som CONFLICT, kräver mänsklig granskning. 22 BLOCKED_SHARED_ADDRESS-föreningar medvetet overifierade (skyddet fungerade som avsett). Det bekräftade ~63-67-minuters watch-mode-avbrottsmönstret är tolererat via checkpointing, inte åtgärdat - rekommenderas köras via icke-watch-läge i en framtida, liknande lång körning.

## SPRINT BRF-122A — Shared-address guard, korrigering och återvalidering (2026-09-09)

**Status: REDO ATT ÅTERUPPTA full population.** BRF-122 stoppades korrekt efter Batch 100 när en strukturell audit hittade flera BRF:er felaktigt VERIFIED mot samma Lantmäteriet-fastighet (delad förvaltaradress). BRF-122A byggde, testade och validerade det efterlysta skyddet, korrigerade den befintliga felaktiga datan, och bevisade skyddet mot en ny, riktig pilot — utan att köra full population (avsiktlig checkpoint).

**STEG 1-3 (revalidering):** En omkörning av BRF-122:s strukturella audit ("delar två VERIFIED-BRF:er samma `lantmaterietObjectId`?") avslöjade att den ursprungliga siffran **19 BRF:er var en övertäckning** — korrekt, deduplicerat antal är **16 distinkta BRF:er** (tre Askersund-föreningars delade adress råkade matcha TVÅ separata Lantmäteriet-registerenheter med samma namn "Träsnidaren 2", vilket dubbelräknade dem i BRF-122s ursprungliga rapport). Samtliga 16 kategoriserades: 5 (Gösta Berlings gata 32, HSB-agent bekräftad) + 3+2 (Idrottsvägen 31 B/Radiatorvägen 6, Askersund→Örebro kommun-mismatch) + 2 (Druveforsvägen 8 E, explicit "tidigare Lots Ekonomi AB" i adressfältet) = **12 CONFIRMED_MANAGER_ADDRESS**; 2+2 (Postmästaren 1, Domherren 7 - HELT OLIKA admin-adresser som råkar matcha samma fastighet) = **4 OTHER/AMBIGUOUS** (ren Lantmäteriet-fritextkollision, ingen delad adress alls). En kompletterande, oberoende SQL-analys av HELA `Brf`-tabellen bekräftade ~74 BRF:er i den kvarvarande eligible-poolen med liknande delad-adress-risk (18 distinkta icke-box-adressgrupper).

**STEG 4-10 (skyddet, generellt, inga hårdkodade förvaltare/adresser):** Två nya, oberoende, rena moduler i `backend/src/physical-address/`:
- `shared-address-risk.ts` — `assessSharedAddressRisk()`: PRE-resolution-signal. HIGH när (a) adressen delas av 3+ ANDRA BRF:er, ELLER (b) minst en delare har SAMMA `Brf.managingAgentId`, ELLER (c) adressens postort motsvarar en ANNAN officiell kommun i SCB:s Municipality-register (aldrig en ren textjämförelse mot `Brf.municipality` - Göteborgs postorter som "Hisings Backa" är inte egna kommuner och ger aldrig falskt utslag). En adress delad av bara 1-2 BRF:er utan förstärkande evidens ⇒ NONE (uttrycklig "VIKTIG PRINCIP": två legitima föreningar FÅR dela en riktig adress). Kopplas in i `physical-address-resolver.ts` precis före Lantmäteriet-anropet - sparar ett externt anrop vid HIGH.
- `property-collision.ts` — `checkPropertyCollision()`: POST-resolution-signal i `physical-identity-persistence.service.ts`. Om den Lantmäteriet-bekräftade fastigheten redan är VERIFIED för en ANNAN brfId ⇒ resultatet nedgraderas ALLTID till CONFLICT innan skrivning - oavsett om adressen var delad eller ej (fångar Postmästaren/Domherren-fallen, som ingen delad-adress-signal kan förutse).
- Ny läsning: `Brf.managingAgentId`/`Brf.municipality` tillagd i `PhysicalAddressReadModel`. Ny, riktig implementation `PrismaSharedAddressRiskLookup` (i `physical-address.service.ts`) - Noop-standard bevarar bakåtkompatibilitet för alla befintliga anropare/tester.

**STEG 11 (tester FÖRE datakorrigering):** 18 nya tester skrivna och gröna INNAN någon data ändrades: `shared-address-risk.spec.ts` (8, inkl. det explicita "2 legitima BRF:er ⇒ NONE"-fallet), `property-collision.spec.ts` (4), 3 nya i `physical-address-resolver.spec.ts` (pre-resolution-guarden, inkl. "ingen risklookup ⇒ oförändrat legacy-beteende"), 3 nya i en dedikerad, egen-fixturerad `describe`-sektion i `physical-identity-persistence.service.integration.spec.ts` (post-resolution-kollisionen mot en RIKTIG dev-DB-transaktion, BRF-092-mönstret för att inte dela BRF-fixturer).

**STEG 12-13 (preflight, read-only):** Mot de 16 bekräftat felaktiga: 12/16 WOULD_BLOCK deterministiskt (pre-resolution, oavsett ordning); 4/16 (2 äkta kollisionspar) fångas ENDAST av post-resolution-guarden - för dessa blir EXAKT EN per par korrigerad till CONFLICT (den andra kvarstår tvetydig tills mänsklig granskning avgör), vilket är AVSIKTLIGT (ingen automatisk metod kan avgöra vilken av två som är "rätt"). Mot 25 slumpmässiga, bekräftat KORREKTA VERIFIED-BRF:er (inkl. Dalen, Smedensberg-mönstret, flera Göteborgs-postorter som "Västra Frölunda"/"Hisings Backa"): 0 falska positiva - ingen legitim rad hade blivit blockerad av det nya skyddet.

**STEG 14 (korrigering, exakt scoped):** En enda, transaktionell SQL-körning (`BEGIN`/interna `RAISE EXCEPTION`-guards/`COMMIT`) mot EXAKT de 16 verifierade brfId:na - ingen bred DELETE/TRUNCATE. 12→CANDIDATE (förvaltaradress bekräftad/sannolik), 4→CONFLICT (äkta, olöst kollision). `lastVerifiedAt`/`firstVerifiedAt`/`lantmaterietObjectId` nollställda, en auditerbar `notes`-post tillagd per rad, `brf_property`-raderna (19 st - de tre Askersund-BRF:erna hade 2 vardera) borttagna via cascade. Bekräftat: 0 VERIFIED kvarstår bland de 16, 0 andra BRF-rader rörda.

**STEG 15-16 (verifiering efter korrigering):** Browserverifierat: 3 tidigare felaktiga (Bergegård → "Kandidat - inte verifierad", Hercules → "Fysisk plats behöver granskas", ingen felaktig karta renderas i något fall). Dalen nr 26 browserverifierat OFÖRÄNDRAD (multi-adresskartan renderar exakt som innan). 0 konsolfel. `GET physical-identity` bekräftat 0 externa Lantmäteriet-anrop (nätverksflik).

**STEG 17-18 (ny Pilot 25 + kollisionskontroll):** En NY, snapshotad target-lista - 20 friska + 5 medvetet injicerade kända delad-adress-riskfall (Odinsgatan 13, Gårdatorget 2 ×2, Vasaplatsen 1, Linnégatan 33). Resultat: 22 VERIFIED, 2 CONFLICT, 1 CANDIDATE, 0 fel. Skyddet bevisades LIVE mot riktig, ny data: "Briljanten i Majorna" blockerades PRE-resolution (adress delad av 3, 0 externa anrop), "Biblioteksgatan" och "Balladen i Västra Eriksberg" blockerades POST-resolution (Lantmäteriet bekräftade adressen, men fastigheten var redan VERIFIED för en annan förening som råkade dela samma Gårdatorget 2-adress). Kollisionskontroll efteråt: **0 nya, oförklarade kollisioner.**

**Incident under sprinten (BRF-061-lärdom, transparent rapporterad):** Ett `eslint --fix` kördes av misstag mot `backend/src/physical-address/*.ts` MEDAN den nya Pilot 25 kördes i bakgrunden - detta triggade en `nest --watch`-omstart och 15/25 pilotanrop fick "fetch failed". Ingen datakorruption (Prisma-transaktioner rullades tillbaka rent, bekräftat 0 partiella rader för de drabbade brfId:na). De 15 kördes om rent efter att miljön verifierats stabil igen (0 orphans, 1+1). Denna typ av misstag ska INTE upprepas - se `CLAUDE.md`/BRF-061 (ingen ändring av backend/src, INKLUSIVE formatteringsfixar, medan en population/reverify kör).

**Karttäckning:** FÖRE BRF-122A: 146/2152 (6,8 % RAW, men bara ~127/2152 ≈ 5,9 % TRUSTED efter avdrag för de 16 kända felaktiga). EFTER: **152/2152 (7,1 %) - och nu 100 % TRUSTED** (0/152 delar fastighet med en annan BRF, strukturellt bekräftat).

**Prestanda/rekommendation:** Median 12,7 s, p95 32,4 s, max 38,5 s per BRF (multipla sekventiella Lantmäteriet-anrop, `maxRequestsPerMinute=30`). **Rekommenderad CONCURRENCY: 1** - flaskhalsen är serverns egen hastighetsbegränsning (~1 anrop/2 s), inte klientlatens; högre samtidighet skulle bara öka risken för rate-limit-kollisioner utan att öka den faktiska genomströmningen.

**Tester:** 269 backend-testsviter/3580 tester (upp från 267/3562 i BRF-122, +18 nya) gröna både före och efter datakorrigeringen. 79 frontend-tester opåverkade. `tsc` rent. ESLint rent på ändrade filer (helrepo-lint OOM:ade i denna miljö oavsett mina ändringar - känt, ej detta sprints problem, kringgicks med scopead lint + `--max-old-space-size`).

**Kvarstående:** 4 BRF:er (2 kollisionspar: Hercules/Gläntan, Flodhästen/Wallin) kvar som CONFLICT - kräver mänsklig granskning av vilken (om någon) av vardera par som äger fastigheten. Full population av de ~1272 återstående eligible BRF:erna EJ körd - nästa sprints uppgift, nu arkitekturellt oblockerad.

## SPRINT BRF-122 — Population av fysisk identitet och kartdata (2026-09-09)

**Status: DELVIS REDO — STOPPAD vid kvalitetsgrinden efter Batch 100, enligt uppdragets egen STEG 8-regel.** En offline dry-run-klassificering (återanvänder `classifyAddressShape()` verbatim) av samtliga 2152 BRF:er gav 1397 aldrig kontrollerade BRF:er med exakt en fysisk adresskandidat ("PHYSICAL_ADDRESS_ELIGIBLE"), 102 CONFLICT_SKIPPED, 499 BOX_SKIPPED, 25 CARE_OF_SKIPPED, 11 MANAGER_SKIPPED, 3 UNKNOWN_SKIPPED. Pilot 25 (22 VERIFIED/3 CANDIDATE/0 fel, 88 % träffgrad) och Batch 100 (95 VERIFIED/4 CANDIDATE/1 CONFLICT/0 fel, 95 % träffgrad) kördes mot `POST /brfs/:id/physical-identity/verify` (redan existerande, testad endpoint - ingen backend-kod ändrad). Karttäckning gick från 29/2152 (1,3 %) till 146/2152 (6,8 %), samtliga 146 renderbara.

**KRITISKT FYND (STEG 11, geografisk sanity-check):** En sammanfattande kontroll ("finns samma Lantmäteriet-objektidentitet på fler än en VERIFIED BRF?" - strukturellt omöjligt om korrekt) hittade **7 kollisionsgrupper, 19 BRF:er**, där flera juridiskt separata föreningar blivit VERIFIED mot **exakt samma** fastighet (t.ex. fem olika HSB-föreningar i Göteborg → samma `GÖTEBORG BACKA 74:1`; tre Askersund-föreningar → samma `ÖREBRO TRÄSNIDAREN 2`). Rotorsak: samtliga delar en **vanlig gatuadress utan kod** (t.ex. "Gösta Berlings gata 32", "Idrottsvägen 31 B") som i praktiken är en förvaltares kontorsadress, inte föreningens egen fastighet - `classifyAddressShape()`s `MANAGER_CODE_PATTERN` fångar bara EXPLICITA koder ("Kundnr:", "FE 231"), inte en vanlig, kodfri gatuadress som råkar delas av flera olika BRF:er. Detta är en NY, tidigare okänd lucka (skild från redan kända BOX/CARE_OF/MANAGER-mönster) - se ny permanent regel i `CLAUDE.md`. Population STOPPADES omedelbart per uppdragets egen instruktion; STEG 12 (full population) genomfördes ALDRIG.

**Ingen kod ändrad, inga felaktiga rader raderade/korrigerade i denna sprint** - uppdraget instruerar uttryckligen "STOPPA → root cause → rapportera", inte auto-fix, och STEG 23 förbjuder att radera VERIFIED-data utan uttryckligt godkännande. De 19 BRF:erna kvarstår med sin (felaktiga) VERIFIED-status, tydligt identifierade nedan för uppföljning.

**Verifiering:** idempotens bekräftad (5 slumpvis valda, KORREKTA VERIFIED-BRF:er omverifierade - identiskt resultat, 0 dubbletter). Degraderingsskydd bekräftat (samma test). Browserverifierat: 3 nya VERIFIED-BRF:er (Stensjöhöjd i Mölndal: 53 adresser/17 byggnader, Kvibergs Park: stor fastighet vars verify tog ~97 s men vars efterföljande sidvisning laddar direkt), 0 externa Lantmäteriet-anrop bekräftat i nätverksfliken vid sidvisning (endast `localhost:4100/brfs/:id/physical-address` + `/physical-identity`). Nytt extremfall: Brattåskärr. (156 adresser, 0 byggnader - Lantmäteriet saknar byggnadsdata för denna registerenhet, ej utrett vidare).

**Baseline (oförändrad sedan BRF-121, ingen kod ändrad under denna sprint):** 267 backend-sviter/3562 tester, 79 frontend-tester, `tsc`/lint rena.

**Nästa rekommenderade steg:** (1) Ett uttryckligt, godkänt beslut om att antingen nolla/återställa de 19 felaktiga VERIFIED-raderna till UNRESOLVED, eller granska dem manuellt en och en. (2) En riktad kodfix i `classifyAddressShape()`/`MANAGER_CODE_PATTERN` - t.ex. "en administrativ adress som delas av 2+ olika BRF:er ska ALDRIG accepteras som fysisk kandidat utan ytterligare bevis" (samma delade-adress-heuristik som avslöjade felet i denna sprint). (3) Efter fixen: kör om Batch 100 mot samma target-lista (idempotent, ingen skada av omkörning) och verifiera att kollisionerna försvinner. (4) Fortsätt därefter till STEG 12 (full population av återstående ~1272 eligible BRF:er) i kontrollerade chunkar, exakt som ursprungligen planerat.

## SPRINT BRF-121 — Kartvy och fysisk fastighetsöversikt på BRF-detaljen (2026-09-09)

**Status: PASS.** Ett inventeringssteg (STEG 1) visade att kartsektionen, kartbiblioteket (Leaflet+OpenStreetMap), backend-API:t (`GET .../physical-identity`, full BRF→adresser→fastigheter→byggnader-hierarki i ETT svar) och den läsande, aldrig-live-verifierande GET-vägen redan fanns färdigbyggda sedan BRF-117B/BRF-119/BRF-120B - inget av detta byggdes om. Ett verkligt, konkret gap hittades och åtgärdades: `BrfMapCard.tsx` antog `properties[0]` var den enda fastigheten (badge, "Visa källa"-panel och "Teknisk information" visade/loopade bara den första fastighetens beteckning/objektidentitet) och skulle ha renderat en oanvändbar, hopjoinad textrad för en förening med väldigt många adresser. Två nya, rena funktioner i `frontend/src/lib/map-view.ts` (`summarizeAddressList()`, `summarizePropertyDesignations()`) löser båda: ≤3 poster listas, fler än 3 sammanfattas till "N adresser"/"N fastigheter" (tröskeln avgörs av det FAKTISKA antalet, inte antalet unika beteckningar - en fastighet utan känd beteckning får annars dölja att fler finns). `BrfMapCard.tsx` uppdaterad att använda dem och att loopa över SAMTLIGA fastigheter i "Teknisk information" (tidigare bara `properties[0]`). Ingen backend-ändring behövdes - API:t returnerade redan korrekt hierarki och gjorde redan aldrig ett Lantmäteriet-anrop vid en normal sidvisning (bekräftat av ett redan existerande test, BRF-119 STEG 3).

**Verifiering:** 10 nya enhetstester i `map-view.test.ts` (0/1/2-3/>3 adresser, 0/1/2-3 samma/olika/>3 fastigheter, en fastighet utan känd beteckning) - totalt 27 tester i filen (upp från 17). 267 backend-testsviter/3562 tester och 79 frontend-tester (upp från 69) gröna, `tsc`/ESLint rena (inga nya varningar/fel i de ändrade filerna). Browserverifierat mot fem riktiga föreningar: Dalen nr 26 (2 adresser/1 fastighet, regressionsfri), **Smedensberg (152 adresser/97 byggnader/1 fastighet - det verkliga stresstestet: badgen visar nu "152 adresser" istället för en hopjoinad textrad)**, en CANDIDATE-förening (Faxefjäll), en CONFLICT-förening (Hällskriften), och en förening utan persisterad fysisk identitet (Väderkvarnen, korrekt "ännu inte verifierad"-tomläge trots att en lättare, separat adressupplösning för samma förening RÅKAR vara VERIFIED - bekräftar att de två endpointerna medvetet inte förväxlas). Mobilbredd (390×844) testad på Smedensberg utan overflow. Noll konsol-/hydreringsfel i samtliga fall.

**Känd, dokumenterad begränsning:** ingen förening med FLERA SKILDA fastigheter (till skillnad från flera adresser på EN fastighet, som redan är bevisat vanligt sedan BRF-120B) finns i den nuvarande databasen - `summarizePropertyDesignations()`s korrekthet för detta fall är därför bevisad med konstruerade enhetstester, inte med en riktig, browserverifierad multi-fastighets-BRF. Detta är en fortsättning av samma, redan dokumenterade BRF-119-observation ("multi-fastighet fortsatt obevisat").

**Ingen ny permanent CLAUDE.md-regel** - fixen ligger inom redan etablerade principer (BRF-120B: "anta aldrig 1 fastighet = 1 adress"; STEG 5/7 i detta uppdrag utökar samma princip till "anta aldrig properties[0] är den enda fastigheten" respektive "en lista måste sammanfattas vid stor skala") snarare än att introducera ett nytt, fristående arkitekturbeslut. `docs/ARCHITECTURE.md` lämnad oförändrad av samma skäl (ingen ny modell, endpoint eller arkitekturell riktningsändring).

**Kvar:** ingen. Sprinten var avgränsad till en verifierings-/härdningsuppgift ovanpå redan byggd funktionalitet.

## SPRINT BRF-120C — Dalen nr 26: felsökning av styrelseextraktion (2026-09-09)

**Status: PASS.** BRF Dalen nr 26:s importerade årsredovisning (2025) gav noll styrelseobservationer trots en fullt läsbar, tabellformad styrelselista ("Namn Funktion Från Till Notering") på sida 2. Root cause: två generella defekter i BRF-114:s befintliga sektionslokalisering (`annual-report-board-extractor.ts`) - ingen känd rubrikfras matchade dokumentets formulering, och fallback till en generisk markör träffade en rubrik ~2400 tecken FÖRE den faktiska tabellen, långt utanför det 900-teckens sökfönstret; dessutom matchade slutmarkören "noter" en delsträng INUTI kolumnrubriken "Notering" och trunkerade avsnittet till 11 tecken. Fixat genom att lägga till tabellhuvudet "Namn Funktion" som en ny, generell specifik markör samt ordgränsmatchning för samtliga slutmarkörer. Två ytterligare namn-parsningsbuggar i samma dokument åtgärdades: "Notering" förorenade nästa persons namn (nu uteslutet), och efternamnet "Strætkvern" (bokstaven æ) matchades inte alls (teckenklass utökad). Det sammansatta rollordet "Lekmannarevisor" kändes heller inte igen - nu korrekt klassat som REVISOR/exkluderad AUDITOR. Samtliga fem fixar är generella regexändringar, ingen Dalen-specifik hårdkodning. Resultat: 12/12 styrelsemedlemmar korrekt extraherade med rätt roller, Daniel Krans (Lekmannarevisor) korrekt exkluderad. 266 backend-sviter/3541 tester (+7) gröna. Regression mot 4 redan fungerande BRF-114-fall (Doktor Lindh, HSB Kallkällan, Göteborgshus nr 11/14) bit-för-bit identisk. Browserverifierat: "Aktuellast verifierade styrelse"-kortet visar korrekt alla 12 observationer + 1 exkluderad, noll konsolfel, ingen auto-apply (endast "Godkänn styrelse"-knappen skriver, och ingen har klickat den).

**Kvar:** review/godkännande av Dalens 12 föreslagna observationer är INTE gjord (kräver ett mänskligt beslut, ingen auto-apply per uppdraget). Fixarna är strikt evidensbaserade mot Dalens observerade mönster - ett framtida dokument med ett annat mönster kan behöva en egen, ny riktad fix.

## SPRINT BRF-120B — Komplett belägenhetsadress per fastighet (1..N-adresser) (2026-09-09)

**Status: PASS.** Åtgärdar arkitekturellt det som samma dags capability-test (nedan) identifierade: en fastighet kan nu ha 1..N belägenhetsadresser, inte bara en. Ny `BelagenhetsadressClient.getByRegisterenhet()` (`GET /registerenhet/{id}`) inkopplad i `LantmaterietPropertyChainLookup.resolveChain()`; ny, ren `buildAddressList()` deduplicerar strikt på Lantmäteriets `objektidentitet` (aldrig textjämförelse) och väljer en deterministisk `primaryAddress` (regel 1: känd ingångsadress, regel 2: alfabetisk fallback). Ny tabell `BrfPropertyAddress` (1..N per `BrfProperty`, migration `20260909120000_brf_120b_add_property_address` + en idempotent backfill `20260909120100_brf_120b_backfill_property_address`) - de fem gamla, inbäddade adressfälten på `BrfPhysicalAddress` är medvetet KVAR som ÖVERGÅNGSFÄLT, inte längre skrivna. `PhysicalIdentity`-kontraktet utökat bakåtkompatibelt (`isPrimary`, `addresses[]` per property och toppnivå) - Street View-adaptern oberörd (separat kontrakt, verifierat). Frontend: `BrfMapCard`/`LeafletParcelMap` visar nu en markör PER adress och en "Adresser: X, Y"-sammanfattning när fler än en finns. STEG 6-facit bekräftat LIVE: Dalen nr 26 → Fastighet MÖLNDAL DALÉN 26, 1 byggnad, 2 belägenhetsadresser (Växthusgatan 20 A + 20 B), båda äkta Lantmäteriet-objektidentiteter. Mätning över samtliga 29 redan VERIFIED BRF:er (ingen bred population): 23/29 (79 %) har fler än 1 adress (2-152 st); Kvarnfallet i Sävedalen bekräftar sina kända 10 byggnader; Masthugget, Björnskidan, Linnégatan 58 m.fl. visar olika adress↔byggnad-mönster utan att någon relation gissats fram. 266 backend-sviter/3534 tester (+5) och 69/69 frontend-tester (+4) gröna. `tsc`/ESLint rena.

**Kvar:** browserverifierat för Dalen och Masthugget (korrekt flera-adress-visning, flera markörer, noll konsolfel); Smedensbergs extremfall (152 adresser/97 byggnader) endast API/DB-verifierat, inte visuellt i Chrome; de fem ÖVERGÅNGSFÄLT-kolumnerna droppas i en separat, framtida migration efter stabil drift; ingen adress↔byggnad-koppling modellerad (Lantmäteriets data uttrycker den inte); ingen bred population utöver de nuvarande 115 kontrollerade BRF:erna (avsiktligt, BRF-119:s rekommendation om att rikta mot `PHYSICAL_ADDRESS`-formade kandidater kvarstår oförändrad).

## CAPABILITY-TEST — Dalen nr 26: adresskomplethet (2026-09-09)

**Status: SLUTFÖRD (READ-ONLY, ingen kod-/dataändring).** Bekräftat, med organisationsnumret som enda sökingång: fastigheten (MÖLNDAL DALÉN 26) och registerenhets-ID:t hittas korrekt, men den REDAN VERIFIERADE identiteten känner bara till Växthusgatan 20 B - inte 20 A, trots att båda hör till samma fastighet OCH samma byggnad. Rotorsak fastställd: Belägenhetsadress Direkts egen `GET /registerenhet/{id}`-reverslookup (listar samtliga adresser för en fastighet) finns i det publicerade kontraktet men har ALDRIG anropats av portalen - en medveten avgränsning sedan BRF-103A, aldrig återbesökt. Ett engångs diagnostiskt anrop bekräftade att endpointen fungerar utan ytterligare prenumeration och gav exakt de förväntade två adresserna. INGEN produktionskod ändrad i detta test (per uttrycklig instruktion) - se DOKUMENTATION.md för fullständigt fynd och CLAUDE.md för den permanenta faktanoteringen.

**Kvar:** ÅTGÄRDAT samma dag i SPRINT BRF-120B (ovan) - `getByRegisterenhet()`, resolverkedjan och den nya 1..N-datamodellen är nu implementerade och verifierade.

## SPRINT BRF-119 — Lantmäteriet-karta som standard på BRF-kort + 100-BRF-population (2026-09-09)

**Status: PASS. Rekommendation: INTE REDO FÖR BRED POPULATION ännu (se motivering nedan).** Fastighetskartan (`BrfMapCard`) var redan permanent monterad på BRF-detaljsidan sedan BRF-116F/117B - bekräftat oförändrat. Nytt: statusspecifika tomlägesrubriker (CONFLICT "Fysisk plats behöver granskas", UNRESOLVED "Fysisk plats ännu inte verifierad", CANDIDATE "Fysisk plats behöver verifieras"), en omgjord "Visa källa"-provenancepanel med nedfällbar teknisk information, samt två nya regressionstestsviter som strukturellt bevisar att `GET .../physical-identity` aldrig anropar Lantmäteriet och att persisterad geometri aldrig transformeras två gånger. fitBounds/lightbox/Husbild-Fastighetskarta-separationen var redan korrekta (verifierat, ingen kodändring). En andra, reproducerbar 100-BRF-population (stratifierad Göteborg/Mölndal/Partille, sekventiell, 362 s) gav VERIFIED 20 % · CANDIDATE 1 % · CONFLICT 1 % · UNRESOLVED 78 % (45 box + 33 c/o). En genuin, transient Lantmäteriet-autentiseringsstörning (8 fall, `AUTH_FAILED HTTP 401` under ett 3-minutersfönster) hanterades korrekt av degraderingsskyddet och återhämtade sig till 7/7 VERIFIED vid en efterföljande, explicit omverifiering - en levande, verklig bekräftelse av BRF-117D:s skydd. Ett redan VERIFIED BRF-117D-fall (Dalen nr 26) förblev opåverkat genom hela populationen. 266 backend-sviter/3527 tester och 65/65 frontend-tester gröna. Browserverifierat: Dalen (regression), Masthugget (regression, 5 byggnader), Kvarnfallet i Sävedalen (nytt VERIFIED-fall, 10 byggnader), Nordostpassagen (CONFLICT), 2-rumsstandard (UNRESOLVED/box) - samtliga med korrekt statustext/karta/provenance och noll konsolfel.

**Rekommendation, motiverad:** en bred körning mot alla 2152 BRF:er är INTE motiverad ännu - inte för att Lantmäteriet-integrationen är otillförlitlig (den visade sig robust: 20 av 21 eligible kandidater blev till slut VERIFIED efter att en transient störning klingat av), utan för att en STOR andel av populationen (78 % i detta urval) strukturellt ALDRIG kan bli VERIFIED med dagens adressformer (box/c/o), vilket redan var känt sedan BRF-116F:s adressformskartläggning. En bred körning i nuvarande form skulle till stor del bara bekräfta redan känd, strukturell täckningsbegränsning - inte ge ny information proportionerlig mot kostnaden. Rekommenderat nästa steg: rikta en framtida, bredare körning specifikt mot de ~1527 BRF redan kända som `PHYSICAL_ADDRESS`-formade (BRF-116F), där en meningsfull VERIFIED-andel faktiskt är att vänta.

**Kvar:** ingen bred population gjord (avsiktligt, per ovanstående); ingen "Verifiera igen"-knapp i UI; exakt Lantmäteriet-anropsantal per BRF fortsatt inte exponerat i svaret; multi-fastighet fortsatt obevisat (nu över 115 kontrollerade BRF:er totalt).

## SPRINT BRF-117D — Permanent fysisk identitet och kontrollerad population (2026-09-09)

**Status: PASS.** Fysisk identitet (adress + fastighet + byggnad) är nu PERMANENT lagrad (`BrfPhysicalAddress`→`BrfProperty`→`BrfBuilding`, migration `20260909072705_brf_117d_physical_identity_persistence`) i stället för live-beräknad vid varje sidladdning. Centralt, rent degraderingsskydd (`decidePhysicalIdentityPersistence()`) garanterar att en redan VERIFIED rad ALDRIG automatiskt försämras av en senare CANDIDATE/UNRESOLVED/tekniskt fel/avvikande VERIFIED-adress - samtliga sju STEG 7-scenarier bevisade gröna. Single-flight-deduplicering i `PhysicalAddressService.resolve()` eliminerar den tidigare kända dubbla, samtidiga Lantmäteriet-sökningen per sidladdning. `GET /brfs/:id/physical-identity` läser nu ENDAST databasen (0 externa anrop, arkitektoniskt garanterat); ny `POST .../verify` kör en explicit, degraderingsskyddad omkontroll. En verklig bugg (fastighet↔byggnad-koppling byggde på två SKILDA Lantmäteriet-identifierare, gav 0 av kända byggnader) upptäcktes och fixades under pilotomkörningen, TACK VARE att STEG 5 krävde en sifferexakt jämförelse mot BRF-117C:s kända referensvärden. Pilot-omkörning (Dalen/Björnskidan/Flintgodset/Furan 12/Grankotten nr 2/Masthugget/Södertull 1) gav EFTER fixen ett exakt facit-möte mot BRF-117C. Kontrollerad population: 15 BRF (VERIFIED 9 · CONFLICT 3 · UNRESOLVED 3 · CANDIDATE 0), idempotens explicit verifierad. 265 backend-sviter/3522 tester (15 nya) och 64/64 frontend-tester gröna, frontend-kontraktet oförändrat. Browserverifierat (VERIFIED enkel/flerbyggnad, CONFLICT, UNRESOLVED - samtliga honesta, noll konsolfel).

**Kvar:** ingen bred population gjord (avsiktligt, väntar på ett separat användarbeslut); ingen "Verifiera nu"-knapp i UI (verify nås idag via API/pilot); totalt Lantmäteriet-anropsantal per BRF exponeras inte i svaret (kvalitativt rapporterat, inte exakt mätt); multi-fastighet fortsatt obevisat mot verklig data.

## SPRINT BRF-118 — Pseudo-3D processvy för BRF-kontroll (Deep Check) (2026-09-09)

**Status: PASS.** Ren presentationsomdesign av `/brfs/deep-check` (Deep Check) - ingen backend-, API- eller datamodelländring. `DeepCheckPipeline.tsx` omskriven till en pseudo-3D kortpipeline (CSS `perspective`/`translateZ`/`scale`/gradient/`box-shadow`, ingen Three.js/WebGL): KOMMANDE indraget och ljusgrått, AKTIVT förstorat/blått med pulserande glöd och en ljus-sweep-anslutning, KLART/VARNING/FEL i normal skala med grön/gul/röd gradient. Samma `PipelineNodeStatus`/`PipelineNodeView`-kontrakt som tidigare - ingen logikändring. Ny `DeepCheckStepPanel.tsx` ersätter "Vad händer nu?": steg X av Y, verklig procent, progressbar, rubrik/detaljer och en ärlig källchecklista - allt härlett ur redan existerande `describeCurrentActivity()`/`deriveSourceStatuses()`, ingen ny backend-logik, ingen påhittad data. Rubrik ändrad till "Import av ny BRF" med exakt den begärda undertexten och en dynamisk "Import pågår … / <förening>"-rad. Godkännandeflödet (`DeepCheckSummaryCard`, `ObservationActions`, källpanelen, aktivitetsloggen, diagnostiken) helt orört. `tsc`/ESLint rena, `npm test` 64/64 gröna, produktionsbuild grön, browserverifierat med två riktiga körningar (Dalen nr 26, Masthugget) - pipeline, detaljpanel och det fullständiga befintliga godkännandeflödet fungerar korrekt, noll konsolfel.

**Kvar:** smalt/mobilt viewport-läge kunde inte browserverifieras visuellt i denna session (verktygsbegränsning); en live WARNING/ERROR-nod observerades inte i de körningar som gjordes (kodgranskad, ej browserbekräftad); käll-checklistan i detaljpanelen är körnings-bred, inte steg-specifik, eftersom dagens datamodell saknar en per-steg-koppling.

## SPRINT BRF-117C — Validera fysisk identitet på varierade BRF-fall (2026-09-09)

**Status: REDO FÖR BRF-117D (med förbehåll).** Sex riktiga BRF:er (Björnskidan, Flintgodset, Furan 12, Grankotten nr 2, Masthugget, Södertull 1) + Dalen nr 26 (regression) kördes READ-ONLY genom BRF-117B:s exakta produktionskod. Samtliga fyra statusar (VERIFIED/CANDIDATE/CONFLICT/UNRESOLVED) bevisade med riktig data. Björnskidan och Furan 12 bevisar att c/o korrekt avvisas oavsett om den ligger i det lokala fältet eller Bolagsverket-snapshoten. Flintgodset (box+c/o i båda källor) ger UNRESOLVED utan ett enda Lantmäteriet-anrop och utan felaktig karta. Grankotten nr 2 återger det redan kända 11-vs-13-konfliktfallet exakt. Multi-building bevisat tre gånger (2, 3 och 5 byggnader) och browserverifierat visuellt korrekt. Multi-property/multi-address kunde INTE beläggas med verklig data (ärligt rapporterat, ej gissat). Lantmäteriets sökflakighet mättes (3/3 stabilt vid sekventiella anrop) och en trolig orsak identifierades: BRF-sidan gör i dag två SAMTIDIGA, oberoende Lantmäteriet-sökningar per sidladdning (`/physical-address` + `/physical-identity`), vilket sannolikt bidrar till den enstaka observerade CANDIDATE-flimret. En permanent datamodell (`BrfPhysicalAddress`/`BrfProperty`/`BrfBuilding`) föreslogs i detalj men skapades INTE denna sprint. 263 backend-sviter/3497 tester och 64/64 frontend-tester gröna. Browserverifierat.

**Kvar innan BRF-117D:s populationsdel:** (1) skapa den föreslagna persistensmodellen, (2) undanröj den dubbla samtidiga Lantmäteriet-sökningen per sidladdning, (3) därefter en liten, kontrollerad population.

## SPRINT BRF-117B — Dalen 26: Fysisk identitet, fastighet, byggnad och kartvy (2026-09-09)

**Status: REDO FÖR BRF-117C.** Samtliga tre Lantmäteriet-produkter (Belägenhetsadress Direkt v4.2, Byggnad Direkt v3, Fastighetsindelning Direkt/OGC Features) PASS mot riktig data för Dalen nr 26 (org.nr 7696211437). Ny kedja `LantmaterietPropertyLookup` (`Belägenhetsadress GET /{id}` → `registerenhetsreferens` → Byggnad `referens/beror`+`GET /{id}` per byggnad + Fastighetsindelning parallellt) bygger en ny, generell, READ-ONLY `PhysicalIdentity`-respons (`GET /brfs/:id/physical-identity`) ovanpå BRF-117A:s oförändrade `PhysicalAddressResolution`. Ny CRS-transform (`crs-transform.ts`, `proj4`) EPSG:3006→WGS84 för Byggnad Direkt; Fastighetsindelning levererar (empiriskt bekräftat) redan WGS84/CRS84 och passerar oförändrad (`asWgsGeometry()`). Frontend: `BrfMapCard.tsx` omskriven till en riktig Leaflet+OpenStreetMap-karta med fastighetsgräns, byggnad(er), markör, "Visa större karta" (lightbox) och "Visa källa" (provenance). Tre verkliga integrationsbuggar hittade och fixade via en RIKTIG pilot (inte antagna): (1) adressmatchning mot Lantmäteriets kommun-prefixade etikettformat, (2) Belägenhetsadress `GET /{id}` är en FeatureCollection som kräver `includeData=total`, (3) Fastighetsindelning-parametern heter `registerenhetsreferens` (inte `registerenhetsomrade`) och levererar CRS84 som default (inte SWEREF99TM). Ingen auto-apply, ingen persistering, ingen populationskörning. 263 backend-sviter/3489 tester och 61/61 frontend-tester gröna. Browserverifierat i dev.

**Kvar:** BRF-117C - testa resolvern på ett litet, varierat urval (vanlig adress, box/c/o, flera byggnader, adresskonflikt, flera fastigheter) innan ett populationsbeslut fattas. Fastighetsindelnings `arealSqm` är alltid `null` (fältet finns inte i denna collection). Lantmäteriets adresssökning visade sig intermittent under verifieringen (extern källflakighet, samma mönster som SCB/Bolagsverket) - hanteras redan korrekt av den befintliga CANDIDATE/VERIFIED-statusmodellen.

## SPRINT BRF-117A — Lantmäteriet Access & Physical Address Resolution (2026-09-08)

**Status: PASS med extern blocker.** Alla tre produkter utredda till endpoint-nivå från officiella källor (JSON-scheman, WSO2-devportalens metadata-API, OGC API Features-metadata): Belägenhetsadress Direkt v4.2 (REST), Byggnad Direkt v3 (REST), Fastighetsindelning Direkt = OGC API Features `/ogc-features/v1/fastighetsindelning` (tidigare 404 var fel antagen väg). TOKEN PASS (scope `default`); Belägenhetsadress 403 "Scope validation failed" (prenumeration finns, produktscope/roll saknas), Byggnad och Fastighetsindelning 403 "API Subscription validation failed" (applikationen ej prenumererad). Ny read-only modul `physical-address/` (`GET /brfs/:id/physical-address`): värdesformsklassificering, statusmodell UNRESOLVED/CANDIDATE/VERIFIED/CONFLICT/NOT_APPLICABLE med provenance, konflikt utan vinnare, multi-building-säker form, Lantmäteriet-port bakom `LANTMATERIET_PHYSICAL_ADDRESS_LOOKUP_ENABLED` (OFF). BRF-sidan visar "Fysisk adress" skilt från "Registrerad adress". Pilot 7 BRF, 0 externa anrop, 0 skrivningar. Inga schemaändringar, ingen auto-apply.

**MANUELL ÅTGÄRD (Geotorget/Lantmäteriet support) - använd denna text direkt:**

```
PRODUKT:  Belägenhetsadress Direkt v4.2 · Byggnad Direkt v3 · Fastighetsindelning Direkt (OGC API Features)
MILJÖ:    Verifiering (apimanager-ver.lantmateriet.se / api-ver.lantmateriet.se)
ENDPOINT: /distribution/produkter/belagenhetsadress/v4.2/referens/fritext · /distribution/produkter/byggnad/v3/ · /ogc-features/v1/fastighetsindelning/collections/registerenhetsomradesytor/items
HTTP:     403 · 403 · 403
TOKEN:    PASS (client_credentials, Basic, HTTP 200, expires_in 3600, scope=default)
EVIDENCE: Belägenhetsadress: "User is NOT authorized to access the Resource ... Scope validation failed"; Byggnad/Fastighetsindelning: "User is NOT authorized to access the Resource. API Subscription validation failed"
TROLIG BLOCKER: applikationen bakom vår consumer key i VER saknar (a) produktscopet/rollen för Belägenhetsadress Direkt (t.ex. rollmönster LMKE/ak00xxxx_..._Ver_R) och (b) prenumeration på API:erna Byggnad Direkt och OGC-Features (scope ogc-features:fastighetsindelning.read)
MANUELL ÅTGÄRD: i Geotorget/API-portalen (verifieringsmiljön) - koppla beställningarna till samma applikation/consumer key, aktivera prenumerationerna, kontrollera att "Juridisk prövning" är godkänd
VERIFIERA EFTER ÅTGÄRD: token-svarets scope ska innehålla mer än "default"; kör om preflighten (1 token + 3 GET) - förväntat HTTP 200 på alla tre
```

**Kvar:** klassificeringsregler i två kopior (backend/frontend); persistens (`BrfPhysicalAddress` 1..N) i BRF-117B.

## SPRINT BRF-116F — Google Street View Building Image Pilot (2026-09-08)

**Status: KLAR BAKOM FLAGGA (default OFF), live-pilot BLOCKERAD av saknad Google-nyckel.** Ren modul `street-view.ts` (adressklassificering PHYSICAL/BOX/CARE_OF/MANAGER/UNKNOWN, metadata först, bild-URL på pano_id, fallback utan kast), `BrfBuildingImageCard` med prioriteten egen bild > Street View > tomläge, skeleton, attribution, delad lightbox, och EEA-layout på BRF-sidan (flikar Byggnadsbild | Karta, aldrig samtidigt när Google-bilden visas). Nyckel endast i webbläsaren (referrer-begränsad), aldrig i backend/logg/DB/API-svar. Inga bulkanrop, ingen listvy, ingen lokal lagring, inga schemaändringar. 16 nya tester (30/30 totalt), produktionsbuild verifierad OFF och ON mot lokal mock på Kerstins, Dalen, Doktor Lindh, Guldmyntet och ett zero-result-fall + interaktiv lightbox/flik-kontroll i Chrome. Checkpoint: Lantmäteriet TOKEN PASS men Belägenhetsadress 403 / Byggnad 403 / Fastighetsindelning 404 → beslut B/C (endast `Brf.correspondence*` med värdesform PHYSICAL; Dalen = UNKNOWN, Doktor Lindh och Guldmyntet = BOX, Kerstins = PHYSICAL). Adressformer: 1 527 PHYSICAL · 546 BOX · 57 CARE_OF · 11 MANAGER · 11 UNKNOWN. Live Google-verifiering: **NOT_RUN — API_KEY_NOT_CONFIGURED**.

**Blocker inför BRF-117A (Lantmäteriet):** prenumeration på Belägenhetsadress/Byggnad/Fastighetsindelning Direkt saknas för applikationen (scope `default`); åtgärdas i Geotorget/API-portalen, ingen kod. Beslut krävs också om Bolagsverket-snapshotens gatuadress får bli kanonisk `Brf`-adress (skulle göra t.ex. Dalen nr 26 PHYSICAL).

**Kvar:** Google Cloud-nyckel + billing (användarbeslut), visuell träffkvalitetsbedömning mot riktig Google, Privacy Policy/Terms of Use före publik drift.

## SPRINT BRF-116C — Deep Check UX & Summary (2026-09-08)

**Status: PASS.** Deep Check är nu en åtgärdsorienterad kontrollrapport: efter avslutad körning dominerar en sammanfattning överst (Kontroll klar / med varning / avbröts · fakta · Nästa steg med riktig "Ladda upp PDF" · HITTAT / KRÄVER ÅTGÄRD / SAKNAS) byggd enbart på kanonisk data (target-scopade fynd, Datakomplettering, dokumentinkorg). Svenska stegnamn, aktivitetslogg i användarspråk med teknisk typ bakom en knapp, källpanel med Kontrollerad/Fynd/Inga fynd/Inte använd/Pausad/Fel, "Vad händer nu?" under körning, all teknik bakom "Visa diagnostik". Ny frontend-testinfrastruktur (`npm test`, Node:s testkörare) med 14 tester. Verifierat i produktionsbuild på Dalen nr 26, Kerstins Gård, Guldmyntet (noll dokumentfynd) och Balladen (delvis fel) samt körläge. Inga schemaändringar, ingen backendändring, inga Git-operationer.

**Kvar:** äkta noll-fynd-fall endast enhetstestat; leverantörsetiketter (`providerLabel` vs `brokerName`) ej harmoniserade.

## SPRINT BRF-116B — BRF Detail Workspace Redesign (2026-09-07)

**Status: PASS.** 253 sviter / 3426 tester gröna. Inga schemaändringar, ingen business-logik ändrad.

**Resultat:** BRF-detaljsidan är nu enförenings-arbetsytan: header med identitet, status och EN primär knapp; toppsektion med byggnadsbild (tomläge), karta (tomläge) och kompakt Datakomplettering med "Nästa steg"; sticky sektionsnavigation; översikt (Om föreningen, Senaste aktivitet, Årsredovisningar med BRF-113A/115-import, Styrelse, Kontakt); ett enda styrelsekort; tomma sektioner hopfällda; registerfält/admin under "Historik". Sidlängd: Dalen nr 26 3 631 → 2 678 px, Kerstins Gård 5 522 → 4 004 px (innehållshöjd vid 1440 px, mätt ur skärmbild); Bonum Brf Guldmyntet (nästan ingen data) 2 348 px; Riksbyggen Göteborgshus nr 14 (två dokument, 33 styrelserader, nio externa fynd) ≥ 5 000 px eftersom styrelsegranskningen och de nio fynden visas i sina arbetssektioner. API-anrop: 15 → 16 anrop vid sidladdning (+1: senaste BRF-kontroll för 'Senaste aktivitet'). Styrelsegranskningen delas från DocumentBoardReviewCard via onReview-callback och inkorgsdata via props - inga dubbla anrop av samma resurs; mätt med Chromes net-log i dev före/efter och i prod efter.

## SPRINT BRF-116 — UX & Workflow Review (2026-09-07)

**Status: PASS.** 253 sviter / 3426 tester gröna. Inga schemaändringar, inga business-regler ändrade.

**Resultat:** fullständig UX-/IA-audit i **docs/UX_AUDIT.md** (33 routes, sex flöden, statusmodell, terminologi, navigation, målbilder, P0–P3-lista). Quick wins: TV & bredband-kön typfiltrerad (3 022 → 1 426, P0), ny navigation START/BRF/ARBETE/DATA/SYSTEM utan platshållare, användarspråk i arbetskön, "Öppna BRF-sidan" + "Teknisk information" i BRF-kontrollen, konsekventa etiketter ("Kan inte hämtas automatiskt", identitet "Medel", källslag i stället för enum), granskningslänk för årsredovisning till BRF-sidan, dokumentupptäckt inbakad i Dokument-kortet. Kommande: BRF-116B–E enligt auditens §12.

## SPRINT BRF-115A — Target-Scoped Broker Results (2026-09-07)

**Status: PASS.** 253 sviter / 3425 tester gröna. Inga schemaändringar.

**Root cause:** presentation, inte persistens - Deep Check-resultatet och mäklarpanelen visade kommuninventariets analyserade annonser (och deras dokument, händelser och räknare) som fynd för mål-BRF:en; persistensen var redan identitetsgrindad (Dalen: 3 kandidater, alla från den matchade annonsen). **Nu:** `scopeBrokerResultToTarget()` ger `targetMatches`/`documents`/`targetSummary` (endast mål-BRF) och `inventorySummary` (statistik); DOCUMENT_FOUND emitteras bara för matchade annonser; panelen skiljer "Inventering" från "Fynd för denna BRF" med analyserade annonser bakom en expander. Arjeplog-testfixturerna borttagna id-scopat (Brf 2152).

## SPRINT BRF-115 — Broker Document Discovery on BRF Detail (2026-09-07)

**Status: PASS.** 253 sviter / 3422 tester gröna. Inga schemaändringar. Ingen skarp import i sprinten.

**Nytt:** Lundin-connector (sitemap → områdessida → annons, robots respekteras, dokument aldrig hämtade) med samma kontrakt som Bjurfors; Deep Check kör alla aktiverade mäklare; delad klassificering/persistens gör varje explicit dokumentreferens till en dedupad `DocumentCandidate` även när PDF:en är blockerad; BRF-sidan visar externa dokumentfynd med rätt åtgärd (Öppna original / Ladda upp PDF, eller Hämta och verifiera) via samma BRF-113A-flöde som Dokumentfynd; Deep Check-vyn visar dokumentfynd konkret med länk till BRF-sidan. Dalen nr 26: Årsredovisning 2025 hittad hos Lundin, BLOCKED_BY_ROBOTS, 0 PDF-hämtningar, synlig på BRF-sidan.

## SPRINT BRF-114 (härdning) — Annual Report Board Extraction & Review, andra passet (2026-09-07)

**Status: PASS.** 251 sviter / 3410 tester gröna. Inga schemaändringar. Kerstins Gårds 9 godkända BoardMember-rader orörda; ingen apply i pilot.

**Nytt:** granskningsversion (`reviewVersion`, `BOARD_REVIEW_STALE`), extraktorversion `BRF-114.1`, OCR_REQUIRED som eget tillstånd med länk till OCR-flödet, årsjämförelse mot föregående års godkända dokumentstyrelse (NY/OFÖRÄNDRAD/ROLL ÄNDRAD/EJ OBSERVERAD I NYARE RAPPORT), fler exkluderingar (justerare, kontaktperson, "valdes till firmatecknare", revisorssuppleant i revisorsmening), namnrimlighetsfilter, "avgått under året" som evidens, arbetsköns EXTRACT_BOARD via observationer. Pilot: Kerstins 9/9, A 9/9, B 10/10, D 12/12, C 0 (glyfskadat textlager, OCR rekommenderas).

## ÄNDRING — BRF-113B Datacompletion Status Sync (2026-09-07)

**Status: PASS.** 251 sviter / 3394 tester gröna. Inga schemaändringar. Ingen produktdata ändrad.

**Root cause.** BRF-sidan hämtade inte om Datakomplettering efter ett godkännande i styrelsekortet (ingen callback), och motorn räknade alla BoardMember-rader oavsett år/roll. **Nu:** Styrelse-status härleds med samma semantik som "Aktuellast verifierade styrelse" (central årspolicy, primaryYear först, primaryYear-1 som reserv, äldre = ENDAST_HISTORISK, revisor/valberedning räknas aldrig, väntande BRF-114-observationer = Kräver granskning), etiketten visar "Klar (ÅR)", /brfs-filter och Dashboard delar reglerna, förvaltarkontakt räknas inte som föreningskontakt, och godkännande uppdaterar Datakomplettering/Nästa steg/styrelselistan direkt. Kerstins Gård: 2/6 → **3/6**, Styrelse Klar (2025), Nästa steg "Leta efter webbplats".

## SPRINT BRF-114 — Annual Report Board Extraction & Review

**Status: PASS (2026-09-07).** 250 sviter / 3378 tester gröna. Enum-migration (två FindingType-värden). 0 skarpa BoardMember-skrivningar.

**Flödet.** Importerad årsredovisning → befintlig textextraktion → deterministisk styrelsesektion → observationer (`ExtractedFinding` BOARD_MEMBER_MENTION / BOARD_EXCLUDED_PERSON_MENTION, med sida, rubrik, ordagrann evidens, confidence) → granskning ("Aktuellast verifierade styrelse", Källa: Årsredovisning ÅR, jämförelse mot befintlig styrelse) → explicit server-låst "Godkänn styrelse från Årsredovisning ÅR" → BoardMember(documentId) med proveniens. Årspolicy: primaryYear först, primaryYear-1 endast som reserv, äldre är historik; olika styrelser samma år → CONFLICT. Ingen AI, ingen radering, idempotent apply.

**Kerstins Gård 2025 (preview).** Sida 5: Thomas Söderberg ordförande (VERY_HIGH); Krister Mattsson, Marcus Sellgren, Erik Harvey (HIGH), Johan Andersson (MEDIUM, ”Avgått 2026”) ledamöter; Niclas Jacobsson, Jenny Björk, Belan Omar, Bosse Sandborn suppleanter (MEDIUM). Exkluderade: revisor Per Gillmert, revisorssuppleant Erik Österlund, valberedning Andreas Antefelt/Samuel Chang/Helene Stenhoff. 9 nya, 0 konflikter. Inte godkänd.

**Nästa steg:** BRF-114A — Controlled First Board Apply.

## SPRINT BRF-113B — Unified Document Review & Direct Import

**Status: PASS (2026-09-07).** 247 sviter / 3353 tester gröna. Inga schemaändringar. Ingen skarp import (`Document` 684 → 684; Kerstins Gård 1, orörd).

**En vy.** `/documents/inbox` (Dokumentfynd) är den kanoniska gransknings- och importvyn för alla tio tillstånd, med deep-links `brfId`/`candidate`. Legacy `/documents/candidates` omdirigerar dit med parametermappning och kan inte längre importera; `POST …/approve` och `…/batch-import` svarar 410. Alla länkar (BRF-sidan "dokumentfynd att granska", startsida, dashboard, bulk, annual-reports, `reviewLinkForStep`) pekar på inkorgen; "Dokumentkandidater" borta ur menyn.

**Rätt åtgärd direkt.** ALLOWED → Förhandsgranska; BLOCKED_BY_ROBOTS → tydlig text + Öppna original + Ladda upp PDF (aldrig server-hämtning); UNKNOWN → "Kontrollera hämtning" (robots-only); LINK_UNAVAILABLE/ALREADY_EXISTS/IMPORTED/CONFLICT/REJECTED har egna åtgärder. Preview visar nu dokumentet inbäddat (lokal blob eller preview-bufferten via API), Förväntat/Identifierat-tabell och importhistorik.

**Browser-assisted import: beslut B.** Ingen standardmekanism ger PDF-bytes från ett original öppnat på annan origin (CORS/sandlåda); ingen "fake direct import" byggdes. Manuella vägen förbättrad: kontext kvar vid Öppna original, drag-and-drop/inklistring, filväljare direkt i Hämtade filer (Chromium).

**Nästa steg:** BRF-114 — Annual Report Board Extraction & Review.

## SPRINT BRF-113A — Safe Document Import & Preview Audit

**Status: PASS (2026-09-06).** 245 sviter / 3345 tester gröna. Migration additiv. Ingen skarp import (`Document` 683 → 683; Kerstins Gård 0; Galeasen 2, oförändrad).

**Varför.** Första riktiga uppladdningen (Kerstins Gård 2025, Bjurfors, robots-blockerad) lämnade inga spår — previewn levde bara i processminnet. **Nu:** varje preview-/importförsök persisteras som `DocumentImportAttempt` (READY/BLOCKED/CONFLICT/ERROR/EXPIRED/CANCELLED/COMMITTED/ALREADY_EXISTS, aldrig binärdata), previewn är låst till kandidat/BRF/typ/år server-side, fel BRF och fel räkenskapsår STOPPAR importen med tydlig text, utgången preview ger `PREVIEW_EXPIRED`, Avbryt går via API (audit CANCELLED), och för `fetchStatus=ALLOWED` finns "Importera": servern hämtar kandidatens egen lagrade URL (ny robots-kontroll, SafeHttpClient, PDF-magic) in i samma preview — commit krävs fortfarande. `BLOCKED_BY_ROBOTS` hämtas aldrig. UI visar BRF/org.nr/år/källa/kandidat INNAN fil väljs och en Förväntat-vs-Identifierat-tabell efteråt. Multers latin1-filnamn rättas.

**Nästa steg:** användaren gör om Kerstins Gård-uppladdningen; auditvy i UI; samma filnamnsfix i `/documents`.

## SPRINT BRF-113 — Annual Report Discovery Inbox & Controlled Manual Import

**Status: PASS (2026-09-06).** 244 sviter / 3321 tester gröna. Migration additiv. Pilot: 19 robots.txt-anrop, 0 PDF-hämtningar, `Document` oförändrat (682). **Import workflow verified to preview; sharp import not executed.**

**Vad som finns.** `/documents/inbox` (*Dokument → Dokumentfynd*): varje årsredovisningsreferens discovery hittat men inte importerat, grupperad per BRF + år med alla källobservationer under. Källslag härleds (WEBSITE / MANAGER_HOSTED / BROKER / SVENSKBRF / SEARCH), hämtningsstatus skiljs från fyndstatus (robots-blockerad = *Kräver manuell uppladdning*). *Öppna original* öppnar i användarens webbläsare — ingen proxy. *Importera PDF* = lokal uppladdning → serververifiering (typ, org.nr, år ur PDF-text, dubblett, ålder) → server-side preview-id → *Godkänn import* (exakt en gång, TTL 15 min) → kanonisk `createDocumentFromBuffer()` utan extraktion.

**Live.** 354 observationer / 93 BRF / 315 uppgifter; 45 i aktiva år (2025:12, 2024:12, 2023:21); 65 READY_TO_IMPORT, 51 ALREADY_EXISTS, 26 robots-blockerade. Mäklarreferenser (Bjurfors) persisteras nu direkt vid discovery.

**Ärligt.** HSB: `FORMAL_ACCESS_NOT_AVAILABLE` (robots blockerar dokumenten, ingen API). Dalen nr 26 saknas — ingen Lundin-observation finns lagrad. Testresidue +171 → +68 Source-rader per full körning (0 Brf/Document).

**Nästa steg:** användaren gör första skarpa importen i UI; textextraktion på begäran; formell HSB-kontakt.

## SPRINT BRF-112 — Official Website Annual Report Discovery

**Status: PASS (2026-09-06).** Samma frysta 20 BRF före/efter, samma budget. 242 sviter / 3293 tester gröna. Ingen import, ingen reset, produktdata orörd.

**Vad som ändrades.** Webbplatscrawlen följer nu interna länkar i prioritetsordning (HIGH: årsredovisningar/arkiv, MEDIUM: dokument/ekonomi/medlemmar, LOW: allmän info) i stället för DOM-ordning, avslutar tidigt när alla aktiva år har en kandidat, och rapporterar sidtelemetri. Alla HTTP-anrop räknas nu exakt (`AsyncLocalStorage` i `SafeHttpClient`). Sidbudgeten är oförändrad.

**Mätt.** Verifierade årsredovisningar 7 → 10 på 151 → 145 requests: **0,046 → 0,069 verifierade/request (+50 %)**. BRF med alla tre år 0 → 1. Masthugget-regression: 20 → 12 requests, arkivsidan som andra sida, alla tre år.

**Ärligt.** 14 av 20 gav noll både före och efter — döda domäner (2), hsb.se-robots (4) och sajter utan PDF:er. WEBSITE räcker inte ensamt.

**Nästa steg:** BRF-113 → MANAGER DOCUMENT DISCOVERY (HSB-väg).

## SPRINT BRF-111 — Verified Digital BRF Positive Control & Bolagsverket Coverage Proof

**Status: PARTIAL (2026-09-06) — med definitivt svar på huvudfrågan.** Noll externa anrop, noll kodändringar, 240 sviter / 3270 tester oförändrat gröna.

**Svaret.** Bolagsverket skriver själva (sidan *Lämna in årsredovisningen digitalt*, uppdaterad 2026-07-27): *"det för närvarande endast är aktiebolag som kan lämna in årsredovisningen … digitalt. Föreningar och övriga företagsformer måste skicka in den på papper."* Sidan för ekonomiska föreningar (2026-01-23) anger enbart pappersadress i Sundsvall.

**Konsekvens.** Ingen bostadsrättsförening kan ha lämnat in digitalt → inget oberoende positivt kontrollfall kan existera → `/dokumentlista` kördes inte (sprintens §7). BRF-täckning i Bolagsverkets dokumentkälla: **NOT OBSERVED, strukturellt omöjlig i dagsläget.** Masthuggets tomma lista i BRF-110 är därmed förklarad.

**Vad som står kvar.** BRF-110:s kontrakt, adapter, källkedjeintegration och probe-CLI är korrekta och redo. Flaggan förblir OFF. Den dag Bolagsverket öppnar digital inlämning för föreningar räcker samma 3-anrops-probe.

**Nästa steg:** ingen Bolagsverket-dokumentsprint nu. Rikta dokumentarbetet mot källor där BRF-årsredovisningar faktiskt finns digitalt idag.

## SPRINT BRF-110 — Bolagsverket Digital Annual Report Capability & Controlled Probe

**Status: PARTIAL (2026-09-06).** Kontraktet är verifierat och behörigheten bekräftad; BRF-täckningen är det inte. Inget gissades, inget importerades, noll DB-skrivningar. 240 sviter / 3270 tester gröna.

**Genombrottet.** WSO2-devportalens publika REST-API gav hela OpenAPI-definitionen för vår produkt — utan inloggning eller CAPTCHA. `POST /dokumentlista` och `GET /dokument/{dokumentId}` finns i produkten vi redan prenumererar på, med samma scope. Råfilen ligger i `backend/src/bolagsverket/contracts/` och låses av ett test.

**Byggt bakom flagga OFF.** Kontraktstolkning (räkenskapsår ur `rapporteringsperiodTom`, aldrig ur inlämningsår), zip-läsare, dokumentkälla med exakt anropsräkning och integritetskontroll, koppling till BRF-109:s källkedja (en listning fyller alla aktiva år, kostar ett anrop), och ett probe-CLI med hårt anropstak.

**Live-proben — 1 anrop.** Masthugget (`7164085370`, verifierad Bostadsrättsförening): HTTP 200, tom lista → NOT_FOUND_AT_SOURCE. Stopp enligt instruktion. Bevisat: behörighet OK, kontrakt OK. Obevisat: att BRF-årsredovisningar ingår. Fas B/C kördes aldrig.

**Nästa steg:** ett positivt fall som bevisligen lämnat in digitalt, samma probe, 3 anrop.

## SPRINT BRF-109 — Annual Report Source Strategy

**Status: PASS (2026-09-06).** 5 pilot-BRF, en Deep Check var, ingen reset, noll Lantmäteriet, ingen auto-apply. 239 sviter / 3227+ tester gröna.

**Vad som ändrades.**

* **Treårsfönster som policy.** Aktiva sökår är nu `primaryYear`, `-1` och `-2` — för 2026 alltså 2025, 2024 och 2023. Ankaret är den konfigurerade inställningen, inte `new Date().getFullYear()` som stegkoden använde förut. 2022 är inte längre ett obligatoriskt aktivt sökmål, men äldre dokument tas fortfarande emot enligt BRF-097.
* **En central källstrategi.** `EXISTING → BOLAGSVERKET → WEBSITE → BROKER → MANAGER → SVENSKBRF → BRAVE`, definierad EN gång, med ett eget tillstånd per räkenskapsår. Ett fynd för 2024 kan aldrig markera 2025 som klart, och det år som styr är alltid årtalet i dokumentet — aldrig året som söktes.
* **Ärliga källstatusar.** Elva strukturerade utfall ersätter "Klar" som enda informationsbärare. En källa som inte är byggd rapporterar `NOT_IMPLEMENTED`, kostar noll anrop, och kedjan går vidare.

**Pilotens utfall.** Källordningen följdes för varje år. Redan lagrade årsredovisningar kostade noll anrop och hoppades över av samtliga senare källor. Bolagsverket och förvaltarkällan rapporterade sitt läge utan att göra ett enda anrop. Brave användes bara som fallback för år som fortfarande saknades.

**Bolagsverket — kartlagt utan gissning.** Dokumentfunktionen finns bevisligen i API-produkten vi redan prenumererar på (operationen `Dokumentlista` plus hämtning per dokument-id). Det motsäger den gamla stubbens antagande att funktionen inte fanns för oss alls. Vad som saknas är endpoint-kontraktet (bakom inloggning i WSO2-devportalen; bolagsverket.se svarar med CAPTCHA på automatiserad hämtning) och bekräftelse på att bostadsrättsföreningar omfattas. Källan står därför som `NOT_CONFIGURED` med en explicit lista över vad som återstår.

**Buggar som piloten avslöjade** (alla åtgärdade och regressionstestade): saknad tidsgräns per källa som frös hela kontrollen, anropsbokföring som multiplicerade en operation till ett anrop per år, och en Brave-fallback som kördes men aldrig syntes i telemetrin.

**Nästa steg:** skaffa Swagger-exporten för `Dokumentlista` och verifiera BRF-täckningen mot ett känt organisationsnummer.

## SPRINT BRF-108 — Annual Report Search Efficiency & Four-Year Coverage

**Status: PASS (2026-09-06).** 20 föreningar, en Deep Check var, **20/20 COMPLETED, 0 errors, 0 auto-apply, 0 budgetöverskridanden, ingen reset.** 237 sviter / 3202 tester gröna.

**Vad som ändrades.** Två åtgärder mot de brister BRF-107 mätte, båda i orkestreringen — ingen ny konnektor:

* **Domänfilter före hämtning.** Rena företags-/personregister (ratsit, merinfo, allabolag, hitta m.fl.) avvisas innan resursen hämtas. En direkt PDF-länk vinner alltid, även på en katalogdomän, och mäklar-, förvaltar- och föreningsdomäner filtreras aldrig.
* **Tvåpass-täckning över åren.** Varje saknat prioriterat år får ETT försök innan något år får ett andra. Budgeten räknar verkliga externa anrop, så en cache-besvarad fråga stjäl inte längre ett äldre års chans.

**Mätt resultat (samma 20 föreningar).** Årstäckning 2023: 0 → 20 föreningar. 2022: 0 → 15. 2024: 16 → 20. Samtidigt sjönk kostnaden: 60 → 56 sökanrop, 110 → 81 totala externa requests, 44 → 35 resurshämtningar. 53 katalogträffar stoppades före hämtning, och de fyra rena katalogdomänerna gick från 26 hämtningar till noll — kapaciteten hamnade i stället på produktiva källor.

**Ärlig avvägning.** Verifierade dokument gick 3 → 2. Det förlorade fyndet var en årsredovisning 2022 som i BRF-107 hittades av en av tre frågor riktade mot 2025. Bredare täckning per år ger grundare sökning per år.

**Kvarstående begränsning.** Full fyraårstäckning är inte garanterad: Deep Checks effektiva budget är tre sökanrop per förening (`MAX_QUERIES_PER_BRF_UI = 3`), medan fyra år kräver fyra. De 15 som nådde 2022 gjorde det tack vare cache. Att höja taket är ett kostnadsbeslut som medvetet lämnats till användaren.

**Nästa steg:** beslut om budgettaket 3 → 4.

## SPRINT BRF-107 — Controlled Deep Check Batch & Discovery Yield Audit

**Status: PASS (2026-09-06).** 20 föreningar, en Deep Check var, **20/20 COMPLETED, 0 errors, 0 auto-apply, 0 budgetöverskridanden, 0 kodändringar.** En ren mätsprint — nu vet vi vad varje källa faktiskt ger.

**Urvalet** byggdes deterministiskt: alla BRF i Mölndal och Partille klassificerades i åtta profiler efter befintlig data, och en kvot togs ur varje profil. 10 Mölndal / 10 Partille, fem förvaltartyper, 5 med känd website, 10 med dokument, 6 med mäklarevidens. Listan frystes före körningen.

**Källranking, empiriskt uppmätt:**

| Källa | Anrop | Fynd | Fynd/anrop | BRF med fynd |
|---|---|---|---|---|
| **Bolagsverket** | **0** | 39 fält | — | **20/20** |
| SCB | 20 | 20 | 1,00 | 20/20 |
| Broker | 15 | 11 | 0,73 | 2/20 |
| Website | 15 | 5 | 0,33 | 5/20 |
| **Dokument** | **60** | **3** | **0,05** | **3/20** |

110 externa anrop totalt, 5,50 per BRF (median 5, max 15). 277 s total körtid.

**Bolagsverket är den överlägset mest värdefulla källan just nu:** 24 `REMOTE_ONLY` + 15 `DIFFERENT` = **39 nya eller ändrade fält till noll externa anrop**, eftersom varje snapshot var färsk nog att återanvändas. Alla 20 fick minst en ny uppgift. 0 identitetskonflikter.

**Dokumentsökningen är flaskhalsen:** 55 % av all budget, 0,05 verifierade dokument per anrop. Och allvarligare — **2023 och 2022 kontrollerades aldrig för någon av de 20**; query-budgeten tog slut efter 2025 och delvis 2024. Det bekräftar empiriskt den begränsning BRF-106 dokumenterade som teoretisk. Av 45 dokumentobservationer var 22 företagskataloger (ratsit m.fl.) och bara 1 en direkt PDF.

**Två observationer värda uppföljning:**

1. **SCB: 19 av 20 gav `SOURCE_DATA_CONFLICT`** — föreningen uppfyller vid individuell uppslagning samtliga SCB-kriterier (verksam, registrerad, rätt juridisk form och säteskommun) men ingår ändå inte i den separat hämtade kommunpopulationen. Samma divergens som BRF-077–080 utredde, nu mätt på redan registrerade föreningar.
2. **Website-kandidater stannar på PENDING.** Fyra högkonfidenskandidater hittades (3 VERY_HIGH + 1 HIGH), varav `brfkvarnfallet.se` uppenbart korrekt — men "verifierade websites" räknas som 0 eftersom ingen auto-godkänns. Avsett enligt apply-policyn, men gör att träffbilden ser sämre ut än den är.

**Same-run evidence observerad:** BRF 11 (Gökegårds Tun) — mäklarsteget hittade 2 dokument, båda blockerade av robots.txt, registrerade som evidens utan bypass. BROKER → DOCUMENT fungerar i samma körning.

**Skrivningar.** 15 av 56 tabeller berörda, uteslutande körnings-, kandidat-, evidens- och cachedata. **0 auto-apply** — ingen av de 20 Brf-raderna rördes. 0 dubbletter i fyra kontroller. Provenance stickprovsverifierad.

**Tester.** Före och efter: **3168/3168, 235/235 sviter.** Browserverifierat i produktionsbuild på båda origins för både hög- och lågyield-fall: 9 noder gröna, 0 spinners, ingen källa i "Väntar".

**Ingen reset, ingen bulk utöver 20, 0 Lantmäteriet-anrop.**

**Nästa steg — valt utifrån data, inte i förväg.** Dokumentsökningen bör åtgärdas före allt annat: filtrera bort kända katalogdomäner *innan* de kostar ett anrop, och omfördela query-budgeten så att alla fyra prioriterade år får åtminstone ett försök. Ingen bulkkörning bör göras innan dess — med nuvarande effektivitet skulle en kommunkörning förbruka merparten av budgeten på katalogbrus.

## SPRINT BRF-106 — Deep Check Change Semantics & Request Accounting Hardening

**Status: PASS (2026-09-06).** BRF-105:s tre mätfel är rättade. Deep Check räknar nu det den upptäcker, beskriver resultatet sanningsenligt, och en delegerad tjänst kan inte längre göra fler externa anrop än den fått budget för.

**Grundorsaken till `NEW = 0`.** `stepBolagsverket()` byggde ett fullständigt jämförelseresultat men pushade aldrig en enda `ChangeClassification`. `summarizeChanges()` fick därför aldrig se fälten — och Dalen nr 26 kunde visa `totalChanges: 0` trots att sex uppgifter just återupptäckts från en tom baseline. Ny ren modul `bolagsverket-change-mapping.ts` gör översättningen, och båda vägarna (cache och refresh) registrerar nu klassificeringarna.

**Semantiken, explicit:** `REMOTE_ONLY` → `NEW_INFORMATION` (räknas) · `DIFFERENT` → `UPDATED_INFORMATION` (räknas, men aldrig `CONFLICT` — det är reserverat för motstridiga KÄLLOR) · `SAME` → `UNCHANGED` (bekräftelse, räknas aldrig) · `BOTH_EMPTY` och `LOCAL_ONLY` → ingen post alls. `LOCAL_ONLY` ger uttryckligen aldrig `NO_LONGER_OBSERVED`: Bolagsverket utelämnar rutinmässigt fält det inte för register över, och ett tyst svar är inte ett dementi.

**DISCOVERED ≠ APPLIED.** `FieldChangeOutcome` bär båda flaggorna separat. Ett fält kan vara `discovered: true`, `NEW_INFORMATION` och `applied: false` samtidigt. Resultatet redovisar `appliedToBrf: false` uttryckligen — Deep Check hittar och visar, apply sker enbart via de explicita apply-flödena.

**Stegnoten är inte längre missvisande.** "0 fält skiljer sig" är ersatt av hela jämförelsen: *"10 fält kontrollerade · 2 nya uppgifter · 2 avvikande · 4 bekräftade"*. En tom jämförelse säger "Inga fält kunde jämföras".

**Request accounting: tre skilda begrepp.** En OPERATION ("sök årsredovisning 2025") får göra flera ANROP; varje anrop räknas mot både kategori- och totaltak; `externalRequestCount` visar uteslutande faktiskt utförda anrop. Deep Check reserverar nu hela det kvarvarande utrymmet före en delegerad operation, **skickar ned samma tal som gräns** där tjänsten stödjer det, och lämnar tillbaka outnyttjad reservation efteråt. Lösningen är generell (`reserveDelegated()`/`settleDelegatedOperation()`), inte DOCUMENT-specifik. Taken är oförändrade: 50 totalt.

**Dalen verifierades utan reset och utan nya anrop.** Ett read-only replay-test läser BRF-105:s sparade körning ur databasen och kör dess faktiska fältstatusar genom den nya mappningen: 10 fält, 6 `REMOTE_ONLY` → **NEW = 6, totalChanges = 6**. Testet verifierar samtidigt att den historiska raden är oförändrad och att replayen inte skriver något. **Ingen Dalen-reset, ingen ny Dalen-körning, ingen retroaktiv omskrivning.**

**Pilot (Bonum Brf Rosenrot, Mölndal).** Vald för att den visar alla fem jämförelsestatusar i en körning: 4 `SAME`, 2 `REMOTE_ONLY`, 2 `DIFFERENT`, 1 `LOCAL_ONLY`, 1 `BOTH_EMPTY`. Resultat: `newInformation: 2`, `updatedInformation: 2`, `totalChanges: 4`, `unchanged: 4` — bekräftelser räknas inte. **Reserverat = utfört = 5 anrop** (BRF-105 hade 3 reserverade / 4 utförda). 7 av 56 tabeller ändrade, Brf-raden orörd, ingen auto-apply, Dalen opåverkad.

**Tester.** 22 nya. Full svit **3168/3168, 235/235 sviter** (baslinje 3146/233). Typecheck, lint och båda builds rena. Browserverifierat i produktionsbuild på `localhost` och `127.0.0.1`.

**Kvarstående.** Endast Bolagsverket-steget bidrar än så länge med fältnivå-klassificeringar — SCB, website, board, contact och telecom rapporterar fortfarande på källnivå. Dokumentsökningen hinner fortfarande bara med de första prioriterade åren inom sin query-budget.

**0 Lantmäteriet-anrop. Ingen bulkkörning.**

## SPRINT BRF-105 — Deep Check Active Discovery & Fresh-BRF Orchestration

**Status: PASS (2026-09-06).** Deep Check är inte längre en ren jämförelsemotor. En förening utan tidigare data får nu en verklig kontroll: BRF-104A gav 0 externa anrop och 0 återupptäckta fält från Dalen nr 26:s tomma baseline — BRF-105 ger **4 utförda anrop och 6 återupptäckta Bolagsverket-fält** från exakt samma utgångsläge.

**Ren orkestrering — inga nya connectors.** Deep Check anropar de tjänster som redan fanns: `BrfBolagsverketCompareService.refresh()` när snapshoten saknas eller är äldre än 90 dagar (annars återanvänds den), `SearchDiscoveryPipelineService.runWebsiteAndLocalCrawlStage()` när webbplatsen är okänd, och `runExternalDocumentSearchStage()` när ett prioriterat räkenskapsår saknas. Samma kodvägar som enrichment-jobbet använder.

**Fem semantiska fel rättade:**

1. **Bolagsverket utan snapshot gav SUCCESS "0 fält skiljer sig".** Nu hämtas uppgiften aktivt först. Ett svar utan fjärrdata ger `NO_REMOTE_DATA_TO_COMPARE` — aldrig SUCCESS. "Inget skiljer sig" och "inget att jämföra mot" är skilda utfall.
2. **Pausad förvaltarkontroll rapporterades som genomförd.** Nu `SKIPPED` med ett uttryckligt PAUSED-sluttillstånd.
3. **`externalRequestCount` räknade budgetreservationer, inte anrop.** Nu två skilda mått: reservationen håller taken, `executed` är vad användaren ser.
4. **Cache-återanvändning såg ut som en hämtning.** Nya händelser `SOURCE_REUSED` och `SOURCE_NOT_USED` skiljer lagrad data och medvetet oanvänd källa från ett riktigt anrop.
5. **Källor stod kvar som "Väntar" efter avslutad körning.** Källpanelen har nu sluttillstånd: Klar / Återanvänd / Ej använd / Pausad / Ej nåbar.

**Historisk inlämningssemantik kodifierad.** Att en mindre BRF före räkenskapsår 2025 saknade generell skyldighet att lämna in årsredovisningen betyder varken att den saknas eller att källan ska hoppas över. Ett uteblivet fynd för 2024 och äldre är `NOT_FOUND_AT_SOURCE` — aldrig `ANNUAL_REPORT_DOES_NOT_EXIST` eller `FILING_VIOLATION`. Ett regressionstest granskar de maskinläsbara utfallsfälten mot just de begreppen.

**Pilot före Dalen (HSB Brf Korndahl, Mölndal):** COMPLETED, 3 utförda anrop av 50, Bolagsverket ur 20 dagar gammal snapshot (0 anrop), känd webbplats crawlad, dokumentsökning körd. 8 av 56 tabeller ändrade, Brf-raden orörd — ingen auto-apply, inga breda writes, ingen runaway search.

**Dalen-acceptans:** reset-preview 1 rad → reset → preview 0 → **exakt en** Deep Check. Återupptäckte `correspondenceStreet`, `correspondencePostalCode`, `correspondencePostalCity`, `registeredAt`, `organisationForm` och `businessDescription` (samtliga `REMOTE_ONLY`), avvisade 7 katalogträffar i webbplatssökningen, körde 2 dokumentqueries för 2025. 7 av 56 tabeller ändrade. **Samtliga 12 RESET_DATA-fält fortfarande NULL** — Deep Check upptäcker och presenterar, den applicerar aldrig.

**Kvarstående lucka (medvetet inte åtgärdad):** `summary.totalChanges` blev 0 trots de 6 återupptäckta fälten — BOLAGSVERKET-steget pushar inga `ChangeClassification`-poster, så fälten når aldrig `summarizeChanges()`. De syns i resultatet men räknas inte som NEW. Uppdraget tillåter exakt en Dalen-körning; en kodändring efteråt hade lämnat den nya vägen overifierad mot just det testfallet. Detta är nästa steg.

**Övrigt att känna till:** utförda anrop kan överstiga reserverade i delegerade steg (Dalen: DOCUMENT reserverade 1, utförde 2) — kategoritaket är i praktiken en gräns på operationer, inte anrop, när arbetet delegeras till sökpipelinen. Totaltaket (50) respekteras. Dokumentsökningen hann bara med 2025 inom sin egen query-budget.

**Tester.** 15 nya (kraven A–Q). Full svit **3146/3146, 233/233 sviter** (baslinje 3131/232). Typecheck, lint och båda builds rena. Browserverifierat i produktionsbuild på `localhost` och `127.0.0.1`: 9 noder gröna, "Externa anrop: 4 / 50", 0 spinners/pulser, ingen källa i "Väntar".

**0 Lantmäteriet-anrop. Ingen bulkkörning. Ingen reset efter sluttestet — Dalen-resultatet är kvar för inspektion.**

## SPRINT BRF-104A — Fresh Import / Deep Check-verifiering (BRF Dalen nr 26)

**Status: PASS (2026-09-06) — mätningen genomförd, men resultatet är att Deep Check inte återupptäcker något från en tom baseline.** Ingen kod ändrades under sprinten; detta var ett rent observationstest.

**Körningen.** En (1) Deep Check via `POST /deep-check/runs` — samma kodväg som UI:t. **COMPLETED, 12/12 steg, 256 ms, 0 errors, 0 warnings.** Samtliga steg SUCCESS, men `totalChanges = 0` och `newInformation = 0`.

**Huvudresultat.** Deep Check är DISCOVER → COMPARE → PRESENT, och flera steg jämför uteslutande mot redan lagrat material. Koden dokumenterar det själv: WEBSITE gör *"ingen bred sökning i Deep Check"*, CONTACT gör *"ingen ny generell persondatainsamling"*, MANAGER är pausad sedan BRF-026B, ANNUAL_REPORTS har `autoImport: false`. En förening utan tidigare data får därför **inget värde av en Deep Check ensam** — de upptäckande flödena (Bolagsverket-import, website discovery, dokumentdiscovery) är separata och måste köras var för sig.

**Skrivningar.** DB-diff över samtliga 56 tabeller: **exakt 1 ändrad — `brf_deep_check_run` +1**. 55 oförändrade. Alla 12 nollställda Brf-fält är fortfarande NULL och `updated_at` är orört. **0 faktiska externa anrop** (se fynd 2 nedan). Lantmäteriet användes inte.

**Tre fynd, dokumenterade men INTE åtgärdade** (uppdraget förbjöd kodändring under mätningen):

1. **BOLAGSVERKET rapporterar SUCCESS trots att ingen kontroll kunde göras.** Steget anropar `compare()`, som bara läser en lagrad `BolagsverketOrganisation`-snapshot. Efter reseten fanns ingen, och tjänsten returnerar då `fields: []`/`remoteFetchedAt: null` — tolkat som "0 fält skiljer sig". Skillnaden mellan *inget skiljer sig* och *ingenting kunde jämföras* försvinner. Den enda väg som faktiskt hämtar från Bolagsverket är `refresh()`, som Deep Check inte anropar.
2. **`externalRequestCount` mäter budgeterade, inte utförda anrop.** `trySpend()` ökar räknaren före anropet. Körningen redovisade 1 externt anrop trots att noll faktiskt gjordes.
3. **Källpanelen visar "Väntar" efter completion** för källor som aldrig kontaktades (Mäklarsidor/Hemnet-avstängd, Dokumentkällor). Kosmetiskt och statiskt — ingen spinner, ingen fastnad körning — men missvisande.

**Browserverifiering.** Alla 9 visuella pipeline-noder gröna, "Steg 12 av 12", "Externa anrop: 1 / 50", COMPLETED, 34 loggade händelser, **0 spinners/pulser/bounce** efter completion — ingen regression från BRF-101. Verifierat på både `localhost` och `127.0.0.1`.

**Ny observation om en känd begränsning:** `/brfs/deep-check` drabbas av samma Next 16.3.2 Turbopack dev-hydreringsregression som de 12 redan dokumenterade routerna (`useSearchParams()` under page-level `<Suspense>`) — sidan fastnade intermittent på "Laddar BRF-kontroll…" i dev på båda origins. En produktionsbuild renderade och hydrerade korrekt på båda, vilket bekräftar dev-regressionen och utesluter en applikationsbugg. Routen bör läggas till listan i CLAUDE.md (som därmed blir 13).

**Tester.** 3131/3131 godkända, 232/232 sviter — oförändrat mot BRF-104.

**Nästa steg.** (1) Besluta om BOLAGSVERKET-steget ska skilja "inget skiljer sig" från "ingen snapshot finns", och om det ska få trigga `refresh()`. (2) Överväg om `externalRequestCount` ska mäta utförda anrop. (3) Låt källpanelen visa "Ej använd" vid terminalt tillstånd. (4) För att faktiskt återskapa Dalen nr 26 krävs de separata upptäckande flödena — inte ännu en Deep Check.

## SPRINT BRF-104 — Controlled Single-BRF Reset & Fresh Import Test Harness

**Status: COMPLETED (2026-09-06). Första skarpa RESET_DATA genomförd samma dag** — efter granskning och uttryckligt godkännande kördes en (1) RESET_DATA mot BRF Dalen nr 26. 22 rader borttagna, exakt de previewen angav; global diff över samtliga 56 tabeller visade 8 ändrade och 48 oförändrade. CORE_IDENTITY intakt, 0 orphans i nio kontroller, 0 externa anrop, 0 fysiska filer (föreningen saknade dokument). Post-reset preview: 0 rader. Föreningen ligger nu som en ren baseline-identitet inför ett separat fresh-import-test — som INTE har startats. `DELETE_BRF` har fortfarande aldrig körts skarpt.

**Vad det är.** En administrativ funktion för att återställa EN verifierad förening till ett definierat grundläge, så att BRF-kontroll kan köras om mot den som ett kontrollerat fresh-import-test. Två åtskilda lägen: **RESET_DATA** (behåller identiteten, tar bort återställningsbar data) och **DELETE_BRF** (raderar även `Brf`-raden). Ny modul `backend/src/admin/brf-reset/`, admin-sektion längst ned på BRF-detaljsidan.

**Dependency map, härledd ur den faktiska FK-grafen** (`information_schema` + ON DELETE-regler, inte ur antaganden): 48 modeller klassificerade — 27 BRF_OWNED, 2 CONDITIONAL (`Source`/`SourceReference`, som saknar `brf_id` och därför bevisas per rad), 2 BRF_LINKED (`BrfCandidate` — raderas aldrig), 17 SHARED_GLOBAL, **0 UNKNOWN**. Raderingsordningen respekterar samtliga RESTRICT-kedjor.

**Baseline identity:** samtliga 23 skalära Brf-fält klassificerade utifrån sin faktiska skrivväg i koden. 5 CORE_IDENTITY + 2 OPERATIONAL behålls; 11 enrichment- och 1 derived-fält nollas. Fyra fält (`buildYear`, `renovationYear`, `buildingType`, `email`) behålls trots att de är enrichment — de kommer enbart från manuell Excel-import och kan inte upptäckas på nytt, så att nolla dem vore permanent dataförlust.

**Säkerhetsmodell.** Fem grindar före varje skrivning: ägarskap (inget får vara UNKNOWN), identitet, confirmation (verifieras i backend mot databasens faktiska org.nr — en kringgången frontend ger noll skrivningar; DELETE_BRF kräver den starkare frasen `RADERA <org.nr>`), aktiv process (OCR/Deep Check/discovery/import blockerar, men dödas aldrig), och plan. Allt i EN transaktion. Filer raderas EFTER commit, med avsikt: filsystemet kan inte rullas tillbaka, så en kvarlämnad fil är det säkra utfallet snarare än en rad utan sin fil. Preview och skarp körning delar samma `buildPlan()` — previewen visar per konstruktion exakt det urval som sedan raderas.

**Skrivningar.** Live-previewen mot Dalen nr 26 mättes med exakta `count(*)` över **samtliga 56 tabeller** före och efter: radidentiska. **PRODUCT DATA WRITES = 0, EXTERNAL REQUESTS = 0.** `Ingen befintlig produktions-/BRF-data ändrades.`

**Preview-resultat (Dalen nr 26, RESET_DATA):** 22 rader totalt — 7 `external_source_candidate_evidence`, 6 `external_source_candidate`, 4 `brf_deep_check_run`, 1 vardera av `bolagsverket_organisation`, `bolagsverket_check_result`, `bulk_discovery_run_item`, `source_reference`, `source`. 0 fysiska filer. 12 Brf-fält återställs, 11 behålls. 25 modeller skyddas, inklusive en länkad `BrfCandidate` som behåller sin länk. Inga blockers; en varning om en delad SourceReference som behålls.

**Tester.** 36 nya (2 sviter): 19 rena klassificeringstester + 17 integrationstester med helt isolerade fixturer. Täcker krav A–W, inklusive full transaktionsrollback, alla tre blockerartyperna, idempotens, att en annan BRF inte påverkas, och att delad Supplier/ManagingAgent/Source överlever. Full svit 3095/3095 → **3131/3131 (232 sviter)**. Typecheck, lint och build rena i backend och frontend. Browserverifierad på både `localhost` och `127.0.0.1`.

**En brist upptäckt och åtgärdad:** `StorageProvider` saknade helt ett raderings-API — utan det hade varje reset lämnat kvar samtliga PDF:er på disk. `deleteFile()` tillagt, medvetet begränsat till en fil i taget (aldrig katalog, aldrig rekursivt).

**Ingen ny modell infördes.** Auditkraven uppfylls av en strukturerad lograd plus det synkrona resultatet; en `ResetRun`-tabell hade krävt en migration utan att tillföra något funktionen behöver.

**Nästa steg.** (1) Granska previewen för Dalen nr 26 och godkänn eller avvisa en skarp RESET_DATA. (2) Kör därefter BRF-kontroll som en separat operation. (3) Överväg en extra spärr för `DELETE_BRF` innan den används skarpt första gången.

## SPRINT BRF-103A — Lantmäteriet Capability Probe (Belägenhetsadress Direkt v4.2)

**Status: PARTIAL — STOPPAD enligt uppdragets stoppregel (2026-09-06).** OAuth2-autentiseringen mot Lantmäteriets verifieringsmiljö är **verifierad och fungerar**. Dataåtkomsten till Belägenhetsadress Direkt v4.2 gör det **inte** — tjänsten svarar HTTP 403.

**Vad som faktiskt hände.** Token-anropet lyckas fullt ut: HTTP 200, `grant_type: client_credentials`, klientautentisering via `Authorization: Basic` (första försöket — ingen fallback behövdes), `token_type: Bearer`, `expires_in: 3600`, ett 1068 tecken långt JWT. Det efterföljande dataanropet mot `GET /referens/fritext` nekas: *"User is NOT authorized to access the Resource: /referens/fritext. Scope validation failed."*

**Rotorsak.** Den beviljade scopen är exakt `default` — WSO2 API Managers generiska fallback, som varje giltig applikation får oavsett vilka API:er den prenumererar på. Inget produktspecifikt scope för Belägenhetsadress Direkt är kopplat till våra credentials i verifieringsmiljön. Detta är ett prenumerations-/behörighetsärende i Lantmäteriets portal, inte ett kodproblem. Produkten är dessutom märkt "Juridisk prövning: Ja" i Geotorget, vilket kan innebära att åtkomsten kräver ett godkännande som ännu inte är klart.

**Konsekvens att hålla isär:** ett giltigt Lantmäteriet-token bevisar INTE dataåtkomst. De är två separata behörighetslager — klientautentisering mot API Manager, och en produktprenumeration som kopplar produktspecifika scopes till applikationen. Se den permanenta faktanoteringen i `CLAUDE.md`.

**Vad som byggdes.** En fristående, read-only integrationsgrund i `backend/src/lantmateriet/` enligt kodbasens etablerade mönster (`config/` + `auth/` + `http/` + domänklient + `pilot/`-CLI), med `bolagsverket/auth/token-cache.ts` och `bolagsverket/http/rate-limiter.ts` återanvända oförändrade. Koden är komplett och behöver ingen ändring för att köras om när prenumerationen är på plats. Den är medvetet INTE registrerad i `app.module.ts` — ingen endpoint, inget DI-token, oåtkomlig från produktionsflöden.

**Skrivningar.** PRODUCT_DATA_WRITES **0**, empiriskt mätt med radräkning före/efter en probe-körning över tio tabeller (`brf`, `document`, `document_text`, `agreement`, `agreement_service`, `supplier`, `price_record`, `extracted_finding`, `source`, `source_reference`) — samtliga identiska. Utöver mätningen finns ett strukturellt bevis: ett test verifierar att ingen fil i integrationen importerar Prisma, så proben *kan* inte skriva. **Externa anrop: 8 totalt** (4 token + 4 API) över fyra körningar, varje dataanrop med `maxHits=1`. Ingen masshämtning.

**Secrets.** Consumer Key, Consumer Secret och access tokens skrivs aldrig till logg, UI, testoutput eller dokumentation. Token-endpointens felsvar citeras aldrig (kan eka tillbaka `client_id`); API-resursernas dokumenterade `Fault`-objekt citeras via namngivna fält — det var just den skillnaden som gjorde 403:ans faktiska orsak avläsbar i stället för en gissning. `redactSecrets()` är en andra, oberoende skyddsnivå. Ny permanent regel införd i `CLAUDE.md`.

**Tester.** 30 nya, samtliga nätverksfria. Full svit **3095/3095 godkända, 230/230 sviter**. Typecheck, lint (`--max-warnings=0`) och build rena. Baslinjens enda fallerande test (`document-import-batch.integration.spec.ts`, BRF-053) passerade i efterkörningen utan att koden rörts — timing-relaterat, orelaterat till sprinten.

**Två buggar fixade.** (1) `LANTMATERIET_VER_BELAGENHETSADRESS_BASE_URL` i `.env` var trunkerad mitt i ordet och saknade `hetsadress/v4.2` — hade den inte upptäckts först skulle proben gett en missvisande 404 i stället för det verkliga behörighetsbeskedet. (2) `describeIdentifierShape()` krävde RFC 4122:s versionsbitar, som Lantmäteriets egna dokumenterade exempel-id:n inte uppfyller.

**Nästa steg.** (1) Verifiera prenumerationsstatus för Belägenhetsadress Direkt v4.2 i Geotorget/API-portalen — ett portal-/avtalssteg, inte ett kodsteg. (2) Kör om samma probe oförändrad när den är på plats. (3) Först därefter, bedöm BRF-103:s omfattning utifrån vad API:t faktiskt returnerar. Gå inte vidare till Byggnad Direkt eller Fastighetsindelning Direkt innan dess — varje produkt kräver sin egen prenumerationsverifiering.

## SPRINT BRF-102 — Bjurfors Municipality Connector & Deep Check Integration

**Status: COMPLETED (2026-09-05).** Produktionssätter BRF-099B:s bevisade kommun-först-metod som en riktig, återanvändbar connector och gör Deep Checks mäklarsteg till verkligt arbete.

**Kommun först.** Ny modul `backend/src/broker-discovery/`. Frågan är aldrig "vad finns om den här föreningen?" utan "vad finns i den här kommunen?" — kommunens annonsindex hämtas en gång och återanvänds sedan av varje Deep Check i kommunen. Mölndals 509 annonser indexerades på **två externa anrop**.

**URL-upplösning utan gissningar (DEL 6).** Samtliga URL:er kommer från Bjurfors EGEN sitemap, som deras robots.txt pekar ut. Djupet i `/sv/tillsalu/{region}/{kommun}/{område}/{adress}/` avgör posttypen. En kommun som saknas i sitemapen blir UNAVAILABLE i stället för att prövas mot nätverket — vägen som gav 404 i BRF-099B är permanent stängd.

**Identitet.** Beslutet fattas av BRF-099B:s redan testade `matchListingToBrf()`; BRF-102 räknar bara fram signalerna. Motsägelse kräver TVÅ oberoende källor för samma gata (registrets adress OCH föreningens eget namn) — annars blir utfallet MEDIUM, som ändå aldrig kan bli SAFE_TELECOM.

**Parkvägen-regressionen är verifierad live.** Annonsen på Parkvägen 6 i Sävedalen anger föreningsnamnet "Göteborgsvägen 43" — en verklig Partilleförening på en annan gata. Utfallet är CONFLICT, och annonsens fem telekomfält tillskrivs aldrig den föreningen.

**Dokument.** Bjurfors robots.txt blockerar `/contentassets/*.pdf` — exakt där årsredovisningarna ligger. Samtliga dokumentfynd (80 i Mölndal, 4 i Partille) rapporteras `DOCUMENT_FOUND_BUT_BLOCKED`. Permanent egenskap hos källan; inget hämtas.

**Databas.** Två additiva migrationer: `BrokerMunicipalityInventory` (kommunindex-cache — `SearchExecutionCache` kräver `brfId` och kan inte uttrycka en kommun) och `BrokerSourceSetting` (administratörens val per mäklarkälla).

**Mäklarkällor i Inställningar.** Registret över elva mäklare ligger i KOD (`broker-source-registry.ts`) eftersom implementationsstatus är en egenskap hos koden; databasen lagrar bara administratörens val. Registret vinner alltid — en obyggd källa kan aldrig bli aktiv, och en förmåga utan implementation renderas överstruken och inaktiverad. Bjurfors läser samma konfiguration som Deep Check; `enabled=false` ger verifierat noll externa anrop.

**Skrivningar.** PRODUCT_DATA_WRITES **0** (samtliga produkttabeller radräkningsidentiska med baseline). DISCOVERY_CANDIDATE_WRITES 38 `ExternalSourceCandidate` (BROKER_SITE, alla PENDING). DISCOVERY_CACHE_WRITES 2. RUN_METADATA_WRITES 3 Deep Check-körningar. `Source`/`SourceReference` +0 från BRF-102 (verifierat — tillväxten under testkörningen kommer helt från den sedan tidigare kända testsvitsläckan).

**Live-resultat.** Partille: 56 annonser, 13 analyserade, 4 HIGH, 1 CONFLICT, 3 SAFE_TELECOM. Mölndal: 509 annonser, 34 analyserade, 4 HIGH, 21 årsredovisningar. Deep Check för Brf Kerstins Gård: 1 772 ms, 4 anrop, 2 HIGH, 8 säkra telekomfält. Göteborg endast preflight (~196 anrop, ~108 s) — ingen skarp körning.

**Tester:** +118. Full svit **229 sviter / 3065 tester gröna**. tsc rent (backend + frontend), eslint utan `--fix` rent, båda produktionsbuildarna gröna. Browserverifierat på `localhost` och `127.0.0.1`, tre skärmbredder.

**Gate: PASS.** Rekommenderat nästa steg: Göteborg-körning som egen godkänd sprint, därefter Svensk Fastighetsförmedling som andra connector mot samma registerkontrakt.

---

## SPRINT BRF-101 — Deep Check Live Discovery & Animated Demo Flow

**Status: COMPLETED (2026-09-05).** Gör Deep Check till ett verkligt live discovery-flöde för EN förening och visualiserar arbetsgången - allt drivet av den faktiska körningen, aldrig av fabricerade händelser.

**Live discovery:** webbplatssteget kör nu `runDiscoveryScoped()` med ENBART `BrfWebsiteProvider` enligt known-source-first (registrerad/verifierad webbplats används som mål; saknas den görs ingen bred sökning alls). Dokumentsteget jämför kandidatlistan mot CURRENT_STATE i stället för att lista om det redan kända.

**Händelsemodell:** ny `events`-kolumn (migration `20260917090000_brf_101_deep_check_events`, rent additiv) med STRUKTURERADE händelser - type/step/source/status/message/at/metadata. UI-texten härleds i frontend. Varje händelse bär sin egen tidsstämpel.

**Pipeline:** de tolv tekniska stegen grupperas till nio visuella noder. Mappningen bor i BACKEND (`PIPELINE_NODES`, via `GET /deep-check/steps`) så en nods status alltid härleds entydigt ur körningen. En nod med flera steg får den strängaste statusen - ett misslyckat delsteg kan aldrig gömmas bakom ett lyckat.

**UI:** `/brfs/deep-check` byggd enligt designreferensen med portalens eget designsystem - söktabbar, identifierad förening, horisontell pipeline, progress + request-räknare, samt aktivitetslogg / central arbetsyta / källista. `prefers-reduced-motion` respekteras; ingen funktion beror på animation. Dubbelklicksskydd och återanslutning vid omladdning (`?runId=`).

**Skrivningar, mätta över TVÅ körningar:** PRODUCT_DATA_WRITES **0** (samtliga elva produkttabeller oförändrade). DISCOVERY_CANDIDATE_WRITES 0. RUN_METADATA_WRITES: `BrfDeepCheckRun` +2, `DiscoveryRun` +2, `Source`/`SourceReference` +0. `BoardContactService.runSearch()` anropas medvetet inte - den skapar BoardMember/BrfContact, som här räknas som produktdata.

**Bugg hittad och åtgärdad:** första live-körningen rapporterade 29 "nya fynd" för en förening där inget nytt fanns - `CURRENT_STATE` satte alltid `sourceUrl: null` och dokumentsteget jämförde inte mot nuläget, så hela den befintliga kandidatlistan klassades som ny varje körning. Efter fixen: `totalChanges: 0`, 29 dokument korrekt klassade som redan kända.

**Demo-case:** HSB Brf Otterhällan i Göteborg (716409-4828) - 12/12 steg COMPLETED på 6 sekunder, 2-3 externa anrop.

**Tester:** +17. Full svit **222 sviter / 2958 tester gröna**. tsc rent, production build grön, ingen ny lint-skuld.

**Gate: PASS.** Rekommenderat nästa steg: källspecifika vyer i arbetsytan, diff mot föregående körning, och ett Bjurfors-connectorbeslut utifrån BRF-099B:s RETEST.

---

## SPRINT BRF-100 — Single BRF Deep Check, Refresh & Change Detection

**Status: COMPLETED (2026-09-05).** Nytt administrativt verktyg: en fullständig kontroll av EN enskild bostadsrättsförening, med förändringsdetektering mot det portalen redan vet. Route `/brfs/deep-check` ("BRF-kontroll"), plus knappen **Kör full kontroll** på varje BRF-detaljsida.

**Orkestrering, inte en ny pipeline.** Tolv steg (Identitet, Bolagsverket, SCB, Befintliga källor, Webbplats, Förvaltare, Mäklarsidor, Årsredovisningar, Styrelse, Kontakt, TV/bredband, Jämförelse) anropar redan befintliga tjänster - `BrfBolagsverketCompareService`, `ScbDiscrepancyService`, `DocumentDiscoveryService`, `BoardContactService`. Ingen datainsamlingslogik duplicerades.

**Tre bärande principer:** (1) inga externa anrop före entydig identitet - ett tvetydigt namn ger en valjlista, aldrig en gissning; (2) felisolering per steg, med identitetssteget som enda undantag som får stoppa körningen; (3) en skillnad över tid är inte en konflikt - jämförelsen använder den tidpunkt observationen FAKTISKT beskriver, aldrig hämtningstidpunkten.

**Datamodell:** ny `BrfDeepCheckRun` + migration `20260916090000_brf_100_deep_check_run` (rent additiv). Bedömning **MODEL_PARTIAL** för `BrfEnrichmentRun`: den är steg-major över många BRF medan Deep Check är BRF-major över ett objekt, och `EnrichmentJobService.onModuleInit()` reapar globalt alla PENDING/RUNNING-rader i sin tabell - delad tabell hade fått tjänsterna att avliva varandras körningar.

**Bugg hittad och åtgärdad i sprintens egen kod:** SCB-steget anropade `checkOrganisation()` ovillkorligt, vilket skriver en provenance-rad per anrop - varje körning blev därmed en permanent skrivning (uppmätt: +1 `Source` per omkörning). Åtgärdat genom att återanvända en lagrad kontroll yngre än sju dygn. Verifierat: två körningar i rad ger noll skrivningar.

**Datapåverkan:** samtliga produkttabeller identiska före/efter. 0 permanenta produktwrites.

**Tester:** +69 (57 enhets-, 12 integrationstester). Full svit **220 sviter / 2935 tester gröna**. tsc, eslint och frontend production build rena.

**Gate: PASS.** Rekommenderat nästa steg: koppla in de faktiska sök-stegen bakom en kostnadsbekräftad knapp, och bygg en diff-vy mellan två Deep Check-körningar.

---

## SPRINT BRF-099B — Bjurfors Municipality Discovery Pilot — Partille

**Status: COMPLETED (2026-09-05).** READ-ONLY pilot (0 connector, 0 telekomskrivning, 0 migration) som testade den omvända discovery-modellen mot BRF-099A: inventera Bjurfors utbud KOMMUNVIS för hela Partille i stället för att söka per förening. Live BRF-antal i Partille lästes från databasen (56), aldrig hårdkodat.

**Kärnresultat: kommunbaserad discovery är mätbart överlägsen.** 0,714 HIGH-matchningar per discovery-fråga mot BRF-099A:s 1 användbar BRF per 7,5 sökningar - en **5,4x förbättring** per discovery-fråga och **2,4x** räknat på samtliga externa anrop. Ett enda anrop mot `/sv/tillsalu/vastra-gotaland/partille/` gav hela kommunens aktiva utbud; att indexet verkligen aggregerar underområden bevisades med en kontrollfråga mot Sävedalens områdesindex.

**Siffror:** 26 externa anrop (1 robots / 7 discovery / 13 sidhämtningar / 5 identitetsstöd). 19 unika annonser, 22 dubbletter kollapsade. 5 unika BRF matchade HIGH (8,9 % av registret), 1 MEDIUM, 1 IDENTITY_CONFLICT, 49 utan annons - partitionen komplett och disjunkt (56/56). 5 BRF med telekominformation, **3 med SAFE_TELECOM** (5,4 %). 0 extraktionsfel i den manuella granskningen av samtliga fynd.

**Viktigaste fyndet - mäklarsidans eget föreningsnamn är inte ett identitetsbevis.** Bjurfors-annonsen för Parkvägen 6 angav ordagrant `Namn: Göteborgsvägen 43`, ett namn som matchar en registerförening exakt (org.nr 769623-3084). Två oberoende källor visade att den föreningen har EN adress (Göteborgsvägen 43) och 6 lägenheter, och att Parkvägen 6 inte är en av dem. Hade fältet betrotts ensamt hade "Fiber via Bahnhof, 1 000 Mb" tillskrivits fel förening. Ett namn utan adresstöd ger därför numera bara MEDIUM, och en motsägande adress ger CONFLICT som slår ut även org.nr-matchning.

**Övrigt bekräftat:** Bjurfors kontorssida är INTE kommunavgränsad (innehåller Göteborg och Lerum) - 3 av 19 annonser korrekt klassade OUTSIDE_MUNICIPALITY. Aktiv/såld-mönstret från BRF-099A bekräftat exakt: aktiva annonser namnger föreningen (8/8), sålda aldrig (0/8). Booli användes enbart som DISCOVERY/IDENTITY-stöd, aldrig som oberoende telekomevidens.

**Bugg i sprintens egen kod, hittad och rättad:** SAFE_TELECOM-grinden krävde `SOURCE_CONSISTENT` och blockerade därmed `SOURCE_PARTIAL` - som bara betyder ofullständig, inte otillförlitlig. Grinden var därmed praktiskt onåbar (0 säkra fynd trots fem otvetydigt identifierade föreningar). Rättad till att blockera enbart CONTRADICTORY och AMBIGUOUS.

**Datapåverkan:** 0 skrivningar från sprintens egen kod. Produktionstabeller identiska före/efter.

**Beslut: Gate RETEST** (inte BUILD). Identitetsmatchningen är robust och request-effektiviteten klart bättre, men SAFE_TELECOM-täckningen (3 av 56) vilar på ett enda mättillfälle i en liten kommun. **Rekommenderat nästa steg: samma modell i Mölndal** innan ett connectorbeslut.

---

## SPRINT BRF-099A — Broker Telecom Validation Pilot

**Status: COMPLETED (2026-09-05).** Djuppilot (READ-ONLY, 0 connector, 0 telekomskrivning, 0 migration) som följer upp BRF-098:s breddaudit. Fryst, reproducerbar 100-BRF population (Göteborg 58 / Mölndal 25 / Partille 17), stratifierad i två dimensioner (kommun x telekomstratum) via `md5(id)`-ordning - MEDVETET utan BRF-098:s extrema gap_score-filter, som hade snedvridit yield-mätningen. Exakt 70 TELECOM_GAP / 30 HAS_EXISTING_TELECOM.

**Tre avgörande källfynd:**

1. **Länsförsäkringar Fastighetsförmedling: `NOT_SUITABLE_FOR_AUTOMATION`.** 4/4 objektsidor (två regioner, båda sökvägsformerna) gav enbart navigations-skal - JS-renderad SPA, samma felläge som Fastighetsbyrån i BRF-098. Källan har den MEST permissiva robots.txt av alla granskade. **Robots-tillåtelse och teknisk läsbarhet är helt oberoende egenskaper** - BRF-098 rekommenderade källan "hög prioritet" utan att någonsin ha hämtat en objektsida (`targetsTested: 0`).
2. **Aktiv kontra såld annons avgör allt.** Svensk Fastighetsförmedling behåller sålda sidor men STRIPPAR beskrivningstexten där telekom står (0 telekomfynd på 7 sålda sidor). Bjurfors bevarar texten men delistar äldre objekt.
3. **Identitet är flaskhalsen.** Bjurfors har ett strukturerat föreningsfält ("Namn: BRF Masthugget") på AKTIVA annonser - försvinner på sålda. Nytt begrepp `IdentityMethod` skilt från identitetsNIVÅ: `NAME_ON_LISTING_PAGE` (6 fynd, ingen extern källa krävs) vs `ADDRESS_VIA_EXTERNAL_INDEX` (2 fynd, kräver Booli-uppslag per objekt).

**Resultat:** 101 externa anrop (4 robots / 47 sökningar / 49 sidhämtningar / 1 Booli). 18 telekomfynd, samtliga manuellt granskade mot originalsidan (DEL 40: färre än 30 -> ALLA granskas). **0 fynd med WRONG_*-utfall** - identitets-, teknik- och hastighetsprecision 100 %. `OVERALL_FINDING_PRECISION` 72,2 %, där hela avdraget beror på att KÄLLTEXTEN motsäger sig själv (tre olika bredbandsleverantörer på en sida; 140 kr och 240 kr för samma paket på en sida), inte på extraktionsfel. Yield över den frusna populationen: 7 % ANY_TELECOM vid HIGH-identitet, 8 % vid MEDIUM och uppåt.

**Booli (DEL 3): bekräftat `DISCOVERY_SOURCE`, aldrig evidenskälla.** Har egna BRF-sidor med namn + adresslista (löste identiteten för 2 fynd som annars stannat på MEDIUM) men 0 telekominformation - och räknas per DEL 31 aldrig som en andra, oberoende bekräftelse eftersom den återpublicerar mäklarnas objekt.

**Datamodell:** oförändrad bedömning från BRF-098 (`MODEL_SUFFICIENT` utom saknat access-teknik-fält). Ingen migration behövd för auditens genomförande.

**Datapåverkan:** 0 skrivningar från sprintens egen kod (audit-CLI:t gör inga Prisma-anrop alls). Produktionstabeller identiska före/efter; endast den sedan tidigare kända `Source`/`SourceReference`-testsvitsläckan rörde sig.

**Källrekommendationer (telecom evidence):** Bjurfors `RETEST` (bäst källa, men 76,5 % precision < tröskeln 80 %). Svensk Fastighetsförmedling `RETEST` (endast aktiva annonser är användbara - piloten nådde bara en). Länsförsäkringar `NOT_SUITABLE_FOR_AUTOMATION`. Booli `DISCOVERY_ONLY`.

**Beslut: Gate PASS** (piloten besvarade sin fråga; svaret är "inte ännu"). **Ingen connector byggs.** Rekommenderat nästa steg: **BRF-099B — Broker Telecom Retest (Active Listings Only)** mot Bjurfors, riktad specifikt mot AKTIVA/på-förhand-annonser, innan ett byggbeslut.

---

## SPRINT BRF-098 — Broker & Booli Annual Report + Telecom Source Audit

**Status: COMPLETED (2026-09-04).** Ren källaudit/pilot (0 produktionsconnector byggd) - systematisk, LIVE granskning av Booli + 9 svenska mäklarkedjor för tre separata syften: årsredovisningar, TV/bredband, BRF-/fastighetsfakta. Fryst, reproducerbar 25-BRF pilotpopulation (Göteborg/Mölndal/Partille, informationsluck-prioriterad).

**Kärnfynd:** 8 av 9 mäklarkedjor gav VERIFIERADE, rika telekomfynd (explicit leverantör/teknik/hastighet/avgift) när en listning fanns - men mäklarsidor är listningsberoende (ingen persistent BRF-sida, till skillnad från Booli). Ett konkret, citerat exempel (Brf Stenbiten 7, svenskfast.se): gruppavtal Bahnhof-fiber ingår i avgiften + en direkt, AKTUELL (2024) årsredovisnings-PDF hittad. Booli bedöms `USE_AS_DISCOVERY_ONLY` (0 org.nr, 0 telekom, årsredovisning inloggningsgated på 3 granskade sidor) - primärt en nedströms aggregator, inte en oberoende evidenskälla. Fastighetsbyrån `NOT_SUITABLE_FOR_AUTOMATION` (JavaScript-renderad, verifierat tom vid direkt hämtning).

**Identitetsrisk konkret bekräftad:** en namnkollision (Booli, "Furan 12" → fel förening i Luleå) undveks via kommun-/adresskontroll; ett adress+namn-fynd utan synligt org.nr nedgraderades korrekt till `IDENTITY_MEDIUM`, inte `HIGH`.

**Genomfört:** Ny, ren, 100 % testad klassificeringsmodul (`broker-source-audit-logic.ts`, 35 tester) - identitet/leverantör/teknik/hastighet/kollektiv-status/temporal semantik, återanvänder BRF-097s sexårspolicy oförändrad. Reproducerbart audit-CLI + strukturerad JSON-output (`BRF-098-output/`).

**Datamodell:** `MODEL_SUFFICIENT` för leverantör/hastighet/kollektiv-status/temporal historik/provenance - `AgreementService.speedDown/speedUp/groupAgreement/validFrom/validTo` redan exakt matchande fält. `MODEL_PARTIAL` för endast EN sak: inget dedikerat access-teknik-fält (fiber/coax).

**Datapåverkan:** 0 skrivningar (CLI:t gör inga Prisma-anrop alls). DB-snapshot identisk för alla produktionstabeller.

**Källrekommendationer:** Årsredovisningar → Svensk Fastighetsförmedling (`BUILD_CONNECTOR`). TV/bredband → Svensk Fastighetsförmedling/Bjurfors/Länsförsäkringar Fastighetsförmedling (`RETEST_LATER`, hög prioritet). BRF-fakta → Booli (`USE_AS_DISCOVERY_ONLY`).

**Beslut: Gate PASS.** Rekommenderat nästa steg: **BRF-099A — Broker Annual Report Connector Pilot** riktad mot Svensk Fastighetsförmedling, eller en riktad telekom-uppföljning mot de 25 frusna pilot-BRF:erna.

---

## SPRINT BRF-097 — Annual Report Six-Year Import Policy

**Status: COMPLETED (2026-09-04).** Central, provider-oberoende policy som förhindrar att gamla årsredovisningar (räkenskapsår äldre än ett rullande sexårsfönster, `MIN_IMPORT_FISCAL_YEAR = CURRENT_YEAR - 6`, dynamiskt) nyimporteras - INNAN BRF-098 (Booli/mäklare) öppnar fler källor. Rent framåtriktat: samtliga 682 befintliga dokument (inkl. 258 som enligt policyn är TOO_OLD) helt grandfathered, orörda.

**Enforcement:** Ny, ren policy-modul (`annual-report-import-policy.ts`) inbyggd i `DocumentsService.createDocumentFromBuffer()` - den ENDA, verifierat universella produktions-skrivvägen för `Document` (0 bypass-vägar hittade). Täcker automatiskt manuell uppladdning, kandidatgodkännande (enskilt/batch/helautomatiskt via `EnrichmentJobService`) och samtliga pilot-CLI:er utan egen kod i någon av dem. UNKNOWN_YEAR (räkenskapsår ej känt) blockeras ALDRIG - endast deterministiskt TOO_OLD gör det. Gäller ENDAST `ANNUAL_REPORT` (verifierat: `BYLAWS` med samma gamla år blockeras inte).

**Live audit mot produktionsdata:** av 682 befintliga ANNUAL_REPORT: **341 ELIGIBLE, 258 TOO_OLD, 83 UNKNOWN_YEAR** (matchar exakt BRF-094s tidigare räknade 83). Dry-run mot 1346 kända kandidater: 97 ELIGIBLE, 133 TOO_OLD, 26 UNKNOWN_YEAR.

**Datamodell:** `MODEL_SUFFICIENT` för historisk närvaro (befintlig `DocumentCandidate` räcker). `MODEL_PARTIAL`/`DEFERRED_MODEL_CHANGE` för en strukturerad TOO_OLD-status (kräver migration, medvetet ej gjord - `FAILED`+en greppbar `ANNUAL_REPORT_TOO_OLD:`-notes-markör används istället).

**Tester:** 28 nya (18 policy-boundary + 6 audit-logic + 4 nya i documents.integration.spec.ts + 2 nya i document-discovery.integration.spec.ts, samtliga i egna, dedikerade BRF-fixturer). Full svit: **215/215 suiter, 2687/2687 tester** (baseline + exakt 28, aritmetiskt bekräftat).

**Datapåverkan:** 0 nettoförändring för samtliga berörda tabeller (`document`/`document_candidate`/`brf`/m.fl. identiska radantal före/efter). Enda avvikelsen är det redan kända, orelaterade Source/SourceReference-testläckaget (andra filer, ej BRF-097s egna).

**Beslut: Gate PASS.** `POLICY_GATE=PASS`, `HISTORICAL_METADATA=DEFERRED_MODEL_CHANGE` (explicit tillåtet). Rekommenderat nästa steg: **BRF-098 — Broker & Booli Annual Report Source Audit**, som ärver denna policy automatiskt.

---

## SPRINT BRF-INFRA-001 — Dev Process Ownership & Deterministic Restart

**Status: COMPLETED (2026-09-04).** Ren infrastruktursprint (0 produktändringar) - löste återkommande, verifierat läckage av övergivna `nest start --watch`/`next dev`-processer som överlevde `stop.ps1` och fortsatte reagera på filändringar. Rotorsak: den gamla logiken sökte bara NEDÅT från port-ägaren (som i en watch-kedja är ett LÖV, inte roten). Ny lösning: en oriktad graf-komponentmodell (`Get-ProcessComponents`/`Get-BrfPortalenProcessFamilies`/`Stop-ProcessFamily` i `ProcessIdentity.psm1`) som grupperar HELA processfamiljen och klassificerar/dödar den i sin helhet. `stop.ps1`/`start.ps1`/`status.ps1` omskrivna kring modellen; `restart.ps1` oförändrad.

**Två verkliga buggar hittade och fixade under sprintens EGEN testning:** (1) PowerShells tysta array-uppackning för exakt-ett-element (fixat med unary-komma). (2) En kritisk self-kill-bugg - det körande scriptets EGEN process klassificerades som en orphan och dödade sig själv ("Exit code 255"), fixat genom att exkludera `$PID` i alla tre skriptens processsnapshots.

**Live-verifiering (allt riktigt, inget simulerat):** 5/5 sekventiella restart-cykler → 1+1+0. 2/2 genuint överlappande/samtidiga `restart.ps1`-anrop → konvergerar säkert till 1+1+0 (en instans vinner, den andra avlivas rent som orphan - se begränsningar). Idempotent start (redan igång) och stop (redan stoppat). Kontrollerad, omedelbart återställd watch-reload för både backend (`main.ts`) och frontend (`layout.tsx`) - 0 orphans i båda fallen. Live port-konflikttest med en riktig, markörlös dummy-process - backend-start avbröts korrekt UTAN att röra dummy-processen.

**Tester:** `ProcessIdentity.Tests.ps1` utökad 15→**41 assertions, 41/41 gröna** (fixture-baserat, inga riktiga processer krävs). Full backend-svit: **213/213 suiter, 2659/2659 tester**. `tsc --noEmit`: 0 fel. `eslint` (utan `--fix`): 105 fel/29 varningar - samtliga i 14 filer från TIDIGARE sprintar, ingen rörd av denna sprint. DB-hälsa efter all processavlivning: 0 `OCR_RUNNING`, 290/290 kommuner aktiva.

**Datapåverkan:** 0 skrivningar från sprintens egen kod (ren PowerShell/processhantering).

**Kända begränsningar:** Genuint samtidiga script-anrop är säkra i slutresultat men inte graciösa (förloraren avlivas istället för att avböja med ett eget meddelande) - rekommenderad framtida lås-fil, ej byggd. En PORT_CONFLICT på backend blockerar även frontend-starten i samma anrop (befintligt, oförändrat beteende).

**Beslut: Gate PASS.** Det ursprungliga, verkliga zombie-processträdet som motiverade sprinten är permanent avslutat. Rekommenderat nästa steg: valfri, liten lås-fil-förbättring för samtidiga anrop; därefter BRF-097/BRF-098 (kvar från tidigare planering, ej påbörjade).

---

## SPRINT BRF-096A — Population Definition Audit

**Status: COMPLETED (2026-09-04).** Fastställde varför BRF-Portalens nationella SCB-referens (~24 911) och kommunernas verifierat aktiva BRF-antal (t.ex. Göteborg: 1877, 119,3 % av kommunens SCB-referens) legitimt skiljer sig - de mäter olika populationer, inte ett fel.

**Kärnfynd:** 24 911 är EXAKT och reproducerbart summan av samtliga 290 kommuners individuella SCB-count (`computeNationalPopulationTotal()`, BRF-075). Källan är SCB Företagsregistrets `hamtaforetag`-API, filtrerad på Företagsstatus=verksam+Registreringsstatus=registrerad HOS SKATTEVERKET (en snävare, statistisk aktivitetsdefinition) + Juridisk form=53. Göteborgs 315 tidigare individuellt SCB-kontrollerade BRF (BRF-079/080, återläst) gav 0 % SCB-medlemskap men 100 % förklaringsgrad - samtliga uteslutna pga Skatteverkets striktare status, inte ett datafel. **Slutsats: 24 911 är korrekt för sin egen population, och dagens UI-etikett ("BRF enligt SCB") är redan korrekt formulerad** - ingen UI-ändring behövdes.

**Extern referens:** en Bolagsverket-attribuerad "~29 000 aktiva/~40 000 totalt registrerade"-uppgift hittades men kunde INTE primärkälleverifieras (CAPTCHA-blockerad, aldrig kringgången) - rapporterad med tydlig reservation.

**Tester:** 15 nya (ren logik). Full svit: **213/213 suiter, 2659/2659 tester** grönt på FÖRSTA försöket.

**Datapåverkan:** 0 skrivningar. `Brf`/`BolagsverketOrganisation`/`Municipality` identiska före/efter.

**Beslut: Gate PASS.** Samtliga 12 kärnfrågor besvarade med hög säkerhet.

---

## SPRINT BRF-095 — Targeted Annual Report Acquisition Pilot

**Status: COMPLETED (2026-09-04).** Den första RIKTIGA, riktade dokumentinsamlingen mot 25 frysta, verifierade BRF-webbplatser (LATEST_ONLY, 0 Search/Brave, fasindelad med gate). Ingen ny pipeline byggd - `DocumentDiscoveryService.runDiscovery()` bröts ut till en delad `runDiscoveryScoped(brfId, providers, urlOverride?)` (27 tester bekräftar oförändrat beteende), import skedde via befintlig `approveAndImport()`.

**Resultat:** ELIGIBLE_TARGETS=66 (matchade BRF-094s uppskattning exakt). DISCOVERY_YIELD 60 % (15/25), **IMPORT_YIELD 0 %** - 0 nya årsredovisningar. 10 ALREADY_IMPORTED (duplicate guard fungerade korrekt), 10 NO_TARGET_DOCUMENT, 2 ROBOT_BLOCKED, 3 MANUAL_REVIEW (samtliga hsb.se-hostade, robots.txt blockerar även PDF-identitetskontrollen - ny, konkret bekräftelse av BRF-071s kända begränsning). **Gate PASS ändå** - samtliga säkerhets-/integritetskrav uppfyllda (0 fel-BRF-importer, 0 okontrollerad crawl, 0 oväntade mutationer), och sprintuppdraget definierar uttryckligen att en pilot kan PASS:a även vid låg yield.

**Datapåverkan:** 0 nya Document. +8 DocumentCandidate (normal biprodukt, syns korrekt i granskningskön, verifierat live).

**Operativt fynd (ej kodbugg):** en >1 dygn gammal, övergiven `nest start --watch`-instans (sedan 2026-09-03) bekräftades aktivt reagera på filändringar hela dagen - trolig rotorsak till den PID-avvikelse BRF-094 observerade. Rörd EJ (per uttrycklig instruktion), byggsteget isolerades istället helt. Rapporterat för användarens egen bedömning.

**Beslut: Gate PASS.** Rekommenderat nästa steg: **IMPROVE_WEBSITE_DISCOVERY** (riktad lösning för hsb.se-blockeringen) före ytterligare skalning av verified-website-strategin.

---

## SPRINT BRF-094 — Annual Report Coverage & 2022-2025 Acquisition Strategy

**Status: COMPLETED (2026-09-04).** Ren, READ-ONLY täcknings-/gap-analys - ingen ny datainsamling, 0 externa anrop. Ny, permanent, återanvändbar analysmodul (`annual-report-coverage-analysis.ts`, 41 enhetstester) + CLI-audit-skript (`pilot/annual-report-coverage-audit.pilot.cli.ts`), reproducerbar mot live-data.

**Kärnfynd (live, 2026-09-04):** Endast **62 av 2152 BRF:er (2,9 %)** har minst en årsredovisning från 2022-2025; **1819 (84,5 %)** saknar årsredovisning helt. SvenskBRF (514 av 682 dokument totalt) gav **0** dokument inom 2022-2025 - bekräftar BRF-072s tidigare, mindre stickprov. BRF:ens egen webbplats gav bäst aktualitet (55,9 % inom fönstret). Identifierad, kostnadsfri "zero-search" target-pool: **346 BRF:er** (321 i högsta prioritetstier P1).

**Datakvalitetsfynd (rapporterade, INTE åtgärdade - utanför scope):** 2 dokument (byte-identisk fil) felaktigt kopplade till två OLIKA, snarlikt namngivna föreningar. 108 möjliga dubbletter (samma BRF+år, olika filhash). Ett pre-existing, litet testsvit-städläckage (+171/+169 `Source`/`SourceReference`-rader, spårat till ett tiotal ÄLDRE, orelaterade testfiler - inte orsakat av BRF-094).

**Operativt fynd (åtgärdat under sprinten, ej en kodbugg):** en `nest start --watch`-instans från en TIDIGARE session (2026-09-03) hade aldrig stoppats och ägde fortfarande port 4100; två av dagens `stop.ps1`-anrop dödade dessutom fel PID och lämnade en redundant andra backend-instans + fem tomma terminalfönster. Samtliga 9 identifierade (kommandorad innehöll `C:\Projekt\BRF-Portalen` direkt) och säkert stängda - exakt en backend/frontend kvarstår.

**Tester:** 41 nya (rena enhetstester, 0 DB-åtkomst). Full svit: **211/211 suiter, 2610/2610 tester** grönt på FÖRSTA försöket. `tsc`/`eslint`: 0 nya fel.

**Datapåverkan:** 0 skrivningar från BRF-094s egen kod (se ovan för det separata, pre-existing testläckaget).

**Beslut: Gate PASS.** Rekommenderat nästa steg: **GO BRF-095 — Targeted Annual Report Acquisition Pilot** mot den identifierade zero-cost-poolen (346 BRF:er), LATEST_ONLY som default, prioritetsordning P1→P4, INNAN bredare Brave/Search-discovery.

---

## SPRINT BRF-093 — Board & Contact Provenance UI (+ TILLÄGG: digital årsredovisningsstatistik)

**Status: COMPLETED (2026-09-04).** Fortsatte BRF-091/092s princip till `BoardMember`/`BrfContact`: en ny, delad resolver (`board-contact-provenance.ts`) exponerar canonical proveniens ("Källa: Föreningens webbplats / Verifierad ÅÅÅÅ-MM-DD / Visa källa") på BRF-detaljsidans styrelse-/kontaktsektioner, N+1-fritt (verifierat med query-spy). Dokumentbaserade fynd återanvänder BRF-091/092s dokumentresolver oförändrad (ingen duplicerad logik).

**Allvarligt fynd, fixat:** `BrfContact.source.url` kan för SCB-importerade kontakter vara en intern `scb://...`-cachenyckel, inte en riktig webbadress - den BEFINTLIGA UI-koden länkade detta i vissa fall utan kontroll (en latent "död knapp"). Fixad generellt via en ny `isBrowsableUrl()`-kontroll (kräver http/https), bekräftad LIVE i browsern: "Källa: Officiell myndighetskälla" visas korrekt UTAN klickbar knapp.

**TILLÄGG (mid-sprint):** dashboarden fick en ny, dokumenträknad (inte BRF-räknad) digital-andel PER EXAKT ÅRTAL i "Årsredovisningar - digitalt vs skannat"-kortet - 0 ny fråga, verifierad mot BRF-090s ursprungliga siffror (exakt match).

**Live browserverifiering, samtliga 5 scenarier (konkreta BRF:er, inte simulerat):** webbcrawl-styrelseledamot med klickbar källa; dokumentbaserad styrelseledamot MED klickbar länk (Visa original + Visa källsida); dokumentbaserad ledamot UTAN klickbar länk (etikett visas, inga döda knappar); webbcrawl-kontakt; SCB-kontakt (`isBrowsableUrl()`-fixen bekräftad). 0 konsolfel. Board-täckning 96,1 %, kontakt-täckning 96,2 %.

**Tester:** 12 nya (8 enhet + 2 integration + 2 dashboard). Full svit: 210/210 suiter, 2569/2569 tester grönt - grönt på FÖRSTA försöket (ingen testfixturbugg denna gång, tack vare BRF-092s etablerade isolerad-fixtur-regel).

**Datapåverkan:** 0.

**Beslut: Gate PASS.** Rekommenderat nästa steg: B (årsredovisningsextraktion) eller C (förbättrad styrelse-/kontaktinsamling) - provenance-UI är nu komplett för Document/BoardMember/BrfContact, nästa värde ligger i ÖKAD täckning, inte mer visning.

---

## SPRINT BRF-092 — Provenance UI + Digital Document Classification

**Status: COMPLETED (2026-09-04).** Gjorde BRF-091s canonical proveniens och BRF-090s digital/skannad-klassificering synliga: nytt `provenance`+`classification`-fält på samtliga dokument-API-svar (`resolveDocumentProvenance()`/`classifyDigitalOriginal()`, återanvänt oförändrat), UI på `/brf/[id]`s dokumentlista ("Visa original"/"Visa källsida"/klassificering/källa/hämtningsdatum + filter) och två nya `/dashboard`-kort. 0 nya DB-kolumner, 0 externa anrop, allt runtime-beräknat från redan lagrad data.

**Resultat (live-verifierat i riktig databas + browser):** Digital originalfil 184/Skannad 497/Blandad 0/Okänd 1. Täckning: Original-länk 93,4 %, Källsida 84,5 %, Canonical källa 93,4 % - medvetet TRE separata mått (se ARCHITECTURE.md), inte en enda sammanslagen siffra. De 45+61 kvarstående BRF-091-luckorna visas nu ärligt i UI:t (klassificering syns, källa/länkar utelämnas gracefully - aldrig en död knapp) istället för att vara osynliga.

**Två testbuggar hittade OCH fixade under sprinten (inga produktionskodbuggar):** (1) ett nytt test återanvände `createTestPdfBuffer()` och fick en falsk dubblettkrock när pdf-lib:s interna, sannolikt sekundgranulära tidsstämpel råkade ge identisk fileHash i en tidspressad full körning - fixat med explicit unikt textinnehåll. (2) samma nya test delade filens gemensamma `testBrfId`-fixtur, vilket tyst bröt ett HELT ANNAT, redan befintligt tests `documents[0]`-antagande (ingen `orderBy`) - fixat genom att isolera båda nya testerna i egna, dedikerade BRF-fixturer (redan etablerat mönster i samma fil). Båda buggarna hittades genom upprepade fulla testkörningar, inte isolerade körningar - en påminnelse om varför denna sprintserie konsekvent kräver den fulla sviten som slutgiltig grind.

**Tester:** 9 nya (6 enhet + 3 integration). Full svit: 208/208 suiter, 2557/2557 tester grönt (körd tre gånger under felsökningen av ovanstående, grönt de sista två gångerna i följd).

**Datapåverkan:** 0.

**Beslut: DEL 20 (board-/kontaktproveniens i UI) bekräftad trivialt genomförbar men INTE implementerad - egen framtida sprint (BRF-093) vid behov.**

---

## SPRINT BRF-091 — Provenance Hardening & Deterministic Backfill

**Status: COMPLETED (2026-09-03).** Åtgärdade BRF-090:s huvudfynd: `Document.sourceId` deterministiskt backfillad från redan lagrad `DocumentCandidate`-data (0 externa anrop), nytt `Source.discoveryPageUrl`-fält (separerar direkt-URL från sidan där länken hittades), samtliga dokumentimportvägar härdade att skriva canonical proveniens direkt.

**Resultat:** 637/682 dokument (93,4 %) fick `sourceId` satt deterministiskt (576 med `discoveryPageUrl` också), 45 lämnades medvetet NULL (genuint oense källkandidat-URL:er, ingen gissning). Ny delad resolver (`document-provenance-resolver.ts`, CANONICAL→LEGACY_FALLBACK→UNKNOWN, 8 tester) - byggd och testad, ännu INTE kopplad till UI/API.

**ALLVARLIG BUGG HITTAD OCH FIXAD UNDER SPRINTEN:** efter en lyckad backfill + obligatorisk full testkörning visade en efterkontroll att ALLA 637 nya `Source`-rader hade försvunnit. Rotorsak (funnen via empirisk bisektion av samtliga 207 testsviter, inte kodläsning - felet var osynligt för ett enradigt grep p.g.a. en radbrytning): `brf-bolagsverket-compare.service.integration.spec.ts`s `afterAll`-städning körde `source.deleteMany({ where: { references: { none: {} } } } })` HELT UTAN typ-/tidsavgränsning, insvept i en tystande `.catch()` - matchade och raderade VARJE föräldralös `Source`-rad i HELA delade dev-databasen vid varje full testkörning. Fixad (lade till `type`-avgränsning, matchande testets egen `SourceReference`-städning) och EMPIRISKT verifierad (en syntetisk `WEBSITE`-rad överlevde en riktig, full 207-svit-körning efter fixen). Tre andra, partiellt skyddade filer fick samma `type`-avgränsning som defense-in-depth. Ingen produktions-/BRF-data påverkad - endast nyss skapade testrader/BRF-091-backfillrader, backfillen kördes om säkert med identiskt resultat. Ny permanent regel i CLAUDE.md.

**Tester:** 8 nya (resolver). Full svit körd flera gånger under felsökningen, 207/207 grönt som slutgiltig bekräftelse efter fixen.

**Datapåverkan:** 637 nya `Source`-rader, 637 `Document.sourceId` satta. Ingen annan tabell ändrad (verifierat before/after).

**Beslut: GO BRF-092 (Provenance UI + Digital Document Classification)** - koppla resolvern till en riktig endpoint/UI.

---

## SPRINT BRF-090 — Document & Data Provenance Audit + Digital Annual Report Analysis

**OBS (numrering):** sprintuppdraget angav "BRF-089" men det numret var redan använt (se posten nedan) - dokumenterad som BRF-090, nästa lediga sekventiella nummer. Se DOKUMENTATION.md för samma notering.

**Status: COMPLETED (2026-09-03).** Read-only audit: hur väl kan portalen svara VAD/VARIFRÅN/VILKEN URL/NÄR/HUR SÄKERT för dokument/styrelse/kontakter, plus en ny digital-vs-skannad-klassificerare för årsredovisningar.

**Avgörande fynd:** `Document.sourceId` (den avsedda vägen till Source.url) är **0 % populerad (0/682)** trots att nuvarande kod korrekt skriver den - klassificerat UNKNOWN (bäst underbyggd hypotes: legacy, föregår denna kod). **Samma information finns dock FORTFARANDE bevarad till 100 %/91,1 % via en annan, redan existerande relation** (`DocumentCandidate.url`/`sourcePageUrl`) - portalens FAKTISKA dokumentproveniens är därför mycket bättre än den "avsedda" modellen ensam antyder.

**SPÅR B (ny klassificerare, `digital-original-classification.ts`, 8 tester):** använder uteslutande redan lagrad `DocumentText.extractionMethod` per sida (aldrig textinnehåll - textinnehåll kan komma från OCR). Resultat (samtliga 682, ingen sampling): **DIGITAL_ORIGINAL 184 (27,0 %), SCANNED 497 (72,9 %), MIXED 0, UNKNOWN 1.** MIXED=0 förklarat: dagens OCR körs på HELA dokumentet, inte per sida - ett genuint blandat fysiskt dokument kan strukturellt inte observeras som MIXED idag.

**SPÅR C (styrelse/kontakt/fältevidens):** redan nästan komplett provenance - BoardMember 797/797 (100 %) har en exakt resolvbar källa (webb-URL eller dokument+sida), BrfContact 287/289 (99,3 %), BrfFieldEvidence ~100 %.

**Gap-analys:** 1 genuin MODEL_GAP (ingen egen `discoveryPageUrl`-kolumn), resten är UNKNOWN/legacy - INGA nya modeller behövs, `Document.sourceId` kan backfillas deterministiskt (0 externa anrop) från redan lagrad `DocumentCandidate`-data.

**Tester:** 8 nya. Full svit grön (oförändrad baseline).

**Datapåverkan:** 0 - helt read-only.

**Beslut: GO BRF-091 (Provenance Hardening & Backfill)** - deterministisk `sourceId`-backfill + en ny, liten `Source.discoveryPageUrl`-kolumn.

---

## SPRINT BRF-089 — Browser Verification & Activity UI QA

**Status: COMPLETED (2026-09-03).** Ren verifieringssprint - slutförde den interaktiva browserverifieringen av BRF-088 som saknades då (Chrome-tillägget var frånkopplat).

**Resultat: samtliga BRF-088-referensvärden bekräftade EXAKT i en riktig, interaktiv Chrome-session** - global (2152/2150/2/0/100%), Göteborg (1879/1877/2/0/100%, SCB 1574, **119,4%** korrekt diskret presenterat, ingen cap), Mölndal (179/179/0/0/100%), Partille (56/56/0/0/100%). `/dashboard/inactive-brfs` reconcilerar exakt mot API, 0 delete-funktion. Detaljsidornas neutrala badge bekräftad (endast VERIFIED_INACTIVE, aldrig ACTIVE). `/brfs`-sök hittar inaktiva poster oförändrat. 0 console-/hydreringsfel. 0 externa anrop, 0 DB-mutationer.

**Chrome-tillägget:** frånkopplat vid start - grundorsak (Chrome-processen kördes inte alls) identifierad och åtgärdad (startade Chrome), ingen produktändring krävdes.

**Upptäckt (EJ åtgärdad, pre-existing, utanför scope):** en delad `KpiCard`/grid-layoutbugg (siffror/etiketter klipps av vid ~640-750px bredd) - bekräftat identisk i en helt orörd, redan befintlig sektion ("Kandidater — deduplicering") - alltså inte introducerad av BRF-088, och en riktig fix kräver att röra en delad komponent bortom denna sprints scope. Rekommenderas som egen, framtida sprint.

**Tester:** 0 nya (0 kodändringar). Baseline (205/205, 2532/2532, tsc/eslint/build gröna) oförändrad.

**Datapåverkan:** 0.

**Beslut: Gate PASS** (med det pre-existing layoutfyndet dokumenterat, inte blockerande). Rekommenderad uppföljning: en avgränsad KPI-grid-layoutsprint + telefonbreddstestning när miljön tillåter.

---

## SPRINT BRF-088 — Active Population Dashboard & Inactive BRF Review

**Status: COMPLETED (2026-09-03).** Gjorde BRF-087B:s 100 % verifierade Bolagsverket-aktivitetsstatus synlig i `/dashboard` och byggde en säker, read-only granskningsvy för inaktiva BRF.

**Resultat:** Ny, delad `BrfActivityMetricsService` (ovanpå oförändrad `classifyBrfActivity()`) - ny "BRF-register"-sektion på `/dashboard` (global + kommun-skopad, live), ny `GET /dashboard/inactive-brfs`-endpoint + `/dashboard/inactive-brfs`-sida (tabell, INGEN delete-funktion, neutral etikett), ny neutral statusbadge på `/brf/[id]`. Aktivitetsstatus (Bolagsverket) och SCB-täckning hålls strikt isär i backend/API/UI - SCB-täckningsformeln (`registeredBrf/officialPopulation`, aldrig capad vid 100 %) oförändrad.

**Verifierat:** Backend-svar matchar EXAKT förväntade referensvärden (globalt 2152/2150/2/0/100 %; Göteborg 1879/1877/2/0/100 %, SCB 1574/119,4 % oförändrad). `/dashboard/inactive-brfs` returnerar båda kända INACTIVE korrekt. `next build` kompilerar rent. **Chrome-tillägget var frånkopplat hela sprinten - fullständig interaktiv browserverifiering kunde INTE göras**, endast API/SSR/build-verifiering. Rekommenderas som uppföljning.

**Tester:** 8 nya (5 `brf-activity-metrics.service.integration.spec.ts` + 3 nya i `dashboard.integration.spec.ts`). Full svit grön.

**Datapåverkan:** 0 - helt read-only mot produktionsdata.

**Beslut: Nästa steg är fullständig browserverifiering (uppföljning) + ett eventuellt framtida "Visa endast aktiva"-filterbeslut.**

---

## SPRINT BRF-087B — Controlled Bolagsverket Activity Verification

**Status: COMPLETED (2026-09-03).** Kontrollerad, riktad Bolagsverket-aktivitetsverifiering av HELA `UNKNOWN_ACTIVITY`-populationen (live-beräknad, 1952 st efter BRF-087A - inte en hårdkodad BRF-085-siffra).

**Resultat:** Frusen target (JSON-fil, för stor för en TS-array) + stratifierat 50-pilotsurval (Göteborg/Mölndal/Partille representerade). Fas A (50) → Fas B (250) → Fas C (1652, chunkad) - **1952/1952 Bolagsverket-anrop lyckades, SAMTLIGA SUCCESS_ACTIVE.** 0 INACTIVE, 0 NOT_FOUND, 0 DATA_CONFLICT, 0 FETCH_ERROR. **Activity verification coverage: 9,3 % → 100,0 %** (samtliga tre kommuner var för sig 100,0 %). `BolagsverketOrganisation` 200→2152. 0 nya `Brf.status`-skrivningar (inga nya INACTIVE).

**Dataintegritet:** 0 `Brf`-skapanden/raderingar, 0 Candidate-promotion, 0 review-godkännande, 0 SCB/Brave/Search/SvenskBRF-anrop. Document/BoardMember/BrfContact/Agreement identiskt oförändrade. Historisk data för de 2 kända INACTIVE bevarad.

**Tester:** 0 nya (samtliga krav redan täckta av `bolagsverket-organisation-import.service.spec.ts`/`brf-activity-classification.spec.ts`, oförändrade, PLUS re-verifierat live mot 1952 riktiga anrop). Full svit grön (204/204, 2524/2524) både före och efter.

**Datapåverkan:** 1952 nya `BolagsverketOrganisation`-rader (canonical evidence). 0 andra kärntabeller påverkade utöver matchande Source/SourceReference-provenance.

**Beslut: GO BRF-088 (Active Population Dashboard & Inactive Review).** BRF-087C (exception cleanup) ej relevant - 0 exceptions.

---

## SPRINT BRF-087A — HIGH_CONFIDENCE Manual Review & Controlled Promotion

**Status: COMPLETED (2026-09-03).** Slutförde STANDARD_MANUAL-spåret: individuell granskning, explicit review-godkännande och kontrollerad promotion av de 32 HIGH_CONFIDENCE_MANUAL-kandidaterna från BRF-086.

**Resultat:** Full, live re-verifiering (32/32, ingen sampling) bekräftade 0 drift sedan BRF-086 - **32/32 APPROVE_FOR_PROMOTION**. Review-write (0 Brf-skrivningar), preflight-gate PASS, Fas A (5, DB-verifierad), idempotens (5/5 ALREADY_PROMOTED, 0 nya Brf), Fas B (27 i två batcher). **Samtliga 32 promoverade: `Brf` 2120→2152.** De två explicit exkluderade kandidaterna (Betula i Kungsbacka: `SCB_OTHER_MUNICIPALITY`→`BLOCKED_MUNICIPALITY_MISMATCH`; Swedish Building Company: `SCB_NOT_PRESENT`→kvar `MANUAL_REVIEW`) korrekt oberörda.

**Dataintegritet:** 0 dubblett-org.nr, 64 nya append-only `BrfFieldEvidence`-rader (exakt 2/Brf), `sourceStatus` för samtliga 32 förblir `null` (BRF-086:s härdning intakt), 8 andra kontrollerade tabeller helt oförändrade i radantal.

**Tester:** 0 nya (samtliga 12 krav redan täckta av `candidate-promotion.integration.spec.ts`/`promotion-policy.spec.ts`, oförändrade denna sprint, PLUS re-verifierat live). Full svit grön efter skrivningarna.

**Datapåverkan:** 32 nya `Brf`. 0 andra tabeller påverkade utöver append-only evidens och kandidat-länkning.

**Beslut: GO BRF-087B (bredare Bolagsverket-aktivitetsverifiering av UNKNOWN_ACTIVITY-populationen).**

---

## SPRINT BRF-086 — Source Status Hardening + STANDARD_MANUAL SCB Verification

**Status: COMPLETED (2026-09-03).** Två spår, strikt ordnade: SPÅR A (härdning av BRF-085s upptäckta `sourceStatus`-fältdelningsrisk) MÅSTE vara PASS innan SPÅR B (riktad SCB-verifiering av de 34 STANDARD_MANUAL-kandidaterna) fick starta.

**SPÅR A-resultat:** fullständig inventering av samtliga skrivare/läsare av `sourceStatus` + en fullständig, empirisk genomgång av HELA populationen (exakt 4 distinkta icke-null-värden: "Är verksam"=SCB-ursprung 694 st, tre genuina Bolagsverket-avregistreringstexter 380 st). En historisk promotion-audit (STOPPREGEL-villkor) bevisade DEFINITIVT att 693/694 "Är verksam"-kandidater promoverades via den äldre, aktivitetsagnostiska `promote()`-vägen (BRF-021A) - INTE via Policy C, som hade blockerat dem korrekt. 0 historiska felpromotions. Minimal fix: `scb-origin-status-guard.ts` (smal, BRF-072B-mönstrad allowlist) + en rad i `deriveActivityStatus()` - känt SCB-ursprungsvärde mappas till `NOT_YET_CHECKED`, ALDRIG `INACTIVE`/`ACTIVE`. Verifierad nollpåverkan: BLOCKED-populationsreklassificering före/efter identisk (610=610).

**SPÅR B-resultat:** 34/34 STANDARD_MANUAL-kandidater riktat SCB-kontrollerade (exakt målpopulationen, 0 bulk-uppslag). **32/34 SCB_STATUS_POPULATION_EXCLUDED → uppgraderade till HIGH_CONFIDENCE_MANUAL** (SCB har en explicit, förklarad exkluderingsorsak - konsistent med BRF-080s etablerade fynd att en genuint aktiv Bolagsverket-BRF ofta legitimt inte uppfyller SCB:s striktare medlemskapskriterier). **1/34 (Brf Betula i Kungsbacka) korrekt BLOCKED_MUNICIPALITY_MISMATCH** - SCB:s auktoritativa kommun avviker från den interna geografiska bekräftelsen, en genuin, värdefull catch. 1/34 SCB_NOT_PRESENT, förblir MANUAL_REVIEW/STANDARD_MANUAL. Promotion dry-run (0 writes): samtliga 32 korrekt BLOCKED/NOT_APPROVED_FOR_PROMOTION (lager 2-godkännande saknas fortfarande, som avsett - se BRF-082s trelagersprincip). **0 promotions, 0 review-godkännanden utförda.**

**Tester:** 8 nya (6 `scb-origin-status-guard.spec.ts` + 2 regressionstester i `promotion-policy-signals.spec.ts`).

**Datapåverkan:** exakt 34 nya `ScbPopulationDiscrepancyCheck`-rader (verifierat via DB-snapshot). 0 `BrfCandidate`/`Brf`-skrivningar. `Brf`-totalt oförändrat (2120).

**Beslut: GO BRF-087A (STANDARD_MANUAL PROMOTION av de 32 SCB-bekräftade kandidaterna) + GO BRF-087B (bredare, kontrollerad Bolagsverket-aktivitetsverifiering av 1920 UNKNOWN_ACTIVITY-populationen).**

---

## SPRINT BRF-085 — Active Population & STANDARD_MANUAL Policy Analysis

**Status: COMPLETED (2026-09-03).** Analys + policy (ingen bred implementation) för två frågor: aktivitetsklassificering av HELA Brf-populationen, och vad som skiljer de 34 STANDARD_MANUAL-kandidaterna från redan promoverad HIGH_CONFIDENCE_MANUAL.

**AVGÖRANDE FYND:** `BrfCandidate.sourceStatus` skrivs av två oberoende processer (Bolagsverket-aktivitetsverifiering OCH SCB-katalogupptäckt) med MOTSATT konvention - SCB:s "Är verksam" (positiv) kan misstas för en Bolagsverket-avregistreringstext. Ett första klassificeringsförsök gav därför felaktigt 32,7 % INACTIVE; korrigerad, konservativ klassificerare (endast `BolagsverketOrganisation`-snapshot som källa) ger **VERIFIED_ACTIVE 198, VERIFIED_INACTIVE 2, UNKNOWN 1920 (9,4 % verification coverage)**. Ingen felaktig promotion skedde historiskt (buggen verkar i den SÄKRA riktningen - falskt blockerad, aldrig falskt promoverad).

**SPÅR A-resultat:** ny kanonisk `classifyBrfActivity()`. De 2 kända INACTIVE fick `Brf.status` skrivet (dry-run verifierad, dubbelt korsverifierad evidens). Dashboard-implementation MEDVETET uppskjuten - täckningen för låg.

**SPÅR B-resultat:** 34/34 STANDARD_MANUAL fullständigt inspekterade - **enhetligt TIER S1 (ett gemensamt gap: SCB ej kontrollerad), 0 kvalitetsproblem i övrigt.** Policysimulering: RELAXED skulle ge 34/34 promotionsbara men rekommenderas INTE (svagare evidens än redan promoverad population). **Rekommendation: GO TARGETED VERIFICATION** (34 riktade SCB-uppslag i en framtida sprint), inte policyuppmjukning.

**Tester:** 16 nya. **203/203 test suites, 2517/2517 gröna.**

**Datapåverkan:** 2 `Brf`-rader fick `status` skrivet. 0 promotions. 0 review-godkännanden. `Brf`-totalt oförändrat (2120).

**Beslut: GO ACTIVITY VERIFICATION (SPÅR A) + GO TARGETED VERIFICATION (SPÅR B).**

---

## SPRINT BRF-084B — Legacy Exceptions Resolution

**Status: COMPLETED (2026-09-03).** Slutförde reconciliation av EXCEL_IMPORT-populationen (199) efter BRF-084A - de sista 6 undantagen (4 NEEDS_REVIEW namnkonflikt + 2 INACTIVE) individuellt granskade och avgjorda.

**Resultat: 4/4 Riksbyggen-fall klassade LEGACY_NAME_STALE (0 identitetskonflikter) och uppdaterade** (21 fält totalt, verifierat 100 % korrekt). Ett riktat, 6-kandidaters Bolagsverket-uppslag (0 för de övriga 193). De 2 INACTIVE (Brf Spejaren: Konkurs; Brf Öster om Heden: ingen verksamhet 10 år) granskade och rapporterade, INTE ändrade/raderade.

**Legacy reconciliation: 199 = 193 + 4 + 2, exakt. UNCLASSIFIED_LEGACY = 0.**

**Statusmodell:** `Brf.status` (befintligt fält) är redan semantiskt korrekt för ACTIVE/INACTIVE - inget nytt fält skapat. Read-only populationssimulering visar Göteborg ACTIVE 1847→1845 (projicerad, inkl. de 2 kända INACTIVE), täckning mot SCB 117,3 %→117,2 % (projicerad). Ingen bred migration gjord.

**Tester:** 12 nya. **201/201 test suites, 2506/2506 gröna.**

**Datapåverkan:** 4 `Brf`-rader uppdaterade (namn+grunduppgifter). 0 skapade/raderade. 21 nya append-only evidensrader.

**Beslut: GO BRF-085 ACTIVE POPULATION & STANDARD_MANUAL POLICY ANALYSIS.**

---

## SPRINT BRF-084A — Legacy BRF Official Data Refresh

**Status: COMPLETED (2026-09-03).** Uppdaterade de 199 ursprungligen Excel-importerade BRF:erna (identifierade via provenance: `Source.type='EXCEL_IMPORT'`, ingen createdAt-approximation) med aktuell officiell Bolagsverket-data.

**Resultat: 193/193 uppdaterade (0 fel), 4 NEEDS_REVIEW (namnkonflikt), 2 INACTIVE (rapporterade separat, ej ändrade).** Dominant mönster: namnformalisering ("Brf X"→"Bostadsrättsföreningen X") och postort-versalisering - verifierat konsistent med redan Bolagsverket-sourcad data i systemet. Pilot (10, verifierat 100 % korrekt) körd före full apply, som instruerat.

**Reconciliation: `Brf`-totalt exakt oförändrat (2120→2120)**, 0 dubbletter, legacy-population fortsatt 199 (historisk proveniens rörd 0 gånger), 890 nya `BrfFieldEvidence`-rader (append-only).

**Genuin bugg hittad och fixad (strukturell, inte en engångsfix):** ett test-import av CLI:ts exporterade funktioner triggade av misstag en riktig körning (199 Bolagsverket-anrop) via modul-laddning - löst genom att flytta ren logik till en egen fil utan körbart entrypoint.

**Tester:** 17 nya. **200/200 test suites, 2494/2494 gröna.**

**Datapåverkan:** 193 `Brf`-rader fick uppdaterade grunduppgifter (namn/adress/postnummer/ort/c-o/juridisk form). 0 skapade/raderade. `organisationNumber` aldrig rört.

**Nästa steg:** Mänsklig granskning av 4 NEEDS_REVIEW + policybeslut om 2 INACTIVE; sedan BRF-085 (STANDARD_MANUAL-analys).

---

## SPRINT BRF-084 — Candidate Status & Blocker Reconciliation

**Status: COMPLETED (2026-09-03).** Rättade den semantiska klassificeringsbuggen (upptäckt i BRF-083) som lämnade 28 redan avgjorda `NOT_BRF`-kandidater felaktigt synliga under `SOURCE_CONFIRMATION_REQUIRED`. Root cause: `sourceConfirmationRequired`-härledningen (`!== 'VERIFIED_BRF'`) fångade felaktigt även `NOT_BRF` (ett redan definitivt, negativt avgjort resultat). Fix: ny explicit, tidigt prioriterad `verifiedNotBrf`-signal + ny dedikerad `NOT_BRF`-blockerad orsak.

**Resultat: `SOURCE_CONFIRMATION_REQUIRED` 28→1** (endast en läckt testfixture kvar, flaggad men ej raderad). **`NOT_BRF` (ny bucket) = 27.** `BLOCKED` totalt oförändrat 610, exakt reconcilerat per orsak. 0 datamigration (blockedReason är alltid derived, aldrig persisterad).

**Genuin, oberoende bugg upptäckt (EJ fixad, utanför scope):** `scb-combined-discovery.integration.spec.ts`s "N: dubbelklick"-test läcker en testkandidat vid varje körning av hela testsviten (reproducerad två gånger, senast i en helt ren 199/199-körning). Flaggad för en framtida, liten separat uppgift.

**Ny semantik:** `TERMINAL_BLOCKED_REASONS`/`ACTIONABLE_BLOCKED_REASONS` (helt härledd, inget nytt DB-fält). Frontend: människoläsbara `BLOCKED_REASON_LABELS` på `/promotion-review`.

**Tester:** 14 nya. **199/199 test suites, 2477/2477 gröna.**

**Datapåverkan:** 0 `Brf`-skapanden, 0 promotions. `Brf`-antal oförändrat (2120). 0 andra tabeller rörda.

**Beslut: GO STANDARD_MANUAL POLICY ANALYSIS** (BRF-085) - klassificeringen är nu semantiskt korrekt, counts reconcilar exakt.

---

## SPRINT BRF-083 — Controlled Scale-Up & Source Confirmation Verification

**Status: COMPLETED (2026-09-03).** Två parallella spår. SPÅR A: skalade upp BRF-082s verifierade promotion-kedja från 20 till HELA den återstående `HIGH_CONFIDENCE_MANUAL`-populationen. SPÅR B: identitetsverifierade samtliga 53 `SOURCE_CONFIRMATION_REQUIRED`-kandidater mot Bolagsverket (verifiering ENDAST, ingen promotion i det spåret).

**SPÅR A-resultat: 255/255 promoverade, 0 fel, 0 dubbletter.** `Brf`: 1865→**2120** (Göteborg 1592→**1847**). Täckning mot SCB-referens: 101,1 %→**117,3 %** (medvetet accepterad divergens, Policy C). `HIGH_CONFIDENCE_MANUAL`-populationen är nu tömd (0 kvar). En self-caught processbugg (`--batch=N`-offset kompounderade mot en live-omhärledd, krympande lista - INGEN datakorruption, bara fel processräkning) upptäcktes och korrigerades under körningen; verifierat vattentätt efteråt (255/255 länkade, 0 dubbletter).

**SPÅR B-resultat: 26/26 externt verifierade (10 sample + 16 full), 25 IDENTITY_CONFIRMED, 1 ny NOT_BRF, 0 konflikter, 0 fel.** Root cause-fynd: 27 av 53 (51 %) var redan avgjorda (`NOT_BRF` sedan tidigare) - endast 26 behövde genuint ny verifiering. `SOURCE_CONFIRMATION_REQUIRED`: 53→**28** (samtliga nu enhetligt `NOT_BRF`). 0 promotion i detta spår, som avsett.

**Tester:** 9 nya. **199/199 test suites, 2463/2463 gröna.**

**Datapåverkan:** 255 nya `Brf` (Göteborg, avsett resultat). 26 `BrfCandidate` uppdaterade (Bolagsverket-identitet/aktivitet). 26 nya Source/SourceReference-par. 0 andra tabeller rörda.

**Beslut: GO DATA QUALITY CLEANUP** (rekommenderad BRF-084) - räta ut `NOT_BRF`-etiketteringen i `SOURCE_CONFIRMATION_REQUIRED`-bucketen (28 kandidater, redan avgjorda, missvisande bucket-namn). En bredare promotion-sprint kräver antingen ett nytt policybeslut om `STANDARD_MANUAL` (34 kandidater) eller en ny discovery-omgång.

---

## SPRINT BRF-082 — Controlled Manual Promotion Pilot

**Status: COMPLETED (2026-09-03).** Byggde den faktiska Candidate→Brf promotion-skrivvägen (`CandidatePromotionService`, separat från review) och körde den SKARPT på 20 pilotkandidater i två gaterade faser.

**Resultat: 20/20 promoverade, 0 fel, 0 dubbletter.** Fas A (5) verifierad 100 % korrekt (identitet, kommun, proveniens, idempotens) innan Fas B (15) kördes. `Brf`: 1845→1865 (Göteborg 1572→1592). Täckning mot SCB-referens: 99,9 %→**101,1 %** (första riktiga överskridande, väntat enligt Policy C).

**Bugg hittad och fixad:** ett konkurrensrace (P2002) vid samtidiga promotion-anrop propagerade som ett rått fel - fixat till att graciöst ge `ALREADY_REGISTERED`. Verifierat med tre riktiga samtidiga anrop (exakt 1 `Brf` skapad).

**DEL 31 löst:** `SOURCE_CONFIRMATION_REQUIRED` var en tidigare ouppnåelig bucket (fel prioritetsordning) - fixat utan externa anrop eller datamodelländring. Nu synlig: 53 kandidater.

**Ny UI:** `/promotion-review` fick en separat "Promotera"-knapp (endast synlig efter godkännande, aldrig kombinerad med "Godkänn").

**Tester:** 19 nya. **198/198 test suites, 2454/2454 gröna.**

**Datapåverkan:** 20 nya `Brf` (avsett resultat). 0 candidate-raderingar. 0 andra tabeller rörda.

**Beslut: GO CONTROLLED SCALE-UP** (BRF-083) - piloten var 100 % korrekt på alla kontrollerade dimensioner.

---

## SPRINT BRF-081 — Hybrid Promotion Policy Implementation & Review Queue

**Status: COMPLETED (2026-09-03).** Implementerade Policy C (Hybrid) från BRF-080s slutsats: en kanonisk, delad promotion-policy (`AUTO_READY`/`MANUAL_REVIEW`/`BLOCKED`) + en riktig granskningskö, backend och frontend.

**Live resultat (919 olösta kandidater nationellt):** AUTO_READY=0, MANUAL_REVIEW=309 (275 HIGH_CONFIDENCE_MANUAL), BLOCKED=610. Mölndal 26/26 och Partille 24/24 bekräftat BLOCKED. 13 konkreta SCB_OTHER_MUNICIPALITY-fall (Partille↔Göteborg, Göteborg↔Kungälv/Åre).

**Nytt:** `/promotion-review` (ny sida, verifierad live i webbläsaren), `GET/POST /promotion-review/*` (backend), ny `PromotionReviewDecision`-migration (additiv, separat granskningslager - se CLAUDE.md DEL 14). Dashboard-terminologi uppdaterad ("Täckning mot SCB-referens") på tre sidor.

**Tester:** 45 nya. **197/197 test suites, 2435/2435 gröna.** Frontend build + live browserverifiering OK.

**Datapåverkan:** 0 `Brf`-skapanden, 0 promotions. Endast additiv migration + granskningsmetadata (en testverifiering gjord och explicit återställd).

**Beslut: GO CONTROLLED MANUAL PROMOTION PILOT** (BRF-082) - 20 konservativa pilotkandidater redan identifierade.

---

## SPRINT BRF-080 — External SCB Population Validation for Göteborg

**Status: COMPLETED (2026-09-03).** Första sprinten i denna serie med TILLÅTNA riktiga SCB-anrop (org.nr-nivå, via den redan produktionsverifierade `checkOrganisation()`, BRF-023C2) - avgjorde slutgiltigt BRF-079s öppna fråga.

**HUVUDRESULTAT: 0 av 281 (0,0 %) internt fullt verifierade SAFE_ACTIVE_NEW_BRF-kandidater finns i SCB:s Göteborg-population.** Orsaken (97,9 %): SCB:s eget `Företagsstatus`/`Registreringsstatus`-filter (Skatteverkets aktiva-registrering) är en STRIKTARE, ANNAN aktivitetsdefinition än Bolagsverkets "ej avregistrerad". Ytterligare 1,8 % bekräftat SCB_OTHER_MUNICIPALITY (konkreta exempel: Kungälv, Åre). **Explanation rate: 100 % (281/281)** - divergensen är nu FULLT förklarad, inte bara kartlagd.

**Slutsats:** portalens och SCB:s populationer mäter genuint OLIKA saker - ingen kodbugg, ingen datakvalitetsbrist.

**Beslut: GO POLICY IMPLEMENTATION** (BRF-081) - rekommenderar Policy C (Hybrid): SCB-bekräftade kandidater auto-ready, övriga Bolagsverket-aktiva kräver manuell granskning.

**Tester:** 27 nya. **194/194 test suites, 2390/2390 gröna.**

**Datapåverkan:** 0 `Brf`/`BrfCandidate`-writes (0 promotions). 281 nya `ScbPopulationDiscrepancyCheck`+provenance-rader (motiverad, befintlig cache-modell). Alla övriga tabeller oförändrade.

---

## SPRINT BRF-079 — Göteborg Population Divergence Analysis

**Status: COMPLETED (2026-09-03).** HELT READ-ONLY analys av varför BRF-078:s 313 (live 314) verifierade Göteborg-kandidater fortfarande gav 119,8 % hypotetisk täckning. Ny modul `population-divergence-analysis.ts` (namn-/adressdublettdetektion, divergensbuckets, safe-subset-gate).

**Resultat - samtliga fyra huvudhypoteser AVFÄRDADE av egen, lagrad data:** 0 dolda dubbletter/successorer mot befintliga Göteborg-Brf (namn+adress), 0 fel organisationsform (314/314 bekräftat "Bostadsrättsförening"), 0 nyligen registrerade (äldsta 1920, nyaste 2013), 0 kommunkonflikt (Bolagsverket bekräftar Göteborg för samtliga). **89,5 % (281/314) klarar VARJE intern kontroll** - och den MEST konservativa "safe"-simuleringen ger fortfarande **117,7 %** täckning.

**Slutsats: divergensen kan INTE förklaras av något i vår egen lagrade data.** Antingen mäter SCB och Bolagsverket-baserad portal-registrering genuint olika populationer, eller krävs en ny, extern SCB-kontroll (ej tillåten denna sprint) för att avgöra saken.

**Beslut: GO EXTERNAL VALIDATION** - inte GO CONTROLLED PROMOTION. Ett metodfel i den egna analysen (Mölndal/Partille-bekräftelsen använde först en löslig filtrering) upptäcktes och fixades under sprinten.

**Tester:** 33 nya. **193/193 test suites, 2370/2370 gröna.**

**Datapåverkan:** INGEN (100 % read-only). 0 promotions.

---

## SPRINT BRF-078 — Active Status Verification & Promotion Policy

**Status: COMPLETED (2026-09-02).** Verifierade AKTIV/INAKTIV-status för samtliga 691 av BRF-077:s geografiskt verifierade Tier A-kandidater mot Bolagsverkets PRODUKTIONS-API (691 riktiga anrop, uttryckligen godkänt). Ny modul `activity-classification.ts` - härleder ACTIVE/INACTIVE ENDAST från Bolagsverkets negativa avregistreringssignal (ingen positiv "aktiv"-signal finns, redan känt sedan BRF-004D-B).

**Resultat: ACTIVE 313 (45,3 %), INACTIVE 377 (54,6 %), 0 UNCERTAIN, 0 IDENTITY_CONFLICT, 1 FETCH_ERROR.** Inaktiva: mestadels "Ingen verksamhet de senaste tio åren" (341), Konkurs (25), Likvidation (11). **Samtliga 7 Mölndal-kandidater var INACTIVE** - den frågan är nu helt löst (0 bör promotas).

**Göteborg-simulering (endast ACTIVE, READ-ONLY):** täckning sjönk från 143,3 % till **119,8 %** - en stor förbättring, men en ~20-procentenheters divergens kvarstår OFÖRKLARAD.

**Beslut: GO POPULATION ANALYSIS för Göteborg** - inte GO BULK-PROMOTION än. Aktivitetsmodellen fungerar utmärkt (100 % identitetsprecision, 0 % väsentlig felfrekvens), men den kvarstående divergensen kräver förståelse innan 313 kandidater bulk-promotas.

**Databas:** Inga schemaändringar (motiverat beslut - återanvänder `sourceStatus`/`verifiedAt`/`verificationOutcome`, samtliga redan befintliga).

**Tester:** 17 nya. **192/192 test suites, 2337/2337 gröna.**

**Datapåverkan:** 790 unika `BrfCandidate`-rader fick uppdaterad statusinformation. **0 promotions, 0 nya Brf.**

---

## SPRINT BRF-077 — Stored Geographic Verification & Promotion Readiness

**Status: COMPLETED (2026-09-02).** Geografiskt verifierade BRF-076:s 844 Tier B/GEOGRAPHY-kandidater mot REDAN LAGRAD Bolagsverket-postort (0 nya externa anrop) - ny, konservativ modul `geographic-verification.ts` som återanvänder `classifyScope()` (officiella Municipality-registret, ingen fuzzy-matchning).

**Resultat: 691 VERIFIED_TARGET_MUNICIPALITY, 103 CONFLICT, 50 INSUFFICIENT.** Ett 30-radigt manuellt stickprov (0 WRONG) godkände en skarp skrivning - **TIER A gick från 0 till 691.**

**Sprintens avgörande fynd (DEL 29 SOURCE_POPULATION_DIVERGENCE):** en READ-ONLY simulering visar att promotion av samtliga 691 nya Tier A skulle ge Göteborg **143,3 % täckning** (2256 mot SCB:s 1574) - INTE ett fel i verifieringen (stickprovet var korrekt), utan ett bevis på att SvenskBRF:s katalog innehåller betydligt fler poster än SCB:s aktiva population, sannolikt historiska/inaktiva föreningar. **0 av 919 kandidater har någon lagrad aktiv/inaktiv-signal.**

**Beslut: GO POLICY CLEANUP, INTE GO BULK-PROMOTION.** "Aktiv BRF" måste bli ett verifierat krav (troligen via en ny, riktad Bolagsverket-kontroll) INNAN någon promotion övervägs.

**Testfixturläcka (DEL 1):** rotorsaken (redan befintlig, korrekt append-only-provenancekod exercisad upprepade gånger av 50+ pre-existing testfiler utan cleanup, 18 660 av 36 512 `Source`-rader) fastställdes definitivt men lämnades MEDVETET ofixad denna sprint - oproportionerlig omfattning, tydligt isolerad och dokumenterad istället.

**API/UI:** Inga nya endpoints/sidor. Ny `BrfCandidateService.applyStoredGeographicVerification()` - fältets FÖRSTA generella skrivväg (tidigare endast ad-hoc). Två CLI-lägen (preflight/--apply).

**Tester:** 16 nya. **190/190 test suites, 2320/2320 gröna** (upp från 188/188, 2304/2304).

**Datapåverkan:** 844 `BrfCandidate`-rader fick geografisk verifieringsstatus. **0 promotions, 0 nya Brf.** Samtliga övriga tabeller oförändrade.

---

## SPRINT BRF-076 — Unresolved Candidate Audit & Promotion Potential

**Status: COMPLETED (2026-09-02).** Helt READ-ONLY audit av BRF-075:s 919 unika, olösta `BrfCandidate`. Ny, testad klassificeringsmodul (`unresolved-candidate-tier.ts`) återanvänder ORDAGRANT den redan befintliga `computeBulkApprovalEligibility()` (BRF-054/055/056) - Tier A = exakt "eligible: true", inga sänkta gates.

**Kärnresultat: TIER A = 0.** Ingen av de 919 kandidaterna är promotion-ready idag. **TIER B = 869 (94,6 %)** - stark identitet men blockerad av EN specifik, redan känd procedurell lucka: 844 saknar geografisk verifiering (98,5 % är SvenskBRF-only, aldrig SCB-observerade), 25 saknar en lyckad Bolagsverket-kontroll. **TIER D = 49** (27 Bolagsverket-bekräftat ej BRF, 20 namnkonflikter, 2 kommunkonflikter). Endast 4 av 290 kommuner representerade (Göteborg 868, Mölndal 26, Partille 24) - INGEN nationell grund, en kvarleva av redan bearbetade kommuner.

**Viktig, kostnadsfri möjlighet:** 893/919 (97,2 %) har REDAN lagrad Bolagsverket-adressevidens - den geografiska verifieringen som blockerar 844 Tier B-kandidater kan alltså göras HELT utan ny extern hämtning, via samma metodik som redan etablerades i BRF-055B/056.

**Beslut: GO VERIFICATION.** Varken GO BULK-PROMOTION (0 Tier A) eller GO SEARCH-DISCOVERY (det finns redan en stor, olöst population som bara behöver befintlig data tillämpas).

**API/UI:** Inga nya endpoints/sidor (analys prioriterat framför UI). Engångs-CLI: `unresolved-candidate-audit.pilot.cli.ts`.

**Tester:** 29 nya. **188/188 test suites, 2304/2304 gröna** (upp från 187/187, 2277/2277). En transient, orelaterad timing-flake (150ms-testtimeout) observerades en gång men var grön i övriga körningar - ingen regression.

**Datapåverkan:** Ingen BRF-/kandidat-/dokumentdata rörd (0 promotions, 0 externa anrop). En orelaterad `source_reference`-testfixturläcka (~498 rader, från upprepade `npm test`-körningar, INTE denna sprints kod) flaggad för framtida utredning.

---

## SPRINT BRF-075 — Population Metrics Hardening & Orphan Run Cleanup

**Status: COMPLETED (2026-09-02).** Rent hårdnings-/städuppdrag som stängde den tekniska skuld BRF-074 lämnade dokumenterad: 7 orphan `DiscoveryRun`-rader (nu FAILED + permanent orphan-recovery i `onModuleInit()`), `getGlobalCoverage()` döpt om till `getAnalyzedCoverage()` (bekräftad namngivningsfälla för andra gången), en ny kanonisk `computeNationalPopulationTotal()` som ersätter två dupliceradeuttryck, en ny kanonisk `BrfCandidateService.getCandidateMetrics()` (org.nr-baserad dedup, aldrig dubbelräknad), en korrigerad, aldrig capad coverage-formel (`registeredBrf/officialPopulation` ENDAST), och 400-validering för ett ogiltigt `municipalityCode` (tidigare tyst global fallback).

**Live-bekräftelse av den nya, ärliga coverage-formeln:** Mölndal visar nu korrekt `registeredBrf=179 / officialPopulation=156 = 114,7 %` (`missing=-23`) - en genuin, tidigare känd portal-före-SCB-avvikelse, nu synlig med en tydlig UI-varning istället för dold bakom ett `Math.min(100,...)`-tak.

**Orphan-cleanup:** samtliga 7 rader (process-krasch/dev-watch-omstart under `runDiscovery()`, 2-15 dagar gamla) reconcilerade FAILED via en riktig backend-omstart som triggade den nya, permanenta `onModuleInit()`-reap:en - 0 RUNNING kvar, 0 FK-beroenden bröts.

**API:** `GET .../coverage/global` → `.../coverage/analyzed` (namnbyte). `GET /dashboard/overview` returnerar nu 400 för ett ogiltigt `municipalityCode`.

**Tester:** 16 nya (candidate-dedup, canonical-total unit-tester, orphan-recovery, municipalityCode-validering). **187/187 test suites, 2277/2277 gröna** (upp från 185/185, 2261/2261). `tsc`/build gröna.

**Datapåverkan:** Bekräftat via before/after-räkning över samtliga centrala tabeller (`brf`, `brf_candidate`, `document`, m.fl.) - INGEN BRF-/dokument-/kandidatdata rörd. Enda skrivningen: 7 `DiscoveryRun`-rader (operativ pipeline-metadata) RUNNING→FAILED.

---

## SPRINT BRF-074 — Bygg om Dashboard/Översikt till en riktig systemöversikt

**Status: COMPLETED (2026-09-02).** Sprintuppdraget kallade sig själv "BRF-069", men det numret är redan använt (2026-09-01, "Website Review & Apply") - dokumenterat som BRF-074 istället, se DOKUMENTATION.md. `/dashboard` (skild från `/`, som BRF-072C redan uppdaterade och som lämnades oförändrad) byggdes om till en riktig operativ systemöversikt: KPI-rad, Sverige/målpopulation, årsredovisningar, dokument, TV/bredband (fynd + strukturerat), webbplatser, förvaltare/styrelse, pipeline/driftstatus, kommuner och datakvalitet - allt live.

**Tre riktiga buggar hittade och fixade under implementationen (live curl-verifiering):** (1) samma `getGlobalCoverage()` ANALYZED-only-undertäckning som BRF-072C redan en gång fixat i en annan konsument (2 732 → korrekt ~24 911 nationellt); (2) kommun-skopad `scbPopulation.registeredBrf` läste en stale analystidsögonblicksbild i direkt motsägelse mot samma svars live `kpi.registeredBrf` (Göteborg 159 vs 1572) - fixat till alltid-live; (3) `BrfCandidate`-rader raderas aldrig vid promotion (`linkedBrfId` sätts bara) - naiv kandidat+BRF-summering gav >100 % täckning (Göteborg 155 %) - fixat genom att aldrig subtrahera kandidater i `missing` och capa `knownCoveragePercent` vid 100 %.

**Ny fynd (ej fixat, ren visning):** 7 orphan `discoveryRun`-rader (äldre per-BRF-modell helt utan orphan-recovery) - nu synliga som en "Orphan-runs"-problemsiffra i pipeline-sektionen.

**API:** `GET /dashboard/overview` (befintlig) kraftigt utökad, ingen ny endpoint.

**Tester:** 11 nya. Full svit (korrekt körd via `npm test`, inte en flagglös `npx jest`): **185/185 test suites, 2261/2261 gröna.** `tsc`/build gröna (backend+frontend, 28 routes). Live browserverifiering: global (1845/24 911=7,4 %) och Göteborg-skopat (1572/1574=99,9 %) bekräftar bugfixarna, KPI-klick och kommunfilter fungerar, 0 konsolfel.

**Datapåverkan:** Ingen (read-only-sprint).

---

## SPRINT BRF-072C — Overview Dashboard: SCB Population vs BRF-Portalen Coverage

**Status: COMPLETED (2026-09-02).** Startsidan ("/") fick en ny toppsektion: nationell SCB-population (24 911, alla 290 kommuner) vs BRF-Portalens täckning (1845 BRF, 7,4 %), kommunjämförelser, topp-10-tabeller (störst enligt SCB / flest i portalen), progressbar och dokument-/webbplatstäckning.

**Kritisk upptäckt före implementation:** den befintliga `getGlobalCoverage()` filtrerar till ANALYZED-only kommuner och hade gett en kraftigt undervärderad nationell summa - undveks genom att i stället återanvända `MunicipalityDiscoverySummaryService.list()` (samma källa som `/brfs/discovery`), verifierat identiskt.

**API:** `GET /dashboard/summary` (befintlig) utökad med `scbNational`+`documentCoverage` - inga nya endpoints, 0 externa SCB-anrop vid sidladdning.

**Tester:** 8 nya + 1 fixat pre-existing, orelaterat flakigt test (`SearchProviderUsage`, delad ökande räknare). **185/185 test suites, 2250/2250 gröna.** `tsc`/build gröna. Visuellt verifierat identiskt mot `/brfs/discovery`.

**Datapåverkan:** Ingen (read-only-sprint).

---

## SPRINT BRF-073 — Targeted Search/Brave Annual Report Discovery (100-BRF pilot)

**Status: COMPLETED (2026-09-02).** Testade om BRF-072:s 20-BRF-resultat (15 % yield) höll vid skalning till 100 BRF. Deterministiskt, stratifierat sample (70 Göteborg/15 Mölndal/15 Partille) ur den "exhausted free sources"-populationen (1767 BRF). Tvåstegskörning (Stage A 20 → kvalitetsgrind → Stage B 80) via en separat, icke-watch produktionsbackend.

**Resultat: CURRENT_AR_BRF_YIELD = 4,0 % (4/100)** - LÄGRE än BRF-072:s 15 %. **13,15 kr total kostnad** (av 20 kr-tak), **3,29 kr per aktuellt dokument** - över "GO FOR SCALE"-tröskeln (≤2 kr). Samtliga 13 nya dokument manuellt verifierade mot faktiskt innehåll: **13/13 CORRECT, 0 WRONG.**

**Viktigaste fyndet:** 2 av 4 aktuella träffar (50 %) kom från mäklarsidor (Stadshem, Alvhem) - andra, oberoende bekräftelsen av BRF-072:s mäklarhypotes.

**Beslut: STOP/REDESIGN för bred Search/Brave-skalning** (under sprintens egna numeriska gränser). **GO WITH CHANGES rekommenderas** för en smalare, riktad mäklarsides-pilot istället.

**Bieffekt (orelaterad):** en samtidig, extern process skapade 14 nya Alvesta-BRF under körningen - strukturellt bevisat orelaterat till BRF-073 (0 överlapp med samplet, `EnrichmentJobService` kan inte skapa `Brf`-rader).

**Tester:** Ingen kod ändrad. 185/185 test suites, 2242/2242 gröna (oförändrat, inga regressioner).

---

## SPRINT BRF-072B — HSB Hosted Website Policy & Legacy Conflict Resolution

**Status: COMPLETED (2026-09-01).** Löste de kvarvarande LEGACY_CONFLICT-fallen från BRF-072A. Utgångspremissen ("16 LEGACY_CONFLICT") visade sig vid faktisk klassificering vara 12 genuina LEGACY_CONFLICT (samtliga hsb.se) + 4 orelaterade REAL_REVIEW - korrigerat, de 4 lämnade orörda.

**Policy:** En förenings-specifik sida på en delad plattformsdomän (hsb.se) KAN vara en legitim `Brf.website` om stark, individuell BRF-identitet kan verifieras (namn+adress lägsta krav) - "samma host" innebär aldrig automatiskt "samma roll". Realiserad som en smal, manuellt kuraterad, dubbelnyckel-verifierad (URL+org.nr) allowlist (`verified-hosted-websites.ts`) - `isKnownDirectoryHost()`/`classifyCandidate()` HELT oförändrade, ingen blanket-godkännande av hsb.se.

**Resultat av manuell granskning (12 fall):** 10 nåbara, dedikerade förenings-sidor (2 med org.nr på sidan, 2 med dokumentlänkar) → OFFICIAL_HOSTED, reconcilerade till SAME_AS_CURRENT. 2 gav HTTP 404 (matchar redan CRAWL_FAILED) → UNREACHABLE, MEDVETET kvar som LEGACY_CONFLICT för separat mänskligt beslut.

**Read-only inventering (DEL 11):** bostadsratterna.se (3 BRF)/hemsidan.com (1 BRF) finns som `Brf.website`-plattformar men är inte denylistade och orsakar inget problem idag. Riksbyggen/SBC: 0 exponering. Ingen bred ändring gjord.

**Resultat:** "Väntar på granskning" 16 → 6 (4 REAL_REVIEW + 2 UNREACHABLE, korrekt kvarstående). `Brf.website` OFÖRÄNDRAT för samtliga 1831 BRF:er.

**Tester:** 19 nya (8 enhet + 11 integration). Full svit: **185/185 test suites, 2242/2242 gröna**. `tsc`/build gröna. Visuell verifiering av alla 10 reconcilerade rader bekräftad.

**Kvarstående:** Keillers Damm/Tynnered väntar ett separat mänskligt beslut om ny URL.

---

## SPRINT BRF-072A — Website Review Queue Reconciliation & Cleanup

**Status: COMPLETED (2026-09-01).** `/website-review`s "Väntar på granskning" var inte en ren arbetskö - de 27 PENDING BRF_WEBSITE-kandidaterna bestod helt av 7 SAME_AS_CURRENT (URL redan = `Brf.website`) + 20 DIRECTORY (känd katalog-/aggregatordomän), inga genuina reviewärenden. Ingen `Brf.website`-ändring, ingen ny discovery, ingen Candidate→Brf-promotion i denna sprint.

**Fix:** Ny delad `classifyCandidate()` (8 kategorier: REAL_REVIEW/SAME_AS_CURRENT/DIRECTORY/ALREADY_APPLIED/ALREADY_REJECTED/LEGACY_CONFLICT/INVALID_URL/OTHER) används nu genomgående av kö-listning, räknare OCH den faktiska reconciliation-skrivningen - en enda sanning. Ny status `SAME_AS_CURRENT` (migration, en `ALTER TYPE`) för URL=redan-webbplats-fallet; DIRECTORY återanvänder befintlig REJECTED. Ny, försiktig URL-identitetsnormalisering (`website-url-identity.ts`) som ALDRIG konflaterar olika föreningars sidor på en delad plattformsdomän (HSB/Riksbyggen/SBC). LEGACY_CONFLICT (samma URL som `Brf.website` MEN på en känd katalogdomän) förblir MEDVETET i kön - kräver fortsatt mänskligt beslut, reconcileras aldrig automatiskt.

**Skarp reconciliation körd mot produktionsdata:** samtliga 7 namngivna SAME_AS_CURRENT-BRF:er och namngivna DIRECTORY-exempel (allabrf.se/bolagsfakta.se/northdata.com/.de/jensnylander.com/svenskfast.se/lundin.se) verifierade individuellt efteråt. `Brf.website` bekräftat OFÖRÄNDRAT för samtliga 1831 BRF:er, `appliedAt` fortsatt `null` för SAME_AS_CURRENT-raderna (ingen fabricerad historik). Framtida discovery klassificerar nu NYA kandidater direkt vid skapandet (utökat utöver ursprunglig sprintplan) så problemet inte återskapas.

**Genuin bugg hittad vid DEL 26:s browserverifiering:** "Väntar på granskning" visade räknaren "(16)" men 0 rader - `listQueue()`s DB-nivå-statusfilter missade rader vars literal status var APPROVED/CRAWLED (inte PENDING) men som klassificeringen korrekt räknade som REAL_REVIEW/LEGACY_CONFLICT. Fixad med ett nytt `pendingReviewOnly`-filter (klassificeringsbaserat, inte statusbaserat) - exakt samma urval som räknaren. Ett pre-existing test (`work-queue-executor.integration.spec.ts`) uppdaterat för det nya, korrekta beteendet.

**Tester:** 27 nya tester (2 rena enhetstestfiler + utökade integrationstester). Full svit: **184/184 test suites, 2231/2231 gröna** (upp från referens 2189/2189). `tsc`/frontend-build gröna. Visuell browserverifiering (Chrome) mot alla tre DEL 26-scenarier bekräftad korrekt.

**Kvarstående:** 16 LEGACY_CONFLICT-rader (HSB-BRF:er vars `Brf.website` redan pekar på hsb.se) kvarstår MEDVETET i kön - ett separat policybeslut krävs (utanför STOPPREGEL denna sprint).

---

## ÄNDRING (2026-09-01) — Numeriskt SCB BRF-antal för samtliga 290 kommuner

**Status: COMPLETED.** Kommunväljaren på `/brfs/discovery` visade tidigare "antal ej hämtat" för 280/290 kommuner (endast kommuner med en tidigare manuell SCB-förhandsgranskning hade data). Ny, explicit, mänskligt triggad global uppdatering (`POST /municipalities/discovery-summary/refresh-scb-counts`) återanvänder den befintliga count-only-mekanismen (`recordScbCountOnlySnapshot`) för samtliga kommuner - **samtliga 290 kommuner har nu ett numeriskt SCB BRF-antal**, verifierat mot databasen (Ale=62 matchar sprintuppdragets eget exempel exakt).

**Ny sökbar kommunväljare** (`MunicipalityCombobox`) ersätter native `<select>` - riktig textsökning (Å/Ä/Ö fungerar), format "Kommunnamn — X enligt SCB · Y i BRF-Portalen".

**Verklig incident under sprinten:** en live-körning fastnade på 283/290 (Malmö) i över 3 minuter trots klientens eget 15s-timeout - fixat med en ny orkestreringsnivå-timeout per kommun (30s, samma mönster som BRF-053/EnrichmentJobService). Efter en backend-omstart slutfördes resten på 6 sekunder - troligen en transient stale connection, men vakten kvarstår permanent.

**Tester:** 5 nya integrationstester, en genuin testisoleringsbugg och en race condition i låsningslogiken hittades och fixades under framtagningen. Full svit: 2194/2194 gröna (två körningar).

**Kvarstående:** webbläsartillägget kunde inte anslutas - den fullständiga visuella UI-kontrollen (sök/sortering) är INTE gjord automatiserat, kräver en människas verifiering.

---

## SPRINT BRF-072 — Document Source Gap Analysis & Next-source Strategy

**Status: COMPLETED / GO (2026-09-01).** Read-only/kontrollerad källjämförelse - INTE en enrichment-sprint. Fastställde med faktisk, färsk data vilken källa som ska prioriteras härnäst för att hitta aktuella (2022-2025) årsredovisningar.

**Global bild (1831 BRF):** endast 55 (3,0 %) har minst ett prioriterat år, **1776 (97,0 %) saknar samtliga 2022-2025.**

**Avgörande källfynd (färskt, live-testat denna sprint, 60-BRF stratifierat sample):**
- **SvenskBRF: 31/60 BRF gav fynd, 119 dokument, år 2009-2021 - NOLL aktuella.** Bekräftar via ny data (inte bara historik) att SvenskBRF är strukturellt uttömt för målet "aktuella dokument".
- **SBC: 1/60 träff, men 17 dokument inkl. 3 st VERY_HIGH 2025/2024/2023 - PUBLIC_METADATA_ONLY, faktisk nedladdning robots-blockerad** (`hemma.sbc.se` `Disallow: /*`, verifierat live).
- **HSB/Riksbyggen: 0/27 (sample) - ingen fungerande publik dokumentväg finns** (stubbar, inget website för de flesta).
- **Search/Brave (20 BRF, kostnadstak 10 kr, faktisk kostnad 2,85 kr): 3 nya AKTUELLA dokument, textverifierade (BRF-namn+org.nr bekräftat i extraherad text) - bästa per-BRF-yield denna sprint (15 %).** Ett av fynden kom från en MÄKLARSIDA (`api.stadshem.se`) - konkret bevis att mäklarkällor kan vara relevanta.
- Kvalitet: 6/6 funna aktuella dokument CORRECT, 0 WRONG.

**Rekommenderad källordning (härledd, ej förutbestämd):** befintliga referenser → official website → SBC universellt (metadata) → **Search/Brave targeted fallback som primär nästa investering** → riktad mäklaruppföljning → SvenskBRF nedprioriterad för detta mål → HSB/Riksbyggen-provider byggs inte utan ny åtkomststrategi.

**Tester:** Baseline 2189/2189, efter 2189/2189 (två körningar). BRF-071:s ordningskänsliga test reproducerades inte - ingen kodändring.

**Kvarstående:** 6 orphan-testrader (`Testkommun-Ocr`) identifierade, ej raderade - väntar användarbeslut. Mäklarfyndet behöver en egen, riktad uppföljning innan en permanent provider övervägs.

---

## SPRINT BRF-071 — Official Website Enrichment

**Status: COMPLETED / GO (2026-09-01).** Mätte det faktiska värdet av de 85 bekräftade `Brf.website`-adresserna genom att köra den befintliga `EnrichmentJobService`-pipelinen mot dem med Brave/betald sökning helt avstängd (`braveEligibleBrfIds: []`, `actualCostSek: 0` verifierat). Website-first, ingen ny discovery.

**Kohort:** 85 inventerade → A (HIGH NEED, LIVE + 0 prioriterade år 2022-2025) = 44, B (PARTIAL) = 24, C (CONTROL) = 3, D (UNREACHABLE) = 14. Primärt körmål = A, samtliga 44 bearbetade (20-BRF pilot inkl. Brf 2-rumsstandard, godkänd → 24 resterande) via en produktionsbyggd, icke-watch-backend (BRF-064-regeln).

**Resultat:** 27 nya `Document`(ANNUAL_REPORT) importerade (endast 5 av 44 webbplatser gav något - **website-yield ~11 %**), samtliga VERY_HIGH/HIGH identitetskonfidens, 0 WRONG i kvalitetsstickprovet. Brf 2-rumsstandard fick full 2022-2025-täckning i en enda körning. Utökat utöver `EXECUTED_STEPS` med redan befintlig, vitlistad `EXTRACT_BOARD`-batch (`work-queue`) på alla 44 BRF: **183 nya, historiska `BoardMember`-rader** (väntar apply, BRF-048/049 oförändrat). 82 nya TV/bredbandsfynd, 12 nya förvaltarfynd.

**Robots.txt/request-disciplin:** 112 hämtningar blockerade av robots.txt (respekterade, ingen bypass), 0 st HTTP 429, hsb.se:s `/contentassets/`-sökväg identifierad som en strukturell, permanent täckningsgräns (inte en kodbrist).

**Tester:** Baseline 2189/2189. En första efterkörning gav 2188/2189 (pre-existing, ordningskänslig `search-discovery-pipeline.service.integration.spec.ts`-assertion, samma anti-mönster som BRF-062A - INTE orsakad av denna sprint, filen isolerat = 44/44 grön). Andra fullkörning: **2189/2189 gröna.**

**Kvarstående:** kohort B (24)/C (3)/D (14) opåverkade, väntar separat sprintbeslut. 15 nya styrelsegranskningsposter + 12 förvaltarfynd väntar mänsklig granskning. `search-discovery-pipeline.service.integration.spec.ts`s ordningskänsliga assertion bör scopas i en framtida liten sprint.

---

## SPRINT BRF-069 — Website Review & Apply

**Status: COMPLETED / GO (2026-09-01).** Byggde det säkra sista steget mellan website discovery/candidate (BRF-068) och en mänsklig apply-handling: en riktig review-kö, en transaktionssäker, idempotent, konkurrenssäker apply-endpoint, en confidence-/directory-policy, och en ny UI-sida. Ingen ny discovery-/enrichment-sprint. Ingen riktig apply gjord mot någon verklig förening.

**Modell:** Återanvänder `ExternalSourceCandidate` helt - enda tillägget är `appliedAt`/`appliedById` (samma mönster som `BoardMember`/`BrfContact` sedan BRF-049). Ingen ny tabell, ingen ny status-enum-post.

**Ny tjänst `WebsiteReviewService`:** `listQueue()` (databas-endast), `getDetail()` (riktig omvärdering + on-demand hälsokontroll), `applyCandidate()` (atomisk claim-transaktion, directory/CONFLICT/existing-website-block), `rejectCandidate()`/`keepCurrent()`. Ny sida `/website-review`.

**Apply-säkerhet verifierad LIVE mot dev-databasen (riktig samtidighet, inte simulerad):** directory-block absolut (även historisk VERY_HIGH), CONFLICT alltid blockerad, existing-website kräver explicit `replace:true`, idempotent (andra anropet no-op), och ett riktigt `Promise.all()`-samtidighetstest gav exakt en APPLIED + en ALREADY_APPLIED - aldrig en dubbelskrivning.

**LIVE browserverifiering (obligatorisk för UI-ändringar) hittade SEX riktiga directory-false-positives** (northdata.de, jensnylander.com, lundin.se, brfinfo.se, slussen.biz, rating.se) - samtliga verifierade och fixade under sprinten. Ett sjunde fall (skistar.com för en fjällorts-BRF) lämnades medvetet till mänsklig granskning - inte en generisk katalog.

**DEL 24 (health-metadata): Alternativ A** - ingen persistens, en riktig, on-demand hälsokontroll körs endast i detaljvyn.

**Tester:** **2180/2180 gröna** (15 nya). `tsc --noEmit` grönt (backend + frontend). Frontend-produktionsbuild grön.

**Kvarstående:** ingen riktig apply gjord - review-kön väntar på mänskliga beslut (inkl. Brf 2-Rumsstandard och Timmerbyn 1/skistar.com). 0 kr Brave-budget använd denna sprint.

---

## SPRINT BRF-068 — Website verification & reconciliation

**Status: COMPLETED / GO_WITH_CHANGES (2026-09-01).** Höjde kvaliteten på BRF:ernas officiella webbplatsreferenser: global inventering, riktig hälsokontroll, utökat directory-skydd, en ny read-only re-scoring-tjänst, och Brf 2-Rumsstandard löst som regressionsfall (REVIEW, inte APPROVE - se motivering nedan). Ingen bred enrichment-run, ingen apply-skrivning.

**Global baseline (1831 BRF):** 74 (4 %) med `Brf.website`, 1757 (96 %) `null`. 143 `BRF_WEBSITE`-kandidater (72 APPROVED/32 PENDING/28 CRAWLED/11 CRAWL_FAILED).

**Riktig hälsokontroll (62 unika registrerade domäner, robots.txt respekterad):** 32 LIVE, 18 REDIRECTED, **12/62 (19 %) stale/döda** (3 HTTP_404, 5 DNS_ERROR, 3 TIMEOUT, 1 annat fel) - ingen automatisk borttagning.

**Directory-skydd utökat med verklig evidens:** `svenskfast.se` (mäklarsajt), `storage.googleapis.com`, `delivery.rocketcdn.me` (generiska CDN-noder) tillagda i denylistan; saknad regressionstest för redan denylistade `kreditrapporten.se`/`northdata.com` tillagd.

**Ny återanvändbar re-scoring-kapacitet:** `WebsiteCandidateRescoringService` (read-only omvärdering av en befintlig kandidat med dagens regler) + `deriveWebsiteSignalsFromDocumentCandidates()` (härleder en möjlig egen domän från befintliga dokumentkandidater, ingen ny betald sökning). Kört på riktigt mot ett 15-kandidat-sample: 8 REVIEW/6 REJECT/1 APPROVE, **precisionsstickprov 15/15 (100 %) CORRECT**.

**Brf 2-Rumsstandard (huvudregressionsfallet):** `brf2rumsstandard.se` härleddes korrekt från BRF:ens egna dokumentkandidater (ingen manuell hårdkodning). En riktig identitetskontroll mot startsidan + tre undersidor gav exakt namnträff men **inget organisationsnummer/adress i sidtexten** - LOW-konfidens, rekommendation **REVIEW** (webbplatsen publicerar helt enkelt inget org.nr i klartext - en äkta källbegränsning, inte en bugg). En hypotetisk, read-only end-to-end-simulering (`BrfWebsiteProvider.discover()` med webbplatsen satt ENDAST i minnet, aldrig i DB) bevisade att crawlen skulle hitta årsredovisning 2025 direkt om webbplatsen vore godkänd.

**Tester:** **2166/2166 gröna** (11 nya). Se DOKUMENTATION.md för fullständig rapport.

**Sidofynd (utanför eget scope, användargodkänt åtgärdat):** 13 kvarlämnade, syntetiska testrader (`"Bostadsrättsföreningen Bulk-test N"`) från en tidigare avbruten testkörning upptäcktes i den delade `Brf`-tabellen via DEL 0:s miljögrind (orsakade 1 testfel). Raderade efter godkännande; grundorsaken (testets `afterAll`-städning kraschade helt vid en enda `undefined`-post) fixad.

**Medvetet INTE gjort denna sprint:** health-metadata-modell (endast föreslagen), review-UI, apply-API/write-path, bred betald sökning för null-website-BRF:er utan budgetbeslut.

---

## SPRINT BRF-067 — PDF-detektion via Content-Type för CMS-nedladdningslänkar

**Status: COMPLETED / GO (2026-08-31/09-01).** Direkt uppföljning av BRF-066:s fynd: `BrfWebsiteProvider` missade PDF-länkar utan `.pdf` i URL:en (verkligt fall: HSB Brf Lustgårdens `/download/4501?tmstv=...`, svarar `Content-Type: application/pdf`).

**Fix:** samma sidhämtning accepterar nu även `application/pdf`/`application/octet-stream` (utöver `text/html`), grenar på observerad Content-Type (HTML/bekräftad PDF/oktett-stream med Content-Disposition- eller magic-bytes-bevis/ignorerad), och bygger ALLA PDF-kandidater (nya och gamla `.pdf`-URL-vägen) via samma delade `buildPdfCandidate()` - ingen svagare kvalitetsväg för CMS-fynd. Inga extra nätverksanrop. Ingen HEAD infördes (medvetet beslut, se DOKUMENTATION.md). robots.txt kräver ingen kodändring - kontrolleras redan ovillkorligt före varje fetch.

**Verklig regression hittad OCH fixad under egen livekontroll (utanför ursprungsuppdraget):** Lustgårdens riktiga dokument är 5,5 MB - större än sidhämtningens 5 MB-gräns - vilket gav ett nytt `TOO_LARGE`-fel (samma symptom, ny orsak). Fixad via en ny, opt-in `SafeHttpClient`-parameter `nonTextBodyPeekBytes`: ett icke-text/*-svar avbryts efter 64 bytes istället för att buffras helt - påverkar ENDAST discoveryns sidfölje, inte den riktiga PDF-importen (`PdfIdentityInspector`, oförändrad). En tredje, mindre provenance-notisbugg hittades och fixades under testskrivandet, innan produktion.

**Live-verifiering (robots.txt respekterad):** riktiga headers för Lustgården bekräftade via en enskild `curl`-kontroll (Content-Type/Content-Disposition/magic bytes matchar exakt). En andra, fullständig `discover()`-körning blockerades av sajtens egen `HTTP 429`-gräns efter upprepade testanrop - INTE ett kodfel, medvetet inte omkört ännu. Täckdiket 4: registrerad webbplats svarar 404 (stale, se nedan). Ankaret/Otterhällan: oförändrat 25 kandidater vardera (opåverkade, redan `.pdf`-URL:er).

**Tester:** **2155/2155 gröna** (2146 baseline + 9 nya). `tsc --noEmit` grönt. Se DOKUMENTATION.md för fullständig rapport.

**Kvarstående, kända områden (INTE brister i denna sprints egen kod):**
- **Brf 2-Rumsstandard**: `brf2rumsstandard.se` är ännu inte applicerad som `Brf.website`. 2025-kandidaten (`cmt8jk0tb0040ccohxh3uuaed`) är PENDING och har aldrig gått genom website-crawlerns normala scoring/identitetsväg (hittad via SEARCH-fallback, inte crawl).
- **Website health**: registrerade `Brf.website`-värden kan vara stale/döda utan att detta upptäcks automatiskt (exempel: Täckdiket 4 → HTTP 404).
- **Lustgården**: kodvägen är verifierad korrekt (syntetiskt test + riktiga headers), men en slutlig, fullständig live-`discover()`-bekräftelse kunde inte köras klart p.g.a. extern `HTTP 429`. Inte klassat som kodfel.

---

## SPRINT BRF-066 — Obligatorisk discovery på BRF:ens officiella webbplats (årsmedveten annual-report gate)

**Status: COMPLETED / GO_WITH_CHANGES (2026-08-31).** Utlöst av ett verkligt fynd: Brf 2-Rumsstandard hade endast en årsredovisning från 2015 registrerad trots en betydligt nyare (2023) på föreningens egen, riktiga webbplats.

**Rotorsak och fix:** `EnrichmentJobService.filterBrfsNeedingAnnualReport()` var årtalsblind (kontrollerade bara "finns någon ANNUAL_REPORT-rad alls"), vilket kunde utesluta en BRF ur `discoveryBrfIds` INNAN webbplatsdiscovery (steg 2) ens kördes. Fixad genom delegering till en ny, batchad `SearchDiscoveryPipelineService.computeBrfIdsStillNeedingAnnualReport()` som återanvänder den redan existerande, prioritetsårs-medvetna täckningsmatrisen. En andra, separat bugg (en känd katalogsajt, `hittabrf.se`, kunde återanvändas som "befintlig webbplatskandidat" istället för att trigga en ny sökning) hittades och fixades samtidigt (`isKnownDirectoryHost`-filter). En separat, avgränsad fix av `EnrichmentJobService`s stopp-/statuslogik (`shouldStopProcessing()`) gjordes också i sprinten.

**Verklig kontrollpopulation (Brf 2-Rumsstandard + 10 BRF):** bekräftade att crawlen nu korrekt når `brf2rumsstandard.se` (inte längre `hittabrf.se`). Ett rent, helautomatiskt lyckat fall: **Brf Täckdiket 4 (2020 → 2025 årsredovisning, VERY_HIGH, automatiskt importerad).** För Brf 2-Rumsstandard SJÄLV är discovery-blockeringen bevisat fixad, men den bokstavliga regressionstest-gränsen uppfylldes inte fullt ut - en separat, medvetet konservativ identitetsgranskningsgrind (LOW-konfidens PENDING, aldrig auto-promoverad) står kvar i vägen, vilket motiverar GO_WITH_CHANGES istället för ett rent GO.

**Tester:** **2146/2146 gröna** (17 nya). Se DOKUMENTATION.md för fullständig rapport.

**Sidoeffekt:** verifieringen mot riktiga BRF-webbplatser avslöjade `BrfWebsiteProvider`s CMS-PDF-utan-`.pdf`-lucka (t.ex. HSB Brf Lustgården) - direkt underlag för BRF-067 (ovan).

---

## SPRINT BRF-064 — Dokumentdedup + selektiv Brave + 300-BRF enrichment

**Status: PÅGÅENDE/PAUSAD (2026-08-30). Sprintens huvudmål (en kontrollerad 300-BRF-körning) är ÄNNU INTE genomfört.** Tre körningsförsök kraschade i följd under `TEXT_EXTRACTION` efter ~60-61 min tung OCR-belastning - en omfattande felsökning har rotorsakat mönstret till `nest start --watch` (INTE applikationskoden, INTE ett klockslagsbundet schema), och tre verkliga buggar har hittats och fixats på vägen. Se DOKUMENTATION.md (BRF-064 DEL 1) för den fullständiga bevisredovisningen.

**Krasch-rotorsak:** en kontrollerad A/B-jämförelse av samma OCR-arbetslast visade att `nest start --watch` kraschar reproducerbart vid ~60-61 min, medan exakt samma arbetslast körd icke-watch (`node dist/src/main.js`) överlevde **79+ minuter utan krasch**. Ingen progressiv resursläcka (RSS/handles/GDI/trådar) uppmätt. Ny permanent regel i CLAUDE.md: långa batch-körningar ska köras icke-watch.

**Tre verkliga buggar hittade och fixade:**
1. **JBIG2/pdf.js WASM-avkodningsfel** - `getDocument()` saknade `wasmUrl`, gav en trasig intern modulsökväg (`nulljbig2_nowasm_fallback.js`). Fixad, live-verifierad mot 3 tidigare trasiga dokument (0→samtliga sidor med text). Genuin datakvalitetsbugg, inte bara loggbrus. Ett scope-check av redan importerade dokument hittade 26 med säkerhet drabbade - 25 omprocesserade lokalt (24 återställda, 1 kvarstår `OCR_REQUIRED` av okänd separat orsak).
2. **Saknad SOURCE_FILE_MISSING-kontroll** - ett OCR-försök mot ett dokument vars originalfil saknas i lagringen (3 av 423 dokument, redan känt sedan BRF-021B2) gav tidigare ett odifferentierat 500-fel. Ger nu ett kontrollerat 422 `SOURCE_FILE_MISSING`-fel, dokumentets status flimrar aldrig.
3. **Saknad orphan recovery för OCR** - `OcrService` fick (som andra run-modeller sedan BRF-052/053) en `onModuleInit()` som återställer `OCR_RUNNING`-dokument avbrutna av en processomstart.

**Brave HTTP 402 upptäckt och korrigering av BRF-063:** Brave Search API svarade under stora delar av felsökningsperioden med HTTP 402 (Payment Required) - ett konto-/betalningsproblem, INTE låg sökrelevans. **BRF-063:s slutsats "Brave ger 0 % kvalitetsjusterad hit rate" är korrigerad** (se DOKUMENTATION.md) - siffran kan inte längre tolkas som ett mått på Brave-kvalitet. En run-scoped `BraveCircuitBreaker` är implementerad och inkopplad (öppnar efter 3 på varandra följande HTTP 402, förhindrar hundratals meningslösa upprepade anrop inom samma körning) - 6 nya enhetstester + 2 nya pipeline-integrationstester, inga riktiga HTTP-anrop i testerna.

**Tester:** Full backend-testsvit grön två gånger i följd (inkl. samtliga nya tester ovan). `tsc --noEmit` grönt (fångade en tidigare dold typfel i `tv-broadband-extraction.service.ts` som klarat ts-jest men inte en riktig kompilering - fixad).

**Kvarstående, oåtgärdade fynd (medvetet avgränsade):** Leptonica "pixd too small"-mönster (extremt smala rastersegment till Tesseract, bevisat men ej fixat). BRF-063 punkt 13b (byte-identiskt dokumentinnehåll ger unikhetsfel). 105 "potentiellt JBIG2-drabbade" dokument (partiell textförlust) - medvetet ej omprocessade.

**STOPPREGEL - UPPFYLLD (2026-08-30):** det sista, kontrollerade ≥75-minuters TEXT_EXTRACTION-stresstestet är genomfört via en isolerad, icke-watch-backend (byggd till en separat katalog, körd på port 4101, parallellt med och utan att röra den normala dev-miljön). **66 dokument bearbetade över 76,0 minuter, samma backend-PID hela vägen (inklusive genom den kritiska ~60-61-minutersgränsen), 0 krascher, 0 JBIG2/wasmUrl-fel, 0 okontrollerade ENOENT, 0 orphans/OCR_RUNNING efteråt.** Se DOKUMENTATION.md (BRF-064 DEL 2) för fullständiga siffror. **BRF-064:s 300-BRF-körning kan nu övervägas att återupptas, men kräver ett separat, uttryckligt beslut/godkännande från användaren** samt att köras via en icke-watch/produktionslik backend (ny permanent regel, CLAUDE.md) - inte via den vanliga dev-watch-instansen.

---

## SPRINT BRF-063 — Kontrollerad 150-BRF enrichment-run

**Status: Klar (2026-08-29). Verifierade BRF-062:s TEXT_EXTRACTION-fix och TV/bredbandsprecision i större skala (150 BRF, upp från BRF-061:s 100) - COMPLETED på första försöket.**

**Urval:** 150 BRF deterministiskt valda (105 Göteborg/25 Partille/20 Mölndal) - 135 nya, prioriterade (saknar AR/TV-BB/webbplats) + 15 kontroll-BRF från BRF-061/062 för idempotenskontroll. `MAX_BRF_IDS_PER_RUN` höjt 100→150 (uttryckligt beslut, ny regressionstest).

**Körning:** **COMPLETED första försöket, 35 min 18 s** (snabbare än BRF-061:s 38 min 47 s trots 50 % fler BRF). RSS pendlade 350-850 MB under TEXT_EXTRACTION och återgick konsekvent till baslinjen - **ingen kontinuerlig minnestillväxt**, 0 processkrascher, 0 orphans. Faktisk kostnad 15,10 kr (under 21,70 kr-estimatet).

**Resultat:** SvenskBRF 28/135 nya BRF (20,7 % - lägre än BRF-061:s 34 % p.g.a. medveten urvalsbias mot redan svårfunna BRF:er, ej direkt jämförbart). Brave kvalitetsjusterad hit rate: **0/212 (0 %)** - hela Brave-kostnaden gav 0 nya korrekta resultat. 41 nya årsredovisningar (0/41 föll inom prioritetsfönstret 2022-2025, bekräftar känd begränsning). TV/bredband-kvalitet: **63/63 CORRECT (0 % WRONG)**. AR-identitet: 41/41 korrekt. Kontrollgruppens idempotens: 0 nya dokument, 0 nya kandidater - perfekt bevarad.

**Två verkliga buggar hittade OCH fixade (efter run-slut, ej under aktiv körning):** (1) en Cylex-katalogsida fick VERY_HIGH identitet och skapades som webbplatskandidat (korrekt kvar PENDING, apply-grinden fungerade) - domänen saknades i denylistan, tillagd. (2) En systemomfattande idempotensbugg i `persistFindingsForBrf()`: 18 dubblettrader (9 sidor, sedan minst 2026-08-25) upptäcktes - en sidas omextraherade OCR-text kan bevara radbrytningar istället för mellanslag utan att innehållet ändrats, vilket bröt en exakt textjämförelse i dedup-nyckeln. Fixad via whitespace-normalisering av jämförelsen (lagrat värde oförändrat). De 18 befintliga dubblettraderna lämnades orörda (utanför scope).

**Tester:** **2101/2101 gröna, två gånger i följd** (2099 + 2 nya).

**Beslut: BRF-064 kan gå vidare** (samtliga huvudgrindar passerade). Rekommenderad 300-BRF-batch som nästa steg - inte full population. En kvarstående, låg-frekvent (2,3 %) unikhetsbugg vid byte-identiskt dokumentinnehåll från två kandidat-URL:er bör fixas innan betydligt större skalning.

---

## SPRINT BRF-062A — Åtgärda fulltextsökningstest före skalning

**Status: Klar (2026-08-29). Löste BRF-062:s enda kvarstående testregression - hela testsviten är nu grön, READY FOR BRF-063.**

**Reproduktion:** Testet i `documents.integration.spec.ts` misslyckades identiskt 3/3 gånger isolerat - **DETERMINISTIC, inte flaky.**

**Rotorsak:** INGEN produktionsbugg. `searchText()` fungerar korrekt (global, `ts_rank`-rankad sökning över hela databasen). Efter flera sprintars verkliga BRF-import finns nu 12 riktiga dokumentsidor som legitimt matchar "Tele2" (ett vanligt verkligt leverantörsnamn) - testets egen, lågrelevanta 3-sidiga fixtur trängdes deterministiskt ut ur en oscopad `LIMIT 10`. Bekräftat obesläktat med BRF-062:s kodändringar (ingen beroendekedja).

**Fix:** Ett litet, additivt, valfritt `brfId`-filter lades till i `SearchDocumentTextDto`/`searchText()` (oförändrat beteende för befintliga anrop utan fältet). Testet scopat till sin egen testförening. Ett nytt, helt självförsörjande regressionstest tillagt som bevisar scope-mekanismen oberoende av testordning/databasstate.

**Tester:** **2099/2099 gröna, två gånger i följd.** BRF-062:s egna testområden (OCR-streaming, MAX_OCR_PAGES, TV/bredband, enrichment-job): 146/146 gröna, inga regressioner.

**Beslut: READY FOR BRF-063.**

---

## SPRINT BRF-062 — Stabil TEXT_EXTRACTION + TV/bredband precision gate

**Status: Klar (2026-08-29). Löste BRF-061:s två blockerare (TEXT_EXTRACTION-krascharmönstret och TV/bredbandets 10 % WRONG) - BRF-062:s beslutsgrind för en större körning är nu UPPFYLLD.**

**TEXT_EXTRACTION-diagnostik:** ett isolerat, fristående diagnostikskript körde `OcrService.runOcr()` direkt mot samtliga 99 BRF-061-dokument, upprepade gånger, med och utan `--expose-gc`. INGET dokument kraschade processen isolerat. Rotorsak: `pdf-rasterizer.ts` höll hela dokumentets rastrerade sidor (upp till 2 GB för stora dokument) i minnet samtidigt innan OCR:en ens började. Fixad genom streaming-rastrering (`openPdfForRasterization()`, en async generator, en sida i taget). **Avgörande bekräftelse:** en riktig, kontrollerad mini-körning (15 BRF) genom den FULLA orkestreraren med fixen på plats blev **COMPLETED på första försöket** (4 min 18 s, 0,40 kr).

**TV/bredband:** de tre exakta WRONG-fynden från BRF-061 var samtliga korta, förvanskade OCR-textklumpar där en ENSAM bar "tv" råkade matcha. Fixad genom att kräva samma typ av stödsignal för en ensam bar "tv" som redan gällde för ensamt "internet". Färsk precisionsmätning (55-stickprov, dagens kod, 81 BRF): **55/55 CORRECT (100 %)**, 0 WRONG - upp från BRF-061:s 90 %.

**Tester:** 2097/2098 - en NY, konsekvent reproducerande (inte längre "bara en flake") testregression i `documents.integration.spec.ts`s fulltextsökningstest, bekräftat obesläktad med denna sprints kod men rotorsak ej fastställd - flaggad för en framtida, avgränsad utredning.

**Beslutsgrind för BRF-063: UPPFYLLD** (TEXT_EXTRACTION: 0 krascher + mini-run COMPLETED; TV/bredband: 0/55 WRONG, 0 BankID-fall, ingen recall-kollaps). En större, kontrollerad körning kan nu övervägas i en framtida sprint. Se DOKUMENTATION.md för fullständig rapport.

---

## SPRINT BRF-061 — TV/bredbandsprecision + SvenskBRF-concurrency + 100-BRF pilot

**Status: Klar (2026-08-29). Fixade TV/bredbandsextraktionens BankID-falsklarm, införde mätt/benchmarkad concurrency (=2) i LOCAL_DOCUMENT_DISCOVERY, och körde en 100-BRF-pilot genom jobmotorn - sex körningsförsök krävdes, det sjätte slutförde rent.**

**TV/bredband BankID-falsklarm - fixat:** lokal (per-mening) signeringsfotsspärr + krav på kompletterande stödsignal för en ensam "internet"-träff. 5 nya regressionstester mot den verkliga BRF-060-excerpten, 0/30 nya BankID-relaterade falsklarm i ett fristående stickprov (ner från BRF-060:s 12 %).

**SvenskBRF-concurrency:** ett riktigt benchmark (12 kända BRF:er, RIKTIGA svenskbrf.se-anrop) gav 1: 14 965 ms/0 fel, 2: 11 007 ms/0 fel (-26,5 %), 3: 9 260 ms/0 fel (ytterligare -15,9 %) - valde **2** (lägsta som ger en tydlig vinst, per sprintens egen regel), inte det marginellt snabbare 3. En race i request-spacing-logiken hittades och fixades under arbetet (bokning av nästa tidslucka gjordes nu synkront, före väntan).

**Viktig korrigering av BRF-060:s egen rapportering:** BRF-060 påstod Brave-hit rate 10/50 (20 %) - omverifiering mot databasens `stepHistory` visar identiskt `successCount: 1` av `totalItems: 15` i samtliga tre pilotförsök, dvs. verklig siffra **1/15 (6,7 %)**, inte 20 %. Stärker rekommendationen om reducerad Brave-användning.

**MAX_BRF_IDS_PER_RUN höjt 50→100** (uttryckligt sprintbeslut, ny regressionstest).

**100-BRF-pilot (70 GBG/20 Partille/10 Mölndal, 10 kontroll från BRF-060):** krävde sex körningsförsök - ett självförvållat (en källkodsändring under en pågående körning triggade nest watch-modes ominstart), fyra pga ett reproducerbart men ännu olöst krascharmönster under TEXT_EXTRACTION (kumulativt minnestryck över hela orkestreringen, INTE ett enskilt dokuments fel - verifierat genom isolerad körning av samtliga 16 kvarvarande OCR-dokument utan krasch). Orphan recovery hanterade alla sex korrekt, 0 dataförlust, 0 dubbletter. Kvalitet: annual-report-import 25/25 CORRECT (100 %, efter att en grov OCR-textsökning felaktigt flaggat 6 falska negativ pga OCR-brus); TV/bredband 27/30 CORRECT (90 %), 3/30 WRONG - men samtliga av ett NYTT mönster (OCR-brus råkar innehålla "tv"), inte BankID-mönstret. Prioritetsårseffektivitet FÖRBÄTTRADES INTE (3/99 = 3,0 % vs BRF-060:s 4/93 = 4,3 %) - förväntat, ingen mekanism i denna sprint ändrade SvenskBRF:s årsimportbeteende.

**Beslutsgrind för BRF-062: INTE uppfylld.** TEXT_EXTRACTION-krascharmönstret är olöst och TV/bredbandets WRONG-andel (10 %) överskrider 5 %-målet. Ingen större körning rekommenderas förrän dessa två är åtgärdade.

**Tester:** 175 sviter/2090 tester, 2089 gröna (1 känd, redan bekräftad laststressflake). 8 nya permanenta tester. Se DOKUMENTATION.md för fullständig 40-punkts slutrapport.

---

## SPRINT BRF-060 — Kostnads-idempotens + 50-BRF enrichment-pilot

**Status: Klar (2026-08-29). Löste BRF-059:s kvarstående kostnadslucka (identiska körningar spenderade Brave-budget på nytt) och körde en 50-BRF-pilot genom jobmotorn - tre försök, det tredje slutförde rent.**

**Kostnads-idempotens (ny `SearchExecutionCache`):** fingerprint `provider:brfId:intent:query`, 24h freshness för SUCCESS/NO_RESULT, FAILED aldrig cachad, atomisk claim (samma mönster som `WorkQueueExecutorService`) - fungerar över backend-omstart. Inkopplad i Steg 2 (webbplats) och Steg 4 (dokument), medvetet INTE i den pausade "Kompletterande källor"-vägen. 7 nya integrationstester mot riktig databas.

**Verklig bugg hittad OCH fixad under pilotens EGEN körning:** ett BRF-item hängde >3 minuter - `EnrichmentJobService` saknade per-item-timeout (BRF-053-mönstret), och den nya SvenskBRF-providern saknade artighets-/hastighetsbegränsning mot svenskbrf.se. Båda fixade (120s timeout på orkestreringsnivå, request-spacing + robots-cache + 30s hårt tak i providern).

**Restart-test - inträffade på riktigt, två gånger, under den faktiska pilotkörningen:** orphan recovery hanterade båda korrekt, 0 datadubbletter över tre körningsförsök. **Identisk-run-bevis:** andra/tredje körningen återanvände webbplatssökningar helt (0 nya anrop, 0 kr) och kunde samtidigt utforska FLER årtal i dokumentsökningen för oförändrad kostnad. **Total verklig kostnad över alla tre försök: 5,05 kr** - mindre än en enda ren körnings estimat (6,35 kr).

**50-BRF-pilot (35 GBG/10 Partille/5 Mölndal):** Hit rate: **SvenskBRF 66 % BRF-träff, 88 auto-importerade dokument** (dominerande källa); Brave-sökning 20 % träff men **0 auto-importerade** trots kostnad. Kvalitet: 9 CORRECT/3 AMBIGUOUS/0 WRONG i stickprov (n=20 med evidens) → **precision 100 %**, klarar 95 %-tröskeln. Viktig nyansering: av 93 nya dokument faller bara 4 inom 2022-2025-fönstret (79 äldre år, 10 okänt år - SvenskBRF importerar hela arkiv). Global täckning: årsredovisning 56→89 BRF av 1831. En genuin, kvantifierad kvalitetsbrist upptäckt: 12 % av nya TV/bredbandsfynd är falska positiva från en BankID-signeringsfot ("Internet Explorer" triggar "internet"-nyckelordet) - alla korrekt `UNVERIFIED`, ej fixat denna sprint.

**Flaskhals:** `LOCAL_DOCUMENT_DISCOVERY` (SvenskBRF:s riktiga, sekventiella nätverksanrop) dominerar körtiden (~20 min/50 BRF, ej cachebar) - TID, inte kostnad, är den avgörande skalningsfaktorn för BRF-061.

**Tester:** 174 sviter/2077 tester - 1 test (RUN_OCR) var en bekräftad, övergående belastningsflake (grön vid isolerad omkörning). Se DOKUMENTATION.md för fullständig 40-punkts slutrapport.

---

## SPRINT BRF-059 — Enrichment Job Engine + säkrare dokumentdiscovery

**Status: Klar (2026-08-28). Åtgärdade BRF-058:s fyra huvudfynd: asynkron progress-spårad jobmotor, fixad dokumentklassificering (Kroklyckan-buggen), SvenskBRF som riktig dokumentkälla, förvaltarextraktion bakom en körbar endpoint. Max 10-BRF teknisk testbatch, INGEN fullskalig enrichment.**

**Ny jobmotor:** `BrfEnrichmentRun` (migration `20260908090000_...`) + `EnrichmentJobService`/`EnrichmentJobController` (`/enrichment-runs`) - asynkron start, steg-major orkestrering av sju återanvända steg (lokal/webbplats-/extern dokumentdiscovery, import, textextraktion, TV/bredbandsfynd, förvaltarextraktion), samma progress-/orphan-recovery-/cancellation-mönster som BRF-052/053. Ny frontend-sida `/enrichment-runs` - BRF-058:s viktigaste identifierade gap (ingen UI för Brave-pipelinen) är nu åtgärdat.

**Verklig bugg hittad OCH fixad under sprintens egen testbatch:** en gemensam, avsmalnande BRF-lista lät import-/extraktionsstegen tyst exkludera BRF:er som redan hade en färdig kandidat före discovery-stegen. Fixad genom att separera avsmalnande `discoveryBrfIds` från det oföränderliga `brfIds` - se ARCHITECTURE.md.

**Kroklyckan-buggen fixad:** rotorsaken (`resolvedDocumentType = suggestedDocumentType ?? target.documentType`s okontrollerade fallback) identifierad och fixad i `search-discovery-pipeline.service.ts` - en URL/filnamn som uttryckligen motsäger sökmålets dokumenttyp (t.ex. "Stadgar.pdf") blockerar nu fallbacken. Ett andra försvarslager i jobbets importsteg skyddar mot redan skapade, äldre felaktiga kandidater. Två nya permanenta regressionstester ("Kroklyckan"/"Murbräckan").

**SvenskBRF som riktig dokumentkälla (ny `SvenskBrfDocumentProvider`, `DiscoveryMethod.SVENSKBRF`):** upptäckte och utnyttjar en strukturerad, årsmärkt `/dokument/arsredovisning/laddaner/...`-nedladdningssida på svenskbrf.se. **LIVE-verifierad:** hittade och importerade 4 riktiga årsredovisningar (2018-2020) för 2 av testbatchens 10 BRF, med korrekt årtalstolkning även från meddelanden med filstorleks-/intervallannotationer.

**Managing agent-endpoint:** `POST /documents/:documentId/annual-report-extraction/run` - den tidigare saknade, reachable vägen till `AnnualReportExtractionService.analyzeAndPersist()`. Live-verifierad via jobbets eget körningssteg.

**Testbatch (10 BRF, körd två gånger för idempotens):** Murbräckan 15 + Kroklyckan + 8 utan tidigare träff. 0,80 kr/körning, 0 dubbletter mellan de två identiska körningarna (databasnivå-verifierat). **Känd begränsning:** Brave-kostnaden sparas INTE mellan körningar - en omkörning inom kort tid spenderar samma budget igen (ingen dataduplicering, bara en kostnadseffektivitetslucka - kvar för BRF-060).

**Tester:** 3 nya testfiler (SvenskBRF-provider, enrichment-job, 2 nya pipeline-regressionstester). Fullständig backend-svit: **172 sviter/2067 tester, 100 % gröna, 0 regressioner.** Se DOKUMENTATION.md för fullständig 36-punkts slutrapport.

---

## SPRINT BRF-058 — Enrichment-pilot (webbplats → årsredovisning → dokument → TV/bredband)

**Status: Klar (2026-08-28). Övergång från registerbyggnad (BRF-057A, 1831 Brf) till berikning. Deterministisk 30-BRF-pilot genom den riktiga, betalda discovery-kedjan (Brave) - inget massberikning, inget nytt piloturval av population. En liten kodkorrigering (denylist), ingen ny pipeline.**

**Piloturval:** 20 Göteborg + 5 Partille + 5 Mölndal, deterministiskt SQL-urval, samtliga 30 med baseline 0 dokument/0 årsredovisning/0 TV-fynd/0 känd webbplats.

**Skarp Brave-körning:** Steg 2 (webbplats, 1 query/BRF): 5/29 träffar, varav endast 2 äkta BRF-specifika domäner - 3 var kreditupplysnings-/företagsdatasajter (`kreditrapporten.se`, `northdata.com`) med falskt hög identitetskonfidens, korrekt kvar `PENDING` (aldrig skrivna till `Brf.website`). Steg 4 (extern dokumentsökning, 2 queries/BRF): 2/29 "VERIFIED_DOCUMENT_FOUND", men **0 av dem en faktiskt användbar årsredovisning** vid stickprov (en var stadgar felaktigt verifierad som årsredovisning med fel år, en annan hade LOW-konfidens/fel år). **Total kostnad: 4,35 kr** (58+29 = 87 riktiga Brave-anrop, bekräftat i `search_provider_usage`). **Kvalitetsjusterad hit rate: 1/30 (3,3 %)** - endast Murbräckan 15 (hittad via lokal crawl på en genuin BRF-webbplats) gav en korrekt, importerbar årsredovisning.

**End-to-end verifierat för denna BRF:** import → textextraktion (automatisk) → TV/bredbandsextraktion (4 fynd, `UNVERIFIED`, inklusive 2 korrekt uppackade tvåkolumns-tabeller) → styrelseextraktion (5 medlemmar, `UNVERIFIED`, opportunistiskt). Managing agent-extraktion (BRF-041A) kunde INTE köras - `AnnualReportExtractionService.analyzeAndPersist()` saknar helt en reachable endpoint/arbetskökoppling i produktion (endast testtäckt).

**Viktigaste fyndet - blockerare inför BRF-059:** BRF-024E1-pipelinens fyra steg (`search-discovery/pipeline/*`) har INGEN frontend-UI alls (ingen knapp, ingen progress, ingen kostnadsdialog i webbläsaren) och INGEN progress-/run-spårning (till skillnad från BRF-052/053-mönstret) - två synkrona blockerande HTTP-anrop tog 65 s + 128 s för 29-30 BRF. Extrapolerat till de 1757 BRF (av 1831) som globalt saknar känd webbplats: ≈3 timmars oövervakad, oåterupptagbar blockerande körning. Kostnaden i sig är försumbar (~264 kr uppskattat för samtliga 1757).

**Global preflight (1831 Brf):** 56 (3 %) har en årsredovisning, 74 (4 %) har känd webbplats, 37 (2 %) har TV/bredbandsfynd, 1788 (98 %) saknar samtliga år 2022-2025.

**Kodändring:** `kreditrapporten.se`/`northdata.com` tillagda i `KNOWN_DIRECTORY_HOSTNAMES` (`result-classification.ts`), samma etablerade mönster som `bolagsfakta.se`/`allabrf.se`/`krafman.se`. **Tester:** 171 sviter/2060 tester, 100 % gröna (0 regressioner). Se DOKUMENTATION.md för fullständig 30-punkts slutrapport och rekommenderat upplägg för BRF-059.

---

## KÖRNING BRF-057A — Skarp bulk-godkännande, Partille → Göteborg

**Status: Klar (2026-08-27). Genomförde den skarpa promotion BRF-057 endast beräknade read-only. Ingen kodändring.** Två sekventiella etapper med stoppgrind: Partille fullt verifierad innan Göteborg påbörjades.

**Partille:** Färsk preflight gav 35 eligible (identiskt med BRF-057). Bulk-approval: **35/35 APPROVED, 0 BLOCKED/FAILED**. Partille Brf 21→56, 23 blockerade (`NOT_VERIFIED_AS_BRF`) oförändrat kvar som PENDING.

**Göteborg:** Färsk preflight (ej återanvänd från BRF-057) gav 1411 eligible, identiskt med referensvärdet. Bulk-approval krävde 3 sekventiella batcher (500/500/411, befintlig 500-gräns i DTO:n) genom SAMMA oförändrade endpoint - **1411/1411 APPROVED, 0 BLOCKED/FAILED** totalt. Göteborg Brf 161→1572, global Brf 385→1831 (+1446 totalt över båda kommuner). Efterkontroll: 0 org.nr-dubbletter, en färsk eligibility-kontroll efter körningen visade `blockReasonCounts` IDENTISKT med förkörningsvärdet (823 SvenskBRF-only + 19 identitetskonflikt + 1 ej verifierad, `eligibleCount:0`) - inga blockerade kandidater rördes. Stickprov om 15 poster (10 Göteborg + 5 Partille + 2 blockerade) verifierade provenance-kedjan Kandidat→Brf fullt ut. 0 sidoeffekter på Agreement/Supplier/Document/BoardMember/BrfContact/ManagingAgent/Findings.

**Miljöincident (upptäckt, inte orsakad, av denna körning):** C:-enheten visade sig helt full (0 byte ledigt) under DEL 9:s UI-verifiering, vilket blockerade produktionsbygget (`npm run build` → `ENOSPC`) och fick Docker CLI/`start.ps1` att hänga (avbrutna manuellt). Databasen och all promoverad data bekräftat opåverkad genom hela incidenten. Dev-servrarna (3100/4100) lämnades NERE - kräver att användaren frigör diskutrymme innan `scripts\start.ps1` körs igen. Se DOKUMENTATION.md för fullständig 40-punkts slutrapport.

---

## SPRINT BRF-057 — Göteborg + Partille: populationskomplettering, verifiering och bulk-preflight

**Status: Klar (2026-08-27). Skalade den verifierade SCB→SvenskBRF→Bolagsverket-pipelinen till Göteborg (tidigare 0 kandidater, aldrig discoverad) och Partille. Read-only preflight - 0 promotion.**

**Göteborg (aldrig discoverad tidigare, scope aktiverat denna sprint):** Combined discovery COMPLETED (~50 min). **1574 SCB-poster → 1405 nya kandidater. 1834 SvenskBRF-poster → 867 nya kompletterande kandidater.** Totalt 2272 nya, 0 fel. Eligibility: **1411 av 2254 PENDING eligible** (547 SCB + 864 SCB+SvenskBRF + 0 SvenskBRF-only - BRF-056:s säkerhetsregel intakt, ingen automatisk geografisk verifiering).

**Partille:** Ett första körningsförsök avbröts av en extern serveromstart (orphan-recovery fångade det korrekt, 25 kandidater redan säkert skapade). Omstart lyckades rent: 65 SCB-poster (9 nya), 33 SvenskBRF-poster (0 nya). Eligibility: **35 av 58 PENDING eligible** (34 SCB + 1 SCB+SvenskBRF + 0 SvenskBRF-only).

**Ny kod (DEL 4):** `totalItems`/`processedItems`/`currentItemLabel` tillagda på `BrfPopulationDiscoveryRun` (migration `20260907120000_...`) - genuin lucka bekräftad (fanns inte för den kombinerade/SCB-loopen). Live-verifierat i produktionsbrowsern under en riktig körning: "57/65 bearbetade — [aktuell förening]".

**Verifierat:** 0 nya Brf skapade (Göteborg 161→161, Partille 21→21, globalt 385→385, 0 dubbletter). Bolagsverket-adressfält auto-populerade för nya kandidater utan backfill. Bulk-preview browserverifierad för båda kommunerna (Avbryt, ingen promotion). Fullständig backend-svit: **171 sviter/2060 tester, 100 % gröna**. ~2306 Bolagsverket-anrop totalt. Se DOKUMENTATION.md för fullständig 20-punkts slutrapport och beslutsunderlag (1446 sammanlagt eligible kandidater för en eventuell separat skarp körning).

---

## KÖRNING BRF-056A — Skarp bulk-godkännande, Mölndal

**Status: Klar (2026-08-27). Genomförde den skarpa körning BRF-056 dry-run-verifierade. Ingen kodändring.**

Färsk preflight gav exakt 21 eligible (identiska med BRF-056:s dry-run). Bulk-approval-run `cmtbmcpgg0000roohk4zmpn9u`: **21/21 APPROVED, 0 BLOCKED/FAILED**, ~0,9 sekunder. Mölndal Brf 158→179, global Brf 364→385, Mölndal PENDING 55→34. 0 dubbletter (verifierat Mölndal + globalt). Samtliga 34 kvarvarande (9 CONFIRMED_OTHER_MUNICIPALITY, 22 INSUFFICIENT_EVIDENCE, 3 SOURCE_DATA_ERROR) fortsatt korrekt blockerade och orörda. Proveniens verifierad för samtliga 21 nya Brf (Bolagsverket-namn, organisationsnummer, `geographicVerificationStatus` bevarad). `/data-coverage` och `/brfs/candidates` browserverifierade (den senare via en tillfällig produktionskörning p.g.a. den redan dokumenterade Turbopack-dev-mode-begränsningen). En Docker Desktop-relaterad miljöincident (två separata avbrott, ej orsakade av körningen) löstes under sprinten - ingen dataförlust. Se DOKUMENTATION.md för fullständig 38-punkts slutrapport.

---

## SPRINT BRF-056 — Säker eligibility för verifierade SvenskBRF-only-kandidater

**Status: Klar (2026-08-27). Implementerar BRF-055B:s öppna beslutspunkt: en smal, säker utökning av BRF-054:s eligibility-motor. 0 kandidater promoverade (dry-run + interaktiv förhandsgranskning, ingen skarp körning).**

**Ny modell:** `GeographicVerificationStatus` (enum) + `geographicVerifiedAt`/`-Note` på `BrfCandidate` (migration `20260907110000_...`) - en tunn status+tidsstämpel+notis, INGEN ny evidensmodell (se ARCHITECTURE.md). Backfyllt för samtliga 55 Mölndal-kandidater från BRF-055B:s redan producerade underlag (0 nya externa anrop): 22 INSUFFICIENT_EVIDENCE, 21 CONFIRMED_TARGET_MUNICIPALITY, 9 CONFIRMED_OTHER_MUNICIPALITY, 3 SOURCE_DATA_ERROR.

**Ny eligibility-regel:** `computeBulkApprovalEligibility()` fick EN ny gren (nådd ENDAST för redan SvenskBRF-only-kandidater - SCB-vägen fullständigt oförändrad och obevisbart opåverkad, regressionstest A). Endast `CONFIRMED_TARGET_MUNICIPALITY` ger eligible; `CONFIRMED_OTHER_MUNICIPALITY`/`INSUFFICIENT_EVIDENCE`/`SOURCE_DATA_ERROR`/aldrig-granskad blockerar med tre distinkta, förklarande skäl ("Verifierad till annan kommun", "Geografisk koppling ej verifierad", "Källdatafel").

**Dry-run Mölndal:** Live kontroll gav **exakt 21 eligible** (0 hårdkodat) - databasverifierat mot exakt de 21 CONFIRMED_TARGET_MUNICIPALITY-raderna, inga andra. 34 kräver fortsatt granskning.

**UI:** Befintlig "Godkänn alla säkra i Mölndal"-knapp (BRF-054) återanvänd oförändrad. Förhandsgranskningen utökad med tre källrader (SCB / SCB+SvenskBRF / SvenskBRF + verifierad geografi) och en förklarande "Geografiskt verifierad"-ruta. Verifierat live mot en produktionsbuild (dev-mode träffade den redan dokumenterade Next 16.3.2 Turbopack-begränsningen för denna route, se CLAUDE.md) - dialogen visade exakt 21 kandidater och korrekt källfördelning, **Avbryt** klickades, 0 promotion.

**Tester/verifiering:** 13 nya regressionstester (8 unit + 5 integration, täcker A-P per sprintuppdraget). Fullständig backend-svit: **171 sviter/2058 tester, 100 % gröna**. Referensfallen Eklanda Gård/Glasberget bekräftat opåverkade (redan `Brf`-rader, aldrig kandidater). Se DOKUMENTATION.md för fullständig 37-punkts slutrapport.

---

## SPRINT BRF-055B — Stäng bevisluckorna för SvenskBRF-only och förbered säker eligibility

**Status: Klar (2026-08-27). Stänger BRF-055:s öppna bevisluckor innan ett eligibility-beslut fattas. 0 kandidater godkända/promoverade under sprinten (PENDING-antalet för Mölndal oförändrat: 55 före och efter).**

**DEL 2-4 (den stängda luckan + den avgörande kontrollen):** Hittade en väg till RIKTIGA SvenskBRF-detaljsides-URL:er (via den befintliga `POST /brf-discovery/previews`-endpointen) som BRF-055 saknade - 28 av 31 kandidater i Population A+B fick sin fysiska Mölndal-adress bekräftad DIREKT från källans egen detaljsida (inte bara katalogens sökträff). Riktade SCB-kontroller mot namngivna alternativa kommuner (Göteborg/Sundsvall/Gävle/Kungälv/Östersund - orter som Floda/Sävedalen avvisades korrekt som ej-kommuner, aldrig gissade) gav den viktigaste nya insikten: **9 av 31 org.nr hittades FAKTISKT i en annan kommuns SCB-population** - en bekräftad, inte antagen, alternativ placering. Sannolik mekanism (indicerad av samtliga 9 fall): SCB:s kommunklassificering följer Bolagsverkets REGISTRERADE postadress, inte fastighetens fysiska läge - en lokal Göteborgsförvaltares egen adress som föreningens postadress räcker för att en fysiskt Mölndal-baserad förening ska hamna under Göteborg hos SCB.

**Slutklassificering (55 = 52 huvudpopulation + 3 redan separat förklarade):** 21 CONFIRMED_MOLNDAL_BRF, 9 CONFIRMED_OTHER_MUNICIPALITY (bekräftat, inte antaget), 22 INSUFFICIENT_EVIDENCE (ärligt kvarstående olöst), 3 SVENSKBRF_CATALOG_ERROR (Cityhuset/Carlstenshus + 2 rubrikartefakter). **Hypotetisk eligibility 2.0 (EJ implementerad): 21 av 52 (40 %)** skulle vara eligible under en smal, adressbaserad regel.

**DEL 6 (strukturell fix):** `svenskbrf-population.provider.ts::fetchDetail()` skapar nu ALDRIG en kandidatrad från en sida som saknar BÅDE organisationsnummer OCH adress (generell, namn-agnostisk regel - inte en specialregel för de 2 kända rubrikartefakterna). 2 nya regressionstester. De 2 befintliga felaktiga raderna kvarstår oförändrade och blockerade, som krävt.

**DEL 7-8 (additiv datamodell):** 4 nya nullable fält på `BrfCandidate` (`bolagsverketStreet`/`-PostalCode`/`-PostalCity`/`-CareOf`, migration `20260907100000_...`), fyllda vid samma verifieringstillfälle som befintliga `bolagsverketName`-fält. Deterministisk backfill av de 52 redan uppslagna kandidaterna (0 nya externa anrop). Duplicerar inte `BolagsverketOrganisation`.

**Tester/verifiering:** 6 nya regressionstester. Fullständig backend-svit: **171 sviter/2045 tester, 100 % gröna**. `tsc`/ESLint rena på samtliga ändrade filer. Migration applicerad, `prisma migrate status` bekräftar "up to date". Se DOKUMENTATION.md för fullständig slutrapport.

---

## SPRINT BRF-055 — Audit av SvenskBRF-only-kandidater i Mölndal

**Status: Klar (2026-08-27). Read-only kontrolluppdrag - 0 kodändringar, 0 promotions, 0 eligibility-regeländringar.**

**KÖRNING BRF-054A (samma dag, föregick denna audit):** Skarpt bulk-godkännande mot Mölndal - 129/129 APPROVED, 0 BLOCKED/FAILED, Mölndal 29→158 BRF. Verifierat: inga dubbletter, proveniens/källmärkning bevarad, de 55 blockerade orörda. Se DOKUMENTATION.md för fullständig körningsrapport.

**BRF-055-fynd:** Utredde samtliga 52 kvarvarande SvenskBRF-only-kandidater. SCB-jämförelse (org.nr mot 156-postig aktuell Mölndal-population): **0 av 52 finns i SCB idag** - avsaknaden är verklig. Bolagsverket-uppslag (52 read-only anrop, återanvänd befintlig klient) gav ett viktigt, tidigare okänt fynd: fältet `verksamOrganisation` (JA/NEJ). De två redan bekräftat legitima referensfallen (Brf Eklanda Gård, Brf Glasberget i Mölndal) visade sig BÅDA ha `verksamOrganisation=NEJ` - vilket bevisar att detta INTE betyder "ej en riktig BRF", utan sannolikt SCB:s egen aktiv-rapporteringsstatus. 27 av 52 (52 %) delar samma signatur som referensfallen.

**Slutklassificering (52):** 21 SCB_MISSED_ACTIVE_MOLNDAL_BRF (hög konfidens), 10 OFFICIAL_MUNICIPALITY_DIFFERENT (flera med SvenskBRF-korslistningsmönster, jämför känt Riksbyggen-Göteborgshus-fall), 21 INSUFFICIENT_EVIDENCE (ärligt rapporterat, ingen gissning). Cityhuset i Norrköping-konflikten bekräftad som ett genuint SvenskBRF-källdatafel (namn/org.nr-missmatch), inte en egen parserbugg - blockeringen korrekt. De 2 kandidaterna utan org.nr identifierade som sannolika SvenskBRF-katalogrubriker, inte enskilda föreningar - redan ofarligt blockerade.

**Kod/kostnad:** 0 permanenta kodändringar (en tillfällig read-only-skriptfil skapad och borttagen). 1 SCB-förhandsgranskning + 54 Bolagsverket-uppslag, 0 SvenskBRF-/Brave-anrop. Se DOKUMENTATION.md för fullständig 40-punkts slutrapport.

---

## SPRINT BRF-054 — Bulkgranskning och säkert massgodkännande av BRF-kandidater

**Status: Klar (2026-08-27). Automatiserar det uppenbara (redan starkt verifierade kandidater) och lämnar avvikelserna för mänsklig granskning - kandidatsteget och Bolagsverket-verifieringen är oförändrade, ingen automatisk Candidate→Brf-promotion.**

**Inventering (DEL 0):** `POST /brf-candidates/batch-approve`/`batch-promote` fanns redan (BRF-024B) - server-revalidering, återanvänder oförändrade `approve()`/`promote()`, manuell checkbox-UI. Den genuina luckan: ingen serverberäknad eligibility, ingen auto-markering, och batchen kör SYNKRONT (kapad vid 50) - olämpligt för hundratals kandidater vid en första kommuninläsning.

**Byggt:** Ny, ren `computeBulkApprovalEligibility()` (samma mönster som BRF-049:s `board-apply-eligibility.ts`) - 8 blockeringsskäl, EXPLICIT regel att SvenskBRF-only (utan SCB-observation) aldrig är eligible. Ny "Markera säkra kandidater"/"Godkänn alla säkra i {kommun}"-knapp på `/brfs/candidates` (samma logik, kommunfiltret gör urvalet redan kommunscopat). Ny, minimal `BrfBulkApprovalRun` - SAMMA jobbstatusmönster som BRF-053 (3 steg, orphan recovery, riktiga räknare) men INGEN items-tabell (per-kandidat-utfall lever redan på `BrfCandidate.candidateStatus`, en liten run-scopad `results`-logg fångar bara det promote() annars inte går att rekonstruera: CREATED vs ALREADY_EXISTS_LINKED). Varje item kör EXAKT `approve()`+`promote()` oförändrade, med en färsk omvalidering direkt före varje faktisk promotion (skyddar mot att en kandidat ändrats sedan förhandsgranskningen).

**Live dry-run mot Mölndal (read-only, STOPPREGEL respekterad):** 184 väntande kandidater, **129 eligible (70 %)**, 55 kräver manuell granskning (52 SvenskBRF-only, 1 identitetskonflikt, 2 ogiltigt org.nr) - validerar SvenskBRF-only-regeln med riktig data. Chrome-verifierat end-to-end till och med förhandsgranskningsdialogen, sedan **Avbryt** - ingen verklig masspromotion utförd.

**Kod:** 1 ny modell + 1 migration. Backend: 1 ny fil (eligibility) + 3 ändrade + 2 nya testfiler (23 tester). Frontend: 1 ny komponent + 2 ändrade filer. Den befintliga manuella batch-approve/-promote (BRF-024B) lämnad helt oförändrad, finns kvar parallellt. 171 sviter/2039 tester gröna (en mellanliggande körning fick falska fel av en samtidig Postgres-omstart, bekräftat orelaterat och grönt vid omkörning). `tsc`/ESLint rena. Båda produktionsbuilds gröna. Se DOKUMENTATION.md för fullständig slutrapport.

---

## SPRINT BRF-053 — Jobbstatus/progress för dokument-/årsredovisningspipeline

**Status: Klar (2026-08-27). BRF-052 byggde en generell jobbstatus/progressmodell för kombinerad BRF-discovery - denna sprint återanvände samma mönster på dokumentflödet. Inget nytt progress-system byggdes.**

**Inventering (DEL 1):** Ingen befintlig batch-/progress-modell täcker dokumentimport/textextraktion/OCR/strukturerad extraktion - alla körs synkront, ett dokument i taget, och `/documents` hade noll batch-operationer. `approveAndImport()` gör redan import+textextraktion i EN sammanhållen operation per dokument.

**Valt flöde (DEL 2-3):** Batch-import+textutvinning av `DocumentCandidate` (prioritet 1+2 kombineras naturligt eftersom de redan är samma operation). OCR/styrelse-/TV-bredband-/årsredovisningsextraktion hölls medvetet UTANFÖR (genuint separata triggers idag). Ny, minimal `DocumentImportBatchRun`-modell - INGEN items-tabell (per-dokument-status finns redan på `DocumentCandidate`).

**Byggt:** 3 riktiga steg (Förbereder → Importerar och extraherar text → Slutför), verkliga `processedItems`/`totalItems`/`failedItems`-räknare, kort `currentItemLabel`. Ny `DocumentImportBatchPanel.tsx` på `/documents` (DEL 8) och `/documents/candidates` (checkbox-markering + "Importera valda"). Samma robusthetsprinciper som BRF-052: refresh-tålig, EN batch globalt åt gången, partial failure via `COMPLETED`+`failedItems`.

**Verkliga buggar hittade under LIVE-verifiering (DEL 18, inte testfailures):** (1) en riktig extern URL hängde >4 minuter i `approveAndImport()`s HTTP-hämtning, bortom `SafeHttpClient`s egen tidsgräns - fixad med en additiv per-item-tidsgräns (`BATCH_ITEM_TIMEOUT_MS=120s`, `Promise.race`, rör inte `SafeHttpClient` själv). (2) en backend-omstart under sprintens egen felsökning lämnade en run permanent RUNNING i databasen, vilket hade blockerat ALLA framtida batch-importer för alltid - fixad med samma orphan-recovery-mönster (`onModuleInit`) som redan används av tre andra run-modeller i kodbasen.

**Live-verifiering:** Två skarpa körningar mot riktiga, väntande kandidater (484 fanns). Efter fixarna: 12/12 lyckades på 23s. Chrome-verifierat end-to-end: markera → "Importera valda" → RUNNING → COMPLETED → lista auto-uppdaterad. Dokumentregistret gick 76→78, `/data-coverage` bekräftat leva-uppdaterat (ingen cache).

**Kod:** 1 ny modell + 1 migration. 2 ändrade backend-filer, 1 ny DTO, 1 ny testfil (12 tester A-T). Frontend: 1 ny komponent, 2 ändrade sidor. 169 sviter/2016 tester - 2015 gröna + 1 bekräftat orelaterat flaky test (samma test i två separata fullkörningar, passerar rent isolerat). `tsc`/ESLint rena (3 förbefintliga fel i orörda filer, samma som BRF-052). Båda produktionsbuilds gröna. Se DOKUMENTATION.md för fullständig 44-punkts slutrapport.

---

## SPRINT BRF-052 — SCB-först discovery + kompletterande SvenskBrf + jobbstatus/progress

**Status: Klar (2026-08-27). KÄLLSTRATEGI-genomgången (samma dag, read-only) hade verifierat SCB som korrekt primär populationskälla och SvenskBRF som fortsatt värdefull komplettering - men UI:t körde dem som två separata, manuella verktyg utan gemensam status. Två mål: (A) SCB-först + automatisk SvenskBrf-komplettering i EN körning, (B) en generell jobbstatus/progressmodell (riktiga steg, ingen fejkad procent).**

**Byggt (A):** Ny `startCombinedDiscovery()`/`runCombinedDiscoveryInBackground()` i `ScbPopulationDiscoveryService` (samma service, ingen ny modul). SCB hämtar/matchar/verifierar precis som tidigare, därefter kompletterar SvenskBrf mot SAMMA existerande-karta - ingen dubbelskapning (cross-provider-dedup redan strukturellt garanterad av `BrfCandidateService.findExistingForRecord()`, ingen ny kod). SvenskBrf-fel gör INTE hela körningen FAILED - SCB:s redan säkrade resultat bevaras. Minimal additiv schemaändring (avvisade uttryckligen SourceRole-modell och `BrfCandidateEvidence`-återanvändning): 2 nya `DateTime`-fält på `BrfCandidate` (`scbObservedAt`/`svenskBrfObservedAt`), 1 ny enum-medlem (`SCB_AND_SVENSKBRF`).

**Byggt (B):** 4 nya fält på `BrfPopulationDiscoveryRun` (`currentStep`/`totalSteps`/`stepName`/`stepHistory` JSON) - ingen ny loggtabell. 5 riktiga steg, procent beräknas ENDAST från `currentStep/totalSteps`. Ny `CombinedDiscoveryPanel.tsx` på `/brfs/discovery` (start → bekräftelse → statuskort med stegchecklista/resultat). Samma concurrency-spärr-mönster som befintlig ren SCB-variant.

**Verklig bugg hittad under DEL 16:s LIVE-verifiering (inte en testfailure):** de mellanliggande Bolagsverket-verifieringsräknarna skrevs som ABSOLUTA värden per pass - eftersom SCB-passet och SvenskBrf-passet skriver till SAMMA run-rad kunde det andra passets (ofta nära-noll) räknare tyst radera det första passets redan sparade totaler. Syntes inte i den faktiska Mölndal-körningen (SvenskBrf:s 143 poster matchade alla redan kända rader) men är en genuin arkitekturell brist. Fixad med Prisma `increment`-operationer + en tidigare helt saknad aggregeringsskrivning för SvenskBrf-passets `exactMatches`/`newCandidates`/`candidatesCreated` m.fl. Dedikerad regressionstest bevisar summan (2), inte bara sista passets värde.

**Live-verifiering mot Mölndal:** SCB 156 aktiva BRF, 25 redan registrerade, 63 redan kandidater, 68 genuint nya. SvenskBrf 143 poster, 118 bekräftade mot redan kända, 0 nya denna körning (alla redan kända via SCB/tidigare sprintar - konsistent med KÄLLSTRATEGIS slutsats om historiskt kompletterande värde). Körning slutförd på 1 min 45 s. Chrome-verifierat: en helt färsk sidladdning återfann korrekt den slutförda körningen (DEL 14 refresh-robusthet bekräftad i praktiken).

**Kod:** 1 migration (3 nya kolumner + 1 enum-medlem på run, 2 nya kolumner på candidate). Backend: 3 ändrade filer + 1 ny testfil (12 nya tester) + 2 ändrade testfiler (stub-parameter). Frontend: 1 ny fil (`CombinedDiscoveryPanel.tsx`), 3 ändrade filer (ny källbadge i `/brfs/candidates`, DEL 5). 2004/2004 tester gröna (168 sviter). `tsc` rent (backend+frontend). Backend-lint: 3 befintliga fel i orörda `search-discovery`-filer (ej denna sprints scope). Frontend-lint: 1 befintlig, avsedd `exhaustive-deps`-varning. Båda produktionsbuilds gröna. Se DOKUMENTATION.md för fullständig 40-punkts slutrapport.

---

## SPRINT BRF-051 — Granskningsflöde för aktuella styrelse- och kontaktfynd

**Status: Klar (2026-08-27). BRF-046-050 byggde discovery/recency/apply-grinden - flaskhalsen var granskning. Den centrala kön (`/board-contact-review`) var en platt, ogrupperad radlista utan aktualitetsfilter.**

**Fynd (DEL 1):** Nästan all infrastruktur fanns redan (verify/reject/apply-endpoints, konfliktdetektion, årsredovisningsjämförelse). Den faktiska luckan: `listAllForReview()` filtrerade INTE bort historiska årsredovisningsrader - ett live-anrop bekräftade **368 av 805 (46 %)** "ogranskade" rader i den befintliga kön var årsredovisningsbrus från en helt annan funktion (BRF-044/045).

**Byggt:** `listAllForReview()` filtrerar nu `documentId: null` som DEFAULT (nytt `includeHistorical`-filter för att bläddra historik), nya filter (recency/kontaktklass/kommun), `applyState` inbäddat per rad (samma mönster som `listForBrf()`, batchad frihet från N+1). Ny BRF-grupperad standardvy (`BoardContactReviewGroupCard.tsx`) med funnel-summering (`getReviewFunnel()`, backend-räknad), gruppåtgärder (`bulkSetVerificationStatus()` - loopar SAMMA per-rad-validering som individuell granskning, aldrig bulk-SQL). Apply-status visas per rad, "→ Applicera" anropar uteslutande det redan befintliga apply-endpointet. Ingen mass-apply byggd.

**Verifiering:** Samtliga 7 scenarier (A-G) bekräftade i en sidladdning mot 26 riktiga Göteborgs-BRF:er. 2 kontrollerade, riktiga granskningsåtgärder (1 verifierad, 1 avvisad med motivering) - funnel uppdaterades korrekt, 0 auto-apply. Precisionsaudit (50 observationer): 36 KORREKT, 11 TVETYDIG, 3 FEL - inget systematiskt fel i BRF-051:s egen kod, mönstren är en förbefintlig data-kvalitetsegenskap i den underliggande crawlern.

**Kod:** 2 nya filer, 5 ändrade filer, 24 nya integrationstester. 1992/1992 tester gröna (167 sviter). `tsc`/ESLint rena. Båda produktionsbuilds gröna. Inga schema-/migrationsändringar. Se DOKUMENTATION.md för fullständig 32-punkts slutrapport.

---

## SPRINT BRF-050B — TV/bredband: missade kostnadsrader i årsredovisningar

**Status: Klar (2026-08-27). Manuell inspektion av Brf 2-rumsstandard visade att pipelinen hittade "Bredband" i Not 3 Driftskostnader men missade det tydligt strukturerade beloppet ("Bredband 141 900 160 203"). Rotorsak fastställd och samma mönster undersökt i HELA korpusen (uttryckligt sprintvillkor - ingen specialregel för ett enskilt dokument).**

**Rotorsak (DEL 1):** Den befintliga kostnadsregexen hade en lookahead som medvetet vägrade matcha så fort ett andra sifferblock följde direkt efter (en tidigare korrekt spärr mot felkonkatenering) - bieffekten blev att den ALDRIG matchade det vanliga tvåkolumns "innevarande år, jämförelseår"-mönstret.

**Korpusaudit (DEL 2, read-only innan kod ändrades):** 155 fynd/51 dokument, 106 med COST_MENTION. 27 (21 dokument) saknade `costAmount` helt. Auditen avslöjade även en andra risk osynlig i enskilda exemplet: fönster med FLERA angränsande kostnadsrader kunde få fel etiketts belopp.

**Fix (DEL 3-7):** Återanvände den redan etablerade `shrinkToPlausible()` (`annual-report-number-format.ts`, ingen ny bespoke heuristik) + en ny, delad ankarpositionsteknik (`tv-broadband-terms.ts`) som begränsar kostnadssökningen till texten EFTER senaste ankarordet - löser korspollineringsrisken. Rimlighetsspärr 10 miljoner kr. Leverantör/kostnadsrad redan arkitekturellt separerade per sida - bekräftat med ny regressionstest.

**Regenerering (DEL 8, idempotent, ingen rå SQL):** Körning 1: 85 fynd korrigerade, 7 redan korrekta, 9 fortsatt korrekt utan belopp. Körning 2: 0 uppdaterade (idempotens bekräftad). Manuellt stickprov av 10 rader, samtliga plausibla.

**UI-verifiering (DEL 9):** 4 riktiga dokument verifierade i Chrome/via API, inkl. huvudexemplet (141 900 kr, sida 11, korrekt separerat från leverantörsomnämnandet på sida 2).

**Kod:** 1 ny fil (`tv-broadband-terms.ts`), 4 ändrade filer, 9 nya tester. 1982/1982 tester gröna (167 sviter). `tsc`/ESLint rena (rörda filer). Båda produktionsbuilds gröna. Ingen ändring i BRF-049/annual-report-extraction/ManagingAgent/masterdata. Se DOKUMENTATION.md för fullständig 27-punkts slutrapport.

---

## SPRINT BRF-050 — Kontrollerad Göteborgs-discovery med aktualitet och apply-eligibility

**Status: Klar (2026-08-27). BRF-049:s dry-run gav 0 SAFE_NEW (100 % INSUFFICIENT_RECENCY, eftersom ingen befintlig rad omkrawlats sedan `recencyLevel` infördes). BRF-050 körde NY, kontrollerad discovery för att mäta hur mycket av Göteborgs styrelsedata som faktiskt passerar hela kedjan källa→identitet→person/roll/kontakt→aktualitet→verifiering→apply-eligibility→masterdata. Apply-trösklarna ändrades INTE. Ingen mass-apply.**

**Population låst (DEL 1):** 161 Göteborgs-BRF: 57 aldrig crawlade/utan källa (44 av dessa HSB/Riksbyggen-förvaltade, medvetet uteslutna - se BRF-026B-pausen), 64 crawlade men utan `recencyLevel`, 40 sökta-men-tomma, 11 döda källor.

**Ett verkligt, allvarligt fynd i DEL 3 (13 icke-HSB/Riksbyggen-mål, 3,90 kr):** 6 av 7 skapade kandidater visade sig vara aggregatorsidor (krafman.se/syna.se/boolag.se) som fick VERY_HIGH-identitetsträff trots att de INTE är föreningens egen sida. Värre: 3 av dem gav aggregatorsidans EGEN kontaktuppgift felaktigt lagrad som BRF-kontakt (8 rader) - en verklig databesmittning. Rotorsakad och permanent fixad: `result-classification.ts`s `KNOWN_DIRECTORY_HOSTNAMES` utökad med 11 nya domäner (inkl. BRF-048:s tidigare bara manuellt hanterade aggregatorer), 6 nya regressionstester. De 8 felaktiga raderna avvisade (REJECTED, aldrig raderade).

**Population B (DEL 4, 64 BRF, 0 kr):** Riktad omcrawl av redan kända, nåbara källor - 64 BRF fick minst en persisterad `recencyLevel` (upp från 0).

**Resultat:** 80 nya BoardMember-observationer manuellt granskade - 100 % KORREKT, 0 nya parserfel. 44+66=110 rader är nu "recency-redo" men väntar på mänsklig verifiering (INSUFFICIENT_VERIFICATION) - fortsatt 0 SAFE_NEW/APPLY_ELIGIBLE, exakt som förväntat eftersom ingen automatisk verifiering fick göras. Funnel: 161→111 crawlade→100 nåbar källa→28 styrelse→25 ordförande→14 kontaktväg→11 recency-ok→1 VERIFIED→0 eligible→0 applied. `/data-coverage` redan korrekt (verifierat live). 4/4 regressionskontroller mot BRF-048:s tidigare provenance-bugg godkända.

**Kod:** 2 ändrade filer, 1 legitimt uppdaterat testvärde (Kallkällan 22→23). 1973/1973 tester gröna (167 sviter). `tsc`/ESLint rena. Backend-build grön. Ingen frontend-/schemaändring. Se DOKUMENTATION.md för fullständig 47-punkts slutrapport.

---

## SPRINT BRF-049 — Säker apply-grind för styrelse och kontaktuppgifter

**Status: Klar (2026-08-27). Byggde den faktiska, skarpa apply-grinden BRF-047/048:s preflight-RAPPORT förberedde för - ingen webbfunnen styrelse-/kontaktuppgift räknas längre som "aktuell masterdata" enbart för att den existerar eller ens är VERIFIED.**

**Nya fält (migration `20260907090000_brf_049_board_apply_gate`):** `appliedAt`/`appliedById` på `BoardMember`/`BrfContact` (skilt från `reviewedAt`/`reviewedById` - "granskad" ≠ "applicerad") + ett nytt `recencyLevel`-fält, nu persisterat vid OBSERVATIONSTILLFÄLLET (samma sidtext fyndet kom från) istället för vid en separat, senare ombhämtning - en permanent fix på en dokumenterad BRF-047/048-begränsning. APPLY_ELIGIBLE kräver: `documentId=null`, `verificationStatus=VERIFIED`, `recencyLevel` CURRENT_STRONG/CURRENT_PLAUSIBLE (aldrig UNKNOWN/OUTDATED/null), och ingen olöst konflikt mot en annan VERIFIED rad.

**Apply-endpoints (`board-apply-eligibility.ts`, ny fil):** `POST board-members/:id/apply` / `POST brf-contacts/:id/apply` - serverstyrda, transaktionella, idempotenta. En genuin designkorrigering under byggandet: BRF-047/048:s delade preflight-klassificerare hade gjort grinden oanvändbar för flerpersonsroller (3 ledamöter → bara 1 kunnat appliceras) - löst med en egen, rollmedveten konfliktkontroll (`SINGLE_OCCUPANCY_ROLES`, nu exporterad från `board-conflict.ts`).

**UI (BoardContactCard.tsx) + DEL 7 sammansättningsjämförelse:** "Applicera"-knapp (endast synlig när eligible), "✓ Applicerad"/aktualitetsbadges, blockeringsförklaring, klickbar källa (saknades helt tidigare). Ny endpoint exponerar BRF-048:s `compareBoardComposition()` som en neutral sammanfattningsmening i UI:t. Live-verifierat i browser mot Riksbyggens Brf Göteborgshus nr 14 - korrekt beteende, inga konsolfel.

**Verifiering (DEL 5/9/11):** 21 nya permanenta tester täcker samtliga sju uttryckligen begärda konfliktscenarier + historisk provenance/reportingYear-isolering/BRF_GENERAL-exkludering/idempotens/redigerad data. 11 verkliga BRF:er (hela existerande populationen med både historisk och aktuell styrelse) verifierade read-only: SAME_CHAIR/NEW_CHAIR/PARTIAL_OVERLAP/NO_OVERLAP samtliga bekräftat förekommande. Dry-run-rapport (STOPPREGEL respekterad, 0 apply utförd): 429 aktuella rader, 100 % `INSUFFICIENT_RECENCY`, 0 SAFE_NEW - det förväntade resultatet eftersom ingen befintlig rad omkrawlats sedan `recencyLevel` infördes.

**Kod:** 1 ny fil (`board-apply-eligibility.ts` + 2 testfiler), 6 ändrade filer. 1967/1967 tester gröna (167 sviter). `tsc`/ESLint rena (BRF-049s egna filer). Båda produktionsbuilds gröna. Se DOKUMENTATION.md för fullständig slutrapport, inklusive en känd `prisma migrate dev`-driftbegränsning (orelaterad till BRF-049, kräver egen infrastruktursprint).

---

## SPRINT BRF-048 — Utökad kontrollerad discovery av aktuell styrelse och kontaktvägar

**Status: Klar (2026-08-27). Större men fortsatt kontrollerad Göteborgs-discovery (80 kandidater, 3 batcher, 0 kr extern sökkostnad), förbättrade aktualitetssignaler, källtypsanalys, sammansättningsjämförelse mot årsredovisningsstyrelse, apply-preflight på 3x skala. Ingen apply till aktuell styrelse/masterdata, ingen nationell körning, ingen schemaändring.**

**Huvudfynd (DEL 12):** En ALLVARLIG, tidigare okänd databugg hittades under en manuell precisionsaudit (75+ observationer): `upsertBoardMember()`/`upsertContact()` i `board-contact.service.ts` saknade `documentId: null` i sina matchningsfrågor, vilket lät en webbcrawl-uppdatering skriva över en HISTORISK (årsredovisnings-sourcad) rads proveniens vid namn+roll-sammanfall - brott mot CLAUDE.md §11/§20. 43 verkliga rader över 14 dokument bekräftat drabbade, säkert remedierade via en omkörning av den redan korrekta `BoardExtractionService.runForDocument()`. Fixad med `documentId: null` i båda matchningarna + ny permanent regressionstest. Samtidigt hittades och fixades tre extraktionsprecisionsbuggar (pluralformer av rollrubriker, "Revisorssuppleant"-felklassificering, dubblerade block som skiftade rollen ett steg) och en fyra-ställig e-postextraktionsbugg (girig TLD-regex + oavkodad `mailto:`-URL-kodning).

**Batchkörning och analys (DEL 1-11, 13-14):** 161-BRF Göteborgsinventering, 80 kandidater körda över 3 batcher via den etablerade `runSearch()`-vägen. Aggregator-domäner (anbudskollen.se m.fl.) bekräftat resultatlösa och deprioriterade. `senast`-aktualitetstriggern åtstramad (en verklig falsk positiv fixad) + ny `classifyRecencyLevel()`. Ny `board-composition-comparison.ts` jämför webbfynd mot årsredovisningsstyrelse (validerad mot 10 BRF). Apply-preflight omkört på 3x population: fortsatt 0 konflikter, nästan ingen data ännu apply-mogen. 8 döda URL:er flaggade via befintlig `CRAWL_FAILED`-mekanism (aldrig direkt `Brf.website`-ändring). Riksbyggen bäst träffgrad, HSB störst volym men lägst träffgrad.

**Kod:** 1 ny fil (`board-composition-comparison.ts` + tester), 5 ändrade extraktions-/kontaktfiler med buggfixar. 1927/1927 tester gröna (168 sviter), 1 bekräftat orelaterat flaky test. `tsc`/ESLint rena (backend+frontend). Båda produktionsbuilds gröna. Inga schema-/API-ändringar. Se DOKUMENTATION.md för fullständig 44-punkts slutrapport.

---

## SPRINT BRF-047 — Styrelseparser, kontaktkvalitet och apply-preflight

**Status: Klar (2026-08-26). Fastställde och fixade BRF-046:s medvetet ofixade "namn-före-roll"-tabellskifte i den delade webbcrawl-motorn, körde en systemomfattande precisionsaudit, byggde kontaktklassificering/kontaktbarhetsmått, utökade `/data-coverage`, och designade (byggde INTE) en apply-preflight-riskbedömning. Ingen ny bred extern sökning, ingen apply till aktuell styrelse/masterdata.**

**Buggen fastställd FÖRST (DEL 1), fixad därefter (DEL 2):** Tre oberoende, verkliga webbplatser (Brf Lärjedalen, Brf Linnégatan 41-45, Brf Breitenfeld) block-för-block-analyserade och bekräftade exakt samma mönster: (Namn, Roll)-block i sekvens skiftar rollen ett steg och tappar den första personen. Minimal fix: en `pendingName`-bakåtparning (strikt angränsning, ingen gissning) som ENDAST triggas när ingen rollkontext redan är aktiv - det befintliga "rollrubrik-följt-av-lista"-flödet (t.ex. Valberedning-listor) är helt oförändrat. 7 nya regressionstester, live-verifierat mot samtliga tre webbplatser.

**Regression mot hela årsredovisningskorpusen (DEL 3):** Samma delade motor används av årsredovisningsmotorn - kört mot alla 61 dokument, exakt 1 ändrat (en tidigare tyst tappad styrelsemedlem återfunnen, verifierad korrekt), 0 regressioner.

**Systemomfattande precisionsaudit (DEL 4):** Automatisk fullkorpus-skanning (419 rader) + ett 60-radigt manuellt stickprov. Hittade och fixade en genuin lucka: webbcrawl-pipelinen saknade årsredovisningsmotorns REVISOR/VALBEREDNING-uteslutning från `BoardMember`. 2 stale rader raderade, 4 föråldrade rader (från den gamla buggen) korrigerade via en ren omkörning av `BoardContactService.runSearch()` - den befintliga `OUTDATED`-mekanismen demoterade automatiskt de gamla, felaktiga raderna utan manuell radering.

**Kontaktklassificering och `/data-coverage` (DEL 5-8):** Ny `board-contactability.ts` - "BRF med kontaktväg till styrelsen" (person-e-post/telefon ELLER en BOARD_ROLE-kontakt, ALDRIG en ren allmän brevlåda). `/data-coverage` fick tre nya mått/filter (nationellt, per kommun, drill-down) + filtrerar nu korrekt bort REJECTED/OUTDATED-rader (en genuin korrigering sedan riktig kontaktdata nu finns). Live-verifierat i browser mot riktig data.

**Apply-preflight (DEL 9-10, INGEN apply byggd):** Ny `board-apply-preflight.ts` - en ren, 8-kategoris riskklassificering (SAFE_NEW/IDENTICAL/CONFLICTING_ROLE/CONFLICTING_PERSON/HISTORICAL_ONLY/INSUFFICIENT_RECENCY/INSUFFICIENT_VERIFICATION/AMBIGUOUS_CONTACT_OWNER) för "vad skulle hända OM en apply-grind byggdes". Kördes som en läs-ENDAST rapport: 0 konflikter, men nästan ingen nuvarande webbdata skulle klara en konservativ grind obevakat (endast 2/10 källor bar en aktualitetssignal).

**Kod:** 3 nya filer (`board-contactability.ts`, `board-apply-preflight.ts` + tester). 35+ nya permanenta tester. 164 sviter/1893 tester (1892 gröna, 1 bekräftat orelaterat flaky). `tsc`/ESLint rena (backend+frontend). Båda produktionsbuilds gröna. Se DOKUMENTATION.md för fullständig slutrapport.

---

## SPRINT BRF-046 — Aktuell styrelse och kontaktuppgifter — discoverypilot

**Status: Klar (2026-08-26). Liten, kostnadskontrollerad pilot (22 Göteborgs-BRF, 1,20 kr) för AKTUELL styrelse/kontakt från BRF:ers egna webbplatser - i kontrast till BRF-044/045:s HISTORISKA data ur årsredovisningar. Ingen bred körning, ingen auto-apply.**

**Arkitekturinventering (DEL 1):** En omfattande, redan befintlig pipeline återanvändes i sin helhet (`BoardContactService.runSearch()`, `ExternalSourcesService.approveAndCrawl()`, `compareToAnnualReport()`, full granskningskö, kostnadskontrollerad Brave-sökpipeline). Enda genuina luckan: ingen "aktualitetssignal" fanns - byggd som en liten, ny funktion (`recency-signal-extractor.ts`).

**Pilotresultat:** 22 BRF (18 via lokal/direkt crawl, 4 via en liten Brave-sökning). BRF med aktuell styrelse 4→11, med ordförande 2→4. 43 person-/rollfynd, 83 kontaktfynd, 0 e-post/telefon personbundet (all kontaktdata delad/rollbaserad).

**Två NYA buggar hittade och fixade** i den delade `board-contact-extractor.ts`-motorn (samma fil BRF-045 fixade en gång): (1) en persons privata hemadress felaktigt fångad som ett namn (konkret DEL 5-överträdelse, fixad med `STREET_SUFFIX_WORDS`) (2) valberedningens ordförande felaktigt klassificerad som styrelsens ordförande (fixad, `roleFromText()` prioriterar nu "valberedning" oavsett ordordning).

**En TREDJE, allvarligare bugg hittad men INTE fixad** (för stor ändring för pilotscope): tabeller där namn kommer FÖRE roll (ovanligt i urvalet, men bekräftat i Brf Lärjedalen) skiftar rollen ett steg i den delade motorns rollkontext-ärvning - högsta prioritet för BRF-047.

**En modellucka rapporterad:** `BoardMember`/`BrfContact` saknar en apply-grind (till skillnad från `ManagingAgent`) - en ogranskad webbcrawl-rad räknas ändå omedelbart som "aktuell" i `/data-coverage`. Rekommenderas som beslutspunkt för BRF-047.

**Kod:** 1 ny fil (`recency-signal-extractor.ts` + tester), 2 buggfixar i `board-contact-extractor.ts` med nya permanenta tester. 162 sviter/1850 tester gröna. `tsc`/ESLint rena. Inga schema-/API-/frontend-ändringar. Se DOKUMENTATION.md för fullständig slutrapport och rekommendationer.

---

## SPRINT BRF-045 — Täta organisationsläckan i äldre styrelsemotor och kvalitetssäkra styrelsedata

**Status: Klar (2026-08-26). Tätade BRF-044:s kända begränsning: den äldre, delade extraktionsmotorn (`board-contact-extractor.ts`) saknade skydd mot att organisationsnamn (HSB/Riksbyggen/SBC/Nabo/Bredablick) läcker in i ett personnamn. Kvalitetssäkrade därefter samtliga 378 befintliga styrelsefynd.**

**Rotorsak (DEL 1, bekräftad mot verklig produktionsdata):** `looksLikeName()`:s denylist innehöll bara ordet "brf". Konkret fynd: HSB Brf Kallkällan 2024 innehåller den legitima svenska termen "HSB-ledamot" - `NAME_THEN_ROLE_PATTERN` tolkar bindestrecket i den sammansatta termen som namn/roll-separator, vilket gav namnet "Johannes Wikhede HSB".

**Fix (DEL 2):** Ny delad källa `managing-agent-words.ts` (HSB/Riksbyggen/SBC/Nabo/Bredablick), konsumerad av både den äldre motorns denylist (den faktiska fixen) och BRF-044:s två egna, tidigare oberoende kopior - en konsolidering, inte tre parallella listor. Revisor/förvaltare/valberedning breddades medvetet INTE till en ordlista - redan säkert hanterade via rollordsigenkänningens begränsade omfång (verifierat med tester).

**Regressionstester (DEL 3):** 17 nya tester, 4 bekräftat röda mot den ofixade koden (bevisar att de testar rätt mekanism), samtliga gröna efter fixen. 246 tester i berörda moduler, ingen regression.

**Audit + regenerering (DEL 4-5):** En ordbaserad audit av samtliga 378 fynd hittade exakt 3 bekräftade organisationsläckor. En fullständig, read-only före/efter-jämförelse över alla 62 dokument avslöjade DÄRUTÖVER en 4:e, helt orelaterad stale rad ("Fredrik Lundberg" felaktigt som ordförande för Kallkällan 2025 - ett kvardröjande artefakt från BRF-044:s egen iterativa utveckling, verifierat fel mot källtexten). Samtliga 4 borttagna via Prisma ORM (aldrig rå SQL) - 378 → 374. Verifierat idempotent i en andra full körning.

**Nytt precisionsstickprov (DEL 6):** 53 observationer, 53/53 KORREKT (100 %) - upp från BRF-044:s 60/61.

**Täckning (DEL 7):** Verifierat mot körande API + webbläsare. Aktuell masterdata oförändrad (4/2/0/0). "Identifierat i årsredovisningar": 378→374 rader, men BRF-antalen (37/33) oförändrade - ingen BRF tappade sitt enda fynd.

**Kod:** 1 ny fil (`managing-agent-words.ts`), 3 ändrade filer (denylist-konsolidering), 17 nya tester, 1 stale testvärde korrigerat (Kallkällan 22→20, samma read-only-real-BRF-test som BRF-044 redan uppdaterade en gång). 161 sviter/1837 tester gröna. `tsc`/ESLint rena. Inga schema-/API-/frontend-ändringar. 0 externa anrop, 0 kr. Se DOKUMENTATION.md för fullständig slutrapport.

---

## SPRINT BRF-INFRA-01 — Processinventering, terminalstädning och permanent restart-regel

**Status: Klar (2026-08-26). Ren infrastruktursprint - ingen BRF-data/kod ändrad.** ~15 kvarblivna PowerShell-fönster (14 dubblerade, övergivna BRF-frontend/backend-processträd från upprepade `start.ps1`-omstarter) identifierades, klassificerades via projektets egen `ProcessIdentity.psm1` och stängdes PID-baserat - 0 aktiva processer/andra projekt påverkade, portar 3100/4100/5434 verifierat oförändrade. Rotorsak fastställd: `start.ps1` spawnar alltid en ny `-NoExit`-wrapper utan att stänga en äldre; `restart.ps1` (stop→start) undviker läckaget. Ny permanent regel i CLAUDE.md ("Process- och terminalstädning vid omstart"). Se DOKUMENTATION.md för fullständig slutrapport.

---

## SPRINT BRF-044 — Styrelse och kontaktuppgifter från årsredovisningar

**Status: Klar (2026-08-26). Skalade upp styrelseextraktionen från de 62 redan importerade årsredovisningarna - ett nytt "Namn Roll"-mönster utan skiljetecken plus en separat, strikt motor för delad styrelsekontakt. Ingen extern discovery (medvetet utanför scope).**

**Datamodellinventering (DEL 1):** Ingen ny modell behövdes - `BoardMember.documentId`/`reportingYear` (BRF-021B) var redan exakt den årssäkring sprinten efterfrågade, `BrfContact.category=BOARD_ROLE` redan rätt modell för en delad brevlåda.

**Nytt extraktionsmönster (DEL 5/6/16):** `extractNameThenRoleClauses()` för "Klas Pettersson Ordförande"-format. Byggt genom sex dry-run-iterationer mot hela 62-dokumentskorpusen innan aktivering (352 rena träffar, 0 kända falska positiva) - tre konkreta faror hittades och fixades under processen (global regex-flagga som defeatade versalkravet, organisationsnamn/tabellrubriker i namnfångsten, ett farligt tvåkolumns-tabellformat).

**Ny motor för delad styrelsekontakt (DEL 7):** `annual-report-contact-extractor.ts`. Ett första utkast gav 9 falska positiva mot hela korpusen (sifferrika ekonomiska nottabeller blandades ihop med en avlägsen "styrelsen"-fras) - löst med ett 80-teckens samlokaliseringsfönster + ISO-datummaskering + en uttrycklig förvaltar-/revisor-/valberedning-denylist. Resultat: 0 giltiga delade kontakter i hela korpusen (äkta nollresultat).

**Kritisk provenance-bugg hittad och fixad (under DEL 11):** `board-extraction.service.ts` delade tidigare EN `SourceReference` (byggd från dokumentets FÖRSTA sektion) mellan samtliga fynd - fynd från en SENARE sektion fick fel, missvisande evidensutdrag. Fixad genom att gruppera per unik (sida, evidenstext); samtliga 377 redan skrivna rader korrigerades i en omkörning.

**Skarp körning (DEL 9-10):** 377 (namn, roll)-observationer, 51/62 dokument, 45/62 med ordförande. Idempotens verifierad (andra körningen: 0 nya, 377 uppdaterade).

**Precisionsbenchmark (DEL 11):** 61 observationer manuellt granskade mot sina egna evidensutdrag - 60/61 KORREKT. Den enda felaktiga ("Ledamot Min", Brf Topasgården) kommer från den ÄLDRE, oförändrade delade per-segment-motorn, inte från BRF-044:s nya kod - samma motor gav även "Johannes Wikhede HSB" (organisationsnamn i namnfångsten), bekräftat live i webbläsaren.

**Täckning (DEL 12-13):** Aktuell masterdata (`documentId=null`) oförändrad: 4 BRF/2 ordförande/0 e-post/0 telefon. Nytt, separat mått "identifierat i årsredovisningar": 37 BRF/33 ordförande/0/0. Nytt fält `annualReportBoardFindings` + ett nytt KPI-kort på `/data-coverage`.

**Kod:** 24 nya permanenta tester + 1 stale, hårdkodat testvärde korrigerat (Kallkällan 9→22, en genuin dataförändring från DEL 9-10, ingen regression). 172 sviter/1834 tester gröna. `tsc`/ESLint rena. Live-verifierat i webbläsare mot HSB/Riksbyggen/självförvaltad BRF (samtliga tre mallfamiljer). 0 externa anrop, 0 kr. Se DOKUMENTATION.md för fullständig slutrapport och rekommendation för nästa steg (denylist-fix i den äldre motorn, mänsklig granskning av nya fynd).

---

## SPRINT BRF-043 — Datatäckning för årsredovisningar, styrelse och förvaltare

**Status: Klar (2026-08-26). Ny, samlad översiktssida `/data-coverage` (flyttad från `/documents/coverage`, matchar nu API-prefixet) med tre kategorier - årsredovisningar, styrelse/kontakt, förvaltare - kommunvis drill-down ner till enskild BRF.**

**Inventering (DEL 1):** Bekräftade att BRF-028/BRF-040A redan hade byggt exakt den efterfrågade "aggregerat först, drill-down på begäran"-arkitekturen för dokument och styrelse - återanvänd oförändrad. Enda genuina luckan: förvaltartäckning saknade en motsvarande beräkning.

**Ny förvaltartäckning (DEL 6):** `managing-agent-coverage.ts`/`ManagingAgentCoverageService`, spegling av `board-coverage.ts`. Håller strikt isär A) applicerad masterdata (`Brf.managingAgentId`) från B) dokumentfynd (oavsett granskningsstatus) - ett ogranskat fynd presenteras aldrig som säker masterdata. TECHNICAL-fynd räknas som giltigt fynd men kan aldrig bli applicerad koppling.

**Ny nationell KPI-summering (DEL 2):** `/data-coverage/summary` summerar de tre kategoriernas redan beräknade siffror - ingen ny täckningsberäkning, en (1) egen fråga för totalt dokumentantal.

**Frontend (DEL 7-11):** Tredje kategoriflik "Förvaltare", kompakt BRF-radformat ("Applicerad: X" / "Dokumentfynd: Y (typ) · Status: Z"), samma lazy-load/filter-bevarande mönster som redan etablerat.

**Kod:** 2 nya endpoints + 1 ny orkestrerande endpoint, 37 nya tester (13 unit + 4 integration + 2 för summeringen, plus regressionsskydd). 157+ sviter gröna (samma två redan dokumenterade, orelaterade, intermittenta flakiga tester). `tsc`/ESLint rena. Backend+frontend-build gröna. Live-verifierat mot Göteborg/Mölndal/Partille + Brf Topasgården (SBC-koppling bekräftat oförändrad). Ingen databas-/API-breaking change, inga schemaändringar. 0 externa anrop, 0 kr. Se DOKUMENTATION.md för fullständig slutrapport.

---

## SPRINT BRF-042 — Förvaltarmasterdata och säkrare apply

**Status: Klar (2026-08-26). Lade till Nabo och Bredablick Förvaltning i Sverige AB som riktiga `ManagingAgent`-rader (BRF-041B:s rekommenderade nästa steg), utan att röra någon apply-säkerhetsregel.**

**Masterdata:** 2 nya `ManagingAgent`-rader (idempotent `upsert`, samma idiom som Excel-importen redan använder) - `ManagingAgent`-antal 8→10. `CANONICAL_MANAGING_AGENTS` (import-sidan) utökad med båda namnen, framåtsyftande.

**Backfill:** 9 befintliga findings (8 Nabo, 1 Bredablick) fick `identifiedManagingAgentId` rättad via en riktad `updateMany()` - ENDAST denna derived FK ändrades, `proposedFields`/`correctedFields`/`verificationStatus` rördes aldrig. Idempotens bekräftad.

**Nya apply-kandidater:** 6 av de 9 backfyllda findings är typrelevanta (5 ECONOMIC + 1 BOTH) och blir apply-eligible så snart de godkänns - ingen auto-apply gjord. 3 förblir för alltid TECHNICAL, aldrig apply-eligible (regeln oförändrad).

**Regler oförändrade och regressionstestade:** ECONOMIC/BOTH/UNKNOWN apply-eligible, TECHNICAL aldrig; ingen `confirmOverwrite`; en annan redan satt `managingAgentId` blockerar; ingen auto-apply. Brf Topasgården → SBC (BRF-041B:s live-verifiering) bekräftat oförändrad.

**Kod:** 10 nya tester i `brf042-managing-agent-masterdata.integration.spec.ts` (kör den riktiga extraktionstjänsten mot verklig mönstertext för samtliga fem kanoniska namn + fyra apply-eligibility-tester mot de riktiga nya raderna). 157 sviter/1776 tester - 156/157 gröna (samma redan dokumenterade, orelaterade, intermittenta fulltextsökningsflakighet). Ingen schema-/API-/frontend-ändring. 0 externa anrop, 0 kr. Se DOKUMENTATION.md för fullständig slutrapport.

---

## SPRINT BRF-041B — Förvaltare: review, täckningsanalys och kontrollerad apply

**Status: Klar (2026-08-26). Gör `MANAGEMENT_COMPANY_MENTION` (BRF-041A) granskningsbar och byggde ett kontrollerat Extraction→Review→Apply-flöde till `Brf.managingAgentId`, efter att först ha verifierat att fältets semantik är entydig nog.**

**Täckningsanalys (20 dokument samplade från de 49 missarna):** 40 % (8/20) hade genuint ingen förvaltare nämnd i löptexten, 40 % (8/20) nämnde HSB/Riksbyggen bara indirekt (eget BRF-namn/avsnittsrubrik, aldrig en faktisk relationssats - korrekt att inte extrahera), 20 % (4/20) var en genuin parser-recallgräns (flattened tabellrad utan känd kortform i närheten). **Slutsats: ~80 % av 19,7 %-täckningen var en realistisk datagräns, endast ~20 % en adresserbar parserlucka.**

**Nytt mönster (TABLE_ROW_INLINE):** Samma etikett som TABLE_ROW men utan krav på radbrytning - kräver istället att en av de fyra kända kortformerna (HSB/Riksbyggen/SBC/Nabo) följer OMEDELBART efter etiketten. Ett löst första utkast (50 tecken gap) dry-run-testades mot HELA korpusen INNAN aktivering och avslöjade två konkreta faror (en marknadsföringsmening om Riksbyggen, en felaktig fångst av "HSB" efter att ha hoppat förbi det okända bolaget "Bredablick") - fixade genom strikt omedelbar ankring. Den omvända "Leverantör Avtal"-tabellen undersöktes och avfärdades medvetet - kolumnordningen är bevisat INSTABIL även inom samma BRF:s egna rapporter över åren.

**`Brf.managingAgentId`-semantik (kod-nivå bekräftad):** kommer enbart från Excel-grundimportens TYP-agnostiska kolumn, aldrig specifikt ekonomisk/teknisk. Entydigt nog för att inte utlösa sprintens STOPPVILLKOR - men motiverar en egen regel: endast ECONOMIC/BOTH/UNKNOWN-fynd är apply-eligible, TECHNICAL aldrig.

**Apply, EGEN dedikerad väg** (inte BRF-040s generella `apply-target-registry.ts` - värdet är en redan upplöst FK, inte ett `proposedFields`-skalärvärde): `evaluateManagingAgentApplyState()` är den delade sanningen för både review-UI och apply-endpoint. Fem blockeringsskäl (`NOT_APPROVED`/`TYPE_NOT_RELEVANT`/`UNMATCHED_MANAGING_AGENT` → 400, `MULTIPLE_MANAGING_AGENTS`/`DIFFERENT_AGENT_ALREADY_SET` → 409). Skapar ALDRIG en ny `ManagingAgent`-rad automatiskt.

**Täckning efter TABLE_ROW_INLINE:** 12/61 (19,7 %) → **19/62 dokument (~30,6 %)**, +12 findings, 0 regressioner.

**Kod:** Migration (`BrfFieldName.MANAGING_AGENT`) + ny `apply/managing-agent-apply.ts` + utökningar i `annual-report-findings.service.ts`/`.controller.ts`/`documents.service.ts` + frontend (`AnnualReportFindingsCard.tsx`, `documents/page.tsx`, `api.ts`). 20 nya tester. 156 sviter/1766 tester gröna. Backend/frontend-build gröna. Live-verifierat i webbläsare (godkänn+apply mot en riktig BRF, Brf.managingAgentId uppdaterades korrekt). 0 externa anrop, 0 kr. Se DOKUMENTATION.md för fullständig slutrapport och rekommendation för nästa steg.

---

## SPRINT BRF-041A — Förvaltare från årsredovisningar + visning på /documents

**Status: Klar (2026-08-26). Identifierar BRF:ens förvaltare (ekonomisk/teknisk) från årsredovisningstext, visar den på `/documents` med server-side filter och klickbar proveniens.**

**Återanvänd modell:** `ManagingAgent` (kanonisk entitet, 8 befintliga rader) för namnmatchning - INGEN parallell modell. `BrfContact.category=MANAGING_AGENT`/`ManagingAgentContactType` finns i schemat men har 0 rader i praktiken - inte en aktiv källa.

**Ny finding-typ:** `MANAGEMENT_COMPANY_MENTION` (additivt `FindingType`). `ExtractedFinding` fick `identifiedManagingAgentId` (mirrorar TV/bredbands `identifiedSupplierId` - läs-bar matchning, skapar aldrig en ny masterdata-rad) + `managementCompanyName` (queryable kanoniskt namn, krävs för server-side-filtrering).

**Fem extraktionsmönster**, samtliga verifierade mot RIKTIG dokumenttext: BITRADER, FORVALTARE_COMMA, BYTTES_TILL, AVTALET_MED, TABLE_ROW.

**Genuin, allvarlig bugg hittad och fixad:** TABLE_ROW:s `[^\n]+`-fångst antog en radbrytning som INTE fanns i de flesta dokument - svalde i värsta fall hela resten av dokumentet. Hittad genom att köra extraktionen mot den riktiga korpusen (inte bara handplockade enhetstester). Fixad med ett obligatoriskt `\n`-krav inom en kort, begränsad distans. Samtliga 26 korrupta findings raderades och regenererades rent (13 kvarstod, 100 % manuellt verifierade).

**Täckning (61 analyserade årsredovisningar):** 12 dokument (19,7 %), 10 unika BRF:er. Riksbyggen 8, Nabo 2, Bredablick 1, HSB 1, SBC 1.

**/documents:** Ny "Förvaltare"-kolumn ("Nabo (ek.) · HSB (tekn.)" eller "Ej identifierad") + server-side filter (HSB/Nabo/Riksbyggen/SBC/Övriga/Ej identifierad, Prisma-nästlade relationsfilter). Klickbar proveniens (sida + källutdrag).

**Kod:** Migration + ny `management-company-extractor.ts` + utökningar i `annual-report-extraction.service.ts`/`documents.service.ts`/`.dto.ts` + frontend (`documents/page.tsx`, `api.ts`). 27 nya tester. 155 sviter/1746 tester gröna. Backend/frontend-build gröna. 0 externa anrop, 0 kr. Se DOKUMENTATION.md för fullständig slutrapport och rekommendation för nästa steg.

---

## TILLÄGG BRF-040A — Datatäckning: interaktiv drill-down + styrelse-/kontaktuppgiftstäckning

**Status: Klar (2026-08-26). `/documents/coverage` ("Datatäckning") byggdes om till en kategoriväxlare (Dokument/Styrelse & kontakt) med expanderbara, lazy-laddade kommunrader ner till enskild BRF.**

**Genuint datafynd:** Ingen `BoardMember`-rad har NÅGONSIN haft e-post/telefon (0/29). `BrfContact` har kontaktuppgifter men uteslutande `category=BRF_GENERAL` (SCB:s allmänna föreningskontakt) - ingen `BOARD_ROLE`-data finns. Styrelsekontaktmåtten räknar därför medvetet ENDAST `BoardMember.email/phone` (den faktiska betydelsen av "styrelsens kontaktuppgift") och visar följaktligen 0 mot riktig data just nu - korrekt, inte en bugg.

**Scope:** "Aktuell styrelse" = `BoardMember` där `documentId=null` (samma etablerade definition som `brf-completeness.ts`).

**Backend:** Ny modul `data-coverage/` (`BoardCoverageService`, 2 frågor totalt oavsett kommunantal). `/data-coverage/documents` delegerar till den befintliga `DocumentCoverageService` (återanvänd). Ny drill-down-endpoint för dokumentkategorin tillagd i `document-coverage.ts`. Unika kontaktmått återanvänder BRF-021C:s `normalizeEmailForComparison`/`normalizePhoneForComparison`.

**Frontend:** Kategoriväxlare + kommun-/statusfilter + expanderbara rader (BRF-lista hämtas endast vid expansion). Nav-etikett "Dokumenttäckning" → "Datatäckning" (route oförändrad).

**Kod:** 26 nya tester (18 enhet + 3 integration + 5 drill-down-utökning). 153 sviter/1719 tester gröna. Backend/frontend-build gröna. 0 externa anrop, 0 kr. Se DOKUMENTATION.md för fullständig slutrapport.

---

## SPRINT BRF-040 — Kontrollerad Apply från godkända årsredovisningsfynd

**Status: Klar (2026-08-26). Extraction → Review → Apply, ALDRIG Extraction → Masterdata direkt. Inventerade vilka Brf-masterdatafält som faktiskt har en befintlig, entydig målmodell - svaret var ETT enda fält.**

**DEL 1 (avgörande upptäckt):** Av samtliga föreslagna kandidatfält (fastighetsbeteckning/lägenheter/lokaler/bostadsyta/lokalyta/totalyta) har ENDAST `apartmentCountTotal` → `Brf.apartmentCount` en befintlig Brf-kolumn. Övriga saknar en Brf-kolumn HELT - ingen ny kolumn skapades för att "få apply att fungera" (uppdragets uttryckliga förbud). Rapporterade istället "ingen lämplig target ännu".

**Eligibility/konflikt/precedence:** Endast VERIFIED/CORRECTED-fynd kan appliceras. Andra APPROVED/CORRECTED-fynd med ETT ANNAT värde för samma mål stoppar applyn (409, ingen automatisk vinnare). Befintlig, icke-null Brf-masterdata skyddas (409, kräver `confirmOverwrite`) - ett identiskt värde blockerar aldrig.

**Proveniens/audit:** Återanvänder `Source`/`SourceReference`/`BrfFieldEvidence` (samma mönster som `bolagsverket/apply/`). Ny, egen append-only-tabell `ExtractedFindingApply` loggar apply-HÄNDELSEN (findingId/målfält/gammalt-nytt värde), med en databasnivå-unikhetsspärr `(findingId, targetField)` för idempotens.

**Arkitekturlärdom:** Ett GODKÄNT fynd ger `BrfFieldEvidence.dataQuality=INFERRED` (samma princip som BRF-025B), ett KORRIGERAT fynd ger `VERIFIED` (en människa läste faktiskt källan) - en genuin, motiverad skillnad.

**Formella arkitekturbeslut (STOPPVILLKOR utlösta, inga nya modeller byggda):** Årsberoende ekonomiska nyckeltal stannar som `ExtractedFinding` (ingen årsbunden statistikmodell finns). Lån har ingen apply-väg (ingen `Loan`-modell finns). `propertyDesignation` är aldrig apply-eligible (ingen Brf-kolumn alls - BRF-038:s flerfastighetsproblem blir därmed automatiskt moot).

**Live-verifiering (genuint fynd):** Brf Blåvalen 1:s apply blockerades korrekt av precedence-spärren (Brf.apartmentCount redan 257, fyndet angav 262) - en organisk, verklig bekräftelse att skyddet fungerar. Ingen av de 213 BRF:erna hade både ett apartmentCountTotal-fynd OCH ett null apartmentCount, så happy-pathen (lyckad skrivning) demonstrerades bara mot testfixturer, inte live.

**Kod:** Ny migration + `BrfFieldName.APARTMENT_COUNT` + `ExtractedFindingApply`-tabell. Nya filer `apply/apply-target-registry.ts`, `dto/apply-finding.dto.ts`. `annual-report-findings.service/controller.ts` utökade. Frontend (`AnnualReportFindingsCard.tsx`, `api.ts`) utökad med en `ApplyControl`. 14 nya tester (A-K + tillägg). 151 sviter/1696 tester gröna. Backend/frontend-build gröna. 0 externa anrop, 0 kr. Se DOKUMENTATION.md för fullständig slutrapport och rekommendation för BRF-041.

---

## SPRINT BRF-039 — Review, godkännande och korrigering av strukturerade årsredovisningsfynd

**Status: Klar (2026-08-26). Byggde godkänn/avvisa/korrigera direkt i den befintliga `AnnualReportFindingsCard` för PROPERTY_FACTS/KEY_METRICS/LOAN_DEBT-fynd. Skriver ALDRIG till Brf/Supplier/Agreement/PriceRecord - detta är granskning, inte auto-apply mot masterdata.**

**Skonaren-fallet (BRF-038 DEL F) slutgiltigt löst:** Verifierat mot dokumentets EGEN Resultaträkning (sida 8, Not 10: 956 052 + -932 158 = 23 894 kr) att flerårsöversiktens "24 414 1 969 3 392 3 951" faktiskt är fem separata tkr-värden, inte en sammanslagen "24414". Ingen generell parserändring gjord (rotorsaken är genuint tvetydig utan kolumnpositionsdata) - löst via den nya korrigeringsmekanismen: fyndet satt CORRECTED, `correctedFields={resultAfterFinancialItemsKr:23894, resultUnit:"kr"}`, originalvärdet (24 414 000 kr) kvarstår oförändrat.

**Granskningsmodell:** Återanvänder `ExtractedFinding.verificationStatus` (befintlig, delad med TV/bredband), utökat med det nya enum-värdet CORRECTED + två nya kolumner (`correctedFields`, `reviewComment`) för nuvarande tillstånd. Ny, append-only audit-tabell `ExtractedFindingReview` (samma Evidence-mönster som `BrfCandidateEvidence`) - EN rad per granskningsåtgärd, status FÖRE/EFTER. INGEN tung versions-/eventsourcing-modell.

**API:** `PATCH /annual-report-findings/:id/review` (`action: approve|reject|correct`), server-validerad mot en sluten lista, `correctedFields` validerad mot ett per-fyndtyp fältnamn-allowlist. `reviewedById` sätts aldrig fejkat (autentisering fortfarande inte byggd).

**UI:** Diskreta ✓/✕/✎-kontroller PER observation i `AnnualReportFindingsCard.tsx` (inte en ny sida), inline korrigeringsformulär, klientfilter (Alla/Ogranskade/Godkända/Korrigerade/Avvisade). Varje observation - även vid en motstridighet (HSB Betel) eller en förenings 2:a/3:e fastighet (HSB Blåsut) - granskas oberoende; systemet väljer aldrig automatiskt en vinnare. Verifierat live mot 6 verkliga BRF:er.

**Kod:** Ny migration (`VerificationStatus.CORRECTED` + `ExtractedFinding.correctedFields/reviewComment` + tabellen `extracted_finding_review`), ny `dto/review-finding.dto.ts`, `annual-report-findings.service.ts`/`.controller.ts` utökade, frontend (`AnnualReportFindingsCard.tsx`, `api.ts`) utökad. 11 nya integrationstester (A-J, samtliga uppdragets scenarier). 112 tester/8 sviter gröna i `annual-report`-modulen. `tsc`/ESLint rena. 0 externa anrop, 0 kr. Se DOKUMENTATION.md för fullständig slutrapport och rekommendation för BRF-040.

---

## SPRINT BRF-038 — Datakorrigering + HSB/flerfastighetsanalys

**Status: Klar (2026-08-26). Säkerställde korrekt lagrad data efter BRF-037:s fynd, byggde en dedikerad tabellmedveten parser för HSB:s tomträttsmall, och löste flerfastighetsproblemet - allt UTAN schemaändring.**

**De 12 äldre problemfynden:** 9/12 var redan lösta som sidoeffekt av BRF-037:s egen regenerering. 3 återstod (Brf Kolumbus×2, Brf Fältspaten×1) - verifierade mot källtext, klassificerade SAFE_TO_REGENERATE, regenererade via befintlig pipeline. Global audit hittade 1 ytterligare misstänkt fall (Skonaren, se nedan).

**HSB-tomträttsmallen:** Tabellstrukturen ("Antal\|Benämning\|Total yta m²") fastställd genom att läsa riktig text i samtliga 11 påverkade dokument och verifiera mot varje dokuments EGEN kontrollsumma. Byggde en dedikerad parser med aktiv kontrollsummespärr (kasserar hela tolkningen om summan inte stämmer). **11/11 korrekta, 100 % manuellt verifierat.**

**Flerfastighetsföreningar:** 27/61 (44 %) av alla importerade årsredovisningar beskriver FLER ÄN EN fastighet - 18 unika BRF:er. Löst UTAN ny datamodell (bekräftat att `ExtractedFinding` redan stödjer flera findings per sida - begränsningen låg bara i service-lagrets dedup-nyckel). Varje ytterligare fastighet får nu en egen finding med egen provenance.

**shrinkToPlausible-audit (viktigt fynd):** Bevisat att mekanismen KAN släppa igenom ett plausibelt men osäkert värde under sin ceiling (Skonaren, 24 414 000 kr) - per uppdragets egen regel lämnades detta MEDVETET orört/oåtgärdat och rapporterat separat, ingen godtycklig extra krympning gjordes.

**Kod:** 3 ändrade filer (`property-facts-extractor.ts`, `annual-report-extraction.service.ts`, `annual-report-findings.service.ts`) + frontend (`AnnualReportFindingsCard.tsx`, `api.ts`). 5 nya tester. 149 sviter/1671 tester - 1 test bekräftat pre-existerande flaxigt (orelaterat, passerar isolerat). Backend/frontend-build gröna. 0 externa anrop, 0 kr. Se DOKUMENTATION.md för fullständig slutrapport och rekommendation för BRF-039.

---

## SPRINT BRF-037 — Breddbenchmark av årsredovisningspipeline

**Status: Klar (2026-08-25). Testade BRF-034/035/036:s extraktionspipeline mot en ny, 32-dokuments benchmarkpopulation (Göteborg, varierad mellan HSB/Riksbyggen/egenförvaltat) - INGEN ny funktionalitet, ren precision/täcknings-verifiering plus en bevisad, säker fix.**

**Population:** 39 av 40 möjliga kandidater (taket nått ärligt - stoppade istället för att sänka konfidenskravet), 32 importerade (7 misslyckade: 6 robots.txt-blockerade hos HSB/Ankaret, 1 död länk).

**Precision (50-finding stratifierat stickprov):** Sjönk märkbart mot BRF-034/035/036:s rapporterade 100 % - men samtliga fel spårades till EN ny mallvariant (HSB:s "Antal\|Benämning\|Total yta"-tomträttstabell, ≥4 dokument) + EN saknad spärr, inte diffus brist.

**Katastrofal bugg hittad och fixad:** `RESULT_PATTERNS` i `key-metrics-extractor.ts` saknade en rimlighetsspärr - gav belopp som -77,7 MILJARDER kr på Resultaträkning-sidor med kolumnsammanslagning. Fixad med samma `shrinkToPlausible()`-mönster som redan används i resten av modulen. **Regressionskontroll avslöjade att bugen redan fanns dold i 12 tidigare fynd**, inklusive i den ursprungliga 23-dokumentskorpusen (t.ex. Brf Kolumbus -729 miljarder kr) - aldrig fångad av tidigare sprintars manuella stickprov. Dessa 12 rördes INTE (utanför denna sprints låsta scope) - stark rekommendation till BRF-038 att regenerera hela korpusen.

**Ny, dokumenterad (INTE åtgärdad) systematisk lucka:** HSB:s tomträtts-tabellformat kräver en tabellmedveten parserstrategi, inte en regexfix - STOPPVILLKOR utlöst, rekommenderas som egen BRF-038-sprint.

**Kod:** 1 ändrad fil (`key-metrics-extractor.ts`), 3 nya regressionstester. 149 sviter/1662 tester gröna. Backend-build grön. 0 externa betalda anrop, 0 kr. Se DOKUMENTATION.md för fullständig slutrapport och rekommendation för BRF-038.

---

## SPRINT BRF-036 — Årsredovisningsdata: review-UI + sista strukturerade luckorna

**Status: Klar (2026-08-25). Minimal, READ-ONLY granskningsvy för BRF-034/035:s strukturerade årsredovisningsfynd på BRF-detaljsidan + två sista extraktionsluckor täppta.**

**Arkitekturbeslut:** `/tv-broadband-findings` återanvänds OFÖRÄNDRAD för TV/bredband-delen av vyn; en ny, liten `annual-report-findings`-controller/service (samma svarsform som TV/bredbands `toFindingResponse`) byggd för PROPERTY_FACTS/KEY_METRICS/LOAN_DEBT - ingen parallell finding-arkitektur. Provenance återanvänder den redan befintliga `/documents/[id]?page=N` - ingen ny PDF-visare byggd. `AnnualReportExtractionService` (fanns sedan BRF-034) fick sin första riktiga NestJS-modul/DI-registrering.

**Asterisk-fix:** Riksbyggen Göteborgshus 14-mallens `"Resultat efter finansiella poster* 3 381 …"` missades pga en asterisk direkt efter etiketten. Minsta möjliga regel (`\*?` i Resultat-mönstren, INTE i Soliditet som har en egen, fortsatt obekräftad variant). resultAfterFinancialItemsKr för dokumentet: `undefined` → `3 381 000` kr. Inga tidigare korrekta värden påverkade.

**Per-lånebelopp:** `LoanLine.principalAmountKr` - verifierat mot hela 23-dokumentskorpusen (51 lånerader, 8 dokument). Två genuina kolumnsammanslagningsbuggar hittades och fixades UNDER verifieringen (Brf Kolumbus: "426 250 503 750" → felaktigt 426 miljoner; HSB Lilla Le: "620 700" → felaktigt 620700) - löst med en spärr som kasserar (aldrig delar upp/gissar) ett belopp som överstiger notens EGEN totalsumma. Känd, kvarstående, transparent visad lucka: ett ensamt lånebelopp (nästan återbetalat lån) kan i sällsynta fall vara föregående års skuld, inte innevarande års (Grimberget: 2903 kr-avvikelse).

**Regenerering:** Upptäckt att befintliga, redan persisterade fynd INTE automatiskt fick de nya fixarna (dedup hoppar över befintliga sid-nycklar). 76 gamla fynd raderade och extraktionen kört två gånger: körning 1 = 76 nya, körning 2 = 0 nya/76 dubbletter (idempotent). TV/bredband (85 fynd) bekräftat opåverkat.

**Review-UI:** Ny komponent `AnnualReportFindingsCard.tsx` på `/brf/[id]`. Årsväljare (default = senaste år). Fastighet/Ekonomi/Lån visas endast med data, enhetlig svensk formatering. Lån: tabell + explicit "summa enligt not" vs "summerat av lånerader", avvikelse ALDRIG dold. DERIVED-värden visuellt avskilda i eget "Beräknat"-fält. **Konflikter** (flera skilda värden för samma fält/år, t.ex. HSB Betel -477000 vs -332918 kr) visas med ⚠-badge och ALLA värden synliga - ingen automatisk vinnare. Varje värde har klickbar proveniens (dokument/sida/år, källutdrag i tooltip). TV/bredband visas separat med neutral terminologi ("textfynd", inte "avtal"). Ingen godkänn/redigera-funktionalitet (medvetet, nästa sprint).

**Verifiering:** Live-testad i webbläsare mot 5 riktiga BRF-kategorier (rikt dataset, lånedata i båda varianterna, TV/bredband-textfynd, det historiska HSB Betel-konfliktfallet, tomt-tillstånd) - samtliga korrekta, 0 konsolfel. Provenance-länk bekräftat fungerande.

**Kod:** 3 nya backendfiler (`annual-report-findings.service/controller/module.ts`), 1 ny frontendkomponent, `lib/api.ts` utökad, `loan-extractor.ts`/`key-metrics-extractor.ts` ändrade. 5 nya tester. 149 sviter/1659 tester gröna. Backend- och frontend-build gröna. 0 externa anrop, 0 kr. Se DOKUMENTATION.md för fullständig slutrapport och rekommendation för BRF-037.

---

## SPRINT BRF-035 — Årsredovisningsextraktion 2.0: kvalitet, täckning och normalisering

**Status: Klar (2026-08-25). Kvalitetssprint på BRF-034:s pipeline - samma 23 låsta dokument, ingen ny discovery, ingen review-UI.**

**tkr-fixen:** Rotorsaken var att tkr-enheten ofta står som en fristående TABELLRUBRIK en bit före Resultat-raden (tre olika verkliga formuleringar bekräftade), inte alltid klistrad på raden själv. Löst med ett 500-tecken bakåtsökningsfönster. Samtliga fyra bekräftade felvärden (t.ex. -645 istället för -645000) korrigerade.

**Basfakta breddad:** propertyDesignation-täckning **10/23 → 20/23** genom fyra nya, verkligt observerade mönster (äger/innehar tomträtten till fastigheten X; N byggnader med M lägenheter; N lägenheter (upplåtna med bostadsrätt) AREA; Antal lokaler N / Total bostadsarea/lokalarea). En `'i'`-flagg-regression hittades och fixades under kalibreringen (lät ett gement ord glida in i fastighetsbeteckningen).

**DERIVED sparande/m²:** Formeln fastställdes genom att läsa identisk förklarande text i tre oberoende mallar - korrekt implementerad, men **0/23 dokument fick en DERIVED-observation** eftersom en av de tre nödvändiga termerna ("kostnadsfört planerat underhåll") nästan aldrig är en egen, otvetydig siffra i korpusen. Ärligt rapporterat resultat, ingen ofullständig/gissad beräkning skriven.

**Långivarnormalisering:** Endast "Stadshypotek ab"/"Stadshypotek" visade sig variera av 6 långivare i 51 lånerader - normaliserat med originalsträngen bevarad i nytt fält `lenderOriginal`.

**TV/bredband-kvalitet (read-only):** 75 observationer, 0 leverantörskandidater - årsredovisningarnas TV/bredband-omnämnanden är nästan uteslutande kostnadsrader i noter, inte avtalsprosa. Databasen har endast 1 `Supplier`-rad, så leverantörsmatchning är strukturellt begränsat oavsett extraktionskvalitet.

**Idempotens och precision:** Regenerering (63 gamla findings raderade → 76 nya) kört två gånger i rad - andra körningen gav 0 nya/76 dubbletter (fullt idempotent). Breddat manuellt stickprov: **40/40 korrekta** (basfakta 19/19, nyckeltal 9/9 inkl. brutet räkenskapsår, lån 12/12). En genuin källdokumentavvikelse upptäckt (HSB Betel: flerårsöversikt vs resultaträkning skiljer ~144 000 kr) - korrekt flaggad som konflikt, bekräftat INTE en extraktionsbugg.

**Kod:** 1 ny fil (`derived-savings.ts` + test), 4 ändrade extraktions-/servicefiler, delade talhjälpfunktioner flyttade till `annual-report-number-format.ts`. 20 nya/ändrade tester. Fullständig backend-svit grön. 0 externa anrop, 0 kr. Se DOKUMENTATION.md för fullständig slutrapport och rekommendation för BRF-036.

---

## SPRINT BRF-034 — Strukturerad dataextraktion från årsredovisningar: benchmark och grundpipeline

**Status: Klar (2026-08-25). Första sprinten som extraherar strukturerad BRF-information (basfakta/ekonomi/lån/TV-bredband) ur redan importerade årsredovisningar. Ren extraktion+benchmark, ingen auto-apply mot Brf/Agreement/PriceRecord/Supplier.**

**Arkitekturbeslut:** `ExtractedFinding` (TV/bredband-modellen från BRF-025B) återanvänds genom en modest, additiv `FindingType`-utökning (3 nya värden: `PROPERTY_FACTS_MENTION`/`KEY_METRICS_MENTION`/`LOAN_DEBT_MENTION`) - ingen ny tabell, ingen parallell arkitektur. Ingen review-UI byggd (ingen fanns för NÅGON finding-typ sedan tidigare) - benchmarkrapporten är leveransen, UI rekommenderas för en framtida sprint.

**Ny modul `src/annual-report-extraction/`:** tre deterministiska, regexbaserade extraktorer (fastighetsfakta/nyckeltal/lån), kalibrerade mot riktig text från tre olika BRF-mallar. Två genuina buggar hittades och åtgärdades under kalibreringen (flerårsöversikt-tal som slogs ihop felaktigt; "Summa"-tvetydighet mellan olika noter) - båda med regressionstest.

**Benchmark (23 låsta BRF-030-dokument):** 63 nya basfakta/ekonomi/lån-findings + 75 nya TV/bredband-findings (befintlig, oförändrad pipeline) = 138 totalt. Täckning: Resultat 91%, Soliditet 74%, Årsavgift/Skuldsättning per kvm 65%, Fastighetsbeteckning 43%, lägenhets-/ytfakta 17-35%. 51 lånerader/6 unika långivare extraherade. 8/23 dokument visar en korrekt FLAGGAD (aldrig tyst sammanslagen) konflikt mellan flerårsöversiktens avrundade resultatvärde och det exakta - ett känt tkr-detekteringsgap. Manuellt stickprov (22 värden, Grimberget + 3 värden Barometern) - samtliga korrekta.

**Kod:** 9 nya filer (0 befintliga ändrade), 1 additiv migration. 11 nya tester. 148 sviter/1633 tester gröna (+11). 0 externa anrop, 0 kr. Se DOKUMENTATION.md för fullständig slutrapport och rekommendation för BRF-035.

---

## SPRINT BRF-033 — Robust dokumenttolkning: räkenskapsår + OCR-fallback

**Status: Klar (2026-08-25). Åtgärdade BRF-032:s verifierade svaghet i årstolkningen och kopplade befintlig OCR (BRF-021B2) till dokumentgranskningen, utan att försämra invarianten HIGH/VERY_HIGH utan evidens = 0.**

**Räkenskapsår:** Ny precedens i `buildPdfTextEvidence()`: explicit räkenskapsperiod (`ÅÅÅÅ-MM-DD – ÅÅÅÅ-MM-DD`) > rubriksignal ("Verksamhetsberättelse ÅRTAL") > `suggestedFiscalYear` > den gamla "sista lösa årtalet"-heuristiken (oförändrad sista utväg). Brutet räkenskapsår hanteras oförändrat (startårskonventionen). Ny `yearConflict`-observabilitet i `PdfIdentityResult` när ett textfynd skiljer sig från `suggestedFiscalYear` - ingen datamodellsändring. 14 nya regressionstester (A-F + kompletterande).

**OCR-fallback:** Återanvänder EXAKT `rasterizePdfPages()` + `OcrEngine` (samma motor som BRF-021B2), helt i minnet, ingen ny pipeline. Triggas i `PdfIdentityInspector.inspect()` endast när `classifyTextLayerQuality()` (samma bedömning som redan avgör `OCR_REQUIRED` vid import) klassar texten som otillräcklig. Verifierat end-to-end med riktig OCR mot en syntetisk skannad PDF.

**Återprocessning:** Brf Grimberget 2021: OCR gav 2966 tecken, org.nr+namn+typ+år bekräftade, **confidence LOW → VERY_HIGH, klassad SÄKER**. Brf Linnégatan 41-45 2023: OCR gav bara 24 tecken - källdokumentets JBIG2-komprimerade bilder kan inte avkodas av nuvarande rastrering, en genuin teknisk gräns - **förblir LOW, fortsatt OSÄKER**. Ingen import gjord.

**Regression:** De 14 EJ HÄMTBAR-kandidaterna verifierat orörda. Full DB-inventering: **HIGH utan evidens = 0, VERY_HIGH utan evidens = 0** (invarianten bevarad). 0 externa sökanrop, 0 kr. 145 sviter/1622 tester gröna (+13). Se DOKUMENTATION.md för fullständig slutrapport och rekommendation för BRF-034.

---

## SPRINT BRF-032 — Riktad återverifiering av osäkra dokumentkandidater

**Status: Klar (2026-08-25). BRF-031:s uppföljning - städade den historiska kandidatbasen (20 unika kandidater: 16 HIGH/VERY_HIGH utan evidens + 12 OSÄKRA från BRF-030, dedupade, + Kallkällan-särfallet). Ingen ny discovery - endast riktad omhämtning av redan kända `sourceUrl` via den befintliga `PdfIdentityInspector.inspect()`-vägen (robots.txt + SafeHttpClient + PDF-validering + NUL-byte-fixad extraktion).**

**Resultat:** 5/19 lyckade hämtningar, 14/19 misslyckade (13 robots.txt-blockerade på källans egna sidor - hsb.se/brfankaret.se/hemma.sbc.se, 1 död länk). Klassificering: **SÄKER 3, DUBBLETT 0, FELAKTIG 0, FORTSATT OSÄKER 2, EJ HÄMTBAR 14.** De 3 SÄKER-kandidaterna löste samtidigt BRF-030/031:s tre "årskonflikter" - alla visade sig vara falska larm orsakade av en känd svaghet i den automatiska årtalsheuristiken (fångar framåtblickande textmeningar, inte räkenskapsåret) - `suggestedFiscalYear` var korrekt hela tiden. Kallkällan: `identityConfidence` korrigerad HIGH → LOW enligt oförändrad, befintlig scoringlogik (ingen specialregel).

**Full DB-inventering efteråt:** **HIGH utan evidens 6 → 0. VERY_HIGH utan evidens 10 → 0.** Målet uppnått för samtliga 558 kandidater i databasen. Ny återanvändbar metod `DocumentDiscoveryService.reconcileCandidateEvidence()` (samma transaktionsmönster som BRF-031). Ingen import gjord (kravet i uppdraget) - samtliga icke-importerade kandidater kvarstår PENDING. 0 externa sökanrop, 0 kr. 145 sviter/1609 tester gröna (+2). Se DOKUMENTATION.md för fullständig kandidat-för-kandidat-redovisning och rekommendation för BRF-033.

---

## SPRINT BRF-031 — Dokumentpipeline: evidensintegritet och extraction-status

**Status: Klar (2026-08-25). Ren integritetssprint (ingen ny discovery, ingen massimport) - åtgärdade BRF-030:s två dataintegritetsfynd. Rotorsak 1 (evidenslucka): `DocumentCandidate` + `DocumentCandidateEvidence` skrevs som TVÅ separata, icke-transaktionella Prisma-anrop på tre ställen (`upsertCandidate()`, `addManualCandidate()` i `document-discovery.service.ts`, samt ett tredje, tidigare odokumenterat ställe i `board-contact.service.ts`). Fixat med `prisma.$transaction` på alla tre - antingen skrivs kandidat+evidens atomiskt eller rullas hela operationen tillbaka. 5 nya integrationstester bevisar invarianten (inkl. ett direkt bevis att en simulerad evidensskrivningsfel lämnar noll spår av kandidatraden).**

**Full DB-inventering:** 558 kandidater totalt, 71 utan evidens (10 VERY_HIGH, 7 HIGH, 54 LOW - LOW-utan-evidens bekräftat avsiktligt/tillåtet). Av de 17 HIGH/VERY_HIGH-utan-evidens kunde exakt **1** (HSB Brf Kallkällan i Göteborg, redan importerad) rekonstrueras deterministiskt från redan lagrad text - avslöjade en ärlig avvikelse (rekonstruerad evidens stöder bara LOW, lagrad confidence är HIGH), evidens skrevs men **confidence ändrades INTE automatiskt** - flaggat för manuell granskning. Övriga 16 kräver en ny extern hämtning (utanför scope) och lämnades orörda.

**Rotorsak 2 (`EXTRACTION_FAILED` trots läsbar text):** Postgres `22021` - en trasig inbäddad font fick pdfjs avkoda enstaka NUL-byte (U+0000) mitt i texten; Postgres `text`-kolumner kan aldrig lagra NUL-byte, vilket kraschade den icke-transaktionella per-sida-loopen och lämnade läsbar text från tidigare sidor men ett svalt, dolt fel. Fixat vid källan (`stripNulBytes()` i `pdf-text-extractor.ts`). De 7 verkliga BRF-030-dokumenten reprocessade med samma, redan befintliga `extractAndStore()` - samtliga 7 gick `EXTRACTION_FAILED`→`TEXT_EXTRACTED` med korrekt `pageCount`. Samtliga 23 BRF-030-dokument visar nu `TEXT_EXTRACTED` (100 % `DocumentText`-täckning, 0 `ExtractedFinding` - oförändrat, separat steg).

**De 12 OSÄKRA kandidaterna omgranskade** med den reparerade logiken (ingen ny discovery): samtliga 12 kvarstår OSÄKER (9 saknar rekonstruerbar grund, 3 har en genuin årskonflikt som kräver mänsklig granskning). Ingen import gjord.

**Tester:** 145 sviter/1607 tester gröna (+8: 5 atomicitet + 3 NUL-byte). `tsc`/eslint rena på samtliga 5 ändrade filer. Ett fynd flaggat men EJ åtgärdat (utanför scope): 893 pre-existerande lintfel i orelaterade filer (`search-query-builder.ts` m.fl.) - rekommenderas som egen städsprint. Se DOKUMENTATION.md för fullständig slutrapport.

---

## SPRINT BRF-030 — Kontrollerad review och import av prioriterade årsredovisningar

**Status: Klar (2026-08-25). Första sprinten som importerar verkliga dokument från discovery-kandidater. Budget-preflight-fix: ny `estimateCombinedBatchCost()` summerar Steg 2+4+BRF-026B mot en budget innan körning (åtgärdar BRF-029:s överskridande), 3 nya tester. Topprioritetskön (37 kandidater/26 BRF) verifierad manuellt mot befintlig evidens (inga nya externa anrop) - en systematisk genomgång av `DocumentCandidateEvidence` avslöjade att ~9 HIGH/VERY_HIGH-kandidater saknade evidensrader helt (en genuin, icke-transaktionell skrivlucka i `upsertCandidate()`, dokumenterad men ej fixad denna sprint) och 3 hade en genuin årskonflikt mellan `suggestedFiscalYear` och den faktiska `DOCUMENT_YEAR_MATCH`-evidensen. Slutlig klassificering: **SÄKER 25, DUBBLETT 0, FELAKTIG 0, OSÄKER 12.**

**Import:** 25 SÄKER-kandidater godkända via exakt befintlig `POST /document-candidates/:id/approve` - **23 importerade**, 2 blockerade korrekt av befintlig robots.txt-spärr (status `FAILED`, ej kvarhängande `PENDING`). **Coverage Göteborg: verifierad årsredovisning 5 → 20 BRF (3,1 % → 12,4 %), en fyrdubbling.** Dokumentpipeline: 16/23 `TEXT_EXTRACTED`, 7/23 `EXTRACTION_FAILED` (men med verklig extraherad text - oförklarad anomali, ej utredd), 0 `ExtractedFinding` (TV/bredband-extraktion är separat, ej auto-triggad). BRF-026B (HSB/Riksbyggen) dokumenterad **PAUSAD** i CLAUDE.md (0/9 träffar sammanlagt). Ingen ny discovery kördes. 145 sviter/1599 tester gröna. Se DOKUMENTATION.md för fullständig kandidat-för-kandidat-redovisning.

---

## SPRINT BRF-029 — Kontrollerad dokumentdiscovery för samtliga återstående Göteborgs-BRF

**Status: Klar (2026-08-25). Kört den redan verifierade discovery-kedjan (oförändrad) mot 124 tidigare helt okörda Göteborgs-BRF:er i tre batchar. Resultat: 75 nya kandidater, 52 unika BRF, 73 ANNUAL_REPORT/2 MANAGEMENT_REPORT. Årsfördelning 2025/2024/2023/2022/äldre: 7/4/17/16/21 kandidater (7/4/17/16/18 unika BRF). Källor 100 % relevanta denna gång (BRF_WEBSITE 45, SEARCH 30, ingen BYLAWS-brus). 72 av 124 fick fortfarande ingen kandidat. 0 tekniska fel, 0 identitetskonflikter.**

**Budget överskreds något - 15,55 kr mot ett tak på 15 kr (0,55 kr över).** Rotorsak: Steg 2 (webbplatssökning) kostade 4,55 kr totalt eftersom denna BRF-population (till skillnad från BRF-027:s pilot) hade betydligt fler utan känd webbadress - detta kostnadsestimerades inte separat inför varje batch. BRF-026B (HSB/Riksbyggen) hoppades medvetet över för batch 2/3 (42 BRF) av budgetskäl, rimligt givet 0/9 träffar sammanlagt sedan BRF-027. Körningen stoppades kontrollerat vid upptäckt av överskridandet - inga fler externa anrop gjordes.

**Topprioriterad review-kö** (Göteborg + ANNUAL_REPORT + 2025/2024 + HIGH/VERY_HIGH + PENDING, via BRF-028:s befintliga filter): **37 kandidater, 26 unika BRF** (kumulativt). `/documents/coverage` Göteborg: verifierad täckning oförändrad 3,1 % (ingen import gjord, per uppdraget) - pending-endast 27→78, saknar helt 129→78. Potentiell täckningsgrad om topprioritetskön godkänns: ~19,3 %.

**Ingen kod ändrad.** Ingen import/bulk-godkännande gjord. Se DOKUMENTATION.md för fullständig batch-för-batch-redovisning och rekommendation för BRF-030 (review/import-strategi).

---

## SPRINT BRF-028 — Dokumentkandidater: kvalitet, review och täckningsöversikt

**Status: Klar (2026-08-25). Ingen ny extern discovery - kvalitetsanalys av BRF-027:s 263 kandidater + två UI-tillägg. Klassificering (befintlig metadata): 162/263 (61,6 %) redan typade ANNUAL_REPORT, men bara 53 av dessa (33 %) faller inom prioritetsfönstret 2025-2022 - resten är äldre arkivårgångar (lokal webbcrawl hämtar hela BRF:ens historik, inte bara senaste åren). 23 kandidater är "topprioritet" (HIGH/VERY_HIGH + ANNUAL_REPORT + 2025/2024), spridda över 15 av 20 BRF:er. Precision per källa: SEARCH (Brave-fallback) 100 %, BRF_WEBSITE (lokal crawl, dominerande volym) 63,9 %, SBC-connector 17,6 %. Ingen filtrering ändrad - endast analyserad.**

**Review-UI (`/documents/candidates`):** utökad med fem nya filter (kommun, dokumenttyp, år, identitetsnivå, källa) ovanpå den redan befintliga `brfId`/`status`-filtreringen - samma mönster, ingen ombyggnad.

**Ny sida `/documents/coverage`:** kommun-/översiktsnivå-täckning (BRF totalt / verifierad / pending-endast / saknar helt / täckningsgrad % / per år 2025-2022 / förvaltningsberättelse), batchad (3 frågor totalt, ingen per-kommun-loop, samma princip som BRF-019B). En PENDING-kandidat räknas ALDRIG som täckning - egen, tydligt separat räknare (5 nya enhetstester verifierar detta). Kommunnamn länkar vidare till `/brfs?municipality=...` (ny liten URL-param-koppling, samma mönster som BRF-021D:s `workFilters`).

**Prognos för full Göteborgskörning (EJ genomförd):** extrapolerat från piloten till resterande 136 BRF: ~207 externa anrop, ~10-12 kr, ~1 400 nya kandidater (hög varians - skevt fördelat), ~109 BRF med minst en kandidat, ~82 BRF med en topprioriterad 2025/2024-kandidat.

**Tester:** 145 sviter/1596 tester - 1 flakigt (orelaterat, orört av denna sprint) test i full körning, 24/24 grönt isolerat. `tsc`/`eslint`/`build` (26 routes) rena. Se DOKUMENTATION.md för fullständiga detaljer och rekommendation (kör Göteborg vs. förbättra precision först).

---

## SPRINT BRF-027 — Dokumenttäckning och kontrollerad insamling av årsredovisningar/förvaltningsberättelser

**Status: Klar (2026-08-25). Ren inventerings-/verifieringssprint + EN kontrollerad pilot - ingen ny kod. Faktisk dokumenttäckning (DB): 213 BRF totalt, endast 7 (3,3 %) har någon årsredovisning, 0 har förvaltningsberättelse, 206 (96,7 %) saknar dokument helt. Coverage-matris (`document-coverage.ts`), årsprioritet/early-stop (`selectActiveSearchTargets`) och källordning (Steg 2 webbplats → Steg 3 lokal crawl gratis → BRF-026B HSB/Riksbyggen → Steg 4 Brave-fallback) verifierade som redan korrekt implementerade - INGET byggdes om. Kontrollpanelen (`/settings`) och per-BRF-täckningsvyn (`DocumentCoverageWidget`) verifierade som redan fullständiga.**

**Pilot (25 Göteborgs-BRF:er, blandad status):** Steg 3 (lokal crawl, gratis) hittade dokumentkandidater för **15/25 (60 %)**. Steg 4 (extern sökning, endast för de 10 utan lokalt fynd) gav 5/10 träffar. BRF-026B (HSB/Riksbyggen, 4 kvarvarande) gav 0/4 - samma strukturella begränsning som tidigare dokumenterad i BRF-026D. **Totalt 20/25 BRF (80 %) fick minst en dokumentkandidat, 38 externa sökanrop, 1,90 kr total kostnad, 263 kandidater (256 nya PENDING, dubblettskydd empiriskt verifierat via en repeterad gratis omkörning - 0 nya rader).** Ingen automatisk godkännandelogik - samtliga nya kandidater landade som PENDING.

**Genuin lucka identifierad (ej åtgärdad denna sprint):** ingen kommun-/översiktsnivå-vy för dokumenttäckning existerar (per-BRF-vyn finns redan). Rekommenderas som en liten, separat presentationssprint.

**Rekommendation:** En större, fortsatt Göteborgsbegränsad körning (samtliga 161 BRF, uppskattad kostnad ~12 kr baserat på pilotens kostnad/BRF) är nästa naturliga steg, väntar på separat godkännande. Se DOKUMENTATION.md för fullständiga siffror.

---

## SPRINT — Next 16.3.2 permanent i huvudgrenen + fullständig regressionssvit

**Status: Klar (2026-08-25). `next` uppgraderat 16.3.0 → 16.3.2, `eslint-config-next` likaså, permanent i huvudgrenen (`react`/`react-dom` oförändrade, 19.2.8). Samtliga 12 tidigare page-level-Suspense-sidor regressionstestade i BÅDE dev-server (Turbopack) och en fristående produktionsbuild. Resultat: PRODUKTION - samtliga 12 fixade (fullt hydrerade, `__reactFiber$` överallt, inget kvarvarande `id="S:"`-segment). DEV-LÄGE - en NY, separat Next 16.3.2 Turbopack-regression upptäckt: samma 11 sidor (ej `/brfs/discovery`, som redan fixats via kodändring i föregående post) fastnar permanent ohydrerade i `npm run dev`, bekräftat KVARSTÅENDE efter både en full kontrollerad omstart och en fullständig `.next`-cacherensning - alltså inte ett cache-/HMR-problem utan en genuin Turbopack-dev-mode-regression, separat från appkoden.**

**Nettobedömning: 16.3.2 är en strikt förbättring över 16.3.0** - produktionen (det slutanvändare faktiskt får) gick från trasig till fullt fungerande på alla 12 sidor; dev-läget är varken bättre eller sämre än innan för de 11 kvarvarande sidorna (16.3.0 var också trasig där). Ingen kodrefaktorering gjordes för att dölja dev-mode-regressionen. **Rekommendation: behåll 16.3.2 som basversion.** Kvarstående, icke-blockerande punkt: utvecklare bör verifiera dessa 11 sidor via en produktionsbuild snarare än `npm run dev` tills vidare. Se DOKUMENTATION.md för fullständig 12-routes-matris.

---

## ÄNDRING — Suspense/hydration-bugg löst på /brfs/discovery, BRF-019B stängd

**Status: Klar (2026-08-25). BRF-019B ("Visa BRF-antal för alla kommuner") blockerades av en separat, allvarligare bugg: kommun-dropdownen på `/brfs/discovery` hydrerades aldrig - `__reactFiber$` saknades på DOM-noderna innanför sidans page-level `<Suspense>`, trots att `useEffect`/`setState` bevisligen kördes korrekt (bekräftat med loggning). Rotorsak: en redundant `<Suspense>`-wrapper (ingen `useSearchParams()`, inget async-arbete) runt en fullständig klientkomponent, reproducerat i BÅDE dev och en fristående produktionsbuild under Next 16.3.0 (Turbopack) + React 19.2.8. Permanent fix: Suspense-wrappern togs bort - kommun-dropdownen visar nu korrekt samtliga 291 alternativ (290 kommuner + platshållare), `__reactFiber$` finns, inga konsolfel, `npm run build` grönt.**

Ett isolerat, återställt versionstest (separat säkerhetskopia av `package.json`/`package-lock.json`, `next` tillfälligt uppgraderad till 16.3.2, testat mot `/brfs` på egen testport 3102, därefter fullständigt återställt till 16.3.0-baseline) bekräftade att **Next 16.3.2 löser samma hydreringsfel strukturellt**, utan kodrefaktorering. 11 återstående sidor (`brfs`, `brfs/candidates`, `brfs/discovery/{annual-reports,scb,search}`, `discovery/bulk`, `documents`, `documents/candidates`, `external-sources/review`, `tv-broadband/review`, `work-queue`) har samma Suspense-runt-klientkomponent-mönster men kan INTE bara få sin Suspense borttagen (de behöver den legitimt för `useSearchParams()`) - en kontrollerad uppgradering till 16.3.2 i huvudgrenen är identifierad som lösning men ÄNNU INTE genomförd, väntar på separat godkännande. BRF-019B:s bakomliggande arkitektur (`MunicipalityDiscoverySummaryService`, m.fl.) var redan korrekt sedan tidigare - se DOKUMENTATION.md för fullständiga detaljer.

---

## SPRINT BRF-026C+D — Skarp HSB/Riksbyggen-pilot + query-optimering

**Status: Klar, väntar på godkännande för bredare körning (2026-08-25). Två skarpa pilotkörningar (27 riktiga Brave-anrop totalt, 1,35 kr) mot samma 5 verkliga HSB/Riksbyggen-BRF:er, körda genom den riktiga pipeline-etappen (inga manuella anrop). Pilot 1 (BRF-026C): 0/5 träffar, men 0 tekniska fel - uteslöt en pipelinebugg. En riktad, läsande webbundersökning (ingen kostnad mot BRF-Portalens budget) visade rotorsaken: HSB:s egna sidor använder korta namn ("Anneberg - Partille"), aldrig det fulla databasnamnet - och att många Riksbyggen-föreningar helt saknar en riksbyggen.se-sida (egen domän/bostadsratterna.se istället). Ny `normalizeManagerPageSearchName()` + omskriven `buildManagerPageQueries()` (primär query = normaliserat namn+kommun, org.nr som fallback sist, återanvänder befintlig early-stop). Pilot 2 (samma 5 BRF:er): 1/5 träffar (HSB Brf Anneberg i Partille, VERY_HIGH identitet, hittad på FÖRSTA queryn) - en genuin men måttlig förbättring. En oförklarad diskrepans kvarstår (en av föreningarna har en bekräftat verklig hsb.se-sida som Brave ändå inte hittade) och är inte utredd. 145 test suites/1591 tester gröna (upp från 1584). Riksbyggen-täckning bedöms strukturellt begränsad utan en ny källdomän (bostadsratterna.se) - explicit utanför scope denna sprint. Se DOKUMENTATION.md för fullständiga detaljer.**

---

## SPRINT BRF-026 — Geografisk discovery + HSB/Riksbyggen och mäklarsajter

**Status: Klar för DEL A+B, skarp pilotkörning mot riktiga HSB/Riksbyggen/mäklarsajt-källor UTTRYCKLIGEN INTE genomförd (2026-08-25). Del A: nya kolumnerna Ort (`correspondencePostalCity`) och Kommun (`municipality`) i `/brfs/discovery/search`s resultattabell - båda fälten fanns redan i `GET /brfs`s svar, ren frontend-ändring. Verifierade att kommunfiltret redan uteslutande filtrerar på `municipality` (aldrig postort) - live-verifierat mot 21 Partille-BRF:er med spridda postorter (Sävedalen/Göteborg/Sundsvall/m.fl.), ingen filtreringsändring behövdes.**

Del B: implementerade de tidigare STUB:ade/PLANNED-källorna "HSB/Riksbyggen" och "Mäklarsajter (Hemnet m.fl.)". Ett centralt DEL 2-inventeringsfynd formade lösningen: `hsb.se`/`riksbyggen.se` var redan kända i två existerande klassificeringslager (kan redan idag bli en kandidat via Steg 2/4:s generella sökning), men de befintliga `DiscoveryMethod.HSB`/`RIKSBYGGEN`-STUBB:arna (`HsbProvider`/`RiksbyggenProvider`) var kopplade till Steg 3:s explicit KOSTNADSFRIA lokala crawl-loop - att fylla i dem med riktiga sökningar hade tyst gjort Steg 3 till ett betalt steg för varje BRF. Löstes genom att bygga ett HELT EGET, nytt, separat budgeterat pipelinesteg ("Kompletterande källor": `estimateSupplementarySourceCost()`/`runSupplementarySourceSearch()`) istället för att återanvända Steg 3:s stubbar - bevarar Steg 3:s "0 Brave-anrop"-garanti orört.

**Inga nya enum-värden krävdes** för källklassificering - `ExternalSourceKind.MANAGER_PAGE`/`BROKER_SITE` fanns redan reserverade i schemat (MANAGER_PAGE redan aktivt konsumerad av `board-contact.service.ts`), och `DiscoveryMethod.HSB`/`RIKSBYGGEN`/`SEARCH` återanvänds för provenance. Fast, liten, namnbaserad querybudget (2 queries/BRF för HSB/Riksbyggen kombinerat, 1 för mäklarsajter - medvetet ingen org.nr-variant, för att hålla steget litet/förutsägbart). Samma evidensbaserade identitetsgate som Steg 2 (`SearchIdentityChecker`, deterministisk). Migration `20260902090000_brf_026b_supplementary_sources` (två nya administrerbara togglar på `DocumentDiscoverySettings`). Ny UI: teal "Kompletterande källor"-knapp/kostnadsgate/kompakt resultatpanel på `/brfs/discovery/search` (medvetet EN separat panel, inte fler kolumner i den redan breda huvudtabellen) och en ny undersektion på `/settings`. Usage/kostnad registreras separat per underkälla (MANAGER_PAGE/BROKER_SITE), synligt i Per steg-vyn.

**Genuint fynd under egen granskning:** `development-history.ts` hade sedan tidigare (BRF-004C-A/BRF-019A) flaggat Hemnets användarvillkor mot automatiserad hämtning. Stämt av med användaren: `brokerSiteEnabled` defaultar till **AV** (uppföljningsmigration `20260902093000_brf_026b_broker_site_default_off`), med en synlig varningstext i `/settings` - en administratör måste medvetet aktivera mäklarsajt-källan. `hsbRiksbyggenEnabled` (ingen känd ToS-konflikt) defaultar till PÅ.

9 nya integrationstester + nya enhetstester för query-byggare/klassificering. Fullständig backend-testsvit **145 sviter/1584 tester gröna** (upp från 144/1566). `tsc`/`eslint`/`nest build`/`prisma validate` (backend) och `tsc`/`eslint`/`next build` (frontend, 24 routes) rena. **Live-verifiering genomförd**: Ort/Kommun-kolumnerna skärmdumpade mot 21 riktiga Partille-BRF:er; Kompletterande källor-kostnadsgaten öppnad och verifierad ("21 BRF × 3 queries = 63 anrop, 3,15 kr"), därefter medvetet avbruten - **inga skarpa sökningar gjorda** (bekräftat: `SearchProviderUsage.requestCount` oförändrat, 37, hela sprinten igenom). Se DOKUMENTATION.md för fullständiga detaljer.

---

## SPRINT BRF-026A — Dokumentdiscovery 2.0: årsredovisningar, förvaltningsberättelser och administrerbar kontrollpanel

**Status: Klar för DEL 1-19, DEL 20 (skarp pilot) UTTRYCKLIGEN BLOCKERAD i väntan på explicit godkännande (2026-08-24). Generaliserade Steg 4:s tidigare hårdkodade, entypiga externa dokumentsökning (BRF-024E1-E3) till en settings-styrd multityp/multiår-pipeline: ny `MANAGEMENT_REPORT`-dokumenttyp (förvaltningsberättelse) vid sidan av `ANNUAL_REPORT`, administrerbara prioriterade räkenskapsår (`/settings` → "Dokumentdiscovery", standard `[2025,2024,2023,2022]`, `primaryYear`, querybudget, per-typ-togglar). En årsredovisning innehåller alltid strukturellt en förvaltningsberättelse - typdetektion prövar därför ANNUAL_REPORT FÖRST i tre samstämmiga lager (`candidate-scoring.ts`/`pdf-identity-inspector.ts`/`document-resource-verification.ts`) så en fristående förvaltningsberättelse aldrig felaktigt kan klyva en årsredovisning i två kandidater.**

Ny läsmodell `document-coverage.ts`/`DocumentCoverageService` (`GET /document-coverage/:brfId`): slår ihop importerade `Document` + öppna `DocumentCandidate` per typ×år till IMPORTED/PENDING/MISSING, med `selectActiveSearchTargets()` som stannar vid första redan täckta året per typ (söker aldrig förbi ett viktigare, redan känt år). Steg 4 omskriven till en per-mål-loop (fast typordning × administrerad årsordning) med delad querybudget per BRF och early-stop PER TYP (inte per BRF) - ett verifierat årsredovisningsfynd blockerar aldrig en oberoende, fortsatt aktiv förvaltningsberättelse-sökning. Ny kompakt täckningssektion på BRF-detaljsidan och en förhandsvisning av saknade mål på `/brfs/discovery/search` innan kostnadsgaten godkänns. Fixade även en pre-existing hårdkodad `0,05` kr-kostnadsmultiplikator på samma sida.

Migration `20260901090000_brf_026a_document_discovery` (ny `MANAGEMENT_REPORT`-enumvärde + `document_discovery_settings`-singletontabell), applicerad manuellt p.g.a. orelaterad pre-existing schema-drift, synkroniserad via `prisma migrate resolve --applied` - ingen `migrate reset`, 0 dataförlust. Fullständig backend-testsvit **144 sviter/1566 tester gröna** (upp från 140/1511, inkl. 4 nya dedikerade testfiler för täckningsmodell/settings-validering/multityp-pipeline). `tsc`/`eslint`/`nest build`/`prisma validate` (backend) och `tsc`/`eslint`/`next build` (frontend, 24 routes) rena. **DEL 19-preflight (obligatorisk, READ-ONLY) kört mot 5 riktiga BRF:er med varierad täckning** (Kallkällan/Korndahl/2-rumsstandard/Antennen/Otterhällan) direkt mot dev-databasen - bekräftade täckningsmatrisen, `unknownYearPendingByType`-hanteringen och kostnadsestimatet (`maxRequests=10, ~0,50 kr`) mot verklig data. **Noll SearchProvider-anrop gjorda** (bekräftat oförändrad `requestCount` före/efter). DEL 20 (skarp pilot) väntar på separat, explicit godkännande. Se DOKUMENTATION.md för fullständiga detaljer.

---

## SPRINT BRF-UI-WIDE-LAYOUT-DASHBOARD-FLOW — Bredare portal + flödesschema på Dashboard

**Status: Klar (2026-08-24). Samtliga 24 sidor hade sin egen dupplicerade `mx-auto max-w-{5,6,7}xl`-wrapper (ingen gemensam layout ägde bredden) - detta låste huvudytan till max 1280px oavsett skärmstorlek, till skillnad från Stadsnätshubben (read-only inspekterad: `main`/headers saknar genomgående `max-w-*`). Samtliga wrappers ändrade till `w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8`. Legitima `max-w-*`-användningar (dialoger, truncerade textceller, sökfält) lämnades medvetet orörda.**

Ny sektion "BRF-Portalens dataflöde" längst ner på `/dashboard` (efter KPI:er/moduler, före ingenting - sista sektionen) med den schematiska pipeline-bilden (`design/260824_Flow_Chart.png` → `frontend/public/design/brf-portalen-flow-chart.png`, kopierad oförändrad), responsiv via `next/image`, klickbar förstoring via en egenbyggd lightbox (samma overlay-mönster som redan används i CreateAgreementDialog - inget nytt bibliotek). Sidebaren (BRF-UI-SIDEBAR-PARITY) rördes inte.

`tsc`/full `eslint`/`next build` (24 routes, inga nya) rena. **Fullständig, riktig webbläsarverifiering genomförd**: `/dashboard` (1920px, inkl. lightbox öppna/stänga), `/brfs`, `/brfs/candidates` (table-fixed/colgroup oförändrat fungerande), `/brfs/discovery`, `/tv-broadband/review`, `/development-history` - samtliga använder nu hela bredden utan trasiga grids. Sidebar expanded↔collapsed testad live: huvudytan expanderar korrekt. 1280/1440px verifierade. **Mobilviewport (390px) kunde inte liveverifieras** - automationsmiljöns fönster-resize påverkade inte den faktiska CSS-viewporten (miljöbegränsning, inte kodfel); kompenserande kodanalys visar att ingen ny `min-width` infördes och den enda breda pre-existerande tabellen redan har sin egen `overflow-x-auto`. Ingen backend-/databaskod berörd. Se DOKUMENTATION.md för fullständiga detaljer.

---

## SPRINT BRF-025D — Skala upp TV- & bredbandsextraktionen på aktuella årsredovisningar

**Status: Klar (2026-08-24). Gick från BRF-025B/C:s golden-pilot (3 handplockade dokument) till en kontrollerad, deterministisk batch-executor: ny urvalsfunktion väljer strikt den mest aktuella årsredovisningen (2025 > 2024 > 2023) per BRF, aldrig en fallback till ett äldre år. Ny `POST /tv-broadband-findings/batch` kör den OFÖRÄNDRADE BRF-025B-extraktorn per valt dokument, idempotent. Granskningslistan sorterar nu 2025→2024→2023→strukturering→historiskt, och visar en ny billig `matchState`-badge (återanvänder BRF-025C:s matchare oförändrad) direkt i listan.**

**Genuint, viktigt fynd:** utvecklingsmiljöns dokumentkorpus är mycket mindre än sprintens riktmärke (20-30 BRF) - endast 7 importerade årsredovisningar totalt, varav bara 3 föll inom 2023-2025-fönstret och 2 redan var analyserade. Den skarpa batchkörningen mot samtliga 7 BRF:er med minst en årsredovisning gav därför exakt **1 nytt ExtractedFinding** (Kallkällan 2025) - **0 nya Agreement/AgreementService/Supplier/PriceRecord**, dataintegritet i övrigt identisk före/efter. Detta är en ärlig, förväntad konsekvens av att inte fabricera testdata (uttryckligen förbjudet) - alla uppmätta rates/precision ska läsas som en kalibreringssignal, inte ett statistiskt representativt resultat.

9 nya enhetstester + 9 nya integrationstester (urval mot riktig databas, redan-analyserat-dokument, batch-idempotens, OCR/PDF_TEXT_LAYER-källor, dashboard räknar inte findings). Fullständig backend-testsvit **140 sviter/1511 tester gröna** (upp från 138/1494). `tsc`/`eslint`/`nest build`/`prisma validate` (backend) och `tsc`/`eslint`/`next build` (frontend, 24 routes) rena. **Webbläsarverifiering genomförd** (tillägget anslutet): sortering, matchState-badge och granskningsdialogen för det nya fyndet bekräftade live, konsekvent med API-svaret. Under verifieringen hittades och fixades även ett pre-existing test-städningsfel i BRF-025C:s integrationstest (en `approveFinding()`-skapad Supplier spårades aldrig för cleanup) - en full testsvitkörning lämnar nu databasen exakt oförändrad. Se DOKUMENTATION.md för fullständiga detaljer.

---

## SPRINT BRF-025C — Granskning, matchning mot befintlig tjänst & säker uppdatering

**Status: Klar (2026-08-24). BRF-025B saknade ett sätt att koppla ett TV-/bredbandsfynd till en REDAN BEFINTLIG `AgreementService` - varje godkännande skapade per definition en ny tjänst. BRF-025C bygger den saknade tredje granskningsvägen: deterministisk (ej AI), förklarbar matchning (`EXACT`/`LIKELY`/`WEAK`/`NONE`) mot BRF:ens befintliga tjänster, en fältjämförelsemotor (`NYTT_FALT`/`SAMMA_VARDE`/`KONFLIKT`/`SVAGARE_EVIDENS`/`STARKARE_NYARE_EVIDENS`) med strikt DataQuality-skydd (ett `VERIFIED`-fält kan aldrig tyst skrivas över av en ny `INFERRED`-källa - default är "behåll befintligt"), och en duplicate guard mot att skapa uppenbara dubbletter.**

Ny `tv-broadband-service-matcher.ts` och `tv-broadband-field-comparison.ts`. `approveFinding()` omskriven: koppling till befintlig tjänst kör varje godkänt fält genom jämförelsemotorn (endast `NYTT_FALT` och uttryckligen bekräftad avvikelse skriver huvudkolumnen, `SAMMA_VARDE` skriver en korroborerande evidensrad utan att röra huvudkolumnen); ny tjänst blockeras av en duplicate guard om en `EXACT`-match redan finns (`confirmDuplicateCreate` krävs för att åsidosätta). Ny endpoints `GET :id/match-candidates` och `GET :id/compare/:agreementServiceId`. Granskningssidan (`/tv-broadband/review`) omskriven med en trestegsdialog (välj → befintlig/ny), sida-vid-sida fältjämförelse, aktualitetsfilter. Ny `CompletenessStatus`-nivå `GRANSKAT_EJ_VERIFIERAT` löser att TV/bredband-steget annars skulle rekommendera granskning i evighet efter att allt granskats men inget ännu är `VERIFIED`.

Skarp pilot mot riktig data (BRF "2-rumsstandard", 2 kvarvarande UNVERIFIED-fynd): matchning gav `LIKELY` mot befintlig tjänst för båda, godkändes via det verkliga API:et. Resultat: **0 nya Agreement, 0 nya AgreementService, 0 nya Supplier, 0 nya evidensrader** (fynden saknade konkreta jämförbara fält utöver signalmetadata). 31 nya tester (20 enhet + 11 integration, isolerade fixturer täcker konfliktvägarna som saknades i det verkliga pilotdatat). Fullständig backend-testsvit **138 sviter/1494 tester gröna**. `tsc`/`eslint`/`nest build`/`prisma validate` (backend) och `tsc`/`eslint`/`next build` (frontend, 24 routes) rena.

**Webbläsarverifiering genomförd denna gång** (tillägget var anslutet): granskningsdialogen öppnades och klickades igenom live för ett riktigt fynd, samt de verkliga API-godkännandena kontrollerades efteråt i webbläsaren (flikräknare, tjänstesida, BRF-sidans completeness-status, persistens efter omnavigering). Under detta hittades och fixades en pre-existing, missvisande UI-etikett på BRF-sidan ("(ej granskad)" ersatt med den redan etablerade `DataQualityBadge`-komponenten). Ingen produktions-BRF-data ändrad utöver den avsedda pilotens fynd-koppling; tre kvarblivna orphanade testfixturer (`Testkommun-025C-Sappa-*`) städades bort innan piloten. Se DOKUMENTATION.md för fullständiga detaljer.

---

## SPRINT BRF-UI-SIDEBAR-PARITY — Matcha Stadsnätshubbens vänstermeny 1:1

**Status: Klar (2026-08-24). Ren frontend/UI-sprint - vänstermenyn gjord visuellt paritetsmatchad mot Stadsnätshubben (separat projekt, read-only inspekterat): exakta färgvärden (`bg-[#101b3d]`/`text-[#5b9bf5]`/`bg-[#2563eb]`/`border-[#1f2c54]`), exakt spacing, `lucide-react`-ikoner per länk (EXPLICIT begärt denna sprint, till skillnad från föregående sprints "inget nytt bibliotek"), och en ny hel-sidebar-collapse (ikon-rail, `w-64`↔`w-14`, ej persisterad). Föregående sprints egen sex-färgers sektionskodning togs bort helt. Aktiv route-logik (redan bättre än Stadsnätshubbens) BEHÖLLS oförändrad, enligt uttryckligt krav. Noll backend-/route-/domändataändringar.**

Ny `frontend/src/components/nav-config.ts` (navigationsdata + semantiska ikoner, utbruten ur `Sidebar.tsx`). `lucide-react` v1.34.0 installerat - verifierat att samtliga begärda ikonnamn finns utom `GlobeSearch` (ersatt med `FileSearch`). Ett genuint fel hittat och fixat via egen kodgranskning: omskrivningen hade tappat bort `h-screen`/`shrink-0` på `<aside>` (riskerar att flexbox klämmer ihop sidebar-bredden på trånga viewports) - fixat innan rapportering. "Senaste uppdatering" och "Hjälp & support" medvetet utelämnade (ingen genuint riktig datakälla respektive ingen befintlig supportfunktion - sprintuppdraget förbjöd fabricerad data).

`tsc`/full `eslint`/`next build` (24 routes, inga nya) rena. **Webbläsartillägget var inte anslutet - fjärde sprinten i rad med denna begränsning**, vilket nu bedöms vara ett mer varaktigt problem värt att undersöka direkt snarare än en tillfällig frånkoppling. Verifierat istället via server-renderad HTML: exakta klasslistor bekräftade tecken-för-tecken (grupprubrik, aktiv länk på både `/` och en nästlad route, sidebarbakgrund, separatorfärger, ingen kvarvarande sektionsfärg). Hel-sidebar-collapse (klientsidesinteraktion) kunde inte klick-verifieras. Ingen domändata ändrad. Se DOKUMENTATION.md för fullständiga detaljer.

---

## SPRINT BRF-UI-SIDEBAR-COMPACT — Kompakt, färgkodad och kollapsbar vänstermeny

**Status: Klar (2026-08-24). Ren frontend/UI-sprint - vänstermenyn (`components/Sidebar.tsx`) gjord kompaktare, färgkodad per sektion (Start=blå/BRF-register=teal/Datainsamling=lila/Kontroll & arbete=amber/TV & Bredband=cyan/System=indigo) och kollapsbar med persisterat state, efter samma visuella princip som Stadsnätshubbens sidebar (separat projekt, read-only inspekterat - ingen kod delad). Noll backend-/route-/domändataändringar.**

Ny hook `frontend/src/lib/useCollapsedNavGroups.ts` (`useSyncExternalStore` + `localStorage`-nyckel `brf-sidebar-sections`, korrupt payload faller tillbaka till "allt öppet"). Länkrader kompaktare (`py-1.5`, ≈32px interaktionshöjd - inom riktlinjens golv), grupprubriken en riktig `<button aria-expanded aria-controls>` med en liten färgprick + roterande handskriven SVG-chevron (inget nytt ikonbibliotek). En grupp som innehåller aktiv sida tvingas alltid öppen, oavsett manuellt hopfällningsstate. Den redan existerande `isPathActive()`-algoritmen (aktiv länk, "längsta match vinner") bekräftades korrekt oförändrad. Fixed sidebar/oberoende scroll (`layout.tsx`) bekräftat orört.

Ingen befintlig navigationstestsvit fanns (frontend saknar testinfrastruktur helt). `tsc`/full `eslint`/`next build` (24 routes, inga nya) rena. **Webbläsartillägget för interaktiv liveverifiering var inte anslutet denna sprint** (samma begränsning som föregående sprint) - kompenserande verifiering gjord via server-renderad HTML: korrekt sektionsfärg på aktiv länk (`bg-blue-600`/`bg-teal-600` verifierat), exakt en `aria-current="page"` per testad sida, default-öppet bekräftat (`aria-expanded="true"`×6). Den faktiska klick-/`localStorage`-interaktionen kunde inte klick-testas. Ingen domändata ändrad. Se DOKUMENTATION.md för fullständiga detaljer.

---

## SPRINT BRF-UI-DISCOVERY-SOURCE — Förtydliga källor och kommunstorlek på "Leta upp & lägg till BRF:er"

**Status: Klar (2026-08-24). "Leta upp & lägg till BRF:er" (`/brfs/discovery`) speglade inte längre portalens faktiska källroller - en "Provider"-ruta visade i praktiken alltid bara "SvenskBRF", och kommun-dropdownen visade kommun-ID:n istället för meningsfull information. Gjord om: SCB Företagsregister är nu den tydliga, rekommenderade huvudkällan (ny primär CTA "Förhandsgranska via SCB →"), SvenskBRF omdöpt/nedtonad till "Komplettera via SvenskBRF" (kompletterande katalogkälla), Bolagsverket förklarat som ett rent verifieringssteg. Ingen fejkad gemensam källselector byggdes - SCB och SvenskBRF lever kvar på sina två separata, befintliga routes (INGA route-ändringar) eftersom de har olika interaktionsmodeller.**

**Genuint fynd (avgörande för sprinten):** den redan befintliga täckningsöversiktens `ScbCoverageSummary.registeredBrfCount` speglar ENDAST matchningar från senaste SCB-förhandsgranskningen - för en COUNT_ONLY-kommun (aldrig fullt klassificerad, t.ex. Göteborg/Mölndal) visar den felaktigt 0, trots att portalen i verkligheten redan har 161 respektive 27 riktiga registrerade `Brf`-rader. Löst med en ny, LIVE batchad räkning istället för att återanvända snapshotten.

Ny read-only endpoint `GET /municipalities/discovery-summary` (`MunicipalityDiscoverySummaryService`) - EXAKT fyra batchade frågor totalt (`Municipality.findMany`/`Brf.groupBy`/`BrfCandidate.groupBy`/den redan befintliga `ScbCoverageService.listSummaries()`), ingen kommun×fråga, inget nytt SCB-anrop. Ny frontend-read-model i `api.ts` (`mergeMunicipalitiesWithDiscoverySummary()`/`formatMunicipalityOptionLabel()`) driver kommun-dropdownen på BÅDA `/brfs/discovery` och `/brfs/discovery/scb` - t.ex. "Mölndal — 156 BRF" (COUNT_ONLY), "Partille — 65 BRF · 21 registrerade" (ANALYZED), "Ale — antal ej hämtat" (aldrig hämtad). Mobilanpassning (DEL 28): en riktig `matchMedia`-koll utelämnar det registrerade antalet i dropdown-etiketten på smala skärmar (native `<select>`-optioner kan inte mediavillkorsstylas) - "vald kommun"-sammanfattningen visar det istället.

`/brfs/discovery` fick en ny "Så används källorna"-förklaringsruta, en delad kommun-select med en "vald kommun"-sammanfattning (SCB-population/registrerade/kända kandidater/saknas/senast analyserad - `null`/COUNT_ONLY visas ALDRIG som en fabricerad 0:a), och ett tydligt primärt SCB-kort som länkar till `/brfs/discovery/scb?municipality=<kod>` (ny, valfri query-param, ingen route-ändring). `/brfs/discovery/scb` läser samma query-param för att förifylla kommunvalet (ingen automatisk körning).

5 nya integrationstester. **1461/1461 tester gröna (100 %)** (upp från 1456). `tsc`/full `eslint`/`nest build`/`prisma validate` (backend, 135 sviter) och `tsc`/full `eslint`/`next build` (frontend, 24 routes - inga nya) rena. Livesiffror verifierade direkt mot endpointen: Askersund 17/Partille 65/Mölndal 156/Göteborg 1 574 - matchar sprintuppdragets facit exakt. **Känd begränsning: webbläsartillägget för interaktiv UI-verifiering var inte anslutet denna sprint** (tre försök) - kompenserande verifiering gjord via statisk HTML-textkontroll, HTTP-statuskontroll och direkt API-verifiering; DEL 21:s fulla interaktiva regressionsgenomgång rekommenderas göras vid nästa tillfälle. Ingen domändata ändrad. Se DOKUMENTATION.md för fullständiga detaljer.

---

## SPRINT BRF-025B — TV & Bredband: extraktion från årsredovisningar, evidens & granskning

**Status: Klar (2026-08-24). Ny, konservativ pipeline (`backend/src/tv-broadband-extraction/`) som läser BRF-024F:s tre redan importerade årsredovisningar (Askungen 1 2025/Antennen 2023/2-rumsstandard 2014), hittar TV-/bredbandsrelaterade textobservationer (regexbaserad, INGEN AI/LLM) och föreslår strukturerade fält ENDAST när texten uttryckligen stödjer dem - kärnprincip "TEXTFYND ≠ AVTAL". Återanvänder den redan befintliga men tidigare oanvända `ExtractedFinding`-modellen (ETT additivt `proposedFields Json?`-fält istället för ~12 nya kolumner) och BRF-025A:s `AgreementsService`/`SupplierService` OFÖRÄNDRADE. Ingen automatisk `Agreement`/`AgreementService`/`Supplier`/`PriceRecord`-skrivning - varje fält kräver ett explicit, per-fält mänskligt godkännande via en ny granskningsvy (`/tv-broadband/review`). Ingen ny Brave-sökning, ingen ny dokumentdiscovery.**

Pilot A (read-only): 9 textobservationer hittade i de 3 dokumenten. En DEL 33-kvalitetsgate upptäckte och åtgärdade två genuina fynd MOT RIKTIG pilotdata innan persistering: (1) PDF-textextraktionen slår ihop en hel sidas rader utan radbrytningar, så en finansiell tabell utan skiljetecken blev EN meningslös lång "mening" och fick fältmotorn att plocka upp felaktiga, avlägsna tal (årtal/org.nr) som kostnadsbelopp - fixat med ankarcentrerad fönstring (±100 tecken runt varje TV-/bredbandsträff istället för hela blocket); (2) intilliggande belopp i en flerkolumnstabell kunde klistras ihop till ett enda tal - regexen skärpt att HELLRE vägra en tvetydig position än gissa fel (dokumenterad, medvetet ofullständig heuristik - PDF-extraktionen har redan kastat bort kolumnstrukturen). Pilot B persisterade samtliga 9 observationer som `ExtractedFinding` (idempotent, verifierat: omkörning gav 0 nya rader).

Mänsklig granskning godkände ETT fynd (Brf 2-rumsstandard: "...Bredbandsbolaget som tillhandahåller fibernet och tv-anslutning...") - skapade 1 `Agreement`, 2 `AgreementService` (BROADBAND/TV, båda med leverantör "Bredbandsbolaget", fiberToProperty=Ja på bredband), 1 ny `Supplier`, 3 `AgreementServiceFieldEvidence` (samtliga `INFERRED` - mänskligt godkänd extraktion är INTE `VERIFIED`). 0 `PriceRecord` - kostnadsraderna i övriga fynd var finansiella notposter, inte beskrivna tjänstepriser, och godkändes korrekt inte som pris. De resterande 8 fynden lämnades avsiktligt `UNVERIFIED` för fortsatt granskning.

Ny granskningsvy `/tv-broadband/review` (status-flikar, per-fynd GODKÄNN med explicit fält-för-fält-bekräftelse och separat prisbekräftelse-steg, AVVISA - medvetet ingen "godkänn alla"). BRF-sidans TV/bredband-kort visar nu riktig källa (dokumenttitel) + en "Historisk uppgift"-varning för HISTORICAL-källor, istället för hårdkodad "Manuellt registrerad". `computeTvBredband()` (completeness) fick ett nytt läge: väntande textfynd utan godkänd tjänst ger `KRAVER_GRANSKNING` istället för `SAKNAS`. `TV_BREDBAND`s `recommendedAction` utökad att även täcka `KRAVER_GRANSKNING` (löser en känd begränsning från BRF-025A), återanvänder `COMPLETE_BROADBAND` - ingen ny actionType.

Under DEL 43:s fulla verifiering hittades och fixades även en sedan tidigare skör, orelaterad test (`import-excel.idempotency.spec.ts`) som assertade ett ABSOLUT globalt `Supplier`-antal (`toBe(0)`) - kunde aldrig hålla i en delad dev-databas som legitimt ackumulerar mänskligt godkänd data. Fixat till en DELTA-mätning (före/efter), testets faktiska avsikt oförändrad.

35 nya/fixade tester (33 nya i `tv-broadband-extraction/`, 2 nya completeness-/recommended-action-regressioner). **1456/1456 tester gröna (100 %)** (upp från 1421). `tsc`/full `eslint`/`nest build`/`prisma validate` (backend, 134 sviter) och `tsc`/full `eslint`/`next build` (frontend, 24 routes - `/tv-broadband/review` ny) rena. En migration (`20260831090000_brf_025b_tv_broadband_extraction`, applicerad säkert via `migrate diff`+`migrate deploy`, ingen `migrate reset`). Känd begränsning: godkännande skapar alltid en NY `AgreementService` (ingen "koppla till befintlig tjänst"-UI ännu) - observerat live när samma fynd godkändes två gånger för olika tjänstetyper. Se DOKUMENTATION.md för fullständiga detaljer.

---

## SPRINT BRF-024F — Aktuella årsredovisningar 2023–2025: granskning, import, text & OCR

**Status: Klar (2026-08-24). Verifierade HELA dokumentkedjan (DocumentCandidate → granskning → Document → textutvinning → OCR vid behov → DocumentText) i skarp drift, utan ny Brave-sökning - piloten utgick från de 5 verifierade PENDING-kandidaterna BRF-024E3 skapade. NY produktregel: portalen prioriterar AKTUELLA årsredovisningar (2025 → 2024 → 2023) - `annual-report-currency.ts` är den enda, delade definitionen (ersatte en tidigare avvikande, rullande tröskel i DashboardService). `ARSREDOVISNING`-completeness-steget delas nu KLAR_AKTUELL/ENDAST_HISTORISK/KRAVER_GRANSKNING - en gammal rapport gör INTE längre steget "aktuellt klart".**

**Manuell granskning (DEL 6):** Askungen 1 (2025, LOW men två positiva evidensmarkörer) och Antennen (2023, VERY_HIGH) importerade som aktuella; 2-rumsstandard (2014, VERY_HIGH) importerad som enda tillåtna historiska tekniska fixtur; Axet avvisad (LOW, **0 identitetsevidens alls**); Beryllen (2022, VERY_HIGH) lämnad PENDING. **Antennens dokument avslöjade ett skarpt, verkligt OCR-behov** (pdfjs-textextraktion kraschade) - `POST /documents/:id/ocr` kört explicit, 24/24 sidor, 83 % snittkonfidens. Ny, konservativ textkvalitetsgate (`pdf-text-quality.ts`) ersatte den tidigare "en sida med >0 tecken räcker"-regeln.

**Read-only TV/bredband-textsökning** (`tv-broadband-keyword-scan.ts`, inför BRF-025B, ingen skrivning till Agreement/AgreementService) avslöjade ett genuint fynd: JS RegExp `\b` missar å/ä/ö som ordtecken, vilket gav falska "tv"-träffar i "tvättstuga" mot RIKTIG pilottext - fixat samma dag med en svensk-medveten ordgräns. Idempotens verifierad live (re-approve/re-OCR gav 0 nya rader). De 13 kontrollerade tabellerna exakt oförändrade utom `document` (+3) och `document_text` (+64 sidor, exakt matchande de tre dokumentens sidantal).

~45 nya tester. **1421/1421 tester gröna (100 %)** (upp från 1390). `tsc`/full `eslint`/`nest build`/`prisma validate`/frontend `tsc`/full `eslint`/`next build` (23 routes) rena. Se DOKUMENTATION.md för fullständiga detaljer.

---

## SPRINT BRF-024E3 — Förbättrad Brave-sökstrategi för årsredovisningar

**Status: Klar (2026-08-24). BRF-024E2:s A/B-livepilot bekräftade att verifieringsgaten fungerar (0 falska DocumentCandidate), men träffkvaliteten var fortsatt låg (booli/krafman/bolagsfakta/ratsit/eniro dominerade). Rotorsak: `buildAnnualReportQueries()`s gamla ordning gjorde att en 2-query-standardbudget ALDRIG nådde org.nr-frågorna (alltid namnbaserade). Ny ordning parar namn/org.nr med "pdf" i varje query, med org.nr som query nr 2 - inom EXAKT samma budget. Ny, additiv källklassificerings-/prioriteringsmodul (`annual-report-source-classification.ts`) rankar kandidat-URL:er FÖRE verifiering (direkt PDF > okänd domän > förvaltardomän HSB/Riksbyggen/SBC > dokumentarkiv > annons-/kontaktkatalog) och förklarar varje observation i UI - rör ALDRIG BRF-024E2:s `verifyDocumentResource()`-gate.**

**Livepilot A (samma 3 BRF:er som tidigare):** 6 anrop, 0,30 kr, 0/3 verifierade men märkbart mindre brus (2 katalogträffar mot 6 tidigare). GO för större pilot. **Livepilot B (10 BRF, deterministiskt urval över 4 kommuner):** 15 anrop (5 early-stop), 0,75 kr, **5/10 VERIFIED_DOCUMENT_FOUND** - inkl. ett genuint fynd där en identitetskonflikt (en annan, orelaterad "Axet"-förening) korrekt blockerades innan rätt förenings PDF hittades via en tredje källa. `verifiedAnnualReportRate`=50 %, 0,15 kr/verifierad årsredovisning, 0 falska kandidater. De 7+1 (brf/brf_candidate/document/board_member/brf_contact/agreement/agreement_service/brf_work_item) kontrollerade tabellerna exakt oförändrade genom hela sprinten.

24 nya tester. **1390/1390 tester gröna (100 %)** (upp från 1360). `tsc`/full `eslint`/`nest build`/`prisma validate`/frontend `tsc`/full `eslint`/`next build` (23 routes) rena. Se DOKUMENTATION.md för fullständiga detaljer.

---

## SPRINT BRF-024E2 — Verifierad årsredovisningskandidat & dokumentklassificering

**Status: Klar (2026-08-24). BRF-024E1:s FAS C-livekörning (se nedan) avslöjade att `DocumentCandidate` skapades enbart för att en sökträffs titel/snippet nämnde "årsredovisning" - utan att URL:en någonsin bekräftats vara ett faktiskt dokument (3/3 FAS C-fynd var HTML-sidor: booli.se/krafman.se/bolagsfakta.se, alla LOW confidence, `pdfInspectedAt=null`). Ny obligatorisk gate: `document-resource-verification.ts`s `verifyDocumentResource()` kräver en VERIFIERAD PDF-resurs (direkt, eller framresolvad från en HTML-landningssidas konkreta dokumentlänk) innan en kandidat skapas - en sökträff är inte längre ekvivalent med ett dokument. Den gamla "kandidat av bästa observation"-fallbacken borttagen. Ingen ny Brave-sökning denna sprint (0 kr) - allt verifierat mot lokala fixtures, inklusive EXAKTA reproduktioner av de tre verkliga falska fynden.**

`PdfIdentityInspector` (oförändrad) ger redan den perfekta signalen (`WRONG_CONTENT_TYPE`/`INVALID_PDF:...`) för "detta var aldrig en PDF" - den nya gaten bygger direkt på den. En HTML-landningssida med en konkret PDF-länk vars text/filnamn nämner "årsredovisning" resolveras till DEN länkade PDF:en (verifierad separat) - en katalogsida som allabrf.se är fortsatt en fullt giltig dokumentkälla, bara inte en genväg utan en verifierad länk (verifierat explicit: en allabrf.se-fixtur med en riktig PDF-länk passerar korrekt). Early-stop kräver nu på samma sätt en verifierad resurs, aldrig bara stark identitet på en osäkrad HTML-sida. Per-BRF-status omdöpt `FOUND_EXTERNALLY`/`NOT_FOUND_EXTERNALLY` → `VERIFIED_DOCUMENT_FOUND`/`NO_VERIFIED_DOCUMENT`.

21 nya tester (inkl. direkta reproduktioner av booli.se/krafman.se/bolagsfakta.se som bevisar 0 kandidater skapas, och en allabrf.se-regression som bevisar riktiga PDF-länkar fortsatt fungerar). **1360/1360 tester gröna (100 %)** (upp från 1347). `tsc`/full `eslint`/`nest build`/`prisma validate`/frontend `tsc`/full `eslint`/`next build` (23 routes) rena. Ingen domändata ändrad, 0 kr API-kostnad, de tre historiska FAS C-PENDING-kandidaterna lämnade orörda för fortsatt mänsklig granskning. Se DOKUMENTATION.md för fullständiga detaljer.

**A/B-livepilot (2026-08-24, efter godkännande):** samma 3 BRF:er som den felande FAS C-körningen, 2 queries/BRF, 6 Brave-anrop, 0,30 kr (matchade preflight-estimatet exakt). Samtliga 3 återgav `NO_VERIFIED_DOCUMENT` - de tre kända felträffarna (booli.se/krafman.se/bolagsfakta.se) återkom men klassades nu korrekt som `POSSIBLE_DOCUMENT_REFERENCE`, INTE `DocumentCandidate`. 0 nya falska kandidater (mot 3 i föregående körning), 0 verifierade årsredovisningar (korrekt utfall - ingen av de 3 BRF:erna har en offentligt sökbar PDF). De 7 kontrollerade tabellerna exakt oförändrade. GO för en större pilot av samma logik.

---

## SPRINT BRF-024E1 — Källprioriterad SearchProvider-pipeline & stegvis kostnadsgate

**Status: Klar, inklusive FAS C (2026-08-24). Ändrade Brave-flödets ordning från "sök båda intents direkt" (BRF-024D/E/E0) till en billigare kedja: SCB → hitta officiell webbplats (Brave, högst 1 query/BRF) → sök lokalt på egen webbplats (0 Brave-kostnad) → STOPP/kostnadsgate → extern dokumentsökning (Brave, endast vid behov). Ny `SearchDiscoveryPipelineService` komponerar redan befintliga byggstenar (query-builder/identitetskontroll/DISCOVERY_PROVIDERS/candidate-vägar) i den nya ordningen - rör aldrig den redan testade `SearchDiscoveryService`. Genuin, nyskriven per-query early-stop i Steg 4 (den early-stop som medvetet sköts upp i BRF-024E0). Användaren konfigurerade `SEARCH_API_KEY` under sprinten och godkände en begränsad, riktig livepilot.**

**Livepilot (5 riktiga Partille-BRF:er):** Steg 2: 4 Brave-anrop (1 BRF hade redan känd webbplats), samtliga 4 gav VERY_HIGH-identitet, 0,20 kr (exakt som estimerat). Steg 3: 0 Brave-anrop, 3 äkta PDF-årsredovisningar hittade via allabrf.se. **Genuint fynd:** samtliga 4 Steg 2-träffar var i verkligheten katalog-/arkivsidor (allabrf.se, bolagsfakta.se), inte föreningarnas egna domäner, trots VERY_HIGH identitet - identitet ("rätt förening") och källtyp ("egen webbplats") är olika begrepp. Åtgärdat samma dag: `allabrf.se`/`bolagsfakta.se` tillagda i `KNOWN_DIRECTORY_HOSTNAMES` (gäller uteslutande OFFICIAL_WEBSITE-klassificering, påverkar aldrig dokumentsökning/lokal crawl) + 5 regressionstester. De 4 redan skapade PENDING-kandidaterna fick en förklarande anmärkning istället för att raderas (skulle dölja fyndet); de 3 äkta DocumentCandidate-PDF:erna lämnades orörda. **FAS C kördes senare samma dag efter explicit godkännande** (2 queries/BRF, 6 anrop, 0,30 kr) - avslöjade en genuin klassificeringsbrist (0/3 verifierade äkta dokument) som åtgärdades i SPRINT BRF-024E2 (se ovan).

Ett verkligt pre-existerande fynd åtgärdat under arbetet: `previewAnnualReportDiscovery()`/`createCandidatesFromPreviewSelection()` (BRF-024C) skickade aldrig en APPROVED-kandidats URL vidare till discovery-providrarna - fixat med en delad `resolveWebsiteUrlForDiscovery()` + 2 regressionstester. WorkQueue-säkerhet (DEL 22/23) undersökt och medvetet oförändrad: exekveraren har inget beroende alls till SearchProvider-lagret, säkrat med en ny källkodsvakt.

29 nya tester. **1347/1347 tester gröna (100 %)** (upp från 1318). `tsc`/full `eslint`/`nest build`/`prisma validate`/frontend `tsc`/full `eslint`/`next build` (23 routes) rena. De 6 kontrollerade tabellerna (`brf`/`brf_candidate`/`document`/`board_member`/`brf_contact`/`agreement`) EXAKT oförändrade (212/181/4/29/17/0) genom hela sprinten inklusive livepiloten - endast discovery/usage-data tillkom (external_source_candidate +4, document_candidate +3, search_provider_usage +1), ingen `Brf.website` skriven, inget `Document` auto-importerat. Se DOKUMENTATION.md för fullständiga detaljer.

---

## SPRINT BRF-024E0 — Sökmetod, kostnadskontroll & API-förbrukning

**Status: Klar (2026-08-24). Innan Brave Search API aktiveras på riktigt (fortfarande inget `SEARCH_API_KEY`), byggd en administrativ säkerhets-/kostnadsmodell ovanpå BRF-024D/024E:s oförändrade arkitektur: `SearchMethod` (BRAVE_API/GOOGLE_MANUAL/KNOWN_SOURCES_ONLY - medvetet inget nytt Prisma-enum), en central env-driven kostnadskonfiguration, en obligatorisk preflight-kostnadsgate där målgruppen (`targetBrfCount`) exkluderar BRF:er med redan känd webbplats/godkänd kandidat, och en ny, provider-agnostisk `SearchProviderUsage`-modell (EN rad per faktisk batch-körning, inte per HTTP-anrop) som redovisar verklig förbrukning på en ny `/settings`-sida. Ingen SearchProvider-livepilot kördes.**

`search-cost-estimate.ts`s `computeSearchCostEstimate()` verifierad exakt mot sprintuppdragets egna exempel (50 kr/1000→0,05 kr/request, 3 queries/BRF→0,15 kr/BRF, Mölndal 156×3=468→23,40 kr - detta sista exemplet även verifierat mot en RIKTIG databas med 156 riktiga testrader). `countBrfsNeedingExternalSearch()` återanvänder EXAKT samma "redan klar"-villkor som `brf-completeness.ts`s `computeWebbkalla()` (Brf.website satt ELLER APPROVED/CRAWLED webbkandidat) - en definition, inte två.

`SearchProviderUsage` (ny migration `20260824063045_brf_024e0_search_provider_usage`): ingen FK mot `Brf` (medvetet denormaliserad `municipalityCode`, samma mönster som `BrfPopulationDiscoveryRun`), kostnaden sparas som en ögonblicksbild (`costPer1000RequestsSekAtRunTime`) - samma "spara den numeriska ögonblicksbild som faktiskt användes"-princip som `PriceCalculationBasis` (CLAUDE.md §15). GOOGLE_MANUAL/KNOWN_SOURCES_ONLY skriver ALDRIG en usage-rad (0 kr, ingen SearchProvider anropas).

Frontend: `/brfs/discovery/search` fick en sökmetodsväljare + en obligatorisk preflight-dialog i exakt sprinttextens format; GOOGLE_MANUAL genererar klientsidesbyggda, deterministiska Google-söksträngar (INGEN skrapning/automation); ny `/settings`-sida (Sidebarens redan existerande SNART-länk aktiverad, ingen annan route rörd); Dashboard fick en diskret, valfri usage-indikator.

30 nya tester. **1318/1318 tester gröna (100 %)** (upp från 1288). `tsc`/full `eslint`/`nest build`/`prisma validate`/frontend `tsc`/full `eslint`/`next build` (23 routes) rena. 9 kontrollerade tabeller EXAKT oförändrade (212/181/4/466/29/17/0/0/9); den nya `search_provider_usage`-tabellen innehåller 0 rader (ingen livepilot). Medvetet ej implementerat: DEL 9 (early-stop i query-loopen - för riskabelt att omstrukturera en väl testad kärnloop utan empiri att motivera besparingen mot, se DOKUMENTATION.md). Se DOKUMENTATION.md för fullständiga detaljer.

---

## SPRINT BRF-025A — TV & Bredband: BRF-sektion, datamodell & manuell registrering

**Status: Klar (2026-08-24). Byggde TV & Bredband-delen av portalen ovanpå den redan befintliga `Agreement`/`AgreementService`/`PriceRecord`/`Supplier`-modellen (BRF-024C bedömde GO). Kartläggningen visade modellen redan var anmärkningsvärt komplett - enda genuina gapet var infrastruktur (nätägare/kommunikationsoperatör/fiber/öppet nät) och "ingår i avgiften". Minsta additiva migration (fem nya kolumner på `agreement_service`, fem nya enumvärden - inga nya evidenskolumner, inga nya tabeller). BRF-detaljsidans "TV & bredband"-kort och det manuella registreringsformuläret fanns REDAN och utökades. Dashboard/`/brfs`-completeness-indikatorn krävde NOLL kodändring (redan generiskt kopplad). En genuin regel-skärpning i completeness (SAKNAS/KRÄVER_GRANSKNING/KLAR istället för bara ja/nej) hittade och fixade en verklig testfixturregression. Livepilot körd mot en isolerad testfixtur (skapad OCH raderad), 0 kvarvarande databasändringar.**

`ServiceType`/tri-state-booleaner/`PriceUnit`/append-only fältevidens med riktiga FK:er till `Source`/`SourceReference` fanns redan. Nya fält: `includedInFee`/`fiberToProperty`/`openNetwork` (samma tri-state-mönster som `groupAgreement`) samt `networkOwnerId`/`communicationsOperatorId` - två nya, EXPLICIT namngivna leverantörsroller mot samma `Supplier`-register (`agreement_service_network_owner_id_fkey`/`agreement_service_communications_operator_id_fkey`), inte en ny tabell. Fem nya `AgreementServiceFieldName`-värden återanvänder de befintliga `valueBool`/`valueSupplierId`-evidenskolumnerna.

Medvetet INGET nytt `TV_AND_BROADBAND`-enumvärde (Agreement-nivå-XOR-prissättningen representerar redan kombinerade gruppavtal, CLAUDE.md §14) och INGEN ny `verificationStatus`-kolumn (`DataQuality` VERIFIED/CALCULATED/INFERRED/UNKNOWN är redan projektets etablerade verifieringsmekanism för fältevidens - `SourceInputDto`s egen kommentar bekräftar att manuell registrering redan default:ar till VERIFIED).

`computeTvBredband()` uppgraderad från en ren boolean ("finns ett Agreement?") till en verifieringsmedveten regel (ingen AgreementService→SAKNAS; minst en men ingen VERIFIED→KRÄVER_GRANSKNING; minst en VERIFIED→KLAR). Detta ändrade en befintlig `work-queue`-testfixtur (ett tomt Agreement-skal räknades tidigare felaktigt som "klart") - fixad, ingen regression i sak, en genuin förbättring.

Livepilot: en isolerad testBRF, ett fullständigt bredbandsavtal registrerat via det riktiga UI:et (Sappa, 1000/1000 Mbit/s, Zitius/iTUX som nätägare/KO, 159 kr/lgh/mån VERIFIED) - renderingen verifierad mot sprintuppdragets layoutexempel, completeness bekräftad SAKNAS→KLAR, dashboard bekräftad räkna med det (`brfWithBroadband: 1`) - därefter helt raderad.

10 nya tester. **1288/1288 tester gröna (100 %)** (upp från 1278). `tsc`/full `eslint`/`nest build`/`prisma validate`/frontend `tsc`/full `eslint`/`next build` rena. Samtliga 12 kontrollerade tabeller EXAKT oförändrade (212/181/4/466/41/29/17/0/0/0/0/9) före/efter hela sprinten. Se DOKUMENTATION.md för fullständiga detaljer.

---

## SPRINT BRF-024E — Skarp SearchProvider & verifierad webb-/årsredovisningsdiscovery

**Status: Klar, men stoppad per eget villkor FÖRE livepilot (2026-08-24). Ingen `SEARCH_API_KEY` fanns i `backend/.env` (verifierat explicit). Providerforskning gjord med aktuell 2026-data (inte gammal kunskap): Google Custom Search JSON API stängt för nya kunder sedan 2025/avvecklas 2027-01-01, Bing Web Search API helt avvecklat 2025-08-11 - båda diskvalificerade. Valde Brave Search API (oberoende sökindex, enkel API-nyckel-auth, svensk targeting) och byggde `BraveSearchProvider` bakom BRF-024D:s oförändrade kontrakt, fullt mocktestad (aldrig ett riktigt API-anrop gjort). Ny `DIRECTORY`-klassificering hindrar katalogsidor (allabolag.se m.fl. - Allabolag explicit re-utrett, ingen aktiv integration finns) från att någonsin bli en webbplatskandidat. Ingen livepilot, ingen kandidatgenerering, 0 databasskrivningar.**

`backend/src/search-discovery/providers/brave-search.provider.ts`: timeout via `AbortController`, API-nyckeln skickas ENDAST som header (aldrig i URL/loggar/fel - explicit testat), HTTP 429→`PROVIDER_RATE_LIMITED` (med `Retry-After`), 401/403/övriga→`PROVIDER_ERROR`, ett för stort svar avvisas, malformad/tom respons tolkas som 0 träffar (inte ett fel). Registry utökad med en `brave`-gren; `SEARCH_PROVIDER=disabled`/utelämnad fortsätter fungera exakt som förut.

18 nya tester (15 provider - disabled/mockad-HTTP/timeout/HTTP-fel/malformad JSON/rate-limit/inga secrets i fel/count-tak/svensk targeting; 3 DIRECTORY-klassificering). **1278/1278 tester gröna (100 %)** (upp från 1260). `tsc`/full `eslint`/`nest build`/`prisma validate`/frontend `tsc`/full `eslint`/`next build` rena. Samtliga 12 kontrollerade tabeller EXAKT oförändrade före/efter (212/181/4/466/41/29/17/78/19/9/0/0). Krävd miljövariabel för nästa steg: `SEARCH_PROVIDER=brave` + `SEARCH_API_KEY=<nyckel från api-dashboard.search.brave.com>`. Se DOKUMENTATION.md för fullständiga detaljer.

---

## SPRINT BRF-024D — SearchProvider & riktig webb-/dokumentdiscovery

**Status: Klar (2026-08-24). BRF-024C fastställde att gapet mellan "BRF-identitet" och "känd webbplats/dokument" beror på att ingen riktig sökmotorintegration någonsin byggts. Denna sprint bygger den generella, leverantörsoberoende `SearchProvider`-arkitekturen (kontrakt/config/query-byggare/klassificering/identitetskontroll/preview-API/kontrollerad kandidatgenerering/UI) - men uppfinner ALDRIG en riktig betald leverantör och skrapar ALDRIG en sökmotors resultatsida. Partille-piloten (10 BRF:er, live mot det riktiga API:et) gav ärligt `PROVIDER_NOT_CONFIGURED` för samtliga - **NO-GO**, 0 databasskrivningar.**

Ny modul `backend/src/search-discovery/`: `SearchProvider`-kontrakt (`SearchQuery`/`SearchResultItem`/`SearchResponse`/`SearchProviderError`), `DisabledSearchProvider` (medveten STUB, samma mönster som övriga discovery-stubbar), en nullable-config-registry (EXAKT samma mönster som `ScbBusinessRegistryModule` - kraschar aldrig appstarten utan credentials), en ren `buildSearchContext()` (uteslutande från redan verifierad Brf-data) och en deterministisk, deduplicerande, hårt budget-kapad `buildSearchQueries()` (OFFICIAL_WEBSITE/ANNUAL_REPORT, ingen URL-gissning).

`normalizeSearchResultUrl()`/`classifySearchResult()`/`dedupeSearchResults()` återanvänder befintlig URL-normalisering oförändrad och klassificerar konservativt (POTENTIAL_WEBSITE/POTENTIAL_ANNUAL_REPORT/IRRELEVANT/UNSAFE_URL/DUPLICATE) - aldrig en identitetsbedömning. Ny `SearchIdentityChecker` återanvänder `buildExternalSourcePageEvidence()`/`PdfIdentityInspector` OFÖRÄNDRADE (samma SafeFetch/robots.txt/SSRF-skydd). Ny `SearchDiscoveryService`: äkta read-only `previewSearchDiscovery()`, `estimateSearchBudget()` (bekräftelsedialog före körning), och två separata, server-omvaliderande kandidatgenererings-metoder som ENDAST anropar `ExternalSourcesService`/`DocumentDiscoveryService`s befintliga `addManualCandidate()` (utökade med en valfri `discoveryMethod`/`notes`-parameter) - ingen parallell skrivväg. Ett enda nytt schematillägg: en nullable `notes`-kolumn på `ExternalSourceCandidate` (matchar `DocumentCandidate.notes`).

Fyra nya endpoints, ny sida `/brfs/discovery/search` (kommunfilter, budgetbekräftelse, expanderbara resultat, två separata bekräftade knappar - inget default-urval). 44 nya tester (5 rena unit-sviter + en integrationssvit med `FakeSearchProvider`/`FakeSafeHttpClient` mot en riktig testdatabas). **1260/1260 tester gröna (100 %)** (upp från 1216). `tsc`/full `eslint`/`nest build`/`prisma validate` (backend) och `tsc`/full `eslint`/`next build` (frontend) rena. Live verifierat: backend startad, samtliga fyra endpoints körda mot de riktiga 10 Partille-BRF:erna, samtliga 15 spårade tabeller EXAKT oförändrade före/efter piloten. Se DOKUMENTATION.md för fullständiga detaljer.

---

## SPRINT BRF-024C — Webbplats, årsredovisning & OCR-pilot för nya Partille-BRF:er

**Status: Klar (2026-08-23). Grundlig kodgranskning + en riktig, live körd read-only förhandsgranskning fastställde att systemets automatiska webbplats-/årsredovisningsupptäckt är strukturellt begränsad till BRF:er med en redan känd webbkälla (bekräftat i kod: `BrfWebsiteProvider`/`SbcWebsiteProvider` kräver `Brf.website`; `HsbProvider`/`RiksbyggenProvider`/`SearchProvider`/`BolagsverketDocumentListProvider` är dokumenterade STUBs). Samtliga 10 nya Partille-BRF:er saknar webbkälla - live-verifierat: 20/21 Partille-BRF:er WEBSITE_MISSING, 1/21 NO_ANNUAL_REPORT_FOUND. Ett genuint, GODKÄNT "0 fynd"-resultat (sprintuppdragets egen DEL 27) - inget fabricerat, ingen ny SearchProvider byggd. 100 % read-only i domändata.**

Ny, genuint read-only `DocumentDiscoveryService.previewAnnualReportDiscovery()` - anropar `provider.discover()` direkt (aldrig `upsertCandidate()`/`DiscoveryRun`) och klassificerar per BRF: WEBSITE_MISSING/NO_ANNUAL_REPORT_FOUND/ANNUAL_REPORT_FOUND/IDENTITY_CONFLICT/TECHNICAL_ERROR. Ny `createCandidatesFromPreviewSelection()` - server-omvaliderande kontrollerad kandidatgenerering FRÅN ett explicit urval, återanvänder den oförändrade, redan idempotenta `upsertCandidate()` (dedup gratis). Ny sida `/brfs/discovery/annual-reports?municipality=X` kombinerar preview/urval/bekräftelse-UI med en kompakt pipeline-batchvy (BRF/Webbkälla/Årsredovisning/Styrelse/TV-Bredband/Nästa steg), byggd av samma completeness-/recommendedAction-motor som `/brfs`.

Eftersom 0 årsredovisningar kunde identifieras blev livepilotens DEL 12-19/20 (urval/import/OCR/styrelseextraktion/TV-Bredband-inventering) N/A för Partille specifikt - ingen data fabricerades för att tvinga fram ett resultat. DEL 14 (lagringsregression) verifierades ändå mot en BEFINTLIG, tidigare importerad handling (Väderkvarnens årsredovisning) - filen finns kvar, oförändrad, och överlevde samtliga `nest build` denna session; backend serverar den fortfarande korrekt. DEL 21: `Agreement`/`AgreementService`/`Supplier`/`PriceRecord` bedömda tillräckliga för en framtida TV & Bredband-sektion - ingen migration behövs, men extraktionspipelinen saknar fortfarande verifierat facit (0 pilotdokument).

9 nya tester. **1216/1216 tester gröna (100 %)** (upp från 1207). `tsc`/full `eslint`/`nest build`/`prisma validate`/frontend `tsc`/full `eslint .`/`next build` rena. Live browserverifierat mot samtliga 21 riktiga Partille-BRF:er. Dataintegritet: samtliga 13 kontrollerade tabeller (`brf`/`brf_candidate`/`document`/`document_candidate`/`document_text`/`board_member`/`brf_contact`/`agreement`/`agreement_service`/`supplier`/`external_source_candidate`/`external_source_finding`/`brf_work_item`) EXAKT oförändrade. GO/NO-GO för BRF-025: databasmodellen GO, extraktionspipelinen NO-GO tills webbkälle-/SearchProvider-gapet är löst. Se DOKUMENTATION.md för fullständiga detaljer.

---

## SPRINT BRF-UI-DASHBOARD — Ny Dashboard-sida

**Status: Klar (2026-08-23). Ny, separat analytisk kontrollpanel `/dashboard` - "Översikt" (`/`) HELT ORÖRD. Ren visualisering via en ny, aggregerad read-only endpoint (`GET /dashboard/overview?municipalityCode=...`), byggd ovanpå oförändrade `ScbCoverageService`/`BrfCompletenessService`. Genuin täckningshistorik (aldrig fabricerad) live-verifierad mot Partilles fyra riktiga SCB-förhandsgranskningar. TV/Bredband-modul visar ärligt tomtillstånd (`Agreement`/`AgreementService` bekräftat tomma). 100 % read-only sprint - samtliga 9 kontrollerade tabeller exakt oförändrade.**

`DashboardService.getOverview()` kartlade först att den befintliga `getSummary()` (Översikt) varken var kommun-scopad eller täckte SCB-population/`BrfCandidate` (dess "candidates" avser `DocumentCandidate`, ett annat begrepp) - byggde därför en ny metod med samma "en batch-fråga per mätvärde"-princip, men återanvänder `ScbCoverageService.listSummaries()`/`getGlobalCoverage()` och `BrfCompletenessService.computeForBrfIds()` OFÖRÄNDRADE. `municipalityCode` valfritt (utelämnad = global vy).

Täckningsutveckling (DEL 7) byggs från riktiga COMPLETED SCB-preview-körningar - kräver minst två för att visas, annars ett explicit "Historik saknas ännu". Live: Partilles faktiska fyrapunkts-progression (`registeredBrf` 0→10→10→20, `knownTotal` 0→21→31→31) - exakt BRF-024B:s verkliga pilotsiffror. Statusfördelning som en beroendefri, tillgänglig segmenterad stapel (`role=img`+`aria-label`+textlegend). Täckningsdiagrammet återanvänder `LineChart` (Statistik-sidan) oförändrat - inget nytt chart-bibliotek.

Featured BRF/Nyligen tillagda BRF återanvänder `BrfCompleteness`/`RecommendedAction`/`reviewLinkForActionType()` oförändrade från `/brfs`. `Brf.registeredAt`s semantik verifierades (kommer från SCB:s "Registreringsdatum" via `BrfCandidate.registrationDate`) innan märkning - "Registreringsdatum", inte "Bildad". Ny sidomenypost "Dashboard" i `Sidebar.tsx` (enda ändringen där) - `app/page.tsx` (Översikt) rördes inte.

Befintliga 12 dashboard-tester körda om oförändrade (endast konstruktoranropet i testfilen uppdaterat för de nya beroendena). `tsc`/full `eslint`/`nest build`/frontend `tsc`/full `eslint .`/`next build` rena. Live browserverifierat: `/dashboard` för både "Alla kommuner" och Partille, Översikt bekräftat oförändrad, sidebarens fasta scroll-beteende fungerar på den nya långa sidan, ingen horisontell overflow vid ~390 px, korrekt H1→H2-hierarki. Dataintegritet: `brf`/`brf_candidate`/`document`/`document_candidate`/`board_member`/`brf_contact`/`agreement`/`agreement_service`/`brf_work_item` - samtliga 9 exakt oförändrade (212/181/4/466/29/17/0/0/9). Se DOKUMENTATION.md för fullständiga detaljer.

---

## SPRINT BRF-024B — Kandidatgranskning, kontrollerad promotion & automatisk coverage-refresh

**Status: Klar (2026-08-23). Batchgodkännande (`POST /brf-candidates/batch-approve`) + kontrollerad batch-promotion (`POST /brf-candidates/batch-promote`) som tunna wrappers runt de OFÖRÄNDRADE `approve()`/`promote()` (BRF-019B/021A) - server-sidig omvalidering per kandidat, aldrig frontend-litande. Ny proveniensvisning (källbadges, flerkälls-jämförelse) och SCB-avvikelseriskflagga (BRF-023C2:s `classifyPopulationDiscrepancy()`, aldrig auto-avvisning) i granskningsvyn. Automatisk, read-only täckningsrefresh efter både kandidatgenerering och promotion löser BRF-024A:s snapshot-begränsning. Livepilot Partille: 10 godkända + 10 promoverade (202→212 BRF:er), samtliga 15 `candidateOnly`-poster förklarade via befintlig discrepancy-motor.**

`getSourceObservations()` - en batch-fråga över `BrfPopulationRunSample` som bygger, per organisationsnummer, listan av distinkta källor (SCB/SvenskBRF) som observerat det i en riktig körning - `BrfCandidate`s egna fält skrivs över av varje ny observation, så detta är enda platsen "observerad från flera källor" kan härledas ifrån. `getDiscrepancyChecks()` läser uteslutande redan persisterade `ScbPopulationDiscrepancyCheck`-rader. **Verkligt fynd:** äldre SvenskBRF-kandidater saknar eget `municipalityCode` - en fallback-uppslagning mot kommunregistret (namn→kod) lades till, annars hade dessa kandidaters kontroller tyst aldrig kopplats.

`batchApprove()` definierar en ny eligibility-gräns för BATCH-vägen specifikt (`candidateStatus=PENDING`) utan att röra den befintliga, medvetet mer permissiva enskilda `approve()` (som fortsatt tillåter godkännande trots t.ex. LOOKUP_ERROR, BRF-019E). `batchPromote()` anropar den oförändrade `promote()` per kandidat i en enkel loop - ingen gemensam transaktion över hela batchen (`promote()` har redan sin egen `$transaction` per kandidat). Resultat per kandidat: APPROVED/SKIPPED/FAILED respektive CREATED/ALREADY_EXISTS_LINKED/SKIPPED/FAILED.

Automatisk coverage-refresh: `/brfs/population` kör om en färsk `startScbPreview()` direkt efter lyckad `create-candidates`; `/brfs/candidates` gör motsvarande per berörd kommun efter lyckad batch-promotion. En misslyckad refresh visar en mjuk notis men rullar aldrig tillbaka eller döljer en lyckad promotion.

**Livepiloten (Partille):** eligible-urval (VERIFIED_BRF, PENDING, inget namnkonflikt) gav exakt de 10 SCB-kandidaterna från BRF-024A, redan org.nr-sorterade. `Brf`-antalet verifierat oförändrat mellan godkännande och promotion (kontrollpunkt). Samtliga 10 promoverade utan fel; fältproveniens (Bolagsverket för namn/form, kandidatobservation för adress/kommun/datum) oförändrad från BRF-021A. Coverage före/efter en ny preview: `registeredCoverage` 15,4 %→30,8 %, `knownCoverage` oförändrad 47,7 % (en Brf-blivande kandidat "faller" aldrig ur känd täckning). Samtliga 15 `candidateOnly`-poster kontrollerade via befintlig "Kontrollera mot SCB" (BRF-023C2, ingen ny kod): 9 DIFFERENT_MUNICIPALITY, 3 INACTIVE, 3 NOT_FOUND_IN_SCB.

18 nya tester (`brf-candidate-batch.integration.spec.ts`). **1207/1207 tester gröna (100 %)** (upp från 1189). `tsc`/full `eslint src`/`nest build`/frontend `tsc`/full `eslint .`/`next build` rena - en fullständig `eslint src`-körning avslöjade 10 pre-existerande, oredigerade fel (fixade). `brf_candidate`/`brf_contact`/`board_member`/`brf_work_item` exakt oförändrade i antal genom hela sprinten. Enda datapåverkan: 10 nya `Brf` (piloten), 15 nya `ScbPopulationDiscrepancyCheck` (utredningen), 1 ny `BrfPopulationDiscoveryRun` (refreshen). Sidofynd: ett orphanat testartefakt-`Brf` från en avbruten körning tidigare i sessionen upptäcktes (via dashboardens kommunfördelning) och städades - korrigerar BRF-024A:s slutrapporterade `brf=203` till det verkliga `202`. Se DOKUMENTATION.md för fullständiga detaljer.

---

## SPRINT BRF-024A — SCB som officiell populationskälla för saknade BRF:er

**Status: Klar (2026-08-23). SCB Företagsregister är nu det praktiska startsteget för att identifiera saknade BRF:er per kommun: SCB=officiell populationskälla, SvenskBRF=kompletterande katalogkälla, Bolagsverket=verifiering, BrfCandidate=granskning, Brf=endast promotion. Ny selektiv, kapad kandidatgenerering (`POST /scb-discovery/previews/:id/create-candidates`, max 50/anrop) delar 100 % av matchnings-/Bolagsverket-/skrivlogiken med helpopulationsflödet (BRF-023B) via en extraherad `processCandidateRecords()`. Partille-pilot: 10 deterministiskt valda kandidater, 10/10 Bolagsverket VERIFIED_BRF, idempotent, `Brf`/`BrfContact` exakt oförändrade.**

Två additiva migrationer anrikar `BrfPopulationRunSample` med 9 fält (adress/postort/registreringsdatum/status/SätesKommun m.fl.) - `sampleToPopulationRecordInput()` kan därmed återskapa en fullständig post för kandidatskapande UTAN ny SCB-hämtning. Ett verkligt säkerhetsfynd upptäcktes och fixades INNAN piloten kördes: den nya endpointen saknade initialt samma `DiscoveryScopeAuthorization`-spärr som den befintliga `startScbDiscovery()` redan kräver - utan fixen hade kandidater kunnat skapas för vilken kommun som helst oavsett administrativt godkännande. `ScbCoverageService` utökad (read-only) med samma anrikade fält plus en `municipalityMismatch`-flagga (kandidatens egen kommun vs SCB:s SätesKommun) - flaggar, ändrar aldrig.

`/brfs/population` fick individuella kryssrutor per saknad SCB-post (ingen "välj alla"-förval), batch-bekräftelse och ett resultatpanel med Bolagsverket-utfall. `/brfs/discovery`/`/brfs/discovery/scb` källväljare omdöpt: "SCB Företagsregister (officiell populationskälla)" / "SvenskBRF (kompletterande katalogkälla)".

**Partille-piloten (live mot riktig SCB/Bolagsverket):** förhandsgranskning - populationTotal=65, existingBrf=10, existingCandidate=11, missing=44, identityConflict=0, invalidOrgNumber=0, svenskBrfObserved=33. 10 kandidater valda deterministiskt (org.nr-sorterat) ur de 44 saknade → samtliga skapade, samtliga Bolagsverket VERIFIED_BRF, `candidateStatus=PENDING` (ingen auto-godkänd/promoverad). Idempotent omkörning: 0 nya dubbletter. Coverage kräver en FÄRSK preview för att reflektera nya kandidater (ögonblicksbild, samma princip som BRF-023E:s kontaktpreview) - efter omkörning: `knownCoveragePercent` 32,3 %→47,7 %, `registeredCoveragePercent` oförändrad 15,4 %, global täckning (Askersund+Partille) 46,3 %→58,5 %.

8 nya tester (7 kandidatgenerering, 1 coverage-metadata/mismatch). **1189/1189 tester gröna (100 %)** (upp från 1181). `tsc`/`eslint` rena. `Brf` exakt oförändrad (203), `brf_candidate` +10 (171→181, exakt piloten), `brf_contact` exakt oförändrad (17) - BRF-023D/E:s kontaktfunktion helt orörd. Ingen WorkQueueExecutor-integration, ingen SvenskBRF-crawl, ingen Göteborg/Mölndal-generering. Se DOKUMENTATION.md för fullständiga detaljer.

---

## SPRINT BRF-023E — SCB kontaktdata i skala & integrerad datakomplettering

**Status: Klar (2026-08-23). BRF-023D:s kontaktpipeline skalad till en persistent, asynkron körning (samma PENDING/RUNNING/COMPLETED/FAILED/CANCELLED-livscykel som Population Discovery, egen minimal `ScbContactPreviewRun`/`ScbContactPreviewItem`-modell). Databasnivå-race-säkerhet (partiellt unikt index), staleness-gate (30 dagar), historik, "SCB-kontakt finns"-tillgänglighetsindikator på `/brfs`/BRF-detaljsidan/dashboarden. Partille-pilot: 65/65 population, 10 matchade BRF:er, 7 med importerbar kontakt, 8 kontaktvärden importerade, idempotens bekräftad live.**

BRF-023D-basen verifierad FÖRST (read-only, DEL 1) - samtliga tre tidigare importerade SCB-kontakter (Väderkvarnen, Stavahagen) bekräftat oförändrade, ingen regression. Ny asynkron körningsmodell (`ScbContactPreviewService.startPreview()`/`runInBackground()`) återanvänder BRF-023D:s matchnings-/klassificeringslogik (`mapScbContactRow`/`classifyContactFieldStatus`/`buildActiveBrfFilterBody`) HELT OFÖRÄNDRAD - endast orkestreringslagret (synkront → persisterat/asynkront) är nytt. Ett partiellt unikt Postgres-index garanterar att en kommun aldrig kan ha två samtidiga aktiva förhandsgranskningar, verifierat med ett riktigt databas-race i testsviten.

Run-skopad import (`resolveItemsForImport()` + oförändrad `ScbContactImportService.importSelected()`, BRF-023D) med en staleness-gate: en förhandsgranskning äldre än 30 dagar (samma tröskel som BRF-023C:s `SCB_COVERAGE_STALE_THRESHOLD_MS`, återanvänd oförändrad) gör inget SCB-anrop vid import - returnerar `SKIPPED_STALE` för samtliga valda poster. Ny `BrfCompletenessService.getScbContactAvailabilityForBrfIds()` - ett rent additivt read-model (alternativ A: secondaryAction/availability-indikator, INGEN ny `BrfActionType`, rör inte `computeRecommendedAction()`), visas som en badge på `/brfs` och en informationsruta på BRF-detaljsidan. Ny `getGlobalContactSummary()` - SUM över senaste COMPLETED-körningen PER KOMMUN, aldrig genomsnitt av procenttal.

**Partille-piloten (live mot riktig SCB):** tillståndskontroll (kommunen bekräftad, 11 registrerade BRF:er, ingen aktiv körning) → FAS A: populationTotal=65, matchedBrfCount=10, noBrfCount=55, withPhone=11, withEmail=45, withBoth=7, withoutContact=16, 0 tekniska fel, 0 ogiltiga/tvetydiga värden → GO → FAS B: 7 av 10 matchade BRF:er hade minst ett importerbart värde (3 saknade helt kontaktuppgift hos SCB) - samtliga 8 tillgängliga värden importerade (Brf Björndammsterrassen, Brf Kvarnfallet i Sävedalen, HSB Brf Anneberg/Måsängen/Bockemossen/Furumossen i Partille, HSB:s Brf Sandfallet i Partille), väl under taket 10 BRF/20 värden. Samtliga verifierade BRF_GENERAL/UNVERIFIED/INFERRED med korrekt proveniens, noll BoardMember/ManagingAgent-ändringar. En andra identisk import gav samtliga `ALREADY_EXISTS` - 0 nya dubbletter.

19 nya tester (17 asynkron livscykel/race/cancel/staleness/run-skopad import, 2 tillgänglighet/global summary). BRF-023D:s 24 tester återanvända helt oförändrade. **1181/1181 tester gröna (100 %)**, `tsc`/`eslint`/`nest build`/frontend `tsc`/`eslint`/`next build` rena, live browserverifierad (Askersund-regression + Partille-piloten). `Brf`/`BrfCandidate` exakt oförändrade (202/171). Enda datapåverkan: 8 nya `BrfContact`-rader (Partille) + naturligt tillkommande preview-data (2 nya `ScbContactPreviewRun`, 82 nya `ScbContactPreviewItem`). Dokumentationsinkonsekvensen för `brf_population_discovery_run` (37 vs 41) kunde inte fastställas read-only (inget sprint-attributionsfält) - kvarstår som en känd, dokumenterad lucka. Se DOKUMENTATION.md för fullständiga detaljer.

---

## SPRINT BRF-023D — SCB företagskontakt: telefon/e-post, proveniens & kontrollerad import

**Status: Klar (2026-08-23). Säker pipeline för SCB Företagsregistrets Telefon/E-post: read-only förhandsgranskning → server-sidig omvalidering → explicit, mänskligt godkänd import → `BrfContact(category=BRF_GENERAL, UNVERIFIED, INFERRED)`. ALDRIG automatiskt klassificerad som styrelseperson/förvaltare. Askersund-pilot: 2 BRF:er, 3 kontaktvärden importerade, live-verifierat på BRF-detaljsidan.**

Nytt kontrakt `ScbBusinessContactObservation` (`scb-business-registry/contact/`) - ren TS-typ, ingen Prisma-modell. `mapScbContactRow()` läser `Telefon`/`E-post` (medvetet uteslutna av BRF-023B:s `mapScbRow()`) via samma exporterade `str()`-hjälpare, återanvänder `normalizeEmailForComparison()`/`normalizePhoneForComparison()` oförändrade. Konservativ validitet: e-post VALID/INVALID, telefon VALID/INVALID/AMBIGUOUS (flera nummer i samma fält → AMBIGUOUS, aldrig gissat).

Ny `ScbContactPreviewService` (`POST /scb-discovery/contact-previews`, synkron - motiverat: bunden av samma count-gräns som BRF-023B, ingen databasskrivning) - återanvänder EXAKT samma aktiva populationsfilter (`buildActiveBrfFilterBody()`, exporterad från BRF-023B:s provider) som resten av SCB-familjen, så INACTIVE/fel-kommun-organisationer (Garvaren 6/Timmerbyn 1) exkluderas automatiskt utan särskild kod. Klassificerar per fält NEW/EXISTING/**DIFFERENT_EXISTING_VALUE**/EMPTY/INVALID mot befintliga BRF_GENERAL-kontakter (medvetet inte "CONFLICT" - en avvikelse betyder inte automatiskt att någon uppgift är fel). Skapar ALDRIG en `BrfContact`.

Ny `ScbContactImportService` (`POST /scb-discovery/contact-previews/import`) - frontend skickar ENDAST org.nr+fält (aldrig ett värde, samma princip som redan etablerad i `ApplyBolagsverketFieldsDto`), servern gör en egen färsk SCB-uppslagning innan skrivning. Alltid BRF_GENERAL/UNVERIFIED/INFERRED. Ett avvikande SCB-värde skriver aldrig över en befintlig kontakt - blir en ny, additiv rad. Idempotent (samma värde importerat två gånger ⇒ `ALREADY_EXISTS`, ingen dubblett). Endast VALID-värden importeras.

Ny sida `/brfs/population/contacts` (kommunväljare, förhandsgranskning, kryssrutor per fält, tvåstegsbekräftad import). Ett verkligt UI-gap hittades och fixades under arbetet: `GET /brfs/:brfId/board-contact` exponerade inte `sourceReference.source`, så en SCB-importerad kontakt hade felaktigt visats som "Manuellt registrerad" - fixat med samma include-mönster som granskningsköns `REVIEW_INCLUDE` redan använder.

41 nya tester, alla gröna. **1174/1174 tester gröna (100 %)** (upp från 1133). `tsc`/`eslint`/`nest build`/frontend `tsc`/`eslint`/`next build` rena. Live browserverifiering av hela FAS A (verkliga Askersund-siffror: 17 population, 2 matchade BRF:er, 5 telefon/12 e-post/5 båda/5 inga, 0 tekniska fel) + FAS B (3 kontaktvärden importerade, verifierat på BRF-detaljsidan). `Brf`/`BrfCandidate` exakt oförändrade (202/171). Enda datapåverkan: 3 nya `BrfContact`-rader. En förbefintlig, orelaterad test-städbugg (`brf-bolagsverket-compare.service.integration.spec.ts`, ett oskopat `sourceReference.deleteMany()`) upptäcktes och fixades. Se DOKUMENTATION.md för fullständiga detaljer.

---

## SPRINT BRF-023C2 — Datakvalitetskontroll av SCB-populationsavvikelser

**Status: Klar (2026-08-23). Garvaren 6 (CANDIDATE_ONLY-fyndet från BRF-023C) utredd till rotorsak: INACTIVE - SCB Företagsstatus="Är ej längre verksam" (kod 9, Slutdatum 2013-07-02), trots att Bolagsverket klassificerar den som VERIFIED_BRF (olika begrepp - juridisk form vs operationell status). Den tidigare BRF-specifikt hårdkodade `KNOWN_PORTAL_ONLY_REASONS`-tabellen (en post för Timmerbyn 1) ersatt av en HELT GENERELL, ren `classifyPopulationDiscrepancy()`-funktion (åtta möjliga orsakskoder, noll hårdkodade organisationsnummer) + en ny, minimal, append-only `ScbPopulationDiscrepancyCheck`-persistens. Ny explicit "Kontrollera mot SCB"-admin-action (targeted org.nr-uppslagning, read-only för Brf/BrfCandidate, återanvänder befintlig rate limiter). Coverage-matematiken exakt oförändrad (17/2/15/0/11,8 %/100 %).**

Ny, generell pure-funktion `classifyPopulationDiscrepancy()` (`brf-discovery/population-discrepancy.ts`)
- klassificerar VARFÖR en organisation är PORTAL_ONLY/CANDIDATE_ONLY (org.nr saknas i den filtrerade SCB-populationen) från verifierade SCB-attribut, i en fast prioritetsordning: ORG_NUMBER_MISMATCH → WRONG_LEGAL_FORM → DIFFERENT_MUNICIPALITY → NOT_REGISTERED → INACTIVE → SOURCE_DATA_CONFLICT/UNKNOWN/NOT_FOUND_IN_SCB. Ingen BRF-specifik kod - Timmerbyn 1 (DIFFERENT_MUNICIPALITY, Malung 2023) och Garvaren 6 (INACTIVE) klassificeras genom EXAKT samma mekanism.

Ny `ScbDiscrepancyService`: `getLatestCheck()`/`getLatestChecksBatch()` är READ-ONLY (aldrig ett SCB-anrop - detta är vad `ScbCoverageService.getDetail()` nu använder istället för den borttagna hårdkodade tabellen, så `/brfs/population` fortsatt ALDRIG triggar SCB vid vanlig sidvisning). `checkOrganisation()` är den ENDA muterande/SCB-anropande metoden i hela BRF-023C/023C2-familjen - ett targeted `fetchCompanies()`-anrop (org.nr-filter, inte kommun-filter) via den redan rate-limiterade `ScbBusinessRegistryClient`, utlöst uteslutande av ett explicit UI-klick (`POST /scb-discovery/coverage/:municipalityCode/discrepancy-check`), rör ALDRIG `Brf`/`BrfCandidate`.

Ny minimal, motiverad modell `ScbPopulationDiscrepancyCheck` (migration `20260826090000`) - append-only, provenance via Source/SourceReference (`SourceType.EXTERNAL_API`). UI:t visar nu strukturerad avvikelseinformation (Avvikelseorsak/Detalj/Källa/Kontrollerad) istället för en fri textrad, med "Orsak ej fastställd" som ärligt default för allt som ännu inte kontrollerats.

20 nya tester (10 rena för klassificeraren, 10 integrationstester mot en riktig PrismaService med mockad SCB-klient - täcker bl.a. att `getDetail`/`getLatestCheck` aldrig gör ett implicit SCB-anrop, att kontrollen är read-only för Brf/BrfCandidate, och att coverage-matematiken är identisk med/utan en persisterad kontroll). **1133/1133 tester gröna (100 %)**, `tsc`/`eslint`/`nest build`/`prisma validate` rena, båda apparna byggda, live browserverifierad (inkl. ett verkligt knappklick). `Brf`/`BrfCandidate` exakt oförändrade (202/171) - enda datapåverkan: 3 nya `ScbPopulationDiscrepancyCheck`-rader (2 obligatoriska/motiverade targeted SCB-kontroller + 1 UI-verifiering). Se DOKUMENTATION.md för fullständiga detaljer.

---

## SPRINT BRF-023C — SCB populationsöversikt, täckningsgrad & avvikelseanalys

**Status: Klar (2026-08-23). Administrativ populationsöversikt (`/brfs/population`) - ren läsmodell ovanpå BRF-023B:s redan persisterade SCB-data, gör aldrig ett eget SCB-anrop. Askersund-avvikelsen (3 Portal-BRF:er vs 2 SCB EXISTING_BRF) utredd till rotorsak: Bostadsrättsföreningen Timmerbyn 1 har SCB-säte i Malung, inte Askersund (verifierat via en targeted SCB-uppslagning) - en genuin datadiskrepans, inte ett kodfel. Live: officialPopulation=17, registeredBrf=2, knownCandidates=15, missing=0, portalOnly=1, candidateOnly=1, knownCoverage=100 %.**

Ny `ScbCoverageService`/`ScbCoverageController` (`GET /scb-discovery/coverage`, `/coverage/global`, `/coverage/:municipalityCode`)
- läser UTESLUTANDE redan persisterade `BrfPopulationDiscoveryRun`/`BrfPopulationRunSample`-rader (samma klassificering som `ScbPopulationDiscoveryService`, bara omdöpt till täckningsvokabulär: REGISTERED_BRF/KNOWN_CANDIDATE/MISSING/IDENTITY_CONFLICT/INVALID_ORG_NUMBER). Ny PORTAL_ONLY/CANDIDATE_ONLY-jämförelse (Brf/BrfCandidate-rader vars org.nr saknas i SCB-populationen, Brf prioriterad vid dubbelträff). Härledd status COUNT_ONLY/ANALYZED/STALE/ERROR - HELT schemafri (ingen ny kolumn/tabell): en COMPLETED-körning med totalBrfRecords=0 är per definition "bara räknad, aldrig hämtad" (garanterat av BRF-023B:s count/fetch-mismatch-gate). Global täckning = SUM(kända)/SUM(population) över ENDAST ANALYZED-kommuner, aldrig medelvärdet av procenttalen (explicit testat).

Minsta additiva ändring i `ScbPopulationDiscoveryService`: `EXISTING_BRF` sparas nu också som sample-rad (tidigare uteslutet) och gränsen höjd till SCB:s egen 2000-per-anrop-gräns - krävdes för att coverage ska kunna visa VILKET org.nr som registrerades. Ett read-only, engångs `countMunicipality()`-anrop per Göteborg/Mölndal/Partille (samma siffror 1574/156/65 som BRF-023B, denna gång faktiskt persisterade) ger dem synliga som COUNT_ONLY. Ny sida `/brfs/population` (översiktstabell, täckningsbar, kommundetalj med filter/sök/länkar - ALDRIG en mutationsknapp) + en liten dashboardpanel på `/`.

9 nya integrationstester (mot en riktig PrismaService - `ScbCoverageService` anropar aldrig SCB, "mockad vid SCB-gränsen" per definition uppfyllt) plus en avsiktlig regressionsuppdatering i en BRF-023B-test. **1113/1113 tester gröna (100 %)**, `tsc`/`eslint`/`nest build`/`prisma validate` rena, båda apparna byggda, live browserverifierad. Inga schemaändringar. Enda datapåverkan: 4 nya BrfPopulationDiscoveryRun-rader (read-only), samtliga övriga räknade tabeller (Brf/BrfCandidate/Document/DocumentCandidate/BoardMember/BrfContact/ExternalSourceCandidate/DiscoveryScopeAuthorization/BrfWorkItem) oförändrade. Se DOKUMENTATION.md för fullständiga detaljer.

---

## SPRINT BRF-023B — SCB Population Discovery: kommunvis preview, jämförelse & kontrollerad kandidatgenerering

**Status: Klar (2026-08-23). Fullständig, live-pilotad SCB-baserad population-discovery-pipeline - HELT SEPARAT från den befintliga SvenskBRF-baserade Population Discovery. Askersund-pilot: preview (17/2/7/8/0/0) + explicit skarp kandidatgenerering (8 nya BrfCandidate, samtliga Bolagsverket-VERIFIED_BRF, noll dubbletter, Brf-tabellen oförändrad). Läs-only count-kontroll av Göteborg (1574)/Mölndal (156)/Partille (65) - samtliga under 2000-gränsen.**

Ny, parallell `ScbPopulationDiscoveryService` (`brf-discovery/scb-
population-discovery.service.ts`) - medvetet INTE en generalisering av
`BrfPopulationDiscoveryService` (hårdkodad mot SvenskBRF). Återanvänder
ENDAST de redan providerneutrala byggstenarna (matcher, `BrfCandidateService`,
Bolagsverket-verifieringsgate, `DiscoveryScopeAuthorizationService` - redan
helt provider-generisk, noll ändringar krävdes). Ny `ScbBusinessRegistryPopulationProvider`
(count-före-fetch, `SCB_MAX_FETCH_ROWS=2000`-gräns) + `normalizeScbOrgNumber()`
(Luhn-baserad, hanterar SCB:s två org.nr-format). Fem ömsesidigt
uteslutande klassificeringar delade av preview och skarp körning:
EXISTING_BRF/EXISTING_CANDIDATE/NEW_CANDIDATE_POTENTIAL/IDENTITY_CONFLICT/
INVALID_ORG_NUMBER (den sistnämnda deltar aldrig i kandidatgenerering -
kan inte Bolagsverket-verifieras). Eget API-namnrymd `/scb-discovery/*`
(rör inte `/brf-discovery/*`) och egen frontend-sida `/brfs/discovery/scb`
(kommun-`<select>` istället för fritext-sökområde). Tre additiva schemafält
på `BrfPopulationDiscoveryRun` (migration `20260825090000`).

**Live-pilot (riktigt certifikat, riktig SCB-data, Askersund):** SCB
COUNT = 17 (identiskt med BRF-023A:s oberoende count). Preview:
2 EXISTING_BRF, 7 EXISTING_CANDIDATE, 8 NEW_CANDIDATE_POTENTIAL, 0
konflikter, 0 ogiltiga org.nr. Explicit skarp kandidatgenerering (efter
aktiverad authorization): **8 nya BrfCandidate skapade, samtliga
Bolagsverket-VERIFIED_BRF, samtliga VERY_HIGH identity confidence**, de 7
redan existerande SvenskBRF-kandidaterna korrekt re-observerade (inga
dubbletter, SQL-verifierat). `Brf`-tabellen oförändrad (202/3 Askersund).
Tre-källors jämförelse: Portal=3, SvenskBRF=11 (8 PENDING+3 IMPORTED),
SCB=17 (2 matchar Portalen exakt - en ärlig, oförklarad avvikelse
rapporterad, ingen gissning). Read-only count: Göteborg=1574,
Mölndal=156, Partille=65 (samtliga under 2000-gränsen, ingen fetch
gjord).

**Bugg upptäckt och fixad UNDER live-verifieringen** (aldrig fångad av
`tsc`/jest, bara av en riktig `nest start`): `ScbPopulationDiscoveryService`s
nullable providerparameter saknade ett explicit `@Inject(...)` - unions-
typer reflekteras som `Object` av TypeScript, vilket fick Nest att kasta
`UnknownDependenciesException` vid uppstart. Fixat med samma mönster som
`BolagsverketCandidateVerificationService` redan använder.

**Känd begränsning:** `scripts\start.ps1` kunde inte tillförlitligt
starta backend i denna specifika arbetsmiljö (spawnad process avslutades
tyst) - kringgicks pragmatiskt genom att köra `npm run start:dev` direkt
i bakgrunden, vilket i sin tur var det som avslöjade DI-buggen ovan. Se
DOKUMENTATION.md för fullständig felsökning.

40 nya tester (9 org-nummer + 22 provider + 9 orkestrering, samtliga
mockade vid SCB-gränsen, orkestreringstesterna mot en riktig dev-databas
- samma mönster som befintliga Population Discovery-integrationstester).
**1104/1104 tester gröna (100 %)**, `tsc`/`eslint`/`nest build`/`prisma
validate` rena, både backend och frontend (en senare fullsvit-körning
visade en enstaka, icke-reproducerbar flaka i en orelaterad fil - grön
vid isolerad körning, se DOKUMENTATION.md). Se DOKUMENTATION.md för
fullständiga detaljer.

---

## SPRINT BRF-023A — SCB Företagsregister: säker anslutning & API-inventering

**Status: Klar (2026-08-23). Ren inventeringssprint - INGEN BRF-import. Säker mTLS-anslutning mot SCB:s allmänna Företagsregister verifierad (CERTIFIKATANSLUTNING: OK). Köpta kategorier/variabler inventerade mot VERKLIG API-åtkomst. Juridisk form 53="Bostadsrättsföreningar" och SätesKommun (ej arbetsställe-kommun) bekräftade live. SCB COUNT ASKERSUND = 17.**

Ny, helt isolerad `ScbBusinessRegistryClient` (`backend/src/scb-business-registry/`)
- MEDVETET separerad från `ScbStatisticsClient` (PxWebApi,
`statistics/scb/`), som är en annan SCB-tjänst med annan autentisering
(öppet API vs mTLS-klientcertifikat). Konfiguration
(`SCB_FORETAGSREGISTER_CERT_PATH`/`_CERT_PASSWORD`/`_BASE_URL`) läses
fail-safe från miljövariabler, samma `null`-mönster som Bolagsverket -
statustexten skriver ALDRIG ut certifikatsökväg (innehåller SCB:s
API:Id) eller lösenord. `secrets/` lades till explicit i `.gitignore`
INNAN certifikatet hanterades (var redan otrackat).

Endast layout FÖRETAG (JE) - sju endpoints (koptakategorier/
kategoriermedkodtabeller/kodtabell/koptavariabler/variabler/
raknaforetag/hamtaforetag). Live-verifiering (`npm run
pilot:scb-business-registry`, egen read-only CLI): mTLS fungerade vid
första försöket. Inventering mot verklig åtkomst (inte bara PDF-
dokumentationen): **23 köpta kategorier, 14 köpta variabler**.
Bekräftat via riktigt API-anrop: Juridisk form kod **53 =
"Bostadsrättsföreningar"**; **SätesKommun** (företagsnivå, 4-siffrig
kod, matchar exakt Municipality-registrets `code`-fält - Askersund
"1882"="1882") är den korrekta säteskommun-variabeln, tydligt skild
från den generiska "Kommun (huvudarbetsställe)"-kategorin (arbetsställe-
nivå, ej köpt). Webbplats-fält finns INTE alls i SCB:s Företagsregister.

Räknetest: **SCB COUNT ASKERSUND = 17** (Juridisk form=53 +
SätesKommun=1882, Företagsstatus/Registreringsstatus=1) - exakt ETT
count-anrop, request-formen hittad via SCB:s egna hjälpsidor istället
för gissad. Ingen `Brf`/`BrfCandidate`/discovery-run/work item/
`ExternalSourceCandidate` skapades.

25 nya, helt mockade tester (aldrig ett riktigt certifikat/lösenord/
internetanrop - inkl. dedikerat test att hemligheter aldrig läcker i
felmeddelanden). **1064/1064 tester gröna (100 %)**,
`tsc`/`eslint`/`nest build`/`prisma validate` rena. Inga
schemaändringar. Samtliga domänräkningar oförändrade (Brf=202,
BrfCandidate=163, Document=4, DocumentCandidate=466, BoardMember=29,
BrfContact=6, ExternalSourceCandidate=78, ExternalSourceFinding=19,
BrfWorkItem=9). Se DOKUMENTATION.md för fullständiga detaljer.

---

## SPRINT BRF-022C — Webbplats- & kontaktdiscovery + kontrollerad pipeline

**Status: Klar (2026-08-21). Utökar executorns vitlista med FIND_WEBSITE/FIND_CONTACTS (nu 5 av 9 actiontyper exekverbara). Ny precondition-gate hindrar FIND_CONTACTS utan en verklig, godkänd källa. Efter ett avslutat jobb visar arbetskön nu BRF:ens FÄRSKT omberäknade nästa steg - men skapar ALDRIG ett nytt work item automatiskt. Mänsklig granskning förblir helt oexekverbar, bekräftat live mot Kallkällans facit från BRF-022B.**

`ExternalSourcesService.runDiscovery()` (BRF-004/018) och
`BoardContactService.runSearch()` (BRF-021C) kopplades in i executorn
OFÖRÄNDRADE - ingen ny pipeline-logik. Viktig kartläggningsinsikt:
`runDiscovery()` VERIFIERAR bara en redan känd `Brf.website` - ingen
sökmotorintegration finns (CLAUDE.md §2), så 0 fynd är ett äkta, väntat
resultat för en BRF utan känd webbadress. Ny precondition i
`brf-recommended-action.ts` (DEL 9): FIND_CONTACTS markeras `blocked`
utan en `APPROVED`/`CRAWLED` `ExternalSourceCandidate` - annars hade
åtgärden kunnat erbjudas utan att ha något att söka i.

Ny batchad `nextRecommendedAction` per `COMPLETED`-post i
`WorkQueueService.list()` (samma återanvända completeness-batch som
`isStale`) - `/work-queue` visar "Nästa steg: X" med antingen en
"Lägg nästa steg i arbetskön"-knapp (kräver ett aktivt klick, ALDRIG
automatiskt) eller en granskningslänk till en av de tre BEFINTLIGA
granskningsvyerna (`/external-sources/review`, `/documents/candidates`,
`/board-contacts/review` - alla stödde redan `brfId`-filtrering, inget
nytt granskningssystem byggt). Ny `BrfCompletenessService.
getActiveWorkItemSummaryForBrfIds()` gör en väntande posts
inaktuell-status synlig på BRF-detaljsidan och `/brfs`, inte bara
`/work-queue`.

14 nya tester (FIND_WEBSITE/FIND_CONTACTS verklig körning +
precondition-gate, REVIEW_BOARD fortsatt blockerad, nextRecommendedAction,
stale-synlighet, Kallkällan read-only-facit). **1039/1039 tester gröna
(100 %)**, `tsc`/`eslint`/`nest build`/`next build`/`prisma validate`
rena i backend+frontend. Inga schemaändringar. Livepilot: FIND_WEBSITE
(Brf 2-rumsstandard, ärligt 0 fynd) och FIND_CONTACTS (Brf Galeasen
Linnéstaden, ärligt 0 nya fynd - redan sökt tidigare). Samtliga
domänräkningar oförändrade förutom `BrfWorkItem` (7→9, de två nya
COMPLETED-piloterna) - de fem BRF-022A-pilotposterna rörda ALDRIG. Se
DOKUMENTATION.md för fullständiga detaljer.

---

## SPRINT BRF-022B — Arbetskörning v1: Executor för årsredovisning, OCR & styrelseextraktion

**Status: Klar (2026-08-20). Kopplar en KONTROLLERAD exekverare till BRF-022A:s arbetskö - men uttryckligen bara för `FIND_ANNUAL_REPORT`/`RUN_OCR`/`EXTRACT_BOARD`, de tre rent maskinella åtgärderna utan granskningssteg. Övriga sex förblir icke-exekverbara. Ingen automatisk worker-loop - allt kräver explicit, bekräftad start.**

Ny `WorkQueueExecutorService` (`backend/src/work-queue/work-queue-executor.service.ts`)
kopplar de tre vitlistade åtgärderna till redan befintliga, OFÖRÄNDRADE
tjänster: `DocumentDiscoveryService.runDiscovery()` (BRF-004),
`OcrService.runOcr()` (BRF-021B2, +en valfri progress-callback) och
`BoardExtractionService.runForDocument()` (BRF-021B/B3) - ingen ny
pipeline-logik. Atomisk claim (`updateMany({where:{status:'PENDING'}})`,
Postgres radlås garanterar exakt en vinnare av två samtidiga anrop) +
revalidering precis före claim (`isActionStillApplicable()`, BRF-022A) -
en post vars behov försvunnit under väntetiden markeras
`COMPLETED/NO_LONGER_APPLICABLE`, ALDRIG `FAILED`. Sekventiell
exekvering (max concurrency 1) upprätthålls av en enkel in-memory
promise-kedja (`executionChain`), ingen extern jobbkö-infrastruktur.

Ny resultatmodell på `BrfWorkItem` (migration
`20260822090000_brf_022b_work_item_results`): `resultOutcome`
(`SUCCESS`/`NO_LONGER_APPLICABLE`), `resultSummary`, litet `resultData`-
JSON (dokument-id:n, sidräkningar - aldrig PDF-/OCR-textdumpar). Nya
endpoints `POST /work-queue/:id/start`, `POST /work-queue/batch-start`,
`POST /work-queue/:id/retry` (FAILED→ny post, historik bevaras).
`/work-queue`-UI fick Starta (med bekräftelsedialog)/Försök igen/
resultat/genuin OCR-sidprogress/klient-side elapsed-räknare/expanderbar
detaljrad. BRF-detaljsidan visar "Datakomplettering pågår" vid ett
aktivt RUNNING-jobb och hämtar om automatiskt när det är klart.
Orphan recovery vid backend-uppstart (kvarvarande RUNNING→FAILED med
systemorsak) - men rör ALDRIG en PENDING-post.

18 nya integrationstester (RIKTIGA OCR-/styrelseextraktion-körningar
mot syntetiska fixturer, atomisk claim verifierad med parallella
DB-anrop, max concurrency verifierad, orphan recovery, felisolering).
**1025/1025 tester gröna (100 %)**, `tsc`/`eslint`/`nest build`/
`next build`/`prisma validate` rena i backend+frontend. Livepilot: 2
verkliga jobb - EXTRACT_BOARD på HSB Brf Kallkällan i Göteborg (9
riktiga, UNVERIFIED styrelsepersoner skapade) och FIND_ANNUAL_REPORT på
Brf Antennen (0 kandidater, ärligt resultat). Den ursprungligen
planerade RUN_OCR-piloten (HSB Brf Korndahl i Mölndal) hoppades
medvetet över - dess original-PDF saknas fysiskt pga en redan känd,
separat lagringsbugg (BRF-021B2) - ersattes av FIND_ANNUAL_REPORT per
sprintuppdragets egen DEL 26. Samtliga övriga domänräkningar
oförändrade; de fem BRF-022A-pilotposterna rörda ALDRIG. Se
DOKUMENTATION.md för fullständiga detaljer.

---

## SPRINT BRF-022A — Smart nästa åtgärd & arbetskö

**Status: Klar (2026-08-20). Löser BRF-021D:s kända begränsning (strikt linjär `nextAction` kunde dölja en mer brådskande senare åtgärd). Ny semantisk prioriteringsmotor + ett minimalt persistent arbetskösystem (`BrfWorkItem`) - ENDAST skapande/avbrytande av köposter i denna sprint, ingen exekvering. 022B (exekverare) är INTE påbörjad.**

Ny `backend/src/brf/brf-recommended-action.ts` ersätter den gamla
strikt linjära `deriveNextAction()` med en explicit, icke-poängbaserad
prioritetsordning (`KRAVER_GRANSKNING` > `BLOCKERAD` > `PAGAR` >
`SAKNAS` > `SOKT_INGA_FYND` > `KLAR`) över samtliga sex completeness-
steg samtidigt. Väderkvarnen (tidigare felaktigt "Leta efter webbplats")
rekommenderar nu korrekt "Granska styrelse". Ny `BrfActionType`
(tio värden inkl. `NONE`) gör åtgärden till data - `label`/`reason`/
`sourceStep`/`blocked`/`requiresHumanApproval` per rekommendation. Delad
`isActionStillApplicable()` valideras BÅDE vid skapande av en arbetspost
(backend, aldrig bara frontend - t.ex. `RUN_OCR` kräver ett faktiskt
`OCR_REQUIRED`-dokument) OCH vid läsning (upptäcker om en PENDING-post
blivit inaktuell sedan BRF:ens data ändrats).

Ny modell `BrfWorkItem` (migration `20260821090000_brf_022a_work_queue`)
- `actionType`/`status` (PENDING/RUNNING/COMPLETED/FAILED/CANCELLED)/
`priority`/`reason`/`isManualOverride`, deduplicerad service-sidan (samma
BRF+actionType kan inte köas dubbelt medan en aktiv post finns). Ny
`WorkQueueService` + API (`POST /work-queue`, `POST /work-queue/batch`,
`GET /work-queue`, `POST /work-queue/:id/cancel`) och ny `/work-queue`-
sida. `/brfs` fick multi-select + en batch-actionbar med
klientberäknad sammanfattning ("N valda - X Leta webbplats, Y Kör OCR")
INNAN posterna skapas. Dashboard fick en liten "Arbetskö"-panel,
BRF-detaljsidan visar "I arbetskö →" när en aktiv post finns.

13 nya enhetstester + 17 nya integrationstester (mot riktig databas,
inkl. ett read-only test mot riktiga Väderkvarnen). **1007/1007 tester
gröna (100 %)**, `tsc`/`eslint`/`nest build`/`next build`/
`prisma validate` rena i backend+frontend. Livepilot mot 5 genuint olika
BRF:er gav 5 olika åtgärdstyper (REVIEW_BOARD/MANUAL_REVIEW/
FIND_WEBSITE/REVIEW_CONTACTS/RUN_OCR). Samtliga domänrader (Brf=202,
BrfCandidate=163, Document=4, BoardMember=20, BrfContact=6, Agreement=0,
ExternalSourceCandidate=78) oförändrade - endast 5 nya `brf_work_item`-
rader tillkom. Se DOKUMENTATION.md för fullständiga detaljer.

---

## SPRINT BRF-021D — BRF-arbetsflöde & datakomplettering

**Status: Klar (2026-08-20). Sammanhållet, READ-ONLY arbetsflöde för varje BRF - sex steg (grunduppgifter/webbkälla/årsredovisning/styrelse/kontakt/TV-bredband) härledda deterministiskt från redan lagrad data. Väderkvarnen, Stavahagen och Timmerbyn 1 verifierade mot riktig data och gav tre genuint olika, korrekta resultat.**

Ny, ren statusmotor (`backend/src/brf/brf-completeness.ts`, ingen
databasåtkomst) med sex statusvärden (`KLAR`/`PAGAR`/`KRAVER_GRANSKNING`/
`SAKNAS`/`SOKT_INGA_FYND`/`BLOCKERAD`) och ett deterministiskt
`nextAction` (första icke-klara steget i en fast kedjeordning). Ett
tillägg till sprintuppdraget krävde att kontaktsteget skiljer INTE SÖKT
från SÖKT/INGA FYND (härlett från `BoardContactSearchRun`, BRF-021C) -
Väderkvarnen (som faktiskt sökts men gav 0 fynd) visar nu korrekt
"Sökt - inga fynd" istället för generiskt "Saknas". Delade Prisma-
where-filter (`brf-completeness-filters.ts`) återanvänds identiskt av
både `/brfs`-filtrering och Dashboard-räkningar - filtrering sker i
databasen (EXISTS/NOT EXISTS-SQL), aldrig genom att hämta alla 202 BRF:er
till minnet. Batchad `BrfCompletenessService` gör EXAKT åtta frågor
oavsett antal BRF:er (ingen N+1).

Ny `GET /brfs/:id/completeness`, `GET /brfs` utökad med sju
filterflaggor + `completeness` per rad, Dashboard fick en ny, separat
"Datakomplettering"-panel (medvetet skild från den befintliga
"Datatäckning"-panelen). `/brfs` fick en kompakt statuskolumn (sex
färgade prickar + nästa steg), BRF-detaljsidan fick ett nytt kort överst
med klick-för-att-scrolla till befintliga sektioner - ingen data
duplicerad.

15 nya enhetstester (10 obligatoriska fixturer + 5 extra). **977/977
tester gröna (100 %)**, `tsc`/`eslint`/`nest build`/`next build`/
`prisma validate` rena i backend+frontend. Inga schemaändringar. Sprinten
var helt read-only - samtliga produktionsräkningar (Brf=202,
BrfCandidate=163, Document=4, BoardMember=20, BrfContact=6, Agreement=0)
identiska med värdena innan sprinten. Se DOKUMENTATION.md för
fullständiga detaljer.

---

## SPRINT BRF-021C — Offentliga kontaktvägar & aktuell styrelse

**Status: Klar (2026-08-20). Generell, källspårad pipeline för föreningskontakt/rollbaserad kontakt/personbunden styrelsekontakt/förvaltarkontakt byggd - tydligt åtskild från BRF-021B/B3:s historiska årsredovisningsstyrelse. Väderkvarnens 2020-suppleanter uppgraderas ALDRIG automatiskt till "aktuella". Väderkvarnen-piloten gav ärligt 0 kandidater/fynd (ingen registrerad webbplats).**

Kartläggningen visade att nästan hela pipelinen redan fanns (BRF-015/016/
018/021B): `ExternalSourceCandidate`, `BoardContactService`, `BoardMember`/
`BrfContact`, konfliktdetektion, granskningskö, manuell registrering - allt
återanvänt oförändrat eller utökat additivt. Enda schemaändringen:
`BrfContact` fick sex nya, default-/nullbara fält (`category`
BRF_GENERAL/BOARD_ROLE/MANAGING_AGENT + `role`/`managingAgentId`/
`agentType`/`contactPersonName`/`label`) - ingen parallell modell. Ny,
delad samlokaliseringsregel i `board-contact-extractor.ts` kopplar e-post/
telefon till EN namngiven person ENDAST när de står i samma block (aldrig
för en delad brevlåda) - `annual-report-board-extractor.ts` (BRF-021B3)
ärver förbättringen automatiskt. Ny klassificeringsmodul
(`contact-classification.ts`) skiljer GENERAL/ROLE/oklassificerad e-post/
telefon utan att någonsin gissa en personkoppling. En `MANAGER_PAGE`-källa
hoppar helt över styrelseextraktion och taggar alla fynd ovillkorligt
MANAGING_AGENT. Ny stale-markering (OUTDATED) vid omcrawl, med ett fångat
och fixat kantfall (ett tillfälligt hämtningsfel fick INTE tolkas som att
data försvunnit). Ny read-only jämförelse mot en årsredovisnings styrelse
(`compareToAnnualReport()`) klassificerar SAME_PERSON_FOUND_CURRENT/
NOT_FOUND_CURRENT/AMBIGUOUS - "inte hittad" tolkas aldrig som "har
lämnat". UI omstrukturerad i fyra tydligt separerade block (Förenings-
kontakt/Aktuell styrelse/Förvaltare/Styrelse enligt årsredovisning).

16 nya integrationstester (samtliga DEL 25-scenarier) + 10 nya
enhetstester (klassificering/normalisering) + 4 nya samlokaliserings-
tester. **962/962 tester gröna (100 %)**, `tsc`/`eslint`/`nest build`/
`next build`/`prisma validate` rena i backend+frontend. UI verifierad live
i webbläsare mot Väderkvarnens sida. Väderkvarnen-piloten kunde INTE testas
mot en riktig extern webbkälla (ingen registrerad webbplats) - samtliga
nya kodvägar är istället verifierade via integrationstester mot
realistiska HTML-fixturer. Ingen produktionsdata skapad/ändrad för
Väderkvarnen utöver två tomma körningsrader. Se DOKUMENTATION.md för
fullständiga detaljer.

---

## SPRINT BRF-021B3 — Robust styrelseextraktion från verkliga årsredovisningar

**Status: Klar (2026-08-20). Extraktorn förbättrades generellt med ett nytt grupp-rollextraktionslager och en formaliserad fyranivås rollbevisprincip (EXPLICIT INDIVIDUELL > EXPLICIT GRUPP > SÄKERT MEDLEMSKAP [i praktiken aldrig säkert tillämpbart] > INFERENS [FÖRBJUDEN]). Omkörd mot Väderkvarnens redan OCR-lästa verkliga årsredovisning: 2 BoardMember (Britt-Marie Petersén, Ove Rosén, SUPPLEANT) extraherades korrekt, medan de tre otaggade huvudnamnen och båda revisorerna korrekt INTE extraherades.**

Ny modul `extractGroupRoleClauses()` i `annual-report-board-extractor.ts`
hittar explicita grupprollsatser ("med A och B som suppleanter", "ROLL:
A, B", "A, B (ROLL)", "A och B som ROLL") via fyra prioriterade, förankrade
mönster, validerar varje namnlista via den befintliga `splitPersonNames()`
och konsumerar matchad text via en `occupied`-intervallmekanism så
svagare mönster inte kan omtolka redan bunden text. `locateBoardSections()`
(plural) ersätter den singulära varianten internt - skannar nu alla sidor,
med global (inte per-sida) prioritering mellan specifika och generiska
markörer. Revisor-uteslutning härdad till ett ovillkorligt slutfilter.
Delad kod (`board-contact-extractor.ts`, BRF-016) fick en additiv
teckenklassutökning (é/è/á/à/ü) för verkliga svenska namn som "Petersén" -
verifierat regressionsfritt mot BRF-016s egna 59 tester.

12 nya golden-fixture-tester (samtliga 10 sprintuppdraget krävde + 2
extra). **932/932 tester gröna (100 %)**, `tsc`/`eslint`/`nest build`/
`next build` rena i backend+frontend. Live-pilot körd via det riktiga
API:et mot Väderkvarnens redan OCR-lästa dokument (ingen ny import/OCR),
idempotens bekräftad (andra körning: 0 nya, 2 uppdaterade), UI verifierad
i webbläsare. Ingen schema-/API-/frontend-kodändring. NIVÅ 3 (bar
sammansättningslista utan rollord) implementerades MEDVETET INTE som
automatisk regel - se DOKUMENTATION.md för den fullständiga motiveringen.
Se DOKUMENTATION.md för fullständiga detaljer.

---

## SPRINT BRF-021B2 — OCR-pipeline & verklig styrelsepilot

**Status: Klar (2026-08-20). OCR fungerar tekniskt utmärkt (10/10 sidor, 87 % konfidens, Väderkvarnens riktiga årsredovisning 2020). Board-extraction gav ärligt 0 fynd — en genuin gräns i en tvetydig mening, inte ett tekniskt fel. VIKTIGT UPPTÄCKT: en pre-existing bugg hade förlorat de fysiska filerna för ALLA fyra dokument i projektet — fixad, Väderkvarnens fil återställd, de tre andra kräver ny uppladdning av användaren.**

Testsviten gjordes 100 % grön INNAN OCR-arbetet (DEL 0): den kvarvarande
"Askersund/Bjuv"-missen var felaktig testdesign (exakt jämförelse mot en
delad, legitimt växande tabell), fixad generellt med `arrayContaining`.

Ny modul `backend/src/ocr/` (`tesseract.js` + `@napi-rs/canvas`, valt
efter genomförbarhetstest — kör helt i Node-processen, inget externt CLI,
ingen dokumentuppladdning till någon extern tjänst). `POST /documents/
:id/ocr`, aldrig automatisk. Producerar samma `DocumentText`-kontrakt som
native extraktion (`TEXT_EXTRACTED`, skiljs bara via `extractionMethod=
OCR`) — nedströms kod (board-extraction, sök) behöver aldrig veta
källan. Additiv migration: `DocumentStatus.OCR_RUNNING`, `DocumentText.
ocrEngine`.

**Allvarligt infrastrukturfynd:** `LocalFilesystemStorageProvider`s
default-lagringssökväg var `__dirname`-baserad och hamnade därför inuti
`dist/` — en katalog `nest build` (deleteOutDir:true) raderar VID VARJE
ombyggnad, inklusive rutinmässiga verifieringsbyggen. Detta hade tyst
förlorat de fysiska filerna för samtliga fyra `Document`-rader i hela
projektet (databasraderna såg fortsatt korrekta ut). Fixat generellt
(rotkatalog nu `process.cwd()`-baserad, regressionstestad). Väderkvarnens
fil återställdes genom att hämta om från den redan kända källan (SHA-256
verifierad identisk — en reparation, ingen ny import). De tre andra
BRF:ernas dokument (Kallkällan/Korndahl/Linnégatan) kunde INTE återställas
— utanför scope, ingen känd källa — användaren behöver ladda upp
originalen på nytt.

Live-pilot: Väderkvarnens redan importerade årsredovisning 2020 OCR:ades
(10/10 sidor, 87,4 % snittkonfidens, ~31s) — namn/org.nr/"Styrelsen"/
"Ordförande" alla korrekt lästa. Board-extraction (BRF-021B, oförändrad)
hittade sektionen men 0 styrelsemedlemmar: den verkliga meningen
("sammansättning: A, B, C med D och E som suppleanter") saknar explicit
roll för A/B/C, och ett "default till ledamot" avvisades medvetet efter
analys (signatursidan antyder att en av dem faktiskt är ordförande — ett
default hade riskerat en KONFIDENT FEL roll). Ingen specialkodning av
Väderkvarnen gjord. En separat, genuint generell buggfix (radbrytningar i
OCR-text bröt ett "Namn, Roll"-per-rad-format) hittades under UI-
verifieringen och regressionstestades.

15 nya tester (6 OCR-integrationstester mot en RIKTIG, lokalt byggd
"skannad" PDF-fixtur + 2 regressionstester + befintliga). **919/919
tester gröna (100 %)**, `tsc`/`eslint`/build rena. Se DOKUMENTATION.md
för fullständiga detaljer.

---

## SPRINT BRF-021B — Styrelseextraktion från årsredovisning

**Status: Klar (2026-08-20). Extraktionspipeline (BoardMember.reportingYear, board-extraction-modul, UI) byggd/testad/UI-verifierad. Askersund-piloten (Väderkvarnen→Stavahagen→Timmerbyn) stoppade ärligt vid OCR_REQUIRED - projektet har ingen OCR-motor och sprinten fick inte bygga en.**

Kartläggning bekräftade att `BoardMember` redan hade ett förberett, oanvänt
`documentId`-fält (BRF-015) - ingen ny modell behövdes, bara ett nytt
`reportingYear Int?`-fält (migration `20260820150000_brf_021b_board_
reporting_year`) som en strikt årsnyckel, skild från webbkällors
fritext-`termYear`. Ny modul `backend/src/board-extraction/`: deterministisk
sektionslokalisering (svenska styrelsemarkörer, två prioritetsnivåer) +
textsegmentering + full återanvändning av BRF-016:s befintliga
namn-/rollextraktionsmotor (`extractBoardMembers`) - ingen parallell
extraktor. Ny endpoint `POST /documents/:documentId/board-extraction/run`.
Dedupnyckel `(brfId, documentId, role, namn, reportingYear)` gör flera års
rapporter samexisterande utan att skriva över varandra. Ny UI-sektion
"Styrelse enligt årsredovisning ÅR" i `BoardContactCard` - medvetet HELT
separat från "Aktuell styrelse" (som är fel etikett för en enda historisk
rapport).

Ingen av Askersunds tre BRF:er hade en registrerad webbplats - en ny,
generell manuell dokumentkandidat-registrering (`POST /brfs/:brfId/
document-discovery/candidates`, samma identitets-/robots-/importflöde som
automatisk discovery) lades till för detta fall. Väderkvarnens enda
tillgängliga årsredovisning (2020) importerades men blev `OCR_REQUIRED`
(skannad PDF) - Stavahagen/Timmerbyn saknade dokument helt. Ärligt
rapporterat, inte gömt. Golden path verifierades istället end-to-end mot
ett tillfälligt, fullständigt raderat testdokument: extraktion,
idempotens, årsseparation och UI fungerar korrekt.

En pre-existing, generell bugg hittades och fixades under
UI-verifieringen: `frontend/src/lib/api.ts`s `getJson()`/
`getJsonWithApiError()` kastade på en tom 200-body (Nests beteende för
`null`-returnerande endpoints) istället för att returnera `null` - detta
tystade tyst redan hämtad data i flera "senaste körning"-vyer via en
omgivande `Promise.all`. Fixat generellt.

13 nya tester (7 rena funktionstester + 6 integrationstester). **907
tester (906 gröna + 1 förbefintlig, orelaterad Askersund/Bjuv-miss - se
BRF-021A)**, `tsc`/`eslint`/build rena i backend+frontend. Se
DOKUMENTATION.md för fullständiga detaljer.

---

## SPRINT BRF-021A — Candidate → BRF Promotion

**Status: Klar (2026-08-20). Den saknade promotion-mekanismen (BrfCandidate → Brf) är byggd, testad och live-pilotad mot Askersunds tre godkända kandidater. 199 → 202 BRF:er, ingen dubblett, de 8 kvarvarande Askersund-kandidaterna orörda.**

Utlöst av en read-only utredning samma dag av "3 nya Askersund-BRF:er
syns inte i registret" - bekräftade att `approve()` aldrig skapat en
`Brf` (§31, avsiktligt sedan BRF-019B) och att ingen annan kod gjorde det
heller. Ny `BrfCandidateService.promote()` (`POST /brf-candidates/:id/
promote`) är nu den enda koden som får skapa/länka en `Brf` från en
kandidat - separat steg från `approve()`. Preconditions: `APPROVED` +
`VERIFIED_BRF` + giltigt org.nr + ingen namnkonflikt. Idempotent och
dubblettskyddat (matchande org.nr länkar till befintlig `Brf` istället
för att duplicera) - allt i en `$transaction`. Fältkälla: org.nr/
officiellt namn/organisationsform kommer FRÅN Bolagsverket-verifieringen
(aldrig SvenskBRF:s overifierade text); `status`/`businessDescription`
lämnas ärligt `null`. `BrfFieldEvidence` skrivs för de Bolagsverket-
källade fälten. Ny UI: bekräftelsedialog ("Lägg till som BRF") på
kandidatsidan, "BRF tillagd"-status + "Visa BRF →"-länk efter promotion;
körningshistorikens rader/"Nya kandidater"-kolumn länkar nu till
granskningskön; ny text om granskningsflödet efter en skarp körning.

9 nya integrationstester (`brf-candidate-promote.integration.spec.ts`).
Live-pilot (via riktiga HTTP-anrop mot den nya endpointen, INTE SQL): Brf
Väderkvarnen, Brf Stavahagen i Askersund, Brf Timmerbyn 1 - samtliga
`promotionOutcome: CREATED`. Verifierat: `Brf`-antal 199→202,
`BrfCandidate`-antal oförändrat 163, alla tre synliga på `/brfs` och i
Översiktens kommunfördelning, de 8 återstående PENDING Askersund-
kandidaterna orörda. **894 tester (893 gröna + 1 förbefintlig, orelaterad
miss orsakad av verklig produktionsdata - se DOKUMENTATION.md)**,
`tsc`/`eslint`/build rena i backend+frontend. Se DOKUMENTATION.md för
fullständiga detaljer.

Även denna dag: en synlig, lokalt beräknad "Förfluten tid"-räknare
(MM:SS/HH:MM:SS) vid både förhandsgranskningens och den skarpa
discoveryns progressbar - grön/fet stil medan en körning pågår, fryser
vid avslutad körning, ingen backend-polling.

---

## SPRINT BRF-019J2 — Verifiering av pagineringsfixen + kommun/postort-matchningsfix

**Status: Klar (2026-08-20). Mölndal-avvikelsen (143/0/120/23 vs facit 143/22/120/1) var INTE en räknebugg - rotorsaken var att RÅ scope/postort jämfördes mot Brf.municipality (kommun) istället för den klassificerade kommunen. Fixat generellt, ingen Göteborg-preview.**

Nya live-previews: **Partille 33/8/24/1** (3 katalogsidor, 100 % teknisk
täckning, ~9s) och **Mölndal 143/22/120/1** (4 katalogsidor, 100 %
teknisk täckning, ~26s) - Mölndal matchar nu det historiska facit exakt.
Rotorsak till den tidigare 143/0/120/23-avvikelsen: BRF-019J:s live-pilot
använde av misstag scope "Molndal" (utan diakritiskt tecken) som sedan
jämfördes RÅTT mot `Brf.municipality` ("Mölndal") - alla 22 äkta
matchningar föll ut som falska `IDENTITY_CONFLICT`. Djupare granskning
visade att detta var ett GENERELLT fel: `matchAgainstExistingBrf()`s
tredje argument var ALLTID rå scope/postort, aldrig den klassificerade
kommunen från `classifyScope()` - vilket skulle ge falska konflikter för
VARJE LOCALITY-scope (t.ex. "Mölnlycke" mot lagrad kommun "Härryda"),
inte bara vid diakritikavvikelser. **Fixat generellt** (`municipalityName`
skickas nu igenom och används för identitetsjämförelsen; rå scope
används oförändrat för allt annat) - ingen Mölndal-specialkod. Org.nr
bekräftat (kodgranskning + nya tester) vara oförändrat primär
identitetsnyckel - kommunjämförelsen avgör bara EXACT_MATCH vs
IDENTITY_CONFLICT, aldrig OM en match finns. Ny UI-text i preview:
"Källa: SvenskBRF · Ej verifierat mot Bolagsverket".

2 nya regressionstester (LOCALITY-scope ger inte falsk konflikt;
GENUIN kommunavvikelse ger fortfarande konflikt - säkerhetskontrollen
kvar). **885 tester gröna**, `tsc`/`eslint`/build rena i backend+frontend.
Se DOKUMENTATION.md för fullständiga detaljer.

---

## SPRINT BRF-019I3 — Discovery UI: Kommun-dropdown & nytt sidnamn

**Status: Klar (2026-08-20). Ren UI-sprint - ingen discovery-logik ändrad, ingen ny run körd.**

`/brfs/discovery` döpt om till "Leta upp & lägg till BRF:er" (`<h1>` +
sidebar-etikett, URL/route oförändrad). Kommunfältet bytt från
fritext/datalist till en riktig `<select>` fylld från EXAKT samma
`GET /municipalities` som redan fanns (BRF-019I2) - 290 kommuner,
klientsidigt sorterade med `localeCompare('sv-SE')` (Å/Ä/Ö korrekt
sist), disabled "Välj kommun"-placeholder (inget förval). Sökområde/
postort förblir separat och fritt redigerbart - kommunval fyller bara i
ett startförslag. **Fynd:** databasens egen `ORDER BY name` sorterar
INTE Å/Ä/Ö enligt svenska regler (Postgres-collation) - löst i frontend,
inte via en migration, och regressionstestat.

`tsc`/`eslint`/builds rena i backend+frontend. **878 backend-tester
gröna** (1 nytt sorteringstest). Full webbläsarverifiering: rubrik,
select med 291 options (verifierat korrekt sorterade + label-koppling),
Härryda→Mölnlycke-flödet, körningshistorik följer scope. Ingen
preview/discovery kördes. Dataintegritet oförändrad
(`Brf`/`BrfCandidate`/`DiscoveryScopeAuthorization`/`Municipality`
orörda). Se DOKUMENTATION.md för fullständiga detaljer.

---

## SPRINT BRF-019J — Persistent & skalbar Population Preview

**Status: Klar (2026-08-20). Förhandsgranskning är nu ett riktigt, asynkront, persistent jobb (`mode=PREVIEW`) - löser Göteborg-fyndet (>17 min synkront HTTP-anrop, resultat förlorat vid klientdisconnect). Ingen Göteborg-run körd (stoppregel).**

`BrfPopulationDiscoveryRun` utökad med `mode` (`DISCOVERY`/`PREVIEW`,
default `DISCOVERY`) istället för en parallell jobbmodell - samma
run-tabell/statusmaskin/orphan recovery som skarp discovery (BRF-019C).
Den gamla synkrona `POST /brf-discovery/preview` är BORTTAGEN, ersatt av
`POST /brf-discovery/previews` (asynkron, svarar `{id, status:"PENDING"}`
direkt) + `GET .../previews/:id`, `GET .../previews?scopeValue=`,
`GET .../previews/:id/items`, `POST .../previews/:id/cancel`.
`SvenskBrfPopulationProvider` instrumenterad med deterministiska
källkvalitetsräknare (katalogsidor/detaljsidor försökta-lyckade-
misslyckade, timeouts/404/omdirigeringsfel/övriga fel/tolkningsfel/
dubbletter/hub-länkar, mappade från `SafeFetchError.reason`) + upp till
10 felprov/kategori, samt kooperativ avbrytning och löpande progress. Ny
modell `BrfPopulationRunSample` persisterar en begränsad, representativ
sample-lista (max 50 nya kandidater + felproven) - full population
lagras medvetet inte rad-för-rad. **Hård databasinvariant:** en trigger
på `brf_candidate` blockerar varje försök att koppla en kandidat till en
PREVIEW-körning, verifierat med test.

Frontend (`/brfs/discovery`): "Förhandsgranska" startar och pollar det
nya jobbet; sidan läser automatiskt SENASTE preview för aktuellt
sökområde vid varje scopebyte (ingen klientside-state krävs för
"navigera bort, återvända"). Tydligt märkt "FÖRHANDSGRANSKNING ·
READ-ONLY" (skiljt från "SKARP DISCOVERY"-märket på den befintliga
körningssektionen). Visar källkvalitet, teknisk crawltäckning (%),
felprov per kategori, sample-lista med trunkeringsnotis, samt en liten
preview-historik för scopet.

`npx tsc --noEmit`/`eslint` rena i backend+frontend. Full backend-testsvit:
**877 tester, samtliga gröna** (11 nya i en dedikerad
`brf-population-preview.integration.spec.ts`: omedelbart PENDING-svar,
PENDING→RUNNING→COMPLETED, 0 `BrfCandidate`/`Brf`-ändring, resultat
läsbart av en helt fristående service-instans efter simulerad
klientdisconnect, källkvalitet persisteras korrekt, sample-trunkering,
orphan recovery, 409 vid samtidig preview för samma scope, discovery
oberoende av pågående preview, ingen authorization krävs, kooperativ
avbrytning). Live-pilot mot RIKTIG svenskbrf.se-data (Partille: 33/8/24/1,
100 % teknisk täckning, ~16s; "Mölndal": 143/0/120/23, `sampleTruncated`
verifierad live, körd helt UTAN klientanslutning på ~1min 49s) samt
webbläsarverifiering av auto-laddning av senaste preview. **Fynd:**
"Mölndal"-preview hittar `MAX_CATALOG_PAGES`-säkerhetsgränsen (50) istället
för en naturlig tom-sida-stopp - flaggat som uppföljningsarbete, INTE
åtgärdat i denna sprint (utanför scope: providerns pagineringslogik).
Se DOKUMENTATION.md och slutrapporten för fullständiga detaljer.

---

## SPRINT Dev Environment Hardening — Processisolering & härdad launcher

**Status: Klar (2026-08-20). Infrastruktur/processhantering, ingen produktfunktion. `scripts\start.ps1`/`stop.ps1`/`restart.ps1`/`status.ps1` härdade mot en konkret, levande identitetsbugg som upptäcktes under en read-only inventering.**

En read-only inventering (processträd, portägarskap, Docker/WSL-nivå)
visade att BRF-Portalen redan hade en egen PowerShell-launcher (ej
tidigare dokumenterad här), och att dess `stop.ps1` skulle ha missat en
verklig, levande BRF-backend-process eftersom dess kommandorad
(`node --enable-source-maps dist/src/main.js`) saknar projektsökväg -
identiteten fanns bara i förfaderns (bash) kommandorad. Ny, testbar modul
`scripts\lib\ProcessIdentity.psm1` klassificerar nu SAME_PROJECT/
OTHER_PROJECT/UNKNOWN via egen kommandorad + hela förfaderkedjan (aldrig
enbart PID/portnummer). `start.ps1` gör idempotent preflight och skriver
en verifierbar `.runtime\dev-processes.json` (gitignorad); `stop.ps1`
verifierar varje state-post mot den levande processen (PID+CommandLine+
CreationDate) innan den dödar HELA processträdet; `restart.ps1` pollar
`/health`/`/` istället för fast sleep; `status.ps1` visar
identitetsklassificering per port + read-only isoleringskoll av
Stadsnätsportalens portar.

19 nya deterministiska tester (`ProcessIdentity.Tests.ps1`, fixture-data,
inga riktiga processer), alla gröna, inkl. regressionstest för det
verkliga fyndet. Fullständig live-verifiering mot faktiska, körande
BRF-Portalen-processer: stop → inga PID:n kvar (varken wrapper eller
djupare barn) → start → korrekt state → andra stop → alla 6 efterkommande
per tjänst hittade och dödade → restart → hälsopollning bekräftade
backend/frontend uppe. Stadsnätsportalens process-ID:n oförändrade genom
hela verifieringen. Docker Compose-nivån bekräftade fullständig isolering
(separata projekt/volymer/nätverk `brf-portalen` vs `prisportal-stadsnat`).
`CLAUDE.md` uppdaterad med launcher-regler och concurrency-policy. Se
DOKUMENTATION.md och slutrapporten för fullständiga detaljer.

---

## SPRINT BRF-019I2 — Svenskt kommunregister & discovery-dropdown

**Status: Klar (2026-08-20). Officiellt, komplett 290-kommunregister ersätter BRF-019I:s lilla manuella lista - ett verkligt datakorruptionsförsök upptäcktes och åtgärdades under sprinten.**

Live-verifierad källa: SCB PxWebApi v2:s egna kodlistor
(`vs_RegionKommun07EjAggr` = 290 kommuner, `vs_RegionLän99EjAggr` = 21
län) - samma API som redan används av `ScbStatisticsClient` (BRF-020C).
Ny, additiv `Municipality`-modell (kod, namn, länskod/-namn, `active`
ALDRIG DELETE) importerad idempotent (`POST /municipalities/refresh`,
manuell, ingen schemaläggning). `scope-classification.ts` skriven om att
slå mot registret istället för en hårdkodad 3-kommunslista - Kungsbacka
(BRF-019I:s explicit nämnda begränsning) klassificeras nu korrekt.

**Viktigt fynd under sprinten:** ett tidigt, o-källisolerat testförsök
av refresh()-logiken råkade inaktivera alla 290 riktiga kommuner -
upptäcktes omedelbart via loggen, ingen oupptäckt skada. Åtgärdat
genom en injicerbar `source`-parameter som skopar all
jämförelse/skrivning till en källtagg - strukturellt omöjligt för test
att röra riktig data hädanefter. Full verifiering (test + webbläsare)
bekräftade riktig data intakt efter fixen.

Frontend: ny sökbar kommun-dropdown (native `<datalist>`, 290 kommuner)
på `/brfs/discovery`, separat från det befintliga sökområdesfältet -
fyller i ett redigerbart startförslag, aldrig en gissning. Full testsvit
(866 tester), lint, typecheck, build rena. Webbläsarverifierat: dropdown
med kommuner från Kiruna till Malmö, Kungsbacka, Härryda, Härryda+
Mölnlycke (fullständig preview 38/0/38/0), Partille, Mölndal - ingen
skarp run startad. Dataintegritet bekräftad oförändrad. Se
DOKUMENTATION.md och slutrapporten för fullständiga detaljer.

---

## SPRINT BRF-019I — Administrerbar Discovery + kommun/ort-separation

**Status: Klar (2026-08-20). `/brfs/discovery` är nu en admin-konsol utan hårdkodad allowlist - en verklig modellbrist (ort behandlad som kommun) rättad.**

Live-verifierade FÖRST (innan kod ändrades) att svenskbrf.se katalogiserar
efter POSTORT, aldrig kommun - Partille/Mölndal/Mölnlycke/Göteborgs egna
sidtitlar säger alla "bostadsrättsföreningar i postort X". Mölnlycke↔
Härryda (SCB-kod 1401) verifierat mot officiella källor, inte gissat.

Ny, additiv modell `DiscoveryScopeAuthorization` ersätter den hårdkodade
`PRODUCTION_ALLOWED_MUNICIPALITIES` - aktivering/inaktivering av skarp
discovery kräver inte längre kodändring. `BrfPopulationScopeType` utökad
icke-destruktivt med `LOCALITY`/`UNKNOWN`. En ny, ren
`scope-classification.ts` klassificerar mot två MYCKET små, manuellt
verifierade listor (tre SCB-kommuner + Mölnlycke) - allt annat blir
ärligt `UNKNOWN`, aldrig en gissning. Partille/Mölndal (redan godkända
sedan BRF-019B/F) backfyllda till `productionEnabled=true` via ett
engångsskript.

Backend är fortsatt absolut säkerhetsgräns: `start()` kontrollerar
persistent authorization, gäller även direkta API-anrop. Nya endpoints
(`GET/POST /brf-discovery/authorizations`, `PATCH .../:id`, ingen
DELETE). Frontend omskriven till admin-konsol: fältet heter nu
"Sökområde", visar klassificering ("Mölnlycke / Ort · Härryda kommun"),
har en EGEN bekräftelsedialog för aktivering (skild från
start-bekräftelsen), och en admin-tabell över alla sökområden.

Full testsvit (854 tester, 16 nya), lint, typecheck, build rena.
Webbläsarverifierat live mot riktiga svenskbrf.se-data för alla fyra:
Partille/Mölndal (aktiverade, preview fungerar, ingen run startad),
Mölnlycke (ej aktiverad, korrekt klassificerad, aktiveringsdialog
verifierad och avbruten utan att skapa authorization), Göteborg (ej
aktiverad, ingen ny preview behövdes). Dataintegritet bekräftad
oförändrad. Se DOKUMENTATION.md och slutrapporten för fullständiga
detaljer.

---

## SPRINT BRF-019H — Sök & starta BRF Discovery per kommun

**Status: Klar (2026-08-20). `/brfs/discovery` är nu arbetsytan för valfri kommun — en bekräftad UI/backend-inkonsekvens löst.**

Verifierade FÖRST (innan ändring): backend tillät redan `['Partille',
'Mölndal']` (BRF-019F) men frontend hade fortfarande hårdkodat
`["Partille"]` och en föråldrad text — "Starta discovery" var alltså
onödigt inaktiverad för Mölndal. Löst genom ett nytt, litet read-only
`GET /brf-discovery/config`-endpoint som frontend nu alltid frågar —
backend är source of truth, aldrig hårdkodat i UI igen.

Ny kommunnormalisering (`normalizeMunicipalityName()`, trim + Titel
Case, å/ä/ö oförändrade, INGEN fuzzy-stavningskorrigering) tillämpad
vid HTTP-gränsen (DTO:erna) — löser en verklig risk där
"mölndal"/"MÖLNDAL"/"Mölndal " kunde lagras/jämföras som olika värden.
`preview()` returnerar nu en kapad (50) read-only detaljlista över
potentiellt nya föreningar (namn/org.nr/källa) — ingen ny datamodell.
Körningshistorik kan nu filtreras per kommun.

Frontend omskriven: produktionsstatus visas INNAN klick, explicit
bekräftelsedialog innan en skarp körning ("Du är på väg att skapa upp
till N nya kandidater... Befintliga BRF-rader ändras inte."), löpande
körningsstatus (alla befintliga run-fält), direktlänk till
`/brfs/candidates?municipality=X`, dynamisk UI-text.

Full backend-testsvit (839 tester, 8 nya), lint, typecheck, build rena.
Webbläsarverifierat live mot RIKTIGA svenskbrf.se-data: Partille
(gemener), Mölndal (VERSALER) — bägge fungerade fullt ut inkl.
detaljlistan och bekräftelsedialogen (avbruten, ingen körning
startad); Göteborg — blockerad status bekräftad omedelbart, förhands-
granskning tillåten och verifierad startad. Dataintegritet bekräftad
oförändrad (`Brf`=199, `BrfCandidate`=146, `Document`=3,
`DocumentCandidate`=465); en enda läckt testartefakt (en `FAILED`-run
från ett tidigt testförsök) upptäcktes och städades bort efter
signaturkontroll. Ingen ny kommun lades till i produktionsallowlistan
(utanför scope). Se DOKUMENTATION.md och slutrapporten för fullständiga
detaljer.

---

## SPRINT BRF-020C2 — Statistik UX & kommunanalys

**Status: Klar (2026-08-20). `/statistics` förädlad från teknisk v1 till komplett analysvy - ingen ny extern datakälla, ingen ny modell.**

Före-analys (live, innan ändring) avslöjade huvudbristen: diagrammen
(inkl. byggnadsperiod) styrdes av en EGEN combobox, helt frikopplad från
kommunväljaren överst - en verklig UX-brist, inte en datalucka. Löst:
när en specifik kommun väljs styr den nu ALLA diagram; en separat
väljare visas bara i jämförelseläget.

Sidan omstrukturerad i tydliga sektioner (Kommunjämförelse/Översikt,
Utveckling, Bostadsbestånd, BRF-Portalen, Källor). Nytt: kompakt
jämförelsediagram för andel bostadsrätt; deterministisk (ej AI)
förändringsinformation sedan 1990; `MunicipalityCard` delad i två
fysiskt avgränsade block ("OFFICIELL STATISTIK · SCB" vs "BRF-PORTALEN ·
lokal databas") som inte kan förväxlas; fullständig kandidatstatus-
uppdelning (alla 7 `BrfCandidateStatus`, även 0) plus ett separat
Bolagsverket-verifieringsblock (2 nya count-fält, additivt); ny
Källor-sektion med SCB-tabell/period/hämtad per tabell och en diskret
färskhetssignal.

Mobil (390px) genuint verifierad denna gång via en injicerad iframe-
teknik (kringgick `resize_window`s miljöbegränsning) - sidans eget
innehåll är fullt responsivt. En förbefintlig, appbred begränsning
upptäcktes samtidigt: `Sidebar.tsx` saknar mobilkollaps helt (utanför
scope, påverkar alla sidor). Accessibility: aria-label + sr-only-
textsammanfattning på diagrammen, aria-pressed på kommunväljaren, ren
rubrikhierarki, förbättrad textkontrast.

Ingen migration. Additiva API-fält (`notBrfCandidateCount`,
`identityConflictCandidateCount`, `fetchedAt`/`sourceUpdatedAt` på
tidsserier), inga brytande ändringar. Dataintegritet bekräftad
oförändrad: `Brf`=199, `BrfCandidate`=146, `Document`=3,
`DocumentCandidate`=465, `OfficialStatisticSnapshot`=789 (ingen
SCB-refresh behövdes). Full testsvit (823 tester), lint, typecheck och
build rena. Se DOKUMENTATION.md och slutrapporten för fullständiga
detaljer.

---

## SPRINT BRF-020C — STATISTIK v1: SCB Snapshots & ny Statistik-sida

**Status: Klar (2026-08-19). Ny STATISTIK-sida i produktion, byggd på server-side SCB-snapshots.**

Byggde en ny "STATISTIK"-huvudsektion (`/statistics`) som kombinerar redan
live-verifierad officiell SCB-statistik (BRF-020B:s facit) med portalens
egna siffror för Göteborg, Mölndal och Partille — utan att invänta
Företagsregister-åtkomst (BRF-020B2: `ACCESS_REQUIRED`) och utan att visa
någon officiell BRF-population eller täcknings-%.

Ny generisk modell `OfficialStatisticSnapshot` (idempotent unik nyckel,
`breakdown` medvetet `""` istället för `null`) fylld via en isolerad
`ScbStatisticsClient` (mönster återanvänt från `BolagsverketHttpClient`).
Fyra mått: `POPULATION` (TAB628), `DWELLINGS_TOTAL`/`DWELLINGS_TENURE_BRF`
(TAB824), `DWELLINGS_BY_BUILDING_PERIOD` (TAB822) — plus ett lokalt
DERIVED mått, andel bostadsrätt, uttryckligen märkt `isDerived: true`.
Manuell refresh (`POST /statistics/refresh/scb`), transaktion per metric
så ett SCB-avbrott aldrig raderar/nollställer tidigare giltig data
(stale-fallback verifierat i test). Read-only API döljer SCB:s
tabell-id:n/json-stat2-format helt för frontend. Portalens egna siffror
visas i ett separat block, aldrig blandat med SCB-data.

Frontend: kommunväljare, jämförelsekort, två beroendefria SVG-
linjediagram och ett stapeldiagram (medvetet inget nytt chart-bibliotek),
konsekvent källmärkning. En verklig datakorruptionsrisk i testsviten
(hårdkodade riktiga kommunkoder trots fiktiv tabellkonfiguration)
upptäcktes och åtgärdades innan den kunde köras mot skarp data.

789 nya rader i `official_statistic_snapshot`; verifierat oförändrat:
`Brf`=199, `BrfCandidate`=146, `Document`=3, `DocumentCandidate`=465,
`Agreement`/`AgreementService`=0. Full testsvit (823 tester), lint,
typecheck och build rena. Skarp refresh körd två gånger — idempotent.
Samtliga siffror för alla tre kommuner matchar BRF-020B:s facit exakt,
verifierat både via API och webbläsare. Se DOKUMENTATION.md och
slutrapporten för fullständiga detaljer.

---

## SPRINT BRF-020B2 — SCB Företagsregister: Officiell BRF-population per kommun

**Status: Klar (2026-08-19). Ren dokumentationsanalys. Resultat: ACCESS_REQUIRED. Noll kod ändrad, noll databasändring.**

Besvarade huvudfrågan: kan SCB Företagsregister ge ett officiellt antal
BRF (juridisk form 53) per kommun? **DEL 2:** inga credentials/certifikat
hittades i projektet (`.env`, källkod) - nätverksdelen mot detta API
stoppades. **DEL 1:** SCB:s officiella "Variabelbeskrivning API"-PDF
hämtad och läst direkt från scb.se.

**Två viktiga, precisa fynd:** (1) SCB Företagsregister har TVÅ separata
kommunbegrepp - `Säteskommun` (företagsnivå, samma förvaltaradress-risk
som Bolagsverket) och `Kommun` (arbetsställenivå, fysisk plats) - SCB:s
eget dokument korsreferererar dem explicit. Vilket som är korrekt för en
BRF utan anställda kunde inte verifieras utan åtkomst. (2) SCB:s
`Företagsstatus` ("verksam"/"ej verksam") bygger på moms-/F-skatt-/
arbetsgivarregistrering - en helt normal BRF utan anställda skulle
sannolikt felaktigt klassas som "ej verksam". Ett separat fält `Status
hos Bolagsverket` är den juridiskt relevanta statusindikatorn.

Resultatklassificering: **C — ACCESS_REQUIRED.** Konkret ansöknings-
checklista (scbforetag@scb.se, vilka uppgifter, vilken auth-form) levererad
i slutrapporten. Dataintegritet bekräftad oförändrad. Se DOKUMENTATION.md
och slutrapporten för fullständiga detaljer.

---

## SPRINT BRF-020B — SCB/Bolagsverket Statistical Data Discovery

**Status: Klar (2026-08-19). Ren READ-ONLY datadiscovery. Ingen STATISTIK-sida byggd, ingen databasändring.**

Live-verifierade (inte gissade) vilka officiella data som kan hämtas
maskinellt inför en framtida STATISTIK-sida (BRF-020C). SCB PxWebApi v2
kartlagd via dess egen OpenAPI-spec: bas-URL, samtliga endpoints, och
verifierade gränser (150 000 celler/anrop, 30 anrop/10 sek, CC0-licens).
Kommunkoder bekräftade: Göteborg=1480, Mölndal=1481, Partille=1402. Riktiga
siffror hämtade för alla tre kommuner (bostadsbestånd/upplåtelseform,
byggnadsperiod, folkmängd).

**Viktigaste fyndet:** ingen officiell källa ger idag ett rent, direkt
svar på "antal BRF per kommun" åtkomligt utan vidare steg. SCB:s
Företagsregister har `juridisk form 53 = Bostadsrättsföreningar` (bekräftat)
men kräver en certifikatbaserad ansökan (gratis sedan 2025-06-26, inte en
öppen tjänst). Bolagsverkets API (redan produktionsintegrerat i BRF-Portalen)
**bekräftat, live (HTTP 405), ENDAST stöder uppslag av ett känt
organisationsnummer** — ingen listning/filtrering. SCB har ingen
andrahandsmarknads-prisstatistik för bostadsrätter (bara nyproduktion).

Datakatalog och en fullständig 3-kommuns pilotmatris (Göteborg/Mölndal/
Partille) med verkliga, årtalsmärkta siffror levererad i slutrapporten -
inget uppskattat/gissat. Dataintegritet bekräftad identisk (`Brf`=199,
hash oförändrad, `BrfCandidate`=146, `Document`=3, `DocumentCandidate`=465).
Se DOKUMENTATION.md och slutrapporten för fullständig datakatalog,
GO/NO-GO-rekommendation och nästa steg.

---

## SPRINT BRF-020A4 — SBC Import Safety & Public Data Boundary

**Status: Klar (2026-08-19). SBC-spåret avslutat med en explicit, generell importpolicy.**

Löste de två generella buggarna BRF-020A3 lämnade öppna: `robots-txt.ts`
tolkade inte `*`-wildcards (så `Disallow: /*` matchade aldrig en riktig
sökväg) och `pdf-validation.ts` avvisade giltiga PDF:er som kom med
`application/octet-stream` istället för `application/pdf`. Båda fixade
generellt (Google/de-facto robots-semantik med Allow/Disallow-
prioritering; magic bytes avgör PDF-giltighet, en konkret fel mimetype
avvisas ändå) — ingen SBC-specialkod.

Fattade och implementerade importpolicyn: `approveAndImport()` och
`PdfIdentityInspector` kontrollerar nu käll-URL:ens robots.txt INNAN
någon fil hämtas, för ALLA discoveryMethod. Ett blockerat försök ger ett
tydligt `ROBOTS_DISALLOWED`-fel och sätter kandidaten till `FAILED` —
ingen ny databaskolumn, statusen härleds live vid importförsöket.
Live-verifierat mot RIKTIGA Galeasen-/Skintebodalen-URL:er: `hemma.sbc.se`
(filvärden) blockeras korrekt, `hemsida.sbc.se` (metadata-API:et) förblir
tillåten — ett verkligt importförsök mot en riktig Galeasen-kandidat
stoppades, 0 nya `Document`-rader skapades.

Kartlade SBC:s fulla publika API (utöver de två kända endpointsen:
`hero`/`images`/`news`/`annual-reports`, alla live-verifierade). Viktigt
fynd: Skintebodalens Brf har 3 årsredovisningar via den SEPARATA
`annual-reports`-endpointen som `SbcWebsiteProvider` inte frågar —
dokumenterad känd lucka, inte åtgärdad (nästa steg). Minimal frontend-UX
tillagd (`/documents/candidates` visar en varningstext för SBC-
kandidater). 22 nya/ändrade tester, **802/802 gröna** totalt (upp från
790). Dataintegritet bekräftad: `Brf`-hash identisk mot BRF-020A3,
`DocumentCandidate`-radantal oförändrat (465; en rad ändrade avsiktligt
status som en direkt effekt av live-verifieringen). Se DOKUMENTATION.md
för fullständig slutrapport.

---

## SPRINT BRF-020A3 — SBC Website & Document Provider Pilot

**Status: Klar (2026-08-19). Provider byggd och pilotad mot Galeasen. 17 kandidater väntar på granskning.**

Utredde och löste det HTTP 500-fel som BRF-020A2 lämnade öppet: SBC:s
dokumentnedladdnings-URL:er är relativa och ska slås ihop med
`config.loginUrl` (`hemma.sbc.se`) — INTE med värden man hämtade
config/dokumentlistan från (`hemsida.sbc.se`). Bekräftat genom att läsa
SBC:s egen publika Angular-bundle. Test mot rätt värd gav **HTTP 200**
för både Galeasen och kontrollfallet Skintebodalens Brf — riktiga PDF:er,
ingen inloggning, ingen åtkomstkontroll kringgången.

Byggde **`SbcWebsiteProvider`** (`DiscoveryProvider`-mönstret, samma som
`BrfWebsiteProvider`) inklusive rena, testbara moduler för SBC:s
API-kontrakt (`sbc-contract.ts`) och identitet (`sbc-identity.ts`,
strukturerad org.nr/namn-matchning — samma konservativa princip som
resten av systemet, konflikt blockerar alltid). `identity.ts` utökad
additivt med `STRUCTURED_ORGANISATION_NUMBER`/`STRUCTURED_NAME_MATCH`
som en tillitsnivå likvärdig org.nr-i-dokument. Ny `DiscoveryMethod.SBC`.

**Viktigt fynd:** `hemma.sbc.se/robots.txt` disallowar nedladdningssökvägen
(`Disallow: /*`) — providern pratar därför ENDAST med `hemsida.sbc.se`
(öppen robots.txt) och lagrar nedladdnings-URL:en enbart som metadata,
precis som `BrfWebsiteProvider` aldrig laddar ner filen vid upptäckt.

**Persistenspilot (ENDAST Galeasen):** körde riktig, oförändrad
`DocumentDiscoveryService.runDiscovery()` två gånger — **17
`DocumentCandidate` skapade** (3 `VERY_HIGH` årsredovisningar 2023–2025,
resten `HIGH`), idempotent, ingen annan BRF påverkad. Dataintegritet
bekräftad identisk: `Brf`=199, `Document`=3, `Agreement`/
`AgreementService`=0, kanonisk `Brf`-hash oförändrad. 39 nya tester
(fiktiva testfall, inga Galeasen-specialfall), 778/778 gröna totalt.
`prisma validate`/typecheck/lint/build rena. Se DOKUMENTATION.md för
fullständig slutrapport (SBC-kontrakt, rotorsak, arkitekturbeslut,
kända begränsningar). Ingen skarp granskning/import av de 17
kandidaterna gjord i denna sprint.

---

## SPRINT BRF-020A2 — Website Rendering Coverage Pilot

**Status: Klar (2026-08-19). Ren mätsprint, READ-ONLY. Ingen headless browser, ingen ny provider byggd.**

Mätte hur stor del av de **74 BRF:er som redan har `Brf.website`** (räknat
från databasen, inte antaget) som kan läsas av den nuvarande HTTP-baserade
lösningen. Resultat: **52 STATIC_OR_SSR, 14 UNREACHABLE, 5
REDIRECTED_HOSTED, 2 UNKNOWN, 1 NON_HTML**. Identitet: 21 av 74 (28,4 %)
skulle passera website-discovery-gaten (HIGH/VERY_HIGH) redan idag.
**Noll BRF:er hade JS_RENDERED på sin egen domän** - all JS-rendering i
urvalet hörde till en delad, omdirigerad plattform (`hemsida.sbc.se`,
samma plattform som blockerade Galeasen i BRF-020A).

**Viktigaste fyndet (DEL 8):** en read-only undersökning av
`hemsida.sbc.se`s publika JS-bundlar avslöjade ett FULLSTÄNDIGT publikt,
oautentiserat JSON-API (`/api/public/website/configs/{slug}` →
`clientId` + BRF-metadata; `/api/public/website/documents-with-folders/
{clientId}` → komplett dokumentlista med mappar/filnamn/nedladdnings-
URL:er). För Galeasen returnerade detta API **exakt de dokument BRF-020A
letade efter** (Stadgar, Stämmoprotokoll, Årsredovisning 2023/2024/2025)
- bekräftar att dokumenten faktiskt finns, bara inte nåbara via sidans
HTML. En specifik SBC-provider (ingen headless browser) framstår därför
som ett betydligt enklare och säkrare nästa steg än generell
JS-rendering - **dokumenterat, INTE byggt** i denna sprint.

Ny, testad klassificeringsmodul (`website-discovery-classification.ts`,
15 nya tester) återanvänder oförändrad identitets-/gate-logik från
BRF-020A. En driftsäkerhetsbugg (idle databasanslutning under en lång,
DB-fri crawl-fas) upptäcktes och löstes i piloten. 739/739 tester gröna,
typecheck/lint/build rent. Dataintegritet bekräftad identisk
före/efter (inkl. kanonisk `Brf`-hash). Se DOKUMENTATION.md för
fullständiga siffror och GO/NO-GO-rekommendation i slutrapporten.

---

## SPRINT BRF-020A — Official Website & Document Discovery

**Status: Klar (2026-08-19). Kontrollerad pilot mot 3 BRF:er. Ingen skalning.**

Undersökte om BRF-Portalen kan hitta/identitetsverifiera en BRF:s egen
webbplats och sedan upptäcka dokument därifrån. Arkitekturinventeringen
visade att nästan ALLT redan fanns (SafeHttpClient, `BrfWebsiteProvider`,
`ExternalSourcesService`, identitetslogik, connector-registry, och
BEFINTLIG frontend-UI som redan visar allt) - den enda genuina luckan var
en gate som kopplar ihop identitetsverifiering och dokumentcrawl
(`website-discovery-gate.ts`, ny). Utöver detta: URL-normalisering för
crawler-dedup (fragment/spårningsparametrar), best-effort
finkategorisering av dokumenttyper som saknar en egen `DocumentType`
(Energideklaration/Stämmoprotokoll/Informationsblad/Underhållsplan - lagras
endast som fri text, ingen migration).

**Positivt kontrollfall (Brf Galeasen Linnéstaden)** kunde INTE hitta
dokument - utrett, inte gissat: webbplatsen omdirigerar till en
klientrenderad Angular-SPA (`hemsida.sbc.se`) vars server-HTML saknar allt
innehåll. En strukturell begränsning (ingen JS-rendering byggd), inte en
kodbugg - gaten stoppade korrekt (`identityConfidence=MEDIUM`).
**Negativt kontrollfall (Brf Antennen)** bekräftade att systemet aldrig
gissar en webbplats och aldrig auto-promoverar en overifierad kandidat.
**Fungerande referens (Brf Gamlestadstorget)** bevisade att hela flödet
fungerar: 25 dokumentkandidater hittade, 15 årsredovisningar (2009-2025),
en läst och verifierad som en giltig, maskinläsbar PDF (read-only, ingen
import). Idempotens verifierad (kördes två gånger, inga dubbletter). 8+5+7+6
nya tester, 724/724 gröna totalt. Dataintegritet bekräftad: `Brf`=199,
`Document`=3, `Agreement`/`AgreementService`=0 - alla oförändrade. Se
DOKUMENTATION.md för fullständiga siffror och rekommendation i
slutrapporten till användaren.

---

## SPRINT BRF-019G — Candidate Review UX

**Status: Klar (2026-08-19). Ren UI/read-only sprint — inga kandidatbeslut fattade.**

Gjorde `/brfs/candidates` redo för den mänskliga granskningen av
Mölndals 121 kandidater (BRF-019F), utan att röra discovery-/
verifieringslogiken. Ny "Verifiering"-kolumn med svenska etiketter för
`verificationOutcome` (medvetet separat från `candidateStatus`), en egen
namnkonflikt-badge, en dedikerad Bolagsverket-sektion i radexpansionen
(org.nr/officiellt namn/organisationsform/verifieringstidpunkt — INGEN
postadress, eftersom Bolagsverket-API:et aldrig returnerar en sådan),
två nya URL-drivna filter (`verificationOutcome`, `nameConflict`,
fritt kombinerbara med befintliga filter) samt en prioritets-vänsterkant
(amber = kräver extra uppmärksamhet, neutral = NOT_BRF, ingen = normal)
— utan någon ny automatisk godkännande-/avvisningslogik.

Samtliga fem Mölndal-specialfall (normal VERIFIED_BRF, Cityhuset/
Carlstenshus-namnkonflikten, en NOT_BRF, båda NOT_VERIFIABLE,
ExistingBrfMatcher-identitetskonflikten) verifierade i webbläsaren —
går nu att särskilja direkt i tabellvyn utan att expandera en rad. 5
nya backend-tester för de nya filtren, 698/698 tester gröna,
typecheck/lint/build rent (backend + frontend). Dataintegritet
bekräftad: `Brf`=199, Mölndal `BrfCandidate`=121, ingen kandidat
godkänd/avvisad/länkad. Se DOKUMENTATION.md för fullständiga detaljer.
Mänsklig granskning av kön är nu redo att påbörjas — INTE påbörjad i
denna sprint.

---

## SPRINT BRF-019F — Skarp Population Discovery för Mölndal

**Status: Klar (2026-08-19). Första skarpa körningen bortom Partille. Göteborg fortsatt blockerat.**

Kördes EN skarp Population Discovery-run för Mölndal genom den riktiga
`/brf-discovery/runs`-pipelinen (SvenskBRF → `ExistingBrfMatcher` →
Bolagsverket Verification Gate → `BrfCandidate`). Krävde en liten,
explicit auktoriserad kodändring: `PRODUCTION_ALLOWED_MUNICIPALITIES`
utökad med `'Mölndal'` (Göteborg kvarstår blockerat) — 693/693 tester
gröna efter ändringen, innan körningen startades.

**Resultat: exakt facitmatchning mot BRF-019D/E:s READ-ONLY-pilot.** 143
populationsposter, 22 exakta träffar, 121 nya `BrfCandidate`-rader (116
VERIFIED_BRF, 2 NOT_BRF, 2 NOT_VERIFIABLE, 0 NOT_FOUND/LOOKUP_ERROR, 1
ExistingBrfMatcher-nivå identitetskonflikt, 1 NAME_CONFLICT — samma
Cityhuset/Carlstenshus-fall som tidigare pilotresultat, nu i en skarp,
databaslagrad körning). Provenance stickprovsverifierad mot databasen för
fyra representativa fall (VERIFIED_BRF/NOT_BRF/NOT_VERIFIABLE/
NAME_CONFLICT) — ingen credential/token exponerad. Dataintegritet
bekräftad: `Brf`=199 (oförändrat), Mölndals befintliga `Brf`-antal (27)
oförändrat, kanonisk fälthash identisk före/efter. Browserverifierat i
`/brfs/candidates?municipality=Mölndal` — filtrering fungerar, **inga
kandidatbeslut fattade** (avsiktligt, väntar på mänsklig granskning).

**Observerad avvikelse (rapporterad, ej korrigerad):** de två
`NOT_VERIFIABLE`-posterna har namn som ser ut som källans egna
stadsdels-/kategorisidor snarare än enskilda föreningar — bör granskas
manuellt. Se DOKUMENTATION.md för fullständiga siffror och
rekommenderade nästa steg (mänsklig granskning av kön + en liten
UI-förbättring för att synliggöra `nameConflict`/`verificationOutcome`).
**Göteborg kräver ett nytt, separat GO/NO-GO-beslut** (~1700+
Bolagsverket-anrop) — INTE en del av denna sprint.

---

## SPRINT BRF-019E — Bolagsverket Verification Gate

**Status: Klar (2026-08-19). Arkitektur/backend produktionssatt. Ingen skarp Mölndal/Göteborg-körning.**

Produktionssatte BRF-019D:s experimentella verifieringsprincip: varje ny
Population Discovery-kandidat (`match.kind === 'NEW'`) verifieras nu mot
Bolagsverket i den riktiga asynkrona `/brf-discovery/runs`-körningen INNAN
den landar i granskningskön — `VERIFIED_BRF`/`NOT_BRF`/`NOT_FOUND`/
`IDENTITY_CONFLICT`/`LOOKUP_ERROR`/`NOT_VERIFIABLE`, ett eget
`verificationOutcome`-fält medvetet skilt från `IdentityConfidence`.
`NOT_BRF` blir ett nytt `BrfCandidateStatus`-värde (bevaras, men aldrig
en normal PENDING-kandidat). Endast `LOOKUP_ERROR` retryas automatiskt
vid en ny körning, och ALDRIG om en människa redan beslutat. En
konservativ namnjämförelse (`compareCandidateNames()`) flaggar
`nameConflict` för `VERIFIED_BRF`-kandidater vars namn väsentligt
avviker från Bolagsverkets — ren review-signal, aldrig identitets-
avgörande. Ingen parallell Bolagsverket-klient — återanvänder samma
`BOLAGSVERKET_CLIENT`/rate limiter/OAuth-cache som resten av
integrationen.

**Verifiering:** Partille-regression via det riktiga API:et gav exakt
samma facit som BRF-019B/C (33/8/24/1), **noll nya Bolagsverket-anrop**
(idempotens) och bekräftat oförändrade mänskliga beslut (1 APPROVED, 1
DUPLICATE). Mölndal READ-ONLY-pilotad genom det nya produktionslagret
(CLI, ingen databasskrivning): **exakt samma facit som BRF-019D** — 120
potentiellt nya, 118 verifierbara, 116 VERIFIED_BRF, 2 NOT_BRF, 0
NOT_FOUND/IDENTITY_CONFLICT/LOOKUP_ERROR — plus en NY signal: 1
`NAME_CONFLICT` fångad AUTOMATISKT ("Brf Cityhuset i Norrköping" →
Bolagsverkets "Bostadsrättsföreningen Carlstenshus"), samma fall BRF-019D
bara hittade manuellt. 693/693 backend-tester gröna (40 nya). Se
DOKUMENTATION.md för fullständiga siffror och GO/NO-GO-rekommendation i
slutrapporten — **skarp Mölndal/Göteborg-körning INTE startad**.

---

## SPRINT BRF-019D — Bolagsverket-verifierad Population Preview (experiment)

**Status: Klar (2026-08-19). READ-ONLY-experiment — inga kandidater skapade/ändrade.**

Undersökte om Bolagsverkets befintliga produktionsintegration
(`BolagsverketClientService`, ingen ny HTTP/OAuth-kod) kan verifiera
Population Discovery-kandidater innan mänsklig granskning. Körde
Mölndals 120 potentiellt nya SvenskBRF-kandidater mot Bolagsverket PROD
(118 anrop, 2 saknade org.nr). Resultat: **116 VERIFIED_BRF (96,7 %), 2
NOT_BRF, 0 NOT_FOUND, 0 IDENTITY_CONFLICT, 0 LOOKUP_ERROR**, körtid 389,7
sekunder totalt. Två genuina källdatafel hittade (fel org.nr respektive
äldre juridisk form). Ett tydligt, oflaggat exempel på felplacerad
kandidat hittades manuellt ("Cityhuset i Norrköping" → egentligen en
Göteborgs-BRF med annat namn). Dataintegritet bekräftad: `Brf`=199,
0 nya Mölndal-rader, kanonisk hash oförändrad. Se DOKUMENTATION.md för
fullständiga siffror och rekommendation (A/B/C/D) i slutrapporten till
användaren — **inte implementerad i denna sprint**.

---

## SPRINT BRF-019C — Skalningssäker Population Discovery (paginering + asynkron körning)

**Status: Klar (2026-08-19). Endast förberedelsearbete + READ-ONLY-preview — ingen skarp körning utanför Partille.**

### Bakgrund

BRF-019B:s Partille-pilot var godkänd, men pipelinen (synkron körning,
`segments.length === 3`-baserad postidentifiering) var inte verifierat
säker för större kommuner. Målet var att härda paginering och
körningsorkestrering utan att röra kandidat-/matchningsprinciperna.

### Läsning-only-verifiering (innan kod ändrades)

Paginering: `/forening/{kommun}/{sida}` (path-segment, inte
query-parameter). En sida bortom den sista svarar HTTP 200 men helt utan
riktiga poster — den generella stoppsignalen (verifierat för Göteborg
sida 14/13 och Mölndal sida 2/1). Göteborg: 13 sidor, 1851 unika poster,
noll dubbletter. **Kritiskt fynd:** Mölndal använder en nästlad
katalogstruktur (`/forening/molndal/{stadsdel}/{brf-slug}`) som den
gamla koden hade missat nästan helt.

### Implementation

`excludeHubLinks()`: en länk är en hub-/mellansidelänk om dess
segmentväg är ett strikt prefix av en annan länks segmentväg på samma
sida — generellt, kommun-agnostiskt, ingen hårdkodning.
`fetchCatalogEntries()` itererar sidor tills en sida ger noll riktiga
poster. `dedupeByOrgNumber()` som säkerhetsnät. `start()` gjord
ASYNKRON (samma fire-and-forget-mönster som BulkDiscoveryService),
konflikt-spärr per kommun, `onModuleInit()`-orphanåterhämtning.
Frontend pollar körningsstatus i stället för att anta synkron körning.

### Verifiering

8 nya tester, full regression **653/653 gröna** (upp från 645).
Partille READ-ONLY-regression mot produktions-API:et: EXAKT samma
facit som BRF-019B (33/8/24/1) — väntat, Partille är opåverkad av
ändringarna. Mölndal READ-ONLY-preview (produktions-API:et, ingen data
skapad): 143 populationsposter, 22 exakta träffar, 120 potentiellt nya,
1 konflikt, recall 22/27 (81,5 %) mot kända Mölndal-BRF:er. Observerad
källkvalitetsrisk: flera Mölndal-katalogposter är namngivna "... i
Göteborg" (samma typ av kommun-kategoriseringsfel som i Partille, men i
större skala).

### Dataintegritet

`Brf`=199 (oförändrat), kanonisk fälthash identisk. 0 nya rader för
Mölndal (ren preview). Partilles mänskliga granskningsbeslut (1
APPROVED, 1 DUPLICATE) orörda.

### Rekommendation

Se slutrapport till användaren för nytt GO/NO-GO-underlag för
Mölndal/Göteborg. **Ingen skarp körning utanför Partille genomfördes
eller startades.**

---

## SPRINT BRF-019B — Population Discovery + BrfCandidate (Partille-pilot)

**Status: Klar (2026-08-19). Produktionskörning genomförd — ENDAST kommunen Partille.**

### Bakgrund

BRF-019A rekommenderade GO för en pipeline som kan upptäcka HELT NYA
bostadsrättsföreningar (inte bara webbplatser för redan kända), byggd på
organisationsnummer som primär identitet och landning i en granskningsbar
kandidatmodell — aldrig automatisk `Brf`-skapelse.

### Källverifiering (DEL B — obligatorisk gate)

`bolagsverket.se` visade sig vara genomgående bot-skyddat (Imperva/Incapsula,
bekräftat med både `WebFetch` och rå `curl` mot flera URL:er, inkl. en PDF-länk) —
den faktiska bulkfilens nedladdningsmekanism kunde INTE verifieras. Som
ersättning verifierades SCB:s officiella variabelbeskrivnings-PDF (ej
bot-skyddad), vilket bekräftade: juridisk form kod 53 = "Bostadsrättsföreningar"
(deterministisk BRF-klassificering), kommun som 4-siffrig kod, `PeOrgNr` som
16 + 10-siffrigt org.nr. **Beslut:** dokumenterad "partial GO" — `BULK_FILE`
reserveras som framtida enum-värde, produktionspiloten byggdes och kördes mot
den redan verifierade alternativkällan svenskbrf.se (`SVENSKBRF_DIRECTORY`).

### Implementation

`PopulationProvider`-abstraktion (en implementation: svenskbrf.se, robots.txt-
respekterande, konservativ concurrency), ren `ExistingBrfMatcher`-funktion
(org.nr enda avgörande fält: `EXACT_MATCH`/`NEW`/`IDENTITY_CONFLICT`), ny
`BrfCandidate`-modell med idempotent upsert (mänskligt satt status överlever
alltid återobservation), deterministisk `IdentityConfidence`, run-orkestrering
(`BrfPopulationDiscoveryService`, produktionsallowlist hårdkodad till Partille),
7 nya backend-endpoints, två nya frontend-sidor (`/brfs/discovery`,
`/brfs/candidates`). Full källa: se DOKUMENTATION.md 2026-08-19-posten.

### Partille-resultat

33 populationsposter (34 katalogträffar, 1 ej hämtningsbar — isolerad).
8 `EXACT_MATCH`, 24 `NEW` → `BrfCandidate`, 1 `IDENTITY_CONFLICT`, 0 tekniska
fel. **Recall mot 11 kända Partille-BRF:er: 8/11 (73 %)** — orsak utredd:
3 BRF:er katalogiseras av källan under postorten "Sävedalen", inte "Partille"
(källans avvikelse, inte en implementationsbrist). Konflikten var en bekräftad
källdatakvalitetsbrist (en Göteborgs-BRF felaktigt listad under Partille).

### Manuell granskning

~18/24 nya kandidater stickprovsgranskade (org.nr Luhn-validerat, adress,
postnummer, registreringsår) — samtliga plausibla. Ett mönster flaggat för
fortsatt mänsklig uppmärksamhet: tre kandidater delar exakt samma adress men
har tre distinkta, giltiga organisationsnummer — inget beslut fattat, lämnas
PENDING. I webbläsaren: 1 kandidat manuellt verifierad och godkänd (APPROVED,
skapade INGEN `Brf`), 1 konfliktkandidat länkad som DUPLICATE till befintlig
`Brf`. Ingen avvisning gjordes (ingen genuint felaktig kandidat hittades bland
de granskade — flödet täcks av integrationstest istället för en fabricerad
UI-avvisning).

### Dataintegritet

`Brf`-antal = 199 (oförändrat). Partille-`Brf`-antal = 11 (oförändrat).
Kanonisk fälthash för samtliga `Brf`-rader identisk före/efter hela sprinten.
**Ingen ny `Brf`-rad skapad vid något tillfälle.** En första, buggig
pilotkörnings data raderades och en ny, korrigerad körning gjordes (se
Buggar nedan) — identiska klassificeringssiffror, bekräftar att fixen endast
påverkade fältkvalitet.

### Kvalitet

28 nya tester. Full backend-regression: **645/645 gröna** (upp från 617).
`tsc`/`eslint`/`nest build` rent (backend), `tsc`/`eslint`/`next build` rent
(frontend). Fullständig webbläsarverifiering: preview, körningshistorik,
filter (URL-drivna), radexpansion/evidens, dubblett-länkning, ett verifierat
godkännande (databasbekräftat: ingen ny `Brf`), responsivitet, inga
konsolfel.

### Buggar

1. Adress-/ort-parsningsbugg i `SvenskBrfPopulationProvider` (obegränsad
   regex-fångstgrupp lät matchning läcka in i efterföljande HTML-rubriker) —
   självupptäckt via manuell datainspektion av den riktiga pilotkörningen,
   fixad, regressionstest tillagt, felaktig data raderad, ren omkörning gjord.
2. Testdata-läcka i integrationstestets `afterAll` (oanvänd cleanup-array) —
   36 läckta `Source`/`SourceReference`-rader upptäckta och rensade, städlogik
   fixad.

### Rekommendation

Se slutrapport till användaren för fullständig GO/NO-GO-bedömning för
Göteborg+Mölndal. **Ingen körning utanför Partille genomfördes eller
startades** — explicit stoppkrav i uppdraget.

---

## SPRINT BRF-019A — Discovery Source Benchmark för nya BRF:er och webbplatser

**Status: Klar (2026-08-19). READ-ONLY förstudie/benchmark — ingen kod, ingen migration,
ingen produktionsdataändring.**

### Bakgrund

74/199 BRF (37 %) har registrerad webbplats, 125/199 (63 %) saknar. Systemet saknar
en generell funktion för att hitta webbplatser för befintliga BRF:er ELLER upptäcka
helt nya BRF:er som saknas i registret. Förstudien skulle avgöra vilka externa källor
som faktiskt är bäst lämpade för vardera problemet, INNAN någon provider byggs.

### Metod

Egen read-only SQL-analys av de 199 BRF:erna, säker konfigurationskontroll av
Bolagsverket-integrationen, samt fyra parallella research-agenter för extern
webbresearch (officiella/öppna datakällor, strukturerade BRF-sajter + HSB/Riksbyggen,
mäklarsajter + SearchProvider, pilot mot 20 BRF utan webbplats + populationstest i
Partille kommun).

### Viktigaste resultaten

- **Bolagsverkets live-API stödjer ENDAST uppslag av ett känt organisationsnummer**
  — ingen sökning/lista/paginering. Verifierat mot egen kod + flera oberoende källor.
  `organisationForm = "Bostadsrättsförening"` är dock ett deterministiskt fält
  (100 % träff i vår egen snapshotdata).
- **Population discovery bör ske via en gratis bulkfil** (Bolagsverket/SCB
  "Värdefulla datamängder", `scb_bulkfil.zip`), inte via live-API:et — exakt
  filstruktur kunde dock INTE verifieras (bolagsverket.se var CAPTCHA-skyddat mot
  automatiserad hämtning genom hela undersökningen) och kräver manuell verifiering.
- **svenskbrf.se** har en öppen, paginerad, kommunbläddringsbar katalog
  (`/forening/{ort}/`) — starkast benchmarkade källa för population discovery.
- **HSB regionalt** (t.ex. hsb.se/goteborg) har en sökbar katalog (286 träffar för
  Göteborg) — stark för HSB-delmängden och kan fungera som proxy-webbplats.
- **Riksbyggen, mäklarsajter och Hemnet** gav inget användbart för population
  discovery. Hemnets användarvillkor förbjuder dessutom uttryckligen automatiserad
  skrapning.
- **Brave Search API bekräftat bättre för website discovery (känd BRF) än för
  population discovery** — hypotesen från BRF-004C-A verifierades, inte bara antogs.
- **Pilot (20 BRF utan webbplats):** 11/20 fick en verifierad officiell webbplats via
  gratis sökning. En verklig CONFLICT-fälla hittades (en sökträff pekade på en HELT
  ANNAN förening i Nacka) — konkret bevis för att org.nr/adress-evidens är
  nödvändigt, inte bara namnmatchning.
- **Populationstest (Partille):** vårt register (11 BRF) täcker sannolikt bara en
  delmängd av kommunens BRF:er (~20+ nya hittades via extern sökning, sekundärkälla
  anger ~77 totalt).
- **Bolagsverket-miljön är faktiskt PRODUKTION**, inte test som tidigare
  dokumenterat — en verifierad korrigering av äldre dokumentation (se
  DOKUMENTATION.md).

### Leverabler (design, ej implementerade)

Benchmarktabell (10 källor poängsatta), en föreslagen `BrfCandidate`-modell,
bedömningen att `WebsiteCandidate` INTE bör bli en egen modell (återanvänd
`ExternalSourceCandidate`), ett providerarkitekturförslag (`PopulationProvider` /
`ExistingBrfMatcher` / `WebsiteDiscoveryProvider`, separata roller), en
kostnadsmodell (199/500/1000/5000 BRF — i praktiken nästan kostnadsfritt eftersom
den rekommenderade huvudkällan är gratis), samt en skalningsbedömning som återanvänder
BRF-017:s bulk-discovery-mönster.

### Dataintegritet

Ingen applikationskod ändrad. Ingen produktionsdata ändrad. Inga nya BRF:er skapade.
Ingen migration. Inga Git-operationer. Inget konto tecknat, inget köpt.

### Rekommendation

**GO för SPRINT BRF-019B**, med rekommenderat scope: PopulationProvider mot
Bolagsverket/SCB-bulkfilen (efter en fristående manuell strukturverifiering) +
svenskbrf.se som sekundär/cross-check-källa, `ExistingBrfMatcher` med
organisationsnummer som primär identitet, ny `BrfCandidate`-modell (ingen ny
`WebsiteCandidate`-modell), samt en central granskningskö enligt samma mönster som
BRF-017/BRF-018. **BRF-019B startas INTE automatiskt — väntar på uttryckligt
godkännande.**

### Kända begränsningar

Bolagsverket/SCB-bulkfilens exakta fältstruktur overifierad (CAPTCHA). HSB:s
JS-beroende ej uteslutet. Riksbyggen gav inget resultat (kan bero på ofullständig
sökning, inte nödvändigtvis avsaknad av källa). Brave Search API:s gratisnivå
overifierad. 4/20 pilot-BRF:er kunde inte slutgiltigt verifieras (DNS-fel).

---

## SPRINT BRF-018 — Central granskningskö för ExternalSourceCandidate

**Status: Klar (2026-08-19).**

### Bakgrund

Den fulla massdiscovery-körningen (BRF-017-uppföljningen) visade en
konkret, bekräftad UX-flaskhals: `ExternalSourceCandidate` kunde bara
granskas per BRF (`ExternalSourcesCard.tsx`). Med 57+ nya kandidater från
en enda körning krävdes lika många enskilda BRF-sidor. Utgångsläge:
71 PENDING, 7 CRAWLED.

### Vad som byggts

En ny central, sidoöverskridande granskningssida `/external-sources/review`
som speglar de redan etablerade mönstren från `/documents/candidates`
(server-side paginering/filter/sortering) och `/board-contacts/review`
(fullt URL-driven state, deep-linkbar). Godkänn/avvisa återanvänder
EXAKT de befintliga endpointerna — ingen parallell beslutsmodell.
Statuschips som filter (med räknare), filter på identitet/domän/
discovery-metod/BRF-namn/org.nr, expanderbar förhandsgranskning per rad,
CONFLICT-bekräftelsedialog (ny, saknades tidigare i
`ExternalSourcesCard.tsx` — tillagd där också för konsekvens), och ett
nästa-kandidat-fokusflöde efter Godkänn/Avvisa (inget auto-beslut).
Valfria, säkra tangentbordsgenvägar (fokusnavigering + öppna detalj,
kan aldrig godkänna/avvisa). Ingen bulk-godkänn-funktion.

### API

`GET /external-sources/candidates` (status/identityConfidence/domain/
discoveryMethod/brfId/brfSearch/page/pageSize/sortBy/sortOrder),
`GET /external-sources/candidates/summary`.

### Buggar hittade och fixade

1. **JSX shorthand-fragment med felplacerad `key`** — varje tabellrad
   använde `<>...</>` med `key` på fel element (React-fragment-shorthand
   kan inte bära `key`). Gav en verklig konsolvarning, upptäckt under
   browserverifieringen. Fixat med explicit `<Fragment key={c.id}>`.
2. **Stale backend-process** — dashboardens nya
   `externalSourceCandidatesPending`-fält saknades i API-svaret eftersom
   backend inte startats om sedan `dashboard.service.ts` ändrades
   (miljöproblem, ingen kodbugg). Upptäckt genom att fältet visade "—" i
   webbläsaren. Löst med en ren omstart.

### Tester och verifiering

17 nya integrationstester (global listning, förvalt sorteringsläge,
paginering, samtliga filter var för sig och kombinerat, DTO-validering,
att godkänn/avvisa syns direkt i den centrala listan, CONFLICT-godkännande).
1 ny dashboard-integrationstest. Backend-regression: **617/617 gröna**
(upp från BRF-017:s baslinje 601/601). `tsc`/lint/build rena på backend
och frontend. Fullständig browserverifiering inkl. ett genuint
godkännande (Brf Gamlestadstorget, mycket stark evidens) med verifierat
nästa-kandidat-flöde och bekräftad synk mot BRF-detaljsidan.

### Dataintegritet

Identisk MD5-hash av `email`/`website`/`apartmentCount`/
`managingAgentId` för alla 199 BRF:er före/efter. BRF-antal oförändrat.
Enda databasändringen: den ena genuina godkännandet under verifieringen
(PENDING → CRAWLED).

### Kända begränsningar

Ingen bulk-godkänn-funktion (uttryckligen utanför scope). Kvarstående 70
PENDING-kandidater väntar på fortsatt, löpande granskning.

### Rekommenderat nästa steg

Fortsatt löpande granskning av kön (70 kandidater). Överväg om samma
sidoöverskridande mönster bör tillämpas på fler datatyper vartefter
volymen växer.

---

## SPRINT BRF-017 — Massdiscovery: bulk- och statuskörning

**Status: Klar (2026-08-18). Pilot körd (18 BRF:er) och därefter full
körning genomförd (2026-08-18) över samtliga 199 BRF:er efter uttryckligt
användargodkännande — se egen sektion nedan.**

### Bakgrund

Gap-analysen inför BRF-017 identifierade "kör discovery för en BRF i
taget via UI" som den mest akuta operativa flaskhalsen inför skalning
till fler BRF:er, och rekommenderade en generisk massköringsfunktion
(kandidat A, högst rankad) som nästa sprint.

### Vad som byggts

En ny bakgrundsorkestrator (`BulkDiscoveryService`, modul
`backend/src/bulk-discovery/`) som kör Document Discovery och/eller
External Source Discovery (inkl. kedjad styrelse-/kontaktsökning) över
flera BRF:er samtidigt, genom att anropa de tre befintliga
discovery-tjänsterna helt oförändrade. Fire-and-forget-mönster
återanvänt från Bolagsverket-masskontrollen (BRF-005C). Fyra urvalslägen
(Alla/Valda/Ej tidigare kontrollerade/Äldre än X dagar), en
förhandsgranskning med verkliga databastal, konfigurerbar global
concurrency (default 3), en dedikerad per-värd-artighetsmekanism
(`HostThrottle`, BRF-post-nivå) för att skydda delade domäner (t.ex.
allabrf.se), begränsad 429/`Retry-After`-medveten retry (max 3 försök,
ingen oändlig retry), fullständig felisolering per BRF-post, avbrytbar
och återupptagbar körning, samt automatisk (men INTE auto-återupptagen)
igenkänning av föräldralösa `RUNNING`-poster efter en serveromstart.

Ny sida `/discovery/bulk`: startformulär, förhandsgranskning,
live-progress via polling (2–3 s), en kondenserad per-BRF-tabell i samma
UI-densitet som övriga granskningsköer, deep-länkar till
dokumentkandidater/externa källor/styrelse-kontaktgranskning, samt en
klickbar körningshistorik som kan öppna en tidigare körning igen. En
kompakt massdiscovery-statusrad tillagd på dashboarden.

**Ingen mass-godkännande byggd** — alla nya fynd landar i samma,
oförändrade granskningsköer som tidigare. Se `DOKUMENTATION.md` för
fullständiga tekniska detaljer.

### Schemaändringar

Migration `20260818103312_bulk_discovery_run`. Fyra nya enums
(`BulkDiscoveryType`, `BulkDiscoverySelectionMode`,
`BulkDiscoveryRunStatus`, `BulkDiscoveryItemStatus`) och två nya
modeller (`BulkDiscoveryRun`, `BulkDiscoveryRunItem`, med
`@@unique([runId, brfId])`).

### API

`POST /discovery/bulk/preview`, `POST /discovery/bulk`,
`GET /discovery/bulk`, `GET /discovery/bulk/:id`,
`POST /discovery/bulk/:id/resume`, `POST /discovery/bulk/:id/cancel`.

### Pilot (18 BRF:er, 2026-08-18)

Representativt urval (egen webbplats/HSB/Riksbyggen/ingen webbplats/
tidigare körd/aldrig körd/delad extern domän), typ=BOTH, concurrency=3.
Resultat: 18/18 behandlade, 16 Klara, 0 Misslyckade, 2 Hoppade över
(ingen webbplats), 89 sekunders total körtid. Endast **5 nya**
DocumentCandidate- och **13 nya** ExternalSourceCandidate-rader skapades
i databasen trots att körningens egna räknare visade 118 respektive 16
"fynd" — resten var redan kända kandidater som korrekt INTE
dubblerades (idempotens bekräftad empiriskt). 0 nya BoardMember-rader.
Inga HTTP-fel, inga 429-svar, ingen värd fick fler än 2 samtidiga
förfrågningar. Datakontroll efter piloten: inga kanoniska BRF-fält
(`email`/`apartmentCount`/`managingAgentId`) ändrades, inga nya BRF:er
skapades (199 oförändrat).

### Tester och verifiering

62 test-suiter / **601 tester gröna** (upp från BRF-016:s baslinje
541/541) — 11 nya integrationstester för `BulkDiscoveryService` plus
enhetstester för `concurrency-pool`, `host-throttle`, `retry-policy`,
`error-classifier` och utökade `safe-http-client`-tester. `tsc --noEmit`,
lint och build rena på både backend och frontend. Browserverifiering
genomförd (navigering, typ-/omfattningsval, förhandsgranskning,
pilotstart, live-progress, item-status, felvisning, resultatlänkar,
körningshistorik med reopen). Avbryt-/återuppta-knapparna hann inte
klick-verifieras live i webbläsaren eftersom piloten blev klar snabbt —
täcks av integrationstester i stället.

### Kända begränsningar

Per-värd-artighet är grovkornig (BRF-post-nivå, inte per-HTTP-anrop) —
ett medvetet avsteg för att inte röra vid de tre oförändrade
discovery-tjänsternas interna fetch-logik. Ingen generell
bulk-godkänn-funktion (utanför scope).

### Full körning över samtliga 199 BRF:er (2026-08-18, efter användarens godkännande)

Körning `cmsyohaw900j9h4ohp4py26r0`, typ=BOTH, urval=Alla, concurrency=3
— samma inställningar som den godkända piloten. **199/199 behandlade:
74 Klara, 0 Misslyckade, 125 Hoppade över** (ingen webbplats — det
visar sig att endast 37 % av alla 199 BRF:er har en registrerad
webbplats, en ny, databasverifierad täckningssiffra). 0 HTTP-fel av
något slag.

Backend-processen blev oåtkomlig i cirka 94 minuter strax efter start
(35 poster hunnit behandlas) — sannolikt ett miljöavbrott (inga
krasch-/OOM-händelser i Windows-loggarna, 0 misslyckade poster i
någondera fasen). BRF-017:s serveromstarts-återhämtning (§16-17)
fungerade exakt som designat: körningen markerades `PARTIAL`,
övergivna poster återställdes till `PENDING`, och återupptogs
kontrollerat via `/resume` utan dataförlust eller dubbelarbete. Faktisk
aktiv bearbetningstid var ca 220 sekunder — en viktig validering av
återhämtningsdesignen i ett verkligt (om än oavsiktligt) scenario.

Exakt before/after-databaskontroll: **330 nya** DocumentCandidate-rader,
**57 nya** ExternalSourceCandidate-rader, **0 nya** BoardMember/BrfContact
(förväntat — kräver redan godkända källor). Kanoniska BRF-fält
(`email`/`apartmentCount`/`managingAgentId`) bevisligen oförändrade
(identisk MD5-hash före/efter). BRF-antal oförändrat (199).

**Nytt granskningsgap upptäckt (ej fixat, input till BRF-018):** ingen
sidoöverskridande granskningskö finns för `ExternalSourceCandidate` — bara
en per-BRF-vy. Med 57 nya kandidater spridda över 57 BRF:er är detta nu en
bekräftad, inte bara hypotetisk, operativ flaskhals. Dokumentkandidatkön
(444 rader, upp från 114) klarade volymen tekniskt tack vare befintlig
paginering.

Ingen ny funktionalitet implementerades under denna körning — ingen
blockerande bugg i BRF-017-koden upptäcktes.

### Rekommenderat nästa steg (BRF-018)

En sidoöverskridande granskningskö för `ExternalSourceCandidate`
(motsvarande `/documents/candidates` och `/board-contacts/review`) är nu
den tydligaste, databaskonfirmerade prioriteten — 57 nya kandidater från
en enda körning kan redan inte hanteras effektivt BRF-för-BRF.

**Uppdatering:** genomfört som SPRINT BRF-018 (2026-08-19), se egen
sektion ovan.

---

## SPRINT BRF-016 — Styrelseprecision & granskningsflöde

**Status: Klar (2026-08-18).**

> **Dokumentationslucka:** sprintarna BRF-007 t.o.m. BRF-015 (bl.a. den sprint som
> byggde `BoardMember`/`BrfContact`/`BoardContactSearchRun`/connector-arkitekturen/
> allabrf.se-connectorn) fick av misstag ingen egen sektion i denna fil. Se
> git-historik/kodkommentarer i `backend/src/external-sources/` för den bakgrunden -
> den återges INTE här i efterhand för att undvika felaktig rekonstruktion.
> Denna sprint (BRF-016) byggde vidare på den arkitekturen oförändrad.

### Bakgrund

Styrelse-/kontaktextraktionen (från föregående sprint) hade en känd, konkret bugg:
flera personer i samma textblock utan tydlig struktur slogs ihop till EN person
(t.ex. "Mona Skafsgaard, Jennie Andersson" → ett enda namn). Sprinten skulle dels
fixa detta konservativt (utan AI/fuzzy-splittring), dels bygga ett granskningsflöde
så crawlade fynd kan verifieras/avvisas/markeras inaktuella av en människa innan
de påverkar BRF-detaljsidans "Aktuell styrelse".

### Namnsplittring (`board-contact-extractor.ts`) — deterministisk, ingen AI

- **Regel:** ett namn är 2-3 "riktiga" (kapitaliserade, icke-partikel) ord, plus
  valfritt antal kända namnpartiklar (von/af/de/la/van/der/den/zu/du/le/da/do/del).
  Fler än 3 riktiga ord UTAN en explicit avgränsare (komma/`och`/`&`/semikolon/
  snedstreck/radbrytning) förkastas HELT — varken som en eller två personer.
- **Med avgränsare:** segmentet delas, och VARJE del valideras oberoende mot samma
  regel. Om någon del inte ser ut som ett namn förkastas HELA fyndet (aldrig en
  delvis/gissad split) — "ett ofullständigt fynd är bättre än två felaktiga personer".
- **Strukturell signal:** flera `<a>`-länkar inom samma block, var och en ett giltigt
  namn, är den starkaste signalen och prövas före textbaserad avgränsning.
- `ContentBlock.lines` (ny, additiv `page-content-parser.ts`-fält) bevarar källans
  egna radbrytningar OCH `<br>` som riktiga `\n` — `ContentBlock.text` (används av
  alla övriga extraktioner, t.ex. RENOVATION_INFO/PARKING/MANAGING_AGENT) förblir
  OFÖRÄNDRAD (helt whitespace-kollapsad) för full bakåtkompatibilitet.
- **Ordet "BRF" är en hård spärr** (`NON_NAME_WORDS`): kan aldrig vara en del av
  ett namnsegment, oavsett ordräkning. Grundades i ett verkligt fynd under piloten
  (se nedan) — en organisatorisk förkortning är ett domän-faktum, inte en gissning.
- Regressionstestat mot alla explicit krävda fall: "Mona Skafsgaard, Jennie
  Andersson" (komma), "…och…", "…&…", "…;…", "…/…", HTML-lista med tre personer,
  `<br>`-radbrytning, flera länkar — samt de skyddade negativa fallen "Anna Maria
  Andersson", "Lars-Erik Johansson", "Eva von Bahr", "Carl af Ugglas", "Maria de
  la Cruz" (inga felaktiga splittringar).

### Rollnormalisering

`BoardMember.roleSourceText` (nytt fält) bevarar källans ORIGINALTEXT för rollen
(t.ex. "Styrelseordförande") även när den normaliseras till `BoardRole.ORDFORANDE`.
Null för äldre rader och manuella poster (ingen originaltext att spara). Rollen
gissas ALDRIG när den inte klart framgår av texten.

### Historik- och granskningsmodell

- Samma person+roll+BRF re-observerad → endast `lastObservedAt` uppdateras,
  raden återanvänds (befintligt beteende, oförändrat).
- Ny person på samma roll → NY rad, den gamla skrivs aldrig över.
- `VerificationStatus`: `UNVERIFIED` → `VERIFIED`/`REJECTED`/`OUTDATED`.
  `REJECTED` ≠ `OUTDATED`: avvisad betyder felaktig från början (t.ex. parserfel),
  inaktuell betyder korrekt historiskt men inte längre aktuell.
- Nytt fält `rejectionReason` (`BoardMember`+`BrfContact`) — en människas
  avvisningsmotivering. Skrivs ALDRIG över av en senare crawl (verifierat med
  integrationstest: samma sida crawlad igen ändrar inte en redan satt
  `verificationStatus`/`rejectionReason`).
- Sex fördefinierade avvisningsanledningar (dropdown i UI): Fel person, Fel BRF,
  Gammal uppgift, Parserfel, Kontakt tillhör förvaltaren, Annan anledning.

### Konfliktdefinition (`board-conflict.ts`) — deterministisk, ett recency-fönster

Gruppera per (BRF, roll) bland icke-avvisade rader. Inom gruppen: en rad är
"aktuell" om den inte är `OUTDATED` och dess `lastObservedAt` ligger inom
**30 dagar** (`CONFLICT_RECENCY_WINDOW_DAYS`) från gruppens senaste observation.
2+ aktuella rader i samma grupp = konflikt. Ett historiskt rollbyte (Anna 2024 →
Erik 2026) hamnar utanför fönstret och flaggas alltså INTE som konflikt, utan
behöver ingen manuell `OUTDATED`-markering för att undvika falskt larm.

**Viktig korrigering, hittad av piloten mot brf breitenfeld.se:** den första
versionen av regeln tillämpade grupperingen på ALLA roller, vilket felaktigt
flaggade Breitenfelds tre samtidiga Ledamöter och två Suppleanter som "konflikt"
— en styrelse har normalt FLERA samtidiga innehavare av just dessa roller.
Löst med `SINGLE_OCCUPANCY_ROLES` (Ordförande/Vice ordförande/Kassör/
Sekreterare) — endast dessa roller jämförs för konflikt; Ledamot/Suppleant/
Revisor/Valberedning/Övrig är per definition flerpersonsroller och ingår aldrig
i konfliktjämförelsen. Samma distinktion dubblerades (med hänvisning i kod-
kommentar) i frontend (`BoardContactCard.tsx`) för "Aktuell styrelse"-listan —
se separat bugg nedan.

### Granskningskö (`/board-contacts/review`)

Central, sidoöverskridande kö (alla BRF:er) med kolumnerna BRF/Typ/Namn/Roll/
Källa/Första obs./Senaste obs./Status/Konflikt/Åtgärd. Filter: status (5 flikar
med löpande antal), typ, roll, källdomän, fritextsökning på BRF-namn. Sortering
på BRF/Första obs./Senaste obs./Status. Allt filter-/sorteringstillstånd ligger
i URL:en (`useSearchParams`) för deep-linking, inkl. en `brfId`-genväg från
BRF-detaljsidans "Öppna i granskningskön →"-länk.

Backend: `GET /board-contact-review` (`BoardContactReviewController` +
`BoardContactService.listAllForReview`) — konflikter beräknas alltid över HELA
(brf/roll-avgränsade men INTE statusfiltrerade) datasetet innan ett status-
eller konfliktfilter tillämpas, så ett statusfilter aldrig kan dölja ena sidan
av en riktig konflikt och ge en missvisande `hasConflict`-flagga.

### BRF-detaljsidans "Styrelse & kontakt"

"Aktuell styrelse" visar, per enpersonsroll, den senast observerade raden (eller
alla om backend flaggat konflikt); för flerpersonsroller (Ledamot/Suppleant/
Revisor/Valberedning/Övrig) visas ALLA samtidiga icke-avvisade/icke-inaktuella
fynd. "Historik" (kollapsad, visar antal) håller övriga rader, inkl. avvisade
med synlig anledning. "Kontakt" (crawlad `BrfContact`) visas separat med en
explicit textrad ("hålls separat från BRF-Portalens egen e-post och skriver den
aldrig över") — `Brf.email` och crawlad kontaktdata blandas aldrig ihop. Manuellt
registrerade rader saknar `externalSourceCandidateId`/`documentId` och märks
"Källa: Manuellt registrerad".

### Dashboard-KPI:er

Lades till där de passade naturligt utan att bygga om dashboarden: två nya rader
i den befintliga "Datatäckning"-panelen ("Verifierad styrelse", "Verifierad
kontakt-e-post") och två nya rader i "Behöver din granskning" ("Styrelse/kontakt
att granska", "Styrelsekonflikter"), samtliga länkade till granskningskön med
rätt förifyllda filter.

### Connector-benchmark #2: svenskbrf.se → **NO-GO**

Läs-only benchmark mot 5 oberoende, verkliga BRF-sidor (robots.txt kontrollerad,
`DISCOVERY_USER_AGENT`, 1,5 s mellan anrop). Resultat:

- **Positivt:** ett strukturerat, etiketterat `"Organisationsnummer: NNNNNN-NNNN"`-
  fält, konsekvent och unikt per BRF på alla 5 sidor.
- **Avgörande negativt:** ingen styrelseinformation alls på någon av de 5 sidorna
  (den enda "styrelse"-träffen var marknadsföringstext, inte en faktisk
  styrelselista) — diskvalificerande för sprintens syfte oavsett identitetsdelens
  kvalitet. Lägenhetsantal opålitligt (3 av 5 gav bokstavligen texten "Dokument"
  istället för ett tal). Noll faktiska dokumentlänkar på samtliga 5 sidor.
- Ett konkret falsk-positiv-fynd: en naiv regex-skanning av rå sid-text matchade
  SAMMA 10-siffriga sträng på alla 5 sidor som ett organisationsnummer — visade
  sig vara en WordPress-spårningsskripts `pagePostDateUnix`-Unix-tidsstämpel
  (`<script>`-innehåll), inte en verklig identitetsuppgift.
- **Slutsats:** "precision går före täckning" — ingen connector byggd för
  svenskbrf.se denna sprint.

**Bieffekt, åtgärdad i delad kod:** falsk-positiv-fyndet avslöjade att den
GENERISKA parserns `pageText` (`page-content-parser.ts`, används av crawler-
fallbacken för VILKEN källa som helst, inte bara svenskbrf.se) tidigare
inkluderade rått `<script>`/`<style>`-innehåll. Fixat genom att exkludera just
dessa tre element-typer innan `pageText` beräknas — `nav`/`header`/`footer`
lämnas medvetet kvar (kontaktinfo hamnar ofta i footer, oförändrat beteende).

### Regressionstestad: allabrf.se-connector

Alla 9 befintliga tester gröna oförändrat — connectorn gör sin egen strukturerade
tabellparsning helt oberoende av `pageText`, så scriptexkluderingen ovan
påverkar den inte. Checklistan (org.nr-verifiering → VERY_HIGH, namn-
verifiering, lägenhetsantal, ingen förvaltar-gissning från reklamtext, inga
påhittade dokumentlänkar) bekräftad via befintliga tester, ingen kodändring.

### Pilot mot fyra riktiga BRF:er (Breitenfeld, Jakten, Linnégatan 41-45, Antennen)

Körd via `POST /brfs/:brfId/board-contact/search` mot riktiga publika sidor.
Piloten avslöjade **tre verkliga, tidigare okända buggar** — samtliga fixade,
testtäckta och verifierade om mot samma riktiga sidor innan sprinten
rapporterades klar:

1. **Namnsplittring, verklig markup:** jakten.nu/kontakt/ har ett block
   `"Valberedning:<br>Mona Skafsgaard<br>Jennie Andersson<br>E-post: …"` — ett
   EFTERFÖLJANDE fält ("E-post") i SAMMA block fick den giriga namn-segment-
   regexen att svälja in ordet "E-post" i namnkandidaten, vilket via
   all-or-nothing-splitregeln kasserade BÅDA de giltiga namnen (inte bara det
   ogiltiga tredje). Fixat med en negativ lookahead i
   `RAW_NAME_SEGMENT_SOURCE` som stoppar segmentet innan en ny "\nordn:"-rad
   påbörjas — en strukturell, deterministisk gräns.
2. **Falsk positiv, "BRF"-text:** allabrf.se/…/styrelse har en kontaktmodal med
   rubriken `<h3>Kontakta BRF Antennen</h3>` — tre kapitaliserade ord, klarade
   ordräkningsregeln och plockades upp som en (påhittad) suppleant. Fixat med
   `NON_NAME_WORDS`-spärren beskriven ovan.
3. **"Aktuell styrelse" dolde legitima flerpersonsroller:** se konflikt-
   avsnittet ovan — en direkt följd av att konfliktmodellen korrekt slutade
   flagga Ledamot/Suppleant/Valberedning, vilket avslöjade att
   `BoardContactCard.tsx` förlitade sig på just den (felaktiga) flaggan för
   att avgöra om FLERA personer skulle visas som aktuella.

**Resultat per BRF (efter fixarna):**

| BRF | Styrelsemedlemmar (aktuella) | Kontakter | Källa | Konflikter |
|---|---|---|---|---|
| Breitenfeld | 7 (Ordförande, Vice ordf., 3 Ledamot, 2 Suppleant) | 2 | www.breitenfeld.se | 0 |
| Jakten | 3 (Ordförande, 2 Valberedning) | 1 | jakten.nu | 0 |
| Linnégatan 41-45 | 6 (Vice ordf., Sekreterare, 3 Ledamot, Suppleant) | 1 | www.linne4145.se | 0 |
| Antennen | 0 (enda fyndet var falsk positiv, avvisad) | 2 | allabrf.se / www.brfantennen.se | 0 |

**Falska positiver rapporterade separat (per instruktion):** 2 st, båda
identifierade, avvisade via granskningsflödet med anledningen "Parserfel", och
grundorsakade/fixade i extraktorkoden (se ovan) — inte bara dolda i UI:t.

**Ingen automatisk skrivning till `Brf`-fält verifierad:** kodgranskning
bekräftar att `BoardContactService` ENDAST läser `prisma.brf.findUnique` (3
ställen), aldrig `update`/`upsert`/`create` mot `Brf`. Inga nya BRF:er skapades
av crawlen.

### Ytterligare bugg hittad under browserverifiering (ej del av piloten)

`/board-contacts/review`s fritextsökfält (`Sök BRF…`) läste och skrev sitt
`value` direkt mot URL:en (`router.push()` per tangenttryckning, inget lokalt
state) — snabb inmatning (bekräftat både via automatiserad testning och genom
kodgranskning av mönstret) kunde tappa tecken eftersom en controlled input
återställs till senast committade prop innan en async navigation hunnit slå
igenom. Fixat med lokalt bufferstate + debounce (300 ms) mot URL:en; filtreringen
själv är redan klientside (mot redan hämtad data) så ingen extra nätverkstrafik
tillkom.

### Tester och verifiering

- Backend: **541/541** gröna (`npm test`, upp från 497 vid sprintstart) —
  30 nya/uppdaterade tester i `board-contact-extractor.spec.ts`, 13 i
  `board-conflict.spec.ts`, 4 nya integrationstester i
  `board-contact.integration.spec.ts`, 1 ny i `dashboard.integration.spec.ts`.
- `npx tsc --noEmit` (backend+frontend), `npm run lint` (backend+frontend),
  `npm run build` (backend `nest build`, frontend `next build`) — alla rena.
- `npx prisma validate` — OK.
- Browserverifiering (17 punkter) genomförd mot riktiga pilot-BRF:er och en
  körande dev-instans: granskningskö, samtliga filter, sortering, verifiera,
  avvisa (med samtliga 6 fördefinierade anledningar bekräftade i UI:t), markera
  inaktuell, konfliktvisning (0 efter fix, korrekt), BRF-detaljsidans aktuella
  styrelse (fixad live), historik (expandera/kollapsa), BRF-kontakter (separata
  från `Brf.email`), källa, manuell registrering (formulär verifierat), hover,
  kondenserad layout, responsivitet (tabellens EGEN horisontella scroll vid
  900px, ingen sidscroll), inga konsolfel (kontrollerat på tre sidor).
- Regression: Dashboard (inkl. de nya KPI:erna, integrationstest), BRF-register,
  BRF-detalj, Dokument, Dokumentkandidater, allabrf.se-connector, Bolagsverket-
  modulen — alla oförändrade/gröna. Stadsnätsportalen ej rörd (ingen fil
  utanför `C:\Projekt\BRF-Portalen` skriven).

### Kända begränsningar

- Antennen saknar en publik sida med faktiska styrelsenamn i de källor som
  granskades — dess enda styrelsefynd var den falska positiven, nu avvisad.
  Detta rapporteras ärligt som en täckningslucka, inte som ett parserfel.
- `SINGLE_OCCUPANCY_ROLES`/multi-occupancy-distinktionen är dubblerad (backend
  `board-conflict.ts` + frontend `BoardContactCard.tsx`) eftersom frontend inte
  kan importera backend-TypeScript rakt av — samma lista, tydligt kommenterad
  på båda ställena, men inte en enda källa. Värt att lyfta om fler roll-
  beroende regler tillkommer.
- Ingen ny connector byggd (NO-GO för svenskbrf.se) — täckningen utökas inte
  denna sprint, i linje med "precision går före täckning".
- `REVISOR`/`OVRIG` behandlas som flerpersonsroller (ingen konfliktjämförelse)
  trots att en förening ofta bara har 1-2 revisorer — en medveten, konservativ
  avvägning (hellre missa en sällsynt revisor-konflikt än att återupprepa
  Ledamot/Suppleant-bekymret för en roll utan tydligt en-persons-facit).

### Rekommenderat nästa steg

1. **BRF-017 — Connector- och discovery-skalning** (nämnt av användaren som
   troligt fokus): skala den nu förbättrade infrastrukturen över ett mycket
   större BRF-urval. Bör inkludera ett nytt, oberoende connector-benchmark
   (minst 5 sidor) mot en annan kandidatkälla än svenskbrf.se.
2. Fyll dokumentationsluckan för BRF-007–BRF-015 om det blir praktiskt
   värdefullt (t.ex. inför en extern genomgång) — kräver att någon med full
   kontext över de sprintarna skriver den, inte en efterhandskonstruktion.
3. Överväg att bryta ut `SINGLE_OCCUPANCY_ROLES` till en delad konstant (t.ex.
   genererad från Prisma-schemat eller en liten delad JSON) om fler roll-
   beroende regler tillkommer, för att undvika framtida drift mellan de två
   dubblerade listorna.

## SPRINT BRF-006 — TV, bredband & avtal

**Status: Klar (2026-08-11).**

### Bakgrund

Portalen kunde ännu inte lagra eller visa TV-/bredbandsavtal — BRF-detaljsidans
"TV & bredband"-kort var en ren platshållare, och `Agreement`/`AgreementService`/
`Supplier`/`PriceRecord`/`PriceCalculationBasis`/evidensmodellerna fanns bara i
schemat (0 rader kod använde dem, bekräftat via grep innan sprinten startade).
BRF-005:s dashboard hade dock REDAN kopplat sina TV-/bredbands-/pris-/
leverantörs-/avtalsslut-KPI:er mot exakt dessa relationer i förväg — de har alltså
visat riktiga (fram tills nu ständigt noll) värden hela tiden och behövde ingen
egen ändring för att "börja fungera" så fort avtal registreras.

### Schemaändringar (två migrationer)

`20260811110226_agreement_tv_broadband`:
- `ServiceType.TELEPHONY`, `AgreementStatus.UNKNOWN` tillagda.
- `Agreement`: nya fält `autoRenew Boolean?`, `renewalPeriodMonths Int?`, `comment String?`.
- `AgreementFieldName`: `AUTO_RENEW`, `RENEWAL_PERIOD_MONTHS` (för evidens på de nya fälten).
- `AgreementFieldEvidence`: nytt `valueBool Boolean?` (samma mönster som `AgreementServiceFieldEvidence.valueBool`).
- `AgreementServiceFieldName`: `TV_BOX_COUNT`. `AgreementService`: nytt fält `tvBoxCount Int?`.

`20260811112546_agreement_service_group_agreement_tristate`:
- `AgreementService.groupAgreement` ändrad från `Boolean @default(false)` till
  `Boolean?` (ingen default). Krav #7 bad uttryckligen om "gruppavtal ja/nej/
  **okänt**" - `false` som default hade dolt "okänt" bakom "nej". Säker ändring
  eftersom noll rader använde fältet innan denna sprint.

Inga andra schemaändringar - `PriceRecord`/`PriceCalculationBasis`/`Source`/
`SourceReference` var redan fullt tillräckliga (krav #1: "lägg endast till det
som verkligen saknas").

### Avtalsstatus — deterministisk, inte lagrad (krav #5)

`agreement/agreement-status.ts`: `computeAgreementStatus()` beräknar ACTIVE/
UPCOMING/EXPIRED/UNKNOWN FÄRSKT från `startDate`/`endDate` vid varje läsning -
aldrig lagrat, kan aldrig bli inkonsekvent med datumen. Det lagrade
`Agreement.status`-fältet används ENDAST som manuell override för `TERMINATED`
(förtida uppsägning - kan inte härledas ur datum). En egen action, "Avsluta
avtal i förtid" (`POST /agreements/:id/terminate`), är den enda vägen dit -
det vanliga redigeringsformuläret har ingen statusväljare alls.

### Prisberäkning — beräknas vid läsning, lagras inte igen (krav #9-11)

`agreement/price-calculation.ts`: `computeDerivedPrices()` räknar om en
explicit SOURCE-prisrad (t.ex. `129 kr/lgh/mån`) till de andra representationerna
(`kr/mån`/`kr/år`) på begäran, taggade `dataQuality: 'CALCULATED'` med
beräkningsunderlaget (`sourceAmount`, `sourceUnit`, `apartmentCount`) inline i
svaret. INGET beräknat värde skapar en egen `PriceRecord`/`PriceCalculationBasis`-
rad (skulle vara exakt den "lagra samma värde flera gånger"-dubblering krav #9
varnar för). Om `apartmentCount` saknas returneras inga totalpriser alls - de
gissas aldrig (krav #11, verifierat i test).

### Backend: tre nya moduler

- `backend/src/supplier/` - `GET/POST /suppliers`. `findOrCreate()` är
  case-/whitespace-okänsligt dubblettskydd (INGEN fuzzy matching - exakt namn
  efter trim+lowercase).
- `backend/src/agreement/` - `AgreementsService` (medvetet döpt med -s, inte
  `AgreementService`, för att undvika namnkollision med Prisma-modellen
  `AgreementService`). Tre controllers: `BrfAgreementsController`
  (`/brfs/:brfId/agreements`), `AgreementController` (`/agreements/:id`, …),
  `AgreementServiceController` (`/agreement-services/:id`, …).
- Provenance: varje create/update som anger en `source` skapar en delad
  `Source`+`SourceReference` (type=DOCUMENT om ett Document kopplas, annars
  MANUAL_ENTRY) och en `AgreementFieldEvidence`/`AgreementServiceFieldEvidence`-
  rad PER ändrat fält. `update()` skapar ny evidens ENDAST för fält som
  faktiskt ändrat värde (diff mot befintlig rad) - append-only, gammal evidens
  raderas aldrig.
- Ingen DELETE-endpoint för `Agreement`/`AgreementService` (krav #23: "var
  försiktig med fysisk DELETE... implementera inte aggressiv permanent
  radering"). "Avsluta avtal i förtid" är den implementerade vägen att göra
  ett avtal inaktivt utan att förstöra evidence/prishistorik.

### Frontend

- BRF-detaljsidan: "TV & bredband" (två kompakta kort, ett per tjänstetyp,
  väljer tjänsten från det ACTIVE-avtalet om flera finns) + "Avtal"
  (kondenserad tabell: Leverantör/Tjänster/Start/Avtalslut/Uppsägning/Pris/
  Status/Åtgärd, samma hover-mönster som `/documents/candidates`).
  `CreateAgreementDialog` (INGEN leverantörsväljare - se nästa stycke),
  `AddServiceDialog` (leverantör + typspecifika fält + valfritt pris i samma
  formulär).
- Ny route `/agreements/[id]`: avtalsperiod, tjänster (med prishistorik +
  evidenstabell per tjänst), avtalsnivå-pris, evidenstabell (avtal),
  "Redigera"/"Avsluta avtal i förtid".
- **Arkitekturbeslut:** `CreateAgreementDialog` har INGET leverantörsfält, trots
  att sprintuppdraget (krav #20) listade "Supplier" som ett fält i
  skapa-avtal-formuläret. Anledningen: `Agreement`-modellen äger inte
  `supplierId` (CLAUDE.md §9: "Agreement äger INTE Supplier direkt" - leverantör
  hör till `AgreementService`). Att lägga till ett leverantörsfält på
  avtalsformuläret hade antingen krävt att bryta den regeln eller att fältet
  bara vore kosmetiskt/ignorerat. Löst genom att `onCreated` för ett nytt avtal
  omedelbart öppnar "Lägg till tjänst"-dialogen (som HAR leverantörsval) - i
  praktiken en tvåstegs-wizard som känns som ett enda flöde.
- `groupAgreement` är tre värden i UI:t: "Okänt" (default)/"Ja"/"Nej" - matchar
  det nu nullable schemafältet.

### Dashboard

BRF-005:s befintliga TV-/bredbands-/pris-/leverantörs-/avtalsslut-KPI:er visar
nu (för första gången) riktiga värden så fort avtal registreras - ingen
kodändring behövdes där. Nytt: `contractsExpiring` (`within3/6/12/24Months`,
distinkta BRF:er, endast avtal vars BERÄKNADE status är ACTIVE/UPCOMING),
med fyra nya KPI-kort under "TV & bredband"-panelen.

### En bugg hittad och fixad under browserverifiering

Den körande backend-dev-processen (`nest start --watch`) hade av allt att
döma fastnat i ett trasigt tillstånd efter flera snabba schemaändringar under
sprinten och serverade en GAMMAL byggd version av `dashboard.service.ts` utan
`contractsExpiring` - `/` kraschade med "Cannot read properties of undefined
(reading 'within3Months')". Åtgärdat genom att döda och starta om
dev-processen rent (bekräftat att endast BRF-Portalens process, inte
Stadsnätsportalens, påverkades). Ingen kodbugg - ren dev-miljö-hygien. Notera
för framtida sprintar: om `npm run build`/`tsc`/testerna är gröna men
webbläsaren ändå visar gammalt beteende, misstänk en fastnad watch-process
innan koden.

### Tester och verifiering

- 38 nya tester i huvudsviten (13 avtalsstatus, 7 prisberäkning, 4 Supplier-
  integration, 13 Agreement-integration, 1 ny dashboard-integration för
  `contractsExpiring`) - `npm test`: **297/297** gröna (upp från 259 vid
  sprintstart). Plus 9 nya Agreement-e2e/HTTP-tester i den separata
  `test:e2e`-sviten: **22/22** gröna (upp från 13). `npm run build`/`lint`/
  `tsc --noEmit` rena på både backend och frontend. Frontend-build bekräftar
  rätt routelista inkl. `/agreements/[id]`.
- Browserverifiering (15 punkter, se sprintuppdraget) genomförd mot **Brf
  Antennen** (verklig BRF, 131 lgh) med tydligt märkt testdata
  ("TESTAVTAL BRF-006 …", "TESTLEVERANTÖR BRF-006") - skapade avtal, la till
  bredbandstjänst (leverantör/hastighet/gruppavtal/pris 129 kr/lgh/mån),
  verifierade beräknat totalpris (129 × 131 = **16 899 kr/mån**, **202 788
  kr/år**, tydligt märkt "(beräknat)"), datakvalitet-badges, evidenstabell
  (fält/värde/kvalitet/källa/tidpunkt), redigering (uppsägningstid 12→6 mån,
  la till automatisk förlängning), och en separat TV-tjänst utan pris/
  gruppavtal (verifierade att status blir "Okänt" och gruppavtal "Okänt" när
  inget är känt, inte "Nej"). Ingen horisontell overflow (verifierat via
  `scrollWidth`/`clientWidth`), inga konsolfel. All testdata (2 avtal, 1
  tjänst, 1 leverantör, 3 Source/SourceReference-par) raderad efteråt -
  199 riktiga BRF:er och tidigare data oförändrade (verifierat).

### Kända begränsningar / medvetna avgränsningar

- Avtalstabellens "PRIS"-kolumn visar avtalets EGET pris (sällsynt - de flesta
  priser sitter på tjänsten), inte en aggregering av dess tjänsters priser -
  medvetet, för att undvika att blanda ihop olika enheter/valutor från flera
  tjänster i en enda cell. Tjänstens pris syns i "TV & bredband"-kortet och på
  avtalsdetaljsidan.
- Inga filter på `/brfs` (bredbandsleverantör, avtal löper ut före datum, …) -
  sprintuppdraget prioriterade uttryckligen avtals-CRUD och BRF-detaljsidan
  över detta (krav #27). Backend-datamodellen stödjer sådana filter naturligt
  när/om de byggs.
- Ingen DELETE-endpoint för Agreement/AgreementService (se ovan) - om verklig
  radering blir nödvändigt kräver det ett separat beslut om soft-delete.

## SPRINT BRF-005 — Dashboard & datatäckning

**Status: Klar (2026-08-11).**

### Bakgrund

Portalen saknade en riktig startsida — `/` var upptagen av BRF-registret (sök/filter/sortering/
paginering), inte en placeholder som sprintuppdraget antog. Efter avstämning flyttades registret
till `/brfs` och `/` blev en ny aggregerad översikts-dashboard: KPI:er, datatäckning, dokument-
och discovery-status, datakvalitet, kommun-/förvaltarfördelning, en åtgärdslista och senaste
aktivitet — allt läst från befintlig data, inga nya affärsregler eller demo-data.

### Vad som byggts

**Backend — ny endpoint `GET /dashboard/summary`**
(`backend/src/dashboard/{dashboard.module.ts,dashboard.controller.ts,dashboard.service.ts}`,
registrerad i `app.module.ts`). Ett enda anrop aggregerar allt dashboarden behöver (ingen N+1,
inga fulla radhämtningar för att räkna i JavaScript — allt är `COUNT`/`groupBy` i databasen, körda
parallellt med `Promise.all`). Svaret innehåller sektionerna `brf`, `contact`, `documents`,
`discovery`, `tvBroadband`, `dataQuality`, `coverage`, `managingAgents`, `needsReview`,
`recentDocuments`, `recentActivity`.

**KPI-definitioner (hur varje tal räknas):**
- **Datatäckning** (`coverage`): täljare/nämnare där nämnaren alltid är `Brf.count()` totalt.
  Webbplats/e-post/förvaltare = `Brf` med respektive fält `not null`. "Minst ett dokument" =
  antal distinkta `brfId` i `Document.groupBy(['brfId'])`. "Minst en årsredovisning" = samma men
  filtrerat på `documentType=ANNUAL_REPORT`. TV-/bredbands-/pris-/avtalsslutdata = `Brf.count()`
  med ett relationsfilter genom `Agreement`→`AgreementService`/`PriceRecord` (t.ex.
  `agreements.some.services.some.serviceType='TV'`).
- **Aktuell årgång årsredovisning**: `Document.groupBy(['brfId'], {where:{documentType:
  ANNUAL_REPORT}, _max:{fiscalYear}})` — en BRF räknas som "aktuell" om dess senaste kända
  årsredovisning har `fiscalYear >= innevarande år - 1`.
- **Dokumentstatus**: `Document.groupBy(['status'])`, mappat till alla fem `DocumentStatus`-värden
  (saknade värden fylls med 0 istället för att utelämnas).
- **Discovery-täckning**: "kontrollerade" = antal distinkta `brfId` i `DiscoveryRun.groupBy(['brfId'])`;
  "aldrig kontrollerade" = totalt BRF minus detta. Kandidatstatus = `DocumentCandidate.groupBy(['status'])`.
- **Datakvalitet**: summan av `groupBy(['dataQuality'])` över tre distinkta faktatabeller —
  `AgreementFieldEvidence` (exkl. `retractedAt != null`), `AgreementServiceFieldEvidence` (samma
  filter) och `PriceRecord` (har ingen retraction, alla rader räknas). Dessa tre tabeller
  representerar olika faktiska datapunkter (avtalsfält, tjänstefält, prisposter), så summering
  dubbelräknar inte samma faktum — se CLAUDE.md §12/§22.
- **Förvaltarfördelning**: `ManagingAgent.findMany` med `_count.brfs`, sorterat i JS, topp 5 +
  `other` (resten summerat) + `unidentified` (`Brf.count({managingAgentId: null})`).
- **Senaste aktivitet**: sammanslagning av fyra separata, redan tidsstämplade källor (`Document.
  uploadedAt`, `DocumentCandidate.discoveredAt`, `DocumentCandidate.reviewedAt`+status,
  `DiscoveryRun.completedAt`+status) — sorterat fallande, topp 15. **Ingen ny `AuditLog`-modell
  byggdes**; befintliga tidsstämplar räckte för de aktivitetstyper som faktiskt går att visa
  korrekt, i linje med sprintuppdraget.
- **Status-filter på `/documents`**: `ListDocumentsDto`/`DocumentsService.list()` fick ett nytt
  valfritt `status`-fält (samma mönster som `documentType`) så dashboardens "OCR krävs"/
  "Extraktionsfel"-kort kan djup-länka dit.

**Frontend**
- BRF-registret flyttat oförändrat: `frontend/src/app/page.tsx` → `frontend/src/app/brfs/page.tsx`
  (endast funktionsnamnet `Home`→`BrfsPage` ändrat — sök, kommun-/förvaltarfilter, sortering,
  paginering, klickbara rader och API-anrop är en exakt kopia).
- Ny dashboard på `/` (`frontend/src/app/page.tsx`): KPI-kort, kompakta CSS-progressbars för
  datatäckning/dokumentstatus/datakvalitet/kommun-/förvaltarfördelning (inget nytt
  diagrambibliotek installerat — projektet hade inget sedan tidigare och behovet täcktes av
  Tailwind-baserade bars), "Behöver din granskning" med klickbara rader, "Senaste dokument"
  (tabell) och "Senaste aktivitet" (flöde).
- `Sidebar.tsx`: `Översikt` → `/` (aktiverad, "snart"-badge borttagen), `BRF:er` → `/brfs`.
  `isPathActive` uppdaterad så `/brfs` matchar både `/brfs` och `/brf/:id`-detaljsidor, och `/`
  matchar endast exakt roten.
- `app/brf/[id]/page.tsx`: "Tillbaka till BRF-registret" pekar nu på `/brfs`.
- `/documents` och `/documents/candidates` läser nu `status` (och `/documents` även `brfId`/
  `documentType`) från URL-query vid sidladdning, så dashboardens genvägar (`?status=PENDING`,
  `?status=OCR_REQUIRED`, `?status=EXTRACTION_FAILED`) faktiskt filtrerar vyn direkt.
- `lib/api.ts`: `fetchDashboardSummary()` + fullständiga TypeScript-typer för svaret, samt
  `status` tillagt på `ListDocumentsParams`/`fetchDocuments`.

### Tekniska beslut

- Dashboarden är EN endpoint (`/dashboard/summary`), inte 15–20 separata anrop, men internt är
  det ~30 småfrågor körda parallellt — bedömt rimligt för nuvarande och nära framtida
  datavolym (hundratals till några tusen BRF:er) utan cache eller materialiserade vyer.
- Inget diagrambibliotek installerades (CLAUDE.md/sprintuppdraget avrådde uttryckligen från detta
  för enkla stapeldiagram) — all visualisering är CSS-bredd-baserade progressbars.
- Ingen `AuditLog`-modell byggdes trots att `ARCHITECTURE.md` nämner den som rekommenderat
  nästa steg sedan tidigare sprintar — utanför scope för BRF-005, och befintliga tidsstämplar
  räckte för de aktivitetstyper som går att visa idag.

### Tester och verifiering

- Nytt integrationstest `backend/src/dashboard/dashboard.integration.spec.ts` (8 tester): skapar
  två temporära BRF:er + dokument/kandidater/discovery-körningar med en unik påhittad kommun,
  verifierar exakta träffar där möjligt och deltan där dashboarden aggregerar över hela
  dev-databasen (samma mönster som `document-discovery.integration.spec.ts`).
- Full backend-testsvit grön: 28 test suites / 259 tester (varav 8 nya). `test:e2e`: 13/13 gröna.
  `npm run build` och `npm run lint` (eslint --fix) rena.
- Frontend: `npx tsc --noEmit`, `npm run lint`, `npm run build` (Next.js 16/Turbopack) — alla rena.
  `next build` bekräftar rätt routelista: `/`, `/brfs`, `/documents`, `/documents/[id]`,
  `/documents/candidates`, `/brf/[id]`.
- Browserverifiering mot `http://localhost:3100/`: dashboard-siffror stämde mot direkta
  `curl http://localhost:4100/dashboard/summary`-anrop (199 BRF, 161/27/11 Göteborg/Mölndal/
  Partille, 74/199 webbplats, 118/199 e-post, 156/199 förvaltare m.m.). `/brfs` testat med
  sökning ("Antennen" → 1 träff), klick till detaljsida och tillbaka-länk till `/brfs`, sidomenyns
  aktiva state korrekt på `/`, `/brfs`, `/documents` och `/documents/candidates`. Djup-länkarna
  `/documents/candidates?status=PENDING` och `/documents?status=OCR_REQUIRED` verifierade och gav
  korrekt förfiltrerad vy. Inga konsolfel. **Begränsning:** webbläsarverktygets
  skärmdumpsfunktion blev instabil (verktygsinternt CDP-fel, en flik slutade svara) mot slutet av
  sessionen — paginering/sortering på `/brfs` verifierades därför via kodgranskning (oförändrad
  kopia av tidigare fungerande sida) snarare än ett sista interaktivt klicktest.
- **OBS:** en annan samtidig process (sprint BRF-004D, Bolagsverket-förberedelser) körde riktig
  discovery/import mot dev-databasen under denna sprint, vilket förklarar att antal dokument/
  kandidater ökade mellan tidiga och sena kontroller under sessionen — bekräftar samtidigt att
  dashboardens siffror uppdateras korrekt live.

### Kvarstående frågor / rekommenderat nästa steg

- `AuditLog` (rekommenderad i `ARCHITECTURE.md` sedan tidigare) skulle ge en mer fullständig och
  konsekvent aktivitetslogg än dagens sammanslagning av fyra separata tidsstämpelkällor.
- TV-/bredbands-/prisdata och datakvalitet visar korrekt "tomt nuläge" (0/199) tills
  Agreement/AgreementService/PriceRecord-data börjar importeras i en senare sprint.
- Municipality-listan i dashboarden hanterar `null`-kommun (visas som separat rad) men datasetet
  har idag inga sådana rader.

## SPRINT BRF-004D — Bolagsverket Provider, förberedande integration

**Status: Klar (2026-08-11). Förberedelsesprint — inga riktiga credentials, ingen liveimport.**

### Bakgrund

Kundanmälan till Bolagsverkets kostnadsfria "värdefulla datamängder"-API är
inskickad; riktiga API-uppgifter saknas ännu. Målet var att förbereda
BRF-Portalen för integrationen så långt det är säkert och rimligt utan
credentials och utan att gissa produktionsdatans form.

### Vad som byggts

Ny isolerad modul `backend/src/bolagsverket/` (se ARCHITECTURE.md för
fullständig filstruktur och motivering) med tydlig lagerseparation:
konfiguration (endast env vars) → OAuth2 client-credentials-autentisering
med token-cache/single-flight → hastighetsbegränsad HTTP-transport med
retry/backoff → defensiv mapping (kraschar aldrig på oväntat svar) →
högnivå-klient (`BolagsverketClientService.getOrganisation(orgnr)`) → en ren
diff-funktion mot lokal `Brf` (`compareBrfWithBolagsverket`) → en
provenance-helper som återanvänder Source/SourceReference
(`type=EXTERNAL_API`, nytt enum-värde) → en 10-BRF-pilot (CLI, READ-ONLY).

**Schema:** migration `20260811072921_bolagsverket_prep` lade till
`SourceType.EXTERNAL_API` och `DiscoveryMethod.BOLAGSVERKET`. Inga andra
schemaändringar. 199 BRF:er, 1 Document, 74 DocumentCandidate, 8 Source
oförändrade efter migrationen (verifierat via direkt DB-kontroll).

**Dokumentlista:** `BolagsverketDocumentListProvider` är en MEDVETEN STUB
(returnerar alltid `[]`), registrerad i `DiscoveryProvidersModule` precis som
`HsbProvider`/`RiksbyggenProvider`/`SearchProvider` - riskfri eftersom den
aldrig gör nätverksanrop. Se "Varför" nedan.

**Ingen automatisk skrivning:** diff-funktionen är ren (inga sidoeffekter),
pilot-CLI:t läser BRF:er via `findUnique` och anropar ALDRIG `update`/
`create`/`delete` på `Brf`. Verifierat både via typkontrakt (`PilotBrfReader`
exponerar bara `findUnique`) och genom att faktiskt köra kommandot.

### Officiella endpoints/produkter identifierade

| Produkt | Status | Relevans |
|---|---|---|
| API för värdefulla datamängder | Gratis, ingen avtal, lanserad 2025-02-03 (Bolagsverket + SCB) | Detta är produkten kundanmälan gäller |
| API för att hämta företagsinformation | Äldre, avtalsbaserad | Ej relevant (kräver avtal) |
| API för aktuell företagsinformation för aktiebolag (betaversion) | Namngiven specifikt för aktiebolag | Utesluter sannolikt BRF/ekonomisk förening |

**Bekräftat:** organisationsformen "BRF/Bostadsrättsförening" OMFATTAS av de
grundläggande organisationsuppgifterna (namn, organisationsform, adresser,
verksamhetsbeskrivning, SNI-kod) i värdefulla datamängder-API:et.

**Bekräftat (viktigast för dokumentdelen):** ekonomiska föreningar/BRF:er kan
ÄNNU INTE lämna in årsredovisningar digitalt (iXBRL) till Bolagsverket -
detta gäller idag bara aktiebolag. Föreningar lämnar in i pappersform. Det
finns alltså i skrivande stund ingen känd, dokumenterad grund för att
BRF-årsredovisningar skulle finnas i API:ets dokumentdata. Källor: Bolagsverkets
och FAR:s egna nyhetsartiklar om det nya kravet på föreningar att lämna in
årsredovisning från och med räkenskapsår som börjar 2025-01-01 eller senare.

### Autentiseringsmodell

OAuth2 "client credentials"-flödet (RFC 6749 §4.4) mot en WSO2-baserad
API-portal (`portal.api.bolagsverket.se`), Bearer-token, JSON/REST över
HTTPS. Detta mönster är bekräftat via flera oberoende källutdrag (inkl.
Bolagsverkets egen FAQ-sida, indexerad i sökmotorträffar). Klienten cachar
token i minnet med 30 sekunders säkerhetsmarginal före utgång och
"single-flight" (samtidiga anrop delar en pågående token-begäran).

### Öppna frågor inför BRF-004D-B (live-piloten)

bolagsverket.se blockerar automatiserad hämtning med en captcha, och
utvecklarportalen (`portal.api.bolagsverket.se/devportal`) är en JS-renderad
WSO2-portal som inte gick att läsa utan inloggning/JS-körning i denna sprint.
Följande är därför INTE bekräftat mot primärkällan och kräver verifiering med
riktiga credentials:

1. **Exakt token-URL och API-bas-URL.** Läses från `BOLAGSVERKET_TOKEN_URL`/
   `BOLAGSVERKET_API_BASE_URL` - inga hårdkodade gissningar i koden.
2. **Exakt scope-namn** (t.ex. `vardefulla-datamangder:read` - sett hos en
   tredjepartskälla, inte primärkällan).
3. **Exakt sökväg för organisationsuppslag** - antagen som
   `/organisationer/{organisationNumber}` i `bolagsverket-client.service.ts`,
   en enda tydligt markerad plats att justera.
4. **Exakt JSON-schema/fältnamn** i svaret - `organisation-mapper.ts` provar
   flera rimliga kandidatnycklar (t.ex. `organisationsnamn`/`namn`/`name`) och
   returnerar `null` (kraschar aldrig) om inget matchar. MÅSTE ses mot ett
   riktigt svar och justeras.
5. **Faktisk rate limit.** En tredjepartskälla nämnde "60/min, 5000/dag" men
   det visade sig gälla en annan tjänsts EGEN proxy, inte Bolagsverket -
   medvetet INTE återanvänd. Klienten defaultar till 30 anrop/minut
   (`BOLAGSVERKET_MAX_REQUESTS_PER_MINUTE`), försiktigt och konfigurerbart.
6. **Om en dokument-/årsredovisningsendpoint alls finns** för BRF/ekonomisk
   förening, trots att digital inlämning för föreningar ännu inte är
   tillgänglig (se ovan) - piloten bör undersöka detta explicit även om
   förväntan är att svaret blir nej.

### Hur BRF-004D-B ska köras när credentials kommer

1. Lägg riktiga värden i `backend/.env` (se `backend/.env.example` för alla
   variabelnamn: `BOLAGSVERKET_CLIENT_ID`, `BOLAGSVERKET_CLIENT_SECRET`,
   `BOLAGSVERKET_TOKEN_URL`, `BOLAGSVERKET_API_BASE_URL`, valfritt
   `BOLAGSVERKET_SCOPE`/`BOLAGSVERKET_ENVIRONMENT=test`).
2. Kör `npm run pilot:bolagsverket` i `backend/`. Kommandot vägrar köra (utan
   att röra nätverket) om något av de fyra obligatoriska värdena saknas.
3. Kommandot kör READ-ONLY mot samma 10 pilot-BRF:er som BRF-004/004B/004C-A
   (`pilot/pilot-brf-list.ts`), skriver en Markdown-tabell till konsolen och
   en fullständig JSON-rapport till `backend/bolagsverket-pilot-logs/`.
4. Justera `organisation-mapper.ts`/sökvägen i `bolagsverket-client.service.ts`
   iterativt mot det riktiga svaret tills fälten mappas korrekt (öppen fråga
   #3–4 ovan).
5. Undersök explicit om någon dokument-/årsredovisningsendpoint returnerar
   något alls för BRF:erna (öppen fråga #6).
6. Besluta, utifrån faktisk datakvalitet/täckning, vilka fält som får
   synkroniseras automatiskt - ingen automatisk merge sker förrän detta beslut
   är fattat.
7. Besluta därefter om/i vilken omfattning Brave SearchProvider (BRF-004C-B)
   fortfarande behövs.

### Verifiering

- Backend: `tsc --noEmit`, `eslint` (hela `src/`), `npm test` (259/259 gröna,
  58 nya för Bolagsverket) och `npm run build` - alla rena.
- Pilot-CLI:t kördes faktiskt (utan `.env`-credentials) och vägrade köra med
  ett tydligt meddelande, exit-kod 1, noll nätverksanrop - verifierar
  säkerhetsspärren konkret snarare än bara i teorin.
- DB-kontroll: 199 BRF, 1 Document, 74 DocumentCandidate, 8 Source - alla
  oförändrade efter migrationen.
- Stadsnätsportalen: inte rörd (inga filer lästa/skrivna utanför
  `C:\Projekt\BRF-Portalen`).

## SPRINT BRF-004C-A — Utvärdering av extern dokumentsökning

**Status: Klar (2026-08-10). Utrednings-/benchmarksprint — ingen kod i produktion.**

### Bakgrund

BRF-004B nådde 4/10 BRF:er med korrekt identifierad årsredovisning (mål var helst
7/10). Frågan för denna sprint: kan en extern söktjänst (Brave/Google/Bing/SERP-proxy/
Common Crawl) höja träffsäkerheten tillräckligt för att motivera att bygga en
`SearchProvider`? Inget köptes, inget kontonyckel skaffades, ingen kod skrevs i
produktionsarkitekturen — enbart research, prisverifiering mot officiell dokumentation
(kontrollerat 2026-08-10) och read-only sökbenchmark mot samma 10 pilot-BRF:er som
BRF-004/004B, med fokus på de 6 som saknade korrekt identifierad rapport.

### Prisbild (verifierad mot officiell dokumentation 2026-08-10)

| Tjänst | Pris | Gratisnivå | Status |
|---|---|---|---|
| Brave Search API | $5/1000 sökningar | $5 kredit/månad (~1000 sökn.) | Öppen för nya kunder, kräver kort |
| Google Custom Search JSON API | $5/1000 (max 10k/dag) | 100/dag | **Stängd för nya kunder** (retirement 2027-01-01) |
| Grounding with Bing Search (Azure) | $35/1000 | — | Ersätter nedlagda Bing Search API (nedlagd 2025-08-11); kräver full Azure-etablering |
| Vertex AI Search / Google Search grounding | $14–45/1000 | 10 000/mån (bas) | Kräver GCP + Gemini-integration, hög komplexitet för vårt syfte |
| SerpApi | $25/1000 → ~$9,17/1000 vid högre volym | 250/månad | Skrapar riktiga Google-SERP:ar, enkel signup |
| Common Crawl | Gratis | Obegränsad | Periodiskt arkivindex (CDX), INTE realtidssökning — indexerar heller inte inloggningsskyddat innehåll |

Google Custom Search är alltså inte längre ett realistiskt val för ett nytt projekt.
Bing/Azure-alternativet är dyrast och mest komplext. Brave och SerpApi är de enda
praktiskt gångbara betaltjänsterna idag.

### Kostnadsmodell (antagande: max 3 queries/BRF enligt föreslagen query-strategi, ingen optimering till orealistiskt få anrop)

| Scenario | Queries | Brave ($5/1000) | SerpApi (~$25→9,17/1000) |
|---|---|---|---|
| A. Första insamling, 199 BRF | 597 | ~$3 | ~$15 |
| B. En omkontroll, 199 BRF | 597 | ~$3 | ~$15 |
| C. Månadsvis kontroll, 199 BRF, 1 år | 7 164 | ~$36/år | ~$65–179/år |
| D. Skalning: 500 / 1000 / 5000 BRF, månadsvis/år | 18k / 36k / 180k | ~$90 / $180 / $900 per år | ~$165–450 / $330–900 / $1 650–4 500 per år |
| Hybrid (endast vid 0 lokala kandidater, ~30–60% av BRF:er utlöser sökning, pilot-baserat) | ~40–60% av ovan | Ytterligare ~30–70% lägre | Ytterligare ~30–70% lägre |

**Slutsats: kostnaden är försumbar på denna skala oavsett leverantör** (under ~1000
kr/år ens vid 5000 BRF och månadsvis kontroll). Kostnad är INTE det avgörande
argumentet för eller emot — se resultatet nedan.

### Sökbenchmark: samma 10 pilot-BRF:er, fokus på de 6 tidigare missade

**Metod (viktig begränsning):** Ingen betaltjänst kunde testas utan konto/nyckel
(uttryckligen förbjudet i sprintuppdraget). Istället användes tillgängliga read-only
websökningar (Claude Codes inbyggda websökningsverktyg, sannolikt bakad av en
Bing-liknande allmän webbindexering — INTE en bekräftad direkttest av Brave/Google/
SerpApi specifikt) som en rimlig proxy för frågan "kan en sökmotor överhuvudtaget hitta
dokumentet". Alla funna PDF-kandidater kontrollerades sedan med den riktiga,
befintliga `PdfIdentityInspector` (samma motor som produktionen använder) mot
BRF:ens faktiska namn/org.nr — utan att skapa någon `DocumentCandidate`/`Document`.
Detta separerar **VERIFIERAT RESULTAT** (kört mot verklig kod) från **FÖRVÄNTAD
KAPACITET** (endast läst i leverantörsdokumentation).

| BRF | Resultat | Källa | Identitet |
|---|---|---|---|
| Brf Antennen | ✅ **NY korrekt rapport hittad** (2023) | bovision.se (mäklarannons) | **VERY_HIGH** — org.nr `757201-7684` bekräftat I DOKUMENTET, namn, typ, år — verifierat med `PdfIdentityInspector` |
| Riksbyggen Brf Sagogången | ⚠️ Sannolikt rätt dokument (2024–2025) hittat, men **kan inte maskinverifieras** | bjurfors.se (mäklarannons) | LOW — PDF:en är en **skannad bild-PDF, 0 extraherbara tecken på 44 sidor**. Kräver OCR (uttryckligen utanför scope) eller mänsklig visuell granskning |
| HSB Brf Slottsskogen | ❌ Ej funnen | — | Endast historiska rapporter (2019–2020) offentligt; nyare bakom HSB:s medlemsinloggning (nya.hsb.se/mina-vyer) och Booli-inloggning |
| Riksbyggens Brf Göteborgshus nr 37 | ❌ Ej funnen | — | Egen domän (37an.net) har en "Stadgar/årsredovisning"-sida men UTAN synlig fillänk (troligen inloggningsskyddad/JS-renderad). Historik endast 2011–2014 |
| Riksbyggens Brf Mölndalshus nr 2 | ❌ Ej funnen | — | Egen domän (molndalshus2.se) i princip oanvändbar (frames). Historik endast 2019–2020. Booli kräver inloggning |
| HSB Brf Storängen i Partille | ❌ Ej funnen | — | Finns inte ens på den sekundära arkivkällan (svenskbrf.se). HSB:s egen sida pekar mot inloggningsskyddad dokumentsektion |

**Resultat: 4/10 → som bäst 5/10 automatiskt verifierat (Antennen), 6/10 om en
människa visuellt bekräftar Sagogångens skannade PDF via granskningskön (redan
byggd funktionalitet, kräver ingen ny kod).** Målet 7/10 nås INTE ens med extern
sökning i denna pilot.

**Den viktigaste enskilda upptäckten:** 4 av de 6 missade BRF:erna är inte
"osökbara" — de är **inloggningsskyddade** hos sin egen förvaltare (HSB:s
medlemsportal, Riksbyggens `mitt.riksbyggen.se`, Booli-konto). En sökmotor —
oavsett om den är gratis eller kostar $45/1000 — kan per definition inte indexera
innehåll bakom en inloggning. Extern sökning löser alltså samma problem som
BrafWebsite-providern redan delvis löser (hitta PUBLIKT dokument), men löser INTE
kärnproblemet för de svåraste fallen.

### Återkommande externa domäner (Section 11)

Det starkaste generella mönstret var inte sökmotorer utan **mäklarsajter**:
svensk bostadsrättsförsäljning kräver att säljande mäklare bifogar föreningens
senaste årsredovisning + stadgar. `bjurfors.se`, `svenskfast.se`, `bovision.se` och
`fastighetsbyran.com` hostade i flera fall publika PDF-länkar direkt (utan
inloggning), medan `hemnet.se` och `booli.se` gated dokumenten bakom ett gratis
konto. Detta mönster är intressant nog att flagga för en EVENTUELL framtida
`BrokerListingProvider` — men byggs INTE nu; kräver egen sprint och eget beslut.
`svenskbrf.se` fungerar som en sekundär arkivkälla men var i alla observerade fall
flera år inaktuell för pilot-BRF:erna.

### Hybridstrategi och query-prioritering (Section 9–10)

Rekommenderat flöde om en `SearchProvider` byggs: kör endast när
`BrfWebsiteProvider` inte gav något resultat, med prioritetsordning
`"<org.nr>" årsredovisning` → `"<BRF-namn>" årsredovisning 2025` →
`"<BRF-namn>" årsredovisning pdf`, avbryt tidigt vid första VERY_HIGH/HIGH-träff
efter `PdfIdentityInspector`. Org.nr-frågan prioriteras FÖRST eftersom den ger
starkast identitetssignal i den befintliga `computeIdentityConfidence()`-modellen.

### Säkerhet (Section 13) — ingen ändring krävs

En `SearchProvider` skulle bara returnera en kandidat-URL via samma
`DiscoveryCandidateInput`-gränssnitt som `BrfWebsiteProvider` redan använder.
`DocumentDiscoveryService` behandlar redan alla providers identiskt genom hela
kedjan SafeFetch → SSRF-skydd → Content-Type/storlekskontroll →
`PdfIdentityInspector` → mänskligt godkännande. Sökmotorns resultat betraktas
aldrig som betrott innehåll — arkitekturen kräver ingen ändring för detta.

### Rekommendation (beslutsunderlag, inget implementerat)

- **REKOMMENDERAD**: Brave Search API, endast om ett `SearchProvider` grönljusas
  — billigast, går faktiskt att teckna (till skillnad från Google CSE), enkel
  REST-integration.
- **ALTERNATIV 2**: SerpApi — dyrare per sökning men skrapar riktiga Google-SERP:ar;
  värt att pröva i en liten betald pilot om Brave:s index visar sig svagare för
  svenska lokalsajter i praktiken.
- **ALTERNATIV 3**: Common Crawl — gratis men bara som nischkomplement (URL-
  arkeologi mot kända BRF-domäner), inte som primär lösning; hög egen
  utvecklingskostnad, ingen realtidsdata, löser inte inloggningsproblemet.
- **Uteslutna**: Google Custom Search JSON API (stängd för nya kunder), Bing/
  Grounding with Bing Search via Azure (dyrast, mest komplext).

### GO/NO-GO för BRF-004C-B

**Villkorad GO, snävt scope.** Ett minimalt, hybrid-utlöst `SearchProvider`
(Brave) skulle med hög sannolikhet ge en verklig men BEGRÄNSAD förbättring —
denna pilot pekar mot ~5–6/10 istället för 4/10, inte 7–9/10. Kostnaden är
försumbar och säkerhetsmodellen kräver ingen ändring, så risken av att bygga är
låg. Men: förvänta er INTE att en `SearchProvider` löser problemet med
HSB/Riksbyggen-inloggningsskyddade dokument — det kräver ett separat beslut
(t.ex. formellt samarbete/dataavtal med förvaltarna, eller accepterad manuell
komplettering för de föreningarna) som ligger utanför en sökmotörsintegration.
Om målet är specifikt 7/10+ på DENNA pilotgrupp är svaret **NEJ, sök löser inte
det** — de fyra kvarvarande fallen är en autentiseringsfråga, inte en
sökbarhetsfråga.

## SPRINT BRF-004B — Förbättrad discovery och identitetsverifiering

**Status: Klar (2026-08-10).**

### Bakgrund

BRF-004 godkändes som pilot men gav bara 3/10 BRF:er med en korrekt identifierad
årsredovisning och 0/59 kandidater med organisationsnummer verifierat — för lågt för
att skala till alla 199 BRF:er. Målet med BRF-004B: höja träffsäkerheten UTAN att sänka
precisionen, med explicit instruktion att rapportera ärligt om målet (helst 7/10) inte
säkert kunde nås.

### Read-only-utredning (Block A, gjordes FÖRE all implementation)

- **HSB**: undersökte fyra pilot-BRF:ers hsb.se-närvaro. Server-renderat (ingen
  JS-SPA), men inget organisationsnummer publicerat och inga dokumentlänkar hittade på
  de undersökta sidorna — innehållet redigeras per förening via en
  inloggningsskyddad CMS, så täckning kan aldrig antas generellt.
- **Riksbyggen**: undersökte tre pilot-BRF:ers föreningssajter. En länkade
  uttryckligen till `mitt.riksbyggen.se` (central, inloggningsskyddad medlemsportal).
  En hade en dedikerad "Stadgar/årsredovisning"-sida men UTAN faktiska dokumentlänkar.
  En var en **parkerad/nedlagd domän**.
- **Beslut**: `HsbProvider`/`RiksbyggenProvider` förblir medvetna stubbar — ingen
  stabil, publik, autentiseringsfri metod hittades för någotdera. Namngissning
  uteslöts uttryckligen (Riksbyggens namnfälla, se BRF-004).
- **SearchProvider**: jämförde Google Programmable Search (nyckel + begränsad gratis
  kvot), Brave Search API (nyckel + begränsad gratis kvot), tredjeparts-SERP-proxies
  (betalt, ingen meningsfull gratisnivå) och Common Crawl (gratis/nyckelfritt, men
  kräver egen indexering och ger inaktuell/opålitlig täckning för dagsfärska PDF:er).
  **STOPP enligt sprintuppdrag** — ingen implementerad, inväntar ett uttryckligt beslut
  om budget/leverantör.

### Implementerat

- **Schema**: `IdentityEvidenceType`/`IdentityConfidence`-enums,
  `DocumentCandidateEvidence`-modell (strukturerad evidens, inte fri text som enda
  representation), `DocumentCandidate.identityConfidence`/`.pdfInspectedAt`. Migration
  `20260810171513_identity_evidence`.
- **Utökad mönsterigenkänning**: `containsAnnualReportKeyword()` känner nu igen
  "årsber"/"arsber", "årsberättelse", "årsred", "verksamhetsberättelse" (ASCII +
  svensk stavning) — inte bara "årsredovisning". `FOLLOW_KEYWORDS` utökad med fler
  verkliga nav-etiketter.
- **`org-number-match.ts`**: hittar Luhn-godkända organisationsnummer i fri text
  (återanvänder `luhnCheck` från BRF-002:s `brf-import/parsers.ts`).
- **`PdfIdentityInspector`**: hämtar en kandidat-PDF säkert (SafeHttpClient),
  extraherar text från de FÖRSTA 3 sidorna, letar efter org.nr/BRF-namn/typ/år.
  Skapar ALDRIG ett Document, sparar ALDRIG filen. Körs automatiskt (max 20/körning)
  för kandidater med redan igenkänd dokumenttyp.
- **`identity.ts`**: `computeIdentityConfidence()` — deterministiska regler (ingen
  AI/LLM), en `ORGANISATION_NUMBER_CONFLICT` ger alltid `CONFLICT` oavsett övriga
  positiva signaler.
- **Frontend**: ny sorterbar "Identitet"-kolumn med expanderbar evidenslista i
  `/documents/candidates`. CONFLICT-kandidater kräver en extra bekräftelse ("Godkänn
  ändå"/"Avbryt") innan import — UI-spärr, inte en hård backend-spärr (mänskligt
  godkännande är fortfarande den slutgiltiga instansen, enligt sprintuppdraget).
- **Tester**: 50 nya backend-tester (org-number-match, identity-scoring,
  pdf-identity-inspector mot lokal testserver + riktiga PDF-fixturer, utökade
  candidate-scoring-mönstertester, integrationstester för VERY_HIGH/CONFLICT/
  evidens-refresh mot dev-DB) — totalt 193 unit/integrationstester + 13 e2e, alla
  gröna.

### Buggar hittade och fixade under sprinten

- **Årtalsregex-bugg**: `/20\d{2}/` matchade var som helst i en sträng, vilket
  tolkade datumintervall-filnamn som `Arsredovisning-220101-221231.pdf` (2022-01-01–
  2022-12-31) som årtalet **2010** (en substräng mitt i "220101"). Fixat med
  `(?<!\d)(20\d{2})(?!\d)` — kräver att årtalet inte är omgivet av fler siffror.
- **Prisma `undefined` vs `null` i `update()`**: `undefined` tolkas som "rör inte
  fältet". `upsertCandidate()` kunde därför aldrig RÄTTA ett tidigare felaktigt gissat
  årtal/dokumenttyp så fort den nya (korrekta) inputen blev `undefined` istället för
  ett värde — fixat med `?? null` på alla discovery-ägda fält.
- **`notes`-fältet skrevs tyst över**: samma fält används både av providerns
  poängmotivering och av mänsklig avvisningsmotivering. En riktig providers `notes` är
  i praktiken ALDRIG `undefined`, så en människas avvisningsanledning skrevs över vid
  nästa discovery-körning i produktion (dolt av en tillfällighet i det ursprungliga
  BRF-004-testet). Fixat: `notes` uppdateras inte alls så fort en kandidat lämnat
  `PENDING`.
- **`MAX_LINKS_CONSIDERED_PER_PAGE` för lågt** (kvarstod delvis från BRF-004, mättes
  om under denna pilot): en länkrik startsida kunde fortfarande klippa av före en
  relevant länk på vissa sajter — bekräftat löst med gränsen på 300.
- **Postgres enum-sorteringsordning**: `identity_confidence` sorterar enligt
  DEKLARATIONSORDNINGEN i schemat (VERY_HIGH...CONFLICT), så `ASC` ger "bäst först" —
  motsatsen mot en vanlig sifferkolumn som `relevanceScore` där `DESC` är "bäst
  först". Frontend hade fel standardriktning, upptäckt och fixat under
  browserverifieringen.

### Pilotresultat — samma 10 BRF:er som BRF-004 (jämförbart före/efter)

| Mått | BRF-004 | BRF-004B |
|---|---|---|
| BRF testade | 10 | 10 |
| BRF med minst en kandidat | 4 | 4 |
| BRF med korrekt identifierad årsredovisning (HIGH/VERY_HIGH) | 3 | **4** |
| BRF med årsredovisning 2025 (hög säkerhet) | 1 | **2** |
| Kandidater totalt | 59 | 74 |
| Kandidater med org.nr verifierat i dokumentet | 0 | **12** (3 BRF:er) |
| Identity VERY_HIGH | — | 12 |
| Identity HIGH | — | 28 |
| Identity MEDIUM | — | 2 |
| Identity LOW | — | 32 |
| Identitetskonflikter (CONFLICT) | — | 0 |

**Mål (helst 7/10 BRF:er med korrekt identifierad årsredovisning) nåddes INTE.**
Resultatet är ärligt **4/10**, enligt sprintuppdragets uttryckliga instruktion att
rapportera det verkliga talet istället för att tvinga fram målet. Skälet är
strukturellt, inte en brist i mönstermatchningen: de 6 BRF:er utan kandidater saknar
publikt tillgängliga dokument på de webbplatser `BrfWebsiteProvider` kan crawla
(HSB/Riksbyggens centraliserade, inloggningsskyddade medlemsportaler, en saknad
webbplats, en nedlagd domän) — ingen förbättring av matchningslogiken kan lösa detta;
det kräver `HsbProvider`/`RiksbyggenProvider` eller `SearchProvider`, båda uttryckligt
stoppade i denna sprint. **0 identitetskonflikter** över alla 74 kandidater stärker
förtroendet för att precisionen hölls uppe samtidigt som täckningen förbättrades.

### Manuell slutverifiering i browser

Kört discovery mot flera pilot-BRF:er → "Identitet"-kolumnen visar korrekt
badge (Låg/Medel/Hög) → klick expanderar evidenslistan inline (✓ Officiell BRF-domän,
✓ Dokumenttyp Årsredovisning matchar, ✓ Årtal 2024 identifierat) → sortering på
Identitet fungerar (efter att standardriktningen fixats) → hover/kondenserad tabell
oförändrat → "Godkänn och importera"/"Avvisa" fungerar fortfarande för PENDING/FAILED
→ verifierat med verklig data att PDF-identitetskontrollen ALDRIG skapar ett Document
eller lagrar en fil (0 Document-rader för 9 av 10 pilot-BRF:er trots omfattande
PDF-inspektion; den enda befintliga raden är den EN kandidat som projektägaren
manuellt godkände tidigare i arbetet, korrekt bevarad genom alla efterföljande
discovery-körningar). Stadsnätsportalen opåverkad genom hela sprinten.

### Kvarstående luckor / rekommendation innan skalning till alla 199

1. **HSB/Riksbyggen kräver ett produktbeslut**, inte mer kodarbete: antingen en
   inloggningsbaserad integration (kräver användarens/föreningens autentisering — en
   helt annan typ av lösning) eller acceptera att dessa föreningar behöver manuell
   dokumentuppladdning via BRF-003:s befintliga flöde.
2. **SearchProvider väntar på ett kostnads-/leverantörsbeslut** — se jämförelsen ovan.
   Utan den täcks sannolikt ytterligare ett antal av de återstående 195 BRF:erna inte
   alls av automatisk discovery.
3. Given att endast 4/10 BRF:er (de med egen, innehållsrik webbplats) gav resultat:
   **innan skalning till alla 199 bör en snabb, manuell inventering göras** av hur
   många av de 199 som har en egen webbplats registrerad (skiljt från HSB/Riksbyggen-
   centraliserade sidor) — det ger en mer realistisk förväntad täckningsgrad än att
   anta att BRF-004B:s siffror generaliserar rakt av.
4. PDF-identitetskontrollen laddar ner filen en extra gång jämfört med
   godkänn-och-importera-flödet (ingen cache) — inte ett problem i pilotskala, värt
   att optimera vid större volym.
5. Överväg en liten Range-request-baserad delvis hämtning för PDF-identitetskontrollen
   om stora filer (piloten stötte på en 14 MB/36-sidig verklig årsredovisning) blir
   vanliga — idag hämtas hela filen även om bara de tre första sidornas text används.

## SPRINT BRF-004 — Automatisk dokumentupptäckt (pilot)

**Status: Klar (2026-08-10).**

### Implementerat

- **Schema**: `DocumentCandidate` (staging-modell, aldrig ett `Document` förrän godkänd),
  `DiscoveryRun` (körningshistorik), enums `DocumentCandidateStatus`/`DiscoveryMethod`/
  `DiscoveryRunStatus`. Migration `20260810071720_document_discovery` (handredigerad för att
  inte droppa tidigare sprintars sökindex).
- **SSRF-säker hämtning**: `document-discovery/safe-fetch/` — `SafeHttpClient` med
  DNS-pinning, per-hopp-omvalidering av omdirigeringar, IP-range-blockering (privata/
  loopback/link-local/reserverade intervall, IPv4 och IPv6), schemakontroll, storleks-/
  tids-/omdirigeringsgränser. Se ARCHITECTURE.md för fullständig hotmodell.
- **Deterministisk poängsättning**: `providers/candidate-scoring.ts` — additiva regelbaserade
  signaler (org.nr, BRF-namn, egen domän, dokumenttyp, prioriterat årtal), ingen AI/LLM.
  Fuzzy namnlikhet ger aldrig ensam poäng.
- **`BrfWebsiteProvider`**: enda fungerande discovery-providern denna pilot — besöker
  `Brf.website`, följer ett begränsat antal nyckelordsmatchande interna sidor, samlar
  PDF-länkar. `HsbProvider`/`RiksbyggenProvider`/`SearchProvider` är medvetna stubbar (se
  "Öppna frågor" nedan).
- **`DocumentDiscoveryService`**: idempotent upsert per `(brfId, url)` som aldrig rör en
  redan mänskligt granskad kandidats status; `approveAndImport()` återanvänder en ny delad
  metod `DocumentsService.createDocumentFromBuffer()` (extraherad ur BRF-003:s
  `uploadDocument()` denna sprint) — duplicerar inte dokumentpipelinen.
- **Endpoints**: `/brfs/:brfId/document-discovery/runs` (trigga/senaste), `/brfs/:brfId/
  document-discovery/candidates`, `/document-candidates` (centralt, filter+sortering+
  paginering), `/document-candidates/:id/approve`, `/document-candidates/:id/reject`.
- **Frontend**: BRF-sidans "Sök dokument"-knapp med tillstånd, ny central
  `/documents/candidates`-granskningskö (kondenserad, sorterbar, samma mönster som
  `/documents`), Avvisa via inline-formulär i tabellraden (inte `window.prompt()`).
- **Tester**: 76 nya backend-tester (ip-guard/url-guard: 48, candidate-scoring: 8,
  safe-http-client mot lokal testserver: 12, document-discovery-integration mot dev-DB: 8) —
  totalt 143 unit/integrationstester + 13 e2e-tester, alla gröna. `npm test` kör nu med
  `--runInBand` (se "Viktiga tekniska beslut" nedan).

### Pilotresultat (10 riktiga BRF:er, 2026-08-10)

10 av 10 körningar slutfördes utan fel. 4 av 10 gav minst en kandidat. **Ingen kandidat
importerades automatiskt** — en kandidat (Linnégatan, Årsredovisning 2020) godkändes manuellt
av projektägaren under verifieringen, och en avvisades manuellt som en del av
browserverifieringen; övriga 57 kvarstår som `PENDING` i granskningskön.

| BRF | Kommun/Förvaltare | Webbplats | Kandidater | Bästa fynd | Problem/kommentar |
|---|---|---|---|---|---|
| HSB Brf Slottsskogen | Göteborg / HSB | hsb.se-underdomän | 0 | — | Nåbar, men inga PDF-länkar hittades inom sökomfånget — HSB:s centrala plattform verkar inte länka dokumentarkivet direkt från föreningssidan. |
| HSB Brf Kallkällan | Göteborg / HSB | Egen domän | 18 | Årsredovisning 2024–2025, 45p, **ANNUAL_REPORT, 2025** | Fullständig historik 2013–2025 + 3 stadgeversioner. Enda BRF med säkert identifierad 2025-årsredovisning. |
| Brf Linnégatan 41–45 | Göteborg / Primär Fastighetsförvaltning | Egen domän | 14 | Årsredovisning 2023-12-31, 70p | 6 årsredovisningar (2019–2024, ingen 2025 ännu), stadgar 2023, mötesprotokoll. **1 kandidat godkänd och importerad av användaren** — text sökbar, PDF visningsbar (bekräftat). |
| Riksbyggens Brf Göteborgshus nr 37 | Göteborg / Riksbyggen | 37an.net | 0 | — | Nåbar, men ingen PDF-länk alls på startsidan. |
| Riksbyggen Brf Sagogången | Göteborg / Riksbyggen | Egen domän | 0 | — | Samma mönster som ovan. |
| Brf Antennen | Göteborg / SBC | **Ingen webbplats** | 0 | — | Avsiktligt negativt testfall — korrekt beteende (0 kandidater, ingen krasch). |
| Brf Masthugget | Göteborg / ingen | Egen domän | 22 | Flera årsredovisningar, 55p | **Hittade en verklig bugg** (länkgräns för lågt satt, se nedan) — 0 kandidater innan fix, 22 efter. Komplett arkiv 2006–2024 + stadgar 2023 + ett 2025-utkast som fick fel dokumenttyp pga filnamnsmönstret "arsber" (känd begränsning). |
| HSB Brf Korndahl | Mölndal / HSB | Egen domän | 5 | Stadgar (nya), 23p | Ingen årsredovisning hittad alls — bara stadgar + 4 lågrelevanta medlemsblanketter. |
| Riksbyggens Brf Mölndalshus nr 2 | Mölndal / Riksbyggen | Egen domän | 0 | — | Samma Riksbyggen-mönster som ovan. |
| HSB Brf Storängen | Partille / HSB | storangen.nu | 0 | — | **Webbplatsen är inte nåbar** (DNS-uppslagning misslyckades) — den registrerade domänen verkar vara nedlagd/utgången. Ett datakvalitetsfynd om grundregistret, inte en discovery-bugg. |

**Sammanfattning**: 10/10 testade utan fel · 4/10 med kandidater · 3/10 med minst en korrekt
identifierad årsredovisning · 1/10 med en säkert identifierad 2025-årsredovisning · 6/10 utan
resultat (4 pga att dokument inte är direktlänkade inom sökomfånget, 1 avsiktligt utan
webbplats, 1 med trasig domän) · 59 kandidater totalt. **Ingen av de 59 kandidaterna hade
organisationsnummer bekräftat på källsidan** — identitetsförtroendet vilar i praktiken på
domän-tillit (`Brf.website`) + BRF-namn i länktext, aldrig på fuzzy-matchning ensamt. Detta
är en viktig, ärlig avgränsning att ha i åtanke innan skalning.

### Bugg hittad och fixad UNDER pilotkörningen

`MAX_LINKS_CONSIDERED_PER_PAGE` i `BrfWebsiteProvider` var satt till 60 — en ren
minnesbearbetningsgräns (ingen extra nätverkstrafik). Brf Masthuggets startsida har 103
länkar i DOM-ordning, med den enda PDF-länken (ett nyhetsbrev) som nummer 85 — den klipptes
alltså av. Höjt till 300, testat om, gick från 0 till 22 kandidater. En tidigare fixad bugg
(under själva utvecklingen, inte piloten): interna länkar jämfördes mot värdnamnet FÖRE en
eventuell www→icke-www-omdirigering, vilket gjorde att INGEN länk kändes igen som "intern"
på webbplatser som redirectar — löst genom att låsa `siteHostname` till värdnamnet efter
startsidans redirect.

### Manuell slutverifiering i browser

Öppnade en pilot-BRF → klickade "Sök dokument" → tillståndet gick Söker… → "N kandidater
hittades" → central `/documents/candidates`-sida visade alla 10 BRF:ers resultat i en
kondenserad, sorterbar tabell (verifierat: sortering på Bedömning fungerar, hover fungerar) →
"Förhandsgranska" öppnade käll-PDF:en, "Öppna källa" öppnade sidan där den hittades →
avvisade en kandidat via det inbyggda inline-formuläret (fritextfält, ingen `window.prompt()`)
→ status uppdaterades direkt till "Avvisad" → en kandidat godkändes (av projektägaren under
verifieringen) → dokumentet gick genom BRF-003:s pipeline: visningsbar PDF, sökbar text
(`GET /documents/search-text?q=styrelsen` gav träff med korrekt sida/utdrag) → källans URL
bevarad i `Source.url` för full spårbarhet. Stadsnätsportalen opåverkad genom hela sprinten.

### Viktiga tekniska beslut / problem lösta under sprinten

- `window.prompt()` för avvisningsanledning blockerade hela renderaren under automatiserad
  browserverifiering (native dialoger kan inte stängas programmatiskt via CDP) — bytt till
  ett inbyggt inline-formulär i tabellraden innan pilotkörningen, både för robusthet och UX.
- `allowLoopbackForTests`-flaggan i `SafeHttpClient` designades om från en bred "stäng av
  hela SSRF-skyddet"-bypass till ett snävt undantag som ENDAST tillåter loopback-kategorin
  (andra förbjudna kategorier, t.ex. privata intervall, förblir blockerade) — nödvändigt för
  att kunna skriva ett meningsfullt automatiserat test för "omdirigering till en privat
  adress blockeras" mot en lokal testserver.
- Två testfiler som båda skapar/tar bort en temporär BRF i den delade dev-databasen
  (`documents.integration.spec.ts` sedan tidigare, nytt `document-discovery.integration.
  spec.ts`) kunde race:a mot ett tredje, orelaterat test som räknar hela `brf`-tabellen
  (`import-excel.idempotency.spec.ts`) när Jest körde testfiler parallellt. Löst genom att
  köra `npm test` med `--runInBand` (försumbar tidsökning, ~1 sekund på denna svit).
- En genererad testPDF (`createTestPdfBuffer()`, pdf-lib) visade sig vara fullt deterministisk
  mellan separata anrop i denna pdf-lib-version (till skillnad från tidigare antagande i
  BRF-003 om icke-determinism vid flera `.save()`-anrop på SAMMA dokumentobjekt) — ett test
  som behövde två olika filer använde därför `createTextlessPdfBuffer()` som den andra,
  innehållsmässigt skilda, filen.

### Öppna frågor / rekommenderat nästa steg

1. **HSB/Riksbyggen-providers är medvetna stubbar.** Att bygga dem korrekt kräver antingen en
   pålitlig katalog/sökfunktion mot hsb.se respektive riksbyggen.se, eller en bekräftad
   URL-mall — namnbaserad gissning är explicit uteslutet (Riksbyggens namnfälla: "... nr 37"
   vs "... nr 38" är olika föreningar). Beslut behövs om hur detta ska lösas innan dessa
   6 av 10 piloterade BRF:er (samtliga Riksbyggen-fall + HSB:s centrala plattform) kan täckas.
2. **`SearchProvider` är en medveten STOPP-punkt** enligt sprintuppdraget — kräver antingen en
   betald sök-API (kostnadsbeslut) eller en instabil scraping-lösning mot en sökmotor
   (uttryckligen avrådd). Rekommenderar att invänta ett uttryckligt beslut om budget/leverantör
   innan detta byggs.
3. Filnamnsmönstret "arsber" (förkortning av "årsredovisning"/"årsberättelse") missas av
   dagens dokumenttyp-regex — enkel att lägga till, men lämnat orört under piloten.
4. Endast 4 av 10 BRF:er gav resultat med denna providermängd — innan skalning till fler av
   de 199 BRF:erna bör punkt 1–2 vara lösta, annars blir träffsäkerheten låg för Riksbyggen-
   och HSB-föreningar specifikt (som utgör en stor andel av registret, se BRF-002).
5. Ingen kandidat hade organisationsnummer bekräftat på källsidan i piloten — värt att
   fundera på om ytterligare identitetssignaler (t.ex. jämförelse mot `Brf.apartmentCount`
   eller adress om det någonsin nämns i dokumenttexten efter import) skulle stärka
   förtroendet, utan att det blir en ny form av gissning.
6. CRUD för `Agreement`/`AgreementService` med audit-logg (bordlagt sedan BRF-002/003).
7. Autentisering bör beslutas innan fler användare/skarp data introduceras.

## SPRINT BRF-003 — Dokumentarkiv och årsredovisningar

**Status: Klar (2026-08-10).**

### Implementerat

- **Schema**: `Document.sourceId` (→ `Source`, egen namngiven relation `DocumentProvenance`
  skild från befintliga `Source.documentId`), `Document.pageCount`, `DocumentStatus` utökad
  med `OCR_REQUIRED`/`EXTRACTION_FAILED`. Migration `20260809114543_document_archive`
  (handredigerad för att inte råka droppa BRF-001/002:s sökindex igen).
- **StorageProvider**: `backend/src/storage/` — interface + `LocalFilesystemStorageProvider`,
  filer under `backend/storage/brfs/<brfId>/documents/<documentId>/original.pdf` (gitignorad).
  Säkra, self-genererade storage keys; `originalFilename` används aldrig i fysisk sökväg.
- **Uppladdning**: `POST /brfs/:brfId/documents` — MIME + magic-bytes-validering, 50 MB-gräns,
  SHA-256, dubblettskydd per BRF (409, blockerande) + tvärs-BRF-flaggning (icke-blockerande).
- **Textextraktion**: `pdfjs-dist` 6.x (vald efter jämförelse med `pdf-parse` — mer aktivt
  underhållet), sida-för-sida, idempotent (upsert per sida), `OCR_REQUIRED` för textlösa PDF:er
  (ingen falsk tom "lyckad" extraktion), `EXTRACTION_FAILED` vid fel.
- **PDF-streaming**: `GET /documents/:id/file` (`StreamableFile`, inga absoluta sökvägar
  exponerade).
- **Fulltextsökning**: `GET /documents/search-text` — `ts_headline`/`plainto_tsquery` mot
  redan befintlig `search_vector`, säkra highlight-markörer (inga HTML-taggar från
  dokumentinnehåll).
- **Metadata-CRUD**: `GET/PATCH /documents/:id`, `GET /documents` (centralt register, filter +
  sortering + paginering), `POST /documents/:id/reextract`.
- **Frontend**: BRF-detaljsidans Dokument-sektion (riktig lista, uppladdningsdialog),
  ny central `/documents`-sida (innehållssökning + register), `/documents/[id]`-detaljsida.
  Meny-länken "Dokument" är nu aktiv (tidigare "Dokumentarkiv"/"snart").
- **Tester**: 27 nya backend-tester (13 storage/pdf-unit, 6 integration mot dev-DB, 13 e2e via
  supertest) — totalt 80 gröna backend-tester i projektet.

### Viktiga tekniska beslut / problem lösta under sprinten

- `pdfjs-dist` v6 är rent ESM — laddas via dynamisk `import()` från CJS-backend. Standard
  font-URL:en måste ha forward slashes (pdfjs validerar den som en "URL"), inte
  `path.sep`-baserad — orsakade ett Windows-specifikt testfel som fixades.
- `eslint --fix` tar upprepade gånger bort nödvändiga `as unknown as X`-typcasts kring
  `import()`-uttryck (`no-unnecessary-type-assertion`) — löst genom att gå via en
  mellanliggande `unknown`-typad variabel istället för en enstegs-cast.
- `LocalFilesystemStorageProvider` hade en Nest DI-bugg (optional `string`-konstruktorparameter
  utan `@Optional()`) som gjorde att hela appen kraschade vid `Test.createTestingModule` /
  riktig DI-bootstrap — upptäcktes av det nya e2e-testet, fixad.
- Ett tomt `PrismaClientKnownRequestError`-fel i e2e-testet berodde på saknad
  `import 'dotenv/config'` i testfilen (DATABASE_URL var odefinierad → ECONNREFUSED mot fel
  port).
- `Document.sourceId` namngavs som en egen relation (`DocumentProvenance`) skild från den
  befintliga `Source.documentId`-relationen (`SourceOriginDocument`) eftersom de beskriver
  motsatta saker: varifrån dokumentFILEN kom, kontra vilket dokument en Source citerar.

### Manuell slutverifiering i browser (grönt, se sektion 21 i sprintspecen)

Öppnade en riktig BRF → laddade upp en genererad testPDF → dokumentet visades direkt i
BRF-listan med status "Text extraherad" → "Visa PDF" öppnade filen korrekt i Chromes
inbyggda PDF-visare (3 sidor, rätt innehåll) → central Dokument-sida visade dokumentet →
sökning på "Tele2" gav träff med korrekt BRF/dokument/sida och markerad textträff → klick på
träffen öppnade dokumentdetaljsidan med sidkontext → "Kör om textextraktion" fungerade
idempotent → en andra uppladdning av samma fil till samma BRF blockerades tydligt i UI:t
("Ett identiskt dokument finns redan för denna BRF."). Stadsnätsportalen (containern
`prisportal-stadsnat-db-1`, portarna 3000/4000) verifierad opåverkad genom hela sprinten.
Test-dokumentet och dess källrad städades bort ur dev-databasen efter verifieringen; de 199
riktiga BRF:erna är orörda.

### Kvarstående frågor / rekommenderat nästa steg

1. OCR-pipeline för skannade dokument (status `OCR_REQUIRED` är redan förberedd).
2. Bakgrundsjobb/kö för textextraktion om dokumentvolymen/storleken växer.
3. CRUD för `Agreement`/`AgreementService` med audit-logg (nästa naturliga BRF-sprint).
4. Autentisering bör beslutas innan fler användare/skarp data introduceras.

## SPRINT BRF-002 — BRF-register + Excel-import

**Status: Klar (2026-08-09).**

### Implementerat

- **Schema**: `Brf.registeredAt` tillagd; `addressCareOf/addressStreet/postalCode/postalCity`
  omdöpta till `correspondenceCareOf/correspondenceStreet/correspondencePostalCode/
  correspondencePostalCity` (namn + kommentar i schema.prisma klargör att detta är
  korrespondensadress, inte fastighetsadress); `Brf.sourceReferenceId` tillagd för
  källspårning. Migration `20260808204042_brf_register_adjustments` — handredigerad för att
  undvika att Prismas diff av misstag skulle droppa `pg_trgm`/GIN-sökindex från BRF-001.
- **Importverktyg** (`backend/src/brf-import/`): rena testade parserfunktioner
  (org.nr-normalisering + Luhn, webbplats, byggår/renoveringsår, ManagingAgent-normalisering
  från co-address), en orkestrerande service med dry-run/apply, samt en CLI
  (`npm run import:brf:dry-run` / `import:brf:apply`). Idempotent: dedup på
  `organisationNumber`, ingen fuzzy-namnmatchning.
- **Provenance**: en `Source` (EXCEL_IMPORT) per importkörning + en `SourceReference` per
  skapad BRF, kopplad via `Brf.sourceReferenceId`.
- **Importrapport**: JSON-loggfil per körning (`backend/import-logs/`, gitignorad) +
  konsolsammanfattning med totals och per-rad-flaggor (NORMALIZED/REVIEW/OUTLIER m.m.).
- **Backend-API**: `GET /brfs` (sök namn/org.nr, filter kommun/förvaltare, paginering),
  `GET /brfs/:id`, `GET /brfs/municipalities`, `GET /managing-agents`.
- **Frontend**: sidomeny (matchar dashboard-designreferensen, övriga menyval markerade
  "snart"), BRF-registervy (`/`) med sök/filter/paginering, BRF-detaljsida (`/brf/[id]`) med
  sektionerna Grunduppgifter/Kontakt (korrespondensadress tydligt markerad)/Förvaltning/
  TV & bredband (tomt läge)/Dokument (tomt läge).
- **Tester**: 38 Jest-tester (parsers, ManagingAgent-normalisering, idempotens- och
  no-Supplier-integrationstester mot dev-DB).

### Importresultat (skarp körning mot brf-portalen-db)

- 199/199 rader → CREATED, 0 fel, 0 dubbletter (org.nr 100% unikt).
- Kommunfördelning: Göteborg 161, Mölndal 27, Partille 11 (matchar källan exakt).
- 8 ManagingAgent-rader: HSB (98), Riksbyggen (45), SBC (1), samt 5 normaliserade
  Övriga-bolag (PRIMÄR Fastighetsförvaltning AB [6, dedupad från 3 stavningsvarianter],
  JM AB [2], Peab Sverige AB [2], Fastum UBC Förvaltning AB [1], NordicLife Förvaltning [1]).
  43 BRF:er (TYP=Övriga) saknar fortfarande kopplad förvaltare — se review-listan nedan.
- 16 rader flaggade för granskning (REVIEW/OUTLIER), bl.a. lägenhetsantal-outliern (1190),
  ett flerårigt byggår ("1923, 1986" → 1968→1923 REVIEW), två "Löpande"-renoveringar och
  en "2003/2015"-renovering, samt ~11 TYP=Övriga-rader med personnamn/oklar co-address
  (t.ex. "ISS Facility Services" — en känd förvaltare som ändå hamnade i REVIEW eftersom
  den saknar juridisk bolagsform i namnet; medveten avvägning, se ARCHITECTURE.md).
- Idempotens verifierad både manuellt (CLI kördes två gånger, andra gången 0 CREATED/199
  MATCHED_EXISTING) och automatiserat (Jest-integrationstest).
- 0 `Supplier`/`Agreement`/`AgreementService`-rader skapade — bekräftat både manuellt och
  med automatiskt test.

### Kvarstående frågor / rekommenderat nästa steg

1. Manuell granskning av de 16 flaggade raderna (särskilt de ~11 TYP=Övriga-fallen utan
   kopplad förvaltare) för att avgöra rätt ManagingAgent respektive korrekt byggår/
   renoveringsår, om det bedöms värt insatsen innan fler sprintar bygger vidare på datan.
2. `StorageProvider` + dokumentuppladdning (BRF-003?) för att aktivera Dokument-sektionen.
3. Riktig TV/bredbandsdata kräver antingen manuell inmatning eller en framtida,
   uttryckligen godkänd crawler/AI-extraktionssprint — inget i Excel-filen dög som källa.
4. Autentisering bör beslutas innan fler användare/skarp redigering introduceras.
5. Överväg en enkel "review-kö"-vy i frontend för de 16 flaggade raderna istället för att
   bara läsa JSON-loggen, om detta blir ett återkommande behov.

## SPRINT BRF-001 — Grundarkitektur

**Status: Klar (2026-08-08).**

### Implementerat

- Projektstruktur under `C:\Projekt\BRF-Portalen` (frontend/backend/docs/scripts), helt separat
  från `C:\Projekt\Stadsnatsportalen`. Ingen Git-operation utförd (inget repo initierat).
- **Frontend**: Next.js 16 (App Router, TypeScript, Tailwind), port **3100**. Minimal
  placeholder-sida med live health-check mot backend.
- **Backend**: NestJS 11, port **4100**, CORS öppet mot `http://localhost:3100`.
  `PrismaModule` (global) + `/health`-endpoint som verifierar faktisk databaskoppling
  (`SELECT 1` via Prisma).
- **Databas**: fristående Postgres 16-container `brf-portalen-db`, host-port **5434**,
  Docker-volym `brf_portalen_pgdata`, Compose-projekt `brf-portalen`. Verifierat att detta inte
  krockar med `prisportal-stadsnat-db-1` (port 5433).
- **Prisma-schema**: samtliga 17 tabeller enligt den godkända datamodellen (se
  `ARCHITECTURE.md`) — `Brf`, `ManagingAgent`, `Supplier`, `SupplierAlias`, `Agreement`,
  `AgreementFieldEvidence`, `AgreementService`, `AgreementServiceFieldEvidence`, `PriceRecord`,
  `PriceCalculationBasis`, `Document`, `DocumentText`, `ExtractedFinding`, `Source`,
  `SourceReference`, `User`, plus 13 enums.
- **Migration** applicerad mot `brf-portalen-db`: alla tabeller/index/FK:er samt handskrivna
  tillägg — XOR-`CHECK` på `price_record`, `pg_trgm`-extension + trigram-index på
  `supplier.name`/`supplier_alias.alias`, genererad `tsvector`-kolumn (`search_vector`,
  svensk konfiguration) + GIN-index på `document_text`.
- **Utvecklingsscript**: `scripts/start.ps1`, `stop.ps1`, `restart.ps1`, `status.ps1` — startar/
  stoppar/visar status för enbart BRF-Portalens egna processer/portar (3100/4100/5434), med
  säkerhetskontroll som verifierar processens kommandorad innan den stoppas.
- **Dokumentation**: `CLAUDE.md` (normaliserad formatering, innehåll oförändrat i sak),
  `docs/ARCHITECTURE.md`, `docs/PROJECT_STATUS.md` (detta dokument).

### Uttryckligen INTE byggt (enligt scope-beslut)

- Excel-import av grundregistret
- Skarp BRF-dataimport
- Crawler / extern datainsamling
- AI-extraktion
- Prospekteringspoäng
- Avtalsradar
- CRUD-endpoints/UI utöver placeholder-sidan och `/health`
- `StorageProvider`-implementation och dokumentuppladdning (endast schema finns)
- Autentisering/inloggning

### Viktiga tekniska beslut under sprinten

- Prisma 7 kräver en **driver adapter** (`@prisma/adapter-pg` + `pg`) i `PrismaService` —
  `datasource.url` i `schema.prisma` stöds inte längre. Se `ARCHITECTURE.md` för detaljer.
- Prisma Client-generatorn kör med `moduleFormat = "cjs"` för kompatibilitet med NestJS
  CLI:s CommonJS-baserade tsconfig (annars ESM-only `import.meta.url` som kraschar).
- `prisma migrate dev` hängde sig i denna icke-interaktiva miljö (troligen shadow-DB/prompt).
  Löst genom `migrate dev --create-only` + `migrate deploy`. En övergiven databasanslutning
  som blockerade en advisory lock terminerades manuellt (`pg_terminate_backend`) — ofarligt,
  databasen var tom utvecklingsdata.
- Prisma 7:s `prisma init` installerade oombedd AI-agent-skill-scaffolding
  (`.claude/skills`, `.windsurf`, `.agents`, `skills-lock.json`) i `backend/` — borttaget,
  hörde inte till projektet.

### Körande tjänster (vid sprintens slut)

Verifierade fungerande under sprinten, sedan medvetet stoppade (frontend/backend-processer)
utom databasen som lämnades igång:

| Tjänst | Port | Status vid rapport |
|---|---|---|
| `brf-portalen-db` (Docker) | 5434 | Igång |
| Backend (NestJS) | 4100 | Stoppad (starta med `scripts/start.ps1` eller `npm run start:dev`) |
| Frontend (Next.js) | 3100 | Stoppad (starta med `scripts/start.ps1` eller `npm run dev`) |

### Tester och verifiering

- `npx prisma validate` — OK
- `npx prisma format` — OK
- `npx prisma generate` — OK
- Migration applicerad mot verklig Postgres-instans, verifierad med `\dt`, `\d price_record`,
  `\d document_text`, `\dx`, `\di` — alla tabeller, CHECK-constraint, generated column,
  GIN-index och pg_trgm-extension bekräftat på plats.
- `npm run build` (backend, `nest build`/tsc) — OK, inga typfel.
- Backend startad från `dist/` och `GET /health` verifierad → `{"status":"ok","database":"connected"}`.
- Frontend startad (`next dev -p 3100`) och verifierad → HTTP 200, korrekt titel/innehåll på svenska.
- Portisolering verifierad read-only via processernas faktiska kommandorader: BRF-Portalens
  processer bor endast på 3100/4100/5434; Stadsnätsportalens processer på 3000/4000/5433 opåverkade.
- `npm run lint` (backend, ESLint) — OK efter fix av en `no-floating-promises`-varning i
  `main.ts` (`void bootstrap();`).
- `npm run lint` (frontend, ESLint) — OK, inga varningar.
- `npx tsc --noEmit` (frontend) — OK, inga typfel.
- `npm run build` (frontend, `next build`) — OK, statisk prerendering av `/` lyckades.
- `npm test` (backend, Jest) — 1 test suite, 1 test, allt grönt.
- e2e-tester: ej körda denna sprint (inga funktionella endpoints att testa utöver `/health`,
  som redan verifierats manuellt ovan).

### Kvarstående frågor / rekommenderat nästa steg

1. Bestäm autentiseringsstrategi innan CRUD-endpoints med riktig data byggs.
2. Nästa naturliga sprint: `StorageProvider` + dokumentuppladdning, eller grundläggande
   CRUD för `Brf`/`Agreement`/`AgreementService` med audit-loggning.
3. Excel-import kräver ett eget godkännande (uttryckligen exkluderat denna sprint).
4. Utvärdera `EXCLUDE`-constraint för `AgreementService`-overlap när verklig data finns
   (se CLAUDE.md §19).
