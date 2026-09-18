"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import {
  ApiError,
  BRF_POPULATION_RUN_STATUS_LABELS,
  BRF_POPULATION_SOURCE_LABELS,
  BrfDiscoveryConfig,
  BrfPopulationDiscoveryRun,
  BrfPopulationScopeType,
  DiscoveryScopeAuthorization,
  MunicipalityDiscoverySummary,
  OfficialMunicipality,
  PreviewItemsResponse,
  PreviewRunSummary,
  activateDiscoveryScope,
  cancelPopulationPreviewRun,
  fetchBrfDiscoveryConfig,
  fetchBrfPopulationRun,
  fetchDiscoveryScopeAuthorizations,
  fetchMunicipalityDiscoverySummary,
  fetchOfficialMunicipalities,
  fetchPopulationPreviewItems,
  fetchPopulationPreviewRun,
  listBrfPopulationRuns,
  listPopulationPreviewRuns,
  mergeMunicipalitiesWithDiscoverySummary,
  refreshScbCountsForAllMunicipalities,
  setDiscoveryScopeAuthorization,
  startBrfPopulationDiscovery,
  startPopulationPreview,
} from "@/lib/api";
import { CombinedDiscoveryPanel } from "@/components/CombinedDiscoveryPanel";
import { MunicipalityCombobox } from "@/components/MunicipalityCombobox";

function formatCount(value: number): string {
  return value.toLocaleString("sv-SE");
}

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

// BRF-019J DEL 9: samma kategorier som backend persisterar (se
// PopulationErrorCategory) - kortfattade, begripliga svenska etiketter.
const ERROR_CATEGORY_LABELS: Record<string, string> = {
  TIMEOUT: "Timeout",
  HTTP_404: "HTTP 404 (sidan saknas)",
  REDIRECT_FAILURE: "Omdirigeringsfel",
  OTHER_HTTP_ERROR: "Övrigt hämtningsfel",
  PARSE_ERROR: "Tolkningsfel",
};

function formatTechnicalCoverage(value: number | null): string {
  if (value === null) return "–";
  return `${value.toLocaleString("sv-SE", { maximumFractionDigits: 1 })} %`;
}

interface RunProgress {
  /** null = indeterminat (vi vet ATT det pågår, men inte hur långt) - visas som en pulserande bar utan procent. */
  percent: number | null;
  label: string;
}

/**
 * Progressbar för en preview-körning (§DEL: "visa att körning görs").
 * Bygger ENDAST på räknare som redan persisteras löpande under körningen
 * (se onProgress i svenskbrf-population.provider.ts) - ALDRIG en gissad
 * procentsats. Detaljsidefasen är den ojämförligt mest tidskrävande delen
 * (en katalogsida är snabb, en detaljsida är ett eget nätverksanrop per
 * förening), så den används som huvudmåttet så snart antalet kända
 * poster (catalogEntriesFound) är känt.
 */
function computePreviewProgress(run: PreviewRunSummary): RunProgress {
  const q = run.quality;
  if (q.catalogEntriesFound > 0) {
    const percent = Math.min(
      100,
      Math.round((q.detailPagesAttempted / q.catalogEntriesFound) * 100),
    );
    return {
      percent,
      label: `Hämtar detaljsidor: ${q.detailPagesAttempted} av ${q.catalogEntriesFound}`,
    };
  }
  if (q.catalogPagesFetched > 0) {
    return {
      percent: null,
      label: `Läser katalogsidor… (${q.catalogPagesFetched} hämtade hittills)`,
    };
  }
  return { percent: null, label: "Startar…" };
}

/**
 * Progressbar för en skarp discovery-körning. `execute()` skriver INGEN
 * löpande "poster bearbetade"-räknare, men Bolagsverket-verifieringssteget
 * (den klart mest tidskrävande delen, rate-limiterad) GÖR det:
 * `verificationPending` minskar monotont mot 0 medan `verifiedBrf`/
 * `notBrf`/`notFound`/`notVerifiable`/`lookupErrors` växer - summan av
 * alla sex är alltså en KONSTANT (den ursprungliga totalen) genom hela
 * körningen, vilket ger en riktig, inte gissad, andel.
 */
function computeDiscoveryProgress(run: BrfPopulationDiscoveryRun): RunProgress {
  const totalVerification =
    run.verificationPending +
    run.verifiedBrf +
    run.notBrf +
    run.notFound +
    run.notVerifiable +
    run.lookupErrors;
  if (totalVerification > 0) {
    const processed = totalVerification - run.verificationPending;
    return {
      percent: Math.min(100, Math.round((processed / totalVerification) * 100)),
      label: `Verifierar mot Bolagsverket: ${processed} av ${totalVerification}`,
    };
  }
  if (run.totalBrfRecords > 0) {
    return {
      percent: null,
      label: `Bearbetar population (${run.totalBrfRecords} poster)…`,
    };
  }
  return { percent: null, label: "Startar…" };
}

function formatElapsedSeconds(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = clamped % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  // §krav: HH:MM:SS ENDAST bortom 59:59 - annars MM:SS.
  return h > 0 ? `${String(h).padStart(2, "0")}:${mm}:${ss}` : `${mm}:${ss}`;
}

/**
 * Löpande, LOKALT beräknad tidräknare - kräver INGEN backend-polling varje
 * sekund (§krav). Startpunkten är ALLTID den persisterade `startedAt` när
 * den finns - det är därför "navigera bort och tillbaka" fortsätter
 * korrekt istället för att börja om (samma princip som resten av sidans
 * polling-effekter: state härleds ur servertid, inte klientens egen
 * "när monterade jag"-tidpunkt). `localStartRef` täcker ENDAST det korta,
 * osannolika fönstret där en run-rad skulle sakna `startedAt` helt.
 */
