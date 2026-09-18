"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  DeepCheckPipeline,
  PipelineNodeStatus,
  PipelineNodeView,
} from "@/components/DeepCheckPipeline";
import { DeepCheckSummaryCard } from "@/components/DeepCheckSummaryCard";
import { DeepCheckStepPanel } from "@/components/DeepCheckStepPanel";
import { DeepCheckDiagnostics } from "@/components/DeepCheckDiagnostics";
import { ObservationActions } from "@/components/InboxObservationActions";
import { fetchBrf, listDocumentInbox, type BrfCompleteness, type InboxTask } from "@/lib/api";
import {
  deriveDeepCheckSummary,
  deriveSourceStatuses,
  describeCurrentActivity,
  describeEvent,
  documentTypeUserLabel,
  sourceUserLabel,
  stepUserLabel,
  type SimpleSourceStatus,
} from "@/lib/deep-check-summary";
import {
  DeepCheckActivityLog,
  DeepCheckEvent,
} from "@/components/DeepCheckActivityLog";
import {
  BrokerSection,
  DeepCheckBrokerPanel,
} from "@/components/DeepCheckBrokerPanel";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4100";

/**
 * BRF-101: Deep Check — live discovery för EN förening, med pipelinen,
 * aktivitetsloggen och resultatet drivna av den VERKLIGA körningen.
 *
 * Inget i denna vy är påhittat: varje nodstatus härleds ur körningens
 * stegutfall, varje lograd kommer från en registrerad händelse med sin egen
 * tidsstämpel, och varje siffra kommer från run-raden. Hittas inget dokument
 * visas ingen dokumenthändelse.
 *
 * Verktyget upptäcker, jämför och visar. Det finns med avsikt ingen spara-knapp.
 */

interface CandidateRow {
  brfId: string;
  name: string;
  organisationNumber: string | null;
  municipality: string | null;
  address: string | null;
}

interface Resolution {
  resolution: string;
  brfId: string | null;
  normalizedOrganisationNumber: string | null;
  candidates: CandidateRow[];
  externalCallsAllowed: boolean;
  message: string | null;
}

interface StepHistoryEntry {
  step: string;
  outcome: "SUCCESS" | "PARTIAL" | "FAILED" | "SKIPPED";
  externalRequests: number;
  findings: number;
  errors: string[];
  warnings: string[];
  note: string | null;
}

interface ChangeSummary {
  newSources: number;
  reconfirmedSources: number;
  unreachableSources: number;
  newBrokerListings: number;
  newDocuments: number;
  alreadyKnownDocuments: number;
  newInformation: number;
  updatedInformation: number;
  possibleTemporalChanges: number;
  conflicts: number;
  unchanged: number;
  totalChanges: number;
}

interface DeepCheckRun {
  id: string;
  status: string;
  brfId: string | null;
  inputOrganisationNumber: string | null;
  currentStep: number | null;
  totalSteps: number | null;
  stepName: string | null;
  stepHistory: StepHistoryEntry[] | null;
  events: DeepCheckEvent[] | null;
  externalRequestCount: number;
  requestsByCategory: { executed?: Record<string, number>; reserved?: Record<string, number>; totalExecuted?: number; totalReserved?: number } | null;
  errors: string[] | null;
  warnings: string[] | null;
  summary: ChangeSummary | null;
  result: Record<string, unknown> | null;
  startedAt: string | null;
  completedAt: string | null;
  brf: { id: string; name: string; municipality: string | null } | null;
}

interface PipelineDefinition {
  node: string;
  label: string;
  steps: string[];
}

const TOTAL_REQUEST_CAP = 50;


