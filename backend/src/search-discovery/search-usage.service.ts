import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { SearchCostConfig, roundToOre } from './search-cost-config';

/**
 * BRF-024E0 DEL 10-18: skriver/läser SearchProviderUsage. Skriver ALDRIG
 * apiKey/svarspayload (DEL 10/24). ENDAST BRAVE_API (dvs. en faktiskt
 * konfigurerad, icke-disabled provider som gjorde >=1 riktigt anrop) skriver
 * en rad - se search-discovery.service.ts:s anrop till recordRun(). Ingen
 * generell "vilken metod skapade detta"-kolumn behövs eftersom
 * DisabledSearchProvider/GOOGLE_MANUAL/KNOWN_SOURCES_ONLY per definition
 * aldrig når hit (DEL 22/23 - "Registrera inte Google-manual som Brave
 * API-usage").
 */

export interface UsageAggregate {
  requestCount: number;
  successCount: number;
  failureCount: number;
  estimatedCostSek: number;
  runCount: number;
}

export interface MunicipalityUsageBreakdown extends UsageAggregate {
  municipalityCode: string;
  municipalityName: string | null;
}

export interface ProviderUsageBreakdown extends UsageAggregate {
  provider: string;
}

/** BRF-024E1 DEL 19: skiljer Steg 2 (webbplatssökning) från Steg 4 (extern dokumentsökning) på aggregerad nivå. `null` = äldre/ospecificerad rad (BRF-024E0). */
export interface IntentUsageBreakdown extends UsageAggregate {
  intent: string | null;
}

const EMPTY_AGGREGATE: UsageAggregate = {
  requestCount: 0,
  successCount: 0,
  failureCount: 0,
  estimatedCostSek: 0,
  runCount: 0,
};

export interface RecordRunInput {
  provider: string;
  requestCount: number;
  successCount: number;
  failureCount: number;
  municipalityCode: string | null;
  municipalityName: string | null;
  brfCount: number;
  /** BRF-024E1 DEL 19: 'OFFICIAL_WEBSITE' | 'ANNUAL_REPORT_EXTERNAL' | undefined (BRF-024E0-anropare skickar inget - lagras som null). */
  intent?: string;
}

