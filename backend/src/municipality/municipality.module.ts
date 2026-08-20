import { Module } from '@nestjs/common';
import { StatisticsModule } from '../statistics/statistics.module';
import { MunicipalityRegistryService } from './municipality-registry.service';
import { MunicipalityController } from './municipality.controller';

// BRF-019I2: importerar StatisticsModule enbart för att återanvända
// ScbStatisticsClient (samma retry/rate-limit-infrastruktur som BRF-020C
// redan byggde) - ingen egen, duplicerad SCB-klient.
@Module({
  imports: [StatisticsModule],
  controllers: [MunicipalityController],
  providers: [MunicipalityRegistryService],
  exports: [MunicipalityRegistryService],
})
export class MunicipalityModule {}
