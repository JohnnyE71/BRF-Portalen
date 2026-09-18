/**
 * BRF-102 DEL 33/34/35/36 — cache och återanvändning av ett kommunannonsindex.
 *
 * Poängen med hela BRF-102:s kommun-först-modell är att indexet hämtas EN
 * gång per kommun och sedan används av många Deep Checks. Denna tjänst äger
 * den återanvändningen: den avgör vad som är färskt nog, skriver tillbaka
 * nya index och håller provenance (vilka URL:er som kontrollerades, när).
 *
 * Tabellen är ren DISCOVERY-CACHE. Ingenting här beskriver en förenings
 * verkliga egenskaper, och ingenting härifrån blir produktdata.
 */

import { Injectable, Logger } from '@nestjs/common';
import { BrokerInventoryStatus } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  BJURFORS_BROKER_KEY,
  BJURFORS_INVENTORY_TTL_MS,
} from './broker-discovery.config';

/** En annons som indexet känner till. Ingen tolkning, bara vad mäklaren publicerat. */
export interface InventoryListing {
  url: string;
  areaSlug: string | null;
  addressSlug: string | null;
  /** `lastmod` från sitemapen, ISO-sträng. Aldrig hämtningstidpunkten. */
  lastModified: string | null;
  /**
   * Annonsen låg på kommunens indexsida vid hämtningen, dvs. den marknadsförs
   * aktivt just nu. Säger inget om ACTIVE/PÅ FÖRHAND - den skillnaden kan
   * bara annonssidan själv avgöra (DEL 9).
   */
  onIndexPage: boolean;
  /** BRF-115: föreningsnamn/matchad BRF som en tidigare annonsanalys observerade - gör nästa målskopade körning träffsäker utan extra anrop. */
  statedBrfName?: string | null;
  matchedBrfId?: string | null;
}

export interface MunicipalityInventory {
  broker: string;
  municipalityCode: string;
  municipalityName: string;
  status: BrokerInventoryStatus;
  checkedUrls: string[];
  listings: InventoryListing[];
  requestsUsed: number;
  retrievedAt: Date;
  errorMessage: string | null;
}

export type InventoryFreshness =
  /** Färskt nog att återanvändas utan nytt anrop. */
  | 'FRESH'
  /** Finns men är för gammalt. */
  | 'STALE'
  /** Har aldrig indexerats. */
  | 'MISSING'
  /** Anroparen begärde uttrycklig omhämtning (DEL 36). */
  | 'FORCED_REFRESH';

@Injectable()
export class BrokerMunicipalityInventoryService {
  private readonly logger = new Logger(BrokerMunicipalityInventoryService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * DEL 34. Ett index är färskt när det är yngre än TTL:n OCH faktiskt lyckades.
   *
   * Ett FAILED-index återanvänds aldrig - då skulle ett tillfälligt nätverksfel
   * frysa kommunen som "misslyckad" i sex timmar. Ett PARTIAL återanvänds
   * däremot: det innehåller riktiga annonser, och att hämta om det direkt hade
   * med största sannolikhet gett samma delvisa resultat igen.
   */
  isFresh(inventory: MunicipalityInventory, now = new Date()): boolean {
    if (inventory.status === BrokerInventoryStatus.FAILED) return false;
    return (
      now.getTime() - inventory.retrievedAt.getTime() <
      BJURFORS_INVENTORY_TTL_MS
    );
  }

  async find(
    municipalityCode: string,
    broker = BJURFORS_BROKER_KEY,
  ): Promise<MunicipalityInventory | null> {
    const row = await this.prisma.brokerMunicipalityInventory.findUnique({
      where: {
        broker_municipalityCode: { broker, municipalityCode },
      },
    });
    if (!row) return null;
    return {
      broker: row.broker,
      municipalityCode: row.municipalityCode,
      municipalityName: row.municipalityName,
      status: row.status,
      checkedUrls: Array.isArray(row.checkedUrls)
        ? (row.checkedUrls as string[])
        : [],
      listings: Array.isArray(row.listings)
        ? (row.listings as unknown as InventoryListing[])
        : [],
      requestsUsed: row.requestsUsed,
      retrievedAt: row.retrievedAt,
      errorMessage: row.errorMessage,
    };
  }

  /**
   * Avgör om ett nytt externt anrop behövs INNAN något anrop görs - så att en
   * återanvändning aldrig kostar en request.
   */
  async resolveFreshness(
    municipalityCode: string,
    forceRefresh: boolean,
    now = new Date(),
    broker = BJURFORS_BROKER_KEY,
  ): Promise<{
    freshness: InventoryFreshness;
    cached: MunicipalityInventory | null;
  }> {
    const cached = await this.find(municipalityCode, broker);
    if (forceRefresh) return { freshness: 'FORCED_REFRESH', cached };
    if (!cached) return { freshness: 'MISSING', cached: null };
    return {
      freshness: this.isFresh(cached, now) ? 'FRESH' : 'STALE',
      cached,
    };
  }

  /**
   * Skriver indexet. Idempotent per (broker, kommun): en omkörning UPPDATERAR
   * alltid samma rad i stället för att lägga till en ny, så en kommun kan
   * indexeras hur många gånger som helst utan att tabellen växer (DEL 50).
   */
  async save(inventory: MunicipalityInventory): Promise<void> {
    const payload = {
      municipalityName: inventory.municipalityName,
      status: inventory.status,
      checkedUrls: inventory.checkedUrls,
      listings: inventory.listings as unknown as object,
      listingCount: inventory.listings.length,
      requestsUsed: inventory.requestsUsed,
      retrievedAt: inventory.retrievedAt,
      errorMessage: inventory.errorMessage,
    };
    await this.prisma.brokerMunicipalityInventory.upsert({
      where: {
        broker_municipalityCode: {
          broker: inventory.broker,
          municipalityCode: inventory.municipalityCode,
        },
      },
      create: {
        broker: inventory.broker,
        municipalityCode: inventory.municipalityCode,
        ...payload,
      },
      update: payload,
    });
    this.logger.log(
      `Mäklarindex sparat: ${inventory.broker}/${inventory.municipalityName} - ${inventory.listings.length} annonser, status ${inventory.status}.`,
    );
  }
}
