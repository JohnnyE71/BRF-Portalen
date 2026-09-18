import {
  extractManagementCompanyMentions,
  normalizeManagementCompanyName,
} from './management-company-extractor';

describe('BRF-041A: extractManagementCompanyMentions (verifierat mot riktig dokumenttext)', () => {
  it('HSB: "Teknisk förvaltare byttes till HSB den 1 januari 2024." (verklig text, HSB Brf Lilla Le)', () => {
    const text =
      'God relation med Handelsbanken, vilket har inneburit fördelaktiga räntevillkor. Förändringar i avtal ' +
      'Teknisk förvaltare byttes till HSB den 1 januari 2024. Medlemsinformation Antalet medlemmar vid räkenskapsårets början var 170 st.';
    const result = extractManagementCompanyMentions(text);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      normalizedName: 'HSB',
      managementType: 'TECHNICAL',
      sourcePattern: 'BYTTES_TILL',
    });
  });

  it('Nabo: "föreningens tekniska förvaltare, Nabo," (verklig text, Brf Blåvalen)', () => {
    const text =
      'Styrelsens förvaltningsgrupp har haft möte med föreningens tekniska förvaltare, Nabo, före varje styrelsemöte. ' +
      'Dessutom hålls ett antal möten under verksamhetsåret bl.a. avseende ekonomi, budget, avtal och övrig administration.';
    const result = extractManagementCompanyMentions(text);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      normalizedName: 'Nabo',
      managementType: 'TECHNICAL',
      sourcePattern: 'FORVALTARE_COMMA',
    });
  });

  it('Nabo: "Avtalet med Nabo avseende teknisk förvaltning" (verklig text, Brf Blåvalen)', () => {
    const text =
      'gen i slutet av året har medfört att 11.5 miljoner kunnat amorteras under året. Avtalet med Nabo avseende ' +
      'teknisk förvaltning omförhandlades och en ny teknisk förvaltare tillsattes. Detta skapade en tydlig struktur.';
    const result = extractManagementCompanyMentions(text);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      normalizedName: 'Nabo',
      managementType: 'TECHNICAL',
      sourcePattern: 'AVTALET_MED',
    });
  });

  it('Riksbyggen: "X har biträtt styrelsen med föreningens förvaltning" utan typkvalificering (verklig text)', () => {
    const text =
      'ngsvärde 223 400 000 kr Föregående års taxeringsvärde 245 083 000 kr Riksbyggen har biträtt styrelsen med ' +
      'föreningens förvaltning enligt tecknat avtal. Teknisk status Årets reparationer och underhåll';
    const result = extractManagementCompanyMentions(text);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      normalizedName: 'Riksbyggen',
      managementType: 'UNKNOWN',
      sourcePattern: 'BITRADER',
    });
    // "kr" (talet strax före) får ALDRIG smyga med in i det extraherade namnet.
    expect(result[0].providerNameRaw).toBe('Riksbyggen');
  });

  it('SBC: tabellrad "Ekonomisk och teknisk förvaltning SBC" (verklig text, Brf Antennen)', () => {
    const text =
      'Avtal med leverantörer\nEkonomisk och teknisk förvaltning SBC\nTrädgårdsytor, buskar och träd LPI Mark & Trädgård\n' +
      'Fastighetsskötsel Esplanad\n';
    const result = extractManagementCompanyMentions(text);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      normalizedName: 'SBC',
      managementType: 'BOTH',
      sourcePattern: 'TABLE_ROW',
    });
  });

  it('flera förvaltare i samma dokument (olika providers, olika typer) - båda sparas, slås INTE ihop', () => {
    const text =
      'Avtalet med Nabo avseende teknisk förvaltning omförhandlades. ' +
      'Riksbyggen har biträtt styrelsen med föreningens ekonomiska förvaltning enligt tecknat avtal.';
    const result = extractManagementCompanyMentions(text);
    expect(result).toHaveLength(2);
    const byProvider = Object.fromEntries(
      result.map((r) => [r.normalizedName, r.managementType]),
    );
    expect(byProvider).toEqual({ Nabo: 'TECHNICAL', Riksbyggen: 'ECONOMIC' });
  });

  it('ekonomisk vs teknisk skiljs korrekt åt för SAMMA leverantör i olika roller', () => {
    const text =
      'Riksbyggen har biträtt styrelsen med föreningens ekonomiska förvaltning enligt tecknat avtal. ' +
      'Teknisk förvaltare byttes till Riksbyggen den 1 juli 2024.';
    const result = extractManagementCompanyMentions(text);
    expect(result).toHaveLength(2);
    expect(result.map((r) => r.managementType).sort()).toEqual([
      'ECONOMIC',
      'TECHNICAL',
    ]);
  });

  it('NYCKELTAL-kostnadsrad ("Ekonomisk förvaltning 20,53") extraheras ALDRIG som en leverantör (DEL 3 - undvik falsk positiv)', () => {
    const text =
      'Nyckeltalsanalys för driftskostnader 2020 2019 BOA (kvm): 9074 9074 Kr / kvm Kr / kvm Fastighetsskatt 45,03 44,32 ' +
      'Ekonomisk förvaltning 20,53 20,40 Kabel-TV 46,11 45,06 Konsult inkl teknisk förvaltning 27,67 22,67';
    const result = extractManagementCompanyMentions(text);
    expect(result).toHaveLength(0);
  });

  it('"Förvaltningsavtalskostnader" (kostnadsrad, ingen namngiven leverantör) extraherar ingenting', () => {
    const text =
      'Fastighetsförsäkring -349 253 -320 206 Kabel-TV och bredband -1 160 060 -1 169 804 Fastighetsskatt och ' +
      'fastighetsavgift -825 520 -799 250 Förvaltningsavtalskostnader -1 848 316 -1 774 257 Tomträttsavgäld -3 628 388';
    const result = extractManagementCompanyMentions(text);
    expect(result).toHaveLength(0);
  });

  it('"Uppsägning av X som ekonomisk förvaltare" extraheras MEDVETET INTE (X är på väg bort, inte aktuell förvaltare)', () => {
    const text =
      'Förändringar i avtal Uppsägning av SBC som ekonomisk förvaltare. Medlemsinformation Antalet medlemmar i ' +
      'föreningen vid räkenskapsårets början och slut var 377 st.';
    const result = extractManagementCompanyMentions(text);
    expect(result).toHaveLength(0);
  });

  it('samfällighetens EGEN förvaltningsrelation (skild från BRF:ens egen) matchar inte något mönster', () => {
    const text =
      'Föreningens andel i Fridhem (söder om bron) är 52,22%. Samfälligheten förvaltar mark och garageytor genom ' +
      'Bredablick Förvaltning. Föreningens andel i Vegastadens Sopsug Samfällighetsförening är 14,6 %.';
    const result = extractManagementCompanyMentions(text);
    expect(result).toHaveLength(0);
  });

  it('dokument helt utan förvaltaromnämnande ger tom lista', () => {
    const result = extractManagementCompanyMentions(
      'Styrelsen föreslår att årets resultat balanseras i ny räkning. Föreningen har 42 lägenheter.',
    );
    expect(result).toHaveLength(0);
  });

  it('REGRESSION: TABLE_ROW självt extraherar INGET (hellre än att svälja resten av dokumentet) när ingen radbrytning finns nära - verklig, katastrofal bugg hittad mot riktig korpusdata', () => {
    // Verklig, flattened text (INGEN radbrytning alls, till skillnad från
    // Antennen-exemplet ovan) - detta var det EXAKTA mönstret som fick
    // ursprungsversionen av TABLE_ROW att fånga flera tusen tecken av
    // efterföljande löptext som "providerNameRaw". TABLE_ROW självt
    // matchar fortfarande inte alls här (kräver \n). BRF-041B: sedan
    // TABLE_ROW_INLINE tillkom fångas raden numera KORREKT och SNÄVT -
    // "SBC" ensamt, ALDRIG den efterföljande löptexten - vilket bekräftar
    // att den nya, striktare ankringen inte återinför den gamla faran.
    const text =
      'SBC Parkeringstjänst Aimo Park Säkerhet Avarn Security Väsentliga händelser under räkenskapsåret ' +
      'Ekonomi Höjning av parkeringsavgifter. Förändringar i avtal Uppsägning av SBC som ekonomisk förvaltare.';
    const withLabel = `Ekonomisk förvaltning ${text}`;
    const result = extractManagementCompanyMentions(withLabel);
    expect(result).toEqual([
      expect.objectContaining({
        providerNameRaw: 'SBC',
        normalizedName: 'SBC',
        sourcePattern: 'TABLE_ROW_INLINE',
      }),
    ]);
  });

  it('TABLE_ROW fungerar fortfarande korrekt när en verklig radbrytning FINNS strax efter (Brf Antennen-fallet, oförändrat)', () => {
    const text =
      'Ekonomisk och teknisk förvaltning SBC\nTrädgårdsytor, buskar och träd LPI Mark & Trädgård\n';
    const result = extractManagementCompanyMentions(text);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      normalizedName: 'SBC',
      providerNameRaw: 'SBC',
    });
  });

  it('BRF-041B TABLE_ROW_INLINE: "Ekonomisk förvaltning SBC" utan radbrytning (verklig text, Brf Kolumbus)', () => {
    const text =
      'Avtal med leverantörer Elleverantör Renova Miljö AB Ekonomisk förvaltning SBC Sveriges Bostadsrättscentrum AB ' +
      'Väsentliga händelser under räkenskapsåret.';
    const result = extractManagementCompanyMentions(text);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      normalizedName: 'SBC',
      managementType: 'ECONOMIC',
      sourcePattern: 'TABLE_ROW_INLINE',
    });
  });

  it('BRF-041B TABLE_ROW_INLINE: två rader (ekonomisk + teknisk, olika bolag) utan radbrytning (verklig text, Brf Nordostpassagen)', () => {
    const text =
      'Avtal med leverantörer Teknisk förvaltning NABO Ekonomisk förvaltning SBC Fastighetsskötsel Nordostpassagen';
    const result = extractManagementCompanyMentions(text);
    expect(result).toHaveLength(2);
    const byType = Object.fromEntries(
      result.map((r) => [r.managementType, r.normalizedName]),
    );
    expect(byType).toEqual({ TECHNICAL: 'Nabo', ECONOMIC: 'SBC' });
  });

  it('BRF-041B TABLE_ROW_INLINE: matchar Riksbyggen omedelbart efter etiketten (verklig text, Brf Matrosen 2022)', () => {
    const text =
      'Leverantör Avtal Ekonomisk förvaltning Riksbyggen Parkeringskontroll och bevakning Securitas Bevakning';
    const result = extractManagementCompanyMentions(text);
    expect(result).toEqual([
      expect.objectContaining({
        normalizedName: 'Riksbyggen',
        managementType: 'ECONOMIC',
        sourcePattern: 'TABLE_ROW_INLINE',
      }),
    ]);
  });

  it('BRF-041B TABLE_ROW_INLINE GUARD: extraherar INTE ur en generisk mening om Riksbyggen som organisation (DEL 4 - verklig falsk positiv hittad, Riksbyggens Brf Göteborgshus nr 38)', () => {
    // Meningen beskriver Riksbyggens verksamhetsområden i allmänhet, inte
    // denna förenings faktiska förvaltare - "Riksbyggen" står 47 tecken
    // och en meningsgräns (".") bort från etiketten.
    const text =
      'Riksbyggen erbjuder ekonomisk förvaltning, teknisk förvaltning, fastighetsservice och fastighetsutveckling. ' +
      'Riksbyggen genomför också gemensamma upphandlingar för sina kunder.';
    const result = extractManagementCompanyMentions(text);
    expect(result).toHaveLength(0);
  });

  it('BRF-041B TABLE_ROW_INLINE GUARD: hoppar ALDRIG förbi ett okänt bolagsnamn för att fånga ett känt namn längre bort (DEL 4 - verklig felattribuering hittad, HSB Brf Lilla Le 2023)', () => {
    // Rätt värde för "Teknisk förvaltning" här är "Bredablick" (okänt
    // bolag, ingen kortform) - "HSB" 27 tecken bort hör till en HELT ANNAN
    // tabellrad ("Trappstädning HSB"). Ett löst mönster skulle felaktigt ha
    // hoppat förbi "Bredablick" och fångat "HSB" istället.
    const text =
      'Ekonomisk förvaltning Nabo Teknisk förvaltning Bredablick Trappstädning HSB Väsentliga händelser';
    const result = extractManagementCompanyMentions(text);
    // Endast den omedelbara, entydiga "Ekonomisk förvaltning Nabo"-raden extraheras.
    expect(result).toEqual([
      expect.objectContaining({
        normalizedName: 'Nabo',
        managementType: 'ECONOMIC',
      }),
    ]);
  });

  it('BRF-041B TABLE_ROW_INLINE: extraherar INTE när etiketten har en egen fritextutökning innan bolagsnamnet (känd begränsning, Brf Jakten)', () => {
    // "inkl. lägenhetsförteckning" mellan etikett och bolagsnamn gör att
    // det INTE räknas som omedelbart intilliggande - medvetet NOT_FOUND
    // snarare än att luckra upp ankringen (se DEL 4 i sprintrapporten).
    const text =
      'Miss Hosting, Telia Ekonomisk förvaltning inkl. lägenhetsförteckning SBC Fastighetsskötsel Markservice';
    const result = extractManagementCompanyMentions(text);
    expect(result).toHaveLength(0);
  });

  it('TABLE_ROW (med radbrytning) har fortsatt företräde framför TABLE_ROW_INLINE - dedupliceras till en enda träff', () => {
    const text =
      'Ekonomisk förvaltning SBC\nTrädgårdsytor, buskar och träd LPI Mark & Trädgård\n';
    const result = extractManagementCompanyMentions(text);
    expect(result).toHaveLength(1);
    expect(result[0].sourcePattern).toBe('TABLE_ROW');
  });

  it('samma (leverantör, typ)-par hittat av två olika mönster på samma sida dedupliceras', () => {
    const text =
      'Riksbyggen har biträtt styrelsen med föreningens ekonomiska förvaltning enligt tecknat avtal. ' +
      'Avtalet med Riksbyggen avseende ekonomisk förvaltning har förlängts med ett år.';
    const result = extractManagementCompanyMentions(text);
    expect(result).toHaveLength(1);
    expect(result[0].normalizedName).toBe('Riksbyggen');
  });
});

