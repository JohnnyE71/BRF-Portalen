import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { DocumentCoverageService } from '../search-discovery/document-coverage.service';
import { BoardCoverageService } from './board-coverage.service';
import { ManagingAgentCoverageService } from './managing-agent-coverage.service';
import {
  DataCoverageSummary,
  computeDataCoverageSummary,
} from './data-coverage-summary';

/**
 * BRF-043 DEL 2/12/13: orkestrerar de tre redan befintliga/nya
 * kategori-tjänsterna till EN nationell KPI-summering för sidans översta
 * kort. Anropar VARJE tjänsts redan minimala `getMunicipalitySummaries()`
 * parallellt (`Promise.all`) - lägger till EXAKT en egen fråga
 * (`document.count`, för DEL 2:s "totalt antal importerade/verifierade
 * årsredovisningar", ett dokumentantal - inte ett BRF-antal, se
 * data-coverage-summary.ts). Ingen ny täckningsberäkning - ren
 * sammanslagning av redan existerande, redan testade resultat.
 */
@Injectable()
export class DataCoverageSummaryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly documentCoverage: DocumentCoverageService,
    private readonly boardCoverage: BoardCoverageService,
    private readonly managingAgentCoverage: ManagingAgentCoverageService,
  ) {}

  async getSummary(): Promise<DataCoverageSummary> {
    const [
      brfTotal,
      totalAnnualReportDocuments,
      documentSummaries,
      boardSummaries,
      annualReportBoardMembers,
      managingAgentSummaries,
    ] = await Promise.all([
      this.prisma.brf.count(),
      this.prisma.document.count({ where: { documentType: 'ANNUAL_REPORT' } }),
      this.documentCoverage.getMunicipalitySummaries(),
      this.boardCoverage.getMunicipalitySummaries(),
      // BRF-044 DEL 12/13: historiska styrelsefynd ur årsredovisningar
      // (documentId != null) - se data-coverage-summary.ts:s
      // `annualReportBoardFindings`-kommentar för varför detta ALDRIG får
      // blandas med `boardSummaries` ovan (som uteslutande avser aktuell
      // masterdata, documentId === null).
      this.prisma.boardMember.findMany({
        where: { documentId: { not: null } },
        select: { brfId: true, role: true, email: true, phone: true },
      }),
      this.managingAgentCoverage.getMunicipalitySummaries(),
    ]);

    return computeDataCoverageSummary({
      brfTotal,
      totalAnnualReportDocuments,
      documentSummaries,
      boardSummaries,
      annualReportBoardMembers,
      managingAgentSummaries,
    });
  }
}
