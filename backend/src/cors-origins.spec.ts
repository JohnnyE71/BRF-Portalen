import { defaultDevOrigins, parseCorsOrigins } from './cors-origins';

/**
 * Regressionsskydd för ett verkligt fel (2026-09-05): portalen fastnade på
 * "Laddar…" när den öppnades via 127.0.0.1 i stället för localhost, eftersom
 * CORS-allowlistan bara innehöll det ena skrivsättet.
 */
describe('CORS-origins', () => {
  it('tillåter BÅDE localhost och 127.0.0.1 som default', () => {
    const origins = parseCorsOrigins(undefined);
    expect(origins).toContain('http://localhost:3100');
    expect(origins).toContain('http://127.0.0.1:3100');
  });

  it('defaulten följer den angivna porten', () => {
    expect(defaultDevOrigins(4000)).toEqual([
      'http://localhost:4000',
      'http://127.0.0.1:4000',
    ]);
  });

  it('en satt CORS_ORIGIN ersätter defaulten helt', () => {
    expect(parseCorsOrigins('https://portal.example')).toEqual([
      'https://portal.example',
    ]);
  });

  it('stöder flera kommaseparerade origins', () => {
    expect(parseCorsOrigins('https://a.example, https://b.example')).toEqual([
      'https://a.example',
      'https://b.example',
    ]);
  });

  it('tomma element och extra mellanslag ignoreras', () => {
    expect(parseCorsOrigins('https://a.example, ,  ')).toEqual([
      'https://a.example',
    ]);
  });

  it('en tom sträng faller tillbaka på defaulten i stället för att blockera allt', () => {
    // Utan detta hade en tom miljövariabel gett en TOM allowlist, vilket
    // blockerar varje webbläsaranrop - exakt det fel denna fil ska förhindra.
    expect(parseCorsOrigins('')).toEqual(defaultDevOrigins());
    expect(parseCorsOrigins('   ')).toEqual(defaultDevOrigins());
  });
});