/** BRF-116: användarspråk för de metadata-nycklar som är begripliga utan kontext. */
const FINDING_METADATA_LABELS: Record<string, string> = {
  municipality: "Kommun",
  organisationNumber: "Org.nr",
  fiscalYear: "Räkenskapsår",
  documentType: "Dokumenttyp",
  statedBrfName: "Förening enligt källan",
  access: "Åtkomst",
  status: "Status",
  brokerName: "Mäklare",
  level: "Identitet",
  field: "Fält",
  value: "Värde",
  listings: "Annonser",
};
const FINDING_METADATA_VALUE_LABELS: Record<string, string> = {
  DOCUMENT_FOUND_BUT_BLOCKED: "kan inte hämtas automatiskt (robots.txt)",
  DOCUMENT_FOUND_ACCESSIBLE: "kan hämtas",
  DOCUMENT_FOUND_TOO_OLD: "för gammal för import",
  DOCUMENT_FOUND_UNKNOWN_YEAR: "okänt år",
  ANNUAL_REPORT: "Årsredovisning",
  BYLAWS: "Stadgar",
  ENERGY_DECLARATION: "Energideklaration",
  OTHER: "Övrigt",
  HIGH: "Hög",
  MEDIUM: "Medel",
  LOW: "Låg",
  CONFLICT: "Konflikt",
  VERY_HIGH: "Mycket hög",
};
function formatFindingMetadataValue(key: string, value: unknown): string {
  const raw = String(value);
  return FINDING_METADATA_VALUE_LABELS[raw] ?? raw;
}

const NODE_SUBLABELS: Record<string, string> = {
  START: "Identifierar föreningen",
  REGISTRY: "Officiella uppgifter",
  KNOWN: "Vad vi redan vet",
  WEB: "Föreningens sidor",
  BROKER: "Aktuella annonser",
  DOCUMENTS: "Årsredovisningar",
  PEOPLE: "Styrelse & kontakt",
  TELECOM: "Avtal & tjänster",
  RESULT: "Sammanställning",
};

/** BRF-105: slutstatusar för en källa. "Väntar" gäller endast under körning. */

const SOURCE_STATUS_STYLE: Record<SimpleSourceStatus, string> = {
  Kontrollerad: "bg-emerald-100 text-emerald-700",
  Fynd: "bg-emerald-600 text-white",
  "Inga fynd": "bg-slate-100 text-slate-600",
  "Inte använd": "bg-slate-100 text-slate-400",
  Pausad: "bg-slate-100 text-slate-500",
  Fel: "bg-amber-100 text-amber-800",
  Pågår: "bg-blue-100 text-blue-700",
};

/**
 * §10: ett fynd i användarspråk - ett dokumentfynd visas konkret (typ · år ·
 * källa · "kan inte hämtas automatiskt"), aldrig som en rå åtkomstkod.
 * Id:n, enum-koder och connector-internals ligger bakom "Teknisk information".
 */
