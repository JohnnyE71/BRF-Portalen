/**
 * BRF-117B — port mot Lantmäteriet för fastighets-/byggnadskedjan.
 *
 * Körs ENDAST efter att `physical-address-resolver.ts` (BRF-117A) redan gett
 * status VERIFIED för en adress - `resolveChain()` tar den verifierade
 * adressens `objektidentitet` och kedjar: Belägenhetsadress GET /{id} →
 * registerenhetsreferens → Byggnad Direkt (referens/beror + GET /{id} per
 * byggnad) och Fastighetsindelning Direkt (OGC Features,
 * registerenhetsomradesytor) parallellt.
 *
 * Precis som `LantmaterietAddressLookup` (BRF-117A): en `Noop`-implementation
 * tills BÅDA Byggnad Direkt och Fastighetsindelning Direkt är prenumererade
 * (BRF-103A-principen - ett giltigt token bevisar aldrig produktåtkomst).
 * Byggnad och Fastighetsindelning kan vara i olika prenumerationslägen var
 * för sig - `resolveChain()` rapporterar det som faktiskt gick, inte allt
 * eller inget.
 */
import { BelagenhetsadressClient } from '../lantmateriet/belagenhetsadress/belagenhetsadress-client.service';
import { ByggnadClient } from '../lantmateriet/byggnad/byggnad-client.service';
import { FastighetsindelningClient } from '../lantmateriet/fastighetsindelning/fastighetsindelning-client.service';
import { LantmaterietApiError } from '../lantmateriet/http/lantmateriet-api.errors';
import { redactSecrets } from '../lantmateriet/http/redact-secrets';

export interface RawProperty {
  objektidentitet: string;
  designation: string | null;
  municipality: string | null;
  /** Rå GeoJSON-geometri i EPSG:3006 (ej ännu transformerad). */
  geometry: { type: string; coordinates: unknown } | null;
  arealSqm: number | null;
  /**
   * BRF-140 — registerenhetens egen objektidentitet (alltid känd - det är
   * ID:t kedjan kördes med). Byggnad Direkt taggar en byggnad med DENNA
   * identifierare (se `RawBuilding.propertyObjectId`), INTE med
   * `objektidentitet` ovan (Fastighetsindelnings per-yta-feature-ID - en
   * annan namnrymd). Threading igenom detta fält gör
   * `matchBuildingsToProperties()`s Tier 2 möjlig utan att gissa/uppfinna
   * en ny nyckel - se `building-property-matching.ts`. Optional (inte alla
   * historiska testfixturer/anropare sätter det) - `undefined`/`null`
   * betyder bara att Tier 2-matchning inte kan användas för just den
   * fastigheten, aldrig ett fel.
   */
  registerenhetId?: string | null;
}

export interface RawBuilding {
  objektidentitet: string;
  propertyObjectId: string | null;
  /** Rå GeoJSON-geometri i EPSG:3006 (ej ännu transformerad) - null om inget byggnadsdel/yta-fält fanns. */
  geometry: { type: string; coordinates: unknown } | null;
  /**
   * BRF-130 — Lantmäteriets EGET `byggnadsattribut.huvudbyggnad`-fält
   * (Byggnad Direkt v3). `null` = Lantmäteriet angav inget värde ("okänt"),
   * INTE "inte huvudbyggnad". Aldrig härledd/gissad - se moduldoc.
   */
  isMainBuilding: boolean | null;
  /** Lantmäteriets `byggnadsattribut.nybyggnadsar` (byggår), `null` om okänt. */
  constructionYear: number | null;
}

/**
 * BRF-120B — EN belägenhetsadress bland SAMTLIGA Lantmäteriet anger för en
 * registerenhet (`GET /registerenhet/{id}`, empiriskt verifierat mot Dalen
 * nr 26: Växthusgatan 20A + 20B). Aldrig konstruerad/gissad - varje fält
 * kommer verbatim ur Lantmäteriets svar, byggt med SAMMA fältuppsättning
 * (`adressomrade.faststalltNamn` + `adressplatsbeteckning`) som redan
 * dokumenterad i `belagenhetsadress.dto.ts`.
 */
export interface RawAddress {
  objektidentitet: string;
  /** "Växthusgatan 20B" - gatunamn + adressplatsnummer + ev. bokstavstillägg, hopsatt av Lantmäteriets EGNA fält. */
  street: string;
  postalCode: string | null;
  city: string | null;
  /** Adressens egen koordinat (EPSG:3006) - null om Lantmäteriet inte gav en punktgeometri för just denna adress. */
  point: { easting: number; northing: number } | null;
}

