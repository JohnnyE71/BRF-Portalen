"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  ApiError,
  BrfPopulationDiscoveryRun,
  StepHistoryEntry,
  fetchCombinedRun,
  listCombinedRuns,
  startCombinedDiscovery,
} from "@/lib/api";

function formatDateTime(value: string | null): string {
  if (!value) return "–";
  return new Date(value).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" });
}

function formatElapsedSeconds(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

// BRF-052 DEL 10: en enkel, löpande tidräknare - kräver ingen extra polling.
function ElapsedTimer({ startedAt, completedAt, status }: { startedAt: string; completedAt: string | null; status: string }) {
  const isRunning = status === "PENDING" || status === "RUNNING";
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!isRunning) return;
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [isRunning]);
  const startMs = new Date(startedAt).getTime();
  const endMs = !isRunning && completedAt ? new Date(completedAt).getTime() : now;
  return <span className="font-mono tabular-nums text-slate-500">{formatElapsedSeconds((endMs - startMs) / 1000)}</span>;
}

// BRF-052 DEL 10: stegbaserad progress - ALDRIG en fabricerad procentandel.
// Bredden speglar currentStep/totalSteps (en känd, verklig kvantitet),
// aldrig en gissning om hur lång tid som återstår.
function StepProgressBar({ currentStep, totalSteps, stepName }: { currentStep: number; totalSteps: number; stepName: string }) {
  const percent = Math.round((currentStep / totalSteps) * 100);
  return (
    <div className="mt-2 mb-1">
      <p className="mb-1 text-xs text-slate-600">
        Steg {currentStep} av {totalSteps} — {stepName}
      </p>
      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
        <div className="h-full rounded-full bg-blue-600 transition-all duration-500 ease-out" style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

// BRF-052 DEL 11: enkel steghistorik (✓/●/○) - ingen loggvy, bara en checklista.
function StepChecklist({ history, currentStep, totalSteps, failed }: { history: StepHistoryEntry[]; currentStep: number | null; totalSteps: number | null; failed: boolean }) {
  if (!totalSteps) return null;
  const doneSteps = new Set(history.map((h) => h.step));
  return (
    <ul className="mt-3 space-y-1 text-xs">
      {Array.from({ length: totalSteps }, (_, i) => i + 1).map((step) => {
        const entry = history.find((h) => h.step === step);
        const isDone = doneSteps.has(step);
        const isActive = !isDone && step === currentStep && !failed;
        const icon = isDone ? "✓" : isActive ? "●" : "○";
        const color = isDone ? "text-green-700" : isActive ? "text-blue-700 font-medium" : "text-slate-400";
        return (
          <li key={step} className={color}>
            {icon} {entry?.label ?? (isActive ? "Pågår…" : `Steg ${step}`)}
            {entry?.detail && <span className="ml-1 text-slate-500">— {entry.detail}</span>}
          </li>
        );
      })}
    </ul>
  );
}

export function CombinedDiscoveryPanel({ municipality, productionEnabled }: { municipality: string; productionEnabled: boolean }) {
  const [run, setRun] = useState<BrfPopulationDiscoveryRun | null>(null);
  // Initieras direkt från startvärdet - denna komponent monteras FRÄSCH per
  // kommun (key={municipality} hos föräldern), så municipality ändras
  // aldrig under instansens livstid och behöver ingen synkron setState i
  // effekten nedan för "inget sökområde ännu"-fallet.
  const [loadingHistory, setLoadingHistory] = useState(!!municipality);
  const [starting, setStarting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // BRF-052 DEL 14: hämtar senaste kombinerade körning för DETTA sökområde
  // vid montering - oberoende av om DENNA session/flik startade den. En
  // refresh eller "navigera bort och tillbaka" återfår alltså alltid
  // aktuell status från backend, aldrig från lokalt React-state. Scopebyte
  // hanteras genom att föräldrakomponenten monterar en FRÄSCH instans
  // (key={municipality}, se CombinedDiscoveryPanel-anropet) istället för
  // synkrona setState-anrop längst upp i en effekt.
  useEffect(() => {
    if (!municipality) return;
    let cancelled = false;
    listCombinedRuns({ municipality, pageSize: 1 })
      .then((res) => {
        if (!cancelled) setRun(res.items[0] ?? null);
      })
      .catch(() => {
        if (!cancelled) setRun(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingHistory(false);
      });
    return () => {
      cancelled = true;
    };
  }, [municipality]);

  // BRF-052 DEL 9: polling - enklaste robusta mekanism som redan används
  // av resten av sidan (SSE/WebSocket infört inte utan konkret behov).
  useEffect(() => {
    if (!run || (run.status !== "PENDING" && run.status !== "RUNNING")) return;
    let cancelled = false;
    const id = run.id;
    const interval = setInterval(async () => {
      try {
        const fresh = await fetchCombinedRun(id);
        if (!cancelled) setRun(fresh);
      } catch {
        // ett enskilt pollningsanrop får inte krascha UI:t
      }
    }, 1500);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [run?.id, run?.status]);

  async function handleStart() {
    setConfirming(false);
    setStarting(true);
    setError(null);
    try {
      const { runId } = await startCombinedDiscovery(municipality);
      const fresh = await fetchCombinedRun(runId);
      setRun(fresh);
    } catch (err) {
      // DEL 15: ett dubbelklick som träffar backendens concurrency-spärr
      // (409/400 "pågår redan") visas bara som ett tydligt felmeddelande -
      // ingen ny körning, inga dubbelskrivningar.
      setError(err instanceof ApiError ? err.message : "Körningen kunde inte startas.");
    } finally {
      setStarting(false);
    }
  }

  const history: StepHistoryEntry[] = run?.stepHistory ?? [];
  const isRunning = run?.status === "PENDING" || run?.status === "RUNNING";
  const candidatesHref = municipality ? `/brfs/candidates?municipality=${encodeURIComponent(municipality)}` : "/brfs/candidates";

  return (
    <div className="mb-6 rounded-xl border border-blue-300 bg-blue-50 p-5 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-blue-900">Hitta nya BRF-kandidater</p>
          <p className="mt-1 text-xs text-blue-800">
            SCB Företagsregister är primär populationskälla. SvenskBRF kompletterar automatiskt efteråt - en
            förening som SCB missar men SvenskBRF hittar går ändå vidare som kandidat, tydligt märkt med sin källa.
          </p>
        </div>
      </div>

      {!municipality && <p className="mt-3 text-xs text-blue-700">Välj en kommun ovan för att komma igång.</p>}

      {municipality && !productionEnabled && (
        <p className="mt-3 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">
          Skarp kandidatgenerering är inte aktiverad för {municipality} än. Aktivera sökområdet (SCB Företagsregister)
          nedan innan en körning kan startas.
        </p>
      )}

      {municipality && productionEnabled && !loadingHistory && !isRunning && (
        <div className="mt-3">
          {!confirming ? (
            <button
              onClick={() => setConfirming(true)}
              disabled={starting}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              Hitta nya BRF-kandidater för {municipality}
            </button>
          ) : (
            <div className="rounded-lg border border-blue-300 bg-white p-3 text-xs">
              <p className="mb-2 text-blue-900">
                Kör SCB följt av SvenskBRF-komplettering för <strong>{municipality}</strong> och skapar nya
                kandidater för granskning. Befintliga BRF:er ändras aldrig automatiskt.
              </p>
              <div className="flex gap-2">
                <button onClick={handleStart} disabled={starting} className="rounded-md bg-blue-600 px-3 py-1.5 font-medium text-white hover:bg-blue-700 disabled:opacity-50">
                  {starting ? "Startar…" : "Bekräfta och starta"}
                </button>
                <button onClick={() => setConfirming(false)} className="rounded-md border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50">
                  Avbryt
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}

      {run && (
        <div className={`mt-4 rounded-lg border p-4 text-sm ${run.status === "COMPLETED" ? "border-green-200 bg-green-50" : run.status === "FAILED" ? "border-red-200 bg-red-50" : "border-blue-200 bg-white"}`}>
          <div className="mb-1 flex flex-wrap items-center gap-2">
            <span
              className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-white ${
                run.status === "COMPLETED" ? "bg-green-700" : run.status === "FAILED" ? "bg-red-700" : "bg-blue-700"
              }`}
            >
              {run.status === "PENDING" ? "Väntar" : run.status === "RUNNING" ? "Kör" : run.status === "COMPLETED" ? "Klar" : "Misslyckades"}
            </span>
            <p className="font-medium text-slate-900">{run.scopeValue}</p>
            <p className="text-xs text-slate-500">startad {formatDateTime(run.startedAt)}</p>
            <ElapsedTimer startedAt={run.startedAt} completedAt={run.completedAt} status={run.status} />
          </div>

          {isRunning && run.currentStep && run.totalSteps && run.stepName && (
            <StepProgressBar currentStep={run.currentStep} totalSteps={run.totalSteps} stepName={run.stepName} />
          )}

          {/* BRF-057 DEL 4/15: verklig item-progress för det aktuella passet
              (SCB- eller SvenskBrf-passet) - ENDAST synlig medan körningen
              faktiskt bearbetar poster (totalItems>0), aldrig en gissad procent. */}
          {isRunning && run.totalItems > 0 && (
            <p className="mt-1 text-xs text-slate-600">
              {run.processedItems}/{run.totalItems} bearbetade
              {run.currentItemLabel ? ` — ${run.currentItemLabel}` : ""}
            </p>
          )}

          <StepChecklist history={history} currentStep={run.currentStep} totalSteps={run.totalSteps} failed={run.status === "FAILED"} />

          {/* DEL 13: FAILED visar vilket steg som misslyckades + hur långt körningen kom - fastnar aldrig i RUNNING. */}
          {run.status === "FAILED" && (
            <div className="mt-3 rounded-md bg-red-100 px-3 py-2 text-xs text-red-800">
              <p className="font-medium">
                Körningen avbröts i steg {run.currentStep ?? "?"} av {run.totalSteps ?? "?"}
                {run.stepName ? ` — "${run.stepName}"` : ""}.
              </p>
              {run.errorMessage && <p className="mt-1">{run.errorMessage}</p>}
              {history.length > 0 && <p className="mt-1 text-red-700">Redan slutförda steg ovan är sparade och oförändrade.</p>}
            </div>
          )}

          {/* DEL 12: resultatsammanfattning med faktiska värden. */}
          {run.status === "COMPLETED" && (
            <div className="mt-3">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div>
                  <p className="text-xs text-slate-500">SCB — population</p>
                  <p className="text-lg font-semibold text-slate-900">{run.totalBrfRecords}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Redan i portalen</p>
                  <p className="text-lg font-semibold text-slate-900">{run.exactMatches}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Nya kandidater</p>
                  <p className="text-lg font-semibold text-green-700">{run.candidatesCreated}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Konflikter</p>
                  <p className="text-lg font-semibold text-amber-700">{run.conflicts}</p>
                </div>
              </div>
              <p className="mt-2 text-xs text-slate-500">
                Hittade kandidater läggs i granskningskön - ingen läggs till som BRF automatiskt.
              </p>
              <Link href={candidatesHref} className="mt-2 inline-block rounded-full bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100">
                Visa nya kandidater →
              </Link>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
