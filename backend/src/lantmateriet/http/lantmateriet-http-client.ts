import { RateLimiter, realClock } from '../../bolagsverket/http/rate-limiter';
import { LantmaterietAuthService } from '../auth/lantmateriet-auth.service';
import { LantmaterietConfig } from '../config/lantmateriet-config';
import { LantmaterietApiError } from './lantmateriet-api.errors';
import { redactSecrets } from './redact-secrets';

/**
 * Bygger en absolut URL av bas + relativ path.
 *
 * `new URL(path, base)` används medvetet INTE: den kastar bort basens
 * path-prefix när path börjar med "/" - vilket skulle förvandla
 * ".../produkter/belagenhetsadress/v4.2" + "/referens/fritext" till bara
 * "/referens/fritext" och tyst peka på fel tjänst. Samma lärdom som redan
 * dokumenterad i bolagsverket-http-client.ts.
 */
export function buildLantmaterietUrl(baseUrl: string, path: string): string {
  const trimmedBase = baseUrl.replace(/\/+$/, '');
  const trimmedPath = path.replace(/^\/+/, '');
  return trimmedPath ? `${trimmedBase}/${trimmedPath}` : trimmedBase;
}

/**
 * Plockar ut den handlingsbara delen av ett API-felsvar.
 *
 * Belägenhetsadress Direkt svarar på fel med ett dokumenterat
 * `Fault`-objekt (`code`/`reason`/`errors`), och API Manager svarar med en
 * motsvarande `{ code, message, description }`-struktur. Endast dessa
 * NAMNGIVNA fält citeras - aldrig hela kroppen, aldrig headers.
 *
 * Detta skiljer sig medvetet från token-endpointens felhantering, där
 * INGEN del av kroppen citeras: ett OAuth2-felsvar kan eka tillbaka
 * requesten (och därmed client_id), medan ett API-Fault beskriver
 * resursen. Anroparen kör dessutom resultatet genom `redactSecrets()`.
 */
export function describeFault(rawBody: string): string {
  if (!rawBody.trim()) return '';
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return '';
  }
  if (typeof parsed !== 'object' || parsed === null) return '';

  const fault = parsed as {
    reason?: unknown;
    message?: unknown;
    description?: unknown;
    errors?: unknown;
  };
  const parts: string[] = [];
  for (const key of ['reason', 'message', 'description'] as const) {
    if (typeof fault[key] === 'string' && fault[key]) {
      parts.push(`${key}: ${fault[key]}`);
    }
  }
  if (Array.isArray(fault.errors)) {
    const errors = fault.errors.filter(
      (e): e is string => typeof e === 'string',
    );
    if (errors.length) parts.push(`errors: ${errors.join('; ')}`);
  }
  return parts.length ? ` Tjänstens svar - ${parts.join(', ')}.` : '';
}

/** Säker, secret-fri beskrivning av ett faktiskt utfört anrop - för rapportering. */
export interface LantmaterietCallTrace {
  method: 'GET';
  /** Fullständig URL UTAN credentials (de skickas som header, aldrig i URL). */
  url: string;
  httpStatus: number;
  contentType: string | null;
  responseBytes: number;
}

export interface LantmaterietJsonResult<T> {
  data: T;
  trace: LantmaterietCallTrace;
}

/**
 * Minimal, read-only HTTP-transport för Lantmäteriets Direkt-API:er.
 *
 * Medvetet begränsad till GET för BRF-103A (capability probe): ingen
 * skrivande eller bred POST-baserad hämtning behövs för att verifiera
 * åtkomst, och en klient som inte KAN göra mer än GET kan heller inte av
 * misstag användas till mer.
 *
 * SafeHttpClient (document-discovery) är avsiktligt INTE återanvänd här:
 * den kan inte skicka custom headers och därmed inte en Authorization-
 * header, och dess robots.txt-/SSRF-skydd är byggt för crawl av okända
 * värdar - inte för ett autentiserat, avtalat API mot en känd motpart.
 */
export class LantmaterietHttpClient {
  private readonly rateLimiter: RateLimiter;

  constructor(
    private readonly config: LantmaterietConfig,
    private readonly auth: LantmaterietAuthService,
    private readonly fetchFn: typeof fetch = fetch,
    rateLimiter?: RateLimiter,
  ) {
    this.rateLimiter =
      rateLimiter ?? new RateLimiter(config.maxRequestsPerMinute, realClock);
  }

  /** Maskerar consumer key/secret i godtycklig text innan den lämnar integrationen. */
  private redact(text: string): string {
    return redactSecrets(text, [
      this.config.consumerSecret,
      this.config.consumerKey,
    ]);
  }

  /**
   * Ett enda GET-anrop mot en absolut URL, med Bearer-token.
   *
   * Vid HTTP 401 invalideras den cachade token och anropet görs om EXAKT
   * en gång - samma mönster som Bolagsverket-klienten. Ingen ytterligare
   * retry-loop finns: en capability probe ska inte kunna multiplicera sina
   * externa anrop.
   */
  async getJson<T>(
    url: string,
    accept: string = 'application/json',
  ): Promise<LantmaterietJsonResult<T>> {
    let response = await this.performGet(url, accept);
    if (response.status === 401) {
      this.auth.invalidate();
      response = await this.performGet(url, accept);
    }

    const contentType = response.headers.get('content-type');
    const rawBody = await response.text();
    const trace: LantmaterietCallTrace = {
      method: 'GET',
      url,
      httpStatus: response.status,
      contentType,
      responseBytes: Buffer.byteLength(rawBody, 'utf8'),
    };

    if (!response.ok) {
      throw new LantmaterietApiError(
        this.reasonForStatus(response.status),
        this.redact(
          `Lantmäteriet svarade HTTP ${response.status} på GET ${url}.` +
            describeFault(rawBody),
        ),
        response.status,
      );
    }

    let data: T;
    try {
      data = JSON.parse(rawBody) as T;
    } catch {
      throw new LantmaterietApiError(
        'UNEXPECTED_RESPONSE',
        `Kunde inte tolka svaret från GET ${url} som JSON ` +
          `(Content-Type: ${contentType ?? 'okänd'}).`,
        response.status,
      );
    }

    return { data, trace };
  }

  private async performGet(url: string, accept: string): Promise<Response> {
    const token = await this.auth.getAccessToken();
    await this.rateLimiter.waitForSlot();

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.timeoutMs);
    try {
      return await this.fetchFn(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: accept,
        },
        signal: controller.signal,
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new LantmaterietApiError(
          'TIMEOUT',
          `Tidsgränsen överskreds vid GET ${url}.`,
        );
      }
      throw new LantmaterietApiError(
        'NETWORK_ERROR',
        this.redact(
          `Nätverksfel vid GET ${url}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        ),
      );
    } finally {
      clearTimeout(timeout);
    }
  }

  private reasonForStatus(status: number) {
    if (status === 401) return 'AUTH_FAILED' as const;
    if (status === 403) return 'FORBIDDEN' as const;
    if (status === 404) return 'NOT_FOUND' as const;
    if (status === 400) return 'INVALID_REQUEST' as const;
    if (status === 429) return 'RATE_LIMITED' as const;
    if (status >= 500) return 'SERVER_ERROR' as const;
    return 'UNEXPECTED_RESPONSE' as const;
  }
}
