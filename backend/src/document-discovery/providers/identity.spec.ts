import {
  IdentityConfidence,
  IdentityEvidenceType,
} from '../../../generated/prisma/client';
import {
  IdentityEvidenceItem,
  buildPageEvidence,
  computeIdentityConfidence,
  dedupeEvidence,
} from './identity';

describe('buildPageEvidence', () => {
  it('bygger evidens för alla positiva sidsignaler', () => {
    const evidence = buildPageEvidence({
      hasOrgNumberOnPage: true,
      hasBrfNameOnPage: true,
      isOwnBrfDomain: true,
      suggestedDocumentType: 'ANNUAL_REPORT',
      suggestedFiscalYear: 2025,
    });
    const types = evidence.map((e) => e.type);
    expect(types).toContain(IdentityEvidenceType.OFFICIAL_BRF_DOMAIN);
    expect(types).toContain(IdentityEvidenceType.ORGANISATION_NUMBER_ON_PAGE);
    expect(types).toContain(IdentityEvidenceType.EXACT_BRF_NAME_ON_PAGE);
    expect(types).toContain(IdentityEvidenceType.DOCUMENT_TYPE_MATCH);
    expect(types).toContain(IdentityEvidenceType.DOCUMENT_YEAR_MATCH);
  });

  it('bygger ingen evidens alls när inga signaler finns', () => {
    const evidence = buildPageEvidence({
      hasOrgNumberOnPage: false,
      hasBrfNameOnPage: false,
      isOwnBrfDomain: false,
    });
    expect(evidence).toEqual([]);
  });
});

describe('dedupeEvidence', () => {
  it('tar bort exakta dubbletter (samma typ + samma detail)', () => {
    const evidence: IdentityEvidenceItem[] = [
      {
        type: IdentityEvidenceType.DOCUMENT_TYPE_MATCH,
        detail: 'ANNUAL_REPORT',
      },
      {
        type: IdentityEvidenceType.DOCUMENT_TYPE_MATCH,
        detail: 'ANNUAL_REPORT',
      },
      { type: IdentityEvidenceType.OFFICIAL_BRF_DOMAIN },
    ];
    expect(dedupeEvidence(evidence)).toHaveLength(2);
  });

  it('behåller två poster av SAMMA typ men OLIKA detail (genuint olika information)', () => {
    const evidence: IdentityEvidenceItem[] = [
      { type: IdentityEvidenceType.DOCUMENT_YEAR_MATCH, detail: '2022' },
      { type: IdentityEvidenceType.DOCUMENT_YEAR_MATCH, detail: '2023' },
    ];
    expect(dedupeEvidence(evidence)).toHaveLength(2);
  });
});

