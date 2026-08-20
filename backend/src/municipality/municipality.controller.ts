import { Controller, Get, Post } from '@nestjs/common';
import { MunicipalityRegistryService } from './municipality-registry.service';

/**
 * BRF-019I2: read-only kommunregister + manuell refresh (ingen
 * schemaläggning, §DEL 13). Fristående från discovery/statistics - kan
 * återanvändas av flera framtida sidor (§DEL 11).
 */
@Controller('municipalities')
export class MunicipalityController {
  constructor(private readonly registry: MunicipalityRegistryService) {}

  @Get()
  list() {
    return this.registry.list();
  }

  @Post('refresh')
  refresh() {
    return this.registry.refresh();
  }
}
