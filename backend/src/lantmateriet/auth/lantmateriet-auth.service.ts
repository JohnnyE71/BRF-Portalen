import {
  buildCachedToken,
  CachedToken,
  isTokenUsable,
} from '../../bolagsverket/auth/token-cache';
import {
  LantmaterietClientAuthMethod,
  LantmaterietConfig,
} from '../config/lantmateriet-config';
import { LantmaterietApiError } from '../http/lantmateriet-api.errors';
import { redactSecrets } from '../http/redact-secrets';

/**
 * OAuth2 "client credentials"-flödet (RFC 6749 §4.4) mot Lantmäteriets
 * WSO2-baserade API Manager.
 *
 * `Consumer Key` används som klientidentifierare (client_id) och
 * `Consumer Secret` som klienthemlighet (client_secret) - Lantmäteriets
 * egen namngivning för samma två OAuth2-begrepp.
 *
 * VIKTIGT (BRF-103A): vilken av de två tillåtna klientautentiserings-
 * metoderna tjänsten FAKTISKT accepterar antas inte i förväg. RFC 6749
 * §2.3.1 anger `Authorization: Basic base64(client_id:client_secret)` som
 * den metod en auktorisationsserver MÅSTE stödja, och client_id/
 * client_secret i request-body som en metod den FÅR stödja.
 * `clientAuthMethod` gör valet explicit och injicerbart så att
 * capability-proben kan fastställa det empiriskt mot verifieringsmiljön
 * och rapportera vad som verkligen gällde - i stället för att gissa.
 *
 * Token cachas i minnet (delad token-cache-logik med
 * Bolagsverket-integrationen) med "single-flight": om flera anrop behöver
 * en ny token samtidigt delar de SAMMA pågående token-begäran.
 *
 * Access token exponeras ALDRIG utanför denna klass annat än som
 * Authorization-header i ett faktiskt API-anrop. `describeLastTokenGrant()`
 * ger säker metadata (status, token_type, expires_in) UTAN själva token.
 */
export interface LantmaterietTokenGrantInfo {
  httpStatus: number;
  grantType: 'client_credentials';
  clientAuthMethod: LantmaterietClientAuthMethod;
  tokenType: string | null;
  expiresInSeconds: number | null;
  scope: string | null;
  /** Längd på mottagen token - bevis på att en token faktiskt kom, utan att röja den. */
  accessTokenLength: number;
}

export class LantmaterietAuthService {
  private cached: CachedToken | null = null;
  private inFlight: Promise<CachedToken> | null = null;
  private lastGrant: LantmaterietTokenGrantInfo | null = null;

  constructor(
    private readonly config: LantmaterietConfig,
    private readonly clientAuthMethod: LantmaterietClientAuthMethod = 'basic',
    private readonly fetchFn: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  async getAccessToken(): Promise<string> {
    if (isTokenUsable(this.cached, this.now())) {
      return this.cached.accessToken;
    }
    if (!this.inFlight) {
      this.inFlight = this.fetchNewToken().finally(() => {
        this.inFlight = null;
      });
    }
    const token = await this.inFlight;
    this.cached = token;
    return token.accessToken;
  }

  /** Tvingar bort en ev. cachad token - används av klienten vid HTTP 401. */
  invalidate(): void {
    this.cached = null;
  }

  /**
   * Säker metadata om den senast lyckade token-begäran. Innehåller
   * medvetet INTE access_token - endast dess längd, så att en rapport kan
   * bevisa att en token mottogs utan att någonsin visa den.
   */
  describeLastTokenGrant(): LantmaterietTokenGrantInfo | null {
    return this.lastGrant;
  }

  /** Maskerar consumer key/secret i godtycklig text innan den lämnar integrationen. */
  private redact(text: string): string {
    return redactSecrets(text, [
      this.config.consumerSecret,
      this.config.consumerKey,
    ]);
  }

  private buildTokenRequest(): {
    headers: Record<string, string>;
    body: string;
  } {
    const params = new URLSearchParams({ grant_type: 'client_credentials' });
    if (this.config.scope) {
      params.set('scope', this.config.scope);
    }
    const headers: Record<string, string> = {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    };

    if (this.clientAuthMethod === 'basic') {
      const encoded = Buffer.from(
        `${encodeURIComponent(this.config.consumerKey)}:${encodeURIComponent(
          this.config.consumerSecret,
        )}`,
        'utf8',
      ).toString('base64');
      headers.Authorization = `Basic ${encoded}`;
    } else {
      params.set('client_id', this.config.consumerKey);
      params.set('client_secret', this.config.consumerSecret);
    }

    return { headers, body: params.toString() };
  }

  private async fetchNewToken(): Promise<CachedToken> {
    const { headers, body } = this.buildTokenRequest();

    let response: Response;
    try {
      const controller = new AbortController();
      const timeout = setTimeout(
        () => controller.abort(),
        this.config.timeoutMs,
      );
      try {
        response = await this.fetchFn(this.config.tokenUrl, {
          method: 'POST',
          headers,
          body,
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timeout);
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new LantmaterietApiError(
          'TIMEOUT',
          'Tidsgränsen överskreds vid hämtning av åtkomsttoken från Lantmäteriet.',
        );
      }
      throw new LantmaterietApiError(
        'NETWORK_ERROR',
        this.redact(
          `Nätverksfel vid hämtning av åtkomsttoken: ${
            err instanceof Error ? err.message : String(err)
          }`,
        ),
      );
    }

    if (!response.ok) {
      // Läs ALDRIG ut och citera svarskroppen här - ett OAuth2-felsvar kan
      // eka tillbaka delar av requesten (inklusive client_id). Endast
      // status och vald autentiseringsmetod citeras.
      throw new LantmaterietApiError(
        'AUTH_FAILED',
        `Lantmäteriet nekade token-begäran (HTTP ${response.status}, ` +
          `klientautentisering: ${this.clientAuthMethod}).`,
        response.status,
      );
    }

    let json: unknown;
    try {
      json = await response.json();
    } catch {
      throw new LantmaterietApiError(
        'UNEXPECTED_RESPONSE',
        'Kunde inte tolka token-svaret från Lantmäteriet som JSON.',
      );
    }

    const payload = json as {
      access_token?: unknown;
      expires_in?: unknown;
      token_type?: unknown;
      scope?: unknown;
    };

    if (typeof payload.access_token !== 'string' || !payload.access_token) {
      throw new LantmaterietApiError(
        'UNEXPECTED_RESPONSE',
        'Token-svaret från Lantmäteriet saknade ett giltigt access_token.',
      );
    }

    const expiresInSeconds =
      typeof payload.expires_in === 'number' ? payload.expires_in : null;

    this.lastGrant = {
      httpStatus: response.status,
      grantType: 'client_credentials',
      clientAuthMethod: this.clientAuthMethod,
      tokenType:
        typeof payload.token_type === 'string' ? payload.token_type : null,
      expiresInSeconds,
      scope: typeof payload.scope === 'string' ? payload.scope : null,
      accessTokenLength: payload.access_token.length,
    };

    return buildCachedToken(
      payload.access_token,
      expiresInSeconds ?? 3600,
      this.now(),
    );
  }
}
