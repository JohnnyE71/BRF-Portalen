import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeOrgNumberDigits } from '../document-discovery/providers/org-number-match';
import { PopulationRecordInput } from './providers/population-provider.interface';
import { MatchResult } from './matcher/existing-brf-matcher';
import { BolagsverketVerificationResult } from './verification/bolagsverket-candidate-verification.service';
import {
  BrfCandidateStatus,
  BrfCandidateVerificationOutcome,
  BrfPopulationSource,
  IdentityConfidence,
  Prisma,
} from '../../generated/prisma/client';

const CANDIDATE_INCLUDE = {
  evidence: { orderBy: { createdAt: 'asc' } },
  linkedBrf: { select: { id: true, name: true, organisationNumber: true } },
  discoveredInRun: {
    select: { id: true, source: true, scopeType: true, scopeValue: true },
  },
} satisfies Prisma.BrfCandidateInclude;

type CandidateWithDetails = Prisma.BrfCandidateGetPayload<{
  include: typeof CANDIDATE_INCLUDE;
}>;

/** Minsta yta upsertFromMatch/execute() behöver för en redan befintlig rad (BRF-019E: pre-fetchas av anroparen, se findExistingForRecord). */
export type ExistingBrfCandidateRow = Prisma.BrfCandidateGetPayload<{
  select: {
    id: true;
    candidateStatus: true;
    verificationOutcome: true;
  };
}>;

function toCandidateResponse(candidate: CandidateWithDetails) {
  return {
    id: candidate.id,
    organisationNumber: candidate.organisationNumber,
    name: candidate.name,
    organisationForm: candidate.organisationForm,
    municipality: candidate.municipality,
    municipalityCode: candidate.municipalityCode,
    county: candidate.county,
    address: candidate.address,
    postalCode: candidate.postalCode,
    city: candidate.city,
    registrationDate: candidate.registrationDate,
    sourceStatus: candidate.sourceStatus,
    identityConfidence: candidate.identityConfidence,
    candidateStatus: candidate.candidateStatus,
    discoveredAt: candidate.discoveredAt,
    lastObservedAt: candidate.lastObservedAt,
    discoveredInRun: candidate.discoveredInRun,
    evidence: candidate.evidence.map((e) => ({
      type: e.type,
      detail: e.detail,
    })),
    reviewedAt: candidate.reviewedAt,
    reviewedById: candidate.reviewedById,
    rejectionReason: candidate.rejectionReason,
    linkedBrfId: candidate.linkedBrfId,
    linkedBrf: candidate.linkedBrf,
    // BRF-019E: verifieringsutfall och identityConfidence är MEDVETET olika
    // begrepp (§1) - exponeras därför som separata fält, ingen sammanslagning.
    verificationOutcome: candidate.verificationOutcome,
    verifiedAt: candidate.verifiedAt,
    bolagsverketName: candidate.bolagsverketName,
    bolagsverketOrganisationForm: candidate.bolagsverketOrganisationForm,
    bolagsverketOrganisationFormKod: candidate.bolagsverketOrganisationFormKod,
    bolagsverketRawOrganisationNumber:
      candidate.bolagsverketRawOrganisationNumber,
    nameConflict: candidate.nameConflict,
    verificationErrorMessage: candidate.verificationErrorMessage,
    createdAt: candidate.createdAt,
    updatedAt: candidate.updatedAt,
  };
}

export type BrfCandidateResponse = ReturnType<typeof toCandidateResponse>;

interface EvidenceItem {
  type:
    | 'STRUCTURED_ORGANISATION_NUMBER'
    | 'STRUCTURED_ORGANISATION_FORM_BRF'
    | 'STRUCTURED_MUNICIPALITY_MATCH'
    | 'STRUCTURED_NAME_MATCH'
    | 'STRUCTURED_ADDRESS_MATCH'
    | 'BOLAGSVERKET_VERIFICATION_CONFIRMED'
    | 'BOLAGSVERKET_VERIFICATION_REJECTED'
    | 'BOLAGSVERKET_VERIFICATION_INCONCLUSIVE'
    | 'BOLAGSVERKET_NAME_CONFLICT';
  detail: string | null;
}

