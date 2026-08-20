"use client";

import Link from "next/link";
import { ReactNode, useEffect, useState } from "react";
import {
  BULK_DISCOVERY_RUN_STATUS_LABELS,
  BULK_DISCOVERY_TYPE_LABELS,
  DOCUMENT_STATUS_LABELS,
  DOCUMENT_TYPE_LABELS,
  DashboardSummary,
  DataQualityLevel,
  fetchDashboardSummary,
} from "@/lib/api";
import { DocumentStatusBadge } from "@/components/DocumentStatusBadge";
import { BolagsverketBulkCheckPanel } from "@/components/BolagsverketBulkCheckPanel";
import { BolagsverketBulkImportPanel } from "@/components/BolagsverketBulkImportPanel";
import { BolagsverketStatusPanel } from "@/components/BolagsverketStatusPanel";

const DATA_QUALITY_LEVELS: DataQualityLevel[] = ["VERIFIED", "CALCULATED", "INFERRED", "UNKNOWN"];
const DATA_QUALITY_LABELS: Record<DataQualityLevel, string> = {
  VERIFIED: "Verifierad",
  CALCULATED: "Beräknad",
  INFERRED: "AI-tolkad",
  UNKNOWN: "Okänd",
};
const DATA_QUALITY_COLORS: Record<DataQualityLevel, string> = {
  VERIFIED: "bg-emerald-500",
  CALCULATED: "bg-blue-500",
  INFERRED: "bg-amber-500",
  UNKNOWN: "bg-slate-400",
};

function formatDateTime(value: string): string {
  return new Date(value).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" });
}

function pct(count: number, total: number): number {
  return total > 0 ? Math.round((count / total) * 100) : 0;
}

function KpiCard({ label, value, sub, href }: { label: string; value: ReactNode; sub?: string; href?: string }) {
  const inner = (
    <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm transition-colors hover:border-blue-300 hover:shadow">
      <p className="truncate text-[11px] font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums text-slate-900">{value}</p>
      {sub && <p className="mt-0.5 truncate text-xs text-slate-500">{sub}</p>}
    </div>
  );
  return href ? (
    <Link href={href} className="block">
      {inner}
    </Link>
  ) : (
    inner
  );
}

function Panel({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
        {action}
      </div>
      {children}
    </div>
  );
}

function CoverageBar({
  label,
  count,
  total,
  href,
  emptyHint,
  color = "bg-blue-500",
}: {
  label: string;
  count: number;
  total: number;
  href?: string;
  emptyHint?: string;
  color?: string;
}) {
  const percent = pct(count, total);
  const content = (
    <div>
      <div className="mb-1 flex items-baseline justify-between gap-2 text-xs">
        <span className="font-medium text-slate-700">{label}</span>
        <span className="whitespace-nowrap tabular-nums text-slate-500">
          {count} / {total} · {percent}%
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
        <div className={`h-full rounded-full ${color}`} style={{ width: `${percent}%` }} />
      </div>
      {count === 0 && emptyHint && <p className="mt-1 text-[11px] text-slate-400">{emptyHint}</p>}
    </div>
  );
  return href ? (
    <Link href={href} className="-mx-1 block rounded-lg px-1 py-1.5 hover:bg-slate-50">
      {content}
    </Link>
  ) : (
    <div className="px-1 py-1.5">{content}</div>
  );
}

function ReviewRow({ label, count, href }: { label: string; count: number; href: string }) {
  const active = count > 0;
  return (
    <Link
      href={href}
      className={`flex items-center justify-between rounded-lg px-3 py-2 text-sm transition-colors ${
        active ? "bg-amber-50 hover:bg-amber-100" : "text-slate-400 hover:bg-slate-50"
      }`}
    >
      <span className={active ? "font-medium text-slate-800" : ""}>{label}</span>
      <span
        className={`rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums ${
          active ? "bg-amber-200 text-amber-900" : "bg-slate-100 text-slate-500"
        }`}
      >
        {count}
      </span>
    </Link>
  );
}

