import { BadRequestException, Controller, Get, Query } from '@nestjs/common';
import { BoardCoverageService } from './board-coverage.service';
import { DocumentCoverageService } from '../search-discovery/document-coverage.service';
import { ManagingAgentCoverageService } from './managing-agent-coverage.service';
import { DataCoverageSummaryService } from './data-coverage-summary.service';
import {
  BOARD_DRILL_DOWN_FILTERS,
  BoardDrillDownFilter,
} from './board-coverage';
import {
  MANAGING_AGENT_DRILL_DOWN_FILTERS,
  ManagingAgentDrillDownFilter,
} from './managing-agent-coverage';
import type { DocumentDrillDownFilter } from '../search-discovery/document-coverage';

const DOCUMENT_DRILL_DOWN_FILTERS: DocumentDrillDownFilter[] = [
  'all',
  'verified',
  'pendingOnly',
  'missing',
];

/**
 * BRF-040A DEL 12: EN samlad "Datatäckning"-yta - `/documents` delegerar
 * rakt till den redan befintliga `DocumentCoverageService` (DEL 12:s
 * uttryckliga "återanvänd summary-endpoints för totalsiffror" - ingen
 * duplicerad beräkning), `/board` är den NYA styrelse-/kontakttäckningen
 * (board-coverage.ts). Drill-down-endpointerna (`/board/brfs`,
 * `/documents/brfs`) validerar `filter` mot en sluten allowlist - frontend
 * kan aldrig trigga en okänd, tyst-ignorerad filtreringsregel.
 *
 * BRF-043 DEL 2/6/12: `/summary` (nationell KPI-sammanställning över alla
 * tre kategorier) och `/managing-agents`(`/brfs`) (förvaltartäckning)
 * tillagda enligt EXAKT samma etablerade mönster - ingen ny API-form
 * uppfunnen.
 */
@Controller('data-coverage')
export class DataCoverageController {
  constructor(
    private readonly boardCoverage: BoardCoverageService,
    private readonly documentCoverage: DocumentCoverageService,
    private readonly managingAgentCoverage: ManagingAgentCoverageService,
    private readonly summaryService: DataCoverageSummaryService,
  ) {}

  @Get('summary')
  getSummary() {
    return this.summaryService.getSummary();
  }

  @Get('managing-agents')
  getManagingAgentSummaries() {
    return this.managingAgentCoverage.getMunicipalitySummaries();
  }

  @Get('managing-agents/brfs')
  getManagingAgentDrillDown(
    @Query('municipality') municipality: string,
    @Query('filter') filter: string,
  ) {
    if (!municipality) throw new BadRequestException('municipality krävs.');
    if (
      !MANAGING_AGENT_DRILL_DOWN_FILTERS.includes(
        filter as ManagingAgentDrillDownFilter,
      )
    ) {
      throw new BadRequestException(
        `Okänt filter "${filter}". Giltiga värden: ${MANAGING_AGENT_DRILL_DOWN_FILTERS.join(', ')}.`,
      );
    }
    return this.managingAgentCoverage.getBrfDrillDown(
      municipality,
      filter as ManagingAgentDrillDownFilter,
    );
  }

  @Get('board')
  getBoardSummaries() {
    return this.boardCoverage.getMunicipalitySummaries();
  }

  @Get('board/brfs')
  getBoardDrillDown(
    @Query('municipality') municipality: string,
    @Query('filter') filter: string,
  ) {
    if (!municipality) throw new BadRequestException('municipality krävs.');
    if (!BOARD_DRILL_DOWN_FILTERS.includes(filter as BoardDrillDownFilter)) {
      throw new BadRequestException(
        `Okänt filter "${filter}". Giltiga värden: ${BOARD_DRILL_DOWN_FILTERS.join(', ')}.`,
      );
    }
    return this.boardCoverage.getBrfDrillDown(
      municipality,
      filter as BoardDrillDownFilter,
    );
  }

  @Get('documents')
  getDocumentSummaries() {
    return this.documentCoverage.getMunicipalitySummaries();
  }

  @Get('documents/brfs')
  getDocumentDrillDown(
    @Query('municipality') municipality: string,
    @Query('filter') filter: string,
  ) {
    if (!municipality) throw new BadRequestException('municipality krävs.');
    if (
      !DOCUMENT_DRILL_DOWN_FILTERS.includes(filter as DocumentDrillDownFilter)
    ) {
      throw new BadRequestException(
        `Okänt filter "${filter}". Giltiga värden: ${DOCUMENT_DRILL_DOWN_FILTERS.join(', ')}.`,
      );
    }
    return this.documentCoverage.getBrfDrillDown(
      municipality,
      filter as DocumentDrillDownFilter,
    );
  }
}
