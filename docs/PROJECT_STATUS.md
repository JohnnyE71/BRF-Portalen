# BRF-Portalen — Projektstatus

> SSOT för sprintstatus. Uppdatera efter varje sprint. Se [`CLAUDE.md`](../CLAUDE.md) för styrande
> semantik/mandat och [`ARCHITECTURE.md`](ARCHITECTURE.md) för den tekniska referensen.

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
