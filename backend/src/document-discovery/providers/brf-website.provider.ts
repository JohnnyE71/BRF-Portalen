import { Injectable, Logger } from '@nestjs/common';
import * as cheerio from 'cheerio';
import { DiscoveryMethod } from '../../../generated/prisma/client';
import { SafeFetchError, SafeHttpClient } from '../safe-fetch/safe-http-client';
import { parseAllowedUrl } from '../safe-fetch/url-guard';
import { fetchRobotsRules } from './robots-txt';
import { scoreCandidate } from './candidate-scoring';
import { buildPageEvidence } from './identity';
import { normalizeUrlForCrawl } from './normalize-url';
import {
  BrfForDiscovery,
  DiscoveryCandidateInput,
  DiscoveryProvider,
} from './discovery-provider.interface';

// Kontrollerade gränser - detta är INTE en generell internetcrawler. Se
// BRF-004-specen: begränsat sidantal, länkantal, filstorlek och tid, samt
// respekt för robots.txt.
const MAX_PAGES_TOTAL = 6; // startsidan + högst 5 uppföljda interna länkar
// Detta begränsar bara HUR MÅNGA redan nedladdade länkar vi bearbetar i
// minnet - INTE antalet nätverksanrop (det styrs av MAX_PAGES_TOTAL/
// timeoutMs/maxBytes) - så gränsen kan vara generös utan att påverka
// artighet mot externa servrar. Sattes ursprungligen till 60, men
// pilotkörningen mot riktiga BRF-webbplatser visade att en vanlig
// WordPress-sida med meny/sociala länkar/widgets ofta har en PDF-länk
// (t.ex. ett nyhetsbrev) betydligt längre ner i DOM-ordningen än så.
const MAX_LINKS_CONSIDERED_PER_PAGE = 300;
const MAX_CANDIDATES = 25;
const PAGE_FETCH_MAX_BYTES = 5 * 1024 * 1024;
const PAGE_FETCH_TIMEOUT_MS = 12_000;

// BRF-004B: utökad med fler verkliga nav-etiketter (t.ex. "För medlemmar",
// "Föreningsinformation") som pilotkörningen mot 10 riktiga webbplatser
// visade förekommer utan att fångas av den ursprungliga, snävare listan.
const FOLLOW_KEYWORDS = [
  'årsredovisning',
  'årsredovisningar',
  'arsredovisning',
  'årsberättelse',
  'arsberattelse',
  'årsber',
  'arsber',
  'verksamhetsberättelse',
  'verksamhetsberattelse',
  'dokument',
  'ekonomi',
  'dokumentarkiv',
  'styrelse',
  'för föreningen',
  'for foreningen',
  'om föreningen',
  'om foreningen',
  'föreningsinformation',
  'foreningsinformation',
  'för medlemmar',
  'for medlemmar',
  'stadga',
  'ekonomisk plan',
];

function isPdfLink(pathname: string): boolean {
  return pathname.toLowerCase().endsWith('.pdf');
}

function fileNameFromUrl(url: URL): string {
  const segments = url.pathname.split('/').filter(Boolean);
  return segments.length > 0
    ? decodeURIComponent(segments[segments.length - 1])
    : url.hostname;
}

function matchesFollowKeyword(text: string): boolean {
  const lower = text.toLowerCase();
  return FOLLOW_KEYWORDS.some((keyword) => lower.includes(keyword));
}

/**
 * Enda fullt fungerande discovery-providern i denna pilot. Besöker BRF:ens
 * egen, redan kända webbplats (Brf.website - ett fält föreningen/förvaltaren
 * själva har angett, inte en gissning), letar efter länkar till PDF:er samt
 * ett begränsat antal interna sidor som verkar handla om dokument/ekonomi,
 * och poängsätter varje hittad PDF-länk deterministiskt (candidate-scoring.ts).
 *
 * Laddar ALDRIG ner själva PDF-filen här - det sker först vid Godkänn, via
 * den befintliga BRF-003-pipelinen (dokumentimport återanvänds, dupliceras
 * inte).
 */
@Injectable()
export class BrfWebsiteProvider implements DiscoveryProvider {
  readonly method = DiscoveryMethod.BRF_WEBSITE;
  private readonly logger = new Logger(BrfWebsiteProvider.name);

  constructor(private readonly safeHttp: SafeHttpClient) {}

