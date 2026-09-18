"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ApiError,
  PHYSICAL_IDENTITY_REVIEW_CLASSIFICATION_LABELS,
  PHYSICAL_IDENTITY_REVIEW_STATUS_LABELS,
  PHYSICAL_IDENTITY_REVIEW_VERIFICATION_MODE_LABELS,
  PhysicalIdentity,
  PhysicalIdentityReviewDetail,
  PhysicalIdentityReviewListItem,
  approvePhysicalIdentityReview,
  deferPhysicalIdentityReview,
  fetchPhysicalIdentityReviewDetail,
  fetchPhysicalIdentityReviewsForBrf,
  rejectPhysicalIdentityReview,
} from "@/lib/api";
import { computeIdentityDiffLines } from "@/lib/physical-identity-review-diff";

/**
 * BRF-133 STEG 10/11 — den faktiska gransknings-/beslutsytan för blockerade
 * reverification-fynd, placerad på BRF-detaljsidan (BRF-116-principen: EN
 * förenings arbetsyta). Listvyn `/physical-identity-review` är READ-ONLY och
 * länkar hit. Renderas bara meningsfullt när BRF:en faktiskt har minst ett
 * granskningsobjekt.
 *
 * Ingen fri JSON-redigering, inget bulk-beslut - endast de tre tillåtna
 * besluten (godkänn föreslagen / behåll nuvarande / avvakta), var för sig,
 * ett granskningsobjekt i taget.
 */
interface Props {
  brfId: string;
  /** BRF-142: rapporterar antalet blockerade omverifieringar till föräldern (för flikens count) - inget nytt API-anrop. */
  onCountChange?: (count: number) => void;
}

function IdentitySummary({ snapshot, title }: { snapshot: PhysicalIdentity; title: string }) {
  return (
    <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
      <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">{title}</p>
      <p className="text-xs text-slate-600">
        Status: <strong>{snapshot.status}</strong>
      </p>
      <p className="text-xs text-slate-600">
        Fysisk adress: <strong>{snapshot.primaryAddress?.street ?? "saknas"}</strong>
        {snapshot.primaryAddress?.city ? `, ${snapshot.primaryAddress.city}` : ""}
      </p>
      <p className="mt-1 text-xs text-slate-600">
        Fastighet(er): <strong>{snapshot.properties.length}</strong>
        {snapshot.properties.length > 0 && (
          <span> — {snapshot.properties.map((p) => p.designation ?? "(okänd beteckning)").join(", ")}</span>
        )}
      </p>
      <p className="mt-1 text-xs text-slate-600">
        Byggnad(er): <strong>{snapshot.buildings.length}</strong>
        {snapshot.buildings.some((b) => b.isMainBuilding) && (
          <span> — huvudbyggnad byggår {snapshot.buildings.find((b) => b.isMainBuilding)?.constructionYear ?? "okänt"}</span>
        )}
      </p>
      <p className="mt-1 text-xs text-slate-500">
        Källa: {snapshot.provenance.addressSource}
        {snapshot.provenance.propertySource ? ` · ${snapshot.provenance.propertySource}` : ""}
        {snapshot.provenance.buildingSource ? ` · ${snapshot.provenance.buildingSource}` : ""}
      </p>
      <p className="mt-0.5 text-xs text-slate-400">
        Löst: {new Date(snapshot.provenance.resolvedAt).toLocaleString("sv-SE")}
      </p>
    </div>
  );
}

