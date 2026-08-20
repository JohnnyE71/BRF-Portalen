"use client";

import { useEffect, useState } from "react";
import {
  ADDRESS_DIFFERENCE_EXPLANATION_DESCRIPTIONS,
  ADDRESS_DIFFERENCE_EXPLANATION_LABELS,
  ApiError,
  ApplyBolagsverketResult,
  BrfComparisonResult,
  COMPARISON_FIELD_LABELS,
  COMPARISON_STATUS_LABELS,
  ComparisonStatus,
  applyBolagsverketFields,
  fetchBolagsverketComparison,
  refreshBolagsverketComparison,
} from "@/lib/api";

interface Props {
  brfId: string;
  onClose: () => void;
  /** Anropas efter en lyckad apply, så att BRF-sidan kan hämta om sina huvuduppgifter. */
  onApplied?: () => void;
}

const STATUS_STYLES: Record<ComparisonStatus, string> = {
  SAME: "bg-slate-100 text-slate-500",
  DIFFERENT: "bg-amber-100 text-amber-700",
  LOCAL_ONLY: "bg-blue-100 text-blue-700",
  REMOTE_ONLY: "bg-green-100 text-green-700",
  BOTH_EMPTY: "bg-slate-100 text-slate-400",
};

/** Endast dessa statusar är valbara för "Använd detta värde" - se fältreglerna i sprintuppdraget. */
const SELECTABLE_STATUSES: ComparisonStatus[] = ["DIFFERENT", "REMOTE_ONLY"];

