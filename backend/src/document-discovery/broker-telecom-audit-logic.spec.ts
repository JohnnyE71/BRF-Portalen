/**
 * BRF-099A: regressionstester för den rena telekom-auditlogiken.
 *
 * Rena enhetstester - ingen databas, inget nätverk, inga delade fixturer.
 * BRF-092:s fixture-isolationsregel gäller därmed trivialt (varje test bygger
 * sin egen indata och kan inte påverka något annat test), och BRF-062A:s
 * regel om delad, växande databas är inte tillämplig.
 *
 * Testfallen är i flera fall RIKTIGA citat från de mäklarsidor som faktiskt
 * hämtades under piloten, inte påhittade strängar - de fall som var svårast i
 * verkligheten är de som är värda mest som regressionsskydd.
 */

import {
  classifyTelecomIdentity,
  isIdentityDowngrade,
  separateSuppliers,
  normalizeSpeed,
  classifyTelecomFeeStatus,
  mayDeriveAssociationCostFromMemberSurcharge,
  classifyCurrentness,
  detectCopyForwardRisk,
  classifyListingConsistency,
  compareAcrossSources,
  compareWithPortal,
  isAcceptedProductionQuality,
  computePrecision,
  computeUniqueBrfYield,
  computeValuePerRequest,
  recommendConnector,
  SupplierObservation,
  ReviewedFinding,
} from './broker-telecom-audit-logic';
import { classifyDocumentOpportunity } from './broker-source-audit-logic';

// ---------------------------------------------------------------------------
// DEL 52 — identitet
// ---------------------------------------------------------------------------

