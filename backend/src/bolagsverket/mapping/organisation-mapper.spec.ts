import { mapBolagsverketOrganisation } from './organisation-mapper';

/**
 * Verkligt, live-verifierat svar (BRF-004D-B) från Bolagsverkets testmiljö
 * "accept2" (API VärdefullaDatamängder v1, POST /organisationer) för
 * testidentiteten 7164099017 - en riktig Bostadsrättsförening-testpost.
 * Detta är INTE ett syntetiskt/gissat exempel - se docs/PROJECT_STATUS.md.
 */
const REAL_BRF_RESPONSE = {
  avregistreradOrganisation: null,
  avregistreringsorsak: null,
  juridiskForm: {
    kod: '53',
    klartext: 'Bostadsrättsföreningar',
    dataproducent: 'SCB',
    fel: null,
  },
  namnskyddslopnummer: null,
  naringsgrenOrganisation: {
    sni: [
      { kod: '68310', klartext: 'Förmedling avseende fastighetsverksamhet' },
      { kod: '35300', klartext: 'Försörjning av värme och kyla' },
    ],
    dataproducent: 'SCB',
    fel: null,
  },
  organisationsdatum: {
    registreringsdatum: '1986-10-24',
    dataproducent: 'Bolagsverket',
    fel: null,
    infortHosScb: '2024-09-06',
  },
  organisationsform: {
    kod: 'BRF',
    klartext: 'Bostadsrättsförening',
    dataproducent: 'Bolagsverket',
    fel: null,
  },
  organisationsidentitet: {
    identitetsbeteckning: '7164099017',
    typ: { kod: 'ORGNR', klartext: 'Organisationsnummer' },
  },
  organisationsnamn: {
    dataproducent: 'Bolagsverket',
    fel: null,
    organisationsnamnLista: [
      {
        namn: 'Testbolag 24 bokat av SKV Bostadsrättsförening',
        organisationsnamntyp: { kod: 'FORETAGSNAMN', klartext: 'Företagsnamn' },
        registreringsdatum: '2024-03-28',
        verksamhetsbeskrivningSarskiltForetagsnamn: null,
      },
    ],
  },
  pagaendeAvvecklingsEllerOmstruktureringsforfarande: null,
  postadressOrganisation: {
    postadress: {
      postnummer: '85181',
      coAdress: null,
      land: null,
      postort: 'SUNDSVALL',
      utdelningsadress: 'Testgatan 1',
    },
    dataproducent: 'Bolagsverket',
    fel: null,
  },
  registreringsland: { kod: 'SE-LAND', klartext: 'Sverige' },
  reklamsparr: null,
  verksamOrganisation: { kod: 'JA', dataproducent: 'SCB', fel: null },
  verksamhetsbeskrivning: {
    beskrivning: 'Testverksamhet ',
    dataproducent: 'Bolagsverket',
    fel: null,
  },
};

