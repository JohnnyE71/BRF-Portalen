"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import {
  ApiError,
  BOARD_CONTACT_REVIEW_TYPE_LABELS,
  BOARD_ROLE_LABELS,
  BOARD_ROLE_OPTIONS,
  BoardContactReviewFunnel,
  BoardContactReviewGroup,
  BoardContactReviewItem,
  BoardContactReviewType,
  BoardRole,
  CONTACT_RECORD_STATUS_LABELS,
  ContactClassFilter,
  ContactRecordVerificationStatus,
  fetchBoardContactReview,
  fetchBoardContactReviewFunnel,
  fetchBoardContactReviewGrouped,
  markBoardMemberOutdated,
  markBrfContactOutdated,
  RECENCY_LEVEL_LABELS,
  RecencyLevel,
  rejectBoardMember,
  rejectBrfContact,
  verifyBoardMember,
  verifyBrfContact,
} from "@/lib/api";
import { BoardContactReviewGroupCard } from "@/components/BoardContactReviewGroupCard";

const STATUS_OPTIONS: ContactRecordVerificationStatus[] = ["UNVERIFIED", "VERIFIED", "REJECTED", "OUTDATED"];
const RECENCY_OPTIONS: RecencyLevel[] = ["CURRENT_STRONG", "CURRENT_PLAUSIBLE", "UNKNOWN", "OUTDATED"];
const CONTACT_CLASS_OPTIONS: { value: ContactClassFilter; label: string }[] = [
  { value: "PERSON", label: "Person" },
  { value: "BOARD_ROLE", label: "Styrelseroll" },
  { value: "BRF_GENERAL", label: "Allmän BRF-kontakt" },
];
// BRF-051 DEL 10: standardläget prioriterar ogranskade, aktuella observationer.
const DEFAULT_RECENCY: RecencyLevel[] = ["CURRENT_STRONG", "CURRENT_PLAUSIBLE"];

const STATUS_STYLES: Record<ContactRecordVerificationStatus, string> = {
  UNVERIFIED: "bg-slate-100 text-slate-600",
  VERIFIED: "bg-emerald-100 text-emerald-700",
  REJECTED: "bg-red-100 text-red-700",
  OUTDATED: "bg-amber-100 text-amber-700",
};

const REJECT_REASON_SUGGESTIONS = [
  "Fel person",
  "Fel BRF",
  "Gammal uppgift",
  "Parserfel",
  "Kontakt tillhör förvaltaren",
  "Annan anledning",
];

