import { LantmaterietConfig } from '../config/lantmateriet-config';
import {
  buildLantmaterietUrl,
  LantmaterietHttpClient,
  LantmaterietJsonResult,
} from '../http/lantmateriet-http-client';
import {
  BelagenhetsadressFullResponse,
  BelagenhetsadressReferensResponse,
} from './belagenhetsadress.dto';

/**
 * Läsklient för Belägenhetsadress Direkt v4.2.
 *
 * Endast de READ-ONLY-operationer som faktiskt behövts hittills är
 * implementerade. Kontraktet (paths, parametrar, gränsvärden) är hämtat ur
 * Lantmäteriets egen tekniska beskrivning/publicerade swagger för EXAKT
 * produkt "Belägenhetsadress Direkt", version 4.2 - ingen path är gissad.
 *
 * Implementerade: `GET /referens/fritext` (`searchFritext`, BRF-103A),
 * `GET /{id}` (`getById`, BRF-117B), `GET /registerenhet/{id}`
 * (`getByRegisterenhet`, BRF-120B - se dess egen dokkommentar för varför
 * den var oimplementerad ända till 2026-09-09).
 *
 * MEDVETET fortsatt INTE implementerade: `POST /` (skapa), `POST /registerenhet`
 * (bulk-variant av `getByRegisterenhet` - en enskild BRF behöver aldrig fler
 * än en registerenhet åt gången), `GET /punkt`, `POST /referens/geometri`,
 * `GET /autocomplete/*`. Utanför nuvarande scope, inte bortglömda.
 *
 * Denna klass skriver ALDRIG till databasen. Den har ingen PrismaService
 * och ingen annan persistensberoende - noll DB-writes är strukturellt
 * garanterat, inte bara avsett (jfr BRF-100:s regel om att skrivfrihet ska
 * kunna mätas).
 */

/** Max antal träffar API:t tillåter är 500; 1 är det minsta meningsfulla. */
export const MIN_FRITEXT_MAX_HITS = 1;

export interface FritextSearchOptions {
  /** Söksträng, 3-300 tecken enligt kontraktet. */
  adress: string;
  /** Begränsar antal resultat. Max 500, default (API:t) 100. */
  maxHits?: number;
  /** Fyrsiffrig kommunkod enligt Rikets indelningar. */
  kommunkod?: string;
  /** Populerar adressComponents i svaret. */
  splitAdress?: boolean;
}

export const FRITEXT_MIN_LENGTH = 3;
export const FRITEXT_MAX_LENGTH = 300;
export const FRITEXT_MAX_HITS_LIMIT = 500;

/**
 * Bygger query-strängen för GET /referens/fritext. Ren funktion, testbar
 * utan nätverk - och den enda plats där parameternamnen finns.
 */
export function buildFritextQuery(options: FritextSearchOptions): string {
  const adress = options.adress.trim();
  if (
    adress.length < FRITEXT_MIN_LENGTH ||
    adress.length > FRITEXT_MAX_LENGTH
  ) {
    throw new Error(
      `Söksträngen måste vara ${FRITEXT_MIN_LENGTH}-${FRITEXT_MAX_LENGTH} tecken ` +
        `(fick ${adress.length}).`,
    );
  }

  const params = new URLSearchParams({ adress });
  if (options.maxHits !== undefined) {
    if (
      !Number.isInteger(options.maxHits) ||
      options.maxHits < MIN_FRITEXT_MAX_HITS ||
      options.maxHits > FRITEXT_MAX_HITS_LIMIT
    ) {
      throw new Error(
        `maxHits måste vara ett heltal ${MIN_FRITEXT_MAX_HITS}-${FRITEXT_MAX_HITS_LIMIT} ` +
          `(fick ${options.maxHits}).`,
      );
    }
    params.set('maxHits', String(options.maxHits));
  }
  if (options.kommunkod) {
    params.set('kommunkod', options.kommunkod);
  }
  if (options.splitAdress !== undefined) {
    params.set('splitAdress', String(options.splitAdress));
  }
  return params.toString();
}

export class BelagenhetsadressClient {
  constructor(
    private readonly config: LantmaterietConfig,
    private readonly http: LantmaterietHttpClient,
  ) {}

  /**
   * GET /referens/fritext - hämtar referenser (etikett + objektidentitet)
   * till adresser via en fritextsökning på adressbeteckningen.
   *
   * Detta är den minsta åtkomstverifierande dataoperationen i produkten:
   * den returnerar referenser, inte fulla adressobjekt (ingen berörkrets,
   * ingen geometri), och `maxHits` kan sättas så lågt som 1.
   */
  async searchFritext(
    options: FritextSearchOptions,
  ): Promise<LantmaterietJsonResult<BelagenhetsadressReferensResponse>> {
    const url = `${buildLantmaterietUrl(
      this.config.belagenhetsadressBaseUrl,
      'referens/fritext',
    )}?${buildFritextQuery(options)}`;
    return this.http.getJson<BelagenhetsadressReferensResponse>(url);
  }

  /**
   * BRF-117B: `GET /{id}` - det fulla adressobjektet (en FeatureCollection,
   * se `belagenhetsadress.dto.ts`), inklusive `registerenhetsreferens`
   * (fastigheten/registerenheten adressen tillhör). `includeData=total`
   * MÅSTE skickas - annars returneras enbart `objektidentitet` och inget
   * annat fält alls (empiriskt bekräftat, BRF-117B). `srid=3006` skickas
   * explicit så att `geometry.coordinates` tolkas i rätt system utan att
   * gissa på API:ts default.
   */
  async getById(
    objektidentitet: string,
  ): Promise<LantmaterietJsonResult<BelagenhetsadressFullResponse>> {
    const url = `${buildLantmaterietUrl(
      this.config.belagenhetsadressBaseUrl,
      encodeURIComponent(objektidentitet),
    )}?srid=3006&includeData=total`;
    return this.http.getJson<BelagenhetsadressFullResponse>(url);
  }

  /**
   * BRF-120B: `GET /registerenhet/{id}` - SAMTLIGA belägenhetsadresser för
   * en registerenhet (fastighet). Var MEDVETET oimplementerad sedan
   * BRF-103A (se filens tidigare dokkommentar) tills ett capability-test
   * (2026-09-09, Dalen nr 26) bevisade att endpointen finns i produktens
   * publicerade kontrakt (`docs/api/lantmateriet/Lantmateriet-Belagenhetsadress-Direkt-v4.2-swagger.json`,
   * path `/registerenhet/{id}`), kräver ingen ytterligare prenumeration, och
   * ger EXAKT samma FeatureCollection-form som `getById()` - empiriskt
   * verifierat mot Dalens registerenhet (2 adresser, samma `geometry`/
   * `properties`-struktur som `BelagenhetsadressFullFeature`). Ingen ny DTO
   * behövs. `id` = `registerenhetsreferens.objektidentitet`, INTE en
   * adressobjektidentitet.
   */
  async getByRegisterenhet(
    registerenhetObjektidentitet: string,
  ): Promise<LantmaterietJsonResult<BelagenhetsadressFullResponse>> {
    const url = `${buildLantmaterietUrl(
      this.config.belagenhetsadressBaseUrl,
      `registerenhet/${encodeURIComponent(registerenhetObjektidentitet)}`,
    )}?srid=3006&includeData=total`;
    return this.http.getJson<BelagenhetsadressFullResponse>(url);
  }
}
