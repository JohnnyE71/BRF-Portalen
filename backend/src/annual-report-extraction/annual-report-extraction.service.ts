import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { FindingType, Prisma } from '../../generated/prisma/client';
import {
  extractPropertyFacts,
  extractPropertyDesignations,
  hasAnyPropertyFact,
  PropertyFactsResult,
} from './property-facts-extractor';
import {
  extractKeyMetrics,
  hasAnyKeyMetric,
  KeyMetricsResult,
} from './key-metrics-extractor';
import {
  extractLoanDebt,
  hasAnyLoanFact,
  LoanDebtResult,
} from './loan-extractor';
import {
  computeDerivedSavingsPerSqm,
  DerivedSavingsResult,
  extractDepreciationKr,
  extractExpensedPlannedMaintenanceKr,
} from './derived-savings';
import {
  extractManagementCompanyMentions,
  ManagementCompanyProposedFields,
} from './management-company-extractor';

export interface AnnualReportExtractionSummary {
  documentId: string;
  created: number;
  skippedDuplicates: number;
  pagesAnalyzed: number;
}

const SNIPPET_LENGTH = 400;

/** Kort, verklig kontext för mänsklig granskning - ankrat på det första kända nyckelordet för fyndtypen. ALDRIG hela sidan (för brusigt att granska). */
function snippetAround(text: string, anchors: string[]): string {
  for (const anchor of anchors) {
    const idx = text.toLowerCase().indexOf(anchor.toLowerCase());
    if (idx >= 0) {
      const start = Math.max(0, idx - 20);
      const end = Math.min(text.length, start + SNIPPET_LENGTH);
      return `${start > 0 ? '…' : ''}${text.slice(start, end).trim()}${end < text.length ? '…' : ''}`;
    }
  }
  return text.slice(0, SNIPPET_LENGTH);
}

/**
 * BRF-038 DEL C.9: dedup-"kind" (den tredje delen av persistFinding()s
 * nyckel `${findingType}::${pageNumber}::${kind}`) MÅSTE kunna
 * återskapas IDENTISKT både när ett fynd just skapas och när en senare
 * körning läser in redan lagrade fynd för idempotenskontroll - annars
 * bryts idempotensen (samma fynd skulle antingen skapas dubbelt eller
 * kollidera fel med ett annat). Delad mellan bägge ställena av just den
 * anledningen. DERIVED (BRF-035) och PROPERTY_DESIGNATION:<beteckning>
 * (BRF-038 DEL C - en EXTRA fastighetsfinding för föreningens 2:a, 3:e...
 * fastighet) känns båda igen på FORMEN av redan lagrad proposedFields,
 * utan att behöva en separat lagrad "kind"-kolumn.
 */
function computeDedupKind(
  findingType: FindingType,
  proposedFields: Record<string, unknown> | null,
): string {
  if (!proposedFields) return 'EXPLICIT';
  if (proposedFields.derived === true) return 'DERIVED';
  if (
    findingType === FindingType.PROPERTY_FACTS_MENTION &&
    proposedFields.additionalDesignation === true &&
    typeof proposedFields.propertyDesignation === 'string'
  ) {
    return `PROPERTY_DESIGNATION:${proposedFields.propertyDesignation}`;
  }
  // BRF-041A: en sida kan nämna FLERA (leverantör, typ)-par (DEL 5) - samma
  // princip som PROPERTY_DESIGNATION ovan, nyckeln MÅSTE kunna
  // återskapas identiskt både vid skapande och vid en senare körnings
  // existingKeys-återuppbyggnad.
  if (
    findingType === FindingType.MANAGEMENT_COMPANY_MENTION &&
    typeof proposedFields.normalizedName === 'string' &&
    typeof proposedFields.managementType === 'string'
  ) {
    return `MANAGEMENT_COMPANY:${proposedFields.normalizedName}:${proposedFields.managementType}`;
  }
  return 'EXPLICIT';
}

