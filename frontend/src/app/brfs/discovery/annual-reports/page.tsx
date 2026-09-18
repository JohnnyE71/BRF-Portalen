"use client";

import Link from "next/link";
import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  ApiError,
  AnnualReportPreviewResult,
  BRF_ACTION_TYPE_LABELS,
  Brf,
  COMPLETENESS_STATUS_LABELS,
  createDocumentCandidatesFromPreview,
  fetchBrfs,
  previewAnnualReportDiscovery,
  reviewLinkForActionType,
} from "@/lib/api";

/**
 * BRF-024C DEL 8/10/11/26: en batchad, read-only förhandsgranskning av
 * webbkälla/årsredovisning för en kommuns BRF:er + en explicit, tvåstegs-
 * bekräftad "Skapa dokumentkandidater"-åtgärd (ENDAST DocumentCandidate,
 * ALDRIG Document/auto-import). Dubbelt syfte: den nya preview-mekanismen
 * (DEL 8-10) OCH en kompakt pipeline-batchvy (DEL 26) - "var befinner sig
 * varje BRF?" byggd av samma redan befintliga completeness-/
 * recommendedAction-motor som `/brfs` redan använder.
 */

const STATUS_LABELS: Record<string, string> = {
  WEBSITE_MISSING: "Ingen känd webbkälla",
  ANNUAL_REPORT_FOUND: "Årsredovisning hittad",
  NO_ANNUAL_REPORT_FOUND: "Ingen årsredovisning hittad",
  IDENTITY_CONFLICT: "Identitetskonflikt",
  BLOCKED: "Blockerad",
  TECHNICAL_ERROR: "Tekniskt fel",
};

const STATUS_STYLES: Record<string, string> = {
  WEBSITE_MISSING: "bg-slate-100 text-slate-600",
  ANNUAL_REPORT_FOUND: "bg-green-100 text-green-700",
  NO_ANNUAL_REPORT_FOUND: "bg-slate-100 text-slate-600",
  IDENTITY_CONFLICT: "bg-amber-100 text-amber-700",
  BLOCKED: "bg-red-100 text-red-700",
  TECHNICAL_ERROR: "bg-red-100 text-red-700",
};

