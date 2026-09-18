import { SearchIntent, SearchResultItem } from './search-provider.interface';
import {
  ForbiddenUrlError,
  parseAllowedUrl,
} from '../document-discovery/safe-fetch/url-guard';
import { normalizeUrlForCrawl } from '../document-discovery/providers/normalize-url';

/**
 * BRF-024D DEL 14: konservativ, deterministisk klassificering utifrån URL/
 * titel/snippet/filändelse/mimeType - ALDRIG en identitetsbedömning (den
 * görs separat, se search-identity.ts, EFTER SafeFetch/identitetskontroll).
 * En sökträff vars titel innehåller "BRF" klassificeras alltså inte som mer
 * trovärdig än någon annan - klassificeringen avgör bara VILKEN typ av
 * granskning (webbplats/dokument) resultatet är kandidat för.
 */
export type SearchResultClassification =
  | 'POTENTIAL_WEBSITE'
  | 'POTENTIAL_ANNUAL_REPORT'
  // BRF-026A DEL 9: EGEN klassificering (inte återanvänd
  // POTENTIAL_ANNUAL_REPORT) - en MANAGEMENT_REPORT-sökning ska bara
  // plocka upp träffar som faktiskt ser ut som en förvaltningsberättelse,
  // inte alla PDF-liknande träffar oavsett vilket ord de innehåller.
  | 'POTENTIAL_MANAGEMENT_REPORT'
  // BRF-026B: träffar från en riktad `site:hsb.se`/`site:riksbyggen.se`
  // respektive `site:hemnet.se`-sökning - domänen är redan avgränsad av
  // SJÄLVA QUERYN (inte en frisökning som behöver DIRECTORY-filtrering),
  // så KNOWN_DIRECTORY_HOSTNAMES nedan gäller INTE dessa två avsikter
  // (den listan skulle annars felaktigt kasta bort exakt de hsb.se/
  // riksbyggen.se-träffar denna sökning avsiktligt letar efter).
  | 'POTENTIAL_MANAGER_PAGE'
  | 'POTENTIAL_BROKER_PAGE'
  | 'DIRECTORY'
  | 'IRRELEVANT'
  | 'UNSAFE_URL'
  | 'DUPLICATE';

