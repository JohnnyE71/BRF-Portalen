"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ApiError,
  OfficialMunicipality,
  ScbContactFieldStatus,
  ScbContactGlobalSummary,
  ScbContactImportField,
  ScbContactImportResult,
  ScbContactPreviewItem,
  ScbContactPreviewRun,
  cancelScbContactPreview,
  fetchOfficialMunicipalities,
  fetchScbContactGlobalSummary,
  fetchScbContactPreviewItems,
  fetchScbContactPreviewRun,
  importScbContactsFromRun,
  listScbContactPreviewRuns,
  startScbContactPreview,
} from "@/lib/api";

/**
 * BRF-023E DEL 6-30: skalar BRF-023D:s (synkrona, Askersund-lagom)
 * kontaktsida till en PERSISTENT, ASYNKRON körning. FAS A (förhandsgranskning)
 * är alltid read-only och skapar ALDRIG en BrfContact (DEL 9) - kräver ett
 * explicit klick, aldrig automatisk vid sidvisning eller polling. FAS B
 * (import) kräver ett aktivt urval PLUS en separat bekräftelse (DEL 16) -
 * ingen "importera alla"-genväg finns här eller på servern.
 */

type SelectionKey = `${string}:${ScbContactImportField}`;

function selectionKey(itemId: string, field: ScbContactImportField): SelectionKey {
  return `${itemId}:${field}`;
}

function isSelectable(item: ScbContactPreviewItem, field: ScbContactImportField): boolean {
  // SCB-BRF-146 STEG 17/19: en MUNICIPALITY_CONFLICT- eller DUPLICATE_ORG_NUMBER-post
  // har ALDRIG rätt att importeras, oavsett fältets NEW/VALID-status.
  if (!item.brfId || item.matchStatus !== "MATCHED") return false;
  const status = field === "PHONE" ? item.phoneStatus : item.emailStatus;
  const validity = field === "PHONE" ? item.phoneValidity : item.emailValidity;
  return (status === "NEW" || status === "DIFFERENT_EXISTING_VALUE") && validity === "VALID";
}

function matchesContactFilter(item: ScbContactPreviewItem, filter: ContactFilter, term: string): boolean {
  if (term && !item.scbName.toLocaleLowerCase("sv-SE").includes(term) && !item.organisationNumber.includes(term)) {
    return false;
  }
  if (filter === "ALLA") return true;
  if (filter === "IMPORTERBAR") return isSelectable(item, "PHONE") || isSelectable(item, "EMAIL");
  if (filter === "NO_BRF") return !item.brfId;
  if (filter === "MUNICIPALITY_CONFLICT") return item.matchStatus === "MUNICIPALITY_CONFLICT";
  if (filter === "DUPLICATE_ORG_NUMBER") return item.matchStatus === "DUPLICATE_ORG_NUMBER";
  if (filter === "NEW") return item.phoneStatus === "NEW" || item.emailStatus === "NEW";
  if (filter === "EXISTING") return item.phoneStatus === "EXISTING" || item.emailStatus === "EXISTING";
  if (filter === "DIFFERENT_EXISTING_VALUE") {
    return item.phoneStatus === "DIFFERENT_EXISTING_VALUE" || item.emailStatus === "DIFFERENT_EXISTING_VALUE";
  }
  if (filter === "INVALID") return item.phoneStatus === "INVALID" || item.emailStatus === "INVALID";
  if (filter === "HAR_TELEFON") return item.phoneOriginal !== null;
  if (filter === "HAR_EPOST") return item.emailOriginal !== null;
  if (filter === "HAR_BADA") return item.phoneOriginal !== null && item.emailOriginal !== null;
  if (filter === "SAKNAR_BADA") return item.phoneOriginal === null && item.emailOriginal === null;
  return true;
}

const FIELD_STATUS_LABELS: Record<ScbContactFieldStatus, string> = {
  NEW: "Ny uppgift",
  EXISTING: "Redan känd (identisk)",
  DIFFERENT_EXISTING_VALUE: "Avviker från befintlig uppgift",
  EMPTY: "Saknas hos SCB",
  INVALID: "Ogiltigt format",
};

