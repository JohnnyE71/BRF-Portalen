"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Fragment, Suspense, useEffect, useMemo, useState } from "react";
import {
  ApiError,
  BRF_ACTION_TYPE_LABELS,
  EXECUTABLE_ACTION_TYPES,
  QUEUEABLE_ACTION_TYPES,
  QueueableActionType,
  REVIEW_ACTION_TYPES,
  WORK_ITEM_PRIORITY_LABELS,
  WORK_ITEM_STATUS_LABELS,
  WorkItem,
  WorkItemPriority,
  WorkItemStatus,
  cancelWorkItem,
  createWorkItem,
  fetchMunicipalities,
  fetchWorkQueue,
  retryWorkItem,
  reviewLinkForActionType,
  reviewLinkForStep,
  startWorkItem,
  startWorkItemsBatch,
} from "@/lib/api";

const PAGE_SIZE = 25;
const RUNNING_POLL_MS = 4000;

const STATUS_OPTIONS: WorkItemStatus[] = ["PENDING", "RUNNING", "COMPLETED", "FAILED", "CANCELLED"];
const PRIORITY_OPTIONS: WorkItemPriority[] = ["HIGH", "NORMAL", "LOW"];

const STATUS_STYLES: Record<WorkItemStatus, string> = {
  PENDING: "bg-slate-100 text-slate-600",
  RUNNING: "bg-blue-100 text-blue-700",
  COMPLETED: "bg-emerald-100 text-emerald-700",
  FAILED: "bg-red-100 text-red-700",
  CANCELLED: "bg-slate-200 text-slate-500",
};

const PRIORITY_STYLES: Record<WorkItemPriority, string> = {
  HIGH: "bg-amber-100 text-amber-700",
  NORMAL: "bg-slate-100 text-slate-600",
  LOW: "bg-slate-50 text-slate-400",
};

function isExecutable(actionType: QueueableActionType): boolean {
  return (EXECUTABLE_ACTION_TYPES as string[]).includes(actionType);
}

function StatusBadge({ status }: { status: WorkItemStatus }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLES[status]}`}>
      {WORK_ITEM_STATUS_LABELS[status]}
    </span>
  );
}

function formatDateTime(value: string | null): string {
  if (!value) return "–";
  return new Date(value).toLocaleString("sv-SE", { dateStyle: "medium", timeStyle: "short" });
}

function formatElapsed(startedAt: string, nowMs: number): string {
  const seconds = Math.max(0, Math.floor((nowMs - new Date(startedAt).getTime()) / 1000));
  if (seconds < 60) return `${seconds} sek`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${minutes} min ${rest} sek`;
}

/** BRF-022B DEL 15: klient-side ticking räknare - inget extra backend-anrop per sekund, bara omritning. */
function useNowTick(enabled: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [enabled]);
  return now;
}

function ProgressText({ item }: { item: WorkItem }) {
  if (item.status !== "RUNNING") return null;
  const data = item.resultData as { pagesProcessed?: number; totalPages?: number } | null;
  if (item.actionType === "RUN_OCR" && data?.totalPages) {
    return (
      <span className="text-xs text-blue-700">
        {data.pagesProcessed ?? 0}/{data.totalPages} sidor
      </span>
    );
  }
  return null;
}

interface ConfirmState {
  title: string;
  message: string;
  onConfirm: () => void;
}

function ConfirmDialog({ state, onCancel }: { state: ConfirmState; onCancel: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
      <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl">
        <h2 className="text-base font-semibold text-slate-900">{state.title}</h2>
        <p className="mt-2 text-sm text-slate-600">{state.message}</p>
        <div className="mt-5 flex justify-end gap-2">
          <button
            onClick={onCancel}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-50"
          >
            Avbryt
          </button>
          <button
            onClick={state.onConfirm}
            className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700"
          >
            Starta
          </button>
        </div>
      </div>
    </div>
  );
}