export interface ResolvedChain {
  /** Adressens egen koordinat (EPSG:3006) om Belägenhetsadress gav en - null annars. */
  addressPoint: { easting: number; northing: number } | null;
  registerenhet: { objektidentitet: string; designation: string | null } | null;
  municipality: string | null;
  properties: RawProperty[];
  buildings: RawBuilding[];
  /**
   * BRF-120B: SAMTLIGA belägenhetsadresser för registerenheten - inte bara
   * den ursprungligt matchade ingångsadressen. Kan innehålla FLER än en
   * (Dalen nr 26: 2) eller vara tom om `GET /registerenhet/{id}` misslyckas
   * (ett fel här blir ALLTID en `warning`, aldrig ett avbrutet kedjeanrop -
   * STEG 14: ett misslyckat reverslookup får aldrig radera/försämra något
   * redan lagrat).
   */
  addresses: RawAddress[];
  /** Läsbara varningar (t.ex. "Byggnad Direkt: 403 - prenumeration saknas") - aldrig ett kastat fel. */
  warnings: string[];
  requests: number;
}

export type PropertyChainOutcome =
  | { kind: 'NOT_ENABLED' }
  | {
      kind: 'UNAVAILABLE';
      note: string;
      requests: number;
    }
  | { kind: 'RESOLVED'; chain: ResolvedChain };

export interface LantmaterietPropertyLookup {
  readonly enabled: boolean;
  resolveChain(addressObjektidentitet: string): Promise<PropertyChainOutcome>;
  /**
   * BRF-125 — samma kedja som `resolveChain()`, men startad direkt från ett
   * REDAN KÄNT registerenhets-ID (t.ex. `registerenhetsreferens` från en
   * Fastighetsindelning-beteckningsträff) i stället för från en
   * belägenhetsadress. Hoppar ENDAST över steg 1 (Belägenhetsadress GET /{id}
   * → registerenhetsreferens) - resten av kedjan (Fastighetsindelning/
   * Byggnad/registerenhetens adresser) är exakt densamma koden.
   */
  resolveChainFromRegisterenhet(
    registerenhetId: string,
    designation: string | null,
  ): Promise<PropertyChainOutcome>;
}

export class NoopLantmaterietPropertyLookup implements LantmaterietPropertyLookup {
  readonly enabled = false;
  resolveChain(_id: string): Promise<PropertyChainOutcome> {
    void _id;
    return Promise.resolve({ kind: 'NOT_ENABLED' });
  }
  resolveChainFromRegisterenhet(
    _id: string,
    _designation: string | null,
  ): Promise<PropertyChainOutcome> {
    void _id;
    void _designation;
    return Promise.resolve({ kind: 'NOT_ENABLED' });
  }
}

/**
 * Verklig kedja mot Belägenhetsadress (GET /{id}), Byggnad Direkt och
 * Fastighetsindelning Direkt. Byggnad/Fastighetsindelning anropas oavsett om
 * DEN ANDRA saknar prenumeration - varje källas fel blir en `warning`, inte
 * ett avbrutet kedjeanrop (en BRF kan ha fastighetsgeometri men sakna
 * byggnadsgeometri, eller tvärtom).
 */
export class LantmaterietPropertyChainLookup implements LantmaterietPropertyLookup {
  readonly enabled = true;
  constructor(
    private readonly belagenhetsadress: Pick<
      BelagenhetsadressClient,
      'getById' | 'getByRegisterenhet'
    >,
    private readonly byggnad: Pick<
      ByggnadClient,
      'findByRegisterenhet' | 'getById'
    >,
    private readonly fastighetsindelning: Pick<
      FastighetsindelningClient,
      'getParcelByRegisterenhet'
    >,
    private readonly secrets: ReadonlyArray<string | undefined | null>,
  ) {}

  private redact(text: string): string {
    return redactSecrets(text, this.secrets);
  }

