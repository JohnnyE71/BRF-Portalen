import { computeBrfCompleteness } from './brf-completeness';
import type { BrfCompletenessInput } from './brf-completeness';
import { isActionStillApplicable } from './brf-recommended-action';

/**
 * BRF-022A DEL 24: den smarta prioriteringslogiken - särskilt att
 * SOKT_INGA_FYND aldrig blockerar en senare, faktiskt möjlig åtgärd (DEL 2),
 * samt backend-valideringen (DEL 15/23).
 */

const BASE: BrfCompletenessInput = {
  organisationNumber: '1',
  hasBolagsverketOrganisation: true,
  websiteCandidates: [],
  hasCompletedWebsiteDiscoveryRun: false,
  annualReportDocuments: [],
  hasPendingAnnualReportCandidate: false,
  boardMembers: [],
  contacts: [],
  hasCompletedContactSearchRun: false,
  agreementServices: [],
  hasPendingTvBroadbandFindings: false,
};

describe('deriveRecommendedAction (via computeBrfCompleteness) - BRF-022A', () => {
  it('DEL 2: SOKT_INGA_FYND på webbkälla blockerar INTE en KRAVER_GRANSKNING på styrelse', () => {
    const result = computeBrfCompleteness({
      ...BASE,
      hasCompletedWebsiteDiscoveryRun: true, // WEBBKALLA -> SOKT_INGA_FYND
      annualReportDocuments: [{ status: 'TEXT_EXTRACTED', fiscalYear: 2025 }], // ARSREDOVISNING -> KLAR_AKTUELL
      boardMembers: [{ documentId: 'd1', verificationStatus: 'UNVERIFIED' }], // STYRELSE -> KRAVER_GRANSKNING
    });
    expect(result.steps.find((s) => s.step === 'WEBBKALLA')?.status).toBe(
      'SOKT_INGA_FYND',
    );
    expect(result.recommendedAction).toMatchObject({
      actionType: 'REVIEW_BOARD',
      label: 'Granska styrelse',
      sourceStep: 'STYRELSE',
    });
  });

  it('DEL 3: prioritetsordning KRAVER_GRANSKNING > BLOCKERAD > PAGAR > SAKNAS > SOKT_INGA_FYND', () => {
    // Samtliga statusar närvarande samtidigt på olika steg - KRAVER_GRANSKNING (styrelse) ska vinna.
    const result = computeBrfCompleteness({
      ...BASE,
      hasBolagsverketOrganisation: false, // GRUNDUPPGIFTER -> PAGAR
      websiteCandidates: [{ status: 'PENDING', identityConfidence: 'LOW' }], // WEBBKALLA -> PAGAR
      annualReportDocuments: [{ status: 'OCR_REQUIRED' }], // ARSREDOVISNING -> BLOCKERAD
      boardMembers: [{ documentId: 'd1', verificationStatus: 'UNVERIFIED' }], // STYRELSE -> KRAVER_GRANSKNING
      hasCompletedContactSearchRun: true, // KONTAKT -> SOKT_INGA_FYND
    });
    expect(result.recommendedAction.actionType).toBe('REVIEW_BOARD');
  });

  it('BLOCKERAD (OCR_REQUIRED) vinner över PAGAR/SAKNAS när ingen KRAVER_GRANSKNING finns', () => {
    const result = computeBrfCompleteness({
      ...BASE,
      websiteCandidates: [{ status: 'PENDING', identityConfidence: 'LOW' }], // WEBBKALLA -> PAGAR
      annualReportDocuments: [{ status: 'OCR_REQUIRED' }], // ARSREDOVISNING -> BLOCKERAD
    });
    expect(result.recommendedAction).toMatchObject({
      actionType: 'RUN_OCR',
      label: 'Kör OCR',
    });
  });

  it('en genuint tom BRF (allt SAKNAS förutom grunduppgifter) rekommenderar det första kedjesteget', () => {
    const result = computeBrfCompleteness(BASE);
    expect(result.recommendedAction).toMatchObject({
      actionType: 'FIND_WEBSITE',
      sourceStep: 'WEBBKALLA',
    });
  });

  it('samtliga steg klara ger actionType NONE och requiresHumanApproval=false', () => {
    const result = computeBrfCompleteness({
      ...BASE,
      websiteCandidates: [{ status: 'CRAWLED', identityConfidence: 'HIGH' }],
      annualReportDocuments: [{ status: 'TEXT_EXTRACTED', fiscalYear: 2025 }],
      boardMembers: [{ documentId: 'd1', verificationStatus: 'VERIFIED' }],
      contacts: [{ verificationStatus: 'VERIFIED' }],
      agreementServices: [{ hasVerifiedEvidence: true }],
    });
    expect(result.recommendedAction).toMatchObject({
      actionType: 'NONE',
      requiresHumanApproval: false,
    });
  });

  it('BRF-024F DEL 19: ENDAST_HISTORISK rekommenderar FIND_ANNUAL_REPORT (återanvänder actionType, ingen ny)', () => {
    const result = computeBrfCompleteness({
      ...BASE,
      websiteCandidates: [{ status: 'CRAWLED', identityConfidence: 'HIGH' }],
      annualReportDocuments: [{ status: 'TEXT_EXTRACTED', fiscalYear: 2019 }],
      // Övriga steg medvetet KLARA - se motsvarande kommentar i
      // brf-completeness.spec.ts (annars vinner STYRELSE:s SAKNAS).
      boardMembers: [{ documentId: 'd1', verificationStatus: 'VERIFIED' }],
      contacts: [{ verificationStatus: 'VERIFIED' }],
      agreementServices: [{ hasVerifiedEvidence: true }],
    });
    expect(result.steps.find((s) => s.step === 'ARSREDOVISNING')?.status).toBe(
      'ENDAST_HISTORISK',
    );
    expect(result.recommendedAction).toMatchObject({
      actionType: 'FIND_ANNUAL_REPORT',
      sourceStep: 'ARSREDOVISNING',
    });
  });

  it('BRF-025B DEL 31: TV_BREDBAND KRAVER_GRANSKNING (väntande textfynd) rekommenderar COMPLETE_BROADBAND (återanvänder actionType, ingen ny)', () => {
    const result = computeBrfCompleteness({
      ...BASE,
      websiteCandidates: [{ status: 'CRAWLED', identityConfidence: 'HIGH' }],
      annualReportDocuments: [{ status: 'TEXT_EXTRACTED', fiscalYear: 2025 }],
      boardMembers: [{ documentId: 'd1', verificationStatus: 'VERIFIED' }],
      contacts: [{ verificationStatus: 'VERIFIED' }],
      hasPendingTvBroadbandFindings: true,
    });
    expect(result.steps.find((s) => s.step === 'TV_BREDBAND')?.status).toBe(
      'KRAVER_GRANSKNING',
    );
    expect(result.recommendedAction).toMatchObject({
      actionType: 'COMPLETE_BROADBAND',
      sourceStep: 'TV_BREDBAND',
      blocked: false,
    });
  });

  it('BRF-025C DEL 27/28: TV_BREDBAND GRANSKAT_EJ_VERIFIERAT rekommenderar INGET (allt granskat - COMPLETE_BROADBAND ska sluta föreslås)', () => {
    const result = computeBrfCompleteness({
      ...BASE,
      websiteCandidates: [{ status: 'CRAWLED', identityConfidence: 'HIGH' }],
      annualReportDocuments: [{ status: 'TEXT_EXTRACTED', fiscalYear: 2025 }],
      boardMembers: [{ documentId: 'd1', verificationStatus: 'VERIFIED' }],
      contacts: [{ verificationStatus: 'VERIFIED' }],
      agreementServices: [{ hasVerifiedEvidence: false }],
      hasPendingTvBroadbandFindings: false,
    });
    expect(result.steps.find((s) => s.step === 'TV_BREDBAND')?.status).toBe(
      'GRANSKAT_EJ_VERIFIERAT',
    );
    // Samtliga övriga steg medvetet KLARA -> om TV_BREDBAND felaktigt
    // fortsatte rekommenderas skulle den synas här. Istället: "Klar".
    expect(result.recommendedAction).toMatchObject({
      actionType: 'NONE',
      requiresHumanApproval: false,
    });
  });

  it('EXTRACT_BOARD markeras blocked=true om ingen extraherbar årsredovisningstext finns ännu', () => {
    const result = computeBrfCompleteness({
      ...BASE,
      websiteCandidates: [{ status: 'CRAWLED', identityConfidence: 'HIGH' }],
      // Ingen annualReportDocuments alls - STYRELSE är SAKNAS men EXTRACT_BOARD kan inte köras.
    });
    const styrelseCandidate = result.steps.find((s) => s.step === 'STYRELSE');
    expect(styrelseCandidate?.status).toBe('SAKNAS');
    // EXTRACT_BOARD är inte den övergripande rekommendationen eftersom
    // WEBBKALLA redan är klar men ARSREDOVISNING är SAKNAS (högre upp i kedjan
    // bland SAKNAS-kandidaterna) - kontrollera ändå att styrelsens egen
    // kandidat är blockerad via isActionStillApplicable.
    expect(
      isActionStillApplicable(
        {
          ...BASE,
          websiteCandidates: [
            { status: 'CRAWLED', identityConfidence: 'HIGH' },
          ],
        },
        result.steps,
        'EXTRACT_BOARD',
      ),
    ).toBe(false);
  });

  it('BRF-022C DEL 9: FIND_CONTACTS markeras blocked=true utan en APPROVED/CRAWLED webbkälla att söka i', () => {
    const input: BrfCompletenessInput = { ...BASE, websiteCandidates: [] };
    const result = computeBrfCompleteness(input);
    expect(isActionStillApplicable(input, result.steps, 'FIND_CONTACTS')).toBe(
      false,
    );
  });

  it('BRF-022C DEL 9: FIND_CONTACTS ÄR tillämplig när en APPROVED/CRAWLED webbkälla finns', () => {
    const input: BrfCompletenessInput = {
      ...BASE,
      websiteCandidates: [{ status: 'CRAWLED', identityConfidence: 'HIGH' }],
    };
    const result = computeBrfCompleteness(input);
    expect(isActionStillApplicable(input, result.steps, 'FIND_CONTACTS')).toBe(
      true,
    );
  });

  it('BRF-022C DEL 9: en tidigare PENDING webbkälla räcker INTE för FIND_CONTACTS (kräver APPROVED/CRAWLED, inte bara upptäckt)', () => {
    const input: BrfCompletenessInput = {
      ...BASE,
      websiteCandidates: [{ status: 'PENDING', identityConfidence: 'LOW' }],
    };
    const result = computeBrfCompleteness(input);
    expect(isActionStillApplicable(input, result.steps, 'FIND_CONTACTS')).toBe(
      false,
    );
  });
});