/**
 * BRF-034: orkestrerar strukturerad dataextraktion (basfakta/ekonomiska
 * nyckeltal/lån) från redan importerad DocumentText - EXAKT samma mönster
 * som BRF-025B:s TvBroadbandExtractionService (Source→SourceReference→
 * ExtractedFinding i en transaktion, dedup mot findingType+sida, 0
 * Brf/Agreement/PriceRecord/Supplier skrivs här). Read-only mot
 * dokumentet/originalfilen - läser bara redan extraherad text.
 */
@Injectable()
export class AnnualReportExtractionService {
  private readonly logger = new Logger(AnnualReportExtractionService.name);

  constructor(private readonly prisma: PrismaService) {}

  async analyzeAndPersist(
    documentId: string,
  ): Promise<AnnualReportExtractionSummary> {
    const document = await this.prisma.document.findUnique({
      where: { id: documentId },
      select: { id: true, brfId: true },
    });
    if (!document) {
      throw new NotFoundException(
        `Document med id ${documentId} hittades inte.`,
      );
    }

    const pages = await this.prisma.documentText.findMany({
      where: { documentId },
      orderBy: { pageNumber: 'asc' },
      select: { id: true, pageNumber: true, rawText: true },
    });

    const existing = await this.prisma.extractedFinding.findMany({
      where: {
        documentText: { documentId },
        findingType: {
          in: [
            FindingType.PROPERTY_FACTS_MENTION,
            FindingType.KEY_METRICS_MENTION,
            FindingType.LOAN_DEBT_MENTION,
            FindingType.MANAGEMENT_COMPANY_MENTION,
          ],
        },
      },
      select: {
        findingType: true,
        proposedFields: true,
        documentText: { select: { pageNumber: true } },
      },
    });
    const existingKeys = new Set(
      existing.map((f) => {
        const kind = computeDedupKind(
          f.findingType,
          f.proposedFields as Record<string, unknown> | null,
        );
        return `${f.findingType}::${f.documentText.pageNumber}::${kind}`;
      }),
    );

    let created = 0;
    let skippedDuplicates = 0;

    // BRF-035 DEL 6-8: DERIVED sparande/m² kombinerar termer som ofta
    // kommer från OLIKA sidor i samma dokument (t.ex. "totalyta" i
    // fastighetsavsnittet, "resultat" i flerårsöversikten, "avskrivningar"
    // i en fristående mening i förvaltningsberättelsen) - ackumuleras
    // därför över HELA dokumentet, första träff per term vinner, istället
    // för att beräknas per sida. Anropas EFTER sidloopen.
    let derivedResultAfterFinancialItemsKr: number | undefined;
    let derivedTotalAreaSqm: number | undefined;
    let derivedDepreciationKr: number | undefined;
    let derivedExpensedMaintenanceKr: number | undefined;
    let anchorPageForDerived: { id: string; pageNumber: number } | undefined;

    for (const page of pages) {
      const property = extractPropertyFacts(page.rawText);
      const metrics = extractKeyMetrics(page.rawText);
      const loans = extractLoanDebt(page.rawText);

      if (
        derivedResultAfterFinancialItemsKr === undefined &&
        metrics.resultAfterFinancialItemsKr !== undefined
      ) {
        derivedResultAfterFinancialItemsKr =
          metrics.resultAfterFinancialItemsKr;
        anchorPageForDerived ??= { id: page.id, pageNumber: page.pageNumber };
      }
      if (
        derivedTotalAreaSqm === undefined &&
        property.totalAreaSqm !== undefined
      ) {
        derivedTotalAreaSqm = property.totalAreaSqm;
      }
      if (derivedDepreciationKr === undefined) {
        derivedDepreciationKr = extractDepreciationKr(page.rawText);
      }
      if (derivedExpensedMaintenanceKr === undefined) {
        derivedExpensedMaintenanceKr = extractExpensedPlannedMaintenanceKr(
          page.rawText,
        );
      }

      if (hasAnyPropertyFact(property)) {
        const outcome = await this.persistFinding(
          document.id,
          document.brfId,
          page.id,
          page.pageNumber,
          FindingType.PROPERTY_FACTS_MENTION,
          property,
          snippetAround(page.rawText, [
            'Fastighetsbeteckning',
            'Föreningen har',
          ]),
          existingKeys,
        );
        if (outcome === 'CREATED') created++;
        else skippedDuplicates++;

        // BRF-038 DEL C/D: en förening kan äga FLERA fastigheter (27/61
        // redan importerade dokument, 18 unika BRF:er - se
        // extractPropertyDesignations()s dokumentation). `property.
        // propertyDesignation` ovan är fortsatt ALLTID bara den FÖRSTA
        // (oförändrat beteende) - här skapas en EGEN, minimal finding
        // PER YTTERLIGARE beteckning (index 1+), med EGEN, till just den
        // beteckningen ankrad excerpt - aldrig hopslaget till en sträng,
        // aldrig tyst bortvald.
        const allDesignations = extractPropertyDesignations(page.rawText);
        for (const extraDesignation of allDesignations.slice(1)) {
          const extraOutcome = await this.persistFinding(
            document.id,
            document.brfId,
            page.id,
            page.pageNumber,
            FindingType.PROPERTY_FACTS_MENTION,
            {
              propertyDesignation: extraDesignation,
              additionalDesignation: true,
            },
            snippetAround(page.rawText, [extraDesignation]),
            existingKeys,
            `PROPERTY_DESIGNATION:${extraDesignation}`,
          );
          if (extraOutcome === 'CREATED') created++;
          else skippedDuplicates++;
        }
      }
      if (hasAnyKeyMetric(metrics)) {
        const outcome = await this.persistFinding(
          document.id,
          document.brfId,
          page.id,
          page.pageNumber,
          FindingType.KEY_METRICS_MENTION,
          metrics,
          snippetAround(page.rawText, [
            'Flerårsöversikt',
            'NYCKELTAL',
            'flerårsöversikt',
          ]),
          existingKeys,
        );
        if (outcome === 'CREATED') created++;
        else skippedDuplicates++;
      }
      if (hasAnyLoanFact(loans)) {
        const outcome = await this.persistFinding(
          document.id,
          document.brfId,
          page.id,
          page.pageNumber,
          FindingType.LOAN_DEBT_MENTION,
          loans,
          snippetAround(page.rawText, ['kreditinstitut']),
          existingKeys,
        );
        if (outcome === 'CREATED') created++;
        else skippedDuplicates++;
      }

      // BRF-041A: en sida kan nämna FLERA distinkta (leverantör, typ)-par
      // (DEL 5, t.ex. Nabo=teknisk + Riksbyggen=ekonomisk) - EN egen
      // finding per par, aldrig hopslaget till en sträng.
      for (const mention of extractManagementCompanyMentions(page.rawText)) {
        const identifiedManagingAgent =
          await this.findExistingManagingAgentByName(mention.normalizedName);
        const outcome = await this.persistFinding(
          document.id,
          document.brfId,
          page.id,
          page.pageNumber,
          FindingType.MANAGEMENT_COMPANY_MENTION,
          {
            providerNameRaw: mention.providerNameRaw,
            normalizedName: mention.normalizedName,
            managementType: mention.managementType,
            sourcePattern: mention.sourcePattern,
          },
          snippetAround(page.rawText, [mention.providerNameRaw]),
          existingKeys,
          `MANAGEMENT_COMPANY:${mention.normalizedName}:${mention.managementType}`,
          identifiedManagingAgent?.id ?? null,
        );
        if (outcome === 'CREATED') created++;
        else skippedDuplicates++;
      }
    }

    // BRF-035 DEL 6-8: DERIVED sparande/m² - beräknas EN gång per dokument
    // efter att hela sidloopen samlat ihop de fyra termerna (kan komma
    // från olika sidor). Returnerar `undefined` (skriver INGENTING) om
    // någon term saknas - se derived-savings.ts. Persisteras som en EGEN
    // KEY_METRICS_MENTION-observation (dedup-nyckeln inkluderar `DERIVED`
    // så den ALDRIG kan kollidera med/skrivas över av en explicit
    // KEY_METRICS_MENTION-rad på samma sida).
    const derivedSavings = computeDerivedSavingsPerSqm({
      resultAfterFinancialItemsKr: derivedResultAfterFinancialItemsKr,
      depreciationKr: derivedDepreciationKr,
      expensedPlannedMaintenanceKr: derivedExpensedMaintenanceKr,
      totalAreaSqm: derivedTotalAreaSqm,
    });
    if (derivedSavings && anchorPageForDerived) {
      const outcome = await this.persistFinding(
        document.id,
        document.brfId,
        anchorPageForDerived.id,
        anchorPageForDerived.pageNumber,
        FindingType.KEY_METRICS_MENTION,
        derivedSavings,
        `BRF-035 DERIVED sparande/m²: (${derivedSavings.inputs.resultAfterFinancialItemsKr} + ${derivedSavings.inputs.depreciationKr} + ${derivedSavings.inputs.expensedPlannedMaintenanceKr}) / ${derivedSavings.inputs.totalAreaSqm} = ${derivedSavings.savingsPerSqm} kr/m². Termerna hämtade från flera sidor i samma dokument, se övriga findings för respektive källutdrag.`,
        existingKeys,
        'DERIVED',
      );
      if (outcome === 'CREATED') created++;
      else skippedDuplicates++;
    }

    return {
      documentId,
      created,
      skippedDuplicates,
      pagesAnalyzed: pages.length,
    };
  }

