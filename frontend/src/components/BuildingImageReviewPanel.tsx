"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ApiError,
  BUILDING_IMAGE_CLASSIFICATION_LABELS,
  BuildingImageCandidate,
  BuildingImageReviewQueue,
  approveBuildingImageCandidate,
  deferBuildingImageCandidate,
  fetchBuildingImageReviewQueue,
  getBuildingImageCandidateFileUrl,
  rejectBuildingImageCandidate,
  runBuildingImageDiscovery,
} from "@/lib/api";

/**
 * BRF-140 — granskningsyta för byggnadsbildskandidater, placerad på
 * Dokument-fliken (BRF-116-principen: beslutet fattas på EN förenings sida).
 * Ingen kandidat blir canonical utan ett explicit operatörsbeslut här.
 *
 * STEG 20: dokumentradens indikator hålls diskret ("Sök byggnadsbilder" /
 * "Bildkandidater: N") - själva granskningen (miniatyrer, godkänn/avvisa/
 * skjut upp) ligger i ett separat, tydligt avgränsat block under listan.
 */
interface Props {
  brfId: string;
  annualReportDocuments: { id: string; title: string; fiscalYear: number | null }[];
  /** Anropas efter varje beslut (godkänn/avvisa/skjut upp) - föräldern kan då hämta om det canonical bildkortet. */
  onDecision?: () => void;
}

