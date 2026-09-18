"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import {
  ApiError,
  BRF_ACTION_TYPE_LABELS,
  COMPLETENESS_STATUS_LABELS,
  COMPLETENESS_STEP_LABELS,
  CompletenessStep,
  DashboardOverview,
  DashboardOverviewBrf,
  IDENTITY_CONFIDENCE_LABELS,
  IdentityConfidence,
  OfficialMunicipality,
  fetchDashboardOverview,
  fetchOfficialMunicipalities,
  fetchSearchDiscoverySettings,
  reviewLinkForActionType,
} from "@/lib/api";
import { LineChart } from "@/components/charts/LineChart";
import { ImageLightbox } from "@/components/ImageLightbox";

/**
 * BRF-UI-DASHBOARD: en NY, separat analytisk kontrollpanel - "Översikt"
 * (`/`, se app/page.tsx) lämnas HELT ORÖRD. Denna sida är ren
 * VISUALISERING av redan befintlig data (`GET /dashboard/overview`, en
 * enda aggregerad, read-only backend-anrop) - ingen ny
 * datainsamlingspipeline, inget SCB-anrop, ingen mutation härifrån.
 */

const DEV_CHAIN_STEPS = [
  { key: "SCB", label: "SCB-population" },
  { key: "CANDIDATE", label: "Kandidat" },
  { key: "BRF", label: "BRF" },
  { key: "WEBSITE", label: "Webbplats" },
  { key: "ANNUAL_REPORT", label: "Årsredovisning" },
  { key: "BOARD", label: "Styrelse" },
  { key: "TV_BROADBAND", label: "TV & Bredband" },
  { key: "COMPLETE", label: "Komplett profil" },
] as const;

function roundTo1(value: number): number {
  return Math.round(value * 10) / 10;
}

function formatPercent(value: number | null): string {
  if (value === null) return "Ej tillgängligt";
  return `${value.toLocaleString("sv-SE", { maximumFractionDigits: 1 })} %`;
}

function formatNumber(value: number | null): string {
  if (value === null) return "Ej tillgängligt";
  return value.toLocaleString("sv-SE");
}

function formatDate(value: string | null): string {
  if (!value) return "–";
  return new Date(value).toLocaleDateString("sv-SE");
}

function formatDateTime(value: string | null): string {
  if (!value) return "–";
  return new Date(value).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" });
}

/** DEL 5: KPI-kort - "0"/"Ej tillgängligt" enligt faktisk datamodell, aldrig gissat. */
function KpiCard({ label, value, sublabel, href }: { label: string; value: string; sublabel?: string; href?: string }) {
  const content = (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm transition-colors hover:border-slate-300">
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-1.5 text-2xl font-semibold text-slate-900">{value}</p>
      {sublabel && <p className="mt-0.5 text-xs text-slate-500">{sublabel}</p>}
    </div>
  );
  return href ? (
    <Link href={href} className="block">
      {content}
    </Link>
  ) : (
    content
  );
}

/**
 * BRF-024E0 DEL 19: diskret, valfri indikator - visar bara något OM
 * usage-data faktiskt finns (ingen fabricerad "0 kr"-rad om ingen körning
 * någonsin skett). Misslyckas tyst (samma "belamra inte sidan"-princip som
 * sprintuppdraget uttryckligen efterfrågar) - Dashboard får aldrig se
 * trasig ut bara för att denna sidoinformation inte kunde hämtas.
 */
function SearchUsageIndicator() {
  const [thisMonth, setThisMonth] = useState<{ requestCount: number; estimatedCostSek: number } | null>(null);

  useEffect(() => {
    fetchSearchDiscoverySettings()
      .then((s) => setThisMonth(s.usage.thisMonth))
      .catch(() => setThisMonth(null));
  }, []);

  if (!thisMonth || thisMonth.requestCount === 0) return null;

  return (
    <Link href="/settings" className="text-xs text-slate-400 hover:text-slate-600 hover:underline">
      Search API denna månad: {thisMonth.requestCount.toLocaleString("sv-SE")} anrop · ca {thisMonth.estimatedCostSek.toFixed(2)} kr
    </Link>
  );
}

