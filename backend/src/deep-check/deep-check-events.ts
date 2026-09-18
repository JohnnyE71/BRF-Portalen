/**
 * BRF-101 DEL 40: strukturerad händelsemodell för Deep Checks
 * "Aktivitet i realtid".
 *
 * Bärande designval: händelsen bär STRUKTUR (typ, steg, källa, status,
 * mätvärden), aldrig enbart en färdig mening. UI-texten härleds i frontend,
 * så samma händelse kan presenteras olika - eller översättas - utan att
 * backend ändras. `message` finns som en kort, mänskligt läsbar fallback men
 * är aldrig den enda maskinläsbara representationen.
 *
 * Varje händelse bär sin EGNA tidsstämpel från när den faktiskt inträffade.
 * Aktivitetsloggen får aldrig fabricera tider eller händelser: finns ingen
 * händelse, visas ingen rad.
 *
 * INGEN databas- eller nätverksåtkomst i denna fil.
 */

import { DeepCheckStep } from './deep-check-steps';

export type DeepCheckEventType =
  /** Ett steg påbörjades. */
  | 'STEP_STARTED'
  /** Ett steg avslutades med ett utfall. */
  | 'STEP_FINISHED'
  /** Ett externt anrop gjordes mot en namngiven källa. */
  | 'SOURCE_REQUEST'
  /** En källa gav ett resultat (antal träffar e.d.). */
  | 'SOURCE_RESULT'
  /** En källa kunde inte användas (robots, teknik, timeout, saknad konfig). */
  | 'SOURCE_UNAVAILABLE'
  /**
   * BRF-105: en källa besvarades ur färsk, lagrad data - INGET externt anrop
   * gjordes. Skiljs medvetet från SOURCE_RESULT, som betyder att källan
   * faktiskt kontaktades. Utan denna skillnad kan cache-återanvändning inte
   * skiljas från en riktig hämtning i vare sig UI eller mätning.
   */
  | 'SOURCE_REUSED'
  /**
   * BRF-105: en källa användes medvetet INTE i denna körning - pausad
   * connector, avstängd i inställningar, eller inte relevant för föreningen.
   * Detta är ett SLUTTILLSTÅND: en sådan källa får aldrig stå kvar som
   * "Väntar" efter att körningen avslutats (BRF-104A-fynd 3).
   */
  | 'SOURCE_NOT_USED'
  /** Ett konkret fynd gjordes (dokument, annons, telekomuppgift). */
  | 'FINDING'
  /** En jämförelse mot nuläget gav en klassificering. */
  | 'COMPARISON';

export type DeepCheckEventStatus =
  'RUNNING' | 'SUCCESS' | 'WARNING' | 'ERROR' | 'INFO';

export interface DeepCheckEvent {
  /** ISO-tidsstämpel för när händelsen FAKTISKT inträffade. */
  at: string;
  type: DeepCheckEventType;
  step: DeepCheckStep;
  /** Namngiven källa när händelsen rör en (BOLAGSVERKET, SCB, BJURFORS, ...). */
  source: string | null;
  status: DeepCheckEventStatus;
  /** Kort, mänskligt läsbar fallback - aldrig den enda maskinläsbara formen. */
  message: string;
  /** Strukturerade mätvärden: antal träffar, URL, årtal, svarstid m.m. */
  metadata: Record<string, unknown>;
}

export function createEvent(params: {
  type: DeepCheckEventType;
  step: DeepCheckStep;
  status: DeepCheckEventStatus;
  message: string;
  source?: string | null;
  metadata?: Record<string, unknown>;
  at?: Date;
}): DeepCheckEvent {
  return {
    at: (params.at ?? new Date()).toISOString(),
    type: params.type,
    step: params.step,
    source: params.source ?? null,
    status: params.status,
    message: params.message,
    metadata: params.metadata ?? {},
  };
}

/**
 * Händelser sorteras stigande på tid. Två händelser inom samma millisekund
 * behåller sin inbördes ordning (stabil sortering) - annars kunde ett
 * STEP_FINISHED hamna före sitt eget STEP_STARTED när båda hann ske under
 * samma millisekund, vilket är fullt möjligt för ett snabbt cachat steg.
 */
export function sortEvents(
  events: readonly DeepCheckEvent[],
): DeepCheckEvent[] {
  return [...events]
    .map((event, index) => ({ event, index }))
    .sort((a, b) => {
      const diff =
        new Date(a.event.at).getTime() - new Date(b.event.at).getTime();
      return diff !== 0 ? diff : a.index - b.index;
    })
    .map((entry) => entry.event);
}

/**
 * DEL 39/42: vilken källa arbetar just NU? Den senaste SOURCE_REQUEST som
 * ännu inte följts av ett resultat eller ett avslutat steg för samma källa.
 * Returnerar null när inget externt anrop pågår - då ska UI:t inte påstå att
 * en källa hämtas.
 */
