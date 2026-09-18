import {
  findMatchCandidates,
  matchCandidate,
  MatchableService,
  MatchInput,
} from './tv-broadband-service-matcher';

/**
 * BRF-025C DEL 33: den deterministiska, regelbaserade matchningsmodulen -
 * varje test namnger EXAKT vilken signalkombination som ska ge vilken
 * styrka, och att en känd, motstridig tjänstetyp alltid utesluter
 * kandidaten helt (aldrig en gissning).
 */

const BROADBAND_SERVICE: MatchableService = {
  id: 'svc-1',
  agreementId: 'agr-1',
  serviceType: 'BROADBAND',
  supplierId: 'sup-1',
  supplierName: 'Sappa',
  validFrom: new Date('2020-01-01'),
  validTo: null,
};

const TV_SERVICE: MatchableService = {
  id: 'svc-2',
  agreementId: 'agr-1',
  serviceType: 'TV',
  supplierId: 'sup-1',
  supplierName: 'Sappa',
  validFrom: new Date('2020-01-01'),
  validTo: new Date('2023-12-31'),
};

function input(overrides: Partial<MatchInput> = {}): MatchInput {
  return {
    proposedServiceType: undefined,
    identifiedSupplierId: null,
    identifiedSupplierName: null,
    supplierNameCandidate: undefined,
    documentFiscalYear: null,
    ...overrides,
  };
}

describe('matchCandidate (BRF-025C DEL 2/3/4)', () => {
  it('EXACT: samma tjänstetyp + samma leverantörs-ID', () => {
    const result = matchCandidate(
      input({
        proposedServiceType: 'BROADBAND',
        identifiedSupplierId: 'sup-1',
      }),
      BROADBAND_SERVICE,
    );
    expect(result?.strength).toBe('EXACT');
    expect(result?.reasons.length).toBeGreaterThanOrEqual(2);
  });

  it('EXACT: samma tjänstetyp + leverantörsnamnet (textkandidat) matchar case-okänsligt', () => {
    const result = matchCandidate(
      input({
        proposedServiceType: 'BROADBAND',
        supplierNameCandidate: 'sappa',
      }),
      BROADBAND_SERVICE,
    );
    expect(result?.strength).toBe('EXACT');
  });

  it('LIKELY: samma tjänstetyp + periodöverlapp, men okänd/annan leverantör', () => {
    const result = matchCandidate(
      input({ proposedServiceType: 'TV', documentFiscalYear: 2022 }),
      TV_SERVICE,
    );
    expect(result?.strength).toBe('LIKELY');
  });

  it('WEAK: endast samma tjänstetyp, ingen leverantör/period känd', () => {
    const result = matchCandidate(
      input({ proposedServiceType: 'BROADBAND' }),
      BROADBAND_SERVICE,
    );
    expect(result?.strength).toBe('WEAK');
  });

  it('WEAK: endast leverantörsmatch, okänd tjänstetyp', () => {
    const result = matchCandidate(
      input({ identifiedSupplierId: 'sup-1' }),
      BROADBAND_SERVICE,
    );
    expect(result?.strength).toBe('WEAK');
  });

  it('DEL 2: KÄND, motstridig tjänstetyp utesluter kandidaten helt (null, aldrig ett NONE-resultat i listan)', () => {
    const result = matchCandidate(
      input({ proposedServiceType: 'TV', identifiedSupplierId: 'sup-1' }),
      BROADBAND_SERVICE,
    );
    expect(result).toBeNull();
  });

  it('Ingen signal alls -> null (visas inte som kandidat)', () => {
    const result = matchCandidate(input(), BROADBAND_SERVICE);
    expect(result).toBeNull();
  });

  it('Endast periodöverlapp utan känd tjänstetyp/leverantör -> null (för svagt för att visas)', () => {
    const result = matchCandidate(
      input({ documentFiscalYear: 2021 }),
      BROADBAND_SERVICE,
    );
    expect(result).toBeNull();
  });

  it('Räkenskapsår UTANFÖR giltighetsperioden ger inget periodöverlapp', () => {
    const result = matchCandidate(
      input({ proposedServiceType: 'TV', documentFiscalYear: 2025 }),
      TV_SERVICE, // validTo 2023-12-31
    );
    expect(result?.strength).toBe('WEAK'); // bara tjänstetyp, inget periodöverlapp
  });
});

describe('findMatchCandidates (BRF-025C DEL 2)', () => {
  it('returnerar endast BROADBAND-tjänsten för ett bredbandsfynd, sorterat starkast först', () => {
    const results = findMatchCandidates(
      input({
        proposedServiceType: 'BROADBAND',
        identifiedSupplierId: 'sup-1',
      }),
      [BROADBAND_SERVICE, TV_SERVICE],
    );
    expect(results).toHaveLength(1);
    expect(results[0].agreementServiceId).toBe('svc-1');
    expect(results[0].strength).toBe('EXACT');
  });

  it('tom lista om ingen tjänst ger någon signal', () => {
    const results = findMatchCandidates(input(), [
      BROADBAND_SERVICE,
      TV_SERVICE,
    ]);
    expect(results).toEqual([]);
  });
});
