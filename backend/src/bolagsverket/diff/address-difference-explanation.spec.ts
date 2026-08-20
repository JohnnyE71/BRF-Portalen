import {
  AddressDifferenceContext,
  explainAddressDifference,
} from './address-difference-explanation';

function ctx(
  overrides: Partial<AddressDifferenceContext> = {},
): AddressDifferenceContext {
  return {
    streetLocal: null,
    streetRemote: null,
    streetStatus: 'SAME',
    postalCodeStatus: 'SAME',
    postalCityStatus: 'SAME',
    remoteCareOf: null,
    otherBrfsSharingRemoteAddress: 0,
    ...overrides,
  };
}

describe('explainAddressDifference', () => {
  it('returnerar null om inget adressfält faktiskt skiljer sig', () => {
    expect(explainAddressDifference(ctx())).toBeNull();
  });

  it('återkommande extern adress + c/o ifyllt -> LIKELY_MANAGER_ADDRESS', () => {
    const result = explainAddressDifference(
      ctx({
        streetLocal: 'Första Långgatan 3',
        streetRemote: 'Gårdavägen 1',
        streetStatus: 'DIFFERENT',
        postalCodeStatus: 'DIFFERENT',
        remoteCareOf: 'c/o Riksbyggen',
        otherBrfsSharingRemoteAddress: 9,
      }),
    );
    expect(result).toBe('LIKELY_MANAGER_ADDRESS');
  });

  it('delning UTAN ifyllt c/o räcker INTE - dubbelt krav (försiktighetsprincip)', () => {
    const result = explainAddressDifference(
      ctx({
        streetLocal: 'Första Långgatan 3',
        streetRemote: 'Gårdavägen 1',
        streetStatus: 'DIFFERENT',
        remoteCareOf: null,
        otherBrfsSharingRemoteAddress: 9,
      }),
    );
    expect(result).not.toBe('LIKELY_MANAGER_ADDRESS');
  });

  it('ifyllt c/o UTAN delning räcker INTE för LIKELY_MANAGER_ADDRESS', () => {
    const result = explainAddressDifference(
      ctx({
        streetLocal: 'Första Långgatan 3',
        streetRemote: 'Gårdavägen 1',
        streetStatus: 'DIFFERENT',
        remoteCareOf: 'c/o Någon',
        otherBrfsSharingRemoteAddress: 0,
      }),
    );
    expect(result).not.toBe('LIKELY_MANAGER_ADDRESS');
  });

  it('unik, helt annan adress (ingen delning, ingen c/o, inget postnr-/postort-skillnad) -> OTHER_ADDRESS_DIFFERENCE', () => {
    const result = explainAddressDifference(
      ctx({
        streetLocal: 'Kungsgatan 5',
        streetRemote: 'Drottninggatan 12',
        streetStatus: 'DIFFERENT',
      }),
    );
    expect(result).toBe('OTHER_ADDRESS_DIFFERENCE');
  });

  it('samma gata, annat husnummer -> SAME_STREET_DIFFERENT_NUMBER', () => {
    const result = explainAddressDifference(
      ctx({
        streetLocal: 'Bohusgatan 16',
        streetRemote: 'Bohusgatan 14',
        streetStatus: 'DIFFERENT',
      }),
    );
    expect(result).toBe('SAME_STREET_DIFFERENT_NUMBER');
  });

  it('samma gata/nummer, annat suffix -> SAME_ADDRESS_DIFFERENT_SUFFIX', () => {
    const result = explainAddressDifference(
      ctx({
        streetLocal: 'Föreningsgatan 16 C',
        streetRemote: 'Föreningsgatan 16 A',
        streetStatus: 'DIFFERENT',
      }),
    );
    expect(result).toBe('SAME_ADDRESS_DIFFERENT_SUFFIX');
  });

  it('suffix-mönstret prioriteras även om adressen råkar delas + c/o är ifyllt (mest specifikt vinner)', () => {
    const result = explainAddressDifference(
      ctx({
        streetLocal: 'Föreningsgatan 16 C',
        streetRemote: 'Föreningsgatan 16 A',
        streetStatus: 'DIFFERENT',
        remoteCareOf: 'c/o Någon',
        otherBrfsSharingRemoteAddress: 5,
      }),
    );
    expect(result).toBe('SAME_ADDRESS_DIFFERENT_SUFFIX');
  });

  it('två boxadresser med samma "ord" (Box) men olika nummer räknas ALDRIG som samma gata', () => {
    const result = explainAddressDifference(
      ctx({
        streetLocal: 'Box 35',
        streetRemote: 'Box 31060',
        streetStatus: 'DIFFERENT',
      }),
    );
    expect(result).not.toBe('SAME_STREET_DIFFERENT_NUMBER');
  });

  it('endast postnummer/postort skiljer sig (ingen gataskillnad) -> DIFFERENT_POSTAL_ADDRESS', () => {
    const result = explainAddressDifference(
      ctx({
        postalCodeStatus: 'DIFFERENT',
        postalCityStatus: 'DIFFERENT',
      }),
    );
    expect(result).toBe('DIFFERENT_POSTAL_ADDRESS');
  });

  it('helt annan adress (gata+postnr+postort skiljer, ingen delning) -> DIFFERENT_POSTAL_ADDRESS (postal vinner efter förvaltarkontroll)', () => {
    const result = explainAddressDifference(
      ctx({
        streetLocal: 'Kungsgatan 5',
        streetRemote: 'Box 2048',
        streetStatus: 'DIFFERENT',
        postalCodeStatus: 'DIFFERENT',
        postalCityStatus: 'DIFFERENT',
      }),
    );
    expect(result).toBe('DIFFERENT_POSTAL_ADDRESS');
  });
});
