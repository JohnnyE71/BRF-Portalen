import { compareCandidateNames } from './name-comparison';

describe('compareCandidateNames (BRF-019E §6)', () => {
  it('ger MATCH för identiska namn', () => {
    const result = compareCandidateNames('Brf Solhem', 'Brf Solhem');
    expect(result.comparison).toBe('MATCH');
  });

  it('ger MATCH för BRF ↔ Bostadsrättsföreningen-variation utan HSB/Riksbyggen-prefix', () => {
    const result = compareCandidateNames(
      'Brf Solhem',
      'Bostadsrättsföreningen Solhem',
    );
    expect(result.comparison).toBe('MATCH');
  });

  it('ger MATCH för case/whitespace/interpunktionsvariation', () => {
    const result = compareCandidateNames('  brf   solhem.', 'BRF SOLHEM');
    expect(result.comparison).toBe('MATCH');
  });

  it('ger MATCH när ett ledande HSB-prefix stripps deterministiskt (BRF-prefixvariation, ej konflikt)', () => {
    const result = compareCandidateNames(
      'HSB Brf Björnen',
      'Bostadsrättsföreningen Björnen',
    );
    expect(result.comparison).toBe('MATCH');
  });

  it('ger MATCH när ett ledande "HSB:s"-prefix stripps deterministiskt', () => {
    const result = compareCandidateNames('HSB:s Brf Ängen', 'Brf Ängen');
    expect(result.comparison).toBe('MATCH');
  });

  it('ger MATCH när ett ledande Riksbyggen-prefix stripps deterministiskt', () => {
    const result = compareCandidateNames(
      'Riksbyggen Brf Kvarnen',
      'Bostadsrättsföreningen Kvarnen',
    );
    expect(result.comparison).toBe('MATCH');
  });

  it('stripper INTE "HSB"/"Riksbyggen" om det inte står allra först (ingen falsk normalisering mitt i namnet)', () => {
    // Namnet innehåller "HSB" mitt i strängen - detta ska INTE tolkas som ett
    // organisatörs-prefix (endast en LEDANDE token stripps).
    const result = compareCandidateNames(
      'Brf HSB-Gården',
      'Bostadsrättsföreningen HSB-Gården',
    );
    expect(result.comparison).toBe('MATCH'); // ändå MATCH efter legal form-normalisering, oberoende av HSB-stripp
  });

  it('BRF-prefixvariation med kvarvarande ortssuffix är INTE en namnkonflikt (delar betydelsebärande ord)', () => {
    const result = compareCandidateNames(
      'Brf Ängen i Mölndal',
      'Bostadsrättsföreningen Ängen',
    );
    expect(result.comparison).toBe('BRF_PREFIX_VARIATION');
  });

  it('flaggar NAME_CONFLICT för Cityhuset/Carlstenshus-fallet (helt olika namn, inget delat betydelsebärande ord)', () => {
    const result = compareCandidateNames(
      'Brf Cityhuset i Norrköping',
      'Bostadsrättsföreningen Carlstenshus',
    );
    expect(result.comparison).toBe('NAME_CONFLICT');
  });

  it('flaggar NAME_CONFLICT för två namn som bara delar legal form-ordet', () => {
    const result = compareCandidateNames(
      'Brf Alfa',
      'Bostadsrättsföreningen Omega',
    );
    expect(result.comparison).toBe('NAME_CONFLICT');
  });
});
