import { proposeStructuredFields } from './tv-broadband-field-proposal';

/**
 * BRF-025B DEL 41: tester för den konservativa fältförslagsmotorn -
 * "TEXTFYND ≠ AVTAL". Varje regel ska returnera undefined (okänt) om
 * texten inte uttryckligen stödjer fältet.
 */
describe('proposeStructuredFields (BRF-025B DEL 6-15/41)', () => {
  it('DEL 41.1: "Kabel-TV och bredband 125 430" -> kostnadsobservation, ALDRIG automatiskt gruppavtal', () => {
    const fields = proposeStructuredFields('Kabel-TV och bredband 125 430.');
    expect(fields.groupAgreement).toBeUndefined();
    expect(fields.includedInFee).toBeUndefined();
    expect(fields.costAmount).toBe(125430);
  });

  it('DEL 41.2: leverantör nämnd utan relevant kontext -> ingen supplier föreslås', () => {
    const fields = proposeStructuredFields(
      'Telia är föreningens leverantör av fastighetsel sedan flera år.',
    );
    expect(fields.supplierNameCandidate).toBeUndefined();
  });

  it('DEL 41.3: "gruppavtal med Telia för bredband" -> supplier + groupAgreement', () => {
    const fields = proposeStructuredFields(
      'Föreningen har gruppavtal med Telia för bredband.',
    );
    expect(fields.supplierNameCandidate).toBe('Telia');
    expect(fields.groupAgreement).toBe(true);
  });

  it('DEL 41.4: explicit 100/100 Mbit/s -> korrekt hastighet', () => {
    const fields = proposeStructuredFields('Bredband 100/100 Mbit/s ingår.');
    expect(fields.speedDownMbps).toBe(100);
    expect(fields.speedUpMbps).toBe(100);
  });

  it('DEL 41.5: 1 Gbit/s -> 1000 Mbps', () => {
    const fields = proposeStructuredFields('Föreningen har bredband 1 Gbit/s.');
    expect(fields.speedDownMbps).toBe(1000);
    expect(fields.speedUpMbps).toBe(1000);
  });

  it('"snabbt bredband" -> ingen hastighet föreslås', () => {
    const fields = proposeStructuredFields('Föreningen har snabbt bredband.');
    expect(fields.speedDownMbps).toBeUndefined();
  });

  it('DEL 41.6: "ingår i månadsavgiften" -> includedInFee=true', () => {
    const fields = proposeStructuredFields('Bredband ingår i månadsavgiften.');
    expect(fields.includedInFee).toBe(true);
  });

  it('en föreningsgemensam kostnadspost bevisar INTE includedInFee', () => {
    const fields = proposeStructuredFields(
      'Kabel-TV och bredband -305 864 -132 420.',
    );
    expect(fields.includedInFee).toBeUndefined();
  });

  it('DEL 41.7: en kostnadspost föreslår ALDRIG ett avtalspris - modulen har inget "price"-fält alls', () => {
    const fields = proposeStructuredFields(
      'Kabel-TV och bredband -305 864 -132 420.',
    );
    expect((fields as Record<string, unknown>).price).toBeUndefined();
  });

  it('DEL 11/33: två direkt intilliggande belopp (flerkolumns kostnadstabell) -> det FÖRSTA (mest tvetydiga) beloppet vägras, ALDRIG ihopklistrat till ett niosiffrigt tal', () => {
    const fields = proposeStructuredFields(
      'Kabel-TV och bredband -305 864 -132 420.',
    );
    // Genuint tvetydig text (PDF-extraktionen har redan kastat bort
    // kolumnstrukturen, se filkommentaren i tv-broadband-field-
    // proposal.ts) - regexen vägrar HELLRE en tvetydig position än att
    // gissa fel. Den exakta, kompletta texten finns ALLTID kvar i
    // observationens excerpt (DEL 22) för mänsklig läsning oavsett.
    expect(fields.costAmount).not.toBe(-305864132420);
    expect(String(fields.costAmount ?? '')).not.toMatch(/^-?305\s?864\s?-?132/);
  });

  it('ETT isolerat belopp (ingen angränsande siffra) -> costAmount sätts', () => {
    const fields = proposeStructuredFields(
      'Kabel-TV och bredband 125 430 kr under året.',
    );
    expect(fields.costAmount).toBe(125430);
  });

  it('DEL 41.9: nätägare ≠ kommunikationsoperatör', () => {
    const fields = proposeStructuredFields(
      'Nätägare är Stadsnät AB. Kommunikationsoperatör är iTUX.',
    );
    expect(fields.networkOwnerNameCandidate).toBe('Stadsnät AB');
    expect(fields.communicationsOperatorNameCandidate).toBe('iTUX');
  });

  it('DEL 41.10: TV-paket extraheras separat från leverantör/bredband', () => {
    const fields = proposeStructuredFields('TV-paket Lagom från Telia.');
    expect(fields.tvPackageName).toBe('Lagom');
    expect(fields.supplierNameCandidate).toBeUndefined(); // "från Telia" matchar inte avtals-/leverantörsfrasen (DEL 7)
  });
});

