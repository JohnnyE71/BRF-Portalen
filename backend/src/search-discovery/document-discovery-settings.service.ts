import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { DocumentType } from '../../generated/prisma/client';
import {
  clampQueriesPerBrfForSettings,
  DocumentDiscoverySettingsInput,
  validateDocumentDiscoverySettings,
} from './document-discovery-settings-validation';

/**
 * BRF-026A DEL 4: administrerbar dokumentdiscovery-konfiguration -
 * singleton-rad (se schemakommentaren för `DocumentDiscoverySettings`).
 * `getSettings()` skapar defaultraden första gången den efterfrågas -
 * ingen separat seed-migration/skript behövs, och defaultvärdena är
 * IDENTISKA med kolumnernas egna `@default(...)` i schema.prisma (en enda
 * källa till standardvärdena).
 */
export interface DocumentDiscoverySettingsResult {
  id: string;
  annualReportEnabled: boolean;
  managementReportEnabled: boolean;
  priorityYears: number[];
  primaryYear: number;
  localCrawlEnabled: boolean;
  externalSearchEnabled: boolean;
  queriesPerBrf: number;
  earlyStopEnabled: boolean;
  allowUnknownYearToReview: boolean;
  hsbRiksbyggenEnabled: boolean;
  brokerSiteEnabled: boolean;
  updatedAt: Date;
}

@Injectable()
export class DocumentDiscoverySettingsService {
  constructor(private readonly prisma: PrismaService) {}

  async getSettings(): Promise<DocumentDiscoverySettingsResult> {
    const existing = await this.prisma.documentDiscoverySettings.findFirst({
      orderBy: { updatedAt: 'asc' },
    });
    if (existing) return existing;
    return this.prisma.documentDiscoverySettings.create({ data: {} });
  }

  async updateSettings(
    input: DocumentDiscoverySettingsInput,
    updatedById?: string,
  ): Promise<DocumentDiscoverySettingsResult> {
    const clampedInput: DocumentDiscoverySettingsInput = {
      ...input,
      queriesPerBrf: clampQueriesPerBrfForSettings(input.queriesPerBrf),
    };
    const validation = validateDocumentDiscoverySettings(clampedInput);
    if (!validation.valid) {
      throw new BadRequestException(validation.errors.join(' '));
    }

    const existing = await this.prisma.documentDiscoverySettings.findFirst({
      orderBy: { updatedAt: 'asc' },
      select: { id: true },
    });

    if (existing) {
      return this.prisma.documentDiscoverySettings.update({
        where: { id: existing.id },
        data: { ...clampedInput, updatedById },
      });
    }
    return this.prisma.documentDiscoverySettings.create({
      data: { ...clampedInput, updatedById },
    });
  }

  /** DEL 1: dokumenttyperna i DEN FASTA prioritetsordning DEL 1 anger (årsredovisning FÖRE förvaltningsberättelse) - endast AKTIVERADE typer inkluderas. Denna ordning är en produktprincip, inte administrerbar (till skillnad från priorityYears). */
  static enabledDocumentTypesInPriorityOrder(settings: {
    annualReportEnabled: boolean;
    managementReportEnabled: boolean;
  }): DocumentType[] {
    const types: DocumentType[] = [];
    if (settings.annualReportEnabled) types.push(DocumentType.ANNUAL_REPORT);
    if (settings.managementReportEnabled)
      types.push(DocumentType.MANAGEMENT_REPORT);
    return types;
  }
}
