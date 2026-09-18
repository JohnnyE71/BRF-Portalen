"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import {
  ApiError,
  ScbCandidateGenerationRun,
  ScbCoverageDetail,
  ScbCoverageRecord,
  ScbCoverageRecordStatus,
  ScbCoverageStatus,
  ScbCoverageSummary,
  ScbAnalyzedCoverage,
  checkScbDiscrepancy,
  createScbCandidatesFromMissing,
  fetchScbCoverageDetail,
  fetchScbCoverageSummaries,
  fetchScbDiscoveryRun,
  fetchScbAnalyzedCoverage,
  fetchScbPreviewRun,
  startScbPreview,
} from "@/lib/api";

/**
 * BRF-023C/023C2: administrativ populationsöversikt/täckningsgrad - rent
 * observability. Ingen knapp här kan starta en preview/discovery/
 * kandidatgenerering/promotion (DEL 24) - allt är read-only, byggt
 * ovanpå redan persisterad SCB-data (se scb-coverage.service.ts). Den
 * ENDA muterande handlingen på sidan är den explicita "Kontrollera mot
 * SCB"-knappen (BRF-023C2 DEL 8) - kräver ett aktivt klick, rör ALDRIG
 * Brf/BrfCandidate, skriver ENDAST en ny avvikelseevidens-rad.
 */

function formatCheckedAt(value: string | null): string {
  if (!value) return "aldrig kontrollerad";
  return new Date(value).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" });
}

const STATUS_LABELS: Record<ScbCoverageStatus, string> = {
  COUNT_ONLY: "Endast antal (ej analyserad)",
  ANALYZED: "Analyserad",
  STALE: "Analyserad (inaktuell)",
  ERROR: "Senaste analys misslyckades",
};

const STATUS_BADGE_STYLES: Record<ScbCoverageStatus, string> = {
  COUNT_ONLY: "bg-slate-100 text-slate-600",
  ANALYZED: "bg-green-100 text-green-700",
  STALE: "bg-amber-100 text-amber-700",
  ERROR: "bg-red-100 text-red-700",
};

const RECORD_STATUS_LABELS: Record<ScbCoverageRecordStatus, string> = {
  REGISTERED_BRF: "Registrerad BRF",
  KNOWN_CANDIDATE: "Kandidat",
  MISSING: "Saknas",
  IDENTITY_CONFLICT: "Konflikt",
  INVALID_ORG_NUMBER: "Ogiltigt org.nr",
};

const RECORD_STATUS_BADGE_STYLES: Record<ScbCoverageRecordStatus, string> = {
  REGISTERED_BRF: "bg-green-100 text-green-700",
  KNOWN_CANDIDATE: "bg-blue-100 text-blue-700",
  MISSING: "bg-slate-100 text-slate-600",
  IDENTITY_CONFLICT: "bg-amber-100 text-amber-700",
  INVALID_ORG_NUMBER: "bg-red-100 text-red-700",
};

type RecordFilter = "ALL" | ScbCoverageRecordStatus | "PORTAL_ONLY" | "CANDIDATE_ONLY";

function formatPercent(value: number | null): string {
  if (value === null) return "–";
  return `${value.toLocaleString("sv-SE", { maximumFractionDigits: 1 })} %`;
}

function formatDateTime(value: string | null): string {
  if (!value) return "–";
  return new Date(value).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" });
}

/** DEL 12: enkel, ej fabricerad täckningsbar - avrundad presentation, exakt numeriskt värde i API. */
function CoverageBar({ percent }: { percent: number | null }) {
  if (percent === null) {
    return <span className="text-xs text-slate-400">Ej analyserad</span>;
  }
  const clamped = Math.max(0, Math.min(100, percent));
  return (
    <div className="flex items-center gap-2">
      <div className="h-2 w-28 overflow-hidden rounded-full bg-slate-200">
        <div
          className="h-full rounded-full bg-blue-600 transition-all duration-500 ease-out"
          style={{ width: `${clamped}%` }}
        />
      </div>
      <span className="text-xs font-medium text-slate-700">{formatPercent(percent)}</span>
    </div>
  );
}

