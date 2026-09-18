"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ApiError,
  BRF_CANDIDATE_STATUS_LABELS,
  BRF_CANDIDATE_VERIFICATION_OUTCOME_LABELS,
  BrfCandidateStatus,
  MunicipalityStatistics,
  OfficialMetricPoint,
  OfficialStatisticMetric,
  StatisticsOverview,
  TimeSeriesResult,
  fetchAllMunicipalitiesStatistics,
  fetchStatisticsOverview,
  fetchStatisticsTimeSeries,
  refreshScbStatistics,
} from "@/lib/api";
import { LineChart } from "@/components/charts/LineChart";
import { BarChart } from "@/components/charts/BarChart";

const NUMBER_FORMAT = new Intl.NumberFormat("sv-SE");
const ALL_CANDIDATE_STATUSES = Object.keys(BRF_CANDIDATE_STATUS_LABELS) as BrfCandidateStatus[];
// §DEL 10: en enkel, deterministisk regel - SCB publicerar normalt med
// ~1 års eftersläpning, så en period upp till 1 år bakom innevarande år är
// FÖRVÄNTAT och visar ingen signal. Först därutöver flaggas det diskret -
// detta är INTE en jämförelse mot SCB:s faktiska senaste period (det kräver
// ett live-anrop, se BRF-020C's arkitekturbeslut), utan ett tecken på att en
// manuell refresh inte körts på länge.
const FRESHNESS_TOLERANCE_YEARS = 1;

function formatNumber(value: number): string {
  return NUMBER_FORMAT.format(Math.round(value));
}

function formatDateTime(value: string | null): string {
  if (!value) return "–";
  return new Date(value).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" });
}

function isPeriodStale(period: string | null | undefined): boolean {
  if (!period) return false;
  const periodYear = Number.parseInt(period, 10);
  if (Number.isNaN(periodYear)) return false;
  return new Date().getFullYear() - periodYear > FRESHNESS_TOLERANCE_YEARS;
}

/** §DEL 5: rent, deterministiskt matematiskt härlett - ALDRIG AI-genererad analys. */
function computeChange(points: { period: string; value: number }[]): { firstPeriod: string; lastPeriod: string; delta: number; pctChange: number | null } | null {
  if (points.length < 2) return null;
  const sorted = [...points].sort((a, b) => a.period.localeCompare(b.period));
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const delta = last.value - first.value;
  const pctChange = first.value !== 0 ? (delta / first.value) * 100 : null;
  return { firstPeriod: first.period, lastPeriod: last.period, delta, pctChange };
}

function formatSignedNumber(value: number): string {
  const rounded = Math.round(value);
  return `${rounded >= 0 ? "+" : ""}${formatNumber(rounded)}`;
}

function formatSignedPct(value: number, decimals = 1): string {
  return `${value >= 0 ? "+" : ""}${value.toFixed(decimals)} %`;
}

function SectionHeading({ children, id }: { children: React.ReactNode; id?: string }) {
  return (
    <h2 id={id} className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-500">
      {children}
    </h2>
  );
}

function StatCard({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
      <p className="truncate text-[11px] font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums text-slate-900">{value}</p>
      {sub && <p className="mt-0.5 truncate text-xs text-slate-500">{sub}</p>}
    </div>
  );
}

function Panel({ title, children, action }: { title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
        {action}
      </div>
      {children}
    </div>
  );
}

/** §DEL 20: en enskild saknad mätpunkt får ALDRIG krascha sidan - visar "Ej tillgänglig" istället för att gissa/anta 0. */
function MetricValue({ point, formatter = formatNumber }: { point: OfficialMetricPoint | null; formatter?: (v: number) => string }) {
  if (!point) return <span className="text-slate-400">Ej tillgänglig</span>;
  return <span>{formatter(point.value)}</span>;
}

