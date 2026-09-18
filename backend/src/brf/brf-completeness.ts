/**
 * BRF-021D: den delade, RENA statusmotorn för en BRF:s arbetsflöde
 * (grunduppgifter → webbkälla → årsredovisning → styrelse → kontakt →
 * TV/bredband). Ingen databasåtkomst i denna fil - se
 * brf-completeness.service.ts för den batchade hämtningen. Samma regler
 * används av /brfs, BRF-detaljsidan och Dashboard (DEL 17) - ingen
 * separat frontend-tolkning av samma logik.
 *
 * GRUNDPRINCIP (DEL 2): status härleds ENDAST från verklig, redan lagrad
 * data - ingen AI, ingen gissning. "KLAR" används ALDRIG om datan bara
 * delvis finns (DEL 3).
 */

import {
  deriveRecommendedAction,
  RecommendedAction,
} from './brf-recommended-action';
import {
  CURRENT_PRIORITY_YEAR,
  summarizeAnnualReportCurrency,
  AnnualReportCurrencySummary,
} from './annual-report-currency';

export const COMPLETENESS_STEPS = [
  'GRUNDUPPGIFTER',
  'WEBBKALLA',
  'ARSREDOVISNING',
  'STYRELSE',
  'KONTAKT',
  'TV_BREDBAND',
] as const;

export type CompletenessStep = (typeof COMPLETENESS_STEPS)[number];

// BRF-021D-tillägget: kontaktsteget måste kunna skilja "aldrig sökt" från
// "sökt men inga fynd" - `SOKT_INGA_FYND` generaliseras till alla steg som
// har ett verkligt, loggat sökförsök (webbkälla via
// ExternalSourceDiscoveryRun, kontakt via BoardContactSearchRun) istället
// för att vara ett kontakt-specifikt specialvärde.
export type CompletenessStatus =
  | 'KLAR'
  | 'PAGAR'
  | 'KRAVER_GRANSKNING'
  | 'SAKNAS'
  | 'SOKT_INGA_FYND'
  | 'BLOCKERAD'
  // BRF-024F DEL 18: ENDAST för ARSREDOVISNING - "klar" innebar tidigare
  // ENDAST att ett textextraherat dokument fanns, oavsett hur gammalt.
  // En 2020-årsredovisning fick INTE längre få steget att framstå som
  // "aktuellt klart" (den nya produktregeln, DEL 3) - se
  // computeArsredovisning() nedan för den fullständiga uppdelningen.
  | 'KLAR_AKTUELL'
  | 'ENDAST_HISTORISK'
  // BRF-025C DEL 27/28: ENDAST för TV_BREDBAND - en tjänst finns, byggd
  // uteslutande på maskinellt föreslagna (INFERRED) fält som en människa
  // GRANSKAT och godkänt per fält, men INGEN oberoende verifiering
  // (`DataQuality=VERIFIED`) finns ännu. Skiljer sig medvetet från
  // KRAVER_GRANSKNING (som betyder "något väntar fortfarande på att
  // granskas") - se computeTvBredband() nedan.
  | 'GRANSKAT_EJ_VERIFIERAT';

export interface StepStatus {
  step: CompletenessStep;
  status: CompletenessStatus;
  /** Kort, konkret svensk förklaring - t.ex. "Sökt 2026-08-20 - inga fynd". */
  detail: string;
  /**
   * BRF-113B (datacompletion sync): källans årsredovisningsår när statusen
   * härleds ur ett dokument (t.ex. STYRELSE "Klar (2025)", ARSREDOVISNING
   * "Klar (2025)"). Utelämnas när året inte är meningsfullt.
   */
  year?: number;
}

export interface NextAction {
  label: string;
  step: CompletenessStep | null;
}

