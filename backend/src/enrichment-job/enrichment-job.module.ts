import { Module } from '@nestjs/common';
import { DocumentDiscoveryModule } from '../document-discovery/document-discovery.module';
import { SearchDiscoveryModule } from '../search-discovery/search-discovery.module';
import { OcrModule } from '../ocr/ocr.module';
import { TvBroadbandExtractionModule } from '../tv-broadband-extraction/tv-broadband-extraction.module';
import { AnnualReportExtractionModule } from '../annual-report-extraction/annual-report-extraction.module';
import { EnrichmentJobService } from './enrichment-job.service';
import { EnrichmentJobController } from './enrichment-job.controller';

@Module({
  imports: [
    DocumentDiscoveryModule,
    SearchDiscoveryModule,
    OcrModule,
    TvBroadbandExtractionModule,
    AnnualReportExtractionModule,
  ],
  controllers: [EnrichmentJobController],
  providers: [EnrichmentJobService],
  exports: [EnrichmentJobService],
})
export class EnrichmentJobModule {}