describe('isActionStillApplicable - BRF-022A DEL 15/23', () => {
  it('RUN_OCR är INTE tillämplig utan ett OCR_REQUIRED-dokument', () => {
    const input: BrfCompletenessInput = {
      ...BASE,
      annualReportDocuments: [{ status: 'EXTRACTION_FAILED' }],
    };
    const { steps } = computeBrfCompleteness(input);
    expect(isActionStillApplicable(input, steps, 'RUN_OCR')).toBe(false);
  });

  it('RUN_OCR ÄR tillämplig när ett dokument faktiskt kräver OCR', () => {
    const input: BrfCompletenessInput = {
      ...BASE,
      annualReportDocuments: [{ status: 'OCR_REQUIRED' }],
    };
    const { steps } = computeBrfCompleteness(input);
    expect(isActionStillApplicable(input, steps, 'RUN_OCR')).toBe(true);
  });

  it('REVIEW_BOARD är INTE tillämplig utan ett UNVERIFIED BoardMember', () => {
    const input: BrfCompletenessInput = {
      ...BASE,
      boardMembers: [{ documentId: 'd1', verificationStatus: 'VERIFIED' }],
    };
    const { steps } = computeBrfCompleteness(input);
    expect(isActionStillApplicable(input, steps, 'REVIEW_BOARD')).toBe(false);
  });

  it('REVIEW_BOARD ÄR tillämplig med ett UNVERIFIED BoardMember', () => {
    const input: BrfCompletenessInput = {
      ...BASE,
      boardMembers: [{ documentId: 'd1', verificationStatus: 'UNVERIFIED' }],
    };
    const { steps } = computeBrfCompleteness(input);
    expect(isActionStillApplicable(input, steps, 'REVIEW_BOARD')).toBe(true);
  });

  it('FIND_ANNUAL_REPORT är INTE tillämplig när en årsredovisning redan är klar', () => {
    const input: BrfCompletenessInput = {
      ...BASE,
      annualReportDocuments: [{ status: 'TEXT_EXTRACTED' }],
    };
    const { steps } = computeBrfCompleteness(input);
    expect(isActionStillApplicable(input, steps, 'FIND_ANNUAL_REPORT')).toBe(
      false,
    );
  });

  it('revalidering: en åtgärd som var tillämplig blir det inte längre efter en datauppdatering', () => {
    const before: BrfCompletenessInput = {
      ...BASE,
      boardMembers: [{ documentId: 'd1', verificationStatus: 'UNVERIFIED' }],
    };
    const beforeSteps = computeBrfCompleteness(before).steps;
    expect(isActionStillApplicable(before, beforeSteps, 'REVIEW_BOARD')).toBe(
      true,
    );

    // Någon granskade styrelsemedlemmen manuellt sedan work item skapades.
    const after: BrfCompletenessInput = {
      ...BASE,
      boardMembers: [{ documentId: 'd1', verificationStatus: 'VERIFIED' }],
    };
    const afterSteps = computeBrfCompleteness(after).steps;
    expect(isActionStillApplicable(after, afterSteps, 'REVIEW_BOARD')).toBe(
      false,
    );
  });

  it('NONE är aldrig tillämplig', () => {
    const { steps } = computeBrfCompleteness(BASE);
    expect(isActionStillApplicable(BASE, steps, 'NONE')).toBe(false);
  });
});
