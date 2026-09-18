import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { DocumentDiscoverySettingsService } from './document-discovery-settings.service';
import {
  computeBrfDocumentCoverageRows,
  computeCoverageMatrix,
  computeMunicipalityCoverageSummaries,
} from './document-coverage';
import type {
  BrfDocumentCoverageRow,
  CoverageMatrixResult,
  DocumentDrillDownFilter,
  MunicipalityCoverageSummary,
} from './document-coverage';
import type { DocumentType } from '../../generated/prisma/client';

/**
 * BRF-026A DEL 15/16/17: read-model-tjänsten som slår ihop en BRF:s
 * redan hämtade Document/DocumentCandidate-rader med den administrerade
 * konfigurationen (dokumenttyper/prioriterade år) till den delade
 * täckningsmatrisen (document-coverage.ts) - används av BÅDE BRF-sidan
 * (DEL 16) och discovery-UI:t (DEL 17). Duplicerar ALDRIG dokumentdata -
 * bara en läsning + en ren beräkning.
 */
@Injectable()
export class DocumentCoverageService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settingsService: DocumentDiscoverySettingsService,
  ) {}

  async getCoverageForBrf(brfId: string): Promise<
    CoverageMatrixResult & {
      documentTypesInOrder: DocumentType[];
      priorityYears: number[];
      primaryYear: number;
    }
  > {
    const brf = await this.prisma.brf.findUnique({
      where: { id: brfId },
      select: { id: true },
    });
    if (!brf) throw new NotFoundException(`BRF med id ${brfId} hittades inte.`);

    const settings = await this.settingsService.getSettings();
    const documentTypesInOrder =
      DocumentDiscoverySettingsService.enabledDocumentTypesInPriorityOrder(
        settings,
      );

    const [documents, candidates] = await Promise.all([
      this.prisma.document.findMany({
        where: { brfId, documentType: { in: documentTypesInOrder } },
        select: { documentType: true, fiscalYear: true },
      }),
      this.prisma.documentCandidate.findMany({
        where: { brfId, suggestedDocumentType: { in: documentTypesInOrder } },
        select: {
          suggestedDocumentType: true,
          suggestedFiscalYear: true,
          status: true,
        },
      }),
    ]);

    const matrix = computeCoverageMatrix({
      documentTypes: documentTypesInOrder,
      priorityYears: settings.priorityYears,
      documents,
      candidates,
    });

    return {
      ...matrix,
      documentTypesInOrder,
      priorityYears: settings.priorityYears,
      primaryYear: settings.primaryYear,
    };
  }

  /**
   * BRF-028 DEL 4/5: kommun-/översiktsnivå-täckning för samtliga kommuner
   * i EN körning - exakt 3 frågor totalt (BRF-lista, Document, PENDING
   * DocumentCandidate), oavsett antal kommuner (samma princip som
   * MunicipalityDiscoverySummaryService, BRF-019B). Ingen extern
   * datakälla, ingen loop.
   */
  async getMunicipalitySummaries(): Promise<MunicipalityCoverageSummary[]> {
    const settings = await this.settingsService.getSettings();

    const [brfs, documents, pendingCandidates] = await Promise.all([
      this.prisma.brf.findMany({ select: { id: true, municipality: true } }),
      this.prisma.document.findMany({
        where: { documentType: { in: ['ANNUAL_REPORT', 'MANAGEMENT_REPORT'] } },
        select: { brfId: true, documentType: true, fiscalYear: true },
      }),
      this.prisma.documentCandidate.findMany({
        where: {
          status: 'PENDING',
          suggestedDocumentType: { in: ['ANNUAL_REPORT', 'MANAGEMENT_REPORT'] },
        },
        select: {
          brfId: true,
          suggestedDocumentType: true,
          suggestedFiscalYear: true,
        },
      }),
    ]);

    return computeMunicipalityCoverageSummaries({
      brfs,
      documents,
      pendingCandidates,
      priorityYears: settings.priorityYears,
    });
  }

  /**
   * BRF-040A DEL 3/12: drill-down - EXAKT de BRF:er i EN kommun som
   * matchar angivet filter (`verified`/`pendingOnly`/`missing`/`all`).
   * Samma 3-frågors-princip som `getMunicipalitySummaries()` (kommun-
   * skopning sker i den rena beräkningen, inte i frågan - BRF-populationen
   * är liten nog att detta är billigare än en extra, smalare fråga per
   * kommun).
   */
  async getBrfDrillDown(
    municipality: string,
    filter: DocumentDrillDownFilter,
  ): Promise<BrfDocumentCoverageRow[]> {
    const settings = await this.settingsService.getSettings();

    const [brfs, documents, pendingCandidates] = await Promise.all([
      this.prisma.brf.findMany({
        select: { id: true, name: true, municipality: true },
      }),
      this.prisma.document.findMany({
        where: { documentType: 'ANNUAL_REPORT' },
        select: { brfId: true, documentType: true, fiscalYear: true },
      }),
      this.prisma.documentCandidate.findMany({
        where: { status: 'PENDING', suggestedDocumentType: 'ANNUAL_REPORT' },
        select: {
          brfId: true,
          suggestedDocumentType: true,
          suggestedFiscalYear: true,
        },
      }),
    ]);

    const scopedBrfs = brfs.filter(
      (b) => (b.municipality ?? 'Okänd kommun') === municipality,
    );
    const scopedIds = new Set(scopedBrfs.map((b) => b.id));

    return computeBrfDocumentCoverageRows({
      brfs: scopedBrfs,
      documents: documents.filter((d) => scopedIds.has(d.brfId)),
      pendingCandidates: pendingCandidates.filter((c) =>
        scopedIds.has(c.brfId),
      ),
      priorityYears: settings.priorityYears,
      filter,
    });
  }
}
