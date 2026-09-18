"use client";

import Link from "next/link";
import { Fragment, useEffect, useMemo, useState } from "react";
import {
  ApiError,
  PHYSICAL_IDENTITY_EXCEPTION_REASON_LABELS,
  PhysicalIdentityExceptionListItem,
  PhysicalIdentityExceptionOutcome,
  fetchPhysicalIdentityExceptions,
  PHYSICAL_IDENTITY_REVIEW_CLASSIFICATION_LABELS,
  PHYSICAL_IDENTITY_REVIEW_STATUS_LABELS,
  PHYSICAL_IDENTITY_REVIEW_VERIFICATION_MODE_LABELS,
  PhysicalIdentityReviewClassification,
  PhysicalIdentityReviewListItem,
  PhysicalIdentityReviewStatus,
  fetchPhysicalIdentityReviews,
  ADDRESS_SOURCE_CONFLICT_STATUS_LABELS,
  AddressSourceConflictReviewListItem,
  AddressSourceConflictStatus,
  fetchAddressSourceConflictReviews,
  useBrfSourceAddressForConflict,
  useBolagsverketSourceAddressForConflict,
  keepUnresolvedForConflict,
} from "@/lib/api";

/**
 * BRF-129 STEG 6 / BRF-133 STEG 9 — granskningskö för fysisk identitet.
 * Samma mönster som `/bolagsverket-review` (BRF-116-principen: denna sida är
 * arbetsytan över MÅNGA föreningar, READ-ONLY - klick på en BRF öppnar
 * `/brf/[id]`, som är arbetsytan för EN förening och där det faktiska
 * granskningsbeslutet fattas).
 *
 * Sidan rymmer sedan BRF-133 TVÅ, medvetet ÅTSKILDA underytor under SAMMA
 * toppnivånavigation (STEG 9: "Skapa inte ny toppnivånavigation om
 * befintlig arbetskö passar bättre") - de två har olika datamodeller
 * (en lookup-rad kontra en fullständig aktuell/föreslagen identitet) och
 * skulle bli förvirrande i en enda tabell.
 */
type TopTab = "DESIGNATION_EXCEPTIONS" | "REVERIFICATION_REVIEWS" | "ADDRESS_SOURCE_CONFLICTS";

export default function PhysicalIdentityReviewPage() {
  const [topTab, setTopTab] = useState<TopTab>("REVERIFICATION_REVIEWS");

  return (
    <div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8">
      <Link href="/" className="mb-4 inline-block text-sm text-blue-600 hover:underline">
        ← Tillbaka till översikt
      </Link>

      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Fysisk identitet - granskning</h1>
        <p className="mt-1 max-w-3xl text-sm text-slate-500">
          Ingen automatisk lösning görs här - klicka på en förening för att granska underlaget och fatta ett beslut
          på dess egen sida.
        </p>
      </header>

      <div className="mb-6 flex flex-wrap gap-2 border-b border-slate-200 pb-2">
        <button
          onClick={() => setTopTab("REVERIFICATION_REVIEWS")}
          className={`rounded-lg px-3 py-1.5 text-sm font-medium ${
            topTab === "REVERIFICATION_REVIEWS" ? "bg-blue-600 text-white" : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
          }`}
        >
          Blockerade omverifieringar
        </button>
        <button
          onClick={() => setTopTab("DESIGNATION_EXCEPTIONS")}
          className={`rounded-lg px-3 py-1.5 text-sm font-medium ${
            topTab === "DESIGNATION_EXCEPTIONS" ? "bg-blue-600 text-white" : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
          }`}
        >
          Fastighetsbeteckning-undantag
        </button>
        <button
          onClick={() => setTopTab("ADDRESS_SOURCE_CONFLICTS")}
          className={`rounded-lg px-3 py-1.5 text-sm font-medium ${
            topTab === "ADDRESS_SOURCE_CONFLICTS" ? "bg-blue-600 text-white" : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
          }`}
        >
          Adresskällkonflikter
        </button>
      </div>

      {topTab === "REVERIFICATION_REVIEWS" && <ReverificationReviewSection />}
      {topTab === "DESIGNATION_EXCEPTIONS" && <DesignationExceptionsSection />}
      {topTab === "ADDRESS_SOURCE_CONFLICTS" && <AddressSourceConflictSection />}
    </div>
  );
}

