"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import {
  ApiError,
  BRF_ACTION_TYPE_LABELS,
  Brf,
  BrfSortField,
  COMPLETENESS_STATUS_LABELS,
  COMPLETENESS_STEP_LABELS,
  CompletenessStatus,
  CompletenessStepStatus,
  CreateWorkItemsBatchResult,
  QUEUEABLE_ACTION_TYPES,
  QueueableActionType,
  createWorkItemsBatch,
  fetchBrfs,
  fetchManagingAgents,
  fetchMunicipalities,
  ManagingAgent,
  SortOrder,
} from "@/lib/api";

const PAGE_SIZE = 25;

function formatApartments(count: number | null): string {
  if (count === null) return "–";
  return new Intl.NumberFormat("sv-SE").format(count);
}

const COLUMNS: { field: BrfSortField; label: string; align?: "right" }[] = [
  { field: "name", label: "BRF" },
  { field: "organisationNumber", label: "Org.nummer" },
  { field: "municipality", label: "Kommun" },
  { field: "apartmentCount", label: "Lägenheter", align: "right" },
  { field: "buildYear", label: "Byggår" },
  { field: "managingAgent", label: "Förvaltare" },
];

// BRF-021D DEL 6: en enda kompakt statuskolumn istället för att bredda
// tabellen med sex nya kolumner - en liten prick per steg (färg = status)
// plus nästa rekommenderade åtgärd som text. Tooltip ger detaljen.
const STEP_DOT_COLORS: Record<CompletenessStatus, string> = {
  KLAR: "bg-emerald-500",
  KLAR_AKTUELL: "bg-emerald-500",
  KRAVER_GRANSKNING: "bg-amber-500",
  PAGAR: "bg-blue-400",
  BLOCKERAD: "bg-red-500",
  SAKNAS: "bg-slate-200",
  ENDAST_HISTORISK: "bg-orange-400",
  SOKT_INGA_FYND: "bg-slate-400",
  // BRF-025C DEL 27/28: se motsvarande kommentar i brf/[id]/page.tsx.
  GRANSKAT_EJ_VERIFIERAT: "bg-sky-400",
};

function CompletenessCell({
  steps,
  nextAction,
  workQueueStatus,
  scbContactAvailable,
}: {
  steps: CompletenessStepStatus[];
  nextAction: { label: string; step: string | null };
  workQueueStatus?: { activeCount: number; hasStale: boolean } | null;
  scbContactAvailable?: boolean;
}) {
  return (
    <div>
      <div className="flex items-center gap-1">
        {steps.map((s) => (
          <span
            key={s.step}
            title={`${COMPLETENESS_STEP_LABELS[s.step]}: ${COMPLETENESS_STATUS_LABELS[s.status]} - ${s.detail}`}
            className={`h-2 w-2 rounded-full ${STEP_DOT_COLORS[s.status]}`}
          />
        ))}
      </div>
      <p className="mt-0.5 whitespace-nowrap text-xs text-slate-500">
        {nextAction.label}
        {/* BRF-022C DEL 10: stale-status synlig HÄR, utan att behöva besöka /work-queue. */}
        {workQueueStatus?.hasStale && (
          <span
            className="ml-1 inline-block rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-700"
            title="En väntande arbetspost för denna BRF är inte längre nödvändig."
          >
            Inaktuell
          </span>
        )}
        {/* BRF-023E DEL 27: lokalt känd, ej hämtad här - orsakar aldrig ett SCB-anrop. */}
        {scbContactAvailable && (
          <Link
            href="/brfs/population/contacts"
            className="ml-1 inline-block rounded-full bg-blue-100 px-1.5 py-0.5 text-[10px] font-medium text-blue-700 hover:bg-blue-200"
            title="En färsk SCB-kontaktpreview har ett importerbart telefon-/e-postvärde för denna BRF."
          >
            SCB-kontakt finns
          </Link>
        )}
      </p>
    </div>
  );
}

