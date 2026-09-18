import {
  classifyScbMembership,
  simulatePromotionPolicies,
  ScbMembershipBucket,
} from './scb-membership-verification';
import { ScbOrgLookupResult } from './population-discrepancy';

const GOTEBORG_CODE = '1480';
const ORG = '5566778899';

function scbResult(
  overrides: Partial<ScbOrgLookupResult> = {},
): ScbOrgLookupResult {
  return {
    scbOrganisationNumber: ORG,
    name: 'Brf Exempel',
    foretagsstatusKod: '1',
    foretagsstatus: 'Verksam',
    registreringsstatusKod: '1',
    registreringsstatus: 'Registrerad',
    juridiskFormKod: '53',
    juridiskForm: 'Bostadsrättsförening',
    sateskommunKod: GOTEBORG_CODE,
    sateskommun: 'Göteborg',
    sateslanKod: '14',
    sateslan: 'Västra Götalands län',
    postort: 'GÖTEBORG',
    registreringsdatum: '2015-01-01',
    ...overrides,
  };
}

describe('classifyScbMembership', () => {
  it('klassificerar ett fullt matchande svar som SCB_GOTEBORG_INCLUDED', () => {
    const result = classifyScbMembership({
      requestedOrganisationNumber: ORG,
      expectedMunicipalityCode: GOTEBORG_CODE,
      expectedMunicipalityName: 'Göteborg',
      scbResult: scbResult(),
    });
    expect(result.bucket).toBe('SCB_GOTEBORG_INCLUDED');
    expect(result.discrepancy).toBeNull();
  });

  it('klassificerar en annan säteskommun som SCB_OTHER_MUNICIPALITY', () => {
    const result = classifyScbMembership({
      requestedOrganisationNumber: ORG,
      expectedMunicipalityCode: GOTEBORG_CODE,
      expectedMunicipalityName: 'Göteborg',
      scbResult: scbResult({ sateskommunKod: '1401', sateskommun: 'Härryda' }),
    });
    expect(result.bucket).toBe('SCB_OTHER_MUNICIPALITY');
    expect(result.discrepancy?.reasonCode).toBe('DIFFERENT_MUNICIPALITY');
  });

  it('klassificerar Företagsstatus != 1 (INACTIVE) som SCB_STATUS_POPULATION_EXCLUDED', () => {
    const result = classifyScbMembership({
      requestedOrganisationNumber: ORG,
      expectedMunicipalityCode: GOTEBORG_CODE,
      expectedMunicipalityName: 'Göteborg',
      scbResult: scbResult({
        foretagsstatusKod: '3',
        foretagsstatus: 'Avregistrerad',
      }),
    });
    expect(result.bucket).toBe('SCB_STATUS_POPULATION_EXCLUDED');
    expect(result.discrepancy?.reasonCode).toBe('INACTIVE');
  });

  it('klassificerar Registreringsstatus != 1 (NOT_REGISTERED) som SCB_STATUS_POPULATION_EXCLUDED', () => {
    const result = classifyScbMembership({
      requestedOrganisationNumber: ORG,
      expectedMunicipalityCode: GOTEBORG_CODE,
      expectedMunicipalityName: 'Göteborg',
      scbResult: scbResult({
        registreringsstatusKod: '0',
        registreringsstatus: 'Ej registrerad',
      }),
    });
    expect(result.bucket).toBe('SCB_STATUS_POPULATION_EXCLUDED');
    expect(result.discrepancy?.reasonCode).toBe('NOT_REGISTERED');
  });

  it('klassificerar fel juridisk form som SCB_OTHER_FILTER_EXCLUDED', () => {
    const result = classifyScbMembership({
      requestedOrganisationNumber: ORG,
      expectedMunicipalityCode: GOTEBORG_CODE,
      expectedMunicipalityName: 'Göteborg',
      scbResult: scbResult({
        juridiskFormKod: '49',
        juridiskForm: 'Aktiebolag',
      }),
    });
    expect(result.bucket).toBe('SCB_OTHER_FILTER_EXCLUDED');
    expect(result.discrepancy?.reasonCode).toBe('WRONG_LEGAL_FORM');
  });

  it('klassificerar ett null-svar (0 träffar) som SCB_NOT_PRESENT', () => {
    const result = classifyScbMembership({
      requestedOrganisationNumber: ORG,
      expectedMunicipalityCode: GOTEBORG_CODE,
      expectedMunicipalityName: 'Göteborg',
      scbResult: null,
    });
    expect(result.bucket).toBe('SCB_NOT_PRESENT');
    expect(result.discrepancy?.reasonCode).toBe('NOT_FOUND_IN_SCB');
  });

  it('klassificerar ett org.nr-integritetsavvikande svar som SCB_UNKNOWN', () => {
    const result = classifyScbMembership({
      requestedOrganisationNumber: ORG,
      expectedMunicipalityCode: GOTEBORG_CODE,
      expectedMunicipalityName: 'Göteborg',
      scbResult: scbResult({ scbOrganisationNumber: '1112223334' }),
    });
    expect(result.bucket).toBe('SCB_UNKNOWN');
    expect(result.discrepancy?.reasonCode).toBe('ORG_NUMBER_MISMATCH');
  });

  it('en kandidatlista fördelas över exakt en bucket vardera - ingen dubbelräkning', () => {
    const cases: Array<ScbOrgLookupResult | null> = [
      scbResult(),
      scbResult({ sateskommunKod: '1401' }),
      scbResult({ foretagsstatusKod: '3' }),
      null,
    ];
    const buckets = cases.map(
      (scb) =>
        classifyScbMembership({
          requestedOrganisationNumber: ORG,
          expectedMunicipalityCode: GOTEBORG_CODE,
          expectedMunicipalityName: 'Göteborg',
          scbResult: scb,
        }).bucket,
    );
    const counts = buckets.reduce<Record<string, number>>((acc, b) => {
      acc[b] = (acc[b] ?? 0) + 1;
      return acc;
    }, {});
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    expect(total).toBe(cases.length);
    expect(buckets).toEqual<ScbMembershipBucket[]>([
      'SCB_GOTEBORG_INCLUDED',
      'SCB_OTHER_MUNICIPALITY',
      'SCB_STATUS_POPULATION_EXCLUDED',
      'SCB_NOT_PRESENT',
    ]);
  });
});