export function currentActiveSource(
  events: readonly DeepCheckEvent[],
): string | null {
  const sorted = sortEvents(events);
  let active: string | null = null;
  let activeStep: DeepCheckStep | null = null;
  for (const event of sorted) {
    if (event.type === 'SOURCE_REQUEST' && event.source) {
      active = event.source;
      activeStep = event.step;
    } else if (
      event.type === 'SOURCE_RESULT' ||
      event.type === 'SOURCE_UNAVAILABLE'
    ) {
      if (event.source === active) {
        active = null;
        activeStep = null;
      }
    } else if (event.type === 'STEP_FINISHED' && event.step === activeStep) {
      // STEP_FINISHED bär `source: null` och kunde därför aldrig matcha på
      // källa. Den avslutar i stället på STEG: när steget som startade
      // anropet är klart kan dess källa omöjligt fortfarande arbeta. Utan
      // detta fastnade UI:t i "hämtar" så fort en källa saknade sin
      // avslutande händelse.
      active = null;
      activeStep = null;
    }
  }
  return active;
}

/**
 * Har ett påbörjat externt anrop fått ett avslut? Används av
 * aktivitetsloggen: en historisk `SOURCE_REQUEST`-rad ska inte fortsätta
 * animeras som pågående efter att källan svarat eller steget avslutats.
 */
export function isRequestResolved(
  events: readonly DeepCheckEvent[],
  requestIndex: number,
): boolean {
  const sorted = sortEvents(events);
  const request = sorted[requestIndex];
  if (!request || request.type !== 'SOURCE_REQUEST') return true;
  return sorted
    .slice(requestIndex + 1)
    .some(
      (e) =>
        ((e.type === 'SOURCE_RESULT' || e.type === 'SOURCE_UNAVAILABLE') &&
          e.source === request.source) ||
        (e.type === 'STEP_FINISHED' && e.step === request.step),
    );
}

/**
 * BRF-101 DEL 35: de tolv tekniska stegen grupperas till färre visuella noder
 * i pipelinen. Mappningen är DETERMINISTISK och bor här - inte i frontend -
 * så att en nods status alltid kan härledas entydigt ur den verkliga
 * körningens stegstatus.
 */
export const PIPELINE_NODES = [
  { node: 'START', label: 'Start', steps: ['IDENTITY'] },
  {
    node: 'REGISTRY',
    label: 'Officiella register',
    steps: ['BOLAGSVERKET', 'SCB'],
  },
  { node: 'KNOWN', label: 'Kända källor', steps: ['EXISTING_SOURCES'] },
  { node: 'WEB', label: 'Webbplats', steps: ['WEBSITE', 'MANAGER'] },
  { node: 'BROKER', label: 'Mäklarsidor', steps: ['BROKER'] },
  { node: 'DOCUMENTS', label: 'Dokument', steps: ['ANNUAL_REPORTS'] },
  { node: 'PEOPLE', label: 'Styrelse & kontakt', steps: ['BOARD', 'CONTACT'] },
  { node: 'TELECOM', label: 'TV & bredband', steps: ['TELECOM'] },
  { node: 'RESULT', label: 'Resultat', steps: ['COMPARISON'] },
] as const satisfies readonly {
  node: string;
  label: string;
  steps: readonly DeepCheckStep[];
}[];

export type PipelineNodeStatus =
  'PENDING' | 'RUNNING' | 'SUCCESS' | 'PARTIAL' | 'FAILED' | 'SKIPPED';

/**
 * DEL 36. En nod som samlar flera steg får den STRÄNGASTE statusen bland dem,
 * med RUNNING som undantag: pågår något av nodens steg är hela noden RUNNING,
 * eftersom noden då fortfarande arbetar. Ordningen är medvetet vald så att ett
 * misslyckat delsteg aldrig kan gömmas bakom ett lyckat.
 */
export function pipelineNodeStatus(
  stepOutcomes: Partial<Record<DeepCheckStep, PipelineNodeStatus>>,
  nodeSteps: readonly DeepCheckStep[],
): PipelineNodeStatus {
  const statuses = nodeSteps
    .map((step) => stepOutcomes[step])
    .filter((s): s is PipelineNodeStatus => s !== undefined);
  if (statuses.length === 0) return 'PENDING';
  if (statuses.includes('RUNNING')) return 'RUNNING';
  if (statuses.includes('FAILED')) return 'FAILED';
  if (statuses.includes('PARTIAL')) return 'PARTIAL';
  if (statuses.every((s) => s === 'SKIPPED')) return 'SKIPPED';
  if (statuses.some((s) => s === 'PENDING')) return 'PENDING';
  return 'SUCCESS';
}
