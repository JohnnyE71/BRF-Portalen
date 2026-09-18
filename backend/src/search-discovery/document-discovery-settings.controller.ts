import { Body, Controller, Get, Patch } from '@nestjs/common';
import { DocumentDiscoverySettingsService } from './document-discovery-settings.service';
import { UpdateDocumentDiscoverySettingsDto } from './dto/document-discovery-settings.dto';

/**
 * BRF-026A DEL 4: administrationsendpointen för dokumentdiscovery-
 * inställningarna - separat från den redan befintliga, read-only
 * `SearchSettingsController` (search-settings.controller.ts, som fortsatt
 * bara visar SearchProvider-status/kostnadsstatistik).
 */
@Controller('document-discovery-settings')
export class DocumentDiscoverySettingsController {
  constructor(
    private readonly settingsService: DocumentDiscoverySettingsService,
  ) {}

  @Get()
  getSettings() {
    return this.settingsService.getSettings();
  }

  @Patch()
  updateSettings(@Body() dto: UpdateDocumentDiscoverySettingsDto) {
    // BRF-026A: ingen autentisering/User-koncept i denna sprint (CLAUDE.md:
    // "Autentisering INTE implementerad") - updatedById lämnas medvetet
    // odefinierat, samma princip som övriga admin-liknande skrivvägar i
    // projektet.
    return this.settingsService.updateSettings(dto);
  }
}