@Injectable()
export class SearchUsageService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * DEL 10/11: EN rad per faktisk körning. Anropas ENDAST när requestCount
   * > 0 (se search-discovery.service.ts) - en körning där providern aldrig
   * konfigurerades, eller där ingen BRF behövde sökas, skapar ingen rad.
   */
  async recordRun(
    input: RecordRunInput,
    costConfig: SearchCostConfig,
  ): Promise<void> {
    if (input.requestCount <= 0) return;
    await this.prisma.searchProviderUsage.create({
      data: {
        provider: input.provider,
        requestCount: input.requestCount,
        successCount: input.successCount,
        failureCount: input.failureCount,
        costPer1000RequestsSekAtRunTime: costConfig.costPer1000RequestsSek,
        estimatedCostSek: roundToOre(
          input.requestCount * costConfig.costPerRequestSek,
        ),
        municipalityCode: input.municipalityCode,
        municipalityName: input.municipalityName,
        brfCount: input.brfCount,
        intent: input.intent ?? null,
      },
    });
  }

  private aggregate(
    rows: {
      requestCount: number;
      successCount: number;
      failureCount: number;
      estimatedCostSek: number;
    }[],
  ): UsageAggregate {
    return rows.reduce<UsageAggregate>(
      (acc, r) => ({
        requestCount: acc.requestCount + r.requestCount,
        successCount: acc.successCount + r.successCount,
        failureCount: acc.failureCount + r.failureCount,
        estimatedCostSek: roundToOre(acc.estimatedCostSek + r.estimatedCostSek),
        runCount: acc.runCount + 1,
      }),
      { ...EMPTY_AGGREGATE },
    );
  }

  /** DEL 15: kalenderperiod från createdAt - denna månad / förra månaden / totalt. */
  async getMonthlySummary(): Promise<{
    thisMonth: UsageAggregate;
    lastMonth: UsageAggregate;
    total: UsageAggregate;
  }> {
    const now = new Date();
    const startOfThisMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const startOfLastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);

    const [thisMonthRows, lastMonthRows, allRows] = await Promise.all([
      this.prisma.searchProviderUsage.findMany({
        where: { createdAt: { gte: startOfThisMonth } },
        select: {
          requestCount: true,
          successCount: true,
          failureCount: true,
          estimatedCostSek: true,
        },
      }),
      this.prisma.searchProviderUsage.findMany({
        where: {
          createdAt: { gte: startOfLastMonth, lt: startOfThisMonth },
        },
        select: {
          requestCount: true,
          successCount: true,
          failureCount: true,
          estimatedCostSek: true,
        },
      }),
      this.prisma.searchProviderUsage.findMany({
        select: {
          requestCount: true,
          successCount: true,
          failureCount: true,
          estimatedCostSek: true,
        },
      }),
    ]);

    return {
      thisMonth: this.aggregate(thisMonthRows),
      lastMonth: this.aggregate(lastMonthRows),
      total: this.aggregate(allRows),
    };
  }

  /** DEL 17: kompakt breakdown per kommun - ENDAST verkliga körningar (municipalityCode=null exkluderas, blandas aldrig in som en falsk "okänd kommun"-rad). */
  async getByMunicipality(): Promise<MunicipalityUsageBreakdown[]> {
    const rows = await this.prisma.searchProviderUsage.findMany({
      where: { municipalityCode: { not: null } },
      select: {
        municipalityCode: true,
        municipalityName: true,
        requestCount: true,
        successCount: true,
        failureCount: true,
        estimatedCostSek: true,
      },
    });
    const byCode = new Map<string, MunicipalityUsageBreakdown>();
    for (const row of rows) {
      const code = row.municipalityCode as string;
      const existing = byCode.get(code);
      if (existing) {
        existing.requestCount += row.requestCount;
        existing.successCount += row.successCount;
        existing.failureCount += row.failureCount;
        existing.estimatedCostSek = roundToOre(
          existing.estimatedCostSek + row.estimatedCostSek,
        );
        existing.runCount += 1;
      } else {
        byCode.set(code, {
          municipalityCode: code,
          municipalityName: row.municipalityName,
          requestCount: row.requestCount,
          successCount: row.successCount,
          failureCount: row.failureCount,
          estimatedCostSek: row.estimatedCostSek,
          runCount: 1,
        });
      }
    }
    return [...byCode.values()].sort((a, b) => b.requestCount - a.requestCount);
  }

  /** DEL 16: breakdown per provider - modellen är provider-agnostisk även om endast "brave" förekommer idag. */
  async getByProvider(): Promise<ProviderUsageBreakdown[]> {
    const rows = await this.prisma.searchProviderUsage.findMany({
      select: {
        provider: true,
        requestCount: true,
        successCount: true,
        failureCount: true,
        estimatedCostSek: true,
      },
    });
    const byProvider = new Map<string, ProviderUsageBreakdown>();
    for (const row of rows) {
      const existing = byProvider.get(row.provider);
      if (existing) {
        existing.requestCount += row.requestCount;
        existing.successCount += row.successCount;
        existing.failureCount += row.failureCount;
        existing.estimatedCostSek = roundToOre(
          existing.estimatedCostSek + row.estimatedCostSek,
        );
        existing.runCount += 1;
      } else {
        byProvider.set(row.provider, {
          provider: row.provider,
          requestCount: row.requestCount,
          successCount: row.successCount,
          failureCount: row.failureCount,
          estimatedCostSek: row.estimatedCostSek,
          runCount: 1,
        });
      }
    }
    return [...byProvider.values()].sort(
      (a, b) => b.requestCount - a.requestCount,
    );
  }

  /** BRF-024E1 DEL 19/20: breakdown per intent (OFFICIAL_WEBSITE/ANNUAL_REPORT_EXTERNAL/null). */
  async getByIntent(): Promise<IntentUsageBreakdown[]> {
    const rows = await this.prisma.searchProviderUsage.findMany({
      select: {
        intent: true,
        requestCount: true,
        successCount: true,
        failureCount: true,
        estimatedCostSek: true,
      },
    });
    const byIntent = new Map<string, IntentUsageBreakdown>();
    for (const row of rows) {
      const key = row.intent ?? '__null__';
      const existing = byIntent.get(key);
      if (existing) {
        existing.requestCount += row.requestCount;
        existing.successCount += row.successCount;
        existing.failureCount += row.failureCount;
        existing.estimatedCostSek = roundToOre(
          existing.estimatedCostSek + row.estimatedCostSek,
        );
        existing.runCount += 1;
      } else {
        byIntent.set(key, {
          intent: row.intent,
          requestCount: row.requestCount,
          successCount: row.successCount,
          failureCount: row.failureCount,
          estimatedCostSek: row.estimatedCostSek,
          runCount: 1,
        });
      }
    }
    return [...byIntent.values()].sort(
      (a, b) => b.requestCount - a.requestCount,
    );
  }

  /** DEL 20: ackumulerad kostnad denna kalendermånad - för att avgöra om en NY körning skulle passera varningstaket. */
  async getThisMonthCostSek(): Promise<number> {
    const { thisMonth } = await this.getMonthlySummary();
    return thisMonth.estimatedCostSek;
  }
}
