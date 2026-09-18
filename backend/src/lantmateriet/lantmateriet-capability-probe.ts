import {
  LantmaterietAuthService,
  LantmaterietTokenGrantInfo,
} from './auth/lantmateriet-auth.service';
import { BelagenhetsadressClient } from './belagenhetsadress/belagenhetsadress-client.service';
import {
  BelagenhetsadressReferens,
  BelagenhetsadressReferensResponse,
} from './belagenhetsadress/belagenhetsadress.dto';
import {
  LantmaterietClientAuthMethod,
  LantmaterietConfig,
} from './config/lantmateriet-config';
import { LantmaterietApiError } from './http/lantmateriet-api.errors';
import {
  LantmaterietCallTrace,
  LantmaterietHttpClient,
} from './http/lantmateriet-http-client';

/**
 * BRF-103A capability probe - ren, testbar orkestrering.
 *
 * Ligger MEDVETET i en egen, icke-körbar modul (inget top-level
 * `main()`-anrop) enligt CLAUDE.md/BRF-084A: en `.pilot.cli.ts`-fil får
 * aldrig exportera testbara funktioner, eftersom ett testfil-import då
 * skulle exekvera filen och trigga riktiga externa anrop som sidoeffekt.
 * `pilot/lantmateriet-capability-probe.pilot.cli.ts` är en tunn wrapper
 * runt denna modul.
 *
 * Proben gör INGA databasanrop alls - varken läsande eller skrivande. Den
 * tar sin sökterm som ett argument och lämnar tillbaka en sanerad rapport.
 */

/** Antal externa anrop proben faktiskt gjorde, uppdelat per typ. */
export interface ProbeRequestCounts {
  tokenRequests: number;
  apiRequests: number;
}

/** Strukturbeskrivning av API-svaret - inte en dump av innehållet. */
export interface ResponseShapeReport {
  topLevelKind: 'array' | 'object' | 'primitive';
  /** Antal element om svaret är en array. */
  elementCount: number | null;
  /** Toppnivåfält (för objekt) eller fälten i första elementet (för array). */
  fields: string[];
  /** Kapslade fältnamn per objektvärde, t.ex. adressComponents. */
  nestedFields: Record<string, string[]>;
  /** True om svaret innehåller någon paginerings-/fortsättningsmarkör. */
  paginationDetected: boolean;
  paginationFields: string[];
}

export interface CapabilityProbeReport {
  environment: string;
  tokenGrant: LantmaterietTokenGrantInfo;
  /** Autentiseringsmetoder som provades, i tur och ordning. */
  attemptedClientAuthMethods: LantmaterietClientAuthMethod[];
  apiCall: LantmaterietCallTrace;
  shape: ResponseShapeReport;
  /** Ett litet, sanerat exempelobjekt - aldrig hela svaret. */
  sampleObject: Record<string, unknown> | null;
  requestCounts: ProbeRequestCounts;
}

const PAGINATION_FIELD_NAMES = [
  'next',
  'nextCursor',
  'cursor',
  'page',
  'pageSize',
  'offset',
  'skip',
  'limit',
  'totalCount',
  'total',
  'hasMore',
  'links',
];

/**
 * Beskriver formen på ett API-svar utan att återge dess innehåll.
 * Ren funktion - inga externa beroenden, fullt testbar.
 */
export function describeResponseShape(data: unknown): ResponseShapeReport {
  if (Array.isArray(data)) {
    const first = data.find(
      (item): item is Record<string, unknown> =>
        typeof item === 'object' && item !== null && !Array.isArray(item),
    );
    return {
      topLevelKind: 'array',
      elementCount: data.length,
      fields: first ? Object.keys(first) : [],
      nestedFields: first ? collectNestedFields(first) : {},
      // En ren JSON-array kan per definition inte bara paginerings-metadata.
      paginationDetected: false,
      paginationFields: [],
    };
  }

  if (typeof data === 'object' && data !== null) {
    const record = data as Record<string, unknown>;
    const fields = Object.keys(record);
    const paginationFields = fields.filter((f) =>
      PAGINATION_FIELD_NAMES.includes(f),
    );
    return {
      topLevelKind: 'object',
      elementCount: null,
      fields,
      nestedFields: collectNestedFields(record),
      paginationDetected: paginationFields.length > 0,
      paginationFields,
    };
  }

  return {
    topLevelKind: 'primitive',
    elementCount: null,
    fields: [],
    nestedFields: {},
    paginationDetected: false,
    paginationFields: [],
  };
}

function collectNestedFields(
  record: Record<string, unknown>,
): Record<string, string[]> {
  const nested: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(record)) {
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      nested[key] = Object.keys(value);
    }
  }
  return nested;
}

/**
 * Bygger ett litet exempelobjekt för rapportering.
 *
 * Belägenhetsadresser är offentliga uppgifter, men proben rapporterar ändå
 * bara det FÖRSTA elementet och maskerar den fria adresstexten till dess
 * form (teckenlängd), så att rapporten visar STRUKTUREN utan att i onödan
 * reproducera en konkret adress i dokumentation.
 */
