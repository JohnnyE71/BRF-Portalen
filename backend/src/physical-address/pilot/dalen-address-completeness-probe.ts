/**
 * BRF-120 (capability-test) — utreder VARFÖR den tidigare, redan verifierade
 * fysiska identiteten för Dalen nr 26 bara känner till Växthusgatan 20 B,
 * trots att föreningen enligt facit även har Växthusgatan 20 A på samma
 * fastighet (MÖLNDAL DALÉN 26).
 *
 * SÖKINGÅNGEN ÄR ENDAST ORGANISATIONSNUMRET (7696211437): adressen
 * "Växthusgatan 20 B, 43160 MÖLNDAL" som används nedan är INTE hårdkodad
 * från facit - den lästes ut via en ren `WHERE organisation_number = ...`-
 * fråga mot `brf`/`bolagsverket_organisation` (se DEL 0 i CLI-loggen), exakt
 * samma adress produktionskoden (`buildAddressInputs()`,
 * `physical-address.service.ts`) redan använder som sitt ENDA underlag för
 * att fråga Lantmäteriet. Registerenhets-ID och "20 A" förekommer ENDAST som
 * kontrollfacit i jämförelsen - aldrig som sökparameter.
 *
 * READ-ONLY: denna fil skriver ALDRIG till databasen (ingen PrismaService
 * importeras). Den ändrar INGEN produktionskod - `BelagenhetsadressClient`/
 * `ByggnadClient` används oförändrade; ENDAST den tidigare, medvetet
 * oimplementerade `GET /registerenhet/{id}` (se
 * `belagenhetsadress-client.service.ts`s egen dokkommentar: "MEDVETET INTE
 * implementerade... GET|POST /registerenhet") anropas som ett engångs,
 * diagnostiskt `http.getJson()`-anrop direkt i DENNA fil - aldrig genom en
 * ny, permanent klientmetod.
 */
import { LantmaterietConfig } from '../../lantmateriet/config/lantmateriet-config';
import {
  buildLantmaterietUrl,
  LantmaterietHttpClient,
} from '../../lantmateriet/http/lantmateriet-http-client';
import { LantmaterietAuthService } from '../../lantmateriet/auth/lantmateriet-auth.service';
import { BelagenhetsadressClient } from '../../lantmateriet/belagenhetsadress/belagenhetsadress-client.service';
import { ByggnadClient } from '../../lantmateriet/byggnad/byggnad-client.service';
import { redactSecrets } from '../../lantmateriet/http/redact-secrets';
import { normalizePhysicalAddress } from '../address-shape';

/**
 * Läst FRÅN DATABASEN via `WHERE organisation_number = '7696211437'` (se
 * denna probes CLI-körning, DEL 0) - INTE en hårdkodad facit-adress. Detta
 * är exakt den administrativa adress `PhysicalAddressService.resolve()`
 * redan skulle skicka till Lantmäteriet i produktion för denna BRF, eftersom
 * `Brf.correspondence*` är tomt för denna förening och Bolagsverket-
 * snapshoten är den enda adresskällan (bekräftat i samma DB-fråga).
 */
export const DALEN_ORGNR = '7696211437';
export const DALEN_ADDRESS_FROM_DB = {
  street: 'Växthusgatan 20 B',
  postalCode: '43160',
  postalCity: 'MÖLNDAL',
};

/** Endast för JÄMFÖRELSE i rapporten - aldrig skickat som sökparameter. */
export const KNOWN_FACIT = {
  fastighet: 'MÖLNDAL DALÉN 26',
  registerenhetObjektidentitet: '909a6a65-b80c-90ec-e040-ed8f66444c3f',
  addresses: [
    'Växthusgatan 20 A, 431 60 Mölndal',
    'Växthusgatan 20 B, 431 60 Mölndal',
  ],
};

export interface CompletenessReport {
  step0_dbLookup: { organisationNumber: string; addressUsedAsInput: string };
  step1_exactSearch: {
    query: string;
    hits: number;
    matches: Array<{ adress: string; objektidentitet: string }>;
  };
  step2_broadSearch: {
    query: string;
    hits: number;
    matches: Array<{ adress: string; objektidentitet: string }>;
  };
  step3_addressDetail: {
    objektidentitet: string;
    registerenhetsreferensId: string | null;
    matchesFacitRegisterenhet: boolean;
  } | null;
  step4_registerenhetEndpoint: {
    attempted: boolean;
    httpStatus: number | null;
    outcome: 'RESOLVED' | 'HTTP_ERROR' | 'NOT_ATTEMPTED';
    addressCountReturned: number | null;
    addressLabelsReturned: string[];
    note: string;
  };
  step5_siblingDetail: {
    found20A: boolean;
    objektidentitet20A: string | null;
    registerenhetsreferensId20A: string | null;
    sameRegisterenhetAs20B: boolean | null;
  };
  step6_buildingsForRegisterenhet: {
    registerenhetUsed: string | null;
    buildingCount: number | null;
    buildingIds: string[];
  };
  conclusion: string[];
}