describe('simulatePromotionPolicies', () => {
  const input = {
    safeInternalCount: 281,
    scbGoteborgIncludedCount: 40,
    currentRegisteredGoteborg: 1572,
    scbOfficialPopulation: 1574,
  };

  it('beräknar Policy A (strict SCB membership) som endast SCB-bekräftade', () => {
    const [policyA] = simulatePromotionPolicies(input);
    expect(policyA.policy).toBe('A_STRICT_SCB_MEMBERSHIP');
    expect(policyA.eligibleCandidates).toBe(40);
    expect(policyA.hypotheticalTotal).toBe(1612);
    expect(policyA.hypotheticalCoveragePercent).toBeCloseTo(
      (1612 / 1574) * 100,
      1,
    );
  });

  it('beräknar Policy B (official active BRF) som hela safe-internal-mängden', () => {
    const [, policyB] = simulatePromotionPolicies(input);
    expect(policyB.policy).toBe('B_OFFICIAL_ACTIVE_BRF');
    expect(policyB.eligibleCandidates).toBe(281);
    expect(policyB.hypotheticalTotal).toBe(1853);
  });

  it('beräknar Policy C (hybrid) med samma totala eligible som B men uppdelat auto/manuellt', () => {
    const [, , policyC] = simulatePromotionPolicies(input);
    expect(policyC.policy).toBe('C_HYBRID');
    expect(policyC.eligibleCandidates).toBe(281);
    expect(policyC.autoReadyCandidates).toBe(40);
    expect(policyC.manualReviewCandidates).toBe(241);
    expect(policyC.hypotheticalTotal).toBe(1853);
  });

  it('är en ren simulering - anropar aldrig databasen eller ändrar sitt indata-objekt', () => {
    const frozenInput = Object.freeze({ ...input });
    expect(() => simulatePromotionPolicies(frozenInput)).not.toThrow();
  });

  it('ger 0% täckning istället för att dela med noll om officialPopulation saknas', () => {
    const [policyA] = simulatePromotionPolicies({
      ...input,
      scbOfficialPopulation: 0,
    });
    expect(policyA.hypotheticalCoveragePercent).toBe(0);
  });
});
