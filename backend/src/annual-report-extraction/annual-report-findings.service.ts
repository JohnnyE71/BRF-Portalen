import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  BrfFieldName,
  DataQuality,
  ExtractedFinding,
  FindingType,
  Prisma,
  VerificationStatus,
} from '../../generated/prisma/client';
import { LoanDebtResult } from './loan-extractor';
import { ManagementCompanyProposedFields } from './management-company-extractor';
import {
  ReviewFindingAction,
  ReviewFindingDto,
} from './dto/review-finding.dto';
import { ApplyFindingDto } from './dto/apply-finding.dto';
import { getApplyTarget } from './apply/apply-target-registry';
import {
  MANAGING_AGENT_TARGET_FIELD,
  ManagingAgentApplyState,
  ManagingAgentFindingLike,
  effectiveManagementFields,
  evaluateManagingAgentApplyState,
} from './apply/managing-agent-apply';

/**
 * BRF-036 DEL 1/5-13: read-only sammanställning av strukturerade
 * årsredovisningsfynd (PROPERTY_FACTS/KEY_METRICS/LOAN_DEBT) för
 * BRF-detaljsidans granskningsvy. Mirrorar SAMMA svarsform som
 * TvBroadbandExtractionService.toFindingResponse (id/brf/findingType/
 * proposedFields/document/pageNumber/excerpt/createdAt), men är EN EGEN,
 * liten tjänst - dessa fyndtyper saknar TV/bredbands specifika begrepp
 * (identifiedSupplier/matchState/structuringDegree/godkänn-till-Agreement)
 * och ska INTE blandas in i den kontrollerade TV/bredband-kön. Denna
 * tjänst skriver ALDRIG något - endast läsning/gruppering av redan
 * persisterade ExtractedFinding-rader (skapade av
 * AnnualReportExtractionService).
 */

const STRUCTURED_FINDING_TYPES: FindingType[] = [
  FindingType.PROPERTY_FACTS_MENTION,
  FindingType.KEY_METRICS_MENTION,
  FindingType.LOAN_DEBT_MENTION,
  // BRF-041B DEL 1: MANAGEMENT_COMPANY_MENTION granskas nu via SAMMA
  // befintliga approve/reject/correct-infrastruktur som övriga
  // strukturerade fyndtyper (BRF-039) - ingen parallell granskningsmodell.
  FindingType.MANAGEMENT_COMPANY_MENTION,
];

/**
 * BRF-039 DEL 4/11: `correctedFields` får ENDAST innehålla nycklar som
 * redan är kända, faktiska fält för respektive fyndtyp - samma disciplin
 * som TV/bredbands `confirmedConflictFields` (aldrig en godtycklig,
 * av klienten uppfunnen nyckel). Speglar (dupliceras INTE via import,
 * eftersom en korrigering kan gälla EN enskild av flera möjliga
 * PropertyFactsResult-varianter - se property-facts-extractor.ts/
 * key-metrics-extractor.ts/loan-extractor.ts för de auktoritativa
 * interface-definitionerna) exakt de fältnamn dessa moduler faktiskt kan
 * producera.
 */
const ALLOWED_CORRECTION_KEYS: Record<FindingType, Set<string> | undefined> = {
  [FindingType.PROPERTY_FACTS_MENTION]: new Set([
    'propertyDesignation',
    'apartmentCountResidential',
    'apartmentCountRental',
    'apartmentCountTotal',
    'premisesCount',
    'residentialAreaSqm',
    'commercialAreaSqm',
    'totalAreaSqm',
    'additionalDesignation',
  ]),
  [FindingType.KEY_METRICS_MENTION]: new Set([
    'annualFeePerSqm',
    'debtPerSqm',
    'savingsPerSqm',
    'resultAfterFinancialItemsKr',
    'resultUnit',
    'soliditetPercent',
    'derived',
    'formula',
    'inputs',
  ]),
  [FindingType.LOAN_DEBT_MENTION]: new Set([
    'loans',
    'totalInterestBearingDebtKr',
    'shortTermPortionKr',
  ]),
  // Övriga FindingType-värden (TV/bredband m.fl.) granskas ALDRIG via
  // denna tjänst - se annual-report-findings.controller.ts/DEL 1:s
  // arkitekturbeslut (TvBroadbandExtractionService äger sina egna).
  // BRF-041B DEL 1: MANAGEMENT_COMPANY_MENTION är nu granskningsbar.
  // `providerNameRaw`/`sourcePattern` är ALDRIG korrigerbara (den förra är
  // den råa extraherade fakta, den senare ett internt
  // extraktionsdetalj) - endast den normaliserade formen och
  // typklassificeringen kan en människa korrigera.
  [FindingType.MANAGEMENT_COMPANY_MENTION]: new Set([
    'normalizedName',
    'managementType',
  ]),
  [FindingType.SUPPLIER_MENTION]: undefined,
  [FindingType.CONTRACT_TERM]: undefined,
  [FindingType.PRICE_MENTION]: undefined,
  [FindingType.OTHER]: undefined,
  [FindingType.BROADBAND_MENTION]: undefined,
  [FindingType.TV_MENTION]: undefined,
  [FindingType.COMBINED_TV_BROADBAND_MENTION]: undefined,
  [FindingType.SPEED_MENTION]: undefined,
  [FindingType.GROUP_AGREEMENT_MENTION]: undefined,
  [FindingType.INCLUDED_IN_FEE_MENTION]: undefined,
  [FindingType.COST_MENTION]: undefined,
  [FindingType.FIBER_MENTION]: undefined,
  [FindingType.NETWORK_OWNER_MENTION]: undefined,
  [FindingType.COMMUNICATIONS_OPERATOR_MENTION]: undefined,
  [FindingType.OPEN_NETWORK_MENTION]: undefined,
  [FindingType.CONTRACT_PERIOD_MENTION]: undefined,
  // BRF-114: styrelseobservationer har egen granskningsväg (board-review), ingen fältmappning här.
  [FindingType.BOARD_MEMBER_MENTION]: undefined,
  [FindingType.BOARD_EXCLUDED_PERSON_MENTION]: undefined,
};