const ANNUAL_REPORT_KEYWORDS = ['årsredovisning', 'annual report'];
// BRF-026A DEL 9: samma princip som ANNUAL_REPORT_KEYWORDS - en RÅ,
// osäkrad discovery-signal (titel/snippet/URL), ALDRIG en verifiering.
const MANAGEMENT_REPORT_KEYWORDS = [
  'förvaltningsberättelse',
  'forvaltningsberattelse',
];
const PDF_EXTENSION_RE = /\.pdf(\?|#|$)/i;

/**
 * BRF-024E DEL 14/15: kända katalog-/förvaltar-/registersidor - en träff här
 * FÅR ALDRIG automatiskt klassificeras som en BRF:s officiella webbplats,
 * oavsett hur väl identitetskontrollen (org.nr på sidan m.m.) passerar. En
 * katalogsidas ENDA roll i denna arkitektur är som en potentiell ledtråd
 * (synlig i förhandsgranskningen, DEL 16) - den blir ALDRIG ett urvalsbart
 * "möjlig webbplats"-kort och kan därför strukturellt aldrig bli en
 * ExternalSourceCandidate via denna väg. Explicit inkluderat: allabolag.se
 * (BRF-024D/E DEL 15 - projektets historik nämner ALDRIG en aktiv Allabolag-
 * integration, men domänen listas här som en försiktighetsåtgärd eftersom
 * den, precis som hitta.se/ratsit.se, är en generisk företagskatalog som kan
 * nämna ett korrekt org.nr utan att vara föreningens egen sida).
 */
// BRF-024E1: EMPIRISKT verifierat via en riktig Brave-livepilot
// (2026-08-24, 5 riktiga Partille-BRF:er) - allabrf.se och bolagsfakta.se
// gav BÅDA en VERY_HIGH-identitetsträff (rätt namn/org.nr på sidan) för
// samtliga 4 BRF:er utan känd webbplats i piloten, trots att INGEN av
// dem är föreningens egen domän. Detta bekräftar exakt den risk DEL 14/15
// beskriver: identitetskontrollen (VERY_HIGH) svarar på frågan "är detta
// RÄTT FÖRENING?" - INTE på frågan "är detta föreningens EGNA officiella
// webbplats?". En katalog-/arkivsida kan legitimt ha VERY_HIGH identitet
// (den nämner ju föreningens riktiga namn/org.nr) utan att vara källtypen
// OFFICIAL_WEBSITE - dessa två begrepp får ALDRIG blandas ihop. Denna
// lista styr UTESLUTANDE OFFICIAL_WEBSITE-klassificeringen (se
// classifySearchResult nedan - kontrollen görs bara i OFFICIAL_WEBSITE-
// grenen) - domänerna är FORTSATT fullt användbara för ANNUAL_REPORT-
// sökningar/lokal dokumentcrawl (allabrf.se visade sig faktiskt vara ett
// giltigt PDF-arkiv med riktiga årsredovisningar i samma pilot) och för
// vanlig dokument-/identitetskontroll av enskilda fynd.
// BRF-050 DEL 3: EMPIRISKT verifierat via en riktig, skarp Brave-körning mot
// 13 Göteborgs-BRF:er utan känd webbplats - `krafman.se` och
// `syna.se`/`upplysningar.syna.se` fick BÅDA VERY_HIGH-identitetsträffar
// (rätt namn/org.nr) för flera BRF:er, blev därför automatiskt godkända
// BRF_WEBSITE-kandidater, och gav vid crawl INGEN styrelsedata - värre, för
// tre BRF:er (Norra Liden, Sybågen i Lunden, Öster om Heden) extraherades
// aggregatorsidans EGEN generiska kontaktuppgift (t.ex. "support@syna.se",
// boolag.se:s egen växelnummer) och lagrades felaktigt som en BRF_GENERAL-
// kontakt för just DEN BRF:en - en verklig databesmittning, upptäckt och
// rättad (rejected) i samma sprint. `boolag.se` (redan känd sedan BRF-048
// men aldrig kodifierad här - bara manuellt deprioriterad i en engångs-
// batchordning) läggs till av samma skäl. `hittabrf.se`/`anbudskollen.se`/
// `brfdata.se` (BRF-048:s ursprungliga tre, av samma anledning aldrig
// kodifierade förrän nu) samt `booli.se`/`hemnet.se`/`lansfast.se`/
// `boappa.se`/`nyvymaklare.se` (mäklar-/bostadsannonssidor - samma
// grundmönster: kan nämna rätt org.nr utan att vara föreningens egen sida)
// läggs till proaktivt av samma, redan bekräftade princip.
// BRF-058 DEL 7: EMPIRISKT verifierat via BRF-058:s egen pilotkörning (30
// BRF:er utan känd webbplats, riktig Brave-körning) - `kreditrapporten.se`
// och `northdata.com` gav BÅDA VERY_HIGH-identitetsträffar (rätt namn/org.nr)
// för flera BRF:er i piloten trots att INGEN av dem är föreningens egen
// domän (rena kreditupplysnings-/företagsdata-sajter, samma mönster som
// bolagsfakta.se/allabolag.se ovan). Ingen felaktig skrivning till
// Brf.website skedde (kandidaterna stod redan PENDING i väntan på mänsklig
// granskning), men domänerna läggs till proaktivt av samma skäl som övriga.
const KNOWN_DIRECTORY_HOSTNAMES = [
  'allabolag.se',
  'hitta.se',
  'ratsit.se',
  'merinfo.se',
  'proff.se',
  'eniro.se',
  'svenskbrf.se',
  'hsb.se',
  'riksbyggen.se',
  'sbc.se',
  'allabrf.se',
  'bolagsfakta.se',
  'krafman.se',
  'syna.se',
  'boolag.se',
  'hittabrf.se',
  'anbudskollen.se',
  'brfdata.se',
  'booli.se',
  'hemnet.se',
  'lansfast.se',
  'boappa.se',
  'nyvymaklare.se',
  'kreditrapporten.se',
  'northdata.com',
  // BRF-069: upptäckt via LIVE-verifiering av website-review-sidan i
  // webbläsaren (Bostadsrättsföreningen Hagåker Park fick VERY_HIGH och
  // rekommendationen GODKÄNN för en Northdata-sida) - samma
  // företagsdatatjänst som northdata.com ovan, bara på den tyska
  // landsdomänen (identiskt URL-mönster: ".../ON%7696152219"). Endast denna
  // EMPIRISKT OBSERVERADE variant tillagd - inga andra Northdata-landsdomäner
  // gissade utan egen evidens.
  'northdata.de',
  // BRF-069: två ytterligare fynd från SAMMA live-verifiering. Verifierade
  // separat (en enskild, respektfull sidhämtning vardera) innan tillägg:
  // jensnylander.com är ett AI-baserat verktyg för att kartlägga kommuners/
  // regioners fakturor ("leverantörer" = mottagare av kommunala betalningar,
  // INTE föreningens egen sida) - en riktig kandidat (Bostadsrättsföreningen
  // Holme Hill) fick VERY_HIGH på just en sådan "leverantörssida".
  'jensnylander.com',
  // lundin.se = Lundin Fastighetsbyrå, en riktig mäklarfirma i Göteborg -
  // exakt samma mönster som hemnet.se/svenskfast.se/lansfast.se ovan (en
  // objektbeskrivningssida, inte föreningens egen webbplats). En riktig
  // kandidat (Bostadsrättsföreningen Kvarnbytornet) fick HIGH på en sådan sida.
  'lundin.se',
  // Ytterligare tre fynd från SAMMA live-verifiering, samtliga bekräftade
  // via en enskild, respektfull sidhämtning innan tillägg:
  // brfinfo.se - en uttrycklig BRF-sökkatalog ("Sök BRF — org.nr, adress
  // och kontakt"), samma kategori som hittabrf.se/brfdata.se.
  'brfinfo.se',
  // slussen.biz - en generell företagsuppslagstjänst (URL-mönstret
  // "/Home/MainOrganizationPage?orgId=..." avslöjar detta), samma kategori
  // som allabolag.se/proff.se/merinfo.se.
  'slussen.biz',
  // rating.se - samma generella företagsuppslagsmönster
  // ("/detail/overview/<organisationsnummer>"), samma kategori som ratsit.se.
  'rating.se',
  // BRF-070 DEL 1: hittad under Website Review Batch 2 (HSB Brf Betel i
  // Göteborg fick HIGH identitetskonfidens - namn+adress+kommun - på just
  // en sådan katalogsida). "Öppettider.nu" är en generell svensk företags-
  // öppettidskatalog (sidtitel: "Öppettider, adress & kontakt", med en
  // sök-/marketplace-funktion för företag), inte en enskild förenings egen
  // webbplats - samma kategori som brfinfo.se/slussen.biz/rating.se ovan.
  // Lagras i sitt redan ASCII-normaliserade Punycode-format
  // ("xn--ppettider-z7a.nu") - `new URL(...)` konverterar ALLTID en
  // Unicode-domän (t.ex. bokstavligt "öppettider.nu") till exakt denna
  // Punycode-sträng innan `.hostname` någonsin läses, så ingen separat
  // Unicode-normaliseringslogik behövs här (verifierat i regressionstestet
  // nedan med en bokstavlig Unicode-URL som indata).
  'xn--ppettider-z7a.nu',
  // BRF-063 DEL 12: empiriskt verifierat via en riktig 150-BRF-körning -
  // cylex.se är en europeisk företagskatalog (samma mönster som allabolag.se/
  // hitta.se ovan). En sida för "HSB Brf Bockemossen i Partille" fick
  // VERY_HIGH identitetskonfidens (org.nr-matchning på katalogsidan) och
  // skapades som en BRF_WEBSITE-kandidat - korrekt kvar som PENDING (ingen
  // felaktig skrivning till Brf.website skedde), men domänen läggs till
  // proaktivt av samma skäl som övriga kataloger ovan.
  'cylex.se',
  // BRF-068 DEL 4: hittad under en global inventering av samtliga BRF_WEBSITE-
  // kandidaters domäner - "Svensk Fastighetsförmedling"s mäklarsida, exakt
  // samma mönster som hemnet.se/lansfast.se nedan (bostadsannons-URL:er som
  // https://www.svenskfast.se/bostadsratt/vastra-gotaland/molndal/...).
  // Två verkliga kandidater (Häradsgatan 26-30, Kvarnbyfallet) hade båda fått
  // VERY_HIGH identitetskonfidens (adress-/namnmatchning på annonssidan) -
  // korrekt kvar PENDING (aldrig skrivna till Brf.website), men domänen läggs
  // till proaktivt av samma skäl som de andra mäklarsajterna.
  'svenskfast.se',
  // BRF-068 DEL 10/12: generiska molnlagrings-/CDN-värdnamn - hittade under
  // en global inventering av dokumentkandidaters domäner för BRF:er utan
  // känd webbplats. Dessa är ALDRIG en enskild förenings egen domän, bara
  // generisk infrastruktur som råkar leverera en fil (`storage.googleapis.com`
  // för Brf Björcksgatan 1937, `NNNNNNNN.delivery.rocketcdn.me` - en
  // WP Rocket-CDN-nod med ett slumpmässigt subdomänsprefix per sajt - delad
  // av minst två olika, orelaterade föreningar: Brf Kvarnfallet i Sävedalen
  // och Brf Axet).
  'storage.googleapis.com',
  'delivery.rocketcdn.me',
  // BRF-140 (efter BRF-139/-098): Fastighetsbyrån - samma mönster som
  // svenskfast.se/lundin.se ovan (en objektbeskrivningssida, aldrig
  // föreningens egen webbplats). Domänen är POLICY_DISABLED för discovery
  // (se broker-source-registry.ts) - detta är ENDAST en klassificerings-
  // korrigering så en sådan URL aldrig av misstag tolkas som BRF:ens egen
  // sida om den skulle förekomma (t.ex. i ett redan befintligt
  // kandidatunderlag). .se omdirigerar till .com (BRF-139) - båda listade.
  // media.fastighetsbyran.se är den separata värden för dokumentfilerna.
  'fastighetsbyran.se',
  'fastighetsbyran.com',
  'media.fastighetsbyran.se',
];

export function isKnownDirectoryHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return KNOWN_DIRECTORY_HOSTNAMES.some(
    (domain) => host === domain || host.endsWith(`.${domain}`),
  );
}

