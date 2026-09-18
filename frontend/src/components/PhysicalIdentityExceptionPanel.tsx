"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ApiError,
  PHYSICAL_IDENTITY_EXCEPTION_DECISION_LABELS,
  PHYSICAL_IDENTITY_EXCEPTION_REASON_LABELS,
  PhysicalIdentityExceptionDecisionType,
  PhysicalIdentityExceptionDetail,
  PhysicalIdentityExceptionReason,
  fetchPhysicalIdentityExceptionDetail,
  fetchPhysicalIdentityExceptionsForBrf,
  submitPhysicalIdentityExceptionDecision,
} from "@/lib/api";

/**
 * BRF-129 STEG 6 — den faktiska gransknings-/beslutsytan för fysiska
 * identitetsundantag, placerad på BRF-detaljsidan (BRF-116-principen: EN
 * förenings arbetsyta). Listvyn `/physical-identity-review` är READ-ONLY och
 * länkar hit. Renderas bara meningsfullt när BRF:en faktiskt har minst ett
 * undantag - annars visas ingenting (stör inte sidor utan undantag).
 *
 * Endast de fem beslut backend tillåter kan väljas. `reviewVersion` hämtas
 * alltid från den senaste GET - ett 409-svar (PHYSICAL_IDENTITY_EXCEPTION_REVIEW_STALE)
 * hanteras genom att ladda om underlaget, aldrig genom att tvinga igenom.
 */
interface Props {
  brfId: string;
  /** BRF-142: rapporterar antalet öppna fastighetsbeteckningsundantag till föräldern (för flikens count) - inget nytt API-anrop. */
  onCountChange?: (count: number) => void;
}

const DECISIONS: PhysicalIdentityExceptionDecisionType[] = [
  "APPROVE_EXACT_MATCH",
  "MARK_CANONICAL_EQUIVALENT",
  "KEEP_UNRESOLVED",
  "REJECT_FINDING",
  "MARK_CONFLICT",
];

const REASONS: PhysicalIdentityExceptionReason[] = [
  "TYPO_VARIANT",
  "OCR_VARIANT",
  "MUNICIPALITY_MISMATCH",
  "MULTIPLE_LANTMATERIET_MATCHES",
  "NO_LANTMATERIET_MATCH",
  "ALREADY_VERIFIED_VARIANT",
  "SOURCE_CONFLICT",
  "PROPERTY_COLLISION",
  "INSUFFICIENT_EVIDENCE",
  "OTHER",
];

