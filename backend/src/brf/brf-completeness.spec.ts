import {
  BrfCompletenessInput,
  CompletenessStep,
  computeBrfCompleteness,
} from './brf-completeness';

/**
 * BRF-021D DEL 18: de tio fixturerna sprintuppdraget uttryckligen kräver,
 * plus några extra regressionstester för statusar som annars inte täcks
 * (SOKT_INGA_FYND, BLOCKERAD, REJECTED-only). Ren funktion - inga mocks,
 * ingen databas.
 */

const BASE: BrfCompletenessInput = {
  organisationNumber: null,
  hasBolagsverketOrganisation: false,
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

function stepStatus(
  result: ReturnType<typeof computeBrfCompleteness>,
  step: CompletenessStep,
) {
  return result.steps.find((s) => s.step === step)?.status;
}

describe('computeBrfCompleteness', () => {
  it('1) Endast Brf - organisationsnummer satt, inget annat', () => {
    const result = computeBrfCompleteness({
      ...BASE,
      organisationNumber: '556677-8899',
    });
    expect(stepStatus(result, 'GRUNDUPPGIFTER')).toBe('PAGAR');
    expect(stepStatus(result, 'WEBBKALLA')).toBe('SAKNAS');
    expect(stepStatus(result, 'ARSREDOVISNING')).toBe('SAKNAS');
    expect(stepStatus(result, 'STYRELSE')).toBe('SAKNAS');
    expect(stepStatus(result, 'KONTAKT')).toBe('SAKNAS');
    expect(stepStatus(result, 'TV_BREDBAND')).toBe('SAKNAS');
    expect(result.nextAction).toEqual({
      label: 'Jämför med Bolagsverket',
      step: 'GRUNDUPPGIFTER',
    });
    expect(result.completedSteps).toBe(0);
  });

  it('2) Brf + årsredovisning (textextraherad) - webbkälla saknas fortfarande', () => {
    const result = computeBrfCompleteness({
      ...BASE,
      organisationNumber: '556677-8899',
      hasBolagsverketOrganisation: true,
      annualReportDocuments: [{ status: 'TEXT_EXTRACTED', fiscalYear: 2025 }],
    });
    expect(stepStatus(result, 'GRUNDUPPGIFTER')).toBe('KLAR');
    expect(stepStatus(result, 'ARSREDOVISNING')).toBe('KLAR_AKTUELL');
    // Webbkälla kommer FÖRE årsredovisning i kedjan - även om
    // årsredovisningen redan är klar blir nästa steg webbkälla.
    expect(result.nextAction).toEqual({
      label: 'Leta efter webbplats',
      step: 'WEBBKALLA',
    });
  });

  it('3) OCR_REQUIRED - årsredovisning blockerad', () => {
    const result = computeBrfCompleteness({
      ...BASE,
      organisationNumber: '556677-8899',
      hasBolagsverketOrganisation: true,
      websiteCandidates: [{ status: 'APPROVED', identityConfidence: 'HIGH' }],
      annualReportDocuments: [{ status: 'OCR_REQUIRED' }],
    });
    expect(stepStatus(result, 'ARSREDOVISNING')).toBe('BLOCKERAD');
    expect(result.nextAction).toEqual({
      label: 'Kör OCR',
      step: 'ARSREDOVISNING',
    });
  });

  it('4) DocumentText klart - årsredovisning klar, nästa steg blir styrelse', () => {
    const result = computeBrfCompleteness({
      ...BASE,
      organisationNumber: '556677-8899',
      hasBolagsverketOrganisation: true,
      websiteCandidates: [{ status: 'APPROVED', identityConfidence: 'HIGH' }],
      annualReportDocuments: [{ status: 'TEXT_EXTRACTED', fiscalYear: 2025 }],
    });
    expect(stepStatus(result, 'ARSREDOVISNING')).toBe('KLAR_AKTUELL');
    expect(result.nextAction).toEqual({
      label: 'Extrahera styrelse',
      step: 'STYRELSE',
    });
  });

  it('5) Styrelse UNVERIFIED - kräver granskning', () => {
    const result = computeBrfCompleteness({
      ...BASE,
      organisationNumber: '556677-8899',
      hasBolagsverketOrganisation: true,
      websiteCandidates: [{ status: 'APPROVED', identityConfidence: 'HIGH' }],
      annualReportDocuments: [{ status: 'TEXT_EXTRACTED', fiscalYear: 2025 }],
      boardMembers: [{ documentId: 'doc-1', verificationStatus: 'UNVERIFIED' }],
    });
    expect(stepStatus(result, 'STYRELSE')).toBe('KRAVER_GRANSKNING');
    expect(result.nextAction).toEqual({
      label: 'Granska styrelse',
      step: 'STYRELSE',
    });
  });

  it('6) Styrelse VERIFIED - klar, nästa steg blir kontakt', () => {
    const result = computeBrfCompleteness({
      ...BASE,
      organisationNumber: '556677-8899',
      hasBolagsverketOrganisation: true,
      websiteCandidates: [{ status: 'APPROVED', identityConfidence: 'HIGH' }],
      annualReportDocuments: [{ status: 'TEXT_EXTRACTED', fiscalYear: 2025 }],
      boardMembers: [{ documentId: 'doc-1', verificationStatus: 'VERIFIED' }],
    });
    expect(stepStatus(result, 'STYRELSE')).toBe('KLAR');
    expect(result.nextAction).toEqual({
      label: 'Leta kontaktuppgifter',
      step: 'KONTAKT',
    });
  });

  it('7) Kontakt UNVERIFIED - kräver granskning', () => {
    const result = computeBrfCompleteness({
      ...BASE,
      organisationNumber: '556677-8899',
      hasBolagsverketOrganisation: true,
      websiteCandidates: [{ status: 'APPROVED', identityConfidence: 'HIGH' }],
      annualReportDocuments: [{ status: 'TEXT_EXTRACTED', fiscalYear: 2025 }],
      boardMembers: [{ documentId: 'doc-1', verificationStatus: 'VERIFIED' }],
      contacts: [{ verificationStatus: 'UNVERIFIED' }],
      hasCompletedContactSearchRun: true,
    });
    expect(stepStatus(result, 'KONTAKT')).toBe('KRAVER_GRANSKNING');
    expect(result.nextAction).toEqual({
      label: 'Granska kontaktuppgifter',
      step: 'KONTAKT',
    });
  });

  it('8) Kontakt VERIFIED - klar, nästa steg blir TV/bredband', () => {
    const result = computeBrfCompleteness({
      ...BASE,
      organisationNumber: '556677-8899',
      hasBolagsverketOrganisation: true,
      websiteCandidates: [{ status: 'APPROVED', identityConfidence: 'HIGH' }],
      annualReportDocuments: [{ status: 'TEXT_EXTRACTED', fiscalYear: 2025 }],
      boardMembers: [{ documentId: 'doc-1', verificationStatus: 'VERIFIED' }],
      contacts: [{ verificationStatus: 'VERIFIED' }],
    });
    expect(stepStatus(result, 'KONTAKT')).toBe('KLAR');
    expect(result.nextAction).toEqual({
      label: 'Komplettera TV/bredband',
      step: 'TV_BREDBAND',
    });
  });

  it('9) Agreement finns - TV/bredband klart, samtliga steg klara', () => {
    const result = computeBrfCompleteness({
      ...BASE,
      organisationNumber: '556677-8899',
      hasBolagsverketOrganisation: true,
      websiteCandidates: [{ status: 'APPROVED', identityConfidence: 'HIGH' }],
      annualReportDocuments: [{ status: 'TEXT_EXTRACTED', fiscalYear: 2025 }],
      boardMembers: [{ documentId: 'doc-1', verificationStatus: 'VERIFIED' }],
      contacts: [{ verificationStatus: 'VERIFIED' }],
      agreementServices: [{ hasVerifiedEvidence: true }],
    });
    expect(stepStatus(result, 'TV_BREDBAND')).toBe('KLAR');
    expect(result.nextAction).toEqual({ label: 'Klar', step: null });
    expect(result.completedSteps).toBe(6);
  });

  it('10) Fullständigt case - realistisk golden path, samtliga sex steg klara', () => {
    const result = computeBrfCompleteness({
      organisationNumber: '716411-6597',
      hasBolagsverketOrganisation: true,
      websiteCandidates: [
        { status: 'CRAWLED', identityConfidence: 'VERY_HIGH' },
      ],
      hasCompletedWebsiteDiscoveryRun: true,
      annualReportDocuments: [
        { status: 'TEXT_EXTRACTED', fiscalYear: 2024 },
        { status: 'INDEXED', fiscalYear: 2025 },
      ],
      hasPendingAnnualReportCandidate: false,
      boardMembers: [
        { documentId: 'doc-2020', verificationStatus: 'VERIFIED' },
        { documentId: null, verificationStatus: 'VERIFIED' },
      ],
      contacts: [{ verificationStatus: 'VERIFIED' }],
      hasCompletedContactSearchRun: true,
      agreementServices: [{ hasVerifiedEvidence: true }],
      hasPendingTvBroadbandFindings: false,
    });
    expect(result.completedSteps).toBe(6);
    expect(result.totalSteps).toBe(6);
    expect(result.nextAction).toEqual({ label: 'Klar', step: null });
    expect(
      result.steps.every(
        (s) => s.status === 'KLAR' || s.status === 'KLAR_AKTUELL',
      ),
    ).toBe(true);
    expect(result.annualReportCurrency).toEqual({
      latestKnownYear: 2025,
      currency: 'CURRENT_PRIORITY',
      hasDocumentWithUnknownYear: false,
    });
  });

  // ---------------------------------------------------------------------
  // Extra regressionstester - statusar de 10 obligatoriska fixturerna inte
  // ensamma täcker.
  // ---------------------------------------------------------------------

  it('Webbkälla SOKT_INGA_FYND skiljs från SAKNAS (INTE SÖKT)', () => {
    const notSearched = computeBrfCompleteness({
      ...BASE,
      organisationNumber: '1',
    });
    expect(stepStatus(notSearched, 'WEBBKALLA')).toBe('SAKNAS');

    const searchedNoFindings = computeBrfCompleteness({
      ...BASE,
      organisationNumber: '1',
      hasCompletedWebsiteDiscoveryRun: true,
    });
    expect(stepStatus(searchedNoFindings, 'WEBBKALLA')).toBe('SOKT_INGA_FYND');
  });

  it('Kontakt SOKT_INGA_FYND (Väderkvarnen-mönstret: sökt men 0 fynd) skiljs från INTE SÖKT', () => {
    const notSearched = computeBrfCompleteness({
      ...BASE,
      organisationNumber: '1',
    });
    expect(stepStatus(notSearched, 'KONTAKT')).toBe('SAKNAS');

    const searchedNoFindings = computeBrfCompleteness({
      ...BASE,
      organisationNumber: '1',
      hasCompletedContactSearchRun: true,
    });
    expect(stepStatus(searchedNoFindings, 'KONTAKT')).toBe('SOKT_INGA_FYND');
  });

  it('TV_BREDBAND: SAKNAS/GRANSKAT_EJ_VERIFIERAT/KLAR skiljs åt utifrån verifierad fältevidens (BRF-025A DEL 26, BRF-025C DEL 27/28)', () => {
    const none = computeBrfCompleteness({ ...BASE, organisationNumber: '1' });
    expect(stepStatus(none, 'TV_BREDBAND')).toBe('SAKNAS');

    // BRF-025C DEL 27/28: en tjänst finns, granskad (INFERRED, ej
    // oberoende VERIFIED), och INGET textfynd väntar längre -> INTE
    // längre KRAVER_GRANSKNING (det skulle felaktigt antyda att något
    // fortfarande återstår att göra) utan ett eget, ärligt
    // GRANSKAT_EJ_VERIFIERAT-läge.
    const reviewedNotVerified = computeBrfCompleteness({
      ...BASE,
      organisationNumber: '1',
      agreementServices: [{ hasVerifiedEvidence: false }],
    });
    expect(stepStatus(reviewedNotVerified, 'TV_BREDBAND')).toBe(
      'GRANSKAT_EJ_VERIFIERAT',
    );

    const verified = computeBrfCompleteness({
      ...BASE,
      organisationNumber: '1',
      agreementServices: [
        { hasVerifiedEvidence: false },
        { hasVerifiedEvidence: true },
      ],
    });
    expect(stepStatus(verified, 'TV_BREDBAND')).toBe('KLAR');
  });

  it('TV_BREDBAND: tjänst finns MEN andra textfynd väntar fortfarande -> KRAVER_GRANSKNING, inte GRANSKAT_EJ_VERIFIERAT (BRF-025C DEL 27)', () => {
    const stillPending = computeBrfCompleteness({
      ...BASE,
      organisationNumber: '1',
      agreementServices: [{ hasVerifiedEvidence: false }],
      hasPendingTvBroadbandFindings: true,
    });
    expect(stepStatus(stillPending, 'TV_BREDBAND')).toBe('KRAVER_GRANSKNING');
  });

  // BRF-025B DEL 30: ett ExtractedFinding väntar på granskning men har
  // ännu inte godkänts till någon AgreementService - ska INTE visas som
  // SAKNAS (som antyder att inget alls hittats).
  it('TV_BREDBAND: väntande textfynd utan godkänd AgreementService -> KRAVER_GRANSKNING, inte SAKNAS', () => {
    const pendingFinding = computeBrfCompleteness({
      ...BASE,
      organisationNumber: '1',
      hasPendingTvBroadbandFindings: true,
    });
    expect(stepStatus(pendingFinding, 'TV_BREDBAND')).toBe('KRAVER_GRANSKNING');

    const noneAtAll = computeBrfCompleteness({
      ...BASE,
      organisationNumber: '1',
      hasPendingTvBroadbandFindings: false,
    });
    expect(stepStatus(noneAtAll, 'TV_BREDBAND')).toBe('SAKNAS');

    // Redan minst en AgreementService -> väntande textfynd spelar ingen
    // roll längre, den befintliga fältevidens-baserade regeln avgör.
    const alreadyHasService = computeBrfCompleteness({
      ...BASE,
      organisationNumber: '1',
      agreementServices: [{ hasVerifiedEvidence: false }],
      hasPendingTvBroadbandFindings: true,
    });
    expect(stepStatus(alreadyHasService, 'TV_BREDBAND')).toBe(
      'KRAVER_GRANSKNING',
    );
  });

  // BRF-024F DEL 18/24 (#11/#12): den nya aktualitetsuppdelningen av
  // ARSREDOVISNING - en 2020-årsredovisning får ALDRIG göra steget
  // "aktuellt klart".
  it('DEL 24.11: endast en historisk årsredovisning (2020) -> ENDAST_HISTORISK, INTE klar, rekommenderar FIND_ANNUAL_REPORT (ingen ny actionType)', () => {
    const result = computeBrfCompleteness({
      ...BASE,
      organisationNumber: '1',
      hasBolagsverketOrganisation: true,
      websiteCandidates: [{ status: 'CRAWLED', identityConfidence: 'HIGH' }],
      annualReportDocuments: [{ status: 'TEXT_EXTRACTED', fiscalYear: 2020 }],
      // Övriga steg medvetet KLARA så ENDAST_HISTORISK isoleras som den
      // enda utestående frågan (annars vinner t.ex. STYRELSE:s SAKNAS,
      // som rankas högre - ett separat, korrekt beteende, inte det denna
      // testfixtur avser att bevisa).
      boardMembers: [{ documentId: 'd1', verificationStatus: 'VERIFIED' }],
      contacts: [{ verificationStatus: 'VERIFIED' }],
      agreementServices: [{ hasVerifiedEvidence: true }],
    });
    expect(stepStatus(result, 'ARSREDOVISNING')).toBe('ENDAST_HISTORISK');
    expect(result.recommendedAction.actionType).toBe('FIND_ANNUAL_REPORT');
    expect(result.annualReportCurrency).toEqual({
      latestKnownYear: 2020,
      currency: 'HISTORICAL',
      hasDocumentWithUnknownYear: false,
    });
  });

  it('DEL 24.12: en 2025-årsredovisning -> KLAR_AKTUELL, räknas som klar', () => {
    const result = computeBrfCompleteness({
      ...BASE,
      organisationNumber: '1',
      annualReportDocuments: [{ status: 'TEXT_EXTRACTED', fiscalYear: 2025 }],
    });
    expect(stepStatus(result, 'ARSREDOVISNING')).toBe('KLAR_AKTUELL');
    expect(result.completedSteps).toBe(1);
  });

  it('en importerad årsredovisning UTAN fastställt årtal -> KRAVER_GRANSKNING, aldrig gissad som aktuell', () => {
    const result = computeBrfCompleteness({
      ...BASE,
      organisationNumber: '1',
      annualReportDocuments: [{ status: 'TEXT_EXTRACTED' }],
    });
    expect(stepStatus(result, 'ARSREDOVISNING')).toBe('KRAVER_GRANSKNING');
    expect(result.annualReportCurrency.currency).toBe('UNKNOWN');
  });

  it('en väntande DocumentCandidate -> ARSREDOVISNING KRAVER_GRANSKNING (inte längre PAGAR)', () => {
    const result = computeBrfCompleteness({
      ...BASE,
      organisationNumber: '1',
      hasPendingAnnualReportCandidate: true,
    });
    expect(stepStatus(result, 'ARSREDOVISNING')).toBe('KRAVER_GRANSKNING');
  });

  it('Webbkälla BLOCKERAD vid identitetskonflikt', () => {
    const result = computeBrfCompleteness({
      ...BASE,
      organisationNumber: '1',
      websiteCandidates: [
        { status: 'PENDING', identityConfidence: 'CONFLICT' },
      ],
    });
    expect(stepStatus(result, 'WEBBKALLA')).toBe('BLOCKERAD');
  });

  it('Styrelse med ENDAST avvisade/inaktuella fynd räknas som SAKNAS, inte KLAR', () => {
    const result = computeBrfCompleteness({
      ...BASE,
      organisationNumber: '1',
      boardMembers: [
        { documentId: null, verificationStatus: 'REJECTED' },
        { documentId: null, verificationStatus: 'OUTDATED' },
      ],
    });
    expect(stepStatus(result, 'STYRELSE')).toBe('SAKNAS');
  });

  it('Kontakt: en UNVERIFIED vinner över en samtidig VERIFIED (kräver ändå granskning)', () => {
    const result = computeBrfCompleteness({
      ...BASE,
      organisationNumber: '1',
      contacts: [
        { verificationStatus: 'VERIFIED' },
        { verificationStatus: 'UNVERIFIED' },
      ],
    });
    expect(stepStatus(result, 'KONTAKT')).toBe('KRAVER_GRANSKNING');
  });
});

describe('BRF-113B (datacompletion sync): STYRELSE = kanonisk "aktuellast verifierade styrelse"', () => {
  const policy = { primaryYear: 2031, fallbackYear: 2030 };
  const doc = (
    over: Partial<BrfCompletenessInput['boardMembers'][number]>,
  ) => ({
    documentId: 'd',
    verificationStatus: 'VERIFIED' as const,
    ...over,
  });

  it('godkänd primärårsstyrelse => KLAR med år; policyn är dynamisk', () => {
    const r = computeBrfCompleteness({
      ...BASE,
      policy,
      boardMembers: [
        doc({ role: 'ORDFORANDE', reportingYear: 2031, appliedAt: new Date() }),
      ],
    });
    const s = r.steps.find((x) => x.step === 'STYRELSE')!;
    expect(s.status).toBe('KLAR');
    expect(s.year).toBe(2031);
  });
  it('endast reservåret => KLAR (reservår); äldre än reservåret => ENDAST_HISTORISK, aldrig klart steg', () => {
    const fb = computeBrfCompleteness({
      ...BASE,
      policy,
      boardMembers: [doc({ reportingYear: 2030 })],
    });
    expect(fb.steps.find((x) => x.step === 'STYRELSE')!.status).toBe('KLAR');
    expect(fb.steps.find((x) => x.step === 'STYRELSE')!.year).toBe(2030);
    const old = computeBrfCompleteness({
      ...BASE,
      policy,
      boardMembers: [doc({ reportingYear: 2026, appliedAt: new Date() })],
    });
    const s = old.steps.find((x) => x.step === 'STYRELSE')!;
    expect(s.status).toBe('ENDAST_HISTORISK');
    expect(old.completedSteps).toBe(0);
  });
  it('primärår vinner över reservår när båda finns', () => {
    const r = computeBrfCompleteness({
      ...BASE,
      policy,
      boardMembers: [
        doc({ reportingYear: 2030 }),
        doc({ reportingYear: 2031 }),
      ],
    });
    expect(r.steps.find((x) => x.step === 'STYRELSE')!.year).toBe(2031);
  });
  it('väntande BRF-114-observationer => KRAVER_GRANSKNING; revisor/valberedning utan styrelse => SAKNAS; endast avvisade => SAKNAS', () => {
    const pending = computeBrfCompleteness({
      ...BASE,
      policy,
      hasPendingBoardFindings: true,
    });
    expect(pending.steps.find((x) => x.step === 'STYRELSE')!.status).toBe(
      'KRAVER_GRANSKNING',
    );
    const aud = computeBrfCompleteness({
      ...BASE,
      policy,
      boardMembers: [
        { documentId: null, verificationStatus: 'VERIFIED', role: 'REVISOR' },
        {
          documentId: null,
          verificationStatus: 'VERIFIED',
          role: 'VALBEREDNING',
        },
      ],
    });
    expect(aud.steps.find((x) => x.step === 'STYRELSE')!.status).toBe('SAKNAS');
    const rej = computeBrfCompleteness({
      ...BASE,
      policy,
      boardMembers: [
        { documentId: null, verificationStatus: 'REJECTED', role: 'LEDAMOT' },
      ],
    });
    expect(rej.steps.find((x) => x.step === 'STYRELSE')!.status).toBe('SAKNAS');
  });
  it('ogranskad historisk dokumentrad (utanför policyn) ger inte KRAVER_GRANSKNING', () => {
    const r = computeBrfCompleteness({
      ...BASE,
      policy,
      boardMembers: [
        doc({ reportingYear: 2020, verificationStatus: 'UNVERIFIED' }),
      ],
    });
    expect(r.steps.find((x) => x.step === 'STYRELSE')!.status).toBe(
      'ENDAST_HISTORISK',
    );
  });
  it('KONTAKT: förvaltarkontakt räknas inte; föreningskontakt räknas', () => {
    const mgr = computeBrfCompleteness({
      ...BASE,
      policy,
      contacts: [
        { verificationStatus: 'VERIFIED', category: 'MANAGING_AGENT' },
      ],
    });
    expect(mgr.steps.find((x) => x.step === 'KONTAKT')!.status).not.toBe(
      'KLAR',
    );
    const own = computeBrfCompleteness({
      ...BASE,
      policy,
      contacts: [{ verificationStatus: 'VERIFIED', category: 'BRF_GENERAL' }],
    });
    expect(own.steps.find((x) => x.step === 'KONTAKT')!.status).toBe('KLAR');
  });
  it('ARSREDOVISNING följer samma policy: primärår => KLAR_AKTUELL med år', () => {
    const r = computeBrfCompleteness({
      ...BASE,
      policy,
      annualReportDocuments: [{ status: 'TEXT_EXTRACTED', fiscalYear: 2031 }],
    });
    const s = r.steps.find((x) => x.step === 'ARSREDOVISNING')!;
    expect(s.status).toBe('KLAR_AKTUELL');
    expect(s.year).toBe(2031);
  });
});