export default function DashboardPage() {
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchDashboardSummary()
      .then((res) => {
        if (!cancelled) setSummary(res);
      })
      .catch(() => {
        if (!cancelled) setError("Kunde inte hämta dashboard-data. Kontrollera att backend körs på port 4100.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (loading) {
    return <div className="mx-auto max-w-7xl px-8 py-8 text-sm text-slate-500">Laddar översikt…</div>;
  }
  if (error || !summary) {
    return (
      <div className="mx-auto max-w-7xl px-8 py-8">
        <p className="text-sm text-red-600">{error ?? "Ett okänt fel uppstod."}</p>
      </div>
    );
  }

  const totalBrf = summary.brf.total;
  const namedMunicipalities = summary.brf.byMunicipality.filter((m) => m.municipality !== null);
  const unknownMunicipalityCount = summary.brf.byMunicipality.find((m) => m.municipality === null)?.count ?? 0;
  const maxMunicipalityCount = Math.max(1, ...namedMunicipalities.map((m) => m.count));

  return (
    <div className="mx-auto max-w-7xl px-8 py-8">
      <header className="mb-6 flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Översikt</h1>
          <p className="mt-1 text-sm text-slate-500">Status för datainsamling och datatäckning över samtliga BRF:er</p>
        </div>
        <div className="mt-1 flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
          Backend ansluten
        </div>
      </header>

      {/* Övergripande KPI:er */}
      <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <KpiCard label="Totalt antal BRF" value={totalBrf} href="/brfs" />
        <KpiCard label="Dokument" value={summary.documents.total} sub={`${summary.documents.brfWithAtLeastOneDocument} BRF med dokument`} href="/documents" />
        <KpiCard
          label="Årsredovisningar"
          value={summary.documents.annualReports.total}
          sub={`${summary.documents.annualReports.brfWithCurrentOrPriorYear} BRF med aktuell årgång`}
          href="/documents?documentType=ANNUAL_REPORT"
        />
        <KpiCard
          label="Pending kandidater"
          value={summary.discovery.byStatus.PENDING}
          href="/documents/candidates?status=PENDING"
        />
        <KpiCard label="OCR krävs" value={summary.documents.byStatus.OCR_REQUIRED} href="/documents?status=OCR_REQUIRED" />
        <KpiCard
          label="BRF kontrollerade"
          value={summary.discovery.brfChecked}
          sub={`${summary.discovery.brfNeverChecked} aldrig kontrollerade`}
        />
      </div>

      {/* Datatäckning + Dokumentstatus */}
      <div className="mb-6 grid grid-cols-1 gap-4 lg:grid-cols-5">
        <div className="lg:col-span-3">
          <Panel title="Datatäckning">
            <div className="space-y-2.5">
              <CoverageBar label="Webbplats" count={summary.coverage.website} total={totalBrf} href="/brfs" />
              <CoverageBar label="E-post" count={summary.coverage.email} total={totalBrf} href="/brfs" />
              <CoverageBar label="Förvaltare" count={summary.coverage.managingAgent} total={totalBrf} href="/brfs" />
              <CoverageBar label="Minst ett dokument" count={summary.coverage.atLeastOneDocument} total={totalBrf} href="/documents" />
              <CoverageBar
                label="Minst en årsredovisning"
                count={summary.coverage.atLeastOneAnnualReport}
                total={totalBrf}
                href="/documents?documentType=ANNUAL_REPORT"
              />
              <CoverageBar
                label="TV-data"
                count={summary.coverage.tvData}
                total={totalBrf}
                color="bg-purple-500"
                emptyHint="Ingen verifierad TV-data ännu"
              />
              <CoverageBar
                label="Bredbandsdata"
                count={summary.coverage.broadbandData}
                total={totalBrf}
                color="bg-purple-500"
                emptyHint="Ingen verifierad bredbandsdata ännu"
              />
              <CoverageBar
                label="Prisdata"
                count={summary.coverage.priceData}
                total={totalBrf}
                color="bg-purple-500"
                emptyHint="Ingen prisdata registrerad ännu"
              />
              <CoverageBar
                label="Avtalsslut"
                count={summary.coverage.contractEnd}
                total={totalBrf}
                color="bg-purple-500"
                emptyHint="Inga avtalsslutdatum registrerade ännu"
              />
              <CoverageBar
                label="Verifierad styrelse"
                count={summary.boardContact.brfWithVerifiedBoard}
                total={totalBrf}
                href="/board-contacts/review?status=VERIFIED&type=BOARD_MEMBER"
                color="bg-teal-500"
                emptyHint="Ingen styrelse verifierad ännu"
              />
              <CoverageBar
                label="Verifierad kontakt-e-post"
                count={summary.boardContact.brfWithVerifiedContactEmail}
                total={totalBrf}
                href="/board-contacts/review?status=VERIFIED&type=BRF_CONTACT"
                color="bg-teal-500"
                emptyHint="Ingen kontakt-e-post verifierad ännu"
              />
            </div>
          </Panel>
        </div>

        <div className="lg:col-span-2">
          <Panel title="Dokumentstatus">
            <div className="space-y-2.5">
              <CoverageBar
                label={DOCUMENT_STATUS_LABELS.TEXT_EXTRACTED}
                count={summary.documents.byStatus.TEXT_EXTRACTED}
                total={summary.documents.total}
              />
              <CoverageBar
                label={DOCUMENT_STATUS_LABELS.INDEXED}
                count={summary.documents.byStatus.INDEXED}
                total={summary.documents.total}
              />
              <CoverageBar
                label={DOCUMENT_STATUS_LABELS.UPLOADED}
                count={summary.documents.byStatus.UPLOADED}
                total={summary.documents.total}
                color="bg-slate-400"
              />
              <CoverageBar
                label={DOCUMENT_STATUS_LABELS.OCR_REQUIRED}
                count={summary.documents.byStatus.OCR_REQUIRED}
                total={summary.documents.total}
                href="/documents?status=OCR_REQUIRED"
                color="bg-amber-500"
              />
              <CoverageBar
                label={DOCUMENT_STATUS_LABELS.EXTRACTION_FAILED}
                count={summary.documents.byStatus.EXTRACTION_FAILED}
                total={summary.documents.total}
                href="/documents?status=EXTRACTION_FAILED"
                color="bg-red-500"
              />
              <div className="mt-1 border-t border-slate-100 pt-2 text-xs text-slate-500">
                {summary.documents.importedViaDiscovery} av {summary.documents.total} dokument importerade via automatisk
                upptäckt
              </div>
            </div>
          </Panel>
        </div>
      </div>

      {/* TV & bredband + Datakvalitet */}
      <div className="mb-6 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Panel title="TV &amp; bredband">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <KpiCard label="TV-data" value={summary.tvBroadband.brfWithTv} />
            <KpiCard label="Bredbandsdata" value={summary.tvBroadband.brfWithBroadband} />
            <KpiCard label="Båda" value={summary.tvBroadband.brfWithBoth} />
            <KpiCard label="Verifierat pris" value={summary.tvBroadband.brfWithVerifiedPrice} />
            <KpiCard label="Identifierad leverantör" value={summary.tvBroadband.brfWithIdentifiedSupplier} />
            <KpiCard label="Känt avtalsslut" value={summary.tvBroadband.brfWithKnownContractEnd} />
          </div>
          {summary.tvBroadband.brfWithTv === 0 && summary.tvBroadband.brfWithBroadband === 0 && (
            <p className="mt-3 text-xs text-slate-400">
              Ingen TV- eller bredbandsdata registrerad ännu — lägg till avtal från en BRF-sida.
            </p>
          )}

          <p className="mb-2 mt-4 text-xs font-semibold uppercase tracking-wide text-slate-500">Avtal som löper ut</p>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <KpiCard label="Inom 3 mån" value={summary.contractsExpiring.within3Months} href="/brfs" />
            <KpiCard label="Inom 6 mån" value={summary.contractsExpiring.within6Months} href="/brfs" />
            <KpiCard label="Inom 12 mån" value={summary.contractsExpiring.within12Months} href="/brfs" />
            <KpiCard label="Inom 24 mån" value={summary.contractsExpiring.within24Months} href="/brfs" />
          </div>
        </Panel>

        <Panel title="Datakvalitet">
          {summary.dataQuality.total === 0 ? (
            <p className="text-xs text-slate-400">Ingen provenance-/evidensdata registrerad ännu.</p>
          ) : (
            <div className="space-y-2.5">
              {DATA_QUALITY_LEVELS.map((level) => (
                <CoverageBar
                  key={level}
                  label={DATA_QUALITY_LABELS[level]}
                  count={summary.dataQuality[level]}
                  total={summary.dataQuality.total}
                  color={DATA_QUALITY_COLORS[level]}
                />
              ))}
            </div>
          )}
          <p className="mt-3 text-[11px] text-slate-400">
            Aggregerat från fältevidens på avtal/tjänster samt prisposter (exkl. återkallad evidens).
          </p>
        </Panel>
      </div>

      {/* Kommuner + Förvaltare */}
      <div className="mb-6 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Panel title="Kommunfördelning">
          <div className="space-y-2.5">
            {namedMunicipalities.map((m) => (
              <div key={m.municipality}>
                <div className="mb-1 flex items-baseline justify-between text-xs">
                  <span className="font-medium text-slate-700">{m.municipality}</span>
                  <span className="tabular-nums text-slate-500">
                    {m.count} · {pct(m.count, totalBrf)}%
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="h-full rounded-full bg-teal-500"
                    style={{ width: `${(m.count / maxMunicipalityCount) * 100}%` }}
                  />
                </div>
              </div>
            ))}
            {unknownMunicipalityCount > 0 && (
              <p className="text-xs text-slate-400">{unknownMunicipalityCount} BRF saknar registrerad kommun</p>
            )}
          </div>
        </Panel>

        <Panel title="Förvaltare">
          <div className="space-y-2.5">
            {summary.managingAgents.top.map((agent) => (
              <div key={agent.id}>
                <div className="mb-1 flex items-baseline justify-between text-xs">
                  <span className="font-medium text-slate-700">{agent.name}</span>
                  <span className="tabular-nums text-slate-500">
                    {agent.count} · {pct(agent.count, summary.managingAgents.total)}%
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="h-full rounded-full bg-indigo-500"
                    style={{ width: `${pct(agent.count, summary.managingAgents.total)}%` }}
                  />
                </div>
              </div>
            ))}
            {summary.managingAgents.other > 0 && (
              <CoverageBar
                label="Övriga förvaltare"
                count={summary.managingAgents.other}
                total={summary.managingAgents.total}
                color="bg-indigo-300"
              />
            )}
            <CoverageBar
              label="Ej identifierad förvaltare"
              count={summary.managingAgents.unidentified}
              total={summary.managingAgents.total}
              href="/brfs"
              color="bg-slate-400"
            />
          </div>
        </Panel>
      </div>

      {/* Behöver granskning */}
      <div className="mb-6">
        <Panel title="Behöver din granskning">
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-4">
            <ReviewRow
              label="Väntande kandidater"
              count={summary.needsReview.pendingCandidates}
              href="/documents/candidates?status=PENDING"
            />
            <ReviewRow label="OCR krävs" count={summary.needsReview.ocrRequired} href="/documents?status=OCR_REQUIRED" />
            <ReviewRow
              label="Extraktionsfel"
              count={summary.needsReview.extractionFailed}
              href="/documents?status=EXTRACTION_FAILED"
            />
            <ReviewRow
              label="Identitetskonflikter"
              count={summary.needsReview.identityConflicts}
              href="/documents/candidates?status=PENDING"
            />
            <ReviewRow
              label="Styrelse/kontakt att granska"
              count={summary.needsReview.boardContactPending}
              href="/board-contacts/review?status=UNVERIFIED"
            />
            <ReviewRow
              label="Styrelsekonflikter"
              count={summary.needsReview.boardContactConflicts}
              href="/board-contacts/review?conflict=true"
            />
            <ReviewRow
              label="Externa källor att granska"
              count={summary.needsReview.externalSourceCandidatesPending}
              href="/external-sources/review?status=PENDING"
            />
          </div>
        </Panel>
      </div>

      {/* BRF-017: kompakt status för senaste massdiscovery-körningen - medvetet INGEN egen KPI-rad, bara en enda länkad statusrad. */}
      <div className="mb-6 flex items-center justify-between rounded-lg border border-slate-200 bg-white px-4 py-3 text-sm">
        <div>
          <span className="font-medium text-slate-700">Massdiscovery: </span>
          {summary.bulkDiscovery.latestRun ? (
            <span className="text-slate-600">
              {BULK_DISCOVERY_TYPE_LABELS[summary.bulkDiscovery.latestRun.type]} ·{" "}
              {BULK_DISCOVERY_RUN_STATUS_LABELS[summary.bulkDiscovery.latestRun.status]} ·{" "}
              {summary.bulkDiscovery.latestRun.completedCount +
                summary.bulkDiscovery.latestRun.failedCount +
                summary.bulkDiscovery.latestRun.skippedCount}
              /{summary.bulkDiscovery.latestRun.totalCount} behandlade
            </span>
          ) : (
            <span className="text-slate-400">Ingen körning ännu</span>
          )}
        </div>
        <Link href="/discovery/bulk" className="text-xs font-medium text-blue-600 hover:underline">
          Öppna massdiscovery →
        </Link>
      </div>

      {/* Bolagsverket: alltid-aktuell status, import (hämtar snapshots) + kontroll (jämför mot dem, inga nätverksanrop) */}
      <div className="mb-6">
        <BolagsverketStatusPanel />
      </div>
      <div className="mb-6 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <BolagsverketBulkImportPanel />
        <BolagsverketBulkCheckPanel />
      </div>

      {/* Senaste dokument + Senaste aktivitet */}
      <div className="mb-2 grid grid-cols-1 gap-4 lg:grid-cols-5">
        <div className="lg:col-span-3">
          <Panel title="Senaste dokument" action={<Link href="/documents" className="text-xs text-blue-600 hover:underline">Visa alla</Link>}>
            {summary.recentDocuments.length === 0 ? (
              <p className="text-xs text-slate-400">Inga dokument uppladdade ännu.</p>
            ) : (
              <div className="overflow-hidden rounded-lg border border-slate-100">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="px-3 py-2 font-medium">BRF</th>
                      <th className="px-3 py-2 font-medium">Typ</th>
                      <th className="px-3 py-2 font-medium">År</th>
                      <th className="px-3 py-2 font-medium">Status</th>
                      <th className="px-3 py-2 font-medium">Datum</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {summary.recentDocuments.map((doc) => (
                      <tr key={doc.id} className="hover:bg-slate-50">
                        <td className="max-w-[140px] truncate px-3 py-2">
                          <Link href={`/brf/${doc.brfId}`} className="font-medium text-blue-700 hover:underline">
                            {doc.brfName}
                          </Link>
                        </td>
                        <td className="px-3 py-2 text-slate-600">{DOCUMENT_TYPE_LABELS[doc.documentType]}</td>
                        <td className="px-3 py-2 text-slate-600">{doc.fiscalYear ?? "–"}</td>
                        <td className="px-3 py-2">
                          <DocumentStatusBadge status={doc.status} />
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-slate-500">{formatDateTime(doc.uploadedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </div>

        <div className="lg:col-span-2">
          <Panel title="Senaste aktivitet">
            {summary.recentActivity.length === 0 ? (
              <p className="text-xs text-slate-400">Ingen aktivitet registrerad ännu.</p>
            ) : (
              <ul className="max-h-[360px] space-y-2 overflow-y-auto text-xs">
                {summary.recentActivity.map((event, i) => (
                  <li key={`${event.href}-${event.timestamp}-${i}`} className="border-b border-slate-100 pb-2 last:border-0">
                    <Link href={event.href} className="block hover:text-blue-700">
                      <p className="font-medium text-slate-700">{event.description}</p>
                      <p className="mt-0.5 text-slate-400">
                        {event.brfName} · {formatDateTime(event.timestamp)}
                      </p>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </div>
    </div>
  );
}
