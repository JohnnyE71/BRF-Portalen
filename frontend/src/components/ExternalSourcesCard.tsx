"use client";

import { useEffect, useState } from "react";
import {
  ApiError,
  EXTERNAL_SOURCE_CANDIDATE_STATUS_LABELS,
  EXTERNAL_SOURCE_FIELD_NAME_LABELS,
  EXTERNAL_SOURCE_KIND_LABELS,
  ExternalSourceCandidate,
  ExternalSourceCandidateStatus,
  ExternalSourceDiscoveryRun,
  ExternalSourceKind,
  addExternalSourceCandidate,
  approveExternalSourceCandidate,
  fetchExternalSourceCandidatesForBrf,
  fetchLatestExternalSourceDiscoveryRun,
  formatIdentityEvidence,
  rejectExternalSourceCandidate,
  recrawlExternalSourceCandidate,
  triggerExternalSourceDiscovery,
} from "@/lib/api";
import { IdentityConfidenceBadge } from "@/components/IdentityConfidenceBadge";

const KIND_OPTIONS: ExternalSourceKind[] = ["BRF_WEBSITE", "MANAGER_PAGE", "BROKER_SITE", "OTHER"];

const STATUS_STYLES: Record<ExternalSourceCandidateStatus, string> = {
  PENDING: "bg-slate-100 text-slate-600",
  APPROVED: "bg-blue-100 text-blue-700",
  REJECTED: "bg-slate-100 text-slate-400",
  CRAWLED: "bg-emerald-100 text-emerald-700",
  CRAWL_FAILED: "bg-red-100 text-red-700",
  SAME_AS_CURRENT: "bg-teal-100 text-teal-700",
};

