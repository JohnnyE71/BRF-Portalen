import { findTvBroadbandObservations } from './tv-broadband-observation-finder';
import { FindingType } from '../../generated/prisma/client';

describe('findTvBroadbandObservations (BRF-025B DEL 3/4/5/41)', () => {
  it('DEL 41.1: "Kabel-TV och bredband -305 864 -132 420" -> COMBINED_TV_BROADBAND_MENTION + COST_MENTION, sidnummer bevaras', () => {
    const observations = findTvBroadbandObservations([
      {
        pageNumber: 18,
        text: 'Kabel-TV och bredband -305 864 -132 420 Fastighetsskatt och fastighetsavgift.',
      },
    ]);
    expect(observations).toHaveLength(1);
    expect(observations[0].pageNumber).toBe(18);
    expect(observations[0].primaryFindingType).toBe(
      FindingType.COMBINED_TV_BROADBAND_MENTION,
    );
    expect(observations[0].allFindingTypes).toContain(FindingType.COST_MENTION);
    expect(observations[0].proposedFields.groupAgreement).toBeUndefined();
  });

  it('en helt orelaterad mening (inget TV/bredband-ankarord) ger ingen observation, även om den innehåller siffror', () => {
    const observations = findTvBroadbandObservations([
      {
        pageNumber: 1,
        text: 'Fastighetsskatt och fastighetsavgift -125 430 -118 200 under året.',
      },
    ]);
    expect(observations).toHaveLength(0);
  });

  it('DEL 15/16: "gruppavtal med Telia för bredband" ger en mening med korrekt sida och evidenstext', () => {
    const observations = findTvBroadbandObservations([
      {
        pageNumber: 8,
        text: 'Föreningen har gruppavtal med Telia för bredband.',
      },
    ]);
    expect(observations).toHaveLength(1);
    expect(observations[0].sentence).toContain('gruppavtal med Telia');
    expect(observations[0].proposedFields.supplierNameCandidate).toBe('Telia');
    expect(observations[0].allFindingTypes).toContain(
      FindingType.GROUP_AGREEMENT_MENTION,
    );
  });

  it('endast TV-relevant mening -> TV_MENTION, inte COMBINED', () => {
    const observations = findTvBroadbandObservations([
      { pageNumber: 3, text: 'TV-paket Lagom från Telia ingår.' },
    ]);
    expect(observations[0].primaryFindingType).toBe(FindingType.TV_MENTION);
  });

  it('endast bredband-relevant mening -> BROADBAND_MENTION', () => {
    const observations = findTvBroadbandObservations([
      {
        pageNumber: 3,
        text: 'Bredband 100/100 Mbit/s ingår i månadsavgiften.',
      },
    ]);
    expect(observations[0].primaryFindingType).toBe(
      FindingType.BROADBAND_MENTION,
    );
    expect(observations[0].allFindingTypes).toEqual(
      expect.arrayContaining([
        FindingType.SPEED_MENTION,
        FindingType.INCLUDED_IN_FEE_MENTION,
      ]),
    );
  });

  it('DEL 16: flera sidor hanteras oberoende, sidnummer följer rätt observation', () => {
    const observations = findTvBroadbandObservations([
      { pageNumber: 1, text: 'Styrelsen får härmed avge årsredovisning.' },
      {
        pageNumber: 9,
        text: 'Föreningen har gruppavtal med Sappa för bredband.',
      },
      { pageNumber: 18, text: 'Kabel-TV och bredband -305 864.' },
    ]);
    expect(observations).toHaveLength(2);
    expect(observations[0].pageNumber).toBe(9);
    expect(observations[1].pageNumber).toBe(18);
  });

  it('REGRESSION (BRF-024F): "tvättstuga"/"tvättmaskiner" ger INGEN TV-observation (Unicode-säker ordgräns)', () => {
    const observations = findTvBroadbandObservations([
      {
        pageNumber: 4,
        text: 'Föreningen har bytt två tvättmaskiner i tvättstugan under året.',
      },
    ]);
    expect(observations).toHaveLength(0);
  });

  it('nätägare och kommunikationsoperatör klassificeras som separata observationstyper inom samma bredbandsmening', () => {
    const observations = findTvBroadbandObservations([
      {
        pageNumber: 5,
        text: 'Föreningens bredband levereras via ett öppet nät där nätägare är Stadsnät AB och kommunikationsoperatör är iTUX.',
      },
    ]);
    expect(observations).toHaveLength(1);
    expect(observations[0].allFindingTypes).toEqual(
      expect.arrayContaining([
        FindingType.NETWORK_OWNER_MENTION,
        FindingType.COMMUNICATIONS_OPERATOR_MENTION,
      ]),
    );
  });
});

