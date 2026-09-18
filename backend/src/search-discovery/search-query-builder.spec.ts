import {
  buildBrokerSiteQuerySet,
  buildDocumentTargetQueries,
  buildManagerPageQuerySet,
  buildSearchQueries,
  buildWebsiteOnlyQuery,
  normalizeManagerPageSearchName,
} from './search-query-builder';
import { SearchContext } from './search-context';
import { SEARCH_BUDGET } from './search-budget';
import { DocumentType } from '../../generated/prisma/client';

const BASE_CONTEXT: SearchContext = {
  brfId: 'brf-1',
  officialName: 'Brf Exempelgatan',
  organisationNumber: '769600-1234',
  municipality: 'Göteborg',
  correspondenceStreet: 'Exempelgatan 1',
  correspondencePostalCity: 'Partille',
};

describe('buildSearchQueries (BRF-024D DEL 9/10)', () => {
  it('bygger de dokumenterade frågemönstren för OFFICIAL_WEBSITE', () => {
    const queries = buildSearchQueries(BASE_CONTEXT, ['OFFICIAL_WEBSITE']);
    const texts = queries.map((q) => q.query);
    expect(texts).toContain('"Brf Exempelgatan"');
    expect(texts).toContain('"Brf Exempelgatan" Göteborg');
    expect(texts).toContain('"769600-1234"');
    expect(queries.every((q) => q.intent === 'OFFICIAL_WEBSITE')).toBe(true);
  });

  it('bygger de dokumenterade frågemönstren för ANNUAL_REPORT (BRF-024E3 DEL 3/4: dokumentorienterat, org.nr inom budget)', () => {
    const queries = buildSearchQueries(BASE_CONTEXT, ['ANNUAL_REPORT']);
    const texts = queries.map((q) => q.query);
    expect(texts).toContain('"Brf Exempelgatan" årsredovisning pdf');
    expect(texts).toContain('"769600-1234" årsredovisning pdf');
    expect(texts).toContain('"Brf Exempelgatan" "årsredovisning" filetype:pdf');
    expect(texts).toContain('"769600-1234" filetype:pdf');
  });

  it('BRF-024E3 DEL 4: org.nr-queryn ryms inom en 2-query-standardbudget (namn+pdf och org.nr+pdf, i den ordningen)', () => {
    const queries = buildSearchQueries(BASE_CONTEXT, ['ANNUAL_REPORT']).slice(
      0,
      2,
    );
    const texts = queries.map((q) => q.query);
    expect(texts).toEqual([
      '"Brf Exempelgatan" årsredovisning pdf',
      '"769600-1234" årsredovisning pdf',
    ]);
  });

  it('gissar ALDRIG en URL/domän - ingen query innehåller "http" eller "www"', () => {
    const queries = buildSearchQueries(BASE_CONTEXT, [
      'OFFICIAL_WEBSITE',
      'ANNUAL_REPORT',
    ]);
    for (const q of queries) {
      expect(q.query.toLowerCase()).not.toContain('http');
      expect(q.query.toLowerCase()).not.toContain('www.');
    }
  });

  it('är deterministisk - samma kontext ger EXAKT samma queries i samma ordning varje gång', () => {
    const first = buildSearchQueries(BASE_CONTEXT, [
      'OFFICIAL_WEBSITE',
      'ANNUAL_REPORT',
    ]);
    const second = buildSearchQueries(BASE_CONTEXT, [
      'OFFICIAL_WEBSITE',
      'ANNUAL_REPORT',
    ]);
    expect(second.map((q) => q.query)).toEqual(first.map((q) => q.query));
  });

  it('deduplicerar - saknas kommun blir "namn"-queryn inte skickad två gånger', () => {
    const context: SearchContext = { ...BASE_CONTEXT, municipality: null };
    const queries = buildSearchQueries(context, ['OFFICIAL_WEBSITE']);
    const nameOnly = queries.filter((q) => q.query === '"Brf Exempelgatan"');
    expect(nameOnly).toHaveLength(1);
  });

  it('kapar hårt vid SEARCH_BUDGET.MAX_QUERIES_PER_BRF, oavsett hur många intents efterfrågas', () => {
    const queries = buildSearchQueries(BASE_CONTEXT, [
      'OFFICIAL_WEBSITE',
      'ANNUAL_REPORT',
    ]);
    expect(queries.length).toBeLessThanOrEqual(
      SEARCH_BUDGET.MAX_QUERIES_PER_BRF,
    );
  });

  it('normaliserar whitespace i frågetexten', () => {
    const context: SearchContext = {
      ...BASE_CONTEXT,
      officialName: '  Brf   Med   Extra   Mellanslag  ',
    };
    const queries = buildSearchQueries(context, ['OFFICIAL_WEBSITE']);
    expect(queries[0].query).toBe('"Brf Med Extra Mellanslag"');
  });

  it('bygger inga queries alls om varken namn eller org.nr finns', () => {
    const context: SearchContext = {
      brfId: 'brf-empty',
      officialName: '',
      organisationNumber: null,
      municipality: null,
      correspondenceStreet: null,
      correspondencePostalCity: null,
    };
    const queries = buildSearchQueries(context, [
      'OFFICIAL_WEBSITE',
      'ANNUAL_REPORT',
    ]);
    expect(queries).toHaveLength(0);
  });
});

