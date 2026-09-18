"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import {
  ADDRESS_DIFFERENCE_EXPLANATION_LABELS,
  ApiError,
  BrfCheckStatusItem,
  fetchBolagsverketCheckStatus,
} from "@/lib/api";

/**
 * BRF-005D: filterflikar bytta från det grova outcome-baserade schemat
 * (BRF-005B) till fältspecifik klassificering. "Namn skiljer sig" och
 * "c/o skiljer sig" är INTE i sig ett datakvalitetsproblem (name är
 * DIFFERENT för i princip alla BRF:er) - de är filtrerbara men flaggas inte
 * som brådskande. "Adress skiljer sig" prioriteras högst av de "mjuka"
 * kategorierna.
 */
type FilterTab = "ALL" | "ADDRESS" | "NAME" | "CARE_OF" | "IDENTITY_CONFLICT" | "CHECK_ERROR";

const FILTER_TABS: { key: FilterTab; label: string }[] = [
  { key: "ALL", label: "Alla" },
  { key: "ADDRESS", label: "Adress skiljer sig" },
  { key: "NAME", label: "Namn skiljer sig" },
  { key: "CARE_OF", label: "c/o skiljer sig" },
  { key: "IDENTITY_CONFLICT", label: "Identitetskonflikt" },
  { key: "CHECK_ERROR", label: "Kontrollfel" },
];

function matchesTab(item: BrfCheckStatusItem, tab: FilterTab): boolean {
  switch (tab) {
    case "ALL":
      return true;
    case "ADDRESS":
      return item.addressDifferentCount > 0;
    case "NAME":
      return item.nameDifferent;
    case "CARE_OF":
      return item.careOfDifferent;
    case "IDENTITY_CONFLICT":
      return item.outcome === "IDENTITY_CONFLICT";
    case "CHECK_ERROR":
      return item.outcome === "CHECK_ERROR";
  }
}

/** Ett enda sammanfattande märke per rad - samma prioritetsordning som backend (se bolagsverket-review-queue.service.ts). */
function primaryBadge(item: BrfCheckStatusItem): { label: string; style: string } {
  if (item.outcome === null) return { label: "Aldrig kontrollerad", style: "bg-slate-100 text-slate-400" };
  if (item.outcome === "IDENTITY_CONFLICT") return { label: "Identitetskonflikt", style: "bg-red-100 text-red-700" };
  if (item.outcome === "CHECK_ERROR") return { label: "Kontrollfel", style: "bg-red-100 text-red-700" };
  if (item.addressDifferentCount > 0) return { label: "Adress skiljer sig", style: "bg-amber-100 text-amber-700" };
  if (item.careOfDifferent) return { label: "c/o skiljer sig", style: "bg-blue-100 text-blue-700" };
  if (item.nameDifferent) return { label: "Namn skiljer sig", style: "bg-slate-100 text-slate-600" };
  return { label: "Inga avvikelser", style: "bg-emerald-100 text-emerald-700" };
}

function formatDate(value: string | null): string {
  if (!value) return "–";
  return new Date(value).toLocaleDateString("sv-SE");
}

function PrimaryBadge({ item }: { item: BrfCheckStatusItem }) {
  const { label, style } = primaryBadge(item);
  return <span className={`inline-block whitespace-nowrap rounded-full px-1.5 py-0.5 text-[11px] font-medium ${style}`}>{label}</span>;
}

function YesNo({ value }: { value: boolean }) {
  return value ? (
    <span className="inline-block rounded-full bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">Skiljer sig</span>
  ) : (
    <span className="text-slate-300">–</span>
  );
}

/**
 * Granskningskö för Bolagsverket-kontroller. READ-ONLY - listar bara.
 * Klick på en BRF öppnar den befintliga BRF-sidan, där dialogen "Jämför med
 * Bolagsverket" kan användas för detaljerad jämförelse och eventuell manuell
 * kopiering av ett enskilt fält.
 */
export default function BolagsverketReviewPage() {
  const [items, setItems] = useState<BrfCheckStatusItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<FilterTab>("ADDRESS");

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const data = await fetchBolagsverketCheckStatus();
        if (!cancelled) setItems(data);
      } catch (err) {
        if (!cancelled) setError(err instanceof ApiError ? err.message : "Kunde inte hämta kontrollstatus.");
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
    const c = {} as Record<FilterTab, number>;
    for (const t of FILTER_TABS) {
      c[t.key] = items.filter((i) => matchesTab(i, t.key)).length;
    }
    return c;
  }, [items]);

  const visible = items.filter((i) => matchesTab(i, tab));

  return (
    <div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8">
      <Link href="/" className="mb-4 inline-block text-sm text-blue-600 hover:underline">
        ← Tillbaka till översikt
      </Link>

      <header className="mb-6 flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Bolagsverket - granskningskö</h1>
          <p className="mt-1 text-sm text-slate-500">
            Jämförelse mellan BRF-Portalens lokala uppgifter och Bolagsverkets senast hämtade uppgifter. En skillnad
            betyder inte automatiskt att den lokala uppgiften är fel - adressavvikelser är oftast mest relevanta att
            granska.
          </p>
        </div>
      </header>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        {FILTER_TABS.map((t) => (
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
                <th className="px-3 py-2 font-medium">Senast kontrollerad</th>
                <th className="px-3 py-2 font-medium">Resultat</th>
                <th className="px-3 py-2 font-medium">Namn</th>
                <th className="px-3 py-2 font-medium">c/o</th>
                <th className="px-3 py-2 text-right font-medium">Adress</th>
                <th className="px-3 py-2 font-medium">Förklaring</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visible.map((item) => (
                <tr key={item.brfId} className="hover:bg-slate-50">
                  <td className="px-3 py-2 font-medium text-slate-900">
                    <Link href={`/brf/${item.brfId}`} className="text-blue-700 hover:underline">
                      {item.brfName}
                    </Link>
                  </td>
                  <td className="px-3 py-2 text-slate-600">{item.organisationNumber ?? "–"}</td>
                  <td className="px-3 py-2 text-slate-600">{formatDate(item.lastAttemptedAt)}</td>
                  <td className="px-3 py-2">
                    <PrimaryBadge item={item} />
                    {item.outcome === "CHECK_ERROR" && item.errorMessage && (
                      <p className="mt-0.5 max-w-xs truncate text-[11px] text-red-500" title={item.errorMessage}>
                        {item.errorMessage}
                      </p>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    <YesNo value={item.nameDifferent} />
                  </td>
                  <td className="px-3 py-2">
                    <YesNo value={item.careOfDifferent} />
                  </td>
                  <td className="px-3 py-2 text-right text-slate-600">
                    {item.addressDifferentCount > 0 ? item.addressDifferentCount : "–"}
                  </td>
                  <td className="px-3 py-2 text-slate-600">
                    {item.addressDifferenceExplanation
                      ? ADDRESS_DIFFERENCE_EXPLANATION_LABELS[item.addressDifferenceExplanation]
                      : "–"}
                  </td>
                </tr>
              ))}
              {visible.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-3 py-6 text-center text-sm text-slate-400">
                    {tab === "ALL" ? "Inga BRF:er med organisationsnummer hittades." : "Inga BRF:er i denna kategori just nu."}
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
