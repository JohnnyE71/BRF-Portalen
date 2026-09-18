import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AgreementsService } from '../agreement/agreement.service';
import { SupplierService } from '../supplier/supplier.service';
import {
  findTvBroadbandObservations,
  TvBroadbandObservation,
} from './tv-broadband-observation-finder';
import { ApproveFindingDto } from './dto/approve-finding.dto';
import {
  classifyAnnualReportCurrency,
  AnnualReportCurrency,
} from '../brf/annual-report-currency';
import {
  findMatchCandidates,
  matchInputFromProposedFields,
  MatchableService,
  ServiceMatchCandidate,
} from './tv-broadband-service-matcher';
import {
  compareField,
  fieldComparisonRequiresConfirmation,
  ComparableValue,
  FieldComparisonStatus,
} from './tv-broadband-field-comparison';
import { SERVICE_FIELD_EVIDENCE_INCLUDE } from '../agreement/agreement-response.mapper';
import { selectAnnualReportForMainBatch } from './tv-broadband-batch-selection';
import {
  AgreementServiceFieldName,
  DataQuality,
  FindingType,
  Prisma,
  VerificationStatus,
} from '../../generated/prisma/client';

// BRF-025C DEL 9/20: kopplar `ApprovedFieldsDto`s nycklar till både
// `AgreementServiceFieldName` (evidens) och vilken kolumn på den befintliga
// tjänsten som ska läsas för jämförelsen. `serviceType`/`validTo` saknas
// medvetet - `serviceType` kan aldrig avvika vid koppling till en befintlig
// tjänst (matchningen utesluter redan motstridig typ, DEL 2), och `validTo`
// har ingen egen `AgreementServiceFieldName` i schemat (samma pre-
// existerande begränsning som redan gäller `updateService()` för manuell
// redigering - utanför denna sprints scope att åtgärda).
const COMPARABLE_FIELD_MAP: Record<
  string,
  { fieldName: AgreementServiceFieldName; label: string }
> = {
  supplierName: { fieldName: 'SUPPLIER_ID', label: 'Leverantör' },
  speedDownMbps: { fieldName: 'SPEED_DOWN', label: 'Nedladdningshastighet' },
  speedUpMbps: { fieldName: 'SPEED_UP', label: 'Uppladdningshastighet' },
  groupAgreement: { fieldName: 'GROUP_AGREEMENT', label: 'Gruppavtal' },
  includedInFee: { fieldName: 'INCLUDED_IN_FEE', label: 'Ingår i avgiften' },
  fiberToProperty: {
    fieldName: 'FIBER_TO_PROPERTY',
    label: 'Fiber till fastigheten',
  },
  openNetwork: { fieldName: 'OPEN_NETWORK', label: 'Öppet nät' },
  networkOwnerName: { fieldName: 'NETWORK_OWNER_ID', label: 'Nätägare' },
  communicationsOperatorName: {
    fieldName: 'COMMUNICATIONS_OPERATOR_ID',
    label: 'Kommunikationsoperatör',
  },
  tvPackageName: { fieldName: 'TV_PACKAGE_NAME', label: 'TV-paket' },
  tvBoxCount: { fieldName: 'TV_BOX_COUNT', label: 'Antal TV-boxar' },
};

// BRF-025C DEL 8/9: modulnivå-konstant (inte en klassmedlem) - `typeof`
// på en klassmedlem löser inte tillförlitligt ut den bokstavliga,
// `satisfies`-smalnade typen i en metodsignatur; samma mönster som
// AGREEMENT_SERVICE_INCLUDE i agreement-response.mapper.ts.
const COMPARABLE_SERVICE_INCLUDE = {
  supplier: { select: { name: true } },
  networkOwner: { select: { name: true } },
  communicationsOperator: { select: { name: true } },
  fieldEvidence: {
    where: { retractedAt: null },
    include: SERVICE_FIELD_EVIDENCE_INCLUDE,
    orderBy: { createdAt: 'desc' as const },
  },
} satisfies Prisma.AgreementServiceInclude;

type ComparableService = Prisma.AgreementServiceGetPayload<{
  include: typeof COMPARABLE_SERVICE_INCLUDE;
}>;

export interface FieldComparisonRow {
  field: string;
  label: string;
  existingValue: ComparableValue | null;
  existingDataQuality: DataQuality | null;
  proposedValue: ComparableValue;
  status: FieldComparisonStatus;
  requiresConfirmation: boolean;
}

// BRF-025D DEL 6/23/32: batch-executorns egna, redovisningsvänliga typer -
// medvetet separata från DocumentObservationReport (som beskriver
// OBSERVATIONER inom ett dokument) eftersom en batchkörning rapporterar en
// nivå högre upp: VILKA dokument valdes/uteslöts och hur många findings
// varje dokument gav.
export interface BatchTarget {
  documentId: string;
  documentTitle: string;
  brfId: string;
  brfName: string;
  fiscalYear: number | null;
  currency: AnnualReportCurrency;
}

export interface BatchExclusion {
  brfId: string | null;
  brfName: string | null;
  documentId: string | null;
  reason: string;
}

export interface BatchDocumentResult extends BatchTarget {
  created: number;
  skippedDuplicates: number;
  tookMs: number;
}

export interface BatchRunResult {
  targets: BatchTarget[];
  excluded: BatchExclusion[];
  perDocument: BatchDocumentResult[];
  totalCreated: number;
  totalSkippedDuplicates: number;
  tookMs: number;
}

// BRF-025D DEL 21: sammandrag av matchningsläget för granskningslistan -
// se computeMatchState(). "SAMMA_LEVERANTOR_TYP" motsvarar en EXACT-match
// (BRF-025C), "MOJLIG_MATCH"/"KONFLIKT" en LIKELY/WEAK-match utan
// respektive med minst ett fält i KONFLIKT/SVAGARE_EVIDENS/
// STARKARE_NYARE_EVIDENS-läge.
export const MATCH_STATES = [
  'INGEN_TJANST',
  'MOJLIG_MATCH',
  'KONFLIKT',
  'SAMMA_LEVERANTOR_TYP',
] as const;
export type MatchState = (typeof MATCH_STATES)[number];