export interface BrfCompleteness {
  steps: StepStatus[];
  /**
   * BRF-021D:s ursprungliga, enkla fält - bevarat OFÖRÄNDRAT i formen för
   * bakåtkompatibilitet med befintliga konsumenter (BRF-detaljsidans
   * gamla kort, /brfs-kolumnen), men beräknas numera FRÅN
   * `recommendedAction` (BRF-022A) istället för en egen, enklare regel -
   * se brf-recommended-action.ts för varför den gamla "första icke-klara
   * steget i kedjeordning"-regeln ersattes.
   */
  nextAction: NextAction;
  /** BRF-022A: den nya, semantiskt prioriterade rekommendationen med full metadata - se brf-recommended-action.ts. */
  recommendedAction: RecommendedAction;
  completedSteps: number;
  totalSteps: number;
  /** BRF-024F DEL 16/17: "Senaste årsredovisning"-läsmodellen - byggd från EXAKT samma annualReportDocuments som redan hämtas för ARSREDOVISNING-steget, ingen ny fråga. */
  annualReportCurrency: AnnualReportCurrencySummary;
}

// ---------------------------------------------------------------------
// Indata - redan hämtade, minimala projektioner (se
// brf-completeness.service.ts). Håll dessa typer SMALA - bara det denna
// fils regler faktiskt behöver, aldrig hela Prisma-modeller.
// ---------------------------------------------------------------------

type ExternalSourceCandidateStatus =
  | 'PENDING'
  | 'APPROVED'
  | 'REJECTED'
  | 'CRAWLED'
  | 'CRAWL_FAILED'
  // BRF-072A: kandidatens URL motsvarar redan Brf.website - lika "klart"
  // som APPROVED/CRAWLED för webbkälle-fullständighet (se computeWebbkalla).
  | 'SAME_AS_CURRENT';
type IdentityConfidence = 'LOW' | 'MEDIUM' | 'HIGH' | 'VERY_HIGH' | 'CONFLICT';
type DocumentStatusInput =
  | 'UPLOADED'
  | 'TEXT_EXTRACTED'
  | 'OCR_REQUIRED'
  | 'OCR_RUNNING'
  | 'EXTRACTION_FAILED'
  | 'INDEXED';
// BRF-039: 'CORRECTED' listas för typtrohet mot det delade Prisma-enumet
// (samma VerificationStatus används av ExtractedFinding/BoardMember/
// BrfContact/ExternalSourceFinding) - BoardMember/BrfContact sätter i
// praktiken ALDRIG detta värde (BRF-039:s korrigeringsflöde gäller bara
// ExtractedFinding), men typen måste ändå vara uttömmande. Behandlas
// implicit som "ej verifierat" nedan, precis som REJECTED/OUTDATED redan
// gör (ingen explicit specialhantering behövs).
type VerificationStatusInput =
  'UNVERIFIED' | 'VERIFIED' | 'REJECTED' | 'OUTDATED' | 'CORRECTED';
type BoardRoleInput =
  | 'ORDFORANDE'
  | 'VICE_ORDFORANDE'
  | 'KASSOR'
  | 'SEKRETERARE'
  | 'LEDAMOT'
  | 'SUPPLEANT'
  | 'REVISOR'
  | 'VALBEREDNING'
  | 'OVRIG';
type ContactCategoryInput = 'BRF_GENERAL' | 'BOARD_ROLE' | 'MANAGING_AGENT';

/**
 * BRF-113B (datacompletion sync): årspolicyn för dokumentbaserad status -
 * SAMMA central policy som "Aktuellast verifierade styrelse" (BRF-114,
 * board-year-policy.ts) och Dokumentfynd använder. Lämnas den tom faller
 * motorn tillbaka på annual-report-currency.ts:s CURRENT_PRIORITY_YEAR
 * (bakåtkompatibelt för äldre fixturer) - produktionsvägen
 * (brf-completeness.service.ts) skickar ALLTID policyn.
 */
export interface CompletenessYearPolicy {
  primaryYear: number;
  fallbackYear: number;
}

export interface BrfCompletenessInput {
  organisationNumber: string | null;
  hasBolagsverketOrganisation: boolean;

  websiteCandidates: {
    status: ExternalSourceCandidateStatus;
    identityConfidence: IdentityConfidence;
  }[];
  hasCompletedWebsiteDiscoveryRun: boolean;