const WORK_FILTERS: { key: keyof WorkFilters; label: string }[] = [
  { key: "missingAnnualReport", label: "Saknar årsredovisning" },
  { key: "needsOcr", label: "Behöver OCR" },
  { key: "missingBoard", label: "Saknar styrelse" },
  { key: "boardNeedsReview", label: "Styrelse kräver granskning" },
  { key: "missingContact", label: "Saknar kontakt" },
  { key: "contactNeedsReview", label: "Kontakt kräver granskning" },
  { key: "missingTvBroadband", label: "Saknar TV/bredband" },
  { key: "hasBroadband", label: "Har bredband" },
  { key: "hasTv", label: "Har TV" },
  { key: "hasGroupAgreement", label: "Har gruppavtal" },
];

interface WorkFilters {
  missingAnnualReport: boolean;
  needsOcr: boolean;
  missingBoard: boolean;
  boardNeedsReview: boolean;
  missingContact: boolean;
  contactNeedsReview: boolean;
  missingTvBroadband: boolean;
  hasBroadband: boolean;
  hasTv: boolean;
  hasGroupAgreement: boolean;
}

const EMPTY_WORK_FILTERS: WorkFilters = {
  missingAnnualReport: false,
  needsOcr: false,
  missingBoard: false,
  boardNeedsReview: false,
  missingContact: false,
  contactNeedsReview: false,
  missingTvBroadband: false,
  hasBroadband: false,
  hasTv: false,
  hasGroupAgreement: false,
};

// BRF-022A DEL 12/13: sammanfattar valda BRF:ers rekommenderade åtgärder
// - "12 valda: 5 Leta efter årsredovisning, 3 Kör OCR, ...". Beräknas HELT
// klientsidan från redan hämtad completeness (ingen ny fråga).
function summarizeRecommendedActions(selected: Brf[]): { label: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const brf of selected) {
    const label = brf.completeness?.recommendedAction.label ?? "Okänt";
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count);
}

function SelectionBar({
  selected,
  onClear,
  onAddRecommended,
  onAddExplicit,
  busy,
  resultMessage,
}: {
  selected: Brf[];
  onClear: () => void;
  onAddRecommended: () => void;
  onAddExplicit: (actionType: QueueableActionType) => void;
  busy: boolean;
  resultMessage: string | null;
}) {
  const [showActionPicker, setShowActionPicker] = useState(false);
  const [pickedAction, setPickedAction] = useState<QueueableActionType>(QUEUEABLE_ACTION_TYPES[0]);
  const summary = summarizeRecommendedActions(selected);

  return (
    <div className="sticky top-4 z-10 mb-4 rounded-xl border border-blue-200 bg-blue-50 p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-blue-900">{selected.length} valda</p>
          <ul className="mt-1 space-y-0.5 text-xs text-blue-800">
            {summary.map((s) => (
              <li key={s.label}>
                {s.count} {s.label}
              </li>
            ))}
          </ul>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={onAddRecommended}
            disabled={busy}
            className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Lägg rekommenderade åtgärder i arbetskön
          </button>
          <div className="relative">
            <button
              onClick={() => setShowActionPicker((v) => !v)}
              disabled={busy}
              className="rounded-lg border border-blue-300 bg-white px-3 py-1.5 text-sm font-medium text-blue-700 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Välj åtgärd…
            </button>
            {showActionPicker && (
              <div className="absolute right-0 z-20 mt-1 flex w-64 flex-col gap-2 rounded-lg border border-slate-200 bg-white p-3 shadow-lg">
                <select
                  value={pickedAction}
                  onChange={(e) => setPickedAction(e.target.value as QueueableActionType)}
                  className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
                >
                  {QUEUEABLE_ACTION_TYPES.map((a) => (
                    <option key={a} value={a}>
                      {BRF_ACTION_TYPE_LABELS[a]}
                    </option>
                  ))}
                </select>
                <p className="text-[11px] text-slate-400">
                  Kontrolleras av backend - BRF:er där åtgärden inte är tillämplig hoppas över.
                </p>
                <button
                  onClick={() => {
                    setShowActionPicker(false);
                    onAddExplicit(pickedAction);
                  }}
                  disabled={busy}
                  className="rounded-md bg-blue-600 px-2 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Lägg vald åtgärd i kön
                </button>
              </div>
            )}
          </div>
          <button
            onClick={onClear}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-50"
          >
            Rensa markering
          </button>
        </div>
      </div>
      {resultMessage && <p className="mt-2 text-xs text-blue-900">{resultMessage}</p>}
    </div>
  );
}

