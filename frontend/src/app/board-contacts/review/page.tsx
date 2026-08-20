"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import {
  ApiError,
  BOARD_CONTACT_REVIEW_TYPE_LABELS,
  BOARD_ROLE_LABELS,
  BOARD_ROLE_OPTIONS,
  BoardContactReviewItem,
  BoardContactReviewType,
  BoardRole,
  CONTACT_RECORD_STATUS_LABELS,
  ContactRecordVerificationStatus,
  fetchBoardContactReview,
  markBoardMemberOutdated,
  markBrfContactOutdated,
  rejectBoardMember,
  rejectBrfContact,
  verifyBoardMember,
  verifyBrfContact,
} from "@/lib/api";

const STATUS_OPTIONS: ContactRecordVerificationStatus[] = ["UNVERIFIED", "VERIFIED", "REJECTED", "OUTDATED"];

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

function BoardContactReviewPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const status = (searchParams.get("status") as ContactRecordVerificationStatus | null) ?? undefined;
  const type = (searchParams.get("type") as BoardContactReviewType | null) ?? undefined;
  const role = (searchParams.get("role") as BoardRole | null) ?? undefined;
  const conflictOnly = searchParams.get("conflict") === "true";
  const brfId = searchParams.get("brfId") ?? undefined;
  const brfSearchParam = searchParams.get("brf") ?? "";
  const sourceDomain = searchParams.get("source") ?? undefined;
  const sortBy = (searchParams.get("sortBy") as "lastObservedAt" | "firstObservedAt" | "brfName" | "status" | null) ?? "lastObservedAt";
  const sortOrder = (searchParams.get("sortOrder") as "asc" | "desc" | null) ?? "desc";

  const [items, setItems] = useState<BoardContactReviewItem[]>([]);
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

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const data = await fetchBoardContactReview({
          status,
          type,
          role,
          brfId,
          conflictOnly: conflictOnly || undefined,
          sourceDomain,
          sortBy,
          sortOrder,
        });
        if (!cancelled) setItems(data);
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
  }, [status, type, role, brfId, conflictOnly, sourceDomain, sortBy, sortOrder, refreshToken]);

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

  return (
    <div className="mx-auto max-w-7xl px-8 py-8">
      <Link href="/" className="mb-4 inline-block text-sm text-blue-600 hover:underline">
        ← Tillbaka till översikt
      </Link>

      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Styrelse &amp; kontakt — Granskning</h1>
        <p className="mt-1 text-sm text-slate-500">
          Fynd från samtliga BRF:ers styrelse-/kontaktobservationer. Verifiering bekräftar bara att en observation
          stämmer enligt källan - det skriver aldrig automatiskt till BRF:ens uppgifter.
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

      <div className="mb-4 flex flex-wrap items-center gap-2">
        {STATUS_OPTIONS.map((s) => (
          <button
            key={s}
            onClick={() => setParam("status", status === s ? null : s)}
            className={`rounded-lg px-3 py-1.5 text-sm font-medium ${
              status === s ? "bg-blue-600 text-white" : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            {CONTACT_RECORD_STATUS_LABELS[s]} ({counts[s] ?? 0})
          </button>
        ))}
        <button
          onClick={() => setParam("conflict", conflictOnly ? null : "true")}
          className={`rounded-lg px-3 py-1.5 text-sm font-medium ${
            conflictOnly ? "bg-amber-500 text-white" : "border border-amber-300 bg-white text-amber-700 hover:bg-amber-50"
          }`}
        >
          Konflikt ({conflictCount})
        </button>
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
        <input
          value={brfSearch}
          onChange={(e) => setBrfSearch(e.target.value)}
          placeholder="Sök BRF…"
          className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
        />
      </div>

      {loading && <p className="text-sm text-slate-500">Laddar…</p>}
      {error && <p className="text-sm text-red-600">{error}</p>}

      {!loading && !error && (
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
                    {item.isManual ? "Manuellt registrerad" : (item.sourceDomain ?? "–")}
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
                  <td colSpan={10} className="px-3 py-6 text-center text-sm text-slate-400">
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
    <Suspense fallback={<div className="mx-auto max-w-7xl px-8 py-8 text-sm text-slate-500">Laddar…</div>}>
      <BoardContactReviewPageInner />
    </Suspense>
  );
}
