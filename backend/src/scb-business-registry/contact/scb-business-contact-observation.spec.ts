import {
  classifyEmailValidity,
  classifyPhoneValidity,
  mapScbContactRow,
} from './scb-business-contact-observation';

const FETCHED_AT = new Date('2026-08-23T10:00:00Z');

function row(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    OrgNr: '7164116597',
    PeOrgNr: '167164116597',
    Företagsnamn: 'Brf Väderkvarnen',
    'Säteskommun, kod': '1882',
    Säteskommun: 'Askersund',
    ...overrides,
  };
}

describe('classifyEmailValidity', () => {
  it('BRF-023D DEL5: giltig e-postadress', () => {
    expect(classifyEmailValidity('styrelsen@brf.se')).toBe('VALID');
  });

  it('BRF-023D DEL5: ogiltig e-postadress (saknar @)', () => {
    expect(classifyEmailValidity('styrelsen-brf.se')).toBe('INVALID');
  });

  it('BRF-023D DEL5: ogiltig e-postadress (saknar toppdomän)', () => {
    expect(classifyEmailValidity('styrelsen@brf')).toBe('INVALID');
  });
});

describe('classifyPhoneValidity', () => {
  it('BRF-023D DEL5: giltigt riktnummer utan mellanslag', () => {
    expect(classifyPhoneValidity('019213260')).toBe('VALID');
  });

  it('BRF-023D DEL5: giltigt nummer med mellanslag/bindestreck', () => {
    expect(classifyPhoneValidity('0583-123 45')).toBe('VALID');
  });

  it('BRF-023D DEL5: giltigt nummer med +46-landskod', () => {
    expect(classifyPhoneValidity('+46701234567')).toBe('VALID');
  });

  it('BRF-023D DEL5: ogiltigt värde utan siffror', () => {
    expect(classifyPhoneValidity('okänt')).toBe('INVALID');
  });

  it('BRF-023D DEL5: tomt värde är ogiltigt', () => {
    expect(classifyPhoneValidity('   ')).toBe('INVALID');
  });

  it('BRF-023D DEL5: flera nummer i samma fält är tvetydigt, inte ogiltigt', () => {
    expect(classifyPhoneValidity('0583-123 45, 070-123 45 67')).toBe(
      'AMBIGUOUS',
    );
  });

  it('BRF-023D DEL5: ovanligt kort nummer är tvetydigt, aldrig "reparerat"', () => {
    expect(classifyPhoneValidity('012')).toBe('AMBIGUOUS');
  });

  it('BRF-023D DEL5: nummer som varken börjar med 0 eller + är tvetydigt', () => {
    expect(classifyPhoneValidity('19213260')).toBe('AMBIGUOUS');
  });
});

describe('mapScbContactRow', () => {
  it('BRF-023D DEL2/6: extraherar Telefon och E-post från rå SCB-rad', () => {
    const observation = mapScbContactRow(
      row({ Telefon: '019213260', 'E-post': 'anne-christine@sydbok.se' }),
      { municipalityName: null, fetchedAt: FETCHED_AT },
    );
    expect(observation.phoneOriginal).toBe('019213260');
    expect(observation.phoneNormalized).toBe('019213260');
    expect(observation.phoneValidity).toBe('VALID');
    expect(observation.emailOriginal).toBe('anne-christine@sydbok.se');
    expect(observation.emailNormalized).toBe('anne-christine@sydbok.se');
    expect(observation.emailValidity).toBe('VALID');
    expect(observation.source).toBe('SCB_FORETAGSREGISTER');
    expect(observation.fetchedAt).toBe(FETCHED_AT);
  });

  it('BRF-023D DEL4: bevarar originalvärdet oförändrat vid normalisering (skiftläge/mellanslag)', () => {
    const observation = mapScbContactRow(
      row({ Telefon: '0583 - 123 45', 'E-post': 'Styrelsen@Brf.SE' }),
      { municipalityName: null, fetchedAt: FETCHED_AT },
    );
    expect(observation.phoneOriginal).toBe('0583 - 123 45');
    expect(observation.phoneNormalized).toBe('058312345');
    expect(observation.emailOriginal).toBe('Styrelsen@Brf.SE');
    expect(observation.emailNormalized).toBe('styrelsen@brf.se');
  });

  it('BRF-023D DEL9: saknad telefon och e-post ger null, inte tomma strängar', () => {
    const observation = mapScbContactRow(row({}), {
      municipalityName: null,
      fetchedAt: FETCHED_AT,
    });
    expect(observation.phoneOriginal).toBeNull();
    expect(observation.phoneNormalized).toBeNull();
    expect(observation.phoneValidity).toBeNull();
    expect(observation.emailOriginal).toBeNull();
    expect(observation.emailNormalized).toBeNull();
    expect(observation.emailValidity).toBeNull();
  });

  it('BRF-023D DEL5: ogiltig e-post klassificeras men kastas inte bort', () => {
    const observation = mapScbContactRow(row({ 'E-post': 'inte-en-adress' }), {
      municipalityName: null,
      fetchedAt: FETCHED_AT,
    });
    expect(observation.emailOriginal).toBe('inte-en-adress');
    expect(observation.emailValidity).toBe('INVALID');
  });

  it('BRF-023D DEL2: organisationNumber är null om OrgNr/PeOrgNr inte validerar - aldrig gissat', () => {
    const observation = mapScbContactRow(
      row({ OrgNr: 'ogiltigt', PeOrgNr: null }),
      { municipalityName: null, fetchedAt: FETCHED_AT },
    );
    expect(observation.organisationNumber).toBeNull();
  });

  it('BRF-023D DEL6: municipalityName faller tillbaka till kontextens värde om raden saknar eget fält', () => {
    const observation = mapScbContactRow(row({ Säteskommun: undefined }), {
      municipalityName: 'Askersund',
      fetchedAt: FETCHED_AT,
    });
    expect(observation.municipalityName).toBe('Askersund');
  });
});
