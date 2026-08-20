import { Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ScbStatisticsClient } from '../statistics/scb/scb-statistics-client';
import { normalizeMunicipalityName } from '../brf-discovery/municipality-normalize';
import { Municipality } from '../../generated/prisma/client';

// BRF-019I2 DEL 1: live-verifierade SCB PxWebApi v2-kodlistor (samma API
// som ScbStatisticsClient redan använder, BRF-020C) - `vs_RegionKommun07
// EjAggr` innehöll exakt 290 rader och `vs_RegionLän99EjAggr` exakt 21 vid
// verifieringen, och samtliga 290 kommunkoders första två siffror
// matchade EXAKT en av de 21 länskoderna (ingen avvikelse) - se
// DOKUMENTATION.md för fyndet. INGA tredjepartslistor.
const KOMMUN_CODELIST_ID = 'vs_RegionKommun07EjAggr';
const LAN_CODELIST_ID = 'vs_RegionLän99EjAggr';
// §DEL 13: en uppenbart trasig/ofullständig SCB-hämtning får ALDRIG
// inaktivera befintliga kommuner - 250 ger gott om marginal under det
// verifierade facit-antalet 290 utan att vara så lågt att en verkligt
// trasig hämtning (t.ex. bara ett läns kommuner) råkar passera.
const MIN_PLAUSIBLE_MUNICIPALITY_COUNT = 250;

export interface MunicipalityRefreshSummary {
  source: string;
  totalFromSource: number;
  inserted: number;
  updated: number;
  unchanged: number;
  deactivated: number;
  refreshedAt: string;
}

/**
 * BRF-019I2: officiellt svenskt kommunregister - hämtas från SCB:s egna
 * kodlistor (§DEL 1), ingen kommun hårdkodas i produktionskoden (§DEL 3).
 * Manuell refresh (§DEL 13, ingen schemaläggning) - idempotent (upsert på
 * `code`), och en misslyckad/orimligt liten hämtning rör ALDRIG befintliga
 * rader (varken skriver över eller inaktiverar) - se `refresh()`.
 */
@Injectable()
export class MunicipalityRegistryService {
  private readonly logger = new Logger(MunicipalityRegistryService.name);
  private readonly source: string;

  /**
   * `source` är MEDVETET injicerbar (`@Optional()`, samma mönster som
   * ScbRefreshServices testbara `metricTables`/`municipalities`, BRF-020C)
   * - detta är INTE bara en etikett, den avgör vilka BEFINTLIGA rader
   * `refresh()` överhuvudtaget FÅR jämföra mot/inaktivera (se nedan). Ett
   * integrationstest som kör `refresh()` med fiktiva kommunkoder kan då
   * ALDRIG råka inaktivera de riktiga, redan importerade SCB-kommunerna -
   * en verklig dataintegritetsrisk som upptäcktes och åtgärdades under
   * denna sprint (se DOKUMENTATION.md).
   */
  constructor(
    private readonly prisma: PrismaService,
    private readonly scbClient: ScbStatisticsClient,
    @Optional() source?: string,
  ) {
    this.source = source ?? 'SCB';
  }

  async list(): Promise<Municipality[]> {
    return this.prisma.municipality.findMany({
      where: { active: true, source: this.source },
      orderBy: { name: 'asc' },
    });
  }

  async refresh(): Promise<MunicipalityRefreshSummary> {
    const [kommunList, lanList] = await Promise.all([
      this.scbClient.getCodeList(KOMMUN_CODELIST_ID),
      this.scbClient.getCodeList(LAN_CODELIST_ID),
    ]);

    // §DEL 13: en tom/orimligt liten källa lämnas HELT orörd - hellre ett
    // tydligt fel än att tyst inaktivera/skriva över ett giltigt register.
    if (kommunList.values.length < MIN_PLAUSIBLE_MUNICIPALITY_COUNT) {
      throw new Error(
        `SCB:s kommunkodlista (${KOMMUN_CODELIST_ID}) innehöll bara ${kommunList.values.length} rader - orimligt lågt (förväntat ~290). Avbryter utan att röra registret.`,
      );
    }

    const lanByCode = new Map(lanList.values.map((l) => [l.code, l.label]));
    const fetchedAt = new Date();
    // KRITISKT: jämförs/inaktiveras ENDAST rader med SAMMA `source` som
    // denna refresh - se konstruktorns kommentar för varför.
    const existingRows = await this.prisma.municipality.findMany({
      where: { source: this.source },
    });
    const existingByCode = new Map(existingRows.map((r) => [r.code, r]));

    let inserted = 0;
    let updated = 0;
    let unchanged = 0;
    let deactivated = 0;
    const seenCodes = new Set<string>();

    await this.prisma.$transaction(async (tx) => {
      for (const k of kommunList.values) {
        seenCodes.add(k.code);
        const countyCode = k.code.slice(0, 2);
        const countyName = lanByCode.get(countyCode) ?? null;
        const normalizedName = normalizeMunicipalityName(k.label);
        const existing = existingByCode.get(k.code);

        if (!existing) {
          await tx.municipality.create({
            data: {
              code: k.code,
              name: k.label,
              normalizedName,
              countyCode,
              countyName,
              active: true,
              source: this.source,
              fetchedAt,
            },
          });
          inserted += 1;
        } else if (
          existing.name !== k.label ||
          existing.normalizedName !== normalizedName ||
          existing.countyCode !== countyCode ||
          existing.countyName !== countyName ||
          !existing.active
        ) {
          await tx.municipality.update({
            where: { code: k.code },
            data: {
              name: k.label,
              normalizedName,
              countyCode,
              countyName,
              active: true,
              fetchedAt,
            },
          });
          updated += 1;
        } else {
          unchanged += 1;
        }
      }

      // §DEL 13: markera ALDRIG raderade - bara inaktiverade, och bara när
      // källan faktiskt gav ett rimligt fullständigt facit (kontrollerat ovan).
      const staleActive = existingRows.filter(
        (r) => r.active && !seenCodes.has(r.code),
      );
      if (staleActive.length > 0) {
        await tx.municipality.updateMany({
          where: { id: { in: staleActive.map((r) => r.id) } },
          data: { active: false },
        });
        this.logger.warn(
          `${staleActive.length} kommun(er) fanns inte längre i SCB:s kodlista - markerade inaktiva (INTE raderade): ${staleActive.map((r) => r.name).join(', ')}`,
        );
      }
      deactivated = staleActive.length;
    });

    return {
      source: this.source,
      totalFromSource: kommunList.values.length,
      inserted,
      updated,
      unchanged,
      deactivated,
      refreshedAt: fetchedAt.toISOString(),
    };
  }
}