function ModuleCard({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-800">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/**
 * BRF-UI-WIDE-LAYOUT-DASHBOARD-FLOW DEL 7-12: den schematiska flödesbilden
 * för BRF-Portalens pipeline (population → dokument → OCR → strukturerade
 * fynd → granskad TV-/bredbandsdata). Statisk bild, ingen data hämtas -
 * placerad längst ner på Dashboard (DEL 11) så den inte konkurrerar med
 * KPI:erna. Klickbar förstoring via en enkel, egenbyggd overlay (samma
 * `fixed inset-0`-mönster som redan används av dialogerna i
 * CreateAgreementDialog/tv-broadband/review) - inget nytt
 * lightbox-bibliotek.
 */
function FlowChartSection({ onExpand }: { onExpand: () => void }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="mb-3">
        <h2 className="text-sm font-semibold text-slate-800">BRF-Portalens dataflöde</h2>
        <p className="mt-0.5 text-xs text-slate-500">
          Från officiell BRF-population till dokument, OCR, strukturerade fynd och granskad TV-/bredbandsdata.
        </p>
      </div>
      <button
        type="button"
        onClick={onExpand}
        className="block w-full cursor-zoom-in overflow-hidden rounded-lg border border-slate-200"
        aria-label="Förstora dataflödesschemat"
      >
        <Image
          src="/design/brf-portalen-flow-chart.png"
          alt="Schematisk bild av BRF-Portalens dataflöde: population, dokument, OCR, strukturerade fynd och granskad data"
          width={1536}
          height={1024}
          className="h-auto w-full"
          sizes="(min-width: 1024px) 90vw, 100vw"
          priority={false}
        />
      </button>
    </section>
  );
}

function FlowChartLightbox({ onClose }: { onClose: () => void }) {
  return (
    <ImageLightbox
      src="/design/brf-portalen-flow-chart.png"
      alt="Förstorad schematisk bild av BRF-Portalens dataflöde"
      onClose={onClose}
    />
  );
}

/**
 * DEL 8: statusfördelning för SCB-populationen som en kompakt, tillgänglig
 * segmenterad stapel (inget donut-bibliotek - beroendefritt, samma princip
 * som LineChart/BarChart). Text-legend bär samma information visuellt +
 * som ren text, aldrig färg ensamt.
 */
function SegmentedStatusBar({
  segments,
}: {
  segments: { label: string; value: number; color: string }[];
}) {
  const total = segments.reduce((sum, s) => sum + s.value, 0);
  if (total === 0) {
    return <p className="py-4 text-center text-xs text-slate-400">Ingen data att visa.</p>;
  }
  return (
    <div>
      <div className="flex h-4 w-full overflow-hidden rounded-full bg-slate-100" role="img" aria-label={`Statusfördelning: ${segments.map((s) => `${s.label} ${s.value}`).join(", ")}`}>
        {segments
          .filter((s) => s.value > 0)
          .map((s) => (
            <div key={s.label} style={{ width: `${(s.value / total) * 100}%`, backgroundColor: s.color }} title={`${s.label}: ${s.value}`} />
          ))}
      </div>
      <ul className="mt-2.5 space-y-1 text-xs text-slate-600">
        {segments.map((s) => (
          <li key={s.label} className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: s.color }} />
              {s.label}
            </span>
            <span className="tabular-nums text-slate-500">
              {s.value} ({total > 0 ? Math.round((s.value / total) * 100) : 0} %)
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** BRF-069 DEL E: enkel, beroendefri stapellista för årsfördelning/topplistor - samma princip som SegmentedStatusBar ovan (ingen chart-bibliotek). */
function SimpleBarList({
  items,
  color = "#2563eb",
}: {
  items: { label: string; value: number; href?: string }[];
  color?: string;
}) {
  const max = Math.max(1, ...items.map((i) => i.value));
  if (items.length === 0) {
    return <p className="py-4 text-center text-xs text-slate-400">Ingen data att visa.</p>;
  }
  return (
    <ul className="space-y-2">
      {items.map((item) => {
        const row = (
          <div>
            <div className="mb-1 flex items-baseline justify-between text-xs">
              <span className="font-medium text-slate-700">{item.label}</span>
              <span className="tabular-nums text-slate-500">{item.value.toLocaleString("sv-SE")}</span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
              <div className="h-full rounded-full" style={{ width: `${(item.value / max) * 100}%`, backgroundColor: color }} />
            </div>
          </div>
        );
        return (
          <li key={item.label}>
            {item.href ? (
              <Link href={item.href} className="-mx-1 block rounded-lg px-1 py-0.5 hover:bg-slate-50">
                {row}
              </Link>
            ) : (
              row
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** BRF-069 DEL J: en driftstatus-siffra som blir tydligt röd/gul när den är > 0 - "Problem" ska synas direkt, inte kräva att man letar. */
function ProblemStat({ label, value, href }: { label: string; value: number; href?: string }) {
  const hasProblem = value > 0;
  const content = (
    <div
      className={`rounded-lg border px-3 py-2.5 ${
        hasProblem ? "border-amber-300 bg-amber-50" : "border-slate-200 bg-white"
      }`}
    >
      <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <p className={`mt-0.5 text-xl font-semibold tabular-nums ${hasProblem ? "text-amber-800" : "text-slate-800"}`}>
        {value.toLocaleString("sv-SE")}
      </p>
    </div>
  );
  return href ? (
    <Link href={href} className="block">
      {content}
    </Link>
  ) : (
    content
  );
}

/** Samma mönster som ReviewRow i app/page.tsx (Översikt) - egen lokal kopia, inte exporterad därifrån. */
function ReviewRow({ label, count, href }: { label: string; count: number; href: string }) {
  const active = count > 0;
  return (
    <Link
      href={href}
      className={`flex items-center justify-between rounded-lg px-3 py-2 text-sm transition-colors ${
        active ? "bg-amber-50 hover:bg-amber-100" : "text-slate-400 hover:bg-slate-50"
      }`}
    >
      <span className={active ? "font-medium text-slate-800" : ""}>{label}</span>
      <span
        className={`rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums ${
          active ? "bg-amber-200 text-amber-900" : "bg-slate-100 text-slate-500"
        }`}
      >
        {count}
      </span>
    </Link>
  );
}

/** DEL 15/16: samma completeness-/recommendedAction-visning för både "Nyligen tillagda BRF" och "Featured BRF" - ingen dubblerad logik. */
function BrfCompletenessSummary({ brf }: { brf: DashboardOverviewBrf }) {
  if (!brf.completeness) {
    return <p className="text-xs text-slate-400">Datakomplettering ej tillgänglig.</p>;
  }
  const { steps, recommendedAction, completedSteps, totalSteps } = brf.completeness;
  return (
    <div>
      <p className="text-xs text-slate-500">
        {completedSteps} / {totalSteps} steg klara
      </p>
      <ul className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-1 text-xs sm:grid-cols-3">
        {steps.map((s) => (
          <li key={s.step} className="text-slate-600">
            <span className="text-slate-400">{COMPLETENESS_STEP_LABELS[s.step as CompletenessStep]}:</span>{" "}
            {COMPLETENESS_STATUS_LABELS[s.status]}
          </li>
        ))}
      </ul>
      <div className="mt-2 rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1.5">
        <p className="text-xs font-medium text-blue-800">Rekommenderad åtgärd: {recommendedAction.label}</p>
        <p className="text-xs text-blue-700">{recommendedAction.reason}</p>
        {recommendedAction.actionType !== "NONE" && (
          <Link href={reviewLinkForActionType(brf.id, recommendedAction.actionType)} className="mt-1 inline-block text-xs font-medium text-blue-700 hover:underline">
            {BRF_ACTION_TYPE_LABELS[recommendedAction.actionType]} →
          </Link>
        )}
      </div>
    </div>
  );
}

export default function DashboardPage() {
  const [municipalities, setMunicipalities] = useState<OfficialMunicipality[]>([]);
  const [selectedCode, setSelectedCode] = useState<string>("");
  const [overview, setOverview] = useState<DashboardOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [flowChartExpanded, setFlowChartExpanded] = useState(false);

  useEffect(() => {
    fetchOfficialMunicipalities()
      .then((rows) => setMunicipalities([...rows].sort((a, b) => a.name.localeCompare(b.name, "sv-SE"))))
      .catch(() => setMunicipalities([]));
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function run() {
      setLoading(true);
      setError(null);
      try {
        const res = await fetchDashboardOverview(selectedCode || undefined);
        if (!cancelled) setOverview(res);
      } catch (err) {
        if (!cancelled) setError(err instanceof ApiError ? err.message : "Kunde inte hämta Dashboard-data.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    run();
    return () => {
      cancelled = true;
    };
  }, [selectedCode]);

  // BRF-069 DEL A/D (bugfix): de gamla segmenten (registrerade + kandidater
  // + saknas + konflikt + ogiltigt) antog att de tillsammans alltid
  // summerade EXAKT till SCB-populationen - ett antagande som brutits sedan
  // `registeredBrf` gjordes LIVE (kandidater kan legitimt överlappa redan
  // registrerade BRF, se dashboard.service.ts:s kommentar). Två enkla,
  // alltid konsekventa segment ersätter detta: "Registrerade" kontra
  // "Ej registrerade ännu" (aldrig negativt, aldrig >100 %).
  const statusSegments = useMemo(() => {
    if (!overview) return [];
    const sp = overview.scbPopulation;
    if (sp.status === "NO_DATA" || sp.registeredBrf === null || sp.officialPopulation === null) {
      return [];
    }
    const notYetRegistered = Math.max(0, sp.officialPopulation - sp.registeredBrf);
    return [
      { label: "Registrerade BRF", value: sp.registeredBrf, color: "#16a34a" },
      { label: "Ej registrerade ännu", value: notYetRegistered, color: "#94a3b8" },
    ];
  }, [overview]);

  return (
    <div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8">
      <Link href="/" className="mb-4 inline-block text-sm text-blue-600 hover:underline">
        ← Tillbaka till översikt
      </Link>

      <header className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Dashboard
            {overview?.scope.municipalityName && (
              <span className="text-slate-400"> / {overview.scope.municipalityName} kommun</span>
            )}
            {!overview?.scope.municipalityName && !loading && <span className="text-slate-400"> / Alla kommuner</span>}
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            Operativ systemöversikt — täckning, dokument, TV/bredband, webbplatser, driftstatus och datakvalitet. Visualiserar redan insamlad data, ingen åtgärd startas härifrån.
          </p>
          <div className="mt-1">
            <SearchUsageIndicator />
          </div>
        </div>
        <div>
          <label htmlFor="dashboard-municipality" className="mb-1 block text-xs font-medium text-slate-500">
            Kommun
          </label>
          <select
            id="dashboard-municipality"
            value={selectedCode}
            onChange={(e) => setSelectedCode(e.target.value)}
            className="rounded-md border border-slate-300 px-3 py-1.5 text-sm"
          >
            <option value="">Alla kommuner</option>
            {municipalities.map((m) => (
              <option key={m.code} value={m.code}>
                {m.name}
              </option>
            ))}
          </select>
        </div>
      </header>

      {error && <p className="mb-4 text-sm text-red-600">{error}</p>}
      {loading && !overview && <p className="text-sm text-slate-500">Laddar…</p>}

      {overview && (
        <div className="space-y-6">
          {/* BRF-069 DEL C: den viktigaste KPI-raden överst - live, aldrig hårdkodad. */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <KpiCard label="Totalt antal BRF" value={formatNumber(overview.kpi.registeredBrf)} href="/brfs" />
            <KpiCard
              label="BRF med årsredovisning"
              value={formatNumber(overview.annualReports.brfWithAtLeastOne)}
              sublabel={
                overview.kpi.registeredBrf > 0
                  ? formatPercent(roundTo1((overview.annualReports.brfWithAtLeastOne / overview.kpi.registeredBrf) * 100))
                  : undefined
              }
              href="/documents?documentType=ANNUAL_REPORT"
            />
            <KpiCard
              label="BRF med aktuell årsredovisning"
              value={formatNumber(overview.annualReports.brfWithCurrentReport)}
              sublabel={formatPercent(overview.annualReports.brfWithCurrentReportPercent)}
              href="/documents?documentType=ANNUAL_REPORT"
            />
            <KpiCard
              label="TV-/bredbandsfynd"
              value={formatNumber(overview.tvBroadbandFindings.brfWithAnyFinding)}
              sublabel={formatPercent(overview.tvBroadbandFindings.brfWithAnyFindingPercent)}
              href="/tv-broadband/review"
            />
            <KpiCard
              label="Officiell webbplats"
              value={formatNumber(overview.websites.verified)}
              sublabel={formatPercent(overview.websites.coveragePercent)}
              href="/website-review"
            />
            <KpiCard
              label="Förvaltare"
              value={formatNumber(overview.managingAgent.brfWithManagingAgent)}
              sublabel={
                overview.kpi.registeredBrf > 0
                  ? formatPercent(roundTo1((overview.managingAgent.brfWithManagingAgent / overview.kpi.registeredBrf) * 100))
                  : undefined
              }
              href="/brfs"
            />
          </div>

          {/* BRF-088 DEL 4/5/6/7/13/14: verifierad Bolagsverket-aktivitetsstatus -
              ETT SEPARAT begrepp från SCB-täckningen i sektionen nedan (DEL 3).
              Live-data, aldrig hårdkodad - se overview.activity. */}
          <ModuleCard
            title="BRF-register"
            action={
              <Link href="/dashboard/inactive-brfs" className="text-xs text-blue-600 hover:underline">
                Inaktiva BRF →
              </Link>
            }
          >
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              <KpiCard label="Registrerade BRF" value={formatNumber(overview.activity.totalRecords)} href="/brfs" />
              <KpiCard label="Verifierat aktiva" value={formatNumber(overview.activity.verifiedActive)} />
              <KpiCard
                label="Verifierat inaktiva"
                value={formatNumber(overview.activity.verifiedInactive)}
                href="/dashboard/inactive-brfs"
              />
              <KpiCard label="Aktivitetsstatus okänd" value={formatNumber(overview.activity.unknownActivity)} />
              <KpiCard
                label="Aktivitetsstatus verifierad"
                value={formatPercent(overview.activity.verificationCoveragePercent)}
              />
            </div>
            <p className="mt-3 text-[11px] text-slate-400">
              &quot;Verifierat aktiva&quot;/&quot;Verifierat inaktiva&quot; betyder att föreningens aktivitetsstatus har kontrollerats
              direkt mot Bolagsverket. SCB-referensen (nedan) används separat för populationsjämförelse och beskriver
              inte aktivitetsstatus - en förening som saknas ur SCB:s referenspopulation är INTE detsamma som en
              inaktiv förening.
            </p>
            {overview.scope.municipalityCode && overview.scbPopulation.officialPopulation !== null && (
              <>
                <div className="mt-3 flex items-baseline justify-between rounded-md bg-slate-50 px-3 py-2 text-xs">
                  <span className="text-slate-500">
                    Täckning mot SCB-referens ({formatNumber(overview.scbPopulation.officialPopulation)} BRF i{" "}
                    {overview.scope.municipalityName})
                  </span>
                  <span className="font-medium text-slate-700">
                    {formatPercent(overview.scbPopulation.registeredCoveragePercent)}
                  </span>
                </div>
                {overview.scbPopulation.registeredCoveragePercent !== null &&
                  overview.scbPopulation.registeredCoveragePercent > 100 && (
                    <p className="mt-2 rounded-md bg-amber-50 px-2 py-1.5 text-[11px] text-amber-800">
                      Portalens register kan innehålla fler verifierade föreningar än SCB-referensen eftersom
                      källorna använder olika populationsdefinitioner.
                    </p>
                  )}
              </>
            )}
          </ModuleCard>

          {/* BRF-069 DEL D: nationell täckning - SCB-population kontra BRF-Portalen. */}
          <ModuleCard
            title="Sverige / målpopulation"
            action={<Link href="/brfs/discovery" className="text-xs text-blue-600 hover:underline">Kommunöversikt →</Link>}
          >
            {overview.scbPopulation.status === "NO_DATA" || overview.scbPopulation.officialPopulation === null ? (
              <p className="py-4 text-center text-xs text-slate-400">
                {overview.scope.municipalityCode
                  ? "Ingen SCB-data för denna kommun ännu."
                  : "Ingen SCB-data hämtad ännu - uppdatera via Hitta nya BRF:er."}
              </p>
            ) : (
              <div>
                <div className="mb-3 flex flex-wrap items-baseline gap-x-2 gap-y-1">
                  <span className="text-2xl font-semibold tabular-nums text-slate-900">
                    {formatNumber(overview.scbPopulation.registeredBrf)}
                  </span>
                  <span className="text-sm text-slate-500">
                    av ca {formatNumber(overview.scbPopulation.officialPopulation)} BRF
                    {!overview.scope.municipalityCode ? " i hela Sverige" : ` i ${overview.scope.municipalityName}`}
                  </span>
                  <span className="ml-auto text-sm font-medium text-slate-700">
                    {formatPercent(overview.scbPopulation.registeredCoveragePercent)} mot SCB-referens
                  </span>
                </div>
                <div className="space-y-2.5">
                  {statusSegments.map((s) => (
                    <div key={s.label}>
                      <div className="mb-1 flex items-baseline justify-between text-xs">
                        <span className="font-medium text-slate-700">{s.label}</span>
                        <span className="tabular-nums text-slate-500">{s.value.toLocaleString("sv-SE")}</span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${(s.value / (overview.scbPopulation.officialPopulation || 1)) * 100}%`,
                            backgroundColor: s.color,
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
                {overview.scbPopulation.registeredCoveragePercent !== null &&
                  overview.scbPopulation.registeredCoveragePercent > 100 && (
                    <p className="mt-2 rounded-md bg-amber-50 px-2 py-1.5 text-[11px] text-amber-800">
                      Täckningen överstiger 100 % mot SCB-referens för {overview.scope.municipalityCode ? "denna kommun" : "hela landet"}
                      . SCB:s referenspopulation använder en SNÄVARE aktivitetsdefinition (Företagsstatus/
                      Registreringsstatus hos Skatteverket) än Bolagsverkets - en portal-registrerad BRF kan vara helt
                      legitim utan att ingå i SCB:s referenspopulation (se BRF-080/BRF-081). Detta är en källskillnad,
                      inte ett räknefel.
                    </p>
                  )}
                <p className="mt-3 text-[11px] text-slate-400">
                  SCB:s referenspopulation och BRF-Portalens registrerade föreningar kan skilja sig eftersom SCB
                  använder en snävare aktivitetsdefinition än Bolagsverket - en skillnad är förväntad, inte
                  automatiskt ett fel i endera siffran.
                  {overview.candidateMetrics.unresolvedUniqueCandidates > 0 && (
                    <>
                      {" "}
                      Dessutom finns {formatNumber(overview.candidateMetrics.unresolvedUniqueCandidates)} unika, ännu ej
                      lösta kandidater (hela Sverige).
                    </>
                  )}
                </p>
              </div>
            )}
          </ModuleCard>

          {/* BRF-075 DEL 11-13: kanonisk kandidat-dedup - alltid global, aldrig blandad in i coverage-formeln ovan. */}
          <ModuleCard title="Kandidater — deduplicering" action={<Link href="/brfs/candidates" className="text-xs text-blue-600 hover:underline">Kandidatgranskning →</Link>}>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              <KpiCard label="Rader totalt" value={formatNumber(overview.candidateMetrics.totalCandidateRows)} />
              <KpiCard label="Unika (org.nr)" value={formatNumber(overview.candidateMetrics.uniqueCandidates)} />
              <KpiCard label="Redan registrerade" value={formatNumber(overview.candidateMetrics.promotedOrAlreadyRegistered)} />
              <KpiCard label="Olösta, unika" value={formatNumber(overview.candidateMetrics.unresolvedUniqueCandidates)} href="/brfs/candidates" />
              <KpiCard label="Utan säkert org.nr" value={formatNumber(overview.candidateMetrics.candidatesWithoutSafeIdentity)} />
            </div>
            <p className="mt-3 text-[11px] text-slate-400">
              &quot;Redan registrerade&quot; matchas mot LIVE Brf.organisationNumber (aldrig dubbelräknat mot &quot;Registrerade BRF&quot;
              ovan). Kandidater utan organisationsnummer kan inte dedupliceras säkert och räknas alltid separat -
              ingen fuzzy-matchning används för statistik.
            </p>
          </ModuleCard>

          {/* Rad: täckningsutveckling + kommun-/portaltopplistor (DEL L, global) */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <ModuleCard title="Täckningsutveckling" action={<Link href="/brfs/population" className="text-xs text-blue-600 hover:underline">Population & täckning →</Link>}>
              {overview.coverageTrend.available ? (
                <LineChart
                  ariaLabel="Täckningsutveckling över tid"
                  series={[
                    {
                      label: "Registrerade BRF",
                      color: "#16a34a",
                      points: overview.coverageTrend.series.map((p) => ({ period: p.period, value: p.registeredBrf })),
                    },
                    {
                      label: "Kända totalt",
                      color: "#2563eb",
                      points: overview.coverageTrend.series.map((p) => ({ period: p.period, value: p.knownTotal })),
                    },
                  ]}
                />
              ) : (
                <div className="flex flex-col items-center justify-center py-10 text-center">
                  <p className="text-sm text-slate-500">Historik saknas ännu.</p>
                  <p className="mt-1 max-w-xs text-xs text-slate-400">
                    {overview.scope.municipalityCode
                      ? "Behöver minst två avslutade SCB-förhandsgranskningar för denna kommun."
                      : "Välj en enskild kommun för att se dess täckningsutveckling över tid."}
                  </p>
                </div>
              )}
            </ModuleCard>

            {/* BRF-069 DEL L: kommuntopplista - MEDVETET global (samma skäl som backend, en enskild-kommun-vy har bara en rad). */}
            <ModuleCard title="BRF-Portalen idag (flest registrerade)">
              {overview.municipalities ? (
                <SimpleBarList
                  items={overview.municipalities.topByPortal.map((m) => ({
                    label: m.municipalityName,
                    value: m.registeredBrfCount,
                  }))}
                  color="#16a34a"
                />
              ) : (
                <p className="py-8 text-center text-xs text-slate-400">
                  Kommuntopplistan visas endast för &quot;Alla kommuner&quot; - inte meningsfull för en enskild vald kommun.
                </p>
              )}
            </ModuleCard>
          </div>

          {/* BRF-069 DEL E: årsredovisningar - aktualitet + årsfördelning. */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <ModuleCard title="Årsredovisningar - aktualitet" action={<Link href="/documents?documentType=ANNUAL_REPORT" className="text-xs text-blue-600 hover:underline">Dokument →</Link>}>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="text-center">
                  <p className="text-lg font-semibold text-slate-800">{overview.annualReports.brfWithAtLeastOne}</p>
                  <p className="text-xs text-slate-500">Med minst en</p>
                </div>
                <div className="text-center">
                  <p className="text-lg font-semibold text-emerald-700">{overview.annualReports.brfWithCurrentReport}</p>
                  <p className="text-xs text-slate-500">Aktuell (≥{overview.annualReports.currentPriorityYear - 2})</p>
                </div>
                <div className="text-center">
                  <p className="text-lg font-semibold text-amber-700">{overview.annualReports.brfWithStaleReport}</p>
                  <p className="text-xs text-slate-500">Stale (äldre)</p>
                </div>
                <div className="text-center">
                  <p className="text-lg font-semibold text-slate-500">{overview.annualReports.brfWithUnknownYearReport}</p>
                  <p className="text-xs text-slate-500">Okänt år</p>
                </div>
              </div>
              {overview.annualReports.avgAnnualReportsPerBrf !== null && (
                <p className="mt-3 text-xs text-slate-400">
                  Snitt {overview.annualReports.avgAnnualReportsPerBrf} årsredovisningar per BRF med minst en.
                </p>
              )}
            </ModuleCard>

            <ModuleCard title="Senaste årsredovisningsår - fördelning">
              <SimpleBarList
                items={overview.annualReports.yearDistribution.map((b) => ({
                  label: b.year !== null ? String(b.year) : b.olderThanBuckets ? "Äldre" : "Okänt år",
                  value: b.count,
                }))}
                color="#2563eb"
              />
            </ModuleCard>
          </div>

          {/* BRF-069 DEL F: dokument + dokumentkvalitet. */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <ModuleCard title="Dokument" action={<Link href="/documents" className="text-xs text-blue-600 hover:underline">Dokument →</Link>}>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <KpiCard label="Totalt" value={formatNumber(overview.documents.total)} />
                <KpiCard label="Årsredovisningar" value={formatNumber(overview.documents.annualReportCount)} />
                <KpiCard label="Övriga" value={formatNumber(overview.documents.otherCount)} />
                <KpiCard label="Textextraherade" value={formatNumber(overview.documents.textExtracted)} />
                <KpiCard label="OCR krävs" value={formatNumber(overview.documents.ocrRequired)} href="/documents?status=OCR_REQUIRED" />
                <KpiCard label="Extraktionsfel" value={formatNumber(overview.documents.extractionFailed)} href="/documents?status=EXTRACTION_FAILED" />
              </div>
            </ModuleCard>

            <ModuleCard title="Dokumentfynd - identitetskonfidens">
              <SimpleBarList
                items={(["VERY_HIGH", "HIGH", "MEDIUM", "LOW", "CONFLICT"] as IdentityConfidence[]).map((level) => ({
                  label: IDENTITY_CONFIDENCE_LABELS[level],
                  value: overview.documents.candidateIdentityConfidence[level],
                  href: level === "CONFLICT" ? "/documents/inbox?state=CONFLICT" : undefined,
                }))}
                color="#7c3aed"
              />
            </ModuleCard>
          </div>

          {/* BRF-092 DEL 18/19: digital/skannad-klassificering + proveniens-
              täckning för årsredovisningar. VIKTIGT (DEL 19): dessa siffror
              beskriver ENDAST vad BRF-Portalen själv har klassificerat/
              lyckats spåra proveniens för bland sina EGNA lagrade dokument -
              aldrig en påstådd sanning om källan (t.ex. "X BRF har digitalt
              original hos Bolagsverket"). */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <ModuleCard title="Årsredovisningar - digitalt vs skannat">
              <p className="mb-3 text-xs text-slate-500">
                Klassificering av {formatNumber(overview.documentProvenance.totalAnnualReports)} lagrade
                årsredovisningar, {formatNumber(overview.documentProvenance.uniqueBrfWithAnnualReport)} föreningar.
              </p>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <KpiCard label="Digitala original" value={formatNumber(overview.documentProvenance.digitalOriginal)} />
                <KpiCard label="Skannade" value={formatNumber(overview.documentProvenance.scanned)} />
                <KpiCard label="Blandade" value={formatNumber(overview.documentProvenance.mixed)} />
                <KpiCard label="Okänd" value={formatNumber(overview.documentProvenance.unknownClassification)} />
              </div>
              {/* TILLÄGG: digital andel per exakt årtal (dokumenträknat) -
                  ett ANNAT årsbegrepp än "Senaste årsredovisningsår -
                  fördelning" ovan (som räknar BRF:er efter deras senaste
                  årtal). Endast de senaste åren visas - kompakt, ingen ny
                  stor sektion. UNKNOWN döljs aldrig - ingår i totalen och i
                  procentbasen (digitalOriginalPercent räknas av `total`,
                  inte av digitalOriginal+scanned). */}
              {overview.documentProvenance.digitalByYear.length > 0 && (
                <ul className="mt-3 divide-y divide-slate-100 border-t border-slate-100 text-xs">
                  {overview.documentProvenance.digitalByYear.slice(0, 6).map((y) => (
                    <li key={y.year ?? "okänt"} className="flex items-center justify-between py-1.5">
                      <span className="font-medium text-slate-700">{y.year ?? "År okänt"}</span>
                      <span className="text-slate-500">
                        {formatNumber(y.total)} årsredovisning{y.total === 1 ? "" : "ar"} · {formatNumber(y.digitalOriginal)} digitala ·{" "}
                        {formatPercent(y.digitalOriginalPercent)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </ModuleCard>

            <ModuleCard title="Källspårning - täckning">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <KpiCard label="Original-länk" value={formatPercent(overview.documentProvenance.directUrlCoveragePercent)} />
                <KpiCard label="Källsida" value={formatPercent(overview.documentProvenance.discoveryUrlCoveragePercent)} />
                <KpiCard label="Canonical källa" value={formatPercent(overview.documentProvenance.canonicalSourceCoveragePercent)} />
              </div>
            </ModuleCard>
          </div>

          {/* BRF-069 DEL G: TV/bredband - fynd-baserat (huvudmått) + strukturerat (Agreement, sekundärt). */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <ModuleCard title="TV / Bredband - fynd" action={<Link href="/tv-broadband/review" className="text-xs text-blue-600 hover:underline">Granska fynd →</Link>}>
              <div className="grid grid-cols-3 gap-3 text-center">
                <div>
                  <p className="text-lg font-semibold text-slate-800">{overview.tvBroadbandFindings.brfWithAnyFinding}</p>
                  <p className="text-xs text-slate-500">BRF med fynd</p>
                </div>
                <div>
                  <p className="text-lg font-semibold text-slate-800">{formatPercent(overview.tvBroadbandFindings.brfWithAnyFindingPercent)}</p>
                  <p className="text-xs text-slate-500">Andel</p>
                </div>
                <div>
                  <p className="text-lg font-semibold text-slate-800">{overview.tvBroadbandFindings.findingsTotal}</p>
                  <p className="text-xs text-slate-500">Fynd totalt</p>
                </div>
              </div>
              <p className="mt-3 text-[11px] text-slate-400">
                Textobservationer i årsredovisningar (ExtractedFinding) - inte samma sak som ett applicerat avtal, se strukturerad data intill.
              </p>
            </ModuleCard>

            <ModuleCard title="TV / Bredband - strukturerat avtal">
              {overview.tvBroadband.hasAnyData ? (
                <div>
                  <div className="grid grid-cols-3 gap-3 text-center">
                    <div>
                      <p className="text-lg font-semibold text-slate-800">{overview.tvBroadband.brfWithTv}</p>
                      <p className="text-xs text-slate-500">TV</p>
                    </div>
                    <div>
                      <p className="text-lg font-semibold text-slate-800">{overview.tvBroadband.brfWithBroadband}</p>
                      <p className="text-xs text-slate-500">Bredband</p>
                    </div>
                    <div>
                      <p className="text-lg font-semibold text-slate-800">{overview.tvBroadband.brfWithBoth}</p>
                      <p className="text-xs text-slate-500">Båda</p>
                    </div>
                  </div>
                  {overview.tvBroadband.topBroadbandSuppliers.length > 0 && (
                    <div className="mt-3">
                      <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">Vanligaste leverantörer</p>
                      <SimpleBarList
                        items={overview.tvBroadband.topBroadbandSuppliers.map((s) => ({ label: s.name, value: s.count }))}
                        color="#0891b2"
                      />
                    </div>
                  )}
                </div>
              ) : (
                <div className="py-4 text-center">
                  <p className="text-sm text-slate-500">Inga applicerade avtal registrerade ännu.</p>
                </div>
              )}
            </ModuleCard>
          </div>

          {/* BRF-069 DEL H/I: webbplatser + förvaltare/styrelse. */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <ModuleCard title="Webbplatser" action={<Link href="/website-review" className="text-xs text-blue-600 hover:underline">Webbplatsgranskning →</Link>}>
              <div className="grid grid-cols-2 gap-3 text-center">
                <div>
                  <p className="text-lg font-semibold text-emerald-700">{overview.websites.verified}</p>
                  <p className="text-xs text-slate-500">Verifierade</p>
                </div>
                <div>
                  <p className="text-lg font-semibold text-slate-500">{overview.websites.withoutWebsite}</p>
                  <p className="text-xs text-slate-500">Saknas</p>
                </div>
              </div>
              {overview.websites.pendingReview !== null && (
                <p className="mt-3 text-xs text-slate-500">
                  {overview.websites.pendingReview} väntar granskning · {overview.websites.directoryOrRejected} avvisade/katalog (helt Sverige)
                </p>
              )}
            </ModuleCard>

            <ModuleCard title="Förvaltare" action={<Link href="/brfs" className="text-xs text-blue-600 hover:underline">BRF-register →</Link>}>
              <div className="mb-2 grid grid-cols-2 gap-3 text-center">
                <div>
                  <p className="text-lg font-semibold text-slate-800">{overview.managingAgent.brfWithManagingAgent}</p>
                  <p className="text-xs text-slate-500">Identifierad</p>
                </div>
                <div>
                  <p className="text-lg font-semibold text-slate-500">{overview.managingAgent.brfWithoutManagingAgent}</p>
                  <p className="text-xs text-slate-500">Okänd</p>
                </div>
              </div>
              {overview.managingAgent.top.length > 0 && (
                <SimpleBarList items={overview.managingAgent.top.map((a) => ({ label: a.name, value: a.count }))} color="#4f46e5" />
              )}
            </ModuleCard>

            <ModuleCard title="Styrelse" action={<Link href="/board-contacts/review" className="text-xs text-blue-600 hover:underline">Granska →</Link>}>
              <div className="grid grid-cols-2 gap-3 text-center">
                <div>
                  <p className="text-lg font-semibold text-emerald-700">{overview.board.brfWithVerifiedBoard}</p>
                  <p className="text-xs text-slate-500">Verifierad</p>
                </div>
                <div>
                  <p className="text-lg font-semibold text-slate-500">{overview.board.brfWithoutVerifiedBoard}</p>
                  <p className="text-xs text-slate-500">Ej verifierad</p>
                </div>
              </div>
              <p className="mt-3 text-[11px] text-slate-400">
                &quot;Verifierad&quot; kräver godkänd granskning (BRF-049) - lägre än det totala antalet identifierade styrelsefynd.
              </p>
              {/* BRF-093 DEL 17: separat mått - andel styrelse-/kontaktposter
                  med en spårbar, klickbar källa (oavsett granskningsstatus
                  ovan - "verifierad" och "har spårbar källa" är två olika
                  begrepp, aldrig blandade). */}
              <div className="mt-3 grid grid-cols-2 gap-3 border-t border-slate-100 pt-3 text-center">
                <div>
                  <p className="text-sm font-semibold text-slate-700">{formatPercent(overview.boardContactProvenance.boardCoveragePercent)}</p>
                  <p className="text-[11px] text-slate-500">Styrelse med spårbar källa</p>
                </div>
                <div>
                  <p className="text-sm font-semibold text-slate-700">{formatPercent(overview.boardContactProvenance.contactCoveragePercent)}</p>
                  <p className="text-[11px] text-slate-500">Kontakt med spårbar källa</p>
                </div>
              </div>
            </ModuleCard>
          </div>

          {/* BRF-069 DEL J: pipeline/driftstatus. */}
          <ModuleCard title="Pipeline / systemstatus" action={<Link href="/work-queue" className="text-xs text-blue-600 hover:underline">Arbetskö →</Link>}>
            <div className="mb-3">
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Senaste discovery-run</p>
              {overview.pipeline.latestRun ? (
                <p className="text-xs text-slate-600">
                  <Link href={`/brf/${overview.pipeline.latestRun.brfId}`} className="font-medium text-blue-700 hover:underline">
                    {overview.pipeline.latestRun.brfName}
                  </Link>{" "}
                  · {overview.pipeline.latestRun.status} · {overview.pipeline.latestRun.candidatesFound} kandidater ·{" "}
                  {formatDateTime(overview.pipeline.latestRun.startedAt)}
                  {overview.pipeline.latestRun.completedAt && ` → ${formatDateTime(overview.pipeline.latestRun.completedAt)}`}
                </p>
              ) : (
                <p className="text-xs text-slate-400">Ingen körning ännu.</p>
              )}
            </div>
            <div className="mb-3">
              <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">Aktiva körningar</p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <ProblemStat label="Discovery" value={overview.pipeline.activeRuns.discoveryRun} />
                <ProblemStat label="Massdiscovery" value={overview.pipeline.activeRuns.bulkDiscoveryRun} href="/discovery/bulk" />
                <ProblemStat label="Enrichment" value={overview.pipeline.activeRuns.enrichmentRun} href="/enrichment-runs" />
                <ProblemStat label="Populationsdiscovery" value={overview.pipeline.activeRuns.populationDiscoveryRun} />
              </div>
            </div>
            <div>
              <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">Problem</p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                <ProblemStat label="FAILED runs" value={overview.pipeline.problems.failedRuns} />
                <ProblemStat label="Orphan-runs" value={overview.pipeline.problems.orphanRuns} />
                <ProblemStat label="OCR pågår" value={overview.pipeline.problems.ocrRunning} />
                <ProblemStat label="Extraktionsfel" value={overview.pipeline.problems.extractionFailed} href="/documents?status=EXTRACTION_FAILED" />
                <ProblemStat label="Dokumentkonflikter" value={overview.pipeline.problems.documentCandidateConflicts} href="/documents/inbox?state=CONFLICT" />
              </div>
            </div>
          </ModuleCard>

          {/* BRF-069 DEL M: datakvalitet - prioriteringslista för framtida enrichment. */}
          <ModuleCard title="Datakvalitet">
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-4">
              <ReviewRow label="Saknar org.nr" count={overview.dataQuality.missingOrgNumber} href="/brfs" />
              <ReviewRow label="Saknar kommun" count={overview.dataQuality.missingMunicipality} href="/brfs" />
              <ReviewRow label="Saknar webbplats" count={overview.dataQuality.missingWebsite} href="/website-review" />
              <ReviewRow label="Saknar årsredovisning" count={overview.dataQuality.missingAnnualReport} href="/brfs?missingAnnualReport=true" />
              <ReviewRow label="Stale årsredovisning" count={overview.dataQuality.staleAnnualReport} href="/documents?documentType=ANNUAL_REPORT" />
              <ReviewRow label="Saknar TV/bredbandsfynd" count={overview.dataQuality.missingTvBroadbandFinding} href="/tv-broadband/review" />
              <ReviewRow label="Saknar förvaltare" count={overview.dataQuality.missingManagingAgent} href="/brfs" />
              <ReviewRow label="Dokumentkonflikter" count={overview.dataQuality.documentCandidateConflicts} href="/documents/inbox?state=CONFLICT" />
            </div>
          </ModuleCard>

          {/* BRF-069 DEL K: senaste aktivitet. */}
          <ModuleCard title="Senaste aktiviteter">
            {overview.recentActivity.length === 0 ? (
              <p className="py-4 text-center text-xs text-slate-400">Ingen aktivitet registrerad ännu.</p>
            ) : (
              <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {overview.recentActivity.map((a, i) => (
                  <li key={`${a.type}-${i}`} className="text-xs">
                    <Link href={a.href} className="font-medium text-blue-700 hover:underline">
                      {a.description}
                    </Link>
                    <p className="text-slate-400">
                      {a.brfName} · {formatDateTime(a.timestamp)}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </ModuleCard>

          {/* Nyligen tillagda BRF - detaljerna för dessa (fynd, dokument, aktualitet) finns redan i sektionerna ovan. */}
          <ModuleCard title="Nyligen tillagda BRF" action={<Link href="/brfs" className="text-xs text-blue-600 hover:underline">Visa alla BRF →</Link>}>
            {overview.recentBrfs.length === 0 ? (
              <p className="py-4 text-center text-xs text-slate-400">Inga BRF:er ännu.</p>
            ) : (
              <table className="w-full text-left text-xs">
                <thead className="text-slate-400">
                  <tr>
                    <th className="pb-1 font-medium">Namn</th>
                    <th className="pb-1 font-medium">Org.nr</th>
                    <th className="pb-1 font-medium">Kommun</th>
                    <th className="pb-1 font-medium">Registrerad</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {overview.recentBrfs.map((b) => (
                    <tr key={b.id}>
                      <td className="max-w-[140px] truncate py-1.5 pr-2">
                        <Link href={`/brf/${b.id}`} className="text-blue-700 hover:underline" title={b.name}>
                          {b.name}
                        </Link>
                      </td>
                      <td className="py-1.5 pr-2 text-slate-600">{b.organisationNumber ?? "–"}</td>
                      <td className="py-1.5 pr-2 text-slate-600">{b.municipality ?? "–"}</td>
                      <td className="py-1.5 text-slate-600">{formatDate(b.registeredAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </ModuleCard>

          {/* Featured BRF */}
          <ModuleCard title="Senast tillagd BRF" action={overview.featuredBrf && <Link href={`/brf/${overview.featuredBrf.id}`} className="text-xs text-blue-600 hover:underline">Visa BRF-sida →</Link>}>
            {overview.featuredBrf ? (
              <div>
                <div className="mb-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <p className="text-sm font-semibold text-slate-900">{overview.featuredBrf.name}</p>
                  <p className="text-xs text-slate-500">
                    {overview.featuredBrf.organisationNumber ?? "Org.nr saknas"} · {overview.featuredBrf.municipality ?? "Kommun okänd"}
                  </p>
                  <p className="text-xs text-slate-400">Registreringsdatum: {formatDate(overview.featuredBrf.registeredAt)}</p>
                </div>
                <BrfCompletenessSummary brf={overview.featuredBrf} />
              </div>
            ) : (
              <p className="py-4 text-center text-xs text-slate-400">Ingen BRF ännu.</p>
            )}
          </ModuleCard>

          {/* DEL 17: utvecklingskedja */}
          <ModuleCard title="Utvecklingskedja">
            <ol className="flex flex-wrap items-center gap-1.5 text-xs">
              {DEV_CHAIN_STEPS.map((step, i) => (
                <li key={step.key} className="flex items-center gap-1.5">
                  <span className="rounded-full border border-slate-300 bg-slate-50 px-2.5 py-1 font-medium text-slate-600">
                    {i + 1}. {step.label}
                  </span>
                  {i < DEV_CHAIN_STEPS.length - 1 && <span className="text-slate-300">→</span>}
                </li>
              ))}
            </ol>
          </ModuleCard>

          <FlowChartSection onExpand={() => setFlowChartExpanded(true)} />
        </div>
      )}
      {flowChartExpanded && <FlowChartLightbox onClose={() => setFlowChartExpanded(false)} />}
    </div>
  );
}