/**
 * BRF-072A DEL 14/15: EN delad anledningstext för "denna kandidat är en känd
 * katalog/aggregator" - används BÅDE av historisk reconciliation
 * (website-review.service.ts) och av framtida discovery-tidpunktens direkta
 * klassificering (external-sources.service.ts) - samma text oavsett när
 * avvisningen sker.
 */
export const DIRECTORY_REJECT_REASON =
  'Automatiskt avvisad: känd katalog/aggregator kan inte användas som officiell BRF-webbplats.';

function looksLikeAnnualReport(item: SearchResultItem): boolean {
  const haystack = `${item.title} ${item.snippet} ${item.url}`.toLowerCase();
  if (ANNUAL_REPORT_KEYWORDS.some((kw) => haystack.includes(kw))) return true;
  if (item.mimeType === 'application/pdf') return true;
  return PDF_EXTENSION_RE.test(item.url);
}

/** BRF-026A DEL 9: samma princip som `looksLikeAnnualReport` - en PDF-signal (mimeType/filändelse) räcker ensam, annars krävs det egna nyckelordet. */
function looksLikeManagementReport(item: SearchResultItem): boolean {
  const haystack = `${item.title} ${item.snippet} ${item.url}`.toLowerCase();
  if (MANAGEMENT_REPORT_KEYWORDS.some((kw) => haystack.includes(kw)))
    return true;
  if (item.mimeType === 'application/pdf') return true;
  return PDF_EXTENSION_RE.test(item.url);
}

