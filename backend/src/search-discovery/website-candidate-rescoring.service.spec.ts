import { WebsiteCandidateRescoringService } from './website-candidate-rescoring.service';
import {
  IdentityConfidence,
  IdentityEvidenceType,
} from '../../generated/prisma/client';

/**
 * BRF-068 DEL 17: regressionstester för website-candidate-omvärderingen.
 * Fake PrismaService (bara den enda metod som faktiskt används) + fake
 * SearchIdentityChecker (ingen riktig nätverkstrafik i dessa tester).
 */
function fakePrisma(candidate: unknown) {
  return {
    externalSourceCandidate: {
      findUnique: jest.fn(async () => candidate),
    },
  } as any;
}

function fakeChecker(result: {
  status?: 'OK' | 'ROBOTS_BLOCKED' | 'SAFE_FETCH_BLOCKED';
  identityConfidence?: IdentityConfidence;
  evidence?: { type: IdentityEvidenceType }[];
  errorMessage?: string;
}) {
  return {
    checkWebsiteIdentity: jest.fn(async () => ({
      status: result.status ?? 'OK',
      title: null,
      evidence: result.evidence ?? [],
      identityConfidence: result.identityConfidence ?? IdentityConfidence.LOW,
      errorMessage: result.errorMessage,
    })),
  } as any;
}

function brf(
  overrides: Partial<{
    id: string;
    name: string;
    organisationNumber: string | null;
    correspondenceStreet: string | null;
    municipality: string | null;
  }> = {},
) {
  return {
    id: 'brf-1',
    name: 'Brf Testexempel',
    organisationNumber: '757200-9715',
    correspondenceStreet: 'Testgatan 1',
    municipality: 'Göteborg',
    ...overrides,
  };
}

describe('WebsiteCandidateRescoringService (BRF-068 DEL 8/9/17)', () => {
  it('en kandidat på en känd katalog-/aggregatorhost avvisas ALLTID DIRECT - ingen nätverkshämtning görs', async () => {
    const checker = fakeChecker({});
    const prisma = fakePrisma({
      id: 'c1',
      url: 'https://www.hittabrf.se/Brf.asp?Organisationsnr=757200-9715',
      brf: brf(),
    });
    const service = new WebsiteCandidateRescoringService(prisma, checker);

    const report = await service.reEvaluateCandidate('c1');

    expect(report.recommendation).toBe('REJECT');
    expect(report.isDirectoryHost).toBe(true);
    expect(report.status).toBe('DIRECTORY_SKIPPED');
    expect(checker.checkWebsiteIdentity).not.toHaveBeenCalled();
  });

  it('BRF-068 DEL 9: Brf 2-Rumsstandard-regression - organisationsnummer på sidan ger VERY_HIGH -> APPROVE', async () => {
    const checker = fakeChecker({
      identityConfidence: IdentityConfidence.VERY_HIGH,
      evidence: [{ type: IdentityEvidenceType.ORGANISATION_NUMBER_ON_PAGE }],
    });
    const prisma = fakePrisma({
      id: 'c-2rum',
      url: 'https://brf2rumsstandard.se/om-foreningen/',
      brf: brf({
        id: 'brf-2rum',
        name: 'Brf 2-rumsstandard',
        organisationNumber: '757200-9715',
      }),
    });
    const service = new WebsiteCandidateRescoringService(prisma, checker);

    const report = await service.reEvaluateCandidate('c-2rum');

    expect(report.recommendation).toBe('APPROVE');
    expect(report.identityConfidence).toBe(IdentityConfidence.VERY_HIGH);
    expect(report.missingForApprove).toEqual([]);
  });

  it('BRF-068 DEL 9: otillräcklig evidens (endast kommun+namn) ger REVIEW och rapporterar EXAKT vilka signaler som saknas', async () => {
    const checker = fakeChecker({
      identityConfidence: IdentityConfidence.MEDIUM,
      evidence: [
        { type: IdentityEvidenceType.NAME_AND_MUNICIPALITY_MATCH_ON_PAGE },
      ],
    });
    const prisma = fakePrisma({
      id: 'c-weak',
      url: 'https://example-brf.invalid/',
      brf: brf(),
    });
    const service = new WebsiteCandidateRescoringService(prisma, checker);

    const report = await service.reEvaluateCandidate('c-weak');

    expect(report.recommendation).toBe('REVIEW');
    expect(report.missingForApprove).toContain(
      'ORGANISATION_NUMBER_ON_PAGE (skulle ensamt räcka för VERY_HIGH)',
    );
    expect(report.missingForApprove).toContain(
      'EXACT_BRF_NAME_ON_PAGE (krävs tillsammans med adressträff för HIGH)',
    );
    expect(report.missingForApprove).toContain(
      'ADDRESS_MATCH_ON_PAGE (krävs tillsammans med namnträff för HIGH)',
    );
  });

  it('ett annat organisationsnummer på sidan (CONFLICT) avvisas ALLTID, oavsett övriga signaler', async () => {
    const checker = fakeChecker({
      identityConfidence: IdentityConfidence.CONFLICT,
      evidence: [{ type: IdentityEvidenceType.ORGANISATION_NUMBER_CONFLICT }],
    });
    const prisma = fakePrisma({
      id: 'c-conflict',
      url: 'https://fel-forening.invalid/',
      brf: brf(),
    });
    const service = new WebsiteCandidateRescoringService(prisma, checker);

    const report = await service.reEvaluateCandidate('c-conflict');

    expect(report.recommendation).toBe('REJECT');
  });

  it('en okänd kandidat-ID ger ett tydligt NOT_FOUND-svar istället för att kasta', async () => {
    const checker = fakeChecker({});
    const prisma = fakePrisma(null);
    const service = new WebsiteCandidateRescoringService(prisma, checker);

    const report = await service.reEvaluateCandidate('does-not-exist');

    expect(report.status).toBe('NOT_FOUND');
    expect(report.recommendation).toBe('REJECT');
  });
});