  async discover(brf: BrfForDiscovery): Promise<DiscoveryCandidateInput[]> {
    if (!brf.website) {
      return [];
    }

    let homepageUrl: URL;
    try {
      homepageUrl = parseAllowedUrl(brf.website);
    } catch (err) {
      this.logger.warn(
        `Ogiltig/otillåten webbplats för BRF ${brf.id}: ${(err as Error).message}`,
      );
      return [];
    }

    const robots = await fetchRobotsRules(
      this.safeHttp,
      new URL(homepageUrl.origin),
    );

    const candidates: DiscoveryCandidateInput[] = [];
    const seenCandidateUrls = new Set<string>();
    const visitedPages = new Set<string>();
    // BRF-020A DEL 4: normaliserade från start - fragment/tracking-params/
    // avslutande snedstreck ska aldrig göra att samma sida besöks två gånger.
    const homepageSeed = normalizeUrlForCrawl(homepageUrl);
    const pagesToVisit: string[] = [homepageSeed];
    // Webbplatsen kan omdirigera (t.ex. www -> icke-www, http -> https).
    // Interna länkar ska jämföras mot värdnamnet EFTER omdirigering, annars
    // känns ingen enda länk igen som "intern" och inga sidor följs alls.
    let siteHostname = homepageUrl.hostname;

    while (
      pagesToVisit.length > 0 &&
      visitedPages.size < MAX_PAGES_TOTAL &&
      candidates.length < MAX_CANDIDATES
    ) {
      const pageUrl = pagesToVisit.shift() as string;
      if (visitedPages.has(pageUrl)) continue;
      visitedPages.add(pageUrl);

      let html: string;
      let finalUrl: URL;
      try {
        const parsed = new URL(pageUrl);
        if (!robots.isAllowed(parsed.pathname)) {
          this.logger.debug(
            `robots.txt förbjuder ${parsed.pathname} - hoppar över.`,
          );
          continue;
        }
        const res = await this.safeHttp.fetch(pageUrl, {
          allowedContentTypePrefixes: ['text/html'],
          maxBytes: PAGE_FETCH_MAX_BYTES,
          timeoutMs: PAGE_FETCH_TIMEOUT_MS,
        });
        html = res.body.toString('utf-8');
        finalUrl = new URL(res.finalUrl);
        if (pageUrl === homepageSeed) {
          siteHostname = finalUrl.hostname;
        }
      } catch (err) {
        if (err instanceof SafeFetchError) {
          this.logger.warn(
            `Kunde inte hämta ${pageUrl}: ${err.reason} - ${err.message}`,
          );
        } else {
          this.logger.warn(
            `Kunde inte hämta ${pageUrl}: ${(err as Error).message}`,
          );
        }
        continue;
      }

      const $ = cheerio.load(html);
      const pageTitle = $('title').first().text().trim();
      const links = $('a[href]')
        .toArray()
        .slice(0, MAX_LINKS_CONSIDERED_PER_PAGE);

      for (const el of links) {
        const hrefRaw = $(el).attr('href');
        if (!hrefRaw) continue;

        let linkUrl: URL;
        try {
          linkUrl = new URL(hrefRaw, finalUrl);
        } catch {
          continue;
        }
        if (linkUrl.protocol !== 'http:' && linkUrl.protocol !== 'https:')
          continue;

        const linkText = $(el).text().trim();

        if (isPdfLink(linkUrl.pathname)) {
          const normalizedUrl = normalizeUrlForCrawl(linkUrl);
          if (seenCandidateUrls.has(normalizedUrl)) continue;
          seenCandidateUrls.add(normalizedUrl);

          const fileName = fileNameFromUrl(linkUrl);
          const pageTextSnippet = $(el)
            .parent()
            .text()
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 300);

          const isOwnBrfDomain = linkUrl.hostname === siteHostname;
          const scoring = scoreCandidate({
            brfName: brf.name,
            organisationNumber: brf.organisationNumber,
            linkText,
            fileName,
            pageTitle,
            pageTextSnippet,
            isOwnBrfDomain,
          });

          candidates.push({
            url: normalizedUrl,
            sourcePageUrl: finalUrl.toString(),
            sourceDomain: linkUrl.hostname,
            discoveredFileName: fileName,
            suggestedDocumentType: scoring.suggestedDocumentType,
            suggestedFiscalYear: scoring.suggestedFiscalYear,
            title: linkText || fileName,
            discoveryMethod: DiscoveryMethod.BRF_WEBSITE,
            relevanceScore: scoring.score,
            notes: scoring.reasons.join(' '),
            evidence: buildPageEvidence({
              hasOrgNumberOnPage: scoring.hasOrgNumberOnPage,
              hasBrfNameOnPage: scoring.hasBrfNameOnPage,
              isOwnBrfDomain,
              suggestedDocumentType: scoring.suggestedDocumentType,
              suggestedFiscalYear: scoring.suggestedFiscalYear,
            }),
          });

          if (candidates.length >= MAX_CANDIDATES) break;
          continue;
        }

        const isInternal = linkUrl.hostname === siteHostname;
        const normalizedPageUrl = normalizeUrlForCrawl(linkUrl);
        const alreadyQueuedOrVisited =
          visitedPages.has(normalizedPageUrl) ||
          pagesToVisit.includes(normalizedPageUrl);
        const hasRoomLeft =
          visitedPages.size + pagesToVisit.length < MAX_PAGES_TOTAL;

        if (
          isInternal &&
          !alreadyQueuedOrVisited &&
          hasRoomLeft &&
          matchesFollowKeyword(`${linkText} ${linkUrl.pathname}`)
        ) {
          pagesToVisit.push(normalizedPageUrl);
        }
      }
    }

    return candidates;
  }
}
