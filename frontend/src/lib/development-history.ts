/**
 * Utvecklingshistorik — en kronologisk, redigerbar logg över BRF-Portalens
 * sprintar/större uppdrag. Ren dokumentation, INGEN domändata - lagras
 * medvetet som en typad TS-struktur istället för en ny Prisma-modell/
 * databastabell (se sprintuppdraget "Bygg sidan Utvecklingshistorik").
 *
 * Kartlagd genom en fullständig genomläsning av DOKUMENTATION.md/
 * docs/PROJECT_STATUS.md/docs/ARCHITECTURE.md/CLAUDE.md - inget innehåll
 * här är gissat. Där exakt datum/sprintbeteckning inte kunde fastställas
 * (se DOKUMENTATION.md:s eget avsnitt "Kända historiska luckor i denna
 * dokumentation") anges det explicit i `summary`.
 */

export type DevelopmentHistoryStatus = "COMPLETED" | "IN_PROGRESS" | "PLANNED";

export type DevelopmentHistoryCategory =
  | "GRUNDPLATTFORM"
  | "BOLAGSVERKET"
  | "BRF_DISCOVERY"
  | "SCB_STATISTIK"
  | "SCB_POPULATION"
  | "ARSREDOVISNING_OCR"
  | "STYRELSE_KONTAKT"
  | "ARBETSFLODE"
  | "DASHBOARD"
  | "WEBB_DOKUMENTDISCOVERY"
  | "TV_BREDBAND";

export const CATEGORY_LABELS: Record<DevelopmentHistoryCategory, string> = {
  GRUNDPLATTFORM: "Grundplattform & register",
  BOLAGSVERKET: "Bolagsverket-integration",
  BRF_DISCOVERY: "BRF-discovery & verifiering",
  SCB_STATISTIK: "SCB & statistik",
  SCB_POPULATION: "SCB & populationstäckning",
  ARSREDOVISNING_OCR: "Årsredovisningar & OCR",
  STYRELSE_KONTAKT: "Styrelse & kontaktuppgifter",
  ARBETSFLODE: "Arbetsflöde & automation",
  DASHBOARD: "Dashboard & analys",
  WEBB_DOKUMENTDISCOVERY: "Webb- & dokumentdiscovery",
  TV_BREDBAND: "TV & Bredband",
};

// Färgkodning per kategori (badge) - rena Tailwind-klasser, inget nytt UI-bibliotek.
export const CATEGORY_STYLES: Record<DevelopmentHistoryCategory, string> = {
  GRUNDPLATTFORM: "bg-slate-100 text-slate-700",
  BOLAGSVERKET: "bg-indigo-100 text-indigo-700",
  BRF_DISCOVERY: "bg-blue-100 text-blue-700",
  SCB_STATISTIK: "bg-cyan-100 text-cyan-700",
  SCB_POPULATION: "bg-teal-100 text-teal-700",
  ARSREDOVISNING_OCR: "bg-amber-100 text-amber-700",
  STYRELSE_KONTAKT: "bg-purple-100 text-purple-700",
  ARBETSFLODE: "bg-orange-100 text-orange-700",
  DASHBOARD: "bg-pink-100 text-pink-700",
  WEBB_DOKUMENTDISCOVERY: "bg-green-100 text-green-700",
  TV_BREDBAND: "bg-rose-100 text-rose-700",
};

export interface DevelopmentHistoryEntry {
  id: string;
  /** ISO-datum (YYYY-MM-DD) när det kunde fastställas säkert - annars en fri, ärlig textbeskrivning. */
  date: string;
  title: string;
  summary: string;
  /** Längre bakgrund/detalj - visas endast vid "Visa mer". Utelämnas om inget utöver summary tillför värde. */
  detail?: string;
  status: DevelopmentHistoryStatus;
  category: DevelopmentHistoryCategory;
  order: number;
}