const FIELD_STATUS_STYLES: Record<ScbContactFieldStatus, string> = {
  NEW: "bg-blue-100 text-blue-700",
  EXISTING: "bg-slate-100 text-slate-600",
  DIFFERENT_EXISTING_VALUE: "bg-amber-100 text-amber-700",
  EMPTY: "bg-slate-100 text-slate-400",
  INVALID: "bg-red-100 text-red-700",
};

const IMPORT_OUTCOME_LABELS: Record<string, string> = {
  CREATED: "Importerad",
  ALREADY_EXISTS: "Redan importerad tidigare",
  SKIPPED_INVALID: "Hoppades över (ogiltigt vid färsk kontroll)",
  SKIPPED_NO_BRF: "Hoppades över (ingen BRF-matchning)",
  SKIPPED_MUNICIPALITY_CONFLICT: "Hoppades över (BRF hittad, men i en annan kommun)",
  SKIPPED_DUPLICATE_ORG_NUMBER: "Hoppades över (organisationsnumret matchar flera BRF)",
  SKIPPED_STALE: "Hoppades över (förhandsgranskningen är inaktuell)",
  FAILED: "Misslyckades",
};

const MATCH_STATUS_LABELS: Record<string, string> = {
  MATCHED: "",
  NO_BRF: "Ingen BRF",
  MUNICIPALITY_CONFLICT: "BRF hittad – annan kommun",
  DUPLICATE_ORG_NUMBER: "Flera BRF matchar org.nr",
};

const RUN_STATUS_LABELS: Record<string, string> = {
  PENDING: "Startar",
  RUNNING: "Hämtar/bearbetar",
  COMPLETED: "Klar",
  FAILED: "Misslyckades",
  CANCELLED: "Avbruten",
};

type ContactFilter =
  | "ALLA"
  | "IMPORTERBAR"
  | "NO_BRF"
  | "MUNICIPALITY_CONFLICT"
  | "DUPLICATE_ORG_NUMBER"
  | "NEW"
  | "EXISTING"
  | "DIFFERENT_EXISTING_VALUE"
  | "INVALID"
  | "HAR_TELEFON"
  | "HAR_EPOST"
  | "HAR_BADA"
  | "SAKNAR_BADA";

/** DEL 8: progress-stadier - "Klar"/"Misslyckades"/"Avbruten" härleds direkt från run.status, resten från processed/populationTotal. */
function progressStage(run: ScbContactPreviewRun): string {
  if (run.status === "COMPLETED") return "Klar";
  if (run.status === "FAILED") return "Misslyckades";
  if (run.status === "CANCELLED") return "Avbruten";
  if (run.status === "PENDING") return "Startar";
  if (run.populationTotal === 0) return "Hämtar SCB-data";
  if (run.processed === 0) return "Matchar mot BRF:er";
  return "Jämför kontaktuppgifter";
}

function FieldCell({
  item,
  field,
  selected,
  onToggle,
}: {
  item: ScbContactPreviewItem;
  field: ScbContactImportField;
  selected: boolean;
  onToggle: () => void;
}) {
  const original = field === "PHONE" ? item.phoneOriginal : item.emailOriginal;
  const status = field === "PHONE" ? item.phoneStatus : item.emailStatus;
  const selectable = isSelectable(item, field);
  return (
    <div className="flex items-center gap-2">
      <input
        type="checkbox"
        disabled={!selectable}
        checked={selected}
        onChange={onToggle}
        className="h-3.5 w-3.5 disabled:opacity-30"
        aria-label={`Välj ${field === "PHONE" ? "telefon" : "e-post"} för ${item.scbName}`}
      />
      <div>
        <div className="text-sm text-slate-900">{original ?? "–"}</div>
        <span className={`inline-block rounded-full px-1.5 py-0.5 text-[10px] font-medium ${FIELD_STATUS_STYLES[status]}`}>
          {FIELD_STATUS_LABELS[status]}
        </span>
      </div>
    </div>
  );
}

