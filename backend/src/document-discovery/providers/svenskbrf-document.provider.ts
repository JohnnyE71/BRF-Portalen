import { Injectable, Logger } from '@nestjs/common';
import * as cheerio from 'cheerio';
import {
  DiscoveryMethod,
  DocumentType,
} from '../../../generated/prisma/client';
import { SafeFetchError, SafeHttpClient } from '../safe-fetch/safe-http-client';
import { parseAllowedUrl } from '../safe-fetch/url-guard';
import { fetchRobotsRules, RobotsTxtRules } from './robots-txt';
import { normalizeOrgNumberDigits } from './org-number-match';
import { extractPlausibleYears } from './candidate-scoring';
import { IdentityEvidenceType } from '../../../generated/prisma/client';
import {
  BrfForDiscovery,
  DiscoveryCandidateInput,
  DiscoveryProvider,
} from './discovery-provider.interface';

/**
 * BRF-059 DEL 13/14: SvenskBRF som riktig DOCUMENT_SOURCE (inte bara
 * population-källa, se svenskbrf-population.provider.ts). Read-only
 * inventering (BRF-059) visade att en förenings egen SvenskBRF-detaljsida
 * har en strukturerad, per-BRF `/dokument/{arsredovisning|stadgar}/`-
 * undersida vars nedladdningslänkar (`/laddaner/{typ}/{Etikett}`) svarar
 * med en riktig PDF (`Content-Disposition: attachment;
 * filename="Årsredovisning 2015.pdf"`) och ett ÅRSMÄRKT etikettnamn - dvs.
 * dokumenttyp OCH årtal är strukturerad metadata från källan själv, inte
 * gissat ur fritext/sökträff-snippet.
 *
 * VIKTIGT: SvenskBRF är ALDRIG official website (CLAUDE.md/BRF-058) - denna
 * provider skriver ALDRIG till `Brf.website`, bara `DiscoveryCandidateInput`
 * (som document-discovery.service.ts hanterar EXAKT som alla andra
 * providers - identity → dedupe → mänsklig granskning/import, DEL 14).
 *
 * Identitet: eftersom SvenskBRF INTE har ett sök-API (bara den redan kända
 * kommun-katalogen, se svenskbrf-population.provider.ts), byggs en
 * kandidat-slug HEURISTISKT av BRF-namnet (samma mönster som verifierats
 * mot riktiga sidor: "Brf Aspen i Partille" -> "aspen-i-partille"). Detta
 * är ALDRIG en identitetsgissning i sig - slugen avgör bara VILKEN sida som
 * hämtas, och sidans EGET `Organisationsnummer:`-fält måste sedan matcha
 * `Brf.organisationNumber` EXAKT innan något dokument söks (samma
 * gissa-URL-men-verifiera-innehåll-princip som redan används av
 * sbc-website.provider.ts). Ingen match -> NOT_FOUND, inget läggs till.
 */
const BASE_URL = 'https://www.svenskbrf.se';
const PAGE_FETCH_MAX_BYTES = 3 * 1024 * 1024;
const PAGE_FETCH_TIMEOUT_MS = 12_000;
// BRF-060 DEL 1/9: rotorsaksfixen - en riktig 50-BRF-pilotkörning fastnade
// (>3 min utan framsteg) på EXAKT samma host (svenskbrf.se) denna provider
// hämtar robots.txt+sida för VARJE BRF, UTAN den artighets-/hastighets-
// begränsning (min. mellanrum mellan anrop + robots.txt-cache) som redan
// finns i svenskbrf-population.provider.ts (samma host, redan verifierad
// mot en riktig, stor körning). Samma mönster återanvänt här - inte en ny,
// egen lösning.
const MIN_REQUEST_SPACING_MS = 400;
const ROBOTS_CACHE_TTL_MS = 10 * 60 * 1000;
// BRF-060 DEL 1: hårt tak på HELA discover()-anropet för EN BRF - oavsett
// vad som händer nedströms (hängande DNS/TCP-anslutning m.m., som en
// enskild fetch-timeout inte alltid fångar) kan denna provider ALDRIG
// blockera resten av en batch längre än detta. Samma princip som BRF-053:s
// `withItemTimeout()` (document-discovery.service.ts), men satt HÄR (inte
// bara i anroparen) eftersom just detta EXTERNA värdnamn är den konkret
// identifierade risken.
const MAX_DISCOVER_DURATION_MS = 30_000;
// DEL 20: max antal årsredovisnings-länkar en enskild förenings /dokument/
// arsredovisning/-sida får bidra med i EN discover()-anrop - skydd mot en
// oväntat stor/felformad sida, samma försiktighetsprincip som
// MAX_PDF_INSPECTIONS_PER_RUN i document-discovery.service.ts.
const MAX_ANNUAL_REPORT_LINKS = 12;

// BRF-061 DEL 25: mutable (inte `const`) ENDAST för att tillåta ett kort
// testvärde i svenskbrf-document.provider.spec.ts (samma mönster som
// DocumentDiscoveryService.__setBatchItemTimeoutMsForTests()) - produktions-
// värdet (30_000) är oförändrat från BRF-060.
let maxDiscoverDurationMs = MAX_DISCOVER_DURATION_MS;

