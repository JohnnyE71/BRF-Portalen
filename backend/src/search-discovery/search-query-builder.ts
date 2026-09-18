import { SearchIntent, SearchQuery } from './search-provider.interface';
import { SearchContext } from './search-context';
import { SEARCH_BUDGET } from './search-budget';
import { DocumentType } from '../../generated/prisma/client';

/**
 * BRF-024D DEL 9/10: deterministisk query-byggare. Bygger EXAKT de
 * frågemönster sprintuppdraget ger som exempel - detta är query-STRUKTUR,
 * INTE URL-gissning (ingen fråga innehåller eller antar en specifik domän/
 * sökväg). Samma SearchContext ger alltid EXAKT samma queries i EXAKT samma
 * ordning (ingen slump, ingen tidsstämpel i frågetexten).
 *
 * Normaliserar whitespace, deduplicerar (två intents kan råka bygga samma
 * fråga, t.ex. om kommun saknas), och kapar hårt vid
 * SEARCH_BUDGET.MAX_QUERIES_PER_BRF - skickar ALDRIG fler frågor än
 * nödvändigt eller fler än taket, oavsett hur många intents efterfrågas.
 */

function normalizeWhitespace(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

function quote(value: string): string {
  return `"${normalizeWhitespace(value)}"`;
}

function buildOfficialWebsiteQueries(context: SearchContext): string[] {
  const queries: string[] = [];
  if (context.officialName) {
    queries.push(quote(context.officialName));
    if (context.municipality) {
      queries.push(`${quote(context.officialName)} ${context.municipality}`);
    }
  }
  if (context.organisationNumber) {
    queries.push(quote(context.organisationNumber));
  }
  return queries;
}

/**
 * BRF-024E3 DEL 2-4: omordnad efter ett genuint fynd i FAS C:s livepilot
 * (BRF-024E1) - med standardbudgeten på 2 queries/BRF (DEL 16) konsumerade
 * den GAMLA ordningen (namn+"årsredovisning", namn+"årsredovisning" pdf)
 * BÅDA queryplatserna på rent namnbaserade frågor; org.nr-frågorna byggdes
 * fortfarande men nåddes ALDRIG av `.slice(0, queriesPerBrf)` i
 * search-discovery-pipeline.service.ts. Org.nr är vår starkaste
 * identitetssignal (DEL 4) och en generisk katalog-/annonssida råkar sällan
 * matcha ett EXAKT org.nr lika ofta som den råkar nämna föreningens namn +
 * ordet "årsredovisning" - så den nya ordningen garanterar att BÅDA
 * signalerna (namn OCH org.nr) hinner provas inom en 2-query-budget, och
 * att VARJE query är dokumentorienterad från början (alltid "pdf"/
 * filetype:pdf - aldrig en ren informationsfråga, DEL 5).
 */
function buildAnnualReportQueries(context: SearchContext): string[] {
  const queries: string[] = [];
  if (context.officialName) {
    queries.push(`${quote(context.officialName)} årsredovisning pdf`);
  }
  if (context.organisationNumber) {
    queries.push(`${quote(context.organisationNumber)} årsredovisning pdf`);
  }
  if (context.officialName) {
    queries.push(
      `${quote(context.officialName)} "årsredovisning" filetype:pdf`,
    );
  }
  if (context.organisationNumber) {
    queries.push(`${quote(context.organisationNumber)} filetype:pdf`);
  }
  return queries;
}

/**
 * BRF-026A DEL 9: samma årslösa mönster som `buildAnnualReportQueries()`,
 * för `buildSearchQueries()`s generella "sök båda intents"-väg
 * (SearchDiscoveryService, oförändrad). Den NYA, årtalsmedvetna
 * målsökningen (Steg 4-pipelinen) använder istället
 * `buildDocumentTargetQueries()` nedan.
 */
function buildManagementReportQueries(context: SearchContext): string[] {
  const queries: string[] = [];
  if (context.officialName) {
    queries.push(`${quote(context.officialName)} förvaltningsberättelse pdf`);
  }
  if (context.organisationNumber) {
    queries.push(
      `${quote(context.organisationNumber)} förvaltningsberättelse pdf`,
    );
  }
  return queries;
}

const DOCUMENT_TYPE_QUERY_TERM: Partial<Record<DocumentType, string>> = {
  ANNUAL_REPORT: 'årsredovisning',
  MANAGEMENT_REPORT: 'förvaltningsberättelse',
};

/**
 * BRF-026A DEL 9: den nya, årtals- OCH dokumenttypsmedvetna query-byggaren
 * för ETT konkret dokumentmål (t.ex. "årsredovisning 2025") - EXAKT
 * sprintuppdragets egna exempel: namn+typ+år+pdf, sedan org.nr+typ+år+pdf
 * (samma ordning som `buildAnnualReportQueries()` redan etablerat - org.nr
 * är den starkaste identitetssignalen och ska alltid rymmas inom en liten
 * budget, BRF-024E3). Bygger MEDVETET bara dessa två - fler varianter hade
 * riskerat en query-explosion när flera mål (typer × år) redan konkurrerar
 * om samma, hårt begränsade `queriesPerBrf`-budget (DEL 9: "Skapa inte en
 * queryexplosion").
 */
export function buildDocumentTargetQueries(
  context: SearchContext,
  documentType: DocumentType,
  fiscalYear: number,
): SearchQuery[] {
  const term = DOCUMENT_TYPE_QUERY_TERM[documentType];
  if (!term) return [];
  const intent: SearchIntent =
    documentType === DocumentType.MANAGEMENT_REPORT
      ? 'MANAGEMENT_REPORT'
      : 'ANNUAL_REPORT';
  const queries: SearchQuery[] = [];
  if (context.officialName) {
    queries.push({
      query: normalizeWhitespace(
        `${quote(context.officialName)} ${term} ${fiscalYear} pdf`,
      ),
      intent,
      maxResults: SEARCH_BUDGET.MAX_RESULTS_PER_QUERY,
    });
  }
  if (context.organisationNumber) {
    queries.push({
      query: normalizeWhitespace(
        `${quote(context.organisationNumber)} ${term} ${fiscalYear} pdf`,
      ),
      intent,
      maxResults: SEARCH_BUDGET.MAX_RESULTS_PER_QUERY,
    });
  }
  return queries;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * BRF-026D: normaliserar ett lagrat BRF-namn till det KORTARE "kärn"-namn
 * HSB/Riksbyggen själva använder på sina egna föreningssidor - EMPIRISKT
 * verifierat mot tre riktiga hsb.se-sidor (DEL 1/2, pilot BRF-026C följdes
 * upp med en riktad undersökning): en sida heter där t.ex. "Anneberg -
 * Partille", ALDRIG det fulla databasnamnet "HSB Brf Anneberg i Partille".
 * En exakt frassökning på hela databasnamnet missar därför träffen (BRF-026C:
 * 0/5). Ren, deterministisk strängtransformation - INGEN gissning av URL/
 * domän/slug, bara vilka SÖKORD som skickas till en redan `site:`-avgränsad
 * sökning. Identitetskontrollen efter träff förblir OFÖRÄNDRAT strikt (DEL 7:
 * "bred discovery → strikt identity verification").
 */
export function normalizeManagerPageSearchName(
  officialName: string,
  municipality: string | null,
): string {
  let name = officialName.trim();
  // "HSB"/"HSB:s"/"Riksbyggen"/"Riksbyggens" förekommer aldrig i HSB/
  // Riksbyggens EGNA sidnamn - bara i det lagrade, mer formella BRF-namnet.
  name = name.replace(/^(HSB:?s?|Riksbyggens?)\s+/i, '');
  // Samma korta form ("Brf X") som HSB/Riksbyggen själva använder.
  name = name.replace(/^Bostadsrättsförening(en)?\b/i, 'Brf');
  // Ett lagrat namn slutar ofta på " i <kommun>" (t.ex. "... i Partille") -
  // det suffixet förekommer heller aldrig i HSB/Riksbyggens egna sidnamn.
  if (municipality) {
    const suffixRe = new RegExp(`\\s+i\\s+${escapeRegExp(municipality)}$`, 'i');
    name = name.replace(suffixRe, '');
  }
  return normalizeWhitespace(name);
}

/**
 * BRF-026B/026D: HSB/Riksbyggens regionala webbplatser är kända domäner
 * (hsb.se/riksbyggen.se) - inget URL-gissande, bara `site:`-avgränsade
 * sökningar. DEL 8/9 (BRF-026D): PRIMÄR query per domän är det
 * NORMALISERADE namnet + kommun (empiriskt bäst signal, se
 * normalizeManagerPageSearchName ovan); org.nr används ENDAST som FALLBACK-
 * query, och bara implicit via anroparens early-stop-loop (BRF-026C visade
 * att org.nr-träffar på hsb.se är inkonsekventa - fungerar för vissa
 * föreningars mäklarinfo-sida, inte andra) - håller det normala fallet vid
 * högst 1 query/domän, med org.nr som sista utväg innan NOT_FOUND.
 */
function buildManagerPageQueries(context: SearchContext): string[] {
  if (!context.officialName) return [];
  const normalizedName = normalizeManagerPageSearchName(
    context.officialName,
    context.municipality,
  );
  if (!normalizedName) return [];
  const nameTerm = context.municipality
    ? `${quote(normalizedName)} ${context.municipality}`
    : quote(normalizedName);
  const queries = [`site:hsb.se ${nameTerm}`, `site:riksbyggen.se ${nameTerm}`];
  if (context.organisationNumber) {
    queries.push(`site:hsb.se ${quote(context.organisationNumber)}`);
    queries.push(`site:riksbyggen.se ${quote(context.organisationNumber)}`);
  }
  return queries;
}

/** BRF-026B: samma princip som `buildManagerPageQueries()`, för mäklarsajter (Hemnet m.fl.) - EN query (hemnet.se), namnbaserad. */
function buildBrokerSiteQueries(context: SearchContext): string[] {
  if (!context.officialName) return [];
  return [`site:hemnet.se ${quote(context.officialName)}`];
}

/**
 * BRF-026B: bygger de riktade `site:hsb.se`/`site:riksbyggen.se`-frågorna
 * (Steg "Kompletterande källor" i pipelinen) - returnerar `SearchQuery[]`
 * direkt (inte bara strängar) eftersom denna, till skillnad från
 * `buildOfficialWebsiteQueries()`, anropas direkt av pipelinen (inte via
 * `buildSearchQueries()`s generella intent-loop).
 */
export function buildManagerPageQuerySet(
  context: SearchContext,
): SearchQuery[] {
  return buildManagerPageQueries(context).map((raw) => ({
    query: normalizeWhitespace(raw),
    intent: 'MANAGER_PAGE',
    maxResults: SEARCH_BUDGET.MAX_RESULTS_PER_QUERY,
  }));
}

/** BRF-026B: samma mönster som `buildManagerPageQuerySet()`, för mäklarsajter. */
export function buildBrokerSiteQuerySet(context: SearchContext): SearchQuery[] {
  return buildBrokerSiteQueries(context).map((raw) => ({
    query: normalizeWhitespace(raw),
    intent: 'BROKER_SITE',
    maxResults: SEARCH_BUDGET.MAX_RESULTS_PER_QUERY,
  }));
}

/**
 * BRF-024E1 DEL 3: EN enda, deterministisk webbplatsquery - Steg 2 i den
 * nya pipelinen får uttryckligen bara göra "högst 1 Brave-sökning" per
 * BRF, till skillnad från `buildSearchQueries(...,['OFFICIAL_WEBSITE'])`
 * som bygger upp till 3 varianter. Prioriterar namn+kommun (sprintuppdragets
 * egna exempel: `"<namn>" <kommun>`) - faller tillbaka till enbart namn,
 * sedan org.nr, om kommun/namn saknas. Returnerar `null` ENDAST om varken
 * namn, org.nr eller kommun finns (kan i praktiken aldrig hända - `name`
 * är obligatoriskt på `Brf`) - samma försiktighetsprincip som övriga
 * query-byggare: hellre ingen query än en tom/meningslös sådan.
 */
export function buildWebsiteOnlyQuery(
  context: SearchContext,
): SearchQuery | null {
  if (!context.officialName) return null;
  const query = context.municipality
    ? `${quote(context.officialName)} ${context.municipality}`
    : quote(context.officialName);
  return {
    query: normalizeWhitespace(query),
    intent: 'OFFICIAL_WEBSITE',
    maxResults: SEARCH_BUDGET.MAX_RESULTS_PER_QUERY,
  };
}

/**
 * Bygger den fullständiga, budget-begränsade, deduplicerade listan av
 * SearchQuery för en BRF. Ordningen (OFFICIAL_WEBSITE före ANNUAL_REPORT,
 * och inom varje intent i den ordning frågemönstren är listade ovan) är
 * medvetet stabil - den avgör vilka queries som prioriteras när taket nås.
 */
export function buildSearchQueries(
  context: SearchContext,
  intents: SearchIntent[],
  maxResultsPerQuery: number = SEARCH_BUDGET.MAX_RESULTS_PER_QUERY,
): SearchQuery[] {
  const seen = new Set<string>();
  const queries: SearchQuery[] = [];

  const intentBuilders: Record<SearchIntent, (c: SearchContext) => string[]> = {
    OFFICIAL_WEBSITE: buildOfficialWebsiteQueries,
    ANNUAL_REPORT: buildAnnualReportQueries,
    MANAGEMENT_REPORT: buildManagementReportQueries,
    // BRF-026B: dessa två anropas i praktiken ALDRIG via buildSearchQueries()
    // (pipelinen anropar buildManagerPageQuerySet()/buildBrokerSiteQuerySet()
    // direkt, se search-discovery-pipeline.service.ts) - inkluderade här
    // enbart för att `Record<SearchIntent, ...>` ska vara uttömmande.
    MANAGER_PAGE: buildManagerPageQueries,
    BROKER_SITE: buildBrokerSiteQueries,
  };

  for (const intent of intents) {
    const rawQueries = intentBuilders[intent](context);
    for (const raw of rawQueries) {
      if (queries.length >= SEARCH_BUDGET.MAX_QUERIES_PER_BRF) {
        return queries;
      }
      const normalized = normalizeWhitespace(raw);
      const dedupeKey = `${intent}:${normalized.toLowerCase()}`;
      if (!normalized || seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      queries.push({
        query: normalized,
        intent,
        maxResults: Math.min(
          maxResultsPerQuery,
          SEARCH_BUDGET.MAX_RESULTS_PER_QUERY,
        ),
      });
    }
  }

  return queries;
}