/**
 * DEL 12: normaliserar en sökträffs URL för dedup - återanvänder EXAKT samma
 * `normalizeUrlForCrawl()` som redan används för crawl-dedup (BRF-020A), ingen
 * parallell normaliseringsfunktion.
 */
export function normalizeSearchResultUrl(rawUrl: string): string | null {
  try {
    const url = parseAllowedUrl(rawUrl);
    return normalizeUrlForCrawl(url);
  } catch {
    return null;
  }
}

export function classifySearchResult(
  item: SearchResultItem,
  intent: SearchIntent,
): SearchResultClassification {
  let parsed: URL;
  try {
    parsed = parseAllowedUrl(item.url);
  } catch (err) {
    if (err instanceof ForbiddenUrlError) return 'UNSAFE_URL';
    return 'UNSAFE_URL';
  }

  if (intent === 'ANNUAL_REPORT') {
    return looksLikeAnnualReport(item)
      ? 'POTENTIAL_ANNUAL_REPORT'
      : 'IRRELEVANT';
  }
  if (intent === 'MANAGEMENT_REPORT') {
    return looksLikeManagementReport(item)
      ? 'POTENTIAL_MANAGEMENT_REPORT'
      : 'IRRELEVANT';
  }
  // BRF-026B: queryn är redan `site:`-avgränsad till exakt rätt domän - varje
  // säkert (icke-UNSAFE_URL) resultat är per definition en kandidatsida,
  // ingen ytterligare titel-/URL-heuristik behövs (identitetskontrollen,
  // samma evidensbaserade gate som Steg 2, avgör om det FAKTISKT är rätt
  // förening).
  if (intent === 'MANAGER_PAGE') return 'POTENTIAL_MANAGER_PAGE';
  if (intent === 'BROKER_SITE') return 'POTENTIAL_BROKER_PAGE';

  // OFFICIAL_WEBSITE: en katalog-/förvaltarsida är ALDRIG en webbplatskandidat,
  // oavsett vad identitetskontrollen senare skulle hitta på sidan (DEL 14/15).
  if (isKnownDirectoryHost(parsed.hostname)) return 'DIRECTORY';
  // En PDF-/dokumentträff är inte heller en webbplatskandidat.
  if (looksLikeAnnualReport(item) || looksLikeManagementReport(item))
    return 'IRRELEVANT';
  return 'POTENTIAL_WEBSITE';
}

