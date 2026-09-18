/**
 * BRF-109 - EN central källstrategi för årsredovisningar.
 *
 * Före denna sprint bestämde varje steg i Deep Check sin egen ordning: ett
 * webbplatssteg, ett mäklarsteg och ett dokumentsteg som gick direkt till
 * bred websökning. Ingen av dem visste vad de andra hittat, och därför kunde
 * budget läggas på ett år som redan var löst.
 *
 * Här ligger i stället ordningen EN gång, tillsammans med ett separat
 * tillstånd per räkenskapsår. Modulen är REN: den gör inga anrop och känner
 * inga konnektorer. Den svarar bara på "vilken källa står näst på tur för
 * vilket år, och är vi klara med det året?" - orkestreringen sköts av
 * anroparen, som rapporterar tillbaka varje utfall.
 *
 * Det gör att strategin kan beskriva källor som ännu inte är byggda
 * (BOLAGSVERKET, MANAGER) utan att låtsas att de fungerar: en källa som inte
 * är implementerad rapporterar det, kostar noll anrop, och kedjan går vidare.
 */

/** Källorna i prioritetsordning. EXISTING är steg 0 och gör aldrig ett anrop. */
export type AnnualReportSourceId =
  | 'EXISTING'
  | 'BOLAGSVERKET'
  | 'WEBSITE'
  | 'BROKER'
  | 'MANAGER'
  | 'SVENSKBRF'
  | 'BRAVE';

/**
 * Den enda sanningen om källordningen.
 *
 * Billigast och mest precist först; bred websökning sist som fallback. Ingen
 * annan modul får definiera en egen ordning - se ARCHITECTURE.md (BRF-109).
 */
export const ANNUAL_REPORT_SOURCE_ORDER: readonly AnnualReportSourceId[] = [
  'EXISTING',
  'BOLAGSVERKET',
  'WEBSITE',
  'BROKER',
  'MANAGER',
  'SVENSKBRF',
  'BRAVE',
];

/** De källor som kan kosta externa anrop (alla utom steg 0). */
export const EXTERNAL_SOURCE_ORDER: readonly AnnualReportSourceId[] =
  ANNUAL_REPORT_SOURCE_ORDER.filter((s) => s !== 'EXISTING');

/**
 * Utfall per källa och år.
 *
 * Poängen är att "Klar" aldrig ska vara den enda informationen: ett steg som
 * inte kunde göra sin kontroll får aldrig se ut som ett steg som gjorde den
 * och inte hittade något (BRF-105-regeln, här per källa).
 */
export type SourceAttemptStatus =
  /** Dokumentet fanns redan lagrat. Steg 0, noll anrop. */
  | 'ALREADY_PRESENT'
  /** Ett tidigare resultat återanvändes (cache/lagrad körning). Noll anrop. */
  | 'REUSED'
  /** Källan frågades men gav inget för året. */
  | 'NOT_FOUND'
  /** Källan gav ett verifierat dokument. */
  | 'FOUND'
  /** Källan finns men är avstängd/pausad i konfigurationen. */
  | 'NOT_CONFIGURED'
  /** Källan är inte byggd än. Noll anrop, kedjan fortsätter. */
  | 'NOT_IMPLEMENTED'
  /** Källan är irrelevant för just denna förening (t.ex. ingen känd webbplats). */
  | 'NOT_APPLICABLE'
  /** Året var redan löst när källan stod på tur. Noll anrop. */
  | 'SKIPPED_SATISFIED'
  /** Resursen fanns men fick inte hämtas (robots). Aldrig en bypass. */
  | 'BLOCKED'
  /** Budgeten tog slut innan källan hann köras. */
  | 'BUDGET_EXHAUSTED'
  /** Anropet gjordes men misslyckades. */
  | 'ERROR';

/** Statusar som ALDRIG får kosta ett externt anrop. */
export const ZERO_REQUEST_STATUSES: readonly SourceAttemptStatus[] = [
  'ALREADY_PRESENT',
  'REUSED',
  'NOT_CONFIGURED',
  'NOT_IMPLEMENTED',
  'NOT_APPLICABLE',
  'SKIPPED_SATISFIED',
  'BUDGET_EXHAUSTED',
];

