"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import {
  AgreementListItem,
  ApiError,
  BrfDetail,
  DOCUMENT_TYPE_LABELS,
  DiscoveryRun,
  DocumentItem,
  PRICE_UNIT_LABELS,
  SERVICE_TYPE_LABELS,
  UploadDocumentResult,
  fetchAgreementsForBrf,
  fetchBrf,
  fetchDocumentCandidatesForBrf,
  fetchDocumentsForBrf,
  fetchLatestDiscoveryRun,
  getDocumentFileUrl,
  triggerDiscoveryRun,
} from "@/lib/api";
import { DocumentStatusBadge } from "@/components/DocumentStatusBadge";
import { UploadDocumentDialog } from "@/components/UploadDocumentDialog";
import { AgreementStatusBadge } from "@/components/AgreementStatusBadge";
import { DataQualityBadge } from "@/components/DataQualityBadge";
import { CreateAgreementDialog } from "@/components/CreateAgreementDialog";
import { AddServiceDialog } from "@/components/AddServiceDialog";
import { BolagsverketComparisonDialog } from "@/components/BolagsverketComparisonDialog";
import { ExternalSourcesCard } from "@/components/ExternalSourcesCard";
import { BoardContactCard } from "@/components/BoardContactCard";

function formatSpeed(down: number | null, up: number | null): string {
  if (down === null && up === null) return "–";
  return `${down ?? "?"}/${up ?? "?"} Mbit/s`;
}

function formatPrice(price: AgreementListItem["services"][number]["currentPrice"]): string {
  if (!price) return "–";
  return `${price.amount.toLocaleString("sv-SE")} ${PRICE_UNIT_LABELS[price.unit]}`;
}

function pickCurrentService(
  agreements: AgreementListItem[],
  type: "BROADBAND" | "TV",
): { service: AgreementListItem["services"][number]; agreementStatus: string } | null {
  const candidates = agreements.flatMap((a) =>
    a.services
      .filter((s) => s.serviceType === type)
      .map((s) => ({ service: s, agreementStatus: a.status })),
  );
  if (candidates.length === 0) return null;
  return candidates.find((c) => c.agreementStatus === "ACTIVE") ?? candidates[0];
}

function formatDate(value: string | null): string {
  if (!value) return "–";
  return new Date(value).toLocaleDateString("sv-SE");
}

function formatDateTime(value: string | null | undefined): string {
  if (!value) return "–";
  return new Date(value).toLocaleString("sv-SE", { dateStyle: "medium", timeStyle: "short" });
}

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="mt-0.5 text-sm text-slate-900">{value ?? "–"}</dd>
    </div>
  );
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
      <h2 className="mb-4 text-sm font-semibold uppercase tracking-wide text-slate-500">{title}</h2>
      {children}
    </section>
  );
}

