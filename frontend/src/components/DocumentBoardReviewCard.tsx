"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ApiError,
  applyBoardReview,
  BOARD_CHANGE_LABELS,
  BOARD_ROLE_LABELS,
  EXCLUSION_REASON_LABELS,
  fetchBoardReviewForBrf,
  fetchBoardReviewForDocument,
  getDocumentFileUrl,
  reextractDocument,
  runBoardObservationExtraction,
  type BoardObservationRow,
  type BoardReviewResponse,
  type BoardRole,
} from "@/lib/api";

/**
 * BRF-114 - "Aktuellast verifierade styrelse" ur en årsredovisning.
 *
 * Används på BRF-sidan (policyvald årsredovisning: primaryYear först,
 * primaryYear-1 som fallback) och på dokumentsidan (exakt det dokumentet).
 *
 * Extraktion skriver observationer, aldrig BoardMember. Ingenting
 * appliceras vid navigation, extraktion eller preview - endast via knappen
 * "Godkänn styrelse från Årsredovisning ÅR", som anropar en server-låst
 * apply (dokument/BRF/år ägs av servern; klienten väljer bara rader).
 */

const SELECTABLE_ROLES: BoardRole[] = ["ORDFORANDE", "VICE_ORDFORANDE", "KASSOR", "SEKRETERARE", "LEDAMOT", "SUPPLEANT", "OVRIG"];

const CONFIDENCE_STYLES: Record<string, string> = {
  VERY_HIGH: "bg-emerald-100 text-emerald-800",
  HIGH: "bg-emerald-50 text-emerald-700",
  MEDIUM: "bg-amber-50 text-amber-700",
  LOW: "bg-slate-100 text-slate-600",
  CONFLICT: "bg-rose-100 text-rose-800",
};

const CHANGE_STYLES: Record<string, string> = {
  NEW_PERSON: "bg-indigo-50 text-indigo-700",
  SAME_PERSON_SAME_ROLE: "bg-slate-100 text-slate-600",
  SAME_PERSON_CHANGED_ROLE: "bg-amber-50 text-amber-700",
  ROLE_CONFLICT: "bg-rose-100 text-rose-800",
  NAME_CONFLICT: "bg-rose-100 text-rose-800",
  PENDING: "bg-slate-50 text-slate-400",
};

function fmtDateTime(iso: string | null): string {
  if (!iso) return "–";
  return new Date(iso).toLocaleString("sv-SE", { dateStyle: "medium", timeStyle: "short" });
}

interface RowDraft {
  selected: boolean;
  role: BoardRole;
  approvedName: string;
  reviewRequired: boolean;
  /** BRF-139A - tom sträng = inget datum (kontrollerat inputfält). Skiljs från källans `null` vid apply. */
  startDate: string;
  endDate: string;
  note: string;
}