  // BRF-024F DEL 4/18: fiscalYear är OPTIONELLT (inte alla anropare/
  // fixturer skickar det) - frånvaro tolkas som "okänt årtal", ALDRIG
  // som aktuellt eller historiskt (se annual-report-currency.ts).
  annualReportDocuments: {
    status: DocumentStatusInput;
    fiscalYear?: number | null;
  }[];
  hasPendingAnnualReportCandidate: boolean;

  boardMembers: {
    documentId: string | null;
    verificationStatus: VerificationStatusInput;
    /** BRF-113B: revisor/valberedning är aldrig styrelse. Utelämnad = styrelseroll (äldre fixturer). */
    role?: BoardRoleInput;
    /** BRF-113B: årsredovisningens år för dokumentrader (documentId != null). */
    reportingYear?: number | null;
    /** BRF-113B: satt när raden är explicit godkänd (BRF-049/BRF-114 apply). */
    appliedAt?: Date | string | null;
  }[];
  /**
   * BRF-113B: minst en BOARD_MEMBER_MENTION-observation (BRF-114) väntar på
   * granskning för en årsredovisning inom policyåren - "styrelseuppgifter
   * hittade, väntar på granskning" får aldrig visas som SAKNAS.
   */
  hasPendingBoardFindings?: boolean;

  contacts: {
    verificationStatus: VerificationStatusInput;
    /** BRF-113B: förvaltarkontakt (MANAGING_AGENT) räknas aldrig som BRF-gemensam kontakt. */
    category?: ContactCategoryInput;
  }[];
  hasCompletedContactSearchRun: boolean;
  policy?: CompletenessYearPolicy;

  // BRF-025A DEL 26: en rad per AgreementService kopplad till BRF:en,
  // `hasVerifiedEvidence` = minst en icke-retraherad fältevidensrad med
  // dataQuality=VERIFIED - skiljer "registrerad men aldrig verifierad" från
  // "verifierad", istället för bara "finns/finns inte".
  agreementServices: { hasVerifiedEvidence: boolean }[];

  // BRF-025B DEL 30: sant om minst ett ExtractedFinding (TV/bredband-
  // observationstyp) finns för BRF:en UTAN att ha lett till en godkänd
  // AgreementService ännu - "textfynd väntar på mänsklig granskning" ska
  // aldrig visas som SAKNAS (som antyder att inget alls hittats).
  hasPendingTvBroadbandFindings: boolean;
}

function computeGrunduppgifter(input: BrfCompletenessInput): StepStatus {
  if (!input.organisationNumber) {
    return {
      step: 'GRUNDUPPGIFTER',
      status: 'SAKNAS',
      detail: 'Organisationsnummer saknas.',
    };
  }
  if (!input.hasBolagsverketOrganisation) {
    return {
      step: 'GRUNDUPPGIFTER',
      status: 'PAGAR',
      detail: 'Ej ännu jämförd mot Bolagsverket.',
    };
  }
  return {
    step: 'GRUNDUPPGIFTER',
    status: 'KLAR',
    detail: 'Bekräftad mot Bolagsverket.',
  };
}

function computeWebbkalla(input: BrfCompletenessInput): StepStatus {
  const { websiteCandidates } = input;
  const approvedOrCrawled = websiteCandidates.some(
    (c) =>
      c.status === 'APPROVED' ||
      c.status === 'CRAWLED' ||
      c.status === 'SAME_AS_CURRENT',
  );
  if (approvedOrCrawled) {
    return {
      step: 'WEBBKALLA',
      status: 'KLAR',
      detail: 'Verifierad webbkälla registrerad.',
    };
  }
  const hasConflict = websiteCandidates.some(
    (c) => c.identityConfidence === 'CONFLICT',
  );
  if (hasConflict) {
    return {
      step: 'WEBBKALLA',
      status: 'BLOCKERAD',
      detail: 'Identitetskonflikt kräver manuell granskning.',
    };
  }
  const hasPending = websiteCandidates.some((c) => c.status === 'PENDING');
  if (hasPending) {
    return {
      step: 'WEBBKALLA',
      status: 'PAGAR',
      detail: 'Kandidat väntar på granskning.',
    };
  }
  if (input.hasCompletedWebsiteDiscoveryRun) {
    return {
      step: 'WEBBKALLA',
      status: 'SOKT_INGA_FYND',
      detail: 'Sökning genomförd - ingen webbplats hittad.',
    };
  }
  return {
    step: 'WEBBKALLA',
    status: 'SAKNAS',
    detail: 'Ingen sökning gjord ännu.',
  };
}

