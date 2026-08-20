import { IdentityEvidenceType } from '../../../generated/prisma/client';
import { buildSbcIdentityEvidence } from './sbc-identity';

describe('buildSbcIdentityEvidence', () => {
  it('org.nr matchar (efter normalisering av bindestreck) -> STRUCTURED_ORGANISATION_NUMBER, ingen konflikt', () => {
    const result = buildSbcIdentityEvidence({
      brfName: 'Brf Test',
      brfOrganisationNumber: '769605-5214',
      sbcClientName: 'Brf Test',
      sbcOrganisationNumber: '7696055214',
      reachedViaOwnBrfWebsite: true,
    });
    expect(result.hasConflict).toBe(false);
    expect(result.evidence).toContainEqual(
      expect.objectContaining({
        type: IdentityEvidenceType.STRUCTURED_ORGANISATION_NUMBER,
      }),
    );
  });

  it('avvikande org.nr -> ORGANISATION_NUMBER_CONFLICT, ALDRIG STRUCTURED_ORGANISATION_NUMBER', () => {
    const result = buildSbcIdentityEvidence({
      brfName: 'Brf Test',
      brfOrganisationNumber: '769605-5214',
      sbcClientName: 'Brf Test',
      sbcOrganisationNumber: '1111112222',
      reachedViaOwnBrfWebsite: true,
    });
    expect(result.hasConflict).toBe(true);
    const types = result.evidence.map((e) => e.type);
    expect(types).toContain(IdentityEvidenceType.ORGANISATION_NUMBER_CONFLICT);
    expect(types).not.toContain(
      IdentityEvidenceType.STRUCTURED_ORGANISATION_NUMBER,
    );
  });

  it('exakt namnmatch (efter trim/case-normalisering) -> STRUCTURED_NAME_MATCH', () => {
    const result = buildSbcIdentityEvidence({
      brfName: 'Brf Test',
      brfOrganisationNumber: null,
      sbcClientName: '  brf test  ',
      sbcOrganisationNumber: null,
      reachedViaOwnBrfWebsite: false,
    });
    expect(result.evidence).toContainEqual({
      type: IdentityEvidenceType.STRUCTURED_NAME_MATCH,
    });
  });

  it('namn som INTE matchar exakt ger INGEN STRUCTURED_NAME_MATCH (ingen fuzzy-matchning)', () => {
    const result = buildSbcIdentityEvidence({
      brfName: 'Brf Test',
      brfOrganisationNumber: null,
      sbcClientName: 'Brf Test Extra Ord',
      sbcOrganisationNumber: null,
      reachedViaOwnBrfWebsite: false,
    });
    expect(result.evidence).not.toContainEqual(
      expect.objectContaining({
        type: IdentityEvidenceType.STRUCTURED_NAME_MATCH,
      }),
    );
  });

  it('reachedViaOwnBrfWebsite -> OFFICIAL_BRF_DOMAIN', () => {
    const result = buildSbcIdentityEvidence({
      brfName: 'Brf Test',
      brfOrganisationNumber: null,
      sbcClientName: null,
      sbcOrganisationNumber: null,
      reachedViaOwnBrfWebsite: true,
    });
    expect(result.evidence).toContainEqual({
      type: IdentityEvidenceType.OFFICIAL_BRF_DOMAIN,
    });
  });

  it('ingen data alls -> tom evidenslista, ingen konflikt', () => {
    const result = buildSbcIdentityEvidence({
      brfName: 'Brf Test',
      brfOrganisationNumber: null,
      sbcClientName: null,
      sbcOrganisationNumber: null,
      reachedViaOwnBrfWebsite: false,
    });
    expect(result.evidence).toEqual([]);
    expect(result.hasConflict).toBe(false);
  });
});
