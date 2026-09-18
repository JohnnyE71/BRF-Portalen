import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { classifyBrfActivity } from './brf-activity-classification';

/**
 * BRF-088 DEL 1: EN gemensam, delad backend-service för activity population
 * metrics - byggd ovanpå `classifyBrfActivity()` (BRF-085/087B, HELT
 * OFÖRÄNDRAD). Läser UTESLUTANDE redan lagrad `BolagsverketOrganisation`-
 * evidens (DEL 21: 0 externa anrop, 0 N+1 - EN batch-fråga för `Brf`, EN
 * för samtliga snapshots, oavsett population). Ingen ny datainsamling,
 * ingen ny klassificeringslogik - detta är REN aggregering av ett redan
 * etablerat, kanoniskt resultat.
 *
 * DEL 3: `totalRecords` här är ALLTID `Brf`-registerpopulationen (samma
 * begrepp som `DashboardService.getOverview()`s `brfCount`) - blandas
 * ALDRIG med SCB-täckning (ett separat, oförändrat mått som fortsatt
 * beräknas i `DashboardService` via `ScbCoverageService`/
 * `MunicipalityDiscoverySummaryService`).
 */

export interface BrfActivityMetrics {
  totalRecords: number;
  verifiedActive: number;
  verifiedInactive: number;
  unknownActivity: number;
  /** (verifiedActive + verifiedInactive) / totalRecords * 100. `null` endast om totalRecords===0. */
  verificationCoveragePercent: number | null;
}

export interface MunicipalityBrfActivityMetrics extends BrfActivityMetrics {
  municipality: string;
}

function roundTo1(value: number): number {
  return Math.round(value * 10) / 10;
}

function aggregate(
  statuses: readonly ('VERIFIED_ACTIVE' | 'VERIFIED_INACTIVE' | 'UNKNOWN')[],
): BrfActivityMetrics {
  const totalRecords = statuses.length;
  let verifiedActive = 0;
  let verifiedInactive = 0;
  let unknownActivity = 0;
  for (const s of statuses) {
    if (s === 'VERIFIED_ACTIVE') verifiedActive += 1;
    else if (s === 'VERIFIED_INACTIVE') verifiedInactive += 1;
    else unknownActivity += 1;
  }
  return {
    totalRecords,
    verifiedActive,
    verifiedInactive,
    unknownActivity,
    verificationCoveragePercent:
      totalRecords > 0
        ? roundTo1(((verifiedActive + verifiedInactive) / totalRecords) * 100)
        : null,
  };
}

@Injectable()
export class BrfActivityMetricsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Läser HELA populationen (samtliga `Brf` + samtliga snapshots) i EN batch - återanvänds av både global och per-kommun-beräkningen. */
  private async loadClassifications(): Promise<
    {
      municipality: string | null;
      status: 'VERIFIED_ACTIVE' | 'VERIFIED_INACTIVE' | 'UNKNOWN';
    }[]
  > {
    const [allBrf, snapshots] = await Promise.all([
      this.prisma.brf.findMany({ select: { id: true, municipality: true } }),
      this.prisma.bolagsverketOrganisation.findMany({
        select: { brfId: true, status: true },
      }),
    ]);
    const snapshotByBrfId = new Map(snapshots.map((s) => [s.brfId, s]));
    return allBrf.map((brf) => ({
      municipality: brf.municipality,
      status: classifyBrfActivity({
        snapshot: snapshotByBrfId.get(brf.id) ?? null,
      }).status,
    }));
  }

  /** DEL 1: globala metrics - hela `Brf`-registret, oavsett kommun. */
  async getGlobalMetrics(): Promise<BrfActivityMetrics> {
    const rows = await this.loadClassifications();
    return aggregate(rows.map((r) => r.status));
  }

  /** DEL 1 (scopad variant): globala metrics filtrerade till EN kommun - samma "en gemensam service"-krav, återanvänds av `DashboardService` för en vald kommun. */
  async getMetricsForMunicipality(
    municipalityName: string,
  ): Promise<BrfActivityMetrics> {
    const rows = await this.loadClassifications();
    return aggregate(
      rows
        .filter((r) => r.municipality === municipalityName)
        .map((r) => r.status),
    );
  }

  /** DEL 2: metrics per kommun - EN rad per kommun som har minst 1 `Brf`. */
  async getMunicipalityMetrics(): Promise<MunicipalityBrfActivityMetrics[]> {
    const rows = await this.loadClassifications();
    const byMunicipality = new Map<string, typeof rows>();
    for (const row of rows) {
      if (!row.municipality) continue;
      const list = byMunicipality.get(row.municipality) ?? [];
      list.push(row);
      byMunicipality.set(row.municipality, list);
    }
    return [...byMunicipality.entries()]
      .map(([municipality, municipalityRows]) => ({
        municipality,
        ...aggregate(municipalityRows.map((r) => r.status)),
      }))
      .sort((a, b) => b.totalRecords - a.totalRecords);
  }
}
