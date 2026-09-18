"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { filePickerStrategy, lockedUploadContext, resolveInboxActionLayout } from "@/lib/upload-action";
import Link from "next/link";
import {
  cancelInboxPreview,
  checkInboxFetchStatus,
  commitInboxImport,
  FETCH_STATUS_LABELS,
  fetchInboxPreview,
  InboxApiError,
  inboxPreviewFileUrl,
  listInboxAttempts,
  previewInboxUpload,
  rejectInboxCandidate,
  REVIEW_OUTCOME_LABELS,
  SOURCE_KIND_LABELS,
  type DocumentCandidateReviewOutcome,
  type InboxImportAttempt,
  type InboxObservation,
  type InboxTask,
  type InboxUploadPreview,
} from "@/lib/api";

/**
 * BRF-115: åtgärdskolumnen för EN dokumentobservation (Hämta och verifiera /
 * Ladda upp PDF / förhandsgranskning / Godkänn import / Avbryt / historik),
 * bruten ut ur Dokumentfynd så att BRF-detaljsidan använder EXAKT samma
 * kandidat-låsta BRF-113A-flöde (preview -> audit -> commit). Inga nya
 * skrivvägar - bara samma komponent på två ställen.
 */

/**
 * BRF-113/113A/113B - Dokumentfynd: den KANONISKA gransknings- och
 * importvyn för dokument. Legacy-sidan "Dokumentkandidater" omdirigerar hit.
 *
 * Åtgärderna styrs av persisterad status (BRF-113B §7), aldrig generiskt:
 *   ALLOWED            Förhandsgranska (server hämtar kandidatens lagrade URL)
 *   BLOCKED_BY_ROBOTS  Öppna original + Ladda upp PDF (aldrig server-hämtning)
 *   UNKNOWN/FAILED     Kontrollera hämtning (robots-only) / Öppna original / Ladda upp PDF
 *   LINK_UNAVAILABLE   Öppna källsida + Markera länk saknas
 *   ALREADY_EXISTS     Öppna dokument
 *   IMPORTED           Öppna dokument
 *   CONFLICT           Granska konflikt
 *   REJECTED           Visa avvisningsorsak
 *
 * Alla inmatningsvägar (server-hämtning, manuell fil, drag-and-drop,
 * inklistring) landar i EXAKT samma serververifiering, preview, audit och
 * explicita commit. Godkänn import renderas bara när servern gett en
 * preview-biljett. Inget importeras automatiskt.
 *
 * Använder useSearchParams under page-level Suspense - verifiera i
 * produktionsbuild (Next 16.3.2/Turbopack, se CLAUDE.md).
 */

const PREVIEW_STATUS_STYLES: Record<InboxUploadPreview["status"], string> = {
  READY: "bg-emerald-100 text-emerald-800",
  WARNING: "bg-amber-100 text-amber-800",
  CONFLICT: "bg-rose-100 text-rose-800",
  BLOCKED: "bg-rose-100 text-rose-800",
};

const PREVIEW_STATUS_LABELS: Record<InboxUploadPreview["status"], string> = {
  READY: "READY - kan importeras",
  WARNING: "WARNING - kan importeras, kontrollera varningarna",
  CONFLICT: "CONFLICT - IMPORT STOPPAD",
  BLOCKED: "BLOCKED - IMPORT STOPPAD",
};

const INGRESS_LABELS: Record<string, string> = {
  MANUAL_UPLOAD: "manuell fil",
  SERVER_FETCH: "server-hämtning",
};

const ATTEMPT_STATUS_LABELS: Record<string, string> = {
  STARTED: "påbörjad",
  READY: "klar för godkännande",
  BLOCKED: "stoppad",
  CONFLICT: "stoppad - fel BRF",
  ERROR: "fel",
  EXPIRED: "utgången",
  CANCELLED: "avbruten",
  COMMITTED: "importerad",
  ALREADY_EXISTS: "fanns redan",
};

function fmtTime(iso: string): string {
  const d = new Date(iso);
  return `${d.toLocaleDateString("sv-SE")} ${d.toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" })}`;
}

