/**
 * BRF-081: DEN kanoniska promotion-policyn (Candidate -> Brf), implementerad
 * som EN ren, deterministisk klassificeringsfunktion - ingen databasåtkomst,
 * ingen duplicering i controller/service/UI/dashboard/CLI (sprintuppdraget
 * DEL 1). Bygger på BRF-080:s definitiva slutsats: SCB:s och Bolagsverkets
 * populationer mäter GENUINT OLIKA saker (se CLAUDE.md) - SCB-medlemskap är
 * därför INTE ett absolut promotion-tak, bara EN av flera signaler.
 *
 * Återanvänder MEDVETET redan etablerade klassificerare istället för att
 * omimplementera dem:
 *  - `LegalFormClassification` (population-divergence-analysis.ts, BRF-079)
 *  - SCB-medlemskapsbucketvokabulären (scb-membership-verification.ts,
 *    BRF-080) - generaliserad här till valfri målkommun, inte bara Göteborg.
 *  - Bolagsverket-aktivitetsklassificeringen (bolagsverket/activity-
 *    classification.ts, BRF-078).
 */

import { LegalFormClassification } from './population-divergence-analysis';

export type PromotionPolicyResult = 'AUTO_READY' | 'MANUAL_REVIEW' | 'BLOCKED';

export type PromotionBlockedReason =
  | 'ALREADY_REGISTERED'
  | 'INVALID_ORGNR'
  | 'IDENTITY_CONFLICT'
  | 'NOT_BRF'
  | 'BLOCKED_VERIFICATION_ERROR'
  | 'INACTIVE'
  | 'WRONG_LEGAL_FORM'
  | 'BLOCKED_MUNICIPALITY_MISMATCH'
  | 'SOURCE_CONFIRMATION_REQUIRED'
  | 'INSUFFICIENT_EVIDENCE';

/**
 * BRF-084 DEL 14: TERMINAL vs ACTIONABLE-semantik för en `BLOCKED`-
 * klassificering - härledd rent från `blockedReason`, inget nytt DB-fält.
 * TERMINAL betyder "redan definitivt avgjort, ytterligare verifiering
 * hjälper inte och ska inte krävas av en människa igen" (ALREADY_
 * REGISTERED/INVALID_ORGNR/IDENTITY_CONFLICT/NOT_BRF/INACTIVE/
 * WRONG_LEGAL_FORM/BLOCKED_MUNICIPALITY_MISMATCH - samtliga bygger på en
 * REDAN, faktiskt genomförd kontroll med ett entydigt svar). ACTIONABLE
 * betyder "kan potentiellt lösas med mer/ny verifiering eller mänsklig
 * granskning" (SOURCE_CONFIRMATION_REQUIRED, BLOCKED_VERIFICATION_ERROR -
 * ett tekniskt fel värt en omkörning, INSUFFICIENT_EVIDENCE - helt enkelt
 * för lite information ännu, ingen negativ slutsats dragen).
 */
export const TERMINAL_BLOCKED_REASONS: ReadonlySet<PromotionBlockedReason> =
  new Set([
    'ALREADY_REGISTERED',
    'INVALID_ORGNR',
    'IDENTITY_CONFLICT',
    'NOT_BRF',
    'INACTIVE',
    'WRONG_LEGAL_FORM',
    'BLOCKED_MUNICIPALITY_MISMATCH',
  ]);

export const ACTIONABLE_BLOCKED_REASONS: ReadonlySet<PromotionBlockedReason> =
  new Set([
    'SOURCE_CONFIRMATION_REQUIRED',
    'BLOCKED_VERIFICATION_ERROR',
    'INSUFFICIENT_EVIDENCE',
  ]);

export function isTerminalBlockedReason(
  reason: PromotionBlockedReason,
): boolean {
  return TERMINAL_BLOCKED_REASONS.has(reason);
}

