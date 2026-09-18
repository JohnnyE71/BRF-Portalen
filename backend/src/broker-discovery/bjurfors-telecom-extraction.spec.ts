import { separateSuppliers } from '../document-discovery/broker-telecom-audit-logic';
import {
  classifyFeeSemantics,
  classifyScope,
  extractSpeed,
  extractSupplierObservations,
  extractTechnologyEvidence,
  extractTelecomSurcharges,
  normalizeDigitGroups,
} from './bjurfors-telecom-extraction';

describe('normalizeDigitGroups', () => {
  it('slår ihop svenska tusentalsavgränsare så "1 000 Mb" inte blir 0', () => {
    expect(normalizeDigitGroups('1 000 Mb')).toBe('1000 Mb');
    expect(normalizeDigitGroups('1\u00A0000 Mb')).toBe('1000 Mb');
    // Ett husnummer efter ett gatunamn får inte slås ihop med något.
    expect(normalizeDigitGroups('Parkvägen 6')).toBe('Parkvägen 6');
  });
});

describe('classifyScope', () => {
  it('skiljer TV, bredband och kombinationen åt', () => {
    expect(classifyScope('Kabel-TV via Allente')).toBe('TV');
    expect(classifyScope('bredband via Bahnhof')).toBe('BROADBAND');
    expect(classifyScope('TV och bredband ingår')).toBe('TV_AND_BROADBAND');
    expect(classifyScope('Balkong i söderläge')).toBe('UNKNOWN_SCOPE');
  });
});

describe('extractSupplierObservations', () => {
  it('läser den verkliga formuleringen "Internet: Fiber via Bahnhof, 1 000 Mb"', () => {
    const result = extractSupplierObservations(
      'Internet: Fiber via Bahnhof, 1 000 Mb',
    );
    expect(result.observations).toEqual([
      { name: 'Bahnhof', role: 'SERVICE_PROVIDER', scope: 'BROADBAND' },
    ]);
    expect(result.evidence[0].excerpt).toContain('Bahnhof');
  });

  it('DEL 18: håller TV- och bredbandsleverantör åtskilda', () => {
    const result = extractSupplierObservations(
      'Kabel-TV via Allente basic, bredband via Bahnhof 1000/1000 Mbit',
    );
    const separated = separateSuppliers(result.observations);
    expect(separated.tvSupplier).toBe('Allente');
    expect(separated.broadbandSupplier).toBe('Bahnhof');
    expect(separated.differentSuppliersPerService).toBe(true);
  });

  it('DEL 18: andra ledet i en via-kedja blir kommunikationsoperatör, inte leverantör', () => {
    const result = extractSupplierObservations(
      'bredband via Bredband2 via IP-Only',
    );
    const separated = separateSuppliers(result.observations);
    expect(separated.broadbandSupplier).toBe('Bredband2');
    expect(separated.communicationOperators).toEqual(['IP-Only']);
    // IP-Only får ALDRIG hamna i leverantörsfältet.
    expect(separated.broadbandSupplier).not.toBe('IP-Only');
  });

  it('DEL 18: en uttryckligt utpekad nätägare hamnar aldrig i leverantörsfältet', () => {
    const result = extractSupplierObservations(
      'Fastighetsnätet ägs av Zitius, bredband via Bredband2',
    );
    const separated = separateSuppliers(result.observations);
    expect(separated.networkOwners).toEqual(['Zitius']);
    expect(separated.broadbandSupplier).toBe('Bredband2');
  });

  it('hittar inte på en leverantör när texten saknas', () => {
    expect(extractSupplierObservations(null).observations).toEqual([]);
    expect(
      extractSupplierObservations('Bredband finns i huset').observations,
    ).toEqual([]);
  });
});

describe('extractTechnologyEvidence', () => {
  it('kräver ett explicit tekniskt ord och returnerar evidensen', () => {
    const result = extractTechnologyEvidence('Internet: Fiber via Bahnhof');
    expect(result.technology).toBe('FIBER');
    expect(result.evidence).toBe('Fiber');
  });

  it('DEL 17: infererar aldrig teknik ur leverantörsnamnet', () => {
    const result = extractTechnologyEvidence('Bredband via Bahnhof');
    expect(result.technology).toBe('UNKNOWN');
    expect(result.evidence).toBeNull();
  });
});

describe('extractSpeed', () => {
  it('läser "1 000 Mb" som 1000 Mbit/s, inte 0', () => {
    const result = extractSpeed('Internet: Fiber via Bahnhof, 1 000 Mb');
    expect(result.speed.downMbit).toBe(1000);
    expect(result.speed.upMbit).toBeNull();
    expect(result.speed.symmetricStated).toBe(false);
  });

  it('behåller båda riktningarna när båda anges', () => {
    const result = extractSpeed('bredband 1000/1000 Mbit');
    expect(result.speed.downMbit).toBe(1000);
    expect(result.speed.upMbit).toBe(1000);
    expect(result.speed.symmetricStated).toBe(true);
  });

  it('DEL 17: ett ensamt tal utan enhet blir aldrig en hastighet', () => {
    const result = extractSpeed('Lägenhet 1102 på plan 3');
    expect(result.evidence).toBeNull();
    expect(result.speed.downMbit).toBeNull();
  });
});

describe('classifyFeeSemantics', () => {
  it('DEL 19: den verkliga fotnoten ger "bredband ingår" - aldrig ett telekombelopp', () => {
    const result = classifyFeeSemantics(
      'Inkl värme, vatten, parkering med laddbox (exklusive laddning) och fiber.',
    );
    expect(result.statedIncludedInFee).toBe(true);
    expect(result.includedScopes).toContain('BROADBAND');
    expect(result.excludedNonTelecomItems).toEqual(
      expect.arrayContaining(['värme', 'vatten', 'parkering']),
    );
  });

  it('en fotnot utan telekomord ger ingen telekomslutsats alls', () => {
    const result = classifyFeeSemantics('Inkl värme och vatten.');
    expect(result.statedIncludedInFee).toBe(false);
    expect(result.includedScopes).toEqual([]);
  });

  it('utan fotnot dras ingen slutsats', () => {
    expect(classifyFeeSemantics(null).statedIncludedInFee).toBe(false);
  });
});

describe('extractTelecomSurcharges', () => {
  it('DEL 19: städ-, värme- och elavgifter blir ALDRIG telekom', () => {
    const result = extractTelecomSurcharges(
      'Tillägg: 68 kr städning, 589 kr värme, 35 kr el.',
    );
    expect(result.surcharges).toEqual([]);
    expect(result.rejectedNonTelecom).toHaveLength(3);
  });

  it('DEL 20: "42 kr TV" och "130 kr bredband" förblir två skilda scopes', () => {
    const result = extractTelecomSurcharges(
      'Obligatoriskt tillägg 42 kr TV och 130 kr bredband per månad.',
    );
    expect(result.surcharges).toHaveLength(2);
    expect(result.surcharges.map((s) => s.scope).sort()).toEqual([
      'BROADBAND',
      'TV',
    ]);
    // De summeras aldrig till 172 kr "telekom".
    expect(result.surcharges.some((s) => s.amountSek === 172)).toBe(false);
  });

  it('ett belopp utan tjänstesammanhang blir inget tillägg alls', () => {
    expect(
      extractTelecomSurcharges('Utgångspris 2 695 000 kr').surcharges,
    ).toEqual([]);
  });
});