export interface DocumentObservationReport {
  documentId: string;
  documentTitle: string;
  fiscalYear: number | null;
  currency: AnnualReportCurrency;
  pageCount: number;
  observations: TvBroadbandObservation[];
}

/**
 * BRF-025B: orkestrerar DEL 3-26 - läser redan importerad DocumentText
 * (BRF-024F), hittar TV-/bredbandsobservationer (tv-broadband-observation-
 * finder.ts), och antingen (A) returnerar dem READ-ONLY (Pilot A, DEL 32)
 * eller (B) persisterar dem som granskningsbara ExtractedFinding-rader
 * (Pilot B, DEL 34) - i BÅDA fallen: 0 Agreement/AgreementService skapas
 * här. Skrivning till Agreement/AgreementService sker UTESLUTANDE via
 * approveFinding() (DEL 24-26), som återanvänder BRF-025A:s befintliga
 * AgreementsService/SupplierService oförändrade - inga parallella
 * skrivvägar.
 */
/**
 * BRF-116: de fyndtyper som är TV-/bredbandsfynd - den enda mängd
 * granskningskön `/tv-broadband/review` och `GET /tv-broadband-findings`
 * beskriver. Måste hållas i synk med `TV_BROADBAND_FINDING_TYPE_LABELS` i
 * frontend (frontend/src/lib/api.ts).
 */
export const TV_BROADBAND_FINDING_TYPES: readonly FindingType[] = [
  FindingType.BROADBAND_MENTION,
  FindingType.TV_MENTION,
  FindingType.COMBINED_TV_BROADBAND_MENTION,
  FindingType.SPEED_MENTION,
  FindingType.GROUP_AGREEMENT_MENTION,
  FindingType.INCLUDED_IN_FEE_MENTION,
  FindingType.COST_MENTION,
  FindingType.FIBER_MENTION,
  FindingType.NETWORK_OWNER_MENTION,
  FindingType.COMMUNICATIONS_OPERATOR_MENTION,
  FindingType.OPEN_NETWORK_MENTION,
  FindingType.CONTRACT_PERIOD_MENTION,
];

