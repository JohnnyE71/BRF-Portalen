import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { IsBoolean, IsInt, IsOptional, Max, Min } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { BjurforsMunicipalityDiscoveryService } from './bjurfors-municipality-discovery.service';
import { BrokerMunicipalityInventoryService } from './broker-municipality-inventory.service';
import { BrokerSourceSettingsService } from './broker-source-settings.service';

export class UpdateBrokerSourceDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(999)
  priority?: number;

  @IsOptional()
  @IsBoolean()
  municipalityDiscoveryEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  identityCheckEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  telecomEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  documentDiscoveryEnabled?: boolean;
}

export class RunMunicipalityDiscoveryDto {
  /** DEL 36: tvinga omhämtning även när indexet fortfarande är färskt. */
  @IsOptional()
  @IsBoolean()
  forceRefresh?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(200)
  maxListingFetches?: number;
}

/**
 * BRF-102: API för kommunbaserad mäklardiscovery.
 *
 * Detta är en DISCOVERY-endpoint. Den skapar kandidatrader och ett
 * kommunindex, aldrig produktdata: ingen `Brf`, inget `Document`, ingen
 * `Agreement` och ingen tillämpad telekomuppgift kan uppstå härifrån.
 */
@Controller('broker-discovery')
export class BrokerDiscoveryController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly discovery: BjurforsMunicipalityDiscoveryService,
    private readonly inventory: BrokerMunicipalityInventoryService,
    private readonly sourceSettings: BrokerSourceSettingsService,
  ) {}

  /**
   * Registret över mäklarkällor med administratörens val pålagda.
   * `/settings` läser detta - samma konfiguration som discovery använder.
   */
  @Get('sources')
  async listSources() {
    return this.sourceSettings.list();
  }

  @Patch('sources/:sourceId')
  async updateSource(
    @Param('sourceId') sourceId: string,
    @Body() dto: UpdateBrokerSourceDto,
  ) {
    return this.sourceSettings.update(sourceId, dto);
  }

  /** Läser det senast hämtade kommunindexet utan att röra nätverket. */
  @Get('municipalities/:code/inventory')
  async getInventory(@Param('code') code: string) {
    const inventory = await this.inventory.find(code);
    if (!inventory) {
      throw new NotFoundException(
        `Ingen mäklarindexering finns för kommunkod ${code}.`,
      );
    }
    return {
      ...inventory,
      fresh: this.inventory.isFresh(inventory),
      listingCount: inventory.listings.length,
    };
  }

  @Post('municipalities/:code/discover')
  async discover(
    @Param('code') code: string,
    @Body() dto: RunMunicipalityDiscoveryDto,
  ) {
    const municipality = await this.prisma.municipality.findUnique({
      where: { code },
      select: { code: true, name: true },
    });
    if (!municipality) {
      throw new BadRequestException(`Okänd kommunkod: ${code}.`);
    }
    const result = await this.discovery.discover({
      municipalityCode: municipality.code,
      municipalityName: municipality.name,
      forceRefresh: dto.forceRefresh === true,
      maxListingFetches: dto.maxListingFetches,
    });
    return result;
  }
}
