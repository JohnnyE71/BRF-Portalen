import { Module } from '@nestjs/common';
import { DocumentDiscoveryModule } from '../document-discovery/document-discovery.module';
import { ExternalSourcesModule } from '../external-sources/external-sources.module';
import { BulkDiscoveryService } from './bulk-discovery.service';
import { BulkDiscoveryController } from './bulk-discovery.controller';

@Module({
  imports: [DocumentDiscoveryModule, ExternalSourcesModule],
  controllers: [BulkDiscoveryController],
  providers: [BulkDiscoveryService],
  exports: [BulkDiscoveryService],
})
export class BulkDiscoveryModule {}
