import { Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import {
  OfficialStatisticMetric,
  Prisma,
} from '../../../generated/prisma/client';
import { ScbStatisticsClient } from './scb-statistics-client';
import { ScbApiError } from './scb-statistics.errors';
import {
  readJsonStat2Value,
  sumJsonStat2OverDimension,
} from './scb-json-stat2';
import type { JsonStat2Dataset } from './scb-json-stat2';
import { SCB_METRIC_TABLES, SCB_MUNICIPALITIES } from './scb-tables';
import type { ScbMetricTableConfig, ScbMunicipality } from './scb-tables';

const SOURCE = 'SCB';

interface SnapshotRow {
  metric: OfficialStatisticMetric;
  tableId: string;
  geographyCode: string;
  geographyName: string;
  period: string;
  breakdown: string;
  value: number;
  unit: string;
  dimensions: Prisma.InputJsonValue | undefined;
  sourceUpdatedAt: Date | null;
  fetchedAt: Date;
}

export interface ScbMetricRefreshResult {
  metric: OfficialStatisticMetric;
  tableId: string;
  dataPoints: number;
  error?: string;
}

export interface ScbRefreshSummary {
  source: typeof SOURCE;
  municipalities: number;
  metrics: ScbMetricRefreshResult[];
  inserted: number;
  updated: number;
  unchanged: number;
  latestPeriod: string | null;
  refreshedAt: string;
}

/**
 * BRF-020C DEL 7/21: hämtar, validerar och upserterar SCB-snapshots.
 * Varje METRIC (en egen SCB-tabellfråga) hanteras i sin EGEN transaktion -
 * misslyckas en metric (nätverksfel, oväntat svar) rullas ENDAST dess
 * egna, ännu inte committade rader tillbaka; redan lyckade metrics
 * påverkas inte, och INGA befintliga rader raderas/nollställs. Fel
 * rapporteras per metric i svaret istället för att kasta och tappa hela
 * körningens resultat.
 */
@Injectable()
export class ScbRefreshService {
  private readonly logger = new Logger(ScbRefreshService.name);
  /**
   * Injicerbar (med `@Optional()`, defaultar till de RIKTIGA, live-
   * verifierade SCB-tabellerna) uteslutande för att tester ska kunna byta
   * ut den mot en fixtur-konfiguration med PÅHITTADE tabell-id:n - annars
   * skulle ett testanrop skriva över de RIKTIGA, redan live-verifierade
   * TAB824/TAB822/TAB628-snapshotraderna med testdata (§DEL 23: "Tester
   * får INTE bero på live SCB", vilket också innebär att de aldrig ska
   * KUNNA korrumpera riktig, tidigare hämtad SCB-data).
   */
  private readonly metricTables: ScbMetricTableConfig[];
  /** Samma injicerbarhets-motivering som `metricTables` ovan - annars skulle testers fixtur-data behöva använda de RIKTIGA kommunkoderna. */
  private readonly municipalities: ScbMunicipality[];

  constructor(
    private readonly prisma: PrismaService,
    private readonly client: ScbStatisticsClient,
    @Optional() metricTables?: ScbMetricTableConfig[],
    @Optional() municipalities?: ScbMunicipality[],
  ) {
    this.metricTables = metricTables ?? SCB_METRIC_TABLES;
    this.municipalities = municipalities ?? SCB_MUNICIPALITIES;
  }

  async refresh(): Promise<ScbRefreshSummary> {
    let inserted = 0;
    let updated = 0;
    let unchanged = 0;
    let latestPeriod: string | null = null;
    const metrics: ScbMetricRefreshResult[] = [];

    for (const config of this.metricTables) {
      try {
        const rows = await this.fetchRows(config);
        const result = await this.upsertRows(rows);
        inserted += result.inserted;
        updated += result.updated;
        unchanged += result.unchanged;
        for (const row of rows) {
          if (!latestPeriod || row.period > latestPeriod)
            latestPeriod = row.period;
        }
        metrics.push({
          metric: config.metric,
          tableId: config.tableId,
          dataPoints: rows.length,
        });
      } catch (err) {
        const message =
          err instanceof ScbApiError
            ? `${err.reason}: ${err.message}`
            : (err as Error).message;
        this.logger.warn(
          `SCB-refresh misslyckades för ${config.metric} (${config.tableId}): ${message}`,
        );
        metrics.push({
          metric: config.metric,
          tableId: config.tableId,
          dataPoints: 0,
          error: message,
        });
      }
    }

    return {
      source: SOURCE,
      municipalities: this.municipalities.length,
      metrics,
      inserted,
      updated,
      unchanged,
      latestPeriod,
      refreshedAt: new Date().toISOString(),
    };
  }

  private async fetchRows(
    config: ScbMetricTableConfig,
  ): Promise<SnapshotRow[]> {
    const metadata = await this.client.getTableMetadata(config.tableId);
    const sourceUpdatedAt = metadata.updated
      ? new Date(metadata.updated)
      : null;
    const dimensions =
      metadata.note && metadata.note.length > 0
        ? { scbNote: metadata.note }
        : undefined;

    const municipalityCodes = this.municipalities.map((m) => m.code);
    const valuecodes: Record<string, string[]> = {
      Region: municipalityCodes,
      ContentsCode: [config.contentsCode],
      Tid: ['*'],
    };
    if (config.fixedDimensions) {
      for (const [dim, code] of Object.entries(config.fixedDimensions)) {
        valuecodes[dim] = [code];
      }
    }
    if (config.breakdownDimension) {
      valuecodes[config.breakdownDimension] = ['*'];
    }
    if (config.sumOverDimension) {
      valuecodes[config.sumOverDimension.dimension] =
        config.sumOverDimension.codes;
    }

    const dataset = await this.client.getTableData(config.tableId, valuecodes);
    const fetchedAt = new Date();
    return this.buildRows(
      config,
      dataset,
      fetchedAt,
      sourceUpdatedAt,
      dimensions,
    );
  }

  private buildRows(
    config: ScbMetricTableConfig,
    dataset: JsonStat2Dataset,
    fetchedAt: Date,
    sourceUpdatedAt: Date | null,
    dimensions: Prisma.InputJsonValue | undefined,
  ): SnapshotRow[] {
    const rows: SnapshotRow[] = [];
    const tidDim = dataset.dimension.Tid;
    if (!tidDim) {
      throw new Error(
        `SCB-svaret för ${config.tableId} saknar Tid-dimensionen.`,
      );
    }
    const periodCodes = Object.keys(tidDim.category.index);

    const breakdownCodes: Array<string | null> = config.breakdownDimension
      ? Object.keys(
          dataset.dimension[config.breakdownDimension]?.category.index ?? {},
        )
      : [null];
    if (config.breakdownDimension && breakdownCodes.length === 0) {
      throw new Error(
        `SCB-svaret för ${config.tableId} saknar breakdown-dimensionen "${config.breakdownDimension}".`,
      );
    }

    for (const municipality of this.municipalities) {
      for (const period of periodCodes) {
        for (const breakdownCode of breakdownCodes) {
          const selector: Record<string, string> = {
            Region: municipality.code,
            ContentsCode: config.contentsCode,
            Tid: period,
            ...(config.fixedDimensions ?? {}),
          };
          if (breakdownCode !== null && config.breakdownDimension) {
            selector[config.breakdownDimension] = breakdownCode;
          }

          let value: number;
          if (config.sumOverDimension) {
            value = sumJsonStat2OverDimension(
              dataset,
              config.sumOverDimension.dimension,
              selector,
            );
          } else {
            const raw = readJsonStat2Value(dataset, selector);
            if (raw === null) continue; // uppgift saknas för denna cell - hittar ingen rad, gissar inget värde.
            value = raw;
          }

          rows.push({
            metric: config.metric,
            tableId: config.tableId,
            geographyCode: municipality.code,
            geographyName: municipality.name,
            period,
            breakdown: breakdownCode ?? '',
            value,
            unit: config.unit,
            dimensions,
            sourceUpdatedAt,
            fetchedAt,
          });
        }
      }
    }
    return rows;
  }

  /**
   * En transaktion PER METRIC (inte per rad, inte för hela refreshen) -
   * se filkommentaren för motiveringen.
   */
  private async upsertRows(
    rows: SnapshotRow[],
  ): Promise<{ inserted: number; updated: number; unchanged: number }> {
    let inserted = 0;
    let updated = 0;
    let unchanged = 0;

    await this.prisma.$transaction(async (tx) => {
      for (const row of rows) {
        const key = {
          source_sourceTable_metric_geographyCode_period_breakdown: {
            source: SOURCE,
            sourceTable: row.tableId,
            metric: row.metric,
            geographyCode: row.geographyCode,
            period: row.period,
            breakdown: row.breakdown,
          },
        };
        const existing = await tx.officialStatisticSnapshot.findUnique({
          where: key,
        });
        await tx.officialStatisticSnapshot.upsert({
          where: key,
          create: {
            source: SOURCE,
            sourceTable: row.tableId,
            metric: row.metric,
            geographyCode: row.geographyCode,
            geographyName: row.geographyName,
            period: row.period,
            breakdown: row.breakdown,
            value: row.value,
            unit: row.unit,
            dimensions: row.dimensions,
            sourceUpdatedAt: row.sourceUpdatedAt,
            fetchedAt: row.fetchedAt,
          },
          update: {
            geographyName: row.geographyName,
            value: row.value,
            unit: row.unit,
            dimensions: row.dimensions,
            sourceUpdatedAt: row.sourceUpdatedAt,
            fetchedAt: row.fetchedAt,
          },
        });

        if (!existing) {
          inserted++;
        } else if (Number(existing.value) !== row.value) {
          updated++;
        } else {
          unchanged++;
        }
      }
    });

    return { inserted, updated, unchanged };
  }
}