export type PromotionManualReviewReason =
  'SCB_STATUS_POPULATION_EXCLUDED' | 'SCB_NOT_PRESENT' | 'SCB_NOT_YET_CHECKED';

/**
 * DEL 16: en READ-ONLY sub-klassificering INOM MANUAL_REVIEW - ALDRIG en
 * egen promotion-väg. `HIGH_CONFIDENCE_MANUAL` kräver SCB_STATUS_POPULATION_
 * EXCLUDED specifikt (SCB har en EXPLICIT, förklarad exkluderingsorsak) -
 * `SCB_NOT_PRESENT`/`SCB_NOT_YET_CHECKED` (frånvaro av data, en svagare
 * signal, se DEL 26) ger alltid `STANDARD_MANUAL`.
 */
export type PromotionManualReviewTier =
  'HIGH_CONFIDENCE_MANUAL' | 'STANDARD_MANUAL';

/**
 * Generaliserad SCB-medlemskapsbucket - samma vokabulär/prioritetsordning
 * som `ScbMembershipBucket` (BRF-080, scb-membership-verification.ts), men
 * med TVÅ tillägg som denna sprint (som opererar på ALLA kommuner, inte bara
 * Göteborgs redan SCB-kontrollerade 281) måste kunna uttrycka: `SCB_UNKNOWN`
 * (redan fanns i BRF-080) och `SCB_NOT_YET_CHECKED` (kandidaten har ALDRIG
 * slagits upp mot SCB - INGEN gissning görs om vad ett sådant uppslag skulle
 * ge, se STOPPREGEL: 0 nya SCB-anrop denna sprint).
 */
export type ScbCandidateMembershipStatus =
  | 'SCB_INCLUDED_TARGET_MUNICIPALITY'
  | 'SCB_OTHER_MUNICIPALITY'
  | 'SCB_STATUS_POPULATION_EXCLUDED'
  | 'SCB_OTHER_FILTER_EXCLUDED'
  | 'SCB_NOT_PRESENT'
  | 'SCB_UNKNOWN'
  | 'SCB_NOT_YET_CHECKED';

export type ActivityStatusForPolicy =
  | 'ACTIVE'
  | 'INACTIVE'
  | 'UNCERTAIN'
  | 'FETCH_ERROR'
  | 'IDENTITY_CONFLICT'
  | 'NOT_YET_CHECKED';

export type GeographicStatusForPolicy =
  | 'CONFIRMED_TARGET_MUNICIPALITY'
  | 'CONFIRMED_OTHER_MUNICIPALITY'
  | 'INSUFFICIENT_EVIDENCE'
  | 'SOURCE_DATA_ERROR'
  | 'NOT_YET_CHECKED';

export interface PromotionPolicyInput {
  hasValidOrgNumber: boolean;
  /** Ett ANNAT org.nr matchar redan en befintlig, live `Brf` (BRF-074/075:s org.nr-dedup). */
  hasExistingBrfOrgNrMatch: boolean;
  /** `BrfCandidate.linkedBrfId !== null` - redan formellt länkad/promoverad. */
  isAlreadyLinked: boolean;
  legalForm: LegalFormClassification;
  geographicStatus: GeographicStatusForPolicy;
  activityStatus: ActivityStatusForPolicy;
  hasIdentityConflict: boolean;
  /**
   * BRF-084 DEL 1/2: Bolagsverket har DEFINITIVT verifierat att organisationen
   * INTE är en bostadsrättsförening (`verificationOutcome==='NOT_BRF'`) - ett
   * TERMINALT, redan avgjort resultat, skilt från `sourceConfirmationRequired`
   * (som ska betyda "vi vet ännu inte"). Kontrolleras EXPLICIT och FÖRST,
   * inte via en indirekt slutsats från `legalForm` (som är en SEPARAT,
   * text-baserad klassificering och INTE en pålitlig proxy för detta
   * specifika, redan lagrade Bolagsverket-utfall).
   */
  verifiedNotBrf: boolean;
  scbMembership: ScbCandidateMembershipStatus;
  /** BRF-076: Bolagsverkets IDENTITETSverifiering (skild från aktivitetskontrollen ovan) saknas/misslyckades - ALDRIG true för ett redan DEFINITIVT resultat (VERIFIED_BRF eller NOT_BRF, se `verifiedNotBrf` ovan). */
  sourceConfirmationRequired: boolean;
}