describe('mapBolagsverketOrganisation', () => {
  it('mappar det verkliga, live-verifierade BRF-svaret korrekt', () => {
    const mapped = mapBolagsverketOrganisation('7164099017', REAL_BRF_RESPONSE);

    expect(mapped.organisationNumber).toBe('7164099017');
    expect(mapped.rawOrganisationNumber).toBe('7164099017');
    expect(mapped.name).toBe('Testbolag 24 bokat av SKV Bostadsrättsförening');
    expect(mapped.organisationForm).toBe('Bostadsrättsförening');
    // KORRIGERAD: verksamOrganisation.kod="JA" innebär INTE längre "Aktiv" -
    // se deriveStatus()-kommentaren i organisation-mapper.ts. Status är null
    // tills organisationen faktiskt är avregistrerad hos Bolagsverket.
    expect(mapped.status).toBeNull();
    expect(mapped.registrationDate).toBe('1986-10-24');
    expect(mapped.careOf).toBeNull();
    expect(mapped.street).toBe('Testgatan 1');
    expect(mapped.postalCode).toBe('85181');
    expect(mapped.postalCity).toBe('SUNDSVALL');
    // Bekräftat: API:et returnerar ingen kommun-uppgift.
    expect(mapped.municipality).toBeNull();
    expect(mapped.businessDescription).toBe('Testverksamhet');
    expect(mapped.raw).toBe(REAL_BRF_RESPONSE);
  });

  it('härleder status "Avregistrerad"/avregistreringsorsak när organisationen är avregistrerad', () => {
    const raw = {
      ...REAL_BRF_RESPONSE,
      avregistreradOrganisation: { avregistreringsdatum: '2016-08-24' },
      avregistreringsorsak: { klartext: 'Overksamhet' },
      verksamOrganisation: { kod: 'NEJ' },
    };
    const mapped = mapBolagsverketOrganisation('7164099017', raw);
    expect(mapped.status).toBe('Overksamhet');
  });

  it('ger status=null vid verksamOrganisation.kod=NEJ utan avregistrering - kod ska INTE gissa "Inaktiv"', () => {
    const raw = { ...REAL_BRF_RESPONSE, verksamOrganisation: { kod: 'NEJ' } };
    const mapped = mapBolagsverketOrganisation('7164099017', raw);
    expect(mapped.status).toBeNull();
  });

  it(
    'regression (produktionsverifiering, org.nr 7696211437 - Bostadsrättsföreningen Dalen nr 26): ' +
      'verksamOrganisation.kod=NEJ + avregistreradOrganisation=null ska INTE ge status="Inaktiv"',
    () => {
      // Exakt de fält som faktiskt observerades i produktion för en fullt
      // registrerad, fungerande BRF. Detta var buggen: koden gissade tidigare
      // "Inaktiv" här, trots att föreningen INTE är avregistrerad.
      const raw = {
        organisationsidentitet: {
          identitetsbeteckning: '7696211437',
          typ: { kod: 'ORGNR', klartext: 'Organisationsnummer' },
        },
        organisationsnamn: {
          organisationsnamnLista: [
            { namn: 'Bostadsrättsföreningen Dalen nr 26' },
          ],
        },
        organisationsform: { kod: 'BRF', klartext: 'Bostadsrättsförening' },
        verksamOrganisation: { kod: 'NEJ', dataproducent: 'SCB', fel: null },
        avregistreradOrganisation: null,
        avregistreringsorsak: null,
      };
      const mapped = mapBolagsverketOrganisation('7696211437', raw);
      expect(mapped.status).not.toBe('Inaktiv');
      expect(mapped.status).toBeNull();
      // verksamOrganisation ska fortfarande finnas oförändrat kvar i rådata.
      expect(
        (mapped.raw as { verksamOrganisation: unknown }).verksamOrganisation,
      ).toEqual({
        kod: 'NEJ',
        dataproducent: 'SCB',
        fel: null,
      });
    },
  );

  it('kraschar ALDRIG på ett tomt eller helt oväntat svar - allt blir null', () => {
    const mapped = mapBolagsverketOrganisation('7572009186', {});
    expect(mapped.name).toBeNull();
    expect(mapped.organisationForm).toBeNull();
    expect(mapped.status).toBeNull();
    expect(mapped.registrationDate).toBeNull();
    expect(mapped.careOf).toBeNull();
    expect(mapped.street).toBeNull();
    expect(mapped.postalCode).toBeNull();
    expect(mapped.postalCity).toBeNull();
    expect(mapped.municipality).toBeNull();
    expect(mapped.businessDescription).toBeNull();
    expect(mapped.rawOrganisationNumber).toBeNull();
  });

  it('kraschar inte på helt oväntade fält/typer (t.ex. null-nästling eller fel typ)', () => {
    const raw = { postadressOrganisation: null, organisationsnamn: 42 };
    expect(() => mapBolagsverketOrganisation('7572009186', raw)).not.toThrow();
  });
});
