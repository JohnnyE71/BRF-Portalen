import { isSafeTelecom } from '../document-discovery/broker-municipality-discovery-logic';
import {
  ListingIdentityInput,
  RegisterBrf,
  addressContradictsRegister,
  addressMatchesRegister,
  addressSupportsAtStreetLevel,
  houseNumberOnly,
  isStreetTypeAddress,
  matchListingAgainstRegister,
  selectPrimaryMatch,
  streetNameOnly,
} from './bjurfors-brf-matching';

const goteborgsvagen43: RegisterBrf = {
  id: 'brf-43',
  name: 'Bostadsrättsföreningen Göteborgsvägen 43',
  organisationNumber: '7696233084',
  correspondenceStreet: 'GÖTEBORGSVÄGEN 43',
  correspondencePostalCode: '433 60',
  correspondencePostalCity: 'SÄVEDALEN',
};

const goteborgsvagen45: RegisterBrf = {
  id: 'brf-45',
  name: 'Bostadsrättsföreningen Göteborgsvägen 45',
  organisationNumber: '7696221998',
  correspondenceStreet: 'GÖTEBORGSVÄGEN 45',
  correspondencePostalCode: '433 60',
  correspondencePostalCity: 'SÄVEDALEN',
};

const backsippan: RegisterBrf = {
  id: 'brf-backsippan',
  name: 'Bostadsrättsföreningen Backsippan',
  organisationNumber: '7696001234',
  correspondenceStreet: 'VALLHAMRA TORG 16',
  correspondencePostalCode: '433 30',
  correspondencePostalCity: 'PARTILLE',
};

/** En förening vars registrerade adress är en förvaltares box (BRF-055B). */
const boxAddressBrf: RegisterBrf = {
  id: 'brf-box',
  name: 'Bostadsrättsföreningen Solängen',
  organisationNumber: '7696107866',
  correspondenceStreet: 'BOX 24016',
  correspondencePostalCode: '400 22',
  correspondencePostalCity: 'GÖTEBORG',
};

const register = [
  goteborgsvagen43,
  goteborgsvagen45,
  backsippan,
  boxAddressBrf,
];

function listing(
  overrides: Partial<ListingIdentityInput> = {},
): ListingIdentityInput {
  return {
    addressSlug: null,
    streetAddress: null,
    statedBrfName: null,
    statedOrganisationNumber: null,
    municipalityScope: 'IN_MUNICIPALITY',
    ...overrides,
  };
}

describe('isStreetTypeAddress', () => {
  it('en box- eller c/o-adress är ingen gatuadress', () => {
    expect(isStreetTypeAddress('GÖTEBORGSVÄGEN 43')).toBe(true);
    expect(isStreetTypeAddress('BOX 24016')).toBe(false);
    expect(isStreetTypeAddress('c/o Bredablick Förvaltning')).toBe(false);
    expect(isStreetTypeAddress(null)).toBe(false);
  });
});

describe('addressMatchesRegister', () => {
  it('matchar annonsens adress mot registrets, oavsett skiftläge och tecken', () => {
    expect(
      addressMatchesRegister(
        listing({ addressSlug: 'vallhamra-torg-16' }),
        backsippan,
      ),
    ).toBe(true);
  });

  it('accepterar en lägenhetssuffixad slug för samma adress', () => {
    expect(
      addressMatchesRegister(
        listing({ addressSlug: 'vallhamra-torg-162' }),
        backsippan,
      ),
    ).toBe(false);
    expect(
      addressMatchesRegister(
        listing({ addressSlug: 'vallhamra-torg-16-2' }),
        backsippan,
      ),
    ).toBe(true);
  });

  it('en boxadress kan aldrig ge adressstöd', () => {
    expect(
      addressMatchesRegister(
        listing({ addressSlug: 'box-24016' }),
        boxAddressBrf,
      ),
    ).toBe(false);
  });
});

