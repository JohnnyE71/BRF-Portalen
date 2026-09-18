"use client";

import Link from "next/link";
import { Fragment, useEffect, useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";
import {
  ApiError,
  BoardCoverageDrillDownFilter,
  BrfBoardCoverageRow,
  BrfDocumentCoverageRow,
  BrfManagingAgentCoverageRow,
  DataCoverageSummary,
  DocumentCoverageDrillDownFilter,
  ManagementType,
  ManagingAgentCoverageDrillDownFilter,
  MunicipalityBoardCoverageSummary,
  MunicipalityCoverageSummary,
  MunicipalityManagingAgentCoverageSummary,
  fetchBoardCoverageDrillDown,
  fetchBoardCoverageSummaries,
  fetchDataCoverageSummary,
  fetchDocumentCoverageDrillDown,
  fetchManagingAgentCoverageDrillDown,
  fetchManagingAgentCoverageSummaries,
  fetchMunicipalityDocumentCoverage,
} from "@/lib/api";

/**
 * BRF-040A + BRF-043: "Datatäckning" - interaktiv drill-down ovanpå TRE
 * kategorier (Dokument/Styrelse & kontakt/Förvaltare). Översikten hämtar
 * ENDAST aggregerade counts (DEL 9) - en enskild BRF-lista hämtas FÖRST när
 * användaren expanderar en kommunrad, och bara för just den kommunen/
 * kategorin/filtret (ingen "hämta alla BRF:er och filtrera lokalt").
 *
 * BRF-043 DEL 7/11: flyttad hit från `/documents/coverage` (matchar det
 * redan existerande API-prefixet `/data-coverage/*` som fanns sedan
 * BRF-040A - en tidigare inkonsekvens mellan frontend-route och
 * API-prefix, nu åtgärdad). DEL 2 lade till de översta, kategori-
 * oberoende KPI-korten (`/data-coverage/summary`) ovanför kategorival­et.
 */

const PRIORITY_YEARS_FALLBACK = [2025, 2024, 2023, 2022];

type Category = "documents" | "board" | "managingAgents";

const BOARD_STATUS_OPTIONS: { value: BoardCoverageDrillDownFilter; label: string }[] = [
  { value: "all", label: "Alla" },
  { value: "hasBoardMember", label: "Med styrelse" },
  { value: "missingBoardMember", label: "Saknar styrelse" },
  { value: "hasChairperson", label: "Med ordförande" },
  { value: "missingChairperson", label: "Saknar ordförande" },
  { value: "hasEmail", label: "Med e-post" },
  { value: "missingEmail", label: "Utan e-post" },
  { value: "hasPhone", label: "Med telefon" },
  { value: "missingPhone", label: "Utan telefon" },
  { value: "missingAnyContact", label: "Saknar kontaktuppgifter" },
  { value: "hasBoardRoleContact", label: "Med rollbaserad kontakt (t.ex. styrelsen@)" },
  { value: "hasAnyContactReach", label: "Med kontaktväg till styrelsen" },
  { value: "missingAnyContactReach", label: "Saknar kontaktväg till styrelsen" },
];

const DOCUMENT_STATUS_OPTIONS: { value: DocumentCoverageDrillDownFilter; label: string }[] = [
  { value: "all", label: "Alla" },
  { value: "verified", label: "Med verifierad årsredovisning" },
  { value: "pendingOnly", label: "Pending endast" },
  { value: "missing", label: "Saknar årsredovisning" },
];

const MANAGING_AGENT_STATUS_OPTIONS: { value: ManagingAgentCoverageDrillDownFilter; label: string }[] = [
  { value: "all", label: "Alla" },
  { value: "applied", label: "Applicerad förvaltare" },
  { value: "findingNotYetApplied", label: "Fynd, ej applicerad" },
  { value: "noneIdentified", label: "Ingen förvaltare identifierad" },
];

// BRF-041B/043: samma svenska etiketter som review-UI:t redan använder
// (AnnualReportFindingsCard.tsx) - hålls medvetet i synk, aldrig en egen,
// avvikande översättning.
const MANAGEMENT_TYPE_LABELS: Record<ManagementType, string> = {
  ECONOMIC: "ekonomisk",
  TECHNICAL: "teknisk",
  BOTH: "ekonomisk & teknisk",
  UNKNOWN: "okänd typ",
};

const REVIEW_STATUS_LABELS: Record<string, string> = {
  UNVERIFIED: "Ogranskat",
  VERIFIED: "Godkänt",
  REJECTED: "Avvisat",
  CORRECTED: "Korrigerat",
  OUTDATED: "Inaktuellt",
};

function CoverageBar({ percent }: { percent: number }) {
  const clamped = Math.max(0, Math.min(100, percent));
  return (
    <div className="flex items-center gap-2">
      <div className="h-2 w-24 overflow-hidden rounded-full bg-slate-200">
        <div
          className="h-full rounded-full bg-emerald-600 transition-all duration-500 ease-out"
          style={{ width: `${clamped}%` }}
        />
      </div>
      <span className="text-xs font-medium text-slate-700">{percent.toLocaleString("sv-SE")}%</span>
    </div>
  );
}

function ExpandButton({ expanded, onClick }: { expanded: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={expanded}
      title={expanded ? "Dölj BRF-lista" : "Visa BRF-lista"}
      className="flex h-6 w-6 items-center justify-center rounded hover:bg-slate-100"
    >
      <ChevronDown
        className={`h-4 w-4 text-slate-500 transition-transform duration-150 ${expanded ? "" : "-rotate-90"}`}
        aria-hidden="true"
      />
    </button>
  );
}

function BoardBrfRow({ row }: { row: BrfBoardCoverageRow }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-3 py-2 last:border-0">
      <div>
        <p className="text-sm font-medium text-slate-900">{row.name}</p>
        <p className="text-xs text-slate-500">
          {row.chairpersonName ? `Ordförande: ${row.chairpersonName}` : "Ingen ordförande registrerad"}
          {" · "}
          E-post: {row.hasEmail ? "✓" : "–"} · Telefon: {row.hasPhone ? "✓" : "–"} · Rollbaserad kontakt:{" "}
          {row.hasBoardRoleContact ? "✓" : "–"}
          {" · "}
          Kontaktväg till styrelsen: {row.hasAnyContactReach ? "✓" : "–"}
        </p>
      </div>
      <Link href={`/brf/${row.id}`} className="text-xs font-medium text-blue-700 hover:underline">
        Öppna BRF →
      </Link>
    </li>
  );
}

