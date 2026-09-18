import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { PrismaModule } from './prisma/prisma.module';
import { HealthModule } from './health/health.module';
import { BrfModule } from './brf/brf.module';
import { ManagingAgentModule } from './managing-agent/managing-agent.module';
import { StorageModule } from './storage/storage.module';
import { DocumentsModule } from './documents/documents.module';
import { DocumentDiscoveryModule } from './document-discovery/document-discovery.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { SupplierModule } from './supplier/supplier.module';
import { AgreementModule } from './agreement/agreement.module';
import { BolagsverketModule } from './bolagsverket/bolagsverket.module';
import { ExternalSourcesModule } from './external-sources/external-sources.module';
import { BulkDiscoveryModule } from './bulk-discovery/bulk-discovery.module';
import { BrfDiscoveryModule } from './brf-discovery/brf-discovery.module';
import { StatisticsModule } from './statistics/statistics.module';
import { MunicipalityModule } from './municipality/municipality.module';
import { BoardExtractionModule } from './board-extraction/board-extraction.module';
import { BuildingImageModule } from './documents/building-image/building-image.module';
import { OcrModule } from './ocr/ocr.module';
import { WorkQueueModule } from './work-queue/work-queue.module';
import { SearchDiscoveryModule } from './search-discovery/search-discovery.module';
import { TvBroadbandExtractionModule } from './tv-broadband-extraction/tv-broadband-extraction.module';
import { AnnualReportExtractionModule } from './annual-report-extraction/annual-report-extraction.module';
import { DataCoverageModule } from './data-coverage/data-coverage.module';
import { EnrichmentJobModule } from './enrichment-job/enrichment-job.module';
import { BrokerDiscoveryModule } from './broker-discovery/broker-discovery.module';
import { DeepCheckModule } from './deep-check/deep-check.module';
import { DocumentInboxModule } from './document-inbox/document-inbox.module';
import { BrfResetModule } from './admin/brf-reset/brf-reset.module';
import { PhysicalAddressModule } from './physical-address/physical-address.module';
import { DesignationRecoveryModule } from './physical-address/designation-recovery/designation-recovery.module';
import { PhysicalIdentityExceptionModule } from './physical-address/physical-identity-exception/physical-identity-exception.module';
import { PhysicalIdentityReverificationModule } from './physical-address/reverification/physical-identity-reverification.module';
import { RegisterUnitReverificationModule } from './physical-address/register-unit-reverification/register-unit-reverification.module';
import { PhysicalIdentityReviewModule } from './physical-address/physical-identity-review/physical-identity-review.module';
import { PopulationRunModule } from './physical-address/population/population-run.module';
import { AddressSourceConflictReviewModule } from './physical-address/address-source-conflict-review/address-source-conflict-review.module';

@Module({
  imports: [
    BrfResetModule,
    // BRF-117A: read-only upplösning av fysisk adress (Noop mot Lantmäteriet tills prenumeration finns).
    PhysicalAddressModule,
    // BRF-125: fastighetsbeteckning → registerenhet, kontrollerad recovery/population.
    DesignationRecoveryModule,
    // BRF-129: granskningsflöde för fysiska identitetsundantag (AMBIGUOUS/NO_MATCH/CONFLICT/m.fl.).
    PhysicalIdentityExceptionModule,
    // BRF-133: gemensam granskningskö för blockerade reverification-fynd (STRUCTURAL_CHANGE/IDENTITY_CONFLICT) från BRF-131/132.
    PhysicalIdentityReviewModule,
    // BRF-145: granskningskö för adresskällkonflikter (BRF-post vs Bolagsverket) hos BRF utan fysisk identitet alls.
    AddressSourceConflictReviewModule,
    // BRF-134: operatörsstyrd populationsorkestrering ovanpå BRF-131/132, oförändrade.
    PopulationRunModule,
    // BRF-131: kontrollerad omverifiering för att fylla i BRF-130s byggnads-/fastighetsattribut (adressbaserade identiteter).
    PhysicalIdentityReverificationModule,
    // BRF-132: samma omverifiering, för de registerenhet-baserade identiteterna BRF-131 medvetet hoppade över.
    RegisterUnitReverificationModule,
    PrismaModule,
    HealthModule,
    BrfModule,
    ManagingAgentModule,
    StorageModule,
    DocumentsModule,
    DocumentDiscoveryModule,
    DashboardModule,
    SupplierModule,
    AgreementModule,
    BolagsverketModule,
    ExternalSourcesModule,
    BulkDiscoveryModule,
    BrfDiscoveryModule,
    StatisticsModule,
    MunicipalityModule,
    BoardExtractionModule,
    BuildingImageModule,
    OcrModule,
    WorkQueueModule,
    SearchDiscoveryModule,
    TvBroadbandExtractionModule,
    AnnualReportExtractionModule,
    DataCoverageModule,
    EnrichmentJobModule,
    DeepCheckModule,
    // BRF-113: dokumentinkorgen (granskning + manuell import).
    DocumentInboxModule,
    BrokerDiscoveryModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