function DetailRow({ item }: { item: WorkItem }) {
  const data = item.resultData as Record<string, unknown> | null;
  return (
    <tr>
      <td colSpan={9} className="bg-slate-50 px-6 py-4">
        <div className="grid grid-cols-2 gap-x-8 gap-y-1 text-xs text-slate-600 sm:grid-cols-3">
          <div><span className="text-slate-400">Org.nr:</span> {item.brf.organisationNumber ?? "–"}</div>
          <div><span className="text-slate-400">Kommun:</span> {item.brf.municipality ?? "–"}</div>
          <div><span className="text-slate-400">Manuellt vald:</span> {item.isManualOverride ? "Ja" : "Nej"}</div>
          <div><span className="text-slate-400">Skapad:</span> {formatDateTime(item.createdAt)}</div>
          <div><span className="text-slate-400">Startad:</span> {formatDateTime(item.startedAt)}</div>
          <div><span className="text-slate-400">Avslutad:</span> {formatDateTime(item.finishedAt)}</div>
          {item.resultOutcome && (
            <div><span className="text-slate-400">Utfall:</span> {item.resultOutcome === "SUCCESS" ? "Utfört" : "Inte längre nödvändigt"}</div>
          )}
          {item.resultSummary && (
            <div className="col-span-full"><span className="text-slate-400">Resultat:</span> {item.resultSummary}</div>
          )}
          {item.nextRecommendedAction && item.nextRecommendedAction.actionType !== "NONE" && (
            <div className="col-span-full"><span className="text-slate-400">Nästa rekommenderade steg:</span> {item.nextRecommendedAction.label}</div>
          )}
          {item.errorMessage && (
            <div className="col-span-full text-red-600"><span className="text-slate-400">Fel:</span> {item.errorMessage}</div>
          )}
          {data && Array.isArray(data.documentIds) && data.documentIds.length > 0 && (
            <div className="col-span-full">
              <span className="text-slate-400">Dokument:</span>{" "}
              {(data.documentIds as string[]).map((id, i) => (
                <span key={id}>
                  {i > 0 && ", "}
                  <Link href={`/documents/${id}`} className="text-blue-600 hover:underline">{id.slice(0, 8)}…</Link>
                </span>
              ))}
            </div>
          )}
          <div className="col-span-full pt-1">
            <Link href={`/brf/${item.brfId}`} className="font-medium text-blue-600 hover:underline">
              Öppna BRF →
            </Link>
          </div>
        </div>
      </td>
    </tr>
  );
}

