"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import {
  BOARD_ROLE_LABELS,
  COMPLETENESS_STATUS_LABELS,
  type BoardReviewResponse,
  type BrfDetail,
  type CompletenessStepStatus,
  type DocumentItem,
  type InboxListResponse,
  type LatestDeepCheckRun, PhysicalAddressResolution, PHYSICAL_ADDRESS_STATUS_LABELS, PHYSICAL_ADDRESS_SOURCE_LABELS, ADDRESS_SHAPE_LABELS, type PhysicalIdentity } from "@/lib/api";
import { ObservationActions } from "@/components/InboxObservationActions";
import { summarizePropertyDesignations } from "@/lib/map-view";

/**
 * BRF-116B: kompakta översiktskort för BRF-sidans första nivå. Korten
 * återger ENBART redan hämtad, kanonisk data (brf, dokument, inkorg,
 * styrelsegranskning, senaste kontroll) - ingen egen completeness-logik,
 * ingen egen importväg. Åtgärder går via samma komponenter som sektionerna.
 */

export function OverviewCard({ title, action, children, testId }: { title: string; action?: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm" data-testid={testId}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1 text-sm">
      <dt className="shrink-0 text-slate-500">{label}</dt>
      <dd className="min-w-0 truncate text-right text-slate-900">{value ?? <span className="text-slate-400">Saknas</span>}</dd>
    </div>
  );
}

const fmtDate = (v: string | null | undefined) => (v ? new Date(v).toLocaleDateString("sv-SE") : "–");

/**
 * BRF-117A §21: "Fysisk adress" är en EGEN rad, semantiskt skild från
 * "Registrerad adress" (postadress). Statusen kommer från backendens read-only
 * resolver; kortet härleder ingenting självt och visar aldrig en postadress
 * som verifierad fastighetsadress.
 */
