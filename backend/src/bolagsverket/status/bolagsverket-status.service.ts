import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { SNAPSHOT_FRESHNESS_THRESHOLDS_DAYS } from '../snapshot/snapshot-freshness';

export interface BolagsverketStatusSummary {
  /** Antal BRF:er med organisationsnummer som har en importerad snapshot. */
  snapshotCount: number;
  /** Totalt antal BRF:er med organisationsnummer (dvs. som TEORETISKT kan ha en snapshot). */
  brfWithOrgNumberCount: number;
  /** ISO-tidsstämpel för senaste SLUTFÖRDA fullständiga massimport, eller null om ingen körts. */
  lastFullImportAt: string | null;
  identityConflictCount: number;
  checkErrorCount: number;
  /** Antal BRF:er med minst en adressavvikelse (gata/postnr/postort DIFFERENT) - se check/derive-check-outcome.ts. */
  addressDiscrepancyCount: number;
  /** Antal snapshots äldre än `staleThresholdDays` (dvs. inte FRESH) - se snapshot/snapshot-freshness.ts. */
  staleSnapshotCount: number;
  /** Gränsen (i dagar) som `staleSnapshotCount` är beräknad utifrån - dokumenterar vad siffran betyder. */
  staleThresholdDays: number;
}

/**
 * READ-ONLY sammanfattning för dashboardpanelen (BRF-005D, krav #7) - slår
 * ihop status från BÅDE import (BolagsverketOrganisation/BulkImportRun) och
 * kontroll (BolagsverketCheckResult) i EN vy, istället för att tvinga
 * användaren att tolka två separata körningspaneler. Undviker medvetet
 * "199 behöver granskas"-typen av summering - se grundprincipen i
 * sprintuppdraget (namnskillnaden är systematisk, inte en verklig risk).
 */
@Injectable()
export class BolagsverketStatusService {
  constructor(private readonly prisma: PrismaService) {}

  async getSummary(): Promise<BolagsverketStatusSummary> {
    const staleThreshold = new Date(
      Date.now() -
        SNAPSHOT_FRESHNESS_THRESHOLDS_DAYS.fresh * 24 * 60 * 60 * 1000,
    );

    const [
      snapshotCount,
      brfWithOrgNumberCount,
      lastFullImport,
      identityConflictCount,
      checkErrorCount,
      addressDiscrepancyCount,
      staleSnapshotCount,
    ] = await Promise.all([
      this.prisma.bolagsverketOrganisation.count(),
      this.prisma.brf.count({ where: { organisationNumber: { not: null } } }),
      this.prisma.bolagsverketBulkImportRun.findFirst({
        where: { status: 'COMPLETED' },
        orderBy: { completedAt: 'desc' },
        select: { completedAt: true },
      }),
      this.prisma.bolagsverketCheckResult.count({
        where: { outcome: 'IDENTITY_CONFLICT' },
      }),
      this.prisma.bolagsverketCheckResult.count({
        where: { outcome: 'CHECK_ERROR' },
      }),
      this.prisma.bolagsverketCheckResult.count({
        where: { addressDifferentCount: { gt: 0 } },
      }),
      this.prisma.bolagsverketOrganisation.count({
        where: { fetchedAt: { lt: staleThreshold } },
      }),
    ]);

    return {
      snapshotCount,
      brfWithOrgNumberCount,
      lastFullImportAt: lastFullImport?.completedAt?.toISOString() ?? null,
      identityConflictCount,
      checkErrorCount,
      addressDiscrepancyCount,
      staleSnapshotCount,
      staleThresholdDays: SNAPSHOT_FRESHNESS_THRESHOLDS_DAYS.fresh,
    };
  }
}
