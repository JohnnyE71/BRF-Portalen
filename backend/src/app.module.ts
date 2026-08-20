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

@Module({
  imports: [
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
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