describe('buildWebsiteOnlyQuery (BRF-024E1 DEL 3)', () => {
  it('bygger EXAKT en query, namn+kommun', () => {
    const query = buildWebsiteOnlyQuery(BASE_CONTEXT);
    expect(query?.query).toBe('"Brf Exempelgatan" Göteborg');
    expect(query?.intent).toBe('OFFICIAL_WEBSITE');
  });

  it('faller tillbaka till enbart namn om kommun saknas', () => {
    const context: SearchContext = { ...BASE_CONTEXT, municipality: null };
    const query = buildWebsiteOnlyQuery(context);
    expect(query?.query).toBe('"Brf Exempelgatan"');
  });

  it('returnerar null om namn saknas', () => {
    const context: SearchContext = { ...BASE_CONTEXT, officialName: '' };
    expect(buildWebsiteOnlyQuery(context)).toBeNull();
  });

  it('gissar aldrig en URL/domän', () => {
    const query = buildWebsiteOnlyQuery(BASE_CONTEXT);
    expect(query?.query.toLowerCase()).not.toContain('http');
    expect(query?.query.toLowerCase()).not.toContain('www.');
  });
});

describe('buildDocumentTargetQueries (BRF-026A DEL 9)', () => {
  it('bygger EXAKT sprintuppdragets egna exempel för årsredovisning: namn+år+pdf, sedan org.nr+år+pdf', () => {
    const queries = buildDocumentTargetQueries(
      BASE_CONTEXT,
      DocumentType.ANNUAL_REPORT,
      2025,
    );
    expect(queries).toEqual([
      {
        query: '"Brf Exempelgatan" årsredovisning 2025 pdf',
        intent: 'ANNUAL_REPORT',
        maxResults: SEARCH_BUDGET.MAX_RESULTS_PER_QUERY,
      },
      {
        query: '"769600-1234" årsredovisning 2025 pdf',
        intent: 'ANNUAL_REPORT',
        maxResults: SEARCH_BUDGET.MAX_RESULTS_PER_QUERY,
      },
    ]);
  });

  it('bygger sprintuppdragets exempel för förvaltningsberättelse med rätt intent', () => {
    const queries = buildDocumentTargetQueries(
      BASE_CONTEXT,
      DocumentType.MANAGEMENT_REPORT,
      2025,
    );
    expect(queries).toEqual([
      {
        query: '"Brf Exempelgatan" förvaltningsberättelse 2025 pdf',
        intent: 'MANAGEMENT_REPORT',
        maxResults: SEARCH_BUDGET.MAX_RESULTS_PER_QUERY,
      },
      {
        query: '"769600-1234" förvaltningsberättelse 2025 pdf',
        intent: 'MANAGEMENT_REPORT',
        maxResults: SEARCH_BUDGET.MAX_RESULTS_PER_QUERY,
      },
    ]);
  });

  it('bygger ALDRIG fler än 2 queries för ett enskilt mål - hård queryexplosionsspärr', () => {
    const queries = buildDocumentTargetQueries(
      BASE_CONTEXT,
      DocumentType.ANNUAL_REPORT,
      2025,
    );
    expect(queries.length).toBeLessThanOrEqual(2);
  });

  it('samma år i queryn skiljer olika år korrekt åt - 2025 och 2024 ger olika söksträngar', () => {
    const q2025 = buildDocumentTargetQueries(
      BASE_CONTEXT,
      DocumentType.ANNUAL_REPORT,
      2025,
    );
    const q2024 = buildDocumentTargetQueries(
      BASE_CONTEXT,
      DocumentType.ANNUAL_REPORT,
      2024,
    );
    expect(q2025[0].query).toContain('2025');
    expect(q2024[0].query).toContain('2024');
    expect(q2025[0].query).not.toEqual(q2024[0].query);
  });

  it('returnerar tom lista om varken namn eller org.nr finns', () => {
    const context: SearchContext = {
      ...BASE_CONTEXT,
      officialName: '',
      organisationNumber: null,
    };
    expect(
      buildDocumentTargetQueries(context, DocumentType.ANNUAL_REPORT, 2025),
    ).toEqual([]);
  });

  it('gissar aldrig en URL/domän', () => {
    const queries = buildDocumentTargetQueries(
      BASE_CONTEXT,
      DocumentType.ANNUAL_REPORT,
      2025,
    );
    for (const q of queries) {
      expect(q.query.toLowerCase()).not.toContain('http');
    }
  });
});