describe('BRF-099A DEL 52: identitet', () => {
  const base = {
    exactNameOnPage: false,
    addressConfirmedByExternalIndex: false,
    areaOnlyMatch: false,
    municipalityMatch: false,
    conflictingAssociationOnPage: false,
  };

  it('föreningsnamn på den hämtade sidan ger HIGH via NAME_ON_LISTING_PAGE', () => {
    // Verkligt fall: Bjurfors angav "Namn: BRF Masthugget" på objektsidan.
    expect(
      classifyTelecomIdentity({
        ...base,
        exactNameOnPage: true,
        municipalityMatch: true,
      }),
    ).toEqual({ confidence: 'IDENTITY_HIGH', method: 'NAME_ON_LISTING_PAGE' });
  });

  it('adress bekräftad via externt index ger HIGH men med annan metod', () => {
    // Verkligt fall: Bergskroken 8 saknade namn på mäklarsidan, men Booli
    // attesterar oberoende att adressen tillhör BRF Bomullsbalen.
    expect(
      classifyTelecomIdentity({
        ...base,
        addressConfirmedByExternalIndex: true,
        municipalityMatch: true,
      }),
    ).toEqual({
      confidence: 'IDENTITY_HIGH',
      method: 'ADDRESS_VIA_EXTERNAL_INDEX',
    });
  });

  it('samma/liknande BRF-namn men fel adress blir aldrig HIGH', () => {
    // Verkligt fall: "Brf Skokloster Sjutton" söktes, "Brf Skokloster 5" hittades.
    expect(
      classifyTelecomIdentity({
        ...base,
        areaOnlyMatch: true,
        municipalityMatch: true,
      }).confidence,
    ).toBe('IDENTITY_MEDIUM');
  });

  it('endast kommunmatchning är LOW - aldrig mer', () => {
    expect(
      classifyTelecomIdentity({ ...base, municipalityMatch: true }).confidence,
    ).toBe('IDENTITY_LOW');
  });

  it('kommun-mismatch utan andra signaler är LOW', () => {
    expect(classifyTelecomIdentity(base).confidence).toBe('IDENTITY_LOW');
  });

  it('en annan förening angiven på sidan ger CONFLICT och slår ut namnmatchning', () => {
    expect(
      classifyTelecomIdentity({
        ...base,
        exactNameOnPage: true,
        conflictingAssociationOnPage: true,
      }),
    ).toEqual({ confidence: 'IDENTITY_CONFLICT', method: 'NONE' });
  });

  it('mäter nedgradering, men inte uppgradering', () => {
    expect(isIdentityDowngrade('IDENTITY_HIGH', 'IDENTITY_MEDIUM')).toBe(true);
    expect(isIdentityDowngrade('IDENTITY_HIGH', 'IDENTITY_CONFLICT')).toBe(
      true,
    );
    expect(isIdentityDowngrade('IDENTITY_MEDIUM', 'IDENTITY_HIGH')).toBe(false);
    expect(isIdentityDowngrade('IDENTITY_HIGH', 'IDENTITY_HIGH')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// DEL 53 — leverantör
// ---------------------------------------------------------------------------

describe('BRF-099A DEL 53: leverantör', () => {
  it('separerar explicit TV- och bredbandsleverantör', () => {
    // Verkligt citat: "Kabel-TV via Allente basic, bredband via Bahnhof 1000/1000 Mbit"
    const obs: SupplierObservation[] = [
      { name: 'Allente', role: 'SERVICE_PROVIDER', scope: 'TV' },
      { name: 'Bahnhof', role: 'SERVICE_PROVIDER', scope: 'BROADBAND' },
    ];
    const result = separateSuppliers(obs);
    expect(result.tvSupplier).toBe('Allente');
    expect(result.broadbandSupplier).toBe('Bahnhof');
    expect(result.differentSuppliersPerService).toBe(true);
  });

  it('samma leverantör för båda tjänsterna får representeras som båda', () => {
    // Verkligt citat: "gruppavtal för TV och bredband hos Tele2"
    const result = separateSuppliers([
      { name: 'Tele2', role: 'SERVICE_PROVIDER', scope: 'TV_AND_BROADBAND' },
    ]);
    expect(result.tvSupplier).toBe('Tele2');
    expect(result.broadbandSupplier).toBe('Tele2');
    expect(result.differentSuppliersPerService).toBe(false);
  });

  it('nätägare hamnar ALDRIG i ett tjänsteleverantörsfält', () => {
    // Verkligt citat: "Ansluten till kabelnät Telia." - Telia är nätet, inte leverantören.
    const result = separateSuppliers([
      { name: 'Telia', role: 'NETWORK_OWNER', scope: 'UNKNOWN_SCOPE' },
    ]);
    expect(result.tvSupplier).toBeNull();
    expect(result.broadbandSupplier).toBeNull();
    expect(result.networkOwners).toEqual(['Telia']);
  });

  it('kommunikationsoperatör hamnar ALDRIG i ett tjänsteleverantörsfält', () => {
    // Verkligt fall: "bredband via Bredband2 via IP-Only" - IP-Only är KO.
    const result = separateSuppliers([
      { name: 'Bredband2', role: 'SERVICE_PROVIDER', scope: 'BROADBAND' },
      { name: 'IP-Only', role: 'COMMUNICATION_OPERATOR', scope: 'BROADBAND' },
    ]);
    expect(result.broadbandSupplier).toBe('Bredband2');
    expect(result.communicationOperators).toEqual(['IP-Only']);
    expect(result.networkOwners).toEqual([]);
  });

  it('inga observationer ger okänd leverantör, inte en gissning', () => {
    // "fiber finns" -> teknik känd, leverantör okänd.
    const result = separateSuppliers([]);
    expect(result.tvSupplier).toBeNull();
    expect(result.broadbandSupplier).toBeNull();
    expect(result.differentSuppliersPerService).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// DEL 56 — hastighet
// ---------------------------------------------------------------------------

describe('BRF-099A DEL 56: hastighet', () => {
  it.each([
    ['100/100', 100, 100],
    ['250/250 Mbit/s', 250, 250],
    ['500/500', 500, 500],
    ['1000/1000 Mbit', 1000, 1000],
  ])('parsar %s', (text, down, up) => {
    expect(normalizeSpeed(text)).toEqual({
      downMbit: down,
      upMbit: up,
      symmetricStated: true,
    });
  });

  it('normaliserar 1 Gbit/s till 1000 Mbit/s', () => {
    expect(normalizeSpeed('1 Gbit/s').downMbit).toBe(1000);
    expect(normalizeSpeed('1/1 Gbit')).toEqual({
      downMbit: 1000,
      upMbit: 1000,
      symmetricStated: true,
    });
  });

  it('gissar ALDRIG uppladdning när bara nedladdning anges', () => {
    expect(normalizeSpeed('bredband 1000 Mbit')).toEqual({
      downMbit: 1000,
      upMbit: null,
      symmetricStated: false,
    });
  });

  it('ett ensamt tal utan enhet är ingen hastighet', () => {
    // "obligatoriskt tillägg om 91 kr/mån" får aldrig bli 91 Mbit.
    expect(normalizeSpeed('91')).toEqual({
      downMbit: null,
      upMbit: null,
      symmetricStated: false,
    });
  });

  it('saknad text ger okänd hastighet', () => {
    expect(normalizeSpeed(null).downMbit).toBeNull();
    expect(normalizeSpeed(undefined).downMbit).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// DEL 55 — avtalstyp och avgift
// ---------------------------------------------------------------------------

describe('BRF-099A DEL 55: avgiftsstatus', () => {
  const base = {
    statedIncludedInFee: false,
    statedExplicitlyNotIncluded: false,
    statedOptional: false,
    telecomSurcharge: null,
  };

  it('ingår i avgiften', () => {
    expect(
      classifyTelecomFeeStatus({ ...base, statedIncludedInFee: true }),
    ).toBe('INCLUDED_IN_MONTHLY_FEE');
  });

  it('obligatoriskt telekomtillägg vinner över "ingår i avgiften"', () => {
    // Verkligt citat: avgiften inkluderar kabel-tv MEN gruppavtalet läggs på som tillägg.
    expect(
      classifyTelecomFeeStatus({
        ...base,
        statedIncludedInFee: true,
        telecomSurcharge: {
          amountSek: 91,
          currency: 'SEK',
          period: 'MONTH',
          scope: 'TV_AND_BROADBAND',
        },
      }),
    ).toBe('MANDATORY_SURCHARGE');
  });

  it('tillval', () => {
    expect(classifyTelecomFeeStatus({ ...base, statedOptional: true })).toBe(
      'OPTIONAL_COST',
    );
  });

  it('uttryckligen ej inkluderat', () => {
    expect(
      classifyTelecomFeeStatus({ ...base, statedExplicitlyNotIncluded: true }),
    ).toBe('NOT_INCLUDED');
  });

  it('inget sagt ger UNKNOWN', () => {
    expect(classifyTelecomFeeStatus(base)).toBe('UNKNOWN');
  });

  it('ett obligatoriskt tillägg för städ/värme/el är INTE ett telekomtillägg', () => {
    // Verkliga citat: "obligatoriskt tillägg om 68 kr/mån (städavgift)" och
    // "obligatoriskt tillägg om 589 kr/mån (värmeavgift)" stod båda i samma
    // stycke som en telekomformulering. Anroparen får inte lägga in dem som
    // telecomSurcharge - och gör den rätt blir utfallet INCLUDED, inte SURCHARGE.
    expect(
      classifyTelecomFeeStatus({
        ...base,
        statedIncludedInFee: true,
        telecomSurcharge: null,
      }),
    ).toBe('INCLUDED_IN_MONTHLY_FEE');
  });

  it('medlemmens tillägg får aldrig räknas om till föreningens kostnad', () => {
    expect(mayDeriveAssociationCostFromMemberSurcharge()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// DEL 57 — temporal semantik
// ---------------------------------------------------------------------------

describe('BRF-099A DEL 57: temporal semantik och aktualitet', () => {
  const observedAt = new Date('2026-09-05T00:00:00Z');
  const base = {
    listingState: 'UNKNOWN_LISTING_STATE' as const,
    explicitEffectiveFrom: null,
    explicitValidTo: null,
    observedAt,
    supersededByLaterEvidence: false,
  };

  it('uttryckligt, passerat ikraftträdandedatum ger CURRENT_CONFIRMED', () => {
    // Verkligt citat: "Gruppavtal ... började gälla från 2026-04-01".
    expect(
      classifyCurrentness({
        ...base,
        explicitEffectiveFrom: new Date('2026-04-01T00:00:00Z'),
      }),
    ).toBe('CURRENT_CONFIRMED');
  });

  it('aktiv annons utan uttryckligt datum är bara LIKELY_CURRENT', () => {
    expect(
      classifyCurrentness({ ...base, listingState: 'ACTIVE_LISTING' }),
    ).toBe('LIKELY_CURRENT');
  });

  it('historisk annons är HISTORICAL', () => {
    expect(
      classifyCurrentness({ ...base, listingState: 'HISTORICAL_LISTING' }),
    ).toBe('HISTORICAL');
  });

  it('senare motsägande evidens gör fyndet HISTORICAL även för en aktiv annons', () => {
    expect(
      classifyCurrentness({
        ...base,
        listingState: 'ACTIVE_LISTING',
        supersededByLaterEvidence: true,
      }),
    ).toBe('HISTORICAL');
  });

  it('observationstidpunkten blir ALDRIG ett validFrom', () => {
    // Ingen explicitEffectiveFrom -> aldrig CURRENT_CONFIRMED, oavsett observedAt.
    expect(classifyCurrentness(base)).toBe('UNKNOWN_CURRENTNESS');
    expect(
      classifyCurrentness({ ...base, listingState: 'ACTIVE_LISTING' }),
    ).not.toBe('CURRENT_CONFIRMED');
  });

  it('passerat slutdatum ger HISTORICAL', () => {
    expect(
      classifyCurrentness({
        ...base,
        listingState: 'ACTIVE_LISTING',
        explicitValidTo: new Date('2026-01-01T00:00:00Z'),
      }),
    ).toBe('HISTORICAL');
  });
});

describe('BRF-099A DEL 27/28: flera listings för samma BRF', () => {
  const d1 = new Date('2026-01-29T00:00:00Z');
  const d2 = new Date('2026-09-01T00:00:00Z');

  it('samma leverantör vid olika datum är CONSISTENT', () => {
    expect(
      classifyListingConsistency(
        { value: 'Tele2', observedAt: d1 },
        { value: 'Tele2', observedAt: d2 },
      ),
    ).toBe('CONSISTENT');
  });

  it('leverantörsbyte vid olika datum är POSSIBLE_TEMPORAL_CHANGE, inte konflikt', () => {
    expect(
      classifyListingConsistency(
        { value: 'ComHem', observedAt: d1 },
        { value: 'Tele2', observedAt: d2 },
      ),
    ).toBe('POSSIBLE_TEMPORAL_CHANGE');
  });

  it('olika värden vid SAMMA tidpunkt är SAME_TIME_CONFLICT', () => {
    expect(
      classifyListingConsistency(
        { value: 'ComHem', observedAt: d1 },
        { value: 'Tele2', observedAt: d1 },
      ),
    ).toBe('SAME_TIME_CONFLICT');
  });

  it('olika värden UTAN datum går inte att tidsordna - STALE_OR_AMBIGUOUS', () => {
    // Verkligt fall: två "På förhand"-listings för HSB Brf Tolered angav
    // basutbud via ComHem respektive Tele2, ingen av dem daterad.
    expect(
      classifyListingConsistency(
        { value: 'ComHem', observedAt: null },
        { value: 'Tele2', observedAt: null },
      ),
    ).toBe('STALE_OR_AMBIGUOUS');
  });

  it('ett saknat värde är COMPLEMENTARY, aldrig en konflikt', () => {
    expect(
      classifyListingConsistency(
        { value: null, observedAt: d1 },
        { value: 'Tele2', observedAt: d2 },
      ),
    ).toBe('COMPLEMENTARY');
  });
});

describe('BRF-099A DEL 29: copy-forward', () => {
  const base = {
    distinctBroadbandSuppliersInSameText: 1,
    conflictingSurchargeAmountsInSameText: false,
    contradictoryCollectiveStatementsInSameText: false,
    identicalTextAcrossDifferentYears: false,
  };

  it('utan signal klassificeras ingenting - ingen spekulation', () => {
    expect(detectCopyForwardRisk(base)).toBe('NO_SIGNAL');
  });

  it('flera bredbandsleverantörer i samma text är internt motsägelsefullt', () => {
    // Verkligt fall: Telenor, Bredbandsbolaget och ComHem-nät på EN sida.
    expect(
      detectCopyForwardRisk({
        ...base,
        distinctBroadbandSuppliersInSameText: 3,
      }),
    ).toBe('INTERNALLY_CONTRADICTORY');
  });

  it('två olika belopp för samma paket i samma text är internt motsägelsefullt', () => {
    // Verkligt fall: 140 kr/mån och 240 kr/mån för samma tjänstepaket.
    expect(
      detectCopyForwardRisk({
        ...base,
        conflictingSurchargeAmountsInSameText: true,
      }),
    ).toBe('INTERNALLY_CONTRADICTORY');
  });

  it('"ingår obligatoriskt" och "tecknas separat" om samma tjänst är motsägelsefullt', () => {
    expect(
      detectCopyForwardRisk({
        ...base,
        contradictoryCollectiveStatementsInSameText: true,
      }),
    ).toBe('INTERNALLY_CONTRADICTORY');
  });

  it('identisk text över olika år är POSSIBLE_COPY_FORWARD', () => {
    expect(
      detectCopyForwardRisk({
        ...base,
        identicalTextAcrossDifferentYears: true,
      }),
    ).toBe('POSSIBLE_COPY_FORWARD');
  });
});

// ---------------------------------------------------------------------------
// DEL 58 — cross-source
// ---------------------------------------------------------------------------

describe('BRF-099A DEL 58: cross-source', () => {
  const d1 = new Date('2026-01-01T00:00:00Z');
  const d2 = new Date('2026-06-01T00:00:00Z');

  it('samma faktum från två OBEROENDE källor är en riktig match', () => {
    expect(
      compareAcrossSources({
        a: { value: 'Tele2', observedAt: d1, sourceName: 'BJURFORS' },
        b: {
          value: 'Tele2',
          observedAt: d1,
          sourceName: 'SVENSK_FASTIGHETSFORMEDLING',
        },
        dependency: 'INDEPENDENT_SOURCE',
      }),
    ).toBe('CROSS_SOURCE_MATCH');
  });

  it('samma faktum från en HÄRLEDD källa är INGEN andra bekräftelse', () => {
    expect(
      compareAcrossSources({
        a: { value: 'Tele2', observedAt: d1, sourceName: 'BJURFORS' },
        b: { value: 'Tele2', observedAt: d1, sourceName: 'BOOLI' },
        dependency: 'DERIVED_SOURCE',
      }),
    ).toBe('INSUFFICIENT_COMPARISON');
  });

  it('en källa som saknar fältet ger INSUFFICIENT_COMPARISON, inte konflikt', () => {
    // Verkligt fall: svenskfasts sålda annonser saknar telekomtext helt.
    expect(
      compareAcrossSources({
        a: { value: 'Tele2', observedAt: d1, sourceName: 'BJURFORS' },
        b: {
          value: null,
          observedAt: d1,
          sourceName: 'SVENSK_FASTIGHETSFORMEDLING',
        },
        dependency: 'INDEPENDENT_SOURCE',
      }),
    ).toBe('INSUFFICIENT_COMPARISON');
  });

  it('olika värden vid olika tidpunkter är en temporal förändring', () => {
    expect(
      compareAcrossSources({
        a: { value: 'ComHem', observedAt: d1, sourceName: 'BJURFORS' },
        b: {
          value: 'Tele2',
          observedAt: d2,
          sourceName: 'SVENSK_FASTIGHETSFORMEDLING',
        },
        dependency: 'INDEPENDENT_SOURCE',
      }),
    ).toBe('CROSS_SOURCE_TEMPORAL_CHANGE');
  });

  it('olika värden vid samma tidpunkt från oberoende källor är en äkta konflikt', () => {
    expect(
      compareAcrossSources({
        a: { value: 'ComHem', observedAt: d1, sourceName: 'BJURFORS' },
        b: {
          value: 'Tele2',
          observedAt: d1,
          sourceName: 'SVENSK_FASTIGHETSFORMEDLING',
        },
        dependency: 'INDEPENDENT_SOURCE',
      }),
    ).toBe('CROSS_SOURCE_CONFLICT');
  });
});

// ---------------------------------------------------------------------------
// DEL 33 — portaljämförelse
// ---------------------------------------------------------------------------

describe('BRF-099A DEL 33: jämförelse mot portaldata', () => {
  const older = new Date('2024-01-01T00:00:00Z');
  const newer = new Date('2026-01-01T00:00:00Z');

  it('samma värde matchar portalen', () => {
    expect(
      compareWithPortal({
        portalValue: 'Tele2',
        portalObservedAt: older,
        brokerValue: 'Tele2',
        brokerObservedAt: newer,
      }),
    ).toBe('MATCHES_PORTAL');
  });

  it('portalen saknar värdet - broker kompletterar', () => {
    expect(
      compareWithPortal({
        portalValue: null,
        portalObservedAt: null,
        brokerValue: 'Tele2',
        brokerObservedAt: newer,
      }),
    ).toBe('COMPLEMENTS_PORTAL');
  });

  it('nyare broker-evidens rapporteras som möjligen nyare - inte som fel', () => {
    expect(
      compareWithPortal({
        portalValue: 'ComHem',
        portalObservedAt: older,
        brokerValue: 'Tele2',
        brokerObservedAt: newer,
      }),
    ).toBe('POSSIBLE_NEWER_THAN_PORTAL');
  });

  it('samma period men olika värde är en äkta konflikt', () => {
    expect(
      compareWithPortal({
        portalValue: 'ComHem',
        portalObservedAt: newer,
        brokerValue: 'Tele2',
        brokerObservedAt: newer,
      }),
    ).toBe('CONFLICTS_WITH_SAME_PERIOD');
  });

  it('utan tidpunkter går olika värden inte att ordna', () => {
    expect(
      compareWithPortal({
        portalValue: 'ComHem',
        portalObservedAt: null,
        brokerValue: 'Tele2',
        brokerObservedAt: null,
      }),
    ).toBe('NOT_COMPARABLE');
  });
});

// ---------------------------------------------------------------------------
// DEL 59 — provenance
// ---------------------------------------------------------------------------

describe('BRF-099A DEL 59: fält-nivå-provenance', () => {
  const complete = {
    value: 'Tele2',
    sourceName: 'BJURFORS',
    sourceUrl: 'https://www.bjurfors.se/sv/tillsalu/exempel/',
    retrievedAt: new Date('2026-09-05T00:00:00Z'),
    listingDate: null,
    evidenceText: 'gruppavtal för TV och bredband hos Tele2',
  };

  it('fullständig provenance accepteras', () => {
    expect(isAcceptedProductionQuality(complete)).toBe(true);
  });

  it.each([
    ['sourceName', { ...complete, sourceName: '' }],
    ['sourceUrl', { ...complete, sourceUrl: '' }],
    ['evidenceText', { ...complete, evidenceText: '' }],
  ])(
    'fynd utan %s accepteras inte som produktionskvalitet',
    (_field, evidence) => {
      expect(isAcceptedProductionQuality(evidence)).toBe(false);
    },
  );

  it('fynd utan retrievedAt accepteras inte', () => {
    const withoutDate = { ...complete, retrievedAt: undefined };
    expect(isAcceptedProductionQuality(withoutDate)).toBe(false);
  });

  it('saknad evidens accepteras inte', () => {
    expect(isAcceptedProductionQuality(null)).toBe(false);
    expect(isAcceptedProductionQuality(undefined)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// DEL 42 — precision
// ---------------------------------------------------------------------------

describe('BRF-099A DEL 42: precision', () => {
  const finding = (
    outcome: ReviewedFinding['outcome'],
    supplierReviewed: boolean,
    supplierCorrect?: boolean,
  ): ReviewedFinding => ({
    outcome,
    reviewedFields: {
      identity: true,
      supplier: supplierReviewed,
      technology: false,
      collectiveStatus: false,
      feeStatus: false,
      speed: false,
    },
    fieldOutcomes: {
      identity: outcome === 'CORRECT',
      supplier: supplierCorrect,
    },
  });

  it('ogranskade fält ingår ALDRIG i nämnaren', () => {
    const result = computePrecision([
      finding('CORRECT', false),
      finding('CORRECT', false),
    ]);
    expect(result.identityPrecision).toBe(1);
    // Inget leverantörsfält granskades -> null, inte 0 och inte 1.
    expect(result.supplierPrecision).toBeNull();
    expect(result.technologyPrecision).toBeNull();
  });

  it('PARTIAL räknas inte som korrekt på fyndnivå', () => {
    const result = computePrecision([
      finding('CORRECT', true, true),
      finding('PARTIAL', true, true),
    ]);
    expect(result.overallFindingPrecision).toBe(0.5);
    // ...men det granskade leverantörsfältet var korrekt i båda.
    expect(result.supplierPrecision).toBe(1);
  });

  it('UNVERIFIABLE räknas bort ur nämnaren helt', () => {
    const result = computePrecision([
      finding('CORRECT', false),
      finding('UNVERIFIABLE', false),
    ]);
    expect(result.overallFindingPrecision).toBe(1);
    expect(result.reviewedCount).toBe(2);
  });

  it('tom granskning ger null, inte 0', () => {
    const result = computePrecision([]);
    expect(result.overallFindingPrecision).toBeNull();
    expect(result.reviewedCount).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// DEL 45/46 — unik-BRF-yield och value per request
// ---------------------------------------------------------------------------

describe('BRF-099A DEL 45: unik-BRF-yield', () => {
  const row = (
    brfId: string,
    identityConfidence: ReturnType<
      typeof classifyTelecomIdentity
    >['confidence'],
    hasSupplier: boolean,
  ) => ({
    brfId,
    identityConfidence,
    hasSupplier,
    hasTechnology: false,
    hasCollectiveStatus: false,
    hasFeeStatus: false,
    hasSpeed: false,
    hasContractInfo: false,
  });

  it('samma BRF räknas EN gång även med flera listings', () => {
    const result = computeUniqueBrfYield([
      row('brf-1', 'IDENTITY_HIGH', true),
      row('brf-1', 'IDENTITY_HIGH', true),
      row('brf-1', 'IDENTITY_HIGH', true),
    ]);
    expect(result.uniqueBrfWithSupplier).toBe(1);
    expect(result.uniqueBrfWithAnyTelecom).toBe(1);
  });

  it('MEDIUM-identitet räknas inte i HIGH-statistiken men går att mäta separat', () => {
    const rows = [
      row('brf-1', 'IDENTITY_HIGH', true),
      row('brf-2', 'IDENTITY_MEDIUM', true),
    ];
    expect(computeUniqueBrfYield(rows).uniqueBrfWithSupplier).toBe(1);
    expect(
      computeUniqueBrfYield(rows, 'IDENTITY_MEDIUM').uniqueBrfWithSupplier,
    ).toBe(2);
  });

  it('LOW och CONFLICT räknas aldrig som verifierad telekomdata', () => {
    const result = computeUniqueBrfYield([
      row('brf-1', 'IDENTITY_LOW', true),
      row('brf-2', 'IDENTITY_CONFLICT', true),
    ]);
    expect(result.uniqueBrfWithAnyTelecom).toBe(0);
  });
});

describe('BRF-099A DEL 46: value per request', () => {
  it('räknar både sökningar och hämtningar som requests', () => {
    expect(
      computeValuePerRequest({
        usefulBrfCount: 5,
        usefulFieldCount: 20,
        searchCalls: 30,
        pageFetches: 20,
      }),
    ).toEqual({
      usefulBrfPerRequest: 0.1,
      usefulFieldsPerRequest: 0.4,
      searchCallsPerUsefulBrf: 6,
    });
  });

  it('division med noll ger null, inte Infinity eller NaN', () => {
    expect(
      computeValuePerRequest({
        usefulBrfCount: 0,
        usefulFieldCount: 0,
        searchCalls: 0,
        pageFetches: 0,
      }),
    ).toEqual({
      usefulBrfPerRequest: null,
      usefulFieldsPerRequest: null,
      searchCallsPerUsefulBrf: null,
    });
  });
});

// ---------------------------------------------------------------------------
// DEL 71/72 — connectorbeslut
// ---------------------------------------------------------------------------

describe('BRF-099A DEL 71/72: connectorbeslut', () => {
  const good = {
    access: 'ACCESSIBLE' as const,
    structuralStability: 'SEMI_STRUCTURED_STABLE' as const,
    overallPrecision: 0.95,
    uniqueHighIdentityBrfWithTelecom: 4,
    fullProvenance: true,
    usefulBrfPerRequest: 0.1,
  };

  it('en olasbar källa kan aldrig bli evidenskälla, hur bra den än ser ut i övrigt', () => {
    expect(
      recommendConnector({ ...good, access: 'TECHNICALLY_UNREADABLE' }),
    ).toBe('NOT_SUITABLE_FOR_AUTOMATION');
  });

  it('robots-blockering ger NOT_WORTH_IMPLEMENTING', () => {
    expect(recommendConnector({ ...good, access: 'ROBOTS_BLOCKED' })).toBe(
      'NOT_WORTH_IMPLEMENTING',
    );
  });

  it('noll HIGH-identitet med telekom ger DISCOVERY_ONLY', () => {
    expect(
      recommendConnector({ ...good, uniqueHighIdentityBrfWithTelecom: 0 }),
    ).toBe('DISCOVERY_ONLY');
  });

  it('ofullständig provenance ger RETEST, aldrig BUILD', () => {
    expect(recommendConnector({ ...good, fullProvenance: false })).toBe(
      'RETEST',
    );
  });

  it('låg precision ger RETEST', () => {
    expect(recommendConnector({ ...good, overallPrecision: 0.5 })).toBe(
      'RETEST',
    );
  });

  it('instabil struktur ger RETEST även vid hög precision', () => {
    expect(
      recommendConnector({ ...good, structuralStability: 'HIGHLY_VARIABLE' }),
    ).toBe('RETEST');
  });

  it('alla kriterier uppfyllda ger BUILD_CONNECTOR', () => {
    expect(recommendConnector(good)).toBe('BUILD_CONNECTOR');
  });
});

// ---------------------------------------------------------------------------
// DEL 60 — årsredovisningars sexårspolicy återanvänds, aldrig omimplementerad
// ---------------------------------------------------------------------------

describe('BRF-099A DEL 60: sexårspolicyn (BRF-097) via BRF-098:s helper', () => {
  const base = {
    currentYear: 2026,
    identityConfidence: 'IDENTITY_HIGH' as const,
    alreadyImportedFileHashMatch: false,
    existingCandidateUrlMatch: false,
  };

  it('2020 är fortfarande importbar 2026', () => {
    expect(classifyDocumentOpportunity({ ...base, fiscalYear: 2020 })).toBe(
      'NEW_DOCUMENT_OPPORTUNITY',
    );
  });

  it('2019 är för gammal 2026', () => {
    expect(classifyDocumentOpportunity({ ...base, fiscalYear: 2019 })).toBe(
      'TOO_OLD',
    );
  });

  it('okänt år förblir okänt - aldrig TOO_OLD', () => {
    expect(classifyDocumentOpportunity({ ...base, fiscalYear: null })).toBe(
      'UNKNOWN_YEAR',
    );
  });

  it('osäker identitet stoppar dokumentmöjligheten helt', () => {
    expect(
      classifyDocumentOpportunity({
        ...base,
        fiscalYear: 2024,
        identityConfidence: 'IDENTITY_LOW',
      }),
    ).toBe('IDENTITY_UNCERTAIN');
  });
});