export default function ScbContactPreviewPage() {
  const [municipalities, setMunicipalities] = useState<OfficialMunicipality[]>([]);
  const [municipalityCode, setMunicipalityCode] = useState("");

  const [run, setRun] = useState<ScbContactPreviewRun | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  const [items, setItems] = useState<ScbContactPreviewItem[]>([]);
  const [itemsLoading, setItemsLoading] = useState(false);

  const [statusFilter, setStatusFilter] = useState<ContactFilter>("ALLA");
  const [search, setSearch] = useState("");

  const [selected, setSelected] = useState<Set<SelectionKey>>(new Set());
  const [confirmingImport, setConfirmingImport] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<ScbContactImportResult | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  const [history, setHistory] = useState<ScbContactPreviewRun[]>([]);
  const [global, setGlobal] = useState<ScbContactGlobalSummary | null>(null);

  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    fetchOfficialMunicipalities()
      .then((res) => setMunicipalities([...res].sort((a, b) => a.name.localeCompare(b.name, "sv-SE"))))
      .catch(() => {
        // Kommunregistret är endast valfritt - en misslyckad hämtning blockerar inte sidan.
      });
    fetchScbContactGlobalSummary()
      .then(setGlobal)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function run() {
      if (!municipalityCode) {
        if (!cancelled) setHistory([]);
        return;
      }
      try {
        const res = await listScbContactPreviewRuns(municipalityCode);
        if (!cancelled) setHistory(res);
      } catch {
        // Historik är endast informativ - en misslyckad hämtning blockerar inte sidan.
      }
    }
    run();
    return () => {
      cancelled = true;
    };
  }, [municipalityCode]);

  // DEL 6/9: pollning - en helt NY GET per tick, oberoende av om admin
  // stannar kvar på sidan. Att lämna sidan (eller stänga fliken) stoppar
  // ALDRIG själva körningen - den fortsätter på servern (verifierat i
  // backend-testsviten). Denna effekt slutar bara lyssna, den avbryter inget.
  useEffect(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
    if (!run || run.status === "COMPLETED" || run.status === "FAILED" || run.status === "CANCELLED") {
      return;
    }
    pollRef.current = setInterval(async () => {
      try {
        const fresh = await fetchScbContactPreviewRun(run.id);
        setRun(fresh);
      } catch {
        // Tillfälligt nätverksfel vid pollning - försök igen nästa tick.
      }
    }, 700);
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [run]);

  // DEL 6: när körningen (från VILKEN källa som helst - initial start, en
  // pollning som når COMPLETED, eller att öppna en historisk rad) blir
  // COMPLETED: hämta posterna en gång. Separerad från pollnings-effekten
  // ovan för att undvika synkrona setState-anrop i dess kropp.
  useEffect(() => {
    const activeRun = run;
    let cancelled = false;
    async function loadCompletedItems() {
      if (!activeRun || activeRun.status !== "COMPLETED") return;
      setItemsLoading(true);
      try {
        const res = await fetchScbContactPreviewItems(activeRun.id);
        if (!cancelled) setItems(res);
      } finally {
        if (!cancelled) setItemsLoading(false);
      }
      try {
        const [historyRes, globalRes] = await Promise.all([
          listScbContactPreviewRuns(activeRun.municipalityCode),
          fetchScbContactGlobalSummary(),
        ]);
        if (!cancelled) {
          setHistory(historyRes);
          setGlobal(globalRes);
        }
      } catch {
        // Historik/global sammanfattning är endast informativa.
      }
    }
    loadCompletedItems();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run?.id, run?.status]);

  async function handleStart() {
    if (!municipalityCode) return;
    setStarting(true);
    setStartError(null);
    setItems([]);
    setSelected(new Set());
    setImportResult(null);
    setConfirmingImport(false);
    try {
      const started = await startScbContactPreview(municipalityCode);
      const fresh = await fetchScbContactPreviewRun(started.id);
      setRun(fresh);
    } catch (err) {
      setStartError(err instanceof ApiError ? err.message : "Kunde inte starta förhandsgranskningen.");
    } finally {
      setStarting(false);
    }
  }

  async function handleCancel() {
    if (!run) return;
    await cancelScbContactPreview(run.id).catch(() => undefined);
  }

  // Säker att anropa direkt från event handlers (inte en effekt-kropp) -
  // används för att uppdatera poster efter en genomförd import.
  async function loadItems(runId: string) {
    setItemsLoading(true);
    try {
      const res = await fetchScbContactPreviewItems(runId);
      setItems(res);
    } finally {
      setItemsLoading(false);
    }
  }

  // SCB-BRF-146 STEG 25: byte av kommun i väljaren rensar ALLTID den
  // tidigare kommunens synliga körning/rader/urval - annars kan en redan
  // öppen körning för EN kommun stå kvar helt oförändrad (rubrik och allt)
  // efter att en NY kommun valts i dropdownen, ända tills operatören
  // aktivt startar/öppnar något för den nya kommunen.
  function handleMunicipalityChange(code: string) {
    setMunicipalityCode(code);
    setRun(null);
    setItems([]);
    setSelected(new Set());
    setImportResult(null);
    setImportError(null);
    setConfirmingImport(false);
    setStartError(null);
  }

  function openRun(target: ScbContactPreviewRun) {
    setRun(target);
    setSelected(new Set());
    setImportResult(null);
    setConfirmingImport(false);
    // SCB-BRF-146 STEG 6/25: rensa ALLTID direkt, oavsett target.status -
    // annars kan en tidigare öppnad körnings (t.ex. en annan kommuns) rader
    // stå kvar synliga under den NYA körningens rubrik under den korta
    // stund innan DEL 6-effekten (keyad på run?.id/run?.status) hunnit
    // hämta och ersätta dem. Detta var en genuin, reproducerbar
    // stale-state-defekt (bekräftad i kodgranskning), inte bara en
    // teoretisk risk.
    setItems([]);
  }

  function toggle(item: ScbContactPreviewItem, field: ScbContactImportField) {
    if (!isSelectable(item, field)) return;
    const key = selectionKey(item.id, field);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    setConfirmingImport(false);
    setImportResult(null);
  }

  function selectAllFilteredImportable() {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const item of filteredItems) {
        if (isSelectable(item, "PHONE")) next.add(selectionKey(item.id, "PHONE"));
        if (isSelectable(item, "EMAIL")) next.add(selectionKey(item.id, "EMAIL"));
      }
      return next;
    });
  }

  async function handleImport() {
    if (!run) return;
    setImporting(true);
    setImportError(null);
    try {
      const payload = [...selected].map((key) => {
        const [itemId, field] = key.split(":") as [string, ScbContactImportField];
        return { itemId, field };
      });
      const res = await importScbContactsFromRun(run.id, payload);
      setImportResult(res);
      setSelected(new Set());
      setConfirmingImport(false);
      await loadItems(run.id);
      fetchScbContactGlobalSummary().then(setGlobal).catch(() => undefined);
    } catch (err) {
      setImportError(err instanceof ApiError ? err.message : "Importen misslyckades.");
    } finally {
      setImporting(false);
    }
  }

  // Ingen useMemo - SCB:s egen 2000-radersgräns (SCB_MAX_FETCH_ROWS) håller
  // detta billigt att filtrera om varje rendering, och undviker en
  // React Compiler-begränsning (kunde inte bevara manuell memoisering här).
  const term = search.trim().toLocaleLowerCase("sv-SE");
  const filteredItems = items.filter((item) => matchesContactFilter(item, statusFilter, term));

  const batchSummary = useMemo(() => {
    let phones = 0;
    let emails = 0;
    const brfIds = new Set<string>();
    for (const key of selected) {
      const [itemId, field] = key.split(":") as [string, ScbContactImportField];
      const item = items.find((i) => i.id === itemId);
      if (!item) continue;
      if (field === "PHONE") phones += 1;
      else emails += 1;
      if (item.brfId) brfIds.add(item.brfId);
    }
    return { phones, emails, brfCount: brfIds.size, total: phones + emails };
  }, [selected, items]);

  const isTerminal = run && ["COMPLETED", "FAILED", "CANCELLED"].includes(run.status);
  const isActive = run && (run.status === "PENDING" || run.status === "RUNNING");

  return (
    <div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8">
      <Link href="/brfs/population" className="mb-4 inline-block text-sm text-blue-600 hover:underline">
        ← Tillbaka till populationsöversikt
      </Link>
      <h1 className="mb-1 text-2xl font-semibold text-slate-900">SCB kontaktuppgifter</h1>
      <p className="mb-4 max-w-3xl text-sm text-slate-600">
        Telefon/e-post från SCB Företagsregister är en förenings-/företagskontakt - INTE en verifierad styrelseperson
        eller förvaltare. Importerade uppgifter blir alltid en Föreningskontakt (BRF_GENERAL), ej granskad, med
        tydlig SCB-källhänvisning.
      </p>

      {global && (
        <div className="mb-6 grid grid-cols-2 gap-x-6 gap-y-1 rounded-lg border border-slate-200 bg-white p-4 text-sm sm:grid-cols-4">
          <div className="col-span-full mb-1 text-xs font-semibold uppercase text-slate-400">
            Global sammanfattning (analyserade kommuner)
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Analyserade kommuner</span>
            <span className="font-medium text-slate-900">{global.analyzedMunicipalities}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">SCB-population</span>
            <span className="font-medium text-slate-900">{global.populationTotalSum}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Matchade BRF:er</span>
            <span className="font-medium text-slate-900">{global.matchedBrfSum}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Ingen BRF-matchning</span>
            <span className="font-medium text-slate-900">{global.noBrfSum}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Har SCB-telefon</span>
            <span className="font-medium text-slate-900">{global.withPhoneSum}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Har SCB-e-post</span>
            <span className="font-medium text-slate-900">{global.withEmailSum}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Importerbara värden</span>
            <span className="font-medium text-slate-900">{global.importableContactValues}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Importerade / väntar granskning</span>
            <span className="font-medium text-slate-900">
              {global.importedContactValues} / {global.pendingReviewContactValues}
            </span>
          </div>
        </div>
      )}

      <div className="mb-6 flex flex-wrap items-end gap-3 rounded-lg border border-slate-200 bg-white p-4">
        <div>
          <label htmlFor="municipality-select" className="mb-1 block text-xs font-medium text-slate-600">
            Kommun
          </label>
          <select
            id="municipality-select"
            value={municipalityCode}
            onChange={(e) => handleMunicipalityChange(e.target.value)}
            className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
          >
            <option value="">Välj kommun…</option>
            {municipalities.map((m) => (
              <option key={m.code} value={m.code}>
                {m.name} ({m.code})
              </option>
            ))}
          </select>
        </div>
        <button
          type="button"
          onClick={handleStart}
          disabled={!municipalityCode || starting || isActive === true}
          className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
        >
          {starting ? "Startar…" : "Starta förhandsgranskning"}
        </button>
        {startError && <span className="text-sm text-red-600">{startError}</span>}
      </div>

      {history.length > 0 && (
        <div className="mb-6 rounded-lg border border-slate-200 bg-white p-4">
          <h2 className="mb-2 text-sm font-semibold text-slate-900">Historik för vald kommun</h2>
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase text-slate-500">
              <tr>
                <th className="py-1 pr-3">Startad</th>
                <th className="py-1 pr-3">Status</th>
                <th className="py-1 pr-3">Population</th>
                <th className="py-1 pr-3">Matchade BRF</th>
                <th className="py-1 pr-3">Kontaktfynd</th>
                <th className="py-1"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {history.map((h) => (
                <tr key={h.id}>
                  <td className="py-1.5 pr-3 text-slate-700">
                    {new Date(h.startedAt).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" })}
                  </td>
                  <td className="py-1.5 pr-3">
                    {RUN_STATUS_LABELS[h.status]}
                    {h.stale && h.status === "COMPLETED" && (
                      <span className="ml-1 text-[10px] text-amber-600">(inaktuell)</span>
                    )}
                  </td>
                  <td className="py-1.5 pr-3 text-slate-700">{h.populationTotal}</td>
                  <td className="py-1.5 pr-3 text-slate-700">{h.matchedBrfCount}</td>
                  <td className="py-1.5 pr-3 text-slate-700">{h.withPhoneCount + h.withEmailCount}</td>
                  <td className="py-1.5">
                    <button type="button" onClick={() => openRun(h)} className="text-xs text-blue-600 hover:underline">
                      Öppna
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {run && (
        <div className="mb-6 rounded-lg border border-slate-200 bg-white p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="text-sm font-semibold text-slate-900">{run.municipalityName}</span>
              <span className="ml-2 text-sm text-slate-500">{progressStage(run)}</span>
              {run.stale && run.status === "COMPLETED" && (
                <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-700">
                  Inaktuell - kör en ny förhandsgranskning innan import
                </span>
              )}
            </div>
            {isActive && (
              <button
                type="button"
                onClick={handleCancel}
                className="rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50"
              >
                Avbryt
              </button>
            )}
          </div>
          {run.populationTotal > 0 && (
            <div className="mt-2 flex items-center gap-2">
              <div className="h-2 w-40 overflow-hidden rounded-full bg-slate-200">
                <div
                  className="h-full rounded-full bg-blue-600 transition-all duration-300"
                  style={{ width: `${Math.min(100, Math.round((run.processed / run.populationTotal) * 100))}%` }}
                />
              </div>
              <span className="text-xs text-slate-500">
                {run.processed} / {run.populationTotal} (
                {Math.round((run.processed / run.populationTotal) * 100)} %)
              </span>
            </div>
          )}
          {run.status === "FAILED" && run.errorMessage && (
            <p className="mt-2 text-sm text-red-600">{run.errorMessage}</p>
          )}
          {run.status === "COMPLETED" && run.foreignMunicipalityCount > 0 && (
            <p className="mt-2 text-sm text-amber-600">
              {run.foreignMunicipalityCount}{" "}
              {run.foreignMunicipalityCount === 1 ? "SCB-post hade" : "SCB-poster hade"} en avvikande egen kommunkod och
              exkluderades från resultatet nedan.
            </p>
          )}
        </div>
      )}

      {run && isTerminal && run.status === "COMPLETED" && (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as ContactFilter)}
              className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
            >
              <option value="ALLA">Alla</option>
              <option value="IMPORTERBAR">Importerbar</option>
              <option value="NO_BRF">Ingen BRF</option>
              <option value="MUNICIPALITY_CONFLICT">BRF hittad – annan kommun</option>
              <option value="DUPLICATE_ORG_NUMBER">Flera BRF matchar org.nr</option>
              <option value="NEW">Ny uppgift</option>
              <option value="EXISTING">Redan känd</option>
              <option value="DIFFERENT_EXISTING_VALUE">Avviker från befintlig</option>
              <option value="INVALID">Ogiltig</option>
              <option value="HAR_TELEFON">Har telefon</option>
              <option value="HAR_EPOST">Har e-post</option>
              <option value="HAR_BADA">Har båda</option>
              <option value="SAKNAR_BADA">Saknar båda</option>
            </select>
            <input
              type="text"
              placeholder="Sök namn eller org.nr…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
            />
            <button
              type="button"
              onClick={selectAllFilteredImportable}
              className="rounded-md border border-slate-300 px-2 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
            >
              Välj alla importerbara i filtrerad vy
            </button>
            <span className="text-xs text-slate-400">
              {filteredItems.length} av {items.length} rader
              {itemsLoading ? " (laddar…)" : ""}
            </span>
          </div>

          <div className="mb-4 flex items-center justify-between gap-3">
            {/* SCB-BRF-146 STEG 26: korrekt svensk singular/plural - "1 kontaktuppgift markerad för 1 BRF (0 telefonnummer, 1 e-postadress)." resp. "7 kontaktuppgifter markerade för 5 BRF:er (3 telefonnummer, 4 e-postadresser)." */}
            <p className="text-sm text-slate-600">
              {batchSummary.total} {batchSummary.total === 1 ? "kontaktuppgift markerad" : "kontaktuppgifter markerade"} för{" "}
              {batchSummary.brfCount} {batchSummary.brfCount === 1 ? "BRF" : "BRF:er"} ({batchSummary.phones} telefonnummer,{" "}
              {batchSummary.emails} {batchSummary.emails === 1 ? "e-postadress" : "e-postadresser"}).
            </p>
            {!confirmingImport ? (
              <button
                type="button"
                onClick={() => setConfirmingImport(true)}
                disabled={batchSummary.total === 0 || run.stale}
                className="rounded-md bg-green-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50"
              >
                Importera valda SCB-kontakter
              </button>
            ) : (
              <div className="flex items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-1.5">
                <span className="text-sm text-amber-800">
                  Du är på väg att importera {batchSummary.phones} telefonnummer och {batchSummary.emails}{" "}
                  e-postadresser för {batchSummary.brfCount} BRF:er. Alla importeras som Föreningskontakt och status
                  Ej granskad. Bekräfta?
                </span>
                <button
                  type="button"
                  onClick={handleImport}
                  disabled={importing}
                  className="shrink-0 rounded-md bg-amber-600 px-2 py-1 text-xs font-medium text-white hover:bg-amber-700 disabled:opacity-50"
                >
                  {importing ? "Importerar…" : "Ja, importera"}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmingImport(false)}
                  className="shrink-0 rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50"
                >
                  Avbryt
                </button>
              </div>
            )}
          </div>
          {importError && <p className="mb-4 text-sm text-red-600">{importError}</p>}

          {importResult && (
            <div className="mb-6 rounded-lg border border-slate-200 bg-white p-4">
              <h2 className="mb-2 text-sm font-semibold text-slate-900">Importresultat</h2>
              <ul className="space-y-1 text-sm">
                {importResult.items.map((item, i) => (
                  <li key={`${item.itemId}-${item.field}-${i}`} className="flex justify-between gap-2">
                    <span className="text-slate-600">
                      {item.organisationNumber ?? "–"} · {item.field === "PHONE" ? "Telefon" : "E-post"}
                      {item.value ? ` (${item.value})` : ""}
                    </span>
                    <span className="font-medium text-slate-900">
                      {IMPORT_OUTCOME_LABELS[item.outcome]}
                      {item.message ? ` – ${item.message}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-3 py-2">SCB-namn / org.nr</th>
                  <th className="px-3 py-2">BRF-matchning</th>
                  <th className="px-3 py-2">Telefon</th>
                  <th className="px-3 py-2">E-post</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredItems.map((item) => (
                  <tr key={item.id}>
                    <td className="px-3 py-2">
                      <div className="text-slate-900">{item.scbName}</div>
                      <div className="text-xs text-slate-400">{item.organisationNumber}</div>
                    </td>
                    <td className="px-3 py-2">
                      {item.brfId ? (
                        <div>
                          <Link href={`/brf/${item.brfId}`} className="text-blue-600 hover:underline">
                            {item.brfName}
                          </Link>
                          {/* SCB-BRF-146 STEG 17/24: en MUNICIPALITY_CONFLICT-post visar VILKEN Brf org.nr:et pekar på (för mänsklig inspektion) men blockeras alltid från import (se isSelectable()). */}
                          {item.matchStatus === "MUNICIPALITY_CONFLICT" && (
                            <div className="text-xs text-amber-600">{MATCH_STATUS_LABELS.MUNICIPALITY_CONFLICT}</div>
                          )}
                        </div>
                      ) : (
                        <span className="text-slate-400">
                          {item.matchStatus === "DUPLICATE_ORG_NUMBER"
                            ? MATCH_STATUS_LABELS.DUPLICATE_ORG_NUMBER
                            : MATCH_STATUS_LABELS.NO_BRF}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <FieldCell
                        item={item}
                        field="PHONE"
                        selected={selected.has(selectionKey(item.id, "PHONE"))}
                        onToggle={() => toggle(item, "PHONE")}
                      />
                    </td>
                    <td className="px-3 py-2">
                      <FieldCell
                        item={item}
                        field="EMAIL"
                        selected={selected.has(selectionKey(item.id, "EMAIL"))}
                        onToggle={() => toggle(item, "EMAIL")}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
