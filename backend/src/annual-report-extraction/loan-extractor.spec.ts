import { extractLoanDebt, hasAnyLoanFact } from './loan-extractor';

/**
 * BRF-034: tester mot en RIKTIG lånenot (Brf Grimberget 2024, BRF-030:s
 * benchmark-population) - inte påhittad text.
 */
describe('extractLoanDebt', () => {
  const realLoanNote =
    'NOT 16, SKULDER TILL KREDITINSTITUT VILLKORS-ÄNDRINGSDAG RÄNTESATS 2024-12-31 SKULD 2024-12-31 SKULD 2023-12-31 ' +
    'SEB 2025-07-28 0,86 % 15 000 000 15 000 000 Stadshypotek ab 2026-10-30 2,57 % 10 000 000 10 000 000 ' +
    'SEB 2025-03-03 3,04 % 6 000 000 6 000 000 SEB 2023-12-28 0,95 % 2 903 ' +
    'Stadshypotek 2026-06-30 3,53 % 10 000 000 10 000 000 ' +
    'Summa 70 392 449 70 395 352 Varav kortfristig del 31 000 000 26 002 903 ' +
    'Om fem år beräknas skulden till kreditinstitut uppgå till 70 392 449 kr.';

  it('extraherar samtliga lånerader (långivare, datum, räntesats) från en riktig not', () => {
    const result = extractLoanDebt(realLoanNote);
    expect(result.loans).toHaveLength(5);
    expect(result.loans[0]).toEqual({
      lender: 'SEB',
      lenderOriginal: 'SEB',
      maturityOrRateChangeDate: '2025-07-28',
      interestRatePercent: 0.86,
      principalAmountKr: 15000000,
    });
    expect(result.loans[1].interestRatePercent).toBe(2.57);
  });

  // BRF-036 DEL 3: per-lånebelopp - det FÖRSTA av (vanligtvis) två belopp
  // direkt efter räntesatsen är innevarande års skuld för just den raden.
  describe('BRF-036 DEL 3: principalAmountKr', () => {
    it('extraherar det första (innevarande års) beloppet när två belopp anges', () => {
      const result = extractLoanDebt(realLoanNote);
      expect(result.loans[0].principalAmountKr).toBe(15000000);
      expect(result.loans[1].principalAmountKr).toBe(10000000);
    });

    // Verklig, bekräftad textrad (Brf Grimberget 2024): ett nästan helt
    // återbetalat lån har ENDAST ETT belopp (ingen jämförelsesiffra för
    // föregående år) - "SEB 2023-12-28 0,95 % 2 903" utan en andra siffra.
    it('extraherar det enda beloppet när bara ett anges (nästan återbetalat lån)', () => {
      const result = extractLoanDebt(realLoanNote);
      const almostRepaid = result.loans.find(
        (l) => l.maturityOrRateChangeDate === '2023-12-28',
      );
      expect(almostRepaid?.principalAmountKr).toBe(2903);
    });

    it('lämnar principalAmountKr som undefined (INTE gissat) när inget belopp alls följer raden', () => {
      const result = extractLoanDebt(
        'SEB 2025-07-28 0,86 % Stadshypotek 2026-10-30 2,57 % 10 000 000',
      );
      expect(result.loans[0].principalAmountKr).toBeUndefined();
    });

    // BRF-036 DEL 4 REGRESSIONSTEST: bekräftad bugg mot RIKTIG text (Brf
    // Kolumbus 2024, benchmarkkorpusen). "Handelsbanken 2025-03-03 3,50 %
    // 426 250 503 750" - de fyra tresiffriga grupperna representerar TVÅ
    // separata tal (innevarande år 426 250, föregående år 503 750), inte
    // ETT hopslaget tal 426250503. Bekräftat genom att övriga 8 låneraders
    // summa (22 075 248) + 426 250 = exakt notens egen totalsumma
    // (22 501 498). Den girigt infångade gruppen (426250503) överstiger
    // notens EGEN totalsumma - ett bevis på felaktig sammanslagning -
    // och kasseras därför (INTE delas upp/gissas) enligt "hellre NOT_FOUND
    // än fel gissning".
    it('kasserar (kastar INTE en felaktig gissning för) ett lånebelopp som via kolumnsammanslagning överstiger notens egen totalsumma', () => {
      const text =
        'NOT 17, SKULDER TILL KREDITINSTITUT Villkors- ändringsdag Räntesats 2024-12-31 Skuld 2024-12-31 Skuld 2023-12-31 ' +
        'SBAB 2025-05-09 1,10 % 2 472 466 2 832 466 Handelsbanken 2025-03-03 3,50 % 426 250 503 750 ' +
        'SBAB 2026-03-13 0,98 % 2 256 385 2 256 385 ' +
        'Summa 22 501 498 23 178 998 Varav kortfristig del 18 582 247 16 787 281';
      const result = extractLoanDebt(text);
      const handelsbanken = result.loans.find(
        (l) => l.lender === 'Handelsbanken',
      );
      expect(handelsbanken?.principalAmountKr).toBeUndefined();
      // Övriga, otvetydiga rader ska INTE påverkas av spärren.
      expect(
        result.loans.find((l) => l.maturityOrRateChangeDate === '2025-05-09')
          ?.principalAmountKr,
      ).toBe(2472466);
    });

    // BRF-036 DEL 4 REGRESSIONSTEST: bekräftad bugg mot RIKTIG text (HSB Brf
    // Lilla Le i Göteborg 2024, benchmarkkorpusen) - samma
    // kolumnsammanslagnings-fel som Kolumbus-fallet ovan, men här med ett
    // MYCKET litet lånebelopp ("620 700" lästes som 620700 istället för
    // korrekt 620/700 - en nästan helt återbetald lånestock om totalt bara
    // 4 976 kr för alla fyra lån).
    it('kasserar ett implausibelt sammanslaget belopp även när beloppen i sig är små (nästan återbetald lånestock)', () => {
      const text =
        'NOT 18, SKULDER TILL KREDITINSTITUT VILLKORS - ÄNDRINGSDAG RÄNTESATS 2024-12-31 SKULD 2024-12-31 SKULD 2023-12-31 ' +
        'Stadshypotek 2025-02-27 3,08 % 1 448 1 478 Stadshypotek 2025-01-30 3,41 % 620 700 ' +
        'Stadshypotek 2025-01-30 3,36 % 1 048 1 081 Stadshypotek 2025-06-24 2,93 % 1 860 1 940 ' +
        'Summa 4 976 5 198 Varav kortfristig del 4 976 5 198';
      const result = extractLoanDebt(text);
      expect(result.loans).toHaveLength(4);
      expect(result.loans[0].principalAmountKr).toBe(1448);
      expect(result.loans[1].principalAmountKr).toBeUndefined();
      expect(result.loans[2].principalAmountKr).toBe(1048);
      expect(result.loans[3].principalAmountKr).toBe(1860);
    });
  });

  // BRF-035 DEL 9: bekräftad, verkligt observerad variation (16 "Stadshypotek"
  // mot 2 "Stadshypotek ab" bland de 51 låneraderna BRF-034 extraherade) -
  // normaliseras till samma kanoniska namn, men originalsträngen bevaras
  // oförändrad i provenance (lenderOriginal), enligt uppdragets krav.
  it('normaliserar "Stadshypotek ab" till "Stadshypotek" men bevarar originalsträngen i lenderOriginal', () => {
    const result = extractLoanDebt(realLoanNote);
    expect(result.loans[1].lender).toBe('Stadshypotek');
    expect(result.loans[1].lenderOriginal).toBe('Stadshypotek ab');
  });

  it('lämnar redan kanoniska långivarnamn (SEB/SBAB/Nordea/Handelsbanken) helt orörda - ingen gissad normalisering', () => {
    const result = extractLoanDebt(
      'Nordea 2027-01-01 1,50 % 5 000 000 5 000 000 SBAB 2028-01-01 2,10 % 3 000 000 3 000 000 Handelsbanken 2029-01-01 1,90 % 2 000 000 2 000 000',
    );
    const lenders = result.loans.map((l) => l.lender);
    expect(lenders).toEqual(['Nordea', 'SBAB', 'Handelsbanken']);
    for (const loan of result.loans) {
      expect(loan.lenderOriginal).toBe(loan.lender);
    }
  });

  it('extraherar total räntebärande skuld och kortfristig del från Summa-raden', () => {
    const result = extractLoanDebt(realLoanNote);
    expect(result.totalInterestBearingDebtKr).toBe(70392449);
    expect(result.shortTermPortionKr).toBe(31000000);
  });

  // BRF-034 REGRESSIONSTEST: bekräftad bugg - "Summa"/"Varav kortfristig
  // del" är generiska fraser som förekommer i VARJE not (driftskostnader,
  // personalkostnader m.fl.), inte bara lånenoten. Utan en tydlig
  // lånenotsrubrik i närheten fick den gamla implementationen fel belopp
  // från en HELT ANNAN not. Nu ska INGET totalbelopp anges om lånenotens
  // egen rubrik inte kunde hittas - lånerader (som i sig är en stark,
  // specifik signal) kan dock fortfarande hittas.
  it('anger INTE ett totalbelopp från en orelaterad nots "Summa"-rad utan lånenotsrubrik', () => {
    const unrelatedNote =
      'NOT 8, ÖVRIGA DRIFTSKOSTNADER 2024 2023 Fastighetsförsäkringar 135 287 121 120 ' +
      'Bredband/Kabeltv 444 623 410 767 Summa 1 071 628 1 118 738';
    const result = extractLoanDebt(unrelatedNote);
    expect(result.totalInterestBearingDebtKr).toBeUndefined();
    expect(result.loans).toHaveLength(0);
  });

  it('ger ett tomt resultat (NOT_FOUND) för text utan lånedata - gissar inte', () => {
    const result = extractLoanDebt(
      'Styrelsen har haft 12 protokollförda sammanträden.',
    );
    expect(hasAnyLoanFact(result)).toBe(false);
  });
});