/** §DEL 19: käll-/färskhetsmärkning - SKA aldrig kunna förväxlas med portaldata. */
function ScbSourceTag({ point }: { point: OfficialMetricPoint | null }) {
  if (!point) return null;
  return (
    <p className="mt-0.5 truncate text-[10px] text-slate-500" title={`SCB-tabell ${point.sourceTable}`}>
      Källa: SCB ({point.sourceTable}) · {point.period} · hämtad {formatDateTime(point.fetchedAt)}
      {isPeriodStale(point.period) && <span className="ml-1 text-amber-600">· äldre period, kontrollera om SCB har nyare data</span>}
    </p>
  );
}

/**
 * §DEL 6: den visuella separationen mellan officiell SCB-statistik och
 * BRF-Portalens egna siffror ska vara SÅ tydlig att de aldrig kan förväxlas -
 * två fysiskt avgränsade block med EGEN rubrik+källtext (inte bara färg).
 */
function MunicipalityCard({ stats }: { stats: MunicipalityStatistics }) {
  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="p-4">
        <h3 className="mb-2 text-base font-semibold uppercase tracking-wide text-slate-800">{stats.name}</h3>
        <div className="mb-2 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-blue-700">
          <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-blue-600" />
          Officiell statistik · Källa: SCB
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div>
            <p className="text-2xl font-semibold tabular-nums text-slate-900">
              <MetricValue point={stats.scb.population} />
            </p>
            <p className="text-xs text-slate-500">invånare</p>
          </div>
          <div>
            <p className="text-2xl font-semibold tabular-nums text-slate-900">
              <MetricValue point={stats.scb.dwellingsTotal} />
            </p>
            <p className="text-xs text-slate-500">bostäder</p>
          </div>
          <div>
            <p className="text-2xl font-semibold tabular-nums text-slate-900">
              <MetricValue point={stats.scb.dwellingsTenureBrf} />
            </p>
            <p className="text-xs text-slate-500">bostadsrätter</p>
          </div>
          <div>
            <p className="text-2xl font-semibold tabular-nums text-slate-900">
              {stats.scb.tenureBrfShare ? `${(stats.scb.tenureBrfShare.value * 100).toFixed(1)} %` : <span className="text-slate-400">–</span>}
            </p>
            <p className="text-xs text-slate-500" title={stats.scb.tenureBrfShare?.definition}>
              andel bostadsrätt {stats.scb.tenureBrfShare && "(beräknad)"}
            </p>
          </div>
        </div>
        <ScbSourceTag point={stats.scb.population} />
      </div>
      <div className="border-t border-slate-200 bg-slate-50 p-4">
        <div className="mb-2 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-700">
          <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-emerald-600" />
          BRF-Portalen · Källa: lokal databas
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <p className="text-xl font-semibold tabular-nums text-slate-900">{formatNumber(stats.portal.brfCount)}</p>
            <p className="text-xs text-slate-500">BRF i portalen</p>
          </div>
          <div>
            <p className="text-xl font-semibold tabular-nums text-slate-900">{formatNumber(stats.portal.candidateCount)}</p>
            <p className="text-xs text-slate-500">kandidater</p>
          </div>
        </div>
        <p className="mt-2 text-[10px] text-slate-500">Källa: BRF-Portalen · aktuellt {formatDateTime(stats.portal.asOf)}</p>
      </div>
    </div>
  );
}

const METRIC_COLORS: Record<string, string> = {
  dwellingsTotal: "#2563eb",
  dwellingsTenureBrf: "#16a34a",
};

