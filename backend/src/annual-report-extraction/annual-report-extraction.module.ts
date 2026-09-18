import { Module } from '@nestjs/common';
import { AnnualReportExtractionService } from './annual-report-extraction.service';
import { AnnualReportFindingsService } from './annual-report-findings.service';
import { AnnualReportFindingsController } from './annual-report-findings.controller';
import { AnnualReportExtractionController } from './annual-report-extraction.controller';

@Module({
  controllers: [
    AnnualReportFindingsController,
    AnnualReportExtractionController,
  ],
  providers: [AnnualReportExtractionService, AnnualReportFindingsService],
  exports: [AnnualReportExtractionService, AnnualReportFindingsService],
})
export class AnnualReportExtractionModule {}