function FindingRow({ finding: f, tasks, onChanged }: { finding: DeepCheckEvent; tasks: InboxTask[]; onChanged: () => void }) {
  // Kanonisk åtgärd: samma ObservationActions (BRF-113A-pipelinen) som BRF-sidan och Dokumentfynd,
  // knuten till EXAKT den inkorgsobservation vars URL matchar fyndet. Ingen egen upload-länk.
  const url = typeof f.metadata.url === "string" ? f.metadata.url : null;
  const matched = url ? tasks.flatMap((task) => task.observations.filter((o) => o.url === url).map((o) => ({ task, obs: o })))[0] ?? null : null;
  const described = describeEvent(f);
  const isDocument = typeof f.metadata.documentType === "string";
  const blocked = f.metadata.access === "DOCUMENT_FOUND_BUT_BLOCKED";
  const persistedBrfId = typeof f.metadata.brfId === "string" && f.metadata.persisted === true ? f.metadata.brfId : null;
  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3" data-testid="deep-check-finding" data-document={isDocument ? "true" : "false"}>
      {isDocument ? (
        <>
          <p className="text-sm font-medium text-slate-800">
            {documentTypeUserLabel(f.metadata.documentType)}
            {f.metadata.documentType === "ANNUAL_REPORT" ? ` ${typeof f.metadata.fiscalYear === "number" ? f.metadata.fiscalYear : "(okänt år)"}` : ""}
          </p>
          <p className="mt-0.5 text-xs text-slate-600">
            Hittad hos: <span className="font-medium">{String(f.metadata.brokerName ?? f.metadata.broker ?? sourceUserLabel(f.source) ?? "extern källa")}</span>
            {" · "}Status: {blocked ? "Kan inte hämtas automatiskt" : "Kan hämtas"}
          </p>
          {matched ? (
            <div className="mt-2">
              <ObservationActions obs={matched.obs} task={matched.task} onChanged={onChanged} />
            </div>
          ) : (
            <div className="mt-1.5 flex flex-wrap items-center gap-3 text-xs">
              {persistedBrfId && (
                <Link href={`/brf/${persistedBrfId}#sektion-arsredovisning`} className="text-blue-600 hover:underline">
                  Öppna på BRF-sidan
                </Link>
              )}
              {typeof f.metadata.url === "string" && /^https?:\/\//.test(f.metadata.url) && (
                <a href={f.metadata.url} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">
                  Öppna original
                </a>
              )}
            </div>
          )}
        </>
      ) : (
        <p className="text-sm font-medium text-slate-800">{described.text}</p>
      )}
      <div className="mt-2 flex flex-wrap gap-1.5">
        {Object.entries(f.metadata)
          .filter(([k, v]) => FINDING_METADATA_LABELS[k] && k !== "access" && v !== null && v !== undefined && v !== "")
          .slice(0, 4)
          .map(([k, v]) => (
            <span key={k} className="rounded bg-white px-1.5 py-0.5 text-[11px] text-slate-600 ring-1 ring-slate-200">
              {FINDING_METADATA_LABELS[k]}: {formatFindingMetadataValue(k, v)}
            </span>
          ))}
      </div>
      <details className="mt-1">
        <summary className="cursor-pointer text-[11px] text-slate-400">Teknisk information</summary>
        <div className="mt-1 flex flex-wrap gap-1.5">
          <span className="rounded bg-white px-1.5 py-0.5 font-mono text-[10px] text-slate-500 ring-1 ring-slate-200">{described.technical}</span>
          {Object.entries(f.metadata)
            .filter(([k]) => !FINDING_METADATA_LABELS[k] || k === "access")
            .map(([k, v]) => (
              <span key={k} className="rounded bg-white px-1.5 py-0.5 font-mono text-[10px] text-slate-500 ring-1 ring-slate-200">
                {k}: {String(v)}
              </span>
            ))}
        </div>
      </details>
    </div>
  );
}


