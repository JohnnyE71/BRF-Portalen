"use client";

import { ReactNode, useState } from "react";
import Image from "next/image";
import { ArrowDown } from "lucide-react";
import { ImageLightbox } from "@/components/ImageLightbox";

/**
 * Systemöversikt - samlar de befintliga schematiska flödesbilderna (design/)
 * samt en HTML/CSS-baserad, detaljerad illustration av BRF-Portalens
 * faktiska informations-/analysflöde. Ren visningssida - ingen datahämtning,
 * ingen backend-påverkan. Lightboxen återanvänder den generaliserade
 * `ImageLightbox`-komponenten (tidigare två nästan identiska, separata
 * implementationer på /dashboard och / - se ImageLightbox.tsx).
 */

const PRIORITY_YEARS = [2025, 2024, 2023, 2022];

function FlowStepCard({ number, title, children }: { number: number; title: string; children: ReactNode }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="mb-3 flex items-center gap-2">
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-600 text-xs font-semibold text-white">
          {number}
        </span>
        <h3 className="text-sm font-semibold text-slate-800">{title}</h3>
      </div>
      {children}
    </div>
  );
}

function FlowSubItem({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-lg border border-slate-100 bg-slate-50 p-3">
      <p className="text-xs font-semibold text-slate-700">{title}</p>
      <div className="mt-1 space-y-0.5 text-xs text-slate-500">{children}</div>
    </div>
  );
}

function FlowArrow({ label }: { label?: string }) {
  return (
    <div className="flex flex-col items-center py-1 text-slate-300" aria-hidden="true">
      <ArrowDown className="h-5 w-5" />
      {label && <span className="mt-0.5 text-[11px] font-medium text-slate-400">{label}</span>}
    </div>
  );
}

function YearBadges() {
  return (
    <div className="flex flex-wrap items-center gap-1.5" aria-label="Prioritetsordning för räkenskapsår">
      {PRIORITY_YEARS.map((year, i) => (
        <span key={year} className="flex items-center gap-1.5">
          <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-700">{year}</span>
          {i < PRIORITY_YEARS.length - 1 && <span className="text-slate-300">→</span>}
        </span>
      ))}
    </div>
  );
}

interface FlowImage {
  src: string;
  alt: string;
  label: string;
}

const FLOW_IMAGES: FlowImage[] = [
  {
    src: "/design/260824_Flow_Chart2.png",
    alt: "BRF-Portalen - Dokumentdiscovery 2.0 (BRF-026A): schematisk översikt över funktioner och dataflöden",
    label: "Senaste versionen",
  },
  {
    src: "/design/260824_Flow_Chart.png",
    alt: "Schematisk bild av BRF-Portalens dataflöde: population, dokument, OCR, strukturerade fynd och granskad data",
    label: "Föregående version",
  },
];