  async resolveChain(
    addressObjektidentitet: string,
  ): Promise<PropertyChainOutcome> {
    let full: Awaited<ReturnType<typeof this.belagenhetsadress.getById>>;
    try {
      full = await this.belagenhetsadress.getById(addressObjektidentitet);
    } catch (err) {
      return {
        kind: 'UNAVAILABLE',
        note: this.describeError('Belägenhetsadress GET /{id}', err),
        requests: 1,
      };
    }
    // BRF-117B, empiriskt bekräftat mot riktiga data: svaret är en
    // FeatureCollection, ALDRIG ett bart {geometry, properties}-objekt.
    const feature = full.data.features[0];
    if (!feature) {
      return {
        kind: 'UNAVAILABLE',
        note: 'Belägenhetsadress GET /{id} gav en tom FeatureCollection - adressen kunde inte slås upp.',
        requests: 1,
      };
    }
    const props = feature.properties;
    const registerenhetRef = props.registerenhetsreferens;
    if (!registerenhetRef?.objektidentitet) {
      return {
        kind: 'UNAVAILABLE',
        note: 'Adressobjektet saknar registerenhetsreferens - ingen fastighet/byggnad kan slås upp.',
        requests: 1,
      };
    }
    const addressPoint = feature.geometry
      ? {
          easting: feature.geometry.coordinates[0],
          northing: feature.geometry.coordinates[1],
        }
      : null;

    const knownMunicipality =
      props.adressomrade?.kommundel?.kommun?.kommunnamn ?? null;
    const rest = await this.resolveChainCore(
      registerenhetRef.objektidentitet,
      registerenhetRef.beteckning ?? null,
      knownMunicipality,
    );
    // `resolveChainCore()` (den privata kärnan) returnerar aldrig
    // `NOT_ENABLED` - endast `Noop`-implementationen gör det (typen är delad
    // via det publika `LantmaterietPropertyLookup`-interfacet).
    if (rest.kind === 'UNAVAILABLE')
      return { ...rest, requests: rest.requests + 1 };
    if (rest.kind === 'NOT_ENABLED') return rest;
    return {
      kind: 'RESOLVED',
      chain: {
        ...rest.chain,
        addressPoint,
        requests: rest.chain.requests + 1,
      },
    };
  }

  /**
   * BRF-125 — startar kedjan direkt från ett redan känt registerenhets-ID
   * (t.ex. `registerenhetsreferens` från en Fastighetsindelning-
   * beteckningsträff). `addressPoint` blir alltid `null` - ingen adresspunkt
   * finns att härleda utan en belägenhetsadress. `municipality` härleds i
   * stället från Fastighetsindelnings EGNA `kommunnamn`-fält (versalt) -
   * den enda källa som finns tillgänglig i denna väg.
   */
  async resolveChainFromRegisterenhet(
    registerenhetId: string,
    designation: string | null,
  ): Promise<PropertyChainOutcome> {
    return this.resolveChainCore(registerenhetId, designation, null);
  }

