import { Injectable, Logger, Optional } from '@nestjs/common';
import { RateLimiter, realClock } from '../../bolagsverket/http/rate-limiter';
import type { Clock } from '../../bolagsverket/http/rate-limiter';
import { ScbApiError } from './scb-statistics.errors';
import type { JsonStat2Dataset } from './scb-json-stat2';

const SCB_API_BASE_URL = 'https://statistikdatabasen.scb.se/api/v2';
// BRF-020B/C: live-verifierat via GET /config - "maxCallsPerTimeWindow":30,
// "timeWindow":10 (sekunder) => 180/min. Håller oss en bra bit under taket.
const MAX_REQUESTS_PER_MINUTE = 120;
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_ATTEMPTS = 3;
const BASE_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 5_000;

function isTransient(status: number): boolean {
  return status === 429 || status >= 500;
}

function backoffDelayMs(
  attempt: number,
  retryAfterHeader: string | null,
): number {
  if (retryAfterHeader) {
    const seconds = Number.parseInt(retryAfterHeader, 10);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(seconds * 1000, MAX_BACKOFF_MS);
    }
  }
  return Math.min(BASE_BACKOFF_MS * 2 ** attempt, MAX_BACKOFF_MS);
}

// Samma json-stat2-form som /data, men utan `value` ifylld på ett meningsfullt sätt.
export type ScbTableMetadata = JsonStat2Dataset;

// BRF-019I2: PxWebApi v2:s /codeLists/{id} - ett fristående, namngivet
// värdeuniversum (t.ex. `vs_RegionKommun07EjAggr` = "Kommuner",
// `vs_RegionLän99EjAggr` = "Län") - live-verifierat att INNEHÅLLA exakt
// 290 respektive 21 rader, se DOKUMENTATION.md (BRF-019I2) för fyndet.
export interface ScbCodeListValue {
  code: string;
  label: string;
}

export interface ScbCodeList {
  id: string;
  label: string;
  values: ScbCodeListValue[];
}

/**
 * BRF-020C DEL 4: liten, ISOLERAD klient för SCB PxWebApi v2
 * (statistikdatabasen.scb.se/api/v2) - INTE en generell "SCB everything"-
 * klient. Kräver inga credentials (öppet, oautentiserat API, CC0-licens,
 * live-verifierat i BRF-020B). Samma stil som BolagsverketHttpClient
 * (RateLimiter, timeout via AbortController, begränsad retry för
 * transienta fel) - men UTAN auth-lagret, eftersom PxWeb inte kräver det.
 */
@Injectable()
export class ScbStatisticsClient {
  private readonly logger = new Logger(ScbStatisticsClient.name);
  private readonly rateLimiter: RateLimiter;

  private readonly fetchFn: typeof fetch;

  /**
   * `@Optional()` på båda - varken `typeof fetch` eller `Clock` (ett
   * interface, utan runtime-representation) går att slå upp som ett
   * Nest DI-token. Utan `@Optional()` kastar Nest UnknownDependenciesException
   * vid modulstart. Testerna instansierar klassen direkt (`new
   * ScbStatisticsClient(fakeFetch)`) och går förbi Nest DI helt, precis som
   * BolagsverketHttpClient redan gör.
   */
  constructor(@Optional() fetchFn?: typeof fetch, @Optional() clock?: Clock) {
    this.fetchFn = fetchFn ?? fetch;
    this.rateLimiter = new RateLimiter(
      MAX_REQUESTS_PER_MINUTE,
      clock ?? realClock,
    );
  }

  async getTableMetadata(tableId: string): Promise<ScbTableMetadata> {
    const url = `${SCB_API_BASE_URL}/tables/${encodeURIComponent(tableId)}/metadata?lang=sv`;
    return (await this.request(url)) as ScbTableMetadata;
  }

