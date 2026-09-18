import { buildSearchContext } from './search-context';

describe('buildSearchContext (BRF-024D DEL 8)', () => {
  it('bygger kontexten från redan verifierad Brf-data, trimmar whitespace', () => {
    const context = buildSearchContext({
      id: 'brf-1',
      name: '  Brf Exempelgatan  ',
      organisationNumber: ' 769600-1234 ',
      municipality: 'Göteborg',
      correspondenceStreet: 'Exempelgatan 1',
      correspondencePostalCity: 'Partille',
    });
    expect(context).toEqual({
      brfId: 'brf-1',
      officialName: 'Brf Exempelgatan',
      organisationNumber: '769600-1234',
      municipality: 'Göteborg',
      correspondenceStreet: 'Exempelgatan 1',
      correspondencePostalCity: 'Partille',
    });
  });

  it('normaliserar tomma strängar till null istället för att skicka en tom sträng vidare till query-buildern', () => {
    const context = buildSearchContext({
      id: 'brf-2',
      name: 'Brf Utan Övrig Data',
      organisationNumber: '',
      municipality: '   ',
      correspondenceStreet: null,
      correspondencePostalCity: null,
    });
    expect(context.organisationNumber).toBeNull();
    expect(context.municipality).toBeNull();
  });

  it('gissar/hittar ALDRIG på ett namn - använder alltid exakt Brf.name', () => {
    const context = buildSearchContext({
      id: 'brf-3',
      name: 'Bostadsrättsföreningen Riktiga Namnet',
      organisationNumber: null,
      municipality: null,
      correspondenceStreet: null,
      correspondencePostalCity: null,
    });
    expect(context.officialName).toBe('Bostadsrättsföreningen Riktiga Namnet');
  });
});