export const DEVELOPMENT_HISTORY: DevelopmentHistoryEntry[] = [
  {
    id: "BRF-001",
    date: "2026-08-08",
    title: "Grundarkitektur",
    summary:
      "Etablerade grundstacken (Next.js/NestJS/PostgreSQL/Prisma) och hela det ursprungliga datamodellsschemat innan någon affärslogik fanns. Resultatet blev en fungerande, tom arkitektur redo för riktig data.",
    status: "COMPLETED",
    category: "GRUNDPLATTFORM",
    order: 1,
  },
  {
    id: "BRF-002",
    date: "2026-08-09",
    title: "BRF-register + Excel-import",
    summary:
      "Byggde en idempotent Excel-importpipeline och importerade de 199 verkliga BRF:erna (0 fel, 0 dubbletter, Luhn-validerat organisationsnummer). Gjorde registret sökbart via en ny BRF-lista och en första detaljsida.",
    status: "COMPLETED",
    category: "GRUNDPLATTFORM",
    order: 2,
  },
  {
    id: "BRF-003",
    date: "2026-08-10",
    title: "Dokumentarkiv och årsredovisningar",
    summary:
      "Aktiverade dokumentuppladdning, lagring, textextraktion och fulltextsökning. Byggde importflödet som samtliga senare discovery-sprintar sedan återanvänder oförändrat.",
    status: "COMPLETED",
    category: "GRUNDPLATTFORM",
    order: 3,
  },
  {
    id: "BRF-004",
    date: "2026-08-10",
    title: "Automatisk dokumentupptäckt (pilot)",
    summary:
      "Första automatiska sökningen efter dokument på kända BRF-webbplatser, via en SSRF-säker HTTP-klient. Ärligt rapporterat resultat: 3 av 10 BRF:er fick korrekt identifierad årsredovisning.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 4,
  },
  {
    id: "BRF-004B",
    date: "2026-08-10",
    title: "Förbättrad discovery och identitetsverifiering",
    summary:
      "Införde en deterministisk identitetsbedömning och PDF-identitetskontroll. Höjde träffsäkerheten till 4 av 10 - fortsatt strukturellt begränsat av inloggningsskyddade förvaltarportaler, inte mönstermatchningen.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 5,
  },
  {
    id: "BRF-004C-A",
    date: "2026-08-10",
    title: "Utvärdering av extern dokumentsökning",
    summary:
      "Ren utredning (ingen produktionskod) av betalda sökmotor-API:er för dokumentsökning. Slutsats: villkorad GO för en framtida SearchProvider, men huvudproblemet (inloggningsskyddade portaler) löser ingen sökmotor.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 6,
  },
  {
    id: "BRF-004D",
    date: "2026-08-11",
    title: "Bolagsverket Provider, förberedande integration",
    summary:
      "Byggde en komplett, säker Bolagsverket-integrationsarkitektur (autentisering, hastighetsbegränsning, defensiv datamappning) utan riktiga uppgifter - samt en read-only pilot mot 10 BRF:er.",
    status: "COMPLETED",
    category: "BOLAGSVERKET",
    order: 7,
  },
  {
    id: "BRF-005",
    date: "2026-08-11",
    title: "Dashboard & datatäckning",
    summary:
      "Registret flyttades till en egen sida och startsidan blev en ny, aggregerad dashboard med nyckeltal, datatäckning och en granskningslista.",
    status: "COMPLETED",
    category: "DASHBOARD",
    order: 8,
  },
  {
    id: "BRF-006",
    date: "2026-08-11",
    title: "TV, bredband & avtal",
    summary:
      "Aktiverade datamodellen för avtal/tjänster/leverantörer/prishistorik. Avtalsstatus och prisberäkning beräknas alltid vid läsning, aldrig lagrat redundant.",
    status: "COMPLETED",
    category: "TV_BREDBAND",
    order: 9,
  },
  {
    id: "BRF-004D-B",
    date: "omkring 2026-08-12 (rekonstruerat ur migration, se kända luckor)",
    title: "Bolagsverket, liveverifiering mot testmiljö",
    summary:
      "Verifierade Bolagsverket-klienten mot en riktig testmiljö och fixade en URL-hanteringsbugg. Saknar en egen prosarapport - rekonstruerad ur kodkommentarer.",
    status: "COMPLETED",
    category: "BOLAGSVERKET",
    order: 10,
  },
  {
    id: "Bolagsverket-masskontroll",
    date: "2026-08-14 (exakt sprintbeteckning ej verifierad, se kända luckor)",
    title: "Masskontroll — grundfunktion",
    summary:
      "Införde möjligheten att kontrollera samtliga 199 BRF:er mot Bolagsverket i en och samma körning.",
    status: "COMPLETED",
    category: "BOLAGSVERKET",
    order: 11,
  },
  {
    id: "BRF-005B",
    date: "2026-08-16 (rekonstruerad, se kända luckor)",
    title: "Bolagsverket masskontroll, fältnivåmedvetna utfall",
    summary:
      "Ersatte den grova avvikelseklassificeringen med en fältnivåmedveten modell som grund för en mer användbar granskningskö.",
    status: "COMPLETED",
    category: "BOLAGSVERKET",
    order: 12,
  },
  {
    id: "BRF-005C",
    date: "2026-08-17 (rekonstruerad, se kända luckor)",
    title: "Import, kontroll och apply som separata begrepp",
    summary:
      "Genomgripande omstrukturering: hämta (import), jämföra (kontroll) och skriva till BRF (apply) blev tre äkta separata begrepp. Masskontroll blev därefter helt nätverksfri.",
    status: "COMPLETED",
    category: "BOLAGSVERKET",
    order: 13,
  },
  {
    id: "BRF-005D",
    date: "2026-08-17 (rekonstruerad, se kända luckor)",
    title: "Fältspecifik granskningskö",
    summary:
      "Löste att namnskillnader (som gällde nästan alla 199 BRF:er) gjorde granskningskön meningslös - endast genuina adressavvikelser prioriteras numera.",
    status: "COMPLETED",
    category: "BOLAGSVERKET",
    order: 14,
  },
  {
    id: "BRF-005E",
    date: "2026-08-17 (rekonstruerad, se kända luckor)",
    title: "Adressavvikelseförklaring",
    summary:
      "Lade till en ren, härledd förklaring till varför en adress skiljer sig i granskningskön - beräknad vid läsning, aldrig lagrad.",
    status: "COMPLETED",
    category: "BOLAGSVERKET",
    order: 15,
  },
  {
    id: "BRF-015",
    date: "2026-08-17",
    title:
      "Externa källor: generisk extraktion, connectors, styrelse & kontakt",
    summary:
      "Generaliserade dokumentupptäckt till allmänna webbsidor. Introducerade connector-arkitekturen (allabrf.se, den enda aktiva connectorn) samt styrelse-/kontaktdatamodellerna.",
    status: "COMPLETED",
    category: "STYRELSE_KONTAKT",
    order: 16,
  },
  {
    id: "BRF-016",
    date: "2026-08-18",
    title: "Styrelseprecision & granskningsflöde",
    summary:
      "Fixade en namnsplittringsbugg, byggde en deterministisk konfliktmodell och ett fullständigt granskningsflöde. Benchmarkade och avvisade svenskbrf.se som connector (NO-GO).",
    status: "COMPLETED",
    category: "STYRELSE_KONTAKT",
    order: 17,
  },
  {
    id: "BRF-017",
    date: "2026-08-18",
    title: "Massdiscovery",
    summary:
      "Byggde en bakgrundsorkestrator för att köra dokument-/källdiscovery över flera BRF:er samtidigt - med förhandsgranskning, artighet mot källor och möjlighet att avbryta/återuppta.",
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 18,
  },
  {
    id: "ÄNDRING-2026-08-18",
    date: "2026-08-18",
    title: "Full massdiscovery-körning över samtliga 199 BRF",
    summary:
      "Första fullständiga produktionskörningen: 199/199 behandlade, 74 klara, 125 hoppade över (ingen webbplats). Identifierade granskningsgapet som ledde till nästa sprint.",
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 19,
  },
  {
    id: "BRF-018",
    date: "2026-08-19",
    title: "Central granskningskö för externa källkandidater",
    summary:
      "Byggde en sidoöverskridande granskningskö för externa källkandidater - löste gapet som massdiscovery-körningen avslöjade.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 20,
  },
  {
    id: "BRF-019A",
    date: "2026-08-19",
    title: "Discovery Source Benchmark för nya BRF:er och webbplatser",
    summary:
      "Ren utredning: utvärderade population- och webbplatsdiscoverykällor (SCB/Bolagsverket-bulkfil, svenskbrf.se, HSB, mäklarsajter, sökmotor-API:er). Gav grönt ljus för nästa sprint.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 21,
  },
  {
    id: "BRF-019B",
    date: "2026-08-19",
    title: "Population Discovery + BrfCandidate (Partille-pilot)",
    summary:
      "Byggde den första pipelinen för att upptäcka HELT NYA BRF:er via svenskbrf.se, matchat mot befintligt register via organisationsnummer. Pilot: 24 nya kandidater i Partille.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 22,
  },
  {
    id: "BRF-019C",
    date: "2026-08-19",
    title: "Skalningssäker Population Discovery",
    summary:
      "Gjorde pipelinen skalsäker för större kommuner: generell paginering, nästlad kommunstruktur och asynkron körning.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 23,
  },
  {
    id: "BRF-019D",
    date: "2026-08-19",
    title: "Bolagsverket-verifierad Population Preview (experiment)",
    summary:
      "Read-only-experiment: verifierade 120 Mölndal-kandidater mot Bolagsverket. 96,7 % bekräftades som verkliga BRF:er.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 24,
  },
  {
    id: "BRF-019E",
    date: "2026-08-19",
    title: "Bolagsverket Verification Gate",
    summary:
      "Produktionssatte principen från föregående sprint: varje ny population-kandidat verifieras nu mot Bolagsverket innan den landar i granskningskön.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 25,
  },
  {
    id: "BRF-019F",
    date: "2026-08-19",
    title: "Skarp Population Discovery för Mölndal",
    summary:
      "Första skarpa körningen genom hela verifieringslagret bortom Partille: 121 nya BRF-kandidater för Mölndal. Göteborg förblev blockerat.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 26,
  },
  {
    id: "BRF-019G",
    date: "2026-08-19",
    title: "Candidate Review UX",
    summary:
      "Gjorde verifieringsutfall och namnkonflikter synliga direkt i listan, nya filter och en tydligare prioriteringssignal inför granskningen av Mölndal.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 27,
  },
  {
    id: "BRF-020A",
    date: "2026-08-19",
    title: "Official Website & Document Discovery",
    summary:
      "Kopplade ihop webbplats- och dokumentdiscovery via en identitetskonfidens-baserad spärr. Fann att en BRF:s webbplats var en JavaScript-app som statisk crawling inte kunde läsa.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 28,
  },
  {
    id: "BRF-020A2",
    date: "2026-08-19",
    title: "Website Rendering Coverage Pilot",
    summary:
      "Mätte hur stor andel av kända webbplatser som är statiska kontra JavaScript-renderade. Upptäckte SBC:s publika API som en ny discoverykälla.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 29,
  },
  {
    id: "BRF-020A3",
    date: "2026-08-19",
    title: "SBC Website & Document Provider Pilot",
    summary:
      "Byggde en provider mot SBC:s publika, oautentiserade API. Pilot: 17 nya dokumentkandidater för en förening.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 30,
  },
  {
    id: "BRF-020A4",
    date: "2026-08-19",
    title: "SBC Import Safety & Public Data Boundary",
    summary:
      "Fixade en robots.txt-tolkningsbugg och gjorde policyn explicit och generell: automatisk hämtning från en källas filvärd respekterar alltid dess robots.txt.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 31,
  },
  {
    id: "BRF-020B",
    date: "2026-08-19",
    title: "SCB/Bolagsverket Statistical Data Discovery",
    summary:
      "Ren utredning av SCB:s statistik-API och Bolagsverkets API-kapacitet. Fastslog att ingen officiell BRF-population fanns tillgänglig ännu.",
    status: "COMPLETED",
    category: "SCB_STATISTIK",
    order: 32,
  },
  {
    id: "BRF-020B2",
    date: "2026-08-19",
    title: "SCB Företagsregister: officiell BRF-population per kommun",
    summary:
      "Ren dokumentationsanalys av SCB Företagsregistrets datamodell - grunden för den senare skarpa integrationen. Ingen kod skriven, åtkomst saknades ännu.",
    status: "COMPLETED",
    category: "SCB_STATISTIK",
    order: 33,
  },
  {
    id: "BRF-020C",
    date: "2026-08-19",
    title: "STATISTIK v1: SCB Snapshots & ny Statistik-sida",
    summary:
      "Byggde en ny statistiksida med server-side SCB-ögonblicksbilder (befolkning, bostadsbestånd, andel bostadsrätt) - aldrig blandat med portalens egna siffror.",
    status: "COMPLETED",
    category: "SCB_STATISTIK",
    order: 34,
  },
  {
    id: "BRF-020C2",
    date: "2026-08-20",
    title: "Statistik UX & kommunanalys",
    summary:
      "Förädlade statistiksidan: kommunprofil styr alla diagram, historisk analys och en tydlig uppdelning mellan SCB-data och portalens egna siffror.",
    status: "COMPLETED",
    category: "SCB_STATISTIK",
    order: 35,
  },
  {
    id: "BRF-019H",
    date: "2026-08-20",
    title: "Sök & starta BRF Discovery per kommun",
    summary:
      "Fixade en verklig inkonsekvens mellan gränssnitt och backend och gjorde discoverysidan fungerande för valfri kommun.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 36,
  },
  {
    id: "BRF-019I",
    date: "2026-08-20",
    title: "Administrerbar Discovery + kommun/ort-separation",
    summary:
      "Ersatte en hårdkodad produktionslista med en administrerbar behörighetsmodell. Upptäckte att källkatalogen indexerar efter postort, inte kommun.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 37,
  },
  {
    id: "BRF-019I2",
    date: "2026-08-20",
    title: "Svenskt kommunregister & discovery-dropdown",
    summary:
      "Ersatte en manuell kommunlista med ett officiellt SCB-baserat kommunregister (290 kommuner).",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 38,
  },
  {
    id: "Dev-Environment-Hardening",
    date: "2026-08-20",
    title: "Processisolering & härdad launcher",
    summary:
      "Härdade utvecklingsmiljöns start/stop-verktyg mot processidentitetsbuggar och portkonflikter med systerprojektet. Ingen produktdatapåverkan.",
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 39,
  },
  {
    id: "BRF-019J",
    date: "2026-08-20",
    title: "Persistent & skalbar Population Preview",
    summary:
      "Gjorde förhandsgranskningen persistent och asynkron - överlever nu ett avbrutet klientfönster, med källkvalitetsräknare.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 40,
  },
  {
    id: "BRF-019I3",
    date: "2026-08-20",
    title: "Discovery UI: Kommun-dropdown & nytt sidnamn",
    summary:
      "Bytte ett fritextfält mot en riktig kommun-väljare och döpte om sidan.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 41,
  },
  {
    id: "ÄNDRING-Arvika",
    date: "2026-08-20",
    title: 'Fix: tyst "0 träffar" vid tillfälligt källfel',
    summary:
      'Fixade att en enskild övergående timeout gav ett tyst, felaktigt "0 träffar" istället för ett omförsök/tydligt fel.',
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 42,
  },
  {
    id: "ÄNDRING-paginering",
    date: "2026-08-20",
    title: "Progressbar + pagineringsfix",
    summary:
      "Lade till en förloppsindikator och fixade en bugg där crawlningen körde till maxgränsen istället för att stanna naturligt.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 43,
  },
  {
    id: "BRF-019J2",
    date: "2026-08-20",
    title: "Verifiering av pagineringsfixen + kommun/postort-matchningsfix",
    summary:
      "Fann och fixade att fel kommunvärde kunde ge falska identitetskonflikter vid vissa sökningar.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 44,
  },
  {
    id: "ÄNDRING-förfluten-tid",
    date: "2026-08-20",
    title: "Förfluten tid-räknare",
    summary:
      "Liten funktion: en tickande klocka för pågående/avslutade körningar.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 45,
  },
  {
    id: "BRF-021A",
    date: "2026-08-20",
    title: "Candidate → BRF Promotion",
    summary:
      "Byggde mekanismen för att en godkänd och Bolagsverket-verifierad kandidat explicit ska kunna bli en riktig BRF-post. Pilot: 3 nya BRF:er i Askersund.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 46,
  },
  {
    id: "BRF-021B",
    date: "2026-08-20",
    title: "Styrelseextraktion från årsredovisning",
    summary:
      "Bevisade kedjan BRF→dokument→styrelse för de nya Askersund-BRF:erna. Fann ärligt att ingen hade en maskinläsbar årsredovisning - ledde direkt till nästa sprint.",
    status: "COMPLETED",
    category: "ARSREDOVISNING_OCR",
    order: 47,
  },
  {
    id: "BRF-021B2",
    date: "2026-08-20",
    title: "OCR-pipeline & verklig styrelsepilot",
    summary:
      "Byggde den första OCR-motorn. Upptäckte och fixade en allvarlig, tidigare tyst risk för dataförlust i dokumentlagringen.",
    status: "COMPLETED",
    category: "ARSREDOVISNING_OCR",
    order: 48,
  },
  {
    id: "BRF-021B3",
    date: "2026-08-20",
    title: "Robust styrelseextraktion från verkliga årsredovisningar",
    summary:
      "Förbättrade extraktorn generellt. En riktig OCR-tolkad årsredovisning gav till slut korrekt extraherade styrelsemedlemmar.",
    status: "COMPLETED",
    category: "ARSREDOVISNING_OCR",
    order: 49,
  },
  {
    id: "BRF-021C",
    date: "2026-08-20",
    title: "Offentliga kontaktvägar & aktuell styrelse",
    summary:
      "Byggde kategoriserad kontaktdata (förening/roll/person/förvaltare) och en jämförelse mot historisk årsredovisningsstyrelse.",
    status: "COMPLETED",
    category: "STYRELSE_KONTAKT",
    order: 50,
  },
  {
    id: "BRF-021D",
    date: "2026-08-20",
    title: "BRF-arbetsflöde & datakomplettering",
    summary:
      'Byggde en läsande statusmotor - "vad vet vi, vad saknas, vad är nästa steg" - över sex arbetssteg, helt deterministiskt härledd.',
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 51,
  },
  {
    id: "BRF-022A",
    date: "2026-08-20",
    title: "Smart nästa åtgärd & arbetskö",
    summary:
      "Ersatte en enkel linjär ordning med en semantiskt prioriterad rekommendationsmotor och en persistent arbetskö.",
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 52,
  },
  {
    id: "BRF-022B",
    date: "2026-08-20",
    title: "Arbetskörning v1: Executor",
    summary:
      "Kopplade en kontrollerad exekverare till arbetskön för tre maskinella åtgärder: hitta årsredovisning, kör OCR, extrahera styrelse.",
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 53,
  },
  {
    id: "BRF-022C",
    date: "2026-08-21",
    title: "Webbplats- & kontaktdiscovery + kontrollerad pipeline",
    summary:
      "Utökade exekverarens åtgärder med webbplats- och kontaktdiscovery, samt visar nästa rekommenderade steg direkt efter ett avslutat jobb.",
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 54,
  },
  {
    id: "BRF-023A",
    date: "2026-08-23",
    title: "SCB Företagsregister: säker anslutning & API-inventering",
    summary:
      "Etablerade en riktig, certifikatbaserad anslutning till SCB Företagsregister. Ren inventering - ingen import gjord ännu.",
    status: "COMPLETED",
    category: "SCB_POPULATION",
    order: 55,
  },
  {
    id: "BRF-023B",
    date: "2026-08-23",
    title: "SCB Population Discovery: preview, jämförelse & kandidatgenerering",
    summary:
      "Byggde en helt parallell, SCB-baserad populationspipeline. Pilot i Askersund: 8 nya, Bolagsverket-verifierade kandidater.",
    status: "COMPLETED",
    category: "SCB_POPULATION",
    order: 56,
  },
  {
    id: "BRF-023C",
    date: "2026-08-23",
    title: "SCB populationsöversikt, täckningsgrad & avvikelseanalys",
    summary:
      "Byggde en administrativ täckningsöversikt per kommun och utredde en verklig SCB-avvikelse.",
    status: "COMPLETED",
    category: "SCB_POPULATION",
    order: 57,
  },
  {
    id: "BRF-023C2",
    date: "2026-08-23",
    title: "Datakvalitetskontroll av SCB-populationsavvikelser",
    summary:
      "Ersatte en hårdkodad avvikelsetabell med en generell, förklarande klassificerare för åtta olika avvikelseorsaker.",
    status: "COMPLETED",
    category: "SCB_POPULATION",
    order: 58,
  },
  {
    id: "BRF-023D",
    date: "2026-08-23",
    title:
      "SCB företagskontakt: telefon/e-post, proveniens & kontrollerad import",
    summary:
      "Byggde en säker pipeline för att föreslå/importera SCB:s telefon/e-post som föreningskontakt - aldrig som styrelseperson.",
    status: "COMPLETED",
    category: "SCB_POPULATION",
    order: 59,
  },
  {
    id: "BRF-023E",
    date: "2026-08-23",
    title: "SCB kontaktdata i skala & integrerad datakomplettering",
    summary:
      "Skalade kontaktpipelinen till en persistent, asynkron körning för större kommuner.",
    status: "COMPLETED",
    category: "SCB_POPULATION",
    order: 60,
  },
  {
    id: "BRF-024A",
    date: "2026-08-23",
    title: "SCB som officiell populationskälla för saknade BRF:er",
    summary:
      'Gjorde SCB till det praktiska startsteget för "vilka BRF:er saknas". Fann och fixade en säkerhetslucka innan piloten kördes.',
    status: "COMPLETED",
    category: "SCB_POPULATION",
    order: 61,
  },
  {
    id: "BRF-024B",
    date: "2026-08-23",
    title:
      "Kandidatgranskning, kontrollerad promotion & automatisk coverage-refresh",
    summary:
      "Byggde batchgodkännande/-promotion. Pilot i Partille: 10 godkända och promoverade BRF:er (202→212 totalt).",
    status: "COMPLETED",
    category: "SCB_POPULATION",
    order: 62,
  },
  {
    id: "BRF-UI-DASHBOARD",
    date: "2026-08-23",
    title: "Ny Dashboard-sida",
    summary:
      "Byggde en separat, analytisk kontrollpanel med kommunfilter och genuin täckningshistorik - startsidan lämnades helt orörd.",
    status: "COMPLETED",
    category: "DASHBOARD",
    order: 63,
  },
  {
    id: "BRF-024C",
    date: "2026-08-23",
    title: "Webbplats, årsredovisning & OCR-pilot för nya Partille-BRF:er",
    summary:
      'Fastställde genom kodgranskning och en live förhandsgranskning att discovery strukturellt kräver en redan känd webbplats. Ett genuint, godkänt "0 fynd" - inte ett implementationsfel.',
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 64,
  },
  {
    id: "BRF-024D",
    date: "2026-08-24",
    title: "SearchProvider & riktig webb-/dokumentdiscovery",
    summary:
      'Byggde en fullständig, leverantörsoberoende SearchProvider-arkitektur - men konfigurerade aldrig en riktig betald leverantör. Piloten mot Partille gav ärligt "ingen leverantör konfigurerad" för samtliga 10 BRF:er.',
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 65,
  },
  {
    id: "BRF-024E",
    date: "2026-08-24",
    title: "Skarp SearchProvider: Brave Search-integration",
    summary:
      "Valde Brave Search API efter att Google/Bing visat sig vara stängda eller avvecklade för nya kunder, och byggde en fullt testad integration. Ingen riktig sökning gjordes ännu - ingen API-nyckel var konfigurerad.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 66,
  },
  {
    id: "BRF-025A",
    date: "2026-08-24",
    title: "TV & Bredband: BRF-sektion och datamodell",
    summary:
      "Kompletterade den redan nästan kompletta avtalsmodellen med infrastrukturfält (nätägare, kommunikationsoperatör, fiber, öppet nät) och byggde ut BRF-sidans TV/bredband-kort och registreringsformulär.",
    status: "COMPLETED",
    category: "TV_BREDBAND",
    order: 67,
  },
  {
    id: "BRF-024E0",
    date: "2026-08-24",
    title: "Sökmetod, kostnadskontroll & API-förbrukning",
    summary:
      "Byggde en administrativ kostnadsmodell och en obligatorisk kostnadsgate innan Brave Search API aktiveras skarpt, samt en ny inställningssida som redovisar verklig sökförbrukning.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 68,
  },
  {
    id: "BRF-024E1",
    date: "2026-08-24",
    title: "Källprioriterad sökpipeline & första skarpa livepilot",
    summary:
      "Omordnade sökflödet till en billigare kedja (webbplats → lokal sökning → extern dokumentsökning) och körde den första riktiga, betalda Brave-sökningen mot fem Partille-BRF:er. Upptäckte och fixade samma dag att katalogsidor som allabrf.se felaktigt klassats som föreningars egna webbplatser.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 69,
  },
  {
    id: "SEARCHPROVIDER-LEVERANTOR",
    date: "2026-08-24",
    title: "Riktig SearchProvider-leverantör",
    summary:
      "Löst i BRF-024E/BRF-024E1: Brave Search API konfigurerat och en riktig, betald livepilot genomförd (5 BRF:er, 0,20 kr) - webb-/dokumentdiscovery kan nu köras skarpt.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 70,
  },
  {
    id: "BRF-024E2",
    date: "2026-08-24",
    title: "Verifierad årsredovisningskandidat",
    summary:
      "En riktig sökning avslöjade att en sökträff felaktigt räknades som ett hittat dokument utan att någon kontrollerat att URL:en faktiskt var en PDF. Införde en obligatorisk verifieringsgate - tre kända felträffar slutade generera falska kandidater.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 71,
  },
  {
    id: "BRF-024E3",
    date: "2026-08-24",
    title: "Förbättrad sökstrategi för årsredovisningar",
    summary:
      "Förbättrade sökfrågornas ordning och prioritering (direkt PDF > förvaltarsida > katalogsida) så organisationsnummer-baserade sökningar hinner köras inom budgeten. En pilot mot tio BRF:er gav fem verifierade årsredovisningar.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 72,
  },
  {
    id: "BRF-024F",
    date: "2026-08-24",
    title: "Aktuella årsredovisningar: granskning, import, text & OCR",
    summary:
      "Ny produktregel: portalen prioriterar aktuella årsredovisningar (2025→2024→2023) istället för vilket textextraherat dokument som helst. Importerade tre verkliga dokument, inklusive en lyckad OCR-räddning när textextraktionen kraschade.",
    status: "COMPLETED",
    category: "ARSREDOVISNING_OCR",
    order: 73,
  },
  {
    id: "BRF-025B",
    date: "2026-08-24",
    title: "TV & Bredband: extraktion från årsredovisningar",
    summary:
      "Byggde en konservativ pipeline som föreslår - men aldrig automatiskt skriver - TV-/bredbandsuppgifter från redan importerade årsredovisningar. Varje förslag kräver ett explicit mänskligt godkännande innan det blir ett riktigt avtal; en genuin pilot godkände ett enda fynd.",
    status: "COMPLETED",
    category: "TV_BREDBAND",
    order: 74,
  },
  {
    id: "BRF-UI-DISCOVERY-SOURCE",
    date: "2026-08-24",
    title: "Förtydligade källor på BRF-sökningssidan",
    summary:
      "Gjorde SCB Företagsregister till den tydliga huvudkällan för att hitta nya BRF:er, med SvenskBRF som kompletterande källa. Kommunlistan visar nu verkligt antal BRF:er per kommun istället för ett kommun-ID.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 75,
  },
  {
    id: "BRF-UI-SIDEBAR-COMPACT",
    date: "2026-08-24",
    title: "Kompaktare, färgkodad vänstermeny",
    summary:
      "Gjorde vänstermenyn kompaktare och färgkodad per sektion, med kollapsbara grupper som kommer ihåg användarens val mellan besök. Ren visuell uppfräschning - ingen funktion ändrades.",
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 76,
  },
  {
    id: "BRF-UI-SIDEBAR-PARITY",
    date: "2026-08-24",
    title: "Vänstermenyn matchad mot Stadsnätshubben",
    summary:
      "Gjorde vänstermenyn visuellt paritetsmatchad mot Stadsnätshubbens sidebar - exakta färger, ikoner per länk, och en ny hel-sidebar-collapse till ett smalt ikonläge. Ren visuell uppfräschning - ingen funktion ändrades.",
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 77,
  },
  {
    id: "BRF-025C",
    date: "2026-08-24",
    title: "Granskning, matchning mot befintlig tjänst & säker uppdatering",
    summary:
      "Byggde en tredje granskningsväg för TV-/bredbandsfynd: koppla till en redan befintlig tjänst istället för att alltid skapa en ny. Deterministisk matchning med förklaring, fält-för-fält-jämförelse och ett strikt skydd som gör att en tidigare verifierad uppgift aldrig tyst skrivs över av ett nytt, maskinellt fynd.",
    status: "COMPLETED",
    category: "TV_BREDBAND",
    order: 78,
  },
  {
    id: "BRF-025D",
    date: "2026-08-24",
    title:
      "Skalning av TV-/bredbandsextraktionen mot aktuella årsredovisningar",
    summary:
      "Byggde en deterministisk batch-executor som väljer den mest aktuella årsredovisningen (2025 framför 2024 framför 2023) per BRF och kör den befintliga extraktionen kontrollerat, idempotent, över flera BRF:er samtidigt. En skarp körning gav 1 nytt fynd - utvecklingsmiljöns dokumentunderlag visade sig vara mindre än sprintens riktmärke, vilket rapporterades ärligt istället för att fyllas ut med påhittad testdata.",
    status: "COMPLETED",
    category: "TV_BREDBAND",
    order: 79,
  },
  {
    id: "BRF-UI-WIDE-LAYOUT-DASHBOARD-FLOW",
    date: "2026-08-24",
    title: "Bredare arbetsyta + dataflödesschema på Dashboard",
    summary:
      "Tog bort de dubblerade, onödigt smala max-bredderna (max 1280px) som varje sida hade satt individuellt - tabeller, dashboards och kort använder nu hela den bredd sidomenyn lämnar över, precis som Stadsnätshubben. Dashboard fick även en ny sektion längst ner med en klickbar, förstoringsbar bild av BRF-Portalens hela dataflöde.",
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 80,
  },
  {
    id: "BRF-026A",
    date: "2026-08-24",
    title:
      "Dokumentdiscovery 2.0: förvaltningsberättelser & administrerbar kontrollpanel",
    summary:
      "Generaliserade den externa dokumentsökningen från en hårdkodad, entypig sökning (bara årsredovisning) till en settings-styrd sökning efter BÅDE årsredovisningar och förvaltningsberättelser, för administrerbara prioriterade räkenskapsår. Ny täckningsvy per BRF och per-typ-anpassad early-stop. Skarp pilotkörning med riktiga sökningar väntar på separat godkännande - endast en läsande förhandskontroll mot 5 riktiga BRF:er gjordes denna sprint.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 81,
  },
  {
    id: "BRF-026",
    date: "2026-08-25",
    title: "Ort/Kommun i discovery-vyn + HSB/Riksbyggen och mäklarsajter",
    summary:
      "Ort och Kommun (två skilda, redan lagrade fält) syns nu i discovery-sökresultaten. HSB/Riksbyggen och mäklarsajter (Hemnet m.fl.) - tidigare medvetna stubbar - söks nu genom ett eget, separat budgeterat steg som återanvänder den befintliga identitetsverifierings- och kandidatmodellen. Skarp pilotkörning med riktiga sökningar väntar på separat godkännande.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 82,
  },
  {
    id: "BRF-026C+D",
    date: "2026-08-25",
    title: "Skarp HSB/Riksbyggen-pilot + query-optimering",
    summary:
      'En skarp pilot av "Kompletterande källor" (HSB/Riksbyggen) mot 5 verkliga BRF:er gav 0 träffar - en riktad undersökning visade att HSB:s egna sidor använder korta namn (inte föreningens fulla registrerade namn) och att flera Riksbyggen-föreningar helt saknar en egen riksbyggen.se-sida. Sökfrågorna normaliserades utifrån fyndet och en ny pilot gav 1/5 träffar - en mätbar men fortsatt begränsad, strukturellt förklarad förbättring.',
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 83,
  },
  {
    id: "UI-SYSTEMOVERSIKT",
    date: "2026-08-25",
    title: 'Dashboard-översiktsbild + ny sida "Systemöversikt"',
    summary:
      'En ny sektion med en klickbar designbild lades till på startsidan, och en ny, samlad sida "Systemöversikt" visar BRF-Portalens fullständiga informations-/analysflöde i nio numrerade steg - verifierat mot faktiskt implementerad funktionalitet, inget planerat eller gissat. En delad lightbox-komponent ersatte tre tidigare separata, nästan identiska implementationer.',
    status: "COMPLETED",
    category: "DASHBOARD",
    order: 84,
  },
  {
    id: "HYDRATION-FIX-DISCOVERY",
    date: "2026-08-25",
    title: 'Hydreringsbugg löst på "Leta upp & lägg till BRF:er"',
    summary:
      'Kommun-listan på sidan för att söka upp nya BRF:er visade permanent "Laddar…" trots att datan faktiskt hämtades korrekt i bakgrunden. Rotorsaken spårades till en onödig teknisk mellanlagringskomponent i kombination med en känd Next.js/React-hydreringsbugg - borttagen på just den sidan, och en uppgradering identifierades som lösningen för resterande drabbade sidor.',
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 85,
  },
  {
    id: "NEXT-16-3-2",
    date: "2026-08-25",
    title: "Next.js uppgraderad till 16.3.2 i hela projektet",
    summary:
      "Next.js uppgraderades från 16.3.0 till 16.3.2 efter en fullständig regressionskontroll av samtliga tidigare drabbade sidor, i både utvecklingsläge och en fristående produktionsbuild. Samtliga sidor fungerar nu korrekt i skarp drift - en kvarstående, ofarlig utvecklingslägesbugg på 12 sidor är känd, dokumenterad och påverkar inte slutanvändare.",
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 86,
  },
  {
    id: "BRF-027",
    date: "2026-08-25",
    title: "Dokumenttäckning och kontrollerad insamling av årsredovisningar",
    summary:
      "Första mätningen av verklig dokumenttäckning: endast 7 av 213 BRF:er (3,3 %) hade en importerad årsredovisning. En kontrollerad pilot mot 25 Göteborgs-BRF:er gav minst en dokumentträff för 20 (80 %), till en kostnad av 1,90 kr - mestadels via gratis lokal genomsökning av föreningarnas egna webbplatser.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 87,
  },
  {
    id: "BRF-028",
    date: "2026-08-25",
    title: "Dokumentkandidater: kvalitet, granskning och täckningsöversikt",
    summary:
      "De 263 dokumentkandidaterna från piloten kvalitetssäkrades och kategoriserades. En ny kommunvis översiktssida för dokumenttäckning byggdes, samt fler filter (kommun, dokumenttyp, år, källa) i granskningskön för kandidater.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 88,
  },
  {
    id: "BRF-029",
    date: "2026-08-25",
    title: "Dokumentdiscovery för samtliga återstående Göteborgs-BRF",
    summary:
      "Dokumentsökning kördes mot samtliga 124 återstående, tidigare okörda Göteborgs-BRF:er inom en budget på 15 kr, vilket gav 75 nya dokumentkandidater för 52 unika föreningar.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 89,
  },
  {
    id: "BRF-030",
    date: "2026-08-25",
    title: "Granskning och import av prioriterade årsredovisningar",
    summary:
      "De mest prioriterade dokumentkandidaterna (37 st, 26 föreningar) granskades och importerades - 23 lyckades. Göteborgs verifierade dokumenttäckning fyrdubblades, från 3,1 % till 12,4 %.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 90,
  },
  {
    id: "BRF-031",
    date: "2026-08-25",
    title: "Dokumentpipeline: evidensintegritet och textutvinningsfix",
    summary:
      "En dataintegritetsgranskning hittade och åtgärdade två tekniska buggar: dokumentkandidater kunde i sällsynta fall sparas utan sin stödjande bevisning, och en trasig teckenkodning i vissa PDF:er fick textutvinningen att misslyckas trots att läsbar text fanns. Båda löstes med korrekta, säkra databasskrivningar.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 91,
  },
  {
    id: "BRF-032",
    date: "2026-08-25",
    title: "Riktad återverifiering av osäkra dokumentkandidater",
    summary:
      "De kvarstående osäkra dokumentkandidaterna från tidigare sprintar återverifierades en och en mot sina originalkällor. Målet - att ingen kandidat med hög tillförlitlighet ska sakna stödjande bevisning - uppnåddes för samtliga 558 kandidater i databasen.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 92,
  },
  {
    id: "BRF-033",
    date: "2026-08-25",
    title: "Robust dokumenttolkning: räkenskapsår + OCR-fallback",
    summary:
      "Årtalstolkningen för årsredovisningar gjordes betydligt säkrare genom att i första hand läsa dokumentets egen, explicita räkenskapsperiod istället för att gissa utifrån sista förekommande årtal i texten. OCR kopplades in som en automatisk reserv när vanlig textutvinning misslyckas, vilket löste ett tidigare olösligt dokument.",
    status: "COMPLETED",
    category: "ARSREDOVISNING_OCR",
    order: 93,
  },
  {
    id: "BRF-034",
    date: "2026-08-25",
    title: "Strukturerad dataextraktion från årsredovisningar: grundpipeline",
    summary:
      "Första sprinten som extraherar strukturerad information (fastighetsfakta, ekonomiska nyckeltal, lån) direkt ur årsredovisningarnas löptext, mot en testpopulation på 23 dokument. Extraktionen är helt regelbaserad (ingen AI) och landar ännu bara i en intern granskningskö, aldrig direkt i föreningens grunduppgifter.",
    status: "COMPLETED",
    category: "ARSREDOVISNING_OCR",
    order: 94,
  },
  {
    id: "BRF-035",
    date: "2026-08-25",
    title: "Årsredovisningsextraktion 2.0: kvalitet och täckning",
    summary:
      "Kvalitetsförbättringar av extraktionen: en enhetsbugg (tusental feltolkat som hela kronor) rättades, fastighetsfaktatäckningen breddades från 10 till 20 av 23 dokument, och lånelistans långivarnamn normaliserades.",
    status: "COMPLETED",
    category: "ARSREDOVISNING_OCR",
    order: 95,
  },
  {
    id: "BRF-036",
    date: "2026-08-25",
    title: "Årsredovisningsdata: ny granskningsvy på BRF-sidan",
    summary:
      "En ny, läsbar vy för fastighets-/ekonomi-/lånedata lades till på BRF-sidan, med källhänvisning till exakt sida i originaldokumentet för varje uppgift. Två kvarstående extraktionsluckor (en etikettvariant, enskilda lånebelopp) täpptes samtidigt.",
    status: "COMPLETED",
    category: "ARSREDOVISNING_OCR",
    order: 96,
  },
  {
    id: "BRF-037",
    date: "2026-08-25",
    title: "Breddbenchmark av årsredovisningspipelinen",
    summary:
      "Extraktionen testades mot en betydligt bredare, mer varierad grupp av 32 nyimporterade årsredovisningar för att hitta systematiska svagheter innan fler funktioner byggs ovanpå den. Två dokument visade sig sakna text på just de sidor där ekonomidata normalt finns - ett tekniskt PDF-problem, inte en extraktionsbugg.",
    status: "COMPLETED",
    category: "ARSREDOVISNING_OCR",
    order: 97,
  },
  {
    id: "BRF-038",
    date: "2026-08-26",
    title: "Datakorrigering + stöd för föreningar med flera fastigheter",
    summary:
      'Rättade tre felaktiga ekonomiska värden orsakade av en kolumnsammanslagningsbugg, byggde en robust tabelltolkning för HSB:s fastighetsuppgifter (11 av 11 dokument nu korrekta), och löste att föreningar med flera fastigheter tidigare visades med en missvisande "motstridiga uppgifter"-varning.',
    status: "COMPLETED",
    category: "ARSREDOVISNING_OCR",
    order: 98,
  },
  {
    id: "BRF-039",
    date: "2026-08-26",
    title: "Granskning, godkännande och korrigering av årsredovisningsfynd",
    summary:
      "Byggde ett granskningsflöde där varje extraherat fastighets-/ekonomi-/lånevärde individuellt kan godkännas, avvisas eller korrigeras av en människa, med fullständig historik. Det ursprungliga, maskinellt extraherade värdet skrivs aldrig över - en korrigering sparas alltid separat och synligt.",
    status: "COMPLETED",
    category: "ARSREDOVISNING_OCR",
    order: 99,
  },
  {
    id: "BRF-040",
    date: "2026-08-26",
    title: 'Kontrollerad "applicera" från godkända årsredovisningsfynd',
    summary:
      "Byggde det kontrollerade sista steget: ett granskat och godkänt fynd kan nu skrivas till föreningens faktiska grunduppgifter. Endast ett fält (antal lägenheter) hade en riktig, entydig motsvarighet att skriva till - övriga föreslagna fält saknar helt enkelt en plats i grunddatan ännu, en medveten och ärligt rapporterad begränsning.",
    status: "COMPLETED",
    category: "ARSREDOVISNING_OCR",
    order: 100,
  },
  {
    id: "BRF-040A",
    date: "2026-08-26",
    title: "Datatäckning: dokument + styrelse/kontakt i en drill-down-vy",
    summary:
      '"Datatäckning"-sidan byggdes om till en kommunvis, expanderbar översikt över både dokument- och styrelse-/kontakttäckning, med möjlighet att gå ner till enskild BRF. Ett genuint datafynd: ingen styrelsemedlem i systemet har någonsin haft en registrerad e-post eller telefon - ärligt rapporterat, inte ett räknefel.',
    status: "COMPLETED",
    category: "STYRELSE_KONTAKT",
    order: 101,
  },
  {
    id: "BRF-041A",
    date: "2026-08-26",
    title: "Förvaltare identifierade direkt ur årsredovisningstext",
    summary:
      "Föreningens förvaltare (HSB, Riksbyggen, SBC, Nabo m.fl.) kan nu identifieras direkt ur årsredovisningstexten och visas som en egen kolumn på dokumentsidan, med filter och källhänvisning. En allvarlig bugg som fick extraktionen svälja hela resten av vissa dokument hittades och rättades under utvecklingen.",
    status: "COMPLETED",
    category: "ARSREDOVISNING_OCR",
    order: 102,
  },
  {
    id: "BRF-041B",
    date: "2026-08-26",
    title: "Förvaltargranskning, täckningsanalys och kontrollerad apply",
    summary:
      'Förvaltarfynd gjordes granskningsbara på samma sätt som övrig årsredovisningsdata, och ett kontrollerat "applicera"-steg byggdes för att skriva ett godkänt fynd till föreningens grunduppgifter. En riktad analys visade att den tidigare låga täckningen (19,7 %) till stor del är en verklig gräns i vad dokumenten faktiskt anger, inte ett kodproblem - ett nytt, försiktigt extraktionsmönster höjde ändå täckningen till cirka 30,6 %.',
    status: "COMPLETED",
    category: "ARSREDOVISNING_OCR",
    order: 103,
  },
  {
    id: "BRF-042",
    date: "2026-08-26",
    title: "Förvaltarmasterdata och säkrare apply",
    summary:
      "Två förvaltare (Nabo och Bredablick) som saknades i grunddatan lades till, vilket gjorde nio tidigare extraherade men okopplade fynd matchningsbara igen - sex av dem blir nu apply-kandidater så snart en människa granskar och godkänner dem.",
    status: "COMPLETED",
    category: "ARSREDOVISNING_OCR",
    order: 104,
  },
  {
    id: "BRF-043",
    date: "2026-08-26",
    title: "Samlad datatäckning för årsredovisningar, styrelse och förvaltare",
    summary:
      'Byggde en samlad datatäckningssida (nu på /data-coverage) som visar BRF-Portalens täckning för årsredovisningar, styrelse-/kontaktuppgifter OCH förvaltare i en och samma vy, med kommunvis drill-down ner till enskild BRF och tydliga, aldrig sammanblandade mått för "säker, applicerad data" kontra "ogranskat dokumentfynd".',
    status: "COMPLETED",
    category: "DASHBOARD",
    order: 105,
  },
  {
    id: "BRF-044",
    date: "2026-08-26",
    title: "Styrelseuppgifter identifierade i årsredovisningarna",
    summary:
      'Skalade upp styrelseextraktionen från de redan importerade årsredovisningarna med ett nytt mönster för listor utan skiljetecken ("Klas Pettersson Ordförande"), noggrant testat mot samtliga dokument innan det togs i bruk. Resultatet: 37 föreningar fick minst en styrelseuppgift identifierad (upp från 4), varav 33 en namngiven ordförande - synligt som ett eget, tydligt märkt mått som aldrig blandas ihop med föreningens redan bekräftade, aktuella styrelse. En allvarlig bugg som gav fel källhänvisning för vissa fynd hittades och rättades under granskningen.',
    status: "COMPLETED",
    category: "STYRELSE_KONTAKT",
    order: 106,
  },
  {
    id: "BRF-045",
    date: "2026-08-26",
    title: "Kvalitetssäkrade styrelsedata från årsredovisningarna",
    summary:
      'Tätade en känd lucka där ett organisationsnamn (t.ex. "HSB") i sällsynta fall kunde hamna som en del av en styrelsemedlems namn, samt gick igenom samtliga tidigare identifierade styrelseuppgifter och rättade de fåtal (4 av 378) som visade sig felaktiga. Ett nytt stickprov efter rättningen visade 100 % korrekta träffar.',
    status: "COMPLETED",
    category: "STYRELSE_KONTAKT",
    order: 107,
  },
  {
    id: "BRF-046",
    date: "2026-08-26",
    title: "Pilot: aktuell styrelse hämtad från föreningarnas egna webbplatser",
    summary:
      "Testade i liten, kostnadskontrollerad skala hur väl BRF-Portalen kan hitta AKTUELL styrelse och kontaktuppgifter direkt från 22 föreningars egna webbplatser - till skillnad från de tidigare sprintarnas historiska uppgifter ur årsredovisningar. Antalet föreningar med en identifierad, aktuell styrelse nästan tredubblades i pilotgruppen. Två nya, konkreta extraktionsfel hittades och rättades under arbetet, inklusive ett fall där en styrelsemedlems privata hemadress av misstag hade fångats upp - vilket också ledde till ett förstärkt skydd mot att den typen av personuppgift någonsin sparas.",
    status: "COMPLETED",
    category: "STYRELSE_KONTAKT",
    order: 108,
  },
  {
    id: "BRF-047",
    date: "2026-08-26",
    title:
      "Rättade ett tabellfel i styrelsehämtningen och byggde nya kontaktmått",
    summary:
      'Hittade och rättade en betydande brist från föregående pilot: på webbsidor där en styrelsemedlems namn stod FÖRE (istället för efter) sin roll kunde fel person tilldelas fel roll, och den första personen i listan kunde falla bort helt. Felet bekräftades på tre verkliga föreningswebbplatser innan rättningen gjordes, och en efterföljande genomgång av samtliga styrelseuppgifter i systemet hittade ytterligare två föreningar där en person av misstag klassificerats som styrelsemedlem trots att de egentligen satt i valberedningen. Byggde också ett nytt mått, "kontaktväg till styrelsen", som visar hur många föreningar som faktiskt går att nå - antingen via en namngiven persons uppgifter eller en gemensam styrelse-e-post - och lade till det på datatäckningssidan.',
    status: "COMPLETED",
    category: "STYRELSE_KONTAKT",
    order: 109,
  },
  {
    id: "BRF-048",
    date: "2026-08-27",
    title:
      "Större kontrollerad hämtning av aktuell styrelse och hittade en allvarlig äldre datablandningsbugg",
    summary:
      'Utökade föregående pilot till en större men fortsatt kostnadskontrollerad sökning bland Göteborgs föreningar (80 föreningar genomgångna, ingen extra sökkostnad). Under en grundlig kvalitetsgranskning hittades en allvarlig, tidigare okänd bugg: i vissa fall kunde en ny uppgift hämtad från en förenings webbplats råka skriva över en äldre, redan verifierad uppgift från en årsredovisning istället för att sparas som en egen, ny post - 43 sådana rader hittades och återställdes korrekt utan att någon information gick förlorad. Tre mindre men konkreta fel i styrelsetolkningen rättades samtidigt (bland annat att pluralformer som "suppleanter" och "revisorer" inte alltid kändes igen), liksom ett fel där e-postadresser i sällsynta fall kunde bli felaktigt avkortade. 8 föreningswebbplatser med döda länkar identifierades och flaggades för uppföljning.',
    status: "COMPLETED",
    category: "STYRELSE_KONTAKT",
    order: 110,
  },
  {
    id: "BRF-049",
    date: "2026-08-27",
    title:
      "Byggde en säkerhetsgrind som skyddar mot att opålitliga styrelseuppgifter av misstag räknas som bekräftade",
    summary:
      'Tidigare sprintar visade upprepade gånger att nästan ingen webbhämtad styrelse- eller kontaktuppgift var tillräckligt pålitlig för att automatiskt räknas som föreningens aktuella, bekräftade styrelse - men inget hindrade det tekniskt. Byggde därför en riktig säkerhetsgrind: en uppgift kan nu bara markeras som "Applicerad" (bekräftat aktuell) om den är mänskligt granskad, kommer från en tillräckligt färsk källa och inte strider mot en annan redan bekräftad uppgift - annars visas tydligt varför den inte kan bekräftas än. Lade också till en ny jämförelsevy som visar om styrelsen verkar ha förändrats sedan senaste årsredovisningen, utan att själv avgöra vilken uppgift som är rätt. Ingen befintlig uppgift bekräftades automatiskt vid sprintens slut - grinden testades grundligt men lämnades medvetet försiktig, redo för mänsklig granskning.',
    status: "COMPLETED",
    category: "STYRELSE_KONTAKT",
    order: 111,
  },
  {
    id: "BRF-050",
    date: "2026-08-27",
    title:
      "Ny kontrollerad sökning i Göteborg och stoppade en källa som av misstag blandade in fel kontaktuppgifter",
    summary:
      "Körde en ny, kostnadskontrollerad sökrunda bland Göteborgs föreningar för att mäta hur stor del av styrelsedatan som faktiskt är tillräckligt färsk och pålitlig för att kunna bekräftas som aktuell. Under arbetet upptäcktes att vissa tredjepartswebbplatser (fastighetsregister/annonssidor) felaktigt kunde identifieras som en förenings egen hemsida - i tre fall ledde detta till att sidans egen, allmänna kontaktuppgift av misstag sparades som om det vore föreningens - ett fel som hittades, rättades permanent (systemet känner nu igen och hoppar över den typen av sidor) och som drabbade befintlig data korrigerades omedelbart. 64 föreningars styrelseuppgifter fick en uppdaterad aktualitetsbedömning genom en riktad omkontroll av redan kända, fungerande källor. Ett manuellt stickprov på 80 nya styrelseposter visade 100 % korrekta träffar. Ingen uppgift bekräftades eller aktiverades automatiskt - allt lämnades för mänsklig granskning, som planerat.",
    status: "COMPLETED",
    category: "STYRELSE_KONTAKT",
    order: 112,
  },
  {
    id: "BRF-050B",
    date: "2026-08-27",
    title:
      "Hittade och rättade en bugg som gjorde att vissa TV/bredbandskostnader i årsredovisningar missades helt",
    summary:
      'En manuell granskning av en förenings årsredovisning visade att systemet hittade ordet "Bredband" i kostnadsnoten men missade det tydligt angivna kronbeloppet helt. Innan någon ändring gjordes undersöktes hela den befintliga dokumentsamlingen för att se hur vanligt problemet var - och samma mönster visade sig finnas i 21 andra redan importerade årsredovisningar. Rotorsaken var en medveten säkerhetsspärr (införd för att undvika att av misstag klistra ihop två olika tal till ett) som blivit för försiktig och därför vägrade läsa av helt vanliga, tydliga kostnadsrader. Löst genom att återanvända samma beprövade metod som redan används på andra ställen i systemet för liknande belopp, kompletterat med en ny säkerhetsmekanism som ser till att rätt belopp alltid kopplas till rätt tjänst (t.ex. att en TV-kostnad aldrig av misstag hamnar på bredbandsraden eller tvärtom). 85 befintliga fynd i databasen fick sina belopp korrigerade, kontrollerat två gånger för att säkerställa att inget dubbelräknades eller ändrades felaktigt. Ingen ny gissning infördes - fynd där beloppet fortfarande är oklart lämnas fortsatt tomma, precis som tidigare.',
    status: "COMPLETED",
    category: "TV_BREDBAND",
    order: 113,
  },
  {
    id: "BRF-051",
    date: "2026-08-27",
    title:
      "Gjorde det mycket enklare att granska styrelse- och kontaktuppgifter förening för förening",
    summary:
      'Tidigare sprintar hade byggt upp en stor mängd webbhämtade styrelse- och kontaktuppgifter, men själva granskningsarbetet - att en människa bekräftar att varje uppgift stämmer - var fortfarande en lång, ogrupperad lista utan möjlighet att filtrera på hur färsk informationen var. Under arbetet upptäcktes dessutom att nästan hälften (46 %) av alla "ogranskade" rader i den listan egentligen var gammal historik från årsredovisningar och inte skulle ha blandats in där alls - detta rättades. Granskningssidan fick ett nytt standardläge som visar en sida per förening istället för en enda lång lista, med en tydlig sammanfattning högst upp (hur många som är godkända, hur många som återstår), möjlighet att filtrera på hur aktuell uppgiften är, och en jämförelse mot föreningens senaste årsredovisning som stöd för beslutet (utan att någonsin själv godkänna eller avvisa något). Det går nu även att godkänna eller avvisa flera uppgifter för samma förening samtidigt. Verifierat mot 26 riktiga Göteborgsföreningar och ett stickprov på 50 verkliga uppgifter (72 % helt korrekta, resten övervägande gränsfall snarare än fel) - inga nya, systematiska fel hittades i det som byggdes denna sprint.',
    status: "COMPLETED",
    category: "STYRELSE_KONTAKT",
    order: 114,
  },
  {
    id: "BRF-052",
    date: "2026-08-27",
    title:
      "Slog ihop de två sätten att hitta nya föreningar till ett - och gjorde långa körningar synliga i realtid",
    summary:
      'Tidigare fick man manuellt köra två separata verktyg för att hitta nya, ännu okända bostadsrättsföreningar i en kommun - ett mot SCB:s officiella företagsregister och ett mot katalogtjänsten SvenskBRF - utan att se vilken av dem som faktiskt bidrog med vad. Nu finns en enda knapp per kommun som gör hela jobbet i rätt ordning: SCB:s register (den mest tillförlitliga källan) hämtas och kontrolleras först, och SvenskBRF fyller sedan automatiskt i eventuella luckor som SCB inte täcker - utan att någonsin skapa en dubblett av en förening som redan hittats. Körningen visar nu även sin egen status steg för steg i realtid (t.ex. "Hämtar från SCB", "Kompletterar mot SvenskBRF"), överlever en sidomladdning utan att tappa bort var den kom, och skyddar mot att man råkar starta samma körning två gånger samtidigt. Varje ny förening visar nu tydligt vilken källa som faktiskt hittade den. Verifierat mot en riktig körning för Mölndal (156 föreningar från SCB, 68 helt nya, 143 kontrollerade mot SvenskBRF) - under arbetet hittades och rättades även en risk för att resultaträkningen kunde bli fel om båda källorna behövde uppdatera samma siffra samtidigt, innan den hann påverka någon verklig körning.',
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 115,
  },
  {
    id: "BRF-053",
    date: "2026-08-27",
    title:
      "Gjorde det tydligt vad systemet gör när man importerar flera dokument samtidigt",
    summary:
      'Att godkänna och importera automatiskt hittade årsredovisningar innebar tidigare att klicka en och en, utan något samlat sätt att importera flera på en gång och utan att se vad som faktiskt pågick under tiden. Nu går det att markera flera väntande dokument samtidigt och importera dem i en enda körning, med en tydlig statusruta som visar exakt hur långt körningen kommit ("17 av 42 dokument"), vilket dokument som behandlas just nu, och en sammanfattning när allt är klart - inklusive om något enstaka dokument skulle misslyckas utan att det stoppar resten. Statusen försvinner inte om man laddar om sidan eller navigerar bort och tillbaka. Under en verklig testkörning mot riktiga, väntande dokument upptäcktes och åtgärdades två risker innan de kunde orsaka problem i skarp drift: dels kunde en enskild långsam eller icke-svarande extern webbadress i teorin frysa hela importkön för gott, dels kunde en omstart av systemet av misstag lämna en körning "hängande" på ett sätt som blockerat alla framtida importer - båda nu skyddade mot.',
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 116,
  },
  {
    id: "BRF-054",
    date: "2026-08-27",
    title:
      "Automatiserade godkännandet av de mest uppenbara nya föreningarna - och lämnar bara avvikelserna kvar att titta på",
    summary:
      'När en hel kommun läses in för första gången kan det dyka upp hundratals nya, ännu okända föreningar att ta ställning till - trots att de allra flesta av dem redan är starkt bekräftade (rätt organisationsnummer, bekräftade av Bolagsverket som en riktig bostadsrättsförening, ingen motstridig uppgift). Att klicka "Godkänn" på var och en manuellt gav inget egentligt mervärde. Nu kan systemet självt räkna ut vilka kandidater som klarar alla kontroller och räknas som säkra, visa en tydlig sammanfattning av hur många det gäller och varifrån de kommer, och - efter en bekräftelse - godkänna och lägga till dem alla i en enda körning med synlig status under tiden. De kandidater som INTE är lika säkra (t.ex. sådana som bara hittats i den kompletterande katalogen SvenskBRF men aldrig bekräftats av det officiella företagsregistret, eller som har en motstridig uppgift) rörs aldrig automatiskt, utan lämnas kvar för vanlig manuell granskning precis som idag. Ingenting skapas förrän en människa uttryckligen bekräftat - och även då kontrollerar systemet varje förening en gång till precis innan den läggs till, ifall något hunnit ändras under tiden. Testat mot en verklig kommun (Mölndal): av 184 väntande föreningar bedömdes 129 (sju av tio) som säkra nog för automatiskt godkännande, medan 55 korrekt flaggades för fortsatt manuell granskning. Funktionen kördes sedan skarpt mot just dessa 129 föreningar - samtliga godkändes och lades till korrekt, utan en enda dubblett eller felaktig träff, och Mölndals register växte från 29 till 158 föreningar på fem sekunder.',
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 117,
  },
  {
    id: "BRF-055",
    date: "2026-08-27",
    title:
      "Utredde varför nästan hälften av de kompletterande fynden saknades i det officiella registret - och hittade en överraskande förklaring",
    summary:
      'Efter den skarpa körningen ovan återstod 52 föreningar som bara hittats i den kompletterande katalogen SvenskBRF, aldrig i det officiella företagsregistret SCB - och som därför medvetet INTE godkändes automatiskt. Den här utredningen grävde i samtliga 52, en och en, för att förstå varför. Två föreningar som sedan tidigare redan bekräftats vara helt äkta, existerande Mölndalsföreningar användes som facit - och det visade sig att BÅDA dessa kända, äkta föreningar delade en och samma, tidigare obemärkta egenskap hos en officiell datakälla: en flagga som ser ut som "inte aktiv" men som i praktiken bara betyder att föreningen inte nyligen rapporterat vissa uppgifter till myndigheterna - inte att den inte finns. Mer än hälften (27 av 52) av de kvarvarande föreningarna delar exakt samma, oskyldiga flagga som de två redan bekräftade fallen - en stark indikation på att en betydande andel av dem faktiskt är riktiga, aktiva Mölndalsföreningar som det officiella registret av tekniska skäl missar, snarare än fel eller dubbletter. Andra genomlystes och visade sig sannolikt tillhöra Göteborg istället (bland annat två som själva heter "...i Göteborg" i sitt namn). Utredningen ledde till en tydlig, sifferbaserad indelning i flera kategorier - men ingen ny automatisk godkännande-regel infördes; det beslutet tas separat, med detta underlag som grund. Ingen förening rördes eller godkändes under utredningen.',
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 118,
  },
  {
    id: "BRF-055B",
    date: "2026-08-27",
    title:
      "Bekräftade konkret varför en tredjedel av de saknade föreningarna faktiskt hör hemma i en annan kommun",
    summary:
      "Byggde vidare på föregående sprints upptäckt genom att gå ett steg längre: i stället för att bara gissa varför föreningar saknades i det officiella registret hämtades de faktiska källsidorna och kontrollerades mot flera andra kommuners egna register. Resultatet blev tydligt - av de 52 kvarvarande föreningarna visade det sig att 9 stycken faktiskt är korrekt registrerade i en helt annan kommun (oftast Göteborg), medan 21 stycken kunde bekräftas höra till Mölndal med stark säkerhet. Ett mindre, bakomliggande fel i katalogläsningen hittades och rättades så att liknande felaktiga poster aldrig kan uppstå igen. Ingen ny förening godkändes under arbetet - hela sprinten var en kontroll- och förberedelseinsats inför ett kommande beslut.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 119,
  },
  {
    id: "BRF-056",
    date: "2026-08-27",
    title:
      "Öppnade en säker, extra väg in i registret för föreningar som det officiella registret missar - men bara när kopplingen till kommunen är dubbelkontrollerad",
    summary:
      "Byggde vidare på de senaste två sprintarnas utredningsarbete genom att faktiskt koppla på en ny, försiktig regel: en förening som saknas i det officiella registret men vars koppling till rätt kommun redan dubbelkontrollerats kan nu markeras som säker att lägga till - som ett komplement till den vanliga, redan etablerade vägen. Funktionen kördes sedan skarpt mot just dessa 21 Mölndals-föreningar - samtliga godkändes och lades till korrekt på under en sekund, utan en enda dubblett, och Mölndals register växte från 158 till 179 föreningar. De återstående 34 kandidaterna (osäker kommunkoppling eller källfel) lämnades helt orörda för fortsatt manuell granskning.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 120,
  },

  {
    id: "BRF-057",
    date: "2026-08-27",
    title:
      "Utökade den beprövade sökmotorn till Göteborg och Partille - och hittade över 1400 nya, säkra kandidater",
    summary:
      "Samma sök- och kontrollflöde som redan bevisat sig i Mölndal kördes nu skarpt mot Göteborg (som aldrig sökts igenom tidigare) och Partille. Göteborg gav över 2270 nya kandidater att granska, Partille ytterligare ett tiotal. Av dessa bedömdes automatiskt 1411 respektive 35 som tillräckligt säkra för att kunna läggas till utan manuell dubbelkontroll - men inget lades faktiskt till denna gång, allt stannade vid en färdig, granskningsbar lista i väntan på ett separat beslut om att gå vidare. Sökningens förloppsvisning förbättrades samtidigt så att man nu kan se exakt vilken förening som kontrolleras just då, inte bara vilket steg processen befinner sig i.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 121,
  },

  {
    id: "BRF-057A",
    date: "2026-08-27",
    title:
      "Genomförde den skarpa körningen - över 1400 nya föreningar tillagda i Göteborg och Partille",
    summary:
      "Föregående sprints färdiga, granskningsbara lista (1446 säkra kandidater) godkändes nu faktiskt, i två steg: först Partille i sin helhet, kontrollerat grundligt, och därefter - först när Partille var bekräftat helt korrekt - Göteborg. Samtliga 35 Partille-kandidater och samtliga 1411 Göteborgs-kandidater lades till felfritt, utan en enda avvisning eller dubblett. En stickprovskontroll av 15 slumpmässigt utvalda föreningar bekräftade att varje ny post korrekt kan spåras tillbaka till sin ursprungliga källa. De redan tidigare identifierade, medvetet ej godkända kandidaterna (824 stycken) rördes inte alls, precis som avsett. Under den avslutande kontrollen upptäcktes att datorns hårddisk var helt full - ett maskinproblem utanför själva föreningsdatan, som inte påverkade det redan genomförda arbetet men som behöver åtgärdas innan nästa utvecklingspass.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 122,
  },

  {
    id: "BRF-058",
    date: "2026-08-28",
    title:
      "Testkörde hela berikningskedjan skarpt på 30 föreningar - och fick ett ärligt facit inför en större körning",
    summary:
      "Efter att över 1400 nya föreningar lagts till i förra sprinten var det dags att pröva att faktiskt hitta webbplatser, årsredovisningar och TV/bredbandsinformation åt dem - inte bara lägga till fler föreningar i registret. Ett noggrant utvalt test om 30 föreningar (utan någon som helst information sedan tidigare) kördes genom hela den riktiga sökkedjan, till en kostnad av mindre än 5 kronor. Resultatet var lärorikt: av 30 föreningar gick det att hitta en korrekt, användbar årsredovisning för exakt 1 - för den föreningen fungerade sedan allt automatiskt hela vägen, från nedladdning till text, TV/bredbandskostnader och styrelsemedlemmar. Två sökträffar som såg lovande ut visade sig vid närmare granskning vara felaktiga (fel dokument respektive fel webbplats) och sorterades korrekt bort innan de kunde nå riktig data - systemets granskningssteg fungerade precis som det ska. En liten lucka i listan över sajter som aldrig ska räknas som en förenings egen webbplats hittades och tätades. Det viktigaste resultatet är dock en tydlig rekommendation: innan en stor körning över alla drygt 1800 föreningar görs behöver en tydlig förloppsvisning byggas, så att man kan följa vad som händer - annars blir en sådan körning en flera timmar lång, osynlig väntan.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 123,
  },
  {
    id: "BRF-059",
    date: "2026-08-28",
    title:
      "Byggde en riktig förloppsvisning för berikningen - och hittade/fixade två konkreta buggar på vägen",
    summary:
      "Förra sprintens mest efterfrågade förbättring - en sida där man faktiskt kan se vad som händer under en berikningskörning, med tydliga steg, en räknare för hur många föreningar som är klara, och en löpande kostnadssiffra - finns nu på plats. Under arbetet upptäcktes och åtgärdades två konkreta, verkliga fel: dels ett fall där ett dokument som egentligen var föreningens stadgar hade felaktigt kunnat märkas som en årsredovisning - nu spärrat med två permanenta tester som ser till att det aldrig händer igen utan att förstöra fall som faktiskt fungerar korrekt. Dels en bugg i den nya körningslogiken själv, som (under sprintens egen provkörning på tio föreningar) tyst hoppade över några föreningar i de sista stegen - hittad och fixad innan den hann påverka något på riktigt. Samtidigt kopplades en ny, pålitlig källa in: svenskbrf.se visade sig ha riktiga, nedladdningsbara årsredovisningar strukturerade per år för varje förening - något som omedelbart gav träff och hämtade fyra nya, äkta årsredovisningar under sprintens provkörning. Slutligen fick en tidigare färdigbyggd men aldrig ihopkopplad funktion (analys av nyckeltal och förvaltare ur årsredovisningar) äntligen en egen, användbar väg in i systemet. Allt kördes och verifierades på tio noggrant utvalda föreningar - ingen stor körning över hela registret gjordes ännu, det kommer i en kommande sprint.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 124,
  },
  {
    id: "BRF-060",
    date: "2026-08-29",
    title:
      "Såg till att en upprepad körning aldrig betalar för samma sökning två gånger - och testade allt på 50 riktiga föreningar",
    summary:
      "Förra sprintens enda kvarstående brist - att en omkörning av samma föreningar kunde spendera sökbudget på nytt trots att svaret redan var känt - är nu åtgärdad: identiska sökningar återanvänds nu i upp till ett dygn innan de görs om, med ett säkert låssystem som fungerar även om servern skulle starta om mitt i arbetet. Detta testades sedan på riktigt genom en pilot på 50 noggrant utvalda föreningar, körd genom den nya körningsmotorn. Under själva piloten upptäcktes och åtgärdades två skarpa problem: dels fastnade körningen i flera minuter på en enskild förening utan att kunna gå vidare - ett skydd mot att en enskild förening någonsin ska kunna frysa en hel körning byggdes in. Dels upptäcktes att den nya källan (svenskbrf.se) kördes för snabbt utan hänsyn, vilket åtgärdades. Servern råkade dessutom starta om oväntat två gånger mitt under piloten (av skäl utanför själva koden) - och återhämtningsmekanismen från föregående sprint visade sig fungera perfekt i skarpt läge, utan att en enda dubblett skapades. Resultatet av piloten var mycket positivt: föreningar med minst en årsredovisning gick från 4 till 35 av 50, med en stickprovskontroll som visade 100 procents träffsäkerhet på vilken förening varje dokument faktiskt tillhörde. Ett mindre kvalitetsproblem hittades också i TV/bredbandssökningen (en digital signeringsstämpel som av misstag tolkades som bredbandsinformation) - inte åtgärdat än, men upptäckt och dokumenterat. Total kostnad för hela piloten, trots de två avbrotten: bara drygt fem kronor.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 125,
  },
  {
    id: "BRF-061",
    date: "2026-08-29",
    title:
      "Rättade ett falsklarm i bredbandssökningen och testade en dubbelt så stor körning på 100 föreningar",
    summary:
      "Det digitala-signeringsstämpel-problemet som upptäcktes förra sprinten (en BankID-signatur som av misstag tolkades som bredbandsinformation) är nu åtgärdat, med flera nya permanenta tester som säkerställer att det aldrig kommer tillbaka - samtidigt som riktiga bredbandsomnämnanden fortsätter att hittas som vanligt. Körningsmotorn gjordes också snabbare genom att låta två föreningar sökas parallellt istället för en i taget - en riktig tidsmätning mot den faktiska källan visade en tydlig, mätbar tidsvinst utan någon ökad felrisk. Under arbetet upptäcktes dessutom att förra sprintens rapporterade sökträffsiffra för den betalda sökkällan (Brave) faktiskt var felaktig - den verkliga siffran var betydligt lägre, vilket stärker slutsatsen att den källan ger begränsat värde och bör användas mer sparsamt. En pilot på 100 föreningar (dubbelt så många som förra sprinten) genomfördes genom körningsmotorn, men krävde sex försök innan ett gick hela vägen: ett berodde på ett eget misstag (en kodändring gjord medan en körning pågick), och fyra berodde på ett återkommande men ännu olöst mönster där textutläsningen ur skannade dokument fick servern att starta om oväntat efter en stund. En riktad felsökning visade att inget enskilt dokument var boven - samtliga kvarvarande dokument kördes klart, ett i taget, utan problem - vilket pekar mot att det är den samlade belastningen över en hel körning, inte ett specifikt dokument, som är den bakomliggande orsaken. Ingen data gick förlorad i något av de sex försöken. Kvalitetskontrollen av de nya dokumenten visade 100 procents träffsäkerhet, men bredbandsfynden hade fortfarande en något för hög felandel (av en helt ny, tidigare ej upptäckt orsak - inte samma som förra sprintens signaturproblem). Slutsatsen är därför att ingen ännu större körning bör göras förrän både textutläsningsproblemet och den nya felkällan i bredbandssökningen är åtgärdade.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 126,
  },
  {
    id: "BRF-062",
    date: "2026-08-29",
    title:
      "Löste de två kvarstående problemen från förra sprinten - nu kan en större körning övervägas",
    summary:
      "Förra sprintens två öppna frågor är nu utredda och åtgärdade. Det oväntade avstannandet under textutläsning visade sig - efter en noggrann, isolerad felsökning där varenda dokument kördes om flera gånger utan att något enda orsakade problem på egen hand - bero på att programmet höll hela dokumentets bilder i minnet samtidigt istället för en sida i taget. Detta är nu ändrat till att hantera en sida åt gången, vilket håller minnesanvändningen nere oavsett hur stort dokumentet är. Fixen bekräftades fungera på riktigt genom en kontrollerad körning på 15 föreningar genom den faktiska körningsmotorn, som gick igenom helt utan avbrott på första försöket. Den kvarstående, något för höga felandelen i bredbandssökningen visade sig bero på ett nytt, tidigare inte upptäckt mönster: korta, kraftigt förvanskade textklumpar från dålig skanningskvalitet där bokstäverna 'TV' råkade dyka upp isolerat. Sökningen kräver nu ett sammanhang runt ett sådant ensamt 'TV' för att räkna det som ett träff - en färsk kontrollmätning på 55 slumpmässiga fynd gav 100 procents träffsäkerhet, upp från 90 procent förra sprinten, utan att några riktiga bredbandsomnämnanden missades. Med båda problemen lösta och bekräftade kan en större körning nu övervägas i en kommande sprint. Under sprintens eget testarbete upptäcktes dessutom en ny, oberoende brist i ett redan befintligt test (relaterat till fritextsökning i dokument) - inte kopplad till det som åtgärdades denna gång, men flaggad för en framtida, avgränsad utredning istället för att tystas ner.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 127,
  },
  {
    id: "BRF-062A",
    date: "2026-08-29",
    title: "Rättade det sista testet innan en större körning kan starta",
    summary:
      "Den enda kvarstående, oförklarade testbristen från förra sprinten är nu utredd och löst - den handlade om sökningen i uppladdade dokument, inte om textutläsningen eller bredbandssökningen. Det visade sig att det INTE var ett fel i själva sökfunktionen: sökningen fungerar precis som den ska och letar över samtliga föreningars dokument samtidigt, rankat efter relevans. Men efter flera sprintars verkliga import av riktiga årsredovisningar finns numera så många dokument som legitimt nämner det vanliga leverantörsnamnet som testet letade efter, att testets egen lilla, konstgjorda testfil trängdes ut ur de tio bästa träffarna - inte på grund av ett fel, utan för att den delade databasen helt enkelt växt sig för stor för testets ursprungliga antagande. Lösningen blev att lägga till en liten, valfri möjlighet att begränsa en sökning till en enskild förening (utan att ändra hur en vanlig, obegränsad sökning fungerar för alla andra), och låta testet använda den för sin egen, isolerade kontroll. Ett nytt test lades också till som bevisar att den nya begränsningsmöjligheten fungerar oberoende av hur mycket annan data som finns. Hela testsviten (nu 2099 tester) är grön två gånger i rad, och en större körning kan därmed nu inledas i en kommande sprint.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 128,
  },
  {
    id: "BRF-063",
    date: "2026-08-29",
    title:
      "Testade en 150 föreningar stor körning - snabbare och mer träffsäker än föregående, en och en halv gången så stora pilot",
    summary:
      "Med förra sprintarnas två blockerande problem lösta genomfördes nu en betydligt större, kontrollerad testkörning: 150 föreningar (upp från 100 föregående gång), varav 15 medvetet återanvända från tidigare körningar för att kontrollera att en omkörning inte skapar dubbletter. Körningen gick igenom helt utan avbrott på första försöket, och tog dessutom KORTARE tid än föregående, mindre körning - minnesanvändningen höll sig stabil genom hela processen precis som väntat efter förra sprintens fix. Kvalitetskontrollen av både de 63 nya bredbandsfynden och de 41 nya årsredovisningarna gav 100 procents träffsäkerhet. Den betalda sökkällan (Brave) gav dock, trots sin kostnad, exakt noll nya användbara resultat den här gången - ytterligare ett bevis på att den källan bör användas sparsamt. Kontrollen av de 15 återanvända föreningarna bekräftade att inga nya dokument eller dubbletter skapades av misstag - med ETT undantag: en tidigare okänd brist upptäcktes där en förening som redan bearbetats tidigare kunde få samma bredbandsomnämnande sparat en andra gång om sidans text råkat läsas om med en liten formateringsskillnad (radbrytning istället för mellanslag, utan att det faktiska innehållet ändrats). Detta är nu åtgärdat så att det inte kan hända igen framöver, även om ett fåtal redan existerande dubbletter (sedan tidigare sprintar) lämnades orörda. En andra, mindre brist hittades också och åtgärdades: en extern företagskatalogsida hade felaktigt bedömts vara en förenings egen hemsida (den skrevs dock aldrig in som sådan, tack vare den befintliga granskningsspärren) - katalogens webbadress är nu tillagd på listan över adresser som aldrig ska räknas som en riktig hemsida. Slutsatsen är att systemet nu är redo för en ännu större körning i en kommande sprint.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 129,
  },
  {
    id: "BRF-064-DEL1",
    date: "2026-08-30",
    title:
      "Tre krascher under en större testkörning ledde till en grundlig felsökning - och tre riktiga, oupptäckta buggar hittades och fixades på vägen",
    summary:
      "Ett försök att köra en dubbelt så stor testkörning som tidigare (300 föreningar) kraschade tre gånger i rad, alltid efter ungefär en timmes sammanhängande, tung textutläsning. Istället för att gissa sig fram genomfördes en grundlig, stegvis felsökning som först uteslöt flera troliga förklaringar (inget mönster kopplat till klockslag, ingen läckande minnesanvändning, inget fel i själva textutläsningskoden) innan den verkliga boven hittades: utvecklingsservern som normalt används för löpande utveckling visade sig genom en direkt jämförelse vara olämplig för långa, tunga körningar - en identisk arbetsbelastning kördes istället framgångsrikt i över 79 minuter utan avbrott när den kördes på det sätt som är avsett för produktion. Under samma felsökning hittades och fixades dessutom tre helt separata, verkliga buggar: dels ett tekniskt fel som gjorde att vissa skannade dokumentsidor kunde bli helt tomma efter textutläsning trots att de var fullt läsbara (tre tidigare drabbade dokument återställdes direkt, och ytterligare 24 äldre, tidigare drabbade dokument återfanns och reparerades utan att behöva laddas ner på nytt), dels en lucka där ett dokument vars fil av misstag saknades i lagringen kunde ge ett otydligt tekniskt felmeddelande istället för ett tydligt, begripligt sådant, dels en saknad återhämtningsmekanism för avbrutna textutläsningsförsök. Slutligen upptäcktes att den betalda sökkällan (Brave) under en period faktiskt var helt avstängd av leverantören på grund av ett kontoproblem - vilket innebär att förra sprintens slutsats om att sökkällan gav noll värde måste korrigeras, siffran mätte i praktiken ett betalningsfel, inte sökkällans faktiska nytta. Ett nytt skydd byggdes samtidigt in som automatiskt stänger av vidare sökförsök resten av en körning så fort ett sådant kontofel upptäcks, så att en framtida betalningsstörning aldrig igen kan orsaka hundratals meningslösa, kostsamma försök i rad. Ett avslutande, noggrant övervakat uthållighetstest genomfördes sedan i små, tydliga steg (66 riktiga dokument bearbetade i följd under 76 sammanhängande minuter): samma server-process höll sig helt stabil hela vägen, även förbi den tidpunkt där den gamla utvecklingsservern brukade krascha, utan ett enda fel. Själva 300-förenings-körningen har ÄNNU INTE genomförts - den kräver nu ett eget, separat beslut om att gå vidare.",
    status: "IN_PROGRESS",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 130,
  },
  {
    id: "BRF-066",
    date: "2026-08-31",
    title:
      "Föreningens egen hemsida kontrolleras nu alltid för en nyare årsredovisning - även om en äldre redan hittats någon annanstans",
    summary:
      "En verklig förening (Brf 2-rumsstandard) hade bara en årsredovisning från 2015 registrerad, trots att föreningens egen hemsida faktiskt hade en betydligt färskare (2023). Orsaken visade sig vara att systemet, så fort DET FANNS en årsredovisning alls - oavsett hur gammal - hoppade över att besöka föreningens hemsida överhuvudtaget. Detta är nu ändrat: hemsidan kontrolleras alltid för en nyare årsredovisning, oavsett vad som redan hittats via andra källor. En andra, näraliggande brist hittades och åtgärdades samtidigt: i ett fall hade en extern katalogsida av misstag blivit sparad som föreningens 'egna hemsida' tidigare, vilket hade fått den riktiga sökningen att titta på fel sida - detta upptäcks och kringgås nu automatiskt. Fixen bekräftades fungera mot riktig data: en av kontrollföreningarna (Brf Täckdiket 4) fick automatiskt sin nya årsredovisning för 2025 hittad och importerad, upp från 2020. För själva ursprungsföreningen (Brf 2-rumsstandard) hittades den nyare årsredovisningen också - men landade medvetet i en manuell granskningskö istället för att godkännas automatiskt, eftersom identiteten inte kunde bekräftas med tillräckligt hög säkerhet. Hela testsviten (2146 tester) är grön.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 131,
  },
  {
    id: "BRF-067",
    date: "2026-08-31",
    title:
      'Upptäcker nu årsredovisningar och andra dokument som ligger bakom nedladdningslänkar utan ".pdf" i webbadressen',
    summary:
      'Under förra sprintens kontroll mot riktiga föreningshemsidor upptäcktes att en välkänd förenings (HSB Brf Lustgården) nedladdningslänk för årsredovisningen INTE innehöll ".pdf" i själva webbadressen (ett vanligt mönster hos vissa hemsidesystem) - systemet kände då inte igen filen som ett dokument alls och hoppade tyst över den. Detta är nu löst: systemet undersöker numera vilken typ av fil servern faktiskt skickar tillbaka, inte bara hur webbadressen ser ut, och känner igen en verklig PDF-fil även utan ".pdf" i länken. Under den egna kontrollen mot riktiga hemsidor hittades och löstes dessutom en helt ny, oväntad brist: den riktiga årsredovisningen visade sig vara större (5,5 MB) än vad den nya kontrollen var förberedd på, vilket fick den att av misstag ge upp för tidigt - löst genom att bara läsa en liten bit av filen (headers och några enstaka bytes) när det ändå bara behövs för att avgöra filtypen, den fullständiga filen hämtas som vanligt först när dokumentet faktiskt importeras. Verifiering mot fem riktiga föreningshemsidor visade: två fungerade helt oförändrat som tidigare, en hade en trasig/nedlagd länk (upptäckt men inte automatiskt ändrat), och den ursprungliga Lustgården-länken bekräftades nu ge rätt filtyp och innehåll - en sista, fullständig kontroll blev dock avbruten av att hemsidan tillfälligt nekade fler förfrågningar efter upprepade tester, vilket medvetet inte kördes om direkt. Hela testsviten (2155 tester, 9 nya) är grön.',
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 132,
  },
  {
    id: "BRF-068",
    date: "2026-09-01",
    title:
      "Kartlade och kontrollerade kvaliteten på föreningarnas hemsidor - hittade att var femte redan registrerad adress är död",
    summary:
      "Innan nästa stora körning gjordes en genomgång av alla föreningars registrerade hemsidor: bara 4 procent av föreningarna (74 av 1831) har en registrerad hemsida alls. En riktig kontroll av samtliga dessa 62 unika webbadresser visade att nästan var femte (12 stycken) inte längre fungerar - antingen helt nedlagda, flyttade utan vidarebefordran, eller bara tillfälligt otillgängliga. Ingenting togs bort automatiskt, men nu syns problemet svart på vitt. Skyddet mot att en extern katalog- eller mäklarsida av misstag räknas som en förenings egen hemsida utökades med tre nya, verkliga fynd (en mäklarkedja samt två generiska molnlagringstjänster). En ny funktion byggdes som kan gissa en förenings hemsida utifrån dokument som redan hittats där (utan att det kostar något i nya sökningar) och sedan kontrollera den gissningen mot samma regler som används för nya fynd - testad på riktigt mot 15 väntande förslag gav den rätt bedömning i samtliga 15 fall. För huvudexemplet från de senaste sprintarna (föreningen vars hemsida tidigare missades helt) kunde systemet nu på egen hand räkna ut den troliga rätta webbadressen utan någon manuell gissning - men eftersom just den sidan aldrig nämner föreningens organisationsnummer i klartext stannade bedömningen på 'skicka till mänsklig granskning', inte ett automatiskt godkännande. En separat kontroll visade dock att SJÄLVA sökningen efter årsredovisningar skulle fungera perfekt så snart en människa bekräftat adressen. Under förberedelserna hittades och städades även bort 13 påhittade testposter som av misstag blivit kvar i databasen sedan ett tidigare avbrutet testkörningsförsök (inget med riktiga föreningar att göra) - efter att detta godkänts.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 133,
  },
  {
    id: "BRF-069",
    date: "2026-09-01",
    title:
      "Byggde en granskningssida där en människa säkert kan godkänna föreslagna hemsidor - och hittade sex nya, förvånande falska träffar under tiden",
    summary:
      "Förra sprinten kunde systemet hitta och bedöma föreslagna hemsidor åt föreningar, men det fanns fortfarande inget säkert sätt för en människa att faktiskt GODKÄNNA ett förslag och få det sparat. Det finns nu: en ny sida ('Webbplatsgranskning') visar alla väntande förslag i en lista med filter (kommun, säkerhetsgrad, om föreningen redan har en hemsida eller inte), och varje förslag kan öppnas för att se exakt varför systemet bedömer det som det gör - organisationsnummer hittat på sidan, namnet stämmer, adressen stämmer, och så vidare. En förening som redan har en hemsida skrivs ALDRIG över av misstag - användaren måste uttryckligen välja 'Ersätt' om ett nytt förslag ska ta över, annars kan man välja att behålla den gamla. Ett godkännande sparas på ett säkert sätt även om två personer skulle råka klicka samtidigt - ett riktigt test med exakt den situationen bekräftade att bara den ena lyckas, ingen krock uppstår. Under det obligatoriska testet av den nya sidan i en riktig webbläsare (inte bara bakom kulisserna) upptäcktes sex hemsidor som systemet felaktigt trodde kunde vara en förenings egen hemsida, men som i själva verket var företagsuppslagstjänster, en mäklarfirma och ett kommunalt faktureringsverktyg - alla sex kontrollerades manuellt och lades till i listan över sidor som aldrig ska räknas som en riktig hemsida. Ett sjunde, mer oklart fall (en fjällorts-BRF vars hemsida drivs av utvecklaren SkiStar) lämnades medvetet därhän för en människa att avgöra, istället för att systemet skulle gissa. Inga riktiga föreningars hemsidor har ändrats denna sprint - granskningskön väntar nu på att en människa faktiskt går igenom och fattar besluten.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 134,
  },
  {
    id: "BRF-071",
    date: "2026-09-01",
    title:
      "Lät de 85 bekräftade hemsidorna göra nytta på riktigt - hämtade nya årsredovisningar helt gratis",
    summary:
      "De senaste sprintarna har byggt upp och kvalitetssäkrat en lista på 85 föreningar med en bekräftat riktig, egen hemsida. Den här sprinten testade vad den listan faktiskt är värd: kan de föreningarnas egna hemsidor hitta nya, saknade årsredovisningar helt utan att betala för någon sökning? Systemet gick igenom 44 av föreningarna (samtliga med en fungerande hemsida som saknade minst ett av de senaste årens årsredovisningar) i två kontrollerade omgångar - en mindre testomgång på 20 föreningar (inklusive Brf 2-rumsstandard, som tidigare sprintar följt särskilt noga) godkändes innan resten kördes. Resultatet: 27 nya årsredovisningar hittades och importerades, helt gratis (0 kronor i sökkostnad) - men bara 3 av de 44 hemsidorna (ungefär var fjortonde) gav faktiskt något nytt, vilket ger en första, ärlig siffra på hur mycket en bekräftad hemsida verkligen är värd i praktiken. Brf 2-rumsstandard fick alla sina saknade årsredovisningar på en gång, inklusive den allra senaste (2025). Som ett extra steg kördes även den redan befintliga styrelseavläsningen på alla nya och tidigare hittade årsredovisningar för de 44 föreningarna - det gav 183 nya, historiska styrelseposter (väntar på mänsklig granskning innan de räknas som aktuella) och ett femtiotal nya förvaltar- och TV/bredbandsfynd. Ingen extern, betald sökning gjordes eller behövdes - hela sprinten höll sig till att pröva de gratis hemsidor som redan bekräftats. Hela testsviten (2189 tester) är grön.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 135,
  },
  {
    id: "BRF-072",
    date: "2026-09-01",
    title:
      "Utredde var de saknade årsredovisningarna egentligen finns - och hittade ett träffsäkert nytt spår",
    summary:
      "Förra sprinten visade att föreningarnas egna hemsidor bara gav nytt i ungefär vart fjortonde fall. Innan systemet satsar mer tid på samma metod undersöktes därför bredare: av samtliga 1831 föreningar i registret saknar hela 97 procent (1776 stycken) en årsredovisning från något av de senaste fyra åren. Var kan de hittas istället? Ett representativt, slumpmässigt urval på 60 föreningar (spridda över Göteborg, Mölndal och Partille, med och utan hemsida, hos olika förvaltare) kontrollerades mot fyra olika gratiskällor samtidigt. Resultatet var tydligt: den källa som tidigare gett flest dokument totalt (SvenskBRF, en extern katalogsajt) visade sig ge NOLL aktuella dokument av 60 kontrollerade föreningar - allt den hittar är från 2021 eller äldre, en källa som helt enkelt inte uppdaterats med nyare rapporter. En annan källa (förvaltningsbolaget SBC:s kundportal) gav i ett enda fall en guldgruva med tre kritiska, aktuella årsredovisningar - men reglerna för hur sökmotorer får bete sig (robots.txt) förbjuder att faktiskt ladda ner filerna därifrån, så det stannar vid att veta att de finns. Ett litet, kostnadskontrollerat test (20 föreningar, verkligt pris 2,85 kr av en budget på 10 kr) med en riktig sökmotor gav däremot tre helt nya, kontrollerade och bekräftat korrekta aktuella årsredovisningar - den bästa träffsäkerheten av alla metoder som testats hittills. Ett av dessa tre fynd kom dessutom från en oväntad källa: en mäklarsida som hade lagt upp föreningens årsredovisning som bilaga till en lägenhetsförsäljning - ett nytt, lovande spår för framtida sprintar. Slutsatsen: istället för att bygga vidare på källan som redan gett mest (men numera inaktuellt), riktas nästa steg mot riktad sökning, med extra uppmärksamhet på mäklarsidor. Hela testsviten (2189 tester) är fortsatt grön.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 136,
  },
  {
    id: "UI-DATA-FIX-KOMMUNANTAL",
    date: "2026-09-01",
    title:
      "Kommunväljaren visar nu ett riktigt antal föreningar för alla Sveriges 290 kommuner - inte bara de tre man testat mest",
    summary:
      'På sidan där man letar upp nya föreningar visade kommunlistan tidigare bara ett riktigt antal för ett fåtal kommuner (Göteborg, Mölndal, Partille med flera) - övriga 280 visade bara "antal ej hämtat", vilket såg ofärdigt ut. Orsaken var enkel: den siffran hade bara någonsin hämtats för kommuner någon råkat kolla manuellt tidigare. Lösningen återanvände en redan befintlig, snabb och gratis metod (en ren räkneförfrågan, ingen tung datahämtning) och körde den en gång för samtliga 290 kommuner - nu visar HELA listan ett riktigt antal, till exempel "Ale — 62 enligt SCB · 0 i BRF-Portalen" (exakt det tal som efterfrågades). Kommunlistan är dessutom nu sökbar - man kan skriva "göt" och få Göteborg, med fullt stöd för å/ä/ö. Under arbetet fastnade en riktig körning oväntat på Malmö i flera minuter trots att systemet redan hade en inbyggd tidsgräns för enskilda anrop - ett konkret bevis på att en enskild komponents egen tidsgräns inte alltid räcker för att skydda en lång kedja av anrop. En ny, extra säkerhetsspärr per kommun lades till, och en omstart löste den akuta situationen (troligen en tillfällig nätverksstrul, inte ett återkommande fel) - de sista sju kommunerna, inklusive Malmö, klarades sedan av på under tio sekunder. Hela testsviten (2194 tester, 5 nya) är grön.',
    status: "COMPLETED",
    category: "SCB_POPULATION",
    order: 137,
  },
  {
    id: "BRF-072A",
    date: "2026-09-01",
    title:
      "Städade upp granskningskön för föreslagna hemsidor - visar nu bara ärenden som faktiskt behöver ett mänskligt beslut",
    summary:
      "Granskningssidan för föreslagna hemsidor ('Väntar på granskning') visade 27 väntande förslag - men det visade sig att INGET av dem faktiskt behövde granskas: 7 var förslag på en adress föreningen redan hade registrerad (systemet hade helt enkelt hittat sin egen, redan kända uppgift på nytt), och 20 var kända katalog-/uppslagssajter (t.ex. Northdata, Allabrf, en mäklarkedja) som aldrig kan godkännas som en förenings egen hemsida ändå. Båda grupperna är nu bortstädade från den väntande kön (utan att en enda rad raderats - all historik finns kvar, bara markerad med rätt, tydlig status) och kommer inte att dyka upp igen vid framtida sökningar, eftersom systemet nu känner igen båda mönstren direkt när ett nytt förslag hittas. Sidan fick samtidigt tydliga flikar med levande räknare ('Väntar på granskning', 'Godkända', 'Avvisade', 'Katalog/aggregator', 'Alla') istället för en rå filterlista. Under den obligatoriska kontrollen i en riktig webbläsare upptäcktes dessutom en genuin bugg: fliken sa '16 väntande' men visade en tom lista - roten var att listan och räknaren av misstag använt två lite olika sätt att avgöra vad som räknas som 'väntande', vilket nu är rättat så båda alltid stämmer överens. Ett fall lämnas medvetet kvar i kön: 16 HSB-föreningar vars registrerade hemsida redan pekar på hsb.se (en katalogsajt) - det kräver ett separat, framtida beslut om hsb.se ska accepteras som tillräckligt bra eller om en bättre adress ska letas fram manuellt. Ingen förenings hemsida ändrades under sprinten. Hela testsviten (2231 tester, 27 nya) är grön.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 138,
  },
  {
    id: "BRF-072B",
    date: "2026-09-01",
    title:
      "Avgjorde när en förenings sida hos HSB räknas som en riktig hemsida - och löste de 16 sista väntande granskningsärendena",
    summary:
      "Förra sprinten städade bort de flesta onödiga granskningsärenden, men 16 föreningar låg fortfarande kvar och väntade - alla eftersom deras registrerade hemsida låg på hsb.se, en domän systemet av försiktighet aldrig godkänner automatiskt (eftersom hsb.se även innehåller helt generella sidor som inte tillhör någon enskild förening). Vid en noggrann genomgång visade det sig att bara 12 av de 16 faktiskt handlade om detta - de andra 4 var helt vanliga, orelaterade granskningsärenden som lämnades orörda. Varje av de 12 HSB-sidorna besöktes och kontrollerades manuellt: stämmer föreningens namn? Adressen? Finns kontaktuppgifter eller till och med länkar till årsredovisningar? Tio av dem visade sig vara tydliga, riktiga sidor för just den föreningen (två hade till och med föreningens organisationsnummer synligt på sidan, två länkade direkt till styrelseprotokoll eller nämnde en ny årsredovisning) - dessa tio är nu godkända. De sista två gick inte ens att öppna (sidan finns inte längre) och lämnas medvetet kvar för att en människa ska bestämma vad som ska hända härnäst. Viktigt: systemet säger fortfarande nej per automatik till en helt ny, aldrig tidigare kontrollerad hsb.se-sida - bara dessa tio, en och en manuellt granskade och godkända, undantogs. Ingen förenings hemsida ändrades. Granskningskön gick från 16 väntande ärenden till 6 (varav 4 var redan orelaterade och 2 väntar på ett separat beslut). Hela testsviten (2242 tester, 19 nya) är grön.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 139,
  },
  {
    id: "BRF-073",
    date: "2026-09-02",
    title:
      "Testade i större skala om betald sökning lönar sig för att hitta nya årsredovisningar - och fick ett tydligt, lite mindre smickrande svar",
    summary:
      "En tidigare, mindre testkörning (20 föreningar) gav ett lovande resultat: betald sökning hittade en ny, aktuell årsredovisning för var sjunde förening. Frågan den här sprinten var om det höll i sig i större skala - så samma metod kördes nu mot 100 noggrant utvalda föreningar (de som redan konstaterats sakna alla gratis källor) i två steg: först 20 som kontrollerades extra noga innan resten godkändes. Resultatet var tydligare men mindre optimistiskt: bara 4 av 100 föreningar fick en genuint ny, aktuell årsredovisning - en sjundedel av den ursprungliga siffran. Alla fyra nya dokument kontrollerades manuellt mot det faktiska innehållet (inte bara filnamn eller webbadress) och stämde perfekt. Den mest intressanta upptäckten: hälften av de fyra kom från mäklarsidor (Stadshem och Alvhem) som lagt upp föreningens årsredovisning som bilaga till en bostadsannons - exakt samma mönster som upptäcktes förra gången, nu bekräftat en andra gång med en annan mäklare också. Given att kostnaden per nytt dokument (drygt 3 kronor) hamnade högre än vad som räknats som lönsamt, är rekommendationen att INTE skala upp den breda sökningen ytterligare - men väl att undersöka mäklarsidor specifikt i en egen, betydligt mindre och mer riktad uppföljning, eftersom just den delen av resultatet höll sig starkt över båda testomgångarna. Total kostnad för hela 100-föreningars-testet: 13,15 kronor, långt under den beslutade gränsen på 20 kronor. Ingen kod ändrades - hela testsviten (2242 tester) förblev grön.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 140,
  },
  {
    id: "BRF-072C",
    date: "2026-09-02",
    title:
      "Startsidan visar nu hela Sveriges BRF-landskap - och hur stor bit av det BRF-Portalen faktiskt täcker",
    summary:
      "Startsidan har hittills bara visat statistik om de föreningar som redan finns i BRF-Portalen - men aldrig satt det i relation till hur många bostadsrättsföreningar som faktiskt finns i hela Sverige. Det gör den nu: en ny sektion högst upp visar att SCB (Statistiska centralbyrån) räknar med knappt 25 000 aktiva bostadsrättsföreningar i landet, att BRF-Portalen hittills har cirka 1 850 av dem registrerade och verifierade - en täckningsgrad på 7,4 procent - samt en tydlig förklaring att det är helt normalt och förväntat, inte ett tecken på att något är fel. Två nya jämförelsetabeller visar dels vilka kommuner som enligt SCB har flest föreningar totalt (storstäderna, som Portalen ännu inte börjat arbeta med), dels vilka kommuner Portalen faktiskt har kommit längst i (i dagsläget en handfull, med Göteborg som redan nästan helt komplett). Under arbetet upptäcktes en viktig detalj innan något byggdes: en redan existerande siffra längre ner på samma sida råkade bara räkna de kommuner som granskats extra noggrant, vilket hade gett en kraftigt missvisande, alldeles för låg totalsiffra om den återanvänts rakt av - löst genom att i stället hämta samma kompletta källa som redan används på sidan för att leta upp nya föreningar. Hela testsviten (2250 tester, 8 nya) är grön - inklusive ett äldre, sedan tidigare skört test som råkade gå sönder av en helt orelaterad anledning och samtidigt reddes ut.",
    status: "COMPLETED",
    category: "DASHBOARD",
    order: 141,
  },
  {
    id: "BRF-074",
    date: "2026-09-02",
    title:
      "Byggde om systemöversikten till en riktig driftpanel - och hittade tre räknefel på vägen",
    summary:
      "Sidan under 'Dashboard' i menyn visade sedan tidigare en del föråldrad och missvisande information - bland annat en statusstapel som inte längre summerade rätt. Den är nu helt omgjord till en riktig driftöversikt: hur stor andel av Sveriges bostadsrättsföreningar är registrerade, hur många har en aktuell årsredovisning, hur många TV-/bredbandsfynd finns, hur många har en känd hemsida/förvaltare/styrelse, samt en tydlig statuslista för sökmotorn i bakgrunden (senaste körning, eventuella problem). Under arbetet upptäcktes och rättades tre äkta räknefel: nationella totalen visade tidigare bara en bråkdel av det verkliga antalet föreningar i Sverige (samma typ av fel som redan rättades på startsidan för några dagar sedan, nu upptäckt en andra gång på en annan sida och löst på samma sätt); en enskild kommuns siffra kunde visa fel antal registrerade föreningar jämfört med resten av sidan; och täckningsgraden för en kommun kunde av misstag visa över 100 procent på grund av att redan registrerade föreningar råkade räknas dubbelt. Alla tre är nu rättade och kontrollerade mot riktig data (t.ex. Göteborg visar nu korrekt 99,9 procents täckning). En sidoeffekt av granskningen: sju gamla, aldrig avslutade sökkörningar upptäcktes och syns nu tydligt som ett uppmärksammat problem att städa bort i en framtida, separat insats. Ingen förenings- eller dokumentdata ändrades. Hela testsviten (2261 tester, 11 nya) är grön.",
    status: "COMPLETED",
    category: "DASHBOARD",
    order: 142,
  },
  {
    id: "BRF-075",
    date: "2026-09-02",
    title:
      "Städade upp sju gamla, hängande sökkörningar - och rättade tre räknefel i statistiken som förra sprinten flaggade för framtida uppföljning",
    summary:
      "Förra sprinten (BRF-074) hittade och rapporterade ärligt fyra kvarstående problem utan att hinna åtgärda dem - den här sprinten stängde alla fyra. För det första: sju gamla sökkörningar (från flera olika BRF:er) hade fastnat i status 'pågår' i upp till två veckor efter att de av misstag avbrutits av tekniska omstarter - de är nu markerade som avslutade, och ett nytt permanent skydd ser till att det aldrig kan hända igen utan att systemet självt upptäcker och rättar det vid nästa omstart. För det andra: en funktion som en gång tidigare (i BRF-072C) visat sig kunna ge en kraftigt missvisande siffra för 'Sveriges totala antal föreningar' hade av misstag återanvänts på samma sätt en andra gång i en annan del av systemet - bytt namn till något som tydligt beskriver vad den faktiskt mäter, så att misstaget inte kan upprepas en tredje gång. För det tredje: statistiken för hur många unika, ännu inte tillagda föreningar som upptäckts är nu beräknad på ett korrekt sätt som aldrig kan räkna samma förening dubbelt - tidigare kunde en enskild kommuns täckningssiffra av misstag visa över 100 procent av just det skälet. Den nya, korrekta beräkningen visar nu ÄRLIGT när portalen faktiskt ligger före den senaste offentliga statistiken (vilket händer, och är helt normalt) istället för att dölja det bakom ett konstgjort tak på 100 procent. För det fjärde: att skriva in en okänd eller felaktig kommunkod i systemet visade tidigare tyst hela landets siffror istället för ett tydligt felmeddelande - ger nu ett korrekt felsvar direkt. Ingen förenings- eller dokumentdata ändrades. Hela testsviten (2277 tester, 16 nya) är grön.",
    status: "COMPLETED",
    category: "DASHBOARD",
    order: 143,
  },
  {
    id: "BRF-076",
    date: "2026-09-02",
    title:
      "Granskade de 919 upptäckta men aldrig tillagda föreningarna - och fick ett tydligt, ärligt svar: inga är redo ännu, men de flesta är nära",
    summary:
      "Förra sprinten identifierade 919 potentiella nya föreningar som redan upptäckts men ännu inte lagts till i registret. Den här sprinten var en ren, försiktig genomgång (ingenting lades till, inga nya sökningar köptes) för att ta reda på hur många av dem som faktiskt går att lägga till direkt utifrån redan insamlad information. Svaret: noll stycken uppfyller i dagsläget alla säkerhetskrav för att läggas till automatiskt - men hela 869 av de 919 (94 procent) är starka, seriösa kandidater som bara saknar EN specifik sak innan de kan godkännas, oftast en oberoende geografisk kontroll (är föreningen verkligen i rätt kommun?) som aldrig hunnit göras. Den goda nyheten: för 97 procent av dessa 869 finns redan den information som behövs för att göra just den kontrollen lagrad i systemet sedan tidigare - inget nytt, kostsamt sökuppdrag behövs, bara att gå igenom det som redan finns. 49 kandidater visade sig vara felaktiga av olika skäl (redan avslagna, namnförväxlingar, fel kommun) och sorterades bort från vidare granskning. Nästan alla (868 av 919) hör till Göteborg - de andra två redan bearbetade kommunerna (Mölndal, Partille) stod för resten. Ingen ny förening lades till, ingen data ändrades. Hela testsviten (2304 tester, 29 nya) är grön.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 144,
  },
  {
    id: "BRF-077",
    date: "2026-09-02",
    title:
      "Använde redan känd adressinformation för att bekräfta 691 föreningars kommuntillhörighet - men upptäckte samtidigt varför det vore fel att lägga till dem alla på en gång",
    summary:
      "Förra sprinten hittade 869 starka kandidater som bara saknade EN sak för att kunna läggas till: en oberoende bekräftelse av att de verkligen låg i rätt kommun. Den här sprinten gjorde just den kontrollen - men helt utan att köpa någon ny sökning, genom att jämföra en adressuppgift som redan fanns sparad sedan tidigare mot kommunens officiella namn. Resultatet: 691 föreningar kunde bekräftas höra hemma i rätt kommun (mestadels Göteborg), och blev därmed redo att läggas till - en enda avvikelse (motstridiga sparade uppgifter för samma förening) hanterades försiktigt genom att flagga den för mänsklig granskning istället för att gissa. Men precis innan något lades till upptäcktes något viktigt: om alla 691 nya föreningar räknades in skulle Göteborg plötsligt visa 143 procent täckning - alltså fler föreningar än vad den officiella statistiken säger finns. Det är inte ett tecken på att kontrollen gjorts fel (ett stickprov på 30 föreningar visade sig helt korrekt), utan att källan som ursprungligen hittade dessa föreningar tycks innehålla en hel del gamla eller nedlagda föreningar som aldrig sorterats bort. Eftersom det inte finns någon sparad uppgift alls om vilka av dessa som fortfarande är aktiva, beslutades att INTE lägga till några nya föreningar än - först behöver frågan om aktiv/inaktiv lösas. En annan upptäckt under sprinten: ungefär hälften av alla sparade källhänvisningar i databasen visade sig vara kvarlämnade testresultat som ackumulerats under lång tid - inte skadligt, men en stor, redan identifierad städuppgift för en framtida sprint. Ingen förening lades till, ingen befintlig data ändrades. Hela testsviten (2320 tester, 16 nya) är grön.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 145,
  },
  {
    id: "BRF-078",
    date: "2026-09-02",
    title:
      "Kontrollerade om 691 föreningar faktiskt fortfarande finns kvar - och mer än hälften visade sig vara nedlagda för länge sedan",
    summary:
      "Förra sprinten visade att om alla 691 geografiskt bekräftade föreningarna lades till skulle Göteborg plötsligt visa 143 procent täckning - alltså orimligt många. Misstanken var att många av dem inte längre är verksamma föreningar. Den här sprinten testade det, genom att slå upp varenda en (691 stycken) direkt mot Bolagsverkets officiella register - samma typ av kontroll som redan görs rutinmässigt för andra föreningar i systemet. Resultatet bekräftade misstanken tydligt: 377 av de 691 (54 procent) visade sig vara avregistrerade - de allra flesta för att de inte haft någon verksamhet på över tio år, en mindre andel på grund av konkurs eller likvidation. Samtliga sju föreningar i Mölndal var nedlagda, vilket löser den frågan helt. För Göteborg sjönk den orimliga 143-procentssiffran till 120 procent när bara de 313 fortfarande aktiva föreningarna räknades in - en stor förbättring, men fortfarande något för högt för att kunna förklaras fullt ut ännu. Beslutet blev därför att INTE lägga till några föreningar än, utan först förstå varför en mindre, kvarstående avvikelse finns kvar även bland de aktiva. Kontrollen i sig fungerade utmärkt (samtliga 691 uppslag lyckades nästan perfekt, inga tveksamma identitetsträffar). Ingen förening lades till, ingen befintlig data ändrades. Hela testsviten (2337 tester, 17 nya) är grön.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 146,
  },
  {
    id: "BRF-079",
    date: "2026-09-03",
    title:
      "Undersökte varför Göteborgs siffror fortfarande inte stämmer trots att alla nedlagda föreningar sorterats bort - och kunde utesluta nästan alla egna teorier",
    summary:
      "Förra sprinten sänkte den orimliga 143-procentssiffran till 120 procent genom att sortera bort nedlagda föreningar - men en avvikelse fanns kvar. Den här sprinten var en ren utredningssprint (ingenting lades till, inga nya sökningar köptes) som testade fyra tänkbara förklaringar mot redan sparad information: (1) är det dolda dubbletter av föreningar som redan finns i registret? Nej, noll träffar. (2) Har fel typ av organisation (t.ex. ett aktiebolag) råkat klassas som bostadsrättsförening? Nej, samtliga 314 kontrollerade är bekräftat riktiga bostadsrättsföreningar. (3) Är det nyregistrerade föreningar som ännu inte hunnit synas i den officiella statistiken? Nej, den yngsta är 13 år gammal. (4) Är det en kommunförväxling i vår egen bearbetning? Nej, Bolagsverket bekräftar Göteborg för alla. Resultatet: 9 av 10 föreningar (281 av 314) klarar varenda kontroll som kan göras med redan tillgänglig information - men även om bara den allra säkraste delmängden räknades in stannade den hypotetiska täckningen på 118 procent, nästan ingen förbättring alls. Slutsatsen är därför att avvikelsen inte går att förklara med något som redan finns lagrat i systemet - nästa steg måste bli en riktad kontroll mot den officiella källan själv, inte mer intern analys. Under arbetet upptäcktes och rättades även ett eget metodfel (en för lös sökning gav först en felaktig siffra för Mölndal, som efter rättning stämde exakt med förra sprintens resultat). Ingen förening lades till, ingen befintlig data ändrades. Hela testsviten (2370 tester, 33 nya) är grön.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 147,
  },
  {
    id: "BRF-080",
    date: "2026-09-03",
    title:
      "Frågade äntligen SCB direkt - och fick ett definitivt svar på varför Göteborgs siffror inte stämde",
    summary:
      "Förra sprinten uttömde allt som gick att kontrollera med redan sparad information utan att hitta en förklaring. Den här sprinten fick för första gången slå upp varje förening direkt mot SCB, en och en (281 kontroller mot den officiella källan). Svaret blev glasklart: INGEN av de 281 föreningarna som klarat alla interna kontroller finns med i SCB:s Göteborg-siffra - inte för att de är falska eller felaktiga, utan för att SCB använder ett striktare aktivitetskrav (aktuell registrering hos Skatteverket) än vad som hittills kontrollerats (att föreningen inte är avregistrerad hos Bolagsverket). En förening kan alltså vara fullt legitim och existerande utan att räknas med i just den siffran. Ett fåtal (5 stycken) visade sig dessutom höra hemma i en annan kommun enligt SCB (Kungälv, Åre m.fl.) - konkreta, bekräftade exempel på ett mönster som anats sedan tidigare. Sammantaget förklarar detta 100 procent av avvikelsen - första gången en sprint i den här serien fått ett fullständigt svar istället för en delvis kartlagd gåta. Slutsatsen är att fler kontroller inte behövs - nu krävs istället ett medvetet beslut om HUR de två olika, giltiga sätten att räkna föreningar ska hanteras framåt. Ingen förening lades till, ingen befintlig data ändrades (endast de 281 nya SCB-uppslagen sparades som källbelägg, på samma sätt som redan görs för liknande kontroller). Hela testsviten (2390 tester, 27 nya) är grön.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 148,
  },
  {
    id: "BRF-081",
    date: "2026-09-03",
    title:
      "Byggde en ny granskningssida där föreningar som inte räknas hos SCB ändå kan godkännas manuellt - istället för att fastna på att en enda källa säger nej",
    summary:
      "Förra sprinten visade definitivt att SCB och Bolagsverket helt enkelt räknar föreningar på två olika, båda giltiga sätt. Den här sprinten byggde om reglerna för vad som krävs för att en upptäckt förening ska kunna bli en riktig registrering, och en ny sida där det arbetet faktiskt kan göras. Nu delas alla 919 ännu olösta föreningar automatiskt in i tre tydliga grupper: 'redo direkt' (0 just nu - inga har ännu SCB:s bekräftelse), 'kräver en snabb manuell titt' (309 stycken - allt annat ser bra ut, det är bara SCB som av sina egna skäl inte räknar med dem) och 'blockerad' (610 stycken, med en tydlig anledning för varje - nedlagd förening, fel typ av organisation, saknade uppgifter och liknande). Den nya sidan (Promotion-granskning) visar för varje förening EXAKT varför den hamnat där den hamnat, med möjlighet att godkänna, avvisa eller behålla i granskning - ett sådant beslut skapar ALDRIG en registrering direkt, det sparas bara som ett granskningsbeslut inför ett senare steg. Testat live i webbläsaren, siffrorna stämmer exakt. Mölndal och Partille dubbelkollades och är fortfarande, som väntat, helt blockerade (inga aktiva föreningar där). En handfull konkreta exempel hittades där SCB och portalen är oense om VILKEN kommun en förening tillhör (t.ex. några Partille-föreningar som SCB räknar som Göteborg, och tvärtom). Ingen förening registrerades eller ändrades - bara de nya granskningsverktygen byggdes. Hela testsviten (2435 tester, 45 nya) är grön.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 149,
  },
  {
    id: "BRF-082",
    date: "2026-09-03",
    title:
      "Genomförde de första 20 riktiga nya föreningsregistreringarna genom det nya granskningsflödet - noggrant kontrollerat, fem i taget",
    summary:
      "Förra sprinten byggde granskningsflödet och de tre grupperna (redo/kräver en titt/blockerad), men lämnade medvetet den faktiska knappen som skapar en riktig registrering obyggd. Den här sprinten byggde färdigt det sista, mest känsliga steget - och använde det, skarpt, på 20 av de föreningar som redan visat sig hålla måttet vid en manuell granskning. För säkerhets skull gjordes det i två omgångar: fem föreningar först, en fullständig kontroll av alla detaljer (rätt namn, rätt adress, rätt kommun, ingenting dubblerat, historiken bevarad) innan resten (femton till) godkändes att fortsätta. Samtliga 20 gick igenom felfritt - 0 fel, 0 dubbletter. Under arbetet hittades och lagades två egna brister: dels en sällsynt krock som kunde uppstå om två godkännanden råkade ske exakt samtidigt (nu hanteras det säkert istället för att krascha), dels att en tidigare grupp med 25-50 föreningar som saknar en giltig identitetskontroll av misstag hade blivit osynlig i statistiken - nu syns alla 53 av dem tydligt istället för att gömmas bland andra orsaker. Antalet riktiga föreningar i Göteborg gick från 1 572 till 1 592, vilket för första gången gör att portalens siffra faktiskt överstiger den officiella SCB-referensen (101 procent) - precis som väntat, eftersom SCB:s egna kriterier (se förra sprinten) är snävare än verkligheten. Testat direkt i webbläsaren: dashboarden och granskningslistan uppdaterade sig själva automatiskt utan att någon kod behövde justeras för hand. Hela testsviten (2454 tester, 19 nya) är grön.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 150,
  },
  {
    id: "BRF-083",
    date: "2026-09-03",
    title:
      "Skalade upp registreringarna från 20 till 255 och kontrollerade samtidigt en bortglömd grupp på 53 föreningar direkt mot Bolagsverket",
    summary:
      "Förra sprinten testade det nya registreringsflödet försiktigt på 20 föreningar. Den här sprinten kördes samma, redan beprövade flöde i full skala på de återstående 255 föreningarna som klarat en manuell granskning - i mindre, kontrollerade omgångar med en fullständig avstämning efter varje omgång. Samtliga 255 gick igenom felfritt: 0 fel, 0 dubbletter, och en extra kontroll (att av misstag försöka registrera samma förening två gånger) bekräftade att systemet korrekt känner igen en redan genomförd registrering istället för att skapa en dubblett. Under arbetet upptäcktes och rättades ett eget litet räknefel i hur omgångarna delades upp (ingen förening blev fel-registrerad, bara ordningen de kördes i behövde justeras) - fångat och löst innan det hann påverka resultatet. Parallellt kontrollerades en annan, sedan tidigare känd men aldrig undersökt grupp: 53 föreningar som saknat en giltig identitetskontroll hos Bolagsverket. Det visade sig att drygt hälften (27 stycken) redan hade fått ett definitivt svar för länge sedan (inte en bostadsrättsförening) - bara 26 behövde faktiskt kontrolleras på nytt. Samtliga 26 kontrollerades, skarpt, direkt mot Bolagsverket: 25 bekräftades vara riktiga föreningar, 1 visade sig inte vara det. Ingen av dessa 26 registrerades dock som en ny förening i den här sprinten - det var medvetet en ren kontroll, helt skild från registreringsarbetet. Antalet riktiga föreningar i Göteborg gick från 1 592 till 1 847. Testat direkt i webbläsaren: dashboarden och granskningslistan uppdaterade sig själva korrekt, och en av de kvarvarande, ännu okontrollerade föreningarna syns fortfarande tydligt på sin egen plats i listan, precis som den ska. Hela testsviten (2463 tester, 9 nya) är grön.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 151,
  },
  {
    id: "BRF-084",
    date: "2026-09-03",
    title:
      "Rättade en missvisande etikett - 27 föreningar som redan var färdigutredda visades felaktigt som att de fortfarande väntade på kontroll",
    summary:
      "Förra sprinten lämnade en liten, ärligt rapporterad rest: 28 föreningar stod kvar under rubriken 'väntar på källbekräftelse', trots att nästan alla (27 av 28) redan för länge sedan hade fått ett definitivt svar från Bolagsverket - de är helt enkelt inte bostadsrättsföreningar. Grundorsaken var ett litet men betydelsefullt logikfel: systemet skilde inte tillräckligt tydligt mellan 'vi vet ännu inte' och 'vi vet redan, och svaret är nej'. Det är rättat nu - de 27 föreningarna har fått en egen, korrekt och tydlig etikett ('Verifierad som ej bostadsrättsförening') istället för att felaktigt se ut som ett olöst ärende. Ingen förening ändrades i sak, ingen ny extern kontroll gjordes - det handlade uteslutande om att visa redan känd information korrekt. Som en bieffekt av att gå igenom samtliga 28 föreningar en och en (inte ett stickprov) hittades dessutom en helt separat, oväntad sak: en av de 28 var inte en riktig förening alls utan en kvarglömd testpost, och den posten visade sig läcka in på nytt varje gång hela testsviten körs - ett litet, avgränsat städbehov i en annan del av kodbasen, upptäckt men medvetet inte åtgärdat i den här sprinten (det ligger utanför vad sprinten skulle göra) utan tydligt vidarerapporterat. Hela testsviten (2477 tester, 14 nya) är grön.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 152,
  },
  {
    id: "BRF-084A",
    date: "2026-09-03",
    title:
      "Uppdaterade de 199 äldsta föreningarna i registret med aktuella officiella uppgifter från Bolagsverket",
    summary:
      "De allra första 199 föreningarna som lades in i portalen (via den ursprungliga Excel-importen, långt innan systemet automatiskt hämtade uppgifter från Bolagsverket) hade fortfarande sina gamla, ursprungliga grunduppgifter kvar - namn, adress, postnummer, ort. Den här sprinten hämtade aktuell, officiell information för alla 199 direkt från Bolagsverket och uppdaterade det som faktiskt skiljde sig. 193 av 199 fick minst en uppdatering - oftast en formalisering av namnet (t.ex. 'Brf Solglimten' blev 'Bostadsrättsföreningen Solglimten', föreningens fullständiga juridiska namn) och en del adressändringar där föreningen bytt förvaltare eller flyttat sedan importen gjordes. Ett litet, säkert urval (10 föreningar) uppdaterades först och kontrollerades noggrant innan resten (183 till) fick samma behandling. Fyra föreningar hoppades medvetet över eftersom deras interna Riksbyggen-nummer inte alls matchade Bolagsverkets registrerade namn - för olikt för att uppdatera automatiskt, sparat för mänsklig granskning istället för att gissa. Två föreningar visade sig vara avregistrerade hos Bolagsverket (en konkurs, en utan verksamhet på tio år) - dessa lämnades helt orörda i väntan på ett separat beslut om hur de ska hanteras. Den gamla informationen försvinner ingenstans - den finns kvar som historik, det är bara den AKTUELLA, synliga uppgiften som uppdaterats. Antalet föreningar i registret ändrades inte alls (fortfarande exakt samma 2 120) - det här handlade uteslutande om att fräscha upp redan befintlig information, inte lägga till nya. Under arbetet upptäcktes och åtgärdades även en teknisk fallgrop i hur testerna var uppbyggda, som annars hade kunnat trigga en riktig körning mot Bolagsverket av misstag. Hela testsviten (2494 tester, 17 nya) är grön.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 153,
  },
  {
    id: "BRF-084B",
    date: "2026-09-03",
    title:
      "Löste de sista sex undantagen från namnuppdateringen - fyra gamla Riksbyggen-nummer och två avregistrerade föreningar",
    summary:
      "Förra sprinten uppdaterade 193 av 199 äldsta föreningar med aktuella uppgifter från Bolagsverket, men lämnade medvetet sex stycken orörda eftersom de krävde en närmare titt istället för en automatisk uppdatering. Fyra av dem hade ett namn som bara bestod av ett internt Riksbyggen-nummer ('Riksbyggen Brf Göteborgshus 23' och liknande) - helt olikt föreningens riktiga, registrerade namn hos Bolagsverket. Varje enskilt fall kontrollerades noggrant (organisationsnumret är alltid det som avgör identitet, aldrig namnet) innan något ändrades - och i samtliga fyra fall visade det sig vara exakt samma, ofarliga förklaring: ett gammalt internt nummer istället för föreningens riktiga namn, med adressen som ytterligare bekräftelse att allt stämde. Alla fyra fick nu sitt korrekta, officiella namn och sina korrekta adressuppgifter. De sista två föreningarna (Brf Spejaren och Brf Öster om Heden) visade sig vara avregistrerade hos Bolagsverket - den ena i konkurs, den andra utan verksamhet på tio år. Dessa lämnades helt orörda (ingen radering, inga ändringar) eftersom det är ett separat beslut som kräver en bredare princip för hur avregistrerade föreningar ska hanteras i registret framöver - något som nu är kartlagt och förberett men medvetet inte genomfört än. Med detta är ALLA 199 ursprungliga föreningar nu helt genomgångna: 193 uppdaterade tidigare, 4 uppdaterade nu, 2 kända och rapporterade men avsiktligt orörda - inga oklassificerade poster kvarstår. Hela testsviten (2506 tester, 12 nya) är grön.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 154,
  },
  {
    id: "BRF-085",
    date: "2026-09-03",
    title:
      "Hittade en dold förväxlingsrisk mellan två olika källors 'status'-fält - och fastställde att bara 9 procent av registret faktiskt är aktivitetskontrollerat",
    summary:
      "Den här sprinten skulle svara på två frågor: hur systemet bäst skiljer på 'aktiv', 'inaktiv' och 'okänt' bland alla 2 120 föreningar, och vad som egentligen skiljer de sista 34 väntande föreningarna från de som redan godkänts. Det första försöket att räkna aktiva/inaktiva föreningar gav ett larmerande resultat: nästan en tredjedel (694 stycken) såg ut att vara inaktiva. En närmare granskning avslöjade dock att detta var en förväxling, inte en verklig kris - samma tekniska fält används av två helt olika källor för att lagra sin egen statustext, och SCB:s positiva markering 'Är verksam' råkade se ut som en avregistrering när den lästes med Bolagsverkets tolkningsregler. Ingen förening har någonsin blivit felaktigt godkänd på grund av detta (systemet har hela tiden felat åt det säkra hållet - blockerat i onödan, aldrig godkänt fel förening) - men det är en viktig upptäckt som rättades till innan den kunde orsaka missvisande statistik. Med en försiktigare, mer tillförlitlig metod visade det sig att bara drygt 9 procent av hela registret faktiskt har en otvetydig, verifierad aktivitetsstatus - för lågt för att dra breda slutsatser om hur många föreningar som 'egentligen' är aktiva just nu, så ingen sådan bred förändring gjordes. De två redan kända avregistrerade föreningarna (från förra sprinten) fick nu sin officiella status permanent sparad, dubbelbekräftad mot en helt oberoende, äldre datakälla som redan visste samma sak sedan tidigare. Den andra frågan - de 34 väntande föreningarna - visade sig ha ett anmärkningsvärt enhetligt, litet problem: alla 34 är annars helt felfria (rätt identitet, rätt adress, rätt föreningstyp), de saknar bara en specifik kontroll mot SCB:s register. Rekommendationen blev att göra just den riktade kontrollen i en framtida sprint, istället för att sänka kvalitetskraven för att släppa igenom dem. Hela testsviten (2517 tester, 16 nya) är grön.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 155,
  },
  {
    id: "BRF-086",
    date: "2026-09-03",
    title:
      "Täppte till förväxlingsrisken från förra sprinten permanent, och slutförde kontrollen av de 34 väntande föreningarna mot SCB",
    summary:
      "Förra sprinten upptäckte att två olika källor av misstag delar samma tekniska fält för sin statustext, vilket i värsta fall skulle kunna göra att en fullt aktiv förening felaktigt tolkas som avregistrerad. Den här sprinten löste det permanent, men först gjordes en grundlig, fullständig genomgång av HELA registret för att vara helt säker: exakt fyra olika statustexter förekommer i praktiken, och en noggrann historisk kontroll bevisade att ingen enda förening någonsin blivit felaktigt godkänd på grund av förväxlingen tidigare - risken fanns, men slog aldrig igenom i verkligheten. En smal, tydligt avgränsad regel lades till som känner igen just den ena källans positiva markering och behandlar den korrekt (varken 'aktiv' eller 'avregistrerad', bara 'inte kontrollerad av rätt källa än') utan att röra något annat i systemets befintliga bedömningslogik. En kontroll före/efter bekräftade att ändringen inte påverkade en enda av de redan bedömda föreningarna - exakt som väntat. Med den risken permanent stängd kunde sprinten sedan göra det förra sprinten rekommenderade: en riktad kontroll mot SCB:s register för samtliga 34 väntande föreningar. Resultatet blev tydligt och användbart - 32 av 34 fick en förklarad, bekräftad status som höjer dem till samma höga förtroendenivå som redan godkända föreningar, och kontrollen fångade dessutom en genuint felaktig förening (marknadsförd som 'i Kungsbacka' men internt felaktigt registrerad på Göteborg) som nu korrekt stoppas istället för att riskera bli en dubblettregistrering. Ingen förening registrerades i sak i den här sprinten - det var medvetet en ren kontroll- och förberedelseinsats, med en tydlig rekommendation att en framtida, separat sprint kan gå vidare med den faktiska registreringen av de 32.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 156,
  },
  {
    id: "BRF-087A",
    date: "2026-09-03",
    title:
      "Registrerade 32 nya föreningar i Göteborg efter en fullständig, individuell granskning av samtliga",
    summary:
      "Förra sprinten identifierade 32 föreningar som klarade en riktad kontroll mot SCB:s register och därmed nådde den högsta förtroendenivån bland väntande, ännu ej registrerade föreningar. Den här sprinten tog dem hela vägen till en riktig registrering - men först en fullständig, en-och-en genomgång av alla 32 (ingen stickprovskontroll) för att dubbelkolla att ingenting förändrats sedan förra sprintens kontroll. Allt stämde exakt: alla 32 klarade varje krav (rätt identitet, rätt förening, rätt kommun, aktiv hos Bolagsverket, ingen redan existerande registrering). Registreringen gjordes därefter stegvis och försiktigt: fem föreningar först, med en grundlig kontroll direkt efteråt att allt blivit rätt. Samma fem kördes sedan en gång till som ett extra säkerhetstest - systemet kände korrekt igen att de redan var registrerade och skapade inga dubbletter. Därefter registrerades de återstående 27 i två mindre omgångar. Samtliga 32 gick igenom felfritt. Två föreningar som INTE klarade förra sprintens kontroll (en felaktigt marknadsförd under fel kommun, en som SCB helt enkelt saknar uppgifter om) hölls medvetet helt utanför - varken granskade eller registrerade, precis som planerat. Antalet riktiga föreningar i Göteborg gick från 2 120 till 2 152. En efterkontroll av hela databasen bekräftade att ENDAST det som skulle ändras faktiskt ändrades - inga oavsiktliga sidoeffekter i någon annan del av registret. Hela testsviten är grön.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 157,
  },
  {
    id: "BRF-087B",
    date: "2026-09-03",
    title:
      "Kontrollerade aktivitetsstatus för hela registret mot Bolagsverket - täckningen gick från 9 till 100 procent",
    summary:
      "Fram tills nu hade bara en liten del av registret (knappt 1 av 10 föreningar) en säker, verifierad uppgift om huruvida föreningen fortfarande är aktiv eller avregistrerad hos Bolagsverket - resten var helt enkelt okänt. Den här sprinten kontrollerade samtliga återstående 1 952 föreningar, en och en, direkt mot Bolagsverkets register. Arbetet delades upp i tre steg för säkerhets skull: en liten testomgång på 50 föreningar (med representation från alla tre kommuner) som kontrollerades noga innan resten kördes, sedan en mellanomgång på 250, och till sist resterande 1 652 i mindre, hanterbara omgångar. Samtliga 1 952 kontroller lyckades utan ett enda tekniskt fel. Resultatet var tydligt: alla 1 952 visade sig vara aktiva, fullt verksamma föreningar - inga nya avregistrerade föreningar hittades (de två som redan var kända sedan tidigare kvarstår oförändrade). Täckningen för hela registret gick därmed från 9,3 procent till hela 100 procent - varje enskild förening i Göteborg, Mölndal och Partille har nu en verifierad, aktuell aktivitetsstatus. En efterkontroll av hela databasen bekräftade att ingenting annat ändrades - inga nya eller borttagna föreningar, ingen annan del av registret påverkad. Hela testsviten är grön både före och efter. Med den här milstolpen uppnådd är nästa naturliga steg att bygga en tydlig översiktsvy som visar den nya, fullständiga aktivitetsstatusen för hela registret.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 158,
  },
  {
    id: "BRF-088",
    date: "2026-09-03",
    title:
      "Gjorde den nya, fullständiga aktivitetsstatusen synlig på startsidan och byggde en granskningsvy för inaktiva föreningar",
    summary:
      "Förra sprinten kontrollerade hela registret mot Bolagsverket och nådde 100 procents täckning - men den informationen syntes ännu ingenstans i gränssnittet. Den här sprinten åtgärdade det. Dashboarden fick en ny, tydlig sektion ('BRF-register') som visar hur många föreningar som är verifierat aktiva, verifierat inaktiva och hur stor andel av hela registret som faktiskt är kontrollerat - med en enkel förklarande text som gör tydligt att detta är en annan sak än den redan befintliga jämförelsen mot SCB:s referenssiffror (de två måtten blandas aldrig ihop, varken i bakgrunden eller i texten). En ny, enkel granskningssida byggdes också för de föreningar som är verifierat inaktiva - för närvarande två stycken - med förening, organisationsnummer, kommun, Bolagsverkets status och verifieringsdatum. Sidan har medvetet ingen 'ta bort'-funktion av något slag - en inaktiv förening är fortfarande en del av registrets historik, och all tillhörande information (dokument, avtal, styrelsehistorik) finns kvar precis som förut. På varje förenings egen sida syns nu också en diskret, neutral markering om föreningen är inaktiv - aktiva föreningars sidor ser exakt likadana ut som innan. Allt är byggt för att visa verklig, aktuell data - inga hårdkodade siffror någonstans. En viktig brasklapp: webbläsarverktyget som normalt används för att visuellt kontrollera nya sidor var inte tillgängligt under hela den här sprinten, så den slutliga, interaktiva kontrollen i en riktig webbläsare kunde inte göras denna gång - allt annat (att koden fungerar tekniskt korrekt, att data som skickas till sidorna är exakt rätt, att produktionsbygget fungerar felfritt) är däremot grundligt kontrollerat. En sådan visuell slutkontroll rekommenderas så snart verktyget är tillgängligt igen.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 159,
  },
  {
    id: "BRF-089",
    date: "2026-09-03",
    title:
      "Slutförde den visuella kontrollen som saknades förra sprinten - allt visade sig stämma",
    summary:
      "Förra sprinten byggde en ny översikt över föreningarnas aktivitetsstatus men kunde inte göra den sista, viktiga kontrollen: att faktiskt öppna sidorna i en riktig webbläsare och se att allt ser bra ut och fungerar som det ska. Den här sprinten var uteslutande ägnad åt just det - ingen ny funktionalitet byggdes. Varje siffra kontrollerades interaktivt, klick för klick: startsidans nya sektion, alla tre kommunvyerna (inklusive den lite ovanliga men korrekta 119-procentiga täckningssiffran för Göteborg, med sin förklarande text på plats), granskningssidan för inaktiva föreningar (jämförd rad för rad mot den faktiska datan), båda de inaktiva föreningarnas egna sidor, och att vanliga, aktiva föreningars sidor korrekt INTE visar någon markering. Sökfunktionen kontrollerades också - inaktiva föreningar går fortfarande att hitta, precis som tänkt. Allt stämde. Ett tekniskt hinder löstes på vägen (webbläsarverktyget var initialt inte igång - berodde helt enkelt på att webbläsaren inte var startad, ett enkelt, lokalt problem). Under kontrollen upptäcktes dessutom en mindre, redan existerande designsvaghet - vid en ovanlig, smal fönsterbredd klipps siffror i vissa rutor av istället för att radbrytas snyggt. Viktigt att notera: detta fanns redan innan förra sprinten, i en helt annan, oförändrad del av sidan - inte något som introducerades nu. Det lämnades medvetet orört den här gången (för litet och för brett spritt för att fixa i en ren kontrollsprint) men är antecknat som ett bra litet uppdrag för en framtida, avgränsad insats.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 160,
  },
  {
    id: "BRF-090",
    date: "2026-09-03",
    title:
      "Kartlade hur väl vi kan visa varje uppgifts källa - och hittade en dold, redan tillgänglig lösning på en stor lucka",
    summary:
      "Den här sprinten var en ren kartläggning, ingen ny funktion: kan portalen idag svara på VILKEN uppgift vi har, VARIFRÅN den kommer, VILKEN exakt webblänk som användes, och NÄR den hämtades - för varje dokument, varje styrelsemedlem och varje kontaktuppgift? Resultatet för styrelse och kontakter var mycket bättre än väntat: praktiskt taget 100 procent av alla 797 styrelseposter och 289 kontaktuppgifter kan redan idag visa en exakt, spårbar källa - antingen en riktig webblänk eller en exakt sida i ett specifikt dokument. För dokumenten (682 årsredovisningar) gjordes en oväntad upptäckt: det fält som var TÄNKT att bära den exakta käll-länken visade sig stå helt tomt för samtliga dokument, trots att koden som skriver dit faktiskt är korrekt - en gåta som inte gick att lösa med säkerhet utan att göra en skarp testkörning (vilket sprinten inte fick göra). Den riktigt goda nyheten: exakt samma information visade sig ändå finnas kvar, fullständigt bevarad, fast på ett annat, redan befintligt ställe i databasen - för alla 682 dokument går det alltså redan idag att hitta rätt källa, den ligger bara inte där den 'borde'. Som en andra del byggdes och kördes en ny, noggrann analys som avgör om varje årsredovisning troligen är ett äkta digitalt original eller en skannad papperskopia - inte genom att gissa utifrån om det finns text i filen (en skannad kopia kan också få text, via OCR), utan genom att använda systemets egen, redan lagrade uppgift om HUR texten en gång togs fram. Resultat: 27 procent äkta digitala original, 73 procent skannade - med en tydlig, logisk trend att nyare årsredovisningar oftare är digitala original än äldre. Ingenting ändrades i databasen eller användargränssnittet den här gången - sprinten var uteslutande en kartläggning, med en tydlig, konkret rekommendation om nästa steg: en enkel, riskfri komplettering som inte kräver några nya externa uppslag alls.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 161,
  },
  {
    id: "BRF-091",
    date: "2026-09-03",
    title:
      "Fyllde i den saknade källänken för 637 av 682 dokument - och hittade på vägen en allvarlig bugg som kunde radera arbetet i det tysta",
    summary:
      "Förra sprinten upptäckte att fältet som borde visa dokumentens exakta källänk stod tomt, trots att samma information fanns bevarad på ett annat, redan befintligt ställe i databasen. Den här sprinten fyllde faktiskt i det tomma fältet - helt utifrån redan lagrad information, inga nya externa uppslag. Regeln var strikt: en uppgift fylldes bara i om samtliga kända källor för det dokumentet var exakt överens om länken - vid minsta osäkerhet lämnades fältet medvetet tomt istället för att gissa. Resultatet: 637 av 682 dokument (93 procent) fick sin exakta källänk på plats, varav de flesta även fick länken till sidan där länken ursprungligen hittades. De återstående 45 dokumenten hade genuint motstridiga uppgifter (samma årsredovisning hittad två gånger med små skillnader i länktexten) och lämnades medvetet tomma. Alla framtida nya dokument kommer nu automatiskt att få denna information direkt vid import, utan att behöva kompletteras i efterhand. Under sprinten inträffade en allvarlig händelse som togs på störst allvar: efter att arbetet var klart och grundligt kontrollerat, försvann plötsligt alla 637 nyskrivna källänkar spårlöst. En noggrann utredning (som prövade och avfärdade flera felaktiga spår innan den rätta hittades) visade att orsaken var en redan existerande, dold brist i ETT av systemets egna automatiska tester - en städrutin som, helt utan koppling till just den här sprintens arbete, av misstag kunde radera VILKEN SOM HELST nyligen skapad, ännu okopplad källpost i hela den delade utvecklingsdatabasen varje gång hela testsviten kördes, inte bara sina egna testposter. Bristen fixades, och att fixen faktiskt fungerar bekräftades genom att verkligen köra om exakt samma situation som orsakade problemet första gången - inte bara genom att anta att fixen var tillräcklig. Ingen riktig förenings- eller dokumentdata påverkades någonsin - endast det nyss skapade, ännu inte färdigverifierade arbetet försvann tillfälligt, och det återskapades sedan säkert med identiskt resultat. En sådan här dold brist hade kunnat orsaka framtida, svårförklarade dataförluster i helt andra sammanhang om den inte hade upptäckts och åtgärdats nu.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 162,
  },
  {
    id: "BRF-092",
    date: "2026-09-04",
    title:
      "Källänken och äkthetsbedömningen från de senaste sprintarna syns nu faktiskt i gränssnittet",
    summary:
      "De två senaste sprintarna byggde upp mycket värdefull information om varje dokument - varifrån det kom och om det troligen är ett äkta digitalt original eller en inskannad papperskopia - men ingenstans i det faktiska gränssnittet gick det att se den. Den här sprinten åtgärdade det. På varje förenings dokumentlista syns nu, kompakt och läsbart per dokument: om det är en digital originalfil eller en skanning, varifrån det hämtades (med ett begripligt namn som 'SvenskBRF' eller 'Föreningens webbplats' - aldrig ett tekniskt kortnamn), när det senast hämtades, samt två nya knappar för att öppna själva originalfilen och sidan där den en gång hittades - men bara när sådan information faktiskt finns, aldrig en knapp som leder ingenstans. Ett enkelt filter gör det möjligt att snabbt se bara de digitala originalen eller bara de skannade dokumenten för en förening. Startsidans översikt fick också två nya rutor med samma information i sammandrag för hela registret: 184 dokument är bekräftat digitala original, 497 är skannade, och tydliga procentsatser visar hur stor andel av alla dokument som har en spårbar källänk respektive käll-sida. En viktig detalj: dessa täckningssiffror är nu MER exakta (om än något lägre) än de preliminära uppskattningar som visades i föregående sprints interna analys, eftersom de bygger på samma strikta regel som redan gäller för själva källänkarna - hellre visa en ärlig, något lägre siffra än att gissa. Allt kontrollerades genom att faktiskt klicka runt i en riktig webbläsare mot skarp data, inte bara genom automatiska tester. Under arbetet hittades och åtgärdades dessutom två småfel i de nya, egna testerna själva (aldrig i den riktiga funktionaliteten) - upptäckta genom att köra hela testsviten om och om igen tills allt var stabilt grönt tre gånger i rad.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 163,
  },
  {
    id: "BRF-093",
    date: "2026-09-04",
    title:
      "Nu syns även varifrån styrelseuppgifter och kontaktuppgifter kommer ifrån - och en dold risk för trasiga knappar hittades och åtgärdades",
    summary:
      "Samma princip som redan infördes för dokument i föregående sprint - visa varifrån en uppgift kommer, med en riktig länk när en sådan finns - byggdes nu ut till att omfatta styrelseledamöter och kontaktuppgifter också. På varje förenings sida syns nu, diskret under varje styrelseledamots namn och roll: varifrån uppgiften hämtades (t.ex. 'Föreningens webbplats' eller 'Årsredovisning 2025'), när den senast bekräftades, och en klickbar länk till källan - men bara när en sådan verkligen finns, aldrig en knapp som leder ingenstans. Samma sak gäller nu kontaktuppgifter som e-post och telefonnummer. Styrelseuppgifter som kommer från en tidigare importerad årsredovisning återanvänder helt naturligt samma källhantering som redan finns för dokument - ingen dubbelarbete. Under arbetet med att kartlägga exakt hur källinformationen faktiskt lagrades hittades en genuin, tidigare dold risk: för kontaktuppgifter som importerats från SCB:s företagsregister lagras källan internt på ett sätt som INTE är en riktig, klickbar webbadress - och den äldre koden hade i vissa lägen kunnat visa en knapp som pekade dit ändå, vilket hade gett en trasig länk för användaren. Detta upptäcktes och åtgärdades innan det orsakade problem i praktiken, med en generell kontroll som nu skyddar mot precis den här typen av fel för alla källor, inte bara det ena kända fallet. Mitt i sprinten kom också en tilläggsönskan: att visa hur stor andel av varje års årsredovisningar som är digitala original, inte bara totalt utan år för år. Det byggdes in kompakt i startsidans redan befintliga statistikruta, och siffrorna stämde exakt överens med en tidigare, oberoende genomgång - en skön bekräftelse att båda beräkningarna mäter samma sak korrekt. Allt kontrollerades genom att faktiskt öppna fem olika föreningars sidor i en riktig webbläsare och läsa av varje detalj, inklusive det viktiga fallet där en knapp medvetet INTE skulle synas - och det stämde perfekt varje gång. Till skillnad från föregående sprint, som råkade ut för två separata testmissöden på vägen, blev hela testsviten grön redan på första försöket den här gången - ett tecken på att lärdomarna från förra gången faktiskt satte sig.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 164,
  },
  {
    id: "BRF-094",
    date: "2026-09-04",
    title:
      "En grundlig kartläggning av var årsredovisningarna faktiskt saknas - och var nästa insamling bör börja",
    summary:
      "Ingen ny funktionalitet den här gången, utan en ren analyssprint: hur ser täckningen av årsredovisningar egentligen ut, och var ska nästa insamlingsinsats läggas för att ge mest nytta? Resultatet var tydligt och något nedslående i sak, men mycket användbart som underlag: endast 62 av föreningens 2152 registrerade BRF:er (knappt 3 %) har idag minst en årsredovisning från något av de senaste fyra åren (2022-2025) - de allra flesta importerade dokumenten är betydligt äldre. En viktig, konkret slutsats: den källa (SvenskBRF) som gett flest dokument totalt visade sig ge exakt NOLL aktuella (2022-2025) årsredovisningar - all dess volym är historisk. Föreningarnas egna webbplatser gav däremot klart bäst träffsäkerhet för just aktuella dokument. Analysen identifierade också en konkret, kostnadsfri startpunkt för nästa insamlingssprint: 346 föreningar har redan en känd, pålitlig källa (en tidigare fungerande dokumentlänk eller en bekräftad egen webbplats) som kan kontrolleras direkt, helt utan dyr extern sökning. Två mindre databrister hittades och rapporterades (utan att ändras, enligt sprintens strikt läsande uppdrag): två olika, snarlikt namngivna föreningar visade sig av misstag dela exakt samma dokumentfil, och drygt hundra dokument såg ut att möjligen vara dubbletter av varandra. Ett återanvändbart analysverktyg byggdes som kan köras igen senare för att få en uppdaterad lägesbild. Under sprintens verifieringsarbete hittades och städades dessutom bort flera övergivna, dubblerade utvecklarprocesser från tidigare arbetspass - ett rent underhållsfynd utan koppling till själva analysen.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 165,
  },
  {
    id: "BRF-095",
    date: "2026-09-04",
    title:
      "Den första riktade provkörningen mot verifierade föreningswebbplatser - säker, men gav ännu inga nya dokument",
    summary:
      "Efter föregående sprints kartläggning testades strategin i praktiken: 25 utvalda föreningar - alla med en redan känd och bekräftad egen webbplats, alla saknandes en 2025-årsredovisning - genomsöktes verkligen, en efter en, för att se om deras webbplatser faktiskt ger nya, aktuella dokument utan att behöva någon dyr extern sökning. Samtliga säkerhetsspärrar fungerade exakt som avsett genom hela körningen: inget dokument kopplades någonsin till fel förening, ingen extern sökmotor eller SvenskBRF anropades, och tre fynd med för osäker identitet skickades korrekt till manuell granskning istället för att importeras automatiskt - precis den typ av försiktighet föregående sprints upptäckta dubblettrisk motiverade. Det ärliga resultatet: 0 nya årsredovisningar importerades den här gången. Tio av de 25 föreningarnas webbplatser visade sig redan vara kända sedan tidigare (samma dokument hittades igen, korrekt igenkänt som redan importerat - inget dubbelarbete), två blockerades av webbplatsens egna regler för automatiserad hämtning, och resten gav antingen inget matchande dokument alls eller ett fynd för osäkert för att lita på utan mänsklig blick. Ett tydligt, konkret mönster upptäcktes: BRF:er vars webbplatser är knutna till hsb.se blockeras strukturellt även för själva identitetskontrollen, inte bara nedladdningen - vilket förklarar flera av de osäkra fallen. En upprepningskontroll bekräftade att en ny körning mot samma föreningar inte skulle skapa några dubbletter. Slutsatsen är inte att strategin är fel, utan att den behöver kompletteras - antingen med en särskild lösning för de webbplatser som blockerar automatiserad åtkomst, eller genom att vänta till fler föreningar hunnit publicera sina 2025-rapporter.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 166,
  },
  {
    id: "BRF-096A",
    date: "2026-09-04",
    title:
      "Varför visar startsidan färre BRF:er från SCB än vad föreningen faktiskt har registrerat i vissa kommuner? Nu utrett i grunden",
    summary:
      "En återkommande fråga fick äntligen ett grundligt, spårbart svar: startsidan visar att Sverige enligt SCB har ungefär 24 911 bostadsrättsföreningar, men i till exempel Göteborg har BRF-Portalen registrerat FLER verifierat aktiva föreningar (1877) än vad kommunens egen SCB-siffra anger (1574) - en skillnad på nästan 20 %. Är det ett fel? Efter en grundlig spårning genom hela kedjan, från startsidans siffra ner till exakt vilken fråga som ställs till SCB, visade sig svaret vara nej: SCB:s siffra bygger på en snävare definition (samma administrativa 'aktiv hos Skatteverket'-status som används för beskattning), medan BRF-Portalens egen aktivitetskontroll bygger på Bolagsverkets bredare 'inte avregistrerad'-status - två helt legitima men olika sätt att mäta 'aktiv'. Genom att återanvända tidigare arbete (utan en enda ny extern sökning) kunde samtliga 315 tidigare kontrollerade Göteborgs-föreningar förklaras till 100 %: samtliga uteslutna ur SCB:s snävare urval av precis den anledningen, inte på grund av ett fel eller dålig datakvalitet. Slutsatsen: siffran 24 911 stämmer för vad den faktiskt mäter, och startsidans nuvarande text ('BRF enligt SCB') visade sig redan vara korrekt formulerad - ingen ändring behövdes där. En sekundär uppgift om cirka 29 000-40 000 aktiva/registrerade föreningar totalt i Sverige hittades också, men kunde inte bekräftas direkt mot källan och redovisas därför med tydlig reservation.",
    status: "COMPLETED",
    category: "BRF_DISCOVERY",
    order: 167,
  },
  {
    id: "BRF-INFRA-001",
    date: "2026-09-04",
    title:
      "Utvecklarmiljön städad upp för gott: inga fler övergivna bakgrundsprocesser efter en omstart",
    summary:
      "En ren, teknisk underhållssprint utan någon ny funktionalitet för slutanvändaren - men ett problem som gjort utvecklingsarbetet opålitligt löstes permanent. Varje gång utvecklingsmiljön startades om kunde den gamla bakgrundsprocessen (som håller koll på kodändringar) i vissa fall bli kvarlämnad istället för att stängas ordentligt - en sådan glömd process fortsatte sedan leva vidare i det tysta, ibland i över ett dygn, och kunde orsaka förvirrande fel senare. Ett konkret exempel hittades och stängdes under sprinten. Verktygen som startar/stoppar/kontrollerar miljön byggdes om från grunden med en mer robust metod för att alltid hitta och stänga HELA en gammal process korrekt, inte bara en del av den. Två genuina, subtila programmeringsfel hittades och rättades under sprintens egen, ovanligt grundliga testning innan lösningen godkändes. Resultatet verifierades sedan skarpt, upprepade gånger på riktigt: fem omstarter i rad, två samtidiga omstarter (för att medvetet testa ett svårt gränsfall), en riktig ändring-och-återställning av både bakgrund- och webbkoden, samt ett test där en helt annan, oidentifierad process avsiktligt fick blockera en port - i samtliga fall betedde sig systemet korrekt och säkert, och ingen annan applikation på datorn rördes någonsin. Den fullständiga testsviten (över 2600 automatiska tester) och databasens hälsa kontrollerades även efteråt och var oförändrat felfria.",
    status: "COMPLETED",
    category: "GRUNDPLATTFORM",
    order: 168,
  },
  {
    id: "BRF-097",
    date: "2026-09-04",
    title:
      "En gräns för hur gamla årsredovisningar som samlas in - portalen fokuserar nu på de senaste sex åren",
    summary:
      "Tidigare kartläggning visade att en stor del av föreningens redan insamlade årsredovisningar är gamla, och att nya insamlingsförsök ofta hittar samma äldre dokument igen och igen. Innan ytterligare nya källor kopplas på (nästa steg blir att undersöka Booli och mäklarannonser) infördes därför en tydlig, central regel: en årsredovisning samlas bara in som ett fullständigt dokument om dess räkenskapsår ligger inom de senaste sex åren - en gräns som automatiskt flyttas fram ett år i taget, aldrig behöver uppdateras manuellt, och gäller lika oavsett VILKEN källa dokumentet kommer från (webbplats, sökning, eller någon framtida källa) eftersom regeln sitter på EN central plats som allt import faktiskt måste passera. Viktigt: om ett dokuments räkenskapsår av någon anledning är okänt blockeras det ALDRIG av misstag - bara dokument vars ålder är säkert fastställd och bevisligen för gammal stoppas. Lika viktigt: ingenting av det som redan finns i portalen påverkas - samtliga 682 redan insamlade årsredovisningar (däribland 258 som enligt den nya regeln räknas som gamla) lämnades helt orörda, det är bara framtida, nya insamlingsförsök som nu filtreras. En kontroll mot verklig data visade att av de 682 redan importerade dokumenten skulle 341 räknas som aktuella, 258 som för gamla och 83 sakna ett känt räkenskapsår.",
    status: "COMPLETED",
    category: "ARSREDOVISNING_OCR",
    order: 169,
  },
  {
    id: "BRF-098",
    date: "2026-09-04",
    title:
      "Kan mäklarsidor och Booli användas för att hitta årsredovisningar och TV/bredband-information? Nu testat på riktigt",
    summary:
      "En ren undersökningssprint (ingen ny automatisk insamling byggdes) som testade om Booli och nio stora svenska mäklarkedjor kan vara värdefulla kompletterande källor för tre helt olika saker: aktuella årsredovisningar, information om TV/bredband, och allmänna föreningsfakta som lägenhetsantal. Resultatet var tydligt nyanserat - ingen enskild källa vann på alla punkter. Mäklarnas egna objektsidor visade sig, när en lägenhet faktiskt är eller nyligen varit till salu, innehålla förvånansvärt detaljerad och konkret information: exakt vilken leverantör (t.ex. Bahnhof, Tele2, Telia), vilken hastighet, och om kostnaden ingår i avgiften eller tillkommer som ett obligatoriskt tillägg - ett verkligt exempel hittade till och med en direkt, aktuell årsredovisning från 2024 på en mäklarsida. Boolis styrka visade sig istället ligga i grundfakta (lägenhetsantal, byggår) som alltid finns tillgängliga utan inloggning för en förening - men själva årsredovisningen och ekonomisk information krävde inloggning, och ingen TV/bredband-information hittades alls på Boolis egna föreningssidor. En av de tio undersökta mäklarkedjorna (Fastighetsbyrån) visade sig tekniskt otillgänglig för automatiserad avläsning. Ett par verkliga identitetsrisker upptäcktes och hanterades korrekt under granskningen - bland annat en förening med liknande namn i en helt annan stad, som korrekt sorterades bort istället för att av misstag kopplas till fel förening. Slutsatsen: ingen ny automatisk insamling byggdes ännu, men underlaget pekar tydligt ut Svensk Fastighetsförmedling som den mest lovande källan att undersöka vidare för årsredovisningar, medan flera mäklarkedjor visar stark potential specifikt för TV/bredband-information.",
    status: "COMPLETED",
    category: "TV_BREDBAND",
    order: 170,
  },
  {
    id: "BRF-099A",
    date: "2026-09-05",
    title:
      "Djuptest av mäklarsidor som källa för TV/bredband - vad som faktiskt går att lita på",
    summary:
      "Uppföljningen på förra sprintens breda kartläggning: istället för att titta ytligt på tio mäklarkedjor testades nu de tre mest lovande källorna på djupet mot 100 slumpmässigt men reproducerbart utvalda föreningar i Göteborg, Mölndal och Partille. Resultatet gav tre konkreta och delvis oväntade svar. För det första visade sig en av de tre utvalda källorna (Länsförsäkringar Fastighetsförmedling) vara helt omöjlig att läsa automatiskt - dess sidor byggs upp i webbläsaren och innehåller ingen läsbar text vid hämtning. Just den källan hade förra sprinten pekat ut som högst prioriterad, men då enbart utifrån dess regler för automatisk hämtning, aldrig genom att faktiskt öppna en objektsida - att en källa TILLÅTER hämtning säger alltså ingenting om den går att läsa. För det andra visade det sig att allt hänger på om en annons är aktiv eller såld: Svensk Fastighetsförmedling tar bort hela beskrivningstexten när ett objekt sålts, vilket gör att TV/bredband-informationen försvinner helt, medan Bjurfors behåller texten men tar bort äldre annonser efter en tid. För det tredje - och viktigast - visade sig Bjurfors ange föreningens namn i ett eget fält på aktiva annonser, vilket är precis det som krävs för att säkert veta VILKEN förening informationen gäller. Utan det fältet går det bara att gissa utifrån gatuadressen, och sökningar visade sig genomgående ge träffar i rätt stadsdel men fel förening. Totalt hittades 18 konkreta TV/bredband-uppgifter, varav 8 kunde knytas till en säkert identifierad förening - bland annat ett gruppavtal med Tele2 för TV och bredband som obligatoriskt tillägg om 91 kr/månad med uttryckligt startdatum, och ett avtal med Allente för TV och Bahnhof för bredband med hastighet 1000/1000. Samtliga 18 uppgifter granskades manuellt mot originalsidan. Ingen enda hade extraherats felaktigt - men fem visade sig ha motstridig information i själva mäklartexten, till exempel en sida som angav tre olika bredbandsleverantörer samtidigt och en annan som angav både 140 och 240 kronor för samma tjänstepaket. Slutsatsen blev därför att ingen automatisk insamling byggs ännu: informationen finns och är värdefull, men källtexterna är för ofta motsägelsefulla för att få bli bekräftade uppgifter i portalen utan mänsklig granskning. Ingen som helst data ändrades i portalen under sprinten.",
    status: "COMPLETED",
    category: "TV_BREDBAND",
    order: 171,
  },
  {
    id: "BRF-099B",
    date: "2026-09-05",
    title:
      "Ny sökmetod: leta mäklarannonser kommunvis i stället för förening för förening",
    summary:
      "Förra sprinten sökte efter mäklarannonser en förening i taget, vilket krävde omkring 7,5 sökningar för varje förening som faktiskt gav något. Den här sprinten testade den omvända idén på Partille: hämta hela kommunens utbud på en gång och matcha annonserna mot portalens 56 Partille-föreningar i efterhand. Det fungerade betydligt bättre - en enda förfrågan gav hela kommunens aktiva utbud, och metoden blev ungefär fem gånger effektivare per sökning. Av Partilles 56 föreningar kunde fem identifieras säkert via aktuella Bjurfors-annonser, och tre av dem fick TV/bredband-uppgifter som bedömdes tillräckligt tillförlitliga - bland annat ett gruppavtal med Telia på 1000/1000 med obligatoriskt tillägg om 220 kr per månad, och ett annat där hushållen tvärtom betalar allt själva. Resterande 49 föreningar hade helt enkelt ingen annons ute just nu, vilket är en egenskap hos bostadsmarknaden och inte hos metoden. Sprintens viktigaste upptäckt var en varningssignal: en annons angav uttryckligen fel förening. Sidan uppgav en förening som finns på riktigt i registret, men kontroll mot två oberoende källor visade att den föreningen bara har en enda adress och sex lägenheter - och att den annonserade lägenheten inte hörde dit. Hade portalen litat på annonsens egen uppgift hade bredbandsinformationen kopplats till fel förening. Kontrollen skärptes därför så att ett föreningsnamn på en mäklarsida aldrig ensamt räcker som bevis. Ingen data ändrades i portalen, och ingen automatisk insamling byggdes - nästa steg är att pröva samma metod i Mölndal.",
    status: "COMPLETED",
    category: "TV_BREDBAND",
    order: 172,
  },
  {
    id: "BRF-100",
    date: "2026-09-05",
    title:
      "Ny funktion: kör en fullständig kontroll av en enskild förening och se vad som ändrats",
    summary:
      "Portalen har fått ett nytt verktyg, BRF-kontroll, där man kan välja ut en enda bostadsrättsförening - via organisationsnummer, namn eller direkt från föreningens egen sida - och köra en komplett genomgång av allt portalen kan kontrollera om den. Kontrollen går igenom tolv steg i tur och ordning: identitet, Bolagsverket, SCB, redan kända källor, föreningens webbplats, förvaltare, mäklarmaterial, årsredovisningar, styrelse, kontaktuppgifter, TV/bredband och till sist en jämförelse. Under tiden syns exakt vilket steg som pågår, hur många fynd som gjorts och hur många externa anrop som förbrukats - ingen tyst väntan. Resultatet inleds alltid med rubriken Nytt sedan senaste kontroll, som svarar rakt på frågan: nya källor, nya annonser, nya dokument, ändrade uppgifter, möjliga leverantörsbyten och eventuella motsägelser. Hittas ingenting nytt står det uttryckligen att ingen ny verifierbar information hittades, i stället för att en omkörning ska se ut som om den gett resultat. Två saker byggdes medvetet in. För det första görs inga externa sökningar förrän det är helt entydigt vilken förening som avses - skriver man ett namn som passar in på flera föreningar får man välja i en lista i stället för att systemet gissar. För det andra ändrar verktyget aldrig något: det upptäcker, jämför och visar, medan alla faktiska uppdateringar även fortsättningsvis kräver ett uttryckligt godkännande i respektive flöde. En viktig detalj i jämförelsen är att en uppgift som skiljer sig över tid inte behandlas som ett fel - en årsredovisning från 2024 och en mäklarannons från 2026 beskriver troligen två olika tidpunkter, och det redovisas som en möjlig förändring, inte som en konflikt. Under arbetet upptäcktes och rättades en egen bugg: kontrollen råkade spara en spårningsrad vid varje körning, vilket gjorde att en upprepad kontroll inte var helt spårlös. Efter rättningen är två körningar i rad bevisat helt utan påverkan på portalens data.",
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 173,
  },
  {
    id: "BRF-101",
    date: "2026-09-05",
    title:
      "BRF-kontrollen visar nu live vad portalen faktiskt gör - och letar på riktigt",
    summary:
      "Förra sprintens BRF-kontroll gick igenom tolv steg men inventerade mest sådant portalen redan kände till. Nu gör den verkligt arbete: när en förening har en känd webbplats öppnas och genomsöks den på riktigt efter årsredovisningar och andra dokument, och kontrollen letar i första hand där portalen redan vet att det finns något att hämta innan den överväger dyrare sökningar. Samtidigt har sidan byggts om så att man kan följa hela förloppet medan det pågår: en vågrät kedja visar vilka källor som står i tur, vilken som arbetar just nu och vilka som är klara, medan en logg till vänster fyller på med varje faktisk händelse och sin riktiga tidsstämpel - Bolagsverket kontrolleras, SCB besvaras från en färsk tidigare kontroll, webbplatsen genomsöks, dokumentkandidater jämförs. Till höger syns varje källas status och hur många externa anrop kontrollen förbrukat av sin budget. När allt är klart byter sidan karaktär och inleder med rubriken Vad är nytt?. Ingenting i vyn är påhittat: hittas inget dokument visas ingen dokumenthändelse, och en källa som inte kunde nås redovisas som just det. Under arbetet upptäcktes och rättades ett allvarligt fel i den nya koden - kontrollen rapporterade 29 nya fynd för en förening där ingenting nytt fanns, eftersom den jämförde mot fel underlag och räknade om hela den redan kända dokumentlistan varje gång. Efter rättningen rapporterar en omkörning korrekt att ingen ny verifierbar information hittades, och att de 29 dokumenten var kända sedan tidigare. Kontrollen ändrar fortfarande ingen godkänd information i portalen - det verifierades genom att köra samma förening två gånger och mäta samtliga tabeller före och efter.",
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 174,
  },
  {
    id: "BRF-102",
    date: "2026-09-05",
    title:
      "Mäklarannonser hämtas nu kommunvis på riktigt — och en felaktig koppling stoppades",
    summary:
      "Portalen kan nu hämta mäklarannonser från Bjurfors på riktigt. I stället för att söka förening för förening hämtas hela kommunens annonsregister på en gång och återanvänds sedan i sex timmar - Mölndals 509 annonser kartlades med två externa anrop, och en efterföljande kontroll av en förening i samma kommun kostar inget extra. Adresserna gissas aldrig fram: de kommer från Bjurfors egen sitemap, den lista de själva pekar ut för sökmotorer. Bara annonser som faktiskt berör en förening i portalen analyseras, vilket håller antalet anrop nere. För Partille gav det fyra säkert identifierade föreningar och tre med säker TV/bredbandsuppgift - bland annat att en förening har gruppavtal med Telia och 1000/1000 Mbit fiber, hämtat ordagrant ur annonstexten med datum för när uppgiften publicerades. Det viktigaste resultatet är dock en annons som portalen vägrade koppla. En lägenhet på Parkvägen 6 i Sävedalen angav i sitt föreningsavsnitt namnet Göteborgsvägen 43 - namnet på en verklig förening i Partille, fast på en helt annan gata. Portalen märkte motsägelsen och lät ingen av annonsens fem uppgifter om bredband, avgift eller dokument tillskrivas den föreningen. Under arbetet skärptes den regeln dessutom: fyra fall som först flaggades som motsägelser visade sig vara samma gata med ett annat portnummer, alltså troligen samma förening, och räknas inte längre som fel. Årsredovisningar hittas men kan inte hämtas - Bjurfors regler för automatiserad åtkomst tillåter inte nedladdning av deras dokumentfiler, vilket redovisas öppet i stället för att kringgås. Sist har Inställningar fått en ny sektion, Mäklarsidor, som visar elva mäklarkällor och exakt vad var och en faktiskt klarar. Bara Bjurfors har en fungerande koppling; övriga är kartlagda men går inte att slå på, och Hemnet är avstängd eftersom deras villkor förbjuder automatisk hämtning. Ingen kryssruta kan alltså ge sken av att något fungerar som inte gör det. Ingen uppgift från en mäklarannons blir godkänd information i portalen automatiskt - allt landar som förslag för granskning.",
    status: "COMPLETED",
    category: "TV_BREDBAND",
    order: 175,
  },
  {
    id: "BRF-103A",
    date: "2026-09-06",
    title:
      "Lantmäteriet: inloggningen fungerar, men vi saknar behörighet till adressregistret",
    summary:
      "En avgränsad förundersökning av om portalen kan hämta officiella adressuppgifter från Lantmäteriets adressregister (Belägenhetsadress Direkt). Syftet var att ta reda på om det faktiskt går innan något större byggs. Svaret blev delvis. Själva inloggningen mot Lantmäteriets testmiljö fungerar helt - portalen får ett giltigt åtkomstbevis som gäller i en timme. Men när den sedan försöker slå upp en adress svarar Lantmäteriet nej: åtkomstbeviset ger inte behörighet till just adressregistret. Orsaken är att våra uppgifter bara har den allmänna grundbehörighet som varje ansluten applikation får, inte den särskilda behörighet som adressregistret kräver. Det är alltså inte ett fel i portalen utan en fråga om prenumeration och godkännande hos Lantmäteriet - produkten kräver dessutom en juridisk prövning, som kan vara det som återstår. En viktig lärdom är att en fungerande inloggning inte i sig betyder att man kommer åt datan; det är två skilda saker som nu hålls isär i portalens regelverk. Koden är färdigbyggd och behöver inte ändras - så snart behörigheten är på plats kan samma kontroll köras om direkt. Ingen information i portalen ändrades: kontrollen kan tekniskt sett inte skriva till databasen, vilket också verifierades med mätning före och efter. Totalt gjordes åtta anrop mot Lantmäteriet, alla begränsade till ett enda sökresultat åt gången. Inga lösenord, nycklar eller åtkomstbevis skrivs någonsin ut i loggar, gränssnitt eller dokumentation, och en ny permanent regel om detta lades till.",
    status: "COMPLETED",
    category: "GRUNDPLATTFORM",
    order: 176,
  },
  {
    id: "BRF-104",
    date: "2026-09-06",
    title:
      "Nu går det att nollställa en enskild förening och testa hela inhämtningen från början",
    summary:
      "Portalen har fått en administrativ funktion för att återställa EN förening till ett rent utgångsläge, så att hela inhämtningskedjan kan köras om mot den och studeras från början. Funktionen ligger längst ned på föreningens egen sida under Admin och underhåll, bakom en egen visa-knapp - aldrig som en raderingsknapp i listan. Det finns två tydligt åtskilda alternativ. Det första behåller föreningens identitet men tar bort sådant som kan hämtas in på nytt. Det andra tar bort föreningen helt och är rödmarkerat som den farligare åtgärden. Innan något händer visas alltid en förhandsgranskning som räknar upp exakt vilka poster som berörs, tabell för tabell, vilka uppgifter som återställs och vilka som behålls, hur många dokumentfiler som påverkas och vilken delad information som skyddas. Inget i den vyn är påhittade exempelsiffror - allt kommer från en verklig kontroll mot databasen, och kontrollen ändrar ingenting. För att genomföra åtgärden måste organisationsnumret skrivas in exakt, och den kontrollen görs av servern själv, inte bara i webbläsaren. Radering kräver dessutom ordet RADERA framför numret. Allt sker i en enda databastransaktion: går något fel återställs allting. Pågående arbete blockerar - kör en textinläsning, en BRF-kontroll eller en sökning för föreningen just nu går det inte att återställa, och portalen avbryter aldrig den pågående körningen på egen hand. Delad information skyddas genomgående: leverantörer, förvaltare, kommunregistret, sökcachen och kommunernas annonsindex rörs aldrig, och en källhänvisning som delas med en annan förening behålls. Fyra uppgifter som bara kan komma från en manuell Excel-import - byggår, renoveringsår, hustyp och e-post - behålls medvetet, eftersom de inte går att hämta in igen. Under arbetet upptäcktes att portalen helt saknade möjlighet att radera en sparad dokumentfil; utan det hade varje återställning lämnat kvar alla PDF-filer på disken. Återställning och BRF-kontroll är två skilda handlingar - portalen gör aldrig något externt anrop av sig själv vid en återställning, utan erbjuder en knapp för att köra kontrollen efteråt om man vill. Funktionen togs samma dag i skarpt bruk för första gången: efter granskning och uttryckligt godkännande återställdes Brf Dalen nr 26 i Mölndal. 22 poster togs bort - exakt de som förhandsgranskningen hade angett - och en kontroll av samtliga databastabeller visade att bara de åtta avsedda berördes medan övriga 48 låg helt stilla. Föreningens identitet, organisationsnummer och kommun är kvar, inga trasiga kopplingar uppstod, den källhänvisning som delas med en annan post behölls, och inga externa anrop gjordes. Föreningen ligger nu som ett rent utgångsläge inför ett separat test av hela inhämtningskedjan, som ännu inte har startats.",
    status: "COMPLETED",
    category: "GRUNDPLATTFORM",
    order: 177,
  },
  {
    id: "BRF-104A",
    date: "2026-09-06",
    title:
      "Test från noll: BRF-kontrollen jämför, men letar inte upp ny information på egen hand",
    summary:
      "Efter att Brf Dalen nr 26 i Mölndal nollställts kördes en enda riktig BRF-kontroll mot den, för att mäta exakt hur mycket portalen klarar att hitta igen helt från början. Kontrollen gick igenom alla tolv steg utan fel på en kvarts sekund - men hittade ingenting. Det är inte ett fel, utan visar hur kontrollen faktiskt är byggd: den jämför föreningens uppgifter mot det som redan är känt och sammanställer resultatet, men den startar inte nya sökningar. Portalen säger det själv i sina svar - webbplatssteget gör ingen bred sökning, kontaktsteget samlar ingen ny persondata, förvaltarsökningen är pausad sedan tidigare och årsredovisningssteget konstaterar bara vilka år som saknas utan att hämta något. Slutsatsen är tydlig: en förening utan tidigare uppgifter får inget värde av enbart en BRF-kontroll. Det är de separata inhämtningsflödena som gör själva upptäckandet. Testet ändrade nästan ingenting i databasen - bara kontrollens egen statusrad tillkom, och alla nollställda uppgifter förblev tomma. Tre svagheter noterades utan att åtgärdas, eftersom testet skulle mäta nuläget: Bolagsverket-steget rapporterade lyckat trots att det inte kunde jämföra någonting alls (det saknades data att jämföra mot), räknaren för externa anrop visade ett anrop trots att inget faktiskt gjordes, och två källor stod kvar som Väntar i gränssnittet efter att kontrollen var klar. Gränssnittet i övrigt fungerade som det ska: alla nio steg gröna, korrekt slutstatus och inga snurrande symboler kvar efter avslutad körning.",
    status: "COMPLETED",
    category: "GRUNDPLATTFORM",
    order: 178,
  },
  {
    id: "BRF-105",
    date: "2026-09-06",
    title:
      "BRF-kontrollen letar nu själv efter det som saknas - inte bara jämför det som redan finns",
    summary:
      "Förra testet visade att BRF-kontrollen egentligen bara jämförde uppgifter som portalen redan hade. För en förening utan tidigare information gjorde den ingenting alls. Nu hämtar kontrollen aktivt det som saknas. Om de officiella uppgifterna från Bolagsverket saknas eller är äldre än tre månader hämtas de på nytt innan jämförelsen görs; är de färska återanvänds de utan onödigt anrop. Saknas en känd webbplats startar en riktig sökning. Saknas en årsredovisning för ett prioriterat år söks den. Allt sker genom portalens redan befintliga funktioner - ingenting har byggts parallellt. Fem missvisande saker rättades samtidigt. Bolagsverket-steget kunde tidigare rapportera lyckat med noll skillnader trots att det inte hade något att jämföra mot - nu skiljs inget skiljer sig tydligt från inget att jämföra mot. Den pausade förvaltarkontrollen visades som genomförd och redovisas nu som pausad. Räknaren för externa anrop visade reserverad kapacitet i stället för faktiska anrop och visar nu det som verkligen skickades. Återanvänd information kunde se ut som en ny hämtning och märks nu som återanvänd. Och källor som aldrig användes stod kvar som Väntar efter att kontrollen var klar - nu visas de som Ej använd, Pausad eller Återanvänd. En viktig princip skrevs också in: att en mindre förening före räkenskapsåret 2025 inte behövde skicka in sin årsredovisning till Bolagsverket betyder varken att den saknas eller att källan ska hoppas över, och ett uteblivet fynd får aldrig framställas som en försummelse. Resultatet testades mot samma förening som förra gången, Brf Dalen nr 26 i Mölndal, från exakt samma tomma utgångsläge. Där förra körningen gav noll externa anrop och noll återfunna uppgifter gav den nya fyra anrop och sex återfunna uppgifter från Bolagsverket - gatuadress, postnummer, postort, registreringsdatum, organisationsform och verksamhetsbeskrivning. Webbplatssökningen genomfördes och avvisade korrekt sju katalogträffar utan att acceptera någon på enbart namnlikhet. Ingenting skrevs automatiskt in i föreningens uppgifter: kontrollen hittar och visar, men det är fortfarande en människa som godkänner.",
    status: "COMPLETED",
    category: "GRUNDPLATTFORM",
    order: 179,
  },
  {
    id: "BRF-106",
    date: "2026-09-06",
    title:
      "Nu räknas det som kontrollen faktiskt hittar - och antalet anrop stämmer",
    summary:
      "Förra sprinten fick BRF-kontrollen att leta aktivt, men tre saker mättes fel. Sammanställningen Vad är nytt kunde visa noll trots att kontrollen just hittat sex nya uppgifter från Bolagsverket. Sammanfattningen kunde säga noll fält skiljer sig mitt i ett lyckat fynd. Och en sökning kunde göra fler externa anrop än den hade budget för. Allt tre är nu rättat. En uppgift som saknas hos oss men finns hos källan räknas som en ny uppgift. En uppgift som skiljer sig räknas som ändrad. En uppgift som stämmer räknas som bekräftad och påverkar aldrig antalet förändringar. Uppgifter som saknas på båda håll, eller som bara vi har, ger ingen post alls - och det senare tolkas aldrig som att uppgiften ska tas bort, eftersom ett tyst svar från ett register inte är samma sak som ett nej. Sammanfattningen visar nu hela bilden, till exempel tio fält kontrollerade, två nya uppgifter, två avvikande, fyra bekräftade. En viktig skillnad hålls tydligt isär: att kontrollen hittar en uppgift betyder inte att den skrivs in. Portalen visar fyndet, men det är fortfarande en människa som godkänner. När det gäller anropen skiljs nu tre saker åt - en sökoperation, den budget den får använda, och de faktiska anrop som skickas. Sökningen får sin gräns i förväg och kan inte överskrida den, och oanvänd budget lämnas tillbaka till resten av kontrollen. Resultatet testades på Brf Rosenrot i Mölndal, som har både ifyllda och tomma uppgifter och därför visar alla fem utfall i en enda körning: två nya uppgifter, två ändrade, fyra bekräftade, och exakt lika många reserverade som faktiskt utförda anrop. Föreningens uppgifter ändrades inte. Brf Dalen nr 26 rördes inte alls - i stället lästes den tidigare körningens sparade resultat om genom den nya beräkningen, vilket bekräftade att dess sex återfunna uppgifter nu skulle räknas som nya, utan att något historiskt resultat skrevs om.",
    status: "COMPLETED",
    category: "GRUNDPLATTFORM",
    order: 180,
  },
  {
    id: "BRF-107",
    date: "2026-09-06",
    title:
      "Tjugo föreningar kontrollerade på riktigt - nu vet vi vilka källor som faktiskt ger något",
    summary:
      "En mätning, inte ett bygge. Tjugo föreningar i Mölndal och Partille valdes ut systematiskt för att spegla olika utgångslägen - med och utan webbplats, med och utan årsredovisningar, med och utan mäklarannonser, olika förvaltare - och varje förening fick exakt en BRF-kontroll. Alla tjugo gick igenom utan fel, ingen uppgift skrevs automatiskt in, och ingen budget överskreds. Resultatet är tydligt. Bolagsverket är den överlägset mest värdefulla källan: trettionio nya eller ändrade uppgifter för samtliga tjugo föreningar, helt utan externa anrop, eftersom uppgifterna redan fanns sparade och var färska nog att återanvändas. Mäklarindexet gav elva nya annonser på femton anrop. Webbplatssökningen hittade fem kandidater, varav fyra med hög säkerhet - bland annat en förenings riktiga webbplats - men de väntar på granskning innan de räknas som bekräftade. Dokumentsökningen är den stora flaskhalsen: den förbrukar mer än hälften av hela anropsbudgeten men gav bara tre verifierade årsredovisningar. Ännu viktigare - räkenskapsåren 2023 och 2022 hann aldrig ens kontrolleras för någon av de tjugo, eftersom sökbudgeten tog slut redan på 2025. Nästan hälften av det som hittades var dessutom företagskataloger utan någon årsredovisning, som ändå kostade anrop. En sidoobservation värd att följa upp: nitton av tjugo föreningar uppfyller alla SCB:s kriterier vid en enskild uppslagning men saknas ändå i SCB:s kommunlista - samma avvikelse som utretts tidigare, nu uppmätt på föreningar som redan finns registrerade i portalen. Slutsatsen inför nästa steg är given av siffrorna: dokumentsökningen behöver sluta lägga anrop på företagskataloger och fördela sin budget så att alla fyra prioriterade år får ett försök. Ingen större körning bör göras innan dess.",
    status: "COMPLETED",
    category: "GRUNDPLATTFORM",
    order: 181,
  },
  {
    id: "BRF-108",
    date: "2026-09-06",
    title:
      "Dokumentsökningen slutar leta i företagskataloger - och alla fyra årtal får äntligen en chans",
    summary:
      "Förra mätningen pekade ut två konkreta brister, och den här sprinten åtgärdade båda utan att bygga någon ny datakälla och utan att öka kostnaden. Den första: sökträffar som leder till rena företags- och personregister - ratsit, merinfo, allabolag, hitta - känns nu igen och hämtas aldrig. De publicerar inte årsredovisningar, men varje träff kostade tidigare en hämtning ändå. Femtiotre sådana träffar stoppades i den nya mätningen, och de fyra katalogdomänerna gick från tjugosex hämtningar till noll. En direkt PDF-länk hämtas alltid, även om den råkar ligga på en katalogsida, och mäklar-, förvaltar- och föreningssidor rörs inte av filtret. Den andra bristen var allvarligare: sökbudgeten tog slut redan på det senaste året, så äldre räkenskapsår kontrollerades aldrig. Nu får varje saknat år ett eget försök innan något år får ett andra. Effekten är stor - räkenskapsåret 2023 gick från noll till samtliga tjugo föreningar, 2022 från noll till femton, och 2024 från sexton till tjugo. Samtidigt sjönk kostnaden: fyra färre sökanrop, tjugonio färre externa anrop totalt och nio färre hämtningar. Kapaciteten som frigjordes hamnade på källor som faktiskt bär dokument. Under piloten upptäcktes dessutom att frågor som besvarades ur portalens egen cache drog budget trots att de varken kostar pengar eller anrop - vilket ensamt hindrade det äldsta året från att nås. Efter rättningen når alla fyra åren fram inom samma kostnadstak. Två saker redovisas öppet. Antalet verifierade dokument gick från tre till två: bredare täckning per år innebär grundare sökning per år, och en årsredovisning för 2022 som tidigare hittades av en slump föll bort. Och full täckning av alla fyra åren är ännu inte garanterad - budgeten räcker till tre sökningar per förening medan fyra år kräver fyra, så de femton som nådde 2022 gjorde det tack vare cachade svar. Att höja taket är ett kostnadsbeslut som lämnas till användaren, nu med siffror som underlag. Slutligen ett förtydligande i gränssnittet: processloggen räknade tidigare upp alla fyra årtalen redan innan sökningen börjat, vilket kunde ge intrycket att de kontrollerats även när budgeten tagit slut. Nu anges bara hur många år som saknas i förväg, och efteråt exakt vilka som faktiskt kontrollerades.",
    status: "COMPLETED",
    category: "GRUNDPLATTFORM",
    order: 182,
  },
  {
    id: "BRF-109",
    date: "2026-09-06",
    title:
      "Portalen letar årsredovisningar i rätt ordning - billigaste källan först, websökning sist",
    summary:
      "Tidigare bestämde varje del av kontrollen själv var den skulle leta. Webbplatsdelen gjorde sitt, mäklardelen sitt, och dokumentdelen gick rakt på en bred webbsökning - utan att någon av dem visste vad de andra redan hittat. Nu finns en enda bestämd ordning: först kontrolleras om årsredovisningen redan finns i portalen, därefter Bolagsverket, föreningens egen webbplats, mäklarannonser, förvaltarens sidor, SvenskBRF, och först allra sist en bred webbsökning. Varje räkenskapsår har ett eget tillstånd, så en årsredovisning för 2024 kan aldrig av misstag markera 2025 som klart - och det är alltid årtalet i det hittade dokumentet som styr, aldrig året som söktes. Så fort ett år är löst hoppar alla senare källor över just det året utan att kosta något. En årsredovisning som redan finns lagrad kostar noll externa anrop. Samtidigt är antalet år portalen aktivt söker efter nu tre - 2025, 2024 och 2023 - i stället för fyra. Att lägga budget på 2022 gav för lite tillbaka. Äldre årsredovisningar tas fortfarande emot, sparas och visas precis som förut om de dyker upp; skillnaden är bara att portalen inte längre lägger sökbudget på att aktivt jaga dem. Vilka år som är aktiva styrs dessutom av en inställning i stället för av datumet i datorn, så fönstret kan flyttas fram utan att någon kod behöver ändras. Varje källa rapporterar nu också ärligt vad som faktiskt hände - hittade, hittade inte, inte tillgänglig, inte byggd, överhoppad, blockerad eller slut på budget - i stället för bara \"klar\". En källa som inte är byggd kan därmed aldrig se ut som en källa som letade förgäves. Om Bolagsverket: undersökningen visade att den tjänst portalen redan har tillgång till faktiskt innehåller både en lista över en förenings dokument och möjlighet att hämta dem - vilket motsäger en tidigare slutsats om att funktionen inte fanns för oss alls. Det som återstår är den tekniska specifikationen, som ligger bakom inloggning, och ett besked om huruvida bostadsrättsföreningars årsredovisningar omfattas. Ingen integration har gissats fram; källan redovisas som ej konfigurerad tillsammans med exakt vad som saknas. Det är den enskilt största möjliga förbättringen framöver. Under pilotkörningen upptäcktes och rättades tre fel i det nya arbetssättet: en långsam webbplats kunde låsa hela kontrollen, ett anrop kunde bokföras flera gånger, och den avslutande webbsökningen kördes utan att synas i redovisningen.",
    status: "COMPLETED",
    category: "GRUNDPLATTFORM",
    order: 183,
  },
  {
    id: "BRF-110",
    date: "2026-09-06",
    title:
      "Bolagsverkets dokument-API kartlagt exakt - behörigheten finns, men första testföreningen hade ingen digital årsredovisning",
    summary:
      "Förra sprinten placerade Bolagsverket först i kön av källor för årsredovisningar, men utan att veta exakt hur tjänsten anropas. Den här sprinten löste det utan att gissa något: Bolagsverkets utvecklarportal visade sig ha ett öppet gränssnitt som ger hela den tekniska specifikationen för just den produkt portalen redan använder - ingen inloggning, ingen bildverifiering. Specifikationen är sparad i projektet och ett test ser till att koden aldrig glider ifrån den. Tjänsten kan lista en förenings digitalt inlämnade årsredovisningar med exakt räkenskapsperiod, och hämta dem som zip-filer. Ovanpå detta byggdes en färdig men avstängd koppling: den tolkar svaret, härleder räkenskapsåret ur periodens slutdatum (aldrig ur inlämningsåret), packar upp och kontrollerar filen, räknar varje anrop exakt en gång, och lämnar över resultatet till kedjan av källor så att ett år som Bolagsverket täcker aldrig kostar ett enda ytterligare anrop hos någon annan källa. Den kontrollerade provkörningen gjordes mot Bostadsrättsföreningen Masthugget med ett hårt tak på tre anrop. Det första anropet lyckades tekniskt - vilket bevisar att portalens behörighet räcker för dokumenttjänsten - men listan var tom. Enligt planen stannade provet där: ingen hämtning, inget annat testobjekt, ingen tolkning av tomheten som att årsredovisningen saknas. Det enda som återstår innan funktionen kan slås på är att bekräfta med en förening som bevisligen lämnat in digitalt att bostadsrättsföreningar faktiskt ingår i tjänstens dokumentmängd. Ingen data ändrades under provet.",
    status: "COMPLETED",
    category: "GRUNDPLATTFORM",
    order: 184,
  },
  {
    id: "BRF-111",
    date: "2026-09-06",
    title:
      "Bolagsverket bekräftar: föreningar kan ännu inte lämna in årsredovisningen digitalt - frågan är avgjord utan ett enda anrop",
    summary:
      "Förra sprinten lämnade en enda fråga öppen: innehåller Bolagsverkets dokumenttjänst över huvud taget bostadsrättsföreningars årsredovisningar? Planen var att först hitta en förening som bevisligen lämnat in digitalt, och därefter kontrollera just den mot tjänsten - aldrig tvärtom, eftersom tjänstens eget svar inte får användas som bevis för sig självt. Sökningen efter ett sådant belägg gav i stället ett definitivt svar från Bolagsverket själva. På myndighetens sida om digital inlämning, uppdaterad i slutet av juli 2026, står det uttryckligen att det för närvarande bara är aktiebolag som kan lämna in digitalt, och att föreningar och övriga företagsformer måste skicka in på papper. Sidan för ekonomiska föreningar anger enbart en postadress i Sundsvall. Därmed kan ingen bostadsrättsförening ha lämnat in digitalt, ett positivt kontrollfall kan inte finnas, och portalen gjorde - helt enligt plan - inget anrop alls mot dokumenttjänsten. Det förklarar också varför Masthuggets lista var tom i förra sprinten: föreningen har sin årsredovisning för 2025 på sin webbplats, men den kan bara ha lämnats in på papper. Allt som byggdes i förra sprinten står kvar och är korrekt: kontraktet, kopplingen till kedjan av källor och provkörningsverktyget. Funktionen förblir avstängd, eftersom ett anrop per förening i dagsläget garanterat ger tomt svar. Den dag Bolagsverket öppnar digital inlämning för föreningar räcker samma korta provkörning för att bekräfta täckningen. Ingen data ändrades och inga tester påverkades.",
    status: "COMPLETED",
    category: "GRUNDPLATTFORM",
    order: 185,
  },
  {
    id: "BRF-112",
    date: "2026-09-06",
    title:
      "Portalen hittar föreningens arkivsida först - 50 procent fler årsredovisningar per anrop på egna webbplatser",
    summary:
      "När portalen besöker en förenings egen webbplats har den bara råd med ett fåtal sidor. Tidigare följde den länkarna i den ordning de råkade stå i menyn - och en typisk meny börjar med Om föreningen, Styrelse och Kontakt. Platserna tog slut innan Årsredovisningar längst ned ens övervägdes. Nu bedöms varje intern länk efter hur troligt det är att den leder till dokument, och de mest lovande besöks först. Så fort alla aktiva år har en kandidat slutar portalen leta. Mätt på samma tjugo föreningar före och efter, med exakt samma budget: verifierade årsredovisningar gick från sju till tio medan antalet anrop sjönk något - femtio procent bättre utbyte per anrop. En förening som tidigare gav ingenting alls gav nu alla tre åren från en enda arkivsida. Referensföreningen Masthugget, som redan hade allt, hittades på tolv anrop i stället för tjugo. Samtidigt räknas nu varje faktiskt skickat anrop exakt, även inne i webbplatsgenomsökningen, där en hel genomsökning tidigare bokfördes som ett. Lika viktigt är det ärliga resultatet: fjorton av de tjugo gav ingenting varken före eller efter, och orsakerna är inte något portalen kan lösa på egen hand - två domäner är döda, fyra ligger på HSB:s plattform där dokumenten är spärrade för automatisk hämtning, och flera sajter publicerar helt enkelt inga PDF-filer. Det pekar tydligt mot nästa steg: en formell väg till förvaltarnas dokument. Ingen data importerades eller ändrades under mätningen.",
    status: "COMPLETED",
    category: "GRUNDPLATTFORM",
    order: 186,
  },
  {
    id: "BRF-113",
    date: "2026-09-06",
    title:
      "Dokumentfynd: årsredovisningar portalen hittat men inte får hämta automatiskt blir en granskningsbar inkorg med kontrollerad manuell import",
    summary:
      "Förra sprinten gjorde det tydligt att många årsredovisningar hittas men inte kan hämtas av portalen själv - förvaltarplattformar och mäklarsajter förbjuder automatisk hämtning, och sådana fynd försvann tidigare i körningsloggar. Nu finns sidan Dokumentfynd under Dokument. Varje förening och räkenskapsår får en rad, och under raden syns alla ställen där just den årsredovisningen observerats: föreningens webbplats, förvaltarens plattform, en mäklarannons eller SvenskBRF. Det syns tydligt om referensen bara hittats, om hämtningen är blockerad eller om dokumentet redan finns i portalen. Knappen Öppna original öppnar länken i användarens egen webbläsare - portalen hämtar aldrig något åt användaren och kringgår inga spärrar. Har användaren sedan sparat PDF:en lokalt laddas den upp via Importera PDF, varpå servern kontrollerar att det verkligen är en årsredovisning för rätt förening och rätt år (organisationsnummer och räkenskapsår läses ur själva dokumentet) och att den inte redan finns. Först efter en förhandsgranskning och ett uttryckligt Godkänn import sparas dokumentet, exakt en gång. Mäklarannonsers dokumentlänkar sparas nu direkt när de hittas i stället för att gå förlorade när annonsen tas bort. Efter piloten innehåller inkorgen 354 observationer för 93 föreningar, varav 45 uppgifter gäller de tre aktiva åren och 65 är redo att importera. Piloten gjorde nitton kontroller av robots-regler och inga dokumenthämtningar; ingen import genomfördes - det steget är avsiktligt reserverat för användaren. HSB:s dokument förblir blockerade och kräver en formell överenskommelse. Ett gammalt testläckage som lämnade 171 överflödiga rader per testkörning åtgärdades vid roten.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 187,
  },
  {
    id: "BRF-113A",
    date: "2026-09-06",
    title:
      "Dokumentfynd blir säkert för riktig användning: varje förhandsgranskning loggas, fel förening eller fel år stoppar importen, och tillåtna länkar kan hämtas av servern in i samma kontroll",
    summary:
      "Den första riktiga uppladdningen visade en lucka: en användare laddade upp en årsredovisning för Kerstins Gård, ingenting importerades, och det gick inte i efterhand att se vad kontrollen hade sagt eftersom förhandsgranskningen bara fanns i serverns minne. Nu sparas varje försök varaktigt - vilken förening och vilket år det gällde, vilken fil, vad servern identifierade, om det blev klart, stoppat, avbrutet, utgånget eller importerat - utan att själva filen sparas. Innan man väljer fil visar sidan tydligt vilken förening, vilket organisationsnummer, vilket år och vilken källa uppladdningen gäller; filnamnet är aldrig identitet. Efteråt visas en jämförelse mellan förväntat och identifierat. Om dokumentet verkar tillhöra en annan förening stoppas importen med ett tydligt besked, och detsamma gäller nu om räkenskapsåret inte stämmer med fyndet - tidigare gavs bara en varning. En förhandsgranskning som hunnit gå ut ger ett begripligt meddelande i stället för ett tekniskt fel, och Avbryt registreras. För fynd där källan uttryckligen tillåter automatisk hämtning finns nu knappen Importera: servern hämtar exakt den adress som redan är sparad för fyndet, kontrollerar robots-reglerna på nytt och kör samma verifiering - godkännandet är fortfarande användarens. Fynd som är blockerade av källans regler hämtas aldrig av servern. Den enda riktiga importen som gjorts, Galeasen Linnéstadens årsredovisning 2025, lämnades orörd och verifierades på nytt. Ingen import gjordes under sprinten.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 188,
  },
  {
    id: "BRF-113B",
    date: "2026-09-07",
    title:
      "Ett enda dokumentflöde: Dokumentfynd tar över helt, visar rätt åtgärd direkt, förhandsvisar PDF:en och importhistoriken - och den gamla genvägen förbi granskningen är stängd",
    summary:
      "Tidigare fanns två ställen att granska dokument på - det äldre Dokumentkandidater och det nyare Dokumentfynd - med olika regler och en gammal Godkänn-knapp som importerade direkt utan förhandsgranskning eller spårbarhet. Nu är Dokumentfynd den enda vägen. Länkarna från föreningssidan, startsidan och översikterna leder dit, och den gamla sidan skickar vidare automatiskt. Den gamla direktimporten är avstängd i servern, så ingen kan längre importera vid sidan av kontrollen. Varje rad visar nu rätt åtgärd utifrån vad portalen redan vet: tillåter källan automatisk hämtning finns Förhandsgranska; är källan spärrad står det tydligt innan man gör något, tillsammans med Öppna original och Ladda upp PDF; är det okänt kan man kontrollera med ett enda anrop mot källans regler. Importerade och redan befintliga dokument öppnas direkt, konflikter granskas på plats, och avvisade visar orsaken. Förhandsgranskningen visar nu själva dokumentet inbäddat innan man godkänner, och en importhistorik per rad visar vad som hänt tidigare. Frågan om PDF:en kan föras över direkt från den flik där den öppnats undersöktes grundligt: webbläsarens säkerhetsmodell tillåter det inte, och något som bara ser ut som direktimport men i själva verket kringgår källans regler byggdes medvetet inte. I stället förenklades den manuella vägen: kontexten ligger kvar när originalet öppnas, filen kan dras eller klistras in direkt på raden, och filväljaren öppnas i Hämtade filer. Kerstins Gårds import från föregående steg verifierades orörd. Ingen import gjordes under sprinten.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 189,
  },
  {
    id: "BRF-114",
    date: "2026-09-07",
    title:
      "Årsredovisningen blir källa till styrelsen: portalen läser ut hela styrelsen med sida och bevis, skiljer revisor och valberedning från styrelsen, och låter användaren granska och godkänna innan något sparas",
    summary:
      "Efter att portalen kan hitta, verifiera och importera årsredovisningar tar detta steg det första informationsområdet ur dem: styrelsen. För en importerad årsredovisning extraheras texten med den befintliga vägen, styrelseavsnittet hittas utan gissning, och varje person får roll, originalrolltext, sida och ett ordagrant textbevis som kontrolleras mot dokumentet. Revisorer, valberedning, förvaltare och stämmofunktionärer sorteras ut med angiven orsak i stället för att försvinna tyst, och osäkra fall markeras för granskning. Resultatet är observationer - ingen styrelse skrivs automatiskt. På föreningssidan och dokumentsidan finns nu Aktuellast verifierade styrelse med tydlig källa och årtal, en friskrivning om att uppgifterna avser vad dokumentet uttryckligen säger, en jämförelse mot befintlig styrelse (nya, oförändrade, ändrade roller, konflikter, ej längre observerade - som aldrig raderas) och en knapp för att godkänna styrelsen från just den årsredovisningen. Servern äger vilket dokument som gäller: det aktuella primäråret först, året innan bara som reserv, äldre år endast som historik, och två olika styrelser för samma år stoppar valet. För Kerstins Gård 2025 hittades hela styrelsen på sida 5 - ordförande, fyra ledamöter (en med dokumentets egen anmärkning om avgång) och fyra suppleanter - samt fem exkluderade personer, utan AI och utan externa anrop. Ingenting godkändes; det görs som ett separat steg.",
    status: "COMPLETED",
    category: "STYRELSE_KONTAKT",
    order: 190,
  },
  {
    id: "BRF-113B-SYNC",
    date: "2026-09-07",
    title:
      "Datakomplettering speglar nu den godkända styrelsen direkt - samma sanning som föreningssidan visar längre ned, uppdaterad utan sidbyte",
    summary:
      "På Kerstins Gårds sida stod Styrelse: Saknas i Datakomplettering samtidigt som nio godkända styrelsepersoner från årsredovisningen 2025 visades längre ned. Orsaken var dels att sidan inte hämtade om sammanfattningen efter godkännandet, dels att statusmotorn räknade styrelserader utan hänsyn till år och roll. Nu härleds styrelsestatusen från samma regler som Aktuellast verifierade styrelse: en godkänd styrelse från det aktuella året (eller året innan som reserv) ger Klar med årtal, väntande uppgifter ur en årsredovisning ger Kräver granskning, gamla årsredovisningar ger Endast historisk, och revisor eller valberedning räknas aldrig som styrelse. Förvaltarens kontakt räknas inte längre som föreningens kontakt. Listfilter och översiktens räkningar följer samma regler, och när man godkänner en styrelse uppdateras Datakomplettering, antalet klara steg och Nästa steg direkt. För Kerstins Gård blev det 3 av 6 steg klara med Styrelse Klar (2025), utan att någon data ändrades.",
    status: "COMPLETED",
    category: "STYRELSE_KONTAKT",
    order: 191,
  },
  {
    id: "BRF-114-HARDENING",
    date: "2026-09-07",
    title: "BRF-114 (härdning) — Styrelse ur årsredovisning: versionerad granskning, OCR-läge, årsjämförelse",
    summary:
      "Granskningen av en årsredovisnings styrelse är nu versionslåst: har dokumentet eller observationerna ändrats sedan du öppnade den stoppas godkännandet och granskningen laddas om. Saknas textunderlag visas \"OCR krävs\" med länk till OCR-flödet i stället för ett tomt resultat. Föreslagen styrelse jämförs mot föregående års godkända styrelse (Ny / Oförändrad / Roll ändrad / Ej observerad i nyare rapport) utan att historiken skrivs över. Fler icke-styrelseroller hålls utanför (justerare, kontaktperson, revisorssuppleant i revisorsmening) och tabellhuvudord som \"Uppdrag\" blir aldrig personer. Pilot på fyra verkliga årsredovisningar: 31 av 31 styrelsepersoner korrekta i tre dokument, ett dokument med skadat textlager identifierat för OCR. Kerstins Gårds nio godkända rader orörda.",
    status: "COMPLETED",
    category: "STYRELSE_KONTAKT",
    order: 192,
  },
  {
    id: "BRF-115",
    date: "2026-09-07",
    title: "BRF-115 — Mäklarfynd av årsredovisningar direkt på BRF-sidan",
    summary:
      "När BRF-kontrollen hittar en årsredovisning hos en mäklare syns det nu direkt på föreningens sida: vilket år, vilken mäklare, länk till annonsen och originalet, och rätt nästa steg - ladda upp PDF:en när mäklaren blockerar automatisk hämtning, eller hämta och verifiera när det är tillåtet. Importen går genom samma säkra förhandsgransknings- och godkännandeflöde som Dokumentfynd. Ny källa: Lundin Fastighetsbyrå. Referensfallet BRF Dalen nr 26 (årsredovisning 2025 hos Lundin) hittas, sparas och visas - utan att någon spärr kringgås.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 193,
  },
  {
    id: "BRF-115A",
    date: "2026-09-07",
    title: "BRF-115A — Mäklarfynd visas bara för rätt förening",
    summary:
      "BRF-kontrollen visade tidigare dokument från andra föreningars mäklarannonser i samma kommun som om de gällde den kontrollerade föreningen. Nu skiljer resultatet strikt på kommuninventering (statistik: hur många annonser som gicks igenom) och fynd för just denna BRF (bara annonser som faktiskt matchats mot föreningen, med deras dokument). För Dalen nr 26 betyder det: en matchad annons, tre dokumentreferenser - inget annat. Inga felaktiga data hade sparats; felet låg i presentationen.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 194,
  },
  {
    id: "BRF-116",
    date: "2026-09-07",
    title: "BRF-116 — UX- och flödesgranskning med första förbättringarna",
    summary:
      "Hela portalen gicks igenom i riktig webbläsare: 33 sidor, sex arbetsflöden, statusspråk och terminologi. Resultatet är en prioriterad förbättringslista (docs/UX_AUDIT.md) och ett antal direkta förbättringar: en ny, mer logisk meny (Start / BRF / Arbete / Data / System) utan tomma menyval, begripliga etiketter i stället för tekniska koder, en 'Öppna BRF-sidan'-knapp och hopfälld teknisk information i BRF-kontrollen, granskning av årsredovisningar direkt på BRF-sidan, och en rättning där TV & bredband-kön av misstag visade alla slags fynd (3 022 rader) i stället för bara TV/bredband (1 426).",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 195,
  },
  {
    id: "BRF-116B",
    date: "2026-09-07",
    title: "BRF-116B — BRF-sidan som arbetsyta",
    summary:
      "BRF-sidan är omgjord till en kompakt arbetsyta för en enskild förening: identitet och status överst med en tydlig 'Kör BRF-kontroll', därunder byggnadsbild och karta (med ärliga tomlägen tills godkända källor finns) bredvid Datakomplettering med nästa steg, en sektionsmeny som håller kontexten, och en översikt som svarar på vad vi vet, vad som saknas och vad som bör göras - årsredovisningar med import direkt på sidan, styrelse och kontakt i var sitt kort. Tomma sektioner fälls ihop; sidan för Dalen nr 26 gick från ~3 600 till ~2 800 px och Kerstins Gård från ~5 500 till ~4 000 px utan att någon funktion togs bort.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 196,
  },
  {
    id: "BRF-116C",
    date: "2026-09-08",
    title: "BRF-116C — BRF-kontrollen som kontrollrapport",
    summary:
      "BRF-kontrollen (Deep Check) svarar nu direkt på det användaren undrar: överst efter en klar körning står vilken förening som kontrollerades, vad som hittades, vad som redan fanns, vad som saknas, vad som kräver åtgärd och vad nästa steg är - med den riktiga 'Ladda upp PDF'-knappen på plats när en årsredovisning hittats men inte kan hämtas automatiskt. Stegen heter det de gör ('Sök mäklarsidor', 'Sök årsredovisningar och dokument'), aktivitetsloggen talar klarspråk ('Årsredovisning 2025 hittad hos Lundin Fastighetsbyrå. Dokumentet kan inte hämtas automatiskt'), källorna visar Kontrollerad/Fynd/Inga fynd/Pausad/Fel, och under körning syns 'Vad händer nu?'. All teknik (körnings-id, koder, råa händelser) ligger bakom 'Visa diagnostik'. Ingen ändring i vad som kontrolleras eller hur data godkänns.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 197,
  },
  {
    id: "BRF-116F",
    date: "2026-09-08",
    title: "BRF-116F — Google Street View som byggnadsbild (pilot)",
    summary:
      "BRF-sidan kan nu visa en gatubild från Google Street View när föreningen saknar egen bild - men bara när den registrerade adressen är en riktig gatuadress (box-, c/o- och förvaltaradresser stoppas: 1 527 av 2 152 föreningar har en sådan), bara på detaljsidan, aldrig i listor, och utan att någon bild sparas i portalen. När gatubilden visas ligger kartan i en egen flik i stället för bredvid, enligt Googles EEA-regler. Funktionen är avstängd tills en Google-nyckel finns; allt är testat med en lokal mock och 16 automatiska tester.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 198,
  },
  {
    id: "BRF-117A",
    date: "2026-09-08",
    title: "BRF-117A — Fysisk adress skiljs från postadress; Lantmäteriet-åtkomst utredd",
    summary:
      "BRF-sidan visar nu 'Fysisk adress' som en egen uppgift, skild från den registrerade postadressen: Kandidat – inte verifierad (gatuadress finns i källorna), Inte verifierad (box-/c/o-/förvaltaradress), Behöver granskas (källorna anger olika adresser) eller Verifierad via Lantmäteriet. Att en postadress ser ut som en gatuadress räknas aldrig som bevis. Lantmäteriets tre produkter är utredda till exakt endpoint (Fastighetsindelning visade sig vara ett OGC API Features-gränssnitt); alla tre svarar fortfarande 403 av prenumerationsskäl, med en färdig åtgärdstext till Geotorget. Ingen data ändrades, inga massanrop.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 199,
  },
  {
    id: "BRF-117B",
    date: "2026-09-09",
    title: "BRF-117B — Dalen nr 26: verifierad fysisk karta med fastighetsgräns och byggnad",
    summary:
      "Lantmäteriets prenumeration är nu bekräftad för alla tre produkter (Belägenhetsadress, Byggnad, Fastighetsindelning), verifierat mot en riktig förening: Bostadsrättsföreningen Dalen nr 26. BRF-sidans kartkort visar nu en riktig, interaktiv karta (OpenStreetMap) med föreningens verifierade fastighetsgräns och byggnad inritade, en markör på den verifierade adressen, en större kartvy och en källpanel som visar exakt vilken Lantmäteriet-tjänst varje uppgift kommer från. Konceptet är medvetet begränsat till just denna förening som referens innan det testas brett på fler BRF:er. Ingen data skrevs automatiskt över befintliga adressuppgifter.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 200,
  },
  {
    id: "BRF-117C",
    date: "2026-09-09",
    title: "BRF-117C — Fysisk kartfunktion testad på flera olika föreningar, inte bara Dalen",
    summary:
      "Samma verifieringsflöde som gav Dalen nr 26 sin karta har nu testats på ytterligare sex riktiga föreningar med olika verkliga situationer: en förening med en helt vanlig adress, en förening som bara har en postboxadress, en förening där ekonomiska förvaltarens adress inte fick blandas ihop med den riktiga, en förening med en sedan tidigare känd motstridig adressuppgift, och en stor förening (1190 lägenheter) vars fastighet visade sig bestå av hela fem sammanbyggda hus - samtliga ritas nu korrekt på kartan. I fallen med postbox eller motstridig adress visas medvetet ingen karta alls, i stället för en felaktig eller gissad placering. Inga föreningars adressuppgifter ändrades och ingen bred körning gjordes - detta var enbart en kontrollerad testomgång inför ett eventuellt beslut om bredare användning.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 201,
  },
  {
    id: "BRF-118",
    date: "2026-09-09",
    title: "BRF-118 — BRF-kontrollen har fått en tydligare, mer visuell processbild",
    summary:
      "Sidan där en ny förenings BRF-kontroll körs har fått ett nytt utseende: stegen visas nu som en rad lyfta, djupa kort i stället för en platt linje - det pågående steget lyser blått och pulserar svagt, avklarade steg blir gröna med en bock, och kommande steg ligger tillbakadragna i grått. Under stegraden visas nu en tydligare 'vad händer just nu'-ruta med rätt procent, en riktig förloppsindikator och en ärlig lista över vilka källor som redan kontrollerats. Ingenting i själva kontrollen, resultatet eller godkännandeknapparna ändrades - det är bara sättet processen visas på som är nytt.",
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 202,
  },
  {
    id: "BRF-117D",
    date: "2026-09-09",
    title: "BRF-117D — Fysisk adress och karta sparas nu permanent",
    summary:
      "Föreningens verifierade fysiska adress, fastighet och byggnad(er) beräknades tidigare på nytt från Lantmäteriet varje gång någon öppnade BRF-sidan - nu sparas resultatet permanent i portalen, så en redan verifierad plats visas direkt utan att fråga Lantmäteriet på nytt. En ny, inbyggd skyddsregel gör att en förening som en gång blivit korrekt verifierad ALDRIG kan tappa sin plats av misstag - ett senare, sämre eller misslyckat kontrollförsök sparas bara som en logg, det skriver aldrig över en redan godkänd adress. En tidigare känd brist där en sidladdning kunde starta två samtidiga sökningar mot Lantmäteriet är åtgärdad. Under arbetet upptäcktes och rättades dessutom en bugg som gjorde att en förenings byggnader riskerade att inte kopplas till rätt fastighet i den nya lagringen - hittad genom att jämföra siffra för siffra mot tidigare kända, korrekta resultat innan något skarpt användes. Femton riktiga föreningar kontrollerades och sparades i denna omgång, som en liten, kontrollerad start inför en eventuell bredare körning senare.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 203,
  },
  {
    id: "BRF-119",
    date: "2026-09-09",
    title: "BRF-119 — Fastighetskartan är nu standard, och fler föreningar kontrollerade",
    summary:
      "Fastighetskartan visas nu som en fast del av varje förenings sida, med tydligare, egna meddelanden beroende på läget: 'behöver granskas' när uppgifterna motsäger varandra, 'ännu inte verifierad' när ingen kontroll gjorts än, och 'behöver verifieras' för en osäker kandidat - i stället för samma allmänna text i alla lägen. Källinformationen bakom en verifierad karta är nu tydligare uppställd, med tekniska detaljer gömda bakom ett eget 'Visa mer'. Ytterligare 100 riktiga föreningar (spridda över Göteborg, Mölndal och Partille) kontrollerades i denna omgång: 20 fick en fullt verifierad karta, medan de allra flesta (78) hade en postbox- eller c/o-adress som aldrig kan visas på en karta - en redan känd, strukturell begränsning i uppgifterna snarare än ett tekniskt problem. Under körningen upptäcktes en kortvarig, extern störning hos Lantmäteriet som tillfälligt blockerade åtta föreningar - samtliga löste sig automatiskt och säkert vid en ny kontroll, utan att någon tidigare korrekt uppgift någonsin riskerades. Baserat på resultatet väntar en bredare körning mot alla föreningar tills den kan riktas mot de föreningar som faktiskt har en gatuadress att kontrollera.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 204,
  },
  {
    id: "CAPABILITY-DALEN-ADRESSER",
    date: "2026-09-09",
    title: "Utrett: varför visades bara en av föreningens två adresser",
    summary:
      "Ett riktat test av BRF Dalen nr 26 (utgående enbart från föreningens organisationsnummer) visade att portalen hittar rätt fastighet men hittills bara känt till en av dess två adresser (Växthusgatan 20 B, inte 20 A) - trots att båda hör till samma fastighet och samma byggnad. Orsaken är nu klarlagd: Lantmäteriet har en tjänst som kan lista samtliga adresser för en fastighet, men den har aldrig använts av portalen förrän i detta test - inte ett fel i den befintliga kontrollen, utan en känd lucka i vad som hittills efterfrågats. Inget i produktionen ändrades i detta test; ett förslag till hur luckan kan täppas till har dokumenterats för ett kommande, separat arbete.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 205,
  },
  {
    id: "BRF-120B",
    date: "2026-09-09",
    title: "BRF-120B — En fastighet kan nu visa alla sina adresser, inte bara en",
    summary:
      "Föregående test visade att BRF Dalen nr 26 har två adresser (Växthusgatan 20 A och 20 B) på samma fastighet, men portalen kände bara till en av dem. Det är nu åtgärdat på riktigt: fastighetskartan hämtar och visar samtliga kända adresser för en fastighet, med en tydlig markör för varje och en sammanfattning ('Adresser: Växthusgatan 20 A, Växthusgatan 20 B') när det är fler än en. Dalen nr 26 verifierades på nytt och visar nu korrekt båda adresserna på en och samma byggnad. Tjugonio redan kontrollerade föreningar kördes om för att dra nytta av den nya funktionen: nästan åtta av tio (23 av 29) visade sig ha fler än en adress - allt från två adresser (som Dalen) till en förening med hela 152 adresser fördelade på 97 byggnader. Ingen tidigare korrekt uppgift gick förlorad under omkörningen, och ingen ny, bred kontroll av alla föreningar gjordes - bara de som redan var verifierade sedan tidigare.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 206,
  },
  {
    id: "BRF-120C",
    date: "2026-09-09",
    title: "BRF-120C — Styrelsen i Dalens årsredovisning kunde inte läsas ut",
    summary:
      "BRF Dalen nr 26 fick sin årsredovisning importerad, men portalen kunde inte hitta styrelsen i den, trots att uppgifterna stod tydligt i dokumentet i en tabell. Orsaken var att sökningen efter styrelseavsnittet gav upp för tidigt på sidan, samt en förväxling mellan ordet 'noter' och tabellens kolumnrubrik 'Notering' som av misstag klippte av sökningen. Två mindre, näraliggande problem hittades och åtgärdades samtidigt: ett namn med bokstaven 'æ' lästes inte in korrekt, och rollen 'Lekmannarevisor' (en vanlig, icke-auktoriserad revisor) kändes inte igen alls. Samtliga fem rättningar är generella och gäller alla årsredovisningar med liknande upplägg - inget är specialskrivet för just Dalen. Resultatet: samtliga 12 styrelsemedlemmar i Dalens årsredovisning läses nu in korrekt med rätt roller, och revisorn hålls fortsatt korrekt utanför styrelselistan. Uppgifterna väntar på mänsklig granskning och godkännande innan de blir en officiell styrelseregistrering - ingenting registrerades automatiskt.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 207,
  },
  {
    id: "BRF-121",
    date: "2026-09-09",
    title: "BRF-121 — Kartkortet visar nu korrekt information för föreningar med flera fastigheter och många adresser",
    summary:
      "En genomgång av fastighetskartan på BRF-detaljsidan hittade ett fall som aldrig hade testats med riktiga data: en förening med FLERA fastigheter (inte bara flera adresser på samma fastighet). Kortet visade tidigare bara den första fastighetens beteckning och adress-ID, och skulle ha visat en oanvändbart lång textrad ('Adresser: Gata 1, Gata 2, ...') för en förening med väldigt många adresser - Smedensberg (152 adresser, 97 byggnader) användes som ett verkligt stresstest. Kartkortet visar nu alltid samtliga kända fastigheter (aldrig bara den första), och byter automatiskt till en kort sammanfattning ('152 adresser', '4 fastigheter') istället för en lång lista när antalet blir stort. Inga nya datakällor eller kartbibliotek infördes - samma Lantmäteriet-grundade fysiska identitet som redan fanns (BRF-117D/BRF-120B) återanvändes rakt av. Verifierat i webbläsaren mot flera riktiga föreningar (en med två adresser, en med 152 adresser/97 byggnader, en som väntar på granskning, en med motstridiga uppgifter, och en utan fastställd fysisk plats) samt mot hela test- och verifieringssviten (267 backend-sviter/3562 tester, 79 frontend-tester). Ingen förening med flera SKILDA fastigheter finns ännu i det verkliga beståndet, så den delen av lösningen är bevisad med konstruerade testfall, inte med skarp data.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 208,
  },
  {
    id: "BRF-122",
    date: "2026-09-09",
    title: "BRF-122 — Fler föreningar fick en fungerande karta, men en delningsbugg stoppade utrullningen i förtid",
    summary:
      "Kartfunktionen fanns redan färdig, men bara 29 av 2152 föreningar (1,3 %) hade någonsin kontrollerats mot Lantmäteriet. En kontrollerad, stegvis utrullning (25 föreningar, sedan 100 till) höjde antalet till 146 (6,8 %) med mycket god träffsäkerhet (95 av 100 i den sista omgången blev korrekt verifierade). Under den avslutande kontrollen upptäcktes dock att 19 av dessa 146 föreningar av misstag hade kopplats till FEL fastighet - orsaken var att flera olika föreningar delar samma kontorsadress hos sin förvaltare (t.ex. fem olika HSB-föreningar i Göteborg som alla använder samma HSB-kontorsadress som sin postadress), vilket fick systemet att felaktigt tro att förvaltarens kontor var föreningens egen fastighet. Utrullningen stoppades omedelbart enligt plan så fort detta upptäcktes - ingen ytterligare förening kontrollerades förrän problemet är löst. De 19 felaktiga kopplingarna kvarstår oförändrade i väntan på ett beslut, och en riktad rättning av igenkänningslogiken rekommenderas innan resten av föreningarna (drygt 1250 till) kontrolleras.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 209,
  },
  {
    id: "BRF-122A",
    date: "2026-09-09",
    title: "BRF-122A — Delningsbuggen från förra sprinten är löst, och de 16 felaktiga kopplingarna är rättade",
    summary:
      "Förra sprintens delningsbugg (flera föreningar felaktigt kopplade till samma fastighet via en delad förvaltaradress) är nu åtgärdad. En kontroll visade att det korrekta antalet drabbade föreningar var 16, inte 19 som först rapporterats - tre föreningar hade av misstag räknats dubbelt. Portalen känner nu igen två varningstecken innan den litar på en adress: dels om flera, till synes orelaterade föreningar delar exakt samma adress, dels - som ett extra skyddsnät efteråt - om en fastighet redan är kopplad till en annan förening. Två legitima föreningar som råkar dela en riktig adress blockeras INTE av misstag - skyddet kräver tydligare tecken på att adressen faktiskt tillhör en förvaltare. De 16 felaktiga kopplingarna är rättade (fastigheten borttagen, statusen ändrad till 'kandidat' eller 'behöver granskas' beroende på fall) och en ny, verklig testomgång (25 föreningar, däribland flera medvetet valda risksituationer) bevisade att skyddet fungerar: två nya, verkliga fall blockerades korrekt, och noll nya felkopplingar uppstod. Föreningsregistrets kartantal ökade samtidigt till 152 av 2152 föreningar (7,1 %) - och samtliga är nu bekräftat konfliktfria. Fyra föreningar (två par) väntar fortsatt på en mänsklig bedömning av vem av de två som faktiskt äger sin fastighet. Den stora, återstående utrullningen till resten av föreningsregistret (cirka 1250 kvar) görs inte i denna sprint utan är nästa steg.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 210,
  },
  {
    id: "BRF-122B",
    date: "2026-09-09",
    title: "BRF-122B — Nästan sex av tio föreningar har nu en verifierad karta",
    summary:
      "Den stora utrullning som väntade sedan förra sprinten är nu genomförd. Samtliga återstående 1222 föreningar som bedömdes ha en rimlig chans att hitta rätt fastighet kontrollerades mot Lantmäteriet, med samma skydd mot felaktiga delade adresser som byggdes förra gången. Resultatet: 1119 nya föreningar fick en bekräftad, korrekt fastighetskarta - föreningsregistrets kartantal gick från 152 av 2158 (7 %) till 1271 av 2152 (59 %). Skyddet höll hela vägen: efter nio oberoende kontroller under och efter körningen hittades noll föreningar som råkat kopplas till fel fastighet. 22 föreningar med en tydligt delad, riskabel adress hoppades medvetet över helt (som avsett) och väntar på en människas bedömning. Under den flera timmar långa körningen upptäcktes och hanterades säkert fem korta, tillfälliga avbrott i bakgrundstjänsten - inget datafel uppstod i något fall tack vare den inbyggda återupptagningsfunktionen, och mönstret är nu dokumenterat för att undvikas ännu bättre i framtida långa körningar.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 211,
  },
  {
    id: "BRF-123",
    date: "2026-09-10",
    title: "BRF-123 — Utrett varför 881 föreningar ännu saknar karta, och en ny förening fick en genom bevis ur sin årsredovisning",
    summary:
      "Efter förra sprintens stora utrullning saknade fortfarande 881 föreningar en betrodd karta. Den här sprinten grävde i VARFÖR - varje förening fick en tydlig, exakt förklaring (de vanligaste: en postboxadress, en delad förvaltaradress, eller att uppgifterna från olika källor motsäger varandra). Föreningens redan importerade årsredovisningar granskades för att se om de innehöll en riktig fastighetsadress som saknades i föreningens vanliga kontaktuppgifter - de flesta träffar visade sig vara falska larm vid närmare granskning (bland annat en 'medlemsexpedition' som felaktigt såg ut som föreningens egen adress), men två föreningar hade en genuint ny, användbar uppgift. Den ena - HSB Brf Järnbrott i Göteborg, vars enda kända adress dittills var en postbox - fick nu sin karta bekräftad tack vare en mening i årsredovisningen om att husen ligger på Flöjtgatan. Den andra avslöjade i stället en äkta motsägelse (årsredovisningen och föreningens registrerade adress pekar på olika husnummer) som nu väntar på en människas bedömning i stället för att gissas bort. En viktig, tydlig slutsats drogs också: Lantmäteriets nuvarande tjänster kan inte slå upp en fastighet enbart utifrån dess beteckning (t.ex. 'Mölndal Dalén 26') - bara utifrån en gatuadress - vilket begränsar hur många av de kvarvarande föreningarna som kan lösas utan en ny, framtida datakälla. Ingen förening fick en sämre eller felaktig karta under arbetet.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 212,
  },
  {
    id: "BRF-124",
    date: "2026-09-10",
    title: "BRF-124 — Hittade en ny väg till fler kartor: sökning direkt på fastighetsbeteckning",
    summary:
      "Förra sprinten identifierade 83 föreningar vars årsredovisning nämner en fastighetsbeteckning (t.ex. 'Mölndal Dalén 26'), men kunde inte använda dem eftersom den delen av Lantmäteriets tjänst som portalen då kände till bara kan slå upp adresser, inte beteckningar. Den här sprinten letade grundligt igenom Lantmäteriets övriga, redan tillgängliga tjänster - och hittade att en av dem faktiskt kan slå upp en fastighet direkt utifrån dess beteckning, uppdelad i kommun, trakt och nummer. Efter att ha bevisat detta mot fem redan kända, korrekta föreningar (100 % träff) testades samtliga 83 tidigare identifierade kandidater på riktigt, utan att spara något - hela 69 av dem (83 %) gick att slå upp exakt och korrekt. Ingen ny karta skapades i den här sprinten (det sparas till ett kommande, separat steg), men vägen dit är nu bevisad och färdigbyggd. Fyndet gör det dessutom tydligare värt att fortsätta samla in fler årsredovisningar för de föreningar som ännu saknar en.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 213,
  },
  {
    id: "BRF-125",
    date: "2026-09-10",
    title: "BRF-125 — 54 nya föreningskartor via fastighetsbeteckning, med full spårbarhet",
    summary:
      "Förra sprinten bevisade att en fastighetsbeteckning (t.ex. 'Dalén 26') går att slå upp direkt hos Lantmäteriet - den här sprinten byggde den skarpa, skyddade vägen dit och körde den på riktigt. Av 176 föreningar med en känd beteckning hade 111 redan en karta sedan tidigare (rördes inte), 5 väntar redan på mänsklig granskning av en olöst konflikt (rördes inte heller - en olöst konflikt får aldrig lösas automatiskt), 3 gav ingen träff och 2 gav flera möjliga träffar (ingen gissning gjordes för någon av dessa). Kvar blev 55 säkra kandidater som manuellt stickprovskontrollerades innan något skrevs - kontrollen hittade och stoppade själv ett fall där en förening med en redan olöst konflikt annars felaktigt skulle ha fått sin konflikt tyst löst, vilket åtgärdades innan körningen. Av de återstående 55 fick 54 en ny, bekräftad karta (53 med minst en adress och byggnad); den sista visade sig dela fastighet med en annan, redan verifierad förening och lämnades - helt korrekt - för mänsklig bedömning i stället för att gissas. Varje enskild kontroll, oavsett utfall, sparas nu även i en ny spårbarhetslogg som visar exakt vilken text som lästes, vilken sökning som gjordes och vad resultatet blev. En omkörning direkt efteråt bekräftade att systemet aldrig försöker göra om samma jobb två gånger.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 214,
  },
  {
    id: "BRF-126",
    date: "2026-09-11",
    title: "BRF-126 — Testade att hämta fler årsredovisningar automatiskt för att skapa fler kartor",
    summary:
      "826 föreningar saknar fortfarande en bekräftad karta - den här sprinten undersökte om en automatiserad, storskalig jakt på fler årsredovisningar för dem faktiskt skulle löna sig. En kontrollerad testomgång (125 föreningar, prioriterat de med en postbox-, c/o- eller förvaltaradress som enda kända kontaktväg) kördes genom den befintliga sök- och importkedjan. Resultatet: bara två föreningar fick en ny årsredovisning hittad och importerad, och av dem gav bara en en användbar fastighetsuppgift - som i sin tur gav exakt en ny, bekräftad karta. En extra, oväntat intressant upptäckt gjordes på köpet: den föreningen visade sig äga tre separata fastigheter (inte bara en), något som aldrig bekräftats hända tidigare i systemet - nuvarande logik hanterar ännu bara den vanligaste av de tre. Eftersom testomgångens resultat var mycket magert (ungefär 1 av 125 gav en ny karta) beslutades - precis enligt sprintens egen regel om att inte jaga i onödan - att INTE starta en bredare, dyrare sökning mot resten av de 826 föreningarna den här gången. Två mindre, korrekt hanterade tekniska hicka (en felläst svarsdel, och ett saknat mellansteg för robots.txt-kontroll) upptäcktes och rättades under arbetets gång.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 215,
  },
  {
    id: "BRF-127",
    date: "2026-09-11",
    title: "BRF-127 — Föreningar med flera fastigheter får nu alla med, plus 28 nya fastighetsuppgifter hittade i redan importerade årsredovisningar",
    summary:
      "Förra sprinten upptäckte av en slump att en förening kan äga FLERA separata fastigheter, inte bara en - men systemet klarade då bara av att spara den vanligaste av dem. Den här sprinten byggde färdigt stödet för det: en grundlig genomgång visade att hela 36 föreningar (1 av 5 av dem med en känd fastighetsbeteckning) faktiskt äger två eller fler fastigheter, som mest hela nio stycken för en och samma förening. Efter noggrann manuell kontroll av samtliga träffar sparades 81 nya fastigheter för dessa 36 föreningar, utan att en enda befintlig, redan bekräftad fastighet rördes eller riskerades - de inbyggda skyddsspärrarna mot att av misstag koppla samma fastighet till fel förening fungerade som de skulle genom hela arbetet. Som ett andra spår undersöktes varför en del föreningar med en redan importerad årsredovisning ändå saknade en identifierad fastighet - en genomgång av riktiga exempel hittade fyra vanliga sätt att skriva fastighetsuppgiften på som systemet tidigare missade helt (t.ex. \"föreningen äger och förvaltar fastigheten...\" eller \"...har beteckningen...\"), samt en liten läsartefakt som ibland smugit sig in vid inläsning av PDF-filer. Efter att ha lärt systemet känna igen dessa lästes ALLA redan importerade årsredovisningar om på nytt (helt lokalt, ingen ny hämtning från internet) - vilket gav 28 nya fastighetsuppgifter, och för fem föreningar en helt ny, bekräftad karta som de aldrig haft förut.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 216,
  },
  {
    id: "BRF-128",
    date: "2026-09-11",
    title: "BRF-128 — Läste om ALLA redan importerade årsredovisningar med den förbättrade läsaren och rättade till en ny läsfälla",
    summary:
      "Förra sprintens förbättrade läsare av fastighetsuppgifter kördes bara mot ett begränsat urval föreningar. Den här sprinten körde samma förbättring mot HELA det redan importerade beståndet av årsredovisningar (alla 686 dokument) för att se om mer information låg dold. Först granskades manuellt alla 15 föreningar som tidigare inte fått en fullständig fastighetsbild - de flesta visade sig redan vara korrekt, medvetet pausade (t.ex. i väntan på mänsklig granskning av en konflikt), men fyra hade helt enkelt aldrig provats än. En av dem, Bostadsrättsföreningen Höjdena, avslöjade en ny läsfälla: tre fastighetsbeteckningar hade av misstag tappat ordet 'Inom' i början (rätt namn var 'Inom Vallgraven', ett riktigt och känt område i centrala Göteborg) - utan det ordet gick de aldrig att slå upp. Efter en liten, säker rättelse av just detta gjordes en fullständig omläsning av alla redan importerade årsredovisningar (helt lokalt, ingen ny hämtning från internet), vilket gav 18 nya, säkra fastighetsuppgifter - varav de flesta visade sig vara samma, redan kända fastigheter, nu bara även hittade i äldre årsredovisningar som aldrig lästs igenom förut. Efter noggrann manuell kontroll av samtliga nya fynd sparades en ny fastighet för Höjdena. De inbyggda skyddsspärrarna fångade korrekt upp flera fall där samma fastighet råkade skrivas med annan bokstavsform (t.ex. stor/liten bokstav) - inga dubbletter skapades.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 217,
  },
  {
    id: "BRF-129",
    date: "2026-09-11",
    title: "BRF-129 — Nytt granskningsflöde för fastighetsfall systemet inte kan avgöra på egen hand",
    summary:
      "De senaste sprintarna har byggt upp fysisk identitet (adress och karta) för de allra flesta föreningar, men en mindre grupp fall är genuint osäkra - flera möjliga fastigheter hittas, ingen alls hittas, eller två föreningar råkar peka på samma fastighet. Systemet har alltid, medvetet, låtit sådana fall vänta på en människa i stället för att gissa. Den här sprinten byggde en ny, säker granskningssida där just dessa fall samlas, med all bakgrundsinformation synlig, och där ett fåtal tydliga beslut kan fattas - aldrig en gissning, alltid spårbart vem som beslutade vad och varför. Sex av de fjorton kända fallen kunde lösas: två föreningars fastigheter visade sig bara sakna ett ord i sin registrerade beteckning (samma sorts läsfel som rättades i en tidigare sprint) och kopplades nu till rätt, redan kända fastighet, och ytterligare två fastigheter godkändes efter en manuell kontroll mot Lantmäteriets register. Ett viktigt säkerhetsfynd gjordes också: två av fallen visade sig i själva verket vara en enda, otvetydig fastighet - bara uppdelad i flera kartbitar - men när det upptäcktes att systemets sätt att spara en sådan fastighet av misstag skulle ha skapat tre dubbletter i stället för en, avbröts och återställdes den skrivningen omedelbart innan någon felaktig information sparades permanent. Ingen bred, automatisk lösning av osäkra fall gjordes - varje beslut är enskilt, motiverat och skedde genom det nya, granskade flödet.",
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 218,
  },
  {
    id: "BRF-130",
    date: "2026-09-12",
    title: "BRF-130 — Fastighet och byggnad syns nu tydligt på föreningssidan, plus ett rättat kartfel",
    summary:
      "De senaste sprintarna har byggt upp en pålitlig grund för fysisk adress, fastighet, byggnad och karta - men mycket av den informationen syntes bara djupt gömd i kartkortets tekniska detaljer. Den här sprinten gjorde grunden praktiskt användbar: föreningssidans översikt visar nu i vanlig svenska vilken fastighet föreningen äger och hur många byggnader som är registrerade, hämtat från exakt samma redan verifierade uppgifter som kartan redan använde. Genom att faktiskt läsa igenom Lantmäteriets fullständiga svar upptäcktes dessutom två uppgifter som redan fanns tillgängliga men aldrig sparades - vilken byggnad som är huvudbyggnaden och byggnadens byggår - vilket nu visas när det är känt. Kartans val av var markören ska sitta gjordes samtidigt mer träffsäker: en byggnads egen position prioriteras nu högre än en adresspunkt när båda finns. Ett verkligt litet fel upptäcktes och rättades under det skarpa testet mot Lantmäteriets riktiga data: en förening med bara en enda byggnad visade sig inte alltid vara markerad som 'huvudbyggnad' hos Lantmäteriet, vilket av misstag hade gjort att just den byggnaden inte känts igen - nu hanteras det korrekt. Ingen ny extern tjänst kopplades in och inget redan fungerande (till exempel Google-gatuvyn) byggdes om.",
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 219,
  },
  {
    id: "BRF-131",
    date: "2026-09-12",
    title: "BRF-131 — Kontrollerad omkontroll fyller i saknade byggnadsuppgifter för fler föreningar",
    summary:
      "Förra sprinten lade till möjligheten att visa huvudbyggnad, byggår och en fastighets mittpunkt på kartan - men bara för två föreningar som testades då. De allra flesta redan godkända föreningarna saknade fortfarande dessa uppgifter, eftersom de verifierades innan de nya fälten fanns. Den här sprinten byggde ett säkert, stegvis sätt att kontrollera redan godkända föreningar på nytt mot Lantmäteriet och fylla i det som saknas - utan att någonsin röra eller försämra en uppgift som redan är känd och godkänd. Processen är medvetet försiktig: den fyller bara i helt nya, tidigare okända uppgifter automatiskt, medan allt som ser ut som en förändring av en redan känd uppgift - eller där fastigheter/byggnader tillkommit eller försvunnit - alltid sparas åt sidan för mänsklig granskning i stället för att skrivas direkt. Ett verkligt fynd gjordes under testkörningen: en mindre grupp föreningar (kring 60 stycken) hade ursprungligen godkänts på ett annat sätt än de flesta (via fastighetsbeteckning i stället för adress), vilket gjorde att en vanlig omkontroll av misstag skulle ha flaggat dem som osäkra trots att inget alls var fel - detta upptäcktes och rättades innan någon skarp körning gjordes. Enligt sprintens tydliga regel kördes exakt en kontrollerad omgång på 25 föreningar (varav 16 fick sina uppgifter ifyllda, resten sparades åt sidan för granskning som avsett) - ingen bredare, automatisk körning mot hela registret gjordes, trots att allt fungerade felfritt. Ytterligare 5 föreningar fick sina uppgifter ifyllda i en mindre testomgång innan den större kördes.",
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 220,
  },
  {
    id: "BRF-132",
    date: "2026-09-12",
    title: "BRF-132 — Samma trygga omkontroll byggd för den mindre gruppen föreningar som verifierades på ett annat sätt",
    summary:
      "Förra sprinten upptäckte att en mindre grupp föreningar (61 stycken, nu exakt uppmätt) ursprungligen hade godkänts på ett annat sätt än de flesta - via fastighetsbeteckning i stället för adress - och byggde därför medvetet INTE om kontrollen för just dem, för att inte riskera att flagga något korrekt som felaktigt. Den här sprinten byggde den saknade, separata kontrollvägen speciellt anpassad för just den gruppen, med exakt samma försiktiga grundregel som förut: bara helt nya, tidigare okända uppgifter fylls i automatiskt, allt annat sparas åt sidan för mänsklig granskning. En extra komplikation hanterades: några föreningar äger flera fastigheter samtidigt, vilket krävde att flera separata kontroller kunde slås ihop till en enda, sammanhållen bild av föreningen - något som testades och fungerade korrekt även för en förening med hela fyra fastigheter i en och samma kontroll. Enligt sprintens tydliga regel kördes exakt en kontrollerad omgång på 25 föreningar (16 fick sina uppgifter ifyllda, 9 sparades åt sidan för granskning eftersom flera fastigheter/byggnader hade tillkommit eller försvunnit sedan senast) - ingen bredare, automatisk körning gjordes. Ytterligare 5 föreningar fick sina uppgifter ifyllda i en mindre testomgång innan den större kördes. Totalt 21 föreningar färdiga, 40 återstår för en framtida, lika försiktig omgång.",
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 221,
  },
  {
    id: "BRF-133",
    date: "2026-09-13",
    title: "BRF-133 — Ny granskningsyta för de fall de automatiska kontrollerna medvetet inte vågar avgöra själva",
    summary:
      "De senaste två sprintarna byggde två varianter av en automatisk omkontroll som är medvetet försiktig - allt som ser ut som en riktig, strukturell förändring (fastigheter eller byggnader har tillkommit, försvunnit eller ändrats) eller en direkt motsägelse mot det som redan är känt sparas ALDRIG automatiskt, utan väntar på ett mänskligt öga. Fram tills nu syntes de fallen bara i en teknisk körningslogg. Den här sprinten byggde en riktig granskningsyta för dem: en ny flik i den befintliga granskningsvyn för fysisk identitet listar alla väntande fall, och varje förening får en tydlig jämförelse mellan sin nuvarande och den föreslagna nya identiteten, med bara det som faktiskt skiljer sig highlightat - aldrig en teknisk datadump. En operatör kan välja att godkänna förslaget (med en extra bekräftelse eftersom det ändrar en verifierad uppgift), behålla det som redan gäller, eller avvakta med en notering. Ett viktigt säkerhetslager byggdes in: om någon annan skulle hinna ändra föreningens uppgifter mellan att ett fall dyker upp i kön och att någon fattar ett beslut om det, upptäcks det automatiskt och beslutet stoppas i stället för att riskera att skriva över med föråldrad information. De arton fall som redan hittats i de två förra sprintarna (nio vardera) lades in i den nya kön genom en ny, exakt kontroll av precis dessa föreningar - ingen bredare sökning gjordes, och inga nya föreningars uppgifter ändrades.",
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 222,
  },
  {
    id: "BRF-134",
    date: "2026-09-13",
    title: "BRF-134 — En kontrollerad, återanvändbar väg att arbeta igenom hela kön av föreningar som väntar på uppdaterad fastighetsinformation",
    summary:
      "De senaste sprintarna byggde två varianter av en automatisk omkontroll mot Lantmäteriet, men båda krävde ett manuellt kommando per liten omgång och gav ingen samlad överblick över hur långt arbetet kommit. Den här sprinten byggde en riktig, återanvändbar arbetsprocess ovanpå dessa två redan befintliga, oförändrade kontroller: en operatör kan nu förbereda en omgång på upp till 25 föreningar, se exakt vilka som ingår, köra en riskfri provkörning, få ett automatiskt säkerhetsutlåtande om omgången ser normal ut, och först därefter välja att genomföra den skarpt - allt med full historik över tidigare omgångar. Om något oväntat skulle avbryta arbetet mitt i en omgång (till exempel en omstart) fortsätter processen exakt där den var, utan att göra om eller hoppa över något. Enligt sprintens tydliga, i förväg beslutade gräns kördes exakt sex kontrollerade omgångar (fyra för den ena kontrolltypen, två för den andra) - alla gav gott resultat och krävde inget stopp. Totalt fick 72 föreningar sina fastighets- och byggnadsuppgifter uppdaterade, medan 74 fall som verkade innehålla en riktig förändring sparades åt sidan för mänsklig granskning som vanligt (bara nio av dem var faktiskt nya - resten var redan kända, väntande fall som upptäcktes igen, vilket bekräftar att inga dubbletter skapas). Ingen bredare, automatisk körning mot hela den återstående kön (omkring 1200 föreningar) gjordes - nästa omgångar görs på samma kontrollerade sätt i en framtida uppföljning.",
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 223,
  },
  {
    id: "BRF-135",
    date: "2026-09-13",
    title: "BRF-135 — Utredde en observerad avvikelse i föreningsregistrets totalantal och kunde avfärda den",
    summary:
      "Förra sprinten noterade i förbigående att det totala antalet föreningar i registret verkade ha minskat med 15 stycken under sprintens gång - en observation som lades till som en känd, oförklarad avvikelse utan att vara bevisad. Den här sprinten var en ren, fristående utredning (ingen ändring av data, ingen ny körning mot Lantmäteriet) för att fastställa vad som faktiskt hänt. Slutsatsen: ingen förening har försvunnit. Den högre siffran visade sig ha uppstått för att en mätning råkade göras exakt samtidigt som ett helt separat, redan pågående testarbete i bakgrunden tillfälligt skapade och tog bort ett stort antal egna testposter i samma databas - en ögonblicksbild mitt i den processen gav en missvisande, för hög siffra som aldrig representerade verkligheten. Det korrekta, aktuella antalet föreningar (2152) bekräftades genom tre helt oberoende kontroller som alla gav exakt samma svar, inklusive en direkt fråga mot den riktiga, körande applikationen. Föregående sprints nya funktion för att fylla i fastighetsuppgifter friades uttryckligen och kan fortsätta användas som vanligt - den hade aldrig någon möjlighet att påverka föreningsregistret på det sättet, vilket bekräftades genom att gå igenom koden i detalj. En liten regel skrevs ner för framtiden: en sådan här totalsiffra bör alltid räknas fram när inget annat arbete pågår samtidigt i bakgrunden, för att undvika samma missförstånd igen.",
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 224,
  },
  {
    id: "BRF-136",
    date: "2026-09-13",
    title: "BRF-136 — Populationsverktyget hoppar nu smart över föreningar som redan väntar på mänsklig granskning",
    summary:
      "En genomgång av föregående sprints resultat visade att nästan hälften av de kontrollerade omgångarna faktiskt gick åt till att hitta föreningar som redan var kända och redan väntade på ett mänskligt beslut i granskningskön - varje sådant fall tog upp en plats i omgången och en kontroll mot Lantmäteriet utan att egentligen föra arbetet framåt. Den här sprinten gjorde verktyget smartare: innan en ny omgång sätts samman kontrolleras nu om varje kandidat redan har ett olöst, fortfarande aktuellt granskningsärende - om så är fallet hoppas den över helt, så att omgången i stället fylls med föreningar där kontrollen faktiskt kan göra nytta. Kontrollen är försiktig: en förening vars granskningsärende har blivit inaktuellt (till exempel för att uppgifterna hunnit ändras igen) hoppas ALDRIG över blint, och de två separata kontrolltyperna (adress- respektive fastighetsbeteckningsbaserad) påverkar aldrig varandra. Effekten mättes direkt: av föreningarna i den mindre av de två kontrolltyperna väntade hela 82 % redan på granskning - bara tre återstod som genuint nytt arbete, och de kontrollerades klart i en enda omgång, vilket gjorde den kontrolltypen helt avklarad för tillfället. Åtta kontrollerade omgångar genomfördes totalt (178 föreningar), och samtliga nya fynd som behövde mänsklig granskning var denna gång garanterat nya - inga dubbletter av redan kända fall. Jämfört med föregående sprint gick andelen av varje omgång som gav verkligt nytt resultat från ungefär hälften till 100 %.",
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 225,
  },
  {
    id: "BRF-137",
    date: "2026-09-14",
    title: "BRF-137 — Fastighetsuppgifter ifyllda för 485 föreningar till i en storskalig, kontrollerad körning",
    summary:
      "Föregående sprint bevisade att verktyget för att fylla i fastighets- och byggnadsuppgifter nu arbetar effektivt och undviker att slösa tid på redan kända fall. Den här sprinten byggde ingen ny funktionalitet alls - den använde helt enkelt det redan färdiga verktyget i en betydligt större, men fortfarande noggrant kontrollerad, skala. Tjugo separata omgångar (den överenskomna, i förväg satta gränsen för sprinten) kördes efter varandra, var och en med samma försiktiga steg som tidigare: förbered, provkör, säkerhetskontroll, och först därefter en skarp körning. Arbetet delades upp i fyra grupper om fem omgångar, och efter varje grupp kontrollerades resultatet noggrant innan nästa grupp fick starta. Resultatet blev anmärkningsvärt rent: av 500 kontrollerade föreningar fick 485 sina uppgifter uppdaterade direkt, ytterligare 15 sparades åt sidan för mänsklig granskning som väntat (samtliga garanterat nya, inga dubbletter), och inte ett enda fel eller avbrott inträffade under hela körningen - Lantmäteriets tjänst var helt stabil genomgående. Effektiviteten höll sig på 100 procent genom hela den mycket större volymen, exakt samma nivå som i föregående sprint. Kön av föreningar som fortfarande saknar uppgifter minskade med exakt lika många som antalet kontrollerade - inget arbete gick till spillo. Ingen kod ändrades under sprinten; det här var en ren, storskalig insats för att öka den faktiska datatäckningen.",
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 226,
  },
  {
    id: "BRF-138",
    date: "2026-09-14",
    title: "BRF-138 — Kön av föreningar som kan kontrolleras helt automatiskt är nu tom",
    summary:
      "Den här sprinten fortsatte rakt av där föregående lämnade av, med samma redan färdiga och beprövade verktyg, men med ett nytt, tydligt mål: att arbeta igenom HELA den återstående kön av föreningar där en automatisk kontroll faktiskt kan slutföras, inte bara ännu en omgång. Tjugoen separata, kontrollerade omgångar genomfördes efter varandra (uppdelade i fem grupper som varje kontrollerades noga innan nästa fick starta), och redan efter den tjugoförsta omgången - som medvetet gjordes mindre (tolv föreningar i stället för det vanliga taket på tjugofem, eftersom just så många återstod) - var kön tom. Av 512 kontrollerade föreningar fick 499 sina uppgifter uppdaterade direkt, 13 sparades åt sidan för mänsklig granskning (samtliga nya, inga dubbletter), och inte ett enda fel inträffade. Effektiviteten höll sig på 100 procent hela vägen, och de två sista grupperna om omgångar var helt felfria - 250 föreningar i rad utan ett enda fall som behövde sparas åt sidan. Ser man till alla fyra sprintarna som tillsammans byggt upp och använt det här verktyget (från den första försiktiga omgången till den här sista, stora insatsen) har nu totalt 1224 föreningar fått sina fastighets- och byggnadsuppgifter kompletterade automatiskt. Kvar återstår bara de fall som redan väntar på ett mänskligt beslut i granskningskön - inget mer kan göras automatiskt förrän dessa granskas, vilket är precis som det ska vara.",
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 227,
  },
  {
    id: "BRF-141",
    date: "2026-09-14",
    title: "BRF-141 — Genomgång av väntande granskningsfall och kartläggning av vad som återstår",
    summary:
      "Efter att föregående sprint tömde kön av föreningar som kan kontrolleras helt automatiskt var det dags att titta närmare på de fall som blivit liggande för mänsklig granskning, och att förstå bilden i sin helhet: varför är inte alla föreningar fysiskt verifierade än? Den här sprinten rörde ingenting - inga beslut fattades, ingen data ändrades - utan gick igenom, sorterade och förklarade. Av 66 väntande granskningsfall visade det sig att 16 beror på en känd begränsning i verktyget självt (det kan inte alltid hitta tillbaka till en förenings alla fastigheter om de lades till på ett visst sätt tidigare) och bör lämnas orörda snarare än godkännas - annars riskerar man att tappa redan bekräftad information. 46 fall handlar sannolikt om att fler byggnader kunnat kopplas till rätt fastighet, vilket är en förbättring, men bör stickprovskontrolleras innan det görs i stor skala. Endast 3 fall är genuint osäkra och kräver en människas bedömning. Den kanske viktigaste upptäckten var att granskningskön i sig inte förklarar varför 818 av föreningarna ännu inte är fysiskt verifierade - det gapet beror i stället på att många aldrig ens försökts (bland annat drygt hundra föreningar i Göteborg med en fullt användbar adress), vilket pekar ut nästa naturliga insats tydligare än tidigare.",
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 228,
  },
  {
    id: "BRF-142",
    date: "2026-09-14",
    title: "BRF-142 — Rättat en känd felkälla som kunde felaktigt föreslå borttagna fastigheter",
    summary:
      "Föregående sprint upptäckte att 16 av de väntande granskningsfallen berodde på en begränsning i verktyget, inte på en verklig förändring: när en förening har flera fastigheter, och några av dem lades till i efterhand via ett separat spår, kunde en vanlig omkontroll bara hitta tillbaka till den ursprungliga fastigheten - och tolkade då felaktigt att de andra, redan bekräftade fastigheterna hade försvunnit. Den här sprinten rättade just det: en omkontroll som bara kan se en del av en förenings fastigheter litar nu på den redan sparade, fullständiga bilden för de delar den inte själv kan nå, i stället för att anta att det som inte hittades är borttaget. Regeln är medvetet försiktig - en verkligt ny eller motstridig uppgift fortsätter att flaggas för granskning precis som förut, ingenting göms. Åtta nya kontroller lades till för att säkerställa att rättningen fungerar i alla tänkbara situationer, och en genomgång av de 16 ursprungliga fallen mot den nya logiken bekräftade att samtliga skulle ha undvikits helt. Inget i databasen ändrades - rättningen påverkar bara framtida kontroller.",
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 229,
  },
  {
    id: "BRF-143",
    date: "2026-09-14",
    title: "BRF-143 — Klarlagt varför 134 föreningar aldrig kunnat kontrolleras automatiskt",
    summary:
      "Föregående sprint pekade ut en grupp om 134 föreningar med en till synes fullt användbar adress som ändå aldrig hade genomgått en automatisk fastighetskontroll - den enskilt största kända kvarvarande frågan. Den här sprinten gick igenom samtliga 134, en och en, för att förstå exakt varför. Svaret blev tydligt och heltäckande: samtliga 134 blockeras redan idag av tre av verktygets egna, sedan tidigare inbyggda säkerhetsspärrar - inte av ett förbiseende. 84 föreningar har en adress i sin egen post som skiljer sig från adressen hos Bolagsverket (olika gatunamn eller husnummer), vilket verktyget medvetet aldrig löser på egen hand. 25 delar sin adress med flera andra, orelaterade föreningar - ett tecken på en förvaltares kontorsadress snarare än föreningens egen fastighet, vilket också stoppas automatiskt. Resterande 25 saknar helt en användbar fysisk adress i båda sina källor. Eftersom ingen av de 134 visade sig vara säker att processera automatiskt gjordes ingen kontroll skarpt och ingenting ändrades i databasen - att tvinga fram fler godkända föreningar hade krävt att sänka någon av de befintliga säkerhetsspärrarna, vilket aldrig är rätt väg. Nästa steg är i stället ett framtida granskningsflöde där en människa kan reda ut de fall där föreningens egna uppgifter och Bolagsverkets uppgifter pekar åt olika håll.",
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 230,
  },
  {
    id: "BRF-144",
    date: "2026-09-14",
    title: "BRF-144 — Kartlagt de 84 föreningar där två källor pekar på olika adresser",
    summary:
      "Föregående sprint visade att 84 av de 134 föreningarna stoppas för att föreningens egen adress och Bolagsverkets adress för samma förening skiljer sig åt. Den här sprinten gick igenom alla 84, ett och ett, för att förstå exakt HUR de skiljer sig - och hur säkert det går att avgöra vilken uppgift som är rätt. Resultatet delade upp fallen i tre ungefär lika stora grupper. En dryg fjärdedel (26 stycken) har exakt samma gatunamn och husnummer i båda källorna - enda skillnaden är postnumret, vilket aldrig i sig kan betyda att det rör sig om olika byggnader, och dessa bedöms därför kunna lösas med en enkel, tydlig regel utan att en människa behöver titta på varje fall. En dryg tredjedel (31 stycken) har en adress som mycket sannolikt är densamma men skrivits på två olika sätt - till exempel en byggnad med flera ingångar (16A jämfört med bara 16) eller en uppenbar stavskillnad i gatunamnet - troliga men inte helt säkra utan vidare kontroll. Resterande knappt en tredjedel (27 stycken) är genuint oklara och kräver en människas bedömning. Ingenting byggdes eller ändrades i den här sprinten - målet var enbart att förstå problemet tillräckligt väl för att kunna föreslå rätt lösning. Rekommendationen till nästa steg är tvådelad: dels en enkel regelfix för de 26 tydligaste fallen, dels ett nytt granskningsflöde - likt det som redan finns för liknande, mindre vanliga undantag - för de återstående 58.",
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 231,
  },
  {
    id: "BRF-145",
    date: "2026-09-15",
    title: "BRF-145 — Löst 26 adresskonflikter automatiskt, byggt granskningsverktyg för resterande 58",
    summary:
      "Föregående sprint delade in de 84 föreningarna med motstridiga adressuppgifter i tre grupper. Den här sprinten byggde en lösning för båda de svårare grupperna. För den första gruppen - 26 föreningar där adressen är exakt likadan i båda källorna förutom postnumret - infördes en enkel, permanent regel: ett postnummer kan aldrig i sig bevisa att det rör sig om olika byggnader, så dessa räknas nu inte längre som en konflikt alls. För de återstående 58 byggdes i stället ett helt nytt granskningsverktyg, tillgängligt som en ny flik på samma sida som liknande granskningsärenden redan hanteras. Där kan en människa se föreningens egen adress och Bolagsverkets adress sida vid sida, läsa en kort förklaring av vad som skiljer dem åt, och välja vilken som är korrekt (eller markera att frågan förblir olöst) - varje beslut sparas med full spårbarhet. Verktyget kördes skarpt en gång och skapade alla 58 granskningsärenden korrekt, och en omedelbar upprepad körning bekräftade att inget dubbleras. Under utvecklingen upptäcktes och rättades två egna missar innan de hann bli ett problem: ett tidigt utkast av granskningsformuläret använde en gammaldags webbläsarruta som stör automatiserad testning (bytt mot ett vanligt formulärfält), och ett test i den riktiga webbläsaren råkade av misstag spara ett låtsasbeslut på en verklig förenings ärende - upptäckt direkt och återställt fullständigt innan sprinten avslutades. Ingen förenings fastighetsuppgifter skrevs eller ändrades i denna sprint; nästa steg är en separat, framtida insats som faktiskt kontrollerar de nu lösbara adresserna mot Lantmäteriet.",
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 232,
  },
  {
    id: "SCB-BRF-146",
    date: "2026-09-15",
    title: "SCB-BRF-146 — Utrett en misstänkt kommun-/matchningsbugg i SCB-kontaktsidan",
    summary:
      "Ett test av sidan där föreningars telefon och e-post hämtas från SCB visade att kommunen Ale gav en lång lista med föreningar som mestadels saknade koppling till en känd förening i portalen, och några verkade höra hemma i en helt annan kommun. Den här sprinten grävde i den faktiska, redan sparade träfflistan innan något ändrades - och kunde visa att samtliga sextiotvå träffar faktiskt hörde hemma i Ale (riktiga orter som Nol, Surte och Älvängen), och att kopplingen till en känd förening redan uteslutande styrs av organisationsnumret, aldrig av namnet. De sextioen föreningarna utan koppling saknar helt enkelt en motsvarande post i portalen ännu - inte ett tecken på en trasig koppling. Det som verkligen hittades och rättades till var en annan, mer teknisk brist: om man öppnade en tidigare sparad sökning för en kommun direkt efter en annan, kunde listan för ett ögonblick visa den GAMLA kommunens föreningar under den NYA kommunens rubrik, innan sidan hann uppdatera sig - en trolig förklaring till intrycket av fel kommun. Det är nu rättat, tillsammans med att ett byte av kommun i rullgardinsmenyn numera alltid städar bort den gamla listan direkt. Utöver detta lades två nya, förebyggande skyddsspärrar till (även om inget verkligt fall av dem hittades): en förening kopplas aldrig längre in av misstag om organisationsnumret visar sig höra till en annan kommun än den valda, och om två föreningar i portalen skulle råka dela samma organisationsnummer väljs ingen av dem automatiskt. Ingen befintlig förenings uppgifter påverkades.",
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 233,
  },
  {
    id: "BRF-139",
    date: "2026-09-16",
    title: "BRF-139 — Löst en granskningsfälla, men hittade en allvarligare, redan existerande brist",
    summary:
      "När en förening tidigare fick sitt förslag om en fastighetsändring avvisat av en människa ('behåll det vi redan har') kunde exakt samma förslag av misstag dyka upp som ett HELT NYTT granskningsärende nästa gång systemet kontrollerade föreningen igen - som om ingen någonsin hade tittat på det. Den här sprinten byggde en permanent lösning: systemet minns nu att ett visst förslag för en viss förening redan avvisats, och skapar aldrig ett nytt, identiskt ärende för exakt samma sak - men en genuint NY skillnad (föreningens verkliga uppgifter ändras, eller ett annat förslag dyker upp) skapar fortfarande ett nytt ärende precis som det ska. Lösningen testades noggrant (åtta nya tester) innan den provades på riktiga, väntande ärenden: en förening fick ett korrekt 'behåll nuvarande'-beslut, och kön fick några mindre förbättringar (bland annat visas nu tydligare VILKEN byggnad eller fastighet som faktiskt tillkommit i ett förslag, inte bara ett antal). Under det praktiska provet upptäcktes dock en betydligt allvarligare, redan existerande brist: när ett godkännande-försök misslyckas och systemet säger 'inget sparades, ärendet ligger kvar', visade det sig att en skrivning ändå redan hunnit ske i bakgrunden innan felet upptäcktes - utan att någon förening förlorade data, men meddelandet till den som granskar är missvisande. Grundorsaken spårades till hur nya byggnader kopplas till rätt fastighet när en förening har flera fastigheter (vanligare än sällsynt - 3 av 4 kvarvarande ärenden i kön berörs), vilket gör att ett godkännande av den vanligaste typen av ärende i praktiken misslyckas idag. Detta ligger utanför den här sprintens uppdrag att fixa (det påverkar ett delat system många andra funktioner bygger på) men är tydligt dokumenterat och rekommenderas som allra högsta prioritet för nästa insats.",
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 234,
  },
  {
    id: "BRF-140",
    date: "2026-09-16",
    title: "BRF-140 — Rättat föregående sprints allvarliga fynd: godkännanden är nu allt-eller-inget",
    summary:
      "Föregående sprint (BRF-139) upptäckte att ett misslyckat godkännande av ett förslag om en fastighetsändring ändå kunde lämna en oavsiktlig, halv skrivning kvar - trots meddelandet 'inget sparades'. Den här sprinten byggde om hela godkännande-steget så att det antingen sparas HELT, eller INGENTING sparas alls - aldrig något mittemellan. Samtidigt löstes den bakomliggande orsaken till varför de flesta godkännanden misslyckades: när en förening har flera fastigheter kunde systemet tidigare bara para ihop en ny byggnad med rätt fastighet i sällsynta fall, och tystnade annars bort byggnaden helt. Nu används en extra, redan tillgänglig men tidigare outnyttjad uppgift från Lantmäteriet för att göra kopplingen säker - och om kopplingen ändå är oklar stoppas HELA skrivningen i förväg, ingen byggnad tappas bort i det tysta. Innan något provades på riktiga föreningar gjordes en grundlig, skrivfri kontroll av samtliga sextioen väntande ärenden i kön. Den kontrollen avslöjade ett viktigt varningstecken: femton av ärendena, som vid en första anblick såg säkra ut att godkänna, visade sig i själva verket vara just det mönster en tidigare sprint (BRF-142) redan känt igen som felaktigt - förslag som av ett tekniskt skäl bara känner till EN av föreningens flera fastigheter, och som därför skulle ha tagit bort riktiga, redan bekräftade fastigheter om de godkänts. Detta upptäcktes och stoppades INNAN något godkändes, och ett permanent, automatiskt skydd byggdes in så att den sortens förslag aldrig kan godkännas av misstag i fortsättningen. Resultatet blev att ingen av de sextioen väntande ärendena uppfyllde alla säkerhetskrav för ett skarpt godkännande just nu - så ingen förening påverkades i den här sprinten, men grunden är nu lagd (och grundligt testad) för att kunna göra det säkert framöver.",
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 235,
  },
  {
    id: "BRF-141",
    date: "2026-09-16",
    title: "BRF-141 — Testade den nya lösningen mot riktiga föreningar och hittade var gränsen går",
    summary:
      "Efter föregående sprints ombyggnad testades den nu säkrare godkännande-processen mot ett urval av väntande ärenden i granskningskön. Tre ärenden visade sig, efter noggrann kontroll, vara ett redan känt, ofarligt mönster där ett förslag av tekniska skäl bara kände till en av flera fastigheter en förening faktiskt äger - dessa markerades korrekt 'behåll nuvarande uppgifter', utan att något sparades fel. För en handfull andra ärenden kördes en ny, riktad kontroll mot Lantmäteriet för att se om dagens förbättrade teknik kunde lösa dem helt - det lyckades i ett fall (en perfekt, entydig koppling mellan byggnader och fastigheter), men det upptäcktes samtidigt att en skyddsmekanism (byggd för att aldrig av misstag rapportera en föreslagen fastighetsminskning som säker) korrekt stoppade just det fallet, eftersom förslaget ändå saknade en fastighet föreningen redan har bekräftad. Det viktigaste resultatet av sprinten är ett tekniskt fynd: ett system som avgör om ett ärende 'redan är löst' kan i vissa fall missa att en ny, bättre teknisk uppgift faktiskt tillkommit, eftersom just den uppgiften medvetet inte räknas som en 'riktig' förändring (av goda skäl - annars skulle nästan alla gamla ärenden plötsligt se ut som nya). I stället för att köra vidare i stor skala och riskera att slösa arbete på ärenden som ändå inte skulle uppdateras, stoppades den bredare testomgången och fyndet dokumenterades tydligt för en framtida, riktad lösning. Ingen förenings data påverkades felaktigt under sprinten.",
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 236,
  },
  {
    id: "BRF-142",
    date: "2026-09-16",
    title: "BRF-142 — Föreningssidan är nu en riktig flikbaserad arbetsyta",
    summary:
      "Föreningens egen sida var tidigare en enda lång sida där man fick scrolla genom dokument, styrelse, kontakter, webbplatser och mycket annat i följd. Sidan har nu byggts om till riktiga flikar - Översikt, Dokument, Styrelse, Kontakt, Webbplats & källor, Förvaltare, TV & bredband, Nyckeltal, Fysisk identitet och Historik - där bara en flik i taget visas. Översikt är en kompakt sammanfattning och är alltid det som visas först. Flikar med data visar hur många poster de innehåller direkt i namnet, till exempel 'Dokument (3)', medan tomma flikar visas utan någon siffra men går fortfarande att öppna. Länkar till specifika delar av sidan fungerar precis som förut, och webbläsarens bakåt- och framåtknappar fungerar naturligt mellan flikbyten. Under arbetet upptäcktes dessutom att en hel sektion om fysisk fastighetsidentitet av misstag varit helt oåtkomlig för användaren sedan tidigare - den har nu fått en egen, alltid synlig flik. Ingen funktionalitet, källhänvisning eller granskningsmöjlighet har försvunnit - allt som fanns förut finns kvar, bara bättre organiserat.",
    status: "COMPLETED",
    category: "ARBETSFLODE",
    order: 237,
  },

  {
    id: "BRF-139A",
    date: "2026-09-16",
    title: "BRF-139A — Styrelsens mandatperioder (Från/Till) visas nu i granskningen",
    summary:
      "En granskning av en förenings årsredovisning visade att den innehöll uppgifter om exakt när varje styrelsemedlem tillträdde och avgick - information som redan lästes in av systemet men aldrig visades för granskning eller sparades. Detta är nu åtgärdat: styrelsegranskningen visar tre nya kolumner (Från, Till, Notering) per person, och den godkända styrelsen visar samma period- och noteringsinformation. Uppgifterna visas bara när de faktiskt står i dokumentet - systemet gissar aldrig ett datum utifrån till exempel räkenskapsår eller mötesdatum. En granskare kan fortfarande korrigera eller rensa ett felaktigt inläst datum innan det godkänns. Funktionen verifierades mot en riktig förenings årsredovisning: 12 av 12 styrelsemedlemmar lästes in korrekt, en revisor som nämns i samma avsnitt hölls fortsatt korrekt utanför styrelsen, och 11 av 12 personers mandatperioder stämde exakt mot en oberoende kontroll - den enda avvikelsen spårades till dokumentets egen text och lämnades synlig för mänsklig bedömning i stället för att gömmas eller gissas bort.",
    status: "COMPLETED",
    category: "STYRELSE_KONTAKT",
    order: 238,
  },
  {
    id: "BRF-140-BILD",
    date: "2026-09-16",
    title: "Byggnadsbilder hittas nu automatiskt i importerade årsredovisningar",
    summary:
      "Föreningssidans byggnadsbild kunde tidigare bara komma från en extern gatuvy (Google Street View) eller saknas helt. Systemet kan nu leta efter riktiga fotografier inuti en förenings redan importerade årsredovisning - till exempel ett omslagsfoto av huset - och föreslå dem som byggnadsbild. Ett hittat foto blir ALDRIG automatiskt föreningens bild: en människa måste alltid granska och uttryckligen godkänna det först, med möjlighet att avvisa eller skjuta upp beslutet. Systemet filtrerar bort uppenbart ovidkommande bilder (logotyper, ikoner, skannade underskriftssidor) innan de ens visas för granskning, men gissar aldrig om ett foto som klarar filtren faktiskt föreställer byggnaden - det avgör granskaren genom att se bilden. En redan godkänd bild skrivs aldrig över av misstag; att ersätta den kräver ett uttryckligt, bekräftat val. Funktionen testades mot åtta riktiga föreningars dokument, med allt från vanliga digitala rapporter till ett helt skannat dokument - i samtliga fall fungerade sökningen, dubblettkontrollen och granskningsflödet som avsett.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 239,
  },
  {
    id: "BRF-141",
    date: "2026-09-16",
    title: "Ny flik visar vad Bolagsverket, SCB och Lantmäteriet faktiskt säger om en förening",
    summary:
      "Föreningssidan har fått en ny flik, Registerdata, som samlar det som redan är känt från tre externa myndighets-/registerkällor - Bolagsverket, SCB och Lantmäteriet - på ett ställe. Till skillnad från Översikt, som visar portalens egen sammanställda bild av en förening, visar Registerdata vad varje källa för sig faktiskt har rapporterat, samt när uppgiften senast hämtades eller verifierades. En särskild jämförelsedel visar tydligt om organisationsnummer, namn med mera stämmer överens mellan källorna - men jämför aldrig en registrerad postadress mot en fysisk fastighetsadress, eftersom det är två helt olika sorters uppgifter som inte ska tolkas som en motsägelse. Fliken hämtar bara redan lagrad information - ingen ny sökning görs mot någon extern källa, och ingenting kan redigeras härifrån.",
    status: "COMPLETED",
    category: "GRUNDPLATTFORM",
    order: 240,
  },

  {
    id: "BRF-142-KONTAKT",
    date: "2026-09-16",
    title: "Styrelsefliken visar nu telefon, e-post och källa per person - med säkra genvägar för manuell personsökning",
    summary:
      "Styrelsefliken visade tidigare bara namn och roll - telefon- och e-postuppgifter fanns i systemet men syntes inte tydligt, och det gick inte att se varifrån en kontaktuppgift faktiskt kom. Varje styrelsepost visar nu telefon, e-post, mandatperiod (från/till) och en tydlig källförklaring - till exempel 'Automatisk offentlig BRF-källa' eller 'Manuellt tillagd', med datum och eventuell kommentar. En ny funktion låter en handläggare öppna säkra, färdigifyllda söklänkar till Hitta.se och Mrkoll.se för att själv leta upp en persons kontaktuppgift - sökningen fylls i med personens namn och föreningens adress för att göra det lättare att hitta rätt person bland flera träffar, men portalen gör ALDRIG en sådan sökning automatiskt och hämtar aldrig personuppgifter från dessa tjänster själv. Efter en manuell kontroll kan handläggaren registrera uppgiften direkt i föreningens styrelseflik, med en egen anteckning om varifrån den kommer. Automatisk insamling är fortsatt begränsad till föreningens egna, redan godkända offentliga källor (t.ex. föreningens webbplats) och kräver alltid mänsklig granskning innan den blir gällande uppgift. Under arbetet upptäcktes och rättades även en sidoeffekt av en tidigare sprints ombyggnad av föreningssidan till flikar, där styrelselistan av misstag hade blivit osynlig.",
    status: "COMPLETED",
    category: "STYRELSE_KONTAKT",
    order: 241,
  },

  {
    id: "BRF-143-KONTAKT",
    date: "2026-09-16",
    title: "Kontaktfliken visar nu en samlad person per styrelsemedlem - med tydlig varning vid motstridiga uppgifter",
    summary:
      "En styrelsemedlem som suttit i flera år kunde tidigare synas som flera separata, historiska rader - en per årsredovisning - utan något samlat sätt att se vilken telefon eller e-post som faktiskt gäller idag. Kontaktfliken har nu fått en ny 'Personer'-sektion som grupperar samma person, oavsett hur många år eller källor personen förekommer i, och visar tydligt om en uppgift är bekräftad, obekräftad, saknas helt eller - viktigast - om olika källor pekar på olika telefonnummer eller e-postadresser. Vid en sådan motsägelse visas ALDRIG bara ordet 'konflikt': samtliga motstridiga värden listas öppet tillsammans med varifrån de kommer, så en handläggare kan avgöra vilket som stämmer i stället för att systemet gissar. Vilken av personens rader som räknas som 'aktuell' avgörs av en fast regel där en bekräftad uppgift med pågående mandatperiod alltid väger tyngre än ett nyare men obekräftat årtal - ett gammalt datum kan alltså aldrig av misstag göra en osäker uppgift till den gällande. Alla historiska rader finns kvar och går att se via en 'Visa historik'-knapp, ingenting raderas eller döljs permanent. Ingen ny sälj- eller kontaktautomatisering byggdes - det här är enbart grunden som gör kontaktuppgifterna pålitliga att titta på.",
    status: "COMPLETED",
    category: "STYRELSE_KONTAKT",
    order: 242,
  },

  {
    id: "BRF-144-PERSONKEY",
    date: "2026-09-17",
    title: "Säker, engångskörd bakåtfyllning kopplar samman samma styrelseperson över flera år",
    summary:
      "En tidigare sprint införde en teknisk identitetsnyckel som gör det möjligt att känna igen samma styrelseperson över flera års årsredovisningar - men nyckeln sattes bara för nya poster framåt, aldrig för de redan befintliga. Den här sprinten byggde en försiktig, tvåstegsprocess för att fylla i den saknade nyckeln på redan existerande poster: först en fullständig, skrivfri analys som delade in samtliga poster i tydliga kategorier - säkra att koppla ihop automatiskt, respektive fall som kräver en människas bedömning (till exempel om samma namn dyker upp två gånger samma år med olika roll, vilket kan tyda på en oklarhet i originaldokumentet) - och därefter en skarp körning som ENDAST rörde de säkra fallen. Av 818 berörda poster kunde 750 kopplas ihop automatiskt med full säkerhet; 66 lämnades medvetet orörda för framtida granskning. En upprepad körning direkt efteråt bekräftade att exakt noll ytterligare ändringar gjordes - ett bevis på att processen är säker att köra om. Under arbetet upptäcktes dessutom att två delar av systemet som skapar nya styrelseposter aldrig satte den nya identitetsnyckeln alls - vilket hade återskapat samma lucka vid varje ny årsredovisningsimport. Båda rättades i samma veva.",
    status: "COMPLETED",
    category: "STYRELSE_KONTAKT",
    order: 243,
  },

  {
    id: "BRF-145-PERSONREVIEW",
    date: "2026-09-17",
    title: "Nytt granskningsflöde för de styrelseposter en automatisk körning inte vågade koppla ihop",
    summary:
      "Föregående sprint kopplade automatiskt ihop 750 styrelseposter som säkert avsåg samma person över flera år, men lämnade medvetet 66 poster (fördelade på 21 fall, sju föreningar) orörda eftersom underlaget inte var entydigt nog för en automatisk bedömning. Den här sprinten byggde ett nytt granskningsflöde där en handläggare kan se HELA underlaget för varje sådant fall sida vid sida - namn, roll, år, vilket dokument och vilken sida uppgiften kommer ifrån - och fatta ett tydligt, spårbart beslut: samma person, olika personer, eller att det inte går att avgöra just nu. Genomgången av samtliga 21 fall visade att de föll i bara två, väl förklarade mönster: antingen är personen ordförande/kassör/sekreterare OCH nämns separat som vanlig ledamot samma år (vilket är fullt normalt - en ordförande är formellt även ledamot), eller så nämns exakt samma person med samma roll flera gånger för att flera olika årsredovisningar råkar beskriva samma räkenskapsår. Inget av de 21 fallen visade sig vara en genuin, oförklarlig rollkonflikt. Tre representativa fall gicks igenom och beslutades under sprinten som ett bevis på att flödet fungerar skarpt i praktiken; resterande arton fall lämnades medvetet kvar i kön för en riktig, framtida granskning - inget godkändes per automatik bara för att mönstret såg bekant ut.",
    status: "COMPLETED",
    category: "STYRELSE_KONTAKT",
    order: 244,
  },

  {
    id: "BRF-147-ARSREDOVISNING-TACKNING",
    date: "2026-09-18",
    title: "Kartlagt varför de flesta föreningar ännu saknar en aktuell årsredovisning - och varför fler sökningar inte ensamt löser det",
    summary:
      "En grundlig kartläggning av samtliga aktiva föreningar visade att 87 procent i dagsläget saknar en årsredovisning av något år alls, och att bara drygt 1 procent har en från 2025. Två kontrollerade, verkliga testsökningar mot ett urval föreningar utan tidigare träff gav inga nya, aktuella årsredovisningar - vilket i sig är ett viktigt resultat, inte ett misslyckande: det visar att den egentliga flaskhalsen inte är för få sökförsök, utan att de allra flesta föreningar saknar en känd egen webbadress att söka mot i första hand (endast drygt 3 procent har en, och nästan alla av dem har redan sökts igenom). Femton redan hittade, men ännu inte importerade, dokument granskades tekniskt en efter en - ingen av dem uppfyllde kraven för att importeras automatiskt utan mänsklig kontroll, och granskningen avslöjade konkret varför: en påstådd årsredovisning visade sig vara en handling från Kronofogden, och en annan ett mötesprotokoll snarare än en verklig årsredovisning. Samtliga femton ligger kvar i dokumentinkorgen för en handläggares bedömning. Rekommendationen inför nästa steg är därför en sprint som fokuserar på att hitta föreningarnas webbadresser - inte fler sökningar av samma sort.",
    status: "COMPLETED",
    category: "WEBB_DOKUMENTDISCOVERY",
    order: 245,
  },

  // --- Planerat / ej påbörjat ---
  {
    id: "AVTALSRADAR",
    date: "Planerat",
    title: "Avtalsradar",
    summary:
      "Nämnt i projektets grundcharter som ett långsiktigt syfte - ingen sprint hittills.",
    status: "PLANNED",
    category: "TV_BREDBAND",
    order: 138,
  },
  {
    id: "PROSPEKTERINGSANALYS",
    date: "Planerat",
    title: "Prospekteringsanalys",
    summary:
      "Nämnt i projektets grundcharter som ett långsiktigt syfte - ingen sprint hittills.",
    status: "PLANNED",
    category: "DASHBOARD",
    order: 139,
  },
  {
    id: "AUTENTISERING",
    date: "Planerat",
    title: "Autentisering/inloggning",
    summary:
      "Inte påbörjat i någon sprint - användarmodellen är i dagsläget bara en minimal referenstabell.",
    status: "PLANNED",
    category: "ARBETSFLODE",
    order: 140,
  },
];