describe('computeIdentityConfidence', () => {
  const withTypes = (
    ...types: IdentityEvidenceType[]
  ): IdentityEvidenceItem[] => types.map((type) => ({ type }));

  it('VERY_HIGH: org.nr i dokumentet + dokumenttyp + årtal', () => {
    const confidence = computeIdentityConfidence(
      withTypes(
        IdentityEvidenceType.ORGANISATION_NUMBER_IN_DOCUMENT,
        IdentityEvidenceType.DOCUMENT_TYPE_MATCH,
        IdentityEvidenceType.DOCUMENT_YEAR_MATCH,
      ),
    );
    expect(confidence).toBe(IdentityConfidence.VERY_HIGH);
  });

  it('HIGH: org.nr i dokumentet ENSAMT (utan typ/år) räcker för HIGH', () => {
    const confidence = computeIdentityConfidence(
      withTypes(IdentityEvidenceType.ORGANISATION_NUMBER_IN_DOCUMENT),
    );
    expect(confidence).toBe(IdentityConfidence.HIGH);
  });

  it('HIGH: officiell domän + exakt namn + dokumenttyp matchar (utan org.nr)', () => {
    const confidence = computeIdentityConfidence(
      withTypes(
        IdentityEvidenceType.OFFICIAL_BRF_DOMAIN,
        IdentityEvidenceType.EXACT_BRF_NAME_IN_DOCUMENT,
        IdentityEvidenceType.DOCUMENT_TYPE_MATCH,
      ),
    );
    expect(confidence).toBe(IdentityConfidence.HIGH);
  });

  it('MEDIUM: officiell domän + exakt namn men INGEN typ/år-bekräftelse', () => {
    const confidence = computeIdentityConfidence(
      withTypes(
        IdentityEvidenceType.OFFICIAL_BRF_DOMAIN,
        IdentityEvidenceType.EXACT_BRF_NAME_ON_PAGE,
      ),
    );
    expect(confidence).toBe(IdentityConfidence.MEDIUM);
  });

  it('MEDIUM: org.nr bara på KÄLLSIDAN (svagare än i själva dokumentet)', () => {
    const confidence = computeIdentityConfidence(
      withTypes(IdentityEvidenceType.ORGANISATION_NUMBER_ON_PAGE),
    );
    expect(confidence).toBe(IdentityConfidence.MEDIUM);
  });

  it('LOW: bara svaga signaler (t.ex. enbart officiell domän)', () => {
    const confidence = computeIdentityConfidence(
      withTypes(IdentityEvidenceType.OFFICIAL_BRF_DOMAIN),
    );
    expect(confidence).toBe(IdentityConfidence.LOW);
  });

  it('LOW: helt utan evidens', () => {
    expect(computeIdentityConfidence([])).toBe(IdentityConfidence.LOW);
  });

  it('CONFLICT: ett annat org.nr i dokumentet slår igenom OAVSETT hur många positiva signaler som också finns', () => {
    const confidence = computeIdentityConfidence(
      withTypes(
        IdentityEvidenceType.ORGANISATION_NUMBER_CONFLICT,
        IdentityEvidenceType.OFFICIAL_BRF_DOMAIN,
        IdentityEvidenceType.EXACT_BRF_NAME_IN_DOCUMENT,
        IdentityEvidenceType.DOCUMENT_TYPE_MATCH,
        IdentityEvidenceType.DOCUMENT_YEAR_MATCH,
      ),
    );
    expect(confidence).toBe(IdentityConfidence.CONFLICT);
  });

  it('HIGH: STRUCTURED_ORGANISATION_NUMBER (t.ex. SBC config-API) räknas likvärdigt med org.nr i dokumentet', () => {
    const confidence = computeIdentityConfidence(
      withTypes(IdentityEvidenceType.STRUCTURED_ORGANISATION_NUMBER),
    );
    expect(confidence).toBe(IdentityConfidence.HIGH);
  });

  it('VERY_HIGH: STRUCTURED_ORGANISATION_NUMBER + dokumenttyp + årtal', () => {
    const confidence = computeIdentityConfidence(
      withTypes(
        IdentityEvidenceType.STRUCTURED_ORGANISATION_NUMBER,
        IdentityEvidenceType.DOCUMENT_TYPE_MATCH,
        IdentityEvidenceType.DOCUMENT_YEAR_MATCH,
      ),
    );
    expect(confidence).toBe(IdentityConfidence.VERY_HIGH);
  });

  it('STRUCTURED_NAME_MATCH räknas likvärdigt med EXACT_BRF_NAME_IN_DOCUMENT', () => {
    const confidence = computeIdentityConfidence(
      withTypes(
        IdentityEvidenceType.OFFICIAL_BRF_DOMAIN,
        IdentityEvidenceType.STRUCTURED_NAME_MATCH,
        IdentityEvidenceType.DOCUMENT_TYPE_MATCH,
      ),
    );
    expect(confidence).toBe(IdentityConfidence.HIGH);
  });

  it('CONFLICT slår igenom även med STRUCTURED_ORGANISATION_NUMBER-relaterad positiv evidens', () => {
    const confidence = computeIdentityConfidence(
      withTypes(
        IdentityEvidenceType.ORGANISATION_NUMBER_CONFLICT,
        IdentityEvidenceType.STRUCTURED_NAME_MATCH,
        IdentityEvidenceType.OFFICIAL_BRF_DOMAIN,
      ),
    );
    expect(confidence).toBe(IdentityConfidence.CONFLICT);
  });

  it('OFFICIAL_MANAGER_DOMAIN räknas likvärdigt med OFFICIAL_BRF_DOMAIN', () => {
    const confidence = computeIdentityConfidence(
      withTypes(
        IdentityEvidenceType.OFFICIAL_MANAGER_DOMAIN,
        IdentityEvidenceType.EXACT_BRF_NAME_IN_DOCUMENT,
        IdentityEvidenceType.DOCUMENT_TYPE_MATCH,
      ),
    );
    expect(confidence).toBe(IdentityConfidence.HIGH);
  });
});
