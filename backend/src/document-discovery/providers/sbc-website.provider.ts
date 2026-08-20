import { Injectable, Logger } from '@nestjs/common';
import {
  DiscoveryMethod,
  DocumentType,
} from '../../../generated/prisma/client';
import { SafeFetchError, SafeHttpClient } from '../safe-fetch/safe-http-client';
import { parseAllowedUrl } from '../safe-fetch/url-guard';
import { fetchRobotsRules } from './robots-txt';
import { shouldProceedToDocumentCrawl } from '../../external-sources/website-discovery-gate';
import { normalizeUrlForCrawl } from './normalize-url';
import {
  detectDocumentType,
  detectFineDocumentCategory,
} from './candidate-scoring';
import { extractPlausibleYears } from './candidate-scoring';
import {
  buildPageEvidence,
  computeIdentityConfidence,
  dedupeEvidence,
} from './identity';
import { buildSbcIdentityEvidence } from './sbc-identity';
import {
  SBC_HOSTED_WEBSITE_HOSTNAME,
  buildSbcConfigUrl,
  buildSbcDocumentsUrl,
  extractSbcSlug,
  isSbcHostedUrl,
  parseSbcConfigResponse,
  parseSbcDocumentsResponse,
  resolveSbcDownloadUrl,
} from './sbc-contract';
import {
  BrfForDiscovery,
  DiscoveryCandidateInput,
  DiscoveryProvider,
} from './discovery-provider.interface';

const PAGE_FETCH_MAX_BYTES = 5 * 1024 * 1024;
const PAGE_FETCH_TIMEOUT_MS = 12_000;
const API_FETCH_MAX_BYTES = 2 * 1024 * 1024;
const API_FETCH_TIMEOUT_MS = 12_000;

/**
 * BRF-020A3: dokumentupptäckt för föreningar vars EGEN, redan kända
 * webbplats (Brf.website) omdirigerar till SBC:s delade "hemsida.sbc.se"-
 * plattform (en Angular-SPA vars server-HTML saknar tillräckligt underlag
 * för identitetsverifiering - se website-discovery-gate.ts/BRF-020A/A2).
 * Plattformen har ett publikt, oautentiserat JSON-API som denna provider
 * använder istället för en generell JS-renderare (headless browser är
 * uttryckligen UTESLUTET för denna sprint).
 *
 * Rör ALDRIG `hemma.sbc.se` (den faktiska filvärden - se sbc-contract.ts):
 * den värdens robots.txt (`Disallow: /*` med bara ett fåtal `Allow`-undantag
 * som INTE inkluderar nedladdningssökvägen) tillåter inte automatiserad
 * hämtning av dokumentfiler. Denna provider upptäcker och normaliserar
 * DÄRFÖR bara URL:er (`DiscoveryCandidateInput.url`) - precis som
 * BrfWebsiteProvider laddar den ALDRIG ner själva filen här. Faktisk
 * nedladdning (vid ett framtida Godkänn-steg) måste hantera detta separat;
 * se DOKUMENTATION.md/slutrapporten för BRF-020A3.
 *
 * Ingen speciallogik för någon enskild förening - slug/clientId/dokument-id
 * extraheras generellt från SBC:s eget API-svar, aldrig hårdkodat.
 */
@Injectable()
export class SbcWebsiteProvider implements DiscoveryProvider {
  readonly method = DiscoveryMethod.SBC;
  private readonly logger = new Logger(SbcWebsiteProvider.name);

  constructor(private readonly safeHttp: SafeHttpClient) {}