export default function ScbPopulationCoveragePage() {
  const [summaries, setSummaries] = useState<ScbCoverageSummary[]>([]);
  const [summariesLoading, setSummariesLoading] = useState(true);
  const [summariesError, setSummariesError] = useState<string | null>(null);

  const [global, setGlobal] = useState<ScbAnalyzedCoverage | null>(null);

  const [selectedCode, setSelectedCode] = useState<string | null>(null);
  const [detail, setDetail] = useState<ScbCoverageDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [recordFilter, setRecordFilter] = useState<RecordFilter>("ALL");
  const [search, setSearch] = useState("");

  // BRF-023C2 DEL 8: spårar VILKET org.nr som just nu kontrolleras (inte
  // bara en global boolean) - flera rader kan visas samtidigt, bara en i
  // taget ska visa "Kontrollerar…". `detailRefreshToken` triggar en ny,
  // read-only hämtning av kommundetaljen efter en lyckad kontroll (samma
  // "token ökar → effekt kör om"-mönster som resten av appen).
  const [checkingOrgNumber, setCheckingOrgNumber] = useState<string | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [detailRefreshToken, setDetailRefreshToken] = useState(0);

  // BRF-024A DEL 9/10/22: explicit urval av MISSING-organisationsnummer -
  // ingen default "alla valda". `confirmingCandidates` kräver ett andra
  // klick (samma tvåstegs-bekräftelsemönster som resten av appen).
  const [selectedMissing, setSelectedMissing] = useState<Set<string>>(new Set());
  const [confirmingCandidates, setConfirmingCandidates] = useState(false);
  const [creatingCandidates, setCreatingCandidates] = useState(false);
  const [candidateCreationError, setCandidateCreationError] = useState<string | null>(null);
  const [candidateCreationRun, setCandidateCreationRun] = useState<ScbCandidateGenerationRun | null>(null);
  // BRF-024B DEL 15/16: täckningen är en ögonblicksbild av senaste PREVIEW-
  // körningen (BRF-024A:s kända begränsning) - en ny, read-only preview
  // körs AUTOMATISKT efter en lyckad kandidatgenerering så att
  // existingCandidate/missing/knownCoverage aldrig visas synbart gamla.
  const [refreshingCoverage, setRefreshingCoverage] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function run() {
      setSummariesLoading(true);
      try {
        const [res, globalRes] = await Promise.all([fetchScbCoverageSummaries(), fetchScbAnalyzedCoverage()]);
        if (!cancelled) {
          setSummaries(res);
          setGlobal(globalRes);
        }
      } catch (err) {
        if (!cancelled) setSummariesError(err instanceof ApiError ? err.message : "Kunde inte hämta populationsöversikt.");
      } finally {
        if (!cancelled) setSummariesLoading(false);
      }
    }
    run();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function run() {
      if (!selectedCode) {
        setDetail(null);
        return;
      }
      setDetailLoading(true);
      setDetailError(null);
      setRecordFilter("ALL");
      setSearch("");
      try {
        const res = await fetchScbCoverageDetail(selectedCode);
        if (!cancelled) setDetail(res);
      } catch (err) {
        if (!cancelled) setDetailError(err instanceof ApiError ? err.message : "Kunde inte hämta kommundetalj.");
      } finally {
        if (!cancelled) setDetailLoading(false);
      }
    }
    run();
    return () => {
      cancelled = true;
    };
  }, [selectedCode, detailRefreshToken]);

  // BRF-023C2 DEL 8: den explicita, mänskligt utlösta kontrollen - kräver
  // ett aktivt klick (aldrig triggad av sidvisning/useEffect ovan, DEL 6).
  async function handleCheckDiscrepancy(organisationNumber: string) {
    if (!selectedCode) return;
    setCheckingOrgNumber(organisationNumber);
    setCheckError(null);
    try {
      await checkScbDiscrepancy(selectedCode, organisationNumber);
      setDetailRefreshToken((t) => t + 1);
    } catch (err) {
      setCheckError(err instanceof ApiError ? err.message : "Kontrollen mot SCB misslyckades.");
    } finally {
      setCheckingOrgNumber(null);
    }
  }

  function toggleMissingSelection(organisationNumber: string) {
    setSelectedMissing((prev) => {
      const next = new Set(prev);
      if (next.has(organisationNumber)) next.delete(organisationNumber);
      else next.add(organisationNumber);
      return next;
    });
    setConfirmingCandidates(false);
    setCandidateCreationRun(null);
  }

  // BRF-024A DEL 10/11/22: explicit, tvåstegsbekräftad kandidatgenerering -
  // skapar ALDRIG en BrfCandidate direkt vid klick, ALDRIG en Brf. Pollar
  // den nya körningen till COMPLETED/FAILED och visar Bolagsverket-
  // resultatet, sedan uppdateras kommundetaljen (samma "token ökar → effekt
  // kör om"-mönster som DEL 8-kontrollen ovan).
  async function handleCreateCandidates() {
    if (!detail || selectedMissing.size === 0) return;
    setCreatingCandidates(true);
    setCandidateCreationError(null);
    try {
      const { runId } = await createScbCandidatesFromMissing(detail.runId, [...selectedMissing]);
      let run = await fetchScbDiscoveryRun(runId);
      const deadline = Date.now() + 30000;
      while (run.status === "PENDING" || run.status === "RUNNING") {
        if (Date.now() > deadline) break;
        await new Promise((resolve) => setTimeout(resolve, 400));
        run = await fetchScbDiscoveryRun(runId);
      }
      setCandidateCreationRun(run);
      setSelectedMissing(new Set());
      setConfirmingCandidates(false);

      // BRF-024B DEL 16: kandidatgenereringen skrev till en DISCOVERY-
      // körning, men täckningen (getDetail()) läser uteslutande senaste
      // PREVIEW-körningen - en ny, read-only preview krävs för att
      // existingCandidate/missing/knownCoverage ska reflektera de nya
      // kandidaterna. Körs automatiskt - användaren ska aldrig behöva
      // förstå detta själv för att se korrekta siffror.
      if (run.status === "COMPLETED" && detail?.municipalityName) {
        setRefreshingCoverage(true);
        try {
          const preview = await startScbPreview(detail.municipalityName);
          let previewRun = await fetchScbPreviewRun(preview.id);
          const previewDeadline = Date.now() + 30000;
          while (previewRun.status === "PENDING" || previewRun.status === "RUNNING") {
            if (Date.now() > previewDeadline) break;
            await new Promise((resolve) => setTimeout(resolve, 400));
            previewRun = await fetchScbPreviewRun(preview.id);
          }
        } catch {
          // DEL 18: en misslyckad refresh döljer ALDRIG att kandidaterna
          // faktiskt skapades - detailRefreshToken körs ändå nedan och
          // visar hellre den gamla (men korrekta) täckningen än ett fel.
        } finally {
          setRefreshingCoverage(false);
        }
      }
      setDetailRefreshToken((t) => t + 1);
    } catch (err) {
      setCandidateCreationError(err instanceof ApiError ? err.message : "Kandidatgenereringen misslyckades.");
    } finally {
      setCreatingCandidates(false);
    }
  }

  const filteredRecords = useMemo(() => {
    if (!detail) return [] as Array<ScbCoverageRecord & { kind: "record" }>;
    const term = search.trim().toLocaleLowerCase("sv-SE");
    return detail.records
      .map((r) => ({ ...r, kind: "record" as const }))
      .filter((r) => recordFilter === "ALL" || recordFilter === r.status)
      .filter(
        (r) =>
          !term ||
          (r.officialName ?? "").toLocaleLowerCase("sv-SE").includes(term) ||
          (r.organisationNumber ?? "").includes(term),
      );
  }, [detail, recordFilter, search]);

  const filteredPortalOnly = useMemo(() => {
    if (!detail) return [];
    if (recordFilter !== "ALL" && recordFilter !== "PORTAL_ONLY") return [];
    const term = search.trim().toLocaleLowerCase("sv-SE");
    return detail.portalOnly.filter(
      (r) => !term || r.name.toLocaleLowerCase("sv-SE").includes(term) || (r.organisationNumber ?? "").includes(term),
    );
  }, [detail, recordFilter, search]);

  const filteredCandidateOnly = useMemo(() => {
    if (!detail) return [];
    if (recordFilter !== "ALL" && recordFilter !== "CANDIDATE_ONLY") return [];
    const term = search.trim().toLocaleLowerCase("sv-SE");
    return detail.candidateOnly.filter(
      (r) => !term || r.name.toLocaleLowerCase("sv-SE").includes(term) || (r.organisationNumber ?? "").includes(term),
    );
  }, [detail, recordFilter, search]);

  return (
    <div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8">
      <Link href="/" className="mb-4 inline-block text-sm text-blue-600 hover:underline">
        ← Tillbaka till översikt
      </Link>

      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">BRF-population &amp; täckning</h1>
        <p className="mt-1 text-sm text-slate-500">
          Hur stor del av SCB:s officiella BRF-population per kommun känner BRF-Portalen till? Rent observability -
          skapar aldrig en BRF, kandidat eller körning härifrån.
        </p>
        <p className="mt-2 text-xs text-slate-400">
          SCB:s officiella population är ALDRIG detsamma som antal BRF:er med kommunfält = X i portalen - täljaren
          bygger alltid på organisationsnummer som faktiskt finns i den aktuella SCB-populationen. SCB:s population
          använder dessutom egna statuskriterier (Företagsstatus/Registreringsstatus hos Skatteverket) - en SNÄVARE
          aktivitetsdefinition än Bolagsverkets. En BRF kan vara helt legitim och Bolagsverket-registrerad utan att
          ingå i SCB:s referenspopulation, vilket i vissa kommuner kan ge en täckning över 100 % (se BRF-080/BRF-081).
        </p>
        <Link
          href="/brfs/population/contacts"
          className="mt-3 inline-block text-sm text-blue-600 hover:underline"
        >
          SCB kontaktuppgifter (telefon/e-post) →
        </Link>
      </header>

      {global && (
        <div className="mb-6 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="mb-3 text-sm font-semibold text-slate-700">Täckning bland analyserade kommuner</h2>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <div>
              <p className="text-xs text-slate-500">Kommuner analyserade</p>
              <p className="text-xl font-semibold text-slate-900">{global.analyzedMunicipalities}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Officiell population</p>
              <p className="text-xl font-semibold text-slate-900">{global.officialPopulationSum.toLocaleString("sv-SE")}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Kända i portalen</p>
              <p className="text-xl font-semibold text-green-700">{global.knownTotalSum.toLocaleString("sv-SE")}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Täckning mot SCB-referens</p>
              <p className="text-xl font-semibold text-slate-900">{formatPercent(global.coveragePercent)}</p>
            </div>
          </div>
          <p className="mt-2 text-[11px] text-slate-400">
            Beräknat som SUM(kända)/SUM(officiell population) över analyserade kommuner - inte medelvärdet av
            kommunernas procenttal.
          </p>
        </div>
      )}

      <div className="mb-6 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="mb-3 text-sm font-semibold text-slate-700">Kommuner</h2>
        {summariesError && <p className="mb-3 text-sm text-red-600">{summariesError}</p>}
        {summariesLoading && <p className="text-sm text-slate-500">Laddar…</p>}
        {!summariesLoading && summaries.length === 0 && (
          <p className="text-sm text-slate-400">Ingen SCB-populationsdata finns ännu för någon kommun.</p>
        )}
        {!summariesLoading && summaries.length > 0 && (
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="py-1.5 pr-3 font-medium">Kommun</th>
                <th className="py-1.5 pr-3 font-medium">SCB-population</th>
                <th className="py-1.5 pr-3 font-medium">BRF:er</th>
                <th className="py-1.5 pr-3 font-medium">Kandidater</th>
                <th className="py-1.5 pr-3 font-medium">Kända totalt</th>
                <th className="py-1.5 pr-3 font-medium">Saknas</th>
                <th className="py-1.5 pr-3 font-medium">Täckning (kända i portalen)</th>
                <th className="py-1.5 pr-3 font-medium">Status</th>
                <th className="py-1.5 pr-3 font-medium">Senast hämtad</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {summaries.map((s) => (
                <tr
                  key={s.municipalityCode}
                  onClick={() => setSelectedCode(s.municipalityCode)}
                  className={`cursor-pointer hover:bg-slate-50 ${selectedCode === s.municipalityCode ? "bg-blue-50" : ""}`}
                >
                  <td className="py-1.5 pr-3 font-medium text-blue-700">{s.municipalityName}</td>
                  <td className="py-1.5 pr-3 text-slate-600">{s.populationTotal.toLocaleString("sv-SE")}</td>
                  <td className="py-1.5 pr-3 text-slate-600">{s.registeredBrfCount}</td>
                  <td className="py-1.5 pr-3 text-slate-600">{s.candidateCount}</td>
                  <td className="py-1.5 pr-3 text-slate-600">{s.knownTotal}</td>
                  <td className="py-1.5 pr-3 text-slate-600">{s.missingCount}</td>
                  <td className="py-1.5 pr-3">
                    <CoverageBar percent={s.knownCoveragePercent} />
                  </td>
                  <td className="py-1.5 pr-3">
                    <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_BADGE_STYLES[s.status]}`}>
                      {STATUS_LABELS[s.status]}
                    </span>
                  </td>
                  <td className="py-1.5 pr-3 whitespace-nowrap text-xs text-slate-500">{formatDateTime(s.fetchedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {selectedCode && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          {detailLoading && <p className="text-sm text-slate-500">Laddar kommundetalj…</p>}
          {detailError && <p className="text-sm text-red-600">{detailError}</p>}
          {detail && !detailLoading && (
            <>
              <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-lg font-semibold text-slate-900">{detail.municipalityName}</h2>
                  <p className="text-xs text-slate-500">
                    Källa: SCB Företagsregister · hämtad {formatDateTime(detail.fetchedAt)}
                  </p>
                  {detail.svenskBrfObserved !== null && (
                    <p className="mt-1 text-xs text-amber-700">
                      SvenskBRF observerade: {detail.svenskBrfObserved} (kompletterande katalogkälla - blandas
                      aldrig med SCB:s officiella population).
                    </p>
                  )}
                </div>
                <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_BADGE_STYLES[detail.status]}`}>
                  {STATUS_LABELS[detail.status]}
                </span>
              </div>

              <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
                <div>
                  <p className="text-xs text-slate-500">Officiell population</p>
                  <p className="text-lg font-semibold text-slate-900">{detail.populationTotal}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Registrerade BRF</p>
                  <p className="text-lg font-semibold text-green-700">{detail.registeredBrfCount}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Kandidater</p>
                  <p className="text-lg font-semibold text-blue-700">{detail.candidateCount}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Saknas</p>
                  <p className="text-lg font-semibold text-slate-900">{detail.missingCount}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Portal-only</p>
                  <p className="text-lg font-semibold text-amber-700">{detail.portalOnly.length}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Candidate-only</p>
                  <p className="text-lg font-semibold text-amber-700">{detail.candidateOnly.length}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Konflikter</p>
                  <p className="text-lg font-semibold text-red-700">{detail.identityConflictCount}</p>
                </div>
              </div>

              <div className="mb-3 flex flex-wrap items-center gap-2">
                {(
                  [
                    ["ALL", "Alla"],
                    ["REGISTERED_BRF", "BRF"],
                    ["KNOWN_CANDIDATE", "Kandidat"],
                    ["MISSING", "Saknas"],
                    ["IDENTITY_CONFLICT", "Konflikt"],
                    ["PORTAL_ONLY", "Portal-only"],
                    ["CANDIDATE_ONLY", "Candidate-only"],
                  ] as Array<[RecordFilter, string]>
                ).map(([value, label]) => (
                  <button
                    key={value}
                    onClick={() => setRecordFilter(value)}
                    className={`rounded-full border px-2.5 py-1 text-xs font-medium ${
                      recordFilter === value
                        ? "border-blue-300 bg-blue-50 text-blue-700"
                        : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    {label}
                  </button>
                ))}
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Sök namn eller org.nr…"
                  className="ml-auto rounded-md border border-slate-300 px-2 py-1 text-xs"
                />
              </div>
              {checkError && <p className="mb-2 text-xs text-red-600">{checkError}</p>}

              {selectedMissing.size > 0 && (
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-blue-200 bg-blue-50 px-3 py-2">
                  {!confirmingCandidates ? (
                    <>
                      <span className="text-xs text-blue-800">{selectedMissing.size} saknad(e) BRF markerade.</span>
                      <button
                        onClick={() => setConfirmingCandidates(true)}
                        className="rounded-md bg-blue-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-blue-700"
                      >
                        Skapa kandidater från SCB
                      </button>
                    </>
                  ) : (
                    <>
                      <span className="text-xs text-blue-900">
                        Du är på väg att skapa {selectedMissing.size} BRF-kandidater från SCB Företagsregister i{" "}
                        {detail?.municipalityName}. Bolagsverket-verifiering körs för varje kandidat. Ingen BRF
                        skapas.
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          onClick={handleCreateCandidates}
                          disabled={creatingCandidates}
                          className="rounded-md bg-blue-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                        >
                          {creatingCandidates ? "Skapar…" : "Ja, skapa kandidater"}
                        </button>
                        <button
                          onClick={() => setConfirmingCandidates(false)}
                          disabled={creatingCandidates}
                          className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50"
                        >
                          Avbryt
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}
              {candidateCreationError && <p className="mb-2 text-xs text-red-600">{candidateCreationError}</p>}
              {candidateCreationRun && (
                <div className="mb-3 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
                  <span className="font-medium">
                    Kandidatgenerering {candidateCreationRun.status === "COMPLETED" ? "klar" : candidateCreationRun.status}:
                  </span>{" "}
                  {candidateCreationRun.candidatesCreated} kandidat(er) skapade av {candidateCreationRun.newCandidates} nya.
                  Bolagsverket: {candidateCreationRun.verifiedBrf} VERIFIED_BRF, {candidateCreationRun.notBrf} NOT_BRF,{" "}
                  {candidateCreationRun.notFound} NOT_FOUND, {candidateCreationRun.lookupErrors} LOOKUP_ERROR.
                  {candidateCreationRun.existingCandidates > 0 && (
                    <> {candidateCreationRun.existingCandidates} redan kandidat sedan tidigare (ingen dubblett skapad).</>
                  )}
                  {candidateCreationRun.errorMessage && <span className="text-red-600"> {candidateCreationRun.errorMessage}</span>}
                </div>
              )}
              {/* BRF-024B DEL 15/16: automatisk, read-only täcknings-refresh
                  efter en lyckad kandidatgenerering - visar att siffrorna
                  precis uppdateras, inte att något muterande pågår. */}
              {refreshingCoverage && (
                <p className="mb-3 text-xs text-slate-500">Uppdaterar täckningsgrad…</p>
              )}

              <div className="max-h-96 overflow-y-auto rounded-md border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="px-2 py-1.5 font-medium">Välj</th>
                      <th className="px-2 py-1.5 font-medium">Namn</th>
                      <th className="px-2 py-1.5 font-medium">Org.nr</th>
                      <th className="px-2 py-1.5 font-medium">Status</th>
                      <th className="px-2 py-1.5 font-medium">Orsak / länk</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredRecords.map((r) => (
                      <tr key={`rec-${r.organisationNumber ?? r.officialName}`}>
                        <td className="px-2 py-1">
                          {/* DEL 9: explicit urval - INGEN default "alla valda". Endast MISSING med ett giltigt org.nr kan väljas. */}
                          {r.status === "MISSING" && r.organisationNumber && (
                            <input
                              type="checkbox"
                              checked={selectedMissing.has(r.organisationNumber)}
                              onChange={() => toggleMissingSelection(r.organisationNumber as string)}
                              aria-label={`Välj ${r.officialName ?? r.organisationNumber} för kandidatgenerering`}
                            />
                          )}
                        </td>
                        <td className="px-2 py-1 text-slate-800">
                          {r.officialName ?? "–"}
                          {r.status === "MISSING" && (
                            <div className="mt-0.5 text-[10px] text-slate-400">
                              {/* DEL 8: rik SCB-metadata - "Ej ännu i BRF-Portalen". */}
                              Ej ännu i BRF-Portalen
                              {r.sourceStatus ? ` · ${r.sourceStatus}` : ""}
                              {r.postalCode || r.city ? ` · ${[r.postalCode, r.city].filter(Boolean).join(" ")}` : ""}
                              {r.registrationDate ? ` · reg. ${new Date(r.registrationDate).toLocaleDateString("sv-SE")}` : ""}
                            </div>
                          )}
                          {r.status === "KNOWN_CANDIDATE" && r.municipalityMismatch && (
                            <div className="mt-0.5 text-[10px] text-amber-700">
                              {/* DEL 17: flaggar, ändrar aldrig automatiskt. */}
                              Portalens kommun: {r.candidateMunicipality} · SCB säteskommun: {r.municipalityAtSource}
                            </div>
                          )}
                        </td>
                        <td className="px-2 py-1 text-slate-600">{r.organisationNumber ?? "–"}</td>
                        <td className="px-2 py-1">
                          <span className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-medium ${RECORD_STATUS_BADGE_STYLES[r.status]}`}>
                            {RECORD_STATUS_LABELS[r.status]}
                          </span>
                        </td>
                        <td className="px-2 py-1">
                          {/* DEL 15/18/19: REGISTERED_BRF länkar till /brfs/:id ("Finns redan som BRF"), KNOWN_CANDIDATE till kandidatvyn ("Finns som kandidat"), MISSING väljs via kryssrutan till vänster - ALDRIG en mutation härifrån utom den explicita batch-knappen ovan. */}
                          {r.status === "REGISTERED_BRF" && r.brfId && (
                            <Link href={`/brf/${r.brfId}`} className="text-blue-600 hover:underline">
                              Finns redan som BRF →
                            </Link>
                          )}
                          {r.status === "KNOWN_CANDIDATE" && r.candidateId && (
                            <Link href={`/brfs/candidates?municipality=${encodeURIComponent(detail.municipalityName)}`} className="text-blue-600 hover:underline">
                              Finns som kandidat →
                            </Link>
                          )}
                          {r.status === "MISSING" && (
                            <Link href="/brfs/discovery/scb" className="text-slate-500 hover:underline">
                              Öppna i Leta upp &amp; lägg till BRF:er →
                            </Link>
                          )}
                        </td>
                      </tr>
                    ))}
                    {filteredPortalOnly.map((p) => (
                      <tr key={`portal-${p.brfId}`}>
                        <td className="px-2 py-1"></td>
                        <td className="px-2 py-1 text-slate-800">{p.name}</td>
                        <td className="px-2 py-1 text-slate-600">{p.organisationNumber ?? "–"}</td>
                        <td className="px-2 py-1">
                          <span className="inline-block rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-700">
                            Portal-only
                          </span>
                        </td>
                        <td className="px-2 py-1 text-slate-500">
                          {/* BRF-023C2 DEL 9: Avvikelseorsak/Detalj/Källa/Kontrollerad separat - ALDRIG en inferens presenterad som fakta. */}
                          <div className="mb-1">
                            <span className="font-medium text-slate-700">Avvikelseorsak: </span>
                            {p.discrepancy.reason}
                          </div>
                          {p.discrepancy.detail && <div className="mb-1 text-slate-500">Detalj: {p.discrepancy.detail}</div>}
                          {p.discrepancy.source && (
                            <div className="mb-1 text-[11px] text-slate-400">
                              Källa: {p.discrepancy.source} · Kontrollerad: {formatCheckedAt(p.discrepancy.checkedAt)}
                            </div>
                          )}
                          <div className="flex items-center gap-2">
                            <button
                              onClick={() => p.organisationNumber && handleCheckDiscrepancy(p.organisationNumber)}
                              disabled={!p.organisationNumber || checkingOrgNumber === p.organisationNumber}
                              className="rounded-full border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                            >
                              {checkingOrgNumber === p.organisationNumber ? "Kontrollerar…" : "Kontrollera mot SCB"}
                            </button>
                            <Link href={`/brf/${p.brfId}`} className="text-blue-600 hover:underline">
                              Visa BRF →
                            </Link>
                          </div>
                        </td>
                      </tr>
                    ))}
                    {filteredCandidateOnly.map((c) => (
                      <tr key={`cand-${c.candidateId}`}>
                        <td className="px-2 py-1"></td>
                        <td className="px-2 py-1 text-slate-800">{c.name}</td>
                        <td className="px-2 py-1 text-slate-600">{c.organisationNumber ?? "–"}</td>
                        <td className="px-2 py-1">
                          <span className="inline-block rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-700">
                            Candidate-only
                          </span>
                        </td>
                        <td className="px-2 py-1 text-slate-500">
                          <div className="mb-1">
                            <span className="font-medium text-slate-700">Avvikelseorsak: </span>
                            {c.discrepancy.reason}
                          </div>
                          {c.discrepancy.detail && <div className="mb-1 text-slate-500">Detalj: {c.discrepancy.detail}</div>}
                          {c.discrepancy.source && (
                            <div className="mb-1 text-[11px] text-slate-400">
                              Källa: {c.discrepancy.source} · Kontrollerad: {formatCheckedAt(c.discrepancy.checkedAt)}
                            </div>
                          )}
                          <div className="flex items-center gap-2">
                            <button
                              onClick={() => c.organisationNumber && handleCheckDiscrepancy(c.organisationNumber)}
                              disabled={!c.organisationNumber || checkingOrgNumber === c.organisationNumber}
                              className="rounded-full border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                            >
                              {checkingOrgNumber === c.organisationNumber ? "Kontrollerar…" : "Kontrollera mot SCB"}
                            </button>
                            <Link href={`/brfs/candidates?municipality=${encodeURIComponent(detail.municipalityName)}`} className="text-blue-600 hover:underline">
                              Visa kandidat →
                            </Link>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
