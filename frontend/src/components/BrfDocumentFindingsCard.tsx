"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  FETCH_STATUS_LABELS,
  IDENTITY_CONFIDENCE_LABELS,
  listDocumentInbox,
  SOURCE_KIND_LABELS,
  type InboxObservation,
  type InboxListResponse,
  type InboxTask,
  type InboxTaskState,
} from "@/lib/api";
import { ObservationActions } from "@/components/InboxObservationActions";

/**
 * BRF-115: externa dokumentfynd (mäklare, webbplats, förvaltare, SvenskBRF)
 * för EN förening, direkt på BRF-detaljsidan. Samma uppgifter (BRF + typ + år,
 * N källobservationer) och samma `ObservationActions` som Dokumentfynd -
 * ingen parallell modell, ingen egen importväg. Åtgärden härleds ur
 * persisterad `fetchStatus` (BRF-113B): ALLOWED -> "Hämta och verifiera",
 * BLOCKED_BY_ROBOTS -> "Öppna original" + "Ladda upp PDF", aldrig en
 * server-hämtning av en blockerad URL.
 */

/** §7: status på BRF-sidan - skiljer "Saknas" från "Hittad externt". */
const BRF_STATE_LABELS: Record<InboxTaskState, { label: string; tone: string; hint: string }> = {
  READY_TO_IMPORT: { label: "Redo att importera", tone: "bg-emerald-100 text-emerald-800", hint: "Dokumentet kan hämtas och verifieras av servern." },
  VERIFIED_REFERENCE: { label: "Redo att importera", tone: "bg-emerald-50 text-emerald-700", hint: "Referensen är säkert identifierad och får hämtas." },
  NEEDS_MANUAL_UPLOAD: { label: "Kräver manuell uppladdning", tone: "bg-amber-100 text-amber-800", hint: "Dokumentet finns hos extern källa men kan inte hämtas automatiskt." },
  // §7: kandidat + BLOCKED_BY_ROBOTS = manuell uppladdning oavsett identitetsnivå -
  // på BRF-sidan är föreningen redan given; identiteten visas separat på raden.
  FETCH_BLOCKED: { label: "Kräver manuell uppladdning", tone: "bg-amber-50 text-amber-700", hint: "Dokumentet finns hos extern källa men kan inte hämtas automatiskt; identiteten är trolig, inte säker - kontrollera källan." },
  PENDING_REVIEW: { label: "Hittad externt - kräver granskning", tone: "bg-slate-100 text-slate-700", hint: "Referens hittad; kontrollera källan innan import." },
  CONFLICT: { label: "Identitetskonflikt", tone: "bg-rose-100 text-rose-800", hint: "Källan pekar på en annan förening - ingen import." },
  LINK_UNAVAILABLE: { label: "Länk ej längre tillgänglig", tone: "bg-slate-200 text-slate-600", hint: "Referensen finns kvar som historik." },
  ALREADY_EXISTS: { label: "Dokument finns redan", tone: "bg-sky-100 text-sky-800", hint: "Ett permanent dokument för samma år finns redan." },
  IMPORTED: { label: "Importerad", tone: "bg-sky-50 text-sky-700", hint: "Referensen är importerad som permanent dokument." },
  REJECTED: { label: "Avvisad", tone: "bg-slate-200 text-slate-500", hint: "Observationen har avvisats vid granskning." },
};

const SOURCE_METHOD_LABEL: Record<string, string> = {
  BROKER: "Mäklarannons",
  WEBSITE: "Föreningens webbplats",
  MANAGER_HOSTED: "Förvaltarens sida",
  SVENSKBRF: "SvenskBRF",
  SEARCH: "Extern sökning",
  MANUAL: "Manuell registrering",
  OTHER: "Annan källa",
};

function fmtDate(iso: string | null): string {
  if (!iso) return "–";
  return new Date(iso).toLocaleDateString("sv-SE");
}

function providerLabel(task: InboxTask, obs: InboxObservation): string {
  return obs.providerLabel ?? obs.provider ?? obs.sourceDomain ?? task.providers.join(", ");
}

