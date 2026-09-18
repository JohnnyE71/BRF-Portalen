import * as https from 'node:https';
import * as fs from 'node:fs';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { RateLimiter, realClock } from '../bolagsverket/http/rate-limiter';
import type { Clock } from '../bolagsverket/http/rate-limiter';
import { ScbBusinessRegistryError } from './scb-business-registry.errors';
import type { ScbBusinessRegistryConfig } from './config/scb-business-registry-config';

export interface ScbHttpResponse {
  statusCode: number;
  body: string;
}

/** Lågnivå-transportfunktion - injicerad så tester ALDRIG rör riktig mTLS/nätverk (BRF-023A DEL 12). */
export type ScbHttpRequester = (
  method: 'GET' | 'POST',
  path: string,
  body: string | undefined,
) => Promise<ScbHttpResponse>;

function isTransient(status: number): boolean {
  return status === 429 || status >= 500;
}

/**
 * BRF-023A: isolerad klient för SCB:s allmänna Företagsregister
 * ("Sök på var"-API, privateapi.scb.se/nv0101/v1/sokpavar). Autentisering
 * sker via klientcertifikat (mTLS) - en HELT ANNAN mekanism än
 * `ScbStatisticsClient` (öppet, oautentiserat PxWebApi, statistics/scb/)
 * och `BolagsverketHttpClient` (OAuth2 client credentials). Återanvänder
 * ENDAST generiska, redan etablerade byggstenar (`RateLimiter`, samma
 * timeout/retry-/felhanteringsstil) - ingen kod eller typ delas med de
 * andra myndighetsklienterna. Se ARCHITECTURE.md för fullständig
 * motivering till isoleringen.
 *
 * Endast layout FÖRETAG (JE) implementeras (BRF-023A DEL 4/3) - Arbetsställe
 * (AE) är explicit utanför denna sprints scope.
 *
 * SÄKERHET: certifikatfilens INNEHÅLL och lösenordet lämnar ALDRIG denna
 * klass utåt - de används bara internt för att bygga en `https.Agent`.
 * Inget felmeddelande innehåller lösenordet (Node/OpenSSL exponerar det
 * aldrig i sina egna felsträngar).
 */
@Injectable()
export class ScbBusinessRegistryClient {
  private readonly logger = new Logger(ScbBusinessRegistryClient.name);
  private readonly rateLimiter: RateLimiter;
  private agent: https.Agent | null = null;

  constructor(
    private readonly config: ScbBusinessRegistryConfig,
    @Optional() private readonly requester?: ScbHttpRequester,
    @Optional() clock?: Clock,
  ) {
    this.rateLimiter = new RateLimiter(
      config.maxRequestsPerMinute,
      clock ?? realClock,
    );
  }

  // --- Kategorier ---------------------------------------------------------

  /** GET /api/je/koptakategorier - DEL 5/6: vilka kategorier abonnemanget faktiskt ger åtkomst till. */
  async getPurchasedCategories(): Promise<unknown> {
    return this.request('GET', '/api/je/koptakategorier');
  }

  /** GET /api/je/kategoriermedkodtabeller - samtliga kategorier tillsammans med sina kodtabeller. */
  async getCategoriesWithCodeTables(): Promise<unknown> {
    return this.request('GET', '/api/je/kategoriermedkodtabeller');
  }

  /**
   * POST /api/je/kodtabell - DEL 7: kodtabellen för EN angiven kategori
   * (t.ex. Juridisk form) - används för att VERIFIERA kod 53 mot den
   * verkliga API-åtkomsten, inte bara mot PDF-dokumentationen. Body-formen
   * är inte bekräftad förrän ett riktigt anrop gjorts (SCB:s PDF gav ingen
   * exempel-JSON) - se `cli/scb-business-registry-inventory.cli.ts`.
   */
  async getCodeTable(request: Record<string, unknown>): Promise<unknown> {
    return this.request('POST', '/api/je/kodtabell', request);
  }