/**
 * BRF-024F DEL 18: en 2020-årsredovisning får inte längre göra steget
 * "aktuellt klart" - se annual-report-currency.ts för den delade regeln.
 * `KRAVER_GRANSKNING` här täcker TVÅ skilda, men lika åtgärdbara, lägen:
 * en väntande kandidat (aldrig importerad) ELLER ett redan importerat
 * dokument utan säkert fastställt årtal (DEL 4 - "gissa aldrig").
 */
function computeArsredovisningCurrency(
  input: BrfCompletenessInput,
  readyDocs: { fiscalYear?: number | null }[],
): StepStatus {
  const summary = summarizeAnnualReportCurrency(
    readyDocs.map((d) => ({ fiscalYear: d.fiscalYear ?? null })),
    input.policy?.primaryYear,
  );
  if (summary.currency === 'UNKNOWN') {
    return {
      step: 'ARSREDOVISNING',
      status: 'KRAVER_GRANSKNING',
      detail:
        'Textextraherad årsredovisning finns, men räkenskapsår kunde inte fastställas - kräver granskning.',
    };
  }
  if (summary.currency === 'HISTORICAL') {
    return {
      step: 'ARSREDOVISNING',
      status: 'ENDAST_HISTORISK',
      detail: `Senaste kända årsredovisning är från ${summary.latestKnownYear} - inte tillräckligt aktuellt underlag.`,
    };
  }
  return {
    step: 'ARSREDOVISNING',
    status: 'KLAR_AKTUELL',
    detail: `Aktuell årsredovisning finns (${summary.latestKnownYear}).`,
    year: summary.latestKnownYear ?? undefined,
  };
}

function computeArsredovisning(input: BrfCompletenessInput): StepStatus {
  const docs = input.annualReportDocuments;
  const readyDocs = docs.filter(
    (d) => d.status === 'TEXT_EXTRACTED' || d.status === 'INDEXED',
  );
  if (readyDocs.length > 0) {
    return computeArsredovisningCurrency(input, readyDocs);
  }
  if (docs.some((d) => d.status === 'OCR_REQUIRED')) {
    return {
      step: 'ARSREDOVISNING',
      status: 'BLOCKERAD',
      detail: 'OCR krävs - dokumentet är skannat.',
    };
  }
  if (docs.some((d) => d.status === 'OCR_RUNNING')) {
    return {
      step: 'ARSREDOVISNING',
      status: 'PAGAR',
      detail: 'OCR pågår.',
    };
  }
  if (docs.some((d) => d.status === 'EXTRACTION_FAILED')) {
    return {
      step: 'ARSREDOVISNING',
      status: 'BLOCKERAD',
      detail: 'Textextraktion misslyckades.',
    };
  }
  if (docs.some((d) => d.status === 'UPLOADED')) {
    return {
      step: 'ARSREDOVISNING',
      status: 'PAGAR',
      detail: 'Uppladdad, väntar på textextraktion.',
    };
  }
  if (input.hasPendingAnnualReportCandidate) {
    // BRF-024F DEL 18: en väntande kandidat "kräver granskning" (en
    // människa måste godkänna/avvisa den), inte "pågår" - samma
    // statusbetydelse som STYRELSE/KONTAKT redan använder för samma sorts
    // väntande fynd.
    return {
      step: 'ARSREDOVISNING',
      status: 'KRAVER_GRANSKNING',
      detail: 'Dokumentkandidat väntar på granskning.',
    };
  }
  return {
    step: 'ARSREDOVISNING',
    status: 'SAKNAS',
    detail: 'Ingen årsredovisning hittad ännu.',
  };
}

