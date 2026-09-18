import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { SearchIdentityChecker } from './search-identity';
import { isKnownDirectoryHost } from './result-classification';
import {
  IdentityConfidence,
  IdentityEvidenceType,
} from '../../generated/prisma/client';

export type WebsiteCandidateRecommendation = 'APPROVE' | 'REVIEW' | 'REJECT';

export interface WebsiteCandidateRescoringReport {
  candidateId: string;
  brfId: string;
  brfName: string;
  url: string;
  hostname: string;
  isDirectoryHost: boolean;
  /** Endast satt om hostnamnet INTE var en känd katalog (annars görs aldrig en riktig hämtning). */
  identityConfidence: IdentityConfidence | null;
  evidenceTypes: IdentityEvidenceType[];
  status:
    | 'OK'
    | 'ROBOTS_BLOCKED'
    | 'SAFE_FETCH_BLOCKED'
    | 'DIRECTORY_SKIPPED'
    | 'NOT_FOUND';
  recommendation: WebsiteCandidateRecommendation;
  reason: string;
  /** DEL 9: vilka av de starka signalerna som saknas för att motivera APPROVE. */
  missingForApprove: string[];
}

/**
 * BRF-069 DEL 2/6: den delade, EN GÅNG definierade confidence→rekommendation-
 * regeln (DEL 6:s "confidence policy") - används BÅDE av den billiga,
 * databas-endast rekommendationen i website-review-kön (ingen nätverkstrafik)
 * OCH av den riktiga, nätverksbaserade omvärderingen nedan, så de två ALDRIG
 * kan komma i otakt med varandra.
 *
 * VERY_HIGH/HIGH -> APPROVE (granskning + apply tillåten).
 * MEDIUM/LOW     -> REVIEW (mänsklig granskning krävs, apply tillåten
 *                   FÖRST efter ett explicit mänskligt beslut - se DEL 6:s
 *                   uttryckliga krav "LOW ska INTE uppgraderas automatiskt
 *                   bara för att en människa öppnar kandidaten").
 * CONFLICT        -> REJECT (apply blockerad, alltid).
 */
export function computeRecommendationFromConfidence(
  confidence: IdentityConfidence,
): { recommendation: WebsiteCandidateRecommendation; reason: string } {
  if (confidence === IdentityConfidence.CONFLICT) {
    return {
      recommendation: 'REJECT',
      reason:
        'Ett annat organisationsnummer hittades på sidan - sannolikt fel förening.',
    };
  }
  if (
    confidence === IdentityConfidence.VERY_HIGH ||
    confidence === IdentityConfidence.HIGH
  ) {
    return {
      recommendation: 'APPROVE',
      reason: `Tillräcklig identitetsevidens (${confidence}).`,
    };
  }
  return {
    recommendation: 'REVIEW',
    reason: `Otillräcklig identitetsevidens (${confidence}) för automatiskt godkännande.`,
  };
}

/**
 * BRF-068 DEL 9: speglar EXAKT `computeExternalSourceIdentityConfidence()`s
 * villkor för VERY_HIGH/HIGH (`external-source-identity.ts`) - INTE en egen,
 * parallell tolkning. `checkWebsiteIdentity()` sätter alltid
 * `isOwnBrfDomain: false` (den signalen hör hemma i en annan, Brf.website-
 * baserad kontroll), så OFFICIAL_BRF_DOMAIN kan aldrig förekomma via denna
 * väg och utelämnas medvetet här - att lista den som "saknad" hade varit
 * missvisande (den kan strukturellt aldrig uppfyllas av denna kontroll).
 */
export function computeMissingSignalsForApprove(
  evidenceTypes: IdentityEvidenceType[],
): string[] {
  const has = (t: IdentityEvidenceType) => evidenceTypes.includes(t);
  if (has(IdentityEvidenceType.ORGANISATION_NUMBER_ON_PAGE)) return [];
  const nameOnPage = has(IdentityEvidenceType.EXACT_BRF_NAME_ON_PAGE);
  const addressMatch = has(IdentityEvidenceType.ADDRESS_MATCH_ON_PAGE);
  if (nameOnPage && addressMatch) return [];

  const missing: string[] = [
    'ORGANISATION_NUMBER_ON_PAGE (skulle ensamt räcka för VERY_HIGH)',
  ];
  if (!nameOnPage) {
    missing.push(
      'EXACT_BRF_NAME_ON_PAGE (krävs tillsammans med adressträff för HIGH)',
    );
  }
  if (!addressMatch) {
    missing.push(
      'ADDRESS_MATCH_ON_PAGE (krävs tillsammans med namnträff för HIGH)',
    );
  }
  return missing;
}

