import {
  assessSharedAddressRisk,
  NoopSharedAddressRiskLookup,
} from './shared-address-risk';

describe('assessSharedAddressRisk (BRF-122A STEG 5/7) — delad adress är en RISKSIGNAL, aldrig ensam bevisning', () => {
  it('ingen delning alls ⇒ NONE', () => {
    const r = assessSharedAddressRisk({
      candidateManagingAgentId: null,
      postalCityIsDifferentOfficialMunicipality: false,
      sharers: [],
    });
    expect(r).toEqual({ level: 'NONE', sharedByCount: 0, reason: null });
  });

  it('VIKTIG PRINCIP: 2 legitima föreningar delar en riktig fysisk adress, samma kommun, ingen gemensam förvaltare ⇒ NONE, INTE automatiskt MANAGER', () => {
    const r = assessSharedAddressRisk({
      candidateManagingAgentId: null,
      postalCityIsDifferentOfficialMunicipality: false,
      sharers: [{ brfId: 'brf-2', managingAgentId: null }],
    });
    expect(r.level).toBe('NONE');
    expect(r.sharedByCount).toBe(1);
  });

  it('3 ANDRA, orelaterade föreningar delar samma adress (ingen bekräftad gemensam förvaltare, ingen kommun-mismatch) ⇒ HIGH via ren antalsregel (BRF-122: Idrottsvägen 31 B, 3 Askersund-föreningar)', () => {
    const r = assessSharedAddressRisk({
      candidateManagingAgentId: null,
      postalCityIsDifferentOfficialMunicipality: false,
      sharers: [
        { brfId: 'brf-2', managingAgentId: null },
        { brfId: 'brf-3', managingAgentId: null },
        { brfId: 'brf-4', managingAgentId: null },
      ],
    });
    expect(r.level).toBe('HIGH');
    expect(r.sharedByCount).toBe(3);
    expect(r.reason).toMatch(/föreningar/i);
  });

  it('BRF-122 Gösta Berlings gata-mönstret: 1 annan förening delar SAMMA registrerade förvaltare ⇒ HIGH även om det bara är 2-vägs', () => {
    const r = assessSharedAddressRisk({
      candidateManagingAgentId: 'agent-hsb',
      postalCityIsDifferentOfficialMunicipality: false,
      sharers: [{ brfId: 'brf-2', managingAgentId: 'agent-hsb' }],
    });
    expect(r.level).toBe('HIGH');
    expect(r.reason).toMatch(/förvaltare/);
  });

  it('delad adress + ANNAN förvaltare (inte samma) + samma kommun, endast 1 delare ⇒ NONE (ingen bekräftad gemensam förvaltare)', () => {
    const r = assessSharedAddressRisk({
      candidateManagingAgentId: 'agent-a',
      postalCityIsDifferentOfficialMunicipality: false,
      sharers: [{ brfId: 'brf-2', managingAgentId: 'agent-b' }],
    });
    expect(r.level).toBe('NONE');
  });

  it('BRF-122 Askersund→Örebro-mönstret: 1 delare + postorten motsvarar en ANNAN, officiell kommun ⇒ HIGH', () => {
    const r = assessSharedAddressRisk({
      candidateManagingAgentId: null,
      postalCityIsDifferentOfficialMunicipality: true,
      sharers: [{ brfId: 'brf-2', managingAgentId: null }],
    });
    expect(r.level).toBe('HIGH');
    expect(r.reason).toMatch(/kommun/);
  });

  it('kommun-mismatch-signalen ENSAM, utan någon delning alls, ger ALDRIG HIGH (signalen är bara en förstärkning av en redan delad adress)', () => {
    const r = assessSharedAddressRisk({
      candidateManagingAgentId: null,
      postalCityIsDifferentOfficialMunicipality: true,
      sharers: [],
    });
    expect(r.level).toBe('NONE');
  });
});

describe('NoopSharedAddressRiskLookup — bakåtkompatibilitet för befintliga anropare/tester', () => {
  it('returnerar alltid NONE utan att göra något uppslag', async () => {
    const result = await new NoopSharedAddressRiskLookup().assess({
      streetName: 'Valfri gata',
      houseNumber: '1',
      houseNumberSuffix: null,
      postalCode: '12345',
      postalCity: 'Exempelstad',
    });
    expect(result).toEqual({ level: 'NONE', sharedByCount: 0, reason: null });
  });
});