export default function BrfDetailPage() {
  const params = useParams<{ id: string }>();
  const [brf, setBrf] = useState<BrfDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [documentsLoading, setDocumentsLoading] = useState(true);
  const [showUploadDialog, setShowUploadDialog] = useState(false);
  const [documentsRefreshToken, setDocumentsRefreshToken] = useState(0);

  const [latestRun, setLatestRun] = useState<DiscoveryRun | null>(null);
  const [pendingCandidateCount, setPendingCandidateCount] = useState(0);
  const [searching, setSearching] = useState(false);
  const [searchMessage, setSearchMessage] = useState<string | null>(null);
  const [discoveryRefreshToken, setDiscoveryRefreshToken] = useState(0);

  const [agreements, setAgreements] = useState<AgreementListItem[]>([]);
  const [agreementsLoading, setAgreementsLoading] = useState(true);
  const [agreementsRefreshToken, setAgreementsRefreshToken] = useState(0);
  const [showCreateAgreementDialog, setShowCreateAgreementDialog] = useState(false);
  const [addServiceForAgreementId, setAddServiceForAgreementId] = useState<string | null>(null);

  const [showBolagsverketDialog, setShowBolagsverketDialog] = useState(false);
  const [brfRefreshToken, setBrfRefreshToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const data = await fetchBrf(params.id);
        if (!cancelled) setBrf(data);
      } catch {
        if (!cancelled) setError("Kunde inte hämta BRF:en. Den kanske inte finns, eller så svarar inte backend.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [params.id, brfRefreshToken]);

  useEffect(() => {
    let cancelled = false;
    async function loadDocuments() {
      setDocumentsLoading(true);
      try {
        const data = await fetchDocumentsForBrf(params.id);
        if (!cancelled) setDocuments(data);
      } catch {
        if (!cancelled) setDocuments([]);
      } finally {
        if (!cancelled) setDocumentsLoading(false);
      }
    }
    loadDocuments();
    return () => {
      cancelled = true;
    };
  }, [params.id, documentsRefreshToken]);

  useEffect(() => {
    let cancelled = false;
    async function loadDiscoveryState() {
      try {
        const [run, candidates] = await Promise.all([
          fetchLatestDiscoveryRun(params.id),
          fetchDocumentCandidatesForBrf(params.id),
        ]);
        if (cancelled) return;
        setLatestRun(run);
        setPendingCandidateCount(candidates.items.filter((c) => c.status === "PENDING" || c.status === "FAILED").length);
      } catch {
        if (!cancelled) {
          setLatestRun(null);
          setPendingCandidateCount(0);
        }
      }
    }
    loadDiscoveryState();
    return () => {
      cancelled = true;
    };
  }, [params.id, discoveryRefreshToken]);

  useEffect(() => {
    let cancelled = false;
    async function loadAgreements() {
      setAgreementsLoading(true);
      try {
        const data = await fetchAgreementsForBrf(params.id);
        if (!cancelled) setAgreements(data);
      } catch {
        if (!cancelled) setAgreements([]);
      } finally {
        if (!cancelled) setAgreementsLoading(false);
      }
    }
    loadAgreements();
    return () => {
      cancelled = true;
    };
  }, [params.id, agreementsRefreshToken]);

  async function handleSearchDocuments() {
    setSearching(true);
    setSearchMessage(null);
    try {
      const run = await triggerDiscoveryRun(params.id);
      if (run.candidatesFound > 0) {
        setSearchMessage(`${run.candidatesFound} kandidat${run.candidatesFound === 1 ? "" : "er"} hittades.`);
      } else {
        setSearchMessage("Ingen kandidat hittades.");
      }
      setDiscoveryRefreshToken((t) => t + 1);
    } catch (err) {
      setSearchMessage(
        `Fel vid sökning: ${err instanceof ApiError ? err.message : "okänt fel, kontrollera att backend körs."}`,
      );
    } finally {
      setSearching(false);
    }
  }

  function handleUploaded(result: UploadDocumentResult) {
    setShowUploadDialog(false);
    setDocumentsRefreshToken((t) => t + 1);
    if (result.duplicateAcrossOtherBrfs.length > 0) {
      const names = result.duplicateAcrossOtherBrfs.map((d) => d.brfName).join(", ");
      window.alert(`Observera: samma fil finns redan registrerad hos annan BRF: ${names}`);
    }
  }

  return (
    <div className="mx-auto max-w-6xl px-8 py-8">
      <Link href="/brfs" className="mb-4 inline-block text-sm text-blue-600 hover:underline">
        ← Tillbaka till BRF-registret
      </Link>

      {loading && <p className="text-sm text-slate-500">Laddar…</p>}
      {error && <p className="text-sm text-red-600">{error}</p>}

      {brf && (
        <>
          <header className="mb-6 flex items-start justify-between gap-4">
            <div>
              <h1 className="text-2xl font-semibold tracking-tight text-slate-900">{brf.name}</h1>
              {brf.bolagsverketOrganisation?.name && brf.bolagsverketOrganisation.name !== brf.name && (
                <p className="mt-0.5 text-sm text-slate-500">
                  Officiellt namn: <span className="text-slate-700">{brf.bolagsverketOrganisation.name}</span>
                </p>
              )}
              <p className="mt-1 text-sm text-slate-500">{brf.organisationNumber ?? "Organisationsnummer saknas"}</p>
            </div>
            <button
              onClick={() => setShowBolagsverketDialog(true)}
              disabled={!brf.organisationNumber}
              title={!brf.organisationNumber ? "BRF:en saknar organisationsnummer." : undefined}
              className="shrink-0 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Jämför med Bolagsverket
            </button>
          </header>

          <div className="space-y-6">
            <Card title="Grunduppgifter — BRF-Portalen">
              <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                <Field label="Namn" value={brf.name} />
                <Field label="Organisationsnummer" value={brf.organisationNumber} />
                <Field label="Kommun" value={brf.municipality} />
                <Field label="Län" value={brf.county} />
                <Field label="Antal lägenheter" value={brf.apartmentCount} />
                <Field label="Byggår" value={brf.buildYear} />
                <Field label="Renoveringsår" value={brf.renovationYear} />
                <Field label="Hustyp" value={brf.buildingType} />
                <Field label="Registreringsdatum" value={formatDate(brf.registeredAt)} />
              </dl>
            </Card>

            <Card title="Officiella uppgifter — Bolagsverket">
              {brf.bolagsverketOrganisation ? (
                <>
                  <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                    <Field label="Officiellt namn" value={brf.bolagsverketOrganisation.name} />
                    <Field label="Organisationsnummer" value={brf.bolagsverketOrganisation.organisationNumber} />
                    <Field label="Organisationsform" value={brf.bolagsverketOrganisation.organisationForm} />
                    <Field label="Status" value={brf.bolagsverketOrganisation.status} />
                    <Field label="c/o" value={brf.bolagsverketOrganisation.correspondenceCareOf} />
                    <Field label="Registreringsdatum" value={formatDate(brf.bolagsverketOrganisation.registeredAt)} />
                  </dl>
                  <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">Adress</dt>
                      <dd className="mt-0.5 text-sm text-slate-900">
                        {[
                          brf.bolagsverketOrganisation.correspondenceStreet,
                          brf.bolagsverketOrganisation.correspondencePostalCode,
                          brf.bolagsverketOrganisation.correspondencePostalCity,
                        ]
                          .filter(Boolean)
                          .join(", ") || "–"}
                      </dd>
                    </div>
                    {brf.bolagsverketOrganisation.businessDescription && (
                      <div className="sm:col-span-2">
                        <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">Verksamhetsbeskrivning</dt>
                        <dd className="mt-0.5 whitespace-pre-line text-sm text-slate-900">
                          {brf.bolagsverketOrganisation.businessDescription}
                        </dd>
                      </div>
                    )}
                  </div>
                  <p className="mt-4 text-xs text-slate-400">
                    Källa: Bolagsverket · Senast hämtad: {formatDateTime(brf.bolagsverketOrganisation.fetchedAt)}
                  </p>
                </>
              ) : (
                <p className="text-sm text-slate-500">
                  Ingen Bolagsverket-data har hämtats för denna BRF ännu. Klicka på &ldquo;Jämför med Bolagsverket&rdquo; för att hämta.
                </p>
              )}
            </Card>

            <Card title="Kontakt">
              <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                <Field
                  label="Webbplats"
                  value={
                    brf.website ? (
                      <a href={brf.website} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">
                        {brf.website}
                      </a>
                    ) : null
                  }
                />
                <Field label="E-post" value={brf.email} />
                <Field label="c/o" value={brf.correspondenceCareOf} />
              </dl>
              <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3">
                <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-amber-700">Korrespondensadress</p>
                <p className="text-sm text-amber-900">
                  {[brf.correspondenceStreet, brf.correspondencePostalCode, brf.correspondencePostalCity].filter(Boolean).join(", ") || "–"}
                </p>
                <p className="mt-1 text-xs text-amber-700">
                  Detta är föreningens korrespondensadress (ofta en förvaltares adress) — inte nödvändigtvis fastighetens geografiska adress.
                </p>
              </div>
            </Card>

            <Card title="Förvaltning">
              <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                <Field label="Förvaltare" value={brf.managingAgent?.name} />
              </dl>
            </Card>

            <Card title="TV & bredband">
              {agreementsLoading ? (
                <p className="text-sm text-slate-500">Laddar…</p>
              ) : agreements.length === 0 ? (
                <p className="text-sm text-slate-500">Inga TV-/bredbandsavtal registrerade ännu.</p>
              ) : (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {(["BROADBAND", "TV"] as const).map((type) => {
                    const picked = pickCurrentService(agreements, type);
                    return (
                      <div key={type} className="rounded-lg border border-slate-200 p-3">
                        <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                          {SERVICE_TYPE_LABELS[type]}
                        </p>
                        {!picked ? (
                          <p className="text-sm text-slate-400">Ingen {SERVICE_TYPE_LABELS[type].toLowerCase()}stjänst registrerad.</p>
                        ) : (
                          <dl className="space-y-1.5 text-sm">
                            <div className="flex justify-between gap-2">
                              <dt className="text-slate-500">Leverantör</dt>
                              <dd className="font-medium text-slate-900">{picked.service.supplierName ?? "–"}</dd>
                            </div>
                            {type === "BROADBAND" ? (
                              <div className="flex justify-between gap-2">
                                <dt className="text-slate-500">Hastighet</dt>
                                <dd className="text-slate-900">{formatSpeed(picked.service.speedDownMbps, picked.service.speedUpMbps)}</dd>
                              </div>
                            ) : (
                              <div className="flex justify-between gap-2">
                                <dt className="text-slate-500">Paket</dt>
                                <dd className="text-slate-900">{picked.service.tvPackageName ?? "–"}</dd>
                              </div>
                            )}
                            <div className="flex justify-between gap-2">
                              <dt className="text-slate-500">Gruppavtal</dt>
                              <dd className="text-slate-900">
                                {picked.service.groupAgreement === null ? "Okänt" : picked.service.groupAgreement ? "Ja" : "Nej"}
                              </dd>
                            </div>
                            <div className="flex justify-between gap-2">
                              <dt className="text-slate-500">Pris</dt>
                              <dd className="text-right text-slate-900">
                                {formatPrice(picked.service.currentPrice)}
                                {picked.service.currentPrice && (
                                  <DataQualityBadge quality={picked.service.currentPrice.dataQuality} />
                                )}
                              </dd>
                            </div>
                          </dl>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </Card>

            <Card title="Avtal">
              <div className="mb-3 flex items-center justify-between">
                <p className="text-xs text-slate-500">
                  {agreementsLoading ? "Laddar…" : `${agreements.length} avtal`}
                </p>
                <button
                  onClick={() => setShowCreateAgreementDialog(true)}
                  className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700"
                >
                  + Lägg till avtal
                </button>
              </div>

              {!agreementsLoading && agreements.length === 0 && (
                <p className="text-sm text-slate-500">Inga avtal registrerade ännu.</p>
              )}

              {agreements.length > 0 && (
                <div className="overflow-x-auto rounded-lg border border-slate-200">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                      <tr>
                        <th className="px-3 py-2 font-medium">Leverantör</th>
                        <th className="px-3 py-2 font-medium">Tjänster</th>
                        <th className="px-3 py-2 font-medium">Start</th>
                        <th className="px-3 py-2 font-medium">Avtalslut</th>
                        <th className="px-3 py-2 font-medium">Uppsägning</th>
                        <th className="px-3 py-2 font-medium">Pris</th>
                        <th className="px-3 py-2 font-medium">Status</th>
                        <th className="px-3 py-2 font-medium">Åtgärd</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {agreements.map((a) => {
                        const supplierNames = [...new Set(a.services.map((s) => s.supplierName).filter(Boolean))];
                        return (
                          <tr key={a.id} className="align-middle transition-colors hover:bg-slate-100">
                            <td className="px-3 py-2 font-medium text-slate-900">
                              {supplierNames.length > 0 ? supplierNames.join(", ") : "–"}
                            </td>
                            <td className="px-3 py-2 text-slate-600">
                              {a.services.length > 0
                                ? a.services.map((s) => SERVICE_TYPE_LABELS[s.serviceType]).join(", ")
                                : "–"}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-slate-600">{formatDate(a.startDate)}</td>
                            <td className="whitespace-nowrap px-3 py-2 text-slate-600">{formatDate(a.endDate)}</td>
                            <td className="whitespace-nowrap px-3 py-2 text-slate-600">
                              {a.noticePeriodMonths !== null ? `${a.noticePeriodMonths} mån` : "–"}
                            </td>
                            <td className="whitespace-nowrap px-3 py-2 text-slate-600">{formatPrice(a.currentPrice)}</td>
                            <td className="px-3 py-2">
                              <AgreementStatusBadge status={a.status} />
                            </td>
                            <td className="px-3 py-2">
                              <div className="flex items-center gap-3 whitespace-nowrap">
                                <Link href={`/agreements/${a.id}`} className="text-sm font-medium text-blue-600 hover:underline">
                                  Visa
                                </Link>
                                <button
                                  onClick={() => setAddServiceForAgreementId(a.id)}
                                  className="text-sm font-medium text-blue-600 hover:underline"
                                >
                                  + Tjänst
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>

            <Card title="Dokument">
              <div className="mb-4 flex items-center justify-between">
                <p className="text-xs text-slate-500">
                  {documentsLoading ? "Laddar…" : `${documents.length} dokument`}
                </p>
                <button
                  onClick={() => setShowUploadDialog(true)}
                  className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700"
                >
                  Lägg till dokument
                </button>
              </div>

              {!documentsLoading && documents.length === 0 && (
                <p className="text-sm text-slate-500">Inga dokument registrerade ännu.</p>
              )}

              {documents.length > 0 && (
                <ul className="divide-y divide-slate-100">
                  {documents.map((doc) => (
                    <li key={doc.id} className="flex items-center justify-between gap-4 py-3">
                      <div className="min-w-0">
                        <Link href={`/documents/${doc.id}`} className="truncate font-medium text-slate-900 hover:text-blue-600 hover:underline">
                          {doc.title}
                        </Link>
                        <p className="mt-0.5 text-xs text-slate-500">
                          {DOCUMENT_TYPE_LABELS[doc.documentType]}
                          {doc.fiscalYear ? ` · ${doc.fiscalYear}` : ""}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-3">
                        <DocumentStatusBadge status={doc.status} />
                        <a
                          href={getDocumentFileUrl(doc.id)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-sm font-medium text-blue-600 hover:underline"
                        >
                          Visa PDF
                        </a>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <Card title="Dokumentupptäckt (automatisk sökning)">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-slate-500">
                  {latestRun?.completedAt ? (
                    <span>Senast kontrollerad: {formatDate(latestRun.completedAt)}</span>
                  ) : (
                    <span>Inte kontrollerad ännu.</span>
                  )}
                  {pendingCandidateCount > 0 && (
                    <>
                      {" · "}
                      <Link href={`/documents/candidates?brfId=${params.id}`} className="font-medium text-blue-600 hover:underline">
                        {pendingCandidateCount} kandidat{pendingCandidateCount === 1 ? "" : "er"} att granska
                      </Link>
                    </>
                  )}
                </div>
                <button
                  onClick={handleSearchDocuments}
                  disabled={searching || !brf.website}
                  title={!brf.website ? "BRF:en saknar registrerad webbplats." : undefined}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {searching ? "Söker…" : "Sök dokument"}
                </button>
              </div>
              {!brf.website && (
                <p className="text-xs text-slate-400">
                  Automatisk sökning kräver att BRF:en har en registrerad webbplats.
                </p>
              )}
              {searchMessage && <p className="text-sm text-slate-700">{searchMessage}</p>}
            </Card>

            <ExternalSourcesCard brfId={params.id} />

            <BoardContactCard brfId={params.id} />
          </div>

          {showUploadDialog && (
            <UploadDocumentDialog brfId={params.id} onClose={() => setShowUploadDialog(false)} onUploaded={handleUploaded} />
          )}

          {showCreateAgreementDialog && (
            <CreateAgreementDialog
              brfId={params.id}
              documents={documents}
              onClose={() => setShowCreateAgreementDialog(false)}
              onCreated={(created) => {
                setShowCreateAgreementDialog(false);
                setAgreementsRefreshToken((t) => t + 1);
                setAddServiceForAgreementId(created.id);
              }}
            />
          )}

          {addServiceForAgreementId && (
            <AddServiceDialog
              agreementId={addServiceForAgreementId}
              agreementStartDate={agreements.find((a) => a.id === addServiceForAgreementId)?.startDate ?? null}
              onClose={() => setAddServiceForAgreementId(null)}
              onSaved={() => {
                setAddServiceForAgreementId(null);
                setAgreementsRefreshToken((t) => t + 1);
              }}
            />
          )}

          {showBolagsverketDialog && (
            <BolagsverketComparisonDialog
              brfId={params.id}
              onClose={() => setShowBolagsverketDialog(false)}
              onApplied={() => setBrfRefreshToken((t) => t + 1)}
            />
          )}
        </>
      )}
    </div>
  );
}