function WorkQueuePageInner() {
  const searchParams = useSearchParams();
  const brfId = searchParams.get("brfId") ?? undefined;

  const [items, setItems] = useState<WorkItem[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const [status, setStatus] = useState<WorkItemStatus | "">("");
  const [actionType, setActionType] = useState<QueueableActionType | "">("");
  const [priority, setPriority] = useState<WorkItemPriority | "">("");
  const [municipality, setMunicipality] = useState("");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [municipalities, setMunicipalities] = useState<string[]>([]);

  const hasRunning = items.some((i) => i.status === "RUNNING");
  const now = useNowTick(hasRunning);

  useEffect(() => {
    fetchMunicipalities().then(setMunicipalities).catch(() => setMunicipalities([]));
  }, []);

  useEffect(() => {
    const timeout = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 300);
    return () => clearTimeout(timeout);
  }, [search]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const res = await fetchWorkQueue({
          status: status || undefined,
          actionType: actionType || undefined,
          priority: priority || undefined,
          municipality: municipality || undefined,
          brfId,
          search: debouncedSearch || undefined,
          page,
          pageSize: PAGE_SIZE,
        });
        if (cancelled) return;
        setItems(res.items);
        setTotal(res.total);
        setTotalPages(res.totalPages);
      } catch {
        if (!cancelled) setError("Kunde inte hämta arbetskön. Kontrollera att backend körs på port 4100.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [status, actionType, priority, municipality, brfId, debouncedSearch, page, refreshToken]);

  // BRF-022B DEL 13: pollar sidan medan minst ett synligt jobb faktiskt kör -
  // inget extra anrop per sekund, bara var 4:e sekund tills det är klart.
  useEffect(() => {
    if (!hasRunning) return;
    const interval = setInterval(() => setRefreshToken((t) => t + 1), RUNNING_POLL_MS);
    return () => clearInterval(interval);
  }, [hasRunning]);

  async function handleCancel(id: string) {
    setBusyId(id);
    setMessage(null);
    try {
      await cancelWorkItem(id);
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : "Kunde inte avbryta arbetsposten.");
    } finally {
      setBusyId(null);
    }
  }

  async function doStart(id: string) {
    setBusyId(id);
    setMessage(null);
    setConfirm(null);
    try {
      await startWorkItem(id);
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : "Kunde inte starta åtgärden.");
    } finally {
      setBusyId(null);
    }
  }

  function handleStartClick(item: WorkItem) {
    setConfirm({
      title: "Starta åtgärden",
      message: `Starta åtgärden "${BRF_ACTION_TYPE_LABELS[item.actionType]}" för "${item.brf.name}"?`,
      onConfirm: () => doStart(item.id),
    });
  }

  async function handleRetry(id: string) {
    setBusyId(id);
    setMessage(null);
    try {
      await retryWorkItem(id);
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : "Kunde inte skapa en ny arbetspost.");
    } finally {
      setBusyId(null);
    }
  }

  // BRF-022C DEL 7: INGEN automatisk kedjning - detta anropas ENDAST när
  // användaren aktivt klickar "Lägg nästa steg i arbetskön".
  async function handleQueueNextStep(item: WorkItem) {
    if (!item.nextRecommendedAction || item.nextRecommendedAction.actionType === "NONE") return;
    setBusyId(item.id);
    setMessage(null);
    try {
      await createWorkItem(item.brfId, { actionType: item.nextRecommendedAction.actionType as QueueableActionType });
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : "Kunde inte lägga nästa steg i arbetskön.");
    } finally {
      setBusyId(null);
    }
  }

  function toggleSelected(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const startableSelected = useMemo(
    () => items.filter((i) => selected.has(i.id) && i.status === "PENDING" && isExecutable(i.actionType) && !i.isStale),
    [items, selected],
  );

  async function doStartBatch() {
    const ids = startableSelected.map((i) => i.id);
    setConfirm(null);
    setMessage(null);
    try {
      const res = await startWorkItemsBatch(ids);
      setMessage(`${res.queued} åtgärd(er) startade${res.rejected.length > 0 ? `, ${res.rejected.length} kunde inte startas` : ""}.`);
      setSelected(new Set());
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : "Kunde inte starta valda åtgärder.");
    }
  }

  function handleStartBatchClick() {
    if (startableSelected.length === 0) return;
    setConfirm({
      title: "Starta valda åtgärder",
      message: `Starta ${startableSelected.length} åtgärd(er) sekventiellt (en i taget)?`,
      onConfirm: doStartBatch,
    });
  }

  return (
    <div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8">
      {confirm && <ConfirmDialog state={confirm} onCancel={() => setConfirm(null)} />}
      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Arbetskö</h1>
        <p className="mt-1 text-sm text-slate-500">
          {loading ? "Laddar…" : `${total} arbetspost${total === 1 ? "" : "er"}`} · maskinella åtgärder (webbplats, årsredovisning, OCR, styrelse, kontakter) startas härifrån; granskningar öppnas på BRF-sidan eller i respektive granskningsvy.
        </p>
      </header>

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Sök på BRF-namn eller org.nummer…"
          className="w-64 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
        />
        <select
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as WorkItemStatus | "");
            setPage(1);
          }}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
        >
          <option value="">Alla statusar</option>
          {STATUS_OPTIONS.map((s) => (
            <option key={s} value={s}>
              {WORK_ITEM_STATUS_LABELS[s]}
            </option>
          ))}
        </select>
        <select
          value={actionType}
          onChange={(e) => {
            setActionType(e.target.value as QueueableActionType | "");
            setPage(1);
          }}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
        >
          <option value="">Alla åtgärder</option>
          {QUEUEABLE_ACTION_TYPES.map((a) => (
            <option key={a} value={a}>
              {BRF_ACTION_TYPE_LABELS[a]}
            </option>
          ))}
        </select>
        <select
          value={priority}
          onChange={(e) => {
            setPriority(e.target.value as WorkItemPriority | "");
            setPage(1);
          }}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
        >
          <option value="">Alla prioriteter</option>
          {PRIORITY_OPTIONS.map((p) => (
            <option key={p} value={p}>
              {WORK_ITEM_PRIORITY_LABELS[p]}
            </option>
          ))}
        </select>
        <select
          value={municipality}
          onChange={(e) => {
            setMunicipality(e.target.value);
            setPage(1);
          }}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
        >
          <option value="">Alla kommuner</option>
          {municipalities.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      </div>

      {startableSelected.length > 0 && (
        <div className="mb-4 flex items-center justify-between rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5">
          <span className="text-sm text-blue-800">{startableSelected.length} valda kan startas</span>
          <button
            onClick={handleStartBatchClick}
            className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700"
          >
            Starta valda
          </button>
        </div>
      )}

      {message && <p className="mb-3 text-sm text-slate-700">{message}</p>}

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="w-8 px-4 py-3"></th>
              <th className="px-4 py-3 font-medium">BRF</th>
              <th className="px-4 py-3 font-medium">Kommun</th>
              <th className="px-4 py-3 font-medium">Åtgärd</th>
              <th className="px-4 py-3 font-medium">Anledning / resultat</th>
              <th className="px-4 py-3 font-medium">Status</th>
              <th className="px-4 py-3 font-medium">Prioritet</th>
              <th className="px-4 py-3 font-medium">Skapad</th>
              <th className="px-4 py-3 font-medium">Åtgärd</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {error && (
              <tr>
                <td colSpan={9} className="px-4 py-8 text-center text-sm text-red-600">
                  {error}
                </td>
              </tr>
            )}
            {!error && !loading && items.length === 0 && (
              <tr>
                <td colSpan={9} className="px-4 py-8 text-center text-sm text-slate-500">
                  Inga arbetsposter matchade filtren.
                </td>
              </tr>
            )}
            {!error &&
              items.map((item) => {
                const executable = isExecutable(item.actionType);
                const canStart = item.status === "PENDING" && executable && !item.isStale;
                return (
                  <Fragment key={item.id}>
                    <tr
                      className="cursor-pointer hover:bg-slate-50"
                      onClick={() => setExpandedId(expandedId === item.id ? null : item.id)}
                    >
                      <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                        {item.status === "PENDING" && executable && (
                          <input
                            type="checkbox"
                            checked={selected.has(item.id)}
                            onChange={() => toggleSelected(item.id)}
                            className="h-4 w-4 rounded border-slate-300"
                          />
                        )}
                      </td>
                      <td className="px-4 py-3 font-medium text-slate-900">
                        <Link href={`/brf/${item.brfId}`} className="text-blue-600 hover:underline" onClick={(e) => e.stopPropagation()}>
                          {item.brf.name}
                        </Link>
                      </td>
                      <td className="px-4 py-3 text-slate-600">{item.brf.municipality ?? "–"}</td>
                      <td className="px-4 py-3 text-slate-600">
                        {BRF_ACTION_TYPE_LABELS[item.actionType]}
                        {!executable && (
                          <span className="ml-1.5 inline-block rounded-full bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-500">
                            Manuell granskning
                          </span>
                        )}
                      </td>
                      <td className="max-w-xs px-4 py-3 text-slate-500">
                        {item.status === "COMPLETED" && item.resultSummary ? item.resultSummary : item.reason}
                        {item.status === "COMPLETED" && item.nextRecommendedAction && item.nextRecommendedAction.actionType !== "NONE" && (
                          <p className="mt-0.5 text-xs text-slate-600">
                            Nästa steg: <span className="font-medium">{item.nextRecommendedAction.label}</span>
                          </p>
                        )}
                        {item.isStale && (
                          <span className="ml-1.5 inline-block rounded-full bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-700" title="BRF:ens data har ändrats sedan posten köades - åtgärden är kanske inte längre nödvändig.">
                            Inaktuell
                          </span>
                        )}
                        {item.status === "RUNNING" && (
                          <div className="mt-0.5 flex items-center gap-2">
                            <span className="text-xs text-blue-700">{item.startedAt ? `Pågår · ${formatElapsed(item.startedAt, now)}` : "Pågår"}</span>
                            <ProgressText item={item} />
                          </div>
                        )}
                        {item.errorMessage && <p className="mt-0.5 text-xs text-red-600">{item.errorMessage}</p>}
                      </td>
                      <td className="px-4 py-3">
                        <StatusBadge status={item.status} />
                      </td>
                      <td className="px-4 py-3">
                        <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${PRIORITY_STYLES[item.priority]}`}>
                          {WORK_ITEM_PRIORITY_LABELS[item.priority]}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-slate-500">{formatDateTime(item.createdAt)}</td>
                      <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                        <div className="flex flex-wrap gap-1.5">
                          {canStart && (
                            <button
                              onClick={() => handleStartClick(item)}
                              disabled={busyId === item.id}
                              className="rounded-md border border-blue-300 bg-blue-50 px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              Starta
                            </button>
                          )}
                          {item.status === "PENDING" && (
                            <button
                              onClick={() => handleCancel(item.id)}
                              disabled={busyId === item.id}
                              className="rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              Avbryt
                            </button>
                          )}
                          {item.status === "RUNNING" && (
                            <span className="px-2 py-1 text-xs text-slate-400" title="Kan inte avbrytas efter att körningen startat">
                              Kan inte avbrytas
                            </span>
                          )}
                          {item.status === "FAILED" && (
                            <button
                              onClick={() => handleRetry(item.id)}
                              disabled={busyId === item.id}
                              className="rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              Försök igen
                            </button>
                          )}
                          {!executable && item.status === "PENDING" && (
                            <Link
                              href={reviewLinkForActionType(item.brfId, item.actionType)}
                              className="rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50"
                            >
                              Öppna för granskning
                            </Link>
                          )}
                          {item.status === "COMPLETED" && item.nextRecommendedAction && item.nextRecommendedAction.actionType !== "NONE" && (
                            REVIEW_ACTION_TYPES.includes(item.nextRecommendedAction.actionType as QueueableActionType) ? (
                              // BRF-022C DEL 8: nästa steg kräver mänsklig granskning - ALDRIG en "lägg i kön"-knapp för detta.
                              <Link
                                href={reviewLinkForStep(item.brfId, item.nextRecommendedAction.sourceStep)}
                                className="rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50"
                              >
                                {item.nextRecommendedAction.label}
                              </Link>
                            ) : (
                              <button
                                onClick={() => handleQueueNextStep(item)}
                                disabled={busyId === item.id}
                                className="rounded-md border border-blue-300 bg-blue-50 px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                Lägg nästa steg i arbetskön
                              </button>
                            )
                          )}
                        </div>
                      </td>
                    </tr>
                    {expandedId === item.id && <DetailRow item={item} />}
                  </Fragment>
                );
              })}
          </tbody>
        </table>
      </div>

      {totalPages > 1 && (
        <div className="mt-4 flex items-center justify-between text-sm text-slate-600">
          <button
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            disabled={page <= 1}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Föregående
          </button>
          <span>
            Sida {page} av {totalPages}
          </span>
          <button
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            disabled={page >= totalPages}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Nästa
          </button>
        </div>
      )}
    </div>
  );
}

export default function WorkQueuePage() {
  return (
    <Suspense fallback={<div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8 text-sm text-slate-500">Laddar…</div>}>
      <WorkQueuePageInner />
    </Suspense>
  );
}
