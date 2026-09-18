"use client";

import { useState } from "react";
import { Building2, FileText, ShieldAlert, ShieldCheck } from "lucide-react";

/**
 * BRF-102 DEL 42/57 — mäklarsteget presenterat i Deep Checks arbetsyta.
 *
 * Medvetet minimal: den visar vad kommunkörningen FAKTISKT gjorde och hittade,
 * inget mer. Ingen egen tolkning sker här - identitetsnivå, källkonsistens och
 * SAFE-bedömning kommer färdiga från backend, så UI:t kan aldrig påstå något
 * annat än vad körningen kom fram till.
 */

export interface BrokerTelecomField {
  field: string;
  value: string;
  evidenceText: string;
  sourceUrl: string;
  observedAt: string | null;
}

export interface BrokerDocument {
  url: string;
  label: string;
  documentType: string;
  fiscalYear: number | null;
  access: string;
  reason: string;
}

export interface BrokerAnalyzedListing {
  url: string;
  status: string;
  streetAddress: string | null;
  locality: string | null;
  statedBrfName: string | null;
  sourceConsistency: string;
  safeTelecom: boolean;
  telecomFields: BrokerTelecomField[];
  documents: BrokerDocument[];
  rejectedNonTelecomAmounts: string[];
  primaryMatch: {
    level: string;
    method: string;
    reasons: string[];
    brf: { id: string; name: string };
  } | null;
}

export interface BrokerSection {
  liveDiscovery?: boolean;
  broker?: string;
  /** BRF-115: mäklarens visningsnamn (Lundin Fastighetsbyrå) när det skiljer sig från nyckeln. */
  brokerName?: string;
  error?: string | null;
  /** BRF-115: dokumentreferenser med BRF-koppling (typ, år, blockerad, källsida). */
  documents?: {
    url: string;
    label: string;
    documentType: string;
    fiscalYear: number | null;
    access: string;
    blocked: boolean;
    sourcePageUrl: string;
    brfId: string | null;
  }[];
  /** BRF-115: övriga aktiverade mäklare som kördes i samma kontroll. */
  additionalBrokers?: BrokerSection[];
  /** BRF-115A: annonser som uttryckligen matchats mot mål-BRF:en - de enda som är fynd. */
  targetMatches?: BrokerAnalyzedListing[];
  targetSummary?: {
    matchedListings: number;
    documents: number;
    blockedDocuments: number;
    newListings: number;
    reconfirmedListings: number;
    safeTelecomFields: number;
  };
  inventorySummary?: {
    analyzed: number;
    unmatchedListings: number;
    unmatchedDocuments: number;
  };
  municipality?: string;
  inventoryReused?: boolean;
  inventoryRetrievedAt?: string;
  inventoryListingCount?: number;
  relevantListingCount?: number;
  requests?: {
    municipalityDiscovery: number;
    listingFetch: number;
    documentValidation: number;
  };
  analyzed?: BrokerAnalyzedListing[];
  warnings?: string[];
  reason?: string;
  summary?: {
    listingsAnalyzed: number;
    newListings: number;
    reconfirmedListings: number;
    identityHigh: number;
    identityConflicts: number;
    safeTelecomFields: number;
    documentsFound: number;
    documentsBlocked: number;
  };
}

const LISTING_STATUS_LABELS: Record<string, string> = {
  ACTIVE: "Till salu",
  PA_FORHAND: "På förhand",
  SOLD_HISTORICAL: "Såld",
  UNKNOWN: "Okänd status",
};

const IDENTITY_TONE: Record<string, string> = {
  HIGH: "bg-emerald-100 text-emerald-700",
  MEDIUM: "bg-amber-100 text-amber-700",
  LOW: "bg-slate-100 text-slate-600",
  CONFLICT: "bg-red-100 text-red-700",
};

const IDENTITY_LABELS: Record<string, string> = {
  HIGH: "Säkert identifierad",
  MEDIUM: "Trolig träff",
  LOW: "Svag träff",
  CONFLICT: "Motsägelse",
};

/**
 * DEL 58: bara en verkligt navigerbar http(s)-adress får bli en länk. Samma
 * princip som backendens isBrowsableUrl (BRF-093) - ett fält som heter url
 * behöver inte innehålla en webbläsarbar adress.
 */
function isBrowsableUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-lg bg-slate-50 px-3 py-2">
      <dt className="text-[11px] text-slate-500">{label}</dt>
      <dd className="text-sm font-semibold text-slate-800">{value}</dd>
    </div>
  );
}

export function DeepCheckBrokerPanel({ section, targetBrfName }: { section: BrokerSection; targetBrfName?: string | null }) {
  const [showAnalyzed, setShowAnalyzed] = useState(false);
  if (!section.liveDiscovery) {
    return (
      <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
        <p className="text-sm text-slate-600">
          Mäklardiscovery kördes inte.
          {section.reason ? ` ${section.reason}` : ""}
        </p>
      </div>
    );
  }

  const analyzed = section.analyzed ?? [];
  // BRF-115A: fynd = ENDAST annonser som matchats mot mål-BRF:en. Äldre
  // körningar saknar `targetMatches`; då härleds samma mängd ur `analyzed`
  // (primaryMatch utan CONFLICT), aldrig hela inventariet.
  const targetMatches =
    section.targetMatches ??
    analyzed.filter((l) => l.primaryMatch && l.primaryMatch.level !== "CONFLICT");
  const targetDocuments = targetMatches.reduce((n, l) => n + l.documents.length, 0);
  const targetBlocked = targetMatches.reduce(
    (n, l) => n + l.documents.filter((d) => d.access === "DOCUMENT_FOUND_BUT_BLOCKED").length,
    0,
  );
  const requests = section.requests;
  const totalRequests = requests
    ? requests.municipalityDiscovery +
      requests.listingFetch +
      requests.documentValidation
    : 0;

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-3">
      <header className="flex flex-wrap items-center gap-2">
        <Building2 className="h-4 w-4 text-slate-500" aria-hidden="true" />
        <h3 className="text-sm font-semibold text-slate-900">
          {section.broker ?? "Mäklare"} · {section.municipality} kommun
        </h3>
        {section.inventoryReused && (
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600">
            Kommunindex återanvänt
          </span>
        )}
      </header>

      {/* Rutnät i stället för tabell: korten staplar av sig själva på smal skärm. */}
      <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
        <Stat
          label="Annonser i kommunen"
          value={section.inventoryListingCount ?? 0}
        />
        <Stat label="Relevanta" value={section.relevantListingCount ?? 0} />
        <Stat label="Analyserade" value={analyzed.length} />
        <Stat label="Anrop" value={`${totalRequests} / 10`} />
      </dl>

      {/* Inventering = discovery-kontext, statistik. Aldrig fynd. */}
      <p className="mt-2 text-xs text-slate-500">
        Inventering: {section.inventoryListingCount ?? 0} annonser i kommunen · {analyzed.length} analyserade
        {section.summary ? ` · ${section.summary.identityHigh} säkert identifierade` : ""}
      </p>

      {/* Fynd för mål-BRF:en - de enda annonser vars dokument får visas. */}
      <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50/40 p-3" data-testid="broker-target-findings">
        <p className="text-xs font-semibold uppercase tracking-wide text-emerald-800">
          Fynd för {targetBrfName ?? "denna BRF"}: {targetMatches.length} matchad{targetMatches.length === 1 ? "" : "e"} annons{targetMatches.length === 1 ? "" : "er"} · {targetDocuments} dokumentreferens{targetDocuments === 1 ? "" : "er"}
          {targetBlocked > 0 ? ` (${targetBlocked} kan inte hämtas automatiskt)` : ""}
        </p>
        {targetMatches.length === 0 && (
          <p className="mt-2 rounded bg-white px-3 py-3 text-center text-sm text-slate-400">
            Ingen av mäklarens annonser i kommunen kunde knytas till föreningen.
          </p>
        )}
        <ul className="mt-2 space-y-2">
          {targetMatches.map((listing) => (
            <ListingCard key={listing.url} listing={listing} />
          ))}
        </ul>
      </div>

      {analyzed.length > targetMatches.length && (
        <div className="mt-3">
          <button
            type="button"
            className="text-xs text-slate-600 underline"
            onClick={() => setShowAnalyzed((v) => !v)}
            data-testid="broker-show-analyzed"
          >
            {showAnalyzed ? "Dölj analyserade annonser ▲" : `Visa analyserade annonser (${analyzed.length}) - diagnostik, inte fynd ▼`}
          </button>
        </div>
      )}

      <ul className="mt-3 space-y-2" hidden={!showAnalyzed}>
        {analyzed.map((listing) => (
          <ListingCard key={listing.url} listing={listing} diagnostic />
        ))}
      </ul>
      {(section.warnings?.length ?? 0) > 0 && (
        <ul className="mt-3 space-y-1">
          {section.warnings?.map((warning) => (
            <li key={warning} className="text-[11px] text-amber-700">{warning}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ListingCard({ listing, diagnostic }: { listing: BrokerAnalyzedListing; diagnostic?: boolean }) {
  return (
          <li
            className={`rounded-lg border p-3 ${diagnostic ? "border-slate-200 bg-white" : "border-emerald-200 bg-white"}`}
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-slate-800">
                {listing.streetAddress ?? "Adress saknas"}
              </span>
              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600">
                {LISTING_STATUS_LABELS[listing.status] ?? listing.status}
              </span>
              {listing.primaryMatch && (
                <span
                  className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${
                    IDENTITY_TONE[listing.primaryMatch.level] ??
                    "bg-slate-100 text-slate-600"
                  }`}
                >
                  {IDENTITY_LABELS[listing.primaryMatch.level] ??
                    listing.primaryMatch.level}
                </span>
              )}
              {listing.safeTelecom ? (
                <span className="inline-flex items-center gap-1 text-[11px] text-emerald-700">
                  <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                  Säker telekomevidens
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                  <ShieldAlert className="h-3 w-3" aria-hidden="true" />
                  Ej säker nog att tillämpa
                </span>
              )}
            </div>

            {listing.statedBrfName && (
              <p className="mt-1 text-xs text-slate-500">
                Annonsen anger föreningen &rdquo;{listing.statedBrfName}&rdquo;
              </p>
            )}

            {listing.primaryMatch?.reasons.map((reason) => (
              <p
                key={reason}
                className={`mt-1 text-xs ${
                  listing.primaryMatch?.level === "CONFLICT"
                    ? "text-red-700"
                    : "text-slate-500"
                }`}
              >
                {reason}
              </p>
            ))}

            {listing.telecomFields.length > 0 && (
              <ul className="mt-2 space-y-1">
                {listing.telecomFields.map((field, index) => (
                  <li
                    key={`${field.field}-${index}`}
                    className="rounded bg-slate-50 px-2 py-1 text-[11px] text-slate-700"
                  >
                    <span className="font-medium">{field.field}</span>:{" "}
                    {field.value}
                    <span className="text-slate-400">
                      {" "}
                      — &rdquo;{field.evidenceText}&rdquo;
                      {field.observedAt
                        ? ` (${field.observedAt.slice(0, 10)})`
                        : ""}
                    </span>
                  </li>
                ))}
              </ul>
            )}

            {listing.rejectedNonTelecomAmounts.length > 0 && (
              <p className="mt-1 text-[11px] text-slate-400">
                Uteslutet som icke-telekom:{" "}
                {listing.rejectedNonTelecomAmounts.join(", ")}
              </p>
            )}

            {listing.documents.length > 0 && (
              <ul className="mt-2 space-y-1">
                {listing.documents.map((doc) => (
                  <li
                    key={doc.url}
                    className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600"
                  >
                    <FileText className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span className="break-all">{doc.label}</span>
                    {doc.fiscalYear && (
                      <span className="text-slate-400">{doc.fiscalYear}</span>
                    )}
                    <span
                      className={
                        doc.access === "DOCUMENT_FOUND_BUT_BLOCKED"
                          ? "text-amber-700"
                          : "text-slate-500"
                      }
                    >
                      {doc.access === "DOCUMENT_FOUND_BUT_BLOCKED"
                        ? "Blockerad av robots.txt"
                        : doc.access}
                    </span>
                  </li>
                ))}
              </ul>
            )}

            {isBrowsableUrl(listing.url) && (
              <a
                href={listing.url}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-2 inline-block break-all text-[11px] text-blue-700 underline"
              >
                Öppna annonsen
              </a>
            )}
          </li>
  );
}
