import { Injectable, Logger } from '@nestjs/common';
import {
  SafeFetchError,
  SafeHttpClient,
} from '../document-discovery/safe-fetch/safe-http-client';
import { parseAllowedUrl } from '../document-discovery/safe-fetch/url-guard';
import { fetchRobotsRules } from '../document-discovery/providers/robots-txt';
import { normalizeUrlForCrawl } from '../document-discovery/providers/normalize-url';
import { matchesFollowKeyword } from '../document-discovery/providers/brf-website.provider';
import {
  dedupeEvidence,
  IdentityEvidenceItem,
} from '../document-discovery/providers/identity';
import { parsePageContent } from '../external-sources/page-content-parser';
import {
  buildExternalSourcePageEvidence,
  computeExternalSourceIdentityConfidence,
} from '../external-sources/external-source-identity';
import { isKnownDirectoryHost } from './result-classification';
import {
  computeRecommendationFromConfidence,
  WebsiteCandidateRecommendation,
} from './website-candidate-rescoring.service';
import {
  IdentityConfidence,
  IdentityEvidenceType,
} from '../../generated/prisma/client';

// BRF-070 DEL 5: en BEGRÄNSAD identitetsomgranskning, INTE en ny, parallell
// crawler - homepage + högst 2 uppföljda sidor (samma "max 3 relevanta
// HTML-sidor"-budget som sprintuppdraget efterfrågar). Jämförelsevis:
// BrfWebsiteProvider (dokumentdiscovery) tillåter upp till 6 sidor eftersom
// dess syfte är att hitta PDF-LÄNKAR - denna funktion vill bara samla
// identitetsbevis (text på sidan), en betydligt billigare/snabbare uppgift.
const MAX_PAGES = 3;
const PAGE_FETCH_MAX_BYTES = 5 * 1024 * 1024;
const PAGE_FETCH_TIMEOUT_MS = 12_000;

export type DeepRescorePageStatus = 'OK' | 'ROBOTS_BLOCKED' | 'FETCH_FAILED';

export interface DeepRescorePageResult {
  url: string;
  status: DeepRescorePageStatus;
  title: string | null;
  evidenceTypes: IdentityEvidenceType[];
  error?: string;
}

export interface DeepRescoreResult {
  candidateUrl: string;
  hostname: string;
  isDirectoryHost: boolean;
  pagesChecked: DeepRescorePageResult[];
  /** DEL 7: unionen av bevis från SAMTLIGA kontrollerade sidor, deduplicerad. */
  aggregatedEvidenceTypes: IdentityEvidenceType[];
  /** `null` ENDAST för en katalogdomän (crawlas aldrig, se DEL 9). */
  deepConfidence: IdentityConfidence | null;
  recommendation: WebsiteCandidateRecommendation;
  recommendationReason: string;
  requestCount: number;
  durationMs: number;
}

interface DeepRescoreBrfInput {
  name: string;
  organisationNumber: string | null;
  correspondenceStreet: string | null;
  municipality: string | null;
}

/**
 * BRF-070: en explicit, avgränsad "fördjupad omgranskning" för en enskild
 * REVIEW-kandidat - ALDRIG en bred, automatisk körning över hela kön (DEL 4).
 * Läser/analyserar ENDAST - skriver ALDRIG till databasen, ändrar ALDRIG
 * candidate-status eller `Brf.website` (DEL 8/10/19). Ett komplement till
 * `WebsiteCandidateRescoringService` (som medvetet bara kontrollerar EN
 * sida) - se DEL 3 för varför den enda-sidan-kontrollen kan missa evidens
 * som finns på en ANNAN sida på samma, redan legitima domän.
 *
 * Återanvänder uteslutande redan existerande byggstenar - INGEN egen
 * crawler: `SafeHttpClient`/`fetchRobotsRules` (samma SSRF-/robots-skydd
 * som all annan discovery), `matchesFollowKeyword`/`FOLLOW_KEYWORDS`
 * (samma sidprioritering som `BrfWebsiteProvider`, exporterad för detta
 * syfte), `parsePageContent` (samma HTML→text/länkar-parsning som
 * `SearchIdentityChecker`), och `buildExternalSourcePageEvidence`/
 * `computeExternalSourceIdentityConfidence` (samma identitetsmodell,
 * EXAKT samma regler för VERY_HIGH/HIGH/MEDIUM/LOW/CONFLICT).
 */
@Injectable()
export class WebsiteDeepRescoreService {
  private readonly logger = new Logger(WebsiteDeepRescoreService.name);

  constructor(private readonly safeHttp: SafeHttpClient) {}

