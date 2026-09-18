import { computePersonKey } from './board-member-identity';

describe('computePersonKey (BRF-142 STEG 2)', () => {
  it('normaliserar whitespace och skiftläge', () => {
    expect(computePersonKey('Anna   Andersson')).toBe('anna andersson');
    expect(computePersonKey('anna andersson')).toBe('anna andersson');
    expect(computePersonKey('  Anna Andersson  ')).toBe('anna andersson');
  });

  it('stripper diakritiska tecken för robusthet mot encoding-/OCR-skillnader', () => {
    expect(computePersonKey('Åsa Björk')).toBe('asa bjork');
    expect(computePersonKey('asa bjork')).toBe(computePersonKey('Åsa Björk'));
  });

  it('två olika personer med olika namn ger olika nycklar', () => {
    expect(computePersonKey('Anna Andersson')).not.toBe(
      computePersonKey('Anna Persson'),
    );
  });

  it('är deterministisk - samma indata ger alltid samma utdata', () => {
    const a = computePersonKey('Johnny Eskilsson');
    const b = computePersonKey('Johnny Eskilsson');
    expect(a).toBe(b);
  });
});