/** Deterministiska regler (§22) - INGEN AI-gissning. Ett strukturerat, bekräftat org.nr från en BRF-specifik källa ger hög/mycket hög confidence; utan org.nr kan posten inte unikt/säkert identifieras. */
function computeIdentityConfidence(
  record: PopulationRecordInput,
  hasOrgNumber: boolean,
): IdentityConfidence {
  if (!hasOrgNumber) return IdentityConfidence.LOW;
  return record.organisationForm
    ? IdentityConfidence.VERY_HIGH
    : IdentityConfidence.HIGH;
}

function buildEvidence(
  record: PopulationRecordInput,
  hasOrgNumber: boolean,
  scopeMunicipality: string,
): EvidenceItem[] {
  const evidence: EvidenceItem[] = [];
  if (hasOrgNumber) {
    evidence.push({
      type: 'STRUCTURED_ORGANISATION_NUMBER',
      detail: `Organisationsnummer från källan: ${record.organisationNumber}`,
    });
  }
  evidence.push({
    type: 'STRUCTURED_ORGANISATION_FORM_BRF',
    detail: record.organisationForm
      ? `Organisationsform enligt källan: ${record.organisationForm}`
      : 'Källan är en katalog specifikt för bostadsrättsföreningar (ingen egen strukturerad organisationsformkod).',
  });
  evidence.push({
    type: 'STRUCTURED_MUNICIPALITY_MATCH',
    detail: `Hittad inom sökt kommun: ${scopeMunicipality}`,
  });
  evidence.push({ type: 'STRUCTURED_NAME_MATCH', detail: record.name });
  if (record.address || record.postalCode || record.city) {
    evidence.push({
      type: 'STRUCTURED_ADDRESS_MATCH',
      detail: [record.address, record.postalCode, record.city]
        .filter(Boolean)
        .join(', '),
    });
  }
  return evidence;
}

/**
 * BRF-019E §2/§3/§4: candidateStatus som DIREKT följer av ett
 * verifieringsutfall - `null` betyder "ingen statusändring" (kandidaten
 * förblir PENDING, väntar på mänsklig ELLER teknisk uppföljning). VIKTIGT:
 * detta anropas ENDAST när det är säkert att göra det (create, eller en
 * retry av en tidigare LOOKUP_ERROR-rad som ännu inte rörts av en människa -
 * se upsertFromMatch).
 */
function deriveCandidateStatusFromVerification(
  verification: BolagsverketVerificationResult,
): BrfCandidateStatus | null {
  switch (verification.outcome) {
    case 'NOT_BRF':
      return BrfCandidateStatus.NOT_BRF;
    case 'IDENTITY_CONFLICT':
      return BrfCandidateStatus.IDENTITY_CONFLICT;
    // VERIFIED_BRF: §2 - får INTE auto-approve, förblir PENDING.
    // NOT_FOUND/LOOKUP_ERROR/NOT_VERIFIABLE: §4/§5 - bevaras för
    // mänsklig/teknisk uppföljning, förblir PENDING.
    default:
      return null;
  }
}

function verificationFieldsFrom(
  verification: BolagsverketVerificationResult,
  verificationSourceReferenceId: string | null,
) {
  return {
    verificationOutcome: verification.outcome,
    verifiedAt: verification.verifiedAt,
    bolagsverketName: verification.bolagsverketName,
    bolagsverketOrganisationForm: verification.bolagsverketOrganisationForm,
    bolagsverketOrganisationFormKod:
      verification.bolagsverketOrganisationFormKod,
    bolagsverketRawOrganisationNumber:
      verification.bolagsverketRawOrganisationNumber,
    nameConflict: verification.nameConflict,
    verificationErrorMessage: verification.errorMessage,
    verificationSourceReferenceId,
  };
}

const VERIFICATION_INCONCLUSIVE_REASON: Record<string, string> = {
  NOT_FOUND:
    'Bolagsverket hittade ingen organisation för detta organisationsnummer.',
  LOOKUP_ERROR:
    'Bolagsverket-uppslaget misslyckades tekniskt - kan behöva köras om.',
  NOT_VERIFIABLE:
    'Kunde inte verifieras mot Bolagsverket - organisationsnummer saknas.',
  IDENTITY_CONFLICT:
    'Bolagsverkets svar gäller ett annat organisationsnummer än det uppslagna.',
};

