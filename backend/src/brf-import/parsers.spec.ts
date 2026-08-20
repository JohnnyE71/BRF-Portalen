import {
  normalizeOrgNumber,
  isValidOrgNumberFormat,
  luhnCheck,
  validateOrgNumber,
  parseWebsite,
  parseBuildYear,
  parseRenovationYear,
} from './parsers';

describe('normalizeOrgNumber', () => {
  it('normaliserar en ren 10-siffrig sträng till XXXXXX-XXXX', () => {
    expect(normalizeOrgNumber('7572009715')).toBe('757200-9715');
  });

  it('trimmar whitespace', () => {
    expect(normalizeOrgNumber('  757200-9715  ')).toBe('757200-9715');
  });

  it('returnerar null för fel antal siffror', () => {
    expect(normalizeOrgNumber('12345')).toBeNull();
  });

  it('returnerar null för tomt/null', () => {
    expect(normalizeOrgNumber(null)).toBeNull();
    expect(normalizeOrgNumber('')).toBeNull();
  });
});

describe('isValidOrgNumberFormat', () => {
  it('accepterar XXXXXX-XXXX', () => {
    expect(isValidOrgNumberFormat('757200-9715')).toBe(true);
  });

  it('avvisar andra format', () => {
    expect(isValidOrgNumberFormat('7572009715')).toBe(false);
    expect(isValidOrgNumberFormat('757200 9715')).toBe(false);
  });
});

describe('luhnCheck', () => {
  it('godkänner ett känt giltigt organisationsnummer från grundregistret', () => {
    expect(luhnCheck('7572009715')).toBe(true);
  });

  it('avvisar en felaktig kontrollsiffra', () => {
    expect(luhnCheck('7572009716')).toBe(false);
  });

  it('avvisar fel längd', () => {
    expect(luhnCheck('12345')).toBe(false);
  });
});

describe('validateOrgNumber', () => {
  it('sammanfattar normalisering, format och Luhn i ett svep', () => {
    expect(validateOrgNumber('7572009715')).toEqual({
      normalized: '757200-9715',
      validFormat: true,
      validLuhn: true,
    });
  });

  it('flaggar ogiltig Luhn men behåller normaliserat format', () => {
    expect(validateOrgNumber('7572009716')).toEqual({
      normalized: '757200-9716',
      validFormat: true,
      validLuhn: false,
    });
  });
});

describe('parseWebsite', () => {
  it('tolkar "-" som null', () => {
    expect(parseWebsite('-')).toBeNull();
  });

  it('tolkar tomt som null', () => {
    expect(parseWebsite('')).toBeNull();
    expect(parseWebsite(null)).toBeNull();
  });

  it('lägger till http:// för en bar domän', () => {
    expect(parseWebsite('www.brfgaleasen.se')).toBe(
      'http://www.brfgaleasen.se',
    );
  });

  it('rör inte en URL som redan har protokoll', () => {
    expect(parseWebsite('https://example.se')).toBe('https://example.se');
  });

  it('lämnar osäkra värden orörda istället för att förstöra dem', () => {
    expect(parseWebsite('se kontaktperson')).toBe('se kontaktperson');
  });
});

describe('parseBuildYear', () => {
  it('DIRECT för ett enkelt fyrsiffrigt år', () => {
    expect(parseBuildYear('1935')).toEqual({
      value: 1935,
      status: 'DIRECT',
      rawValue: '1935',
    });
  });

  it('NORMALIZED för "1965-69" (tar första året)', () => {
    expect(parseBuildYear('1965-69')).toEqual({
      value: 1965,
      status: 'NORMALIZED',
      rawValue: '1965-69',
    });
  });

  it('NORMALIZED för "1929/30"', () => {
    expect(parseBuildYear('1929/30')).toEqual({
      value: 1929,
      status: 'NORMALIZED',
      rawValue: '1929/30',
    });
  });

  it('REVIEW för "1923, 1986" men behåller tidigaste året som värde', () => {
    expect(parseBuildYear('1923, 1986')).toEqual({
      value: 1923,
      status: 'REVIEW',
      rawValue: '1923, 1986',
    });
  });

  it('EMPTY för tom cell', () => {
    expect(parseBuildYear(null)).toEqual({
      value: null,
      status: 'EMPTY',
      rawValue: null,
    });
  });
});

describe('parseRenovationYear', () => {
  it('DIRECT för ett enkelt år', () => {
    expect(parseRenovationYear('2011')).toEqual({
      value: 2011,
      status: 'DIRECT',
      rawValue: '2011',
    });
  });

  it('REVIEW med null-värde för "Löpande"', () => {
    expect(parseRenovationYear('Löpande')).toEqual({
      value: null,
      status: 'REVIEW',
      rawValue: 'Löpande',
    });
  });

  it('NORMALIZED och extraherar år från ett Date-objekt', () => {
    const result = parseRenovationYear(new Date(2002, 2, 1));
    expect(result.status).toBe('NORMALIZED');
    expect(result.value).toBe(2002);
  });

  it('REVIEW med null-värde för "2003/2015" (två fulla årtal)', () => {
    expect(parseRenovationYear('2003/2015')).toEqual({
      value: null,
      status: 'REVIEW',
      rawValue: '2003/2015',
    });
  });

  it('NORMALIZED för ett tydligt intervall som "1988-90"', () => {
    expect(parseRenovationYear('1988-90')).toEqual({
      value: 1988,
      status: 'NORMALIZED',
      rawValue: '1988-90',
    });
  });

  it('EMPTY för tom cell', () => {
    expect(parseRenovationYear(undefined)).toEqual({
      value: null,
      status: 'EMPTY',
      rawValue: null,
    });
  });
});
