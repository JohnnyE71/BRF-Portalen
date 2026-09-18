import { scanPagesForTvBroadbandKeywords } from './tv-broadband-keyword-scan';

/**
 * BRF-024F DEL 14/24 (#13/#14): read-only nyckelordssökning - denna modul
 * har INGEN databas-/Prisma-import alls (verifierbart genom att bara läsa
 * filen, se tv-broadband-keyword-scan.ts) - den kan därför strukturellt
 * aldrig skapa Agreement/AgreementService/Supplier/PriceRecord.
 */
describe('scanPagesForTvBroadbandKeywords (BRF-024F DEL 14/24)', () => {
  it('hittar ett begrepp och returnerar sidnummer + kontext', () => {
    const matches = scanPagesForTvBroadbandKeywords([
      {
        pageNumber: 3,
        text: 'Föreningen har ett gruppavtal för bredband och TV via kommunikationsoperatören.',
      },
    ]);
    const keywords = matches.map((m) => m.keyword);
    expect(keywords).toEqual(
      expect.arrayContaining([
        'gruppavtal',
        'bredband',
        'tv',
        'kommunikationsoperatör',
      ]),
    );
    expect(matches.every((m) => m.pageNumber === 3)).toBe(true);
    expect(matches[0].context.length).toBeGreaterThan(0);
  });

  it('matchar hela ord, inte substrängar ("tv" matchar inte "aktivitet")', () => {
    const matches = scanPagesForTvBroadbandKeywords([
      {
        pageNumber: 1,
        text: 'Föreningens aktivitet under året har varit hög.',
      },
    ]);
    expect(matches).toHaveLength(0);
  });

  it('REGRESSION (upptäckt i BRF-024F livepilot): "tv" matchar INTE inuti "tvättstuga"/"tvättmaskiner" - JS RegExp \\b är ASCII-bar och missar å/ä/ö som ordtecken', () => {
    const matches = scanPagesForTvBroadbandKeywords([
      {
        pageNumber: 1,
        text: 'Föreningen har bytt två tvättmaskiner i tvättstugan under året.',
      },
    ]);
    expect(matches.filter((m) => m.keyword === 'tv')).toHaveLength(0);
  });

  it('"kabel-tv" matchar fortfarande korrekt trots den svensk-medvetna ordgränsen', () => {
    const matches = scanPagesForTvBroadbandKeywords([
      { pageNumber: 1, text: 'Kostnad för Kabel-TV och bredband ökade.' },
    ]);
    expect(matches.some((m) => m.keyword === 'kabel-tv')).toBe(true);
  });

  it('case-insensitive - "Bredband" och "BREDBAND" matchar samma som "bredband"', () => {
    const matches = scanPagesForTvBroadbandKeywords([
      { pageNumber: 1, text: 'Bredband och BREDBAND nämns här.' },
    ]);
    expect(matches.filter((m) => m.keyword === 'bredband')).toHaveLength(2);
  });

  it('ingen träff på en sida utan relevanta ord -> tom lista', () => {
    const matches = scanPagesForTvBroadbandKeywords([
      {
        pageNumber: 1,
        text: 'Styrelsen får härmed avge årsredovisning för räkenskapsåret.',
      },
    ]);
    expect(matches).toHaveLength(0);
  });

  it('DEL 24.13: modulen importerar ingen Prisma-klient - strukturellt read-only', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('node:fs') as typeof import('node:fs');
    const source = fs.readFileSync(
      require.resolve('./tv-broadband-keyword-scan.ts'),
      'utf-8',
    );
    expect(source).not.toMatch(/prisma/i);
    expect(source).not.toMatch(/PrismaService/);
  });

  it('DEL 24.14: funktionens returtyp innehåller ENDAST observationsfält - inga Agreement-liknande fält', () => {
    const matches = scanPagesForTvBroadbandKeywords([
      { pageNumber: 1, text: 'fiber' },
    ]);
    for (const m of matches) {
      expect(Object.keys(m).sort()).toEqual([
        'context',
        'keyword',
        'pageNumber',
      ]);
    }
  });
});