  /** BRF-019I2: hämtar ett namngivet SCB-kodlisteuniversum, t.ex. den officiella kommunlistan. */
  async getCodeList(id: string): Promise<ScbCodeList> {
    const url = `${SCB_API_BASE_URL}/codeLists/${encodeURIComponent(id)}?lang=sv`;
    return (await this.request(url)) as ScbCodeList;
  }

  /**
   * `valuecodes` anger vilka koder som ska hämtas PER dimension, t.ex.
   * `{ Region: ["1480","1481","1402"], ContentsCode: ["BO0104AH"], Tid: ["2025"] }`.
   * ALLA obligatoriska dimensioner måste anges explicit (BRF-020B-fyndet:
   * SCB svarar 400 "Missing selection for mandatory variable" annars, även
   * för dimensioner med bara ETT möjligt värde).
   */
  async getTableData(
    tableId: string,
    valuecodes: Record<string, string[]>,
  ): Promise<JsonStat2Dataset> {
    const params = new URLSearchParams();
    params.set('lang', 'sv');
    params.set('outputFormat', 'json-stat2');
    for (const [dimension, codes] of Object.entries(valuecodes)) {
      params.set(`valuecodes[${dimension}]`, codes.join(','));
    }
    const url = `${SCB_API_BASE_URL}/tables/${encodeURIComponent(tableId)}/data?${params.toString()}`;
    return (await this.request(url)) as JsonStat2Dataset;
  }

  private async request(url: string): Promise<unknown> {
    let lastError: ScbApiError | null = null;

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      await this.rateLimiter.waitForSlot();

      let response: Response;
      try {
        const controller = new AbortController();
        const timeout = setTimeout(
          () => controller.abort(),
          DEFAULT_TIMEOUT_MS,
        );
        try {
          response = await this.fetchFn(url, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: controller.signal,
          });
        } finally {
          clearTimeout(timeout);
        }
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          throw new ScbApiError(
            'TIMEOUT',
            `Tidsgränsen (${DEFAULT_TIMEOUT_MS} ms) överskreds mot SCB (${url}).`,
          );
        }
        throw new ScbApiError(
          'NETWORK_ERROR',
          `Nätverksfel mot SCB: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      if (response.status === 404) {
        throw new ScbApiError(
          'NOT_FOUND',
          `SCB hittade ingen resurs för ${url} (HTTP 404).`,
          404,
        );
      }

      if (response.status === 400) {
        let detail = '';
        try {
          const body = (await response.json()) as {
            title?: string;
            type?: string;
          };
          detail = body.title ? `: ${body.title}` : '';
        } catch {
          // detail är bara en bonus-diagnos.
        }
        throw new ScbApiError(
          'INVALID_REQUEST',
          `SCB avvisade begäran (HTTP 400) för ${url}${detail}`,
          400,
        );
      }

      if (isTransient(response.status) && attempt < MAX_ATTEMPTS - 1) {
        lastError = new ScbApiError(
          response.status === 429 ? 'RATE_LIMITED' : 'SERVER_ERROR',
          `SCB svarade HTTP ${response.status} för ${url}.`,
          response.status,
        );
        this.logger.warn(lastError.message + ' - försöker igen.');
        const delay = backoffDelayMs(
          attempt,
          response.headers.get('retry-after'),
        );
        await new Promise((resolve) => setTimeout(resolve, delay));
        continue;
      }

      if (!response.ok) {
        throw new ScbApiError(
          response.status === 429 ? 'RATE_LIMITED' : 'SERVER_ERROR',
          `SCB svarade HTTP ${response.status} för ${url}.`,
          response.status,
        );
      }

      try {
        return await response.json();
      } catch {
        throw new ScbApiError(
          'UNEXPECTED_RESPONSE',
          `Kunde inte tolka SCB:s svar (${url}) som JSON.`,
        );
      }
    }

    throw (
      lastError ??
      new ScbApiError(
        'SERVER_ERROR',
        `SCB-anropet mot ${url} misslyckades efter ${MAX_ATTEMPTS} försök.`,
      )
    );
  }
}
