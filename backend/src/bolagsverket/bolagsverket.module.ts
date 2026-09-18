import { Module } from '@nestjs/common';
import { BolagsverketDocumentListProvider } from './documents/bolagsverket-document-list.provider';
import {
  BOLAGSVERKET_CONFIG,
  BolagsverketConfig,
  loadBolagsverketConfig,
} from './config/bolagsverket-config';
import { BolagsverketClientService } from './bolagsverket-client.service';
import { BOLAGSVERKET_CLIENT } from './bolagsverket-client.token';
import { BolagsverketDocumentSourceService } from './documents/bolagsverket-document-source.service';
import { BrfBolagsverketCompareService } from './compare/brf-bolagsverket-compare.service';
import { BrfBolagsverketController } from './compare/brf-bolagsverket.controller';
import { BrfBolagsverketApplyService } from './apply/brf-bolagsverket-apply.service';
import { BolagsverketBulkCheckService } from './bulk-check/bolagsverket-bulk-check.service';
import { BolagsverketReviewQueueService } from './bulk-check/bolagsverket-review-queue.service';
import { BolagsverketBulkCheckController } from './bulk-check/bolagsverket-bulk-check.controller';
import { BrfBolagsverketImportService } from './snapshot/bolagsverket-organisation-import.service';
import { BolagsverketBulkImportService } from './bulk-import/bolagsverket-bulk-import.service';
import { BolagsverketBulkImportController } from './bulk-import/bolagsverket-bulk-import.controller';
import { BolagsverketStatusService } from './status/bolagsverket-status.service';
import { BolagsverketStatusController } from './status/bolagsverket-status.controller';
import { BolagsverketAddressSharingService } from './snapshot/shared-address';

/**
 * BRF-004D-B: nu importerad i app.module.ts, eftersom ett riktigt endpoint
 * (BrfBolagsverketController, GET .../compare) konsumerar den via NestJS DI.
 * `BolagsverketDocumentListProvider` kopplas fortsatt in direkt i
 * `DiscoveryProvidersModule` (document-discovery/providers/providers.module.ts)
 * - oförändrat sedan BRF-004D.
 *
 * `BOLAGSVERKET_CLIENT` byggs EN gång vid modul-bootstrap från miljön
 * (`loadBolagsverketConfig()`) - `null` om credentials saknas, vilket är helt
 * normalt i utveckling. `BrfBolagsverketCompareService` kastar ett tydligt
 * ServiceUnavailableException per anrop i det fallet, istället för att
 * krascha hela appen vid uppstart. Pilot-CLI:t (pilot/bolagsverket-pilot.cli.ts)
 * fortsätter att instansiera klienten direkt, utanför DI - oförändrat.
 */
@Module({
  controllers: [
    BrfBolagsverketController,
    BolagsverketBulkCheckController,
    BolagsverketBulkImportController,
    BolagsverketStatusController,
  ],
  providers: [
    // BRF-110: dokumentkällan (bakom BOLAGSVERKET_DOCUMENT_DISCOVERY_ENABLED).
    BolagsverketDocumentSourceService,
    BolagsverketDocumentListProvider,
    BrfBolagsverketImportService,
    BrfBolagsverketCompareService,
    BrfBolagsverketApplyService,
    BolagsverketBulkCheckService,
    BolagsverketBulkImportService,
    BolagsverketReviewQueueService,
    BolagsverketStatusService,
    BolagsverketAddressSharingService,
    {
      provide: BOLAGSVERKET_CONFIG,
      useFactory: (): BolagsverketConfig | null => loadBolagsverketConfig(),
    },
    {
      provide: BOLAGSVERKET_CLIENT,
      useFactory: (config: BolagsverketConfig | null) =>
        config ? BolagsverketClientService.create(config) : null,
      inject: [BOLAGSVERKET_CONFIG],
    },
  ],
  // BRF-019E: BOLAGSVERKET_CLIENT/BOLAGSVERKET_CONFIG exporteras nu också,
  // så att BrfDiscoveryModule (Population Discovery-verifieringslagret) kan
  // återanvända SAMMA klient/rate limiter/OAuth-cache istället för att
  // duplicera en egen Bolagsverket-integration (§7 i sprintuppdraget).
  exports: [
    BolagsverketDocumentSourceService,
    BolagsverketDocumentListProvider,
    // BRF-100: Deep Check ORKESTRERAR denna tjänst i stället för att
    // implementera en egen Bolagsverket-jämförelse.
    BrfBolagsverketCompareService,
    BOLAGSVERKET_CLIENT,
    BOLAGSVERKET_CONFIG,
  ],
})
export class BolagsverketModule {}
