/**
 * BRF-110 - kontraktet för Bolagsverkets dokumentoperationer, tolkat rent.
 *
 * KÄLLA: den officiella OpenAPI-definitionen för API-produkten
 * "VärdefullaDatamängder" v1 (id ff8f9a91-1fdd-4705-8836-c1906581162f),
 * hämtad 2026-09-06 från Bolagsverkets WSO2-devportal via dess publika,
 * dokumenterade listnings-API - INTE gissad. Råfilen ligger sparad i
 * `contracts/vardefulla-datamangder-v1.openapi.json` och ett kontraktstest
 * läser den för att säkerställa att denna modul aldrig driver ifrån den.
 *
 * Operationer (samma scope som organisationsuppslaget, `vardefulla-datamangder:read`):
 *
 *   POST /dokumentlista
 *     body:     { identitetsbeteckning: string }         (DokumentlistaBegaran)
 *     200:      { dokument: Dokument[] }                 (DokumentlistaSvar)
 *     Dokument: { dokumentId: string,
 *                 filformat: string,
 *                 rapporteringsperiodTom: date,           <- räkenskapsperiodens SLUT
 *                 registreringstidpunkt: date }           <- när Bolagsverket registrerade det
 *
 *   GET /dokument/{dokumentId}
 *     200:      application/zip (binär)
 *     4xx/5xx:  application/json (ApiError)
 *
 * VAD KONTRAKTET INTE GER (rapporteras uttryckligen, sprintkrav 10):
 *   ingen documentType (operationen ÄR per definition "annual reports"),
 *   ingen titel, ingen rapporteringsperiodens START, ingen mimeType,
 *   inget språk, ingen status, ingen inlämningstidpunkt skild från
 *   registreringstidpunkt. Revisionsberättelsens relation till filen går
 *   INTE att avgöra från metadata - endast från zip-innehållet.
 *
 * Ren modul: ingen databas, inget nätverk.
 */

/** Ett dokument exakt som kontraktet beskriver det. */
export interface BolagsverketDocumentListEntry {
  dokumentId: string;
  filformat: string;
  /** ISO-datum (YYYY-MM-DD): räkenskapsperiodens sista dag. */
  rapporteringsperiodTom: string;
  /** ISO-datum: när dokumentet registrerades hos Bolagsverket. */
  registreringstidpunkt: string;
}

/** Vårt normaliserade, härledda dokument. */
export interface BolagsverketAnnualReportDocument {
  dokumentId: string;
  fileFormat: string;
  fiscalPeriodEnd: string;
  registeredAt: string;
  /**
   * Räkenskapsår härlett ur `rapporteringsperiodTom` - STRUKTURERAD
   * API-metadata, aldrig filnamn, sökår eller inlämningsår (BRF-109-regeln
   * QueryYear != FiscalYear gäller permanent).
   */
  fiscalYear: number;
  /** Året dokumentet registrerades - skilt från räkenskapsåret. */
  registrationYear: number;
  /** Varifrån räkenskapsåret kommer. */
  fiscalYearBasis: 'BOLAGSVERKET_REPORTING_PERIOD_END';
}

export type DocumentListParseOutcome =
  | { ok: true; documents: BolagsverketAnnualReportDocument[]; skipped: number }
  | { ok: false; reason: string };

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Räkenskapsår = året för periodens sista dag.
 *
 * Detta är den etablerade konventionen: ett brutet räkenskapsår
 * 2024-07-01–2025-06-30 benämns "2025" i årsredovisningen. Kontraktet ger
 * inte periodens start, så en finare klassificering är inte möjlig från
 * metadata - och ska inte gissas.
 */
export function deriveFiscalYearFromPeriodEnd(
  rapporteringsperiodTom: string,
): number | null {
  const m = ISO_DATE.exec(rapporteringsperiodTom.trim());
  if (!m) return null;
  const year = Number.parseInt(m[1], 10);
  const month = Number.parseInt(m[2], 10);
  const day = Number.parseInt(m[3], 10);
  if (!Number.isInteger(year) || year < 1900 || year > 2200) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return year;
}

function asString(v: unknown): string | null {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : null;
}

/**
 * Tolkar ett DokumentlistaSvar.
 *
 * Är defensiv mot enskilda trasiga poster (hoppar över dem och räknar dem)
 * men strikt mot ett svar som inte alls har kontraktets form - det är ett
 * ERROR, aldrig ett tyst "inga dokument".
 */
export function parseDokumentlistaSvar(raw: unknown): DocumentListParseOutcome {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, reason: 'Svaret var inte ett JSON-objekt.' };
  }
  const list = (raw as { dokument?: unknown }).dokument;
  if (list === undefined || list === null) {
    // Kontraktet markerar inte `dokument` som required. Ett svar utan
    // fältet tolkas som en tom lista, men vi noterar det.
    return { ok: true, documents: [], skipped: 0 };
  }
  if (!Array.isArray(list)) {
    return { ok: false, reason: '`dokument` var inte en array.' };
  }

  const documents: BolagsverketAnnualReportDocument[] = [];
  let skipped = 0;
  for (const item of list as unknown[]) {
    if (!item || typeof item !== 'object') {
      skipped += 1;
      continue;
    }
    const o = item as Record<string, unknown>;
    const dokumentId = asString(o.dokumentId);
    const periodEnd = asString(o.rapporteringsperiodTom);
    const registered = asString(o.registreringstidpunkt);
    const fileFormat = asString(o.filformat) ?? 'UNKNOWN';
    if (!dokumentId || !periodEnd) {
      skipped += 1;
      continue;
    }
    const fiscalYear = deriveFiscalYearFromPeriodEnd(periodEnd);
    if (fiscalYear === null) {
      skipped += 1;
      continue;
    }
    const registrationYear =
      registered !== null
        ? (deriveFiscalYearFromPeriodEnd(registered) ?? fiscalYear)
        : fiscalYear;
    documents.push({
      dokumentId,
      fileFormat,
      fiscalPeriodEnd: periodEnd,
      registeredAt: registered ?? '',
      fiscalYear,
      registrationYear,
      fiscalYearBasis: 'BOLAGSVERKET_REPORTING_PERIOD_END',
    });
  }
  // Nyast räkenskapsår först - det är den ordning källkedjan vill ha.
  documents.sort((a, b) => b.fiscalYear - a.fiscalYear);
  return { ok: true, documents, skipped };
}

/**
 * Sprintkrav 38: ett dokument-id används ENDAST enligt kontraktet, som ett
 * path-segment. Vi tillåter inget som kan ändra sökvägens struktur.
 * Kontraktet anger bara `string`; detta är vår egen, konservativa gräns.
 */
const SAFE_DOCUMENT_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export function isSafeDocumentId(dokumentId: string): boolean {
  return SAFE_DOCUMENT_ID.test(dokumentId);
}

/** Vilka av kontraktets dokument som träffar de aktiva åren. */
export function partitionByActiveYears(
  documents: readonly BolagsverketAnnualReportDocument[],
  activeYears: readonly number[],
): {
  active: BolagsverketAnnualReportDocument[];
  historical: BolagsverketAnnualReportDocument[];
} {
  const active = new Set(activeYears);
  return {
    active: documents.filter((d) => active.has(d.fiscalYear)),
    historical: documents.filter((d) => !active.has(d.fiscalYear)),
  };
}
