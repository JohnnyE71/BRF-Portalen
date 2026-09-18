import {
  normalizeEmailForComparison,
  normalizePhoneForComparison,
  normalizeSwedishPhoneForComparison,
} from './contact-normalize';

describe('contact-normalize', () => {
  it('normaliserar e-post till lowercase för jämförelse', () => {
    expect(normalizeEmailForComparison('Styrelsen@Brf.se')).toBe(
      'styrelsen@brf.se',
    );
  });

  it('normaliserar telefonnummer med olika formatering till samma jämförbara sträng', () => {
    expect(normalizePhoneForComparison('08-123 45 67')).toBe('081234567');
    expect(normalizePhoneForComparison('08 123 45 67')).toBe('081234567');
  });

  it('bevarar ett inledande plustecken vid landskod', () => {
    expect(normalizePhoneForComparison('+46 8 123 45 67')).toBe('+4681234567');
  });
});

describe('normalizeSwedishPhoneForComparison (BRF-142 STEG 13)', () => {
  it('070-123 45 67 / 0701234567 / +46 70 123 45 67 identifieras som samma nummer', () => {
    const a = normalizeSwedishPhoneForComparison('070-123 45 67');
    const b = normalizeSwedishPhoneForComparison('0701234567');
    const c = normalizeSwedishPhoneForComparison('+46 70 123 45 67');
    expect(a).toBe('0701234567');
    expect(a).toBe(b);
    expect(a).toBe(c);
  });

  it('hanterar 0046-landskodsformen likvärdigt', () => {
    expect(normalizeSwedishPhoneForComparison('0046701234567')).toBe(
      '0701234567',
    );
  });

  it('lämnar ett nummer utan svensk landskod oförändrat (ingen gissning)', () => {
    expect(normalizeSwedishPhoneForComparison('08-123 45 67')).toBe(
      '081234567',
    );
  });

  it('ändrar inte den befintliga normalizePhoneForComparison() - bevarar +46-formen där', () => {
    expect(normalizePhoneForComparison('+46 70 123 45 67')).toBe(
      '+46701234567',
    );
  });
});
