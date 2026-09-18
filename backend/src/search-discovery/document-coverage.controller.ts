import { Controller, Get, Param } from '@nestjs/common';
import { DocumentCoverageService } from './document-coverage.service';

/** BRF-026A DEL 15/16/17: read-only täckningsmatris (dokumenttyp × prioriterat år) för EN BRF. */
@Controller('document-coverage')
export class DocumentCoverageController {
  constructor(private readonly coverageService: DocumentCoverageService) {}

  // BRF-028 DEL 4: statisk sökväg MÅSTE registreras före ':brfId' nedan,
  // annars tolkas "municipalities" som ett brfId.
  @Get('municipalities')
  getMunicipalitySummaries() {
    return this.coverageService.getMunicipalitySummaries();
  }

  @Get(':brfId')
  getCoverage(@Param('brfId') brfId: string) {
    return this.coverageService.getCoverageForBrf(brfId);
  }
}