/**
 * BRF-133 — nya, blockerade STRUCTURAL_CHANGE/IDENTITY_CONFLICT-fynd från
 * BRF-131/132s reverification-runners.
 */
type ReverificationFilterTab = "OPEN" | "STRUCTURAL_CHANGE" | "IDENTITY_CONFLICT" | "RESOLVED" | "ALL";

const REVERIFICATION_FILTER_TABS: { key: ReverificationFilterTab; label: string }[] = [
  { key: "OPEN", label: "Behöver granskas" },
  { key: "STRUCTURAL_CHANGE", label: "Strukturella förändringar" },
  { key: "IDENTITY_CONFLICT", label: "Identitetskonflikter" },
  { key: "RESOLVED", label: "Beslutade" },
  { key: "ALL", label: "Alla" },
];

const REVIEW_STATUS_STYLES: Record<PhysicalIdentityReviewStatus, string> = {
  OPEN: "bg-amber-100 text-amber-700",
  APPROVED: "bg-emerald-100 text-emerald-700",
  REJECTED: "bg-slate-100 text-slate-600",
  STALE: "bg-red-100 text-red-700",
  SUPERSEDED: "bg-slate-100 text-slate-400",
};

const REVIEW_CLASSIFICATION_STYLES: Record<PhysicalIdentityReviewClassification, string> = {
  STRUCTURAL_CHANGE: "bg-amber-100 text-amber-700",
  IDENTITY_CONFLICT: "bg-red-100 text-red-700",
};

function matchesReverificationTab(item: PhysicalIdentityReviewListItem, tab: ReverificationFilterTab): boolean {
  switch (tab) {
    case "OPEN":
      return item.status === "OPEN";
    case "STRUCTURAL_CHANGE":
      return item.classification === "STRUCTURAL_CHANGE";
    case "IDENTITY_CONFLICT":
      return item.classification === "IDENTITY_CONFLICT";
    case "RESOLVED":
      return item.status !== "OPEN";
    case "ALL":
      return true;
  }
}

function formatDateTime(value: string): string {
  return new Date(value).toLocaleString("sv-SE");
}