export interface PromotionPolicyFact {
  code: string;
  label: string;
}

export interface PromotionPolicyClassification {
  result: PromotionPolicyResult;
  blockedReason: PromotionBlockedReason | null;
  manualReviewReason: PromotionManualReviewReason | null;
  manualReviewTier: PromotionManualReviewTier | null;
  /** DEL 10 "explain why" - ALLTID en fullständig, ordnad lista över de underliggande signalerna, oavsett resultat. */
  facts: PromotionPolicyFact[];
}

function buildFacts(input: PromotionPolicyInput): PromotionPolicyFact[] {
  return [
    {
      code: `ORGNR_${input.hasValidOrgNumber ? 'VALID' : 'INVALID'}`,
      label: input.hasValidOrgNumber
        ? 'Giltigt organisationsnummer'
        : 'Ogiltigt eller saknat organisationsnummer',
    },
    {
      code: `LEGAL_FORM_${input.legalForm}`,
      label: `Juridisk form: ${legalFormLabel(input.legalForm)}`,
    },
    {
      code: `ACTIVITY_${input.activityStatus}`,
      label: `Bolagsverket: ${activityLabel(input.activityStatus)}`,
    },
    {
      code: `GEOGRAPHY_${input.geographicStatus}`,
      label: `Geografi: ${geographyLabel(input.geographicStatus)}`,
    },
    {
      code: `SCB_${input.scbMembership}`,
      label: `SCB: ${scbLabel(input.scbMembership)}`,
    },
    {
      code: input.hasIdentityConflict
        ? 'IDENTITY_CONFLICT'
        : 'IDENTITY_NO_CONFLICT',
      label: input.hasIdentityConflict
        ? 'Identitetskonflikt upptäckt'
        : 'Ingen identitetskonflikt',
    },
    {
      code:
        input.hasExistingBrfOrgNrMatch || input.isAlreadyLinked
          ? 'ALREADY_REGISTERED'
          : 'NOT_ALREADY_REGISTERED',
      label:
        input.hasExistingBrfOrgNrMatch || input.isAlreadyLinked
          ? 'Redan registrerad/länkad förening'
          : 'Ingen befintlig registrering hittad',
    },
    {
      code: input.verifiedNotBrf
        ? 'VERIFIED_NOT_BRF'
        : input.sourceConfirmationRequired
          ? 'SOURCE_CONFIRMATION_REQUIRED'
          : 'SOURCE_CONFIRMED',
      label: input.verifiedNotBrf
        ? 'Bolagsverket har verifierat att organisationen INTE är en bostadsrättsförening'
        : input.sourceConfirmationRequired
          ? 'Bolagsverkets identitetsverifiering saknas/misslyckad'
          : 'Bolagsverkets identitetsverifiering bekräftad',
    },
  ];
}

