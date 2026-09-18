import { BolagsverketConfig } from '../config/bolagsverket-config';
import { BolagsverketAuthService } from '../auth/bolagsverket-auth.service';
import { BolagsverketApiError } from './bolagsverket-api.errors';
import { Clock, RateLimiter, realClock } from './rate-limiter';

const MAX_ATTEMPTS = 3;
const BASE_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 5_000;

function isTransient(status: number): boolean {
  return status === 429 || status >= 500;
}

/**
 * BRF-004D-B (bugg hittad via live-verifiering): `new URL(path, base)` tolkar
 * ett `path` som börjar med "/" som en ABSOLUT sökväg från basens ORIGIN,
 * inte relativt basens fulla path - det tappar tyst bort ett path-prefix som
 * "/vardefulla-datamangder/v1" i apiBaseUrl. Konkatenerar istället explicit
 * med normaliserade snedstreck, oavsett om inputen har inledande/avslutande "/".
 */
function buildUrl(baseUrl: string, path: string): string {
  const trimmedBase = baseUrl.replace(/\/+$/, '');
  const trimmedPath = path.replace(/^\/+/, '');
  return `${trimmedBase}/${trimmedPath}`;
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

/**
 * Lågnivå-transport mot Bolagsverkets API. Ansvarar för: Bearer-header från
 * BolagsverketAuthService, hastighetsbegränsning (RateLimiter, krav #6),
 * timeout, samt begränsad, försiktig retry med backoff för övergående fel
 * (429/5xx) - ALDRIG aggressiv parallellisering, alla anrop är sekventiella.
 *
 * Känner INTE till Bolagsverkets datamodell (organisationer/dokument) - det
 * är BolagsverketClientService/mapping-lagrets ansvar. Denna klass returnerar
 * bara tolkad JSON eller ett strukturerat BolagsverketApiError.
 */
export class BolagsverketHttpClient {
  private readonly rateLimiter: RateLimiter;

  constructor(
    private readonly config: BolagsverketConfig,
    private readonly auth: BolagsverketAuthService,
    private readonly fetchFn: typeof fetch = fetch,
    private readonly clock: Clock = realClock,
  ) {
    this.rateLimiter = new RateLimiter(config.maxRequestsPerMinute, clock);
  }

  /** `path` är relativ mot config.apiBaseUrl, t.ex. "/organisationer/5560000000". */
  async getJson(path: string): Promise<unknown> {
    return this.request(path, { method: 'GET' });
  }

  /**
   * `path` är relativ mot config.apiBaseUrl. Organisationsuppslaget
   * (BRF-004D-B, bekräftat mot testmiljön "accept2") är POST /organisationer
   * med JSON-kropp `{ identitetsbeteckning }` - inte GET mot en path-parameter
   * som ursprungligen antogs.
   */
  async postJson(path: string, body: unknown): Promise<unknown> {
    return this.request(path, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
    });
  }

  /**
   * BRF-110: binärt svar (Bolagsverkets `GET /dokument/{dokumentId}` ger
   * `application/zip`). Samma auth, rate limit, timeout och retry som
   * JSON-vägen - bara svarskroppen läses annorlunda. Returnerar råa byte
   * plus content-type så att anroparen kan verifiera filsignatur och typ
   * (sprintkrav 37) i stället för att lita på metadata.
   */
  async getBinary(
    path: string,
    accept = 'application/zip',
  ): Promise<{ bytes: Buffer; contentType: string | null; status: number }> {
    const response = await this.requestRaw(path, {
      method: 'GET',
      headers: { Accept: accept },
    });
    try {
      const ab = await response.arrayBuffer();
      return {
        bytes: Buffer.from(ab),
        contentType: response.headers.get('content-type'),
        status: response.status,
      };
    } catch {
      throw new BolagsverketApiError(
        'UNEXPECTED_RESPONSE',
        `Kunde inte läsa binärt svar från Bolagsverket (${path}).`,
      );
    }
  }

  private async request(
    path: string,
    init: {
      method: 'GET' | 'POST';
      body?: string;
      headers?: Record<string, string>;
    },
  ): Promise<unknown> {
    const response = await this.requestRaw(path, init);
    try {
      return await response.json();
    } catch {
      throw new BolagsverketApiError(
        'UNEXPECTED_RESPONSE',
        `Kunde inte tolka svaret från Bolagsverket (${path}) som JSON.`,
      );
    }
  }

  /**
   * All statushantering (401-retry, 404, 400, 429/5xx-backoff) - returnerar
   * ett OK-svar OLÄST så att JSON- och binärvägen kan dela exakt samma
   * felbeteende (BRF-110: `getBinary()` byggdes utan att duplicera detta).
   */
  private async requestRaw(
    path: string,
    init: {
      method: 'GET' | 'POST';
      body?: string;
      headers?: Record<string, string>;
    },
  ): Promise<Response> {
    let lastError: BolagsverketApiError | null = null;

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      await this.rateLimiter.waitForSlot();

      const token = await this.auth.getAccessToken();
      const url = buildUrl(this.config.apiBaseUrl, path);

      let response: Response;
      try {
        const controller = new AbortController();
        const timeout = setTimeout(
          () => controller.abort(),
          this.config.timeoutMs,
        );
        try {
          response = await this.fetchFn(url, {
            method: init.method,
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: 'application/json',
              'X-Request-Id': crypto.randomUUID(),
              ...init.headers,
            },
            body: init.body,
            signal: controller.signal,
          });
        } finally {
          clearTimeout(timeout);
        }
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          throw new BolagsverketApiError(
            'TIMEOUT',
            `Tidsgränsen (${this.config.timeoutMs} ms) överskreds mot Bolagsverket.`,
          );
        }
        throw new BolagsverketApiError(
          'NETWORK_ERROR',
          `Nätverksfel mot Bolagsverket: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      if (response.status === 401 && attempt === 0) {
        // Token kan ha blivit ogiltig (t.ex. återkallad) trots att vår cache
        // trodde den fortfarande gällde - kasta bort den och försök EN gång
        // till med en färsk token, inte i all oändlighet.
        this.auth.invalidate();
        continue;
      }

      if (response.status === 404) {
        throw new BolagsverketApiError(
          'NOT_FOUND',
          `Bolagsverket hittade ingen post för ${path} (HTTP 404).`,
          404,
        );
      }

      if (response.status === 400) {
        // Bekräftat mot testmiljön (accept2): används bl.a. för en
        // identitetsbeteckning som inte finns i testdatasetet, eller ett
        // ogiltigt kontrollsiffer-format. Skiljs medvetet från NOT_FOUND
        // (som i denna API-familj signaleras via ett tomt `organisationer`-
        // fält i ett 200-svar, inte via HTTP-status - se organisation-mapper.ts).
        let detail = '';
        try {
          const body = (await response.json()) as { detail?: string };
          detail = body.detail ? `: ${body.detail}` : '';
        } catch {
          // Ignorera - detail är bara en bonus-diagnos, inte kritisk.
        }
        throw new BolagsverketApiError(
          'INVALID_REQUEST',
          `Bolagsverket avvisade begäran (HTTP 400) för ${path}${detail}`,
          400,
        );
      }

      if (isTransient(response.status) && attempt < MAX_ATTEMPTS - 1) {
        lastError = new BolagsverketApiError(
          response.status === 429 ? 'RATE_LIMITED' : 'SERVER_ERROR',
          `Bolagsverket svarade HTTP ${response.status} för ${path}.`,
          response.status,
        );
        const delay = backoffDelayMs(
          attempt,
          response.headers.get('retry-after'),
        );
        await this.clock.sleep(delay);
        continue;
      }

      if (response.status === 401 || response.status === 403) {
        // BRF-110: behörighet är ett EGET utfall. Ett giltigt token bevisar
        // inte produktåtkomst (jfr Lantmäteriet-noteringen i CLAUDE.md), och
        // 403 på en dokumentoperation ska kunna särskiljas från ett
        // serverfel av källkedjan (UNAUTHORIZED, inte ERROR).
        throw new BolagsverketApiError(
          'AUTH_FAILED',
          `Bolagsverket nekade åtkomst (HTTP ${response.status}) för ${path}.`,
          response.status,
        );
      }

      if (!response.ok) {
        throw new BolagsverketApiError(
          response.status === 429 ? 'RATE_LIMITED' : 'SERVER_ERROR',
          `Bolagsverket svarade HTTP ${response.status} för ${path}.`,
          response.status,
        );
      }

      return response;
    }

    throw (
      lastError ??
      new BolagsverketApiError(
        'SERVER_ERROR',
        `Bolagsverket-anropet mot ${path} misslyckades efter ${MAX_ATTEMPTS} försök.`,
      )
    );
  }
}
