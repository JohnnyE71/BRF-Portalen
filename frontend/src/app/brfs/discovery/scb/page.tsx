"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import {
  ApiError,
  BRF_POPULATION_RUN_STATUS_LABELS,
  BrfPopulationDiscoveryRun,
  DiscoveryScopeAuthorization,
  MunicipalityDiscoverySummary,
  OfficialMunicipality,
  ScbDiscoveryConfig,
  ScbPreviewItemsResponse,
  ScbPreviewRunSummary,
  activateDiscoveryScope,
  cancelScbPreviewRun,
  fetchDiscoveryScopeAuthorizations,
  fetchMunicipalityDiscoverySummary,
  fetchOfficialMunicipalities,
  fetchScbDiscoveryConfig,
  fetchScbPopulationRun,
  fetchScbPreviewItems,
  fetchScbPreviewRun,
  formatMunicipalityOptionLabel,
  listScbPopulationRuns,
  listScbPreviewRuns,
  mergeMunicipalitiesWithDiscoverySummary,
  setDiscoveryScopeAuthorization,
  startScbDiscovery,
  startScbPreview,
} from "@/lib/api";

/**
 * BRF-023B DEL 13/14: EGEN sida för SCB Företagsregister - medvetet SKILD
 * från /brfs/discovery (svenskbrf.se, se den sidans egen fil). SCB har en
 * annan, mycket enklare interaktionsmodell: ENDAST kommunval via en riktig
 * <select> (INGET fritext-sökområde/postort-fält - SCB:s API tar en äkta
 * kommunkod, aldrig en fritextort), ett count-steg FÖRE hämtning (DEL 5/9),
 * och ingen flersidig crawl-kvalitet att visa (ett enda API-anrop).
 */

const MATCH_RESULT_LABELS: Record<string, string> = {
  EXISTING_BRF: "Redan i portalen",
  EXISTING_CANDIDATE: "Redan en kandidat",
  NEW_CANDIDATE_POTENTIAL: "Potentiellt ny kandidat",
  IDENTITY_CONFLICT: "Identitetskonflikt",
  INVALID_ORG_NUMBER: "Ogiltigt org.nr",
};

const MATCH_RESULT_BADGE_STYLES: Record<string, string> = {
  EXISTING_BRF: "bg-slate-100 text-slate-600",
  EXISTING_CANDIDATE: "bg-blue-100 text-blue-700",
  NEW_CANDIDATE_POTENTIAL: "bg-green-100 text-green-700",
  IDENTITY_CONFLICT: "bg-amber-100 text-amber-700",
  INVALID_ORG_NUMBER: "bg-red-100 text-red-700",
};

function formatDateTime(value: string | null): string {
  if (!value) return "–";
  return new Date(value).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" });
}