function DeepCheckPageInner() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const presetBrfId = searchParams.get("brfId");
  const presetRunId = searchParams.get("runId");

  const [mode, setMode] = useState<"ORG" | "NAME">("ORG");
  const [query, setQuery] = useState("");
  const [resolution, setResolution] = useState<Resolution | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [run, setRun] = useState<DeepCheckRun | null>(null);
  const [pipelineDef, setPipelineDef] = useState<PipelineDefinition[]>([]);

  // BRF-116C §3: kanonisk status efter avslutad körning - Datakomplettering
  // (BRF-113B) och dokumentinkorgen (BRF-113). Ingen egen statusmotor.
  const [canonical, setCanonical] = useState<{ runId: string | null; completeness: BrfCompleteness | null; tasks: InboxTask[] }>({ runId: null, completeness: null, tasks: [] });
  const [canonicalRefresh, setCanonicalRefresh] = useState(0);
  const runId = run?.id ?? null;
  const runBrfId = run?.brf?.id ?? null;
  const runActive = run !== null && ["PENDING", "RUNNING"].includes(run.status);
  useEffect(() => {
    if (!runId || !runBrfId || runActive) return;
    let cancelled = false;
    void (async () => {
      const [brf, inbox] = await Promise.all([
        fetchBrf(runBrfId).catch(() => null),
        listDocumentInbox({ brfId: runBrfId, onlyNotImported: false, pageSize: 100 }).catch(() => null),
      ]);
      if (cancelled) return;
      setCanonical({ runId, completeness: brf?.completeness ?? null, tasks: inbox?.items ?? [] });
    })();
    return () => {
      cancelled = true;
    };
  }, [runId, runBrfId, runActive, canonicalRefresh]);


  useEffect(() => {
    void fetch(`${API_URL}/deep-check/steps`)
      .then((r) => r.json())
      .then((d: { pipeline?: PipelineDefinition[] }) =>
        setPipelineDef(d.pipeline ?? []),
      )
      .catch(() => setPipelineDef([]));
  }, []);

  const loadRun = useCallback(async (runId: string) => {
    const res = await fetch(`${API_URL}/deep-check/runs/${runId}`);
    if (res.ok) setRun((await res.json()) as DeepCheckRun);
  }, []);

  const startRun = useCallback(
    async (body: Record<string, string>) => {
      setBusy(true);
      setError(null);
      setNotice(null);
      try {
        const res = await fetch(`${API_URL}/deep-check/runs`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        const data = (await res.json()) as {
          runId?: string;
          alreadyRunning?: boolean;
          message?: string;
        };
        if (!res.ok || !data.runId) {
          setError(data.message ?? "Kontrollen kunde inte startas.");
          return;
        }
        if (data.alreadyRunning) {
          // DEL 58: dubbelklick startar aldrig en andra körning.
          setNotice("En kontroll pågår redan för föreningen — visar den.");
        }
        // DEL 57: runId i adressen gör att en omladdning återansluter till
        // samma körning i stället för att starta en ny.
        router.replace(`/brfs/deep-check?runId=${data.runId}`);
        await loadRun(data.runId);
      } catch {
        setError("Kunde inte nå API:t.");
      } finally {
        setBusy(false);
      }
    },
    [loadRun, router],
  );

  // DEL 57: återanslut till en pågående/avslutad körning vid omladdning.
  useEffect(() => {
    if (!presetRunId) return;
    const timer = setTimeout(() => void loadRun(presetRunId), 0);
    return () => clearTimeout(timer);
  }, [presetRunId, loadRun]);

  // DEL 1/38: förvald BRF när sidan öppnas från en föreningsdetaljsida.
  useEffect(() => {
    if (!presetBrfId || presetRunId) return;
    const timer = setTimeout(() => void startRun({ brfId: presetBrfId }), 0);
    return () => clearTimeout(timer);
  }, [presetBrfId, presetRunId, startRun]);

  // DEL 56: polling räcker för live-känslan; ingen WebSocket införs.
  useEffect(() => {
    if (!run || !["PENDING", "RUNNING"].includes(run.status)) return;
    const timer = setInterval(() => void loadRun(run.id), 1000);
    return () => clearInterval(timer);
  }, [run, loadRun]);

  async function handleStart() {
    if (query.trim().length === 0) return;
    setBusy(true);
    setError(null);
    setRun(null);
    try {
      const res = await fetch(`${API_URL}/deep-check/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query }),
      });
      const data = (await res.json()) as Resolution;
      setResolution(data);
      if (data.externalCallsAllowed) {
        await startRun(data.brfId ? { brfId: data.brfId } : { query });
      }
    } catch {
      setError("Kunde inte nå API:t.");
    } finally {
      setBusy(false);
    }
  }

  const stepOutcomes = useMemo(() => {
    const map: Record<string, PipelineNodeStatus> = {};
    for (const entry of run?.stepHistory ?? []) {
      map[entry.step] = entry.outcome;
    }
    if (run && ["PENDING", "RUNNING"].includes(run.status) && run.stepName) {
      map[run.stepName] = "RUNNING";
    }
    return map;
  }, [run]);

  const pipelineNodes: PipelineNodeView[] = useMemo(
    () =>
      pipelineDef.map((def) => {
        const statuses = def.steps
          .map((s) => stepOutcomes[s])
          .filter(Boolean) as PipelineNodeStatus[];
        let status: PipelineNodeStatus = "PENDING";
        if (statuses.length > 0) {
          if (statuses.includes("RUNNING")) status = "RUNNING";
          else if (statuses.includes("FAILED")) status = "FAILED";
          else if (statuses.includes("PARTIAL")) status = "PARTIAL";
          else if (statuses.every((s) => s === "SKIPPED")) status = "SKIPPED";
          else if (statuses.length < def.steps.length) status = "PENDING";
          else status = "SUCCESS";
        }
        return {
          node: def.node,
          label: def.label,
          sublabel: NODE_SUBLABELS[def.node] ?? "",
          status,
        };
      }),
    [pipelineDef, stepOutcomes],
  );

  // Stabiliseras med useMemo: `run?.events ?? []` skapar annars en ny array
  // vid varje rendering, vilket får de härledda useMemo-beräkningarna nedan
  // att räknas om i onödan varje gång sidan pollar.
  const events = useMemo(() => run?.events ?? [], [run]);
  const isRunning = run !== null && ["PENDING", "RUNNING"].includes(run.status);
  const isFinished = run !== null && !isRunning;

  // DEL 42: aktuell källa härleds ur verkliga händelser - aldrig gissad.
  //
  // Två saker är avgörande här. `STEP_FINISHED` bär `source: null` och kunde
  // därför aldrig matcha på källa - den avslutar i stället på STEG. Och en
  // avslutad körning har per definition ingen aktiv källa, oavsett vad
  // händelseströmmen råkar sakna. Utan detta stod rubriken kvar på
  // "Hämtar data från …" i all evighet så fort en källa missade sin
  // avslutande händelse.
  // BRF-102: mäklarsektionen från körningens resultat. Finns den inte visas
  // ingen mäklarvy alls - panelen hittar aldrig på ett steg som inte kördes.
  const brokerSection = useMemo(() => {
    const broker = (run?.result as Record<string, unknown> | null)?.broker;
    return broker && typeof broker === "object"
      ? (broker as BrokerSection)
      : null;
  }, [run?.result]);

  const activeSource = useMemo(() => {
    if (!isRunning) return null;
    let active: string | null = null;
    let activeStep: string | null = null;
    for (const e of events) {
      if (e.type === "SOURCE_REQUEST" && e.source) {
        active = e.source;
        activeStep = e.step;
      } else if (
        (e.type === "SOURCE_RESULT" || e.type === "SOURCE_UNAVAILABLE") &&
        e.source === active
      ) {
        active = null;
        activeStep = null;
      } else if (e.type === "STEP_FINISHED" && e.step === activeStep) {
        active = null;
        activeStep = null;
      }
    }
    return active;
  }, [events, isRunning]);

  // DEL 43: progressbaren når aldrig 100 % innan körningen faktiskt är klar.
  const progress = run?.currentStep && run.totalSteps
    ? isRunning
      ? Math.min(95, Math.round((run.currentStep / run.totalSteps) * 100))
      : 100
    : 0;

  const sourceRows = useMemo(() => deriveSourceStatuses(events, isRunning, run?.errors ?? null), [events, isRunning, run?.errors]);
  const findings = events.filter((e) => e.type === "FINDING");

  const summary = useMemo(
    () =>
      deriveDeepCheckSummary({
        run: {
          status: run?.status ?? "PENDING",
          brf: run?.brf ?? null,
          events,
          summary: run?.summary ?? null,
          result: run?.result ?? null,
          stepHistory: run?.stepHistory ?? null,
          errors: run?.errors ?? null,
        },
        completeness: canonical.runId === run?.id ? canonical.completeness : null,
        inboxTasks: canonical.runId === run?.id ? canonical.tasks : null,
      }),
    [run, events, canonical],
  );
  const loadingCanonical = isFinished && !!run?.brf?.id && canonical.runId !== run?.id;
  const currentActivity = useMemo(
    () => (run && isRunning ? describeCurrentActivity(events, run, TOTAL_REQUEST_CAP) : null),
    [events, run, isRunning],
  );
  const brokerPanels = useMemo(() => {
    if (!brokerSection) return [] as BrokerSection[];
    return [brokerSection, ...(brokerSection.additionalBrokers ?? [])];
  }, [brokerSection]);
  const inventory = useMemo(
    () =>
      brokerPanels.map((b) => {
        const rec = b as unknown as Record<string, unknown>;
        const inv = rec.inventorySummary as Record<string, unknown> | undefined;
        const sum = rec.summary as Record<string, unknown> | undefined;
        const n = (v: unknown) => (typeof v === "number" ? v : null);
        return {
          broker: b.brokerName ?? b.broker ?? "Mäklare",
          listings: n(inv?.listings) ?? n(rec.inventoryListingCount),
          analyzed: n(sum?.listingsAnalyzed) ?? (Array.isArray(rec.analyzed) ? rec.analyzed.length : null),
          targetMatches: Array.isArray(b.targetMatches) ? b.targetMatches.length : null,
        };
      }),
    [brokerPanels],
  );
  const brfMeta = run?.brf
    ? { id: run.brf.id, name: run.brf.name, organisationNumber: run.inputOrganisationNumber, municipality: run.brf.municipality }
    : null;

  const messages = (
    <>
      {error && (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="rounded-lg bg-blue-50 px-3 py-2 text-sm text-blue-800" role="status">
          {notice}
        </p>
      )}
      {resolution && !resolution.externalCallsAllowed && resolution.message && (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800" role="status">
          {resolution.message}
        </p>
      )}
    </>
  );

  const sourcesPanel = (
    <section className="rounded-xl border border-slate-200 bg-white shadow-sm" aria-labelledby="deep-check-sources-heading" data-testid="deep-check-sources">
      <header className="border-b border-slate-100 px-4 py-3">
        <h2 id="deep-check-sources-heading" className="text-sm font-semibold text-slate-900">
          Källor i denna kontroll
        </h2>
      </header>
      {sourceRows.length === 0 ? (
        <p className="px-4 py-3 text-xs text-slate-400">Inga källor har kontaktats ännu.</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {sourceRows.map((row) => (
            <li key={row.source} className="flex items-center justify-between gap-2 px-4 py-2.5" data-testid="source-row" data-status={row.status}>
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-slate-800">{row.label}</p>
                <p className="truncate text-[11px] text-slate-500">{row.detail ?? row.sub}</p>
              </div>
              <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${SOURCE_STATUS_STYLE[row.status]}`}>{row.status}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );

  return (
    <div className="mx-auto w-full max-w-7xl space-y-5 p-4 sm:p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Import av ny BRF</h1>
          <p className="mt-1 whitespace-pre-line text-sm text-slate-600">
            {run
              ? "Kör kontroll → förstå resultatet → gå vidare.\nInget ändras automatiskt – varje åtgärd godkänns av dig."
              : "Portalen kontrollerar och hämtar aktuell information från flera källor. Följ processen i realtid."}
          </p>
          {isRunning && (
            <p className="mt-1 text-sm font-medium text-blue-700" data-testid="deep-check-running-label">
              Import pågår … {run?.brf?.name ? `/ ${run.brf.name}` : run?.inputOrganisationNumber ? `/ ${run.inputOrganisationNumber}` : ""}
            </p>
          )}
        </div>
        {run && (
          <button
            type="button"
            onClick={() => {
              setRun(null);
              setResolution(null);
              setQuery("");
              setError(null);
              setNotice(null);
              router.replace("/brfs/deep-check");
            }}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Ny kontroll
          </button>
        )}
      </header>

      {/* ---------------------------------------------------------------- */}
      {/* Sökyta - visas när ingen körning är vald                          */}
      {/* ---------------------------------------------------------------- */}
      {!run && (
        <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="inline-flex rounded-lg bg-slate-100 p-0.5" role="group" aria-label="Sökläge">
            {(
              [
                ["ORG", "Sök via organisationsnummer"],
                ["NAME", "Sök via namn"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => setMode(value)}
                aria-pressed={mode === value}
                className={`rounded-md px-3 py-1.5 text-sm font-medium transition ${
                  mode === value
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row">
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleStart();
              }}
              placeholder={
                mode === "ORG" ? "769637-5646" : "Brf Kerstins Gård"
              }
              aria-label={
                mode === "ORG" ? "Organisationsnummer" : "Föreningens namn"
              }
              className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => void handleStart()}
              disabled={busy || query.trim().length === 0}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-300"
            >
              {busy ? "Startar…" : "Kör full kontroll"}
            </button>
          </div>

          <div className="mt-3 space-y-2">{messages}</div>

          {/* DEL 6: tvetydig identitet stoppar alla externa steg. */}
          {resolution?.resolution === "AMBIGUOUS_REQUIRES_SELECTION" && (
            <div className="mt-4 overflow-x-auto rounded-lg border border-slate-200">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-3 py-2">Namn</th>
                    <th className="px-3 py-2">Org.nr</th>
                    <th className="px-3 py-2">Kommun</th>
                    <th className="px-3 py-2">Adress</th>
                    <th className="px-3 py-2">
                      <span className="sr-only">Välj</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {resolution.candidates.map((c) => (
                    <tr key={c.brfId}>
                      <td className="px-3 py-2 font-medium text-slate-800">
                        {c.name}
                      </td>
                      <td className="px-3 py-2 tabular-nums text-slate-600">
                        {c.organisationNumber ?? "—"}
                      </td>
                      <td className="px-3 py-2 text-slate-600">
                        {c.municipality ?? "—"}
                      </td>
                      <td className="px-3 py-2 text-slate-600">
                        {c.address ?? "—"}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <button
                          type="button"
                          onClick={() => void startRun({ brfId: c.brfId })}
                          className="rounded-md bg-blue-600 px-3 py-1 text-xs font-medium text-white hover:bg-blue-700"
                        >
                          Välj och kör
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {run && (
        <>
          {(error || notice) && <div className="space-y-2">{messages}</div>}

          {/* -------------------------------------------------------------- */}
          {/* §3/§14: slutsammanfattningen dominerar efter avslutad körning   */}
          {/* -------------------------------------------------------------- */}
          {isFinished && (
            <DeepCheckSummaryCard
              summary={summary}
              brf={brfMeta}
              tasks={canonical.runId === run.id ? canonical.tasks : []}
              onChanged={() => setCanonicalRefresh((k) => k + 1)}
              loadingCanonical={loadingCanonical}
            />
          )}
          {isFinished && !run.brf && (
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800" role="status">
              Föreningen{run.inputOrganisationNumber ? ` (${run.inputOrganisationNumber})` : ""} finns inte i portalen - därför finns ingen Datakomplettering och inget nästa steg att föreslå.
            </p>
          )}

          {/* -------------------------------------------------------------- */}
          {/* §12: stegindikator - full under körning, kompakt efteråt        */}
          {/* -------------------------------------------------------------- */}
          <section className={`rounded-xl border border-slate-200 bg-white shadow-sm ${isRunning ? "p-4" : "p-3"}`} aria-label="Kontrollens förlopp" data-testid="deep-check-steps">
            {isRunning && <DeepCheckPipeline nodes={pipelineNodes} />}
            <div className={`flex flex-wrap items-center justify-between gap-3 ${isRunning ? "mt-3" : ""}`}>
              <p className="text-sm text-slate-700" data-testid="deep-check-step-line">
                {isRunning ? (
                  <>
                    Steg {run.currentStep ?? 0} av {run.totalSteps ?? 12}
                    {run.stepName && <span className="font-medium text-slate-900"> · {stepUserLabel(run.stepName)}</span>}
                    {activeSource && <span className="text-slate-600"> · Pågående: {sourceUserLabel(activeSource)}</span>}
                  </>
                ) : (
                  <>
                    <span className="font-medium text-slate-900">
                      {run.stepHistory?.length ?? run.totalSteps ?? 12} av {run.totalSteps ?? 12} steg genomförda
                    </span>
                    {run.brf?.name && <span className="text-slate-600"> · {run.brf.name}</span>}
                    {run.completedAt && <span className="text-slate-500"> · klar {new Date(run.completedAt).toLocaleString("sv-SE")}</span>}
                  </>
                )}
              </p>
              <p className="text-xs tabular-nums text-slate-500">
                Externa anrop: {run.externalRequestCount} / {TOTAL_REQUEST_CAP}
              </p>
            </div>
          </section>

          {/* -------------------------------------------------------------- */}
          {/* Under körning: logg | Vad händer nu? + live-fynd | källor        */}
          {/* -------------------------------------------------------------- */}
          {isRunning && (
            <div className="grid gap-4 lg:grid-cols-[20rem_1fr_16rem]">
              <DeepCheckActivityLog events={events} running={isRunning} />
              <div className="space-y-4">
                <DeepCheckStepPanel
                  stepLabel={run.stepName ? stepUserLabel(run.stepName) : null}
                  currentStep={run.currentStep}
                  totalSteps={run.totalSteps}
                  progress={progress}
                  activity={currentActivity}
                  sourceRows={sourceRows}
                  brfName={run.brf?.name ?? null}
                />
                <section className="rounded-xl border border-slate-200 bg-white shadow-sm">
                  <header className="border-b border-slate-100 px-4 py-3">
                    <h2 className="text-sm font-semibold text-slate-900">Fynd hittills</h2>
                  </header>
                  <div className="space-y-3 px-4 py-4">
                    {findings.length === 0 && (
                      <p className="py-6 text-center text-sm text-slate-400">Inga fynd ännu.</p>
                    )}
                    {findings.map((f, i) => (
                      <FindingRow key={`${f.at}-${i}`} finding={f} tasks={canonical.runId === run.id ? canonical.tasks : []} onChanged={() => setCanonicalRefresh((k) => k + 1)} />
                    ))}
                  </div>
                </section>
              </div>
              {sourcesPanel}
            </div>
          )}

          {/* -------------------------------------------------------------- */}
          {/* Efter avslut: fynd i denna kontroll + källor, sedan logg, sist  */}
          {/* diagnostik (§8, §14, §20)                                        */}
          {/* -------------------------------------------------------------- */}
          {isFinished && (
            <>
              <div className="grid gap-4 lg:grid-cols-[1fr_18rem]">
                <section className="rounded-xl border border-slate-200 bg-white shadow-sm" aria-labelledby="deep-check-findings-heading" data-testid="deep-check-findings">
                  <header className="border-b border-slate-100 px-4 py-3">
                    <h2 id="deep-check-findings-heading" className="text-sm font-semibold text-slate-900">
                      Fynd i denna kontroll
                    </h2>
                    <p className="text-xs text-slate-500">Vad körningen hittade - varje dokumentreferens finns kvar permanent på BRF-sidan.</p>
                  </header>
                  <div className="space-y-3 px-4 py-4">
                    {findings.filter((f) => typeof f.metadata.documentType === "string").length === 0 && brokerPanels.length === 0 && (
                      <p className="py-4 text-center text-sm text-slate-400">Inga nya fynd i denna körning.</p>
                    )}
                    {findings
                      .filter((f) => typeof f.metadata.documentType === "string")
                      .map((f, i) => (
                        <FindingRow key={`${f.at}-${i}`} finding={f} tasks={canonical.runId === run.id ? canonical.tasks : []} onChanged={() => setCanonicalRefresh((k) => k + 1)} />
                      ))}
                    {brokerPanels.map((b, i) =>
                      b.liveDiscovery ? (
                        <DeepCheckBrokerPanel key={b.broker ?? i} section={{ ...b, broker: b.brokerName ?? sourceUserLabel(b.broker) }} targetBrfName={run.brf?.name ?? null} />
                      ) : (
                        <p key={b.broker ?? i} className="text-xs text-slate-500">
                          {b.brokerName ?? b.broker}: {b.error ?? "kördes inte"}
                        </p>
                      ),
                    )}
                  </div>
                </section>
                {sourcesPanel}
              </div>

              <DeepCheckActivityLog events={events} running={false} />

              <DeepCheckDiagnostics
                run={{
                  id: run.id,
                  status: run.status,
                  externalRequestCount: run.externalRequestCount,
                  requestsByCategory: run.requestsByCategory,
                  stepHistory: run.stepHistory,
                  warnings: run.warnings,
                  errors: run.errors,
                  events,
                  startedAt: run.startedAt,
                  completedAt: run.completedAt,
                }}
                inventory={inventory}
              />
            </>
          )}
        </>
      )}
    </div>
  );
}

export default function DeepCheckPage() {
  return (
    <Suspense
      fallback={<div className="p-6 text-slate-500">Laddar BRF-kontroll…</div>}
    >
      <DeepCheckPageInner />
    </Suspense>
  );
}