/**
 * BRF-068 DEL 8: read-only omvärdering av en BEFINTLIG BRF_WEBSITE-kandidat
 * med DAGENS regler (directory-denylist + SearchIdentityChecker/
 * external-source-identity - exakt samma byggstenar som en ny SEARCH-
 * kandidat redan går genom, se search-identity.ts). Viktigt för kandidater
 * skapade FÖRE denylistan/identitetsscoringen fanns eller hann utökas.
 *
 * Gör ALDRIG en skrivning - varken till kandidaten, Brf.website, eller något
 * annat. Ett separat, explicit apply-steg (utanför denna sprints scope,
 * se DEL 16) krävs för att en rekommendation ska bli en faktisk ändring.
 */
@Injectable()
export class WebsiteCandidateRescoringService {
  private readonly logger = new Logger(WebsiteCandidateRescoringService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly searchIdentityChecker: SearchIdentityChecker,
  ) {}

  async reEvaluateCandidate(
    candidateId: string,
  ): Promise<WebsiteCandidateRescoringReport> {
    const candidate = await this.prisma.externalSourceCandidate.findUnique({
      where: { id: candidateId },
      include: { brf: true },
    });
    if (!candidate) {
      return {
        candidateId,
        brfId: '',
        brfName: '',
        url: '',
        hostname: '',
        isDirectoryHost: false,
        identityConfidence: null,
        evidenceTypes: [],
        status: 'NOT_FOUND',
        recommendation: 'REJECT',
        reason: 'Kandidaten hittades inte.',
        missingForApprove: [],
      };
    }

    const brf = candidate.brf;
    let hostname: string;
    try {
      hostname = new URL(candidate.url).hostname.toLowerCase();
    } catch {
      return {
        candidateId,
        brfId: brf.id,
        brfName: brf.name,
        url: candidate.url,
        hostname: '',
        isDirectoryHost: false,
        identityConfidence: null,
        evidenceTypes: [],
        status: 'SAFE_FETCH_BLOCKED',
        recommendation: 'REJECT',
        reason: 'Ogiltig URL.',
        missingForApprove: [],
      };
    }

    if (isKnownDirectoryHost(hostname)) {
      this.logger.debug(
        `Kandidat ${candidateId} (${hostname}) är en känd katalog/aggregator - ingen hämtning görs.`,
      );
      return {
        candidateId,
        brfId: brf.id,
        brfName: brf.name,
        url: candidate.url,
        hostname,
        isDirectoryHost: true,
        identityConfidence: null,
        evidenceTypes: [],
        status: 'DIRECTORY_SKIPPED',
        recommendation: 'REJECT',
        reason: `${hostname} är en känd katalog-/aggregator-/mäklardomän - kan aldrig bli en officiell webbplats.`,
        missingForApprove: [],
      };
    }

    const result = await this.searchIdentityChecker.checkWebsiteIdentity(
      candidate.url,
      {
        brfName: brf.name,
        organisationNumber: brf.organisationNumber,
        correspondenceStreet: brf.correspondenceStreet,
        municipality: brf.municipality,
      },
    );

    const evidenceTypes = result.evidence.map((e) => e.type);
    const missingForApprove = computeMissingSignalsForApprove(evidenceTypes);

    let recommendation: WebsiteCandidateRecommendation;
    let reason: string;
    if (result.status === 'ROBOTS_BLOCKED') {
      recommendation = 'REVIEW';
      reason =
        'robots.txt förbjuder hämtning av denna sida - kan inte automatiskt verifieras.';
    } else if (result.status === 'SAFE_FETCH_BLOCKED') {
      recommendation = 'REVIEW';
      reason = `Sidan kunde inte hämtas (${result.errorMessage ?? 'okänt fel'}) - kan inte automatiskt verifieras.`;
    } else {
      ({ recommendation, reason } = computeRecommendationFromConfidence(
        result.identityConfidence,
      ));
    }

    return {
      candidateId,
      brfId: brf.id,
      brfName: brf.name,
      url: candidate.url,
      hostname,
      isDirectoryHost: false,
      identityConfidence: result.identityConfidence,
      evidenceTypes,
      status: result.status,
      recommendation,
      reason,
      missingForApprove: recommendation === 'APPROVE' ? [] : missingForApprove,
    };
  }
}