function DocumentBrfRow({ row }: { row: BrfDocumentCoverageRow }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-3 py-2 last:border-0">
      <div>
        <p className="text-sm font-medium text-slate-900">{row.name}</p>
        <p className="text-xs text-slate-500">
          {row.byYear.map((y) => (
            <span key={y.fiscalYear} className="mr-2">
              {y.fiscalYear} {y.status === "IMPORTED" ? "✓" : y.status === "PENDING" ? "…" : "–"}
            </span>
          ))}
        </p>
      </div>
      <Link href={`/brf/${row.id}`} className="text-xs font-medium text-blue-700 hover:underline">
        Öppna BRF →
      </Link>
    </li>
  );
}

/**
 * BRF-043 DEL 8: kompakt radformat - "Applicerad: X" / "Dokumentfynd: Y (typ) · Status: Z"
 * per distinkt fynd, ALDRIG full finding-detalj (proveniens/utdrag hör
 * hemma på BRF-sidan, inte här).
 */
function ManagingAgentBrfRow({ row }: { row: BrfManagingAgentCoverageRow }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-3 py-2 last:border-0">
      <div>
        <p className="text-sm font-medium text-slate-900">{row.name}</p>
        <p className="text-xs text-slate-500">
          Applicerad: {row.appliedAgentName ?? "–"}
          {row.findings.length === 0 && " · Inget dokumentfynd"}
        </p>
        {row.findings.map((f, i) => (
          <p key={i} className="text-xs text-slate-500">
            Dokumentfynd: {f.normalizedName} ({MANAGEMENT_TYPE_LABELS[f.managementType]}) · Status:{" "}
            {REVIEW_STATUS_LABELS[f.verificationStatus] ?? f.verificationStatus}
          </p>
        ))}
      </div>
      <Link href={`/brf/${row.id}`} className="text-xs font-medium text-blue-700 hover:underline">
        Öppna BRF →
      </Link>
    </li>
  );
}

interface DrillDownState<T> {
  loading: boolean;
  error: string | null;
  rows: T[] | null;
}

function KpiCard({ label, value, tone = "slate", title }: { label: string; value: number; tone?: "slate" | "emerald" | "amber" | "blue" | "blue-light"; title?: string }) {
  const toneClass: Record<string, string> = {
    slate: "text-slate-900",
    emerald: "text-emerald-700",
    amber: "text-amber-600",
    blue: "text-blue-700",
    "blue-light": "text-blue-500",
  };
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm" title={title}>
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <p className={`mt-1 text-2xl font-semibold ${toneClass[tone]}`}>{value.toLocaleString("sv-SE")}</p>
    </div>
  );
}

