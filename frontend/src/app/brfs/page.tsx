"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Brf, BrfSortField, fetchBrfs, fetchManagingAgents, fetchMunicipalities, ManagingAgent, SortOrder } from "@/lib/api";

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
  { field: "website", label: "Webbplats" },
  { field: "email", label: "E-post" },
];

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

export default function BrfsPage() {
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [municipality, setMunicipality] = useState("");
  const [managingAgentId, setManagingAgentId] = useState("");
  const [page, setPage] = useState(1);
  const [sortBy, setSortBy] = useState<BrfSortField>("name");
  const [sortOrder, setSortOrder] = useState<SortOrder>("asc");

  const [municipalities, setMunicipalities] = useState<string[]>([]);
  const [managingAgents, setManagingAgents] = useState<ManagingAgent[]>([]);

  const [items, setItems] = useState<Brf[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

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
        const res = await fetchBrfs({ search: debouncedSearch, municipality, managingAgentId, page, pageSize: PAGE_SIZE, sortBy, sortOrder });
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
  }, [debouncedSearch, municipality, managingAgentId, page, sortBy, sortOrder]);

  function handleSort(field: BrfSortField) {
    if (field === sortBy) {
      setSortOrder((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortBy(field);
      setSortOrder("asc");
    }
    setPage(1);
  }

  return (
    <div className="mx-auto max-w-7xl px-8 py-8">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">BRF-register</h1>
        <p className="mt-1 text-sm text-slate-500">
          {loading ? "Laddar…" : `${total} ${total === 1 ? "bostadsrättsförening" : "bostadsrättsföreningar"} i Göteborg med omnejd`}
        </p>
      </header>

      <div className="mb-4 flex flex-wrap items-center gap-3">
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
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
            <tr>
              {COLUMNS.map((col) => (
                <th key={col.field} className={`px-4 py-3 font-medium ${col.align === "right" ? "text-right" : ""}`}>
                  <button type="button" onClick={() => handleSort(col.field)} className="inline-flex items-center hover:text-slate-900">
                    {col.label}
                    <SortIcon direction={sortBy === col.field ? sortOrder : null} />
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {error && (
              <tr>
                <td colSpan={8} className="px-4 py-8 text-center text-sm text-red-600">
                  {error}
                </td>
              </tr>
            )}
            {!error && !loading && items.length === 0 && (
              <tr>
                <td colSpan={8} className="px-4 py-8 text-center text-sm text-slate-500">
                  Inga BRF:er matchade sökningen/filtren.
                </td>
              </tr>
            )}
            {!error &&
              items.map((brf) => (
                <tr key={brf.id} className="hover:bg-slate-50">
                  <td className="px-4 py-3 font-medium text-slate-900">
                    <Link href={`/brf/${brf.id}`} className="text-blue-600 hover:underline">
                      {brf.name}
                    </Link>
                  </td>
                  <td className="px-4 py-3 text-slate-600">{brf.organisationNumber ?? "–"}</td>
                  <td className="px-4 py-3 text-slate-600">{brf.municipality ?? "–"}</td>
                  <td className="px-4 py-3 text-right text-slate-600">{formatApartments(brf.apartmentCount)}</td>
                  <td className="px-4 py-3 text-slate-600">{brf.buildYear ?? "–"}</td>
                  <td className="px-4 py-3 text-slate-600">{brf.managingAgent?.name ?? "–"}</td>
                  <td className="px-4 py-3 text-slate-600">
                    {brf.website ? (
                      <a href={brf.website} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">
                        Länk
                      </a>
                    ) : (
                      "–"
                    )}
                  </td>
                  <td className="px-4 py-3 text-slate-600">{brf.email ?? "–"}</td>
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