const ACTION_TO_STATUS: Record<ReviewFindingAction, VerificationStatus> = {
  approve: VerificationStatus.VERIFIED,
  reject: VerificationStatus.REJECTED,
  correct: VerificationStatus.CORRECTED,
};

const findingInclude = {
  documentText: {
    select: {
      pageNumber: true,
      document: { select: { id: true, title: true, fiscalYear: true } },
    },
  },
  sourceReference: { select: { pageNumber: true, excerpt: true } },
  // BRF-040 DEL 11: FULLSTÄNDIG apply-historik för detta fynd (inte bara
  // den denormaliserade appliedAt/appliedTargetField, som bara speglar
  // SENASTE applyn) - behövs för att korrekt avgöra per-FÄLT om just DET
  // fältet redan applicerats, oberoende av vilket fält som applicerades
  // senast.
  applies: { select: { targetField: true, appliedAt: true } },
} satisfies Prisma.ExtractedFindingInclude;

type FindingWithRelations = Prisma.ExtractedFindingGetPayload<{
  include: typeof findingInclude;
}>;

/**
 * BRF-040 DEL 9/11: resultatet av ett apply-anrop. `status` skiljer en
 * FAKTISK, ny applicering (`APPLIED`) från ett idempotent andra-försök
 * (`ALREADY_APPLIED`, DEL 11) - ingen ny sidoeffekt/audit-rad skapas i det
 * senare fallet, men samma svarsform returneras så frontend inte behöver
 * hantera två olika format.
 */
export interface ApplyFindingResult {
  status: 'APPLIED' | 'ALREADY_APPLIED';
  findingId: string;
  targetField: string;
  targetModel: string;
  previousValue: string | null;
  newValue: string;
  appliedAt: Date;
}

/**
 * BRF-039 DEL 3/5: PENDING/APPROVED/REJECTED/CORRECTED är uppdragets EGNA
 * granskningstermer - mappas rakt av mot de redan befintliga
 * VerificationStatus-värdena (UNVERIFIED→PENDING, VERIFIED→APPROVED,
 * REJECTED→REJECTED oförändrat) plus det nya CORRECTED (BRF-039 DEL 2).
 * OUTDATED (BRF-015, styrelse-/kontaktspecifikt) förekommer aldrig på ett
 * årsredovisningsfynd men måste ändå finnas i typen (delat enum).
 */
export interface FindingReviewState {
  status: VerificationStatus;
  /** Satt ENDAST när status=CORRECTED - se ExtractedFinding.correctedFields. */
  correctedFields: Record<string, unknown> | null;
  /** Den SENASTE granskningskommentaren (denormaliserad - se ExtractedFinding.reviewComment). */
  comment: string | null;
  reviewedAt: Date | null;
}

/**
 * BRF-040 DEL 10: låter UI:t avgöra ENDAST utifrån redan beräknad
 * serverdata om en "Applicera"-knapp ska visas - frontend gissar aldrig
 * själv om ett fält är apply-eligible (se apply-target-registry.ts).
 */
export interface FindingApplyState {
  /** true endast om (findingType, fältnamn) finns i APPLY_TARGET_REGISTRY. */
  eligible: boolean;
  /** true om just DETTA fält redan applicerats för detta fynd (idempotent - se ExtractedFindingApply). */
  applied: boolean;
  appliedAt: Date | null;
}

export interface FieldObservation {
  value: unknown;
  document: { id: string; title: string; fiscalYear: number | null };
  pageNumber: number;
  excerpt: string;
  findingId: string;
  createdAt: Date;
  review: FindingReviewState;
  apply: FindingApplyState;
}

export interface FieldSummary {
  field: string;
  conflicting: boolean;
  /** Explicit (icke-DERIVED) observationer av detta fält. */
  observations: FieldObservation[];
  /**
   * BRF-035 DEL 6-8: DERIVED-observationer av SAMMA fältnamn (i praktiken
   * endast `savingsPerSqm`) - hålls ALLTID åtskilda från `observations`,
   * jämförs ALDRIG mot dem för konfliktflaggning. Explicit och beräknat är
   * två olika saker, inte två motstridiga källor till samma sanning.
   */
  derivedObservations: FieldObservation[];
  /**
   * BRF-038 DEL C/G: EN förenings 2:a, 3:e... fastighet (`propertyDesignation`
   * på ett fynd markerat `additionalDesignation: true`) - hålls ALLTID
   * åtskilt från `observations`, jämförs ALDRIG mot dem för
   * konfliktflaggning. Flera legitima fastigheter är INTE en motstridighet
   * om "vad är sanningen" (till skillnad från t.ex. HSB Betel-fallet) -
   * att blanda in dem i konfliktjämförelsen skulle felaktigt flagga en
   * helt normal flerfastighetsförening som "Motstridiga uppgifter".
   */
  additionalObservations: FieldObservation[];
}

