"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  ApiError,
  BOARD_PERSON_IDENTITY_REVIEW_DECISION_LABELS,
  BOARD_PERSON_IDENTITY_REVIEW_STATUS_LABELS,
  BOARD_PERSON_IDENTITY_ROLE_CONFLICT_CATEGORY_LABELS,
  BOARD_ROLE_LABELS,
  BoardPersonIdentityReviewDetail,
  BoardPersonIdentityReviewListItem,
  BoardPersonIdentityReviewStatus,
  applyBoardPersonIdentityDecision,
  decideDifferentPersonsForBoardIdentity,
  decideKeepSeparateUnresolvedForBoardIdentity,
  decideRejectReviewForBoardIdentity,
  decideSamePersonForBoardIdentity,
  fetchBoardPersonIdentityReviewDetail,
  fetchBoardPersonIdentityReviews,
} from "@/lib/api";

/**
 * BRF-145 (Board Person Identity Review & Safe Resolution) STEG 16/17 —
 * granskningskö för de BoardMember-identitetsgrupper BRF-144:s automatiska
 * personKey-bakåtfyllning inte vågade lösa (samma-år-roll-konflikter/
 * dokumentdubletter). Samma arbetsyta-princip som `/physical-identity-review`
 * (BRF-116): denna sida är arbetsytan över MÅNGA föreningar - till skillnad
 * från den sidan fattas dock själva beslutet HÄR (granskningens EGEN
 * jämförelsevy), inte inbäddat på `/brf/[id]`, eftersom underlaget (flera
 * styrelserader, dokumentvis) är för rikt för ett litet inbäddat kort.
 * Länk till BRF-sidan finns alltid (STEG 17).
 */

const STATUS_TABS: { key: BoardPersonIdentityReviewStatus | "ALL"; label: string }[] = [
  { key: "OPEN", label: "Väntar på beslut" },
  { key: "PENDING_APPLY", label: "Väntar på applicering" },
  { key: "RESOLVED", label: "Lösta" },
  { key: "STALE", label: "Inaktuella" },
  { key: "SUPERSEDED", label: "Ersatta" },
  { key: "ALL", label: "Alla" },
];

function formatDate(value: string | null): string {
  if (!value) return "-";
  return new Date(value).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" });
}

function statusBadgeClass(status: BoardPersonIdentityReviewStatus): string {
  switch (status) {
    case "OPEN":
      return "bg-amber-100 text-amber-800";
    case "PENDING_APPLY":
      return "bg-blue-100 text-blue-800";
    case "RESOLVED":
      return "bg-green-100 text-green-800";
    case "STALE":
      return "bg-red-100 text-red-800";
    case "SUPERSEDED":
      return "bg-slate-100 text-slate-600";
  }
}