export default function DataCoveragePage() {
  const [category, setCategory] = useState<Category>("documents");
  const [summary, setSummary] = useState<DataCoverageSummary | null>(null);
  const [documentSummaries, setDocumentSummaries] = useState<MunicipalityCoverageSummary[]>([]);
  const [boardSummaries, setBoardSummaries] = useState<MunicipalityBoardCoverageSummary[]>([]);
  const [managingAgentSummaries, setManagingAgentSummaries] = useState<MunicipalityManagingAgentCoverageSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [municipalityFilter, setMunicipalityFilter] = useState<string>("");
  const [documentStatus, setDocumentStatus] = useState<DocumentCoverageDrillDownFilter>("all");
  const [boardStatus, setBoardStatus] = useState<BoardCoverageDrillDownFilter>("all");
  const [managingAgentStatus, setManagingAgentStatus] = useState<ManagingAgentCoverageDrillDownFilter>("all");

  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [documentDrillDowns, setDocumentDrillDowns] = useState<Record<string, DrillDownState<BrfDocumentCoverageRow>>>({});
  const [boardDrillDowns, setBoardDrillDowns] = useState<Record<string, DrillDownState<BrfBoardCoverageRow>>>({});
  const [managingAgentDrillDowns, setManagingAgentDrillDowns] = useState<Record<string, DrillDownState<BrfManagingAgentCoverageRow>>>({});

  useEffect(() => {
    let cancelled = false;
    async function loadSummaries() {
      setLoading(true);
      setError(null);
      try {
        const [overview, docs, board, managingAgents] = await Promise.all([
          fetchDataCoverageSummary(),
          fetchMunicipalityDocumentCoverage(),
          fetchBoardCoverageSummaries(),
          fetchManagingAgentCoverageSummaries(),
        ]);
        if (cancelled) return;
        setSummary(overview);
        setDocumentSummaries(docs);
        setBoardSummaries(board);
        setManagingAgentSummaries(managingAgents);
      } catch (err) {
        if (!cancelled) setError(err instanceof ApiError ? err.message : "Kunde inte hämta datatäckningen.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    loadSummaries();
    return () => {
      cancelled = true;
    };
  }, []);

  // DEL 10/11: byte av kategori/filter kollapsar öppna rader - en redan
  // hämtad BRF-lista skulle annars tyst visa fel filters resultat.
  useEffect(() => {
    function resetDrillDowns() {
      setExpanded(new Set());
      setDocumentDrillDowns({});
      setBoardDrillDowns({});
      setManagingAgentDrillDowns({});
    }
    resetDrillDowns();
  }, [category, documentStatus, boardStatus, managingAgentStatus]);

  const priorityYears = documentSummaries[0]?.byYear.map((y) => y.fiscalYear) ?? PRIORITY_YEARS_FALLBACK;

  const visibleDocumentSummaries = useMemo(
    () => documentSummaries.filter((s) => !municipalityFilter || s.municipality === municipalityFilter),
    [documentSummaries, municipalityFilter],
  );
  const visibleBoardSummaries = useMemo(
    () => boardSummaries.filter((s) => !municipalityFilter || s.municipality === municipalityFilter),
    [boardSummaries, municipalityFilter],
  );
  const visibleManagingAgentSummaries = useMemo(
    () => managingAgentSummaries.filter((s) => !municipalityFilter || s.municipality === municipalityFilter),
    [managingAgentSummaries, municipalityFilter],
  );

  const allMunicipalities = useMemo(() => {
    const names = new Set<string>();
    for (const s of documentSummaries) names.add(s.municipality);
    for (const s of boardSummaries) names.add(s.municipality);
    for (const s of managingAgentSummaries) names.add(s.municipality);
    return [...names].sort((a, b) => a.localeCompare(b, "sv"));
  }, [documentSummaries, boardSummaries, managingAgentSummaries]);

  function toggleExpand(municipality: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(municipality)) {
        next.delete(municipality);
      } else {
        next.add(municipality);
        if (category === "documents" && !documentDrillDowns[municipality]) {
          loadDocumentDrillDown(municipality);
        }
        if (category === "board" && !boardDrillDowns[municipality]) {
          loadBoardDrillDown(municipality);
        }
        if (category === "managingAgents" && !managingAgentDrillDowns[municipality]) {
          loadManagingAgentDrillDown(municipality);
        }
      }
      return next;
    });
  }

  function loadDocumentDrillDown(municipality: string) {
    setDocumentDrillDowns((prev) => ({ ...prev, [municipality]: { loading: true, error: null, rows: null } }));
    fetchDocumentCoverageDrillDown(municipality, documentStatus)
      .then((rows) => {
        setDocumentDrillDowns((prev) => ({ ...prev, [municipality]: { loading: false, error: null, rows } }));
      })
      .catch((err) => {
        setDocumentDrillDowns((prev) => ({
          ...prev,
          [municipality]: {
            loading: false,
            error: err instanceof ApiError ? err.message : "Kunde inte hämta BRF-listan.",
            rows: null,
          },
        }));
      });
  }

  function loadBoardDrillDown(municipality: string) {
    setBoardDrillDowns((prev) => ({ ...prev, [municipality]: { loading: true, error: null, rows: null } }));
    fetchBoardCoverageDrillDown(municipality, boardStatus)
      .then((rows) => {
        setBoardDrillDowns((prev) => ({ ...prev, [municipality]: { loading: false, error: null, rows } }));
      })
      .catch((err) => {
        setBoardDrillDowns((prev) => ({
          ...prev,
          [municipality]: {
            loading: false,
            error: err instanceof ApiError ? err.message : "Kunde inte hämta BRF-listan.",
            rows: null,
          },
        }));
      });
  }

  function loadManagingAgentDrillDown(municipality: string) {
    setManagingAgentDrillDowns((prev) => ({ ...prev, [municipality]: { loading: true, error: null, rows: null } }));
    fetchManagingAgentCoverageDrillDown(municipality, managingAgentStatus)
      .then((rows) => {
        setManagingAgentDrillDowns((prev) => ({ ...prev, [municipality]: { loading: false, error: null, rows } }));
      })
      .catch((err) => {
        setManagingAgentDrillDowns((prev) => ({
          ...prev,
          [municipality]: {
            loading: false,
            error: err instanceof ApiError ? err.message : "Kunde inte hämta BRF-listan.",
            rows: null,
          },
        }));
      });
  }

  const documentTotals = useMemo(
    () =>
      visibleDocumentSummaries.reduce(
        (acc, s) => ({
          brfTotal: acc.brfTotal + s.brfTotal,
          verified: acc.verified + s.brfWithVerifiedAnnualReport,
          pendingOnly: acc.pendingOnly + s.brfWithPendingAnnualReportCandidateOnly,
          missing: acc.missing + s.brfMissingAnnualReportEntirely,
        }),
        { brfTotal: 0, verified: 0, pendingOnly: 0, missing: 0 },
      ),
    [visibleDocumentSummaries],
  );

  const boardTotals = useMemo(
    () =>
      visibleBoardSummaries.reduce(
        (acc, s) => ({
          brfTotal: acc.brfTotal + s.brfTotal,
          withChairperson: acc.withChairperson + s.brfWithChairperson,
          withEmail: acc.withEmail + s.brfWithEmail,
          uniqueEmails: acc.uniqueEmails + s.uniqueEmailCount,
          missingAnyContact: acc.missingAnyContact + s.brfMissingAnyContact,
          withContactReach: acc.withContactReach + s.brfWithAnyContactReach,
          missingContactReach: acc.missingContactReach + s.brfMissingAnyContactReach,
        }),
        {
          brfTotal: 0,
          withChairperson: 0,
          withEmail: 0,
          uniqueEmails: 0,
          missingAnyContact: 0,
          withContactReach: 0,
          missingContactReach: 0,
        },
      ),
    [visibleBoardSummaries],
  );

  const managingAgentTotals = useMemo(
    () =>
      visibleManagingAgentSummaries.reduce(
        (acc, s) => ({
          brfTotal: acc.brfTotal + s.brfTotal,
          applied: acc.applied + s.brfWithAppliedManagingAgent,
          findingNotYetApplied: acc.findingNotYetApplied + s.brfWithFindingNotYetApplied,
          noneIdentified: acc.noneIdentified + s.brfWithNoIdentifiedManagingAgent,
        }),
        { brfTotal: 0, applied: 0, findingNotYetApplied: 0, noneIdentified: 0 },
      ),
    [visibleManagingAgentSummaries],
  );

  const managingAgentDistribution = useMemo(() => {
    const totals: Record<string, number> = {};
    for (const s of visibleManagingAgentSummaries) {
      for (const [name, count] of Object.entries(s.appliedDistribution)) {
        totals[name] = (totals[name] ?? 0) + count;
      }
    }
    return totals;
  }, [visibleManagingAgentSummaries]);

  return (
    <div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Datatäckning</h1>
        <p className="mt-1 text-sm text-slate-500">
          Kommunvis översikt över datatäckning, med interaktiv drill-down till enskilda BRF:er. Klicka en kommunrad
          för att expandera dess BRF-lista - hämtas endast då, aldrig i förväg.
        </p>
      </header>

      {/* DEL 2: kategori-oberoende KPI-kort, alltid synliga oavsett vald flik. */}
      {summary && (
        <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
          <KpiCard label="Totalt antal BRF" value={summary.brfTotal} />
          <KpiCard label="BRF med årsredovisning" value={summary.documents.brfWithAnyAnnualReport} tone="emerald" />
          <KpiCard label="BRF utan årsredovisning" value={summary.documents.brfMissingAnnualReport} />
          <KpiCard label="BRF med ordförande" value={summary.board.brfWithChairperson} tone="emerald" />
          <KpiCard
            label="BRF med kontaktväg till styrelsen"
            value={summary.board.brfWithAnyContactReach}
            tone="emerald"
            title="BRF-047: personbunden e-post/telefon på en aktuell styrelsemedlem ELLER en rollbaserad kontakt (t.ex. styrelsen@brf.se) - aldrig enbart en allmän BRF_GENERAL-brevlåda."
          />
          <KpiCard
            label="Styrelseuppgifter identifierade i årsredovisningar"
            value={summary.annualReportBoardFindings.brfWithBoardFindings}
            tone="amber"
            title="BRF-044: antal BRF med minst ett styrelsefynd extraherat ur en årsredovisning (historiskt, dokumentbundet). SKILT från 'BRF med ordförande' ovan, som endast avser aktuell masterdata - dessa fynd har ännu inte granskats/applicerats som aktuell styrelse."
          />
          <KpiCard label="BRF med applicerad förvaltare" value={summary.managingAgents.brfWithAppliedManagingAgent} tone="emerald" />
          <KpiCard
            label="Fynd, ej applicerad förvaltare"
            value={summary.managingAgents.brfWithFindingNotYetApplied}
            tone="amber"
            title="BRF med minst ett förvaltarfynd som ännu inte har applicerats till Brf.managingAgentId."
          />
        </div>
      )}

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="flex rounded-lg border border-slate-300 bg-white p-0.5 text-sm">
          <button
            type="button"
            onClick={() => setCategory("documents")}
            className={`rounded-md px-3 py-1.5 font-medium ${category === "documents" ? "bg-blue-600 text-white" : "text-slate-600 hover:bg-slate-50"}`}
          >
            Dokument
          </button>
          <button
            type="button"
            onClick={() => setCategory("board")}
            className={`rounded-md px-3 py-1.5 font-medium ${category === "board" ? "bg-blue-600 text-white" : "text-slate-600 hover:bg-slate-50"}`}
          >
            Styrelse &amp; kontakt
          </button>
          <button
            type="button"
            onClick={() => setCategory("managingAgents")}
            className={`rounded-md px-3 py-1.5 font-medium ${category === "managingAgents" ? "bg-blue-600 text-white" : "text-slate-600 hover:bg-slate-50"}`}
          >
            Förvaltare
          </button>
        </div>

        <select
          value={municipalityFilter}
          onChange={(e) => setMunicipalityFilter(e.target.value)}
          className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-700"
        >
          <option value="">Alla kommuner</option>
          {allMunicipalities.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>

        {category === "documents" && (
          <select
            value={documentStatus}
            onChange={(e) => setDocumentStatus(e.target.value as DocumentCoverageDrillDownFilter)}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-700"
          >
            {DOCUMENT_STATUS_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        )}
        {category === "board" && (
          <select
            value={boardStatus}
            onChange={(e) => setBoardStatus(e.target.value as BoardCoverageDrillDownFilter)}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-700"
          >
            {BOARD_STATUS_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        )}
        {category === "managingAgents" && (
          <select
            value={managingAgentStatus}
            onChange={(e) => setManagingAgentStatus(e.target.value as ManagingAgentCoverageDrillDownFilter)}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-700"
          >
            {MANAGING_AGENT_STATUS_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        )}
      </div>

      {error && <p className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}

      {!error && !loading && category === "documents" && (
        <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">BRF totalt</p>
            <p className="mt-1 text-2xl font-semibold text-slate-900">{documentTotals.brfTotal}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Verifierad årsredovisning</p>
            <p className="mt-1 text-2xl font-semibold text-emerald-700">{documentTotals.verified}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Pending kandidat (endast)</p>
            <p className="mt-1 text-2xl font-semibold text-amber-600">{documentTotals.pendingOnly}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Saknar helt</p>
            <p className="mt-1 text-2xl font-semibold text-slate-500">{documentTotals.missing}</p>
          </div>
        </div>
      )}

      {!error && !loading && category === "board" && (
        <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-5">
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">BRF totalt</p>
            <p className="mt-1 text-2xl font-semibold text-slate-900">{boardTotals.brfTotal}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Med ordförande</p>
            <p className="mt-1 text-2xl font-semibold text-emerald-700">{boardTotals.withChairperson}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">BRF med e-post</p>
            <p className="mt-1 text-2xl font-semibold text-blue-700">{boardTotals.withEmail}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm" title="Skilt mått från BRF-täckningen - antal distinkta adresser, inte antal BRF:er.">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Unika e-postadresser</p>
            <p className="mt-1 text-2xl font-semibold text-blue-500">{boardTotals.uniqueEmails}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Saknar kontaktuppgifter</p>
            <p className="mt-1 text-2xl font-semibold text-slate-500">{boardTotals.missingAnyContact}</p>
          </div>
        </div>
      )}

      {!error && !loading && category === "managingAgents" && (
        <div className="mb-6">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">BRF totalt</p>
              <p className="mt-1 text-2xl font-semibold text-slate-900">{managingAgentTotals.brfTotal}</p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Applicerad förvaltare</p>
              <p className="mt-1 text-2xl font-semibold text-emerald-700">{managingAgentTotals.applied}</p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm" title="Har minst ett dokumentfynd, men fyndet har ännu inte applicerats till Brf.managingAgentId.">
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Fynd, ej applicerad</p>
              <p className="mt-1 text-2xl font-semibold text-amber-600">{managingAgentTotals.findingNotYetApplied}</p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Ingen förvaltare identifierad</p>
              <p className="mt-1 text-2xl font-semibold text-slate-500">{managingAgentTotals.noneIdentified}</p>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap gap-2 text-xs text-slate-600">
            <span className="font-medium text-slate-500">Fördelning (applicerad masterdata):</span>
            {Object.entries(managingAgentDistribution).length === 0 && <span className="text-slate-400">Ingen applicerad förvaltare ännu.</span>}
            {Object.entries(managingAgentDistribution).map(([name, count]) => (
              <span key={name} className="rounded-full bg-slate-100 px-2 py-0.5">
                {name}: {count}
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
        {category === "documents" && (
          <table className="w-full min-w-[1080px] text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="w-8 px-3 py-2" />
                <th className="px-3 py-2 font-medium">Kommun</th>
                <th className="px-3 py-2 text-right font-medium">BRF totalt</th>
                <th className="px-3 py-2 text-right font-medium">Verifierad</th>
                <th className="px-3 py-2 text-right font-medium">Pending (endast)</th>
                <th className="px-3 py-2 text-right font-medium">Saknar helt</th>
                <th className="px-3 py-2 font-medium">Täckningsgrad</th>
                {priorityYears.map((y) => (
                  <th key={y} className="px-3 py-2 text-right font-medium">
                    {y}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && (
                <tr>
                  <td colSpan={7 + priorityYears.length} className="px-4 py-8 text-center text-sm text-slate-500">
                    Laddar…
                  </td>
                </tr>
              )}
              {!loading && visibleDocumentSummaries.length === 0 && (
                <tr>
                  <td colSpan={7 + priorityYears.length} className="px-4 py-8 text-center text-sm text-slate-500">
                    Ingen data.
                  </td>
                </tr>
              )}
              {!loading &&
                visibleDocumentSummaries.map((s) => {
                  const isExpanded = expanded.has(s.municipality);
                  const drillDown = documentDrillDowns[s.municipality];
                  return (
                    <Fragment key={s.municipality}>
                      <tr className="hover:bg-slate-50">
                        <td className="px-3 py-2">
                          <ExpandButton expanded={isExpanded} onClick={() => toggleExpand(s.municipality)} />
                        </td>
                        <td className="px-3 py-2 font-medium text-slate-900">{s.municipality}</td>
                        <td className="px-3 py-2 text-right text-slate-600">{s.brfTotal}</td>
                        <td className="px-3 py-2 text-right font-medium text-emerald-700">{s.brfWithVerifiedAnnualReport}</td>
                        <td className="px-3 py-2 text-right text-amber-600">{s.brfWithPendingAnnualReportCandidateOnly}</td>
                        <td className="px-3 py-2 text-right text-slate-500">{s.brfMissingAnnualReportEntirely}</td>
                        <td className="px-3 py-2">
                          <CoverageBar percent={s.coveragePercent} />
                        </td>
                        {s.byYear.map((y) => (
                          <td key={y.fiscalYear} className="px-3 py-2 text-right text-xs text-slate-600">
                            {y.brfWithVerifiedDocument}
                            {y.brfWithPendingCandidateOnly > 0 && (
                              <span className="ml-1 text-amber-500">+{y.brfWithPendingCandidateOnly}</span>
                            )}
                          </td>
                        ))}
                      </tr>
                      {isExpanded && (
                        <tr>
                          <td colSpan={7 + priorityYears.length} className="bg-slate-50 px-3 py-2">
                            {(!drillDown || drillDown.loading) && (
                              <p className="px-3 py-3 text-sm text-slate-500">Laddar BRF-lista…</p>
                            )}
                            {drillDown?.error && (
                              <p className="px-3 py-3 text-sm text-red-600">{drillDown.error}</p>
                            )}
                            {drillDown?.rows && drillDown.rows.length === 0 && (
                              <p className="px-3 py-3 text-sm text-slate-500">Ingen BRF matchar filtret i {s.municipality}.</p>
                            )}
                            {drillDown?.rows && drillDown.rows.length > 0 && (
                              <ul className="rounded-lg border border-slate-200 bg-white">
                                {drillDown.rows.map((row) => (
                                  <DocumentBrfRow key={row.id} row={row} />
                                ))}
                              </ul>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
            </tbody>
          </table>
        )}
        {category === "board" && (
          <table className="w-full min-w-[1080px] text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="w-8 px-3 py-2" />
                <th className="px-3 py-2 font-medium">Kommun</th>
                <th className="px-3 py-2 text-right font-medium">BRF totalt</th>
                <th className="px-3 py-2 text-right font-medium">Med styrelse</th>
                <th className="px-3 py-2 text-right font-medium">Med ordförande</th>
                <th className="px-3 py-2 text-right font-medium">Med e-post</th>
                <th className="px-3 py-2 text-right font-medium">Unika e-post</th>
                <th className="px-3 py-2 text-right font-medium">Med telefon</th>
                <th className="px-3 py-2 text-right font-medium">Unika telefon</th>
                <th className="px-3 py-2 text-right font-medium">Saknar kontakt</th>
                <th className="px-3 py-2 text-right font-medium" title="Ordförande med både e-post och telefon">
                  Ordf. med kontakt
                </th>
                <th
                  className="px-3 py-2 text-right font-medium"
                  title="BRF-047: personbunden e-post/telefon på en aktuell styrelsemedlem ELLER en rollbaserad kontakt (t.ex. styrelsen@brf.se) - aldrig enbart en allmän brevlåda."
                >
                  Kontaktväg till styrelsen
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && (
                <tr>
                  <td colSpan={12} className="px-4 py-8 text-center text-sm text-slate-500">
                    Laddar…
                  </td>
                </tr>
              )}
              {!loading && visibleBoardSummaries.length === 0 && (
                <tr>
                  <td colSpan={12} className="px-4 py-8 text-center text-sm text-slate-500">
                    Ingen data.
                  </td>
                </tr>
              )}
              {!loading &&
                visibleBoardSummaries.map((s) => {
                  const isExpanded = expanded.has(s.municipality);
                  const drillDown = boardDrillDowns[s.municipality];
                  return (
                    <Fragment key={s.municipality}>
                      <tr className="hover:bg-slate-50">
                        <td className="px-3 py-2">
                          <ExpandButton expanded={isExpanded} onClick={() => toggleExpand(s.municipality)} />
                        </td>
                        <td className="px-3 py-2 font-medium text-slate-900">{s.municipality}</td>
                        <td className="px-3 py-2 text-right text-slate-600">{s.brfTotal}</td>
                        <td className="px-3 py-2 text-right text-slate-600">{s.brfWithBoardMember}</td>
                        <td className="px-3 py-2 text-right font-medium text-emerald-700">{s.brfWithChairperson}</td>
                        <td className="px-3 py-2 text-right text-blue-700">{s.brfWithEmail}</td>
                        <td className="px-3 py-2 text-right text-blue-500">{s.uniqueEmailCount}</td>
                        <td className="px-3 py-2 text-right text-blue-700">{s.brfWithPhone}</td>
                        <td className="px-3 py-2 text-right text-blue-500">{s.uniquePhoneCount}</td>
                        <td className="px-3 py-2 text-right text-slate-500">{s.brfMissingAnyContact}</td>
                        <td className="px-3 py-2 text-right text-slate-600">{s.chairpersonWithBoth}</td>
                        <td className="px-3 py-2 text-right font-medium text-emerald-700">{s.brfWithAnyContactReach}</td>
                      </tr>
                      {isExpanded && (
                        <tr>
                          <td colSpan={12} className="bg-slate-50 px-3 py-2">
                            {(!drillDown || drillDown.loading) && (
                              <p className="px-3 py-3 text-sm text-slate-500">Laddar BRF-lista…</p>
                            )}
                            {drillDown?.error && (
                              <p className="px-3 py-3 text-sm text-red-600">{drillDown.error}</p>
                            )}
                            {drillDown?.rows && drillDown.rows.length === 0 && (
                              <p className="px-3 py-3 text-sm text-slate-500">Ingen BRF matchar filtret i {s.municipality}.</p>
                            )}
                            {drillDown?.rows && drillDown.rows.length > 0 && (
                              <ul className="rounded-lg border border-slate-200 bg-white">
                                {drillDown.rows.map((row) => (
                                  <BoardBrfRow key={row.id} row={row} />
                                ))}
                              </ul>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
            </tbody>
          </table>
        )}
        {category === "managingAgents" && (
          <table className="w-full min-w-[900px] text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="w-8 px-3 py-2" />
                <th className="px-3 py-2 font-medium">Kommun</th>
                <th className="px-3 py-2 text-right font-medium">BRF totalt</th>
                <th className="px-3 py-2 text-right font-medium">Applicerad</th>
                <th className="px-3 py-2 text-right font-medium">Fynd (totalt)</th>
                <th className="px-3 py-2 text-right font-medium">Fynd, ej applicerad</th>
                <th className="px-3 py-2 text-right font-medium">Ingen förvaltare</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-sm text-slate-500">
                    Laddar…
                  </td>
                </tr>
              )}
              {!loading && visibleManagingAgentSummaries.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-sm text-slate-500">
                    Ingen data.
                  </td>
                </tr>
              )}
              {!loading &&
                visibleManagingAgentSummaries.map((s) => {
                  const isExpanded = expanded.has(s.municipality);
                  const drillDown = managingAgentDrillDowns[s.municipality];
                  return (
                    <Fragment key={s.municipality}>
                      <tr className="hover:bg-slate-50">
                        <td className="px-3 py-2">
                          <ExpandButton expanded={isExpanded} onClick={() => toggleExpand(s.municipality)} />
                        </td>
                        <td className="px-3 py-2 font-medium text-slate-900">{s.municipality}</td>
                        <td className="px-3 py-2 text-right text-slate-600">{s.brfTotal}</td>
                        <td className="px-3 py-2 text-right font-medium text-emerald-700">{s.brfWithAppliedManagingAgent}</td>
                        <td className="px-3 py-2 text-right text-slate-600">{s.brfWithAnyFinding}</td>
                        <td className="px-3 py-2 text-right text-amber-600">{s.brfWithFindingNotYetApplied}</td>
                        <td className="px-3 py-2 text-right text-slate-500">{s.brfWithNoIdentifiedManagingAgent}</td>
                      </tr>
                      {isExpanded && (
                        <tr>
                          <td colSpan={7} className="bg-slate-50 px-3 py-2">
                            {(!drillDown || drillDown.loading) && (
                              <p className="px-3 py-3 text-sm text-slate-500">Laddar BRF-lista…</p>
                            )}
                            {drillDown?.error && (
                              <p className="px-3 py-3 text-sm text-red-600">{drillDown.error}</p>
                            )}
                            {drillDown?.rows && drillDown.rows.length === 0 && (
                              <p className="px-3 py-3 text-sm text-slate-500">Ingen BRF matchar filtret i {s.municipality}.</p>
                            )}
                            {drillDown?.rows && drillDown.rows.length > 0 && (
                              <ul className="rounded-lg border border-slate-200 bg-white">
                                {drillDown.rows.map((row) => (
                                  <ManagingAgentBrfRow key={row.id} row={row} />
                                ))}
                              </ul>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
            </tbody>
          </table>
        )}
      </div>

      <p className="mt-3 text-xs text-slate-500">
        {category === "documents" &&
          "Siffror per år: verifierat antal, plus +N BRF med en väntande (PENDING) kandidat för det året som ännu inte är importerad."}
        {category === "board" &&
          "\"Med styrelse\"/\"Med ordförande\" avser den AKTUELLA styrelsen (inte historiska fynd från årsredovisningar). Unika e-post/telefon är ett skilt mått från BRF-täckningen - en och samma adress delad av flera BRF:er räknas bara en gång där."}
        {category === "managingAgents" &&
          "\"Applicerad\" = Brf.managingAgentId satt (säker masterdata). \"Fynd\" = ett dokumentfynd finns, oavsett granskningsstatus - ett ogranskat eller korrigerat men ej applicerat fynd visas ALDRIG som säker masterdata. Ett tekniskt förvaltarfynd kan aldrig bli applicerad masterdata (se BRF-041B), men räknas ändå som ett giltigt fynd."}
      </p>
    </div>
  );
}