const NON_BOARD_ROLES: BoardRoleInput[] = ['REVISOR', 'VALBEREDNING'];

/**
 * BRF-113B (datacompletion sync): STYRELSE härleds med SAMMA semantik som
 * "Aktuellast verifierade styrelse" (BRF-114, board-year-policy.ts):
 *
 *   KLAR              en godkänd/verifierad styrelse finns - antingen aktuella
 *                     (webb-/manuella) VERIFIED-rader, eller dokumentrader
 *                     (appliedAt eller VERIFIED) från primaryYear, annars
 *                     primaryYear-1 som reserv. `year` anger källåret.
 *   KRAVER_GRANSKNING ogranskade rader inom policyåren eller väntande
 *                     BRF-114-observationer.
 *   ENDAST_HISTORISK  bara dokumentrader från år äldre än reservåret.
 *   SAKNAS            inget, eller enbart avvisade/inaktuella fynd.
 *
 * Revisor/valberedning räknas aldrig. Dokumentrader utan känt år behandlas
 * försiktigt som "inom policyn" (aldrig som aktuellast om ett årsdaterat
 * alternativ finns).
 */
function computeStyrelse(input: BrfCompletenessInput): StepStatus {
  const policy = input.policy ?? {
    primaryYear: CURRENT_PRIORITY_YEAR,
    fallbackYear: CURRENT_PRIORITY_YEAR - 1,
  };
  const members = input.boardMembers.filter(
    (m) => !m.role || !NON_BOARD_ROLES.includes(m.role),
  );
  const isApproved = (m: (typeof members)[number]) =>
    m.verificationStatus === 'VERIFIED' || !!m.appliedAt;
  const yearOf = (m: (typeof members)[number]) =>
    m.documentId === null ? null : (m.reportingYear ?? null);
  const withinPolicy = (m: (typeof members)[number]) => {
    const y = yearOf(m);
    return m.documentId === null || y === null || y >= policy.fallbackYear;
  };

  const current = members.filter((m) => m.documentId === null);
  const docsInPolicy = members.filter(
    (m) => m.documentId !== null && withinPolicy(m),
  );
  const approvedPrimary = docsInPolicy.filter(
    (m) => isApproved(m) && yearOf(m) === policy.primaryYear,
  );
  const approvedFallback = docsInPolicy.filter(
    (m) => isApproved(m) && yearOf(m) === policy.fallbackYear,
  );
  const approvedUnknownYear = docsInPolicy.filter(
    (m) => isApproved(m) && yearOf(m) === null,
  );
  const approvedCurrent = current.filter(
    (m) => m.verificationStatus === 'VERIFIED',
  );

  if (approvedPrimary.length > 0) {
    return {
      step: 'STYRELSE',
      status: 'KLAR',
      detail: `Godkänd styrelse från årsredovisning ${policy.primaryYear} (${approvedPrimary.length} personer).`,
      year: policy.primaryYear,
    };
  }
  if (approvedCurrent.length > 0) {
    return {
      step: 'STYRELSE',
      status: 'KLAR',
      detail: 'Verifierad aktuell styrelseinformation finns.',
    };
  }
  if (approvedFallback.length > 0) {
    return {
      step: 'STYRELSE',
      status: 'KLAR',
      detail: `Godkänd styrelse från årsredovisning ${policy.fallbackYear} (reservår - ingen ${policy.primaryYear}-rapport granskad).`,
      year: policy.fallbackYear,
    };
  }
  if (approvedUnknownYear.length > 0) {
    return {
      step: 'STYRELSE',
      status: 'KLAR',
      detail: 'Verifierad styrelseinformation från årsredovisning (år okänt).',
    };
  }

  const unverifiedCount =
    current.filter((m) => m.verificationStatus === 'UNVERIFIED').length +
    docsInPolicy.filter((m) => m.verificationStatus === 'UNVERIFIED').length;
  if (unverifiedCount > 0 || input.hasPendingBoardFindings) {
    return {
      step: 'STYRELSE',
      status: 'KRAVER_GRANSKNING',
      detail: input.hasPendingBoardFindings
        ? unverifiedCount > 0
          ? `${unverifiedCount} ogranskade styrelsefynd samt styrelseuppgifter ur årsredovisning som väntar på granskning.`
          : 'Styrelseuppgifter ur årsredovisning väntar på granskning.'
        : `${unverifiedCount} ogranskade styrelsefynd.`,
    };
  }

  const historical = members.filter(
    (m) =>
      m.documentId !== null &&
      !withinPolicy(m) &&
      m.verificationStatus !== 'REJECTED',
  );
  if (historical.length > 0) {
    const latest = Math.max(
      ...historical.map((m) => m.reportingYear as number),
    );
    return {
      step: 'STYRELSE',
      status: 'ENDAST_HISTORISK',
      detail: `Endast historisk styrelseinformation (senast årsredovisning ${latest}) - inte tillräckligt aktuellt underlag.`,
      year: latest,
    };
  }
  if (members.length === 0 && input.boardMembers.length > 0) {
    return {
      step: 'STYRELSE',
      status: 'SAKNAS',
      detail: 'Endast revisor/valberedning identifierade - ingen styrelse.',
    };
  }
  if (members.length > 0) {
    return {
      step: 'STYRELSE',
      status: 'SAKNAS',
      detail: 'Endast avvisade/inaktuella styrelsefynd kvarstår.',
    };
  }
  return {
    step: 'STYRELSE',
    status: 'SAKNAS',
    detail: 'Ingen styrelseinformation ännu.',
  };
}

