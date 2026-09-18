import { Injectable, Logger } from '@nestjs/common';
import { SearchProviderError } from '../search-provider.interface';
import type {
  SearchProvider,
  SearchQuery,
  SearchResponse,
  SearchResultItem,
} from '../search-provider.interface';
import type { SearchProviderConfig } from '../config/search-provider-config';

/**
 * BRF-024E: adapter mot Brave Search API (https://api.search.brave.com/res/v1/web/search).
 * Implementerar EXAKT det oförändrade SearchProvider-kontraktet från BRF-024D
 * - resten av systemet (query-byggare, dedup, klassificering, identitetskontroll,
 * preview/kandidatgenerering) känner INTE till att detta är Brave specifikt.
 *
 * Valt (BRF-024E DEL 3) framför Google Custom Search JSON API (stängt för nya
 * kunder sedan 2025, avvecklas helt 2027-01-01) och Bing Web Search API (helt
 * avvecklat 2025-08-11) - båda obrukbara för ett nytt projekt. Brave är ett
 * eget, oberoende sökindex (inte en Google-resultatsida-proxy), har en enkel
 * dokumenterad GET+API-nyckel-kontrakt, och stödjer svensk geografisk/språklig
 * targeting (`country`/`search_lang`) - samma val som redan informellt
 * rekommenderats i denna kodbas flera gånger (BRF-004C-A, BRF-019A).
 */

const BRAVE_WEB_SEARCH_URL = 'https://api.search.brave.com/res/v1/web/search';
const MAX_RESPONSE_CHARS = 2 * 1024 * 1024; // 2 MB - Brave:s svar är kompakt JSON, bounded av count<=20; skydd mot ett oväntat, orimligt stort svar.

interface BraveWebResult {
  title?: unknown;
  url?: unknown;
  description?: unknown;
}

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Extern indata är opålitlig (DEL 7) - varje fält valideras innan det mappas
 * till vårt eget SearchResultItem-kontrakt. Ett resultat med ogiltig/saknad
 * URL hoppas tyst över (loggat) istället för att krascha eller skicka vidare
 * ett trasigt objekt nedströms.
 */
function mapResult(raw: BraveWebResult, rank: number): SearchResultItem | null {
  if (typeof raw.url !== 'string' || !isValidHttpUrl(raw.url)) return null;
  const title =
    typeof raw.title === 'string' && raw.title.trim() ? raw.title : raw.url;
  const snippet = typeof raw.description === 'string' ? raw.description : '';
  return { title, url: raw.url, snippet, rank };
}

@Injectable()
export class BraveSearchProvider implements SearchProvider {
  private readonly logger = new Logger(BraveSearchProvider.name);
  readonly name = 'brave';

  constructor(private readonly config: SearchProviderConfig) {}

  isConfigured(): boolean {
    return true; // denna klass instansieras ENDAST när en giltig config (inkl. apiKey) redan finns, se search-discovery.module.ts.
  }

  async search(query: SearchQuery): Promise<SearchResponse> {
    const url = new URL(BRAVE_WEB_SEARCH_URL);
    url.searchParams.set('q', query.query);
    url.searchParams.set(
      'count',
      String(Math.min(Math.max(1, query.maxResults), 20)), // Brave:s dokumenterade max är 20/anrop.
    );
    url.searchParams.set('country', (query.country ?? 'SE').toUpperCase());
    url.searchParams.set('search_lang', query.language ?? 'sv');

    const controller = new AbortController();
    const timeoutHandle = setTimeout(
      () => controller.abort(),
      this.config.timeoutMs,
    );

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'X-Subscription-Token': this.config.apiKey,
        },
        signal: controller.signal,
      });
    } catch (err) {
      // SÄKERHET: felmeddelandet får ALDRIG innehålla apiKey - nyckeln skickas
      // uteslutande som en header, aldrig i URL:en, så `err.message` (typiskt
      // en nätverks-/DNS-/abort-orsak) kan inte råka innehålla den.
      if (err instanceof Error && err.name === 'AbortError') {
        throw new SearchProviderError(
          'PROVIDER_TIMEOUT',
          `Brave Search svarade inte inom ${this.config.timeoutMs} ms.`,
        );
      }
      throw new SearchProviderError(
        'PROVIDER_ERROR',
        'Nätverksfel mot Brave Search (se serverloggen för teknisk detalj - aldrig exponerat här).',
      );
    } finally {
      clearTimeout(timeoutHandle);
    }

    if (response.status === 429) {
      const retryAfterHeader = response.headers.get('retry-after');
      const retryAfterSeconds = retryAfterHeader
        ? Number(retryAfterHeader)
        : undefined;
      throw new SearchProviderError(
        'PROVIDER_RATE_LIMITED',
        'Brave Search rapporterade att hastighetsgränsen är nådd (HTTP 429).',
        Number.isFinite(retryAfterSeconds)
          ? (retryAfterSeconds as number) * 1000
          : undefined,
      );
    }
    if (response.status === 401 || response.status === 403) {
      // ALDRIG citera nyckeln/headern i felmeddelandet.
      throw new SearchProviderError(
        'PROVIDER_ERROR',
        'Brave Search avvisade anropet (ogiltig eller saknad API-nyckel).',
      );
    }
    if (response.status === 402) {
      // BRF-064: ett konto-/betalningsproblem hos Brave (kvot/abonnemang
      // slut) - empiriskt bekräftat under BRF-063/064 (100 % av anropen
      // fick detta i flera timmar). Skiljs medvetet från generisk
      // PROVIDER_ERROR så en anropare (BraveCircuitBreaker) kan räkna
      // just DENNA kod specifikt.
      throw new SearchProviderError(
        'PROVIDER_PAYMENT_REQUIRED',
        'Brave Search svarade med HTTP 402 (Payment Required) - kontots kvot/abonnemang är sannolikt slut.',
      );
    }
    if (!response.ok) {
      throw new SearchProviderError(
        'PROVIDER_ERROR',
        `Brave Search svarade med HTTP ${response.status}.`,
      );
    }

    const bodyText = await response.text();
    if (bodyText.length > MAX_RESPONSE_CHARS) {
      throw new SearchProviderError(
        'PROVIDER_ERROR',
        'Brave Search-svaret överskred den tillåtna maxstorleken.',
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(bodyText);
    } catch {
      throw new SearchProviderError(
        'PROVIDER_ERROR',
        'Brave Search svarade med ogiltig/oläsbar JSON.',
      );
    }

    // Ett malformat svar (t.ex. saknad "web"-nyckel) tolkas som 0 träffar,
    // INTE som ett fel - DEL 31/BRF-024D: 0 resultat är ett giltigt utfall.
    const rawResults = (parsed as { web?: { results?: unknown } })?.web
      ?.results;
    if (!Array.isArray(rawResults)) {
      this.logger.warn(
        `Brave Search-svaret saknade förväntad "web.results"-struktur för frågan "${query.query}" - tolkat som 0 träffar.`,
      );
      return { provider: this.name, results: [], searchedAt: new Date() };
    }

    const results: SearchResultItem[] = [];
    rawResults.slice(0, query.maxResults).forEach((raw, index) => {
      const mapped = mapResult(raw as BraveWebResult, index + 1);
      if (mapped) results.push(mapped);
    });

    return {
      provider: this.name,
      results,
      searchedAt: new Date(),
      requestMeta: {
        country: query.country ?? 'SE',
        searchLang: query.language ?? 'sv',
      },
    };
  }
}