export default function SystemOverviewPage() {
  const [expandedImage, setExpandedImage] = useState<FlowImage | null>(null);

  return (
    <div className="w-full min-w-0 px-4 py-8 sm:px-6 lg:px-8">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Systemöversikt</h1>
        <p className="mt-1 text-sm text-slate-500">
          Schematiska flödesbilder och en detaljerad översikt över BRF-Portalens informations- och analysflöde.
        </p>
      </header>

      {/* DEL 2/3: de två befintliga flödesbilderna som klickbara miniatyrer. */}
      <section className="mb-8">
        <div className="flex flex-col gap-4 sm:flex-row sm:flex-wrap">
          {FLOW_IMAGES.map((image) => (
            <button
              key={image.src}
              type="button"
              onClick={() => setExpandedImage(image)}
              className="group w-full max-w-[300px] cursor-zoom-in rounded-xl border border-slate-200 bg-white p-3 text-left shadow-sm transition-colors hover:border-blue-300"
              aria-label={`Förstora: ${image.label}`}
            >
              <div className="mb-2 overflow-hidden rounded-lg border border-slate-200">
                <Image
                  src={image.src}
                  alt={image.alt}
                  width={1536}
                  height={1024}
                  className="h-auto w-full"
                  sizes="300px"
                />
              </div>
              <p className="text-sm font-medium text-slate-800">{image.label}</p>
              <p className="mt-0.5 text-xs text-slate-400 group-hover:text-blue-600">Klicka för att förstora</p>
            </button>
          ))}
        </div>
      </section>

      {expandedImage && (
        <ImageLightbox src={expandedImage.src} alt={expandedImage.alt} onClose={() => setExpandedImage(null)} />
      )}

      {/* DEL 5: detaljerad, HTML/CSS-baserad funktionsöversikt - inte ytterligare en statisk bild. */}
      <section>
        <div className="mb-4">
          <h2 className="text-lg font-semibold text-slate-900">BRF-Portalen – informations- och analysflöde</h2>
          <p className="mt-1 text-sm text-slate-500">
            Ett förenklat, schematiskt flöde över hur en BRF:s uppgifter samlas in, verifieras och blir till
            strukturerad, granskad data.
          </p>
        </div>

        <div className="mx-auto flex max-w-5xl flex-col">
          <FlowStepCard number={1} title="BRF-register & identitet">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <FlowSubItem title="BRF-register">
                <p>Namn</p>
                <p>Organisationsnummer</p>
                <p>Adress</p>
                <p>Kommun</p>
                <p>Grunddata</p>
              </FlowSubItem>
              <FlowSubItem title="Bolagsverket">
                <p>Officiella uppgifter</p>
                <p>Jämförelse mot lokal BRF-data</p>
                <p>Källspårning</p>
              </FlowSubItem>
              <FlowSubItem title="Identitetskontroll">
                <p>Kontroll av avvikelser och konflikter innan information kopplas till föreningen</p>
              </FlowSubItem>
            </div>
          </FlowStepCard>

          <FlowArrow />

          <FlowStepCard number={2} title="Discovery – webbplats & externa källor">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <FlowSubItem title="Föreningens webbplats">
                <p>Verifierad extern källa</p>
                <p>Grund för fortsatt crawl och dokumentdiscovery</p>
              </FlowSubItem>
              <FlowSubItem title="Kontaktuppgifter">
                <p>BRF</p>
                <p>Styrelseroller</p>
                <p>Personkontakter</p>
                <p>Eventuell förvaltare</p>
              </FlowSubItem>
              <FlowSubItem title="Källverifiering">
                <p>Fynd lagras som kandidater/evidens</p>
                <p>Ingen automatisk överskrivning av verifierad BRF-data</p>
              </FlowSubItem>
            </div>
          </FlowStepCard>

          <FlowArrow />

          <FlowStepCard number={3} title="Dokumentdiscovery">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <FlowSubItem title="Årsredovisningar">
                <p>Prioriterad dokumenttyp</p>
              </FlowSubItem>
              <FlowSubItem title="Förvaltningsberättelser">
                <p>Prioriterad dokumenttyp</p>
              </FlowSubItem>
            </div>
            <div className="mt-3 rounded-lg border border-slate-100 bg-slate-50 p-3">
              <p className="mb-1.5 text-xs font-semibold text-slate-700">Årsprioritet (senaste år först)</p>
              <YearBadges />
              <p className="mt-1.5 text-xs text-slate-500">
                Systemet prioriterar senaste året först och faller tillbaka bakåt när senare dokument saknas.
              </p>
            </div>
          </FlowStepCard>

          <FlowArrow />

          <p className="text-center text-xs font-medium text-slate-400">Flödet delas i två parallella grenar</p>
          <div className="mt-2 grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="rounded-xl border-2 border-emerald-200 bg-emerald-50/40 p-4">
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-emerald-700">
                4A · Lokala &amp; direkta källor
              </p>
              <div className="space-y-2">
                <FlowSubItem title="BRF-webb / lokal crawl">
                  <p>Direkt dokumentletning på redan verifierade webbplatser</p>
                </FlowSubItem>
                <FlowSubItem title="Deduplicering">
                  <p>Samma dokument/URL skapar aldrig dubbla kandidater</p>
                </FlowSubItem>
              </div>
            </div>
            <div className="rounded-xl border-2 border-amber-200 bg-amber-50/40 p-4">
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-amber-700">
                4B · Kompletterande källor
              </p>
              <div className="space-y-2">
                <FlowSubItem title="HSB & Riksbyggen">
                  <p>Separata sökvägar för dokument som inte hittats direkt</p>
                </FlowSubItem>
                <FlowSubItem title="Mäklarsajter / SearchProvider">
                  <p>Fallback för saknade dokument</p>
                  <p>Extern sökning styrs av inställningar och budget</p>
                </FlowSubItem>
              </div>
            </div>
          </div>
          <p className="mt-2 text-center text-xs font-medium text-slate-400">Grenarna går ihop igen</p>

          <FlowArrow />

          <FlowStepCard number={5} title="Kontrollpanel, preflight & kostnadsgate">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <FlowSubItem title="Discovery-inställningar">
                <p>Dokumenttyper</p>
                <p>Räkenskapsår</p>
                <p>Lokal crawl</p>
                <p>Externa fallback-källor</p>
                <p>Early-stop</p>
              </FlowSubItem>
              <FlowSubItem title="Brave-budget / SearchProvider-budget">
                <p>Externa sökanrop görs endast efter budget-/preflightkontroll</p>
              </FlowSubItem>
              <FlowSubItem title="Usage">
                <p>Anrop och kostnad kan följas upp</p>
              </FlowSubItem>
            </div>
          </FlowStepCard>

          <FlowArrow />

          <FlowStepCard number={6} title="Dokumentfynd & granskning">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <FlowSubItem title="PENDING">
                <p>Nya dokument landar som kandidater - godkänns aldrig automatiskt</p>
              </FlowSubItem>
              <FlowSubItem title="Identitet & evidens">
                <p>BRF-koppling</p>
                <p>Källa</p>
                <p>URL</p>
                <p>Verifieringssignaler/evidens</p>
              </FlowSubItem>
              <FlowSubItem title="Coverage matrix">
                <p>Visar vilka dokumenttyper och år som finns respektive saknas per BRF</p>
              </FlowSubItem>
            </div>
          </FlowStepCard>

          <FlowArrow />

          <FlowStepCard number={7} title="Dokument → text → strukturerade fynd">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <FlowSubItem title="Dokumentarkiv">
                <p>Godkända årsredovisningar och andra dokument kopplas till rätt BRF</p>
              </FlowSubItem>
              <FlowSubItem title="Text & fynd">
                <p>Dokumentinnehåll bearbetas till spårbara extraherade fynd</p>
              </FlowSubItem>
              <FlowSubItem title="Proveniens">
                <p>Varje uppgift kan följas tillbaka till dokument och källa</p>
              </FlowSubItem>
            </div>
          </FlowStepCard>

          <FlowArrow />

          <FlowStepCard number={8} title="TV, bredband, avtal & kostnader">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <FlowSubItem title="Leverantörer & tjänster">
                <p>Identifierade TV- och bredbandsrelationer kopplas till BRF</p>
              </FlowSubItem>
              <FlowSubItem title="Avtal">
                <p>Avtalsperiod</p>
                <p>Tjänster</p>
                <p>Relevanta avtalsvillkor</p>
              </FlowSubItem>
              <FlowSubItem title="Prisdata">
                <p>Kostnader ger underlag för jämförelser och analys</p>
              </FlowSubItem>
            </div>
          </FlowStepCard>

          <FlowArrow />

          <FlowStepCard number={9} title="Dashboard & rekommenderade åtgärder">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <FlowSubItem title="Datatäckning">
                <p>Dokumentstatus</p>
                <p>Källkvalitet</p>
                <p>Avtalstäckning</p>
                <p>Saknade uppgifter</p>
              </FlowSubItem>
              <FlowSubItem title="Review queue">
                <p>Kandidater och fynd som kräver mänsklig granskning identifieras</p>
              </FlowSubItem>
              <FlowSubItem title="Nästa åtgärd">
                <p>Portalen visar vad som bör göras härnäst för respektive BRF och i vilken ordning</p>
              </FlowSubItem>
            </div>
          </FlowStepCard>

          <div className="mt-6 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-center">
            <p className="text-xs font-medium text-slate-600">
              Grundprincip: extern information blir först ett spårbart fynd eller en kandidat. Automatiska externa
              fynd skriver aldrig över verifierad BRF-data.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
