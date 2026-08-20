"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ApiError,
  BOARD_ROLE_LABELS,
  BOARD_ROLE_OPTIONS,
  BoardContactSearchRun,
  BoardMember,
  BoardRole,
  BrfContact,
  CONTACT_RECORD_STATUS_LABELS,
  ContactRecordVerificationStatus,
  addBoardMember,
  addBrfContact,
  fetchBoardContactForBrf,
  fetchLatestBoardContactSearchRun,
  markBoardMemberOutdated,
  markBrfContactOutdated,
  rejectBoardMember,
  rejectBrfContact,
  triggerBoardContactSearch,
  updateBoardMember,
  updateBrfContact,
  verifyBoardMember,
  verifyBrfContact,
} from "@/lib/api";

const STATUS_STYLES: Record<ContactRecordVerificationStatus, string> = {
  UNVERIFIED: "bg-slate-100 text-slate-600",
  VERIFIED: "bg-emerald-100 text-emerald-700",
  REJECTED: "bg-red-100 text-red-700",
  OUTDATED: "bg-amber-100 text-amber-700",
};

const BOARD_ROLE_ORDER: BoardRole[] = [
  "ORDFORANDE",
  "VICE_ORDFORANDE",
  "KASSOR",
  "SEKRETERARE",
  "LEDAMOT",
  "SUPPLEANT",
  "REVISOR",
  "VALBEREDNING",
  "OVRIG",
];