function ElapsedTimer({
  startedAt,
  completedAt,
  status,
}: {
  startedAt: string | null;
  completedAt: string | null;
  status: string;
}) {
  const isRunning = status === "PENDING" || status === "RUNNING";
  // §krav: fallback ENDAST för det (osannolika) fallet att `startedAt`
  // saknas - lazy useState-initierare (körs EN gång vid montering, inte
  // vid varje render) håller detta rent enligt reglerna för render-purity.
  const [localStartMs] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());

  // §krav: uppdatera visningen varje sekund MEDAN körningen pågår - städas
  // bort både vid unmount OCH så fort körningen inte längre pågår (nytt
  // useEffect-varv med isRunning=false sätter aldrig ett nytt intervall).
  useEffect(() => {
    if (!isRunning) return;
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [isRunning]);

  const startMs = startedAt ? new Date(startedAt).getTime() : localStartMs;
  const endMs = !isRunning && completedAt ? new Date(completedAt).getTime() : now;
  const elapsedSeconds = (endMs - startMs) / 1000;

  return (
    <span className="inline-flex items-center gap-1 text-xs text-slate-500">
      <span className="text-slate-400">Förfluten tid:</span>
      {/* Fett + grönt MEDAN körningen pågår - tydligare "detta tickar just nu"-signal. Fryst efteråt återgår till diskret stil. */}
      <span
        className={
          isRunning
            ? "font-mono font-bold tabular-nums text-green-600"
            : "font-mono tabular-nums"
        }
      >
        {formatElapsedSeconds(elapsedSeconds)}
      </span>
    </span>
  );
}

/** Determinat (känd procent) eller indeterminat (pulserande) - aldrig en fabricerad siffra när vi inte vet. */
function ProgressBar({ percent, label }: RunProgress) {
  return (
    <div className="mt-2 mb-1">
      <p className="mb-1 text-xs text-slate-500">
        {label}
        {percent !== null && ` (${percent} %)`}
      </p>
      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
        {percent !== null ? (
          <div
            className="h-full rounded-full bg-blue-600 transition-all duration-500 ease-out"
            style={{ width: `${percent}%` }}
          />
        ) : (
          <div className="h-full w-full animate-pulse rounded-full bg-blue-400" />
        )}
      </div>
    </div>
  );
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
    CANCELLED: "bg-amber-100 text-amber-700",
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
  return <BrfPopulationDiscoveryInner />;
}

