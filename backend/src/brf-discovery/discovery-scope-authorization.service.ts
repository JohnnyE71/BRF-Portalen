import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  BrfPopulationSource,
  DiscoveryScopeAuthorization,
} from '../../generated/prisma/client';
import { normalizeMunicipalityName } from './municipality-normalize';
import { classifyScope } from './scope-classification';

export interface DiscoveryScopeStatus {
  provider: BrfPopulationSource;
  scopeValue: string;
  scopeType: string;
  municipalityCode: string | null;
  municipalityName: string | null;
  productionEnabled: boolean;
  authorizationId: string | null;
}

/**
 * BRF-019I DEL 5/7/16/17: ersätter den hårdkodade
 * PRODUCTION_ALLOWED_MUNICIPALITIES-konstanten (BRF-019F/H) som den ENDA
 * platsen skarp-discovery-behörighet avgörs och administreras. Backend
 * förblir source of truth (§DEL 7) - frontend kan bara BE om aktivering,
 * aldrig skriva `productionEnabled` direkt.
 *
 * §DEL 17: `provider` ingår ALLTID i identiteten (den sammansatta unika
 * nyckeln `provider_normalizedScopeValue`) - en authorization för
 * SVENSKBRF_DIRECTORY ger aldrig automatiskt behörighet för en annan
 * framtida provider. All normalisering går genom EXAKT samma
 * `normalizeMunicipalityName` som DTO-gränsen (BRF-019H) använder - ingen
 * dubblett-risk via casing/mellanslag.
 */
@Injectable()
export class DiscoveryScopeAuthorizationService {
  constructor(private readonly prisma: PrismaService) {}

  async list(): Promise<DiscoveryScopeAuthorization[]> {
    return this.prisma.discoveryScopeAuthorization.findMany({
      orderBy: { updatedAt: 'desc' },
    });
  }

  /**
   * Läser status för ett sökområde UTAN att skapa någon rad - används av
   * preview() (§DEL 12: preview kräver aldrig en authorization) för att
   * visa klassificering + aktiveringsstatus innan användaren ens
   * överväger att aktivera något.
   */
  async describe(
    provider: BrfPopulationSource,
    scopeValueInput: string,
  ): Promise<DiscoveryScopeStatus> {
    const normalizedScopeValue = normalizeMunicipalityName(scopeValueInput);
    const existing = await this.prisma.discoveryScopeAuthorization.findUnique({
      where: {
        provider_normalizedScopeValue: { provider, normalizedScopeValue },
      },
    });
    const classification = existing
      ? {
          scopeType: existing.scopeType,
          municipalityCode: existing.municipalityCode,
          municipalityName: existing.municipalityName,
        }
      : await classifyScope(this.prisma, normalizedScopeValue);
    return {
      provider,
      scopeValue: normalizedScopeValue,
      ...classification,
      productionEnabled: existing?.productionEnabled ?? false,
      authorizationId: existing?.id ?? null,
    };
  }

  /** §DEL 7: den absoluta säkerhetsgränsen - anropas av start() oavsett vad frontend visade. */
  async isProductionEnabled(
    provider: BrfPopulationSource,
    scopeValueInput: string,
  ): Promise<boolean> {
    const normalizedScopeValue = normalizeMunicipalityName(scopeValueInput);
    const existing = await this.prisma.discoveryScopeAuthorization.findUnique({
      where: {
        provider_normalizedScopeValue: { provider, normalizedScopeValue },
      },
    });
    return existing?.productionEnabled ?? false;
  }

  /**
   * §DEL 9/17: skapar (eller återaktiverar) en authorization och sätter
   * productionEnabled=true. Startar ALDRIG en discovery-run - aktivering
   * och start är två helt separata handlingar, även på backend-nivå.
   */
  async activate(
    provider: BrfPopulationSource,
    scopeValueInput: string,
  ): Promise<DiscoveryScopeAuthorization> {
    const normalizedScopeValue = normalizeMunicipalityName(scopeValueInput);
    const classification = await classifyScope(
      this.prisma,
      normalizedScopeValue,
    );
    return this.prisma.discoveryScopeAuthorization.upsert({
      where: {
        provider_normalizedScopeValue: { provider, normalizedScopeValue },
      },
      create: {
        provider,
        scopeValue: normalizedScopeValue,
        normalizedScopeValue,
        ...classification,
        productionEnabled: true,
      },
      update: {
        productionEnabled: true,
        scopeValue: normalizedScopeValue,
        ...classification,
      },
    });
  }

  /**
   * §DEL 11: växlar productionEnabled på en REDAN KÄND rad (id). Påverkar
   * ENDAST framtida start()-anrop - rör aldrig BrfPopulationDiscoveryRun,
   * BrfCandidate, Brf eller provenance (§DEL 11/20). `productionEnabled=false`
   * används istället för DELETE så historiken (vem/när aktiverades detta)
   * bevaras (§DEL 16).
   */
  async setProductionEnabled(
    id: string,
    productionEnabled: boolean,
  ): Promise<DiscoveryScopeAuthorization> {
    const existing = await this.prisma.discoveryScopeAuthorization.findUnique({
      where: { id },
    });
    if (!existing) {
      throw new NotFoundException(
        `Ingen discovery scope authorization med id "${id}" hittades.`,
      );
    }
    return this.prisma.discoveryScopeAuthorization.update({
      where: { id },
      data: { productionEnabled },
    });
  }
}