/** Tillstånd per räkenskapsår. */
export type YearState =
  /** Fanns redan lagrat innan kontrollen började. */
  | 'ALREADY_PRESENT'
  /** Saknas, ingen källa prövad än. */
  | 'MISSING'
  /** Minst en källa prövad, inget verifierat ännu. */
  | 'SOURCE_CHECK'
  /** En kandidat hittad men inte verifierad. */
  | 'CANDIDATE_FOUND'
  /** Ett verifierat dokument finns för året. */
  | 'VERIFIED'
  /** Klart - ingen ytterligare discovery ska göras. */
  | 'SATISFIED';

export interface SourceAttempt {
  source: AnnualReportSourceId;
  status: SourceAttemptStatus;
  requests: number;
  candidates: number;
  verified: number;
  blocked: number;
  note: string | null;
}

export interface YearPlan {
  fiscalYear: number;
  state: YearState;
  attempts: SourceAttempt[];
  satisfiedBy: AnnualReportSourceId | null;
}

export interface RecordAttemptInput {
  source: AnnualReportSourceId;
  fiscalYear: number;
  status: SourceAttemptStatus;
  requests?: number;
  candidates?: number;
  verified?: number;
  blocked?: number;
  note?: string | null;
}

/** Ett dokument som en källa faktiskt levererade. */
export interface DeliveredDocument {
  fiscalYear: number;
  source: AnnualReportSourceId;
  verified: boolean;
  /** BRF-115: referensen hittades men källans robots.txt hindrar hämtning - en FUNNEN, blockerad referens. */
  blocked?: boolean;
}

/**
 * Planen för EN förening.
 *
 * Håller ett eget tillstånd per aktivt år och registrerar varje källförsök.
 * Ett fynd för 2024 kan aldrig markera 2025 som klart - det är hela poängen
 * med att åren är separata.
 */
export class AnnualReportSourcePlan {
  private readonly years = new Map<number, YearPlan>();
  /** År utanför det aktiva fönstret som ändå levererades (BRF-097). */
  private readonly historical: DeliveredDocument[] = [];

  constructor(
    activeYears: readonly number[],
    knownFiscalYears: readonly number[] = [],
  ) {
    const known = new Set(knownFiscalYears);
    for (const year of [...activeYears].sort((a, b) => b - a)) {
      const alreadyPresent = known.has(year);
      this.years.set(year, {
        fiscalYear: year,
        state: alreadyPresent ? 'ALREADY_PRESENT' : 'MISSING',
        attempts: alreadyPresent
          ? [
              {
                source: 'EXISTING',
                status: 'ALREADY_PRESENT',
                requests: 0,
                candidates: 0,
                verified: 0,
                blocked: 0,
                note: 'Verifierad årsredovisning fanns redan lagrad.',
              },
            ]
          : [],
        satisfiedBy: alreadyPresent ? 'EXISTING' : null,
      });
    }
  }

  /** Alla aktiva år, nyast först. */
  allYears(): YearPlan[] {
    return [...this.years.values()].sort((a, b) => b.fiscalYear - a.fiscalYear);
  }

  /** Är året klart? Ett klart år får aldrig kosta mer budget. */
  isSatisfied(fiscalYear: number): boolean {
    const y = this.years.get(fiscalYear);
    if (!y) return false;
    return (
      y.state === 'SATISFIED' ||
      y.state === 'VERIFIED' ||
      y.state === 'ALREADY_PRESENT'
    );
  }

  /** De år som fortfarande behöver en källa, nyast först. */
  pendingYears(): number[] {
    return this.allYears()
      .filter((y) => !this.isSatisfied(y.fiscalYear))
      .map((y) => y.fiscalYear);
  }

  /** Finns det något kvar att göra alls? */
  hasPendingWork(): boolean {
    return this.pendingYears().length > 0;
  }

  /** Registrerar ett källförsök för ETT år. */
  recordAttempt(input: RecordAttemptInput): void {
    const year = this.years.get(input.fiscalYear);
    if (!year) return;

    const attempt: SourceAttempt = {
      source: input.source,
      status: input.status,
      requests: input.requests ?? 0,
      candidates: input.candidates ?? 0,
      verified: input.verified ?? 0,
      blocked: input.blocked ?? 0,
      note: input.note ?? null,
    };
    year.attempts.push(attempt);

    if (input.status === 'FOUND' && attempt.verified > 0) {
      year.state = 'SATISFIED';
      year.satisfiedBy = input.source;
      return;
    }
    if (attempt.candidates > 0 && year.state === 'MISSING') {
      year.state = 'CANDIDATE_FOUND';
      return;
    }
    if (year.state === 'MISSING') {
      year.state = 'SOURCE_CHECK';
    }
  }

