"use client";

import Link from "next/link";
import { Suspense, useEffect, useMemo, useState } from "react";
import {
  ApiError,
  BRF_POPULATION_RUN_STATUS_LABELS,
  BRF_POPULATION_SOURCE_LABELS,
  BrfDiscoveryConfig,
  BrfPopulationDiscoveryRun,
  BrfPopulationPreview,
  BrfPopulationScopeType,
  DiscoveryScopeAuthorization,
  OfficialMunicipality,
  activateDiscoveryScope,
  fetchBrfDiscoveryConfig,
  fetchBrfPopulationRun,
  fetchDiscoveryScopeAuthorizations,
  fetchOfficialMunicipalities,
  listBrfPopulationRuns,
  previewBrfPopulationDiscovery,
  setDiscoveryScopeAuthorization,
  startBrfPopulationDiscovery,
} from "@/lib/api";

// BRF-019I DEL 14: "Kommun ej fastställd"/"Ort · X kommun" - ALDRIG en
// gissning, bara vad backend faktiskt kunnat verifiera (se
// scope-classification.ts).
const SCOPE_TYPE_LABELS: Record<BrfPopulationScopeType, string> = {
  MUNICIPALITY: "Kommun",
  LOCALITY: "Ort",
  UNKNOWN: "Typ ej fastställd",
};

function formatDateTime(value: string | null): string {
  if (!value) return "–";
  return new Date(value).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" });
}

// BRF-019H DEL 5/7: ENDAST en visningsjämförelse (case-/mellanslag-okänslig)
// för att ge en tidig UX-signal INNAN preview ens körts - den faktiska
// spärren och den fulla klassificeringen avgörs alltid av backend, se
// DiscoveryScopeStatus (§BRF-019I DEL 4/7).
function scopeMatches(a: string, b: string): boolean {
  return a.trim().toLocaleLowerCase("sv-SE") === b.trim().toLocaleLowerCase("sv-SE");
}

/** BRF-019I DEL 4: "Mölnlycke / Ort · Härryda kommun", "Partille / Kommun", "X / Typ ej fastställd · Kommun ej fastställd". */
function formatScopeClassification(scopeType: BrfPopulationScopeType, municipalityName: string | null): string {
  if (scopeType === "MUNICIPALITY") return SCOPE_TYPE_LABELS.MUNICIPALITY;
  const kommunPart = municipalityName ? `${municipalityName} kommun` : "Kommun ej fastställd";
  return `${SCOPE_TYPE_LABELS[scopeType]} · ${kommunPart}`;
}