function StatusBadge({ status }: { status: ContactRecordVerificationStatus }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLES[status]}`}>
      {CONTACT_RECORD_STATUS_LABELS[status]}
    </span>
  );
}

function isManuallyRegistered(item: { externalSourceCandidateId: string | null; documentId: string | null }): boolean {
  return !item.externalSourceCandidateId && !item.documentId;
}

function formatDateTime(value: string | null): string {
  if (!value) return "–";
  return new Date(value).toLocaleString("sv-SE", { dateStyle: "medium", timeStyle: "short" });
}

function formatDate(value: string | null): string {
  if (!value) return "–";
  return new Date(value).toLocaleDateString("sv-SE");
}

// En svensk BRF-styrelse har NORMALT flera samtidiga innehavare av dessa
// roller (t.ex. 3 ledamöter + 2 suppleanter) - motsvarar SINGLE_OCCUPANCY_ROLES
// i backend/src/external-sources/board-conflict.ts (samma domän-grundade
// regel, dubblerad här eftersom frontend inte kan importera backend-kod).
// Roller UTANFÖR denna mängd (Ledamot/Suppleant/Revisor/Valberedning/Övrig)
// ska ALLTID visa alla samtidiga, icke-avvisade/icke-inaktuella fynd som
// "aktuella" - att bara plocka det senast observerade skulle dölja
// legitima, samtidiga styrelsemedlemmar (upptäckt i BRF-016-piloten mot
// jakten.nu: "Mona Skafsgaard" hamnade felaktigt i Historik trots att hon
// och "Jennie Andersson" är två samtidiga Valberedning-ledamöter).
const SINGLE_OCCUPANCY_ROLES = new Set<BoardRole>([
  "ORDFORANDE",
  "VICE_ORDFORANDE",
  "KASSOR",
  "SEKRETERARE",
]);

/**
 * "Aktuell styrelse" (BRF-016 §15): för enpersonsroller, det SENAST
 * observerade icke-avvisade/icke-inaktuella fyndet - eller FLERA om backend
 * flaggat en aktiv konflikt (`hasConflict`), eftersom vi då INTE ska välja
 * vinnare åt användaren (se board-conflict.ts). För flerpersonsroller: ALLA
 * samtidiga icke-avvisade/icke-inaktuella fynd räknas som aktuella. Allt
 * annat blir "Historik".
 */
function splitCurrentAndHistory(members: BoardMember[]): { current: BoardMember[]; history: BoardMember[] } {
  const byRole = new Map<BoardRole, BoardMember[]>();
  for (const m of members) {
    if (m.verificationStatus === "REJECTED" || m.verificationStatus === "OUTDATED") continue;
    const list = byRole.get(m.role) ?? [];
    list.push(m);
    byRole.set(m.role, list);
  }

  const currentIds = new Set<string>();
  for (const [role, list] of byRole) {
    if (!SINGLE_OCCUPANCY_ROLES.has(role)) {
      for (const m of list) currentIds.add(m.id);
      continue;
    }
    const sorted = [...list].sort((a, b) => new Date(b.lastObservedAt).getTime() - new Date(a.lastObservedAt).getTime());
    const hasConflict = sorted.some((m) => m.hasConflict);
    const picked = hasConflict ? sorted : sorted.slice(0, 1);
    for (const m of picked) currentIds.add(m.id);
  }

  return {
    current: members.filter((m) => currentIds.has(m.id)),
    history: members.filter((m) => !currentIds.has(m.id)),
  };
}

function sortByRoleThenDate(members: BoardMember[]): BoardMember[] {
  return [...members].sort((a, b) => {
    const roleDiff = BOARD_ROLE_ORDER.indexOf(a.role) - BOARD_ROLE_ORDER.indexOf(b.role);
    if (roleDiff !== 0) return roleDiff;
    return new Date(b.lastObservedAt).getTime() - new Date(a.lastObservedAt).getTime();
  });
}

interface MemberRowProps {
  member: BoardMember;
  busyId: string | null;
  editingId: string | null;
  editDraft: { name: string; email: string; phone: string; termYear: string };
  setEditDraft: (draft: { name: string; email: string; phone: string; termYear: string }) => void;
  onStartEdit: (member: BoardMember) => void;
  onCancelEdit: () => void;
  onSaveEdit: (id: string) => void;
  onAction: (id: string, action: "verify" | "reject" | "outdated", reason?: string) => void;
  showRole?: boolean;
}

function MemberRow({
  member,
  busyId,
  editingId,
  editDraft,
  setEditDraft,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onAction,
  showRole = true,
}: MemberRowProps) {
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");

  if (editingId === member.id) {
    return (
      <li className="py-2.5">
        <div className="flex flex-wrap items-end gap-2">
          <input
            value={editDraft.name}
            onChange={(e) => setEditDraft({ ...editDraft, name: e.target.value })}
            className="rounded-md border border-slate-300 px-2 py-1 text-sm"
          />
          <input
            value={editDraft.email}
            placeholder="E-post"
            onChange={(e) => setEditDraft({ ...editDraft, email: e.target.value })}
            className="rounded-md border border-slate-300 px-2 py-1 text-sm"
          />
          <input
            value={editDraft.phone}
            placeholder="Telefon"
            onChange={(e) => setEditDraft({ ...editDraft, phone: e.target.value })}
            className="rounded-md border border-slate-300 px-2 py-1 text-sm"
          />
          <input
            value={editDraft.termYear}
            placeholder="Verksamhetsår"
            onChange={(e) => setEditDraft({ ...editDraft, termYear: e.target.value })}
            className="w-24 rounded-md border border-slate-300 px-2 py-1 text-sm"
          />
          <button
            onClick={() => onSaveEdit(member.id)}
            disabled={busyId === member.id}
            className="rounded-md bg-blue-600 px-2 py-1 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            Spara
          </button>
          <button
            onClick={onCancelEdit}
            className="rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50"
          >
            Avbryt
          </button>
        </div>
      </li>
    );
  }

  return (
    <li className="py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-slate-900">{member.name}</span>
            {showRole && <span className="text-xs text-slate-500">{BOARD_ROLE_LABELS[member.role]}</span>}
            {member.roleSourceText && (
              <span className="text-[11px] text-slate-400" title={`Källtext: "${member.roleSourceText}"`}>
                ({member.roleSourceText})
              </span>
            )}
            <StatusBadge status={member.verificationStatus} />
            {member.hasConflict && (
              <span
                className="inline-block rounded-full bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-700"
                title="Flera aktuella observationer för samma roll - se historik/källor nedan"
              >
                ⚠ Konflikt
              </span>
            )}
            {isManuallyRegistered(member) && <span className="text-[11px] text-slate-400">Källa: Manuellt registrerad</span>}
          </div>
          <p className="mt-0.5 text-xs text-slate-500">
            {member.email && <>{member.email} · </>}
            {member.phone && <>{member.phone} · </>}
            {member.termYear && <>{member.termYear} · </>}
            {member.firstObservedAt !== member.lastObservedAt ? (
              <>
                Observerad: {formatDate(member.firstObservedAt)}–{formatDate(member.lastObservedAt)}
              </>
            ) : (
              <>Observerad: {formatDate(member.lastObservedAt)}</>
            )}
          </p>
          {member.verificationStatus === "REJECTED" && member.rejectionReason && (
            <p className="mt-0.5 text-xs text-red-500">Avvisad: {member.rejectionReason}</p>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            onClick={() => onStartEdit(member)}
            className="rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50"
          >
            Redigera
          </button>
          {member.verificationStatus !== "VERIFIED" && (
            <button
              onClick={() => onAction(member.id, "verify")}
              disabled={busyId === member.id}
              className="rounded-md border border-emerald-300 px-2 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-50 disabled:opacity-50"
            >
              Verifiera
            </button>
          )}
          {member.verificationStatus === "UNVERIFIED" && !rejecting && (
            <button
              onClick={() => setRejecting(true)}
              className="rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50"
            >
              Avvisa
            </button>
          )}
          {member.verificationStatus !== "OUTDATED" && (
            <button
              onClick={() => onAction(member.id, "outdated")}
              disabled={busyId === member.id}
              className="rounded-md border border-amber-300 px-2 py-1 text-xs font-medium text-amber-700 hover:bg-amber-50 disabled:opacity-50"
            >
              Markera inaktuell
            </button>
          )}
        </div>
      </div>
      {rejecting && (
        <div className="mt-2 flex items-center gap-2">
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Anledning (valfritt) - t.ex. fel person, gammal uppgift..."
            className="flex-1 rounded-md border border-slate-300 px-2 py-1 text-xs"
          />
          <button
            onClick={() => {
              onAction(member.id, "reject", reason.trim() || undefined);
              setRejecting(false);
              setReason("");
            }}
            className="rounded-md bg-red-600 px-2 py-1 text-xs font-medium text-white hover:bg-red-700"
          >
            Bekräfta avvisning
          </button>
          <button
            onClick={() => setRejecting(false)}
            className="rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50"
          >
            Avbryt
          </button>
        </div>
      )}
    </li>
  );
}

export function BoardContactCard({ brfId }: { brfId: string }) {
  const [boardMembers, setBoardMembers] = useState<BoardMember[]>([]);
  const [contacts, setContacts] = useState<BrfContact[]>([]);
  const [latestRun, setLatestRun] = useState<BoardContactSearchRun | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshToken, setRefreshToken] = useState(0);
  const [searching, setSearching] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);

  const [showAddMember, setShowAddMember] = useState(false);
  const [newMemberName, setNewMemberName] = useState("");
  const [newMemberRole, setNewMemberRole] = useState<BoardRole>("LEDAMOT");
  const [newMemberEmail, setNewMemberEmail] = useState("");
  const [newMemberPhone, setNewMemberPhone] = useState("");
  const [newMemberTermYear, setNewMemberTermYear] = useState("");
  const [addingMember, setAddingMember] = useState(false);

  const [showAddContact, setShowAddContact] = useState(false);
  const [newContactEmail, setNewContactEmail] = useState("");
  const [newContactPhone, setNewContactPhone] = useState("");
  const [newContactUrl, setNewContactUrl] = useState("");
  const [addingContact, setAddingContact] = useState(false);

  const [editingMemberId, setEditingMemberId] = useState<string | null>(null);
  const [editMemberDraft, setEditMemberDraft] = useState<{ name: string; email: string; phone: string; termYear: string }>({
    name: "",
    email: "",
    phone: "",
    termYear: "",
  });

  const [editingContactId, setEditingContactId] = useState<string | null>(null);
  const [editContactDraft, setEditContactDraft] = useState<{ email: string; phone: string; contactUrl: string }>({
    email: "",
    phone: "",
    contactUrl: "",
  });

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      try {
        const [data, run] = await Promise.all([
          fetchBoardContactForBrf(brfId),
          fetchLatestBoardContactSearchRun(brfId),
        ]);
        if (cancelled) return;
        setBoardMembers(data.boardMembers);
        setContacts(data.contacts);
        setLatestRun(run);
      } catch {
        if (!cancelled) {
          setBoardMembers([]);
          setContacts([]);
          setLatestRun(null);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [brfId, refreshToken]);

  const { current, history } = useMemo(() => splitCurrentAndHistory(boardMembers), [boardMembers]);
  const currentSorted = useMemo(() => sortByRoleThenDate(current), [current]);
  const historySorted = useMemo(() => sortByRoleThenDate(history), [history]);
  const rejectedOrOutdatedCount = useMemo(
    () => boardMembers.filter((m) => m.verificationStatus === "REJECTED" || m.verificationStatus === "OUTDATED").length,
    [boardMembers],
  );

  async function handleSearch() {
    setSearching(true);
    setMessage(null);
    try {
      const run = await triggerBoardContactSearch(brfId);
      const total = run.boardMembersFound + run.contactsFound;
      setMessage(
        total > 0
          ? `${run.boardMembersFound} styrelseperson(er) och ${run.contactsFound} kontaktuppgift(er) hittade.`
          : "Inga nya styrelse-/kontaktuppgifter hittades i redan verifierade källor.",
      );
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setMessage(`Fel vid sökning: ${err instanceof ApiError ? err.message : "okänt fel."}`);
    } finally {
      setSearching(false);
    }
  }

  async function handleAddMember() {
    setAddingMember(true);
    try {
      await addBoardMember(brfId, {
        name: newMemberName.trim(),
        role: newMemberRole,
        email: newMemberEmail.trim() || undefined,
        phone: newMemberPhone.trim() || undefined,
        termYear: newMemberTermYear.trim() || undefined,
      });
      setNewMemberName("");
      setNewMemberEmail("");
      setNewMemberPhone("");
      setNewMemberTermYear("");
      setShowAddMember(false);
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : "Kunde inte lägga till styrelseperson.");
    } finally {
      setAddingMember(false);
    }
  }

  async function handleAddContact() {
    setAddingContact(true);
    try {
      await addBrfContact(brfId, {
        email: newContactEmail.trim() || undefined,
        phone: newContactPhone.trim() || undefined,
        contactUrl: newContactUrl.trim() || undefined,
      });
      setNewContactEmail("");
      setNewContactPhone("");
      setNewContactUrl("");
      setShowAddContact(false);
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : "Kunde inte lägga till kontaktuppgift.");
    } finally {
      setAddingContact(false);
    }
  }

  function startEditMember(member: BoardMember) {
    setEditingMemberId(member.id);
    setEditMemberDraft({
      name: member.name,
      email: member.email ?? "",
      phone: member.phone ?? "",
      termYear: member.termYear ?? "",
    });
  }

  async function saveEditMember(id: string) {
    setBusyId(id);
    try {
      await updateBoardMember(id, {
        name: editMemberDraft.name.trim(),
        email: editMemberDraft.email.trim() || null,
        phone: editMemberDraft.phone.trim() || null,
        termYear: editMemberDraft.termYear.trim() || null,
      });
      setEditingMemberId(null);
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : "Kunde inte spara ändringen.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleMemberAction(id: string, action: "verify" | "reject" | "outdated", reason?: string) {
    setBusyId(id);
    try {
      if (action === "verify") await verifyBoardMember(id);
      else if (action === "reject") await rejectBoardMember(id, reason);
      else await markBoardMemberOutdated(id);
      setRefreshToken((t) => t + 1);
    } finally {
      setBusyId(null);
    }
  }

  async function handleContactAction(id: string, action: "verify" | "reject" | "outdated") {
    setBusyId(id);
    try {
      if (action === "verify") await verifyBrfContact(id);
      else if (action === "reject") await rejectBrfContact(id);
      else await markBrfContactOutdated(id);
      setRefreshToken((t) => t + 1);
    } finally {
      setBusyId(null);
    }
  }

  function startEditContact(contact: BrfContact) {
    setEditingContactId(contact.id);
    setEditContactDraft({
      email: contact.email ?? "",
      phone: contact.phone ?? "",
      contactUrl: contact.contactUrl ?? "",
    });
  }

  async function saveEditContact(id: string) {
    setBusyId(id);
    try {
      await updateBrfContact(id, {
        email: editContactDraft.email.trim() || null,
        phone: editContactDraft.phone.trim() || null,
        contactUrl: editContactDraft.contactUrl.trim() || null,
      });
      setEditingContactId(null);
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : "Kunde inte spara ändringen.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Styrelse &amp; kontakt</h2>
        <Link href={`/board-contacts/review?brfId=${encodeURIComponent(brfId)}`} className="text-xs text-blue-600 hover:underline">
          Öppna i granskningskön →
        </Link>
      </div>

      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-slate-500">
          {latestRun?.completedAt ? (
            <span>Senast sökt: {formatDateTime(latestRun.completedAt)}</span>
          ) : (
            <span>Inte sökt ännu.</span>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => setShowAddMember((v) => !v)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            + Lägg till styrelseperson
          </button>
          <button
            onClick={() => setShowAddContact((v) => !v)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            + Lägg till kontaktuppgift
          </button>
          <button
            onClick={handleSearch}
            disabled={searching}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
            title="Söker djupare i BRF:ens redan verifierade externa källor (skiljer sig från 'Sök efter nya källor')"
          >
            {searching ? "Söker…" : "Sök styrelse & kontakt"}
          </button>
        </div>
      </div>

      {message && <p className="mb-3 text-sm text-slate-700">{message}</p>}

      {showAddMember && (
        <div className="mb-4 flex flex-wrap items-end gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">Namn</label>
            <input
              value={newMemberName}
              onChange={(e) => setNewMemberName(e.target.value)}
              className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">Roll</label>
            <select
              value={newMemberRole}
              onChange={(e) => setNewMemberRole(e.target.value as BoardRole)}
              className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
            >
              {BOARD_ROLE_OPTIONS.map((r) => (
                <option key={r} value={r}>
                  {BOARD_ROLE_LABELS[r]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">E-post</label>
            <input
              value={newMemberEmail}
              onChange={(e) => setNewMemberEmail(e.target.value)}
              className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">Telefon</label>
            <input
              value={newMemberPhone}
              onChange={(e) => setNewMemberPhone(e.target.value)}
              className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">Verksamhetsår</label>
            <input
              value={newMemberTermYear}
              onChange={(e) => setNewMemberTermYear(e.target.value)}
              placeholder="2025/2026"
              className="w-24 rounded-md border border-slate-300 px-2 py-1.5 text-sm"
            />
          </div>
          <button
            onClick={handleAddMember}
            disabled={addingMember || !newMemberName.trim()}
            className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {addingMember ? "Sparar…" : "Lägg till"}
          </button>
        </div>
      )}

      {showAddContact && (
        <div className="mb-4 flex flex-wrap items-end gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">E-post</label>
            <input
              value={newContactEmail}
              onChange={(e) => setNewContactEmail(e.target.value)}
              className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">Telefon</label>
            <input
              value={newContactPhone}
              onChange={(e) => setNewContactPhone(e.target.value)}
              className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
            />
          </div>
          <div className="min-w-[200px] flex-1">
            <label className="mb-1 block text-xs font-medium text-slate-600">Kontakt-URL</label>
            <input
              value={newContactUrl}
              onChange={(e) => setNewContactUrl(e.target.value)}
              placeholder="https://exempel.se/kontakt"
              className="w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
            />
          </div>
          <button
            onClick={handleAddContact}
            disabled={addingContact || (!newContactEmail.trim() && !newContactPhone.trim() && !newContactUrl.trim())}
            className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {addingContact ? "Sparar…" : "Lägg till"}
          </button>
        </div>
      )}

      {loading && <p className="text-sm text-slate-500">Laddar…</p>}

      {!loading && (
        <>
          <h3 className="mb-2 mt-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Aktuell styrelse</h3>
          {currentSorted.length === 0 && (
            <p className="mb-4 text-xs text-slate-400">
              Ingen aktuell styrelseuppgift kunnat fastställas ännu. Se historik nedan om äldre fynd finns.
            </p>
          )}
          {currentSorted.length > 0 && (
            <ul className="mb-1 divide-y divide-slate-100">
              {currentSorted.map((member) => (
                <MemberRow
                  key={member.id}
                  member={member}
                  busyId={busyId}
                  editingId={editingMemberId}
                  editDraft={editMemberDraft}
                  setEditDraft={setEditMemberDraft}
                  onStartEdit={startEditMember}
                  onCancelEdit={() => setEditingMemberId(null)}
                  onSaveEdit={saveEditMember}
                  onAction={handleMemberAction}
                />
              ))}
            </ul>
          )}
          {currentSorted.some((m) => m.verificationStatus === "UNVERIFIED") && (
            <p className="mb-4 text-[11px] text-slate-400">
              Vissa aktuella uppgifter är ännu inte granskade - aktualiteten är då en bästa gissning utifrån senaste
              observation, inte en bekräftad sanning.
            </p>
          )}

          {historySorted.length > 0 && (
            <div className="mb-4">
              <button
                onClick={() => setShowHistory((v) => !v)}
                className="text-xs font-medium text-blue-600 hover:underline"
              >
                {showHistory ? "Dölj historik" : `Visa historik (${historySorted.length})`}
                {rejectedOrOutdatedCount > 0 && !showHistory && (
                  <span className="ml-1 text-slate-400">- inkl. {rejectedOrOutdatedCount} avvisade/inaktuella</span>
                )}
              </button>
              {showHistory && (
                <ul className="mt-1 divide-y divide-slate-100 border-t border-slate-100">
                  {historySorted.map((member) => (
                    <MemberRow
                      key={member.id}
                      member={member}
                      busyId={busyId}
                      editingId={editingMemberId}
                      editDraft={editMemberDraft}
                      setEditDraft={setEditMemberDraft}
                      onStartEdit={startEditMember}
                      onCancelEdit={() => setEditingMemberId(null)}
                      onSaveEdit={saveEditMember}
                      onAction={handleMemberAction}
                    />
                  ))}
                </ul>
              )}
            </div>
          )}

          <h3 className="mb-2 mt-4 text-xs font-semibold uppercase tracking-wide text-slate-400">Kontakt</h3>
          <p className="mb-2 text-[11px] text-slate-400">
            Crawlade kontaktuppgifter - hålls separat från BRF-Portalens egen e-post och skriver den aldrig över.
          </p>
          {contacts.length === 0 && <p className="text-xs text-slate-400">Ingen BRF-gemensam kontaktuppgift registrerad ännu.</p>}
          {contacts.length > 0 && (
            <ul className="divide-y divide-slate-100">
              {contacts.map((contact) => (
                <li key={contact.id} className="py-2.5">
                  {editingContactId === contact.id ? (
                    <div className="flex flex-wrap items-end gap-2">
                      <input
                        value={editContactDraft.email}
                        placeholder="E-post"
                        onChange={(e) => setEditContactDraft((d) => ({ ...d, email: e.target.value }))}
                        className="rounded-md border border-slate-300 px-2 py-1 text-sm"
                      />
                      <input
                        value={editContactDraft.phone}
                        placeholder="Telefon"
                        onChange={(e) => setEditContactDraft((d) => ({ ...d, phone: e.target.value }))}
                        className="rounded-md border border-slate-300 px-2 py-1 text-sm"
                      />
                      <input
                        value={editContactDraft.contactUrl}
                        placeholder="Kontakt-URL"
                        onChange={(e) => setEditContactDraft((d) => ({ ...d, contactUrl: e.target.value }))}
                        className="min-w-[200px] flex-1 rounded-md border border-slate-300 px-2 py-1 text-sm"
                      />
                      <button
                        onClick={() => saveEditContact(contact.id)}
                        disabled={busyId === contact.id}
                        className="rounded-md bg-blue-600 px-2 py-1 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                      >
                        Spara
                      </button>
                      <button
                        onClick={() => setEditingContactId(null)}
                        className="rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50"
                      >
                        Avbryt
                      </button>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm text-slate-900">
                            {contact.email ?? "–"}
                            {contact.phone && <> · {contact.phone}</>}
                          </span>
                          <StatusBadge status={contact.verificationStatus} />
                          {isManuallyRegistered(contact) && (
                            <span className="text-[11px] text-slate-400">Källa: Manuellt registrerad</span>
                          )}
                        </div>
                        {contact.contactUrl && (
                          <a
                            href={contact.contactUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-xs text-blue-600 hover:underline"
                          >
                            {contact.contactUrl}
                          </a>
                        )}
                        <p className="mt-0.5 text-xs text-slate-500">Senast observerad: {formatDate(contact.lastObservedAt)}</p>
                        {contact.verificationStatus === "REJECTED" && contact.rejectionReason && (
                          <p className="mt-0.5 text-xs text-red-500">Avvisad: {contact.rejectionReason}</p>
                        )}
                      </div>
                      <div className="flex shrink-0 gap-2">
                        <button
                          onClick={() => startEditContact(contact)}
                          className="rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50"
                        >
                          Redigera
                        </button>
                        {contact.verificationStatus !== "VERIFIED" && (
                          <button
                            onClick={() => handleContactAction(contact.id, "verify")}
                            disabled={busyId === contact.id}
                            className="rounded-md border border-emerald-300 px-2 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-50 disabled:opacity-50"
                          >
                            Verifiera
                          </button>
                        )}
                        {contact.verificationStatus === "UNVERIFIED" && (
                          <button
                            onClick={() => handleContactAction(contact.id, "reject")}
                            disabled={busyId === contact.id}
                            className="rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                          >
                            Avvisa
                          </button>
                        )}
                        {contact.verificationStatus !== "OUTDATED" && (
                          <button
                            onClick={() => handleContactAction(contact.id, "outdated")}
                            disabled={busyId === contact.id}
                            className="rounded-md border border-amber-300 px-2 py-1 text-xs font-medium text-amber-700 hover:bg-amber-50 disabled:opacity-50"
                          >
                            Markera inaktuell
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