/** Append-only evidens för ETT verifieringsförsök (§11 i CLAUDE.md - raderas/skrivs aldrig över, bara läggs till). */
function buildVerificationEvidence(
  verification: BolagsverketVerificationResult,
  record: PopulationRecordInput,
): EvidenceItem[] {
  const items: EvidenceItem[] = [];
  if (verification.outcome === 'VERIFIED_BRF') {
    items.push({
      type: 'BOLAGSVERKET_VERIFICATION_CONFIRMED',
      detail: `Bolagsverket bekräftar organisationsform BRF${verification.bolagsverketName ? ` (${verification.bolagsverketName})` : ''}.`,
    });
  } else if (verification.outcome === 'NOT_BRF') {
    items.push({
      type: 'BOLAGSVERKET_VERIFICATION_REJECTED',
      detail: `Bolagsverket anger annan organisationsform (${verification.bolagsverketOrganisationForm ?? 'okänd'}) för ${verification.bolagsverketName ?? 'okänt namn'}.`,
    });
  } else {
    const reason =
      VERIFICATION_INCONCLUSIVE_REASON[verification.outcome] ??
      `Verifieringsutfall: ${verification.outcome}.`;
    items.push({
      type: 'BOLAGSVERKET_VERIFICATION_INCONCLUSIVE',
      detail: verification.errorMessage
        ? `${reason} (${verification.errorMessage})`
        : reason,
    });
  }
  if (verification.nameConflict) {
    items.push({
      type: 'BOLAGSVERKET_NAME_CONFLICT',
      detail: `Källans namn ("${record.name}") avviker väsentligt från Bolagsverkets namn ("${verification.bolagsverketName ?? 'okänt'}") - kräver manuell granskning (§6).`,
    });
  }
  return items;
}