function formatBatchResultMessage(result: CreateWorkItemsBatchResult): string {
  const { summary } = result;
  const parts = [`${summary.created} tillagda`];
  if (summary.skippedDuplicate > 0) parts.push(`${summary.skippedDuplicate} redan i kön`);
  if (summary.skippedNoActionNeeded > 0) parts.push(`${summary.skippedNoActionNeeded} inget arbete kvarstår`);
  if (summary.skippedNotApplicable > 0) parts.push(`${summary.skippedNotApplicable} åtgärden ej tillämplig`);
  return parts.join(" · ");
}

function SortIcon({ direction }: { direction: SortOrder | null }) {
  return (
    <span className="ml-1 inline-flex flex-col align-middle leading-none">
      <svg
        width="8"
        height="6"
        viewBox="0 0 8 6"
        className={direction === "asc" ? "fill-slate-900" : "fill-slate-300"}
      >
        <path d="M4 0L8 6H0L4 0Z" />
      </svg>
      <svg
        width="8"
        height="6"
        viewBox="0 0 8 6"
        className={`mt-0.5 ${direction === "desc" ? "fill-slate-900" : "fill-slate-300"}`}
      >
        <path d="M4 6L0 0H8L4 6Z" />
      </svg>
    </span>
  );
}

function BrfsPageInner() {
  const searchParams = useSearchParams();

  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  // BRF-028 DEL 4: samma princip som workFilters nedan (BRF-021D DEL 13) -
  // initieras från URL:en så ett klick från dokumenttäckningsöversikten
  // landar med rätt kommun redan vald.
  const [municipality, setMunicipality] = useState(() => searchParams.get("municipality") ?? "");
  const [managingAgentId, setManagingAgentId] = useState("");
  const [page, setPage] = useState(1);
  const [sortBy, setSortBy] = useState<BrfSortField>("name");
  const [sortOrder, setSortOrder] = useState<SortOrder>("asc");

  // BRF-021D DEL 13: initieras från URL-parametrar så att ett klick från
  // Dashboard ("Saknar årsredovisning" osv.) landar med rätt filter aktivt.
  const [workFilters, setWorkFilters] = useState<WorkFilters>(() => {
    const initial = { ...EMPTY_WORK_FILTERS };
    for (const { key } of WORK_FILTERS) {
      if (searchParams.get(key) === "true") initial[key] = true;
    }
    return initial;
  });

  const [municipalities, setMunicipalities] = useState<string[]>([]);
  const [managingAgents, setManagingAgents] = useState<ManagingAgent[]>([]);

  const [items, setItems] = useState<Brf[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // BRF-022A DEL 12: en Map (inte bara ett Set av id:n) så markeringen
  // BEVARAR varje BRF:s redan hämtade completeness/recommendedAction även
  // om användaren byter sida - annars skulle batch-sammanfattningen (DEL 13)
  // tappa data för BRF:er som inte längre finns på aktuell sida.
  const [selected, setSelected] = useState<Map<string, Brf>>(new Map());
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchMessage, setBatchMessage] = useState<string | null>(null);

  const activeWorkFilterCount = useMemo(() => Object.values(workFilters).filter(Boolean).length, [workFilters]);

  useEffect(() => {
    const timeout = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 300);
    return () => clearTimeout(timeout);
  }, [search]);

  useEffect(() => {
    fetchMunicipalities().then(setMunicipalities).catch(() => setMunicipalities([]));
    fetchManagingAgents().then(setManagingAgents).catch(() => setManagingAgents([]));
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const res = await fetchBrfs({
          search: debouncedSearch,
          municipality,
          managingAgentId,
          page,
          pageSize: PAGE_SIZE,
          sortBy,
          sortOrder,
          ...workFilters,
        });
        if (cancelled) return;
        setItems(res.items);
        setTotal(res.total);
        setTotalPages(res.totalPages);
      } catch {
        if (!cancelled) setError("Kunde inte hämta BRF-listan. Kontrollera att backend körs på port 4100.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [debouncedSearch, municipality, managingAgentId, page, sortBy, sortOrder, workFilters]);

  function handleSort(field: BrfSortField) {
    if (field === sortBy) {
      setSortOrder((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortBy(field);
      setSortOrder("asc");
    }
    setPage(1);
  }

  function toggleWorkFilter(key: keyof WorkFilters) {
    setWorkFilters((prev) => ({ ...prev, [key]: !prev[key] }));
    setPage(1);
  }

  function toggleSelected(brf: Brf) {
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(brf.id)) next.delete(brf.id);
      else next.set(brf.id, brf);
      return next;
    });
  }

  const allOnPageSelected = items.length > 0 && items.every((b) => selected.has(b.id));

  function toggleSelectAllOnPage() {
    setSelected((prev) => {
      const next = new Map(prev);
      if (allOnPageSelected) {
        for (const b of items) next.delete(b.id);
      } else {
        for (const b of items) next.set(b.id, b);
      }
      return next;
    });
  }

  async function handleAddRecommended() {
    setBatchBusy(true);
    setBatchMessage(null);
    try {
      const result = await createWorkItemsBatch([...selected.keys()]);
      setBatchMessage(formatBatchResultMessage(result));
      setSelected(new Map());
    } catch (err) {
      setBatchMessage(err instanceof ApiError ? err.message : "Kunde inte lägga till i arbetskön.");
    } finally {
      setBatchBusy(false);
    }
  }

  async function handleAddExplicitAction(actionType: QueueableActionType) {
    setBatchBusy(true);
    setBatchMessage(null);
    try {
      const result = await createWorkItemsBatch([...selected.keys()], { actionType });
      setBatchMessage(formatBatchResultMessage(result));
      setSelected(new Map());
    } catch (err) {
      setBatchMessage(err instanceof ApiError ? err.message : "Kunde inte lägga till i arbetskön.");
    } finally {
      setBatchBusy(false);
    }
  }

  return (
    <div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">BRF-register</h1>
        <p className="mt-1 text-sm text-slate-500">
          {loading ? "Laddar…" : `${total} ${total === 1 ? "bostadsrättsförening" : "bostadsrättsföreningar"} i Göteborg med omnejd`}
        </p>
      </header>

      <div className="mb-3 flex flex-wrap items-center gap-3">
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Sök på namn, officiellt namn, organisationsnummer eller adress…"
          className="w-72 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
        />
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
        <select
          value={managingAgentId}
          onChange={(e) => {
            setManagingAgentId(e.target.value);
            setPage(1);
          }}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
        >
          <option value="">Alla förvaltare</option>
          {managingAgents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name} ({a.brfCount})
            </option>
          ))}
        </select>
        {activeWorkFilterCount > 0 && (
          <button
            onClick={() => {
              setWorkFilters({ ...EMPTY_WORK_FILTERS });
              setPage(1);
            }}
            className="text-xs font-medium text-blue-600 hover:underline"
          >
            Rensa arbetsfilter ({activeWorkFilterCount})
          </button>
        )}
      </div>

      {/* BRF-021D DEL 7: filter för "behöver arbete" - kompakta chips, återanvänder samma flaggor som Dashboard länkar till. */}
      <div className="mb-4 flex flex-wrap gap-1.5">
        {WORK_FILTERS.map(({ key, label }) => (
          <button
            key={key}
            onClick={() => toggleWorkFilter(key)}
            className={`rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
              workFilters[key] ? "border-blue-400 bg-blue-50 text-blue-700" : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {selected.size > 0 && (
        <SelectionBar
          selected={[...selected.values()]}
          onClear={() => setSelected(new Map())}
          onAddRecommended={handleAddRecommended}
          onAddExplicit={handleAddExplicitAction}
          busy={batchBusy}
          resultMessage={batchMessage}
        />
      )}

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="w-8 px-3 py-1.5">
                <input
                  type="checkbox"
                  checked={allOnPageSelected}
                  onChange={toggleSelectAllOnPage}
                  aria-label="Markera alla på sidan"
                  className="h-3.5 w-3.5 rounded border-slate-300"
                />
              </th>
              {COLUMNS.map((col) => (
                <th key={col.field} className={`px-3 py-1.5 font-medium ${col.align === "right" ? "text-right" : ""}`}>
                  <button type="button" onClick={() => handleSort(col.field)} className="inline-flex items-center hover:text-slate-900">
                    {col.label}
                    <SortIcon direction={sortBy === col.field ? sortOrder : null} />
                  </button>
                </th>
              ))}
              <th className="px-3 py-1.5 font-medium">Datakomplettering</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {error && (
              <tr>
                <td colSpan={8} className="px-3 py-6 text-center text-sm text-red-600">
                  {error}
                </td>
              </tr>
            )}
            {!error && !loading && items.length === 0 && (
              <tr>
                <td colSpan={8} className="px-3 py-6 text-center text-sm text-slate-500">
                  Inga BRF:er matchade sökningen/filtren.
                </td>
              </tr>
            )}
            {!error &&
              items.map((brf) => (
                <tr key={brf.id} className={`hover:bg-slate-50 ${selected.has(brf.id) ? "bg-blue-50/50" : ""}`}>
                  <td className="px-3 py-1.5">
                    <input
                      type="checkbox"
                      checked={selected.has(brf.id)}
                      onChange={() => toggleSelected(brf)}
                      aria-label={`Markera ${brf.name}`}
                      className="h-3.5 w-3.5 rounded border-slate-300"
                    />
                  </td>
                  <td className="px-3 py-1.5 font-medium text-slate-900">
                    <Link href={`/brf/${brf.id}`} className="text-blue-600 hover:underline">
                      {brf.name}
                    </Link>
                  </td>
                  <td className="px-3 py-1.5 text-slate-600">{brf.organisationNumber ?? "–"}</td>
                  <td className="px-3 py-1.5 text-slate-600">{brf.municipality ?? "–"}</td>
                  <td className="px-3 py-1.5 text-right text-slate-600">{formatApartments(brf.apartmentCount)}</td>
                  <td className="px-3 py-1.5 text-slate-600">{brf.buildYear ?? "–"}</td>
                  <td className="px-3 py-1.5 text-slate-600">{brf.managingAgent?.name ?? "–"}</td>
                  <td className="px-3 py-1.5">
                    {brf.completeness ? (
                      <CompletenessCell
                        steps={brf.completeness.steps}
                        nextAction={brf.completeness.nextAction}
                        workQueueStatus={brf.workQueueStatus}
                        scbContactAvailable={brf.scbContactAvailable}
                      />
                    ) : (
                      <span className="text-xs text-slate-400">–</span>
                    )}
                  </td>
                </tr>
              ))}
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

export default function BrfsPage() {
  return (
    <Suspense fallback={<div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8 text-sm text-slate-500">Laddar…</div>}>
      <BrfsPageInner />
    </Suspense>
  );
}