function ReviewItemCard({ itemId, onDecided }: { itemId: string; onDecided: () => void }) {
  const [detail, setDetail] = useState<PhysicalIdentityReviewDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [decisionNote, setDecisionNote] = useState("");
  const [confirmingApprove, setConfirmingApprove] = useState(false);
  const [showTechnical, setShowTechnical] = useState(false);

  const load = useCallback(() => {
    fetchPhysicalIdentityReviewDetail(itemId)
      .then(setDetail)
      .catch((err) => setError(err instanceof ApiError ? err.message : "Kunde inte hämta granskningsobjektet."));
  }, [itemId]);

  useEffect(() => {
    load();
  }, [load]);

  if (!detail) {
    return <p className="text-sm text-slate-400">Laddar…</p>;
  }

  const isTerminal = detail.status !== "OPEN";

  async function runDecision(action: "approve" | "reject" | "defer") {
    if (!detail) return;
    setSubmitting(true);
    setError(null);
    try {
      const fn = action === "approve" ? approvePhysicalIdentityReview : action === "reject" ? rejectPhysicalIdentityReview : deferPhysicalIdentityReview;
      await fn(detail.id, { reviewVersion: detail.reviewVersion, decisionNote });
      setDecisionNote("");
      setConfirmingApprove(false);
      onDecided();
      load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setError("Underlaget har ändrats sedan du öppnade granskningen - har laddats om, kontrollera igen.");
        load();
      } else {
        setError(err instanceof ApiError ? err.message : "Beslutet kunde inte sparas.");
      }
    } finally {
      setSubmitting(false);
    }
  }

  const diffLines = computeIdentityDiffLines(detail.currentSnapshot, detail.proposedSnapshot);

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-medium text-slate-900">{PHYSICAL_IDENTITY_REVIEW_CLASSIFICATION_LABELS[detail.classification]}</h4>
        <div className="flex gap-1">
          <span className="inline-block rounded-full bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
            {PHYSICAL_IDENTITY_REVIEW_VERIFICATION_MODE_LABELS[detail.verificationMode]}
          </span>
          <span className="inline-block rounded-full bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
            {PHYSICAL_IDENTITY_REVIEW_STATUS_LABELS[detail.status]}
          </span>
        </div>
      </div>

      {detail.classification === "IDENTITY_CONFLICT" && (
        <p className="mb-2 rounded-md bg-red-50 p-2 text-xs text-red-700">
          Ny verifiering motsäger den nuvarande fysiska identiteten.
        </p>
      )}

      <p className="text-xs text-slate-500">{detail.reason}</p>
      {detail.sourceRunLabel && (
        <p className="mt-0.5 text-xs text-slate-400">Upptäckt av: {detail.sourceRunLabel}</p>
      )}

      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <IdentitySummary snapshot={detail.currentSnapshot} title="Nuvarande identitet" />
        <IdentitySummary snapshot={detail.proposedSnapshot} title="Föreslagen identitet" />
      </div>

      <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-3">
        <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-amber-700">Vad ändras?</p>
        <ul className="list-disc space-y-0.5 pl-4 text-xs text-amber-900">
          {diffLines.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      </div>

      {detail.deferNotes.length > 0 && (
        <div className="mt-2 rounded-md bg-slate-50 p-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Tidigare noteringar (avvaktad)</p>
          <ul className="mt-1 space-y-0.5">
            {detail.deferNotes.map((n, i) => (
              <li key={i} className="text-xs text-slate-600">
                {n}
              </li>
            ))}
          </ul>
        </div>
      )}

      <button type="button" onClick={() => setShowTechnical((v) => !v)} className="mt-2 text-xs text-blue-600 hover:underline">
        {showTechnical ? "Dölj teknisk information" : "Visa teknisk information"}
      </button>
      {showTechnical && (
        <pre className="mt-1 max-h-48 overflow-auto rounded-md bg-slate-900 p-2 text-[11px] text-slate-100">
          {JSON.stringify({ current: detail.currentSnapshot, proposed: detail.proposedSnapshot }, null, 2)}
        </pre>
      )}

      {!isTerminal && (
        <div className="mt-3 space-y-2 border-t border-slate-100 pt-3">
          <textarea
            placeholder="Motivering (krävs)"
            value={decisionNote}
            onChange={(e) => setDecisionNote(e.target.value)}
            rows={2}
            className="w-full rounded-md border border-slate-300 px-2 py-1 text-xs"
          />

          {error && <p className="text-xs text-red-600">{error}</p>}

          {confirmingApprove ? (
            <div className="rounded-md border border-red-200 bg-red-50 p-2">
              <p className="mb-2 text-xs font-medium text-red-800">
                Detta ändrar BRF:ens verifierade fysiska identitet. Är du säker?
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={submitting || !decisionNote.trim()}
                  onClick={() => runDecision("approve")}
                  className="rounded-md bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50"
                >
                  {submitting ? "Sparar…" : "Ja, godkänn"}
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setConfirmingApprove(false)}
                  className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Avbryt
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={submitting || !decisionNote.trim()}
                onClick={() => setConfirmingApprove(true)}
                className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                Godkänn föreslagen identitet
              </button>
              <button
                type="button"
                disabled={submitting || !decisionNote.trim()}
                onClick={() => runDecision("reject")}
                className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Behåll nuvarande identitet
              </button>
              <button
                type="button"
                disabled={submitting || !decisionNote.trim()}
                onClick={() => runDecision("defer")}
                className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Avvakta
              </button>
            </div>
          )}
        </div>
      )}

      {isTerminal && detail.decisionNote && (
        <p className="mt-3 border-t border-slate-100 pt-2 text-xs text-slate-500">
          Beslut: <strong>{detail.decisionNote}</strong>
          {detail.decidedAt ? ` – ${new Date(detail.decidedAt).toLocaleString("sv-SE")}` : ""}
        </p>
      )}

      {(() => {
        // BRF-139 STEG 6/18: gör en reject-loop-suppression OBSERVERBAR för
        // en människa - inte bara i audit-loggen. Ett tidigare avvisat,
        // exakt IDENTISKT förslag som återupptäckts ska förklaras tydligt,
        // aldrig se ut som ett tekniskt fel eller en tyst icke-händelse.
        const suppressions = detail.auditEvents.filter(
          (e) => e.applyResult === "SUPPRESSED_EXACT_REJECTED_PROPOSAL",
        );
        if (suppressions.length === 0) return null;
        const latest = suppressions[suppressions.length - 1];
        return (
          <p className="mt-2 rounded-md bg-slate-50 p-2 text-xs text-slate-600">
            Förslaget har återupptäckts {suppressions.length} gång
            {suppressions.length === 1 ? "" : "er"} sedan det avvisades, senast{" "}
            {new Date(latest.createdAt).toLocaleString("sv-SE")} - eftersom det är exakt samma förslag som redan
            granskats och avvisats har ingen ny granskning skapats.
          </p>
        );
      })()}
    </div>
  );
}

export function PhysicalIdentityReviewPanel({ brfId, onCountChange }: Props) {
  const [items, setItems] = useState<PhysicalIdentityReviewListItem[] | null>(null);

  const reload = useCallback(() => {
    fetchPhysicalIdentityReviewsForBrf(brfId)
      .then(setItems)
      .catch(() => setItems([]));
  }, [brfId]);

  useEffect(() => {
    reload();
  }, [reload]);

  useEffect(() => {
    if (items) onCountChange?.(items.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items]);

  if (!items || items.length === 0) return null;

  const sorted = [...items].sort((a, b) => (a.status === "OPEN" && b.status !== "OPEN" ? -1 : b.status === "OPEN" && a.status !== "OPEN" ? 1 : 0));

  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-500">
        Denna förening har {items.length} blockerad(e) omverifiering(ar) från BRF-131/132. Se{" "}
        <a href="/physical-identity-review" className="text-blue-600 hover:underline">
          hela granskningskön
        </a>{" "}
        för fler föreningar.
      </p>
      {sorted.map((item) => (
        <ReviewItemCard key={item.id} itemId={item.id} onDecided={reload} />
      ))}
    </div>
  );
}