describe('matchListingAgainstRegister', () => {
  it('organisationsnummer ger HIGH', () => {
    const matches = matchListingAgainstRegister(
      listing({
        statedOrganisationNumber: '769623-3084',
        addressSlug: 'goteborgsvagen-43',
        streetAddress: 'Göteborgsvägen 43',
      }),
      register,
    );
    const primary = selectPrimaryMatch(matches);
    expect(primary?.brf.id).toBe('brf-43');
    expect(primary?.level).toBe('HIGH');
    expect(primary?.method).toBe('ORGANISATION_NUMBER');
  });

  it('namn MED adresstöd ger HIGH', () => {
    const matches = matchListingAgainstRegister(
      listing({
        statedBrfName: 'Brf Backsippan',
        addressSlug: 'vallhamra-torg-16',
        streetAddress: 'Vallhamra Torg 16',
      }),
      register,
    );
    const primary = selectPrimaryMatch(matches);
    expect(primary?.brf.id).toBe('brf-backsippan');
    expect(primary?.level).toBe('HIGH');
    expect(primary?.method).toBe('STATED_NAME_WITH_ADDRESS_SUPPORT');
  });

  it('DEL 11: enbart adress utan namn ger MEDIUM, aldrig HIGH', () => {
    const matches = matchListingAgainstRegister(
      listing({
        addressSlug: 'vallhamra-torg-16',
        streetAddress: 'Vallhamra Torg 16',
      }),
      register,
    );
    const primary = selectPrimaryMatch(matches);
    expect(primary?.level).toBe('MEDIUM');
    expect(primary?.method).toBe('ADDRESS_VIA_EXTERNAL_INDEX');
  });

  it('DEL 11: enbart namn mot en boxadresserad förening ger MEDIUM, inte CONFLICT', () => {
    const matches = matchListingAgainstRegister(
      listing({
        statedBrfName: 'Brf Solängen',
        addressSlug: 'nagon-annan-gata-3',
        streetAddress: 'Någon Annan Gata 3',
      }),
      register,
    );
    const primary = selectPrimaryMatch(matches);
    expect(primary?.brf.id).toBe('brf-box');
    // Boxadressen säger inget om var fastigheten ligger - ingen motsägelse.
    expect(primary?.level).toBe('MEDIUM');
  });

  it('DEL 8/10: en annons utanför kommunen matchas aldrig', () => {
    const matches = matchListingAgainstRegister(
      listing({
        statedOrganisationNumber: '769623-3084',
        municipalityScope: 'OUTSIDE_MUNICIPALITY',
      }),
      register,
    );
    expect(matches).toEqual([]);
  });

  it('DEL 12: siffran i namnet skiljer 43 från 45', () => {
    const matches = matchListingAgainstRegister(
      listing({
        statedBrfName: 'Göteborgsvägen 45',
        addressSlug: 'goteborgsvagen-45',
        streetAddress: 'Göteborgsvägen 45',
      }),
      register,
    );
    const primary = selectPrimaryMatch(matches);
    expect(primary?.brf.id).toBe('brf-45');
    expect(matches.some((m) => m.brf.id === 'brf-43')).toBe(false);
  });
});

describe('addressSupportsAtStreetLevel', () => {
  const kerstins: RegisterBrf = {
    id: 'k',
    name: 'Bostadsrättsföreningen Kerstins Gård',
    organisationNumber: '7696005555',
    correspondenceStreet: 'HELGAS VÄG 15',
    correspondencePostalCode: '433 75',
    correspondencePostalCity: 'ÖJERSJÖ',
  };

  it('samma gata ger adresstöd även vid annat portnummer', () => {
    expect(
      addressSupportsAtStreetLevel(
        listing({
          addressSlug: 'helgas-vag-17',
          streetAddress: 'Helgas väg 17',
        }),
        kerstins,
      ),
    ).toBe(true);
  });

  it('en annan gata ger aldrig adresstöd', () => {
    expect(
      addressSupportsAtStreetLevel(
        listing({ addressSlug: 'parkvagen-6', streetAddress: 'Parkvägen 6' }),
        kerstins,
      ),
    ).toBe(false);
  });

  it('SPÄRREN: husnumret i föreningens namn måste stämma', () => {
    expect(
      addressSupportsAtStreetLevel(
        listing({
          addressSlug: 'goteborgsvagen-45',
          streetAddress: 'Göteborgsvägen 45',
        }),
        goteborgsvagen43,
      ),
    ).toBe(false);
    expect(
      addressSupportsAtStreetLevel(
        listing({
          addressSlug: 'goteborgsvagen-43',
          streetAddress: 'Göteborgsvägen 43',
        }),
        goteborgsvagen43,
      ),
    ).toBe(true);
  });

  it('en annons på grannföreningens nummer tillskrivs aldrig fel förening', () => {
    const matches = matchListingAgainstRegister(
      listing({
        statedBrfName: 'Göteborgsvägen 43',
        addressSlug: 'goteborgsvagen-45',
        streetAddress: 'Göteborgsvägen 45',
      }),
      register,
    );
    const primary = selectPrimaryMatch(matches);
    expect(primary?.brf.id).toBe('brf-43');
    expect(primary?.level).toBe('MEDIUM');
  });

  it('houseNumberOnly läser portnummer med bokstavssuffix', () => {
    expect(houseNumberOnly('Tåbäcksvägen 7B')).toBe('7b');
    expect(houseNumberOnly('Helgas väg 15')).toBe('15');
    expect(houseNumberOnly('Furumossen')).toBeNull();
  });
});