// ---------------------------------------------------------------------------
// Datakällor & integrationer
// ---------------------------------------------------------------------------

export type DataSourceStatus =
  "AKTIV" | "STUB" | "PLANERAD" | "AVVISAD" | "EJ_INTEGRERAD";

export const DATA_SOURCE_STATUS_LABELS: Record<DataSourceStatus, string> = {
  AKTIV: "Aktiv",
  STUB: "Stub (ej implementerad)",
  PLANERAD: "Planerad",
  AVVISAD: "Avvisad (NO-GO)",
  EJ_INTEGRERAD: "Ej integrerad",
};

export const DATA_SOURCE_STATUS_STYLES: Record<DataSourceStatus, string> = {
  AKTIV: "bg-green-100 text-green-700",
  STUB: "bg-slate-100 text-slate-600",
  PLANERAD: "bg-blue-100 text-blue-700",
  AVVISAD: "bg-red-100 text-red-700",
  EJ_INTEGRERAD: "bg-slate-100 text-slate-500",
};

export interface DataSourceEntry {
  name: string;
  role: string;
  introducedIn: string;
  status: DataSourceStatus;
}

/**
 * Endast källor som faktiskt förekommer i projektets dokumentation. "Allabolag"
 * (allabolag.se) efterforskades EXPLICIT (sökt case-okänsligt i hela
 * kodbasen/dokumentationen) - noll träffar hittades. Det ska INTE förväxlas
 * med allabrf.se (utan "bolag"), som är väldokumenterat och aktivt sedan
 * BRF-015. Allabolag är därför medvetet UTELÄMNAT här - att lista det hade
 * varit att gissa fram en integration som inte finns.
 */