/** ENDAST för test - rör aldrig produktionsvärdet på annat sätt. */
export function __setMaxDiscoverDurationMsForTests(ms: number): void {
  maxDiscoverDurationMs = ms;
}

const BRF_NAME_PREFIXES = [
  /^bostadsrättsföreningen\s+/i,
  /^bostadsrättsförening\s+/i,
  /^brf\s+/i,
  /^hsb\s+bostadsrättsförening\s+/i,
  /^hsb\s+brf\s+/i,
  /^riksbyggen\s+bostadsrättsförening\s+/i,
  /^riksbyggens\s+brf\s+/i,
  /^riksbyggen\s+brf\s+/i,
];

function slugify(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[åä]/g, 'a')
    .replace(/ö/g, 'o')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Exporterad för test - bygger den (eller de) kandidat-slug(ar) som prövas mot svenskbrf.se, i prioritetsordning. */
export function buildCandidateSlugs(brfName: string): string[] {
  let stripped = brfName;
  for (const prefix of BRF_NAME_PREFIXES) {
    if (prefix.test(stripped)) {
      stripped = stripped.replace(prefix, '');
      break;
    }
  }
  const slugs = new Set<string>();
  slugs.add(slugify(stripped));
  // BRF-059: en del föreningar saknar prefix i sitt eget namn men har det
  // hos SvenskBRF (eller vice versa) - försök båda utan att gissa identitet.
  slugs.add(slugify(brfName));
  return [...slugs].filter((s) => s.length > 0);
}

interface LaddanerLink {
  url: string;
  label: string;
}