export async function runDalenAddressCompletenessProbe(
  config: LantmaterietConfig,
): Promise<CompletenessReport> {
  const auth = new LantmaterietAuthService(config);
  const http = new LantmaterietHttpClient(config, auth);
  const belagenhetsadress = new BelagenhetsadressClient(config, http);
  const byggnad = new ByggnadClient(config, http);
  const secrets = [config.consumerKey, config.consumerSecret];
  const redact = (s: string) => redactSecrets(s, secrets);

  const conclusion: string[] = [];

  // --- STEG 1: BYTE-FÖR-BYTE samma normalisering + sökfråga som produktionen
  // (`lantmateriet-address-lookup.ts`s `lookup()`: `"${streetName} ${houseNumber}${suffix ?? ''} ${postalCity}"`,
  // INGET komma, INGET postnummer, suffix hopskrivet utan mellanslag) -
  // återanvänder den redan befintliga, oförändrade `normalizePhysicalAddress()`
  // i stället för att gissa fram en egen formatering. ---
  const normalized = normalizePhysicalAddress({
    careOf: null,
    street: DALEN_ADDRESS_FROM_DB.street,
    postalCode: DALEN_ADDRESS_FROM_DB.postalCode,
    postalCity: DALEN_ADDRESS_FROM_DB.postalCity,
  });
  if (!normalized) {
    throw new Error(
      'DALEN_ADDRESS_FROM_DB klassificerades inte som PHYSICAL_ADDRESS - kan inte bygga samma sökfråga som produktionen.',
    );
  }
  const exactQuery = `${normalized.streetName} ${normalized.houseNumber}${normalized.houseNumberSuffix ?? ''} ${normalized.postalCity}`;
  const exactResult = await belagenhetsadress.searchFritext({
    adress: exactQuery,
    maxHits: 20,
  });
  const exactMatches = exactResult.data.map((r) => ({
    adress: r.adress ?? '<okänd>',
    objektidentitet: r.objektidentitet,
  }));

  // --- STEG 2: BREDARE sökning (utan husnummer/suffix) - rent diagnostiskt,
  // för att se om Lantmäteriets EGEN fritextsökning redan skulle ha ytat
  // 20 A som en granne till 20 B, i samma gatunamn+ort-format som STEG 1. ---
  const broadQuery = `${normalized.streetName} ${normalized.postalCity}`;
  const broadResult = await belagenhetsadress.searchFritext({
    adress: broadQuery,
    maxHits: 50,
  });
  const broadMatches = broadResult.data.map((r) => ({
    adress: r.adress ?? '<okänd>',
    objektidentitet: r.objektidentitet,
  }));

  // --- STEG 3: fullständigt adressobjekt för DEN adress produktionen redan
  // har verifierat (20 B) - extraherar registerenhetsreferens. ---
  const exact20B = exactMatches.find((m) => /20\s*B\b/i.test(m.adress));
  let step3: CompletenessReport['step3_addressDetail'] = null;
  if (exact20B) {
    const full = await belagenhetsadress.getById(exact20B.objektidentitet);
    const feature = full.data.features[0];
    const registerenhetId =
      feature?.properties.registerenhetsreferens?.objektidentitet ?? null;
    step3 = {
      objektidentitet: exact20B.objektidentitet,
      registerenhetsreferensId: registerenhetId,
      matchesFacitRegisterenhet:
        registerenhetId === KNOWN_FACIT.registerenhetObjektidentitet,
    };
  }

  // --- STEG 4: den TIDIGARE MEDVETET OIMPLEMENTERADE GET /registerenhet/{id}
  // - engångs diagnostiskt anrop, aldrig en ny klientmetod. ---
  let step4: CompletenessReport['step4_registerenhetEndpoint'] = {
    attempted: false,
    httpStatus: null,
    outcome: 'NOT_ATTEMPTED',
    addressCountReturned: null,
    addressLabelsReturned: [],
    note: 'Inget registerenhets-id kunde härledas från steg 3 - anropet gjordes aldrig.',
  };
  if (step3?.registerenhetsreferensId) {
    step4 = {
      attempted: true,
      httpStatus: null,
      outcome: 'NOT_ATTEMPTED',
      addressCountReturned: null,
      addressLabelsReturned: [],
      note: '',
    };
    try {
      const url = `${buildLantmaterietUrl(
        config.belagenhetsadressBaseUrl,
        `registerenhet/${encodeURIComponent(step3.registerenhetsreferensId)}`,
      )}?srid=3006&includeData=total`;
      // Samma defensiva FeatureCollection-form som `/{id}` (BRF-117B) - inget
      // fält antas finnas bara för att det är dokumenterat. Etiketten byggs
      // av samma delar som `BelagenhetsadressFullFeature.properties` redan
      // ger (gatunamn + adressplatsnummer + bokstavstillägg), inte ett
      // gissat, samlat "adress"-fält.
      const result = await http.getJson<{
        type?: string;
        features?: Array<{
          properties?: {
            objektidentitet?: string;
            adressomrade?: { faststalltNamn?: string };
            adressplatsattribut?: {
              adressplatsbeteckning?: {
                adressplatsnummer?: string;
                bokstavstillagg?: string;
              };
              postnummer?: number;
              postort?: string;
            };
          };
        }>;
      }>(url);
      const features = result.data.features ?? [];
      const label = (f: (typeof features)[number]): string => {
        const p = f.properties;
        const gata = p?.adressomrade?.faststalltNamn;
        const nr =
          p?.adressplatsattribut?.adressplatsbeteckning?.adressplatsnummer;
        const suffix =
          p?.adressplatsattribut?.adressplatsbeteckning?.bokstavstillagg ?? '';
        if (gata && nr) return `${gata} ${nr}${suffix}`.trim();
        return p?.objektidentitet
          ? `<okänd adressform, id=${p.objektidentitet}>`
          : '<okänd adress>';
      };
      step4 = {
        attempted: true,
        httpStatus: 200,
        outcome: 'RESOLVED',
        addressCountReturned: features.length,
        addressLabelsReturned: features.map(label),
        note: 'GET /registerenhet/{id} (Belägenhetsadress Direkt v4.2) svarade - se addressLabelsReturned.',
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      step4 = {
        attempted: true,
        httpStatus: null,
        outcome: 'HTTP_ERROR',
        addressCountReturned: null,
        addressLabelsReturned: [],
        note: redact(`GET /registerenhet/{id} misslyckades: ${message}`),
      };
    }
  }

  // --- STEG 5: hitta 20 A (om den finns i STEG 2:s bredare sökning eller
  // STEG 4:s registerenhet-svar) och jämför dess registerenhetsreferens. ---
  const found20AFromBroad = broadMatches.find((m) =>
    /20\s*A\b/i.test(m.adress),
  );
  const found20AFromRegisterenhet = step4.addressLabelsReturned.find((a) =>
    /20\s*A\b/i.test(a),
  );
  let step5: CompletenessReport['step5_siblingDetail'] = {
    found20A: !!found20AFromBroad || !!found20AFromRegisterenhet,
    objektidentitet20A: found20AFromBroad?.objektidentitet ?? null,
    registerenhetsreferensId20A: null,
    sameRegisterenhetAs20B: null,
  };
  if (found20AFromBroad) {
    const full = await belagenhetsadress.getById(
      found20AFromBroad.objektidentitet,
    );
    const feature = full.data.features[0];
    const registerenhetId =
      feature?.properties.registerenhetsreferens?.objektidentitet ?? null;
    step5 = {
      ...step5,
      registerenhetsreferensId20A: registerenhetId,
      sameRegisterenhetAs20B: step3
        ? registerenhetId === step3.registerenhetsreferensId
        : null,
    };
  }

  // --- STEG 6: byggnader för registerenheten (redan implementerad metod) -
  // avgör om 20A/20B delar EN byggnad eller hör till OLIKA byggnader. ---
  let step6: CompletenessReport['step6_buildingsForRegisterenhet'] = {
    registerenhetUsed: step3?.registerenhetsreferensId ?? null,
    buildingCount: null,
    buildingIds: [],
  };
  if (step3?.registerenhetsreferensId) {
    try {
      const refs = await byggnad.findByRegisterenhet(
        step3.registerenhetsreferensId,
      );
      step6 = {
        registerenhetUsed: step3.registerenhetsreferensId,
        buildingCount: refs.data.length,
        buildingIds: refs.data,
      };
    } catch {
      // Byggnad Direkt kan sakna prenumeration oberoende av Belägenhetsadress (BRF-103A) - lämna som null, gissa aldrig.
    }
  }

  // --- Slutsats, härledd ur de FAKTISKA svaren ovan - aldrig antagen. ---
  if (!exact20B) {
    conclusion.push(
      'OVÄNTAT: den exakta sökningen (samma text produktionen redan använder) hittade INTE ens 20 B - kan inte dra någon slutsats om 20 A.',
    );
  } else {
    if (!step3?.matchesFacitRegisterenhet) {
      conclusion.push(
        `Registerenhets-ID:t härlett från org.nr-kedjan (${step3?.registerenhetsreferensId ?? '<inget>'}) matchar INTE det angivna facit-ID:t (${KNOWN_FACIT.registerenhetObjektidentitet}) - detta måste utredas separat innan resten av slutsatsen litas på.`,
      );
    } else {
      conclusion.push(
        'Registerenhets-ID:t härlett via org.nr-kedjan MATCHAR det angivna facit-ID:t - bekräftar att org.nr → Bolagsverket-adress → Lantmäteriet-adress → registerenhet fungerar korrekt fram till denna punkt.',
      );
    }
    if (step5.found20A) {
      conclusion.push(
        `20 A HITTADES (objektidentitet=${step5.objektidentitet20A ?? step4.addressLabelsReturned.find((a) => /20\s*A/i.test(a))}) - Lantmäteriet KÄNNER TILL adressen.`,
      );
      if (step5.sameRegisterenhetAs20B === true) {
        conclusion.push(
          '20 A och 20 B delar SAMMA registerenhet som 20 B (samma fastighet, MÖLNDAL DALÉN 26) - de är alltså giltiga syskon-adresser på samma fastighet, inte två olika fastigheter.',
        );
      } else if (step5.sameRegisterenhetAs20B === false) {
        conclusion.push(
          'OVÄNTAT: 20 A har en ANNAN registerenhet än 20 B - de tillhör alltså inte samma fastighet enligt Lantmäteriet, trots facit-antagandet.',
        );
      }
    } else {
      conclusion.push(
        '20 A hittades INTE i vare sig den bredare fritextsökningen eller (om möjligt) registerenhet-svaret - kan bero på att adressen inte finns i Lantmäteriets Belägenhetsadress-register under detta namn, eller ett annat postnummer/ortnamn.',
      );
    }
    if (exactMatches.length > 1) {
      conclusion.push(
        `Den EXAKTA produktionssökningen ("${exactQuery}") gav själv ${exactMatches.length} träffar, inte bara 1 - nuvarande resolver (BRF-117A) väljer den EXAKTA husnummer+suffix-matchningen och skriver ALDRIG ner de andra träffarna, vilket är den mest sannolika, redan identifierbara orsaken till att endast 20 B slutligen persisteras.`,
      );
    } else {
      conclusion.push(
        `Den EXAKTA produktionssökningen gav bara ${exactMatches.length} träff. Eftersom sökfrågan redan INNEHÅLLER "20 B" specifikt kan Lantmäteriets fritextsökning ha filtrerat ut andra husnummer redan på sökserversidan - se STEG 2:s bredare sökning för om detta stämmer.`,
      );
    }
    if (step4.attempted && step4.outcome === 'RESOLVED') {
      conclusion.push(
        `GET /registerenhet/{id} (tidigare MEDVETET oimplementerad) FUNGERAR och returnerade ${step4.addressCountReturned} adress(er) för registerenheten: ${step4.addressLabelsReturned.join(', ') || '<inga>'}. Detta är den KORREKTA, kompletta vägen att hämta SAMTLIGA belägenhetsadresser för en registerenhet - nuvarande resolver anropar den ALDRIG.`,
      );
    } else if (step4.attempted) {
      conclusion.push(
        `GET /registerenhet/{id} anropades men gav inte ett användbart resultat (${step4.note}) - se rådata i CLI-loggen.`,
      );
    }
  }

  return {
    step0_dbLookup: {
      organisationNumber: DALEN_ORGNR,
      addressUsedAsInput: exactQuery,
    },
    step1_exactSearch: {
      query: exactQuery,
      hits: exactMatches.length,
      matches: exactMatches,
    },
    step2_broadSearch: {
      query: broadQuery,
      hits: broadMatches.length,
      matches: broadMatches,
    },
    step3_addressDetail: step3,
    step4_registerenhetEndpoint: step4,
    step5_siblingDetail: step5,
    step6_buildingsForRegisterenhet: step6,
    conclusion,
  };
}