@Injectable()
export class BrfCandidateService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * BRF-019E: pre-fetchas av BrfPopulationDiscoveryService.execute() INNAN
   * ett ev. Bolagsverket-anrop görs, så att en redan befintlig kandidat
   * ALDRIG orsakar ett onödigt (eller dubbelt räknat) verifieringsförsök -
   * se `needsVerification`-beslutet i execute(). Samma sökordning som
   * BRF-019B: organisationsnummer om det finns, annars namn+kommun.
   */
  async findExistingForRecord(
    record: PopulationRecordInput,
    scopeMunicipality: string,
  ): Promise<ExistingBrfCandidateRow | null> {
    const normalizedOrgNumber = record.organisationNumber
      ? normalizeOrgNumberDigits(record.organisationNumber)
      : null;
    const hasOrgNumber =
      !!normalizedOrgNumber && normalizedOrgNumber.length === 10;
    const select = {
      id: true,
      candidateStatus: true,
      verificationOutcome: true,
    } as const;

    return hasOrgNumber
      ? this.prisma.brfCandidate.findUnique({
          where: { organisationNumber: normalizedOrgNumber },
          select,
        })
      : this.prisma.brfCandidate.findFirst({
          where: {
            organisationNumber: null,
            name: record.name,
            municipality: scopeMunicipality,
          },
          select,
        });
  }

  /**
   * Idempotent skapande/re-observation (§20). En MATCH (EXACT_MATCH) skapar
   * ALDRIG en rad här - anroparen (BrfPopulationDiscoveryService) filtrerar
   * bort dessa innan detta anrops. Mänsklig status (candidateStatus/
   * reviewedAt/reviewedById/rejectionReason/linkedBrfId vid DUPLICATE)
   * rörs ALDRIG av en re-observation.
   *
   * BRF-019E: `existing` FÖRVÄNTAS pre-fetchad av anroparen (se
   * findExistingForRecord) - undviker en andra, potentiellt racy lookup.
   * `verification` är satt ENDAST när ett verifieringsförsök faktiskt
   * gjordes denna körning (brand ny kandidat, eller en retry av en
   * tidigare LOOKUP_ERROR - se execute()). Statusändring från ett
   * verifieringsutfall sker ENDAST om kandidaten fortfarande är PENDING -
   * en människa som redan granskat (APPROVED/REJECTED/DUPLICATE/IMPORTED)
   * eller en tidigare NOT_BRF/IDENTITY_CONFLICT-slutsats rörs ALDRIG.
   */
  async upsertFromMatch(params: {
    record: PopulationRecordInput;
    match: Extract<MatchResult, { kind: 'NEW' | 'IDENTITY_CONFLICT' }>;
    scopeMunicipality: string;
    runId: string;
    sourceReferenceId: string | null;
    existing: ExistingBrfCandidateRow | null;
    verification?: BolagsverketVerificationResult;
    verificationSourceReferenceId?: string | null;
  }): Promise<{ created: boolean; candidateId: string }> {
    const {
      record,
      match,
      scopeMunicipality,
      runId,
      sourceReferenceId,
      existing,
      verification,
      verificationSourceReferenceId,
    } = params;
    const normalizedOrgNumber = record.organisationNumber
      ? normalizeOrgNumberDigits(record.organisationNumber)
      : null;
    const hasOrgNumber =
      !!normalizedOrgNumber && normalizedOrgNumber.length === 10;

    const descriptiveData = {
      name: record.name,
      organisationForm: record.organisationForm,
      municipality: scopeMunicipality,
      municipalityCode: record.municipalityCode,
      county: record.county,
      address: record.address,
      postalCode: record.postalCode,
      city: record.city,
      registrationDate: record.registrationDate,
      sourceStatus: record.sourceStatus,
    };

    if (existing) {
      const updateData: Prisma.BrfCandidateUpdateInput = {
        ...descriptiveData,
        lastObservedAt: new Date(),
      };
      if (verification) {
        Object.assign(
          updateData,
          verificationFieldsFrom(
            verification,
            verificationSourceReferenceId ?? null,
          ),
        );
        // Retry-fallet (§4): endast en kandidat som fortfarande är PENDING
        // (aldrig rörd av en människa, aldrig tidigare systemslutsats som
        // NOT_BRF/IDENTITY_CONFLICT) får sin status uppdaterad av ett nytt
        // utfall.
        if (existing.candidateStatus === BrfCandidateStatus.PENDING) {
          const derivedStatus =
            deriveCandidateStatusFromVerification(verification);
          if (derivedStatus) updateData.candidateStatus = derivedStatus;
          if (verification.outcome === 'IDENTITY_CONFLICT') {
            updateData.identityConfidence = IdentityConfidence.CONFLICT;
          }
        }
      }
      await this.prisma.brfCandidate.update({
        where: { id: existing.id },
        data: updateData,
      });
      if (verification) {
        const evidence = buildVerificationEvidence(verification, record);
        if (evidence.length > 0) {
          await this.prisma.brfCandidateEvidence.createMany({
            data: evidence.map((e) => ({ ...e, candidateId: existing.id })),
          });
        }
      }
      return { created: false, candidateId: existing.id };
    }

    let candidateStatus: BrfCandidateStatus =
      match.kind === 'IDENTITY_CONFLICT'
        ? BrfCandidateStatus.IDENTITY_CONFLICT
        : BrfCandidateStatus.PENDING;
    let identityConfidence: IdentityConfidence =
      match.kind === 'IDENTITY_CONFLICT'
        ? IdentityConfidence.CONFLICT
        : computeIdentityConfidence(record, hasOrgNumber);

    if (verification) {
      const derivedStatus = deriveCandidateStatusFromVerification(verification);
      if (derivedStatus) candidateStatus = derivedStatus;
      if (verification.outcome === 'IDENTITY_CONFLICT') {
        identityConfidence = IdentityConfidence.CONFLICT;
      }
    }

    const evidence = buildEvidence(record, hasOrgNumber, scopeMunicipality);
    if (match.kind === 'IDENTITY_CONFLICT') {
      evidence.push({
        type: 'STRUCTURED_MUNICIPALITY_MATCH',
        detail: match.reason,
      });
    }
    if (verification) {
      evidence.push(...buildVerificationEvidence(verification, record));
    }

    const created = await this.prisma.brfCandidate.create({
      data: {
        organisationNumber: normalizedOrgNumber,
        ...descriptiveData,
        identityConfidence,
        candidateStatus,
        discoveredInRunId: runId,
        sourceReferenceId,
        linkedBrfId: match.kind === 'IDENTITY_CONFLICT' ? match.brf.id : null,
        evidence: { createMany: { data: evidence } },
        ...(verification
          ? verificationFieldsFrom(
              verification,
              verificationSourceReferenceId ?? null,
            )
          : {}),
      },
    });
    return { created: true, candidateId: created.id };
  }

  async findOne(id: string): Promise<BrfCandidateResponse> {
    const candidate = await this.prisma.brfCandidate.findUnique({
      where: { id },
      include: CANDIDATE_INCLUDE,
    });
    if (!candidate) {
      throw new NotFoundException(`BrfCandidate med id ${id} hittades inte.`);
    }
    return toCandidateResponse(candidate);
  }

  async list(query: {
    status?: BrfCandidateStatus;
    municipality?: string;
    identityConfidence?: IdentityConfidence;
    source?: BrfPopulationSource;
    // BRF-019G §4: egna filter, medvetet skilda från status/identityConfidence
    // ovan (samma begreppsseparation som BRF-019E §1 - verifieringsutfall
    // och namnkonflikt är INTE candidateStatus/identityConfidence).
    verificationOutcome?: BrfCandidateVerificationOutcome;
    nameConflict?: boolean;
    search?: string;
    page?: number;
    pageSize?: number;
    sortBy?:
      | 'discoveredAt'
      | 'name'
      | 'municipality'
      | 'identityConfidence'
      | 'candidateStatus';
    sortOrder?: 'asc' | 'desc';
  }) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 25;
    const sortBy = query.sortBy ?? 'discoveredAt';
    const sortOrder = query.sortOrder ?? 'desc';

    const where: Prisma.BrfCandidateWhereInput = {
      AND: [
        query.status ? { candidateStatus: query.status } : {},
        query.municipality ? { municipality: query.municipality } : {},
        query.identityConfidence
          ? { identityConfidence: query.identityConfidence }
          : {},
        query.source ? { discoveredInRun: { source: query.source } } : {},
        query.verificationOutcome
          ? { verificationOutcome: query.verificationOutcome }
          : {},
        query.nameConflict !== undefined
          ? { nameConflict: query.nameConflict }
          : {},
        query.search
          ? {
              OR: [
                { name: { contains: query.search, mode: 'insensitive' } },
                { organisationNumber: { contains: query.search } },
              ],
            }
          : {},
      ],
    };

    const [items, total] = await Promise.all([
      this.prisma.brfCandidate.findMany({
        where,
        include: CANDIDATE_INCLUDE,
        orderBy: { [sortBy]: sortOrder },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.brfCandidate.count({ where }),
    ]);

    return {
      items: items.map(toCandidateResponse),
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  async getSummary() {
    const rows = await this.prisma.brfCandidate.groupBy({
      by: ['candidateStatus'],
      _count: { _all: true },
    });
    const statuses: BrfCandidateStatus[] = [
      'PENDING',
      'APPROVED',
      'REJECTED',
      'DUPLICATE',
      'IMPORTED',
      'IDENTITY_CONFLICT',
      'NOT_BRF',
    ];
    const byStatus = Object.fromEntries(
      statuses.map((s) => [
        s,
        rows.find((r) => r.candidateStatus === s)?._count._all ?? 0,
      ]),
    ) as Record<BrfCandidateStatus, number>;
    return { total: rows.reduce((sum, r) => sum + r._count._all, 0), byStatus };
  }

  /** §31: godkännande markerar BARA att en människa granskat och bedömt kandidaten som en legitim ny BRF - skapar ALDRIG en Brf. Import/apply är uttryckligen INTE en del av BRF-019B. */
  async approve(
    id: string,
    reviewerUserId?: string,
  ): Promise<BrfCandidateResponse> {
    await this.prisma.brfCandidate.update({
      where: { id },
      data: {
        candidateStatus: BrfCandidateStatus.APPROVED,
        reviewedAt: new Date(),
        reviewedById: reviewerUserId,
      },
    });
    return this.findOne(id);
  }

  async reject(
    id: string,
    reason: string | undefined,
    reviewerUserId?: string,
  ): Promise<BrfCandidateResponse> {
    await this.prisma.brfCandidate.update({
      where: { id },
      data: {
        candidateStatus: BrfCandidateStatus.REJECTED,
        reviewedAt: new Date(),
        reviewedById: reviewerUserId,
        rejectionReason: reason ?? null,
      },
    });
    return this.findOne(id);
  }

  /** Granskaren identifierade kandidaten som en redan befintlig BRF (§34) - länkar, skapar INGEN ny BRF. */
  async markDuplicate(
    id: string,
    linkedBrfId: string,
    reviewerUserId?: string,
  ): Promise<BrfCandidateResponse> {
    const brf = await this.prisma.brf.findUnique({
      where: { id: linkedBrfId },
    });
    if (!brf) {
      throw new NotFoundException(`BRF med id ${linkedBrfId} hittades inte.`);
    }
    await this.prisma.brfCandidate.update({
      where: { id },
      data: {
        candidateStatus: BrfCandidateStatus.DUPLICATE,
        reviewedAt: new Date(),
        reviewedById: reviewerUserId,
        linkedBrfId,
      },
    });
    return this.findOne(id);
  }
}