export default function StatisticsPage() {
  const [overview, setOverview] = useState<StatisticsOverview | null>(null);
  const [municipalitiesStats, setMunicipalitiesStats] = useState<MunicipalityStatistics[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string>("ALL");
  // §DEL 2/4: när EN kommun är vald ska ALLA diagram alltid följa den, utan
  // en andra, frikopplad kommunväljare (den bristen dokumenterades i
  // före-analysen, BRF-020C2 DEL 1). En separat väljare behövs bara i
  // jämförelseläget ("Alla"), där det inte finns EN given kommun att rita.
  const [compareChartMunicipality, setCompareChartMunicipality] = useState<string | null>(null);
  const chartMunicipality = selected !== "ALL" ? selected : compareChartMunicipality;
  const [refreshing, setRefreshing] = useState(false);
  const [refreshMessage, setRefreshMessage] = useState<string | null>(null);

  const [dwellingsSeries, setDwellingsSeries] = useState<TimeSeriesResult | null>(null);
  const [tenureSeries, setTenureSeries] = useState<TimeSeriesResult | null>(null);
  const [buildingPeriodSeries, setBuildingPeriodSeries] = useState<TimeSeriesResult | null>(null);
  const [chartsLoading, setChartsLoading] = useState(false);

  async function loadAll() {
    setLoading(true);
    setError(null);
    try {
      const [ov, munis] = await Promise.all([fetchStatisticsOverview(), fetchAllMunicipalitiesStatistics()]);
      setOverview(ov);
      setMunicipalitiesStats(munis);
      setCompareChartMunicipality((prev) => prev ?? (munis.length > 0 ? munis[0].code : null));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Kunde inte hämta statistik. Kontrollera att backend körs på port 4100.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    async function run() {
      await loadAll();
    }
    run();
  }, []);

  useEffect(() => {
    if (!chartMunicipality) return;
    const municipalityCode = chartMunicipality;
    let cancelled = false;
    async function run() {
      setChartsLoading(true);
      const [dwellings, tenure, buildingPeriod] = await Promise.all([
        fetchStatisticsTimeSeries("DWELLINGS_TOTAL" as OfficialStatisticMetric, municipalityCode).catch(() => null),
        fetchStatisticsTimeSeries("DWELLINGS_TENURE_BRF" as OfficialStatisticMetric, municipalityCode).catch(() => null),
        fetchStatisticsTimeSeries("DWELLINGS_BY_BUILDING_PERIOD" as OfficialStatisticMetric, municipalityCode).catch(() => null),
      ]);
      if (cancelled) return;
      setDwellingsSeries(dwellings);
      setTenureSeries(tenure);
      setBuildingPeriodSeries(buildingPeriod);
      setChartsLoading(false);
    }
    run();
    return () => {
      cancelled = true;
    };
  }, [chartMunicipality]);

  async function handleRefresh() {
    setRefreshing(true);
    setRefreshMessage(null);
    try {
      const summary = await refreshScbStatistics();
      const failedMetrics = summary.metrics.filter((m) => m.error);
      setRefreshMessage(
        failedMetrics.length > 0
          ? `Uppdaterat med fel för ${failedMetrics.length} mått (se konsolen/backend-loggen). Nya: ${summary.inserted}, ändrade: ${summary.updated}.`
          : `Klart. Nya: ${summary.inserted}, ändrade: ${summary.updated}, oförändrade: ${summary.unchanged} (senaste period: ${summary.latestPeriod ?? "–"}).`,
      );
      await loadAll();
    } catch (err) {
      setRefreshMessage(err instanceof ApiError ? `Uppdatering misslyckades: ${err.message}` : "Uppdatering misslyckades.");
    } finally {
      setRefreshing(false);
    }
  }

  const municipalityOptions = overview?.municipalities ?? [];
  const selectedStats = useMemo(
    () => municipalitiesStats.find((m) => m.code === selected) ?? null,
    [municipalitiesStats, selected],
  );
  const chartMunicipalityName = municipalityOptions.find((m) => m.code === chartMunicipality)?.name ?? "";

  const shareSeriesPoints = useMemo(() => {
    const totalByPeriod = new Map((dwellingsSeries?.points ?? []).map((p) => [p.period, p.value]));
    return (tenureSeries?.points ?? [])
      .filter((p) => totalByPeriod.get(p.period))
      .map((p) => ({ period: p.period, value: (p.value / (totalByPeriod.get(p.period) ?? 1)) * 100 }));
  }, [dwellingsSeries, tenureSeries]);

  const dwellingsChange = useMemo(() => computeChange(dwellingsSeries?.points ?? []), [dwellingsSeries]);
  const tenureChange = useMemo(() => computeChange(tenureSeries?.points ?? []), [tenureSeries]);
  const shareChange = useMemo(() => computeChange(shareSeriesPoints), [shareSeriesPoints]);

  const buildingPeriodBars = useMemo(() => {
    if (!buildingPeriodSeries) return [];
    const latestPeriod = buildingPeriodSeries.points.reduce<string | null>(
      (max, p) => (max === null || p.period > max ? p.period : max),
      null,
    );
    if (!latestPeriod) return [];
    // SCB:s egna kategorier, oförändrade (§DEL 17) - sorterade i kronologisk ordning via en enkel nyckel.
    const order = ["-1930", "1931-1940", "1941-1950", "1951-1960", "1961-1970", "1971-1980", "1981-1990", "1991-2000", "2001-2010", "2011-2020", "2021-", "UPPG. SAKNAS"];
    return buildingPeriodSeries.points
      .filter((p) => p.period === latestPeriod)
      .sort((a, b) => order.indexOf(a.breakdown) - order.indexOf(b.breakdown))
      .map((p) => ({ label: p.breakdown, value: p.value }));
  }, [buildingPeriodSeries]);

  // §DEL 3: kompakt jämförelsediagram för "andel bostadsrätt" - värden kommer alltid från backend (tenureBrfShare, redan beräknat i statistics.service.ts).
  const shareComparisonBars = useMemo(
    () =>
      municipalitiesStats
        .filter((m) => m.scb.tenureBrfShare)
        .map((m) => ({ label: m.name, value: (m.scb.tenureBrfShare?.value ?? 0) * 100 })),
    [municipalitiesStats],
  );

  if (loading) {
    return <div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8 text-sm text-slate-500">Laddar statistik…</div>;
  }
  if (error) {
    return (
      <div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8">
        <p className="text-sm text-red-600">{error}</p>
      </div>
    );
  }

  const candidateStatusCounts = ALL_CANDIDATE_STATUSES.map((status) => ({
    status,
    count: selectedStats?.portal.candidatesByStatus[status] ?? 0,
  }));

  return (
    <div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8">
      <header className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Statistik</h1>
          <p className="mt-1 text-sm text-slate-500">Officiell kommunstatistik (SCB) och BRF-Portalens egna siffror</p>
        </div>
        <div className="flex flex-col items-end gap-1">
          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 shadow-sm hover:bg-slate-50 disabled:opacity-50"
          >
            {refreshing ? "Uppdaterar…" : "Uppdatera från SCB"}
          </button>
          {refreshMessage && <p className="max-w-xs text-right text-[11px] text-slate-500">{refreshMessage}</p>}
        </div>
      </header>

      {!overview?.scb.hasData && (
        <div className="mb-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Ingen SCB-statistik hämtad ännu. Klicka på &quot;Uppdatera från SCB&quot; ovan för att hämta den första
          snapshoten.
        </div>
      )}

      {/* Kommunväljare */}
      <div className="mb-6 flex flex-wrap gap-2" role="group" aria-label="Välj kommun">
        <button
          type="button"
          onClick={() => setSelected("ALL")}
          aria-pressed={selected === "ALL"}
          className={`rounded-full px-3 py-1.5 text-xs font-medium ${selected === "ALL" ? "bg-blue-600 text-white" : "bg-white text-slate-600 ring-1 ring-slate-300 hover:bg-slate-50"}`}
        >
          Alla
        </button>
        {municipalityOptions.map((m) => (
          <button
            key={m.code}
            type="button"
            onClick={() => setSelected(m.code)}
            aria-pressed={selected === m.code}
            className={`rounded-full px-3 py-1.5 text-xs font-medium ${selected === m.code ? "bg-blue-600 text-white" : "bg-white text-slate-600 ring-1 ring-slate-300 hover:bg-slate-50"}`}
          >
            {m.name}
          </button>
        ))}
      </div>

      {selected === "ALL" ? (
        <section className="mb-8" aria-labelledby="section-jamforelse">
          <SectionHeading id="section-jamforelse">Kommunjämförelse</SectionHeading>
          <div className="mb-4 grid grid-cols-1 gap-4 md:grid-cols-3">
            {municipalitiesStats.map((stats) => (
              <MunicipalityCard key={stats.code} stats={stats} />
            ))}
          </div>
          {shareComparisonBars.length > 0 && (
            <Panel title="Andel bostadsrätt - jämförelse">
              <BarChart
                bars={shareComparisonBars}
                formatValue={(v) => `${v.toFixed(1)} %`}
                color="#7c3aed"
                ariaLabel="Jämförelse av andel bostadsrätt per kommun"
              />
              <p className="mt-2 text-[11px] text-slate-500">
                Beräknat lokalt från SCB:s bostadsbestånd efter upplåtelseform (TAB824) för respektive kommun.
              </p>
            </Panel>
          )}
        </section>
      ) : (
        selectedStats && (
          <section className="mb-8" aria-labelledby="section-oversikt">
            <SectionHeading id="section-oversikt">Översikt</SectionHeading>
            <MunicipalityCard stats={selectedStats} />
          </section>
        )
      )}

      {/* Utveckling - alltid för EN vald kommun (§DEL 15: undvik oläsligt diagram med "Alla" valt) */}
      <section className="mb-8" aria-labelledby="section-utveckling">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <SectionHeading id="section-utveckling">
            Utveckling{chartMunicipalityName ? ` – ${chartMunicipalityName}` : ""}
          </SectionHeading>
          {selected === "ALL" && (
            <label className="flex items-center gap-2 text-xs text-slate-500">
              Visa utveckling för
              <select
                value={compareChartMunicipality ?? ""}
                onChange={(e) => setCompareChartMunicipality(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs text-slate-700"
              >
                {municipalityOptions.map((m) => (
                  <option key={m.code} value={m.code}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        {/* §DEL 5: deterministisk, matematiskt härledd förändringsinformation - ingen AI-analys. */}
        {!chartsLoading && (dwellingsChange || tenureChange || shareChange) && (
          <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
            {dwellingsChange && (
              <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
                <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                  Bostäder totalt sedan {dwellingsChange.firstPeriod}
                </p>
                <p className="mt-1 text-lg font-semibold tabular-nums text-slate-900">
                  {formatSignedNumber(dwellingsChange.delta)}
                  {dwellingsChange.pctChange !== null && (
                    <span className="ml-1.5 text-sm font-medium text-slate-500">{formatSignedPct(dwellingsChange.pctChange)}</span>
                  )}
                </p>
              </div>
            )}
            {tenureChange && (
              <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
                <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                  Bostadsrätter sedan {tenureChange.firstPeriod}
                </p>
                <p className="mt-1 text-lg font-semibold tabular-nums text-slate-900">
                  {formatSignedNumber(tenureChange.delta)}
                  {tenureChange.pctChange !== null && (
                    <span className="ml-1.5 text-sm font-medium text-slate-500">{formatSignedPct(tenureChange.pctChange)}</span>
                  )}
                </p>
              </div>
            )}
            {shareChange && (
              <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
                <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                  Andel bostadsrätt sedan {shareChange.firstPeriod}
                </p>
                <p className="mt-1 text-lg font-semibold tabular-nums text-slate-900">
                  {formatSignedPct(shareChange.delta, 1).replace("%", "procentenheter")}
                </p>
              </div>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Panel title="Bostadsbeståndets utveckling">
            {chartsLoading ? (
              <p className="py-8 text-center text-xs text-slate-400">Laddar…</p>
            ) : (
              <LineChart
                series={[
                  { label: "Bostäder totalt", color: METRIC_COLORS.dwellingsTotal, points: dwellingsSeries?.points.map((p) => ({ period: p.period, value: p.value })) ?? [] },
                  { label: "Bostadsrätter", color: METRIC_COLORS.dwellingsTenureBrf, points: tenureSeries?.points.map((p) => ({ period: p.period, value: p.value })) ?? [] },
                ]}
                formatValue={formatNumber}
                yAxisLabel="lägenheter"
                ariaLabel={`Bostadsbeståndets utveckling i ${chartMunicipalityName}, bostäder totalt och bostadsrätter, 1990 till senaste period`}
              />
            )}
            <p className="mt-2 text-[11px] text-slate-500">
              Källa: SCB (TAB824), 1990–{dwellingsSeries?.points.at(-1)?.period ?? "…"}.
            </p>
          </Panel>

          <Panel title="Andel bostadsrätt över tid">
            {chartsLoading ? (
              <p className="py-8 text-center text-xs text-slate-400">Laddar…</p>
            ) : (
              <LineChart
                series={[{ label: "Andel bostadsrätt", color: "#7c3aed", points: shareSeriesPoints }]}
                formatValue={(v) => `${v.toFixed(1)} %`}
                yAxisLabel="%"
                ariaLabel={`Andel bostadsrätt över tid i ${chartMunicipalityName}, beräknat lokalt från SCB:s bostadsbestånd`}
              />
            )}
            <p className="mt-2 text-[11px] text-slate-500" title="Beräknat lokalt: bostadsrätter / bostäder totalt (SCB:s bostadsbestånd efter upplåtelseform, TAB824).">
              Beräknat lokalt från SCB:s bostadsbestånd efter upplåtelseform (TAB824) - inte en egen SCB-tabell.
            </p>
          </Panel>
        </div>
      </section>

      <section className="mb-8" aria-labelledby="section-bostadsbestand">
        <SectionHeading id="section-bostadsbestand">
          Bostadsbestånd{chartMunicipalityName ? ` – ${chartMunicipalityName}` : ""}
        </SectionHeading>
        <Panel title={`Bostäder efter byggnadsperiod${chartMunicipalityName ? ` – ${chartMunicipalityName}` : ""}`}>
          {chartsLoading ? (
            <p className="py-8 text-center text-xs text-slate-400">Laddar…</p>
          ) : (
            <BarChart
              bars={buildingPeriodBars}
              formatValue={formatNumber}
              ariaLabel={`Bostäder efter byggnadsperiod i ${chartMunicipalityName}`}
            />
          )}
          <p className="mt-2 text-[11px] text-slate-500">
            Källa: SCB (TAB822), senaste period {buildingPeriodSeries?.points.at(-1)?.period ?? "–"}. Omfattar inte
            specialbostäder (avviker därför något från &quot;Bostäder totalt&quot; ovan, som en annan SCB-tabell ger).
          </p>
        </Panel>
      </section>

      {/* BRF-Portalen - tydligt separat, ALDRIG blandad med SCB-data (§DEL 6) */}
      {selected !== "ALL" && selectedStats && (
        <section className="mb-8" aria-labelledby="section-portalen">
          <SectionHeading id="section-portalen">BRF-Portalen</SectionHeading>
          <Panel title="Sammanfattning">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <StatCard label="Registrerade BRF" value={formatNumber(selectedStats.portal.brfCount)} />
              <StatCard label="Dokument" value={formatNumber(selectedStats.portal.documentCount)} />
              <StatCard label="Dokumentkandidater" value={formatNumber(selectedStats.portal.documentCandidateCount)} />
              <StatCard label="Totalt antal kandidater" value={formatNumber(selectedStats.portal.candidateCount)} />
            </div>
            <p className="mt-3 text-[10px] text-slate-500">Källa: BRF-Portalen · aktuellt {formatDateTime(selectedStats.portal.asOf)}</p>
          </Panel>

          {/* §DEL 7: kandidatstatus (granskningskö) - ALLA kända statusar visas, även 0, hämtat direkt ur BrfCandidateStatus-enumen (ingen gissning). */}
          <div className="mt-4">
            <Panel title="Kandidatstatus (granskningskö)">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {candidateStatusCounts.map(({ status, count }) => (
                  <StatCard key={status} label={BRF_CANDIDATE_STATUS_LABELS[status]} value={formatNumber(count)} />
                ))}
              </div>
            </Panel>
          </div>

          {/* §DEL 7: Bolagsverkets verifieringsutfall - en SEPARAT dimension (§BRF-019E), blandas aldrig ihop med candidateStatus ovan. */}
          <div className="mt-4">
            <Panel title="Bolagsverket-verifiering">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <StatCard
                  label={BRF_CANDIDATE_VERIFICATION_OUTCOME_LABELS.VERIFIED_BRF}
                  value={formatNumber(selectedStats.portal.verifiedBrfCandidateCount)}
                />
                <StatCard
                  label={BRF_CANDIDATE_VERIFICATION_OUTCOME_LABELS.NOT_BRF}
                  value={formatNumber(selectedStats.portal.notBrfCandidateCount)}
                />
                <StatCard
                  label={BRF_CANDIDATE_VERIFICATION_OUTCOME_LABELS.IDENTITY_CONFLICT}
                  value={formatNumber(selectedStats.portal.identityConflictCandidateCount)}
                />
              </div>
              <p className="mt-3 text-[11px] text-slate-500">
                Bekräftat av Bolagsverket - en annan dimension än kandidatstatusen ovan (en kandidat kan t.ex. vänta
                på mänsklig granskning trots att Bolagsverket redan bekräftat organisationsformen).
              </p>
            </Panel>
          </div>
        </section>
      )}

      {/* Källor - §DEL 9/10 */}
      {selected !== "ALL" && selectedStats && (
        <section className="mb-8" aria-labelledby="section-kallor">
          <SectionHeading id="section-kallor">Källor</SectionHeading>
          <Panel title="Källinformation">
            <dl className="divide-y divide-slate-100 text-sm">
              <div className="flex flex-wrap items-baseline justify-between gap-2 py-2">
                <dt className="text-slate-600">SCB · Folkmängd (TAB628)</dt>
                <dd className="text-right text-slate-500">
                  senaste period {selectedStats.scb.population?.period ?? "–"} · hämtad{" "}
                  {formatDateTime(selectedStats.scb.population?.fetchedAt ?? null)}
                  {isPeriodStale(selectedStats.scb.population?.period) && (
                    <span className="ml-1.5 text-amber-600">· äldre period</span>
                  )}
                </dd>
              </div>
              <div className="flex flex-wrap items-baseline justify-between gap-2 py-2">
                <dt className="text-slate-600">SCB · Bostadsbestånd/upplåtelseform (TAB824)</dt>
                <dd className="text-right text-slate-500">
                  senaste period {selectedStats.scb.dwellingsTotal?.period ?? "–"} · hämtad{" "}
                  {formatDateTime(selectedStats.scb.dwellingsTotal?.fetchedAt ?? null)}
                  {isPeriodStale(selectedStats.scb.dwellingsTotal?.period) && (
                    <span className="ml-1.5 text-amber-600">· äldre period</span>
                  )}
                </dd>
              </div>
              <div className="flex flex-wrap items-baseline justify-between gap-2 py-2">
                <dt className="text-slate-600">SCB · Byggnadsperiod (TAB822)</dt>
                <dd className="text-right text-slate-500">
                  senaste period {buildingPeriodSeries?.points.at(-1)?.period ?? "–"} · hämtad{" "}
                  {formatDateTime(buildingPeriodSeries?.fetchedAt ?? null)}
                  {isPeriodStale(buildingPeriodSeries?.points.at(-1)?.period) && (
                    <span className="ml-1.5 text-amber-600">· äldre period</span>
                  )}
                </dd>
              </div>
              <div className="flex flex-wrap items-baseline justify-between gap-2 py-2">
                <dt className="text-slate-600">Andel bostadsrätt (beräknad)</dt>
                <dd className="text-right text-slate-500" title={selectedStats.scb.tenureBrfShare?.definition}>
                  {selectedStats.scb.tenureBrfShare
                    ? "beräknad lokalt från TAB824 - inte en egen SCB-tabell"
                    : "ej tillgänglig"}
                </dd>
              </div>
              <div className="flex flex-wrap items-baseline justify-between gap-2 py-2">
                <dt className="text-slate-600">BRF-Portalen</dt>
                <dd className="text-right text-slate-500">lokal databas · aktuellt {formatDateTime(selectedStats.portal.asOf)}</dd>
              </div>
            </dl>
          </Panel>
        </section>
      )}

      <p className="text-[11px] text-slate-500">
        Ingen officiell BRF-population per kommun visas ännu - Företagsregistrets certifikatåtkomst väntar
        fortfarande på godkännande (se DOKUMENTATION.md, BRF-020B2). &quot;BRF i portalen&quot;/&quot;kandidater&quot; ovan är
        portalens egna siffror, inte en officiell coverage-andel.
      </p>
    </div>
  );
}
