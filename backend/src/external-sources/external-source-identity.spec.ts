import {
  IdentityConfidence,
  IdentityEvidenceType,
} from '../../generated/prisma/client';
import {
  buildExternalSourcePageEvidence,
  computeExternalSourceIdentityConfidence,
  hasExactSubstringMatch,
} from './external-source-identity';

describe('hasExactSubstringMatch', () => {
  it('kräver en exakt substräng, inte fuzzy-likhet', () => {
    expect(
      hasExactSubstringMatch('Välkommen till Brf Exempel', 'Brf Exempel'),
    ).toBe(true);
    expect(
      hasExactSubstringMatch('Välkommen till Brf Exempel 2', 'Brf Exempel'),
    ).toBe(true); // äkta substräng
    expect(
      hasExactSubstringMatch('Välkommen till Brf Annat', 'Brf Exempel'),
    ).toBe(false);
    expect(
      hasExactSubstringMatch('Välkommen till Brf Solbacken', 'Brf Solberget'),
    ).toBe(false); // liknande, inte substräng
  });

  it('ignorerar null/för kort text', () => {
    expect(hasExactSubstringMatch('text', null)).toBe(false);
    expect(hasExactSubstringMatch('text', 'ab')).toBe(false);
  });
});

describe('buildExternalSourcePageEvidence + computeExternalSourceIdentityConfidence', () => {
  it('exakt organisationsnummer på sidan -> VERY_HIGH', () => {
    const evidence = buildExternalSourcePageEvidence({
      brfName: 'Brf Exempel',
      organisationNumber: '757200-9715',
      correspondenceStreet: null,
      municipality: null,
      pageText: 'Brf Exempel, org.nr 757200-9715, hälsar välkommen.',
      isOwnBrfDomain: false,
    });
    expect(evidence).toContainEqual(
      expect.objectContaining({
        type: IdentityEvidenceType.ORGANISATION_NUMBER_ON_PAGE,
      }),
    );
    expect(computeExternalSourceIdentityConfidence(evidence)).toBe(
      IdentityConfidence.VERY_HIGH,
    );
  });

  it('namn + adress matchar -> stark (HIGH) match', () => {
    const evidence = buildExternalSourcePageEvidence({
      brfName: 'Brf Exempel',
      organisationNumber: null,
      correspondenceStreet: 'Storgatan 10',
      municipality: null,
      pageText: 'Brf Exempel finns på Storgatan 10 i city.',
      isOwnBrfDomain: false,
    });
    expect(evidence).toContainEqual(
      expect.objectContaining({
        type: IdentityEvidenceType.EXACT_BRF_NAME_ON_PAGE,
      }),
    );
    expect(evidence).toContainEqual(
      expect.objectContaining({
        type: IdentityEvidenceType.ADDRESS_MATCH_ON_PAGE,
      }),
    );
    expect(computeExternalSourceIdentityConfidence(evidence)).toBe(
      IdentityConfidence.HIGH,
    );
  });

  it('bara ett liknande (inte exakt) namn -> ingen automatisk match (LOW, ingen evidens)', () => {
    const evidence = buildExternalSourcePageEvidence({
      brfName: 'Brf Solberget',
      organisationNumber: null,
      correspondenceStreet: null,
      municipality: null,
      pageText: 'Välkommen till Brf Solbacken, en trevlig förening.',
      isOwnBrfDomain: false,
    });
    expect(evidence).toEqual([]);
    expect(computeExternalSourceIdentityConfidence(evidence)).toBe(
      IdentityConfidence.LOW,
    );
  });

  it('fel BRF med samma namn men annat org.nr på sidan -> CONFLICT, nekas', () => {
    const evidence = buildExternalSourcePageEvidence({
      brfName: 'Brf Exempel',
      organisationNumber: '757200-9715',
      correspondenceStreet: null,
      municipality: null,
      // Text innehåller BRF-namnet men ett ANNAT giltigt (Luhn-korrekt) org.nr.
      pageText:
        'Brf Exempel, org.nr 716409-5791, en annan förening med samma namn.',
      isOwnBrfDomain: false,
    });
    expect(evidence).toContainEqual(
      expect.objectContaining({
        type: IdentityEvidenceType.ORGANISATION_NUMBER_CONFLICT,
      }),
    );
    expect(computeExternalSourceIdentityConfidence(evidence)).toBe(
      IdentityConfidence.CONFLICT,
    );
  });

  it('känd egen domän + namn -> HIGH', () => {
    const evidence = buildExternalSourcePageEvidence({
      brfName: 'Brf Exempel',
      organisationNumber: null,
      correspondenceStreet: null,
      municipality: null,
      pageText: 'Om Brf Exempel - styrelsen informerar.',
      isOwnBrfDomain: true,
    });
    expect(computeExternalSourceIdentityConfidence(evidence)).toBe(
      IdentityConfidence.HIGH,
    );
  });

  it('känd egen domän utan bekräftelse på sidan -> MEDIUM (svagare signal)', () => {
    const evidence = buildExternalSourcePageEvidence({
      brfName: 'Brf Exempel',
      organisationNumber: null,
      correspondenceStreet: null,
      municipality: null,
      pageText: 'En sida utan identifierande text alls.',
      isOwnBrfDomain: true,
    });
    expect(computeExternalSourceIdentityConfidence(evidence)).toBe(
      IdentityConfidence.MEDIUM,
    );
  });

  it('namn + kommun matchar (utan adress) -> MEDIUM', () => {
    const evidence = buildExternalSourcePageEvidence({
      brfName: 'Brf Exempel',
      organisationNumber: null,
      correspondenceStreet: null,
      municipality: 'Göteborg',
      pageText: 'Brf Exempel ligger i Göteborg.',
      isOwnBrfDomain: false,
    });
    expect(computeExternalSourceIdentityConfidence(evidence)).toBe(
      IdentityConfidence.MEDIUM,
    );
  });

  it('inga signaler alls -> LOW', () => {
    const evidence = buildExternalSourcePageEvidence({
      brfName: 'Brf Exempel',
      organisationNumber: null,
      correspondenceStreet: null,
      municipality: null,
      pageText: 'Helt orelaterad text.',
      isOwnBrfDomain: false,
    });
    expect(evidence).toEqual([]);
    expect(computeExternalSourceIdentityConfidence(evidence)).toBe(
      IdentityConfidence.LOW,
    );
  });
});