export default function BoardPersonIdentityReviewPage() {
  const [status, setStatus] = useState<BoardPersonIdentityReviewStatus | "ALL">("OPEN");
  const [items, setItems] = useState<BoardPersonIdentityReviewListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const result = await fetchBoardPersonIdentityReviews(
        status === "ALL" ? { pageSize: 200 } : { status, pageSize: 200 },
      );
      setItems(result.items);
      setTotal(result.total);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Kunde inte hämta granskningskön.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    (async () => {
      await load();
      if (cancelled) return;
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  return (
    <div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8">
      <Link href="/" className="mb-4 inline-block text-sm text-blue-600 hover:underline">
        ← Tillbaka till översikt
      </Link>

      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Styrelse - personidentitet</h1>
        <p className="mt-1 max-w-3xl text-sm text-slate-500">
          Grupper där samma namn i en förenings styrelse förekommer med flera roller eller flera gånger samma år,
          och som en automatisk bakåtfyllning inte vågade lösa på egen hand. Inget beslut sker automatiskt - granska
          underlaget nedan och fatta ett explicit beslut.
        </p>
      </header>

      <div className="mb-6 flex flex-wrap gap-2 border-b border-slate-200 pb-2">
        {STATUS_TABS.map((tab) => (
          <button
            key={tab.key}
            onClick={() => setStatus(tab.key)}
            className={`rounded-lg px-3 py-1.5 text-sm font-medium ${
              status === tab.key ? "bg-blue-600 text-white" : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {loading && <p className="text-sm text-slate-500">Laddar…</p>}
      {error && <p className="text-sm text-red-600">{error}</p>}

      {!loading && !error && items.length === 0 && (
        <p className="rounded-lg border border-slate-200 bg-white p-6 text-sm text-slate-500">
          Inga granskningar i detta läge.
        </p>
      )}

      {!loading && !error && items.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2">BRF</th>
                <th className="px-4 py-2">Person</th>
                <th className="px-4 py-2">Antal rader</th>
                <th className="px-4 py-2">Orsak</th>
                <th className="px-4 py-2">Status</th>
                <th className="px-4 py-2">Beslutad</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((item) => (
                <ReviewRow
                  key={item.id}
                  item={item}
                  expanded={expandedId === item.id}
                  onToggle={() => setExpandedId(expandedId === item.id ? null : item.id)}
                  onChanged={() => void load()}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!loading && !error && (
        <p className="mt-3 text-xs text-slate-400">
          {items.length} av {total} granskningar visas.
        </p>
      )}
    </div>
  );
}

function ReviewRow({
  item,
  expanded,
  onToggle,
  onChanged,
}: {
  item: BoardPersonIdentityReviewListItem;
  expanded: boolean;
  onToggle: () => void;
  onChanged: () => void;
}) {
  return (
    <>
      <tr className="cursor-pointer hover:bg-slate-50" onClick={onToggle}>
        <td className="px-4 py-2">
          <Link
            href={`/brf/${item.brfId}`}
            className="text-blue-600 hover:underline"
            onClick={(e) => e.stopPropagation()}
          >
            {item.brfName}
          </Link>
        </td>
        <td className="px-4 py-2 capitalize text-slate-800">{item.candidatePersonKey}</td>
        <td className="px-4 py-2 text-slate-600">{item.boardMemberIds.length}</td>
        <td className="px-4 py-2 max-w-xs truncate text-slate-600" title={item.reason}>
          {BOARD_PERSON_IDENTITY_ROLE_CONFLICT_CATEGORY_LABELS[item.roleConflictCategory]}
        </td>
        <td className="px-4 py-2">
          <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${statusBadgeClass(item.status)}`}>
            {BOARD_PERSON_IDENTITY_REVIEW_STATUS_LABELS[item.status]}
          </span>
        </td>
        <td className="px-4 py-2 text-slate-500">{formatDate(item.decidedAt)}</td>
      </tr>
      {expanded && (
        <tr>
          <td colSpan={6} className="bg-slate-50 px-4 py-4">
            <ReviewDetailPanel id={item.id} onChanged={onChanged} />
          </td>
        </tr>
      )}
    </>
  );
}

function ReviewDetailPanel({ id, onChanged }: { id: string; onChanged: () => void }) {
  const [detail, setDetail] = useState<BoardPersonIdentityReviewDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [showTechnical, setShowTechnical] = useState(false);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const d = await fetchBoardPersonIdentityReviewDetail(id);
      setDetail(d);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Kunde inte hämta detaljer.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    (async () => {
      await load();
      if (cancelled) return;
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  async function submit(action: (id: string, input: { reviewVersion: string; decisionNote: string }) => Promise<BoardPersonIdentityReviewDetail>) {
    if (!detail) return;
    if (!note.trim()) {
      setError("Skriv en kort motivering innan du beslutar.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const updated = await action(detail.id, { reviewVersion: detail.reviewVersion, decisionNote: note });
      setDetail(updated);
      setNote("");
      onChanged();
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
        void load();
      } else {
        setError("Beslutet kunde inte sparas.");
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function applyNow() {
    if (!detail) return;
    setSubmitting(true);
    setError(null);
    try {
      const updated = await applyBoardPersonIdentityDecision(detail.id, { reviewVersion: detail.reviewVersion });
      setDetail(updated);
      onChanged();
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
        void load();
      } else {
        setError("Appliceringen misslyckades.");
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) return <p className="text-sm text-slate-500">Laddar detaljer…</p>;
  if (error && !detail) return <p className="text-sm text-red-600">{error}</p>;
  if (!detail) return null;

  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-700">{detail.reason}</p>

      <div className="overflow-x-auto rounded border border-slate-200 bg-white">
        <table className="min-w-full divide-y divide-slate-200 text-xs">
          <thead className="bg-slate-100 text-left uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-3 py-2">Namn</th>
              <th className="px-3 py-2">Roll</th>
              <th className="px-3 py-2">Räkenskapsår</th>
              <th className="px-3 py-2">Dokument</th>
              <th className="px-3 py-2">Sida / utdrag</th>
              <th className="px-3 py-2">Kontakt</th>
              <th className="px-3 py-2">Granskningsstatus</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {detail.evidenceSnapshot.map((row) => (
              <tr key={row.boardMemberId}>
                <td className="px-3 py-2 font-medium text-slate-800">{row.name}</td>
                <td className="px-3 py-2">{BOARD_ROLE_LABELS[row.role] ?? row.role}</td>
                <td className="px-3 py-2">{row.reportingYear ?? "-"}</td>
                <td className="px-3 py-2">
                  {row.documentFileName ? (
                    <span title={row.documentFileName}>
                      Årsredovisning {row.documentFiscalYear ?? ""}
                    </span>
                  ) : (
                    "-"
                  )}
                </td>
                <td className="px-3 py-2 max-w-xs truncate" title={row.sourceReferenceExcerpt ?? undefined}>
                  {row.sourceReferencePage ? `Sida ${row.sourceReferencePage}` : ""}
                  {row.sourceReferenceExcerpt ? ` – "${row.sourceReferenceExcerpt}"` : ""}
                </td>
                <td className="px-3 py-2">{row.phone ?? row.email ?? "-"}</td>
                <td className="px-3 py-2">{row.verificationStatus}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <button
        onClick={() => setShowTechnical((v) => !v)}
        className="text-xs text-slate-400 hover:text-slate-600 hover:underline"
      >
        {showTechnical ? "Dölj teknisk information" : "Visa teknisk information"}
      </button>
      {showTechnical && (
        <div className="rounded border border-slate-200 bg-white p-3 text-xs text-slate-500">
          <p>candidatePersonKey: {detail.candidatePersonKey}</p>
          <p>blockers: {detail.blockers.join(", ")}</p>
          <p>roleConflictCategory: {detail.roleConflictCategory}</p>
          <p>reviewVersion: {detail.reviewVersion}</p>
          {detail.auditEvents.length > 0 && (
            <div className="mt-2">
              <p className="font-medium">Audit-historik:</p>
              <ul className="list-disc pl-4">
                {detail.auditEvents.map((e) => (
                  <li key={e.id}>
                    {formatDate(e.createdAt)} - {e.outcome}
                    {e.decision ? ` (${BOARD_PERSON_IDENTITY_REVIEW_DECISION_LABELS[e.decision]})` : ""}
                    {e.note ? `: ${e.note}` : ""}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {error && <p className="text-sm text-red-600">{error}</p>}

      {detail.status === "OPEN" && (
        <div className="space-y-2 rounded border border-slate-200 bg-white p-3">
          <label className="block text-xs font-medium text-slate-600">Motivering (krävs)</label>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="w-full rounded border border-slate-300 p-2 text-sm"
            rows={2}
            placeholder="Kort motivering till beslutet…"
          />
          <div className="flex flex-wrap gap-2">
            <button
              disabled={submitting}
              onClick={() => void submit(decideSamePersonForBoardIdentity)}
              className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              Samma person
            </button>
            <button
              disabled={submitting}
              onClick={() => void submit(decideDifferentPersonsForBoardIdentity)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Olika personer
            </button>
            <button
              disabled={submitting}
              onClick={() => void submit(decideKeepSeparateUnresolvedForBoardIdentity)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Kan inte avgöras
            </button>
            <button
              disabled={submitting}
              onClick={() => void submit(decideRejectReviewForBoardIdentity)}
              className="rounded-lg px-3 py-1.5 text-xs text-slate-400 hover:text-slate-600 hover:underline disabled:opacity-50"
            >
              Förslaget är felaktigt/irrelevant
            </button>
          </div>
        </div>
      )}

      {detail.status === "PENDING_APPLY" && (
        <div className="space-y-2 rounded border border-blue-200 bg-blue-50 p-3">
          <p className="text-sm text-blue-800">
            Beslutat: {detail.decision ? BOARD_PERSON_IDENTITY_REVIEW_DECISION_LABELS[detail.decision] : ""} - väntar
            på applicering. {detail.decisionNote && <span className="italic">{`"${detail.decisionNote}"`}</span>}
          </p>
          <button
            disabled={submitting}
            onClick={() => void applyNow()}
            className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            Applicera nu
          </button>
        </div>
      )}

      {detail.status === "RESOLVED" && (
        <p className="rounded border border-green-200 bg-green-50 p-3 text-sm text-green-800">
          Löst: {detail.decision ? BOARD_PERSON_IDENTITY_REVIEW_DECISION_LABELS[detail.decision] : ""}
          {detail.appliedAt ? ` (applicerad ${formatDate(detail.appliedAt)})` : ""}.{" "}
          {detail.decisionNote && <span className="italic">{`"${detail.decisionNote}"`}</span>}
        </p>
      )}

      {detail.status === "STALE" && (
        <p className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          Underlaget har ändrats sedan denna granskning skapades. Ett nytt, uppdaterat granskningsunderlag skapas
          automatiskt nästa gång bakgrundssynkroniseringen körs.
        </p>
      )}

      {detail.status === "SUPERSEDED" && (
        <p className="rounded border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600">
          Ersatt av en nyare granskning för samma person - se &quot;Väntar på beslut&quot; för det aktuella underlaget.
        </p>
      )}
    </div>
  );
}
