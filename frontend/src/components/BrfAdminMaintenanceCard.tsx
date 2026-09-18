"use client";

import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import {
  BrfResetMode,
  BrfResetPlan,
  BrfResetResult,
  executeBrfReset,
  fetchBrfResetPreview,
} from "@/lib/api";

/**
 * BRF-104 - Admin / Underhåll för EN förening.
 *
 * Ligger medvetet längst ned på BRF-detaljsidan, bakom en egen
 * "Visa"-knapp, och aldrig som en delete-knapp i BRF-listan. Två tydligt
 * åtskilda funktioner, där den farligare (RADERA BRF HELT) är visuellt
 * skild från den vanliga (ÅTERSTÄLL IMPORTERAD DATA).
 *
 * Ingenting här visar hårdkodade exempelvärden: varje siffra, fältnamn och
 * varning kommer från den faktiska previewen som backend räknat fram.
 * Frontend-bekräftelsen är enbart en bekvämlighet - backend verifierar
 * alltid texten själv mot föreningens riktiga organisationsnummer.
 */

interface Props {
  brfId: string;
  brfName: string;
  organisationNumber: string | null;
  /** Anropas efter en lyckad RESET_DATA så att sidan kan läsas om. */
  onCompleted?: () => void;
}

const MODE_LABELS: Record<BrfResetMode, string> = {
  RESET_DATA: "Återställ importerad data",
  DELETE_BRF: "Radera BRF helt",
};

function formatOrgNumber(value: string | null): string {
  if (!value) return "–";
  const digits = value.replace(/\D/g, "");
  return digits.length === 10 ? `${digits.slice(0, 6)}-${digits.slice(6)}` : value;
}

/** Den text backend kräver för respektive läge. */
function expectedConfirmation(mode: BrfResetMode, organisationNumber: string | null): string {
  const formatted = formatOrgNumber(organisationNumber);
  return mode === "DELETE_BRF" ? `RADERA ${formatted}` : formatted;
}

function normalizeConfirmation(value: string): string {
  return value.trim().replace(/\s+/g, " ").replace(/-/g, "").toUpperCase();
}