function PhysicalAddressRow({ resolution }: { resolution: PhysicalAddressResolution | null | undefined }) {
  if (resolution === undefined) return <Row label="Fysisk adress" value={<span className="text-slate-400">Hämtar…</span>} />;
  if (resolution === null) return <Row label="Fysisk adress" value={<span className="text-slate-400">Kunde inte läsas</span>} />;
  const tone =
    resolution.status === "VERIFIED"
      ? "bg-emerald-100 text-emerald-800"
      : resolution.status === "CONFLICT"
        ? "bg-amber-100 text-amber-800"
        : resolution.status === "CANDIDATE"
          ? "bg-blue-50 text-blue-800"
          : "bg-slate-100 text-slate-600";
  return (
    <div className="py-1 text-sm" data-testid="brf-physical-address" data-status={resolution.status}>
      <div className="flex items-baseline justify-between gap-3">
        <dt className="shrink-0 text-slate-500">Fysisk adress</dt>
        <dd className="min-w-0 text-right text-slate-900">
          {resolution.primary?.normalized ? <span className="block truncate">{resolution.primary.normalized.display}</span> : null}
          <span className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-medium ${tone}`}>{PHYSICAL_ADDRESS_STATUS_LABELS[resolution.status]}</span>
        </dd>
      </div>
      <details className="mt-1 text-xs text-slate-500">
        <summary className="cursor-pointer">Visa källa</summary>
        <ul className="mt-1 space-y-0.5">
          {resolution.candidates.map((c, i) => (
            <li key={i}>
              <span className="font-medium text-slate-700">{PHYSICAL_ADDRESS_SOURCE_LABELS[c.source]}</span>
              {": "}
              {c.raw.street ? `${c.raw.careOf ? `${c.raw.careOf}, ` : ""}${c.raw.street}, ${c.raw.postalCode ?? ""} ${c.raw.postalCity ?? ""}`.trim() : "ingen gatuadress"}
              {" · "}
              {c.eligible ? "gatuadress (kandidat)" : (c.rejectReason ?? ADDRESS_SHAPE_LABELS[c.shape])}
            </li>
          ))}
          {resolution.conflicts.map((c, i) => (
            <li key={`k-${i}`} className="text-amber-800">
              Konflikt: {c}
            </li>
          ))}
          {resolution.status !== "VERIFIED" && (
            <li className="text-slate-400">
              {resolution.lantmateriet.attempted ? `Lantmäteriet: ${resolution.lantmateriet.outcome}` : "Postadressens form säger inget om fastigheten – verifiering kräver Lantmäteriet (ej aktiverat)."}
            </li>
          )}
        </ul>
      </details>
    </div>
  );
}

/**
 * BRF-130 STEG 6 — plain-language "Fastighet"/"Byggnader", sourcat ur samma
 * `PhysicalIdentity` som redan driver `BrfMapCard` (ingen ny datamodell/
 * inget nytt anrop). Renderas ENDAST när identiteten faktiskt är VERIFIED -
 * annars vore raderna bara en duplicerad, förvirrande "Saknas" bredvid
 * "Fysisk adress"-radens egen, redan tydliga statusförklaring (STEG 7).
 */
function PhysicalPropertyAndBuildingRows({ identity }: { identity: PhysicalIdentity | null | undefined }) {
  if (!identity || identity.status !== "VERIFIED") return null;
  const propertySummary = summarizePropertyDesignations(identity.properties);
  const buildingCount = identity.buildings.length;
  return (
    <>
      <Row
        label={propertySummary.count > 1 ? "Fastigheter" : "Fastighet"}
        value={propertySummary.count > 0 ? propertySummary.label || "Verifierad, beteckning okänd" : null}
      />
      <Row
        label="Byggnader"
        value={buildingCount > 0 ? `${buildingCount} registrerad${buildingCount === 1 ? "" : "e"} byggnad${buildingCount === 1 ? "" : "er"}` : "Byggnadsuppgift saknas"}
      />
    </>
  );
}

export function AboutCard({ brf, physicalAddress, physicalIdentity }: { brf: BrfDetail; physicalAddress?: PhysicalAddressResolution | null; physicalIdentity?: PhysicalIdentity | null }) {
  const bv = brf.bolagsverketOrganisation ?? null;
  const address = [bv?.correspondenceStreet ?? brf.correspondenceStreet, bv?.correspondencePostalCode ?? brf.correspondencePostalCode, bv?.correspondencePostalCity ?? brf.correspondencePostalCity]
    .filter(Boolean)
    .join(", ");
  return (
    <OverviewCard title="Om föreningen" testId="overview-about" action={<a href="#sektion-grunduppgifter" className="text-xs text-blue-600 hover:underline">Alla uppgifter</a>}>
      <dl className="divide-y divide-slate-100">
        <Row label="Organisationsnummer" value={brf.organisationNumber} />
        <Row label="Kommun" value={brf.municipality} />
        <Row label="Registrerad adress" value={address || null} />
        <PhysicalAddressRow resolution={physicalAddress} />
        <PhysicalPropertyAndBuildingRows identity={physicalIdentity} />
        <Row label="Antal lägenheter" value={brf.apartmentCount} />
        <Row label="Byggår" value={brf.buildYear} />
        <Row
          label="Webbplats"
          value={
            brf.website ? (
              <a href={brf.website} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">
                {brf.website.replace(/^https?:\/\//, "")}
              </a>
            ) : null
          }
        />
        <Row
          label="Bolagsverket"
          value={
            bv ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">
                Verifierad {fmtDate(bv.fetchedAt)}
              </span>
            ) : (
              <span className="text-slate-400">Ej hämtad</span>
            )
          }
        />
      </dl>
    </OverviewCard>
  );
}

export interface ActivityEvent {
  at: string;
  label: string;
  href?: string;
}

/** Produktaktiviteter härledda ur redan hämtad data - inga tekniska körhändelser. */
export function deriveActivity(input: {
  documents: DocumentItem[];
  boardReview: BoardReviewResponse | null;
  inbox: InboxListResponse | null;
  latestDeepCheck: LatestDeepCheckRun | null;
  brfId: string;
}): ActivityEvent[] {
  const events: ActivityEvent[] = [];
  for (const d of input.documents) {
    events.push({ at: d.uploadedAt, label: `${d.title} importerad`, href: `/documents/${d.id}` });
  }
  if (input.boardReview?.appliedAt && input.boardReview.document) {
    events.push({ at: input.boardReview.appliedAt, label: `Styrelse godkänd från årsredovisning ${input.boardReview.document.fiscalYear ?? ""}`.trim(), href: "#sektion-styrelse-kontakt" });
  }
  for (const t of input.inbox?.items ?? []) {
    if (t.state === "IMPORTED") continue;
    const provider = [...new Set(t.observations.map((o) => o.providerLabel ?? o.sourceDomain))].join(", ");
    events.push({ at: t.lastSeenAt ?? t.firstSeenAt, label: `Årsredovisning ${t.fiscalYear ?? "(okänt år)"} hittad hos ${provider}`, href: "#sektion-arsredovisning" });
  }
  if (input.latestDeepCheck?.completedAt) {
    events.push({ at: input.latestDeepCheck.completedAt, label: "BRF-kontroll slutförd", href: `/brfs/deep-check?runId=${input.latestDeepCheck.id}` });
  }
  return events.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 6);
}

export function RecentActivityCard({ events, brfId }: { events: ActivityEvent[]; brfId: string }) {
  return (
    <OverviewCard title="Senaste aktivitet" testId="overview-activity" action={<Link href={`/work-queue?brfId=${brfId}`} className="text-xs text-blue-600 hover:underline">Arbetskö</Link>}>
      {events.length === 0 ? (
        <p className="text-sm text-slate-400">Ingen aktivitet registrerad ännu. Kör en BRF-kontroll för att börja.</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {events.map((e, i) => (
            <li key={`${e.at}-${i}`} className="flex items-baseline justify-between gap-3 py-1 text-sm">
              {e.href ? (
                e.href.startsWith("#") ? (
                  <a href={e.href} className="min-w-0 truncate text-slate-800 hover:text-blue-700 hover:underline">{e.label}</a>
                ) : (
                  <Link href={e.href} className="min-w-0 truncate text-slate-800 hover:text-blue-700 hover:underline">{e.label}</Link>
                )
              ) : (
                <span className="min-w-0 truncate text-slate-800">{e.label}</span>
              )}
              <time className="shrink-0 text-xs text-slate-400" dateTime={e.at}>{fmtDate(e.at)}</time>
            </li>
          ))}
        </ul>
      )}
    </OverviewCard>
  );
}

/**
 * Årsredovisningar per aktivt år: importerat dokument → "Importerad" + Öppna;
 * annars inkorgsuppgift med EXAKT samma ObservationActions (BRF-113A/115);
 * annars "Saknas".
 */
export function AnnualReportsSummaryCard({
  documents,
  inbox,
  onChanged,
}: {
  documents: DocumentItem[];
  inbox: InboxListResponse | null;
  onChanged: () => void;
}) {
  const years = inbox?.activeYears ?? [];
  return (
    <OverviewCard title="Årsredovisningar" testId="overview-annual-reports" action={<a href="#sektion-arsredovisning" className="text-xs text-blue-600 hover:underline">Visa alla</a>}>
      {years.length === 0 ? (
        <p className="text-sm text-slate-400">Laddar årspolicy…</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {years.map((year) => {
            const doc = documents.find((d) => d.documentType === "ANNUAL_REPORT" && d.fiscalYear === year);
            const task = inbox?.items.find((t) => t.fiscalYear === year && t.documentType === "ANNUAL_REPORT" && t.state !== "IMPORTED" && t.state !== "REJECTED");
            const primary = task ? (task.observations.find((o) => o.candidateId === task.primaryCandidateId) ?? task.observations[0]) : null;
            const provider = task ? [...new Set(task.observations.map((o) => o.providerLabel ?? o.sourceDomain))].join(", ") : null;
            return (
              <li key={year} className="py-2" data-testid={`overview-ar-${year}`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-slate-900">{year}</p>
                    {doc ? (
                      <p className="text-xs text-slate-600">
                        Importerad{doc.provenance?.sourceName ? ` · Källa: ${doc.provenance.sourceName}` : ""}
                      </p>
                    ) : task && primary ? (
                      <p className="text-xs text-slate-600">
                        Hittad hos {provider}
                        {primary.fetchStatus === "BLOCKED_BY_ROBOTS" ? " · Kan inte hämtas automatiskt" : primary.fetchStatus === "ALLOWED" ? " · Kan hämtas och verifieras" : ""}
                      </p>
                    ) : (
                      <p className="text-xs text-slate-400">Saknas</p>
                    )}
                  </div>
                  {doc && (
                    <Link href={`/documents/${doc.id}`} className="shrink-0 rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50">
                      Öppna dokument
                    </Link>
                  )}
                </div>
                {!doc && task && primary && (
                  <div className="mt-1.5">
                    <ObservationActions obs={primary} task={task} onChanged={onChanged} compact />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </OverviewCard>
  );
}

export function BoardSummaryCard({ review, step }: { review: BoardReviewResponse | null; step: CompletenessStepStatus | undefined }) {
  const applied = review?.applied ?? [];
  const chair = applied.find((m) => m.role === "ORDFORANDE");
  const count = (role: string) => applied.filter((m) => m.role === role).length;
  const pending = review?.state === "PENDING_REVIEW" ? review.observations.length : 0;
  return (
    <OverviewCard title="Styrelse" testId="overview-board" action={<a href="#sektion-styrelse-kontakt" className="text-xs text-blue-600 hover:underline">Visa styrelse</a>}>
      {review?.state === "APPLIED" && applied.length > 0 ? (
        <>
          <p className="text-xs text-slate-500">
            Aktuellast verifierade styrelse · Källa: Årsredovisning {review.document?.fiscalYear ?? ""}
          </p>
          <dl className="mt-1 divide-y divide-slate-100">
            <Row label={BOARD_ROLE_LABELS.ORDFORANDE} value={chair?.name ?? null} />
            <Row label="Ledamöter" value={count("LEDAMOT") + count("VICE_ORDFORANDE") + count("KASSOR") + count("SEKRETERARE")} />
            <Row label="Suppleanter" value={count("SUPPLEANT")} />
          </dl>
        </>
      ) : pending > 0 ? (
        <>
          <p className="text-sm text-slate-800">{pending} personer identifierade i årsredovisning {review?.document?.fiscalYear ?? ""}</p>
          <a href="#sektion-styrelse-kontakt" className="mt-2 inline-block rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700">
            Granska styrelse
          </a>
        </>
      ) : (
        <>
          <p className="text-sm text-slate-500">Ingen verifierad styrelse{step ? ` · ${step.status === "KLAR" && step.year ? `Klar (${step.year})` : COMPLETENESS_STATUS_LABELS[step.status]}` : ""}</p>
          <a href="#sektion-styrelse-kontakt" className="mt-2 inline-block rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50">
            {review?.state === "NEEDS_EXTRACTION" ? "Extrahera från årsredovisning" : review?.state === "OCR_REQUIRED" || review?.state === "NEEDS_TEXT_EXTRACTION" ? "Textunderlag krävs" : "Hitta årsredovisning först"}
          </a>
        </>
      )}
    </OverviewCard>
  );
}

export function ContactSummaryCard({ brf, step }: { brf: BrfDetail; step: CompletenessStepStatus | undefined }) {
  const address = [brf.correspondenceStreet, brf.correspondencePostalCode, brf.correspondencePostalCity].filter(Boolean).join(", ");
  return (
    <OverviewCard
      title="Kontaktuppgifter"
      testId="overview-contact"
      action={<a href="#sektion-kontakt" className="text-xs text-blue-600 hover:underline">Visa kontakt</a>}
    >
      <dl className="divide-y divide-slate-100">
        <Row label="E-post" value={brf.email} />
        <Row label="Webbplats" value={brf.website ? brf.website.replace(/^https?:\/\//, "") : null} />
        <Row label="Postadress" value={address || null} />
      </dl>
      {step && (
        <p className="mt-2 text-xs text-slate-500">
          Status: {COMPLETENESS_STATUS_LABELS[step.status]}
          {step.status !== "KLAR" ? " · förvaltarens kontaktuppgifter räknas aldrig som föreningens" : ""}
        </p>
      )}
    </OverviewCard>
  );
}