  private async persistFinding(
    documentId: string,
    brfId: string,
    documentTextId: string,
    pageNumber: number,
    findingType: FindingType,
    proposedFields:
      | PropertyFactsResult
      | KeyMetricsResult
      | LoanDebtResult
      | DerivedSavingsResult
      | ManagementCompanyProposedFields,
    excerpt: string,
    existingKeys: Set<string>,
    dedupKind: string = 'EXPLICIT',
    // BRF-041A: satt ENDAST för MANAGEMENT_COMPANY_MENTION - mirrorar
    // TvBroadbandExtractionService.identifiedSupplierId (läs-bara
    // matchning mot en REDAN BEFINTLIG ManagingAgent-rad, skapar aldrig en
    // ny). null = ingen träff (fältet finns ändå kvar som text i
    // proposedFields.normalizedName för visning/filtrering).
    identifiedManagingAgentId: string | null = null,
  ): Promise<'CREATED' | 'SKIPPED_DUPLICATE'> {
    const key = `${findingType}::${pageNumber}::${dedupKind}`;
    if (existingKeys.has(key)) {
      return 'SKIPPED_DUPLICATE';
    }
    existingKeys.add(key); // förhindra dubblett OM samma sida råkar matcha samma typ två gånger inom denna körning

    const managementCompanyName =
      findingType === FindingType.MANAGEMENT_COMPANY_MENTION
        ? (proposedFields as ManagementCompanyProposedFields).normalizedName
        : null;

    await this.prisma.$transaction(async (tx) => {
      const source = await tx.source.create({
        data: {
          type: 'DOCUMENT',
          documentId,
          capturedAt: new Date(),
          reliability: 'MEDIUM',
          description:
            'BRF-034: automatisk strukturerad dataextraktion (ej mänskligt granskad).',
        },
      });
      const sourceReference = await tx.sourceReference.create({
        data: {
          sourceId: source.id,
          pageNumber,
          excerpt,
        },
      });
      await tx.extractedFinding.create({
        data: {
          documentTextId,
          brfId,
          findingType,
          proposedFields: proposedFields as unknown as Prisma.InputJsonValue,
          aiConfidence: null,
          sourceReferenceId: sourceReference.id,
          identifiedManagingAgentId,
          managementCompanyName,
        },
      });
    });
    return 'CREATED';
  }

  /**
   * BRF-041A: läs-bara matchning mot redan kända förvaltare (namn) - samma
   * princip som TvBroadbandExtractionService.findExistingSupplierByName
   * (DEL 26 där): SKAPAR ALDRIG en ny ManagingAgent-rad här. ManagingAgent
   * saknar en aliastabell (till skillnad från Supplier/SupplierAlias) -
   * normaliseringen i management-company-extractor.ts gör istället att
   * välkända kedjors olika textvarianter redan konvergerar till samma
   * kanoniska namn INNAN denna uppslagning görs.
   */
  private async findExistingManagingAgentByName(name: string) {
    return this.prisma.managingAgent.findFirst({
      where: { name: { equals: name, mode: 'insensitive' } },
    });
  }
}