  // --- Variabler ------------------------------------------------------------

  /** GET /api/je/koptavariabler - DEL 5/6: vilka variabler abonnemanget faktiskt ger åtkomst till. */
  async getPurchasedVariables(): Promise<unknown> {
    return this.request('GET', '/api/je/koptavariabler');
  }

  /** GET /api/je/variabler - samtliga variabler, inkl. ev. värdemängdsförråd. */
  async getVariables(): Promise<unknown> {
    return this.request('GET', '/api/je/variabler');
  }

  // --- Räkna/hämta företag --------------------------------------------------

  /** POST /api/je/raknaforetag - DEL 9: räknar resultatmängden INNAN ev. hämtning - enda skarpa anropet i BRF-023A. */
  async countCompanies(request: Record<string, unknown>): Promise<unknown> {
    return this.request('POST', '/api/je/raknaforetag', request);
  }

  /**
   * POST /api/je/hamtaforetag - implementerad för att klienten ska täcka
   * samtliga dokumenterade JE-endpoints (DEL 3), men anropas ALDRIG mot
   * riktig data i BRF-023A (DEL 10 - ingen rikstäckande hämtning/import).
   */
  async fetchCompanies(request: Record<string, unknown>): Promise<unknown> {
    return this.request('POST', '/api/je/hamtaforetag', request);
  }

  /**
   * DEL 5: rått GET-anrop (INTE JSON-parsat) - uteslutande avsett för att
   * läsa SCB:s egna HTML-hjälp-/exempelsidor (t.ex. `/help/exampleJe`)
   * under inventeringen, för att upptäcka den verkliga request-formen för
   * POST-endpoints istället för att gissa. Används ALDRIG för de faktiska
   * datauttagen ovan.
   */
  async rawGet(path: string): Promise<ScbHttpResponse> {
    await this.rateLimiter.waitForSlot();
    const requester: ScbHttpRequester =
      this.requester ?? ((m, p, b) => this.defaultRequester(m, p, b));
    return requester('GET', path, undefined);
  }

  // ---------------------------------------------------------------------