export const DATA_SOURCES: DataSourceEntry[] = [
  {
    name: "Bolagsverket",
    role: "Officiell verifieringskälla för juridisk identitet/organisationsform - bekräftar varje ny population-kandidat innan granskning, samt import/kontroll/apply för befintliga BRF:er.",
    introducedIn: "BRF-004D, BRF-019E",
    status: "AKTIV",
  },
  {
    name: "SCB Företagsregister",
    role: "Sedan BRF-024A den officiella populationskällan - avgör vilka BRF:er som saknas i portalen per kommun, samt källa till föreningens telefon/e-post.",
    introducedIn: "BRF-023A → BRF-024B",
    status: "AKTIV",
  },
  {
    name: "SCB PxWebApi (Statistikdatabasen)",
    role: "Officiell statistikkälla (befolkning, bostadsbestånd, byggnadsperiod) för Statistik-sidan och kommunregistret.",
    introducedIn: "BRF-020B, BRF-020C",
    status: "AKTIV",
  },
  {
    name: "SvenskBRF (svenskbrf.se)",
    role: "Kompletterande katalogkälla för population discovery (sekundär till SCB sedan BRF-024A). Avvisad (NO-GO) som connector för styrelse-/kontaktdataextraktion.",
    introducedIn: "BRF-019A/B (population), BRF-016 (connector, avvisad)",
    status: "AKTIV",
  },
  {
    name: "allabrf.se",
    role: "Den enda aktiva connectorn för strukturerad enrichment (org.nr/lägenhetsantal) av redan kända BRF:er.",
    introducedIn: "BRF-015",
    status: "AKTIV",
  },
  {
    name: "SBC (hemsida.sbc.se)",
    role: "Publikt, oautentiserat API för metadata/dokumentlistor hos föreningar som hostas av SBC. Faktisk fil-nedladdning medvetet blockerad av källans robots.txt.",
    introducedIn: "BRF-020A2 → BRF-020A4",
    status: "AKTIV",
  },
  {
    name: "Brave Search API (SearchProvider)",
    role: "Möjliggör webbplats-/dokumentdiscovery för BRF:er utan känd webbplats. Konfigurerad och live-pilotad - kostnadsgate/förbrukningsredovisning krävs innan skarp körning.",
    introducedIn:
      "Arkitektur BRF-024D, leverantör vald BRF-024E, första livepilot BRF-024E1",
    status: "AKTIV",
  },
  {
    name: "HSB / Riksbyggen (regionala webbplatser)",
    role: 'Riktad site:hsb.se/site:riksbyggen.se-sökning via SearchProvider ("Kompletterande källor") - egen budget, samma identitetsverifiering som övrig discovery. Aktiverad som standard.',
    introducedIn:
      "Undersökta BRF-004/BRF-004B/BRF-019A, implementerade BRF-026B",
    status: "AKTIV",
  },
  {
    name: "Bolagsverket/SCB officiell bulkfil",
    role: "Tänkt som en gratis, komplett populationskälla. bolagsverket.se var genomgående bot-/CAPTCHA-skyddat genom flera sprintars försök.",
    introducedIn: "Nämnd BRF-019A",
    status: "AVVISAD",
  },
  {
    name: "Lantmäteriet (Belägenhetsadress Direkt)",
    role: "Officiellt adressregister - fastighets-/lägenhetscentrerat, inte organisationscentrerat, och därför en enrichment-källa snarare än en populationskälla. Teknisk förundersökning gjord mot verifieringsmiljön: inloggningen (OAuth2) fungerar och ger ett giltigt åtkomstbevis, men uppslag mot adressregistret nekas - våra uppgifter har bara den allmänna grundbehörighet varje ansluten applikation får, inte den särskilda behörighet produkten kräver. Väntar på prenumeration/juridisk prövning hos Lantmäteriet; koden är färdig och kan köras om direkt när behörigheten är på plats.",
    introducedIn: "Utvärderad BRF-019A, teknisk probe BRF-103A",
    status: "EJ_INTEGRERAD",
  },
  {
    name: "Mäklarsajter (Hemnet m.fl.)",
    role: 'Riktad site:hemnet.se-sökning via SearchProvider ("Kompletterande källor"), samma identitetsverifiering och robots.txt-respekt som övrig discovery. Hemnets användarvillkor har tidigare flaggats mot automatiserad hämtning - källan är därför AVSTÄNGD SOM STANDARD, en administratör måste medvetet aktivera den i /settings efter att ha läst varningstexten.',
    introducedIn: "Utvärderade BRF-004C-A/BRF-019A, implementerade BRF-026B",
    status: "AKTIV",
  },
];
