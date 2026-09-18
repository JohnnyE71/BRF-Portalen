import {
  classifyPopulationDiscrepancy,
  ScbOrgLookupResult,
} from './population-discrepancy';

/**
 * BRF-023C2 DEL 11: rena, deterministiska tester - inget nätverk, inget
 * certifikat, ingen databas. Verifierar att klassificeringen är GENERELL
 * (fungerar för VILKET organisationsnummer som helst - inget test här
 * hårdkodar Timmerbyn 1:s eller Garvaren 6:s riktiga org.nr som en
 * specialcase i själva funktionen, bara som TESTDATA).
 */

function scbRow(
  overrides: Partial<ScbOrgLookupResult> = {},
): ScbOrgLookupResult {
  return {
    scbOrganisationNumber: '7000000000',
    name: 'Testförening',
    foretagsstatusKod: '1',
    foretagsstatus: 'Är verksam',
    registreringsstatusKod: '1',
    registreringsstatus: 'Registrerad',
    juridiskFormKod: '53',
    juridiskForm: 'Bostadsrättsföreningar',
    sateskommunKod: '1882',
    sateskommun: 'Askersund',
    sateslanKod: '18',
    sateslan: 'Örebro',
    postort: 'ASKERSUND',
    registreringsdatum: '2010-01-01',
    ...overrides,
  };
}

const BASE_INPUT = {
  requestedOrganisationNumber: '7000000000',
  expectedMunicipalityCode: '1882',
  expectedMunicipalityName: 'Askersund',
};

describe('classifyPopulationDiscrepancy - BRF-023C2 DEL 4', () => {
  it('NOT_FOUND_IN_SCB: organisationen hittades inte alls', () => {
    const result = classifyPopulationDiscrepancy({
      ...BASE_INPUT,
      scbResult: null,
    });
    expect(result.reasonCode).toBe('NOT_FOUND_IN_SCB');
  });

  it('ORG_NUMBER_MISMATCH: SCB:s svar avser ett annat org.nr än det efterfrågade', () => {
    const result = classifyPopulationDiscrepancy({
      ...BASE_INPUT,
      scbResult: scbRow({ scbOrganisationNumber: '7999999999' }),
    });
    expect(result.reasonCode).toBe('ORG_NUMBER_MISMATCH');
  });

  it('WRONG_LEGAL_FORM: annan juridisk form än 53', () => {
    const result = classifyPopulationDiscrepancy({
      ...BASE_INPUT,
      scbResult: scbRow({
        juridiskFormKod: '49',
        juridiskForm: 'Ekonomiska föreningar',
      }),
    });
    expect(result.reasonCode).toBe('WRONG_LEGAL_FORM');
  });

  it('DIFFERENT_MUNICIPALITY: annan säteskommun än förväntad (Timmerbyn 1-fallet, generellt - INGET hårdkodat org.nr i själva funktionen)', () => {
    const result = classifyPopulationDiscrepancy({
      requestedOrganisationNumber: '7696220735', // Timmerbyn 1:s riktiga org.nr - endast som TESTDATA
      expectedMunicipalityCode: '1882',
      expectedMunicipalityName: 'Askersund',
      scbResult: scbRow({
        scbOrganisationNumber: '7696220735',
        sateskommunKod: '2023',
        sateskommun: 'Malung',
      }),
    });
    expect(result.reasonCode).toBe('DIFFERENT_MUNICIPALITY');
    expect(result.detail).toContain('Malung');
    expect(result.detail).toContain('2023');
  });

  it('NOT_REGISTERED: registreringsstatus skiljer sig från godkänd (1)', () => {
    const result = classifyPopulationDiscrepancy({
      ...BASE_INPUT,
      scbResult: scbRow({
        registreringsstatusKod: '0',
        registreringsstatus: 'Avregistrerad',
      }),
    });
    expect(result.reasonCode).toBe('NOT_REGISTERED');
  });

  it('INACTIVE: företagsstatus skiljer sig från verksam (1) - Garvaren 6-fallet, generellt', () => {
    const result = classifyPopulationDiscrepancy({
      requestedOrganisationNumber: '7696080345', // Garvaren 6:s riktiga org.nr - endast som TESTDATA
      expectedMunicipalityCode: '1882',
      expectedMunicipalityName: 'Askersund',
      scbResult: scbRow({
        scbOrganisationNumber: '7696080345',
        foretagsstatusKod: '9',
        foretagsstatus: 'Är ej längre verksam',
      }),
    });
    expect(result.reasonCode).toBe('INACTIVE');
    expect(result.detail).toContain('ej längre verksam');
  });

  it('SOURCE_DATA_CONFLICT: samtliga filterkriterier uppfyllda men posten saknades ändå i kommun-populationen', () => {
    const result = classifyPopulationDiscrepancy({
      ...BASE_INPUT,
      scbResult: scbRow(),
    });
    expect(result.reasonCode).toBe('SOURCE_DATA_CONFLICT');
  });

  it('UNKNOWN: otillräcklig data för att fastställa en orsak (samtliga statusfält null)', () => {
    const result = classifyPopulationDiscrepancy({
      ...BASE_INPUT,
      scbResult: scbRow({
        foretagsstatusKod: null,
        registreringsstatusKod: null,
        juridiskFormKod: null,
        sateskommunKod: null,
      }),
    });
    expect(result.reasonCode).toBe('UNKNOWN');
  });

  it('prioriterar juridisk form FÖRE säteskommun när båda avviker (deterministisk ordning)', () => {
    const result = classifyPopulationDiscrepancy({
      ...BASE_INPUT,
      scbResult: scbRow({ juridiskFormKod: '49', sateskommunKod: '2023' }),
    });
    expect(result.reasonCode).toBe('WRONG_LEGAL_FORM');
  });

  it('är en ren funktion - samma indata ger alltid samma resultat, ingen dold state', () => {
    const input = {
      ...BASE_INPUT,
      scbResult: scbRow({ foretagsstatusKod: '9' }),
    };
    const a = classifyPopulationDiscrepancy(input);
    const b = classifyPopulationDiscrepancy(input);
    expect(a).toEqual(b);
  });
});