describe('BRF-041A: normalizeManagementCompanyName', () => {
  it('normaliserar HSB-varianter till "HSB"', () => {
    expect(normalizeManagementCompanyName('HSB Göteborg')).toBe('HSB');
    expect(
      normalizeManagementCompanyName('HSB Göteborg ekonomisk förening'),
    ).toBe('HSB');
    expect(normalizeManagementCompanyName('HSB')).toBe('HSB');
  });

  it('normaliserar Riksbyggen-varianter till "Riksbyggen"', () => {
    expect(
      normalizeManagementCompanyName('Riksbyggen ekonomisk förening'),
    ).toBe('Riksbyggen');
    expect(normalizeManagementCompanyName('Riksbyggen')).toBe('Riksbyggen');
  });

  it('normaliserar Nabo-varianter till "Nabo"', () => {
    expect(normalizeManagementCompanyName('Nabo')).toBe('Nabo');
    expect(normalizeManagementCompanyName('Nabo Group')).toBe('Nabo');
  });

  it('normaliserar SBC-varianter till "SBC"', () => {
    expect(normalizeManagementCompanyName('SBC')).toBe('SBC');
    expect(normalizeManagementCompanyName('Sveriges BostadsrättsCentrum')).toBe(
      'SBC',
    );
  });

  it('bevarar ett OKÄNT bolagsnamn OFÖRÄNDRAT (ingen gissad kortform) - matchar etablerad ManagingAgent-praxis', () => {
    expect(
      normalizeManagementCompanyName('Bredablick Förvaltning i Sverige AB'),
    ).toBe('Bredablick Förvaltning i Sverige AB');
  });

  it('trimmar whitespace och normaliserar inre mellanslag utan att gissa på kortform', () => {
    expect(normalizeManagementCompanyName('  Nabo   ')).toBe('Nabo');
  });
});