export default function BrfAdminMaintenanceCard({ brfId, brfName, organisationNumber, onCompleted }: Props) {
  const router = useRouter();
  const [expanded, setExpanded] = useState(false);
  const [mode, setMode] = useState<BrfResetMode | null>(null);
  const [plan, setPlan] = useState<BrfResetPlan | null>(null);
  const [confirmation, setConfirmation] = useState("");
  const [loading, setLoading] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<BrfResetResult | null>(null);

  const loadPreview = useCallback(
    async (nextMode: BrfResetMode) => {
      setLoading(true);
      setError(null);
      setResult(null);
      setConfirmation("");
      setMode(nextMode);
      try {
        setPlan(await fetchBrfResetPreview(brfId, nextMode));
      } catch (err) {
        setPlan(null);
        setError(err instanceof Error ? err.message : "Kunde inte hämta förhandsgranskningen.");
      } finally {
        setLoading(false);
      }
    },
    [brfId],
  );

  const closePreview = useCallback(() => {
    setMode(null);
    setPlan(null);
    setConfirmation("");
    setError(null);
  }, []);

  const runReset = useCallback(async () => {
    if (!mode) return;
    setExecuting(true);
    setError(null);
    try {
      const res = await executeBrfReset(brfId, mode, confirmation);
      setResult(res);
      if (res.outcome === "COMPLETED") {
        setPlan(null);
        setMode(null);
        setConfirmation("");
        if (mode === "DELETE_BRF") {
          router.push("/brfs");
          return;
        }
        onCompleted?.();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Åtgärden misslyckades.");
    } finally {
      setExecuting(false);
    }
  }, [brfId, confirmation, mode, onCompleted, router]);

  const expected = mode ? expectedConfirmation(mode, organisationNumber) : "";
  const confirmationOk =
    !!mode && normalizeConfirmation(confirmation) === normalizeConfirmation(expected);
  const blocked = (plan?.blockers.length ?? 0) > 0;
  const canExecute = !!plan && confirmationOk && !blocked && !executing;

  return (
    <section
      id="sektion-admin-underhall"
      className="scroll-mt-6 rounded-xl border border-slate-300 bg-slate-50 p-6 shadow-sm"
      data-testid="brf-admin-maintenance"
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-600">
            Admin / Underhåll
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-slate-600">
            Administrativa åtgärder för <span className="font-medium">{brfName}</span>. Avsedda för
            kontrollerade tester — inte för löpande arbete.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setExpanded((v) => !v);
            if (expanded) closePreview();
          }}
          className="shrink-0 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100"
          data-testid="toggle-admin-maintenance"
        >
          {expanded ? "Dölj" : "Visa"}
        </button>
      </div>

      {expanded && (
        <div className="mt-6 space-y-4">
          {/* --- De två åtgärderna, tydligt åtskilda --- */}
          <div className="grid gap-4 md:grid-cols-2">
            <div className="rounded-lg border border-slate-200 bg-white p-4">
              <h3 className="text-sm font-semibold text-slate-900">Återställ importerad data</h3>
              <p className="mt-1 text-sm text-slate-600">
                Behåller BRF-identiteten men tar bort återställningsbar importerad, upptäckt och
                härledd BRF-data. Avsedd för kontrollerade fresh-import-tester.
              </p>
              <button
                type="button"
                onClick={() => void loadPreview("RESET_DATA")}
                disabled={loading}
                className="mt-3 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                data-testid="preview-reset-data"
              >
                Förhandsgranska återställning
              </button>
            </div>

            <div className="rounded-lg border-2 border-red-300 bg-red-50 p-4">
              <h3 className="text-sm font-semibold text-red-800">Radera BRF helt</h3>
              <p className="mt-1 text-sm text-red-700">
                Tar bort föreningen och verifierat BRF-specifik data. Shared/global data påverkas
                inte. Detta går inte att ångra.
              </p>
              <button
                type="button"
                onClick={() => void loadPreview("DELETE_BRF")}
                disabled={loading}
                className="mt-3 rounded-md border border-red-400 bg-white px-3 py-1.5 text-sm font-medium text-red-700 hover:bg-red-100 disabled:opacity-50"
                data-testid="preview-delete-brf"
              >
                Förhandsgranska radering
              </button>
            </div>
          </div>

          {loading && <p className="text-sm text-slate-600">Hämtar förhandsgranskning…</p>}

          {error && (
            <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800" role="alert">
              {error}
            </div>
          )}

          {result && (
            <div
              className={`rounded-md border p-4 text-sm ${
                result.outcome === "COMPLETED"
                  ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                  : "border-amber-300 bg-amber-50 text-amber-900"
              }`}
              role="status"
              data-testid="reset-result"
            >
              {result.outcome === "COMPLETED" ? (
                <>
                  <p className="font-medium">
                    {MODE_LABELS[result.mode]} genomförd — {result.totalDeletedRows} databasrader
                    borttagna, {result.physicalFilesDeleted} fil(er) raderade ({result.durationMs} ms).
                  </p>
                  {result.mode === "RESET_DATA" && (
                    <>
                      <p className="mt-1">
                        Föreningen finns kvar med sin identitet och kan nu användas som ett nytt
                        testobjekt.
                      </p>
                      <a
                        href={`/brfs/deep-check?brfId=${result.brfId}`}
                        className="mt-3 inline-block rounded-md border border-emerald-400 bg-white px-3 py-1.5 font-medium text-emerald-800 hover:bg-emerald-100"
                        data-testid="run-brf-check"
                      >
                        Kör BRF-kontroll
                      </a>
                    </>
                  )}
                </>
              ) : (
                <p className="font-medium">{result.message ?? result.outcome}</p>
              )}
            </div>
          )}

          {/* --- Preview --- */}
          {plan && mode && (
            <div
              className={`rounded-lg border p-4 ${
                mode === "DELETE_BRF" ? "border-red-300 bg-white" : "border-slate-300 bg-white"
              }`}
              data-testid="reset-preview"
            >
              <div className="flex items-baseline justify-between gap-4">
                <h3 className="text-sm font-semibold text-slate-900">
                  Förhandsgranskning — {MODE_LABELS[mode]}
                </h3>
                <button
                  type="button"
                  onClick={closePreview}
                  className="text-sm text-slate-500 underline hover:text-slate-800"
                >
                  Stäng
                </button>
              </div>

              <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-3">
                <div>
                  <dt className="text-xs uppercase tracking-wide text-slate-500">Förening</dt>
                  <dd className="text-slate-900">{plan.name}</dd>
                </div>
                <div>
                  <dt className="text-xs uppercase tracking-wide text-slate-500">Org.nr</dt>
                  <dd className="font-mono text-slate-900">
                    {formatOrgNumber(plan.organisationNumber)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs uppercase tracking-wide text-slate-500">Kommun</dt>
                  <dd className="text-slate-900">{plan.municipality ?? "–"}</dd>
                </div>
              </dl>

              {plan.blockers.length > 0 && (
                <div
                  className="mt-4 rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800"
                  data-testid="reset-blockers"
                  role="alert"
                >
                  <p className="font-medium">Blockerad — pågående process</p>
                  <ul className="mt-1 list-inside list-disc">
                    {plan.blockers.map((b, i) => (
                      <li key={i}>{b.message}</li>
                    ))}
                  </ul>
                </div>
              )}

              {plan.warnings.length > 0 && (
                <div
                  className="mt-4 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
                  data-testid="reset-warnings"
                >
                  <p className="font-medium">Att notera</p>
                  <ul className="mt-1 list-inside list-disc">
                    {plan.warnings.map((w, i) => (
                      <li key={i}>{w.message}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="mt-4 grid gap-4 lg:grid-cols-2">
                <div>
                  <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                    Data som {mode === "DELETE_BRF" ? "raderas" : "återställs"}
                  </h4>
                  <div className="mt-2 overflow-x-auto">
                    <table className="w-full text-sm">
                      <tbody>
                        {plan.modelCounts
                          .filter((m) => m.count > 0)
                          .map((m) => (
                            <tr key={m.model} className="border-b border-slate-100 last:border-0">
                              <td className="py-1 pr-4 font-mono text-xs text-slate-700">{m.table}</td>
                              <td className="py-1 text-right tabular-nums text-slate-900">{m.count}</td>
                            </tr>
                          ))}
                        {plan.modelCounts.every((m) => m.count === 0) && (
                          <tr>
                            <td className="py-1 text-slate-500">
                              Ingen återställningsbar data finns kvar.
                            </td>
                          </tr>
                        )}
                      </tbody>
                      <tfoot>
                        <tr className="border-t-2 border-slate-300">
                          <td className="py-1.5 pr-4 text-sm font-semibold text-slate-900">
                            Totalt
                          </td>
                          <td
                            className="py-1.5 text-right text-sm font-semibold tabular-nums text-slate-900"
                            data-testid="total-affected-rows"
                          >
                            {plan.totalAffectedRows}
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>

                  <p className="mt-3 text-sm text-slate-700">
                    Fysiska dokumentfiler:{" "}
                    <span className="font-semibold tabular-nums">
                      {plan.physicalFiles.filter((f) => f.withinBrfScope).length}
                    </span>
                    {plan.physicalFiles.some((f) => !f.withinBrfScope) && (
                      <span className="text-amber-700">
                        {" "}
                        ({plan.physicalFiles.filter((f) => !f.withinBrfScope).length} utanför
                        BRF-scope raderas inte)
                      </span>
                    )}
                  </p>
                </div>

                {mode === "RESET_DATA" && (
                  <div>
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                      BRF-fält som återställs
                    </h4>
                    <ul className="mt-2 flex flex-wrap gap-1">
                      {plan.fieldsReset.map((f) => (
                        <li
                          key={f.field}
                          title={f.rationale}
                          className="rounded bg-amber-100 px-2 py-0.5 font-mono text-xs text-amber-900"
                        >
                          {f.field}
                        </li>
                      ))}
                    </ul>

                    <h4 className="mt-4 text-xs font-semibold uppercase tracking-wide text-slate-500">
                      BRF-fält som behålls
                    </h4>
                    <ul className="mt-2 flex flex-wrap gap-1">
                      {plan.fieldsRetained.map((f) => (
                        <li
                          key={f.field}
                          title={f.rationale}
                          className="rounded bg-emerald-100 px-2 py-0.5 font-mono text-xs text-emerald-900"
                        >
                          {f.field}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>

              <details className="mt-4">
                <summary className="cursor-pointer text-sm font-medium text-slate-700">
                  Delad/global data som skyddas ({plan.protectedRows.length} modeller)
                </summary>
                <ul className="mt-2 space-y-1 text-xs text-slate-600">
                  {plan.protectedRows.map((r) => (
                    <li key={r.model}>
                      <span className="font-mono">{r.table}</span>{" "}
                      <span className="text-slate-400">({r.ownership})</span>
                      {r.linkedRowCount !== null && (
                        <span className="text-slate-500"> — {r.linkedRowCount} länkad(e) rad(er)</span>
                      )}
                    </li>
                  ))}
                </ul>
                {plan.protectedSourceReferenceCount > 0 && (
                  <p className="mt-2 text-xs text-slate-600">
                    Dessutom skyddas {plan.protectedSourceReferenceCount} SourceReference-rad(er) som
                    delas med data utanför denna förening.
                  </p>
                )}
              </details>

              {/* --- Bekräftelse --- */}
              <div className="mt-5 border-t border-slate-200 pt-4">
                <label htmlFor="reset-confirmation" className="block text-sm font-medium text-slate-800">
                  Skriv <span className="font-mono font-semibold">{expected}</span> för att bekräfta
                </label>
                <p className="mt-1 text-xs text-slate-500">
                  Bekräftelsen kontrolleras även av servern — den kan inte kringgås härifrån.
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  <input
                    id="reset-confirmation"
                    type="text"
                    value={confirmation}
                    onChange={(e) => setConfirmation(e.target.value)}
                    disabled={blocked}
                    autoComplete="off"
                    className="w-72 rounded-md border border-slate-300 px-3 py-1.5 font-mono text-sm disabled:bg-slate-100"
                    data-testid="confirmation-input"
                  />
                  <button
                    type="button"
                    onClick={() => void runReset()}
                    disabled={!canExecute}
                    className={
                      mode === "DELETE_BRF"
                        ? "rounded-md bg-red-700 px-4 py-1.5 text-sm font-semibold text-white hover:bg-red-800 disabled:cursor-not-allowed disabled:bg-slate-300"
                        : "rounded-md bg-slate-800 px-4 py-1.5 text-sm font-semibold text-white hover:bg-slate-900 disabled:cursor-not-allowed disabled:bg-slate-300"
                    }
                    data-testid="execute-reset"
                  >
                    {executing ? "Kör…" : MODE_LABELS[mode]}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