// -------------------------------------------------------------------
// BRF-050B DEL 4/10: det verkliga regressionsexemplet (Brf 2-rumsstandard,
// årsredovisning 2014, Not 3 Driftskostnader) - "Bredband 141 900 160 203"
// missade tidigare beloppet helt (se filkommentaren på
// COST_NUMBER_GREEDY_RE för rotorsaken).
// -------------------------------------------------------------------
describe('BRF-050B DEL 4/10: årskolumn - kostnadsbelopp för en tvåkolumns Not-rad', () => {
  it('A. det verkliga regressionsexemplet: "Bredband 141 900 160 203" (årshuvud 2014 2013 på samma sida) -> 141900 (innevarande år)', () => {
    // Exakt den vindufönstertext som verkligen extraherades ur dokumentet
    // (BRF-050B DEL 1) - samma närliggande kostnadsrader som i originalet.
    const fields = proposeStructuredFields(
      'Försäkringskostnader 67 459 64 858 Bredband 141 900 160 203 Övriga hyror 1 000 0',
    );
    expect(fields.costAmount).toBe(141900);
  });

  it('B. beloppen får ALDRIG konkateneras till ett niosiffrigt tal', () => {
    const fields = proposeStructuredFields('Bredband 141 900 160 203.');
    expect(fields.costAmount).not.toBe(141900160203);
  });

  it('C. fel årsbelopp (jämförelseåret, 160203) får inte väljas', () => {
    const fields = proposeStructuredFields('Bredband 141 900 160 203.');
    expect(fields.costAmount).not.toBe(160203);
    expect(fields.costAmount).toBe(141900);
  });

  it('D. en enkel, ensam kostnadsrad utan jämförelseår: "Bredband 141 900" -> 141900', () => {
    const fields = proposeStructuredFields('Bredband 141 900 kr under året.');
    expect(fields.costAmount).toBe(141900);
  });

  it('E. tusentalsavgränsning med blanksteg tolkas korrekt (inte som två separata tal)', () => {
    const fields = proposeStructuredFields('Internet 12 345 kr.');
    expect(fields.costAmount).toBe(12345);
  });

  it('F. genuint tvetydig/orimlig siffersekvens (ingen giltig svensk tusentalsgruppering) -> HELLRE inget amount än en gissning', () => {
    // En sammanhängande, ogrupperad sifferklump (t.ex. ett trasigt
    // OCR-/extraktionsresultat) - matchar INTE ens den girigt fångande
    // regexen (kräver mellanslagsseparerade tretalsgrupper för fortsättning),
    // och ska därför INTE ge något costAmount alls.
    const fields = proposeStructuredFields('Bredband 12345678901234 kr.');
    expect(fields.costAmount).toBeUndefined();
  });

  it('flera kostnadsrader i samma textenhet: beloppet anchoras till RÄTT etikett, inte den första siffran i fönstret (verkligt korpusfynd, BRF-050B DEL 2)', () => {
    const fields = proposeStructuredFields(
      'Kabel-TV 54 283 88 443 Bredband 168 433 125 148 Samfällighetsavgifter 161 651 47 000',
    );
    // Bredband-observationens belopp ska vara Bredbands EGET belopp
    // (168 433), ALDRIG Kabel-TV:s (54 283) som råkar stå tidigare i
    // samma fönster.
    expect(fields.costAmount).toBe(168433);
    expect(fields.costAmount).not.toBe(54283);
  });

  it('H. en enskild kostnadsrad blir aldrig implausibelt stor - rimlighetsspärren (10 miljoner kr) skyddar mot kvarvarande felkonkatenering', () => {
    const fields = proposeStructuredFields(
      'Kabel-TV och bredband -305 864 -132 420.',
    );
    expect(Math.abs(fields.costAmount ?? 0)).toBeLessThan(10_000_000);
  });

  it('kombinerad "Kabel-TV och bredband" -> serviceType lämnas OSATT (ingen fabricerad enskild tjänstetyp)', () => {
    const fields = proposeStructuredFields(
      'Kabel-TV och bredband ingår i avgiften.',
    );
    expect(fields.serviceType).toBeUndefined();
  });

  it('endast TV nämnt -> serviceType=TV', () => {
    const fields = proposeStructuredFields('TV-paket Lagom från Telia.');
    expect(fields.serviceType).toBe('TV');
  });

  it('endast bredband nämnt -> serviceType=BROADBAND', () => {
    const fields = proposeStructuredFields(
      'Bredband 100/100 Mbit/s ingår i avgiften.',
    );
    expect(fields.serviceType).toBe('BROADBAND');
  });

  it('DEL 15: explicit avtalsperiod-datum fångas som RÅ text, inget Date gissas', () => {
    const fields = proposeStructuredFields('Avtalet löper till 2027-06-30.');
    expect(fields.validToText).toBe('2027-06-30');
  });

  it('DEL 15: "Treårigt avtal tecknades under året" ger INGET validTo-fynd (inget startdatum)', () => {
    const fields = proposeStructuredFields(
      'Ett treårigt avtal tecknades under året.',
    );
    expect(fields.validToText).toBeUndefined();
    expect(fields.validFromText).toBeUndefined();
  });

  it('DEL 14: fiber till fastigheten kräver en anslutningsfras, inte bara ordet fiber', () => {
    const withPhrase = proposeStructuredFields(
      'Fastigheten är ansluten till fiber.',
    );
    expect(withPhrase.fiberToProperty).toBe(true);
    const withoutPhrase = proposeStructuredFields(
      'Fiber nämns i ett annat sammanhang.',
    );
    expect(withoutPhrase.fiberToProperty).toBeUndefined();
  });

  it('öppet nät fångas', () => {
    const fields = proposeStructuredFields(
      'Fastigheten är ansluten till ett öppet nät.',
    );
    expect(fields.openNetwork).toBe(true);
  });
});