function StatusBadge({ status }: { status: ContactRecordVerificationStatus }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded-full px-1.5 py-0.5 text-[11px] font-medium ${STATUS_STYLES[status]}`}>
      {CONTACT_RECORD_STATUS_LABELS[status]}
    </span>
  );
}

function formatDate(value: string | null): string {
  if (!value) return "–";
  return new Date(value).toLocaleDateString("sv-SE");
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function RejectDialog({
  item,
  onClose,
  onRejected,
}: {
  item: BoardContactReviewItem;
  onClose: () => void;
  onRejected: () => void;
}) {
  const [reason, setReason] = useState<string>(REJECT_REASON_SUGGESTIONS[0]);
  const [customReason, setCustomReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleConfirm() {
    setBusy(true);
    setError(null);
    const finalReason = reason === "Annan anledning" ? customReason.trim() : reason;
    try {
      if (item.type === "BOARD_MEMBER") {
        await rejectBoardMember(item.id, finalReason || undefined);
      } else {
        await rejectBrfContact(item.id, finalReason || undefined);
      }
      onRejected();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Avvisning misslyckades.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4">
      <div className="w-full max-w-md rounded-xl bg-white p-5 shadow-lg">
        <h2 className="mb-1 text-sm font-semibold text-slate-900">
          Avvisa {item.type === "BOARD_MEMBER" ? "styrelseperson" : "kontaktuppgift"}
        </h2>
        <p className="mb-3 text-xs text-slate-500">
          {item.brfName} · {item.name ?? item.email ?? "–"}
        </p>
        <label className="mb-1 block text-xs font-medium text-slate-600">Anledning</label>
        <select
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          className="mb-2 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
        >
          {REJECT_REASON_SUGGESTIONS.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>
        {reason === "Annan anledning" && (
          <input
            value={customReason}
            onChange={(e) => setCustomReason(e.target.value)}
            placeholder="Beskriv kort..."
            className="mb-2 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
          />
        )}
        {error && <p className="mb-2 text-xs text-red-600">{error}</p>}
        <div className="mt-3 flex justify-end gap-2">
          <button
            onClick={onClose}
            className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-50"
          >
            Avbryt
          </button>
          <button
            onClick={handleConfirm}
            disabled={busy}
            className="rounded-md bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
          >
            {busy ? "Avvisar…" : "Avvisa"}
          </button>
        </div>
      </div>
    </div>
  );
}

function FunnelSummary({ funnel }: { funnel: BoardContactReviewFunnel | null }) {
  if (!funnel) return null;
  const sections: { title: string; s: BoardContactReviewFunnel["boardMembers"] }[] = [
    { title: "Styrelsemedlemmar", s: funnel.boardMembers },
    { title: "Kontaktuppgifter", s: funnel.contacts },
  ];
  return (
    <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
      {sections.map(({ title, s }) => (
        <div key={title} className="rounded-lg border border-slate-200 bg-white px-4 py-3">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</p>
          <dl className="grid grid-cols-5 gap-2 text-center">
            <div>
              <dt className="text-[10px] text-slate-400">Aktuella</dt>
              <dd className="text-sm font-semibold text-slate-900">{s.current}</dd>
            </div>
            <div>
              <dt className="text-[10px] text-slate-400">Godkända</dt>
              <dd className="text-sm font-semibold text-emerald-700">{s.approved}</dd>
            </div>
            <div>
              <dt className="text-[10px] text-slate-400">Kvar</dt>
              <dd className="text-sm font-semibold text-slate-900">{s.remaining}</dd>
            </div>
            <div>
              <dt className="text-[10px] text-slate-400">Eligible</dt>
              <dd className="text-sm font-semibold text-blue-700">{s.applyEligible}</dd>
            </div>
            <div>
              <dt className="text-[10px] text-slate-400">Applicerade</dt>
              <dd className="text-sm font-semibold text-slate-900">{s.applied}</dd>
            </div>
          </dl>
        </div>
      ))}
    </div>
  );
}

function BoardContactReviewPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const view = (searchParams.get("view") as "grouped" | "list" | null) ?? "grouped";
  const status = (searchParams.get("status") as ContactRecordVerificationStatus | null) ?? (view === "grouped" ? "UNVERIFIED" : undefined) ?? undefined;
  const type = (searchParams.get("type") as BoardContactReviewType | null) ?? undefined;
  const role = (searchParams.get("role") as BoardRole | null) ?? undefined;
  const conflictOnly = searchParams.get("conflict") === "true";
  const brfId = searchParams.get("brfId") ?? undefined;
  const brfSearchParam = searchParams.get("brf") ?? "";
  const sourceDomain = searchParams.get("source") ?? undefined;
  const sortBy = (searchParams.get("sortBy") as "lastObservedAt" | "firstObservedAt" | "brfName" | "status" | null) ?? "lastObservedAt";
  const sortOrder = (searchParams.get("sortOrder") as "asc" | "desc" | null) ?? "desc";
  const recencyParam = searchParams.get("recency");
  const recencyLevel = view === "grouped" && recencyParam === null ? DEFAULT_RECENCY : recencyParam ? (recencyParam.split(",") as RecencyLevel[]) : undefined;
  const contactClass = (searchParams.get("contactClass") as ContactClassFilter | null) ?? undefined;
  const municipality = searchParams.get("municipality") ?? undefined;
  const includeHistorical = searchParams.get("includeHistorical") === "true";

  const [items, setItems] = useState<BoardContactReviewItem[]>([]);
  const [groups, setGroups] = useState<BoardContactReviewGroup[]>([]);
  const [funnel, setFunnel] = useState<BoardContactReviewFunnel | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rejectTarget, setRejectTarget] = useState<BoardContactReviewItem | null>(null);
  // Lokalt bufferstate för fritextsökningen - `brfSearchParam` (URL:en) är
  // fortfarande sanningskällan för deep-linking, men styr INTE inputfältet
  // direkt: ett fält vars `value` läses rakt av URL:en och skriver tillbaka
  // via router.push() per tangenttryckning kan tappa tecken vid snabb
  // inmatning (varje push är async, och en controlled input återställs till
  // den senast committade prop:en innan navigationen hunnit slå igenom).
  const [brfSearch, setBrfSearch] = useState(brfSearchParam);

  useEffect(() => {
    const timeout = setTimeout(() => {
      if (brfSearch !== brfSearchParam) {
        const params = new URLSearchParams(searchParams.toString());
        if (brfSearch) params.set("brf", brfSearch);
        else params.delete("brf");
        router.replace(`/board-contacts/review?${params.toString()}`);
      }
    }, 300);
    return () => clearTimeout(timeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brfSearch]);

  const setParam = useCallback(
    (key: string, value: string | null) => {
      const params = new URLSearchParams(searchParams.toString());
      if (value) params.set(key, value);
      else params.delete(key);
      router.push(`/board-contacts/review?${params.toString()}`);
    },
    [router, searchParams],
  );

  const baseFilters = useMemo(
    () => ({
      status,
      type,
      role,
      brfId,
      conflictOnly: conflictOnly || undefined,
      sourceDomain,
      sortBy,
      sortOrder,
      recencyLevel,
      contactClass,
      municipality,
      includeHistorical: includeHistorical || undefined,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      status,
      type,
      role,
      brfId,
      conflictOnly,
      sourceDomain,
      sortBy,
      sortOrder,
      recencyParam,
      contactClass,
      municipality,
      includeHistorical,
      view,
    ],
  );

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        if (view === "grouped") {
          const [groupData, funnelData] = await Promise.all([
            fetchBoardContactReviewGrouped(baseFilters),
            fetchBoardContactReviewFunnel({ brfId, municipality }),
          ]);
          if (!cancelled) {
            setGroups(groupData);
            setFunnel(funnelData);
          }
        } else {
          const data = await fetchBoardContactReview(baseFilters);
          if (!cancelled) setItems(data);
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof ApiError ? err.message : "Kunde inte hämta granskningskön.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [view, baseFilters, brfId, municipality, refreshToken]);

  const visibleGroups = useMemo(() => {
    if (!brfSearch.trim()) return groups;
    const needle = brfSearch.trim().toLowerCase();
    return groups.filter((g) => g.brfName.toLowerCase().includes(needle));
  }, [groups, brfSearch]);

  const visible = useMemo(() => {
    if (!brfSearch.trim()) return items;
    const needle = brfSearch.trim().toLowerCase();
    return items.filter((i) => i.brfName.toLowerCase().includes(needle));
  }, [items, brfSearch]);

  const availableDomains = useMemo(() => {
    const domains = new Set<string>();
    for (const item of items) if (item.sourceDomain) domains.add(item.sourceDomain);
    return Array.from(domains).sort();
  }, [items]);

  const availableMunicipalities = useMemo(() => {
    const m = new Set<string>();
    for (const g of groups) if (g.brfMunicipality) m.add(g.brfMunicipality);
    return Array.from(m).sort();
  }, [groups]);

  function toggleSort(field: typeof sortBy) {
    if (sortBy === field) {
      setParam("sortOrder", sortOrder === "asc" ? "desc" : "asc");
    } else {
      const params = new URLSearchParams(searchParams.toString());
      params.set("sortBy", field);
      params.set("sortOrder", "desc");
      router.push(`/board-contacts/review?${params.toString()}`);
    }
  }

  async function handleVerify(item: BoardContactReviewItem) {
    setBusyId(item.id);
    try {
      if (item.type === "BOARD_MEMBER") await verifyBoardMember(item.id);
      else await verifyBrfContact(item.id);
      setRefreshToken((t) => t + 1);
    } finally {
      setBusyId(null);
    }
  }

  async function handleOutdated(item: BoardContactReviewItem) {
    setBusyId(item.id);
    try {
      if (item.type === "BOARD_MEMBER") await markBoardMemberOutdated(item.id);
      else await markBrfContactOutdated(item.id);
      setRefreshToken((t) => t + 1);
    } finally {
      setBusyId(null);
    }
  }

  const counts = useMemo(() => {
    const byStatus: Record<string, number> = {};
    for (const s of STATUS_OPTIONS) byStatus[s] = items.filter((i) => i.verificationStatus === s).length;
    return byStatus;
  }, [items]);
  const conflictCount = useMemo(() => items.filter((i) => i.hasConflict).length, [items]);

  function toggleRecency(level: RecencyLevel) {
    const current = recencyLevel ?? [];
    const next = current.includes(level) ? current.filter((l) => l !== level) : [...current, level];
    setParam("recency", next.length ? next.join(",") : "");
  }

  return (
    <div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8">
      <Link href="/" className="mb-4 inline-block text-sm text-blue-600 hover:underline">
        ← Tillbaka till översikt
      </Link>

      <header className="mb-6">
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Styrelse &amp; kontakt — Granskning</h1>
          <div className="flex rounded-lg border border-slate-300 bg-white p-0.5 text-sm">
            <button
              onClick={() => setParam("view", null)}
              className={`rounded-md px-3 py-1 font-medium ${view === "grouped" ? "bg-blue-600 text-white" : "text-slate-600 hover:bg-slate-50"}`}
            >
              Per BRF
            </button>
            <button
              onClick={() => setParam("view", "list")}
              className={`rounded-md px-3 py-1 font-medium ${view === "list" ? "bg-blue-600 text-white" : "text-slate-600 hover:bg-slate-50"}`}
            >
              Lista
            </button>
          </div>
        </div>
        <p className="mt-1 text-sm text-slate-500">
          Fynd från samtliga BRF:ers styrelse-/kontaktobservationer. Verifiering bekräftar bara att en observation
          stämmer enligt källan - det skriver aldrig automatiskt till BRF:ens uppgifter. Historiska
          årsredovisningsobservationer visas aldrig i standardläget.
        </p>
        {brfId && (
          <button
            onClick={() => setParam("brfId", null)}
            className="mt-2 inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100"
          >
            Filtrerat till en BRF ✕
          </button>
        )}
      </header>

      {view === "grouped" && <FunnelSummary funnel={funnel} />}

      <div className="mb-4 flex flex-wrap items-center gap-2">
        {STATUS_OPTIONS.map((s) => (
          <button
            key={s}
            onClick={() => setParam("status", status === s ? null : s)}
            className={`rounded-lg px-3 py-1.5 text-sm font-medium ${
              status === s ? "bg-blue-600 text-white" : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            {CONTACT_RECORD_STATUS_LABELS[s]}
            {view === "list" ? ` (${counts[s] ?? 0})` : ""}
          </button>
        ))}
        {view === "list" && (
          <button
            onClick={() => setParam("conflict", conflictOnly ? null : "true")}
            className={`rounded-lg px-3 py-1.5 text-sm font-medium ${
              conflictOnly ? "bg-amber-500 text-white" : "border border-amber-300 bg-white text-amber-700 hover:bg-amber-50"
            }`}
          >
            Konflikt ({conflictCount})
          </button>
        )}
      </div>

      <div className="mb-2 flex flex-wrap items-center gap-1.5">
        <span className="text-xs text-slate-400">Aktualitet:</span>
        {RECENCY_OPTIONS.map((level) => (
          <button
            key={level}
            onClick={() => toggleRecency(level)}
            className={`rounded-full px-2.5 py-1 text-xs font-medium ${
              (recencyLevel ?? []).includes(level)
                ? "bg-blue-600 text-white"
                : "border border-slate-300 bg-white text-slate-600 hover:bg-slate-50"
            }`}
          >
            {RECENCY_LEVEL_LABELS[level]}
          </button>
        ))}
        {(recencyLevel ?? []).length > 0 && (
          <button onClick={() => setParam("recency", "")} className="text-xs text-slate-400 hover:underline">
            Rensa
          </button>
        )}
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <select
          value={type ?? ""}
          onChange={(e) => setParam("type", e.target.value || null)}
          className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
        >
          <option value="">Alla typer</option>
          <option value="BOARD_MEMBER">{BOARD_CONTACT_REVIEW_TYPE_LABELS.BOARD_MEMBER}</option>
          <option value="BRF_CONTACT">{BOARD_CONTACT_REVIEW_TYPE_LABELS.BRF_CONTACT}</option>
        </select>
        <select
          value={role ?? ""}
          onChange={(e) => setParam("role", e.target.value || null)}
          className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
        >
          <option value="">Alla roller</option>
          {BOARD_ROLE_OPTIONS.map((r) => (
            <option key={r} value={r}>
              {BOARD_ROLE_LABELS[r]}
            </option>
          ))}
        </select>
        <select
          value={contactClass ?? ""}
          onChange={(e) => setParam("contactClass", e.target.value || null)}
          className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
        >
          <option value="">Alla kontaktklasser</option>
          {CONTACT_CLASS_OPTIONS.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
        {view === "grouped" ? (
          <select
            value={municipality ?? ""}
            onChange={(e) => setParam("municipality", e.target.value || null)}
            className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
          >
            <option value="">Alla kommuner</option>
            {availableMunicipalities.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        ) : (
          <select
            value={sourceDomain ?? ""}
            onChange={(e) => setParam("source", e.target.value || null)}
            className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
          >
            <option value="">Alla källor</option>
            {availableDomains.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        )}
        <input
          value={brfSearch}
          onChange={(e) => setBrfSearch(e.target.value)}
          placeholder="Sök BRF…"
          className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
        />
        <label className="flex items-center gap-1.5 text-xs text-slate-500">
          <input
            type="checkbox"
            checked={includeHistorical}
            onChange={(e) => setParam("includeHistorical", e.target.checked ? "true" : null)}
          />
          Visa historik (årsredovisningsfynd)
        </label>
      </div>

      {loading && <p className="text-sm text-slate-500">Laddar…</p>}
      {error && <p className="text-sm text-red-600">{error}</p>}

      {!loading && !error && view === "grouped" && (
        <div className="space-y-3">
          {visibleGroups.map((g) => (
            <BoardContactReviewGroupCard key={g.brfId} group={g} onChanged={() => setRefreshToken((t) => t + 1)} />
          ))}
          {visibleGroups.length === 0 && (
            <p className="rounded-lg border border-slate-200 bg-white px-4 py-8 text-center text-sm text-slate-400">
              Inga fynd matchar de valda filtren.
            </p>
          )}
        </div>
      )}

      {!loading && !error && view === "list" && (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full min-w-[1100px] text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="cursor-pointer px-3 py-2 font-medium" onClick={() => toggleSort("brfName")}>
                  BRF
                </th>
                <th className="px-3 py-2 font-medium">Typ</th>
                <th className="px-3 py-2 font-medium">Namn/kontakt</th>
                <th className="px-3 py-2 font-medium">Roll</th>
                <th className="px-3 py-2 font-medium">Källa</th>
                <th className="px-3 py-2 font-medium">Aktualitet</th>
                <th className="cursor-pointer px-3 py-2 font-medium" onClick={() => toggleSort("firstObservedAt")}>
                  Första obs.
                </th>
                <th className="cursor-pointer px-3 py-2 font-medium" onClick={() => toggleSort("lastObservedAt")}>
                  Senaste obs.
                </th>
                <th className="cursor-pointer px-3 py-2 font-medium" onClick={() => toggleSort("status")}>
                  Status
                </th>
                <th className="px-3 py-2 font-medium">Konflikt</th>
                <th className="px-3 py-2 font-medium">Åtgärd</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visible.map((item) => (
                <tr key={`${item.type}-${item.id}`} className="hover:bg-slate-50">
                  <td className="max-w-[160px] truncate px-3 py-2 font-medium text-slate-900" title={item.brfName}>
                    <Link href={`/brf/${item.brfId}`} className="text-blue-700 hover:underline">
                      {item.brfName}
                    </Link>
                  </td>
                  <td className="px-3 py-2 text-slate-600">{BOARD_CONTACT_REVIEW_TYPE_LABELS[item.type]}</td>
                  <td className="max-w-[200px] truncate px-3 py-2 text-slate-900" title={item.name ?? item.email ?? undefined}>
                    {item.type === "BOARD_MEMBER" ? item.name : (item.email ?? item.phone ?? item.contactUrl ?? "–")}
                    {item.isManual && <span className="ml-1.5 text-[11px] text-slate-400">(manuell)</span>}
                    {item.documentId && <span className="ml-1.5 text-[11px] text-indigo-500">(historik)</span>}
                  </td>
                  <td className="px-3 py-2 text-slate-600">
                    {item.role ? BOARD_ROLE_LABELS[item.role] : "–"}
                    {item.roleSourceText && item.roleSourceText !== (item.role ? BOARD_ROLE_LABELS[item.role] : "") && (
                      <span className="ml-1 text-[11px] text-slate-400" title={`Källtext: ${item.roleSourceText}`}>
                        ({truncate(item.roleSourceText, 16)})
                      </span>
                    )}
                  </td>
                  <td className="max-w-[140px] truncate px-3 py-2 text-slate-500" title={item.sourceUrl ?? undefined}>
                    {item.isManual ? (
                      "Manuellt registrerad"
                    ) : item.sourceUrl ? (
                      <a href={item.sourceUrl} target="_blank" rel="noreferrer" className="text-blue-600 hover:underline">
                        {item.sourceDomain ?? item.sourceUrl}
                      </a>
                    ) : (
                      "–"
                    )}
                  </td>
                  <td className="px-3 py-2 text-slate-600">
                    {item.recencyLevel ? RECENCY_LEVEL_LABELS[item.recencyLevel] : "–"}
                  </td>
                  <td className="px-3 py-2 text-slate-600">{formatDate(item.firstObservedAt)}</td>
                  <td className="px-3 py-2 text-slate-600">{formatDate(item.lastObservedAt)}</td>
                  <td className="px-3 py-2">
                    <StatusBadge status={item.verificationStatus} />
                    {item.verificationStatus === "REJECTED" && item.rejectionReason && (
                      <p className="mt-0.5 max-w-[140px] truncate text-[11px] text-red-500" title={item.rejectionReason}>
                        {item.rejectionReason}
                      </p>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    {item.hasConflict && (
                      <span className="inline-block rounded-full bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-700">
                        ⚠ Konflikt
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex gap-1.5">
                      {item.verificationStatus !== "VERIFIED" && (
                        <button
                          onClick={() => handleVerify(item)}
                          disabled={busyId === item.id}
                          className="rounded-md border border-emerald-300 px-2 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-50 disabled:opacity-50"
                        >
                          Verifiera
                        </button>
                      )}
                      {item.verificationStatus === "UNVERIFIED" && (
                        <button
                          onClick={() => setRejectTarget(item)}
                          className="rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50"
                        >
                          Avvisa
                        </button>
                      )}
                      {item.verificationStatus !== "OUTDATED" && (
                        <button
                          onClick={() => handleOutdated(item)}
                          disabled={busyId === item.id}
                          className="rounded-md border border-amber-300 px-2 py-1 text-xs font-medium text-amber-700 hover:bg-amber-50 disabled:opacity-50"
                        >
                          Inaktuell
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {visible.length === 0 && (
                <tr>
                  <td colSpan={11} className="px-3 py-6 text-center text-sm text-slate-400">
                    Inga fynd matchar de valda filtren.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {rejectTarget && (
        <RejectDialog
          item={rejectTarget}
          onClose={() => setRejectTarget(null)}
          onRejected={() => {
            setRejectTarget(null);
            setRefreshToken((t) => t + 1);
          }}
        />
      )}
    </div>
  );
}

export default function BoardContactReviewPage() {
  return (
    <Suspense fallback={<div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8 text-sm text-slate-500">Laddar…</div>}>
      <BoardContactReviewPageInner />
    </Suspense>
  );
}