export function DocumentBoardReviewCard({ brfId, documentId, compact, onChanged, onReview }: { brfId?: string; documentId?: string; compact?: boolean; onChanged?: () => void; /** BRF-116B: den laddade granskningen delas med sidans översiktskort - inget dubbelt anrop. */ onReview?: (review: BoardReviewResponse) => void }) {
  const [review, setReview] = useState<BoardReviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"extract" | "text" | "apply" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, RowDraft>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [comment, setComment] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const refresh = useCallback(() => {
    setLoading(true);
    setRefreshKey((k) => k + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const p = documentId ? fetchBoardReviewForDocument(documentId) : brfId ? fetchBoardReviewForBrf(brfId) : Promise.reject(new Error("brfId eller documentId krävs"));
    p.then((r) => {
      if (cancelled) return;
      setReview(r);
      onReview?.(r);
      setError(null);
      setLoading(false);
      setDrafts((prev) => {
        const next: Record<string, RowDraft> = {};
        for (const o of r.observations) {
          next[o.findingId] = prev[o.findingId] ?? {
            selected: o.classification === "BOARD" && !o.appliedBoardMemberId && o.confidence !== "CONFLICT",
            role: o.correctedFields?.role ?? o.role,
            approvedName: o.correctedFields?.approvedName ?? o.name,
            reviewRequired: o.classification === "REVIEW_REQUIRED",
            startDate: (o.correctedFields?.startDate !== undefined ? o.correctedFields.startDate : o.startDate) ?? "",
            endDate: (o.correctedFields?.endDate !== undefined ? o.correctedFields.endDate : o.endDate) ?? "",
            note: (o.correctedFields?.note !== undefined ? o.correctedFields.note : o.periodNote) ?? "",
          };
        }
        return next;
      });
    }).catch((e: unknown) => {
      if (cancelled) return;
      setError(e instanceof Error ? e.message : String(e));
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [brfId, documentId, refreshKey, onReview]);

  const targetBrfId = review?.brfId ?? brfId ?? null;

  const onExtract = async () => {
    if (!review?.document) return;
    setBusy("extract");
    setMessage(null);
    try {
      const r = await runBoardObservationExtraction(review.document.id);
      setMessage(
        r.textAvailable
          ? `Extraktion klar: ${r.membersFound} styrelseobservation(er), ${r.excludedFound} exkluderad(e), sidor ${r.pagesConsidered.join(", ") || "–"}, ${r.findingsCreated} nya (${r.findingsSkippedDuplicate} fanns redan). Ingen styrelse har skrivits - granska nedan.`
          : "Dokumentet saknar extraherad text - kör textextraktion först.",
      );
      refresh();
      if (r.findingsCreated > 0) onChanged?.();
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const onTextExtract = async () => {
    if (!review?.document) return;
    setBusy("text");
    setMessage(null);
    try {
      await reextractDocument(review.document.id);
      setMessage("Textextraktionen kördes. Kör nu styrelseextraktionen.");
      refresh();
      onChanged?.();
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const selectedIds = useMemo(() => Object.entries(drafts).filter(([, d]) => d.selected && !d.reviewRequired).map(([id]) => id), [drafts]);

  const selectedSummary = useMemo(() => {
    if (!review) return null;
    const sel = review.observations.filter((o) => selectedIds.includes(o.findingId));
    return {
      newPersons: sel.filter((o) => o.comparison.status === "NEW_PERSON").length,
      unchanged: sel.filter((o) => o.comparison.status === "SAME_PERSON_SAME_ROLE").length,
      changedRole: sel.filter((o) => o.comparison.status === "SAME_PERSON_CHANGED_ROLE").length,
      conflicts: sel.filter((o) => o.comparison.status === "ROLE_CONFLICT" || o.comparison.status === "NAME_CONFLICT").length,
    };
  }, [review, selectedIds]);

  const onApply = async () => {
    if (!review?.document || !targetBrfId || selectedIds.length === 0) return;
    setBusy("apply");
    setMessage(null);
    try {
      const overrides = selectedIds
        .map((id) => {
          const o = review.observations.find((x) => x.findingId === id)!;
          const d = drafts[id];
          const ov: { findingId: string; role?: BoardRole; approvedName?: string; startDate?: string | null; endDate?: string | null; note?: string | null } = { findingId: id };
          if (d.role !== o.role) ov.role = d.role;
          if (d.approvedName.trim() !== o.name) ov.approvedName = d.approvedName.trim();
          // BRF-139A - skicka ENDAST med om draften faktiskt skiljer sig från
          // extraktionens värde. En tom draft-sträng betyder "rensa" (null)
          // om källan HADE ett värde - annars är det "aldrig haft något",
          // vilket inte är en ändring och därför inte ska skickas alls.
          if ((d.startDate || null) !== o.startDate) ov.startDate = d.startDate.trim() || null;
          if ((d.endDate || null) !== o.endDate) ov.endDate = d.endDate.trim() || null;
          if ((d.note || null) !== o.periodNote) ov.note = d.note.trim() || null;
          return ov;
        })
        .filter((ov) => ov.role || ov.approvedName || "startDate" in ov || "endDate" in ov || "note" in ov);
      if (!review.reviewVersion) {
        setMessage("Granskningen saknar version - ladda om sidan.");
        return;
      }
      const r = await applyBoardReview(targetBrfId, {
        documentId: review.document.id,
        reviewVersion: review.reviewVersion,
        findingIds: selectedIds,
        overrides: overrides.length ? overrides : undefined,
        comment: comment.trim() || undefined,
      });
      setMessage(
        r.status === "APPLIED"
          ? `Styrelse godkänd från årsredovisning ${r.fiscalYear ?? ""}: ${r.created} nya, ${r.updated} uppdaterade, ${r.unchanged} redan godkända.`
          : r.status === "ALREADY_APPLIED"
            ? "Redan godkänd - ingenting ändrades."
            : "Ingenting ändrades.",
      );
      refresh();
      if (r.status === "APPLIED") onChanged?.();
    } catch (e) {
      // §12/§16: stale granskning -> stoppa, hämta om och be användaren kontrollera igen.
      const stale = e instanceof ApiError && /inaktuell|BOARD_REVIEW_STALE/i.test(e.message);
      setMessage(
        stale
          ? "Granskningen är inaktuell - dokumentet eller observationerna har ändrats sedan du öppnade den. Granskningen har laddats om; kontrollera raderna och godkänn igen."
          : e instanceof ApiError
            ? e.message
            : e instanceof Error
              ? e.message
              : String(e),
      );
      if (stale) refresh();
    } finally {
      setBusy(null);
    }
  };

  const yearLabel = review?.document?.fiscalYear ?? review?.selection.selectedYear ?? null;

  return (
    <div className={`rounded-xl border border-slate-200 bg-white shadow-sm ${compact ? "p-4" : "p-6"}`} data-testid="board-review-card">
      <div className="mb-1 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Aktuellast verifierade styrelse</h2>
        {review?.policy && <span className="text-xs text-slate-400">Årspolicy: {review.policy.primaryYear} först, {review.policy.fallbackYear} som reserv</span>}
      </div>
      {review?.document && (
        <p className="text-sm text-slate-700">
          Källa: <span className="font-medium">Årsredovisning {yearLabel ?? "(år okänt)"}</span>
          {review.selection.isFallback && <span className="ml-1 rounded bg-amber-50 px-1.5 py-0.5 text-xs text-amber-700">reservår - ingen användbar {review.policy.primaryYear}-rapport</span>}
          {review.isPolicySelected === false && <span className="ml-1 rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600">inte den policyvalda källan</span>}
          {" · "}
          <Link href={`/documents/${review.document.id}`} className="text-blue-600 hover:underline">
            {review.document.title}
          </Link>
          {" · "}
          <a href={getDocumentFileUrl(review.document.id)} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">
            Öppna årsredovisning ↗
          </a>
        </p>
      )}
      <p className="mt-1 text-xs text-slate-500">Uppgifterna avser vad som framgår av den senaste godkända årsredovisningen och behöver inte motsvara styrelsens sammansättning idag.</p>

      {loading && <p className="mt-3 text-sm text-slate-500">Laddar…</p>}
      {error && <p className="mt-3 text-sm text-rose-700">{error}</p>}

      {review && !loading && (
        <div className="mt-3 space-y-3 text-sm">
          {review.state === "NO_DOCUMENT" && (
            <p className="text-slate-600" data-testid="board-state">
              <span className="font-medium">Verifierad styrelse saknas.</span> Ingen årsredovisning för {review.policy.primaryYear} eller {review.policy.fallbackYear} finns importerad
              {review.historicalDocuments.length > 0 ? ` (${review.historicalDocuments.length} äldre årsredovisning(ar) finns som historisk evidens, används aldrig som aktuellast).` : "."}
            </p>
          )}
          {review.state === "CONFLICT" && (
            <p className="rounded border border-rose-200 bg-rose-50 p-2 text-rose-800" data-testid="board-state">
              Flera årsredovisningar för samma år ger olika styrelser ({review.selection.conflictingDocumentIds.length} dokument). Inget väljs automatiskt - kontrollera dokumenten.
            </p>
          )}
          {review.state === "OCR_REQUIRED" && review.document && (
            <div className="flex flex-wrap items-center gap-2" data-testid="board-state">
              <span className="text-amber-800">Textunderlag saknas - OCR krävs för årsredovisning {yearLabel} (skannad eller utan textlager).</span>
              <Link href={`/documents/${review.document.id}`} className="rounded border border-amber-300 px-2 py-1 text-xs text-amber-800 hover:bg-amber-50">
                Öppna dokumentet och kör OCR
              </Link>
            </div>
          )}
          {review.state === "NEEDS_TEXT_EXTRACTION" && review.document && (
            <div className="flex flex-wrap items-center gap-2" data-testid="board-state">
              <span className="text-slate-600">Årsredovisning {yearLabel} finns men saknar extraherad text.</span>
              <button className="rounded border border-slate-300 px-2 py-1 text-xs disabled:opacity-50" disabled={busy !== null} onClick={() => void onTextExtract()}>
                {busy === "text" ? "Kör…" : "Kör textextraktion"}
              </button>
            </div>
          )}
          {review.state === "NEEDS_EXTRACTION" && review.document && (
            <div className="flex flex-wrap items-center gap-2" data-testid="board-state">
              <span className="text-slate-600">Årsredovisning {yearLabel} är textextraherad men styrelsen är inte extraherad ännu.</span>
              <button className="rounded bg-indigo-600 px-2 py-1 text-xs text-white disabled:opacity-50" disabled={busy !== null} onClick={() => void onExtract()}>
                {busy === "extract" ? "Extraherar…" : "Extrahera styrelse"}
              </button>
            </div>
          )}

          {(review.state === "PENDING_REVIEW" || review.state === "APPLIED") && (
            <>
              {review.applied.length > 0 && (
                <div className="rounded border border-emerald-200 bg-emerald-50/50 p-3" data-testid="board-applied">
                  <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold uppercase tracking-wide text-emerald-800">Godkänd styrelse · Källa: Årsredovisning {yearLabel}</span>
                    <span className="text-xs text-slate-500">Senast verifierad {fmtDateTime(review.appliedAt)}</span>
                  </div>
                  {(["ORDFORANDE", "VICE_ORDFORANDE", "KASSOR", "SEKRETERARE", "LEDAMOT", "SUPPLEANT", "OVRIG"] as BoardRole[]).map((role) => {
                    const rows = review.applied.filter((a) => a.role === role);
                    if (rows.length === 0) return null;
                    return (
                      <div key={role} className="text-sm">
                        <span className="text-slate-500">{BOARD_ROLE_LABELS[role]}:</span>{" "}
                        {rows.map((a, i) => (
                          <span key={a.boardMemberId} title={a.evidenceText ? `Sida ${a.pageNumber ?? "?"}: ${a.evidenceText}` : undefined}>
                            {i > 0 ? ", " : ""}
                            {a.name}
                            {/* BRF-139A - källsemantiken går före snygg formulering (STEG 11): visar
                                alltid "Från: X, Till: Y/—", ALDRIG en gissad "pågående"-slutsats. */}
                            {(a.startDate || a.endDate) && (
                              <span className="text-xs text-slate-500">
                                {" "}(Från: {a.startDate ?? "–"}, Till: {a.endDate ?? "–"})
                              </span>
                            )}
                            {a.note && <span className="text-xs text-slate-400"> · {a.note}</span>}
                            {a.pageNumber ? <span className="text-xs text-slate-400"> (s. {a.pageNumber})</span> : null}
                          </span>
                        ))}
                      </div>
                    );
                  })}
                </div>
              )}

              {review.state === "PENDING_REVIEW" && (
                <p className="text-slate-700" data-testid="board-state">
                  <span className="font-medium">Styrelseuppgifter hittade — väntar på granskning.</span>{" "}
                  {review.summary.board} person(er) i uttrycklig styrelseroll{review.summary.reviewRequired ? `, ${review.summary.reviewRequired} kräver granskning` : ""}.
                  {review.boardContext && <span className="block text-xs text-slate-500">Dokumentets kontext: ”{review.boardContext}”</span>}
                </p>
              )}
              {review.state === "APPLIED" && (
                <p className="text-xs text-slate-500" data-testid="board-state">
                  Samtliga styrelseobservationer i denna årsredovisning är godkända.
                </p>
              )}

              <div className="overflow-x-auto">
                <table className="w-full text-xs" data-testid="board-review-table">
                  <thead className="text-left text-slate-500">
                    <tr>
                      <th className="py-1 pr-2"></th>
                      <th className="py-1 pr-2">Namn</th>
                      <th className="py-1 pr-2">Roll</th>
                      <th className="py-1 pr-2">Från</th>
                      <th className="py-1 pr-2">Till</th>
                      <th className="py-1 pr-2">Notering</th>
                      <th className="py-1 pr-2">Original rolltext</th>
                      <th className="py-1 pr-2">Status</th>
                      <th className="py-1 pr-2">Confidence</th>
                      <th className="py-1 pr-2">Sida</th>
                      <th className="py-1 pr-2">Källa</th>
                    </tr>
                  </thead>
                  <tbody>
                    {review.observations.map((o) => {
                      const d = drafts[o.findingId];
                      const applied = !!o.appliedBoardMemberId;
                      const isOpen = !!expanded[o.findingId];
                      return (
                        <ObservationRows
                          key={o.findingId}
                          o={o}
                          draft={d}
                          applied={applied}
                          open={isOpen}
                          docId={review.document?.id ?? null}
                          onToggle={() => setExpanded((e) => ({ ...e, [o.findingId]: !e[o.findingId] }))}
                          onDraft={(patch) => setDrafts((all) => ({ ...all, [o.findingId]: { ...all[o.findingId], ...patch } }))}
                        />
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {review.previousYear && (
                <div className="mt-3 rounded border border-slate-200 bg-slate-50 p-3 text-xs" data-testid="board-previous-year">
                  <div className="font-medium text-slate-700">
                    Jämfört med godkänd styrelse enligt årsredovisning {review.previousYear.fiscalYear ?? "?"}: {review.previousYear.summary.newPersons} nya · {review.previousYear.summary.unchanged} oförändrade · {review.previousYear.summary.changedRole} roll ändrad · {review.previousYear.summary.noLongerObserved} ej observerade i nyare rapport
                  </div>
                  {review.previousYear.rows.some((r) => r.status !== "SAME_PERSON_SAME_ROLE") && (
                    <ul className="mt-1 space-y-0.5 text-slate-600">
                      {review.previousYear.rows
                        .filter((r) => r.status !== "SAME_PERSON_SAME_ROLE")
                        .map((r) => (
                          <li key={`${r.name}-${r.role}-${r.status}`}>
                            <span className="font-medium">{r.name}</span> ({BOARD_ROLE_LABELS[r.role]}) - {BOARD_CHANGE_LABELS[r.status]}
                            {r.detail ? <span className="text-slate-500"> · {r.detail}</span> : null}
                          </li>
                        ))}
                    </ul>
                  )}
                  <p className="mt-1 text-slate-500">Historiken per årsredovisning bevaras alltid; &quot;ej observerad&quot; betyder bara att personen inte framgår av den nyare rapporten.</p>
                </div>
              )}
              {review.noLongerObserved.length > 0 && (
                <div className="rounded border border-slate-200 bg-slate-50 p-2 text-xs" data-testid="board-no-longer-observed">
                  <div className="font-medium text-slate-700">Ej längre observerad i denna källa ({review.noLongerObserved.length})</div>
                  <p className="text-slate-500">Personer i befintlig styrelse som inte återfinns i årsredovisningen. Det betyder inte att de lämnat styrelsen - ingen rad tas bort.</p>
                  <ul className="mt-1 list-disc pl-4 text-slate-600">
                    {review.noLongerObserved.map((n) => (
                      <li key={n.existingId}>
                        {n.name} · {BOARD_ROLE_LABELS[n.role]} <span className="text-slate-400">({n.source === "CURRENT" ? "aktuell rad" : "dokumentrad"})</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {review.excluded.length > 0 && (
                <div className="rounded border border-slate-200 bg-slate-50 p-2 text-xs" data-testid="board-excluded">
                  <div className="font-medium text-slate-700">Identifierade men ej klassade som styrelse ({review.excluded.length})</div>
                  <ul className="mt-1 divide-y divide-slate-100">
                    {review.excluded.map((e) => (
                      <li key={e.findingId} className="py-0.5">
                        <span className="text-slate-800">{e.name}</span> — {EXCLUSION_REASON_LABELS[e.reason] ?? e.reason} <span className="text-slate-400">· exkluderad · s. {e.pageNumber}</span>
                        <span className="block text-slate-500">”{e.evidenceText}”</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {review.state === "PENDING_REVIEW" && review.isPolicySelected !== false && (
                <div className="rounded border border-indigo-200 bg-indigo-50/40 p-3" data-testid="board-apply">
                  <div className="text-xs text-slate-600">
                    Valda observationer: {selectedIds.length} —{" "}
                    {selectedSummary && (
                      <>
                        {selectedSummary.newPersons} nya personer · {selectedSummary.unchanged} oförändrade · {selectedSummary.changedRole} ändrade roller · {selectedSummary.conflicts} konflikter
                      </>
                    )}
                    {review.summary.noLongerObserved > 0 && <> · {review.summary.noLongerObserved} ej längre observerade (raderas aldrig)</>}
                  </div>
                  <input className="mt-2 w-full rounded border border-slate-300 px-2 py-1 text-xs" placeholder="Kommentar (valfri)" value={comment} onChange={(e) => setComment(e.target.value)} />
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <button className="rounded bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50" disabled={busy !== null || selectedIds.length === 0} onClick={() => void onApply()}>
                      {busy === "apply" ? "Godkänner…" : `Godkänn styrelse från Årsredovisning ${yearLabel ?? ""}`}
                    </button>
                    <button className="rounded border border-slate-300 px-2 py-1 text-xs disabled:opacity-50" disabled={busy !== null} onClick={() => void onExtract()}>
                      {busy === "extract" ? "Extraherar…" : "Kör om extraktionen"}
                    </button>
                    <span className="text-xs text-slate-500">Ingenting skrivs förrän du godkänner. Servern accepterar bara detta dokument och dess observationer.</span>
                  </div>
                </div>
              )}
              {review.isPolicySelected === false && (
                <p className="text-xs text-slate-500">Detta dokument är inte den källa årspolicyn väljer för föreningen - godkännande görs från BRF-sidan för den policyvalda årsredovisningen.</p>
              )}
            </>
          )}

          {review.historicalDocuments.length > 0 && review.state !== "NO_DOCUMENT" && (
            <p className="text-xs text-slate-400">
              Historik: {review.historicalDocuments.length} äldre årsredovisning(ar) ({review.historicalDocuments.map((d) => d.fiscalYear ?? "?").join(", ")}) - används aldrig som aktuellast.
            </p>
          )}
          {message && <p className="text-xs text-slate-700" data-testid="board-message">{message}</p>}
        </div>
      )}
    </div>
  );
}

function ObservationRows({
  o,
  draft,
  applied,
  open,
  docId,
  onToggle,
  onDraft,
}: {
  o: BoardObservationRow;
  draft: RowDraft | undefined;
  applied: boolean;
  open: boolean;
  docId: string | null;
  onToggle: () => void;
  onDraft: (patch: Partial<RowDraft>) => void;
}) {
  const status = applied ? "GODKÄND" : o.classification === "REVIEW_REQUIRED" && !draft?.reviewRequired ? "GRANSKAD" : o.classification === "REVIEW_REQUIRED" ? "OSÄKER" : BOARD_CHANGE_LABELS[o.comparison.status];
  return (
    <>
      <tr className={`border-t border-slate-100 align-top ${applied ? "bg-emerald-50/30" : ""}`} data-testid="board-observation-row">
        <td className="py-1 pr-2">
          {!applied && draft && (
            <input
              type="checkbox"
              checked={draft.selected && !draft.reviewRequired}
              disabled={o.confidence === "CONFLICT"}
              onChange={(e) => onDraft({ selected: e.target.checked, reviewRequired: e.target.checked ? false : draft.reviewRequired })}
              title={o.confidence === "CONFLICT" ? "Konflikt - kan inte godkännas utan omextraktion/manuell hantering" : undefined}
            />
          )}
        </td>
        <td className="py-1 pr-2">
          {!applied && draft && draft.selected ? (
            <input className="w-44 rounded border border-slate-300 px-1 py-0.5" value={draft.approvedName} onChange={(e) => onDraft({ approvedName: e.target.value })} />
          ) : (
            <span className="font-medium text-slate-900">{o.correctedFields?.approvedName ?? o.name}</span>
          )}
          {draft && draft.approvedName.trim() !== o.name && <span className="block text-[11px] text-slate-400">källnamn: {o.name}</span>}
        </td>
        <td className="py-1 pr-2">
          {!applied && draft && draft.selected ? (
            <select className="rounded border border-slate-300 px-1 py-0.5" value={draft.role} onChange={(e) => onDraft({ role: e.target.value as BoardRole })}>
              {SELECTABLE_ROLES.map((r) => (
                <option key={r} value={r}>
                  {BOARD_ROLE_LABELS[r]}
                </option>
              ))}
            </select>
          ) : (
            BOARD_ROLE_LABELS[o.correctedFields?.role ?? o.role]
          )}
          <span className="block text-[11px] text-slate-400">{o.canonicalRole}</span>
        </td>
        <td className="py-1 pr-2">
          {!applied && draft && draft.selected ? (
            <input type="date" className="w-32 rounded border border-slate-300 px-1 py-0.5" value={draft.startDate} onChange={(e) => onDraft({ startDate: e.target.value })} />
          ) : (
            (o.correctedFields?.startDate !== undefined ? o.correctedFields.startDate : o.startDate) ?? "–"
          )}
        </td>
        <td className="py-1 pr-2">
          {!applied && draft && draft.selected ? (
            <input type="date" className="w-32 rounded border border-slate-300 px-1 py-0.5" value={draft.endDate} onChange={(e) => onDraft({ endDate: e.target.value })} />
          ) : (
            (o.correctedFields?.endDate !== undefined ? o.correctedFields.endDate : o.endDate) ?? "–"
          )}
        </td>
        <td className="py-1 pr-2">
          {!applied && draft && draft.selected ? (
            <input className="w-40 rounded border border-slate-300 px-1 py-0.5" value={draft.note} onChange={(e) => onDraft({ note: e.target.value })} />
          ) : (
            (o.correctedFields?.note !== undefined ? o.correctedFields.note : o.periodNote) ?? "–"
          )}
        </td>
        <td className="py-1 pr-2 text-slate-600">{o.sourceRoleText}</td>
        <td className="py-1 pr-2">
          <span className={`rounded px-1.5 py-0.5 ${applied ? "bg-emerald-100 text-emerald-800" : o.classification === "REVIEW_REQUIRED" ? "bg-amber-100 text-amber-800" : CHANGE_STYLES[o.comparison.status]}`}>{status}</span>
          {o.comparison.detail && <span className="block text-[11px] text-slate-400">{o.comparison.detail}</span>}
        </td>
        <td className="py-1 pr-2">
          <span className={`rounded px-1.5 py-0.5 ${CONFIDENCE_STYLES[o.confidence]}`}>{o.confidence}</span>
          {o.notes.length > 0 && <span className="block text-[11px] text-amber-700">{o.notes.join(" · ")}</span>}
        </td>
        <td className="py-1 pr-2">
          {docId ? (
            <a href={getDocumentFileUrl(docId, o.pageNumber)} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">
              s. {o.pageNumber}
            </a>
          ) : (
            `s. ${o.pageNumber}`
          )}
        </td>
        <td className="py-1 pr-2">
          <button className="text-blue-600 hover:underline" onClick={onToggle}>
            {open ? "Dölj evidens" : "Visa evidens"}
          </button>
          {!applied && draft && o.classification === "BOARD" && (
            <label className="ml-2 text-[11px] text-slate-500">
              <input type="checkbox" checked={draft.reviewRequired} onChange={(e) => onDraft({ reviewRequired: e.target.checked, selected: e.target.checked ? false : draft.selected })} /> kräver granskning
            </label>
          )}
        </td>
      </tr>
      {open && (
        <tr className="bg-slate-50/60">
          <td></td>
          <td colSpan={10} className="py-1 pr-2 text-[11px] text-slate-600">
            <div>
              Sida {o.pageNumber} · avsnitt ”{o.sectionHeading}” · mönster {o.matchKind} · {o.verificationStatus}
            </div>
            <div className="mt-0.5 italic">”{o.evidenceText}”</div>
          </td>
        </tr>
      )}
    </>
  );
}