  private async request(
    method: 'GET' | 'POST',
    path: string,
    body?: Record<string, unknown>,
  ): Promise<unknown> {
    await this.rateLimiter.waitForSlot();

    const payload = body ? JSON.stringify(body) : undefined;
    const requester: ScbHttpRequester =
      this.requester ?? ((m, p, b) => this.defaultRequester(m, p, b));

    let response: ScbHttpResponse;
    try {
      response = await requester(method, path, payload);
    } catch (err) {
      if (err instanceof ScbBusinessRegistryError) throw err;
      throw new ScbBusinessRegistryError(
        'NETWORK_ERROR',
        `Nätverksfel mot SCB Företagsregister: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    if (response.statusCode === 401) {
      throw new ScbBusinessRegistryError(
        'UNAUTHORIZED',
        `SCB Företagsregister nekade autentisering (HTTP 401) för ${path} - kontrollera certifikat/lösenord.`,
        401,
      );
    }
    if (response.statusCode === 403) {
      throw new ScbBusinessRegistryError(
        'FORBIDDEN',
        `SCB Företagsregister nekade åtkomst (HTTP 403) för ${path} - troligen saknas behörighet till denna layout/endpoint i abonnemanget.`,
        403,
      );
    }
    if (response.statusCode === 404) {
      throw new ScbBusinessRegistryError(
        'NOT_FOUND',
        `SCB Företagsregister hittade ingen resurs för ${path} (HTTP 404).`,
        404,
      );
    }
    if (response.statusCode === 400) {
      throw new ScbBusinessRegistryError(
        'INVALID_REQUEST',
        `SCB Företagsregister avvisade begäran (HTTP 400) för ${path}: ${response.body.slice(0, 500)}`,
        400,
      );
    }
    if (isTransient(response.statusCode)) {
      throw new ScbBusinessRegistryError(
        response.statusCode === 429 ? 'RATE_LIMITED' : 'SERVER_ERROR',
        `SCB Företagsregister svarade HTTP ${response.statusCode} för ${path}.`,
        response.statusCode,
      );
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw new ScbBusinessRegistryError(
        'UNEXPECTED_RESPONSE',
        `SCB Företagsregister svarade oväntat HTTP ${response.statusCode} för ${path}.`,
        response.statusCode,
      );
    }

    if (!response.body) return null;
    try {
      return JSON.parse(response.body);
    } catch {
      throw new ScbBusinessRegistryError(
        'UNEXPECTED_RESPONSE',
        `Kunde inte tolka SCB Företagsregisters svar (${path}) som JSON.`,
      );
    }
  }

  /**
   * Standardtransport: node:https med ett mTLS-certifikat (`https.Agent`
   * med `pfx`/`passphrase`). Certifikatfilen läses en gång och hålls i
   * minnet som en `Buffer` - aldrig loggad, aldrig serialiserad, aldrig
   * exponerad via någon publik metod.
   */
  private getAgent(): https.Agent {
    if (this.agent) return this.agent;
    let pfx: Buffer;
    try {
      pfx = fs.readFileSync(this.config.certPath);
    } catch (err) {
      throw new ScbBusinessRegistryError(
        'CERT_READ_ERROR',
        `Kunde inte läsa certifikatfilen på ${this.config.certPath}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    this.agent = new https.Agent({
      pfx,
      passphrase: this.config.certPassword,
      rejectUnauthorized: true,
    });
    return this.agent;
  }

  private defaultRequester(
    method: 'GET' | 'POST',
    path: string,
    body: string | undefined,
  ): Promise<ScbHttpResponse> {
    return new Promise((resolve, reject) => {
      let agent: https.Agent;
      try {
        agent = this.getAgent();
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }

      const url = new URL(this.config.baseUrl + path);
      const req = https.request(
        url,
        {
          method,
          agent,
          timeout: this.config.timeoutMs,
          headers: {
            Accept: 'application/json',
            ...(body
              ? {
                  'Content-Type': 'application/json',
                  'Content-Length': Buffer.byteLength(body),
                }
              : {}),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => {
            resolve({
              statusCode: res.statusCode ?? 0,
              body: Buffer.concat(chunks).toString('utf-8'),
            });
          });
        },
      );

      req.on('timeout', () => {
        req.destroy();
        reject(
          new ScbBusinessRegistryError(
            'TIMEOUT',
            `Tidsgränsen (${this.config.timeoutMs} ms) överskreds mot SCB Företagsregister (${path}).`,
          ),
        );
      });

      req.on('error', (err: NodeJS.ErrnoException) => {
        // DEL 5: särskilj TLS/certifikatfel (fel lösenord, trasigt
        // certifikat) från vanliga nätverksfel (fel URL, ingen
        // internetåtkomst) - ALDRIG lösenordet i felmeddelandet, Node/OpenSSL
        // inkluderar det aldrig i sina egna felsträngar.
        const isTlsError =
          err.code?.startsWith('ERR_OSSL_') ||
          err.code === 'EPROTO' ||
          err.code === 'ERR_TLS_CERT_ALTNAME_INVALID' ||
          err.code === 'CERT_HAS_EXPIRED' ||
          err.code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE';
        if (isTlsError) {
          reject(
            new ScbBusinessRegistryError(
              'TLS_ERROR',
              `TLS/mTLS-fel mot SCB Företagsregister (${err.code}): ${err.message}`,
            ),
          );
          return;
        }
        reject(
          new ScbBusinessRegistryError(
            'NETWORK_ERROR',
            `Nätverksfel mot SCB Företagsregister (${err.code ?? 'okänd'}): ${err.message}`,
          ),
        );
      });

      if (body) req.write(body);
      req.end();
    });
  }
}
