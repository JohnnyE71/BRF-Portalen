import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OfficialStatisticMetric } from '../../generated/prisma/client';
import { SCB_MUNICIPALITIES, ScbMunicipality } from './scb/scb-tables';

/**
 * BRF-020C DEL 8/9/10: read-only läsning. Frontend känner INTE till SCB-
 * tabell-id:n eller json-stat2 - allt normaliseras här till enkla,
 * generella DTO:er. Blandar ALDRIG SCB-data och portaldata i samma fält -
 * de hålls i separata `scb`/`portal`-block genomgående (§DEL 9/10).
 * Visar ALDRIG en beräknad coverage-procent mot en extern population -
 * ingen officiell BRF-population finns ännu (BRF-020B2: ACCESS_REQUIRED).
 */

export interface OfficialMetricPoint {
  metric: OfficialStatisticMetric;
  value: number;
  unit: string;
  period: string;
  breakdown: string;
  source: string;
  sourceTable: string;
  sourceUpdatedAt: string | null;
  fetchedAt: string;
}

export interface DerivedMetricPoint {
  isDerived: true;
  definition: string;
  value: number;
  unit: 'andel';
  period: string;
  numerator: OfficialMetricPoint;
  denominator: OfficialMetricPoint;
}

/**
 * BRF-020C DEL 5/23: ren funktion (exporterad separat för att kunna
 * testas utan databas/kommunlista) - "andel bostadsrätt" är ett DERIVED
 * mått, beräknat lokalt från två redan hämtade SCB-snapshots, ingen egen
 * SCB-tabell finns för detta. Kräver att BÅDA mätpunkterna gäller SAMMA
 * period - annars returneras `null` (hellre "saknas" än en missvisande
 * kvot mellan olika år).
 */
export function computeTenureBrfShare(
  numerator: OfficialMetricPoint | null,
  denominator: OfficialMetricPoint | null,
): DerivedMetricPoint | null {
  if (!numerator || !denominator) return null;
  if (numerator.period !== denominator.period) return null;
  if (denominator.value === 0) return null;
  return {
    isDerived: true,
    definition:
      'Beräknat lokalt: bostadsrätter / bostäder totalt (SCB:s bostadsbestånd efter upplåtelseform, TAB824).',
    value: numerator.value / denominator.value,
    unit: 'andel',
    period: numerator.period,
    numerator,
    denominator,
  };
}

export interface MunicipalityScbBlock {
  population: OfficialMetricPoint | null;
  dwellingsTotal: OfficialMetricPoint | null;
  dwellingsTenureBrf: OfficialMetricPoint | null;
  tenureBrfShare: DerivedMetricPoint | null;
}

export interface MunicipalityPortalBlock {
  brfCount: number;
  candidateCount: number;
  candidatesByStatus: Record<string, number>;
  // BRF-020C2 DEL 7: Bolagsverkets verifieringsutfall - MEDVETET en separat
  // dimension från `candidatesByStatus` (granskningskö-status). Samma
  // åtskillnad som redan gäller i BrfCandidate-modellen (§BRF-019E) -
  // en kandidat kan t.ex. ha candidateStatus=PENDING OCH
  // verificationOutcome=VERIFIED_BRF samtidigt (väntar på mänsklig
  // granskning trots att Bolagsverket redan bekräftat organisationsformen).
  verifiedBrfCandidateCount: number;
  notBrfCandidateCount: number;
  identityConflictCandidateCount: number;
  documentCount: number;
  documentCandidateCount: number;
  asOf: string;
}

export interface MunicipalityStatistics {
  code: string;
  name: string;
  scb: MunicipalityScbBlock;
  portal: MunicipalityPortalBlock;
}

export interface TimeSeriesPoint {
  period: string;
  breakdown: string;
  value: number;
}

