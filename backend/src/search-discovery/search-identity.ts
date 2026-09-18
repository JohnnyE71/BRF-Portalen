import { Injectable, Logger } from '@nestjs/common';
import { SafeHttpClient } from '../document-discovery/safe-fetch/safe-http-client';
import { parseAllowedUrl } from '../document-discovery/safe-fetch/url-guard';
import { fetchRobotsRules } from '../document-discovery/providers/robots-txt';
import { parsePageContent } from '../external-sources/page-content-parser';
import {
  buildExternalSourcePageEvidence,
  computeExternalSourceIdentityConfidence,
} from '../external-sources/external-source-identity';
import { PdfIdentityInspector } from '../document-discovery/providers/pdf-identity-inspector';
import { IdentityEvidenceItem } from '../document-discovery/providers/identity';
import { IdentityConfidence } from '../../generated/prisma/client';

/**
 * BRF-024D DEL 15/16/17: identitetskontroll för en sökträff klassificerad
 * POTENTIAL_WEBSITE - EXAKT samma byggstenar som
 * ExternalSourcesService.fetchAndCheckIdentity() använder
 * (buildExternalSourcePageEvidence/computeExternalSourceIdentityConfidence/
 * robots.txt via SafeHttpClient), fristående så SearchDiscoveryService kan
 * anropa den utan att ExternalSourcesService behöver exponera sin privata
 * hjälpmetod. Ingen ny SSRF-/robots-logik - allt går via SafeHttpClient/
 * fetchRobotsRules precis som resten av kodbasen.
 */
export interface WebsiteIdentityCheckInput {
  brfName: string;
  organisationNumber: string | null;
  correspondenceStreet: string | null;
  municipality: string | null;
}

export interface WebsiteIdentityCheckResult {
  status: 'OK' | 'ROBOTS_BLOCKED' | 'SAFE_FETCH_BLOCKED';
  title: string | null;
  evidence: IdentityEvidenceItem[];
  identityConfidence: IdentityConfidence;
  errorMessage?: string;
}

const PAGE_FETCH_MAX_BYTES = 5 * 1024 * 1024;
const PAGE_FETCH_TIMEOUT_MS = 12_000;

@Injectable()
export class SearchIdentityChecker {
  private readonly logger = new Logger(SearchIdentityChecker.name);

  constructor(
    private readonly safeHttp: SafeHttpClient,
    private readonly pdfIdentityInspector: PdfIdentityInspector,
  ) {}

  async checkWebsiteIdentity(
    url: string,
    brf: WebsiteIdentityCheckInput,
  ): Promise<WebsiteIdentityCheckResult> {
    try {
      const parsed = parseAllowedUrl(url);
      const robots = await fetchRobotsRules(
        this.safeHttp,
        new URL(parsed.origin),
      );
      if (!robots.isAllowed(parsed.pathname)) {
        return {
          status: 'ROBOTS_BLOCKED',
          title: null,
          evidence: [],
          identityConfidence: IdentityConfidence.LOW,
        };
      }

      const res = await this.safeHttp.fetch(url, {
        allowedContentTypePrefixes: ['text/html'],
        maxBytes: PAGE_FETCH_MAX_BYTES,
        timeoutMs: PAGE_FETCH_TIMEOUT_MS,
      });
      const html = res.body.toString('utf-8');
      const { title, pageText } = parsePageContent(html, res.finalUrl);

      const evidence = buildExternalSourcePageEvidence({
        brfName: brf.brfName,
        organisationNumber: brf.organisationNumber,
        correspondenceStreet: brf.correspondenceStreet,
        municipality: brf.municipality,
        pageText,
        // En sökträff är per definition INTE redan känd som BRF:ens egen
        // domän - den signalen (OFFICIAL_BRF_DOMAIN) hör bara hemma i
        // ExternalSourcesService:s Brf.website-baserade kontroll.
        isOwnBrfDomain: false,
      });
      const identityConfidence =
        computeExternalSourceIdentityConfidence(evidence);
      return { status: 'OK', title, evidence, identityConfidence };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `Sökidentitetskontroll misslyckades för ${url}: ${message}`,
      );
      return {
        status: 'SAFE_FETCH_BLOCKED',
        title: null,
        evidence: [],
        identityConfidence: IdentityConfidence.LOW,
        errorMessage: message,
      };
    }
  }

  /** DEL 19: samma PdfIdentityInspector som direktdokumentupptäckt redan använder - ingen parallell PDF-hämtning. */
  async checkDocumentIdentity(
    url: string,
    brf: { name: string; organisationNumber: string | null },
  ) {
    return this.pdfIdentityInspector.inspect(url, brf);
  }
}
