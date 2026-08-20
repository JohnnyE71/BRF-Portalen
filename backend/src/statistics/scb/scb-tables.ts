import { OfficialStatisticMetric } from '../../../generated/prisma/client';

/**
 * BRF-020C DEL 2/5/6: deklarativt kontrakt för VILKA SCB-tabeller/koder som
 * motsvarar VILKA `OfficialStatisticMetric`-värden. Live-verifierat i
 * BRF-020B/C (se DOKUMENTATION.md) - inga gissade tabell-id:n eller koder.
 *
 * Dimensioner som INTE anges i `fixedDimensions`/`breakdownDimension`
 * utelämnas medvetet ur anropet till SCB - PxWebApi v2 AGGREGERAR då
 * (summerar) över samtliga kategorier i den dimensionen istället för att
 * kräva ett val, live-verifierat (t.ex. TAB824 utan `Hustyp` ger totalen
 * över småhus+flerbostadshus+övriga hus+specialbostäder).
 */

export interface ScbMunicipality {
  code: string;
  name: string;
}

// BRF-020B: live-verifierade fyrsiffriga SCB-kommunkoder.
export const SCB_MUNICIPALITIES: ScbMunicipality[] = [
  { code: '1480', name: 'Göteborg' },
  { code: '1481', name: 'Mölndal' },
  { code: '1402', name: 'Partille' },
];

export interface ScbMetricTableConfig {
  metric: OfficialStatisticMetric;
  tableId: string;
  contentsCode: string;
  unit: string;
  /** Fasta koder för en dimension utöver Region/ContentsCode/Tid (t.ex. Upplåtelseform=2 för bostadsrätt, Kön="1+2" för totalt). */
  fixedDimensions?: Record<string, string>;
  /**
   * Om satt: denna dimension itereras (en snapshot-rad PER kategori) och
   * kategorins kod sparas i `OfficialStatisticSnapshot.breakdown`.
   */
  breakdownDimension?: string;
  /**
   * BRF-020C DEL 2 (kontraktsdetalj): för tabeller där en dimension INTE
   * kan utelämnas för automatisk server-side-summering samtidigt som en
   * ANNAN dimension i samma anrop wildcardas (live-verifierat: TAB822
   * accepterar `Byggnadsperiod=*` bara om `Hustyp` anges explicit, till
   * skillnad från TAB824 som tillåter att `Hustyp`/`Upplåtelseform`
   * utelämnas helt även med `Tid=*`). Dimensionen hämtas då med samtliga
   * dessa koder explicit och summeras lokalt (se `sumJsonStat2OverDimension`)
   * istället för att förlita sig på servern.
   */
  sumOverDimension?: { dimension: string; codes: string[] };
}

export const SCB_METRIC_TABLES: ScbMetricTableConfig[] = [
  {
    metric: OfficialStatisticMetric.POPULATION,
    tableId: 'TAB628',
    contentsCode: 'BE0101U2', // "Folkmängd" - live-verifierad mot BRF-020B:s facit.
    unit: 'personer',
    fixedDimensions: { Kon: '1+2' }, // "totalt" (män+kvinnor) - en explicit kod, inte en utelämning.
  },
  {
    metric: OfficialStatisticMetric.DWELLINGS_TOTAL,
    tableId: 'TAB824',
    contentsCode: 'BO0104AH',
    unit: 'lägenheter',
    // Hustyp OCH Upplåtelseform utelämnade -> total över samtliga.
  },
  {
    metric: OfficialStatisticMetric.DWELLINGS_TENURE_BRF,
    tableId: 'TAB824',
    contentsCode: 'BO0104AH',
    unit: 'lägenheter',
    fixedDimensions: { Upplatelseform: '2' }, // "2" = bostadsrätt (SCB:s kodlista).
    // Hustyp utelämnad -> total över samtliga hustyper.
  },
  {
    metric: OfficialStatisticMetric.DWELLINGS_BY_BUILDING_PERIOD,
    tableId: 'TAB822',
    contentsCode: 'BO0104AB',
    unit: 'lägenheter',
    breakdownDimension: 'Byggnadsperiod',
    // Hustyp kan INTE utelämnas här (se sumOverDimension-kommentaren i
    // interfacet) - hämtas explicit och summeras lokalt till en total per
    // byggnadsperiod. Koderna är live-verifierade via defaultselection.
    sumOverDimension: {
      dimension: 'Hustyp',
      codes: ['SMÅHUS', 'FLERBOST', 'ÖVRHUS'],
    },
  },
];