export interface TimeSeriesResult {
  metric: OfficialStatisticMetric;
  geographyCode: string;
  geographyName: string;
  unit: string | null;
  source: string;
  sourceTable: string | null;
  // BRF-020C2 DEL 9: senaste hämtnings-/källuppdateringstidpunkt bland de
  // ingående raderna - gör källsektionen möjlig även för mått (t.ex.
  // DWELLINGS_BY_BUILDING_PERIOD) som saknar en enskild "senaste punkt"
  // via getLatestMetricPoint (flera breakdown-rader per period).
  fetchedAt: string | null;
  sourceUpdatedAt: string | null;
  points: TimeSeriesPoint[];
}

@Injectable()
export class StatisticsService {
  constructor(private readonly prisma: PrismaService) {}

  getMunicipalities(): ScbMunicipality[] {
    return SCB_MUNICIPALITIES;
  }

  async getOverview() {
    const latestSnapshot =
      await this.prisma.officialStatisticSnapshot.findFirst({
        orderBy: { fetchedAt: 'desc' },
        select: { source: true, fetchedAt: true, sourceUpdatedAt: true },
      });
    const totalSnapshots = await this.prisma.officialStatisticSnapshot.count();
    return {
      municipalities: SCB_MUNICIPALITIES,
      scb: {
        hasData: totalSnapshots > 0,
        lastFetchedAt: latestSnapshot?.fetchedAt.toISOString() ?? null,
        lastSourceUpdatedAt:
          latestSnapshot?.sourceUpdatedAt?.toISOString() ?? null,
      },
    };
  }

  async getMunicipalityStatistics(
    code: string,
  ): Promise<MunicipalityStatistics | null> {
    const municipality = SCB_MUNICIPALITIES.find((m) => m.code === code);
    if (!municipality) return null;
    return this.buildMunicipalityStatistics(municipality);
  }

  async getAllMunicipalitiesStatistics(): Promise<MunicipalityStatistics[]> {
    return Promise.all(
      SCB_MUNICIPALITIES.map((m) => this.buildMunicipalityStatistics(m)),
    );
  }

  async getTimeSeries(
    metric: OfficialStatisticMetric,
    geographyCode: string,
  ): Promise<TimeSeriesResult> {
    const municipality = SCB_MUNICIPALITIES.find(
      (m) => m.code === geographyCode,
    );
    const rows = await this.prisma.officialStatisticSnapshot.findMany({
      where: { metric, geographyCode },
      orderBy: [{ period: 'asc' }, { breakdown: 'asc' }],
    });
    const latestFetchedAt = rows.reduce<Date | null>(
      (max, r) => (max === null || r.fetchedAt > max ? r.fetchedAt : max),
      null,
    );
    const latestSourceUpdatedAt = rows.reduce<Date | null>((max, r) => {
      if (!r.sourceUpdatedAt) return max;
      return max === null || r.sourceUpdatedAt > max ? r.sourceUpdatedAt : max;
    }, null);
    return {
      metric,
      geographyCode,
      geographyName:
        municipality?.name ?? rows[0]?.geographyName ?? geographyCode,
      unit: rows[0]?.unit ?? null,
      source: rows[0]?.source ?? 'SCB',
      sourceTable: rows[0]?.sourceTable ?? null,
      fetchedAt: latestFetchedAt?.toISOString() ?? null,
      sourceUpdatedAt: latestSourceUpdatedAt?.toISOString() ?? null,
      points: rows.map((r) => ({
        period: r.period,
        breakdown: r.breakdown,
        value: Number(r.value),
      })),
    };
  }

  private async buildMunicipalityStatistics(
    municipality: ScbMunicipality,
  ): Promise<MunicipalityStatistics> {
    const [population, dwellingsTotal, dwellingsTenureBrf, portal] =
      await Promise.all([
        this.getLatestMetricPoint(
          OfficialStatisticMetric.POPULATION,
          municipality.code,
        ),
        this.getLatestMetricPoint(
          OfficialStatisticMetric.DWELLINGS_TOTAL,
          municipality.code,
        ),
        this.getLatestMetricPoint(
          OfficialStatisticMetric.DWELLINGS_TENURE_BRF,
          municipality.code,
        ),
        this.getPortalBlock(municipality.name),
      ]);

    const tenureBrfShare = this.buildTenureShare(
      dwellingsTenureBrf,
      dwellingsTotal,
    );

    return {
      code: municipality.code,
      name: municipality.name,
      scb: { population, dwellingsTotal, dwellingsTenureBrf, tenureBrfShare },
      portal,
    };
  }

