import type {
  BrfCompletenessInput,
  CompletenessStatus,
  CompletenessStep,
  StepStatus,
} from './brf-completeness';

/**
 * BRF-022A: den "smarta" rekommendationsmotorn ovanpå brf-completeness.ts.
 * Löser BRF-021D:s kända begränsning - den gamla `nextAction` valde helt
 * enkelt det FÖRSTA icke-klara steget i kedjeordning, vilket lät ett
 * `SOKT_INGA_FYND`-steg (t.ex. webbkälla) blockera en rekommendation av ett
 * senare, faktiskt möjligt steg (t.ex. "Granska styrelse"). Denna fil
 * prioriterar istället SEMANTISKT per statustyp (DEL 3):
 * KRAVER_GRANSKNING > BLOCKERAD (med möjlig åtgärd) > PAGAR > SAKNAS >
 * SOKT_INGA_FYND > (inget - KLAR). Ren funktion, ingen databasåtkomst.
 */

// BRF-022A DEL 4: data, inte bara UI-text - återanvänds av BrfWorkItem
// (022A) och av en framtida Executor (022B, INTE byggd i denna sprint).
export const BRF_ACTION_TYPES = [
  'FIND_WEBSITE',
  'FIND_ANNUAL_REPORT',
  'RUN_OCR',
  'EXTRACT_BOARD',
  'REVIEW_BOARD',
  'FIND_CONTACTS',
  'REVIEW_CONTACTS',
  'COMPLETE_BROADBAND',
  'MANUAL_REVIEW',
  'NONE',
] as const;

export type BrfActionType = (typeof BRF_ACTION_TYPES)[number];

// Action-typer som faktiskt kan läggas i arbetskön (BrfWorkItem) - NONE
// representerar "inget arbete kvarstår" och är aldrig en könbar rad, se
// work-queue.service.ts.
export const QUEUEABLE_ACTION_TYPES = BRF_ACTION_TYPES.filter(
  (a) => a !== 'NONE',
);

export interface RecommendedAction {
  actionType: BrfActionType;
  label: string;
  /** DEL 20: varför denna åtgärd rekommenderas - återanvänder stegets egen `detail`, ingen separat datadump. */
  reason: string;
  sourceStep: CompletenessStep | null;
  currentStatus: CompletenessStatus | null;
  /** True om åtgärden INTE kan köas/utföras ännu (t.ex. inget extraherbart underlag) - se DEL 5. */
  blocked: boolean;
  /** BRF-022A: samtliga åtgärder i detta system kräver en människas godkännande - ingen automatisk exekvering finns (eller kommer att finnas i 022A). `NONE` är undantaget - det finns inget att godkänna. */
  requiresHumanApproval: boolean;
}

interface ActionCandidate {
  step: CompletenessStep;
  status: CompletenessStatus;
  actionType: BrfActionType;
  label: string;
  blocked: boolean;
}

// DEL 3: prioritetsordning PER STATUSTYP - inte kedjeordning. En
// KRAVER_GRANSKNING på ETT ANNAT, senare steg slår alltid ett tidigare
// stegs SOKT_INGA_FYND.
const STATUS_PRIORITY: CompletenessStatus[] = [
  'KRAVER_GRANSKNING',
  'BLOCKERAD',
  'PAGAR',
  'SAKNAS',
  // BRF-024F DEL 18/19: ett läge där BARA en historisk årsredovisning
  // finns är strikt bättre än SAKNAS men fortfarande otillräckligt -
  // rankas direkt under SAKNAS, före SOKT_INGA_FYND (som betyder "redan
  // sökt förgäves", ett svagare akut behov än "vi VET att underlaget är
  // för gammalt").
  'ENDAST_HISTORISK',
  'SOKT_INGA_FYND',
];

/**
 * Den enda platsen som avgör "vilken åtgärd hör till detta steg, i detta
 * läge". Tar även emot rådata (`input`) - inte bara den redan abstraherade
 * statusen - eftersom vissa beslut kräver mer detalj än statussträngen
 * ensam ger (t.ex. att skilja RUN_OCR från ett generellt granskningsbehov
 * inom ARSREDOVISNING:s BLOCKERAD-status).
 */