  async deepRescore(
    candidateUrl: string,
    brf: DeepRescoreBrfInput,
  ): Promise<DeepRescoreResult> {
    const start = Date.now();
    let homepageUrl: URL;
    try {
      homepageUrl = parseAllowedUrl(candidateUrl);
    } catch (err) {
      return {
        candidateUrl,
        hostname: '',
        isDirectoryHost: false,
        pagesChecked: [
          {
            url: candidateUrl,
            status: 'FETCH_FAILED',
            title: null,
            evidenceTypes: [],
            error: (err as Error).message,
          },
        ],
        aggregatedEvidenceTypes: [],
        deepConfidence: null,
        recommendation: 'REJECT',
        recommendationReason: 'Ogiltig URL.',
        requestCount: 0,
        durationMs: Date.now() - start,
      };
    }

    // DEL 9: directory-kollen körs FÖRST, INNAN något nätverksanrop alls -
    // en känd katalog/aggregator ska aldrig crawlas, bara avvisas direkt.
    const hostname = homepageUrl.hostname.toLowerCase();
    if (isKnownDirectoryHost(hostname)) {
      return {
        candidateUrl,
        hostname,
        isDirectoryHost: true,
        pagesChecked: [],
        aggregatedEvidenceTypes: [],
        deepConfidence: null,
        recommendation: 'REJECT',
        recommendationReason: `${hostname} är en känd katalog-/aggregator-/mäklardomän - crawlas aldrig.`,
        requestCount: 0,
        durationMs: Date.now() - start,
      };
    }

    let requestCount = 0;
    const robots = await fetchRobotsRules(
      this.safeHttp,
      new URL(homepageUrl.origin),
    );
    requestCount += 1; // robots.txt räknas som ett eget, litet anrop (best-effort, ingen extra räknare behövs för DEL 17:s syfte).

    const visited = new Set<string>();
    const queue: string[] = [normalizeUrlForCrawl(homepageUrl)];
    const pagesChecked: DeepRescorePageResult[] = [];
    const allEvidence: IdentityEvidenceItem[] = [];
    let siteHostname = homepageUrl.hostname;

    while (queue.length > 0 && visited.size < MAX_PAGES) {
      const pageUrl = queue.shift() as string;
      if (visited.has(pageUrl)) continue;
      visited.add(pageUrl);

      const parsed = new URL(pageUrl);
      if (!robots.isAllowed(parsed.pathname)) {
        pagesChecked.push({
          url: pageUrl,
          status: 'ROBOTS_BLOCKED',
          title: null,
          evidenceTypes: [],
        });
        continue;
      }

      try {
        requestCount += 1;
        const res = await this.safeHttp.fetch(pageUrl, {
          allowedContentTypePrefixes: ['text/html'],
          maxBytes: PAGE_FETCH_MAX_BYTES,
          timeoutMs: PAGE_FETCH_TIMEOUT_MS,
        });
        const finalUrl = new URL(res.finalUrl);
        if (visited.size === 1) siteHostname = finalUrl.hostname;

        const html = res.body.toString('utf-8');
        const content = parsePageContent(html, res.finalUrl);

        const evidence = buildExternalSourcePageEvidence({
          brfName: brf.name,
          organisationNumber: brf.organisationNumber,
          correspondenceStreet: brf.correspondenceStreet,
          municipality: brf.municipality,
          pageText: content.pageText,
          // Se SearchIdentityChecker: OFFICIAL_BRF_DOMAIN hör hemma i en
          // annan, Brf.website-specifik kontroll - inte här.
          isOwnBrfDomain: false,
        });
        allEvidence.push(...evidence);
        pagesChecked.push({
          url: pageUrl,
          status: 'OK',
          title: content.title,
          evidenceTypes: evidence.map((e) => e.type),
        });

        // DEL 5/6: följ ENDAST interna länkar (ingen extern domänföljning)
        // vars text/sökväg matchar samma sidprioritering som redan används
        // för dokumentdiscovery (om oss/föreningen/kontakt/styrelsen/
        // årsredovisning/dokument m.fl., se FOLLOW_KEYWORDS).
        if (visited.size < MAX_PAGES) {
          for (const link of content.links) {
            let linkUrl: URL;
            try {
              linkUrl = new URL(link.href);
            } catch {
              continue;
            }
            if (linkUrl.hostname !== siteHostname) continue;
            const normalizedLink = normalizeUrlForCrawl(linkUrl);
            if (visited.has(normalizedLink) || queue.includes(normalizedLink))
              continue;
            if (matchesFollowKeyword(`${link.text} ${linkUrl.pathname}`)) {
              queue.push(normalizedLink);
            }
          }
        }
      } catch (err) {
        const message =
          err instanceof SafeFetchError
            ? `${err.reason} - ${err.message}`
            : (err as Error).message;
        this.logger.debug(
          `Fördjupad omgranskning: kunde inte hämta ${pageUrl}: ${message}`,
        );
        pagesChecked.push({
          url: pageUrl,
          status: 'FETCH_FAILED',
          title: null,
          evidenceTypes: [],
          error: message,
        });
      }
    }

    const aggregated = dedupeEvidence(allEvidence);
    const deepConfidence = computeExternalSourceIdentityConfidence(aggregated);
    const { recommendation, reason } =
      computeRecommendationFromConfidence(deepConfidence);

    return {
      candidateUrl,
      hostname,
      isDirectoryHost: false,
      pagesChecked,
      aggregatedEvidenceTypes: aggregated.map((e) => e.type),
      deepConfidence,
      recommendation,
      recommendationReason: reason,
      requestCount,
      durationMs: Date.now() - start,
    };
  }
}
