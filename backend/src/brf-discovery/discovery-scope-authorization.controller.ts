import { Body, Controller, Get, Param, Patch, Post } from '@nestjs/common';
import { DiscoveryScopeAuthorizationService } from './discovery-scope-authorization.service';
import {
  ActivateDiscoveryScopeDto,
  SetDiscoveryScopeAuthorizationDto,
} from './dto/discovery-scope-authorization.dto';

/**
 * BRF-019I DEL 16: liten, dedikerad admin-yta för discovery-behörighet -
 * ersätter den hårdkodade allowlistan. Ingen DELETE (§DEL 16/11) -
 * productionEnabled=false bevarar historiken.
 */
@Controller('brf-discovery/authorizations')
export class DiscoveryScopeAuthorizationController {
  constructor(private readonly service: DiscoveryScopeAuthorizationService) {}

  @Get()
  list() {
    return this.service.list();
  }

  @Post()
  activate(@Body() dto: ActivateDiscoveryScopeDto) {
    return this.service.activate(dto.provider, dto.scopeValue);
  }

  @Patch(':id')
  setProductionEnabled(
    @Param('id') id: string,
    @Body() dto: SetDiscoveryScopeAuthorizationDto,
  ) {
    return this.service.setProductionEnabled(id, dto.productionEnabled);
  }
}