function candidateForStep(
  step: StepStatus,
  input: BrfCompletenessInput,
): ActionCandidate | null {
  const { status } = step;
  switch (step.step) {
    case 'GRUNDUPPGIFTER':
      if (status === 'SAKNAS') {
        return {
          step: step.step,
          status,
          actionType: 'MANUAL_REVIEW',
          label: 'Komplettera organisationsnummer',
          // Kräver en manuell datakorrigering utanför den vanliga
          // arbetsflödeskedjan - ingen köbar automatiserad åtgärd.
          blocked: true,
        };
      }
      if (status === 'PAGAR') {
        return {
          step: step.step,
          status,
          actionType: 'MANUAL_REVIEW',
          label: 'Jämför med Bolagsverket',
          blocked: false,
        };
      }
      return null;

    case 'WEBBKALLA':
      if (status === 'SAKNAS' || status === 'SOKT_INGA_FYND') {
        return {
          step: step.step,
          status,
          actionType: 'FIND_WEBSITE',
          label: 'Leta efter webbplats',
          blocked: false,
        };
      }
      if (status === 'PAGAR') {
        return {
          step: step.step,
          status,
          actionType: 'MANUAL_REVIEW',
          label: 'Granska webbkälla',
          blocked: false,
        };
      }
      if (status === 'BLOCKERAD') {
        return {
          step: step.step,
          status,
          actionType: 'MANUAL_REVIEW',
          label: 'Granska identitetskonflikt',
          blocked: false,
        };
      }
      return null;

    case 'ARSREDOVISNING':
      if (status === 'SAKNAS') {
        return {
          step: step.step,
          status,
          actionType: 'FIND_ANNUAL_REPORT',
          label: 'Leta efter årsredovisning',
          blocked: false,
        };
      }
      // BRF-024F DEL 18: KRAVER_GRANSKNING täcker två skilda men lika
      // åtgärdbara lägen - en väntande kandidat (aldrig importerad) ELLER
      // ett importerat dokument utan säkert fastställt årtal (DEL 4).
      if (status === 'KRAVER_GRANSKNING') {
        return {
          step: step.step,
          status,
          actionType: 'MANUAL_REVIEW',
          label: 'Granska dokumentkandidat/årtal',
          blocked: false,
        };
      }
      // BRF-024F DEL 19: återanvänder FIND_ANNUAL_REPORT oförändrad - "vi
      // har bara en gammal rapport" ska fortsatt kunna rekommendera att
      // hitta en AKTUELL, ingen ny actionType.
      if (status === 'ENDAST_HISTORISK') {
        return {
          step: step.step,
          status,
          actionType: 'FIND_ANNUAL_REPORT',
          label: 'Hitta en aktuell årsredovisning (endast historisk finns)',
          blocked: false,
        };
      }
      if (status === 'PAGAR') {
        return {
          step: step.step,
          status,
          actionType: 'MANUAL_REVIEW',
          label: 'Granska dokumentkandidat',
          blocked: false,
        };
      }
      if (status === 'BLOCKERAD') {
        const needsOcr = input.annualReportDocuments.some(
          (d) => d.status === 'OCR_REQUIRED',
        );
        if (needsOcr) {
          return {
            step: step.step,
            status,
            actionType: 'RUN_OCR',
            label: 'Kör OCR',
            blocked: false,
          };
        }
        return {
          step: step.step,
          status,
          actionType: 'MANUAL_REVIEW',
          label: 'Granska extraktionsfel',
          blocked: false,
        };
      }
      return null;

    case 'STYRELSE':
      if (status === 'KRAVER_GRANSKNING') {
        return {
          step: step.step,
          status,
          actionType: 'REVIEW_BOARD',
          label: 'Granska styrelse',
          blocked: false,
        };
      }
      // BRF-113B: "endast historisk" styrelse är lika åtgärdbart som
      // "saknas" - extrahera ur den aktuella årsredovisningen.
      if (status === 'SAKNAS' || status === 'ENDAST_HISTORISK') {
        const hasExtractableText = input.annualReportDocuments.some(
          (d) => d.status === 'TEXT_EXTRACTED' || d.status === 'INDEXED',
        );
        return {
          step: step.step,
          status,
          actionType: 'EXTRACT_BOARD',
          label: 'Extrahera styrelse',
          // Inget extraherbart underlag ännu - åtgärden är formellt
          // relevant men kan inte köas förrän årsredovisningen är klar.
          blocked: !hasExtractableText,
        };
      }
      return null;

    case 'KONTAKT':
      if (status === 'KRAVER_GRANSKNING') {
        return {
          step: step.step,
          status,
          actionType: 'REVIEW_CONTACTS',
          label: 'Granska kontaktuppgifter',
          blocked: false,
        };
      }
      if (status === 'SAKNAS' || status === 'SOKT_INGA_FYND') {
        // BRF-022C DEL 9: FIND_CONTACTS kräver en VERKLIG, redan godkänd/
        // crawlad källa att söka i (BoardContactService.runSearch() söker
        // ENDAST bland APPROVED/CRAWLED ExternalSourceCandidate-rader,
        // aldrig på egen hand efter nya webbplatser) - saknas en sådan
        // källa är åtgärden formellt relevant men inte körbar än (matchar
        // EXTRACT_BOARD-mönstret för ARSREDOVISNING ovan).
        const hasSearchableSource = input.websiteCandidates.some(
          (c) => c.status === 'APPROVED' || c.status === 'CRAWLED',
        );
        return {
          step: step.step,
          status,
          actionType: 'FIND_CONTACTS',
          label: 'Leta kontaktuppgifter',
          blocked: !hasSearchableSource,
        };
      }
      return null;

    case 'TV_BREDBAND':
      if (status === 'SAKNAS') {
        return {
          step: step.step,
          status,
          actionType: 'COMPLETE_BROADBAND',
          label: 'Komplettera TV/bredband',
          blocked: false,
        };
      }
      // BRF-025B DEL 31: KRAVER_GRANSKNING täcker två skilda men lika
      // åtgärdbara TV/bredband-lägen (BRF-025A DEL 26: en registrerad men
      // overifierad AgreementService, ELLER BRF-025B DEL 30: ett väntande
      // ExtractedFinding-textfynd) - återanvänder samma COMPLETE_BROADBAND
      // actionType istället för att införa en ny, i linje med hur
      // ARSREDOVISNING redan återanvänder FIND_ANNUAL_REPORT för
      // ENDAST_HISTORISK. Utan denna gren fick en BRF med väntande
      // granskning ingen kandidatåtgärd alls och kunde felaktigt framstå
      // som "Klar".
      if (status === 'KRAVER_GRANSKNING') {
        return {
          step: step.step,
          status,
          actionType: 'COMPLETE_BROADBAND',
          label: 'Granska TV/bredband',
          blocked: false,
        };
      }
      // BRF-025C DEL 27/28: GRANSKAT_EJ_VERIFIERAT faller igenom hit
      // MEDVETET - allt väntande textfynd är granskat och en tjänst finns,
      // så det finns inget kvar att FÖRESLÅ (även om kvaliteten formellt
      // sett fortsatt är INFERRED, inte oberoende VERIFIED). Utan denna
      // gräns hade `COMPLETE_BROADBAND` fortsatt rekommenderas för evigt
      // för varje BRF vars TV/bredbandsdata kommer via extraktionspipelinen.
      return null;

    default:
      return null;
  }
}