export interface LoanFindingSummary {
  findingId: string;
  document: { id: string; title: string; fiscalYear: number | null };
  pageNumber: number;
  excerpt: string;
  createdAt: Date;
  loans: LoanDebtResult['loans'];
  totalInterestBearingDebtKr?: number;
  shortTermPortionKr?: number;
  /** Summa av de enskilda lånerader som faktiskt har ett känt belopp. */
  summedLoanLinesKr?: number;
  /** true endast om VARJE lånerad hade ett känt principalAmountKr - annars är summan inte jämförbar mot totalen. */
  allLoanLinesHaveAmount: boolean;
  review: FindingReviewState;
}

/**
 * BRF-041B DEL 1/2: förvaltarfynd är finding-per-rad (leverantör + typ),
 * INTE fält-grupperat som property/keyMetrics - en (leverantör, typ)-rad
 * ÄR hela observationen, det finns inget "samma fält, flera värden"-
 * konfliktbegrepp att slå ihop dem via (se buildFieldSummaries). Mirrorar
 * istället LoanFindingSummarys "en rad per fynd"-form, plus apply-state för
 * DEL 7-13:s managingAgentId-flöde.
 */
export interface ManagementCompanyFindingSummary {
  findingId: string;
  document: { id: string; title: string; fiscalYear: number | null };
  pageNumber: number;
  excerpt: string;
  createdAt: Date;
  providerNameRaw: string;
  normalizedName: string;
  managementType: ManagementCompanyProposedFields['managementType'];
  sourcePattern: ManagementCompanyProposedFields['sourcePattern'];
  /** Satt ENDAST vid en säker träff mot en BEFINTLIG ManagingAgent-rad - se management-company-extractor.ts. */
  identifiedManagingAgentId: string | null;
  review: FindingReviewState;
  apply: ManagingAgentApplyState;
}

export interface AnnualReportFindingsSummary {
  brfId: string;
  fiscalYear: number;
  property: FieldSummary[];
  keyMetrics: FieldSummary[];
  loanFindings: LoanFindingSummary[];
  managementCompanyFindings: ManagementCompanyFindingSummary[];
}

function toReviewState(f: FindingWithRelations): FindingReviewState {
  return {
    status: f.verificationStatus,
    correctedFields:
      (f.correctedFields as Record<string, unknown> | null) ?? null,
    comment: f.reviewComment ?? null,
    reviewedAt: f.verifiedAt,
  };
}

function toApplyState(
  f: FindingWithRelations,
  field: string,
): FindingApplyState {
  const applyRow = f.applies.find((a) => a.targetField === field);
  return {
    eligible: getApplyTarget(f.findingType, field) !== undefined,
    applied: applyRow !== undefined,
    appliedAt: applyRow?.appliedAt ?? null,
  };
}

function toObservation(
  f: FindingWithRelations,
  field: string,
  value: unknown,
): FieldObservation {
  return {
    value,
    document: f.documentText.document,
    pageNumber: f.sourceReference?.pageNumber ?? f.documentText.pageNumber,
    excerpt: f.sourceReference?.excerpt ?? '',
    findingId: f.id,
    createdAt: f.createdAt,
    review: toReviewState(f),
    apply: toApplyState(f, field),
  };
}

/**
 * Grupperar en lista fynd (samma findingType) fält-för-fält. Varje fynds
 * `proposedFields` är ett platt objekt (PropertyFactsResult/KeyMetricsResult)
 * - varje NÄRVARANDE (icke-undefined) nyckel blir en egen observation.
 * `derived: true`-fynd (BRF-035 DEL 6-8) hanteras helt separat och blandas
 * ALDRIG in i den explicita konfliktjämförelsen.
 */
function buildFieldSummaries(findings: FindingWithRelations[]): FieldSummary[] {
  const explicitByField = new Map<string, FieldObservation[]>();
  const derivedByField = new Map<string, FieldObservation[]>();
  const additionalByField = new Map<string, FieldObservation[]>();

  for (const f of findings) {
    const fields = f.proposedFields as Record<string, unknown> | null;
    if (!fields) continue;
    const isDerived = fields.derived === true;
    // BRF-038 DEL C/G: samma princip som DERIVED - en markerad "extra
    // fastighet"-finding hålls helt utanför den vanliga konfliktpoolen.
    const isAdditionalDesignation = fields.additionalDesignation === true;
    const target = isDerived
      ? derivedByField
      : isAdditionalDesignation
        ? additionalByField
        : explicitByField;
    for (const [key, value] of Object.entries(fields)) {
      // BRF-035 DEL 6-8: metadatanycklar på ett DERIVED-fynd
      // (`derived`/`formula`/`inputs`) är INTE egna sakfält - visas inte
      // som separata rader i granskningsvyn. BRF-038: samma sak för
      // `additionalDesignation` på en extra fastighetsfinding.
      if (
        isDerived &&
        (key === 'derived' || key === 'formula' || key === 'inputs')
      ) {
        continue;
      }
      if (isAdditionalDesignation && key === 'additionalDesignation') {
        continue;
      }
      if (value === undefined || value === null) continue;
      const list = target.get(key) ?? [];
      list.push(toObservation(f, key, value));
      target.set(key, list);
    }
  }

  const fieldNames = new Set([
    ...explicitByField.keys(),
    ...derivedByField.keys(),
    ...additionalByField.keys(),
  ]);
  const summaries: FieldSummary[] = [];
  for (const field of fieldNames) {
    const observations = explicitByField.get(field) ?? [];
    const distinctValues = new Set(
      observations.map((o) => JSON.stringify(o.value)),
    );
    summaries.push({
      field,
      conflicting: distinctValues.size > 1,
      observations,
      derivedObservations: derivedByField.get(field) ?? [],
      additionalObservations: additionalByField.get(field) ?? [],
    });
  }
  return summaries;
}

