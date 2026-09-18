/**
 * Ren beslutslogik för dokumentinkorgens uppladdningsåtgärd (BRF-113A-pipelinen).
 * Används av `InboxObservationActions` och testas utan React.
 *
 *  - `resolveInboxActionLayout()`  vilken åtgärd som är primär, dess etikett och
 *                                   om den ska öppna originalet automatiskt
 *  - `filePickerStrategy()`        Chromium (showOpenFilePicker, asynkron) kontra
 *                                   Firefox/Safari (dold <input type=file>, MÅSTE
 *                                   klickas SYNKRONT i användarens klick - annars
 *                                   tappas "handling user input" och ingen
 *                                   filväljare öppnas)
 *  - `lockedUploadContext()`        den kontext som visas och som servern låser
 *                                   (BRF, org.nr, dokumenttyp, räkenskapsår, kandidat)
 *
 * VIKTIGT - empiriskt verifierat i riktig Chrome (2026-09-08): window.open()
 * och showOpenFilePicker() FAR INTE anropas i SAMMA klickhanterare. Chromium
 * konsumerar den "transient activation" som showOpenFilePicker kraver redan i
 * window.open-anropet - ett direkt efterfoljande showOpenFilePicker()-anrop
 * kastar SecurityError: "Must be handling a user gesture to show a file
 * picker.", verifierat live (inte antaget). Det finns darfor INGEN
 * webbplattforms-vag till "ett enda klick oppnar BADE originalet och
 * filvaljaren" - varje riktig knapp far konsumera EN aktiveringskravande
 * webblasar-API-atgard. Flodet ar darfor medvetet TVA separata, riktiga klick:
 * (1) "Hamta och importera" laser kontext + oppnar originalet i en ny flik,
 * (2) "Valj den hamtade filen" (i den redan oppna, kontextlasta panelen) ar en
 * EGEN, farsk anvandargest som oppnar filvaljaren (Chromium: startIn:
 * "downloads"; Firefox: dold input, ingen await fore click()). Detta ar i
 * linje med webbplattformens avsiktliga skydd mot att en sida tyst laser
 * godtyckliga just nedladdade filer utan fornyat, uttryckligt samtycke.
 */

export type FilePickerStrategy = "NATIVE_ASYNC" | "INPUT_SYNC";

export function filePickerStrategy(hasShowOpenFilePicker: boolean): FilePickerStrategy {
  return hasShowOpenFilePicker ? "NATIVE_ASYNC" : "INPUT_SYNC";
}

export interface InboxActionInput {
  fetchStatus: "UNKNOWN" | "ALLOWED" | "BLOCKED_BY_ROBOTS" | "LINK_UNAVAILABLE" | "FETCH_FAILED";
  serverFetchAllowed: boolean;
  browsableUrl: string | null;
  browsableSourcePageUrl: string | null;
}

export interface InboxActionLayout {
  /** Primär knapp först i raden. */
  primary: "UPLOAD" | "FETCH";
  /** Uppladdning visas alltid - som primär eller sekundär knapp. */
  upload: "PRIMARY" | "SECONDARY";
  /**
   * "Hämta och importera" när det finns ett original att öppna åt användaren
   * (klicket öppnar originalet i en ny flik OCH låser kontexten); annars
   * "Ladda upp PDF" (inget att öppna - t.ex. en referens utan känd fil-URL).
   */
  uploadLabel: "Hämta och importera" | "Ladda upp PDF";
  /** Sant när uppladdningsklicket ÄVEN ska öppna originalet i en ny flik. */
  combinesDownload: boolean;
  showOpenOriginal: boolean;
  /** "Kontrollera hämtning" (robots-only) visas bara när status är okänd/fel och en URL finns. */
  showCheckFetch: boolean;
  /** Källsida är alltid sekundär metadata, aldrig i primära raden. */
  showSourcePageSecondary: boolean;
  blockedNote: string | null;
}

export const BLOCKED_NOTE = "PDF-filen kan inte hämtas direkt av BRF-Portalen från denna källa.";

export function resolveInboxActionLayout(obs: InboxActionInput): InboxActionLayout {
  const blocked = obs.fetchStatus === "BLOCKED_BY_ROBOTS";
  const fetchPrimary = obs.serverFetchAllowed;
  const hasUrl = !!obs.browsableUrl;
  return {
    primary: fetchPrimary ? "FETCH" : "UPLOAD",
    upload: fetchPrimary ? "SECONDARY" : "PRIMARY",
    uploadLabel: hasUrl ? "Hämta och importera" : "Ladda upp PDF",
    combinesDownload: hasUrl,
    showOpenOriginal: hasUrl,
    showCheckFetch: !fetchPrimary && !blocked && hasUrl,
    showSourcePageSecondary: !!obs.browsableSourcePageUrl && obs.browsableSourcePageUrl !== obs.browsableUrl,
    blockedNote: blocked ? BLOCKED_NOTE : null,
  };
}

export interface UploadContext {
  brfId: string;
  organisationNumber: string | null;
  documentType: "ANNUAL_REPORT";
  fiscalYear: number | null;
  candidateId: string;
  taskKey: string;
}

/** Kontexten låses till EXAKT det fynd användaren klickade på - aldrig ett annat år eller en annan kandidat. */
export function lockedUploadContext(task: { taskKey: string; brf: { id: string; organisationNumber: string | null }; fiscalYear: number | null }, obs: { candidateId: string; suggestedFiscalYear: number | null }): UploadContext {
  return {
    brfId: task.brf.id,
    organisationNumber: task.brf.organisationNumber,
    documentType: "ANNUAL_REPORT",
    fiscalYear: obs.suggestedFiscalYear ?? task.fiscalYear,
    candidateId: obs.candidateId,
    taskKey: task.taskKey,
  };
}