function StatusBadge({ status }: { status: ExternalSourceCandidateStatus }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLES[status]}`}>
      {EXTERNAL_SOURCE_CANDIDATE_STATUS_LABELS[status]}
    </span>
  );
}

function formatDateTime(value: string | null): string {
  if (!value) return "–";
  return new Date(value).toLocaleString("sv-SE", { dateStyle: "medium", timeStyle: "short" });
}

export function ExternalSourcesCard({
  brfId,
  onCandidateCountChange,
}: {
  brfId: string;
  /** BRF-142: rapporterar antalet FAKTISKT renderade källkandidater till föräldern (för flikens count) - inget nytt API-anrop. */
  onCandidateCountChange?: (count: number) => void;
}) {
  const [candidates, setCandidates] = useState<ExternalSourceCandidate[]>([]);
  const [latestRun, setLatestRun] = useState<ExternalSourceDiscoveryRun | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshToken, setRefreshToken] = useState(0);
  const [searching, setSearching] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [busyCandidateId, setBusyCandidateId] = useState<string | null>(null);
  // BRF-018: samma säkerhetsprincip som den centrala granskningskön - en
  // CONFLICT-kandidat ska aldrig kunna godkännas med ett enda klick.
  const [confirmingConflictId, setConfirmingConflictId] = useState<string | null>(null);

  const [showAddForm, setShowAddForm] = useState(false);
  const [newUrl, setNewUrl] = useState("");
  const [newKind, setNewKind] = useState<ExternalSourceKind>("BROKER_SITE");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  useEffect(() => {
    if (!loading) onCandidateCountChange?.(candidates.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidates, loading]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      try {
        const [run, list] = await Promise.all([
          fetchLatestExternalSourceDiscoveryRun(brfId),
          fetchExternalSourceCandidatesForBrf(brfId),
        ]);
        if (cancelled) return;
        setLatestRun(run);
        setCandidates(list);
      } catch {
        if (!cancelled) {
          setLatestRun(null);
          setCandidates([]);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [brfId, refreshToken]);

  async function handleDiscover() {
    setSearching(true);
    setMessage(null);
    try {
      const run = await triggerExternalSourceDiscovery(brfId);
      setMessage(
        run.candidatesFound > 0
          ? `${run.candidatesFound} källa${run.candidatesFound === 1 ? "" : "or"} hittad(es).`
          : "Ingen ny källa hittades (kräver att BRF:en har en registrerad webbplats).",
      );
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setMessage(`Fel vid sökning: ${err instanceof ApiError ? err.message : "okänt fel."}`);
    } finally {
      setSearching(false);
    }
  }

  async function handleAdd() {
    setAdding(true);
    setAddError(null);
    try {
      await addExternalSourceCandidate(brfId, { url: newUrl.trim(), kind: newKind });
      setNewUrl("");
      setShowAddForm(false);
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setAddError(err instanceof ApiError ? err.message : "Kunde inte lägga till källan.");
    } finally {
      setAdding(false);
    }
  }

  async function handleApprove(id: string) {
    setBusyCandidateId(id);
    setConfirmingConflictId(null);
    try {
      await approveExternalSourceCandidate(id);
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setMessage(`Fel vid godkännande: ${err instanceof ApiError ? err.message : "okänt fel."}`);
    } finally {
      setBusyCandidateId(null);
    }
  }

  async function handleReject(id: string) {
    setBusyCandidateId(id);
    try {
      await rejectExternalSourceCandidate(id);
      setRefreshToken((t) => t + 1);
    } finally {
      setBusyCandidateId(null);
    }
  }

  async function handleRecrawl(id: string) {
    setBusyCandidateId(id);
    try {
      await recrawlExternalSourceCandidate(id);
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setMessage(`Fel vid hämtning: ${err instanceof ApiError ? err.message : "okänt fel."}`);
    } finally {
      setBusyCandidateId(null);
    }
  }

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
      <h2 className="mb-4 text-sm font-semibold uppercase tracking-wide text-slate-500">Externa källor</h2>

      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-slate-500">
          {latestRun?.completedAt ? (
            <span>Senast sökt: {formatDateTime(latestRun.completedAt)}</span>
          ) : (
            <span>Inte sökt ännu.</span>
          )}
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => setShowAddForm((v) => !v)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            + Lägg till källa
          </button>
          <button
            onClick={handleDiscover}
            disabled={searching}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {searching ? "Söker…" : "Sök efter nya källor"}
          </button>
        </div>
      </div>

      {message && <p className="mb-3 text-sm text-slate-700">{message}</p>}

      {showAddForm && (
        <div className="mb-4 flex flex-wrap items-end gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
          <div className="flex-1 min-w-[200px]">
            <label className="mb-1 block text-xs font-medium text-slate-600">URL</label>
            <input
              value={newUrl}
              onChange={(e) => setNewUrl(e.target.value)}
              placeholder="https://exempel.se/brf-x"
              className="w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">Typ</label>
            <select
              value={newKind}
              onChange={(e) => setNewKind(e.target.value as ExternalSourceKind)}
              className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
            >
              {KIND_OPTIONS.map((k) => (
                <option key={k} value={k}>
                  {EXTERNAL_SOURCE_KIND_LABELS[k]}
                </option>
              ))}
            </select>
          </div>
          <button
            onClick={handleAdd}
            disabled={adding || !newUrl.trim()}
            className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {adding ? "Kontrollerar…" : "Lägg till"}
          </button>
          {addError && <p className="w-full text-xs text-red-600">{addError}</p>}
        </div>
      )}

      {loading && <p className="text-sm text-slate-500">Laddar…</p>}

      {!loading && candidates.length === 0 && (
        <p className="text-xs text-slate-400">
          Inga externa källor ännu. Sök efter BRF:ens webbplats ovan, eller lägg till en förvaltar-/mäklarsida manuellt.
        </p>
      )}

      {!loading && candidates.length > 0 && (
        <ul className="divide-y divide-slate-100">
          {candidates.map((c) => (
            <li key={c.id} className="py-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={c.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="truncate text-sm font-medium text-blue-700 hover:underline"
                    >
                      {c.title || c.domain}
                    </a>
                    <StatusBadge status={c.status} />
                    <IdentityConfidenceBadge confidence={c.identityConfidence} />
                  </div>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {EXTERNAL_SOURCE_KIND_LABELS[c.kind]} · {c.domain}
                    {c.lastCrawledAt && <> · Senast hämtad: {formatDateTime(c.lastCrawledAt)}</>}
                  </p>
                  {c.evidence.length > 0 && (
                    <p className="mt-1 text-xs text-slate-500">
                      Evidens: {c.evidence.map((e) => formatIdentityEvidence(e)).join(", ")}
                    </p>
                  )}
                  {c.crawlError && <p className="mt-1 text-xs text-red-600">{c.crawlError}</p>}

                  {c.findings.length > 0 && (
                    <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
                      {c.findings.map((f) => (
                        <div key={f.id}>
                          <dt className="text-[11px] uppercase tracking-wide text-slate-400">
                            {EXTERNAL_SOURCE_FIELD_NAME_LABELS[f.fieldName]}
                          </dt>
                          <dd className="text-xs text-slate-700">{f.rawValue}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                </div>

                <div className="flex shrink-0 flex-col items-end gap-2">
                  <div className="flex gap-2">
                    {c.status === "PENDING" && confirmingConflictId !== c.id && (
                      <>
                        <button
                          onClick={() =>
                            c.identityConfidence === "CONFLICT" ? setConfirmingConflictId(c.id) : handleApprove(c.id)
                          }
                          disabled={busyCandidateId === c.id}
                          className={`rounded-md px-2 py-1 text-xs font-medium text-white disabled:opacity-50 ${
                            c.identityConfidence === "CONFLICT" ? "bg-amber-600 hover:bg-amber-700" : "bg-blue-600 hover:bg-blue-700"
                          }`}
                        >
                          {c.identityConfidence === "CONFLICT" ? "⚠ Godkänn och hämta" : "Godkänn och hämta"}
                        </button>
                        <button
                          onClick={() => handleReject(c.id)}
                          disabled={busyCandidateId === c.id}
                          className="rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                        >
                          Avvisa
                        </button>
                      </>
                    )}
                    {(c.status === "APPROVED" || c.status === "CRAWLED" || c.status === "CRAWL_FAILED") && (
                      <button
                        onClick={() => handleRecrawl(c.id)}
                        disabled={busyCandidateId === c.id}
                        className="rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                      >
                        Hämta igen
                      </button>
                    )}
                  </div>
                  {confirmingConflictId === c.id && (
                    <div className="w-56 rounded-lg border border-red-200 bg-red-50 p-2 text-xs text-red-800">
                      <p className="mb-1.5 font-medium">
                        ⚠ Identitetskontrollen hittade en konflikt för denna källa. Är du säker på att den tillhör rätt BRF?
                      </p>
                      <div className="flex gap-2">
                        <button
                          onClick={() => handleApprove(c.id)}
                          disabled={busyCandidateId === c.id}
                          className="rounded-lg bg-red-600 px-2 py-1 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50"
                        >
                          Godkänn ändå
                        </button>
                        <button
                          onClick={() => setConfirmingConflictId(null)}
                          disabled={busyCandidateId === c.id}
                          className="rounded-lg border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                        >
                          Avbryt
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
