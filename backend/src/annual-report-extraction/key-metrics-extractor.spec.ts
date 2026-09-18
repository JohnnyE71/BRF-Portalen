import { extractKeyMetrics, hasAnyKeyMetric } from './key-metrics-extractor';

/**
 * BRF-034: tester mot RIKTIGA flerårsöversikt-rader (tre olika BRF:er/mallar
 * ur BRF-030:s benchmark-population) - inte påhittad text.
 */
describe('extractKeyMetrics', () => {
  it('Grimberget-mallen: Resultat/Soliditet/Skuldsättning extraheras (senaste årets värde, inte äldre år)', () => {
    const text =
      'NYCKELTAL 2024 2023 2022 2021 Nettoomsättning 8 249 184 8 160 563 7 520 733 7 503 561 ' +
      'Resultat efter fin. poster -3 995 237 -3 440 543 -760 004 381 386 Soliditet (%) 57 58 59 59 ' +
      'Skuldsättning per kvm totalyta, kr 7 359 7 359 7 967';
    const result = extractKeyMetrics(text);
    expect(result.resultAfterFinancialItemsKr).toBe(-3995237);
    expect(result.resultUnit).toBe('kr');
    expect(result.soliditetPercent).toBe(57);
    expect(result.debtPerSqm).toBe(7359);
  });

  it('HSB-mallen ("LABEL, kr/kvm ÅR1 ÅR2..."): Skuldsättning/Sparande extraheras, resultat i tkr normaliseras till hela kronor', () => {
    const text =
      'FLERÅRSÖVERSIKT 2023/2024 2023 2022 2021 2020 Sparande, kr/kvm 236 232 196 166 230 ' +
      'Skuldsättning, kr/kvm 3 424 3 750 3 791 3 834 2 494 ' +
      'Resultat efter finansiella poster, tkr 1 733 1 496 -687 883 1 328 Soliditet, % 8 6 4 5 6';
    const result = extractKeyMetrics(text);
    expect(result.debtPerSqm).toBe(3424);
    expect(result.savingsPerSqm).toBe(236);
    expect(result.resultAfterFinancialItemsKr).toBe(1733000);
    expect(result.resultUnit).toBe('tkr');
    expect(result.soliditetPercent).toBe(8);
  });

  // BRF-035 DEL 2 REGRESSIONSTEST: bekräftad bugg mot RIKTIG text (Brf
  // Linnégatan 41-45, HSB Brf Järnbrott, Brf Matrosen - tre olika mallar ur
  // BRF-030:s benchmark-korpus). Enheten "tkr" stod som en TABELLRUBRIK en
  // bit FÖRE "Resultat efter finansiella poster"-raden, inte klistrad på
  // raden själv - den gamla implementationen missade detta helt och
  // lagrade t.ex. "-645" istället för det korrekta -645000 (en skillnad på
  // en faktor 1000, inte bara en avrundningsskillnad).
  it('Linnégatan-mallen: "(Tkr)" som fristående tabellrubrik före Resultat-raden normaliseras korrekt', () => {
    const text =
      '(Tkr) 2024 2023 2022 2021 2020 Nettooms ttning 11 241 11 287 9 839 9 403 9 486 ' +
      'Resultat efter finansiella poster -645 -2 776 -5 517 163 666 Balansomslutning 229 560';
    const result = extractKeyMetrics(text);
    expect(result.resultAfterFinancialItemsKr).toBe(-645000);
    expect(result.resultUnit).toBe('tkr');
  });

  it('Järnbrott-mallen: "(tkr)" efter en sektionsrubrik ett stycke före Resultat-raden normaliseras korrekt', () => {
    const text =
      'Flerårsöversikt Resultat och ställning (tkr) 2023/2024 2022/2023 2021/2022 2020/2021 ' +
      'Rörelsens intäkter 10 513 9 995 9 297 8 948 Resultat efter finansiella poster 191 1 674 1 462 2 195';
    const result = extractKeyMetrics(text);
    expect(result.resultAfterFinancialItemsKr).toBe(191000);
    expect(result.resultUnit).toBe('tkr');
  });

  it('Matrosen-mallen: "Nyckeltal i tkr" som tabellrubrik normaliseras korrekt', () => {
    const text =
      'Flerårsöversikt Resultat och ställning - 5 årsöversikt Nyckeltal i tkr 2025 2024 2023 2022 2021 ' +
      'Nettoomsättning 11 126 10 862 10 638 10 499 10 333 Resultat efter finansiella poster 1 748 3 484 2 002 3 170 2 720';
    const result = extractKeyMetrics(text);
    expect(result.resultAfterFinancialItemsKr).toBe(1748000);
    expect(result.resultUnit).toBe('tkr');
  });

  // BRF-036 DEL 2 REGRESSIONSTEST: bekräftad, verklig etikettvariant
  // (Riksbyggen Göteborgshus 14) - en asterisk ("obligatoriskt nyckeltal")
  // sitter direkt efter "poster" utan mellanslag: "Resultat efter
  // finansiella poster* 3 381 1 077 ...". Kombineras med "Nyckeltal i
  // tkr"-rubriken (samma mönster som redan testas ovan) för korrekt
  // tkr-normalisering.
  it('Riksbyggen Göteborgshus 14-mallen: asterisk direkt efter "poster" hindrar inte matchning eller tkr-normalisering', () => {
    const text =
      'Flerårsöversikt Resultat och ställning - 5 årsöversikt Nyckeltal i tkr 2024/2025 2023/2024 2022/2023 2021/2022 2020/2021 ' +
      'Nettoomsättning* 15 254 14 754 14 148 13 773 13 722 ' +
      'Resultat efter finansiella poster* 3 381 1 077 −720 3 013 3 688 Resultat exkl avskrivningar 4 880 2 332 1 049 4 798 5 687';
    const result = extractKeyMetrics(text);
    expect(result.resultAfterFinancialItemsKr).toBe(3381000);
    expect(result.resultUnit).toBe('tkr');
  });

  it('ett fristående "tkr" långt bortom sökfönstret (>500 tecken) påverkar INTE en senare, orelaterad Resultat-rad i hela kronor', () => {
    const farAwayTkr = 'tkr '.repeat(1) + 'x'.repeat(600);
    const text = `${farAwayTkr} Resultat efter finansiella poster 493 652`;
    const result = extractKeyMetrics(text);
    expect(result.resultAfterFinancialItemsKr).toBe(493652);
    expect(result.resultUnit).toBe('kr');
  });

  // BRF-037 DEL 15 REGRESSIONSTEST: bekräftad katastrofbugg mot RIKTIG text
  // (Brf Sybågen i Lunden, benchmark breddad korpus) - Resultaträkningens
  // "Resultat efter finansiella poster"/"Resultat före skatt"/"Årets
  // resultat" upprepar samma rad tre gånger utan tydlig kolumngräns mellan
  // innevarande/föregående år, vilket gav det ogränsade AMOUNT-mönstret ett
  // uppenbart felaktigt jättetal (-77 744 120 835 kr, -77,7 miljarder).
  // Korrekt värde (-77 744 120 kr) bekräftat genom att samma dokuments
  // flerårsöversikt oberoende anger -78 121 tkr - en normal
  // avrundningsmarginal, INTE en avvikelse.
  it('krymper en katastrofalt hopslagen Resultaträkning-rad till ett rimligt värde (Sybågen)', () => {
    const text =
      'Summa finansiella poster -1 564 587 -597 227 Resultat efter finansiella poster -77 744 120 835 ' +
      'Resultat före skatt -77 744 120 835 Årets resultat -77 744 120 835';
    const result = extractKeyMetrics(text);
    expect(result.resultAfterFinancialItemsKr).toBe(-77744120);
    expect(result.resultUnit).toBe('kr');
  });

  // Samma buggmönster, ANNAN riktig kollision (Brf Björcksgatan 1937) -
  // bekräftar att spärren fungerar oberoende av vilken exakt siffergrupp
  // som råkar kollidera, inte bara hårdkodat mot ETT facit.
  it('krymper en annan katastrofalt hopslagen Resultaträkning-rad till ett rimligt värde (Björcksgatan)', () => {
    const text =
      'Summa finansiella poster -282 057 -170 544 RESULTAT EFTER FINANSIELLA POSTER 521 039 419 768 ÅRETS RESULTAT 521 039 419 768';
    const result = extractKeyMetrics(text);
    expect(result.resultAfterFinancialItemsKr).toBe(521039);
    expect(result.resultUnit).toBe('kr');
  });

  it('lämnar ett redan rimligt Resultaträkning-värde helt orört (Lilla Le, ingen falsk krympning)', () => {
    const text =
      'Summa finansiella poster -150 -61 RESULTAT EFTER FINANSIELLA POSTER -400 195 ÅRETS RESULTAT -400 195';
    const result = extractKeyMetrics(text);
    expect(result.resultAfterFinancialItemsKr).toBe(-400195);
    expect(result.resultUnit).toBe('kr');
  });

  // BRF-034 REGRESSIONSTEST: bekräftad bugg mot RIKTIG text (Brf Grimberget
  // 2024) - tre på varandra följande år råkade ALLA ha exakt tresiffriga
  // värden ("871 864 790"), vilket fick det gamla, ogränsade AMOUNT-mönstret
  // att slå ihop dem till ETT felaktigt tal (871864790) istället för att
  // bara ta det första årets (senaste årets) värde. shrinkToPlausible()
  // krymper det girigt infångade talet grupp för grupp tills det blir
  // rimligt (< MAX_PLAUSIBLE_PER_SQM_KR) - här landar det korrekt på 871,
  // det verkliga värdet, istället för att antingen lagra fel tal eller ge
  // upp helt.
  it('krymper en implausibel sammanslagning av flera års värden till det korrekta första värdet', () => {
    const text = 'Årsavgift per kvm upplåten bostadsrätt, kr 871 864 790';
    const result = extractKeyMetrics(text);
    expect(result.annualFeePerSqm).toBe(871);
  });

  it('ger ett tomt resultat (NOT_FOUND) för text utan nyckeltalsetiketter - gissar inte', () => {
    const result = extractKeyMetrics(
      'Styrelsen har haft 12 protokollförda sammanträden.',
    );
    expect(hasAnyKeyMetric(result)).toBe(false);
  });
});
