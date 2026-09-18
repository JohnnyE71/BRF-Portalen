"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ApiError,
  BOARD_APPLY_BLOCK_REASON_LABELS,
  BOARD_ROLE_LABELS,
  BOARD_ROLE_OPTIONS,
  BRF_CONTACT_CATEGORY_LABELS,
  BoardCompositionComparison,
  BoardContactComparisonEntry,
  BoardContactSearchRun,
  BoardMember,
  BoardRole,
  BrfContact,
  BrfContactCategory,
  CONTACT_ACQUISITION_METHOD_LABELS,
  CONTACT_APPLY_BLOCK_REASON_LABELS,
  CONTACT_RECORD_STATUS_LABELS,
  ContactProvenance,
  ContactRecordVerificationStatus,
  DOCUMENT_TYPE_LABELS,
  DocumentItem,
  MANAGING_AGENT_CONTACT_TYPE_LABELS,
  PERSON_CONTACT_STATUS_LABELS,
  PersonBoardView,
  PersonContactCandidate,
  PersonContactStatusValue,
  PersonSearchHint,
  RECENCY_LEVEL_LABELS,
  addBoardMember,
  addBrfContact,
  addManualContactToBoardMember,
  applyBoardMember,
  applyBrfContact,
  buildManualPersonSearchLinks,
  fetchBoardCompositionComparison,
  fetchBoardContactComparison,
  fetchBoardContactForBrf,
  fetchBoardMemberSearchHint,
  fetchBoardPersonIdentityReviewsForBrf,
  fetchLatestBoardContactSearchRun,
  markBoardMemberOutdated,
  markBrfContactOutdated,
  rejectBoardMember,
  rejectBrfContact,
  runBoardExtraction,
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

// BRF-049 DEL 6: skild från StatusBadge (verificationStatus) - "Applicerad"
// betyder "bekräftad AKTUELL masterdata", inte bara "uppgiften stämmer".
function AppliedBadge() {
  return (
    <span
      className="inline-block whitespace-nowrap rounded-full bg-blue-100 px-2 py-0.5 text-xs font-medium text-blue-700"
      title="Bekräftad som aktuell, applicerad masterdata"
    >
      ✓ Applicerad
    </span>
  );
}

