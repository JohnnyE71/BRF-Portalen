import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { IsString, MinLength } from 'class-validator';
import { ScbCoverageService } from './scb-coverage.service';
import { ScbDiscrepancyService } from './scb-discrepancy.service';

export class CheckScbDiscrepancyDto {
  @IsString()
  @MinLength(10)
  organisationNumber!: string;
}

/**
 * BRF-023C/023C2: read-only populationsöversikt/täckningsgrad, PLUS
 * (DEL 8) EN explicit, mänskligt utlöst kontrollhandling. Egen controller
 * (delar `/scb-discovery`-namnrymden med `ScbPopulationDiscoveryController`,
 * men INGEN gemensam kod) - understryker att detta ENDAST är observability:
 * ingen metod här kan starta en preview, en skarp körning eller skapa en
 * kandidat (DEL 24). `analyzed` MÅSTE registreras FÖRE `:municipalityCode` -
 * annars fångas "analyzed" felaktigt som en kommunkod.
 *
 * `POST .../discrepancy-check` är den ENDA muterande handlingen i denna
 * controller - och även den skriver UTESLUTANDE en ny
 * `ScbPopulationDiscrepancyCheck`-rad (DEL 8 punkt 3/4: rör ALDRIG
 * `Brf`/`BrfCandidate`). Kräver ett explicit klick i UI:t - anropas ALDRIG
 * automatiskt vid en vanlig sidvisning av `GET :municipalityCode` (DEL 6).
 */
@Controller('scb-discovery/coverage')
export class ScbCoverageController {
  constructor(
    private readonly coverage: ScbCoverageService,
    private readonly discrepancy: ScbDiscrepancyService,
  ) {}

  @Get()
  listSummaries() {
    return this.coverage.listSummaries();
  }

  // BRF-075 DEL 6/7: route bytte namn från "global" till "analyzed" i takt
  // med metodnamnbytet (samma bugfix-anledning, se ScbCoverageService.
  // getAnalyzedCoverage()s egen kommentar) - "global" hade fel semantik.
  @Get('analyzed')
  getAnalyzedCoverage() {
    return this.coverage.getAnalyzedCoverage();
  }

  @Get(':municipalityCode')
  getDetail(@Param('municipalityCode') municipalityCode: string) {
    return this.coverage.getDetail(municipalityCode);
  }

  @Post(':municipalityCode/discrepancy-check')
  checkDiscrepancy(
    @Param('municipalityCode') municipalityCode: string,
    @Body() dto: CheckScbDiscrepancyDto,
  ) {
    return this.discrepancy.checkOrganisation({
      organisationNumber: dto.organisationNumber,
      municipalityCode,
    });
  }
}