describe('normalizeManagerPageSearchName (BRF-026D)', () => {
  it('stryker "HSB "-prefix och " i <kommun>"-suffix - "HSB Brf Anneberg i Partille" -> "Brf Anneberg"', () => {
    expect(
      normalizeManagerPageSearchName('HSB Brf Anneberg i Partille', 'Partille'),
    ).toBe('Brf Anneberg');
  });

  it('stryker "HSB Bostadsrättsförening ...", normaliserar till "Brf"', () => {
    expect(
      normalizeManagerPageSearchName(
        'HSB Bostadsrättsförening Brolyckan i Partille',
        'Partille',
      ),
    ).toBe('Brf Brolyckan');
  });

  it('stryker "Riksbyggen "/"Riksbyggens "-prefix', () => {
    expect(
      normalizeManagerPageSearchName(
        'Riksbyggen Bostadsrättsförening Kronhöjden',
        null,
      ),
    ).toBe('Brf Kronhöjden');
    expect(
      normalizeManagerPageSearchName(
        'Riksbyggens Brf Göteborgshus nr 37',
        null,
      ),
    ).toBe('Brf Göteborgshus nr 37');
  });

  it('lämnar ett redan kort namn utan prefix/suffix oförändrat', () => {
    expect(normalizeManagerPageSearchName('Brf Flintgodset', 'Göteborg')).toBe(
      'Brf Flintgodset',
    );
  });

  it('stryker inte kommunsuffixet om kommunen är okänd (null)', () => {
    expect(
      normalizeManagerPageSearchName('HSB Brf Ankaret i Göteborg', null),
    ).toBe('Brf Ankaret i Göteborg');
  });
});

describe('buildManagerPageQuerySet (BRF-026B/026D)', () => {
  it('bygger PRIMÄRA queries med det NORMALISERADE namnet + kommun - site:hsb.se, site:riksbyggen.se', () => {
    const queries = buildManagerPageQuerySet(BASE_CONTEXT);
    expect(queries[0].query).toBe('site:hsb.se "Brf Exempelgatan" Göteborg');
    expect(queries[0].intent).toBe('MANAGER_PAGE');
    expect(queries[1].query).toBe(
      'site:riksbyggen.se "Brf Exempelgatan" Göteborg',
    );
    expect(queries[1].intent).toBe('MANAGER_PAGE');
  });

  it('lägger org.nr-frågor SIST, som fallback efter båda primärfrågorna (DEL 8/9: early-stop gör att de sällan behövs)', () => {
    const queries = buildManagerPageQuerySet(BASE_CONTEXT);
    expect(queries).toHaveLength(4);
    expect(queries[2].query).toBe('site:hsb.se "769600-1234"');
    expect(queries[3].query).toBe('site:riksbyggen.se "769600-1234"');
  });

  it('utelämnar org.nr-frågorna helt om org.nr saknas - stannar vid 2 primärfrågor', () => {
    const context: SearchContext = {
      ...BASE_CONTEXT,
      organisationNumber: null,
    };
    const queries = buildManagerPageQuerySet(context);
    expect(queries).toHaveLength(2);
  });

  it('returnerar tom lista utan officiellt namn - gissar aldrig en URL/domän utöver de två kända', () => {
    const context: SearchContext = { ...BASE_CONTEXT, officialName: '' };
    expect(buildManagerPageQuerySet(context)).toEqual([]);
  });
});

describe('buildBrokerSiteQuerySet (BRF-026B)', () => {
  it('bygger exakt EN query - site:hemnet.se - namnbaserad', () => {
    const queries = buildBrokerSiteQuerySet(BASE_CONTEXT);
    expect(queries).toHaveLength(1);
    expect(queries[0].query).toBe('site:hemnet.se "Brf Exempelgatan"');
    expect(queries[0].intent).toBe('BROKER_SITE');
  });

  it('returnerar tom lista utan officiellt namn', () => {
    const context: SearchContext = { ...BASE_CONTEXT, officialName: '' };
    expect(buildBrokerSiteQuerySet(context)).toEqual([]);
  });
});