/**
 * BRF-021D-tillägget: 4 tydligt skilda kontaktlägen härledda från
 * BRF-021C:s FAKTISKA modeller - BrfContact.verificationStatus och
 * BoardMember där documentId=null (aktuell webbstyrelse), plus senaste
 * BoardContactSearchRun. En BRF som sökts men gav 0 fynd (t.ex.
 * Väderkvarnen) ska ALDRIG se likadan ut som en BRF som aldrig sökts.
 */
function computeKontakt(input: BrfCompletenessInput): StepStatus {
  const currentBoardContacts = input.boardMembers.filter(
    (m) =>
      m.documentId === null && (!m.role || !NON_BOARD_ROLES.includes(m.role)),
  );
  // BRF-113B: förvaltarens kontakt (MANAGING_AGENT) är inte föreningens
  // gemensamma kontakt - samma åtskillnad som BrfContactCategory redan gör.
  const brfContacts = input.contacts.filter(
    (c) => c.category !== 'MANAGING_AGENT',
  );
  const relevant = [...brfContacts, ...currentBoardContacts];

  const unverifiedCount = relevant.filter(
    (r) => r.verificationStatus === 'UNVERIFIED',
  ).length;
  if (unverifiedCount > 0) {
    return {
      step: 'KONTAKT',
      status: 'KRAVER_GRANSKNING',
      detail: `${unverifiedCount} ogranskade kontaktfynd.`,
    };
  }
  const anyVerified = relevant.some((r) => r.verificationStatus === 'VERIFIED');
  if (anyVerified) {
    return {
      step: 'KONTAKT',
      status: 'KLAR',
      detail: 'Verifierad kontaktuppgift finns.',
    };
  }
  if (input.hasCompletedContactSearchRun) {
    return {
      step: 'KONTAKT',
      status: 'SOKT_INGA_FYND',
      detail: 'Kontaktsökning genomförd - inga användbara fynd.',
    };
  }
  return {
    step: 'KONTAKT',
    status: 'SAKNAS',
    detail: 'Ingen kontaktsökning gjord ännu.',
  };
}

/**
 * BRF-025A DEL 26: tre utfall istället för bara "finns/finns inte" - se
 * BrfCompletenessInput.agreementServices-kommentaren. Ingen AgreementService
 * alls => SAKNAS. Minst en, men ingen med verifierad fältevidens => KRÄVER_
 * GRANSKNING (någon har registrerat något, men ingen har bekräftat det).
 * Minst en med verifierad fältevidens => KLAR.
 */