  /**
   * Markerar alla ännu olösta år som prövade av en källa som inte kunde köras.
   *
   * Används när en hel källa är otillgänglig (inte byggd, avstängd, utanför
   * budget) - den ska då synas i telemetrin för varje år den skulle ha
   * täckt, med noll anrop, i stället för att tyst utebli.
   */
  recordSourceUnavailable(
    source: AnnualReportSourceId,
    status: SourceAttemptStatus,
    note?: string,
  ): void {
    for (const fiscalYear of this.pendingYears()) {
      this.recordAttempt({
        source,
        fiscalYear,
        status,
        note: note ?? null,
      });
    }
  }

  /** Registrerar att ett redan löst år hoppades över av en källa. */
  recordSkippedSatisfied(source: AnnualReportSourceId): void {
    for (const year of this.allYears()) {
      if (!this.isSatisfied(year.fiscalYear)) continue;
      if (year.satisfiedBy === source) continue;
      // Ett år som löstes av en TIDIGARE källa ska synas som medvetet
      // överhoppat av de senare - det är beviset på att early-stop verkade.
      if (year.attempts.some((a) => a.source === source)) continue;
      year.attempts.push({
        source,
        status: 'SKIPPED_SATISFIED',
        requests: 0,
        candidates: 0,
        verified: 0,
        blocked: 0,
        note: null,
      });
    }
  }

  /**
   * Tar emot ett dokument som en källa levererade.
   *
   * Året i dokumentet styr - ALDRIG året som söktes. En sökning efter 2025
   * som råkar hitta 2024 löser 2024, inte 2025. Ett dokument utanför det
   * aktiva fönstret registreras som historiskt och hanteras enligt BRF-097,
   * men skapar aldrig ett nytt aktivt sökmål.
   */
  acceptDocument(doc: DeliveredDocument): 'ACTIVE_YEAR' | 'HISTORICAL' {
    if (!this.years.has(doc.fiscalYear)) {
      this.historical.push(doc);
      return 'HISTORICAL';
    }
    if (doc.verified) {
      this.recordAttempt({
        source: doc.source,
        fiscalYear: doc.fiscalYear,
        status: 'FOUND',
        verified: 1,
        candidates: 1,
      });
    } else if (doc.blocked) {
      // BRF-115/BRF-113 §2: en robots-blockerad referens är hittad, inte saknad.
      this.recordAttempt({
        source: doc.source,
        fiscalYear: doc.fiscalYear,
        status: 'BLOCKED',
        candidates: 1,
        blocked: 1,
      });
    } else {
      this.recordAttempt({
        source: doc.source,
        fiscalYear: doc.fiscalYear,
        status: 'NOT_FOUND',
        candidates: 1,
      });
    }
    return 'ACTIVE_YEAR';
  }

  historicalDocuments(): DeliveredDocument[] {
    return [...this.historical];
  }

  /** Totalt antal faktiskt utförda externa anrop enligt planen. */
  totalRequests(): number {
    return this.allYears().reduce(
      (sum, y) => sum + y.attempts.reduce((s, a) => s + a.requests, 0),
      0,
    );
  }

  /** De år som verkligen fick minst ett riktigt källförsök. */
  attemptedYears(): number[] {
    return this.allYears()
      .filter((y) =>
        y.attempts.some(
          (a) => !ZERO_REQUEST_STATUSES.includes(a.status) || a.requests > 0,
        ),
      )
      .map((y) => y.fiscalYear);
  }
}

/**
 * Kontrollerar att ett registrerat försök inte bröt mot noll-anrops-regeln.
 *
 * Ett `NOT_IMPLEMENTED` eller `SKIPPED_SATISFIED` som ändå bokfört ett anrop
 * betyder att något gjorde ett riktigt anrop det inte fick göra.
 */
export function findRequestAccountingViolations(
  plan: AnnualReportSourcePlan,
): { fiscalYear: number; attempt: SourceAttempt }[] {
  const bad: { fiscalYear: number; attempt: SourceAttempt }[] = [];
  for (const year of plan.allYears()) {
    for (const attempt of year.attempts) {
      if (
        ZERO_REQUEST_STATUSES.includes(attempt.status) &&
        attempt.requests > 0
      ) {
        bad.push({ fiscalYear: year.fiscalYear, attempt });
      }
    }
  }
  return bad;
}
