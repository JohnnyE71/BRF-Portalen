"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import {
  ApiError,
  applyBoardMember,
  applyBrfContact,
  BOARD_APPLY_BLOCK_REASON_LABELS,
  BOARD_ROLE_LABELS,
  BoardApplyState,
  BoardCompositionComparison,
  BoardContactReviewGroup,
  BoardContactReviewItem,
  BoardContactReviewType,
  bulkRejectReviewItems,
  bulkVerifyReviewItems,
  CONTACT_APPLY_BLOCK_REASON_LABELS,
  ContactApplyState,
  fetchBoardCompositionComparison,
  markBoardMemberOutdated,
  markBrfContactOutdated,
  RECENCY_LEVEL_LABELS,
  RecencyLevel,
  rejectBoardMember,
  rejectBrfContact,
  verifyBoardMember,
  verifyBrfContact,
} from "@/lib/api";

const RECENCY_STYLES: Record<RecencyLevel, string> = {
  CURRENT_STRONG: "bg-emerald-50 text-emerald-700",
  CURRENT_PLAUSIBLE: "bg-sky-50 text-sky-700",
  UNKNOWN: "bg-slate-100 text-slate-500",
  OUTDATED: "bg-amber-50 text-amber-700",
};

function RecencyBadge({ level }: { level: RecencyLevel | null }) {
  if (!level) return <span className="text-[11px] text-slate-400">–</span>;
  return (
    <span
      className={`inline-block whitespace-nowrap rounded-full px-1.5 py-0.5 text-[11px] font-medium ${RECENCY_STYLES[level]}`}
    >
      {RECENCY_LEVEL_LABELS[level]}
    </span>
  );
}

function isBoardApplyState(
  s: BoardApplyState | ContactApplyState,
  type: BoardContactReviewType,
): s is BoardApplyState {
  return type === "BOARD_MEMBER";
}