function BrfPopulationDiscoveryInner() {
  const [scopeInput, setScopeInput] = useState("");

  // BRF-019I2 DEL 6/7: kommun är MEDVETET ett separat fält från
  // sökområdet (§DEL 5/8) - svenskbrf.se söker fortfarande på postort, en
  // kommun kan mycket väl inte vara en giltig sökpostort själv (Härryda).
  const [municipalities, setMunicipalities] = useState<OfficialMunicipality[]>([]);
  const [municipalitiesLoading, setMunicipalitiesLoading] = useState(true);
  // BRF-019I3 DEL 2/4: lagrar kommunKODEN (unik, stabil select-value), inte
  // namnet - "" motsvarar den disabled "Välj kommun"-platshållaren, aldrig
  // förvalt (§DEL 4: "Ingen kommun ska väljas automatiskt").
  const [selectedMunicipalityCode, setSelectedMunicipalityCode] = useState("");

  // BRF-UI-DISCOVERY-SOURCE DEL 7/9/10/24: EN batchad hämtning (ingen
  // kommun × fråga) - SCB-population + LIVE portalstatus per kommun. Hämtas
  // en gång vid sidladdning (§DEL 7: "gör inte 290 live-SCB-anrop varje
  // gång dropdownen renderas" - detta ÄR redan bara en läsning av redan
  // persisterad data, aldrig ett SCB-anrop).
  const [discoverySummaries, setDiscoverySummaries] = useState<MunicipalityDiscoverySummary[]>([]);
  // UI/DATA-FIX DEL 7: explicit, mänskligt triggad global SCB-uppdatering -
  // ALDRIG automatisk vid sidladdning. Pollar om discoverySummaries medan
  // bakgrundsjobbet pågår, så listan fylls på löpande utan en egen
  // progress-modell (se municipality-discovery-summary.service.ts).
  const [scbRefreshing, setScbRefreshing] = useState(false);
  const [scbRefreshMessage, setScbRefreshMessage] = useState<string | null>(null);

  // BRF-019H DEL 1/13: backend är ALLTID source of truth för
  // produktionsspärren - hämtas en gång vid sidladdning, hårdkodas ALDRIG.
  const [config, setConfig] = useState<BrfDiscoveryConfig | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);

  // BRF-019I DEL 8: admin-listan över samtliga sökområden (aktiverade och
  // inaktiverade) - ger översikt/åtkomst utan att behöva skriva in varje
  // område igen.
  const [authorizations, setAuthorizations] = useState<DiscoveryScopeAuthorization[]>([]);
  const [authorizationsLoading, setAuthorizationsLoading] = useState(true);

  // BRF-019J DEL 4/5/15: förhandsgranskning är nu ett riktigt, persistent,
  // asynkront jobb - `previewRun` är den senast KÄNDA statusen (från ett
  // eget klick ELLER från senaste körning för samma scope, se
  // previewHistory-effekten nedan), inte ett engångssvar.
  const [previewStarting, setPreviewStarting] = useState(false);
  const [previewRun, setPreviewRun] = useState<PreviewRunSummary | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewItems, setPreviewItems] = useState<PreviewItemsResponse | null>(null);
  const [previewCancelling, setPreviewCancelling] = useState(false);

  // BRF-019J DEL 16: senaste previews för DET AKTUELLA sökområdet - visas
  // oavsett om användaren själv startade en denna session eller inte
  // (§DEL 15: "återvända, se senaste preview för samma scope").
  const [previewHistory, setPreviewHistory] = useState<PreviewRunSummary[]>([]);
  const [previewHistoryLoading, setPreviewHistoryLoading] = useState(true);
  const [previewRefreshToken, setPreviewRefreshToken] = useState(0);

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

  // BRF-UI-DISCOVERY-SOURCE DEL 7/24: samma engångshämtning-princip som
  // ovan - EN batchad läsning, inget SCB-anrop.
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

  // BRF-019J DEL 15/16: historik för DET AKTUELLA sökområdet - läses vid
  // varje scopebyte OCH efter varje `previewRefreshToken`-ökning (efter en
  // ny körning startas, eller när en polling-cykel avslutas). Den senaste
  // posten blir automatiskt `previewRun` - detta ÄR mekanismen bakom "kan
  // navigera bort och återvända, ser senaste preview för samma scope"
  // (§DEL 15): inget klientside-state krävs, bara ett omladdat scope.
  useEffect(() => {
    let cancelled = false;
    const scope = scopeInput.trim();
    async function run() {
      if (!scope) {
        setPreviewHistory([]);
        setPreviewRun(null);
        setPreviewHistoryLoading(false);
        return;
      }
      setPreviewHistoryLoading(true);
      try {
        const res = await listPopulationPreviewRuns({ page: 1, pageSize: 10, scopeValue: scope });
        if (cancelled) return;
        setPreviewHistory(res.items);
        setPreviewRun((current) => {
          // En redan spårad, ännu ej avslutad körning (t.ex. precis startad
          // av DENNA session) ska inte bytas ut av en äldre historikpost.
          if (current && (current.status === "PENDING" || current.status === "RUNNING")) return current;
          return res.items[0] ?? null;
        });
      } catch {
        if (!cancelled) setPreviewHistory([]);
      } finally {
        if (!cancelled) setPreviewHistoryLoading(false);
      }
    }
    run();
    return () => {
      cancelled = true;
    };
  }, [scopeInput, previewRefreshToken]);

  // BRF-019J DEL 5/11: pollar EN pågående preview-run tills den når ett
  // slutgiltigt status - HELT frikopplat från HTTP-requesten som startade
  // den (§DEL 11: klientdisconnect-regressionstestet). Om användaren
  // navigerar bort och tillbaka plockar effekten ovan upp samma
  // PENDING/RUNNING-rad igen och pollingen fortsätter naturligt.
  useEffect(() => {
    if (!previewRun || (previewRun.status !== "PENDING" && previewRun.status !== "RUNNING")) return;
    let cancelled = false;
    const id = previewRun.id;
    const interval = setInterval(async () => {
      try {
        const fresh = await fetchPopulationPreviewRun(id);
        if (cancelled) return;
        setPreviewRun(fresh);
        if (fresh.status !== "PENDING" && fresh.status !== "RUNNING") {
          setPreviewRefreshToken((t) => t + 1);
        }
      } catch {
        // Ett enskilt pollningsanrop får inte krascha UI:t - nästa
        // intervall försöker igen.
      }
    }, 2000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewRun?.id, previewRun?.status]);

  // BRF-019J DEL 8: sample-listan (matchade kandidater + felprover) hämtas
  // separat, ENDAST när körningen faktiskt har resultat att visa.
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
        const res = await fetchPopulationPreviewItems(runId);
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
  // `previewRun.scope` efter en förhandsgranskning.
  const preClickAllowed =
    !!config && trimmedScope.length > 0 && config.productionAllowedMunicipalities.some((m) => scopeMatches(m, trimmedScope));

  // BRF-019I2 DEL 6: matchar bara EXAKT mot det officiella registret -
  // ingen fuzzy-gissning (§STOPP). "Ej fastställd" hellre än en gissning.
  const selectedMunicipality = useMemo(
    () => municipalities.find((m) => m.code === selectedMunicipalityCode) ?? null,
    [municipalities, selectedMunicipalityCode],
  );

  // BRF-UI-DISCOVERY-SOURCE DEL 6/9/10/11: samma alfabetiska sortering som
  // ovan (DEL 11: ändra INTE ordningen efter BRF-antal) - bara berikad med
  // SCB-population + LIVE portalstatus per kommun.
  const municipalitiesWithSummary = useMemo(
    () => mergeMunicipalitiesWithDiscoverySummary(municipalities, discoverySummaries),
    [municipalities, discoverySummaries],
  );
  const selectedSummary = useMemo(
    () => discoverySummaries.find((s) => s.municipalityCode === selectedMunicipalityCode) ?? null,
    [discoverySummaries, selectedMunicipalityCode],
  );

  // BRF-052 DEL 2/4: den kombinerade "Hitta nya BRF-kandidater"-panelen
  // omfattas av SAMMA SCB_BUSINESS_REGISTRY-produktionsgodkännande som den
  // rena SCB-körningen (se backend, startCombinedDiscovery) - härlett direkt
  // ur samma authorizations-lista som admin-tabellen längre ner redan visar.
  const combinedProductionEnabled = useMemo(() => {
    if (!selectedMunicipality) return false;
    return authorizations.some(
      (a) =>
        a.provider === "SCB_BUSINESS_REGISTRY" &&
        a.productionEnabled &&
        scopeMatches(a.scopeValue, selectedMunicipality.name),
    );
  }, [authorizations, selectedMunicipality]);

  /**
   * BRF-019I2 DEL 6/7 (bekräftat oförändrat i BRF-019I3 DEL 5/9): kommunvalet
   * är en INMATNINGSHJÄLP, inte en geografisk gissning i
   * klassificeringsmeningen (§STOPP: "ingen automatisk postortsgissning") -
   * den fyller BARA i ett REDIGERBART startvärde i sökområdet (rimligt för de
   * flesta kommuner, där kommunnamnet också är en giltig postort), och
   * användaren måste fortfarande själv köra Förhandsgranska för att se om det
   * faktiskt gav träffar. Den AUKTORITATIVA kommunkopplingen kommer alltid
   * från `previewRun.scope` (backend), inte härifrån - preview/discovery
   * skickar ALDRIG kommunkoden, bara `scopeInput` (§DEL 9).
   */
  function handleMunicipalitySelect(code: string) {
    setSelectedMunicipalityCode(code);
    const match = municipalities.find((m) => m.code === code);
    if (match) {
      setScopeInput(match.name);
      setActiveRun(null);
      setConfirmingStart(false);
      setConfirmingActivate(false);
    }
  }

  // UI/DATA-FIX DEL 7: startar den befintliga, count-only SCB-uppdateringen
  // för samtliga kommuner (aldrig automatiskt, se knappen ovan). Pollar
  // GET discovery-summary var 3:e sekund medan jobbet pågår - varje kommun
  // dyker upp med sin siffra allteftersom backend hinner med den, ingen
  // separat progressmodell behövs (se municipality-discovery-summary.service.ts).
  async function handleRefreshScbCounts() {
    setScbRefreshMessage(null);
    try {
      const result = await refreshScbCountsForAllMunicipalities();
      if (!result.started) {
        setScbRefreshMessage(`Samtliga ${result.alreadyFresh} kommuner har redan en färsk (< 30 dagar) SCB-siffra.`);
        return;
      }
      setScbRefreshing(true);
      setScbRefreshMessage(
        `Uppdaterar ${result.toProcess} kommun(er) (${result.alreadyFresh} redan färska hoppas över)…`,
      );
      const pollInterval = setInterval(async () => {
        try {
          const summaries = await fetchMunicipalityDiscoverySummary();
          setDiscoverySummaries(summaries);
          const withCount = summaries.filter((s) => s.officialPopulation !== null).length;
          if (withCount >= summaries.length) {
            clearInterval(pollInterval);
            setScbRefreshing(false);
            setScbRefreshMessage(`Klart - samtliga ${summaries.length} kommuner har nu ett SCB BRF-antal.`);
          } else {
            setScbRefreshMessage(`Uppdaterar kommunstatistik… ${withCount} av ${summaries.length} klara.`);
          }
        } catch {
          // ett enskilt pollningsanrop får inte krascha UI:t - nästa intervall försöker igen.
        }
      }, 3000);
      // Säkerhetsstopp: sluta polla senast efter ~10 minuter (290 kommuner
      // à ~1 anrop/sekund tar normalt ~5 minuter, se scb-business-registry-config.ts).
      setTimeout(() => {
        clearInterval(pollInterval);
        setScbRefreshing(false);
      }, 10 * 60 * 1000);
    } catch (err) {
      setScbRefreshMessage(err instanceof ApiError ? err.message : "Kunde inte starta SCB-uppdateringen.");
    }
  }

  // BRF-019J DEL 4/5/15: startar ett persistent preview-jobb och returnerar
  // OMEDELBART ({ id, status: "PENDING" }) - crawlen körs i bakgrunden på
  // backend, HELT frikopplad från detta HTTP-anropets livscykel (§DEL 11).
  // Historik-effekten ovan plockar upp den nya raden (via
  // previewRefreshToken) och pollar den tills den når ett slutstatus.
  async function handleStartPreview() {
    setPreviewStarting(true);
    setPreviewError(null);
    setActiveRun(null);
    setConfirmingStart(false);
    setConfirmingActivate(false);
    setActivateError(null);
    try {
      const { id } = await startPopulationPreview(trimmedScope);
      const run = await fetchPopulationPreviewRun(id);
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
      const run = await cancelPopulationPreviewRun(previewRun.id);
      setPreviewRun(run);
    } catch (err) {
      setPreviewError(err instanceof ApiError ? err.message : "Kunde inte avbryta förhandsgranskningen.");
    } finally {
      setPreviewCancelling(false);
    }
  }

  // BRF-019I DEL 9/17: skapar/uppdaterar en authorization - startar ALDRIG
  // en discovery-run. Två helt separata handlingar, även på backend-nivå.
  async function handleConfirmActivate() {
    if (!previewRun) return;
    setConfirmingActivate(false);
    setActivating(true);
    setActivateError(null);
    try {
      const auth = await activateDiscoveryScope(previewRun.scope.provider, previewRun.scope.scopeValue);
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

  // BRF-019I DEL 11: inaktivering påverkar ENDAST framtida start() - rör
  // aldrig gamla runs/kandidater/Brf/provenance.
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
    <div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8">
      <Link href="/" className="mb-4 inline-block text-sm text-blue-600 hover:underline">
        ← Tillbaka till översikt
      </Link>

      <header className="mb-6">
        {/* BRF-019I3 DEL 1: nytt, användarvänligt sidnamn - URL/route oförändrad (/brfs/discovery). */}
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Leta upp &amp; lägg till BRF:er</h1>
        <p className="mt-1 text-sm text-slate-500">
          Hitta bostadsrättsföreningar inom ett geografiskt område och jämför mot BRF-Portalens register. Skapar
          aldrig en BRF automatiskt — nya föreningar landar som kandidater för mänsklig granskning.
        </p>
        {configError && <p className="mt-2 text-sm text-red-600">{configError}</p>}
      </header>

      {/* BRF-UI-DISCOVERY-SOURCE DEL 2/14: kort, begriplig källförklaring -
          INTE teknisk. Ersätter den tidigare enkla källväljar-pill-raden. */}
      <div className="mb-6 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm">
        <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Så används källorna</p>
        <dl className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <div>
            <dt className="font-medium text-slate-800">SCB Företagsregister</dt>
            <dd className="text-xs text-slate-600">Hittar vilka aktiva bostadsrättsföreningar som finns. Officiell populationskälla.</dd>
          </div>
          <div>
            <dt className="font-medium text-slate-800">Bolagsverket</dt>
            <dd className="text-xs text-slate-600">Verifierar organisationens juridiska identitet innan en kandidat skapas.</dd>
          </div>
          <div>
            <dt className="font-medium text-slate-800">SvenskBRF</dt>
            <dd className="text-xs text-slate-600">Kompletterar med katalog- och dokumentinformation.</dd>
          </div>
        </dl>
      </div>

      {/* BRF-UI-DISCOVERY-SOURCE DEL 6/13, UI/DATA-FIX DEL 9/11: delad,
          sökbar kommunväljare - samma val driver BÅDE SCB-CTA:n och
          SvenskBRF-sökområdet nedan. */}
      <div className="mb-6 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
          <label htmlFor="kommun-select" className="block text-xs font-medium text-slate-600">
            Kommun
          </label>
          <button
            type="button"
            onClick={handleRefreshScbCounts}
            disabled={scbRefreshing}
            className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
            title="Hämtar SCB BRF-antal för samtliga kommuner som saknar eller har en gammal (30+ dagar) siffra. Görs aldrig automatiskt."
          >
            {scbRefreshing ? "Uppdaterar kommunstatistik…" : "Uppdatera kommunstatistik"}
          </button>
        </div>
        <MunicipalityCombobox
          municipalities={municipalitiesWithSummary}
          value={selectedMunicipalityCode}
          onChange={handleMunicipalitySelect}
          loading={municipalitiesLoading}
        />
        {scbRefreshMessage && <p className="mt-1 text-[11px] text-slate-500">{scbRefreshMessage}</p>}
        {selectedMunicipality && (
          <p className="mt-1 text-[11px] text-slate-500">
            {selectedMunicipality.name} · kod {selectedMunicipality.code}
            {selectedMunicipality.countyName && <> · {selectedMunicipality.countyName}</>}
          </p>
        )}

        {/* BRF-UI-DISCOVERY-SOURCE DEL 13: "vald kommun"-sammanfattning - ENDAST verklig, redan hämtad data. */}
        {selectedMunicipality && (
          <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3">
            <p className="mb-2 text-sm font-semibold text-slate-900">{selectedMunicipality.name} kommun</p>
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div>
                <dt className="text-xs text-slate-500">SCB</dt>
                <dd className="text-sm font-medium text-slate-900">
                  {selectedSummary && selectedSummary.officialPopulation !== null
                    ? `${formatCount(selectedSummary.officialPopulation)} aktiva BRF`
                    : "SCB-data saknas"}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Registrerade i portalen</dt>
                <dd className="text-sm font-medium text-slate-900">{formatCount(selectedSummary?.registeredBrfCount ?? 0)}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Kända kandidater</dt>
                <dd className="text-sm font-medium text-slate-900">{formatCount(selectedSummary?.knownCandidateCount ?? 0)}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Saknas</dt>
                <dd className="text-sm font-medium text-slate-900">
                  {selectedSummary && selectedSummary.officialPopulation !== null && selectedSummary.coverageStatus !== "COUNT_ONLY"
                    ? formatCount(
                        Math.max(
                          0,
                          selectedSummary.officialPopulation -
                            selectedSummary.registeredBrfCount -
                            selectedSummary.knownCandidateCount,
                        ),
                      )
                    : "–"}
                </dd>
              </div>
            </dl>
            <p className="mt-2 text-[11px] text-slate-400">
              {selectedSummary?.lastCountedAt
                ? `SCB-population senast hämtad ${formatDateTime(selectedSummary.lastCountedAt)}.`
                : "SCB-population ej hämtad för denna kommun ännu."}
            </p>
          </div>
        )}
      </div>

      {/* BRF-052 DEL 2/8-13: den nya, primära "Hitta nya BRF-kandidater"-
          panelen - SCB följt av SvenskBRF-komplettering i EN körning med
          riktig stegvis progress. Ersätter INTE de separata förhands-
          granskningsflödena nedan (de finns kvar för den som vill
          inspektera KÄLLORNA VAR FÖR SIG innan en skarp körning), men är nu
          den rekommenderade vägen för att faktiskt skapa kandidater. */}
      <CombinedDiscoveryPanel key={trimmedScope} municipality={trimmedScope} productionEnabled={combinedProductionEnabled} />

      {/* BRF-UI-DISCOVERY-SOURCE DEL 4/15: SCB-förhandsgranskning - för den
          som vill inspektera SCB-populationen separat INNAN en skarp,
          kombinerad körning (panelen ovan). Ingen fejkad "Datakälla"-
          selector på samma route (§DEL 3) - en riktig länk till den
          befintliga, separata SCB-sidan, med vald kommun förifylld via
          query param. */}
      <div className="mb-6 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-sm font-semibold text-slate-700">
              Förhandsgranska SCB separat <span className="font-normal text-slate-400">— avancerat, läs-only</span>
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Inspektera SCB-populationen för kommunen utan att skapa några kandidater.
            </p>
          </div>
          <Link
            href={selectedMunicipality ? `/brfs/discovery/scb?municipality=${selectedMunicipality.code}` : "/brfs/discovery/scb"}
            className="whitespace-nowrap rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Förhandsgranska via SCB →
          </Link>
        </div>
      </div>

      <div className="mb-6 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        {/* BRF-UI-DISCOVERY-SOURCE DEL 3/5/15: SvenskBRF är MEDVETET kvar som
            en egen, separat sektion (samma route/formulär som tidigare) -
            ingen fejkad gemensam "Datakälla"-selector (§DEL 3), bara tydligt
            omdöpt/nedtonad relativt den kombinerade panelen ovan. */}
        <p className="mb-3 text-sm font-semibold text-slate-700">
          Förhandsgranska SvenskBRF separat{" "}
          <span className="font-normal text-slate-400">— avancerat, läs-only. Skarp komplettering sker automatiskt i panelen ovan.</span>
        </p>
        <div className="mb-1 flex flex-wrap items-end gap-3">
          <div>
            {/* §DEL 14: "Sökområde", inte ovillkorligen "Kommun". §DEL 7: separat fält - provider-scope är INTE nödvändigtvis samma som kommunen. Kommun väljs i den delade väljaren ovan (§DEL 6) och fyller i detta fält som ett REDIGERBART startvärde. */}
            <label htmlFor="scope-input" className="mb-1 block text-xs font-medium text-slate-600">
              Sökområde / postort
            </label>
            <input
              id="scope-input"
              value={scopeInput}
              onChange={(e) => {
                setScopeInput(e.target.value);
                setActiveRun(null);
                setConfirmingStart(false);
                setConfirmingActivate(false);
              }}
              className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
              placeholder="t.ex. Göteborg, Mölndal, Partille, Mölnlycke…"
            />
          </div>
          <div>
            {/* BRF-UI-DISCOVERY-SOURCE DEL 3: omdöpt från "Provider" - denna sektion HAR bara en källa, ingen selector. */}
            <label className="mb-1 block text-xs font-medium text-slate-600">Källa</label>
            <div className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1.5 text-sm text-slate-600">
              {BRF_POPULATION_SOURCE_LABELS.SVENSKBRF_DIRECTORY}
            </div>
          </div>
          <button
            onClick={handleStartPreview}
            disabled={previewStarting || !trimmedScope || previewRun?.status === "PENDING" || previewRun?.status === "RUNNING"}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {previewStarting ? "Startar…" : "Förhandsgranska via SvenskBRF"}
          </button>
        </div>
        {/* BRF-019I3 DEL 6: kort, användarvänlig hjälptext - samma budskap som §DEL 7 (BRF-019I2) men den efterfrågade, kortare formuleringen. */}
        <p className="mb-3 text-[11px] text-slate-400">
          Kommun används för geografisk struktur ({municipalities.length || 290} st, officiellt register). SvenskBRF
          söker efter postort, så sökområdet kan vara en annan ort inom kommunen (t.ex. kommun Härryda, sökområde
          Mölnlycke).
        </p>

        {/* §DEL 5/7: en tidig, ej auktoritativ signal INNAN preview körts. */}
        {trimmedScope && config && !previewRun && (
          <p
            className={`mb-3 rounded-md px-3 py-2 text-xs ${preClickAllowed ? "bg-green-50 text-green-800" : "bg-amber-50 text-amber-800"}`}
          >
            {preClickAllowed
              ? `✓ Skarp discovery tillåten för ${trimmedScope}.`
              : `Förhandsgranskning är tillåten för ${trimmedScope}. Skarp discovery är inte aktiverad för detta sökområde.`}
          </p>
        )}

        {previewError && <p className="mb-3 text-sm text-red-600">{previewError}</p>}

        {previewRun && (
          <>
            {/* §DEL 8: sökområdets klassificering + aktiveringsstatus. */}
            <div className="mb-4 rounded-lg border border-slate-200 bg-white p-4 text-sm shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-base font-semibold text-slate-900">{previewRun.scope.scopeValue}</p>
                  <p className="text-xs text-slate-500">
                    {formatScopeClassification(previewRun.scope.scopeType, previewRun.scope.municipalityName)}
                  </p>
                  <p className="text-xs text-slate-500">Provider: {BRF_POPULATION_SOURCE_LABELS[previewRun.scope.provider]}</p>
                </div>
                <div className="text-right">
                  <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400">Skarp discovery</p>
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
                      <dd className="inline">{previewRun.scope.scopeValue}</dd>
                    </div>
                    <div>
                      <dt className="inline font-medium">Kommun: </dt>
                      <dd className="inline">{previewRun.scope.municipalityName ?? "ej fastställd"}</dd>
                    </div>
                    <div>
                      <dt className="inline font-medium">Provider: </dt>
                      <dd className="inline">{BRF_POPULATION_SOURCE_LABELS[previewRun.scope.provider]}</dd>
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

            {/* §DEL 4/5/17: EGET kort, tydligt märkt READ-ONLY - får ALDRIG se ut som en "nästan skarp" körning. */}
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
                <ElapsedTimer
                  startedAt={previewRun.startedAt}
                  completedAt={previewRun.completedAt}
                  status={previewRun.status}
                />
              </div>
              <p className="mb-3 text-xs text-slate-500">
                Läser verkliga tal från källan men skriver ingenting till registret - skapar aldrig en kandidat eller BRF.
              </p>

              {(previewRun.status === "PENDING" || previewRun.status === "RUNNING") && (
                <div className="mb-3">
                  <div className="flex items-center gap-2">
                    <p className="text-xs text-blue-700">
                      Körningen fortsätter på backend även om du navigerar bort eller stänger fliken.
                    </p>
                    {!previewRun.cancelRequestedAt ? (
                      <button
                        onClick={handleCancelPreview}
                        disabled={previewCancelling}
                        className="rounded-full border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                      >
                        {previewCancelling ? "Avbryter…" : "Avbryt"}
                      </button>
                    ) : (
                      <span className="text-xs text-amber-700">Avbrytning begärd…</span>
                    )}
                  </div>
                  <ProgressBar {...computePreviewProgress(previewRun)} />
                </div>
              )}
              {previewRun.status === "FAILED" && previewRun.errorMessage && (
                <p className="mb-3 text-xs text-red-600">{previewRun.errorMessage}</p>
              )}
              {previewRun.status === "CANCELLED" && (
                <p className="mb-3 text-xs text-amber-700">Förhandsgranskningen avbröts innan den slutfördes.</p>
              )}

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                <div>
                  <p className="text-xs text-slate-500">Population hittad</p>
                  <p className="text-lg font-semibold text-slate-900">{previewRun.populationCount}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Befintliga BRF-träffar</p>
                  <p className="text-lg font-semibold text-slate-900">{previewRun.existingMatchCount}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Potentiellt nya kandidater</p>
                  <p className="text-lg font-semibold text-green-700">{previewRun.newCandidateCount}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Identitetskonflikter</p>
                  <p className="text-lg font-semibold text-amber-700">{previewRun.conflictCount}</p>
                </div>
                <div>
                  {/* §DEL 7: TEKNISK crawltäckning - uttryckligen INTE BRF-täckning, se etiketten. */}
                  <p className="text-xs text-slate-500">Teknisk täckning (crawl)</p>
                  <p className="text-lg font-semibold text-slate-900">{formatTechnicalCoverage(previewRun.technicalCoveragePercent)}</p>
                </div>
              </div>

              {/* §DEL 6: källkvalitetsräknare - detaljerat underlag för "Tekniska fel" (Johanneberg-fallet). */}
              <div className="mt-4 rounded-md border border-slate-200 bg-white p-3">
                <p className="mb-2 text-xs font-medium text-slate-600">Källkvalitet (crawl)</p>
                <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs sm:grid-cols-4">
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Katalogsidor hämtade</span>
                    <span className="font-medium text-slate-800">{previewRun.quality.catalogPagesFetched}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Katalogposter hittade</span>
                    <span className="font-medium text-slate-800">{previewRun.quality.catalogEntriesFound}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Detaljsidor försökta</span>
                    <span className="font-medium text-slate-800">{previewRun.quality.detailPagesAttempted}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Detaljsidor lyckade</span>
                    <span className="font-medium text-green-700">{previewRun.quality.detailPagesSucceeded}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Detaljsidor misslyckade</span>
                    <span className="font-medium text-amber-700">{previewRun.quality.detailPagesFailed}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Timeouts</span>
                    <span className="font-medium text-slate-800">{previewRun.quality.timeouts}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">HTTP 404</span>
                    <span className="font-medium text-slate-800">{previewRun.quality.http404}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Omdirigeringsfel</span>
                    <span className="font-medium text-slate-800">{previewRun.quality.redirectFailures}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Övriga hämtningsfel</span>
                    <span className="font-medium text-slate-800">{previewRun.quality.otherHttpErrors}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Tolkningsfel</span>
                    <span className="font-medium text-slate-800">{previewRun.quality.parseErrors}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Dubbletter borttagna</span>
                    <span className="font-medium text-slate-800">{previewRun.quality.duplicatesRemoved}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Hub-länkar uteslutna</span>
                    <span className="font-medium text-slate-800">{previewRun.quality.hubLinksExcluded}</span>
                  </div>
                </div>

                {/* §DEL 9: begränsade felprover per kategori. */}
                {previewItems && Object.keys(previewItems.errorSamplesByCategory).length > 0 && (
                  <div className="mt-3 space-y-2 border-t border-slate-100 pt-3">
                    {Object.entries(previewItems.errorSamplesByCategory).map(([category, samples]) => (
                      <details key={category} className="text-xs">
                        <summary className="cursor-pointer font-medium text-slate-600">
                          {ERROR_CATEGORY_LABELS[category] ?? category} ({samples.length} exempel)
                        </summary>
                        <ul className="mt-1 space-y-0.5 pl-3 text-slate-500">
                          {samples.map((s, i) => (
                            <li key={i} className="truncate">
                              {s.sourceUrl ?? "(okänd URL)"}
                            </li>
                          ))}
                        </ul>
                      </details>
                    ))}
                  </div>
                )}
              </div>

              {/* §DEL 4/8/13: read-only detaljlista - persisterad, men KAPAD, se sampleCount/totalCount. */}
              {previewItems && previewItems.matches.length > 0 && (
                <div className="mt-4">
                  <p className="mb-1.5 text-xs font-medium text-slate-600">
                    Visar {previewItems.sampleCount} av {previewItems.totalCount} potentiella kandidater.
                  </p>
                  {/* BRF-019J2 DEL 7: preview gör MEDVETET inga Bolagsverket-anrop
                      (§DEL 18) - organisationsnumret nedan kommer ENDAST från
                      källans egen katalogsida och är alltså inte juridiskt
                      bekräftat. Skarp discovery kör detta genom Bolagsverket
                      Verification Gate (BRF-019E) innan en kandidat skapas. */}
                  <p className="mb-2 inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] text-amber-800">
                    Källa: SvenskBRF · Ej verifierat mot Bolagsverket
                  </p>
                  <div className="max-h-64 overflow-y-auto rounded-md border border-slate-200 bg-white">
                    <table className="w-full text-left text-xs">
                      <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 uppercase tracking-wide text-slate-500">
                        <tr>
                          <th className="px-2 py-1.5 font-medium">Namn</th>
                          <th className="px-2 py-1.5 font-medium">Organisationsnummer</th>
                          <th className="px-2 py-1.5 font-medium">Matchningsresultat</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {previewItems.matches.map((c, i) => (
                          <tr key={`${c.organisationNumber ?? "okänt"}-${i}`}>
                            <td className="px-2 py-1 text-slate-800">{c.name}</td>
                            <td className="px-2 py-1 text-slate-600">{c.organisationNumber ?? "–"}</td>
                            <td className="px-2 py-1 text-slate-600">{c.matchResult}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {previewItems.sampleTruncated && (
                    <p className="mt-1 text-[11px] text-slate-400">
                      Starta discovery för att skapa samtliga {previewItems.totalCount} kandidater.
                    </p>
                  )}
                </div>
              )}
            </div>

            {/* §DEL 16: senaste previews för DETTA sökområde. */}
            <div className="mb-4 rounded-lg border border-slate-200 bg-white p-4 text-sm">
              <p className="mb-2 text-xs font-semibold text-slate-600">Tidigare förhandsgranskningar för {previewRun.scopeValue}</p>
              {previewHistoryLoading && <p className="text-xs text-slate-400">Laddar…</p>}
              {!previewHistoryLoading && previewHistory.length <= 1 && (
                <p className="text-xs text-slate-400">Ingen tidigare förhandsgranskning för detta sökområde.</p>
              )}
              {!previewHistoryLoading && previewHistory.length > 1 && (
                <ul className="divide-y divide-slate-100 text-xs">
                  {previewHistory
                    .filter((p) => p.id !== previewRun.id)
                    .map((p) => (
                      <li key={p.id} className="flex items-center justify-between gap-2 py-1.5">
                        <button
                          onClick={() => setPreviewRun(p)}
                          className="text-left text-blue-600 hover:underline"
                        >
                          {formatDateTime(p.startedAt)}
                        </button>
                        <div className="flex items-center gap-2">
                          <RunStatusBadge status={p.status} />
                          {p.status === "COMPLETED" && (
                            <span className="text-slate-500">
                              {p.populationCount.toLocaleString("sv-SE")} poster · {formatTechnicalCoverage(p.technicalCoveragePercent)} teknisk täckning
                            </span>
                          )}
                        </div>
                      </li>
                    ))}
                </ul>
              )}
            </div>
          </>
        )}

        {/* §DEL 10/17: starta-knappen kräver EN AVSLUTAD preview + aktiverad authorization, och har sin EGEN, separata bekräftelsedialog - "Starta discovery" är den enda vägen från read-only till skarp (SKAPAR kandidater). */}
        {previewRun && previewRun.status === "COMPLETED" && previewRun.scope.productionEnabled && !confirmingStart && !activeRun && (
          <button
            onClick={() => setConfirmingStart(true)}
            disabled={starting}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Starta skarp discovery
          </button>
        )}

        {/* §DEL 6/10/17: explicit bekräftelse - visar sökområde + preview-resultat, ingen auto-approve. Tydligt märkt som den SKARPA handlingen. */}
        {confirmingStart && previewRun && (
          <div className="rounded-lg border border-blue-200 bg-blue-50 p-4 text-sm">
            <p className="mb-2 inline-block rounded-full bg-blue-700 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-white">
              Skarp discovery · skapar kandidater
            </p>
            <p className="mb-3 text-blue-900">
              Du är på väg att skapa upp till <strong>{previewRun.newCandidateCount}</strong> nya kandidater för{" "}
              <strong>{previewRun.scopeValue}</strong>. Befintliga BRF-rader ändras inte.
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
              {/* §DEL 17: tydligt märkt som den SKARPA, kandidatskapande körningen - aldrig förväxlingsbar med förhandsgranskningskortet ovan. */}
              <span className="inline-block rounded-full bg-blue-700 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-white">
                Skarp discovery
              </span>
              <RunStatusBadge status={activeRun.status} />
              <p className="font-medium text-slate-900">{activeRun.scopeValue}</p>
              <p className="text-xs text-slate-500">
                startad {formatDateTime(activeRun.startedAt)}
                {activeRun.completedAt && <> · avslutad {formatDateTime(activeRun.completedAt)}</>}
              </p>
              <ElapsedTimer
                startedAt={activeRun.startedAt}
                completedAt={activeRun.completedAt}
                status={activeRun.status}
              />
            </div>
            {(activeRun.status === "PENDING" || activeRun.status === "RUNNING") && (
              <ProgressBar {...computeDiscoveryProgress(activeRun)} />
            )}
            <RunMetrics run={activeRun} />
            {activeRun.errors > 0 && <p className="mt-2 text-xs text-red-600">{activeRun.errors} poster kunde inte bearbetas.</p>}
            {activeRun.errorMessage && <p className="mt-2 text-xs text-red-600">{activeRun.errorMessage}</p>}

            {/* §DEL 10: direktlänk till kandidaterna för DETTA sökområde. */}
            {activeRun.status === "COMPLETED" && (
              <>
                {/* BRF-021A DEL 9: hittade kandidater blir ALDRIG en BRF automatiskt
                    - tydliggör granskningskön här, direkt vid resultatet. */}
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
                <th className="py-1.5 pr-3 font-medium">Nya kandidater</th>
                <th className="py-1.5 pr-3 font-medium">Konflikter</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {/* BRF-021A DEL 9: sökområdet och antalet nya kandidater länkar till
                  granskningskön för körningens sökområde - historiken var
                  tidigare en död lista. */}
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
                    <td className="py-1.5 pr-3 text-slate-600">{BRF_POPULATION_SOURCE_LABELS[run.source]}</td>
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