export interface ClassifiedRawResult {
  item: SearchResultItem;
  query: string;
  intent: SearchIntent;
  normalizedUrl: string | null;
  /** DUPLICATE = en tidigare rad i SAMMA batch hade redan samma normaliserade URL. */
  classification: SearchResultClassification;
}

/**
 * Klassificerar den RÅA (icke-hopslagna) resultatlistan, i den ordning den
 * kom in - andra och senare förekomster av samma normaliserade URL blir
 * DUPLICATE. Används för transparens/statistik ("antal råa resultat" vs
 * "antal deduplicerade resultat" i preview-svaret, DEL 21/34) - den
 * hopslagna vyn som faktiskt visas för granskning kommer alltid från
 * `dedupeSearchResults()` nedan.
 */
export function classifyRawSearchResults(
  items: Array<{ item: SearchResultItem; query: string; intent: SearchIntent }>,
): ClassifiedRawResult[] {
  const seenUrls = new Set<string>();
  return items.map(({ item, query, intent }) => {
    const normalizedUrl = normalizeSearchResultUrl(item.url);
    const key = normalizedUrl ?? `UNSAFE:${item.url}`;
    const isDuplicate = seenUrls.has(key);
    seenUrls.add(key);
    return {
      item,
      query,
      intent,
      normalizedUrl,
      classification: isDuplicate
        ? 'DUPLICATE'
        : classifySearchResult(item, intent),
    };
  });
}

export interface DedupedSearchObservation {
  normalizedUrl: string;
  /** Originalvärdet från det FÖRSTA fyndet (bäst rank behålls, se dedupeSearchResults). */
  title: string;
  snippet: string;
  mimeType?: string;
  classification: SearchResultClassification;
  /** Bästa (lägsta) rank över samtliga queries som hittade denna URL. */
  bestRank: number;
  /** Provenance: samtliga (query, intent, rank) som ledde till denna observation - DEL 13/27. */
  foundByQueries: Array<{ query: string; intent: SearchIntent; rank: number }>;
}

/**
 * BRF-024D DEL 13: samma URL funnen av flera queries blir EN observation i
 * förhandsgranskningen, men provenance (vilka queries, bästa rank) bevaras -
 * ingen dublett bara för att två query-varianter hittade samma sida.
 */
export function dedupeSearchResults(
  items: Array<{ item: SearchResultItem; query: string; intent: SearchIntent }>,
): DedupedSearchObservation[] {
  const byUrl = new Map<string, DedupedSearchObservation>();

  for (const { item, query, intent } of items) {
    const normalizedUrl = normalizeSearchResultUrl(item.url);
    const classification = classifySearchResult(item, intent);
    const key = normalizedUrl ?? `UNSAFE:${item.url}`;

    const existing = byUrl.get(key);
    if (!existing) {
      byUrl.set(key, {
        normalizedUrl: normalizedUrl ?? item.url,
        title: item.title,
        snippet: item.snippet,
        mimeType: item.mimeType,
        classification,
        bestRank: item.rank,
        foundByQueries: [{ query, intent, rank: item.rank }],
      });
      continue;
    }

    existing.bestRank = Math.min(existing.bestRank, item.rank);
    existing.foundByQueries.push({ query, intent, rank: item.rank });
  }

  return Array.from(byUrl.values());
}