function buildLoanFindingSummaries(
  findings: FindingWithRelations[],
): LoanFindingSummary[] {
  return findings.map((f) => {
    const result = f.proposedFields as unknown as LoanDebtResult;
    const loans = result?.loans ?? [];
    const allLoanLinesHaveAmount =
      loans.length > 0 && loans.every((l) => l.principalAmountKr !== undefined);
    const summedLoanLinesKr = loans.some(
      (l) => l.principalAmountKr !== undefined,
    )
      ? loans.reduce((sum, l) => sum + (l.principalAmountKr ?? 0), 0)
      : undefined;
    return {
      findingId: f.id,
      document: f.documentText.document,
      pageNumber: f.sourceReference?.pageNumber ?? f.documentText.pageNumber,
      excerpt: f.sourceReference?.excerpt ?? '',
      createdAt: f.createdAt,
      loans,
      totalInterestBearingDebtKr: result?.totalInterestBearingDebtKr,
      shortTermPortionKr: result?.shortTermPortionKr,
      summedLoanLinesKr,
      allLoanLinesHaveAmount,
      review: toReviewState(f),
    };
  });
}

@Injectable()
export class AnnualReportFindingsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * BRF-036 DEL 13: räkenskapsårsväljaren - ENDAST år som faktiskt har
   * minst ett strukturerat fynd, sorterat senaste år först. Ger UI:t
   * underlaget för att förvälja "senaste år med verifierad
   * dokument/data" utan att gissa på ett år som saknar data.
   */
  async listAvailableFiscalYears(brfId: string): Promise<number[]> {
    const findings = await this.prisma.extractedFinding.findMany({
      where: { brfId, findingType: { in: STRUCTURED_FINDING_TYPES } },
      select: {
        documentText: {
          select: { document: { select: { fiscalYear: true } } },
        },
      },
    });
    const years = new Set<number>();
    for (const f of findings) {
      const year = f.documentText.document.fiscalYear;
      if (year !== null) years.add(year);
    }
    return [...years].sort((a, b) => b - a);
  }

  /**
   * BRF-036 DEL 5-13: sammanställning för ETT räkenskapsår - grunddata för
   * hela granskningsvyn. Fynd från ANDRA räkenskapsår blandas ALDRIG in
   * (DEL 13:s uttryckliga krav) - filtreringen sker redan i where-satsen.
   */
  async getSummary(
    brfId: string,
    fiscalYear: number,
  ): Promise<AnnualReportFindingsSummary> {
    const findings = await this.prisma.extractedFinding.findMany({
      where: {
        brfId,
        findingType: { in: STRUCTURED_FINDING_TYPES },
        documentText: { document: { fiscalYear } },
      },
      include: findingInclude,
      orderBy: { createdAt: 'asc' },
    });

    const property = buildFieldSummaries(
      findings.filter(
        (f) => f.findingType === FindingType.PROPERTY_FACTS_MENTION,
      ),
    );
    const keyMetrics = buildFieldSummaries(
      findings.filter((f) => f.findingType === FindingType.KEY_METRICS_MENTION),
    );
    const loanFindings = buildLoanFindingSummaries(
      findings.filter((f) => f.findingType === FindingType.LOAN_DEBT_MENTION),
    );
    const managementCompanyFindings =
      await this.buildManagementCompanyFindingSummaries(
        brfId,
        findings.filter(
          (f) => f.findingType === FindingType.MANAGEMENT_COMPANY_MENTION,
        ),
      );

    return {
      brfId,
      fiscalYear,
      property,
      keyMetrics,
      loanFindings,
      managementCompanyFindings,
    };
  }

  /**
   * BRF-041B DEL 7-13: bygger apply-state för VARJE förvaltarfynd via SAMMA
   * `evaluateManagingAgentApplyState` som `applyManagingAgentFinding` sedan
   * faktiskt grindar skrivningen med - review-UI:t visar aldrig "Applicera"
   * på ett fynd som endpointen skulle avvisa. `allSiblingsForBrf` hämtas
   * MEDVETET över SAMTLIGA räkenskapsår för denna Brf (inte bara det
   * filtrerade året) - `Brf.managingAgentId` är ett enda, årsoberoende
   * fält, en motstridighet från en ANNAN årsredovisning är lika verklig.
   */
  private async buildManagementCompanyFindingSummaries(
    brfId: string,
    findingsThisYear: FindingWithRelations[],
  ): Promise<ManagementCompanyFindingSummary[]> {
    if (findingsThisYear.length === 0) return [];

    const [brf, allSiblingsForBrf] = await Promise.all([
      this.prisma.brf.findUnique({
        where: { id: brfId },
        select: { managingAgentId: true },
      }),
      this.prisma.extractedFinding.findMany({
        where: { brfId, findingType: FindingType.MANAGEMENT_COMPANY_MENTION },
        select: {
          id: true,
          verificationStatus: true,
          proposedFields: true,
          correctedFields: true,
          identifiedManagingAgentId: true,
          applies: { select: { targetField: true, appliedAt: true } },
        },
      }),
    ]);

    const agentIds = [
      ...new Set(
        allSiblingsForBrf
          .map((s) => s.identifiedManagingAgentId)
          .filter((id): id is string => id !== null),
      ),
    ];
    const agents =
      agentIds.length > 0
        ? await this.prisma.managingAgent.findMany({
            where: { id: { in: agentIds } },
            select: { id: true, name: true },
          })
        : [];
    const agentNameById = new Map(agents.map((a) => [a.id, a.name]));

    const siblingsAsLike: ManagingAgentFindingLike[] = allSiblingsForBrf.map(
      (s) => ({
        id: s.id,
        verificationStatus: s.verificationStatus,
        proposedFields: s.proposedFields,
        correctedFields: s.correctedFields,
        identifiedManagingAgentId: s.identifiedManagingAgentId,
      }),
    );

    return findingsThisYear.map((f) => {
      const proposed =
        f.proposedFields as unknown as ManagementCompanyProposedFields;
      const effective = effectiveManagementFields(f) ?? proposed;
      const sibling = allSiblingsForBrf.find((s) => s.id === f.id);
      const applyRow = sibling?.applies.find(
        (a) => a.targetField === MANAGING_AGENT_TARGET_FIELD,
      );
      return {
        findingId: f.id,
        document: f.documentText.document,
        pageNumber: f.sourceReference?.pageNumber ?? f.documentText.pageNumber,
        excerpt: f.sourceReference?.excerpt ?? '',
        createdAt: f.createdAt,
        providerNameRaw: proposed.providerNameRaw,
        normalizedName: effective.normalizedName,
        managementType: effective.managementType,
        sourcePattern: proposed.sourcePattern,
        identifiedManagingAgentId: f.identifiedManagingAgentId,
        review: toReviewState(f),
        apply: evaluateManagingAgentApplyState(
          {
            id: f.id,
            verificationStatus: f.verificationStatus,
            proposedFields: f.proposedFields,
            correctedFields: f.correctedFields,
            identifiedManagingAgentId: f.identifiedManagingAgentId,
          },
          applyRow,
          siblingsAsLike,
          brf?.managingAgentId ?? null,
          agentNameById,
        ),
      };
    });
  }

  /**
   * BRF-039 DEL 2-4/11/12: godkänn/avvisa/korrigera ETT enskilt fynd.
   * Skriver ALDRIG till Brf/Supplier/Agreement/PriceRecord eller annan
   * masterdata (DEL 10 - detta är granskning, inte auto-apply).
   * `proposedFields` (det ursprungliga, maskinellt extraherade värdet)
   * ändras ALDRIG - en korrigering skrivs till det SEPARATA
   * `correctedFields`-fältet. Varje anrop skapar EN rad i
   * ExtractedFindingReview (append-only, status FÖRE→EFTER bevarad) -
   * INGEN fejkad granskaridentitet skrivs när `reviewerUserId` saknas
   * (`Autentisering: INTE implementerad`).
   */
  async reviewFinding(
    findingId: string,
    dto: ReviewFindingDto,
    reviewerUserId?: string,
  ): Promise<FindingReviewState> {
    const finding = await this.prisma.extractedFinding.findUnique({
      where: { id: findingId },
    });
    if (!finding) {
      throw new NotFoundException(`Fynd med id ${findingId} hittades inte.`);
    }
    if (!STRUCTURED_FINDING_TYPES.includes(finding.findingType)) {
      // DEL 1:s arkitekturbeslut: denna tjänst granskar UTESLUTANDE
      // PROPERTY_FACTS/KEY_METRICS/LOAN_DEBT - TV/bredbandsfynd har sin
      // egen, redan befintliga godkänn/avvisa-väg
      // (TvBroadbandExtractionService), medvetet oförändrad och orörd.
      throw new BadRequestException(
        'Detta fynd granskas via /tv-broadband-findings, inte /annual-report-findings.',
      );
    }

    const statusAfter = ACTION_TO_STATUS[dto.action];
    let correctedFields: Prisma.InputJsonValue | undefined;

    if (dto.action === 'correct') {
      if (
        !dto.correctedFields ||
        Object.keys(dto.correctedFields).length === 0
      ) {
        throw new BadRequestException(
          'correctedFields krävs och måste innehålla minst ett fält för action="correct".',
        );
      }
      const allowedKeys = ALLOWED_CORRECTION_KEYS[finding.findingType];
      const unknownKeys = Object.keys(dto.correctedFields).filter(
        (k) => !allowedKeys?.has(k),
      );
      if (unknownKeys.length > 0) {
        throw new BadRequestException(
          `Okända fältnamn för denna fyndtyp: ${unknownKeys.join(', ')}.`,
        );
      }
      correctedFields = dto.correctedFields as Prisma.InputJsonValue;
    } else if (dto.correctedFields) {
      throw new BadRequestException(
        'correctedFields får endast anges för action="correct".',
      );
    }

    const statusBefore = finding.verificationStatus;
    const now = new Date();

    const updated = await this.prisma.$transaction(async (tx) => {
      const result = await tx.extractedFinding.update({
        where: { id: findingId },
        data: {
          verificationStatus: statusAfter,
          verifiedAt: now,
          verifiedById: reviewerUserId,
          reviewComment: dto.comment ?? null,
          // BRF-039 DEL 4: ENDAST en correct-åtgärd sätter/skriver över
          // correctedFields - ett godkännande/avvisande av ett tidigare
          // korrigerat fynd rör INTE en eventuell tidigare korrigering
          // (bevaras som historisk kontext, se DEL 12:s audit-rad för
          // exakt VILKEN åtgärd som skrev vad och när).
          ...(dto.action === 'correct' ? { correctedFields } : {}),
        },
      });
      await tx.extractedFindingReview.create({
        data: {
          findingId,
          statusBefore,
          statusAfter,
          correctedFields:
            dto.action === 'correct' ? correctedFields : undefined,
          comment: dto.comment,
          reviewedById: reviewerUserId,
          reviewedAt: now,
        },
      });
      return result;
    });

    return {
      status: updated.verificationStatus,
      correctedFields:
        (updated.correctedFields as Record<string, unknown> | null) ?? null,
      comment: updated.reviewComment ?? null,
      reviewedAt: updated.verifiedAt,
    };
  }

  /**
   * BRF-040: Extraction → Review → Apply. Skriver ETT enskilt, redan
   * godkänt/korrigerat fyndfält till dess Brf-masterdatamotsvarighet (se
   * apply-target-registry.ts - DENNA sprint bara `apartmentCountTotal` →
   * `Brf.apartmentCount`). Skriver ALDRIG till Supplier/Agreement/
   * AgreementService/PriceRecord - det är utanför denna tjänsts ansvar
   * (TV/bredbandsfynd har sin egen, separata väg, se DEL 16).
   *
   * Ordning (samtliga kontroller körs INNAN någon skrivning):
   * 1. Fyndet finns.
   * 2. Fältet har en registrerad target (annars 400 - "ingen lämplig
   *    target", DEL 2).
   * 3. Idempotens (DEL 11): redan applicerat (findingId, targetField)-par
   *    ger samma svar tillbaka UTAN ny skrivning.
   * 4. Status är VERIFIED/CORRECTED (annars 400 - DEL 3, C/D).
   * 5. Fyndet har faktiskt ett värde för fältet (annars 400).
   * 6. INGEN annan APPROVED/CORRECTED-finding för SAMMA Brf+fält anger ett
   *    ANNAT värde (annars 409 - DEL 4, ingen automatisk vinnare).
   * 7. Precedence (DEL 6): om Brf redan har ett ANNAT värde för målfältet
   *    krävs `confirmOverwrite: true` (annars 409) - identiskt värde
   *    blockeras ALDRIG (inget faktiskt skrivs över).
   */
  async applyFinding(
    findingId: string,
    dto: ApplyFindingDto,
    appliedByUserId?: string,
  ): Promise<ApplyFindingResult> {
    const finding = await this.prisma.extractedFinding.findUnique({
      where: { id: findingId },
    });
    if (!finding) {
      throw new NotFoundException(`Fynd med id ${findingId} hittades inte.`);
    }

    // BRF-041B DEL 12: managingAgentId har en EGEN, dedikerad apply-väg
    // (se apply/managing-agent-apply.ts för varför) - dispatchas här på
    // (findingType, fältnamn) precis som den generella vägen nedan, samma
    // enda publika endpoint (`POST /annual-report-findings/:id/apply`).
    if (
      finding.findingType === FindingType.MANAGEMENT_COMPANY_MENTION &&
      dto.field === MANAGING_AGENT_TARGET_FIELD
    ) {
      return this.applyManagingAgentFinding(finding, appliedByUserId);
    }

    const target = getApplyTarget(finding.findingType, dto.field);
    if (!target) {
      throw new BadRequestException(
        `Fältet "${dto.field}" har ingen tillgänglig masterdata-target för fyndtypen ${finding.findingType} - se apply-target-registry.ts.`,
      );
    }

    // DEL 11: idempotens - kolla ALLTID mot den fullständiga audit-loggen
    // (inte bara den denormaliserade appliedAt/appliedTargetField), så ett
    // andra försök alltid upptäcks oavsett vilket fält som applicerades
    // senast för detta fynd.
    const existing = await this.prisma.extractedFindingApply.findUnique({
      where: {
        findingId_targetField: { findingId, targetField: dto.field },
      },
    });
    if (existing) {
      return {
        status: 'ALREADY_APPLIED',
        findingId,
        targetField: existing.targetField,
        targetModel: existing.targetModel,
        previousValue: existing.previousValue,
        newValue: existing.newValue,
        appliedAt: existing.appliedAt,
      };
    }

    if (
      finding.verificationStatus !== VerificationStatus.VERIFIED &&
      finding.verificationStatus !== VerificationStatus.CORRECTED
    ) {
      throw new BadRequestException(
        `Fyndet måste vara godkänt eller korrigerat innan det kan appliceras (nuvarande status: ${finding.verificationStatus}).`,
      );
    }

    const isCorrected =
      finding.verificationStatus === VerificationStatus.CORRECTED;
    const sourceFields = (
      isCorrected ? finding.correctedFields : finding.proposedFields
    ) as Record<string, unknown> | null;
    const rawValue = sourceFields?.[dto.field];
    if (rawValue === undefined || rawValue === null) {
      throw new BadRequestException(
        `Fyndet saknar ett värde för fältet "${dto.field}" i ${isCorrected ? 'correctedFields' : 'proposedFields'}.`,
      );
    }
    const parsedValue = target.parseValue(rawValue);
    if (parsedValue === undefined) {
      throw new BadRequestException(
        `Värdet för "${dto.field}" kunde inte tolkas som ett giltigt värde att applicera.`,
      );
    }

    // DEL 4: konflikt mot ANDRA APPROVED/CORRECTED-fynd av SAMMA fält för
    // SAMMA Brf - ingen automatisk vinnare väljs, oavsett confirmOverwrite.
    const siblings = await this.prisma.extractedFinding.findMany({
      where: {
        id: { not: findingId },
        brfId: finding.brfId,
        findingType: finding.findingType,
        verificationStatus: {
          in: [VerificationStatus.VERIFIED, VerificationStatus.CORRECTED],
        },
      },
    });
    for (const sibling of siblings) {
      const siblingIsCorrected =
        sibling.verificationStatus === VerificationStatus.CORRECTED;
      const siblingFields = (
        siblingIsCorrected ? sibling.correctedFields : sibling.proposedFields
      ) as Record<string, unknown> | null;
      const siblingRaw = siblingFields?.[dto.field];
      if (siblingRaw === undefined || siblingRaw === null) continue;
      const siblingValue = target.parseValue(siblingRaw);
      if (siblingValue === undefined || siblingValue === parsedValue) continue;
      throw new ConflictException(
        `Kan inte applicera - fynd ${sibling.id} är också godkänt/korrigerat men anger ett ANNAT värde för "${dto.field}" (${siblingValue} mot ${parsedValue}). Ingen automatisk vinnare väljs - lös motstridigheten via granskning först.`,
      );
    }

    // DEL 6: precedence mot befintlig masterdata - blockera ENDAST om
    // Brf redan har ett ANNAT, icke-null värde (identiskt värde är
    // harmlöst, inget faktiskt skrivs över).
    const brf = await this.prisma.brf.findUnique({
      where: { id: finding.brfId },
    });
    if (!brf) {
      throw new NotFoundException(`BRF med id ${finding.brfId} hittades inte.`);
    }
    const currentValue = brf[target.brfColumn];
    if (
      currentValue !== null &&
      currentValue !== parsedValue &&
      !dto.confirmOverwrite
    ) {
      throw new ConflictException(
        `Föreningen har redan ett annat värde för "${target.brfColumn}" (${currentValue}) - kräver confirmOverwrite=true för att skrivas över.`,
      );
    }

    const now = new Date();
    const newValueStr = String(parsedValue);
    const previousValueStr =
      currentValue === null ? null : String(currentValue);
    // BRF-025B/BRF-040: samma etablerade princip som "Varför INFERRED,
    // aldrig VERIFIED, även efter ett mänskligt klick" - ett GODKÄNT
    // (VERIFIED-status) fynd är fortfarande en maskinellt föreslagen
    // tolkning en människa bara bekräftat, medan ett KORRIGERAT fynd är
    // ett värde en människa faktiskt läste källan och skrev in själv -
    // vilket matchar CLAUDE.md §12:s egen definition av VERIFIED
    // (`DataQuality`) ordagrant.
    const dataQuality = isCorrected
      ? DataQuality.VERIFIED
      : DataQuality.INFERRED;

    const applyResult = await this.prisma.$transaction(async (tx) => {
      const evidence = await tx.brfFieldEvidence.create({
        data: {
          brfId: finding.brfId,
          fieldName: target.brfFieldName,
          valueText: newValueStr,
          dataQuality,
          sourceReferenceId: finding.sourceReferenceId,
          createdById: appliedByUserId,
        },
      });
      await tx.brf.update({
        where: { id: finding.brfId },
        data: { [target.brfColumn]: parsedValue },
      });
      const apply = await tx.extractedFindingApply.create({
        data: {
          findingId,
          targetField: dto.field,
          targetModel: target.targetModel,
          brfId: finding.brfId,
          previousValue: previousValueStr,
          newValue: newValueStr,
          brfFieldEvidenceId: evidence.id,
          appliedAt: now,
          appliedById: appliedByUserId,
        },
      });
      await tx.extractedFinding.update({
        where: { id: findingId },
        data: { appliedAt: now, appliedTargetField: dto.field },
      });
      return apply;
    });

    return {
      status: 'APPLIED',
      findingId,
      targetField: applyResult.targetField,
      targetModel: applyResult.targetModel,
      previousValue: applyResult.previousValue,
      newValue: applyResult.newValue,
      appliedAt: applyResult.appliedAt,
    };
  }

  /**
   * BRF-041B DEL 7-13: applicerar ETT godkänt/korrigerat
   * MANAGEMENT_COMPANY_MENTION-fynds redan upplösta
   * `identifiedManagingAgentId` till `Brf.managingAgentId`. Anropas
   * ENDAST via applyFinding() ovan (dispatch på finding.findingType +
   * dto.field="managingAgentId") - aldrig direkt av kontrollern. All
   * eligibilitet avgörs av evaluateManagingAgentApplyState() - SAMMA
   * regelmotor som getSummary() redan använt för att visa/dölja
   * "Applicera" i review-UI:t, så ett fynd som UI:t visade som berättigat
   * kan aldrig oväntat avvisas här (eller tvärtom).
   */
  private async applyManagingAgentFinding(
    finding: ExtractedFinding,
    appliedByUserId?: string,
  ): Promise<ApplyFindingResult> {
    const existing = await this.prisma.extractedFindingApply.findUnique({
      where: {
        findingId_targetField: {
          findingId: finding.id,
          targetField: MANAGING_AGENT_TARGET_FIELD,
        },
      },
    });
    if (existing) {
      return {
        status: 'ALREADY_APPLIED',
        findingId: finding.id,
        targetField: existing.targetField,
        targetModel: existing.targetModel,
        previousValue: existing.previousValue,
        newValue: existing.newValue,
        appliedAt: existing.appliedAt,
      };
    }

    const [brf, allSiblingsForBrf] = await Promise.all([
      this.prisma.brf.findUnique({ where: { id: finding.brfId } }),
      this.prisma.extractedFinding.findMany({
        where: {
          brfId: finding.brfId,
          findingType: FindingType.MANAGEMENT_COMPANY_MENTION,
        },
        select: {
          id: true,
          verificationStatus: true,
          proposedFields: true,
          correctedFields: true,
          identifiedManagingAgentId: true,
        },
      }),
    ]);
    if (!brf) {
      throw new NotFoundException(`BRF med id ${finding.brfId} hittades inte.`);
    }

    const agentIds = [
      ...new Set(
        allSiblingsForBrf
          .map((s) => s.identifiedManagingAgentId)
          .filter((id): id is string => id !== null),
      ),
    ];
    const agents =
      agentIds.length > 0
        ? await this.prisma.managingAgent.findMany({
            where: { id: { in: agentIds } },
            select: { id: true, name: true },
          })
        : [];
    const agentNameById = new Map(agents.map((a) => [a.id, a.name]));

    const state = evaluateManagingAgentApplyState(
      finding,
      undefined,
      allSiblingsForBrf,
      brf.managingAgentId,
      agentNameById,
    );

    if (!state.eligible) {
      // BRF-041B: samma indelning som applyFinding() ovan använder redan -
      // "detta fynd är helt enkelt inte i ett läge där en apply är
      // meningsfull" (status/typ/omatchad förvaltare) ger 400, medan "detta
      // skulle skriva över eller kräva att en verklig motstridighet löses
      // först" (flera förvaltare, redan en annan satt) ger 409.
      switch (state.blockReason) {
        case 'NOT_APPROVED':
          throw new BadRequestException(
            `Fyndet måste vara godkänt eller korrigerat innan det kan appliceras (nuvarande status: ${finding.verificationStatus}).`,
          );
        case 'TYPE_NOT_RELEVANT':
          throw new BadRequestException(
            'Ett rent tekniskt förvaltarfynd kan inte appliceras till Brf.managingAgentId - fältet är typ-agnostiskt (se sprintrapporten DEL 9), en teknisk förvaltare representerar en smalare, kompletterande relation.',
          );
        case 'UNMATCHED_MANAGING_AGENT':
          throw new BadRequestException(
            'Fyndet matchar ingen befintlig ManagingAgent-rad - ingen ny rad skapas automatiskt. Kräver ett separat masterdata-beslut innan detta kan appliceras.',
          );
        case 'MULTIPLE_MANAGING_AGENTS':
          throw new ConflictException(
            'Föreningen har flera godkända/korrigerade förvaltarfynd som pekar på OLIKA förvaltare. Ingen automatisk vinnare väljs - kräver ett produkt-/modellbeslut om hur flera samtidiga förvaltare ska hanteras.',
          );
        case 'DIFFERENT_AGENT_ALREADY_SET':
          throw new ConflictException(
            'Föreningen har redan en ANNAN förvaltare satt på Brf.managingAgentId. Skrivs aldrig över automatiskt denna sprint.',
          );
      }
    }

    const targetManagingAgentId = state.targetManagingAgentId!;
    const targetManagingAgentName =
      state.targetManagingAgentName ?? targetManagingAgentId;
    const isCorrected =
      finding.verificationStatus === VerificationStatus.CORRECTED;
    // BRF-025B/BRF-040: samma etablerade princip - VERIFIED (ett bara
    // BEKRÄFTAT maskinellt förslag) vs INFERRED (ett människan faktiskt
    // KORRIGERAT värde), se applyFinding() ovan.
    const dataQuality = isCorrected
      ? DataQuality.VERIFIED
      : DataQuality.INFERRED;
    const now = new Date();
    // DEL 11: precedence-kontrollen i evaluateManagingAgentApplyState
    // garanterar redan att brf.managingAgentId, om satt, ENDAST kan vara
    // IDENTISK med targetManagingAgentId vid denna punkt (annars hade
    // DIFFERENT_AGENT_ALREADY_SET blockerat ovan) - alltså samma namn.
    const previousValueStr = brf.managingAgentId
      ? targetManagingAgentName
      : null;

    const applyResult = await this.prisma.$transaction(async (tx) => {
      const evidence = await tx.brfFieldEvidence.create({
        data: {
          brfId: finding.brfId,
          fieldName: BrfFieldName.MANAGING_AGENT,
          valueText: targetManagingAgentName,
          dataQuality,
          sourceReferenceId: finding.sourceReferenceId,
          createdById: appliedByUserId,
        },
      });
      await tx.brf.update({
        where: { id: finding.brfId },
        data: { managingAgentId: targetManagingAgentId },
      });
      const apply = await tx.extractedFindingApply.create({
        data: {
          findingId: finding.id,
          targetField: MANAGING_AGENT_TARGET_FIELD,
          targetModel: 'Brf',
          brfId: finding.brfId,
          previousValue: previousValueStr,
          newValue: targetManagingAgentName,
          brfFieldEvidenceId: evidence.id,
          appliedAt: now,
          appliedById: appliedByUserId,
        },
      });
      await tx.extractedFinding.update({
        where: { id: finding.id },
        data: {
          appliedAt: now,
          appliedTargetField: MANAGING_AGENT_TARGET_FIELD,
        },
      });
      return apply;
    });

    return {
      status: 'APPLIED',
      findingId: finding.id,
      targetField: applyResult.targetField,
      targetModel: applyResult.targetModel,
      previousValue: applyResult.previousValue,
      newValue: applyResult.newValue,
      appliedAt: applyResult.appliedAt,
    };
  }
}