function ExceptionCard({ brfId, normalizedDesignation, onDecided }: { brfId: string; normalizedDesignation: string; onDecided: () => void }) {
  const [detail, setDetail] = useState<PhysicalIdentityExceptionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [decision, setDecision] = useState<PhysicalIdentityExceptionDecisionType>("KEEP_UNRESOLVED");
  const [reason, setReason] = useState<PhysicalIdentityExceptionReason>("OTHER");
  const [decisionNote, setDecisionNote] = useState("");
  const [resolvedRegisterenhetsreferens, setResolvedRegisterenhetsreferens] = useState("");
  const [canonicalDesignation, setCanonicalDesignation] = useState("");
  const [showTechnical, setShowTechnical] = useState(false);

  const load = useCallback(() => {
    fetchPhysicalIdentityExceptionDetail(brfId, normalizedDesignation)
      .then((d) => {
        setDetail(d);
        setReason(d.suggestedReason);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : "Kunde inte hämta undantaget."));
  }, [brfId, normalizedDesignation]);

  useEffect(() => {
    load();
  }, [load]);

  if (!detail) {
    return <p className="text-sm text-slate-400">Laddar…</p>;
  }

  async function submit() {
    if (!detail) return;
    setSubmitting(true);
    setError(null);
    try {
      const result = await submitPhysicalIdentityExceptionDecision(brfId, normalizedDesignation, {
        reviewVersion: detail.reviewVersion,
        decision,
        reason,
        decisionNote,
        resolvedRegisterenhetsreferens: decision === "APPROVE_EXACT_MATCH" ? resolvedRegisterenhetsreferens.trim() || undefined : undefined,
        canonicalDesignation:
          decision === "MARK_CANONICAL_EQUIVALENT" || (decision === "APPROVE_EXACT_MATCH" && canonicalDesignation.trim())
            ? canonicalDesignation.trim() || undefined
            : undefined,
      });
      setDecisionNote("");
      setResolvedRegisterenhetsreferens("");
      setCanonicalDesignation("");
      onDecided();
      load();
      if (result.decision !== decision) setDecision(result.decision);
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

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-medium text-slate-900">{detail.normalizedDesignation}</h4>
        <span className="inline-block rounded-full bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">{detail.outcome}</span>
      </div>
      <p className="text-sm text-slate-600">
        Trolig orsak: <strong>{PHYSICAL_IDENTITY_EXCEPTION_REASON_LABELS[detail.suggestedReason]}</strong> · Fysisk identitet just nu:{" "}
        <strong>{detail.currentPhysicalIdentityStatus}</strong>
      </p>

      {detail.otherKnownDesignationsForBrf.length > 0 && (
        <p className="mt-1 text-xs text-slate-500">
          Redan lösta beteckningar för denna förening: {detail.otherKnownDesignationsForBrf.join(", ")}
        </p>
      )}

      {detail.reviewHistory.length > 0 && (
        <div className="mt-2 rounded-md bg-slate-50 p-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Tidigare beslut</p>
          <ul className="mt-1 space-y-1">
            {detail.reviewHistory.map((r) => (
              <li key={r.id} className="text-xs text-slate-600">
                <span className="font-medium">{PHYSICAL_IDENTITY_EXCEPTION_DECISION_LABELS[r.decision]}</span>
                {" – "}
                {new Date(r.decidedAt).toLocaleString("sv-SE")}
                <br />
                <span className="text-slate-500">{r.decisionNote}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <button
        type="button"
        onClick={() => setShowTechnical((v) => !v)}
        className="mt-2 text-xs text-blue-600 hover:underline"
      >
        {showTechnical ? "Dölj teknisk information" : "Visa teknisk information"}
      </button>
      {showTechnical && (
        <pre className="mt-1 max-h-40 overflow-auto rounded-md bg-slate-900 p-2 text-[11px] text-slate-100">
          {JSON.stringify(detail.lookupHistory[detail.lookupHistory.length - 1], null, 2)}
        </pre>
      )}

      <div className="mt-3 space-y-2 border-t border-slate-100 pt-3">
        <div className="flex flex-wrap gap-2">
          <label className="text-xs font-medium text-slate-600">
            Beslut
            <select
              value={decision}
              onChange={(e) => setDecision(e.target.value as PhysicalIdentityExceptionDecisionType)}
              className="ml-2 rounded-md border border-slate-300 px-2 py-1 text-xs"
            >
              {DECISIONS.map((d) => (
                <option key={d} value={d}>
                  {PHYSICAL_IDENTITY_EXCEPTION_DECISION_LABELS[d]}
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs font-medium text-slate-600">
            Orsak
            <select
              value={reason}
              onChange={(e) => setReason(e.target.value as PhysicalIdentityExceptionReason)}
              className="ml-2 rounded-md border border-slate-300 px-2 py-1 text-xs"
            >
              {REASONS.map((r) => (
                <option key={r} value={r}>
                  {PHYSICAL_IDENTITY_EXCEPTION_REASON_LABELS[r]}
                </option>
              ))}
            </select>
          </label>
        </div>

        {decision === "APPROVE_EXACT_MATCH" && (
          <input
            type="text"
            placeholder="Bekräftad registerenhetsreferens (från manuell utredning)"
            value={resolvedRegisterenhetsreferens}
            onChange={(e) => setResolvedRegisterenhetsreferens(e.target.value)}
            className="w-full rounded-md border border-slate-300 px-2 py-1 text-xs"
          />
        )}
        {(decision === "MARK_CANONICAL_EQUIVALENT" || decision === "APPROVE_EXACT_MATCH") && (
          <input
            type="text"
            placeholder={decision === "MARK_CANONICAL_EQUIVALENT" ? "Redan löst beteckning denna motsvarar (krävs)" : "Beteckning att spara (valfritt)"}
            value={canonicalDesignation}
            onChange={(e) => setCanonicalDesignation(e.target.value)}
            className="w-full rounded-md border border-slate-300 px-2 py-1 text-xs"
          />
        )}
        <textarea
          placeholder="Motivering (krävs)"
          value={decisionNote}
          onChange={(e) => setDecisionNote(e.target.value)}
          rows={2}
          className="w-full rounded-md border border-slate-300 px-2 py-1 text-xs"
        />

        {error && <p className="text-xs text-red-600">{error}</p>}

        <button
          type="button"
          disabled={submitting || !decisionNote.trim()}
          onClick={submit}
          className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
        >
          {submitting ? "Sparar…" : "Spara beslut"}
        </button>
      </div>
    </div>
  );
}

export function PhysicalIdentityExceptionPanel({ brfId, onCountChange }: Props) {
  const [keys, setKeys] = useState<{ normalizedDesignation: string; isOpen: boolean }[] | null>(null);

  const reload = useCallback(() => {
    fetchPhysicalIdentityExceptionsForBrf(brfId)
      .then((items) => setKeys(items.map((i) => ({ normalizedDesignation: i.normalizedDesignation, isOpen: i.isOpen }))))
      .catch(() => setKeys([]));
  }, [brfId]);

  useEffect(() => {
    reload();
  }, [reload]);

  useEffect(() => {
    if (keys) onCountChange?.(keys.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys]);

  if (!keys || keys.length === 0) return null;

  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-500">
        Denna förening har {keys.length} fastighetsbeteckning(ar) som den automatiska Lantmäteriet-uppslagningen inte
        kunde avgöra säkert. Se{" "}
        <a href="/physical-identity-review" className="text-blue-600 hover:underline">
          hela granskningskön
        </a>{" "}
        för fler föreningar.
      </p>
      {keys.map((k) => (
        <ExceptionCard key={k.normalizedDesignation} brfId={brfId} normalizedDesignation={k.normalizedDesignation} onDecided={reload} />
      ))}
    </div>
  );
}
