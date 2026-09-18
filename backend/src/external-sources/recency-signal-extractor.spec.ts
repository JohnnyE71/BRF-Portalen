import {
  classifyRecencyLevel,
  findRecencySignal,
} from './recency-signal-extractor';

const FIXED_NOW = new Date('2026-08-26T12:00:00Z');

describe('findRecencySignal (BRF-046 DEL 2)', () => {
  it('hittar "Styrelse 2026" som en giltig aktualitetssignal', () => {
    const result = findRecencySignal(
      'Styrelse 2026\nOrdförande: Anna Andersson',
      FIXED_NOW,
    );
    expect(result).toMatchObject({ year: 2026, triggerWord: 'Styrelse' });
  });

  it('accepterar även föregående kalenderår (2025)', () => {
    const result = findRecencySignal(
      'Styrelsen 2025/2026 har bestått av...',
      FIXED_NOW,
    );
    expect(result?.year).toBe(2025);
  });

  it('hittar ett datum för senaste årsstämman', () => {
    const result = findRecencySignal(
      'Vid årsstämman 2026 valdes en ny styrelse.',
      FIXED_NOW,
    );
    expect(result).toMatchObject({ year: 2026 });
  });

  it('hittar en "Senast uppdaterad"-signal', () => {
    const result = findRecencySignal(
      'Senast uppdaterad: 2026-03-15',
      FIXED_NOW,
    );
    expect(result).toMatchObject({ year: 2026 });
  });

  it('avvisar ett gammalt årtal (2019) trots samlokalisering med "styrelse"', () => {
    const result = findRecencySignal(
      'Styrelse 2019\nOrdförande: Anna Andersson',
      FIXED_NOW,
    );
    expect(result).toBeNull();
  });

  it('avvisar ett årtal UTAN samlokaliserat signalord', () => {
    const result = findRecencySignal(
      'Föreningen bildades 2026 och har sedan dess vuxit. Långt senare, i ett helt annat stycke, nämns styrelsen.',
      FIXED_NOW,
    );
    // "2026" står inte inom 60 tecken från "styrelsen" har - inget fynd.
    expect(result).toBeNull();
  });

  it('returnerar null för text helt utan årtal', () => {
    expect(
      findRecencySignal('Styrelsen består av fem ledamöter.', FIXED_NOW),
    ).toBeNull();
  });

  it('gissar aldrig ett framtida orimligt årtal som aktuellt', () => {
    const result = findRecencySignal('Styrelse 2099', FIXED_NOW);
    expect(result).toBeNull();
  });

  it('returnerar den FÖRSTA giltiga träffen i dokumentordning', () => {
    const result = findRecencySignal(
      'Kontakta oss. Styrelsen 2025 bestod av X. Långt senare: årsstämma 2026.',
      FIXED_NOW,
    );
    expect(result?.year).toBe(2025);
  });

  // -------------------------------------------------------------------
  // BRF-048 DEL 5: "senast" åtstramat till att ENDAST godkänna ett
  // efterföljande uppdateringsord - en verklig, bekräftad falsk positiv
  // hittades i en 80-BRF-kontrollerad discoverykörning (se filkommentaren
  // vid RECENCY_TRIGGER_PATTERN).
  // -------------------------------------------------------------------

  it('avvisar det verkliga Göteborgshus 14-fyndet: "senast 7 dagar" (bokningsdeadline) är INTE en aktualitetssignal', () => {
    const result = findRecencySignal(
      'Boka snarast möjligt och senast 7 dagar innan. Fr.o.m. den 1 juli 2025 är hyran för övernattningsrummen 300 kr/dag.',
      FIXED_NOW,
    );
    expect(result).toBeNull();
  });

  it('hittar fortfarande "senast reviderad" som en giltig aktualitetssignal', () => {
    const result = findRecencySignal(
      'Stadgarna senast reviderad 2026.',
      FIXED_NOW,
    );
    expect(result).toMatchObject({ year: 2026 });
  });

  it('hittar fortfarande "senast ändrad" som en giltig aktualitetssignal', () => {
    const result = findRecencySignal(
      'Sidan senast ändrad 2025-11-02.',
      FIXED_NOW,
    );
    expect(result).toMatchObject({ year: 2025 });
  });
});

describe('classifyRecencyLevel (BRF-048 DEL 6)', () => {
  it('CURRENT_STRONG: innevarande år samlokaliserat med signalord', () => {
    expect(classifyRecencyLevel('Styrelse 2026', FIXED_NOW)).toBe(
      'CURRENT_STRONG',
    );
  });

  it('CURRENT_PLAUSIBLE: föregående år samlokaliserat med signalord', () => {
    expect(classifyRecencyLevel('Styrelsen 2025 bestod av...', FIXED_NOW)).toBe(
      'CURRENT_PLAUSIBLE',
    );
  });

  it('OUTDATED: ett äldre, samlokaliserat årtal (strikt före föregående kalenderår)', () => {
    expect(
      classifyRecencyLevel(
        'Styrelse 2019\nOrdförande: Anna Andersson',
        FIXED_NOW,
      ),
    ).toBe('OUTDATED');
  });

  it('UNKNOWN: inget årtal alls', () => {
    expect(
      classifyRecencyLevel('Styrelsen består av fem ledamöter.', FIXED_NOW),
    ).toBe('UNKNOWN');
  });

  it('UNKNOWN: ett årtal utan samlokaliserat signalord (aldrig OUTDATED utan verklig samlokalisering)', () => {
    expect(
      classifyRecencyLevel(
        'Föreningen bildades 2003 och har sedan dess vuxit. Långt senare, i ett helt annat stycke, nämns styrelsen.',
        FIXED_NOW,
      ),
    ).toBe('UNKNOWN');
  });

  it('UNKNOWN, inte OUTDATED: crawl-datum/sidans blotta existens räcker aldrig - kräver textbunden signal', () => {
    expect(classifyRecencyLevel('', FIXED_NOW)).toBe('UNKNOWN');
  });
});