function ComparisonStatusBadge({ status }: { status: ComparisonStatus }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded-full px-1.5 py-0.5 text-[11px] font-medium ${STATUS_STYLES[status]}`}>
      {COMPARISON_STATUS_LABELS[status]}
    </span>
  );
}

function formatTimestamp(value: string | null | undefined): string {
  if (!value) return "Aldrig";
  return new Date(value).toLocaleString("sv-SE", { dateStyle: "medium", timeStyle: "short" });
}

/**
 * Jämförelse mellan TVÅ datakällor - BRF-Portalens egen lokala data och
 * Bolagsverkets senast IMPORTERADE (lagrade) externa profil. Gör INGET
 * nätverksanrop vid öppning (BRF-005C) - visar bara den redan lagrade
 * snapshoten. "Uppdatera från Bolagsverket" är det enda uttryckliga sättet
 * att hämta en ny snapshot. REMOTE_ONLY är förvalt för "Använd detta värde"
 * (fyller kända luckor utan att skriva över något); DIFFERENT är medvetet
 * AVMARKERAT som standard (kräver manuell granskning). SAME/BOTH_EMPTY/
 * LOCAL_ONLY går inte att markera - inget att uppdatera, och ett lokalt
 * värde raderas aldrig bara för att Bolagsverket saknar motsvarande uppgift.
 */
export function BolagsverketComparisonDialog({ brfId, onClose, onApplied }: Props) {
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [result, setResult] = useState<BrfComparisonResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedFields, setSelectedFields] = useState<Set<string>>(new Set());
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [applySuccess, setApplySuccess] = useState<ApplyBolagsverketResult | null>(null);

  function applyResultToState(data: BrfComparisonResult) {
    setResult(data);
    // REMOTE_ONLY förvalt, DIFFERENT medvetet avmarkerat - se komponentens huvudkommentar.
    setSelectedFields(new Set(data.fields.filter((f) => f.status === "REMOTE_ONLY").map((f) => f.field)));
  }

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const data = await fetchBolagsverketComparison(brfId);
        if (!cancelled) applyResultToState(data);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof ApiError ? err.message : "Kunde inte hämta jämförelse mot Bolagsverket.");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [brfId]);

  function toggleField(field: string) {
    setSelectedFields((prev) => {
      const next = new Set(prev);
      if (next.has(field)) next.delete(field);
      else next.add(field);
      return next;
    });
  }

  async function handleRefresh() {
    setRefreshing(true);
    setError(null);
    setApplySuccess(null);
    setApplyError(null);
    try {
      const data = await refreshBolagsverketComparison(brfId);
      applyResultToState(data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Kunde inte hämta ny data från Bolagsverket.");
    } finally {
      setRefreshing(false);
    }
  }

  async function handleApply() {
    if (selectedFields.size === 0) return;
    setApplying(true);
    setApplyError(null);
    setApplySuccess(null);
    try {
      const applyResult = await applyBolagsverketFields(brfId, [...selectedFields]);
      setApplySuccess(applyResult);
      onApplied?.();
      // Hämta om jämförelsen (mot samma snapshot - inget nytt nätverksanrop)
      // så tabellen visar det nya, faktiska läget.
      const refreshed = await fetchBolagsverketComparison(brfId);
      applyResultToState(refreshed);
    } catch (err) {
      setApplyError(err instanceof ApiError ? err.message : "Uppdateringen misslyckades.");
    } finally {
      setApplying(false);
    }
  }

  const neverFetched = !!result && !result.identityConflict && result.remoteFetchedAt == null && result.fields.length === 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 px-4">
      <div className="w-full max-w-3xl rounded-xl bg-white p-6 shadow-xl">
        <div className="mb-4 flex items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">Bolagsverket</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Jämförelse mellan BRF-Portalens egna uppgifter och Bolagsverkets senast hämtade uppgifter - två skilda
              datakällor, ingen automatisk synk.
            </p>
          </div>
          <button onClick={onClose} className="text-sm text-slate-500 hover:text-slate-700">
            Stäng
          </button>
        </div>

        {loading && <p className="text-sm text-slate-500">Laddar…</p>}
        {error && <p className="text-sm text-red-600">{error}</p>}

        {!loading && !error && result?.identityConflict && (
          <div className="rounded-lg border border-red-200 bg-red-50 p-4">
            <p className="text-sm font-semibold text-red-800">Identitetskonflikt</p>
            <p className="mt-1 text-sm text-red-700">
              Bolagsverkets svar avser organisationsnummer {result.queriedOrganisationNumber}, vilket inte matchar
              denna BRF:s registrerade organisationsnummer ({result.localOrganisationNumber ?? "okänt"}). Ingen
              jämförelse visas - detta kräver manuell utredning.
            </p>
          </div>
        )}

        {!loading && !error && result && !result.identityConflict && neverFetched && (
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-6 text-center">
            <p className="text-sm font-medium text-slate-700">Ingen Bolagsverket-data har hämtats för denna BRF ännu.</p>
            <p className="mt-1 text-xs text-slate-500">Hämta en ögonblicksbild från Bolagsverket för att jämföra.</p>
            <button
              onClick={handleRefresh}
              disabled={refreshing}
              className="mt-4 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {refreshing ? "Hämtar…" : "Hämta från Bolagsverket"}
            </button>
          </div>
        )}

        {!loading && !error && result && !result.identityConflict && !neverFetched && (
          <>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
              <span>
                Org.nr {result.queriedOrganisationNumber} · Bolagsverket-data hämtad: {formatTimestamp(result.remoteFetchedAt)}
              </span>
              <button
                onClick={handleRefresh}
                disabled={refreshing}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {refreshing ? "Uppdaterar…" : "Uppdatera från Bolagsverket"}
              </button>
            </div>

            {applySuccess && (
              <div className="mb-3 rounded-lg border border-green-200 bg-green-50 p-3">
                <p className="text-sm font-medium text-green-800">
                  {applySuccess.appliedFields.length > 0
                    ? `${applySuccess.appliedFields.length} fält uppdaterade i BRF-Portalen: ${applySuccess.appliedFields.map((f) => COMPARISON_FIELD_LABELS[f.field] ?? f.field).join(", ")}.`
                    : "Inga fält kunde uppdateras."}
                </p>
                {applySuccess.skippedFields.length > 0 && (
                  <p className="mt-1 text-xs text-green-700">
                    Hoppade över (Bolagsverket saknade värde just nu):{" "}
                    {applySuccess.skippedFields.map((f) => COMPARISON_FIELD_LABELS[f] ?? f).join(", ")}.
                  </p>
                )}
              </div>
            )}
            {applyError && <p className="mb-3 text-sm text-red-600">{applyError}</p>}

            <div className="overflow-x-auto rounded-lg border border-slate-200">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-3 py-2 font-medium">Uppgift</th>
                    <th className="px-3 py-2 font-medium">BRF-Portalen</th>
                    <th className="px-3 py-2 font-medium">Bolagsverket</th>
                    <th className="px-3 py-2 font-medium">Jämförelse</th>
                    <th className="px-3 py-2 font-medium">Använd</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {result.fields.map((f) => {
                    const selectable = SELECTABLE_STATUSES.includes(f.status);
                    return (
                      <tr key={f.field}>
                        <td className="px-3 py-2 font-medium text-slate-900">{COMPARISON_FIELD_LABELS[f.field] ?? f.field}</td>
                        <td className="px-3 py-2 text-slate-600">{f.localValue ?? "–"}</td>
                        <td className="px-3 py-2 text-slate-600">{f.remoteValue ?? "–"}</td>
                        <td className="px-3 py-2">
                          <ComparisonStatusBadge status={f.status} />
                        </td>
                        <td className="px-3 py-2 text-center">
                          {selectable ? (
                            <input
                              type="checkbox"
                              checked={selectedFields.has(f.field)}
                              onChange={() => toggleField(f.field)}
                              aria-label={`Använd Bolagsverkets värde för ${COMPARISON_FIELD_LABELS[f.field] ?? f.field} i BRF-Portalen`}
                              className="h-4 w-4 rounded border-slate-300"
                            />
                          ) : (
                            <span className="text-slate-300">–</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {result.addressDifferenceExplanation && (
              <div className="mt-3 rounded-lg border border-blue-200 bg-blue-50 p-3">
                <p className="text-sm font-medium text-blue-900">
                  Bolagsverkets adress skiljer sig från BRF-Portalens adress
                  {" · "}
                  <span className="font-normal">{ADDRESS_DIFFERENCE_EXPLANATION_LABELS[result.addressDifferenceExplanation]}</span>
                </p>
                <p className="mt-1 text-xs text-blue-700">
                  {ADDRESS_DIFFERENCE_EXPLANATION_DESCRIPTIONS[result.addressDifferenceExplanation]} Båda originalvärdena
                  visas oförändrade i tabellen ovan.
                </p>
              </div>
            )}

            <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3">
              <p className="mb-2 text-xs text-slate-500">
                Valfritt, manuellt steg: kopiera enstaka markerade värden från Bolagsverket till BRF-Portalens lokala
                uppgifter. Ingen automatisk synk sker - detta är ett medvetet val per fält, inte en synkronisering.
                Lokala värden som Bolagsverket saknar tas aldrig bort. &ldquo;Skiljer sig åt&rdquo; betyder bara att
                källorna har olika uppgifter just nu - inte att BRF-Portalens uppgift är felaktig.
              </p>
              <div className="flex justify-end">
                <button
                  onClick={handleApply}
                  disabled={selectedFields.size === 0 || applying}
                  className="shrink-0 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {applying ? "Använder…" : "Använd markerade värden i BRF-Portalen"}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