function legalFormLabel(v: LegalFormClassification): string {
  switch (v) {
    case 'CONFIRMED_BRF_LEGAL_FORM':
      return 'Bostadsrättsförening (bekräftad)';
    case 'OTHER_LEGAL_FORM':
      return 'Annan organisationsform';
    default:
      return 'Okänd';
  }
}
function activityLabel(v: ActivityStatusForPolicy): string {
  switch (v) {
    case 'ACTIVE':
      return 'ACTIVE';
    case 'INACTIVE':
      return 'INACTIVE (avregistrerad)';
    case 'UNCERTAIN':
      return 'Osäker';
    case 'FETCH_ERROR':
      return 'Verifieringsfel';
    case 'IDENTITY_CONFLICT':
      return 'Identitetskonflikt vid uppslag';
    default:
      return 'Ej kontrollerad';
  }
}
function geographyLabel(v: GeographicStatusForPolicy): string {
  switch (v) {
    case 'CONFIRMED_TARGET_MUNICIPALITY':
      return 'verifierad målkommun';
    case 'CONFIRMED_OTHER_MUNICIPALITY':
      return 'bekräftad ANNAN kommun';
    case 'INSUFFICIENT_EVIDENCE':
      return 'otillräcklig evidens';
    case 'SOURCE_DATA_ERROR':
      return 'motstridig källdata';
    default:
      return 'ej kontrollerad';
  }
}
function scbLabel(v: ScbCandidateMembershipStatus): string {
  switch (v) {
    case 'SCB_INCLUDED_TARGET_MUNICIPALITY':
      return 'bekräftad i målkommunens SCB-population';
    case 'SCB_OTHER_MUNICIPALITY':
      return 'SCB anger en annan säteskommun';
    case 'SCB_STATUS_POPULATION_EXCLUDED':
      return 'exkluderad ur SCB:s aktiva population (Företagsstatus/Registreringsstatus)';
    case 'SCB_OTHER_FILTER_EXCLUDED':
      return 'SCB anger annan juridisk form';
    case 'SCB_NOT_PRESENT':
      return 'hittades inte hos SCB';
    case 'SCB_UNKNOWN':
      return 'motstridigt/oklart SCB-svar';
    default:
      return 'ännu inte kontrollerad mot SCB';
  }
}

function blocked(
  reason: PromotionBlockedReason,
  facts: PromotionPolicyFact[],
): PromotionPolicyClassification {
  return {
    result: 'BLOCKED',
    blockedReason: reason,
    manualReviewReason: null,
    manualReviewTier: null,
    facts,
  };
}

/**
 * DEL 1-4/16: EXAKT en klassificering per kandidat, strikt prioritetsordning
 * (samma "varje kandidat exakt en gång"-princip som `classifyDivergenceBucket()`,
 * BRF-079). BLOCKED-kontrollerna körs FÖRST, mest bestämmande signal
 * (redan registrerad/ogiltigt org.nr) prioriterat framför svagare (SCB-
 * frånvaro).
 */
