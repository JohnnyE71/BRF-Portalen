import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeOrgNumberDigits } from '../document-discovery/providers/org-number-match';
import { PopulationRecordInput } from './providers/population-provider.interface';
import { MatchResult } from './matcher/existing-brf-matcher';
import { BolagsverketVerificationResult } from './verification/bolagsverket-candidate-verification.service';
import {
  ScbDiscrepancyCheckResult,
  ScbDiscrepancyService,
} from './scb-discrepancy.service';
import { normalizeMunicipalityName } from './municipality-normalize';
import { StoredGeographicVerificationOutcome } from './geographic-verification';
import { classifyEvidenceTier } from './unresolved-candidate-tier';
import { ActivityClassification } from '../bolagsverket/activity-classification';
import {
  BulkApprovalBlockReason,
  computeBulkApprovalEligibility,
} from './bulk-approval-eligibility';
import {
  BrfCandidateStatus,
  BrfCandidateVerificationOutcome,
  BrfFieldName,
  BrfPopulationSource,
  DataQuality,
  GeographicVerificationStatus,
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

/**
 * BRF-024B DEL 2/3/4: en distinkt population-KÄLLA (SCB/SvenskBRF) som
 * någon gång observerat detta organisationsnummer i en riktig
 * `BrfPopulationRunSample`-rad (`kind=MATCH`) - OAVSETT om den observationen
 * skapade denna kandidat eller bara "råkade se" ett org.nr som redan var en
 * kandidat från en annan källa (BRF-024A DEL 16: cross-provider-dedupe
 * skriver ALDRIG en andra `BrfCandidate`-rad, men samplen från BÅDA
 * körningarna finns kvar). Detta är den enda platsen "observerad från flera
 * källor" kan härledas ifrån, eftersom `BrfCandidate`s egna beskrivande
 * fält (name/address/...) skrivs över av VARJE ny observation
 * (upsertFromMatch, existing-grenen) - den ursprungliga källans exakta
 * värden överlever alltså INTE på kandidatraden, bara i samplen.
 */
export interface CandidateSourceObservation {
  source: BrfPopulationSource;
  observedAt: string;
  name: string | null;
  municipalityAtSource: string | null;
  address: string | null;
  postalCode: string | null;
  city: string | null;
  registrationDate: string | null;
  sourceStatus: string | null;
}

export interface CandidateDiscrepancyInfo {
  reasonCode: string;
  reason: string;
  detail: string;
  checkedAt: string;
}

function toCandidateResponse(
  candidate: CandidateWithDetails,
  sourceObservations: CandidateSourceObservation[] = [],
  discrepancyCheck: CandidateDiscrepancyInfo | null = null,
) {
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
    // BRF-052 DEL 3/5: se schema.prisma-kommentaren på BrfCandidate - den
    // AUKTORITATIVA multi-källe-signalen (till skillnad från
    // sourceObservations nedan, som är en bästa-ansträngning-sampling).
    scbObservedAt: candidate.scbObservedAt,
    svenskBrfObservedAt: candidate.svenskBrfObservedAt,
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
    bolagsverketStreet: candidate.bolagsverketStreet,
    bolagsverketPostalCode: candidate.bolagsverketPostalCode,
    bolagsverketPostalCity: candidate.bolagsverketPostalCity,
    bolagsverketCareOf: candidate.bolagsverketCareOf,
    // BRF-056 DEL 1: mänskligt/verifierat geografiskt beslut (BRF-055B).
    geographicVerificationStatus: candidate.geographicVerificationStatus,
    geographicVerifiedAt: candidate.geographicVerifiedAt,
    geographicVerificationNote: candidate.geographicVerificationNote,
    nameConflict: candidate.nameConflict,
    verificationErrorMessage: candidate.verificationErrorMessage,
    createdAt: candidate.createdAt,
    updatedAt: candidate.updatedAt,
    // BRF-024B DEL 2/3/4: additiva, read-only fält - ändrar ALDRIG
    // kandidatens egna huvudfält, bara EXTRA kontext för granskningsvyn.
    sourceObservations,
    discrepancyCheck,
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
    bolagsverketStreet: verification.bolagsverketStreet,
    bolagsverketPostalCode: verification.bolagsverketPostalCode,
    bolagsverketPostalCity: verification.bolagsverketPostalCity,
    bolagsverketCareOf: verification.bolagsverketCareOf,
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
export class BrfCandidateService implements OnModuleInit {
  private readonly logger = new Logger(BrfCandidateService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly discrepancy: ScbDiscrepancyService,
  ) {}

  /**
   * BRF-054: orphan recovery för BrfBulkApprovalRun - samma etablerade
   * mönster som BRF-053:s DocumentImportBatchRun (se den permanenta regeln
   * i CLAUDE.md). Fire-and-forget-bakgrundskörningen
   * (runBulkApprovalInBackground) lever bara i processminnet - en
   * backend-omstart medan en körning pågår ska INTE kunna lämna en rad
   * kvar som PENDING/RUNNING för alltid (vilket annars hade blockerat varje
   * framtida bulk-godkännande permanent via concurrency-spärren).
   */
  async onModuleInit(): Promise<void> {
    const orphaned = await this.prisma.brfBulkApprovalRun.updateMany({
      where: { status: { in: ['PENDING', 'RUNNING'] } },
      data: {
        status: 'FAILED',
        completedAt: new Date(),
        errorMessage:
          'Avbruten av en serveromstart (upptäckt vid uppstart). Redan godkända/skapade BRF:er i denna körning är oförändrade - starta ett nytt bulk-godkännande för resterande kandidater.',
      },
    });
    if (orphaned.count > 0) {
      this.logger.warn(
        `${orphaned.count} BrfBulkApprovalRun-rad(er) var PENDING/RUNNING vid uppstart - markerade FAILED.`,
      );
    }
  }

  /**
   * BRF-024B DEL 2/3/4: EN batch-fråga över `BrfPopulationRunSample`
   * (samma N+1-undvikande princip som `ScbCoverageService`/
   * `ScbDiscrepancyService`) - bygger, för varje efterfrågat
   * organisationsnummer, listan av DISTINKTA källor (SCB/SvenskBRF) som
   * någon gång observerat det i en riktig population-körning, med den
   * SENASTE observationens rådata per källa. Gör ALDRIG ett nytt
   * SCB/SvenskBRF-anrop - läser uteslutande redan persisterade samples.
   */
  private async getSourceObservations(
    organisationNumbers: string[],
  ): Promise<Map<string, CandidateSourceObservation[]>> {
    const result = new Map<string, CandidateSourceObservation[]>();
    if (organisationNumbers.length === 0) return result;
    const samples = await this.prisma.brfPopulationRunSample.findMany({
      where: {
        kind: 'MATCH',
        organisationNumber: { in: organisationNumbers },
      },
      include: {
        run: {
          select: { source: true, startedAt: true, completedAt: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
    const seen = new Set<string>();
    for (const sample of samples) {
      if (!sample.organisationNumber) continue;
      const dedupeKey = `${sample.organisationNumber}|${sample.run.source}`;
      // Samples kommer i createdAt DESC-ordning - första träffen per
      // (org.nr, källa)-par är alltså redan den senaste observationen.
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      const list = result.get(sample.organisationNumber) ?? [];
      list.push({
        source: sample.run.source,
        observedAt: (
          sample.run.completedAt ?? sample.run.startedAt
        ).toISOString(),
        name: sample.name,
        municipalityAtSource: sample.municipalityAtSource,
        address: sample.address,
        postalCode: sample.postalCode,
        city: sample.city,
        registrationDate: sample.registrationDate
          ? sample.registrationDate.toISOString()
          : null,
        sourceStatus: sample.sourceStatus,
      });
      result.set(sample.organisationNumber, list);
    }
    return result;
  }

  /**
   * BRF-024B DEL 19-22: läser UTESLUTANDE redan persisterade
   * `ScbPopulationDiscrepancyCheck`-rader (samma read-only metod som
   * `ScbCoverageService` redan använder) - grupperar per kommunkod eftersom
   * en kontroll är scopad till (org.nr, kommunkod). Gör ALDRIG en ny
   * SCB-kontroll här.
   *
   * Många äldre kandidater (SvenskBRF-källa, före BRF-023B) saknar ett eget
   * `municipalityCode` - bara den lösa kommun-TEXTEN (`municipality`).
   * Löser koden via det officiella kommunregistret (samma normalisering
   * som HTTP-gränsen redan använder, `normalizeMunicipalityName()`) istället
   * för att tyst hoppa över dessa kandidaters avvikelsekontroller.
   */
  private async getDiscrepancyChecks(
    candidates: Array<{
      organisationNumber: string | null;
      municipalityCode: string | null;
      municipality: string | null;
    }>,
  ): Promise<Map<string, ScbDiscrepancyCheckResult>> {
    const byMunicipality = new Map<string, string[]>();
    const unresolvedNormalizedNames = new Set<string>();
    for (const c of candidates) {
      if (!c.organisationNumber) continue;
      if (c.municipalityCode) {
        const list = byMunicipality.get(c.municipalityCode) ?? [];
        list.push(c.organisationNumber);
        byMunicipality.set(c.municipalityCode, list);
      } else if (c.municipality) {
        unresolvedNormalizedNames.add(
          normalizeMunicipalityName(c.municipality),
        );
      }
    }
    if (unresolvedNormalizedNames.size > 0) {
      const resolved = await this.prisma.municipality.findMany({
        where: { normalizedName: { in: [...unresolvedNormalizedNames] } },
        select: { normalizedName: true, code: true },
      });
      const codeByNormalizedName = new Map(
        resolved.map((m): [string, string] => [m.normalizedName, m.code]),
      );
      for (const c of candidates) {
        if (!c.organisationNumber || c.municipalityCode || !c.municipality) {
          continue;
        }
        const code = codeByNormalizedName.get(
          normalizeMunicipalityName(c.municipality),
        );
        if (!code) continue;
        const list = byMunicipality.get(code) ?? [];
        list.push(c.organisationNumber);
        byMunicipality.set(code, list);
      }
    }
    const result = new Map<string, ScbDiscrepancyCheckResult>();
    for (const [municipalityCode, orgNumbers] of byMunicipality) {
      const checks = await this.discrepancy.getLatestChecksBatch(
        orgNumbers,
        municipalityCode,
      );
      for (const [orgNumber, check] of checks) result.set(orgNumber, check);
    }
    return result;
  }

  private toResponseWithContext(
    candidate: CandidateWithDetails,
    sourceObservationsByOrg: Map<string, CandidateSourceObservation[]>,
    discrepancyByOrg: Map<string, ScbDiscrepancyCheckResult>,
  ): BrfCandidateResponse {
    const orgNumber = candidate.organisationNumber;
    const check = orgNumber ? (discrepancyByOrg.get(orgNumber) ?? null) : null;
    return toCandidateResponse(
      candidate,
      orgNumber ? (sourceObservationsByOrg.get(orgNumber) ?? []) : [],
      check
        ? {
            reasonCode: check.reasonCode,
            reason: check.reason,
            detail: check.detail,
            checkedAt: check.checkedAt.toISOString(),
          }
        : null,
    );
  }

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
    // BRF-052 DEL 2/3: vilken population-källa OBSERVERADE just denna post -
    // stämplar scbObservedAt/svenskBrfObservedAt (aldrig den ANDRA källans
    // fält, oavsett create/update-gren) så en kandidat som hittas av BÅDA
    // källorna (i valfri ordning) kan visas som SCB_AND_SVENSKBRF (se
    // BrfCandidate-kommentaren i schema.prisma). Odefinierad = ingen stämpel
    // (bakåtkompatibelt för anrop utanför den kombinerade discoveryn).
    observedVia?: 'SCB' | 'SVENSKBRF';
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
      observedVia,
    } = params;
    const observedStamp: { scbObservedAt?: Date; svenskBrfObservedAt?: Date } =
      {};
    if (observedVia === 'SCB') observedStamp.scbObservedAt = new Date();
    if (observedVia === 'SVENSKBRF')
      observedStamp.svenskBrfObservedAt = new Date();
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
        ...observedStamp,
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
        ...observedStamp,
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
    const orgNumber = candidate.organisationNumber;
    const [sourceObservationsByOrg, discrepancyByOrg] = await Promise.all([
      this.getSourceObservations(orgNumber ? [orgNumber] : []),
      this.getDiscrepancyChecks([candidate]),
    ]);
    return this.toResponseWithContext(
      candidate,
      sourceObservationsByOrg,
      discrepancyByOrg,
    );
  }

  /** BRF-054: delad med list() OCH computeBulkEligibility() - identiskt filter, aldrig två parallella implementationer. */
  private buildCandidateWhere(query: {
    status?: BrfCandidateStatus;
    municipality?: string;
    identityConfidence?: IdentityConfidence;
    source?: BrfPopulationSource;
    verificationOutcome?: BrfCandidateVerificationOutcome;
    nameConflict?: boolean;
    search?: string;
  }): Prisma.BrfCandidateWhereInput {
    return {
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

    const where = this.buildCandidateWhere(query);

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

    const orgNumbers = items
      .map((c) => c.organisationNumber)
      .filter((v): v is string => !!v);
    const [sourceObservationsByOrg, discrepancyByOrg] = await Promise.all([
      this.getSourceObservations(orgNumbers),
      this.getDiscrepancyChecks(items),
    ]);

    return {
      items: items.map((c) =>
        this.toResponseWithContext(
          c,
          sourceObservationsByOrg,
          discrepancyByOrg,
        ),
      ),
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

  /**
   * BRF-021A: den explicit mänskligt utlösta åtgärden som skapar (eller
   * länkar till en redan befintlig) Brf FRÅN en godkänd kandidat. HELT
   * SEPARAT från approve() (som bara betyder "en människa bedömer detta
   * som en legitim ny förening") - detta är den enda kod i systemet som
   * får skapa en Brf från en BrfCandidate (§31, se markDuplicate ovan för
   * motsvarande princip vid en redan befintlig BRF).
   *
   * Fältnivå-proveniens: organisationsnummer/officiellt namn/
   * organisationsform hämtas FRÅN Bolagsverket-verifieringen som redan
   * gjordes vid discovery (candidate.bolagsverketName m.fl. samt
   * verificationSourceReferenceId) - ALDRIG från SvenskBRF:s egen
   * overifierade katalogtext. status/businessDescription lämnas MEDVETET
   * null - Bolagsverket-verifieringen (BRF-019E) hämtar aldrig dessa fält,
   * och att gissa dem vore §8-brott. Adress/kommun/registreringsdatum
   * kommer från SvenskBRF-observationen (candidate.address m.fl.), vilket
   * är den kategori av fält §13/§8 tillåter för den källan.
   *
   * Idempotent: ett upprepat anrop på en redan promoverad kandidat kastar
   * inte, utan returnerar samma länkade Brf igen.
   */
  async promote(
    id: string,
    reviewerUserId?: string,
  ): Promise<
    BrfCandidateResponse & {
      promotionOutcome: 'CREATED' | 'ALREADY_EXISTS_LINKED';
    }
  > {
    const candidate = await this.prisma.brfCandidate.findUnique({
      where: { id },
    });
    if (!candidate) {
      throw new NotFoundException(`BrfCandidate med id ${id} hittades inte.`);
    }

    if (candidate.linkedBrfId) {
      const existing = await this.prisma.brf.findUnique({
        where: { id: candidate.linkedBrfId },
        select: { id: true },
      });
      if (existing) {
        const response = await this.findOne(id);
        return { ...response, promotionOutcome: 'ALREADY_EXISTS_LINKED' };
      }
      // Defensivt (Brf raderas normalt aldrig, §20): länken pekar på en Brf
      // som inte längre finns. Faller igenom till en ny promotion nedan
      // istället för att fastna permanent i ett trasigt tillstånd.
    }

    if (candidate.candidateStatus !== BrfCandidateStatus.APPROVED) {
      throw new UnprocessableEntityException(
        `Kandidaten måste vara godkänd (APPROVED) innan den kan läggas till som BRF - nuvarande status: ${candidate.candidateStatus}.`,
      );
    }
    if (
      candidate.verificationOutcome !==
      BrfCandidateVerificationOutcome.VERIFIED_BRF
    ) {
      throw new UnprocessableEntityException(
        `Kandidaten är inte verifierad som en bostadsrättsförening av Bolagsverket (verifieringsutfall: ${candidate.verificationOutcome ?? 'saknas'}) - kan inte läggas till som BRF.`,
      );
    }
    if (candidate.nameConflict) {
      throw new UnprocessableEntityException(
        'Kandidaten har en olöst namnkonflikt mot Bolagsverkets uppgifter och måste granskas manuellt innan den kan läggas till som BRF.',
      );
    }
    const normalizedOrgNumber = candidate.organisationNumber
      ? normalizeOrgNumberDigits(candidate.organisationNumber)
      : null;
    if (!normalizedOrgNumber || normalizedOrgNumber.length !== 10) {
      throw new UnprocessableEntityException(
        'Kandidaten saknar ett giltigt organisationsnummer och kan inte läggas till som BRF.',
      );
    }

    const outcome = await this.prisma.$transaction(async (tx) => {
      // Omkontrollera under transaktionen - skyddar mot att kandidaten
      // hunnit promoveras av ett samtidigt anrop mellan kontrollerna ovan
      // och denna transaktion.
      const fresh = await tx.brfCandidate.findUniqueOrThrow({ where: { id } });
      if (fresh.linkedBrfId) {
        const existing = await tx.brf.findUnique({
          where: { id: fresh.linkedBrfId },
        });
        if (existing) {
          return 'ALREADY_EXISTS_LINKED' as const;
        }
      }

      // Dubblettskydd: länka till en REDAN BEFINTLIG Brf med samma org.nr
      // istället för att skapa en dubblett. Org.nr är den enda
      // identitetsavgörande signalen i systemet (samma princip som
      // ExistingBrfMatcher) - en exakt match är en säker
      // identitetsöverensstämmelse.
      const existingBrf = await tx.brf.findUnique({
        where: { organisationNumber: normalizedOrgNumber },
      });

      if (existingBrf) {
        await tx.brfCandidate.update({
          where: { id },
          data: {
            candidateStatus: BrfCandidateStatus.IMPORTED,
            linkedBrfId: existingBrf.id,
            reviewedAt: fresh.reviewedAt ?? new Date(),
            reviewedById: fresh.reviewedById ?? reviewerUserId,
          },
        });
        return 'ALREADY_EXISTS_LINKED' as const;
      }

      const brf = await tx.brf.create({
        data: {
          organisationNumber: normalizedOrgNumber,
          name: candidate.bolagsverketName ?? candidate.name,
          organisationForm: candidate.bolagsverketOrganisationForm,
          municipality: candidate.municipality,
          county: candidate.county,
          correspondenceStreet: candidate.address,
          correspondencePostalCode: candidate.postalCode,
          correspondencePostalCity: candidate.city,
          registeredAt: candidate.registrationDate,
          sourceReferenceId: candidate.sourceReferenceId,
        },
      });

      if (candidate.verificationSourceReferenceId) {
        const evidence: Prisma.BrfFieldEvidenceCreateManyInput[] = [
          {
            brfId: brf.id,
            fieldName: BrfFieldName.NAME,
            valueText: brf.name,
            dataQuality: DataQuality.VERIFIED,
            sourceReferenceId: candidate.verificationSourceReferenceId,
          },
        ];
        if (brf.organisationForm) {
          evidence.push({
            brfId: brf.id,
            fieldName: BrfFieldName.ORGANISATION_FORM,
            valueText: brf.organisationForm,
            dataQuality: DataQuality.VERIFIED,
            sourceReferenceId: candidate.verificationSourceReferenceId,
          });
        }
        await tx.brfFieldEvidence.createMany({ data: evidence });
      }

      await tx.brfCandidate.update({
        where: { id },
        data: {
          candidateStatus: BrfCandidateStatus.IMPORTED,
          linkedBrfId: brf.id,
          reviewedAt: fresh.reviewedAt ?? new Date(),
          reviewedById: fresh.reviewedById ?? reviewerUserId,
        },
      });

      return 'CREATED' as const;
    });

    const response = await this.findOne(id);
    return { ...response, promotionOutcome: outcome };
  }

  /**
   * BRF-024B DEL 6/7: batchgodkännande - EXAKT samma `approve()` per
   * kandidat (ingen parallell godkännande-implementation), men med en
   * server-sidig eligibility-kontroll FÖRE varje anrop (frontend-urvalet
   * litas ALDRIG på råtts). En kandidat är godkännbar i batch-sammanhang
   * ENDAST om den fortfarande är PENDING - att låta ett batchklick tyst
   * "godkänna om" en redan REJECTED/DUPLICATE/IMPORTED/NOT_BRF/
   * IDENTITY_CONFLICT-kandidat vore en överraskande sidoeffekt av ett
   * brett urval (den ENSKILDA `approve()`-knappen förblir OFÖRÄNDRAD och
   * kan fortsatt medvetet godkänna en PENDING-kandidat med t.ex. ett
   * LOOKUP_ERROR-utfall - se testsviten). Varje kandidat behandlas
   * OBEROENDE - ett fel på en post påverkar aldrig utfallet för någon
   * annan (DEL 7).
   */
  async batchApprove(
    candidateIds: string[],
    reviewerUserId?: string,
  ): Promise<BatchApproveItemResult[]> {
    const results: BatchApproveItemResult[] = [];
    for (const candidateId of candidateIds) {
      try {
        const fresh = await this.prisma.brfCandidate.findUnique({
          where: { id: candidateId },
          select: { id: true, candidateStatus: true },
        });
        if (!fresh) {
          results.push({
            candidateId,
            outcome: 'FAILED',
            reason: 'Kandidaten hittades inte.',
          });
          continue;
        }
        if (fresh.candidateStatus !== BrfCandidateStatus.PENDING) {
          results.push({
            candidateId,
            outcome: 'SKIPPED',
            reason: `Kandidaten är redan i status ${fresh.candidateStatus} - kan inte batch-godkännas (endast PENDING är godkännbart i batch).`,
          });
          continue;
        }
        const candidate = await this.approve(candidateId, reviewerUserId);
        results.push({ candidateId, outcome: 'APPROVED', candidate });
      } catch (err) {
        results.push({
          candidateId,
          outcome: 'FAILED',
          reason: err instanceof Error ? err.message : 'Okänt fel.',
        });
      }
    }
    return results;
  }

  /**
   * BRF-024B DEL 10/13: en kontrollerad batch-WRAPPER runt den befintliga,
   * OFÖRÄNDRADE `promote()` (BRF-021A) - ingen parallell
   * promotionsimplementation. Varje kandidat körs som EN separat, säker
   * promotion (promote() har redan sin egen `$transaction` per kandidat) -
   * denna loop skapar ALDRIG en gemensam transaktion över hela batchen
   * (DEL 13: "ett fel på kandidat 5 får inte rulla tillbaka lyckade
   * kandidat 1-4"). `promote()`s egna preconditions (APPROVED,
   * VERIFIED_BRF, inget namnkonflikt, giltigt org.nr) omvalideras
   * automatiskt av promote() själv - denna wrapper lägger INGEN egen,
   * duplicerad kontroll ovanpå, bara felkategorisering.
   */
  async batchPromote(
    candidateIds: string[],
    reviewerUserId?: string,
  ): Promise<BatchPromoteItemResult[]> {
    const results: BatchPromoteItemResult[] = [];
    for (const candidateId of candidateIds) {
      try {
        const promoted = await this.promote(candidateId, reviewerUserId);
        results.push({
          candidateId,
          outcome: promoted.promotionOutcome,
          brfId: promoted.linkedBrfId ?? undefined,
          candidate: promoted,
        });
      } catch (err) {
        if (err instanceof UnprocessableEntityException) {
          results.push({
            candidateId,
            outcome: 'SKIPPED',
            reason: err.message,
          });
        } else if (err instanceof NotFoundException) {
          results.push({
            candidateId,
            outcome: 'FAILED',
            reason: err.message,
          });
        } else {
          results.push({
            candidateId,
            outcome: 'FAILED',
            reason: err instanceof Error ? err.message : 'Okänt fel.',
          });
        }
      }
    }
    return results;
  }

  // -------------------------------------------------------------------------
  // BRF-054: serverstyrd bulk-eligibility ("Markera säkra kandidater"/
  // "Godkänn alla säkra i kommun") + ett fire-and-forget bulk-godkännande
  // med jobbstatus/progress enligt SAMMA mönster som BRF-053
  // (DocumentImportBatchRun): riktiga steg, riktiga item-räknare, DB-lagrad
  // status, orphan recovery (onModuleInit ovan). Återanvänder approve()/
  // promote() OFÖRÄNDRADE - ingen parallell godkännande-/promotionslogik.
  // -------------------------------------------------------------------------

  private static readonly BULK_APPROVAL_TOTAL_STEPS = 3;

  /**
   * EN batch-fråga för hela det filtrerade urvalet (municipality m.fl. -
   * SAMMA filter som list()) - beräknar eligibility ren-funktionellt per
   * rad (bulk-approval-eligibility.ts). Detta är ENDAST en förhandsvisning
   * (DEL 7/DEL 15) - `startBulkApproval()` revaliderar varje kandidat på
   * nytt direkt före dess faktiska approve()+promote().
   */
  async computeBulkEligibility(query: {
    status?: BrfCandidateStatus;
    municipality?: string;
    identityConfidence?: IdentityConfidence;
    source?: BrfPopulationSource;
    verificationOutcome?: BrfCandidateVerificationOutcome;
    nameConflict?: boolean;
    search?: string;
  }): Promise<BulkEligibilitySummary> {
    const where = this.buildCandidateWhere(query);
    const rows = await this.prisma.brfCandidate.findMany({
      where,
      select: {
        id: true,
        organisationNumber: true,
        verificationOutcome: true,
        nameConflict: true,
        identityConfidence: true,
        candidateStatus: true,
        scbObservedAt: true,
        svenskBrfObservedAt: true,
        geographicVerificationStatus: true,
      },
    });

    const existingBrfOrgNumbers = await this.lookupExistingBrfOrgNumbers(
      rows.map((r) => r.organisationNumber),
    );

    let pendingCount = 0;
    const eligibleCandidateIds: string[] = [];
    const blockReasonCounts: Partial<Record<BulkApprovalBlockReason, number>> =
      {};
    // BRF-056 DEL 3/6: `svenskBrfOnly` betyder sedan BRF-056 alltid
    // "SvenskBRF-only OCH explicit geografiskt verifierad
    // (CONFIRMED_TARGET_MUNICIPALITY)" - det är numera den ENDA vägen en
    // sådan kandidat kan bli eligible=true via, se
    // computeBulkApprovalEligibility(). Fältnamnet behålls oförändrat
    // (smal utökning, inget nytt API-kontrakt) men UI:t ska visa det som
    // "SvenskBRF + verifierad geografi", inte bara "SvenskBRF".
    const eligibleSourceBreakdown = {
      scbOnly: 0,
      scbAndSvenskBrf: 0,
      svenskBrfOnly: 0,
    };

    for (const row of rows) {
      const isPending = row.candidateStatus === BrfCandidateStatus.PENDING;
      if (isPending) pendingCount += 1;

      const result = computeBulkApprovalEligibility(row, existingBrfOrgNumbers);
      if (result.eligible) {
        eligibleCandidateIds.push(row.id);
        if (row.scbObservedAt && row.svenskBrfObservedAt) {
          eligibleSourceBreakdown.scbAndSvenskBrf += 1;
        } else if (row.scbObservedAt) {
          eligibleSourceBreakdown.scbOnly += 1;
        } else {
          eligibleSourceBreakdown.svenskBrfOnly += 1;
        }
      } else if (isPending) {
        // Blockeringsskäl räknas ENDAST för fortfarande PENDING kandidater -
        // en redan REJECTED/IMPORTED-rad "blockeras" trivialt (NOT_PENDING)
        // men det är inte en avvikelse en människa behöver agera på.
        blockReasonCounts[result.blockReason] =
          (blockReasonCounts[result.blockReason] ?? 0) + 1;
      }
    }

    return {
      totalMatching: rows.length,
      pendingCount,
      eligibleCount: eligibleCandidateIds.length,
      eligibleCandidateIds,
      requiresManualReviewCount: pendingCount - eligibleCandidateIds.length,
      blockReasonCounts,
      eligibleSourceBreakdown,
    };
  }

  private async lookupExistingBrfOrgNumbers(
    rawOrgNumbers: (string | null)[],
  ): Promise<Set<string>> {
    const normalized = rawOrgNumbers
      .map((n) => (n ? normalizeOrgNumberDigits(n) : null))
      .filter((n): n is string => !!n && n.length === 10);
    if (normalized.length === 0) return new Set();
    const rows = await this.prisma.brf.findMany({
      where: { organisationNumber: { in: normalized } },
      select: { organisationNumber: true },
    });
    return new Set(
      rows
        .map((r) => r.organisationNumber)
        .filter((n): n is string => n !== null),
    );
  }

  async startBulkApproval(candidateIds: string[]): Promise<{ runId: string }> {
    if (!candidateIds || candidateIds.length === 0) {
      throw new BadRequestException('Minst en kandidat måste väljas.');
    }
    const unique = Array.from(new Set(candidateIds));

    // DEL 9/CLAUDE.md (BRF-053-regeln): EN bulk-godkännande-körning globalt
    // åt gången - samma enkla concurrency-mönster som DocumentImportBatchRun/
    // BulkDiscoveryRun/BrfPopulationDiscoveryRun.
    const active = await this.prisma.brfBulkApprovalRun.findFirst({
      where: { status: { in: ['PENDING', 'RUNNING'] } },
      select: { id: true },
    });
    if (active) {
      throw new ConflictException(
        'Ett bulk-godkännande pågår redan - vänta tills det är klart innan ett nytt startas.',
      );
    }

    const run = await this.prisma.brfBulkApprovalRun.create({
      data: {
        candidateIds: unique,
        totalItems: unique.length,
        totalSteps: BrfCandidateService.BULK_APPROVAL_TOTAL_STEPS,
      },
    });

    void this.runBulkApprovalInBackground(run.id, unique);

    return { runId: run.id };
  }

  private async appendBulkApprovalHistory(
    runId: string,
    entry: { step: number; label: string; detail: string },
  ): Promise<void> {
    const current = await this.prisma.brfBulkApprovalRun.findUnique({
      where: { id: runId },
      select: { stepHistory: true },
    });
    const history = parseBulkApprovalStepHistory(current?.stepHistory);
    history.push({
      step: entry.step,
      label: entry.label,
      detail: entry.detail,
      status: 'DONE',
      completedAt: new Date().toISOString(),
    });
    await this.prisma.brfBulkApprovalRun.update({
      where: { id: runId },
      data: { stepHistory: history as unknown as Prisma.InputJsonValue },
    });
  }

  private async updateBulkApprovalStep(
    runId: string,
    step: number,
    stepName: string,
    completedEntry?: { label: string; detail: string },
  ): Promise<void> {
    if (completedEntry) {
      await this.appendBulkApprovalHistory(runId, {
        step: step - 1,
        label: completedEntry.label,
        detail: completedEntry.detail,
      });
    }
    await this.prisma.brfBulkApprovalRun.update({
      where: { id: runId },
      data: { currentStep: step, stepName },
    });
  }

  private async runBulkApprovalInBackground(
    runId: string,
    candidateIds: string[],
  ): Promise<void> {
    try {
      await this.prisma.brfBulkApprovalRun.update({
        where: { id: runId },
        data: { status: 'RUNNING' },
      });
      await this.updateBulkApprovalStep(runId, 1, 'Validerar kandidater');
      await this.updateBulkApprovalStep(
        runId,
        2,
        'Godkänner och skapar BRF:er',
        {
          label: 'Validering',
          detail: `${candidateIds.length} kandidat(er) valda för bulk-godkännande.`,
        },
      );

      const results: BulkApprovalItemOutcome[] = [];

      for (const candidateId of candidateIds) {
        const fresh = await this.prisma.brfCandidate.findUnique({
          where: { id: candidateId },
          select: {
            id: true,
            name: true,
            organisationNumber: true,
            verificationOutcome: true,
            nameConflict: true,
            identityConfidence: true,
            candidateStatus: true,
            scbObservedAt: true,
            svenskBrfObservedAt: true,
            geographicVerificationStatus: true,
          },
        });
        const label = fresh
          ? `${fresh.name}${fresh.organisationNumber ? ` — ${fresh.organisationNumber}` : ''}`
          : candidateId;
        await this.prisma.brfBulkApprovalRun.update({
          where: { id: runId },
          data: { currentItemLabel: label },
        });

        let outcome: BulkApprovalItemOutcome;
        if (!fresh) {
          outcome = {
            candidateId,
            label,
            outcome: 'FAILED',
            reason: 'Kandidaten hittades inte.',
          };
        } else {
          // DEL 7: omvaliderar DIREKT före den faktiska promotionen - litar
          // ALDRIG på förhandsgranskningens (computeBulkEligibility) tidigare
          // snapshot. En kandidat kan ha ändrats mellan preview och körning
          // (t.ex. godkänd/avvisad via ett annat flöde, eller en Brf med
          // samma org.nr hunnit skapas under tiden).
          const existingBrfOrgNumbers = await this.lookupExistingBrfOrgNumbers([
            fresh.organisationNumber,
          ]);
          const eligibility = computeBulkApprovalEligibility(
            fresh,
            existingBrfOrgNumbers,
          );
          if (!eligibility.eligible) {
            outcome = {
              candidateId,
              label,
              outcome: 'BLOCKED',
              reason: BULK_BLOCK_REASON_LABELS[eligibility.blockReason],
            };
          } else {
            try {
              await this.approve(candidateId);
              const promoted = await this.promote(candidateId);
              outcome = {
                candidateId,
                label,
                outcome:
                  promoted.promotionOutcome === 'CREATED'
                    ? 'APPROVED'
                    : 'ALREADY_EXISTS_LINKED',
                brfId: promoted.linkedBrfId ?? undefined,
              };
            } catch (err) {
              outcome = {
                candidateId,
                label,
                outcome: 'FAILED',
                reason: err instanceof Error ? err.message : 'Okänt fel.',
              };
            }
          }
        }

        results.push(outcome);
        const isFailure =
          outcome.outcome === 'BLOCKED' || outcome.outcome === 'FAILED';
        const itemUpdate: Prisma.BrfBulkApprovalRunUpdateInput = {
          processedItems: { increment: 1 },
          results: results as unknown as Prisma.InputJsonValue,
        };
        if (isFailure) {
          itemUpdate.failedItems = { increment: 1 };
        }
        await this.prisma.brfBulkApprovalRun.update({
          where: { id: runId },
          data: itemUpdate,
        });
      }

      const approvedCount = results.filter(
        (r) =>
          r.outcome === 'APPROVED' || r.outcome === 'ALREADY_EXISTS_LINKED',
      ).length;
      await this.updateBulkApprovalStep(runId, 3, 'Slutför', {
        label: 'Godkännande och skapande av BRF:er',
        detail: `${approvedCount}/${results.length} godkända, ${results.length - approvedCount} kräver fortsatt manuell granskning eller misslyckades.`,
      });
      await this.appendBulkApprovalHistory(runId, {
        step: 3,
        label: 'Slutför',
        detail: 'Körningen är klar.',
      });
      await this.prisma.brfBulkApprovalRun.update({
        where: { id: runId },
        data: {
          status: 'COMPLETED',
          completedAt: new Date(),
          currentStep: BrfCandidateService.BULK_APPROVAL_TOTAL_STEPS,
          stepName: 'Slutför',
          currentItemLabel: null,
        },
      });
    } catch (err) {
      this.logger.error(
        `BrfBulkApprovalRun ${runId} misslyckades: ${(err as Error).message}`,
      );
      await this.prisma.brfBulkApprovalRun.update({
        where: { id: runId },
        data: {
          status: 'FAILED',
          completedAt: new Date(),
          errorMessage: (err as Error).message,
        },
      });
    }
  }

  private buildBulkApprovalRunResponse(run: {
    id: string;
    status: string;
    candidateIds: unknown;
    currentStep: number | null;
    totalSteps: number | null;
    stepName: string | null;
    stepHistory: Prisma.JsonValue;
    totalItems: number;
    processedItems: number;
    failedItems: number;
    currentItemLabel: string | null;
    results: Prisma.JsonValue;
    startedAt: Date;
    completedAt: Date | null;
    errorMessage: string | null;
  }): BulkApprovalRunResponse {
    return {
      id: run.id,
      status: run.status as BulkApprovalRunResponse['status'],
      currentStep: run.currentStep,
      totalSteps: run.totalSteps,
      stepName: run.stepName,
      stepHistory: parseBulkApprovalStepHistory(run.stepHistory),
      totalItems: run.totalItems,
      processedItems: run.processedItems,
      failedItems: run.failedItems,
      currentItemLabel: run.currentItemLabel,
      results: Array.isArray(run.results)
        ? (run.results as unknown as BulkApprovalItemOutcome[])
        : [],
      startedAt: run.startedAt,
      completedAt: run.completedAt,
      errorMessage: run.errorMessage,
    };
  }

  async getBulkApprovalRun(id: string): Promise<BulkApprovalRunResponse> {
    const run = await this.prisma.brfBulkApprovalRun.findUnique({
      where: { id },
    });
    if (!run) {
      throw new NotFoundException(`Körning med id ${id} hittades inte.`);
    }
    return this.buildBulkApprovalRunResponse(run);
  }

  async getLatestBulkApprovalRun(): Promise<BulkApprovalRunResponse | null> {
    const run = await this.prisma.brfBulkApprovalRun.findFirst({
      orderBy: { startedAt: 'desc' },
    });
    if (!run) return null;
    return this.buildBulkApprovalRunResponse(run);
  }

  /**
   * BRF-075 DEL 11-13: den ENDA kanoniska källan för "hur många unika BRF
   * har verkligen upptäckts som kandidater, utan dubbelräkning". `linked_
   * brf_id` sätts vid promotion men `BrfCandidate`-raden raderas ALDRIG
   * (§20/BRF-074) - en naiv `Brf.count() + BrfCandidate.count()` kan därför
   * dubbelräkna en förening som redan finns som en riktig `Brf` men vars
   * kandidatrad av någon anledning aldrig fick `linkedBrfId` satt (t.ex.
   * skapad via en annan väg än `promote()`). Denna metod löser det EXAKT en
   * gång, mot LIVE `organisationNumber` (normaliserat via den redan
   * existerande `normalizeOrgNumberDigits()` - §12, ingen ny normalisering
   * uppfunnen), och exponerar identitetslösa kandidater (saknar org.nr)
   * SEPARAT istället för att gissa en fuzzy-matchning för dem (DEL 12: "Om
   * org.nr saknas: använd inte aggressiv fuzzy matching bara för
   * statistik"). `Brf.organisationNumber` lagras INKONSEKVENT (både rena
   * siffror och "XXXXXX-XXXX" observerat live i produktionsdata) - båda
   * sidor normaliseras därför alltid innan jämförelse, aldrig antaget
   * redan-normaliserat på någondera sidan.
   */
  /**
   * BRF-076 DEL 1: EN delad hjälpmetod, återanvänd av BÅDE
   * `getCandidateMetrics()` (BRF-075) och `getUnresolvedCandidateIds()`
   * (BRF-076) - garanterar att "vilka org.nr redan finns som en LIVE Brf"
   * aldrig kan komma i otakt mellan en räknare och en lista (samma princip
   * som BRF-072A:s permanenta regel om delad urvalslogik). BRF-081: INTE
   * längre `private` - `PromotionReviewService`/CLI-rapporten återanvänder
   * den direkt istället för att kopiera samma fråga en tredje gång.
   */
  async getLiveBrfOrgNumbers(): Promise<Set<string>> {
    const brfs = await this.prisma.brf.findMany({
      where: { organisationNumber: { not: null } },
      select: { organisationNumber: true },
    });
    return new Set(
      brfs
        .map((b) => normalizeOrgNumberDigits(b.organisationNumber as string))
        .filter((org) => org.length === 10),
    );
  }

  /**
   * BRF-076 DEL 1-2: returnerar ID:n för EXAKT samma mängd som
   * `getCandidateMetrics().unresolvedUniqueCandidates` räknar - samma
   * normaliserade org.nr-matchning mot LIVE `Brf`, samma `linkedBrfId`-
   * kontroll. Eftersom `BrfCandidate.organisationNumber` har en DB-nivå
   * unik-constraint (bekräftat i BRF-075) mappar varje org.nr till EXAKT EN
   * rad - ingen ytterligare dedup-logik för flera rader per org.nr behövs
   * här (till skillnad från `getCandidateMetrics()`s försvarsmässigt
   * generella `Map`-hantering, som skrevs för att tåla den hypotesen ändå).
   */
  async getUnresolvedCandidateIds(): Promise<string[]> {
    const [candidates, liveBrfOrgNumbers] = await Promise.all([
      this.prisma.brfCandidate.findMany({
        where: { linkedBrfId: null, organisationNumber: { not: null } },
        select: { id: true, organisationNumber: true },
      }),
      this.getLiveBrfOrgNumbers(),
    ]);
    return candidates
      .filter((c) => {
        const org = normalizeOrgNumberDigits(c.organisationNumber as string);
        return org.length === 10 && !liveBrfOrgNumbers.has(org);
      })
      .map((c) => c.id);
  }

  /**
   * BRF-077 DEL 6-11: read-only inventering + klassificering av lagrad
   * geografisk evidens för EN målkommun - anropas av den engångskörda
   * audit-/apply-pilotscripten. Återanvänder `classifyEvidenceTier()`
   * (BRF-076) för att avgränsa EXAKT samma population som
   * "Tier B, reason=GEOGRAPHY" - ingen egen, parallell urvalslogik.
   */
  async getStoredGeographicVerificationTargets(
    municipalityCode: string,
  ): Promise<
    Array<{
      id: string;
      organisationNumber: string | null;
      name: string;
      municipality: string | null;
      bolagsverketPostalCity: string | null;
      city: string | null;
      geographicVerificationStatus: GeographicVerificationStatus | null;
    }>
  > {
    const municipality = await this.prisma.municipality.findUnique({
      where: { code: municipalityCode },
      select: { code: true, name: true },
    });
    if (!municipality) return [];

    const unresolvedIds = await this.getUnresolvedCandidateIds();
    const candidates = await this.prisma.brfCandidate.findMany({
      where: {
        id: { in: unresolvedIds },
        municipality: municipality.name,
        candidateStatus: BrfCandidateStatus.PENDING,
      },
      select: {
        id: true,
        organisationNumber: true,
        name: true,
        municipality: true,
        municipalityCode: true,
        bolagsverketPostalCity: true,
        city: true,
        candidateStatus: true,
        identityConfidence: true,
        verificationOutcome: true,
        nameConflict: true,
        scbObservedAt: true,
        svenskBrfObservedAt: true,
        geographicVerificationStatus: true,
        linkedBrfId: true,
      },
    });

    const liveBrfOrgNumbers = await this.getLiveBrfOrgNumbers();
    return candidates
      .filter((c) => {
        const tier = classifyEvidenceTier(
          {
            candidateStatus: c.candidateStatus,
            organisationNumber: c.organisationNumber,
            verificationOutcome: c.verificationOutcome,
            nameConflict: c.nameConflict,
            identityConfidence: c.identityConfidence,
            scbObservedAt: c.scbObservedAt,
            svenskBrfObservedAt: c.svenskBrfObservedAt,
            geographicVerificationStatus: c.geographicVerificationStatus,
            name: c.name,
          },
          liveBrfOrgNumbers,
        );
        return tier.tier === 'B' && tier.missingEvidence?.includes('GEOGRAPHY');
      })
      .map((c) => ({
        id: c.id,
        organisationNumber: c.organisationNumber,
        name: c.name,
        municipality: c.municipality,
        bolagsverketPostalCity: c.bolagsverketPostalCity,
        city: c.city,
        geographicVerificationStatus: c.geographicVerificationStatus,
      }));
  }

  /**
   * BRF-077 DEL 12/15: den ENDA skrivvägen för `geographicVerificationStatus`
   * i systemet. Skriver ALDRIG över en redan satt CONFIRMED_TARGET_
   * MUNICIPALITY/CONFIRMED_OTHER_MUNICIPALITY/SOURCE_DATA_ERROR - villkoret
   * (`geographicVerificationStatus: {in: [null, INSUFFICIENT_EVIDENCE]}`)
   * kontrolleras ATOMISKT i själva `updateMany()`-anropet (samma
   * "omvärdera villkoret i skrivtransaktionen" - princip som redan
   * etablerad för apply-endpoints, se CLAUDE.md/BRF-069). `updateMany()`s
   * returnerade `count` avslöjar om raden redan hunnit ändras av något
   * annat sedan den lästes (utan att behöva en högre isoleringsnivå).
   * Rör ALDRIG `candidateStatus`/`linkedBrfId`/någon annan identitets-
   * eller promotion-relaterad kolumn.
   */
  async applyStoredGeographicVerification(
    results: Array<{
      candidateId: string;
      outcome: StoredGeographicVerificationOutcome;
      note: string;
    }>,
  ): Promise<{ applied: number; skippedAlreadyVerified: number }> {
    const outcomeToStatus: Record<
      StoredGeographicVerificationOutcome,
      GeographicVerificationStatus
    > = {
      VERIFIED_TARGET_MUNICIPALITY:
        GeographicVerificationStatus.CONFIRMED_TARGET_MUNICIPALITY,
      OTHER_MUNICIPALITY:
        GeographicVerificationStatus.CONFIRMED_OTHER_MUNICIPALITY,
      CONFLICT: GeographicVerificationStatus.SOURCE_DATA_ERROR,
      INSUFFICIENT_STORED_EVIDENCE:
        GeographicVerificationStatus.INSUFFICIENT_EVIDENCE,
    };

    let applied = 0;
    let skippedAlreadyVerified = 0;
    for (const result of results) {
      const updateResult = await this.prisma.brfCandidate.updateMany({
        where: {
          id: result.candidateId,
          OR: [
            { geographicVerificationStatus: null },
            {
              geographicVerificationStatus:
                GeographicVerificationStatus.INSUFFICIENT_EVIDENCE,
            },
          ],
        },
        data: {
          geographicVerificationStatus: outcomeToStatus[result.outcome],
          geographicVerifiedAt: new Date(),
          geographicVerificationNote: result.note,
        },
      });
      if (updateResult.count > 0) applied += 1;
      else skippedAlreadyVerified += 1;
    }
    return { applied, skippedAlreadyVerified };
  }

  /**
   * BRF-078 DEL 21-22: skriver ENDAST befintliga fält - `sourceStatus`
   * (Bolagsverkets EGEN, råa avregistreringstext, redan avsett för exakt
   * detta - se schemakommentaren, tomt/oanvänt för hela denna population
   * innan BRF-078), `verifiedAt` (redan den etablerade "senast Bolagsverket-
   * kontrollerad"-tidsstämpeln, BRF-019E), samt `verificationOutcome`/
   * `bolagsverketRawOrganisationNumber` ENDAST vid en genuint NY identitets-
   * relaterad upptäckt (IDENTITY_CONFLICT/NOT_FOUND). INGEN ny
   * databaskolumn/migration behövdes - motiverat val, se ARCHITECTURE.md.
   * Normaliserad ACTIVE/INACTIVE/UNCERTAIN-klassificering persisteras
   * MEDVETET INTE separat - den härleds alltid på nytt från `sourceStatus`
   * (samma "spara rått, härled klassificering i kod"-princip som
   * `organisation-mapper.ts`s egen `deriveStatus()` redan etablerar).
   * Rör ALDRIG `candidateStatus`/`linkedBrfId`/identitet/namn.
   */
  async applyActivityVerification(
    results: Array<{
      candidateId: string;
      classification: ActivityClassification;
    }>,
  ): Promise<{ applied: number; skipped: number }> {
    let applied = 0;
    let skipped = 0;
    for (const { candidateId, classification } of results) {
      let data: Prisma.BrfCandidateUpdateInput | null = null;
      switch (classification.status) {
        case 'ACTIVE':
          data = { sourceStatus: null, verifiedAt: new Date() };
          break;
        case 'INACTIVE':
          data = {
            sourceStatus: classification.rawStatus,
            verifiedAt: new Date(),
          };
          break;
        case 'IDENTITY_CONFLICT':
          data = {
            verificationOutcome:
              BrfCandidateVerificationOutcome.IDENTITY_CONFLICT,
            verifiedAt: new Date(),
          };
          break;
        case 'UNCERTAIN':
          if (classification.reason === 'STATUS_MISSING') {
            data = {
              verificationOutcome: BrfCandidateVerificationOutcome.NOT_FOUND,
              verifiedAt: new Date(),
            };
          }
          // STATUS_UNCLEAR: medvetet ingen skrivning - för lågt förtroende
          // för att registrera som ett nytt fynd (DEL 21: append-only
          // gäller inte transienta/oklara svar).
          break;
        case 'FETCH_ERROR':
          // Medvetet ingen skrivning - ett tekniskt/transient fel bär
          // ingen ny information om kandidaten själv.
          break;
      }
      if (!data) {
        skipped += 1;
        continue;
      }
      await this.prisma.brfCandidate.update({
        where: { id: candidateId },
        data,
      });
      applied += 1;
    }
    return { applied, skipped };
  }

  async getCandidateMetrics(): Promise<CandidateMetrics> {
    const [candidates, liveBrfOrgNumbers] = await Promise.all([
      this.prisma.brfCandidate.findMany({
        select: { organisationNumber: true, linkedBrfId: true },
      }),
      this.getLiveBrfOrgNumbers(),
    ]);

    const totalCandidateRows = candidates.length;
    const withoutSafeIdentity = candidates.filter(
      (c) => !c.organisationNumber,
    ).length;

    const byOrgNumber = new Map<string, { linked: boolean }>();
    for (const c of candidates) {
      if (!c.organisationNumber) continue;
      const org = normalizeOrgNumberDigits(c.organisationNumber);
      if (org.length !== 10) continue;
      const existing = byOrgNumber.get(org);
      const linked = Boolean(c.linkedBrfId) || existing?.linked === true;
      byOrgNumber.set(org, { linked });
    }

    const uniqueCandidates = byOrgNumber.size;
    let promotedOrAlreadyRegistered = 0;
    for (const [org, info] of byOrgNumber) {
      if (info.linked || liveBrfOrgNumbers.has(org)) {
        promotedOrAlreadyRegistered += 1;
      }
    }
    const unresolvedUniqueCandidates =
      uniqueCandidates - promotedOrAlreadyRegistered;

    return {
      totalCandidateRows,
      uniqueCandidates,
      promotedOrAlreadyRegistered,
      unresolvedUniqueCandidates,
      candidatesWithoutSafeIdentity: withoutSafeIdentity,
    };
  }
}

export interface CandidateMetrics {
  /** Rå radräkning i BrfCandidate - inkluderar redan promoverade/länkade rader (raderas aldrig, §20). */
  totalCandidateRows: number;
  /** Distinkta, normaliserade organisationsnummer bland kandidater som HAR ett org.nr. */
  uniqueCandidates: number;
  /** Av `uniqueCandidates`: matchar redan en LIVE Brf (via linkedBrfId ELLER normaliserat org.nr) - aldrig dubbelräknad mot registeredBrf. */
  promotedOrAlreadyRegistered: number;
  /** Av `uniqueCandidates`: matchar INGEN live Brf ännu - detta är det korrekta "genuint nya, ej lösta"-måttet. */
  unresolvedUniqueCandidates: number;
  /** Kandidatrader helt UTAN organisationsnummer - kan inte dedupliceras säkert, rapporteras separat, aldrig fuzzy-matchade. */
  candidatesWithoutSafeIdentity: number;
}

const BULK_BLOCK_REASON_LABELS: Record<BulkApprovalBlockReason, string> = {
  NOT_PENDING: 'Kandidaten är inte längre väntande på granskning.',
  INVALID_ORGANISATION_NUMBER:
    'Kandidaten saknar ett giltigt organisationsnummer.',
  NEGATIVE_BOLAGSVERKET_VERIFICATION:
    'Bolagsverket har inte bekräftat kandidaten som en bostadsrättsförening.',
  NOT_VERIFIED_AS_BRF: 'Kandidaten är inte verifierad mot Bolagsverket.',
  IDENTITY_CONFLICT: 'Kandidaten har en olöst identitetskonflikt.',
  LOW_IDENTITY_CONFIDENCE:
    'Kandidatens identitetskonfidens är för låg för bulk-godkännande.',
  SVENSKBRF_ONLY_INSUFFICIENT:
    'Geografisk koppling till vald kommun ej verifierad - kräver manuell granskning.',
  SVENSKBRF_ONLY_OTHER_MUNICIPALITY:
    'Verifierad till annan kommun - kräver manuell granskning.',
  SVENSKBRF_ONLY_SOURCE_DATA_ERROR: 'Källdatafel - kräver manuell granskning.',
  EXISTING_BRF: 'En BRF med samma organisationsnummer finns redan registrerad.',
};

interface BulkApprovalStepHistoryEntry {
  step: number;
  label: string;
  detail: string | null;
  status: 'DONE' | 'ACTIVE';
  completedAt: string | null;
}

function parseBulkApprovalStepHistory(
  value: Prisma.JsonValue | null | undefined,
): BulkApprovalStepHistoryEntry[] {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => entry as unknown as BulkApprovalStepHistoryEntry);
}

export interface BulkEligibilitySummary {
  totalMatching: number;
  pendingCount: number;
  eligibleCount: number;
  eligibleCandidateIds: string[];
  requiresManualReviewCount: number;
  blockReasonCounts: Partial<Record<BulkApprovalBlockReason, number>>;
  eligibleSourceBreakdown: {
    scbOnly: number;
    scbAndSvenskBrf: number;
    svenskBrfOnly: number;
  };
}

export interface BulkApprovalItemOutcome {
  candidateId: string;
  label: string;
  outcome: 'APPROVED' | 'ALREADY_EXISTS_LINKED' | 'BLOCKED' | 'FAILED';
  brfId?: string;
  reason?: string;
}

export interface BulkApprovalRunResponse {
  id: string;
  status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED';
  currentStep: number | null;
  totalSteps: number | null;
  stepName: string | null;
  stepHistory: BulkApprovalStepHistoryEntry[];
  totalItems: number;
  processedItems: number;
  failedItems: number;
  currentItemLabel: string | null;
  results: BulkApprovalItemOutcome[];
  startedAt: Date;
  completedAt: Date | null;
  errorMessage: string | null;
}

export interface BatchApproveItemResult {
  candidateId: string;
  outcome: 'APPROVED' | 'SKIPPED' | 'FAILED';
  reason?: string;
  candidate?: BrfCandidateResponse;
}

export interface BatchPromoteItemResult {
  candidateId: string;
  outcome: 'CREATED' | 'ALREADY_EXISTS_LINKED' | 'SKIPPED' | 'FAILED';
  reason?: string;
  brfId?: string;
  candidate?: BrfCandidateResponse & {
    promotionOutcome: 'CREATED' | 'ALREADY_EXISTS_LINKED';
  };
}