  async discover(brf: BrfForDiscovery): Promise<DiscoveryCandidateInput[]> {
    if (!brf.website) return [];

    let homepageUrl: URL;
    try {
      homepageUrl = parseAllowedUrl(brf.website);
    } catch (err) {
      this.logger.warn(
        `Ogiltig/otillåten webbplats för BRF ${brf.id}: ${(err as Error).message}`,
      );
      return [];
    }

    let finalUrl: URL;
    try {
      const res = await this.safeHttp.fetch(homepageUrl.toString(), {
        allowedContentTypePrefixes: ['text/html'],
        maxBytes: PAGE_FETCH_MAX_BYTES,
        timeoutMs: PAGE_FETCH_TIMEOUT_MS,
      });
      finalUrl = new URL(res.finalUrl);
    } catch (err) {
      this.logger.debug(
        `Kunde inte hämta ${brf.website} för BRF ${brf.id}: ${
          err instanceof SafeFetchError ? err.reason : (err as Error).message
        }`,
      );
      return [];
    }

    // Deterministisk plattformsdetektion (DEL 10): inte SBC-hostad -> denna
    // provider lämnar inga kandidater, andra providers (BrfWebsiteProvider
    // m.fl.) hanterar sidan som vanligt.
    if (!isSbcHostedUrl(finalUrl.toString())) {
      return [];
    }

    const slug = extractSbcSlug(finalUrl.toString());
    if (!slug) {
      this.logger.warn(
        `SBC-hostad sida för BRF ${brf.id} men ingen slug kunde extraheras: ${finalUrl.toString()}`,
      );
      return [];
    }

    const robots = await fetchRobotsRules(
      this.safeHttp,
      new URL(`https://${SBC_HOSTED_WEBSITE_HOSTNAME}`),
    );

    const configUrl = buildSbcConfigUrl(slug);
    if (!robots.isAllowed(new URL(configUrl).pathname)) {
      this.logger.warn(`robots.txt förbjuder ${configUrl} - hoppar över.`);
      return [];
    }

    let config: ReturnType<typeof parseSbcConfigResponse>;
    try {
      const res = await this.safeHttp.fetch(configUrl, {
        allowedContentTypePrefixes: ['application/json'],
        maxBytes: API_FETCH_MAX_BYTES,
        timeoutMs: API_FETCH_TIMEOUT_MS,
      });
      config = parseSbcConfigResponse(JSON.parse(res.body.toString('utf-8')));
    } catch (err) {
      this.logger.warn(
        `Kunde inte hämta/tolka SBC config för BRF ${brf.id} (slug=${slug}): ${(err as Error).message}`,
      );
      return [];
    }
    if (!config) {
      this.logger.warn(
        `SBC config för BRF ${brf.id} (slug=${slug}) saknade clientId - avbryter.`,
      );
      return [];
    }

    const identity = buildSbcIdentityEvidence({
      brfName: brf.name,
      brfOrganisationNumber: brf.organisationNumber,
      sbcClientName: config.clientName,
      sbcOrganisationNumber: config.organisationNumber,
      reachedViaOwnBrfWebsite: true,
    });
    const identityConfidence = computeIdentityConfidence(identity.evidence);
    const gate = shouldProceedToDocumentCrawl(identityConfidence);
    if (!gate.proceed) {
      this.logger.warn(
        `SBC-identitet ej tillräckligt verifierad för BRF ${brf.id} (slug=${slug}): ${gate.reason}`,
      );
      return [];
    }

    const documentsUrl = buildSbcDocumentsUrl(config.clientId);
    if (!robots.isAllowed(new URL(documentsUrl).pathname)) {
      this.logger.warn(`robots.txt förbjuder ${documentsUrl} - hoppar över.`);
      return [];
    }

    let files: ReturnType<typeof parseSbcDocumentsResponse>;
    try {
      const res = await this.safeHttp.fetch(documentsUrl, {
        allowedContentTypePrefixes: ['application/json'],
        maxBytes: API_FETCH_MAX_BYTES,
        timeoutMs: API_FETCH_TIMEOUT_MS,
      });
      files = parseSbcDocumentsResponse(JSON.parse(res.body.toString('utf-8')));
    } catch (err) {
      this.logger.warn(
        `Kunde inte hämta/tolka SBC dokumentlista för BRF ${brf.id} (clientId=${config.clientId}): ${(err as Error).message}`,
      );
      return [];
    }

    const candidates: DiscoveryCandidateInput[] = [];
    const seenUrls = new Set<string>();

    for (const file of files) {
      const absoluteUrl = resolveSbcDownloadUrl(
        config.loginUrl,
        file.relativeDownloadUrl,
      );
      if (!absoluteUrl) continue;

      let normalizedUrl: string;
      try {
        normalizedUrl = normalizeUrlForCrawl(new URL(absoluteUrl));
      } catch {
        continue;
      }
      if (seenUrls.has(normalizedUrl)) continue;
      seenUrls.add(normalizedUrl);

      const classificationText = `${file.folderName ?? ''} ${file.filename}`;
      const suggestedDocumentType = detectDocumentType(classificationText);
      const plausibleYears = extractPlausibleYears(file.filename);
      const suggestedFiscalYear =
        plausibleYears.length > 0
          ? plausibleYears[plausibleYears.length - 1]
          : undefined;
      const fineCategory = suggestedDocumentType
        ? undefined
        : detectFineDocumentCategory(classificationText);

      let score = 40; // strukturerad, enskild-tenant org.nr-matchning (identitetsgrinden ovan har redan godkänt denna BRF)
      score += 25; // nådd via BRF:ens egen kända webbplats (Brf.website -> redirect)
      if (suggestedDocumentType === DocumentType.ANNUAL_REPORT) {
        score += 15;
      } else if (suggestedDocumentType) {
        score += 8;
      }
      if (suggestedFiscalYear) score += 10;

      const reasons = [
        'Identitet verifierad via SBC:s strukturerade config-API (org.nr matchar).',
      ];
      if (suggestedDocumentType) {
        reasons.push(
          `SBC-mapp/filnamn pekar mot dokumenttyp ${suggestedDocumentType}.`,
        );
      }
      if (fineCategory) {
        reasons.push(
          `Trolig kategori (ej strukturerat fält): ${fineCategory}.`,
        );
      }

      candidates.push({
        url: normalizedUrl,
        sourcePageUrl: finalUrl.toString(),
        sourceDomain: SBC_HOSTED_WEBSITE_HOSTNAME,
        discoveredFileName: file.filename,
        suggestedDocumentType,
        suggestedFiscalYear,
        title: file.folderName
          ? `${file.folderName} - ${file.filename}`
          : file.filename,
        discoveryMethod: DiscoveryMethod.SBC,
        relevanceScore: score,
        notes: reasons.join(' '),
        evidence: dedupeEvidence([
          ...identity.evidence,
          ...buildPageEvidence({
            hasOrgNumberOnPage: false,
            hasBrfNameOnPage: false,
            isOwnBrfDomain: false,
            suggestedDocumentType,
            suggestedFiscalYear,
          }),
        ]),
      });
    }

    return candidates;
  }
}
