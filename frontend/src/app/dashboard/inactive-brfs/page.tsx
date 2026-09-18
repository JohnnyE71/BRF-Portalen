"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ApiError, InactiveBrf, fetchInactiveBrfs } from "@/lib/api";

/**
 * BRF-088 DEL 9/10/11/12: en enkel, read-only granskningsvy för verifierat
 * inaktiva BRF (`classifyBrfActivity()===VERIFIED_INACTIVE`). Neutral
 * ton genomgående ("Inaktiv enligt Bolagsverket", ALDRIG "felaktig"/
 * "ogiltig"/"raderas") - inaktiv betyder inte att historisk information
 * ska tas bort. DEL 10: INGEN ta-bort-/radera-/bulk-delete-/auto-clean-
 * funktion finns eller får läggas till här.
 */

function formatDate(value: string): string {
  return new Date(value).toLocaleDateString("sv-SE");
}

export default function InactiveBrfsPage() {
  const [rows, setRows] = useState<InactiveBrf[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetchInactiveBrfs()
      .then((data) => setRows(data))
      .catch((err) => setError(err instanceof ApiError ? err.message : "Kunde inte hämta inaktiva BRF."))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8">
      <Link href="/dashboard" className="mb-4 inline-block text-sm text-blue-600 hover:underline">
        ← Tillbaka till Dashboard
      </Link>

      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Inaktiva BRF</h1>
        <p className="mt-1 text-sm text-slate-500">
          Föreningar vars aktivitetsstatus är verifierad mot Bolagsverket som inaktiv (t.ex. konkurs, likvidation
          eller ingen verksamhet de senaste tio åren). Historisk information (dokument, avtal, styrelse, kontakter)
          bevaras alltid oförändrad - inaktiv status raderar ingenting.
        </p>
      </header>

      {error && <p className="mb-4 text-sm text-red-600">{error}</p>}
      {loading && <p className="text-sm text-slate-500">Laddar…</p>}

      {rows && rows.length === 0 && !loading && (
        <p className="rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">
          Inga verifierat inaktiva föreningar just nu.
        </p>
      )}

      {rows && rows.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50">
              <tr>
                <th className="px-4 py-2.5 text-left font-medium text-slate-500">Förening</th>
                <th className="px-4 py-2.5 text-left font-medium text-slate-500">Org.nr</th>
                <th className="px-4 py-2.5 text-left font-medium text-slate-500">Kommun</th>
                <th className="px-4 py-2.5 text-left font-medium text-slate-500">Bolagsverket-status</th>
                <th className="px-4 py-2.5 text-left font-medium text-slate-500">Verifierad datum</th>
                <th className="px-4 py-2.5 text-right font-medium text-slate-500">Dokument</th>
                <th className="px-4 py-2.5 text-right font-medium text-slate-500">Övrig data</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((row) => (
                <tr key={row.id} className="hover:bg-slate-50">
                  <td className="px-4 py-2.5 font-medium text-slate-900">
                    <Link href={`/brf/${row.id}`} className="text-blue-600 hover:underline">
                      {row.name}
                    </Link>
                  </td>
                  <td className="px-4 py-2.5 text-slate-600">{row.organisationNumber ?? "–"}</td>
                  <td className="px-4 py-2.5 text-slate-600">{row.municipality ?? "–"}</td>
                  <td className="px-4 py-2.5">
                    <span className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">
                      {row.rawStatus ?? "Inaktiv enligt Bolagsverket"}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-slate-600">{formatDate(row.evidenceDate)}</td>
                  <td className="px-4 py-2.5 text-right text-slate-600">{row.documentCount}</td>
                  <td className="px-4 py-2.5 text-right text-slate-600">
                    {row.agreementCount + row.boardMemberCount + row.contactCount > 0
                      ? `${row.agreementCount} avtal, ${row.boardMemberCount} styrelse, ${row.contactCount} kontakt`
                      : "–"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
