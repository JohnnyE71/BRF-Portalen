/**
 * BRF-100 DEL 39: request-budget för EN Deep Check-körning.
 *
 * En enskild BRF får kosta mer än en post i ett massjobb - men aldrig obegränsat.
 * Taken nedan är per KÖRNING, och budgeten kontrolleras FÖRE varje externt anrop.
 *
 * INGEN databas- eller nätverksåtkomst i denna fil.
 */

export type RequestCategory =
  | 'BOLAGSVERKET'
  | 'SCB'
  | 'SEARCH'
  | 'BROKER'
  | 'BOOLI'
  | 'WEBSITE'
  | 'MANAGER'
  | 'DOCUMENT';

/**
 * Taken är satta utifrån vad de tidigare piloterna faktiskt förbrukade, inte
 * gissade: BRF-099B klarade en HEL kommun på 26 anrop, så en enskild förening
 * behöver aldrig i närheten av det för mäklardelen. Bolagsverket och SCB slås
 * upp per organisationsnummer och behöver därför bara ett anrop vardera plus
 * marginal för omförsök.
 */
export const DEEP_CHECK_REQUEST_CAPS: Record<RequestCategory, number> = {
  BOLAGSVERKET: 2,
  SCB: 2,
  SEARCH: 8,
  BROKER: 10,
  BOOLI: 4,
  WEBSITE: 8,
  MANAGER: 4,
  DOCUMENT: 12,
};

export const DEEP_CHECK_TOTAL_CAP = 50;

/**
 * BRF-105: budgeten skiljer nu på RESERVERADE och FAKTISKT UTFÖRDA anrop.
 *
 * BRF-104A hittade ett mätfel: `spend()` anropades FÖRE varje externt anrop
 * för att hålla taket, men samma räknare visades i UI:t som "Externa anrop".
 * Ett steg som reserverade kapacitet och sedan bara läste en lagrad snapshot
 * rapporterade därför ett externt anrop som aldrig gjordes.
 *
 * `used` är fortsatt reservationen och det ENDA som styr taken - kapacitet
 * måste kunna hållas före ett anrop. `executed` räknas upp separat, EFTER att
 * ett anrop faktiskt gått iväg, och är det som ska visas för användaren.
 */
export interface BudgetState {
  /** Reserverad kapacitet per kategori. Styr taken. */
  used: Record<RequestCategory, number>;
  /** Faktiskt utförda externa anrop per kategori. Styr INTE taken. */
  executed: Record<RequestCategory, number>;
  /** Summa reserverade anrop. */
  total: number;
  /** Summa faktiskt utförda anrop. */
  totalExecuted: number;
}

function zeroCounters(): Record<RequestCategory, number> {
  return {
    BOLAGSVERKET: 0,
    SCB: 0,
    SEARCH: 0,
    BROKER: 0,
    BOOLI: 0,
    WEBSITE: 0,
    MANAGER: 0,
    DOCUMENT: 0,
  };
}

export function createBudget(): BudgetState {
  return {
    used: zeroCounters(),
    executed: zeroCounters(),
    total: 0,
    totalExecuted: 0,
  };
}

export type BudgetDecision =
  'ALLOWED' | 'CATEGORY_CAP_REACHED' | 'TOTAL_CAP_REACHED';

/**
 * Kontrolleras FÖRE anropet, aldrig efter. Totaltaket kollas först: när det är
 * nått spelar det ingen roll att en enskild kategori har utrymme kvar.
 */
export function canSpend(
  budget: BudgetState,
  category: RequestCategory,
): BudgetDecision {
  if (budget.total >= DEEP_CHECK_TOTAL_CAP) return 'TOTAL_CAP_REACHED';
  if (budget.used[category] >= DEEP_CHECK_REQUEST_CAPS[category]) {
    return 'CATEGORY_CAP_REACHED';
  }
  return 'ALLOWED';
}

/**
 * Registrerar ett förbrukat anrop. Returnerar ett NYTT tillstånd i stället för
 * att mutera - en budget som råkar delas mellan två steg ska aldrig kunna
 * uppdateras av det ena bakom ryggen på det andra.
 */
export function spend(
  budget: BudgetState,
  category: RequestCategory,
): BudgetState {
  return {
    ...budget,
    used: { ...budget.used, [category]: budget.used[category] + 1 },
    total: budget.total + 1,
  };
}

/**
 * BRF-105: registrerar ett FAKTISKT utfört externt anrop.
 *
 * Anropas EFTER att anropet gått iväg, aldrig före, och påverkar aldrig
 * taken - en reservation som visade sig kunna besvaras ur cache ska inte
 * räknas som ett externt anrop mot användaren.
 */
export function recordExecuted(
  budget: BudgetState,
  category: RequestCategory,
  count = 1,
): BudgetState {
  return {
    ...budget,
    executed: {
      ...budget.executed,
      [category]: budget.executed[category] + count,
    },
    totalExecuted: budget.totalExecuted + count,
  };
}

export function remainingTotal(budget: BudgetState): number {
  return Math.max(0, DEEP_CHECK_TOTAL_CAP - budget.total);
}

/**
 * BRF-106: hur många FAKTISKA externa anrop en kategori får göra just nu.
 *
 * Minsta av kategorins och totalbudgetens kvarvarande utrymme. Detta är den
 * gräns som ska skickas ned till en delegerad tjänst som själv kan göra flera
 * anrop - annars kan tjänsten reservera en enhet och skicka fem.
 */
export function remainingFor(
  budget: BudgetState,
  category: RequestCategory,
): number {
  const categoryLeft = Math.max(
    0,
    DEEP_CHECK_REQUEST_CAPS[category] - budget.used[category],
  );
  return Math.min(categoryLeft, remainingTotal(budget));
}

/**
 * BRF-106: reserverar `count` enheter på en gång.
 *
 * Används före en DELEGERAD operation, där hela det utrymme tjänsten får
 * använda måste hållas i förväg. Reservationen stäms sedan av mot faktisk
 * förbrukning med `reconcileReservation()`.
 */
export function reserve(
  budget: BudgetState,
  category: RequestCategory,
  count: number,
): BudgetState {
  const safe = Math.max(0, count);
  return {
    ...budget,
    used: { ...budget.used, [category]: budget.used[category] + safe },
    total: budget.total + safe,
  };
}

/**
 * BRF-106: stämmer av en reservation mot vad som FAKTISKT förbrukades.
 *
 * En delegerad operation som reserverade 8 enheter men bara gjorde 2 anrop
 * ska lämna tillbaka de 6 oanvända - annars skulle ett försiktigt steg
 * svälta ut de följande. Gjorde den fler anrop än den reserverade (vilket
 * inte ska kunna hända när gränsen skickats ned, men mäts ändå) behålls det
 * högre talet, så att taket aldrig underskattar den verkliga förbrukningen.
 */
export function reconcileReservation(
  budget: BudgetState,
  category: RequestCategory,
  reserved: number,
  actuallyUsed: number,
): BudgetState {
  const delta = Math.max(0, reserved) - Math.max(0, actuallyUsed);
  if (delta === 0) return budget;
  return {
    ...budget,
    used: {
      ...budget.used,
      [category]: Math.max(0, budget.used[category] - delta),
    },
    total: Math.max(0, budget.total - delta),
  };
}