  private async resolveChainCore(
    registerenhetId: string,
    designation: string | null,
    knownMunicipality: string | null,
  ): Promise<PropertyChainOutcome> {
    let requests = 0;
    const warnings: string[] = [];
    let municipality: string | null = knownMunicipality;

    const properties: RawProperty[] = [];
    try {
      const parcelResult =
        await this.fastighetsindelning.getParcelByRegisterenhet(
          registerenhetId,
        );
      requests += 1;
      for (const feature of parcelResult.data.features) {
        // BRF-125: Fastighetsindelnings EGNA `kommunnamn`-fält (versalt) -
        // enda sättet att härleda kommun när kedjan startas UTAN en
        // belägenhetsadress (`resolveChainFromRegisterenhet()`). Den
        // adressbaserade vägen (`resolveChain()`) föredrar sitt eget,
        // redan etablerade `adressomrade.kommundel.kommun.kommunnamn` och
        // skriver över detta i sin wrapper om det finns.
        if (!municipality && feature.properties.kommunnamn) {
          municipality = feature.properties.kommunnamn;
        }
        properties.push({
          objektidentitet:
            feature.properties.objektidentitet ?? registerenhetId,
          designation,
          municipality,
          geometry: feature.geometry,
          // BRF-117B: `registerenhetsomradesytor` saknar helt ett areal-fält
          // i ett riktigt svar (empiriskt bekräftat) - alltid null tills en
          // annan datakälla för area identifieras.
          arealSqm: null,
          registerenhetId,
        });
      }
      if (properties.length === 0) {
        warnings.push(
          'Fastighetsindelning Direkt gav inga fastighetsytor för registerenheten.',
        );
      }
    } catch (err) {
      requests += 1;
      warnings.push(this.describeError('Fastighetsindelning Direkt', err));
    }

    // BRF-120B: SAMTLIGA belägenhetsadresser för registerenheten - den
    // tidigare oimplementerade `GET /registerenhet/{id}` (se
    // `belagenhetsadress-client.service.ts`). Ett fel här blir ALLTID en
    // `warning`, aldrig ett avbrutet kedjeanrop - exakt samma mönster som
    // Fastighetsindelning/Byggnad nedan (STEG 14: får aldrig radera/
    // försämra något redan lagrat).
    const addresses: RawAddress[] = [];
    try {
      const registerenhetResult =
        await this.belagenhetsadress.getByRegisterenhet(registerenhetId);
      requests += 1;
      for (const addrFeature of registerenhetResult.data.features) {
        const p = addrFeature.properties;
        const gata = p.adressomrade?.faststalltNamn;
        const nr =
          p.adressplatsattribut?.adressplatsbeteckning?.adressplatsnummer;
        const suffix =
          p.adressplatsattribut?.adressplatsbeteckning?.bokstavstillagg ?? '';
        if (!gata || !nr) {
          warnings.push(
            `Belägenhetsadress ${p.objektidentitet}: saknar gatunamn/adressplatsnummer i /registerenhet/{id}-svaret - utesluten ur addresses.`,
          );
          continue;
        }
        addresses.push({
          objektidentitet: p.objektidentitet,
          street: `${gata} ${nr}${suffix}`.trim(),
          postalCode:
            p.adressplatsattribut?.postnummer != null
              ? String(p.adressplatsattribut.postnummer)
              : null,
          city: p.adressplatsattribut?.postort ?? null,
          point: addrFeature.geometry
            ? {
                easting: addrFeature.geometry.coordinates[0],
                northing: addrFeature.geometry.coordinates[1],
              }
            : null,
        });
      }
      if (addresses.length === 0) {
        warnings.push(
          'Belägenhetsadress Direkt GET /registerenhet/{id} gav inga adresser för registerenheten.',
        );
      }
    } catch (err) {
      requests += 1;
      warnings.push(
        this.describeError(
          'Belägenhetsadress Direkt GET /registerenhet/{id}',
          err,
        ),
      );
    }

    const buildings: RawBuilding[] = [];
    try {
      const refs = await this.byggnad.findByRegisterenhet(registerenhetId);
      requests += 1;
      for (const buildingId of refs.data) {
        try {
          const b = await this.byggnad.getById(buildingId);
          requests += 1;
          const feature = b.data.features[0];
          const yta = feature?.properties.byggnadsdel?.find(
            (d) => d.byggnadsyta?.yta,
          )?.byggnadsyta?.yta;
          const attribut = feature?.properties.byggnadsattribut;
          buildings.push({
            objektidentitet: buildingId,
            propertyObjectId: registerenhetId,
            geometry: yta ?? null,
            // BRF-130: Lantmäteriets EGET huvudbyggnad-fält - aldrig gissad.
            // `undefined` (fältet saknades i svaret) normaliseras till `null`,
            // samma betydelse ("okänt") som en explicit `null` skulle haft.
            isMainBuilding: attribut?.huvudbyggnad ?? null,
            constructionYear: attribut?.nybyggnadsar ?? null,
          });
        } catch (err) {
          requests += 1;
          warnings.push(
            this.describeError(`Byggnad Direkt GET /${buildingId}`, err),
          );
        }
      }
      if (refs.data.length === 0) {
        warnings.push(
          'Byggnad Direkt: inga byggnader hittades för registerenheten (referens/beror gav en tom lista).',
        );
      }
    } catch (err) {
      requests += 1;
      warnings.push(this.describeError('Byggnad Direkt referens/beror', err));
    }

    return {
      kind: 'RESOLVED',
      chain: {
        // Satt av `resolveChain()`s wrapper när kedjan startades från en
        // belägenhetsadress - alltid `null` här (denna kärna känner ingen
        // adresspunkt).
        addressPoint: null,
        registerenhet: {
          objektidentitet: registerenhetId,
          designation,
        },
        municipality,
        properties,
        buildings,
        addresses,
        warnings,
        requests,
      },
    };
  }

  private describeError(label: string, err: unknown): string {
    if (err instanceof LantmaterietApiError) {
      return this.redact(
        `${label}: ${err.reason}${err.httpStatus ? ` (HTTP ${err.httpStatus})` : ''} - ${err.message}`,
      );
    }
    return this.redact(
      `${label}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}
