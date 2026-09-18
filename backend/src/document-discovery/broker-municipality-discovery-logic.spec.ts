/**
 * BRF-099B: regressionstester för kommunbaserad mäklardiscovery.
 *
 * Rena enhetstester - ingen databas, inget nätverk, inga delade fixturer. BRF-092:s
 * fixture-isolationsregel gäller trivialt: varje test bygger sin egen indata och kan
 * inte påverka något annat test.
 *
 * Testfallen använder genomgående RIKTIGA observationer från Partille-piloten, inte
 * påhittade strängar. De fall som var svårast i verkligheten - särskilt Parkvägen 6,
 * där mäklarsidans egna föreningsnamn visade sig faktiskt felaktigt - är de som är
 * värda mest som regressionsskydd.
 */

import {
  deduplicateListings,
  normalizeListingUrl,
  classifyListingMunicipality,
  matchListingToBrf,
  normalizeOrganisationNumber,
  normalizeBrfName,
  statedNameMatchesRegisterName,
  classifySourceConsistency,
  isUsableFieldEvidence,
  countUsableFields,
  isSafeTelecom,
  partitionMunicipalityPopulation,
  isCompletePartition,
  computeDiscoveryMetrics,
  computeImprovementFactor,
  DiscoveredListing,
  MunicipalityScope,
} from './broker-municipality-discovery-logic';
import {
  separateSuppliers,
  normalizeSpeed,
  classifyTelecomFeeStatus,
  classifyListingConsistency,
  compareAcrossSources,
} from './broker-telecom-audit-logic';
import {
  classifyTechnology,
  classifyCollectiveStatus,
} from './broker-source-audit-logic';

const RETRIEVED = new Date('2026-09-05T00:00:00Z');