function computeTvBredband(input: BrfCompletenessInput): StepStatus {
  if (input.agreementServices.length === 0) {
    // BRF-025B DEL 30: textfynd väntar på granskning men har ännu inte
    // godkänts till någon AgreementService - "textfynd ≠ avtal", men det
    // är heller inte SAKNAS (inget alls hittat).
    if (input.hasPendingTvBroadbandFindings) {
      return {
        step: 'TV_BREDBAND',
        status: 'KRAVER_GRANSKNING',
        detail: 'Textfynd från årsredovisning väntar på granskning.',
      };
    }
    return {
      step: 'TV_BREDBAND',
      status: 'SAKNAS',
      detail: 'Inget TV-/bredbandsavtal registrerat.',
    };
  }
  const anyVerified = input.agreementServices.some(
    (s) => s.hasVerifiedEvidence,
  );
  if (anyVerified) {
    return {
      step: 'TV_BREDBAND',
      status: 'KLAR',
      detail: 'Verifierad TV-/bredbandsuppgift finns.',
    };
  }
  // BRF-025C DEL 27/28: en tjänst finns men ingen oberoende VERIFIED-
  // evidens - om dessutom INGET textfynd längre väntar på granskning är
  // detta inte längre "något att göra just nu" (recommendedAction ska
  // sluta föreslå granskning, DEL 28), men det är heller inte KLAR i
  // BRF-025A:s mening ("oberoende verifierat") - se
  // GRANSKAT_EJ_VERIFIERAT-kommentaren i CompletenessStatus.
  if (input.hasPendingTvBroadbandFindings) {
    return {
      step: 'TV_BREDBAND',
      status: 'KRAVER_GRANSKNING',
      detail:
        'TV-/bredbandsuppgift registrerad, ytterligare textfynd väntar på granskning.',
    };
  }
  return {
    step: 'TV_BREDBAND',
    status: 'GRANSKAT_EJ_VERIFIERAT',
    detail:
      'TV-/bredbandsuppgift registrerad och granskad, men bygger på maskinellt föreslagna (ej oberoende verifierade) fält.',
  };
}

/**
 * BRF-022A: `nextAction` (den gamla, enkla formen) härleds nu FRÅN
 * `recommendedAction` istället för sin egen kedjeordningsregel - se
 * brf-recommended-action.ts för den faktiska prioriteringslogiken. Ingen
 * andra regeluppsättning finns längre kvar att komma ur synk.
 */
function toLegacyNextAction(recommended: RecommendedAction): NextAction {
  return { label: recommended.label, step: recommended.sourceStep };
}

/**
 * Beräknar samtliga sex stegstatusar + nästa rekommenderade åtgärd för EN
 * BRF, deterministiskt utifrån redan hämtad data. Ren funktion - inget
 * nätverk/databas, lätt att enhetstesta (se brf-completeness.spec.ts).
 */
export function computeBrfCompleteness(
  input: BrfCompletenessInput,
): BrfCompleteness {
  const steps: StepStatus[] = [
    computeGrunduppgifter(input),
    computeWebbkalla(input),
    computeArsredovisning(input),
    computeStyrelse(input),
    computeKontakt(input),
    computeTvBredband(input),
  ];
  // BRF-024F DEL 18: ARSREDOVISNING räknas "klar" via KLAR_AKTUELL - ett
  // ENDAST_HISTORISK-läge (en gammal rapport finns) räknas ALDRIG som
  // klart, i linje med den nya aktualitetsregeln.
  const completedSteps = steps.filter(
    (s) => s.status === 'KLAR' || s.status === 'KLAR_AKTUELL',
  ).length;
  const recommendedAction = deriveRecommendedAction(input, steps);
  const annualReportCurrency = summarizeAnnualReportCurrency(
    input.annualReportDocuments
      .filter((d) => d.status === 'TEXT_EXTRACTED' || d.status === 'INDEXED')
      .map((d) => ({ fiscalYear: d.fiscalYear ?? null })),
    input.policy?.primaryYear,
  );
  return {
    steps,
    nextAction: toLegacyNextAction(recommendedAction),
    recommendedAction,
    completedSteps,
    totalSteps: steps.length,
    annualReportCurrency,
  };
}