function RunStatusBadge({ status }: { status: BrfPopulationDiscoveryRun["status"] }) {
  const styles: Record<string, string> = {
    PENDING: "bg-slate-100 text-slate-600",
    RUNNING: "bg-blue-100 text-blue-700",
    COMPLETED: "bg-green-100 text-green-700",
    FAILED: "bg-red-100 text-red-700",
    CANCELLED: "bg-amber-100 text-amber-700",
  };
  return (
    <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${styles[status]}`}>
      {BRF_POPULATION_RUN_STATUS_LABELS[status]}
    </span>
  );
}

export default function ScbPopulationDiscoveryPage() {
  return (
    <Suspense fallback={<div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8 text-sm text-slate-500">Laddar…</div>}>
      <ScbPopulationDiscoveryInner />
    </Suspense>
  );
}

function ScbPopulationDiscoveryInner() {
  // BRF-UI-DISCOVERY-SOURCE DEL 15: huvudsidans SCB-CTA länkar hit med
  // ?municipality=CODE - läses en gång, ren förifyllning (ingen automatisk
  // körning, DEL 4: "Ingen auto-promotion").
  const searchParams = useSearchParams();
  const municipalityParam = searchParams.get("municipality");

  const [municipalities, setMunicipalities] = useState<OfficialMunicipality[]>([]);
  const [municipalitiesLoading, setMunicipalitiesLoading] = useState(true);
  const [selectedMunicipalityCode, setSelectedMunicipalityCode] = useState(municipalityParam ?? "");
  const [discoverySummaries, setDiscoverySummaries] = useState<MunicipalityDiscoverySummary[]>([]);

  const [config, setConfig] = useState<ScbDiscoveryConfig | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);

  const [authorizations, setAuthorizations] = useState<DiscoveryScopeAuthorization[]>([]);
  const [authorizationsLoading, setAuthorizationsLoading] = useState(true);

  const [previewStarting, setPreviewStarting] = useState(false);
  const [previewRun, setPreviewRun] = useState<ScbPreviewRunSummary | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewItems, setPreviewItems] = useState<ScbPreviewItemsResponse | null>(null);
  const [previewCancelling, setPreviewCancelling] = useState(false);
  const [previewHistory, setPreviewHistory] = useState<ScbPreviewRunSummary[]>([]);
  const [previewRefreshToken, setPreviewRefreshToken] = useState(0);

  const [confirmingActivate, setConfirmingActivate] = useState(false);
  const [activating, setActivating] = useState(false);
  const [activateError, setActivateError] = useState<string | null>(null);

  const [confirmingStart, setConfirmingStart] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [activeRun, setActiveRun] = useState<BrfPopulationDiscoveryRun | null>(null);

  const [history, setHistory] = useState<BrfPopulationDiscoveryRun[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [refreshToken, setRefreshToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    async function run() {
      try {
        const cfg = await fetchScbDiscoveryConfig();
        if (!cancelled) setConfig(cfg);
      } catch (err) {
        if (!cancelled) {
          setConfigError(err instanceof ApiError ? err.message : "Kunde inte hämta konfiguration från backend.");
        }
      }
    }
    run();
    return () => {
      cancelled = true;
    };
  }, [refreshToken]);

  useEffect(() => {
    let cancelled = false;
    async function run() {
      setMunicipalitiesLoading(true);
      try {
        const res = await fetchOfficialMunicipalities();
        if (!cancelled) setMunicipalities(res);
      } catch {
        if (!cancelled) setMunicipalities([]);
      } finally {
        if (!cancelled) setMunicipalitiesLoading(false);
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
      try {
        const res = await fetchMunicipalityDiscoverySummary();
        if (!cancelled) setDiscoverySummaries(res);
      } catch {
        if (!cancelled) setDiscoverySummaries([]);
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
      setAuthorizationsLoading(true);
      try {
        const res = await fetchDiscoveryScopeAuthorizations();
        if (!cancelled) setAuthorizations(res.filter((a) => a.provider === "SCB_BUSINESS_REGISTRY"));
      } catch {
        if (!cancelled) setAuthorizations([]);
      } finally {
        if (!cancelled) setAuthorizationsLoading(false);
      }
    }
    run();
    return () => {
      cancelled = true;
    };
  }, [refreshToken]);

  // BRF-UI-DISCOVERY-SOURCE DEL 6/9/10/11: samma read-model/etikettformat som huvudsidan (/brfs/discovery) - alfabetisk sortering oförändrad.
  const municipalitiesWithSummary = useMemo(
    () => mergeMunicipalitiesWithDiscoverySummary(municipalities, discoverySummaries),
    [municipalities, discoverySummaries],
  );
  const selectedMunicipality = useMemo(
    () => municipalities.find((m) => m.code === selectedMunicipalityCode) ?? null,
    [municipalities, selectedMunicipalityCode],
  );
  const scope = selectedMunicipality?.name ?? "";

  // Historik för VALT kommunnamn - samma "scope = officiellt kommunnamn"-princip som backend (classifyScope).
  useEffect(() => {
    let cancelled = false;
    async function run() {
      if (!scope) {
        setPreviewHistory([]);
        setPreviewRun(null);
        return;
      }
      try {
        const res = await listScbPreviewRuns({ page: 1, pageSize: 10, scopeValue: scope });
        if (cancelled) return;
        setPreviewHistory(res.items);
        setPreviewRun((current) => {
          if (current && (current.status === "PENDING" || current.status === "RUNNING")) return current;
          return res.items[0] ?? null;
        });
      } catch {
        if (!cancelled) setPreviewHistory([]);
      }
    }
    run();
    return () => {
      cancelled = true;
    };
  }, [scope, previewRefreshToken]);

  useEffect(() => {
    if (!previewRun || (previewRun.status !== "PENDING" && previewRun.status !== "RUNNING")) return;
    let cancelled = false;
    const id = previewRun.id;
    const interval = setInterval(async () => {
      try {
        const fresh = await fetchScbPreviewRun(id);
        if (cancelled) return;
        setPreviewRun(fresh);
        if (fresh.status !== "PENDING" && fresh.status !== "RUNNING") {
          setPreviewRefreshToken((t) => t + 1);
        }
      } catch {
        // Ett enskilt pollningsanrop får inte krascha UI:t.
      }
    }, 1500);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewRun?.id, previewRun?.status]);

  useEffect(() => {
    let cancelled = false;
    const runId = previewRun?.id;
    const status = previewRun?.status;
    async function run() {
      if (!runId || (status !== "COMPLETED" && status !== "CANCELLED")) {
        setPreviewItems(null);
        return;
      }
      try {
        const res = await fetchScbPreviewItems(runId);
        if (!cancelled) setPreviewItems(res);
      } catch {
        if (!cancelled) setPreviewItems(null);
      }
    }
    run();
    return () => {
      cancelled = true;
    };
  }, [previewRun?.id, previewRun?.status]);

  useEffect(() => {
    let cancelled = false;
    async function run() {
      setHistoryLoading(true);
      try {
        const res = await listScbPopulationRuns({ page: 1, pageSize: 20, municipality: scope || undefined });
        if (!cancelled) setHistory(res.items);
      } catch {
        if (!cancelled) setHistory([]);
      } finally {
        if (!cancelled) setHistoryLoading(false);
      }
    }
    run();
    return () => {
      cancelled = true;
    };
  }, [refreshToken, scope]);

  function handleMunicipalitySelect(code: string) {
    setSelectedMunicipalityCode(code);
    setActiveRun(null);
    setConfirmingStart(false);
    setConfirmingActivate(false);
    setPreviewRun(null);
  }

  async function handleStartPreview() {
    if (!scope) return;
    setPreviewStarting(true);
    setPreviewError(null);
    setActiveRun(null);
    setConfirmingStart(false);
    setConfirmingActivate(false);
    setActivateError(null);
    try {
      const { id } = await startScbPreview(scope);
      const run = await fetchScbPreviewRun(id);
      setPreviewRun(run);
      setPreviewRefreshToken((t) => t + 1);
    } catch (err) {
      setPreviewError(err instanceof ApiError ? err.message : "Förhandsgranskningen kunde inte startas.");
    } finally {
      setPreviewStarting(false);
    }
  }

  async function handleCancelPreview() {
    if (!previewRun) return;
    setPreviewCancelling(true);
    try {
      const run = await cancelScbPreviewRun(previewRun.id);
      setPreviewRun(run);
    } catch (err) {
      setPreviewError(err instanceof ApiError ? err.message : "Kunde inte avbryta förhandsgranskningen.");
    } finally {
      setPreviewCancelling(false);
    }
  }

  async function handleConfirmActivate() {
    if (!previewRun) return;
    setConfirmingActivate(false);
    setActivating(true);
    setActivateError(null);
    try {
      const auth = await activateDiscoveryScope("SCB_BUSINESS_REGISTRY", previewRun.scope.scopeValue);
      setPreviewRun({
        ...previewRun,
        scope: {
          ...previewRun.scope,
          productionEnabled: auth.productionEnabled,
          authorizationId: auth.id,
          scopeType: auth.scopeType,
          municipalityCode: auth.municipalityCode,
          municipalityName: auth.municipalityName,
        },
      });
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setActivateError(err instanceof ApiError ? err.message : "Aktivering misslyckades.");
    } finally {
      setActivating(false);
    }
  }

  async function handleDeactivate(id: string) {
    setActivating(true);
    setActivateError(null);
    try {
      const auth = await setDiscoveryScopeAuthorization(id, false);
      if (previewRun?.scope.authorizationId === id) {
        setPreviewRun({ ...previewRun, scope: { ...previewRun.scope, productionEnabled: auth.productionEnabled } });
      }
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setActivateError(err instanceof ApiError ? err.message : "Inaktivering misslyckades.");
    } finally {
      setActivating(false);
    }
  }

  async function handleReactivateFromList(id: string) {
    setActivating(true);
    setActivateError(null);
    try {
      const auth = await setDiscoveryScopeAuthorization(id, true);
      if (previewRun?.scope.authorizationId === id) {
        setPreviewRun({ ...previewRun, scope: { ...previewRun.scope, productionEnabled: auth.productionEnabled } });
      }
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setActivateError(err instanceof ApiError ? err.message : "Aktivering misslyckades.");
    } finally {
      setActivating(false);
    }
  }

  const POLL_INTERVAL_MS = 1000;
  const MAX_POLL_ATTEMPTS = 120;

  async function handleConfirmStart() {
    if (!scope) return;
    setConfirmingStart(false);
    setStarting(true);
    setStartError(null);
    try {
      const { runId } = await startScbDiscovery(scope);
      setRefreshToken((t) => t + 1);
      let run = await fetchScbPopulationRun(runId);
      setActiveRun(run);
      for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt += 1) {
        if (run.status === "COMPLETED" || run.status === "FAILED") break;
        await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
        run = await fetchScbPopulationRun(runId);
        setActiveRun(run);
      }
      setRefreshToken((t) => t + 1);
      if (run.status === "FAILED") {
        setStartError(run.errorMessage ?? "Körningen misslyckades.");
      } else if (run.status !== "COMPLETED") {
        setStartError("Körningen tog för lång tid att slutföra — kontrollera körningshistoriken.");
      }
    } catch (err) {
      setStartError(err instanceof ApiError ? err.message : "Körningen misslyckades.");
    } finally {
      setStarting(false);
    }
  }

  return (
    <div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8">
      <Link href="/" className="mb-4 inline-block text-sm text-blue-600 hover:underline">
        ← Tillbaka till översikt
      </Link>

      {/* DEL 13/BRF-024A DEL 3: källväljare - länkar mellan de två helt separata providersidorna. */}
      <div className="mb-4 flex flex-wrap gap-2 text-sm">
        <Link href="/brfs/discovery" className="rounded-full border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-600 hover:bg-slate-50">
          SvenskBRF <span className="font-normal text-slate-400">(kompletterande katalogkälla)</span>
        </Link>
        <span className="rounded-full border border-blue-300 bg-blue-50 px-3 py-1.5 font-medium text-blue-700">
          SCB Företagsregister <span className="font-normal text-blue-600">(officiell populationskälla)</span>
        </span>
      </div>

      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Leta upp BRF:er via SCB Företagsregister</h1>
        <p className="mt-1 text-sm text-slate-500">
          SCB Företagsregister är BRF-Portalens officiella källa för att avgöra hur många bostadsrättsföreningar som
          faktiskt finns i en kommun. Hämtar bostadsrättsföreningar (juridisk form 53) direkt från SCB:s
          Företagsregister via ett äkta, certifikatautentiserat API — och jämför mot BRF-Portalens register. Skapar
          aldrig en BRF automatiskt.
        </p>
        <Link href="/brfs/population" className="mt-2 inline-block text-sm text-blue-600 hover:underline">
          Öppna populationsöversikt &amp; täckningsgrad →
        </Link>
        <p className="mt-2 text-sm text-slate-500">
          Skarp kandidatgenerering är endast tillgänglig för sökområden som aktiverats i backend
          {config && config.productionAllowedMunicipalities.length > 0 && (
            <>
              {" "}
              — just nu: <span className="font-medium text-slate-700">{config.productionAllowedMunicipalities.join(", ")}</span>
            </>
          )}
          .
        </p>
        {config && !config.previewEnabled && (
          <p className="mt-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
            SCB Företagsregister är inte konfigurerat i backend (certifikat/lösenord saknas) — förhandsgranskning
            och kandidatgenerering är inte tillgängliga just nu.
          </p>
        )}
        {configError && <p className="mt-2 text-sm text-red-600">{configError}</p>}
      </header>

      <div className="mb-6 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-1 flex flex-wrap items-end gap-3">
          <div>
            {/* DEL 13: ENDAST en <select> - inget fritext-sökområdesfält. SCB:s
                API tar en äkta 4-siffrig kommunkod, aldrig en fritextort. */}
            <label htmlFor="scb-kommun-select" className="mb-1 block text-xs font-medium text-slate-600">
              Kommun
            </label>
            <select
              id="scb-kommun-select"
              value={selectedMunicipalityCode}
              onChange={(e) => handleMunicipalitySelect(e.target.value)}
              className="w-full max-w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm sm:w-auto"
              disabled={municipalitiesLoading}
            >
              <option value="" disabled>
                {municipalitiesLoading ? "Laddar kommuner…" : "Välj kommun"}
              </option>
              {municipalitiesWithSummary.map((m) => (
                <option key={m.code} value={m.code}>
                  {formatMunicipalityOptionLabel(m)}
                </option>
              ))}
            </select>
            {selectedMunicipality && (
              <p className="mt-1 text-[11px] text-slate-500">
                {selectedMunicipality.name} · kommunkod {selectedMunicipality.code}
                {selectedMunicipality.countyName && <> · {selectedMunicipality.countyName}</>}
              </p>
            )}
          </div>
          <button
            onClick={handleStartPreview}
            disabled={
              previewStarting ||
              !scope ||
              !config?.previewEnabled ||
              previewRun?.status === "PENDING" ||
              previewRun?.status === "RUNNING"
            }
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {previewStarting ? "Startar…" : "Förhandsgranska"}
          </button>
        </div>
        <p className="mb-3 text-[11px] text-slate-400">
          SCB:s Företagsregister söker EXAKT inom vald kommun (säteskommun) — till skillnad från svenskbrf.se finns
          inget separat postort-begrepp här. Ett räkne-anrop görs alltid FÖRE hämtning; kommuner med fler än 2 000
          träffar stoppas automatiskt (SCB:s tekniska gräns per anrop).
        </p>

        {previewError && <p className="mb-3 text-sm text-red-600">{previewError}</p>}

        {previewRun && (
          <>
            <div className="mb-4 rounded-lg border border-slate-200 bg-white p-4 text-sm shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-base font-semibold text-slate-900">{previewRun.scope.scopeValue}</p>
                  <p className="text-xs text-slate-500">Provider: SCB Företagsregister</p>
                </div>
                <div className="text-right">
                  <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400">Skarp kandidatgenerering</p>
                  <p className={`text-sm font-semibold ${previewRun.scope.productionEnabled ? "text-green-700" : "text-slate-500"}`}>
                    {previewRun.scope.productionEnabled ? "Aktiverad" : "Ej aktiverad"}
                  </p>
                  <div className="mt-2">
                    {previewRun.scope.productionEnabled ? (
                      <button
                        onClick={() => previewRun.scope.authorizationId && handleDeactivate(previewRun.scope.authorizationId)}
                        disabled={activating}
                        className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                      >
                        Inaktivera
                      </button>
                    ) : (
                      <button
                        onClick={() => setConfirmingActivate(true)}
                        disabled={activating || confirmingActivate}
                        className="rounded-lg border border-blue-300 bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-50"
                      >
                        Aktivera skarp kandidatgenerering
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {confirmingActivate && (
                <div className="mt-3 rounded-lg border border-blue-200 bg-blue-50 p-3 text-xs">
                  <p className="mb-2 font-medium text-blue-900">Aktivera skarp kandidatgenerering?</p>
                  <p className="mb-3 text-blue-800">
                    Detta gör det möjligt att skapa kandidater från {previewRun.scope.scopeValue} via SCB
                    Företagsregister. Ingen körning startas automatiskt.
                  </p>
                  <div className="flex gap-2">
                    <button
                      onClick={handleConfirmActivate}
                      className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
                    >
                      Aktivera
                    </button>
                    <button
                      onClick={() => setConfirmingActivate(false)}
                      className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      Avbryt
                    </button>
                  </div>
                </div>
              )}
              {activateError && <p className="mt-2 text-xs text-red-600">{activateError}</p>}
            </div>

            <div className="mb-4 rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm">
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <span className="inline-block rounded-full bg-slate-700 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-white">
                  Förhandsgranskning · read-only
                </span>
                <RunStatusBadge status={previewRun.status} />
                <p className="font-medium text-slate-800">{previewRun.scopeValue}</p>
                <p className="text-xs text-slate-500">
                  startad {formatDateTime(previewRun.startedAt)}
                  {previewRun.completedAt && <> · avslutad {formatDateTime(previewRun.completedAt)}</>}
                </p>
                {(previewRun.status === "PENDING" || previewRun.status === "RUNNING") && !previewRun.cancelRequestedAt && (
                  <button
                    onClick={handleCancelPreview}
                    disabled={previewCancelling}
                    className="rounded-full border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    {previewCancelling ? "Avbryter…" : "Avbryt"}
                  </button>
                )}
              </div>
              <p className="mb-3 text-xs text-slate-500">
                Läser SCB:s verkliga count/hämta-svar men skriver ingenting till registret - skapar aldrig en
                kandidat eller BRF.
              </p>

              {previewRun.status === "FAILED" && previewRun.errorMessage && (
                <p className="mb-3 whitespace-pre-wrap text-xs text-red-600">{previewRun.errorMessage}</p>
              )}
              {previewRun.status === "CANCELLED" && (
                <p className="mb-3 text-xs text-amber-700">Förhandsgranskningen avbröts innan den slutfördes.</p>
              )}
              {previewRun.blockedTooLarge && (
                <p className="mb-3 rounded-md bg-red-50 px-3 py-2 text-xs text-red-700">
                  SCB rapporterar fler än 2 000 träffar för denna kommun - SCB:s API tillåter max 2 000 rader per
                  anrop. Kommunen kräver en separat partitioneringsstrategi som inte är implementerad ännu.
                </p>
              )}

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                <div>
                  <p className="text-xs text-slate-500">SCB-count (nämnare)</p>
                  <p className="text-lg font-semibold text-slate-900">{previewRun.populationTotal}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Redan i portalen</p>
                  <p className="text-lg font-semibold text-slate-900">{previewRun.existingBrfCount}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Redan en kandidat</p>
                  <p className="text-lg font-semibold text-blue-700">{previewRun.existingCandidateCount}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Potentiellt nya</p>
                  <p className="text-lg font-semibold text-green-700">{previewRun.newCandidatePotentialCount}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Identitetskonflikter</p>
                  <p className="text-lg font-semibold text-amber-700">{previewRun.identityConflictCount}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Ogiltigt org.nr</p>
                  <p className="text-lg font-semibold text-red-700">{previewRun.invalidOrgNumberCount}</p>
                </div>
              </div>

              {previewItems && previewItems.matches.length > 0 && (
                <div className="mt-4">
                  <p className="mb-1.5 text-xs font-medium text-slate-600">
                    Visar {previewItems.sampleCount} av {previewItems.totalCount} klassificerade poster.
                  </p>
                  <p className="mb-2 inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] text-amber-800">
                    Källa: SCB Företagsregister · Ej verifierat mot Bolagsverket
                  </p>
                  <div className="max-h-64 overflow-y-auto rounded-md border border-slate-200 bg-white">
                    <table className="w-full text-left text-xs">
                      <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 uppercase tracking-wide text-slate-500">
                        <tr>
                          <th className="px-2 py-1.5 font-medium">Namn</th>
                          <th className="px-2 py-1.5 font-medium">Organisationsnummer</th>
                          <th className="px-2 py-1.5 font-medium">Klassificering</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {previewItems.matches.map((c, i) => (
                          <tr key={`${c.organisationNumber ?? "okänt"}-${i}`}>
                            <td className="px-2 py-1 text-slate-800">{c.name}</td>
                            <td className="px-2 py-1 text-slate-600">{c.organisationNumber ?? "–"}</td>
                            <td className="px-2 py-1">
                              <span
                                className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-medium ${MATCH_RESULT_BADGE_STYLES[c.matchResult ?? ""] ?? "bg-slate-100 text-slate-600"}`}
                              >
                                {MATCH_RESULT_LABELS[c.matchResult ?? ""] ?? c.matchResult}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>

            {previewHistory.filter((p) => p.id !== previewRun.id).length > 0 && (
              <div className="mb-4 rounded-lg border border-slate-200 bg-white p-4 text-sm">
                <p className="mb-2 text-xs font-semibold text-slate-600">Tidigare förhandsgranskningar för {previewRun.scopeValue}</p>
                <ul className="divide-y divide-slate-100 text-xs">
                  {previewHistory
                    .filter((p) => p.id !== previewRun.id)
                    .map((p) => (
                      <li key={p.id} className="flex items-center justify-between gap-2 py-1.5">
                        <button onClick={() => setPreviewRun(p)} className="text-left text-blue-600 hover:underline">
                          {formatDateTime(p.startedAt)}
                        </button>
                        <div className="flex items-center gap-2">
                          <RunStatusBadge status={p.status} />
                          {p.status === "COMPLETED" && (
                            <span className="text-slate-500">{p.populationTotal.toLocaleString("sv-SE")} poster</span>
                          )}
                        </div>
                      </li>
                    ))}
                </ul>
              </div>
            )}
          </>
        )}

        {previewRun && previewRun.status === "COMPLETED" && previewRun.scope.productionEnabled && !confirmingStart && !activeRun && (
          <button
            onClick={() => setConfirmingStart(true)}
            disabled={starting}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Skapa kandidater från SCB
          </button>
        )}

        {confirmingStart && previewRun && (
          <div className="rounded-lg border border-blue-200 bg-blue-50 p-4 text-sm">
            <p className="mb-2 inline-block rounded-full bg-blue-700 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-white">
              Skarp kandidatgenerering · skapar kandidater
            </p>
            <p className="mb-3 text-blue-900">
              Du är på väg att skapa upp till <strong>{previewRun.newCandidatePotentialCount}</strong> nya kandidater
              för <strong>{previewRun.scopeValue}</strong> från SCB Företagsregister. Poster utan giltigt
              organisationsnummer ({previewRun.invalidOrgNumberCount} st) hoppas alltid över. Befintliga BRF-rader
              ändras inte.
            </p>
            <div className="flex gap-2">
              <button
                onClick={handleConfirmStart}
                className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
              >
                Bekräfta och starta
              </button>
              <button
                onClick={() => setConfirmingStart(false)}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Avbryt
              </button>
            </div>
          </div>
        )}

        {startError && <p className="mt-3 whitespace-pre-wrap text-sm text-red-600">{startError}</p>}

        {activeRun && (
          <div
            className={`mt-4 rounded-lg border p-4 text-sm ${
              activeRun.status === "COMPLETED"
                ? "border-green-200 bg-green-50"
                : activeRun.status === "FAILED"
                  ? "border-red-200 bg-red-50"
                  : "border-blue-200 bg-blue-50"
            }`}
          >
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <span className="inline-block rounded-full bg-blue-700 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-white">
                Skarp kandidatgenerering
              </span>
              <RunStatusBadge status={activeRun.status} />
              <p className="font-medium text-slate-900">{activeRun.scopeValue}</p>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div>
                <p className="text-xs text-slate-500">Population (SCB-count)</p>
                <p className="text-lg font-semibold text-slate-900">{activeRun.totalSourceRecords}</p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Kandidater skapade</p>
                <p className="text-lg font-semibold text-green-700">{activeRun.candidatesCreated}</p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Verifierade BRF (Bolagsverket)</p>
                <p className="text-lg font-semibold text-slate-900">{activeRun.verifiedBrf}</p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Verifieringsfel</p>
                <p className="text-lg font-semibold text-amber-700">{activeRun.lookupErrors}</p>
              </div>
            </div>
            {activeRun.errorMessage && <p className="mt-2 whitespace-pre-wrap text-xs text-red-600">{activeRun.errorMessage}</p>}

            {activeRun.status === "COMPLETED" && (
              <>
                <p className="mt-2 text-xs text-slate-500">
                  Hittade kandidater läggs först i granskningskön. Godkända kandidater måste därefter läggas till
                  som BRF.
                </p>
                <Link
                  href={`/brfs/candidates?municipality=${encodeURIComponent(activeRun.scopeValue)}`}
                  className="mt-2 inline-block rounded-full bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100"
                >
                  Visa kandidater för {activeRun.scopeValue} →
                </Link>
              </>
            )}
          </div>
        )}
      </div>

      <div className="mb-6 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="mb-3 text-sm font-semibold text-slate-700">Aktiverade sökområden (SCB Företagsregister)</h2>
        {authorizationsLoading && <p className="text-sm text-slate-500">Laddar…</p>}
        {!authorizationsLoading && authorizations.length === 0 && (
          <p className="text-sm text-slate-400">Inga sökområden har administrerats ännu.</p>
        )}
        {!authorizationsLoading && authorizations.length > 0 && (
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="py-1.5 pr-3 font-medium">Sökområde</th>
                <th className="py-1.5 pr-3 font-medium">Kommun</th>
                <th className="py-1.5 pr-3 font-medium">Status</th>
                <th className="py-1.5 pr-3 font-medium"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {authorizations.map((a) => (
                <tr key={a.id}>
                  <td className="py-1.5 pr-3 font-medium text-slate-900">{a.scopeValue}</td>
                  <td className="py-1.5 pr-3 text-slate-600">{a.municipalityName ?? "ej fastställd"}</td>
                  <td className="py-1.5 pr-3">
                    <span
                      className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${a.productionEnabled ? "bg-green-100 text-green-700" : "bg-slate-100 text-slate-600"}`}
                    >
                      {a.productionEnabled ? "Aktiverad" : "Inaktiverad"}
                    </span>
                  </td>
                  <td className="py-1.5 pr-3 text-right">
                    <button
                      onClick={() => (a.productionEnabled ? handleDeactivate(a.id) : handleReactivateFromList(a.id))}
                      disabled={activating}
                      className="text-xs font-medium text-blue-600 hover:underline disabled:opacity-50"
                    >
                      {a.productionEnabled ? "Inaktivera" : "Aktivera"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="mb-3 text-sm font-semibold text-slate-700">
          Körningshistorik (SCB Företagsregister){scope ? ` — ${scope}` : ""}
        </h2>
        {historyLoading && <p className="text-sm text-slate-500">Laddar…</p>}
        {!historyLoading && history.length === 0 && <p className="text-sm text-slate-400">Ingen körning ännu.</p>}
        {!historyLoading && history.length > 0 && (
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="py-1.5 pr-3 font-medium">Startad</th>
                <th className="py-1.5 pr-3 font-medium">Sökområde</th>
                <th className="py-1.5 pr-3 font-medium">Status</th>
                <th className="py-1.5 pr-3 font-medium">Population</th>
                <th className="py-1.5 pr-3 font-medium">Nya kandidater</th>
                <th className="py-1.5 pr-3 font-medium">Konflikter</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {history.map((run) => {
                const candidatesHref = `/brfs/candidates?municipality=${encodeURIComponent(run.scopeValue)}`;
                return (
                  <tr key={run.id} className="hover:bg-slate-50">
                    <td className="py-1.5 pr-3 whitespace-nowrap text-slate-600">{formatDateTime(run.startedAt)}</td>
                    <td className="py-1.5 pr-3 font-medium">
                      <Link href={candidatesHref} className="text-blue-700 hover:underline">
                        {run.scopeValue}
                      </Link>
                    </td>
                    <td className="py-1.5 pr-3">
                      <RunStatusBadge status={run.status} />
                    </td>
                    <td className="py-1.5 pr-3 text-slate-600">{run.totalBrfRecords}</td>
                    <td className="py-1.5 pr-3">
                      <Link href={candidatesHref} className="text-green-700 hover:underline">
                        {run.newCandidates}
                      </Link>
                    </td>
                    <td className="py-1.5 pr-3 text-amber-700">{run.conflicts}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