@Injectable()
export class TvBroadbandExtractionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly agreementsService: AgreementsService,
    private readonly supplierService: SupplierService,
  ) {}

  // -------------------------------------------------------------------
  // Läsning av redan importerad text (DEL 1: återanvänder Document/
  // DocumentText oförändrat - ingen ny textkälla).
  // -------------------------------------------------------------------

  private async loadAnnualReportPages(
    brfId: string,
    documentIds?: string[],
  ): Promise<DocumentObservationReport[]> {
    const documents = await this.prisma.document.findMany({
      where: {
        brfId,
        documentType: 'ANNUAL_REPORT',
        status: { in: ['TEXT_EXTRACTED', 'INDEXED'] },
        ...(documentIds ? { id: { in: documentIds } } : {}),
      },
      select: {
        id: true,
        title: true,
        fiscalYear: true,
        texts: {
          select: { pageNumber: true, rawText: true },
          orderBy: { pageNumber: 'asc' },
        },
      },
    });

    return documents.map((doc) => ({
      documentId: doc.id,
      documentTitle: doc.title,
      fiscalYear: doc.fiscalYear,
      currency: classifyAnnualReportCurrency(doc.fiscalYear),
      pageCount: doc.texts.length,
      observations: findTvBroadbandObservations(
        doc.texts.map((t) => ({ pageNumber: t.pageNumber, text: t.rawText })),
      ),
    }));
  }

  /**
   * DEL 32 (Pilot A): READ-ONLY - inga databasskrivningar alls.
   * BRF-025D DEL 6: valfri `documentIds`-filter - batch-executorn
   * begränsar en körning till EXAKT det dokument DEL 2/3:s deterministiska
   * urval valt, oförändrat för alla befintliga anrop (t.ex. den manuella
   * `/analyze/:brfId`-vyn) som fortsatt vill se samtliga BRF:ens
   * årsredovisningar.
   */
  async analyzeBrfReadOnly(
    brfId: string,
    documentIds?: string[],
  ): Promise<DocumentObservationReport[]> {
    const brf = await this.prisma.brf.findUnique({ where: { id: brfId } });
    if (!brf) throw new NotFoundException(`BRF med id ${brfId} hittades inte.`);
    return this.loadAnnualReportPages(brfId, documentIds);
  }

  // -------------------------------------------------------------------
  // Persistering (DEL 34, Pilot B) - 0 Agreement/AgreementService.
  // -------------------------------------------------------------------

  /**
   * DEL 20: idempotent - en omkörning för SAMMA BRF skapar INGA nya rader
   * för en mening som redan persisterats (dedup: documentId + sida +
   * findingType + exakt samma meningstext).
   */
  async persistFindingsForBrf(
    brfId: string,
    documentIds?: string[],
  ): Promise<{
    created: number;
    skippedDuplicates: number;
    documentsAnalyzed: number;
  }> {
    const reports = await this.analyzeBrfReadOnly(brfId, documentIds);
    let created = 0;
    let skippedDuplicates = 0;

    for (const report of reports) {
      const existing = await this.prisma.extractedFinding.findMany({
        where: { brfId, documentText: { documentId: report.documentId } },
        select: {
          findingType: true,
          documentText: { select: { pageNumber: true } },
          sourceReference: { select: { excerpt: true } },
        },
      });
      // BRF-063 DEL 19/22: whitespace-normaliserad nyckel - empiriskt
      // verifierat mot en riktig 150-BRF-körning att SAMMA OCR-sida kan
      // återextraheras med bevarade radbrytningar istället för mellanslag
      // (utan att innehållet ändrats), vilket med en rå textjämförelse gav
      // "nya" dubblettrader för en redan känd mening. Normaliseringen ändrar
      // ALDRIG vad som faktiskt lagras (obs.sentence sparas oförändrat) -
      // bara vad som jämförs för att avgöra om observationen redan finns.
      const normalizeForDedupe = (s: string | null) =>
        (s ?? '').replace(/\s+/g, ' ').trim();
      const existingKeys = new Set(
        existing.map(
          (e) =>
            `${e.findingType}::${e.documentText.pageNumber}::${normalizeForDedupe(e.sourceReference.excerpt)}`,
        ),
      );

      for (const obs of report.observations) {
        const key = `${obs.primaryFindingType}::${obs.pageNumber}::${normalizeForDedupe(obs.sentence)}`;
        if (existingKeys.has(key)) {
          skippedDuplicates += 1;
          continue;
        }

        const documentText = await this.prisma.documentText.findUnique({
          where: {
            documentId_pageNumber: {
              documentId: report.documentId,
              pageNumber: obs.pageNumber,
            },
          },
          select: { id: true },
        });
        if (!documentText) continue; // sidan försvann sedan analysen - hoppa över, ingen krasch.

        // DEL 26: read-only-matchning mot redan kända leverantörer (namn/
        // alias) - SKAPAR ALDRIG en ny Supplier här. Endast en säker,
        // exakt träff sätts - annars lämnas identifiedSupplierId null och
        // namnkandidaten finns kvar i proposedFields för granskaren.
        const supplierMatch = obs.proposedFields.supplierNameCandidate
          ? await this.findExistingSupplierByName(
              obs.proposedFields.supplierNameCandidate,
            )
          : null;

        await this.prisma.$transaction(async (tx) => {
          const source = await tx.source.create({
            data: {
              type: 'DOCUMENT',
              documentId: report.documentId,
              capturedAt: new Date(),
              reliability: 'MEDIUM',
              description:
                'BRF-025B: automatisk TV-/bredbandsobservation (ej mänskligt granskad).',
            },
          });
          const sourceReference = await tx.sourceReference.create({
            data: {
              sourceId: source.id,
              pageNumber: obs.pageNumber,
              excerpt: obs.sentence,
            },
          });
          await tx.extractedFinding.create({
            data: {
              documentTextId: documentText.id,
              brfId,
              findingType: obs.primaryFindingType,
              identifiedSupplierId: supplierMatch?.id ?? null,
              proposedFields: {
                ...obs.proposedFields,
                signals: obs.allFindingTypes,
                matchedKeywords: obs.matchedKeywords,
              },
              aiConfidence: null,
              sourceReferenceId: sourceReference.id,
            },
          });
        });
        created += 1;
      }
    }

    return { created, skippedDuplicates, documentsAnalyzed: reports.length };
  }

  // -------------------------------------------------------------------
  // Batch-executor (BRF-025D DEL 2-6) - kör den redan befintliga analys-/
  // persist-logiken ovan över FLERA BRF:er/dokument i en kontrollerad,
  // deterministisk körning. Ingen ny extraktionslogik (DEL 9) - endast
  // urval + orkestrering.
  // -------------------------------------------------------------------

  /**
   * DEL 2-5: löser en batchkörnings faktiska måldokument.
   * - `documentIds` (explicit): används rakt av, en per angivet dokument -
   *   ett explicit anrop är ett medvetet undantag från DEL 2:s
   *   årtalsfönster (t.ex. för regressions-/golden-körningar mot ett känt,
   *   äldre dokument), så inget filtreras bort här.
   * - `brfIds`: för VARJE BRF väljs som mest ETT dokument, via
   *   `selectAnnualReportForMainBatch()` (DEL 2/3, strikt 2025→2024→2023).
   *   En BRF utan något dokument i det fönstret hamnar i `excluded` med en
   *   förklarande orsak - aldrig en tyst utebliven rad.
   */
  async resolveBatchTargets(input: {
    brfIds?: string[];
    documentIds?: string[];
  }): Promise<{ targets: BatchTarget[]; excluded: BatchExclusion[] }> {
    const targets: BatchTarget[] = [];
    const excluded: BatchExclusion[] = [];

    if (input.documentIds && input.documentIds.length > 0) {
      const documents = await this.prisma.document.findMany({
        where: {
          id: { in: input.documentIds },
          documentType: 'ANNUAL_REPORT',
        },
        select: {
          id: true,
          title: true,
          fiscalYear: true,
          status: true,
          brfId: true,
          brf: { select: { name: true } },
        },
      });
      const foundIds = new Set(documents.map((d) => d.id));
      for (const id of input.documentIds) {
        if (!foundIds.has(id)) {
          excluded.push({
            brfId: null,
            brfName: null,
            documentId: id,
            reason:
              'Dokumentet hittades inte, eller är inte en årsredovisning.',
          });
        }
      }
      for (const doc of documents) {
        if (!['TEXT_EXTRACTED', 'INDEXED'].includes(doc.status)) {
          excluded.push({
            brfId: doc.brfId,
            brfName: doc.brf.name,
            documentId: doc.id,
            reason: `Dokumentet saknar extraherad text (status ${doc.status}) - ingen OCR körs i denna sprint (DEL 8).`,
          });
          continue;
        }
        targets.push({
          documentId: doc.id,
          documentTitle: doc.title,
          brfId: doc.brfId,
          brfName: doc.brf.name,
          fiscalYear: doc.fiscalYear,
          currency: classifyAnnualReportCurrency(doc.fiscalYear),
        });
      }
      return { targets, excluded };
    }

    const brfIds = input.brfIds ?? [];
    for (const brfId of brfIds) {
      const brf = await this.prisma.brf.findUnique({
        where: { id: brfId },
        select: { id: true, name: true },
      });
      if (!brf) {
        excluded.push({
          brfId,
          brfName: null,
          documentId: null,
          reason: 'BRF hittades inte.',
        });
        continue;
      }
      const documents = await this.prisma.document.findMany({
        where: { brfId, documentType: 'ANNUAL_REPORT' },
        select: { id: true, title: true, fiscalYear: true, status: true },
      });
      if (documents.length === 0) {
        excluded.push({
          brfId,
          brfName: brf.name,
          documentId: null,
          reason: 'Ingen årsredovisning importerad för denna BRF.',
        });
        continue;
      }

      const selected = selectAnnualReportForMainBatch(
        documents.map((d) => ({ documentId: d.id, fiscalYear: d.fiscalYear })),
      );
      if (!selected) {
        excluded.push({
          brfId,
          brfName: brf.name,
          documentId: null,
          reason:
            'Ingen årsredovisning för 2023-2025 (endast äldre/okänt årtal) - utanför huvudbatchens fönster (DEL 2).',
        });
        continue;
      }

      const doc = documents.find((d) => d.id === selected.documentId)!;
      if (!['TEXT_EXTRACTED', 'INDEXED'].includes(doc.status)) {
        excluded.push({
          brfId,
          brfName: brf.name,
          documentId: doc.id,
          reason: `Vald årsredovisning (${doc.fiscalYear}) saknar extraherad text (status ${doc.status}) - ingen OCR körs i denna sprint (DEL 8).`,
        });
        continue;
      }

      targets.push({
        documentId: doc.id,
        documentTitle: doc.title,
        brfId,
        brfName: brf.name,
        fiscalYear: doc.fiscalYear,
        currency: classifyAnnualReportCurrency(doc.fiscalYear),
      });
    }

    return { targets, excluded };
  }

  /**
   * DEL 6: den faktiska batchkörningen - idempotent (samma dedup-nyckel
   * som `persistFindingsForBrf()` per dokument, en omkörning ger 0 nya
   * rader). Kör ETT dokument i taget (aldrig hela BRF:ens historik) så en
   * batch aldrig råkar återanalysera ett redan känt, äldre dokument som
   * BRF-025B/C redan granskat (DEL 5).
   */
  async runBatch(input: {
    brfIds?: string[];
    documentIds?: string[];
  }): Promise<BatchRunResult> {
    const { targets, excluded } = await this.resolveBatchTargets(input);
    const perDocument: BatchDocumentResult[] = [];
    let totalCreated = 0;
    let totalSkippedDuplicates = 0;
    const startedAt = Date.now();

    for (const target of targets) {
      const documentStartedAt = Date.now();
      const result = await this.persistFindingsForBrf(target.brfId, [
        target.documentId,
      ]);
      perDocument.push({
        documentId: target.documentId,
        documentTitle: target.documentTitle,
        brfId: target.brfId,
        brfName: target.brfName,
        fiscalYear: target.fiscalYear,
        currency: target.currency,
        created: result.created,
        skippedDuplicates: result.skippedDuplicates,
        tookMs: Date.now() - documentStartedAt,
      });
      totalCreated += result.created;
      totalSkippedDuplicates += result.skippedDuplicates;
    }

    return {
      targets,
      excluded,
      perDocument,
      totalCreated,
      totalSkippedDuplicates,
      tookMs: Date.now() - startedAt,
    };
  }

  private async findExistingSupplierByName(name: string) {
    return this.prisma.supplier.findFirst({
      where: {
        OR: [
          { name: { equals: name, mode: 'insensitive' } },
          {
            aliases: { some: { alias: { equals: name, mode: 'insensitive' } } },
          },
        ],
      },
    });
  }

  // -------------------------------------------------------------------
  // Matchning mot befintlig tjänst (BRF-025C DEL 2-9) - read-only, föreslår
  // ENDAST. Kopplar ALDRIG något automatiskt (DEL 4).
  // -------------------------------------------------------------------

  /**
   * DEL 2: samtliga BRF:ens `AgreementService`-kandidater för detta fynd,
   * starkast först. Utesluter alltid en KÄND, motstridig tjänstetyp.
   */
  async getMatchCandidates(
    findingId: string,
  ): Promise<ServiceMatchCandidate[]> {
    const finding = await this.prisma.extractedFinding.findUnique({
      where: { id: findingId },
      include: {
        identifiedSupplier: { select: { id: true, name: true } },
        documentText: {
          select: { document: { select: { fiscalYear: true } } },
        },
      },
    });
    if (!finding)
      throw new NotFoundException(`Fynd med id ${findingId} hittades inte.`);

    const services = await this.prisma.agreementService.findMany({
      where: { agreement: { brfId: finding.brfId } },
      select: {
        id: true,
        agreementId: true,
        serviceType: true,
        supplierId: true,
        validFrom: true,
        validTo: true,
        supplier: { select: { name: true } },
      },
    });
    const matchable: MatchableService[] = services.map((s) => ({
      id: s.id,
      agreementId: s.agreementId,
      serviceType: s.serviceType,
      supplierId: s.supplierId,
      supplierName: s.supplier?.name ?? null,
      validFrom: s.validFrom,
      validTo: s.validTo,
    }));

    const proposedFields = finding.proposedFields as Record<string, unknown>;
    const input = matchInputFromProposedFields(
      {
        serviceType: proposedFields?.serviceType as
          'BROADBAND' | 'TV' | undefined,
        supplierNameCandidate: proposedFields?.supplierNameCandidate as
          string | undefined,
      },
      finding.identifiedSupplier?.id ?? null,
      finding.identifiedSupplier?.name ?? null,
      finding.documentText.document.fiscalYear,
    );
    return findMatchCandidates(input, matchable);
  }

  private async loadComparableService(agreementServiceId: string) {
    const service = await this.prisma.agreementService.findUnique({
      where: { id: agreementServiceId },
      include: COMPARABLE_SERVICE_INCLUDE,
    });
    if (!service)
      throw new NotFoundException(
        `Tjänst med id ${agreementServiceId} hittades inte.`,
      );
    return service;
  }

  /**
   * DEL 8/9/10/11: den delade jämförelsemotorn - används BÅDE av den
   * read-only granskningsvyn (`compareFieldsForExistingService`) OCH av
   * `approveFinding()`s gate (samma regler måste gälla på båda ställena,
   * annars kan UI visa "säkert" medan skrivningen ändå blockeras, eller
   * tvärtom). `fieldsInApprovedNamespace` MÅSTE redan använda samma
   * nycklar som `ApprovedFieldsDto` (t.ex. "supplierName", inte
   * "supplierNameCandidate") - anroparen ansvarar för den översättningen.
   * Läser huvudkolumnen som "vad vi har nu" och den senaste icke-
   * retraherade evidensen för samma fält som "hur säkra vi är på det" -
   * se CLAUDE.md §12.
   */
  private buildComparisonRows(
    fieldsInApprovedNamespace: Record<string, ComparableValue | undefined>,
    newSourceFiscalYear: number | null,
    service: ComparableService,
  ): FieldComparisonRow[] {
    const existingValueByField: Record<string, ComparableValue | null> = {
      supplierName: service.supplier?.name ?? null,
      speedDownMbps: service.speedDownMbps ?? null,
      speedUpMbps: service.speedUpMbps ?? null,
      groupAgreement: service.groupAgreement ?? null,
      includedInFee: service.includedInFee ?? null,
      fiberToProperty: service.fiberToProperty ?? null,
      openNetwork: service.openNetwork ?? null,
      networkOwnerName: service.networkOwner?.name ?? null,
      communicationsOperatorName: service.communicationsOperator?.name ?? null,
      tvPackageName: service.tvPackageName ?? null,
      tvBoxCount: service.tvBoxCount ?? null,
    };

    const rows: FieldComparisonRow[] = [];
    for (const [approvedKey, { fieldName, label }] of Object.entries(
      COMPARABLE_FIELD_MAP,
    )) {
      const proposedValue = fieldsInApprovedNamespace[approvedKey];
      if (proposedValue === undefined || proposedValue === null) continue; // DEL 6: visa inte fält som fyndet inte ens föreslår/granskaren inte kryssat i.

      const latestEvidence = service.fieldEvidence.find(
        (e) => e.fieldName === fieldName,
      );
      const status = compareField({
        existingValue: existingValueByField[approvedKey],
        existingDataQuality: latestEvidence?.dataQuality ?? null,
        existingSourceFiscalYear:
          latestEvidence?.sourceReference.source.document?.fiscalYear ?? null,
        proposedValue,
        newSourceFiscalYear,
      });
      rows.push({
        field: approvedKey,
        label,
        existingValue: existingValueByField[approvedKey],
        existingDataQuality: latestEvidence?.dataQuality ?? null,
        proposedValue,
        status,
        requiresConfirmation: fieldComparisonRequiresConfirmation(status),
      });
    }
    return rows;
  }

  /**
   * DEL 8/9: fält-för-fält-jämförelse mellan fyndets FÖRESLAGNA värden
   * (allt `proposeStructuredFields()` hittade, inte bara det granskaren
   * ännu kryssat i) och EN specifik, redan befintlig tjänst - grunden för
   * granskningsvyns jämförelsevy INNAN något godkänns.
   */
  async compareFieldsForExistingService(
    findingId: string,
    agreementServiceId: string,
  ): Promise<FieldComparisonRow[]> {
    const finding = await this.prisma.extractedFinding.findUnique({
      where: { id: findingId },
      include: {
        documentText: {
          select: { document: { select: { fiscalYear: true } } },
        },
      },
    });
    if (!finding)
      throw new NotFoundException(`Fynd med id ${findingId} hittades inte.`);

    const service = await this.loadComparableService(agreementServiceId);

    const proposedFields = finding.proposedFields as Record<
      string,
      ComparableValue | undefined
    >;
    return this.buildComparisonRows(
      this.translateProposedFieldsToApprovedNamespace(proposedFields),
      finding.documentText.document.fiscalYear,
      service,
    );
  }

  /** DEL 9: översätter extraktionens råa "*Candidate"-nycklar till samma namnrymd som ApprovedFieldsDto (se buildComparisonRows-kommentaren). Delad av compareFieldsForExistingService och listFindings matchState-beräkning (DEL 21). */
  private translateProposedFieldsToApprovedNamespace(
    proposedFields: Record<string, ComparableValue | undefined>,
  ): Record<string, ComparableValue | undefined> {
    return {
      ...proposedFields,
      supplierName: proposedFields?.supplierNameCandidate,
      networkOwnerName: proposedFields?.networkOwnerNameCandidate,
      communicationsOperatorName:
        proposedFields?.communicationsOperatorNameCandidate,
    };
  }

  // -------------------------------------------------------------------
  // Granskning (DEL 22)
  // -------------------------------------------------------------------

  /**
   * BRF-025D DEL 21: ett billigt, läsvänligt sammandrag av
   * `getMatchCandidates()`/`buildComparisonRows()` (BRF-025C, återanvända
   * OFÖRÄNDRADE - ingen ny matchningslogik) för granskningslistan, INNAN
   * granskaren öppnat ett enskilt fynd. Kopplar ALDRIG något - rent
   * informativt (DEL 21: "Ingen automatisk koppling").
   */
  private async computeMatchState(finding: {
    brfId: string;
    identifiedSupplier: { id: string; name: string } | null;
    proposedFields: Prisma.JsonValue;
    documentText: { document: { fiscalYear: number | null } };
  }): Promise<{ state: MatchState; strongestCandidateId: string | null }> {
    const services = await this.prisma.agreementService.findMany({
      where: { agreement: { brfId: finding.brfId } },
      select: {
        id: true,
        agreementId: true,
        serviceType: true,
        supplierId: true,
        validFrom: true,
        validTo: true,
        supplier: { select: { name: true } },
      },
    });
    if (services.length === 0) {
      return { state: 'INGEN_TJANST', strongestCandidateId: null };
    }

    const matchable: MatchableService[] = services.map((s) => ({
      id: s.id,
      agreementId: s.agreementId,
      serviceType: s.serviceType,
      supplierId: s.supplierId,
      supplierName: s.supplier?.name ?? null,
      validFrom: s.validFrom,
      validTo: s.validTo,
    }));

    const proposedFields = finding.proposedFields as Record<string, unknown>;
    const input = matchInputFromProposedFields(
      {
        serviceType: proposedFields?.serviceType as
          'BROADBAND' | 'TV' | undefined,
        supplierNameCandidate: proposedFields?.supplierNameCandidate as
          string | undefined,
      },
      finding.identifiedSupplier?.id ?? null,
      finding.identifiedSupplier?.name ?? null,
      finding.documentText.document.fiscalYear,
    );
    const candidates = findMatchCandidates(input, matchable);
    if (candidates.length === 0) {
      return { state: 'INGEN_TJANST', strongestCandidateId: null };
    }

    const top = candidates[0];
    if (top.strength === 'EXACT') {
      return {
        state: 'SAMMA_LEVERANTOR_TYP',
        strongestCandidateId: top.agreementServiceId,
      };
    }

    const service = await this.loadComparableService(top.agreementServiceId);
    const rows = this.buildComparisonRows(
      this.translateProposedFieldsToApprovedNamespace(
        proposedFields as Record<string, ComparableValue | undefined>,
      ),
      finding.documentText.document.fiscalYear,
      service,
    );
    const hasConflict = rows.some(
      (r) =>
        r.status === 'KONFLIKT' ||
        r.status === 'SVAGARE_EVIDENS' ||
        r.status === 'STARKARE_NYARE_EVIDENS',
    );
    return {
      state: hasConflict ? 'KONFLIKT' : 'MOJLIG_MATCH',
      strongestCandidateId: top.agreementServiceId,
    };
  }

  /** BRF-025D DEL 10/11: antal FAKTISKT föreslagna strukturerade fält (exkl. metanycklarna `signals`/`matchedKeywords`) - "strukturerbarhet" i DEL 20:s reviewprioritering. */
  private structuringDegree(proposedFields: Prisma.JsonValue): number {
    if (typeof proposedFields !== 'object' || proposedFields === null) return 0;
    return Object.entries(proposedFields as Record<string, unknown>).filter(
      ([key, value]) =>
        key !== 'signals' &&
        key !== 'matchedKeywords' &&
        value !== undefined &&
        value !== null,
    ).length;
  }

  /** BRF-025D DEL 20: 2025 → 2024 → 2023 → (UNKNOWN) → historisk sist, sedan högre struktureringsgrad först. */
  private currencyRank(currency: AnnualReportCurrency): number {
    switch (currency) {
      case 'CURRENT_PRIORITY':
        return 0;
      case 'RECENT':
        return 1;
      case 'UNKNOWN':
        return 2;
      case 'HISTORICAL':
        return 3;
    }
  }

  async listFindings(query: {
    brfId?: string;
    status?: VerificationStatus;
    findingType?: FindingType;
  }) {
    const findings = await this.prisma.extractedFinding.findMany({
      where: {
        brfId: query.brfId,
        verificationStatus: query.status,
        // BRF-116 (UX-audit P0): granskningskön för TV & bredband får ENDAST
        // innehålla TV-/bredbandsfynd. Utan typfilter listades samtliga
        // ExtractedFinding-typer (nyckeltal, styrelse, lån ...) som "TV &
        // bredband-fynd" - 3 022 rader i stället för de faktiska.
        findingType: query.findingType ?? {
          in: [...TV_BROADBAND_FINDING_TYPES],
        },
      },
      include: {
        brf: { select: { id: true, name: true } },
        identifiedSupplier: { select: { id: true, name: true } },
        documentText: {
          select: {
            pageNumber: true,
            document: { select: { id: true, title: true, fiscalYear: true } },
          },
        },
        sourceReference: { select: { pageNumber: true, excerpt: true } },
        linkedAgreementService: {
          select: { id: true, agreementId: true, serviceType: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const responses = await Promise.all(
      findings.map(async (f) => {
        const base = this.toFindingResponse(f);
        // DEL 21: matchState är endast meningsfullt för fynd som
        // fortfarande väntar på ett granskningsbeslut - ett redan
        // godkänt/avvisat fynd har antingen redan en linkedAgreementService
        // eller är stängt, och behöver ingen ny beräkning.
        const matchState =
          f.verificationStatus === 'UNVERIFIED'
            ? await this.computeMatchState(f)
            : null;
        return {
          ...base,
          matchState: matchState?.state ?? null,
          structuringDegree: this.structuringDegree(f.proposedFields),
        };
      }),
    );

    // DEL 20: 2025 → 2024 → 2023 → högre struktureringsgrad → historisk
    // sist. Skiljer INTE 2024 från 2023 via currencyRank ensam (båda är
    // RECENT) - därför fiscalYear DESC som andra nyckel innan
    // struktureringsgraden. createdAt DESC är en sista, stabil
    // tiebreaker (bevarar tidigare beteende vid fullständigt lika rader).
    responses.sort((a, b) => {
      const currencyDiff =
        this.currencyRank(a.currency) - this.currencyRank(b.currency);
      if (currencyDiff !== 0) return currencyDiff;
      const yearDiff =
        (b.document.fiscalYear ?? 0) - (a.document.fiscalYear ?? 0);
      if (yearDiff !== 0) return yearDiff;
      const structuringDiff = b.structuringDegree - a.structuringDegree;
      if (structuringDiff !== 0) return structuringDiff;
      return b.createdAt.getTime() - a.createdAt.getTime();
    });

    return responses;
  }

  async findOne(id: string) {
    const finding = await this.prisma.extractedFinding.findUnique({
      where: { id },
      include: {
        brf: { select: { id: true, name: true } },
        identifiedSupplier: { select: { id: true, name: true } },
        documentText: {
          select: {
            pageNumber: true,
            document: { select: { id: true, title: true, fiscalYear: true } },
          },
        },
        sourceReference: { select: { pageNumber: true, excerpt: true } },
        linkedAgreementService: {
          select: { id: true, agreementId: true, serviceType: true },
        },
      },
    });
    if (!finding)
      throw new NotFoundException(`Fynd med id ${id} hittades inte.`);
    return this.toFindingResponse(finding);
  }

  private toFindingResponse(
    finding: Prisma.ExtractedFindingGetPayload<{
      include: {
        brf: { select: { id: true; name: true } };
        identifiedSupplier: { select: { id: true; name: true } };
        documentText: {
          select: {
            pageNumber: true;
            document: { select: { id: true; title: true; fiscalYear: true } };
          };
        };
        sourceReference: { select: { pageNumber: true; excerpt: true } };
        linkedAgreementService: {
          select: { id: true; agreementId: true; serviceType: true };
        };
      };
    }>,
  ) {
    return {
      id: finding.id,
      brf: finding.brf,
      findingType: finding.findingType,
      proposedFields: finding.proposedFields,
      identifiedSupplier: finding.identifiedSupplier,
      verificationStatus: finding.verificationStatus,
      verifiedAt: finding.verifiedAt,
      document: finding.documentText.document,
      pageNumber:
        finding.sourceReference.pageNumber ?? finding.documentText.pageNumber,
      excerpt: finding.sourceReference.excerpt,
      currency: classifyAnnualReportCurrency(
        finding.documentText.document.fiscalYear,
      ),
      linkedAgreementService: finding.linkedAgreementService,
      createdAt: finding.createdAt,
    };
  }

  // -------------------------------------------------------------------
  // Avvisning (DEL 22/23)
  // -------------------------------------------------------------------

  async rejectFinding(id: string) {
    const finding = await this.prisma.extractedFinding.findUnique({
      where: { id },
    });
    if (!finding)
      throw new NotFoundException(`Fynd med id ${id} hittades inte.`);
    await this.prisma.extractedFinding.update({
      where: { id },
      data: { verificationStatus: 'REJECTED', verifiedAt: new Date() },
    });
    return this.findOne(id);
  }

  // -------------------------------------------------------------------
  // Godkännande (DEL 24-26) - återanvänder AgreementsService/SupplierService
  // OFÖRÄNDRADE, skapar ALDRIG Agreement/AgreementService/PriceRecord
  // direkt här.
  // -------------------------------------------------------------------

  async approveFinding(id: string, dto: ApproveFindingDto) {
    const finding = await this.prisma.extractedFinding.findUnique({
      where: { id },
      include: {
        documentText: {
          select: {
            pageNumber: true,
            documentId: true,
            document: { select: { fiscalYear: true } },
          },
        },
        sourceReference: { select: { excerpt: true, pageNumber: true } },
      },
    });
    if (!finding)
      throw new NotFoundException(`Fynd med id ${id} hittades inte.`);

    const brfId = finding.brfId;
    const source = {
      documentId: finding.documentText.documentId,
      pageNumber:
        finding.sourceReference.pageNumber ?? finding.documentText.pageNumber,
      excerpt: finding.sourceReference.excerpt ?? undefined,
      // DEL 18: mänskligt godkänd men fortfarande AI-extraherad - INFERRED,
      // aldrig VERIFIED enbart genom detta godkännande (se
      // docs/ARCHITECTURE.md "DataQuality är redan verifieringsmekanismen").
      dataQuality: DataQuality.INFERRED,
    };

    // DEL 24: undersök först om ett relevant Agreement redan finns.
    let agreementId = dto.agreementId;
    if (!agreementId) {
      const existingAgreement = await this.prisma.agreement.findFirst({
        where: { brfId },
        orderBy: { createdAt: 'asc' },
      });
      agreementId = existingAgreement?.id;
    }

    const fieldOutcomes: Array<{
      field: string;
      status: string;
      written: boolean;
    }> = [];
    let agreementServiceId = dto.existingAgreementServiceId;

    if (agreementServiceId) {
      // -----------------------------------------------------------------
      // DEL 8-14/20: koppla till EN BEFINTLIG tjänst - varje godkänt fält
      // körs genom samma jämförelsemotor som granskningsvyn redan visat
      // (DEL 8/9), och ENDAST NYTT_FÄLT/SAMMA_VÄRDE/uttryckligen bekräftad
      // konflikt får faktiskt skriva något.
      // -----------------------------------------------------------------
      const service = await this.loadComparableService(agreementServiceId);
      const approvedAsRecord = dto.approvedFields as unknown as Record<
        string,
        ComparableValue | undefined
      >;
      const comparisons = this.buildComparisonRows(
        approvedAsRecord,
        finding.documentText.document.fiscalYear,
        service,
      );
      const confirmed = new Set(dto.confirmedConflictFields ?? []);

      const updateDto: Record<string, unknown> = {};
      const corroborations: Array<{ field: string; row: FieldComparisonRow }> =
        [];

      for (const row of comparisons) {
        if (row.status === 'SAMMA_VARDE') {
          corroborations.push({ field: row.field, row });
          fieldOutcomes.push({
            field: row.field,
            status: row.status,
            written: true,
          });
          continue;
        }
        const mayWrite = row.status === 'NYTT_FALT' || confirmed.has(row.field);
        if (!mayWrite) {
          // DEL 10: default är "behåll befintligt" - fältet hoppas tyst
          // över (inte ett fel), men redovisas i svaret för transparens.
          fieldOutcomes.push({
            field: row.field,
            status: row.status,
            written: false,
          });
          continue;
        }
        updateDto[row.field] = row.proposedValue;
        fieldOutcomes.push({
          field: row.field,
          status: row.status,
          written: true,
        });
      }

      // DEL 19/26: leverantörsnamn löses till ID FÖRST HÄR, ENDAST för
      // fält som faktiskt ska skrivas/korroboreras - en avvisad/oskriven
      // konflikt skapar aldrig en oanvänd Supplier-rad.
      const fieldsNeedingSupplierResolution = new Set([
        ...Object.keys(updateDto),
        ...corroborations.map((c) => c.field),
      ]);
      const supplierIdByField = await this.resolveSupplierNameFields(
        dto.approvedFields,
        fieldsNeedingSupplierResolution,
      );

      const narrowUpdate: Record<string, unknown> = { source };
      for (const [field, value] of Object.entries(updateDto)) {
        if (field === 'supplierName')
          narrowUpdate.supplierId = supplierIdByField.supplierName;
        else if (field === 'networkOwnerName')
          narrowUpdate.networkOwnerId = supplierIdByField.networkOwnerName;
        else if (field === 'communicationsOperatorName')
          narrowUpdate.communicationsOperatorId =
            supplierIdByField.communicationsOperatorName;
        else narrowUpdate[field] = value;
      }
      if (Object.keys(narrowUpdate).length > 1) {
        await this.agreementsService.updateService(
          agreementServiceId,
          narrowUpdate,
        );
      }

      for (const { field } of corroborations) {
        const entry = this.buildServiceFieldEntry(
          field,
          dto.approvedFields as unknown as Record<string, ComparableValue>,
          supplierIdByField,
        );
        if (entry) {
          await this.agreementsService.addCorroboratingServiceFieldEvidence(
            agreementServiceId,
            entry,
            source,
          );
        }
      }
    } else {
      // -----------------------------------------------------------------
      // DEL 17/18: SKAPA NY tjänst - duplicate guard mot en redan EXACT
      // matchande befintlig tjänst (kräver explicit bekräftelse för att
      // ändå fortsätta, DEL 17s tredje klausul).
      // -----------------------------------------------------------------
      if (!dto.confirmDuplicateCreate) {
        const candidates = await this.getMatchCandidates(id);
        const exactMatch = candidates.find((c) => c.strength === 'EXACT');
        if (exactMatch) {
          throw new BadRequestException(
            `En redan befintlig tjänst (id ${exactMatch.agreementServiceId}) matchar troligen exakt samma tjänst - koppla till den istället, eller skicka confirmDuplicateCreate=true om detta uttryckligen ska bli en ny, separat tjänst.`,
          );
        }
      }
      if (!dto.validFrom) {
        throw new BadRequestException(
          // BRF-025B DEL 15: en NY tjänst kräver ett explicit, mänskligt
          // bekräftat startdatum - systemet gissar aldrig "idag".
          'validFrom krävs för att skapa en ny AgreementService (gissas aldrig automatiskt).',
        );
      }
      if (!dto.approvedFields.serviceType) {
        throw new BadRequestException(
          'serviceType (BROADBAND/TV) krävs för att skapa en ny AgreementService.',
        );
      }
      if (!agreementId) {
        const created = await this.agreementsService.create(brfId, {
          name: 'TV/bredband (från årsredovisning)',
        });
        agreementId = created.id;
      }

      // DEL 26: leverantör löses/skapas FÖRST HÄR, aldrig i extraktionen.
      let supplierId: string | undefined;
      if (dto.approvedFields.supplierName) {
        const supplier = await this.supplierService.findOrCreate({
          name: dto.approvedFields.supplierName,
        });
        supplierId = supplier.id;
      }
      let networkOwnerId: string | undefined;
      if (dto.approvedFields.networkOwnerName) {
        const owner = await this.supplierService.findOrCreate({
          name: dto.approvedFields.networkOwnerName,
        });
        networkOwnerId = owner.id;
      }
      let communicationsOperatorId: string | undefined;
      if (dto.approvedFields.communicationsOperatorName) {
        const ko = await this.supplierService.findOrCreate({
          name: dto.approvedFields.communicationsOperatorName,
        });
        communicationsOperatorId = ko.id;
      }

      await this.agreementsService.createService(agreementId, {
        serviceType: dto.approvedFields.serviceType,
        supplierId,
        validFrom: dto.validFrom,
        validTo: dto.approvedFields.validTo,
        speedDownMbps: dto.approvedFields.speedDownMbps,
        speedUpMbps: dto.approvedFields.speedUpMbps,
        groupAgreement: dto.approvedFields.groupAgreement,
        includedInFee: dto.approvedFields.includedInFee,
        fiberToProperty: dto.approvedFields.fiberToProperty,
        openNetwork: dto.approvedFields.openNetwork,
        networkOwnerId,
        communicationsOperatorId,
        tvPackageName: dto.approvedFields.tvPackageName,
        tvBoxCount: dto.approvedFields.tvBoxCount,
        notes: `Skapad från granskat TV-/bredbandsfynd (${id}).`,
        source,
      });
      // AgreementsService.createService() returnerar HELA avtalet (utan
      // per-tjänst createdAt i den mappade formen) - hämta den FAKTISKT
      // nyskapade raden direkt (agreementId+serviceType+nyast skapad är
      // entydigt inom denna transaktion).
      const newestService = await this.prisma.agreementService.findFirst({
        where: { agreementId, serviceType: dto.approvedFields.serviceType },
        orderBy: { createdAt: 'desc' },
      });
      agreementServiceId = newestService?.id;
    }

    // DEL 11/12/36: pris skrivs UTESLUTANDE vid explicit bekräftelse.
    if (dto.approvedPrice && agreementServiceId) {
      await this.agreementsService.addPriceToService(agreementServiceId, {
        amount: dto.approvedPrice.amount,
        unit: dto.approvedPrice.unit,
        dataQuality: DataQuality.INFERRED,
        source,
      });
    }

    await this.prisma.extractedFinding.update({
      where: { id },
      data: {
        verificationStatus: 'VERIFIED',
        verifiedAt: new Date(),
        linkedAgreementId: agreementId,
        linkedAgreementServiceId: agreementServiceId ?? null,
      },
    });

    return { ...(await this.findOne(id)), fieldOutcomes };
  }

  /** DEL 19/26: löser leverantörsnamn->ID via findOrCreate, ENDAST för de fält som anropat oss faktiskt behöver (aldrig för avvisade/oskrivna konfliktfält - se approveFinding). */
  private async resolveSupplierNameFields(
    approvedFields: ApproveFindingDto['approvedFields'],
    fieldsToResolve: Set<string>,
  ): Promise<Record<string, string | undefined>> {
    const result: Record<string, string | undefined> = {};
    if (fieldsToResolve.has('supplierName') && approvedFields.supplierName) {
      result.supplierName = (
        await this.supplierService.findOrCreate({
          name: approvedFields.supplierName,
        })
      ).id;
    }
    if (
      fieldsToResolve.has('networkOwnerName') &&
      approvedFields.networkOwnerName
    ) {
      result.networkOwnerName = (
        await this.supplierService.findOrCreate({
          name: approvedFields.networkOwnerName,
        })
      ).id;
    }
    if (
      fieldsToResolve.has('communicationsOperatorName') &&
      approvedFields.communicationsOperatorName
    ) {
      result.communicationsOperatorName = (
        await this.supplierService.findOrCreate({
          name: approvedFields.communicationsOperatorName,
        })
      ).id;
    }
    return result;
  }

  /** DEL 12/20: bygger en enskild evidensrad för korroborering (SAMMA_VÄRDE-fall) - se addCorroboratingServiceFieldEvidence. */
  private buildServiceFieldEntry(
    field: string,
    approvedFields: Record<string, ComparableValue>,
    supplierIdByField: Record<string, string | undefined>,
  ): { fieldName: AgreementServiceFieldName } & Record<string, unknown> {
    const meta = COMPARABLE_FIELD_MAP[field];
    const isSupplierField = [
      'supplierName',
      'networkOwnerName',
      'communicationsOperatorName',
    ].includes(field);
    if (isSupplierField) {
      return {
        fieldName: meta.fieldName,
        valueSupplierId: supplierIdByField[field] ?? null,
      };
    }
    const value = approvedFields[field];
    if (typeof value === 'boolean')
      return { fieldName: meta.fieldName, valueBool: value };
    if (typeof value === 'number')
      return { fieldName: meta.fieldName, valueInt: value };
    return { fieldName: meta.fieldName, valueText: String(value) };
  }
}