  /**
   * DEL5: "andel bostadsrätt" är ett DERIVED mått, beräknat lokalt från två
   * redan hämtade SCB-snapshots - ingen egen SCB-tabell finns för detta.
   * Markeras uttryckligen `isDerived: true` med en förklarande `definition`
   * (§DEL16). Kräver att BÅDA ingående mätpunkterna gäller SAMMA period -
   * annars redovisas ingen andel (hellre "saknas" än en missvisande
   * kvot mellan olika år).
   */
  private buildTenureShare(
    numerator: OfficialMetricPoint | null,
    denominator: OfficialMetricPoint | null,
  ): DerivedMetricPoint | null {
    return computeTenureBrfShare(numerator, denominator);
  }

  private async getLatestMetricPoint(
    metric: OfficialStatisticMetric,
    geographyCode: string,
  ): Promise<OfficialMetricPoint | null> {
    const row = await this.prisma.officialStatisticSnapshot.findFirst({
      where: { metric, geographyCode, breakdown: '' },
      orderBy: { period: 'desc' },
    });
    if (!row) return null;
    return {
      metric: row.metric,
      value: Number(row.value),
      unit: row.unit,
      period: row.period,
      breakdown: row.breakdown,
      source: row.source,
      sourceTable: row.sourceTable,
      sourceUpdatedAt: row.sourceUpdatedAt?.toISOString() ?? null,
      fetchedAt: row.fetchedAt.toISOString(),
    };
  }

  /**
   * DEL9/10: portalens EGNA, aktuella siffror - läses direkt från Brf/
   * BrfCandidate/Document/DocumentCandidate. ALDRIG jämfört mot en
   * officiell population här (ingen coverage-%, se filkommentaren).
   */
  private async getPortalBlock(
    municipalityName: string,
  ): Promise<MunicipalityPortalBlock> {
    const [
      brfCount,
      candidatesByStatusRaw,
      verifiedBrfCandidateCount,
      notBrfCandidateCount,
      identityConflictCandidateCount,
      documentCount,
      documentCandidateCount,
    ] = await Promise.all([
      this.prisma.brf.count({ where: { municipality: municipalityName } }),
      this.prisma.brfCandidate.groupBy({
        by: ['candidateStatus'],
        where: { municipality: municipalityName },
        _count: { _all: true },
      }),
      this.prisma.brfCandidate.count({
        where: {
          municipality: municipalityName,
          verificationOutcome: 'VERIFIED_BRF',
        },
      }),
      this.prisma.brfCandidate.count({
        where: {
          municipality: municipalityName,
          verificationOutcome: 'NOT_BRF',
        },
      }),
      this.prisma.brfCandidate.count({
        where: {
          municipality: municipalityName,
          verificationOutcome: 'IDENTITY_CONFLICT',
        },
      }),
      this.prisma.document.count({
        where: { brf: { municipality: municipalityName } },
      }),
      this.prisma.documentCandidate.count({
        where: { brf: { municipality: municipalityName } },
      }),
    ]);

    const candidatesByStatus: Record<string, number> = {};
    let candidateCount = 0;
    for (const group of candidatesByStatusRaw) {
      candidatesByStatus[group.candidateStatus] = group._count._all;
      candidateCount += group._count._all;
    }

    return {
      brfCount,
      candidateCount,
      candidatesByStatus,
      verifiedBrfCandidateCount,
      notBrfCandidateCount,
      identityConflictCandidateCount,
      documentCount,
      documentCandidateCount,
      asOf: new Date().toISOString(),
    };
  }
}
