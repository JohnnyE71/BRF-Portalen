import { friendlySourceName } from './document-provenance-display';

describe('friendlySourceName (BRF-092 DEL 8)', () => {
  it('CANONICAL: översätter ett Source.type-värde', () => {
    expect(friendlySourceName('CANONICAL', 'WEBSITE')).toBe('Webbplats');
    expect(friendlySourceName('CANONICAL', 'EXTERNAL_API')).toBe(
      'Officiell myndighetskälla',
    );
    expect(friendlySourceName('CANONICAL', 'MANUAL_ENTRY')).toBe(
      'Manuellt importerad',
    );
  });

  it('LEGACY_FALLBACK: översätter ett DiscoveryMethod-värde', () => {
    expect(friendlySourceName('LEGACY_FALLBACK', 'SVENSKBRF')).toBe(
      'SvenskBRF',
    );
    expect(friendlySourceName('LEGACY_FALLBACK', 'BRF_WEBSITE')).toBe(
      'Föreningens webbplats',
    );
    expect(friendlySourceName('LEGACY_FALLBACK', 'SEARCH')).toBe('Sökresultat');
    expect(friendlySourceName('LEGACY_FALLBACK', 'MANUAL')).toBe(
      'Manuellt importerad',
    );
  });

  it('samma råvärde ("MANUAL"/"MANUAL_ENTRY") ger olika resultat beroende på vokabulär, inte en gissning', () => {
    expect(friendlySourceName('CANONICAL', 'MANUAL_ENTRY')).toBe(
      'Manuellt importerad',
    );
    expect(friendlySourceName('LEGACY_FALLBACK', 'MANUAL')).toBe(
      'Manuellt importerad',
    );
  });

  it('okänt/oobserverat råvärde faller tillbaka till råvärdet, inte null eller ett fabricerat namn', () => {
    expect(friendlySourceName('CANONICAL', 'SOME_FUTURE_TYPE')).toBe(
      'SOME_FUTURE_TYPE',
    );
  });

  it('UNKNOWN-origin ger alltid null, oavsett rawSourceName', () => {
    expect(friendlySourceName('UNKNOWN', 'WEBSITE')).toBeNull();
  });

  it('null rawSourceName ger alltid null', () => {
    expect(friendlySourceName('CANONICAL', null)).toBeNull();
  });
});