function RecencyBadge({ level }: { level: "CURRENT_STRONG" | "CURRENT_PLAUSIBLE" | "UNKNOWN" | "OUTDATED" | null }) {
  if (level === null) return null;
  const styles: Record<string, string> = {
    CURRENT_STRONG: "bg-emerald-50 text-emerald-700",
    CURRENT_PLAUSIBLE: "bg-emerald-50 text-emerald-600",
    UNKNOWN: "bg-slate-100 text-slate-500",
    OUTDATED: "bg-red-50 text-red-600",
  };
  return (
    <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${styles[level]}`}>
      {RECENCY_LEVEL_LABELS[level]}
    </span>
  );
}

// BRF-093 DEL 6/10/12/13/14/15: kompakt, diskret proveniensrad - delad av
// MemberRow/ContactRow. Ersätter de tidigare, separata heuristikerna
// (isManuallyRegistered/contactSourceLabel, som bl.a. behövde en fragil
// `description.includes("SCB Företagsregister")`-textmatchning för att
// skilja en SCB-importerad kontakt från en genuint manuellt registrerad -
// canonical `provenance.sourceType` gör detta robust och strukturellt
// istället). DEL 11: visar INGENTING (aldrig "Källa: Okänd"-brus) om
// provenance saknas helt.
function ProvenanceInfo({
  provenance,
  pageNumber,
}: {
  provenance: ContactProvenance | null | undefined;
  /** Endast meningsfullt för dokumentbaserade fynd - bevarar den tidigare "· sida X"-detaljen. */
  pageNumber?: number | null;
}) {
  if (!provenance || provenance.resolution === "UNKNOWN") return null;
  const { sourceName, sourceUrl, sourcePageUrl, documentType, documentFiscalYear, retrievedAt, verified } = provenance;

  // Dokumentbaserat fynd -> komponera "Årsredovisning ÅR" via den redan
  // etablerade DOCUMENT_TYPE_LABELS-mappningen (BRF-092) - ingen ny,
  // duplicerad mappning för samma begrepp (DEL 15).
  const label = documentType
    ? `${DOCUMENT_TYPE_LABELS[documentType]}${documentFiscalYear ? ` ${documentFiscalYear}` : ""}${pageNumber ? ` · sida ${pageNumber}` : ""}`
    : sourceName;
  if (!label) return null;

  return (
    <>
      <span className="text-[11px] text-slate-400">Källa: {label}</span>
      {retrievedAt && (
        <span className="text-[11px] text-slate-400">
          {verified ? "Verifierad" : "Hämtad"} {formatDate(retrievedAt)}
        </span>
      )}
      {sourceUrl && (
        <a href={sourceUrl} target="_blank" rel="noopener noreferrer" className="text-[11px] text-blue-600 hover:underline">
          {documentType ? "Visa original" : "Visa källa"}
        </a>
      )}
      {sourcePageUrl && (
        <a href={sourcePageUrl} target="_blank" rel="noopener noreferrer" className="text-[11px] text-blue-600 hover:underline">
          Visa källsida
        </a>
      )}
    </>
  );
}

function formatDateTime(value: string | null): string {
  if (!value) return "–";
  return new Date(value).toLocaleString("sv-SE", { dateStyle: "medium", timeStyle: "short" });
}

function formatDate(value: string | null): string {
  if (!value) return "–";
  return new Date(value).toLocaleDateString("sv-SE");
}

/**
 * BRF-142 STEG 18 — visar VARFÖR/VARIFRÅN en kontaktuppgift kommer när den
 * har en EGEN källa (satt av setBoardMemberManualContact()/updateBoardMember(),
 * se BoardMember.contactMethod) - skild från ProvenanceInfo ovan, som visar
 * radens VANLIGA proveniens (namn/roll). Visas ENDAST när contactMethod är
 * satt - annars faller UI:t tillbaka på ProvenanceInfo (samma källa gäller
 * hela raden, inget att särskilja).
 */
function ContactMethodInfo({ member }: { member: BoardMember }) {
  if (!member.contactMethod) return null;
  return (
    <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
      <span>Metod: {CONTACT_ACQUISITION_METHOD_LABELS[member.contactMethod]}</span>
      {member.contactSourceLabel && <span>Källa: {member.contactSourceLabel}</span>}
      {member.contactRegisteredAt && <span>Registrerad {formatDate(member.contactRegisteredAt)}</span>}
      {member.contactSourceUrl && (
        <a href={member.contactSourceUrl} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">
          Visa källa
        </a>
      )}
      {member.contactComment && <span className="italic">&quot;{member.contactComment}&quot;</span>}
    </div>
  );
}

/**
 * BRF-142 STEG 9 — externa genvägar för manuell personsökning. Öppnas ALLTID
 * i en ny flik, gör ALDRIG ett eget anrop - se buildManualPersonSearchLinks()
 * i lib/api.ts. `hint` är valfritt (fungerar innan sökunderlaget hunnit
 * laddas - länken blir då bara personens namn).
 */
function ManualPersonSearchLinks({ personName, hint }: { personName: string; hint: PersonSearchHint | null }) {
  const links = buildManualPersonSearchLinks(personName, hint ?? undefined);
  return (
    <span className="inline-flex items-center gap-1.5">
      {links.map((link) => (
        <a
          key={link.service}
          href={link.url}
          target="_blank"
          rel="noopener noreferrer"
          title={link.isDirectSearch ? `Sök "${personName}" på ${link.label}` : `Öppna ${link.label} (ingen direkt söklänk stöds - sök manuellt)`}
          className="rounded-md border border-slate-300 px-1.5 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-slate-50"
        >
          {link.label} ↗
        </a>
      ))}
    </span>
  );
}

interface AddManualContactFormProps {
  memberId: string;
  onSaved: () => void;
  onCancel: () => void;
}

/** BRF-142 STEG 12 — "Lägg till kontaktuppgift" efter en manuell extern personsökning. */
function AddManualContactForm({ memberId, onSaved, onCancel }: AddManualContactFormProps) {
  const [type, setType] = useState<"PHONE" | "EMAIL">("PHONE");
  const [value, setValue] = useState("");
  const [sourceLabel, setSourceLabel] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [comment, setComment] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSave() {
    setSaving(true);
    setError(null);
    try {
      await addManualContactToBoardMember(memberId, {
        type,
        value: value.trim(),
        sourceLabel: sourceLabel.trim() || undefined,
        sourceUrl: sourceUrl.trim() || undefined,
        comment: comment.trim() || undefined,
      });
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Kunde inte spara kontaktuppgiften.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mt-2 flex flex-wrap items-end gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
      <div>
        <label className="mb-1 block text-xs font-medium text-slate-600">Typ</label>
        <select value={type} onChange={(e) => setType(e.target.value as "PHONE" | "EMAIL")} className="rounded-md border border-slate-300 px-2 py-1.5 text-sm">
          <option value="PHONE">Telefon</option>
          <option value="EMAIL">E-post</option>
        </select>
      </div>
      <div>
        <label className="mb-1 block text-xs font-medium text-slate-600">{type === "PHONE" ? "Telefon" : "E-post"}</label>
        <input value={value} onChange={(e) => setValue(e.target.value)} className="rounded-md border border-slate-300 px-2 py-1.5 text-sm" />
      </div>
      <div>
        <label className="mb-1 block text-xs font-medium text-slate-600">Källa</label>
        <input
          value={sourceLabel}
          onChange={(e) => setSourceLabel(e.target.value)}
          placeholder="t.ex. Manuell sökning (Hitta.se)"
          className="w-56 rounded-md border border-slate-300 px-2 py-1.5 text-sm"
        />
      </div>
      <div className="min-w-[200px] flex-1">
        <label className="mb-1 block text-xs font-medium text-slate-600">Käll-URL (valfritt)</label>
        <input
          value={sourceUrl}
          onChange={(e) => setSourceUrl(e.target.value)}
          placeholder="https://..."
          className="w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
        />
      </div>
      <div className="min-w-[200px] flex-1">
        <label className="mb-1 block text-xs font-medium text-slate-600">Kommentar (valfritt)</label>
        <input value={comment} onChange={(e) => setComment(e.target.value)} className="w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm" />
      </div>
      <button
        onClick={handleSave}
        disabled={saving || !value.trim()}
        className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {saving ? "Sparar…" : "Spara"}
      </button>
      <button onClick={onCancel} className="rounded-md border border-slate-300 px-2 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-50">
        Avbryt
      </button>
      {error && <p className="w-full text-xs text-red-600">{error}</p>}
    </div>
  );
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
  onApply: (id: string) => void;
  showRole?: boolean;
  /** BRF-142 STEG 10/11: null tills sökunderlaget hunnit laddas - länken fungerar ändå (bara namnet). */
  searchHint?: PersonSearchHint | null;
  /** BRF-142 STEG 12: satt ENDAST för rader i "Aktuell styrelse" (aldrig historik/dokumentrader - se filkommentaren där MemberRow används). */
  onContactAdded?: () => void;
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
  onApply,
  showRole = true,
  searchHint = null,
  onContactAdded,
}: MemberRowProps) {
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [showAddContactForm, setShowAddContactForm] = useState(false);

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
            {member.appliedAt && <AppliedBadge />}
            {!member.documentId && <RecencyBadge level={member.recencyLevel} />}
            {member.hasConflict && (
              <span
                className="inline-block rounded-full bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-700"
                title="Flera aktuella observationer för samma roll - se historik/källor nedan"
              >
                ⚠ Konflikt
              </span>
            )}
            <ProvenanceInfo provenance={member.provenance} pageNumber={member.sourceReference?.pageNumber} />
          </div>
          <p className="mt-0.5 text-xs text-slate-500">
            Telefon: {member.phone || "–"} · E-post: {member.email || "–"}
            {member.termYear && <> · {member.termYear}</>}
            {(member.startDate || member.endDate) && (
              <>
                {" "}
                · Från {formatDate(member.startDate)} till {formatDate(member.endDate)}
              </>
            )}
            {" · "}
            {member.firstObservedAt !== member.lastObservedAt ? (
              <>
                Observerad: {formatDate(member.firstObservedAt)}–{formatDate(member.lastObservedAt)}
              </>
            ) : (
              <>Observerad: {formatDate(member.lastObservedAt)}</>
            )}
          </p>
          <ContactMethodInfo member={member} />
          {member.verificationStatus === "REJECTED" && member.rejectionReason && (
            <p className="mt-0.5 text-xs text-red-500">Avvisad: {member.rejectionReason}</p>
          )}
          {!member.appliedAt && member.applyState && !member.applyState.eligible && member.applyState.category !== "HISTORICAL_ONLY" && (
            <p className="mt-0.5 text-[11px] text-slate-400">
              Kan inte appliceras — {BOARD_APPLY_BLOCK_REASON_LABELS[member.applyState.category].toLowerCase()}
            </p>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            onClick={() => onStartEdit(member)}
            className="rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50"
          >
            Redigera
          </button>
          {onContactAdded && (
            <>
              <span className="text-[11px] text-slate-400">Manuell personsökning:</span>
              <ManualPersonSearchLinks personName={member.name} hint={searchHint} />
              <button
                onClick={() => setShowAddContactForm((v) => !v)}
                className="rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50"
              >
                {showAddContactForm ? "Dölj" : "Lägg till kontakt"}
              </button>
            </>
          )}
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
          {!member.appliedAt && member.applyState?.eligible && (
            <button
              onClick={() => onApply(member.id)}
              disabled={busyId === member.id}
              className="rounded-md bg-blue-600 px-2 py-1 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              title="Bekräftar denna rad som aktuell, applicerad masterdata"
            >
              Applicera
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
      {showAddContactForm && onContactAdded && (
        <AddManualContactForm
          memberId={member.id}
          onSaved={() => {
            setShowAddContactForm(false);
            onContactAdded();
          }}
          onCancel={() => setShowAddContactForm(false)}
        />
      )}
    </li>
  );
}

const PERSON_CONTACT_STATUS_STYLES: Record<PersonContactStatusValue, string> = {
  VERIFIED: "bg-emerald-100 text-emerald-700",
  UNVERIFIED: "bg-slate-100 text-slate-600",
  CONFLICT: "bg-red-100 text-red-700",
  NO_CONTACT: "bg-slate-50 text-slate-400",
};

function PersonContactStatusBadge({ status }: { status: PersonContactStatusValue }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${PERSON_CONTACT_STATUS_STYLES[status]}`}>
      {PERSON_CONTACT_STATUS_LABELS[status]}
    </span>
  );
}