function ReverificationReviewSection() {
  const [items, setItems] = useState<PhysicalIdentityReviewListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<ReverificationFilterTab>("OPEN");

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const data = await fetchPhysicalIdentityReviews({ pageSize: 200 });
        if (!cancelled) setItems(data.items);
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
  }, []);

  const counts = useMemo(() => {
    const c = {} as Record<ReverificationFilterTab, number>;
    for (const t of REVERIFICATION_FILTER_TABS) c[t.key] = items.filter((i) => matchesReverificationTab(i, t.key)).length;
    return c;
  }, [items]);

  // BRF-139 STEG 10: API-ordningen är nyast-först (bra för "Beslutade"/"Alla"
  // - senaste besluten överst). Att ARBETA IGENOM en kö går bäst äldst-först
  // (undvik att äldre fall svälts av kontinuerligt nytillkomna) - gäller bara
  // OPEN-fliken, som är den faktiska arbetskön.
  const filtered = items.filter((i) => matchesReverificationTab(i, tab));
  const visible =
    tab === "OPEN"
      ? [...filtered].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
      : filtered;

  return (
    <div>
      <p className="mb-4 max-w-3xl text-sm text-slate-500">
        Fynd från de kontrollerade omverifieringarna (BRF-131 adressbaserad, BRF-132 registerenhetsbaserad) som
        aldrig auto-appliceras - en strukturell förändring (fastigheter/byggnader har tillkommit, försvunnit eller
        ändrats) eller en identitetskonflikt (den nya verifieringen motsäger den nuvarande identiteten).
      </p>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        {REVERIFICATION_FILTER_TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`rounded-lg px-3 py-1.5 text-sm font-medium ${
              tab === t.key ? "bg-blue-600 text-white" : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            {t.label} ({counts[t.key] ?? 0})
          </button>
        ))}
      </div>

      {loading && <p className="text-sm text-slate-500">Laddar…</p>}
      {error && <p className="text-sm text-red-600">{error}</p>}

      {!loading && !error && (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-3 py-2 font-medium">BRF</th>
                <th className="px-3 py-2 font-medium">Kommun</th>
                <th className="px-3 py-2 font-medium">Verifieringsväg</th>
                <th className="px-3 py-2 font-medium">Typ</th>
                <th className="px-3 py-2 font-medium">Skapad</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Sammanfattning</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visible.map((item) => (
                <tr key={item.id} className="hover:bg-slate-50">
                  <td className="px-3 py-2 font-medium text-slate-900">
                    <Link href={`/brf/${item.brfId}#sektion-fysisk-identitet`} className="text-blue-700 hover:underline">
                      {item.brfName}
                    </Link>
                  </td>
                  <td className="px-3 py-2 text-slate-600">{item.municipality ?? "–"}</td>
                  <td className="px-3 py-2 text-slate-600">{PHYSICAL_IDENTITY_REVIEW_VERIFICATION_MODE_LABELS[item.verificationMode]}</td>
                  <td className="px-3 py-2">
                    <span
                      className={`inline-block whitespace-nowrap rounded-full px-1.5 py-0.5 text-[11px] font-medium ${REVIEW_CLASSIFICATION_STYLES[item.classification]}`}
                    >
                      {PHYSICAL_IDENTITY_REVIEW_CLASSIFICATION_LABELS[item.classification]}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-slate-600">{formatDateTime(item.createdAt)}</td>
                  <td className="px-3 py-2">
                    <span
                      className={`inline-block whitespace-nowrap rounded-full px-1.5 py-0.5 text-[11px] font-medium ${REVIEW_STATUS_STYLES[item.status]}`}
                    >
                      {PHYSICAL_IDENTITY_REVIEW_STATUS_LABELS[item.status]}
                    </span>
                  </td>
                  <td className="max-w-md truncate px-3 py-2 text-slate-600" title={item.reason}>
                    {item.reason}
                  </td>
                </tr>
              ))}
              {visible.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-3 py-6 text-center text-sm text-slate-400">
                    Inga blockerade omverifieringar i denna kategori just nu.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/**
 * BRF-129 STEG 6 — oförändrad, flyttad hit oförändrad från den tidigare
 * fristående sidan.
 */
type DesignationFilterTab = "OPEN" | "ALL" | "AMBIGUOUS" | "NO_MATCH" | "CONFLICT" | "RESOLVED";

const DESIGNATION_FILTER_TABS: { key: DesignationFilterTab; label: string }[] = [
  { key: "OPEN", label: "Väntar på beslut" },
  { key: "AMBIGUOUS", label: "Flera Lantmäteriet-träffar" },
  { key: "NO_MATCH", label: "Ingen träff" },
  { key: "CONFLICT", label: "Konflikt" },
  { key: "RESOLVED", label: "Granskade" },
  { key: "ALL", label: "Alla" },
];

function matchesDesignationTab(item: PhysicalIdentityExceptionListItem, tab: DesignationFilterTab): boolean {
  switch (tab) {
    case "OPEN":
      return item.isOpen;
    case "ALL":
      return true;
    case "AMBIGUOUS":
      return item.outcome === "AMBIGUOUS";
    case "NO_MATCH":
      return item.outcome === "NO_MATCH";
    case "CONFLICT":
      return item.outcome === "CONFLICT";
    case "RESOLVED":
      return !item.isOpen;
  }
}

const DESIGNATION_OUTCOME_LABELS: Record<PhysicalIdentityExceptionOutcome, string> = {
  AMBIGUOUS: "Flera träffar",
  NO_MATCH: "Ingen träff",
  CONFLICT: "Konflikt",
  MUNICIPALITY_MISMATCH: "Fel kommun",
  PARSE_FAILED: "Kunde inte tolkas",
  SOURCE_INVALID: "Ogiltig källa",
  ERROR: "Tekniskt fel",
};

const DESIGNATION_OUTCOME_STYLES: Record<PhysicalIdentityExceptionOutcome, string> = {
  AMBIGUOUS: "bg-amber-100 text-amber-700",
  NO_MATCH: "bg-slate-100 text-slate-600",
  CONFLICT: "bg-red-100 text-red-700",
  MUNICIPALITY_MISMATCH: "bg-amber-100 text-amber-700",
  PARSE_FAILED: "bg-slate-100 text-slate-500",
  SOURCE_INVALID: "bg-slate-100 text-slate-500",
  ERROR: "bg-red-100 text-red-700",
};

function DesignationOutcomeBadge({ outcome }: { outcome: PhysicalIdentityExceptionOutcome }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded-full px-1.5 py-0.5 text-[11px] font-medium ${DESIGNATION_OUTCOME_STYLES[outcome]}`}>
      {DESIGNATION_OUTCOME_LABELS[outcome]}
    </span>
  );
}

function formatDate(value: string): string {
  return new Date(value).toLocaleDateString("sv-SE");
}

function DesignationExceptionsSection() {
  const [items, setItems] = useState<PhysicalIdentityExceptionListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<DesignationFilterTab>("OPEN");

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const data = await fetchPhysicalIdentityExceptions();
        if (!cancelled) setItems(data);
      } catch (err) {
        if (!cancelled) setError(err instanceof ApiError ? err.message : "Kunde inte hämta undantagslistan.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, []);

  const counts = useMemo(() => {
    const c = {} as Record<DesignationFilterTab, number>;
    for (const t of DESIGNATION_FILTER_TABS) c[t.key] = items.filter((i) => matchesDesignationTab(i, t.key)).length;
    return c;
  }, [items]);

  const visible = items.filter((i) => matchesDesignationTab(i, tab));

  return (
    <div>
      <p className="mb-4 max-w-3xl text-sm text-slate-500">
        Fastighetsbeteckningar som den automatiska Lantmäteriet-uppslagningen inte kunde avgöra säkert (flera
        träffar, ingen träff, eller en konflikt med en annan förening).
      </p>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        {DESIGNATION_FILTER_TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`rounded-lg px-3 py-1.5 text-sm font-medium ${
              tab === t.key ? "bg-blue-600 text-white" : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            {t.label} ({counts[t.key]})
          </button>
        ))}
      </div>

      {loading && <p className="text-sm text-slate-500">Laddar…</p>}
      {error && <p className="text-sm text-red-600">{error}</p>}

      {!loading && !error && (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-3 py-2 font-medium">BRF</th>
                <th className="px-3 py-2 font-medium">Org.nummer</th>
                <th className="px-3 py-2 font-medium">Fastighetsbeteckning</th>
                <th className="px-3 py-2 font-medium">Utfall</th>
                <th className="px-3 py-2 font-medium">Trolig orsak</th>
                <th className="px-3 py-2 font-medium">Fysisk identitet</th>
                <th className="px-3 py-2 font-medium">Senast uppslagen</th>
                <th className="px-3 py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visible.map((item) => (
                <tr key={`${item.brfId}::${item.normalizedDesignation}`} className="hover:bg-slate-50">
                  <td className="px-3 py-2 font-medium text-slate-900">
                    <Link href={`/brf/${item.brfId}`} className="text-blue-700 hover:underline">
                      {item.brfName}
                    </Link>
                  </td>
                  <td className="px-3 py-2 text-slate-600">{item.organisationNumber ?? "–"}</td>
                  <td className="px-3 py-2 text-slate-600">{item.normalizedDesignation}</td>
                  <td className="px-3 py-2">
                    <DesignationOutcomeBadge outcome={item.outcome} />
                  </td>
                  <td className="px-3 py-2 text-slate-600">{PHYSICAL_IDENTITY_EXCEPTION_REASON_LABELS[item.suggestedReason]}</td>
                  <td className="px-3 py-2 text-slate-600">{item.currentPhysicalIdentityStatus}</td>
                  <td className="px-3 py-2 text-slate-600">{formatDate(item.lookedUpAt)}</td>
                  <td className="px-3 py-2">
                    {item.isOpen ? (
                      <span className="inline-block rounded-full bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-700">
                        Väntar
                      </span>
                    ) : (
                      <span className="inline-block rounded-full bg-emerald-100 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700">
                        Granskad
                      </span>
                    )}
                  </td>
                </tr>
              ))}
              {visible.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-3 py-6 text-center text-sm text-slate-400">
                    Inga undantag i denna kategori just nu.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/**
 * BRF-145 — adresskällkonflikter (BRF-postens korrespondensadress vs
 * Bolagsverkets senaste snapshot) hos BRF:er som ANNARS saknar en fysisk
 * identitet helt. Samma sida/tab-mönster som BRF-133/BRF-129 ovan (STEG 9:
 * ingen ny toppnivånavigation). Besluten (Använd BRF-adress/Använd
 * Bolagsverkets adress/Behåll olöst) betyder ENDAST att en adress får
 * användas som fysisk kandidat i ett senare steg (BRF-146) - INGET beslut
 * här sätter VERIFIED eller skriver fysisk identitet.
 */
type AddressSourceConflictFilterTab = "OPEN" | "RESOLVED" | "STALE" | "ALL";

const ADDRESS_SOURCE_CONFLICT_FILTER_TABS: { key: AddressSourceConflictFilterTab; label: string }[] = [
  { key: "OPEN", label: "Väntar på beslut" },
  { key: "RESOLVED", label: "Beslutade" },
  { key: "STALE", label: "Inaktuella" },
  { key: "ALL", label: "Alla" },
];

const ADDRESS_SOURCE_CONFLICT_STATUS_STYLES: Record<AddressSourceConflictStatus, string> = {
  OPEN: "bg-amber-100 text-amber-700",
  RESOLVED: "bg-emerald-100 text-emerald-700",
  STALE: "bg-red-100 text-red-700",
  SUPERSEDED: "bg-slate-100 text-slate-400",
};

function matchesAddressSourceConflictTab(item: AddressSourceConflictReviewListItem, tab: AddressSourceConflictFilterTab): boolean {
  switch (tab) {
    case "OPEN":
      return item.status === "OPEN";
    case "RESOLVED":
      return item.status === "RESOLVED";
    case "STALE":
      return item.status === "STALE" || item.status === "SUPERSEDED";
    case "ALL":
      return true;
  }
}

function formatAdministrativeAddress(a: AddressSourceConflictReviewListItem["brfSourceAddress"]): string {
  const parts = [a.careOf, a.street, [a.postalCode, a.postalCity].filter(Boolean).join(" ")].filter((p) => p && p.trim().length > 0);
  return parts.length > 0 ? parts.join(", ") : "–";
}

type AddressSourceConflictAction = (
  id: string,
  input: { reviewVersion: string; decisionNote: string },
) => Promise<AddressSourceConflictReviewListItem>;

function AddressSourceConflictSection() {
  const [items, setItems] = useState<AddressSourceConflictReviewListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<AddressSourceConflictFilterTab>("OPEN");
  const [actionError, setActionError] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  // BRF-145 — inline beslutsformulär (textarea + bekräfta/avbryt), samma
  // etablerade mönster som `PhysicalIdentityReviewPanel.tsx` - ALDRIG
  // `window.prompt()` (används inte någon annanstans i kodbasen, blockerar
  // huvudtråden och kan inte automationstestas säkert).
  const [expanded, setExpanded] = useState<{ itemId: string; action: AddressSourceConflictAction; label: string } | null>(null);
  const [decisionNote, setDecisionNote] = useState("");

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchAddressSourceConflictReviews({ pageSize: 200 });
      setItems(data.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Kunde inte hämta adresskällkonflikter.");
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
  }, []);

  const counts = useMemo(() => {
    const c = {} as Record<AddressSourceConflictFilterTab, number>;
    for (const t of ADDRESS_SOURCE_CONFLICT_FILTER_TABS) c[t.key] = items.filter((i) => matchesAddressSourceConflictTab(i, t.key)).length;
    return c;
  }, [items]);

  const visible = items.filter((i) => matchesAddressSourceConflictTab(i, tab));

  function openDecisionForm(itemId: string, action: AddressSourceConflictAction, label: string) {
    setActionError(null);
    setDecisionNote("");
    setExpanded({ itemId, action, label });
  }

  async function confirmDecision(item: AddressSourceConflictReviewListItem) {
    if (!expanded || !decisionNote.trim()) return;
    setActionError(null);
    setPendingId(item.id);
    try {
      await expanded.action(item.id, { reviewVersion: item.reviewVersion, decisionNote });
      setExpanded(null);
      await load();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : "Beslutet kunde inte sparas - underlaget kan ha ändrats, ladda om och försök igen.");
    } finally {
      setPendingId(null);
    }
  }

  return (
    <div>
      <p className="mb-4 max-w-3xl text-sm text-slate-500">
        Föreningar där BRF-postens och Bolagsverkets adressuppgifter genuint skiljer sig (efter att skillnader som
        enbart beror på postnummer/ort redan tolererats automatiskt) - ingen fysisk identitet finns ännu för dessa
        föreningar. Ett beslut här innebär ENDAST att en adress godkänns som fysisk kandidat för ett senare,
        separat kontrollsteg mot Lantmäteriet - inget beslut sätter en förening som verifierad.
      </p>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        {ADDRESS_SOURCE_CONFLICT_FILTER_TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`rounded-lg px-3 py-1.5 text-sm font-medium ${
              tab === t.key ? "bg-blue-600 text-white" : "border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            {t.label} ({counts[t.key] ?? 0})
          </button>
        ))}
      </div>

      {loading && <p className="text-sm text-slate-500">Laddar…</p>}
      {error && <p className="text-sm text-red-600">{error}</p>}
      {actionError && <p className="mb-3 text-sm text-red-600">{actionError}</p>}

      {!loading && !error && (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-3 py-2 font-medium">BRF</th>
                <th className="px-3 py-2 font-medium">Kommun</th>
                <th className="px-3 py-2 font-medium">BRF-postens adress</th>
                <th className="px-3 py-2 font-medium">Bolagsverkets adress</th>
                <th className="px-3 py-2 font-medium">Konflikt</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Åtgärd</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visible.map((item) => (
                <Fragment key={item.id}>
                  <tr className="hover:bg-slate-50">
                    <td className="px-3 py-2 font-medium text-slate-900">
                      <Link href={`/brf/${item.brfId}`} className="text-blue-700 hover:underline">
                        {item.brfName}
                      </Link>
                    </td>
                    <td className="px-3 py-2 text-slate-600">{item.municipality ?? "–"}</td>
                    <td className="px-3 py-2 text-slate-600">{formatAdministrativeAddress(item.brfSourceAddress)}</td>
                    <td className="px-3 py-2 text-slate-600">{formatAdministrativeAddress(item.bolagsverketSourceAddress)}</td>
                    <td className="max-w-xs truncate px-3 py-2 text-slate-600" title={item.conflictReason}>
                      {item.conflictReason}
                    </td>
                    <td className="px-3 py-2">
                      <span
                        className={`inline-block whitespace-nowrap rounded-full px-1.5 py-0.5 text-[11px] font-medium ${ADDRESS_SOURCE_CONFLICT_STATUS_STYLES[item.status]}`}
                        title={item.decision ? ADDRESS_SOURCE_CONFLICT_STATUS_LABELS[item.status] + ": " + item.decision : undefined}
                      >
                        {ADDRESS_SOURCE_CONFLICT_STATUS_LABELS[item.status]}
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      {item.status === "OPEN" ? (
                        <div className="flex flex-wrap gap-1">
                          <button
                            disabled={pendingId === item.id}
                            onClick={() => openDecisionForm(item.id, useBrfSourceAddressForConflict, "Använd BRF-postens adress")}
                            className="rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                          >
                            Använd BRF-adress
                          </button>
                          <button
                            disabled={pendingId === item.id}
                            onClick={() =>
                              openDecisionForm(item.id, useBolagsverketSourceAddressForConflict, "Använd Bolagsverkets adress")
                            }
                            className="rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                          >
                            Använd Bolagsverket-adress
                          </button>
                          <button
                            disabled={pendingId === item.id}
                            onClick={() => openDecisionForm(item.id, keepUnresolvedForConflict, "Behåll olöst")}
                            className="rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                          >
                            Behåll olöst
                          </button>
                        </div>
                      ) : (
                        <span className="text-[11px] text-slate-400">{item.decisionNote ?? "–"}</span>
                      )}
                    </td>
                  </tr>
                  {expanded?.itemId === item.id && (
                    <tr className="bg-slate-50">
                      <td colSpan={7} className="px-3 py-3">
                        <div className="max-w-xl space-y-2">
                          <p className="text-xs font-medium text-slate-700">Beslut: {expanded.label}</p>
                          <textarea
                            autoFocus
                            placeholder="Motivering (krävs)"
                            value={decisionNote}
                            onChange={(e) => setDecisionNote(e.target.value)}
                            rows={2}
                            className="w-full rounded-md border border-slate-300 px-2 py-1 text-xs"
                          />
                          {actionError && <p className="text-xs text-red-600">{actionError}</p>}
                          <div className="flex gap-2">
                            <button
                              type="button"
                              disabled={pendingId === item.id || !decisionNote.trim()}
                              onClick={() => confirmDecision(item)}
                              className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                            >
                              {pendingId === item.id ? "Sparar…" : "Bekräfta"}
                            </button>
                            <button
                              type="button"
                              disabled={pendingId === item.id}
                              onClick={() => setExpanded(null)}
                              className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                            >
                              Avbryt
                            </button>
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
              {visible.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-3 py-6 text-center text-sm text-slate-400">
                    Inga adresskällkonflikter i denna kategori just nu.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