function detailForStep(steps: StepStatus[], step: CompletenessStep): string {
  return steps.find((s) => s.step === step)?.detail ?? '';
}

function toRecommendedAction(
  steps: StepStatus[],
  candidate: ActionCandidate,
): RecommendedAction {
  return {
    actionType: candidate.actionType,
    label: candidate.label,
    reason: detailForStep(steps, candidate.step),
    sourceStep: candidate.step,
    currentStatus: candidate.status,
    blocked: candidate.blocked,
    requiresHumanApproval: true,
  };
}

/**
 * Samtliga just nu relevanta åtgärdskandidater för en BRF (en per steg som
 * faktiskt har något att göra) - grunden för BÅDE `deriveRecommendedAction()`
 * (väljer den med högst prioritet) och `findCandidateAction()` (DEL 14 -
 * slår upp en SPECIFIK, av användaren manuellt vald åtgärdstyp).
 */
export function deriveAllCandidateActions(
  input: BrfCompletenessInput,
  steps: StepStatus[],
): RecommendedAction[] {
  return steps
    .map((s) => candidateForStep(s, input))
    .filter((c): c is ActionCandidate => c !== null)
    .map((c) => toRecommendedAction(steps, c));
}

/**
 * Den "smarta" nästa-åtgärden (DEL 2/3) - ersätter BRF-021D:s enkla
 * kedjeordning. `SOKT_INGA_FYND` prioriteras medvetet LÄGST (steget har
 * redan försökts, inget akut agerande krävs) - se filkommentaren.
 */
export function deriveRecommendedAction(
  input: BrfCompletenessInput,
  steps: StepStatus[],
): RecommendedAction {
  const candidates = deriveAllCandidateActions(input, steps);

  for (const status of STATUS_PRIORITY) {
    const found = candidates.find((c) => c.currentStatus === status);
    if (found) return found;
  }

  return {
    actionType: 'NONE',
    label: 'Klar',
    reason: 'Samtliga sex steg är klara.',
    sourceStep: null,
    currentStatus: null,
    blocked: false,
    requiresHumanApproval: false,
  };
}

/**
 * BRF-022A DEL 14: slår upp den specifika kandidat-åtgärden en användare
 * MANUELLT valt (istället för systemets rekommendation) - `null` om
 * actionType inte har någon motsvarande, just nu relevant kandidat (t.ex.
 * RUN_OCR när inget dokument faktiskt behöver OCR).
 */
export function findCandidateAction(
  input: BrfCompletenessInput,
  steps: StepStatus[],
  actionType: BrfActionType,
): RecommendedAction | null {
  return (
    deriveAllCandidateActions(input, steps).find(
      (c) => c.actionType === actionType,
    ) ?? null
  );
}

/**
 * BRF-022A DEL 15/23: återanvänds BÅDE när ett work item SKAPAS (backend-
 * validering, aldrig bara frontend) och för REVALIDERING av en redan
 * köad, väntande post (DEL 22 - "är åtgärden fortfarande nödvändig?").
 * Samma regler som deriveRecommendedAction - EXAKT en definition av
 * "vilket steg ger upphov till vilken åtgärd" i hela systemet.
 */
export function isActionStillApplicable(
  input: BrfCompletenessInput,
  steps: StepStatus[],
  actionType: BrfActionType,
): boolean {
  if (actionType === 'NONE') return false;
  const candidate = findCandidateAction(input, steps, actionType);
  return candidate !== null && !candidate.blocked;
}