function RunStatusBadge({ status }: { status: BrfPopulationDiscoveryRun["status"] }) {
  const styles: Record<string, string> = {
    PENDING: "bg-slate-100 text-slate-600",
    RUNNING: "bg-blue-100 text-blue-700",
    COMPLETED: "bg-green-100 text-green-700",
    FAILED: "bg-red-100 text-red-700",
  };
  return (
    <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${styles[status]}`}>
      {BRF_POPULATION_RUN_STATUS_LABELS[status]}
    </span>
  );
}

/** BRF-019H DEL 9: ALLA befintliga run-fält, inga gissade metrics. Visas BÅDE under en pågående körning och efter avslut. */
function RunMetrics({ run }: { run: BrfPopulationDiscoveryRun }) {
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      <div>
        <p className="text-xs text-slate-500">Population</p>
        <p className="text-lg font-semibold text-slate-900">{run.totalBrfRecords}</p>
      </div>
      <div>
        <p className="text-xs text-slate-500">Redan i portalen</p>
        <p className="text-lg font-semibold text-slate-900">{run.exactMatches}</p>
      </div>
      <div>
        <p className="text-xs text-slate-500">Nya kandidater</p>
        <p className="text-lg font-semibold text-green-700">{run.newCandidates}</p>
      </div>
      <div>
        <p className="text-xs text-slate-500">Konflikter</p>
        <p className="text-lg font-semibold text-amber-700">{run.conflicts}</p>
      </div>
      <div>
        <p className="text-xs text-slate-500">Verifierade BRF (Bolagsverket)</p>
        <p className="text-lg font-semibold text-slate-900">{run.verifiedBrf}</p>
      </div>
      <div>
        <p className="text-xs text-slate-500">Ej BRF (Bolagsverket)</p>
        <p className="text-lg font-semibold text-slate-900">{run.notBrf}</p>
      </div>
      <div>
        <p className="text-xs text-slate-500">Kan inte verifieras</p>
        <p className="text-lg font-semibold text-slate-900">{run.notVerifiable}</p>
      </div>
      <div>
        <p className="text-xs text-slate-500">Verifieringsfel</p>
        <p className="text-lg font-semibold text-amber-700">{run.lookupErrors}</p>
      </div>
      <div>
        <p className="text-xs text-slate-500">Väntar på verifiering</p>
        <p className="text-lg font-semibold text-slate-900">{run.verificationPending}</p>
      </div>
      <div>
        <p className="text-xs text-slate-500">Kandidater skapade</p>
        <p className="text-lg font-semibold text-green-700">{run.candidatesCreated}</p>
      </div>
    </div>
  );
}

export default function BrfPopulationDiscoveryPage() {
  return (
    <Suspense fallback={<div className="mx-auto max-w-5xl px-8 py-8 text-sm text-slate-500">Laddar…</div>}>
      <BrfPopulationDiscoveryInner />
    </Suspense>
  );
}

function BrfPopulationDiscoveryInner() {
  const [scopeInput, setScopeInput] = useState("");

  // BRF-019I2 DEL 6/7: kommun är MEDVETET ett separat fält från
  // sökområdet (§DEL 5/8) - svenskbrf.se söker fortfarande på postort, en
  // kommun kan mycket väl inte vara en giltig sökpostort själv (Härryda).
  const [municipalities, setMunicipalities] = useState<OfficialMunicipality[]>([]);
  const [municipalitiesLoading, setMunicipalitiesLoading] = useState(true);
  const [kommunInput, setKommunInput] = useState("");

  // BRF-019H DEL 1/13: backend är ALLTID source of truth för
  // produktionsspärren - hämtas en gång vid sidladdning, hårdkodas ALDRIG.
  const [config, setConfig] = useState<BrfDiscoveryConfig | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);

  // BRF-019I DEL 8: admin-listan över samtliga sökområden (aktiverade och
  // inaktiverade) - ger översikt/åtkomst utan att behöva skriva in varje
  // område igen.
  const [authorizations, setAuthorizations] = useState<DiscoveryScopeAuthorization[]>([]);
  const [authorizationsLoading, setAuthorizationsLoading] = useState(true);

  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] = useState<BrfPopulationPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  // BRF-019I DEL 9: aktivering kräver en EGEN, separat bekräftelsedialog -
  // helt skild från start-bekräftelsen (§DEL 10). Ingen auto-approve.
  const [confirmingActivate, setConfirmingActivate] = useState(false);
  const [activating, setActivating] = useState(false);
  const [activateError, setActivateError] = useState<string | null>(null);

  // BRF-019H DEL 6: en explicit bekräftelsesteg innan en skarp körning
  // startas - ingen auto-approve, användaren ska se exakt vad som kommer
  // hända innan den bekräftar.
  const [confirmingStart, setConfirmingStart] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [activeRun, setActiveRun] = useState<BrfPopulationDiscoveryRun | null>(null);

  const [history, setHistory] = useState<BrfPopulationDiscoveryRun[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [showAllHistory, setShowAllHistory] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    async function run() {
      try {
        const cfg = await fetchBrfDiscoveryConfig();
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

  // BRF-019I2 DEL 6: hämtas en gång - 290 kommuner är en liten, stabil lista.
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
      setAuthorizationsLoading(true);
      try {
        const res = await fetchDiscoveryScopeAuthorizations();
        if (!cancelled) setAuthorizations(res);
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

  // BRF-019H DEL 11: historik för DET AKTUELLA sökområdet (eller alla, om
  // "visa alla" är valt) - ingen ny historikmodell, samma
  // BrfPopulationDiscoveryRun/scopeValue som redan finns.
  useEffect(() => {
    let cancelled = false;
    async function run() {
      setHistoryLoading(true);
      try {
        const scopeMunicipality = !showAllHistory && scopeInput.trim() ? scopeInput.trim() : undefined;
        const res = await listBrfPopulationRuns({ page: 1, pageSize: 20, municipality: scopeMunicipality });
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
  }, [refreshToken, showAllHistory, scopeInput]);

  const trimmedScope = scopeInput.trim();
  // §DEL 7: tidig, INTE auktoritativ, UX-signal innan preview körts - den
  // fullständiga klassificeringen (scopeType/kommun) kommer alltid från
  // `preview.scope` efter en förhandsgranskning.
  const preClickAllowed =
    !!config && trimmedScope.length > 0 && config.productionAllowedMunicipalities.some((m) => scopeMatches(m, trimmedScope));

  // BRF-019I2 DEL 6: matchar bara EXAKT mot det officiella registret -
  // ingen fuzzy-gissning (§STOPP). "Ej fastställd" hellre än en gissning.
  const selectedMunicipality = useMemo(
    () => municipalities.find((m) => scopeMatches(m.name, kommunInput)) ?? null,
    [municipalities, kommunInput],
  );

  /**
   * BRF-019I2 DEL 6/7: kommunvalet är en INMATNINGSHJÄLP, inte en
   * geografisk gissning i klassificeringsmeningen (§STOPP: "ingen
   * automatisk postortsgissning") - den fyller BARA i ett REDIGERBART
   * startvärde i sökområdet (rimligt för de flesta kommuner, där
   * kommunnamnet också är en giltig postort), och användaren måste
   * fortfarande själv köra Förhandsgranska för att se om det faktiskt gav
   * träffar. Den AUKTORITATIVA kommunkopplingen kommer alltid från
   * `preview.scope` (backend), inte härifrån.
   */
  function handleKommunInputChange(value: string) {
    setKommunInput(value);
    const match = municipalities.find((m) => scopeMatches(m.name, value));
    if (match) {
      setScopeInput(match.name);
      setPreview(null);
      setActiveRun(null);
      setConfirmingStart(false);
      setConfirmingActivate(false);
    }
  }

  async function handlePreview() {
    setPreviewing(true);
    setPreviewError(null);
    setPreview(null);
    setActiveRun(null);
    setConfirmingStart(false);
    setConfirmingActivate(false);
    setActivateError(null);
    try {
      const res = await previewBrfPopulationDiscovery(trimmedScope);
      setPreview(res);
    } catch (err) {
      setPreviewError(err instanceof ApiError ? err.message : "Förhandsgranskningen misslyckades.");
    } finally {
      setPreviewing(false);
    }
  }

  // BRF-019I DEL 9/17: skapar/uppdaterar en authorization - startar ALDRIG
  // en discovery-run. Två helt separata handlingar, även på backend-nivå.
  async function handleConfirmActivate() {
    if (!preview) return;
    setConfirmingActivate(false);
    setActivating(true);
    setActivateError(null);
    try {
      const auth = await activateDiscoveryScope(preview.scope.provider, preview.scope.scopeValue);
      setPreview({
        ...preview,
        scope: {
          ...preview.scope,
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

  // BRF-019I DEL 11: inaktivering påverkar ENDAST framtida start() - rör
  // aldrig gamla runs/kandidater/Brf/provenance.
  async function handleDeactivate(id: string) {
    setActivating(true);
    setActivateError(null);
    try {
      const auth = await setDiscoveryScopeAuthorization(id, false);
      if (preview?.scope.authorizationId === id) {
        setPreview({ ...preview, scope: { ...preview.scope, productionEnabled: auth.productionEnabled } });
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
      if (preview?.scope.authorizationId === id) {
        setPreview({ ...preview, scope: { ...preview.scope, productionEnabled: auth.productionEnabled } });
      }
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setActivateError(err instanceof ApiError ? err.message : "Aktivering misslyckades.");
    } finally {
      setActivating(false);
    }
  }

  // BRF-019C: körningen sker ASYNKRONT i backend (fire-and-forget) - denna
  // sida pollar och uppdaterar `activeRun` LÖPANDE (§DEL 9: "visa
  // körningen direkt på sidan"), inte bara det slutgiltiga resultatet.
  const POLL_INTERVAL_MS = 1500;
  const MAX_POLL_ATTEMPTS = 240; // ~6 minuter

  async function handleConfirmStart() {
    setConfirmingStart(false);
    setStarting(true);
    setStartError(null);
    try {
      const { runId } = await startBrfPopulationDiscovery(trimmedScope);
      setRefreshToken((t) => t + 1);
      let run = await fetchBrfPopulationRun(runId);
      setActiveRun(run);
      for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt += 1) {
        if (run.status === "COMPLETED" || run.status === "FAILED") break;
        await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
        run = await fetchBrfPopulationRun(runId);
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
    <div className="mx-auto max-w-5xl px-8 py-8">
      <Link href="/" className="mb-4 inline-block text-sm text-blue-600 hover:underline">
        ← Tillbaka till översikt
      </Link>

      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Population Discovery</h1>
        <p className="mt-1 text-sm text-slate-500">
          Hitta bostadsrättsföreningar inom ett geografiskt område och jämför mot BRF-Portalens register. Skapar
          aldrig en BRF automatiskt — nya föreningar landar som kandidater för mänsklig granskning.
        </p>
        {/* §DEL 12/14: dynamisk text baserad på backend, ingen föråldrad hårdkodning av vilket enda område som gäller. */}
        <p className="mt-2 text-sm text-slate-500">
          Förhandsgranskning kan göras för valfritt sökområde som providern stöder. Skarp discovery är endast
          tillgänglig för sökområden som aktiverats i backend
          {config && config.productionAllowedMunicipalities.length > 0 && (
            <>
              {" "}
              — just nu: <span className="font-medium text-slate-700">{config.productionAllowedMunicipalities.join(", ")}</span>
            </>
          )}
          .
        </p>
        {configError && <p className="mt-2 text-sm text-red-600">{configError}</p>}
      </header>

      <div className="mb-6 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-1 flex flex-wrap items-end gap-3">
          <div>
            {/* §DEL 6: sökbar kommun-dropdown - alla 290 kommuner, native <datalist> ger tangentbord/sökning/svenska tecken utan eget JS. */}
            <label htmlFor="kommun-input" className="mb-1 block text-xs font-medium text-slate-600">
              Kommun
            </label>
            <input
              id="kommun-input"
              list="kommun-options"
              value={kommunInput}
              onChange={(e) => handleKommunInputChange(e.target.value)}
              className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
              placeholder={municipalitiesLoading ? "Laddar kommuner…" : "Sök eller välj kommun…"}
              disabled={municipalitiesLoading}
            />
            <datalist id="kommun-options">
              {municipalities.map((m) => (
                <option key={m.code} value={m.name} />
              ))}
            </datalist>
            {/* §DEL 6: "När kommun väljs: visa kommunnamn och kommunkod." */}
            {selectedMunicipality && (
              <p className="mt-1 text-[11px] text-slate-500">
                {selectedMunicipality.name} · kommunkod {selectedMunicipality.code}
                {selectedMunicipality.countyName && <> · {selectedMunicipality.countyName}</>}
              </p>
            )}
          </div>
          <div>
            {/* §DEL 14: "Sökområde", inte ovillkorligen "Kommun". §DEL 7: separat fält - provider-scope är INTE nödvändigtvis samma som kommunen. */}
            <label htmlFor="scope-input" className="mb-1 block text-xs font-medium text-slate-600">
              Sökområde / postort
            </label>
            <input
              id="scope-input"
              value={scopeInput}
              onChange={(e) => {
                setScopeInput(e.target.value);
                setPreview(null);
                setActiveRun(null);
                setConfirmingStart(false);
                setConfirmingActivate(false);
              }}
              className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
              placeholder="t.ex. Göteborg, Mölndal, Partille, Mölnlycke…"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">Provider</label>
            <div className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1.5 text-sm text-slate-600">
              {BRF_POPULATION_SOURCE_LABELS.SVENSKBRF_DIRECTORY}
            </div>
          </div>
          <button
            onClick={handlePreview}
            disabled={previewing || !trimmedScope}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {previewing ? "Förhandsgranskar…" : "Förhandsgranska"}
          </button>
        </div>
        {/* §DEL 7: tydligt för användaren att provider-scope inte nödvändigtvis är samma sak som kommunen. */}
        <p className="mb-3 text-[11px] text-slate-400">
          Kommun väljs ur det officiella registret ({municipalities.length || 290} st) och fyller i ett startförslag i
          Sökområde - men providern söker på POSTORT, inte kommun, så justera Sökområde vid behov (t.ex. kommun
          Härryda, sökområde Mölnlycke).
        </p>

        {/* §DEL 5/7: en tidig, ej auktoritativ signal INNAN preview körts. */}
        {trimmedScope && config && !preview && (
          <p
            className={`mb-3 rounded-md px-3 py-2 text-xs ${preClickAllowed ? "bg-green-50 text-green-800" : "bg-amber-50 text-amber-800"}`}
          >
            {preClickAllowed
              ? `✓ Skarp discovery tillåten för ${trimmedScope}.`
              : `Förhandsgranskning är tillåten för ${trimmedScope}. Skarp discovery är inte aktiverad för detta sökområde.`}
          </p>
        )}

        {previewError && <p className="mb-3 text-sm text-red-600">{previewError}</p>}

        {preview && (
          <>
            {/* §DEL 8: sökområdets klassificering + aktiveringsstatus. */}
            <div className="mb-4 rounded-lg border border-slate-200 bg-white p-4 text-sm shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-base font-semibold text-slate-900">{preview.scope.scopeValue}</p>
                  <p className="text-xs text-slate-500">
                    {formatScopeClassification(preview.scope.scopeType, preview.scope.municipalityName)}
                  </p>
                  <p className="text-xs text-slate-500">Provider: {BRF_POPULATION_SOURCE_LABELS[preview.scope.provider]}</p>
                </div>
                <div className="text-right">
                  <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400">Skarp discovery</p>
                  <p className={`text-sm font-semibold ${preview.scope.productionEnabled ? "text-green-700" : "text-slate-500"}`}>
                    {preview.scope.productionEnabled ? "Aktiverad" : "Ej aktiverad"}
                  </p>
                  <div className="mt-2">
                    {preview.scope.productionEnabled ? (
                      <button
                        onClick={() => preview.scope.authorizationId && handleDeactivate(preview.scope.authorizationId)}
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
                        Aktivera skarp discovery
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* §DEL 9: EGEN bekräftelsedialog för aktivering - skild från start-bekräftelsen. */}
              {confirmingActivate && (
                <div className="mt-3 rounded-lg border border-blue-200 bg-blue-50 p-3 text-xs">
                  <p className="mb-2 font-medium text-blue-900">Aktivera skarp discovery?</p>
                  <dl className="mb-2 space-y-0.5 text-blue-900">
                    <div>
                      <dt className="inline font-medium">Sökområde: </dt>
                      <dd className="inline">{preview.scope.scopeValue}</dd>
                    </div>
                    <div>
                      <dt className="inline font-medium">Kommun: </dt>
                      <dd className="inline">{preview.scope.municipalityName ?? "ej fastställd"}</dd>
                    </div>
                    <div>
                      <dt className="inline font-medium">Provider: </dt>
                      <dd className="inline">{BRF_POPULATION_SOURCE_LABELS[preview.scope.provider]}</dd>
                    </div>
                  </dl>
                  <p className="mb-3 text-blue-800">
                    Detta gör det möjligt att skapa kandidater från området. Ingen discovery startas automatiskt.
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
              <p className="mb-2 font-medium text-slate-800">Förhandsgranskning — {preview.municipality}</p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                <div>
                  <p className="text-xs text-slate-500">Population hittad</p>
                  <p className="text-lg font-semibold text-slate-900">{preview.populationCount}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Befintliga BRF-träffar</p>
                  <p className="text-lg font-semibold text-slate-900">{preview.existingMatchCount}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Potentiellt nya kandidater</p>
                  <p className="text-lg font-semibold text-green-700">{preview.newCandidateCount}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Identitetskonflikter</p>
                  <p className="text-lg font-semibold text-amber-700">{preview.conflictCount}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Tekniska fel</p>
                  <p className="text-lg font-semibold text-slate-900">0</p>
                </div>
              </div>

              {/* §DEL 4/13: read-only detaljlista - namn/org.nr/källa/matchningsresultat, ingenting persisterat. */}
              {preview.newCandidates.length > 0 && (
                <div className="mt-4">
                  <p className="mb-1.5 text-xs font-medium text-slate-600">
                    Visar {preview.newCandidates.length} av {preview.newCandidateCount} potentiella kandidater.
                  </p>
                  <div className="max-h-64 overflow-y-auto rounded-md border border-slate-200 bg-white">
                    <table className="w-full text-left text-xs">
                      <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 uppercase tracking-wide text-slate-500">
                        <tr>
                          <th className="px-2 py-1.5 font-medium">Namn</th>
                          <th className="px-2 py-1.5 font-medium">Organisationsnummer</th>
                          <th className="px-2 py-1.5 font-medium">Matchningsresultat</th>
                          <th className="px-2 py-1.5 font-medium">Källa</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {preview.newCandidates.map((c, i) => (
                          <tr key={`${c.organisationNumber ?? "okänt"}-${i}`}>
                            <td className="px-2 py-1 text-slate-800">{c.name}</td>
                            <td className="px-2 py-1 text-slate-600">{c.organisationNumber ?? "–"}</td>
                            <td className="px-2 py-1 text-slate-600">{c.matchResult}</td>
                            <td className="px-2 py-1 text-slate-600">{BRF_POPULATION_SOURCE_LABELS[c.source]}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {preview.newCandidatesTruncated && (
                    <p className="mt-1 text-[11px] text-slate-400">
                      Starta discovery för att skapa samtliga {preview.newCandidateCount} kandidater.
                    </p>
                  )}
                </div>
              )}
            </div>
          </>
        )}

        {/* §DEL 10: starta-knappen kräver aktiverad authorization OCH har sin EGEN, separata bekräftelsedialog. */}
        {preview && preview.scope.productionEnabled && !confirmingStart && !activeRun && (
          <button
            onClick={() => setConfirmingStart(true)}
            disabled={starting}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Starta discovery
          </button>
        )}

        {/* §DEL 6/10: explicit bekräftelse - visar sökområde + preview-resultat, ingen auto-approve. */}
        {confirmingStart && preview && (
          <div className="rounded-lg border border-blue-200 bg-blue-50 p-4 text-sm">
            <p className="mb-3 text-blue-900">
              Du är på väg att skapa upp till <strong>{preview.newCandidateCount}</strong> nya kandidater för{" "}
              <strong>{preview.municipality}</strong>. Befintliga BRF-rader ändras inte.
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

        {startError && <p className="mt-3 text-sm text-red-600">{startError}</p>}

        {/* §DEL 9: körningen visas LÖPANDE, inte bara efter att den är klar. */}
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
              <RunStatusBadge status={activeRun.status} />
              <p className="font-medium text-slate-900">{activeRun.scopeValue}</p>
              <p className="text-xs text-slate-500">
                startad {formatDateTime(activeRun.startedAt)}
                {activeRun.completedAt && <> · avslutad {formatDateTime(activeRun.completedAt)}</>}
              </p>
            </div>
            <RunMetrics run={activeRun} />
            {activeRun.errors > 0 && <p className="mt-2 text-xs text-red-600">{activeRun.errors} poster kunde inte bearbetas.</p>}
            {activeRun.errorMessage && <p className="mt-2 text-xs text-red-600">{activeRun.errorMessage}</p>}

            {/* §DEL 10: direktlänk till kandidaterna för DETTA sökområde. */}
            {activeRun.status === "COMPLETED" && (
              <Link
                href={`/brfs/candidates?municipality=${encodeURIComponent(activeRun.scopeValue)}`}
                className="mt-3 inline-block rounded-full bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100"
              >
                Visa kandidater för {activeRun.scopeValue} →
              </Link>
            )}
          </div>
        )}
      </div>

      {/* §DEL 8/16: admin-översikt - alla sökområden som någonsin aktiverats, med snabb av/på-växling. */}
      <div className="mb-6 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="mb-3 text-sm font-semibold text-slate-700">Aktiverade sökområden</h2>
        {authorizationsLoading && <p className="text-sm text-slate-500">Laddar…</p>}
        {!authorizationsLoading && authorizations.length === 0 && (
          <p className="text-sm text-slate-400">Inga sökområden har administrerats ännu.</p>
        )}
        {!authorizationsLoading && authorizations.length > 0 && (
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="py-1.5 pr-3 font-medium">Sökområde</th>
                <th className="py-1.5 pr-3 font-medium">Typ</th>
                <th className="py-1.5 pr-3 font-medium">Kommun</th>
                <th className="py-1.5 pr-3 font-medium">Provider</th>
                <th className="py-1.5 pr-3 font-medium">Status</th>
                <th className="py-1.5 pr-3 font-medium"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {authorizations.map((a) => (
                <tr key={a.id}>
                  <td className="py-1.5 pr-3 font-medium text-slate-900">{a.scopeValue}</td>
                  <td className="py-1.5 pr-3 text-slate-600">{SCOPE_TYPE_LABELS[a.scopeType]}</td>
                  <td className="py-1.5 pr-3 text-slate-600">{a.municipalityName ?? "ej fastställd"}</td>
                  <td className="py-1.5 pr-3 text-slate-600">{BRF_POPULATION_SOURCE_LABELS[a.provider]}</td>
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
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-700">
            Körningshistorik{!showAllHistory && trimmedScope ? ` — ${trimmedScope}` : ""}
          </h2>
          {trimmedScope && (
            <button
              onClick={() => setShowAllHistory((v) => !v)}
              className="text-xs font-medium text-blue-600 hover:underline"
            >
              {showAllHistory ? `Visa endast ${trimmedScope}` : "Visa alla sökområden"}
            </button>
          )}
        </div>
        {historyLoading && <p className="text-sm text-slate-500">Laddar…</p>}
        {!historyLoading && history.length === 0 && <p className="text-sm text-slate-400">Ingen körning ännu.</p>}
        {!historyLoading && history.length > 0 && (
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="py-1.5 pr-3 font-medium">Startad</th>
                <th className="py-1.5 pr-3 font-medium">Sökområde</th>
                <th className="py-1.5 pr-3 font-medium">Provider</th>
                <th className="py-1.5 pr-3 font-medium">Status</th>
                <th className="py-1.5 pr-3 font-medium">Population</th>
                <th className="py-1.5 pr-3 font-medium">Nya</th>
                <th className="py-1.5 pr-3 font-medium">Konflikter</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {history.map((run) => (
                <tr key={run.id}>
                  <td className="py-1.5 pr-3 whitespace-nowrap text-slate-600">{formatDateTime(run.startedAt)}</td>
                  <td className="py-1.5 pr-3 font-medium text-slate-900">{run.scopeValue}</td>
                  <td className="py-1.5 pr-3 text-slate-600">{BRF_POPULATION_SOURCE_LABELS[run.source]}</td>
                  <td className="py-1.5 pr-3">
                    <RunStatusBadge status={run.status} />
                  </td>
                  <td className="py-1.5 pr-3 text-slate-600">{run.totalBrfRecords}</td>
                  <td className="py-1.5 pr-3 text-green-700">{run.newCandidates}</td>
                  <td className="py-1.5 pr-3 text-amber-700">{run.conflicts}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
