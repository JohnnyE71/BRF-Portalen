"use client";

import { Suspense, useEffect, useMemo } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";

/**
 * BRF-113B §4 - kompatibilitetsvy för den äldre routen "Dokumentkandidater".
 *
 * Dokumentgranskning och import har EN kanonisk plats: Dokumentfynd
 * (/documents/inbox). Denna sida startar inte längre något eget import-
 * flöde (inget "Godkänn", ingen batch-import) - den översätter gamla
 * query-parametrar till motsvarande filter i Dokumentfynd och skickar
 * användaren dit. Routen behålls enbart för att gamla länkar/bokmärken
 * inte ska bli döda.
 *
 * Parametermappning (legacy -> Dokumentfynd):
 *   brfId               -> brfId
 *   candidateId         -> candidate (deep-link till exakt uppgift)
 *   fiscalYear          -> year
 *   municipality        -> municipality
 *   status=IMPORTED     -> state=IMPORTED&all=1
 *   status=REJECTED     -> state=REJECTED&all=1
 *   identityConfidence=CONFLICT -> state=CONFLICT
 *   status=PENDING/övrigt -> (standardvyn: ej importerade)
 */
export default function LegacyDocumentCandidatesPage() {
  return (
    <Suspense fallback={<div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8 text-sm text-slate-500">Laddar…</div>}>
      <LegacyRedirect />
    </Suspense>
  );
}

function mapLegacyCandidateParams(sp: URLSearchParams): string {
  const q = new URLSearchParams();
  const brfId = sp.get("brfId");
  if (brfId) q.set("brfId", brfId);
  const candidateId = sp.get("candidateId");
  if (candidateId) q.set("candidate", candidateId);
  const fiscalYear = sp.get("fiscalYear");
  if (fiscalYear) q.set("year", fiscalYear);
  const municipality = sp.get("municipality");
  if (municipality) q.set("municipality", municipality);
  const status = sp.get("status");
  if (status === "IMPORTED" || status === "REJECTED") {
    q.set("state", status);
    q.set("all", "1");
  }
  if (sp.get("identityConfidence") === "CONFLICT") q.set("state", "CONFLICT");
  const s = q.toString();
  return `/documents/inbox${s ? `?${s}` : ""}`;
}

function LegacyRedirect() {
  const sp = useSearchParams();
  const router = useRouter();
  const target = useMemo(() => mapLegacyCandidateParams(new URLSearchParams(sp.toString())), [sp]);

  useEffect(() => {
    const t = setTimeout(() => router.replace(target), 1200);
    return () => clearTimeout(t);
  }, [target, router]);

  return (
    <div className="w-full min-w-0 px-4 py-10 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-xl rounded-lg border border-indigo-200 bg-indigo-50/60 p-5 text-sm text-slate-800" data-testid="legacy-candidates-banner">
        <h1 className="text-lg font-semibold text-slate-900">Dokumentgranskning har flyttat till Dokumentfynd.</h1>
        <p className="mt-2 text-slate-700">
          Granskning, förhandsgranskning och import av årsredovisningar sker nu på ett enda ställe. Den här sidan startar inte längre någon
          egen import. Du skickas vidare automatiskt.
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Link href={target} className="rounded bg-indigo-600 px-3 py-1.5 font-medium text-white hover:bg-indigo-700">
            Öppna i Dokumentfynd
          </Link>
          <span className="text-xs text-slate-500">{target}</span>
        </div>
      </div>
    </div>
  );
}
