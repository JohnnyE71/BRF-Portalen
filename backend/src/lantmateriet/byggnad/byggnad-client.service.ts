import { LantmaterietConfig } from '../config/lantmateriet-config';
import {
  buildLantmaterietUrl,
  LantmaterietHttpClient,
  LantmaterietJsonResult,
} from '../http/lantmateriet-http-client';
import {
  ByggnadResponse,
  ByggnadsreferensResponse,
  HealthResponse,
} from './byggnad.dto';

/**
 * Läsklient för Byggnad Direkt v3.
 *
 * Kontraktet (paths, parametrar) är hämtat ur Lantmäteriets egen publicerade
 * OpenAPI-yaml (`docs/api/lantmateriet/Lantmateriet-Byggnad-Direkt-v3-byggnad-3.0.1.yaml`)
 * - ingen path är gissad (BRF-102/BRF-110-principen: en parts EGEN
 * publicerade katalog/kontrakt före ett självhärlett mönster).
 *
 * Endast tre, uttryckligen dokumenterade GET-operationer implementeras:
 *   GET /health                  - hälsokontroll (BRF-117B DEL 1: körs FÖRST)
 *   GET /referens/beror/{id}     - byggnadsreferenser för en registerenhet
 *   GET /{id}                    - en byggnad, med `includeData` begränsad
 *                                   till basinformation+geometri (ALDRIG
 *                                   lägenhetsinformation - sprintkrav)
 *
 * Ingen PrismaService, ingen persistens - klienten kan strukturellt inte
 * skriva till databasen (jfr `belagenhetsadress-client.service.ts`).
 */
export class ByggnadClient {
  constructor(
    private readonly config: LantmaterietConfig,
    private readonly http: LantmaterietHttpClient,
  ) {}

  private baseUrl(): string {
    if (!this.config.byggnadBaseUrl) {
      throw new Error(
        'Byggnad Direkt är inte konfigurerat (LANTMATERIET_VER_BYGGNAD_BASE_URL saknas).',
      );
    }
    return this.config.byggnadBaseUrl;
  }

  /** GET /health - den dokumenterade hälsokontrollen. Körs FÖRE något dataanrop (BRF-117B DEL 1). */
  async health(): Promise<LantmaterietJsonResult<HealthResponse>> {
    const url = buildLantmaterietUrl(this.baseUrl(), 'health');
    return this.http.getJson<HealthResponse>(url);
  }

  /**
   * GET /referens/beror/{id} - byggnader som hör till en registerenhet
   * (eller gemensamhetsanläggning). `id` = registerenhetens objektidentitet,
   * t.ex. `registerenhetsreferens.objektidentitet` från Belägenhetsadress.
   */
  async findByRegisterenhet(
    registerenhetObjektidentitet: string,
  ): Promise<LantmaterietJsonResult<ByggnadsreferensResponse>> {
    const url = buildLantmaterietUrl(
      this.baseUrl(),
      `referens/beror/${encodeURIComponent(registerenhetObjektidentitet)}`,
    );
    return this.http.getJson<ByggnadsreferensResponse>(url);
  }

  /**
   * GET /{id} - en byggnad. `includeData` begränsas MEDVETET till
   * basinformation+geometri - `lagenhet` (lägenhetsinformation) efterfrågas
   * ALDRIG (sprintkrav, DEL 5: "Ingen lägenhetsinformation").
   */
  async getById(
    byggnadObjektidentitet: string,
  ): Promise<LantmaterietJsonResult<ByggnadResponse>> {
    const url = `${buildLantmaterietUrl(
      this.baseUrl(),
      encodeURIComponent(byggnadObjektidentitet),
    )}?includeData=basinformation%2Cgeometri&srid=3006`;
    return this.http.getJson<ByggnadResponse>(url);
  }
}