export function buildSanitizedSample(
  referens: BelagenhetsadressReferens | undefined,
): Record<string, unknown> | null {
  if (!referens) return null;
  return {
    objektidentitet: describeIdentifierShape(referens.objektidentitet),
    adress: `<${referens.adress.length} tecken>`,
    adressComponents: referens.adressComponents
      ? Object.keys(referens.adressComponents)
      : '<ej begard/ej returnerad>',
  };
}

/**
 * Beskriver en identifierares FORM (t.ex. "UUID-form 8-4-4-4-12") utan att
 * återge den.
 *
 * Matchar medvetet den GENERELLA 8-4-4-4-12-hexformen och kräver INTE
 * RFC 4122:s version-/variantbitar. Lantmäteriets egna dokumenterade
 * exempelidentiteter (t.ex. "10000008-cafe-cafe-cafe-100000000002") har
 * varken ett giltigt versionsnybble eller variantnybble - en strikt
 * RFC 4122-kontroll skulle därför felaktigt rapportera riktiga
 * Lantmäteriet-identiteter som "vanlig sträng". Versionen redovisas bara
 * när den faktiskt är en av de definierade (1-5).
 */
export function describeIdentifierShape(value: string): string {
  const uuidForm =
    /^[0-9a-f]{8}-[0-9a-f]{4}-([0-9a-f])[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const match = uuidForm.exec(value);
  if (!match) return `strang (${value.length} tecken)`;

  const versionNibble = match[1];
  const version = /^[1-5]$/.test(versionNibble)
    ? ` v${versionNibble}`
    : ' (ej RFC 4122-versionsbitar)';
  return `UUID-form 8-4-4-4-12${version} (${value.length} tecken)`;
}

export interface RunCapabilityProbeOptions {
  config: LantmaterietConfig;
  /** Söksträng för det enda dataanropet. */
  searchAddress: string;
  /**
   * Autentiseringsmetoder att prova, i ordning. Proben stannar vid den
   * första som lyckas. Default provar Basic (WSO2/RFC 6749 §2.3.1) först
   * och faller tillbaka på body-parametrar - så att den FAKTISKA metoden
   * fastställs empiriskt i stället för att antas.
   */
  clientAuthMethods?: LantmaterietClientAuthMethod[];
  fetchFn?: typeof fetch;
  /**
   * Anropas så snart en token erhållits - INNAN dataanropet görs.
   *
   * Finns för att token-metadata (särskilt vilken `scope` tjänsten faktiskt
   * beviljade) ska kunna rapporteras även när det efterföljande API-anropet
   * misslyckas. Utan detta skulle ett 403 på dataanropet dölja den enda
   * information som skiljer "prenumerationen saknas" från "fel scope
   * begärdes" - se BRF-103A.
   */
  onTokenGrant?: (grant: LantmaterietTokenGrantInfo) => void;
}

/**
 * Kör hela capability-proben: hämta token, gör EXAKT ett dataanrop, och
 * returnera en sanerad strukturrapport.
 */
export async function runCapabilityProbe(
  options: RunCapabilityProbeOptions,
): Promise<CapabilityProbeReport> {
  const methods = options.clientAuthMethods ?? ['basic', 'body'];
  const counts: ProbeRequestCounts = { tokenRequests: 0, apiRequests: 0 };
  const attempted: LantmaterietClientAuthMethod[] = [];

  let auth: LantmaterietAuthService | null = null;
  let lastAuthError: LantmaterietApiError | null = null;

  for (const method of methods) {
    attempted.push(method);
    const candidate = new LantmaterietAuthService(
      options.config,
      method,
      options.fetchFn,
    );
    try {
      counts.tokenRequests += 1;
      await candidate.getAccessToken();
      auth = candidate;
      break;
    } catch (err) {
      if (
        err instanceof LantmaterietApiError &&
        err.reason === 'AUTH_FAILED' &&
        err.httpStatus === 401
      ) {
        // 401 kan betyda "fel metod för klientautentisering" lika gärna som
        // "fel credentials". Prova nästa metod innan slutsats dras.
        lastAuthError = err;
        continue;
      }
      throw err;
    }
  }

  if (!auth) {
    throw (
      lastAuthError ??
      new LantmaterietApiError(
        'AUTH_FAILED',
        'Ingen av de provade klientautentiseringsmetoderna accepterades.',
      )
    );
  }

  const grant = auth.describeLastTokenGrant();
  if (!grant) {
    throw new LantmaterietApiError(
      'UNEXPECTED_RESPONSE',
      'Token hamtades men ingen saker grant-metadata registrerades.',
    );
  }

  options.onTokenGrant?.(grant);

  const http = new LantmaterietHttpClient(
    options.config,
    auth,
    options.fetchFn,
  );
  const client = new BelagenhetsadressClient(options.config, http);

  counts.apiRequests += 1;
  const result = await client.searchFritext({
    adress: options.searchAddress,
    // Lägsta tillåtna gräns - en capability probe ska aldrig hämta brett.
    maxHits: 1,
    splitAdress: true,
  });

  const data: BelagenhetsadressReferensResponse = result.data;

  return {
    environment: options.config.environment,
    tokenGrant: grant,
    attemptedClientAuthMethods: attempted,
    apiCall: result.trace,
    shape: describeResponseShape(data),
    sampleObject: buildSanitizedSample(
      Array.isArray(data) ? data[0] : undefined,
    ),
    requestCounts: counts,
  };
}
