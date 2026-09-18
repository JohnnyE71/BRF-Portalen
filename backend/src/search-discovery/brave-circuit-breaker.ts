/**
 * BRF-064 DEL 5/I: run-scoped circuit breaker mot Brave Search API.
 *
 * Bakgrund: BRF-063/BRF-064 upptäckte att Brave Search API kan sluta
 * fungera helt (kontobetalning/kvot, HTTP 402) UTAN att detta syns förrän
 * varje enskilt anrop redan gjorts och misslyckats - `SearchExecutionCache`
 * cachar medvetet ALDRIG ett FAILED-resultat (en tidigare felaktig sökning
 * ska alltid kunna omförsökas, se BRF-060), vilket är korrekt design men
 * innebär att en kontonivå-blockering annars ger HUNDRATALS identiska,
 * dömda 402-anrop i en och samma körning (bekräftat: 113 sådana anrop i
 * BRF-064:s tre försök).
 *
 * Denna brytare är MEDVETET separat från cachen och ändrar INGET i dess
 * design (FAILED cachas fortfarande aldrig). Den är en ren,
 * in-memory-räknare skapad EN gång per `BrfEnrichmentRun`-körning (se
 * `EnrichmentJobService.execute()`) - stängs ALDRIG permanent, en ny
 * körning startar alltid CLOSED, så ett senare, verkligt fixat
 * Brave-abonnemang fungerar igen utan någon manuell återställning.
 */
export type BraveOutcome =
  'SUCCESS' | 'NO_RESULT' | 'HTTP_402' | 'OTHER_FAILURE';

const DEFAULT_THRESHOLD = 3;

export class BraveCircuitBreaker {
  private consecutive402Count = 0;
  private opened = false;

  constructor(private readonly threshold: number = DEFAULT_THRESHOLD) {}

  /** true = brytaren är öppen, INGA fler riktiga Brave-anrop ska göras i denna körning. */
  isOpen(): boolean {
    return this.opened;
  }

  /** Hur många konsekutiva HTTP 402 som lett fram till nuvarande läge - för rapportering/loggning. */
  get consecutiveFailureCount(): number {
    return this.consecutive402Count;
  }

  /**
   * Anropas EFTER varje faktiskt gjort (eller cache-återanvänt) Brave-anrop.
   * ENDAST HTTP_402 räknas upp - allt annat (SUCCESS, NO_RESULT, eller en
   * annan sorts fel som t.ex. timeout/nätverksfel) återställer räknaren,
   * eftersom det är den STRIKT KONSEKUTIVA 402-sviten som är signalen på
   * ett kontoproblem, inte enstaka, blandade fel.
   */
  recordOutcome(outcome: BraveOutcome): void {
    if (this.opened) return; // redan öppen - inget mer att räkna
    if (outcome === 'HTTP_402') {
      this.consecutive402Count += 1;
      if (this.consecutive402Count >= this.threshold) {
        this.opened = true;
      }
    } else {
      this.consecutive402Count = 0;
    }
  }
}