// BRF-051 DEL 12: visar BRF-049:s redan etablerade, serverberäknade
// apply-eligibility - visar ALDRIG en egen, ny bedömning. "Applicera"-
// knappen anropar samma befintliga /apply-endpoint som BRF-detaljsidan.
function ApplyStatusBadge({ item, onApplied }: { item: BoardContactReviewItem; onApplied: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const state = item.applyState;

  if (state.applied) {
    return <span className="text-[11px] font-medium text-emerald-700">✓ Applicerad</span>;
  }
  if (item.verificationStatus !== "VERIFIED") {
    return null;
  }
  if (!state.eligible) {
    const reason = isBoardApplyState(state, item.type)
      ? BOARD_APPLY_BLOCK_REASON_LABELS[state.category]
      : CONTACT_APPLY_BLOCK_REASON_LABELS[state.category];
    return (
      <span className="text-[11px] text-amber-700" title={reason}>
        ⚠ Kan inte appliceras
      </span>
    );
  }

  async function handleApply() {
    setBusy(true);
    setError(null);
    try {
      if (item.type === "BOARD_MEMBER") await applyBoardMember(item.id);
      else await applyBrfContact(item.id);
      onApplied();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Kunde inte applicera.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-1.5">
      <button
        onClick={handleApply}
        disabled={busy}
        className="rounded-md border border-blue-300 px-2 py-0.5 text-[11px] font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-50"
      >
        {busy ? "Applicerar…" : "→ Applicera"}
      </button>
      {error && <span className="text-[11px] text-red-600">{error}</span>}
    </div>
  );
}

function CompositionSummary({ brfId }: { brfId: string }) {
  const [data, setData] = useState<{ reportingYear: number | null; comparison: BoardCompositionComparison | null } | null>(
    null,
  );
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    fetchBoardCompositionComparison(brfId)
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch(() => {
        if (!cancelled) setData(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [brfId]);

  if (loading) return null;
  if (!data?.comparison || data.reportingYear === null) {
    return <p className="text-[11px] text-slate-400">Ingen årsredovisningsjämförelse tillgänglig för denna BRF.</p>;
  }
  const c = data.comparison;
  const parts: string[] = [];
  if (c.chairOutcome === "SAME_CHAIR") parts.push(`Samma ordförande som i årsredovisningen ${data.reportingYear}.`);
  if (c.chairOutcome === "NEW_CHAIR")
    parts.push(`Ny ordförande jämfört med årsredovisningen ${data.reportingYear} - styrelsen verkar ha förändrats.`);
  if (c.memberSetOutcome === "SAME_MEMBER_SET") parts.push("Samma styrelsesammansättning som i årsredovisningen.");
  if (c.memberSetOutcome === "PARTIAL_OVERLAP")
    parts.push(`${c.overlapCount} av ${c.historicalCount} personer återfinns - styrelsen verkar delvis förändrad.`);
  if (c.memberSetOutcome === "NO_OVERLAP") parts.push(`Ingen person från årsredovisningen ${data.reportingYear} återfinns.`);
  if (parts.length === 0) return null;
  return (
    <div className="mb-2 rounded-md bg-indigo-50 px-2.5 py-1.5 text-[11px] text-indigo-800">
      {parts.map((p, i) => (
        <p key={i}>{p}</p>
      ))}
      <p className="mt-0.5 text-indigo-400">Beslutsstöd - jämförelsen godkänner eller avvisar aldrig något automatiskt.</p>
    </div>
  );
}

function ProvenanceLine({ item }: { item: BoardContactReviewItem }) {
  return (
    <div className="text-[11px] text-slate-500">
      {item.isManual ? (
        <span>Manuellt registrerad</span>
      ) : item.sourceUrl ? (
        <a href={item.sourceUrl} target="_blank" rel="noreferrer" className="text-blue-600 hover:underline">
          {item.sourcePageTitle ?? item.sourceDomain ?? item.sourceUrl}
        </a>
      ) : (
        <span>–</span>
      )}
      {item.sourceExcerpt && (
        <span className="ml-1 italic text-slate-400" title={item.sourceExcerpt}>
          &ldquo;{item.sourceExcerpt.length > 60 ? `${item.sourceExcerpt.slice(0, 59)}…` : item.sourceExcerpt}&rdquo;
        </span>
      )}
    </div>
  );
}

function ReviewRow({
  item,
  checked,
  onToggle,
  onChanged,
}: {
  item: BoardContactReviewItem;
  checked: boolean;
  onToggle: () => void;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [showReject, setShowReject] = useState(false);
  const [reason, setReason] = useState("");

  async function handleVerify() {
    setBusy(true);
    try {
      if (item.type === "BOARD_MEMBER") await verifyBoardMember(item.id);
      else await verifyBrfContact(item.id);
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  async function handleReject() {
    setBusy(true);
    try {
      if (item.type === "BOARD_MEMBER") await rejectBoardMember(item.id, reason || undefined);
      else await rejectBrfContact(item.id, reason || undefined);
      setShowReject(false);
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  async function handleOutdated() {
    setBusy(true);
    try {
      if (item.type === "BOARD_MEMBER") await markBoardMemberOutdated(item.id);
      else await markBrfContactOutdated(item.id);
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  const label =
    item.type === "BOARD_MEMBER"
      ? `${item.name} — ${item.role ? BOARD_ROLE_LABELS[item.role] : "okänd roll"}`
      : (item.email ?? item.phone ?? item.contactUrl ?? "(kontaktuppgift saknas)");

  const contactClassLabel =
    item.type === "BRF_CONTACT"
      ? item.contactReachCategory === "BOARD_ROLE"
        ? "Styrelseroll"
        : item.contactReachCategory === "BRF_GENERAL"
          ? "Allmän kontakt"
          : item.contactCategory === "MANAGING_AGENT"
            ? "Förvaltare"
            : "Okänd klass"
      : null;

  return (
    <li className="rounded-md border border-slate-100 px-2.5 py-2">
      <div className="flex items-start gap-2">
        {item.verificationStatus === "UNVERIFIED" && (
          <input
            type="checkbox"
            checked={checked}
            onChange={onToggle}
            className="mt-0.5"
            aria-label={`Välj ${label}`}
          />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-sm font-medium text-slate-900">{label}</span>
            {contactClassLabel && (
              <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
                {contactClassLabel}
              </span>
            )}
            <RecencyBadge level={item.recencyLevel} />
            {item.hasConflict && (
              <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-700">
                ⚠ Konflikt
              </span>
            )}
            {item.verificationStatus === "VERIFIED" && (
              <span className="rounded-full bg-emerald-100 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700">
                Godkänd
              </span>
            )}
            {item.verificationStatus === "REJECTED" && (
              <span className="rounded-full bg-red-100 px-1.5 py-0.5 text-[11px] font-medium text-red-700">Avvisad</span>
            )}
          </div>
          <ProvenanceLine item={item} />
          <div className="mt-1">
            <ApplyStatusBadge item={item} onApplied={onChanged} />
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap gap-1">
          {item.verificationStatus !== "VERIFIED" && (
            <button
              onClick={handleVerify}
              disabled={busy}
              className="rounded-md border border-emerald-300 px-2 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-50 disabled:opacity-50"
            >
              ✓ Godkänn
            </button>
          )}
          {item.verificationStatus === "UNVERIFIED" && (
            <button
              onClick={() => setShowReject((v) => !v)}
              className="rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50"
            >
              ✕ Avvisa
            </button>
          )}
          {item.verificationStatus !== "OUTDATED" && (
            <button
              onClick={handleOutdated}
              disabled={busy}
              className="rounded-md border border-amber-300 px-2 py-1 text-xs font-medium text-amber-700 hover:bg-amber-50 disabled:opacity-50"
            >
              Inaktuell
            </button>
          )}
        </div>
      </div>
      {showReject && (
        <div className="mt-2 flex items-center gap-2 pl-6">
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Anledning (valfritt)…"
            className="w-full max-w-xs rounded-md border border-slate-300 px-2 py-1 text-xs"
          />
          <button
            onClick={handleReject}
            disabled={busy}
            className="rounded-md bg-red-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50"
          >
            Bekräfta avvisning
          </button>
        </div>
      )}
    </li>
  );
}

export function BoardContactReviewGroupCard({
  group,
  onChanged,
}: {
  group: BoardContactReviewGroup;
  onChanged: () => void;
}) {
  const allItems = useMemo(() => [...group.boardMembers, ...group.contacts], [group]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkReason, setBulkReason] = useState("");
  const [bulkError, setBulkError] = useState<string | null>(null);

  const selectableIds = useMemo(
    () => allItems.filter((i) => i.verificationStatus === "UNVERIFIED").map((i) => `${i.type}-${i.id}`),
    [allItems],
  );

  function toggle(key: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function selectedItems(): { id: string; type: BoardContactReviewType }[] {
    return allItems
      .filter((i) => selected.has(`${i.type}-${i.id}`))
      .map((i) => ({ id: i.id, type: i.type }));
  }

  async function handleBulkVerify() {
    setBulkBusy(true);
    setBulkError(null);
    try {
      await bulkVerifyReviewItems(selectedItems());
      setSelected(new Set());
      onChanged();
    } catch (err) {
      setBulkError(err instanceof ApiError ? err.message : "Gruppgodkännande misslyckades.");
    } finally {
      setBulkBusy(false);
    }
  }

  async function handleBulkReject() {
    setBulkBusy(true);
    setBulkError(null);
    try {
      await bulkRejectReviewItems(selectedItems(), bulkReason || undefined);
      setSelected(new Set());
      setBulkReason("");
      onChanged();
    } catch (err) {
      setBulkError(err instanceof ApiError ? err.message : "Gruppavvisning misslyckades.");
    } finally {
      setBulkBusy(false);
    }
  }

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4">
      <div className="mb-2 flex items-center justify-between">
        <div>
          <Link href={`/brf/${group.brfId}`} className="text-sm font-semibold text-blue-700 hover:underline">
            {group.brfName}
          </Link>
          {group.brfMunicipality && <span className="ml-2 text-xs text-slate-400">{group.brfMunicipality}</span>}
        </div>
        {selectableIds.length > 1 && (
          <div className="flex items-center gap-2">
            <button
              onClick={() =>
                setSelected((prev) => (prev.size === selectableIds.length ? new Set() : new Set(selectableIds)))
              }
              className="text-xs text-slate-500 hover:underline"
            >
              {selected.size === selectableIds.length ? "Avmarkera alla" : "Markera alla synliga"}
            </button>
            {selected.size > 0 && (
              <>
                <button
                  onClick={handleBulkVerify}
                  disabled={bulkBusy}
                  className="rounded-md border border-emerald-300 px-2 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-50 disabled:opacity-50"
                >
                  ✓ Godkänn valda ({selected.size})
                </button>
                <button
                  onClick={handleBulkReject}
                  disabled={bulkBusy}
                  className="rounded-md border border-red-300 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                >
                  ✕ Avvisa valda ({selected.size})
                </button>
              </>
            )}
          </div>
        )}
      </div>
      {bulkError && <p className="mb-2 text-xs text-red-600">{bulkError}</p>}
      {selected.size > 0 && (
        <input
          value={bulkReason}
          onChange={(e) => setBulkReason(e.target.value)}
          placeholder="Gemensam avvisningsanledning (valfritt, används endast vid avvisning)…"
          className="mb-2 w-full max-w-md rounded-md border border-slate-300 px-2 py-1 text-xs"
        />
      )}

      <CompositionSummary brfId={group.brfId} />

      {group.boardMembers.length > 0 && (
        <div className="mb-3">
          <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Styrelse</p>
          <ul className="space-y-1.5">
            {group.boardMembers.map((item) => (
              <ReviewRow
                key={item.id}
                item={item}
                checked={selected.has(`${item.type}-${item.id}`)}
                onToggle={() => toggle(`${item.type}-${item.id}`)}
                onChanged={onChanged}
              />
            ))}
          </ul>
        </div>
      )}
      {group.contacts.length > 0 && (
        <div>
          <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Kontakt</p>
          <ul className="space-y-1.5">
            {group.contacts.map((item) => (
              <ReviewRow
                key={item.id}
                item={item}
                checked={selected.has(`${item.type}-${item.id}`)}
                onToggle={() => toggle(`${item.type}-${item.id}`)}
                onChanged={onChanged}
              />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