describe('addressContradictsRegister — verkliga Partillefall', () => {
  const kerstinsGard: RegisterBrf = {
    id: 'brf-kerstins',
    name: 'Bostadsrättsföreningen Kerstins Gård',
    organisationNumber: '7696005555',
    correspondenceStreet: 'HELGAS VÄG 15',
    correspondencePostalCode: '433 75',
    correspondencePostalCity: 'ÖJERSJÖ',
  };
  const hsbFurumossen: RegisterBrf = {
    id: 'brf-furumossen',
    name: 'HSB Bostadsrättsförening Furumossen i Partille',
    organisationNumber: '7696006666',
    // HSB:s EGET kontor - ser ut som en gatuadress men är förvaltarens.
    correspondenceStreet: 'Ragnar Thorgrensgata 8',
    correspondencePostalCode: '411 27',
    correspondencePostalCity: 'GÖTEBORG',
  };

  it('samma gata men annat portnummer är INGEN motsägelse', () => {
    expect(
      addressContradictsRegister(
        listing({
          addressSlug: 'helgas-vag-17',
          streetAddress: 'Helgas väg 17',
        }),
        kerstinsGard,
      ),
    ).toBe(false);
  });

  it('en förvaltares gatuadress kan aldrig motbevisa en annons', () => {
    expect(
      addressContradictsRegister(
        listing({
          addressSlug: 'furumossen-46',
          streetAddress: 'Furumossen 46',
        }),
        hsbFurumossen,
      ),
    ).toBe(false);
  });

  it('annan gata OCH föreningens eget namn bekräftar gatan -> motsägelse', () => {
    expect(
      addressContradictsRegister(
        listing({ addressSlug: 'parkvagen-6', streetAddress: 'Parkvägen 6' }),
        goteborgsvagen43,
      ),
    ).toBe(true);
  });

  it('streetNameOnly tar bort portnummer men behåller gatan', () => {
    expect(streetNameOnly('HELGAS VÄG 15')).toBe('helgas-vag');
    expect(streetNameOnly('Tåbäcksvägen 7B')).toBe('tabacksvagen');
    expect(streetNameOnly('GÖTEBORGSVÄGEN 43')).toBe('goteborgsvagen');
  });
});

/**
 * DEL 13 — REGRESSION PARKVÄGEN.
 *
 * Det verkliga fallet, bekräftat live mot bjurfors.se: annonsen på Parkvägen 6
 * i Sävedalen anger i sitt Förening-block "Namn: Göteborgsvägen 43" - ett namn
 * som matchar en verklig Partilleförening EXAKT. Föreningens egen registrerade
 * gatuadress är Göteborgsvägen 43, alltså en annan gata än annonsens.
 *
 * Ingen telekom- eller dokumentuppgift från den annonsen får tillskrivas den
 * föreningen.
 */
describe('DEL 13 — Parkvägen-regressionen', () => {
  const parkvagen = listing({
    addressSlug: 'parkvagen-6',
    streetAddress: 'Parkvägen 6',
    statedBrfName: 'Göteborgsvägen 43',
    statedOrganisationNumber: null,
    municipalityScope: 'IN_MUNICIPALITY',
  });

  it('ger CONFLICT trots exakt namnmatchning', () => {
    const matches = matchListingAgainstRegister(parkvagen, register);
    const primary = selectPrimaryMatch(matches);
    expect(primary?.brf.id).toBe('brf-43');
    expect(primary?.level).toBe('CONFLICT');
    expect(primary?.reasons.join(' ')).toContain('annan gata');
  });

  it('CONFLICT rankas högre än en svagare positiv matchning mot annan förening', () => {
    const matches = matchListingAgainstRegister(parkvagen, register);
    const primary = selectPrimaryMatch(matches);
    expect(primary?.level).toBe('CONFLICT');
  });

  it('DEL 22: en CONFLICT kan aldrig bli SAFE_TELECOM, hur bra källan än är', () => {
    const matches = matchListingAgainstRegister(parkvagen, register);
    const primary = selectPrimaryMatch(matches);
    expect(
      isSafeTelecom({
        matchLevel: primary?.level ?? 'NO_MATCH',
        sourceConsistency: 'SOURCE_CONSISTENT',
        usableFieldCount: 5,
        municipalityScope: 'IN_MUNICIPALITY',
      }),
    ).toBe(false);
  });
});

describe('DEL 22 — SAFE_TELECOM-grinden', () => {
  const base = {
    matchLevel: 'HIGH' as const,
    sourceConsistency: 'SOURCE_CONSISTENT' as const,
    usableFieldCount: 2,
    municipalityScope: 'IN_MUNICIPALITY' as const,
  };

  it('HIGH + konsistent + minst ett fält är säkert', () => {
    expect(isSafeTelecom(base)).toBe(true);
  });

  it('SOURCE_PARTIAL är ofullständig - inte opålitlig - och tillåts', () => {
    expect(
      isSafeTelecom({ ...base, sourceConsistency: 'SOURCE_PARTIAL' }),
    ).toBe(true);
  });

  it('SOURCE_CONTRADICTORY och SOURCE_AMBIGUOUS blockeras', () => {
    expect(
      isSafeTelecom({ ...base, sourceConsistency: 'SOURCE_CONTRADICTORY' }),
    ).toBe(false);
    expect(
      isSafeTelecom({ ...base, sourceConsistency: 'SOURCE_AMBIGUOUS' }),
    ).toBe(false);
  });

  it('MEDIUM identitet räcker aldrig', () => {
    expect(isSafeTelecom({ ...base, matchLevel: 'MEDIUM' })).toBe(false);
  });

  it('utan ett enda användbart fält är ingenting säkert', () => {
    expect(isSafeTelecom({ ...base, usableFieldCount: 0 })).toBe(false);
  });
});