function ClassificationBadge({ candidate }: { candidate: BuildingImageCandidate }) {
  const styles: Record<string, string> = {
    LIKELY_BUILDING: "bg-emerald-100 text-emerald-700",
    POSSIBLE_BUILDING: "bg-amber-100 text-amber-700",
    NOT_BUILDING: "bg-slate-200 text-slate-600",
    UNUSABLE: "bg-slate-200 text-slate-500",
    UNKNOWN: "bg-slate-200 text-slate-500",
  };
  return (
    <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${styles[candidate.classification] ?? "bg-slate-100 text-slate-600"}`}>
      {BUILDING_IMAGE_CLASSIFICATION_LABELS[candidate.classification]}
    </span>
  );
}

function CandidateCard({ candidate, onDecided }: { candidate: BuildingImageCandidate; onDecided: () => void }) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmReplace, setConfirmReplace] = useState<string | null>(null);
  const [note, setNote] = useState("");

  const runApprove = useCallback(
    async (replaceExisting: boolean) => {
      setSubmitting(true);
      setError(null);
      try {
        await approveBuildingImageCandidate(candidate.id, { replaceExisting, reviewNote: note || undefined });
        setConfirmReplace(null);
        onDecided();
      } catch (err) {
        const body = err instanceof ApiError ? (err.body as { code?: unknown; existingCandidateId?: unknown } | null) : null;
        if (body && body.code === "ALREADY_APPROVED" && typeof body.existingCandidateId === "string") {
          setConfirmReplace(body.existingCandidateId);
        } else {
          setError(err instanceof ApiError ? err.message : "Kunde inte godkänna bilden.");
        }
      } finally {
        setSubmitting(false);
      }
    },
    [candidate.id, note, onDecided],
  );

  const runReject = useCallback(async () => {
    setSubmitting(true);
    setError(null);
    try {
      await rejectBuildingImageCandidate(candidate.id, { reviewNote: note || undefined });
      onDecided();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Kunde inte avvisa bilden.");
    } finally {
      setSubmitting(false);
    }
  }, [candidate.id, note, onDecided]);

  const runDefer = useCallback(async () => {
    setSubmitting(true);
    setError(null);
    try {
      await deferBuildingImageCandidate(candidate.id, { reviewNote: note || undefined });
      onDecided();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Kunde inte skjuta upp beslutet.");
    } finally {
      setSubmitting(false);
    }
  }, [candidate.id, note, onDecided]);

  return (
    <li className="flex gap-3 rounded-lg border border-slate-200 p-3">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={getBuildingImageCandidateFileUrl(candidate.id)}
        alt={`Bildkandidat, sida ${candidate.pageNumber}`}
        className="h-24 w-32 shrink-0 rounded object-cover"
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <ClassificationBadge candidate={candidate} />
          <span className="text-xs text-slate-500">
            {candidate.document?.fiscalYear ? `Årsredovisning ${candidate.document.fiscalYear}` : candidate.document?.title} · sida {candidate.pageNumber}
          </span>
          <span className="text-[11px] text-slate-400">
            {candidate.width}×{candidate.height}px
          </span>
        </div>
        {candidate.reasonCodes.length > 0 && (
          <p className="mt-0.5 text-[11px] text-slate-400">{candidate.reasonCodes.join(" · ")}</p>
        )}
        {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
        {confirmReplace ? (
          <div className="mt-2 rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-800">
            <p>Föreningen har redan en godkänd byggnadsbild. Ersätta den med denna?</p>
            <div className="mt-1.5 flex gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => void runApprove(true)}
                className="rounded-md bg-amber-600 px-2 py-1 font-medium text-white hover:bg-amber-700 disabled:opacity-50"
              >
                Ja, ersätt
              </button>
              <button type="button" onClick={() => setConfirmReplace(null)} className="rounded-md px-2 py-1 text-amber-700 hover:bg-amber-100">
                Avbryt
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Kommentar (valfritt)"
              className="min-w-0 flex-1 rounded-md border border-slate-300 px-2 py-1 text-xs"
            />
            <button
              type="button"
              disabled={submitting}
              onClick={() => void runApprove(false)}
              className="rounded-md bg-blue-600 px-2 py-1 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              Godkänn som byggnadsbild
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void runReject()}
              className="rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Avvisa
            </button>
            {candidate.status === "PENDING" && (
              <button
                type="button"
                disabled={submitting}
                onClick={() => void runDefer()}
                className="rounded-md px-2 py-1 text-xs font-medium text-slate-500 hover:bg-slate-50 disabled:opacity-50"
              >
                Skjut upp
              </button>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

export function BuildingImageReviewPanel({ brfId, annualReportDocuments, onDecision }: Props) {
  const [queue, setQueue] = useState<BuildingImageReviewQueue | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [runningDocId, setRunningDocId] = useState<string | null>(null);

  const load = useCallback(() => {
    fetchBuildingImageReviewQueue(brfId)
      .then(setQueue)
      .catch((err) => setError(err instanceof ApiError ? err.message : "Kunde inte hämta bildkandidater."));
  }, [brfId]);

  useEffect(() => {
    load();
  }, [load]);

  const handleDecided = useCallback(() => {
    load();
    onDecision?.();
  }, [load, onDecision]);

  const handleRun = useCallback(
    async (documentId: string) => {
      setRunningDocId(documentId);
      setError(null);
      try {
        await runBuildingImageDiscovery(documentId);
        load();
      } catch (err) {
        setError(err instanceof ApiError ? err.message : "Kunde inte söka efter byggnadsbilder i dokumentet.");
      } finally {
        setRunningDocId(null);
      }
    },
    [load],
  );

  if (annualReportDocuments.length === 0) return null;

  const candidateCountByDocument = new Map<string, number>();
  for (const c of queue?.all ?? []) {
    candidateCountByDocument.set(c.documentId, (candidateCountByDocument.get(c.documentId) ?? 0) + 1);
  }

  return (
    <section className="mt-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm" data-testid="building-image-review-panel">
      <h3 className="text-sm font-semibold text-slate-700">Byggnadsbilder i importerade dokument</h3>
      <p className="mt-0.5 text-xs text-slate-500">
        Bilder som hittas i en årsredovisning blir aldrig automatiskt föreningens byggnadsbild - en operatör måste explicit godkänna dem här.
      </p>

      <ul className="mt-3 space-y-1">
        {annualReportDocuments.map((doc) => {
          const count = candidateCountByDocument.get(doc.id) ?? 0;
          return (
            <li key={doc.id} className="flex items-center justify-between gap-2 text-xs text-slate-600">
              <span>{doc.fiscalYear ? `Årsredovisning ${doc.fiscalYear}` : doc.title}</span>
              {count > 0 ? (
                <span className="text-slate-400">Bildkandidater: {count}</span>
              ) : (
                <button
                  type="button"
                  disabled={runningDocId === doc.id}
                  onClick={() => void handleRun(doc.id)}
                  className="rounded-md border border-slate-300 px-2 py-0.5 font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {runningDocId === doc.id ? "Söker…" : "Sök byggnadsbilder"}
                </button>
              )}
            </li>
          );
        })}
      </ul>

      {error && <p className="mt-2 text-xs text-red-600">{error}</p>}

      {queue?.approved && (
        <div className="mt-3 flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
          <span className="font-medium">Godkänd byggnadsbild:</span>
          <span>
            {queue.approved.document?.fiscalYear ? `Årsredovisning ${queue.approved.document.fiscalYear}` : queue.approved.document?.title} · sida {queue.approved.pageNumber}
          </span>
        </div>
      )}

      {(queue?.pending.length ?? 0) > 0 && (
        <div className="mt-3">
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-400">Väntar på granskning ({queue?.pending.length})</p>
          <ul className="space-y-2">
            {queue?.pending.map((c) => <CandidateCard key={c.id} candidate={c} onDecided={handleDecided} />)}
          </ul>
        </div>
      )}

      {(queue?.deferred.length ?? 0) > 0 && (
        <div className="mt-3">
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-400">Uppskjutna ({queue?.deferred.length})</p>
          <ul className="space-y-2">
            {queue?.deferred.map((c) => <CandidateCard key={c.id} candidate={c} onDecided={handleDecided} />)}
          </ul>
        </div>
      )}
    </section>
  );
}