export function BrfDocumentFindingsCard({ brfId, onChanged, data, compact = false }: { brfId: string; onChanged?: () => void; /** BRF-116B: redan hämtad inkorgsdata från sidan - undviker dubbla anrop. */ data?: InboxListResponse | null; compact?: boolean }) {
  const [tasks, setTasks] = useState<InboxTask[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [refreshKey, setRefreshKey] = useState(0);

  const load = useCallback(async () => {
    if (data) {
      setTasks(data.items);
      setError(null);
      return;
    }
    try {
      // Alla uppgifter för föreningen, även importerade (§4: "visa tydligt om
      // dokumentet redan är importerat").
      const res = await listDocumentInbox({ brfId, onlyNotImported: false, pageSize: 100 });
      setTasks(res.items);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setTasks([]);
    }
  }, [brfId, data]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (cancelled) return;
      await load();
    })();
    return () => {
      cancelled = true;
    };
  }, [load, refreshKey]);

  const changed = () => {
    setRefreshKey((k) => k + 1);
    onChanged?.();
  };

  if (tasks === null) {
    return <p className="text-xs text-slate-400">Laddar externa dokumentfynd…</p>;
  }
  if (error) {
    return <p className="text-xs text-rose-700">Externa dokumentfynd kunde inte läsas: {error}</p>;
  }
  if (tasks.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-slate-200 p-3 text-xs text-slate-500" data-testid="brf-document-findings-empty">
        Inga externa dokumentfynd för föreningen ännu. En BRF-kontroll söker årsredovisningar hos mäklare, på föreningens webbplats och i övriga källor.
      </div>
    );
  }

  return (
    <div className="space-y-2" data-testid="brf-document-findings">
      <div className="flex items-center justify-between">
        <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{compact ? "Årsredovisningar" : "Externa dokumentfynd"} ({tasks.length})</p>
        <Link href={`/documents/inbox?brfId=${brfId}`} className="text-xs text-blue-600 hover:underline">
          Öppna i Dokumentfynd
        </Link>
      </div>
      {tasks.map((task) => {
        const primary = task.observations.find((o) => o.candidateId === task.primaryCandidateId) ?? task.observations[0];
        const state = BRF_STATE_LABELS[task.state];
        const multi = task.observationCount > 1;
        const isOpen = expanded[task.taskKey] ?? false;
        const documentId = task.existingDocumentId ?? primary.importedDocumentId;
        return (
          <div key={task.taskKey} className="rounded-lg border border-slate-200 bg-white p-3" data-testid="brf-document-finding">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900">
                  Årsredovisning {task.fiscalYear ?? "okänt år"}
                  {!task.isActiveYear && task.fiscalYear && <span className="ml-1 text-xs font-normal text-slate-500">(äldre år)</span>}
                </p>
                <p className="mt-0.5 text-xs text-slate-600">
                  Hittad hos: <span className="font-medium">{[...new Set(task.observations.map((o) => providerLabel(task, o)))].join(", ")}</span>
                  {" · "}Källa: {SOURCE_METHOD_LABEL[primary.sourceKind] ?? SOURCE_KIND_LABELS[primary.sourceKind]}
                  {multi && <> · {task.observationCount} källobservationer</>}
                </p>
                <p className="mt-0.5 text-xs text-slate-500">
                  {FETCH_STATUS_LABELS[primary.fetchStatus]} · identitet {IDENTITY_CONFIDENCE_LABELS[primary.identityConfidence]} · först sedd {fmtDate(task.firstSeenAt)} · senast {fmtDate(task.lastSeenAt)}
                </p>
              </div>
              <div className="text-right">
                <span className={`inline-block rounded px-2 py-0.5 text-xs font-medium ${state.tone}`} title={state.hint} data-testid="brf-document-finding-state">
                  {state.label}
                </span>
                {documentId && (
                  <div className="mt-1">
                    <Link href={`/documents/${documentId}`} className="text-xs text-blue-600 hover:underline">
                      Öppna dokument
                    </Link>
                  </div>
                )}
              </div>
            </div>

            {multi && (
              <div className="mt-2 text-xs">
                <button className="text-slate-600 underline" onClick={() => setExpanded((e) => ({ ...e, [task.taskKey]: !isOpen }))}>
                  {isOpen ? "Dölj källor ▲" : `Visa alla källor (${task.observationCount}) ▼`}
                </button>
              </div>
            )}

            <div className="mt-2">
              <ObservationActions obs={primary} task={task} onChanged={changed} />
            </div>

            {isOpen && (
              <ul className="mt-2 space-y-1 border-t border-dashed border-slate-200 pt-2 text-xs">
                {task.observations.map((o) => (
                  <li key={o.candidateId} className="flex flex-wrap items-center justify-between gap-2 rounded bg-slate-50 px-2 py-1">
                    <span>
                      <span className="font-medium">{o.providerLabel ?? o.sourceDomain}</span> · {SOURCE_METHOD_LABEL[o.sourceKind] ?? o.sourceKind} · {FETCH_STATUS_LABELS[o.fetchStatus]} · identitet {IDENTITY_CONFIDENCE_LABELS[o.identityConfidence]} · sedd {fmtDate(o.firstSeenAt)}–{fmtDate(o.lastSeenAt)}
                      {o.browsableSourcePageUrl && (
                        <>
                          {" · "}
                          <a href={o.browsableSourcePageUrl} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">
                            källsida
                          </a>
                        </>
                      )}
                      {o.browsableUrl && (
                        <>
                          {" · "}
                          <a href={o.browsableUrl} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">
                            original
                          </a>
                        </>
                      )}
                    </span>
                    {o.candidateId !== primary.candidateId && <ObservationActions obs={o} task={task} onChanged={changed} compact />}
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </div>
  );
}