export default function AnnualReportDiscoveryPage() {
  return (
    <Suspense fallback={<div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8 text-sm text-slate-500">Laddar…</div>}>
      <AnnualReportDiscoveryInner />
    </Suspense>
  );
}

function AnnualReportDiscoveryInner() {
  const searchParams = useSearchParams();
  const municipality = searchParams.get("municipality") ?? "";

  const [brfs, setBrfs] = useState<Brf[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [previewResults, setPreviewResults] = useState<Record<string, AnnualReportPreviewResult>>({});
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  // DEL 9: urval per BRF - ALDRIG förvalt.
  const [selectedByBrf, setSelectedByBrf] = useState<Record<string, Set<string>>>({});
  const [confirmingBrfId, setConfirmingBrfId] = useState<string | null>(null);
  const [creatingBrfId, setCreatingBrfId] = useState<string | null>(null);
  const [createResults, setCreateResults] = useState<Record<string, string>>({});

  useEffect(() => {
    let cancelled = false;
    async function run() {
      setLoading(true);
      setError(null);
      try {
        const res = await fetchBrfs({ municipality: municipality || undefined, pageSize: 50, sortBy: "name", sortOrder: "asc" });
        if (!cancelled) setBrfs(res.items);
      } catch (err) {
        if (!cancelled) setError(err instanceof ApiError ? err.message : "Kunde inte hämta BRF:er.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    run();
    return () => {
      cancelled = true;
    };
  }, [municipality]);

  async function handleRunPreview() {
    if (brfs.length === 0) return;
    setPreviewing(true);
    setPreviewError(null);
    try {
      const results = await previewAnnualReportDiscovery(brfs.map((b) => b.id));
      const byId: Record<string, AnnualReportPreviewResult> = {};
      for (const r of results) byId[r.brfId] = r;
      setPreviewResults(byId);
    } catch (err) {
      setPreviewError(err instanceof ApiError ? err.message : "Förhandsgranskningen misslyckades.");
    } finally {
      setPreviewing(false);
    }
  }

  function toggleSelected(brfId: string, url: string) {
    setSelectedByBrf((prev) => {
      const current = new Set(prev[brfId] ?? []);
      if (current.has(url)) current.delete(url);
      else current.add(url);
      return { ...prev, [brfId]: current };
    });
  }

  async function handleCreateCandidates(brfId: string) {
    const urls = [...(selectedByBrf[brfId] ?? [])];
    if (urls.length === 0) return;
    setCreatingBrfId(brfId);
    try {
      const result = await createDocumentCandidatesFromPreview(brfId, urls);
      const created = result.items.filter((i) => i.outcome === "CREATED").length;
      const already = result.items.filter((i) => i.outcome === "ALREADY_EXISTS").length;
      const notFound = result.items.filter((i) => i.outcome === "NOT_FOUND_IN_FRESH_DISCOVERY").length;
      setCreateResults((prev) => ({
        ...prev,
        [brfId]: `${created} skapade, ${already} fanns redan, ${notFound} hittades inte längre.`,
      }));
      setSelectedByBrf((prev) => ({ ...prev, [brfId]: new Set() }));
      setConfirmingBrfId(null);
    } catch (err) {
      setCreateResults((prev) => ({
        ...prev,
        [brfId]: err instanceof ApiError ? err.message : "Kunde inte skapa dokumentkandidater.",
      }));
    } finally {
      setCreatingBrfId(null);
    }
  }

  return (
    <div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8">
      <Link href="/brfs/discovery" className="mb-4 inline-block text-sm text-blue-600 hover:underline">
        ← Leta upp & lägg till BRF:er
      </Link>

      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Webbkälla & årsredovisning — pipeline & förhandsgranskning</h1>
        <p className="mt-1 text-sm text-slate-500">
          Batchvy över var varje BRF befinner sig i kedjan Brf → webbkälla → årsredovisning → text/OCR → styrelse. Förhandsgranskningen är
          read-only och gissar aldrig en URL — den använder endast redan kända, godkända källor.
        </p>
      </header>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <input
          defaultValue={municipality}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              const url = new URL(window.location.href);
              url.searchParams.set("municipality", (e.target as HTMLInputElement).value);
              window.location.href = url.toString();
            }
          }}
          placeholder="Kommun (t.ex. Partille) — Enter för att filtrera…"
          className="w-72 rounded-md border border-slate-300 px-2 py-1.5 text-sm"
        />
        <button
          onClick={handleRunPreview}
          disabled={previewing || brfs.length === 0}
          className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
        >
          {previewing ? "Kör förhandsgranskning…" : `Kör förhandsgranskning (${brfs.length} BRF)`}
        </button>
      </div>

      {error && <p className="mb-3 text-sm text-red-600">{error}</p>}
      {previewError && <p className="mb-3 text-sm text-red-600">{previewError}</p>}
      {loading && <p className="text-sm text-slate-500">Laddar…</p>}

      {!loading && brfs.length === 0 && <p className="text-sm text-slate-500">Ange en kommun för att se dess BRF:er.</p>}

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full min-w-[1000px] text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-3 py-2 font-medium">BRF</th>
              <th className="px-3 py-2 font-medium">Webbkälla</th>
              <th className="px-3 py-2 font-medium">Årsredovisning</th>
              <th className="px-3 py-2 font-medium">Styrelse</th>
              <th className="px-3 py-2 font-medium">TV/Bredband</th>
              <th className="px-3 py-2 font-medium">Nästa steg</th>
              <th className="px-3 py-2 font-medium">Förhandsgranskning</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {brfs.map((brf) => {
              const steps = brf.completeness?.steps ?? [];
              const webStep = steps.find((s) => s.step === "WEBBKALLA");
              const reportStep = steps.find((s) => s.step === "ARSREDOVISNING");
              const boardStep = steps.find((s) => s.step === "STYRELSE");
              const tvStep = steps.find((s) => s.step === "TV_BREDBAND");
              const recommendedAction = brf.completeness?.recommendedAction;
              const preview = previewResults[brf.id];
              const selected = selectedByBrf[brf.id] ?? new Set<string>();

              return (
                <tr key={brf.id} className="align-top">
                  <td className="max-w-[180px] px-3 py-2">
                    <Link href={`/brf/${brf.id}`} className="font-medium text-blue-700 hover:underline" title={brf.name}>
                      {brf.name}
                    </Link>
                    <p className="text-xs text-slate-400">{brf.organisationNumber ?? "–"}</p>
                  </td>
                  <td className="px-3 py-2 text-xs text-slate-600">{webStep ? COMPLETENESS_STATUS_LABELS[webStep.status] : "–"}</td>
                  <td className="px-3 py-2 text-xs text-slate-600">{reportStep ? COMPLETENESS_STATUS_LABELS[reportStep.status] : "–"}</td>
                  <td className="px-3 py-2 text-xs text-slate-600">{boardStep ? COMPLETENESS_STATUS_LABELS[boardStep.status] : "–"}</td>
                  <td className="px-3 py-2 text-xs text-slate-600">{tvStep ? COMPLETENESS_STATUS_LABELS[tvStep.status] : "–"}</td>
                  <td className="px-3 py-2 text-xs">
                    {recommendedAction ? (
                      recommendedAction.actionType !== "NONE" ? (
                        <Link href={reviewLinkForActionType(brf.id, recommendedAction.actionType)} className="text-blue-700 hover:underline">
                          {BRF_ACTION_TYPE_LABELS[recommendedAction.actionType]}
                        </Link>
                      ) : (
                        <span className="text-slate-500">{recommendedAction.label}</span>
                      )
                    ) : (
                      "–"
                    )}
                  </td>
                  <td className="min-w-[260px] px-3 py-2">
                    {!preview && <span className="text-xs text-slate-400">Ej körd ännu</span>}
                    {preview && (
                      <div>
                        <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS_STYLES[preview.status]}`}>
                          {STATUS_LABELS[preview.status]}
                        </span>
                        {preview.websiteSource && (
                          <p className="mt-0.5 text-[11px] text-slate-400">
                            Källa: {preview.websiteSource === "BRF_WEBSITE_FIELD" ? "Brf.website" : "Godkänd extern källa"}
                          </p>
                        )}
                        {preview.errorMessage && <p className="mt-0.5 text-[11px] text-red-600">{preview.errorMessage}</p>}
                        {preview.found.length > 0 && (
                          <div className="mt-1.5 space-y-1">
                            {preview.found.map((f) => (
                              <label key={f.url} className="flex items-start gap-1.5 text-[11px] text-slate-700">
                                <input
                                  type="checkbox"
                                  checked={selected.has(f.url)}
                                  disabled={f.alreadyCandidate}
                                  onChange={() => toggleSelected(brf.id, f.url)}
                                  className="mt-0.5 h-3.5 w-3.5"
                                />
                                <span>
                                  {f.title ?? f.url} {f.suggestedFiscalYear ? `(${f.suggestedFiscalYear})` : ""}
                                  {f.alreadyCandidate && <span className="text-slate-400"> — redan kandidat{f.alreadyImported ? " (importerad)" : ""}</span>}
                                  <br />
                                  <span className="text-slate-400">
                                    {f.sourceDomain} · identitet: {f.identityConfidence}
                                  </span>
                                </span>
                              </label>
                            ))}
                            {selected.size > 0 && confirmingBrfId !== brf.id && (
                              <button
                                onClick={() => setConfirmingBrfId(brf.id)}
                                className="mt-1 rounded-md bg-green-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-green-700"
                              >
                                Skapa dokumentkandidater ({selected.size})
                              </button>
                            )}
                            {confirmingBrfId === brf.id && (
                              <div className="mt-1.5 rounded-md border border-green-300 bg-green-50 p-2 text-[11px]">
                                <p className="font-medium text-green-900">
                                  Skapa {selected.size} dokumentkandidat{selected.size === 1 ? "" : "er"} för {brf.name}?
                                </p>
                                <p className="mt-0.5 text-green-800">Detta skapar ENDAST kandidater — ingen import, inget Document skapas.</p>
                                <div className="mt-1.5 flex gap-1.5">
                                  <button
                                    onClick={() => handleCreateCandidates(brf.id)}
                                    disabled={creatingBrfId === brf.id}
                                    className="rounded-md bg-green-600 px-2 py-1 font-medium text-white hover:bg-green-700 disabled:opacity-50"
                                  >
                                    {creatingBrfId === brf.id ? "Skapar…" : "Ja, skapa"}
                                  </button>
                                  <button
                                    onClick={() => setConfirmingBrfId(null)}
                                    disabled={creatingBrfId === brf.id}
                                    className="rounded-md border border-slate-300 bg-white px-2 py-1 text-slate-700 hover:bg-slate-50"
                                  >
                                    Avbryt
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                        {createResults[brf.id] && (
                          <p className="mt-1 text-[11px] text-slate-600">
                            {createResults[brf.id]}{" "}
                            <Link href={`/documents/inbox?brfId=${brf.id}`} className="text-blue-700 hover:underline">
                              Granska →
                            </Link>
                          </p>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
