import { BolagsverketConfig } from '../config/bolagsverket-config';
import { BolagsverketApiError } from '../http/bolagsverket-api.errors';
import { buildCachedToken, CachedToken, isTokenUsable } from './token-cache';

/**
 * OAuth2 "client credentials"-flödet (RFC 6749 §4.4) mot Bolagsverkets
 * WSO2-baserade API-portal. Bekräftat mot testmiljön "accept2" (se
 * docs/PROJECT_STATUS.md) - grant type/token-svarsformat, token-URL och
 * scope är alla verifierade där. Läses ENDAST från konfiguration
 * (`BolagsverketConfig.tokenUrl`/`.scope`, i sin tur byggd av
 * `loadBolagsverketConfig()` från BOLAGSVERKET_TEST_... eller
 * BOLAGSVERKET_PROD_... beroende på BOLAGSVERKET_ENVIRONMENT), aldrig hårdkodas här - detta
 * gäller särskilt produktionsmiljön, som ännu inte är verifierad från denna
 * kodbas.
 *
 * Cachar token i minnet (se token-cache.ts) så att ett helt pilot-/
 * batchkörning mot 199+ BRF:er inte begär en ny token per organisationsnummer.
 * "Single-flight": om flera anrop råkar behöva en ny token samtidigt delar
 * de på SAMMA pågående token-begäran istället för att skicka flera.
 */
export class BolagsverketAuthService {
  private cached: CachedToken | null = null;
  private inFlight: Promise<CachedToken> | null = null;

  constructor(
    private readonly config: BolagsverketConfig,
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

  /** Tvingar bort en ev. cachad token - används av klienten om ett anrop får 401. */
  invalidate(): void {
    this.cached = null;
  }

  private async fetchNewToken(): Promise<CachedToken> {
    const body = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
    });
    if (this.config.scope) {
      body.set('scope', this.config.scope);
    }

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
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString(),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timeout);
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new BolagsverketApiError(
          'TIMEOUT',
          'Tidsgränsen överskreds vid hämtning av åtkomsttoken från Bolagsverket.',
        );
      }
      throw new BolagsverketApiError(
        'NETWORK_ERROR',
        `Nätverksfel vid hämtning av åtkomsttoken: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (!response.ok) {
      // Läs ALDRIG ut och logga hela svarskroppen här - den kan i teorin
      // eka tillbaka delar av requesten. Endast status citeras.
      throw new BolagsverketApiError(
        'AUTH_FAILED',
        `Bolagsverket nekade token-begäran (HTTP ${response.status}).`,
        response.status,
      );
    }

    let json: unknown;
    try {
      json = await response.json();
    } catch {
      throw new BolagsverketApiError(
        'UNEXPECTED_RESPONSE',
        'Kunde inte tolka token-svaret från Bolagsverket som JSON.',
      );
    }

    const accessToken = (json as { access_token?: unknown }).access_token;
    const expiresIn = (json as { expires_in?: unknown }).expires_in;
    if (typeof accessToken !== 'string' || !accessToken) {
      throw new BolagsverketApiError(
        'UNEXPECTED_RESPONSE',
        'Token-svaret från Bolagsverket saknade ett giltigt access_token.',
      );
    }

    return buildCachedToken(
      accessToken,
      typeof expiresIn === 'number' ? expiresIn : 3600,
      this.now(),
    );
  }
}