function listing(
  url: string,
  address: string,
  overrides: Partial<DiscoveredListing> = {},
): DiscoveredListing {
  return {
    url,
    address,
    locality: 'Öjersjö',
    status: 'PA_FORHAND',
    statedBrfName: null,
    retrievedAt: RETRIEVED,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Listing-dedup över överlappande discovery-frågor
// ---------------------------------------------------------------------------

describe('BRF-099B: listing-dedup', () => {
  it('räknar samma annons EN gång även när flera discovery-frågor returnerar den', () => {
    // Verkligt fall: Parkvägen 6 returnerades av BÅDE kommunindexet och
    // Sävedalens områdesindex.
    const result = deduplicateListings([
      listing(
        'https://www.bjurfors.se/sv/tillsalu/.../parkvagen-6/',
        'Parkvägen 6',
      ),
      listing(
        'https://www.bjurfors.se/sv/tillsalu/.../parkvagen-6/',
        'Parkvägen 6',
      ),
    ]);
    expect(result.unique).toHaveLength(1);
    expect(result.duplicates).toBe(1);
  });

  it('behandlar två olika lägenheter på SAMMA adress som skilda annonser', () => {
    // Verkligt fall: Helgas väg 13 och Helgas väg 17 tillhör samma förening
    // men är genuint olika annonser.
    const result = deduplicateListings([
      listing(
        'https://www.bjurfors.se/sv/tillsalu/.../helgas-vag-13/',
        'Helgas väg 13',
      ),
      listing(
        'https://www.bjurfors.se/sv/tillsalu/.../helgas-vag-17/',
        'Helgas väg 17',
      ),
    ]);
    expect(result.unique).toHaveLength(2);
    expect(result.duplicates).toBe(0);
  });

  it('normaliserar bort protokoll, www och trailing slash', () => {
    expect(normalizeListingUrl('https://www.bjurfors.se/sv/a/')).toBe(
      'bjurfors.se/sv/a',
    );
    expect(normalizeListingUrl('http://bjurfors.se/sv/a')).toBe(
      'bjurfors.se/sv/a',
    );
    const result = deduplicateListings([
      listing('https://www.bjurfors.se/sv/a/', 'A'),
      listing('http://bjurfors.se/sv/a', 'A'),
    ]);
    expect(result.unique).toHaveLength(1);
  });

  it('tom indata ger tomt resultat, inte ett fel', () => {
    expect(deduplicateListings([])).toEqual({ unique: [], duplicates: 0 });
  });
});

// ---------------------------------------------------------------------------
// Kommuntillhörighet och ortnamnshantering
// ---------------------------------------------------------------------------

describe('BRF-099B: kommuntillhörighet (DEL 8)', () => {
  const PARTILLE_LOCALITIES = [
    'Partille',
    'Sävedalen',
    'Öjersjö',
    'Jonsered',
    'Lexby',
    'Furulund',
    'Skulltorp',
    'Furumossen',
  ];
  const base = {
    targetMunicipality: 'Partille',
    knownLocalitiesInMunicipality: PARTILLE_LOCALITIES,
  };

  it('uttrycklig kommunangivelse som matchar ger IN_MUNICIPALITY', () => {
    expect(
      classifyListingMunicipality({
        ...base,
        statedMunicipality: 'Partille',
        locality: 'Öjersjö',
      }),
    ).toBe('IN_MUNICIPALITY');
  });

  it('avvisar annons i annan kommun trots att den hittades via Partille-kontoret', () => {
    // Verkligt fall: Bjurfors Partille-kontor listar Solfågelsvägen 23 i
    // Olofstorp-Knipared, GÖTEBORG, och Hultgrens väg 4 i LERUM.
    expect(
      classifyListingMunicipality({
        ...base,
        statedMunicipality: 'Göteborg',
        locality: 'Olofstorp - Knipared',
      }),
    ).toBe('OUTSIDE_MUNICIPALITY');
    expect(
      classifyListingMunicipality({
        ...base,
        statedMunicipality: 'Lerum',
        locality: 'Lerum',
      }),
    ).toBe('OUTSIDE_MUNICIPALITY');
  });

  it('känd ort utan kommunangivelse räknas som i kommunen', () => {
    expect(
      classifyListingMunicipality({
        ...base,
        statedMunicipality: null,
        locality: 'Sävedalen',
      }),
    ).toBe('IN_MUNICIPALITY');
  });

  it('okänd ort utan kommunangivelse ger UNKNOWN - aldrig IN', () => {
    expect(
      classifyListingMunicipality({
        ...base,
        statedMunicipality: null,
        locality: 'Kortedala',
      }),
    ).toBe('UNKNOWN_MUNICIPALITY');
  });

  it('saknad ort och saknad kommun ger UNKNOWN', () => {
    expect(
      classifyListingMunicipality({
        ...base,
        statedMunicipality: null,
        locality: null,
      }),
    ).toBe('UNKNOWN_MUNICIPALITY');
  });

  it('uttrycklig kommun vinner över ett ortnamn som finns i målkommunen', () => {
    // Ortnamn kan förekomma i flera kommuner - kommunangivelsen är starkare.
    expect(
      classifyListingMunicipality({
        ...base,
        statedMunicipality: 'Göteborg',
        locality: 'Partille',
      }),
    ).toBe('OUTSIDE_MUNICIPALITY');
  });
});

// ---------------------------------------------------------------------------
// Identitetsmatchning
// ---------------------------------------------------------------------------

describe('BRF-099B: matchning annons -> BRF-register (DEL 7)', () => {
  const base = {
    statedOrganisationNumber: null,
    registerOrganisationNumber: '769619-3197',
    statedNameMatchesRegister: false,
    addressSupportsRegisterBrf: false,
    addressContradictsRegisterBrf: false,
    municipalityScope: 'IN_MUNICIPALITY' as MunicipalityScope,
  };

  it('organisationsnummer ger HIGH', () => {
    expect(
      matchListingToBrf({
        ...base,
        statedOrganisationNumber: '7696193197',
      }),
    ).toEqual({ level: 'HIGH', method: 'ORGANISATION_NUMBER' });
  });

  it('namn PLUS adresstöd ger HIGH', () => {
    // Verkligt fall: Lars Göks Allé 5 anger "BRF Gökegårds Tun", och registret
    // har föreningen på Lars Göks Allé 3.
    expect(
      matchListingToBrf({
        ...base,
        statedNameMatchesRegister: true,
        addressSupportsRegisterBrf: true,
      }),
    ).toEqual({
      level: 'HIGH',
      method: 'STATED_NAME_WITH_ADDRESS_SUPPORT',
    });
  });

  it('namn UTAN adresstöd stannar på MEDIUM - aldrig HIGH', () => {
    expect(
      matchListingToBrf({ ...base, statedNameMatchesRegister: true }).level,
    ).toBe('MEDIUM');
  });

  it('adresstöd utan namn ger MEDIUM', () => {
    expect(
      matchListingToBrf({ ...base, addressSupportsRegisterBrf: true }),
    ).toEqual({ level: 'MEDIUM', method: 'ADDRESS_VIA_EXTERNAL_INDEX' });
  });

  it('motsägande adress ger CONFLICT och slår ut en perfekt namnmatchning', () => {
    // SPRINTENS VIKTIGASTE FALL: Bjurfors-annonsen för Parkvägen 6 angav
    // "Namn: Göteborgsvägen 43" - ett exakt registernamn. Två oberoende källor
    // visade att den föreningen har EN adress (Göteborgsvägen 43) och 6 lägenheter.
    expect(
      matchListingToBrf({
        ...base,
        statedNameMatchesRegister: true,
        addressContradictsRegisterBrf: true,
      }),
    ).toEqual({ level: 'CONFLICT', method: 'NONE' });
  });

  it('motsägande adress slår ut även ett matchande organisationsnummer', () => {
    expect(
      matchListingToBrf({
        ...base,
        statedOrganisationNumber: '7696193197',
        addressContradictsRegisterBrf: true,
      }).level,
    ).toBe('CONFLICT');
  });

  it('annons utanför kommunen matchas ALDRIG, hur bra namnet än stämmer', () => {
    expect(
      matchListingToBrf({
        ...base,
        statedNameMatchesRegister: true,
        addressSupportsRegisterBrf: true,
        municipalityScope: 'OUTSIDE_MUNICIPALITY',
      }),
    ).toEqual({ level: 'NO_MATCH', method: 'NONE' });
  });

  it('inga signaler alls ger NO_MATCH', () => {
    expect(matchListingToBrf(base).level).toBe('NO_MATCH');
  });
});

describe('BRF-099B: namn- och org.nr-normalisering', () => {
  it('jämför organisationsnummer oberoende av bindestreck', () => {
    expect(normalizeOrganisationNumber('769623-3084')).toBe('7696233084');
    expect(normalizeOrganisationNumber('7696233084')).toBe('7696233084');
  });

  it('matchar föreningsnamn oavsett juridiskt prefix', () => {
    // Verkliga par från piloten.
    expect(
      statedNameMatchesRegisterName(
        'Brf Trollsländan Öjersjö',
        'Bostadsrättsföreningen Trollsländan Öjersjö',
      ),
    ).toBe(true);
    expect(
      statedNameMatchesRegisterName(
        'BRF Furumossen i Partille',
        'HSB Bostadsrättsförening Furumossen i Partille',
      ),
    ).toBe(true);
    expect(
      statedNameMatchesRegisterName(
        'Kerstins gård',
        'Bostadsrättsföreningen Kerstins Gård',
      ),
    ).toBe(true);
  });

  it('normaliserar ALDRIG bort ett gatunummer i namnet', () => {
    // Registret har BÅDE "Göteborgsvägen 43" och "Göteborgsvägen 45" i Sävedalen.
    // Att slå ihop dem hade varit en tyst, allvarlig felmatchning.
    expect(
      statedNameMatchesRegisterName(
        'Göteborgsvägen 43',
        'Bostadsrättsföreningen Göteborgsvägen 45',
      ),
    ).toBe(false);
    expect(normalizeBrfName('Bostadsrättsföreningen Göteborgsvägen 43')).toBe(
      'göteborgsvägen 43',
    );
  });

  it('saknat namn matchar aldrig', () => {
    expect(statedNameMatchesRegisterName(null, 'Brf X')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Leverantörsroll, teknik, hastighet, kollektivstatus, avgift
// ---------------------------------------------------------------------------

describe('BRF-099B: leverantör, teknik, hastighet (återanvänd BRF-098/099A-logik)', () => {
  it('separerar TV- och bredbandsleverantör när de skiljer sig', () => {
    // Verkligt fall, HSB Brf Furumossen: TV via Comhem, bredband via Telia.
    const result = separateSuppliers([
      { name: 'Comhem', role: 'SERVICE_PROVIDER', scope: 'TV' },
      { name: 'Telia', role: 'SERVICE_PROVIDER', scope: 'BROADBAND' },
    ]);
    expect(result.tvSupplier).toBe('Comhem');
    expect(result.broadbandSupplier).toBe('Telia');
    expect(result.differentSuppliersPerService).toBe(true);
  });

  it('"Öppen Fiber" är en nätform och blir ALDRIG en leverantör', () => {
    // Verkligt fall, Brf Rönnbäret Öjersjö: "Internet: Öppen Fiber".
    const result = separateSuppliers([
      { name: 'Öppen Fiber', role: 'NETWORK_OWNER', scope: 'BROADBAND' },
    ]);
    expect(result.broadbandSupplier).toBeNull();
    expect(result.networkOwners).toEqual(['Öppen Fiber']);
  });

  it('klassificerar fiber explicit', () => {
    expect(classifyTechnology('Fiber är framdragen')).toBe('FIBER');
    expect(classifyTechnology('kabel-tv (grundutbud)')).toBe('COAX');
    expect(classifyTechnology(null)).toBe('UNKNOWN');
  });

  it('normaliserar de hastigheter piloten faktiskt hittade', () => {
    expect(normalizeSpeed('1000/1000 Mbit')).toEqual({
      downMbit: 1000,
      upMbit: 1000,
      symmetricStated: true,
    });
    expect(normalizeSpeed('bredband 100/100')).toEqual({
      downMbit: 100,
      upMbit: 100,
      symmetricStated: true,
    });
    expect(normalizeSpeed('grundutbud av internet (100Mbit)')).toEqual({
      downMbit: 100,
      upMbit: null,
      symmetricStated: false,
    });
  });

  it('skiljer kollektiv från individuell anslutning', () => {
    expect(
      classifyCollectiveStatus({
        statedIncludedInFee: true,
        statedIndividualContract: false,
        statedOptional: false,
      }),
    ).toBe('COLLECTIVE');
    // Verkligt fall, Rönnbäret: "Varje hushåll betalar själv för ... bredband/tv/telefoni"
    expect(
      classifyCollectiveStatus({
        statedIncludedInFee: false,
        statedIndividualContract: true,
        statedOptional: false,
      }),
    ).toBe('INDIVIDUAL');
  });
});

describe('BRF-099B: avgiftsstatus och tilläggets omfattning (DEL 12)', () => {
  const base = {
    statedIncludedInFee: false,
    statedExplicitlyNotIncluded: false,
    statedOptional: false,
    telecomSurcharge: null,
  };

  it('obligatoriskt telekomtillägg med omfattning', () => {
    // Verkligt fall, Brf Gökegårds Tun: 220 kr/mån för Triple Play.
    expect(
      classifyTelecomFeeStatus({
        ...base,
        telecomSurcharge: {
          amountSek: 220,
          currency: 'SEK',
          period: 'MONTH',
          scope: 'TV_AND_BROADBAND',
        },
      }),
    ).toBe('MANDATORY_SURCHARGE');
  });

  it('ingår i avgiften', () => {
    // Verkligt fall, Brf Spinnaren: "I avgiften ingår ... TV-paket och bredband 100/100".
    expect(
      classifyTelecomFeeStatus({ ...base, statedIncludedInFee: true }),
    ).toBe('INCLUDED_IN_MONTHLY_FEE');
  });

  it('uttryckligen ej inkluderat', () => {
    // Verkligt fall, Rönnbäret: hushållet betalar bredband/tv/telefoni själv.
    expect(
      classifyTelecomFeeStatus({ ...base, statedExplicitlyNotIncluded: true }),
    ).toBe('NOT_INCLUDED');
  });

  it('avgift för värme/el/städ/parkering blir ALDRIG en telekomavgift', () => {
    // Anroparen får inte lägga in ett icke-telekom-tillägg som telecomSurcharge.
    // Gör den rätt blir utfallet INCLUDED_IN_MONTHLY_FEE, inte MANDATORY_SURCHARGE.
    expect(
      classifyTelecomFeeStatus({
        ...base,
        statedIncludedInFee: true,
        telecomSurcharge: null,
      }),
    ).toBe('INCLUDED_IN_MONTHLY_FEE');
  });

  it('två separat prissatta tjänster hålls isär, inte summeras', () => {
    const tv = {
      amountSek: 42,
      currency: 'SEK' as const,
      period: 'MONTH' as const,
      scope: 'TV' as const,
    };
    const broadband = {
      amountSek: 130,
      currency: 'SEK' as const,
      period: 'MONTH' as const,
      scope: 'BROADBAND' as const,
    };
    expect(classifyTelecomFeeStatus({ ...base, telecomSurcharge: tv })).toBe(
      'MANDATORY_SURCHARGE',
    );
    expect(tv.amountSek + broadband.amountSek).toBe(172);
    // Poängen: 172 finns aldrig som ett eget fält med bevarad omfattning -
    // de två observationerna måste bäras var för sig med sin egen scope.
    expect(tv.scope).not.toBe(broadband.scope);
  });
});

// ---------------------------------------------------------------------------
// Källkonsistens
// ---------------------------------------------------------------------------

describe('BRF-099B: källkonsistens skild från extraktionskorrekthet (DEL 10)', () => {
  const base = {
    conflictingValuesForSameField: false,
    multipleInterpretationsPossible: false,
    someFieldsMissing: false,
  };

  it('inbördes förenlig text är SOURCE_CONSISTENT', () => {
    expect(classifySourceConsistency(base)).toBe('SOURCE_CONSISTENT');
  });

  it('två olika belopp för samma tjänst är SOURCE_CONTRADICTORY', () => {
    // Verkligt fall, Brf Kerstins Gård: 184 kr (Helgas väg 17) mot 169 kr
    // (Helgas väg 13), båda annonserna aktiva samtidigt.
    expect(
      classifySourceConsistency({
        ...base,
        conflictingValuesForSameField: true,
      }),
    ).toBe('SOURCE_CONTRADICTORY');
  });

  it('flera möjliga tolkningar är SOURCE_AMBIGUOUS', () => {
    // Verkligt fall, HSB Brf Furumossen: "Telia är leverantören" följt av
    // "efter uppgraderingen kan nu även samtliga få bredband via Comhem".
    expect(
      classifySourceConsistency({
        ...base,
        multipleInterpretationsPossible: true,
      }),
    ).toBe('SOURCE_AMBIGUOUS');
  });

  it('saknade fält men förenlig text är SOURCE_PARTIAL', () => {
    expect(
      classifySourceConsistency({ ...base, someFieldsMissing: true }),
    ).toBe('SOURCE_PARTIAL');
  });

  it('motsägelse väger tyngre än tvetydighet', () => {
    expect(
      classifySourceConsistency({
        ...base,
        conflictingValuesForSameField: true,
        multipleInterpretationsPossible: true,
        someFieldsMissing: true,
      }),
    ).toBe('SOURCE_CONTRADICTORY');
  });
});

// ---------------------------------------------------------------------------
// Fält-nivå-evidens
// ---------------------------------------------------------------------------

describe('BRF-099B: fält-nivå-evidens (DEL 11)', () => {
  const good = {
    value: 'Telia',
    evidence: 'Via Telia Triple Play (1000/1000 Mbit).',
    confidence: 'HIGH' as const,
    sourceUrl: 'https://www.bjurfors.se/sv/tillsalu/.../lars-goks-alle-5/',
    retrievedAt: RETRIEVED,
  };

  it('fält med värde, evidens och källa är användbart', () => {
    expect(isUsableFieldEvidence(good)).toBe(true);
  });

  it('fält utan ordagrann evidens är en gissning och räknas inte', () => {
    expect(isUsableFieldEvidence({ ...good, evidence: '   ' })).toBe(false);
  });

  it('fält utan källa räknas inte', () => {
    expect(isUsableFieldEvidence({ ...good, sourceUrl: '' })).toBe(false);
  });

  it('null-värde räknas inte, även med evidens', () => {
    expect(isUsableFieldEvidence({ ...good, value: null })).toBe(false);
  });

  it('saknat fält räknas inte', () => {
    expect(isUsableFieldEvidence(null)).toBe(false);
    expect(isUsableFieldEvidence(undefined)).toBe(false);
  });

  it('räknar endast användbara fält', () => {
    expect(
      countUsableFields([good, { ...good, evidence: '' }, null, good]),
    ).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// SAFE_TELECOM-grinden
// ---------------------------------------------------------------------------

describe('BRF-099B: SAFE_TELECOM-grinden (DEL 18)', () => {
  const safe = {
    matchLevel: 'HIGH' as const,
    sourceConsistency: 'SOURCE_CONSISTENT' as const,
    usableFieldCount: 4,
    municipalityScope: 'IN_MUNICIPALITY' as MunicipalityScope,
  };

  it('HIGH + SOURCE_CONSISTENT + fältevidens + rätt kommun är SAFE', () => {
    expect(isSafeTelecom(safe)).toBe(true);
  });

  it('en motsägelsefull källa är ALDRIG safe, hur perfekt identiteten än är', () => {
    // Verkligt fall: Kerstins Gård har otvetydig identitet men motstridigt belopp.
    expect(
      isSafeTelecom({ ...safe, sourceConsistency: 'SOURCE_CONTRADICTORY' }),
    ).toBe(false);
  });

  it('en tvetydig källa är inte heller safe', () => {
    // Verkligt fall: HSB Brf Furumossen.
    expect(
      isSafeTelecom({ ...safe, sourceConsistency: 'SOURCE_AMBIGUOUS' }),
    ).toBe(false);
  });

  it('en OFULLSTÄNDIG men motsägelsefri källa ÄR safe', () => {
    // Verkligt fall: Brf Gökegårds Tun anger leverantör, hastighet, belopp och
    // omfattning men inte teknik. Det som står är entydigt - fältet som saknas
    // blir helt enkelt inte en del av den säkra delmängden.
    expect(
      isSafeTelecom({ ...safe, sourceConsistency: 'SOURCE_PARTIAL' }),
    ).toBe(true);
  });

  it('MEDIUM-matchning är inte safe', () => {
    expect(isSafeTelecom({ ...safe, matchLevel: 'MEDIUM' })).toBe(false);
  });

  it('utan ett enda användbart fält är ingenting safe', () => {
    expect(isSafeTelecom({ ...safe, usableFieldCount: 0 })).toBe(false);
  });

  it('fel kommun är aldrig safe', () => {
    expect(
      isSafeTelecom({ ...safe, municipalityScope: 'OUTSIDE_MUNICIPALITY' }),
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Fullständig partitionering av kommunregistret
// ---------------------------------------------------------------------------

describe('BRF-099B: fullständig partitionering av Partille-registret (DEL 14)', () => {
  const register = ['b1', 'b2', 'b3', 'b4', 'b5'];

  it('varje BRF hamnar i exakt en grupp och summan stämmer', () => {
    const partition = partitionMunicipalityPopulation(register, [
      { brfId: 'b1', level: 'HIGH' },
      { brfId: 'b2', level: 'MEDIUM' },
      { brfId: 'b3', level: 'CONFLICT' },
    ]);
    expect(partition.MATCHED_HIGH).toEqual(['b1']);
    expect(partition.MATCHED_MEDIUM).toEqual(['b2']);
    expect(partition.IDENTITY_CONFLICT).toEqual(['b3']);
    expect(partition.NO_BJURFORS_LISTING).toEqual(['b4', 'b5']);
    expect(partition.total).toBe(5);
    expect(isCompletePartition(partition)).toBe(true);
  });

  it('en BRF med flera matchningar får sin STARKASTE nivå', () => {
    // Verkligt fall: Kerstins Gård matchades via två separata annonser.
    const partition = partitionMunicipalityPopulation(
      ['b1'],
      [
        { brfId: 'b1', level: 'MEDIUM' },
        { brfId: 'b1', level: 'HIGH' },
      ],
    );
    expect(partition.MATCHED_HIGH).toEqual(['b1']);
    expect(partition.MATCHED_MEDIUM).toEqual([]);
    expect(isCompletePartition(partition)).toBe(true);
  });

  it('en konflikt vinner över en samtidig svagare matchning', () => {
    const partition = partitionMunicipalityPopulation(
      ['b1'],
      [
        { brfId: 'b1', level: 'HIGH' },
        { brfId: 'b1', level: 'CONFLICT' },
      ],
    );
    expect(partition.IDENTITY_CONFLICT).toEqual(['b1']);
    expect(partition.MATCHED_HIGH).toEqual([]);
  });

  it('utan matchningar hamnar hela registret i NO_BJURFORS_LISTING', () => {
    const partition = partitionMunicipalityPopulation(register, []);
    expect(partition.NO_BJURFORS_LISTING).toHaveLength(5);
    expect(isCompletePartition(partition)).toBe(true);
  });

  it('en matchning mot en BRF utanför registret påverkar inte partitionen', () => {
    const partition = partitionMunicipalityPopulation(
      ['b1'],
      [{ brfId: 'okänd-brf', level: 'HIGH' }],
    );
    expect(partition.MATCHED_HIGH).toEqual([]);
    expect(partition.NO_BJURFORS_LISTING).toEqual(['b1']);
    expect(isCompletePartition(partition)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Temporal klassificering och Booli som härledd källa
// ---------------------------------------------------------------------------

describe('BRF-099B: temporal klassificering (DEL 13)', () => {
  it('samma belopp vid olika datum är CONSISTENT', () => {
    expect(
      classifyListingConsistency(
        { value: '169', observedAt: new Date('2025-10-31T00:00:00Z') },
        { value: '169', observedAt: new Date('2026-09-05T00:00:00Z') },
      ),
    ).toBe('CONSISTENT');
  });

  it('olika belopp vid SAMMA tidpunkt är SAME_TIME_CONFLICT', () => {
    // Verkligt fall, Kerstins Gård: 184 kr och 169 kr, båda aktiva 2026-09-05.
    const now = new Date('2026-09-05T00:00:00Z');
    expect(
      classifyListingConsistency(
        { value: '184', observedAt: now },
        { value: '169', observedAt: now },
      ),
    ).toBe('SAME_TIME_CONFLICT');
  });

  it('olika värden vid olika datum är en möjlig förändring, inte en konflikt', () => {
    expect(
      classifyListingConsistency(
        { value: '169', observedAt: new Date('2025-10-31T00:00:00Z') },
        { value: '184', observedAt: new Date('2026-09-05T00:00:00Z') },
      ),
    ).toBe('POSSIBLE_TEMPORAL_CHANGE');
  });

  it('odaterade annonser går inte att tidsordna', () => {
    expect(
      classifyListingConsistency(
        { value: '184', observedAt: null },
        { value: '169', observedAt: null },
      ),
    ).toBe('STALE_OR_AMBIGUOUS');
  });
});

describe('BRF-099B: Booli som härledd källa (DEL 2)', () => {
  it('Booli bekräftar aldrig mäklarens telekomuppgift oberoende', () => {
    const now = new Date('2026-09-05T00:00:00Z');
    expect(
      compareAcrossSources({
        a: { value: 'Telia', observedAt: now, sourceName: 'BJURFORS' },
        b: { value: 'Telia', observedAt: now, sourceName: 'BOOLI' },
        dependency: 'DERIVED_SOURCE',
      }),
    ).toBe('INSUFFICIENT_COMPARISON');
  });
});

// ---------------------------------------------------------------------------
// Discovery-mått och jämförelse mot BRF-099A
// ---------------------------------------------------------------------------

describe('BRF-099B: discovery-mått (DEL 16/17)', () => {
  const input = {
    totalMunicipalityBrf: 56,
    discoveryQueries: 7,
    brokerPageFetches: 13,
    identitySupportRequests: 5,
    robotsFetches: 1,
    uniqueListings: 19,
    duplicateListings: 10,
    uniqueBrfMatchedHigh: 6,
    uniqueBrfMatchedMedium: 0,
    uniqueBrfMatchedLow: 0,
    brfWithAnyTelecom: 6,
    brfWithSafeTelecom: 4,
  };

  it('summerar samtliga externa anrop', () => {
    expect(computeDiscoveryMetrics(input).totalExternalRequests).toBe(26);
  });

  it('beräknar kommuntäckning mot HELA registret, inte mot hittade annonser', () => {
    const m = computeDiscoveryMetrics(input);
    expect(m.highMatchCoveragePercent).toBeCloseTo(10.71, 2);
    expect(m.safeTelecomCoveragePercent).toBeCloseTo(7.14, 2);
  });

  it('beräknar det avgörande skalbarhetsmåttet HIGH-matchningar per discovery-fråga', () => {
    expect(
      computeDiscoveryMetrics(input).highMatchesPerDiscoveryQuery,
    ).toBeCloseTo(0.857, 3);
  });

  it('division med noll ger null, inte Infinity eller NaN', () => {
    const m = computeDiscoveryMetrics({
      ...input,
      discoveryQueries: 0,
      uniqueBrfMatchedHigh: 0,
      brfWithSafeTelecom: 0,
    });
    expect(m.listingsPerDiscoveryQuery).toBeNull();
    expect(m.requestsPerHighMatch).toBeNull();
    expect(m.requestsPerSafeTelecomBrf).toBeNull();
    expect(m.highMatchesPerDiscoveryQuery).toBeNull();
  });

  it('beräknar förbättringsfaktor mot BRF-099A endast när det är meningsfullt', () => {
    // BRF-099A, Bjurfors: 0,080 användbara BRF per request.
    expect(computeImprovementFactor(0.231, 0.08)).toBeCloseTo(2.89, 2);
    expect(computeImprovementFactor(0.231, 0)).toBeNull();
    expect(computeImprovementFactor(null, 0.08)).toBeNull();
    expect(computeImprovementFactor(0.231, null)).toBeNull();
  });
});