/** BRF-143 STEG 8 — visar VARJE konkurrerande kandidat med sin källa, aldrig bara ordet "Konflikt". */
function ContactCandidateList({ candidates }: { candidates: PersonContactCandidate[] }) {
  if (candidates.length === 0) return null;
  return (
    <ul className="mt-1 space-y-0.5">
      {candidates.map((c, i) => (
        <li key={`${c.boardMemberId}-${i}`} className="text-[11px] text-slate-500">
          <span className="font-mono text-slate-700">{c.value}</span>
          {" — "}
          {c.sourceLabel ?? "Okänd källa"}
          {c.verificationStatus === "VERIFIED" ? " — verifierad" : " — ej verifierad"}
          {c.asOf && ` ${formatDate(c.asOf)}`}
        </li>
      ))}
    </ul>
  );
}

/**
 * BRF-143 STEG 7 — en rad/kort PER PERSON (personKey), inte per historisk
 * styrelserad. Historiken raderas eller döljs aldrig - den är åtkomlig via
 * "Visa historik", bara inte den primära vyn.
 */
function PersonContactCard({
  person,
  historicalRows,
  searchHint,
}: {
  person: PersonBoardView;
  historicalRows: BoardMember[];
  searchHint: PersonSearchHint | null;
}) {
  const [showHistory, setShowHistory] = useState(false);
  const [showPhoneConflict, setShowPhoneConflict] = useState(false);
  const [showEmailConflict, setShowEmailConflict] = useState(false);
  const mandate =
    person.currentStartDate || person.currentEndDate
      ? `Från ${formatDate(person.currentStartDate)} till ${formatDate(person.currentEndDate)}`
      : null;

  return (
    <li className="py-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-slate-900">{person.name}</span>
            <span className="text-xs text-slate-500">{BOARD_ROLE_LABELS[person.currentRole]}</span>
            {mandate && <span className="text-[11px] text-slate-400">{mandate}</span>}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-600">
            <span>
              Telefon: {person.primaryPhone?.value ?? "–"} <PersonContactStatusBadge status={person.phoneStatus} />
            </span>
            {person.phoneStatus === "CONFLICT" && (
              <button onClick={() => setShowPhoneConflict((v) => !v)} className="text-[11px] text-blue-600 hover:underline">
                {showPhoneConflict ? "Dölj" : "Visa konflikt"}
              </button>
            )}
          </div>
          {showPhoneConflict && <ContactCandidateList candidates={person.phoneCandidates} />}
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-600">
            <span>
              E-post: {person.primaryEmail?.value ?? "–"} <PersonContactStatusBadge status={person.emailStatus} />
            </span>
            {person.emailStatus === "CONFLICT" && (
              <button onClick={() => setShowEmailConflict((v) => !v)} className="text-[11px] text-blue-600 hover:underline">
                {showEmailConflict ? "Dölj" : "Visa konflikt"}
              </button>
            )}
          </div>
          {showEmailConflict && <ContactCandidateList candidates={person.emailCandidates} />}
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-slate-400">Manuell personsökning:</span>
            <ManualPersonSearchLinks personName={person.name} hint={searchHint} />
          </div>
          {historicalRows.length > 0 && (
            <button onClick={() => setShowHistory((v) => !v)} className="mt-1 text-[11px] font-medium text-blue-600 hover:underline">
              {showHistory ? "Dölj historik" : `Visa historik (${historicalRows.length})`}
            </button>
          )}
          {showHistory && (
            <ul className="mt-1 space-y-0.5 border-l-2 border-slate-100 pl-2">
              {historicalRows.map((h) => (
                <li key={h.id} className="text-[11px] text-slate-500">
                  {BOARD_ROLE_LABELS[h.role]}
                  {h.reportingYear ? ` · Årsredovisning ${h.reportingYear}` : ""}
                  {(h.startDate || h.endDate) && ` · Från ${formatDate(h.startDate)} till ${formatDate(h.endDate)}`}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </li>
  );
}

interface ContactRowProps {
  contact: BrfContact;
  busyId: string | null;
  editingId: string | null;
  editDraft: { email: string; phone: string; contactUrl: string };
  setEditDraft: (draft: { email: string; phone: string; contactUrl: string }) => void;
  onStartEdit: (contact: BrfContact) => void;
  onCancelEdit: () => void;
  onSaveEdit: (id: string) => void;
  onAction: (id: string, action: "verify" | "reject" | "outdated") => void;
  onApply: (id: string) => void;
}

/**
 * BRF-021C DEL 19: en enskild kontaktrad - återanvänds för alla tre
 * kategoriblock (Föreningskontakt/Rollbaserad/Förvaltare) så de alltid ser
 * likadana ut och har samma granskningsknappar, men VILKET metadatafält som
 * visas (roll/förvaltningstyp/kontaktperson) beror på `contact.category`.
 */
function ContactRow({
  contact,
  busyId,
  editingId,
  editDraft,
  setEditDraft,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onAction,
  onApply,
}: ContactRowProps) {
  if (editingId === contact.id) {
    return (
      <li className="py-2.5">
        <div className="flex flex-wrap items-end gap-2">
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
            value={editDraft.contactUrl}
            placeholder="Kontakt-URL"
            onChange={(e) => setEditDraft({ ...editDraft, contactUrl: e.target.value })}
            className="min-w-[200px] flex-1 rounded-md border border-slate-300 px-2 py-1 text-sm"
          />
          <button
            onClick={() => onSaveEdit(contact.id)}
            disabled={busyId === contact.id}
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
            <span className="text-sm text-slate-900">
              {contact.email ?? "–"}
              {contact.phone && <> · {contact.phone}</>}
            </span>
            {contact.category === "BOARD_ROLE" && contact.role && (
              <span className="text-xs text-slate-500">{BOARD_ROLE_LABELS[contact.role]}</span>
            )}
            {contact.category === "MANAGING_AGENT" && contact.agentType && (
              <span className="text-xs text-slate-500">{MANAGING_AGENT_CONTACT_TYPE_LABELS[contact.agentType]}</span>
            )}
            {contact.label && <span className="text-xs text-slate-500">{contact.label}</span>}
            <StatusBadge status={contact.verificationStatus} />
            {contact.appliedAt && <AppliedBadge />}
            {!contact.documentId && <RecencyBadge level={contact.recencyLevel} />}
            <ProvenanceInfo provenance={contact.provenance} />
          </div>
          {contact.category === "MANAGING_AGENT" && contact.contactPersonName && (
            <p className="mt-0.5 text-xs text-slate-600">Kontaktperson: {contact.contactPersonName}</p>
          )}
          {contact.contactUrl && (
            <a href={contact.contactUrl} target="_blank" rel="noopener noreferrer" className="text-xs text-blue-600 hover:underline">
              {contact.contactUrl}
            </a>
          )}
          <p className="mt-0.5 text-xs text-slate-500">Senast observerad: {formatDate(contact.lastObservedAt)}</p>
          {contact.verificationStatus === "REJECTED" && contact.rejectionReason && (
            <p className="mt-0.5 text-xs text-red-500">Avvisad: {contact.rejectionReason}</p>
          )}
          {!contact.appliedAt && contact.applyState && !contact.applyState.eligible && contact.applyState.category !== "HISTORICAL_ONLY" && (
            <p className="mt-0.5 text-[11px] text-slate-400">
              Kan inte appliceras — {CONTACT_APPLY_BLOCK_REASON_LABELS[contact.applyState.category].toLowerCase()}
            </p>
          )}
        </div>
        <div className="flex shrink-0 gap-2">
          <button
            onClick={() => onStartEdit(contact)}
            className="rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50"
          >
            Redigera
          </button>
          {contact.verificationStatus !== "VERIFIED" && (
            <button
              onClick={() => onAction(contact.id, "verify")}
              disabled={busyId === contact.id}
              className="rounded-md border border-emerald-300 px-2 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-50 disabled:opacity-50"
            >
              Verifiera
            </button>
          )}
          {contact.verificationStatus === "UNVERIFIED" && (
            <button
              onClick={() => onAction(contact.id, "reject")}
              disabled={busyId === contact.id}
              className="rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
            >
              Avvisa
            </button>
          )}
          {contact.verificationStatus !== "OUTDATED" && (
            <button
              onClick={() => onAction(contact.id, "outdated")}
              disabled={busyId === contact.id}
              className="rounded-md border border-amber-300 px-2 py-1 text-xs font-medium text-amber-700 hover:bg-amber-50 disabled:opacity-50"
            >
              Markera inaktuell
            </button>
          )}
          {!contact.appliedAt && contact.applyState?.eligible && (
            <button
              onClick={() => onApply(contact.id)}
              disabled={busyId === contact.id}
              className="rounded-md bg-blue-600 px-2 py-1 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              title="Bekräftar denna kontaktuppgift som aktuell, applicerad masterdata"
            >
              Applicera
            </button>
          )}
        </div>
      </div>
    </li>
  );
}

export function BoardContactCard({
  brfId,
  documents = [],
  hideBoard = false,
  hideContacts = false,
  onContactCountChange,
}: {
  brfId: string;
  documents?: DocumentItem[];
  /** BRF-116B: styrelsedelen visas i Styrelse-sektionen (DocumentBoardReviewCard) - kortet visar då bara kontakter. */
  hideBoard?: boolean;
  /** BRF-142: motsatsen till hideBoard - visas på Styrelse-fliken (roster + rollbaserade styrelsekontakter + jämförelse), döljer Föreningskontakt/Förvaltare (som redan visas på Kontakt-fliken via hideBoard). */
  hideContacts?: boolean;
  /** BRF-142: rapporterar antalet FAKTISKT renderade kontaktposter till föräldern (för flikens count) - inget nytt API-anrop, samma `contacts`-state kortet redan hämtar. */
  onContactCountChange?: (count: number) => void;
}) {
  const [boardMembers, setBoardMembers] = useState<BoardMember[]>([]);
  const [contacts, setContacts] = useState<BrfContact[]>([]);
  // BRF-143 STEG 2-6: personbaserad, härledd gruppering - hämtad tillsammans
  // med boardMembers/contacts (samma anrop, inget nytt nätverksanrop).
  const [personContacts, setPersonContacts] = useState<PersonBoardView[]>([]);
  const [latestRun, setLatestRun] = useState<BoardContactSearchRun | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshToken, setRefreshToken] = useState(0);
  const [searching, setSearching] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [extractingDocumentId, setExtractingDocumentId] = useState<string | null>(null);
  // BRF-142 STEG 10/11: sökunderlag för manuell personsökning - hämtas EN
  // gång (oberoende av refreshToken, ändras aldrig av en kontakt-/styrelse-
  // åtgärd) ENDAST när styrelserostern faktiskt visas.
  const [searchHint, setSearchHint] = useState<PersonSearchHint | null>(null);
  // BRF-145 (Board Person Identity Review) STEG 17: antal OPEN/PENDING_APPLY
  // personidentitet-granskningar för DENNA BRF - rent informativt, ändrar
  // aldrig något på denna sida (beslutet fattas på /board-person-identity-review).
  const [pendingIdentityReviewCount, setPendingIdentityReviewCount] = useState(0);

  // BRF-021C DEL 18: read-only jämförelse mot en tidigare årsredovisnings
  // styrelse - hämtas ENDAST på begäran, skriver aldrig något.
  const [comparison, setComparison] = useState<{ reportingYear: number | null; comparisons: BoardContactComparisonEntry[] } | null>(null);
  // BRF-049 DEL 7: grövre BRF-nivå-jämförelse (board-composition-comparison.ts),
  // hämtad tillsammans med per-person-jämförelsen ovan - samma knapp/utlösare.
  const [compositionComparison, setCompositionComparison] = useState<{
    reportingYear: number | null;
    comparison: BoardCompositionComparison | null;
  } | null>(null);
  const [comparingLoading, setComparingLoading] = useState(false);

  const [showAddMember, setShowAddMember] = useState(false);
  const [newMemberName, setNewMemberName] = useState("");
  const [newMemberRole, setNewMemberRole] = useState<BoardRole>("LEDAMOT");
  const [newMemberEmail, setNewMemberEmail] = useState("");
  const [newMemberPhone, setNewMemberPhone] = useState("");
  const [newMemberTermYear, setNewMemberTermYear] = useState("");
  const [addingMember, setAddingMember] = useState(false);

  const [showAddContact, setShowAddContact] = useState(false);
  const [newContactCategory, setNewContactCategory] = useState<BrfContactCategory>("BRF_GENERAL");
  const [newContactRole, setNewContactRole] = useState<BoardRole>("ORDFORANDE");
  const [newContactEmail, setNewContactEmail] = useState("");
  const [newContactPhone, setNewContactPhone] = useState("");
  const [newContactUrl, setNewContactUrl] = useState("");
  const [newContactPersonName, setNewContactPersonName] = useState("");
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
    if (!loading) onContactCountChange?.(contacts.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contacts, loading]);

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
        setPersonContacts(data.personContacts);
        setLatestRun(run);
      } catch {
        if (!cancelled) {
          setBoardMembers([]);
          setContacts([]);
          setPersonContacts([]);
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

  // BRF-142 STEG 10/11 (BRF-143: används nu av BÅDA styrelserostern OCH den
  // nya personbaserade Kontakt-vyn, se PersonContactCard - hämtas därför
  // alltid, read-only, 0 externa nätverksanrop).
  useEffect(() => {
    let cancelled = false;
    fetchBoardMemberSearchHint(brfId)
      .then((hint) => {
        if (!cancelled) setSearchHint(hint);
      })
      .catch(() => {
        if (!cancelled) setSearchHint(null);
      });
    return () => {
      cancelled = true;
    };
  }, [brfId]);

  // BRF-145 (Board Person Identity Review) STEG 17 - oberoende av
  // refreshToken (samma princip som searchHint ovan): en granskning berör
  // personKey, inte namn/roll/mandat, så en vanlig styrelseändring behöver
  // inte trigga en omhämtning här.
  useEffect(() => {
    let cancelled = false;
    fetchBoardPersonIdentityReviewsForBrf(brfId)
      .then((reviews) => {
        if (!cancelled) {
          setPendingIdentityReviewCount(
            reviews.filter((r) => r.status === "OPEN" || r.status === "PENDING_APPLY").length,
          );
        }
      })
      .catch(() => {
        if (!cancelled) setPendingIdentityReviewCount(0);
      });
    return () => {
      cancelled = true;
    };
  }, [brfId]);

  // BRF-021B DEL 17: dokumentbaserade fynd hålls HELT separata från
  // "Aktuell styrelse"/"Historik" nedan (som bygger på senast-observerad-
  // tid - rätt modell för webbcrawl, men fel för en årsredovisning: en
  // BRF som bara har 2024 års rapport importerad ska INTE kallas "Aktuell
  // styrelse", se etikettkravet i sprintuppdraget).
  const webOrManualMembers = useMemo(() => boardMembers.filter((m) => !m.documentId), [boardMembers]);
  const documentMembers = useMemo(() => boardMembers.filter((m) => m.documentId), [boardMembers]);

  // BRF-021C DEL 19: kontakter delas i tre HELT separata block efter
  // category - blandas aldrig i samma lista (DEL 28: förvaltare får aldrig
  // presenteras som styrelsens, en rollbrevlåda är inte en person).
  const brfGeneralContacts = useMemo(() => contacts.filter((c) => c.category === "BRF_GENERAL"), [contacts]);
  const boardRoleContacts = useMemo(() => contacts.filter((c) => c.category === "BOARD_ROLE"), [contacts]);
  const managingAgentContacts = useMemo(() => contacts.filter((c) => c.category === "MANAGING_AGENT"), [contacts]);

  const { current, history } = useMemo(() => splitCurrentAndHistory(webOrManualMembers), [webOrManualMembers]);
  const currentSorted = useMemo(() => sortByRoleThenDate(current), [current]);
  const historySorted = useMemo(() => sortByRoleThenDate(history), [history]);
  const rejectedOrOutdatedCount = useMemo(
    () => webOrManualMembers.filter((m) => m.verificationStatus === "REJECTED" || m.verificationStatus === "OUTDATED").length,
    [webOrManualMembers],
  );

  const documentGroups = useMemo(() => {
    const groups = new Map<string, { year: number | null; members: BoardMember[] }>();
    for (const member of documentMembers) {
      const key = String(member.reportingYear ?? "okänt");
      const group = groups.get(key) ?? { year: member.reportingYear, members: [] };
      group.members.push(member);
      groups.set(key, group);
    }
    return [...groups.values()]
      .map((g) => ({ ...g, members: sortByRoleThenDate(g.members) }))
      .sort((a, b) => (b.year ?? 0) - (a.year ?? 0));
  }, [documentMembers]);

  const annualReportDocuments = useMemo(
    () =>
      documents.filter(
        (d) => d.documentType === "ANNUAL_REPORT" && (d.status === "TEXT_EXTRACTED" || d.status === "INDEXED"),
      ),
    [documents],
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

  async function handleRunExtraction(documentId: string) {
    setExtractingDocumentId(documentId);
    setMessage(null);
    try {
      const result = await runBoardExtraction(documentId);
      if (!result.sectionFound) {
        setMessage("Inget styrelseavsnitt hittades i dokumentet (eller så saknar dokumentet extraherad text).");
      } else if (result.membersFound === 0) {
        setMessage("Ett styrelseavsnitt hittades, men ingen tydlig namn+roll-kombination kunde tolkas ur texten.");
      } else {
        setMessage(
          `${result.membersFound} styrelseobservation(er) hittade${result.reportingYear ? ` (årsredovisning ${result.reportingYear})` : ""} - granska och godkänn i "Aktuellast verifierade styrelse" ovan. Ingen styrelse har skrivits automatiskt.`,
        );
      }
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : "Styrelseextraktion misslyckades.");
    } finally {
      setExtractingDocumentId(null);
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
        category: newContactCategory,
        role: newContactCategory === "BOARD_ROLE" ? newContactRole : undefined,
        contactPersonName: newContactCategory === "MANAGING_AGENT" ? newContactPersonName.trim() || undefined : undefined,
      });
      setNewContactEmail("");
      setNewContactPhone("");
      setNewContactUrl("");
      setNewContactPersonName("");
      setShowAddContact(false);
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : "Kunde inte lägga till kontaktuppgift.");
    } finally {
      setAddingContact(false);
    }
  }

  async function handleCompareToAnnualReport() {
    setComparingLoading(true);
    setMessage(null);
    try {
      const [result, compositionResult] = await Promise.all([
        fetchBoardContactComparison(brfId),
        fetchBoardCompositionComparison(brfId),
      ]);
      setComparison(result);
      setCompositionComparison(compositionResult);
      if (result.reportingYear === null) {
        setMessage("Ingen årsredovisningsstyrelse att jämföra mot ännu.");
      }
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : "Kunde inte hämta jämförelsen.");
    } finally {
      setComparingLoading(false);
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

  // BRF-049 DEL 3/6: servern omvärderar eligibiliteten själv - frontend
  // skickar bara id:t. Ett fel (t.ex. om raden hann bli konflikterande sedan
  // knappen visades) syns som ett kort meddelande, ingen krasch.
  async function handleApplyMember(id: string) {
    setBusyId(id);
    try {
      await applyBoardMember(id);
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : "Kunde inte applicera.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleApplyContact(id: string) {
    setBusyId(id);
    try {
      await applyBrfContact(id);
      setRefreshToken((t) => t + 1);
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : "Kunde inte applicera.");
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
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
          {hideBoard ? "Kontaktuppgifter" : hideContacts ? "Styrelse" : "Styrelse & kontakt"}
        </h2>
        <Link href={`/board-contacts/review?brfId=${encodeURIComponent(brfId)}`} className="text-xs text-blue-600 hover:underline">
          Öppna i granskningskön →
        </Link>
      </div>

      {!hideBoard && pendingIdentityReviewCount > 0 && (
        <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          {pendingIdentityReviewCount} personidentitet{pendingIdentityReviewCount > 1 ? "er" : ""} behöver granskas -{" "}
          <Link href="/board-person-identity-review" className="font-medium underline">
            öppna granskningen
          </Link>
          .
        </div>
      )}

      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-slate-500">
          {latestRun?.completedAt ? (
            <span>Senast sökt: {formatDateTime(latestRun.completedAt)}</span>
          ) : (
            <span>Inte sökt ännu.</span>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {!hideBoard && (
          <button
            onClick={() => setShowAddMember((v) => !v)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            + Lägg till styrelseperson
          </button>
          )}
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
            <label className="mb-1 block text-xs font-medium text-slate-600">Kategori</label>
            <select
              value={newContactCategory}
              onChange={(e) => setNewContactCategory(e.target.value as BrfContactCategory)}
              className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
            >
              {(Object.keys(BRF_CONTACT_CATEGORY_LABELS) as BrfContactCategory[]).map((c) => (
                <option key={c} value={c}>
                  {BRF_CONTACT_CATEGORY_LABELS[c]}
                </option>
              ))}
            </select>
          </div>
          {newContactCategory === "BOARD_ROLE" && (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Roll</label>
              <select
                value={newContactRole}
                onChange={(e) => setNewContactRole(e.target.value as BoardRole)}
                className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
              >
                {BOARD_ROLE_OPTIONS.map((r) => (
                  <option key={r} value={r}>
                    {BOARD_ROLE_LABELS[r]}
                  </option>
                ))}
              </select>
            </div>
          )}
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
          {newContactCategory === "MANAGING_AGENT" && (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Kontaktperson</label>
              <input
                value={newContactPersonName}
                onChange={(e) => setNewContactPersonName(e.target.value)}
                className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
              />
            </div>
          )}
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
          {!hideBoard && (<>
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
                  onApply={handleApplyMember}
                  searchHint={searchHint}
                  onContactAdded={() => setRefreshToken((t) => t + 1)}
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

          {boardRoleContacts.length > 0 && (
            <div className="mb-4">
              <p className="mb-1 text-xs font-medium text-slate-600">Rollbaserade styrelsekontakter</p>
              <ul className="divide-y divide-slate-100 border-t border-slate-100">
                {boardRoleContacts.map((contact) => (
                  <ContactRow
                    key={contact.id}
                    contact={contact}
                    busyId={busyId}
                    editingId={editingContactId}
                    editDraft={editContactDraft}
                    setEditDraft={setEditContactDraft}
                    onStartEdit={startEditContact}
                    onCancelEdit={() => setEditingContactId(null)}
                    onSaveEdit={saveEditContact}
                    onAction={handleContactAction}
                    onApply={handleApplyContact}
                  />
                ))}
              </ul>
            </div>
          )}

          <div className="mb-4 rounded-lg border border-slate-200 bg-slate-50 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-slate-600">
                Jämför aktuell styrelse mot en tidigare importerad årsredovisning - ändrar inget, bara en rapport.
              </p>
              <button
                onClick={handleCompareToAnnualReport}
                disabled={comparingLoading}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {comparingLoading ? "Jämför…" : "Jämför mot årsredovisning"}
              </button>
            </div>
            {compositionComparison?.comparison && compositionComparison.reportingYear !== null && (
              <div className="mt-2 rounded-md bg-white p-2 text-xs text-slate-700">
                {compositionComparison.comparison.chairOutcome === "NEW_CHAIR" && (
                  <p>
                    Styrelsen verkar ha förändrats sedan årsredovisningen {compositionComparison.reportingYear} - ordföranden är inte
                    samma person.
                  </p>
                )}
                {compositionComparison.comparison.chairOutcome === "SAME_CHAIR" && (
                  <p>Samma ordförande som i årsredovisningen {compositionComparison.reportingYear}.</p>
                )}
                {compositionComparison.comparison.memberSetOutcome === "PARTIAL_OVERLAP" && (
                  <p className="mt-0.5 text-slate-500">
                    {compositionComparison.comparison.overlapCount} av {compositionComparison.comparison.historicalCount} personer
                    från årsredovisningen {compositionComparison.reportingYear} återfinns i den aktuella styrelsen - styrelsen har
                    delvis förändrats.
                  </p>
                )}
                {compositionComparison.comparison.memberSetOutcome === "NO_OVERLAP" && (
                  <p className="mt-0.5 text-slate-500">
                    Ingen person från årsredovisningen {compositionComparison.reportingYear} återfinns i den aktuella styrelsen.
                  </p>
                )}
                {compositionComparison.comparison.memberSetOutcome === "SAME_MEMBER_SET" && (
                  <p className="mt-0.5 text-slate-500">Samma styrelsesammansättning som i årsredovisningen.</p>
                )}
                <p className="mt-1 text-[11px] text-slate-400">
                  En jämförelse, inget ställningstagande om vilken källa som är korrekt.
                </p>
              </div>
            )}
            {comparison && comparison.reportingYear !== null && (
              <div className="mt-2">
                <p className="mb-1 text-[11px] text-slate-500">Årsredovisning {comparison.reportingYear}:</p>
                {comparison.comparisons.length === 0 && (
                  <p className="text-xs text-slate-400">Ingen styrelsemedlem registrerad för det året.</p>
                )}
                <ul className="space-y-1">
                  {comparison.comparisons.map((entry) => (
                    <li key={entry.historicalMemberId} className="text-xs text-slate-700">
                      <span className="font-medium">{entry.name}</span> ({BOARD_ROLE_LABELS[entry.historicalRole]}
                      {comparison.reportingYear ? ` ${comparison.reportingYear}` : ""}) -{" "}
                      {entry.outcome === "SAME_PERSON_FOUND_CURRENT" && (
                        <span className="text-emerald-700">
                          återfunnen som {BOARD_ROLE_LABELS[entry.currentMatches[0]?.role ?? entry.historicalRole]} i aktuell styrelse
                        </span>
                      )}
                      {entry.outcome === "NOT_FOUND_CURRENT" && (
                        <span className="text-slate-500">inte återfunnen i kända aktuella källor (vet inte om personen lämnat)</span>
                      )}
                      {entry.outcome === "AMBIGUOUS" && (
                        <span className="text-amber-700">återfunnen men med flera olika roller i aktuell styrelse - oklart</span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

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
                      onApply={handleApplyMember}
                    />
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className="mb-2 mt-4 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">Styrelse enligt årsredovisning</h3>
            {annualReportDocuments.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {annualReportDocuments.map((doc) => (
                  <button
                    key={doc.id}
                    onClick={() => handleRunExtraction(doc.id)}
                    disabled={extractingDocumentId === doc.id}
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {extractingDocumentId === doc.id
                      ? "Kör…"
                      : `Kör styrelseextraktion${doc.fiscalYear ? ` (${doc.fiscalYear})` : ""}`}
                  </button>
                ))}
              </div>
            )}
          </div>
          {documentGroups.length === 0 && (
            <p className="mb-4 text-xs text-slate-400">
              Ingen styrelseinformation från årsredovisning ännu.
              {annualReportDocuments.length === 0 && " Ingen textextraherad årsredovisning finns registrerad för denna BRF."}
            </p>
          )}
          {documentGroups.map((group) => (
            <div key={group.year ?? "okänt"} className="mb-4">
              <p className="mb-1 text-xs font-medium text-slate-600">
                Styrelse enligt årsredovisning {group.year ?? "(år okänt)"}
              </p>
              <ul className="divide-y divide-slate-100 border-t border-slate-100">
                {group.members.map((member) => (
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
                    onApply={handleApplyMember}
                  />
                ))}
              </ul>
            </div>
          ))}

          </>)}
          {hideBoard && (<>
          <h3 className="mb-2 mt-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Personer</h3>
          <p className="mb-2 text-[11px] text-slate-400">
            Styrelsepersoner grupperade per person, oavsett hur många årsredovisningar/källor de förekommer i. Historiska styrelseposter är åtkomliga men inte raderade.
          </p>
          {personContacts.length === 0 && (
            <p className="mb-4 text-xs text-slate-400">Ingen styrelseperson registrerad ännu.</p>
          )}
          {personContacts.length > 0 && (
            <ul className="mb-4 divide-y divide-slate-100">
              {personContacts.map((person) => (
                <PersonContactCard
                  key={person.personKey}
                  person={person}
                  historicalRows={boardMembers.filter(
                    (m) => person.boardMemberIds.includes(m.id) && m.id !== person.currentBoardMemberId,
                  )}
                  searchHint={searchHint}
                />
              ))}
            </ul>
          )}
          </>)}
          {!hideContacts && (<>
          <h3 className="mb-2 mt-4 text-xs font-semibold uppercase tracking-wide text-slate-400">Föreningskontakt</h3>
          <p className="mb-2 text-[11px] text-slate-400">
            Crawlade kontaktuppgifter - hålls separat från BRF-Portalens egen e-post och skriver den aldrig över.
          </p>
          {brfGeneralContacts.length === 0 && (
            <p className="mb-4 text-xs text-slate-400">Ingen BRF-gemensam kontaktuppgift registrerad ännu.</p>
          )}
          {brfGeneralContacts.length > 0 && (
            <ul className="mb-4 divide-y divide-slate-100">
              {brfGeneralContacts.map((contact) => (
                <ContactRow
                  key={contact.id}
                  contact={contact}
                  busyId={busyId}
                  editingId={editingContactId}
                  editDraft={editContactDraft}
                  setEditDraft={setEditContactDraft}
                  onStartEdit={startEditContact}
                  onCancelEdit={() => setEditingContactId(null)}
                  onSaveEdit={saveEditContact}
                  onAction={handleContactAction}
                  onApply={handleApplyContact}
                />
              ))}
            </ul>
          )}

          <h3 className="mb-2 mt-4 text-xs font-semibold uppercase tracking-wide text-slate-400">Förvaltare</h3>
          <p className="mb-2 text-[11px] text-slate-400">
            Förvaltarens kontaktuppgifter - visas ALDRIG som en del av styrelsen.
          </p>
          {managingAgentContacts.length === 0 && (
            <p className="text-xs text-slate-400">Ingen förvaltarkontakt registrerad ännu.</p>
          )}
          {managingAgentContacts.length > 0 && (
            <ul className="divide-y divide-slate-100">
              {managingAgentContacts.map((contact) => (
                <ContactRow
                  key={contact.id}
                  contact={contact}
                  busyId={busyId}
                  editingId={editingContactId}
                  editDraft={editContactDraft}
                  setEditDraft={setEditContactDraft}
                  onStartEdit={startEditContact}
                  onCancelEdit={() => setEditingContactId(null)}
                  onSaveEdit={saveEditContact}
                  onAction={handleContactAction}
                  onApply={handleApplyContact}
                />
              ))}
            </ul>
          )}
          </>)}
        </>
      )}
    </section>
  );
}