export function classifyPromotionPolicy(
  input: PromotionPolicyInput,
): PromotionPolicyClassification {
  const facts = buildFacts(input);

  if (input.hasExistingBrfOrgNrMatch || input.isAlreadyLinked) {
    return blocked('ALREADY_REGISTERED', facts);
  }
  if (!input.hasValidOrgNumber) {
    return blocked('INVALID_ORGNR', facts);
  }
  if (
    input.hasIdentityConflict ||
    input.activityStatus === 'IDENTITY_CONFLICT'
  ) {
    return blocked('IDENTITY_CONFLICT', facts);
  }
  // BRF-084 DEL 1/2: ett REDAN, DEFINITIVT avgjort NOT_BRF-utfall är
  // TERMINALT - kontrolleras EXPLICIT och FÖRE `sourceConfirmationRequired`
  // (som annars, före denna fix, fångade ALLA icke-VERIFIED_BRF-utfall
  // inklusive NOT_BRF och tolkade ett redan avgjort negativt resultat som
  // "kräver ytterligare verifiering"). En NOT_BRF-kandidat ska ALDRIG kunna
  // falla vidare till SOURCE_CONFIRMATION_REQUIRED, oavsett vad andra
  // fält (t.ex. `legalForm`, en separat text-baserad klassificering) råkar
  // säga - se CLAUDE.md för den permanenta regeln.
  if (input.verifiedNotBrf) {
    return blocked('NOT_BRF', facts);
  }
  // BRF-082 DEL 31: identitetsbekräftelse kontrolleras MEDVETET FÖRE
  // aktivitets-/geografi-/SCB-gates - "vi vet inte vem detta faktiskt är"
  // är en mer grundläggande brist än "vi vet inte om den är aktiv". Utan
  // denna ordning fångades en kandidat utan Bolagsverket-identitets-
  // bekräftelse ALLTID av `activityStatus==='NOT_YET_CHECKED'` FÖRST
  // (samma underliggande `verifiedAt`-fält som aktivitetskontrollen, se
  // promotion-policy-signals.ts) - `verificationOutcome` är däremot ett
  // EGET, redan lagrat fält som gör denna distinktion görbar utan någon
  // ny extern hämtning eller datamodelländring (BRF-081s tidigare kända
  // begränsning, nu löst).
  if (input.sourceConfirmationRequired) {
    return blocked('SOURCE_CONFIRMATION_REQUIRED', facts);
  }
  if (input.activityStatus === 'FETCH_ERROR') {
    return blocked('BLOCKED_VERIFICATION_ERROR', facts);
  }
  if (input.activityStatus === 'INACTIVE') {
    return blocked('INACTIVE', facts);
  }
  if (
    input.activityStatus === 'UNCERTAIN' ||
    input.activityStatus === 'NOT_YET_CHECKED'
  ) {
    return blocked('INSUFFICIENT_EVIDENCE', facts);
  }
  // Från denna punkt: activityStatus === 'ACTIVE'.
  if (input.legalForm === 'OTHER_LEGAL_FORM') {
    return blocked('WRONG_LEGAL_FORM', facts);
  }
  if (input.legalForm === 'UNKNOWN_LEGAL_FORM') {
    return blocked('INSUFFICIENT_EVIDENCE', facts);
  }
  if (input.geographicStatus === 'CONFIRMED_OTHER_MUNICIPALITY') {
    return blocked('BLOCKED_MUNICIPALITY_MISMATCH', facts);
  }
  if (input.geographicStatus !== 'CONFIRMED_TARGET_MUNICIPALITY') {
    return blocked('INSUFFICIENT_EVIDENCE', facts);
  }
  if (input.scbMembership === 'SCB_OTHER_MUNICIPALITY') {
    return blocked('BLOCKED_MUNICIPALITY_MISMATCH', facts);
  }
  if (input.scbMembership === 'SCB_OTHER_FILTER_EXCLUDED') {
    return blocked('WRONG_LEGAL_FORM', facts);
  }
  if (input.scbMembership === 'SCB_UNKNOWN') {
    return blocked('INSUFFICIENT_EVIDENCE', facts);
  }

  // Samtliga starka gates gröna: giltigt org.nr, ingen befintlig
  // registrering, ACTIVE, bekräftad juridisk form, geografiskt verifierad
  // målkommun, ingen identitetskonflikt, källbekräftad identitet.
  if (input.scbMembership === 'SCB_INCLUDED_TARGET_MUNICIPALITY') {
    return {
      result: 'AUTO_READY',
      blockedReason: null,
      manualReviewReason: null,
      manualReviewTier: null,
      facts,
    };
  }

  // MANUAL_REVIEW: SCB_STATUS_POPULATION_EXCLUDED / SCB_NOT_PRESENT / SCB_NOT_YET_CHECKED.
  const manualReviewReason: PromotionManualReviewReason =
    input.scbMembership === 'SCB_STATUS_POPULATION_EXCLUDED'
      ? 'SCB_STATUS_POPULATION_EXCLUDED'
      : input.scbMembership === 'SCB_NOT_PRESENT'
        ? 'SCB_NOT_PRESENT'
        : 'SCB_NOT_YET_CHECKED';
  const manualReviewTier: PromotionManualReviewTier =
    manualReviewReason === 'SCB_STATUS_POPULATION_EXCLUDED'
      ? 'HIGH_CONFIDENCE_MANUAL'
      : 'STANDARD_MANUAL';

  return {
    result: 'MANUAL_REVIEW',
    blockedReason: null,
    manualReviewReason,
    manualReviewTier,
    facts,
  };
}