function fmtKb(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} kB`;
}

/** Läsbar "fynd"-etikett: var referensen hittades (sista segmentet av källsidan, t.ex. helgas-vag-17) + dokumentets titel. */
function findingLabel(obs: InboxObservation): string {
  const src = obs.sourcePageUrl ?? obs.url;
  let where = src;
  try {
    const u = new URL(src);
    const seg = u.pathname.split("/").filter(Boolean);
    where = seg.length ? decodeURIComponent(seg[seg.length - 1]) : u.hostname;
  } catch {
    /* behåll råsträngen */
  }
  return obs.title ? `${where} · ${obs.title}` : where;
}

/** Chrome/Edge (localhost/HTTPS): öppna filväljaren direkt i Hämtade filer. Annars null -> vanlig <input type=file>. */
async function pickPdfFromDownloads(): Promise<File | null | "unsupported"> {
  const w = window as unknown as {
    showOpenFilePicker?: (o: unknown) => Promise<{ getFile: () => Promise<File> }[]>;
  };
  if (typeof w.showOpenFilePicker !== "function") return "unsupported";
  try {
    const handles = await w.showOpenFilePicker({
      multiple: false,
      startIn: "downloads",
      types: [{ description: "PDF", accept: { "application/pdf": [".pdf"] } }],
    });
    return handles[0] ? await handles[0].getFile() : null;
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") return null;
    return "unsupported";
  }
}

type Phase = "idle" | "context" | "uploading" | "verifying" | "fetching" | "checking" | "preview" | "committing" | "done" | "rejecting";

const DOWNLOADED_FILE_HINT = 'Originalet har öppnats i en ny flik. Hämta filen där (spara/ladda ned den om webbläsaren inte gör det automatiskt) och klicka sedan på "Välj den hämtade filen" nedan.';

export function ObservationActions({ obs, task, onChanged, compact }: { obs: InboxObservation; task: InboxTask; onChanged: () => void; compact?: boolean }) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [preview, setPreview] = useState<InboxUploadPreview | null>(null);
  const [localFileUrl, setLocalFileUrl] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [messageTone, setMessageTone] = useState<"ok" | "warn" | "error">("ok");
  const [showHistory, setShowHistory] = useState(false);
  const [showConflict, setShowConflict] = useState(false);
  const [showRejection, setShowRejection] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const imported = obs.status === "IMPORTED" || task.state === "IMPORTED";
  const documentId = obs.importedDocumentId ?? task.existingDocumentId;
  const rejected = obs.status === "REJECTED";
  const conflict = obs.identityConfidence === "CONFLICT";
  const linkGone = obs.fetchStatus === "LINK_UNAVAILABLE";
  const blockedByRobots = obs.fetchStatus === "BLOCKED_BY_ROBOTS";
  const canImport = !imported && !rejected && !task.existingDocumentId;
  const busy = phase === "uploading" || phase === "verifying" || phase === "fetching" || phase === "checking" || phase === "committing" || phase === "rejecting";

  useEffect(() => {
    return () => {
      if (localFileUrl) URL.revokeObjectURL(localFileUrl);
    };
  }, [localFileUrl]);

  const say = (text: string, tone: "ok" | "warn" | "error") => {
    setMessage(text);
    setMessageTone(tone);
  };

  const fail = (e: unknown) => {
    if (e instanceof InboxApiError && (e.code === "PREVIEW_EXPIRED" || e.code === "PREVIEW_CANCELLED")) {
      say(e.code === "PREVIEW_EXPIRED" ? "Förhandsgranskningen har gått ut. Ladda upp PDF-filen igen." : "Förhandsgranskningen är avbruten. Ladda upp PDF-filen igen om du vill importera.", "warn");
      setPreview(null);
      setPhase("idle");
      return;
    }
    say(e instanceof Error ? e.message : String(e), "error");
  };

  const takeFile = async (file: File | undefined | null) => {
    if (!file) return;
    if (file.type && file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
      say("Endast PDF-filer kan importeras.", "error");
      return;
    }
    setMessage(null);
    setPreview(null);
    if (localFileUrl) URL.revokeObjectURL(localFileUrl);
    setLocalFileUrl(URL.createObjectURL(file));
    setPhase("uploading");
    try {
      setPhase("verifying");
      const p = await previewInboxUpload(obs.candidateId, file);
      setPreview(p);
      setPhase("preview");
    } catch (e) {
      fail(e);
      setPhase("idle");
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  /**
   * Öppnar filväljaren i SAMMA användarklick. Firefox/Safari saknar
   * showOpenFilePicker och kräver att den dolda <input type=file> klickas
   * synkront - ett await före click() gör att "handling user input" tappas
   * och ingen dialog öppnas. Chromium får den nativa väljaren (Hämtade filer).
   */
  const openFilePicker = () => {
    const w = window as unknown as { showOpenFilePicker?: unknown };
    if (filePickerStrategy(typeof w.showOpenFilePicker === "function") === "INPUT_SYNC") {
      fileRef.current?.click();
      return;
    }
    void pickPdfFromDownloads().then((r) => {
      if (r === "unsupported") fileRef.current?.click();
      else void takeFile(r);
    });
  };
  const onPick = () => openFilePicker();

  const onServerFetch = async () => {
    setMessage(null);
    setPreview(null);
    setLocalFileUrl(null);
    setPhase("fetching");
    try {
      const p = await fetchInboxPreview(obs.candidateId);
      setPreview(p);
      setPhase("preview");
      if (p.blockCode === "ROBOTS_DISALLOWED" || p.blockCode === "FETCH_FAILED") onChanged();
    } catch (e) {
      fail(e);
      setPhase("idle");
    }
  };

  const onCheckFetch = async () => {
    setMessage(null);
    setPhase("checking");
    try {
      const r = await checkInboxFetchStatus(obs.candidateId);
      say(r.serverFetchAllowed ? "Källan tillåter automatisk hämtning - välj Förhandsgranska." : "Automatisk hämtning är inte tillåten för denna källa. Öppna originalet och ladda upp PDF-filen.", r.serverFetchAllowed ? "ok" : "warn");
      setPhase("idle");
      onChanged();
    } catch (e) {
      fail(e);
      setPhase("idle");
    }
  };

  const onCommit = async () => {
    if (!preview?.previewId) return;
    setPhase("committing");
    try {
      const r = await commitInboxImport(obs.candidateId, preview.previewId);
      say(
        r.alreadyExisted ? `Dokumentet fanns redan (dokument ${r.documentId.slice(0, 8)}…) - referensen kopplades till det.` : `Importerad som årsredovisning ${r.fiscalYear} (dokument ${r.documentId.slice(0, 8)}…).`,
        "ok",
      );
      setPhase("done");
      setPreview(null);
      onChanged();
    } catch (e) {
      fail(e);
      if (phase !== "idle") setPhase("preview");
    }
  };

  const onCancel = async () => {
    const p = preview;
    setPreview(null);
    setPhase("idle");
    if (localFileUrl) {
      URL.revokeObjectURL(localFileUrl);
      setLocalFileUrl(null);
    }
    if (!p) return;
    try {
      await cancelInboxPreview(obs.candidateId, { previewId: p.previewId, attemptId: p.attemptId });
      say("Förhandsgranskningen avbröts. Ingenting importerades.", "ok");
    } catch (e) {
      fail(e);
    }
  };

  const onReject = async (outcome: DocumentCandidateReviewOutcome) => {
    setPhase("rejecting");
    try {
      await rejectInboxCandidate(obs.candidateId, outcome);
      say(`Markerad: ${REVIEW_OUTCOME_LABELS[outcome]}.`, "ok");
      setPhase("done");
      onChanged();
    } catch (e) {
      fail(e);
      setPhase("idle");
    }
  };

  const blockedFetchAllowed = obs.serverFetchAllowed;
  const openOriginal = obs.browsableUrl ? (
    <a
      href={obs.browsableUrl}
      target="_blank"
      rel="noopener noreferrer"
      className={`rounded-md border border-slate-300 bg-white font-medium text-slate-700 hover:bg-slate-50 ${compact ? "px-2.5 py-1 text-xs" : "px-3 py-1.5 text-sm"}`}
      title={obs.browsableUrl}
      data-testid="inbox-open-original"
      onClick={() => {
        // §11: behåll uppgiftens kontext medan originalet är öppet i en annan flik.
        if (canImport && !blockedFetchAllowed) setPhase("context");
      }}
    >
      Öppna original ↗
    </a>
  ) : null;
  const openSourcePage =
    obs.browsableSourcePageUrl && obs.browsableSourcePageUrl !== obs.browsableUrl ? (
      <a href={obs.browsableSourcePageUrl} target="_blank" rel="noopener noreferrer" className="text-slate-500 underline-offset-2 hover:text-slate-700 hover:underline" title={obs.browsableSourcePageUrl} data-testid="inbox-open-source-page">
        {linkGone ? "Öppna källsida ↗" : "Källsida ↗"}
      </a>
    ) : null;
  const historyButton = (
    <button type="button" className="text-slate-500 underline-offset-2 hover:text-slate-700 hover:underline" onClick={() => setShowHistory((v) => !v)}>
      {showHistory ? "Dölj importhistorik" : "Importhistorik"}
    </button>
  );

  // ---------------------------------------------------------------- §7: åtgärd per status
  let actions: ReactNode;
  if (imported || (task.existingDocumentId && !rejected)) {
    actions = (
      <>
        {documentId ? (
          <Link href={`/documents/${documentId}`} className="rounded bg-sky-600 px-2 py-0.5 text-white hover:bg-sky-700">
            Öppna dokument
          </Link>
        ) : (
          <span className="rounded bg-sky-100 px-2 py-0.5 text-sky-800">Importerad</span>
        )}
        {openOriginal}
        {!imported && task.existingDocumentId && phase === "idle" && (
          <button className="rounded border px-2 py-0.5" onClick={() => void onReject("ALREADY_EXISTS")}>
            Markera som redan importerad
          </button>
        )}
        {historyButton}
      </>
    );
  } else if (rejected) {
    actions = (
      <>
        <button className="rounded border border-slate-300 px-2 py-0.5" onClick={() => setShowRejection((v) => !v)}>
          {showRejection ? "Dölj avvisningsorsak" : "Visa avvisningsorsak"}
        </button>
        {openOriginal}
        {historyButton}
      </>
    );
  } else if (conflict) {
    actions = (
      <>
        <button className="rounded bg-rose-600 px-2 py-0.5 text-white hover:bg-rose-700" onClick={() => setShowConflict((v) => !v)}>
          {showConflict ? "Dölj konflikt" : "Granska konflikt"}
        </button>
        {openOriginal}
        {openSourcePage}
        {historyButton}
      </>
    );
  } else if (linkGone) {
    actions = (
      <>
        {openSourcePage ?? openOriginal}
        {phase === "idle" && (
          <button className="rounded border px-2 py-0.5" onClick={() => void onReject("LINK_UNAVAILABLE")}>
            Markera länk saknas
          </button>
        )}
        {historyButton}
      </>
    );
  } else {
    // UX (2026-09-08): "Hämta och importera" är den primära åtgärden för ett fynd som inte kan
    // hämtas automatiskt av servern - en riktig knapp FÖRST i raden, "Öppna original" som sekundär
    // knapp bredvid. Klicket öppnar originalet i en ny flik OCH låser kontexten i SAMMA klick (två
    // separata, sida-vid-sida DOM-åtgärder - window.open konsumerar ingen React-state och kan
    // därför blandas fritt med setPhase). Filväljaren öppnas MEDVETET INTE i samma klick - se
    // motiveringen i upload-action.ts (window.open + showOpenFilePicker i en och samma handler
    // failar i Chromium, empiriskt verifierat). Andra, separata klicket är knappen "Välj den
    // hämtade filen" i kontextpanelen nedan. För en källa som tillåter hämtning är "Hämta och
    // verifiera" primär och uppladdning sekundär. Källsida, Avvisa och Importhistorik ligger på en
    // egen nedtonad rad. Samma BRF-113A-pipeline (kontext → fil → verifiering → commit) hela vägen.
    const layout = resolveInboxActionLayout(obs);
    const uploadPrimary = layout.upload === "PRIMARY";
    const startDownloadAndLockContext = () => {
      setMessage(null);
      setPhase("context");
      if (layout.combinesDownload && obs.browsableUrl) window.open(obs.browsableUrl, "_blank", "noopener,noreferrer");
    };
    const uploadButton =
      phase !== "preview" && phase !== "committing" && phase !== "context" ? (
        <button
          type="button"
          className={`rounded-md font-medium disabled:opacity-50 ${compact ? "px-2.5 py-1 text-xs" : "px-3 py-1.5 text-sm"} ${uploadPrimary ? "bg-blue-600 text-white hover:bg-blue-700" : "border border-blue-600 bg-white text-blue-700 hover:bg-blue-50"}`}
          disabled={busy}
          data-testid="inbox-upload-pdf"
          title={layout.combinesDownload ? "Öppnar originalet i en ny flik och låser kontexten för just denna förening, dokumenttyp och räkenskapsår. Inget importeras utan att du godkänner förhandsgranskningen." : "Öppnar filväljaren för just denna förening, dokumenttyp och räkenskapsår. Inget importeras utan att du godkänner förhandsgranskningen."}
          onClick={startDownloadAndLockContext}
        >
          {phase === "uploading" ? "Laddar upp…" : phase === "verifying" ? "Verifierar…" : layout.uploadLabel}
        </button>
      ) : null;
    const fetchButton =
      phase !== "preview" && phase !== "committing" && phase !== "context" ? (
        obs.serverFetchAllowed ? (
          <button type="button" className={`rounded-md bg-emerald-700 font-medium text-white hover:bg-emerald-800 disabled:opacity-50 ${compact ? "px-2.5 py-1 text-xs" : "px-3 py-1.5 text-sm"}`} disabled={busy} title="Servern hämtar referensens egen, redan lagrade adress och visar en förhandsgranskning. Inget importeras utan godkännande." onClick={() => void onServerFetch()}>
            {phase === "fetching" ? "Hämtar…" : "Hämta och verifiera"}
          </button>
        ) : layout.showCheckFetch ? (
          <button type="button" className={`rounded-md border border-emerald-700 bg-white font-medium text-emerald-800 hover:bg-emerald-50 disabled:opacity-50 ${compact ? "px-2.5 py-1 text-xs" : "px-3 py-1.5 text-sm"}`} disabled={busy} title="Kontrollerar enbart källans robots.txt (ett anrop) - hämtar inte dokumentet." onClick={() => void onCheckFetch()}>
            {phase === "checking" ? "Kontrollerar…" : "Kontrollera hämtning"}
          </button>
        ) : null
      ) : null;
    actions = (
      <>
        <div className="flex flex-wrap items-center gap-2" data-testid="inbox-primary-actions">
          {uploadPrimary ? uploadButton : fetchButton}
          {uploadPrimary ? openOriginal : uploadButton}
          {uploadPrimary ? fetchButton : openOriginal}
        </div>
        <div className={`flex flex-wrap items-center gap-3 ${compact ? "text-[11px]" : "text-xs"}`} data-testid="inbox-secondary-actions">
          {openSourcePage}
          {phase === "idle" && (
            <select className="rounded border border-slate-200 bg-white px-1 py-0.5 text-slate-600" defaultValue="" onChange={(e) => e.target.value && void onReject(e.target.value as DocumentCandidateReviewOutcome)} aria-label="Avvisa fyndet">
              <option value="">Avvisa…</option>
              {(Object.keys(REVIEW_OUTCOME_LABELS) as DocumentCandidateReviewOutcome[]).map((o) => (
                <option key={o} value={o}>
                  {REVIEW_OUTCOME_LABELS[o]}
                </option>
              ))}
            </select>
          )}
          {historyButton}
        </div>
      </>
    );
  }

  const viewerUrl = preview ? (preview.inputMode === "SERVER_FETCH" && preview.previewId ? inboxPreviewFileUrl(obs.candidateId, preview.previewId) : localFileUrl) : null;

  return (
    <div className={`flex flex-col gap-1 ${compact ? "text-xs" : "text-sm"}`}>
      {/* §15: robots-läget visas INNAN någon åtgärd - aldrig som en överraskning efteråt. */}
      {blockedByRobots && canImport && !conflict && (
        <div className="text-xs text-amber-800" data-testid="inbox-blocked-note">
          {resolveInboxActionLayout(obs).blockedNote}
        </div>
      )}
      {/* Filväljaren ligger utanför kontextpanelen så att "Ladda upp PDF" kan öppna den direkt i samma klick. */}
      <input ref={fileRef} type="file" accept="application/pdf,.pdf" className="hidden" onChange={(e) => void takeFile(e.target.files?.[0])} />
      <div className="flex flex-col gap-1.5">{actions}</div>

      {showRejection && rejected && (
        <div className="mt-1 rounded border border-slate-200 bg-slate-50 p-2 text-xs">
          <div>
            <span className="text-slate-500">Avvisad:</span> {obs.reviewOutcome ? REVIEW_OUTCOME_LABELS[obs.reviewOutcome] : "orsak saknas"}
          </div>
          {obs.reviewNote && <div className="text-slate-600">{obs.reviewNote}</div>}
        </div>
      )}

      {showConflict && conflict && (
        <div className="mt-1 rounded border border-rose-200 bg-rose-50 p-2 text-xs" data-testid="conflict-panel">
          <div className="font-semibold text-rose-800">Identitetskonflikt</div>
          <p className="text-rose-800">Källan innehåller ett annat organisationsnummer än {task.brf.name} ({task.brf.organisationNumber ?? "–"}). Referensen får inte importeras till denna förening. Kontrollera originalet och markera rätt utfall.</p>
          <div className="mt-1 text-slate-600">
            Källa: {obs.providerLabel ?? obs.sourceDomain} · {obs.discoveryMethod} · {findingLabel(obs)}
          </div>
          {phase === "idle" && (
            <div className="mt-2 flex flex-wrap gap-1">
              <button className="rounded border px-2 py-0.5" onClick={() => void onReject("WRONG_BRF")}>
                Fel förening
              </button>
              <button className="rounded border px-2 py-0.5" onClick={() => void onReject("CONFLICT")}>
                Motstridig identitet
              </button>
              <button className="rounded border px-2 py-0.5" onClick={() => void onReject("WRONG_DOCUMENT")}>
                Fel dokument
              </button>
            </div>
          )}
        </div>
      )}

      {/* §5/§11: kontexten visas INNAN fil väljs och ligger kvar medan originalet är öppet i en annan flik. */}
      {phase === "context" && canImport && (
        <div
          className={`mt-1 rounded border p-2 text-xs ${dragOver ? "border-indigo-500 bg-indigo-100/60" : "border-indigo-300 bg-indigo-50/40"}`}
          data-testid="upload-context"
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            void takeFile(e.dataTransfer.files?.[0]);
          }}
          onPaste={(e) => {
            const f = Array.from(e.clipboardData.files ?? [])[0];
            if (f) void takeFile(f);
          }}
          tabIndex={0}
        >
          <div className="mb-1 font-semibold" data-testid="inbox-upload-context" data-brf-id={lockedUploadContext(task, obs).brfId} data-organisation-number={lockedUploadContext(task, obs).organisationNumber ?? ""} data-document-type={lockedUploadContext(task, obs).documentType} data-fiscal-year={lockedUploadContext(task, obs).fiscalYear ?? ""} data-candidate-id={lockedUploadContext(task, obs).candidateId}>
            Importera PDF för: {task.brf.name} · Årsredovisning {obs.suggestedFiscalYear ?? "(okänt år)"}
          </div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
            <dt className="text-slate-500">BRF</dt>
            <dd className="font-medium">{task.brf.name}</dd>
            <dt className="text-slate-500">Org.nr</dt>
            <dd>{task.brf.organisationNumber ?? "–"}</dd>
            <dt className="text-slate-500">Förväntat dokument</dt>
            <dd>Årsredovisning {obs.suggestedFiscalYear ?? "(okänt år)"}</dd>
            <dt className="text-slate-500">Källa</dt>
            <dd>
              {obs.providerLabel ?? SOURCE_KIND_LABELS[obs.sourceKind]} · {SOURCE_KIND_LABELS[obs.sourceKind]}
            </dd>
            <dt className="text-slate-500">Fynd</dt>
            <dd className="break-all">{findingLabel(obs)}</dd>
            <dt className="text-slate-500">Hämtning</dt>
            <dd>{FETCH_STATUS_LABELS[obs.fetchStatus]}</dd>
            <dt className="text-slate-500">Dokumentkandidat</dt>
            <dd className="font-mono">{obs.candidateId}</dd>
          </dl>
          <p className="mt-1 text-slate-600">
            {obs.browsableUrl ? DOWNLOADED_FILE_HINT : "Öppna originalet i din webbläsare, ladda ned det och lägg filen här."}{" "}
            Filnamnet används aldrig som identitet: servern läser organisationsnummer, dokumenttyp och räkenskapsår ur PDF-innehållet och stoppar importen om de inte stämmer med raden ovan.
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <button type="button" className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700" data-testid="inbox-pick-downloaded-file" onClick={() => void onPick()}>
              {obs.browsableUrl ? "Välj den hämtade filen" : "Välj PDF-fil…"}
            </button>
            {obs.browsableUrl && (
              <a href={obs.browsableUrl} target="_blank" rel="noopener noreferrer" className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50">
                Öppna original ↗
              </a>
            )}
            <span className="text-slate-500">…eller dra PDF-filen hit (från Hämtade filer eller nedladdningslistan), eller klistra in den.</span>
            <button className="rounded border px-2 py-1" onClick={() => setPhase("idle")}>
              Stäng
            </button>
          </div>
        </div>
      )}

      {preview && phase !== "done" && (
        <div className="mt-1 rounded border border-slate-300 bg-white p-2 text-xs" data-testid="upload-preview">
          <div className="mb-1 flex flex-wrap items-center gap-2">
            <span className="font-semibold">Importförhandsgranskning</span>
            <span className={`rounded px-2 py-0.5 ${PREVIEW_STATUS_STYLES[preview.status]}`}>{PREVIEW_STATUS_LABELS[preview.status]}</span>
            <span className="text-slate-500">{preview.inputMode === "SERVER_FETCH" ? "hämtad av servern från referensens adress" : "manuellt uppladdad fil"}</span>
          </div>

          {preview.blockCode === "WRONG_BRF" && <div className="mb-1 rounded border border-rose-300 bg-rose-50 p-2 font-semibold text-rose-800">IMPORT STOPPAD - Dokumentet verkar tillhöra en annan bostadsrättsförening.</div>}
          {preview.blockCode === "WRONG_FISCAL_YEAR" && (
            <div className="mb-1 rounded border border-rose-300 bg-rose-50 p-2 font-semibold text-rose-800">
              IMPORT STOPPAD - Dokumentet identifierades som årsredovisning {preview.detected.fiscalYear}, medan dokumentfyndet avser {preview.expected.fiscalYear}.
            </div>
          )}

          <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <table className="w-full self-start">
              <thead>
                <tr className="text-left text-slate-500">
                  <th className="py-0.5 pr-2 font-normal"></th>
                  <th className="py-0.5 pr-2 font-normal">Förväntat (dokumentfyndet)</th>
                  <th className="py-0.5 pr-2 font-normal">Identifierat (ur PDF-innehållet)</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="py-0.5 pr-2 text-slate-500">Vald fil</td>
                  <td className="py-0.5 pr-2" colSpan={2}>
                    {preview.file.originalFileName} · {fmtKb(preview.file.fileSizeBytes)} · {preview.detected.pageCount} sidor · sha256 {preview.file.fileHash.slice(0, 12)}…
                  </td>
                </tr>
                <tr>
                  <td className="py-0.5 pr-2 text-slate-500">BRF</td>
                  <td className="py-0.5 pr-2">{preview.brf.name}</td>
                  <td className={`py-0.5 pr-2 ${preview.detected.brfMatch ? "text-emerald-700" : "text-rose-700"}`}>{preview.status === "CONFLICT" ? "ANNAN förening" : preview.detected.brfMatch ? "bekräftad" : "ej bekräftad"}</td>
                </tr>
                <tr>
                  <td className="py-0.5 pr-2 text-slate-500">Org.nr</td>
                  <td className="py-0.5 pr-2">{preview.expected.organisationNumber ?? "–"}</td>
                  <td className={`py-0.5 pr-2 ${preview.detected.conflictingOrganisationNumbers.length ? "text-rose-700" : ""}`}>
                    {preview.detected.organisationNumber ?? (preview.detected.conflictingOrganisationNumbers.length ? preview.detected.conflictingOrganisationNumbers.join(", ") : "ej hittat")}
                  </td>
                </tr>
                <tr>
                  <td className="py-0.5 pr-2 text-slate-500">Dokumenttyp</td>
                  <td className="py-0.5 pr-2">{preview.expected.documentType ?? "ANNUAL_REPORT"}</td>
                  <td className={`py-0.5 pr-2 ${preview.verdicts.documentType === "CONFIRMED" ? "text-emerald-700" : "text-rose-700"}`}>
                    {preview.detected.documentType ?? "ej bekräftad"} ({preview.verdicts.documentType})
                  </td>
                </tr>
                <tr>
                  <td className="py-0.5 pr-2 text-slate-500">Räkenskapsår</td>
                  <td className="py-0.5 pr-2">{preview.expected.fiscalYear ?? "okänt"}</td>
                  <td className={`py-0.5 pr-2 ${preview.verdicts.year === "MISMATCH" ? "text-rose-700" : preview.verdicts.year === "MATCH" ? "text-emerald-700" : "text-amber-700"}`}>
                    {preview.detected.fiscalYear ?? "okänt"}
                    {preview.detected.fiscalYearVia ? ` (${preview.detected.fiscalYearVia})` : ""}
                  </td>
                </tr>
                <tr>
                  <td className="py-0.5 pr-2 text-slate-500">Identitet</td>
                  <td className="py-0.5 pr-2 text-slate-500">–</td>
                  <td className="py-0.5 pr-2">{preview.detected.identityConfidence}</td>
                </tr>
                <tr>
                  <td className="py-0.5 pr-2 text-slate-500">Källa</td>
                  <td className="py-0.5 pr-2" colSpan={2}>
                    {SOURCE_KIND_LABELS[preview.context.sourceKind]}
                    {preview.context.providerLabel ? ` · ${preview.context.providerLabel}` : ""} · kandidat <span className="font-mono">{preview.candidateId}</span>
                  </td>
                </tr>
                <tr>
                  <td className="py-0.5 pr-2 text-slate-500">Dubblett</td>
                  <td className="py-0.5 pr-2" colSpan={2}>
                    {preview.duplicate.sameBrf ? "JA - identisk fil finns redan för föreningen" : preview.existingDocumentForYear ? "annan årsredovisning för året finns redan" : "NEJ"}
                  </td>
                </tr>
              </tbody>
            </table>
            {/* §13: visuell kontroll före commit - ur preview-bufferten/lokala filen, ingen ny hämtning. */}
            {viewerUrl && (
              <div className="min-w-0" data-testid="pdf-viewer">
                <div className="mb-1 flex items-center justify-between text-slate-500">
                  <span>Dokumentet (förhandsvisning)</span>
                  <a href={viewerUrl} target="_blank" rel="noopener noreferrer" className="underline">
                    Öppna större ↗
                  </a>
                </div>
                <iframe src={viewerUrl} title="PDF-förhandsvisning" className="h-80 w-full rounded border border-slate-200 bg-slate-50" />
              </div>
            )}
          </div>

          {preview.blockers.length > 0 && (
            <ul className="mt-1 list-disc pl-4 text-rose-700">
              {preview.blockers.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
          )}
          {preview.warnings.length > 0 && (
            <ul className="mt-1 list-disc pl-4 text-amber-700">
              {preview.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {preview.verdict === "READY" && preview.previewId ? (
              <button className="rounded bg-emerald-600 px-2 py-1 text-white disabled:opacity-50" disabled={phase === "committing"} onClick={() => void onCommit()}>
                {phase === "committing" ? "Importerar…" : `Godkänn import · ${preview.brf.name} · Årsredovisning ${preview.willImportAs?.fiscalYear}`}
              </button>
            ) : (
              <span className="rounded bg-rose-100 px-2 py-1 text-rose-800">Import blockerad</span>
            )}
            <button className="rounded border px-2 py-1" onClick={() => void onCancel()}>
              Avbryt
            </button>
            {preview.expiresAt && <span className="text-slate-500">giltig till {new Date(preview.expiresAt).toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" })}</span>}
            <span className="text-slate-400">audit {preview.attemptId.slice(0, 10)}…</span>
          </div>
        </div>
      )}

      {showHistory && <ImportHistory candidateId={obs.candidateId} refreshKey={`${phase}:${message ?? ""}`} />}

      {message && <div className={`text-xs ${messageTone === "ok" ? "text-emerald-700" : messageTone === "warn" ? "text-amber-700" : "text-rose-700"}`}>{message}</div>}
    </div>
  );
}

/** §25: read-only importhistorik ur DocumentImportAttempt - aldrig tekniska detaljer utöver det som hjälper granskaren. */
export function ImportHistory({ candidateId, refreshKey }: { candidateId: string; refreshKey: string }) {
  const [rows, setRows] = useState<InboxImportAttempt[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    listInboxAttempts(candidateId)
      .then((r) => {
        if (!cancelled) {
          setRows(r);
          setErr(null);
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) setErr(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [candidateId, refreshKey]);
  return (
    <div className="mt-1 rounded border border-slate-200 bg-slate-50 p-2 text-xs" data-testid="import-history">
      <div className="mb-1 font-semibold text-slate-700">Importhistorik</div>
      {err && <div className="text-rose-700">{err}</div>}
      {rows && rows.length === 0 && <div className="text-slate-500">Inga preview- eller importförsök ännu.</div>}
      {rows && rows.length > 0 && (
        <table className="w-full">
          <thead>
            <tr className="text-left text-slate-500">
              <th className="py-0.5 pr-2 font-normal">Tid</th>
              <th className="py-0.5 pr-2 font-normal">Väg</th>
              <th className="py-0.5 pr-2 font-normal">Utfall</th>
              <th className="py-0.5 pr-2 font-normal">Fil</th>
              <th className="py-0.5 pr-2 font-normal">År</th>
              <th className="py-0.5 pr-2 font-normal">Orsak / dokument</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((a) => (
              <tr key={a.id} className="border-t border-slate-200 align-top">
                <td className="py-0.5 pr-2 whitespace-nowrap">{fmtTime(a.startedAt)}</td>
                <td className="py-0.5 pr-2">{INGRESS_LABELS[a.inputMode] ?? a.inputMode}</td>
                <td className="py-0.5 pr-2">{ATTEMPT_STATUS_LABELS[a.status] ?? a.status}</td>
                <td className="py-0.5 pr-2 break-all">
                  {a.originalFileName ?? "–"}
                  {a.fileSizeBytes ? ` (${fmtKb(a.fileSizeBytes)})` : ""}
                </td>
                <td className="py-0.5 pr-2">{a.identifiedFiscalYear ?? "–"}</td>
                <td className="py-0.5 pr-2">
                  {a.status === "COMMITTED" || a.status === "ALREADY_EXISTS" ? (
                    a.documentId ? (
                      <Link href={`/documents/${a.documentId}`} className="underline">
                        dokument {a.documentId.slice(0, 8)}…
                      </Link>
                    ) : (
                      "–"
                    )
                  ) : (
                    (a.blockers[0] ?? a.errorMessage ?? "").slice(0, 140) || "–"
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