function extractLaddanerLinks(
  html: string,
  documentTypeSegment: string,
): LaddanerLink[] {
  const $ = cheerio.load(html);
  const links: LaddanerLink[] = [];
  const seen = new Set<string>();
  $(`a[href*="/laddaner/${documentTypeSegment}/"]`).each((_, el) => {
    const href = $(el).attr('href');
    if (!href) return;
    let absolute: URL;
    try {
      absolute = new URL(href, BASE_URL);
    } catch {
      return;
    }
    if (seen.has(absolute.href)) return;
    seen.add(absolute.href);
    const lastSegment = decodeURIComponent(
      absolute.pathname.split('/').filter(Boolean).pop() ?? '',
    );
    links.push({ url: absolute.href, label: lastSegment });
  });
  return links;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

@Injectable()
export class SvenskBrfDocumentProvider implements DiscoveryProvider {
  readonly method = DiscoveryMethod.SVENSKBRF;
  private readonly logger = new Logger(SvenskBrfDocumentProvider.name);

  // BRF-060 DEL 1/9: delad över HELA denna providerns livstid (Nest-
  // singleton) - samma svenskbrf.se-host artighetsanpassas oavsett hur
  // många BRF:er som körs efter varandra i en batch/pilot.
  private robotsCache: { rules: RobotsTxtRules; fetchedAt: number } | null =
    null;
  private lastRequestAt = 0;

  constructor(private readonly safeHttp: SafeHttpClient) {}

  async discover(brf: BrfForDiscovery): Promise<DiscoveryCandidateInput[]> {
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(
          new Error(
            `SvenskBRF: discover() för BRF ${brf.id} tog längre än ${maxDiscoverDurationMs}ms - avbruten (BRF-060 DEL 1).`,
          ),
        );
      }, maxDiscoverDurationMs);
    });
    try {
      return await Promise.race([this.discoverInternal(brf), timeout]);
    } catch (err) {
      this.logger.warn((err as Error).message);
      return [];
    } finally {
      clearTimeout(timer!);
    }
  }

  private async discoverInternal(
    brf: BrfForDiscovery,
  ): Promise<DiscoveryCandidateInput[]> {
    if (!brf.municipality || !brf.organisationNumber) {
      // DEL 13: utan kommun kan ingen kandidat-URL byggas; utan org.nr kan
      // en träffad sida ALDRIG verifieras - båda är hårda förutsättningar.
      return [];
    }
    const municipalitySlug = slugify(brf.municipality);
    const targetOrgDigits = normalizeOrgNumberDigits(brf.organisationNumber);

    for (const candidateSlug of buildCandidateSlugs(brf.name)) {
      const detailUrl = `${BASE_URL}/forening/${municipalitySlug}/${candidateSlug}/`;
      const detailHtml = await this.fetchHtml(detailUrl);
      if (detailHtml === null) continue;

      const orgMatch = detailHtml.match(
        /Organisationsnummer:\s*([\d]{6}-?[\d]{4})/,
      );
      const pageOrgDigits = orgMatch
        ? normalizeOrgNumberDigits(orgMatch[1])
        : null;
      if (!pageOrgDigits || pageOrgDigits !== targetOrgDigits) {
        // DEL 13: sidan finns, men beskriver INTE denna BRF (eller saknar
        // ett org.nr att verifiera mot) - gissar ALDRIG vidare, prövar
        // nästa slug-variant istället.
        continue;
      }

      // Identitet bekräftad mot SvenskBRF:s EGEN, strukturerade
      // Organisationsnummer-fält på just denna förenings egen detaljsida -
      // samma tillitsnivå som SBC:s config-API (STRUCTURED_ORGANISATION_NUMBER,
      // se identity.ts:s computeIdentityConfidence).
      const arHtml = await this.fetchHtml(
        `${detailUrl}dokument/arsredovisning/`,
      );
      if (arHtml === null) return [];

      const links = extractLaddanerLinks(arHtml, 'arsredovisning').slice(
        0,
        MAX_ANNUAL_REPORT_LINKS,
      );
      const results: DiscoveryCandidateInput[] = [];
      for (const link of links) {
        const years = extractPlausibleYears(link.label);
        const fiscalYear =
          years.length > 0 ? years[years.length - 1] : undefined;
        const evidence = [
          {
            type: IdentityEvidenceType.STRUCTURED_ORGANISATION_NUMBER,
            detail: brf.organisationNumber ?? undefined,
          },
          {
            type: IdentityEvidenceType.DOCUMENT_TYPE_MATCH,
            detail: 'ANNUAL_REPORT',
          },
          ...(fiscalYear
            ? [
                {
                  type: IdentityEvidenceType.DOCUMENT_YEAR_MATCH,
                  detail: String(fiscalYear),
                },
              ]
            : []),
        ];
        results.push({
          url: link.url,
          sourcePageUrl: `${detailUrl}dokument/arsredovisning/`,
          sourceDomain: 'svenskbrf.se',
          discoveredFileName: `${link.label}.pdf`,
          suggestedDocumentType: DocumentType.ANNUAL_REPORT,
          suggestedFiscalYear: fiscalYear,
          title: link.label,
          discoveryMethod: DiscoveryMethod.SVENSKBRF,
          relevanceScore: fiscalYear ? 80 : 60,
          notes: `Hittad via SvenskBRF:s strukturerade dokumentsida (${detailUrl}dokument/arsredovisning/) - organisationsnummer bekräftat på källans egen detaljsida.`,
          evidence,
        });
      }
      return results;
    }

    return [];
  }

  /** DEL 1/9: delad, TTL-cachad robots.txt (istället för ett eget anrop per
   * BRF/slug-variant mot SAMMA host) - samma princip som
   * svenskbrf-population.provider.ts:s `getCachedRobotsRules`. */
  private async getCachedRobotsRules(origin: string): Promise<RobotsTxtRules> {
    if (
      this.robotsCache &&
      Date.now() - this.robotsCache.fetchedAt < ROBOTS_CACHE_TTL_MS
    ) {
      return this.robotsCache.rules;
    }
    const rules = await fetchRobotsRules(this.safeHttp, new URL(origin));
    this.robotsCache = { rules, fetchedAt: Date.now() };
    return rules;
  }

  /** Robots.txt-kontroll (cachad) + SafeFetch, med ett minsta mellanrum
   * sedan FÖREGÅENDE riktiga anrop mot samma host (DEL 1/9 - samma
   * artighetsprincip som redan gäller för svenskbrf-population.provider.ts).
   * Returnerar `null` (aldrig kastar) vid block/fel, samma princip som
   * övriga providers. */
  private async fetchHtml(url: string): Promise<string | null> {
    try {
      const parsed = parseAllowedUrl(url);
      const robots = await this.getCachedRobotsRules(parsed.origin);
      if (!robots.isAllowed(parsed.pathname)) return null;

      // BRF-061 DEL 6: väntetiden beräknas OCH `lastRequestAt` bokas
      // synkront, UTAN någon `await` emellan. Med concurrency>1 kan flera
      // workers annars anropa `fetchHtml` nästan samtidigt och båda läsa
      // SAMMA gamla `lastRequestAt` innan någon hunnit uppdatera den - då
      // skulle två riktiga HTTP-anrop kunna smita ut nästan samtidigt trots
      // MIN_REQUEST_SPACING_MS. Genom att boka nästa lediga tidslucka direkt
      // (innan `sleep`) ser efterföljande workers alltid den redan
      // framflyttade tiden, oavsett hur många som anropar samtidigt.
      const now = Date.now();
      const wait = Math.max(
        0,
        this.lastRequestAt + MIN_REQUEST_SPACING_MS - now,
      );
      this.lastRequestAt = now + wait;
      if (wait > 0) await sleep(wait);

      const res = await this.safeHttp.fetch(url, {
        allowedContentTypePrefixes: ['text/html'],
        maxBytes: PAGE_FETCH_MAX_BYTES,
        timeoutMs: PAGE_FETCH_TIMEOUT_MS,
      });
      return res.body.toString('utf-8');
    } catch (err) {
      if (err instanceof SafeFetchError) {
        this.logger.debug(`SvenskBRF: kunde inte hämta ${url}: ${err.reason}`);
      }
      return null;
    }
  }
}