// -------------------------------------------------------------------
// BRF-050B DEL 6/7/10.G/10.H: leverantörsomnämnande och kostnadsrad på
// OLIKA sidor är verkliga, separata observationer (Brf 2-rumsstandard:
// leverantören "Bredbandsbolaget" nämns på sida 2, kostnadsraden
// "Bredband 141 900 160 203" står på sida 11) - de får ALDRIG
// automatiskt slås ihop till ett enda, felaktigt "leverantören kostar
// X kr"-påstående.
// -------------------------------------------------------------------
describe('BRF-050B DEL 6/7: leverantör och kostnadsrad på olika sidor hålls separata', () => {
  it('G/H. det verkliga Brf 2-rumsstandard-mönstret: två observationer, olika sidor, ingen sammanslagning', () => {
    const observations = findTvBroadbandObservations([
      {
        pageNumber: 2,
        text: 'Löpande serviceavtal Föreningen har avtal med: - Primär om fastighetsskötsel - Bredbandsbolaget som tillhandahåller fibernet och tv-anslutning - Securitas vid akuta tillbud.',
      },
      {
        pageNumber: 11,
        text: 'Försäkringskostnader 67 459 64 858 Bredband 141 900 160 203 Övriga hyror 1 000 0 Förbrukningsinventarier 13 637 29 822.',
      },
    ]);

    expect(observations).toHaveLength(2);

    const supplierObservation = observations.find((o) => o.pageNumber === 2);
    const costObservation = observations.find((o) => o.pageNumber === 11);
    expect(supplierObservation).toBeDefined();
    expect(costObservation).toBeDefined();

    // H: kostnadsfyndets "provenance" (pageNumber/sentence) pekar på
    // KOSTNADSRADENS egen sida - aldrig leverantörsomnämnandets sida.
    expect(costObservation?.pageNumber).toBe(11);
    expect(costObservation?.proposedFields.costAmount).toBe(141900);

    // G: leverantörsfyndet (sida 2) har INGET kostnadsbelopp - "fibernet
    // och tv-anslutning" innehåller inga siffror alls, så ingen siffra
    // kan av misstag ha "läckt in" från kostnadsradens sida.
    expect(supplierObservation?.proposedFields.costAmount).toBeUndefined();

    // G: kostnadsfyndet (sida 11) har INGEN leverantörskandidat - texten
    // saknar en avtals-/leverantörsfras (DEL 7), så "Bredbandsbolaget"
    // kopplas ALDRIG hit bara för att det nämndes på en annan sida i
    // samma dokument.
    expect(
      costObservation?.proposedFields.supplierNameCandidate,
    ).toBeUndefined();
  });

  describe('BRF-061 DEL 1-4: BankID-/signeringsfot ska inte trigga bredbandsfynd (Ametisten nr 5-regressionen, BRF-060)', () => {
    it('A: en BankID-signeringsfot med "Internet Explorer" ger 0 fynd', () => {
      const observations = findTvBroadbandObservations([
        {
          pageNumber: 1,
          text: 'Dokumentet verifierades genom BankID av Elisabeth Kapocs (elisabeth.kapocs@vgregion.se) Enhet: Internet Explorer 11.0 on Windows 7 (dator).',
        },
      ]);
      expect(observations).toHaveLength(0);
    });

    it('B: "Internet levereras av Bahnhof" är fortsatt ett legitimt bredbandsfynd', () => {
      const observations = findTvBroadbandObservations([
        {
          pageNumber: 4,
          text: 'Internet levereras av Bahnhof till samtliga lägenheter.',
        },
      ]);
      expect(observations).toHaveLength(1);
      expect(observations[0].primaryFindingType).toBe(
        FindingType.BROADBAND_MENTION,
      );
    });

    it('C: BankID-signatur på en sida och legitim bredbandstext på en annan - BankID ignoreras, den legitima texten bevaras', () => {
      const observations = findTvBroadbandObservations([
        {
          pageNumber: 1,
          text: 'Dokumentet verifierades genom BankID av Anna Andersson. Enhet: Internet Explorer 11.0 on Windows 7.',
        },
        {
          pageNumber: 4,
          text: 'Internet levereras av Bahnhof till samtliga lägenheter.',
        },
      ]);
      expect(observations).toHaveLength(1);
      expect(observations[0].pageNumber).toBe(4);
      expect(observations[0].sentence).toContain('Bahnhof');
    });

    it('D (BRF-050B, oförändrad): tvåkolumnstabellen "Kabel-TV 83 856 84187" ger fortsatt korrekt belopp (första kolumnen)', () => {
      const observations = findTvBroadbandObservations([
        {
          pageNumber: 14,
          text: 'Övriga driftskostnader 2025 2024 Fastighetsförsäkringar 220375 200015 Kabel-TV 83 856 84187 Förvaltningsarvoden 587780 676650.',
        },
      ]);
      const tvObservation = observations.find((o) =>
        o.matchedKeywords.includes('kabel-tv'),
      );
      expect(tvObservation).toBeDefined();
      expect(tvObservation?.proposedFields.costAmount).toBe(83856);
    });

    it('en ensam "internet"-förekomst utan stödsignal ger INGEN observation', () => {
      const observations = findTvBroadbandObservations([
        {
          pageNumber: 2,
          text: 'Kontakta styrelsen via internet på foreningens hemsida.',
        },
      ]);
      expect(observations).toHaveLength(0);
    });
  });

  describe('BRF-062 DEL 11-14: ensam bar "tv" i OCR-brus ska inte trigga bredbandsfynd (tre verkliga WRONG-fynd, BRF-061)', () => {
    it('A (verkligt WRONG-fynd, Brf Körsbäret 19-21): "— LR oo tv" ger 0 fynd', () => {
      const observations = findTvBroadbandObservations([
        { pageNumber: 3, text: '— LR oo tv' },
      ]);
      expect(observations).toHaveLength(0);
    });

    it('B (verkligt WRONG-fynd, Riksbyggen Brf Göteborgshus nr 1): garblad versaltext med isolerat "TV" ger 0 fynd', () => {
      const observations = findTvBroadbandObservations([
        {
          pageNumber: 30,
          text: 'TROR NES ESSEN RAM ib BEE REN Se TV AD VARA POTESE SAN SORTS AE',
        },
      ]);
      expect(observations).toHaveLength(0);
    });

    it('C (verkligt WRONG-fynd, Bostadsrättsföreningen Skutan): garblad textklump följt av en ren rubrik ger fortfarande 0 fynd', () => {
      const observations = findTvBroadbandObservations([
        {
          pageNumber: 2,
          text: 'sn 5NRENNNES TE AES AE TV Dagordning vid årsstämma a) Stämmans öppnande.',
        },
      ]);
      expect(observations).toHaveLength(0);
    });

    it('D (true positive, DEL 14): "TV ingår i månadsavgiften" - bar "tv" MED stödsignal ("ingår") ger fortfarande ett fynd', () => {
      const observations = findTvBroadbandObservations([
        { pageNumber: 5, text: 'TV ingår i månadsavgiften.' },
      ]);
      expect(observations).toHaveLength(1);
      expect(observations[0].primaryFindingType).toBe(FindingType.TV_MENTION);
    });

    it('E (true positive, DEL 14): "Kabel-TV via Tele2" - sammansatt "kabel-tv" kräver ALDRIG stödsignal', () => {
      const observations = findTvBroadbandObservations([
        {
          pageNumber: 6,
          text: 'Kabel-TV via Tele2 ingår för samtliga lägenheter.',
        },
      ]);
      expect(observations).toHaveLength(1);
    });

    it('F (true positive, DEL 14): "TV och bredband ingår i avgiften" - bar "tv" + bredband i samma mening kräver ingen extra stödsignal', () => {
      const observations = findTvBroadbandObservations([
        { pageNumber: 7, text: 'TV och bredband ingår i avgiften.' },
      ]);
      expect(observations).toHaveLength(1);
      expect(observations[0].primaryFindingType).toBe(
        FindingType.COMBINED_TV_BROADBAND_MENTION,
      );
    });

    it('G (true positive, DEL 14): en tabellrad med TV-kostnad ("Kabel-TV 83 856 84187", BRF-050B-mönstret) ger fortfarande fynd + kostnadsbelopp (första kolumnen)', () => {
      const observations = findTvBroadbandObservations([
        {
          pageNumber: 14,
          text: 'Övriga driftskostnader 2025 2024 Fastighetsförsäkringar 220375 200015 Kabel-TV 83 856 84187 Förvaltningsarvoden 587780 676650.',
        },
      ]);
      const tvObservation = observations.find((o) =>
        o.matchedKeywords.includes('kabel-tv'),
      );
      expect(tvObservation).toBeDefined();
      expect(tvObservation?.proposedFields.costAmount).toBe(83856);
    });
  });
});
